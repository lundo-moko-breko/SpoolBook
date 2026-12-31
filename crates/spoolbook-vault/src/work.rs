//! Working copies (spec §4.8: kept files are never opened in place). A file
//! opened in a slicer is copied into the model's `.spoolbook/work/` first;
//! when the slicer saves it there, the Vault offers to keep it as a new
//! revision or throw it away. New projects built from parts land there too.

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::{naming, sha_file, Artifact, Result};

pub const WORK: &str = ".spoolbook/work";
const BOOK: &str = "work.json";
const ALIASES: &str = "aliases.json";
/// How long a rename alias stays active so a slicer saving to the old path still matches.
pub const ALIAS_TTL_SECS: i64 = 7 * 86_400;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct RenameAlias {
    pub old_rel: String,
    pub new_rel: String,
    pub old_name: String,
    pub new_name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rev: Option<String>,
    pub expires_at: i64,
}

fn now_unix() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

fn load_aliases(d: &Path) -> Vec<RenameAlias> {
    let now = now_unix();
    fs::read(d.join(ALIASES))
        .ok()
        .and_then(|b| serde_json::from_slice::<Vec<RenameAlias>>(&b).ok())
        .unwrap_or_default()
        .into_iter()
        .filter(|al| al.expires_at >= now)
        .collect()
}

fn save_aliases(d: &Path, list: &[RenameAlias]) -> Result<()> {
    fs::create_dir_all(d).map_err(|e| e.to_string())?;
    fs::write(
        d.join(ALIASES),
        serde_json::to_vec_pretty(list).unwrap_or_default(),
    )
    .map_err(|e| e.to_string())
}

/// Updates work-folder bookkeeping after a kept file is renamed and records a
/// short-lived alias so a slicer that still has the old path open can save back
/// to the renamed project/revision.
pub fn on_renamed(
    root: &Path,
    a: &Artifact,
    old_rel: &str,
    new_rel: &str,
    rev: Option<&str>,
) -> Result<()> {
    let d = dir(root, a);
    let mut b = book(&d);
    let mut changed_book = false;
    for entry in b.values_mut() {
        if entry.from == old_rel {
            entry.from = new_rel.to_string();
            changed_book = true;
        }
    }
    if changed_book {
        save_book(&d, &b)?;
    }
    let old_name = old_rel.rsplit('/').next().unwrap_or(old_rel).to_string();
    let new_name = new_rel.rsplit('/').next().unwrap_or(new_rel).to_string();
    let expires_at = now_unix() + ALIAS_TTL_SECS;
    let mut list = load_aliases(&d);
    // Keep chained renames (A -> B -> C) pointing to the newest target.
    for al in &mut list {
        if al.new_rel == old_rel {
            al.new_rel = new_rel.to_string();
            al.new_name = new_name.clone();
            if rev.is_some() {
                al.rev = rev.map(String::from);
            }
            al.expires_at = expires_at;
        }
    }
    list.retain(|al| al.old_rel != old_rel);
    list.push(RenameAlias {
        old_rel: old_rel.to_string(),
        new_rel: new_rel.to_string(),
        old_name,
        new_name,
        rev: rev.map(String::from),
        expires_at,
    });
    save_aliases(&d, &list)
}

