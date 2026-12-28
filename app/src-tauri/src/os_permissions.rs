//! OS permissions and system checks for this computer (desktop-only).
//!
//! Strictly local to this computer: never exposed through the Hub to phones
//! or other devices, never triggers OS permission prompts, and never writes
//! or creates keychain entries during a check.

use std::path::{Path, PathBuf};

use serde::Serialize;
use serde_json::Value;
use spoolbook_core::library::RecordKind;
use spoolbook_scrying::net::{is_private_host, MACOS_LAN_BLOCKED};
use std::sync::Arc;

use tauri::State;

use crate::{AppState, KEYCHAIN_SERVICE};

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct PermissionCheck {
    /// Stable identifier: `"local_network"`, `"keychain"`, `"notifications"`,
    /// `"camera"`, `"login_item"`, `"firewall"`.
    pub id: &'static str,
    pub label: String,
    /// `"ok"` | `"blocked"` | `"unknown"` | `"not_needed"`
    pub state: &'static str,
    /// One plain sentence on what we saw.
    pub detail: String,
    /// One plain sentence on what to do.
    pub fix: Option<String>,
    /// Deep link the "Open settings" button opens (always from our allowlist).
    pub settings_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct PermissionGroup {
    /// `"app"` | `"service:hub"` | `"service:familiar"`
    pub id: String,
    /// `"SpoolBook app"`, `"Hub service"`, `"Familiar helper"`
    pub label: String,
    /// `"app"` | `"launch_agent"` | `"launch_daemon"` | `"windows_service"` | `"systemd_unit"`
    pub kind: &'static str,
    pub installed: bool,
    /// `None` when we can't tell.
    pub running: Option<bool>,
    pub checks: Vec<PermissionCheck>,
}

/// Allowlisted system settings URLs by OS and check id.
/// `os_open_settings` only ever opens URLs returned by this table.
fn allowlisted_url_for_os(os: &str, id: &str) -> Option<&'static str> {
    match (os, id) {
        ("macos", "local_network") => {
            Some("x-apple.systempreferences:com.apple.preference.security?Privacy_LocalNetwork")
        }
        ("macos", "notifications") => {
            Some("x-apple.systempreferences:com.apple.Notifications-Settings.extension")
        }
        ("macos", "camera") => {
            Some("x-apple.systempreferences:com.apple.preference.security?Privacy_Camera")
        }
        ("macos", "login_item") => {
            Some("x-apple.systempreferences:com.apple.LoginItems-Settings.extension")
        }
        ("windows", "firewall") => Some("ms-settings:windowsdefender"),
        _ => None,
    }
}

fn allowlisted_url(id: &str) -> Option<&'static str> {
    allowlisted_url_for_os(std::env::consts::OS, id)
}

#[derive(Debug, Clone)]
struct PrinterObservation {
    host: Option<String>,
    online: bool,
    problem: Option<String>,
}

fn is_macos_lan_blocked_message(problem: &str) -> bool {
    problem == MACOS_LAN_BLOCKED
        || problem.contains(MACOS_LAN_BLOCKED)
        || problem.starts_with("macOS is blocking SpoolBook")
}

/// Maps observed printer connection state to the macOS Local Network check.
fn check_local_network_macos(observations: &[PrinterObservation]) -> PermissionCheck {
    let settings_url = allowlisted_url_for_os("macos", "local_network").map(String::from);

    if observations
        .iter()
        .any(|o| o.problem.as_deref().is_some_and(is_macos_lan_blocked_message))
    {
        return PermissionCheck {
            id: "local_network",
            label: "Local Network".into(),
            state: "blocked",
            detail: "macOS blocked SpoolBook from reaching a printer on your local network.".into(),
            fix: Some(
                "Turn SpoolBook on in System Settings › Privacy & Security › Local Network, then reopen SpoolBook. If it is already on after an update, toggle it off and back on.".into(),
            ),
            settings_url,
        };
    }

    if observations
        .iter()
        .any(|o| o.online && o.host.as_deref().is_some_and(is_private_host))
    {
        return PermissionCheck {
            id: "local_network",
            label: "Local Network".into(),
            state: "ok",
            detail: "SpoolBook reached at least one printer on your local network.".into(),
            fix: None,
            settings_url,
        };
    }

    PermissionCheck {
        id: "local_network",
        label: "Local Network".into(),
        state: "unknown",
        detail: "No local-network printer has been checked yet in this session.".into(),
        fix: Some(
            "Open Printer monitor or test a printer connection. If macOS blocks it, turn SpoolBook on in System Settings › Privacy & Security › Local Network.".into(),
        ),
        settings_url,
    }
}

