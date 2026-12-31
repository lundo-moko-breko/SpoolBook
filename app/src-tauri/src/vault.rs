//! The Vault (spec §4.8, §6f) in the app: where the model store is on this
//! computer, and the commands the Vault page uses. The file work itself is in
//! `spoolbook-vault`; the Library keeps one `artifacts/<id>.json` per model.
//!
//! Every command goes through `dispatch`, so phones reach the same ones
//! through the Hub (reading only, apart from editing a model's details).

use std::sync::Arc;
use std::path::{Path, PathBuf};

use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use spoolbook_core::library::{RecordKind, StoredRecord};
use spoolbook_vault::{self as vault, naming, Artifact, Plan};

use crate::{err, AppState, CmdResult};

/// The library's model store settings: `settings/models.json`.
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
struct StoreSettings {
    /// The store's own id (records name it); the setting's id is `models`.
    #[serde(default)]
    store_id: String,
    /// `library` (a `models/` folder inside the library) or `elsewhere`
    /// (each computer says where it is mounted).
    #[serde(default)]
    location: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    name: Option<String>,
    /// Your own categories, in place of the starter list once changed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    categories: Option<Vec<naming::Category>>,
    /// Starter category/sub folder keys already offered to this Vault.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    starter_offered: Vec<String>,
}

const SETTING_ID: &str = "models";

fn library_path(state: &AppState) -> Option<PathBuf> {
    state.settings.lock().unwrap().library_path.clone().map(PathBuf::from)
}

pub(crate) fn device(state: &AppState) -> String {
    state.settings.lock().unwrap().device_id.clone()
}

fn store_settings(state: &AppState) -> CmdResult<(StoreSettings, Option<StoredRecord>)> {
    let lib = state.library.read().unwrap();
    let lib = lib.as_ref().ok_or("Pick a library folder first.")?;
    let (recs, _) = lib.list_records(RecordKind::Setting).map_err(err)?;
    let rec = recs.into_iter().find(|r| r.record.get("id").and_then(Value::as_str) == Some(SETTING_ID));
    let s = rec.as_ref().and_then(|r| serde_json::from_value::<StoreSettings>(r.record.clone()).ok()).unwrap_or_default();
    Ok((s, rec))
}

fn store_settings_merged(state: &AppState) -> CmdResult<(StoreSettings, Option<StoredRecord>)> {
    let (mut s, mut rec) = store_settings(state)?;
    if let Some(ref mut cats) = s.categories {
        if naming::merge_starter_categories(cats, &mut s.starter_offered, &naming::starter_categories()) {
            if let Ok(mut v) = serde_json::to_value(&s) {
                v["id"] = json!(SETTING_ID);
                if let Ok(saved) = save(state, RecordKind::Setting, v, rec.as_ref()) {
                    rec = Some(saved);
                }
            }
        }
    }
    Ok((s, rec))
}

/// Whether a path is still inside `root` once links are followed. For a file
/// that isn't there yet, its nearest folder that is there counts.
fn really_in(root: &std::path::Path, p: &std::path::Path) -> bool {
    let Ok(root) = root.canonicalize() else { return false };
    // A link to nowhere isn't "a file that isn't there yet": writing would follow it.
    let there = p.ancestors().find(|a| a.symlink_metadata().is_ok());
    there.and_then(|a| a.canonicalize().ok()).is_some_and(|a| a.starts_with(&root))
}

/// Where the model store is on this computer, or why it can't be used.
/// Refuses a path outside this computer's model store (what a phone may
/// name for the Print setup to read or write).
pub(crate) fn in_store(state: &AppState, path: &str) -> CmdResult<()> {
    let (_, root) = store_root(state)?;
    let p = std::path::Path::new(path);
    let ok = p.is_absolute() && !p.components().any(|c| matches!(c, std::path::Component::ParentDir)) && p.starts_with(&root) && really_in(&root, p);
    if ok { Ok(()) } else { Err("That file isn't in the model store.".into()) }
}

pub(crate) fn store_root_path(state: &AppState) -> Option<PathBuf> {
    store_root(state).ok().map(|(_, root)| root)
}

pub(crate) fn store_root_checked(state: &AppState) -> CmdResult<PathBuf> {
    let (s, root) = store_root(state)?;
    if !root.is_dir() && s.location == "elsewhere" {
        return Err(format!(
            "The model store isn't reachable at {}. Is the drive or share connected?",
            root.display()
        ));
    }
    Ok(root)
}

fn store_root(state: &AppState) -> CmdResult<(StoreSettings, PathBuf)> {
    let (s, _) = store_settings(state)?;
    let here = (!s.store_id.is_empty()).then(|| state.settings.lock().unwrap().model_stores.get(&s.store_id).cloned()).flatten();
    let root = match (s.location.as_str(), here) {
        (_, Some(p)) => PathBuf::from(p),
        ("elsewhere", None) => return Err("Say where the model store is on this computer in Settings, Models.".into()),
        _ => library_path(state).ok_or("Pick a library folder first.")?.join("models"),
    };
    Ok((s, root))
}

pub(crate) fn new_id() -> String {
    let mut b = [0u8; 6];
    let _ = getrandom_bytes(&mut b);
    hex_lower(&b)
}

fn getrandom_bytes(b: &mut [u8]) -> Result<(), ()> {
    // ring's SystemRandom is already a dependency of the app.
    use ring::rand::SecureRandom;
    ring::rand::SystemRandom::new().fill(b).map_err(|_| ())
}

fn hex_lower(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

#[derive(Serialize)]
struct StoreInfo {
    id: String,
    location: String,
    /// The folder on this computer (empty when it isn't set here yet).
    path: String,
    /// The default inside the library.
    default_path: String,
    ready: bool,
    /// Structured reason when `ready` is false: `"not_set_here"` or `"not_reachable"`.
    reason: Option<String>,
    problem: Option<String>,
    categories: Vec<naming::Category>,
    device: String,
}

fn store_info_from(state: &AppState, s: StoreSettings) -> StoreInfo {
    let default_path = library_path(state).map(|p| p.join("models").display().to_string()).unwrap_or_default();
    let here = (!s.store_id.is_empty())
        .then(|| state.settings.lock().unwrap().model_stores.get(&s.store_id).cloned())
        .flatten()
        .map(|p| p.trim().to_string())
        .filter(|p| !p.is_empty());
    let (path, problem, reason) = if s.location == "elsewhere" {
        match here {
            None => (
                String::new(),
                Some("Say where the model store is on this computer in Settings, Models.".into()),
                Some("not_set_here".into()),
            ),
            Some(p) => {
                if !Path::new(&p).is_dir() {
                    let msg = format!("The model store isn't reachable at {p}. Is the drive or share connected?");
                    (p, Some(msg), Some("not_reachable".into()))
                } else {
                    (p, None, None)
                }
            }
        }
    } else {
        match here {
            Some(p) => (p, None, None),
            None => match library_path(state) {
                Some(lib) => (lib.join("models").display().to_string(), None, None),
                None => (String::new(), Some("Pick a library folder first.".into()), None),
            },
        }
    };
    StoreInfo {
        ready: problem.is_none(),
        id: s.store_id,
        location: if s.location.is_empty() { "library".into() } else { s.location },
        path,
        default_path,
        reason,
        problem,
        categories: s.categories.unwrap_or_else(naming::starter_categories),
        device: device(state),
    }
}

fn store_info(state: &AppState) -> CmdResult<StoreInfo> {
    let (s, _) = store_settings_merged(state)?;
    Ok(store_info_from(state, s))
}

#[derive(Deserialize)]
struct StoreSet {
    location: String,
    #[serde(default)]
    path: Option<String>,
    #[serde(default)]
    categories: Option<Vec<naming::Category>>,
}

#[derive(Deserialize)]
struct StoreSetPath {
    path: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
struct StoreCheck {
    total: usize,
    matched: bool,
}

fn join_model_folder(root: &str, rel_folder: &str) -> PathBuf {
    let mut p = PathBuf::from(root);
    for seg in rel_folder.split(['/', '\\']).filter(|s| !s.is_empty() && *s != "." && *s != "..") {
        p.push(seg);
    }
    p
}

fn check_folders_with<F: FnMut(&str) -> bool>(folders: &[String], mut has_dir: F) -> StoreCheck {
    let total = folders.len();
    if total == 0 {
        return StoreCheck { total: 0, matched: true };
    }
    for folder in folders {
        if !folder.is_empty() && has_dir(folder) {
            return StoreCheck { total, matched: true };
        }
    }
    StoreCheck { total, matched: false }
}

/// Checks whether a candidate model-store folder contains at least one of this
/// library's expected model folders (by folder name only, stopping at the first
/// match, without reading or modifying any files).
fn store_check(state: &AppState, path: &str) -> CmdResult<StoreCheck> {
    let p = path.trim();
    if p.is_empty() || !Path::new(p).is_dir() {
        return Err(format!("Folder not found: {p}"));
    }
    let folders: Vec<String> = artifacts(state)?
        .into_iter()
        .filter_map(|r| serde_json::from_value::<Artifact>(r.record).ok())
        // Linked models stay where they are, so they're never in the store.
        .filter(|a| !a.is_linked() && !a.folder.is_empty())
        .map(|a| a.folder)
        .collect();
    Ok(check_folders_with(&folders, |rel| join_model_folder(p, rel).is_dir()))
}

/// Sets only this computer's local path for a library whose models live
/// elsewhere. Never writes `settings/models.json` or changes shared `location`,
/// `categories`, or `store_id`.
fn store_set_path(state: &AppState, a: StoreSetPath) -> CmdResult<StoreInfo> {
    let (s, _) = store_settings(state)?;
    if s.location != "elsewhere" || s.store_id.is_empty() {
        return Err("This library doesn't keep its models in a separate folder.".into());
    }
    let p = a.path.trim();
    if p.is_empty() || !Path::new(p).is_dir() {
        return Err(format!("Folder not found: {p}"));
    }
    {
        let mut st = state.settings.lock().unwrap();
        st.model_stores.insert(s.store_id.clone(), p.to_string());
        let copy = st.clone();
        drop(st);
        crate::save_settings(state, &copy)?;
    }
    Ok(store_info_from(state, s))
}

fn store_set(state: &AppState, a: StoreSet) -> CmdResult<StoreInfo> {
    let (mut s, rec) = store_settings(state)?;
    if s.store_id.is_empty() {
        s.store_id = new_id();
    }
    match a.location.as_str() {
        "library" | "elsewhere" => s.location = a.location.clone(),
        _ => return Err("The model store is in the library or elsewhere.".into()),
    }
    if let Some(c) = a.categories {
        if !c.iter().any(|c| c.folder == "other") {
            return Err("Keep the Other category: models without one go there.".into());
        }
        let mut seen: std::collections::HashSet<String> = s.starter_offered.iter().cloned().collect();
        for key in naming::starter_keys(&naming::starter_categories()) {
            if seen.insert(key.clone()) {
                s.starter_offered.push(key);
            }
        }
        s.categories = Some(c);
    }
    {
        let mut st = state.settings.lock().unwrap();
        match a.path.as_deref().map(str::trim).filter(|p| !p.is_empty()) {
            Some(p) if a.location == "elsewhere" => {
                if !Path::new(p).is_dir() {
                    return Err(format!("Folder not found: {p}"));
                }
                st.model_stores.insert(s.store_id.clone(), p.to_string());
            }
            _ => {
                st.model_stores.remove(&s.store_id);
            }
        }
        let copy = st.clone();
        drop(st);
        crate::save_settings(state, &copy)?;
    }
    let mut v = serde_json::to_value(&s).map_err(err)?;
    v["id"] = json!(SETTING_ID);
    save(state, RecordKind::Setting, v, rec.as_ref())?;
    store_info(state)
}

pub(crate) fn save(state: &AppState, kind: RecordKind, v: Value, old: Option<&StoredRecord>) -> CmdResult<StoredRecord> {
    let lib = state.library.read().unwrap();
    let lib = lib.as_ref().ok_or("Pick a library folder first.")?;
    let (path, version) = lib.save_record(kind, v.clone(), old.map(|r| r.path.as_str()), old.map(|r| r.version.clone()), &device(state)).map_err(err)?;
    Ok(StoredRecord { path, version, record: v })
}

pub(crate) fn artifacts(state: &AppState) -> CmdResult<Vec<StoredRecord>> {
    let lib = state.library.read().unwrap();
    let lib = lib.as_ref().ok_or("Pick a library folder first.")?;
    Ok(lib.list_records(RecordKind::Artifact).map_err(err)?.0)
}

fn find(state: &AppState, id: &str) -> CmdResult<(Artifact, StoredRecord)> {
    let lib = state.library.read().unwrap();
    let rec = lib.as_ref().ok_or("Pick a library folder first.")?.find_record(RecordKind::Artifact, id).map_err(err)?.ok_or_else(|| format!("No model {id} in the Vault."))?;
    let a: Artifact = serde_json::from_value(rec.record.clone()).map_err(|e| format!("{}: {e}", rec.path))?;
    Ok((a, rec))
}

pub(crate) fn keep(state: &AppState, a: &Artifact, old: Option<&StoredRecord>) -> CmdResult<StoredRecord> {
    let mut v = serde_json::to_value(a).map_err(err)?;
    // Book-keeping the Library adds on its own.
    if let Some(o) = v.as_object_mut() {
        o.remove("updated_at");
        o.remove("updated_by");
    }
    save(state, RecordKind::Artifact, v, old)
}

fn data_url(bytes: &[u8], path: &str) -> String {
    let l = path.to_ascii_lowercase();
    let mime = if l.ends_with(".png") { "image/png" } else if l.ends_with(".jpg") || l.ends_with(".jpeg") { "image/jpeg" } else if l.ends_with(".webp") { "image/webp" } else if l.ends_with(".gif") { "image/gif" } else if l.ends_with(".pdf") { "application/pdf" } else { "text/plain" };
    format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes))
}

// ---- commands -----------------------------------------------------------------

#[derive(Deserialize)]
struct PathArgs {
    path: String,
}

#[derive(Deserialize)]
struct AddArgs {
    path: String,
    plan: Plan,
    #[serde(default, rename = "_device")]
    device: Option<Value>,
}

