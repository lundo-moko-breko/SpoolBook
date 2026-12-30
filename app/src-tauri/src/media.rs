//! Finished-print pictures, timelapses, model linking, and gallery queries (M1, M2, Timelapse).
//!
//! Library files:
//! - `media/<companion-id>/<yyyy>/<yyyymmdd-hhmmss>-finished.jpg`
//! - `media/<companion-id>/<yyyy>/<yyyymmdd-hhmmss>-finished.json`
//! - `media/<companion-id>/<yyyy>/<yyyymmdd-hhmmss>-timelapse/0001.jpg`
//! - `media/<companion-id>/<yyyy>/<yyyymmdd-hhmmss>-timelapse.json`
//!
//! Print records (`prints/<yyyy>/<id>.json`) are never modified; each picture or
//! timelapse carries its own sidecar with `print_id` and `model_id`, filled at
//! capture time when matched, or computed on read for older sidecars without rewriting them.

use std::collections::{HashMap, HashSet};
use std::path::Path;

use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use spoolbook_core::library::{now_rfc3339, to_pretty, Library, RecordKind};
use spoolbook_core::store::Expect;
use spoolbook_vault::Artifact;
use std::sync::Arc;

use tauri::State;

use crate::{err, AppState, CmdResult};

const MAX_LONG_EDGE: u32 = 1920;
const JPEG_QUALITY: u8 = 85;
pub(crate) const TIMELAPSE_MAX_WIDTH: u32 = 1280;
pub(crate) const TIMELAPSE_JPEG_QUALITY: u8 = 75;
pub(crate) const MIN_FREE_BYTES: u64 = 2 * 1024 * 1024 * 1024;
/// Maximum difference between a print's `end` and a picture's `taken_at` when
/// job IDs are not both available (10 minutes).
const MATCH_WINDOW_SECS: i64 = 600;
/// Window after a print ends during which a late finished picture may still be taken (2 hours).
pub(crate) const LATE_WINDOW_SECS: i64 = 7200;
const DEFAULT_PAGE_SIZE: usize = 100;

/// Sidecar JSON stored beside each saved picture (or alone when no picture could be saved).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct MediaSidecar {
    pub schema: u32,
    pub kind: String,
    pub role: String,
    pub companion: String,
    pub job: Option<String>,
    pub file: Option<String>,
    pub status: String,
    pub taken_at: String,
    pub plate: Option<String>,
    pub print_id: Option<String>,
    /// Vault model id matched at save time (computed on read for older sidecars).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model_id: Option<String>,
    /// Relative library path of the saved JPEG, or `null` when no picture was saved.
    #[serde(default)]
    pub picture: Option<String>,
    /// Why no picture was saved (`setting_off`, `no_camera`, `camera_failed`,
    /// `printer_offline`, `new_print_started`, `not_watching`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    /// Extra error detail for `camera_failed`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason_detail: Option<String>,
    /// True when the finished picture was taken late after app restart within 2 hours of print end.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub late: bool,
    /// Optional print progress percent (0-100) captured on a manual snapshot.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub progress: Option<u8>,
    /// Optional layer number captured on a manual snapshot.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub layer: Option<u32>,
}

/// Per-frame steady-burst score, alignment shift, and deflicker gain stored in the timelapse sidecar.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct TimelapseFrameMeta {
    pub file: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub score: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dx: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dy: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub align: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub gain: Option<f64>,
    /// Optional capture phase marker (e.g. `"finish"` for the ending real-time burst).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub phase: Option<String>,
    /// Optional marker when a frame was captured without steady selection (`Some(false)`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub steady: Option<bool>,
}

/// Saved non-destructive trim range (0-based inclusive frame indices) in the timelapse sidecar.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
pub struct TimelapseTrim {
    pub start: usize,
    pub end: usize,
}

/// Sidecar JSON stored beside each SpoolBook timelapse folder (or alone when it could not start).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct TimelapseSidecar {
    pub schema: u32,
    pub kind: String,
    pub companion: String,
    pub job: Option<String>,
    pub file: Option<String>,
    pub status: String,
    pub started_at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ended_at: Option<String>,
    pub print_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model_id: Option<String>,
    /// Relative library folder path containing `0001.jpg ...`, or `null` if never started.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub folder: Option<String>,
    #[serde(default)]
    pub frame_count: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub interval_secs: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pacing: Option<String>,
    /// Style actually used: `"steady"`, `"interval"`, or `"interval_fallback"`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub style_used: Option<String>,
    #[serde(default)]
    pub gaps: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub first_frame: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_frame: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub frames: Vec<TimelapseFrameMeta>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub export: Option<crate::timelapse_export::TimelapseExportMeta>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub trim: Option<TimelapseTrim>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason_detail: Option<String>,
    /// True when closed to `"stopped"` automatically because recording went stale (e.g. app restart),
    /// distinguishing an interrupted recording from a user-initiated Stop.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub stale_closed: bool,
    /// Last recorded layer number, persisted so restart recovery can resume layer pacing cleanly.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_layer: Option<u32>,
    /// Light mode (`"whole_print"`, `"per_frame"`, `"none"`) active when the timelapse started.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub light_mode: Option<String>,
    /// Printer light state captured before SpoolBook changed it for this timelapse.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub light_original: Option<bool>,
    /// True when the user manually switched the printer light during this timelapse.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub light_overridden: bool,
    /// Rolling steady-burst mean luma history used for deflicker gain across restarts.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub kept_ys: Vec<f64>,
}

/// Response returned by `media_timelapse` and `media_timelapse_analyse`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct MediaTimelapse {
    pub frames: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub style_used: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub meta: Vec<TimelapseFrameMeta>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub video: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub video_size: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub export: Option<crate::timelapse_export::TimelapseExportMeta>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub trim: Option<TimelapseTrim>,
    pub encoder_available: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub encoder_note: Option<String>,
    /// The job making its video right now.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub export_job: Option<String>,
}

/// Read-only video metadata returned by `media_video` (safe for Hub & phones).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct MediaVideoInfo {
    pub path: String,
    pub filename: String,
    pub size: u64,
    pub url: String,
}

/// Summary returned to the UI by `media_for_print`, `media_for_model`, and `media_list`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct MediaItem {
    pub path: Option<String>,
    pub kind: String,
    pub role: String,
    pub taken_at: String,
    pub status: Option<String>,
    pub plate: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub companion: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub print_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model_id: Option<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub favourite: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason_detail: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub frame_count: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub first_frame: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_frame: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ended_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub interval_secs: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub gaps: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub video: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub video_size: Option<u64>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub late: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub progress: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub layer: Option<u32>,
}

/// Filter and paging arguments for `media_list`.
#[derive(Debug, Clone, Default, Deserialize)]
pub struct MediaFilter {
    #[serde(default)]
    pub printer: Option<String>,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub status: Option<String>,
    #[serde(default)]
    pub role: Option<String>,
    #[serde(default)]
    pub from: Option<String>,
    #[serde(default)]
    pub to: Option<String>,
    #[serde(default)]
    pub favourites_only: bool,
    #[serde(default)]
    pub page: usize,
    #[serde(default)]
    pub page_size: Option<usize>,
}

/// Validates that `path` is a plain relative path under `media/` ending in `.jpg` or
/// an exported timelapse video `media/<comp>/<yyyy>/<stamp>-timelapse.m4v`.
/// Accepts:
/// - `media/<comp>/<yyyy>/<file>.jpg`
/// - `media/<comp>/<yyyy>/<stamp>-timelapse/<frame>.jpg`
/// - `media/<comp>/<yyyy>/<stamp>-timelapse.m4v`
///
/// Refuses absolute paths, `..`, `.`, backslashes, NUL bytes, colons, or empty segments.
pub(crate) fn validate_media_path(path: &str) -> CmdResult<()> {
    if path.is_empty()
        || path.starts_with('/')
        || path.contains('\\')
        || path.contains('\0')
        || path.contains(':')
        || !path.starts_with("media/")
    {
        return Err("Invalid media path.".into());
    }
    let parts: Vec<&str> = path.split('/').collect();
    if parts.len() < 2 || parts[0] != "media" {
        return Err("Invalid media path.".into());
    }
    for seg in &parts {
        if seg.is_empty() || *seg == "." || *seg == ".." {
            return Err("Invalid media path.".into());
        }
    }
    if path.ends_with(".jpg") {
        let valid_shape = parts.len() == 4 || (parts.len() == 5 && parts[3].ends_with("-timelapse"));
        if !valid_shape {
            return Err("Invalid media path.".into());
        }
        return Ok(());
    }
    if path.ends_with(".m4v") {
        let suffix = "-timelapse.m4v";
        let valid_shape = parts.len() == 4
            && parts[3].ends_with(suffix)
            && parts[3].len() > suffix.len()
            && !parts[3].starts_with('.');
        if !valid_shape {
            return Err("Invalid media path.".into());
        }
        return Ok(());
    }
    Err("Invalid media path.".into())
}

/// Validates an exported timelapse `.m4v` path (`media/<comp>/<yyyy>/<stamp>-timelapse.m4v`).
pub(crate) fn validate_media_video_path(path: &str) -> CmdResult<()> {
    if !path.ends_with(".m4v") {
        return Err("Invalid video path.".into());
    }
    validate_media_path(path)
}

/// Derives `media/<comp>/<yyyy>/<stamp>-timelapse.m4v` from a timelapse folder path.
pub(crate) fn video_path_for_timelapse(folder: &str) -> CmdResult<String> {
    validate_timelapse_folder(folder)?;
    let video = format!("{folder}.m4v");
    validate_media_video_path(&video)?;
    Ok(video)
}

/// Validates a timelapse folder path (`media/<comp>/<yyyy>/<stamp>-timelapse`).
pub(crate) fn validate_timelapse_folder(path: &str) -> CmdResult<()> {
    if path.is_empty()
        || path.starts_with('/')
        || path.contains('\\')
        || path.contains('\0')
        || path.contains(':')
        || !path.starts_with("media/")
    {
        return Err("Invalid timelapse path.".into());
    }
    let parts: Vec<&str> = path.split('/').collect();
    if parts.len() != 4 || parts[0] != "media" || !parts[3].ends_with("-timelapse") {
        return Err("Invalid timelapse path.".into());
    }
    for seg in &parts {
        if seg.is_empty() || *seg == "." || *seg == ".." {
            return Err("Invalid timelapse path.".into());
        }
    }
    Ok(())
}

pub(crate) fn safe_segment(s: &str) -> String {
    let out: String = s
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '-' })
        .collect();
    let trimmed = out.trim_matches('-');
    if trimmed.is_empty() { "unknown".into() } else { trimmed.to_string() }
}

/// Parses an RFC 3339 UTC timestamp (`YYYY-MM-DDTHH:MM:SSZ` or with fractional seconds)
/// into Unix seconds.
pub(crate) fn parse_rfc3339_secs(t: &str) -> Option<i64> {
    let (d, rest) = t.split_once('T')?;
    let mut dp = d.split('-').map(|x| x.parse::<i64>().ok());
    let (y, m, dd) = (dp.next()??, dp.next()??, dp.next()??);
    if !(1..=12).contains(&m) || !(1..=31).contains(&dd) {
        return None;
    }
    let hms_part = rest.trim_end_matches('Z').split(['.', '+', '-']).next()?;
    let hms: Vec<i64> = hms_part.split(':').filter_map(|x| x.parse().ok()).collect();
    if hms.len() < 3 || hms[0] > 23 || hms[1] > 59 || hms[2] > 60 {
        return None;
    }
    let (yy, mm) = if m <= 2 { (y - 1, m + 9) } else { (y, m - 3) };
    let era = yy.div_euclid(400);
    let yoe = yy - era * 400;
    let doy = (153 * mm + 2) / 5 + dd - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146097 + doe - 719468;
    Some(days * 86400 + hms[0] * 3600 + hms[1] * 60 + hms[2])
}

pub(crate) fn unix_secs_to_rfc3339(secs: i64) -> String {
    let days = secs.div_euclid(86_400);
    let sod = secs.rem_euclid(86_400);
    let hh = sod / 3600;
    let mm = (sod % 3600) / 60;
    let ss = sod % 60;
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if m <= 2 { y + 1 } else { y };
    format!("{y:04}-{m:02}-{d:02}T{hh:02}:{mm:02}:{ss:02}Z")
}

/// Closes a timelapse sidecar stuck at `status == "recording"` when no active recorder
/// (in-memory or fresh `watching/timelapse/*.json` snapshot) exists for its folder.
/// Sets `ended_at` from the last `.jpg` frame's mtime (fallback `started_at`), derives
/// `status` from the linked print record (or `"stopped"` if none), persists the updated
/// sidecar, and clears any stale snapshot for that folder.
fn close_stale_recording_timelapse_in(
    lib: &Library,
    sidecar_path: &str,
    sc: &mut TimelapseSidecar,
    linked_print: Option<&Value>,
) {
    if sc.status != "recording" {
        return;
    }
    let folder = sc
        .folder
        .as_deref()
        .unwrap_or_else(|| sidecar_path.trim_end_matches(".json"));
    if crate::watching::is_timelapse_recording_in(lib, folder) {
        return;
    }
    crate::watching::clear_stale_timelapse_snapshots_in(lib, folder);

    if sc.ended_at.is_none() {
        let last_mtime_secs = lib
            .store()
            .list(folder)
            .ok()
            .and_then(|mut entries| {
                entries.retain(|e| e.path.ends_with(".jpg") && validate_media_path(&e.path).is_ok());
                entries.sort_by(|a, b| a.path.cmp(&b.path));
                entries
                    .last()
                    .and_then(|e| e.modified)
                    .map(|ns| (ns / 1_000_000_000) as i64)
            });
        sc.ended_at = Some(
            last_mtime_secs
                .map(unix_secs_to_rfc3339)
                .unwrap_or_else(|| sc.started_at.clone()),
        );
    }

    let print_status = linked_print
        .and_then(|p| p.get("status").and_then(Value::as_str))
        .map(|s| s.trim().to_ascii_lowercase());
    sc.status = match print_status.as_deref() {
        Some("completed") | Some("complete") => "complete".into(),
        Some("cancelled") | Some("canceled") => "cancelled".into(),
        Some("failed") | Some("error") => "failed".into(),
        _ => {
            sc.stale_closed = true;
            "stopped".into()
        }
    };
    let _ = save_timelapse_sidecar_in(lib, sidecar_path, sc);
}

fn timestamp_parts(taken_at: &str) -> (String, String) {
    if taken_at.len() >= 19 && taken_at.as_bytes().get(10) == Some(&b'T') {
        let y = &taken_at[0..4];
        let m = &taken_at[5..7];
        let d = &taken_at[8..10];
        let hh = &taken_at[11..13];
        let mm = &taken_at[14..16];
        let ss = &taken_at[17..19];
        (y.to_string(), format!("{y}{m}{d}-{hh}{mm}{ss}"))
    } else {
        ("unknown".into(), "00000000-000000".into())
    }
}

/// Builds `(image_path, sidecar_path)` from `companion` and an RFC 3339 `taken_at` timestamp:
/// `media/<companion>/<yyyy>/<yyyymmdd-hhmmss>-finished.{jpg,json}`.
pub(crate) fn finished_paths(companion: &str, taken_at: &str) -> (String, String) {
    let comp = safe_segment(companion);
    let (year, stamp) = timestamp_parts(taken_at);
    let base = format!("media/{comp}/{year}/{stamp}-finished");
    (format!("{base}.jpg"), format!("{base}.json"))
}

/// Builds `(image_path, sidecar_path)` for a manual camera snapshot:
/// `media/<companion>/<yyyy>/<yyyymmdd-hhmmss>-snapshot.{jpg,json}`.
pub(crate) fn snapshot_paths(companion: &str, taken_at: &str) -> (String, String) {
    let comp = safe_segment(companion);
    let (year, stamp) = timestamp_parts(taken_at);
    let base = format!("media/{comp}/{year}/{stamp}-snapshot");
    (format!("{base}.jpg"), format!("{base}.json"))
}

/// Builds `(folder_path, sidecar_path)` for a SpoolBook timelapse:
/// `media/<companion>/<yyyy>/<yyyymmdd-hhmmss>-timelapse` and `...-timelapse.json`.
pub(crate) fn timelapse_paths(companion: &str, started_at: &str) -> (String, String) {
    let comp = safe_segment(companion);
    let (year, stamp) = timestamp_parts(started_at);
    let folder = format!("media/{comp}/{year}/{stamp}-timelapse");
    (folder.clone(), format!("{folder}.json"))
}

