//! Looking after a model's own files (spec §4.8): your label, notes and
//! status on each file, renaming, and deleting to the model's trash with a
//! way back. A revision's file is never renamed (its name keeps the order),
//! and the newest on main can't be deleted. Linked models: details only,
//! since their folder is yours.

use std::collections::BTreeMap;
use std::fs;
use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::{naming, refresh_files, work, write_mirror, Artifact, Result};

const TRASH_BOOK: &str = "trash.json";
pub const STATUSES: &[&str] = &["tested", "good", "failed", "archived"];

/// Changes to one file. `None` leaves a field as it is.
#[derive(Debug, Clone, Default, Deserialize)]
pub struct FileEdit {
    #[serde(default)]
    pub label: Option<String>,
    #[serde(default)]
    pub notes: Option<String>,
    /// `""` clears it.
    #[serde(default)]
    pub status: Option<String>,
    #[serde(default)]
    pub favorite: Option<bool>,
    /// A new file name (same folder; the ending is kept when left off).
    #[serde(default)]
    pub rename: Option<String>,
}

/// A deleted file waiting in the trash.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Trashed {
    /// Its name in the trash folder.
    pub file: String,
    /// Where it was in the model.
    pub from: String,
    pub at: String,
    #[serde(default)]
    pub size: u64,
}

fn is_revision_role(role: &str) -> bool {
    matches!(role, "base" | "variant" | "revision")
}

pub fn edit(root: &Path, a: &Artifact, path: &str, e: &FileEdit) -> Result<Artifact> {
    let mut a = a.clone();
    let i = a
        .files
        .iter()
        .position(|f| f.path == path)
        .ok_or_else(|| format!("{path} isn't in this model any more."))?;
    if let Some(s) = &e.status {
        let s = s.trim().to_ascii_lowercase();
        if !s.is_empty() && !STATUSES.contains(&s.as_str()) {
            return Err(format!("Unknown status: {s}"));
        }
    }
    if let Some(new) = e.rename.as_deref().map(str::trim).filter(|n| !n.is_empty()) {
        a = rename(root, &a, path, new)?;
    }
    let new_path = a.files[i].path.clone();
    // Only one favorite per printer among sliced files, and one among projects.
    if e.favorite == Some(true) {
        let me = a.files[i].clone();
        let group = |f: &crate::FileEntry| -> String {
            if f.role == "sliced" {
                format!(
                    "sliced:{}",
                    f.sliced
                        .as_ref()
                        .and_then(|s| s.printer.clone())
                        .unwrap_or_default()
                        .to_ascii_lowercase()
                )
            } else {
                f.role.clone()
            }
        };
        let g = group(&me);
        for f in a.files.iter_mut().filter(|f| {
            f.path != new_path
                && (group(f) == g || (is_revision_role(&f.role) && is_revision_role(&me.role)))
        }) {
            f.favorite = false;
        }
    }
    let f = &mut a.files[i];
    if let Some(l) = &e.label {
        let l = l.trim();
        f.label = (!l.is_empty()).then(|| l.chars().take(120).collect());
    }
    if let Some(n) = &e.notes {
        f.notes = n.trim().chars().take(4000).collect();
    }
    if let Some(s) = &e.status {
        let s = s.trim().to_ascii_lowercase();
        f.status = (!s.is_empty()).then_some(s);
    }
    if let Some(v) = e.favorite {
        f.favorite = v;
    }
    write_mirror(root, &a)?;
    Ok(a)
}