#[derive(Deserialize)]
struct IdArgs {
    id: String,
    #[serde(default)]
    path: Option<String>,
}

#[derive(Deserialize)]
struct LocateArgs {
    id: String,
    #[serde(default)]
    path: Option<String>,
    #[serde(default, rename = "_device")]
    device: Option<Value>,
}

#[derive(Deserialize)]
struct FileLocateArgs {
    id: String,
    path: String,
    target: String,
    #[serde(default)]
    accept_changed: bool,
    #[serde(default, rename = "_device")]
    device: Option<Value>,
}

#[derive(Deserialize)]
struct CopyInArgs {
    id: String,
    #[serde(default)]
    path: Option<String>,
    #[serde(default)]
    all: bool,
    #[serde(default, rename = "_device")]
    device: Option<Value>,
}

#[derive(Deserialize)]
struct RevisionArgs {
    id: String,
    path: String,
    #[serde(default)]
    branch: Option<String>,
    #[serde(default)]
    notes: Option<String>,
}

#[derive(Deserialize)]
struct UpdateArgs {
    id: String,
    title: Option<String>,
    description: Option<String>,
    tags: Option<Vec<String>>,
    url: Option<String>,
    designer: Option<String>,
    license: Option<String>,
    ownership: Option<String>,
    owner: Option<String>,
    category: Option<String>,
    subcategory: Option<String>,
    genre: Option<String>,
    universe: Option<String>,
    scale: Option<String>,
    kind: Option<String>,
    cover: Option<String>,
    parts: Option<Vec<vault::Part>>,
    print_pictures: Option<Vec<vault::PrintPicture>>,
}

#[derive(Deserialize)]
struct OpenArgs {
    id: String,
    #[serde(default)]
    path: Option<String>,
    /// `open` (its own app), `reveal` (in Finder / Explorer) or `slicer`.
    how: String,
    #[serde(default)]
    slicer: Option<String>,
}

#[derive(Deserialize)]
struct RestoreArgs {
    folders: Vec<String>,
}

fn inspect_now(path: &str) -> CmdResult<Value> {
    let look = vault::inspect(Path::new(path))?;
    let mut v = serde_json::to_value(&look).map_err(err)?;
    v["cover"] = look.cover_png.as_deref().map(|b| json!(data_url(b, "x.png"))).unwrap_or(Value::Null);
    Ok(v)
}

/// The model store ready to write to: its id, folder on this computer and categories.
pub(crate) fn ready_store(state: &AppState) -> CmdResult<(String, PathBuf, Vec<naming::Category>)> {
    let (s, root) = store_root(state)?;
    let s = if s.store_id.is_empty() {
        store_set(state, StoreSet { location: "library".into(), path: None, categories: None })?;
        store_settings_merged(state)?.0
    } else {
        store_settings_merged(state)?.0
    };
    std::fs::create_dir_all(&root).map_err(|e| format!("Couldn't make the model store at {}: {e}", root.display()))?;
    Ok((s.store_id, root, s.categories.unwrap_or_else(naming::starter_categories)))
}

/// The categories, for names and pickers (works without a reachable store).
pub(crate) fn categories(state: &AppState) -> Vec<naming::Category> {
    store_settings_merged(state).ok().and_then(|(s, _)| s.categories).unwrap_or_else(naming::starter_categories)
}

const HUB_ONLY_LINK: &str = "Links can only be made on the Hub's computer.";

fn add_now(state: &AppState, a: AddArgs) -> CmdResult<StoredRecord> {
    if a.device.is_some() && a.plan.link {
        return Err(HUB_ONLY_LINK.into());
    }
    let (s, root) = store_root(state)?;
    let s = if s.store_id.is_empty() {
        // The first model: the store gets its id now.
        store_set(state, StoreSet { location: "library".into(), path: None, categories: None })?;
        store_root(state)?.0
    } else {
        s
    };
    std::fs::create_dir_all(&root).map_err(|e| format!("Couldn't make the model store at {}: {e}", root.display()))?;
    let ids: std::collections::HashSet<String> = artifacts(state)?.iter().filter_map(|r| r.record.get("id").and_then(Value::as_str).map(str::to_string)).collect();
    let art = vault::ingest(Path::new(&a.path), &root, &s.store_id, &a.plan, &|id| ids.contains(id), &device(state))?;
    keep(state, &art, None)
}

/// A model started from just a name: its folder in the store, with no files yet.
fn new_now(state: &AppState, plan: Plan, caller: Option<&Value>) -> CmdResult<StoredRecord> {
    if caller.is_some() && plan.link {
        return Err(HUB_ONLY_LINK.into());
    }
    let (store, root, _) = ready_store(state)?;
    let ids: std::collections::HashSet<String> = artifacts(state)?.iter().filter_map(|r| r.record.get("id").and_then(Value::as_str).map(str::to_string)).collect();
    let art = vault::create(&root, &store, &plan, &|id| ids.contains(id))?;
    keep(state, &art, None)
}

/// A model downloaded on a phone, in the iPhone app's Model sites sheet: the Hub
/// saved the upload and hands it here. It goes into the Vault marked for Incoming
/// review, with the page it came from kept as its source so the designer gets
/// credit. Only the Hub's upload route calls this (never `/api/call`): it takes a
/// path and removes the upload's folder afterward.
#[derive(Deserialize)]
pub(crate) struct SiteDownloadIn {
    /// The upload, in a folder of its own that the Hub made for it.
    path: String,
    name: String,
    #[serde(default)]
    page: Option<String>,
    #[serde(default)]
    title: Option<String>,
    #[serde(default)]
    site: Option<String>,
    #[serde(default, rename = "_device")]
    device: Option<Value>,
}

pub(crate) fn site_download_in(state: &AppState, a: SiteDownloadIn) -> CmdResult<Value> {
    let path = PathBuf::from(&a.path);
    let out = site_download_take(state, &a, &path);
    if let Some(dir) = path.parent() {
        let _ = std::fs::remove_dir_all(dir);
    }
    out
}

fn site_download_take(state: &AppState, a: &SiteDownloadIn, path: &Path) -> CmdResult<Value> {
    let (_, sha) = vault::sha_file(path)?;
    let arts = artifacts(state)?;
    let same = arts.iter().find(|r| r.record.get("files").and_then(Value::as_array).is_some_and(|fs| fs.iter().any(|f| f.get("sha256").and_then(Value::as_str) == Some(sha.as_str()))));
    if let Some(r) = same {
        let id = r.record.get("id").and_then(Value::as_str).unwrap_or_default();
        let title = r.record.get("title").and_then(Value::as_str).unwrap_or_default();
        return Ok(json!({ "id": id, "title": title, "duplicate": true }));
    }
    let (store, root, _) = ready_store(state)?;
    let ids: std::collections::HashSet<String> = arts.iter().filter_map(|r| r.record.get("id").and_then(Value::as_str).map(str::to_string)).collect();
    let stem = Path::new(&a.name).file_stem().and_then(|s| s.to_str()).unwrap_or("Model").to_string();
    let title = site_title(a.title.as_deref(), a.site.as_deref()).unwrap_or(stem);
    let page = a.page.clone().filter(|p| p.starts_with("https://") || p.starts_with("http://"));
    let plan = Plan { title, ownership: Some("personal".into()), url: page.clone(), tags: vec![vault::watch::REVIEW_TAG.into()], ..Default::default() };
    let mut art = vault::ingest(path, &root, &store, &plan, &|id| ids.contains(id), &device(state))?;
    let from = a.device.as_ref().and_then(|d| d.get("name")).and_then(Value::as_str).unwrap_or("your phone").to_string();
    let mut notes = Vec::new();
    if let Some(site) = a.site.as_deref().filter(|s| !s.is_empty()) {
        notes.push(format!("Downloaded from {site}."));
    }
    if page.is_none() {
        notes.push("The model's page wasn't known: add its link so the designer gets credit.".into());
    }
    art.incoming = Some(vault::Incoming { watcher: "phone".into(), watcher_name: from, file: a.name.clone(), at: spoolbook_core::library::now_rfc3339(), notes });
    let _ = vault::write_mirror(&root, &art);
    keep(state, &art, None)?;
    Ok(json!({ "id": art.id, "title": art.title, "duplicate": false }))
}

/// A page title without the site's name around it ("Cable clip by Lundo | MakerWorld" → "Cable clip by Lundo").
fn site_title(title: Option<&str>, site: Option<&str>) -> Option<String> {
    let mut t = title?.trim().to_string();
    for sep in [" | ", " - ", " – ", " — "] {
        if let Some((head, tail)) = t.rsplit_once(sep) {
            let tail = tail.to_lowercase();
            if site.is_some_and(|s| tail.contains(&s.to_lowercase())) || ["makerworld", "printables", "thingiverse", "thangs", "cults", "myminifactory"].iter().any(|k| tail.contains(k)) {
                t = head.trim().to_string();
            }
        }
    }
    let t: String = t.chars().take(120).collect();
    (!t.is_empty()).then_some(t)
}

fn revision_now(state: &AppState, a: RevisionArgs) -> CmdResult<StoredRecord> {
    let (_, root) = store_root(state)?;
    let (art, rec) = find(state, &a.id)?;
    let next = vault::add_revision(&root, &art, Path::new(&a.path), a.branch.as_deref().unwrap_or("main"), None, a.notes.as_deref().unwrap_or(""), &device(state))?;
    keep(state, &next, Some(&rec))
}

/// Renders a cropped print picture as the model's cover file (`images/print-cover.jpg`
/// for copied models) and updates `.spoolbook/thumb.png` without modifying the original JPEG.
pub(crate) fn apply_media_cover_bytes(
    root: &Path,
    a: &mut Artifact,
    media_bytes: &[u8],
    crop: Option<[f32; 4]>,
) -> CmdResult<()> {
    let cropped = vault::pictures::crop_jpeg(media_bytes, crop)
        .ok_or("SpoolBook couldn't crop that picture.")?;
    let png = vault::pictures::thumbnail(&cropped, vault::THUMB_SIZE)
        .ok_or("SpoolBook couldn't make a thumbnail from that picture.")?;
    let thumb_path = root.join(&a.folder).join(vault::THUMB);
    if let Some(d) = thumb_path.parent() {
        std::fs::create_dir_all(d).map_err(|e| format!("Couldn't write {}: {e}", thumb_path.display()))?;
    }
    std::fs::write(&thumb_path, png).map_err(|e| format!("Couldn't write {}: {e}", thumb_path.display()))?;
    if !a.is_linked() {
        let rel = "images/print-cover.jpg".to_string();
        let cover_path = root.join(&a.folder).join(&rel);
        if let Some(d) = cover_path.parent() {
            std::fs::create_dir_all(d).map_err(|e| format!("Couldn't write {}: {e}", cover_path.display()))?;
        }
        std::fs::write(&cover_path, &cropped).map_err(|e| format!("Couldn't write {}: {e}", cover_path.display()))?;
        let (size, sha256) = vault::sha_file(&cover_path)?;
        if let Some(entry) = a.files.iter_mut().find(|f| f.path == rel) {
            entry.size = size;
            entry.sha256 = sha256;
            entry.role = "image".into();
        } else {
            a.files.push(vault::FileEntry {
                path: rel.clone(),
                size,
                sha256,
                role: "image".into(),
                ..Default::default()
            });
        }
        a.cover = Some(rel);
    } else {
        a.cover = None;
    }
    Ok(())
}

fn update_now(state: &AppState, u: UpdateArgs) -> CmdResult<StoredRecord> {
    let (_, root) = store_root(state)?;
    let (mut a, rec) = find(state, &u.id)?;
    if let Some(t) = u.title.map(|t| t.trim().to_string()) {
        if t.is_empty() {
            return Err("A model needs a name.".into());
        }
        a.title = t;
    }
    if let Some(d) = u.description {
        a.description = d.trim().into();
    }
    if let Some(t) = u.tags {
        let mut tags: Vec<String> = t.iter().map(|x| x.trim().to_lowercase()).filter(|x| !x.is_empty()).collect();
        tags.sort();
        tags.dedup();
        a.tags = tags;
    }
    let opt = |s: String| Some(s.trim().to_string()).filter(|s| !s.is_empty());
    if let Some(x) = u.url {
        a.source.url = opt(x);
    }
    if let Some(x) = u.designer {
        a.source.designer = opt(x);
    }
    if let Some(x) = u.license {
        a.source.license = opt(x);
    }
    if let Some(pics) = u.print_pictures {
        let mut cleaned: Vec<vault::PrintPicture> = Vec::new();
        for mut p in pics {
            crate::media::validate_media_path(&p.path)?;
            p.crop = p.crop.map(vault::clamp_crop);
            if let Some(existing) = cleaned.iter_mut().find(|x| x.path == p.path) {
                *existing = p;
            } else {
                cleaned.push(p);
            }
        }
        a.print_pictures = cleaned;
    }
    if let Some(x) = u.genre {
        a.genre = opt(x);
    }
    if let Some(x) = u.universe {
        a.universe = opt(x);
    }
    if let Some(x) = u.scale {
        a.scale = opt(x);
    }
    if let Some(x) = u.kind {
        a.kind = opt(x);
    }
    if let Some(c) = u.cover {
        if c.starts_with("media/") {
            crate::media::validate_media_path(&c)?;
            let orig = {
                let lib = state.library.read().unwrap();
                let lib = lib.as_ref().ok_or("Pick a library folder first.")?;
                lib.store()
                    .read(&c)
                    .map_err(err)?
                    .ok_or_else(|| "That print picture isn't there any more.".to_string())?
            };
            let crop = a.print_pictures.iter().find(|p| p.path == c).and_then(|p| p.crop);
            apply_media_cover_bytes(&root, &mut a, &orig, crop)?;
        } else {
            if !a.files.iter().any(|f| f.path == c && f.role == "image") {
                return Err("Pick one of the model's pictures as its cover.".into());
            }
            // The grid picture must follow the cover, or the Vault list keeps showing the old one.
            let png = vault::file_path(&a, &root, &device(state), &c)
                .ok()
                .and_then(|p| std::fs::read(p).ok())
                .and_then(|b| vault::pictures::thumbnail(&b, vault::THUMB_SIZE))
                .ok_or("SpoolBook can't read that picture to make the Vault's small picture from it. Pick a JPEG, PNG, WebP or GIF picture.")?;
            let p = root.join(&a.folder).join(vault::THUMB);
            if let Some(d) = p.parent() {
                std::fs::create_dir_all(d).map_err(|e| format!("Couldn't write {}: {e}", p.display()))?;
            }
            std::fs::write(&p, png).map_err(|e| format!("Couldn't write {}: {e}", p.display()))?;
            a.cover = Some(c);
        }
    }
    if let Some(parts) = u.parts {
        a.parts = parts.into_iter().filter(|p| a.files.iter().any(|f| f.path == p.path)).map(|mut p| {
            p.qty = p.qty.clamp(1, 999);
            p
        }).collect();
    }
    let moved = u.ownership.is_some() || u.category.is_some() || u.subcategory.is_some() || u.owner.is_some();
    if moved {
        let ownership = u.ownership.unwrap_or_else(|| a.ownership.clone());
        let owner = u.owner.or_else(|| a.owner.clone());
        let category = u.category.unwrap_or_else(|| a.category.clone());
        let sub = match u.subcategory {
            Some(s) if s.is_empty() => None,
            Some(s) => Some(s),
            None => a.subcategory.clone(),
        };
        a = vault::move_to(&root, &a, &ownership, owner.as_deref(), &category, sub.as_deref())?;
    } else {
        vault::write_mirror(&root, &a)?;
    }
    keep(state, &a, Some(&rec))
}

