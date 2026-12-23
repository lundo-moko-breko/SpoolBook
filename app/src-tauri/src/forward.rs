//! Desktop-only syslog / SIEM log forwarding commands and library save hooks (Lore L8).
//!
//! Destinations live in `settings.json` (never the synced library). A TLS
//! client identity (certificate + private key PEM) lives only in the system
//! keychain, under `forward-client-<destination id>`; settings hold just that
//! reference.

use std::collections::BTreeMap;

use chrono::{DateTime, Utc};
use serde_json::Value;
use spoolbook_core::library::RecordKind;
use spoolbook_forward::{Category, DestStatus, Destination, LogEvent, Severity, TransportKind};
use tauri::State;

use crate::{save_settings, AppState, CmdResult};

fn parse_utc(s: Option<&str>) -> DateTime<Utc> {
    s.and_then(|raw| DateTime::parse_from_rfc3339(raw).ok())
        .map(|dt| dt.with_timezone(&Utc))
        .unwrap_or_else(Utc::now)
}

fn str_field<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty())
}

fn single_line(s: &str) -> String {
    s.replace(['\r', '\n'], " ").trim().to_string()
}

/// Builds a `LogEvent` from a successfully saved library record, or returns `None`
/// if this record kind / state should not be forwarded.
///
/// Private `RecordKind::Note` records are NEVER forwarded.
pub(crate) fn event_from_saved(kind: RecordKind, record: &Value) -> Option<LogEvent> {
    match kind {
        // Notes are strictly private and must never leave the device via log forwarding.
        RecordKind::Note => None,
        RecordKind::AlertLog => {
            let id = str_field(record, "id")?;
            let how = str_field(record, "how").unwrap_or("logged");
            let notice = str_field(record, "notice").unwrap_or("");
            let nkind = str_field(record, "kind").unwrap_or("alert");
            let title = str_field(record, "title").unwrap_or("Alert");
            let level = str_field(record, "level").unwrap_or("info");

            let severity = match level {
                "critical" => Severity::Critical,
                "warning" => Severity::Warning,
                _ => Severity::Info,
            };
            let category = if matches!(nkind, "restock" | "spool_exposed") {
                Category::Stock
            } else {
                Category::Alert
            };
            let action = format!("alert.{how}");
            let at = parse_utc(str_field(record, "cleared_at").or_else(|| str_field(record, "at")));

            let mut fields = BTreeMap::new();
            fields.insert("alert".to_string(), id.to_string());
            if !notice.is_empty() {
                fields.insert("notice".to_string(), notice.to_string());
            }
            fields.insert("kind".to_string(), nkind.to_string());
            fields.insert("how".to_string(), how.to_string());
            if let Some(about) = record.get("about").and_then(Value::as_object) {
                for key in ["printer", "spool", "file"] {
                    if let Some(val) = about.get(key).and_then(Value::as_str).filter(|s| !s.is_empty()) {
                        fields.insert(key.to_string(), val.to_string());
                    }
                }
            }

            Some(LogEvent {
                id: format!("alert_log:{id}:{how}"),
                at,
                category,
                severity,
                action,
                message: single_line(&format!("{title} ({how})")),
                fields,
            })
        }
        RecordKind::Ticket => {
            let id = str_field(record, "id")?;
            let status = str_field(record, "status").unwrap_or("open");
            let tkind = str_field(record, "kind").unwrap_or("break_fix");
            let title = str_field(record, "title").unwrap_or("Ticket");
            let companion = str_field(record, "companion").unwrap_or("");
            let down = record.get("down").and_then(Value::as_bool).unwrap_or(false);

            let severity = if status == "resolved" {
                Severity::Notice
            } else if down {
                Severity::Error
            } else {
                Severity::Warning
            };
            let action = match status {
                "open" => "ticket.opened".to_string(),
                "resolved" => "ticket.resolved".to_string(),
                other => format!("ticket.{other}"),
            };
            let at = parse_utc(
                str_field(record, "resolved_at")
                    .or_else(|| str_field(record, "updated_at"))
                    .or_else(|| str_field(record, "opened_at")),
            );

            let mut fields = BTreeMap::new();
            fields.insert("ticket".to_string(), id.to_string());
            fields.insert("status".to_string(), status.to_string());
            fields.insert("kind".to_string(), tkind.to_string());
            if !companion.is_empty() {
                fields.insert("printer".to_string(), companion.to_string());
            }
            fields.insert("down".to_string(), down.to_string());

            Some(LogEvent {
                id: format!("ticket:{id}:{status}:{down}"),
                at,
                category: Category::Ticket,
                severity,
                action,
                message: single_line(&format!("Ticket {title} ({status})")),
                fields,
            })
        }
        RecordKind::Maintenance => {
            let id = str_field(record, "id")?;
            let last_done = record.get("last_done").and_then(Value::as_object)?;
            let done_at = last_done
                .get("at")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())?;
            let companion = str_field(record, "companion").unwrap_or("");
            let task = str_field(record, "task").unwrap_or("Maintenance");

            let mut fields = BTreeMap::new();
            fields.insert("maintenance".to_string(), id.to_string());
            if !companion.is_empty() {
                fields.insert("printer".to_string(), companion.to_string());
            }
            fields.insert("task".to_string(), single_line(task));
            if let Some(by) = last_done.get("by").and_then(Value::as_str).filter(|s| !s.is_empty()) {
                fields.insert("by".to_string(), by.to_string());
            }

            let msg = if companion.is_empty() {
                format!("Maintenance done: {task}")
            } else {
                format!("Maintenance done on {companion}: {task}")
            };

            Some(LogEvent {
                id: format!("maintenance:{id}:done:{done_at}"),
                at: parse_utc(Some(done_at)),
                category: Category::Maintenance,
                severity: Severity::Notice,
                action: "maintenance.done".to_string(),
                message: single_line(&msg),
                fields,
            })
        }
        RecordKind::Print => {
            let id = str_field(record, "id")?;
            let status = str_field(record, "status").unwrap_or("unknown");
            let verdict = str_field(record, "verdict");
            if !matches!(status, "completed" | "cancelled" | "error") && verdict.is_none() {
                return None;
            }
            let companion = str_field(record, "companion").unwrap_or("");
            let file = str_field(record, "file");

            let failed = status == "error" || verdict == Some("failed");
            let severity = if failed {
                Severity::Error
            } else if status == "cancelled" {
                Severity::Warning
            } else {
                Severity::Info
            };
            let action = if failed {
                "print.failed"
            } else if status == "cancelled" {
                "print.cancelled"
            } else {
                "print.finished"
            };
            let at = parse_utc(
                str_field(record, "end")
                    .or_else(|| str_field(record, "updated_at"))
                    .or_else(|| str_field(record, "start")),
            );

            let mut fields = BTreeMap::new();
            fields.insert("print".to_string(), id.to_string());
            if !companion.is_empty() {
                fields.insert("printer".to_string(), companion.to_string());
            }
            fields.insert("status".to_string(), status.to_string());
            if let Some(v) = verdict {
                fields.insert("verdict".to_string(), v.to_string());
            }
            if let Some(f) = file {
                fields.insert("file".to_string(), single_line(f));
            }
            if let Some(g) = record.get("used_g").and_then(Value::as_f64) {
                fields.insert("used_g".to_string(), format!("{g:.1}"));
            }

            let label = file.unwrap_or(id);
            let verdict_note = verdict.map(|v| format!(" (verdict: {v})")).unwrap_or_default();
            let msg = if companion.is_empty() {
                format!("Print {label}: {status}{verdict_note}")
            } else {
                format!("Print {label} on {companion}: {status}{verdict_note}")
            };

            Some(LogEvent {
                id: format!("print:{id}:{status}:{}", verdict.unwrap_or("-")),
                at,
                category: Category::Print,
                severity,
                action: action.to_string(),
                message: single_line(&msg),
                fields,
            })
        }
        _ => None,
    }
}

