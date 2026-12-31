//! Scrying: live printer status (spec §6). The app (and so the Hub, for
//! phones) reads each printer that has a `scrying` route; phones and other
//! computers never talk to printers themselves. Read-only.
//!
//! Printers are only asked while someone is looking: each call reads every
//! watched printer at once, and answers younger than a moment are shared, so
//! a phone and the desktop watching together don't double the traffic.

use spoolbook_secrets::Secret;
use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use spoolbook_core::library::{now_rfc3339, RecordKind};
use spoolbook_scrying::{anycubic, bambu, camera, moonraker, Job, Live, Route};

use crate::host::Host;
use crate::{AppState, CmdResult};

/// Answers this fresh are shared between viewers.
const FRESH: Duration = Duration::from_millis(1500);

#[derive(Default)]
struct MoonrakerShared {
    live: Option<Live>,
    touched: Option<Instant>,
    stop: bool,
}

/// Polls a Moonraker printer in the background while someone is looking, so
/// `live_now` returns immediately without blocking on connects.
struct MoonrakerWatch {
    host: String,
    shared: Arc<Mutex<MoonrakerShared>>,
}

const MOONRAKER_IDLE: Duration = Duration::from_secs(90);

impl MoonrakerWatch {
    fn start(host: &str) -> Self {
        let shared = Arc::new(Mutex::new(MoonrakerShared { touched: Some(Instant::now()), ..Default::default() }));
        let (h, sh) = (host.to_string(), shared.clone());
        std::thread::spawn(move || run_moonraker(h, sh));
        Self { host: host.to_string(), shared }
    }

    fn host(&self) -> &str {
        &self.host
    }

    fn alive(&self) -> bool {
        !self.shared.lock().unwrap().stop
    }

    fn live(&self) -> Live {
        let mut s = self.shared.lock().unwrap();
        s.touched = Some(Instant::now());
        s.live.clone().unwrap_or_else(|| Live::offline("Waiting for the printer's first report…"))
    }
}

impl Drop for MoonrakerWatch {
    fn drop(&mut self) {
        self.shared.lock().unwrap().stop = true;
    }
}

fn sleep_or_stop(sh: &Arc<Mutex<MoonrakerShared>>, total: Duration) -> bool {
    let until = Instant::now() + total;
    while Instant::now() < until {
        if sh.lock().unwrap().stop {
            return true;
        }
        let step = Duration::from_millis(200).min(until.saturating_duration_since(Instant::now()));
        if !step.is_zero() {
            std::thread::sleep(step);
        }
    }
    sh.lock().unwrap().stop
}

fn run_moonraker(host: String, sh: Arc<Mutex<MoonrakerShared>>) {
    let client = moonraker::Client::new(&host);
    let mut objects = None;
    let mut meta = None;
    let mut backoff = Duration::from_secs(2);
    loop {
        {
            let mut g = sh.lock().unwrap();
            if g.stop || g.touched.is_some_and(|t| t.elapsed() > MOONRAKER_IDLE) {
                g.stop = true;
                return;
            }
        }
        let live = client.live(&mut objects, &mut meta);
        let online = live.online;
        {
            let mut g = sh.lock().unwrap();
            g.live = Some(live);
            if g.stop {
                return;
            }
        }
        let wait = if online {
            backoff = Duration::from_secs(2);
            Duration::from_secs(2)
        } else {
            let w = backoff;
            backoff = (backoff * 2).min(Duration::from_secs(30));
            w
        };
        if sleep_or_stop(&sh, wait) {
            return;
        }
    }
}

#[derive(Default)]
struct Conn {
    host: String,
    /// Bambu: the open MQTT watch (Arc so callers drop Conn's lock before blocking I/O).
    watch: Option<Arc<bambu::Watch>>,
    /// Anycubic LAN Mode: the open MQTT watch (status for `anycubic` routes, commands for any Anycubic printer).
    lan: Option<Arc<anycubic::Watch>>,
    /// Moonraker: the background poller.
    moonraker: Option<Arc<MoonrakerWatch>>,
    /// Whether the printer answers as an Anycubic in LAN Mode, and when that was last checked.
    lan_seen: Option<(Instant, bool)>,
    /// Anycubic LAN Mode routes: whether Rinkhals' Moonraker lists a camera, and when checked.
    lan_camera: Option<(Instant, bool)>,
    /// Cached Moonraker/Anycubic camera relay source for the current host.
    camera_src: Option<Arc<dyn camera::Source>>,
    /// Relay key last used for this printer's camera, for [`camera_health_now`].
    camera_key: Option<String>,
    last: Option<(Instant, Live, Option<LiveNeeds>, String)>,
    thumb: Option<(String, Option<String>)>,
    /// The file SpoolBook last sent, by the name it was given, and the slicer's time for it (seconds).
    sent: Option<(String, f64)>,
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
    /// It has no chamber sensor, whatever the printer sends (an A1 reports a fixed 5°).
    no_chamber: bool,
}

/// Bambu models with no chamber temperature sensor, and any printer marked open-frame.
fn no_chamber_sensor(kind: &str, record: &Value) -> bool {
    let s = |k: &str| record.get(k).and_then(Value::as_str).unwrap_or("");
    if s("enclosure") == "open" {
        return true;
    }
    let model = s("model").to_ascii_lowercase();
    let model = model.trim_start_matches("bambu lab").trim();
    kind == "bambu" && matches!(model, "a1" | "a1 mini" | "p1p" | "p1s")
}

fn is_inactive_companion(record: &Value) -> bool {
    matches!(record.get("status").and_then(Value::as_str), Some("on_order" | "retired"))
}

fn watched(state: &AppState) -> CmdResult<Vec<Watched>> {
    let lib = state.library.read().unwrap();
    let Some(lib) = lib.as_ref() else { return Ok(Vec::new()) };
    let (records, _) = lib.list_records(RecordKind::Companion).map_err(crate::err)?;
    Ok(records
        .into_iter()
        .filter_map(|r| {
            if is_inactive_companion(&r.record) {
                return None;
            }
            let route: Route = serde_json::from_value(r.record.get("scrying")?.clone()).ok()?;
            if !matches!(route.kind.as_str(), "moonraker" | "bambu" | "anycubic") {
                return None;
            }
            let host = route.host.clone().filter(|h| !h.trim().is_empty()).or_else(|| r.record.pointer("/network/ip").and_then(Value::as_str).map(String::from));
            let serial = route.serial.clone().filter(|s| !s.trim().is_empty()).or_else(|| r.record.pointer("/network/serial").and_then(Value::as_str).map(String::from));
            Some(Watched {
                id: r.record.get("id")?.as_str()?.to_string(),
                nickname: r.record.get("nickname").and_then(Value::as_str).unwrap_or("").to_string(),
                no_chamber: no_chamber_sensor(&route.kind, &r.record),
                route,
                host,
                serial,
            })
        })
        .collect())
}

/// Structured reason a watched printer cannot connect yet (never parsed from error text).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LiveNeeds {
    NeedsAccessCode,
    NeedsAddress,
    NeedsSerial,
}

#[derive(Debug, Clone, Serialize)]
pub struct LiveEntry {
    /// The printer record's id.
    pub id: String,
    pub nickname: String,
    pub kind: String,
    pub host: Option<String>,
    pub live: Live,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub needs: Option<LiveNeeds>,
    /// When the printer was read (UTC).
    pub at: String,
    /// How the last print ended, by the library's rule (`finished.rs`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ended: Option<crate::finished::Ended>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub plate_watch: Option<crate::watching::PlateWatch>,
}

fn read_one(w: &Watched) -> LiveEntry {
    let Some(host) = w.host.clone() else {
        return LiveEntry {
            id: w.id.clone(),
            nickname: w.nickname.clone(),
            kind: w.route.kind.clone(),
            host: None,
            live: Live::offline("No address yet. Add it in the printer's Live status settings, or link it in Find on my network."),
            needs: Some(LiveNeeds::NeedsAddress),
            at: now_rfc3339(),
            ended: None,
            plate_watch: None,
        };
    };
    let c = conn(&w.id);
    let mut c = c.lock().unwrap();
    if c.host != host {
        *c = Conn { host: host.clone(), ..Default::default() };
    }
    if let Some((t, live, needs, at)) = &c.last {
        if t.elapsed() < FRESH {
            return LiveEntry {
                id: w.id.clone(),
                nickname: w.nickname.clone(),
                kind: w.route.kind.clone(),
                host: Some(host),
                live: live.clone(),
                needs: *needs,
                at: at.clone(),
                ended: None,
                plate_watch: None,
            };
        }
    }
    let (mut live, needs) = if w.route.kind == "bambu" {
        match bambu_target_with_needs(w, &host) {
            Err((n, msg)) => (Live::offline(msg), Some(n)),
            Ok(t) => (bambu_watch(&mut c, t).live(Duration::ZERO), None),
        }
    } else if w.route.kind == "anycubic" {
        let mut live = lan_watch(&mut c, &host).live(Duration::ZERO);
        add_estimate(&mut live, c.sent.as_ref());
        // LAN Mode's own camera is a video stream SpoolBook can't show yet; with
        // Rinkhals on the printer, its Moonraker serves the camera instead.
        if live.online && !live.camera {
            live.camera = lan_camera_on(&mut c, &w.id, &host);
        }
        (live, None)
    } else {
        let mut live = moonraker_watch(&mut c, &host).live();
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
        (live, None)
    };
    if w.no_chamber {
        live.temps.retain(|t| t.name != "chamber");
    }
    let at = now_rfc3339();
    remember(&w.id, &live);
    c.last = Some((Instant::now(), live.clone(), needs, at.clone()));
    LiveEntry { id: w.id.clone(), nickname: w.nickname.clone(), kind: w.route.kind.clone(), host: Some(host), live, needs, at, ended: None, plate_watch: None }
}