fn image_now(state: &AppState, a: IdArgs) -> CmdResult<Option<String>> {
    let (_, root) = store_root(state)?;
    let (art, _) = find(state, &a.id)?;
    let rel = a.path.unwrap_or_else(|| vault::THUMB.to_string());
    let p = match vault::file_path(&art, &root, &device(state), &rel) {
        Ok(p) => p,
        // Linked on another computer: its grid picture is still in the store.
        Err(_) if rel != vault::THUMB => vault::file_path(&art, &root, &device(state), vault::THUMB)?,
        Err(e) => return Err(e),
    };
    let Ok(bytes) = std::fs::read(&p) else { return Ok(None) };
    if crate::vault::naming::role_of(&rel) == "image" && bytes.len() > 1_500_000 {
        // Big photos are sent smaller.
        if let Some(png) = vault::pictures::thumbnail(&bytes, 1600) {
            return Ok(Some(data_url(&png, "x.png")));
        }
    }
    if bytes.len() > 25 << 20 {
        return Err("That file is too big to show here.".into());
    }
    Ok(Some(data_url(&bytes, &rel)))
}

fn open_now(state: &AppState, a: OpenArgs) -> CmdResult<()> {
    let (_, root) = store_root(state)?;
    let (art, _) = find(state, &a.id)?;
    let p = match a.path.as_deref() {
        Some(rel) => vault::file_path(&art, &root, &device(state), rel)?,
        None => vault::files_root(&art, &root, &device(state)).ok_or("This model is linked to a folder on another computer. Use Locate to say where it is on this one.")?,
    };
    if !p.exists() {
        return Err(format!("{} isn't there any more. Use Check files to update the list.", p.display()));
    }
    match a.how.as_str() {
        // Kept files are never opened in place: the slicer gets a working copy.
        "slicer" => {
            let rel = a.path.as_deref().ok_or("Pick a file to open.")?;
            let copy = vault::work::open_copy(&root, &art, &device(state), rel)?;
            crate::slicers::launch(state, a.slicer.as_deref().ok_or("Pick a slicer.")?, Some(&copy))
        }
        "reveal" => reveal(&p),
        _ => open_with_system(&p),
    }
}

fn open_with_system(p: &Path) -> CmdResult<()> {
    let mut c = if cfg!(target_os = "macos") {
        std::process::Command::new("open")
    } else if cfg!(target_os = "windows") {
        let mut c = std::process::Command::new("cmd");
        c.args(["/C", "start", ""]);
        c
    } else {
        std::process::Command::new("xdg-open")
    };
    c.arg(p).spawn().map(|_| ()).map_err(|e| format!("Couldn't open {}: {e}", p.display()))
}

pub(crate) fn reveal(p: &Path) -> CmdResult<()> {
    let r = if cfg!(target_os = "macos") {
        std::process::Command::new("open").arg("-R").arg(p).spawn()
    } else if cfg!(target_os = "windows") {
        std::process::Command::new("explorer").arg(format!("/select,{}", p.display())).spawn()
    } else {
        std::process::Command::new("xdg-open").arg(if p.is_dir() { p } else { p.parent().unwrap_or(p) }).spawn()
    };
    r.map(|_| ()).map_err(|e| format!("Couldn't show {}: {e}", p.display()))
}

fn refresh_now(state: &AppState, id: &str) -> CmdResult<StoredRecord> {
    let (_, root) = store_root(state)?;
    let (art, rec) = find(state, id)?;
    let next = vault::refresh_files(&root, &art, &device(state))?;
    if serde_json::to_value(&next).map_err(err)? == serde_json::to_value(&art).map_err(err)? {
        return Ok(rec);
    }
    keep(state, &next, Some(&rec))
}

fn locate_now(state: &AppState, a: LocateArgs) -> CmdResult<StoredRecord> {
    if a.device.is_some() {
        return Err(HUB_ONLY_LINK.into());
    }
    let (_, root) = store_root(state)?;
    let (mut art, rec) = find(state, &a.id)?;
    let path = a.path.ok_or("Pick the folder.")?;
    let meta = std::fs::symlink_metadata(&path).map_err(|_| format!("Folder not found: {path}"))?;
    if meta.file_type().is_symlink() {
        return Err("Pick the real folder, not a shortcut or symlink.".into());
    }
    if !meta.is_dir() {
        return Err(format!("Folder not found: {path}"));
    }
    let canonical = std::fs::canonicalize(&path)
        .map(|p| p.display().to_string())
        .unwrap_or(path);
    let link = art.link.as_mut().ok_or("This model is in the model store already.")?;
    link.paths.insert(device(state), canonical);
    vault::write_mirror(&root, &art)?;
    keep(state, &art, Some(&rec))
}

fn file_locate_now(state: &AppState, a: FileLocateArgs) -> CmdResult<Value> {
    if a.device.is_some() {
        return Err(HUB_ONLY_LINK.into());
    }
    let (_, root) = store_root(state)?;
    let (art, rec) = find(state, &a.id)?;
    let res = vault::locate_file(
        &root,
        &art,
        &device(state),
        &a.path,
        Path::new(&a.target),
        a.accept_changed,
    )?;
    if let Some(ref next) = res.artifact {
        let saved = keep(state, next, Some(&rec))?;
        Ok(json!({ "status": "ok", "record": saved }))
    } else {
        Ok(json!({
            "status": "hash_mismatch",
            "expected_sha256": res.expected_sha256,
            "actual_sha256": res.actual_sha256,
            "actual_size": res.actual_size,
        }))
    }
}

fn copy_in_now(state: &AppState, a: CopyInArgs) -> CmdResult<StoredRecord> {
    if a.device.is_some() {
        return Err(HUB_ONLY_LINK.into());
    }
    let (_, root) = store_root(state)?;
    let (art, rec) = find(state, &a.id)?;
    let next = if art.is_linked() {
        vault::copy_in_folder(&root, &art, &device(state))?
    } else if a.all {
        vault::copy_in_all_files(&root, &art, &device(state))?
    } else {
        let rel = a.path.as_deref().ok_or("Which file?")?;
        vault::copy_in_file(&root, &art, &device(state), rel)?
    };
    keep(state, &next, Some(&rec))
}

fn remove_now(state: &AppState, id: &str) -> CmdResult<()> {
    let (_, rec) = find(state, id)?;
    let lib = state.library.read().unwrap();
    lib.as_ref().ok_or("Pick a library folder first.")?.delete_record(&rec.path, rec.version.clone()).map_err(err)
}

#[derive(Deserialize)]
struct ModelTrashArgs {
    id: String,
    #[serde(default, rename = "_device")]
    device: Option<Value>,
}

/// Moves a whole model to `<store>/.spoolbook-trash/` and deletes its Library record.
/// Refuses while a slice of that model is running. Moves the folder first, then deletes
/// the record with the version read beforehand; if the record changed in between, moves
/// the folder back so nothing is lost.
pub(crate) fn model_trash_now(
    state: &AppState,
    id: &str,
    caller: Option<&Value>,
) -> CmdResult<vault::model_trash::Manifest> {
    model_trash_with_hook(state, id, caller, || {})
}

fn model_trash_with_hook<F: FnOnce()>(
    state: &AppState,
    id: &str,
    caller: Option<&Value>,
    before_delete: F,
) -> CmdResult<vault::model_trash::Manifest> {
    if let Some(kind) = caller.and_then(|d| d.get("kind")).and_then(Value::as_str) {
        if matches!(kind, "viewer" | "slicer" | "familiar") {
            return Err("Only paired devices can move a model to Trash.".into());
        }
    }
    if let Some(cur) = crate::slicing::current() {
        if cur.state == "running" && cur.artifact == id {
            return Err("That model is being sliced right now. Cancel the slice before moving it to Trash.".into());
        }
    }
    let root = store_root_checked(state)?;
    let (art, rec) = find(state, id)?;
    let by = caller
        .and_then(|d| d.get("name").and_then(Value::as_str).filter(|s| !s.trim().is_empty()))
        .or_else(|| caller.and_then(|d| d.get("id").and_then(Value::as_str).filter(|s| !s.trim().is_empty())))
        .map(str::to_string)
        .unwrap_or_else(|| "this computer".into());
    // Moving a folder takes everything in it along.
    let mine = art.folder.trim_matches('/').to_lowercase();
    if let Some(other) = artifacts(state)?.iter().filter_map(|r| serde_json::from_value::<Artifact>(r.record.clone()).ok()).find(|o| {
        let theirs = o.folder.trim_matches('/').to_lowercase();
        o.id != art.id && (theirs == mine || theirs.starts_with(&format!("{mine}/")))
    }) {
        return Err(format!("The files of {} are in the same folder, so {} can't be moved to Trash. “Remove from the Vault…” stops listing it.", other.title, art.title));
    }
    let at = spoolbook_core::library::now_rfc3339();
    let manifest = vault::model_trash::trash_model(&root, &art, &by, &at)?;
    before_delete();
    let del_res = {
        let lib = state.library.read().unwrap();
        match lib.as_ref() {
            Some(lib) => lib.delete_record(&rec.path, rec.version.clone()).map_err(err),
            None => Err("No library is open.".to_string()),
        }
    };
    if let Err(e) = del_res {
        if let Err(back) = vault::model_trash::restore(&root, &manifest.id) {
            return Err(format!("{} is still in the Vault, but its files are in Trash and couldn't be moved back: {back}", art.title));
        }
        return Err(format!(
            "Couldn't move {} to Trash because the model changed in the meantime: {e}",
            art.title
        ));
    }
    Ok(manifest)
}

/// Models in the store that the Library doesn't list (brought back after a
/// library was rebuilt, or removed from the Vault earlier).
fn found_now(state: &AppState) -> CmdResult<Vec<Value>> {
    let (_, root) = store_root(state)?;
    let known: std::collections::HashSet<String> = artifacts(state)?.iter().filter_map(|r| r.record.get("id").and_then(Value::as_str).map(str::to_string)).collect();
    Ok(vault::find_models(&root)
        .into_iter()
        .filter(|a| !known.contains(&a.id))
        .map(|a| json!({ "id": a.id, "title": a.title, "folder": a.folder, "files": a.files.len(), "linked": a.is_linked() }))
        .collect())
}

fn restore_now(state: &AppState, folders: Vec<String>) -> CmdResult<usize> {
    let (s, root) = store_root(state)?;
    let known: std::collections::HashSet<String> = artifacts(state)?.iter().filter_map(|r| r.record.get("id").and_then(Value::as_str).map(str::to_string)).collect();
    let mut n = 0;
    for mut a in vault::find_models(&root).into_iter().filter(|a| folders.contains(&a.folder) && !known.contains(&a.id)) {
        a.store = s.store_id.clone();
        vault::write_mirror(&root, &a)?;
        keep(state, &a, None)?;
        n += 1;
    }
    Ok(n)
}

/// Projects SpoolBook made for the slicer lately (calibration tests,
/// starters, transmogrified copies): kept for a while in the app's folder,
/// worth keeping in the Vault.
fn recent_projects(state: &AppState) -> Vec<Value> {
    let Some(dir) = state.settings_path.parent().map(|p| p.join("projects")) else { return vec![] };
    let mut out: Vec<(u64, Value)> = Vec::new();
    for e in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        for f in std::fs::read_dir(e.path()).into_iter().flatten().flatten() {
            let p = f.path();
            if p.extension().map(|x| x == "3mf").unwrap_or(false) {
                let when = f.metadata().ok().and_then(|m| m.modified().ok()).and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_secs()).unwrap_or(0);
                out.push((when, json!({ "path": p.display().to_string(), "name": p.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default(), "at": spoolbook_core::library::rfc3339(when as i64) })));
            }
        }
    }
    out.sort_by(|a, b| b.0.cmp(&a.0));
    out.into_iter().map(|x| x.1).collect()
}

#[derive(Deserialize)]
struct WorkArgs {
    id: String,
    file: String,
    #[serde(default)]
    branch: Option<String>,
    #[serde(default)]
    notes: Option<String>,
    #[serde(default)]
    slicer: Option<String>,
}

#[derive(Deserialize)]
struct MeshArgs {
    id: String,
    path: String,
    /// A file in the work folder rather than a kept one.
    #[serde(default)]
    work: bool,
    /// Set only by the Hub's `/api/vault/file` route to allow `parts/<32-hex>.3mf`.
    #[serde(default)]
    parts_send: bool,
}