/// Submits a forwarding event if the saved record kind is eligible.
pub(crate) fn on_record_saved(state: &AppState, kind: RecordKind, record: &Value) {
    if let Some(event) = event_from_saved(kind, record) {
        state.forwarder.submit(event);
    }
}

pub(crate) fn forward_set_now(state: &AppState, destinations: Vec<Destination>) -> CmdResult<Vec<Destination>> {
    for d in &destinations {
        if d.id.trim().is_empty() {
            return Err("Each destination needs an id.".into());
        }
        if d.name.trim().is_empty() {
            return Err("Each destination needs a name.".into());
        }
        if d.host.trim().is_empty() {
            return Err(format!("Destination \"{}\" needs a host.", d.name));
        }
        if d.port == 0 {
            return Err(format!("Destination \"{}\" needs a port between 1 and 65535.", d.name));
        }
        if d.transport == TransportKind::Tls && d.enabled {
            // Catch a bad CA paste now instead of as a retry loop later.
            spoolbook_forward::client_config(d.tls.as_ref(), None).map_err(|e| format!("Destination \"{}\": {e}", d.name))?;
        }
    }
    let settings = {
        let mut s = state.settings.lock().unwrap();
        s.forward_destinations = destinations.clone();
        s.clone()
    };
    save_settings(state, &settings)?;
    state.forwarder.reconfigure(destinations.clone());
    Ok(destinations)
}