/// Resizes `bytes` if either dimension exceeds 1920 px and encodes as JPEG (~quality 85).
pub(crate) fn encode_jpeg_max_1920(bytes: &[u8]) -> CmdResult<Vec<u8>> {
    let img = spoolbook_watch::image::load_from_memory(bytes)
        .map_err(|e| format!("Couldn't decode camera picture: {e}"))?;
    let resized = if img.width() > MAX_LONG_EDGE || img.height() > MAX_LONG_EDGE {
        img.resize(
            MAX_LONG_EDGE,
            MAX_LONG_EDGE,
            spoolbook_watch::image::imageops::FilterType::Triangle,
        )
    } else {
        img
    };
    let rgb = resized.to_rgb8();
    let mut out = Vec::new();
    let mut enc = spoolbook_watch::image::codecs::jpeg::JpegEncoder::new_with_quality(
        &mut out,
        JPEG_QUALITY,
    );
    enc.encode_image(&rgb)
        .map_err(|e| format!("Couldn't encode JPEG: {e}"))?;
    Ok(out)
}

/// Resizes `bytes` so width is at most 1280 px (preserving aspect ratio) and encodes as JPEG (~quality 75).
pub(crate) fn encode_jpeg_max_1280(bytes: &[u8]) -> CmdResult<Vec<u8>> {
    let img = spoolbook_watch::image::load_from_memory(bytes)
        .map_err(|e| format!("Couldn't decode camera picture: {e}"))?;
    let resized = if img.width() > TIMELAPSE_MAX_WIDTH {
        let new_h = ((img.height() as u64 * TIMELAPSE_MAX_WIDTH as u64) / img.width() as u64).max(1) as u32;
        img.resize_exact(
            TIMELAPSE_MAX_WIDTH,
            new_h,
            spoolbook_watch::image::imageops::FilterType::Triangle,
        )
    } else {
        img
    };
    let rgb = resized.to_rgb8();
    let mut out = Vec::new();
    let mut enc = spoolbook_watch::image::codecs::jpeg::JpegEncoder::new_with_quality(
        &mut out,
        TIMELAPSE_JPEG_QUALITY,
    );
    enc.encode_image(&rgb)
        .map_err(|e| format!("Couldn't encode JPEG: {e}"))?;
    Ok(out)
}

/// Returns true if `bytes_free` is at least 2 GB.
pub(crate) fn has_enough_space(bytes_free: u64) -> bool {
    bytes_free >= MIN_FREE_BYTES
}

/// Best-effort free disk space check for `path` (uses `df -kP` on Unix; no new crates).
pub(crate) fn available_space_bytes(path: &Path) -> Option<u64> {
    #[cfg(unix)]
    {
        let out = std::process::Command::new("df")
            .arg("-kP")
            .arg(path)
            .output()
            .ok()?;
        if !out.status.success() {
            return None;
        }
        let text = String::from_utf8_lossy(&out.stdout);
        let line = text.lines().nth(1)?;
        let cols: Vec<&str> = line.split_whitespace().collect();
        let avail_kib: u64 = cols.get(3)?.parse().ok()?;
        Some(avail_kib.saturating_mul(1024))
    }
    #[cfg(not(unix))]
    {
        let _ = path;
        None
    }
}

/// Returns true if `sidecar` belongs to the print record `print_val`:
/// - `companion` must match;
/// - if both `sidecar.job` and `print.job` are known and non-empty, they must be equal;
/// - otherwise, `taken_at` must be within 10 minutes of `print.end`, within `start..=end+60s`,
///   or (when `sidecar.late` is true) within 2 hours after `print.end`.
pub(crate) fn matches_print(sidecar: &MediaSidecar, print_val: &Value) -> bool {
    let Some(p_comp) = print_val.get("companion").and_then(Value::as_str) else {
        return false;
    };
    if p_comp != sidecar.companion {
        return false;
    }
    let s_job = sidecar.job.as_deref().filter(|s| !s.is_empty());
    let p_job = print_val.get("job").and_then(Value::as_str).filter(|s| !s.is_empty());
    if let (Some(sj), Some(pj)) = (s_job, p_job) {
        return sj == pj;
    }
    let Some(taken_s) = parse_rfc3339_secs(&sidecar.taken_at) else {
        return false;
    };
    let p_start = print_val.get("start").and_then(Value::as_str).and_then(parse_rfc3339_secs);
    let p_end = print_val.get("end").and_then(Value::as_str).and_then(parse_rfc3339_secs);
    if sidecar.late {
        return p_end.is_some_and(|pe| {
            (taken_s - pe).abs() <= MATCH_WINDOW_SECS
                || (taken_s >= pe && taken_s <= pe + LATE_WINDOW_SECS)
        });
    }
    if p_end.is_some_and(|pe| (taken_s - pe).abs() <= MATCH_WINDOW_SECS) {
        return true;
    }
    if let (Some(ps), Some(pe)) = (p_start, p_end) {
        return taken_s >= ps && taken_s <= pe + 60;
    }
    false
}

pub(crate) fn matches_timelapse_print(sidecar: &TimelapseSidecar, print_val: &Value) -> bool {
    let Some(p_comp) = print_val.get("companion").and_then(Value::as_str) else {
        return false;
    };
    if p_comp != sidecar.companion {
        return false;
    }
    let s_job = sidecar.job.as_deref().filter(|s| !s.is_empty());
    let p_job = print_val.get("job").and_then(Value::as_str).filter(|s| !s.is_empty());
    if let (Some(sj), Some(pj)) = (s_job, p_job) {
        return sj == pj;
    }
    let Some(tl_start) = parse_rfc3339_secs(&sidecar.started_at) else {
        return false;
    };
    let tl_end = sidecar
        .ended_at
        .as_deref()
        .and_then(parse_rfc3339_secs)
        .unwrap_or(tl_start);
    let p_start = print_val.get("start").and_then(Value::as_str).and_then(parse_rfc3339_secs);
    let p_end = print_val.get("end").and_then(Value::as_str).and_then(parse_rfc3339_secs);
    if let (Some(ps), Some(pe)) = (p_start, p_end) {
        if tl_start <= pe + 60 && tl_end >= ps - 60 {
            return true;
        }
    }
    p_end.is_some_and(|pe| (tl_end - pe).abs() <= MATCH_WINDOW_SECS)
}

fn find_matching_print(lib: &Library, sidecar: &MediaSidecar) -> Option<Value> {
    let (recs, _) = lib.list_records(RecordKind::Print).ok()?;
    recs.into_iter()
        .find(|r| matches_print(sidecar, &r.record))
        .map(|r| r.record)
}

fn find_matching_print_id(lib: &Library, sidecar: &MediaSidecar) -> Option<String> {
    find_matching_print(lib, sidecar)
        .and_then(|r| r.get("id").and_then(Value::as_str).map(String::from))
}

fn find_matching_timelapse_print_id(lib: &Library, sidecar: &TimelapseSidecar) -> Option<String> {
    let (recs, _) = lib.list_records(RecordKind::Print).ok()?;
    recs.into_iter()
        .find(|r| matches_timelapse_print(sidecar, &r.record))
        .and_then(|r| r.record.get("id").and_then(Value::as_str).map(String::from))
}

fn load_models(lib: &Library) -> Vec<Artifact> {
    lib.list_records(RecordKind::Artifact)
        .ok()
        .map(|(recs, _)| {
            recs.into_iter()
                .filter_map(|r| serde_json::from_value::<Artifact>(r.record).ok())
                .collect()
        })
        .unwrap_or_default()
}

/// Pictures and their notes, without the frames of each timelapse: a long
/// print has thousands, and nothing here looks at them.
fn list_media(lib: &Library, dir: &str) -> spoolbook_core::Result<Vec<spoolbook_core::store::Entry>> {
    lib.store().list_without(dir, &|name| name.ends_with("-timelapse"))
}

/// Says which model a printed file came from. The models' work folders are
/// read once, and only when some picture doesn't say its model itself.
struct ModelMatcher<'a> {
    store_root: &'a Path,
    models: &'a [Artifact],
    finder: std::cell::OnceCell<spoolbook_vault::sliced::Finder<'a>>,
}

impl<'a> ModelMatcher<'a> {
    fn new(store_root: &'a Path, models: &'a [Artifact]) -> Self {
        ModelMatcher { store_root, models, finder: std::cell::OnceCell::new() }
    }

    fn model_id(&self, file: Option<&str>, companion: Option<&str>) -> Option<String> {
        let name = file.filter(|s| !s.is_empty())?;
        self.finder
            .get_or_init(|| spoolbook_vault::sliced::Finder::new(self.store_root, self.models))
            .find(name, companion)
            .map(|(i, _)| self.models[i].id.clone())
    }
}

fn resolve_model_id(
    sidecar: &MediaSidecar,
    matcher: &ModelMatcher,
    prints_by_id: &HashMap<String, Value>,
) -> Option<String> {
    if let Some(id) = sidecar.model_id.as_deref().filter(|s| !s.is_empty()) {
        return Some(id.to_string());
    }
    let file = sidecar.file.as_deref().filter(|s| !s.is_empty()).or_else(|| {
        sidecar
            .print_id
            .as_deref()
            .and_then(|pid| prints_by_id.get(pid))
            .and_then(|p| p.get("file").and_then(Value::as_str))
            .filter(|s| !s.is_empty())
    });
    matcher.model_id(file, Some(&sidecar.companion))
}

fn normalize_status(status: &str) -> String {
    match status {
        "cancelled" | "canceled" => "cancelled".into(),
        "failed" | "error" => "failed".into(),
        _ => "complete".into(),
    }
}

fn normalize_filter_status(status: &str) -> Option<&'static str> {
    match status.trim().to_ascii_lowercase().as_str() {
        "" => None,
        "finished" | "completed" | "complete" => Some("complete"),
        "cancelled" | "canceled" => Some("cancelled"),
        "failed" | "error" => Some("failed"),
        _ => None,
    }
}

/// Core save helper for finished-print pictures with optional explicit `print_id` and `late` flag.
#[allow(clippy::too_many_arguments)]
pub(crate) fn save_finished_picture_with_opts_in(
    lib: &Library,
    store_root: Option<&Path>,
    companion: &str,
    job: Option<String>,
    file: Option<String>,
    status: &str,
    ended_at: Option<&str>,
    raw_bytes: &[u8],
    explicit_print_id: Option<String>,
    late: bool,
) -> CmdResult<String> {
    let jpeg = encode_jpeg_max_1920(raw_bytes)?;
    let taken_at = ended_at
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(now_rfc3339);
    let (img_path, sidecar_path) = finished_paths(companion, &taken_at);
    let mut sidecar = MediaSidecar {
        schema: 1,
        kind: "picture".into(),
        role: "finished".into(),
        companion: companion.to_string(),
        job: job.filter(|s| !s.is_empty()),
        file: file.filter(|s| !s.is_empty()),
        status: normalize_status(status),
        taken_at,
        plate: None,
        print_id: explicit_print_id.filter(|s| !s.is_empty()),
        model_id: None,
        picture: Some(img_path.clone()),
        reason: None,
        reason_detail: None,
        late,
        progress: None,
        layer: None,
    };
    let matched_print = if sidecar.print_id.is_none() {
        find_matching_print(lib, &sidecar)
    } else {
        None
    };
    if sidecar.print_id.is_none() {
        sidecar.print_id = matched_print
            .as_ref()
            .and_then(|p| p.get("id").and_then(Value::as_str).map(String::from));
    }
    if let Some(root) = store_root {
        let models = load_models(lib);
        let match_file = sidecar.file.as_deref().or_else(|| {
            matched_print
                .as_ref()
                .and_then(|p| p.get("file").and_then(Value::as_str))
        });
        sidecar.model_id = ModelMatcher::new(root, &models).model_id(match_file, Some(companion));
    }
    lib.store().write(&img_path, &jpeg, Expect::Any).map_err(err)?;
    let json_bytes = to_pretty(&sidecar).map_err(err)?;
    lib.store().write(&sidecar_path, &json_bytes, Expect::Any).map_err(err)?;
    Ok(sidecar_path)
}

/// Core save helper for finished-print pictures (testable without `AppState`).
#[allow(clippy::too_many_arguments)]
pub(crate) fn save_finished_picture_in(
    lib: &Library,
    store_root: Option<&Path>,
    companion: &str,
    job: Option<String>,
    file: Option<String>,
    status: &str,
    ended_at: Option<&str>,
    raw_bytes: &[u8],
) -> CmdResult<String> {
    save_finished_picture_with_opts_in(
        lib,
        store_root,
        companion,
        job,
        file,
        status,
        ended_at,
        raw_bytes,
        None,
        false,
    )
}

/// Saves a finished-print picture and its sidecar into the library, reusing already-fetched
/// camera bytes. Returns the sidecar path on success so plate-check updates can amend `plate`.
pub(crate) fn save_finished_picture(
    state: &AppState,
    companion: &str,
    job: Option<String>,
    file: Option<String>,
    status: &str,
    ended_at: Option<&str>,
    raw_bytes: &[u8],
) -> CmdResult<String> {
    let store_root = crate::vault::store_root_path(state);
    let lib = state.library.read().unwrap();
    let lib = lib.as_ref().ok_or("Pick a library folder first.")?;
    save_finished_picture_in(
        lib,
        store_root.as_deref(),
        companion,
        job,
        file,
        status,
        ended_at,
        raw_bytes,
    )
}

/// Saves a late finished-print picture taken after app restart within 2 hours of print end.
#[allow(clippy::too_many_arguments)]
pub(crate) fn save_finished_picture_late(
    state: &AppState,
    companion: &str,
    job: Option<String>,
    file: Option<String>,
    status: &str,
    taken_at: Option<&str>,
    print_id: String,
    raw_bytes: &[u8],
) -> CmdResult<String> {
    let store_root = crate::vault::store_root_path(state);
    let lib = state.library.read().unwrap();
    let lib = lib.as_ref().ok_or("Pick a library folder first.")?;
    save_finished_picture_with_opts_in(
        lib,
        store_root.as_deref(),
        companion,
        job,
        file,
        status,
        taken_at,
        raw_bytes,
        Some(print_id),
        true,
    )
}

/// Saves a reason-only finished-print sidecar (`picture: null`) into `lib`.
#[allow(clippy::too_many_arguments)]
pub(crate) fn save_finished_missing_in(
    lib: &Library,
    companion: &str,
    job: Option<String>,
    file: Option<String>,
    status: &str,
    ended_at: Option<&str>,
    reason: &str,
    reason_detail: Option<String>,
    print_id: Option<String>,
) -> CmdResult<String> {
    let taken_at = ended_at
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(now_rfc3339);
    let (_, sidecar_path) = finished_paths(companion, &taken_at);
    let mut sidecar = MediaSidecar {
        schema: 1,
        kind: "picture".into(),
        role: "finished".into(),
        companion: companion.to_string(),
        job: job.filter(|s| !s.is_empty()),
        file: file.filter(|s| !s.is_empty()),
        status: normalize_status(status),
        taken_at,
        plate: None,
        print_id,
        model_id: None,
        picture: None,
        reason: Some(reason.to_string()),
        reason_detail: reason_detail.filter(|s| !s.is_empty()),
        late: false,
        progress: None,
        layer: None,
    };
    if sidecar.print_id.is_none() {
        sidecar.print_id = find_matching_print_id(lib, &sidecar);
    }
    let json_bytes = to_pretty(&sidecar).map_err(err)?;
    lib.store().write(&sidecar_path, &json_bytes, Expect::Any).map_err(err)?;
    Ok(sidecar_path)
}

/// Saves a reason-only finished-print sidecar (`picture: null`) when no picture was taken.
#[allow(clippy::too_many_arguments)]
pub(crate) fn save_finished_missing(
    state: &AppState,
    companion: &str,
    job: Option<String>,
    file: Option<String>,
    status: &str,
    ended_at: Option<&str>,
    reason: &str,
    reason_detail: Option<String>,
) -> CmdResult<String> {
    let lib = state.library.read().unwrap();
    let lib = lib.as_ref().ok_or("Pick a library folder first.")?;
    save_finished_missing_in(lib, companion, job, file, status, ended_at, reason, reason_detail, None)
}

