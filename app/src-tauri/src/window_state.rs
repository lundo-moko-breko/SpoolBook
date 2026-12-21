//! Desktop window-state persistence for the `main` window only.
//!
//! Uses `tauri-plugin-window-state` to remember size, position, and maximized
//! state (deliberately excluding `VISIBLE` so a hidden-to-tray launch is never
//! persisted, and excluding popout `portal-*` windows). Because the upstream
//! plugin skips `set_position` when a saved position does not intersect any
//! current monitor (leaving placement to the OS), [`ensure_main_on_screen`]
//! explicitly centers the `main` window on the primary monitor's work area in
//! that case.

use std::collections::HashMap;
use std::path::Path;

use serde::Deserialize;
use tauri::{AppHandle, Manager, PhysicalPosition, Runtime};
use tauri::plugin::TauriPlugin;
use tauri_plugin_window_state::StateFlags;

pub(crate) const MAIN_WINDOW_LABEL: &str = "main";
const STATE_FILENAME: &str = ".window-state.json";

/// Flags persisted for the `main` window: size, position, and maximized state
/// only (never `VISIBLE`, `DECORATIONS`, or `FULLSCREEN`).
pub(crate) fn state_flags() -> StateFlags {
    StateFlags::SIZE | StateFlags::POSITION | StateFlags::MAXIMIZED
}

