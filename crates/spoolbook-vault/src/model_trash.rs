//! Whole-model Trash inside a model store (`<root>/.spoolbook-trash/`).
//!
//! Moving a model to Trash renames its folder on the same disk into
//! `<root>/.spoolbook-trash/<stamp>_<id>/files` and writes `manifest.json`
//! beside it. It never copies and deletes, and it never follows symlinks.

use std::fs;
use std::path::{Component, Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::{prune_empty, write_mirror, Artifact, Result};

/// Top-level hidden folder inside a model store that holds trashed models.
/// Because its name starts with `.`, `naming::is_junk` skips it in `walk`,
/// `find_models`, and folder watchers.
pub const TRASH_DIR: &str = ".spoolbook-trash";

/// Manifest written beside `files/` in `<root>/.spoolbook-trash/<id>/manifest.json`.
/// The window reads the same names (`ModelTrashManifest` in `types.ts`).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Manifest {
    /// Entry directory name under `.spoolbook-trash/`, e.g. `2026-12-31T15-45-00Z_widget`.
    pub id: String,
    /// Snapshot of the model record at the time it was moved to Trash.
    #[serde(rename = "artifact")]
    pub record: Artifact,
    /// Original relative folder inside the store.
    #[serde(rename = "from_folder")]
    pub folder: String,
    /// Total bytes of regular files inside the trashed folder in the store.
    pub size: u64,
    /// Number of regular user files inside the trashed folder (outside `.spoolbook/`).
    #[serde(rename = "files_count")]
    pub file_count: usize,
    /// Device or person that moved the model to Trash.
    #[serde(rename = "deleted_by")]
    pub by: String,
    /// RFC 3339 timestamp when the model was moved to Trash.
    #[serde(rename = "deleted_at")]
    pub at: String,
    /// True when the model was linked to an external folder (only the placeholder moved).
    pub linked: bool,
}

fn validate_id(id: &str) -> Result<()> {
    if id.is_empty()
        || id == "."
        || id == ".."
        || id.starts_with('.')
        || id.contains('/')
        || id.contains('\\')
        || id.contains('\0')
        || id.contains("..")
    {
        return Err("Invalid model trash id.".into());
    }
    Ok(())
}

fn validate_rel_folder(folder: &str) -> Result<()> {
    if folder.is_empty() || folder.contains('\\') || folder.contains('\0') {
        return Err("Invalid model folder path.".into());
    }
    let p = Path::new(folder);
    let mut count = 0usize;
    for comp in p.components() {
        match comp {
            Component::Normal(s) => {
                let name = s.to_string_lossy();
                if name.is_empty() || name == "." || name == ".." || name == TRASH_DIR {
                    return Err("Invalid model folder path.".into());
                }
                count += 1;
            }
            _ => return Err("Invalid model folder path.".into()),
        }
    }
    if count == 0 {
        return Err("Invalid model folder path.".into());
    }
    Ok(())
}

fn sanitize_stamp(at: &str) -> String {
    let s: String = at
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '-'
            }
        })
        .collect();
    let trimmed = s.trim_matches('-');
    if trimmed.is_empty() {
        "trashed".into()
    } else {
        trimmed.to_string()
    }
}

fn sanitize_record_id(id: &str) -> String {
    let s: String = id
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .collect();
    let trimmed = s.trim_matches(|c: char| c == '.' || c == '_');
    if trimmed.is_empty() {
        "model".into()
    } else {
        trimmed.to_string()
    }
}

/// Counts total regular-file bytes (including `.spoolbook/`) and user-file count
/// (excluding `.spoolbook/` internals), never following symlinks.
fn measure_dir(dir: &Path) -> (u64, usize) {
    let mut bytes = 0u64;
    let mut user_files = 0usize;
    let mut stack = vec![(dir.to_path_buf(), false)];
    while let Some((cur, in_meta)) = stack.pop() {
        let Ok(rd) = fs::read_dir(&cur) else {
            continue;
        };
        for entry in rd.flatten() {
            let p = entry.path();
            let Ok(md) = fs::symlink_metadata(&p) else {
                continue;
            };
            if md.file_type().is_symlink() {
                continue;
            }
            let name = entry.file_name().to_string_lossy().into_owned();
            let child_meta = in_meta || name == ".spoolbook";
            if md.is_dir() {
                stack.push((p, child_meta));
            } else if md.is_file() {
                bytes = bytes.saturating_add(md.len());
                if !child_meta && !crate::naming::is_junk(&name) {
                    user_files += 1;
                }
            }
        }
    }
    (bytes, user_files)
}

