//! Passive Bluetooth Low Energy (BLE) hygrometer listening (desktop-only).
//!
//! Whether this computer listens is a per-computer setting
//! (`settings.ble_listening`, off by default — never synced in the library).
//! Added sensors live in the library (`settings/sensors.json` under
//! `"ble_sensors"`) with `ble:`-prefixed IDs so they never collide with
//! Homebridge or Familiar IDs, and their readings are appended to
//! `sensors/readings/<UTC day>.jsonl` so other computers and phones see them.

use std::collections::BTreeMap;
use std::sync::{Condvar, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use chrono::DateTime;
use serde::{Deserialize, Serialize};
use serde_json::json;
use spoolbook_core::library::{rfc3339, Library, RecordKind};
use spoolbook_core::store::Expect;
use spoolbook_sensors::ble::BleReading;
use spoolbook_sensors::scan::{self, Heard, ScanHandle};
use tauri::{AppHandle, Manager, State};

use crate::sensors::{settings_record, Reading, READINGS_DIR, SETTINGS_ID};
use crate::{err, save_settings, AppState, CmdResult};

const BLE_PREFIX: &str = "ble:";
/// How long a heard sensor stays visible in the "Heard nearby" list.
const HEARD_WINDOW: Duration = Duration::from_secs(10 * 60);
/// Minimum interval between persisted readings for the same sensor unless RH jumps.
const SAVE_INTERVAL_SECS: i64 = 5 * 60;
/// Relative-humidity delta (percentage points) that bypasses the 5-minute throttle.
const RH_JUMP_POINTS: f64 = 2.0;
/// Backoff range when restarting the BLE scanner after an error.
const BACKOFF_MIN: Duration = Duration::from_secs(30);
const BACKOFF_MAX: Duration = Duration::from_secs(5 * 60);
/// Poll cadence of the supervisor thread while idle or monitoring a live scan.
const SUPERVISOR_TICK: Duration = Duration::from_secs(2);

/// An added BLE sensor stored in the library (`settings/sensors.json` -> `ble_sensors`).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct BleSensorRecord {
    /// Always prefixed with `ble:`.
    pub id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_battery_pct: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_heard: Option<String>,
}

/// Per-computer BLE listening status.
#[derive(Debug, Clone, Serialize)]
pub struct BleSettings {
    pub listening: bool,
    pub running: bool,
    pub error: Option<String>,
}

/// A BLE hygrometer heard in the last 10 minutes on this computer.
#[derive(Debug, Clone, Serialize)]
pub struct BleHeardSensor {
    /// Always prefixed with `ble:`.
    pub id: String,
    pub name: Option<String>,
    pub model: String,
    pub temp_c: Option<f64>,
    pub rh: Option<f64>,
    pub battery_pct: Option<u8>,
    pub rssi: Option<i16>,
    /// UTC RFC3339 timestamp when last heard.
    pub last_heard: String,
    pub added: bool,
}

/// Response for `ble_heard`: this computer's status, recently heard sensors, and library-added sensors.
#[derive(Debug, Clone, Serialize)]
pub struct BleHeardResponse {
    pub listening: bool,
    pub running: bool,
    pub error: Option<String>,
    pub heard: Vec<BleHeardSensor>,
    pub added: Vec<BleSensorRecord>,
}

#[derive(Debug, Clone)]
struct HeardEntry {
    id: String,
    name: Option<String>,
    model: String,
    temp_c: Option<f64>,
    rh: Option<f64>,
    battery_pct: Option<u8>,
    rssi: Option<i16>,
    at: SystemTime,
    last_heard: String,
}

#[derive(Default)]
struct BleInner {
    stop_all: bool,
    running: bool,
    error: Option<String>,
    heard: BTreeMap<String, HeardEntry>,
}

/// Manages passive BLE scanning and the 10-minute rolling cache of heard sensors.
pub(crate) struct BleManager {
    inner: Mutex<BleInner>,
    wake: Condvar,
}

impl BleManager {
    pub(crate) fn new() -> Self {
        Self {
            inner: Mutex::new(BleInner::default()),
            wake: Condvar::new(),
        }
    }

    pub(crate) fn notify(&self) {
        self.wake.notify_all();
    }

