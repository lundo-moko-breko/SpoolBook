//! Watching printer cameras for failed prints (spec §6c, "Watching for
//! failures"). Off until someone turns it on. One computer watches: the Hub's,
//! or the one named in the setting. Every other computer and phone reads what
//! it found from the library.
//!
//! Library files:
//! - `settings/camera-watch.json`: the switch, which computer watches, how often.
//! - `companions/<id>.json` → `watch`: per printer on/off, sensitivity, "Pause when sure".
//! - `watching/runner.json`: the watching computer's state (model download, speed).
//! - `watching/printers/<id>.json`: each printer's state, open alert and recent alerts.
//! - `watching/frames/<id>/<alert>.jpg`: the picture behind each alert.
//! - `watching/feedback/<alert>.json`: what someone did about an alert (any computer).
//! - `watching/false-alarms/`: pictures marked "Not a problem", kept here to tune on later.
//! - `watching/plates/<id>/<plate>.jpg`: empty-plate pictures, one per plate.
//! - `notices/camera-<printer>-<alert>.json`: the notification (spec §6g).
//!
//! The model (about 200 MB) lives in the watching computer's own app folder,
//! never in the library.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use spoolbook_core::library::{now_rfc3339, to_pretty, RecordKind, StoredRecord};
use spoolbook_core::store::Expect;
use spoolbook_watch::{download, model, plate, rules, Area, CameraLevel, Detection, Detector, PrintScore, Sensitivity, Verdict, OBICO_MODEL};

use crate::{err, AppState, CmdResult};

const SETTING_ID: &str = "camera-watch";
const RUNNER: &str = "watching/runner.json";
/// Recent levels kept per printer for the little line on the settings page.
const RECENT: usize = 60;
const KEEP_ALERTS: usize = 50;
/// A printer's state is written at least this often while it prints, so other
/// computers can tell watching is alive.
const BEAT: Duration = Duration::from_secs(20);

// ---- settings --------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WatchSettings {
    #[serde(default = "setting_id")]
    pub id: String,
    #[serde(default)]
    pub on: bool,
    /// The device that watches. Unset: the Hub's computer.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub runs_on: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub runs_on_name: Option<String>,
    /// Seconds between pictures of each printer.
    #[serde(default = "ten")]
    pub every_secs: u32,
    /// Used for printers without their own.
    #[serde(default)]
    pub sensitivity: Sensitivity,
    /// Compare with the empty-plate picture before each print started from SpoolBook.
    #[serde(default = "yes")]
    pub plate_check: bool,
    /// Save a finished-print picture to the library when a print ends.
    #[serde(default = "yes")]
    pub finished_picture: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub updated_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub updated_by: Option<String>,
}
fn setting_id() -> String {
    SETTING_ID.into()
}
fn yes() -> bool {
    true
}
fn ten() -> u32 {
    10
}
impl Default for WatchSettings {
    fn default() -> Self {
        WatchSettings { id: setting_id(), on: false, runs_on: None, runs_on_name: None, every_secs: 10, sensitivity: Sensitivity::Normal, plate_check: true, finished_picture: true, updated_at: None, updated_by: None }
    }
}

/// A printer's own watching choices (`watch` in its record).
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct PrinterWatch {
    /// Unset: watched whenever watching is on and it has a camera.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub on: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sensitivity: Option<Sensitivity>,
    /// Pause the print when the watcher is sure (1.75× the warning level). Off unless turned on.
    #[serde(default)]
    pub pause_when_sure: bool,
    /// The part of the picture to watch (the plate), as fractions. Unset: all of it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub area: Option<Area>,
}

fn load_settings(state: &AppState) -> CmdResult<(WatchSettings, Option<StoredRecord>)> {
    let lib = state.library.read().unwrap();
    let lib = lib.as_ref().ok_or("Pick a library folder first.")?;
    let (recs, _) = lib.list_records(RecordKind::Setting).map_err(err)?;
    let rec = recs.into_iter().find(|r| r.record.get("id").and_then(Value::as_str) == Some(SETTING_ID));
    let s = rec.as_ref().and_then(|r| serde_json::from_value(r.record.clone()).ok()).unwrap_or_default();
    Ok((s, rec))
}

fn save_settings(state: &AppState, s: &WatchSettings, old: Option<&StoredRecord>) -> CmdResult<()> {
    let mut v = serde_json::to_value(s).map_err(err)?;
    if let Some(o) = v.as_object_mut() {
        o.remove("updated_at");
        o.remove("updated_by");
    }
    crate::vault::save(state, RecordKind::Setting, v, old)?;
    mem().lock().unwrap().settings = None;
    Ok(())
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

/// The device that watches: the one named, else the Hub's.
fn runner_device(state: &AppState, s: &WatchSettings) -> Option<String> {
    s.runs_on.clone().or_else(|| hub_host(state).map(|(d, _)| d))
}

/// The device that owns the watcher (`runs_on`, else the running Hub host).
pub(crate) fn owner_device(state: &AppState) -> Option<String> {
    let (s, _) = load_settings(state).ok()?;
    runner_device(state, &s)
}

fn this_computer() -> String {
    gethostname::gethostname().to_string_lossy().trim_end_matches(".local").to_string()
}

fn printer_watch(rec: &Value) -> PrinterWatch {
    rec.get("watch").and_then(|v| serde_json::from_value(v.clone()).ok()).unwrap_or_default()
}

fn printers(state: &AppState) -> Vec<StoredRecord> {
    let lib = state.library.read().unwrap();
    lib.as_ref().and_then(|l| l.list_records(RecordKind::Companion).ok()).map(|(r, _)| r).unwrap_or_default()
}

// ---- what is written for others to read ---------------------------------------------------

/// The watching computer's state.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Runner {
    pub device: String,
    pub name: String,
    pub at: String,
    /// `missing`, `downloading`, `loading`, `ready`, `error`.
    pub model: String,
    #[serde(default)]
    pub done: u64,
    #[serde(default)]
    pub total: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ms_per_picture: Option<u32>,
    /// How many printers it can watch at the chosen interval.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub capacity: Option<u32>,
    #[serde(default)]
    pub watching: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Alert {
    pub id: String,
    /// `failure` for now (spaghetti, blobs, detached parts).
    pub kind: String,
    pub at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub layer: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub progress: Option<f64>,
    /// How sure, on the alert scale (0.78 warns, 1.37 pauses at normal sensitivity).
    pub level: f64,
    /// Library path of the picture.
    pub frame: String,
    pub boxes: Vec<Detection>,
    /// `open`, `paused`, `ignored`, `not_a_problem`, `cleared`.
    pub status: String,
    #[serde(default)]
    pub paused_by_spoolbook: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pause_error: Option<String>,
    /// When it was paused (UTC), by SpoolBook or someone.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub paused_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub closed_at: Option<String>,
}

/// Seconds since an RFC 3339 time (UTC, as SpoolBook writes them).
fn secs_since(t: &str) -> Option<i64> {
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).ok()?.as_secs() as i64;
    let (d, rest) = t.split_once('T')?;
    let mut p = d.split('-').map(|x| x.parse::<i64>().ok());
    let (y, m, dd) = (p.next()??, p.next()??, p.next()??);
    let hms: Vec<i64> = rest.trim_end_matches('Z').split(['.', '+']).next()?.split(':').filter_map(|x| x.parse().ok()).collect();
    if hms.len() < 3 {
        return None;
    }
    // Days from 1970-01-01 (civil calendar).
    let (yy, mm) = if m <= 2 { (y - 1, m + 9) } else { (y, m - 3) };
    let era = yy.div_euclid(400);
    let yoe = yy - era * 400;
    let doy = (153 * mm + 2) / 5 + dd - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146097 + doe - 719468;
    Some(now - (days * 86400 + hms[0] * 3600 + hms[1] * 60 + hms[2]))
}

impl Alert {
    fn is_open(&self) -> bool {
        matches!(self.status.as_str(), "open" | "paused")
    }
}