fn write_manifest_atomic(entry_dir: &Path, manifest: &Manifest) -> Result<()> {
    let bytes = spoolbook_core::library::to_pretty(manifest).map_err(|e| e.to_string())?;
    let tmp = entry_dir.join("manifest.json.tmp");
    let dst = entry_dir.join("manifest.json");
    fs::write(&tmp, bytes).map_err(|e| format!("Couldn't write trash manifest: {e}"))?;
    fs::rename(&tmp, &dst).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        format!("Couldn't save trash manifest: {e}")
    })?;
    Ok(())
}

/// Removes a directory tree without ever following a symlink.
/// Symlinks inside the tree are unlinked themselves rather than traversed.
fn remove_dir_no_follow(dir: &Path) -> Result<()> {
    let md = fs::symlink_metadata(dir).map_err(|e| e.to_string())?;
    if md.file_type().is_symlink() {
        return Err("Refusing to purge a symlink.".into());
    }
    if !md.is_dir() {
        return Err("Expected a directory in Trash.".into());
    }
    let rd = fs::read_dir(dir).map_err(|e| e.to_string())?;
    for entry in rd {
        let entry = entry.map_err(|e| e.to_string())?;
        let p = entry.path();
        let child_md = fs::symlink_metadata(&p).map_err(|e| e.to_string())?;
        if child_md.file_type().is_symlink() || !child_md.is_dir() {
            fs::remove_file(&p).map_err(|e| format!("Couldn't remove {}: {e}", p.display()))?;
        } else {
            remove_dir_no_follow(&p)?;
        }
    }
    fs::remove_dir(dir).map_err(|e| format!("Couldn't remove {}: {e}", dir.display()))
}

fn pick_entry_id(trash_root: &Path, stamp: &str, record_id: &str) -> String {
    let base = format!("{}_{}", sanitize_stamp(stamp), sanitize_record_id(record_id));
    if !trash_root.join(&base).exists() {
        return base;
    }
    for n in 2..10_000 {
        let cand = format!("{base}_{n}");
        if !trash_root.join(&cand).exists() {
            return cand;
        }
    }
    format!("{base}_{}", std::process::id())
}

fn pick_free_folder(root: &Path, desired: &str) -> String {
    if !root.join(desired).exists() {
        return desired.to_string();
    }
    let (parent, leaf) = match desired.rsplit_once('/') {
        Some((p, l)) => (Some(p), l),
        None => (None, desired),
    };
    for n in 2..10_000 {
        let cand = match parent {
            Some(p) => format!("{p}/{leaf}-{n}"),
            None => format!("{leaf}-{n}"),
        };
        if !root.join(&cand).exists() {
            return cand;
        }
    }
    match parent {
        Some(p) => format!("{p}/{leaf}-restored"),
        None => format!("{leaf}-restored"),
    }
}

/// Returns the path to a trashed model's `files/` directory when `trash_id` is a
/// valid non-symlink entry with a manifest.
pub fn entry_files_dir(root: &Path, trash_id: &str) -> Result<PathBuf> {
    validate_id(trash_id)?;
    let trash_root = root.join(TRASH_DIR);
    let tr_md = fs::symlink_metadata(&trash_root)
        .map_err(|_| "That trashed model wasn't found.".to_string())?;
    if tr_md.file_type().is_symlink() || !tr_md.is_dir() {
        return Err("That trashed model wasn't found.".into());
    }
    let entry_dir = trash_root.join(trash_id);
    let md = fs::symlink_metadata(&entry_dir)
        .map_err(|_| "That trashed model wasn't found.".to_string())?;
    if md.file_type().is_symlink() || !md.is_dir() {
        return Err("That trashed model wasn't found.".into());
    }
    let manifest_path = entry_dir.join("manifest.json");
    let m_md = fs::symlink_metadata(&manifest_path)
        .map_err(|_| "That trashed model has no manifest.".to_string())?;
    if m_md.file_type().is_symlink() || !m_md.is_file() {
        return Err("That trashed model has no manifest.".into());
    }
    Ok(entry_dir.join("files"))
}

