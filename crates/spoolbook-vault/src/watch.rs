//! Watchers (spec §6f): folders that feed the Vault. A watcher looks in a
//! folder, waits until a new file (or subfolder) stops changing, then brings
//! it in with the details it was set up with: classification, tags, a name
//! made from a pattern, and the Incoming review tag.
//!
//! This module is the file work and the rules. Which computer runs a
//! watcher, how often, and saving its record are the app's job.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::{naming, Artifact, Incoming, Plan, Result};

/// The built-in tag for things to check (spec §6f Incoming review).
pub const REVIEW_TAG: &str = "incoming-review";
/// Files a watcher couldn't take go here, inside the watched folder (move mode).
pub const FAILED_DIR: &str = "_spoolbook-failed";
/// File types a watcher can take.
pub const TYPES: &[&str] = &["3mf", "stl", "obj", "step", "stp", "zip"];
/// The default name pattern.
pub const DEFAULT_PATTERN: &str = "[Sidecar:title|FilenameNoExt]";
/// Tokens a pattern can use, in the order the picker shows them.
pub const TOKENS: &[&str] = &[
    "FilenameNoExt",
    "FilenameWithExt",
    "Ext",
    "Folder",
    "Category",
    "Subcategory",
    "Ownership",
    "WatcherName",
    "IngestDate",
    "IngestDateTime",
    "IngestTime",
    "Counter",
];
/// The ledger keeps this many entries (newest), problems this many.
const LEDGER_MAX: usize = 5000;
const PROBLEMS_MAX: usize = 50;

/// A watcher as the Library keeps it (`watchers/<id>.json`).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Watcher {
    pub id: String,
    pub name: String,
    /// The watched folder on each computer (device id → path).
    #[serde(default)]
    pub folders: BTreeMap<String, String>,
    /// The one computer that runs it, so two never race for a file.
    #[serde(default)]
    pub runs_on: String,
    #[serde(default)]
    pub paused: bool,
    /// Look inside subfolders too (file mode).
    #[serde(default)]
    pub subfolders: bool,
    #[serde(default = "default_types")]
    pub types: Vec<String>,
    /// `file`: each file is a model. `folder`: each subfolder is a model.
    #[serde(default = "default_group")]
    pub group: String,
    /// `move` (the original is removed once the copy checks out) or `copy`.
    #[serde(default = "default_mode")]
    pub mode: String,
    /// A file must be unchanged this long before it's taken.
    #[serde(default = "default_settle")]
    pub settle_secs: u64,
    /// How often the folder is looked at.
    #[serde(default = "default_poll")]
    pub poll_secs: u64,
    /// Already in the Vault (same sha256): `skip` or `add`.
    #[serde(default = "default_duplicates")]
    pub duplicates: String,
    #[serde(default = "default_ownership")]
    pub ownership: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub owner: Option<String>,
    /// Category and subcategory folder names (empty: Other).
    #[serde(default)]
    pub category: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subcategory: Option<String>,
    #[serde(default)]
    pub tags: Vec<String>,
    /// Make a `.3mf` project from STL/OBJ/STEP files that come in: `none`,
    /// `plate` (as they are, on a plate) or `orient` (auto-orient with the slicer).
    #[serde(default = "default_project")]
    pub project: String,
    /// Tag what comes in as Incoming review.
    #[serde(default = "yes")]
    pub review: bool,
    #[serde(default = "default_pattern")]
    pub pattern: String,
    /// The last `[Counter]` used.
    #[serde(default)]
    pub counter: u64,
    /// How many models it has brought in, and when it last did.
    #[serde(default)]
    pub taken: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_taken_at: Option<String>,
    /// Files it has dealt with, so none is taken twice.
    #[serde(default)]
    pub ledger: Vec<Seen>,
    /// Files it couldn't take, newest last.
    #[serde(default)]
    pub problems: Vec<Problem>,
    #[serde(default)]
    pub created_at: String,
    /// Made on another computer with "only new files": the computer that
    /// runs it marks what's there on its first look, then clears this.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub skip_existing: bool,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

