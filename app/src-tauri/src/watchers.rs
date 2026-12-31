//! Vault watchers in the app (spec §6f Watchers): which computer runs each
//! one, looking at its folder in the background, and the commands the
//! Watchers sheet uses. The file work is in `spoolbook_vault::watch`.
//!
//! A watcher runs only on the computer named in `runs_on` (the Hub's by
//! default when one is running), so two computers never race for a file.
//! A file is taken once two looks, `poll_secs` apart, see the same size and
//! time and it hasn't changed for `settle_secs`: Finder and Explorer keep a
//! copied file's old time, so the time alone doesn't say a copy has finished.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use spoolbook_core::library::{now_rfc3339, RecordKind, StoredRecord};
use spoolbook_vault::watch::{self, Candidate, Taken, Watcher};

use crate::host::Host;
use crate::{err, AppState, CmdResult};

/// What this computer knows about the watchers it runs (not saved).
#[derive(Default)]
struct Live {
    /// The last look at each watcher's folder: path → (size, time).
    looks: watch::Looks,
    status: HashMap<String, Status>,
    due: HashMap<String, Instant>,
    /// The records, read again every so often or after a change here.
    list: Option<(Instant, Vec<Watcher>)>,
}

#[derive(Debug, Clone, Default, Serialize)]
struct Status {
    /// `watching`, `error`.
    state: String,
    last_look: Option<String>,
    /// Files seen but still changing.
    waiting: usize,
    message: Option<String>,
}

fn live() -> &'static Mutex<Live> {
    static L: OnceLock<Mutex<Live>> = OnceLock::new();
    L.get_or_init(Default::default)
}

/// One run at a time: the background look and Run now never overlap.
fn running() -> &'static Mutex<()> {
    static R: OnceLock<Mutex<()>> = OnceLock::new();
    R.get_or_init(Default::default)
}

fn now_secs() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

fn records(state: &AppState) -> CmdResult<Vec<StoredRecord>> {
    let lib = state.library.read().unwrap();
    let lib = lib.as_ref().ok_or("Pick a library folder first.")?;
    Ok(lib.list_records(RecordKind::Watcher).map_err(err)?.0)
}

fn parse(r: &StoredRecord) -> CmdResult<Watcher> {
    serde_json::from_value(r.record.clone()).map_err(|e| format!("{}: {e}", r.path))
}

fn load(state: &AppState, id: &str) -> CmdResult<(Watcher, StoredRecord)> {
    let rec = records(state)?.into_iter().find(|r| r.record.get("id").and_then(Value::as_str) == Some(id)).ok_or("That watcher isn't there any more.")?;
    Ok((parse(&rec)?, rec))
}

fn put(state: &AppState, w: &Watcher, old: Option<&StoredRecord>) -> CmdResult<StoredRecord> {
    let mut v = serde_json::to_value(w).map_err(err)?;
    if let Some(o) = v.as_object_mut() {
        o.remove("updated_at");
        o.remove("updated_by");
    }
    let r = crate::vault::save(state, RecordKind::Watcher, v, old)?;
    live().lock().unwrap().list = None;
    Ok(r)
}

/// The computer hosting the Hub, when one is running: (device id, name).
fn hub_host(state: &AppState) -> Option<(String, String)> {
    let lib = state.library.read().unwrap();
    let h = crate::hub_record(lib.as_ref()?)?;
    if h.get("running").and_then(Value::as_bool) != Some(true) {
        return None;
    }
    Some((h.get("host_device")?.as_str()?.to_string(), h.get("host_name").and_then(Value::as_str).unwrap_or("the Hub").to_string()))
}

fn folder_here(w: &Watcher, device: &str) -> CmdResult<PathBuf> {
    w.folders.get(device).map(PathBuf::from).ok_or_else(|| "Say where the watched folder is on this computer.".into())
}

// ---- running one -------------------------------------------------------------------

#[derive(Debug, Default, Serialize)]
struct RunResult {
    taken: usize,
    duplicates: usize,
    failed: usize,
    waiting: usize,
    models: Vec<String>,
}