/// One printer as the watcher sees it.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct PrinterState {
    pub printer: String,
    pub at: String,
    /// `idle`, `starting` (first pictures of a print), `watching`, `alert`, `paused`, `no_camera`, `offline`, `error`.
    pub state: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file: Option<String>,
    #[serde(default)]
    pub frames: u64,
    /// The latest level on the alert scale.
    #[serde(default)]
    pub level: f64,
    #[serde(default)]
    pub recent: Vec<f32>,
    #[serde(default)]
    pub camera: CameraLevel,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub alert: Option<Alert>,
    /// Earlier alerts, newest first.
    #[serde(default)]
    pub alerts: Vec<Alert>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    /// The last look: when, its own score, and the boxes the model drew.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub checked_at: Option<String>,
    #[serde(default)]
    pub last_score: f64,
    #[serde(default)]
    pub last_boxes: Vec<Detection>,
    /// The camera's normal level this print is measured against.
    #[serde(default)]
    pub baseline: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct Feedback {
    alert: String,
    printer: String,
    /// `pause`, `ignore`, `not_a_problem`, `dismiss`.
    action: String,
    at: String,
    #[serde(default)]
    by: String,
}

fn state_path(id: &str) -> String {
    format!("watching/printers/{id}.json")
}

fn read_json<T: for<'de> Deserialize<'de>>(state: &AppState, path: &str) -> Option<T> {
    let lib = state.library.read().unwrap();
    let bytes = lib.as_ref()?.store().read(path).ok()??;
    serde_json::from_slice(&bytes).ok()
}

fn write_json<T: Serialize>(state: &AppState, path: &str, v: &T) -> CmdResult<()> {
    let lib = state.library.read().unwrap();
    let lib = lib.as_ref().ok_or("Pick a library folder first.")?;
    lib.store().write(path, &to_pretty(v).map_err(err)?, Expect::Any).map_err(err)?;
    Ok(())
}

fn write_bytes(state: &AppState, path: &str, b: &[u8]) -> CmdResult<()> {
    let lib = state.library.read().unwrap();
    let lib = lib.as_ref().ok_or("Pick a library folder first.")?;
    lib.store().write(path, b, Expect::Any).map_err(err)?;
    Ok(())
}

fn read_bytes(state: &AppState, path: &str) -> Option<Vec<u8>> {
    let lib = state.library.read().unwrap();
    lib.as_ref()?.store().read(path).ok()?
}

fn decode_data_url(s: &str) -> CmdResult<(String, Vec<u8>)> {
    let (head, data) = s.split_once(',').ok_or("That isn't a picture.")?;
    let mime = head.trim_start_matches("data:").split(';').next().unwrap_or("image/jpeg").to_string();
    let bytes = base64::engine::general_purpose::STANDARD.decode(data.trim()).map_err(|_| "That picture couldn't be read.".to_string())?;
    Ok((mime, bytes))
}

fn data_url(bytes: &[u8]) -> String {
    let mime = if bytes.starts_with(&[0x89, b'P', b'N', b'G']) { "image/png" } else { "image/jpeg" };
    format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes))
}

/// Camera pictures are kept as JPEG whatever the camera sent.
fn as_jpeg(mime: &str, bytes: Vec<u8>) -> Vec<u8> {
    if mime.contains("jpeg") || mime.contains("jpg") {
        return bytes;
    }
    spoolbook_watch::image::load_from_memory(&bytes)
        .ok()
        .and_then(|img| {
            let mut out = std::io::Cursor::new(Vec::new());
            img.to_rgb8().write_to(&mut out, spoolbook_watch::image::ImageFormat::Jpeg).ok()?;
            Some(out.into_inner())
        })
        .unwrap_or(bytes)
}

// ---- notices (the Notifications page, spec §6g) -------------------------------------------

fn notice_id(printer: &str, alert: &str) -> String {
    format!("camera-{printer}-{alert}").to_lowercase()
}

/// Writes the notice for a new alert. Written as a plain library file at the
/// notice's path, so this works whichever order the notifications work lands in;
/// the id is the notice's key, so it is written once.
fn notice_open(state: &AppState, printer: &str, nickname: &str, a: &Alert) {
    let id = notice_id(printer, &a.id);
    let title = if a.paused_by_spoolbook { format!("{nickname}: paused, the camera saw a failed print") } else { format!("{nickname}: the camera may see a failed print") };
    let mut text = String::from("Spaghetti, a blob or a part that came loose");
    if let Some(l) = a.layer {
        text.push_str(&format!(", at layer {l}"));
    }
    text.push_str(". Check the camera, then Pause, Ignore or Not a problem.");
    let v = json!({
        "id": id,
        "kind": "camera_problem",
        "level": if a.paused_by_spoolbook { "critical" } else { "warning" },
        "mode": "event",
        "title": title,
        "text": text,
        "at": a.at,
        "link": { "page": "monitor", "focus": printer, "label": "Open the printer" },
        "about": { "printer": printer, "file": a.file },
    });
    let lib = state.library.read().unwrap();
    if let Some(lib) = lib.as_ref() {
        if let Ok(b) = to_pretty(&v) {
            let _ = lib.store().write(&format!("notices/{id}.json"), &b, Expect::Absent);
        }
    }
}

/// Marks an alert's notice cleared, or raises it to critical once SpoolBook paused the print.
fn notice_update(state: &AppState, printer: &str, a: &Alert) {
    let path = format!("notices/{}.json", notice_id(printer, &a.id));
    let lib = state.library.read().unwrap();
    let Some(lib) = lib.as_ref() else { return };
    let Some(mut v) = lib.store().read(&path).ok().flatten().and_then(|b| serde_json::from_slice::<Value>(&b).ok()) else { return };
    if a.is_open() {
        if a.paused_by_spoolbook {
            v["level"] = json!("critical");
        }
    } else if v.get("cleared_at").is_none() {
        v["cleared_at"] = json!(now_rfc3339());
    }
    if let Ok(b) = to_pretty(&v) {
        let _ = lib.store().write(&path, &b, Expect::Any);
    }
}

// ---- the watching computer ------------------------------------------------------------

#[derive(Default)]
struct PrinterMem {
    st: PrinterState,
    print: PrintScore,
    due: Option<Instant>,
    written: Option<Instant>,
    /// What was last written, to skip writes that change nothing.
    last_key: String,
    loaded: bool,
    plate: PlateTracker,
    /// Sidecar path of the finished picture saved for the most recent ended print.
    finished_media_sidecar: Option<String>,
    /// `ended_at_secs` value for which a finished picture has already been saved.
    finished_saved_for_ended: Option<i64>,
}

#[derive(Default)]
struct Mem {
    /// The setting and the device that watches, read again every 20 s.
    settings: Option<(Instant, WatchSettings, Option<String>)>,
    /// The printer records, read again every 20 s.
    list: Option<(Instant, Vec<StoredRecord>)>,
    runner: Runner,
    runner_written: Option<Instant>,
    detector: Option<Arc<Detector>>,
    busy: bool,
    printers: HashMap<String, PrinterMem>,
}

fn mem() -> &'static Mutex<Mem> {
    static M: OnceLock<Mutex<Mem>> = OnceLock::new();
    M.get_or_init(Default::default)
}

fn model_path(state: &AppState) -> PathBuf {
    state.settings_path.parent().map(PathBuf::from).unwrap_or_default().join("models").join(OBICO_MODEL.file_name())
}

fn put_runner(state: &AppState, f: impl FnOnce(&mut Runner), force: bool) {
    let r = {
        let mut m = mem().lock().unwrap();
        f(&mut m.runner);
        m.runner.at = now_rfc3339();
        if !force && m.runner_written.is_some_and(|t| t.elapsed() < Duration::from_secs(2)) {
            return;
        }
        m.runner_written = Some(Instant::now());
        m.runner.clone()
    };
    let _ = write_json(state, RUNNER, &r);
}

/// Starts the background watcher. It does nothing until watching is turned on
/// for this computer.
pub fn start(app: tauri::AppHandle) {
    use tauri::Manager;
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_secs(2));
        let state = app.state::<AppState>();
        if state.library.read().unwrap().is_none() {
            continue;
        }
        tick(&app, &state);
    });
}

const REREAD: Duration = Duration::from_secs(20);

/// The setting and the device that watches (cached: the library may be on a NAS).
fn current_settings(state: &AppState) -> Option<(WatchSettings, Option<String>)> {
    let cached = mem().lock().unwrap().settings.as_ref().filter(|(t, _, _)| t.elapsed() < REREAD).map(|(_, s, d)| (s.clone(), d.clone()));
    if cached.is_some() {
        return cached;
    }
    let s = load_settings(state).ok()?.0;
    let d = runner_device(state, &s);
    mem().lock().unwrap().settings = Some((Instant::now(), s.clone(), d.clone()));
    Some((s, d))
}