/// Reads a single trashed model's manifest by its trash entry id.
pub fn read_manifest(root: &Path, trash_id: &str) -> Result<Manifest> {
    validate_id(trash_id)?;
    let trash_root = root.join(TRASH_DIR);
    let tr_md = fs::symlink_metadata(&trash_root)
        .map_err(|_| "That trashed model wasn't found.".to_string())?;
    if tr_md.file_type().is_symlink() || !tr_md.is_dir() {
        return Err("That trashed model wasn't found.".into());
    }
    let entry_dir = trash_root.join(trash_id);
    let md = fs::symlink_metadata(&entry_dir)
        .map_err(|_| "That trashed model wasn't found.".to_string())?;
    if md.file_type().is_symlink() || !md.is_dir() {
        return Err("That trashed model wasn't found.".into());
    }
    let manifest_path = entry_dir.join("manifest.json");
    let m_md = fs::symlink_metadata(&manifest_path)
        .map_err(|_| "That trashed model has no manifest.".to_string())?;
    if m_md.file_type().is_symlink() || !m_md.is_file() {
        return Err("That trashed model has no manifest.".into());
    }
    let bytes = fs::read(&manifest_path).map_err(|e| format!("Couldn't read trash manifest: {e}"))?;
    let m: Manifest =
        serde_json::from_slice(&bytes).map_err(|e| format!("Couldn't parse trash manifest: {e}"))?;
    if m.id != trash_id {
        return Err("Trash manifest id does not match folder name.".into());
    }
    Ok(m)
}

/// Moves a model's folder inside `root` into `<root>/.spoolbook-trash/<stamp>_<id>/files`
/// using `fs::rename` only (never copy and delete) and writes `manifest.json` beside it.
///
/// For linked models, only the placeholder folder inside the store is moved; the external
/// linked folder and its files are never touched.
pub fn trash_model(root: &Path, record: &Artifact, by: &str, at: &str) -> Result<Manifest> {
    if !root.is_dir() {
        return Err(format!(
            "The model store isn't reachable at {}. Is the drive or share connected?",
            root.display()
        ));
    }
    validate_rel_folder(&record.folder)?;
    let src = root.join(&record.folder);
    let src_md = fs::symlink_metadata(&src)
        .map_err(|e| format!("Couldn't find {} in the model store: {e}", record.title))?;
    if src_md.file_type().is_symlink() {
        return Err("Refusing to move a symlinked model folder to Trash.".into());
    }
    if !src_md.is_dir() {
        return Err(format!("{} isn't a folder in the model store.", record.folder));
    }

    let trash_root = root.join(TRASH_DIR);
    if trash_root.exists() {
        let tr_md = fs::symlink_metadata(&trash_root).map_err(|e| e.to_string())?;
        if tr_md.file_type().is_symlink() || !tr_md.is_dir() {
            return Err("The model store's Trash folder isn't a regular directory.".into());
        }
    } else {
        fs::create_dir_all(&trash_root)
            .map_err(|e| format!("Couldn't create the model store's Trash folder: {e}"))?;
    }

    let entry_id = pick_entry_id(&trash_root, at, &record.id);
    let entry_dir = trash_root.join(&entry_id);
    fs::create_dir(&entry_dir).map_err(|e| format!("Couldn't prepare Trash folder: {e}"))?;
    let dst = entry_dir.join("files");

    // Rename only on the same disk; if it fails, remove our empty staging dir and leave everything untouched.
    if let Err(e) = fs::rename(&src, &dst) {
        let _ = fs::remove_dir(&entry_dir);
        return Err(format!(
            "Couldn't move {} to Trash (folder rename failed): {e}",
            record.title
        ));
    }

    let (size, file_count) = measure_dir(&dst);
    let manifest = Manifest {
        id: entry_id,
        record: record.clone(),
        folder: record.folder.clone(),
        size,
        file_count,
        by: by.to_string(),
        at: at.to_string(),
        linked: record.is_linked(),
    };

    if let Err(e) = write_manifest_atomic(&entry_dir, &manifest) {
        // Roll back the rename so nothing is lost.
        let _ = fs::rename(&dst, &src);
        let _ = fs::remove_dir(&entry_dir);
        return Err(e);
    }

    prune_empty(root, src.parent());
    Ok(manifest)
}