fn default_types() -> Vec<String> {
    ["3mf", "stl", "obj", "step", "stp"].iter().map(|s| s.to_string()).collect()
}
fn default_group() -> String {
    "file".into()
}
fn default_mode() -> String {
    "move".into()
}
fn default_settle() -> u64 {
    10
}
fn default_poll() -> u64 {
    30
}
fn default_duplicates() -> String {
    "skip".into()
}
fn default_ownership() -> String {
    "personal".into()
}
fn default_project() -> String {
    "none".into()
}
fn yes() -> bool {
    true
}
fn default_pattern() -> String {
    DEFAULT_PATTERN.into()
}

impl Default for Watcher {
    fn default() -> Self {
        serde_json::from_value(serde_json::json!({ "id": "", "name": "" })).expect("defaults")
    }
}

/// One file or folder a watcher has dealt with.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct Seen {
    /// Inside the watched folder, `/`-separated.
    pub path: String,
    pub size: u64,
    /// Newest change, seconds since 1970.
    pub modified: u64,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub sha256: String,
    /// `taken`, `duplicate`, `was-there` (there when the watcher was made) or `failed`.
    pub outcome: String,
    /// The model it became.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    pub at: String,
}

/// A file a watcher couldn't take, and why.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct Problem {
    pub path: String,
    pub message: String,
    pub at: String,
    /// Where it was moved, inside the watched folder (move mode).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub moved_to: Option<String>,
}

impl Watcher {
    /// Tidies what was typed: known values only, sensible limits.
    pub fn normalize(&mut self) {
        self.name = self.name.trim().to_string();
        if self.group != "folder" {
            self.group = "file".into();
        }
        if self.mode != "copy" {
            self.mode = "move".into();
        }
        if !["plate", "orient"].contains(&self.project.as_str()) {
            self.project = "none".into();
        }
        if self.duplicates != "add" {
            self.duplicates = "skip".into();
        }
        if !["personal", "for-sale", "client-owned"].contains(&self.ownership.as_str()) {
            self.ownership = "personal".into();
        }
        self.category = naming::folder_name(&self.category);
        self.subcategory = self.subcategory.as_deref().map(naming::folder_name).filter(|s| !s.is_empty());
        self.owner = self.owner.as_ref().map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
        let mut types: Vec<String> = self.types.iter().map(|t| t.trim().trim_start_matches('.').to_ascii_lowercase()).filter(|t| TYPES.contains(&t.as_str())).collect();
        types.sort();
        types.dedup();
        self.types = types;
        let mut tags: Vec<String> = self.tags.iter().map(|t| t.trim().to_lowercase()).filter(|t| !t.is_empty() && t != REVIEW_TAG).collect();
        tags.sort();
        tags.dedup();
        self.tags = tags;
        self.settle_secs = self.settle_secs.clamp(2, 3600);
        self.poll_secs = self.poll_secs.clamp(5, 3600);
        if self.pattern.trim().is_empty() {
            self.pattern = DEFAULT_PATTERN.into();
        }
    }

    pub fn note(&mut self, s: Seen) {
        self.ledger.retain(|x| x.path != s.path);
        self.ledger.push(s);
        if self.ledger.len() > LEDGER_MAX {
            let cut = self.ledger.len() - LEDGER_MAX;
            self.ledger.drain(..cut);
        }
    }

    pub fn problem(&mut self, p: Problem) {
        self.problems.retain(|x| x.path != p.path);
        self.problems.push(p);
        if self.problems.len() > PROBLEMS_MAX {
            let cut = self.problems.len() - PROBLEMS_MAX;
            self.problems.drain(..cut);
        }
    }

    /// Dealt with already: the same path, size and change time.
    pub fn has_seen(&self, c: &Candidate) -> bool {
        self.ledger.iter().any(|s| s.path == c.rel && s.size == c.size && s.modified == c.modified)
    }
}

// ---- what's in the folder ----------------------------------------------------------

/// A file or folder that could become a model.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Candidate {
    /// Inside the watched folder, `/`-separated.
    pub rel: String,
    #[serde(skip)]
    pub path: PathBuf,
    pub is_dir: bool,
    /// Bytes (all files, for a folder).
    pub size: u64,
    /// Newest change, seconds since 1970.
    pub modified: u64,
    /// Something in it is still being written (a `.part` file…).
    pub busy: bool,
}