fn cached_printers(state: &AppState) -> Vec<StoredRecord> {
    let cached = mem().lock().unwrap().list.as_ref().filter(|(t, _)| t.elapsed() < REREAD).map(|(_, l)| l.clone());
    if let Some(l) = cached {
        return l;
    }
    let l = printers(state);
    mem().lock().unwrap().list = Some((Instant::now(), l.clone()));
    l
}

fn tick(app: &tauri::AppHandle, state: &AppState) {
    let Some((s, runs_on)) = current_settings(state) else { return };
    let device = crate::vault::device(state);
    if !s.on || runs_on.as_deref() != Some(device.as_str()) {
        // Not ours (or off): let the model go so it isn't holding memory.
        let mut m = mem().lock().unwrap();
        m.detector = None;
        m.printers.clear();
        return;
    }
    let (det, busy) = {
        let m = mem().lock().unwrap();
        (m.detector.clone(), m.busy)
    };
    let Some(det) = det else {
        if !busy {
            prepare_model(app.clone(), state, &device, s.every_secs);
        }
        return;
    };
    let list = cached_printers(state);
    let ids: Vec<String> = list.iter().filter(|r| r.record.get("scrying").is_some()).filter_map(|r| r.record.get("id").and_then(Value::as_str).map(String::from)).collect();
    answer_tests(state, &det, &ids);
    let mut watching = 0;
    for rec in &list {
        let Some(id) = rec.record.get("id").and_then(Value::as_str) else { continue };
        if rec.record.get("scrying").is_none() || printer_watch(&rec.record).on == Some(false) {
            continue;
        }
        watching += 1;
        let due = mem().lock().unwrap().printers.get(id).and_then(|p| p.due).is_none_or(|d| d.elapsed() >= Duration::from_secs(s.every_secs.max(3) as u64));
        if !due {
            continue;
        }
        mem().lock().unwrap().printers.entry(id.to_string()).or_default().due = Some(Instant::now());
        check_one(state, &det, &s, rec);
    }
    let changed = mem().lock().unwrap().runner.watching != watching;
    put_runner(state, |r| r.watching = watching, changed || mem().lock().unwrap().runner_written.is_none_or(|t| t.elapsed() > BEAT));
}

/// Downloads (if needed) and loads the model, then times it, in the background.
fn prepare_model(app: tauri::AppHandle, state: &AppState, device: &str, every: u32) {
    mem().lock().unwrap().busy = true;
    let path = model_path(state);
    let name = this_computer();
    put_runner(state, |r| {
        *r = Runner { device: device.to_string(), name: name.clone(), model: "loading".into(), ..Default::default() };
    }, true);
    std::thread::spawn(move || {
        use tauri::Manager;
        let state = &*app.state::<AppState>();
        let ready = path.is_file() && download::verify(&OBICO_MODEL, &path);
        if !ready {
            put_runner(state, |r| {
                r.model = "downloading".into();
                r.total = OBICO_MODEL.size;
                r.done = 0;
            }, true);
            let res = download::fetch(&OBICO_MODEL, &path, |done, total| {
                put_runner(state, |r| {
                    r.done = done;
                    r.total = total;
                }, false);
                // Stop if watching was turned off meanwhile.
                current_settings(state).is_some_and(|(s, _)| s.on)
            });
            if let Err(e) = res {
                put_runner(state, |r| {
                    r.model = "error".into();
                    r.message = Some(e);
                }, true);
                std::thread::sleep(Duration::from_secs(60));
                mem().lock().unwrap().busy = false;
                return;
            }
        }
        put_runner(state, |r| {
            r.model = "loading".into();
            r.message = None;
        }, true);
        match Detector::load(&path) {
            Ok(d) => {
                let ms = d.time_one().ok();
                put_runner(state, |r| {
                    r.model = "ready".into();
                    r.ms_per_picture = ms;
                    r.capacity = ms.map(|ms| model::printers_per_computer(ms, every));
                }, true);
                let mut m = mem().lock().unwrap();
                m.detector = Some(Arc::new(d));
                m.busy = false;
            }
            Err(e) => {
                put_runner(state, |r| {
                    r.model = "error".into();
                    r.message = Some(e);
                }, true);
                std::thread::sleep(Duration::from_secs(60));
                mem().lock().unwrap().busy = false;
            }
        }
    });
}

fn nickname(rec: &Value) -> String {
    rec.get("nickname").and_then(Value::as_str).filter(|s| !s.is_empty()).or_else(|| rec.get("model").and_then(Value::as_str)).unwrap_or("A printer").to_string()
}

fn new_alert_id() -> String {
    let t = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
    format!("a{t:x}")
}

/// One look at one printer.
fn check_one(state: &AppState, det: &Detector, s: &WatchSettings, rec: &StoredRecord) {
    let id = rec.record.get("id").and_then(Value::as_str).unwrap_or_default().to_string();
    let pw = printer_watch(&rec.record);
    let sens = pw.sensitivity.unwrap_or(s.sensitivity);
    // First sight since start: bring back the camera's level and the open alert.
    {
        let mut m = mem().lock().unwrap();
        let p = m.printers.entry(id.clone()).or_default();
        if !p.loaded {
            p.loaded = true;
            drop(m);
            let saved: Option<PrinterState> = read_json(state, &state_path(&id));
            let mut m = mem().lock().unwrap();
            let p = m.printers.entry(id.clone()).or_default();
            p.st = saved.unwrap_or_default();
            p.st.printer = id.clone();
        }
    }
    let live = crate::scrying::live_one(state, &id);
    let mut m_st = mem().lock().unwrap().printers.get(&id).map(|p| (p.st.clone(), p.print.clone())).unwrap_or_default();
    let (st, print) = (&mut m_st.0, &mut m_st.1);
    apply_feedback(state, &id, st);
    let Some(live) = live else { return };
    let printing = live.state == "printing";
    let busy = printing || live.state == "paused";
    if !live.online {
        st.state = "offline".into();
    } else if !busy {
        if st.file.is_some() || st.frames > 0 {
            // The print is over: start fresh next time.
            *print = PrintScore::default();
            st.frames = 0;
            st.level = 0.0;
        }
        st.state = "idle".into();
        st.message = None;
    } else {
        let new_print = st.file.as_deref() != live.file.as_deref() || matches!(st.state.as_str(), "idle" | "");
        if new_print {
            *print = PrintScore::default();
            st.frames = 0;
            st.recent.clear();
            st.file = live.file.clone();
            if let Some(mut a) = st.alert.take() {
                if a.is_open() {
                    a.status = "cleared".into();
                    a.closed_at = Some(now_rfc3339());
                    notice_update(state, &id, &a);
                }
                push_history(st, a);
            }
        }
        // Paused for an alert and now printing again: someone resumed it, so the alert is done.
        // (The printer takes a moment to report a pause, so only after a minute.)
        if printing && st.alert.as_ref().is_some_and(|a| a.status == "paused" && a.paused_at.as_deref().and_then(secs_since).is_none_or(|s| s > 60)) {
            let mut a = st.alert.take().unwrap();
            a.status = "cleared".into();
            a.closed_at = Some(now_rfc3339());
            notice_update(state, &id, &a);
            push_history(st, a);
        }
        if live.state == "paused" {
            st.state = if st.alert.as_ref().is_some_and(Alert::is_open) { "paused".into() } else { "watching".into() };
        } else if !live.camera {
            st.state = "no_camera".into();
            st.message = Some("This printer has no camera SpoolBook can read.".into());
        } else {
            match look(state, det, &id, pw.area) {
                Err(e) => {
                    st.state = "error".into();
                    st.message = Some(e);
                }
                Ok((jpeg, found)) => {
                    st.message = None;
                    let p = model::score(&found);
                    rules::add(&mut st.camera, print, p);
                    st.checked_at = Some(now_rfc3339());
                    st.last_score = (p * 1000.0).round() / 1000.0;
                    st.last_boxes = found.iter().take(20).cloned().collect();
                    st.baseline = print.baseline.unwrap_or(0.0);
                    st.frames = print.frames;
                    let level = rules::level(&st.camera, print, sens);
                    st.level = (level * 100.0).round() / 100.0;
                    st.recent.push(level.max(0.0) as f32);
                    if st.recent.len() > RECENT {
                        st.recent.remove(0);
                    }
                    let verdict = rules::verdict(&st.camera, print, sens);
                    // Someone said "Ignore" or "Not a problem" for this print: keep quiet until it ends.
                    let muted = st.alerts.first().is_some_and(|a| st.alert.is_none() && matches!(a.status.as_str(), "ignored" | "not_a_problem") && a.file == st.file);
                    let mut opened_new_alert = false;
                    if verdict != Verdict::Fine && st.alert.is_none() && !muted {
                        let aid = new_alert_id();
                        let frame = format!("watching/frames/{id}/{aid}.jpg");
                        let _ = write_bytes(state, &frame, &jpeg);
                        let a = Alert {
                            id: aid,
                            kind: "failure".into(),
                            at: now_rfc3339(),
                            file: st.file.clone(),
                            layer: live.layer,
                            progress: live.progress,
                            level: st.level,
                            frame,
                            boxes: found.into_iter().filter(|d| d.conf >= model::DRAW_THRESH).collect(),
                            status: "open".into(),
                            paused_by_spoolbook: false,
                            pause_error: None,
                            paused_at: None,
                            closed_at: None,
                        };
                        notice_open(state, &id, &nickname(&rec.record), &a);
                        st.alert = Some(a);
                        opened_new_alert = true;
                    }
                    if verdict == Verdict::Pause && pw.pause_when_sure {
                        if let Some(a) = st.alert.as_mut().filter(|a| a.status == "open" && !a.paused_by_spoolbook && a.pause_error.is_none()) {
                            match crate::scrying::job_now(state, &id, "pause") {
                                Ok(_) => {
                                    a.status = "paused".into();
                                    a.paused_by_spoolbook = true;
                                    a.paused_at = Some(now_rfc3339());
                                }
                                Err(e) => a.pause_error = Some(e),
                            }
                            notice_update(state, &id, a);
                        }
                    }
                    if opened_new_alert {
                        if let Some(a) = st.alert.as_ref() {
                            crate::notifications::notify_camera_alert(
                                state,
                                &id,
                                &nickname(&rec.record),
                                rec.record.get("model").and_then(Value::as_str).map(String::from),
                                a.file.clone(),
                                a.progress,
                                a.layer,
                                a.paused_by_spoolbook,
                                jpeg,
                            );
                        }
                    }
                    st.state = if st.alert.as_ref().is_some_and(Alert::is_open) {
                        "alert".into()
                    } else if print.frames < rules::INIT_SAFE_FRAMES {
                        "starting".into()
                    } else {
                        "watching".into()
                    };
                }
            }
        }
    }
    st.at = now_rfc3339();
    let key = format!("{}|{:?}|{}|{}", st.state, st.alert.as_ref().map(|a| &a.status), st.alerts.len(), st.message.as_deref().unwrap_or(""));
    let mut m = mem().lock().unwrap();
    let p = m.printers.entry(id.clone()).or_default();
    let due = p.last_key != key || (busy && p.written.is_none_or(|t| t.elapsed() > BEAT));
    p.st = st.clone();
    p.print = print.clone();
    if due {
        p.last_key = key;
        p.written = Some(Instant::now());
        drop(m);
        let _ = write_json(state, &state_path(&id), st);
    } else {
        drop(m);
    }
    step_plate_watch(state, &id, &live, s.finished_picture);
}