/// Collects candidate keychain account names that SpoolBook may already have saved,
/// strictly for read-only probing (never creates or writes entries).
fn existing_keychain_accounts(state: &AppState) -> Vec<String> {
    let mut accounts = Vec::new();
    if let Ok(lib_guard) = state.library.read() {
        if let Some(lib) = lib_guard.as_ref() {
            accounts.push(format!("ca-key-{}", lib.info.id));
            accounts.push(format!("homebridge-{}", lib.info.id));
            if let Ok((companions, _)) = lib.list_records(RecordKind::Companion) {
                for rec in companions {
                    let is_bambu = rec
                        .record
                        .pointer("/scrying/kind")
                        .and_then(Value::as_str)
                        == Some("bambu");
                    if is_bambu {
                        if let Some(id) = rec.record.get("id").and_then(Value::as_str) {
                            accounts.push(format!("bambu-{id}"));
                        }
                    }
                }
            }
        }
    }
    if let Ok(settings) = state.settings.lock() {
        for dest in &settings.forward_destinations {
            if let Some(cert_ref) = dest
                .tls
                .as_ref()
                .and_then(|t| t.client_cert_ref.as_deref())
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                accounts.push(format!("forward-client-{cert_ref}"));
            }
        }
    }
    accounts
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum KeychainProbe {
    Ok,
    NoEntry,
    Blocked(String),
}

fn check_keychain_from_probe(probe: KeychainProbe) -> PermissionCheck {
    match probe {
        KeychainProbe::Ok => PermissionCheck {
            id: "keychain",
            label: "Keychain".into(),
            state: "ok",
            detail: "SpoolBook's saved keys are in the macOS Keychain. This page only checks they're there; it doesn't open them.".into(),
            fix: Some(
                "If macOS asks for Keychain access again after a new build, choose Always Allow so it stops prompting.".into(),
            ),
            settings_url: None,
        },
        KeychainProbe::NoEntry => PermissionCheck {
            id: "keychain",
            label: "Keychain".into(),
            state: "unknown",
            detail: "No SpoolBook secret is saved in the Keychain on this computer yet.".into(),
            fix: Some(
                "SpoolBook uses the Keychain for the Hub key, Bambu access codes, and Homebridge logins. When macOS asks after an update, choose Always Allow.".into(),
            ),
            settings_url: None,
        },
        KeychainProbe::Blocked(reason) => PermissionCheck {
            id: "keychain",
            label: "Keychain".into(),
            state: "blocked",
            detail: format!("Couldn't look up SpoolBook's saved keys in the Keychain ({reason})."),
            fix: Some(
                "Unlock your login keychain and choose Always Allow when macOS asks whether SpoolBook may use its key.".into(),
            ),
            settings_url: None,
        },
    }
}

/// Looks for SpoolBook's keychain items by their attributes only. It never
/// asks for a secret, so macOS shows no keychain prompt and no key (such as
/// the Hub's CA key) is loaded into memory just to fill in this page.
#[cfg(target_os = "macos")]
fn probe_keychain_readonly(accounts: &[String]) -> KeychainProbe {
    use security_framework::item::{ItemClass, ItemSearchOptions, Limit};
    for account in accounts {
        let found = ItemSearchOptions::new()
            .class(ItemClass::generic_password())
            .service(KEYCHAIN_SERVICE)
            .account(account)
            .load_attributes(true)
            .limit(Limit::Max(1))
            .search();
        match found {
            Ok(items) if !items.is_empty() => return KeychainProbe::Ok,
            Ok(_) => continue,
            // errSecItemNotFound
            Err(e) if e.code() == -25300 => continue,
            Err(e) => return KeychainProbe::Blocked(e.to_string()),
        }
    }
    KeychainProbe::NoEntry
}