impl Candidate {
    /// Size and change time together: equal on two looks means it's not growing.
    pub fn signature(&self) -> (u64, u64) {
        (self.size, self.modified)
    }
    pub fn name(&self) -> &str {
        self.rel.rsplit('/').next().unwrap_or(&self.rel)
    }
}

/// A download or copy that hasn't finished.
pub fn is_partial(name: &str) -> bool {
    let l = name.to_ascii_lowercase();
    [".part", ".crdownload", ".download", ".tmp", ".partial", ".opdownload"].iter().any(|e| l.ends_with(e)) || l.starts_with("~$") || l.starts_with(".~")
}

fn ext_of(name: &str) -> String {
    let l = name.to_ascii_lowercase();
    if l.ends_with(".gcode.3mf") {
        return "gcode.3mf".into();
    }
    l.rsplit_once('.').map(|(_, e)| e.to_string()).unwrap_or_default()
}

fn mtime(meta: &fs::Metadata) -> u64 {
    meta.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map(|d| d.as_secs()).unwrap_or(0)
}

/// Totals for a subfolder: bytes, newest change, still being written, has a model file.
fn folder_totals(dir: &Path) -> (u64, u64, bool, bool) {
    let mut size = 0;
    let mut newest = fs::metadata(dir).map(|m| mtime(&m)).unwrap_or(0);
    let mut busy = false;
    let mut models = false;
    let mut stack = vec![dir.to_path_buf()];
    let mut n = 0;
    while let Some(d) = stack.pop() {
        for e in fs::read_dir(&d).into_iter().flatten().flatten() {
            let name = e.file_name().to_string_lossy().into_owned();
            if is_partial(&name) {
                busy = true;
                continue;
            }
            if naming::is_junk(&name) {
                continue;
            }
            let Ok(ft) = e.file_type() else { continue };
            if ft.is_dir() {
                stack.push(e.path());
            } else if ft.is_file() {
                if let Ok(m) = e.metadata() {
                    size += m.len();
                    newest = newest.max(mtime(&m));
                }
                if naming::role_of(&name) == "model" || ext_of(&name) == "3mf" {
                    models = true;
                }
                n += 1;
                if n > 20_000 {
                    return (size, newest, busy, models);
                }
            }
        }
    }
    (size, newest, busy, models)
}

/// What's in the watched folder that this watcher would take, oldest first.
/// Files it has dealt with are still listed (see `Watcher::has_seen`).
pub fn candidates(dir: &Path, w: &Watcher) -> Result<Vec<Candidate>> {
    if !dir.is_dir() {
        return Err(format!("The watched folder isn't reachable at {}. Is the drive or share connected?", dir.display()));
    }
    let types: HashSet<&str> = w.types.iter().map(String::as_str).collect();
    let wants = |name: &str| {
        let e = ext_of(name);
        types.contains(e.as_str()) || (e == "stp" && types.contains("step"))
    };
    let mut out = Vec::new();
    let mut stack = vec![(dir.to_path_buf(), String::new())];
    while let Some((d, rel)) = stack.pop() {
        let rd = fs::read_dir(&d).map_err(|e| format!("Couldn't read {}: {e}", d.display()))?;
        for e in rd.flatten() {
            let name = e.file_name().to_string_lossy().into_owned();
            if naming::is_junk(&name) || is_partial(&name) || name == FAILED_DIR {
                continue;
            }
            let r = if rel.is_empty() { name.clone() } else { format!("{rel}/{name}") };
            let Ok(ft) = e.file_type() else { continue };
            if ft.is_dir() {
                if w.group == "folder" && rel.is_empty() {
                    let (size, modified, busy, models) = folder_totals(&e.path());
                    if models || busy {
                        out.push(Candidate { rel: r, path: e.path(), is_dir: true, size, modified, busy });
                    }
                } else if w.group == "file" && w.subfolders {
                    stack.push((e.path(), r));
                }
            } else if ft.is_file() && wants(&name) {
                let Ok(m) = e.metadata() else { continue };
                if m.len() == 0 {
                    continue;
                }
                out.push(Candidate { rel: r, path: e.path(), is_dir: false, size: m.len(), modified: mtime(&m), busy: false });
            }
        }
    }
    out.sort_by(|a, b| a.modified.cmp(&b.modified).then(a.rel.cmp(&b.rel)));
    Ok(out)
}