/// Updates the `plate` field on an existing finished-picture sidecar after plate comparison.
pub(crate) fn update_sidecar_plate(state: &AppState, sidecar_path: &str, plate: &str) {
    let lib = state.library.read().unwrap();
    let Some(lib) = lib.as_ref() else { return };
    let Some(bytes) = lib.store().read(sidecar_path).ok().flatten() else { return };
    let Ok(mut sidecar) = serde_json::from_slice::<MediaSidecar>(&bytes) else { return };
    if sidecar.plate.as_deref() == Some(plate) {
        return;
    }
    sidecar.plate = Some(plate.to_string());
    if let Ok(json_bytes) = to_pretty(&sidecar) {
        let _ = lib.store().write(sidecar_path, &json_bytes, Expect::Any);
    }
}

/// Called when a `RecordKind::Print` record is saved: links any unlinked sidecars
/// under `media/<companion>/` that match this print. Returns true if any sidecar
/// already exists for this print.
/// Writes one JPEG frame (`0001.jpg`, `0002.jpg`, ...) into a timelapse folder.
pub(crate) fn save_timelapse_frame_in(
    lib: &Library,
    folder: &str,
    index: usize,
    jpeg: &[u8],
) -> CmdResult<String> {
    validate_timelapse_folder(folder)?;
    let frame_path = format!("{folder}/{index:04}.jpg");
    validate_media_path(&frame_path)?;
    lib.store().write(&frame_path, jpeg, Expect::Any).map_err(err)?;
    Ok(frame_path)
}

/// Writes or updates a timelapse sidecar JSON.
pub(crate) fn save_timelapse_sidecar_in(
    lib: &Library,
    sidecar_path: &str,
    sidecar: &TimelapseSidecar,
) -> CmdResult<()> {
    let json_bytes = to_pretty(sidecar).map_err(err)?;
    lib.store().write(sidecar_path, &json_bytes, Expect::Any).map_err(err)?;
    Ok(())
}

/// Writes a reason-only timelapse sidecar when a timelapse could not start.
#[allow(clippy::too_many_arguments)]
pub(crate) fn save_timelapse_missing_in(
    lib: &Library,
    companion: &str,
    job: Option<String>,
    file: Option<String>,
    status: &str,
    started_at: &str,
    ended_at: Option<String>,
    reason: &str,
    reason_detail: Option<String>,
) -> CmdResult<String> {
    let (_, sidecar_path) = timelapse_paths(companion, started_at);
    let mut sidecar = TimelapseSidecar {
        schema: 1,
        kind: "timelapse".into(),
        companion: companion.to_string(),
        job: job.filter(|s| !s.is_empty()),
        file: file.filter(|s| !s.is_empty()),
        status: normalize_status(status),
        started_at: started_at.to_string(),
        ended_at,
        print_id: None,
        model_id: None,
        folder: None,
        frame_count: 0,
        interval_secs: None,
        pacing: None,
        style_used: None,
        gaps: 0,
        first_frame: None,
        last_frame: None,
        frames: Vec::new(),
        export: None,
        trim: None,
        reason: Some(reason.to_string()),
        reason_detail: reason_detail.filter(|s| !s.is_empty()),
        stale_closed: false,
        last_layer: None,
        light_mode: None,
        light_original: None,
        light_overridden: false,
        kept_ys: Vec::new(),
    };
    sidecar.print_id = find_matching_timelapse_print_id(lib, &sidecar);
    save_timelapse_sidecar_in(lib, &sidecar_path, &sidecar)?;
    Ok(sidecar_path)
}

/// Appends the finished-print picture as the last frame of an existing timelapse.
pub(crate) fn append_finished_frame_to_timelapse(
    state: &AppState,
    folder: &str,
    sidecar_path: &str,
    raw_bytes: &[u8],
) -> CmdResult<()> {
    let jpeg = encode_jpeg_max_1280(raw_bytes)?;
    let lib = state.library.read().unwrap();
    let Some(lib) = lib.as_ref() else { return Ok(()) };
    let Some(bytes) = lib.store().read(sidecar_path).ok().flatten() else { return Ok(()) };
    let Ok(mut sidecar) = serde_json::from_slice::<TimelapseSidecar>(&bytes) else { return Ok(()) };
    let next_idx = sidecar.frame_count + 1;
    let frame_path = save_timelapse_frame_in(lib, folder, next_idx, &jpeg)?;
    if sidecar.first_frame.is_none() {
        sidecar.first_frame = Some(frame_path.clone());
    }
    sidecar.last_frame = Some(frame_path);
    sidecar.frame_count = next_idx;
    save_timelapse_sidecar_in(lib, sidecar_path, &sidecar)
}

fn timelapse_item_from_sidecar(
    sc: TimelapseSidecar,
    model_id: Option<String>,
    include_reason: bool,
    existing_videos: &HashSet<String>,
) -> MediaItem {
    let has_frames = sc.frame_count > 0 && sc.folder.is_some();
    let video = sc
        .folder
        .as_deref()
        .and_then(|f| video_path_for_timelapse(f).ok())
        .filter(|vp| existing_videos.contains(vp));
    let video_size = if video.is_some() {
        sc.export.as_ref().map(|e| e.size_bytes)
    } else {
        None
    };
    MediaItem {
        path: if has_frames { sc.folder } else { None },
        kind: "timelapse".into(),
        role: "timelapse".into(),
        taken_at: sc.started_at,
        status: Some(sc.status),
        plate: None,
        companion: Some(sc.companion),
        file: sc.file,
        print_id: sc.print_id,
        model_id,
        favourite: false,
        reason: if include_reason { sc.reason } else { None },
        reason_detail: if include_reason { sc.reason_detail } else { None },
        frame_count: Some(sc.frame_count),
        first_frame: sc.first_frame,
        last_frame: sc.last_frame,
        ended_at: sc.ended_at,
        interval_secs: sc.interval_secs,
        gaps: Some(sc.gaps),
        video,
        video_size,
        late: false,
        progress: None,
        layer: None,
    }
}

fn resolve_timelapse_model_id(
    sidecar: &TimelapseSidecar,
    matcher: &ModelMatcher,
    prints_by_id: &HashMap<String, Value>,
) -> Option<String> {
    if let Some(id) = sidecar.model_id.as_deref().filter(|s| !s.is_empty()) {
        return Some(id.to_string());
    }
    let file = sidecar.file.as_deref().filter(|s| !s.is_empty()).or_else(|| {
        sidecar
            .print_id
            .as_deref()
            .and_then(|pid| prints_by_id.get(pid))
            .and_then(|p| p.get("file").and_then(Value::as_str))
            .filter(|s| !s.is_empty())
    });
    matcher.model_id(file, Some(&sidecar.companion))
}

pub(crate) fn on_print_saved(lib: &Library, print_val: &Value) -> bool {
    let Some(print_id) = print_val.get("id").and_then(Value::as_str).filter(|s| !s.is_empty()) else {
        return false;
    };
    let Some(companion) = print_val.get("companion").and_then(Value::as_str).filter(|s| !s.is_empty()) else {
        return false;
    };
    let mut found = false;
    let dir = format!("media/{}", safe_segment(companion));
    if let Ok(entries) = list_media(lib, &dir) {
        for entry in entries {
            if !entry.path.ends_with(".json") {
                continue;
            }
            let Some(bytes) = lib.read_listed(&entry).ok().flatten() else { continue };
            if entry.path.ends_with("-timelapse.json") {
                let Ok(mut sc) = serde_json::from_slice::<TimelapseSidecar>(&bytes) else { continue };
                if sc.print_id.as_deref() == Some(print_id) {
                    found = true;
                    continue;
                }
                if sc.print_id.is_some() {
                    continue;
                }
                if matches_timelapse_print(&sc, print_val) {
                    found = true;
                    sc.print_id = Some(print_id.to_string());
                    let _ = save_timelapse_sidecar_in(lib, &entry.path, &sc);
                }
                continue;
            }
            let Ok(mut sidecar) = serde_json::from_slice::<MediaSidecar>(&bytes) else { continue };
            if sidecar.print_id.as_deref() == Some(print_id) {
                found = true;
                continue;
            }
            if sidecar.print_id.is_some() {
                continue;
            }
            if matches_print(&sidecar, print_val) {
                found = true;
                sidecar.print_id = Some(print_id.to_string());
                if let Ok(json_bytes) = to_pretty(&sidecar) {
                    let _ = lib.store().write(&entry.path, &json_bytes, Expect::Any);
                }
            }
        }
    }
    found
}

pub(crate) fn for_print_in(lib: &Library, print_id: &str) -> CmdResult<Vec<MediaItem>> {
    if print_id.is_empty() {
        return Ok(Vec::new());
    }
    let entries = list_media(lib, "media").map_err(err)?;
    let existing_videos: HashSet<String> = entries
        .iter()
        .filter(|e| e.path.ends_with("-timelapse.m4v"))
        .map(|e| e.path.clone())
        .collect();
    let mut print_val_cache: Option<Option<Value>> = None;
    let mut items = Vec::new();
    for entry in entries {
        if !entry.path.ends_with(".json") {
            continue;
        }
        let Some(bytes) = lib.read_listed(&entry).ok().flatten() else { continue };
        if entry.path.ends_with("-timelapse.json") {
            let Ok(mut sc) = serde_json::from_slice::<TimelapseSidecar>(&bytes) else { continue };
            let matched = if sc.print_id.as_deref() == Some(print_id) {
                true
            } else if sc.print_id.is_none() {
                let pval = print_val_cache.get_or_insert_with(|| {
                    lib.list_records(RecordKind::Print)
                        .ok()
                        .and_then(|(recs, _)| {
                            recs.into_iter()
                                .find(|r| r.record.get("id").and_then(Value::as_str) == Some(print_id))
                                .map(|r| r.record)
                        })
                });
                if pval.as_ref().is_some_and(|pv| matches_timelapse_print(&sc, pv)) {
                    sc.print_id = Some(print_id.to_string());
                    let _ = save_timelapse_sidecar_in(lib, &entry.path, &sc);
                    true
                } else {
                    false
                }
            } else {
                false
            };
            if !matched {
                continue;
            }
            if sc.status == "recording" {
                let pval = print_val_cache.get_or_insert_with(|| {
                    lib.list_records(RecordKind::Print)
                        .ok()
                        .and_then(|(recs, _)| {
                            recs.into_iter()
                                .find(|r| r.record.get("id").and_then(Value::as_str) == Some(print_id))
                                .map(|r| r.record)
                        })
                });
                close_stale_recording_timelapse_in(lib, &entry.path, &mut sc, pval.as_ref());
            }
            let mid = sc.model_id.clone();
            items.push(timelapse_item_from_sidecar(sc, mid, true, &existing_videos));
            continue;
        }
        let Ok(mut sidecar) = serde_json::from_slice::<MediaSidecar>(&bytes) else { continue };
        let matched = if sidecar.print_id.as_deref() == Some(print_id) {
            true
        } else if sidecar.print_id.is_none() {
            let pval = print_val_cache.get_or_insert_with(|| {
                lib.list_records(RecordKind::Print)
                    .ok()
                    .and_then(|(recs, _)| {
                        recs.into_iter()
                            .find(|r| r.record.get("id").and_then(Value::as_str) == Some(print_id))
                            .map(|r| r.record)
                    })
            });
            if pval.as_ref().is_some_and(|pv| matches_print(&sidecar, pv)) {
                sidecar.print_id = Some(print_id.to_string());
                if let Ok(json_bytes) = to_pretty(&sidecar) {
                    let _ = lib.store().write(&entry.path, &json_bytes, Expect::Any);
                }
                true
            } else {
                false
            }
        } else {
            false
        };
        if !matched {
            continue;
        }
        if sidecar.reason.is_some() && sidecar.picture.is_none() {
            items.push(MediaItem {
                path: None,
                kind: sidecar.kind,
                role: sidecar.role,
                taken_at: sidecar.taken_at,
                status: Some(sidecar.status),
                plate: sidecar.plate,
                companion: Some(sidecar.companion),
                file: sidecar.file,
                print_id: sidecar.print_id,
                model_id: sidecar.model_id,
                favourite: false,
                reason: sidecar.reason,
                reason_detail: sidecar.reason_detail,
                frame_count: None,
                first_frame: None,
                last_frame: None,
                ended_at: None,
                interval_secs: None,
                gaps: None,
                video: None,
                video_size: None,
                late: sidecar.late,
                progress: sidecar.progress,
                layer: sidecar.layer,
            });
            continue;
        }
        let img_path = sidecar
            .picture
            .unwrap_or_else(|| format!("{}.jpg", entry.path.trim_end_matches(".json")));
        if validate_media_path(&img_path).is_err() {
            continue;
        }
        items.push(MediaItem {
            path: Some(img_path),
            kind: sidecar.kind,
            role: sidecar.role,
            taken_at: sidecar.taken_at,
            status: Some(sidecar.status),
            plate: sidecar.plate,
            companion: Some(sidecar.companion),
            file: sidecar.file,
            print_id: sidecar.print_id,
            model_id: sidecar.model_id,
            favourite: false,
            reason: None,
            reason_detail: None,
            frame_count: None,
            first_frame: None,
            last_frame: None,
            ended_at: None,
            interval_secs: None,
            gaps: None,
            video: None,
            video_size: None,
            late: sidecar.late,
            progress: sidecar.progress,
            layer: sidecar.layer,
        });
    }
    items.sort_by(|a, b| a.taken_at.cmp(&b.taken_at));
    Ok(items)
}

/// Returns all print pictures for a Vault model, newest first.
/// Computes `model_id` on read for older sidecars without rewriting them.
pub(crate) fn for_model_in(
    lib: &Library,
    store_root: Option<&Path>,
    model_id: &str,
) -> CmdResult<Vec<MediaItem>> {
    if model_id.is_empty() {
        return Ok(Vec::new());
    }
    let models = load_models(lib);
    let favs: HashSet<String> = models
        .iter()
        .find(|m| m.id == model_id)
        .map(|m| {
            m.print_pictures
                .iter()
                .filter(|p| p.favourite)
                .map(|p| p.path.clone())
                .collect()
        })
        .unwrap_or_default();
    let prints_by_id: HashMap<String, Value> = lib
        .list_records(RecordKind::Print)
        .ok()
        .map(|(recs, _)| {
            recs.into_iter()
                .filter_map(|r| {
                    let id = r.record.get("id").and_then(Value::as_str)?.to_string();
                    Some((id, r.record))
                })
                .collect()
        })
        .unwrap_or_default();
    let root_fallback = Path::new("");
    let root = store_root.unwrap_or(root_fallback);
    let matcher = ModelMatcher::new(root, &models);

    let entries = list_media(lib, "media").map_err(err)?;
    let existing_videos: HashSet<String> = entries
        .iter()
        .filter(|e| e.path.ends_with("-timelapse.m4v"))
        .map(|e| e.path.clone())
        .collect();
    let mut items = Vec::new();
    for entry in entries {
        if !entry.path.ends_with(".json") {
            continue;
        }
        let Some(bytes) = lib.read_listed(&entry).ok().flatten() else { continue };
        if entry.path.ends_with("-timelapse.json") {
            let Ok(mut sc) = serde_json::from_slice::<TimelapseSidecar>(&bytes) else { continue };
            if sc.frame_count == 0 || sc.folder.is_none() {
                continue;
            }
            if sc.status == "recording" {
                let linked = sc.print_id.as_deref().and_then(|pid| prints_by_id.get(pid));
                close_stale_recording_timelapse_in(lib, &entry.path, &mut sc, linked);
            }
            let resolved_model = resolve_timelapse_model_id(&sc, &matcher, &prints_by_id);
            if resolved_model.as_deref() != Some(model_id) {
                continue;
            }
            items.push(timelapse_item_from_sidecar(sc, resolved_model, false, &existing_videos));
            continue;
        }
        let Ok(sidecar) = serde_json::from_slice::<MediaSidecar>(&bytes) else { continue };
        if sidecar.reason.is_some() && sidecar.picture.is_none() {
            continue;
        }
        let img_path = sidecar
            .picture
            .clone()
            .unwrap_or_else(|| format!("{}.jpg", entry.path.trim_end_matches(".json")));
        if validate_media_path(&img_path).is_err() {
            continue;
        }
        let resolved_model = resolve_model_id(&sidecar, &matcher, &prints_by_id);
        if resolved_model.as_deref() != Some(model_id) {
            continue;
        }
        let favourite = favs.contains(&img_path);
        items.push(MediaItem {
            path: Some(img_path),
            kind: sidecar.kind,
            role: sidecar.role,
            taken_at: sidecar.taken_at,
            status: Some(sidecar.status),
            plate: sidecar.plate,
            companion: Some(sidecar.companion),
            file: sidecar.file,
            print_id: sidecar.print_id,
            model_id: resolved_model,
            favourite,
            reason: None,
            reason_detail: None,
            frame_count: None,
            first_frame: None,
            last_frame: None,
            ended_at: None,
            interval_secs: None,
            gaps: None,
            video: None,
            video_size: None,
            late: sidecar.late,
            progress: sidecar.progress,
            layer: sidecar.layer,
        });
    }
    items.sort_by(|a, b| b.taken_at.cmp(&a.taken_at));
    Ok(items)
}

