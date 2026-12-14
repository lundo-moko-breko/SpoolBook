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
use spoolbook_scrying::{anycubic, bambu, moonraker, Job, Live, Route};

use crate::{AppState, CmdResult};

/// Answers this fresh are shared between viewers.
const FRESH: Duration = Duration::from_millis(1500);

#[derive(Default)]
struct Conn {
    host: String,
    /// Bambu: the open MQTT watch.
    watch: Option<bambu::Watch>,
    /// Anycubic LAN Mode: the open MQTT watch (status for `anycubic` routes, commands for any Anycubic printer).
    lan: Option<anycubic::Watch>,
    /// Whether the printer answers as an Anycubic in LAN Mode, and when that was last checked.
    lan_seen: Option<(Instant, bool)>,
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
    /// Bambu: the serial (from the route, else the network link).
    serial: Option<String>,
}

fn watched(state: &AppState) -> CmdResult<Vec<Watched>> {
    let lib = state.library.lock().unwrap();
    let Some(lib) = lib.as_ref() else { return Ok(Vec::new()) };
    let (records, _) = lib.list_records(RecordKind::Companion).map_err(crate::err)?;
    Ok(records
        .into_iter()
        .filter_map(|r| {
            let route: Route = serde_json::from_value(r.record.get("scrying")?.clone()).ok()?;
            if !matches!(route.kind.as_str(), "moonraker" | "bambu" | "anycubic") {
                return None;
            }
            let host = route.host.clone().filter(|h| !h.trim().is_empty()).or_else(|| r.record.pointer("/network/ip").and_then(Value::as_str).map(String::from));
            let serial = route.serial.clone().filter(|s| !s.trim().is_empty()).or_else(|| r.record.pointer("/network/serial").and_then(Value::as_str).map(String::from));
            Some(Watched {
                id: r.record.get("id")?.as_str()?.to_string(),
                nickname: r.record.get("nickname").and_then(Value::as_str).unwrap_or("").to_string(),
                route,
                host,
                serial,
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
    let live = if w.route.kind == "bambu" {
        match bambu_target(w, &host) {
            Err(e) => Live::offline(e),
            Ok(t) => {
                bambu_watch(&mut c, t).live(Duration::from_secs(6))
            }
        }
    } else if w.route.kind == "anycubic" {
        lan_watch(&mut c, &host).live(Duration::from_secs(8))
    } else {
        let client = moonraker::Client::new(&host);
        let Conn { objects, meta, .. } = &mut *c;
        let mut live = client.live(objects, meta);
        if live.online {
            // Rinkhals on an Anycubic printer: with LAN Mode on as well, printing and
            // control go through the printer's own LAN Mode; else through Moonraker.
            let on = lan_on(&mut c, &w.id, &host);
            live.control = Some(if on { "anycubic" } else { "moonraker" }.into());
            if on {
                // LAN Mode knows what Moonraker doesn't: the ACE's own sensors and dryer,
                // the fans it can set, what's left on tagged spools.
                let extra = lan_watch(&mut c, &host).live(Duration::ZERO);
                if extra.online {
                    add_lan(&mut live, extra);
                }
            }
        }
        live
    };
    let at = now_rfc3339();
    remember(&w.id, &live);
    c.last = Some((Instant::now(), live.clone(), at.clone()));
    LiveEntry { id: w.id.clone(), nickname: w.nickname.clone(), kind: w.route.kind.clone(), host: Some(host), live, at }
}

/// Folds LAN Mode's readings into a Moonraker reading of the same printer.
fn add_lan(live: &mut Live, lan: Live) {
    if !lan.fans.is_empty() {
        live.fans = lan.fans;
    }
    live.feeders = lan.feeders;
    // Moonraker on Rinkhals only knows jobs it saw by their temporary path; LAN Mode
    // names the job as it was sent (and the last one once it's done).
    if let Some(f) = lan.file.clone().or_else(|| lan.last_job.as_ref().map(|j| j.file.clone()).filter(|f| !f.is_empty())) {
        live.file = Some(f);
    }
    if lan.stage.is_some() {
        live.stage = lan.stage;
    }
    live.options = lan.options;
    for s in live.slots.iter_mut() {
        if let Some(x) = lan.slots.iter().find(|x| x.index == s.index) {
            if s.unit.is_none() {
                s.unit = x.unit.clone();
            }
            if s.remain_pct.is_none() {
                s.remain_pct = x.remain_pct;
            }
        }
    }
    if !live.temps.iter().any(|t| t.name == "chamber") {
        if let Some(t) = lan.temps.into_iter().find(|t| t.name == "chamber") {
            live.temps.push(t);
        }
    }
}

// ---- History: temperatures and progress over the last hour -----------------------

/// One look at a printer, for the history lines under the monitor's panels.
#[derive(Clone, Serialize)]
pub struct Sample {
    /// Milliseconds since 1970.
    pub t: i64,
    /// name → [actual, target or 0].
    pub temps: HashMap<String, [f64; 2]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub progress: Option<f64>,
}

const SAMPLE_EVERY: Duration = Duration::from_secs(10);
const KEEP: usize = 360;

type Trends = Mutex<HashMap<String, (Instant, std::collections::VecDeque<Sample>)>>;
fn trends() -> &'static Trends {
    static T: OnceLock<Trends> = OnceLock::new();
    T.get_or_init(|| Mutex::new(HashMap::new()))
}

fn remember(id: &str, live: &Live) {
    if !live.online {
        return;
    }
    let mut all = trends().lock().unwrap();
    let e = all.entry(id.to_string()).or_insert_with(|| (Instant::now() - SAMPLE_EVERY, Default::default()));
    if e.0.elapsed() < SAMPLE_EVERY {
        return;
    }
    e.0 = Instant::now();
    let t = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0);
    let busy = live.state == "printing" || live.state == "paused";
    e.1.push_back(Sample {
        t,
        temps: live.temps.iter().map(|x| (x.name.clone(), [x.actual, x.target.unwrap_or(0.0)])).collect(),
        progress: if busy { live.progress } else { None },
    });
    while e.1.len() > KEEP {
        e.1.pop_front();
    }
}

/// A printer's readings over the last hour (every 10 s while SpoolBook watches it).
pub fn trend_now(id: &str) -> Vec<Sample> {
    trends().lock().unwrap().get(id).map(|(_, v)| v.iter().cloned().collect()).unwrap_or_default()
}

#[tauri::command]
pub fn printer_trend(id: String) -> Vec<Sample> {
    trend_now(&id)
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

/// The Bambu watch for a printer, started (or restarted) as needed.
fn bambu_watch(c: &mut Conn, t: bambu::Target) -> &bambu::Watch {
    if c.watch.as_ref().is_none_or(|x| x.target() != &t || !x.alive()) {
        c.watch = Some(bambu::Watch::start(t));
    }
    c.watch.as_ref().unwrap()
}

/// The LAN Mode watch for a printer, started (or restarted) as needed.
fn lan_watch<'a>(c: &'a mut Conn, host: &str) -> &'a anycubic::Watch {
    if c.lan.as_ref().is_none_or(|x| x.host() != host || !x.alive()) {
        c.lan = Some(anycubic::Watch::start(host));
    }
    c.lan.as_ref().unwrap()
}

/// Whether a printer answers as an Anycubic in LAN Mode. Checked in the background
/// every few minutes, so a printer that isn't one costs nothing on each read.
fn lan_on(c: &mut Conn, id: &str, host: &str) -> bool {
    const AGAIN: Duration = Duration::from_secs(300);
    let known = c.lan_seen.map(|(_, on)| on).unwrap_or(false);
    if c.lan_seen.is_none_or(|(t, _)| t.elapsed() > AGAIN) {
        c.lan_seen = Some((Instant::now(), known));
        let (host, id) = (host.to_string(), id.to_string());
        std::thread::spawn(move || {
            let on = anycubic::discover(&host).map(|d| d.ctrl_type == "lan").unwrap_or(false);
            let c = conn(&id);
            let mut c = c.lock().unwrap();
            if c.host == host {
                c.lan_seen = Some((Instant::now(), on));
            }
        });
    }
    known
}

fn find(state: &AppState, id: &str) -> CmdResult<(Watched, String)> {
    let w = watched(state)?.into_iter().find(|w| w.id == id).ok_or("That printer has no live status set up.")?;
    let host = w.host.clone().ok_or("That printer has no address yet.")?;
    Ok((w, host))
}

/// A camera picture right now (data URL).
pub fn camera_now(state: &AppState, id: &str) -> CmdResult<String> {
    let (w, host) = find(state, id)?;
    if w.route.kind == "anycubic" {
        return Err(NO_LAN_CAMERA.into());
    }
    if w.route.kind == "bambu" {
        return bambu::snapshot(&bambu_target(&w, &host)?);
    }
    moonraker::Client::new(&host).snapshot()
}

/// A printer's live camera stream, for the Hub to pass on to phones.
pub fn camera_stream_open(state: &AppState, id: &str) -> CmdResult<(String, Box<dyn std::io::Read + Send>)> {
    let (w, host) = find(state, id)?;
    if w.route.kind == "anycubic" {
        return Err(NO_LAN_CAMERA.into());
    }
    if w.route.kind == "bambu" {
        return bambu::open_stream(&bambu_target(&w, &host)?);
    }
    moonraker::Client::new(&host).open_stream()
}

/// The picture the slicer put in the file being printed (data URL), if any.
pub fn thumbnail_now(state: &AppState, id: &str) -> CmdResult<Option<String>> {
    let (w, host) = find(state, id)?;
    if w.route.kind != "moonraker" {
        return Ok(None);
    }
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
    let (w, host) = find(state, id)?;
    if w.route.kind != "moonraker" {
        return Ok(Vec::new());
    }
    moonraker::Client::new(&host).history(limit.clamp(1, 50))
}

/// Tries an address before it's saved: what the printer says, or why not.
pub fn test_now(kind: &str, host: &str) -> CmdResult<Live> {
    if kind == "anycubic" {
        if host.trim().is_empty() {
            return Err("Type the printer's address first.".into());
        }
        return anycubic::test(host.trim());
    }
    if kind != "moonraker" {
        return Err("Use the Bambu test for Bambu printers.".into());
    }
    if host.trim().is_empty() {
        return Err("Type the printer's address first.".into());
    }
    let (mut o, mut m) = (None, None);
    Ok(moonraker::Client::new(host).live(&mut o, &mut m))
}

// ---- Bambu: access code in the keychain, serial and certificate on the route ----

fn code_entry(printer_id: &str) -> CmdResult<keyring::Entry> {
    keyring::Entry::new(crate::KEYCHAIN_SERVICE, &format!("bambu-{printer_id}")).map_err(|e| format!("Keychain: {e}"))
}

fn bambu_code(printer_id: &str) -> Option<String> {
    code_entry(printer_id).ok()?.get_password().ok().filter(|c| !c.trim().is_empty())
}

fn bambu_target(w: &Watched, host: &str) -> CmdResult<bambu::Target> {
    let serial = w.serial.clone().ok_or("No serial number yet. Add it in the printer's Live status settings.")?;
    let code = bambu_code(&w.id).ok_or("No access code yet. Add it in the printer's Live status settings.")?;
    Ok(bambu::Target { host: host.to_string(), serial, code, pin: w.route.pin.clone() })
}

/// What a Bambu test found: the status, and the certificate to trust from now on.
#[derive(Serialize)]
pub struct BambuTest {
    live: Live,
    pin: String,
}

/// Tries a Bambu printer before its settings are saved. The code given here, or
/// else the one already in the keychain for `id`, is used; nothing is stored.
pub fn bambu_test_now(id: Option<&str>, host: &str, serial: &str, code: Option<&str>) -> CmdResult<BambuTest> {
    if host.trim().is_empty() || serial.trim().is_empty() {
        return Err("Type the printer's address and serial number first.".into());
    }
    let code = code.map(str::to_string).filter(|c| !c.trim().is_empty()).or_else(|| id.and_then(bambu_code)).ok_or("Type the access code from the printer's screen.")?;
    let (live, pin) = bambu::test(&bambu::Target { host: host.trim().into(), serial: serial.trim().into(), code, pin: None })?;
    Ok(BambuTest { live, pin })
}

#[tauri::command]
pub async fn printer_bambu_test(id: Option<String>, host: String, serial: String, code: Option<String>) -> CmdResult<BambuTest> {
    tauri::async_runtime::spawn_blocking(move || bambu_test_now(id.as_deref(), &host, &serial, code.as_deref())).await.map_err(|e| e.to_string())?
}

/// Saves (or with an empty code, forgets) a Bambu printer's access code in the keychain.
/// Desktop only: phones never send or see it.
#[tauri::command]
pub fn printer_bambu_code(id: String, code: String) -> CmdResult<bool> {
    let e = code_entry(&id)?;
    if code.trim().is_empty() {
        let _ = e.delete_credential();
        return Ok(false);
    }
    e.set_password(code.trim()).map_err(|e| format!("Couldn't save the access code in the keychain: {e}"))?;
    if let Some(c) = conns().lock().unwrap().get(&id) {
        c.lock().unwrap().watch = None;
    }
    Ok(true)
}

/// Whether a Bambu printer has an access code saved (never the code itself).
#[tauri::command]
pub fn printer_bambu_has_code(id: String) -> bool {
    bambu_code(&id).is_some()
}

#[derive(Deserialize)]
pub struct LightArgs {
    pub id: String,
    pub on: bool,
}

#[derive(Deserialize)]
pub struct JobArgs {
    pub id: String,
    pub action: String,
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
    let (w, host) = find(state, id)?;
    if w.route.kind == "bambu" {
        let t = bambu_target(&w, &host)?;
        let c = conn(id);
        let mut c = c.lock().unwrap();
        let on = bambu::set_light(bambu_watch(&mut c, t), on)?;
        c.last = None;
        return Ok(on);
    }
    if w.route.kind == "anycubic" {
        let c = conn(id);
        let mut c = c.lock().unwrap();
        return anycubic::set_light(lan_watch(&mut c, &host), on);
    }
    moonraker::Client::new(&host).set_light(on)
}

const NO_LAN_CAMERA: &str = "Anycubic LAN Mode sends its camera as a video stream SpoolBook can't show yet. With Rinkhals, use its Moonraker route for the camera.";

/// How SpoolBook controls a printer: its LAN Mode, or Moonraker.
enum Control {
    Lan(Arc<Mutex<Conn>>, String),
    Bambu(Arc<Mutex<Conn>>, bambu::Target),
    Moonraker(String),
}

fn control(state: &AppState, id: &str) -> CmdResult<Control> {
    let (w, host) = find(state, id)?;
    match w.route.kind.as_str() {
        "anycubic" => Ok(Control::Lan(conn(id), host)),
        "moonraker" => {
            let c = conn(id);
            let seen = c.lock().unwrap().lan_seen.map(|(_, on)| on);
            let on = match seen {
                Some(on) => on,
                None => anycubic::discover(&host).map(|d| d.ctrl_type == "lan").unwrap_or(false),
            };
            Ok(if on { Control::Lan(c, host) } else { Control::Moonraker(host) })
        }
        "bambu" => Ok(Control::Bambu(conn(id), bambu_target(&w, &host)?)),
        _ => Err("SpoolBook can't control this printer yet.".into()),
    }
}

/// Pause, resume or stop the print on a printer. The app asks first.
pub fn job_now(state: &AppState, id: &str, action: &str) -> CmdResult<bool> {
    match control(state, id)? {
        Control::Lan(c, host) => {
            let mut c = c.lock().unwrap();
            anycubic::job(lan_watch(&mut c, &host), action)?;
            c.last = None;
        }
        Control::Moonraker(host) => moonraker::Client::new(&host).job(action)?,
        Control::Bambu(c, t) => {
            let mut c = c.lock().unwrap();
            bambu::job(bambu_watch(&mut c, t), action)?;
            c.last = None;
        }
    }
    Ok(true)
}

/// Sets a fan's speed. The print's own G-code can change it again.
pub fn fan_now(state: &AppState, id: &str, fan: &str, pct: u32) -> CmdResult<bool> {
    match control(state, id)? {
        Control::Lan(c, host) => {
            let mut c = c.lock().unwrap();
            anycubic::set_fan(lan_watch(&mut c, &host), fan, pct)?;
            c.last = None;
        }
        Control::Moonraker(host) => moonraker::Client::new(&host).set_fan(fan, pct)?,
        Control::Bambu(..) => return Err("Setting fans on Bambu printers from SpoolBook isn't built yet.".into()),
    }
    Ok(true)
}

/// Starts or stops a filament unit's dryer (Anycubic ACE).
pub fn dry_now(state: &AppState, a: &DryBoxArgs) -> CmdResult<bool> {
    let Control::Lan(c, host) = control(state, &a.id)? else {
        return Err("Drying from SpoolBook needs the printer's LAN Mode.".into());
    };
    let mut c = c.lock().unwrap();
    anycubic::dry(lan_watch(&mut c, &host), a.unit, a.on, a.temp.unwrap_or(45).clamp(35, 70), a.minutes.unwrap_or(240).clamp(30, 24 * 60))?;
    c.last = None;
    Ok(true)
}

#[derive(Deserialize)]
pub struct FanArgs {
    pub id: String,
    pub fan: String,
    pub pct: u32,
}

#[derive(Deserialize)]
pub struct DryBoxArgs {
    pub id: String,
    /// The unit's number, from 0.
    pub unit: u32,
    pub on: bool,
    #[serde(default)]
    pub temp: Option<u32>,
    #[serde(default)]
    pub minutes: Option<u32>,
}

#[tauri::command]
pub async fn printer_fan(app: tauri::AppHandle, args: FanArgs) -> CmdResult<bool> {
    use tauri::Manager;
    tauri::async_runtime::spawn_blocking(move || fan_now(&app.state::<AppState>(), &args.id, &args.fan, args.pct)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn printer_dry(app: tauri::AppHandle, args: DryBoxArgs) -> CmdResult<bool> {
    use tauri::Manager;
    tauri::async_runtime::spawn_blocking(move || dry_now(&app.state::<AppState>(), &args)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn printer_job(app: tauri::AppHandle, id: String, action: String) -> CmdResult<bool> {
    use tauri::Manager;
    tauri::async_runtime::spawn_blocking(move || job_now(&app.state::<AppState>(), &id, &action)).await.map_err(|e| e.to_string())?
}

// ---- Printing a sliced file ----------------------------------------------------

/// What a sliced file needs, for the Start print card.
#[derive(Serialize)]
pub struct PrintFile {
    pub name: String,
    pub size: u64,
    #[serde(flatten)]
    pub info: spoolbook_slicers::sliced::SlicedInfo,
}

fn read_print_file(path: &str) -> CmdResult<(String, Vec<u8>)> {
    let p = std::path::Path::new(path);
    let name = p.file_name().and_then(|n| n.to_str()).ok_or("That isn't a file.")?.to_string();
    let meta = std::fs::metadata(p).map_err(|e| format!("Couldn't read the file: {e}"))?;
    if meta.len() > 1 << 30 {
        return Err("That file is over 1 GB.".into());
    }
    Ok((name, std::fs::read(p).map_err(|e| format!("Couldn't read the file: {e}"))?))
}

#[tauri::command]
pub async fn printer_print_info(path: String) -> CmdResult<PrintFile> {
    tauri::async_runtime::spawn_blocking(move || {
        let (name, bytes) = read_print_file(&path)?;
        let info = spoolbook_slicers::sliced::read_sliced(&name, &bytes)?;
        Ok(PrintFile { name, size: bytes.len() as u64, info })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[derive(Deserialize)]
pub struct StartArgs {
    pub id: String,
    /// The sliced file on this computer. Left out for a file a slicer sent (it waits in the bridge folder).
    #[serde(default)]
    pub path: String,
    /// Which plate of a .gcode.3mf to print, when the slicer said.
    #[serde(default)]
    pub plate: Option<u32>,
    pub map: Vec<anycubic::SlotMap>,
    /// Timelapse, AI detection and the calibration choices (bed leveling, resonance, flow).
    #[serde(flatten)]
    pub opts: anycubic::StartOptions,
    /// The name the job gets on the printer (keeps the file's ending).
    #[serde(default)]
    pub name: Option<String>,
    /// Run the ACE dryer during the print: °C and minutes, on each box in use.
    #[serde(default)]
    pub dry: Option<DryArgs>,
}

#[derive(Deserialize)]
pub struct DryArgs {
    pub temp: u32,
    pub minutes: u32,
}

/// Hands the file to the printer and starts it with the chosen slots.
pub fn print_start_now(state: &AppState, a: StartArgs) -> CmdResult<bool> {
    if a.map.is_empty() {
        return Err("Choose a slot for each filament first.".into());
    }
    let (name, bytes) = read_print_file(&a.path)?;
    let info = spoolbook_slicers::sliced::read_sliced(&name, &bytes)?;
    let c = match control(state, &a.id)? {
        Control::Lan(c, host) => (c, host),
        Control::Bambu(c, t) => return bambu_print(c, t, &a, &name, &bytes, a.plate.or(info.plate).unwrap_or(1)),
        Control::Moonraker(_) => return Err("Printing from SpoolBook needs the printer's LAN Mode for now (Anycubic: Settings › Network › LAN Mode). Moonraker printing comes later.".into()),
    };
    let (c, host) = c;
    let ending = if name.to_ascii_lowercase().ends_with(".gcode.3mf") { ".gcode.3mf" } else { ".gcode" };
    let name = match a.name.as_deref().map(str::trim).filter(|n| !n.is_empty()) {
        Some(n) => {
            let n = n.trim_end_matches(".3mf").trim_end_matches(".gcode");
            crate::handoff::safe_name(&format!("{n}{ending}"))
        }
        None => crate::handoff::safe_name(&name),
    };
    let md5 = anycubic::md5_of(&bytes);
    let size = bytes.len() as u64;
    let url = crate::handoff::serve_once(bytes, &name, &host)?;
    let mut c = c.lock().unwrap();
    let w = lan_watch(&mut c, &host);
    let calibration_taken = anycubic::start(w, &url, &md5, size, &name, &a.map, &a.opts)?;
    let mut dry_problem = None;
    if let Some(d) = &a.dry {
        let mut boxes: Vec<u32> = a.map.iter().map(|m| m.slot / 4).collect();
        boxes.sort_unstable();
        boxes.dedup();
        for b in boxes {
            if let Err(e) = anycubic::dry(w, b, true, d.temp.clamp(35, 70), d.minutes.clamp(30, 24 * 60)) {
                dry_problem = Some(e);
            }
        }
    }
    c.last = None;
    if let Some(e) = dry_problem {
        return Err(format!("The print started, but the dryer didn't: {e}"));
    }
    // false = started, but without the calibration choices (the printer refused them).
    Ok(calibration_taken)
}

/// Bambu: the file goes to the printer's storage, then starts with its slots mapped to trays.
fn bambu_print(c: Arc<Mutex<Conn>>, t: bambu::Target, a: &StartArgs, name: &str, bytes: &[u8], plate: u32) -> CmdResult<bool> {
    if !name.to_ascii_lowercase().ends_with(".3mf") {
        return Err("Bambu printers take a sliced .gcode.3mf. In Bambu Studio or Orca, use Export plate sliced file.".into());
    }
    let file = bambu::storage_name(a.name.as_deref().map(str::trim).filter(|n| !n.is_empty()).unwrap_or(name));
    let mut c = c.lock().unwrap();
    let w = bambu_watch(&mut c, t);
    let live = w.live(Duration::from_secs(6));
    // The external spool holder is tray 254; AMS slots are unit × 4 + slot.
    let map: Vec<(u32, i32)> = a
        .map
        .iter()
        .map(|m| {
            let ext = live.slots.iter().any(|s| s.index == m.slot && s.unit.as_deref() == Some("External spool"));
            (m.paint_index, if ext { 254 } else { m.slot as i32 })
        })
        .collect();
    let o = bambu::PrintOptions {
        bed_leveling: a.opts.auto_leveling.unwrap_or(true),
        flow_calibration: a.opts.flow_calibration.unwrap_or(false),
        vibration_calibration: a.opts.vibration_compensation.unwrap_or(false),
        timelapse: a.opts.timelapse,
    };
    bambu::print(w, &file, bytes, plate, &map, &o)?;
    c.last = None;
    Ok(true)
}

// ---- files sent by a slicer (the Hub's slicer bridge) -----------------------

/// Where a slicer's file waits for printer `id`: `<app folder>/bridge/<id>/`.
fn bridge_dir(state: &AppState, id: &str) -> CmdResult<std::path::PathBuf> {
    if id.is_empty() || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        return Err("That isn't a printer id.".into());
    }
    Ok(state.settings_path.parent().map(std::path::Path::to_path_buf).unwrap_or_default().join("bridge").join(id))
}

/// What the slicer said about the waiting file.
#[derive(Deserialize, Serialize, Clone)]
struct BridgeMeta {
    name: String,
    #[serde(default)]
    print: bool,
    #[serde(default)]
    plate: Option<u32>,
    #[serde(default)]
    from: Option<String>,
    #[serde(default)]
    at: Option<String>,
}

/// A file a slicer sent, waiting for someone to start it.
#[derive(Serialize)]
pub struct Pending {
    #[serde(flatten)]
    meta: BridgeMeta,
    file: PrintFile,
}

fn bridge_meta(state: &AppState, id: &str) -> CmdResult<Option<(BridgeMeta, std::path::PathBuf)>> {
    let dir = bridge_dir(state, id)?;
    let Ok(bytes) = std::fs::read(dir.join("pending.json")) else { return Ok(None) };
    let meta: BridgeMeta = serde_json::from_slice(&bytes).map_err(|e| format!("The waiting file's note is damaged: {e}"))?;
    let path = dir.join(&meta.name);
    Ok(path.is_file().then_some((meta, path)))
}

pub fn bridge_pending_now(state: &AppState, id: &str) -> CmdResult<Option<Pending>> {
    let Some((meta, path)) = bridge_meta(state, id)? else { return Ok(None) };
    let (name, bytes) = read_print_file(&path.to_string_lossy())?;
    let mut info = spoolbook_slicers::sliced::read_sliced(&name, &bytes)?;
    if meta.plate.is_some() {
        info.plate = meta.plate;
    }
    Ok(Some(Pending { meta, file: PrintFile { name, size: bytes.len() as u64, info } }))
}

pub fn bridge_discard_now(state: &AppState, id: &str) -> CmdResult<bool> {
    let dir = bridge_dir(state, id)?;
    if dir.is_dir() {
        std::fs::remove_dir_all(&dir).map_err(|e| format!("Couldn't remove the waiting file: {e}"))?;
    }
    Ok(true)
}

/// Starts the file a slicer sent, with the choices from the Start print card. It's removed once the printer has it.
pub fn bridge_start_now(state: &AppState, mut a: StartArgs) -> CmdResult<bool> {
    let (meta, path) = bridge_meta(state, &a.id)?.ok_or("Nothing is waiting for this printer. Send the file from the slicer again.")?;
    a.path = path.to_string_lossy().into_owned();
    a.plate = a.plate.or(meta.plate);
    let id = a.id.clone();
    match print_start_now(state, a) {
        Ok(v) => {
            let _ = bridge_discard_now(state, &id);
            Ok(v)
        }
        // The print is going even though a later step (the dryer) failed.
        Err(e) if e.starts_with("The print started") => {
            let _ = bridge_discard_now(state, &id);
            Err(e)
        }
        Err(e) => Err(e),
    }
}

#[tauri::command]
pub async fn printer_bridge_pending(app: tauri::AppHandle, id: String) -> CmdResult<Option<Pending>> {
    use tauri::Manager;
    tauri::async_runtime::spawn_blocking(move || bridge_pending_now(&app.state::<AppState>(), &id)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn printer_bridge_start(app: tauri::AppHandle, args: StartArgs) -> CmdResult<bool> {
    use tauri::Manager;
    tauri::async_runtime::spawn_blocking(move || bridge_start_now(&app.state::<AppState>(), args)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn printer_bridge_discard(app: tauri::AppHandle, id: String) -> CmdResult<bool> {
    use tauri::Manager;
    bridge_discard_now(&app.state::<AppState>(), &id)
}

#[tauri::command]
pub async fn printer_print_start(app: tauri::AppHandle, args: StartArgs) -> CmdResult<bool> {
    use tauri::Manager;
    tauri::async_runtime::spawn_blocking(move || print_start_now(&app.state::<AppState>(), args)).await.map_err(|e| e.to_string())?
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
        "printer_job" => serde_json::from_value::<JobArgs>(args).map_err(parse).and_then(|a| job_now(state, &a.id, &a.action)).map(Value::Bool),
        "printer_trend" => serde_json::from_value::<IdArgs>(args).map_err(parse).and_then(|a| to(serde_json::to_value(trend_now(&a.id)))),
        "printer_fan" => serde_json::from_value::<FanArgs>(args.get("args").cloned().unwrap_or(args)).map_err(parse).and_then(|a| fan_now(state, &a.id, &a.fan, a.pct)).map(Value::Bool),
        "printer_bridge_pending" => serde_json::from_value::<IdArgs>(args).map_err(parse).and_then(|a| bridge_pending_now(state, &a.id)).and_then(|v| to(serde_json::to_value(v))),
        "printer_bridge_start" => serde_json::from_value::<StartArgs>(args.get("args").cloned().unwrap_or(args)).map_err(parse).and_then(|a| bridge_start_now(state, a)).map(Value::Bool),
        "printer_bridge_discard" => serde_json::from_value::<IdArgs>(args).map_err(parse).and_then(|a| bridge_discard_now(state, &a.id)).map(Value::Bool),
        // The Hub's note that a slicer sent a file: it waits, nothing starts.
        "printer_bridge_received" => Ok(Value::Null),
        "printer_dry" => serde_json::from_value::<DryBoxArgs>(args.get("args").cloned().unwrap_or(args)).map_err(parse).and_then(|a| dry_now(state, &a)).map(Value::Bool),
        _ => return None,
    })
}
