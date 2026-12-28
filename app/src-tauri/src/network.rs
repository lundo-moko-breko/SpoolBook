//! Find printers on my network (spec, "Find printers on my network"):
//! opt-in, off by default. This computer can look when asked, and paired
//! Familiars look every 15 minutes with their "network" ability on. What each
//! one saw is kept in the library (`network/seen/<who>.json`, and in each
//! Familiar's report), and `network_finds` puts them together. Nothing is
//! linked to a printer here; the app suggests and the person decides.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use spoolbook_core::library::{now_rfc3339, Library, RecordKind};
use spoolbook_core::store::Expect;
use spoolbook_discovery::Find;
use std::sync::Arc;

use tauri::State;

use crate::{err, AppState, CmdResult};

const SETTINGS_ID: &str = "network";
const SEEN_DIR: &str = "network/seen/";

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct NetworkSettings {
    /// Looking for printers is allowed at all.
    #[serde(default)]
    pub enabled: bool,
    /// Also check every address on the local network for printer ports.
    #[serde(default)]
    pub sweep: bool,
    /// Finds the person chose to hide (by MAC, serial or address).
    #[serde(default)]
    pub hidden: Vec<String>,
}

fn settings_record(lib: &Library) -> Option<(Value, String, String)> {
    lib.list_records(RecordKind::Setting).ok()?.0.into_iter().find(|r| r.record.get("id").and_then(Value::as_str) == Some(SETTINGS_ID)).map(|r| (r.record, r.path, r.version))
}

fn settings_of(lib: &Library) -> NetworkSettings {
    settings_record(lib).and_then(|(r, _, _)| serde_json::from_value(r).ok()).unwrap_or_default()
}

#[tauri::command]
pub fn network_settings(state: State<'_, Arc<AppState>>) -> CmdResult<NetworkSettings> {
    let lib = state.library.read().unwrap();
    let lib = lib.as_ref().ok_or("Choose a library folder first (Hub Settings › Library).")?;
    Ok(settings_of(lib))
}

#[tauri::command]
pub fn network_settings_save(state: State<'_, Arc<AppState>>, settings: NetworkSettings) -> CmdResult<NetworkSettings> {
    let lib = state.library.read().unwrap();
    let lib = lib.as_ref().ok_or("Choose a library folder first (Hub Settings › Library).")?;
    let device = state.settings.lock().unwrap().device_id.clone();
    let (record, path, version) = match settings_record(lib) {
        Some((r, p, v)) => (r, Some(p), Some(v)),
        None => (json!({ "id": SETTINGS_ID }), None, None),
    };
    let mut record = record;
    let mut s = settings;
    s.hidden.sort();
    s.hidden.dedup();
    s.hidden.truncate(500);
    record["enabled"] = json!(s.enabled);
    record["sweep"] = json!(s.sweep);
    record["hidden"] = json!(s.hidden);
    lib.save_record(RecordKind::Setting, record, path.as_deref(), version, &device).map_err(err)?;
    Ok(s)
}

/// What one computer or Familiar saw on its last look.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Seen {
    /// Who looked: this computer's device id, or the Familiar's id.
    pub by: String,
    pub by_name: String,
    /// When (UTC).
    pub t: String,
    pub finds: Vec<Find>,
    #[serde(default)]
    pub notes: Vec<String>,
    #[serde(default)]
    pub checked: usize,
}

/// Looks for printers from this computer now, and keeps what it saw.
#[tauri::command]
pub async fn network_scan(state: State<'_, Arc<AppState>>) -> CmdResult<Seen> {
    let (sweep, device) = {
        let lib = state.library.read().unwrap();
        let lib = lib.as_ref().ok_or("Choose a library folder first (Hub Settings › Library).")?;
        let s = settings_of(lib);
        if !s.enabled {
            return Err("Turn on “Find printers on my network” first.".into());
        }
        (s.sweep, state.settings.lock().unwrap().device_id.clone())
    };
    let scan = tauri::async_runtime::spawn_blocking(move || spoolbook_discovery::scan(&spoolbook_discovery::Options { sweep, ..Default::default() }))
        .await
        .map_err(|e| e.to_string())?;
    let name = gethostname::gethostname().to_string_lossy().trim_end_matches(".local").to_string();
    let seen = Seen { by: device.clone(), by_name: name, t: now_rfc3339(), finds: scan.finds, notes: scan.notes, checked: scan.checked };
    let lib = state.library.read().unwrap();
    let lib = lib.as_ref().ok_or("The library was closed.")?;
    let id: String = device.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-').take(80).collect();
    lib.store().write(&format!("{SEEN_DIR}{id}.json"), &serde_json::to_vec_pretty(&seen).map_err(err)?, Expect::Any).map_err(err)?;
    Ok(seen)
}