fn push_history(st: &mut PrinterState, a: Alert) {
    st.alerts.insert(0, a);
    st.alerts.truncate(KEEP_ALERTS);
}

/// A camera picture and what the model saw in it.
fn look(state: &AppState, det: &Detector, id: &str, area: Option<Area>) -> CmdResult<(Vec<u8>, Vec<Detection>)> {
    let url = crate::scrying::camera_now(state, id)?;
    let (mime, bytes) = decode_data_url(&url)?;
    let found = det.detect_in(&bytes, area, model::BOX_THRESH)?;
    Ok((as_jpeg(&mime, bytes), found))
}

/// Applies what someone did about the open alert, on any computer.
fn apply_feedback(state: &AppState, id: &str, st: &mut PrinterState) {
    let Some(a) = st.alert.as_ref() else { return };
    let Some(fb) = read_json::<Feedback>(state, &format!("watching/feedback/{}.json", a.id)) else { return };
    let mut a = st.alert.take().unwrap();
    let status = match fb.action.as_str() {
        "pause" => "paused",
        "ignore" => "ignored",
        "not_a_problem" => "not_a_problem",
        _ => "cleared",
    };
    if a.status == status {
        st.alert = Some(a);
        return;
    }
    a.status = status.into();
    if status == "paused" {
        a.paused_at = Some(fb.at.clone());
    }
    notice_update(state, id, &a);
    if a.is_open() {
        st.alert = Some(a);
    } else {
        a.closed_at = Some(fb.at);
        push_history(st, a);
    }
}

// ---- Check now: the model on the camera right now --------------------------------------

/// What the model sees in the camera now, with boxes it nearly drew too.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct TestResult {
    pub printer: String,
    /// `asked` (waiting for the watching computer), `done`, `error`.
    pub status: String,
    pub at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub picture: Option<String>,
    /// From 0.02, so near misses show (fainter) too.
    #[serde(default)]
    pub boxes: Vec<Detection>,
    /// This picture's score (boxes from 0.08, as watching counts them).
    #[serde(default)]
    pub score: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub area: Option<Area>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ms: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub by: Option<String>,
}

fn test_path(id: &str) -> String {
    format!("watching/tests/{}.json", safe_key(id))
}

fn run_test(state: &AppState, det: &Detector, id: &str) -> TestResult {
    let area = printers(state).into_iter().find(|r| r.record.get("id").and_then(Value::as_str) == Some(id)).and_then(|r| printer_watch(&r.record).area);
    let t = Instant::now();
    let res = crate::scrying::camera_now(state, id).and_then(|url| {
        let (_, bytes) = decode_data_url(&url)?;
        let boxes = det.detect_in(&bytes, area, 0.02)?;
        Ok((url, boxes))
    });
    let mut r = TestResult { printer: id.to_string(), at: now_rfc3339(), area, by: Some(this_computer()), ..Default::default() };
    match res {
        Ok((url, boxes)) => {
            r.status = "done".into();
            r.score = boxes.iter().filter(|b| b.conf > model::BOX_THRESH).map(|b| b.conf as f64).sum();
            r.boxes = boxes;
            r.picture = Some(url);
            r.ms = Some(t.elapsed().as_millis() as u32);
        }
        Err(e) => {
            r.status = "error".into();
            r.message = Some(e);
        }
    }
    r
}

/// Answers asked-for checks (from any computer) on the watching computer.
fn answer_tests(state: &AppState, det: &Detector, ids: &[String]) {
    for id in ids {
        let Some(t) = read_json::<TestResult>(state, &test_path(id)) else { continue };
        if t.status != "asked" {
            continue;
        }
        let r = run_test(state, det, id);
        let _ = write_json(state, &test_path(id), &r);
    }
}

// ---- commands ----------------------------------------------------------------------------

#[derive(Deserialize)]
struct SettingsArgs {
    #[serde(default)]
    on: Option<bool>,
    #[serde(default)]
    every_secs: Option<u32>,
    #[serde(default)]
    sensitivity: Option<Sensitivity>,
    #[serde(default)]
    plate_check: Option<bool>,
    #[serde(default)]
    finished_picture: Option<bool>,
    /// Watch from this computer instead of the Hub's.
    #[serde(default)]
    here: Option<bool>,
}

#[derive(Deserialize)]
struct PrinterArgs {
    id: String,
    #[serde(default)]
    on: Option<bool>,
    #[serde(default)]
    sensitivity: Option<Option<Sensitivity>>,
    #[serde(default)]
    pause_when_sure: Option<bool>,
    /// Some(None) watches the whole picture again.
    #[serde(default)]
    area: Option<Option<Area>>,
}

#[derive(Deserialize)]
struct FeedbackArgs {
    printer: String,
    alert: String,
    action: String,
}

#[derive(Deserialize)]
struct IdArgs {
    id: String,
}

#[derive(Deserialize)]
struct FrameArgs {
    path: String,
}