/// Renames a file in its folder (including .3mf project/revision files),
/// keeping its extension, refusing collisions, updating references, and
/// recording a short-lived rename alias in the work folder. Not allowed in a
/// linked model.
fn rename(root: &Path, a: &Artifact, path: &str, new: &str) -> Result<Artifact> {
    if a.is_linked() {
        return Err("This model is linked where it is, so SpoolBook doesn't rename files in your folder. Give it a label instead.".into());
    }
    let f = a
        .files
        .iter()
        .find(|f| f.path == path)
        .ok_or("That file isn't in this model.")?;
    if f.is_linked() {
        return Err("This file is linked where it is, so SpoolBook doesn't rename it. Give it a label instead.".into());
    }
    if new.contains(['/', '\\', ':'])
        || new.starts_with('.')
        || new.contains("..")
        || new.len() > 150
        || naming::is_junk(new)
    {
        return Err("Use a plain file name, without / \\ : or a dot at the start.".into());
    }
    let old_name = path.rsplit('/').next().unwrap_or(path);
    let lower = old_name.to_ascii_lowercase();
    let ext = [".gcode.3mf", ".bgcode", ".gcode"]
        .iter()
        .find(|e| lower.ends_with(*e))
        .map(|e| &old_name[old_name.len() - e.len()..])
        .or_else(|| old_name.rfind('.').map(|i| &old_name[i..]))
        .unwrap_or("");
    let name = if !ext.is_empty()
        && !new
            .to_ascii_lowercase()
            .ends_with(&ext.to_ascii_lowercase())
    {
        format!("{new}{ext}")
    } else {
        new.to_string()
    };
    if naming::role_of(&name) != naming::role_of(old_name) {
        return Err("Keep the file's ending, so it stays the same kind of file.".into());
    }
    let dir = path
        .rsplit_once('/')
        .map(|(d, _)| d.to_string())
        .unwrap_or_default();
    let new_path = if dir.is_empty() {
        name.clone()
    } else {
        format!("{dir}/{name}")
    };
    if new_path == path {
        return Ok(a.clone());
    }
    let base = root.join(&a.folder);
    if base.join(&new_path).exists()
        || a.files
            .iter()
            .any(|x| x.path != path && x.path.eq_ignore_ascii_case(&new_path))
    {
        return Err(format!("There's already a {name} there."));
    }
    fs::rename(base.join(path), base.join(&new_path))
        .map_err(|e| format!("Couldn't rename it: {e}"))?;
    let mut a = a.clone();
    for f in a.files.iter_mut().filter(|f| f.path == path) {
        f.path = new_path.clone();
    }
    for p in a.parts.iter_mut().filter(|p| p.path == path) {
        p.path = new_path.clone();
    }
    if a.cover.as_deref() == Some(path) {
        a.cover = Some(new_path.clone());
    }
    let mut rev_id: Option<String> = None;
    for r in a.revisions.iter_mut().filter(|r| r.file == path) {
        if !r.renamed_from.iter().any(|old| old == path) {
            r.renamed_from.push(path.to_string());
        }
        r.file = new_path.clone();
        rev_id = Some(r.id.clone());
    }
    work::on_renamed(root, &a, path, &new_path, rev_id.as_deref())?;
    write_mirror(root, &a)?;
    Ok(a)
}

fn trash_dir(root: &Path, a: &Artifact) -> std::path::PathBuf {
    root.join(&a.folder).join(work::TRASH)
}

fn trash_book(d: &Path) -> BTreeMap<String, Trashed> {
    fs::read(d.join(TRASH_BOOK))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

/// Moves a file to the model's trash. A revision's file leaves the revision
/// in the history, marked removed; the newest on main stays.
pub fn delete(root: &Path, a: &Artifact, device: &str, path: &str) -> Result<Artifact> {
    if a.is_linked() {
        return Err(
            "This model is linked where it is, so SpoolBook doesn't delete files in your folder."
                .into(),
        );
    }
    let f = a
        .files
        .iter()
        .find(|f| f.path == path)
        .ok_or("That file isn't in this model.")?
        .clone();
    let mut a = a.clone();
    if f.is_linked() {
        // Never touch the user's original file: remove only the entry from this model.
        a.files.retain(|x| x.path != path);
        a.parts.retain(|p| p.path != path);
        write_mirror(root, &a)?;
        return Ok(a);
    }
    if is_revision_role(&f.role) {
        let r = a
            .revisions
            .iter()
            .find(|r| r.file == path)
            .cloned()
            .ok_or("That revision isn't in the history.")?;
        if a.branches.get(&r.branch) == Some(&r.id) {
            if r.branch == "main" {
                return Err(
                    "It's the newest revision on main. Keep or overwrite another one first.".into(),
                );
            }
            // The only file left on a variant: the variant goes.
            if a.revisions
                .iter()
                .any(|x| x.branch == r.branch && x.id != r.id && !x.removed)
            {
                return Err(format!("It's the newest on {}. Delete the older ones on that branch first, or keep a new revision.", r.branch));
            }
            a.branches.remove(&r.branch);
        }
        for x in a.revisions.iter_mut().filter(|x| x.id == r.id) {
            x.removed = true;
        }
    }
    let d = trash_dir(root, &a);
    fs::create_dir_all(&d).map_err(|e| e.to_string())?;
    let stamp: String = spoolbook_core::library::now_rfc3339()
        .replace([':', '-'], "")
        .chars()
        .take(15)
        .collect();
    let name = path.rsplit('/').next().unwrap_or(path);
    let mut tname = format!("{stamp}_{name}");
    let mut n = 2;
    while d.join(&tname).exists() {
        tname = format!("{stamp}-{n}_{name}");
        n += 1;
    }
    fs::rename(root.join(&a.folder).join(path), d.join(&tname))
        .map_err(|e| format!("Couldn't move it to the trash: {e}"))?;
    let mut b = trash_book(&d);
    b.insert(
        tname.clone(),
        Trashed {
            file: tname,
            from: path.into(),
            at: spoolbook_core::library::now_rfc3339(),
            size: f.size,
        },
    );
    fs::write(
        d.join(TRASH_BOOK),
        serde_json::to_vec_pretty(&b).map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())?;
    refresh_files(root, &a, device)
}

/// What's in the model's trash, newest first.
pub fn trash(root: &Path, a: &Artifact) -> Vec<Trashed> {
    let d = trash_dir(root, a);
    let b = trash_book(&d);
    let mut out: Vec<Trashed> = fs::read_dir(&d)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().into_owned();
            if name == TRASH_BOOK || name.starts_with('.') {
                return None;
            }
            let m = e.metadata().ok()?;
            Some(
                b.get(&name)
                    .cloned()
                    .map(|mut t| {
                        t.size = m.len();
                        t
                    })
                    .unwrap_or_else(|| Trashed {
                        // Overwritten revisions: "<stamp>_<name>".
                        from: name
                            .split_once('_')
                            .map(|(_, n)| n.to_string())
                            .unwrap_or_else(|| name.clone()),
                        at: String::new(),
                        size: m.len(),
                        file: name,
                    }),
            )
        })
        .collect();
    out.sort_by(|x, y| y.file.cmp(&x.file));
    out
}

