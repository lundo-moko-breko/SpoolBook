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

use crate::host::Host;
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
    /// Allow paired phones/tablets to move Media items to Trash (off by default).
    #[serde(default)]
    pub phone_media_delete: bool,
    /// Default finish ease speed (seconds, 1..=8) for timelapse export.
    #[serde(default = "default_ease_secs")]
    pub timelapse_ease_secs: f64,
    /// Default finish ease curve (`"gentle"`, `"normal"`, `"sharp"`) for timelapse export.
    #[serde(default = "default_ease_curve")]
    pub timelapse_ease_curve: String,
    /// Default hold duration at the end of a timelapse export (seconds, 0..=5).
    #[serde(default = "default_hold_secs")]
    pub timelapse_hold_secs: f64,
    /// Make a video when a timelapse finishes, and when an older one is opened.
    #[serde(default = "yes")]
    pub timelapse_video: bool,
    /// `"small"`, `"standard"` or `"high"`.
    #[serde(default = "default_video_quality")]
    pub timelapse_quality: String,
    /// 15, 24 or 30.
    #[serde(default = "default_video_fps")]
    pub timelapse_fps: u32,
    /// Fit the video into this many seconds. 0: every picture is used once.
    #[serde(default)]
    pub timelapse_length_secs: u32,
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
fn default_ease_secs() -> f64 {
    3.0
}
fn default_ease_curve() -> String {
    "normal".into()
}
fn default_hold_secs() -> f64 {
    1.5
}
fn default_video_quality() -> String {
    "standard".into()
}
fn default_video_fps() -> u32 {
    24
}
impl Default for WatchSettings {
    fn default() -> Self {
        WatchSettings {
            id: setting_id(),
            on: false,
            runs_on: None,
            runs_on_name: None,
            every_secs: 10,
            sensitivity: Sensitivity::Normal,
            plate_check: true,
            finished_picture: true,
            phone_media_delete: false,
            timelapse_ease_secs: default_ease_secs(),
            timelapse_ease_curve: default_ease_curve(),
            timelapse_hold_secs: default_hold_secs(),
            timelapse_video: true,
            timelapse_quality: default_video_quality(),
            timelapse_fps: default_video_fps(),
            timelapse_length_secs: 0,
            updated_at: None,
            updated_by: None,
        }
    }
}
impl WatchSettings {
    /// How a timelapse video is made unless someone asks for something else.
    pub(crate) fn video_options(&self) -> crate::timelapse_export::ExportOptions {
        crate::timelapse_export::ExportOptions {
            fps: self.timelapse_fps,
            hold_secs: self.timelapse_hold_secs,
            target_secs: (self.timelapse_length_secs > 0).then_some(self.timelapse_length_secs as f64),
            ease_secs: Some(self.timelapse_ease_secs),
            ease_curve: Some(self.timelapse_ease_curve.clone()),
            quality: self.timelapse_quality.clone(),
            ..Default::default()
        }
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
    /// Seconds to wait after a print ends before taking the finished picture (5..=300).
    /// Unset: maker/route default (Bambu 20, Anycubic 45, Moonraker/Klipper 30, others 30).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub finished_wait_secs: Option<u32>,
    /// Record a SpoolBook timelapse by default when starting a print.
    #[serde(default)]
    pub timelapse_default: bool,
    /// Seconds between timelapse pictures (5..=120). Unset: 20 s.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub timelapse_every_secs: Option<u32>,
    /// Timelapse style: `"steady"` (one per layer, best-match burst) or `"interval"` (every N seconds).
    /// Unset: `"steady"` for bedslingers, `"interval"` otherwise.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub timelapse_style: Option<String>,
    /// Light behaviour during timelapse recording: `"keep"` (default), `"whole_print"`, or `"per_frame"`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub timelapse_light: Option<String>,
    /// Seconds to keep recording finish frames (~1/s) after the print leaves `printing` (10..=120, default 30).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub timelapse_finish_secs: Option<u32>,
}

pub(crate) const DEFAULT_TIMELAPSE_EVERY_SECS: u32 = 20;
pub(crate) const DEFAULT_TIMELAPSE_FINISH_SECS: u32 = 30;
pub(crate) const TIMELAPSE_FINISH_FRAME_CAP: usize = 240;
const FINISH_BURST_REMAINING_SECS: f64 = 90.0;
const FINISH_BURST_PROGRESS_THRESH: f64 = 0.99;
const FINISH_STAGE_TAIL_SECS: i64 = 5;
const LIGHT_MANUAL_GRACE_SECS: i64 = 4;
const PER_FRAME_EXPOSURE_WAIT: Duration = Duration::from_secs(1);

pub(crate) fn is_bedslinger(rec: &Value) -> bool {
    if let Some(b) = rec.get("bedslinger").and_then(Value::as_bool) {
        return b;
    }
    let structure = rec.get("structure").and_then(Value::as_str);
    let brand = rec.get("brand").and_then(Value::as_str).unwrap_or("");
    let model = rec.get("model").and_then(Value::as_str).unwrap_or("");
    spoolbook_core::lore::infer_bedslinger(structure, brand, model)
}

pub(crate) fn default_timelapse_style(rec: &Value) -> &'static str {
    if is_bedslinger(rec) { "steady" } else { "interval" }
}

/// Default wait (in seconds) before taking the finished picture, by route/maker:
/// Bambu 20, Anycubic 45, Moonraker/Klipper 30, others 30.
pub(crate) fn default_finished_wait_secs(rec: &Value) -> u32 {
    let kind = rec.pointer("/scrying/kind").and_then(Value::as_str).unwrap_or("");
    match kind {
        "bambu" => 20,
        "anycubic" => 45,
        "moonraker" => 30,
        _ => {
            let brand = rec.get("brand").and_then(Value::as_str).unwrap_or("").to_ascii_lowercase();
            if brand.contains("bambu") {
                20
            } else if brand.contains("anycubic") {
                45
            } else {
                30
            }
        }
    }
}

pub(crate) fn load_settings(state: &AppState) -> CmdResult<(WatchSettings, Option<StoredRecord>)> {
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

fn is_inactive_companion(rec: &Value) -> bool {
    matches!(rec.get("status").and_then(Value::as_str), Some("on_order" | "retired"))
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
    /// Last UTC timestamp when the watcher observed this printer actively printing or paused.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_printing_at: Option<String>,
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

const LATE_CHECK_INTERVAL_SECS: i64 = 60;

#[derive(Debug, Default)]
struct LateCheckTracker {
    pending: bool,
    started_at_secs: Option<i64>,
    last_checked_secs: Option<i64>,
}

impl LateCheckTracker {
    fn arm(&mut self, now_secs: i64) {
        self.pending = true;
        self.started_at_secs = Some(now_secs);
        self.last_checked_secs = None;
    }

    fn clear(&mut self) {
        self.pending = false;
    }

    /// Returns true if a late-finished library check is due now (at most once per minute,
    /// and clears pending once the 2h startup window has elapsed).
    fn should_check(&mut self, now_secs: i64) -> bool {
        if !self.pending {
            return false;
        }
        if let Some(started) = self.started_at_secs {
            if now_secs - started > crate::media::LATE_WINDOW_SECS {
                self.pending = false;
                return false;
            }
        }
        if self.last_checked_secs.is_some_and(|t| now_secs - t < LATE_CHECK_INTERVAL_SECS) {
            return false;
        }
        true
    }

    fn record_result(&mut self, now_secs: i64, done: bool) {
        self.last_checked_secs = Some(now_secs);
        if done {
            self.pending = false;
        }
    }
}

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
    timelapse: TimelapseTracker,
    late_check: LateCheckTracker,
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
pub fn start(host: Host) {
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_secs(2));
        let state = host.state();
        if state.library.read().unwrap().is_none() {
            continue;
        }
        tick(&host, state);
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

fn tick(host: &Host, state: &AppState) {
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
            prepare_model(host.clone(), state, &device, s.every_secs);
        }
        return;
    };
    let list = cached_printers(state);
    let ids: Vec<String> = list
        .iter()
        .filter(|r| !is_inactive_companion(&r.record) && r.record.get("scrying").is_some())
        .filter_map(|r| r.record.get("id").and_then(Value::as_str).map(String::from))
        .collect();
    answer_tests(state, &det, &ids);
    let mut watching = 0;
    for rec in &list {
        let Some(id) = rec.record.get("id").and_then(Value::as_str) else { continue };
        if is_inactive_companion(&rec.record) || rec.record.get("scrying").is_none() || printer_watch(&rec.record).on == Some(false) {
            continue;
        }
        watching += 1;
        let due = mem().lock().unwrap().printers.get(id).and_then(|p| p.due).is_none_or(|d| d.elapsed() >= Duration::from_secs(s.every_secs.max(3) as u64));
        if !due {
            continue;
        }
        mem().lock().unwrap().printers.entry(id.to_string()).or_default().due = Some(Instant::now());
        check_one(host, state, &det, &s, rec);
    }
    let changed = mem().lock().unwrap().runner.watching != watching;
    put_runner(state, |r| r.watching = watching, changed || mem().lock().unwrap().runner_written.is_none_or(|t| t.elapsed() > BEAT));
}

