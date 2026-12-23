//! Temperature and humidity for locations, read from Homebridge (spec,
//! "Apple Home rooms" and "Familiars").
//!
//! The address and how often to check live in the library
//! (`settings/sensors.json`); the Homebridge login lives in this computer's
//! keychain. The computer running the Hub checks every few minutes and adds
//! a line per linked sensor to `sensors/readings/<UTC day>.jsonl`. With no Hub
//! running anywhere, the open desktop app checks instead.

use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use spoolbook_core::library::{now_rfc3339, Library, RecordKind};
use spoolbook_core::store::Expect;
use spoolbook_sensors::{homebridge_sensors, normalize_url, Login, Sensor};
use tauri::{AppHandle, Manager, State};

use crate::{err, hub_record, AppState, CmdResult, KEYCHAIN_SERVICE};

const SETTINGS_ID: &str = "sensors";
const READINGS_DIR: &str = "sensors/readings/";

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct HomebridgeSettings {
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub enabled: bool,
    /// Minutes between checks.
    #[serde(default = "five")]
    pub every_min: u64,
    /// Whether a login is kept in the keychain (on the computer that saved it).
    #[serde(default)]
    pub has_login: bool,
}
fn five() -> u64 {
    5
}

fn settings_record(lib: &Library) -> Option<(Value, String, String)> {
    lib.list_records(RecordKind::Setting).ok()?.0.into_iter().find(|r| r.record.get("id").and_then(Value::as_str) == Some(SETTINGS_ID)).map(|r| (r.record, r.path, r.version))
}

pub fn homebridge_settings(lib: &Library) -> Option<HomebridgeSettings> {
    settings_record(lib).and_then(|(r, _, _)| serde_json::from_value(r.get("homebridge")?.clone()).ok())
}

fn save_homebridge(state: &AppState, hb: &HomebridgeSettings) -> CmdResult<()> {
    let lib = state.library.read().unwrap();
    let lib = lib.as_ref().ok_or("Choose a library folder first (Settings, Library).")?;
    let device = state.settings.lock().unwrap().device_id.clone();
    let (mut record, path, version) = match settings_record(lib) {
        Some((r, p, v)) => (r, Some(p), Some(v)),
        None => (json!({ "id": SETTINGS_ID }), None, None),
    };
    record["homebridge"] = serde_json::to_value(hb).map_err(err)?;
    lib.save_record(RecordKind::Setting, record, path.as_deref(), version, &device).map_err(err)?;
    Ok(())
}

fn keychain(library_id: &str) -> CmdResult<keyring::Entry> {
    keyring::Entry::new(KEYCHAIN_SERVICE, &format!("homebridge-{library_id}")).map_err(|e| format!("Keychain: {e}"))
}

fn stored_login(library_id: &str) -> Option<Login> {
    let secret = keychain(library_id).ok()?.get_password().ok()?;
    serde_json::from_str(&secret).ok()
}

fn library_id(state: &AppState) -> CmdResult<String> {
    state.library.read().unwrap().as_ref().map(|l| l.info.id.clone()).ok_or_else(|| "Choose a library folder first (Settings, Library).".into())
}

#[derive(Serialize)]
pub struct HomebridgeStatus {
    settings: Option<HomebridgeSettings>,
    /// Whether this computer has the login (it's in this computer's keychain).
    login_here: bool,
}

#[tauri::command]
pub fn homebridge_status(state: State<'_, AppState>) -> CmdResult<HomebridgeStatus> {
    let id = library_id(&state)?;
    let settings = state.library.read().unwrap().as_ref().and_then(homebridge_settings);
    Ok(HomebridgeStatus { settings, login_here: stored_login(&id).is_some() })
}

/// Tests the address and login, and keeps them if Homebridge answers. A blank
/// password keeps the login already in the keychain.
#[tauri::command]
pub async fn homebridge_connect(app: AppHandle, url: String, username: String, password: String, every_min: Option<u64>) -> CmdResult<Vec<Sensor>> {
    let state = app.state::<AppState>();
    let id = library_id(&state)?;
    let url = normalize_url(&url)?;
    let login = if username.trim().is_empty() {
        None
    } else if password.is_empty() {
        Some(stored_login(&id).filter(|l| l.username == username.trim()).ok_or("Type the password too.")?)
    } else {
        Some(Login { username: username.trim().to_string(), password })
    };
    let (u, l) = (url.clone(), login.clone());
    let sensors = tauri::async_runtime::spawn_blocking(move || homebridge_sensors(&u, l.as_ref())).await.map_err(err)??;
    let entry = keychain(&id)?;
    match &login {
        Some(l) => entry.set_password(&serde_json::to_string(l).map_err(err)?).map_err(|e| format!("Keychain: {e}"))?,
        None => {
            let _ = entry.delete_credential();
        }
    }
    save_homebridge(&state, &HomebridgeSettings { url, enabled: true, every_min: every_min.unwrap_or(5).clamp(1, 240), has_login: login.is_some() })?;
    *state.sensor_poll.lock().unwrap() = None;
    Ok(sensors)
}