/// Ready to take: nothing being written, unchanged for `settle_secs`, and
/// (when there was an earlier look) the same size and time as then.
pub fn settled(c: &Candidate, w: &Watcher, now: u64, before: Option<(u64, u64)>) -> bool {
    !c.busy && now.saturating_sub(c.modified) >= w.settle_secs && before.map(|b| b == c.signature()).unwrap_or(true)
}

// ---- names ----------------------------------------------------------------------------

/// What a name pattern can draw on.
#[derive(Debug, Clone, Default)]
pub struct NameCtx {
    /// The file's name with its extension (a folder's name for a folder).
    pub file_name: String,
    pub is_dir: bool,
    /// The subfolder it was found in, inside the watched folder.
    pub folder: String,
    /// Display names.
    pub category: String,
    pub subcategory: String,
    pub ownership: String,
    pub watcher: String,
    /// When it comes in, on the computer running the watcher.
    pub now: Option<chrono::DateTime<chrono::Local>>,
    pub counter: u64,
    /// Sidecar fields (filled once sidecars are read).
    pub sidecar: BTreeMap<String, String>,
}

impl NameCtx {
    fn value(&self, token: &str) -> String {
        let t = token.trim();
        if let Some(f) = t.strip_prefix("Sidecar:") {
            return self.sidecar.get(f.trim()).cloned().unwrap_or_default();
        }
        let now = self.now.unwrap_or_else(chrono::Local::now);
        match t {
            "FilenameNoExt" => if self.is_dir { self.file_name.clone() } else { crate::stem_of(&self.file_name) },
            "FilenameWithExt" => self.file_name.clone(),
            "Ext" => if self.is_dir { String::new() } else { ext_of(&self.file_name) },
            "Folder" => self.folder.rsplit('/').next().unwrap_or("").to_string(),
            "Category" => self.category.clone(),
            "Subcategory" => self.subcategory.clone(),
            "Ownership" => self.ownership.clone(),
            "WatcherName" => self.watcher.clone(),
            "IngestDate" => now.format("%Y-%m-%d").to_string(),
            "IngestDateTime" => now.format("%Y-%m-%d_%H%M").to_string(),
            "IngestTime" => now.format("%H%M").to_string(),
            "Counter" => format!("{:03}", self.counter),
            _ => String::new(),
        }
    }
}

const SEPS: &[char] = &['-', '_', ' ', '.', ','];

/// Turns a pattern like `[Category]-[FilenameNoExt]_watch` into a model name.
/// `[A|B]` uses B when A is empty; an empty part drops the separator next to it.
pub fn render_name(pattern: &str, ctx: &NameCtx) -> String {
    let mut out = String::new();
    let mut drop_next_sep = false;
    let mut rest = pattern;
    while !rest.is_empty() {
        let (lit, tok, after) = match rest.find('[') {
            Some(i) => match rest[i..].find(']') {
                Some(j) => (&rest[..i], Some(&rest[i + 1..i + j]), &rest[i + j + 1..]),
                None => (rest, None, ""),
            },
            None => (rest, None, ""),
        };
        let mut lit = lit;
        if drop_next_sep {
            if let Some(c) = lit.chars().next().filter(|c| SEPS.contains(c)) {
                lit = &lit[c.len_utf8()..];
            }
            drop_next_sep = false;
        }
        out.push_str(lit);
        if let Some(tok) = tok {
            let v = tok.split('|').map(|t| ctx.value(t)).find(|v| !v.trim().is_empty()).unwrap_or_default();
            if v.trim().is_empty() {
                // Drop the separator before it, or else the one after it.
                if out.ends_with(SEPS) {
                    out.pop();
                } else {
                    drop_next_sep = true;
                }
            } else {
                out.push_str(v.trim());
            }
        }
        rest = after;
    }
    let clean: String = out.chars().map(|c| if c.is_control() || "/\\:*?\"<>|".contains(c) { ' ' } else { c }).collect();
    let clean = clean.split_whitespace().collect::<Vec<_>>().join(" ");
    let clean = clean.trim_matches(SEPS).to_string();
    if clean.is_empty() {
        let v = ctx.value("FilenameNoExt");
        if v.trim().is_empty() { "Model".into() } else { v }
    } else {
        clean
    }
}