/// Until the printer has its own figure for a print just sent, the slicer's stands in for the time left.
fn add_estimate(live: &mut Live, sent: Option<&(String, f64)>) {
    if live.state == "printing" && live.remaining_s.is_none() && live.progress.unwrap_or(0.0) <= 0.0 {
        live.remaining_s = sent.filter(|(name, _)| live.file.as_deref() == Some(name.as_str())).map(|(_, s)| *s);
    }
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

/// One printer's live entry read now, or None when it isn't watched.
pub(crate) fn live_entry_one(state: &AppState, id: &str) -> Option<LiveEntry> {
    let w = watched(state).ok()?.into_iter().find(|w| w.id == id)?;
    Some(read_one(&w))
}

/// One printer read now, or None when it isn't watched.
pub(crate) fn live_one(state: &AppState, id: &str) -> Option<Live> {
    live_entry_one(state, id).map(|e| e.live)
}

/// Read-only snapshot of what scrying last saw for each printer in this session,
/// without triggering any new network connects: `(host, online, problem)`.
#[cfg(desktop)]
pub(crate) fn cached_observations() -> Vec<(Option<String>, bool, Option<String>)> {
    let map = conns().lock().unwrap();
    map.values()
        .filter_map(|c| {
            let c = c.lock().ok()?;
            let (_, live, _, _) = c.last.as_ref()?;
            let host = (!c.host.trim().is_empty()).then(|| c.host.clone());
            Some((host, live.online, live.problem.clone()))
        })
        .collect()
}

pub fn live_now(state: &AppState) -> CmdResult<Vec<LiveEntry>> {
    let list = watched(state)?;
    let mut out: Vec<LiveEntry> = std::thread::scope(|s| {
        let handles: Vec<_> = list.iter().map(|w| s.spawn(move || read_one(w))).collect();
        handles.into_iter().map(|h| h.join().unwrap()).collect()
    });
    crate::finished::note(state, &mut out);
    Ok(out)
}

/// The Bambu watch for a printer, started (or restarted) as needed.
fn bambu_watch(c: &mut Conn, t: bambu::Target) -> Arc<bambu::Watch> {
    if c.watch.as_ref().is_none_or(|x| x.target() != &t || !x.alive()) {
        c.watch = Some(Arc::new(bambu::Watch::start(t)));
    }
    c.watch.as_ref().unwrap().clone()
}

/// The LAN Mode watch for a printer, started (or restarted) as needed.
fn lan_watch(c: &mut Conn, host: &str) -> Arc<anycubic::Watch> {
    if c.lan.as_ref().is_none_or(|x| x.host() != host || !x.alive()) {
        c.lan = Some(Arc::new(anycubic::Watch::start(host)));
    }
    c.lan.as_ref().unwrap().clone()
}

/// The Moonraker background poller for a printer, started (or restarted) as needed.
fn moonraker_watch(c: &mut Conn, host: &str) -> Arc<MoonrakerWatch> {
    if c.moonraker.as_ref().is_none_or(|x| x.host() != host || !x.alive()) {
        c.moonraker = Some(Arc::new(MoonrakerWatch::start(host)));
    }
    c.moonraker.as_ref().unwrap().clone()
}

/// Whether Rinkhals' Moonraker lists a camera for an Anycubic LAN Mode printer.
/// Checked in the background so `read_one` never blocks on a connect.
fn lan_camera_on(c: &mut Conn, id: &str, host: &str) -> bool {
    const AGAIN: Duration = Duration::from_secs(300);
    let known = c.lan_camera.map(|(_, on)| on).unwrap_or(false);
    if c.lan_camera.is_none_or(|(t, _)| t.elapsed() > AGAIN) {
        c.lan_camera = Some((Instant::now(), known));
        let (host, id) = (host.to_string(), id.to_string());
        std::thread::spawn(move || {
            let on = moonraker::Client::new(&host).has_camera().unwrap_or(false);
            let c = conn(&id);
            let mut c = c.lock().unwrap();
            if c.host == host {
                c.lan_camera = Some((Instant::now(), on));
            }
        });
    }
    known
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

/// Resolves the shared camera relay source for a printer (caching Moonraker sources per host).
fn camera_source_for(state: &AppState, id: &str) -> CmdResult<(String, Arc<dyn camera::Source>)> {
    let (w, host) = find(state, id)?;
    let c = conn(id);
    if w.route.kind == "bambu" {
        let src: Arc<dyn camera::Source> = Arc::new(bambu::CameraSource(bambu_target(&w, &host)?));
        let key = src.key();
        let mut c = c.lock().unwrap();
        if c.host != host {
            *c = Conn { host, ..Default::default() };
        }
        c.camera_key = Some(key);
        return Ok((w.route.kind, src));
    }
    {
        let mut c = c.lock().unwrap();
        if c.host != host {
            *c = Conn { host: host.clone(), ..Default::default() };
        }
        if let Some(src) = &c.camera_src {
            return Ok((w.route.kind, src.clone()));
        }
    }
    let src = moonraker::Client::new(&host).camera_source();
    let key = src.key();
    {
        let mut c = c.lock().unwrap();
        if c.host == host {
            c.camera_src = Some(src.clone());
            c.camera_key = Some(key);
        }
    }
    Ok((w.route.kind, src))
}

/// A camera picture right now (data URL), served through the shared relay.
pub fn camera_now(state: &AppState, id: &str) -> CmdResult<String> {
    let (kind, src) = camera_source_for(state, id)?;
    let res = camera::snapshot_data_url(src);
    if kind == "anycubic" {
        res.map_err(|_| NO_LAN_CAMERA.to_string())
    } else {
        res
    }
}

/// A printer's live camera stream, served through the shared relay.
pub fn camera_stream_open(state: &AppState, id: &str) -> CmdResult<(String, Box<dyn std::io::Read + Send>)> {
    let (kind, src) = camera_source_for(state, id)?;
    let res = camera::open_stream(src);
    if kind == "anycubic" {
        res.map_err(|_| NO_LAN_CAMERA.to_string())
    } else {
        res
    }
}

/// Health of a printer's camera relay, or `None` if its camera hasn't been used yet.
pub fn camera_health_now(state: &AppState, id: &str) -> Option<camera::Health> {
    let key = conn(id).lock().unwrap().camera_key.clone().or_else(|| {
        let (w, host) = find(state, id).ok()?;
        if w.route.kind == "bambu" {
            let src = bambu::CameraSource(bambu_target(&w, &host).ok()?);
            Some(camera::Source::key(&src))
        } else {
            None
        }
    })?;
    camera::health(&key)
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

fn code_entry(printer_id: &str) -> Secret {
    Secret::new(crate::KEYCHAIN_SERVICE, &format!("bambu-{printer_id}"))
}

fn bambu_code(printer_id: &str) -> Option<String> {
    code_entry(printer_id).get().ok().filter(|c| !c.trim().is_empty())
}

fn bambu_target_with_needs(w: &Watched, host: &str) -> Result<bambu::Target, (LiveNeeds, &'static str)> {
    let serial = w.serial.clone().ok_or((
        LiveNeeds::NeedsSerial,
        "No serial number yet. Add it in the printer's Live status settings.",
    ))?;
    let code = bambu_code(&w.id).ok_or((
        LiveNeeds::NeedsAccessCode,
        "No access code yet. Add it in the printer's Live status settings.",
    ))?;
    Ok(bambu::Target { host: host.to_string(), serial, code, pin: w.route.pin.clone() })
}

fn bambu_target(w: &Watched, host: &str) -> CmdResult<bambu::Target> {
    bambu_target_with_needs(w, host).map_err(|(_, msg)| msg.to_string())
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
    let (live, pin) = bambu::test(&bambu_try(id, host, serial, code)?)?;
    Ok(BambuTest { live, pin })
}

/// How to reach a Bambu printer whose settings may not be saved yet.
pub(crate) fn bambu_try(id: Option<&str>, host: &str, serial: &str, code: Option<&str>) -> CmdResult<bambu::Target> {
    if host.trim().is_empty() || serial.trim().is_empty() {
        return Err("Type the printer's address and serial number first.".into());
    }
    let code = code.map(str::to_string).filter(|c| !c.trim().is_empty()).or_else(|| id.and_then(bambu_code)).ok_or("Type the access code from the printer's screen.")?;
    Ok(bambu::Target { host: host.trim().into(), serial: serial.trim().into(), code, pin: None })
}

#[tauri::command]
pub async fn printer_bambu_test(id: Option<String>, host: String, serial: String, code: Option<String>) -> CmdResult<BambuTest> {
    tauri::async_runtime::spawn_blocking(move || bambu_test_now(id.as_deref(), &host, &serial, code.as_deref())).await.map_err(|e| e.to_string())?
}

/// Saves (or with an empty code, forgets) a Bambu printer's access code in the keychain.
/// Desktop only: phones never send or see it.
#[tauri::command]
pub fn printer_bambu_code(id: String, code: String) -> CmdResult<bool> {
    let e = code_entry(&id);
    if code.trim().is_empty() {
        let _ = e.delete();
        if let Some(c) = conns().lock().unwrap().get(&id) {
            let mut c = c.lock().unwrap();
            c.watch = None;
            c.camera_src = None;
            c.camera_key = None;
            c.last = None;
        }
        return Ok(false);
    }
    e.set(code.trim()).map_err(|e| format!("Couldn't save the access code in the keychain: {e}"))?;
    if let Some(c) = conns().lock().unwrap().get(&id) {
        let mut c = c.lock().unwrap();
        c.watch = None;
        c.camera_src = None;
        c.camera_key = None;
        c.last = None;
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
    tauri::async_runtime::spawn_blocking(move || live_now(&app.state::<Arc<AppState>>())).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn printer_camera(app: tauri::AppHandle, id: String) -> CmdResult<String> {
    use tauri::Manager;
    tauri::async_runtime::spawn_blocking(move || camera_now(&app.state::<Arc<AppState>>(), &id)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn printer_camera_health(app: tauri::AppHandle, id: String) -> Option<camera::Health> {
    use tauri::Manager;
    camera_health_now(&app.state::<Arc<AppState>>(), &id)
}

#[tauri::command]
pub async fn printer_thumbnail(app: tauri::AppHandle, id: String) -> CmdResult<Option<String>> {
    use tauri::Manager;
    tauri::async_runtime::spawn_blocking(move || thumbnail_now(&app.state::<Arc<AppState>>(), &id)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn printer_history(app: tauri::AppHandle, id: String, limit: Option<u32>) -> CmdResult<Vec<Job>> {
    use tauri::Manager;
    tauri::async_runtime::spawn_blocking(move || history_now(&app.state::<Arc<AppState>>(), &id, limit.unwrap_or(10))).await.map_err(|e| e.to_string())?
}

/// Whether SpoolBook can switch this printer's chamber/case light.
pub(crate) fn has_switchable_light(state: &AppState, id: &str) -> bool {
    // Take the printer's entry out of the shared map first, so the map isn't
    // held while waiting on this printer; and don't wait at all if it's busy.
    let c = conns().lock().unwrap().get(id).cloned();
    if let Some(c) = c {
        if let Ok(g) = c.try_lock() {
            if let Some((_, live, _, _)) = &g.last {
                if live.light.is_some() {
                    return true;
                }
            }
        }
    }
    if let Ok((w, _)) = find(state, id) {
        return matches!(w.route.kind.as_str(), "bambu" | "anycubic");
    }
    false
}

fn invalidate_last(id: &str) {
    let c = conns().lock().unwrap().get(id).cloned();
    if let Some(c) = c {
        c.lock().unwrap().last = None;
    }
}

fn light_set_inner(state: &AppState, id: &str, on: bool, manual: bool) -> CmdResult<bool> {
    let started = Instant::now();
    if manual {
        crate::watching::note_manual_light_change(id, on);
    }
    let res: CmdResult<bool> = (|| {
        let (w, host) = find(state, id)?;
        if w.route.kind == "bambu" {
            let t = bambu_target(&w, &host)?;
            let watch = {
                let c = conn(id);
                let mut c = c.lock().unwrap();
                bambu_watch(&mut c, t)
            };
            let out = bambu::set_light(&watch, on)?;
            invalidate_last(id);
            return Ok(out);
        }
        if w.route.kind == "anycubic" {
            let watch = {
                let c = conn(id);
                let mut c = c.lock().unwrap();
                lan_watch(&mut c, &host)
            };
            let out = anycubic::set_light(&watch, on)?;
            invalidate_last(id);
            return Ok(out);
        }
        let out = moonraker::Client::new(&host).set_light(on)?;
        invalidate_last(id);
        Ok(out)
    })();
    let elapsed_ms = started.elapsed().as_millis();
    let mode = if manual { "manual" } else { "auto" };
    match &res {
        Ok(v) => eprintln!("[light] printer={id} target={} mode={mode} result=ok actual={} elapsed_ms={elapsed_ms}", if on { "on" } else { "off" }, if *v { "on" } else { "off" }),
        Err(e) => eprintln!("[light] printer={id} target={} mode={mode} result=err({e}) elapsed_ms={elapsed_ms}", if on { "on" } else { "off" }),
    }
    res
}

/// Switches a printer's light (manual user action; yields timelapse light automation for this print).
pub fn light_now(state: &AppState, id: &str, on: bool) -> CmdResult<bool> {
    light_set_inner(state, id, on, true)
}

/// Switches a printer's light from timelapse automation (does not mark manual override).
pub(crate) fn light_auto(state: &AppState, id: &str, on: bool) -> CmdResult<bool> {
    light_set_inner(state, id, on, false)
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
            let w = lan_watch(&mut c.lock().unwrap(), &host);
            anycubic::job(&w, action)?;
            c.lock().unwrap().last = None;
        }
        Control::Moonraker(host) => {
            moonraker::Client::new(&host).job(action)?;
            invalidate_last(id);
        }
        Control::Bambu(c, t) => {
            let w = bambu_watch(&mut c.lock().unwrap(), t);
            bambu::job(&w, action)?;
            c.lock().unwrap().last = None;
        }
    }
    Ok(true)
}

/// Sets a fan's speed. The print's own G-code can change it again.
pub fn fan_now(state: &AppState, id: &str, fan: &str, pct: u32) -> CmdResult<bool> {
    match control(state, id)? {
        Control::Lan(c, host) => {
            let w = lan_watch(&mut c.lock().unwrap(), &host);
            anycubic::set_fan(&w, fan, pct)?;
            c.lock().unwrap().last = None;
        }
        Control::Moonraker(host) => {
            moonraker::Client::new(&host).set_fan(fan, pct)?;
            invalidate_last(id);
        }
        Control::Bambu(..) => return Err("Setting fans on Bambu printers from SpoolBook isn't built yet.".into()),
    }
    Ok(true)
}

/// Starts or stops a filament unit's dryer (Anycubic ACE).
pub fn dry_now(state: &AppState, a: &DryBoxArgs) -> CmdResult<bool> {
    let Control::Lan(c, host) = control(state, &a.id)? else {
        return Err("Drying from SpoolBook needs the printer's LAN Mode.".into());
    };
    let w = lan_watch(&mut c.lock().unwrap(), &host);
    anycubic::dry(&w, a.unit, a.on, a.temp.unwrap_or(45).clamp(35, 70), a.minutes.unwrap_or(240).clamp(30, 24 * 60))?;
    c.lock().unwrap().last = None;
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
    tauri::async_runtime::spawn_blocking(move || fan_now(&app.state::<Arc<AppState>>(), &args.id, &args.fan, args.pct)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn printer_dry(app: tauri::AppHandle, args: DryBoxArgs) -> CmdResult<bool> {
    use tauri::Manager;
    tauri::async_runtime::spawn_blocking(move || dry_now(&app.state::<Arc<AppState>>(), &args)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn printer_job(app: tauri::AppHandle, id: String, action: String) -> CmdResult<bool> {
    use tauri::Manager;
    tauri::async_runtime::spawn_blocking(move || job_now(&app.state::<Arc<AppState>>(), &id, &action)).await.map_err(|e| e.to_string())?
}

// ---- Printing a sliced file ----------------------------------------------------

/// What a sliced file needs, for the Start print card.
#[derive(Serialize, Clone)]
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
    tauri::async_runtime::spawn_blocking(move || print_info_now(&path)).await.map_err(|e| e.to_string())?
}

fn print_info_now(path: &str) -> CmdResult<PrintFile> {
    let (name, bytes) = read_print_file(path)?;
    let info = spoolbook_slicers::sliced::read_sliced(&name, &bytes)?;
    Ok(PrintFile { name, size: bytes.len() as u64, info })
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
    /// A queued file to start (printer_queue_start); the first in the queue when left out.
    #[serde(default)]
    pub job: Option<String>,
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
    /// You confirmed printing a file sliced for another nozzle size.
    #[serde(default)]
    pub allow_nozzle: bool,
    /// You confirmed printing a file that doesn't say which printer it's for.
    #[serde(default)]
    pub allow_unknown: bool,
    /// Record a SpoolBook timelapse for this job (written to `watching/jobs/<printer>.json`).
    #[serde(default)]
    pub spoolbook_timelapse: Option<bool>,
    /// Pre-assigned Print record id so the timelapse sidecar links to the print record.
    #[serde(default)]
    pub print_id: Option<String>,
}

/// Refuses a file sliced for another printer model, and (unless you said so)
/// another nozzle size or no printer at all. Every way of starting a print
/// comes through here.
pub fn check_fits(state: &AppState, id: &str, info: &spoolbook_slicers::sliced::SlicedInfo, allow_nozzle: bool, allow_unknown: bool) -> CmdResult<()> {
    let rec = {
        let lib = state.library.read().unwrap();
        let lib = lib.as_ref().ok_or("Pick a library folder first.")?;
        let (records, _) = lib.list_records(RecordKind::Companion).map_err(crate::err)?;
        records.into_iter().find(|r| r.record.get("id").and_then(Value::as_str) == Some(id)).map(|r| r.record).ok_or("That printer isn't in the library.")?
    };
    if rec.get("status").and_then(Value::as_str) == Some("on_order") {
        return Err("This printer is still on order and can't start a print yet.".into());
    }
    let s = |k: &str| rec.get(k).and_then(Value::as_str).unwrap_or("").to_string();
    let (nick, brand, model) = (s("nickname"), s("brand"), s("model"));
    let kind = format!("{brand} {}", spoolbook_slicers::sliced::model_without_brand(&brand, &model)).trim().to_string();
    match info.printer.as_deref().map(str::trim).filter(|p| !p.is_empty()) {
        None if !allow_unknown => return Err(format!("UNKNOWN_PRINTER: This file doesn't say which printer it was sliced for. Check it was sliced for {nick} ({kind}) before printing.")),
        None => {}
        Some(p) if !spoolbook_slicers::sliced::fits_printer(p, &brand, &model) => {
            let p = spoolbook_slicers::sliced::printer_from_code(p).unwrap_or(p);
            return Err(format!("WRONG_PRINTER: This file was sliced for {p}, and {nick} is a {kind}. Slice it for {nick} first."));
        }
        Some(_) => {}
    }
    // The nozzle the printer has on now, from its installed gear.
    let installed = rec.pointer("/installed/nozzles/0").and_then(Value::as_str).and_then(|nid| {
        rec.get("gear")?.as_array()?.iter().find(|g| g.get("id").and_then(Value::as_str) == Some(nid))?.get("size")?.as_f64()
    });
    if let (Some(want), Some(have)) = (info.nozzle, installed) {
        if (want - have).abs() > 0.01 && !allow_nozzle {
            return Err(format!("WRONG_NOZZLE: This file was sliced for a {want} mm nozzle, and {nick} has a {have} mm nozzle on. Slice it for {have} mm, or change the nozzle (and its setting in My printers) first."));
        }
    }
    Ok(())
}

#[derive(Deserialize)]
pub struct DryArgs {
    pub temp: u32,
    pub minutes: u32,
}

fn ticket_downs_printer(record: &Value, id: &str) -> Option<String> {
    if record.get("companion").and_then(Value::as_str) != Some(id) {
        return None;
    }
    if record.get("status").and_then(Value::as_str) != Some("open") {
        return None;
    }
    if record.get("down").and_then(Value::as_bool) != Some(true) {
        return None;
    }
    Some(
        record
            .get("title")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("Untitled ticket")
            .to_string(),
    )
}

/// Returns the title of an open `down: true` ticket for printer `id`, if any.
pub fn printer_down(state: &AppState, id: &str) -> Option<String> {
    let lib = state.library.read().ok()?;
    let lib = lib.as_ref()?;
    let (records, _) = lib.list_records(RecordKind::Ticket).ok()?;
    records.into_iter().find_map(|r| ticket_downs_printer(&r.record, id))
}

fn check_not_down(state: &AppState, id: &str) -> CmdResult<()> {
    let on_order = {
        let lib = state.library.read().ok();
        lib.as_ref()
            .and_then(|g| g.as_ref())
            .and_then(|l| l.list_records(RecordKind::Companion).ok())
            .is_some_and(|(recs, _)| {
                recs.into_iter().any(|r| {
                    r.record.get("id").and_then(Value::as_str) == Some(id)
                        && r.record.get("status").and_then(Value::as_str) == Some("on_order")
                })
            })
    };
    if on_order {
        return Err("This printer is still on order and can't start a print yet.".into());
    }
    if let Some(title) = printer_down(state, id) {
        return Err(format!("This printer is under maintenance (ticket: {title}). Resolve the ticket or untick 'down' first."));
    }
    Ok(())
}

/// True when a start error can happen *after* the print command was already sent
/// (e.g. confirmation timeout, or dryer failed after print started), so the printer
/// may still begin printing and we must keep the pending timelapse request.
pub(crate) fn is_post_send_start_error(err: &str) -> bool {
    if err.starts_with("The file is on the printer") || err.starts_with("The print started") {
        return true;
    }
    let lower = err.to_ascii_lowercase();
    let is_timeout = lower.contains("timed out") || lower.contains("timeout") || lower.contains("didn't answer");
    let is_pre_send = lower.starts_with("couldn't connect")
        || lower.starts_with("couldn't send the file")
        || lower.starts_with("couldn't upload")
        || lower.starts_with("couldn't log in")
        || lower.starts_with("couldn't read");
    is_timeout && !is_pre_send
}

/// Decides whether to write `watching/jobs/<printer>.json` or note a skipped timelapse.
/// SpoolBook decides here (never the slicer) based on whether camera watching is on for `id`.
pub(crate) fn record_start_timelapse_intent(
    state: &AppState,
    id: &str,
    want: Option<bool>,
    file: Option<String>,
    print_id: Option<String>,
) {
    match want {
        Some(true) => {
            if let Some(reason) = crate::watching::timelapse_skip_reason(state, id) {
                crate::watching::clear_job_timelapse_request(state, id);
                crate::watching::note_timelapse_skipped(id, print_id.as_deref(), reason);
            } else {
                crate::watching::clear_timelapse_skipped(id);
                crate::watching::write_job_timelapse_request(state, id, true, file, print_id);
            }
        }
        Some(false) => {
            crate::watching::clear_timelapse_skipped(id);
            crate::watching::write_job_timelapse_request(state, id, false, file, print_id);
        }
        None => {
            crate::watching::clear_timelapse_skipped(id);
        }
    }
}

/// Clears `watching/jobs/<printer>.json` only on pre-send start failures.
/// Post-send errors keep the request so the watcher still records the timelapse if the print starts.
pub(crate) fn finalize_start_timelapse_request(state: &AppState, id: &str, want: Option<bool>, res: &CmdResult<bool>) {
    if want.is_none() {
        return;
    }
    if let Err(e) = res {
        if !is_post_send_start_error(e) {
            crate::watching::clear_job_timelapse_request(state, id);
            crate::watching::clear_timelapse_skipped(id);
        }
    }
}

/// Tracks in-flight print and queue starts so two simultaneous clicks (or two devices)
/// never send the same print twice. Released automatically on return, error, or panic.
static IN_FLIGHT_STARTS: std::sync::LazyLock<Mutex<std::collections::HashSet<String>>> =
    std::sync::LazyLock::new(|| Mutex::new(std::collections::HashSet::new()));

struct InFlightGuard {
    key: String,
}

impl InFlightGuard {
    fn acquire(key: String) -> CmdResult<Self> {
        let mut set = IN_FLIGHT_STARTS.lock().unwrap_or_else(|e| e.into_inner());
        if !set.insert(key.clone()) {
            return Err("This print is already being started.".into());
        }
        Ok(Self { key })
    }
}

impl Drop for InFlightGuard {
    fn drop(&mut self) {
        let mut set = IN_FLIGHT_STARTS.lock().unwrap_or_else(|e| e.into_inner());
        set.remove(&self.key);
    }
}

fn acquire_print_start_guard(printer_id: &str, print_id: Option<&str>) -> CmdResult<Option<InFlightGuard>> {
    let Some(pid) = print_id.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    InFlightGuard::acquire(format!("print:{printer_id}:{pid}")).map(Some)
}

/// Hands the file to the printer and starts it with the chosen slots.
pub fn print_start_now(state: &AppState, a: StartArgs) -> CmdResult<bool> {
    let _print_guard = acquire_print_start_guard(&a.id, a.print_id.as_deref())?;
    check_not_down(state, &a.id)?;
    if a.map.is_empty() {
        return Err("Choose a slot for each filament first.".into());
    }
    let (name, bytes) = read_print_file(&a.path)?;
    let info = spoolbook_slicers::sliced::read_sliced(&name, &bytes)?;
    check_fits(state, &a.id, &info, a.allow_nozzle, a.allow_unknown)?;
    let c = match control(state, &a.id)? {
        Control::Lan(c, host) => (c, host),
        Control::Bambu(c, t) => {
            record_start_timelapse_intent(state, &a.id, a.spoolbook_timelapse, Some(name.clone()), a.print_id.clone());
            let res = bambu_print(c, t, &a, &name, &bytes, a.plate.or(info.plate).unwrap_or(1));
            finalize_start_timelapse_request(state, &a.id, a.spoolbook_timelapse, &res);
            return res;
        }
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
    let w = lan_watch(&mut c.lock().unwrap(), &host);
    record_start_timelapse_intent(state, &a.id, a.spoolbook_timelapse, Some(name.clone()), a.print_id.clone());
    let start_res = anycubic::start(&w, &url, &md5, size, &name, &a.map, &a.opts);
    let calibration_taken = match start_res {
        Ok(v) => v,
        Err(e) => {
            let err_res: CmdResult<bool> = Err(e.clone());
            finalize_start_timelapse_request(state, &a.id, a.spoolbook_timelapse, &err_res);
            return Err(e);
        }
    };
    c.lock().unwrap().sent = info.time_s.map(|t| (name.clone(), t));
    let mut dry_problem = None;
    if let Some(d) = &a.dry {
        let mut boxes: Vec<u32> = a.map.iter().map(|m| m.slot / 4).collect();
        boxes.sort_unstable();
        boxes.dedup();
        for b in boxes {
            if let Err(e) = anycubic::dry(&w, b, true, d.temp.clamp(35, 70), d.minutes.clamp(30, 24 * 60)) {
                dry_problem = Some(e);
            }
        }
    }
    c.lock().unwrap().last = None;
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
    let w = bambu_watch(&mut c.lock().unwrap(), t);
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
    bambu::print(&w, &file, bytes, plate, &map, &o)?;
    c.lock().unwrap().last = None;
    Ok(true)
}

// ---- print queue: files from a slicer, a watch folder or SpoolBook ----------

/// Each printer's queue, on the computer that runs the Hub: `<app folder>/bridge/<printer>/<job>/`
/// holds the file and `job.json`. Job ids sort by arrival.
fn queue_dir(state: &AppState, id: &str) -> CmdResult<std::path::PathBuf> {
    if id.is_empty() || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        return Err("That isn't a printer id.".into());
    }
    Ok(state.settings_path.parent().map(std::path::Path::to_path_buf).unwrap_or_default().join("bridge").join(id))
}

fn job_dir(state: &AppState, id: &str, job: &str) -> CmdResult<std::path::PathBuf> {
    if job.is_empty() || !job.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
        return Err("That isn't a queued job.".into());
    }
    Ok(queue_dir(state, id)?.join(job))
}

/// What's known about a queued file: where it came from, and the slots and
/// options chosen for it (`choices`, saved by the Start print card's "Queue it").
#[derive(Deserialize, Serialize, Clone)]
pub struct JobMeta {
    pub job: String,
    pub name: String,
    /// The slicer asked to print right away ("Upload and print").
    #[serde(default)]
    pub print: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub plate: Option<u32>,
    /// "OrcaSlicer → Desk A1", "Watch folder", "SpoolBook".
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub at: Option<String>,
    /// The Start print card's choices, kept as the card wrote them.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub choices: Option<Value>,
}

/// A queued file, ready for the Start print card.
#[derive(Serialize)]
pub struct Queued {
    #[serde(flatten)]
    meta: JobMeta,
    file: PrintFile,
}

/// The printer's queue, first in first.
fn jobs(state: &AppState, id: &str) -> CmdResult<Vec<(JobMeta, std::path::PathBuf)>> {
    let dir = queue_dir(state, id)?;
    let mut out = Vec::new();
    for e in std::fs::read_dir(&dir).into_iter().flatten().flatten() {
        let p = e.path();
        let Ok(bytes) = std::fs::read(p.join("job.json")) else { continue };
        let Ok(mut meta) = serde_json::from_slice::<JobMeta>(&bytes) else { continue };
        meta.job = e.file_name().to_string_lossy().into_owned();
        let file = p.join(&meta.name);
        if file.is_file() {
            out.push((meta, file));
        }
    }
    out.sort_by(|a, b| a.0.job.cmp(&b.0.job));
    Ok(out)
}

/// A queued job's file and its name.
pub fn queue_file(state: &AppState, id: &str, job: &str) -> CmdResult<(std::path::PathBuf, String)> {
    jobs(state, id)?.into_iter().find(|(m, _)| m.job == job).map(|(m, p)| (p, m.name)).ok_or_else(|| "That file has left the queue.".to_string())
}

/// Reading a sliced file takes a moment; the queue is asked every few seconds.
static INFO_CACHE: std::sync::LazyLock<Mutex<HashMap<std::path::PathBuf, PrintFile>>> = std::sync::LazyLock::new(|| Mutex::new(HashMap::new()));

pub fn print_file_at(path: &std::path::Path) -> CmdResult<PrintFile> {
    if let Some(f) = INFO_CACHE.lock().unwrap().get(path) {
        return Ok(f.clone());
    }
    let (name, bytes) = read_print_file(&path.to_string_lossy())?;
    let info = spoolbook_slicers::sliced::read_sliced(&name, &bytes)?;
    let f = PrintFile { name, size: bytes.len() as u64, info };
    let mut cache = INFO_CACHE.lock().unwrap();
    if cache.len() > 64 {
        cache.clear();
    }
    cache.insert(path.to_path_buf(), f.clone());
    Ok(f)
}

pub fn queue_now(state: &AppState, id: &str) -> CmdResult<Vec<Queued>> {
    let mut out = Vec::new();
    for (meta, path) in jobs(state, id)? {
        let mut file = match print_file_at(&path) {
            Ok(f) => f,
            // A damaged file still shows, so it can be removed.
            Err(_) => PrintFile { name: meta.name.clone(), size: 0, info: Default::default() },
        };
        if meta.plate.is_some() {
            file.info.plate = meta.plate;
        }
        out.push(Queued { meta, file });
    }
    Ok(out)
}

fn now_stamp() -> String {
    now_rfc3339()
}

/// Adds a copy of a sliced file to the end of a printer's queue.
pub fn queue_add_file(state: &AppState, id: &str, src: &std::path::Path, from: &str) -> CmdResult<String> {
    let job = spoolbook_hub::job_id();
    let dir = job_dir(state, id, &job)?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("Couldn't add it to the queue: {e}"))?;
    let raw = src.file_name().and_then(|n| n.to_str()).ok_or("That isn't a file.")?;
    let name = crate::handoff::safe_name(raw);
    std::fs::copy(src, dir.join(&name)).map_err(|e| {
        let _ = std::fs::remove_dir_all(&dir);
        format!("Couldn't add it to the queue: {e}")
    })?;
    let meta = JobMeta { job: job.clone(), name, print: false, plate: None, from: Some(from.into()), at: Some(now_stamp()), choices: None };
    std::fs::write(dir.join("job.json"), serde_json::to_vec_pretty(&meta).map_err(crate::err)?).map_err(|e| format!("Couldn't add it to the queue: {e}"))?;
    Ok(job)
}

pub fn queue_remove_now(state: &AppState, id: &str, job: &str) -> CmdResult<bool> {
    let dir = job_dir(state, id, job)?;
    if dir.is_dir() {
        std::fs::remove_dir_all(&dir).map_err(|e| format!("Couldn't remove it from the queue: {e}"))?;
    }
    Ok(true)
}

/// Keeps the Start print card's choices with a queued file, so "Plate cleared, start next" can start it.
pub fn queue_save_now(state: &AppState, id: &str, job: &str, choices: Value) -> CmdResult<bool> {
    let dir = job_dir(state, id, job)?;
    let path = dir.join("job.json");
    let mut meta: JobMeta = serde_json::from_slice(&std::fs::read(&path).map_err(|_| "That file has left the queue.")?).map_err(crate::err)?;
    meta.choices = Some(choices);
    std::fs::write(&path, serde_json::to_vec_pretty(&meta).map_err(crate::err)?).map_err(|e| format!("Couldn't save the choices: {e}"))?;
    Ok(true)
}

/// Starts a queued file (the first, unless `job` names one) with the card's
/// choices. It leaves the queue once the printer has it.
pub fn queue_start_now(state: &AppState, a: StartArgs) -> CmdResult<bool> {
    queue_start_with(state, a, print_start_now)
}

fn queue_start_with<F>(state: &AppState, mut a: StartArgs, run_start: F) -> CmdResult<bool>
where
    F: FnOnce(&AppState, StartArgs) -> CmdResult<bool>,
{
    check_not_down(state, &a.id)?;
    let all = jobs(state, &a.id)?;
    let (meta, path) = match a.job.as_deref() {
        Some(j) => all.into_iter().find(|(m, _)| m.job == j),
        None => all.into_iter().next(),
    }
    .ok_or("That file has left the queue. Send it again.")?;
    let _queue_guard = InFlightGuard::acquire(format!("queue:{}:{}", a.id, meta.job))?;
    a.path = path.to_string_lossy().into_owned();
    a.plate = a.plate.or(meta.plate);
    let id = a.id.clone();
    match run_start(state, a) {
        Ok(v) => {
            let _ = queue_remove_now(state, &id, &meta.job);
            Ok(v)
        }
        // The print is going even though a later step (the dryer) failed.
        Err(e) if e.starts_with("The print started") => {
            let _ = queue_remove_now(state, &id, &meta.job);
            Err(e)
        }
        Err(e) => Err(e),
    }
}

#[derive(Deserialize)]
pub struct JobArgsQ {
    pub id: String,
    #[serde(default)]
    pub job: String,
    #[serde(default)]
    pub choices: Value,
}

#[tauri::command]
pub async fn printer_queue(app: tauri::AppHandle, id: String) -> CmdResult<Vec<Queued>> {
    use tauri::Manager;
    tauri::async_runtime::spawn_blocking(move || queue_now(&app.state::<Arc<AppState>>(), &id)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn printer_queue_start(app: tauri::AppHandle, args: StartArgs) -> CmdResult<bool> {
    use tauri::Manager;
    tauri::async_runtime::spawn_blocking(move || queue_start_now(&app.state::<Arc<AppState>>(), args)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn printer_queue_save(app: tauri::AppHandle, id: String, job: String, choices: Value) -> CmdResult<bool> {
    use tauri::Manager;
    queue_save_now(&app.state::<Arc<AppState>>(), &id, &job, choices)
}

#[tauri::command]
pub fn printer_queue_remove(app: tauri::AppHandle, id: String, job: String) -> CmdResult<bool> {
    use tauri::Manager;
    queue_remove_now(&app.state::<Arc<AppState>>(), &id, &job)
}

/// Adds a file from this computer to a printer's queue (Start print › Queue it, on the computer).
#[tauri::command]
pub async fn printer_queue_add(app: tauri::AppHandle, id: String, path: String) -> CmdResult<String> {
    use tauri::Manager;
    tauri::async_runtime::spawn_blocking(move || queue_add_file(&app.state::<Arc<AppState>>(), &id, std::path::Path::new(&path), "SpoolBook")).await.map_err(|e| e.to_string())?
}

// ---- watch folders: a sliced file dropped in a printer's folder joins its queue ----

const SLICED_ENDINGS: [&str; 5] = [".gcode", ".gcode.3mf", ".gco", ".bgcode", ".3mf"];

fn is_sliced_name(name: &str) -> bool {
    let n = name.to_ascii_lowercase();
    !n.starts_with('.') && !n.starts_with('~') && !n.ends_with(".part") && !n.ends_with(".tmp") && SLICED_ENDINGS.iter().any(|e| n.ends_with(e))
}

/// Looks in every printer's watch folder every few seconds. A file whose size
/// hasn't changed since the last look (it has finished copying) is added to
/// the queue, then moved into the folder's "Added" folder so it's added once.
pub fn start_watch_folders(host: Host) {
    std::thread::spawn(move || {
        let mut sizes: HashMap<std::path::PathBuf, u64> = HashMap::new();
        loop {
            std::thread::sleep(Duration::from_secs(4));
            let state = host.state();
            let folders = state.settings.lock().unwrap().watch_folders.clone();
            let mut seen = std::collections::HashSet::new();
            for (printer, folder) in folders {
                let dir = std::path::Path::new(&folder);
                for e in std::fs::read_dir(dir).into_iter().flatten().flatten() {
                    let p = e.path();
                    let name = e.file_name().to_string_lossy().into_owned();
                    let Ok(meta) = e.metadata() else { continue };
                    if !meta.is_file() || !is_sliced_name(&name) || meta.len() == 0 {
                        continue;
                    }
                    seen.insert(p.clone());
                    let before = sizes.insert(p.clone(), meta.len());
                    if before != Some(meta.len()) {
                        continue;
                    }
                    if queue_add_file(state, &printer, &p, "Watch folder").is_ok() {
                        let done = dir.join("Added");
                        let _ = std::fs::create_dir_all(&done);
                        let mut to = done.join(&name);
                        if to.exists() {
                            to = done.join(format!("{}-{name}", now_stamp().replace([':', '-'], "").chars().take(15).collect::<String>()));
                        }
                        let _ = std::fs::rename(&p, &to);
                        sizes.remove(&p);
                        host.emit("queue-changed", printer.as_str());
                    }
                }
            }
            sizes.retain(|p, _| seen.contains(p));
        }
    });
}

/// What OrcaSlicer's filament Sync gets for a printer: each slot and the preset it names.
#[tauri::command]
pub async fn printer_lanes(app: tauri::AppHandle, id: String) -> CmdResult<Value> {
    use tauri::Manager;
    tauri::async_runtime::spawn_blocking(move || crate::lanes::lanes_now(&app.state::<Arc<AppState>>(), &id)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn printer_watch_folder(app: tauri::AppHandle, id: String) -> Option<String> {
    use tauri::Manager;
    app.state::<Arc<AppState>>().settings.lock().unwrap().watch_folders.get(&id).cloned()
}

/// Sets (or with none, stops) a printer's watch folder on this computer.
#[tauri::command]
pub fn printer_set_watch_folder(app: tauri::AppHandle, id: String, path: Option<String>) -> CmdResult<()> {
    use tauri::Manager;
    let state = app.state::<Arc<AppState>>();
    queue_dir(&state, &id)?;
    let settings = {
        let mut s = state.settings.lock().unwrap();
        match path.map(|p| p.trim().to_string()).filter(|p| !p.is_empty()) {
            Some(p) => {
                if !std::path::Path::new(&p).is_dir() {
                    return Err("That folder isn't there.".into());
                }
                s.watch_folders.insert(id, p);
            }
            None => {
                s.watch_folders.remove(&id);
            }
        }
        s.clone()
    };
    crate::save_settings(&state, &settings)
}

#[tauri::command]
pub async fn printer_print_start(app: tauri::AppHandle, args: StartArgs) -> CmdResult<bool> {
    use tauri::Manager;
    tauri::async_runtime::spawn_blocking(move || print_start_now(&app.state::<Arc<AppState>>(), args)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn printer_light(app: tauri::AppHandle, id: String, on: bool) -> CmdResult<bool> {
    use tauri::Manager;
    tauri::async_runtime::spawn_blocking(move || light_now(&app.state::<Arc<AppState>>(), &id, on)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn printer_test(kind: String, host: String) -> CmdResult<Live> {
    tauri::async_runtime::spawn_blocking(move || test_now(&kind, &host)).await.map_err(|e| e.to_string())?
}

#[derive(Deserialize)]
struct FileArgs {
    #[serde(default)]
    id: String,
    path: String,
}

/// For the Hub's dispatch: the same commands for phones.
pub fn dispatch(state: &AppState, cmd: &str, args: Value) -> Option<CmdResult<Value>> {
    let parse = |e: serde_json::Error| format!("Bad request: {e}");
    let to = |v: Result<Value, serde_json::Error>| v.map_err(crate::err);
    Some(match cmd {
        "printers_live" => live_now(state).and_then(|v| to(serde_json::to_value(v))),
        "printer_bed_cleared" => serde_json::from_value::<IdArgs>(args).map_err(parse).map(|a| Value::Bool(crate::finished::bed_cleared(state, &a.id))),
        "printer_lanes" => serde_json::from_value::<IdArgs>(args).map_err(parse).and_then(|a| crate::lanes::lanes_now(state, &a.id)),
        "printer_camera" => serde_json::from_value::<IdArgs>(args).map_err(parse).and_then(|a| camera_now(state, &a.id)).map(Value::String),
        "printer_camera_health" => serde_json::from_value::<IdArgs>(args).map_err(parse).and_then(|a| to(serde_json::to_value(camera_health_now(state, &a.id)))),
        "printer_plate_watch" => serde_json::from_value::<IdArgs>(args).map_err(parse).and_then(|a| to(serde_json::to_value(crate::watching::plate_watch_now(&a.id)))),
        "printer_watch_info" => serde_json::from_value::<IdArgs>(args).map_err(parse).and_then(|a| crate::watching::printer_watch_info_now(state, &a.id)).and_then(|v| to(serde_json::to_value(v))),
        "printer_thumbnail" => serde_json::from_value::<IdArgs>(args).map_err(parse).and_then(|a| thumbnail_now(state, &a.id)).and_then(|v| to(serde_json::to_value(v))),
        "printer_history" => serde_json::from_value::<IdArgs>(args).map_err(parse).and_then(|a| history_now(state, &a.id, a.limit.unwrap_or(10))).and_then(|v| to(serde_json::to_value(v))),
        "printer_light" => serde_json::from_value::<LightArgs>(args).map_err(parse).and_then(|a| light_now(state, &a.id, a.on)).map(Value::Bool),
        "printer_job" => serde_json::from_value::<JobArgs>(args).map_err(parse).and_then(|a| job_now(state, &a.id, &a.action)).map(Value::Bool),
        "printer_trend" => serde_json::from_value::<IdArgs>(args).map_err(parse).and_then(|a| to(serde_json::to_value(trend_now(&a.id)))),
        "printer_fan" => serde_json::from_value::<FanArgs>(args.get("args").cloned().unwrap_or(args)).map_err(parse).and_then(|a| fan_now(state, &a.id, &a.fan, a.pct)).map(Value::Bool),
        "printer_queue" => serde_json::from_value::<IdArgs>(args).map_err(parse).and_then(|a| queue_now(state, &a.id)).and_then(|v| to(serde_json::to_value(v))),
        "printer_queue_start" => serde_json::from_value::<StartArgs>(args.get("args").cloned().unwrap_or(args)).map_err(parse).and_then(|a| queue_start_now(state, a)).map(Value::Bool),
        // Only from joined computers, with a file they sent to the Hub.
        "printer_print_info" => serde_json::from_value::<FileArgs>(args).map_err(parse).and_then(|a| print_info_now(&a.path)).and_then(|v| to(serde_json::to_value(v))),
        "printer_print_start" => serde_json::from_value::<StartArgs>(args.get("args").cloned().unwrap_or(args)).map_err(parse).and_then(|a| print_start_now(state, a)).map(Value::Bool),
        "printer_queue_add" => {
            let from = args["_device"]["name"].as_str().unwrap_or("Another computer").to_string();
            serde_json::from_value::<FileArgs>(args).map_err(parse).and_then(|a| queue_add_file(state, &a.id, std::path::Path::new(&a.path), &from)).map(Value::String)
        }
        "printer_queue_save" => serde_json::from_value::<JobArgsQ>(args).map_err(parse).and_then(|a| queue_save_now(state, &a.id, &a.job, a.choices)).map(Value::Bool),
        "printer_queue_remove" => serde_json::from_value::<JobArgsQ>(args).map_err(parse).and_then(|a| queue_remove_now(state, &a.id, &a.job)).map(Value::Bool),
        // The Hub's note that a slicer sent a file: it joined the queue, nothing starts.
        "printer_bridge_received" => Ok(Value::Null),
        "printer_dry" => serde_json::from_value::<DryBoxArgs>(args.get("args").cloned().unwrap_or(args)).map_err(parse).and_then(|a| dry_now(state, &a)).map(Value::Bool),
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    #[test]
    fn open_bambu_printers_have_no_chamber() {
        use serde_json::json;
        assert!(super::no_chamber_sensor("bambu", &json!({"model": "A1"})));
        assert!(super::no_chamber_sensor("bambu", &json!({"model": "Bambu Lab P1S"})));
        assert!(!super::no_chamber_sensor("bambu", &json!({"model": "X1 Carbon"})));
        assert!(super::no_chamber_sensor("moonraker", &json!({"model": "Anything", "enclosure": "open"})));
        assert!(!super::no_chamber_sensor("anycubic", &json!({"model": "Kobra S1 Max"})));
    }

    use super::is_sliced_name;

    #[test]
    fn watch_folders_take_finished_sliced_files_only() {
        for ok in ["Cube.gcode", "Cube_plate_1.gcode.3mf", "x.GCO", "y.bgcode"] {
            assert!(is_sliced_name(ok), "{ok}");
        }
        for no in [".Cube.gcode", "~Cube.gcode", "Cube.gcode.part", "Cube.stl", "notes.txt", "Cube.gcode.tmp"] {
            assert!(!is_sliced_name(no), "{no}");
        }
    }

    #[test]
    fn ticket_downs_printer_only_when_open_and_down() {
        use serde_json::json;
        let open_down = json!({"companion": "p1", "status": "open", "down": true, "title": "Hotend clog"});
        let open_maint = json!({"companion": "p1", "status": "open", "down": false, "title": "Grease rails"});
        let resolved = json!({"companion": "p1", "status": "resolved", "down": true, "title": "Old clog"});
        let other = json!({"companion": "p2", "status": "open", "down": true, "title": "Other printer"});
        assert_eq!(super::ticket_downs_printer(&open_down, "p1").as_deref(), Some("Hotend clog"));
        assert_eq!(super::ticket_downs_printer(&open_maint, "p1"), None);
        assert_eq!(super::ticket_downs_printer(&resolved, "p1"), None);
        assert_eq!(super::ticket_downs_printer(&other, "p1"), None);
    }

    #[test]
    fn the_slicers_time_stands_in_until_the_printer_has_one() {
        let sent = ("Bottom.gcode".to_string(), 9948.0);
        let live = |file: &str, progress: f64, remaining_s: Option<f64>| spoolbook_scrying::Live { online: true, state: "printing".into(), file: Some(file.into()), progress: Some(progress), remaining_s, ..Default::default() };
        let left = |mut l: spoolbook_scrying::Live| {
            super::add_estimate(&mut l, Some(&sent));
            l.remaining_s
        };
        assert_eq!(left(live("Bottom.gcode", 0.0, None)), Some(9948.0));
        assert_eq!(left(live("Bottom.gcode", 0.0, Some(9900.0))), Some(9900.0), "the printer's own");
        assert_eq!(left(live("Bottom.gcode", 0.3, None)), None, "well under way");
        assert_eq!(left(live("Other.gcode", 0.0, None)), None, "another file");
    }

    #[test]
    fn live_now_answers_under_200ms_when_printers_are_unreachable() {
        use serde_json::json;
        use spoolbook_core::library::{Library, RecordKind};
        use spoolbook_core::store::FolderStore;
        use std::time::{Duration, Instant};

        let dir = tempfile::tempdir().unwrap();
        let lib_dir = dir.path().join("library");
        std::fs::create_dir_all(&lib_dir).unwrap();
        let lib = Library::open_or_create(Box::new(FolderStore::new(&lib_dir)), "Test").unwrap();

        // Configure unreachable printers on a blackhole RFC 1918 address.
        let printers = [
            json!({
                "id": "test-unreachable-moonraker",
                "nickname": "Blackhole Moonraker",
                "brand": "Anycubic",
                "model": "Kobra S1",
                "scrying": { "kind": "moonraker", "host": "10.255.255.1:7125" }
            }),
            json!({
                "id": "test-unreachable-anycubic",
                "nickname": "Blackhole Anycubic",
                "brand": "Anycubic",
                "model": "Kobra S1 Max",
                "scrying": { "kind": "anycubic", "host": "10.255.255.1" }
            }),
            json!({
                "id": "test-unreachable-bambu",
                "nickname": "Blackhole Bambu",
                "brand": "Bambu Lab",
                "model": "A1",
                "scrying": { "kind": "bambu", "host": "10.255.255.1", "serial": "01S00A000000001" }
            }),
        ];
        for p in printers {
            lib.save_record(RecordKind::Companion, p, None, None, "test-device").unwrap();
        }

        let state = crate::AppState::for_test(lib, dir.path().to_path_buf());
        let started = Instant::now();
        let entries = super::live_now(&state).unwrap();
        let elapsed = started.elapsed();

        assert!(
            elapsed < Duration::from_millis(200),
            "live_now took {elapsed:?} for unreachable printers (limit 200ms)"
        );
        assert_eq!(entries.len(), 3);
        for e in &entries {
            assert!(!e.live.online, "{} should be offline", e.id);
            assert_eq!(e.live.state, "offline");
            assert!(e.live.problem.is_some(), "{} should carry a problem", e.id);
        }

        // Verify JSON shape expected by the UI / Hub.
        let v = serde_json::to_value(&entries).unwrap();
        let arr = v.as_array().unwrap();
        assert_eq!(arr.len(), 3);
        for item in arr {
            assert!(item.get("id").and_then(|x| x.as_str()).is_some());
            assert!(item.get("nickname").and_then(|x| x.as_str()).is_some());
            assert!(item.get("kind").and_then(|x| x.as_str()).is_some());
            assert!(item.get("at").and_then(|x| x.as_str()).is_some());
            assert_eq!(item.pointer("/live/online"), Some(&json!(false)));
            assert_eq!(item.pointer("/live/state"), Some(&json!("offline")));
        }

        // Clean up background watchers spawned by this test.
        let mut map = super::conns().lock().unwrap();
        for id in [
            "test-unreachable-moonraker",
            "test-unreachable-anycubic",
            "test-unreachable-bambu",
        ] {
            map.remove(id);
        }
    }

    #[test]
    fn on_order_printers_are_skipped_by_watcher_and_rejected_by_print_start() {
        use serde_json::json;
        use spoolbook_core::library::{Library, RecordKind};
        use spoolbook_core::store::FolderStore;

        let dir = tempfile::tempdir().unwrap();
        let lib_dir = dir.path().join("library");
        std::fs::create_dir_all(&lib_dir).unwrap();
        let lib = Library::open_or_create(Box::new(FolderStore::new(&lib_dir)), "Test").unwrap();

        lib.save_record(
            RecordKind::Companion,
            json!({
                "id": "mx-pro-preorder",
                "nickname": "MX Pro",
                "brand": "InfiMech",
                "model": "MX Pro",
                "status": "on_order",
                "scrying": { "kind": "moonraker", "host": "10.255.255.2:7125" }
            }),
            None,
            None,
            "test-device",
        )
        .unwrap();

        let state = crate::AppState::for_test(lib, dir.path().to_path_buf());
        let list = super::watched(&state).unwrap();
        assert!(list.is_empty(), "on_order printer must be skipped by watched()");

        let live = super::live_now(&state).unwrap();
        assert!(live.is_empty(), "on_order printer must not appear in live_now()");

        let info = spoolbook_slicers::sliced::SlicedInfo::default();
        let err = super::check_fits(&state, "mx-pro-preorder", &info, true, true).unwrap_err();
        assert!(err.contains("on order"), "unexpected error: {err}");

        let err2 = super::check_not_down(&state, "mx-pro-preorder").unwrap_err();
        assert!(err2.contains("on order"), "unexpected error: {err2}");
    }

    #[test]
    fn timelapse_request_kept_on_post_send_timeout_and_cleared_on_pre_send_failure() {
        use spoolbook_core::library::Library;
        use spoolbook_core::store::FolderStore;

        let dir = tempfile::tempdir().unwrap();
        let lib_dir = dir.path().join("library");
        std::fs::create_dir_all(&lib_dir).unwrap();
        let lib = Library::open_or_create(Box::new(FolderStore::new(&lib_dir)), "Test").unwrap();
        let state = crate::AppState::for_test(lib, dir.path().to_path_buf());
        let path = crate::watching::job_request_path("bambu-a1");

        // 1. Post-send confirmation timeout keeps the timelapse request.
        crate::watching::write_job_timelapse_request(&state, "bambu-a1", true, Some("benchy.gcode.3mf".into()), None);
        let post_err: crate::CmdResult<bool> = Err("The file is on the printer, but it didn't start the print: timed out.".into());
        super::finalize_start_timelapse_request(&state, "bambu-a1", Some(true), &post_err);
        assert!(
            state.library.read().unwrap().as_ref().unwrap().store().read(&path).unwrap().is_some(),
            "post-send timeout must keep watching/jobs/<printer>.json"
        );

        // 2. Dryer failure after print started also keeps the request.
        let dryer_err: crate::CmdResult<bool> = Err("The print started, but the dryer didn't: busy".into());
        super::finalize_start_timelapse_request(&state, "bambu-a1", Some(true), &dryer_err);
        assert!(
            state.library.read().unwrap().as_ref().unwrap().store().read(&path).unwrap().is_some(),
            "post-start dryer error must keep watching/jobs/<printer>.json"
        );

        // 3. Pre-send upload/validation failure clears the request.
        let pre_err: crate::CmdResult<bool> = Err("Couldn't send the file to the printer: timed out.".into());
        super::finalize_start_timelapse_request(&state, "bambu-a1", Some(true), &pre_err);
        assert!(
            state.library.read().unwrap().as_ref().unwrap().store().read(&path).unwrap().is_none(),
            "pre-send upload error must clear watching/jobs/<printer>.json"
        );
    }

    #[test]
    fn conn_light_handle_does_not_block_on_long_running_op() {
        use std::time::{Duration, Instant};
        let conn = super::conn("test-nonblocking-light");
        let shared = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let slow_started = std::sync::Arc::new(std::sync::Barrier::new(2));

        let slow_flag = shared.clone();
        let slow_barrier = slow_started.clone();
        let slow_conn = conn.clone();
        let slow_handle = std::thread::spawn(move || {
            let _guard_released = {
                let mut c = slow_conn.lock().unwrap();
                c.last = Some((Instant::now(), spoolbook_scrying::Live::default(), None, String::new()));
                slow_flag.clone()
            };
            slow_barrier.wait();
            std::thread::sleep(Duration::from_millis(600));
            _guard_released.store(true, std::sync::atomic::Ordering::SeqCst);
        });

        slow_started.wait();
        let t0 = Instant::now();
        super::invalidate_last("test-nonblocking-light");
        let elapsed = t0.elapsed();
        assert!(
            elapsed < Duration::from_millis(200),
            "light command waited {elapsed:?} for long-running op"
        );
        assert!(
            !shared.load(std::sync::atomic::Ordering::SeqCst),
            "light command should finish well before the 600 ms op finishes"
        );
        slow_handle.join().unwrap();
    }

    #[test]
    fn record_start_timelapse_intent_decides_from_watch_state() {
        use spoolbook_core::library::Library;
        use spoolbook_core::store::FolderStore;

        let dir = tempfile::tempdir().unwrap();
        let lib_dir = dir.path().join("library");
        std::fs::create_dir_all(&lib_dir).unwrap();
        let lib = Library::open_or_create(Box::new(FolderStore::new(&lib_dir)), "Test").unwrap();
        let state = crate::AppState::for_test(lib, dir.path().to_path_buf());
        let job_path = crate::watching::job_request_path("slicer-p1");

        // Watching is off by default: requesting timelapse does NOT write want_timelapse: true,
        // and records timelapse_skipped for the print record.
        super::record_start_timelapse_intent(
            &state,
            "slicer-p1",
            Some(true),
            Some("benchy.gcode.3mf".into()),
            Some("prn-off".into()),
        );
        assert!(
            state.library.read().unwrap().as_ref().unwrap().store().read(&job_path).unwrap().is_none(),
            "must not write want_timelapse job request when watching is off"
        );
        let mut rec = serde_json::json!({ "id": "prn-off", "companion": "slicer-p1" });
        crate::watching::apply_timelapse_skipped(&mut rec);
        assert_eq!(
            rec.get("timelapse_skipped").and_then(serde_json::Value::as_str),
            Some("Camera watching is off")
        );

        // Turn watching on: requesting timelapse writes watching/jobs/<printer>.json with print_id.
        state
            .library
            .read()
            .unwrap()
            .as_ref()
            .unwrap()
            .save_record(
                spoolbook_core::library::RecordKind::Setting,
                serde_json::json!({ "id": "camera-watch", "on": true }),
                None,
                None,
                "test-device",
            )
            .unwrap();
        super::record_start_timelapse_intent(
            &state,
            "slicer-p1",
            Some(true),
            Some("benchy.gcode.3mf".into()),
            Some("prn-on".into()),
        );
        let raw = state
            .library
            .read()
            .unwrap()
            .as_ref()
            .unwrap()
            .store()
            .read(&job_path)
            .unwrap()
            .expect("job request should be written when watching is on");
        let parsed: serde_json::Value = serde_json::from_slice(&raw).unwrap();
        assert_eq!(parsed.get("want_timelapse").and_then(serde_json::Value::as_bool), Some(true));
        assert_eq!(parsed.get("print_id").and_then(serde_json::Value::as_str), Some("prn-on"));
    }

    #[test]
    fn live_now_reports_structured_needs_without_parsing_error_text() {
        use serde_json::json;
        use spoolbook_core::library::{Library, RecordKind};
        use spoolbook_core::store::FolderStore;

        let dir = tempfile::tempdir().unwrap();
        let lib_dir = dir.path().join("library");
        std::fs::create_dir_all(&lib_dir).unwrap();
        let lib = Library::open_or_create(Box::new(FolderStore::new(&lib_dir)), "Test").unwrap();

        let printers = [
            json!({
                "id": "test-needs-address",
                "nickname": "No IP",
                "brand": "Bambu Lab",
                "model": "A1",
                "scrying": { "kind": "bambu" }
            }),
            json!({
                "id": "test-needs-serial",
                "nickname": "No Serial",
                "brand": "Bambu Lab",
                "model": "A1",
                "scrying": { "kind": "bambu", "host": "10.255.255.1" }
            }),
            json!({
                "id": "test-needs-code",
                "nickname": "Desk A1",
                "brand": "Bambu Lab",
                "model": "A1",
                "scrying": { "kind": "bambu", "host": "10.255.255.1", "serial": "01S00A000000099" }
            }),
            json!({
                "id": "test-offline-moonraker-needs",
                "nickname": "Kobra",
                "brand": "Anycubic",
                "model": "Kobra S1",
                "scrying": { "kind": "moonraker", "host": "10.255.255.1:7125" }
            }),
        ];
        for p in printers {
            lib.save_record(RecordKind::Companion, p, None, None, "test-device").unwrap();
        }

        let state = crate::AppState::for_test(lib, dir.path().to_path_buf());
        let entries = super::live_now(&state).unwrap();
        let by_id = |id: &str| entries.iter().find(|e| e.id == id).expect(id);

        assert_eq!(by_id("test-needs-address").needs, Some(super::LiveNeeds::NeedsAddress));
        assert_eq!(by_id("test-needs-serial").needs, Some(super::LiveNeeds::NeedsSerial));
        assert_eq!(by_id("test-needs-code").needs, Some(super::LiveNeeds::NeedsAccessCode));
        assert_eq!(by_id("test-offline-moonraker-needs").needs, None);

        let v = serde_json::to_value(&entries).unwrap();
        let arr = v.as_array().unwrap();
        let json_by_id = |id: &str| arr.iter().find(|x| x.get("id").and_then(|s| s.as_str()) == Some(id)).expect(id);
        assert_eq!(json_by_id("test-needs-address").get("needs"), Some(&json!("needs_address")));
        assert_eq!(json_by_id("test-needs-serial").get("needs"), Some(&json!("needs_serial")));
        assert_eq!(json_by_id("test-needs-code").get("needs"), Some(&json!("needs_access_code")));
        assert_eq!(json_by_id("test-offline-moonraker-needs").get("needs"), None);

        // Clean up background watchers.
        let mut map = super::conns().lock().unwrap();
        for id in ["test-needs-address", "test-needs-serial", "test-needs-code", "test-offline-moonraker-needs"] {
            map.remove(id);
        }
    }

    #[test]
    fn concurrent_queue_start_allows_one_and_releases_on_error_and_panic() {
        use spoolbook_core::library::Library;
        use spoolbook_core::store::FolderStore;
        use std::sync::{Arc, Barrier};

        let dir = tempfile::tempdir().unwrap();
        let lib_dir = dir.path().join("library");
        std::fs::create_dir_all(&lib_dir).unwrap();
        let lib = Library::open_or_create(Box::new(FolderStore::new(&lib_dir)), "Test").unwrap();
        let state = Arc::new(crate::AppState::for_test(lib, dir.path().to_path_buf()));

        let gcode = dir.path().join("benchy.gcode");
        std::fs::write(&gcode, b"; benchy\nG28\n").unwrap();
        let job = super::queue_add_file(&state, "p-concurrent", &gcode, "SpoolBook").unwrap();

        let make_args = |job_id: &str, pid: &str| super::StartArgs {
            id: "p-concurrent".into(),
            path: String::new(),
            plate: None,
            job: Some(job_id.into()),
            map: vec![],
            opts: Default::default(),
            name: None,
            dry: None,
            allow_nozzle: true,
            allow_unknown: true,
            spoolbook_timelapse: None,
            print_id: Some(pid.into()),
        };

        // 1. Two starts of the same queued job at the same moment: one goes through, one is refused.
        let entered = Arc::new(Barrier::new(2));
        let release = Arc::new(Barrier::new(2));
        let s1 = state.clone();
        let j1 = job.clone();
        let entered1 = entered.clone();
        let release1 = release.clone();
        let t1 = std::thread::spawn(move || {
            super::queue_start_with(&s1, make_args(&j1, "pid-1"), |_st, _a| {
                entered1.wait();
                release1.wait();
                Ok(true)
            })
        });

        entered.wait();
        let second = super::queue_start_with(&state, make_args(&job, "pid-2"), |_st, _a| Ok(true));
        release.wait();

        assert_eq!(t1.join().unwrap(), Ok(true));
        assert_eq!(second.unwrap_err(), "This print is already being started.");

        // 2. A failed start releases the guard and keeps the job in the queue so it can be tried again.
        let job2 = super::queue_add_file(&state, "p-concurrent", &gcode, "SpoolBook").unwrap();
        let err = super::queue_start_with(&state, make_args(&job2, "pid-retry"), |_st, _a| {
            Err("temporary timeout".into())
        });
        assert_eq!(err.unwrap_err(), "temporary timeout");
        let retry = super::queue_start_with(&state, make_args(&job2, "pid-retry"), |_st, _a| Ok(true));
        assert_eq!(retry, Ok(true));

        // 3. A panic inside start also releases the guard via Drop.
        let job3 = super::queue_add_file(&state, "p-concurrent", &gcode, "SpoolBook").unwrap();
        let s3 = state.clone();
        let j3 = job3.clone();
        let panicked = std::panic::catch_unwind(std::panic::AssertUnwindSafe(move || {
            let _ = super::queue_start_with(&s3, make_args(&j3, "pid-panic"), |_st, _a| {
                panic!("boom");
            });
        }));
        assert!(panicked.is_err());
        let after_panic = super::queue_start_with(&state, make_args(&job3, "pid-panic"), |_st, _a| Ok(true));
        assert_eq!(after_panic, Ok(true));
    }

    #[test]
    fn print_start_guard_blocks_same_print_id_and_releases_on_drop() {
        let g1 = super::acquire_print_start_guard("p-guard", Some("same-id")).unwrap();
        assert!(g1.is_some());
        let dup = super::acquire_print_start_guard("p-guard", Some("same-id"));
        assert_eq!(dup.err().as_deref(), Some("This print is already being started."));
        // Different print_id on the same printer is allowed.
        let other = super::acquire_print_start_guard("p-guard", Some("other-id")).unwrap();
        assert!(other.is_some());
        drop(g1);
        // After drop, same-id can be tried again.
        assert!(super::acquire_print_start_guard("p-guard", Some("same-id")).unwrap().is_some());
    }
}