/// Stops checking Homebridge and forgets the login on this computer.
#[tauri::command]
pub fn homebridge_disconnect(state: State<'_, AppState>) -> CmdResult<()> {
    let id = library_id(&state)?;
    if let Ok(e) = keychain(&id) {
        let _ = e.delete_credential();
    }
    let hb = state.library.read().unwrap().as_ref().and_then(homebridge_settings).unwrap_or_default();
    save_homebridge(&state, &HomebridgeSettings { enabled: false, has_login: false, ..hb })
}

/// The sensors Homebridge has now, for linking them to locations.
#[tauri::command]
pub async fn sensor_list(app: AppHandle) -> CmdResult<Vec<Sensor>> {
    let state = app.state::<AppState>();
    let id = library_id(&state)?;
    let hb = state.library.read().unwrap().as_ref().and_then(homebridge_settings).filter(|h| !h.url.is_empty()).ok_or("Connect Homebridge first (Settings).")?;
    let login = stored_login(&id);
    if hb.has_login && login.is_none() {
        return Err("This computer doesn't have the Homebridge login. Type it under Settings, Homebridge.".into());
    }
    tauri::async_runtime::spawn_blocking(move || homebridge_sensors(&hb.url, login.as_ref())).await.map_err(err)?
}

/// One saved reading.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Reading {
    /// UTC time.
    pub t: String,
    /// The sensor's id.
    pub id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub c: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rh: Option<f64>,
}

/// Readings from the last `days` days (at most 31), oldest first.
pub fn readings_now(state: &AppState, days: u32) -> CmdResult<Vec<Reading>> {
    let lib = state.library.read().unwrap();
    let lib = lib.as_ref().ok_or("Choose a library folder first (Settings, Library).")?;
    let days = days.clamp(1, 31) as i64;
    let since = spoolbook_core::library::rfc3339(unix_now() - days * 86_400);
    let first_day = &since[..10];
    let mut out = Vec::new();
    for e in lib.store().list(READINGS_DIR).map_err(err)? {
        let day = e.path.trim_start_matches(READINGS_DIR).trim_end_matches(".jsonl");
        if day < first_day {
            continue;
        }
        let Some(bytes) = lib.store().read(&e.path).map_err(err)? else { continue };
        for line in String::from_utf8_lossy(&bytes).lines() {
            if let Ok(r) = serde_json::from_str::<Reading>(line) {
                if r.t.as_str() >= since.as_str() {
                    out.push(r);
                }
            }
        }
    }
    out.sort_by(|a, b| a.t.cmp(&b.t));
    Ok(out)
}

#[tauri::command]
pub fn sensor_readings(state: State<'_, AppState>, days: Option<u32>) -> CmdResult<Vec<Reading>> {
    readings_now(&state, days.unwrap_or(7))
}

fn unix_now() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

/// Sensor ids linked to a location (`place.sensor.id`).
fn linked(lib: &Library) -> Vec<String> {
    let mut ids: Vec<String> = lib
        .list_records(RecordKind::Place)
        .map(|(recs, _)| recs.into_iter().filter_map(|r| r.record.pointer("/sensor/id").and_then(Value::as_str).map(String::from)).collect())
        .unwrap_or_default();
    ids.sort();
    ids.dedup();
    ids
}

/// Whether this computer should do the checking: it runs the Hub, or no Hub runs anywhere.
fn my_turn(state: &AppState, lib: &Library) -> bool {
    if state.hub.lock().unwrap().is_some() {
        return true;
    }
    !hub_record(lib).map(|h| h.get("running").and_then(Value::as_bool) == Some(true)).unwrap_or(false)
}