#[derive(Deserialize)]
struct PlateSaveArgs {
    id: String,
    /// The picture the person looked at and said was empty (data URL).
    picture: String,
}

/// The printer's plate right now, as a key for its empty-plate picture, and a name for it.
fn plate_of(state: &AppState, id: &str) -> CmdResult<(String, String)> {
    let rec = printers(state).into_iter().find(|r| r.record.get("id").and_then(Value::as_str) == Some(id)).ok_or("That printer isn't there any more.")?;
    let key = rec.record.pointer("/installed/plate").and_then(Value::as_str).filter(|s| !s.is_empty()).unwrap_or("plate").to_string();
    let name = rec
        .record
        .get("gear")
        .and_then(Value::as_array)
        .and_then(|g| g.iter().find(|x| x.get("id").and_then(Value::as_str) == Some(key.as_str())))
        .and_then(|g| g.get("name").or_else(|| g.get("type")).and_then(Value::as_str))
        .unwrap_or("the plate")
        .to_string();
    Ok((safe_key(&key), name))
}

fn safe_key(s: &str) -> String {
    s.chars().map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '-' }).collect()
}

fn plate_path(id: &str, key: &str) -> String {
    format!("watching/plates/{}/{key}.jpg", safe_key(id))
}

fn status_now(state: &AppState) -> CmdResult<Value> {
    let (s, _) = load_settings(state)?;
    let device = crate::vault::device(state);
    let hub = hub_host(state);
    let runner: Option<Runner> = read_json(state, RUNNER);
    let list = printers(state);
    let mut out = Vec::new();
    for rec in &list {
        let Some(id) = rec.record.get("id").and_then(Value::as_str) else { continue };
        if rec.record.get("scrying").is_none() {
            continue;
        }
        let mut st: PrinterState = read_json(state, &state_path(id)).unwrap_or_default();
        // Show what someone did right away, before the watcher catches up.
        if let Some(a) = st.alert.as_mut() {
            if let Some(fb) = read_json::<Feedback>(state, &format!("watching/feedback/{}.json", a.id)) {
                a.status = match fb.action.as_str() {
                    "pause" => "paused",
                    "ignore" => "ignored",
                    "not_a_problem" => "not_a_problem",
                    _ => "cleared",
                }
                .into();
            }
        }
        st.camera = CameraLevel::default();
        let (plate_key, plate_name) = plate_of(state, id).unwrap_or_else(|_| ("plate".into(), "the plate".into()));
        let has_plate = read_bytes(state, &plate_path(id, &plate_key)).is_some();
        out.push(json!({
            "id": id,
            "nickname": nickname(&rec.record),
            "watch": printer_watch(&rec.record),
            "state": st,
            "plate": { "key": plate_key, "name": plate_name, "has_picture": has_plate },
        }));
    }
    let runs_on = runner_device(state, &s);
    Ok(json!({
        "settings": s,
        "runner": runner,
        "model": { "id": OBICO_MODEL.id, "size": OBICO_MODEL.size, "credit": OBICO_MODEL.credit, "license": OBICO_MODEL.license },
        "device": device,
        "runs_here": runs_on.as_deref() == Some(device.as_str()),
        "runs_on": runs_on,
        "hub": hub.map(|(d, n)| json!({ "device": d, "name": n })),
        "printers": out,
    }))
}

fn settings_save(state: &AppState, a: SettingsArgs) -> CmdResult<Value> {
    let (mut s, rec) = load_settings(state)?;
    if let Some(on) = a.on {
        s.on = on;
    }
    if let Some(e) = a.every_secs {
        s.every_secs = e.clamp(3, 120);
    }
    if let Some(x) = a.sensitivity {
        s.sensitivity = x;
    }
    if let Some(x) = a.plate_check {
        s.plate_check = x;
    }
    if let Some(x) = a.finished_picture {
        s.finished_picture = x;
    }
    let hub = hub_host(state);
    if a.here == Some(true) || (s.on && s.runs_on.is_none() && hub.is_none()) {
        s.runs_on = Some(crate::vault::device(state));
        s.runs_on_name = Some(this_computer());
    } else if a.here == Some(false) {
        // Back to the Hub's computer.
        s.runs_on = None;
        s.runs_on_name = None;
    }
    save_settings(state, &s, rec.as_ref())?;
    status_now(state)
}

fn printer_save(state: &AppState, a: PrinterArgs) -> CmdResult<Value> {
    let rec = printers(state).into_iter().find(|r| r.record.get("id").and_then(Value::as_str) == Some(a.id.as_str())).ok_or("That printer isn't there any more.")?;
    let mut pw = printer_watch(&rec.record);
    if let Some(on) = a.on {
        pw.on = if on { None } else { Some(false) };
    }
    if let Some(s) = a.sensitivity {
        pw.sensitivity = s;
    }
    if let Some(p) = a.pause_when_sure {
        pw.pause_when_sure = p;
    }
    if let Some(x) = a.area {
        pw.area = x.and_then(Area::clean);
    }
    let mut v = rec.record.clone();
    v["watch"] = serde_json::to_value(&pw).map_err(err)?;
    if let Some(o) = v.as_object_mut() {
        o.remove("updated_at");
        o.remove("updated_by");
    }
    crate::vault::save(state, RecordKind::Companion, v, Some(&rec))?;
    mem().lock().unwrap().list = None;
    status_now(state)
}

fn feedback(state: &AppState, a: FeedbackArgs) -> CmdResult<Value> {
    if !matches!(a.action.as_str(), "pause" | "ignore" | "not_a_problem" | "dismiss") {
        return Err("Unknown choice.".into());
    }
    if a.action == "pause" {
        crate::scrying::job_now(state, &a.printer, "pause")?;
    }
    let st: Option<PrinterState> = read_json(state, &state_path(&a.printer));
    let alert = st.as_ref().and_then(|s| s.alert.as_ref().filter(|x| x.id == a.alert).or_else(|| s.alerts.iter().find(|x| x.id == a.alert))).cloned();
    if a.action == "not_a_problem" {
        // Kept to tune the watcher on later: never sent anywhere.
        if let Some(b) = alert.as_ref().and_then(|x| read_bytes(state, &x.frame)) {
            let _ = write_bytes(state, &format!("watching/false-alarms/{}-{}.jpg", safe_key(&a.printer), safe_key(&a.alert)), &b);
        }
    }
    let fb = Feedback { alert: a.alert.clone(), printer: a.printer.clone(), action: a.action.clone(), at: now_rfc3339(), by: this_computer() };
    write_json(state, &format!("watching/feedback/{}.json", safe_key(&a.alert)), &fb)?;
    if let Some(mut x) = alert {
        x.status = if a.action == "pause" { "paused".into() } else { "cleared".into() };
        notice_update(state, &a.printer, &x);
    }
    status_now(state)
}

fn frame(state: &AppState, a: FrameArgs) -> CmdResult<Value> {
    if !a.path.starts_with("watching/") || a.path.contains("..") {
        return Err("That isn't a watching picture.".into());
    }
    read_bytes(state, &a.path).map(|b| Value::String(data_url(&b))).ok_or_else(|| "That picture isn't there any more.".into())
}

/// The printer's empty-plate picture for the plate on it now, if there is one.
fn plate_get(state: &AppState, a: IdArgs) -> CmdResult<Value> {
    let (key, name) = plate_of(state, &a.id)?;
    let pic = read_bytes(state, &plate_path(&a.id, &key)).map(|b| data_url(&b));
    Ok(json!({ "key": key, "name": name, "picture": pic }))
}

fn plate_save(state: &AppState, a: PlateSaveArgs) -> CmdResult<Value> {
    let (key, _) = plate_of(state, &a.id)?;
    let (mime, bytes) = decode_data_url(&a.picture)?;
    write_bytes(state, &plate_path(&a.id, &key), &as_jpeg(&mime, bytes))?;
    plate_get(state, IdArgs { id: a.id })
}

/// Is the plate clear? Takes a picture now and compares it with the empty one.
fn plate_check(state: &AppState, a: IdArgs) -> CmdResult<Value> {
    let (key, name) = plate_of(state, &a.id)?;
    let now = crate::scrying::camera_now(state, &a.id)?;
    let Some(empty) = read_bytes(state, &plate_path(&a.id, &key)) else {
        return Ok(json!({ "key": key, "name": name, "has_picture": false, "now": now }));
    };
    let (_, bytes) = decode_data_url(&now)?;
    let c = plate::compare(&empty, &bytes)?;
    Ok(json!({ "key": key, "name": name, "has_picture": true, "now": now, "empty": data_url(&empty), "check": c }))
}