/// Lists print pictures for the Media gallery, newest first, with filtering and paging (100/page).
/// Reason-only sidecars (no picture) are excluded.
pub(crate) fn list_in(
    lib: &Library,
    store_root: Option<&Path>,
    filter: &MediaFilter,
) -> CmdResult<Vec<MediaItem>> {
    let models = load_models(lib);
    let model_titles: HashMap<String, String> = models
        .iter()
        .map(|m| (m.id.clone(), m.title.to_ascii_lowercase()))
        .collect();
    let favs: HashSet<String> = models
        .iter()
        .flat_map(|m| m.print_pictures.iter().filter(|p| p.favourite).map(|p| p.path.clone()))
        .collect();
    let prints_by_id: HashMap<String, Value> = lib
        .list_records(RecordKind::Print)
        .ok()
        .map(|(recs, _)| {
            recs.into_iter()
                .filter_map(|r| {
                    let id = r.record.get("id").and_then(Value::as_str)?.to_string();
                    Some((id, r.record))
                })
                .collect()
        })
        .unwrap_or_default();
    let root_fallback = Path::new("");
    let root = store_root.unwrap_or(root_fallback);
    let matcher = ModelMatcher::new(root, &models);

    let f_printer = filter.printer.as_deref().map(str::trim).filter(|s| !s.is_empty());
    let f_model = filter
        .model
        .as_deref()
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty());
    let f_status = filter.status.as_deref().and_then(normalize_filter_status);
    let f_role = filter
        .role
        .as_deref()
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty());
    let f_from = filter.from.as_deref().map(str::trim).filter(|s| !s.is_empty());
    let f_to = filter.to.as_deref().map(str::trim).filter(|s| !s.is_empty());

    let entries = list_media(lib, "media").map_err(err)?;
    let existing_videos: HashSet<String> = entries
        .iter()
        .filter(|e| e.path.ends_with("-timelapse.m4v"))
        .map(|e| e.path.clone())
        .collect();
    let mut items = Vec::new();
    for entry in entries {
        if !entry.path.ends_with(".json") {
            continue;
        }
        let Some(bytes) = lib.read_listed(&entry).ok().flatten() else { continue };
        if entry.path.ends_with("-timelapse.json") {
            let Ok(mut sc) = serde_json::from_slice::<TimelapseSidecar>(&bytes) else { continue };
            if sc.frame_count == 0 || sc.folder.is_none() || filter.favourites_only {
                continue;
            }
            if sc.status == "recording" {
                let linked = sc.print_id.as_deref().and_then(|pid| prints_by_id.get(pid));
                close_stale_recording_timelapse_in(lib, &entry.path, &mut sc, linked);
            }
            if let Some(p) = f_printer {
                if sc.companion != p {
                    continue;
                }
            }
            if let Some(r) = &f_role {
                if r != "timelapse" {
                    continue;
                }
            }
            if let Some(st) = f_status {
                if sc.status != st {
                    continue;
                }
            }
            let day = &sc.started_at[..sc.started_at.len().min(10)];
            if let Some(from) = f_from {
                let cmp = if from.len() <= 10 { day } else { sc.started_at.as_str() };
                if cmp < from {
                    continue;
                }
            }
            if let Some(to) = f_to {
                let cmp = if to.len() <= 10 { day } else { sc.started_at.as_str() };
                if cmp > to {
                    continue;
                }
            }
            let resolved_model = resolve_timelapse_model_id(&sc, &matcher, &prints_by_id);
            if let Some(q) = &f_model {
                let id_hit = resolved_model
                    .as_deref()
                    .is_some_and(|id| id.to_ascii_lowercase().contains(q));
                let title_hit = resolved_model
                    .as_deref()
                    .and_then(|id| model_titles.get(id))
                    .is_some_and(|t| t.contains(q));
                let file_hit = sc
                    .file
                    .as_deref()
                    .is_some_and(|f| f.to_ascii_lowercase().contains(q));
                if !id_hit && !title_hit && !file_hit {
                    continue;
                }
            }
            items.push(timelapse_item_from_sidecar(sc, resolved_model, false, &existing_videos));
            continue;
        }
        let Ok(sidecar) = serde_json::from_slice::<MediaSidecar>(&bytes) else { continue };
        // Reason-only sidecars (no picture) never show in the Media Gallery.
        if sidecar.reason.is_some() && sidecar.picture.is_none() {
            continue;
        }
        let img_path = sidecar
            .picture
            .clone()
            .unwrap_or_else(|| format!("{}.jpg", entry.path.trim_end_matches(".json")));
        if validate_media_path(&img_path).is_err() {
            continue;
        }
        if let Some(p) = f_printer {
            if sidecar.companion != p {
                continue;
            }
        }
        if let Some(r) = &f_role {
            if sidecar.role.to_ascii_lowercase() != *r {
                continue;
            }
        }
        if let Some(st) = f_status {
            if sidecar.role == "snapshot" || sidecar.status != st {
                continue;
            }
        }
        let day = &sidecar.taken_at[..sidecar.taken_at.len().min(10)];
        if let Some(from) = f_from {
            let cmp = if from.len() <= 10 { day } else { sidecar.taken_at.as_str() };
            if cmp < from {
                continue;
            }
        }
        if let Some(to) = f_to {
            let cmp = if to.len() <= 10 { day } else { sidecar.taken_at.as_str() };
            if cmp > to {
                continue;
            }
        }
        let favourite = favs.contains(&img_path);
        if filter.favourites_only && !favourite {
            continue;
        }
        let resolved_model = resolve_model_id(&sidecar, &matcher, &prints_by_id);
        if let Some(q) = &f_model {
            let id_hit = resolved_model
                .as_deref()
                .is_some_and(|id| id.to_ascii_lowercase().contains(q));
            let title_hit = resolved_model
                .as_deref()
                .and_then(|id| model_titles.get(id))
                .is_some_and(|t| t.contains(q));
            let file_hit = sidecar
                .file
                .as_deref()
                .is_some_and(|f| f.to_ascii_lowercase().contains(q));
            if !id_hit && !title_hit && !file_hit {
                continue;
            }
        }
        items.push(MediaItem {
            path: Some(img_path),
            kind: sidecar.kind,
            role: sidecar.role,
            taken_at: sidecar.taken_at,
            status: Some(sidecar.status),
            plate: sidecar.plate,
            companion: Some(sidecar.companion),
            file: sidecar.file,
            print_id: sidecar.print_id,
            model_id: resolved_model,
            favourite,
            reason: None,
            reason_detail: None,
            frame_count: None,
            first_frame: None,
            last_frame: None,
            ended_at: None,
            interval_secs: None,
            gaps: None,
            video: None,
            video_size: None,
            late: sidecar.late,
            progress: sidecar.progress,
            layer: sidecar.layer,
        });
    }
    items.sort_by(|a, b| b.taken_at.cmp(&a.taken_at));
    let per_page = filter.page_size.unwrap_or(DEFAULT_PAGE_SIZE).clamp(1, DEFAULT_PAGE_SIZE);
    let skip = filter.page.saturating_mul(per_page);
    Ok(items.into_iter().skip(skip).take(per_page).collect())
}

pub(crate) fn picture_in(lib: &Library, path: &str) -> CmdResult<String> {
    validate_media_path(path)?;
    let bytes = lib
        .store()
        .read(path)
        .map_err(err)?
        .ok_or_else(|| "That picture isn't there any more.".to_string())?;
    Ok(format!(
        "data:image/jpeg;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(bytes)
    ))
}

pub(crate) fn media_for_print_now(state: &AppState, print_id: &str) -> CmdResult<Vec<MediaItem>> {
    let lib = state.library.read().unwrap();
    let Some(lib) = lib.as_ref() else {
        return Ok(Vec::new());
    };
    for_print_in(lib, print_id)
}

pub(crate) fn media_for_model_now(state: &AppState, model_id: &str) -> CmdResult<Vec<MediaItem>> {
    let store_root = crate::vault::store_root_path(state);
    let lib = state.library.read().unwrap();
    let Some(lib) = lib.as_ref() else {
        return Ok(Vec::new());
    };
    for_model_in(lib, store_root.as_deref(), model_id)
}

pub(crate) fn media_list_now(state: &AppState, filter: &MediaFilter) -> CmdResult<Vec<MediaItem>> {
    let store_root = crate::vault::store_root_path(state);
    let lib = state.library.read().unwrap();
    let Some(lib) = lib.as_ref() else {
        return Ok(Vec::new());
    };
    list_in(lib, store_root.as_deref(), filter)
}

pub(crate) fn media_picture_now(state: &AppState, path: &str) -> CmdResult<String> {
    validate_media_path(path)?;
    let lib = state.library.read().unwrap();
    let lib = lib.as_ref().ok_or("No library is open.")?;
    picture_in(lib, path)
}

fn frame_key(path: &str) -> &str {
    path.rsplit('/').next().unwrap_or(path)
}

fn video_exists_in(lib: &Library, folder: &str) -> Option<String> {
    let vp = video_path_for_timelapse(folder).ok()?;
    let parent = folder.rsplit_once('/').map(|(p, _)| p).unwrap_or("media");
    let entries = list_media(lib, parent).ok()?;
    entries.into_iter().any(|e| e.path == vp).then_some(vp)
}

pub(crate) fn media_timelapse_in(lib: &Library, path: &str) -> CmdResult<MediaTimelapse> {
    let folder = path.trim_end_matches('/').trim_end_matches(".json");
    validate_timelapse_folder(folder)?;
    let entries = lib.store().list(folder).map_err(err)?;
    let mut frames: Vec<String> = entries
        .into_iter()
        .map(|e| e.path)
        .filter(|p| p.ends_with(".jpg") && validate_media_path(p).is_ok())
        .collect();
    frames.sort();
    let sc_path = format!("{folder}.json");
    let (style_used, meta, export, trim) = lib
        .store()
        .read(&sc_path)
        .ok()
        .flatten()
        .and_then(|b| serde_json::from_slice::<TimelapseSidecar>(&b).ok())
        .map(|mut sc| {
            if sc.status == "recording" {
                let linked = sc.print_id.as_deref().and_then(|pid| {
                    lib.list_records(RecordKind::Print).ok().and_then(|(recs, _)| {
                        recs.into_iter()
                            .find(|r| r.record.get("id").and_then(Value::as_str) == Some(pid))
                            .map(|r| r.record)
                    })
                });
                close_stale_recording_timelapse_in(lib, &sc_path, &mut sc, linked.as_ref());
            }
            (sc.style_used, sc.frames, sc.export, sc.trim)
        })
        .unwrap_or((None, Vec::new(), None, None));
    let video = video_exists_in(lib, folder);
    let video_size = if video.is_some() {
        export.as_ref().map(|e| e.size_bytes)
    } else {
        None
    };
    let (encoder_available, encoder_note) = crate::timelapse_export::encoder_availability();
    Ok(MediaTimelapse {
        frames,
        style_used,
        meta,
        video,
        video_size,
        export,
        trim,
        encoder_available,
        encoder_note,
        export_job: crate::timelapse_export::running_job(folder),
    })
}

pub(crate) fn media_timelapse_now(state: &AppState, path: &str) -> CmdResult<MediaTimelapse> {
    let lib = state.library.read().unwrap();
    let lib = lib.as_ref().ok_or("No library is open.")?;
    let mut tl = media_timelapse_in(lib, path)?;
    if let (Some(vp), None) = (&tl.video, tl.video_size) {
        if let Some(root) = state.settings.lock().unwrap().library_path.clone() {
            if let Ok(md) = std::fs::metadata(Path::new(&root).join(vp)) {
                tl.video_size = Some(md.len());
            }
        }
    }
    Ok(tl)
}

/// Runs translation alignment and deflicker analysis over all saved frames in `path`,
/// updating only the alignment/deflicker fields in the sidecar JSON (preserving `score`
/// and never modifying any saved JPEG).
pub(crate) fn analyse_timelapse_in(lib: &Library, path: &str) -> CmdResult<MediaTimelapse> {
    let folder = path.trim_end_matches('/').trim_end_matches(".json");
    validate_timelapse_folder(folder)?;
    let entries = lib.store().list(folder).map_err(err)?;
    let mut frames: Vec<String> = entries
        .into_iter()
        .map(|e| e.path)
        .filter(|p| p.ends_with(".jpg") && validate_media_path(p).is_ok())
        .collect();
    frames.sort();
    if frames.is_empty() {
        return media_timelapse_in(lib, folder);
    }

    let mut decoded_files: Vec<String> = Vec::with_capacity(frames.len());
    let mut grays: Vec<crate::timelapse::GrayBuf> = Vec::with_capacity(frames.len());
    for f in &frames {
        let Some(bytes) = lib.store().read(f).map_err(err)? else { continue };
        if let Ok(g) = crate::timelapse::decode_gray(&bytes, crate::timelapse::ALIGN_WIDTH) {
            decoded_files.push(frame_key(f).to_string());
            grays.push(g);
        }
    }
    let results = crate::timelapse::analyse_gray_frames(&grays);
    let mut by_file: HashMap<String, crate::timelapse::FrameAnalysis> = decoded_files
        .into_iter()
        .zip(results)
        .collect();

    let sc_path = format!("{folder}.json");
    if let Some(bytes) = lib.store().read(&sc_path).map_err(err)? {
        if let Ok(mut sc) = serde_json::from_slice::<TimelapseSidecar>(&bytes) {
            let mut existing_meta: HashMap<String, (Option<f64>, Option<String>, Option<bool>)> = HashMap::new();
            for m in &sc.frames {
                existing_meta.insert(frame_key(&m.file).to_string(), (m.score, m.phase.clone(), m.steady));
            }
            let mut merged = Vec::with_capacity(frames.len());
            for f in &frames {
                let key = frame_key(f).to_string();
                let analysis = by_file.remove(&key);
                let (score, phase, steady) = existing_meta.remove(&key).unwrap_or((None, None, None));
                merged.push(TimelapseFrameMeta {
                    score,
                    dx: analysis.as_ref().map(|a| a.dx),
                    dy: analysis.as_ref().map(|a| a.dy),
                    align: analysis.as_ref().and_then(|a| a.align.clone()),
                    gain: analysis.as_ref().map(|a| a.gain),
                    phase,
                    steady,
                    file: key,
                });
            }
            sc.frames = merged;
            save_timelapse_sidecar_in(lib, &sc_path, &sc)?;
            return media_timelapse_in(lib, folder);
        }
    }

    let meta = frames
        .iter()
        .map(|f| {
            let key = frame_key(f).to_string();
            let analysis = by_file.remove(&key);
            TimelapseFrameMeta {
                score: None,
                dx: analysis.as_ref().map(|a| a.dx),
                dy: analysis.as_ref().map(|a| a.dy),
                align: analysis.as_ref().and_then(|a| a.align.clone()),
                gain: analysis.as_ref().map(|a| a.gain),
                phase: None,
                steady: None,
                file: key,
            }
        })
        .collect();
    let video = video_exists_in(lib, folder);
    let (encoder_available, encoder_note) = crate::timelapse_export::encoder_availability();
    Ok(MediaTimelapse {
        frames,
        style_used: None,
        meta,
        video,
        video_size: None,
        export: None,
        trim: None,
        encoder_available,
        encoder_note,
        export_job: crate::timelapse_export::running_job(folder),
    })
}

pub(crate) fn media_timelapse_analyse_now(state: &AppState, path: &str) -> CmdResult<MediaTimelapse> {
    let lib = state.library.read().unwrap();
    let lib = lib.as_ref().ok_or("No library is open.")?;
    analyse_timelapse_in(lib, path)
}

