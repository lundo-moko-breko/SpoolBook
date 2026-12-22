//! Finished-print pictures and their sidecar metadata (M1).
//!
//! Library files:
//! - `media/<companion-id>/<yyyy>/<yyyymmdd-hhmmss>-finished.jpg`
//! - `media/<companion-id>/<yyyy>/<yyyymmdd-hhmmss>-finished.json`
//!
//! Print records (`prints/<yyyy>/<id>.json`) are never modified; each picture
//! carries its own sidecar with `print_id`, filled at capture time if the print
//! record already exists or backfilled when history sync saves the print later.

use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use spoolbook_core::library::{now_rfc3339, to_pretty, Library, RecordKind};
use spoolbook_core::store::Expect;
use tauri::State;

use crate::{err, AppState, CmdResult};

const MAX_LONG_EDGE: u32 = 1920;
const JPEG_QUALITY: u8 = 85;
/// Maximum difference between a print's `end` and a picture's `taken_at` when
/// job IDs are not both available (10 minutes).
const MATCH_WINDOW_SECS: i64 = 600;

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
}

/// Summary returned to the UI by `media_for_print`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct MediaItem {
    pub path: Option<String>,
    pub kind: String,
    pub role: String,
    pub taken_at: String,
    pub status: Option<String>,
    pub plate: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason_detail: Option<String>,
}

/// Validates that `path` is a plain relative path under `media/` ending in `.jpg`.
/// Refuses absolute paths, `..`, `.`, backslashes, NUL bytes, or empty segments.
pub(crate) fn validate_media_path(path: &str) -> CmdResult<()> {
    if path.is_empty()
        || path.starts_with('/')
        || path.contains('\\')
        || path.contains('\0')
        || path.contains(':')
        || !path.starts_with("media/")
        || !path.ends_with(".jpg")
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
    Ok(())
}