/// Lists all valid trashed models in `<root>/.spoolbook-trash/`, newest first.
pub fn list(root: &Path) -> Vec<Manifest> {
    let trash_root = root.join(TRASH_DIR);
    let Ok(tr_md) = fs::symlink_metadata(&trash_root) else {
        return Vec::new();
    };
    if tr_md.file_type().is_symlink() || !tr_md.is_dir() {
        return Vec::new();
    }
    let Ok(rd) = fs::read_dir(&trash_root) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for entry in rd.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if validate_id(&name).is_err() {
            continue;
        }
        if let Ok(m) = read_manifest(root, &name) {
            out.push(m);
        }
    }
    out.sort_by(|a, b| b.at.cmp(&a.at));
    out
}

/// Restores a trashed model back to its original folder inside `root`, or to a free
/// sibling folder when the original folder name is already taken. Updates `folder`
/// on the returned record and in `.spoolbook/model.json`.
pub fn restore(root: &Path, trash_id: &str) -> Result<Artifact> {
    if !root.is_dir() {
        return Err(format!(
            "The model store isn't reachable at {}. Is the drive or share connected?",
            root.display()
        ));
    }
    let manifest = read_manifest(root, trash_id)?;
    validate_rel_folder(&manifest.folder)?;
    let entry_dir = root.join(TRASH_DIR).join(trash_id);
    let src = entry_dir.join("files");
    let src_md = fs::symlink_metadata(&src)
        .map_err(|_| "The trashed model's files are missing.".to_string())?;
    if src_md.file_type().is_symlink() || !src_md.is_dir() {
        return Err("The trashed model's files are missing.".into());
    }

    let chosen_folder = pick_free_folder(root, &manifest.folder);
    let dst = root.join(&chosen_folder);
    if let Some(parent) = dst.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Couldn't recreate model folder path: {e}"))?;
    }

    fs::rename(&src, &dst).map_err(|e| {
        format!(
            "Couldn't restore {} from Trash (folder rename failed): {e}",
            manifest.record.title
        )
    })?;

    let mut record = manifest.record;
    if record.folder != chosen_folder {
        record.folder = chosen_folder;
    }
    if let Err(e) = write_mirror(root, &record) {
        // Mirror write failed; move folder back into Trash so state stays consistent.
        let _ = fs::rename(&dst, &src);
        prune_empty(root, dst.parent());
        return Err(e);
    }

    // Remove the now-empty trash wrapper (only manifest.json remains).
    let _ = fs::remove_file(entry_dir.join("manifest.json"));
    let _ = fs::remove_dir(&entry_dir);
    Ok(record)
}