/// A category's and subcategory's display names from their folder names.
pub fn display_names(cats: &[naming::Category], category: &str, sub: Option<&str>) -> (String, String) {
    let c = cats.iter().find(|c| c.folder == category);
    let cname = c.map(|c| c.name.clone()).unwrap_or_else(|| if category.is_empty() { "Other".into() } else { category.to_string() });
    let sname = sub.and_then(|s| c.and_then(|c| c.subs.iter().find(|x| x.folder == s)).map(|x| x.name.clone()).or_else(|| Some(s.to_string()))).unwrap_or_default();
    (cname, sname)
}

fn ownership_name(o: &str) -> &'static str {
    match o {
        "for-sale" => "For sale",
        "client-owned" => "Client owned",
        _ => "Personal",
    }
}

/// The naming context for one candidate.
pub fn ctx_for(w: &Watcher, c: &Candidate, cats: &[naming::Category], counter: u64) -> NameCtx {
    let (category, subcategory) = display_names(cats, &w.category, w.subcategory.as_deref());
    NameCtx {
        file_name: c.name().to_string(),
        is_dir: c.is_dir,
        folder: c.rel.rsplit_once('/').map(|(d, _)| d.to_string()).unwrap_or_default(),
        category,
        subcategory,
        ownership: ownership_name(&w.ownership).into(),
        watcher: w.name.clone(),
        now: None,
        counter,
        sidecar: BTreeMap::new(),
    }
}

// ---- a dry run ----------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
pub struct PreviewRow {
    pub path: String,
    pub is_dir: bool,
    pub size: u64,
    /// `take`, `wait` (still changing), `seen` (dealt with already).
    pub action: String,
    pub title: String,
    /// Where it would go in the store.
    pub folder: String,
}

/// What the watcher would do with what's there now. Changes nothing.
pub fn preview(dir: &Path, w: &Watcher, cats: &[naming::Category], now: u64) -> Result<Vec<PreviewRow>> {
    let mut counter = w.counter;
    let mut rows = Vec::new();
    for c in candidates(dir, w)? {
        let action = if w.has_seen(&c) {
            "seen"
        } else if !settled(&c, w, now, None) {
            "wait"
        } else {
            "take"
        };
        let (title, folder) = if action == "seen" {
            (String::new(), String::new())
        } else {
            counter += 1;
            let title = render_name(&w.pattern, &ctx_for(w, &c, cats, counter));
            let folder = naming::folder_for(&w.ownership, w.owner.as_deref(), &w.category, w.subcategory.as_deref(), &naming::model_slug(&title));
            (title, folder)
        };
        rows.push(PreviewRow { path: c.rel.clone(), is_dir: c.is_dir, size: c.size, action: action.into(), title, folder });
    }
    Ok(rows)
}

// ---- taking one ---------------------------------------------------------------------

/// What happened to one candidate.
#[derive(Debug)]
pub enum Taken {
    /// It's in the Vault now.
    Model(Box<Artifact>, Seen),
    /// The same file is in the Vault already (and the watcher skips those).
    Duplicate(Seen),
    /// It couldn't be taken; in move mode it was moved to `FAILED_DIR`.
    Failed(Seen, Problem),
}

/// Everything `take` needs from the Library.
pub struct TakeCtx<'a> {
    pub root: &'a Path,
    pub store: &'a str,
    pub device: &'a str,
    pub cats: &'a [naming::Category],
    /// Model ids in use.
    pub taken: &'a dyn Fn(&str) -> bool,
    /// sha256 of every file in the Vault.
    pub known: &'a HashSet<String>,
}

