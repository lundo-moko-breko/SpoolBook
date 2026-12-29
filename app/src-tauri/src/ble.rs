//! Passive Bluetooth Low Energy (BLE) hygrometer listening (desktop-only).
//!
//! Whether this computer listens is a per-computer setting
//! (`settings.ble_listening`, off by default — never synced in the library).
//! Added sensors live in the library (`settings/sensors.json` under
//! `"ble_sensors"`) with `ble:`-prefixed IDs so they never collide with
//! Homebridge or Familiar IDs. When the advertisement carries a stable key
//! (Govee model+suffix or Xiaomi/ATC hardware MAC), that key is used as the
//! library ID with per-computer radio IDs in `radios`; otherwise the sensor
//! falls back to `ble:<radio_id>` with `per_computer: true`. Readings are
//! appended to `sensors/readings/<UTC day>.jsonl` so other computers and
//! phones see them.

use std::collections::BTreeMap;
use std::sync::{Condvar, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use chrono::DateTime;
use serde::{Deserialize, Serialize};
use serde_json::json;
use spoolbook_core::library::{rfc3339, Library, RecordKind};
use spoolbook_core::store::Expect;
use spoolbook_sensors::ble::{short_id_from_key, stable_key, BleReading};
use spoolbook_sensors::scan::{self, Heard, ScanHandle};
use std::sync::Arc;

use tauri::State;

use crate::host::Host;
use crate::sensors::{
    record_sensor_alias, rekey_places_for_sensor, resolve_canonical_id, sensor_aliases,
    settings_record, Reading, READINGS_DIR, SETTINGS_ID,
};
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
    /// Always prefixed with `ble:` (stable key when known, else `ble:<radio_id>`).
    pub id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_battery_pct: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_heard: Option<String>,
    /// Per-computer platform radio IDs that map to this sensor: `{ <device_id>: <radio_id> }`.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub radios: BTreeMap<String, String>,
    /// True when no stable advert key was available and the sensor is keyed by a radio ID.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub per_computer: bool,
    /// Previous IDs (e.g. migrated `ble:<uuid>`) whose readings belong to this sensor.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub aliases: Vec<String>,
    /// Optional serial number printed on the sensor.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub serial: Option<String>,
    /// Optional user note (e.g. shelf, sticker color).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    /// Short human-visible ID derived from the advert (e.g. `A072`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub short_id: Option<String>,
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
    /// Canonical ID (linked sensor ID, or stable key if known, else `ble:<radio_id>`).
    pub id: String,
    /// Platform radio ID on this computer.
    pub radio_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stable_key: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub short_id: Option<String>,
    pub name: Option<String>,
    pub model: String,
    pub temp_c: Option<f64>,
    pub rh: Option<f64>,
    pub battery_pct: Option<u8>,
    pub rssi: Option<i16>,
    /// UTC RFC3339 timestamp when last heard.
    pub last_heard: String,
    pub added: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub added_id: Option<String>,
    /// Set when this unlinked radio produces the same stable key as an added sensor
    /// and cannot be auto-linked safely.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub clash_with_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub clash_with_name: Option<String>,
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
    radio_id: String,
    stable_key: Option<String>,
    short_id: Option<String>,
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
    /// Keyed by platform `radio_id` so two physical sensors sharing a stable key
    /// remain distinct and clashes are detected.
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

    #[allow(clippy::too_many_arguments)]
    fn record_heard(
        &self,
        radio_id: String,
        stable_key: Option<String>,
        short_id: Option<String>,
        name: Option<String>,
        reading: &BleReading,
        rssi: Option<i16>,
        at: SystemTime,
    ) -> HeardEntry {
        let entry = HeardEntry {
            radio_id: radio_id.clone(),
            stable_key,
            short_id,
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
        inner.heard.insert(radio_id, entry.clone());
        prune_heard_locked(&mut inner.heard, at);
        entry
    }

    /// Number of distinct recent radio IDs on this computer that produced `sk`.
    fn recent_radios_for_stable_key(&self, sk: &str, now: SystemTime) -> usize {
        let mut inner = self.inner.lock().unwrap();
        prune_heard_locked(&mut inner.heard, now);
        inner
            .heard
            .values()
            .filter(|e| e.stable_key.as_deref() == Some(sk))
            .count()
    }

    fn heard_recent(
        &self,
        now: SystemTime,
        device_id: &str,
        added: &[BleSensorRecord],
    ) -> Vec<BleHeardSensor> {
        let mut inner = self.inner.lock().unwrap();
        prune_heard_locked(&mut inner.heard, now);

        // Count how many distinct recent radios share each stable key.
        let mut sk_counts: BTreeMap<&str, usize> = BTreeMap::new();
        for e in inner.heard.values() {
            if let Some(sk) = e.stable_key.as_deref() {
                *sk_counts.entry(sk).or_insert(0) += 1;
            }
        }

        let mut list: Vec<BleHeardSensor> = inner
            .heard
            .values()
            .map(|e| {
                let legacy_id = normalize_ble_id(&e.radio_id);
                // 1. Explicitly linked to this computer's radio_id, or legacy ble:<radio_id> with no radio map yet.
                let linked_rec = added.iter().find(|rec| {
                    rec.radios.get(device_id).map(String::as_str) == Some(e.radio_id.as_str())
                        || (rec.id == legacy_id && !rec.radios.contains_key(device_id))
                });

                // 2. If not linked, check if its stable_key clashes with an added sensor.
                let clash_rec = if linked_rec.is_none() {
                    e.stable_key.as_deref().and_then(|sk| {
                        let rec = added.iter().find(|r| r.id == sk)?;
                        let radio_conflict = rec
                            .radios
                            .get(device_id)
                            .is_some_and(|r| r != &e.radio_id);
                        let local_dup = sk_counts.get(sk).copied().unwrap_or(0) >= 2;
                        if radio_conflict || local_dup {
                            Some(rec)
                        } else {
                            None
                        }
                    })
                } else {
                    None
                };

                let canonical_id = linked_rec
                    .map(|r| r.id.clone())
                    .or_else(|| e.stable_key.clone())
                    .unwrap_or(legacy_id);

                BleHeardSensor {
                    id: canonical_id,
                    radio_id: e.radio_id.clone(),
                    stable_key: e.stable_key.clone(),
                    short_id: e.short_id.clone(),
                    name: e.name.clone(),
                    model: e.model.clone(),
                    temp_c: e.temp_c,
                    rh: e.rh,
                    battery_pct: e.battery_pct,
                    rssi: e.rssi,
                    last_heard: e.last_heard.clone(),
                    added: linked_rec.is_some(),
                    added_id: linked_rec.map(|r| r.id.clone()),
                    clash_with_id: clash_rec.map(|r| r.id.clone()),
                    clash_with_name: clash_rec.map(|r| r.name.clone()),
                }
            })
            .collect();
        // Most recently heard first, then by radio_id for deterministic order.
        list.sort_by(|a, b| {
            b.last_heard
                .cmp(&a.last_heard)
                .then_with(|| a.radio_id.cmp(&b.radio_id))
        });
        list
    }

    fn get_heard_by_radio(&self, radio_id: &str) -> Option<HeardEntry> {
        self.inner.lock().unwrap().heard.get(radio_id).cloned()
    }

    fn find_heard_matching(&self, id_or_radio: &str) -> Option<HeardEntry> {
        let inner = self.inner.lock().unwrap();
        let trimmed = id_or_radio.trim();
        let stripped = trimmed.strip_prefix(BLE_PREFIX).unwrap_or(trimmed);
        if let Some(e) = inner.heard.get(stripped) {
            return Some(e.clone());
        }
        let norm = normalize_ble_id(trimmed);
        inner
            .heard
            .values()
            .find(|e| e.stable_key.as_deref() == Some(norm.as_str()))
            .cloned()
    }
}

fn round2(v: f32) -> f64 {
    ((v as f64) * 100.0).round() / 100.0
}

fn system_time_secs(t: SystemTime) -> i64 {
    t.duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

fn system_time_rfc3339(t: SystemTime) -> String {
    rfc3339(system_time_secs(t))
}

fn parse_rfc3339_secs(s: &str) -> Option<i64> {
    DateTime::parse_from_rfc3339(s).ok().map(|dt| dt.timestamp())
}

fn prune_heard_locked(map: &mut BTreeMap<String, HeardEntry>, now: SystemTime) {
    map.retain(|_, e| {
        now.duration_since(e.at)
            .map(|d| d <= HEARD_WINDOW)
            .unwrap_or(true)
    });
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

fn clean_optional_field(val: Option<String>, max_len: usize) -> Option<String> {
    val.map(|s| s.trim().chars().take(max_len).collect::<String>())
        .filter(|s| !s.is_empty())
}

/// Reads added BLE sensors from the library's `settings/sensors.json`.
pub(crate) fn added_sensors(lib: &Library) -> Vec<BleSensorRecord> {
    let mut list: Vec<BleSensorRecord> = settings_record(lib)
        .and_then(|(r, _, _)| r.get("ble_sensors").cloned())
        .and_then(|v| serde_json::from_value::<Vec<BleSensorRecord>>(v).ok())
        .unwrap_or_default();
    for rec in &mut list {
        if rec.short_id.is_none() {
            rec.short_id = short_id_from_key(&rec.id);
        }
    }
    list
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

/// Reads the most recent saved `Reading` for `sensor_id` (or any alias pointing to it)
/// from today's daily jsonl (falling back to yesterday's UTC day).
fn last_saved_reading(
    lib: &Library,
    sensor_id: &str,
    aliases: &BTreeMap<String, String>,
    now_secs: i64,
) -> Option<Reading> {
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
                let canon = if aliases.is_empty() {
                    r.id.as_str()
                } else {
                    ""
                };
                let matches = if aliases.is_empty() {
                    canon == sensor_id
                } else {
                    r.id == sensor_id || resolve_canonical_id(aliases, &r.id) == sensor_id
                };
                if matches {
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

/// Processes one decoded advertisement: derives stable key (if any), updates
/// the 10-minute cache keyed by `radio_id`, handles migration / per-computer
/// auto-linking (unless clashing), and persists readings for added sensors.
fn handle_heard(state: &AppState, heard: Heard) {
    let Some(reading) = heard.reading else {
        return;
    };
    let radio_id = heard.id.trim().to_string();
    let legacy_id = normalize_ble_id(&radio_id);
    if !valid_ble_id(&legacy_id) {
        return;
    }
    let svc_refs: Vec<(u16, &[u8])> = heard
        .raw
        .service_data
        .iter()
        .map(|(u, b)| (*u, b.as_slice()))
        .collect();
    let mfg_refs: Vec<(u16, &[u8])> = heard
        .raw
        .manufacturer_data
        .iter()
        .map(|(c, b)| (*c, b.as_slice()))
        .collect();
    let ident = stable_key(heard.name.as_deref(), &svc_refs, &mfg_refs);
    let (sk, short_id) = match ident {
        Some(i) if valid_ble_id(&i.id) => (Some(i.id), Some(i.short_id)),
        _ => (None, None),
    };
    let entry = state.ble.record_heard(
        radio_id,
        sk,
        short_id,
        heard.name,
        &reading,
        heard.rssi,
        heard.at,
    );
    let _ = persist_if_added(state, &entry);
}

fn persist_if_added(state: &AppState, entry: &HeardEntry) -> CmdResult<bool> {
    let lib_guard = state.library.read().unwrap();
    let Some(lib) = lib_guard.as_ref() else {
        return Ok(false);
    };
    let device_id = state.settings.lock().unwrap().device_id.clone();
    let mut list = added_sensors(lib);
    let legacy_id = normalize_ble_id(&entry.radio_id);

    let mut record_dirty = false;

    // 1. Direct per-computer radio mapping match.
    let mut matched_idx = list
        .iter()
        .position(|s| s.radios.get(&device_id).map(String::as_str) == Some(entry.radio_id.as_str()));

    // 2. Legacy `ble:<radio_id>` record (pre-stable-ID migration or unknown advert).
    if matched_idx.is_none() {
        if let Some(idx) = list
            .iter()
            .position(|s| s.id == legacy_id && !s.radios.contains_key(&device_id))
        {
            matched_idx = Some(idx);
        }
    }

    // Check if matched legacy record can migrate to its newly heard stable key.
    if let Some(idx) = matched_idx {
        if let Some(sk) = entry.stable_key.as_deref() {
            if list[idx].id == legacy_id && list[idx].id != sk {
                let other_has_sk = list
                    .iter()
                    .enumerate()
                    .any(|(i, s)| i != idx && s.id == sk);
                let local_clash = state.ble.recent_radios_for_stable_key(sk, entry.at) >= 2;
                if !other_has_sk && !local_clash {
                    let old_id = list[idx].id.clone();
                    list[idx].id = sk.to_string();
                    if !list[idx].aliases.contains(&old_id) {
                        list[idx].aliases.push(old_id.clone());
                    }
                    list[idx].per_computer = false;
                    list[idx].short_id = entry
                        .short_id
                        .clone()
                        .or_else(|| short_id_from_key(sk));
                    list[idx]
                        .radios
                        .insert(device_id.clone(), entry.radio_id.clone());
                    record_dirty = true;
                    save_added_sensors(lib, &device_id, &list)?;
                    let _ = record_sensor_alias(lib, &device_id, &old_id, sk);
                    let _ = rekey_places_for_sensor(lib, &device_id, &old_id, sk, None, None, None);
                }
            } else if !list[idx].radios.contains_key(&device_id) {
                list[idx]
                    .radios
                    .insert(device_id.clone(), entry.radio_id.clone());
                record_dirty = true;
            }
        } else if !list[idx].radios.contains_key(&device_id) {
            list[idx]
                .radios
                .insert(device_id.clone(), entry.radio_id.clone());
            list[idx].per_computer = true;
            record_dirty = true;
        }
    }

    // 3. Unknown radio ID on this computer whose stable key matches an added sensor -> auto-link unless clashing.
    if matched_idx.is_none() {
        if let Some(sk) = entry.stable_key.as_deref() {
            if let Some(idx) = list.iter().position(|s| s.id == sk) {
                let radio_conflict = list[idx]
                    .radios
                    .get(&device_id)
                    .is_some_and(|r| r != &entry.radio_id);
                let local_clash = state.ble.recent_radios_for_stable_key(sk, entry.at) >= 2;
                if !radio_conflict && !local_clash {
                    list[idx]
                        .radios
                        .insert(device_id.clone(), entry.radio_id.clone());
                    list[idx].per_computer = false;
                    if list[idx].short_id.is_none() {
                        list[idx].short_id = entry
                            .short_id
                            .clone()
                            .or_else(|| short_id_from_key(sk));
                    }
                    record_dirty = true;
                    matched_idx = Some(idx);
                }
            }
        }
    }

    let Some(idx) = matched_idx else {
        return Ok(false);
    };

    let sensor_id = list[idx].id.clone();
    let now_secs = system_time_secs(entry.at);
    let mut wrote_reading = false;
    if entry.temp_c.is_some() || entry.rh.is_some() {
        let aliases = sensor_aliases(lib);
        let last = last_saved_reading(lib, &sensor_id, &aliases, now_secs);
        if should_save_reading(last.as_ref(), now_secs, entry.rh) {
            let line = serde_json::to_string(&Reading {
                t: entry.last_heard.clone(),
                id: sensor_id.clone(),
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

    // Update battery % / model / last_heard / radios in settings/sensors.json only
    // when metadata changed or a throttled reading was just written.
    let rec = &mut list[idx];
    let battery_changed = entry.battery_pct.is_some() && rec.last_battery_pct != entry.battery_pct;
    let model_missing = rec.model.is_none();
    if record_dirty || wrote_reading || battery_changed || model_missing {
        if let Some(b) = entry.battery_pct {
            rec.last_battery_pct = Some(b);
        }
        if rec.model.is_none() {
            rec.model = Some(entry.model.clone());
        }
        if rec.short_id.is_none() {
            rec.short_id = entry
                .short_id
                .clone()
                .or_else(|| short_id_from_key(&rec.id));
        }
        rec.last_heard = Some(entry.last_heard.clone());
        let _ = save_added_sensors(lib, &device_id, &list);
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
pub fn start(host: Host) {
    std::thread::spawn(move || {
        let mut handle: Option<ScanHandle> = None;
        let mut backoff = BACKOFF_MIN;

        loop {
            let state = host.state();
            let stop_all = state.ble.inner.lock().unwrap().stop_all;
            if stop_all {
                if let Some(h) = handle.take() {
                    h.stop();
                }
                break;
            }

            let want = should_scan(state);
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
                let host_cb = host.clone();
                match scan::start_background(move |heard| {
                    handle_heard(host_cb.state(), heard);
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
pub fn ble_settings(state: State<'_, Arc<AppState>>) -> BleSettings {
    ble_settings_now(&state)
}

#[tauri::command]
pub fn ble_set_listening(state: State<'_, Arc<AppState>>, enabled: bool) -> CmdResult<BleSettings> {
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
pub fn ble_heard(state: State<'_, Arc<AppState>>) -> CmdResult<BleHeardResponse> {
    ble_heard_now(&state)
}

fn ble_heard_now(state: &AppState) -> CmdResult<BleHeardResponse> {
    let added = {
        let lib = state.library.read().unwrap();
        lib.as_ref().map(added_sensors).unwrap_or_default()
    };
    let device_id = state.settings.lock().unwrap().device_id.clone();
    let heard = state.ble.heard_recent(SystemTime::now(), &device_id, &added);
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
#[allow(clippy::too_many_arguments)]
pub fn ble_sensor_add(
    state: State<'_, Arc<AppState>>,
    id: String,
    name: String,
    model: Option<String>,
    radio_id: Option<String>,
    serial: Option<String>,
    note: Option<String>,
    separate: Option<bool>,
) -> CmdResult<BleSensorRecord> {
    ble_sensor_add_now(&state, id, name, model, radio_id, serial, note, separate.unwrap_or(false))
}

#[allow(clippy::too_many_arguments)]
fn ble_sensor_add_now(
    state: &AppState,
    id: String,
    name: String,
    model: Option<String>,
    radio_id: Option<String>,
    serial: Option<String>,
    note: Option<String>,
    separate: bool,
) -> CmdResult<BleSensorRecord> {
    let name = name.trim().chars().take(80).collect::<String>();
    if name.is_empty() {
        return Err("Give the sensor a name first.".into());
    }
    let cached = radio_id
        .as_deref()
        .map(str::trim)
        .filter(|r| !r.is_empty())
        .and_then(|r| state.ble.get_heard_by_radio(r))
        .or_else(|| state.ble.find_heard_matching(&id));

    let effective_radio = radio_id
        .as_deref()
        .map(str::trim)
        .filter(|r| !r.is_empty())
        .map(String::from)
        .or_else(|| cached.as_ref().map(|c| c.radio_id.clone()));

    let (canonical_id, per_computer, short_id) = if separate {
        let base_radio = effective_radio
            .as_deref()
            .unwrap_or(id.trim());
        let cid = normalize_ble_id(base_radio);
        (cid, true, cached.as_ref().and_then(|c| c.short_id.clone()))
    } else if let Some(c) = cached.as_ref() {
        if let Some(sk) = c.stable_key.clone() {
            (sk, false, c.short_id.clone())
        } else {
            (normalize_ble_id(&c.radio_id), true, None)
        }
    } else {
        let cid = normalize_ble_id(&id);
        let sid = short_id_from_key(&cid);
        (cid, sid.is_none(), sid)
    };

    if !valid_ble_id(&canonical_id) {
        return Err("Invalid Bluetooth sensor ID.".into());
    }

    let device_id = state.settings.lock().unwrap().device_id.clone();
    let mut radios = BTreeMap::new();
    if let Some(r) = effective_radio {
        radios.insert(device_id.clone(), r);
    }

    let rec = BleSensorRecord {
        id: canonical_id.clone(),
        name,
        model: clean_optional_field(model, 60).or_else(|| cached.as_ref().map(|c| c.model.clone())),
        last_battery_pct: cached.as_ref().and_then(|c| c.battery_pct),
        last_heard: cached.as_ref().map(|c| c.last_heard.clone()),
        radios,
        per_computer,
        aliases: Vec::new(),
        serial: clean_optional_field(serial, 80),
        note: clean_optional_field(note, 300),
        short_id,
    };

    let saved_rec = {
        let lib = state.library.read().unwrap();
        let lib = lib
            .as_ref()
            .ok_or("Choose a library folder first (Hub Settings › Library).")?;
        let mut list = added_sensors(lib);
        let out = if let Some(existing) = list.iter_mut().find(|s| s.id == canonical_id) {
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
            for (k, v) in &rec.radios {
                existing.radios.insert(k.clone(), v.clone());
            }
            if rec.short_id.is_some() {
                existing.short_id = rec.short_id.clone();
            }
            if rec.serial.is_some() {
                existing.serial = rec.serial.clone();
            }
            if rec.note.is_some() {
                existing.note = rec.note.clone();
            }
            existing.per_computer = rec.per_computer;
            existing.clone()
        } else {
            list.push(rec.clone());
            rec
        };
        save_added_sensors(lib, &device_id, &list)?;
        out
    };

    // Persist the latest heard reading right away if we have one.
    if let Some(entry) = cached {
        let _ = persist_if_added(state, &entry);
    }
    Ok(saved_rec)
}

#[tauri::command]
pub fn ble_sensor_link_radio(
    state: State<'_, Arc<AppState>>,
    sensor_id: String,
    radio_id: String,
) -> CmdResult<BleSensorRecord> {
    ble_sensor_link_radio_now(&state, sensor_id, radio_id)
}

fn ble_sensor_link_radio_now(
    state: &AppState,
    sensor_id: String,
    radio_id: String,
) -> CmdResult<BleSensorRecord> {
    let sensor_id = normalize_ble_id(&sensor_id);
    if !valid_ble_id(&sensor_id) {
        return Err("Invalid Bluetooth sensor ID.".into());
    }
    let radio_id = radio_id.trim().to_string();
    if radio_id.is_empty() || !valid_ble_id(&normalize_ble_id(&radio_id)) {
        return Err("Invalid radio ID.".into());
    }
    let device_id = state.settings.lock().unwrap().device_id.clone();
    let cached = state.ble.get_heard_by_radio(&radio_id);
    let out = {
        let lib = state.library.read().unwrap();
        let lib = lib
            .as_ref()
            .ok_or("Choose a library folder first (Hub Settings › Library).")?;
        let mut list = added_sensors(lib);
        // Remove this radio_id from any other sensor on this computer so it maps uniquely.
        for s in &mut list {
            if s.id != sensor_id && s.radios.get(&device_id).map(String::as_str) == Some(radio_id.as_str()) {
                s.radios.remove(&device_id);
            }
        }
        let rec = list
            .iter_mut()
            .find(|s| s.id == sensor_id)
            .ok_or("That Bluetooth sensor isn't in your library.")?;
        rec.radios.insert(device_id.clone(), radio_id.clone());
        if let Some(c) = cached.as_ref() {
            if let Some(b) = c.battery_pct {
                rec.last_battery_pct = Some(b);
            }
            rec.last_heard = Some(c.last_heard.clone());
        }
        let out = rec.clone();
        save_added_sensors(lib, &device_id, &list)?;
        out
    };
    if let Some(entry) = cached {
        let _ = persist_if_added(state, &entry);
    }
    Ok(out)
}

#[tauri::command]
pub fn ble_sensor_update(
    state: State<'_, Arc<AppState>>,
    id: String,
    name: String,
    serial: Option<String>,
    note: Option<String>,
) -> CmdResult<BleSensorRecord> {
    ble_sensor_update_now(&state, id, name, serial, note)
}

fn ble_sensor_update_now(
    state: &AppState,
    id: String,
    name: String,
    serial: Option<String>,
    note: Option<String>,
) -> CmdResult<BleSensorRecord> {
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
        .ok_or("Choose a library folder first (Hub Settings › Library).")?;
    let mut list = added_sensors(lib);
    let rec = list
        .iter_mut()
        .find(|s| s.id == id)
        .ok_or("That Bluetooth sensor isn't in your library.")?;
    rec.name = name;
    if serial.is_some() {
        rec.serial = clean_optional_field(serial, 80);
    }
    if note.is_some() {
        rec.note = clean_optional_field(note, 300);
    }
    let out = rec.clone();
    let device = state.settings.lock().unwrap().device_id.clone();
    save_added_sensors(lib, &device, &list)?;
    Ok(out)
}

#[tauri::command]
pub fn ble_sensor_forget(state: State<'_, Arc<AppState>>, id: String) -> CmdResult<()> {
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
        .ok_or("Choose a library folder first (Hub Settings › Library).")?;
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
    use serde_json::Value;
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

    fn sample_heard(
        id: &str,
        name: &str,
        temp_c: f32,
        rh: f32,
        battery: Option<u8>,
        at: SystemTime,
    ) -> Heard {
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

    fn sample_atc_heard(id: &str, mac: [u8; 6], temp_c: f32, rh: f32, at: SystemTime) -> Heard {
        let t = (temp_c * 10.0) as i16;
        let tb = t.to_be_bytes();
        let payload = vec![
            mac[0], mac[1], mac[2], mac[3], mac[4], mac[5], tb[0], tb[1], rh as u8, 85, 0x0B, 0x9A,
            0x01,
        ];
        let reading = BleReading {
            model: "ATC1441",
            temp_c: Some(temp_c),
            rh: Some(rh),
            battery_pct: Some(85),
        };
        Heard {
            id: id.into(),
            name: Some(format!("ATC_{:02X}{:02X}{:02X}", mac[3], mac[4], mac[5])),
            rssi: Some(-58),
            reading: Some(reading.clone()),
            raw: RawAdvert {
                decode: BleDecode::Reading(reading),
                service_data: vec![(0x181A, payload)],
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
        assert!(valid_ble_id("ble:govee:H5074:A072"));
        assert!(valid_ble_id("ble:mac:A4:C1:38:11:22:33"));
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
        assert_eq!(resp.heard[0].id, "ble:govee:H5074:C0A6");
        assert_eq!(resp.heard[0].radio_id, "NEW-1");
        assert_eq!(resp.heard[0].short_id.as_deref(), Some("C0A6"));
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

        // Add the sensor -> uses stable key ble:govee:H5074:C0A6, initial reading persisted.
        let added = ble_sensor_add_now(
            &state,
            "ble:govee:H5074:C0A6".into(),
            "Dry Box 1".into(),
            None,
            Some("H5074-A".into()),
            None,
            None,
            false,
        )
        .unwrap();
        assert_eq!(added.id, "ble:govee:H5074:C0A6");
        assert_eq!(added.short_id.as_deref(), Some("C0A6"));
        assert!(!added.per_computer);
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

        // Inspect today's jsonl directly.
        let day = &system_time_rfc3339(base)[..10];
        let path = format!("{READINGS_DIR}{day}.jsonl");
        let lib = state.library.read().unwrap();
        let bytes = lib.as_ref().unwrap().store().read(&path).unwrap().unwrap();
        let saved: Vec<Reading> = String::from_utf8_lossy(&bytes)
            .lines()
            .map(|l| serde_json::from_str::<Reading>(l).unwrap())
            .collect();
        assert_eq!(saved.len(), 3, "expected initial + RH jump + 5-min readings, got {saved:?}");
        assert!(saved.iter().all(|r| r.id == "ble:govee:H5074:C0A6"));
        assert_eq!(saved[0].rh, Some(40.0));
        assert_eq!(saved[1].rh, Some(42.6));
        assert_eq!(saved[2].rh, Some(43.0));

        // Battery update was saved to settings/sensors.json.
        let list = added_sensors(lib.as_ref().unwrap());
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].last_battery_pct, Some(12));
    }

    #[test]
    fn same_govee_heard_on_two_computers_auto_links_and_dedups_jsonl() {
        let dir = tempfile::tempdir().unwrap();
        let lib_dir = dir.path().join("library");
        std::fs::create_dir_all(&lib_dir).unwrap();
        let lib1 = Library::open_or_create(Box::new(FolderStore::new(&lib_dir)), "Test").unwrap();
        let state_mac1 = AppState::for_test(lib1, dir.path().join("mac1"));
        state_mac1.settings.lock().unwrap().device_id = "mac-1".into();

        let lib2 = Library::open_or_create(Box::new(FolderStore::new(&lib_dir)), "Test").unwrap();
        let state_mac2 = AppState::for_test(lib2, dir.path().join("mac2"));
        state_mac2.settings.lock().unwrap().device_id = "mac-2".into();

        let base = UNIX_EPOCH + Duration::from_secs(1_700_000_000);

        // Mac 1 hears Govee_H5074_A072 with CoreBluetooth UUID-MAC-1 and adds it.
        handle_heard(
            &state_mac1,
            sample_heard("UUID-MAC-1", "Govee_H5074_A072", 22.0, 38.0, Some(90), base),
        );
        let added = ble_sensor_add_now(
            &state_mac1,
            "ble:govee:H5074:A072".into(),
            "PLA Box".into(),
            None,
            Some("UUID-MAC-1".into()),
            None,
            None,
            false,
        )
        .unwrap();
        assert_eq!(added.id, "ble:govee:H5074:A072");

        // 90 seconds later, Mac 2 hears the SAME physical Govee with a DIFFERENT radio UUID-MAC-2
        // and similar RH (38.4 -> < 2pt jump). Must auto-link Mac 2's radio and NOT double-write!
        handle_heard(
            &state_mac2,
            sample_heard(
                "UUID-MAC-2",
                "Govee_H5074_A072",
                22.1,
                38.4,
                Some(90),
                base + Duration::from_secs(90),
            ),
        );

        let lib = state_mac2.library.read().unwrap();
        let list = added_sensors(lib.as_ref().unwrap());
        assert_eq!(list.len(), 1, "must stay one sensor in library");
        assert_eq!(list[0].id, "ble:govee:H5074:A072");
        assert_eq!(list[0].radios.get("mac-1").map(String::as_str), Some("UUID-MAC-1"));
        assert_eq!(list[0].radios.get("mac-2").map(String::as_str), Some("UUID-MAC-2"));

        // Verify only 1 reading line was written (multi-computer dedup).
        let day = &system_time_rfc3339(base)[..10];
        let path = format!("{READINGS_DIR}{day}.jsonl");
        let bytes = lib.as_ref().unwrap().store().read(&path).unwrap().unwrap();
        let lines: Vec<_> = String::from_utf8_lossy(&bytes).lines().map(String::from).collect();
        assert_eq!(lines.len(), 1, "should not double-write within 5 minutes across two Macs");
    }

    #[test]
    fn clash_two_radios_same_stable_key_does_not_auto_link() {
        let (_dir, state) = test_state();
        let now = SystemTime::now();

        // Sensor already added on another computer ("mac-other").
        {
            let lib = state.library.read().unwrap();
            let mut radios = BTreeMap::new();
            radios.insert("mac-other".into(), "OTHER-UUID".into());
            let rec = BleSensorRecord {
                id: "ble:govee:H5074:A072".into(),
                name: "Dry Box A".into(),
                model: Some("Govee H5074".into()),
                last_battery_pct: Some(90),
                last_heard: None,
                radios,
                per_computer: false,
                aliases: Vec::new(),
                serial: None,
                note: None,
                short_id: Some("A072".into()),
            };
            save_added_sensors(lib.as_ref().unwrap(), "mac-other", &[rec]).unwrap();
        }

        // This computer hears TWO distinct radio IDs that both produce ble:govee:H5074:A072.
        // First one would normally auto-link if alone; let's populate both radios in heard cache
        // before the clash check or test when radio 1 is already linked and radio 2 clashes.
        // Case A: Radio 1 is already linked to this computer, Radio 2 arrives with same stable key -> Radio 2 clashes!
        ble_sensor_link_radio_now(&state, "ble:govee:H5074:A072".into(), "RADIO-1".into()).unwrap();
        handle_heard(&state, sample_heard("RADIO-1", "Govee_H5074_A072", 22.0, 40.0, Some(90), now));
        handle_heard(&state, sample_heard("RADIO-2", "Govee_H5074_A072", 23.0, 55.0, Some(80), now));

        let resp = ble_heard_now(&state).unwrap();
        assert_eq!(resp.heard.len(), 2);
        let r1 = resp.heard.iter().find(|h| h.radio_id == "RADIO-1").unwrap();
        let r2 = resp.heard.iter().find(|h| h.radio_id == "RADIO-2").unwrap();
        assert!(r1.added);
        assert!(r1.clash_with_id.is_none());
        assert!(!r2.added, "clashing second radio must not auto-link");
        assert_eq!(r2.clash_with_id.as_deref(), Some("ble:govee:H5074:A072"));
        assert_eq!(r2.clash_with_name.as_deref(), Some("Dry Box A"));

        // Library radios map still points to RADIO-1 (not overwritten by RADIO-2).
        let lib = state.library.read().unwrap();
        let list = added_sensors(lib.as_ref().unwrap());
        assert_eq!(list[0].radios.get("test-device").map(String::as_str), Some("RADIO-1"));
        drop(lib);

        // User can add RADIO-2 as a separate sensor without colliding.
        let sep = ble_sensor_add_now(
            &state,
            "ble:govee:H5074:A072".into(),
            "Dry Box B".into(),
            Some("Govee H5074".into()),
            Some("RADIO-2".into()),
            None,
            None,
            true,
        )
        .unwrap();
        assert_eq!(sep.id, "ble:RADIO-2");
        assert!(sep.per_computer);
    }

    #[test]
    fn migration_from_uuid_to_stable_key_preserves_place_and_history() {
        let (_dir, state) = test_state();
        let base_secs = 1_750_000_000_i64;
        let base = UNIX_EPOCH + Duration::from_secs(base_secs as u64);

        // Pre-existing legacy ble:<uuid> record, linked Place, and historical reading.
        {
            let lib = state.library.read().unwrap();
            let lib = lib.as_ref().unwrap();
            let legacy = BleSensorRecord {
                id: "ble:OLD-UUID-123".into(),
                name: "Nylon Box".into(),
                model: Some("Govee H5074".into()),
                last_battery_pct: Some(75),
                last_heard: None,
                radios: BTreeMap::new(),
                per_computer: false,
                aliases: Vec::new(),
                serial: None,
                note: None,
                short_id: None,
            };
            save_added_sensors(lib, "test-device", &[legacy]).unwrap();

            lib.save_record(
                RecordKind::Place,
                json!({
                    "id": "nylon-box",
                    "name": "Nylon Box",
                    "sensor": { "source": "ble", "id": "ble:OLD-UUID-123", "name": "Nylon Box" }
                }),
                None,
                None,
                "test-device",
            )
            .unwrap();

            let t0 = rfc3339(base_secs - 600);
            let path = format!("{READINGS_DIR}{}.jsonl", &t0[..10]);
            let line = serde_json::to_string(&Reading {
                t: t0,
                id: "ble:OLD-UUID-123".into(),
                c: Some(21.5),
                rh: Some(32.0),
            })
            .unwrap()
                + "\n";
            lib.store().write(&path, line.as_bytes(), Expect::Any).unwrap();
        }

        // First time the sensor is heard with its Govee advert on OLD-UUID-123: migrates!
        handle_heard(
            &state,
            sample_heard("OLD-UUID-123", "Govee_H5074_A072", 22.0, 33.0, Some(74), base),
        );

        let lib = state.library.read().unwrap();
        let lib = lib.as_ref().unwrap();
        let list = added_sensors(lib);
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].id, "ble:govee:H5074:A072");
        assert_eq!(list[0].aliases, vec!["ble:OLD-UUID-123".to_string()]);
        assert_eq!(list[0].radios.get("test-device").map(String::as_str), Some("OLD-UUID-123"));
        assert!(!list[0].per_computer);

        // Place link was updated to the stable key.
        let (places, _) = lib.list_records(RecordKind::Place).unwrap();
        assert_eq!(
            places[0].record.pointer("/sensor/id").and_then(Value::as_str),
            Some("ble:govee:H5074:A072")
        );

        // Reading history returns both old (migrated via alias) and new readings under the stable ID.
        let readings = crate::sensors::readings_in_lib(lib, 7, base_secs).unwrap();
        assert_eq!(readings.len(), 2);
        assert!(readings.iter().all(|r| r.id == "ble:govee:H5074:A072"));
        assert_eq!(readings[0].rh, Some(32.0));
        assert_eq!(readings[1].rh, Some(33.0));
    }

    #[test]
    fn xiaomi_atc_mac_stable_key_and_unknown_stays_per_computer() {
        let (_dir, state) = test_state();
        let now = SystemTime::now();

        // Xiaomi / ATC1441 advert with MAC A4:C1:38:11:22:33 -> ble:mac:A4:C1:38:11:22:33
        handle_heard(
            &state,
            sample_atc_heard("MAC-RADIO-1", [0xA4, 0xC1, 0x38, 0x11, 0x22, 0x33], 22.4, 41.0, now),
        );
        let atc = ble_sensor_add_now(
            &state,
            "ble:mac:A4:C1:38:11:22:33".into(),
            "Xiaomi Box".into(),
            None,
            Some("MAC-RADIO-1".into()),
            None,
            None,
            false,
        )
        .unwrap();
        assert_eq!(atc.id, "ble:mac:A4:C1:38:11:22:33");
        assert_eq!(atc.short_id.as_deref(), Some("112233"));
        assert!(!atc.per_computer);

        // Unknown advert (no Govee pattern, no MAC in service/mfg data) -> per_computer: true
        handle_heard(
            &state,
            sample_heard("OPAQUE-UUID-9", "DIY Sensor", 21.0, 50.0, Some(99), now),
        );
        let diy = ble_sensor_add_now(
            &state,
            "ble:OPAQUE-UUID-9".into(),
            "DIY Sensor".into(),
            None,
            Some("OPAQUE-UUID-9".into()),
            None,
            None,
            false,
        )
        .unwrap();
        assert_eq!(diy.id, "ble:OPAQUE-UUID-9");
        assert!(diy.per_computer);
        assert!(diy.short_id.is_none());
    }

    #[test]
    fn update_serial_note_and_forget_round_trip() {
        let (_dir, state) = test_state();
        ble_sensor_add_now(
            &state,
            "ble:govee:H5075:1234".into(),
            "Dry Box".into(),
            Some("Govee H5075".into()),
            None,
            Some("SN-9001".into()),
            Some("Top shelf".into()),
            false,
        )
        .unwrap();
        let renamed = ble_sensor_update_now(
            &state,
            "ble:govee:H5075:1234".into(),
            "PLA Cabinet".into(),
            Some("SN-9002".into()),
            Some("Green sticker".into()),
        )
        .unwrap();
        assert_eq!(renamed.name, "PLA Cabinet");
        assert_eq!(renamed.serial.as_deref(), Some("SN-9002"));
        assert_eq!(renamed.note.as_deref(), Some("Green sticker"));

        ble_sensor_forget_now(&state, "ble:govee:H5075:1234".into()).unwrap();
        let lib = state.library.read().unwrap();
        assert!(added_sensors(lib.as_ref().unwrap()).is_empty());
    }
}