    pub(crate) fn request_stop(&self) {
        let mut inner = self.inner.lock().unwrap();
        inner.stop_all = true;
        inner.running = false;
        self.wake.notify_all();
    }

    fn record_heard(&self, id: String, name: Option<String>, reading: &BleReading, rssi: Option<i16>, at: SystemTime) -> HeardEntry {
        let entry = HeardEntry {
            id: id.clone(),
            name,
            model: reading.model.to_string(),
            temp_c: reading.temp_c.map(round2),
            rh: reading.rh.map(round2),
            battery_pct: reading.battery_pct,
            rssi,
            at,
            last_heard: system_time_rfc3339(at),
        };
        let mut inner = self.inner.lock().unwrap();
        inner.heard.insert(id, entry.clone());
        prune_heard_locked(&mut inner.heard, at);
        entry
    }

    fn heard_recent(&self, now: SystemTime, added_ids: &[String]) -> Vec<BleHeardSensor> {
        let mut inner = self.inner.lock().unwrap();
        prune_heard_locked(&mut inner.heard, now);
        let mut list: Vec<BleHeardSensor> = inner
            .heard
            .values()
            .map(|e| BleHeardSensor {
                id: e.id.clone(),
                name: e.name.clone(),
                model: e.model.clone(),
                temp_c: e.temp_c,
                rh: e.rh,
                battery_pct: e.battery_pct,
                rssi: e.rssi,
                last_heard: e.last_heard.clone(),
                added: added_ids.iter().any(|a| a == &e.id),
            })
            .collect();
        // Most recently heard first, then by name/id for deterministic order.
        list.sort_by(|a, b| b.last_heard.cmp(&a.last_heard).then_with(|| a.id.cmp(&b.id)));
        list
    }

    fn get_heard(&self, id: &str) -> Option<HeardEntry> {
        self.inner.lock().unwrap().heard.get(id).cloned()
    }
}

fn round2(v: f32) -> f64 {
    ((v as f64) * 100.0).round() / 100.0
}