/// Looks at a watcher's folder and takes what has settled. `force` (Run
/// now) takes a second look two seconds later instead of waiting for the
/// next one.
fn run(state: &AppState, id: &str, force: bool) -> CmdResult<RunResult> {
    let _one = running().lock().unwrap_or_else(|p| p.into_inner());
    let device = crate::vault::device(state);
    let (w, _) = load(state, id)?;
    if w.runs_on != device {
        return Err("This watcher runs on another computer. Run it there, or use Take over.".into());
    }
    let dir = folder_here(&w, &device)?;
    if w.skip_existing {
        // Its first look here: what's there now was there before it was made.
        let (mut fresh, rec) = load(state, id)?;
        watch::mark_existing(&dir, &mut fresh)?;
        fresh.skip_existing = false;
        put(state, &fresh, Some(&rec))?;
        return Ok(RunResult::default());
    }
    let mut prev = live().lock().unwrap().looks.get(id).cloned().unwrap_or_default();
    if force {
        for c in watch::candidates(&dir, &w)? {
            prev.insert(c.rel.clone(), c.signature());
        }
        std::thread::sleep(Duration::from_secs(2));
    }
    let list = watch::candidates(&dir, &w)?;
    let now = now_secs();
    let mut looks = HashMap::new();
    let mut ready: Vec<Candidate> = Vec::new();
    let mut res = RunResult::default();
    for c in list {
        if w.has_seen(&c) {
            continue;
        }
        let before = prev.get(&c.rel).copied();
        looks.insert(c.rel.clone(), c.signature());
        // Settled needs an earlier look with the same size and time.
        if before.is_some() && watch::settled(&c, &w, now, before) {
            ready.push(c);
        } else {
            res.waiting += 1;
        }
    }
    live().lock().unwrap().looks.insert(id.to_string(), looks);
    if !ready.is_empty() {
        take_all(state, id, &dir, ready, &device, &mut res)?;
    }
    Ok(res)
}

fn take_all(state: &AppState, id: &str, dir: &Path, ready: Vec<Candidate>, device: &str, res: &mut RunResult) -> CmdResult<()> {
    let (store, root, cats) = crate::vault::ready_store(state)?;
    let arts = crate::vault::artifacts(state)?;
    let mut ids: HashSet<String> = arts.iter().filter_map(|r| r.record.get("id").and_then(Value::as_str).map(str::to_string)).collect();
    let mut known: HashSet<String> = arts.iter().flat_map(|r| r.record.get("files").and_then(Value::as_array).cloned().unwrap_or_default()).filter_map(|f| f.get("sha256").and_then(Value::as_str).map(str::to_string)).collect();
    let (mut w, _) = load(state, id)?;
    let mut problems = Vec::new();
    for c in ready {
        let taken_ids = ids.clone();
        let cx = watch::TakeCtx { root: &root, store: &store, device, cats: &cats, taken: &|x| taken_ids.contains(x), known: &known };
        match watch::take(&mut w, dir, &c, &cx) {
            Taken::Model(mut a, seen) => {
                let has_parts = a.parts.iter().any(|p| { let e = p.path.rsplit('.').next().unwrap_or("").to_ascii_lowercase(); ["stl", "obj", "step", "stp"].contains(&e.as_str()) });
                if w.project != "none" && has_parts && a.revisions.is_empty() {
                    match crate::vault::make_project(state, &a, w.project == "orient") {
                        Ok((next, notes)) => {
                            let incoming = a.incoming.take();
                            *a = next;
                            a.incoming = incoming;
                            if let Some(i) = a.incoming.as_mut() {
                                i.notes.extend(notes);
                            }
                        }
                        Err(e) => {
                            if let Some(i) = a.incoming.as_mut() {
                                i.notes.push(format!("Couldn't make a project from it: {e}"));
                            }
                        }
                    }
                    let _ = spoolbook_vault::write_mirror(&root, &a);
                }
                if let Err(e) = crate::vault::keep(state, &a, None) {
                    // The files are in the store; "Add them back" finds them.
                    problems.push(watch::Problem { path: c.rel.clone(), message: format!("Brought in, but the Library couldn't save it ({e}). Use Find models in the store to add it back."), at: now_rfc3339(), moved_to: None });
                }
                ids.insert(a.id.clone());
                known.extend(a.files.iter().map(|f| f.sha256.clone()));
                res.models.push(a.id.clone());
                res.taken += 1;
                w.taken += 1;
                w.last_taken_at = Some(seen.at.clone());
                w.note(seen);
            }
            Taken::Duplicate(seen) => {
                res.duplicates += 1;
                w.note(seen);
            }
            Taken::Failed(seen, p) => {
                res.failed += 1;
                w.note(seen);
                problems.push(p);
            }
        }
    }
    for p in problems {
        w.problem(p);
    }
    // Settings may have been edited meanwhile: keep them, add what happened.
    let (mut fresh, rec) = load(state, id)?;
    fresh.ledger = w.ledger;
    fresh.problems = w.problems;
    fresh.counter = w.counter;
    fresh.taken = w.taken;
    fresh.last_taken_at = w.last_taken_at;
    put(state, &fresh, Some(&rec))?;
    Ok(())
}