fn safe_segment(s: &str) -> String {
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

/// Builds `(image_path, sidecar_path)` from `companion` and an RFC 3339 `taken_at` timestamp:
/// `media/<companion>/<yyyy>/<yyyymmdd-hhmmss>-finished.{jpg,json}`.
pub(crate) fn finished_paths(companion: &str, taken_at: &str) -> (String, String) {
    let comp = safe_segment(companion);
    let (year, stamp) = if taken_at.len() >= 19 && taken_at.as_bytes().get(10) == Some(&b'T') {
        let y = &taken_at[0..4];
        let m = &taken_at[5..7];
        let d = &taken_at[8..10];
        let hh = &taken_at[11..13];
        let mm = &taken_at[14..16];
        let ss = &taken_at[17..19];
        (y.to_string(), format!("{y}{m}{d}-{hh}{mm}{ss}"))
    } else {
        ("unknown".into(), "00000000-000000".into())
    };
    let base = format!("media/{comp}/{year}/{stamp}-finished");
    (format!("{base}.jpg"), format!("{base}.json"))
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

/// Returns true if `sidecar` belongs to the print record `print_val`:
/// - `companion` must match;
/// - if both `sidecar.job` and `print.job` are known and non-empty, they must be equal;
/// - otherwise, `print.end` must be within 10 minutes (600 s) of `sidecar.taken_at`.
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
    let Some(p_end) = print_val.get("end").and_then(Value::as_str) else {
        return false;
    };
    let (Some(taken_s), Some(end_s)) = (parse_rfc3339_secs(&sidecar.taken_at), parse_rfc3339_secs(p_end)) else {
        return false;
    };
    (taken_s - end_s).abs() <= MATCH_WINDOW_SECS
}

fn find_matching_print_id(lib: &Library, sidecar: &MediaSidecar) -> Option<String> {
    let (recs, _) = lib.list_records(RecordKind::Print).ok()?;
    recs.into_iter()
        .find(|r| matches_print(sidecar, &r.record))
        .and_then(|r| r.record.get("id").and_then(Value::as_str).map(String::from))
}

fn normalize_status(status: &str) -> String {
    match status {
        "cancelled" | "canceled" => "cancelled".into(),
        "failed" | "error" => "failed".into(),
        _ => "complete".into(),
    }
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
        print_id: None,
        picture: Some(img_path.clone()),
        reason: None,
        reason_detail: None,
    };
    let lib = state.library.read().unwrap();
    let lib = lib.as_ref().ok_or("Pick a library folder first.")?;
    sidecar.print_id = find_matching_print_id(lib, &sidecar);
    lib.store().write(&img_path, &jpeg, Expect::Any).map_err(err)?;
    let json_bytes = to_pretty(&sidecar).map_err(err)?;
    lib.store().write(&sidecar_path, &json_bytes, Expect::Any).map_err(err)?;
    Ok(sidecar_path)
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
        picture: None,
        reason: Some(reason.to_string()),
        reason_detail: reason_detail.filter(|s| !s.is_empty()),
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
pub(crate) fn on_print_saved(lib: &Library, print_val: &Value) -> bool {
    let Some(print_id) = print_val.get("id").and_then(Value::as_str).filter(|s| !s.is_empty()) else {
        return false;
    };
    let Some(companion) = print_val.get("companion").and_then(Value::as_str).filter(|s| !s.is_empty()) else {
        return false;
    };
    let mut found = false;
    let dir = format!("media/{}", safe_segment(companion));
    if let Ok(entries) = lib.store().list(&dir) {
        for entry in entries {
            if !entry.path.ends_with(".json") {
                continue;
            }
            let Some(bytes) = lib.store().read(&entry.path).ok().flatten() else { continue };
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
    let entries = lib.store().list("media").map_err(err)?;
    let mut print_val_cache: Option<Option<Value>> = None;
    let mut items = Vec::new();
    for entry in entries {
        if !entry.path.ends_with(".json") {
            continue;
        }
        let Some(bytes) = lib.store().read(&entry.path).ok().flatten() else { continue };
        let Ok(sidecar) = serde_json::from_slice::<MediaSidecar>(&bytes) else { continue };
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
            pval.as_ref().is_some_and(|pv| matches_print(&sidecar, pv))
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
                reason: sidecar.reason,
                reason_detail: sidecar.reason_detail,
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
            reason: None,
            reason_detail: None,
        });
    }
    items.sort_by(|a, b| a.taken_at.cmp(&b.taken_at));
    Ok(items)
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

pub(crate) fn media_picture_now(state: &AppState, path: &str) -> CmdResult<String> {
    validate_media_path(path)?;
    let lib = state.library.read().unwrap();
    let lib = lib.as_ref().ok_or("No library is open.")?;
    picture_in(lib, path)
}

#[tauri::command]
pub fn media_for_print(state: State<'_, AppState>, print_id: String) -> CmdResult<Vec<MediaItem>> {
    media_for_print_now(&state, &print_id)
}

#[tauri::command]
pub fn media_picture(state: State<'_, AppState>, path: String) -> CmdResult<String> {
    media_picture_now(&state, &path)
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
        "media_picture" => {
            #[derive(Deserialize)]
            struct Args {
                path: String,
            }
            let a: Args = serde_json::from_value(args).map_err(parse)?;
            serde_json::to_value(media_picture_now(state, &a.path)?).map_err(err)
        }
        _ => Err(format!("Unknown command: {cmd}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use spoolbook_core::store::FolderStore;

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

    #[test]
    fn sidecar_round_trip() {
        let sc = MediaSidecar {
            schema: 1,
            kind: "picture".into(),
            role: "finished".into(),
            companion: "big-max".into(),
            job: Some("42".into()),
            file: Some("benchy.gcode".into()),
            status: "complete".into(),
            taken_at: "2026-12-21T18:30:00Z".into(),
            plate: Some("objects".into()),
            print_id: None,
            picture: Some("media/big-max/2026/20261221-183000-finished.jpg".into()),
            reason: None,
            reason_detail: None,
        };
        let bytes = to_pretty(&sc).unwrap();
        let raw: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(raw["schema"], 1);
        assert_eq!(raw["kind"], "picture");
        assert_eq!(raw["role"], "finished");
        assert_eq!(raw["companion"], "big-max");
        assert_eq!(raw["job"], "42");
        assert_eq!(raw["file"], "benchy.gcode");
        assert_eq!(raw["status"], "complete");
        assert_eq!(raw["taken_at"], "2026-12-21T18:30:00Z");
        assert_eq!(raw["plate"], "objects");
        assert!(raw["print_id"].is_null());
        assert_eq!(raw["picture"], "media/big-max/2026/20261221-183000-finished.jpg");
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
            picture: None,
            reason: None,
            reason_detail: None,
        };

        // 1. Exact companion + job match (even if end time is far or missing).
        let p_job = json!({
            "id": "kobra-job-99",
            "companion": "kobra",
            "job": "job-99",
            "end": "2026-12-21T15:00:00Z"
        });
        assert!(matches_print(&base, &p_job));

        // Both job IDs known but different: must NOT match even within 10 min.
        let p_wrong_job = json!({
            "id": "kobra-job-100",
            "companion": "kobra",
            "job": "job-100",
            "end": "2026-12-21T12:00:10Z"
        });
        assert!(!matches_print(&base, &p_wrong_job));

        // 2. Time match when job is missing on either side (within 10 min = 600 s).
        let no_job_sidecar = MediaSidecar { job: None, ..base.clone() };
        let p_time_ok = json!({
            "id": "kobra-time-1",
            "companion": "kobra",
            "end": "2026-12-21T11:50:00Z"
        });
        assert!(matches_print(&no_job_sidecar, &p_time_ok));

        // 3. No match: outside 10-minute window.
        let p_time_far = json!({
            "id": "kobra-time-2",
            "companion": "kobra",
            "end": "2026-12-21T11:49:59Z"
        });
        assert!(!matches_print(&no_job_sidecar, &p_time_far));

        // 4. No match: different companion.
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

        for bad in [
            "",
            "/media/kobra/2026/a.jpg",
            "media/../secrets.jpg",
            "media/kobra/../../etc/passwd.jpg",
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
            picture: None,
            reason: None,
            reason_detail: None,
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
            "big-max",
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
            "id": "big-max-77",
            "companion": "big-max",
            "job": "77",
            "status": "failed",
            "end": "2026-12-22T09:15:00Z",
            "file": "vase.gcode"
        });
        assert!(on_print_saved(&lib, &print_val));

        let items = for_print_in(&lib, "big-max-77").unwrap();
        assert_eq!(items.len(), 1);
        assert!(items[0].path.is_none());
        assert_eq!(items[0].reason.as_deref(), Some("camera_failed"));
        assert_eq!(items[0].reason_detail.as_deref(), Some("The camera didn't answer."));
        assert_eq!(items[0].status.as_deref(), Some("failed"));
    }
}