/// Check now: here when this computer has the model loaded, else asks the
/// watching computer (it answers within a few seconds; see `watch_test_result`).
fn test_now(state: &AppState, a: IdArgs) -> CmdResult<Value> {
    let det = mem().lock().unwrap().detector.clone();
    let r = match det {
        Some(d) => {
            let r = run_test(state, &d, &a.id);
            let _ = write_json(state, &test_path(&a.id), &r);
            r
        }
        None => {
            let (s, _) = load_settings(state)?;
            if !s.on {
                return Err("Turn on Camera watch first (Settings › Camera watch).".into());
            }
            let r = TestResult { printer: a.id.clone(), status: "asked".into(), at: now_rfc3339(), by: Some(this_computer()), ..Default::default() };
            write_json(state, &test_path(&a.id), &r)?;
            r
        }
    };
    serde_json::to_value(r).map_err(err)
}

fn test_result(state: &AppState, a: IdArgs) -> CmdResult<Value> {
    Ok(read_json::<TestResult>(state, &test_path(&a.id)).map(|r| serde_json::to_value(r).unwrap_or(Value::Null)).unwrap_or(Value::Null))
}

pub(crate) fn dispatch(state: &AppState, cmd: &str, args: Value) -> CmdResult<Value> {
    let parse = |e: serde_json::Error| format!("Bad request: {e}");
    let args = args.get("args").cloned().filter(Value::is_object).unwrap_or(args);
    match cmd {
        "watch_status" => status_now(state),
        "watch_settings" => settings_save(state, serde_json::from_value(args).map_err(parse)?),
        "watch_printer" => printer_save(state, serde_json::from_value(args).map_err(parse)?),
        "watch_feedback" => feedback(state, serde_json::from_value(args).map_err(parse)?),
        "watch_frame" => frame(state, serde_json::from_value(args).map_err(parse)?),
        "watch_plate" => plate_get(state, serde_json::from_value(args).map_err(parse)?),
        "watch_plate_save" => plate_save(state, serde_json::from_value(args).map_err(parse)?),
        "watch_plate_check" => plate_check(state, serde_json::from_value(args).map_err(parse)?),
        "watch_test" => test_now(state, serde_json::from_value(args).map_err(parse)?),
        "watch_test_result" => test_result(state, serde_json::from_value(args).map_err(parse)?),
        _ => Err(format!("Unknown command: {cmd}")),
    }
}


// ---- plate-cleared watch (B10) ---------------------------------------------------------

const PARK_WAIT_SECS: i64 = 20;
const PLATE_POLL_SECS: i64 = 60;
const PLATE_GIVE_UP_SECS: i64 = 12 * 3600;
const CLEAR_STREAK_NEEDED: u8 = 2;
const UNSURE_STREAK_FALLBACK: u8 = 3;

#[derive(Debug, Clone, serde::Serialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum PlateState {
    NoEmptyPicture,
    Waiting,
    Objects,
    Clear,
    Unsure,
}

#[derive(Debug, Clone, serde::Serialize, PartialEq)]
pub struct PlateWatch {
    pub state: PlateState,
    pub ended_at: Option<String>,
    pub checked_at: Option<String>,
    pub cleared_at: Option<String>,
    pub finished_picture: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq)]
struct PlateTracker {
    watch: Option<PlateWatch>,
    was_active: bool,
    ended_at_secs: Option<i64>,
    last_check_secs: Option<i64>,
    clear_streak: u8,
    first_clear_at: Option<String>,
    unsure_streak: u8,
    stopped: bool,
}