fn percent_encode_query(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

fn resolve_video_file(state: &AppState, path: &str) -> CmdResult<(std::path::PathBuf, u64, String)> {
    validate_media_video_path(path)?;
    let root = state
        .settings
        .lock()
        .unwrap()
        .library_path
        .clone()
        .ok_or("No library is open.")?;
    let abs = Path::new(&root).join(path);
    let md = std::fs::metadata(&abs).map_err(|_| "That video isn't there any more.".to_string())?;
    if !md.is_file() {
        return Err("That video isn't there any more.".into());
    }
    let filename = path.rsplit('/').next().unwrap_or("timelapse.m4v").to_string();
    Ok((abs, md.len(), filename))
}

pub(crate) fn media_video_now(state: &AppState, path: &str) -> CmdResult<MediaVideoInfo> {
    let (_, size, filename) = resolve_video_file(state, path)?;
    Ok(MediaVideoInfo {
        path: path.to_string(),
        filename,
        size,
        url: format!("/api/media/video?path={}", percent_encode_query(path)),
    })
}

pub(crate) fn media_video_where_now(state: &AppState, path: &str) -> CmdResult<Value> {
    let (abs, size, filename) = resolve_video_file(state, path)?;
    Ok(serde_json::json!({
        "path": abs.to_string_lossy(),
        "size": size,
        "filename": filename,
    }))
}

/// Reads the library away from the window's own thread: a plain command runs
/// on it, and the whole window stands still until the network share answers.
async fn off_window<T: Send + 'static>(app: tauri::AppHandle, f: impl FnOnce(&AppState) -> CmdResult<T> + Send + 'static) -> CmdResult<T> {
    use tauri::Manager;
    tauri::async_runtime::spawn_blocking(move || f(&app.state::<Arc<AppState>>())).await.map_err(err)?
}

#[tauri::command]
pub async fn media_for_print(app: tauri::AppHandle, print_id: String) -> CmdResult<Vec<MediaItem>> {
    off_window(app, move |state| media_for_print_now(state, &print_id)).await
}

#[tauri::command]
pub async fn media_for_model(app: tauri::AppHandle, model_id: String) -> CmdResult<Vec<MediaItem>> {
    off_window(app, move |state| media_for_model_now(state, &model_id)).await
}


/// Decodes a `data:image/...;base64,...` URL into raw bytes.
pub(crate) fn decode_data_url(data_url: &str) -> CmdResult<Vec<u8>> {
    let Some((_meta, b64)) = data_url.split_once(";base64,") else {
        return Err("Camera returned an unexpected picture format.".into());
    };
    base64::engine::general_purpose::STANDARD
        .decode(b64.trim())
        .map_err(|e| format!("Couldn't decode camera picture: {e}"))
}

/// Finds the currently running print record (`printing` or `paused`) for `companion`.
pub(crate) fn find_running_print(lib: &Library, companion: &str) -> Option<Value> {
    let (recs, _) = lib.list_records(RecordKind::Print).ok()?;
    recs.into_iter()
        .map(|r| r.record)
        .filter(|p| {
            p.get("companion").and_then(Value::as_str) == Some(companion)
                && matches!(
                    p.get("status").and_then(Value::as_str).unwrap_or(""),
                    "printing" | "paused"
                )
        })
        .max_by(|a, b| {
            let sa = a.get("start").and_then(Value::as_str).unwrap_or("");
            let sb = b.get("start").and_then(Value::as_str).unwrap_or("");
            sa.cmp(sb)
        })
}

/// Core save helper for manual camera snapshots (testable without `AppState`).
#[allow(clippy::too_many_arguments)]
pub(crate) fn save_snapshot_in(
    lib: &Library,
    store_root: Option<&Path>,
    companion: &str,
    job: Option<String>,
    file: Option<String>,
    status: &str,
    progress: Option<u8>,
    layer: Option<u32>,
    taken_at: Option<&str>,
    raw_bytes: &[u8],
) -> CmdResult<MediaItem> {
    if let Some(root) = store_root {
        if let Some(free) = available_space_bytes(root) {
            if !has_enough_space(free) {
                return Err("Not enough free disk space to save a picture (less than 2 GB free).".into());
            }
        }
    }
    let jpeg = encode_jpeg_max_1920(raw_bytes)?;
    let taken_at = taken_at
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(now_rfc3339);
    let (img_path, sidecar_path) = snapshot_paths(companion, &taken_at);
    let active = matches!(status, "printing" | "paused");
    let snap_status = if active { status.to_string() } else { "snapshot".to_string() };
    let mut sidecar = MediaSidecar {
        schema: 1,
        kind: "picture".into(),
        role: "snapshot".into(),
        companion: companion.to_string(),
        job: if active { job.filter(|s| !s.is_empty()) } else { None },
        file: if active { file.filter(|s| !s.is_empty()) } else { None },
        status: snap_status,
        taken_at: taken_at.clone(),
        plate: None,
        print_id: None,
        model_id: None,
        picture: Some(img_path.clone()),
        reason: None,
        reason_detail: None,
        late: false,
        progress: if active { progress.map(|p| p.min(100)) } else { None },
        layer: if active { layer } else { None },
    };
    if active {
        let running = find_running_print(lib, companion);
        let matched_print = running.or_else(|| find_matching_print(lib, &sidecar));
        sidecar.print_id = matched_print
            .as_ref()
            .and_then(|p| p.get("id").and_then(Value::as_str).map(String::from));
        if sidecar.file.is_none() {
            sidecar.file = matched_print
                .as_ref()
                .and_then(|p| p.get("file").and_then(Value::as_str).map(String::from));
        }
        if let Some(root) = store_root {
            let models = load_models(lib);
            let match_file = sidecar.file.as_deref().or_else(|| {
                matched_print
                    .as_ref()
                    .and_then(|p| p.get("file").and_then(Value::as_str))
            });
            sidecar.model_id = ModelMatcher::new(root, &models).model_id(match_file, Some(companion));
        }
    }
    lib.store().write(&img_path, &jpeg, Expect::Any).map_err(err)?;
    let json_bytes = to_pretty(&sidecar).map_err(err)?;
    lib.store().write(&sidecar_path, &json_bytes, Expect::Any).map_err(err)?;
    Ok(MediaItem {
        path: Some(img_path),
        kind: sidecar.kind,
        role: sidecar.role,
        taken_at: sidecar.taken_at,
        status: Some(sidecar.status),
        plate: sidecar.plate,
        companion: Some(sidecar.companion),
        file: sidecar.file,
        print_id: sidecar.print_id,
        model_id: sidecar.model_id,
        favourite: false,
        reason: None,
        reason_detail: None,
        frame_count: None,
        first_frame: None,
        last_frame: None,
        ended_at: None,
        interval_secs: None,
        gaps: None,
        video: None,
        video_size: None,
        late: false,
        progress: sidecar.progress,
        layer: sidecar.layer,
    })
}

const SNAPSHOT_COOLDOWN: std::time::Duration = std::time::Duration::from_secs(2);

struct SnapSlot {
    in_flight: bool,
    last: Option<std::time::Instant>,
}

fn snap_slots() -> &'static std::sync::Mutex<HashMap<String, SnapSlot>> {
    static SLOTS: std::sync::OnceLock<std::sync::Mutex<HashMap<String, SnapSlot>>> =
        std::sync::OnceLock::new();
    SLOTS.get_or_init(|| std::sync::Mutex::new(HashMap::new()))
}

struct SnapGuard {
    printer: String,
    succeeded: bool,
}

impl Drop for SnapGuard {
    fn drop(&mut self) {
        let mut m = snap_slots().lock().unwrap();
        if let Some(slot) = m.get_mut(&self.printer) {
            slot.in_flight = false;
            if self.succeeded {
                slot.last = Some(std::time::Instant::now());
            }
        }
    }
}

fn acquire_snapshot_slot(printer: &str) -> CmdResult<SnapGuard> {
    let mut m = snap_slots().lock().unwrap();
    let slot = m.entry(printer.to_string()).or_insert(SnapSlot {
        in_flight: false,
        last: None,
    });
    if slot.in_flight {
        return Err("Already saving a picture from this printer. Please wait a moment.".into());
    }
    if let Some(last) = slot.last {
        if last.elapsed() < SNAPSHOT_COOLDOWN {
            return Err("Please wait 2 seconds between snapshots on the same printer.".into());
        }
    }
    slot.in_flight = true;
    Ok(SnapGuard {
        printer: printer.to_string(),
        succeeded: false,
    })
}

/// Takes a fresh picture from the printer's camera and saves it with role `snapshot`.
pub(crate) fn media_snapshot_now(state: &AppState, printer: &str) -> CmdResult<MediaItem> {
    let printer = printer.trim();
    if printer.is_empty() {
        return Err("Missing printer.".into());
    }
    let mut guard = acquire_snapshot_slot(printer)?;
    let data_url = crate::scrying::camera_now(state, printer)?;
    let raw_bytes = decode_data_url(&data_url)?;
    let live = crate::scrying::live_now(state)
        .ok()
        .and_then(|list| list.into_iter().find(|e| e.id == printer))
        .map(|e| e.live);
    let (file, status, progress, layer) = match live {
        Some(l) if l.state == "printing" || l.state == "paused" => (
            l.file,
            l.state,
            l.progress.map(|p| (p.clamp(0.0, 1.0) * 100.0).round() as u8),
            l.layer,
        ),
        Some(l) => (None, l.state, None, None),
        None => (None, "complete".to_string(), None, None),
    };
    let lib = state.library.read().unwrap();
    let Some(lib) = lib.as_ref() else {
        return Err("No library is open.".into());
    };
    let root = crate::vault::store_root_path(state);
    let item = save_snapshot_in(
        lib,
        root.as_deref(),
        printer,
        None,
        file,
        &status,
        progress,
        layer,
        None,
        &raw_bytes,
    )?;
    guard.succeeded = true;
    Ok(item)
}

#[tauri::command]
pub async fn media_snapshot(app: tauri::AppHandle, printer: String) -> CmdResult<MediaItem> {
    use tauri::Manager;
    tauri::async_runtime::spawn_blocking(move || media_snapshot_now(&app.state::<Arc<AppState>>(), &printer))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn media_list(app: tauri::AppHandle, filter: Option<MediaFilter>) -> CmdResult<Vec<MediaItem>> {
    off_window(app, move |state| media_list_now(state, &filter.unwrap_or_default())).await
}

#[tauri::command]
pub async fn media_picture(app: tauri::AppHandle, path: String) -> CmdResult<String> {
    off_window(app, move |state| media_picture_now(state, &path)).await
}

#[tauri::command]
pub async fn media_timelapse(app: tauri::AppHandle, path: String) -> CmdResult<MediaTimelapse> {
    off_window(app, move |state| media_timelapse_now(state, &path)).await
}

#[tauri::command]
pub async fn media_video(app: tauri::AppHandle, path: String) -> CmdResult<MediaVideoInfo> {
    off_window(app, move |state| media_video_now(state, &path)).await
}

/// Local-only Tauri command (not exposed through Hub dispatch) to run or re-run
/// frame alignment and deflicker analysis on a saved timelapse.
#[tauri::command]
pub async fn media_timelapse_analyse(
    app: tauri::AppHandle,
    path: String,
) -> CmdResult<MediaTimelapse> {
    use tauri::Manager;
    tauri::async_runtime::spawn_blocking(move || {
        media_timelapse_analyse_now(&app.state::<Arc<AppState>>(), &path)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The bytes of a timelapse video, for the desktop app's own player.
/// Phones and tablets stream it from the Hub instead.
#[tauri::command]
pub async fn media_video_data(state: State<'_, Arc<AppState>>, path: String) -> CmdResult<tauri::ipc::Response> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        validate_media_video_path(&path)?;
        let lib = state.library.read().unwrap();
        let lib = lib.as_ref().ok_or("No library is open.")?;
        let bytes = lib.store().read(&path).map_err(err)?.ok_or("That video isn't there any more.")?;
        Ok(tauri::ipc::Response::new(bytes))
    })
    .await
    .map_err(err)?
}

/// How many videos may be waiting before a phone is told to come back later.
const MAX_WAITING_VIDEOS: usize = 4;

/// Starts making a timelapse's `.m4v` in the background. Returns the job id.
#[tauri::command]
pub async fn media_timelapse_export(
    state: State<'_, Arc<AppState>>,
    path: String,
    options: Option<crate::timelapse_export::ExportOptions>,
) -> CmdResult<String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || media_timelapse_export_now(&state, &path, options, None))
        .await
        .map_err(err)?
}

/// Without `options`, makes it the way Settings say, and joins a job already
/// running for the same timelapse. With them, replaces that job.
///
/// A phone (`device`) may always make a missing video. Replacing one needs the
/// same permission as deleting it, and a phone can't queue up endless work.
pub(crate) fn media_timelapse_export_now(
    state: &AppState,
    path: &str,
    options: Option<crate::timelapse_export::ExportOptions>,
    device: Option<&Value>,
) -> CmdResult<String> {
    let folder = path.trim_end_matches('/').trim_end_matches(".json").to_string();
    validate_timelapse_folder(&folder)?;
    let video_rel = video_path_for_timelapse(&folder)?;
    let root_str = state
        .settings
        .lock()
        .unwrap()
        .library_path
        .clone()
        .ok_or("No library is open.")?;
    let lib_root = std::path::PathBuf::from(&root_str);

    let (frames_rel, frame_meta, saved_trim) = {
        let lib = state.library.read().unwrap();
        let lib = lib.as_ref().ok_or("No library is open.")?;
        let tl = media_timelapse_in(lib, &folder)?;
        if crate::watching::is_timelapse_recording_in(lib, &folder) {
            return Err("This timelapse is still recording. Its video can be made when the print ends.".into());
        }
        if tl.video.is_some() {
            crate::trash::check_media_delete_allowed(state, device)
                .map_err(|_| "Phones and tablets can't replace a video here. Allow it on the computer: Hub Settings › Paired devices › Allow paired phones and tablets to delete media.")?;
        }
        (tl.frames, tl.meta, tl.trim)
    };
    let running = crate::timelapse_export::running_job(&folder);
    if let (Some(job), None) = (&running, &options) {
        return Ok(job.clone());
    }
    // Checked before anything is stopped, so a refusal changes nothing.
    let others = crate::timelapse_export::running_count().saturating_sub(usize::from(running.is_some()));
    if device.is_some() && others >= MAX_WAITING_VIDEOS {
        return Err("The Hub is already making several videos. Try again when they're done.".into());
    }
    if let Some(job) = running {
        let _ = crate::timelapse_export::export_cancel(&job);
    }
    let ws = crate::watching::load_settings(state).map(|(s, _)| s).unwrap_or_default();
    let mut opts = options.unwrap_or_else(|| ws.video_options());
    if opts.ease_secs.is_none() {
        opts.ease_secs = Some(ws.timelapse_ease_secs);
    }
    if opts.ease_curve.is_none() {
        opts.ease_curve = Some(ws.timelapse_ease_curve.clone());
    }
    if opts.trim_start == 0 && opts.trim_end.is_none() {
        if let Some(t) = saved_trim {
            opts.trim_start = t.start;
            opts.trim_end = Some(t.end);
        }
    }
    let plan = crate::timelapse_export::validate_options_with_meta(&opts, &frames_rel, &frame_meta)?;
    let frame_paths: Vec<std::path::PathBuf> = frames_rel
        .iter()
        .map(|rel| lib_root.join(rel))
        .collect();

    crate::timelapse_export::start_export(crate::timelapse_export::ExportJobInput {
        lib_root,
        sidecar_rel: format!("{folder}.json"),
        video_rel,
        frame_paths,
        frame_meta,
        plan,
    })
}

/// Export progress.
#[tauri::command]
pub fn media_export_status(
    job: String,
) -> CmdResult<crate::timelapse_export::ExportJobStatus> {
    crate::timelapse_export::export_status(&job)
}

/// Cancels an export.
#[tauri::command]
pub fn media_export_cancel(
    job: String,
) -> CmdResult<crate::timelapse_export::ExportJobStatus> {
    crate::timelapse_export::export_cancel(&job)
}

/// Live timelapse status for a printer (read-only; Hub + Viewer allowed).
#[tauri::command]
pub fn media_timelapse_live(
    state: State<'_, Arc<AppState>>,
    printer: String,
) -> CmdResult<crate::watching::LiveTimelapseStatus> {
    crate::watching::timelapse_live_status(&state, &printer)
}

/// Start or stop timelapse recording for a printing printer (Hub allowed, Viewer denied).
#[tauri::command]
pub fn media_timelapse_control(
    state: State<'_, Arc<AppState>>,
    printer: String,
    action: String,
) -> CmdResult<crate::watching::LiveTimelapseStatus> {
    crate::watching::timelapse_control(&state, &printer, &action)
}

/// Local-only Tauri command to reveal a saved media file (e.g. exported `.m4v`) in Finder/Explorer.
#[tauri::command]
pub fn media_reveal(state: State<'_, Arc<AppState>>, path: String) -> CmdResult<()> {
    validate_media_path(&path)?;
    let root = state
        .settings
        .lock()
        .unwrap()
        .library_path
        .clone()
        .ok_or("No library is open.")?;
    let abs = Path::new(&root).join(&path);
    if !abs.exists() {
        return Err("That file isn't there any more.".into());
    }
    crate::vault::reveal(&abs)
}

