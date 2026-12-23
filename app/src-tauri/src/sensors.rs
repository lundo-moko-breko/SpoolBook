//! Temperature and humidity for locations, read from Homebridge (spec,
//! "Apple Home rooms" and "Familiars").
//!
//! The address and how often to check live in the library
//! (`settings/sensors.json`); the Homebridge login lives in this computer's
//! keychain. The computer running the Hub checks every few minutes and adds
//! a line per linked sensor to `sensors/readings/<UTC day>.jsonl`. With no Hub
//! running anywhere, the open desktop app checks instead.

use std::collections::{BTreeMap, BTreeSet};
use std::time::{Duration, Instant};

use chrono::DateTime;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use spoolbook_core::library::{rfc3339, to_pretty, Library, RecordKind};
use spoolbook_core::store::Expect;
use spoolbook_sensors::{homebridge_sensors, normalize_url, Login, Sensor};
use tauri::{AppHandle, Manager, State};

use crate::{err, hub_record, AppState, CmdResult, KEYCHAIN_SERVICE};

pub(crate) const SETTINGS_ID: &str = "sensors";
pub(crate) const READINGS_DIR: &str = "sensors/readings/";
/// Minimum silence duration before auto-relinking a changed Apple Home / Homebridge sensor ID.
pub(crate) const RELINK_SILENT_SECS: i64 = 15 * 60;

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

/// Cached identity metadata for a linked sensor, stored under `settings/sensors.json` -> `sensor_meta`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub(crate) struct SensorMeta {
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub maker: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
}

/// Ambiguous ID re-link candidate surfaced to Settings -> Sensors when 2+ sensors match.
#[derive(Debug, Clone, Serialize)]
pub struct RelinkPrompt {
    pub old_id: String,
    pub old_name: String,
    pub place_id: String,
    pub place_name: String,
    pub source: String,
    pub candidates: Vec<Sensor>,
}

pub(crate) fn settings_record(lib: &Library) -> Option<(Value, String, String)> {
    lib.list_records(RecordKind::Setting)
        .ok()?
        .0
        .into_iter()
        .find(|r| r.record.get("id").and_then(Value::as_str) == Some(SETTINGS_ID))
        .map(|r| (r.record, r.path, r.version))
}

pub fn homebridge_settings(lib: &Library) -> Option<HomebridgeSettings> {
    settings_record(lib)
        .and_then(|(r, _, _)| serde_json::from_value(r.get("homebridge")?.clone()).ok())
}

/// Reads `sensor_aliases` (`old_id -> new_id`) from `settings/sensors.json`.
pub(crate) fn sensor_aliases(lib: &Library) -> BTreeMap<String, String> {
    settings_record(lib)
        .and_then(|(r, _, _)| r.get("sensor_aliases").cloned())
        .and_then(|v| serde_json::from_value::<BTreeMap<String, String>>(v).ok())
        .unwrap_or_default()
}

/// Records `old_id -> new_id` in `settings/sensors.json` -> `sensor_aliases`.
pub(crate) fn record_sensor_alias(
    lib: &Library,
    device_id: &str,
    old_id: &str,
    new_id: &str,
) -> CmdResult<()> {
    if old_id == new_id || old_id.is_empty() || new_id.is_empty() {
        return Ok(());
    }
    let (mut record, path, version) = match settings_record(lib) {
        Some((r, p, v)) => (r, Some(p), Some(v)),
        None => (json!({ "id": SETTINGS_ID }), None, None),
    };
    let mut aliases: BTreeMap<String, String> = record
        .get("sensor_aliases")
        .cloned()
        .and_then(|v| serde_json::from_value(v).ok())
        .unwrap_or_default();
    if aliases.get(old_id).map(String::as_str) == Some(new_id) {
        return Ok(());
    }
    aliases.insert(old_id.to_string(), new_id.to_string());
    record["sensor_aliases"] = serde_json::to_value(&aliases).map_err(err)?;
    lib.save_record(RecordKind::Setting, record, path.as_deref(), version, device_id)
        .map_err(err)?;
    Ok(())
}

/// Resolves an ID through any alias chain (with a hop cap to guard against cycles).
pub(crate) fn resolve_canonical_id(aliases: &BTreeMap<String, String>, id: &str) -> String {
    let mut cur = id;
    for _ in 0..8 {
        match aliases.get(cur) {
            Some(next) if next != cur => cur = next.as_str(),
            _ => break,
        }
    }
    cur.to_string()
}

fn sensor_meta_map(lib: &Library) -> BTreeMap<String, SensorMeta> {
    settings_record(lib)
        .and_then(|(r, _, _)| r.get("sensor_meta").cloned())
        .and_then(|v| serde_json::from_value::<BTreeMap<String, SensorMeta>>(v).ok())
        .unwrap_or_default()
}

fn save_sensor_meta_map(
    lib: &Library,
    device_id: &str,
    meta: &BTreeMap<String, SensorMeta>,
) -> CmdResult<()> {
    let (mut record, path, version) = match settings_record(lib) {
        Some((r, p, v)) => (r, Some(p), Some(v)),
        None => (json!({ "id": SETTINGS_ID }), None, None),
    };
    record["sensor_meta"] = serde_json::to_value(meta).map_err(err)?;
    lib.save_record(RecordKind::Setting, record, path.as_deref(), version, device_id)
        .map_err(err)?;
    Ok(())
}