#[derive(Deserialize)]
struct PartsArgs {
    id: String,
    #[serde(default)]
    parts: Vec<String>,
    /// A kept .3mf to fit to the printer instead of loose parts.
    #[serde(default)]
    from: Option<String>,
    #[serde(default)]
    center: Option<[f64; 2]>,
    /// Bed size in mm; when present, loose parts are arranged across as many plates as needed.
    #[serde(default)]
    bed: Option<vault::arrange::Bed>,
    /// True for a delta (round) bed.
    #[serde(default)]
    round: bool,
    /// The printer model's code (`AC-KobraS1M`), for the new project's name.
    #[serde(default)]
    code: Option<String>,
    #[serde(default)]
    printer: Option<String>,
    /// Which of your printers it's for: its sliced file is expected back.
    #[serde(default)]
    printer_id: Option<String>,
    /// The printer's loaded slots, in its order: project filament N is slot N.
    #[serde(default)]
    slots: Vec<PartSlot>,
    /// Which project filament (1-based) prints each part, by part path.
    #[serde(default)]
    extruders: std::collections::HashMap<String, u32>,
    /// When true, write a temporary `parts/<32-hex>.3mf` for a joined computer to fetch.
    #[serde(default)]
    send: bool,
}

#[derive(Deserialize)]
struct PartSlot {
    color: String,
    material: String,
    name: String,
}

fn work_now(state: &AppState, id: &str) -> CmdResult<Vec<vault::work::Work>> {
    let (_, root) = store_root(state)?;
    let (art, _) = find(state, id)?;
    Ok(vault::work::list(&root, &art))
}

fn work_keep(state: &AppState, a: WorkArgs) -> CmdResult<StoredRecord> {
    let (_, root) = store_root(state)?;
    let (art, rec) = find(state, &a.id)?;
    let next = vault::work::keep(&root, &art, &a.file, a.branch.as_deref().unwrap_or("main"), a.notes.as_deref().unwrap_or(""), &device(state))?;
    keep(state, &next, Some(&rec))
}

fn work_overwrite(state: &AppState, a: WorkArgs) -> CmdResult<StoredRecord> {
    let (_, root) = store_root(state)?;
    let (art, rec) = find(state, &a.id)?;
    let next = vault::work::overwrite(&root, &art, &a.file, a.notes.as_deref().unwrap_or(""), &device(state))?;
    keep(state, &next, Some(&rec))
}

#[derive(Deserialize)]
struct AddFilesArgs {
    id: String,
    paths: Vec<String>,
    /// `part`, `doc` or `image`.
    kind: String,
    #[serde(default)]
    group: String,
    #[serde(default)]
    link: bool,
    #[serde(default, rename = "_device")]
    device: Option<Value>,
}

fn add_files_now(state: &AppState, a: AddFilesArgs) -> CmdResult<StoredRecord> {
    if a.device.is_some() && a.link {
        return Err(HUB_ONLY_LINK.into());
    }
    let (_, root) = store_root(state)?;
    let (art, rec) = find(state, &a.id)?;
    let paths: Vec<std::path::PathBuf> = a.paths.iter().map(std::path::PathBuf::from).collect();
    let next = vault::add_files(&root, &art, &device(state), &paths, &a.kind, &a.group, a.link)?;
    keep(state, &next, Some(&rec))
}

fn work_discard(state: &AppState, a: WorkArgs) -> CmdResult<()> {
    let (_, root) = store_root(state)?;
    let (art, _) = find(state, &a.id)?;
    vault::work::discard(&root, &art, &a.file)
}

// Working copies open on other computers: the last backup of each.

#[derive(Deserialize)]
struct Caller {
    id: String,
    #[serde(default)]
    name: String,
}

#[derive(Deserialize)]
struct DraftArgs {
    id: String,
    #[serde(default)]
    file: String,
    /// The file a joined computer sent.
    #[serde(default)]
    path: String,
    #[serde(default)]
    from: String,
    /// Whose backup, by the computer's id.
    #[serde(default)]
    device: String,
    #[serde(default)]
    branch: Option<String>,
    #[serde(default)]
    notes: Option<String>,
    /// Said by the Hub, never by the caller.
    #[serde(default, rename = "_device")]
    caller: Option<Caller>,
}

const DRAFT_FROM_JOINED: &str = "Only a computer connected to the Hub sends backups.";

fn draft_list(state: &AppState, a: DraftArgs) -> CmdResult<Value> {
    let (_, root) = store_root(state)?;
    let (art, _) = find(state, &a.id)?;
    let me = a.caller.map(|c| c.id);
    let all = vault::drafts::list(&root, &art).into_iter().map(|d| {
        let mine = me.as_deref() == Some(d.device.as_str());
        json!({ "device": d.device, "computer": d.computer, "file": d.file, "from": d.from, "size": d.size, "at": d.at, "mine": mine })
    });
    Ok(Value::Array(all.collect()))
}

fn draft_save(state: &AppState, a: DraftArgs) -> CmdResult<()> {
    let c = a.caller.ok_or(DRAFT_FROM_JOINED)?;
    let (_, root) = store_root(state)?;
    let (art, _) = find(state, &a.id)?;
    vault::drafts::save(&root, &art, Path::new(&a.path), &c.id, &c.name, &a.file, &a.from)?;
    // Saved often, so what was sent doesn't wait here for hours.
    let _ = std::fs::remove_file(&a.path);
    Ok(())
}

/// A computer takes back its own backup: the copy there was kept or thrown away.
fn draft_drop(state: &AppState, a: DraftArgs) -> CmdResult<()> {
    let c = a.caller.ok_or(DRAFT_FROM_JOINED)?;
    let (_, root) = store_root(state)?;
    let (art, _) = find(state, &a.id)?;
    vault::drafts::discard(&root, &art, &c.id, &a.file)
}

fn draft_keep(state: &AppState, a: DraftArgs) -> CmdResult<StoredRecord> {
    let (_, root) = store_root(state)?;
    let (art, rec) = find(state, &a.id)?;
    let next = vault::drafts::keep(&root, &art, &a.device, &a.file, a.branch.as_deref().unwrap_or("main"), a.notes.as_deref().unwrap_or(""), &device(state))?;
    keep(state, &next, Some(&rec))
}

/// Throws away any computer's backup: only from the Hub's own window.
fn draft_discard(state: &AppState, a: DraftArgs) -> CmdResult<()> {
    if a.caller.is_some() {
        return Err("Another computer's backup is thrown away on the Hub's computer.".into());
    }
    let (_, root) = store_root(state)?;
    let (art, _) = find(state, &a.id)?;
    vault::drafts::discard(&root, &art, &a.device, &a.file)
}

fn work_open(state: &AppState, a: WorkArgs) -> CmdResult<()> {
    let (_, root) = store_root(state)?;
    let (art, _) = find(state, &a.id)?;
    let p = vault::work::path(&root, &art, &a.file)?;
    match a.slicer.as_deref() {
        Some(s) => crate::slicers::launch(state, s, Some(&p)),
        None => reveal(&p),
    }
}

/// A file's full path on this computer (kept, or in the work folder), for
/// the Start print card.
fn path_now(state: &AppState, a: MeshArgs) -> CmdResult<String> {
    let (_, root) = store_root(state)?;
    let (art, _) = find(state, &a.id)?;
    let p = if a.work && a.parts_send && a.path.starts_with("parts/") {
        vault::work::sent_parts_path(&root, &art, &a.path)?
    } else if a.work {
        vault::work::path(&root, &art, &a.path)?
    } else {
        vault::file_path(&art, &root, &device(state), &a.path)?
    };
    Ok(p.display().to_string())
}

/// Triangles for the 3D viewer: nine little-endian floats each, base64.
fn mesh_now(state: &AppState, a: MeshArgs) -> CmdResult<Value> {
    let (_, root) = store_root(state)?;
    let (art, _) = find(state, &a.id)?;
    let p = if a.work { vault::work::path(&root, &art, &a.path)? } else { vault::file_path(&art, &root, &device(state), &a.path)? };
    let (tris, thinned) = vault::mesh::read_any(&p, 1_200_000)?;
    let size = vault::mesh::size_of(&tris);
    Ok(json!({
        "data": base64::engine::general_purpose::STANDARD.encode(vault::mesh::to_bytes(&tris)),
        "triangles": tris.len(),
        "thinned": thinned,
        "size": size,
    }))
}

/// Resolves a `.3mf` project file through the same store/model path checks as `vault_mesh`.
fn project_path(state: &AppState, id: &str, path: &str, work: bool) -> CmdResult<PathBuf> {
    if !path.to_ascii_lowercase().ends_with(".3mf") {
        return Err("Only .3mf projects can be opened in the project viewer.".into());
    }
    let (_, root) = store_root(state)?;
    let (art, _) = find(state, id)?;
    if work {
        vault::work::path(&root, &art, path)
    } else {
        vault::file_path(&art, &root, &device(state), path)
    }
}

/// Desktop-only `.3mf` project metadata (plates, real bed size, filaments, objects).
/// The Hub gives it to joined computers only.
#[tauri::command]
pub async fn vault_project_view(
    app: tauri::AppHandle,
    id: String,
    path: String,
    work: bool,
) -> CmdResult<vault::project::ProjectView> {
    use tauri::Manager;
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<Arc<AppState>>();
        let p = project_path(&state, &id, &path, work)?;
        vault::project::project_view(&p)
    })
    .await
    .map_err(err)?
}

/// Desktop-only lazy object-space mesh loader for one object in a `.3mf` project.
/// Enforces the 150k per-object triangle budget. The Hub gives it to joined computers only.
#[tauri::command]
pub async fn vault_project_mesh(
    app: tauri::AppHandle,
    id: String,
    path: String,
    work: bool,
    object_id: String,
    budget: Option<usize>,
) -> CmdResult<Value> {
    use tauri::Manager;
    tauri::async_runtime::spawn_blocking(move || project_mesh_now(&app.state::<Arc<AppState>>(), ProjectArgs { id, path, work, object_id: Some(object_id), budget })).await.map_err(err)?
}

/// A `.3mf` project of a model, and one of its objects.
#[derive(Deserialize)]
struct ProjectArgs {
    id: String,
    path: String,
    #[serde(default)]
    work: bool,
    #[serde(default, alias = "objectId")]
    object_id: Option<String>,
    #[serde(default)]
    budget: Option<usize>,
}

fn project_mesh_now(state: &AppState, a: ProjectArgs) -> CmdResult<Value> {
    let p = project_path(state, &a.id, &a.path, a.work)?;
    let cap = a.budget.unwrap_or(vault::project::OBJECT_TRI_BUDGET).clamp(1, vault::project::OBJECT_TRI_BUDGET);
    let mesh = vault::project::project_mesh(&p, &a.object_id.ok_or("Which object?")?, cap)?;
    let mut out = json!({
        "data": base64::engine::general_purpose::STANDARD.encode(vault::mesh::to_bytes(&mesh.tris)),
        "triangles": mesh.tris.len(),
    });
    if let Some(colors) = mesh.colors {
        out["colors"] = json!(base64::engine::general_purpose::STANDARD.encode(colors));
    }
    Ok(out)
}

fn part_thumb_now(state: &AppState, a: IdArgs) -> CmdResult<Option<String>> {
    let (_, root) = store_root(state)?;
    let (art, _) = find(state, &a.id)?;
    let rel = a.path.ok_or("Which part?")?;
    Ok(vault::part_thumb(&root, &art, &device(state), &rel)?.map(|b| data_url(&b, "x.png")))
}

/// Converts a STEP/STP part into a cached binary STL under
/// `<model>/.spoolbook/parts/<sha256>.stl` (using the bundled `spoolbook-step`
/// helper) and returns `(cached_stl_path, hash_changed)`.
fn step_mesh_status(state: &AppState, art: &Artifact, rel_path: &str, force: bool) -> CmdResult<(PathBuf, bool)> {
    if !vault::step::is_step(rel_path) {
        return Err(format!("{rel_path} isn't a STEP file."));
    }
    let (_, root) = store_root(state)?;
    let step_file = vault::file_path(art, &root, &device(state), rel_path)?;
    if !step_file.is_file() {
        return Err(format!("{rel_path} isn't there any more. Use Check files to update the list."));
    }
    let model_folder = root.join(&art.folder);
    vault::step::resolve_cached_step(&model_folder, &step_file, rel_path, force, |src, out| {
        vault::step::convert_step(src, out)
    })
}

/// Cached binary STL path for a STEP/STP part (converting via `spoolbook-step` if needed).
pub(crate) fn step_mesh(state: &AppState, art: &Artifact, rel_path: &str, force: bool) -> CmdResult<PathBuf> {
    step_mesh_status(state, art, rel_path, force).map(|(p, _)| p)
}

#[derive(Deserialize)]
struct StepRebuildArgs {
    id: String,
    path: String,
}

fn step_rebuild_now(state: &AppState, a: StepRebuildArgs) -> CmdResult<Value> {
    let (_, root) = store_root(state)?;
    let (art, _) = find(state, &a.id)?;
    let cached = step_mesh(state, &art, &a.path, true)?;
    let model_folder = root.join(&art.folder);
    let rel = cached
        .strip_prefix(&model_folder)
        .map(|p| p.to_string_lossy().replace('\\', "/"))
        .unwrap_or_else(|_| cached.display().to_string());
    Ok(json!({ "path": rel, "rebuilt": true }))
}