/// Resolves a media picture (`.jpg`) or video (`.m4v`) to its absolute path, size, filename, and MIME type.
pub(crate) fn media_download_where_now(state: &AppState, path: &str) -> CmdResult<Value> {
    validate_media_path(path)?;
    let root = state
        .settings
        .lock()
        .unwrap()
        .library_path
        .clone()
        .ok_or("No library is open.")?;
    let abs = Path::new(&root).join(path);
    let md = std::fs::metadata(&abs).map_err(|_| "That file isn't there any more.".to_string())?;
    if !md.is_file() {
        return Err("That file isn't there any more.".into());
    }
    let filename = path.rsplit('/').next().unwrap_or("media").to_string();
    let content_type = if path.ends_with(".m4v") {
        "video/x-m4v"
    } else {
        "image/jpeg"
    };
    Ok(serde_json::json!({
        "path": abs.to_string_lossy(),
        "size": md.len(),
        "filename": filename,
        "content_type": content_type,
    }))
}

/// Desktop-only command to copy a media picture or clip to a user-chosen destination.
#[tauri::command]
pub fn media_save_copy(state: State<'_, Arc<AppState>>, path: String, dest: String) -> CmdResult<()> {
    validate_media_path(&path)?;
    if dest.trim().is_empty() {
        return Err("Pick a destination first.".into());
    }
    let root = state
        .settings
        .lock()
        .unwrap()
        .library_path
        .clone()
        .ok_or("No library is open.")?;
    let src = Path::new(&root).join(&path);
    if !src.is_file() {
        return Err("That file isn't there any more.".into());
    }
    std::fs::copy(&src, &dest).map_err(|e| format!("Couldn't save the file: {e}"))?;
    Ok(())
}

/// Saves or clears a non-destructive trim range (`start..=end`) in the timelapse sidecar JSON.
pub(crate) fn media_timelapse_trim_in(
    lib: &Library,
    path: &str,
    start: Option<usize>,
    end: Option<usize>,
) -> CmdResult<MediaTimelapse> {
    let folder = path.trim_end_matches('/').trim_end_matches(".json");
    validate_timelapse_folder(folder)?;
    let entries = lib.store().list(folder).map_err(err)?;
    let mut frames: Vec<String> = entries
        .into_iter()
        .map(|e| e.path)
        .filter(|p| p.ends_with(".jpg") && validate_media_path(p).is_ok())
        .collect();
    frames.sort();
    let sc_path = format!("{folder}.json");
    let bytes = lib
        .store()
        .read(&sc_path)
        .map_err(err)?
        .ok_or_else(|| "Timelapse sidecar not found.".to_string())?;
    let mut sc: TimelapseSidecar = serde_json::from_slice(&bytes).map_err(err)?;
    sc.trim = match (start, end) {
        (None, None) => None,
        (s_opt, e_opt) => {
            if frames.is_empty() {
                return Err("This timelapse has no frames.".into());
            }
            let s = s_opt.unwrap_or(0);
            let e = e_opt.unwrap_or(frames.len() - 1);
            if s >= frames.len() || e >= frames.len() || s > e {
                return Err("Trim range is out of bounds.".into());
            }
            if s == 0 && e + 1 == frames.len() {
                None
            } else {
                Some(TimelapseTrim { start: s, end: e })
            }
        }
    };
    save_timelapse_sidecar_in(lib, &sc_path, &sc)?;
    media_timelapse_in(lib, folder)
}

pub(crate) fn media_timelapse_trim_now(
    state: &AppState,
    path: &str,
    start: Option<usize>,
    end: Option<usize>,
) -> CmdResult<MediaTimelapse> {
    let lib = state.library.read().unwrap();
    let lib = lib.as_ref().ok_or("No library is open.")?;
    media_timelapse_trim_in(lib, path, start, end)
}

/// Saves or resets the non-destructive trim range for a timelapse.
#[tauri::command]
pub fn media_timelapse_trim(
    state: State<'_, Arc<AppState>>,
    path: String,
    start: Option<usize>,
    end: Option<usize>,
) -> CmdResult<MediaTimelapse> {
    media_timelapse_trim_now(&state, &path, start, end)
}

/// Moves a picture, clip, or timelapse into `.trash/media/` (30-day retention) and unlinks its print record.
#[tauri::command]
pub fn media_delete(state: State<'_, Arc<AppState>>, path: String) -> CmdResult<Value> {
    serde_json::to_value(crate::trash::delete_media_now(&state, &path, None)?).map_err(err)
}