/// One printer on the network, as everyone who looked saw it.
#[derive(Debug, Clone, Serialize)]
pub struct NetFind {
    #[serde(flatten)]
    pub find: Find,
    /// Stable key: MAC, else serial, else address.
    pub key: String,
    /// When it was last seen (UTC).
    pub t: String,
    /// Who saw it.
    pub by: Vec<String>,
    pub hidden: bool,
}

pub fn key_of(f: &Find) -> String {
    if let Some(m) = &f.mac {
        format!("mac:{m}")
    } else if let Some(s) = &f.serial {
        format!("serial:{s}")
    } else {
        format!("ip:{}", f.ip)
    }
}

/// Everything seen, by this computer and by Familiars, newest first per key.
#[tauri::command]
pub fn network_finds(state: State<'_, Arc<AppState>>) -> CmdResult<Vec<NetFind>> {
    let mut all: Vec<Seen> = Vec::new();
    {
        let lib = state.library.read().unwrap();
        let lib = lib.as_ref().ok_or("Choose a library folder first (Hub Settings › Library).")?;
        for e in lib.store().list(SEEN_DIR).map_err(err)? {
            if let Some(b) = lib.store().read(&e.path).map_err(err)? {
                if let Ok(s) = serde_json::from_slice::<Seen>(&b) {
                    all.push(s);
                }
            }
        }
    }
    for f in crate::sensors::familiars_now(&state)? {
        if let Some(p) = f.printers {
            all.push(Seen { by: f.id, by_name: f.name, t: f.t, finds: p, notes: vec![], checked: 0 });
        }
    }
    let hidden = {
        let lib = state.library.read().unwrap();
        lib.as_ref().map(settings_of).unwrap_or_default().hidden
    };
    // A look saved before a scanner fix may list this computer itself.
    let own: Vec<String> = spoolbook_discovery::own_addresses().iter().map(|i| i.to_string()).collect();
    for s in &mut all {
        if s.finds.iter().any(|f| own.contains(&f.ip)) {
            s.finds.retain(|f| !own.contains(&f.ip));
        }
    }
    // Oldest first, so newer sightings win.
    all.sort_by(|a, b| a.t.cmp(&b.t));
    let mut out: Vec<NetFind> = Vec::new();
    for s in all {
        for f in s.finds {
            let key = key_of(&f);
            // The same printer seen by MAC by one and by serial by another.
            let i = out.iter().position(|o| o.key == key || (f.serial.is_some() && o.find.serial == f.serial) || (f.mac.is_some() && o.find.mac == f.mac));
            match i {
                Some(i) => {
                    let o = &mut out[i];
                    let by = std::mem::take(&mut o.by);
                    let old = std::mem::replace(&mut o.find, f);
                    o.find.mac = o.find.mac.take().or(old.mac);
                    o.find.serial = o.find.serial.take().or(old.serial);
                    o.find.model_code = o.find.model_code.take().or(old.model_code);
                    o.find.name = o.find.name.take().or(old.name);
                    o.key = key_of(&o.find);
                    o.t = s.t.clone();
                    o.by = by;
                    if !o.by.contains(&s.by_name) {
                        o.by.push(s.by_name.clone());
                    }
                }
                None => out.push(NetFind { key, find: f, t: s.t.clone(), by: vec![s.by_name.clone()], hidden: false }),
            }
        }
    }
    for o in &mut out {
        o.hidden = hidden.iter().any(|h| *h == o.key || Some(h.as_str()) == o.find.mac.as_deref().map(|m| format!("mac:{m}")).as_deref());
    }
    out.sort_by(|a, b| b.find.sure.cmp(&a.find.sure).then_with(|| a.find.ip.cmp(&b.find.ip)));
    Ok(out)
}

/// Checks a Familiar's list of printers before it's kept.
pub fn clean_finds(v: Vec<Find>) -> Vec<Find> {
    let short = |s: Option<String>, n: usize| s.map(|s| s.chars().take(n).collect::<String>());
    v.into_iter()
        .filter(|f| f.ip.parse::<std::net::Ipv4Addr>().is_ok())
        .take(100)
        .map(|f| Find {
            mac: f.mac.and_then(|m| spoolbook_discovery::norm_mac(&m)),
            kind: f.kind.chars().take(20).collect(),
            maker: short(f.maker, 40),
            model: short(f.model, 60),
            model_code: short(f.model_code, 30),
            name: short(f.name, 80),
            serial: short(f.serial, 60),
            firmware: short(f.firmware, 40),
            host: short(f.host, 120),
            ports: f.ports.into_iter().take(16).collect(),
            how: f.how.into_iter().take(6).map(|h| h.chars().take(30).collect()).collect(),
            ..f
        })
        .collect()
}
