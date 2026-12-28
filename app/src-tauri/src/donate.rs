//! Local desktop-only donation prompt and About-page state.
//!
//! Stored in this computer's local app-config `settings.json` (never synced to the
//! library). No network calls, no tracking, and never exposed to phones, Hub web
//! clients, viewer screens, or the Familiar.

use serde::{Deserialize, Serialize};
use spoolbook_core::library::now_rfc3339;
use std::sync::Arc;

use tauri::{AppHandle, State};

use crate::{save_settings, AppState};

/// Maximum number of distinct local calendar days retained in `use_days`.
const MAX_USE_DAYS: usize = 30;

/// Stored under `Settings.donate` in this computer's local `settings.json`.
#[derive(Debug, Default, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct DonateSettings {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) last_prompt_version: Option<String>,
    #[serde(default)]
    pub(crate) donated: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) donated_at: Option<String>,
    /// Distinct YYYY-MM-DD dates the desktop app has been used.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub(crate) use_days: Vec<String>,
}

/// Snapshot returned to the desktop frontend.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DonateStatus {
    pub desktop: bool,
    pub app_version: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_prompt_version: Option<String>,
    pub donated: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub donated_at: Option<String>,
    #[serde(default)]
    pub use_days: Vec<String>,
}

fn today_key() -> String {
    let iso = now_rfc3339();
    iso.get(..10).unwrap_or(&iso).to_string()
}

pub(crate) fn record_day(d: &mut DonateSettings, day: &str) -> bool {
    if day.is_empty() || d.use_days.iter().any(|x| x == day) {
        return false;
    }
    d.use_days.push(day.to_string());
    if d.use_days.len() > MAX_USE_DAYS {
        let drop = d.use_days.len() - MAX_USE_DAYS;
        d.use_days.drain(..drop);
    }
    true
}

fn status_from(d: &DonateSettings, app_version: String) -> DonateStatus {
    DonateStatus {
        desktop: true,
        app_version,
        last_prompt_version: d.last_prompt_version.clone(),
        donated: d.donated,
        donated_at: d.donated_at.clone(),
        use_days: d.use_days.clone(),
    }
}

pub(crate) fn get_status(state: &AppState, app_version: String, day: &str) -> DonateStatus {
    let (settings, changed) = {
        let mut s = state.settings.lock().unwrap();
        let changed = record_day(&mut s.donate, day);
        (s.clone(), changed)
    };
    if changed {
        let _ = save_settings(state, &settings);
    }
    status_from(&settings.donate, app_version)
}

pub(crate) fn update_status(
    state: &AppState,
    app_version: String,
    last_prompt_version: Option<String>,
    donated: Option<bool>,
    donated_at: Option<String>,
) -> Result<DonateStatus, String> {
    let settings = {
        let mut s = state.settings.lock().unwrap();
        if let Some(v) = last_prompt_version {
            let trimmed = v.trim();
            s.donate.last_prompt_version = if trimmed.is_empty() { None } else { Some(trimmed.to_string()) };
        }
        if let Some(flag) = donated {
            s.donate.donated = flag;
            if flag {
                s.donate.donated_at = donated_at
                    .filter(|t| !t.trim().is_empty())
                    .or_else(|| s.donate.donated_at.clone())
                    .or_else(|| Some(now_rfc3339()));
            } else {
                s.donate.donated_at = None;
            }
        }
        s.clone()
    };
    save_settings(state, &settings)?;
    Ok(status_from(&settings.donate, app_version))
}

#[tauri::command]
pub fn donate_get(app: AppHandle, state: State<'_, Arc<AppState>>) -> DonateStatus {
    let version = app.package_info().version.to_string();
    get_status(&state, version, &today_key())
}

#[tauri::command]
pub fn donate_set(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    last_prompt_version: Option<String>,
    donated: Option<bool>,
    donated_at: Option<String>,
) -> Result<DonateStatus, String> {
    let version = app.package_info().version.to_string();
    update_status(&state, version, last_prompt_version, donated, donated_at)
}

#[cfg(test)]
mod tests {
    use super::*;
    use spoolbook_core::library::Library;
    use spoolbook_core::store::FolderStore;

    #[test]
    fn record_day_dedupes_and_persists_locally() {
        let dir = tempfile::tempdir().unwrap();
        let lib_dir = dir.path().join("library");
        std::fs::create_dir_all(&lib_dir).unwrap();
        let lib = Library::open_or_create(Box::new(FolderStore::new(&lib_dir)), "Test").unwrap();
        let state = AppState::for_test(lib, dir.path().to_path_buf());

        let s1 = get_status(&state, "0.4.0".into(), "2026-12-20");
        assert!(s1.desktop);
        assert_eq!(s1.use_days, vec!["2026-12-20"]);
        let s2 = get_status(&state, "0.4.0".into(), "2026-12-20");
        assert_eq!(s2.use_days, vec!["2026-12-20"]);
        let s3 = get_status(&state, "0.4.0".into(), "2026-12-21");
        let s4 = get_status(&state, "0.4.0".into(), "2026-12-22");
        assert_eq!(s3.use_days.len(), 2);
        assert_eq!(s4.use_days, vec!["2026-12-20", "2026-12-21", "2026-12-22"]);

        let updated = update_status(&state, "0.4.0".into(), Some("0.4.0".into()), Some(true), None).unwrap();
        assert_eq!(updated.last_prompt_version.as_deref(), Some("0.4.0"));
        assert!(updated.donated);
        assert!(updated.donated_at.is_some());

        // Toggle donated back off clears donated_at.
        let toggled_off = update_status(&state, "0.4.0".into(), None, Some(false), None).unwrap();
        assert!(!toggled_off.donated);
        assert!(toggled_off.donated_at.is_none());
        assert_eq!(toggled_off.last_prompt_version.as_deref(), Some("0.4.0"));
    }
}