#[derive(Debug, Clone, PartialEq)]
enum PlateEvent {
    Live { state: String, has_empty_picture: bool },
    FinishedPicture(String),
    Checked(plate::PlateVerdict),
    NoEmptyPicture,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum PlateAction {
    None,
    TakeFinishedPicture,
    ComparePlate,
}

/// Pure per-printer plate-cleared state machine.
fn plate_step(prev: &PlateTracker, event: PlateEvent, now_secs: i64, now_iso: &str) -> (PlateTracker, PlateAction) {
    let mut next = prev.clone();
    match event {
        PlateEvent::Live { state, has_empty_picture } => {
            if matches!(state.as_str(), "printing" | "paused") {
                return (PlateTracker { was_active: true, ..Default::default() }, PlateAction::None);
            }
            if matches!(state.as_str(), "complete" | "cancelled") {
                if prev.was_active {
                    next.was_active = false;
                    next.ended_at_secs = Some(now_secs);
                    next.last_check_secs = None;
                    next.clear_streak = 0;
                    next.first_clear_at = None;
                    next.unsure_streak = 0;
                    if !has_empty_picture {
                        next.stopped = true;
                        next.watch = Some(PlateWatch {
                            state: PlateState::NoEmptyPicture,
                            ended_at: Some(now_iso.to_string()),
                            checked_at: None,
                            cleared_at: None,
                            finished_picture: None,
                        });
                    } else {
                        next.stopped = false;
                        next.watch = Some(PlateWatch {
                            state: PlateState::Waiting,
                            ended_at: Some(now_iso.to_string()),
                            checked_at: None,
                            cleared_at: None,
                            finished_picture: None,
                        });
                    }
                    return (next, PlateAction::None);
                }
                if next.stopped {
                    return (next, PlateAction::None);
                }
                let Some(ref mut w) = next.watch else {
                    return (next, PlateAction::None);
                };
                if next.ended_at_secs.is_some_and(|t| now_secs.saturating_sub(t) >= PLATE_GIVE_UP_SECS) {
                    next.stopped = true;
                    return (next, PlateAction::None);
                }
                if !has_empty_picture {
                    w.state = PlateState::NoEmptyPicture;
                    next.stopped = true;
                    return (next, PlateAction::None);
                }
                if w.finished_picture.is_none() {
                    if next.ended_at_secs.is_some_and(|t| now_secs.saturating_sub(t) >= PARK_WAIT_SECS) {
                        return (next, PlateAction::TakeFinishedPicture);
                    }
                    return (next, PlateAction::None);
                }
                if next.last_check_secs.is_none_or(|t| now_secs.saturating_sub(t) >= PLATE_POLL_SECS) {
                    return (next, PlateAction::ComparePlate);
                }
                return (next, PlateAction::None);
            }
            next.was_active = false;
            (next, PlateAction::None)
        }
        PlateEvent::FinishedPicture(pic) => {
            if !next.stopped {
                if let Some(ref mut w) = next.watch {
                    w.finished_picture = Some(pic);
                    next.last_check_secs = Some(now_secs);
                }
            }
            (next, PlateAction::None)
        }
        PlateEvent::NoEmptyPicture => {
            if let Some(ref mut w) = next.watch {
                w.state = PlateState::NoEmptyPicture;
            }
            next.stopped = true;
            (next, PlateAction::None)
        }
        PlateEvent::Checked(verdict) => {
            if !next.stopped {
                if let Some(ref mut w) = next.watch {
                    w.checked_at = Some(now_iso.to_string());
                    next.last_check_secs = Some(now_secs);
                    match verdict {
                        plate::PlateVerdict::Clear => {
                            next.unsure_streak = 0;
                            next.clear_streak = next.clear_streak.saturating_add(1);
                            if next.clear_streak == 1 {
                                next.first_clear_at = Some(now_iso.to_string());
                            }
                            if next.clear_streak >= CLEAR_STREAK_NEEDED {
                                w.state = PlateState::Clear;
                                w.cleared_at = next.first_clear_at.clone().or_else(|| Some(now_iso.to_string()));
                                next.stopped = true;
                            }
                        }
                        plate::PlateVerdict::Objects => {
                            next.clear_streak = 0;
                            next.first_clear_at = None;
                            next.unsure_streak = 0;
                            w.state = PlateState::Objects;
                        }
                        plate::PlateVerdict::Unsure => {
                            next.clear_streak = 0;
                            next.first_clear_at = None;
                            next.unsure_streak = next.unsure_streak.saturating_add(1);
                            if next.unsure_streak >= UNSURE_STREAK_FALLBACK {
                                w.state = PlateState::Unsure;
                                next.stopped = true;
                            }
                        }
                    }
                }
            }
            (next, PlateAction::None)
        }
    }
}

fn now_unix_secs() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

fn empty_plate_bytes(state: &AppState, id: &str) -> Option<Vec<u8>> {
    let (key, _) = plate_of(state, id).ok()?;
    read_bytes(state, &plate_path(id, &key))
}

fn step_plate_watch(state: &AppState, id: &str, live: &spoolbook_scrying::Live, save_finished: bool) {
    if !live.online || !live.camera {
        return;
    }
    let has_empty = if matches!(live.state.as_str(), "complete" | "cancelled") {
        empty_plate_bytes(state, id).is_some()
    } else {
        true
    };
    let now_s = now_unix_secs();
    let (action, save_without_empty) = {
        let mut m = mem().lock().unwrap();
        let p = m.printers.entry(id.to_string()).or_default();
        if matches!(live.state.as_str(), "printing" | "paused") {
            p.finished_media_sidecar = None;
            p.finished_saved_for_ended = None;
        }
        let (next, action) = plate_step(&p.plate, PlateEvent::Live { state: live.state.clone(), has_empty_picture: has_empty }, now_s, &now_rfc3339());
        p.plate = next;
        let without_empty = action == PlateAction::None
            && save_finished
            && !has_empty
            && matches!(live.state.as_str(), "complete" | "cancelled")
            && p.plate.ended_at_secs.is_some_and(|e| {
                now_s.saturating_sub(e) >= PARK_WAIT_SECS && p.finished_saved_for_ended != Some(e)
            });
        (action, without_empty)
    };
    let save_from_url = |pic: &str| -> Option<String> {
        let (_, bytes) = decode_data_url(pic).ok()?;
        let job = live.job_id.clone().or_else(|| live.last_job.as_ref().map(|j| j.id.clone()));
        let file = live.file.clone().or_else(|| live.last_job.as_ref().map(|j| j.file.clone()));
        crate::media::save_finished_picture(state, id, job, file, &live.state, &bytes).ok()
    };
    match action {
        PlateAction::None => {
            if save_without_empty {
                if let Ok(pic) = crate::scrying::camera_now(state, id) {
                    let sidecar = save_from_url(&pic);
                    let mut m = mem().lock().unwrap();
                    if let Some(p) = m.printers.get_mut(id) {
                        p.finished_saved_for_ended = p.plate.ended_at_secs;
                        if sidecar.is_some() {
                            p.finished_media_sidecar = sidecar;
                        }
                    }
                }
            }
        }
        PlateAction::TakeFinishedPicture => {
            if let Ok(pic) = crate::scrying::camera_now(state, id) {
                let sidecar = if save_finished { save_from_url(&pic) } else { None };
                let mut m = mem().lock().unwrap();
                if let Some(p) = m.printers.get_mut(id) {
                    let (next, _) = plate_step(&p.plate, PlateEvent::FinishedPicture(pic), now_unix_secs(), &now_rfc3339());
                    p.plate = next;
                    if save_finished {
                        p.finished_saved_for_ended = p.plate.ended_at_secs;
                        if sidecar.is_some() {
                            p.finished_media_sidecar = sidecar;
                        }
                    }
                }
            }
        }
        PlateAction::ComparePlate => {
            let Some(empty) = empty_plate_bytes(state, id) else {
                let mut m = mem().lock().unwrap();
                if let Some(p) = m.printers.get_mut(id) {
                    let (next, _) = plate_step(&p.plate, PlateEvent::NoEmptyPicture, now_unix_secs(), &now_rfc3339());
                    p.plate = next;
                }
                return;
            };
            let Ok(now_url) = crate::scrying::camera_now(state, id) else { return };
            let Ok((_, bytes)) = decode_data_url(&now_url) else { return };
            let Ok(check) = plate::compare(&empty, &bytes) else { return };
            let (sidecar_path, became_clear) = {
                let mut m = mem().lock().unwrap();
                if let Some(p) = m.printers.get_mut(id) {
                    let was_clear = p.plate.watch.as_ref().is_some_and(|w| w.state == PlateState::Clear);
                    let (next, _) = plate_step(&p.plate, PlateEvent::Checked(check.verdict), now_unix_secs(), &now_rfc3339());
                    let is_clear = next.watch.as_ref().is_some_and(|w| w.state == PlateState::Clear);
                    p.plate = next;
                    (p.finished_media_sidecar.clone(), !was_clear && is_clear)
                } else {
                    (None, false)
                }
            };
            if let Some(path) = sidecar_path {
                let verdict_str = match check.verdict {
                    plate::PlateVerdict::Clear => "clear",
                    plate::PlateVerdict::Objects => "objects",
                    plate::PlateVerdict::Unsure => "unsure",
                };
                crate::media::update_sidecar_plate(state, &path, verdict_str);
            }
            if became_clear {
                let (nick, model) = cached_printers(state)
                    .into_iter()
                    .find(|r| r.record.get("id").and_then(Value::as_str) == Some(id))
                    .map(|r| (nickname(&r.record), r.record.get("model").and_then(Value::as_str).map(String::from)))
                    .unwrap_or_else(|| (id.to_string(), None));
                crate::notifications::notify_plate_cleared(state, id, &nick, model);
            }
        }
    }
}

pub fn plate_watch_now(id: &str) -> Option<PlateWatch> {
    mem().lock().unwrap().printers.get(id).and_then(|p| p.plate.watch.clone())
}

/// Whether camera-watch is turned on and assigned to run on this computer.
#[cfg(desktop)]
pub(crate) fn camera_watch_runs_here(state: &AppState) -> bool {
    let Ok((s, _)) = load_settings(state) else {
        return false;
    };
    if !s.on {
        return false;
    }
    let device = crate::vault::device(state);
    runner_device(state, &s).as_deref() == Some(device.as_str())
}

#[tauri::command]
pub fn printer_plate_watch(app: tauri::AppHandle, id: String) -> Option<PlateWatch> {
    let _ = app;
    plate_watch_now(&id)
}

/// One Tauri command for camera watching: `cmd` names it, as on the Hub.
#[tauri::command]
pub async fn watch(app: tauri::AppHandle, cmd: String, args: Option<Value>) -> CmdResult<Value> {
    use tauri::Manager;
    if !cmd.starts_with("watch_") {
        return Err(format!("Unknown command: {cmd}"));
    }
    tauri::async_runtime::spawn_blocking(move || dispatch(&app.state::<AppState>(), &cmd, args.unwrap_or(Value::Null))).await.map_err(err)?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plate_keys_are_safe_file_names() {
        assert_eq!(safe_key("plate/../x y"), "plate----x-y");
        assert_eq!(plate_path("big-max", "gear_1"), "watching/plates/big-max/gear_1.jpg");
    }

    #[test]
    fn seconds_since_a_time() {
        let now = now_rfc3339();
        assert!(secs_since(&now).unwrap().abs() <= 1, "{now}");
        let epoch = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs() as i64;
        assert!((secs_since("1970-01-01T00:00:00Z").unwrap() - epoch).abs() <= 1);
        assert!((secs_since("2026-12-16T17:00:00Z").unwrap() - (epoch - 1_797_440_400)).abs() <= 1);
        assert!(secs_since("nonsense").is_none());
    }

    #[test]
    fn data_urls_round_trip() {
        let (mime, b) = decode_data_url(&data_url(&[0xff, 0xd8, 1, 2])).unwrap();
        assert_eq!(mime, "image/jpeg");
        assert_eq!(b, vec![0xff, 0xd8, 1, 2]);
    }

    #[test]
    fn settings_default_off() {
        let s: WatchSettings = serde_json::from_value(json!({"id": "camera-watch"})).unwrap();
        assert!(!s.on);
        assert!(s.plate_check);
        assert!(s.finished_picture);
        assert_eq!(s.every_secs, 10);
        assert_eq!(s.sensitivity, Sensitivity::Normal);
        let p: PrinterWatch = serde_json::from_value(json!({})).unwrap();
        assert!(!p.pause_when_sure && p.on.is_none());
    }
    #[test]
    fn plate_watch_end_two_clears_becomes_clear_and_stops() {
        let t0 = PlateTracker::default();
        let (t, a) = plate_step(&t0, PlateEvent::Live { state: "printing".into(), has_empty_picture: true }, 100, "2026-12-20T00:01:40Z");
        assert_eq!(a, PlateAction::None);
        assert!(t.watch.is_none());

        let (t, a) = plate_step(&t, PlateEvent::Live { state: "complete".into(), has_empty_picture: true }, 200, "2026-12-20T00:03:20Z");
        assert_eq!(a, PlateAction::None);
        assert_eq!(t.watch.as_ref().unwrap().state, PlateState::Waiting);
        assert_eq!(t.watch.as_ref().unwrap().ended_at.as_deref(), Some("2026-12-20T00:03:20Z"));

        // Before 20 s park wait: no picture yet.
        let (t, a) = plate_step(&t, PlateEvent::Live { state: "complete".into(), has_empty_picture: true }, 219, "2026-12-20T00:03:39Z");
        assert_eq!(a, PlateAction::None);

        // At 20 s: take finished_picture.
        let (t, a) = plate_step(&t, PlateEvent::Live { state: "complete".into(), has_empty_picture: true }, 220, "2026-12-20T00:03:40Z");
        assert_eq!(a, PlateAction::TakeFinishedPicture);
        let (t, _) = plate_step(&t, PlateEvent::FinishedPicture("data:image/jpeg;base64,AAA".into()), 220, "2026-12-20T00:03:40Z");
        assert_eq!(t.watch.as_ref().unwrap().finished_picture.as_deref(), Some("data:image/jpeg;base64,AAA"));

        // Before 60 s poll interval: wait.
        let (t, a) = plate_step(&t, PlateEvent::Live { state: "complete".into(), has_empty_picture: true }, 279, "2026-12-20T00:04:39Z");
        assert_eq!(a, PlateAction::None);

        // First Clear check at +60 s: not Clear yet, records first_clear_at.
        let (t, a) = plate_step(&t, PlateEvent::Live { state: "complete".into(), has_empty_picture: true }, 280, "2026-12-20T00:04:40Z");
        assert_eq!(a, PlateAction::ComparePlate);
        let (t, _) = plate_step(&t, PlateEvent::Checked(plate::PlateVerdict::Clear), 280, "2026-12-20T00:04:40Z");
        assert_eq!(t.watch.as_ref().unwrap().state, PlateState::Waiting);
        assert!(t.watch.as_ref().unwrap().cleared_at.is_none());

        // Second Clear check in a row at +120 s: becomes Clear with cleared_at = first Clear timestamp.
        let (t, a) = plate_step(&t, PlateEvent::Live { state: "complete".into(), has_empty_picture: true }, 340, "2026-12-20T00:05:40Z");
        assert_eq!(a, PlateAction::ComparePlate);
        let (t, _) = plate_step(&t, PlateEvent::Checked(plate::PlateVerdict::Clear), 340, "2026-12-20T00:05:40Z");
        assert_eq!(t.watch.as_ref().unwrap().state, PlateState::Clear);
        assert_eq!(t.watch.as_ref().unwrap().cleared_at.as_deref(), Some("2026-12-20T00:04:40Z"));

        // Stops polling once clear.
        let (_, a) = plate_step(&t, PlateEvent::Live { state: "complete".into(), has_empty_picture: true }, 500, "2026-12-20T00:08:20Z");
        assert_eq!(a, PlateAction::None);
    }

    #[test]
    fn plate_watch_objects_stays_and_resets_clear_streak() {
        let (t, _) = plate_step(&PlateTracker::default(), PlateEvent::Live { state: "paused".into(), has_empty_picture: true }, 0, "t0");
        let (t, _) = plate_step(&t, PlateEvent::Live { state: "cancelled".into(), has_empty_picture: true }, 10, "t10");
        let (t, _) = plate_step(&t, PlateEvent::FinishedPicture("data:image/jpeg;base64,X".into()), 30, "t30");
        let (t, _) = plate_step(&t, PlateEvent::Checked(plate::PlateVerdict::Clear), 90, "t90");
        let (t, _) = plate_step(&t, PlateEvent::Checked(plate::PlateVerdict::Objects), 150, "t150");
        assert_eq!(t.watch.as_ref().unwrap().state, PlateState::Objects);
        assert!(t.watch.as_ref().unwrap().cleared_at.is_none());
        let (t, a) = plate_step(&t, PlateEvent::Live { state: "cancelled".into(), has_empty_picture: true }, 210, "t210");
        assert_eq!(a, PlateAction::ComparePlate);
        // One Clear after Objects is not enough yet.
        let (t, _) = plate_step(&t, PlateEvent::Checked(plate::PlateVerdict::Clear), 210, "t210");
        assert_eq!(t.watch.as_ref().unwrap().state, PlateState::Objects);
    }

    #[test]
    fn plate_watch_three_unsures_fall_back_and_stop() {
        let (t, _) = plate_step(&PlateTracker::default(), PlateEvent::Live { state: "printing".into(), has_empty_picture: true }, 0, "t0");
        let (t, _) = plate_step(&t, PlateEvent::Live { state: "complete".into(), has_empty_picture: true }, 10, "t10");
        let (t, _) = plate_step(&t, PlateEvent::FinishedPicture("data:image/jpeg;base64,X".into()), 30, "t30");
        let (t, _) = plate_step(&t, PlateEvent::Checked(plate::PlateVerdict::Unsure), 90, "t90");
        assert_eq!(t.watch.as_ref().unwrap().state, PlateState::Waiting);
        let (t, _) = plate_step(&t, PlateEvent::Checked(plate::PlateVerdict::Unsure), 150, "t150");
        assert_eq!(t.watch.as_ref().unwrap().state, PlateState::Waiting);
        let (t, _) = plate_step(&t, PlateEvent::Checked(plate::PlateVerdict::Unsure), 210, "t210");
        assert_eq!(t.watch.as_ref().unwrap().state, PlateState::Unsure);
        let (_, a) = plate_step(&t, PlateEvent::Live { state: "complete".into(), has_empty_picture: true }, 300, "t300");
        assert_eq!(a, PlateAction::None);
    }

    #[test]
    fn plate_watch_new_print_resets_state() {
        let (t, _) = plate_step(&PlateTracker::default(), PlateEvent::Live { state: "printing".into(), has_empty_picture: true }, 0, "t0");
        let (t, _) = plate_step(&t, PlateEvent::Live { state: "complete".into(), has_empty_picture: true }, 10, "t10");
        let (t, _) = plate_step(&t, PlateEvent::FinishedPicture("data:image/jpeg;base64,X".into()), 30, "t30");
        let (t, _) = plate_step(&t, PlateEvent::Checked(plate::PlateVerdict::Objects), 90, "t90");
        assert_eq!(t.watch.as_ref().unwrap().state, PlateState::Objects);

        let (t, a) = plate_step(&t, PlateEvent::Live { state: "printing".into(), has_empty_picture: true }, 120, "t120");
        assert_eq!(a, PlateAction::None);
        assert!(t.watch.is_none());
        assert!(t.was_active);
        assert!(!t.stopped);
    }

    #[test]
    fn plate_watch_stops_after_12_hours() {
        let (t, _) = plate_step(&PlateTracker::default(), PlateEvent::Live { state: "printing".into(), has_empty_picture: true }, 0, "t0");
        let (t, _) = plate_step(&t, PlateEvent::Live { state: "complete".into(), has_empty_picture: true }, 100, "t100");
        let (t, _) = plate_step(&t, PlateEvent::FinishedPicture("data:image/jpeg;base64,X".into()), 120, "t120");
        let (t, _) = plate_step(&t, PlateEvent::Checked(plate::PlateVerdict::Objects), 180, "t180");

        let (t, a) = plate_step(&t, PlateEvent::Live { state: "complete".into(), has_empty_picture: true }, 100 + PLATE_GIVE_UP_SECS, "t12h");
        assert_eq!(a, PlateAction::None);
        assert!(t.stopped);
    }

    #[test]
    fn plate_watch_no_empty_picture_falls_back_immediately() {
        let (t, _) = plate_step(&PlateTracker::default(), PlateEvent::Live { state: "printing".into(), has_empty_picture: false }, 0, "t0");
        let (t, a) = plate_step(&t, PlateEvent::Live { state: "complete".into(), has_empty_picture: false }, 10, "t10");
        assert_eq!(a, PlateAction::None);
        assert_eq!(t.watch.as_ref().unwrap().state, PlateState::NoEmptyPicture);
        assert!(t.stopped);
    }
}