fn system_time_secs(t: SystemTime) -> i64 {
    t.duration_since(UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

fn system_time_rfc3339(t: SystemTime) -> String {
    rfc3339(system_time_secs(t))
}

fn parse_rfc3339_secs(s: &str) -> Option<i64> {
    DateTime::parse_from_rfc3339(s).ok().map(|dt| dt.timestamp())
}

fn prune_heard_locked(map: &mut BTreeMap<String, HeardEntry>, now: SystemTime) {
    map.retain(|_, e| now.duration_since(e.at).map(|d| d <= HEARD_WINDOW).unwrap_or(true));
}

pub(crate) fn normalize_ble_id(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.starts_with(BLE_PREFIX) {
        trimmed.to_string()
    } else {
        format!("{BLE_PREFIX}{trimmed}")
    }
}

fn valid_ble_id(id: &str) -> bool {
    let Some(rest) = id.strip_prefix(BLE_PREFIX) else {
        return false;
    };
    !rest.is_empty()
        && id.len() <= 120
        && rest
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "-_:.".contains(c))
}

/// Reads added BLE sensors from the library's `settings/sensors.json`.
pub(crate) fn added_sensors(lib: &Library) -> Vec<BleSensorRecord> {
    settings_record(lib)
        .and_then(|(r, _, _)| r.get("ble_sensors").cloned())
        .and_then(|v| serde_json::from_value::<Vec<BleSensorRecord>>(v).ok())
        .unwrap_or_default()
}

fn save_added_sensors(lib: &Library, device_id: &str, list: &[BleSensorRecord]) -> CmdResult<()> {
    let (mut record, path, version) = match settings_record(lib) {
        Some((r, p, v)) => (r, Some(p), Some(v)),
        None => (json!({ "id": SETTINGS_ID }), None, None),
    };
    record["ble_sensors"] = serde_json::to_value(list).map_err(err)?;
    lib.save_record(RecordKind::Setting, record, path.as_deref(), version, device_id)
        .map_err(err)?;
    Ok(())
}

/// Reads the most recent saved `Reading` for `sensor_id` from today's daily jsonl
/// (falling back to yesterday's UTC day if today's file has no entry for this sensor).
fn last_saved_reading(lib: &Library, sensor_id: &str, now_secs: i64) -> Option<Reading> {
    let today = rfc3339(now_secs);
    let yesterday = rfc3339(now_secs - 86_400);
    for day in [&today[..10], &yesterday[..10]] {
        let path = format!("{READINGS_DIR}{day}.jsonl");
        let Ok(Some(bytes)) = lib.store().read(&path) else {
            continue;
        };
        let mut latest: Option<Reading> = None;
        for line in String::from_utf8_lossy(&bytes).lines() {
            if let Ok(r) = serde_json::from_str::<Reading>(line) {
                if r.id == sensor_id {
                    let is_newer = latest.as_ref().map(|prev| r.t >= prev.t).unwrap_or(true);
                    if is_newer {
                        latest = Some(r);
                    }
                }
            }
        }
        if latest.is_some() {
            return latest;
        }
    }
    None
}

/// Decides whether a new reading should be persisted given the last saved reading
/// in the library (written by this computer or another listening computer).
///
/// Saves at most once every 5 minutes, OR sooner if RH moves by >= 2 points.
fn should_save_reading(last: Option<&Reading>, now_secs: i64, new_rh: Option<f64>) -> bool {
    let Some(prev) = last else {
        return true;
    };
    if let Some(prev_secs) = parse_rfc3339_secs(&prev.t) {
        if now_secs - prev_secs >= SAVE_INTERVAL_SECS {
            return true;
        }
    } else {
        return true;
    }
    if let (Some(prev_rh), Some(cur_rh)) = (prev.rh, new_rh) {
        if (cur_rh - prev_rh).abs() >= RH_JUMP_POINTS {
            return true;
        }
    }
    false
}

/// Processes one decoded advertisement: updates the 10-minute cache and, if the
/// sensor has been added to the library, persists readings (throttled and
/// multi-computer safe) and updates battery % / last_heard on the sensor record.
fn handle_heard(state: &AppState, heard: Heard) {
    let Some(reading) = heard.reading else {
        return;
    };
    let id = normalize_ble_id(&heard.id);
    if !valid_ble_id(&id) {
        return;
    }
    let entry = state
        .ble
        .record_heard(id.clone(), heard.name, &reading, heard.rssi, heard.at);
    let _ = persist_if_added(state, &entry);
}

fn persist_if_added(state: &AppState, entry: &HeardEntry) -> CmdResult<bool> {
    let lib_guard = state.library.read().unwrap();
    let Some(lib) = lib_guard.as_ref() else {
        return Ok(false);
    };
    let mut list = added_sensors(lib);
    let Some(idx) = list.iter().position(|s| s.id == entry.id) else {
        return Ok(false);
    };

    let now_secs = system_time_secs(entry.at);
    let mut wrote_reading = false;
    if entry.temp_c.is_some() || entry.rh.is_some() {
        let last = last_saved_reading(lib, &entry.id, now_secs);
        if should_save_reading(last.as_ref(), now_secs, entry.rh) {
            let line = serde_json::to_string(&Reading {
                t: entry.last_heard.clone(),
                id: entry.id.clone(),
                c: entry.temp_c,
                rh: entry.rh,
            })
            .map_err(err)?
                + "\n";
            let path = format!("{READINGS_DIR}{}.jsonl", &entry.last_heard[..10]);
            let mut data = lib.store().read(&path).ok().flatten().unwrap_or_default();
            data.extend_from_slice(line.as_bytes());
            lib.store().write(&path, &data, Expect::Any).map_err(err)?;
            wrote_reading = true;
        }
    }

    // Update battery % / model / last_heard in settings/sensors.json only when
    // battery or model changed, or when a throttled reading was just written
    // (avoiding constant writes on every BLE advertisement packet).
    let rec = &mut list[idx];
    let battery_changed = entry.battery_pct.is_some() && rec.last_battery_pct != entry.battery_pct;
    let model_missing = rec.model.is_none();
    if wrote_reading || battery_changed || model_missing {
        if let Some(b) = entry.battery_pct {
            rec.last_battery_pct = Some(b);
        }
        if rec.model.is_none() {
            rec.model = Some(entry.model.clone());
        }
        rec.last_heard = Some(entry.last_heard.clone());
        let device = state.settings.lock().unwrap().device_id.clone();
        let _ = save_added_sensors(lib, &device, &list);
    }

    Ok(wrote_reading)
}

fn should_scan(state: &AppState) -> bool {
    let listening = state.settings.lock().unwrap().ble_listening;
    if !listening {
        return false;
    }
    state.library.read().unwrap().is_some()
}

/// Starts the background BLE supervisor thread.
///
/// The scanner itself is NEVER started until both `settings.ble_listening` is
/// `true` AND a library is open, so app launch never touches Bluetooth when
/// listening is off.
pub fn start(app: AppHandle) {
    std::thread::spawn(move || {
        let mut handle: Option<ScanHandle> = None;
        let mut backoff = BACKOFF_MIN;

        loop {
            let state = app.state::<AppState>();
            let stop_all = state.ble.inner.lock().unwrap().stop_all;
            if stop_all {
                if let Some(h) = handle.take() {
                    h.stop();
                }
                break;
            }

            let want = should_scan(&state);
            if !want {
                if let Some(h) = handle.take() {
                    h.stop();
                }
                {
                    let mut inner = state.ble.inner.lock().unwrap();
                    inner.running = false;
                    inner.error = None;
                    let _ = state.ble.wake.wait_timeout(inner, SUPERVISOR_TICK);
                }
                backoff = BACKOFF_MIN;
                continue;
            }

            // Want to scan and no active handle yet: start one.
            if handle.is_none() {
                let app_cb = app.clone();
                match scan::start_background(move |heard| {
                    handle_heard(&app_cb.state::<AppState>(), heard);
                }) {
                    Ok(h) => {
                        {
                            let mut inner = state.ble.inner.lock().unwrap();
                            inner.running = true;
                            inner.error = None;
                        }
                        backoff = BACKOFF_MIN;
                        handle = Some(h);
                    }
                    Err(e) => {
                        let wait_for = backoff;
                        backoff = (backoff * 2).min(BACKOFF_MAX);
                        let mut inner = state.ble.inner.lock().unwrap();
                        inner.running = false;
                        inner.error = Some(e);
                        let _ = state.ble.wake.wait_timeout(inner, wait_for);
                        continue;
                    }
                }
            }

            // Monitor active scanner handle.
            if let Some(h) = handle.as_ref() {
                if !h.is_running() || h.last_error().is_some() {
                    let err_msg = h
                        .last_error()
                        .unwrap_or_else(|| "Bluetooth scanning stopped unexpectedly.".into());
                    if let Some(old) = handle.take() {
                        old.stop();
                    }
                    let wait_for = backoff;
                    backoff = (backoff * 2).min(BACKOFF_MAX);
                    let mut inner = state.ble.inner.lock().unwrap();
                    inner.running = false;
                    inner.error = Some(err_msg);
                    let _ = state.ble.wake.wait_timeout(inner, wait_for);
                    continue;
                }
            }

            let mut inner = state.ble.inner.lock().unwrap();
            prune_heard_locked(&mut inner.heard, SystemTime::now());
            let _ = state.ble.wake.wait_timeout(inner, SUPERVISOR_TICK);
        }
    });
}

/// Stops the background BLE supervisor cleanly on app exit.
pub fn stop(state: &AppState) {
    state.ble.request_stop();
}

// ---- Tauri commands (desktop-only; not exposed on the Hub) ----

fn ble_settings_now(state: &AppState) -> BleSettings {
    let listening = state.settings.lock().unwrap().ble_listening;
    let inner = state.ble.inner.lock().unwrap();
    BleSettings {
        listening,
        running: inner.running,
        error: inner.error.clone(),
    }
}

#[tauri::command]
pub fn ble_settings(state: State<'_, AppState>) -> BleSettings {
    ble_settings_now(&state)
}

#[tauri::command]
pub fn ble_set_listening(state: State<'_, AppState>, enabled: bool) -> CmdResult<BleSettings> {
    let updated = {
        let mut s = state.settings.lock().unwrap();
        s.ble_listening = enabled;
        s.clone()
    };
    save_settings(&state, &updated)?;
    if !enabled {
        let mut inner = state.ble.inner.lock().unwrap();
        inner.error = None;
    }
    state.ble.notify();
    Ok(ble_settings_now(&state))
}

#[tauri::command]
pub fn ble_heard(state: State<'_, AppState>) -> CmdResult<BleHeardResponse> {
    ble_heard_now(&state)
}

fn ble_heard_now(state: &AppState) -> CmdResult<BleHeardResponse> {
    let added = {
        let lib = state.library.read().unwrap();
        lib.as_ref().map(added_sensors).unwrap_or_default()
    };
    let added_ids: Vec<String> = added.iter().map(|s| s.id.clone()).collect();
    let heard = state.ble.heard_recent(SystemTime::now(), &added_ids);
    let st = ble_settings_now(state);
    Ok(BleHeardResponse {
        listening: st.listening,
        running: st.running,
        error: st.error,
        heard,
        added,
    })
}

#[tauri::command]
pub fn ble_sensor_add(
    state: State<'_, AppState>,
    id: String,
    name: String,
    model: Option<String>,
) -> CmdResult<BleSensorRecord> {
    ble_sensor_add_now(&state, id, name, model)
}

fn ble_sensor_add_now(
    state: &AppState,
    id: String,
    name: String,
    model: Option<String>,
) -> CmdResult<BleSensorRecord> {
    let id = normalize_ble_id(&id);
    if !valid_ble_id(&id) {
        return Err("Invalid Bluetooth sensor ID.".into());
    }
    let name = name.trim().chars().take(80).collect::<String>();
    if name.is_empty() {
        return Err("Give the sensor a name first.".into());
    }
    let cached = state.ble.get_heard(&id);
    let rec = BleSensorRecord {
        id: id.clone(),
        name,
        model: model
            .map(|m| m.trim().chars().take(60).collect::<String>())
            .filter(|m| !m.is_empty())
            .or_else(|| cached.as_ref().map(|c| c.model.clone())),
        last_battery_pct: cached.as_ref().and_then(|c| c.battery_pct),
        last_heard: cached.as_ref().map(|c| c.last_heard.clone()),
    };
    {
        let lib = state.library.read().unwrap();
        let lib = lib
            .as_ref()
            .ok_or("Choose a library folder first (Settings, Library).")?;
        let mut list = added_sensors(lib);
        if let Some(existing) = list.iter_mut().find(|s| s.id == id) {
            existing.name = rec.name.clone();
            if rec.model.is_some() {
                existing.model = rec.model.clone();
            }
            if rec.last_battery_pct.is_some() {
                existing.last_battery_pct = rec.last_battery_pct;
            }
            if rec.last_heard.is_some() {
                existing.last_heard = rec.last_heard.clone();
            }
        } else {
            list.push(rec.clone());
        }
        let device = state.settings.lock().unwrap().device_id.clone();
        save_added_sensors(lib, &device, &list)?;
    }
    // Persist the latest heard reading right away if we have one.
    if let Some(entry) = cached {
        let _ = persist_if_added(state, &entry);
    }
    Ok(rec)
}

#[tauri::command]
pub fn ble_sensor_update(
    state: State<'_, AppState>,
    id: String,
    name: String,
) -> CmdResult<BleSensorRecord> {
    ble_sensor_update_now(&state, id, name)
}

fn ble_sensor_update_now(state: &AppState, id: String, name: String) -> CmdResult<BleSensorRecord> {
    let id = normalize_ble_id(&id);
    if !valid_ble_id(&id) {
        return Err("Invalid Bluetooth sensor ID.".into());
    }
    let name = name.trim().chars().take(80).collect::<String>();
    if name.is_empty() {
        return Err("Give the sensor a name first.".into());
    }
    let lib = state.library.read().unwrap();
    let lib = lib
        .as_ref()
        .ok_or("Choose a library folder first (Settings, Library).")?;
    let mut list = added_sensors(lib);
    let rec = list
        .iter_mut()
        .find(|s| s.id == id)
        .ok_or("That Bluetooth sensor isn't in your library.")?;
    rec.name = name;
    let out = rec.clone();
    let device = state.settings.lock().unwrap().device_id.clone();
    save_added_sensors(lib, &device, &list)?;
    Ok(out)
}

#[tauri::command]
pub fn ble_sensor_forget(state: State<'_, AppState>, id: String) -> CmdResult<()> {
    ble_sensor_forget_now(&state, id)
}

fn ble_sensor_forget_now(state: &AppState, id: String) -> CmdResult<()> {
    let id = normalize_ble_id(&id);
    if !valid_ble_id(&id) {
        return Err("Invalid Bluetooth sensor ID.".into());
    }
    let lib = state.library.read().unwrap();
    let lib = lib
        .as_ref()
        .ok_or("Choose a library folder first (Settings, Library).")?;
    let mut list = added_sensors(lib);
    let before = list.len();
    list.retain(|s| s.id != id);
    if list.len() != before {
        let device = state.settings.lock().unwrap().device_id.clone();
        save_added_sensors(lib, &device, &list)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use spoolbook_core::store::FolderStore;
    use spoolbook_sensors::ble::BleDecode;
    use spoolbook_sensors::scan::RawAdvert;

    fn test_state() -> (tempfile::TempDir, AppState) {
        let dir = tempfile::tempdir().unwrap();
        let lib_dir = dir.path().join("library");
        std::fs::create_dir_all(&lib_dir).unwrap();
        let lib = Library::open_or_create(Box::new(FolderStore::new(&lib_dir)), "Test").unwrap();
        let state = AppState::for_test(lib, dir.path().to_path_buf());
        (dir, state)
    }

    fn sample_heard(id: &str, name: &str, temp_c: f32, rh: f32, battery: Option<u8>, at: SystemTime) -> Heard {
        let reading = BleReading {
            model: "Govee H5074",
            temp_c: Some(temp_c),
            rh: Some(rh),
            battery_pct: battery,
        };
        Heard {
            id: id.into(),
            name: Some(name.into()),
            rssi: Some(-62),
            reading: Some(reading.clone()),
            raw: RawAdvert {
                decode: BleDecode::Reading(reading),
                service_data: Vec::new(),
                manufacturer_data: Vec::new(),
            },
            at,
        }
    }

    #[test]
    fn listening_defaults_to_off() {
        let (_dir, state) = test_state();
        assert!(!state.settings.lock().unwrap().ble_listening);
        assert!(!should_scan(&state));
    }

    #[test]
    fn ble_id_always_prefixed_and_never_collides() {
        assert_eq!(normalize_ble_id("A4:C1:38:11:22:33"), "ble:A4:C1:38:11:22:33");
        assert_eq!(normalize_ble_id("ble:A4:C1:38:11:22:33"), "ble:A4:C1:38:11:22:33");
        assert!(valid_ble_id("ble:A4:C1:38:11:22:33"));
        assert!(!valid_ble_id("homebridge:abc"));
        assert!(!valid_ble_id("ble:"));
    }

    #[test]
    fn heard_cache_prunes_after_ten_minutes() {
        let (_dir, state) = test_state();
        let now = SystemTime::now();
        let old = now - Duration::from_secs(11 * 60);
        let recent = now - Duration::from_secs(2 * 60);

        handle_heard(&state, sample_heard("OLD-1", "Old Sensor", 21.0, 40.0, Some(80), old));
        handle_heard(&state, sample_heard("NEW-1", "Govee_H5074_C0A6", 23.5, 42.0, Some(90), recent));

        let resp = ble_heard_now(&state).unwrap();
        assert_eq!(resp.heard.len(), 1);
        assert_eq!(resp.heard[0].id, "ble:NEW-1");
        assert!(!resp.heard[0].added);
    }

    #[test]
    fn only_added_sensors_persist_readings_and_throttle_works() {
        let (_dir, state) = test_state();
        let base = UNIX_EPOCH + Duration::from_secs(1_700_000_000);

        // Unadded sensor: heard in cache, but zero readings written to library.
        handle_heard(&state, sample_heard("H5074-A", "Govee_H5074_C0A6", 23.5, 40.0, Some(88), base));
        let readings = crate::sensors::readings_now(&state, 31).unwrap();
        assert!(readings.is_empty());

        // Add the sensor -> initial reading is persisted and battery saved.
        let added = ble_sensor_add_now(&state, "H5074-A".into(), "Dry Box 1".into(), None).unwrap();
        assert_eq!(added.id, "ble:H5074-A");
        assert_eq!(added.last_battery_pct, Some(88));

        // 1 minute later, small RH change (+0.5): throttled (not written).
        let t1 = base + Duration::from_secs(60);
        handle_heard(&state, sample_heard("H5074-A", "Govee_H5074_C0A6", 23.6, 40.5, Some(88), t1));

        // 2 minutes later, RH jumps by +2.1 points: written immediately!
        let t2 = base + Duration::from_secs(120);
        handle_heard(&state, sample_heard("H5074-A", "Govee_H5074_C0A6", 23.7, 42.6, Some(12), t2));

        // 4 minutes after t2 (within 5 min, small RH change): throttled.
        let t3 = t2 + Duration::from_secs(240);
        handle_heard(&state, sample_heard("H5074-A", "Govee_H5074_C0A6", 23.7, 42.9, Some(12), t3));

        // 5 minutes after t2: written!
        let t4 = t2 + Duration::from_secs(300);
        handle_heard(&state, sample_heard("H5074-A", "Govee_H5074_C0A6", 23.8, 43.0, Some(12), t4));

        // Inspect today's jsonl directly (since base timestamp is in 2023).
        let day = &system_time_rfc3339(base)[..10];
        let path = format!("{READINGS_DIR}{day}.jsonl");
        let lib = state.library.read().unwrap();
        let bytes = lib.as_ref().unwrap().store().read(&path).unwrap().unwrap();
        let saved: Vec<Reading> = String::from_utf8_lossy(&bytes)
            .lines()
            .map(|l| serde_json::from_str::<Reading>(l).unwrap())
            .collect();
        assert_eq!(saved.len(), 3, "expected initial + RH jump + 5-min readings, got {saved:?}");
        assert_eq!(saved[0].rh, Some(40.0));
        assert_eq!(saved[1].rh, Some(42.6));
        assert_eq!(saved[2].rh, Some(43.0));

        // Battery update was saved to settings/sensors.json.
        let list = added_sensors(lib.as_ref().unwrap());
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].last_battery_pct, Some(12));
    }

    #[test]
    fn multi_computer_dedup_checks_existing_jsonl() {
        let (_dir, state) = test_state();
        let base = UNIX_EPOCH + Duration::from_secs(1_700_000_000);
        ble_sensor_add_now(&state, "H5074-B".into(), "Box B".into(), Some("Govee H5074".into())).unwrap();

        // Simulate another computer writing a reading 60 seconds ago into the synced jsonl.
        let other_t = system_time_rfc3339(base);
        let day = &other_t[..10];
        let path = format!("{READINGS_DIR}{day}.jsonl");
        let line = serde_json::to_string(&Reading {
            t: other_t,
            id: "ble:H5074-B".into(),
            c: Some(22.0),
            rh: Some(35.0),
        })
        .unwrap()
            + "\n";
        state
            .library
            .read()
            .unwrap()
            .as_ref()
            .unwrap()
            .store()
            .write(&path, line.as_bytes(), Expect::Any)
            .unwrap();

        // This computer hears the same sensor 90 seconds later with RH 35.5 (<2 pts): must NOT double-write.
        handle_heard(
            &state,
            sample_heard("H5074-B", "Govee_H5074_B", 22.1, 35.5, Some(77), base + Duration::from_secs(90)),
        );
        let bytes = state
            .library
            .read()
            .unwrap()
            .as_ref()
            .unwrap()
            .store()
            .read(&path)
            .unwrap()
            .unwrap();
        let text = String::from_utf8_lossy(&bytes);
        let lines: Vec<_> = text.lines().collect();
        assert_eq!(lines.len(), 1, "should not double-write within 5 minutes of another computer");
    }

    #[test]
    fn update_and_forget_round_trip() {
        let (_dir, state) = test_state();
        ble_sensor_add_now(&state, "H5075-X".into(), "Dry Box".into(), Some("Govee H5075".into())).unwrap();
        let renamed = ble_sensor_update_now(&state, "ble:H5075-X".into(), "PLA Cabinet".into()).unwrap();
        assert_eq!(renamed.name, "PLA Cabinet");

        ble_sensor_forget_now(&state, "ble:H5075-X".into()).unwrap();
        let lib = state.library.read().unwrap();
        assert!(added_sensors(lib.as_ref().unwrap()).is_empty());
    }
}