/// Checks Homebridge once, if it's time, and saves readings for linked sensors.
fn poll_once(app: &AppHandle) {
    let state = app.state::<AppState>();
    let job = {
        let lib = state.library.read().unwrap();
        let Some(lib) = lib.as_ref() else { return };
        let Some(hb) = homebridge_settings(lib).filter(|h| h.enabled && !h.url.is_empty()) else { return };
        if !my_turn(&state, lib) {
            return;
        }
        let due = state.sensor_poll.lock().unwrap().map(|t| t.elapsed() >= Duration::from_secs(hb.every_min * 60)).unwrap_or(true);
        let ids = linked(lib);
        if !due || ids.is_empty() {
            return;
        }
        let login = stored_login(&lib.info.id);
        if hb.has_login && login.is_none() {
            return;
        }
        (hb, login, ids)
    };
    *state.sensor_poll.lock().unwrap() = Some(Instant::now());
    let (hb, login, ids) = job;
    let sensors = match homebridge_sensors(&hb.url, login.as_ref()) {
        Ok(s) => s,
        Err(e) => {
            *state.sensor_error.lock().unwrap() = Some(e);
            return;
        }
    };
    *state.sensor_error.lock().unwrap() = None;
    let t = now_rfc3339();
    let readings: Vec<Reading> = sensors
        .iter()
        .filter(|s| ids.contains(&s.id))
        .map(|s| Reading { t: t.clone(), id: s.id.clone(), c: s.temperature_c, rh: s.humidity_pct })
        .collect();
    let lines: String = readings
        .iter()
        .filter_map(|r| serde_json::to_string(r).ok())
        .map(|l| l + "\n")
        .collect();
    if lines.is_empty() {
        return;
    }
    {
        let lib = state.library.read().unwrap();
        let Some(lib) = lib.as_ref() else { return };
        let path = format!("{READINGS_DIR}{}.jsonl", &t[..10]);
        let mut data = lib.store().read(&path).ok().flatten().unwrap_or_default();
        data.extend_from_slice(lines.as_bytes());
        if let Err(e) = lib.store().write(&path, &data, Expect::Any) {
            *state.sensor_error.lock().unwrap() = Some(format!("Couldn't save readings: {e}"));
        }
    }
    crate::notifications::check_sensor_readings(&state, &readings);
}

/// Starts the background check, once a minute.
pub fn start_polling(app: AppHandle) {
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_secs(20));
        poll_once(&app);
        std::thread::sleep(Duration::from_secs(40));
    });
}

#[tauri::command]
pub fn sensor_error(state: State<'_, AppState>) -> Option<String> {
    state.sensor_error.lock().unwrap().clone()
}

// ---- Familiars: helpers near the printers that report through the Hub ----

const FAMILIARS_DIR: &str = "sensors/familiars/";

/// What a Familiar last reported, kept in the library so every computer and
/// phone can see it (`sensors/familiars/<device id>.json`).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FamiliarReport {
    /// The Hub's id for the paired Familiar.
    pub id: String,
    pub name: String,
    /// When it last reported (UTC).
    pub t: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    /// "macos", "windows", "linux".
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub os: Option<String>,
    /// Abilities that are on, e.g. "apple-home", "bluetooth".
    #[serde(default)]
    pub modules: Vec<String>,
    #[serde(default)]
    pub sensors: Vec<Sensor>,
    /// Printers it saw on its network ("network" ability on).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub printers: Option<Vec<spoolbook_discovery::Find>>,
    /// Problems it wants shown, e.g. "Home access was turned off".
    #[serde(default)]
    pub notes: Vec<String>,
}

fn clean_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 120 && id.chars().all(|c| c.is_ascii_alphanumeric() || "-_:.".contains(c))
}