/// Elsewhere there's no prompt to explain, and reading secrets just to show
/// a status isn't worth it: report that nothing needs checking.
#[cfg(not(target_os = "macos"))]
fn probe_keychain_readonly(_accounts: &[String]) -> KeychainProbe {
    KeychainProbe::NoEntry
}

/// Checks whether a camera attached to this computer is in use (camera-watch running here
/// or a Familiar helper reporting a camera module).
fn local_camera_needed(state: &AppState) -> bool {
    if crate::watching::camera_watch_runs_here(state) {
        return true;
    }
    if let Ok(lib_guard) = state.library.read() {
        if let Some(lib) = lib_guard.as_ref() {
            if let Ok((recs, _)) = lib.list_records(RecordKind::Setting) {
                for r in recs {
                    if !r.path.starts_with("settings/familiar-") {
                        continue;
                    }
                    let has_camera_module = r
                        .record
                        .get("modules")
                        .and_then(Value::as_array)
                        .is_some_and(|arr| {
                            arr.iter().any(|m| {
                                m.as_str()
                                    .is_some_and(|s| s.to_ascii_lowercase().contains("camera"))
                            })
                        });
                    if has_camera_module {
                        return true;
                    }
                }
            }
        }
    }
    false
}

fn check_notifications_macos() -> PermissionCheck {
    PermissionCheck {
        id: "notifications",
        label: "Notifications".into(),
        state: "unknown",
        detail: "macOS doesn't report notification permission here without prompting.".into(),
        fix: Some(
            "Check System Settings › Notifications › SpoolBook if desktop alerts aren't appearing."
                .into(),
        ),
        settings_url: allowlisted_url_for_os("macos", "notifications").map(String::from),
    }
}

fn check_camera_macos(needed: bool) -> PermissionCheck {
    if !needed {
        return PermissionCheck {
            id: "camera",
            label: "Camera".into(),
            state: "not_needed",
            detail: "Not needed unless camera-watch or a USB camera is set up on this computer."
                .into(),
            fix: None,
            settings_url: None,
        };
    }
    PermissionCheck {
        id: "camera",
        label: "Camera".into(),
        state: "unknown",
        detail: "Camera access can't be read here without prompting macOS.".into(),
        fix: Some(
            "Turn SpoolBook on in System Settings › Privacy & Security › Camera if a USB camera feed is blank.".into(),
        ),
        settings_url: allowlisted_url_for_os("macos", "camera").map(String::from),
    }
}

fn check_login_item_macos() -> PermissionCheck {
    // SpoolBook doesn't enable an OS login item / autostart feature yet.
    PermissionCheck {
        id: "login_item",
        label: "Open at login".into(),
        state: "not_needed",
        detail: "Open at login isn't turned on for SpoolBook on this computer.".into(),
        fix: None,
        settings_url: None,
    }
}

#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn check_firewall_windows() -> PermissionCheck {
    PermissionCheck {
        id: "firewall",
        label: "Windows Firewall".into(),
        state: "unknown",
        detail: "SpoolBook can't verify Windows Defender Firewall inbound rules for Hub ports 443 and 7130 here.".into(),
        fix: Some(
            "If phones or slicers can't reach the Hub, allow SpoolBook on your private network in Windows Security › Firewall & network protection (ports 443 and 7130).".into(),
        ),
        settings_url: allowlisted_url_for_os("windows", "firewall").map(String::from),
    }
}

#[cfg_attr(any(target_os = "macos", target_os = "windows"), allow(dead_code))]
fn check_firewall_linux() -> PermissionCheck {
    PermissionCheck {
        id: "firewall",
        label: "Firewall".into(),
        state: "unknown",
        detail: "SpoolBook can't check local firewall rules automatically on Linux.".into(),
        fix: Some(
            "If phones or slicers can't reach the Hub, allow inbound traffic on ports 443 and 7130 in ufw or your firewall.".into(),
        ),
        settings_url: None,
    }
}