/// The chosen parts as a project to fit to a printer: where it is, and
/// where the fitted copy goes (a working copy named for the printer model).
fn parts_project_now(state: &AppState, a: PartsArgs) -> CmdResult<Value> {
    if a.send && a.from.is_some() {
        return Err("Only loose parts can be sent as a new project.".into());
    }
    let (_, root) = store_root(state)?;
    let (art, _) = find(state, &a.id)?;
    let slug = art.folder.rsplit('/').next().unwrap_or(&art.id).to_string();
    let code: String = a.code.as_deref().unwrap_or("printer").chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-').collect();
    let printer = a.printer.as_deref().unwrap_or(&code).to_string();
    let mut rebuilt = Vec::new();
    let arrange_opts = a.bed.map(|bed| vault::work::ArrangeOptions {
        bed,
        round: a.round,
        printer: a.printer.clone(),
    });
    let (source, stem, note, plates, notes) = match a.from.as_deref() {
        Some(rel) => {
            if !rel.to_ascii_lowercase().ends_with(".3mf") || vault::naming::role_of(rel) == "sliced" {
                return Err("Only a .3mf project can be fitted to a printer.".into());
            }
            let p = vault::file_path(&art, &root, &device(state), rel)?;
            let name = rel.rsplit('/').next().unwrap_or(rel);
            let stem = name[..name.len() - 4].to_string();
            (p, stem, format!("{name} fitted to {printer}"), None, Vec::new())
        }
        None => {
            let mut resolved = std::collections::HashMap::new();
            for rel in &a.parts {
                if vault::step::is_step(rel) {
                    let (mesh_path, changed) = step_mesh_status(state, &art, rel, false)?;
                    if changed {
                        let name = art.parts.iter().find(|p| &p.path == rel).map(|p| p.name.clone()).unwrap_or_else(|| rel.clone());
                        rebuilt.push(name);
                    }
                    resolved.insert(rel.clone(), mesh_path);
                }
            }
            let slots: Vec<(String, String, String)> = a.slots.iter().map(|s| (s.color.clone(), s.material.clone(), s.name.clone())).collect();
            if a.send {
                vault::work::prune_sent_parts(&vault::work::dir(&root, &art).join("parts"), std::time::Duration::from_secs(3600));
                let mut b = [0u8; 16];
                getrandom_bytes(&mut b).map_err(|_| "Couldn't generate a project filename.".to_string())?;
                let file_name = format!("{}.3mf", hex_lower(&b));
                let built = vault::work::parts_project_arranged(
                    &root,
                    &art,
                    &device(state),
                    &a.parts,
                    a.center.unwrap_or([128.0, 128.0]),
                    &slots,
                    &a.extruders,
                    &resolved,
                    Some(&file_name),
                    arrange_opts.as_ref(),
                )?;
                return Ok(json!({
                    "file": format!("parts/{file_name}"),
                    "rebuilt": rebuilt,
                    "plates": built.plates,
                    "notes": built.notes,
                }));
            }
            let built = vault::work::parts_project_arranged(
                &root,
                &art,
                &device(state),
                &a.parts,
                a.center.unwrap_or([128.0, 128.0]),
                &slots,
                &a.extruders,
                &resolved,
                None,
                arrange_opts.as_ref(),
            )?;
            (built.path, slug, format!("New project for {printer}"), Some(built.plates), built.notes)
        }
    };
    let output = vault::work::new_output(&root, &art, &format!("{stem}_{code}.3mf"), &note, a.printer_id.as_deref())?;
    let mut out = json!({
        "source": source.display().to_string(),
        "output": output.display().to_string(),
        "rebuilt": rebuilt,
        "notes": notes,
    });
    if let Some(plates) = plates {
        out["plates"] = json!(plates);
    }
    Ok(out)
}

#[derive(Deserialize)]
struct MakeArgs {
    id: String,
    /// Turn parts to their best side and spread them out with the slicer.
    #[serde(default)]
    orient: bool,
}

/// Makes a model's base `.3mf` project from its STL/OBJ/STEP parts: as a new
/// base when it has none, else a new revision on main. "As they are" keeps
/// each part's orientation from its file and lays them out on a 256 mm bed;
/// `orient` asks the slicer's command line to choose (spec §6f, Make a project).
/// Returns the model, not yet saved, and notes.
pub(crate) fn make_project(state: &AppState, art: &Artifact, orient: bool) -> CmdResult<(Artifact, Vec<String>)> {
    let (_, root) = store_root(state)?;
    if art.is_linked() {
        return Err("This model is linked where it is. Copy it into the model store first to make a project in it.".into());
    }
    let ext = |p: &str| p.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
    let meshes: Vec<String> = art.parts.iter().map(|p| p.path.clone()).filter(|p| matches!(ext(p).as_str(), "stl" | "obj")).collect();
    let steps: Vec<String> = art.parts.iter().map(|p| p.path.clone()).filter(|p| matches!(ext(p).as_str(), "step" | "stp")).collect();
    if meshes.is_empty() && steps.is_empty() {
        return Err("This model has no STL, OBJ or STEP parts to make a project from.".into());
    }
    let mut notes = Vec::new();
    let project = if orient {
        let program = crate::slicing::CLI_SLICERS[..1]
            .iter()
            .find_map(|id| crate::slicers::app_path(state, id).and_then(|p| crate::slicing::cli_program(&p)))
            .ok_or("Auto-orient uses OrcaSlicer, which isn't on this computer (or set where it is in Device Settings › Slicers).")?;
        let tmp = std::env::temp_dir().join("spoolbook-orient").join(new_id());
        std::fs::create_dir_all(&tmp).map_err(|e| e.to_string())?;
        // STL/OBJ go in as SpoolBook's own project (it keeps how many of each);
        // STEP files are converted to cached STLs via `spoolbook-step` first.
        let mut inputs = Vec::new();
        if !meshes.is_empty() {
            inputs.push(vault::work::parts_project(&root, art, &device(state), &meshes, [128.0, 128.0], &[], &Default::default())?);
        }
        for s in &steps {
            let (mesh_path, changed) = step_mesh_status(state, art, s, false)?;
            if changed {
                let name = art.parts.iter().find(|p| &p.path == s).map(|p| p.name.clone()).unwrap_or_else(|| s.clone());
                notes.push(format!("Mesh rebuilt from the updated STEP ({name})."));
            }
            inputs.push(mesh_path);
        }
        let made = crate::slicing::orient_now(&program, &inputs, &tmp);
        let kept = made.map(|(p, w)| {
            let to = tmp.join(format!("{}.3mf", art.folder.rsplit('/').next().unwrap_or("project")));
            let _ = std::fs::rename(&p, &to);
            notes.extend(w.into_iter().take(3));
            to
        });
        match kept {
            Ok(p) => {
                notes.push("Orientation was chosen automatically: check it before printing.".into());
                p
            }
            Err(e) => {
                let _ = std::fs::remove_dir_all(&tmp);
                return Err(e);
            }
        }
    } else {
        let mut all_parts = meshes;
        let mut resolved = std::collections::HashMap::new();
        for s in &steps {
            let (mesh_path, changed) = step_mesh_status(state, art, s, false)?;
            if changed {
                let name = art.parts.iter().find(|p| &p.path == s).map(|p| p.name.clone()).unwrap_or_else(|| s.clone());
                notes.push(format!("Mesh rebuilt from the updated STEP ({name})."));
            }
            resolved.insert(s.clone(), mesh_path);
            all_parts.push(s.clone());
        }
        let opts = vault::work::ArrangeOptions {
            bed: vault::arrange::Bed { x: 256.0, y: 256.0, z: 256.0 },
            round: false,
            printer: None,
        };
        let built = vault::work::parts_project_arranged(
            &root,
            art,
            &device(state),
            &all_parts,
            [128.0, 128.0],
            &[],
            &Default::default(),
            &resolved,
            None,
            Some(&opts),
        )?;
        notes.extend(built.notes);
        built.path
    };
    let note = if orient { "Made from the parts, oriented by OrcaSlicer" } else { "Made from the parts, as they are" };
    let next = vault::add_revision(&root, art, &project, "main", None, note, &device(state));
    if orient {
        if let Some(d) = project.parent() {
            let _ = std::fs::remove_dir_all(d);
        }
    }
    Ok((next?, notes))
}

fn make_project_now(state: &AppState, a: MakeArgs) -> CmdResult<Value> {
    let (art, rec) = find(state, &a.id)?;
    let (next, notes) = make_project(state, &art, a.orient)?;
    let r = keep(state, &next, Some(&rec))?;
    Ok(json!({ "record": r, "notes": notes }))
}

/// A queued sliced file: `id` is the PRINTER (so a slicer key only reaches its own queue).
#[derive(Deserialize)]
struct SlicedArgs {
    id: String,
    job: String,
    #[serde(default)]
    artifact: Option<String>,
    /// The receiving printer's model code, added to the kept file's name.
    #[serde(default)]
    code: Option<String>,
    /// The file it was sliced from (a working copy or a kept project), from the match.
    #[serde(default)]
    from: Option<String>,
}

/// The model a queued sliced file came from, if its name says so.
fn sliced_match(state: &AppState, a: SlicedArgs) -> CmdResult<Value> {
    let (_, name) = crate::scrying::queue_file(state, &a.id, &a.job)?;
    let Ok((_, root)) = store_root(state) else { return Ok(Value::Null) };
    let models: Vec<Artifact> = artifacts(state)?.into_iter().filter_map(|r| serde_json::from_value(r.record).ok()).collect();
    Ok(match vault::sliced::find_model(&root, &models, &name, Some(&a.id)) {
        Some((i, from)) => json!({ "artifact": models[i].id, "title": models[i].title, "from": from }),
        None => Value::Null,
    })
}

/// Keeps a queued sliced file in a model's sliced/ folder.
fn sliced_keep(state: &AppState, a: SlicedArgs) -> CmdResult<StoredRecord> {
    let (path, name) = crate::scrying::queue_file(state, &a.id, &a.job)?;
    let (_, root) = store_root(state)?;
    let (art, rec) = find(state, a.artifact.as_deref().ok_or("Which model?")?)?;
    let name = vault::sliced::with_code(&name, a.code.as_deref().unwrap_or(""));
    // The revision it was sliced from: the working copy's, or the kept file's.
    let from_rev = a.from.as_deref().and_then(|f| match f.strip_prefix(&format!("{}/", vault::work::WORK)) {
        Some(w) => vault::work::list(&root, &art).into_iter().find(|x| x.file == w).and_then(|x| x.rev),
        None => art.revisions.iter().find(|r| r.file == f).map(|r| r.id.clone()),
    });
    let made = vault::SlicedFor { received_by: Some(a.id.clone()), from_rev, ..Default::default() };
    let next = vault::sliced::keep(&root, &art, &device(state), &path, &name, made)?;
    keep(state, &next, Some(&rec))
}

#[derive(Deserialize)]
struct SlicedFileArgs {
    /// The model.
    artifact: String,
    path: String,
    #[serde(default)]
    work: bool,
    /// The printer, when queueing it.
    #[serde(default)]
    id: Option<String>,
}

fn sliced_path(state: &AppState, a: &SlicedFileArgs) -> CmdResult<PathBuf> {
    let (_, root) = store_root(state)?;
    let (art, _) = find(state, &a.artifact)?;
    let p = if a.work { vault::work::path(&root, &art, &a.path)? } else { vault::file_path(&art, &root, &device(state), &a.path)? };
    if vault::naming::role_of(&a.path) != "sliced" {
        return Err("That isn't a sliced file.".into());
    }
    Ok(p)
}

/// Time, grams, filaments and the picture of a sliced file in a model.
fn sliced_info(state: &AppState, a: SlicedFileArgs) -> CmdResult<Value> {
    serde_json::to_value(crate::scrying::print_file_at(&sliced_path(state, &a)?)?).map_err(err)
}

/// Where a sliced file is on this computer and how big it is, for the G-code
/// preview. Only the Hub asks (to serve a phone the file in pieces); it isn't a
/// command a phone may run itself.
fn sliced_where(state: &AppState, a: &SlicedFileArgs) -> CmdResult<Value> {
    let p = sliced_path(state, a)?;
    let size = std::fs::metadata(&p).map_err(|e| format!("Couldn't read {}: {e}", a.path))?.len();
    Ok(json!({ "path": p.to_string_lossy(), "size": size }))
}

/// Most bytes the preview reads in one go.
const PIECE_MAX: u64 = 32 * 1024 * 1024;

/// A piece of a sliced file for the G-code preview on this computer: `len`
/// bytes from `offset` (`len` 0 → just the file size, 8 bytes little-endian).
/// Raw bytes, so a big plate isn't turned into text on the way.
#[tauri::command]
pub async fn vault_sliced_piece(app: tauri::AppHandle, artifact: String, path: String, work: bool, offset: u64, len: u64) -> CmdResult<tauri::ipc::Response> {
    use std::io::{Read, Seek};
    use tauri::Manager;
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<Arc<AppState>>();
        let p = sliced_path(&state, &SlicedFileArgs { artifact, path: path.clone(), work, id: None })?;
        let mut f = std::fs::File::open(&p).map_err(|e| format!("Couldn't open {path}: {e}"))?;
        let size = f.metadata().map_err(err)?.len();
        if len == 0 {
            return Ok(tauri::ipc::Response::new(size.to_le_bytes().to_vec()));
        }
        let first = offset.min(size);
        let n = len.min(PIECE_MAX).min(size - first);
        let mut buf = vec![0u8; n as usize];
        f.seek(std::io::SeekFrom::Start(first)).and_then(|_| f.read_exact(&mut buf)).map_err(|e| format!("Couldn't read {path}: {e}"))?;
        Ok(tauri::ipc::Response::new(buf))
    })
    .await
    .map_err(err)?
}

/// Puts a sliced file from a model in a printer's queue (works from a phone too:
/// the computer with the model store reads it), and returns the job.
fn sliced_queue(state: &AppState, a: SlicedFileArgs) -> CmdResult<String> {
    let printer = a.id.clone().ok_or("Which printer?")?;
    let p = sliced_path(state, &a)?;
    crate::scrying::queue_add_file(state, &printer, &p, "Vault")
}

#[derive(Deserialize)]
struct FileEditArgs {
    id: String,
    path: String,
    #[serde(flatten)]
    edit: vault::files::FileEdit,
    /// Injected by the Hub on remote requests; only the local owner may rename files.
    #[serde(default, rename = "_device")]
    device: Option<Value>,
}

fn file_basename(path: &str) -> &str {
    path.rsplit('/').next().unwrap_or(path)
}

/// Returns true if any artifact other than `artifact_id` currently has (or previously
/// had via `renamed_from`) a file matching `name` (by bare filename) or `exact_path`.
fn other_artifact_claims_file(
    all_artifacts: &[StoredRecord],
    artifact_id: &str,
    match_fn: impl Fn(&str) -> bool,
) -> bool {
    all_artifacts.iter().any(|rec| {
        let Ok(art) = serde_json::from_value::<Artifact>(rec.record.clone()) else {
            return false;
        };
        if art.id == artifact_id {
            return false;
        }
        art.files.iter().any(|f| match_fn(&f.path))
            || art.revisions.iter().any(|r| {
                match_fn(&r.file) || r.renamed_from.iter().any(|old| match_fn(old))
            })
    })
}