/// Permanently deletes one trashed model entry from `<root>/.spoolbook-trash/`.
///
/// Only accepts a direct child of `.spoolbook-trash` with a valid id and a valid
/// `manifest.json`, never follows symlinks, and never removes anything outside that entry.
pub fn purge(root: &Path, trash_id: &str) -> Result<()> {
    if !root.is_dir() {
        return Err(format!(
            "The model store isn't reachable at {}. Is the drive or share connected?",
            root.display()
        ));
    }
    validate_id(trash_id)?;
    let trash_root = root.join(TRASH_DIR);
    let tr_md = fs::symlink_metadata(&trash_root)
        .map_err(|_| "That trashed model wasn't found.".to_string())?;
    if tr_md.file_type().is_symlink() || !tr_md.is_dir() {
        return Err("Refusing to purge from a symlinked Trash directory.".into());
    }
    let entry_dir = trash_root.join(trash_id);
    if entry_dir.parent() != Some(trash_root.as_path()) {
        return Err("Invalid model trash id.".into());
    }
    let md = fs::symlink_metadata(&entry_dir)
        .map_err(|_| "That trashed model wasn't found.".to_string())?;
    if md.file_type().is_symlink() {
        return Err("Refusing to purge a symlink in Trash.".into());
    }
    if !md.is_dir() {
        return Err("That trashed model wasn't found.".into());
    }
    // Require a valid non-symlink manifest.json matching trash_id before deleting anything.
    let _manifest = read_manifest(root, trash_id)?;
    // The files go first: when one can't be deleted, the manifest is still
    // there, and Trash still lists what's left.
    let files = entry_dir.join("files");
    if fs::symlink_metadata(&files).is_ok_and(|m| m.is_dir()) {
        remove_dir_no_follow(&files)?;
    }
    remove_dir_no_follow(&entry_dir)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        add_revision, files, find_models, ingest, refresh_files, watch, work, Plan,
    };

    fn make_plan(title: &str) -> Plan {
        Plan {
            title: title.into(),
            category: "tools".into(),
            ..Default::default()
        }
    }

    #[test]
    fn round_trip_with_revisions_parts_pictures_working_copies_and_own_trash() {
        let dir = tempfile::tempdir().unwrap();
        let store = dir.path().join("store");
        let src = dir.path().join("src");
        fs::create_dir_all(&store).unwrap();
        fs::create_dir_all(&src).unwrap();

        // Seed a folder with a part, an image, and a guide.
        fs::write(src.join("bracket.stl"), b"solid b\nendsolid b\n").unwrap();
        fs::write(src.join("extra.stl"), b"solid e\nendsolid e\n").unwrap();
        fs::write(src.join("photo.png"), b"\x89PNG\r\n\x1a\n").unwrap();

        let art = ingest(&src, &store, "st1", &make_plan("Bracket"), &|_| false, "mac").unwrap();
        // Add a revision (minimal zip-like .3mf? Let's write a valid empty zip for .3mf).
        let proj = dir.path().join("bracket.3mf");
        {
            let f = fs::File::create(&proj).unwrap();
            let mut z = zip::ZipWriter::new(f);
            z.start_file("3D/3dmodel.model", zip::write::SimpleFileOptions::default())
                .unwrap();
            std::io::Write::write_all(&mut z, b"<model/>").unwrap();
            z.finish().unwrap();
        }
        let art = add_revision(&store, &art, &proj, "main", None, "v1", "mac").unwrap();
        // Create a working copy under .spoolbook/work/ and a file in the model's own .spoolbook/trash/.
        let _wc_path = work::open_copy(&store, &art, "mac", &art.revisions[0].file).unwrap();
        let art = files::delete(&store, &art, "mac", "source/extra.stl").unwrap();
        assert!(!files::trash(&store, &art).is_empty());

        let orig_folder = art.folder.clone();
        let m = trash_model(&store, &art, "mac", "2026-12-31T15:45:00Z").unwrap();
        assert!(!m.linked);
        assert_eq!(m.folder, orig_folder);
        assert_eq!(m.by, "mac");
        assert!(m.file_count >= 2);
        assert!(m.size > 0);
        assert!(!store.join(&orig_folder).exists());

        // find_models, walk, and watch::candidates must never see .spoolbook-trash.
        assert!(find_models(&store).is_empty());
        assert!(crate::walk(&store).unwrap().is_empty());
        assert!(watch::candidates(&store, &watch::Watcher::default()).unwrap().is_empty());

        let listed = list(&store);
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].id, m.id);

        // Restore brings everything back intact.
        let restored = restore(&store, &m.id).unwrap();
        assert_eq!(restored.id, art.id);
        assert_eq!(restored.folder, orig_folder);
        assert_eq!(restored.revisions.len(), 1);
        assert!(!files::trash(&store, &restored).is_empty());
        assert!(!work::list(&store, &restored).is_empty());
        assert!(store.join(&orig_folder).join("source/bracket.stl").is_file());
        assert!(list(&store).is_empty());
        assert_eq!(find_models(&store).len(), 1);
    }

    #[test]
    fn restore_picks_free_sibling_when_folder_is_taken_and_updates_mirror() {
        let dir = tempfile::tempdir().unwrap();
        let store = dir.path().join("store");
        let src = dir.path().join("src");
        fs::create_dir_all(&store).unwrap();
        fs::create_dir_all(&src).unwrap();
        fs::write(src.join("part.stl"), b"solid p\nendsolid p\n").unwrap();

        let art = ingest(&src, &store, "st1", &make_plan("Clip"), &|_| false, "mac").unwrap();
        let orig_folder = art.folder.clone();
        let m = trash_model(&store, &art, "mac", "2026-12-31T16:00:00Z").unwrap();

        // Someone creates a new folder at the original path.
        fs::create_dir_all(store.join(&orig_folder)).unwrap();
        fs::write(store.join(&orig_folder).join("other.txt"), b"occupier").unwrap();

        let restored = restore(&store, &m.id).unwrap();
        assert_ne!(restored.folder, orig_folder);
        assert!(restored.folder.ends_with("-2"));
        assert!(store.join(&restored.folder).join("source/part.stl").is_file());
        // Mirror inside restored folder has the updated folder path.
        let mirror: Artifact = serde_json::from_slice(
            &fs::read(store.join(&restored.folder).join(crate::MIRROR)).unwrap(),
        )
        .unwrap();
        assert_eq!(mirror.folder, restored.folder);
        // Occupier untouched.
        assert_eq!(
            fs::read(store.join(&orig_folder).join("other.txt")).unwrap(),
            b"occupier"
        );
    }

    #[test]
    fn linked_model_trash_and_purge_never_touch_original_files() {
        let dir = tempfile::tempdir().unwrap();
        let store = dir.path().join("store");
        let linked_dir = dir.path().join("my-models");
        fs::create_dir_all(&store).unwrap();
        fs::create_dir_all(&linked_dir).unwrap();
        let precious = linked_dir.join("precious.stl");
        fs::write(&precious, b"solid precious\nendsolid precious\n").unwrap();

        let mut plan = make_plan("Linked Thing");
        plan.link = true;
        let art = ingest(&linked_dir, &store, "st1", &plan, &|_| false, "mac").unwrap();
        assert!(art.is_linked());

        let m = trash_model(&store, &art, "mac", "2026-12-31T16:05:00Z").unwrap();
        assert!(m.linked);
        assert!(!store.join(&art.folder).exists());
        assert_eq!(fs::read(&precious).unwrap(), b"solid precious\nendsolid precious\n");

        // Refresh files on another model / check store doesn't see .spoolbook-trash.
        assert!(find_models(&store).is_empty());

        // Purge removes only the placeholder in .spoolbook-trash; original survives!
        purge(&store, &m.id).unwrap();
        assert!(list(&store).is_empty());
        assert!(precious.is_file());
        assert_eq!(fs::read(&precious).unwrap(), b"solid precious\nendsolid precious\n");
    }

    #[test]
    fn purge_rejects_traversal_missing_manifest_and_symlinks() {
        let dir = tempfile::tempdir().unwrap();
        let store = dir.path().join("store");
        let outside = dir.path().join("outside");
        fs::create_dir_all(store.join(TRASH_DIR)).unwrap();
        fs::create_dir_all(&outside).unwrap();
        let victim = outside.join("keep.txt");
        fs::write(&victim, b"must survive").unwrap();

        assert!(purge(&store, "..").is_err());
        assert!(purge(&store, "a/b").is_err());
        assert!(purge(&store, ".hidden").is_err());
        assert!(purge(&store, "").is_err());

        // Directory with no manifest.json is refused.
        let no_manifest = store.join(TRASH_DIR).join("no-manifest");
        fs::create_dir_all(&no_manifest).unwrap();
        fs::write(no_manifest.join("file.txt"), b"x").unwrap();
        assert!(purge(&store, "no-manifest").is_err());
        assert!(no_manifest.join("file.txt").is_file());

        // Symlink inside .spoolbook-trash pointing outside is refused and target survives.
        #[cfg(unix)]
        {
            let link_entry = store.join(TRASH_DIR).join("sym-entry");
            std::os::unix::fs::symlink(&outside, &link_entry).unwrap();
            assert!(purge(&store, "sym-entry").is_err());
            assert!(victim.is_file());
            assert_eq!(fs::read(&victim).unwrap(), b"must survive");
        }
    }

    #[test]
    fn refresh_files_ignores_model_trash_and_disconnected_store_errors_cleanly() {
        let dir = tempfile::tempdir().unwrap();
        let store = dir.path().join("store");
        let src = dir.path().join("src");
        fs::create_dir_all(&store).unwrap();
        fs::create_dir_all(&src).unwrap();
        fs::write(src.join("a.stl"), b"solid a\nendsolid a\n").unwrap();

        let art1 = ingest(&src, &store, "st1", &make_plan("One"), &|_| false, "mac").unwrap();
        let art2 = ingest(&src, &store, "st1", &make_plan("Two"), &|_| false, "mac").unwrap();
        let _m = trash_model(&store, &art1, "mac", "2026-12-31T16:10:00Z").unwrap();

        // Check files on remaining model works and never sees .spoolbook-trash.
        let refreshed = refresh_files(&store, &art2, "mac").unwrap();
        assert!(refreshed.files.iter().all(|f| !f.path.contains(TRASH_DIR)));

        // Disconnected store root gives a clear message.
        let missing = dir.path().join("unplugged-drive");
        let err = trash_model(&missing, &art2, "mac", "2026-12-31T16:11:00Z").unwrap_err();
        assert!(err.to_lowercase().contains("reachable"), "{err}");
    }
}
