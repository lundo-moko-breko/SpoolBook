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
use serde_json::Value;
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

/// One call to the Hub: the only way pages reach it.
#[tauri::command]
pub(crate) async fn hub_link_call(state: State<'_, Arc<AppState>>, cmd: String, args: Option<Value>) -> Reply<Value> {
    off(&state, move |s| {
        let args = args.filter(|a| !a.is_null()).unwrap_or_else(|| serde_json::json!({}));
        if let Some((_, key)) = spoolbook_hub::FILE_COMMANDS.iter().find(|(c, _)| *c == cmd) {
            return match with_files(s, &cmd, key, args.clone()) {
                // The Hub restarted since: it refused before doing anything.
                Err(e) if e.message == spoolbook_hub::FILE_GONE => {
                    SENT.lock().unwrap().clear();
                    with_files(s, &cmd, key, args)
                }
                r => r,
            };
        }
        ask(s, call_time(&cmd), |a, urls, token| link::call(a, urls, token, &cmd, &args))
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
            *v = Value::String(ticket);
            Ok(())
        };
        match at.get_mut(key) {
            Some(Value::Array(all)) => all.iter_mut().try_for_each(&mut one)?,
            Some(v) => one(v)?,
            None => return Err(other("Choose a file first.")),
        }
        link::call(a, urls, token, cmd, &args)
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
}