/// Updates every `Place` whose `place.sensor.id == old_id` to `new_id`.
/// Returns the names of updated places.
pub(crate) fn rekey_places_for_sensor(
    lib: &Library,
    device_id: &str,
    old_id: &str,
    new_id: &str,
    new_name: Option<&str>,
    maker: Option<&str>,
    model: Option<&str>,
) -> CmdResult<Vec<String>> {
    let mut updated_names = Vec::new();
    let (places, _) = lib.list_records(RecordKind::Place).map_err(err)?;
    for p in places {
        let cur_id = p.record.pointer("/sensor/id").and_then(Value::as_str);
        if cur_id != Some(old_id) {
            continue;
        }
        let mut rec = p.record.clone();
        if let Some(sensor_obj) = rec.get_mut("sensor").and_then(Value::as_object_mut) {
            sensor_obj.insert("id".into(), json!(new_id));
            if let Some(n) = new_name {
                if !n.trim().is_empty() {
                    sensor_obj.insert("name".into(), json!(n.trim()));
                }
            }
            if let Some(m) = norm_opt(maker) {
                sensor_obj.insert("maker".into(), json!(m));
            }
            if let Some(m) = norm_opt(model) {
                sensor_obj.insert("model".into(), json!(m));
            }
        }
        let place_name = rec
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or("a location")
            .to_string();
        lib.save_record(
            RecordKind::Place,
            rec,
            Some(&p.path),
            Some(p.version),
            device_id,
        )
        .map_err(err)?;
        updated_names.push(place_name);
    }
    Ok(updated_names)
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
    lib.save_record(RecordKind::Setting, record, path.as_deref(), version, &device)
        .map_err(err)?;
    Ok(())
}

fn keychain(library_id: &str) -> CmdResult<keyring::Entry> {
    keyring::Entry::new(KEYCHAIN_SERVICE, &format!("homebridge-{library_id}"))
        .map_err(|e| format!("Keychain: {e}"))
}

fn stored_login(library_id: &str) -> Option<Login> {
    let secret = keychain(library_id).ok()?.get_password().ok()?;
    serde_json::from_str(&secret).ok()
}