/// Builds the `tauri-plugin-window-state` plugin restricted to the `main`
/// window.
pub(crate) fn plugin<R: Runtime>() -> TauriPlugin<R> {
    tauri_plugin_window_state::Builder::new()
        .with_filename(STATE_FILENAME)
        .with_state_flags(state_flags())
        .with_filter(|label| label == MAIN_WINDOW_LABEL)
        .build()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Rect {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

/// Returns `true` if `window` overlaps `monitor` by at least one pixel.
pub(crate) fn rect_intersects_monitor(window: Rect, monitor: Rect) -> bool {
    if window.width == 0 || window.height == 0 || monitor.width == 0 || monitor.height == 0 {
        return false;
    }
    let w_left = window.x as i64;
    let w_right = w_left + window.width as i64;
    let w_top = window.y as i64;
    let w_bottom = w_top + window.height as i64;

    let m_left = monitor.x as i64;
    let m_right = m_left + monitor.width as i64;
    let m_top = monitor.y as i64;
    let m_bottom = m_top + monitor.height as i64;

    w_left < m_right && w_right > m_left && w_top < m_bottom && w_bottom > m_top
}

/// Returns `true` if `window` intersects at least one monitor in `monitors`
/// (or if `monitors` is empty, where no screen geometry is available).
pub(crate) fn rect_on_any_monitor(window: Rect, monitors: &[Rect]) -> bool {
    if monitors.is_empty() {
        return true;
    }
    monitors.iter().any(|&m| rect_intersects_monitor(window, m))
}

/// Computes the top-left position to center a window of `window_size` inside
/// `target_area`, clamping to the target's top-left corner if the window is
/// larger than the target so its titlebar stays reachable.
pub(crate) fn centered_position(window_size: (u32, u32), target_area: Rect) -> (i32, i32) {
    let dx = (target_area.width as i64 - window_size.0 as i64) / 2;
    let dy = (target_area.height as i64 - window_size.1 as i64) / 2;
    let x = target_area.x as i64 + dx.max(0);
    let y = target_area.y as i64 + dy.max(0);
    (x as i32, y as i32)
}

#[derive(Debug, Deserialize)]
struct SavedEntry {
    #[serde(default)]
    width: u32,
    #[serde(default)]
    height: u32,
    #[serde(default)]
    x: i32,
    #[serde(default)]
    y: i32,
}

fn saved_main_rect(config_dir: &Path) -> Option<Rect> {
    let bytes = std::fs::read(config_dir.join(STATE_FILENAME)).ok()?;
    let map: HashMap<String, SavedEntry> = serde_json::from_slice(&bytes).ok()?;
    let entry = map.get(MAIN_WINDOW_LABEL)?;
    if entry.width == 0 || entry.height == 0 {
        return None;
    }
    Some(Rect {
        x: entry.x,
        y: entry.y,
        width: entry.width,
        height: entry.height,
    })
}

/// If the `main` window's saved or current position is off every currently
/// connected monitor (for example, after unplugging an external display),
/// centers it on the primary monitor's work area.
pub(crate) fn ensure_main_on_screen(app: &AppHandle, config_dir: &Path) {
    let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) else {
        return;
    };
    if window.is_maximized().unwrap_or(false) {
        return;
    }
    let monitors: Vec<Rect> = window
        .available_monitors()
        .unwrap_or_default()
        .into_iter()
        .map(|m| {
            let pos = m.position();
            let size = m.size();
            Rect {
                x: pos.x,
                y: pos.y,
                width: size.width,
                height: size.height,
            }
        })
        .collect();
    if monitors.is_empty() {
        return;
    }

    let saved_off_screen = saved_main_rect(config_dir)
        .map(|saved| !rect_on_any_monitor(saved, &monitors))
        .unwrap_or(false);

    let current_off_screen = match (window.outer_position(), window.outer_size()) {
        (Ok(pos), Ok(size)) => !rect_on_any_monitor(
            Rect {
                x: pos.x,
                y: pos.y,
                width: size.width,
                height: size.height,
            },
            &monitors,
        ),
        _ => false,
    };

    if saved_off_screen || current_off_screen {
        if let Ok(Some(primary)) = window.primary_monitor() {
            let area = primary.work_area();
            let target = Rect {
                x: area.position.x,
                y: area.position.y,
                width: area.size.width,
                height: area.size.height,
            };
            let size = window
                .outer_size()
                .map(|s| (s.width, s.height))
                .unwrap_or((1280, 820));
            let (cx, cy) = centered_position(size, target);
            let _ = window.set_position(PhysicalPosition::new(cx, cy));
        } else {
            let _ = window.center();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn flags_save_size_position_maximized_and_never_visible() {
        let flags = state_flags();
        assert!(flags.contains(StateFlags::SIZE));
        assert!(flags.contains(StateFlags::POSITION));
        assert!(flags.contains(StateFlags::MAXIMIZED));
        assert!(!flags.contains(StateFlags::VISIBLE));
        assert!(!flags.contains(StateFlags::FULLSCREEN));
    }

    #[test]
    fn detects_window_on_primary_or_secondary_monitor() {
        let primary = Rect { x: 0, y: 0, width: 1920, height: 1080 };
        let external = Rect { x: 1920, y: 0, width: 2560, height: 1440 };

        let on_primary = Rect { x: 200, y: 120, width: 1280, height: 820 };
        let on_external = Rect { x: 2200, y: 100, width: 1280, height: 820 };

        assert!(rect_on_any_monitor(on_primary, &[primary, external]));
        assert!(rect_on_any_monitor(on_external, &[primary, external]));
    }

    #[test]
    fn detects_window_off_screen_after_external_monitor_unplugged() {
        let primary = Rect { x: 0, y: 0, width: 1920, height: 1080 };
        let unplugged_right = Rect { x: 2200, y: 100, width: 1280, height: 820 };
        let unplugged_left = Rect { x: -1600, y: 100, width: 1280, height: 820 };
        let touching_right_edge = Rect { x: 1920, y: 0, width: 1280, height: 820 };

        assert!(!rect_on_any_monitor(unplugged_right, &[primary]));
        assert!(!rect_on_any_monitor(unplugged_left, &[primary]));
        assert!(!rect_on_any_monitor(touching_right_edge, &[primary]));
    }

    #[test]
    fn centers_window_on_primary_work_area() {
        let work_area = Rect { x: 0, y: 25, width: 1920, height: 1015 };
        assert_eq!(centered_position((1280, 820), work_area), (320, 122));
    }

    #[test]
    fn clamps_oversized_window_to_work_area_origin() {
        let small_work_area = Rect { x: 10, y: 30, width: 1024, height: 700 };
        assert_eq!(centered_position((1280, 820), small_work_area), (10, 30));
    }

    #[test]
    fn reads_saved_main_rect_and_ignores_missing_or_zero_entries() {
        let dir = std::env::temp_dir().join(format!(
            "spoolbook-window-state-test-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        // Missing file -> None
        assert_eq!(saved_main_rect(&dir), None);

        // Valid saved main window state (off-screen external monitor)
        std::fs::write(
            dir.join(STATE_FILENAME),
            r#"{"main":{"width":1100,"height":750,"x":3200,"y":120,"maximized":false}}"#,
        )
        .unwrap();
        assert_eq!(
            saved_main_rect(&dir),
            Some(Rect { x: 3200, y: 120, width: 1100, height: 750 })
        );

        // Zero-sized entry -> None
        std::fs::write(
            dir.join(STATE_FILENAME),
            r#"{"main":{"width":0,"height":0,"x":0,"y":0}}"#,
        )
        .unwrap();
        assert_eq!(saved_main_rect(&dir), None);

        // Non-main window only -> None
        std::fs::write(
            dir.join(STATE_FILENAME),
            r#"{"portal-printables":{"width":1200,"height":860,"x":100,"y":100}}"#,
        )
        .unwrap();
        assert_eq!(saved_main_rect(&dir), None);

        let _ = std::fs::remove_dir_all(&dir);
    }
}