/// Puts a file back from the trash: where it was, or beside it when that
/// name is taken now. A removed revision comes back into the history.
pub fn restore(root: &Path, a: &Artifact, device: &str, file: &str) -> Result<Artifact> {
    if file.contains(['/', '\\']) || file.starts_with('.') || file == TRASH_BOOK {
        return Err("That isn't in the trash.".into());
    }
    let d = trash_dir(root, a);
    let src = d.join(file);
    if !src.is_file() {
        return Err("That isn't in the trash any more.".into());
    }
    let t = trash(root, a)
        .into_iter()
        .find(|t| t.file == file)
        .ok_or("That isn't in the trash.")?;
    spoolbook_core::store::check_path(&t.from).map_err(|e| e.to_string())?;
    let base = root.join(&a.folder);
    let mut dest = t.from.clone();
    if base.join(&dest).exists() {
        let (dir, name) = dest
            .rsplit_once('/')
            .map(|(d, n)| (format!("{d}/"), n.to_string()))
            .unwrap_or((String::new(), dest.clone()));
        let (stem, ext) = name
            .rsplit_once('.')
            .map(|(s, e)| (s.to_string(), format!(".{e}")))
            .unwrap_or((name.clone(), String::new()));
        let mut n = 2;
        loop {
            dest = format!("{dir}{stem} (restored {n}){ext}");
            if !base.join(&dest).exists() {
                break;
            }
            n += 1;
        }
    }
    if let Some(parent) = base.join(&dest).parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    fs::rename(&src, base.join(&dest)).map_err(|e| format!("Couldn't put it back: {e}"))?;
    let mut b = trash_book(&d);
    if b.remove(file).is_some() {
        let _ = fs::write(
            d.join(TRASH_BOOK),
            serde_json::to_vec_pretty(&b).unwrap_or_default(),
        );
    }
    let mut a = a.clone();
    if dest == t.from {
        for r in a
            .revisions
            .iter_mut()
            .filter(|r| r.file == dest && r.removed)
        {
            r.removed = false;
            if !a.branches.contains_key(&r.branch) {
                a.branches.insert(r.branch.clone(), r.id.clone());
            }
        }
    }
    refresh_files(root, &a, device)
}