/// Looks at every watcher this computer runs, each as often as it asks.
pub fn start(host: Host) {
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_secs(5));
        let state = host.state();
        if state.library.read().unwrap().is_none() {
            continue;
        }
        let device = crate::vault::device(state);
        let cached = live().lock().unwrap().list.as_ref().filter(|(at, _)| at.elapsed() < Duration::from_secs(60)).map(|(_, l)| l.clone());
        let list = match cached {
            Some(l) => l,
            None => {
                let list: Vec<Watcher> = records(state).unwrap_or_default().iter().filter_map(|r| parse(r).ok()).collect();
                live().lock().unwrap().list = Some((Instant::now(), list.clone()));
                list
            }
        };
        for w in list.iter().filter(|w| w.runs_on == device && !w.paused) {
            let due = live().lock().unwrap().due.get(&w.id).map(|d| d.elapsed() >= Duration::from_secs(w.poll_secs)).unwrap_or(true);
            if !due {
                continue;
            }
            live().lock().unwrap().due.insert(w.id.clone(), Instant::now());
            let st = match run(state, &w.id, false) {
                Ok(r) => Status { state: "watching".into(), last_look: Some(now_rfc3339()), waiting: r.waiting, message: None },
                Err(e) => Status { state: "error".into(), last_look: Some(now_rfc3339()), waiting: 0, message: Some(e) },
            };
            live().lock().unwrap().status.insert(w.id.clone(), st);
        }
    });
}

// ---- commands ------------------------------------------------------------------------

/// A watcher as the sheet shows it: the record without its long ledger.
fn view(w: &Watcher, device: &str) -> Value {
    let mut v = serde_json::to_value(w).unwrap_or(Value::Null);
    let recent: Vec<&watch::Seen> = w.ledger.iter().rev().filter(|s| s.outcome != "was-there").take(20).collect();
    let runs_here = w.runs_on == device;
    let status = live().lock().unwrap().status.get(&w.id).cloned();
    let state = if w.paused {
        "paused".to_string()
    } else if !runs_here {
        "elsewhere".into()
    } else if !w.folders.get(device).map(|p| Path::new(p).is_dir()).unwrap_or(false) {
        "no-folder".into()
    } else {
        status.as_ref().map(|s| s.state.clone()).unwrap_or_else(|| "watching".into())
    };
    if let Some(o) = v.as_object_mut() {
        o.remove("ledger");
        o.insert("recent".into(), json!(recent));
        o.insert("runs_here".into(), json!(runs_here));
        o.insert("folder_here".into(), json!(w.folders.get(device)));
        o.insert("state".into(), json!(state));
        o.insert("status".into(), json!(status));
    }
    v
}

fn list_now(state: &AppState) -> CmdResult<Value> {
    let device = crate::vault::device(state);
    let mut ws: Vec<Watcher> = records(state)?.iter().filter_map(|r| parse(r).ok()).collect();
    ws.sort_by_key(|a| a.name.to_lowercase());
    let hub = hub_host(state).map(|(d, n)| json!({ "device": d, "name": n }));
    Ok(json!({
        "device": device,
        "device_name": crate::computer_name(),
        "hub": hub,
        "tokens": watch::TOKENS,
        "types": watch::TYPES,
        "default_pattern": watch::DEFAULT_PATTERN,
        "review_tag": watch::REVIEW_TAG,
        "watchers": ws.iter().map(|w| view(w, &device)).collect::<Vec<_>>(),
    }))
}

#[derive(Deserialize)]
struct SaveArgs {
    watcher: Watcher,
    /// The watched folder on the computer that runs it.
    #[serde(default)]
    folder: String,
    /// New watcher: also take what's in the folder now.
    #[serde(default)]
    take_existing: bool,
}

