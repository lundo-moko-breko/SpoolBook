//! This computer joined to a Hub on another one: its library comes from
//! there, and no folder is open here (spec, Hub mode).
//!
//! The pages only ever see [`HubLink`]. The token stays in the keychain and
//! the pinned certificate in this computer's settings.

use std::fs::File;
use std::io::{Read, Write};
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use spoolbook_link::{self as link, Code, Error, Joined};
use tauri::State;

use crate::host::Host;
use crate::{save_settings, AppState, Secret, SecretError, Settings, KEYCHAIN_SERVICE};

type Reply<T> = Result<T, Error>;

/// What this computer remembers about its Hub (never the token).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) struct Saved {
    library_name: String,
    library_id: String,
    urls: Vec<String>,
    /// The Hub's certificate authority, checked when joining.
    ca_pem: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    last_seen: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    library_folder: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    vault_folder: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    cache_folder: Option<String>,
    /// To go back to when disconnecting: the folder, and whether this
    /// computer was a Hub itself.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    kept_folder: Option<String>,
    #[serde(default)]
    kept_hub: bool,
}

#[derive(Debug, Default, PartialEq, Serialize)]
pub(crate) struct HubLink {
    mode: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    library_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    library_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    library_folder: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    vault_folder: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    cache_folder: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    address: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    state: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    last_seen: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    kept_folder: Option<String>,
}

#[derive(Debug, Serialize)]
pub(crate) struct Preview {
    library_name: String,
    address: String,
    already_connected: bool,
}

fn other(e: impl std::fmt::Display) -> Error {
    Error::new(Code::Other, e.to_string())
}

fn not_joined() -> Error {
    Error::new(Code::NotPaired, "This computer isn't connected to a Hub.")
}

fn token_entry(library_id: &str) -> Secret {
    Secret::new(KEYCHAIN_SERVICE, &format!("joined-hub-{library_id}"))
}

fn token(library_id: &str) -> Reply<String> {
    token_entry(library_id).get().map_err(|e| match e {
        SecretError::NoEntry => Error::new(Code::NotPaired, "This computer's key for the Hub is gone. Disconnect, then connect again with a new link."),
        e => other(format!("Couldn't read this computer's key for the Hub ({e}).")),
    })
}

fn saved(state: &AppState) -> Option<Saved> {
    state.settings.lock().unwrap().joined_hub.clone()
}

/// Whether this computer gets its library from a Hub elsewhere.
pub(crate) fn joined(state: &AppState) -> bool {
    state.settings.lock().unwrap().joined_hub.is_some()
}

/// One place at a time: said when a folder or this computer's own Hub is
/// asked for while joined.
pub(crate) fn refuse_if_joined(state: &AppState) -> Result<(), String> {
    match joined(state) {
        true => Err("This computer gets its library from a Hub. Disconnect from it first.".into()),
        false => Ok(()),
    }
}

/// Saves a change to the settings, and keeps it only if that worked.
fn change(state: &AppState, f: impl FnOnce(&mut Settings)) -> Reply<()> {
    let mut s = state.settings.lock().unwrap();
    let mut new = s.clone();
    f(&mut new);
    save_settings(state, &new).map_err(other)?;
    *s = new;
    Ok(())
}

fn view(state: &AppState, now: Option<&'static str>) -> HubLink {
    let s = state.settings.lock().unwrap().clone();
    let Some(j) = s.joined_hub else {
        return HubLink { mode: if s.library_path.is_some() { "folder" } else { "none" }, library_folder: s.library_path, ..Default::default() };
    };
    HubLink {
        mode: "hub",
        library_name: Some(j.library_name),
        library_id: Some(j.library_id),
        library_folder: j.library_folder,
        vault_folder: j.vault_folder,
        cache_folder: j.cache_folder,
        address: j.urls.first().cloned(),
        state: now,
        last_seen: j.last_seen,
        kept_folder: j.kept_folder,
    }
}

/// A computer the Hub removed can pair again with the same Hub, and keeps its
/// folders. Another Hub needs a disconnect first.
fn can_pair_again(j: &Saved, library_id: &str, online: impl FnOnce() -> bool) -> Reply<()> {
    if j.library_id != library_id {
        return Err(other(format!("This computer is connected to another Hub, {}. Disconnect from it first.", j.library_name)));
    }
    match online() {
        true => Err(Error::new(Code::AlreadyConnected, "This computer is already connected to this Hub.")),
        false => Ok(()),
    }
}

/// Remembers the Hub, and closes the folder that was open. Nothing in the
/// folder changes.
fn switch_to(state: &AppState, j: &Joined) -> Reply<()> {
    change(state, |s| {
        // Pairing again: what this computer chose before stays.
        if let Some(old) = s.joined_hub.as_mut().filter(|o| o.library_id == j.library_id) {
            old.library_name = j.library_name.clone();
            old.urls = j.urls.clone();
            old.ca_pem = j.ca_pem.clone();
            old.last_seen = Some(crate::presets::now_iso());
            return;
        }
        s.joined_hub = Some(Saved {
            library_name: j.library_name.clone(),
            library_id: j.library_id.clone(),
            urls: j.urls.clone(),
            ca_pem: j.ca_pem.clone(),
            last_seen: Some(crate::presets::now_iso()),
            library_folder: None,
            vault_folder: None,
            cache_folder: None,
            kept_folder: s.library_path.take(),
            kept_hub: std::mem::take(&mut s.hub_enabled),
        });
    })?;
    *state.library.write().unwrap() = None;
    // Paired again, the Hub knows this computer by a new id: its backups go there anew.
    if let Ok((root, _)) = copies_of(state, "any") {
        let _ = std::fs::remove_file(root.join(BACKED_UP));
    }
    crate::plugins::settle(state);
    Ok(())
}

/// Back to the folder from before. Says which library's token to forget, and
/// whether this computer was a Hub.
fn switch_back(state: &AppState) -> Reply<Option<(String, bool)>> {
    let Some(j) = saved(state) else { return Ok(None) };
    change(state, |s| {
        s.joined_hub = None;
        s.library_path = j.kept_folder.clone();
        s.hub_enabled = j.kept_hub;
    })?;
    SENT.lock().unwrap().clear();
    crate::plugins::settle(state);
    Ok(Some((j.library_id, j.kept_hub)))
}

/// The token, read from the keychain once per run.
static TOKEN: Mutex<Option<(String, String)>> = Mutex::new(None);

fn kept_token(library_id: &str) -> Reply<String> {
    let mut t = TOKEN.lock().unwrap();
    if let Some((id, token)) = t.as_ref() {
        if id == library_id {
            return Ok(token.clone());
        }
    }
    let token = token(library_id)?;
    *t = Some((library_id.to_string(), token.clone()));
    Ok(token)
}

/// Asks the Hub something, and remembers the address that answered.
fn ask<T>(state: &AppState, timeout: Duration, f: impl FnOnce(&ureq::Agent, &mut Vec<String>, &str) -> Reply<T>) -> Reply<T> {
    let j = saved(state).ok_or_else(not_joined)?;
    let token = kept_token(&j.library_id)?;
    let mut urls = j.urls.clone();
    let answer = f(&link::agent_within(&j.ca_pem, timeout)?, &mut urls, &token)?;
    let mut s = state.settings.lock().unwrap();
    // Only if it is still the same Hub.
    let moved = match s.joined_hub.as_mut().filter(|n| n.library_id == j.library_id) {
        Some(n) => {
            n.last_seen = Some(crate::presets::now_iso());
            let moved = n.urls != urls;
            n.urls = urls;
            moved
        }
        None => false,
    };
    // The time alone isn't worth a write on every call.
    if moved {
        let _ = save_settings(state, &s);
    }
    Ok(answer)
}