/// Updates `RecordKind::Print` records whose `file` references `old_path` (or
/// its bare filename) so print history stays linked after a 3MF rename.
/// Bare-name matches are updated only when no other artifact has (or had, via
/// `renamed_from`) a file of that name; ambiguous bare names are left alone.
fn update_print_log_refs(state: &AppState, artifact_id: &str, old_path: &str, new_path: &str) {
    let old_name = file_basename(old_path);
    let new_name = file_basename(new_path);
    let (all_artifacts, artifacts_ok) = match artifacts(state) {
        Ok(list) => (list, true),
        Err(e) => {
            eprintln!("spoolbook: skipping bare-name print log updates after rename (couldn't list models: {e})");
            (Vec::new(), false)
        }
    };
    let bare_ambiguous = !artifacts_ok
        || other_artifact_claims_file(&all_artifacts, artifact_id, |p| file_basename(p) == old_name);
    let exact_ambiguous = if old_path.contains('/') {
        !artifacts_ok || other_artifact_claims_file(&all_artifacts, artifact_id, |p| p == old_path)
    } else {
        bare_ambiguous
    };
    let prints = {
        let lib = state.library.read().unwrap();
        let Some(lib) = lib.as_ref() else { return };
        lib.list_records(RecordKind::Print).map(|(recs, _)| recs).unwrap_or_default()
    };
    let mut failed = 0usize;
    for rec in prints {
        let Some(cur) = rec.record.get("file").and_then(Value::as_str) else { continue };
        let updated = if cur == old_path && !exact_ambiguous {
            Some(new_path.to_string())
        } else if cur == old_name && !bare_ambiguous {
            Some(new_name.to_string())
        } else {
            None
        };
        if let Some(next_file) = updated {
            let mut v = rec.record.clone();
            v["file"] = Value::String(next_file);
            if let Some(o) = v.as_object_mut() {
                o.remove("updated_at");
                o.remove("updated_by");
            }
            if let Err(e) = save(state, RecordKind::Print, v, Some(&rec)) {
                failed += 1;
                let pid = rec.record.get("id").and_then(Value::as_str).unwrap_or(&rec.path);
                eprintln!("spoolbook: failed to update print log {pid} after rename: {e}");
            }
        }
    }
    if failed > 0 {
        eprintln!(
            "spoolbook: renamed {old_path} -> {new_path}, but {failed} print log record(s) could not be updated"
        );
    }
}

fn file_edit(state: &AppState, a: FileEditArgs) -> CmdResult<StoredRecord> {
    if a.device.is_some()
        && a.edit
            .rename
            .as_deref()
            .map(str::trim)
            .is_some_and(|s| !s.is_empty())
    {
        return Err("Only the computer that keeps the library can rename files.".into());
    }
    let (_, root) = store_root(state)?;
    let (art, rec) = find(state, &a.id)?;
    let old_idx = art.files.iter().position(|f| f.path == a.path);
    let next = vault::files::edit(&root, &art, &a.path, &a.edit)?;
    let saved = keep(state, &next, Some(&rec))?;
    if let Some(idx) = old_idx {
        if let Some(new_path) = next.files.get(idx).map(|f| f.path.as_str()) {
            if new_path != a.path {
                update_print_log_refs(state, &art.id, &a.path, new_path);
            }
        }
    }
    Ok(saved)
}

fn file_delete(state: &AppState, a: IdArgs) -> CmdResult<StoredRecord> {
    let (_, root) = store_root(state)?;
    let (art, rec) = find(state, &a.id)?;
    let next = vault::files::delete(&root, &art, &device(state), a.path.as_deref().ok_or("Which file?")?)?;
    keep(state, &next, Some(&rec))
}

fn trash_now(state: &AppState, id: &str) -> CmdResult<Vec<vault::files::Trashed>> {
    let (_, root) = store_root(state)?;
    let (art, _) = find(state, id)?;
    Ok(vault::files::trash(&root, &art))
}

fn trash_restore(state: &AppState, a: IdArgs) -> CmdResult<StoredRecord> {
    let (_, root) = store_root(state)?;
    let (art, rec) = find(state, &a.id)?;
    let next = vault::files::restore(&root, &art, &device(state), a.path.as_deref().ok_or("Which file?")?)?;
    keep(state, &next, Some(&rec))
}

#[derive(Deserialize)]
struct SliceArgs {
    /// The model.
    id: String,
    /// A .3mf in the model, or a working copy's file name when `work`.
    path: String,
    #[serde(default)]
    work: bool,
    /// 0 = every plate.
    #[serde(default)]
    plate: u32,
    /// Refuse a slice the slicer warns about.
    #[serde(default)]
    strict: bool,
    /// Which slicer; the first one on this computer that slices from its command line otherwise.
    #[serde(default)]
    slicer: Option<String>,
    /// Filaments with far-apart temperatures may print together.
    #[serde(default)]
    mix_temp: bool,
}

#[derive(Deserialize)]
struct JobArgs {
    job: String,
}

/// The slicers on this computer that can slice from their command line.
fn slice_slicers(state: &AppState) -> Vec<Value> {
    crate::slicing::CLI_SLICERS
        .iter()
        .filter(|id| crate::slicers::app_path(state, id).and_then(|a| crate::slicing::cli_program(&a)).is_some())
        .map(|id| json!({ "id": id, "name": crate::slicers::name_of(id) }))
        .collect()
}

/// Slices a project of a model in the background (see `slicing`).
fn slice_start(state: &AppState, a: SliceArgs) -> CmdResult<String> {
    let (_, root) = store_root(state)?;
    let (art, _) = find(state, &a.id)?;
    if !a.path.to_ascii_lowercase().ends_with(".3mf") || vault::naming::role_of(&a.path) == "sliced" {
        return Err("Only a .3mf project can be sliced.".into());
    }
    let input = if a.work { vault::work::path(&root, &art, &a.path)? } else { vault::file_path(&art, &root, &device(state), &a.path)? };
    let ids: Vec<&str> = match a.slicer.as_deref() {
        Some(s) => vec![s],
        None => crate::slicing::CLI_SLICERS.to_vec(),
    };
    let (slicer, program) = ids
        .iter()
        .find_map(|id| crate::slicers::app_path(state, id).and_then(|p| crate::slicing::cli_program(&p)).map(|p| (id.to_string(), p)))
        .ok_or("No slicer that can slice on its own is on this computer. Install OrcaSlicer, or set where it is in Device Settings › Slicers.")?;
    // The revision it was sliced from, so a newer one marks it out of date.
    let from_rev = if a.work { vault::work::list(&root, &art).into_iter().find(|w| w.file == a.path).and_then(|w| w.rev) } else { art.revisions.iter().find(|r| r.file == a.path).map(|r| r.id.clone()) };
    let source = if a.work { format!("{}/{}", vault::work::WORK, a.path) } else { a.path.clone() };
    crate::slicing::start(program, &slicer, &input, &art.id, &source, a.plate, a.strict, a.mix_temp, from_rev)
}

/// Where a slice is; keeps the finished file in its model (replacing an
/// older slice of the same name, which goes to the trash).
fn slice_status(state: &AppState, job: &str) -> CmdResult<crate::slicing::SliceStatus> {
    let artifact = crate::slicing::current().filter(|s| s.job == job).map(|s| s.artifact);
    crate::slicing::status(job, |out, name, from_rev| {
        let id = artifact.ok_or("The model isn't known.")?;
        let (_, root) = store_root(state)?;
        let (mut art, rec) = find(state, &id)?;
        let rel = format!("{}/{name}", vault::sliced::SLICED);
        if art.files.iter().any(|f| f.path == rel) {
            art = vault::files::delete(&root, &art, &device(state), &rel)?;
        }
        let made = vault::SlicedFor { from_rev, ..Default::default() };
        let next = vault::sliced::keep(&root, &art, &device(state), out, name, made)?;
        let file = next.files.iter().filter(|f| f.role == "sliced").map(|f| f.path.clone()).find(|p| p == &rel).unwrap_or(rel);
        keep(state, &next, Some(&rec))?;
        Ok(file)
    })
}

#[derive(Deserialize)]
struct SheetArgs {
    id: String,
    path: String,
    #[serde(default)]
    work: bool,
}

/// A project's sheet: its settings, plates, objects and plate pictures.
fn project_sheet(state: &AppState, a: SheetArgs) -> CmdResult<Value> {
    let (_, root) = store_root(state)?;
    let (art, _) = find(state, &a.id)?;
    if !a.path.to_ascii_lowercase().ends_with(".3mf") {
        return Err("That isn't a .3mf project.".into());
    }
    let p = if a.work { vault::work::path(&root, &art, &a.path)? } else { vault::file_path(&art, &root, &device(state), &a.path)? };
    let bytes = std::fs::read(&p).map_err(|e| format!("Couldn't read {}: {e}", a.path))?;
    let sheet = vault::sheet::read(&bytes)?;
    let mut v = serde_json::to_value(&sheet).map_err(err)?;
    if let Some(plates) = v.get_mut("plates").and_then(Value::as_array_mut) {
        for (pv, plate) in plates.iter_mut().zip(&sheet.plates) {
            if let Some(png) = &plate.picture {
                pv["picture"] = Value::String(data_url(png, "plate.png"));
            }
        }
    }
    Ok(v)
}

pub(crate) fn dispatch(state: &AppState, cmd: &str, args: Value) -> CmdResult<Value> {
    let parse = |e: serde_json::Error| format!("Bad request: {e}");
    let to = |v: Result<Value, serde_json::Error>| v.map_err(err);
    match cmd {
        "vault_store" => to(serde_json::to_value(store_info(state)?)),
        "vault_store_set" => {
            let a: StoreSet = serde_json::from_value(args).map_err(parse)?;
            to(serde_json::to_value(store_set(state, a)?))
        }
        "vault_store_set_path" => {
            let a: StoreSetPath = serde_json::from_value(args).map_err(parse)?;
            to(serde_json::to_value(store_set_path(state, a)?))
        }
        "vault_store_check" => {
            let a: PathArgs = serde_json::from_value(args).map_err(parse)?;
            to(serde_json::to_value(store_check(state, &a.path)?))
        }
        c if c.starts_with("vault_watcher") => crate::watchers::dispatch(state, c, args),
        "vault_review_count" => Ok(json!(artifacts(state)?.iter().filter(|r| r.record.get("tags").and_then(Value::as_array).map(|t| t.iter().any(|x| x.as_str() == Some(vault::watch::REVIEW_TAG))).unwrap_or(false)).count())),
        "vault_project_view" => {
            let a: ProjectArgs = serde_json::from_value(args).map_err(parse)?;
            to(serde_json::to_value(vault::project::project_view(&project_path(state, &a.id, &a.path, a.work)?)?))
        }
        "vault_project_mesh" => project_mesh_now(state, serde_json::from_value(args).map_err(parse)?),
        "vault_inspect" => inspect_now(&serde_json::from_value::<PathArgs>(args).map_err(parse)?.path),
        "vault_add" => to(serde_json::to_value(add_now(state, serde_json::from_value(args).map_err(parse)?)?)),
        "vault_new" => {
            let caller = args.get("_device").cloned();
            to(serde_json::to_value(new_now(state, serde_json::from_value(args).map_err(parse)?, caller.as_ref())?))
        }
        "vault_revision" => to(serde_json::to_value(revision_now(state, serde_json::from_value(args).map_err(parse)?)?)),
        "vault_update" => to(serde_json::to_value(update_now(state, serde_json::from_value(args).map_err(parse)?)?)),
        "vault_image" => to(serde_json::to_value(image_now(state, serde_json::from_value(args).map_err(parse)?)?)),
        "vault_open" => open_now(state, serde_json::from_value(args).map_err(parse)?).map(|_| Value::Null),
        "vault_refresh" => to(serde_json::to_value(refresh_now(state, &serde_json::from_value::<IdArgs>(args).map_err(parse)?.id)?)),
        "vault_locate" => to(serde_json::to_value(locate_now(state, serde_json::from_value(args).map_err(parse)?)?)),
        "vault_file_locate" => file_locate_now(state, serde_json::from_value(args).map_err(parse)?),
        "vault_copy_in" => to(serde_json::to_value(copy_in_now(state, serde_json::from_value(args).map_err(parse)?)?)),
        "vault_remove" => remove_now(state, &serde_json::from_value::<IdArgs>(args).map_err(parse)?.id).map(|_| Value::Null),
        "vault_model_trash" => {
            let a: ModelTrashArgs = serde_json::from_value(args).map_err(parse)?;
            to(serde_json::to_value(model_trash_now(state, &a.id, a.device.as_ref())?))
        }
        "vault_found" => to(serde_json::to_value(found_now(state)?)),
        "vault_restore" => to(serde_json::to_value(restore_now(state, serde_json::from_value::<RestoreArgs>(args).map_err(parse)?.folders)?)),
        "vault_work" => to(serde_json::to_value(work_now(state, &serde_json::from_value::<IdArgs>(args).map_err(parse)?.id)?)),
        "vault_work_keep" => to(serde_json::to_value(work_keep(state, serde_json::from_value(args).map_err(parse)?)?)),
        "vault_work_overwrite" => to(serde_json::to_value(work_overwrite(state, serde_json::from_value(args).map_err(parse)?)?)),
        "vault_add_files" => to(serde_json::to_value(add_files_now(state, serde_json::from_value(args).map_err(parse)?)?)),
        "vault_sliced_match" => sliced_match(state, serde_json::from_value(args).map_err(parse)?),
        "vault_sliced_keep" => to(serde_json::to_value(sliced_keep(state, serde_json::from_value(args).map_err(parse)?)?)),
        "vault_sliced_where" => sliced_where(state, &serde_json::from_value(args).map_err(parse)?),
        "vault_sliced_info" => sliced_info(state, serde_json::from_value(args).map_err(parse)?),
        "vault_sliced_queue" => sliced_queue(state, serde_json::from_value(args).map_err(parse)?).map(Value::String),
        "vault_file_edit" => to(serde_json::to_value(file_edit(state, serde_json::from_value(args).map_err(parse)?)?)),
        "vault_file_delete" => to(serde_json::to_value(file_delete(state, serde_json::from_value(args).map_err(parse)?)?)),
        "vault_trash" => to(serde_json::to_value(trash_now(state, &serde_json::from_value::<IdArgs>(args).map_err(parse)?.id)?)),
        "vault_trash_restore" => to(serde_json::to_value(trash_restore(state, serde_json::from_value(args).map_err(parse)?)?)),
        "vault_work_discard" => work_discard(state, serde_json::from_value(args).map_err(parse)?).map(|_| Value::Null),
        "vault_drafts" => draft_list(state, serde_json::from_value(args).map_err(parse)?),
        "vault_draft_save" => draft_save(state, serde_json::from_value(args).map_err(parse)?).map(|_| Value::Null),
        "vault_draft_drop" => draft_drop(state, serde_json::from_value(args).map_err(parse)?).map(|_| Value::Null),
        "vault_draft_keep" => to(serde_json::to_value(draft_keep(state, serde_json::from_value(args).map_err(parse)?)?)),
        "vault_draft_discard" => draft_discard(state, serde_json::from_value(args).map_err(parse)?).map(|_| Value::Null),
        "vault_work_open" => work_open(state, serde_json::from_value(args).map_err(parse)?).map(|_| Value::Null),
        "vault_path" => path_now(state, serde_json::from_value(args).map_err(parse)?).map(Value::String),
        "vault_mesh" => mesh_now(state, serde_json::from_value(args).map_err(parse)?),
        "vault_part_thumb" => to(serde_json::to_value(part_thumb_now(state, serde_json::from_value(args).map_err(parse)?)?)),
        "vault_make_project" => make_project_now(state, serde_json::from_value(args).map_err(parse)?),
        "vault_parts_project" => parts_project_now(state, serde_json::from_value(args).map_err(parse)?),
        "vault_step_rebuild" => step_rebuild_now(state, serde_json::from_value(args).map_err(parse)?),
        "vault_recent_projects" => Ok(Value::Array(recent_projects(state))),
        "vault_project_sheet" => project_sheet(state, serde_json::from_value(args).map_err(parse)?),
        "vault_slice_slicers" => Ok(Value::Array(slice_slicers(state))),
        "vault_slice_start" => slice_start(state, serde_json::from_value(args).map_err(parse)?).map(Value::String),
        "vault_slice_status" => to(serde_json::to_value(slice_status(state, &serde_json::from_value::<JobArgs>(args).map_err(parse)?.job)?)),
        "vault_slice_cancel" => to(serde_json::to_value(crate::slicing::cancel(&serde_json::from_value::<JobArgs>(args).map_err(parse)?.job)?)),
        "vault_slice_current" => to(serde_json::to_value(crate::slicing::current())),
        _ => Err(format!("Unknown command: {cmd}")),
    }
}

