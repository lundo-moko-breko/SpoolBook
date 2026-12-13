//! Scrying: live printer status (spec §6). The app (and so the Hub, for
//! phones) reads each printer that has a `scrying` route; phones and other
//! computers never talk to printers themselves. Read-only.
//!
//! Printers are only asked while someone is looking: each call reads every
//! watched printer at once, and answers younger than a moment are shared, so
//! a phone and the desktop watching together don't double the traffic.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use spoolbook_core::library::{now_rfc3339, RecordKind};
use spoolbook_scrying::{moonraker, Job, Live, Route};

use crate::{AppState, CmdResult};

/// Answers this fresh are shared between viewers.
const FRESH: Duration = Duration::from_millis(1500);

#[derive(Default)]
struct Conn {
    host: String,
    objects: Option<moonraker::Objects>,
    meta: Option<(String, Value)>,
    last: Option<(Instant, Live, String)>,
    thumb: Option<(String, Option<String>)>,
}

type Conns = Mutex<HashMap<String, Arc<Mutex<Conn>>>>;

fn conns() -> &'static Conns {
    static C: OnceLock<Conns> = OnceLock::new();
    C.get_or_init(Default::default)
}

fn conn(id: &str) -> Arc<Mutex<Conn>> {
    conns().lock().unwrap().entry(id.to_string()).or_default().clone()
}

/// A printer that has a live route, from its record.
#[derive(Debug, Clone)]
struct Watched {
    id: String,
    nickname: String,
    route: Route,
    host: Option<String>,
}

fn watched(state: &AppState) -> CmdResult<Vec<Watched>> {
    let lib = state.library.lock().unwrap();
    let Some(lib) = lib.as_ref() else { return Ok(Vec::new()) };
    let (records, _) = lib.list_records(RecordKind::Companion).map_err(crate::err)?;
    Ok(records
        .into_iter()
        .filter_map(|r| {
            let route: Route = serde_json::from_value(r.record.get("scrying")?.clone()).ok()?;
            if route.kind != "moonraker" {
                return None;
            }
            let host = route.host.clone().filter(|h| !h.trim().is_empty()).or_else(|| r.record.pointer("/network/ip").and_then(Value::as_str).map(String::from));
            Some(Watched {
                id: r.record.get("id")?.as_str()?.to_string(),
                nickname: r.record.get("nickname").and_then(Value::as_str).unwrap_or("").to_string(),
                route,
                host,
            })
        })
        .collect())
}

#[derive(Debug, Clone, Serialize)]
pub struct LiveEntry {
    /// The printer record's id.
    pub id: String,
    pub nickname: String,
    pub kind: String,
    pub host: Option<String>,
    pub live: Live,
    /// When the printer was read (UTC).
    pub at: String,
}

fn read_one(w: &Watched) -> LiveEntry {
    let Some(host) = w.host.clone() else {
        return LiveEntry {
            id: w.id.clone(),
            nickname: w.nickname.clone(),
            kind: w.route.kind.clone(),
            host: None,
            live: Live::offline("No address yet. Add it in the printer's Live status settings, or link it in Find on my network."),
            at: now_rfc3339(),
        };
    };
    let c = conn(&w.id);
    let mut c = c.lock().unwrap();
    if c.host != host {
        *c = Conn { host: host.clone(), ..Default::default() };
    }
    if let Some((t, live, at)) = &c.last {
        if t.elapsed() < FRESH {
            return LiveEntry { id: w.id.clone(), nickname: w.nickname.clone(), kind: w.route.kind.clone(), host: Some(host), live: live.clone(), at: at.clone() };
        }
    }
    let client = moonraker::Client::new(&host);
    let Conn { objects, meta, .. } = &mut *c;
    let live = client.live(objects, meta);
    let at = now_rfc3339();
    c.last = Some((Instant::now(), live.clone(), at.clone()));
    LiveEntry { id: w.id.clone(), nickname: w.nickname.clone(), kind: w.route.kind.clone(), host: Some(host), live, at }
}

/// Every printer with a live route, read now (all at once).
pub fn live_now(state: &AppState) -> CmdResult<Vec<LiveEntry>> {
    let list = watched(state)?;
    let out: Vec<LiveEntry> = std::thread::scope(|s| {
        let handles: Vec<_> = list.iter().map(|w| s.spawn(move || read_one(w))).collect();
        handles.into_iter().map(|h| h.join().unwrap()).collect()
    });
    Ok(out)
}

fn find(state: &AppState, id: &str) -> CmdResult<(Watched, String)> {
    let w = watched(state)?.into_iter().find(|w| w.id == id).ok_or("That printer has no live status set up.")?;
    let host = w.host.clone().ok_or("That printer has no address yet.")?;
    Ok((w, host))
}

/// A camera picture right now (data URL).
pub fn camera_now(state: &AppState, id: &str) -> CmdResult<String> {
    let (_, host) = find(state, id)?;
    moonraker::Client::new(&host).snapshot()
}