/// Runs on a thread of its own: these wait for the network.
async fn off<T: Send + 'static>(state: &Arc<AppState>, f: impl FnOnce(&AppState) -> Reply<T> + Send + 'static) -> Reply<T> {
    let state = state.clone();
    tauri::async_runtime::spawn_blocking(move || f(&state)).await.map_err(other)?
}

fn status_now(state: &AppState) -> HubLink {
    if !joined(state) {
        return view(state, None);
    }
    let now = match ask(state, Duration::from_secs(5), link::status) {
        Ok(_) => "online",
        Err(e) if e.code == Code::NotPaired => "not_paired",
        Err(_) => "offline",
    };
    view(state, Some(now))
}

// ---- commands --------------------------------------------------------------

#[tauri::command]
pub(crate) async fn hub_link_status(state: State<'_, Arc<AppState>>) -> Reply<HubLink> {
    off(&state, |s| Ok(status_now(s))).await
}

/// Reads the link and the Hub's name. Saves nothing, and doesn't send the code.
#[tauri::command]
pub(crate) async fn hub_link_check(state: State<'_, Arc<AppState>>, link: String) -> Reply<Preview> {
    off(&state, move |s| {
        let found = link::check(&link::parse_link(&link)?)?;
        let already_connected = saved(s).is_some_and(|j| j.library_id == found.library_id);
        Ok(Preview { library_name: found.library_name, address: found.address, already_connected })
    })
    .await
}

#[tauri::command]
pub(crate) async fn hub_link_connect(host: State<'_, Host>, link: String, computer_name: String) -> Reply<HubLink> {
    let state: Arc<AppState> = host.shared();
    off(&state, move |s| {
        let l = link::parse_link(&link)?;
        let found = link::check(&l)?;
        if let Some(j) = saved(s) {
            can_pair_again(&j, &found.library_id, || status_now(s).state == Some("online"))?;
        }
        let own = s.hub.lock().unwrap().is_some() && s.library.read().unwrap().as_ref().is_some_and(|lib| lib.info.id == found.library_id);
        if own {
            return Err(other("That link is from this computer's own Hub. Use it on another computer."));
        }
        let name: String = computer_name.trim().chars().take(60).collect();
        let j = link::join(&l, found, if name.is_empty() { "Computer" } else { &name }, "computer")?;
        token_entry(&j.library_id).set(&j.token).map_err(|e| other(format!("Couldn't save this computer's key for the Hub: {e}")))?;
        // Before the folder closes: it says in there who its Hub is.
        let own = s.hub.lock().unwrap().take();
        if let Some(h) = own {
            h.stop();
            crate::publish_hub_record(s);
        }
        switch_to(s, &j)?;
        *TOKEN.lock().unwrap() = Some((j.library_id, j.token));
        #[cfg(desktop)]
        {
            let _ = crate::keep_awake::sync_state(s);
        }
        s.ble.notify();
        Ok(view(s, Some("online")))
    })
    .await
}

/// Back to the folder that was set before. Deletes nothing in it.
#[tauri::command]
pub(crate) async fn hub_link_disconnect(host: State<'_, Host>) -> Reply<HubLink> {
    let state: Arc<AppState> = host.shared();
    let was_hub = off(&state, |s| {
        let Some((id, was_hub)) = switch_back(s)? else { return Ok(false) };
        *TOKEN.lock().unwrap() = None;
        SENT.lock().unwrap().clear();
        let _ = token_entry(&id).delete();
        // Opens the folder again.
        crate::status_now(s);
        s.ble.notify();
        Ok(was_hub)
    })
    .await?;
    if was_hub {
        if let Err(e) = crate::start_hub(&host, false).await {
            *state.hub_error.lock().unwrap() = Some(e);
        }
    }
    Ok(view(&state, None))
}

#[derive(Debug, Default, Deserialize)]
pub(crate) struct Folders {
    library_folder: Option<String>,
    vault_folder: Option<String>,
    cache_folder: Option<String>,
}

/// Folders this computer can open itself, or where working copies go. Those
/// left out stay as they are; an empty one is cleared.
#[tauri::command]
pub(crate) async fn hub_link_folders(state: State<'_, Arc<AppState>>, folders: Folders) -> Reply<HubLink> {
    off(&state, move |s| {
        set_folders(s, folders)?;
        Ok(status_now(s))
    })
    .await
}

fn set_folders(state: &AppState, f: Folders) -> Reply<()> {
    let j = saved(state).ok_or_else(not_joined)?;
    for dir in [&f.library_folder, &f.vault_folder, &f.cache_folder].into_iter().flatten().filter(|d| !d.is_empty()) {
        if !Path::new(dir).is_dir() {
            return Err(other(format!("Folder not found: {dir}.")));
        }
    }
    if let Some(dir) = f.library_folder.as_deref().filter(|d| !d.is_empty()) {
        if crate::look(Path::new(dir)).library.map(|l| l.id).as_deref() != Some(&j.library_id) {
            return Err(Error::new(Code::WrongLibrary, format!("That folder isn't the Hub's library, {}.", j.library_name)));
        }
    }
    change(state, |s| {
        let Some(j) = s.joined_hub.as_mut() else { return };
        for (to, new) in [(&mut j.library_folder, f.library_folder), (&mut j.vault_folder, f.vault_folder), (&mut j.cache_folder, f.cache_folder)] {
            if let Some(dir) = new {
                *to = Some(dir).filter(|d| !d.is_empty());
            }
        }
    })
}

/// Runs a file-bearing Hub call; if the Hub reports `FILE_GONE` (e.g. after a
/// Hub restart or upload expiry), clears cached upload tickets and retries once.
fn retry_if_file_gone<T>(mut run: impl FnMut() -> Reply<T>) -> Reply<T> {
    match run() {
        Err(e) if e.message == spoolbook_hub::FILE_GONE => {
            SENT.lock().unwrap().clear();
            run()
        }
        r => r,
    }
}

/// Runs one command on the Hub, uploading any local files and retrying once on `FILE_GONE`.
fn call_hub(state: &AppState, cmd: &str, args: Value) -> Reply<Value> {
    if let Some((_, key)) = spoolbook_hub::FILE_COMMANDS.iter().find(|(c, _)| *c == cmd) {
        return retry_if_file_gone(|| with_files(state, cmd, key, args.clone()));
    }
    ask(state, call_time(cmd), |a, urls, token| link::call(a, urls, token, cmd, &args))
}

/// One call to the Hub: the only way pages reach it.
#[tauri::command]
pub(crate) async fn hub_link_call(state: State<'_, Arc<AppState>>, cmd: String, args: Option<Value>) -> Reply<Value> {
    off(&state, move |s| {
        let args = args.filter(|a| !a.is_null()).unwrap_or_else(|| serde_json::json!({}));
        call_hub(s, &cmd, args)
    })
    .await
}