#[tauri::command]
pub(crate) fn forward_get(state: State<'_, AppState>) -> Vec<Destination> {
    state.settings.lock().unwrap().forward_destinations.clone()
}

#[tauri::command]
pub(crate) fn forward_set(state: State<'_, AppState>, destinations: Vec<Destination>) -> CmdResult<Vec<Destination>> {
    forward_set_now(&state, destinations)
}

#[tauri::command]
pub(crate) fn forward_status(state: State<'_, AppState>) -> Vec<DestStatus> {
    state.forwarder.status()
}

fn identity_entry(reference: &str) -> CmdResult<keyring::Entry> {
    keyring::Entry::new(crate::KEYCHAIN_SERVICE, &format!("forward-client-{reference}")).map_err(|e| format!("Keychain: {e}").into())
}

/// Lets the forwarder read TLS client identities from the keychain.
pub(crate) fn install_identity_loader() {
    spoolbook_forward::set_identity_loader(Some(std::sync::Arc::new(|reference: &str| {
        identity_entry(reference)
            .map_err(|e| e.to_string())?
            .get_password()
            .map_err(|_| "The client certificate for this destination is missing from the keychain. Load it again in Settings.".to_string())
    })));
}

/// Stores a TLS client identity (PEM certificate chain + private key) in the
/// keychain for a destination and returns the reference to save on it. The PEM
/// is checked first and never written anywhere else.
#[tauri::command]
pub(crate) fn forward_set_client_identity(id: String, pem: String) -> CmdResult<String> {
    if id.trim().is_empty() || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        return Err("That destination id can't hold a certificate.".into());
    }
    spoolbook_forward::parse_identity(&pem).map_err(|e| e.to_string())?;
    identity_entry(&id)?.set_password(&pem).map_err(|e| format!("Keychain: {e}"))?;
    Ok(id)
}

/// Removes a destination's TLS client identity from the keychain.
#[tauri::command]
pub(crate) fn forward_clear_client_identity(id: String) -> CmdResult<()> {
    match identity_entry(&id)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(format!("Keychain: {e}").into()),
    }
}