fn library_id(state: &AppState) -> CmdResult<String> {
    state
        .library
        .read()
        .unwrap()
        .as_ref()
        .map(|l| l.info.id.clone())
        .ok_or_else(|| "Choose a library folder first (Settings, Library).".into())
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
pub async fn homebridge_connect(
    app: AppHandle,
    url: String,
    username: String,
    password: String,
    every_min: Option<u64>,
) -> CmdResult<Vec<Sensor>> {
    let state = app.state::<AppState>();
    let id = library_id(&state)?;
    let url = normalize_url(&url)?;
    let login = if username.trim().is_empty() {
        None
    } else if password.is_empty() {
        Some(
            stored_login(&id)
                .filter(|l| l.username == username.trim())
                .ok_or("Type the password too.")?,
        )
    } else {
        Some(Login { username: username.trim().to_string(), password })
    };
    let (u, l) = (url.clone(), login.clone());
    let sensors = tauri::async_runtime::spawn_blocking(move || homebridge_sensors(&u, l.as_ref()))
        .await
        .map_err(err)??;
    let entry = keychain(&id)?;
    match &login {
        Some(l) => entry
            .set_password(&serde_json::to_string(l).map_err(err)?)
            .map_err(|e| format!("Keychain: {e}"))?,
        None => {
            let _ = entry.delete_credential();
        }
    }
    save_homebridge(
        &state,
        &HomebridgeSettings {
            url,
            enabled: true,
            every_min: every_min.unwrap_or(5).clamp(1, 240),
            has_login: login.is_some(),
        },
    )?;
    *state.sensor_poll.lock().unwrap() = None;
    *state.last_homebridge_sensors.lock().unwrap() = sensors.clone();
    Ok(sensors)
}

/// Stops checking Homebridge and forgets the login on this computer.
#[tauri::command]
pub fn homebridge_disconnect(state: State<'_, AppState>) -> CmdResult<()> {
    let id = library_id(&state)?;
    if let Ok(e) = keychain(&id) {
        let _ = e.delete_credential();
    }
    let hb = state
        .library
        .read()
        .unwrap()
        .as_ref()
        .and_then(homebridge_settings)
        .unwrap_or_default();
    *state.last_homebridge_sensors.lock().unwrap() = Vec::new();
    save_homebridge(&state, &HomebridgeSettings { enabled: false, has_login: false, ..hb })
}

/// The sensors Homebridge has now, for linking them to locations.
#[tauri::command]
pub async fn sensor_list(app: AppHandle) -> CmdResult<Vec<Sensor>> {
    let state = app.state::<AppState>();
    let id = library_id(&state)?;
    let hb = state
        .library
        .read()
        .unwrap()
        .as_ref()
        .and_then(homebridge_settings)
        .filter(|h| !h.url.is_empty())
        .ok_or("Connect Homebridge first (Settings).")?;
    let login = stored_login(&id);
    if hb.has_login && login.is_none() {
        return Err("This computer doesn't have the Homebridge login. Type it under Settings, Homebridge.".into());
    }
    let sensors =
        tauri::async_runtime::spawn_blocking(move || homebridge_sensors(&hb.url, login.as_ref()))
            .await
            .map_err(err)??;
    *state.last_homebridge_sensors.lock().unwrap() = sensors.clone();
    {
        let lib = state.library.read().unwrap();
        if let Some(lib) = lib.as_ref() {
            let device = state.settings.lock().unwrap().device_id.clone();
            let _ = reconcile_source_sensors(lib, &device, &sensors, Some("homebridge"), unix_now());
        }
    }
    Ok(sensors)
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
/// Rewrites any aliased (migrated or re-linked) historical sensor IDs to their
/// current canonical ID so history charts stay continuous.
pub fn readings_now(state: &AppState, days: u32) -> CmdResult<Vec<Reading>> {
    let lib = state.library.read().unwrap();
    let lib = lib.as_ref().ok_or("Choose a library folder first (Settings, Library).")?;
    readings_in_lib(lib, days, unix_now())
}

pub(crate) fn readings_in_lib(lib: &Library, days: u32, now_secs: i64) -> CmdResult<Vec<Reading>> {
    let days = days.clamp(1, 31) as i64;
    let since = rfc3339(now_secs - days * 86_400);
    let first_day = &since[..10];
    let aliases = sensor_aliases(lib);
    let mut out = Vec::new();
    for e in lib.store().list(READINGS_DIR).map_err(err)? {
        let day = e.path.trim_start_matches(READINGS_DIR).trim_end_matches(".jsonl");
        if day < first_day {
            continue;
        }
        let Some(bytes) = lib.store().read(&e.path).map_err(err)? else { continue };
        for line in String::from_utf8_lossy(&bytes).lines() {
            if let Ok(mut r) = serde_json::from_str::<Reading>(line) {
                if r.t.as_str() >= since.as_str() {
                    if !aliases.is_empty() {
                        r.id = resolve_canonical_id(&aliases, &r.id);
                    }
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
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

fn parse_rfc3339_secs(s: &str) -> Option<i64> {
    DateTime::parse_from_rfc3339(s).ok().map(|dt| dt.timestamp())
}

/// Returns the most recent saved reading timestamp (UTC unix seconds) for `canonical_id`
/// (including any aliases pointing to it) across today's and yesterday's reading logs.
pub(crate) fn last_reading_time_secs(
    lib: &Library,
    aliases: &BTreeMap<String, String>,
    canonical_id: &str,
    now_secs: i64,
) -> Option<i64> {
    let today = rfc3339(now_secs);
    let yesterday = rfc3339(now_secs - 86_400);
    let mut latest: Option<i64> = None;
    for day in [&today[..10], &yesterday[..10]] {
        let path = format!("{READINGS_DIR}{day}.jsonl");
        let Ok(Some(bytes)) = lib.store().read(&path) else {
            continue;
        };
        for line in String::from_utf8_lossy(&bytes).lines() {
            if let Ok(r) = serde_json::from_str::<Reading>(line) {
                if resolve_canonical_id(aliases, &r.id) == canonical_id {
                    if let Some(ts) = parse_rfc3339_secs(&r.t) {
                        latest = Some(latest.map_or(ts, |prev| prev.max(ts)));
                    }
                }
            }
        }
    }
    latest
}

fn norm_opt(s: Option<&str>) -> Option<String> {
    s.map(str::trim).filter(|x| !x.is_empty()).map(String::from)
}

fn source_kind_for_id(id: &str, place_source: Option<&str>) -> &'static str {
    if id.starts_with("homebridge:") {
        "homebridge"
    } else if id.starts_with("apple-home:") {
        "apple-home"
    } else if id.starts_with("ble:") {
        "ble"
    } else if place_source == Some("homebridge") {
        "homebridge"
    } else {
        "familiar"
    }
}

fn safe_notice_key(s: &str) -> String {
    s.chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '-' })
        .take(40)
        .collect()
}

fn write_relink_notice(lib: &Library, old_id: &str, new_id: &str, sensor_name: &str, now_secs: i64) {
    let id = format!(
        "sensor-relink-{}-{}",
        safe_notice_key(old_id),
        safe_notice_key(new_id)
    )
    .to_lowercase();
    let title = format!("Re-linked {sensor_name} (its id changed)");
    let v = json!({
        "id": id,
        "kind": "sensor_relinked",
        "level": "info",
        "mode": "event",
        "title": title,
        "text": format!("Re-linked {sensor_name} (its id changed). Past readings were kept."),
        "at": rfc3339(now_secs),
        "link": { "page": "settings", "focus": "sensors", "label": "Open Sensors" },
        "about": { "old_id": old_id, "new_id": new_id, "sensor_name": sensor_name },
    });
    if let Ok(b) = to_pretty(&v) {
        let _ = lib
            .store()
            .write(&format!("notices/{id}.json"), &b, Expect::Any);
    }
}

/// Checks live sensors from Homebridge or a Familiar (Apple Home) against linked
/// places:
/// 1. Refreshes `sensor_meta` (`name`, `maker`, `model`) for any currently linked sensor seen.
/// 2. For any linked sensor from the same source that is absent and has been silent for
///    >= 15 minutes, looks for unlinked candidates with the exact same `(name, maker, model)`.
///    - Exactly 1 match: auto-relinks `place.sensor.id`, records alias, and writes a notice.
///    - 2+ matches: does not guess; returns them as [`RelinkPrompt`]s for UI confirmation.
pub(crate) fn reconcile_source_sensors(
    lib: &Library,
    device_id: &str,
    live_sensors: &[Sensor],
    forced_source: Option<&str>,
    now_secs: i64,
) -> CmdResult<Vec<RelinkPrompt>> {
    let (places, _) = lib.list_records(RecordKind::Place).map_err(err)?;
    let mut meta = sensor_meta_map(lib);
    let mut meta_changed = false;

    // Collect currently linked sensor IDs and per-ID place info.
    struct LinkedInfo {
        place_id: String,
        place_name: String,
        sensor_id: String,
        source_kind: &'static str,
        name: String,
        maker: Option<String>,
        model: Option<String>,
    }

    let mut linked_ids: BTreeSet<String> = BTreeSet::new();
    let mut linked_places: Vec<LinkedInfo> = Vec::new();
    for p in &places {
        let Some(sid) = p.record.pointer("/sensor/id").and_then(Value::as_str) else {
            continue;
        };
        linked_ids.insert(sid.to_string());
        let place_source = p.record.pointer("/sensor/source").and_then(Value::as_str);
        let source_kind = source_kind_for_id(sid, place_source);
        let place_id = p
            .record
            .get("id")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string();
        let place_name = p
            .record
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or("Location")
            .to_string();
        let stored_meta = meta.get(sid);
        let name = stored_meta
            .map(|m| m.name.clone())
            .or_else(|| {
                p.record
                    .pointer("/sensor/name")
                    .and_then(Value::as_str)
                    .map(String::from)
            })
            .unwrap_or_default();
        let maker = stored_meta
            .and_then(|m| m.maker.clone())
            .or_else(|| norm_opt(p.record.pointer("/sensor/maker").and_then(Value::as_str)));
        let model = stored_meta
            .and_then(|m| m.model.clone())
            .or_else(|| norm_opt(p.record.pointer("/sensor/model").and_then(Value::as_str)));
        linked_places.push(LinkedInfo {
            place_id,
            place_name,
            sensor_id: sid.to_string(),
            source_kind,
            name,
            maker,
            model,
        });
    }

    // 1. Update cached (name, maker, model) for any linked sensor currently visible.
    let live_ids: BTreeSet<&str> = live_sensors.iter().map(|s| s.id.as_str()).collect();
    for s in live_sensors {
        if linked_ids.contains(&s.id) {
            let next = SensorMeta {
                name: s.name.trim().to_string(),
                maker: norm_opt(s.maker.as_deref()),
                model: norm_opt(s.model.as_deref()),
            };
            if meta.get(&s.id) != Some(&next) {
                meta.insert(s.id.clone(), next);
                meta_changed = true;
            }
        }
    }

    // Determine which source kinds are covered by this batch of live sensors.
    let mut covered_sources: BTreeSet<&str> = BTreeSet::new();
    if let Some(src) = forced_source {
        covered_sources.insert(src);
    }
    for s in live_sensors {
        covered_sources.insert(source_kind_for_id(&s.id, None));
    }

    let aliases = sensor_aliases(lib);
    let mut prompts = Vec::new();
    let mut handled_old_ids: BTreeSet<String> = BTreeSet::new();
    let mut claimed_new_ids: BTreeSet<String> = BTreeSet::new();

    for info in &linked_places {
        if info.source_kind == "ble" || !covered_sources.contains(info.source_kind) {
            continue;
        }
        if live_ids.contains(info.sensor_id.as_str()) {
            continue;
        }
        if !handled_old_ids.insert(info.sensor_id.clone()) {
            continue;
        }

        // Must be silent for >= 15 minutes.
        if let Some(last_ts) = last_reading_time_secs(lib, &aliases, &info.sensor_id, now_secs) {
            if now_secs - last_ts < RELINK_SILENT_SECS {
                continue;
            }
        }

        let target_name = info.name.trim();
        if target_name.is_empty() {
            continue;
        }
        let target_maker = norm_opt(info.maker.as_deref());
        let target_model = norm_opt(info.model.as_deref());

        let matches: Vec<&Sensor> = live_sensors
            .iter()
            .filter(|cand| {
                !linked_ids.contains(&cand.id)
                    && !claimed_new_ids.contains(&cand.id)
                    && source_kind_for_id(&cand.id, None) == info.source_kind
                    && cand.name.trim() == target_name
                    && norm_opt(cand.maker.as_deref()) == target_maker
                    && norm_opt(cand.model.as_deref()) == target_model
            })
            .collect();

        if matches.len() == 1 {
            let cand = matches[0];
            claimed_new_ids.insert(cand.id.clone());
            linked_ids.insert(cand.id.clone());
            rekey_places_for_sensor(
                lib,
                device_id,
                &info.sensor_id,
                &cand.id,
                Some(&cand.name),
                cand.maker.as_deref(),
                cand.model.as_deref(),
            )?;
            record_sensor_alias(lib, device_id, &info.sensor_id, &cand.id)?;
            meta.insert(
                cand.id.clone(),
                SensorMeta {
                    name: cand.name.trim().to_string(),
                    maker: norm_opt(cand.maker.as_deref()),
                    model: norm_opt(cand.model.as_deref()),
                },
            );
            meta_changed = true;
            write_relink_notice(lib, &info.sensor_id, &cand.id, target_name, now_secs);
        } else if matches.len() >= 2 {
            prompts.push(RelinkPrompt {
                old_id: info.sensor_id.clone(),
                old_name: target_name.to_string(),
                place_id: info.place_id.clone(),
                place_name: info.place_name.clone(),
                source: info.source_kind.to_string(),
                candidates: matches.into_iter().cloned().collect(),
            });
        }
    }

    if meta_changed {
        save_sensor_meta_map(lib, device_id, &meta)?;
    }

    Ok(prompts)
}

/// Computes ambiguous (2+ matching candidates) re-link prompts across Homebridge and Familiars
/// without mutating any records (auto-relinks are performed on poll/list/report).
pub(crate) fn relink_candidates_now(state: &AppState, now_secs: i64) -> CmdResult<Vec<RelinkPrompt>> {
    let mut live_sensors: Vec<Sensor> = state.last_homebridge_sensors.lock().unwrap().clone();
    if let Ok(fams) = familiars_now(state) {
        for f in fams {
            live_sensors.extend(f.sensors);
        }
    }
    let lib = state.library.read().unwrap();
    let lib = lib.as_ref().ok_or("Choose a library folder first (Settings, Library).")?;

    let (places, _) = lib.list_records(RecordKind::Place).map_err(err)?;
    let meta = sensor_meta_map(lib);
    let aliases = sensor_aliases(lib);

    let mut linked_ids: BTreeSet<String> = BTreeSet::new();
    for p in &places {
        if let Some(sid) = p.record.pointer("/sensor/id").and_then(Value::as_str) {
            linked_ids.insert(sid.to_string());
        }
    }
    let live_ids: BTreeSet<&str> = live_sensors.iter().map(|s| s.id.as_str()).collect();
    let mut seen_old: BTreeSet<String> = BTreeSet::new();
    let mut prompts = Vec::new();

    for p in &places {
        let Some(sid) = p.record.pointer("/sensor/id").and_then(Value::as_str) else {
            continue;
        };
        if live_ids.contains(sid) || !seen_old.insert(sid.to_string()) {
            continue;
        }
        let place_source = p.record.pointer("/sensor/source").and_then(Value::as_str);
        let source_kind = source_kind_for_id(sid, place_source);
        if source_kind == "ble" {
            continue;
        }
        if let Some(last_ts) = last_reading_time_secs(lib, &aliases, sid, now_secs) {
            if now_secs - last_ts < RELINK_SILENT_SECS {
                continue;
            }
        }
        let stored_meta = meta.get(sid);
        let target_name = stored_meta
            .map(|m| m.name.as_str())
            .or_else(|| p.record.pointer("/sensor/name").and_then(Value::as_str))
            .unwrap_or_default()
            .trim();
        if target_name.is_empty() {
            continue;
        }
        let target_maker = stored_meta
            .and_then(|m| m.maker.clone())
            .or_else(|| norm_opt(p.record.pointer("/sensor/maker").and_then(Value::as_str)));
        let target_model = stored_meta
            .and_then(|m| m.model.clone())
            .or_else(|| norm_opt(p.record.pointer("/sensor/model").and_then(Value::as_str)));

        let mut dedup_cand: BTreeMap<String, Sensor> = BTreeMap::new();
        for cand in &live_sensors {
            if !linked_ids.contains(&cand.id)
                && source_kind_for_id(&cand.id, None) == source_kind
                && cand.name.trim() == target_name
                && norm_opt(cand.maker.as_deref()) == target_maker
                && norm_opt(cand.model.as_deref()) == target_model
            {
                dedup_cand.entry(cand.id.clone()).or_insert_with(|| cand.clone());
            }
        }
        if dedup_cand.len() >= 2 {
            prompts.push(RelinkPrompt {
                old_id: sid.to_string(),
                old_name: target_name.to_string(),
                place_id: p
                    .record
                    .get("id")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_string(),
                place_name: p
                    .record
                    .get("name")
                    .and_then(Value::as_str)
                    .unwrap_or("Location")
                    .to_string(),
                source: source_kind.to_string(),
                candidates: dedup_cand.into_values().collect(),
            });
        }
    }

    Ok(prompts)
}

#[tauri::command]
pub fn sensor_relink_candidates(state: State<'_, AppState>) -> CmdResult<Vec<RelinkPrompt>> {
    relink_candidates_now(&state, unix_now())
}

pub(crate) fn relink_confirm_now(
    state: &AppState,
    old_id: String,
    new_id: String,
    new_name: Option<String>,
    maker: Option<String>,
    model: Option<String>,
) -> CmdResult<()> {
    if !clean_id(&old_id) || !clean_id(&new_id) {
        return Err("Invalid sensor ID.".into());
    }
    let lib = state.library.read().unwrap();
    let lib = lib.as_ref().ok_or("Choose a library folder first (Settings, Library).")?;
    let device = state.settings.lock().unwrap().device_id.clone();
    rekey_places_for_sensor(
        lib,
        &device,
        &old_id,
        &new_id,
        new_name.as_deref(),
        maker.as_deref(),
        model.as_deref(),
    )?;
    record_sensor_alias(lib, &device, &old_id, &new_id)?;
    if let Some(name) = new_name.as_deref().map(str::trim).filter(|n| !n.is_empty()) {
        let mut meta = sensor_meta_map(lib);
        meta.insert(
            new_id,
            SensorMeta {
                name: name.to_string(),
                maker: norm_opt(maker.as_deref()),
                model: norm_opt(model.as_deref()),
            },
        );
        save_sensor_meta_map(lib, &device, &meta)?;
    }
    Ok(())
}

#[tauri::command]
pub fn sensor_relink_confirm(
    state: State<'_, AppState>,
    old_id: String,
    new_id: String,
    new_name: Option<String>,
    maker: Option<String>,
    model: Option<String>,
) -> CmdResult<()> {
    relink_confirm_now(&state, old_id, new_id, new_name, maker, model)
}

/// Sensor ids linked to a location (`place.sensor.id`).
fn linked(lib: &Library) -> Vec<String> {
    let mut ids: Vec<String> = lib
        .list_records(RecordKind::Place)
        .map(|(recs, _)| {
            recs.into_iter()
                .filter_map(|r| {
                    r.record
                        .pointer("/sensor/id")
                        .and_then(Value::as_str)
                        .map(String::from)
                })
                .collect()
        })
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
    !hub_record(lib)
        .map(|h| h.get("running").and_then(Value::as_bool) == Some(true))
        .unwrap_or(false)
}

/// Processes a batch of polled Homebridge sensors: reconciles changed IDs and writes readings.
pub(crate) fn process_homebridge_poll(
    state: &AppState,
    sensors: &[Sensor],
    now_secs: i64,
) -> CmdResult<usize> {
    *state.last_homebridge_sensors.lock().unwrap() = sensors.to_vec();
    let lib_guard = state.library.read().unwrap();
    let Some(lib) = lib_guard.as_ref() else { return Ok(0) };
    let device = state.settings.lock().unwrap().device_id.clone();
    let _ = reconcile_source_sensors(lib, &device, sensors, Some("homebridge"), now_secs);
    let ids = linked(lib);
    let t = rfc3339(now_secs);
    let mut count = 0;
    let lines: String = sensors
        .iter()
        .filter(|s| ids.contains(&s.id))
        .filter_map(|s| {
            count += 1;
            serde_json::to_string(&Reading {
                t: t.clone(),
                id: s.id.clone(),
                c: s.temperature_c,
                rh: s.humidity_pct,
            })
            .ok()
        })
        .map(|l| l + "\n")
        .collect();
    if !lines.is_empty() {
        let path = format!("{READINGS_DIR}{}.jsonl", &t[..10]);
        let mut data = lib.store().read(&path).ok().flatten().unwrap_or_default();
        data.extend_from_slice(lines.as_bytes());
        lib.store()
            .write(&path, &data, Expect::Any)
            .map_err(|e| format!("Couldn't save readings: {e}"))?;
    }
    let readings: Vec<Reading> = sensors
        .iter()
        .filter(|s| ids.contains(&s.id))
        .map(|s| Reading { t: t.clone(), id: s.id.clone(), c: s.temperature_c, rh: s.humidity_pct })
        .collect();
    // Notifications read the library themselves: let go of it first.
    drop(lib_guard);
    crate::notifications::check_sensor_readings(state, &readings);
    Ok(count)
}

/// Checks Homebridge once, if it's time, and saves readings for linked sensors.
fn poll_once(app: &AppHandle) {
    let state = app.state::<AppState>();
    let job = {
        let lib = state.library.read().unwrap();
        let Some(lib) = lib.as_ref() else { return };
        let Some(hb) = homebridge_settings(lib).filter(|h| h.enabled && !h.url.is_empty()) else {
            return;
        };
        if !my_turn(&state, lib) {
            return;
        }
        let due = state
            .sensor_poll
            .lock()
            .unwrap()
            .map(|t| t.elapsed() >= Duration::from_secs(hb.every_min * 60))
            .unwrap_or(true);
        let ids = linked(lib);
        if !due || ids.is_empty() {
            return;
        }
        let login = stored_login(&lib.info.id);
        if hb.has_login && login.is_none() {
            return;
        }
        (hb, login)
    };
    *state.sensor_poll.lock().unwrap() = Some(Instant::now());
    let (hb, login) = job;
    let sensors = match homebridge_sensors(&hb.url, login.as_ref()) {
        Ok(s) => s,
        Err(e) => {
            *state.sensor_error.lock().unwrap() = Some(e);
            return;
        }
    };
    *state.sensor_error.lock().unwrap() = None;
    if let Err(e) = process_homebridge_poll(&state, &sensors, unix_now()) {
        *state.sensor_error.lock().unwrap() = Some(e);
    }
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
    !id.is_empty()
        && id.len() <= 120
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "-_:.".contains(c))
}

/// A report from a paired Familiar, through the Hub. The Hub adds `_device`
/// (who it is); the rest comes from the Familiar and is checked here.
pub fn familiar_report(state: &AppState, args: Value) -> CmdResult<Value> {
    familiar_report_at(state, args, unix_now())
}

fn familiar_report_at(state: &AppState, args: Value, now_secs: i64) -> CmdResult<Value> {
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
            temperature_c: s
                .temperature_c
                .filter(|c| c.is_finite() && (-60.0..=120.0).contains(c)),
            humidity_pct: s
                .humidity_pct
                .filter(|h| h.is_finite() && (0.0..=100.0).contains(h)),
            ..s
        })
        .collect();
    let t = rfc3339(now_secs);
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
    let lib_guard = state.library.read().unwrap();
    let lib = lib_guard.as_ref().ok_or("The Hub has no library open.")?;
    let json_bytes = serde_json::to_vec_pretty(&report).map_err(err)?;
    lib.store()
        .write(&format!("{FAMILIARS_DIR}{}.json", report.id), &json_bytes, Expect::Any)
        .map_err(err)?;

    let device = state.settings.lock().unwrap().device_id.clone();
    let _ = reconcile_source_sensors(lib, &device, &report.sensors, None, now_secs);

    // Readings for the sensors linked to a location, like Homebridge's.
    let ids = linked(lib);
    let lines: String = report
        .sensors
        .iter()
        .filter(|s| {
            ids.contains(&s.id) && (s.temperature_c.is_some() || s.humidity_pct.is_some())
        })
        .filter_map(|s| {
            serde_json::to_string(&Reading {
                t: t.clone(),
                id: s.id.clone(),
                c: s.temperature_c,
                rh: s.humidity_pct,
            })
            .ok()
        })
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
    let readings: Vec<Reading> = report
        .sensors
        .iter()
        .filter(|s| ids.contains(&s.id) && (s.temperature_c.is_some() || s.humidity_pct.is_some()))
        .map(|s| Reading { t: t.clone(), id: s.id.clone(), c: s.temperature_c, rh: s.humidity_pct })
        .collect();
    // Notifications read the library themselves: let go of it first.
    drop(lib_guard);
    crate::notifications::check_sensor_readings(state, &readings);
    Ok(json!({
        "ok": true,
        "every_min": every,
        "linked": linked_count
    }))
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
    out.sort_by_key(|a| a.name.to_lowercase());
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
    lib.store()
        .remove(&format!("{FAMILIARS_DIR}{id}.json"), Expect::Any)
        .map_err(err)
}

#[cfg(test)]
mod tests {
    use super::*;
    use spoolbook_core::store::FolderStore;

    fn test_state() -> (tempfile::TempDir, AppState) {
        let dir = tempfile::tempdir().unwrap();
        let lib_dir = dir.path().join("library");
        std::fs::create_dir_all(&lib_dir).unwrap();
        let lib = Library::open_or_create(Box::new(FolderStore::new(&lib_dir)), "Test").unwrap();
        let state = AppState::for_test(lib, dir.path().to_path_buf());
        (dir, state)
    }

    #[allow(clippy::too_many_arguments)]
    fn save_place_with_sensor(
        state: &AppState,
        place_id: &str,
        place_name: &str,
        source: &str,
        sensor_id: &str,
        sensor_name: &str,
        maker: Option<&str>,
        model: Option<&str>,
    ) {
        let lib = state.library.read().unwrap();
        let lib = lib.as_ref().unwrap();
        let mut sensor = json!({
            "source": source,
            "id": sensor_id,
            "name": sensor_name,
        });
        if let Some(m) = maker {
            sensor["maker"] = json!(m);
        }
        if let Some(m) = model {
            sensor["model"] = json!(m);
        }
        lib.save_record(
            RecordKind::Place,
            json!({
                "id": place_id,
                "name": place_name,
                "sensor": sensor,
            }),
            None,
            None,
            "test-device",
        )
        .unwrap();
    }

    fn mk_sensor(id: &str, name: &str, maker: Option<&str>, model: Option<&str>, rh: f64) -> Sensor {
        Sensor {
            id: id.into(),
            name: name.into(),
            maker: maker.map(String::from),
            model: model.map(String::from),
            temperature_c: Some(22.0),
            humidity_pct: Some(rh),
            battery_low: Some(false),
        }
    }

    #[test]
    fn apple_home_silent_single_exact_match_auto_relinks_keeps_history_and_writes_notice() {
        let (_dir, state) = test_state();
        let t0 = 1_750_000_000_i64;
        save_place_with_sensor(
            &state,
            "box-1",
            "Dry Box 1",
            "familiar",
            "apple-home:OLD-1",
            "Dry Box Sensor",
            Some("Eve"),
            Some("Eve Weather"),
        );

        // Initial report at t0 writes a reading under apple-home:OLD-1.
        familiar_report_at(
            &state,
            json!({
                "_device": { "id": "fam-1", "name": "Workshop Mac", "kind": "familiar" },
                "modules": ["apple-home"],
                "sensors": [mk_sensor("apple-home:OLD-1", "Dry Box Sensor", Some("Eve"), Some("Eve Weather"), 41.0)]
            }),
            t0,
        )
        .unwrap();

        // 10 minutes later (< 15 min silence): must NOT auto-relink yet.
        familiar_report_at(
            &state,
            json!({
                "_device": { "id": "fam-1", "name": "Workshop Mac", "kind": "familiar" },
                "modules": ["apple-home"],
                "sensors": [mk_sensor("apple-home:NEW-1", "Dry Box Sensor", Some("Eve"), Some("Eve Weather"), 42.0)]
            }),
            t0 + 10 * 60,
        )
        .unwrap();
        {
            let lib = state.library.read().unwrap();
            let (places, _) = lib.as_ref().unwrap().list_records(RecordKind::Place).unwrap();
            assert_eq!(
                places[0].record.pointer("/sensor/id").and_then(Value::as_str),
                Some("apple-home:OLD-1")
            );
        }

        // 16 minutes after t0 (>= 15 min silence): single exact match auto-relinks!
        familiar_report_at(
            &state,
            json!({
                "_device": { "id": "fam-1", "name": "Workshop Mac", "kind": "familiar" },
                "modules": ["apple-home"],
                "sensors": [mk_sensor("apple-home:NEW-1", "Dry Box Sensor", Some("Eve"), Some("Eve Weather"), 43.0)]
            }),
            t0 + 16 * 60,
        )
        .unwrap();

        let lib = state.library.read().unwrap();
        let lib = lib.as_ref().unwrap();
        let (places, _) = lib.list_records(RecordKind::Place).unwrap();
        assert_eq!(
            places[0].record.pointer("/sensor/id").and_then(Value::as_str),
            Some("apple-home:NEW-1")
        );

        // History readings (old + new) both resolve to apple-home:NEW-1.
        let readings = readings_in_lib(lib, 7, t0 + 16 * 60).unwrap();
        assert_eq!(readings.len(), 2);
        assert!(readings.iter().all(|r| r.id == "apple-home:NEW-1"));
        assert_eq!(readings[0].rh, Some(41.0));
        assert_eq!(readings[1].rh, Some(43.0));

        // Notice was written with the expected title.
        let notices = lib.store().list("notices/").unwrap();
        assert_eq!(notices.len(), 1);
        let bytes = lib.store().read(&notices[0].path).unwrap().unwrap();
        let notice: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(
            notice.get("title").and_then(Value::as_str),
            Some("Re-linked Dry Box Sensor (its id changed)")
        );
    }

    #[test]
    fn homebridge_two_matches_do_not_guess_and_surface_prompt_and_different_maker_no_relink() {
        let (_dir, state) = test_state();
        let t0 = 1_750_000_000_i64;
        save_place_with_sensor(
            &state,
            "cab-1",
            "Cabinet A",
            "homebridge",
            "homebridge:OLD-HB",
            "Cabinet Sensor",
            Some("Aqara"),
            Some("WSDCGQ11LM"),
        );

        // Initial poll at t0.
        process_homebridge_poll(
            &state,
            &[mk_sensor("homebridge:OLD-HB", "Cabinet Sensor", Some("Aqara"), Some("WSDCGQ11LM"), 38.0)],
            t0,
        )
        .unwrap();

        // 20 minutes later, only a DIFFERENT maker matches -> must NOT relink.
        process_homebridge_poll(
            &state,
            &[mk_sensor("homebridge:DIFF-MAKER", "Cabinet Sensor", Some("Govee"), Some("WSDCGQ11LM"), 39.0)],
            t0 + 20 * 60,
        )
        .unwrap();
        {
            let lib = state.library.read().unwrap();
            let (places, _) = lib.as_ref().unwrap().list_records(RecordKind::Place).unwrap();
            assert_eq!(
                places[0].record.pointer("/sensor/id").and_then(Value::as_str),
                Some("homebridge:OLD-HB")
            );
            assert!(relink_candidates_now(&state, t0 + 20 * 60).unwrap().is_empty());
        }

        // Now TWO exact (name, maker, model) matches appear -> must NOT auto-relink, must surface prompt!
        process_homebridge_poll(
            &state,
            &[
                mk_sensor("homebridge:CAND-1", "Cabinet Sensor", Some("Aqara"), Some("WSDCGQ11LM"), 40.0),
                mk_sensor("homebridge:CAND-2", "Cabinet Sensor", Some("Aqara"), Some("WSDCGQ11LM"), 41.0),
            ],
            t0 + 25 * 60,
        )
        .unwrap();
        {
            let lib = state.library.read().unwrap();
            let (places, _) = lib.as_ref().unwrap().list_records(RecordKind::Place).unwrap();
            assert_eq!(
                places[0].record.pointer("/sensor/id").and_then(Value::as_str),
                Some("homebridge:OLD-HB")
            );
        }
        let prompts = relink_candidates_now(&state, t0 + 25 * 60).unwrap();
        assert_eq!(prompts.len(), 1);
        assert_eq!(prompts[0].old_id, "homebridge:OLD-HB");
        assert_eq!(prompts[0].candidates.len(), 2);

        // Confirming candidate 2 re-links and preserves history.
        relink_confirm_now(
            &state,
            "homebridge:OLD-HB".into(),
            "homebridge:CAND-2".into(),
            Some("Cabinet Sensor".into()),
            Some("Aqara".into()),
            Some("WSDCGQ11LM".into()),
        )
        .unwrap();
        let lib = state.library.read().unwrap();
        let lib = lib.as_ref().unwrap();
        let (places, _) = lib.list_records(RecordKind::Place).unwrap();
        assert_eq!(
            places[0].record.pointer("/sensor/id").and_then(Value::as_str),
            Some("homebridge:CAND-2")
        );
        let readings = readings_in_lib(lib, 7, t0 + 25 * 60).unwrap();
        assert_eq!(readings.len(), 1);
        assert_eq!(readings[0].id, "homebridge:CAND-2");
    }
}