fn familiar_helper_path() -> Option<PathBuf> {
    let home = std::env::var_os("HOME")?;
    Some(
        PathBuf::from(home)
            .join("Library")
            .join("Application Support")
            .join("SpoolBook Familiar")
            .join("bin")
            .join("spoolbook-familiar"),
    )
}

fn familiar_group_if_present(bin_path: &Path) -> Option<PermissionGroup> {
    if !bin_path.is_file() {
        return None;
    }
    Some(PermissionGroup {
        id: "service:familiar".into(),
        label: "Familiar helper".into(),
        kind: "launch_agent",
        installed: true,
        running: None,
        checks: vec![PermissionCheck {
            id: "local_network",
            label: "Helper service".into(),
            state: "unknown",
            detail: "Familiar is installed on this computer; permission checks for background services are coming in a later update.".into(),
            fix: None,
            settings_url: None,
        }],
    })
}

/// Returns one `PermissionGroup` per installed background service on this computer.
///
/// Future service lookups go here:
/// - macOS: `launchctl` / `SMAppService` for LaunchAgents & LaunchDaemons (Hub service, Familiar).
/// - Windows: Service Control Manager (SCM) queries for installed SpoolBook services.
/// - Linux: `systemd` unit inspection (`systemctl is-active` / unit files).
fn installed_services() -> Vec<PermissionGroup> {
    let mut services = Vec::new();
    #[cfg(target_os = "macos")]
    if let Some(path) = familiar_helper_path() {
        if let Some(group) = familiar_group_if_present(&path) {
            services.push(group);
        }
    }
    services
}

fn app_checks(state: &AppState) -> Vec<PermissionCheck> {
    #[cfg(target_os = "macos")]
    {
        let observations: Vec<PrinterObservation> = crate::scrying::cached_observations()
            .into_iter()
            .map(|(host, online, problem)| PrinterObservation {
                host,
                online,
                problem,
            })
            .collect();
        let accounts = existing_keychain_accounts(state);
        let keychain_probe = probe_keychain_readonly(&accounts);
        let camera_needed = local_camera_needed(state);
        vec![
            check_local_network_macos(&observations),
            check_keychain_from_probe(keychain_probe),
            check_notifications_macos(),
            check_camera_macos(camera_needed),
            check_login_item_macos(),
        ]
    }
    #[cfg(target_os = "windows")]
    {
        let _ = state;
        vec![check_firewall_windows()]
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = state;
        vec![check_firewall_linux()]
    }
}

/// Returns OS permission groups and checks for this computer.
/// Desktop-only and strictly local (never exposed via Hub).
#[tauri::command]
pub fn os_permissions(state: State<'_, Arc<AppState>>) -> Vec<PermissionGroup> {
    let mut groups = vec![PermissionGroup {
        id: "app".into(),
        label: "SpoolBook app".into(),
        kind: "app",
        installed: true,
        running: Some(true),
        checks: app_checks(&state),
    }];
    groups.extend(installed_services());
    groups
}