/// Resolves an old relative path or filename through unexpired rename aliases.
pub fn resolve_alias(root: &Path, a: &Artifact, name_or_rel: &str) -> Option<(String, Option<String>)> {
    let list = load_aliases(&dir(root, a));
    let base = name_or_rel.rsplit('/').next().unwrap_or(name_or_rel);
    list.into_iter()
        .rev()
        .find(|al| al.old_rel == name_or_rel || al.old_name.eq_ignore_ascii_case(base))
        .map(|al| (al.new_rel, al.rev))
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct Entry {
    /// The kept file it was copied from (empty for a new project).
    #[serde(default)]
    from: String,
    /// Its revision, when it was one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    rev: Option<String>,
    /// The copy's hash when it was made: a different one means it was saved.
    #[serde(default)]
    sha256: String,
    #[serde(default)]
    note: String,
    /// The printer a new project was set up for: its sliced file coming
    /// back from that printer's slicer is expected (whatever it's named).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    printer: Option<String>,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    at: String,
}

/// A working copy, as the Vault page shows it.
#[derive(Debug, Clone, Serialize)]
pub struct Work {
    pub file: String,
    pub from: String,
    pub rev: Option<String>,
    /// Saved in the slicer since it was opened (always true for new projects).
    pub changed: bool,
    pub size: u64,
    pub note: String,
    /// `project` (.3mf), `sliced` or `model`.
    pub kind: String,
}

pub fn dir(root: &Path, a: &Artifact) -> PathBuf {
    root.join(&a.folder).join(WORK)
}

fn book(d: &Path) -> BTreeMap<String, Entry> {
    fs::read(d.join(BOOK))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

fn save_book(d: &Path, b: &BTreeMap<String, Entry>) -> Result<()> {
    fs::create_dir_all(d).map_err(|e| e.to_string())?;
    fs::write(
        d.join(BOOK),
        serde_json::to_vec_pretty(b).unwrap_or_default(),
    )
    .map_err(|e| e.to_string())
}

/// Copies a kept file into the work folder (or finds the copy already
/// there) and returns the copy's path, the one the slicer opens.
pub fn open_copy(root: &Path, a: &Artifact, device: &str, rel: &str) -> Result<PathBuf> {
    let src = crate::file_path(a, root, device, rel)?;
    if !src.is_file() {
        return Err(format!(
            "{rel} isn't there any more. Use Check files to update the list."
        ));
    }
    let d = dir(root, a);
    fs::create_dir_all(&d).map_err(|e| format!("Couldn't make the work folder: {e}"))?;
    let name = rel.rsplit('/').next().unwrap_or(rel).to_string();
    let mut b = book(&d);
    let dest = d.join(&name);
    if dest.is_file() && b.get(&name).is_some_and(|e| e.from == rel) {
        // Still open from before: keep working on it, saved changes and all.
        return Ok(dest);
    }
    let name = free_name(&d, &name);
    let dest = d.join(&name);
    fs::copy(&src, &dest).map_err(|e| format!("Couldn't make a working copy: {e}"))?;
    let (_, sha) = sha_file(&dest)?;
    let rev = a
        .revisions
        .iter()
        .find(|r| r.file == rel)
        .map(|r| r.id.clone());
    b.insert(
        name,
        Entry {
            from: rel.into(),
            rev,
            sha256: sha,
            note: String::new(),
            ..Default::default()
        },
    );
    save_book(&d, &b)?;
    Ok(dest)
}

/// Where a joined computer keeps its own copy of the Hub's file `rel`, and whether
/// to fetch it: a copy that was saved here is never replaced, an untouched one is.
pub fn place(root: &Path, a: &Artifact, rel: &str) -> Result<(PathBuf, bool)> {
    let d = dir(root, a);
    fs::create_dir_all(&d).map_err(|e| format!("Couldn't make the folder for working copies: {e}"))?;
    if let Some((name, e)) = book(&d).into_iter().find(|(n, e)| e.from == rel && d.join(n).is_file()) {
        let p = d.join(name);
        let same = sha_file(&p).map(|(_, h)| h == e.sha256).unwrap_or(false);
        return Ok((p, same));
    }
    Ok((d.join(free_name(&d, rel.rsplit('/').next().unwrap_or(rel))), true))
}

/// Notes the copy just fetched to where [`place`] said.
pub fn placed(root: &Path, a: &Artifact, rel: &str, copy: &Path, note: &str) -> Result<()> {
    let d = dir(root, a);
    let name = copy.file_name().unwrap_or_default().to_string_lossy().into_owned();
    let (_, sha256) = sha_file(copy)?;
    let mut b = book(&d);
    b.insert(name, Entry { from: rel.into(), sha256, note: note.into(), ..Default::default() });
    save_book(&d, &b)
}

/// `name.3mf`, else `name (2).3mf`…
fn free_name(d: &Path, name: &str) -> String {
    if !d.join(name).exists() {
        return name.to_string();
    }
    let (stem, ext) = name.rsplit_once('.').unwrap_or((name, ""));
    (2..1000)
        .map(|n| format!("{stem} ({n}).{ext}"))
        .find(|n| !d.join(n).exists())
        .unwrap_or_else(|| name.to_string())
}

/// Notes a new file in the work folder (a project built from parts).
pub fn note_new(root: &Path, a: &Artifact, file: &str, note: &str, printer: Option<&str>) -> Result<()> {
    let d = dir(root, a);
    let mut b = book(&d);
    b.insert(
        file.to_string(),
        Entry {
            note: note.into(),
            printer: printer.map(String::from),
            at: spoolbook_core::library::now_rfc3339(),
            ..Default::default()
        },
    );
    save_book(&d, &b)
}

/// A free path in the work folder for a new project, noted as new.
pub fn new_output(root: &Path, a: &Artifact, name: &str, note: &str, printer: Option<&str>) -> Result<PathBuf> {
    let d = dir(root, a);
    fs::create_dir_all(&d).map_err(|e| e.to_string())?;
    let name = free_name(&d, name);
    note_new(root, a, &name, note, printer)?;
    Ok(d.join(name))
}

/// What a model's work folder says about where a sliced file came from. Read
/// once per model, without opening the working copies themselves.
#[derive(Debug, Default)]
pub(crate) struct Peek {
    /// The .3mf projects there.
    pub projects: Vec<String>,
    /// Unexpired `(old_name, new_rel)` renames.
    pub aliases: Vec<(String, String)>,
    /// `(printer, file, when)` for projects set up for a printer.
    expected: Vec<(String, String, String)>,
}

impl Peek {
    /// The newest project set up for this printer since `since` (an RFC 3339 time).
    pub fn expected_for(&self, printer: &str, since: &str) -> Option<(&str, &str)> {
        self.expected
            .iter()
            .filter(|(p, _, at)| p == printer && at.as_str() >= since)
            .map(|(_, f, at)| (f.as_str(), at.as_str()))
            .max_by(|x, y| x.1.cmp(y.1))
    }
}

pub(crate) fn peek(root: &Path, a: &Artifact) -> Peek {
    let d = dir(root, a);
    let names: std::collections::BTreeSet<String> = fs::read_dir(&d)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| e.file_type().map(|t| t.is_file()).unwrap_or(false))
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .collect();
    let mut out = Peek::default();
    if names.contains(ALIASES) {
        out.aliases = load_aliases(&d).into_iter().map(|al| (al.old_name, al.new_rel)).collect();
    }
    if names.contains(BOOK) {
        out.expected = book(&d)
            .into_iter()
            .filter(|(f, _)| names.contains(f))
            .filter_map(|(f, e)| e.printer.map(|p| (p, f, e.at)))
            .collect();
    }
    out.projects = names
        .into_iter()
        .filter(|n| !naming::is_junk(n) && naming::role_of(n) == "model" && n.to_ascii_lowercase().ends_with(".3mf"))
        .collect();
    out
}

/// The hash of a working copy, read again only when the file changed: the
/// Vault asks every few seconds, and the file is often on a network share.
fn copy_sha(p: &Path, m: &fs::Metadata) -> Result<String> {
    type Seen = std::collections::HashMap<PathBuf, (u64, std::time::SystemTime, String)>;
    static SEEN: std::sync::Mutex<Option<Seen>> = std::sync::Mutex::new(None);
    let modified = m.modified().ok();
    if let Some(t) = modified {
        let seen = SEEN.lock().unwrap_or_else(|e| e.into_inner());
        if let Some((size, at, sha)) = seen.as_ref().and_then(|s| s.get(p)) {
            if *size == m.len() && *at == t {
                return Ok(sha.clone());
            }
        }
    }
    let (size, sha) = sha_file(p)?;
    // A file still being written is a different size by now, and one written
    // moments ago could change again within the share's clock: hash those again.
    if let Some(t) = modified.filter(|t| size == m.len() && t.elapsed().is_ok_and(|e| e.as_secs() >= 5)) {
        let mut seen = SEEN.lock().unwrap_or_else(|e| e.into_inner());
        let seen = seen.get_or_insert_with(Seen::new);
        if seen.len() >= 2000 {
            seen.clear();
        }
        seen.insert(p.to_path_buf(), (size, t, sha.clone()));
    }
    Ok(sha)
}

/// The working copies, newest first.
pub fn list(root: &Path, a: &Artifact) -> Vec<Work> {
    let d = dir(root, a);
    let b = book(&d);
    let mut out: Vec<(std::time::SystemTime, Work)> = Vec::new();
    for e in fs::read_dir(&d).into_iter().flatten().flatten() {
        let name = e.file_name().to_string_lossy().into_owned();
        let Ok(m) = e.metadata() else { continue };
        if !m.is_file() || name == BOOK || name == ALIASES || naming::is_junk(&name) {
            continue;
        }
        let kind = match naming::role_of(&name) {
            "sliced" => "sliced",
            "model" if name.to_ascii_lowercase().ends_with(".3mf") => "project",
            "model" => "model",
            _ => continue,
        };
        let mut entry = b.get(&name).cloned().unwrap_or_default();
        if entry.from.is_empty() {
            if let Some((new_rel, rev)) = resolve_alias(root, a, &name) {
                entry.from = new_rel;
                if entry.rev.is_none() {
                    entry.rev = rev;
                }
            }
        } else if let Some((new_rel, rev)) = resolve_alias(root, a, &entry.from) {
            entry.from = new_rel;
            if entry.rev.is_none() {
                entry.rev = rev;
            }
        }
        let changed = entry.sha256.is_empty()
            || copy_sha(&e.path(), &m)
                .map(|h| h != entry.sha256)
                .unwrap_or(true);
        out.push((
            m.modified().unwrap_or(std::time::UNIX_EPOCH),
            Work {
                file: name,
                from: entry.from,
                rev: entry.rev,
                changed,
                size: m.len(),
                note: entry.note,
                kind: kind.into(),
            },
        ));
    }
    out.sort_by(|x, y| y.0.cmp(&x.0));
    out.into_iter().map(|x| x.1).collect()
}

/// The path of a file in the work folder, only if it's really there.
pub fn path(root: &Path, a: &Artifact, file: &str) -> Result<PathBuf> {
    if file.contains('/')
        || file.contains('\\')
        || file.starts_with('.')
        || file == BOOK
        || file == ALIASES
    {
        return Err("Not a working copy.".into());
    }
    let p = dir(root, a).join(file);
    if !p.is_file() {
        return Err(format!("{file} isn't in the work folder any more."));
    }
    Ok(p)
}

/// True when `name` is a 32-lowercase-hex temporary parts `.3mf` filename.
pub fn is_sent_parts_name(name: &str) -> bool {
    let Some(hex) = name.strip_suffix(".3mf") else { return false };
    hex.len() == 32 && hex.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

/// True when `rel` is `parts/<32-lowercase-hex>.3mf`.
pub fn is_sent_parts_rel(rel: &str) -> bool {
    rel.strip_prefix("parts/").is_some_and(is_sent_parts_name)
}

/// Resolves a temporary Hub-built loose-parts `.3mf` (`parts/<32-hex>.3mf`)
/// for `/api/vault/file`. Rejects every other path and refuses symlinks.
pub fn sent_parts_path(root: &Path, a: &Artifact, rel: &str) -> Result<PathBuf> {
    let Some(name) = rel.strip_prefix("parts/").filter(|n| is_sent_parts_name(n)) else {
        return Err("Not a working copy.".into());
    };
    let p = dir(root, a).join("parts").join(name);
    let meta = fs::symlink_metadata(&p)
        .map_err(|_| format!("{rel} isn't in the work folder any more."))?;
    if !meta.file_type().is_file() {
        return Err("Not a working copy.".into());
    }
    Ok(p)
}

/// Removes temporary `<32-hex>.3mf` files in `parts_dir` older than `max_age`.
/// Leaves fixed-name projects, non-regular files, and symlinks untouched.
pub fn prune_sent_parts(parts_dir: &Path, max_age: std::time::Duration) {
    let Ok(rd) = fs::read_dir(parts_dir) else { return };
    for entry in rd.flatten() {
        let name = entry.file_name();
        let Some(s) = name.to_str() else { continue };
        if !is_sent_parts_name(s) {
            continue;
        }
        let path = entry.path();
        let Ok(meta) = fs::symlink_metadata(&path) else { continue };
        if !meta.file_type().is_file() {
            continue;
        }
        if meta.modified().ok().and_then(|t| t.elapsed().ok()).is_some_and(|age| age > max_age) {
            let _ = fs::remove_file(&path);
        }
    }
}

/// Keeps a working copy as the newest revision on `branch`, then removes it.
pub fn keep(
    root: &Path,
    a: &Artifact,
    file: &str,
    branch: &str,
    notes: &str,
    device: &str,
) -> Result<Artifact> {
    let p = path(root, a, file)?;
    let b = book(&dir(root, a));
    let from = b
        .get(file)
        .and_then(|e| e.rev.clone())
        .or_else(|| resolve_alias(root, a, file).and_then(|(_, rev)| rev));
    let next = crate::add_revision(root, a, &p, branch, from.as_deref(), notes, device)?;
    discard(root, a, file)?;
    Ok(next)
}

/// How long overwritten files stay in `.spoolbook/trash/`.
pub const TRASH_DAYS: u64 = 30;
pub const TRASH: &str = ".spoolbook/trash";

/// Puts a working copy over the kept revision it came from. The file it
/// replaces goes to `.spoolbook/trash/` first, and the revision notes the
/// change. Only a kept .3mf revision can be overwritten, never a linked
/// model or a file as it came in.
pub fn overwrite(
    root: &Path,
    a: &Artifact,
    file: &str,
    notes: &str,
    device: &str,
) -> Result<Artifact> {
    if a.is_linked() {
        return Err("This model is linked where it is, so SpoolBook won't overwrite files in your folder. Keep it as a new revision after copying it in, or save it from the slicer yourself.".into());
    }
    let p = path(root, a, file)?;
    if naming::role_of(file) != "model" || !file.to_ascii_lowercase().ends_with(".3mf") {
        return Err("Only a .3mf project can overwrite a revision.".into());
    }
    let b = book(&dir(root, a));
    let mut from = b.get(file).map(|e| e.from.clone()).unwrap_or_default();
    if from.is_empty() {
        if let Some((new_rel, _)) = resolve_alias(root, a, file) {
            from = new_rel;
        }
    } else if let Some((new_rel, _)) = resolve_alias(root, a, &from) {
        from = new_rel;
    }
    let mut a = a.clone();
    let Some(ri) = a
        .revisions
        .iter()
        .position(|r| !from.is_empty() && r.file == from)
    else {
        return Err("This copy didn't come from a kept revision, so there's nothing to overwrite. Keep it as a new revision instead.".into());
    };
    let folder = root.join(&a.folder);
    let target = folder.join(&from);
    let (size, sha) = sha_file(&p)?;
    if sha == a.revisions[ri].sha256 {
        return Err("It's the same as the kept file. Nothing to overwrite.".into());
    }
    // The file being replaced goes to the trash first.
    let trash = folder.join(TRASH);
    fs::create_dir_all(&trash).map_err(|e| e.to_string())?;
    prune_trash(&trash);
    let stamp = spoolbook_core::library::now_rfc3339()
        .replace([':', '-'], "")
        .chars()
        .take(15)
        .collect::<String>();
    let name = from.rsplit('/').next().unwrap_or(&from);
    if target.is_file() {
        fs::copy(&target, trash.join(format!("{stamp}_{name}")))
            .map_err(|e| format!("Couldn't keep the old file in the trash: {e}"))?;
    }
    // Written beside it first, then swapped in, so a failed copy leaves the old file whole.
    let part = folder.join(format!(".{name}.part"));
    let _ = fs::remove_file(&part);
    let (size2, sha2) = crate::copy_hashed(fs::File::open(&p).map_err(|e| e.to_string())?, &part)?;
    fs::rename(&part, &target).map_err(|e| {
        let _ = fs::remove_file(&part);
        format!("Couldn't replace {from}: {e}")
    })?;
    debug_assert_eq!((size, &sha), (size2, &sha2));
    let r = &mut a.revisions[ri];
    let previous = std::mem::replace(&mut r.sha256, sha2.clone());
    r.amended.push(crate::Amend {
        at: spoolbook_core::library::now_rfc3339(),
        by: device.into(),
        previous,
        notes: notes.trim().into(),
    });
    for f in a.files.iter_mut().filter(|f| f.path == from) {
        f.size = size2;
        f.sha256 = sha2.clone();
    }
    crate::write_mirror(root, &a)?;
    discard(root, &a, file)?;
    Ok(a)
}

/// Removes trash older than [`TRASH_DAYS`].
fn prune_trash(trash: &Path) {
    let limit = std::time::Duration::from_secs(TRASH_DAYS * 86_400);
    for e in fs::read_dir(trash).into_iter().flatten().flatten() {
        let old = e
            .metadata()
            .ok()
            .and_then(|m| m.modified().ok())
            .and_then(|t| t.elapsed().ok())
            .is_some_and(|d| d > limit);
        if old {
            let _ = fs::remove_file(e.path());
        }
    }
}

/// Throws a working copy away.
pub fn discard(root: &Path, a: &Artifact, file: &str) -> Result<()> {
    let p = path(root, a, file)?;
    fs::remove_file(&p).map_err(|e| format!("Couldn't remove {file}: {e}"))?;
    let d = dir(root, a);
    let mut b = book(&d);
    b.remove(file);
    save_book(&d, &b)
}

/// Bed parameters when arranging loose parts across build plates.
#[derive(Debug, Clone)]
pub struct ArrangeOptions {
    pub bed: crate::arrange::Bed,
    pub round: bool,
    pub printer: Option<String>,
}

/// Result of building a loose-parts `.3mf` project.
#[derive(Debug, Clone)]
pub struct PartsProject {
    pub path: PathBuf,
    pub plates: usize,
    pub notes: Vec<String>,
}

/// A project of the chosen parts, laid out side by side around `center`,
/// for the Print setup to fit to a printer: `.spoolbook/work/parts/<name>.3mf`.
pub fn parts_project(
    root: &Path,
    a: &Artifact,
    device: &str,
    parts: &[String],
    center: [f64; 2],
    filaments: &[(String, String, String)],
    extruders: &std::collections::HashMap<String, u32>,
) -> Result<PathBuf> {
    parts_project_with_meshes(
        root,
        a,
        device,
        parts,
        center,
        filaments,
        extruders,
        &std::collections::HashMap::new(),
    )
}

/// Like [`parts_project`], but allows callers to supply pre-resolved mesh files
/// (such as cached binary STLs converted from STEP/STP parts) keyed by part `rel` path.
#[allow(clippy::too_many_arguments)]
pub fn parts_project_with_meshes(
    root: &Path,
    a: &Artifact,
    device: &str,
    parts: &[String],
    center: [f64; 2],
    filaments: &[(String, String, String)],
    extruders: &std::collections::HashMap<String, u32>,
    resolved_meshes: &std::collections::HashMap<String, PathBuf>,
) -> Result<PathBuf> {
    parts_project_with_limits_named(
        root,
        a,
        device,
        parts,
        center,
        filaments,
        extruders,
        resolved_meshes,
        crate::mesh::ReadLimits::default(),
        None,
        None,
    )
    .map(|r| r.path)
}

/// Same as `parts_project_with_meshes`, writing atomically to `parts/<file_name>`.
#[allow(clippy::too_many_arguments)]
pub fn parts_project_with_meshes_named(
    root: &Path,
    a: &Artifact,
    device: &str,
    parts: &[String],
    center: [f64; 2],
    filaments: &[(String, String, String)],
    extruders: &std::collections::HashMap<String, u32>,
    resolved_meshes: &std::collections::HashMap<String, PathBuf>,
    file_name: &str,
) -> Result<PathBuf> {
    parts_project_with_limits_named(
        root,
        a,
        device,
        parts,
        center,
        filaments,
        extruders,
        resolved_meshes,
        crate::mesh::ReadLimits::default(),
        Some(file_name),
        None,
    )
    .map(|r| r.path)
}

/// Builds a loose-parts `.3mf` project, optionally arranging parts across build
/// plates for `arrange`'s bed. Returns the file path, plate count, and any notes
/// (for parts too big or too tall for the bed).
#[allow(clippy::too_many_arguments)]
pub fn parts_project_arranged(
    root: &Path,
    a: &Artifact,
    device: &str,
    parts: &[String],
    center: [f64; 2],
    filaments: &[(String, String, String)],
    extruders: &std::collections::HashMap<String, u32>,
    resolved_meshes: &std::collections::HashMap<String, PathBuf>,
    file_name: Option<&str>,
    arrange: Option<&ArrangeOptions>,
) -> Result<PartsProject> {
    parts_project_with_limits_named(
        root,
        a,
        device,
        parts,
        center,
        filaments,
        extruders,
        resolved_meshes,
        crate::mesh::ReadLimits::default(),
        file_name,
        arrange,
    )
}

#[cfg(test)]
#[allow(clippy::too_many_arguments)]
pub(crate) fn parts_project_with_limits(
    root: &Path,
    a: &Artifact,
    device: &str,
    parts: &[String],
    center: [f64; 2],
    filaments: &[(String, String, String)],
    extruders: &std::collections::HashMap<String, u32>,
    resolved_meshes: &std::collections::HashMap<String, PathBuf>,
    limits: crate::mesh::ReadLimits,
) -> Result<PathBuf> {
    parts_project_with_limits_named(
        root,
        a,
        device,
        parts,
        center,
        filaments,
        extruders,
        resolved_meshes,
        limits,
        None,
        None,
    )
    .map(|r| r.path)
}

fn fmt_bed_num(v: f64) -> String {
    let s = format!("{v:.3}");
    let s = s.trim_end_matches('0').trim_end_matches('.');
    if s.is_empty() || s == "-0" {
        "0".to_string()
    } else {
        s.to_string()
    }
}

fn mesh_bbox(vertices: &[[f64; 3]]) -> ([f64; 3], [f64; 3]) {
    let (mut lo, mut hi) = ([f64::MAX; 3], [f64::MIN; 3]);
    for v in vertices {
        for k in 0..3 {
            lo[k] = lo[k].min(v[k]);
            hi[k] = hi[k].max(v[k]);
        }
    }
    if lo[0] > hi[0] {
        ([0.0; 3], [0.0; 3])
    } else {
        (lo, hi)
    }
}

#[allow(clippy::too_many_arguments)]
fn parts_project_with_limits_named(
    root: &Path,
    a: &Artifact,
    device: &str,
    parts: &[String],
    center: [f64; 2],
    filaments: &[(String, String, String)],
    extruders: &std::collections::HashMap<String, u32>,
    resolved_meshes: &std::collections::HashMap<String, PathBuf>,
    limits: crate::mesh::ReadLimits,
    file_name: Option<&str>,
    arrange: Option<&ArrangeOptions>,
) -> Result<PartsProject> {
    use spoolbook_slicers::project::{
        test_3mf, test_3mf_with_plates, Mesh, PlatePlacement, Target, TestObject,
    };
    if parts.is_empty() {
        return Err("Pick at least one part.".into());
    }
    let mut objects: Vec<TestObject> = Vec::new();
    for rel in parts {
        let part = a
            .parts
            .iter()
            .find(|p| &p.path == rel)
            .ok_or_else(|| format!("{rel} isn't one of this model's parts."))?;
        let p = if let Some(cached) = resolved_meshes.get(rel) {
            cached.clone()
        } else {
            let lower = rel.to_ascii_lowercase();
            if !(lower.ends_with(".stl") || lower.ends_with(".obj") || lower.ends_with(".3mf")) {
                return Err(format!(
                    "{} is a {} file: only STL, OBJ, 3MF and STEP parts can go in a project.",
                    part.name,
                    lower.rsplit('.').next().unwrap_or("")
                ));
            }
            crate::file_path(a, root, device, rel)?
        };
        let label = if part.name.trim().is_empty() {
            rel.as_str()
        } else {
            part.name.as_str()
        };
        let (tris, _) = crate::mesh::read_any_with_limits(&p, usize::MAX, limits)
            .map_err(|e| format!("Couldn't use {label}: {e}"))?;
        // Shared corners once each, so the project stays small.
        let mut index: std::collections::HashMap<[u32; 3], u32> = std::collections::HashMap::new();
        let mut vertices: Vec<[f64; 3]> = Vec::new();
        let mut triangles = Vec::with_capacity(tris.len());
        for t in &tris {
            let mut ids = [0u32; 3];
            for (k, v) in t.iter().enumerate() {
                let key = [v[0].to_bits(), v[1].to_bits(), v[2].to_bits()];
                ids[k] = *index.entry(key).or_insert_with(|| {
                    vertices.push([v[0] as f64, v[1] as f64, v[2] as f64]);
                    (vertices.len() - 1) as u32
                });
            }
            triangles.push(ids);
        }
        for _ in 0..part.qty.clamp(1, 50) {
            objects.push(TestObject {
                mesh: Mesh {
                    name: part.name.clone(),
                    vertices: vertices.clone(),
                    triangles: triangles.clone(),
                },
                settings: extruders
                    .get(rel)
                    .filter(|n| **n as usize <= filaments.len().max(1) && **n > 0)
                    .map(|n| vec![("extruder".to_string(), n.to_string())])
                    .unwrap_or_default(),
            });
        }
    }

    let mut config = serde_json::Map::new();
    // One project filament (color, type, name) per printer slot picked for (in the printer's
    // order), so the Print setup maps filament N to that slot.
    if filaments.is_empty() {
        config.insert("filament_colour".into(), serde_json::json!(["#FFFFFF"]));
        config.insert("filament_type".into(), serde_json::json!(["PLA"]));
    } else {
        config.insert(
            "filament_colour".into(),
            serde_json::json!(filaments.iter().map(|f| f.0.clone()).collect::<Vec<_>>()),
        );
        config.insert(
            "filament_type".into(),
            serde_json::json!(filaments.iter().map(|f| f.1.clone()).collect::<Vec<_>>()),
        );
        config.insert(
            "filament_settings_id".into(),
            serde_json::json!(filaments.iter().map(|f| f.2.clone()).collect::<Vec<_>>()),
        );
    }

    let target = Target {
        app: "OrcaSlicer-2.3.0".into(),
        client: None,
    };

    let (bytes, plate_count, notes) = if let Some(opts) = arrange {
        let sizes: Vec<[f64; 3]> = objects
            .iter()
            .map(|o| {
                let (lo, hi) = mesh_bbox(&o.mesh.vertices);
                [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]]
            })
            .collect();
        let arranged = crate::arrange::arrange(&sizes, opts.bed, opts.round)?;
        for (o, pl) in objects.iter_mut().zip(&arranged.placements) {
            if pl.turned_90 {
                // Rotate mesh vertices +90° around Z (preserves winding).
                for v in &mut o.mesh.vertices {
                    let (x, y) = (v[0], v[1]);
                    v[0] = -y;
                    v[1] = x;
                }
            }
            // Center each mesh around its own XY middle and sit its bottom on z = 0.
            let (lo, hi) = mesh_bbox(&o.mesh.vertices);
            let cx = (lo[0] + hi[0]) / 2.0;
            let cy = (lo[1] + hi[1]) / 2.0;
            for v in &mut o.mesh.vertices {
                v[0] -= cx;
                v[1] -= cy;
                v[2] -= lo[2];
            }
        }
        let bx = fmt_bed_num(opts.bed.x);
        let by = fmt_bed_num(opts.bed.y);
        let bz = fmt_bed_num(opts.bed.z);
        config.insert(
            "printable_area".into(),
            serde_json::json!(["0x0", format!("{bx}x0"), format!("{bx}x{by}"), format!("0x{by}")]),
        );
        config.insert("printable_height".into(), serde_json::json!(bz));
        let plate_placements: Vec<PlatePlacement> = arranged
            .placements
            .iter()
            .map(|pl| PlatePlacement {
                plate: pl.plate,
                x: pl.x,
                y: pl.y,
            })
            .collect();
        let mut notes = Vec::new();
        for &idx in &arranged.oversize {
            let note = crate::arrange::oversize_note(
                &objects[idx].mesh.name,
                sizes[idx],
                opts.bed,
                opts.printer.as_deref(),
            );
            if !notes.contains(&note) {
                notes.push(note);
            }
        }
        let bytes =
            test_3mf_with_plates(&target, &a.title, &config, &objects, Some(&plate_placements));
        (bytes, arranged.plates, notes)
    } else {
        lay_out(&mut objects, center);
        let bytes = test_3mf(&target, &a.title, &config, &objects);
        (bytes, 1, Vec::new())
    };

    let d = dir(root, a).join("parts");
    fs::create_dir_all(&d).map_err(|e| e.to_string())?;
    let (name, atomic) = match file_name {
        Some(n) => (n.to_string(), true),
        None => (
            format!("{}.3mf", a.folder.rsplit('/').next().unwrap_or("parts")),
            false,
        ),
    };
    let p = d.join(&name);
    if atomic {
        let part = d.join(format!(".{name}.{}.part", std::process::id()));
        let _ = fs::remove_file(&part);
        if let Err(e) = fs::write(&part, &bytes) {
            let _ = fs::remove_file(&part);
            return Err(format!("Couldn't write the project: {e}"));
        }
        fs::rename(&part, &p).map_err(|e| {
            let _ = fs::remove_file(&part);
            format!("Couldn't write the project: {e}")
        })?;
    } else {
        fs::write(&p, bytes).map_err(|e| format!("Couldn't write the project: {e}"))?;
    }
    Ok(PartsProject {
        path: p,
        plates: plate_count,
        notes,
    })
}

/// Each object on the bed (z from 0), in rows with 8 mm between them, the
/// whole group centered on `center`.
fn lay_out(objects: &mut [crate::work::TestObjectAlias], center: [f64; 2]) {
    let gap = 8.0;
    let mut boxes = Vec::new();
    for o in objects.iter() {
        let (mut lo, mut hi) = ([f64::MAX; 3], [f64::MIN; 3]);
        for v in &o.mesh.vertices {
            for k in 0..3 {
                lo[k] = lo[k].min(v[k]);
                hi[k] = hi[k].max(v[k]);
            }
        }
        boxes.push((lo, hi));
    }
    let total: f64 = boxes
        .iter()
        .map(|(l, h)| (h[0] - l[0] + gap) * (h[1] - l[1] + gap))
        .sum();
    let row_w = total.sqrt().max(1.0);
    let (mut x, mut y, mut row_h, mut width) = (0.0f64, 0.0f64, 0.0f64, 0.0f64);
    let mut at = Vec::new();
    for (l, h) in &boxes {
        let (w, d) = (h[0] - l[0], h[1] - l[1]);
        if x > 0.0 && x + w > row_w {
            x = 0.0;
            y += row_h + gap;
            row_h = 0.0;
        }
        at.push((x, y));
        x += w + gap;
        width = width.max(x - gap);
        row_h = row_h.max(d);
    }
    let height = y + row_h;
    for ((o, (l, _)), (ax, ay)) in objects.iter_mut().zip(&boxes).zip(at) {
        let dx = center[0] - width / 2.0 + ax - l[0];
        let dy = center[1] - height / 2.0 + ay - l[1];
        for v in &mut o.mesh.vertices {
            v[0] += dx;
            v[1] += dy;
            v[2] -= l[2];
        }
    }
}

type TestObjectAlias = spoolbook_slicers::project::TestObject;

#[cfg(test)]
mod tests {
    use super::*;

    fn dummy_artifact() -> Artifact {
        Artifact {
            id: "art-1".into(),
            title: "Widget".into(),
            folder: "widget".into(),
            ..Default::default()
        }
    }

    fn write_box_stl(path: &Path, w: f32, d: f32, h: f32) {
        let pts = [
            [0.0f32, 0.0, 0.0],
            [w, 0.0, 0.0],
            [w, d, 0.0],
            [0.0, d, 0.0],
            [0.0, 0.0, h],
            [w, 0.0, h],
            [w, d, h],
            [0.0, d, h],
        ];
        let tris = [
            [0, 2, 1],
            [0, 3, 2],
            [4, 5, 6],
            [4, 6, 7],
            [0, 1, 5],
            [0, 5, 4],
            [1, 2, 6],
            [1, 6, 5],
            [2, 3, 7],
            [2, 7, 6],
            [3, 0, 4],
            [3, 4, 7],
        ];
        let mut buf = Vec::with_capacity(84 + tris.len() * 50);
        buf.extend_from_slice(&[0u8; 80]);
        buf.extend_from_slice(&(tris.len() as u32).to_le_bytes());
        for t in tris {
            buf.extend_from_slice(&[0u8; 12]);
            for idx in t {
                for c in pts[idx] {
                    buf.extend_from_slice(&c.to_le_bytes());
                }
            }
            buf.extend_from_slice(&0u16.to_le_bytes());
        }
        if let Some(p) = path.parent() {
            fs::create_dir_all(p).unwrap();
        }
        fs::write(path, buf).unwrap();
    }

    fn setup_parts_model(
        root: &Path,
        specs: &[(&str, f32, f32, f32, u32)],
    ) -> (Artifact, Vec<String>) {
        let mut a = dummy_artifact();
        let mut rels = Vec::new();
        for &(name, w, d, h, qty) in specs {
            let rel = format!("source/{name}.stl");
            write_box_stl(&root.join(&a.folder).join(&rel), w, d, h);
            a.parts.push(crate::Part {
                path: rel.clone(),
                name: name.into(),
                group: String::new(),
                qty,
                ..Default::default()
            });
            rels.push(rel);
        }
        (a, rels)
    }

    fn assert_every_object_inside_its_plate_bed(path: &Path, expected_plates: usize) {
        let view = crate::project::project_view(path).unwrap();
        assert_eq!(view.plates.len(), expected_plates);
        let [bx0, by0] = view.bed.origin;
        let bx1 = bx0 + view.bed.width;
        let by1 = by0 + view.bed.depth;
        for obj in &view.objects {
            let mesh = crate::project::project_mesh(path, &obj.id, 10_000).unwrap();
            assert!(!mesh.tris.is_empty());
            for tri in &mesh.tris {
                for v in tri {
                    let p = crate::mesh::apply(&obj.transform, *v);
                    assert!(
                        p[0] >= bx0 - 0.1
                            && p[0] <= bx1 + 0.1
                            && p[1] >= by0 - 0.1
                            && p[1] <= by1 + 0.1,
                        "object {} on plate {} has vertex ({}, {}) outside bed [{bx0}..{bx1}] x [{by0}..{by1}]",
                        obj.name,
                        obj.plate,
                        p[0],
                        p[1]
                    );
                }
            }
        }
    }

    #[test]
    fn round_trip_three_plates_transmogrify_256_to_350() {
        let tmp = tempfile::tempdir().unwrap();
        let (a, rels) = setup_parts_model(
            tmp.path(),
            &[
                ("PartA", 200.0, 200.0, 30.0, 1),
                ("PartB", 200.0, 200.0, 30.0, 1),
                ("PartC", 200.0, 200.0, 30.0, 1),
            ],
        );
        let opts = ArrangeOptions {
            bed: crate::arrange::Bed {
                x: 256.0,
                y: 256.0,
                z: 256.0,
            },
            round: false,
            printer: Some("Desk A1".into()),
        };
        let made = parts_project_arranged(
            tmp.path(),
            &a,
            "dev",
            &rels,
            [128.0, 128.0],
            &[],
            &std::collections::HashMap::new(),
            &std::collections::HashMap::new(),
            None,
            Some(&opts),
        )
        .unwrap();
        assert_eq!(made.plates, 3);
        assert!(made.notes.is_empty());
        assert_every_object_inside_its_plate_bed(&made.path, 3);

        // Transmogrify from 256x256 to 350x350.
        let orig = fs::read(&made.path).unwrap();
        let mut new_cfg = serde_json::Map::new();
        new_cfg.insert(
            "printable_area".into(),
            serde_json::json!(["0x0", "350x0", "350x350", "0x350"]),
        );
        new_cfg.insert("printable_height".into(), serde_json::json!("350"));
        let target = spoolbook_slicers::project::Target {
            app: "OrcaSlicer-2.3.0".into(),
            client: None,
        };
        let moved =
            spoolbook_slicers::project::transmogrify_3mf(&orig, &target, &new_cfg, &[]).unwrap();
        let moved_path = tmp.path().join("moved_350.3mf");
        fs::write(&moved_path, &moved).unwrap();
        assert_every_object_inside_its_plate_bed(&moved_path, 3);
    }

    #[test]
    fn round_trip_five_plates_and_nonzero_bed_corner() {
        let tmp = tempfile::tempdir().unwrap();
        let (a, rels) = setup_parts_model(
            tmp.path(),
            &[
                ("P1", 200.0, 200.0, 25.0, 1),
                ("P2", 200.0, 200.0, 25.0, 1),
                ("P3", 200.0, 200.0, 25.0, 1),
                ("P4", 200.0, 200.0, 25.0, 1),
                ("P5", 200.0, 200.0, 25.0, 1),
            ],
        );
        let opts = ArrangeOptions {
            bed: crate::arrange::Bed {
                x: 256.0,
                y: 256.0,
                z: 256.0,
            },
            round: false,
            printer: None,
        };
        let made = parts_project_arranged(
            tmp.path(),
            &a,
            "dev",
            &rels,
            [128.0, 128.0],
            &[],
            &std::collections::HashMap::new(),
            &std::collections::HashMap::new(),
            None,
            Some(&opts),
        )
        .unwrap();
        assert_eq!(made.plates, 5);
        assert_every_object_inside_its_plate_bed(&made.path, 5);

        // Transmogrify to a bed whose corner is (-150, -150) (300x300 centered at origin).
        let orig = fs::read(&made.path).unwrap();
        let mut new_cfg = serde_json::Map::new();
        new_cfg.insert(
            "printable_area".into(),
            serde_json::json!(["-150x-150", "150x-150", "150x150", "-150x150"]),
        );
        let target = spoolbook_slicers::project::Target {
            app: "OrcaSlicer-2.3.0".into(),
            client: None,
        };
        let moved =
            spoolbook_slicers::project::transmogrify_3mf(&orig, &target, &new_cfg, &[]).unwrap();
        let moved_path = tmp.path().join("moved_5_centered.3mf");
        fs::write(&moved_path, &moved).unwrap();
        assert_every_object_inside_its_plate_bed(&moved_path, 5);
    }

    #[test]
    fn extruders_and_qty_stay_right_across_plates() {
        let tmp = tempfile::tempdir().unwrap();
        let (a, rels) = setup_parts_model(
            tmp.path(),
            &[
                ("Base", 190.0, 190.0, 20.0, 2),
                ("Cap", 80.0, 80.0, 15.0, 3),
            ],
        );
        let filaments = vec![
            ("#FF0000".into(), "PLA".into(), "Red PLA".into()),
            ("#0000FF".into(), "PETG".into(), "Blue PETG".into()),
        ];
        let mut extruders = std::collections::HashMap::new();
        extruders.insert(rels[0].clone(), 1);
        extruders.insert(rels[1].clone(), 2);
        let opts = ArrangeOptions {
            bed: crate::arrange::Bed {
                x: 256.0,
                y: 256.0,
                z: 256.0,
            },
            round: false,
            printer: Some("Desk A1".into()),
        };
        let made = parts_project_arranged(
            tmp.path(),
            &a,
            "dev",
            &rels,
            [128.0, 128.0],
            &filaments,
            &extruders,
            &std::collections::HashMap::new(),
            None,
            Some(&opts),
        )
        .unwrap();
        assert_eq!(made.plates, 3);
        let sheet = crate::sheet::read(&fs::read(&made.path).unwrap()).unwrap();
        assert_eq!(sheet.plates.len(), 3);
        let base_count: u32 = sheet
            .plates
            .iter()
            .flat_map(|p| &p.objects)
            .filter(|o| o.name == "Base")
            .map(|o| {
                assert_eq!(o.filament, Some(1));
                o.count
            })
            .sum();
        let cap_count: u32 = sheet
            .plates
            .iter()
            .flat_map(|p| &p.objects)
            .filter(|o| o.name == "Cap")
            .map(|o| {
                assert_eq!(o.filament, Some(2));
                o.count
            })
            .sum();
        assert_eq!(base_count, 2);
        assert_eq!(cap_count, 3);
    }

    #[test]
    fn no_bed_keeps_legacy_single_plate_behavior() {
        let tmp = tempfile::tempdir().unwrap();
        let (a, rels) = setup_parts_model(
            tmp.path(),
            &[
                ("A", 200.0, 200.0, 20.0, 1),
                ("B", 200.0, 200.0, 20.0, 1),
            ],
        );
        let made = parts_project_arranged(
            tmp.path(),
            &a,
            "dev",
            &rels,
            [128.0, 128.0],
            &[],
            &std::collections::HashMap::new(),
            &std::collections::HashMap::new(),
            None,
            None,
        )
        .unwrap();
        assert_eq!(made.plates, 1);
        assert!(made.notes.is_empty());
        let bytes = fs::read(&made.path).unwrap();
        let settings = String::from_utf8(
            spoolbook_slicers::project::unzip(&bytes, "Metadata/model_settings.config").unwrap(),
        )
        .unwrap();
        assert!(!settings.contains("<plate>"));
    }

    #[test]
    fn sent_parts_validation_and_path_rules() {
        let valid_name = "0123456789abcdef0123456789abcdef.3mf";
        let valid_rel = format!("parts/{valid_name}");
        assert!(is_sent_parts_name(valid_name));
        assert!(is_sent_parts_rel(&valid_rel));

        for bad in [
            "0123456789ABCDEF0123456789ABCDEF.3mf",
            "0123456789abcdef.3mf",
            "0123456789abcdef0123456789abcdef0.3mf",
            "0123456789abcdef0123456789abcdef.stl",
            "widget.3mf",
            "../0123456789abcdef0123456789abcdef.3mf",
        ] {
            assert!(!is_sent_parts_name(bad), "should reject name {bad}");
            assert!(!is_sent_parts_rel(&format!("parts/{bad}")), "should reject rel parts/{bad}");
        }
        assert!(!is_sent_parts_rel(valid_name));
        assert!(!is_sent_parts_rel(&format!("other/{valid_name}")));

        let tmp = tempfile::tempdir().unwrap();
        let a = dummy_artifact();
        let parts_dir = dir(tmp.path(), &a).join("parts");
        fs::create_dir_all(&parts_dir).unwrap();
        let file_path = parts_dir.join(valid_name);
        fs::write(&file_path, b"ok").unwrap();

        // sent_parts_path accepts regular <32-hex>.3mf
        assert_eq!(sent_parts_path(tmp.path(), &a, &valid_rel).unwrap(), file_path);
        // work::path keeps refusing every `/`
        assert!(path(tmp.path(), &a, &valid_rel).is_err());
        // non-existent rejected
        assert!(sent_parts_path(tmp.path(), &a, "parts/ffffffffffffffffffffffffffffffff.3mf").is_err());
        // fixed-name rejected
        fs::write(parts_dir.join("widget.3mf"), b"fixed").unwrap();
        assert!(sent_parts_path(tmp.path(), &a, "parts/widget.3mf").is_err());

        // symlinks rejected
        #[cfg(unix)]
        {
            let target = tmp.path().join("outside.3mf");
            fs::write(&target, b"secret").unwrap();
            let link_name = "abcdef0123456789abcdef0123456789.3mf";
            std::os::unix::fs::symlink(&target, parts_dir.join(link_name)).unwrap();
            assert!(sent_parts_path(tmp.path(), &a, &format!("parts/{link_name}")).is_err());
        }
    }

    #[test]
    fn prune_sent_parts_only_removes_expired_hex_regular_files() {
        let tmp = tempfile::tempdir().unwrap();
        let parts_dir = tmp.path().join("parts");
        fs::create_dir_all(&parts_dir).unwrap();
        let hex_a = parts_dir.join("0123456789abcdef0123456789abcdef.3mf");
        let fixed = parts_dir.join("widget.3mf");
        fs::write(&hex_a, b"a").unwrap();
        fs::write(&fixed, b"fixed").unwrap();

        #[cfg(unix)]
        let link = {
            let target = tmp.path().join("target.3mf");
            fs::write(&target, b"t").unwrap();
            let l = parts_dir.join("fedcba9876543210fedcba9876543210.3mf");
            std::os::unix::fs::symlink(&target, &l).unwrap();
            l
        };

        // With a huge max_age, nothing is removed.
        prune_sent_parts(&parts_dir, std::time::Duration::from_secs(3600));
        assert!(hex_a.exists());
        assert!(fixed.exists());

        // With zero max_age, only regular <32-hex>.3mf is removed.
        std::thread::sleep(std::time::Duration::from_millis(20));
        prune_sent_parts(&parts_dir, std::time::Duration::from_secs(0));
        assert!(!hex_a.exists());
        assert!(fixed.exists());
        #[cfg(unix)]
        assert!(fs::symlink_metadata(&link).is_ok());
    }
}