/// One Tauri command for the whole Vault: `cmd` names it, as on the Hub.
#[tauri::command]
pub async fn vault(app: tauri::AppHandle, cmd: String, args: Option<Value>) -> CmdResult<Value> {
    use tauri::Manager;
    if !cmd.starts_with("vault_") {
        return Err(format!("Unknown command: {cmd}"));
    }
    tauri::async_runtime::spawn_blocking(move || dispatch(&app.state::<Arc<AppState>>(), &cmd, args.unwrap_or(Value::Null))).await.map_err(err)?
}

#[cfg(test)]
mod tests {
    use super::*;
    use spoolbook_core::library::Library;
    use spoolbook_core::store::FolderStore;

    #[cfg(unix)]
    #[test]
    fn a_link_does_not_lead_out_of_the_store() {
        let dir = tempfile::tempdir().unwrap();
        let (root, out) = (dir.path().join("store"), dir.path().join("out"));
        std::fs::create_dir_all(root.join("model")).unwrap();
        std::fs::create_dir_all(&out).unwrap();
        std::fs::write(out.join("a.3mf"), b"x").unwrap();
        std::fs::write(root.join("model/b.3mf"), b"x").unwrap();
        std::os::unix::fs::symlink(&out, root.join("away")).unwrap();
        std::os::unix::fs::symlink(out.join("new.3mf"), root.join("model/gone.3mf")).unwrap();
        for ok in ["model/b.3mf", "model/new.3mf", "model/work/new.3mf"] {
            assert!(super::really_in(&root, &root.join(ok)), "{ok}");
        }
        for bad in ["away/a.3mf", "away/new.3mf", "model/gone.3mf"] {
            assert!(!super::really_in(&root, &root.join(bad)), "{bad}");
        }
        // The store itself may be behind a link.
        std::os::unix::fs::symlink(&root, dir.path().join("link")).unwrap();
        let link = dir.path().join("link");
        assert!(super::really_in(&link, &link.join("model/b.3mf")));
    }

    fn test_state() -> (tempfile::TempDir, AppState, PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let lib_dir = dir.path().join("library");
        std::fs::create_dir_all(&lib_dir).unwrap();
        let lib = Library::open_or_create(Box::new(FolderStore::new(&lib_dir)), "Test").unwrap();
        let state = AppState::for_test(lib, dir.path().to_path_buf());
        state.settings.lock().unwrap().library_path = Some(lib_dir.display().to_string());
        (dir, state, lib_dir)
    }