/// Brings one settled candidate in, following the watcher's settings.
/// `w.counter` goes up when a model is made.
pub fn take(w: &mut Watcher, dir: &Path, c: &Candidate, cx: &TakeCtx) -> Taken {
    let at = spoolbook_core::library::now_rfc3339();
    let seen = |outcome: &str, sha: &str, model: Option<String>| Seen { path: c.rel.clone(), size: c.size, modified: c.modified, sha256: sha.into(), outcome: outcome.into(), model, at: at.clone() };
    let fail = |w: &Watcher, msg: String, sha: &str| {
        let moved_to = if w.mode == "move" { move_to_failed(dir, c, &msg).ok() } else { None };
        Taken::Failed(seen("failed", sha, None), Problem { path: c.rel.clone(), message: msg, at: at.clone(), moved_to })
    };
    let sha = if c.is_dir {
        String::new()
    } else {
        match crate::sha_file(&c.path) {
            Ok((_, s)) => s,
            Err(e) => return fail(w, e, ""),
        }
    };
    if !sha.is_empty() && w.duplicates == "skip" && cx.known.contains(&sha) {
        return Taken::Duplicate(seen("duplicate", &sha, None));
    }
    let counter = w.counter + 1;
    let title = render_name(&w.pattern, &ctx_for(w, c, cx.cats, counter));
    let mut tags = w.tags.clone();
    if w.review {
        tags.push(REVIEW_TAG.into());
    }
    let plan = Plan {
        title,
        ownership: Some(w.ownership.clone()),
        owner: w.owner.clone(),
        category: w.category.clone(),
        subcategory: w.subcategory.clone(),
        tags,
        ..Default::default()
    };
    let mut a = match crate::ingest(&c.path, cx.root, cx.store, &plan, cx.taken, cx.device) {
        Ok(a) => a,
        Err(e) => return fail(w, e, &sha),
    };
    w.counter = counter;
    let mut notes = Vec::new();
    if !w.category.is_empty() && !cx.cats.iter().any(|x| x.folder == w.category) {
        notes.push(format!("The category \"{}\" isn't in your list.", w.category));
    }
    // Move mode: the original goes only once the copy matches it.
    if w.mode == "move" {
        let ok = if c.is_dir {
            let n = crate::walk(&c.path).map(|f| f.len()).unwrap_or(usize::MAX);
            let copied = a.files.iter().filter(|f| f.path.starts_with("source/")).count();
            n == copied
        } else {
            let same = crate::sha_file(&c.path).map(|(_, s)| s == sha).unwrap_or(false);
            let kept = a.source.kind == "zip" || a.files.iter().any(|f| f.sha256 == sha);
            same && kept
        };
        let removed = ok && if c.is_dir { fs::remove_dir_all(&c.path).is_ok() } else { fs::remove_file(&c.path).is_ok() };
        if !removed {
            notes.push("The original was left in the watched folder: it changed while it was copied, or couldn't be removed.".into());
        }
    }
    a.incoming = Some(Incoming { watcher: w.id.clone(), watcher_name: w.name.clone(), file: c.rel.clone(), at: at.clone(), notes });
    let _ = crate::write_mirror(cx.root, &a);
    let s = seen("taken", &sha, Some(a.id.clone()));
    Taken::Model(Box::new(a), s)
}

/// Moves a file the watcher couldn't take into `FAILED_DIR`, with a note.
fn move_to_failed(dir: &Path, c: &Candidate, why: &str) -> Result<String> {
    let failed = dir.join(FAILED_DIR);
    fs::create_dir_all(&failed).map_err(|e| e.to_string())?;
    let name = crate::safe_name(c.name());
    let mut to = name.clone();
    let mut n = 2;
    while failed.join(&to).exists() {
        to = match name.rsplit_once('.') {
            Some((s, e)) if !c.is_dir => format!("{s}-{n}.{e}"),
            _ => format!("{name}-{n}"),
        };
        n += 1;
    }
    fs::rename(&c.path, failed.join(&to)).map_err(|e| e.to_string())?;
    let _ = fs::write(failed.join(format!("{to}.txt")), format!("SpoolBook couldn't bring this into the Vault.\n\n{why}\n\nUse Retry in SpoolBook's Watchers to try again, or move it back by hand.\n"));
    Ok(format!("{FAILED_DIR}/{to}"))
}