/// Downloads (if needed) and loads the model, then times it, in the background.
fn prepare_model(host: Host, state: &AppState, device: &str, every: u32) {
    mem().lock().unwrap().busy = true;
    let path = model_path(state);
    let name = this_computer();
    put_runner(state, |r| {
        *r = Runner { device: device.to_string(), name: name.clone(), model: "loading".into(), ..Default::default() };
    }, true);
    std::thread::spawn(move || {
        let state = &*host.state();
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
fn check_one(host: &Host, state: &AppState, det: &Detector, s: &WatchSettings, rec: &StoredRecord) {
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
            p.late_check.arm(now_unix_secs());
        }
    }
    let live = crate::scrying::live_one(state, &id);
    let mut m_st = mem().lock().unwrap().printers.get(&id).map(|p| (p.st.clone(), p.print.clone())).unwrap_or_default();
    let (st, print) = (&mut m_st.0, &mut m_st.1);
    apply_feedback(state, &id, st);
    let Some(live) = live else { return };
    let printing = live.state == "printing";
    let busy = printing || live.state == "paused";
    if busy {
        st.last_printing_at = Some(now_rfc3339());
    }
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
    if busy {
        p.late_check.clear();
    }
    if due {
        p.last_key = key;
        p.written = Some(Instant::now());
        drop(m);
        let _ = write_json(state, &state_path(&id), st);
    } else {
        drop(m);
    }
    let wait_secs = pw.finished_wait_secs.unwrap_or_else(|| default_finished_wait_secs(&rec.record)) as i64;
    let tl_every = pw.timelapse_every_secs.unwrap_or(DEFAULT_TIMELAPSE_EVERY_SECS).clamp(5, 120);
    let tl_style = pw.timelapse_style.as_deref().unwrap_or_else(|| default_timelapse_style(&rec.record));
    let tl_light = if crate::scrying::has_switchable_light(state, &id) {
        pw.timelapse_light.as_deref().unwrap_or("keep")
    } else {
        "keep"
    };
    let tl_finish_secs = pw.timelapse_finish_secs.unwrap_or(DEFAULT_TIMELAPSE_FINISH_SECS).clamp(10, 120);
    step_timelapse(host, state, &id, &live, tl_every, pw.timelapse_default, tl_style, tl_light, tl_finish_secs);
    step_plate_watch(host, state, &id, &live, s.finished_picture, wait_secs);
    if live.online && !busy && live.camera && s.finished_picture {
        let now_s = now_unix_secs();
        let should = mem()
            .lock()
            .unwrap()
            .printers
            .get_mut(&id)
            .is_some_and(|p| p.late_check.should_check(now_s));
        if should {
            let done = maybe_capture_late_finished(state, &id, now_s);
            if let Some(p) = mem().lock().unwrap().printers.get_mut(&id) {
                p.late_check.record_result(now_s, done);
            }
        }
    }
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
    #[serde(default)]
    phone_media_delete: Option<bool>,
    #[serde(default)]
    timelapse_ease_secs: Option<f64>,
    #[serde(default)]
    timelapse_ease_curve: Option<String>,
    #[serde(default)]
    timelapse_hold_secs: Option<f64>,
    #[serde(default)]
    timelapse_video: Option<bool>,
    #[serde(default)]
    timelapse_quality: Option<String>,
    #[serde(default)]
    timelapse_fps: Option<u32>,
    #[serde(default)]
    timelapse_length_secs: Option<u32>,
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
    /// Some(None) resets to the maker/route default.
    #[serde(default)]
    finished_wait_secs: Option<Option<u32>>,
    #[serde(default)]
    timelapse_default: Option<bool>,
    /// Some(None) resets to default (20 s).
    #[serde(default)]
    timelapse_every_secs: Option<Option<u32>>,
    /// Some(None) resets to the printer's default style (steady for bedslingers, interval otherwise).
    #[serde(default)]
    timelapse_style: Option<Option<String>>,
    /// Some(None) resets to `"keep"`.
    #[serde(default)]
    timelapse_light: Option<Option<String>>,
    /// Some(None) resets to default (30 s).
    #[serde(default)]
    timelapse_finish_secs: Option<Option<u32>>,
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

/// What the watcher last wrote about a printer.
pub(crate) fn printer_state(state: &AppState, id: &str) -> Option<PrinterState> {
    read_json(state, &state_path(id))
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
        if is_inactive_companion(&rec.record) || rec.record.get("scrying").is_none() {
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
            "default_finished_wait_secs": default_finished_wait_secs(&rec.record),
            "default_timelapse_every_secs": DEFAULT_TIMELAPSE_EVERY_SECS,
            "default_timelapse_finish_secs": DEFAULT_TIMELAPSE_FINISH_SECS,
            "has_light": crate::scrying::has_switchable_light(state, id),
            "bedslinger": is_bedslinger(&rec.record),
            "default_timelapse_style": default_timelapse_style(&rec.record),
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

fn settings_save(state: &AppState, a: SettingsArgs, device: Option<&Value>) -> CmdResult<Value> {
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
    if let Some(x) = a.timelapse_ease_secs {
        s.timelapse_ease_secs = x.clamp(1.0, 8.0);
    }
    if let Some(x) = a.timelapse_ease_curve {
        s.timelapse_ease_curve = x;
    }
    if let Some(x) = a.timelapse_hold_secs {
        s.timelapse_hold_secs = x.clamp(0.0, 5.0);
    }
    if let Some(x) = a.timelapse_video {
        s.timelapse_video = x;
    }
    if let Some(x) = a.timelapse_quality {
        s.timelapse_quality = x;
    }
    if let Some(x) = a.timelapse_fps {
        s.timelapse_fps = x;
    }
    if let Some(x) = a.timelapse_length_secs {
        s.timelapse_length_secs = x;
    }
    // The same rules a video is checked against, so a saved choice always works.
    crate::timelapse_export::validate_options_with_flags(&s.video_options(), &[false])?;
    if device.is_none() {
        if let Some(x) = a.phone_media_delete {
            s.phone_media_delete = x;
        }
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
    if let Some(w) = a.finished_wait_secs {
        pw.finished_wait_secs = w.map(|v| v.clamp(5, 300));
    }
    if let Some(d) = a.timelapse_default {
        pw.timelapse_default = d;
    }
    if let Some(e) = a.timelapse_every_secs {
        pw.timelapse_every_secs = e.map(|v| v.clamp(5, 120));
    }
    if let Some(st) = a.timelapse_style {
        pw.timelapse_style = match st.as_deref() {
            Some("steady") => Some("steady".into()),
            Some("interval") => Some("interval".into()),
            None | Some("") => None,
            Some(_) => return Err("Unknown timelapse style.".into()),
        };
    }
    if let Some(lt) = a.timelapse_light {
        pw.timelapse_light = match lt.as_deref() {
            Some("keep") => Some("keep".into()),
            Some("whole_print") => Some("whole_print".into()),
            Some("per_frame") => Some("per_frame".into()),
            None | Some("") => None,
            Some(_) => return Err("Unknown timelapse light setting.".into()),
        };
    }
    if let Some(fs) = a.timelapse_finish_secs {
        pw.timelapse_finish_secs = fs.map(|v| v.clamp(10, 120));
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
                return Err("Turn on Camera watch first (Hub Settings › Watching prints).".into());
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
    let device = args.get("_device").cloned();
    let args = args.get("args").cloned().filter(Value::is_object).unwrap_or(args);
    match cmd {
        "watch_status" => status_now(state),
        "watch_settings" => settings_save(state, serde_json::from_value(args).map_err(parse)?, device.as_ref()),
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


// ---- plate-cleared watch (B10) & finished-picture capture ------------------------------

const MIN_PARKED_WAIT_SECS: i64 = 10;
const OFFLINE_GRACE_SECS: i64 = 180;
const PLATE_POLL_SECS: i64 = 60;
const PLATE_GIVE_UP_SECS: i64 = 12 * 3600;
const CLEAR_STREAK_NEEDED: u8 = 2;
const UNSURE_STREAK_FALLBACK: u8 = 3;
/// Only record `not_watching` on newly ended prints (within 10 minutes of now),
/// never when importing old printer history.
const RECENT_PRINT_WINDOW_SECS: i64 = 600;
/// Consider another computer's camera-watch runner stale if its heartbeat is older than 2 minutes.
const RUNNER_STALE_SECS: i64 = 120;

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

/// The ended print whose finished picture is pending or was recorded.
/// Captured when the printer leaves `printing`/`paused`, so subsequent state flips
/// (like Anycubic LAN dropping `project` → `idle`) or a new print starting never
/// lose or misfile the picture.
#[derive(Debug, Clone, PartialEq, Eq)]
struct EndedJob {
    job: Option<String>,
    file: Option<String>,
    /// `"complete"`, `"cancelled"`, or `"failed"`.
    outcome: String,
    ended_at_secs: i64,
    ended_at_iso: String,
}

/// Inputs from one live printer poll for [`plate_step`].
#[derive(Debug, Clone, PartialEq)]
struct PlateLive {
    online: bool,
    state: String,
    job_id: Option<String>,
    file: Option<String>,
    last_job_id: Option<String>,
    last_job_file: Option<String>,
    last_job_status: Option<String>,
    has_camera: bool,
    has_empty_picture: bool,
    wait_secs: i64,
    save_finished: bool,
    /// Moonraker toolhead position rounded to 0.1 mm (`[x*10, y*10, z*10]`).
    toolhead_pos: Option<[i32; 3]>,
    /// Bambu `stg_cur` idle signal (`Some(true)` when idle).
    stage_idle: Option<bool>,
}

impl Default for PlateLive {
    fn default() -> Self {
        Self {
            online: true,
            state: "idle".into(),
            job_id: None,
            file: None,
            last_job_id: None,
            last_job_file: None,
            last_job_status: None,
            has_camera: true,
            has_empty_picture: true,
            wait_secs: 20,
            save_finished: true,
            toolhead_pos: None,
            stage_idle: None,
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq)]
struct PlateTracker {
    watch: Option<PlateWatch>,
    was_active: bool,
    active_job: Option<String>,
    active_file: Option<String>,
    /// When the printer first went offline while active or waiting for a finished picture.
    offline_since_secs: Option<i64>,
    ended: Option<EndedJob>,
    /// True once a finished picture or missing-picture sidecar has been recorded for `ended`.
    finished_handled: bool,
    /// Last post-end toolhead position (2 identical polls confirm head parked).
    last_post_end_pos: Option<[i32; 3]>,
    /// True once the route confirmed the head is parked / stage is idle.
    head_parked: bool,
    last_check_secs: Option<i64>,
    clear_streak: u8,
    first_clear_at: Option<String>,
    unsure_streak: u8,
    stopped: bool,
}

#[derive(Debug, Clone, PartialEq)]
enum PlateEvent {
    Live(PlateLive),
    FinishedPicture(String),
    FinishedPictureFailed,
    Checked(plate::PlateVerdict),
    NoEmptyPicture,
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum PlateAction {
    None,
    TakeFinishedPicture { ended: EndedJob, save_to_media: bool },
    RecordMissing { ended: EndedJob, reason: &'static str },
    ComparePlate,
}

fn outcome_from_live(state: &str, last_job_status: Option<&str>) -> String {
    match state {
        "complete" => "complete".into(),
        "cancelled" => "cancelled".into(),
        "error" => "failed".into(),
        "idle" => match last_job_status.unwrap_or("") {
            "cancelled" | "canceled" => "cancelled".into(),
            "error" | "failed" | "klippy_shutdown" | "interrupted" => "failed".into(),
            _ => "complete".into(),
        },
        _ => "complete".into(),
    }
}

fn round_toolhead_pos(pos: Option<[f64; 3]>) -> Option<[i32; 3]> {
    pos.map(|[x, y, z]| [
        (x * 10.0).round() as i32,
        (y * 10.0).round() as i32,
        (z * 10.0).round() as i32,
    ])
}

/// Pure per-printer finished-picture and plate-cleared state machine.
fn plate_step(prev: &PlateTracker, event: PlateEvent, now_secs: i64, now_iso: &str) -> (PlateTracker, PlateAction) {
    let mut next = prev.clone();
    match event {
        PlateEvent::Live(live) => {
            // 1. Offline / lost connection: never treat as a print end.
            // Carry on if it comes back within a few minutes; if waiting for a finished
            // picture and offline past the grace window, record `printer_offline`.
            if !live.online {
                if prev.was_active {
                    next.offline_since_secs = prev.offline_since_secs.or(Some(now_secs));
                    return (next, PlateAction::None);
                }
                if let Some(ended) = prev.ended.clone().filter(|_| !prev.finished_handled) {
                    let since = prev.offline_since_secs.unwrap_or(now_secs);
                    next.offline_since_secs = Some(since);
                    if now_secs.saturating_sub(since) >= OFFLINE_GRACE_SECS {
                        next.finished_handled = true;
                        next.stopped = true;
                        return (next, PlateAction::RecordMissing { ended, reason: "printer_offline" });
                    }
                }
                return (next, PlateAction::None);
            }

            next.offline_since_secs = None;

            // 2. Active printing or paused (includes filament/colour changes).
            if matches!(live.state.as_str(), "printing" | "paused") {
                if prev.was_active {
                    // Continuing the same print (or resumed from pause / offline blip).
                    next.active_job = live.job_id.or_else(|| prev.active_job.clone());
                    next.active_file = live.file.or_else(|| prev.active_file.clone());
                    return (next, PlateAction::None);
                }
                // Transition into active printing from idle/ended.
                let dropped = prev.ended.clone().filter(|_| !prev.finished_handled);
                let fresh = PlateTracker {
                    was_active: true,
                    active_job: live.job_id,
                    active_file: live.file,
                    ..Default::default()
                };
                if let Some(ended) = dropped {
                    return (fresh, PlateAction::RecordMissing { ended, reason: "new_print_started" });
                }
                return (fresh, PlateAction::None);
            }

            // 3. Non-active online state (`complete`, `cancelled`, `idle`, `error`).
            if matches!(live.state.as_str(), "complete" | "cancelled" | "idle" | "error") {
                if prev.was_active {
                    // Print just ended: remember job id, file, outcome, and end time.
                    let outcome = outcome_from_live(&live.state, live.last_job_status.as_deref());
                    let (job, file) = if live.state == "idle" {
                        (
                            live.last_job_id.or(live.job_id).or_else(|| prev.active_job.clone()),
                            live.last_job_file.or(live.file).or_else(|| prev.active_file.clone()),
                        )
                    } else {
                        (
                            live.job_id.or(live.last_job_id).or_else(|| prev.active_job.clone()),
                            live.file.or(live.last_job_file).or_else(|| prev.active_file.clone()),
                        )
                    };
                    let ended = EndedJob {
                        job: job.filter(|s| !s.is_empty()),
                        file: file.filter(|s| !s.is_empty()),
                        outcome,
                        ended_at_secs: now_secs,
                        ended_at_iso: now_iso.to_string(),
                    };
                    next.was_active = false;
                    next.active_job = None;
                    next.active_file = None;
                    next.ended = Some(ended.clone());
                    next.finished_handled = false;
                    next.last_post_end_pos = live.toolhead_pos;
                    next.head_parked = live.stage_idle == Some(true);
                    next.last_check_secs = None;
                    next.clear_streak = 0;
                    next.first_clear_at = None;
                    next.unsure_streak = 0;
                    if !live.has_empty_picture {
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
                    if !live.has_camera {
                        next.finished_handled = true;
                        next.stopped = true;
                        return (next, PlateAction::RecordMissing { ended, reason: "no_camera" });
                    }
                    if !live.save_finished {
                        next.finished_handled = true;
                        return (next, PlateAction::RecordMissing { ended, reason: "setting_off" });
                    }
                    return (next, PlateAction::None);
                }

                // Already ended: keep counting wait, taking finished picture, and running plate checks
                // regardless of whether `state` is `complete`, `cancelled`, `idle`, or `error`.
                let Some(ended) = next.ended.clone() else {
                    return (next, PlateAction::None);
                };

                // Update parked-head shortcut signal while waiting for the finished picture.
                let need_media = !next.finished_handled;
                let need_plate_pic = !next.stopped
                    && next.watch.as_ref().is_some_and(|w| w.finished_picture.is_none());
                if need_media || need_plate_pic {
                    if live.stage_idle == Some(true) {
                        next.head_parked = true;
                    } else if let Some(pos) = live.toolhead_pos {
                        if next.last_post_end_pos == Some(pos) {
                            next.head_parked = true;
                        }
                        next.last_post_end_pos = Some(pos);
                    }
                    let elapsed = now_secs.saturating_sub(ended.ended_at_secs);
                    let wait = live.wait_secs.clamp(5, 300);
                    let ready = elapsed >= wait || (next.head_parked && elapsed >= MIN_PARKED_WAIT_SECS);
                    if !ready {
                        return (next, PlateAction::None);
                    }
                    if !live.has_camera {
                        next.stopped = true;
                        if need_media {
                            next.finished_handled = true;
                            return (next, PlateAction::RecordMissing { ended, reason: "no_camera" });
                        }
                        return (next, PlateAction::None);
                    }
                    let save_to_media = live.save_finished && need_media;
                    if !save_to_media && need_media {
                        next.finished_handled = true;
                        return (next, PlateAction::RecordMissing { ended, reason: "setting_off" });
                    }
                    return (next, PlateAction::TakeFinishedPicture { ended, save_to_media });
                }

                // Finished picture already handled; continue plate-cleared polling if active.
                if next.stopped {
                    return (next, PlateAction::None);
                }
                let Some(ref mut w) = next.watch else {
                    return (next, PlateAction::None);
                };
                if now_secs.saturating_sub(ended.ended_at_secs) >= PLATE_GIVE_UP_SECS {
                    next.stopped = true;
                    return (next, PlateAction::None);
                }
                if !live.has_empty_picture {
                    w.state = PlateState::NoEmptyPicture;
                    next.stopped = true;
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
            next.finished_handled = true;
            if !next.stopped {
                if let Some(ref mut w) = next.watch {
                    w.finished_picture = Some(pic);
                    next.last_check_secs = Some(now_secs);
                }
            }
            (next, PlateAction::None)
        }
        PlateEvent::FinishedPictureFailed => {
            next.finished_handled = true;
            next.stopped = true;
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

/// Called when a `RecordKind::Print` is saved and no media sidecar matched it.
/// If the print ended recently and camera watch isn't watching this printer, writes
/// a reason-only sidecar (`reason: "not_watching"`).
pub(crate) fn on_print_saved_if_not_watching(
    state: &AppState,
    lib: &spoolbook_core::library::Library,
    print_val: &Value,
) {
    let Some(companion) = print_val.get("companion").and_then(Value::as_str).filter(|s| !s.is_empty()) else {
        return;
    };
    let Some(end_iso) = print_val.get("end").and_then(Value::as_str).filter(|s| !s.is_empty()) else {
        return;
    };
    let Some(end_secs) = crate::media::parse_rfc3339_secs(end_iso) else {
        return;
    };
    if (now_unix_secs() - end_secs).abs() > RECENT_PRINT_WINDOW_SECS {
        return;
    }

    // Check camera-watch settings directly from `lib` (caller already holds the read lock).
    let settings_rec = lib
        .list_records(RecordKind::Setting)
        .ok()
        .and_then(|(recs, _)| {
            recs.into_iter()
                .find(|r| r.record.get("id").and_then(Value::as_str) == Some(SETTING_ID))
        });
    let s: WatchSettings = settings_rec
        .and_then(|r| serde_json::from_value(r.record).ok())
        .unwrap_or_default();

    let comp_rec = lib
        .list_records(RecordKind::Companion)
        .ok()
        .and_then(|(recs, _)| {
            recs.into_iter()
                .find(|r| r.record.get("id").and_then(Value::as_str) == Some(companion))
        });
    let pw = comp_rec.as_ref().map(|r| printer_watch(&r.record)).unwrap_or_default();

    let device = state.settings.lock().unwrap().device_id.clone();
    let hub_device = crate::hub_record(lib)
        .filter(|h| h.get("running").and_then(Value::as_bool) == Some(true))
        .and_then(|h| h.get("host_device").and_then(Value::as_str).map(String::from));
    let runs_on = s.runs_on.clone().or(hub_device);

    let not_watching = if !s.on || pw.on == Some(false) {
        true
    } else if runs_on.as_deref() != Some(device.as_str()) {
        // Another computer is configured to watch: only mark `not_watching` if that
        // runner isn't actively heartbeating.
        let runner: Option<Runner> = lib
            .store()
            .read(RUNNER)
            .ok()
            .flatten()
            .and_then(|b| serde_json::from_slice(&b).ok());
        runner
            .and_then(|r| secs_since(&r.at))
            .is_none_or(|age| age > RUNNER_STALE_SECS)
    } else {
        false
    };
    if !not_watching {
        return;
    }

    let print_id = print_val.get("id").and_then(Value::as_str).map(String::from);
    let job = print_val.get("job").and_then(Value::as_str).map(String::from);
    let file = print_val.get("file").and_then(Value::as_str).map(String::from);
    let status = print_val.get("status").and_then(Value::as_str).unwrap_or("complete");
    let _ = crate::media::save_finished_missing_in(
        lib,
        companion,
        job,
        file,
        status,
        Some(end_iso),
        "not_watching",
        None,
        print_id,
    );
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct LateFinishedTarget {
    print_id: String,
    job: Option<String>,
    file: Option<String>,
    status: String,
    end_iso: String,
}

#[derive(Debug, PartialEq, Eq)]
enum LateCandidate {
    /// Eligible finished print within 2 hours with no finished picture yet.
    Capture(LateFinishedTarget),
    /// Newest print is still marked `printing` (UI may not have closed it yet); retry later.
    StillPrinting,
    /// No eligible print (none exist, outside 2h window, or already has a finished picture).
    Done,
}

/// Evaluates the newest print on `companion` for a late finished picture.
fn late_finished_candidate(
    prints: &[Value],
    sidecars: &[crate::media::MediaSidecar],
    companion: &str,
    now_secs: i64,
) -> LateCandidate {
    let Some(newest) = prints
        .iter()
        .filter(|p| p.get("companion").and_then(Value::as_str) == Some(companion))
        .max_by(|a, b| {
            let ka = a
                .get("start")
                .and_then(Value::as_str)
                .or_else(|| a.get("end").and_then(Value::as_str))
                .unwrap_or("");
            let kb = b
                .get("start")
                .and_then(Value::as_str)
                .or_else(|| b.get("end").and_then(Value::as_str))
                .unwrap_or("");
            ka.cmp(kb)
        })
    else {
        return LateCandidate::Done;
    };
    let status = newest.get("status").and_then(Value::as_str).unwrap_or("");
    if status == "printing" {
        return LateCandidate::StillPrinting;
    }
    let Some(print_id) = newest.get("id").and_then(Value::as_str).filter(|s| !s.is_empty()).map(String::from) else {
        return LateCandidate::Done;
    };
    let Some(end_iso) = newest.get("end").and_then(Value::as_str).filter(|s| !s.is_empty()).map(String::from) else {
        return LateCandidate::Done;
    };
    let Some(end_secs) = crate::media::parse_rfc3339_secs(&end_iso) else {
        return LateCandidate::Done;
    };
    if now_secs < end_secs || now_secs - end_secs > crate::media::LATE_WINDOW_SECS {
        return LateCandidate::Done;
    }
    let already_has_pic = sidecars.iter().any(|sc| {
        sc.companion == companion
            && sc.role == "finished"
            && sc.picture.is_some()
            && (sc.print_id.as_deref() == Some(print_id.as_str()) || crate::media::matches_print(sc, newest))
    });
    if already_has_pic {
        return LateCandidate::Done;
    }
    LateCandidate::Capture(LateFinishedTarget {
        print_id,
        job: newest.get("job").and_then(Value::as_str).filter(|s| !s.is_empty()).map(String::from),
        file: newest.get("file").and_then(Value::as_str).filter(|s| !s.is_empty()).map(String::from),
        status: if status.is_empty() { "complete".into() } else { status.to_string() },
        end_iso,
    })
}

/// Checks whether a late finished picture should be captured on `id`.
/// Returns `true` when done (captured, plate is clear, or no eligible print within 2h)
/// and `false` when we should keep retrying on a later look (record still `printing`,
/// library not ready, or transient camera/save failure).
fn maybe_capture_late_finished(state: &AppState, id: &str, now_secs: i64) -> bool {
    let candidate = {
        let lib = state.library.read().unwrap();
        let Some(lib) = lib.as_ref() else { return false };
        let prints: Vec<Value> = lib
            .list_records(RecordKind::Print)
            .ok()
            .map(|(recs, _)| recs.into_iter().map(|r| r.record).collect())
            .unwrap_or_default();
        let sidecars: Vec<crate::media::MediaSidecar> = lib
            .store()
            .list("media")
            .ok()
            .into_iter()
            .flatten()
            .filter(|e| e.path.ends_with(".json") && !e.path.ends_with("-timelapse.json"))
            .filter_map(|e| lib.store().read(&e.path).ok().flatten())
            .filter_map(|b| serde_json::from_slice::<crate::media::MediaSidecar>(&b).ok())
            .collect();
        late_finished_candidate(&prints, &sidecars, id, now_secs)
    };
    let target = match candidate {
        LateCandidate::Capture(t) => t,
        LateCandidate::StillPrinting => return false,
        LateCandidate::Done => return true,
    };
    let Ok(pic) = crate::scrying::camera_now(state, id) else { return false };
    let Ok((_, bytes)) = decode_data_url(&pic) else { return false };
    if let Some(empty) = empty_plate_bytes(state, id) {
        if let Ok(check) = plate::compare(&empty, &bytes) {
            if check.verdict == plate::PlateVerdict::Clear {
                return true;
            }
        }
    }
    let taken_at = now_rfc3339();
    crate::media::save_finished_picture_late(
        state,
        id,
        target.job,
        target.file,
        &target.status,
        Some(&taken_at),
        target.print_id,
        &bytes,
    )
    .is_ok()
}

fn step_plate_watch(
    host: &Host,
    state: &AppState,
    id: &str,
    live: &spoolbook_scrying::Live,
    save_finished: bool,
    wait_secs: i64,
) {
    let has_empty = if live.online && matches!(live.state.as_str(), "complete" | "cancelled" | "idle" | "error") {
        empty_plate_bytes(state, id).is_some()
    } else {
        true
    };
    let now_s = now_unix_secs();
    let now_iso = now_rfc3339();
    let event = PlateEvent::Live(PlateLive {
        online: live.online,
        state: live.state.clone(),
        job_id: live.job_id.clone(),
        file: live.file.clone(),
        last_job_id: live.last_job.as_ref().map(|j| j.id.clone()),
        last_job_file: live.last_job.as_ref().map(|j| j.file.clone()),
        last_job_status: live.last_job.as_ref().map(|j| j.status.clone()),
        has_camera: live.camera,
        has_empty_picture: has_empty,
        wait_secs,
        save_finished,
        toolhead_pos: round_toolhead_pos(live.toolhead_pos),
        stage_idle: live.stage_idle,
    });
    let action = {
        let mut m = mem().lock().unwrap();
        let p = m.printers.entry(id.to_string()).or_default();
        if live.online && matches!(live.state.as_str(), "printing" | "paused") {
            p.finished_media_sidecar = None;
            if p.timelapse.recording {
                p.timelapse.last_completed = None;
            }
        }
        let (next, action) = plate_step(&p.plate, event, now_s, &now_iso);
        p.plate = next;
        action
    };
    match action {
        PlateAction::None => {}
        PlateAction::RecordMissing { ended, reason } => {
            let _ = crate::media::save_finished_missing(
                state,
                id,
                ended.job,
                ended.file,
                &ended.outcome,
                Some(&ended.ended_at_iso),
                reason,
                None,
            );
        }
        PlateAction::TakeFinishedPicture { ended, save_to_media } => {
            match crate::scrying::camera_now(state, id) {
                Ok(pic) => {
                    if let Ok((_, raw_bytes)) = decode_data_url(&pic) {
                        let completed = mem().lock().unwrap().printers.get(id).and_then(|p| p.timelapse.last_completed.clone());
                        if let Some((folder, sc_path)) = completed {
                            if crate::media::append_finished_frame_to_timelapse(state, &folder, &sc_path, &raw_bytes).is_ok() {
                                finish_timelapse(host.clone(), folder, Duration::ZERO);
                            }
                        }
                    }
                    let sidecar = if save_to_media {
                        match decode_data_url(&pic) {
                            Ok((_, bytes)) => match crate::media::save_finished_picture(
                                state,
                                id,
                                ended.job.clone(),
                                ended.file.clone(),
                                &ended.outcome,
                                Some(&ended.ended_at_iso),
                                &bytes,
                            ) {
                                Ok(path) => Some(path),
                                Err(e) => {
                                    let _ = crate::media::save_finished_missing(
                                        state,
                                        id,
                                        ended.job,
                                        ended.file,
                                        &ended.outcome,
                                        Some(&ended.ended_at_iso),
                                        "camera_failed",
                                        Some(e),
                                    );
                                    None
                                }
                            },
                            Err(e) => {
                                let _ = crate::media::save_finished_missing(
                                    state,
                                    id,
                                    ended.job,
                                    ended.file,
                                    &ended.outcome,
                                    Some(&ended.ended_at_iso),
                                    "camera_failed",
                                    Some(e),
                                );
                                None
                            }
                        }
                    } else {
                        None
                    };
                    let mut m = mem().lock().unwrap();
                    if let Some(p) = m.printers.get_mut(id) {
                        let (next, _) = plate_step(&p.plate, PlateEvent::FinishedPicture(pic), now_unix_secs(), &now_rfc3339());
                        p.plate = next;
                        if sidecar.is_some() {
                            p.finished_media_sidecar = sidecar;
                        }
                    }
                }
                Err(e) => {
                    if save_to_media {
                        let _ = crate::media::save_finished_missing(
                            state,
                            id,
                            ended.job,
                            ended.file,
                            &ended.outcome,
                            Some(&ended.ended_at_iso),
                            "camera_failed",
                            Some(e),
                        );
                    }
                    let mut m = mem().lock().unwrap();
                    if let Some(p) = m.printers.get_mut(id) {
                        let (next, _) = plate_step(&p.plate, PlateEvent::FinishedPictureFailed, now_unix_secs(), &now_rfc3339());
                        p.plate = next;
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

/// Read-only watching summary for a single printer (safe for slicer bridge pages).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct PrinterWatchInfo {
    pub watching_on: bool,
    pub printer_watch_on: bool,
    pub timelapse_default: bool,
    pub has_camera: bool,
    pub has_light: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub online: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub needs: Option<crate::scrying::LiveNeeds>,
}

pub fn printer_watch_info_now(state: &AppState, id: &str) -> CmdResult<PrinterWatchInfo> {
    let (s, _) = load_settings(state)?;
    let pw = printers(state)
        .into_iter()
        .find(|r| r.record.get("id").and_then(Value::as_str) == Some(id))
        .map(|r| printer_watch(&r.record))
        .unwrap_or_default();
    let entry = crate::scrying::live_entry_one(state, id);
    let has_camera = match &entry {
        Some(e) if e.live.online => e.live.camera,
        _ => read_json::<PrinterState>(state, &state_path(id)).is_none_or(|st| st.state != "no_camera"),
    };
    Ok(PrinterWatchInfo {
        watching_on: s.on,
        printer_watch_on: s.on && pw.on != Some(false),
        timelapse_default: pw.timelapse_default,
        has_camera,
        has_light: crate::scrying::has_switchable_light(state, id),
        online: entry.as_ref().map(|e| e.live.online),
        needs: entry.as_ref().and_then(|e| e.needs),
    })
}

#[tauri::command]
pub fn printer_watch_info(app: tauri::AppHandle, id: String) -> CmdResult<PrinterWatchInfo> {
    use tauri::Manager;
    printer_watch_info_now(&app.state::<Arc<AppState>>(), &id)
}

/// Returns a user-facing reason if SpoolBook cannot record a timelapse for `id` right now.
pub(crate) fn timelapse_skip_reason(state: &AppState, id: &str) -> Option<&'static str> {
    let info = printer_watch_info_now(state, id).ok()?;
    if let Some(needs) = info.needs {
        return Some(match needs {
            crate::scrying::LiveNeeds::NeedsAccessCode => "Needs its access code on this computer",
            crate::scrying::LiveNeeds::NeedsAddress => "Needs its address in Live status settings",
            crate::scrying::LiveNeeds::NeedsSerial => "Needs its serial number in Live status settings",
        });
    }
    if info.online == Some(false) {
        return Some("Not connected");
    }
    if !info.has_camera {
        Some("This printer has no camera")
    } else if !info.watching_on {
        Some("Camera watching is off")
    } else if !info.printer_watch_on {
        Some("Camera watching is off for this printer")
    } else {
        None
    }
}

static SKIPPED_TIMELAPSE: OnceLock<Mutex<HashMap<String, (Option<String>, String)>>> = OnceLock::new();

fn skipped_map() -> &'static Mutex<HashMap<String, (Option<String>, String)>> {
    SKIPPED_TIMELAPSE.get_or_init(|| Mutex::new(HashMap::new()))
}

pub(crate) fn note_timelapse_skipped(id: &str, print_id: Option<&str>, reason: &str) {
    let mut m = skipped_map().lock().unwrap();
    m.insert(id.to_string(), (print_id.map(str::to_string), reason.to_string()));
}

pub(crate) fn clear_timelapse_skipped(id: &str) {
    let mut m = skipped_map().lock().unwrap();
    m.remove(id);
}

pub(crate) fn apply_timelapse_skipped(record: &mut Value) {
    let Some(obj) = record.as_object_mut() else { return };
    if obj.get("timelapse_skipped").and_then(Value::as_str).is_some_and(|s| !s.is_empty()) {
        return;
    }
    let Some(companion) = obj.get("companion").and_then(Value::as_str).map(str::to_string) else { return };
    let rec_id = obj.get("id").and_then(Value::as_str).map(str::to_string);
    let mut m = skipped_map().lock().unwrap();
    let matches = match m.get(&companion) {
        Some((Some(pid), _)) => rec_id.as_deref() == Some(pid.as_str()) || rec_id.is_none(),
        Some((None, _)) => true,
        None => false,
    };
    if matches {
        if let Some((_, reason)) = m.remove(&companion) {
            obj.insert("timelapse_skipped".into(), json!(reason));
        }
    }
}

/// One Tauri command for camera watching: `cmd` names it, as on the Hub.
#[tauri::command]
pub async fn watch(app: tauri::AppHandle, cmd: String, args: Option<Value>) -> CmdResult<Value> {
    use tauri::Manager;
    if !cmd.starts_with("watch_") {
        return Err(format!("Unknown command: {cmd}"));
    }
    tauri::async_runtime::spawn_blocking(move || dispatch(&app.state::<Arc<AppState>>(), &cmd, args.unwrap_or(Value::Null))).await.map_err(err)?
}


// ---- SpoolBook timelapse recording -----------------------------------------------------

pub(crate) const TIMELAPSE_FRAME_CAP: usize = 6000;
pub(crate) const TIMELAPSE_MIN_LAYER_GAP_SECS: i64 = 5;
pub(crate) const JOB_REQUEST_TTL_SECS: i64 = 30 * 60;
pub(crate) const BURST_MAX_FRAMES: usize = 10;
pub(crate) const BURST_MAX_DURATION: Duration = Duration::from_secs(8);
pub(crate) const BURST_MIN_GAP: Duration = Duration::from_millis(400);

/// Written by `scrying::print_start_now` / `queue_start_now` or `timelapse_control` to
/// `watching/jobs/<printer>.json` so a separate watching computer knows whether the job
/// wants a SpoolBook timelapse or was stopped mid-print.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) struct JobTimelapseRequest {
    pub want_timelapse: bool,
    #[serde(default)]
    pub stop_requested: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub print_id: Option<String>,
    pub at: String,
}

pub(crate) fn job_request_path(id: &str) -> String {
    format!("watching/jobs/{}.json", safe_key(id))
}

pub(crate) fn is_job_request_stale(req: &JobTimelapseRequest, now_secs: i64) -> bool {
    crate::media::parse_rfc3339_secs(&req.at)
        .is_some_and(|at_s| now_secs.saturating_sub(at_s) >= JOB_REQUEST_TTL_SECS)
}

pub(crate) fn write_job_timelapse_request(state: &AppState, id: &str, want: bool, file: Option<String>, print_id: Option<String>) {
    let req = JobTimelapseRequest { want_timelapse: want, stop_requested: false, file, print_id, at: now_rfc3339() };
    let _ = write_json(state, &job_request_path(id), &req);
}

pub(crate) fn write_job_timelapse_control(state: &AppState, id: &str, want: bool, stop_requested: bool) -> CmdResult<()> {
    let req = JobTimelapseRequest { want_timelapse: want, stop_requested, file: None, print_id: None, at: now_rfc3339() };
    write_json(state, &job_request_path(id), &req)
}

pub(crate) fn clear_job_timelapse_request(state: &AppState, id: &str) {
    let path = job_request_path(id);
    let lib = state.library.read().unwrap();
    if let Some(lib) = lib.as_ref() {
        let _ = lib.store().remove(&path, Expect::Any);
    }
}

/// Live timelapse status snapshot written by the watching computer to `watching/timelapse/<printer>.json`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) struct LiveTimelapseSnapshot {
    pub printer: String,
    /// `"recording"`, `"waiting_first_layer"`, `"stopped"`, `"failed"`, or `"off"`.
    pub state: String,
    #[serde(default)]
    pub frame_count: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub style_used: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pacing: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub interval_secs: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_frame: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sidecar_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub folder: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub started_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason_detail: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub light_mode: Option<String>,
    #[serde(default)]
    pub light_overridden: bool,
    #[serde(default)]
    pub finishing: bool,
    /// Device ID of the computer that wrote this live snapshot, so another computer
    /// respects the 5-minute active snapshot rule while the same computer can resume after restart.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub runner_device: Option<String>,
    pub updated_at: String,
}

impl LiveTimelapseSnapshot {
    pub(crate) fn with_runner_device(mut self, device: Option<String>) -> Self {
        self.runner_device = device;
        self
    }
}

/// Returned to the Print Monitor UI by `media_timelapse_live` / `media_timelapse_control`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) struct LiveTimelapseStatus {
    pub printer: String,
    pub state: String,
    pub frame_count: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub style_used: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pacing: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub interval_secs: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_frame: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sidecar_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub folder: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub started_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason_detail: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub light_mode: Option<String>,
    #[serde(default)]
    pub light_overridden: bool,
    #[serde(default)]
    pub finishing: bool,
    pub can_start: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cannot_start_reason: Option<String>,
}

pub(crate) fn live_timelapse_path(id: &str) -> String {
    format!("watching/timelapse/{}.json", safe_key(id))
}

/// Whether any printer's timelapse is being recorded. A note older than an
/// hour is left over from a computer that went away.
pub(crate) fn recording_now(state: &AppState) -> bool {
    let lib = state.library.read().unwrap();
    let Some(store) = lib.as_ref().map(|l| l.store()) else { return false };
    store.list("watching/timelapse").unwrap_or_default().iter().filter_map(|e| serde_json::from_slice::<LiveTimelapseSnapshot>(&store.read(&e.path).ok()??).ok()).any(|s| {
        let fresh = chrono::DateTime::parse_from_rfc3339(&s.updated_at).is_ok_and(|t| chrono::Utc::now().signed_duration_since(t).num_minutes() < 60);
        fresh && (s.finishing || matches!(s.state.as_str(), "recording" | "waiting_first_layer"))
    })
}

fn clear_live_timelapse_snapshot(state: &AppState, id: &str) {
    let path = live_timelapse_path(id);
    let lib = state.library.read().unwrap();
    if let Some(lib) = lib.as_ref() {
        let _ = lib.store().remove(&path, Expect::Any);
    }
}

fn printer_has_camera(state: &AppState, id: &str) -> bool {
    if let Some(entry) = crate::scrying::live_entry_one(state, id) {
        if entry.live.online {
            return entry.live.camera;
        }
    }
    if let Some(st) = read_json::<PrinterState>(state, &state_path(id)) {
        if st.state == "no_camera" {
            return false;
        }
    }
    true
}

fn has_enough_timelapse_space(state: &AppState) -> bool {
    let lib_path = state.settings.lock().unwrap().library_path.clone();
    lib_path
        .as_deref()
        .map(std::path::Path::new)
        .and_then(crate::media::available_space_bytes)
        .map(crate::media::has_enough_space)
        .unwrap_or(true)
}

fn start_eligibility(state: &AppState, id: &str) -> (bool, Option<String>) {
    if let Some(entry) = crate::scrying::live_entry_one(state, id) {
        if let Some(needs) = entry.needs {
            let msg = match needs {
                crate::scrying::LiveNeeds::NeedsAccessCode => "Needs its access code on this computer.",
                crate::scrying::LiveNeeds::NeedsAddress => "Needs its address in Live status settings.",
                crate::scrying::LiveNeeds::NeedsSerial => "Needs its serial number in Live status settings.",
            };
            return (false, Some(msg.into()));
        }
        if !entry.live.online {
            return (false, Some("Not connected.".into()));
        }
    }
    if !printer_has_camera(state, id) {
        return (false, Some("This printer has no camera SpoolBook can read.".into()));
    }
    if !has_enough_timelapse_space(state) {
        return (false, Some("Less than 2 GB free in the library folder.".into()));
    }
    (true, None)
}

pub(crate) fn timelapse_live_status(state: &AppState, id: &str) -> CmdResult<LiveTimelapseStatus> {
    let (can_start, cannot_start_reason) = start_eligibility(state, id);
    let snap: Option<LiveTimelapseSnapshot> = read_json(state, &live_timelapse_path(id));
    let req: Option<JobTimelapseRequest> = read_json(state, &job_request_path(id));
    let stop_pending = req.as_ref().is_some_and(|r| r.stop_requested);
    if let Some(s) = snap {
        let effective_state = if stop_pending && matches!(s.state.as_str(), "recording" | "waiting_first_layer") {
            "stopped".to_string()
        } else {
            s.state
        };
        return Ok(LiveTimelapseStatus {
            printer: id.to_string(),
            state: effective_state,
            frame_count: s.frame_count,
            style_used: s.style_used,
            pacing: s.pacing,
            interval_secs: s.interval_secs,
            last_frame: s.last_frame,
            sidecar_path: s.sidecar_path,
            folder: s.folder,
            started_at: s.started_at,
            reason: s.reason,
            reason_detail: s.reason_detail,
            light_mode: s.light_mode,
            light_overridden: s.light_overridden,
            finishing: s.finishing,
            can_start,
            cannot_start_reason,
        });
    }
    let state_str = if stop_pending { "stopped" } else { "off" };
    Ok(LiveTimelapseStatus {
        printer: id.to_string(),
        state: state_str.into(),
        frame_count: 0,
        style_used: None,
        pacing: None,
        interval_secs: None,
        last_frame: None,
        sidecar_path: None,
        folder: None,
        started_at: None,
        reason: None,
        reason_detail: None,
        light_mode: None,
        light_overridden: false,
        finishing: false,
        can_start,
        cannot_start_reason,
    })
}

pub(crate) fn timelapse_control(state: &AppState, id: &str, action: &str) -> CmdResult<LiveTimelapseStatus> {
    match action {
        "start" => {
            let (can_start, reason) = start_eligibility(state, id);
            if !can_start {
                return Err(reason.unwrap_or_else(|| "Can't start timelapse recording.".into()));
            }
            write_job_timelapse_control(state, id, true, false)?;
            let existing: Option<LiveTimelapseSnapshot> = read_json(state, &live_timelapse_path(id));
            if !existing.as_ref().is_some_and(|s| matches!(s.state.as_str(), "recording" | "waiting_first_layer")) {
                let snap = LiveTimelapseSnapshot {
                    printer: id.to_string(),
                    state: "recording".into(),
                    frame_count: 0,
                    style_used: None,
                    pacing: None,
                    interval_secs: None,
                    last_frame: None,
                    sidecar_path: None,
                    folder: None,
                    started_at: Some(now_rfc3339()),
                    reason: None,
                    reason_detail: None,
                    light_mode: None,
                    light_overridden: false,
                    finishing: false,
                    runner_device: None,
                    updated_at: now_rfc3339(),
                };
                let _ = write_json(state, &live_timelapse_path(id), &snap);
            }
            timelapse_live_status(state, id)
        }
        "stop" => {
            write_job_timelapse_control(state, id, false, true)?;
            timelapse_live_status(state, id)
        }
        _ => Err("Unknown timelapse action.".into()),
    }
}

const TIMELAPSE_SNAPSHOT_STALE_SECS: i64 = 300;
pub(crate) const TIMELAPSE_CAMERA_WAIT_SECS: i64 = 180;

pub(crate) fn is_timelapse_active_in_memory(base_folder: &str) -> bool {
    let base = base_folder.trim_end_matches('/');
    let sidecar = format!("{base}.json");
    let m = mem().lock().unwrap();
    for p in m.printers.values() {
        let active = p.timelapse.recording
            || p.timelapse.burst_in_flight
            || p.timelapse.finish_burst_in_flight;
        if active && (p.timelapse.folder == base || p.timelapse.sidecar_path == sidecar) {
            return true;
        }
    }
    false
}

/// Returns true if `base_folder` (e.g. `"media/kobra/2026/20261223-100000-timelapse"`)
/// is actively recording a timelapse in memory or in a fresh (`<= 5 min`) library snapshot.
pub(crate) fn is_timelapse_recording_in(
    lib: &spoolbook_core::library::Library,
    base_folder: &str,
) -> bool {
    let base = base_folder.trim_end_matches('/');
    if is_timelapse_active_in_memory(base) {
        return true;
    }
    let sidecar = format!("{base}.json");
    if let Ok(entries) = lib.store().list("watching/timelapse") {
        for e in entries {
            if !e.path.ends_with(".json") {
                continue;
            }
            if let Ok(Some(bytes)) = lib.store().read(&e.path) {
                if let Ok(s) = serde_json::from_slice::<LiveTimelapseSnapshot>(&bytes) {
                    if matches!(s.state.as_str(), "recording" | "waiting_first_layer")
                        && (s.folder.as_deref() == Some(base)
                            || s.sidecar_path.as_deref() == Some(sidecar.as_str()))
                        && secs_since(&s.updated_at).is_some_and(|age| age <= TIMELAPSE_SNAPSHOT_STALE_SECS)
                    {
                        return true;
                    }
                }
            }
        }
    }
    false
}

/// Returns true if `base_folder` is actively recording a timelapse in memory or in a fresh snapshot.
pub(crate) fn is_timelapse_recording(state: &AppState, base_folder: &str) -> bool {
    let lib = state.library.read().unwrap();
    if let Some(lib) = lib.as_ref() {
        is_timelapse_recording_in(lib, base_folder)
    } else {
        is_timelapse_active_in_memory(base_folder)
    }
}

/// Removes any stale (`> 5 min` or unparseable) `watching/timelapse/*.json` snapshot
/// pointing to `base_folder` when no in-memory recorder is active for it.
pub(crate) fn clear_stale_timelapse_snapshots_in(
    lib: &spoolbook_core::library::Library,
    base_folder: &str,
) {
    let base = base_folder.trim_end_matches('/');
    if is_timelapse_active_in_memory(base) {
        return;
    }
    let sidecar = format!("{base}.json");
    if let Ok(entries) = lib.store().list("watching/timelapse") {
        for e in entries {
            if !e.path.ends_with(".json") {
                continue;
            }
            if let Ok(Some(bytes)) = lib.store().read(&e.path) {
                if let Ok(s) = serde_json::from_slice::<LiveTimelapseSnapshot>(&bytes) {
                    if (s.folder.as_deref() == Some(base)
                        || s.sidecar_path.as_deref() == Some(sidecar.as_str()))
                        && secs_since(&s.updated_at).is_none_or(|age| age > TIMELAPSE_SNAPSHOT_STALE_SECS)
                    {
                        let _ = lib.store().remove(&e.path, Expect::Any);
                    }
                }
            }
        }
    }
}

/// Called when the user manually toggles a printer's light through SpoolBook.
/// Stops automatic timelapse light control for the rest of the active print.
pub(crate) fn note_manual_light_change(printer_id: &str, on: bool) {
    let mut m = mem().lock().unwrap();
    if let Some(p) = m.printers.get_mut(printer_id) {
        p.timelapse.mark_manual_light_change(printer_id, on);
    }
}

fn is_timelapse_light_overridden(printer_id: &str) -> bool {
    let m = mem().lock().unwrap();
    m.printers.get(printer_id).is_some_and(|p| p.timelapse.light_overridden)
}

fn note_auto_light_mem(printer_id: &str, on: bool) {
    let now_s = now_unix_secs();
    let mut m = mem().lock().unwrap();
    if let Some(p) = m.printers.get_mut(printer_id) {
        p.timelapse.note_auto_light(on, now_s);
    }
}

#[derive(Debug, Clone, Default)]
pub(crate) struct TimelapseLive {
    pub online: bool,
    pub state: String,
    pub job_id: Option<String>,
    pub file: Option<String>,
    pub print_id: Option<String>,
    pub layer: Option<u32>,
    pub layers: Option<u32>,
    pub progress: Option<f64>,
    #[allow(dead_code)]
    pub elapsed_s: Option<f64>,
    pub remaining_s: Option<f64>,
    pub light: Option<bool>,
    pub stage_idle: Option<bool>,
    pub has_camera: bool,
    pub interval_secs: u32,
    pub style: String,
    pub light_mode: String,
    /// Seconds to keep recording finish frames after leaving `printing`. 0 = disabled (legacy tests).
    pub finish_secs: u32,
    pub wants_timelapse: bool,
    pub stop_requested: bool,
    pub request_at: Option<String>,
    pub enough_space: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) enum TimelapseAction {
    None,
    StartFailed { started_at: String, reason: &'static str, detail: Option<String> },
    Capture {
        folder: String,
        sidecar_path: String,
        index: usize,
        is_first: bool,
        light_on_start: bool,
        pulse_light: bool,
        light_restore: Option<bool>,
    },
    CaptureBurst {
        folder: String,
        sidecar_path: String,
        index: usize,
        is_first: bool,
        layer: Option<u32>,
        reference: Option<crate::timelapse::GrayBuf>,
        kept_ys: Vec<f64>,
        light_on_start: bool,
        pulse_light: bool,
        light_restore: Option<bool>,
    },
    StartFinishBurst {
        folder: String,
        sidecar_path: String,
        finish_secs: u32,
        keep_light_on: bool,
        light_restore: Option<bool>,
    },
    Finish {
        sidecar_path: String,
        sidecar: Box<crate::media::TimelapseSidecar>,
        restore_light: Option<bool>,
    },
}

#[derive(Debug, Clone, Default)]
pub(crate) struct TimelapseTracker {
    pub recording: bool,
    pub refused: bool,
    pub waiting_first_layer: bool,
    pub stopped_by_user: bool,
    pub was_printing: bool,
    pub last_req_at: Option<String>,
    pub last_fail: Option<(&'static str, Option<String>)>,
    pub companion: String,
    pub folder: String,
    pub sidecar_path: String,
    pub print_id: Option<String>,
    pub job: Option<String>,
    pub file: Option<String>,
    pub started_at: String,
    pub interval_secs: u32,
    pub pacing: String,
    pub style_used: String,
    pub light_mode: String,
    pub light_original: Option<bool>,
    pub light_managed: bool,
    pub light_overridden: bool,
    pub light_expected: Option<bool>,
    pub light_cmd_secs: Option<i64>,
    pub light_held_on: bool,
    pub light_override_dirty: bool,
    pub frame_count: usize,
    /// Next 1-based JPEG filename number to write (never overwrites an existing file on disk).
    pub next_frame_index: usize,
    pub finish_frame_count: usize,
    pub gaps: usize,
    pub last_layer: Option<u32>,
    pub last_capture_secs: Option<i64>,
    pub first_frame: Option<String>,
    pub last_frame: Option<String>,
    pub frame_meta: Vec<crate::media::TimelapseFrameMeta>,
    pub recent_grays: Vec<crate::timelapse::GrayBuf>,
    pub kept_ys: Vec<f64>,
    pub burst_in_flight: bool,
    pub finish_burst_in_flight: bool,
    pub finish_entered: bool,
    pub finish_secs: u32,
    pub print_ended_secs: Option<i64>,
    pub stage_busy_seen: bool,
    pub stage_idle_since_secs: Option<i64>,
    /// First timestamp when recording waited for a camera or disk space to become available.
    pub wait_camera_since_secs: Option<i64>,
    pub wait_space_since_secs: Option<i64>,
    /// Sidecar path and reason of a `"failed"` entry already written for this print, so recovery
    /// replaces it instead of leaving a duplicate entry in Media.
    pub failed_sidecar_path: Option<String>,
    pub failed_reason: Option<&'static str>,
    pub pending_replace_sidecar: Option<String>,
    /// Kept after print end so the finished picture can be appended as the final frame.
    pub last_completed: Option<(String, String)>,
    /// Restart recovery scan throttling: checked once after start, once more when a print begins,
    /// and retried at most once per minute after `HandsOff`.
    pub restart_checked: bool,
    pub restart_checked_printing: bool,
    pub restart_hands_off_secs: Option<i64>,
}

const RESTART_HANDS_OFF_RETRY_SECS: i64 = 60;
const RESTART_LIGHT_RESTORE_MAX_AGE_SECS: i64 = 1800;

impl TimelapseTracker {
    fn normalized_light_mode(mode: &str) -> &'static str {
        match mode {
            "whole_print" => "whole_print",
            "per_frame" => "per_frame",
            _ => "keep",
        }
    }

    pub fn next_frame_index(&self) -> usize {
        self.next_frame_index.max(self.frame_count + 1)
    }

    pub(crate) fn should_check_restart(&self, online: bool, active: bool, now_secs: i64) -> bool {
        if !online
            || self.recording
            || self.finish_burst_in_flight
            || self.was_printing
            || self.stopped_by_user
            || self.refused
        {
            return false;
        }
        if let Some(last) = self.restart_hands_off_secs {
            return now_secs.saturating_sub(last) >= RESTART_HANDS_OFF_RETRY_SECS;
        }
        if active {
            !self.restart_checked_printing
        } else {
            !self.restart_checked
        }
    }

    pub(crate) fn note_restart_check_outcome(
        &mut self,
        active: bool,
        outcome: &ResumeOutcome,
        now_secs: i64,
    ) {
        if matches!(outcome, ResumeOutcome::HandsOff) {
            self.restart_hands_off_secs = Some(now_secs);
            return;
        }
        self.restart_hands_off_secs = None;
        self.restart_checked = true;
        if active {
            self.restart_checked_printing = true;
        }
    }

    pub fn mark_manual_light_change(&mut self, printer_id: &str, on: bool) {
        if self.recording || self.finish_burst_in_flight {
            if !self.light_overridden {
                eprintln!("[timelapse-light] printer={printer_id} manual light change (on={on}), stopping automatic light control for this print");
                self.light_override_dirty = true;
            }
            self.light_overridden = true;
            self.light_held_on = false;
            self.light_expected = Some(on);
        }
    }

    pub fn note_auto_light(&mut self, on: bool, now_secs: i64) {
        self.light_expected = Some(on);
        self.light_cmd_secs = Some(now_secs);
    }

    fn check_external_light_change(&mut self, companion: &str, live_light: Option<bool>, now_secs: i64) {
        if !(self.recording || self.finish_burst_in_flight) || self.light_overridden || self.light_mode == "keep" || self.light_mode.is_empty() {
            return;
        }
        if let (Some(obs), Some(exp)) = (live_light, self.light_expected) {
            if obs != exp && self.light_cmd_secs.is_none_or(|t| now_secs.saturating_sub(t) >= LIGHT_MANUAL_GRACE_SECS) {
                self.light_overridden = true;
                self.light_override_dirty = true;
                self.light_held_on = false;
                self.light_expected = Some(obs);
                eprintln!(
                    "[timelapse-light] printer={companion} external light change observed (expected={exp} actual={obs}), stopping automatic light control for this print"
                );
            }
        }
    }

    pub fn restore_light_target(&mut self) -> Option<bool> {
        if self.light_managed && !self.light_overridden && self.light_held_on {
            self.light_held_on = false;
            return Some(self.light_original.unwrap_or(false));
        }
        None
    }

    pub fn should_enter_finish_burst(live: &TimelapseLive) -> bool {
        if let (Some(l), Some(ls)) = (live.layer, live.layers) {
            if ls > 0 && l >= ls {
                return true;
            }
        }
        if let Some(rem) = live.remaining_s {
            if rem.is_finite() && rem >= 0.0 && rem <= FINISH_BURST_REMAINING_SECS {
                return true;
            }
        }
        if let Some(p) = live.progress {
            if p.is_finite() && p >= FINISH_BURST_PROGRESS_THRESH {
                return true;
            }
        }
        false
    }

    /// Evaluates whether an active finish burst should keep capturing frames at `now_secs`.
    pub fn should_continue_finish_burst(&mut self, live: &TimelapseLive, now_secs: i64) -> bool {
        if !live.online || live.stop_requested || self.finish_frame_count >= TIMELAPSE_FINISH_FRAME_CAP {
            return false;
        }
        if matches!(live.state.as_str(), "printing" | "paused") {
            // If we already observed print end and it's printing again, a new print started.
            return self.print_ended_secs.is_none();
        }
        if matches!(live.state.as_str(), "cancelled" | "error") {
            return false;
        }
        let ended_at = *self.print_ended_secs.get_or_insert(now_secs);
        if live.stage_idle == Some(false) {
            self.stage_busy_seen = true;
            self.stage_idle_since_secs = None;
        } else if self.stage_busy_seen && self.stage_idle_since_secs.is_none() {
            self.stage_idle_since_secs = Some(now_secs);
        }
        let wait_secs = if self.finish_secs == 0 {
            DEFAULT_TIMELAPSE_FINISH_SECS
        } else {
            self.finish_secs.clamp(10, 120)
        } as i64;
        let base_done = now_secs.saturating_sub(ended_at) >= wait_secs;
        let stage_done = if !self.stage_busy_seen {
            true
        } else if live.stage_idle == Some(false) {
            false
        } else {
            self.stage_idle_since_secs.is_some_and(|t| now_secs.saturating_sub(t) >= FINISH_STAGE_TAIL_SECS)
        };
        !(base_done && stage_done)
    }

    pub fn record_capture_ok(
        &mut self,
        frame_path: String,
        now_secs: i64,
        layer: Option<u32>,
        score: Option<f64>,
        gray: Option<crate::timelapse::GrayBuf>,
        toolhead_y: Option<f64>,
    ) {
        if self.first_frame.is_none() {
            self.first_frame = Some(frame_path.clone());
        }
        if let Some(s) = score {
            let file = frame_path.rsplit('/').next().unwrap_or(&frame_path).to_string();
            self.frame_meta.push(crate::media::TimelapseFrameMeta {
                file,
                score: Some(s),
                ..Default::default()
            });
        }
        if let Some(g) = gray {
            self.recent_grays.push(g);
            if self.recent_grays.len() > 3 {
                self.recent_grays.remove(0);
            }
        }
        if let Some(y) = toolhead_y.filter(|v| v.is_finite()) {
            self.kept_ys.push(y);
        }
        let file_num = parse_frame_number(&frame_path).unwrap_or(self.frame_count + 1);
        self.last_frame = Some(frame_path);
        self.frame_count += 1;
        self.next_frame_index = self.next_frame_index.max(file_num + 1).max(self.frame_count + 1);
        self.last_capture_secs = Some(now_secs);
        self.last_layer = layer;
    }

    pub fn record_finish_frame_ok(&mut self, frame_path: String, now_secs: i64, layer: Option<u32>) {
        if self.first_frame.is_none() {
            self.first_frame = Some(frame_path.clone());
        }
        let file = frame_path.rsplit('/').next().unwrap_or(&frame_path).to_string();
        self.frame_meta.push(crate::media::TimelapseFrameMeta {
            file,
            phase: Some("finish".into()),
            steady: Some(false),
            ..Default::default()
        });
        let file_num = parse_frame_number(&frame_path).unwrap_or(self.frame_count + 1);
        self.last_frame = Some(frame_path);
        self.frame_count += 1;
        self.next_frame_index = self.next_frame_index.max(file_num + 1).max(self.frame_count + 1);
        self.finish_frame_count += 1;
        self.last_capture_secs = Some(now_secs);
        if layer.is_some() {
            self.last_layer = layer;
        }
    }

    pub fn record_capture_gap(&mut self, now_secs: i64, layer: Option<u32>) {
        self.gaps += 1;
        self.last_capture_secs = Some(now_secs);
        if layer.is_some() {
            self.last_layer = layer;
        }
    }

    pub fn build_sidecar(&self, status: &str, ended_at: Option<String>, reason: Option<&str>, detail: Option<String>) -> crate::media::TimelapseSidecar {
        crate::media::TimelapseSidecar {
            schema: 1,
            kind: "timelapse".into(),
            companion: self.companion.clone(),
            job: self.job.clone(),
            file: self.file.clone(),
            status: status.into(),
            started_at: self.started_at.clone(),
            ended_at,
            print_id: self.print_id.clone(),
            model_id: None,
            folder: if self.frame_count > 0 { Some(self.folder.clone()) } else { None },
            frame_count: self.frame_count,
            interval_secs: Some(self.interval_secs),
            pacing: Some(self.pacing.clone()),
            style_used: if self.style_used.is_empty() { None } else { Some(self.style_used.clone()) },
            gaps: self.gaps,
            first_frame: self.first_frame.clone(),
            last_frame: self.last_frame.clone(),
            frames: self.frame_meta.clone(),
            trim: None,
            export: None,
            reason: reason.map(String::from),
            reason_detail: detail,
            stale_closed: false,
            last_layer: self.last_layer,
            light_mode: if self.light_mode.is_empty() { None } else { Some(self.light_mode.clone()) },
            light_original: self.light_original,
            light_overridden: self.light_overridden,
            kept_ys: self.kept_ys.clone(),
        }
    }

    pub fn snapshot(&self, companion: &str, now_iso: &str) -> LiveTimelapseSnapshot {
        let (state, reason, reason_detail) = if self.recording || self.finish_burst_in_flight {
            ("recording".to_string(), None, None)
        } else if self.waiting_first_layer {
            ("waiting_first_layer".to_string(), None, None)
        } else if self.stopped_by_user {
            ("stopped".to_string(), None, None)
        } else if let Some((r, d)) = &self.last_fail {
            ("failed".to_string(), Some((*r).to_string()), d.clone())
        } else {
            ("off".to_string(), None, None)
        };
        LiveTimelapseSnapshot {
            printer: companion.to_string(),
            state,
            frame_count: self.frame_count,
            style_used: if self.style_used.is_empty() { None } else { Some(self.style_used.clone()) },
            pacing: if self.pacing.is_empty() { None } else { Some(self.pacing.clone()) },
            interval_secs: if self.interval_secs > 0 { Some(self.interval_secs) } else { None },
            last_frame: self.last_frame.clone(),
            sidecar_path: if self.sidecar_path.is_empty() { None } else { Some(self.sidecar_path.clone()) },
            folder: if self.folder.is_empty() { None } else { Some(self.folder.clone()) },
            started_at: if self.started_at.is_empty() { None } else { Some(self.started_at.clone()) },
            reason,
            reason_detail,
            light_mode: if self.light_mode.is_empty() { None } else { Some(self.light_mode.clone()) },
            light_overridden: self.light_overridden,
            finishing: self.finish_burst_in_flight,
            runner_device: None,
            updated_at: now_iso.to_string(),
        }
    }

    fn reset_active_state(&mut self) {
        self.recording = false;
        self.waiting_first_layer = false;
        self.burst_in_flight = false;
        self.finish_burst_in_flight = false;
        self.finish_entered = false;
        self.finish_frame_count = 0;
        self.next_frame_index = 0;
        self.print_ended_secs = None;
        self.stage_busy_seen = false;
        self.stage_idle_since_secs = None;
        self.light_managed = false;
        self.light_held_on = false;
        self.light_override_dirty = false;
        self.light_expected = None;
        self.light_cmd_secs = None;
        self.recent_grays.clear();
        self.kept_ys.clear();
    }

    fn finish_stopped(&mut self, now_iso: &str) -> TimelapseAction {
        let restore_light = self.restore_light_target();
        let sidecar_path = self.sidecar_path.clone();
        let sc = self.build_sidecar("stopped", Some(now_iso.to_string()), None, None);
        if self.frame_count > 0 {
            self.last_completed = Some((self.folder.clone(), sidecar_path.clone()));
        }
        self.reset_active_state();
        self.stopped_by_user = true;
        TimelapseAction::Finish { sidecar_path, sidecar: Box::new(sc), restore_light }
    }

    pub fn complete_finish_burst(&mut self, final_state: &str, stopped: bool, now_iso: &str) -> (String, crate::media::TimelapseSidecar, Option<bool>) {
        let restore_light = self.restore_light_target();
        let status = if stopped {
            "stopped".to_string()
        } else {
            outcome_from_live(final_state, None)
        };
        let reason = if self.frame_count == 0 { Some("camera_failed") } else { None };
        let sidecar_path = self.sidecar_path.clone();
        let sc = self.build_sidecar(&status, Some(now_iso.to_string()), reason, None);
        if self.frame_count > 0 {
            self.last_completed = Some((self.folder.clone(), sidecar_path.clone()));
        }
        self.reset_active_state();
        self.refused = false;
        if stopped {
            self.stopped_by_user = true;
        } else {
            self.was_printing = false;
            self.stopped_by_user = false;
            self.last_req_at = None;
            self.last_fail = None;
        }
        (sidecar_path, sc, restore_light)
    }

    fn begin_finish_burst(&mut self, finish_secs: u32, now_secs: i64) -> TimelapseAction {
        self.finish_entered = true;
        self.finish_burst_in_flight = true;
        self.finish_secs = finish_secs.clamp(10, 120);
        self.finish_frame_count = 0;
        self.print_ended_secs = None;
        self.stage_busy_seen = false;
        self.stage_idle_since_secs = None;

        let keep_light_on = self.light_mode == "per_frame" && !self.light_overridden;
        if keep_light_on {
            self.light_held_on = true;
            self.note_auto_light(true, now_secs);
        }
        let light_restore = if (self.light_mode == "whole_print" || self.light_mode == "per_frame") && !self.light_overridden {
            Some(self.light_original.unwrap_or(false))
        } else {
            None
        };
        TimelapseAction::StartFinishBurst {
            folder: self.folder.clone(),
            sidecar_path: self.sidecar_path.clone(),
            finish_secs: self.finish_secs,
            keep_light_on,
            light_restore,
        }
    }

    pub fn step(&mut self, companion: &str, live: &TimelapseLive, now_secs: i64, now_iso: &str) -> TimelapseAction {
        if !live.online {
            return TimelapseAction::None;
        }
        self.check_external_light_change(companion, live.light, now_secs);

        if self.finish_burst_in_flight {
            // The dedicated finish-burst thread polls live state every ~1 s and finalizes when done.
            return TimelapseAction::None;
        }

        if live.state == "paused" {
            self.was_printing = true;
            if live.stop_requested {
                self.stopped_by_user = true;
                self.last_req_at = live.request_at.clone();
                if self.recording && !self.burst_in_flight {
                    return self.finish_stopped(now_iso);
                }
            }
            // Pause: no frames captured, keep recording state intact.
            return TimelapseAction::None;
        }
        if live.state == "printing" {
            self.was_printing = true;
            let fresh_start = live.wants_timelapse
                && !live.stop_requested
                && live.request_at.is_some()
                && live.request_at != self.last_req_at;
            if fresh_start {
                self.stopped_by_user = false;
                self.refused = false;
                self.last_fail = None;
                self.wait_camera_since_secs = None;
                self.wait_space_since_secs = None;
                self.failed_reason = None;
                self.last_req_at = live.request_at.clone();
            }
            if live.stop_requested {
                self.stopped_by_user = true;
                self.waiting_first_layer = false;
                self.last_req_at = live.request_at.clone();
                if self.recording {
                    if self.burst_in_flight {
                        return TimelapseAction::None;
                    }
                    return self.finish_stopped(now_iso);
                }
                return TimelapseAction::None;
            }
            let want_steady = live.style == "steady";
            if !self.recording {
                if self.stopped_by_user || self.refused || !live.wants_timelapse {
                    return TimelapseAction::None;
                }
                if !live.has_camera {
                    self.wait_space_since_secs = None;
                    self.waiting_first_layer = false;
                    if self.failed_reason == Some("no_camera") {
                        return TimelapseAction::None;
                    }
                    let since = *self.wait_camera_since_secs.get_or_insert(now_secs);
                    if now_secs.saturating_sub(since) < TIMELAPSE_CAMERA_WAIT_SECS {
                        return TimelapseAction::None;
                    }
                    self.failed_reason = Some("no_camera");
                    let (_, sc_path) = crate::media::timelapse_paths(companion, now_iso);
                    self.failed_sidecar_path = Some(sc_path);
                    self.last_fail = Some(("no_camera", None));
                    return TimelapseAction::StartFailed {
                        started_at: now_iso.to_string(),
                        reason: "no_camera",
                        detail: None,
                    };
                }
                self.wait_camera_since_secs = None;
                if !live.enough_space {
                    self.waiting_first_layer = false;
                    if self.failed_reason == Some("low_space") {
                        return TimelapseAction::None;
                    }
                    let since = *self.wait_space_since_secs.get_or_insert(now_secs);
                    if now_secs.saturating_sub(since) < TIMELAPSE_CAMERA_WAIT_SECS {
                        return TimelapseAction::None;
                    }
                    self.failed_reason = Some("low_space");
                    let (_, sc_path) = crate::media::timelapse_paths(companion, now_iso);
                    self.failed_sidecar_path = Some(sc_path);
                    let detail = Some("Less than 2 GB free in the library folder.".into());
                    self.last_fail = Some(("low_space", detail.clone()));
                    return TimelapseAction::StartFailed {
                        started_at: now_iso.to_string(),
                        reason: "low_space",
                        detail,
                    };
                }
                self.wait_space_since_secs = None;
                if want_steady && live.layer == Some(0) {
                    self.waiting_first_layer = true;
                    return TimelapseAction::None;
                }
                let (folder, sidecar_path) = crate::media::timelapse_paths(companion, now_iso);
                let lmode = Self::normalized_light_mode(&live.light_mode);
                self.recording = true;
                self.waiting_first_layer = false;
                self.last_fail = None;
                self.failed_reason = None;
                self.pending_replace_sidecar = self.failed_sidecar_path.take();
                self.companion = companion.to_string();
                self.folder = folder.clone();
                self.sidecar_path = sidecar_path.clone();
                self.job = live.job_id.clone();
                self.file = live.file.clone();
                self.print_id = live.print_id.clone();
                self.started_at = now_iso.to_string();
                self.interval_secs = live.interval_secs.clamp(5, 120);
                self.light_mode = lmode.to_string();
                self.light_original = Some(live.light.unwrap_or(false));
                self.light_managed = lmode != "keep";
                self.light_overridden = false;
                self.light_override_dirty = false;
                self.light_expected = live.light;
                self.light_cmd_secs = None;
                self.light_held_on = lmode == "whole_print";
                if lmode == "whole_print" {
                    self.note_auto_light(true, now_secs);
                }
                self.frame_count = 0;
                self.next_frame_index = 1;
                self.finish_frame_count = 0;
                self.gaps = 0;
                self.last_layer = None;
                self.last_capture_secs = None;
                self.first_frame = None;
                self.last_frame = None;
                self.frame_meta.clear();
                self.recent_grays.clear();
                self.kept_ys.clear();
                self.burst_in_flight = false;
                self.finish_burst_in_flight = false;
                self.finish_entered = false;
                self.finish_secs = live.finish_secs;
                self.print_ended_secs = None;
                self.stage_busy_seen = false;
                self.stage_idle_since_secs = None;
                self.last_completed = None;

                let light_on_start = lmode == "whole_print";
                let pulse_light = lmode == "per_frame";
                let light_restore = if pulse_light { self.light_original } else { None };

                if want_steady {
                    if live.layer.is_some() {
                        self.pacing = "layer".into();
                        self.style_used = "steady".into();
                        self.burst_in_flight = true;
                        return TimelapseAction::CaptureBurst {
                            folder,
                            sidecar_path,
                            index: 1,
                            is_first: true,
                            layer: live.layer,
                            reference: None,
                            kept_ys: Vec::new(),
                            light_on_start,
                            pulse_light,
                            light_restore,
                        };
                    }
                    self.pacing = "interval".into();
                    self.style_used = "interval_fallback".into();
                    return TimelapseAction::Capture {
                        folder,
                        sidecar_path,
                        index: 1,
                        is_first: true,
                        light_on_start,
                        pulse_light,
                        light_restore,
                    };
                }
                self.pacing = if live.layer.is_some() { "layer".into() } else { "interval".into() };
                self.style_used = "interval".into();
                return TimelapseAction::Capture {
                    folder,
                    sidecar_path,
                    index: 1,
                    is_first: true,
                    light_on_start,
                    pulse_light,
                    light_restore,
                };
            }

            if self.burst_in_flight {
                return TimelapseAction::None;
            }

            // Already recording: enforce 6000 frame cap.
            if self.frame_count >= TIMELAPSE_FRAME_CAP {
                let restore_light = self.restore_light_target();
                let sidecar_path = self.sidecar_path.clone();
                let sc = self.build_sidecar("complete", Some(now_iso.to_string()), Some("frame_cap"), None);
                self.last_completed = Some((self.folder.clone(), sidecar_path.clone()));
                self.reset_active_state();
                self.refused = true; // don't restart mid-print
                return TimelapseAction::Finish { sidecar_path, sidecar: Box::new(sc), restore_light };
            }

            // Update job/file if reported later.
            if self.job.is_none() && live.job_id.is_some() {
                self.job = live.job_id.clone();
            }
            if self.file.is_none() && live.file.is_some() {
                self.file = live.file.clone();
            }
            if self.print_id.is_none() && live.print_id.is_some() {
                self.print_id = live.print_id.clone();
            }

            // Approaching the end of the print: switch to ~1/s finish burst.
            if !self.finish_entered && live.finish_secs > 0 && Self::should_enter_finish_burst(live) {
                return self.begin_finish_burst(live.finish_secs, now_secs);
            }

            let pulse_light = self.light_mode == "per_frame" && !self.light_overridden;
            let light_restore = if pulse_light { self.light_original } else { None };

            if want_steady {
                if let Some(layer) = live.layer {
                    self.pacing = "layer".into();
                    self.style_used = "steady".into();
                    let increased = self.last_layer.is_none_or(|prev| layer > prev);
                    let gap_ok = self.last_capture_secs.is_none_or(|t| now_secs.saturating_sub(t) >= TIMELAPSE_MIN_LAYER_GAP_SECS);
                    if !increased || !gap_ok {
                        return TimelapseAction::None;
                    }
                    if !live.has_camera {
                        self.record_capture_gap(now_secs, live.layer);
                        return TimelapseAction::None;
                    }
                    let reference = crate::timelapse::pixel_median(&self.recent_grays);
                    self.burst_in_flight = true;
                    return TimelapseAction::CaptureBurst {
                        folder: self.folder.clone(),
                        sidecar_path: self.sidecar_path.clone(),
                        index: self.next_frame_index(),
                        is_first: false,
                        layer: Some(layer),
                        reference,
                        kept_ys: self.kept_ys.clone(),
                        light_on_start: false,
                        pulse_light,
                        light_restore,
                    };
                }
                self.pacing = "interval".into();
                if self.style_used != "steady" {
                    self.style_used = "interval_fallback".into();
                }
                let due = self.last_capture_secs.is_none_or(|t| now_secs.saturating_sub(t) >= self.interval_secs as i64);
                if !due {
                    return TimelapseAction::None;
                }
                if !live.has_camera {
                    self.record_capture_gap(now_secs, None);
                    return TimelapseAction::None;
                }
                return TimelapseAction::Capture {
                    folder: self.folder.clone(),
                    sidecar_path: self.sidecar_path.clone(),
                    index: self.next_frame_index(),
                    is_first: false,
                    light_on_start: false,
                    pulse_light,
                    light_restore,
                };
            }

            self.style_used = "interval".into();
            let due = if let Some(layer) = live.layer {
                self.pacing = "layer".into();
                let changed = self.last_layer != Some(layer);
                let gap_ok = self.last_capture_secs.is_none_or(|t| now_secs.saturating_sub(t) >= TIMELAPSE_MIN_LAYER_GAP_SECS);
                changed && gap_ok
            } else {
                self.pacing = "interval".into();
                self.last_capture_secs.is_none_or(|t| now_secs.saturating_sub(t) >= self.interval_secs as i64)
            };
            if !due {
                return TimelapseAction::None;
            }
            if !live.has_camera {
                self.record_capture_gap(now_secs, live.layer);
                return TimelapseAction::None;
            }
            return TimelapseAction::Capture {
                folder: self.folder.clone(),
                sidecar_path: self.sidecar_path.clone(),
                index: self.next_frame_index(),
                is_first: false,
                light_on_start: false,
                pulse_light,
                light_restore,
            };
        }

        // Print ended / cancelled / error / idle.
        if self.recording && !self.finish_entered && live.finish_secs > 0 && matches!(live.state.as_str(), "complete" | "idle") {
            let action = self.begin_finish_burst(live.finish_secs, now_secs);
            self.print_ended_secs = Some(now_secs);
            if live.stage_idle == Some(false) {
                self.stage_busy_seen = true;
            }
            return action;
        }
        self.was_printing = false;
        self.waiting_first_layer = false;
        self.stopped_by_user = false;
        self.last_req_at = None;
        self.last_fail = None;
        self.wait_camera_since_secs = None;
        self.wait_space_since_secs = None;
        self.failed_sidecar_path = None;
        self.failed_reason = None;
        self.pending_replace_sidecar = None;
        self.light_override_dirty = false;
        if self.recording {
            let restore_light = self.restore_light_target();
            let status = outcome_from_live(&live.state, None);
            let reason = if self.frame_count == 0 { Some("camera_failed") } else { None };
            let sidecar_path = self.sidecar_path.clone();
            let sc = self.build_sidecar(&status, Some(now_iso.to_string()), reason, None);
            if self.frame_count > 0 {
                self.last_completed = Some((self.folder.clone(), sidecar_path.clone()));
            }
            self.reset_active_state();
            self.refused = false;
            return TimelapseAction::Finish { sidecar_path, sidecar: Box::new(sc), restore_light };
        }
        self.refused = false;
        TimelapseAction::None
    }
}

/// Lines up a finished timelapse's pictures, then makes its video. The finished
/// picture joins the timelapse a little after the print ends and comes through
/// here again, so the video waits `video_after` and only the latest call makes it.
fn finish_timelapse(host: Host, folder: String, video_after: Duration) {
    static LATEST: OnceLock<Mutex<HashMap<String, u64>>> = OnceLock::new();
    let latest = || LATEST.get_or_init(Default::default).lock().unwrap();
    let turn = {
        let mut l = latest();
        let n = l.entry(folder.clone()).or_default();
        *n += 1;
        *n
    };
    std::thread::spawn(move || {
        let state = host.state();
        let _ = crate::media::media_timelapse_analyse_now(state, &folder);
        std::thread::sleep(video_after);
        {
            let mut l = latest();
            if l.get(&folder) != Some(&turn) {
                return;
            }
            l.remove(&folder);
        }
        if load_settings(state).is_ok_and(|(s, _)| s.timelapse_video) {
            if let Err(e) = crate::media::media_timelapse_export_now(state, &folder, None, None) {
                eprintln!("No video for {folder}: {e}");
            }
        }
    });
}

/// How long a finished printer may still add its finished picture.
fn finished_picture_due(state: &AppState, id: &str) -> Duration {
    let wait = printers(state)
        .iter()
        .find(|r| r.record.get("id").and_then(Value::as_str) == Some(id))
        .map(|r| printer_watch(&r.record).finished_wait_secs.unwrap_or_else(|| default_finished_wait_secs(&r.record)))
        .unwrap_or(30);
    Duration::from_secs(wait as u64 + 30)
}

#[allow(clippy::too_many_arguments)]
fn spawn_steady_burst(
    host: Host,
    id: String,
    folder: String,
    sidecar_path: String,
    index: usize,
    is_first: bool,
    layer: Option<u32>,
    reference: Option<crate::timelapse::GrayBuf>,
    kept_ys: Vec<f64>,
    light_on_start: bool,
    pulse_light: bool,
    light_restore: Option<bool>,
) {
    std::thread::spawn(move || {
        let state = host.state();

        if light_on_start && !is_timelapse_light_overridden(&id) {
            if crate::scrying::light_auto(state, &id, true).is_ok() {
                note_auto_light_mem(&id, true);
            }
        }
        let mut pulsed = false;
        if pulse_light && !is_timelapse_light_overridden(&id) {
            if crate::scrying::light_auto(state, &id, true).is_ok() {
                note_auto_light_mem(&id, true);
                pulsed = true;
                std::thread::sleep(PER_FRAME_EXPOSURE_WAIT);
            }
        }

        let started = Instant::now();
        let mut raw_frames: Vec<Vec<u8>> = Vec::with_capacity(BURST_MAX_FRAMES);
        let mut candidates: Vec<crate::timelapse::BurstCandidate> = Vec::with_capacity(BURST_MAX_FRAMES);

        while candidates.len() < BURST_MAX_FRAMES && started.elapsed() < BURST_MAX_DURATION {
            let shot_started = Instant::now();
            let live_now = crate::scrying::live_one(state, &id);
            if let Some(ref l) = live_now {
                if !l.online || l.state != "printing" {
                    break;
                }
            }
            if let Ok(url) = crate::scrying::camera_now(state, &id) {
                if let Ok((_, bytes)) = decode_data_url(&url) {
                    if let Ok(gray) = crate::timelapse::decode_gray(&bytes, crate::timelapse::BURST_WIDTH) {
                        let toolhead_y = live_now.and_then(|l| l.toolhead_pos).map(|p| p[1]);
                        raw_frames.push(bytes);
                        candidates.push(crate::timelapse::BurstCandidate { gray, toolhead_y });
                    }
                }
            }
            if candidates.len() >= BURST_MAX_FRAMES || started.elapsed() >= BURST_MAX_DURATION {
                break;
            }
            let elapsed = shot_started.elapsed();
            if elapsed < BURST_MIN_GAP {
                let remain = BURST_MIN_GAP - elapsed;
                let left = BURST_MAX_DURATION.saturating_sub(started.elapsed());
                std::thread::sleep(remain.min(left));
            }
        }

        if pulsed && !is_timelapse_light_overridden(&id) {
            if let Some(restore) = light_restore {
                if crate::scrying::light_auto(state, &id, restore).is_ok() {
                    note_auto_light_mem(&id, restore);
                }
            }
        }

        let now_s = now_unix_secs();
        let now_iso = now_rfc3339();
        let picked = crate::timelapse::pick_burst_frame(&candidates, reference.as_ref(), &kept_ys);
        let saved = picked.and_then(|(best_idx, score)| {
            let jpeg = crate::media::encode_jpeg_max_1280(&raw_frames[best_idx]).ok()?;
            let frame_path = {
                let lib = state.library.read().unwrap();
                let lib = lib.as_ref()?;
                crate::media::save_timelapse_frame_in(lib, &folder, index, &jpeg).ok()?
            };
            let winner_gray = candidates[best_idx].gray.clone();
            let winner_y = candidates[best_idx].toolhead_y;
            Some((frame_path, score, winner_gray, winner_y))
        });

        let (write_sc, snap) = {
            let mut m = mem().lock().unwrap();
            let p = m.printers.entry(id.clone()).or_default();
            p.timelapse.burst_in_flight = false;
            let sc = match saved {
                Some((frame_path, score, winner_gray, winner_y)) => {
                    p.timelapse.record_capture_ok(frame_path, now_s, layer, Some(score), Some(winner_gray), winner_y);
                    if is_first || index <= 3 || index.is_multiple_of(5) {
                        Some(p.timelapse.build_sidecar("recording", None, None, None))
                    } else {
                        None
                    }
                }
                None => {
                    p.timelapse.record_capture_gap(now_s, layer);
                    None
                }
            };
            (sc, p.timelapse.snapshot(&id, &now_iso).with_runner_device(Some(crate::vault::device(state))))
        };
        if let Some(sc) = write_sc {
            let lib = state.library.read().unwrap();
            if let Some(lib) = lib.as_ref() {
                let _ = crate::media::save_timelapse_sidecar_in(lib, &sidecar_path, &sc);
            }
        }
        let _ = write_json(state, &live_timelapse_path(&id), &snap);
    });
}

fn spawn_finish_burst(
    host: Host,
    id: String,
    folder: String,
    sidecar_path: String,
    finish_secs: u32,
    keep_light_on: bool,
    light_restore: Option<bool>,
) {
    std::thread::spawn(move || {
        let state = host.state();

        if keep_light_on && !is_timelapse_light_overridden(&id) {
            if crate::scrying::light_auto(state, &id, true).is_ok() {
                note_auto_light_mem(&id, true);
            }
        }

        let mut last_state = String::from("complete");
        let mut stopped = false;

        loop {
            let loop_started = Instant::now();
            let now_s = now_unix_secs();
            let now_iso = now_rfc3339();
            let live_opt = crate::scrying::live_one(state, &id);
            let req: Option<JobTimelapseRequest> = read_json(state, &job_request_path(&id));
            let stop_req = req.as_ref().is_some_and(|r| r.stop_requested);
            if stop_req {
                stopped = true;
            }

            let Some(live) = live_opt else {
                break;
            };
            last_state = live.state.clone();
            let tl_live = TimelapseLive {
                online: live.online,
                state: live.state.clone(),
                layer: live.layer,
                layers: live.layers,
                progress: live.progress,
                remaining_s: live.remaining_s,
                light: live.light,
                stage_idle: live.stage_idle,
                has_camera: live.camera,
                finish_secs,
                stop_requested: stop_req,
                ..Default::default()
            };

            let (keep_going, next_index) = {
                let mut m = mem().lock().unwrap();
                let p = m.printers.entry(id.clone()).or_default();
                p.timelapse.check_external_light_change(&id, live.light, now_s);
                let cont = p.timelapse.should_continue_finish_burst(&tl_live, now_s);
                (cont, p.timelapse.next_frame_index())
            };
            if !keep_going {
                break;
            }

            if live.camera {
                if let Ok(jpeg) = crate::scrying::camera_now(state, &id).and_then(|url| {
                    let (_, bytes) = decode_data_url(&url)?;
                    crate::media::encode_jpeg_max_1280(&bytes)
                }) {
                    let frame_res = {
                        let lib = state.library.read().unwrap();
                        lib.as_ref().ok_or_else(|| "No library".into()).and_then(|lib| {
                            crate::media::save_timelapse_frame_in(lib, &folder, next_index, &jpeg)
                        })
                    };
                    if let Ok(frame_path) = frame_res {
                        let (write_sc, snap) = {
                            let mut m = mem().lock().unwrap();
                            let p = m.printers.entry(id.clone()).or_default();
                            p.timelapse.record_finish_frame_ok(frame_path, now_s, live.layer);
                            let sc = if p.timelapse.finish_frame_count == 1 || p.timelapse.finish_frame_count.is_multiple_of(5) {
                                Some(p.timelapse.build_sidecar("recording", None, None, None))
                            } else {
                                None
                            };
                            (sc, p.timelapse.snapshot(&id, &now_iso).with_runner_device(Some(crate::vault::device(state))))
                        };
                        if let Some(sc) = write_sc {
                            let lib = state.library.read().unwrap();
                            if let Some(lib) = lib.as_ref() {
                                let _ = crate::media::save_timelapse_sidecar_in(lib, &sidecar_path, &sc);
                            }
                        }
                        let _ = write_json(state, &live_timelapse_path(&id), &snap);
                    }
                }
            }

            let elapsed = loop_started.elapsed();
            let target = Duration::from_secs(1);
            if elapsed < target {
                std::thread::sleep(target - elapsed);
            }
        }

        let now_iso = now_rfc3339();
        let (final_sidecar_path, final_sidecar, restore_target) = {
            let mut m = mem().lock().unwrap();
            let p = m.printers.entry(id.clone()).or_default();
            p.timelapse.complete_finish_burst(&last_state, stopped, &now_iso)
        };
        let restore = restore_target.or_else(|| {
            if !is_timelapse_light_overridden(&id) { light_restore } else { None }
        });
        if let Some(on) = restore {
            let _ = crate::scrying::light_auto(state, &id, on);
        }

        let has_frames = final_sidecar.frame_count > 0;
        let final_folder = final_sidecar.folder.clone();
        {
            let lib = state.library.read().unwrap();
            if let Some(lib) = lib.as_ref() {
                let _ = crate::media::save_timelapse_sidecar_in(lib, &final_sidecar_path, &final_sidecar);
            }
        }
        clear_live_timelapse_snapshot(state, &id);
        if !stopped {
            clear_job_timelapse_request(state, &id);
        }
        if has_frames {
            if let Some(f) = final_folder {
                finish_timelapse(host.clone(), f, finished_picture_due(state, &id));
            }
        }
    });
}

pub(crate) fn parse_frame_number(path: &str) -> Option<usize> {
    let name = path.rsplit('/').next()?;
    let stem = name.strip_suffix(".jpg")?;
    if stem.is_empty() || !stem.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    stem.parse::<usize>().ok()
}

fn has_jpeg_soi_eoi(bytes: &[u8]) -> bool {
    bytes.len() >= 4
        && bytes[0] == 0xFF
        && bytes[1] == 0xD8
        && bytes[bytes.len() - 2] == 0xFF
        && bytes[bytes.len() - 1] == 0xD9
}

#[derive(Debug, Default)]
pub(crate) struct DiskFrameScan {
    pub valid_count: usize,
    pub highest_file_num: usize,
    pub first_frame: Option<String>,
    pub last_frame: Option<String>,
    pub last_mtime_secs: Option<i64>,
    pub valid_files: std::collections::HashSet<String>,
    pub recent_grays: Vec<crate::timelapse::GrayBuf>,
}

pub(crate) fn scan_timelapse_frames_in(
    lib: &spoolbook_core::library::Library,
    folder: &str,
) -> DiskFrameScan {
    let mut out = DiskFrameScan::default();
    let Ok(entries) = lib.store().list(folder) else {
        return out;
    };
    let mut candidates: Vec<(usize, String, Option<i64>)> = Vec::new();
    for e in entries {
        let Some(num) = parse_frame_number(&e.path) else {
            continue;
        };
        if num > out.highest_file_num {
            out.highest_file_num = num;
        }
        if e.size < 4 {
            continue;
        }
        let mtime = e.modified.map(|ns| (ns / 1_000_000_000) as i64);
        candidates.push((num, e.path, mtime));
    }
    candidates.sort_by_key(|(n, _, _)| *n);

    // Only read from the end backwards: drop any half-written/corrupt trailing picture(s)
    // and collect up to the last 3 valid GrayBufs for steady alignment.
    let mut rev_grays: Vec<crate::timelapse::GrayBuf> = Vec::new();
    while let Some(last) = candidates.last() {
        let decoded = lib
            .store()
            .read(&last.1)
            .ok()
            .flatten()
            .filter(|b| has_jpeg_soi_eoi(b))
            .and_then(|b| crate::timelapse::decode_gray(&b, crate::timelapse::BURST_WIDTH).ok());
        if let Some(g) = decoded {
            rev_grays.push(g);
            break;
        } else {
            candidates.pop();
        }
    }
    if candidates.len() >= 2 {
        for item in candidates[..candidates.len() - 1].iter().rev() {
            if rev_grays.len() >= 3 {
                break;
            }
            if let Ok(Some(bytes)) = lib.store().read(&item.1) {
                if has_jpeg_soi_eoi(&bytes) {
                    if let Ok(g) = crate::timelapse::decode_gray(&bytes, crate::timelapse::BURST_WIDTH) {
                        rev_grays.push(g);
                    }
                }
            }
        }
    }
    rev_grays.reverse();

    out.valid_count = candidates.len();
    out.first_frame = candidates.first().map(|(_, p, _)| p.clone());
    out.last_frame = candidates.last().map(|(_, p, _)| p.clone());
    out.last_mtime_secs = candidates.last().and_then(|(_, _, m)| *m);
    out.valid_files = candidates
        .iter()
        .filter_map(|(_, p, _)| p.rsplit('/').next().map(str::to_string))
        .collect();
    out.recent_grays = rev_grays;
    out
}

pub(crate) fn is_timelapse_owned_by_other_in(
    lib: &spoolbook_core::library::Library,
    companion: &str,
    folder: Option<&str>,
    my_device: &str,
    now_secs: i64,
) -> bool {
    let Ok(entries) = lib.store().list("watching/timelapse") else {
        return false;
    };
    for e in entries {
        if !e.path.ends_with(".json") {
            continue;
        }
        let Ok(Some(bytes)) = lib.store().read(&e.path) else {
            continue;
        };
        let Ok(s) = serde_json::from_slice::<LiveTimelapseSnapshot>(&bytes) else {
            continue;
        };
        let active = matches!(s.state.as_str(), "recording" | "waiting_first_layer") || s.finishing;
        if !active {
            continue;
        }
        let fresh = crate::media::parse_rfc3339_secs(&s.updated_at)
            .is_some_and(|t| now_secs.saturating_sub(t) <= TIMELAPSE_SNAPSHOT_STALE_SECS);
        if !fresh {
            continue;
        }
        let owned_by_other = s
            .runner_device
            .as_deref()
            .is_some_and(|d| !d.is_empty() && d != my_device);
        if !owned_by_other {
            continue;
        }
        let same_target = s.printer == companion
            || folder.is_some_and(|f| s.folder.as_deref() == Some(f.trim_end_matches('/')));
        if same_target {
            return true;
        }
    }
    false
}

fn usable_job(job: Option<&str>) -> Option<&str> {
    job.map(str::trim).filter(|s| !s.is_empty() && *s != "-1")
}

fn print_is_finished(rec: &Value) -> bool {
    if rec.get("end").and_then(Value::as_str).is_some_and(|s| !s.is_empty()) {
        return true;
    }
    matches!(
        rec.get("status")
            .and_then(Value::as_str)
            .map(|s| s.trim().to_ascii_lowercase())
            .as_deref(),
        Some("complete" | "completed" | "cancelled" | "canceled" | "failed" | "error")
    )
}

fn print_is_open(rec: &Value) -> bool {
    if rec.get("end").and_then(Value::as_str).is_some_and(|s| !s.is_empty()) {
        return false;
    }
    matches!(
        rec.get("status")
            .and_then(Value::as_str)
            .map(|s| s.trim().to_ascii_lowercase())
            .as_deref(),
        Some("printing" | "paused")
    )
}

fn sidecar_matches_current_print(
    lib: &spoolbook_core::library::Library,
    sc: &crate::media::TimelapseSidecar,
    companion: &str,
    live: &TimelapseLive,
    now_secs: i64,
) -> bool {
    if sc.companion != companion {
        return false;
    }
    let sc_pid = sc.print_id.as_deref().map(str::trim).filter(|s| !s.is_empty());
    let live_pid = live.print_id.as_deref().map(str::trim).filter(|s| !s.is_empty());
    if let (Some(a), Some(b)) = (sc_pid, live_pid) {
        return a == b;
    }
    // Require matching non-empty file name.
    let Some(sc_file) = sc.file.as_deref().map(str::trim).filter(|s| !s.is_empty()) else {
        return false;
    };
    let Some(live_file) = live.file.as_deref().map(str::trim).filter(|s| !s.is_empty()) else {
        return false;
    };
    if sc_file != live_file {
        return false;
    }
    // Compare usable job IDs (ignoring empty and Klipper's "-1").
    let sc_job = usable_job(sc.job.as_deref());
    let live_job = usable_job(live.job_id.as_deref());
    match (sc_job, live_job) {
        (Some(a), Some(b)) if a != b => return false,
        (Some(_), None) | (None, Some(_)) => return false,
        _ => {}
    }
    // Reject if layer regressed (a new print of the same file started at a lower layer).
    if let (Some(cur_l), Some(prev_l)) = (live.layer, sc.last_layer) {
        if cur_l < prev_l {
            return false;
        }
    }
    let Some(tl_start) = crate::media::parse_rfc3339_secs(&sc.started_at) else {
        return false;
    };
    if tl_start > now_secs + 120 {
        return false;
    }

    if let Ok((prints, _)) = lib.list_records(RecordKind::Print) {
        // If the sidecar's print_id names this printer's newest print record and that record
        // is still open (printing/paused, no end), trust it without comparing clocks.
        if let Some(pid) = sc_pid {
            let newest_for_printer = prints
                .iter()
                .filter(|p| p.record.get("companion").and_then(Value::as_str) == Some(companion))
                .max_by(|a, b| {
                    let sa = a.record.get("start").and_then(Value::as_str).unwrap_or("");
                    let sb = b.record.get("start").and_then(Value::as_str).unwrap_or("");
                    sa.cmp(sb)
                });
            if let Some(newest) = newest_for_printer {
                if newest.record.get("id").and_then(Value::as_str) == Some(pid)
                    && print_is_open(&newest.record)
                {
                    return true;
                }
            }
            if prints.iter().any(|p| {
                p.record.get("id").and_then(Value::as_str) == Some(pid)
                    && print_is_finished(&p.record)
            }) {
                return false;
            }
        }
        // Reject if the sidecar already belongs to a finished print record.
        if prints
            .iter()
            .any(|p| print_is_finished(&p.record) && crate::media::matches_timelapse_print(sc, &p.record))
        {
            return false;
        }
        // Reject if a newer print record for this printer started after this timelapse
        // (e.g. same file printed twice where the first record was never closed).
        let has_newer_print = prints.iter().any(|p| {
            if p.record.get("companion").and_then(Value::as_str) != Some(companion) {
                return false;
            }
            let p_id = p.record.get("id").and_then(Value::as_str);
            if sc_pid.is_some() && p_id == sc_pid {
                return false;
            }
            let Some(p_start) = p
                .record
                .get("start")
                .and_then(Value::as_str)
                .and_then(crate::media::parse_rfc3339_secs)
            else {
                return false;
            };
            if sc_pid.is_some() {
                p_start > tl_start
            } else {
                p_start > tl_start + 60
            }
        });
        if has_newer_print {
            return false;
        }
    }

    // Without a conflicting print record or regressed layer, allow tl_start earlier than
    // now - elapsed_s so long warm-ups (Klipper print_duration) and pauses still resume.
    true
}

fn linked_print_outcome(
    lib: &spoolbook_core::library::Library,
    sc: &crate::media::TimelapseSidecar,
) -> Option<String> {
    let Ok((prints, _)) = lib.list_records(RecordKind::Print) else {
        return None;
    };
    let linked: Option<Value> = sc
        .print_id
        .as_deref()
        .filter(|s| !s.is_empty())
        .and_then(|pid| {
            prints
                .iter()
                .find(|p| p.record.get("id").and_then(Value::as_str) == Some(pid))
                .map(|p| p.record.clone())
        })
        .or_else(|| {
            prints
                .into_iter()
                .find(|p| crate::media::matches_timelapse_print(sc, &p.record))
                .map(|p| p.record)
        });
    let st = linked?
        .get("status")
        .and_then(Value::as_str)?
        .trim()
        .to_ascii_lowercase();
    match st.as_str() {
        "completed" | "complete" => Some("complete".into()),
        "cancelled" | "canceled" => Some("cancelled".into()),
        "failed" | "error" => Some("failed".into()),
        _ => None,
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum ResumeOutcome {
    None,
    Resumed,
    UserStopped,
    HandsOff,
    ClosedEnded {
        folder: Option<String>,
        restore_light: Option<bool>,
    },
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn prepare_timelapse_after_restart_in(
    lib: &spoolbook_core::library::Library,
    tracker: &mut TimelapseTracker,
    my_device: &str,
    is_runner: bool,
    companion: &str,
    live: &TimelapseLive,
    now_secs: i64,
    now_iso: &str,
) -> ResumeOutcome {
    if !live.online {
        return ResumeOutcome::None;
    }
    if !is_runner {
        return ResumeOutcome::HandsOff;
    }
    if is_timelapse_owned_by_other_in(lib, companion, None, my_device, now_secs) {
        return ResumeOutcome::HandsOff;
    }

    let comp_dir = format!("media/{}", crate::media::safe_segment(companion));
    let Ok(entries) = lib.store().list_without(&comp_dir, &|name| name.ends_with("-timelapse")) else {
        return ResumeOutcome::None;
    };
    let mut sidecars: Vec<(String, crate::media::TimelapseSidecar)> = entries
        .into_iter()
        .filter(|e| e.path.ends_with("-timelapse.json"))
        .filter_map(|e| {
            let bytes = lib.store().read(&e.path).ok()??;
            let sc = serde_json::from_slice::<crate::media::TimelapseSidecar>(&bytes).ok()?;
            Some((e.path, sc))
        })
        .collect();
    sidecars.sort_by(|a, b| b.1.started_at.cmp(&a.1.started_at));

    if matches!(live.state.as_str(), "printing" | "paused") {
        let matching: Vec<(String, crate::media::TimelapseSidecar)> = sidecars
            .into_iter()
            .filter(|(_, sc)| sidecar_matches_current_print(lib, sc, companion, live, now_secs))
            .collect();

        // 1. If the newest matching timelapse was stopped by the user (not stale-closed),
        // keep it stopped unless the user explicitly clicked Start again afterwards.
        if let Some((_, newest)) = matching.first() {
            if newest.status == "stopped" && !newest.stale_closed {
                let newer_start_req = live.wants_timelapse
                    && !live.stop_requested
                    && live.request_at.as_deref().is_some_and(|req_at| {
                        newest
                            .ended_at
                            .as_deref()
                            .is_none_or(|ended| req_at > ended)
                    });
                if !newer_start_req {
                    tracker.stopped_by_user = true;
                    tracker.was_printing = true;
                    tracker.last_req_at = live.request_at.clone();
                    return ResumeOutcome::UserStopped;
                }
            }
        }

        // 2. Find an unfinished timelapse (still recording or stale-closed) with no export or trim.
        for (sc_path, mut sc) in matching.iter().cloned() {
            let resumable = sc.status == "recording" || (sc.status == "stopped" && sc.stale_closed);
            if !resumable || sc.export.is_some() || sc.trim.is_some() {
                continue;
            }
            let Some(folder) = sc.folder.clone() else {
                continue;
            };
            if is_timelapse_owned_by_other_in(lib, companion, Some(&folder), my_device, now_secs) {
                return ResumeOutcome::HandsOff;
            }
            if live.stop_requested {
                sc.status = "stopped".into();
                sc.stale_closed = false;
                sc.ended_at = Some(now_iso.to_string());
                let _ = crate::media::save_timelapse_sidecar_in(lib, &sc_path, &sc);
                tracker.stopped_by_user = true;
                tracker.was_printing = true;
                tracker.last_req_at = live.request_at.clone();
                return ResumeOutcome::UserStopped;
            }

            let scan = scan_timelapse_frames_in(lib, &folder);
            let style_used = sc.style_used.clone().unwrap_or_else(|| {
                if live.style == "steady" {
                    if live.layer.is_some() { "steady".into() } else { "interval_fallback".into() }
                } else {
                    "interval".into()
                }
            });
            let pacing = sc.pacing.clone().unwrap_or_else(|| {
                if live.layer.is_some() { "layer".into() } else { "interval".into() }
            });
            let lmode = sc
                .light_mode
                .as_deref()
                .map(TimelapseTracker::normalized_light_mode)
                .unwrap_or_else(|| TimelapseTracker::normalized_light_mode(&live.light_mode));
            let mut light_overridden = sc.light_overridden;
            let (light_held_on, light_expected) = if lmode == "whole_print" && !light_overridden {
                if live.light == Some(false) {
                    // User turned the light off while SpoolBook was away: leave it alone.
                    light_overridden = true;
                    (false, Some(false))
                } else {
                    (true, Some(true))
                }
            } else {
                (false, live.light)
            };

            tracker.recording = true;
            tracker.refused = false;
            tracker.waiting_first_layer = false;
            tracker.stopped_by_user = false;
            tracker.was_printing = true;
            tracker.last_req_at = live.request_at.clone();
            tracker.last_fail = None;
            tracker.wait_camera_since_secs = None;
            tracker.wait_space_since_secs = None;
            tracker.failed_sidecar_path = None;
            tracker.failed_reason = None;
            tracker.pending_replace_sidecar = None;
            tracker.companion = companion.to_string();
            tracker.folder = folder;
            tracker.sidecar_path = sc_path.clone();
            tracker.print_id = sc.print_id.clone().or_else(|| live.print_id.clone());
            tracker.job = sc.job.clone().or_else(|| live.job_id.clone());
            tracker.file = sc.file.clone().or_else(|| live.file.clone());
            tracker.started_at = sc.started_at.clone();
            tracker.interval_secs = sc.interval_secs.unwrap_or(live.interval_secs).clamp(5, 120);
            tracker.pacing = pacing;
            tracker.style_used = style_used;
            tracker.light_mode = lmode.to_string();
            tracker.light_original = sc.light_original.or(Some(live.light.unwrap_or(false)));
            tracker.light_managed = lmode != "keep";
            tracker.light_overridden = light_overridden;
            tracker.light_override_dirty = false;
            tracker.light_expected = light_expected;
            tracker.light_cmd_secs = None;
            tracker.light_held_on = light_held_on;
            tracker.frame_count = scan.valid_count;
            tracker.next_frame_index = (scan.highest_file_num + 1).max(scan.valid_count + 1);
            tracker.finish_frame_count = 0;
            tracker.gaps = sc.gaps + 1;
            tracker.last_layer = sc.last_layer;
            tracker.last_capture_secs = scan.last_mtime_secs;
            tracker.first_frame = scan.first_frame;
            tracker.last_frame = scan.last_frame;
            tracker.frame_meta = sc
                .frames
                .into_iter()
                .filter(|m| scan.valid_files.contains(&m.file))
                .collect();
            tracker.recent_grays = scan.recent_grays;
            tracker.kept_ys = sc.kept_ys;
            tracker.burst_in_flight = false;
            tracker.finish_burst_in_flight = false;
            tracker.finish_entered = false;
            tracker.finish_secs = live.finish_secs;
            tracker.print_ended_secs = None;
            tracker.stage_busy_seen = false;
            tracker.stage_idle_since_secs = None;
            tracker.last_completed = None;

            let updated = tracker.build_sidecar("recording", None, None, None);
            let _ = crate::media::save_timelapse_sidecar_in(lib, &sc_path, &updated);
            return ResumeOutcome::Resumed;
        }

        // 3. Link any matching "failed" (no_camera / low_space) sidecar so recovery replaces it
        // instead of adding a duplicate entry, and a truly camera-less printer won't re-write it.
        for (sc_path, sc) in matching {
            if sc.status == "failed" && sc.folder.is_none() {
                let reason_static = match sc.reason.as_deref() {
                    Some("no_camera") => Some("no_camera"),
                    Some("low_space") => Some("low_space"),
                    _ => None,
                };
                if let Some(r) = reason_static {
                    tracker.failed_sidecar_path = Some(sc_path);
                    tracker.failed_reason = Some(r);
                    tracker.last_fail = Some((r, sc.reason_detail));
                    break;
                }
            }
        }
        return ResumeOutcome::None;
    }

    // Printer is online and no longer printing: close any unfinished timelapse from before
    // the restart with its real outcome, without running a finish burst.
    if matches!(live.state.as_str(), "complete" | "cancelled" | "error" | "idle") {
        for (sc_path, mut sc) in sidecars {
            let unfinished = sc.status == "recording" || (sc.status == "stopped" && sc.stale_closed);
            if !unfinished || sc.export.is_some() || sc.trim.is_some() {
                continue;
            }
            if is_timelapse_owned_by_other_in(lib, companion, sc.folder.as_deref(), my_device, now_secs) {
                return ResumeOutcome::HandsOff;
            }
            let mut last_mtime_secs = None;
            if let Some(ref folder) = sc.folder {
                let scan = scan_timelapse_frames_in(lib, folder);
                sc.frame_count = scan.valid_count;
                sc.first_frame = scan.first_frame;
                sc.last_frame = scan.last_frame;
                sc.frames.retain(|m| scan.valid_files.contains(&m.file));
                last_mtime_secs = scan.last_mtime_secs;
            }
            let outcome = linked_print_outcome(lib, &sc).unwrap_or_else(|| match live.state.as_str() {
                "complete" => "complete".into(),
                "cancelled" => "cancelled".into(),
                "error" => "failed".into(),
                _ => "stopped".into(),
            });
            sc.status = outcome;
            sc.stale_closed = false;
            sc.ended_at = Some(
                last_mtime_secs
                    .map(crate::media::unix_secs_to_rfc3339)
                    .unwrap_or_else(|| now_iso.to_string()),
            );
            if sc.frame_count == 0 {
                sc.folder = None;
                sc.reason = Some("camera_failed".into());
            }
            let _ = crate::media::save_timelapse_sidecar_in(lib, &sc_path, &sc);
            let recent_frame = last_mtime_secs.is_some_and(|m| {
                m <= now_secs + 120 && now_secs.saturating_sub(m) < RESTART_LIGHT_RESTORE_MAX_AGE_SECS
            });
            let restore_light = if sc.light_mode.as_deref() == Some("whole_print")
                && !sc.light_overridden
                && live.light == Some(true)
                && recent_frame
            {
                Some(sc.light_original.unwrap_or(false))
            } else {
                None
            };
            return ResumeOutcome::ClosedEnded {
                folder: sc.folder,
                restore_light,
            };
        }
    }
    ResumeOutcome::None
}

pub(crate) fn remove_replaced_sidecar_in(
    lib: &spoolbook_core::library::Library,
    old_path: Option<&str>,
    new_sidecar_path: &str,
) {
    if let Some(old) = old_path {
        if old != new_sidecar_path {
            let _ = lib.store().remove(old, Expect::Any);
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn step_timelapse(
    host: &Host,
    state: &AppState,
    id: &str,
    live: &spoolbook_scrying::Live,
    interval_secs: u32,
    timelapse_default: bool,
    style: &str,
    light_mode: &str,
    finish_secs: u32,
) {
    let now_s = now_unix_secs();
    let now_iso = now_rfc3339();
    let my_device = crate::vault::device(state);
    let is_runner = load_settings(state)
        .is_ok_and(|(s, _)| runner_device(state, &s).as_deref() == Some(my_device.as_str()));
    let active = live.online && matches!(live.state.as_str(), "printing" | "paused");
    let req: Option<JobTimelapseRequest> = read_json(state, &job_request_path(id));
    if !active {
        if let Some(ref r) = req {
            if is_job_request_stale(r, now_s) {
                clear_job_timelapse_request(state, id);
            }
        }
    }
    let active_req = req.as_ref().filter(|r| active || !is_job_request_stale(r, now_s));
    let wants = active_req.map(|r| r.want_timelapse).unwrap_or(timelapse_default);
    let stop_requested = active_req.is_some_and(|r| r.stop_requested);
    let request_at = active_req.map(|r| r.at.clone());
    let enough_space = has_enough_timelapse_space(state);

    let tl_live = TimelapseLive {
        online: live.online,
        state: live.state.clone(),
        job_id: live.job_id.clone(),
        file: live.file.clone(),
        print_id: active_req.and_then(|r| r.print_id.clone()),
        layer: live.layer,
        layers: live.layers,
        progress: live.progress,
        elapsed_s: live.elapsed_s,
        remaining_s: live.remaining_s,
        light: live.light,
        stage_idle: live.stage_idle,
        has_camera: live.camera,
        interval_secs,
        style: style.to_string(),
        light_mode: light_mode.to_string(),
        finish_secs,
        wants_timelapse: wants,
        stop_requested,
        request_at,
        enough_space,
    };

    // Before starting fresh, check for an unfinished timelapse from before a restart.
    // Run disk scans and JPEG decoding outside `mem().lock()`, then apply the result.
    let needs_restart_check = {
        let m = mem().lock().unwrap();
        m.printers
            .get(id)
            .map_or(live.online, |p| p.timelapse.should_check_restart(live.online, active, now_s))
    };
    if needs_restart_check {
        let mut prepared = TimelapseTracker::default();
        let outcome = {
            let lib = state.library.read().unwrap();
            if let Some(lib) = lib.as_ref() {
                Some(prepare_timelapse_after_restart_in(
                    lib,
                    &mut prepared,
                    &my_device,
                    is_runner,
                    id,
                    &tl_live,
                    now_s,
                    &now_iso,
                ))
            } else {
                None
            }
        };
        if let Some(outcome) = outcome {
            {
                let mut m = mem().lock().unwrap();
                let p = m.printers.entry(id.to_string()).or_default();
                let still_idle = !p.timelapse.recording
                    && !p.timelapse.finish_burst_in_flight
                    && !p.timelapse.was_printing;
                if still_idle {
                    match &outcome {
                        ResumeOutcome::Resumed | ResumeOutcome::UserStopped => {
                            p.timelapse = prepared;
                        }
                        ResumeOutcome::None if prepared.failed_sidecar_path.is_some() => {
                            p.timelapse.failed_sidecar_path = prepared.failed_sidecar_path;
                            p.timelapse.failed_reason = prepared.failed_reason;
                            p.timelapse.last_fail = prepared.last_fail;
                        }
                        _ => {}
                    }
                    p.timelapse.note_restart_check_outcome(active, &outcome, now_s);
                }
            }
            match outcome {
                ResumeOutcome::HandsOff => return,
                ResumeOutcome::ClosedEnded { folder, restore_light } => {
                    if let Some(on) = restore_light {
                        let _ = crate::scrying::light_auto(state, id, on);
                    }
                    clear_live_timelapse_snapshot(state, id);
                    if req.is_some() {
                        clear_job_timelapse_request(state, id);
                    }
                    if let Some(folder) = folder {
                        finish_timelapse(host.clone(), folder, finished_picture_due(state, id));
                    }
                    return;
                }
                ResumeOutcome::Resumed | ResumeOutcome::UserStopped | ResumeOutcome::None => {}
            }
        }
    }

    let (was_printing_before, finish_in_flight, action, flush_override_sidecar, pending_replace) = {
        let mut m = mem().lock().unwrap();
        let p = m.printers.entry(id.to_string()).or_default();
        let was_p = p.timelapse.was_printing;
        let act = p.timelapse.step(id, &tl_live, now_s, &now_iso);
        let fin = p.timelapse.finish_burst_in_flight;
        let flush_sc = if p.timelapse.recording && p.timelapse.light_override_dirty {
            p.timelapse.light_override_dirty = false;
            Some((
                p.timelapse.sidecar_path.clone(),
                p.timelapse.build_sidecar("recording", None, None, None),
            ))
        } else {
            None
        };
        let pending_rep = p.timelapse.pending_replace_sidecar.take();
        (was_p, fin, act, flush_sc, pending_rep)
    };

    if let Some((sc_path, sc)) = flush_override_sidecar {
        let lib = state.library.read().unwrap();
        if let Some(lib) = lib.as_ref() {
            let _ = crate::media::save_timelapse_sidecar_in(lib, &sc_path, &sc);
        }
    }

    match action {
        TimelapseAction::None => {}
        TimelapseAction::StartFailed { started_at, reason, detail } => {
            let lib = state.library.read().unwrap();
            if let Some(lib) = lib.as_ref() {
                let _ = crate::media::save_timelapse_missing_in(
                    lib,
                    id,
                    live.job_id.clone(),
                    live.file.clone(),
                    "failed",
                    &started_at,
                    None,
                    reason,
                    detail,
                );
            }
        }
        TimelapseAction::CaptureBurst {
            folder,
            sidecar_path,
            index,
            is_first,
            layer,
            reference,
            kept_ys,
            light_on_start,
            pulse_light,
            light_restore,
        } => {
            if let Some(ref old_path) = pending_replace {
                let lib = state.library.read().unwrap();
                if let Some(lib) = lib.as_ref() {
                    remove_replaced_sidecar_in(lib, Some(old_path.as_str()), &sidecar_path);
                }
            }
            spawn_steady_burst(
                host.clone(),
                id.to_string(),
                folder,
                sidecar_path,
                index,
                is_first,
                layer,
                reference,
                kept_ys,
                light_on_start,
                pulse_light,
                light_restore,
            );
        }
        TimelapseAction::Capture {
            folder,
            sidecar_path,
            index,
            is_first,
            light_on_start,
            pulse_light,
            light_restore,
        } => {
            if let Some(ref old_path) = pending_replace {
                let lib = state.library.read().unwrap();
                if let Some(lib) = lib.as_ref() {
                    remove_replaced_sidecar_in(lib, Some(old_path.as_str()), &sidecar_path);
                }
            }
            if light_on_start && !is_timelapse_light_overridden(id) {
                if crate::scrying::light_auto(state, id, true).is_ok() {
                    note_auto_light_mem(id, true);
                }
            }
            let mut pulsed = false;
            if pulse_light && !is_timelapse_light_overridden(id) {
                if crate::scrying::light_auto(state, id, true).is_ok() {
                    note_auto_light_mem(id, true);
                    pulsed = true;
                    std::thread::sleep(PER_FRAME_EXPOSURE_WAIT);
                }
            }
            let capture_res = crate::scrying::camera_now(state, id).and_then(|url| {
                let (_, bytes) = decode_data_url(&url)?;
                crate::media::encode_jpeg_max_1280(&bytes)
            });
            if pulsed && !is_timelapse_light_overridden(id) {
                if let Some(restore) = light_restore {
                    if crate::scrying::light_auto(state, id, restore).is_ok() {
                        note_auto_light_mem(id, restore);
                    }
                }
            }
            match capture_res {
                Ok(jpeg) => {
                    let frame_res = {
                        let lib = state.library.read().unwrap();
                        lib.as_ref().ok_or_else(|| "No library".into()).and_then(|lib| {
                            crate::media::save_timelapse_frame_in(lib, &folder, index, &jpeg)
                        })
                    };
                    match frame_res {
                        Ok(frame_path) => {
                            let sc = {
                                let mut m = mem().lock().unwrap();
                                let p = m.printers.entry(id.to_string()).or_default();
                                p.timelapse.record_capture_ok(frame_path, now_s, live.layer, None, None, None);
                                p.timelapse.build_sidecar("recording", None, None, None)
                            };
                            if is_first || index <= 3 || index.is_multiple_of(5) {
                                let lib = state.library.read().unwrap();
                                if let Some(lib) = lib.as_ref() {
                                    let _ = crate::media::save_timelapse_sidecar_in(lib, &sidecar_path, &sc);
                                }
                            }
                        }
                        Err(_) => {
                            let mut m = mem().lock().unwrap();
                            let p = m.printers.entry(id.to_string()).or_default();
                            p.timelapse.record_capture_gap(now_s, live.layer);
                        }
                    }
                }
                Err(_) => {
                    let mut m = mem().lock().unwrap();
                    let p = m.printers.entry(id.to_string()).or_default();
                    p.timelapse.record_capture_gap(now_s, live.layer);
                }
            }
        }
        TimelapseAction::StartFinishBurst {
            folder,
            sidecar_path,
            finish_secs,
            keep_light_on,
            light_restore,
        } => {
            spawn_finish_burst(
                host.clone(),
                id.to_string(),
                folder,
                sidecar_path,
                finish_secs,
                keep_light_on,
                light_restore,
            );
        }
        TimelapseAction::Finish { sidecar_path, sidecar, restore_light } => {
            if let Some(on) = restore_light {
                let _ = crate::scrying::light_auto(state, id, on);
            }
            let folder = sidecar.folder.clone();
            let has_frames = sidecar.frame_count > 0;
            {
                let lib = state.library.read().unwrap();
                if let Some(lib) = lib.as_ref() {
                    let _ = crate::media::save_timelapse_sidecar_in(lib, &sidecar_path, &sidecar);
                }
            }
            if has_frames {
                if let Some(folder) = folder {
                    finish_timelapse(host.clone(), folder, finished_picture_due(state, id));
                }
            }
        }
    }

    if active || finish_in_flight {
        let snap = {
            let m = mem().lock().unwrap();
            m.printers
                .get(id)
                .map(|p| p.timelapse.snapshot(id, &now_iso).with_runner_device(Some(my_device.clone())))
        };
        if let Some(snap) = snap {
            let _ = write_json(state, &live_timelapse_path(id), &snap);
        }
    } else if live.online && matches!(live.state.as_str(), "complete" | "cancelled" | "idle" | "error") {
        clear_live_timelapse_snapshot(state, id);
        // Clear the per-job request file only once a print actually ran and ended
        // (keep fresh pre-start requests while the printer is still transitioning from idle).
        if was_printing_before && req.is_some() {
            clear_job_timelapse_request(state, id);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn live(state: &str) -> PlateLive {
        PlateLive { state: state.into(), ..Default::default() }
    }

    #[test]
    fn plate_keys_are_safe_file_names() {
        assert_eq!(safe_key("plate/../x y"), "plate----x-y");
        assert_eq!(plate_path("big-one", "gear_1"), "watching/plates/big-one/gear_1.jpg");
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
        assert!(!p.pause_when_sure && p.on.is_none() && p.finished_wait_secs.is_none());
    }

    #[test]
    fn default_wait_by_route_and_maker() {
        assert_eq!(default_finished_wait_secs(&json!({"scrying": {"kind": "bambu"}})), 20);
        assert_eq!(default_finished_wait_secs(&json!({"scrying": {"kind": "anycubic"}})), 45);
        assert_eq!(default_finished_wait_secs(&json!({"scrying": {"kind": "moonraker"}})), 30);
        assert_eq!(default_finished_wait_secs(&json!({"scrying": {"kind": "octoprint"}})), 30);
        assert_eq!(default_finished_wait_secs(&json!({"brand": "Anycubic"})), 45);
        assert_eq!(default_finished_wait_secs(&json!({"brand": "Bambu Lab"})), 20);
        assert_eq!(default_finished_wait_secs(&json!({"brand": "Prusa"})), 30);
    }

    #[test]
    fn plate_watch_end_two_clears_becomes_clear_and_stops() {
        let t0 = PlateTracker::default();
        let (t, a) = plate_step(&t0, PlateEvent::Live(live("printing")), 100, "2026-12-20T00:01:40Z");
        assert_eq!(a, PlateAction::None);
        assert!(t.watch.is_none());

        let (t, a) = plate_step(&t, PlateEvent::Live(live("complete")), 200, "2026-12-20T00:03:20Z");
        assert_eq!(a, PlateAction::None);
        assert_eq!(t.watch.as_ref().unwrap().state, PlateState::Waiting);
        assert_eq!(t.watch.as_ref().unwrap().ended_at.as_deref(), Some("2026-12-20T00:03:20Z"));

        // Before 20 s park wait: no picture yet.
        let (t, a) = plate_step(&t, PlateEvent::Live(live("complete")), 219, "2026-12-20T00:03:39Z");
        assert_eq!(a, PlateAction::None);

        // At 20 s: take finished_picture.
        let (t, a) = plate_step(&t, PlateEvent::Live(live("complete")), 220, "2026-12-20T00:03:40Z");
        assert!(matches!(a, PlateAction::TakeFinishedPicture { save_to_media: true, .. }));
        let (t, _) = plate_step(&t, PlateEvent::FinishedPicture("data:image/jpeg;base64,AAA".into()), 220, "2026-12-20T00:03:40Z");
        assert_eq!(t.watch.as_ref().unwrap().finished_picture.as_deref(), Some("data:image/jpeg;base64,AAA"));

        // Before 60 s poll interval: wait.
        let (t, a) = plate_step(&t, PlateEvent::Live(live("complete")), 279, "2026-12-20T00:04:39Z");
        assert_eq!(a, PlateAction::None);

        // First Clear check at +60 s: not Clear yet, records first_clear_at.
        let (t, a) = plate_step(&t, PlateEvent::Live(live("complete")), 280, "2026-12-20T00:04:40Z");
        assert_eq!(a, PlateAction::ComparePlate);
        let (t, _) = plate_step(&t, PlateEvent::Checked(plate::PlateVerdict::Clear), 280, "2026-12-20T00:04:40Z");
        assert_eq!(t.watch.as_ref().unwrap().state, PlateState::Waiting);
        assert!(t.watch.as_ref().unwrap().cleared_at.is_none());

        // Second Clear check in a row at +120 s: becomes Clear with cleared_at = first Clear timestamp.
        let (t, a) = plate_step(&t, PlateEvent::Live(live("complete")), 340, "2026-12-20T00:05:40Z");
        assert_eq!(a, PlateAction::ComparePlate);
        let (t, _) = plate_step(&t, PlateEvent::Checked(plate::PlateVerdict::Clear), 340, "2026-12-20T00:05:40Z");
        assert_eq!(t.watch.as_ref().unwrap().state, PlateState::Clear);
        assert_eq!(t.watch.as_ref().unwrap().cleared_at.as_deref(), Some("2026-12-20T00:04:40Z"));

        // Stops polling once clear.
        let (_, a) = plate_step(&t, PlateEvent::Live(live("complete")), 500, "2026-12-20T00:08:20Z");
        assert_eq!(a, PlateAction::None);
    }

    #[test]
    fn plate_watch_objects_stays_and_resets_clear_streak() {
        let (t, _) = plate_step(&PlateTracker::default(), PlateEvent::Live(live("paused")), 0, "t0");
        let (t, _) = plate_step(&t, PlateEvent::Live(live("cancelled")), 10, "t10");
        let (t, _) = plate_step(&t, PlateEvent::FinishedPicture("data:image/jpeg;base64,X".into()), 30, "t30");
        let (t, _) = plate_step(&t, PlateEvent::Checked(plate::PlateVerdict::Clear), 90, "t90");
        let (t, _) = plate_step(&t, PlateEvent::Checked(plate::PlateVerdict::Objects), 150, "t150");
        assert_eq!(t.watch.as_ref().unwrap().state, PlateState::Objects);
        assert!(t.watch.as_ref().unwrap().cleared_at.is_none());
        let (t, a) = plate_step(&t, PlateEvent::Live(live("cancelled")), 210, "t210");
        assert_eq!(a, PlateAction::ComparePlate);
        // One Clear after Objects is not enough yet.
        let (t, _) = plate_step(&t, PlateEvent::Checked(plate::PlateVerdict::Clear), 210, "t210");
        assert_eq!(t.watch.as_ref().unwrap().state, PlateState::Objects);
    }

    #[test]
    fn plate_watch_three_unsures_fall_back_and_stop() {
        let (t, _) = plate_step(&PlateTracker::default(), PlateEvent::Live(live("printing")), 0, "t0");
        let (t, _) = plate_step(&t, PlateEvent::Live(live("complete")), 10, "t10");
        let (t, _) = plate_step(&t, PlateEvent::FinishedPicture("data:image/jpeg;base64,X".into()), 30, "t30");
        let (t, _) = plate_step(&t, PlateEvent::Checked(plate::PlateVerdict::Unsure), 90, "t90");
        assert_eq!(t.watch.as_ref().unwrap().state, PlateState::Waiting);
        let (t, _) = plate_step(&t, PlateEvent::Checked(plate::PlateVerdict::Unsure), 150, "t150");
        assert_eq!(t.watch.as_ref().unwrap().state, PlateState::Waiting);
        let (t, _) = plate_step(&t, PlateEvent::Checked(plate::PlateVerdict::Unsure), 210, "t210");
        assert_eq!(t.watch.as_ref().unwrap().state, PlateState::Unsure);
        let (_, a) = plate_step(&t, PlateEvent::Live(live("complete")), 300, "t300");
        assert_eq!(a, PlateAction::None);
    }

    #[test]
    fn plate_watch_new_print_resets_state() {
        let (t, _) = plate_step(&PlateTracker::default(), PlateEvent::Live(live("printing")), 0, "t0");
        let (t, _) = plate_step(&t, PlateEvent::Live(live("complete")), 10, "t10");
        let (t, _) = plate_step(&t, PlateEvent::FinishedPicture("data:image/jpeg;base64,X".into()), 30, "t30");
        let (t, _) = plate_step(&t, PlateEvent::Checked(plate::PlateVerdict::Objects), 90, "t90");
        assert_eq!(t.watch.as_ref().unwrap().state, PlateState::Objects);

        let (t, a) = plate_step(&t, PlateEvent::Live(live("printing")), 120, "t120");
        assert_eq!(a, PlateAction::None);
        assert!(t.watch.is_none());
        assert!(t.was_active);
        assert!(!t.stopped);
    }

    #[test]
    fn plate_watch_stops_after_12_hours() {
        let (t, _) = plate_step(&PlateTracker::default(), PlateEvent::Live(live("printing")), 0, "t0");
        let (t, _) = plate_step(&t, PlateEvent::Live(live("complete")), 100, "t100");
        let (t, _) = plate_step(&t, PlateEvent::FinishedPicture("data:image/jpeg;base64,X".into()), 120, "t120");
        let (t, _) = plate_step(&t, PlateEvent::Checked(plate::PlateVerdict::Objects), 180, "t180");

        let (t, a) = plate_step(&t, PlateEvent::Live(live("complete")), 100 + PLATE_GIVE_UP_SECS, "t12h");
        assert_eq!(a, PlateAction::None);
        assert!(t.stopped);
    }

    #[test]
    fn plate_watch_no_empty_picture_falls_back_immediately_but_still_takes_finished_picture() {
        let mut l = live("printing");
        l.has_empty_picture = false;
        let (t, _) = plate_step(&PlateTracker::default(), PlateEvent::Live(l), 0, "t0");

        let mut end = live("complete");
        end.has_empty_picture = false;
        let (t, a) = plate_step(&t, PlateEvent::Live(end.clone()), 10, "t10");
        assert_eq!(a, PlateAction::None);
        assert_eq!(t.watch.as_ref().unwrap().state, PlateState::NoEmptyPicture);
        assert!(t.stopped);

        // After the wait, finished picture is still taken for the print log.
        let (t, a) = plate_step(&t, PlateEvent::Live(end), 30, "t30");
        assert!(matches!(a, PlateAction::TakeFinishedPicture { save_to_media: true, .. }));
        let (t, _) = plate_step(&t, PlateEvent::FinishedPicture("data:image/jpeg;base64,X".into()), 30, "t30");
        assert!(t.finished_handled);
    }

    #[test]
    fn anycubic_printing_to_idle_takes_picture_after_wait_with_last_job() {
        let mut p = live("printing");
        p.job_id = Some("job-5".into());
        p.file = Some("dragon.gcode".into());
        p.wait_secs = 45;
        let (t, _) = plate_step(&PlateTracker::default(), PlateEvent::Live(p), 100, "2026-12-22T10:00:00Z");

        // Anycubic LAN drops `project`, so state flips directly to `idle` with `last_job`.
        let mut idle = live("idle");
        idle.wait_secs = 45;
        idle.last_job_id = Some("job-5".into());
        idle.last_job_file = Some("dragon.gcode".into());
        idle.last_job_status = Some("completed".into());
        let (t, a) = plate_step(&t, PlateEvent::Live(idle.clone()), 200, "2026-12-22T10:01:40Z");
        assert_eq!(a, PlateAction::None);

        // Still waiting at +44 s.
        let (t, a) = plate_step(&t, PlateEvent::Live(idle.clone()), 244, "2026-12-22T10:02:24Z");
        assert_eq!(a, PlateAction::None);

        // At +45 s: takes picture using remembered job, file, outcome, and end time.
        let (_, a) = plate_step(&t, PlateEvent::Live(idle), 245, "2026-12-22T10:02:25Z");
        assert_eq!(
            a,
            PlateAction::TakeFinishedPicture {
                ended: EndedJob {
                    job: Some("job-5".into()),
                    file: Some("dragon.gcode".into()),
                    outcome: "complete".into(),
                    ended_at_secs: 200,
                    ended_at_iso: "2026-12-22T10:01:40Z".into(),
                },
                save_to_media: true,
            }
        );
    }

    #[test]
    fn complete_then_idle_within_five_seconds_still_takes_picture() {
        let mut p = live("printing");
        p.job_id = Some("m-1".into());
        p.file = Some("cube.gcode".into());
        p.wait_secs = 30;
        let (t, _) = plate_step(&PlateTracker::default(), PlateEvent::Live(p), 10, "t10");

        let mut comp = live("complete");
        comp.job_id = Some("m-1".into());
        comp.file = Some("cube.gcode".into());
        comp.wait_secs = 30;
        let (t, a) = plate_step(&t, PlateEvent::Live(comp), 100, "2026-12-22T11:00:00Z");
        assert_eq!(a, PlateAction::None);

        // 5 seconds later Moonraker flips to standby -> idle with no file.
        let mut idle = live("idle");
        idle.wait_secs = 30;
        let (t, a) = plate_step(&t, PlateEvent::Live(idle.clone()), 105, "2026-12-22T11:00:05Z");
        assert_eq!(a, PlateAction::None);

        // At +30 s from end, picture is still taken under remembered job.
        let (_, a) = plate_step(&t, PlateEvent::Live(idle), 130, "2026-12-22T11:00:30Z");
        assert_eq!(
            a,
            PlateAction::TakeFinishedPicture {
                ended: EndedJob {
                    job: Some("m-1".into()),
                    file: Some("cube.gcode".into()),
                    outcome: "complete".into(),
                    ended_at_secs: 100,
                    ended_at_iso: "2026-12-22T11:00:00Z".into(),
                },
                save_to_media: true,
            }
        );
    }

    #[test]
    fn cancelled_and_error_outcomes_are_recorded() {
        // Cancelled via `idle` + `last_job.status == "cancelled"`.
        let (t, _) = plate_step(&PlateTracker::default(), PlateEvent::Live(live("printing")), 0, "t0");
        let mut idle_cancel = live("idle");
        idle_cancel.last_job_status = Some("cancelled".into());
        let (t, _) = plate_step(&t, PlateEvent::Live(idle_cancel.clone()), 50, "t50");
        let (_, a) = plate_step(&t, PlateEvent::Live(idle_cancel), 70, "t70");
        match a {
            PlateAction::TakeFinishedPicture { ended, .. } => assert_eq!(ended.outcome, "cancelled"),
            other => panic!("expected TakeFinishedPicture, got {other:?}"),
        }

        // Error -> outcome "failed".
        let (t, _) = plate_step(&PlateTracker::default(), PlateEvent::Live(live("printing")), 0, "t0");
        let (t, _) = plate_step(&t, PlateEvent::Live(live("error")), 50, "t50");
        let (_, a) = plate_step(&t, PlateEvent::Live(live("error")), 70, "t70");
        match a {
            PlateAction::TakeFinishedPicture { ended, .. } => assert_eq!(ended.outcome, "failed"),
            other => panic!("expected TakeFinishedPicture, got {other:?}"),
        }
    }

    #[test]
    fn offline_blip_mid_print_does_not_end_print() {
        let mut p = live("printing");
        p.job_id = Some("j1".into());
        p.file = Some("part.gcode".into());
        let (t, _) = plate_step(&PlateTracker::default(), PlateEvent::Live(p.clone()), 10, "t10");

        let mut off = live("offline");
        off.online = false;
        let (t, a) = plate_step(&t, PlateEvent::Live(off), 30, "t30");
        assert_eq!(a, PlateAction::None);
        assert!(t.was_active);
        assert!(t.ended.is_none());

        // Comes back online printing: still active, no end recorded.
        let (t, a) = plate_step(&t, PlateEvent::Live(p), 60, "t60");
        assert_eq!(a, PlateAction::None);
        assert!(t.was_active);
        assert!(t.ended.is_none());
    }

    #[test]
    fn offline_past_grace_during_wait_records_printer_offline() {
        let (t, _) = plate_step(&PlateTracker::default(), PlateEvent::Live(live("printing")), 0, "t0");
        let (t, _) = plate_step(&t, PlateEvent::Live(live("complete")), 100, "t100");
        let mut off = live("offline");
        off.online = false;
        let (t, a) = plate_step(&t, PlateEvent::Live(off.clone()), 105, "t105");
        assert_eq!(a, PlateAction::None);
        let (t, a) = plate_step(&t, PlateEvent::Live(off.clone()), 105 + OFFLINE_GRACE_SECS - 1, "t284");
        assert_eq!(a, PlateAction::None);
        let (t, a) = plate_step(&t, PlateEvent::Live(off), 105 + OFFLINE_GRACE_SECS, "t285");
        assert!(matches!(a, PlateAction::RecordMissing { reason: "printer_offline", .. }));
        assert!(t.finished_handled);
    }

    #[test]
    fn pause_and_resume_does_not_end_print() {
        let mut p = live("printing");
        p.file = Some("multi.gcode".into());
        let (t, _) = plate_step(&PlateTracker::default(), PlateEvent::Live(p.clone()), 0, "t0");
        let (t, a) = plate_step(&t, PlateEvent::Live(live("paused")), 50, "t50");
        assert_eq!(a, PlateAction::None);
        assert!(t.was_active);
        assert!(t.ended.is_none());
        let (t, a) = plate_step(&t, PlateEvent::Live(p), 90, "t90");
        assert_eq!(a, PlateAction::None);
        assert!(t.was_active);
        assert!(t.ended.is_none());
    }

    #[test]
    fn new_print_during_wait_drops_old_picture_and_never_misfiles() {
        let mut p1 = live("printing");
        p1.job_id = Some("job-1".into());
        p1.file = Some("first.gcode".into());
        p1.wait_secs = 45;
        let (t, _) = plate_step(&PlateTracker::default(), PlateEvent::Live(p1), 0, "t0");

        let mut end1 = live("idle");
        end1.wait_secs = 45;
        end1.last_job_id = Some("job-1".into());
        end1.last_job_file = Some("first.gcode".into());
        let (t, a) = plate_step(&t, PlateEvent::Live(end1), 100, "t100");
        assert_eq!(a, PlateAction::None);

        // At +15 s (before 45 s wait), a new print starts.
        let mut p2 = live("printing");
        p2.job_id = Some("job-2".into());
        p2.file = Some("second.gcode".into());
        p2.wait_secs = 45;
        let (t, a) = plate_step(&t, PlateEvent::Live(p2), 115, "t115");
        assert_eq!(
            a,
            PlateAction::RecordMissing {
                ended: EndedJob {
                    job: Some("job-1".into()),
                    file: Some("first.gcode".into()),
                    outcome: "complete".into(),
                    ended_at_secs: 100,
                    ended_at_iso: "t100".into(),
                },
                reason: "new_print_started",
            }
        );
        assert!(t.was_active);

        // When job-2 finishes, the saved picture uses job-2 (never job-1).
        let mut end2 = live("idle");
        end2.wait_secs = 45;
        end2.last_job_id = Some("job-2".into());
        end2.last_job_file = Some("second.gcode".into());
        let (t, _) = plate_step(&t, PlateEvent::Live(end2.clone()), 200, "t200");
        let (_, a) = plate_step(&t, PlateEvent::Live(end2), 245, "t245");
        match a {
            PlateAction::TakeFinishedPicture { ended, .. } => {
                assert_eq!(ended.job.as_deref(), Some("job-2"));
                assert_eq!(ended.file.as_deref(), Some("second.gcode"));
                assert_eq!(ended.ended_at_iso, "t200");
            }
            other => panic!("expected TakeFinishedPicture for job-2, got {other:?}"),
        }
    }

    #[test]
    fn parked_shortcut_respects_ten_second_minimum_and_configured_wait() {
        // Moonraker toolhead unchanged across 2 post-end polls.
        let mut p = live("printing");
        p.wait_secs = 30;
        let (t, _) = plate_step(&PlateTracker::default(), PlateEvent::Live(p), 0, "t0");

        let mut end = live("complete");
        end.wait_secs = 30;
        end.toolhead_pos = Some([100, 2200, 450]);
        let (t, a) = plate_step(&t, PlateEvent::Live(end.clone()), 100, "t100");
        assert_eq!(a, PlateAction::None);

        // Second poll at +5 s with identical position: head is parked, but < 10 s minimum.
        let (t, a) = plate_step(&t, PlateEvent::Live(end.clone()), 105, "t105");
        assert_eq!(a, PlateAction::None);
        assert!(t.head_parked);

        // At +9 s: still < 10 s.
        let (t, a) = plate_step(&t, PlateEvent::Live(end.clone()), 109, "t109");
        assert_eq!(a, PlateAction::None);

        // At +10 s: parked shortcut fires immediately (earlier than 30 s wait).
        let (_, a) = plate_step(&t, PlateEvent::Live(end), 110, "t110");
        assert!(matches!(a, PlateAction::TakeFinishedPicture { save_to_media: true, .. }));

        // Bambu stage_idle shortcut: still moving at +12 s -> waits; becomes idle at +14 s -> fires.
        let mut bp = live("printing");
        bp.wait_secs = 20;
        let (t, _) = plate_step(&PlateTracker::default(), PlateEvent::Live(bp), 0, "t0");
        let mut b_busy = live("complete");
        b_busy.wait_secs = 20;
        b_busy.stage_idle = Some(false);
        let (t, _) = plate_step(&t, PlateEvent::Live(b_busy.clone()), 100, "t100");
        let (t, a) = plate_step(&t, PlateEvent::Live(b_busy), 112, "t112");
        assert_eq!(a, PlateAction::None);

        let mut b_idle = live("complete");
        b_idle.wait_secs = 20;
        b_idle.stage_idle = Some(true);
        let (_, a) = plate_step(&t, PlateEvent::Live(b_idle), 114, "t114");
        assert!(matches!(a, PlateAction::TakeFinishedPicture { save_to_media: true, .. }));
    }

    #[test]
    fn setting_off_and_no_camera_record_missing_reasons() {
        let (t, _) = plate_step(&PlateTracker::default(), PlateEvent::Live(live("printing")), 0, "t0");
        let mut off_setting = live("complete");
        off_setting.save_finished = false;
        let (t, a) = plate_step(&t, PlateEvent::Live(off_setting.clone()), 100, "t100");
        assert!(matches!(a, PlateAction::RecordMissing { reason: "setting_off", .. }));
        // Plate check still takes its own picture after wait (without saving to media).
        let (_, a) = plate_step(&t, PlateEvent::Live(off_setting), 120, "t120");
        assert!(matches!(a, PlateAction::TakeFinishedPicture { save_to_media: false, .. }));

        let (t, _) = plate_step(&PlateTracker::default(), PlateEvent::Live(live("printing")), 0, "t0");
        let mut no_cam = live("complete");
        no_cam.has_camera = false;
        let (_, a) = plate_step(&t, PlateEvent::Live(no_cam), 100, "t100");
        assert!(matches!(a, PlateAction::RecordMissing { reason: "no_camera", .. }));
    }

    #[test]
    fn timelapse_interval_pacing_pause_and_stop() {
        let mut tr = TimelapseTracker::default();
        let mut l = TimelapseLive {
            online: true,
            state: "printing".into(),
            job_id: Some("j1".into()),
            file: Some("benchy.gcode".into()),
            layer: None,
            has_camera: true,
            interval_secs: 20,
            style: "interval".into(),
            wants_timelapse: true,
            enough_space: true,
            ..Default::default()
        };

        // First tick starts recording and captures frame 1.
        match tr.step("kobra", &l, 100, "2026-12-22T10:00:00Z") {
            TimelapseAction::Capture { index, is_first, .. } => {
                assert_eq!(index, 1);
                assert!(is_first);
            }
            other => panic!("expected Capture frame 1, got {other:?}"),
        }
        tr.record_capture_ok("media/kobra/2026/20261222-100000-timelapse/0001.jpg".into(), 100, None, None, None, None);

        // At +19 s: not due yet.
        assert_eq!(tr.step("kobra", &l, 119, "2026-12-22T10:00:19Z"), TimelapseAction::None);

        // At +20 s: captures frame 2.
        match tr.step("kobra", &l, 120, "2026-12-22T10:00:20Z") {
            TimelapseAction::Capture { index, .. } => assert_eq!(index, 2),
            other => panic!("expected Capture frame 2, got {other:?}"),
        }
        tr.record_capture_ok("media/kobra/2026/20261222-100000-timelapse/0002.jpg".into(), 120, None, None, None, None);

        // Pause: no captures even long after interval.
        l.state = "paused".into();
        assert_eq!(tr.step("kobra", &l, 200, "2026-12-22T10:01:40Z"), TimelapseAction::None);
        assert!(tr.recording);

        // Print ends -> Finish sidecar with 2 frames.
        l.state = "complete".into();
        match tr.step("kobra", &l, 210, "2026-12-22T10:01:50Z") {
            TimelapseAction::Finish { sidecar, .. } => {
                assert_eq!(sidecar.status, "complete");
                assert_eq!(sidecar.frame_count, 2);
                assert_eq!(sidecar.pacing.as_deref(), Some("interval"));
                assert_eq!(sidecar.style_used.as_deref(), Some("interval"));
                assert_eq!(sidecar.ended_at.as_deref(), Some("2026-12-22T10:01:50Z"));
            }
            other => panic!("expected Finish, got {other:?}"),
        }
        assert!(!tr.recording);
    }

    #[test]
    fn timelapse_layer_pacing_respects_five_second_min_gap() {
        let mut tr = TimelapseTracker::default();
        let mut l = TimelapseLive {
            online: true,
            state: "printing".into(),
            job_id: Some("j2".into()),
            file: Some("vase.gcode".into()),
            layer: Some(1),
            has_camera: true,
            interval_secs: 20,
            style: "interval".into(),
            wants_timelapse: true,
            enough_space: true,
            ..Default::default()
        };
        assert!(matches!(tr.step("a1", &l, 100, "2026-12-22T10:00:00Z"), TimelapseAction::Capture { index: 1, .. }));
        tr.record_capture_ok("f1.jpg".into(), 100, Some(1), None, None, None);

        // Same layer 10 s later: no capture.
        assert_eq!(tr.step("a1", &l, 110, "2026-12-22T10:00:10Z"), TimelapseAction::None);

        // Layer changed to 2, only 4 s later: throttled.
        l.layer = Some(2);
        assert_eq!(tr.step("a1", &l, 104, "2026-12-22T10:00:04Z"), TimelapseAction::None);

        // Layer changed to 2, 5 s later: captures!
        assert!(matches!(tr.step("a1", &l, 105, "2026-12-22T10:00:05Z"), TimelapseAction::Capture { index: 2, .. }));
    }

    #[test]
    fn timelapse_steady_burst_and_fallback_without_layers() {
        // 1. Steady mode with layers triggers CaptureBurst on layer increase and records style_used = "steady".
        let mut tr = TimelapseTracker::default();
        let mut l = TimelapseLive {
            online: true,
            state: "printing".into(),
            job_id: Some("j4".into()),
            file: Some("part.gcode".into()),
            layer: Some(1),
            has_camera: true,
            interval_secs: 20,
            style: "steady".into(),
            wants_timelapse: true,
            enough_space: true,
            ..Default::default()
        };
        match tr.step("a1", &l, 100, "2026-12-22T10:00:00Z") {
            TimelapseAction::CaptureBurst { index, is_first, reference, .. } => {
                assert_eq!(index, 1);
                assert!(is_first);
                assert!(reference.is_none());
            }
            other => panic!("expected CaptureBurst 1, got {other:?}"),
        }
        // While burst_in_flight, no overlapping burst.
        l.layer = Some(2);
        assert_eq!(tr.step("a1", &l, 106, "2026-12-22T10:00:06Z"), TimelapseAction::None);

        // Complete burst 1.
        tr.burst_in_flight = false;
        let g1 = crate::timelapse::GrayBuf::new(4, 4, vec![100; 16]);
        tr.record_capture_ok("media/a1/2026/20261222-100000-timelapse/0001.jpg".into(), 100, Some(1), Some(0.0), Some(g1), Some(210.0));

        // Layer 2 after gap -> CaptureBurst with reference and kept_ys.
        match tr.step("a1", &l, 106, "2026-12-22T10:00:06Z") {
            TimelapseAction::CaptureBurst { index, reference, kept_ys, .. } => {
                assert_eq!(index, 2);
                assert!(reference.is_some());
                assert_eq!(kept_ys, vec![210.0]);
            }
            other => panic!("expected CaptureBurst 2, got {other:?}"),
        }
        tr.burst_in_flight = false;
        l.state = "complete".into();
        match tr.step("a1", &l, 120, "2026-12-22T10:00:20Z") {
            TimelapseAction::Finish { sidecar, .. } => {
                assert_eq!(sidecar.style_used.as_deref(), Some("steady"));
                assert_eq!(sidecar.frames.len(), 1);
                assert_eq!(sidecar.frames[0].score, Some(0.0));
            }
            other => panic!("expected Finish, got {other:?}"),
        }

        // 2. Steady mode without layer info falls back to interval and records style_used = "interval_fallback".
        let mut tr_fb = TimelapseTracker::default();
        let mut l_fb = TimelapseLive {
            online: true,
            state: "printing".into(),
            job_id: Some("j5".into()),
            file: Some("nolayer.gcode".into()),
            layer: None,
            has_camera: true,
            interval_secs: 15,
            style: "steady".into(),
            wants_timelapse: true,
            enough_space: true,
            ..Default::default()
        };
        assert!(matches!(tr_fb.step("ender", &l_fb, 100, "2026-12-22T10:00:00Z"), TimelapseAction::Capture { index: 1, .. }));
        tr_fb.record_capture_ok("f1.jpg".into(), 100, None, None, None, None);
        l_fb.state = "complete".into();
        match tr_fb.step("ender", &l_fb, 130, "2026-12-22T10:00:30Z") {
            TimelapseAction::Finish { sidecar, .. } => {
                assert_eq!(sidecar.style_used.as_deref(), Some("interval_fallback"));
                assert_eq!(sidecar.pacing.as_deref(), Some("interval"));
            }
            other => panic!("expected Finish interval_fallback, got {other:?}"),
        }
    }

    #[test]
    fn timelapse_low_space_and_frame_cap() {
        let mut tr = TimelapseTracker::default();
        let mut l = TimelapseLive {
            online: true,
            state: "printing".into(),
            job_id: Some("j3".into()),
            file: Some("huge.gcode".into()),
            layer: None,
            has_camera: true,
            interval_secs: 20,
            style: "interval".into(),
            wants_timelapse: true,
            enough_space: false,
            ..Default::default()
        };
        // Low space waits 3 minutes before recording failure once.
        assert_eq!(tr.step("a1", &l, 100, "2026-12-22T10:00:00Z"), TimelapseAction::None);
        assert_eq!(tr.step("a1", &l, 200, "2026-12-22T10:01:40Z"), TimelapseAction::None);
        match tr.step("a1", &l, 280, "2026-12-22T10:03:00Z") {
            TimelapseAction::StartFailed { reason, .. } => assert_eq!(reason, "low_space"),
            other => panic!("expected StartFailed low_space, got {other:?}"),
        }
        // Subsequent ticks while still low on space do not emit duplicate failures.
        assert_eq!(tr.step("a1", &l, 300, "2026-12-22T10:03:20Z"), TimelapseAction::None);
        assert!(!tr.recording);

        // Reset and test 6000-frame cap.
        let mut tr2 = TimelapseTracker::default();
        l.enough_space = true;
        assert!(matches!(tr2.step("a1", &l, 100, "2026-12-22T10:00:00Z"), TimelapseAction::Capture { index: 1, .. }));
        tr2.frame_count = TIMELAPSE_FRAME_CAP;
        match tr2.step("a1", &l, 120, "2026-12-22T10:00:20Z") {
            TimelapseAction::Finish { sidecar, .. } => {
                assert_eq!(sidecar.reason.as_deref(), Some("frame_cap"));
                assert_eq!(sidecar.frame_count, TIMELAPSE_FRAME_CAP);
            }
            other => panic!("expected Finish frame_cap, got {other:?}"),
        }
        assert!(!tr2.recording);
    }

    #[test]
    fn stale_job_request_expires_after_30_minutes() {
        let req = JobTimelapseRequest {
            want_timelapse: true,
            stop_requested: false,
            file: Some("benchy.3mf".into()),
            print_id: None,
            at: "2026-12-22T10:00:00Z".into(),
        };
        let at_s = crate::media::parse_rfc3339_secs(&req.at).unwrap();
        assert!(!is_job_request_stale(&req, at_s + JOB_REQUEST_TTL_SECS - 1));
        assert!(is_job_request_stale(&req, at_s + JOB_REQUEST_TTL_SECS));
        assert!(is_job_request_stale(&req, at_s + JOB_REQUEST_TTL_SECS + 120));
    }

    #[test]
    fn timelapse_mid_print_start_stop_keeps_frames_and_does_not_restart() {
        let mut tr = TimelapseTracker::default();
        // Print starts with timelapse off.
        let mut l = TimelapseLive {
            online: true,
            state: "printing".into(),
            job_id: Some("j10".into()),
            file: Some("part.gcode".into()),
            layer: Some(5),
            has_camera: true,
            interval_secs: 20,
            style: "interval".into(),
            wants_timelapse: false,
            stop_requested: false,
            request_at: None,
            enough_space: true,
            ..Default::default()
        };
        assert_eq!(tr.step("kobra", &l, 100, "2026-12-22T10:00:00Z"), TimelapseAction::None);
        assert!(!tr.recording);
        assert_eq!(tr.snapshot("kobra", "2026-12-22T10:00:00Z").state, "off");

        // User presses Start mid-print -> recording begins immediately.
        l.wants_timelapse = true;
        l.request_at = Some("2026-12-22T10:01:00Z".into());
        match tr.step("kobra", &l, 160, "2026-12-22T10:01:00Z") {
            TimelapseAction::Capture { index: 1, is_first: true, .. } => {}
            other => panic!("expected Capture 1 on mid-print start, got {other:?}"),
        }
        tr.record_capture_ok("media/kobra/2026/tl/0001.jpg".into(), 160, Some(5), None, None, None);
        assert_eq!(tr.snapshot("kobra", "2026-12-22T10:01:00Z").state, "recording");
        assert_eq!(tr.snapshot("kobra", "2026-12-22T10:01:00Z").frame_count, 1);

        // User presses Stop -> finishes with status == "stopped" and keeps frames.
        l.wants_timelapse = false;
        l.stop_requested = true;
        l.request_at = Some("2026-12-22T10:02:00Z".into());
        match tr.step("kobra", &l, 220, "2026-12-22T10:02:00Z") {
            TimelapseAction::Finish { sidecar, .. } => {
                assert_eq!(sidecar.status, "stopped");
                assert_eq!(sidecar.frame_count, 1);
                assert_eq!(sidecar.last_frame.as_deref(), Some("media/kobra/2026/tl/0001.jpg"));
            }
            other => panic!("expected Finish stopped, got {other:?}"),
        }
        assert!(!tr.recording);
        assert_eq!(tr.snapshot("kobra", "2026-12-22T10:02:00Z").state, "stopped");

        // Next tick while still printing (even if default is on): does NOT restart.
        l.wants_timelapse = true;
        l.stop_requested = false;
        l.layer = Some(6);
        assert_eq!(tr.step("kobra", &l, 240, "2026-12-22T10:02:20Z"), TimelapseAction::None);
        assert!(!tr.recording);

        // Pressing Start again with a fresh request_at restarts cleanly.
        l.request_at = Some("2026-12-22T10:03:00Z".into());
        assert!(matches!(tr.step("kobra", &l, 280, "2026-12-22T10:03:00Z"), TimelapseAction::Capture { index: 1, is_first: true, .. }));
    }

    #[test]
    fn timelapse_control_refuses_start_without_camera() {
        let dir = tempfile::tempdir().unwrap();
        let lib_dir = dir.path().join("library");
        std::fs::create_dir_all(&lib_dir).unwrap();
        let lib = spoolbook_core::library::Library::open_or_create(
            Box::new(spoolbook_core::store::FolderStore::new(&lib_dir)),
            "Test",
        )
        .unwrap();
        let mut settings = crate::Settings::default();
        settings.library_path = Some(lib_dir.to_string_lossy().into());
        settings.device_id = "test-dev".into();
        let state = AppState {
            settings: Mutex::new(settings),
            library: std::sync::RwLock::new(Some(lib)),
            lore_dir: dir.path().join("lore"),
            settings_path: dir.path().join("settings.json"),
            index_dir: dir.path().join("index"),
            hub: Mutex::new(None),
            hub_error: Mutex::new(None),
            hub_stage: Mutex::new(None),
            hub_cert_error: Mutex::new(None),
            finished: Default::default(),
            sensor_poll: Mutex::new(None),
            sensor_error: Mutex::new(None),
            library_move: Default::default(),
            reagents_cache: Mutex::new(None),
            forwarder: Arc::new(spoolbook_forward::Forwarder::open(&dir.path().join("data"), vec![])),
            #[cfg(desktop)]
            keep_awake: Mutex::new(crate::keep_awake::KeepAwakeController::new_platform(false)),
            ble: Arc::new(crate::ble::BleManager::new()),
            last_homebridge_sensors: Mutex::new(Vec::new()),
        };
        write_json(
            &state,
            &state_path("nocam"),
            &PrinterState {
                printer: "nocam".into(),
                at: now_rfc3339(),
                state: "no_camera".into(),
                ..Default::default()
            },
        )
        .unwrap();

        let st = timelapse_live_status(&state, "nocam").unwrap();
        assert!(!st.can_start);
        assert!(st.cannot_start_reason.as_deref().unwrap_or("").to_lowercase().contains("camera"));

        let err = timelapse_control(&state, "nocam", "start").unwrap_err();
        assert!(err.to_lowercase().contains("camera"), "{err}");
        assert!(read_json::<JobTimelapseRequest>(&state, &job_request_path("nocam")).is_none());
    }

    #[test]
    fn timelapse_light_whole_print_turns_on_at_start_and_restores_on_end_or_stop() {
        let mut tr = TimelapseTracker::default();
        let mut l = TimelapseLive {
            online: true,
            state: "printing".into(),
            has_camera: true,
            interval_secs: 20,
            style: "interval".into(),
            light_mode: "whole_print".into(),
            light: Some(false),
            wants_timelapse: true,
            enough_space: true,
            ..Default::default()
        };
        match tr.step("a1", &l, 100, "2026-12-22T10:00:00Z") {
            TimelapseAction::Capture { light_on_start, pulse_light, light_restore, .. } => {
                assert!(light_on_start, "whole_print must turn light on at start");
                assert!(!pulse_light);
                assert_eq!(light_restore, None);
            }
            other => panic!("expected Capture, got {other:?}"),
        }
        tr.record_capture_ok("f1.jpg".into(), 100, Some(1), None, None, None);

        // Next frame does not pulse or re-turn-on.
        l.layer = Some(2);
        l.light = Some(true);
        match tr.step("a1", &l, 125, "2026-12-22T10:00:25Z") {
            TimelapseAction::Capture { light_on_start, pulse_light, .. } => {
                assert!(!light_on_start);
                assert!(!pulse_light);
            }
            other => panic!("expected Capture, got {other:?}"),
        }
        tr.record_capture_ok("f2.jpg".into(), 125, Some(2), None, None, None);

        // Print ends -> restores original light state (false).
        l.state = "complete".into();
        match tr.step("a1", &l, 150, "2026-12-22T10:00:50Z") {
            TimelapseAction::Finish { restore_light, .. } => {
                assert_eq!(restore_light, Some(false));
            }
            other => panic!("expected Finish, got {other:?}"),
        }

        // Also test user stop mid-print when original light was true -> restores true.
        let mut tr2 = TimelapseTracker::default();
        let mut l2 = TimelapseLive {
            online: true,
            state: "printing".into(),
            has_camera: true,
            interval_secs: 20,
            style: "interval".into(),
            light_mode: "whole_print".into(),
            light: Some(true),
            wants_timelapse: true,
            enough_space: true,
            ..Default::default()
        };
        assert!(matches!(tr2.step("a1", &l2, 200, "2026-12-22T10:03:20Z"), TimelapseAction::Capture { light_on_start: true, .. }));
        l2.stop_requested = true;
        match tr2.step("a1", &l2, 210, "2026-12-22T10:03:30Z") {
            TimelapseAction::Finish { restore_light, .. } => {
                assert_eq!(restore_light, Some(true));
            }
            other => panic!("expected Finish on stop, got {other:?}"),
        }
    }

    #[test]
    fn timelapse_light_per_frame_pulses_around_each_burst_and_restores() {
        let mut tr = TimelapseTracker::default();
        let mut l = TimelapseLive {
            online: true,
            state: "printing".into(),
            layer: Some(1),
            has_camera: true,
            interval_secs: 20,
            style: "steady".into(),
            light_mode: "per_frame".into(),
            light: Some(false),
            wants_timelapse: true,
            enough_space: true,
            ..Default::default()
        };
        match tr.step("a1", &l, 100, "2026-12-22T10:00:00Z") {
            TimelapseAction::CaptureBurst { light_on_start, pulse_light, light_restore, .. } => {
                assert!(!light_on_start);
                assert!(pulse_light);
                assert_eq!(light_restore, Some(false));
            }
            other => panic!("expected CaptureBurst, got {other:?}"),
        }
        tr.burst_in_flight = false;
        tr.record_capture_ok("f1.jpg".into(), 100, Some(1), Some(0.1), None, None);

        l.layer = Some(2);
        match tr.step("a1", &l, 110, "2026-12-22T10:00:10Z") {
            TimelapseAction::CaptureBurst { pulse_light, light_restore, .. } => {
                assert!(pulse_light);
                assert_eq!(light_restore, Some(false));
            }
            other => panic!("expected CaptureBurst, got {other:?}"),
        }
    }

    #[test]
    fn timelapse_light_manual_or_external_change_stops_automatic_control() {
        let mut tr = TimelapseTracker::default();
        let mut l = TimelapseLive {
            online: true,
            state: "printing".into(),
            layer: Some(1),
            has_camera: true,
            interval_secs: 20,
            style: "steady".into(),
            light_mode: "per_frame".into(),
            light: Some(false),
            wants_timelapse: true,
            enough_space: true,
            ..Default::default()
        };
        assert!(matches!(tr.step("a1", &l, 100, "2026-12-22T10:00:00Z"), TimelapseAction::CaptureBurst { pulse_light: true, .. }));
        tr.burst_in_flight = false;
        tr.record_capture_ok("f1.jpg".into(), 100, Some(1), Some(0.1), None, None);

        // User manually toggles the light via SpoolBook.
        tr.mark_manual_light_change("a1", true);
        assert!(tr.light_overridden);

        // Next burst must NOT pulse or restore the light.
        l.layer = Some(2);
        match tr.step("a1", &l, 110, "2026-12-22T10:00:10Z") {
            TimelapseAction::CaptureBurst { pulse_light, light_restore, .. } => {
                assert!(!pulse_light, "manual change must stop automatic pulsing");
                assert_eq!(light_restore, None);
            }
            other => panic!("expected CaptureBurst, got {other:?}"),
        }

        // Also verify external light change detection in whole_print mode.
        let mut tr2 = TimelapseTracker::default();
        let mut l2 = TimelapseLive {
            online: true,
            state: "printing".into(),
            has_camera: true,
            interval_secs: 20,
            style: "interval".into(),
            light_mode: "whole_print".into(),
            light: Some(false),
            wants_timelapse: true,
            enough_space: true,
            ..Default::default()
        };
        assert!(matches!(tr2.step("a1", &l2, 100, "2026-12-22T10:00:00Z"), TimelapseAction::Capture { light_on_start: true, .. }));
        tr2.record_capture_ok("f1.jpg".into(), 100, None, None, None, None);
        // After grace window (>= 4 s), printer reports light=false (user turned it off externally).
        l2.light = Some(false);
        l2.state = "complete".into();
        match tr2.step("a1", &l2, 110, "2026-12-22T10:00:10Z") {
            TimelapseAction::Finish { restore_light, .. } => {
                assert_eq!(restore_light, None, "must not fight external manual light change");
            }
            other => panic!("expected Finish, got {other:?}"),
        }
    }

    #[test]
    fn timelapse_finish_burst_triggers_waits_for_stage_idle_and_marks_sidecar_phase() {
        let mut tr = TimelapseTracker::default();
        let mut l = TimelapseLive {
            online: true,
            state: "printing".into(),
            layer: Some(1),
            layers: Some(10),
            progress: Some(0.1),
            remaining_s: Some(600.0),
            has_camera: true,
            interval_secs: 20,
            style: "steady".into(),
            light_mode: "per_frame".into(),
            light: Some(false),
            finish_secs: 30,
            wants_timelapse: true,
            enough_space: true,
            ..Default::default()
        };
        assert!(matches!(tr.step("a1", &l, 100, "2026-12-22T10:00:00Z"), TimelapseAction::CaptureBurst { .. }));
        tr.burst_in_flight = false;
        tr.record_capture_ok("timelapses/a1/00001.jpg".into(), 100, Some(1), Some(0.1), None, None);

        // Approaching end (remaining_s <= 90) triggers StartFinishBurst with light kept ON.
        l.layer = Some(9);
        l.remaining_s = Some(85.0);
        match tr.step("a1", &l, 500, "2026-12-22T10:06:40Z") {
            TimelapseAction::StartFinishBurst { finish_secs, keep_light_on, light_restore, .. } => {
                assert_eq!(finish_secs, 30);
                assert!(keep_light_on, "per_frame keeps light ON through finish burst");
                assert_eq!(light_restore, Some(false));
            }
            other => panic!("expected StartFinishBurst, got {other:?}"),
        }

        // Still printing -> continue finish burst.
        assert!(tr.should_continue_finish_burst(&l, 510));
        tr.record_finish_frame_ok("timelapses/a1/00002.jpg".into(), 510, Some(10));

        // State leaves printing at t=520, printer end sequence busy (stage_idle = Some(false)).
        l.state = "complete".into();
        l.stage_idle = Some(false);
        assert!(tr.should_continue_finish_burst(&l, 520));
        assert!(tr.should_continue_finish_burst(&l, 549)); // 29 s < 30 s
        assert!(tr.should_continue_finish_burst(&l, 555)); // 35 s >= 30 s, but stage still busy

        // End sequence finishes at t=556 -> must wait 5 s tail (until t=561).
        l.stage_idle = Some(true);
        assert!(tr.should_continue_finish_burst(&l, 556));
        assert!(tr.should_continue_finish_burst(&l, 560));
        assert!(!tr.should_continue_finish_burst(&l, 561));

        // Sidecar marks finish frames with phase="finish" and steady=Some(false).
        let (_path, sc, restore) = tr.complete_finish_burst("complete", false, "2026-12-22T10:07:41Z");
        assert_eq!(restore, Some(false));
        assert_eq!(sc.frame_count, 2);
        let finish_meta = sc.frames.iter().find(|f| f.file == "00002.jpg").expect("finish frame meta");
        assert_eq!(finish_meta.phase.as_deref(), Some("finish"));
        assert_eq!(finish_meta.steady, Some(false));
    }

    #[test]
    fn printer_watch_info_and_skip_reason() {
        use spoolbook_core::library::Library;
        use spoolbook_core::store::FolderStore;

        let dir = tempfile::tempdir().unwrap();
        let lib_dir = dir.path().join("library");
        std::fs::create_dir_all(&lib_dir).unwrap();
        let lib = Library::open_or_create(Box::new(FolderStore::new(&lib_dir)), "Test").unwrap();
        lib.save_record(
            RecordKind::Companion,
            json!({
                "id": "p1",
                "nickname": "A1 Mini",
                "brand": "Bambu Lab",
                "model": "A1 Mini",
                "watch": { "on": true, "timelapse_default": true }
            }),
            None,
            None,
            "test-device",
        )
        .unwrap();
        lib.save_record(
            RecordKind::Companion,
            json!({
                "id": "p2",
                "nickname": "Kobra",
                "brand": "Anycubic",
                "model": "Kobra 3",
                "watch": { "on": false, "timelapse_default": false }
            }),
            None,
            None,
            "test-device",
        )
        .unwrap();
        let state = crate::AppState::for_test(lib, dir.path().to_path_buf());

        // Watching off by default -> watching_on=false, printer_watch_on=false.
        let info_off = printer_watch_info_now(&state, "p1").unwrap();
        assert!(!info_off.watching_on);
        assert!(!info_off.printer_watch_on);
        assert!(info_off.timelapse_default);
        assert_eq!(timelapse_skip_reason(&state, "p1"), Some("Camera watching is off"));

        // Turn global watching on -> p1 is watched, p2 is per-printer off.
        let (mut settings, old) = load_settings(&state).unwrap();
        settings.on = true;
        save_settings(&state, &settings, old.as_ref()).unwrap();

        let info_p1 = printer_watch_info_now(&state, "p1").unwrap();
        assert!(info_p1.watching_on);
        assert!(info_p1.printer_watch_on);
        assert!(info_p1.timelapse_default);
        assert_eq!(timelapse_skip_reason(&state, "p1"), None);

        let info_p2 = printer_watch_info_now(&state, "p2").unwrap();
        assert!(info_p2.watching_on);
        assert!(!info_p2.printer_watch_on);
        assert!(!info_p2.timelapse_default);
        assert_eq!(
            timelapse_skip_reason(&state, "p2"),
            Some("Camera watching is off for this printer")
        );

        // apply_timelapse_skipped attaches the reason to the matching Print record.
        note_timelapse_skipped("p1", Some("prn-99"), "Camera watching is off");
        let mut rec = json!({ "id": "prn-99", "companion": "p1", "name": "Benchy" });
        apply_timelapse_skipped(&mut rec);
        assert_eq!(
            rec.get("timelapse_skipped").and_then(Value::as_str),
            Some("Camera watching is off")
        );
    }

    #[test]
    fn timelapse_tracker_propagates_print_id_into_sidecar() {
        let mut tr = TimelapseTracker::default();
        let l = TimelapseLive {
            online: true,
            state: "printing".into(),
            job_id: Some("j1".into()),
            file: Some("benchy.gcode.3mf".into()),
            print_id: Some("prn-123".into()),
            layer: Some(1),
            layers: Some(100),
            has_camera: true,
            interval_secs: 15,
            style: "interval".into(),
            light_mode: "keep".into(),
            wants_timelapse: true,
            enough_space: true,
            ..Default::default()
        };
        let act = tr.step("p1", &l, 1000, "2026-12-23T10:00:00Z");
        assert!(matches!(act, TimelapseAction::Capture { is_first: true, .. }));
        let sc = tr.build_sidecar("recording", None, None, None);
        assert_eq!(sc.print_id.as_deref(), Some("prn-123"));
    }

    #[test]
    fn status_now_skips_on_order_printers() {
        use spoolbook_core::library::{Library, RecordKind};
        use spoolbook_core::store::FolderStore;

        let dir = tempfile::tempdir().unwrap();
        let lib_dir = dir.path().join("library");
        std::fs::create_dir_all(&lib_dir).unwrap();
        let lib = Library::open_or_create(Box::new(FolderStore::new(&lib_dir)), "Test").unwrap();
        lib.save_record(
            RecordKind::Companion,
            json!({
                "id": "mx-pro-order",
                "nickname": "MX Pro",
                "brand": "InfiMech",
                "model": "MX Pro",
                "status": "on_order",
                "scrying": { "kind": "moonraker", "host": "10.0.0.99" }
            }),
            None,
            None,
            "test-device",
        )
        .unwrap();
        let state = crate::AppState::for_test(lib, dir.path().to_path_buf());
        let status = status_now(&state).unwrap();
        assert_eq!(status["printers"].as_array().unwrap().len(), 0);
    }

    #[test]
    fn late_finished_candidate_checks_window_existing_media_and_newest_print() {
        let end_iso = "2026-12-22T10:00:00Z";
        let end_secs = crate::media::parse_rfc3339_secs(end_iso).unwrap();
        let recent_print = json!({
            "id": "kobra-1",
            "companion": "kobra",
            "status": "completed",
            "start": "2026-12-22T09:00:00Z",
            "end": end_iso,
            "file": "benchy.3mf"
        });

        // Within 2 hours and no picture -> returns Capture candidate.
        match late_finished_candidate(&[recent_print.clone()], &[], "kobra", end_secs + 3600) {
            LateCandidate::Capture(t) => assert_eq!(t.print_id, "kobra-1"),
            other => panic!("expected Capture, got {other:?}"),
        }

        // Past 2 hours -> Done.
        assert_eq!(
            late_finished_candidate(&[recent_print.clone()], &[], "kobra", end_secs + crate::media::LATE_WINDOW_SECS + 1),
            LateCandidate::Done
        );

        // Already has a finished picture -> Done.
        let existing = crate::media::MediaSidecar {
            schema: 1,
            kind: "picture".into(),
            role: "finished".into(),
            companion: "kobra".into(),
            job: None,
            file: Some("benchy.3mf".into()),
            status: "complete".into(),
            taken_at: "2026-12-22T10:01:00Z".into(),
            plate: None,
            print_id: Some("kobra-1".into()),
            model_id: None,
            picture: Some("media/kobra/2026/20261222-100100-finished.jpg".into()),
            reason: None,
            reason_detail: None,
            late: false,
            progress: None,
            layer: None,
        };
        assert_eq!(
            late_finished_candidate(&[recent_print.clone()], &[existing.clone()], "kobra", end_secs + 1800),
            LateCandidate::Done
        );

        // A manual snapshot alone must NOT block the late finished picture.
        let snap_only = crate::media::MediaSidecar {
            role: "snapshot".into(),
            picture: Some("media/kobra/2026/20261222-100100-snapshot.jpg".into()),
            ..existing.clone()
        };
        assert!(matches!(
            late_finished_candidate(&[recent_print.clone()], &[snap_only], "kobra", end_secs + 1800),
            LateCandidate::Capture(_)
        ));

        // Newer print still marked printing -> StillPrinting (retries on later look).
        let newer_printing = json!({
            "id": "kobra-2",
            "companion": "kobra",
            "status": "printing",
            "start": "2026-12-22T10:15:00Z",
            "file": "vase.3mf"
        });
        assert_eq!(
            late_finished_candidate(&[recent_print, newer_printing], &[], "kobra", end_secs + 1800),
            LateCandidate::StillPrinting
        );
    }

    #[test]
    fn late_check_retries_when_record_closes_on_second_look_and_captures_once() {
        let end_iso = "2026-12-22T10:00:00Z";
        let end_secs = crate::media::parse_rfc3339_secs(end_iso).unwrap();
        let t0 = end_secs + 300; // 5 minutes after print finished
        let mut tracker = LateCheckTracker::default();
        tracker.arm(t0);

        let mut captures = Vec::<String>::new();
        let run_look = |tracker: &mut LateCheckTracker, now_s: i64, prints: &[Value], captures: &mut Vec<String>| {
            if !tracker.should_check(now_s) {
                return;
            }
            let done = match late_finished_candidate(prints, &[], "kobra", now_s) {
                LateCandidate::Capture(t) => {
                    captures.push(t.print_id);
                    true
                }
                LateCandidate::StillPrinting => false,
                LateCandidate::Done => true,
            };
            tracker.record_result(now_s, done);
        };

        // Look 1: record is still `printing` -> no capture, stays pending.
        let still_printing = vec![json!({
            "id": "kobra-1",
            "companion": "kobra",
            "status": "printing",
            "start": "2026-12-22T09:00:00Z",
            "file": "benchy.3mf"
        })];
        run_look(&mut tracker, t0, &still_printing, &mut captures);
        assert!(captures.is_empty());
        assert!(tracker.pending);

        // Look 1b (30s later): throttled to at most once a minute, even if record already closed.
        let closed = vec![json!({
            "id": "kobra-1",
            "companion": "kobra",
            "status": "completed",
            "start": "2026-12-22T09:00:00Z",
            "end": end_iso,
            "file": "benchy.3mf"
        })];
        run_look(&mut tracker, t0 + 30, &closed, &mut captures);
        assert!(captures.is_empty());
        assert!(tracker.pending);

        // Look 2 (60s later): record is closed -> captures one picture and clears pending.
        run_look(&mut tracker, t0 + 60, &closed, &mut captures);
        assert_eq!(captures, vec!["kobra-1"]);
        assert!(!tracker.pending);

        // Look 3 (120s later): pending is cleared -> no second picture.
        run_look(&mut tracker, t0 + 120, &closed, &mut captures);
        assert_eq!(captures, vec!["kobra-1"]);
    }

    #[test]
    fn timelapse_hints_and_eligibility_distinguish_needs_code_and_offline_from_no_camera() {
        use spoolbook_core::library::Library;
        use spoolbook_core::store::FolderStore;

        let dir = tempfile::tempdir().unwrap();
        let lib_dir = dir.path().join("library");
        std::fs::create_dir_all(&lib_dir).unwrap();
        let lib = Library::open_or_create(Box::new(FolderStore::new(&lib_dir)), "Test").unwrap();
        lib.save_record(
            RecordKind::Companion,
            json!({
                "id": "watch-needs-code",
                "nickname": "Desk A1",
                "brand": "Bambu Lab",
                "model": "A1",
                "scrying": { "kind": "bambu", "host": "10.255.255.1", "serial": "01S00A000000088" }
            }),
            None,
            None,
            "test-device",
        )
        .unwrap();
        lib.save_record(
            RecordKind::Companion,
            json!({
                "id": "watch-offline-moon",
                "nickname": "Kobra",
                "brand": "Anycubic",
                "model": "Kobra S1",
                "scrying": { "kind": "moonraker", "host": "10.255.255.1:7125" }
            }),
            None,
            None,
            "test-device",
        )
        .unwrap();

        let state = crate::AppState::for_test(lib, dir.path().to_path_buf());
        let (mut settings, old) = load_settings(&state).unwrap();
        settings.on = true;
        save_settings(&state, &settings, old.as_ref()).unwrap();

        // Bambu missing access code: must not report no_camera.
        let info_code = printer_watch_info_now(&state, "watch-needs-code").unwrap();
        assert_eq!(info_code.online, Some(false));
        assert_eq!(info_code.needs, Some(crate::scrying::LiveNeeds::NeedsAccessCode));
        assert!(info_code.has_camera);
        assert_eq!(timelapse_skip_reason(&state, "watch-needs-code"), Some("Needs its access code on this computer"));
        let (can_start, reason) = start_eligibility(&state, "watch-needs-code");
        assert!(!can_start);
        assert_eq!(reason.as_deref(), Some("Needs its access code on this computer."));

        // Offline Moonraker: must report Not connected, not no_camera.
        let info_off = printer_watch_info_now(&state, "watch-offline-moon").unwrap();
        assert_eq!(info_off.online, Some(false));
        assert_eq!(info_off.needs, None);
        assert!(info_off.has_camera);
        assert_eq!(timelapse_skip_reason(&state, "watch-offline-moon"), Some("Not connected"));
        let (can_start_off, reason_off) = start_eligibility(&state, "watch-offline-moon");
        assert!(!can_start_off);
        assert_eq!(reason_off.as_deref(), Some("Not connected."));
    }

    #[cfg(any(target_os = "linux", target_os = "macos"))]
    #[test]
    fn a_finished_timelapse_gets_one_video_after_its_last_picture() {
        if !crate::timelapse_export::encoder_availability().0 {
            eprintln!("skipped: no ffmpeg here");
            return;
        }
        let dir = tempfile::tempdir().unwrap();
        let (state, _) = crate::build_state(dir.path().join("config"), dir.path().join("data"), None);
        let root = dir.path().join("library");
        std::fs::create_dir_all(&root).unwrap();
        *state.library.write().unwrap() = Some(crate::open_library(root.to_str().unwrap(), &dir.path().join("index")).unwrap());
        state.settings.lock().unwrap().library_path = Some(root.to_string_lossy().into());
        let base = "media/kobra/2026/20261228-110000-timelapse";
        std::fs::create_dir_all(root.join(base)).unwrap();
        for i in 1..=6u32 {
            let img = spoolbook_watch::image::RgbImage::from_pixel(160, 120, spoolbook_watch::image::Rgb([(i * 30) as u8, 90, 40]));
            img.save(root.join(format!("{base}/{i:04}.jpg"))).unwrap();
        }
        let sc = json!({ "schema": 1, "kind": "timelapse", "companion": "kobra", "job": null, "file": null, "status": "complete", "started_at": "2026-12-28T11:00:00Z", "print_id": null, "folder": base, "frame_count": 6 });
        std::fs::write(root.join(format!("{base}.json")), sc.to_string()).unwrap();
        let host = Host::new(Arc::new(state), Arc::new(crate::host::NoWindow), Arc::new(|_: &str| None));

        // The print ended; then its finished picture arrived while the first call was still waiting.
        finish_timelapse(host.clone(), base.into(), Duration::from_millis(1500));
        std::thread::sleep(Duration::from_millis(100));
        finish_timelapse(host.clone(), base.into(), Duration::ZERO);
        let made = || crate::media::media_timelapse_now(host.state(), base).unwrap().export;
        let t = Instant::now();
        while made().is_none() {
            assert!(t.elapsed() < Duration::from_secs(20), "no video was made");
            std::thread::sleep(Duration::from_millis(50));
        }
        let video = root.join(format!("{base}.m4v"));
        let first = std::fs::metadata(&video).unwrap().modified().unwrap();
        std::thread::sleep(Duration::from_millis(2000));
        assert_eq!(std::fs::metadata(&video).unwrap().modified().unwrap(), first, "it was made twice");
    }

    fn test_jpeg(val: u8) -> Vec<u8> {
        let img = spoolbook_watch::image::RgbImage::from_pixel(
            32,
            24,
            spoolbook_watch::image::Rgb([val, val.saturating_add(20), val.saturating_add(40)]),
        );
        let mut out = Vec::new();
        let mut enc = spoolbook_watch::image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 80);
        enc.encode_image(&img).unwrap();
        out
    }

    fn open_temp_lib() -> (tempfile::TempDir, spoolbook_core::library::Library) {
        let dir = tempfile::tempdir().unwrap();
        let lib_dir = dir.path().join("library");
        std::fs::create_dir_all(&lib_dir).unwrap();
        let lib = spoolbook_core::library::Library::open_or_create(
            Box::new(spoolbook_core::store::FolderStore::new(&lib_dir)),
            "Test",
        )
        .unwrap();
        (dir, lib)
    }

    #[test]
    fn timelapse_restart_resumes_steady_and_interval_in_same_folder() {
        // --- Part 1: Steady (layer-paced) ---
        let (_dir, lib) = open_temp_lib();
        let mut tr = TimelapseTracker::default();
        let mut live = TimelapseLive {
            online: true,
            state: "printing".into(),
            job_id: Some("job-42".into()),
            file: Some("dragon.3mf".into()),
            print_id: Some("kobra-42".into()),
            layer: Some(1),
            layers: Some(100),
            elapsed_s: Some(30.0),
            has_camera: true,
            interval_secs: 20,
            style: "steady".into(),
            wants_timelapse: true,
            enough_space: true,
            ..Default::default()
        };
        let t0 = now_unix_secs() - 300;
        let t0_iso = crate::media::unix_secs_to_rfc3339(t0);
        let t30_iso = crate::media::unix_secs_to_rfc3339(t0 + 30);
        let t420_iso = crate::media::unix_secs_to_rfc3339(t0 + 420);
        let t480_iso = crate::media::unix_secs_to_rfc3339(t0 + 480);
        let (folder, sc_path) = match tr.step("kobra", &live, t0, &t0_iso) {
            TimelapseAction::CaptureBurst { folder, sidecar_path, index: 1, .. } => (folder, sidecar_path),
            other => panic!("expected CaptureBurst index 1, got {other:?}"),
        };
        tr.burst_in_flight = false;
        let jpg1 = test_jpeg(40);
        let f1 = crate::media::save_timelapse_frame_in(&lib, &folder, 1, &jpg1).unwrap();
        let g1 = crate::timelapse::decode_gray(&jpg1, crate::timelapse::BURST_WIDTH).unwrap();
        tr.record_capture_ok(f1, t0, Some(1), Some(0.5), Some(g1), Some(120.0));

        live.layer = Some(2);
        live.elapsed_s = Some(60.0);
        assert!(matches!(tr.step("kobra", &live, t0 + 30, &t30_iso), TimelapseAction::CaptureBurst { index: 2, .. }));
        tr.burst_in_flight = false;
        let jpg2 = test_jpeg(80);
        let f2 = crate::media::save_timelapse_frame_in(&lib, &folder, 2, &jpg2).unwrap();
        let g2 = crate::timelapse::decode_gray(&jpg2, crate::timelapse::BURST_WIDTH).unwrap();
        tr.record_capture_ok(f2, t0 + 30, Some(2), Some(0.8), Some(g2), Some(121.0));
        let sc = tr.build_sidecar("recording", None, None, None);
        crate::media::save_timelapse_sidecar_in(&lib, &sc_path, &sc).unwrap();

        // Simulate app restart with fresh in-memory tracker (after the saved frame mtimes).
        let mut tr2 = TimelapseTracker::default();
        live.layer = Some(5);
        live.elapsed_s = Some(150.0);
        let out = prepare_timelapse_after_restart_in(
            &lib, &mut tr2, "mac-a", true, "kobra", &live, t0 + 420, &t420_iso,
        );
        assert_eq!(out, ResumeOutcome::Resumed);
        assert_eq!(tr2.folder, folder);
        assert_eq!(tr2.started_at, t0_iso);
        assert_eq!(tr2.frame_count, 2);
        assert_eq!(tr2.next_frame_index(), 3);
        assert_eq!(tr2.gaps, 1);
        assert_eq!(tr2.last_layer, Some(2));
        assert_eq!(tr2.kept_ys, vec![120.0, 121.0]);
        assert_eq!(tr2.recent_grays.len(), 2);

        match tr2.step("kobra", &live, t0 + 420, &t420_iso) {
            TimelapseAction::CaptureBurst { folder: f, index, is_first, reference, kept_ys, .. } => {
                assert_eq!(f, folder);
                assert_eq!(index, 3);
                assert!(!is_first);
                assert!(reference.is_some());
                assert_eq!(kept_ys, vec![120.0, 121.0]);
            }
            other => panic!("expected CaptureBurst index 3 after restart, got {other:?}"),
        }
        tr2.burst_in_flight = false;
        let jpg3 = test_jpeg(120);
        let f3 = crate::media::save_timelapse_frame_in(&lib, &folder, 3, &jpg3).unwrap();
        tr2.record_capture_ok(f3, t0 + 420, Some(5), Some(1.1), None, Some(120.5));
        live.state = "complete".into();
        match tr2.step("kobra", &live, t0 + 480, &t480_iso) {
            TimelapseAction::Finish { sidecar_path, sidecar, .. } => {
                assert_eq!(sidecar_path, sc_path);
                assert_eq!(sidecar.frame_count, 3);
                assert_eq!(sidecar.gaps, 1);
                crate::media::save_timelapse_sidecar_in(&lib, &sidecar_path, &sidecar).unwrap();
            }
            other => panic!("expected Finish, got {other:?}"),
        }
        let items = crate::media::list_in(&lib, None, &crate::media::MediaFilter::default()).unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].path.as_deref(), Some(folder.as_str()));
        let for_p = crate::media::for_print_in(&lib, "kobra-42").unwrap();
        assert_eq!(for_p.len(), 1);

        // --- Part 2: Interval ---
        let (_dir2, lib2) = open_temp_lib();
        let mut itr = TimelapseTracker::default();
        let mut ilive = TimelapseLive {
            online: true,
            state: "printing".into(),
            job_id: Some("job-99".into()),
            file: Some("vase.gcode".into()),
            elapsed_s: Some(10.0),
            has_camera: true,
            interval_secs: 15,
            style: "interval".into(),
            wants_timelapse: true,
            enough_space: true,
            ..Default::default()
        };
        let (ifolder, isc_path) = match itr.step("a1", &ilive, t0, "2026-12-30T10:00:00Z") {
            TimelapseAction::Capture { folder, sidecar_path, index: 1, .. } => (folder, sidecar_path),
            other => panic!("expected Capture index 1, got {other:?}"),
        };
        let if1 = crate::media::save_timelapse_frame_in(&lib2, &ifolder, 1, &test_jpeg(50)).unwrap();
        itr.record_capture_ok(if1, t0, None, None, None, None);
        crate::media::save_timelapse_sidecar_in(&lib2, &isc_path, &itr.build_sidecar("recording", None, None, None)).unwrap();

        let mut itr2 = TimelapseTracker::default();
        ilive.elapsed_s = Some(70.0);
        assert_eq!(
            prepare_timelapse_after_restart_in(&lib2, &mut itr2, "mac-a", true, "a1", &ilive, t0 + 60, "2026-12-30T10:01:00Z"),
            ResumeOutcome::Resumed
        );
        assert_eq!(itr2.folder, ifolder);
        assert_eq!(itr2.pacing, "interval");
        assert_eq!(itr2.style_used, "interval");
        assert_eq!(itr2.gaps, 1);
        // Force last_capture_secs in the past so interval is due.
        itr2.last_capture_secs = Some(t0);
        match itr2.step("a1", &ilive, t0 + 60, "2026-12-30T10:01:00Z") {
            TimelapseAction::Capture { folder, index: 2, is_first: false, .. } => assert_eq!(folder, ifolder),
            other => panic!("expected Capture index 2, got {other:?}"),
        }
        let items2 = crate::media::list_in(&lib2, None, &crate::media::MediaFilter::default()).unwrap();
        assert_eq!(items2.len(), 1);
    }

    #[test]
    fn timelapse_camera_wait_0_30_and_300_secs_replaces_failed_sidecar() {
        let t0 = crate::media::parse_rfc3339_secs("2026-12-30T10:00:00Z").unwrap();
        let base_live = |has_cam: bool| TimelapseLive {
            online: true,
            state: "printing".into(),
            job_id: Some("j1".into()),
            file: Some("benchy.3mf".into()),
            has_camera: has_cam,
            interval_secs: 20,
            style: "interval".into(),
            wants_timelapse: true,
            enough_space: true,
            ..Default::default()
        };

        // 0s: camera already known -> starts immediately.
        let mut tr0 = TimelapseTracker::default();
        assert!(matches!(tr0.step("kobra", &base_live(true), t0, "2026-12-30T10:00:00Z"), TimelapseAction::Capture { index: 1, .. }));

        // 30s: camera missing at t=0, appears at t=30 -> waits without failing, then starts.
        let mut tr30 = TimelapseTracker::default();
        assert_eq!(tr30.step("kobra", &base_live(false), t0, "2026-12-30T10:00:00Z"), TimelapseAction::None);
        assert_eq!(tr30.step("kobra", &base_live(false), t0 + 20, "2026-12-30T10:00:20Z"), TimelapseAction::None);
        assert!(tr30.last_fail.is_none());
        assert!(matches!(tr30.step("kobra", &base_live(true), t0 + 30, "2026-12-30T10:00:30Z"), TimelapseAction::Capture { index: 1, .. }));

        // 300s: camera missing past 180s -> records failure ONCE, then recovers at 300s and replaces failed sidecar.
        let (_dir, lib) = open_temp_lib();
        let mut tr300 = TimelapseTracker::default();
        assert_eq!(tr300.step("kobra", &base_live(false), t0, "2026-12-30T10:00:00Z"), TimelapseAction::None);
        assert_eq!(tr300.step("kobra", &base_live(false), t0 + 179, "2026-12-30T10:02:59Z"), TimelapseAction::None);
        let fail_sc = match tr300.step("kobra", &base_live(false), t0 + 180, "2026-12-30T10:03:00Z") {
            TimelapseAction::StartFailed { started_at, reason, detail } => {
                assert_eq!(reason, "no_camera");
                crate::media::save_timelapse_missing_in(
                    &lib, "kobra", Some("j1".into()), Some("benchy.3mf".into()),
                    "failed", &started_at, None, reason, detail,
                ).unwrap()
            }
            other => panic!("expected StartFailed at 180s, got {other:?}"),
        };
        // Truly camera-less printer: no second failure emitted on subsequent ticks.
        assert_eq!(tr300.step("kobra", &base_live(false), t0 + 240, "2026-12-30T10:04:00Z"), TimelapseAction::None);
        let sidecar_count = |l: &spoolbook_core::library::Library| {
            l.store().list("media/kobra").unwrap().into_iter().filter(|e| e.path.ends_with("-timelapse.json")).count()
        };
        assert_eq!(sidecar_count(&lib), 1, "camera-less printer should write only one failed sidecar");

        // Camera turns up at 300s -> starts recording and replaces the failed sidecar.
        let (folder, new_sc_path) = match tr300.step("kobra", &base_live(true), t0 + 300, "2026-12-30T10:05:00Z") {
            TimelapseAction::Capture { folder, sidecar_path, index: 1, .. } => (folder, sidecar_path),
            other => panic!("expected Capture at 300s, got {other:?}"),
        };
        let old_p = tr300.pending_replace_sidecar.take();
        assert_eq!(old_p.as_deref(), Some(fail_sc.as_str()));
        remove_replaced_sidecar_in(&lib, old_p.as_deref(), &new_sc_path);
        let f1 = crate::media::save_timelapse_frame_in(&lib, &folder, 1, &test_jpeg(90)).unwrap();
        tr300.record_capture_ok(f1, t0 + 300, None, None, None, None);
        crate::media::save_timelapse_sidecar_in(&lib, &new_sc_path, &tr300.build_sidecar("complete", Some("2026-12-30T10:10:00Z".into()), None, None)).unwrap();

        assert_eq!(sidecar_count(&lib), 1, "failed sidecar file should be replaced on disk");
        let items = crate::media::list_in(&lib, None, &crate::media::MediaFilter::default()).unwrap();
        assert_eq!(items.len(), 1, "failed sidecar should be replaced, not duplicated");
        assert_eq!(items[0].path.as_deref(), Some(folder.as_str()));
        assert_eq!(items[0].status.as_deref(), Some("complete"));
    }

    #[test]
    fn timelapse_same_file_printed_twice_does_not_merge() {
        let (_dir, lib) = open_temp_lib();
        let t0 = crate::media::parse_rfc3339_secs("2026-12-30T10:00:00Z").unwrap();
        let (folder1, sc_path1) = crate::media::timelapse_paths("a1", "2026-12-30T10:00:00Z");
        let f1 = crate::media::save_timelapse_frame_in(&lib, &folder1, 1, &test_jpeg(30)).unwrap();
        let mut tr1 = TimelapseTracker::default();
        tr1.companion = "a1".into();
        tr1.folder = folder1.clone();
        tr1.sidecar_path = sc_path1.clone();
        tr1.file = Some("benchy.3mf".into());
        tr1.started_at = "2026-12-30T10:00:00Z".into();
        tr1.interval_secs = 20;
        tr1.pacing = "layer".into();
        tr1.style_used = "steady".into();
        tr1.frame_count = 1;
        tr1.first_frame = Some(f1.clone());
        tr1.last_frame = Some(f1);
        tr1.last_layer = Some(40);
        let mut sc1 = tr1.build_sidecar("stopped", Some("2026-12-30T10:25:00Z".into()), None, None);
        sc1.stale_closed = true;
        crate::media::save_timelapse_sidecar_in(&lib, &sc_path1, &sc1).unwrap();

        // Second print of the exact same file starts at 11:00:00Z (elapsed_s = 60s at 11:01:00Z).
        let mut tr2 = TimelapseTracker::default();
        let live2 = TimelapseLive {
            online: true,
            state: "printing".into(),
            job_id: None,
            file: Some("benchy.3mf".into()),
            layer: Some(2),
            elapsed_s: Some(60.0),
            has_camera: true,
            interval_secs: 20,
            style: "steady".into(),
            wants_timelapse: true,
            enough_space: true,
            ..Default::default()
        };
        let t2 = crate::media::parse_rfc3339_secs("2026-12-30T11:01:00Z").unwrap();
        let out = prepare_timelapse_after_restart_in(
            &lib, &mut tr2, "mac-a", true, "a1", &live2, t2, "2026-12-30T11:01:00Z",
        );
        assert_eq!(out, ResumeOutcome::None, "must not merge second print of same file");
        let (folder2, sc_path2) = match tr2.step("a1", &live2, t2, "2026-12-30T11:01:00Z") {
            TimelapseAction::CaptureBurst { folder, sidecar_path, index: 1, .. } => (folder, sidecar_path),
            other => panic!("expected fresh CaptureBurst index 1, got {other:?}"),
        };
        assert_ne!(folder2, folder1);
        let f2 = crate::media::save_timelapse_frame_in(&lib, &folder2, 1, &test_jpeg(60)).unwrap();
        tr2.burst_in_flight = false;
        tr2.record_capture_ok(f2, t2, Some(2), None, None, None);
        crate::media::save_timelapse_sidecar_in(&lib, &sc_path2, &tr2.build_sidecar("complete", Some("2026-12-30T11:30:00Z".into()), None, None)).unwrap();
        assert_eq!(crate::media::list_in(&lib, None, &crate::media::MediaFilter::default()).unwrap().len(), 2);
        let _ = t0;
    }

    #[test]
    fn timelapse_missing_job_and_klipper_minus_one() {
        let (_dir, lib) = open_temp_lib();
        let t0 = crate::media::parse_rfc3339_secs("2026-12-30T10:00:00Z").unwrap();
        // Klipper job "-1" with matching file & fitting elapsed_s -> resumes.
        let (folder, sc_path) = crate::media::timelapse_paths("voron", "2026-12-30T10:00:00Z");
        let f1 = crate::media::save_timelapse_frame_in(&lib, &folder, 1, &test_jpeg(55)).unwrap();
        let mut tr = TimelapseTracker::default();
        tr.companion = "voron".into();
        tr.folder = folder.clone();
        tr.sidecar_path = sc_path.clone();
        tr.job = Some("-1".into());
        tr.file = Some("bracket.gcode".into());
        tr.started_at = "2026-12-30T10:00:00Z".into();
        tr.interval_secs = 20;
        tr.pacing = "interval".into();
        tr.style_used = "interval".into();
        tr.frame_count = 1;
        tr.first_frame = Some(f1.clone());
        tr.last_frame = Some(f1);
        crate::media::save_timelapse_sidecar_in(&lib, &sc_path, &tr.build_sidecar("recording", None, None, None)).unwrap();

        let mut live = TimelapseLive {
            online: true,
            state: "printing".into(),
            job_id: Some("-1".into()),
            file: Some("bracket.gcode".into()),
            elapsed_s: Some(300.0),
            has_camera: true,
            interval_secs: 20,
            style: "interval".into(),
            wants_timelapse: true,
            enough_space: true,
            ..Default::default()
        };
        let mut resumed = TimelapseTracker::default();
        assert_eq!(
            prepare_timelapse_after_restart_in(&lib, &mut resumed, "mac-a", true, "voron", &live, t0 + 300, "2026-12-30T10:05:00Z"),
            ResumeOutcome::Resumed
        );
        assert_eq!(resumed.folder, folder);

        // Same Klipper "-1" and same file, but a newer print record exists -> must NOT merge.
        lib.save_record(
            RecordKind::Print,
            json!({
                "id": "voron-second",
                "companion": "voron",
                "file": "bracket.gcode",
                "status": "printing",
                "start": "2026-12-30T10:29:00Z"
            }),
            None,
            None,
            "test",
        )
        .unwrap();
        live.elapsed_s = Some(60.0);
        let mut second = TimelapseTracker::default();
        assert_eq!(
            prepare_timelapse_after_restart_in(&lib, &mut second, "mac-a", true, "voron", &live, t0 + 1800, "2026-12-30T10:30:00Z"),
            ResumeOutcome::None
        );

        // Bambu missing job (None) with matching file & fitting elapsed_s -> resumes.
        let (bfolder, bsc_path) = crate::media::timelapse_paths("a1", "2026-12-30T10:00:00Z");
        let bf1 = crate::media::save_timelapse_frame_in(&lib, &bfolder, 1, &test_jpeg(75)).unwrap();
        let mut btr = TimelapseTracker::default();
        btr.companion = "a1".into();
        btr.folder = bfolder.clone();
        btr.sidecar_path = bsc_path.clone();
        btr.job = None;
        btr.file = Some("plate.3mf".into());
        btr.started_at = "2026-12-30T10:00:00Z".into();
        btr.interval_secs = 20;
        btr.pacing = "interval".into();
        btr.style_used = "interval".into();
        btr.frame_count = 1;
        btr.first_frame = Some(bf1.clone());
        btr.last_frame = Some(bf1);
        crate::media::save_timelapse_sidecar_in(&lib, &bsc_path, &btr.build_sidecar("recording", None, None, None)).unwrap();

        let blive = TimelapseLive {
            online: true,
            state: "printing".into(),
            job_id: None,
            file: Some("plate.3mf".into()),
            elapsed_s: Some(240.0),
            has_camera: true,
            interval_secs: 20,
            style: "interval".into(),
            wants_timelapse: true,
            enough_space: true,
            ..Default::default()
        };
        let mut bresumed = TimelapseTracker::default();
        assert_eq!(
            prepare_timelapse_after_restart_in(&lib, &mut bresumed, "mac-a", true, "a1", &blive, t0 + 240, "2026-12-30T10:04:00Z"),
            ResumeOutcome::Resumed
        );
        assert_eq!(bresumed.folder, bfolder);
    }

    #[test]
    fn timelapse_user_stopped_stays_stopped_while_stale_closed_resumes() {
        let (_dir, lib) = open_temp_lib();
        let t0 = crate::media::parse_rfc3339_secs("2026-12-30T10:00:00Z").unwrap();
        let (folder, sc_path) = crate::media::timelapse_paths("kobra", "2026-12-30T10:00:00Z");
        let f1 = crate::media::save_timelapse_frame_in(&lib, &folder, 1, &test_jpeg(45)).unwrap();
        // Old-format sidecar JSON without stale_closed field -> treated as user-stopped.
        let old_json = json!({
            "schema": 1,
            "kind": "timelapse",
            "companion": "kobra",
            "job": "j7",
            "file": "cup.3mf",
            "status": "stopped",
            "started_at": "2026-12-30T10:00:00Z",
            "ended_at": "2026-12-30T10:05:00Z",
            "print_id": null,
            "folder": folder,
            "frame_count": 1,
            "first_frame": f1,
            "last_frame": f1,
        });
        lib.store().write(&sc_path, &serde_json::to_vec(&old_json).unwrap(), Expect::Any).unwrap();

        let live = TimelapseLive {
            online: true,
            state: "printing".into(),
            job_id: Some("j7".into()),
            file: Some("cup.3mf".into()),
            elapsed_s: Some(360.0),
            has_camera: true,
            interval_secs: 20,
            style: "interval".into(),
            wants_timelapse: true,
            enough_space: true,
            ..Default::default()
        };
        let mut tr = TimelapseTracker::default();
        assert_eq!(
            prepare_timelapse_after_restart_in(&lib, &mut tr, "mac-a", true, "kobra", &live, t0 + 360, "2026-12-30T10:06:00Z"),
            ResumeOutcome::UserStopped
        );
        assert!(tr.stopped_by_user);
        assert_eq!(tr.step("kobra", &live, t0 + 360, "2026-12-30T10:06:00Z"), TimelapseAction::None);

        // Now verify stale-closed by media::list_in sets stale_closed=true and DOES resume.
        let (_dir2, lib2) = open_temp_lib();
        let (folder2, sc_path2) = crate::media::timelapse_paths("kobra", "2026-12-30T10:00:00Z");
        let f2 = crate::media::save_timelapse_frame_in(&lib2, &folder2, 1, &test_jpeg(45)).unwrap();
        let mut rec_tr = TimelapseTracker::default();
        rec_tr.companion = "kobra".into();
        rec_tr.folder = folder2.clone();
        rec_tr.sidecar_path = sc_path2.clone();
        rec_tr.job = Some("j8".into());
        rec_tr.file = Some("mug.3mf".into());
        rec_tr.started_at = "2026-12-30T10:00:00Z".into();
        rec_tr.interval_secs = 20;
        rec_tr.pacing = "interval".into();
        rec_tr.style_used = "interval".into();
        rec_tr.frame_count = 1;
        rec_tr.first_frame = Some(f2.clone());
        rec_tr.last_frame = Some(f2);
        crate::media::save_timelapse_sidecar_in(&lib2, &sc_path2, &rec_tr.build_sidecar("recording", None, None, None)).unwrap();
        // Opening Media while no recorder is active stale-closes it.
        let _ = crate::media::list_in(&lib2, None, &crate::media::MediaFilter::default()).unwrap();
        let persisted: crate::media::TimelapseSidecar = serde_json::from_slice(&lib2.store().read(&sc_path2).unwrap().unwrap()).unwrap();
        assert_eq!(persisted.status, "stopped");
        assert!(persisted.stale_closed);

        let mut live2 = live.clone();
        live2.job_id = Some("j8".into());
        live2.file = Some("mug.3mf".into());
        let mut tr2 = TimelapseTracker::default();
        assert_eq!(
            prepare_timelapse_after_restart_in(&lib2, &mut tr2, "mac-a", true, "kobra", &live2, t0 + 360, "2026-12-30T10:06:00Z"),
            ResumeOutcome::Resumed
        );
        assert_eq!(tr2.folder, folder2);
    }

    #[test]
    fn timelapse_print_finished_during_restart_closes_without_finish_burst() {
        let (_dir, lib) = open_temp_lib();
        let now_s = now_unix_secs();
        let start_iso = crate::media::unix_secs_to_rfc3339(now_s - 600);
        let end_iso = crate::media::unix_secs_to_rfc3339(now_s - 60);
        let now_iso = crate::media::unix_secs_to_rfc3339(now_s);
        let (folder, sc_path) = crate::media::timelapse_paths("kobra", &start_iso);
        let f1 = crate::media::save_timelapse_frame_in(&lib, &folder, 1, &test_jpeg(40)).unwrap();
        let f2 = crate::media::save_timelapse_frame_in(&lib, &folder, 2, &test_jpeg(60)).unwrap();
        let mut tr = TimelapseTracker::default();
        tr.companion = "kobra".into();
        tr.folder = folder.clone();
        tr.sidecar_path = sc_path.clone();
        tr.print_id = Some("kobra-fin-1".into());
        tr.file = Some("toy.3mf".into());
        tr.started_at = start_iso.clone();
        tr.interval_secs = 20;
        tr.pacing = "interval".into();
        tr.style_used = "interval".into();
        tr.light_mode = "whole_print".into();
        tr.light_original = Some(false);
        tr.frame_count = 1; // intentionally stale vs 2 on disk
        tr.first_frame = Some(f1);
        tr.last_frame = Some(f2);
        crate::media::save_timelapse_sidecar_in(&lib, &sc_path, &tr.build_sidecar("recording", None, None, None)).unwrap();
        // Save cancelled print record so real outcome is "cancelled".
        lib.save_record(
            RecordKind::Print,
            json!({
                "id": "kobra-fin-1",
                "companion": "kobra",
                "file": "toy.3mf",
                "status": "cancelled",
                "start": start_iso,
                "end": end_iso
            }),
            None,
            None,
            "test",
        )
        .unwrap();

        let mut tr2 = TimelapseTracker::default();
        let live = TimelapseLive {
            online: true,
            state: "idle".into(),
            light: Some(true),
            finish_secs: 25,
            ..Default::default()
        };
        let out = prepare_timelapse_after_restart_in(
            &lib, &mut tr2, "mac-a", true, "kobra", &live, now_s, &now_iso,
        );
        assert_eq!(
            out,
            ResumeOutcome::ClosedEnded { folder: Some(folder.clone()), restore_light: Some(false) }
        );
        assert!(!tr2.finish_burst_in_flight);
        assert!(!tr2.recording);
        let sc: crate::media::TimelapseSidecar = serde_json::from_slice(&lib.store().read(&sc_path).unwrap().unwrap()).unwrap();
        assert_eq!(sc.status, "cancelled");
        assert_eq!(sc.frame_count, 2);
        assert!(sc.ended_at.is_some());
        let items = crate::media::list_in(&lib, None, &crate::media::MediaFilter::default()).unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].status.as_deref(), Some("cancelled"));
    }

    #[test]
    fn timelapse_disk_scan_counts_real_frames_and_excludes_half_written_last() {
        let (_dir, lib) = open_temp_lib();
        let t0 = crate::media::parse_rfc3339_secs("2026-12-30T10:00:00Z").unwrap();
        let (folder, sc_path) = crate::media::timelapse_paths("kobra", "2026-12-30T10:00:00Z");
        let mut last_valid = String::new();
        for i in 1..=8usize {
            last_valid = crate::media::save_timelapse_frame_in(&lib, &folder, i, &test_jpeg((i * 20) as u8)).unwrap();
        }
        // Write a half-written 9th picture (truncated JPEG, no EOI).
        let corrupt_path = format!("{folder}/0009.jpg");
        lib.store().write(&corrupt_path, &[0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10], Expect::Any).unwrap();

        // Sidecar lags at frame_count = 5.
        let mut tr = TimelapseTracker::default();
        tr.companion = "kobra".into();
        tr.folder = folder.clone();
        tr.sidecar_path = sc_path.clone();
        tr.job = Some("j55".into());
        tr.file = Some("gear.3mf".into());
        tr.started_at = "2026-12-30T10:00:00Z".into();
        tr.interval_secs = 20;
        tr.pacing = "interval".into();
        tr.style_used = "interval".into();
        tr.frame_count = 5;
        tr.first_frame = Some(format!("{folder}/0001.jpg"));
        tr.last_frame = Some(format!("{folder}/0005.jpg"));
        crate::media::save_timelapse_sidecar_in(&lib, &sc_path, &tr.build_sidecar("recording", None, None, None)).unwrap();

        let live = TimelapseLive {
            online: true,
            state: "printing".into(),
            job_id: Some("j55".into()),
            file: Some("gear.3mf".into()),
            elapsed_s: Some(300.0),
            has_camera: true,
            interval_secs: 20,
            style: "interval".into(),
            wants_timelapse: true,
            enough_space: true,
            ..Default::default()
        };
        let mut tr2 = TimelapseTracker::default();
        assert_eq!(
            prepare_timelapse_after_restart_in(&lib, &mut tr2, "mac-a", true, "kobra", &live, t0 + 300, "2026-12-30T10:05:00Z"),
            ResumeOutcome::Resumed
        );
        assert_eq!(tr2.frame_count, 8, "must count 8 valid pictures on disk, not stale 5");
        assert_eq!(tr2.last_frame.as_deref(), Some(last_valid.as_str()));
        assert_eq!(tr2.next_frame_index(), 10, "must skip past 0009.jpg and never overwrite");
        assert_eq!(tr2.recent_grays.len(), 3);

        tr2.last_capture_secs = Some(t0);
        match tr2.step("kobra", &live, t0 + 300, "2026-12-30T10:05:00Z") {
            TimelapseAction::Capture { index, .. } => assert_eq!(index, 10),
            other => panic!("expected Capture index 10, got {other:?}"),
        }
    }

    #[test]
    fn timelapse_light_persists_original_and_override_across_restart() {
        let t0 = crate::media::parse_rfc3339_secs("2026-12-30T10:00:00Z").unwrap();

        // Case 1: whole_print started with light OFF (false). SpoolBook turned it ON (true).
        // After restart, live.light is true, yet print end MUST restore light to false.
        let (_dir1, lib1) = open_temp_lib();
        let mut tr = TimelapseTracker::default();
        let mut live = TimelapseLive {
            online: true,
            state: "printing".into(),
            job_id: Some("jl1".into()),
            file: Some("lamp.3mf".into()),
            elapsed_s: Some(10.0),
            light: Some(false),
            has_camera: true,
            interval_secs: 20,
            style: "interval".into(),
            light_mode: "whole_print".into(),
            wants_timelapse: true,
            enough_space: true,
            ..Default::default()
        };
        let (folder, sc_path) = match tr.step("kobra", &live, t0, "2026-12-30T10:00:00Z") {
            TimelapseAction::Capture { folder, sidecar_path, light_on_start: true, .. } => (folder, sidecar_path),
            other => panic!("expected Capture with light_on_start=true, got {other:?}"),
        };
        let f1 = crate::media::save_timelapse_frame_in(&lib1, &folder, 1, &test_jpeg(70)).unwrap();
        tr.record_capture_ok(f1, t0, None, None, None, None);
        crate::media::save_timelapse_sidecar_in(&lib1, &sc_path, &tr.build_sidecar("recording", None, None, None)).unwrap();

        // Restart: printer reports light is ON (because SpoolBook turned it on).
        live.light = Some(true);
        live.elapsed_s = Some(120.0);
        let mut tr_after = TimelapseTracker::default();
        assert_eq!(
            prepare_timelapse_after_restart_in(&lib1, &mut tr_after, "mac-a", true, "kobra", &live, t0 + 110, "2026-12-30T10:01:50Z"),
            ResumeOutcome::Resumed
        );
        assert_eq!(tr_after.light_original, Some(false), "must restore original false, not re-read true");
        assert!(!tr_after.light_overridden);
        live.state = "complete".into();
        match tr_after.step("kobra", &live, t0 + 200, "2026-12-30T10:03:20Z") {
            TimelapseAction::Finish { restore_light, .. } => assert_eq!(restore_light, Some(false)),
            other => panic!("expected Finish restoring light to false, got {other:?}"),
        }

        // Case 2: light was originally ON (true) -> restores true.
        let (_dir2, lib2) = open_temp_lib();
        let mut tr_on = TimelapseTracker::default();
        live.state = "printing".into();
        live.job_id = Some("jl2".into());
        live.light = Some(true);
        live.elapsed_s = Some(10.0);
        let (folder2, sc_path2) = match tr_on.step("kobra", &live, t0, "2026-12-30T10:00:00Z") {
            TimelapseAction::Capture { folder, sidecar_path, .. } => (folder, sidecar_path),
            other => panic!("expected Capture, got {other:?}"),
        };
        let f2 = crate::media::save_timelapse_frame_in(&lib2, &folder2, 1, &test_jpeg(70)).unwrap();
        tr_on.record_capture_ok(f2, t0, None, None, None, None);
        crate::media::save_timelapse_sidecar_in(&lib2, &sc_path2, &tr_on.build_sidecar("recording", None, None, None)).unwrap();
        let mut tr_on_after = TimelapseTracker::default();
        assert_eq!(
            prepare_timelapse_after_restart_in(&lib2, &mut tr_on_after, "mac-a", true, "kobra", &live, t0 + 60, "2026-12-30T10:01:00Z"),
            ResumeOutcome::Resumed
        );
        live.state = "complete".into();
        match tr_on_after.step("kobra", &live, t0 + 120, "2026-12-30T10:02:00Z") {
            TimelapseAction::Finish { restore_light, .. } => assert_eq!(restore_light, Some(true)),
            other => panic!("expected Finish restoring light to true, got {other:?}"),
        }

        // Case 3: user overrode light before restart -> stays overridden and leaves light alone.
        let (_dir3, lib3) = open_temp_lib();
        let mut tr_ov = TimelapseTracker::default();
        live.state = "printing".into();
        live.job_id = Some("jl3".into());
        live.light = Some(false);
        let (folder3, sc_path3) = match tr_ov.step("kobra", &live, t0, "2026-12-30T10:00:00Z") {
            TimelapseAction::Capture { folder, sidecar_path, .. } => (folder, sidecar_path),
            other => panic!("expected Capture, got {other:?}"),
        };
        let f3 = crate::media::save_timelapse_frame_in(&lib3, &folder3, 1, &test_jpeg(70)).unwrap();
        tr_ov.record_capture_ok(f3, t0, None, None, None, None);
        tr_ov.mark_manual_light_change("kobra", false);
        assert!(tr_ov.light_override_dirty);
        crate::media::save_timelapse_sidecar_in(&lib3, &sc_path3, &tr_ov.build_sidecar("recording", None, None, None)).unwrap();
        let mut tr_ov_after = TimelapseTracker::default();
        assert_eq!(
            prepare_timelapse_after_restart_in(&lib3, &mut tr_ov_after, "mac-a", true, "kobra", &live, t0 + 60, "2026-12-30T10:01:00Z"),
            ResumeOutcome::Resumed
        );
        assert!(tr_ov_after.light_overridden);
        live.state = "complete".into();
        match tr_ov_after.step("kobra", &live, t0 + 120, "2026-12-30T10:02:00Z") {
            TimelapseAction::Finish { restore_light, .. } => assert_eq!(restore_light, None),
            other => panic!("expected Finish with restore_light=None, got {other:?}"),
        }
    }

    #[test]
    fn timelapse_other_computer_fresh_snapshot_is_hands_off() {
        let (_dir, lib) = open_temp_lib();
        let t0 = crate::media::parse_rfc3339_secs("2026-12-30T10:00:00Z").unwrap();
        let (folder, sc_path) = crate::media::timelapse_paths("kobra", "2026-12-30T10:00:00Z");
        let f1 = crate::media::save_timelapse_frame_in(&lib, &folder, 1, &test_jpeg(50)).unwrap();
        let mut tr = TimelapseTracker::default();
        tr.recording = true;
        tr.companion = "kobra".into();
        tr.folder = folder.clone();
        tr.sidecar_path = sc_path.clone();
        tr.job = Some("j20".into());
        tr.file = Some("part.3mf".into());
        tr.started_at = "2026-12-30T10:00:00Z".into();
        tr.interval_secs = 20;
        tr.pacing = "interval".into();
        tr.style_used = "interval".into();
        tr.frame_count = 1;
        tr.first_frame = Some(f1.clone());
        tr.last_frame = Some(f1);
        crate::media::save_timelapse_sidecar_in(&lib, &sc_path, &tr.build_sidecar("recording", None, None, None)).unwrap();

        // Another computer wrote a fresh snapshot 60 seconds ago.
        let snap = tr.snapshot("kobra", "2026-12-30T10:04:00Z").with_runner_device(Some("mac-other".into()));
        lib.store().write(&live_timelapse_path("kobra"), &serde_json::to_vec(&snap).unwrap(), Expect::Any).unwrap();

        let live = TimelapseLive {
            online: true,
            state: "printing".into(),
            job_id: Some("j20".into()),
            file: Some("part.3mf".into()),
            elapsed_s: Some(300.0),
            has_camera: true,
            interval_secs: 20,
            style: "interval".into(),
            wants_timelapse: true,
            enough_space: true,
            ..Default::default()
        };
        let mut mine = TimelapseTracker::default();
        assert_eq!(
            prepare_timelapse_after_restart_in(&lib, &mut mine, "mac-mine", true, "kobra", &live, t0 + 300, "2026-12-30T10:05:00Z"),
            ResumeOutcome::HandsOff
        );
        assert!(!mine.recording);

        // Non-runner computer must also keep hands off even after snapshot is stale.
        assert_eq!(
            prepare_timelapse_after_restart_in(&lib, &mut mine, "mac-mine", false, "kobra", &live, t0 + 900, "2026-12-30T10:15:00Z"),
            ResumeOutcome::HandsOff
        );

        // Once the other computer's snapshot is >5 min stale, the runner computer may take over.
        let mut live_later = live.clone();
        live_later.elapsed_s = Some(900.0);
        assert_eq!(
            prepare_timelapse_after_restart_in(&lib, &mut mine, "mac-mine", true, "kobra", &live_later, t0 + 900, "2026-12-30T10:15:00Z"),
            ResumeOutcome::Resumed
        );
        assert_eq!(mine.folder, folder);
    }

    #[test]
    fn timelapse_two_restarts_in_one_print_keeps_one_folder_and_one_media_entry() {
        let (_dir, lib) = open_temp_lib();
        let t0 = crate::media::parse_rfc3339_secs("2026-12-30T10:00:00Z").unwrap();
        let mut live = TimelapseLive {
            online: true,
            state: "printing".into(),
            job_id: Some("j77".into()),
            file: Some("helmet.3mf".into()),
            print_id: Some("kobra-77".into()),
            layer: Some(1),
            elapsed_s: Some(10.0),
            has_camera: true,
            interval_secs: 20,
            style: "interval".into(),
            wants_timelapse: true,
            enough_space: true,
            ..Default::default()
        };

        // Run 1: frames 1 and 2.
        let mut tr1 = TimelapseTracker::default();
        let (folder, sc_path) = match tr1.step("kobra", &live, t0, "2026-12-30T10:00:00Z") {
            TimelapseAction::Capture { folder, sidecar_path, index: 1, .. } => (folder, sidecar_path),
            other => panic!("expected Capture 1, got {other:?}"),
        };
        let f1 = crate::media::save_timelapse_frame_in(&lib, &folder, 1, &test_jpeg(30)).unwrap();
        tr1.record_capture_ok(f1, t0, Some(1), None, None, None);
        live.layer = Some(2);
        assert!(matches!(tr1.step("kobra", &live, t0 + 20, "2026-12-30T10:00:20Z"), TimelapseAction::Capture { index: 2, .. }));
        let f2 = crate::media::save_timelapse_frame_in(&lib, &folder, 2, &test_jpeg(60)).unwrap();
        tr1.record_capture_ok(f2, t0 + 20, Some(2), None, None, None);
        crate::media::save_timelapse_sidecar_in(&lib, &sc_path, &tr1.build_sidecar("recording", None, None, None)).unwrap();

        // Restart 1 -> resumes, captures frame 3.
        let mut tr2 = TimelapseTracker::default();
        live.layer = Some(4);
        live.elapsed_s = Some(100.0);
        assert_eq!(
            prepare_timelapse_after_restart_in(&lib, &mut tr2, "mac-a", true, "kobra", &live, t0 + 90, "2026-12-30T10:01:30Z"),
            ResumeOutcome::Resumed
        );
        assert_eq!(tr2.gaps, 1);
        tr2.last_capture_secs = Some(t0 + 20);
        assert!(matches!(tr2.step("kobra", &live, t0 + 90, "2026-12-30T10:01:30Z"), TimelapseAction::Capture { index: 3, .. }));
        let f3 = crate::media::save_timelapse_frame_in(&lib, &folder, 3, &test_jpeg(90)).unwrap();
        tr2.record_capture_ok(f3, t0 + 90, Some(4), None, None, None);
        crate::media::save_timelapse_sidecar_in(&lib, &sc_path, &tr2.build_sidecar("recording", None, None, None)).unwrap();

        // Restart 2 -> resumes, captures frame 4, finishes print.
        let mut tr3 = TimelapseTracker::default();
        live.layer = Some(7);
        live.elapsed_s = Some(200.0);
        assert_eq!(
            prepare_timelapse_after_restart_in(&lib, &mut tr3, "mac-a", true, "kobra", &live, t0 + 190, "2026-12-30T10:03:10Z"),
            ResumeOutcome::Resumed
        );
        assert_eq!(tr3.gaps, 2);
        tr3.last_capture_secs = Some(t0 + 90);
        match tr3.step("kobra", &live, t0 + 190, "2026-12-30T10:03:10Z") {
            TimelapseAction::Capture { folder: f, index: 4, .. } => assert_eq!(f, folder),
            other => panic!("expected Capture 4, got {other:?}"),
        }
        let f4 = crate::media::save_timelapse_frame_in(&lib, &folder, 4, &test_jpeg(120)).unwrap();
        tr3.record_capture_ok(f4, t0 + 190, Some(7), None, None, None);
        live.state = "complete".into();
        match tr3.step("kobra", &live, t0 + 220, "2026-12-30T10:03:40Z") {
            TimelapseAction::Finish { sidecar_path, sidecar, .. } => {
                assert_eq!(sidecar_path, sc_path);
                assert_eq!(sidecar.frame_count, 4);
                assert_eq!(sidecar.gaps, 2);
                crate::media::save_timelapse_sidecar_in(&lib, &sidecar_path, &sidecar).unwrap();
            }
            other => panic!("expected Finish, got {other:?}"),
        }
        let items = crate::media::list_in(&lib, None, &crate::media::MediaFilter::default()).unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].path.as_deref(), Some(folder.as_str()));
        let for_p = crate::media::for_print_in(&lib, "kobra-77").unwrap();
        assert_eq!(for_p.len(), 1);
    }

    #[test]
    fn timelapse_never_resumes_trimmed_or_exported_timelapse() {
        let (_dir, lib) = open_temp_lib();
        let t0 = crate::media::parse_rfc3339_secs("2026-12-30T10:00:00Z").unwrap();
        let (folder, sc_path) = crate::media::timelapse_paths("kobra", "2026-12-30T10:00:00Z");
        let f1 = crate::media::save_timelapse_frame_in(&lib, &folder, 1, &test_jpeg(50)).unwrap();
        let mut tr = TimelapseTracker::default();
        tr.companion = "kobra".into();
        tr.folder = folder;
        tr.sidecar_path = sc_path.clone();
        tr.job = Some("j88".into());
        tr.file = Some("box.3mf".into());
        tr.started_at = "2026-12-30T10:00:00Z".into();
        tr.interval_secs = 20;
        tr.frame_count = 1;
        tr.first_frame = Some(f1.clone());
        tr.last_frame = Some(f1);
        let mut sc = tr.build_sidecar("recording", None, None, None);
        sc.trim = Some(crate::media::TimelapseTrim { start: 0, end: 1 });
        crate::media::save_timelapse_sidecar_in(&lib, &sc_path, &sc).unwrap();

        let live = TimelapseLive {
            online: true,
            state: "printing".into(),
            job_id: Some("j88".into()),
            file: Some("box.3mf".into()),
            elapsed_s: Some(120.0),
            has_camera: true,
            interval_secs: 20,
            style: "interval".into(),
            wants_timelapse: true,
            enough_space: true,
            ..Default::default()
        };
        let mut tr2 = TimelapseTracker::default();
        assert_eq!(
            prepare_timelapse_after_restart_in(&lib, &mut tr2, "mac-a", true, "kobra", &live, t0 + 120, "2026-12-30T10:02:00Z"),
            ResumeOutcome::None
        );
    }

    #[test]
    fn timelapse_resumes_after_long_warmup_and_long_pause_and_rejects_unclosed_reprint() {
        let (_dir, lib) = open_temp_lib();
        let t0 = crate::media::parse_rfc3339_secs("2026-12-30T10:00:00Z").unwrap();
        let (folder, sc_path) = crate::media::timelapse_paths("voron", "2026-12-30T10:00:00Z");
        let f1 = crate::media::save_timelapse_frame_in(&lib, &folder, 1, &test_jpeg(55)).unwrap();
        let mut tr = TimelapseTracker::default();
        tr.companion = "voron".into();
        tr.folder = folder.clone();
        tr.sidecar_path = sc_path.clone();
        tr.print_id = Some("voron-p1".into());
        tr.job = Some("-1".into());
        tr.file = Some("benchy.gcode".into());
        tr.started_at = "2026-12-30T10:00:00Z".into();
        tr.interval_secs = 20;
        tr.pacing = "interval".into();
        tr.style_used = "interval".into();
        tr.frame_count = 1;
        tr.first_frame = Some(f1.clone());
        tr.last_frame = Some(f1);
        crate::media::save_timelapse_sidecar_in(&lib, &sc_path, &tr.build_sidecar("recording", None, None, None)).unwrap();

        // 1. 12 minutes of Klipper warm-up (no print record yet): elapsed_s is 60s at t0 + 720 -> resumes.
        let mut live = TimelapseLive {
            online: true,
            state: "printing".into(),
            job_id: Some("-1".into()),
            file: Some("benchy.gcode".into()),
            elapsed_s: Some(60.0),
            has_camera: true,
            interval_secs: 20,
            style: "interval".into(),
            wants_timelapse: true,
            enough_space: true,
            ..Default::default()
        };
        let mut tr_warm = TimelapseTracker::default();
        assert_eq!(
            prepare_timelapse_after_restart_in(&lib, &mut tr_warm, "mac-a", true, "voron", &live, t0 + 720, "2026-12-30T10:12:00Z"),
            ResumeOutcome::Resumed
        );
        assert_eq!(tr_warm.folder, folder);

        // 2. With open newest print record + 40 minutes paused -> resumes.
        lib.save_record(
            RecordKind::Print,
            json!({
                "id": "voron-p1",
                "companion": "voron",
                "file": "benchy.gcode",
                "status": "printing",
                "start": "2026-12-30T10:00:00Z"
            }),
            None,
            None,
            "test",
        )
        .unwrap();
        live.state = "paused".into();
        live.elapsed_s = Some(300.0);
        let mut tr_pause = TimelapseTracker::default();
        assert_eq!(
            prepare_timelapse_after_restart_in(&lib, &mut tr_pause, "mac-a", true, "voron", &live, t0 + 2700, "2026-12-30T10:45:00Z"),
            ResumeOutcome::Resumed
        );
        assert_eq!(tr_pause.folder, folder);

        // 3. Same file printed a second time while first record was never closed (newer print record exists) -> None.
        lib.save_record(
            RecordKind::Print,
            json!({
                "id": "voron-p2",
                "companion": "voron",
                "file": "benchy.gcode",
                "status": "printing",
                "start": "2026-12-30T11:00:00Z"
            }),
            None,
            None,
            "test",
        )
        .unwrap();
        live.state = "printing".into();
        live.elapsed_s = Some(120.0);
        let mut tr_reprint = TimelapseTracker::default();
        assert_eq!(
            prepare_timelapse_after_restart_in(&lib, &mut tr_reprint, "mac-a", true, "voron", &live, t0 + 3720, "2026-12-30T11:02:00Z"),
            ResumeOutcome::None
        );
    }

    #[test]
    fn timelapse_restart_check_throttles_idle_and_hands_off_and_reads_only_tail_frames() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use std::sync::Arc;
        use spoolbook_core::store::{Entry, FolderStore, Store, Version};

        struct CountingStore {
            inner: FolderStore,
            reads: Arc<AtomicUsize>,
            lists: Arc<AtomicUsize>,
        }
        impl Store for CountingStore {
            fn list(&self, dir: &str) -> spoolbook_core::Result<Vec<Entry>> {
                self.lists.fetch_add(1, Ordering::SeqCst);
                self.inner.list(dir)
            }
            fn list_without(
                &self,
                dir: &str,
                skip: &dyn Fn(&str) -> bool,
            ) -> spoolbook_core::Result<Vec<Entry>> {
                self.lists.fetch_add(1, Ordering::SeqCst);
                self.inner.list_without(dir, skip)
            }
            fn read(&self, path: &str) -> spoolbook_core::Result<Option<Vec<u8>>> {
                self.reads.fetch_add(1, Ordering::SeqCst);
                self.inner.read(path)
            }
            fn stat(&self, path: &str) -> spoolbook_core::Result<Option<Entry>> {
                self.inner.stat(path)
            }
            fn write(&self, path: &str, data: &[u8], expect: Expect) -> spoolbook_core::Result<Version> {
                self.inner.write(path, data, expect)
            }
            fn remove(&self, path: &str, expect: Expect) -> spoolbook_core::Result<()> {
                self.inner.remove(path, expect)
            }
            fn describe(&self) -> String {
                self.inner.describe()
            }
        }

        let dir = tempfile::tempdir().unwrap();
        let lib_dir = dir.path().join("library");
        std::fs::create_dir_all(&lib_dir).unwrap();
        let reads = Arc::new(AtomicUsize::new(0));
        let lists = Arc::new(AtomicUsize::new(0));
        let store = CountingStore {
            inner: FolderStore::new(&lib_dir),
            reads: reads.clone(),
            lists: lists.clone(),
        };
        let lib = spoolbook_core::library::Library::open_or_create(Box::new(store), "Test").unwrap();
        let (folder, _sc_path) = crate::media::timelapse_paths("kobra", "2026-12-30T10:00:00Z");
        for i in 1..=10usize {
            crate::media::save_timelapse_frame_in(&lib, &folder, i, &test_jpeg((i * 20) as u8)).unwrap();
        }

        // scan_timelapse_frames_in must only read the last 3 JPEGs, not all 10.
        reads.store(0, Ordering::SeqCst);
        let scan = scan_timelapse_frames_in(&lib, &folder);
        assert_eq!(scan.valid_count, 10);
        assert_eq!(scan.highest_file_num, 10);
        assert_eq!(scan.recent_grays.len(), 3);
        assert_eq!(reads.load(Ordering::SeqCst), 3);

        // Idle printer checks once after start, not on subsequent idle looks, then once more when a print begins.
        let mut tracker = TimelapseTracker::default();
        let t0 = crate::media::parse_rfc3339_secs("2026-12-30T10:00:00Z").unwrap();
        let idle_live = TimelapseLive {
            online: true,
            state: "idle".into(),
            ..Default::default()
        };
        lists.store(0, Ordering::SeqCst);
        assert!(tracker.should_check_restart(true, false, t0));
        let out1 = prepare_timelapse_after_restart_in(&lib, &mut tracker, "mac-a", true, "kobra", &idle_live, t0, "2026-12-30T10:00:00Z");
        tracker.note_restart_check_outcome(false, &out1, t0);
        let lists_after_first = lists.load(Ordering::SeqCst);
        assert!(lists_after_first >= 1);
        assert!(!tracker.should_check_restart(true, false, t0 + 10));
        assert!(!tracker.should_check_restart(true, false, t0 + 300));
        assert_eq!(lists.load(Ordering::SeqCst), lists_after_first);

        // When a print begins, it checks once more.
        assert!(tracker.should_check_restart(true, true, t0 + 310));
        let active_live = TimelapseLive {
            online: true,
            state: "printing".into(),
            file: Some("part.3mf".into()),
            ..Default::default()
        };
        let out2 = prepare_timelapse_after_restart_in(&lib, &mut tracker, "mac-a", true, "kobra", &active_live, t0 + 310, "2026-12-30T10:05:10Z");
        tracker.note_restart_check_outcome(true, &out2, t0 + 310);
        assert!(!tracker.should_check_restart(true, true, t0 + 320));

        // After HandsOff, retries at most once per 60 seconds.
        let mut ho_tracker = TimelapseTracker::default();
        assert!(ho_tracker.should_check_restart(true, true, t0));
        let ho_out = prepare_timelapse_after_restart_in(&lib, &mut ho_tracker, "mac-b", false, "kobra", &active_live, t0, "2026-12-30T10:00:00Z");
        assert_eq!(ho_out, ResumeOutcome::HandsOff);
        ho_tracker.note_restart_check_outcome(true, &ho_out, t0);
        assert!(!ho_tracker.should_check_restart(true, true, t0 + 30));
        assert!(!ho_tracker.should_check_restart(true, true, t0 + 59));
        assert!(ho_tracker.should_check_restart(true, true, t0 + 60));
    }

    #[test]
    fn timelapse_ended_light_restore_skips_old_frames_and_light_off() {
        let (_dir, lib) = open_temp_lib();
        let now_s = now_unix_secs();
        let start_iso = crate::media::unix_secs_to_rfc3339(now_s - 600);
        let (folder, sc_path) = crate::media::timelapse_paths("kobra", &start_iso);
        let f1 = crate::media::save_timelapse_frame_in(&lib, &folder, 1, &test_jpeg(50)).unwrap();
        let mut tr = TimelapseTracker::default();
        tr.companion = "kobra".into();
        tr.folder = folder.clone();
        tr.sidecar_path = sc_path.clone();
        tr.file = Some("old.3mf".into());
        tr.started_at = start_iso;
        tr.interval_secs = 20;
        tr.light_mode = "whole_print".into();
        tr.light_original = Some(false);
        tr.frame_count = 1;
        tr.first_frame = Some(f1.clone());
        tr.last_frame = Some(f1);
        crate::media::save_timelapse_sidecar_in(&lib, &sc_path, &tr.build_sidecar("recording", None, None, None)).unwrap();

        // Old frames (now_secs is 40 min after frame mtime) -> restore_light must be None.
        let old_now = now_s + 2400;
        let old_iso = crate::media::unix_secs_to_rfc3339(old_now);
        let live_on = TimelapseLive {
            online: true,
            state: "complete".into(),
            light: Some(true),
            ..Default::default()
        };
        let mut out_tr = TimelapseTracker::default();
        assert_eq!(
            prepare_timelapse_after_restart_in(&lib, &mut out_tr, "mac-a", true, "kobra", &live_on, old_now, &old_iso),
            ResumeOutcome::ClosedEnded { folder: Some(folder.clone()), restore_light: None }
        );

        // Recent frames, but live.light is None (unknown) -> restore_light must be None.
        crate::media::save_timelapse_sidecar_in(&lib, &sc_path, &tr.build_sidecar("recording", None, None, None)).unwrap();
        let live_unknown = TimelapseLive {
            online: true,
            state: "complete".into(),
            light: None,
            ..Default::default()
        };
        let now_iso = crate::media::unix_secs_to_rfc3339(now_s);
        let mut out_tr2 = TimelapseTracker::default();
        assert_eq!(
            prepare_timelapse_after_restart_in(&lib, &mut out_tr2, "mac-a", true, "kobra", &live_unknown, now_s, &now_iso),
            ResumeOutcome::ClosedEnded { folder: Some(folder), restore_light: None }
        );
    }

    #[test]
    fn timelapse_ended_idle_without_print_record_closes_as_stopped() {
        let (_dir, lib) = open_temp_lib();
        let t0 = crate::media::parse_rfc3339_secs("2026-12-30T10:00:00Z").unwrap();
        let (folder, sc_path) = crate::media::timelapse_paths("kobra", "2026-12-30T10:00:00Z");
        let f1 = crate::media::save_timelapse_frame_in(&lib, &folder, 1, &test_jpeg(50)).unwrap();
        let mut tr = TimelapseTracker::default();
        tr.companion = "kobra".into();
        tr.folder = folder.clone();
        tr.sidecar_path = sc_path.clone();
        tr.file = Some("unknown.3mf".into());
        tr.started_at = "2026-12-30T10:00:00Z".into();
        tr.interval_secs = 20;
        tr.frame_count = 1;
        tr.first_frame = Some(f1.clone());
        tr.last_frame = Some(f1);
        crate::media::save_timelapse_sidecar_in(&lib, &sc_path, &tr.build_sidecar("recording", None, None, None)).unwrap();

        let live = TimelapseLive {
            online: true,
            state: "idle".into(),
            ..Default::default()
        };
        let mut tr2 = TimelapseTracker::default();
        assert_eq!(
            prepare_timelapse_after_restart_in(&lib, &mut tr2, "mac-a", true, "kobra", &live, t0 + 600, "2026-12-30T10:10:00Z"),
            ResumeOutcome::ClosedEnded { folder: Some(folder), restore_light: None }
        );
        let sc: crate::media::TimelapseSidecar = serde_json::from_slice(&lib.store().read(&sc_path).unwrap().unwrap()).unwrap();
        assert_eq!(sc.status, "stopped");
    }

    #[test]
    fn timelapse_snapshot_without_runner_device_does_not_block() {
        let (_dir, lib) = open_temp_lib();
        let t0 = crate::media::parse_rfc3339_secs("2026-12-30T10:00:00Z").unwrap();
        let (folder, sc_path) = crate::media::timelapse_paths("kobra", "2026-12-30T10:00:00Z");
        let f1 = crate::media::save_timelapse_frame_in(&lib, &folder, 1, &test_jpeg(50)).unwrap();
        let mut tr = TimelapseTracker::default();
        tr.companion = "kobra".into();
        tr.folder = folder.clone();
        tr.sidecar_path = sc_path.clone();
        tr.job = Some("j99".into());
        tr.file = Some("part.3mf".into());
        tr.started_at = "2026-12-30T10:00:00Z".into();
        tr.interval_secs = 20;
        tr.frame_count = 1;
        tr.first_frame = Some(f1.clone());
        tr.last_frame = Some(f1);
        crate::media::save_timelapse_sidecar_in(&lib, &sc_path, &tr.build_sidecar("recording", None, None, None)).unwrap();

        // Fresh active snapshot with runner_device omitted (older SpoolBook format) -> must NOT block.
        let snap = json!({
            "printer": "kobra",
            "state": "recording",
            "frame_count": 1,
            "started_at": "2026-12-30T10:00:00Z",
            "updated_at": "2026-12-30T10:04:50Z",
            "folder": folder,
            "finishing": false,
        });
        lib.store()
            .write("watching/timelapse/kobra.json", &serde_json::to_vec(&snap).unwrap(), Expect::Any)
            .unwrap();

        assert!(!is_timelapse_owned_by_other_in(&lib, "kobra", Some(&folder), "mac-a", t0 + 300));
        let live = TimelapseLive {
            online: true,
            state: "printing".into(),
            job_id: Some("j99".into()),
            file: Some("part.3mf".into()),
            elapsed_s: Some(300.0),
            has_camera: true,
            interval_secs: 20,
            style: "interval".into(),
            wants_timelapse: true,
            enough_space: true,
            ..Default::default()
        };
        let mut tr2 = TimelapseTracker::default();
        assert_eq!(
            prepare_timelapse_after_restart_in(&lib, &mut tr2, "mac-a", true, "kobra", &live, t0 + 300, "2026-12-30T10:05:00Z"),
            ResumeOutcome::Resumed
        );
    }
}