pub(crate) fn dispatch(state: &AppState, cmd: &str, args: Value) -> CmdResult<Value> {
    let parse = |e: serde_json::Error| format!("Bad request: {e}");
    match cmd {
        "media_for_print" => {
            #[derive(Deserialize)]
            struct Args {
                #[serde(alias = "printId")]
                print_id: String,
            }
            let a: Args = serde_json::from_value(args).map_err(parse)?;
            serde_json::to_value(media_for_print_now(state, &a.print_id)?).map_err(err)
        }
        "media_for_model" => {
            #[derive(Deserialize)]
            struct Args {
                #[serde(alias = "modelId")]
                model_id: String,
            }
            let a: Args = serde_json::from_value(args).map_err(parse)?;
            serde_json::to_value(media_for_model_now(state, &a.model_id)?).map_err(err)
        }
        "media_timelapse_analyse" => {
            #[derive(Deserialize)]
            struct Args {
                path: String,
            }
            let a: Args = serde_json::from_value(args).map_err(parse)?;
            serde_json::to_value(media_timelapse_analyse_now(state, &a.path)?).map_err(err)
        }
        "media_list" => {
            #[derive(Deserialize, Default)]
            struct Args {
                #[serde(default)]
                filter: Option<MediaFilter>,
                #[serde(flatten)]
                flat: MediaFilter,
            }
            let a: Args = serde_json::from_value(args).map_err(parse)?;
            let f = a.filter.unwrap_or(a.flat);
            serde_json::to_value(media_list_now(state, &f)?).map_err(err)
        }
        "media_snapshot" => {
            #[derive(Deserialize)]
            struct Args {
                printer: String,
            }
            let a: Args = serde_json::from_value(args).map_err(parse)?;
            serde_json::to_value(media_snapshot_now(state, &a.printer)?).map_err(err)
        }
        "media_picture" => {
            #[derive(Deserialize)]
            struct Args {
                path: String,
            }
            let a: Args = serde_json::from_value(args).map_err(parse)?;
            serde_json::to_value(media_picture_now(state, &a.path)?).map_err(err)
        }
        "media_timelapse" => {
            #[derive(Deserialize)]
            struct Args {
                path: String,
            }
            let a: Args = serde_json::from_value(args).map_err(parse)?;
            serde_json::to_value(media_timelapse_now(state, &a.path)?).map_err(err)
        }
        "media_timelapse_trim" => {
            #[derive(Deserialize)]
            struct Args {
                path: String,
                #[serde(default)]
                start: Option<usize>,
                #[serde(default)]
                end: Option<usize>,
            }
            let a: Args = serde_json::from_value(args).map_err(parse)?;
            serde_json::to_value(media_timelapse_trim_now(state, &a.path, a.start, a.end)?).map_err(err)
        }
        "media_timelapse_export" => {
            #[derive(Deserialize)]
            struct Args {
                path: String,
                #[serde(default)]
                options: Option<crate::timelapse_export::ExportOptions>,
            }
            let device = args.get("_device").cloned();
            let a: Args = serde_json::from_value(args).map_err(parse)?;
            serde_json::to_value(media_timelapse_export_now(state, &a.path, a.options, device.as_ref())?).map_err(err)
        }
        "media_export_status" | "media_export_cancel" => {
            #[derive(Deserialize)]
            struct Args {
                job: String,
            }
            let a: Args = serde_json::from_value(args).map_err(parse)?;
            let st = if cmd == "media_export_cancel" {
                crate::timelapse_export::export_cancel(&a.job)?
            } else {
                crate::timelapse_export::export_status(&a.job)?
            };
            serde_json::to_value(st).map_err(err)
        }
        "media_timelapse_live" => {
            #[derive(Deserialize)]
            struct Args {
                printer: String,
            }
            let a: Args = serde_json::from_value(args).map_err(parse)?;
            serde_json::to_value(crate::watching::timelapse_live_status(state, &a.printer)?).map_err(err)
        }
        "media_timelapse_control" => {
            #[derive(Deserialize)]
            struct Args {
                printer: String,
                action: String,
            }
            let a: Args = serde_json::from_value(args).map_err(parse)?;
            serde_json::to_value(crate::watching::timelapse_control(state, &a.printer, &a.action)?).map_err(err)
        }
        "media_video" => {
            #[derive(Deserialize)]
            struct Args {
                path: String,
            }
            let a: Args = serde_json::from_value(args).map_err(parse)?;
            serde_json::to_value(media_video_now(state, &a.path)?).map_err(err)
        }
        "media_video_where" => {
            #[derive(Deserialize)]
            struct Args {
                path: String,
            }
            let a: Args = serde_json::from_value(args).map_err(parse)?;
            media_video_where_now(state, &a.path)
        }
        "media_download_where" => {
            #[derive(Deserialize)]
            struct Args {
                path: String,
            }
            let a: Args = serde_json::from_value(args).map_err(parse)?;
            media_download_where_now(state, &a.path)
        }
        "media_delete" => {
            let device = args.get("_device").cloned();
            #[derive(Deserialize)]
            struct Args {
                path: String,
            }
            let a: Args = serde_json::from_value(args).map_err(parse)?;
            serde_json::to_value(crate::trash::delete_media_now(state, &a.path, device.as_ref())?).map_err(err)
        }
        _ => Err(format!("Unknown command: {cmd}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use spoolbook_core::store::FolderStore;
    use spoolbook_vault::{clamp_crop, PrintPicture};

    fn temp_lib() -> (tempfile::TempDir, Library) {
        let dir = tempfile::tempdir().unwrap();
        let lib = Library::open_or_create(Box::new(FolderStore::new(dir.path())), "Test").unwrap();
        (dir, lib)
    }

    fn tiny_png(w: u32, h: u32) -> Vec<u8> {
        let img = spoolbook_watch::image::RgbImage::from_fn(w, h, |x, y| {
            spoolbook_watch::image::Rgb([(x % 256) as u8, (y % 256) as u8, 128])
        });
        let mut out = std::io::Cursor::new(Vec::new());
        img.write_to(&mut out, spoolbook_watch::image::ImageFormat::Png).unwrap();
        out.into_inner()
    }

    fn save_test_model(lib: &Library, store_root: &Path, id: &str, title: &str) -> Artifact {
        let folder = format!("personal/other/{id}");
        std::fs::create_dir_all(store_root.join(&folder)).unwrap();
        let art = Artifact {
            id: id.into(),
            title: title.into(),
            category: "other".into(),
            store: "test".into(),
            folder,
            created_at: "2026-12-20T00:00:00Z".into(),
            ..Default::default()
        };
        let v = serde_json::to_value(&art).unwrap();
        lib.save_record(RecordKind::Artifact, v, None, None, "test").unwrap();
        art
    }

    #[test]
    fn sidecar_round_trip() {
        let sc = MediaSidecar {
            schema: 1,
            kind: "picture".into(),
            role: "finished".into(),
            companion: "big-one".into(),
            job: Some("42".into()),
            file: Some("benchy.gcode".into()),
            status: "complete".into(),
            taken_at: "2026-12-21T18:30:00Z".into(),
            plate: Some("objects".into()),
            print_id: None,
            model_id: Some("benchy".into()),
            picture: Some("media/big-one/2026/20261221-183000-finished.jpg".into()),
            reason: None,
            reason_detail: None,
            late: false,
            progress: None,
            layer: None,
        };
        let bytes = to_pretty(&sc).unwrap();
        let raw: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(raw["schema"], 1);
        assert_eq!(raw["kind"], "picture");
        assert_eq!(raw["role"], "finished");
        assert_eq!(raw["companion"], "big-one");
        assert_eq!(raw["job"], "42");
        assert_eq!(raw["file"], "benchy.gcode");
        assert_eq!(raw["status"], "complete");
        assert_eq!(raw["taken_at"], "2026-12-21T18:30:00Z");
        assert_eq!(raw["plate"], "objects");
        assert!(raw["print_id"].is_null());
        assert_eq!(raw["model_id"], "benchy");
        assert_eq!(raw["picture"], "media/big-one/2026/20261221-183000-finished.jpg");
        assert!(raw.get("reason").is_none());
        let back: MediaSidecar = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(back, sc);
    }

    #[test]
    fn print_matching_job_time_and_no_match() {
        let base = MediaSidecar {
            schema: 1,
            kind: "picture".into(),
            role: "finished".into(),
            companion: "kobra".into(),
            job: Some("job-99".into()),
            file: Some("part.gcode".into()),
            status: "complete".into(),
            taken_at: "2026-12-21T12:00:00Z".into(),
            plate: None,
            print_id: None,
            model_id: None,
            picture: None,
            reason: None,
            reason_detail: None,
            late: false,
            progress: None,
            layer: None,
        };

        let p_job = json!({
            "id": "kobra-job-99",
            "companion": "kobra",
            "job": "job-99",
            "end": "2026-12-21T15:00:00Z"
        });
        assert!(matches_print(&base, &p_job));

        let p_wrong_job = json!({
            "id": "kobra-job-100",
            "companion": "kobra",
            "job": "job-100",
            "end": "2026-12-21T12:00:10Z"
        });
        assert!(!matches_print(&base, &p_wrong_job));

        let no_job_sidecar = MediaSidecar { job: None, ..base.clone() };
        let p_time_ok = json!({
            "id": "kobra-time-1",
            "companion": "kobra",
            "end": "2026-12-21T11:50:00Z"
        });
        assert!(matches_print(&no_job_sidecar, &p_time_ok));

        let p_time_far = json!({
            "id": "kobra-time-2",
            "companion": "kobra",
            "end": "2026-12-21T11:49:59Z"
        });
        assert!(!matches_print(&no_job_sidecar, &p_time_far));

        let p_other_comp = json!({
            "id": "other-job-99",
            "companion": "other",
            "job": "job-99",
            "end": "2026-12-21T12:00:00Z"
        });
        assert!(!matches_print(&base, &p_other_comp));
    }

    #[test]
    fn media_picture_refuses_bad_paths() {
        assert!(validate_media_path("media/kobra/2026/20261221-120000-finished.jpg").is_ok());
        assert!(validate_media_path("media/kobra/2026/20261221-120000-timelapse/0001.jpg").is_ok());
        assert!(validate_media_path("media/kobra/2026/20261221-120000-timelapse.m4v").is_ok());
        assert!(validate_media_video_path("media/kobra/2026/20261221-120000-timelapse.m4v").is_ok());
        assert!(validate_media_video_path("media/kobra/2026/20261221-120000-finished.jpg").is_err());

        for bad in [
            "",
            "/media/kobra/2026/a.jpg",
            "/media/kobra/2026/20261221-120000-timelapse.m4v",
            "media/../secrets.jpg",
            "media/kobra/../../etc/passwd.jpg",
            "media/kobra/2026/../20261221-120000-timelapse.m4v",
            "media/kobra/2026/20261221-120000-timelapse/../0001.jpg",
            "media/kobra/2026/not-tl/0001.jpg",
            "media/kobra/2026/20261221-120000-timelapse/0001.png",
            "media/kobra/2026/20261221-120000-timelapse/0001.m4v",
            "media/kobra/2026/20261221-120000-finished.m4v",
            "media/kobra/2026/-timelapse.m4v",
            "media/kobra/2026/.hidden-timelapse.m4v",
            "media/kobra/2026/20261221-120000-timelapse.mp4",
            "media/kobra/2026/20261221-120000-timelapse.mov",
            "media/./a.jpg",
            "media//a.jpg",
            "media\\kobra\\a.jpg",
            "media/kobra/2026/a.json",
            "media/kobra/2026/a.png",
            "watching/frames/kobra/a.jpg",
            "prints/2026/p1.json",
            "media/a.jpg\0.png",
            "media/C:/a.jpg",
        ] {
            assert!(validate_media_path(bad).is_err(), "should reject {bad:?}");
        }
    }

    #[test]
    fn timelapse_sidecar_frames_space_and_encode_1280() {
        let (_dir, lib) = temp_lib();
        assert!(!has_enough_space(MIN_FREE_BYTES - 1));
        assert!(has_enough_space(MIN_FREE_BYTES));

        let big = tiny_png(1920, 1080);
        let jpg = encode_jpeg_max_1280(&big).unwrap();
        let decoded = spoolbook_watch::image::load_from_memory(&jpg).unwrap();
        assert_eq!(decoded.width(), 1280);
        assert_eq!(decoded.height(), 720);

        let (folder, sc_path) = timelapse_paths("kobra", "2026-12-22T14:00:00Z");
        assert_eq!(folder, "media/kobra/2026/20261222-140000-timelapse");
        let f2 = save_timelapse_frame_in(&lib, &folder, 2, &jpg).unwrap();
        let f1 = save_timelapse_frame_in(&lib, &folder, 1, &jpg).unwrap();
        let sc = TimelapseSidecar {
            schema: 1,
            kind: "timelapse".into(),
            companion: "kobra".into(),
            job: Some("77".into()),
            file: Some("benchy.gcode".into()),
            status: "complete".into(),
            started_at: "2026-12-22T14:00:00Z".into(),
            ended_at: Some("2026-12-22T14:30:00Z".into()),
            print_id: Some("kobra-77".into()),
            model_id: None,
            folder: Some(folder.clone()),
            frame_count: 2,
            interval_secs: Some(20),
            pacing: Some("interval".into()),
            style_used: Some("steady".into()),
            gaps: 1,
            first_frame: Some(f1.clone()),
            last_frame: Some(f2.clone()),
            frames: vec![
                TimelapseFrameMeta { file: "0001.jpg".into(), score: Some(0.0), ..Default::default() },
                TimelapseFrameMeta { file: "0002.jpg".into(), score: Some(3.25), ..Default::default() },
            ],
            export: None,
            trim: None,
            reason: None,
            reason_detail: None,
            stale_closed: false,
            last_layer: None,
            light_mode: None,
            light_original: None,
            light_overridden: false,
            kept_ys: Vec::new(),
        };
        save_timelapse_sidecar_in(&lib, &sc_path, &sc).unwrap();
        let back: TimelapseSidecar = serde_json::from_slice(&lib.store().read(&sc_path).unwrap().unwrap()).unwrap();
        assert_eq!(back, sc);

        let tl = media_timelapse_in(&lib, &folder).unwrap();
        assert_eq!(tl.frames, vec![f1.clone(), f2.clone()]);
        assert_eq!(tl.style_used.as_deref(), Some("steady"));
        assert_eq!(tl.meta.len(), 2);
        assert!(media_timelapse_in(&lib, "media/../etc").is_err());

        // Running analysis preserves burst scores, populates dx/dy/gain, and never alters JPEG bytes.
        let f1_before = lib.store().read(&f1).unwrap().unwrap();
        let analysed = analyse_timelapse_in(&lib, &folder).unwrap();
        assert_eq!(analysed.meta.len(), 2);
        assert_eq!(analysed.meta[1].score, Some(3.25));
        assert!(analysed.meta[1].gain.is_some());
        assert_eq!(analysed.meta[0].dx, Some(0.0));
        let f1_after = lib.store().read(&f1).unwrap().unwrap();
        assert_eq!(f1_before, f1_after, "saved JPEG bytes must never be modified");

        let items = for_print_in(&lib, "kobra-77").unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].kind, "timelapse");
        assert_eq!(items[0].frame_count, Some(2));
        assert_eq!(items[0].gaps, Some(1));
    }

    #[test]
    fn encode_jpeg_caps_long_edge_at_1920() {
        let big = tiny_png(2400, 1200);
        let jpg = encode_jpeg_max_1920(&big).unwrap();
        assert!(jpg.starts_with(&[0xff, 0xd8]));
        let decoded = spoolbook_watch::image::load_from_memory(&jpg).unwrap();
        assert_eq!(decoded.width(), 1920);
        assert_eq!(decoded.height(), 960);
    }

    #[test]
    fn on_print_saved_backfills_print_id_and_media_for_print_finds_it() {
        let (_dir, lib) = temp_lib();
        let (img_path, sidecar_path) = finished_paths("kobra", "2026-12-21T12:00:25Z");
        let jpg = encode_jpeg_max_1920(&tiny_png(64, 48)).unwrap();
        let sidecar = MediaSidecar {
            schema: 1,
            kind: "picture".into(),
            role: "finished".into(),
            companion: "kobra".into(),
            job: None,
            file: Some("benchy.gcode".into()),
            status: "complete".into(),
            taken_at: "2026-12-21T12:00:25Z".into(),
            plate: Some("clear".into()),
            print_id: None,
            model_id: None,
            picture: None,
            reason: None,
            reason_detail: None,
            late: false,
            progress: None,
            layer: None,
        };
        lib.store().write(&img_path, &jpg, Expect::Any).unwrap();
        lib.store().write(&sidecar_path, &to_pretty(&sidecar).unwrap(), Expect::Any).unwrap();

        let print_val = json!({
            "id": "kobra-17",
            "companion": "kobra",
            "job": "17",
            "status": "completed",
            "start": "2026-12-21T11:30:00Z",
            "end": "2026-12-21T12:00:00Z",
            "file": "benchy.gcode"
        });
        assert!(on_print_saved(&lib, &print_val));

        let updated: MediaSidecar = serde_json::from_slice(&lib.store().read(&sidecar_path).unwrap().unwrap()).unwrap();
        assert_eq!(updated.print_id.as_deref(), Some("kobra-17"));

        let items = for_print_in(&lib, "kobra-17").unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].path.as_deref(), Some(img_path.as_str()));
        assert_eq!(items[0].plate.as_deref(), Some("clear"));
        assert!(items[0].reason.is_none());

        let url = picture_in(&lib, &img_path).unwrap();
        assert!(url.starts_with("data:image/jpeg;base64,"));
        assert!(picture_in(&lib, "../etc/passwd").is_err());
    }

    #[test]
    fn missing_picture_sidecar_round_trips_and_links() {
        let (_dir, lib) = temp_lib();
        let path = save_finished_missing_in(
            &lib,
            "big-one",
            Some("77".into()),
            Some("vase.gcode".into()),
            "error",
            Some("2026-12-22T09:15:00Z"),
            "camera_failed",
            Some("The camera didn't answer.".into()),
            None,
        )
        .unwrap();
        let raw: Value = serde_json::from_slice(&lib.store().read(&path).unwrap().unwrap()).unwrap();
        assert!(raw["picture"].is_null());
        assert_eq!(raw["reason"], "camera_failed");
        assert_eq!(raw["reason_detail"], "The camera didn't answer.");
        assert_eq!(raw["status"], "failed");

        let print_val = json!({
            "id": "big-one-77",
            "companion": "big-one",
            "job": "77",
            "status": "failed",
            "end": "2026-12-22T09:15:00Z",
            "file": "vase.gcode"
        });
        assert!(on_print_saved(&lib, &print_val));

        let items = for_print_in(&lib, "big-one-77").unwrap();
        assert_eq!(items.len(), 1);
        assert!(items[0].path.is_none());
        assert_eq!(items[0].reason.as_deref(), Some("camera_failed"));
        assert_eq!(items[0].reason_detail.as_deref(), Some("The camera didn't answer."));
        assert_eq!(items[0].status.as_deref(), Some("failed"));
    }

    #[test]
    fn model_link_saved_and_computed_without_rewriting_old_sidecars() {
        let (dir, lib) = temp_lib();
        let store_root = dir.path().join("models");
        save_test_model(&lib, &store_root, "swing-bin", "Swing Bin");

        // 1. New picture saved via save_finished_picture_in gets model_id at save time.
        let sidecar_path = save_finished_picture_in(
            &lib,
            Some(&store_root),
            "kobra",
            Some("101".into()),
            Some("swing-bin_AC-KobraS1M.gcode.3mf".into()),
            "complete",
            Some("2026-12-22T10:00:00Z"),
            &tiny_png(64, 48),
        )
        .unwrap();
        let saved: MediaSidecar =
            serde_json::from_slice(&lib.store().read(&sidecar_path).unwrap().unwrap()).unwrap();
        assert_eq!(saved.model_id.as_deref(), Some("swing-bin"));

        // 2. Older sidecar (no model_id field) is matched on read without rewriting the file.
        let (old_img, old_sc_path) = finished_paths("kobra", "2026-12-21T08:00:00Z");
        let jpg = encode_jpeg_max_1920(&tiny_png(64, 48)).unwrap();
        let old_json = to_pretty(&MediaSidecar {
            schema: 1,
            kind: "picture".into(),
            role: "finished".into(),
            companion: "kobra".into(),
            job: None,
            file: Some("swing-bin_plate1.gcode".into()),
            status: "complete".into(),
            taken_at: "2026-12-21T08:00:00Z".into(),
            plate: None,
            print_id: None,
            model_id: None,
            picture: Some(old_img.clone()),
            reason: None,
            reason_detail: None,
            late: false,
            progress: None,
            layer: None,
        })
        .unwrap();
        lib.store().write(&old_img, &jpg, Expect::Any).unwrap();
        lib.store().write(&old_sc_path, &old_json, Expect::Any).unwrap();

        let for_model = for_model_in(&lib, Some(&store_root), "swing-bin").unwrap();
        assert_eq!(for_model.len(), 2);
        // Newest first.
        assert_eq!(for_model[0].taken_at, "2026-12-22T10:00:00Z");
        assert_eq!(for_model[1].taken_at, "2026-12-21T08:00:00Z");
        assert_eq!(for_model[1].model_id.as_deref(), Some("swing-bin"));

        // Old sidecar bytes must be untouched on disk.
        let after = lib.store().read(&old_sc_path).unwrap().unwrap();
        assert_eq!(after, old_json, "old sidecars must not be rewritten on read");
    }

    #[test]
    fn media_list_filters_paging_and_skips_reason_only() {
        let (dir, lib) = temp_lib();
        let store_root = dir.path().join("models");
        let mut swing = save_test_model(&lib, &store_root, "swing-bin", "Swing Bin");
        save_test_model(&lib, &store_root, "dragon-kit", "Dragon Kit");

        let png = tiny_png(32, 32);
        save_finished_picture_in(
            &lib,
            Some(&store_root),
            "kobra",
            None,
            Some("swing-bin.gcode".into()),
            "complete",
            Some("2026-12-20T10:00:00Z"),
            &png,
        )
        .unwrap();
        save_finished_picture_in(
            &lib,
            Some(&store_root),
            "a1",
            None,
            Some("swing-bin_v2.gcode".into()),
            "cancelled",
            Some("2026-12-21T10:00:00Z"),
            &png,
        )
        .unwrap();
        save_finished_picture_in(
            &lib,
            Some(&store_root),
            "kobra",
            None,
            Some("dragon-kit.gcode".into()),
            "failed",
            Some("2026-12-22T10:00:00Z"),
            &png,
        )
        .unwrap();
        // Reason-only sidecar must NOT show up in media_list.
        save_finished_missing_in(
            &lib,
            "kobra",
            None,
            Some("swing-bin.gcode".into()),
            "complete",
            Some("2026-12-22T12:00:00Z"),
            "no_camera",
            None,
            None,
        )
        .unwrap();

        // Mark one picture as favourite on the swing-bin model.
        let (fav_img, _) = finished_paths("kobra", "2026-12-20T10:00:00Z");
        swing.print_pictures.push(PrintPicture {
            path: fav_img.clone(),
            favourite: true,
            crop: None,
        });
        let (recs, _) = lib.list_records(RecordKind::Artifact).unwrap();
        let existing = recs
            .iter()
            .find(|r| r.record.get("id").and_then(Value::as_str) == Some("swing-bin"))
            .unwrap();
        lib.save_record(
            RecordKind::Artifact,
            serde_json::to_value(&swing).unwrap(),
            Some(&existing.path),
            Some(existing.version.clone()),
            "test",
        )
        .unwrap();

        // Unfiltered: 3 pictures (reason-only excluded), newest first.
        let all = list_in(&lib, Some(&store_root), &MediaFilter::default()).unwrap();
        assert_eq!(all.len(), 3);
        assert_eq!(all[0].taken_at, "2026-12-22T10:00:00Z");
        assert_eq!(all[2].taken_at, "2026-12-20T10:00:00Z");
        assert!(all[2].favourite);

        // Printer filter.
        let by_printer = list_in(
            &lib,
            Some(&store_root),
            &MediaFilter { printer: Some("a1".into()), ..Default::default() },
        )
        .unwrap();
        assert_eq!(by_printer.len(), 1);
        assert_eq!(by_printer[0].companion.as_deref(), Some("a1"));

        // Model title search filter.
        let by_model = list_in(
            &lib,
            Some(&store_root),
            &MediaFilter { model: Some("dragon".into()), ..Default::default() },
        )
        .unwrap();
        assert_eq!(by_model.len(), 1);
        assert_eq!(by_model[0].model_id.as_deref(), Some("dragon-kit"));

        // Status filter ("finished" maps to "complete").
        let by_status = list_in(
            &lib,
            Some(&store_root),
            &MediaFilter { status: Some("finished".into()), ..Default::default() },
        )
        .unwrap();
        assert_eq!(by_status.len(), 1);
        assert_eq!(by_status[0].status.as_deref(), Some("complete"));

        // Date range filter.
        let by_date = list_in(
            &lib,
            Some(&store_root),
            &MediaFilter {
                from: Some("2026-12-21".into()),
                to: Some("2026-12-21".into()),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(by_date.len(), 1);
        assert_eq!(by_date[0].taken_at, "2026-12-21T10:00:00Z");

        // Favourites only.
        let by_fav = list_in(
            &lib,
            Some(&store_root),
            &MediaFilter { favourites_only: true, ..Default::default() },
        )
        .unwrap();
        assert_eq!(by_fav.len(), 1);
        assert_eq!(by_fav[0].path.as_deref(), Some(fav_img.as_str()));

        // Paging (page_size = 2).
        let p0 = list_in(
            &lib,
            Some(&store_root),
            &MediaFilter { page: 0, page_size: Some(2), ..Default::default() },
        )
        .unwrap();
        let p1 = list_in(
            &lib,
            Some(&store_root),
            &MediaFilter { page: 1, page_size: Some(2), ..Default::default() },
        )
        .unwrap();
        assert_eq!(p0.len(), 2);
        assert_eq!(p1.len(), 1);
        assert_ne!(p0[0].path, p1[0].path);
    }

    #[test]
    fn crop_clamping_vault_update_round_trip_and_cropped_cover_render() {
        // 1. Crop clamping bounds (0..=1, w/h > 0.02, x+w <= 1, y+h <= 1).
        let c1 = clamp_crop([-0.2, 0.99, 0.005, 0.001]);
        assert!(c1[0] >= 0.0 && c1[1] >= 0.0);
        assert!(c1[2] > 0.02 && c1[3] > 0.02);
        assert!(c1[0] + c1[2] <= 1.0001 && c1[1] + c1[3] <= 1.0001);

        let c2 = clamp_crop([0.8, 0.7, 0.5, 0.6]);
        assert!((c2[0] - 0.5).abs() < 1e-5);
        assert!((c2[1] - 0.4).abs() < 1e-5);
        assert!((c2[2] - 0.5).abs() < 1e-5);
        assert!((c2[3] - 0.6).abs() < 1e-5);

        let c_nan = clamp_crop([f32::NAN, 0.0, 0.5, 0.5]);
        assert_eq!(c_nan, [0.0, 0.0, 1.0, 1.0]);

        // 2. Build a 100x100 4-quadrant test image:
        //    TL = red (255,0,0), TR = green (0,255,0), BL = blue (0,0,255), BR = yellow (255,255,0).
        let quad = spoolbook_watch::image::RgbImage::from_fn(100, 100, |x, y| {
            match (x >= 50, y >= 50) {
                (false, false) => spoolbook_watch::image::Rgb([255, 0, 0]),
                (true, false) => spoolbook_watch::image::Rgb([0, 255, 0]),
                (false, true) => spoolbook_watch::image::Rgb([0, 0, 255]),
                (true, true) => spoolbook_watch::image::Rgb([255, 255, 0]),
            }
        });
        let mut orig_jpg = Vec::new();
        spoolbook_watch::image::codecs::jpeg::JpegEncoder::new_with_quality(&mut orig_jpg, 95)
            .encode_image(&quad)
            .unwrap();

        let dir = tempfile::tempdir().unwrap();
        let lib_dir = dir.path().join("lib");
        std::fs::create_dir_all(&lib_dir).unwrap();
        let lib = Library::open_or_create(Box::new(FolderStore::new(&lib_dir)), "Test").unwrap();
        let store_root = lib_dir.join("models");
        save_test_model(&lib, &store_root, "quad-model", "Quad Model");

        let (img_path, _) = finished_paths("kobra", "2026-12-22T15:00:00Z");
        lib.store().write(&img_path, &orig_jpg, Expect::Any).unwrap();

        let state = AppState::for_test(lib, dir.path().to_path_buf());
        state.settings.lock().unwrap().library_path = Some(lib_dir.display().to_string());

        // Crop bottom-right quadrant (yellow): x=0.5, y=0.5, w=0.5, h=0.5.
        let updated = crate::vault::dispatch(
            &state,
            "vault_update",
            json!({
                "id": "quad-model",
                "print_pictures": [
                    { "path": img_path, "favourite": true, "crop": [0.5, 0.5, 0.5, 0.5] }
                ],
                "cover": img_path
            }),
        )
        .unwrap();

        let rec = updated.get("record").unwrap();
        let art: Artifact = serde_json::from_value(rec.clone()).unwrap();
        assert_eq!(art.print_pictures.len(), 1);
        assert!(art.print_pictures[0].favourite);
        assert_eq!(art.print_pictures[0].crop, Some([0.5, 0.5, 0.5, 0.5]));
        assert_eq!(art.cover.as_deref(), Some("images/print-cover.jpg"));

        // Verify rendered cover dimensions (50x50) and color (yellow in center).
        let cover_bytes =
            std::fs::read(store_root.join(&art.folder).join("images/print-cover.jpg")).unwrap();
        let cover_img = spoolbook_watch::image::load_from_memory(&cover_bytes).unwrap().to_rgb8();
        assert_eq!(cover_img.width(), 50);
        assert_eq!(cover_img.height(), 50);
        let px = cover_img.get_pixel(25, 25);
        assert!(px[0] > 200 && px[1] > 200 && px[2] < 60, "expected yellow BR quadrant, got {:?}", px);

        // Verify thumbnail was also created.
        assert!(store_root.join(&art.folder).join(spoolbook_vault::THUMB).is_file());

        // Verify original JPEG in media/ was NOT modified.
        let orig_after = state.library.read().unwrap().as_ref().unwrap().store().read(&img_path).unwrap().unwrap();
        assert_eq!(orig_after, orig_jpg, "original media JPEG must never be modified");
    }

    #[test]
    fn timelapse_and_picture_overlap_backfills_print_id_on_read() {
        let (_dir, lib) = temp_lib();
        let jpg = encode_jpeg_max_1280(&tiny_png(64, 48)).unwrap();
        let (folder, tl_sc_path) = timelapse_paths("a1", "2026-12-22T10:05:00Z");
        let f1 = save_timelapse_frame_in(&lib, &folder, 1, &jpg).unwrap();
        // Timelapse started during the print and ended 30 minutes before print.end (outside 10 min end window,
        // but overlapping print start..end).
        let tl_sc = TimelapseSidecar {
            schema: 1,
            kind: "timelapse".into(),
            companion: "a1".into(),
            job: None,
            file: Some("vase.3mf".into()),
            status: "complete".into(),
            started_at: "2026-12-22T10:05:00Z".into(),
            ended_at: Some("2026-12-22T10:30:00Z".into()),
            print_id: None,
            model_id: None,
            folder: Some(folder.clone()),
            frame_count: 1,
            interval_secs: Some(20),
            pacing: Some("interval".into()),
            style_used: Some("interval".into()),
            gaps: 0,
            first_frame: Some(f1.clone()),
            last_frame: Some(f1),
            frames: Vec::new(),
            export: None,
            trim: None,
            reason: None,
            reason_detail: None,
            stale_closed: false,
            last_layer: None,
            light_mode: None,
            light_original: None,
            light_overridden: false,
            kept_ys: Vec::new(),
        };
        save_timelapse_sidecar_in(&lib, &tl_sc_path, &tl_sc).unwrap();

        // Save the print record spanning 10:00 -> 11:00.
        lib.save_record(
            RecordKind::Print,
            json!({
                "id": "a1-run-1",
                "companion": "a1",
                "status": "completed",
                "start": "2026-12-22T10:00:00Z",
                "end": "2026-12-22T11:00:00Z",
                "file": "vase.3mf"
            }),
            None,
            None,
            "test",
        )
        .unwrap();

        // for_print_in matches by start..end overlap and persists print_id back to sidecar JSON.
        let items = for_print_in(&lib, "a1-run-1").unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].kind, "timelapse");
        assert_eq!(items[0].print_id.as_deref(), Some("a1-run-1"));

        let persisted: TimelapseSidecar =
            serde_json::from_slice(&lib.store().read(&tl_sc_path).unwrap().unwrap()).unwrap();
        assert_eq!(persisted.print_id.as_deref(), Some("a1-run-1"));
    }

    #[test]
    fn late_finished_picture_round_trips_and_matches_within_two_hours() {
        let (_dir, lib) = temp_lib();
        let sc_path = save_finished_picture_with_opts_in(
            &lib,
            None,
            "kobra",
            None,
            Some("bracket.3mf".into()),
            "complete",
            Some("2026-12-22T12:30:00Z"),
            &tiny_png(64, 48),
            Some("kobra-late-1".into()),
            true,
        )
        .unwrap();

        let saved: MediaSidecar =
            serde_json::from_slice(&lib.store().read(&sc_path).unwrap().unwrap()).unwrap();
        assert!(saved.late);
        assert_eq!(saved.print_id.as_deref(), Some("kobra-late-1"));

        let items = for_print_in(&lib, "kobra-late-1").unwrap();
        assert_eq!(items.len(), 1);
        assert!(items[0].late);

        // Matching check for an unlinked late picture: within 2 h matches, >2 h does not.
        let unlinked_late = MediaSidecar { print_id: None, ..saved };
        let p_90m = json!({
            "id": "kobra-late-1",
            "companion": "kobra",
            "start": "2026-12-22T10:00:00Z",
            "end": "2026-12-22T11:00:00Z"
        });
        assert!(matches_print(&unlinked_late, &p_90m));

        let p_3h = json!({
            "id": "kobra-late-old",
            "companion": "kobra",
            "start": "2026-12-22T08:00:00Z",
            "end": "2026-12-22T09:00:00Z"
        });
        assert!(!matches_print(&unlinked_late, &p_3h));
    }

    #[test]
    fn timelapse_trim_persists_without_modifying_frames() {
        let (_dir, lib) = temp_lib();
        let jpg = encode_jpeg_max_1280(&tiny_png(64, 48)).unwrap();
        let (folder, sc_path) = timelapse_paths("kobra", "2026-12-23T09:00:00Z");
        let f1 = save_timelapse_frame_in(&lib, &folder, 1, &jpg).unwrap();
        let f2 = save_timelapse_frame_in(&lib, &folder, 2, &jpg).unwrap();
        let f3 = save_timelapse_frame_in(&lib, &folder, 3, &jpg).unwrap();
        let f4 = save_timelapse_frame_in(&lib, &folder, 4, &jpg).unwrap();
        let sc = TimelapseSidecar {
            schema: 1,
            kind: "timelapse".into(),
            companion: "kobra".into(),
            job: None,
            file: Some("part.gcode".into()),
            status: "complete".into(),
            started_at: "2026-12-23T09:00:00Z".into(),
            ended_at: Some("2026-12-23T09:10:00Z".into()),
            print_id: None,
            model_id: None,
            folder: Some(folder.clone()),
            frame_count: 4,
            interval_secs: Some(15),
            pacing: Some("interval".into()),
            style_used: Some("steady".into()),
            gaps: 0,
            first_frame: Some(f1.clone()),
            last_frame: Some(f4),
            frames: Vec::new(),
            export: None,
            trim: None,
            reason: None,
            reason_detail: None,
            stale_closed: false,
            last_layer: None,
            light_mode: None,
            light_original: None,
            light_overridden: false,
            kept_ys: Vec::new(),
        };
        save_timelapse_sidecar_in(&lib, &sc_path, &sc).unwrap();

        let tl = media_timelapse_trim_in(&lib, &folder, Some(1), Some(2)).unwrap();
        assert_eq!(tl.trim, Some(TimelapseTrim { start: 1, end: 2 }));
        assert_eq!(tl.frames.len(), 4, "all original frames must remain on disk");
        assert_eq!(lib.store().read(&f1).unwrap().unwrap(), jpg);
        assert_eq!(lib.store().read(&f2).unwrap().unwrap(), jpg);
        assert_eq!(lib.store().read(&f3).unwrap().unwrap(), jpg);

        // Out-of-bounds trim is rejected.
        assert!(media_timelapse_trim_in(&lib, &folder, Some(3), Some(1)).is_err());
        assert!(media_timelapse_trim_in(&lib, &folder, Some(0), Some(10)).is_err());

        // Reset trim clears sidecar field.
        let reset = media_timelapse_trim_in(&lib, &folder, None, None).unwrap();
        assert_eq!(reset.trim, None);
    }

    #[test]
    fn stale_recording_timelapse_closes_on_load_with_print_status_or_stopped() {
        let (_dir, lib) = temp_lib();
        let jpg = encode_jpeg_max_1280(&tiny_png(64, 48)).unwrap();

        // Case 1: Linked to a completed print record -> closes to "complete" with ended_at.
        let (folder1, sc_path1) = timelapse_paths("kobra", "2026-12-23T08:00:00Z");
        let f1 = save_timelapse_frame_in(&lib, &folder1, 1, &jpg).unwrap();
        lib.save_record(
            RecordKind::Print,
            json!({
                "id": "kobra-p1",
                "companion": "kobra",
                "status": "completed",
                "start": "2026-12-23T08:00:00Z",
                "end": "2026-12-23T08:30:00Z",
                "file": "part1.3mf"
            }),
            None,
            None,
            "test",
        )
        .unwrap();
        let sc1 = TimelapseSidecar {
            schema: 1,
            kind: "timelapse".into(),
            companion: "kobra".into(),
            job: None,
            file: Some("part1.3mf".into()),
            status: "recording".into(),
            started_at: "2026-12-23T08:00:00Z".into(),
            ended_at: None,
            print_id: Some("kobra-p1".into()),
            model_id: None,
            folder: Some(folder1.clone()),
            frame_count: 1,
            interval_secs: Some(15),
            pacing: Some("interval".into()),
            style_used: Some("interval".into()),
            gaps: 0,
            first_frame: Some(f1.clone()),
            last_frame: Some(f1),
            frames: Vec::new(),
            export: None,
            trim: None,
            reason: None,
            reason_detail: None,
            stale_closed: false,
            last_layer: None,
            light_mode: None,
            light_original: None,
            light_overridden: false,
            kept_ys: Vec::new(),
        };
        save_timelapse_sidecar_in(&lib, &sc_path1, &sc1).unwrap();

        // Case 2: No linked print record + stale watching snapshot -> closes to "stopped" and clears snapshot.
        let (folder2, sc_path2) = timelapse_paths("a1", "2026-12-23T09:00:00Z");
        let f2 = save_timelapse_frame_in(&lib, &folder2, 1, &jpg).unwrap();
        let sc2 = TimelapseSidecar {
            companion: "a1".into(),
            file: Some("part2.3mf".into()),
            started_at: "2026-12-23T09:00:00Z".into(),
            print_id: None,
            folder: Some(folder2.clone()),
            first_frame: Some(f2.clone()),
            last_frame: Some(f2),
            ..sc1.clone()
        };
        save_timelapse_sidecar_in(&lib, &sc_path2, &sc2).unwrap();
        lib.store()
            .write(
                "watching/timelapse/a1.json",
                &serde_json::to_vec(&json!({
                    "printer": "a1",
                    "state": "recording",
                    "frame_count": 1,
                    "folder": folder2,
                    "sidecar_path": sc_path2,
                    "updated_at": "2020-01-01T00:00:00Z"
                }))
                .unwrap(),
                Expect::Any,
            )
            .unwrap();

        let items = list_in(&lib, None, &MediaFilter::default()).unwrap();
        assert_eq!(items.len(), 2);
        let i1 = items.iter().find(|i| i.path.as_deref() == Some(folder1.as_str())).unwrap();
        let i2 = items.iter().find(|i| i.path.as_deref() == Some(folder2.as_str())).unwrap();
        assert_eq!(i1.status.as_deref(), Some("complete"));
        assert!(i1.ended_at.is_some());
        assert_eq!(i2.status.as_deref(), Some("stopped"));
        assert!(i2.ended_at.is_some());

        // Both persisted to disk and stale snapshot cleared.
        let persisted1: TimelapseSidecar =
            serde_json::from_slice(&lib.store().read(&sc_path1).unwrap().unwrap()).unwrap();
        let persisted2: TimelapseSidecar =
            serde_json::from_slice(&lib.store().read(&sc_path2).unwrap().unwrap()).unwrap();
        assert_eq!(persisted1.status, "complete");
        assert_eq!(persisted2.status, "stopped");
        assert!(lib.store().read("watching/timelapse/a1.json").unwrap().is_none());
    }

    #[test]
    fn snapshot_role_filter_and_old_sidecar_compatibility() {
        let dir = tempfile::tempdir().unwrap();
        let lib = Library::open_or_create(Box::new(FolderStore::new(dir.path())), "Test").unwrap();
        let jpg = encode_jpeg_max_1920(&tiny_png(64, 48)).unwrap();
        let saved = save_snapshot_in(
            &lib,
            None,
            "p1",
            None,
            Some("benchy.gcode".into()),
            "printing",
            Some(42),
            Some(120),
            Some("2026-12-23T12:00:00Z"),
            &jpg,
        )
        .unwrap();
        assert_eq!(saved.role, "snapshot");
        assert_eq!(saved.progress, Some(42));
        assert_eq!(saved.layer, Some(120));

        // Also save a finished picture so filters can distinguish them.
        save_finished_picture_in(
            &lib,
            None,
            "p1",
            None,
            Some("benchy.gcode".into()),
            "complete",
            Some("2026-12-23T13:00:00Z"),
            &jpg,
        )
        .unwrap();

        let snaps = list_in(&lib, Some(dir.path()), &MediaFilter { role: Some("snapshot".into()), ..Default::default() }).unwrap();
        assert_eq!(snaps.len(), 1);
        assert_eq!(snaps[0].role, "snapshot");

        let finished = list_in(&lib, Some(dir.path()), &MediaFilter { role: Some("finished".into()), ..Default::default() }).unwrap();
        assert_eq!(finished.len(), 1);
        assert_eq!(finished[0].role, "finished");

        // Old struct without progress/layer must still read the snapshot sidecar JSON.
        #[derive(Deserialize)]
        struct OldSidecar {
            schema: u32,
            role: String,
            companion: String,
        }
        let sc_path = saved.path.as_ref().unwrap().replace(".jpg", ".json");
        let bytes = lib.store().read(&sc_path).unwrap().unwrap();
        let old: OldSidecar = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(old.schema, 1);
        assert_eq!(old.role, "snapshot");
        assert_eq!(old.companion, "p1");

        // Point 4: snapshot keeps status "printing" and is excluded when filtering by result.
        assert_eq!(saved.status.as_deref(), Some("printing"));
        let by_complete = list_in(&lib, Some(dir.path()), &MediaFilter { status: Some("complete".into()), ..Default::default() }).unwrap();
        assert!(by_complete.iter().all(|i| i.role != "snapshot"));

        // Point 5: idle snapshot saves no file, model_id, or print_id.
        let idle = save_snapshot_in(
            &lib,
            Some(dir.path()),
            "p1",
            Some("job-old".into()),
            Some("old-file.gcode".into()),
            "idle",
            Some(99),
            Some(500),
            Some("2026-12-23T14:00:00Z"),
            &jpg,
        )
        .unwrap();
        assert_eq!(idle.file, None);
        assert_eq!(idle.model_id, None);
        assert_eq!(idle.print_id, None);
        assert_eq!(idle.progress, None);
        assert_eq!(idle.layer, None);

        // Point 6: printing snapshot links to the running print record.
        let running_rec = serde_json::json!({
            "id": "run-123",
            "companion": "p2",
            "status": "printing",
            "file": "vase.gcode",
            "start": "2026-12-23T15:00:00Z"
        });
        lib.save_record(RecordKind::Print, running_rec, None, None, "test").unwrap();
        let linked = save_snapshot_in(
            &lib,
            None,
            "p2",
            None,
            Some("vase.gcode".into()),
            "printing",
            Some(25),
            Some(31),
            Some("2026-12-23T15:10:00Z"),
            &jpg,
        )
        .unwrap();
        assert_eq!(linked.print_id.as_deref(), Some("run-123"));
        assert_eq!(linked.progress, Some(25));
        assert_eq!(linked.layer, Some(31));
    }
}