/// A printer's live camera stream, for the Hub to pass on to phones.
pub fn camera_stream_open(state: &AppState, id: &str) -> CmdResult<(String, Box<dyn std::io::Read + Send>)> {
    let (_, host) = find(state, id)?;
    moonraker::Client::new(&host).open_stream()
}

/// The picture the slicer put in the file being printed (data URL), if any.
pub fn thumbnail_now(state: &AppState, id: &str) -> CmdResult<Option<String>> {
    let (w, host) = find(state, id)?;
    let file = read_one(&w).live.file;
    let Some(file) = file else { return Ok(None) };
    let c = conn(id);
    if let Some((f, t)) = &c.lock().unwrap().thumb {
        if *f == file {
            return Ok(t.clone());
        }
    }
    let t = moonraker::Client::new(&host).thumbnail(&file).unwrap_or(None);
    c.lock().unwrap().thumb = Some((file, t.clone()));
    Ok(t)
}

pub fn history_now(state: &AppState, id: &str, limit: u32) -> CmdResult<Vec<Job>> {
    let (_, host) = find(state, id)?;
    moonraker::Client::new(&host).history(limit.clamp(1, 50))
}

/// Tries an address before it's saved: what the printer says, or why not.
pub fn test_now(kind: &str, host: &str) -> CmdResult<Live> {
    if kind != "moonraker" {
        return Err("Only Klipper (Moonraker) printers can be read so far.".into());
    }
    if host.trim().is_empty() {
        return Err("Type the printer's address first.".into());
    }
    let (mut o, mut m) = (None, None);
    Ok(moonraker::Client::new(host).live(&mut o, &mut m))
}

#[derive(Deserialize)]
pub struct LightArgs {
    pub id: String,
    pub on: bool,
}

#[derive(Deserialize)]
pub struct IdArgs {
    pub id: String,
    #[serde(default)]
    pub limit: Option<u32>,
}

#[tauri::command]
pub async fn printers_live(app: tauri::AppHandle) -> CmdResult<Vec<LiveEntry>> {
    use tauri::Manager;
    tauri::async_runtime::spawn_blocking(move || live_now(&app.state::<AppState>())).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn printer_camera(app: tauri::AppHandle, id: String) -> CmdResult<String> {
    use tauri::Manager;
    tauri::async_runtime::spawn_blocking(move || camera_now(&app.state::<AppState>(), &id)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn printer_thumbnail(app: tauri::AppHandle, id: String) -> CmdResult<Option<String>> {
    use tauri::Manager;
    tauri::async_runtime::spawn_blocking(move || thumbnail_now(&app.state::<AppState>(), &id)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn printer_history(app: tauri::AppHandle, id: String, limit: Option<u32>) -> CmdResult<Vec<Job>> {
    use tauri::Manager;
    tauri::async_runtime::spawn_blocking(move || history_now(&app.state::<AppState>(), &id, limit.unwrap_or(10))).await.map_err(|e| e.to_string())?
}

/// Switches a printer's light (Moonraker power device).
pub fn light_now(state: &AppState, id: &str, on: bool) -> CmdResult<bool> {
    let (_, host) = find(state, id)?;
    moonraker::Client::new(&host).set_light(on)
}

#[tauri::command]
pub async fn printer_light(app: tauri::AppHandle, id: String, on: bool) -> CmdResult<bool> {
    use tauri::Manager;
    tauri::async_runtime::spawn_blocking(move || light_now(&app.state::<AppState>(), &id, on)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn printer_test(kind: String, host: String) -> CmdResult<Live> {
    tauri::async_runtime::spawn_blocking(move || test_now(&kind, &host)).await.map_err(|e| e.to_string())?
}

/// For the Hub's dispatch: the same commands for phones.
pub fn dispatch(state: &AppState, cmd: &str, args: Value) -> Option<CmdResult<Value>> {
    let parse = |e: serde_json::Error| format!("Bad request: {e}");
    let to = |v: Result<Value, serde_json::Error>| v.map_err(crate::err);
    Some(match cmd {
        "printers_live" => live_now(state).and_then(|v| to(serde_json::to_value(v))),
        "printer_camera" => serde_json::from_value::<IdArgs>(args).map_err(parse).and_then(|a| camera_now(state, &a.id)).map(Value::String),
        "printer_thumbnail" => serde_json::from_value::<IdArgs>(args).map_err(parse).and_then(|a| thumbnail_now(state, &a.id)).and_then(|v| to(serde_json::to_value(v))),
        "printer_history" => serde_json::from_value::<IdArgs>(args).map_err(parse).and_then(|a| history_now(state, &a.id, a.limit.unwrap_or(10))).and_then(|v| to(serde_json::to_value(v))),
        "printer_light" => serde_json::from_value::<LightArgs>(args).map_err(parse).and_then(|a| light_now(state, &a.id, a.on)).map(Value::Bool),
        _ => return None,
    })
}