    #[test]
    fn hub_rename_rejected_and_owner_rename_updates_print_log() {
        let (_dir, state, lib_dir) = test_state();
        let store_root = lib_dir.join("models");
        let folder = "personal/other/widget";
        let model_dir = store_root.join(folder);
        std::fs::create_dir_all(&model_dir).unwrap();
        std::fs::write(model_dir.join("widget.3mf"), b"3mf-bytes").unwrap();
        let (size, sha) = vault::sha_file(&model_dir.join("widget.3mf")).unwrap();

        let art = Artifact {
            id: "art1".into(),
            title: "Widget".into(),
            ownership: "personal".into(),
            category: "other".into(),
            store: "s1".into(),
            folder: folder.into(),
            files: vec![vault::FileEntry {
                path: "widget.3mf".into(),
                size,
                sha256: sha.clone(),
                role: "base".into(),
                ..Default::default()
            }],
            revisions: vec![vault::Revision {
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
        };
        keep(&state, &art, None).unwrap();

        // Seed a print log record referencing the old 3MF filename
        save(
            &state,
            RecordKind::Print,
            json!({
                "id": "p1",
                "companion": "printer1",
                "file": "widget.3mf",
                "status": "completed",
                "start": "2026-12-22T10:00:00Z",
                "end": "2026-12-22T11:00:00Z"
            }),
            None,
        )
        .unwrap();

        // Hub call (_device present) MUST be rejected when rename is requested
        let hub_err = dispatch(
            &state,
            "vault_file_edit",
            json!({
                "id": "art1",
                "path": "widget.3mf",
                "rename": "widget-new",
                "_device": { "id": "phone-1", "name": "iPhone", "kind": "phone" }
            }),
        )
        .unwrap_err();
        assert!(hub_err.contains("Only the computer that keeps the library can rename files"), "err: {hub_err}");
        assert!(model_dir.join("widget.3mf").is_file());

        // Desktop owner call (no _device) succeeds and updates the print log entry
        dispatch(
            &state,
            "vault_file_edit",
            json!({
                "id": "art1",
                "path": "widget.3mf",
                "rename": "widget-new"
            }),
        )
        .unwrap();
        assert!(model_dir.join("widget-new.3mf").is_file());
        let prints = {
            let lib = state.library.read().unwrap();
            lib.as_ref().unwrap().list_records(RecordKind::Print).unwrap().0
        };
        assert_eq!(prints[0].record.get("file").and_then(Value::as_str), Some("widget-new.3mf"));
    }

    #[test]
    fn file_edit_rename_leaves_ambiguous_bare_name_print_unchanged() {
        let (_dir, state, lib_dir) = test_state();
        let store_root = lib_dir.join("models");

        for (art_id, folder) in [("art1", "personal/other/model-one"), ("art2", "personal/other/model-two")] {
            let model_dir = store_root.join(folder);
            std::fs::create_dir_all(&model_dir).unwrap();
            std::fs::write(model_dir.join("plate.3mf"), b"fake-3mf").unwrap();
            let (size, sha) = vault::sha_file(&model_dir.join("plate.3mf")).unwrap();
            let art = Artifact {
                id: art_id.into(),
                title: art_id.into(),
                ownership: "personal".into(),
                category: "other".into(),
                store: "s1".into(),
                folder: folder.into(),
                files: vec![vault::FileEntry {
                    path: "plate.3mf".into(),
                    size,
                    sha256: sha.clone(),
                    role: "base".into(),
                    ..Default::default()
                }],
                revisions: vec![vault::Revision {
                    id: format!("rev-{art_id}"),
                    branch: "main".into(),
                    parents: vec![],
                    file: "plate.3mf".into(),
                    sha256: sha,
                    created_at: "2026-12-22T00:00:00Z".into(),
                    ..Default::default()
                }],
                created_at: "2026-12-22T00:00:00Z".into(),
                ..Default::default()
            };
            keep(&state, &art, None).unwrap();
        }

        // Seed a print log record with a bare filename shared by both models.
        save(
            &state,
            RecordKind::Print,
            json!({
                "id": "p-shared",
                "companion": "printer1",
                "file": "plate.3mf",
                "status": "completed",
                "start": "2026-12-22T10:00:00Z",
                "end": "2026-12-22T11:00:00Z"
            }),
            None,
        )
        .unwrap();

        // Rename art1's plate.3mf -> plate-v2.3mf; art2 still has plate.3mf so the bare-name print stays unchanged.
        dispatch(
            &state,
            "vault_file_edit",
            json!({
                "id": "art1",
                "path": "plate.3mf",
                "rename": "plate-v2"
            }),
        )
        .unwrap();
        assert!(store_root.join("personal/other/model-one/plate-v2.3mf").is_file());
        let prints = {
            let lib = state.library.read().unwrap();
            lib.as_ref().unwrap().list_records(RecordKind::Print).unwrap().0
        };
        assert_eq!(prints[0].record.get("file").and_then(Value::as_str), Some("plate.3mf"));

        // Now rename art2's plate.3mf -> art2-plate.3mf; art1's renamed_from still claims "plate.3mf",
        // so the ambiguous bare-name print still stays unchanged.
        dispatch(
            &state,
            "vault_file_edit",
            json!({
                "id": "art2",
                "path": "plate.3mf",
                "rename": "art2-plate"
            }),
        )
        .unwrap();
        let prints = {
            let lib = state.library.read().unwrap();
            lib.as_ref().unwrap().list_records(RecordKind::Print).unwrap().0
        };
        assert_eq!(prints[0].record.get("file").and_then(Value::as_str), Some("plate.3mf"));
    }

    fn seed_elsewhere_store(state: &AppState, store_id: &str, categories: Option<Vec<naming::Category>>) {
        let mut v = json!({
            "id": SETTING_ID,
            "store_id": store_id,
            "location": "elsewhere",
        });
        if let Some(cats) = categories {
            v["categories"] = serde_json::to_value(cats).unwrap();
        }
        save(state, RecordKind::Setting, v, None).unwrap();
    }

    fn seed_artifact(state: &AppState, id: &str, folder: &str) {
        let art = Artifact {
            id: id.into(),
            title: id.into(),
            ownership: "personal".into(),
            category: "other".into(),
            store: "st-shared".into(),
            folder: folder.into(),
            created_at: "2026-12-26T00:00:00Z".into(),
            ..Default::default()
        };
        keep(state, &art, None).unwrap();
    }

    #[test]
    fn store_info_reports_not_set_here_and_not_reachable_reasons() {
        let (dir, state, _lib_dir) = test_state();
        seed_elsewhere_store(&state, "st-shared", None);

        // Elsewhere store with no local mapping -> not_set_here.
        let info = store_info(&state).unwrap();
        assert!(!info.ready);
        assert_eq!(info.reason.as_deref(), Some("not_set_here"));
        assert!(info.path.is_empty());
        assert!(info.problem.is_some());

        // Elsewhere store mapped to a missing folder -> not_reachable (POSIX, Windows drive, UNC).
        for missing in [
            "/Volumes/DisconnectedDrive/Models",
            r"Z:\Models",
            r"\\server\share",
        ] {
            state.settings.lock().unwrap().model_stores.insert("st-shared".into(), missing.into());
            let info = store_info(&state).unwrap();
            assert!(!info.ready, "expected not_reachable for {missing}");
            assert_eq!(info.reason.as_deref(), Some("not_reachable"), "for {missing}");
            assert_eq!(info.path, missing);
            assert!(info.problem.as_deref().unwrap_or_default().contains(missing));
        }

        // Elsewhere store mapped to an existing folder -> ready, reason None.
        let existing = dir.path().join("models-disk");
        std::fs::create_dir_all(&existing).unwrap();
        state.settings.lock().unwrap().model_stores.insert("st-shared".into(), existing.display().to_string());
        let info = store_info(&state).unwrap();
        assert!(info.ready);
        assert_eq!(info.reason, None);
        assert_eq!(info.problem, None);
        assert_eq!(info.path, existing.display().to_string());
    }

    #[test]
    fn store_check_handles_empty_match_no_match_and_stops_at_first_match() {
        let (dir, state, _lib_dir) = test_state();
        seed_elsewhere_store(&state, "st-shared", None);
        let candidate = dir.path().join("candidate");
        std::fs::create_dir_all(&candidate).unwrap();

        // Empty library -> total 0, matched true.
        let empty = store_check(&state, candidate.to_str().unwrap()).unwrap();
        assert_eq!(empty, StoreCheck { total: 0, matched: true });

        // Only a linked model: it isn't in the store, so there's nothing to miss.
        seed_artifact(&state, "l1", "linked/elsewhere");
        let (mut linked, rec) = find(&state, "l1").unwrap();
        linked.link = Some(Default::default());
        keep(&state, &linked, Some(&rec)).unwrap();
        assert_eq!(store_check(&state, candidate.to_str().unwrap()).unwrap(), StoreCheck { total: 0, matched: true });

        // Add two models; neither folder exists yet -> matched false.
        seed_artifact(&state, "m1", "personal/tools/cal-cube");
        seed_artifact(&state, "m2", "personal/other/cable-clip");
        let miss = store_check(&state, candidate.to_str().unwrap()).unwrap();
        assert_eq!(miss, StoreCheck { total: 2, matched: false });

        // Create only one expected folder (empty dir, no files) -> matched true, nothing created/changed.
        let target = candidate.join("personal/other/cable-clip");
        std::fs::create_dir_all(&target).unwrap();
        let hit = store_check(&state, candidate.to_str().unwrap()).unwrap();
        assert_eq!(hit, StoreCheck { total: 2, matched: true });
        assert_eq!(std::fs::read_dir(&target).unwrap().count(), 0);

        // Pure helper stops at the first match and never probes later folders.
        let folders = vec![
            "personal/a/one".to_string(),
            "personal/b/two".to_string(),
            "personal/c/three".to_string(),
        ];
        let mut checked = Vec::new();
        let res = check_folders_with(&folders, |f| {
            checked.push(f.to_string());
            f == "personal/b/two"
        });
        assert_eq!(res, StoreCheck { total: 3, matched: true });
        assert_eq!(checked, vec!["personal/a/one", "personal/b/two"]);
    }

    #[test]
    fn join_model_folder_handles_posix_windows_drive_and_unc_paths() {
        let mac = join_model_folder("/Volumes/NAS/Models", "personal/tools/cal-cube");
        assert_eq!(mac, PathBuf::from("/Volumes/NAS/Models").join("personal").join("tools").join("cal-cube"));

        let win = join_model_folder(r"Z:\Models", "personal/tools/cal-cube");
        assert_eq!(win, PathBuf::from(r"Z:\Models").join("personal").join("tools").join("cal-cube"));

        let unc = join_model_folder(r"\\server\share", "personal/tools/cal-cube");
        assert_eq!(unc, PathBuf::from(r"\\server\share").join("personal").join("tools").join("cal-cube"));
    }

    #[test]
    fn store_set_path_never_writes_shared_library_settings() {
        let (dir, state, lib_dir) = test_state();
        let custom_cats = vec![
            naming::Category { name: "Workshop".into(), folder: "workshop".into(), subs: vec![] },
            naming::Category { name: "Other".into(), folder: "other".into(), subs: vec![] },
        ];
        seed_elsewhere_store(&state, "st-shared", Some(custom_cats));

        let models_json_path = lib_dir.join("settings").join("models.json");
        let before_bytes = std::fs::read(&models_json_path).unwrap();

        let local_models = dir.path().join("my-models");
        std::fs::create_dir_all(&local_models).unwrap();

        let info = store_set_path(&state, StoreSetPath { path: local_models.display().to_string() }).unwrap();
        assert!(info.ready);
        assert_eq!(info.reason, None);
        assert_eq!(info.id, "st-shared");
        assert_eq!(info.location, "elsewhere");
        assert_eq!(info.path, local_models.display().to_string());

        // Shared settings/models.json must be byte-for-byte identical (never rewritten).
        let after_bytes = std::fs::read(&models_json_path).unwrap();
        assert_eq!(before_bytes, after_bytes);

        // Local settings.json has the per-computer path.
        let saved_path = state.settings.lock().unwrap().model_stores.get("st-shared").cloned();
        assert_eq!(saved_path, Some(local_models.display().to_string()));
    }

    #[test]
    fn parts_project_send_writes_hex_file_without_work_entry_and_gates_path_now() {
        let (_dir, state, _lib_dir) = test_state();
        let (_, root) = store_root(&state).unwrap();
        let mut art = Artifact {
            id: "art-send".into(),
            title: "Widget".into(),
            ownership: "personal".into(),
            category: "other".into(),
            store: "s1".into(),
            folder: "widget".into(),
            created_at: "2026-12-30T00:00:00Z".into(),
            ..Default::default()
        };
        let art_dir = root.join(&art.folder);
        std::fs::create_dir_all(&art_dir).unwrap();
        let stl = "solid t\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 10 0 0\nvertex 0 10 0\nendloop\nendfacet\nendsolid t\n";
        std::fs::write(art_dir.join("body.stl"), stl).unwrap();
        art.parts.push(vault::Part {
            path: "body.stl".into(),
            name: "body".into(),
            qty: 1,
            ..Default::default()
        });
        keep(&state, &art, None).unwrap();

        // send + from is refused
        let err = parts_project_now(&state, PartsArgs {
            id: "art-send".into(),
            parts: vec![],
            from: Some("base.3mf".into()),
            center: None,
            bed: None,
            round: false,
            code: Some("BL-P1S".into()),
            printer: Some("P1S".into()),
            printer_id: Some("p1".into()),
            slots: vec![],
            extruders: std::collections::HashMap::new(),
            send: true,
        }).unwrap_err();
        assert_eq!(err, "Only loose parts can be sent as a new project.");

        // send + loose parts writes parts/<32-hex>.3mf without creating a Hub work entry
        let reply = parts_project_now(&state, PartsArgs {
            id: "art-send".into(),
            parts: vec!["body.stl".into()],
            center: Some([128.0, 128.0]),
            bed: Some(vault::arrange::Bed { x: 256.0, y: 256.0, z: 256.0 }),
            round: false,
            from: None,
            code: Some("BL-P1S".into()),
            printer: Some("P1S".into()),
            printer_id: Some("p1".into()),
            slots: vec![PartSlot { color: "#FFFFFF".into(), material: "PLA".into(), name: "White PLA".into() }],
            extruders: std::collections::HashMap::from([("body.stl".into(), 1)]),
            send: true,
        }).unwrap();
        let rel = reply["file"].as_str().expect("file key");
        assert!(vault::work::is_sent_parts_rel(rel), "unexpected rel {rel}");
        assert_eq!(reply["rebuilt"], json!([]));
        assert_eq!(reply["plates"], json!(1));
        assert_eq!(reply["notes"], json!([]));
        assert!(reply.get("source").is_none());
        assert!(reply.get("output").is_none());
        assert!(vault::work::list(&root, &art).is_empty());

        // path_now allows parts/<32-hex>.3mf only when work && parts_send
        let resolved = path_now(&state, MeshArgs { id: "art-send".into(), path: rel.into(), work: true, parts_send: true }).unwrap();
        assert!(std::path::Path::new(&resolved).is_file());
        assert!(path_now(&state, MeshArgs { id: "art-send".into(), path: rel.into(), work: true, parts_send: false }).is_err());

        // fixed-name parts/widget.3mf is rejected even with parts_send: true
        let fixed = vault::work::dir(&root, &art).join("parts").join("widget.3mf");
        std::fs::write(&fixed, b"fixed").unwrap();
        assert!(path_now(&state, MeshArgs { id: "art-send".into(), path: "parts/widget.3mf".into(), work: true, parts_send: true }).is_err());
    }

    #[test]
    fn model_trash_rolls_back_folder_when_record_changes_concurrently() {
        let (_dir, state, lib_dir) = test_state();
        let store_root = lib_dir.join("models");
        let folder = "personal/other/widget";
        let model_dir = store_root.join(folder);
        std::fs::create_dir_all(&model_dir).unwrap();
        std::fs::write(model_dir.join("widget.stl"), b"solid w\nendsolid w\n").unwrap();

        let art = Artifact {
            id: "art-race".into(),
            title: "Widget Race".into(),
            ownership: "personal".into(),
            category: "other".into(),
            store: "s1".into(),
            folder: folder.into(),
            files: vec![vault::FileEntry {
                path: "widget.stl".into(),
                size: 18,
                sha256: "abc".into(),
                role: "model".into(),
                ..Default::default()
            }],
            created_at: "2026-12-31T00:00:00Z".into(),
            ..Default::default()
        };
        let rec = keep(&state, &art, None).unwrap();

        // A model in a folder inside this one would go along: refused, nothing moves.
        let inner = Artifact { id: "art-inner".into(), title: "Inner".into(), folder: format!("{folder}/inner"), ..art.clone() };
        let inner_rec = keep(&state, &inner, None).unwrap();
        assert!(model_trash_now(&state, "art-race", None).unwrap_err().contains("Inner"));
        assert!(model_dir.join("widget.stl").is_file());
        state.library.read().unwrap().as_ref().unwrap().delete_record(&inner_rec.path, inner_rec.version).unwrap();

        // Simulate another device editing the record between folder rename and delete_record.
        let err = model_trash_with_hook(&state, "art-race", None, || {
            let mut edited = art.clone();
            edited.title = "Widget Edited Concurrently".into();
            keep(&state, &edited, Some(&rec)).unwrap();
        })
        .unwrap_err();

        assert!(err.contains("changed in the meantime"), "err: {err}");
        assert!(model_dir.join("widget.stl").is_file(), "folder must be restored on rollback");
        assert!(vault::model_trash::list(&store_root).is_empty(), "trash must be empty after rollback");
        let (still_there, _) = find(&state, "art-race").unwrap();
        assert_eq!(still_there.title, "Widget Edited Concurrently");

        // The window gets the names it reads.
        let got = dispatch(&state, "vault_model_trash", serde_json::json!({ "id": "art-race" })).unwrap();
        let types = include_str!("../../src/types.ts");
        let block = types.split("export interface ModelTrashManifest {").nth(1).unwrap().split('}').next().unwrap();
        for line in block.lines().filter(|l| l.contains(':')) {
            let name = line.split(':').next().unwrap().trim();
            assert!(!got[name].is_null(), "{name} is missing: {got}");
        }
        assert_eq!(got["artifact"]["title"], "Widget Edited Concurrently");
        assert_eq!(got["deleted_by"], "this computer");
    }

    #[test]
    fn remote_device_cannot_create_or_locate_links_and_local_owner_can() {
        let (dir, state, _lib_dir) = test_state();
        let phone = json!({ "id": "p1", "name": "iPhone", "kind": null });
        let joined = json!({ "id": "c1", "name": "Laptop", "kind": "computer" });

        let orig_dir = dir.path().join("external");
        std::fs::create_dir_all(&orig_dir).unwrap();
        let stl_a = orig_dir.join("lid.stl");
        let stl_b = orig_dir.join("base.stl");
        let stl_moved = orig_dir.join("lid-moved.stl");
        let stl_changed = orig_dir.join("lid-changed.stl");
        std::fs::write(&stl_a, b"solid lid\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 1 0 0\nvertex 0 1 0\nendloop\nendfacet\nendsolid lid\n").unwrap();
        std::fs::write(&stl_b, b"solid base\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 2 0 0\nvertex 0 2 0\nendloop\nendfacet\nendsolid base\n").unwrap();
        std::fs::write(&stl_changed, b"solid lid2\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 3 0 0\nvertex 0 3 0\nendloop\nendfacet\nendsolid lid2\n").unwrap();

        // Local owner creates a linked model via vault_add (link: true)
        let added = dispatch(
            &state,
            "vault_add",
            json!({
                "path": stl_a.display().to_string(),
                "plan": { "title": "Box", "link": true }
            }),
        )
        .unwrap();
        let art_id = added["record"]["id"].as_str().unwrap().to_string();

        // Remote devices cannot link via vault_add, vault_new, vault_add_files, vault_locate, vault_file_locate, or vault_copy_in.
        for dev in [&phone, &joined] {
            let err = dispatch(
                &state,
                "vault_add",
                json!({
                    "path": stl_a.display().to_string(),
                    "plan": { "title": "Remote", "link": true },
                    "_device": dev
                }),
            )
            .unwrap_err();
            assert!(err.contains("Hub's computer"), "{err}");

            let err = dispatch(
                &state,
                "vault_new",
                json!({
                    "title": "RemoteNew",
                    "link": true,
                    "_device": dev
                }),
            )
            .unwrap_err();
            assert!(err.contains("Hub's computer"), "{err}");

            let err = dispatch(
                &state,
                "vault_add_files",
                json!({
                    "id": art_id,
                    "paths": [stl_b.display().to_string()],
                    "kind": "part",
                    "link": true,
                    "_device": dev
                }),
            )
            .unwrap_err();
            assert!(err.contains("Hub's computer"), "{err}");

            let err = dispatch(
                &state,
                "vault_locate",
                json!({
                    "id": art_id,
                    "path": orig_dir.display().to_string(),
                    "_device": dev
                }),
            )
            .unwrap_err();
            assert!(err.contains("Hub's computer"), "{err}");

            let err = dispatch(
                &state,
                "vault_file_locate",
                json!({
                    "id": art_id,
                    "path": "source/lid.stl",
                    "target": stl_a.display().to_string(),
                    "_device": dev
                }),
            )
            .unwrap_err();
            assert!(err.contains("Hub's computer"), "{err}");

            let err = dispatch(
                &state,
                "vault_copy_in",
                json!({
                    "id": art_id,
                    "path": "source/lid.stl",
                    "_device": dev
                }),
            )
            .unwrap_err();
            assert!(err.contains("Hub's computer"), "{err}");
        }

        // Local owner adds a second linked part via vault_add_files
        dispatch(
            &state,
            "vault_add_files",
            json!({
                "id": art_id,
                "paths": [stl_b.display().to_string()],
                "kind": "part",
                "link": true
            }),
        )
        .unwrap();

        // Move stl_a -> stl_moved; locate with changed file first -> hash_mismatch, then accept_changed -> ok
        std::fs::rename(&stl_a, &stl_moved).unwrap();
        let mismatch = dispatch(
            &state,
            "vault_file_locate",
            json!({
                "id": art_id,
                "path": "source/lid.stl",
                "target": stl_changed.display().to_string(),
                "accept_changed": false
            }),
        )
        .unwrap();
        assert_eq!(mismatch["status"], "hash_mismatch");

        let ok = dispatch(
            &state,
            "vault_file_locate",
            json!({
                "id": art_id,
                "path": "source/lid.stl",
                "target": stl_changed.display().to_string(),
                "accept_changed": true
            }),
        )
        .unwrap();
        assert_eq!(ok["status"], "ok");

        // Local owner copies all linked files into the store via vault_copy_in
        let copied = dispatch(
            &state,
            "vault_copy_in",
            json!({
                "id": art_id,
                "all": true
            }),
        )
        .unwrap();
        let files = copied["record"]["files"].as_array().unwrap();
        assert!(files.iter().all(|f| f.get("linked").is_none() || f["linked"].is_null()));
        assert!(stl_changed.is_file() && stl_b.is_file(), "originals untouched");
    }
}