/// A report from a paired Familiar, through the Hub. The Hub adds `_device`
/// (who it is); the rest comes from the Familiar and is checked here.
pub fn familiar_report(state: &AppState, args: Value) -> CmdResult<Value> {
    #[derive(Deserialize)]
    struct Dev {
        id: String,
        name: String,
        kind: Option<String>,
    }
    #[derive(Deserialize)]
    struct Args {
        #[serde(rename = "_device")]
        device: Dev,
        #[serde(default)]
        version: Option<String>,
        #[serde(default)]
        os: Option<String>,
        #[serde(default)]
        modules: Vec<String>,
        #[serde(default)]
        sensors: Vec<Sensor>,
        #[serde(default)]
        notes: Vec<String>,
        #[serde(default)]
        printers: Option<Vec<spoolbook_discovery::Find>>,
    }
    let a: Args = serde_json::from_value(args).map_err(|e| format!("Bad report: {e}"))?;
    if a.device.kind.as_deref() != Some("familiar") || !clean_id(&a.device.id) {
        return Err("Only a paired Familiar can report.".into());
    }
    let short = |s: String, n: usize| s.chars().take(n).collect::<String>();
    let sensors: Vec<Sensor> = a
        .sensors
        .into_iter()
        .filter(|s| clean_id(&s.id) && !s.id.starts_with("homebridge:"))
        .take(200)
        .map(|s| Sensor {
            name: short(s.name, 80),
            maker: s.maker.map(|m| short(m, 60)),
            model: s.model.map(|m| short(m, 60)),
            temperature_c: s.temperature_c.filter(|c| c.is_finite() && (-60.0..=120.0).contains(c)),
            humidity_pct: s.humidity_pct.filter(|h| h.is_finite() && (0.0..=100.0).contains(h)),
            ..s
        })
        .collect();
    let t = now_rfc3339();
    let report = FamiliarReport {
        id: a.device.id.clone(),
        name: a.device.name,
        t: t.clone(),
        version: a.version.map(|v| short(v, 30)),
        os: a.os.map(|v| short(v, 20)),
        modules: a.modules.into_iter().take(20).map(|m| short(m, 30)).collect(),
        sensors,
        printers: a.printers.map(crate::network::clean_finds),
        notes: a.notes.into_iter().take(10).map(|n| short(n, 300)).collect(),
    };
    let (readings, every, linked_count) = {
        let lib_guard = state.library.read().unwrap();
        let lib = lib_guard.as_ref().ok_or("The Hub has no library open.")?;
        let json = serde_json::to_vec_pretty(&report).map_err(err)?;
        lib.store().write(&format!("{FAMILIARS_DIR}{}.json", report.id), &json, Expect::Any).map_err(err)?;
        // Readings for the sensors linked to a location, like Homebridge's.
        let ids = linked(lib);
        let readings: Vec<Reading> = report
            .sensors
            .iter()
            .filter(|s| ids.contains(&s.id) && (s.temperature_c.is_some() || s.humidity_pct.is_some()))
            .map(|s| Reading { t: t.clone(), id: s.id.clone(), c: s.temperature_c, rh: s.humidity_pct })
            .collect();
        let lines: String = readings
            .iter()
            .filter_map(|r| serde_json::to_string(r).ok())
            .map(|l| l + "\n")
            .collect();
        if !lines.is_empty() {
            let path = format!("{READINGS_DIR}{}.jsonl", &t[..10]);
            let mut data = lib.store().read(&path).ok().flatten().unwrap_or_default();
            data.extend_from_slice(lines.as_bytes());
            lib.store().write(&path, &data, Expect::Any).map_err(err)?;
        }
        // How often to report: the Homebridge setting, else every 5 minutes.
        let every = homebridge_settings(lib).map(|h| h.every_min).unwrap_or(5);
        let linked_count = report.sensors.iter().filter(|s| ids.contains(&s.id)).count();
        (readings, every, linked_count)
    };
    if !readings.is_empty() {
        crate::notifications::check_sensor_readings(state, &readings);
    }
    Ok(json!({ "ok": true, "every_min": every, "linked": linked_count }))
}

pub fn familiars_now(state: &AppState) -> CmdResult<Vec<FamiliarReport>> {
    let lib = state.library.read().unwrap();
    let lib = lib.as_ref().ok_or("Choose a library folder first (Settings, Library).")?;
    let mut out = Vec::new();
    for e in lib.store().list(FAMILIARS_DIR).map_err(err)? {
        if !e.path.ends_with(".json") {
            continue;
        }
        if let Some(bytes) = lib.store().read(&e.path).map_err(err)? {
            if let Ok(r) = serde_json::from_slice::<FamiliarReport>(&bytes) {
                out.push(r);
            }
        }
    }
    out.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    Ok(out)
}

/// The Familiars that have reported, with their sensors.
#[tauri::command]
pub fn familiar_list(state: State<'_, AppState>) -> CmdResult<Vec<FamiliarReport>> {
    familiars_now(&state)
}

/// Forgets a Familiar's last report (after it's been unpaired).
#[tauri::command]
pub fn familiar_forget(state: State<'_, AppState>, id: String) -> CmdResult<()> {
    if !clean_id(&id) {
        return Err("Unknown Familiar.".into());
    }
    let lib = state.library.read().unwrap();
    let lib = lib.as_ref().ok_or("Choose a library folder first (Settings, Library).")?;
    lib.store().remove(&format!("{FAMILIARS_DIR}{id}.json"), Expect::Any).map_err(err)
}