/// Puts a file from `FAILED_DIR` back into the watched folder to try again.
pub fn retry(dir: &Path, moved_to: &str) -> Result<()> {
    let rel = moved_to.strip_prefix(&format!("{FAILED_DIR}/")).ok_or("That file isn't in the failed folder.")?;
    if rel.contains('/') || rel.contains("..") {
        return Err("That file isn't in the failed folder.".into());
    }
    let from = dir.join(FAILED_DIR).join(rel);
    let mut to = dir.join(rel);
    let mut n = 2;
    while to.exists() {
        to = dir.join(format!("{n}-{rel}"));
        n += 1;
    }
    fs::rename(&from, &to).map_err(|e| format!("Couldn't move it back: {e}"))?;
    let _ = fs::remove_file(dir.join(FAILED_DIR).join(format!("{rel}.txt")));
    Ok(())
}

/// Marks everything there now as dealt with ("only new files from now on").
pub fn mark_existing(dir: &Path, w: &mut Watcher) -> Result<usize> {
    let at = spoolbook_core::library::now_rfc3339();
    let list = candidates(dir, w)?;
    let n = list.len();
    for c in list {
        w.note(Seen { path: c.rel, size: c.size, modified: c.modified, sha256: String::new(), outcome: "was-there".into(), model: None, at: at.clone() });
    }
    Ok(n)
}

/// Remembers the last look at each folder, so "unchanged since then" can be told.
pub type Looks = HashMap<String, HashMap<String, (u64, u64)>>;

#[cfg(test)]
mod tests {
    use super::*;

    fn ctx(file: &str) -> NameCtx {
        NameCtx { file_name: file.into(), category: "Tools".into(), watcher: "Downloads".into(), counter: 7, now: Some(chrono::Local::now()), ..Default::default() }
    }

    #[test]
    fn patterns() {
        assert_eq!(render_name("[Category]-[FilenameNoExt]_watch", &ctx("Cable Clip.stl")), "Tools-Cable Clip_watch");
        assert_eq!(render_name(DEFAULT_PATTERN, &ctx("Cable Clip.stl")), "Cable Clip");
        // An empty part drops its separator.
        assert_eq!(render_name("[Subcategory]-[FilenameNoExt]", &ctx("a.stl")), "a");
        assert_eq!(render_name("[FilenameNoExt]-[Subcategory]", &ctx("a.stl")), "a");
        assert_eq!(render_name("[FilenameNoExt] [Counter] [Ext]", &ctx("Dragon.gcode.3mf")), "Dragon 007 gcode.3mf");
        assert_eq!(render_name("[FilenameWithExt]", &ctx("x.STL")), "x.STL");
        // Unsafe characters go, and an empty result falls back to the file name.
        assert_eq!(render_name("a/b:[WatcherName]", &ctx("x.stl")), "a b Downloads");
        assert_eq!(render_name("[Nope]", &ctx("x.stl")), "x");
        assert_eq!(render_name("[IngestDate]", &ctx("x.stl")).len(), 10);
    }