#[tauri::command]
pub(crate) fn forward_test(state: State<'_, AppState>, id: String) -> CmdResult<()> {
    state.forwarder.send_test(&id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::UdpSocket;
    use std::sync::{Arc, Mutex, RwLock};
    use std::time::Duration;

    use serde_json::json;
    use spoolbook_core::library::Library;
    use spoolbook_core::store::FolderStore;
    use spoolbook_forward::{Format, Forwarder, TlsOptions};

    use crate::{save_now, Settings};

    fn test_state(dests: Vec<Destination>) -> (tempfile::TempDir, AppState) {
        let dir = tempfile::tempdir().unwrap();
        let lib_dir = dir.path().join("library");
        std::fs::create_dir_all(&lib_dir).unwrap();
        let lib = Library::open_or_create(Box::new(FolderStore::new(&lib_dir)), "Test").unwrap();
        let settings_path = dir.path().join("config").join("settings.json");
        let index_dir = dir.path().join("data").join("index");
        let state_dir = dir.path().join("data");
        let mut settings = Settings::default();
        settings.device_id = "test-mac".into();
        settings.forward_destinations = dests.clone();

        let state = AppState {
            settings: Mutex::new(settings),
            library: RwLock::new(Some(lib)),
            lore_dir: dir.path().join("lore"),
            settings_path,
            index_dir,
            hub: Mutex::new(None),
            hub_error: Mutex::new(None),
            hub_stage: Mutex::new(None),
            sensor_poll: Mutex::new(None),
            sensor_error: Mutex::new(None),
            last_homebridge_sensors: Mutex::new(Vec::new()),
            reagents_cache: Mutex::new(None),
            forwarder: Arc::new(Forwarder::open(&state_dir, dests)),
            #[cfg(desktop)]
            keep_awake: Mutex::new(crate::keep_awake::KeepAwakeController::new_platform(false)),
            ble: Arc::new(crate::ble::BleManager::new()),
        };
        (dir, state)
    }

    fn udp_dest(port: u16) -> Destination {
        Destination {
            id: "local-udp".into(),
            name: "Local UDP".into(),
            enabled: true,
            host: "127.0.0.1".into(),
            port,
            transport: TransportKind::Udp,
            format: Format::JsonLines,
            min_severity: Severity::Debug,
            categories: vec![
                Category::Alert,
                Category::Ticket,
                Category::Maintenance,
                Category::Print,
                Category::Stock,
                Category::Device,
                Category::Audit,
            ],
            tls: None,
            secret_ref: None,
        }
    }

    #[test]
    fn note_save_submits_nothing() {
        let sock = UdpSocket::bind("127.0.0.1:0").unwrap();
        sock.set_read_timeout(Some(Duration::from_millis(250))).unwrap();
        let port = sock.local_addr().unwrap().port();
        let (_dir, state) = test_state(vec![udp_dest(port)]);

        let note = json!({
            "id": "private-secret-note",
            "schema": 1,
            "kind": "note",
            "title": "Private shop notes",
            "body": "TOP SECRET NOTE TEXT DO NOT FORWARD",
            "visibility": "private",
            "created_at": "2026-12-21T10:00:00Z"
        });
        let saved = save_now(&state, RecordKind::Note, note, None, None, None).unwrap();
        assert!(event_from_saved(RecordKind::Note, &saved.record).is_none());

        let mut buf = [0u8; 2048];
        assert!(sock.recv_from(&mut buf).is_err(), "note save must never emit a forwarded packet");
        let st = state.forwarder.status();
        assert_eq!(st[0].queued, 0);
        assert_eq!(st[0].sent, 0);
    }

    #[test]
    fn same_record_saved_twice_gives_one_event() {
        let sock = UdpSocket::bind("127.0.0.1:0").unwrap();
        sock.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
        let port = sock.local_addr().unwrap().port();
        let (_dir, state) = test_state(vec![udp_dest(port)]);

        let ticket = json!({
            "id": "hotend-clog",
            "schema": 1,
            "title": "Hotend clog",
            "status": "open",
            "kind": "break_fix",
            "companion": "bambu-a1",
            "down": true,
            "opened_at": "2026-12-21T10:00:00Z"
        });
        let first = save_now(&state, RecordKind::Ticket, ticket.clone(), None, None, None).unwrap();

        let mut buf = [0u8; 4096];
        let (n, _) = sock.recv_from(&mut buf).unwrap();
        let line: Value = serde_json::from_slice(&buf[..n]).unwrap();
        assert_eq!(line["id"], "ticket:hotend-clog:open:true");
        assert_eq!(line["action"], "ticket.opened");

        // Re-save the same ticket with the same status/down state.
        let mut updated = ticket;
        updated["tags"] = json!(["hotend"]);
        let _second = save_now(&state, RecordKind::Ticket, updated, Some(first.path), Some(first.version), None).unwrap();

        sock.set_read_timeout(Some(Duration::from_millis(250))).unwrap();
        assert!(sock.recv_from(&mut buf).is_err(), "re-saving unchanged ticket status must not emit a duplicate event");

        for _ in 0..20 {
            if state.forwarder.status()[0].sent == 1 {
                break;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        assert_eq!(state.forwarder.status()[0].sent, 1);
    }

    #[test]
    fn tls_with_a_bad_ca_is_refused_and_options_are_kept() {
        let (_dir, state) = test_state(vec![]);
        let mut tls_dest = Destination {
            id: "tls-siem".into(),
            name: "TLS SIEM".into(),
            enabled: true,
            host: "siem.example.lan".into(),
            port: 6514,
            transport: TransportKind::Tls,
            format: Format::Rfc5424,
            min_severity: Severity::Info,
            categories: vec![Category::Alert],
            tls: Some(TlsOptions {
                ca_pem: Some("-----BEGIN CERTIFICATE-----".into()),
                server_name: Some("siem.example.lan".into()),
                client_cert_ref: Some("siem-client-cert".into()),
            }),
            secret_ref: Some("siem-token-key".into()),
        };

        assert!(forward_set_now(&state, vec![tls_dest.clone()]).is_err());

        tls_dest.enabled = false;
        let saved = forward_set_now(&state, vec![tls_dest.clone()]).unwrap();
        assert_eq!(saved[0].tls, tls_dest.tls);
        assert_eq!(saved[0].secret_ref, tls_dest.secret_ref);
    }
}