fn save_now(state: &AppState, a: SaveArgs) -> CmdResult<Value> {
    let device = crate::vault::device(state);
    let mut given = a.watcher;
    given.normalize();
    if given.name.is_empty() {
        return Err("A watcher needs a name.".into());
    }
    if given.types.is_empty() {
        return Err("Pick at least one kind of file to take.".into());
    }
    let (mut w, old) = if given.id.is_empty() {
        let mut w = given.clone();
        w.id = format!("{}-{}", spoolbook_core::slug::slugify(&w.name).chars().take(32).collect::<String>().trim_end_matches('-'), &crate::vault::new_id()[..4]);
        w.created_at = now_rfc3339();
        w.ledger.clear();
        w.problems.clear();
        w.counter = 0;
        w.taken = 0;
        w.last_taken_at = None;
        if w.runs_on.is_empty() {
            w.runs_on = hub_host(state).map(|h| h.0).unwrap_or_else(|| device.clone());
        }
        (w, None)
    } else {
        let (mut w, rec) = load(state, &given.id)?;
        // What the sheet edits; the ledger and counts stay as they are.
        w.name = given.name;
        w.paused = given.paused;
        w.subfolders = given.subfolders;
        w.types = given.types;
        w.group = given.group;
        w.mode = given.mode;
        w.settle_secs = given.settle_secs;
        w.poll_secs = given.poll_secs;
        w.duplicates = given.duplicates;
        w.ownership = given.ownership;
        w.owner = given.owner;
        w.category = given.category;
        w.subcategory = given.subcategory;
        w.tags = given.tags;
        w.review = given.review;
        w.project = given.project;
        w.pattern = given.pattern;
        if !given.runs_on.is_empty() {
            w.runs_on = given.runs_on;
        }
        (w, Some(rec))
    };
    let folder = a.folder.trim();
    if !folder.is_empty() {
        if w.runs_on == device && !Path::new(folder).is_dir() {
            return Err(format!("Folder not found: {folder}"));
        }
        w.folders.insert(w.runs_on.clone(), folder.to_string());
    }
    if !w.folders.contains_key(&w.runs_on) {
        return Err("Pick the folder to watch.".into());
    }
    if old.is_none() && !a.take_existing {
        if w.runs_on == device {
            watch::mark_existing(&folder_here(&w, &device)?, &mut w)?;
        } else {
            w.skip_existing = true;
        }
    }
    w.normalize();
    put(state, &w, old.as_ref())?;
    live().lock().unwrap().due.remove(&w.id);
    Ok(view(&w, &device))
}

#[derive(Deserialize)]
struct IdArgs {
    id: String,
    #[serde(default)]
    paused: Option<bool>,
    #[serde(default)]
    folder: Option<String>,
    /// A failed file, as `moved_to`.
    #[serde(default)]
    file: Option<String>,
}

fn delete_now(state: &AppState, id: &str) -> CmdResult<()> {
    let (_, rec) = load(state, id)?;
    let lib = state.library.read().unwrap();
    lib.as_ref().ok_or("Pick a library folder first.")?.delete_record(&rec.path, rec.version.clone()).map_err(err)?;
    drop(lib);
    let mut l = live().lock().unwrap();
    l.list = None;
    l.looks.remove(id);
    l.status.remove(id);
    Ok(())
}

fn pause_now(state: &AppState, a: IdArgs) -> CmdResult<Value> {
    let (mut w, rec) = load(state, &a.id)?;
    w.paused = a.paused.unwrap_or(!w.paused);
    put(state, &w, Some(&rec))?;
    Ok(view(&w, &crate::vault::device(state)))
}

fn takeover_now(state: &AppState, a: IdArgs) -> CmdResult<Value> {
    let device = crate::vault::device(state);
    let (mut w, rec) = load(state, &a.id)?;
    let folder = a.folder.map(|f| f.trim().to_string()).filter(|f| !f.is_empty()).or_else(|| w.folders.get(&device).cloned()).ok_or("Pick where the watched folder is on this computer.")?;
    if !Path::new(&folder).is_dir() {
        return Err(format!("Folder not found: {folder}"));
    }
    w.folders.insert(device.clone(), folder);
    w.runs_on = device.clone();
    put(state, &w, Some(&rec))?;
    Ok(view(&w, &device))
}

fn retry_now(state: &AppState, a: IdArgs) -> CmdResult<Value> {
    let device = crate::vault::device(state);
    let (mut w, rec) = load(state, &a.id)?;
    let file = a.file.ok_or("Pick a file to try again.")?;
    let p = w.problems.iter().find(|p| p.moved_to.as_deref() == Some(file.as_str()) || p.path == file).cloned().ok_or("That problem was already cleared.")?;
    if let Some(m) = &p.moved_to {
        if w.runs_on != device {
            return Err("Retry on the computer that runs this watcher.".into());
        }
        watch::retry(&folder_here(&w, &device)?, m)?;
    }
    w.problems.retain(|x| x.path != p.path);
    w.ledger.retain(|s| !(s.path == p.path && s.outcome == "failed"));
    put(state, &w, Some(&rec))?;
    Ok(view(&w, &device))
}