    #[test]
    fn finds_settles_and_takes() {
        let t = tempfile::tempdir().unwrap();
        let dir = t.path().join("in");
        let root = t.path().join("store");
        fs::create_dir_all(dir.join("sub")).unwrap();
        fs::create_dir_all(&root).unwrap();
        let stl = b"solid x\nendsolid x\n";
        fs::write(dir.join("Cable Clip.stl"), stl).unwrap();
        fs::write(dir.join("notes.txt"), b"hi").unwrap();
        fs::write(dir.join("big.stl.part"), b"..").unwrap();
        fs::write(dir.join("sub/deep.stl"), b"solid y\nendsolid y\n").unwrap();
        let mut w = Watcher { id: "w1".into(), name: "Downloads".into(), category: "tools".into(), pattern: "[Category]-[FilenameNoExt]_watch".into(), ..Default::default() };
        w.normalize();
        let list = candidates(&dir, &w).unwrap();
        assert_eq!(list.iter().map(|c| c.rel.as_str()).collect::<Vec<_>>(), ["Cable Clip.stl"]);
        w.subfolders = true;
        assert_eq!(candidates(&dir, &w).unwrap().len(), 2);
        w.subfolders = false;
        let c = &list[0];
        assert!(!settled(c, &w, c.modified + 1, None));
        assert!(settled(c, &w, c.modified + 60, None));
        assert!(!settled(c, &w, c.modified + 60, Some((c.size + 1, c.modified))));
        let rows = preview(&dir, &w, &naming::starter_categories(), c.modified + 60).unwrap();
        assert_eq!(rows[0].action, "take");
        assert_eq!(rows[0].folder, "personal/tools/tools-cable-clip-watch");

        let known = HashSet::new();
        let cats = naming::starter_categories();
        let cx = TakeCtx { root: &root, store: "s1", device: "d1", cats: &cats, taken: &|_| false, known: &known };
        let Taken::Model(a, seen) = take(&mut w, &dir, c, &cx) else { panic!() };
        assert_eq!(a.title, "Tools-Cable Clip_watch");
        assert!(a.tags.contains(&REVIEW_TAG.to_string()));
        assert_eq!(a.incoming.as_ref().unwrap().file, "Cable Clip.stl");
        assert!(!dir.join("Cable Clip.stl").exists(), "moved");
        assert!(root.join(&a.folder).join("source/Cable Clip.stl").exists());
        w.note(seen);
        assert_eq!(w.counter, 1);

        // The same file again is a duplicate (the Vault knows its sha256).
        fs::write(dir.join("again.stl"), stl).unwrap();
        let known: HashSet<String> = a.files.iter().map(|f| f.sha256.clone()).collect();
        let cx = TakeCtx { known: &known, ..cx };
        let c2 = candidates(&dir, &w).unwrap().remove(0);
        assert!(matches!(take(&mut w, &dir, &c2, &cx), Taken::Duplicate(_)));
        assert!(dir.join("again.stl").exists(), "duplicates stay where they are");

        // A file that can't be read as a model goes to the failed folder in move mode.
        fs::write(dir.join("broken.3mf"), b"not a zip").unwrap();
        let c3 = candidates(&dir, &w).unwrap().into_iter().find(|c| c.rel == "broken.3mf").unwrap();
        let Taken::Failed(_, p) = take(&mut w, &dir, &c3, &cx) else { panic!() };
        assert_eq!(p.moved_to.as_deref(), Some("_spoolbook-failed/broken.3mf"));
        assert!(dir.join("_spoolbook-failed/broken.3mf.txt").exists());
        assert!(candidates(&dir, &w).unwrap().iter().all(|c| c.rel != "broken.3mf"));
        retry(&dir, "_spoolbook-failed/broken.3mf").unwrap();
        assert!(dir.join("broken.3mf").exists());
    }

    #[test]
    fn copy_mode_and_existing_files() {
        let t = tempfile::tempdir().unwrap();
        let dir = t.path().join("in");
        let root = t.path().join("store");
        fs::create_dir_all(dir.join("Kit/parts")).unwrap();
        fs::create_dir_all(&root).unwrap();
        fs::write(dir.join("Kit/parts/a.stl"), b"solid a\nendsolid a\n").unwrap();
        fs::write(dir.join("Kit/readme.txt"), b"read me").unwrap();
        fs::write(dir.join("old.stl"), b"solid o\nendsolid o\n").unwrap();
        let mut w = Watcher { id: "w2".into(), name: "Kits".into(), group: "folder".into(), mode: "copy".into(), review: false, ..Default::default() };
        w.normalize();
        let list = candidates(&dir, &w).unwrap();
        assert_eq!(list.len(), 2);
        let kit = list.iter().find(|c| c.is_dir).unwrap();
        assert_eq!(kit.rel, "Kit");
        let known = HashSet::new();
        let cats = naming::starter_categories();
        let cx = TakeCtx { root: &root, store: "s1", device: "d1", cats: &cats, taken: &|_| false, known: &known };
        let Taken::Model(a, _) = take(&mut w, &dir, kit, &cx) else { panic!() };
        assert_eq!(a.title, "Kit");
        assert!(!a.tags.contains(&REVIEW_TAG.to_string()));
        assert_eq!(a.folder, "personal/other/kit");
        assert!(dir.join("Kit/parts/a.stl").exists(), "copy mode leaves the original");

        let mut w3 = w.clone();
        w3.ledger.clear();
        assert_eq!(mark_existing(&dir, &mut w3).unwrap(), 2);
        assert!(candidates(&dir, &w3).unwrap().iter().all(|c| w3.has_seen(c)));
    }
}