/// Permanently removes one file from the model's trash folder.
pub fn purge(root: &Path, a: &Artifact, file: &str) -> Result<()> {
    if file.is_empty() || file.contains('/') || file.contains('\\') || file.contains("..") {
        return Err("That isn't in the trash.".into());
    }
    let d = trash_dir(root, a);
    let src = d.join(file);
    if src.is_file() {
        fs::remove_file(&src).map_err(|e| format!("Couldn't delete it: {e}"))?;
    }
    let mut b = trash_book(&d);
    if b.remove(file).is_some() {
        let _ = fs::write(
            d.join(TRASH_BOOK),
            serde_json::to_vec_pretty(&b).unwrap_or_default(),
        );
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{FileEntry, Revision};
    use std::collections::BTreeMap;

    fn mk_tmp(tag: &str) -> std::path::PathBuf {
        let p = std::env::temp_dir().join(format!(
            "spoolbook-vault-rename-{tag}-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&p).unwrap();
        p
    }

    fn seed_artifact(root: &Path) -> Artifact {
        let folder = "personal/other/widget";
        let model_dir = root.join(folder);
        fs::create_dir_all(&model_dir).unwrap();
        let bytes = b"fake-3mf-v1";
        fs::write(model_dir.join("widget.3mf"), bytes).unwrap();
        fs::write(model_dir.join("other.3mf"), b"other-3mf").unwrap();
        let (size, sha) = crate::sha_file(&model_dir.join("widget.3mf")).unwrap();
        let (osize, osha) = crate::sha_file(&model_dir.join("other.3mf")).unwrap();
        let mut branches = BTreeMap::new();
        branches.insert("main".into(), "r1".into());
        Artifact {
            id: "art1".into(),
            title: "Widget".into(),
            ownership: "personal".into(),
            category: "other".into(),
            store: "s1".into(),
            folder: folder.into(),
            files: vec![
                FileEntry {
                    path: "widget.3mf".into(),
                    size,
                    sha256: sha.clone(),
                    role: "base".into(),
                    ..Default::default()
                },
                FileEntry {
                    path: "other.3mf".into(),
                    size: osize,
                    sha256: osha,
                    role: "revision".into(),
                    ..Default::default()
                },
            ],
            branches,
            revisions: vec![Revision {
                id: "r1".into(),
                branch: "main".into(),
                parents: vec![],
                file: "widget.3mf".into(),
                sha256: sha,
                created_at: "2026-12-22T00:00:00Z".into(),
                ..Default::default()
            }],
            created_at: "2026-12-22T00:00:00Z".into(),
            ..Default::default()
        }
    }

    #[test]
    fn rename_3mf_updates_refs_history_and_refuses_collision() {
        let root = mk_tmp("refs");
        let a = seed_artifact(&root);
        let model_dir = root.join(&a.folder);

        // Collision refused (case-insensitive too)
        let err = edit(
            &root,
            &a,
            "widget.3mf",
            &FileEdit {
                rename: Some("other".into()),
                ..Default::default()
            },
        )
        .unwrap_err();
        assert!(err.contains("already"), "unexpected err: {err}");
        assert!(model_dir.join("widget.3mf").is_file());

        // Rename without extension preserves .3mf and updates files + revisions + renamed_from
        let next = edit(
            &root,
            &a,
            "widget.3mf",
            &FileEdit {
                rename: Some("widget-tall".into()),
                ..Default::default()
            },
        )
        .unwrap();
        assert!(!model_dir.join("widget.3mf").exists());
        assert!(model_dir.join("widget-tall.3mf").is_file());
        assert_eq!(next.files[0].path, "widget-tall.3mf");
        assert_eq!(next.revisions[0].file, "widget-tall.3mf");
        assert_eq!(next.revisions[0].renamed_from, vec!["widget.3mf"]);

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn save_to_old_path_and_sliced_return_still_match_after_rename() {
        let root = mk_tmp("alias");
        let a = seed_artifact(&root);

        // Open a working copy before rename (simulates OrcaSlicer holding old path open)
        let copy = work::open_copy(&root, &a, "dev1", "widget.3mf").unwrap();
        assert_eq!(copy.file_name().unwrap(), "widget.3mf");

        // Rename the kept 3MF while slicer still has old path open
        let next = edit(
            &root,
            &a,
            "widget.3mf",
            &FileEdit {
                rename: Some("widget-v2".into()),
                ..Default::default()
            },
        )
        .unwrap();

        // Slicer saves updated bytes to the old working copy path
        fs::write(&copy, b"fake-3mf-v2-saved-from-orca").unwrap();
        let listed = work::list(&root, &next);
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].from, "widget-v2.3mf");
        assert_eq!(listed[0].rev.as_deref(), Some("r1"));
        assert!(listed[0].changed);

        // Overwrite from old working copy still targets the renamed revision
        let overwritten = work::overwrite(&root, &next, "widget.3mf", "Tweaked supports", "dev1").unwrap();
        assert_eq!(overwritten.revisions[0].file, "widget-v2.3mf");
        assert_eq!(
            fs::read(root.join(&overwritten.folder).join("widget-v2.3mf")).unwrap(),
            b"fake-3mf-v2-saved-from-orca"
        );

        // Returning sliced file with old stem still matches the renamed model/file
        let matched = crate::sliced::find_model(&root, &[overwritten.clone()], "widget_PLA_12m.gcode.3mf", None);
        assert_eq!(matched, Some((0, "widget-v2.3mf".into())));

        // Even a fresh save to the old filename in .spoolbook/work/ (without work.json entry) is caught via alias
        let work_old = work::dir(&root, &overwritten).join("widget.3mf");
        fs::write(&work_old, b"fresh-save-to-old-name").unwrap();
        let listed2 = work::list(&root, &overwritten);
        assert_eq!(listed2[0].from, "widget-v2.3mf");
        assert_eq!(listed2[0].rev.as_deref(), Some("r1"));

        let _ = fs::remove_dir_all(&root);
    }
}