#[derive(Deserialize)]
struct DryArgs {
    watcher: Watcher,
    #[serde(default)]
    folder: String,
}

fn dry_now(state: &AppState, a: DryArgs) -> CmdResult<Value> {
    let device = crate::vault::device(state);
    let mut w = a.watcher;
    if !w.id.is_empty() {
        // Keep what it has dealt with, so the dry run shows those as seen.
        if let Ok((stored, _)) = load(state, &w.id) {
            w.ledger = stored.ledger;
            w.counter = stored.counter;
            if a.folder.trim().is_empty() {
                w.folders = stored.folders;
            }
        }
    }
    w.normalize();
    let dir = if a.folder.trim().is_empty() { folder_here(&w, &device)? } else { PathBuf::from(a.folder.trim()) };
    let rows = watch::preview(&dir, &w, &crate::vault::categories(state), now_secs())?;
    Ok(json!(rows))
}

#[derive(Deserialize)]
struct NameArgs {
    pattern: String,
    #[serde(default)]
    sample: String,
    #[serde(default)]
    name: String,
    #[serde(default)]
    category: String,
    #[serde(default)]
    subcategory: Option<String>,
    #[serde(default)]
    ownership: String,
}

/// The live preview of a name pattern.
fn name_now(state: &AppState, a: NameArgs) -> CmdResult<Value> {
    let w = Watcher { name: a.name, category: spoolbook_vault::naming::folder_name(&a.category), subcategory: a.subcategory.filter(|s| !s.is_empty()), ownership: a.ownership, pattern: a.pattern, ..Default::default() };
    let sample = if a.sample.trim().is_empty() { "Cable Clip.stl".to_string() } else { a.sample };
    let c = Candidate { rel: sample, path: PathBuf::new(), is_dir: false, size: 0, modified: 0, busy: false };
    let title = watch::render_name(&w.pattern, &watch::ctx_for(&w, &c, &crate::vault::categories(state), w.counter + 1));
    let folder = spoolbook_vault::naming::folder_for(&w.ownership, None, &w.category, w.subcategory.as_deref(), &spoolbook_vault::naming::model_slug(&title));
    Ok(json!({ "title": title, "folder": folder }))
}

pub(crate) fn dispatch(state: &AppState, cmd: &str, args: Value) -> CmdResult<Value> {
    let parse_err = |e: serde_json::Error| format!("Bad request: {e}");
    // These name a folder on this computer. Other devices can look, pause, and run what is set up.
    if args.get("_device").is_some() && matches!(cmd, "vault_watcher_save" | "vault_watcher_delete" | "vault_watcher_takeover" | "vault_watcher_dry") {
        return Err("Change watched folders on the computer that runs the Hub.".into());
    }
    match cmd {
        "vault_watchers" => list_now(state),
        "vault_watcher_save" => save_now(state, serde_json::from_value(args).map_err(parse_err)?),
        "vault_watcher_delete" => delete_now(state, &serde_json::from_value::<IdArgs>(args).map_err(parse_err)?.id).map(|_| Value::Null),
        "vault_watcher_pause" => pause_now(state, serde_json::from_value(args).map_err(parse_err)?),
        "vault_watcher_run" => {
            let id = serde_json::from_value::<IdArgs>(args).map_err(parse_err)?.id;
            let r = run(state, &id, true);
            let st = match &r {
                Ok(r) => Status { state: "watching".into(), last_look: Some(now_rfc3339()), waiting: r.waiting, message: None },
                Err(e) => Status { state: "error".into(), last_look: Some(now_rfc3339()), waiting: 0, message: Some(e.clone()) },
            };
            live().lock().unwrap().status.insert(id, st);
            serde_json::to_value(r?).map_err(err)
        }
        "vault_watcher_takeover" => takeover_now(state, serde_json::from_value(args).map_err(parse_err)?),
        "vault_watcher_retry" => retry_now(state, serde_json::from_value(args).map_err(parse_err)?),
        "vault_watcher_dry" => dry_now(state, serde_json::from_value(args).map_err(parse_err)?),
        "vault_watcher_name" => name_now(state, serde_json::from_value(args).map_err(parse_err)?),
        _ => Err(format!("Unknown command: {cmd}")),
    }
}