/// A file the Hub has already: looking at a model and then adding it sends it once.
struct Sent {
    library_id: String,
    path: std::path::PathBuf,
    size: u64,
    changed: Option<std::time::SystemTime>,
    at: std::time::Instant,
    ticket: String,
}
static SENT: Mutex<Vec<Sent>> = Mutex::new(Vec::new());
/// Well before the Hub forgets it.
const SENT_FOR: Duration = Duration::from_secs(60 * 60);

/// A command about files on this computer: the Hub gets the files first, and
/// their tickets in place of the paths.
fn with_files(state: &AppState, cmd: &str, key: &str, mut args: Value) -> Reply<Value> {
    let library_id = saved(state).ok_or_else(not_joined)?.library_id;
    ask(state, FILE_TIME, |a, urls, token| {
        let at = if args.get("args").is_some() { &mut args["args"] } else { &mut args };
        let mut used_tickets = Vec::new();
        let mut one = |v: &mut Value| -> Reply<()> {
            let path = Path::new(v.as_str().filter(|p| !p.is_empty()).ok_or_else(|| other("Choose a file first."))?).to_path_buf();
            let meta = std::fs::metadata(&path).map_err(|e| other(format!("Couldn't read {}: {e}", path.display())))?;
            let (size, changed) = (meta.len(), meta.modified().ok());
            let have = {
                let mut sent = SENT.lock().unwrap();
                sent.retain(|s| s.at.elapsed() < SENT_FOR);
                sent.iter().find(|s| s.library_id == library_id && s.path == path && s.size == size && s.changed == changed).map(|s| s.ticket.clone())
            };
            let ticket = match have {
                Some(t) => t,
                None => {
                    let ticket = link::send_file(a, urls, token, &path)?;
                    SENT.lock().unwrap().push(Sent { library_id: library_id.clone(), path, size, changed, at: std::time::Instant::now(), ticket: ticket.clone() });
                    ticket
                }
            };
            used_tickets.push(ticket.clone());
            *v = Value::String(ticket);
            Ok(())
        };
        match at.get_mut(key) {
            Some(Value::Array(all)) => all.iter_mut().try_for_each(&mut one)?,
            Some(v) => one(v)?,
            None => return Err(other("Choose a file first.")),
        }
        let res = link::call(a, urls, token, cmd, &args)?;
        // The Hub deletes the files as soon as the command that uses them succeeds.
        if spoolbook_hub::uses_up_files(cmd) {
            SENT.lock().unwrap().retain(|s| !used_tickets.contains(&s.ticket));
        }
        Ok(res)
    })
}

/// How long to wait for an answer. The Hub's slicer can take minutes.
fn call_time(cmd: &str) -> Duration {
    let slow = matches!(cmd, "vault_make_project" | "vault_parts_project" | "vault_step_rebuild");
    Duration::from_secs(if slow { 600 } else { 90 })
}

/// Whether this computer joined a Hub, without asking the Hub.
#[tauri::command]
pub(crate) fn hub_link_joined(state: State<'_, Arc<AppState>>) -> bool {
    joined(&state)
}

/// A video or a sliced file from the Hub, or a part of it: eight bytes with
/// the whole file's size, then the bytes.
#[tauri::command]
pub(crate) async fn hub_link_bytes(state: State<'_, Arc<AppState>>, path: String, from: Option<u64>, to: Option<u64>) -> Reply<tauri::ipc::Response> {
    off(&state, move |s| {
        ask(s, FILE_TIME, |a, urls, token| {
            let (size, mut r) = link::file(a, urls, token, &path, from.zip(to))?;
            let mut out = size.to_le_bytes().to_vec();
            r.read_to_end(&mut out).map_err(cut_off)?;
            Ok(tauri::ipc::Response::new(out))
        })
    })
    .await
}

/// Saves a file from the Hub where the save dialog said.
#[tauri::command]
pub(crate) async fn hub_link_save(state: State<'_, Arc<AppState>>, path: String, dest: String) -> Reply<()> {
    off(&state, move |s| {
        ask(s, FILE_TIME, |a, urls, token| {
            let (_, mut r) = link::file(a, urls, token, &path, None)?;
            save_beside(Path::new(&dest), &mut r)
        })
    })
    .await
}

// ---- Models from the Hub, open in a slicer on this computer ----

/// Where this computer keeps its copies of a model's files, laid out like the
/// Vault's own working copies, so the same code looks after them.
fn copies_of(state: &AppState, id: &str) -> Reply<(std::path::PathBuf, spoolbook_vault::Artifact)> {
    let j = saved(state).ok_or_else(not_joined)?;
    let plain = |s: &str| !s.is_empty() && !s.starts_with('.') && s.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c));
    if !plain(id) || !plain(&j.library_id) {
        return Err(other("That isn't a model in the Vault."));
    }
    let base = match j.cache_folder.filter(|d| !d.is_empty()) {
        Some(d) if !Path::new(&d).is_dir() => return Err(other(format!("The folder for working copies isn't there: {d}. Check that its drive is connected."))),
        Some(d) => Path::new(&d).join("SpoolBook working copies"),
        None => state.index_dir.parent().unwrap_or(&state.index_dir).join("working-copies"),
    };
    let model = serde_json::from_value(serde_json::json!({ "id": id, "title": id, "category": "", "store": "", "folder": id })).map_err(other)?;
    Ok((base.join(j.library_id), model))
}