/// Opens the system settings pane for a known check `id`.
/// Strictly validates `id` against our own allowlisted URL table; never accepts arbitrary URLs.
#[tauri::command]
pub fn os_open_settings(id: String) -> Result<(), String> {
    let url = allowlisted_url(&id)
        .ok_or_else(|| format!("No system settings shortcut is available for '{id}'."))?;
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(url)
            .spawn()
            .map_err(|e| format!("Couldn't open System Settings: {e}"))?;
        Ok(())
    }
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("cmd")
            .args(["/C", "start", "", url])
            .spawn()
            .map_err(|e| format!("Couldn't open Windows Settings: {e}"))?;
        Ok(())
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = url;
        Err("System settings shortcuts aren't available on this operating system.".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn local_network_maps_macos_lan_blocked_problem_to_blocked() {
        let obs = vec![
            PrinterObservation {
                host: Some("192.168.1.50".into()),
                online: true,
                problem: None,
            },
            PrinterObservation {
                host: Some("192.168.1.60".into()),
                online: false,
                problem: Some(MACOS_LAN_BLOCKED.to_string()),
            },
        ];
        let check = check_local_network_macos(&obs);
        assert_eq!(check.id, "local_network");
        assert_eq!(check.state, "blocked");
        assert!(check.fix.is_some());
        assert_eq!(
            check.settings_url.as_deref(),
            Some("x-apple.systempreferences:com.apple.preference.security?Privacy_LocalNetwork")
        );
    }

    #[test]
    fn local_network_maps_online_private_printer_to_ok() {
        let obs = vec![PrinterObservation {
            host: Some("192.168.1.50:7125".into()),
            online: true,
            problem: None,
        }];
        let check = check_local_network_macos(&obs);
        assert_eq!(check.state, "ok");
        assert!(check.fix.is_none());
    }

    #[test]
    fn local_network_maps_no_private_online_printers_to_unknown() {
        let empty = check_local_network_macos(&[]);
        assert_eq!(empty.state, "unknown");

        let public_only = check_local_network_macos(&[PrinterObservation {
            host: Some("example.com".into()),
            online: true,
            problem: None,
        }]);
        assert_eq!(public_only.state, "unknown");
    }

    #[test]
    fn keychain_probe_maps_all_states_cleanly() {
        let ok = check_keychain_from_probe(KeychainProbe::Ok);
        assert_eq!(ok.state, "ok");
        assert!(ok.fix.as_deref().unwrap().contains("Always Allow"));

        let missing = check_keychain_from_probe(KeychainProbe::NoEntry);
        assert_eq!(missing.state, "unknown");
        assert!(missing.fix.as_deref().unwrap().contains("Always Allow"));

        let blocked = check_keychain_from_probe(KeychainProbe::Blocked("user cancelled".into()));
        assert_eq!(blocked.state, "blocked");
        assert!(blocked.detail.contains("user cancelled"));
        assert!(blocked.fix.as_deref().unwrap().contains("Always Allow"));
    }

    #[test]
    fn camera_is_not_needed_unless_configured_locally() {
        let not_needed = check_camera_macos(false);
        assert_eq!(not_needed.state, "not_needed");
        assert!(not_needed.settings_url.is_none());

        let needed = check_camera_macos(true);
        assert_eq!(needed.state, "unknown");
        assert_eq!(
            needed.settings_url.as_deref(),
            Some("x-apple.systempreferences:com.apple.preference.security?Privacy_Camera")
        );
    }

    #[test]
    fn allowlist_rejects_arbitrary_urls_and_unknown_ids() {
        assert_eq!(
            allowlisted_url_for_os("macos", "local_network"),
            Some("x-apple.systempreferences:com.apple.preference.security?Privacy_LocalNetwork")
        );
        assert_eq!(
            allowlisted_url_for_os("windows", "firewall"),
            Some("ms-settings:windowsdefender")
        );
        assert_eq!(allowlisted_url_for_os("linux", "firewall"), None);
        assert_eq!(allowlisted_url_for_os("macos", "https://evil.example"), None);
        assert_eq!(allowlisted_url_for_os("macos", "file:///etc/passwd"), None);
        assert_eq!(allowlisted_url_for_os("macos", ""), None);
    }

    #[test]
    fn familiar_group_only_appears_when_binary_is_present() {
        let dir = tempfile::tempdir().unwrap();
        let bin = dir.path().join("spoolbook-familiar");
        assert!(familiar_group_if_present(&bin).is_none());

        std::fs::write(&bin, b"#!/bin/sh\n").unwrap();
        let group = familiar_group_if_present(&bin).expect("familiar group should appear");
        assert_eq!(group.id, "service:familiar");
        assert_eq!(group.kind, "launch_agent");
        assert!(group.installed);
        assert_eq!(group.running, None);
        assert_eq!(group.checks.len(), 1);
        assert_eq!(group.checks[0].state, "unknown");
    }

    #[test]
    fn os_open_settings_rejects_unknown_id() {
        let err = os_open_settings("https://example.com".into()).unwrap_err();
        assert!(err.contains("No system settings shortcut"));
    }
}