fn in_url(s: &str) -> String {
    s.bytes().map(|b| if b.is_ascii_alphanumeric() || b"-_".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") }).collect()
}

/// Gets the Hub's file unless a copy saved here is still waiting, with `fetch`
/// writing it to the path given.
fn copy_here(state: &AppState, id: &str, path: &str, work: bool, fetch: impl FnOnce(&Path) -> Reply<()>) -> Reply<std::path::PathBuf> {
    let (root, a) = copies_of(state, id)?;
    let name = path.rsplit(['/', '\\']).next().unwrap_or_default().to_ascii_lowercase();
    // Only what a slicer opens, never a program.
    if ![".3mf", ".stl", ".step", ".stp", ".obj"].iter().any(|e| name.ends_with(e)) || name.starts_with('.') {
        return Err(other("A slicer can't open that file."));
    }
    let (rel, note) = if work { (format!("{}/{path}", spoolbook_vault::work::WORK), "From a working copy on the Hub") } else { (path.to_string(), "") };
    let (dest, get) = spoolbook_vault::work::place(&root, &a, &rel).map_err(other)?;
    if get {
        fetch(&dest)?;
        spoolbook_vault::work::placed(&root, &a, &rel, &dest, note).map_err(other)?;
    }
    Ok(dest)
}

/// Opens a model's file from the Hub in a slicer on this computer.
#[tauri::command]
pub(crate) async fn hub_copy_open(state: State<'_, Arc<AppState>>, id: String, path: String, work: bool, slicer: String) -> Reply<()> {
    off(&state, move |s| {
        if crate::slicers::app_path(s, &slicer).is_none() {
            return Err(other(format!("{} isn't on this computer. Set where it is in Device Settings › Slicers.", crate::slicers::name_of(&slicer))));
        }
        let from = format!("/api/vault/file?artifact={}&path={}&work={work}", in_url(&id), in_url(&path));
        let copy = copy_here(s, &id, &path, work, |dest| {
            ask(s, FILE_TIME, |a, urls, token| {
                let (_, mut r) = link::file(a, urls, token, &from, None)?;
                save_beside(dest, &mut r)
            })
        })?;
        crate::slicers::launch(s, &slicer, Some(&copy)).map_err(other)
    })
    .await
}

fn copy_path(state: &AppState, id: &str, file: &str) -> Reply<std::path::PathBuf> {
    let (root, a) = copies_of(state, id)?;
    spoolbook_vault::work::path(&root, &a, file).map_err(other)
}

/// Opens a copy on this computer again, or shows it in Finder/Explorer (no slicer).
#[tauri::command]
pub(crate) async fn hub_copy_again(state: State<'_, Arc<AppState>>, id: String, file: String, slicer: Option<String>) -> Reply<()> {
    off(&state, move |s| {
        let p = copy_path(s, &id, &file)?;
        match slicer.as_deref() {
            Some(app) => crate::slicers::launch(s, app, Some(&p)),
            None => crate::vault::reveal(&p),
        }
        .map_err(other)
    })
    .await
}

#[derive(Serialize)]
pub(crate) struct Copy {
    #[serde(flatten)]
    work: spoolbook_vault::work::Work,
    /// The Hub has a backup of it as it is now.
    backed_up: bool,
}

/// The copies of a model's files on this computer.
#[tauri::command]
pub(crate) async fn hub_copy_list(state: State<'_, Arc<AppState>>, id: String) -> Reply<Vec<Copy>> {
    off(&state, move |s| {
        let (root, a) = copies_of(s, &id)?;
        let sent = backed_up(&root);
        Ok(spoolbook_vault::work::list(&root, &a).into_iter().map(|work| Copy { backed_up: work.changed && is_backed_up(&sent, &root, &a, &work.file), work }).collect())
    })
    .await
}

#[derive(Debug, PartialEq, Serialize)]
pub(crate) struct Unsent {
    /// The model's id.
    id: String,
    file: String,
    /// The kept file it was opened from.
    from: String,
    backed_up: bool,
}

// ---- Backups of those copies on the Hub ----

/// Which copies the Hub has a backup of: `model/file` → the hash it was sent with.
/// Only the backup thread writes it.
const BACKED_UP: &str = "backed-up.json";
type BackedUp = std::collections::BTreeMap<String, String>;

fn backed_up(root: &Path) -> BackedUp {
    std::fs::read(root.join(BACKED_UP)).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}

fn is_backed_up(sent: &BackedUp, root: &Path, a: &spoolbook_vault::Artifact, file: &str) -> bool {
    let Some(was) = sent.get(&format!("{}/{file}", a.id)) else { return false };
    spoolbook_vault::sha_file(&spoolbook_vault::work::dir(root, a).join(file)).is_ok_and(|(_, now)| now == *was)
}

/// A slicer may still be writing a file that changed this recently.
const SETTLED: Duration = Duration::from_secs(4);

/// Sends the copies that changed since the last time, and takes back the backups
/// of those that were kept or thrown away. `ask_hub` runs one command on the Hub.
/// Says whether everything is as it should be now.
fn back_up(state: &AppState, settled: Duration, ask_hub: &dyn Fn(&str, Value) -> Reply<Value>) -> Reply<bool> {
    let (root, _) = copies_of(state, "any")?;
    let mut sent = backed_up(&root);
    let note = |sent: &BackedUp| -> Reply<()> {
        let part = root.join(format!("{BACKED_UP}.part"));
        std::fs::write(&part, serde_json::to_vec_pretty(sent).map_err(other)?).and_then(|_| std::fs::rename(&part, root.join(BACKED_UP))).map_err(other)
    };
    let copies = unsent(state)?;
    let (mut done, mut problem) = (true, None);
    for c in copies.iter().filter(|c| !c.backed_up) {
        let (root, a) = copies_of(state, &c.id)?;
        let path = spoolbook_vault::work::dir(&root, &a).join(&c.file);
        let young = std::fs::metadata(&path).and_then(|m| m.modified()).is_ok_and(|t| t.elapsed().unwrap_or_default() < settled);
        if young {
            done = false;
            continue;
        }
        let one = || -> Reply<String> {
            // Asked first: a model that's gone, or an older Hub, doesn't get the whole file.
            ask_hub("vault_drafts", serde_json::json!({ "id": c.id }))?;
            let (_, before) = spoolbook_vault::sha_file(&path).map_err(other)?;
            let from = if c.from.starts_with(".spoolbook/") { "" } else { &c.from };
            ask_hub("vault_draft_save", serde_json::json!({ "id": c.id, "file": c.file, "from": from, "path": path }))?;
            Ok(before)
        };
        match one() {
            // Saved again while it was sent: its hash is another one, so it goes again.
            Ok(hash) => {
                sent.insert(format!("{}/{}", c.id, c.file), hash);
                note(&sent)?;
            }
            Err(e) if e.code != Code::Other => return Err(e),
            Err(e) => problem = Some(e),
        }
    }
    let gone: Vec<String> = sent.keys().filter(|k| !copies.iter().any(|c| **k == format!("{}/{}", c.id, c.file))).cloned().collect();
    for k in gone {
        let (id, file) = k.split_once('/').unwrap_or((&k, ""));
        match ask_hub("vault_draft_drop", serde_json::json!({ "id": id, "file": file })) {
            Err(e) if e.code != Code::Other => return Err(e),
            // The model may be gone from the Vault, and the backup with it.
            _ => {
                sent.remove(&k);
                note(&sent)?;
            }
        }
    }
    problem.map_or(Ok(done), Err)
}

/// What the copies on this computer look like, to notice a save without reading them.
fn copies_look(root: &Path) -> Vec<(std::path::PathBuf, u64, Option<std::time::SystemTime>)> {
    let models = std::fs::read_dir(root).into_iter().flatten().flatten().map(|m| m.path().join(spoolbook_vault::work::WORK));
    let mut all: Vec<_> = models.flat_map(|d| std::fs::read_dir(d).into_iter().flatten().flatten()).filter_map(|f| f.metadata().ok().map(|m| (f.path(), m.len(), m.modified().ok()))).collect();
    all.sort();
    all
}

/// Keeps the Hub's backups in step with the copies on this computer, while it's joined.
pub(crate) fn start_backups(host: Host) {
    std::thread::spawn(move || {
        let mut last = None;
        let mut wait = 0;
        loop {
            std::thread::sleep(Duration::from_secs(5));
            let s = host.state();
            let Ok((root, _)) = copies_of(s, "any") else {
                last = None;
                continue;
            };
            let now = (saved(s).map(|j| j.ca_pem), root.join(BACKED_UP).exists(), copies_look(&root));
            if now.2.is_empty() && !now.1 || last.as_ref() == Some(&now) {
                continue;
            }
            if wait > 0 {
                wait -= 1;
                continue;
            }
            let ask_hub = |cmd: &str, args: Value| call_hub(s, cmd, args);
            match back_up(s, SETTLED, &ask_hub) {
                Ok(true) => last = Some((now.0, root.join(BACKED_UP).exists(), now.2)),
                Ok(false) => {}
                // The Hub is away, or refuses: again in a minute.
                Err(e) => {
                    eprintln!("working copies aren't backed up to the Hub yet: {e}");
                    wait = 12;
                }
            }
        }
    });
}

/// Copies saved in a slicer on this computer that aren't a revision yet, in any model.
fn unsent(state: &AppState) -> Reply<Vec<Unsent>> {
    let (root, _) = copies_of(state, "any")?;
    let sent = backed_up(&root);
    let mut ids: Vec<String> = std::fs::read_dir(&root).into_iter().flatten().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
    ids.sort();
    let mut out = Vec::new();
    for id in ids {
        let Ok((root, a)) = copies_of(state, &id) else { continue };
        out.extend(spoolbook_vault::work::list(&root, &a).into_iter().filter(|w| w.changed && w.kind == "project").map(|w| Unsent { id: id.clone(), backed_up: is_backed_up(&sent, &root, &a, &w.file), file: w.file, from: w.from }));
    }
    Ok(out)
}

#[tauri::command]
pub(crate) async fn hub_copy_unsent(state: State<'_, Arc<AppState>>) -> Reply<Vec<Unsent>> {
    off(&state, unsent).await
}

/// Where a copy is on this computer, to send it to the Hub as a new revision.
#[tauri::command]
pub(crate) async fn hub_copy_path(state: State<'_, Arc<AppState>>, id: String, file: String) -> Reply<String> {
    off(&state, move |s| copy_path(s, &id, &file).map(|p| p.display().to_string())).await
}

/// Throws away a copy on this computer.
#[tauri::command]
pub(crate) async fn hub_copy_discard(state: State<'_, Arc<AppState>>, id: String, file: String) -> Reply<()> {
    off(&state, move |s| {
        let (root, a) = copies_of(s, &id)?;
        spoolbook_vault::work::discard(&root, &a, &file).map_err(other)
    })
    .await
}

#[derive(Debug, Serialize)]
pub(crate) struct FitCopy {
    source: String,
    output: String,
    rebuilt: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    plates: Option<usize>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    notes: Vec<String>,
}

/// Fetches a kept .3mf from the Hub into this computer's working copies and
/// reserves a local output path beside it so `PrintLauncher` never receives a
/// Hub-side path.
fn copy_fit(
    state: &AppState,
    id: &str,
    from: &str,
    code: &str,
    printer: &str,
    printer_id: Option<&str>,
    fetch: impl FnOnce(&Path) -> Reply<()>,
) -> Reply<FitCopy> {
    let source = copy_here(state, id, from, false, fetch)?;
    let (root, a) = copies_of(state, id)?;
    let stem = Path::new(from)
        .file_stem()
        .and_then(|s| s.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or(id);
    let slug_code = code.trim().to_ascii_lowercase();
    let out_name = if slug_code.is_empty() {
        format!("{stem}_fit.3mf")
    } else {
        format!("{stem}_{slug_code}.3mf")
    };
    let output = spoolbook_vault::work::new_output(&root, &a, &out_name, &format!("Set up for {printer}"), printer_id).map_err(other)?;
    Ok(FitCopy {
        source: source.display().to_string(),
        output: output.display().to_string(),
        rebuilt: Vec::new(),
        plates: None,
        notes: Vec::new(),
    })
}

/// Fetches a kept .3mf from the Hub and reserves a local working-copy output path
/// for fitting it to a printer on this joined computer.
#[tauri::command]
pub(crate) async fn hub_copy_fit(
    state: State<'_, Arc<AppState>>,
    id: String,
    from: String,
    code: String,
    printer: String,
    printer_id: Option<String>,
) -> Reply<FitCopy> {
    off(&state, move |s| {
        let url = format!("/api/vault/file?artifact={}&path={}&work=false", in_url(&id), in_url(&from));
        copy_fit(s, &id, &from, &code, &printer, printer_id.as_deref(), |dest| {
            ask(s, FILE_TIME, |a, urls, token| {
                let (_, mut r) = link::file(a, urls, token, &url, None)?;
                save_beside(dest, &mut r)
            })
        })
    })
    .await
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) struct PartSlot {
    color: String,
    material: String,
    name: String,
}

/// Builds a loose-parts `.3mf` on the Hub, fetches it into this computer's
/// local `<work>/parts/` folder (outside `work::list` and Hub backup), and
/// reserves a local output path for `PrintLauncher`.
#[allow(clippy::too_many_arguments)]
fn parts_fit(
    state: &AppState,
    id: &str,
    parts: &[String],
    center: Option<[f64; 2]>,
    bed: Option<spoolbook_vault::arrange::Bed>,
    round: bool,
    code: &str,
    printer: &str,
    printer_id: Option<&str>,
    slots: &[PartSlot],
    extruders: &std::collections::HashMap<String, u32>,
    ask_hub: impl FnOnce(&str, Value) -> Reply<Value>,
    fetch: impl FnOnce(&str, &Path) -> Reply<()>,
) -> Reply<FitCopy> {
    let reply = ask_hub(
        "vault_parts_project",
        json!({
            "id": id,
            "parts": parts,
            "center": center,
            "bed": bed,
            "round": round,
            "code": code,
            "printer": printer,
            "printer_id": printer_id,
            "slots": slots,
            "extruders": extruders,
            "send": true,
        }),
    )?;
    let Some(file) = reply.get("file").and_then(|v| v.as_str()) else {
        return Err(other("Update SpoolBook on the Hub's computer first."));
    };
    if !spoolbook_vault::work::is_sent_parts_rel(file) {
        return Err(other("The Hub returned an unexpected project path."));
    }
    let rebuilt: Vec<String> = reply
        .get("rebuilt")
        .and_then(|v| v.as_array())
        .map(|arr| arr.iter().filter_map(|v| v.as_str().map(str::to_string)).collect())
        .unwrap_or_default();
    let plates = reply.get("plates").and_then(|v| v.as_u64()).map(|n| n as usize);
    let notes: Vec<String> = reply
        .get("notes")
        .and_then(|v| v.as_array())
        .map(|arr| arr.iter().filter_map(|v| v.as_str().map(str::to_string)).collect())
        .unwrap_or_default();
    let (root, a) = copies_of(state, id)?;
    let parts_dir = spoolbook_vault::work::dir(&root, &a).join("parts");
    std::fs::create_dir_all(&parts_dir).map_err(other)?;
    spoolbook_vault::work::prune_sent_parts(&parts_dir, Duration::from_secs(86_400));
    let name = file.strip_prefix("parts/").unwrap();
    let source = parts_dir.join(name);
    fetch(file, &source)?;
    let slug_code = code.trim().to_ascii_lowercase();
    let out_name = if slug_code.is_empty() {
        format!("{id}_fit.3mf")
    } else {
        format!("{id}_{slug_code}.3mf")
    };
    let output = spoolbook_vault::work::new_output(
        &root,
        &a,
        &out_name,
        &format!("New project for {printer}"),
        printer_id,
    )
    .map_err(other)?;
    Ok(FitCopy {
        source: source.display().to_string(),
        output: output.display().to_string(),
        rebuilt,
        plates,
        notes,
    })
}

/// Builds a loose-parts `.3mf` on the Hub, fetches it into this computer's
/// local `<work>/parts/` folder, and reserves a local working-copy output path.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub(crate) async fn hub_parts_fit(
    state: State<'_, Arc<AppState>>,
    id: String,
    parts: Vec<String>,
    center: Option<[f64; 2]>,
    bed: Option<spoolbook_vault::arrange::Bed>,
    round: Option<bool>,
    code: String,
    printer: String,
    printer_id: Option<String>,
    slots: Option<Vec<PartSlot>>,
    extruders: Option<std::collections::HashMap<String, u32>>,
) -> Reply<FitCopy> {
    off(&state, move |s| {
        let slots = slots.unwrap_or_default();
        let extruders = extruders.unwrap_or_default();
        parts_fit(
            s,
            &id,
            &parts,
            center,
            bed,
            round.unwrap_or(false),
            &code,
            &printer,
            printer_id.as_deref(),
            &slots,
            &extruders,
            |cmd, args| call_hub(s, cmd, args),
            |rel, dest| {
                let url = format!("/api/vault/file?artifact={}&path={}&work=true", in_url(&id), in_url(rel));
                ask(s, FILE_TIME, |a, urls, token| {
                    let (_, mut r) = link::file(a, urls, token, &url, None)?;
                    save_beside(dest, &mut r)
                })
            },
        )
    })
    .await
}

const FILE_TIME: Duration = Duration::from_secs(1800);

fn cut_off(e: impl std::fmt::Display) -> Error {
    Error::new(Code::Unreachable, format!("The Hub stopped answering halfway ({e})."))
}

/// Written beside `dest` first, so half a download never replaces a file.
fn save_beside(dest: &Path, r: &mut dyn Read) -> Reply<()> {
    let cant = |e: std::io::Error| other(format!("Couldn't save {}: {e}", dest.display()));
    let mut name = dest.file_name().ok_or_else(|| other("Choose where to save it."))?.to_os_string();
    name.push(format!(".{}.part", std::process::id()));
    let part = dest.with_file_name(name);
    let copied = (|| {
        let mut f = File::options().write(true).create_new(true).open(&part).map_err(cant)?;
        let mut buf = vec![0u8; 256 * 1024];
        loop {
            match r.read(&mut buf).map_err(cut_off)? {
                0 => break,
                n => f.write_all(&buf[..n]).map_err(cant)?,
            }
        }
        f.sync_all().map_err(cant)?;
        drop(f);
        std::fs::rename(&part, dest).map_err(cant)
    })();
    if copied.is_err() {
        let _ = std::fs::remove_file(&part);
    }
    copied
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn half_a_download_never_replaces_a_file() {
        struct Stops(bool);
        impl Read for Stops {
            fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
                if std::mem::replace(&mut self.0, true) {
                    return Err(std::io::ErrorKind::ConnectionReset.into());
                }
                buf[..3].copy_from_slice(b"new");
                Ok(3)
            }
        }
        let dir = tempfile::tempdir().unwrap();
        let dest = dir.path().join("video.m4v");
        std::fs::write(&dest, "old").unwrap();
        assert_eq!(save_beside(&dest, &mut Stops(false)).unwrap_err().code, Code::Unreachable);
        assert_eq!(std::fs::read(&dest).unwrap(), b"old");
        save_beside(&dest, &mut &b"whole"[..]).unwrap();
        assert_eq!(std::fs::read(&dest).unwrap(), b"whole");
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1, "nothing left behind");
    }

    #[test]
    fn copies_of_hub_models_keep_what_was_saved_here() {
        let dir = tempfile::tempdir().unwrap();
        let (state, _) = crate::build_state(dir.path().join("config"), dir.path().join("data"), None);
        let put = |text: &'static str| move |p: &Path| std::fs::write(p, text).map_err(other);
        assert!(copy_here(&state, "bin", "bin.3mf", false, put("x")).is_err(), "only while joined");
        let j = Joined { token: "t".into(), device_id: "d".into(), library_name: "Workshop".into(), library_id: "lib1".into(), urls: vec!["https://workshop.local:8443".into()], ca_pem: "PEM".into() };
        switch_to(&state, &j).unwrap();
        let list = || {
            let (root, a) = copies_of(&state, "bin").unwrap();
            spoolbook_vault::work::list(&root, &a)
        };

        let p = copy_here(&state, "bin", "bin.3mf", false, put("first")).unwrap();
        assert!(p.starts_with(dir.path().join("data")));
        assert_eq!((list().len(), list()[0].changed, list()[0].from.as_str()), (1, false, "bin.3mf"));
        // Not touched here: the Hub may have a newer one.
        assert_eq!(copy_here(&state, "bin", "bin.3mf", false, put("second")).unwrap(), p);
        assert_eq!(std::fs::read(&p).unwrap(), b"second");
        // Saved in the slicer: never replaced.
        std::fs::write(&p, "mine").unwrap();
        assert!(list()[0].changed);
        assert_eq!(copy_here(&state, "bin", "bin.3mf", false, |_| panic!("fetched over a saved copy")).unwrap(), p);
        assert_eq!(std::fs::read(&p).unwrap(), b"mine");
        copy_here(&state, "lamp", "lamp.3mf", false, put("untouched")).unwrap();
        assert_eq!(unsent(&state).unwrap(), [Unsent { id: "bin".into(), file: "bin.3mf".into(), from: "bin.3mf".into(), backed_up: false }]);
        // Same name from elsewhere in the model, and from the Hub's working copies.
        assert_ne!(copy_here(&state, "bin", "parts/bin.3mf", false, put("part")).unwrap(), p);
        copy_here(&state, "bin", "bin.3mf", true, put("work")).unwrap();
        assert_eq!(list().len(), 3);
        // A download that failed isn't listed.
        assert!(copy_here(&state, "bin", "other.3mf", false, |_| Err(other("cut off"))).is_err());
        assert_eq!(list().len(), 3);

        for bad in ["run.command", "../bin.exe", ".3mf", ""] {
            assert!(copy_here(&state, "bin", bad, false, put("x")).is_err(), "{bad}");
        }
        for bad in ["..", "a/b", ""] {
            assert!(copy_here(&state, bad, "bin.3mf", false, put("x")).is_err(), "{bad}");
        }
        assert!(copy_path(&state, "bin", "../bin.3mf").is_err());

        // A folder chosen for working copies is used, and must be there.
        let chosen = dir.path().join("Chosen");
        std::fs::create_dir_all(&chosen).unwrap();
        set_folders(&state, Folders { cache_folder: Some(chosen.display().to_string()), ..Default::default() }).unwrap();
        assert!(copy_here(&state, "bin", "bin.3mf", false, put("x")).unwrap().starts_with(&chosen));
        std::fs::remove_dir_all(&chosen).unwrap();
        assert!(copy_here(&state, "bin", "bin.3mf", false, put("x")).is_err());
    }

    #[test]
    fn changed_copies_are_backed_up_once_and_taken_back() {
        use std::cell::{Cell, RefCell};
        let dir = tempfile::tempdir().unwrap();
        let (state, _) = crate::build_state(dir.path().join("config"), dir.path().join("data"), None);
        let j = Joined { token: "t".into(), device_id: "d".into(), library_name: "Workshop".into(), library_id: "lib1".into(), urls: vec!["https://workshop.local:8443".into()], ca_pem: "PEM".into() };
        switch_to(&state, &j).unwrap();
        let (calls, fails) = (RefCell::new(Vec::<String>::new()), Cell::new(None));
        let hub = |cmd: &str, args: Value| {
            if let Some(code) = fails.get() {
                return Err(Error::new(code, "no".to_string()));
            }
            if cmd != "vault_drafts" {
                let text = args["path"].as_str().map(|p| std::fs::read_to_string(p).unwrap()).unwrap_or_default();
                calls.borrow_mut().push(format!("{cmd} {}/{} {text}", args["id"].as_str().unwrap(), args["file"].as_str().unwrap()));
            }
            Ok(Value::Null)
        };
        let run = || back_up(&state, Duration::ZERO, &hub);
        let said = || std::mem::take(&mut *calls.borrow_mut());

        assert!(run().unwrap());
        let p = copy_here(&state, "bin", "bin.3mf", false, |p| std::fs::write(p, "first").map_err(other)).unwrap();
        assert!(run().unwrap() && said().is_empty(), "not changed, so nothing to back up");
        std::fs::write(&p, "mine").unwrap();
        assert!(!back_up(&state, Duration::from_secs(60), &hub).unwrap() && said().is_empty(), "the slicer may still be writing");
        // The Hub is away, then refuses: tried again later.
        for code in [Code::Unreachable, Code::Other] {
            fails.set(Some(code));
            assert_eq!(run().unwrap_err().code, code);
            assert!(!unsent(&state).unwrap()[0].backed_up);
        }
        fails.set(None);
        assert!(run().unwrap());
        assert_eq!(said(), ["vault_draft_save bin/bin.3mf mine"]);
        assert!(unsent(&state).unwrap()[0].backed_up);
        assert!(run().unwrap() && said().is_empty(), "sent once");
        std::fs::write(&p, "mine too").unwrap();
        assert!(!unsent(&state).unwrap()[0].backed_up);
        run().unwrap();
        assert_eq!(said(), ["vault_draft_save bin/bin.3mf mine too"]);

        // Kept or thrown away here: the backup goes, also when the Hub was away at first.
        let (root, a) = copies_of(&state, "bin").unwrap();
        spoolbook_vault::work::discard(&root, &a, "bin.3mf").unwrap();
        fails.set(Some(Code::Unreachable));
        assert!(run().is_err());
        fails.set(None);
        assert!(run().unwrap());
        assert_eq!(said(), ["vault_draft_drop bin/bin.3mf "]);
        assert!(run().unwrap() && said().is_empty());

        // Paired again: the Hub gets it under this computer's new id.
        let p = copy_here(&state, "bin", "bin.3mf", false, |p| std::fs::write(p, "first").map_err(other)).unwrap();
        std::fs::write(&p, "mine").unwrap();
        run().unwrap();
        switch_to(&state, &j).unwrap();
        said();
        run().unwrap();
        assert_eq!(said(), ["vault_draft_save bin/bin.3mf mine"]);
    }

    #[test]
    fn joins_and_goes_back_to_the_folder() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().join("Library");
        std::fs::create_dir_all(&folder).unwrap();
        let (state, _) = crate::build_state(dir.path().join("config"), dir.path().join("data"), None);
        assert_eq!(view(&state, None).mode, "none");
        change(&state, |s| {
            s.library_path = Some(folder.display().to_string());
            s.hub_enabled = true;
        })
        .unwrap();
        crate::open_library(&folder.display().to_string(), &state.index_dir).unwrap();
        crate::status_now(&state);
        assert_eq!(view(&state, None).mode, "folder");
        let own = state.library.read().unwrap().as_ref().unwrap().info.id.clone();
        assert_eq!(crate::look(&folder).library.unwrap().id, own);
        let fresh = dir.path().join("Fresh");
        std::fs::create_dir_all(&fresh).unwrap();
        std::fs::write(fresh.join(".DS_Store"), "").unwrap();
        let seen = crate::look(&fresh);
        assert!(seen.readable && seen.empty && seen.library.is_none());
        assert!(!crate::look(&dir.path().join("gone")).readable);

        let j = Joined { token: "very-secret".into(), device_id: "d".into(), library_name: "Workshop".into(), library_id: "lib1".into(), urls: vec!["https://workshop.local:8443".into()], ca_pem: "PEM".into() };
        switch_to(&state, &j).unwrap();
        assert!(state.library.read().unwrap().is_none(), "the folder is closed");
        assert!(refuse_if_joined(&state).is_err());
        crate::status_now(&state);
        assert!(state.library.read().unwrap().is_none(), "and stays closed");
        let v = serde_json::to_value(view(&state, Some("online"))).unwrap();
        assert_eq!((v["mode"].as_str(), v["library_name"].as_str(), v["kept_folder"].as_str()), (Some("hub"), Some("Workshop"), folder.to_str()));
        assert!(!v.to_string().contains("PEM"), "the certificate stays here");
        let on_disk = std::fs::read_to_string(&state.settings_path).unwrap();
        assert!(!on_disk.contains("very-secret"), "the token is only in the keychain");

        // Only the Hub's own library folder is taken.
        let wrong = Folders { library_folder: Some(folder.display().to_string()), ..Default::default() };
        assert_eq!(set_folders(&state, wrong).unwrap_err().code, Code::WrongLibrary);
        let right = dir.path().join("Shared");
        std::fs::create_dir_all(&right).unwrap();
        std::fs::write(right.join("library.json"), r#"{"id":"lib1","name":"Workshop"}"#).unwrap();
        set_folders(&state, Folders { library_folder: Some(right.display().to_string()), ..Default::default() }).unwrap();
        assert_eq!(view(&state, None).library_folder.as_deref(), right.to_str());
        set_folders(&state, Folders { library_folder: Some(String::new()), ..Default::default() }).unwrap();
        assert_eq!(view(&state, None).library_folder, None);

        // Removed by the Hub, then paired again: still knows the way back.
        let known = saved(&state).unwrap();
        assert_eq!(can_pair_again(&known, "lib1", || true).unwrap_err().code, Code::AlreadyConnected);
        assert_eq!(can_pair_again(&known, "lib2", || false).unwrap_err().code, Code::Other);
        can_pair_again(&known, "lib1", || false).unwrap();
        switch_to(&state, &Joined { urls: vec!["https://new.local:8443".into()], ..j }).unwrap();
        let v = view(&state, None);
        assert_eq!((v.address.as_deref(), v.kept_folder.as_deref()), (Some("https://new.local:8443"), folder.to_str()));

        assert_eq!(switch_back(&state).unwrap(), Some(("lib1".into(), true)));
        crate::status_now(&state);
        assert_eq!(state.library.read().unwrap().as_ref().unwrap().info.id, own, "the same library is open again");
        assert!(state.settings.lock().unwrap().hub_enabled);
        assert_eq!(switch_back(&state).unwrap(), None);
    }

    #[test]
    fn copy_fit_keeps_both_paths_on_this_computer() {
        let dir = tempfile::tempdir().unwrap();
        let (state, _) = crate::build_state(dir.path().join("config"), dir.path().join("data"), None);
        let j = Joined { token: "t".into(), device_id: "d".into(), library_name: "Workshop".into(), library_id: "lib1".into(), urls: vec!["https://workshop.local:8443".into()], ca_pem: "PEM".into() };
        switch_to(&state, &j).unwrap();

        let fit = copy_fit(&state, "bin", "bin.3mf", "BL-P1S", "P1S", Some("p1"), |dest| {
            std::fs::write(dest, b"3mf-bytes").map_err(other)
        }).unwrap();

        let src = std::path::Path::new(&fit.source);
        let out = std::path::Path::new(&fit.output);
        assert!(src.starts_with(dir.path().join("data")), "source must be local");
        assert!(out.starts_with(dir.path().join("data")), "output must be local");
        assert_ne!(src, out);
        assert_eq!(out.file_name().and_then(|s| s.to_str()), Some("bin_bl-p1s.3mf"));
        assert_eq!(std::fs::read(src).unwrap(), b"3mf-bytes");
        assert!(fit.rebuilt.is_empty());
    }

    #[test]
    fn retry_if_file_gone_clears_sent_and_retries_once() {
        SENT.lock().unwrap().push(Sent {
            library_id: "lib-retry".into(),
            path: std::path::PathBuf::from("/tmp/a.3mf"),
            size: 12,
            changed: None,
            at: std::time::Instant::now(),
            ticket: "upload:stale".into(),
        });
        let mut attempts = 0;
        let ok = retry_if_file_gone(|| {
            attempts += 1;
            if attempts == 1 {
                Err(other(spoolbook_hub::FILE_GONE))
            } else {
                assert!(!SENT.lock().unwrap().iter().any(|s| s.ticket == "upload:stale"));
                Ok(42)
            }
        })
        .unwrap();
        assert_eq!((ok, attempts), (42, 2));

        // Non-FILE_GONE errors are not retried.
        let mut other_attempts = 0;
        let err = retry_if_file_gone::<i32>(|| {
            other_attempts += 1;
            Err(other("Something else went wrong."))
        })
        .unwrap_err();
        assert_eq!(other_attempts, 1);
        assert_eq!(err.message, "Something else went wrong.");
    }

    #[test]
    fn switch_back_forgets_sent_uploads() {
        let dir = tempfile::tempdir().unwrap();
        let (state, _) = crate::build_state(dir.path().join("config"), dir.path().join("data"), None);
        let j = Joined { token: "t".into(), device_id: "d".into(), library_name: "Workshop".into(), library_id: "lib-disc".into(), urls: vec!["https://workshop.local:8443".into()], ca_pem: "PEM".into() };
        switch_to(&state, &j).unwrap();
        SENT.lock().unwrap().push(Sent {
            library_id: "lib-disc".into(),
            path: std::path::PathBuf::from("/tmp/b.3mf"),
            size: 8,
            changed: None,
            at: std::time::Instant::now(),
            ticket: "upload:disc".into(),
        });
        assert!(SENT.lock().unwrap().iter().any(|s| s.ticket == "upload:disc"));
        switch_back(&state).unwrap();
        assert!(!SENT.lock().unwrap().iter().any(|s| s.ticket == "upload:disc"));
    }

    #[test]
    fn parts_fit_fetches_temp_project_locally_without_listing_or_backing_it_up() {
        let dir = tempfile::tempdir().unwrap();
        let (state, _) = crate::build_state(dir.path().join("config"), dir.path().join("data"), None);
        let j = Joined { token: "t".into(), device_id: "d".into(), library_name: "Workshop".into(), library_id: "lib-parts".into(), urls: vec!["https://workshop.local:8443".into()], ca_pem: "PEM".into() };
        switch_to(&state, &j).unwrap();

        let rel = "parts/0123456789abcdef0123456789abcdef.3mf";
        let slots = vec![PartSlot { color: "#FFFFFF".into(), material: "PLA".into(), name: "White PLA".into() }];
        let extruders = std::collections::HashMap::from([("body.stl".into(), 1)]);
        let fit = parts_fit(
            &state,
            "bin",
            &["body.stl".into()],
            Some([128.0, 128.0]),
            Some(spoolbook_vault::arrange::Bed { x: 256.0, y: 256.0, z: 256.0 }),
            false,
            "BL-P1S",
            "P1S",
            Some("p1"),
            &slots,
            &extruders,
            |cmd, args| {
                assert_eq!(cmd, "vault_parts_project");
                assert_eq!(args["send"], json!(true));
                assert_eq!(args["parts"], json!(["body.stl"]));
                assert_eq!(args["bed"], json!({ "x": 256.0, "y": 256.0, "z": 256.0 }));
                assert_eq!(args["round"], json!(false));
                Ok(json!({ "file": rel, "rebuilt": ["lid.step"], "plates": 2, "notes": ["Big part is bigger than P1S's bed."] }))
            },
            |got_rel, dest| {
                assert_eq!(got_rel, rel);
                std::fs::write(dest, b"parts-3mf-bytes").map_err(other)
            },
        )
        .unwrap();

        let src = std::path::Path::new(&fit.source);
        let out = std::path::Path::new(&fit.output);
        assert!(src.starts_with(dir.path().join("data")), "source must be local");
        assert!(out.starts_with(dir.path().join("data")), "output must be local");
        assert_eq!(src.file_name().and_then(|s| s.to_str()), Some("0123456789abcdef0123456789abcdef.3mf"));
        assert_eq!(out.file_name().and_then(|s| s.to_str()), Some("bin_bl-p1s.3mf"));
        assert_eq!(std::fs::read(src).unwrap(), b"parts-3mf-bytes");
        assert_eq!(fit.rebuilt, vec!["lid.step".to_string()]);
        assert_eq!(fit.plates, Some(2));
        assert_eq!(fit.notes, vec!["Big part is bigger than P1S's bed.".to_string()]);

        // Source must not appear in work::list or unsent.
        let (root, a) = copies_of(&state, "bin").unwrap();
        let listed = spoolbook_vault::work::list(&root, &a);
        assert!(!listed.iter().any(|w| w.file.contains("0123456789abcdef")));
        let pending = unsent(&state).unwrap();
        assert!(!pending.iter().any(|u| format!("{u:?}").contains("0123456789abcdef")));
    }

    #[test]
    fn parts_fit_rejects_older_hub_and_unexpected_paths() {
        let dir = tempfile::tempdir().unwrap();
        let (state, _) = crate::build_state(dir.path().join("config"), dir.path().join("data"), None);
        let j = Joined { token: "t".into(), device_id: "d".into(), library_name: "Workshop".into(), library_id: "lib-parts-err".into(), urls: vec!["https://workshop.local:8443".into()], ca_pem: "PEM".into() };
        switch_to(&state, &j).unwrap();

        // Older Hub without `file` field
        let err = parts_fit(
            &state,
            "bin",
            &["body.stl".into()],
            None,
            None,
            false,
            "BL-P1S",
            "P1S",
            None,
            &[],
            &std::collections::HashMap::new(),
            |_, _| Ok(json!({ "source": "/hub/path.3mf", "output": "/hub/out.3mf", "rebuilt": [] })),
            |_, _| panic!("must not fetch"),
        )
        .unwrap_err();
        assert_eq!(err.message, "Update SpoolBook on the Hub's computer first.");

        // Unexpected `file` path
        for bad in ["../evil.3mf", "parts/widget.3mf", "0123456789abcdef0123456789abcdef.3mf"] {
            let err = parts_fit(
                &state,
                "bin",
                &["body.stl".into()],
                None,
                None,
                false,
                "BL-P1S",
                "P1S",
                None,
                &[],
                &std::collections::HashMap::new(),
                |_, _| Ok(json!({ "file": bad, "rebuilt": [] })),
                |_, _| panic!("must not fetch"),
            )
            .unwrap_err();
            assert_eq!(err.message, "The Hub returned an unexpected project path.");
        }
    }
}
