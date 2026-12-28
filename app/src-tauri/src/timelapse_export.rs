//! Timelapse `.m4v` video export using system H.264 encoders only.
//!
//! - macOS: AVFoundation `AVAssetWriter` (`AVFileTypeAppleM4V`, H.264).
//! - Windows: Media Foundation `IMFSinkWriter` (MPEG-4 container, H.264, saved as `.m4v`).
//! - Linux: external `ffmpeg` on `PATH` invoked directly with an argument list (never a shell).
//!
//! No codecs or binaries are bundled, and no GPL/LGPL crates are linked.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

use image::RgbImage;
use serde::{Deserialize, Serialize};
use spoolbook_core::library::{now_rfc3339, to_pretty};

use crate::media::{TimelapseFrameMeta, TimelapseSidecar};
use crate::CmdResult;

/// Allowed export frame rates.
pub const ALLOWED_FPS: [u32; 3] = [15, 24, 30];
/// Default hold duration (seconds) for the last frame (0..=5).
pub const DEFAULT_HOLD_SECS: f64 = 1.5;
/// Default finish ease speed (seconds, 1..=8).
pub const DEFAULT_EASE_SECS: f64 = 3.0;
/// Allowed ease curve presets.
pub const ALLOWED_EASE_CURVES: [&str; 3] = ["gentle", "normal", "sharp"];
/// Mean BT.601 luma difference (0..255) below which consecutive finish-burst frames are considered static.
const DEAD_FRAME_DIFF_THRESH: f32 = 1.8;
/// Longest video that can be asked for (seconds).
pub const MAX_TARGET_SECS: f64 = 600.0;
/// Allowed video qualities, smallest file first.
pub const ALLOWED_QUALITIES: [&str; 3] = ["small", "standard", "high"];
/// Reference bitrate (~8 Mbit/s) at 1920x1080, for high quality.
const BITRATE_1080P: f64 = 8_000_000.0;
const PIXELS_1080P: f64 = (1920 * 1080) as f64;

fn default_fps() -> u32 {
    24
}

fn default_hold_secs() -> f64 {
    DEFAULT_HOLD_SECS
}

fn default_ease_secs() -> f64 {
    DEFAULT_EASE_SECS
}

fn default_ease_curve() -> String {
    "normal".into()
}

fn default_quality() -> String {
    "standard".into()
}

/// Videos made before there was a choice used what is now "high".
fn quality_before_choice() -> String {
    "high".into()
}

fn default_true() -> bool {
    true
}

/// User-selected options for exporting a timelapse to `.m4v`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ExportOptions {
    #[serde(default = "default_fps")]
    pub fps: u32,
    #[serde(default = "default_hold_secs")]
    pub hold_secs: f64,
    #[serde(default)]
    pub trim_start: usize,
    #[serde(default)]
    pub trim_end: Option<usize>,
    #[serde(default = "default_true")]
    pub align: bool,
    #[serde(default = "default_true")]
    pub deflicker: bool,
    /// Optional target duration in seconds (excluding end hold and eased finish). `None` = use all trimmed frames.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_secs: Option<f64>,
    /// Ease playback rate smoothly into real time over finish-burst frames.
    /// `None` defaults to `true` when finish frames are present.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ease_end: Option<bool>,
    /// Finish ease speed in seconds (`1.0..=8.0`, default `3.0`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ease_secs: Option<f64>,
    /// Finish ease curve preset (`"gentle"`, `"normal"`, or `"sharp"`; default `"normal"`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ease_curve: Option<String>,
    /// `"small"`, `"standard"` (easy on a phone's connection) or `"high"`.
    #[serde(default = "default_quality")]
    pub quality: String,
}

impl Default for ExportOptions {
    fn default() -> Self {
        Self {
            fps: default_fps(),
            hold_secs: default_hold_secs(),
            trim_start: 0,
            trim_end: None,
            align: true,
            deflicker: true,
            target_secs: None,
            ease_end: None,
            ease_secs: None,
            ease_curve: None,
            quality: default_quality(),
        }
    }
}

/// One output video frame mapped to source frame index(es) in the trimmed slice `0..selected_frames`.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct OutputFrameSpec {
    /// Primary source frame index in `0..selected_frames`.
    pub src_a: usize,
    /// Optional linear RGB blend `(src_b, alpha)` with `0.0 < alpha < 1.0`.
    pub blend: Option<(usize, f32)>,
}

/// Validated export plan derived from [`ExportOptions`] and the timelapse's frame count.
#[derive(Debug, Clone, PartialEq)]
pub struct ValidatedExport {
    pub fps: u32,
    pub hold_secs: f64,
    pub trim_start: usize,
    pub trim_end: usize,
    pub align: bool,
    pub deflicker: bool,
    pub target_secs: Option<f64>,
    pub ease_end: bool,
    pub ease_secs: f64,
    pub ease_curve: String,
    pub quality: String,
    pub selected_frames: usize,
    /// Per-frame finish-phase flags for the trimmed slice `0..selected_frames`.
    pub selected_is_finish: Vec<bool>,
    /// Primary source indices into the trimmed slice `0..selected_frames` (before end hold).
    pub frame_indices: Vec<usize>,
    /// Output frame specs (including optional linear RGB blends for eased finish frames).
    pub frame_specs: Vec<OutputFrameSpec>,
    pub hold_frames: usize,
    pub total_frames: usize,
}

/// Export metadata persisted in the timelapse sidecar (`...-timelapse.json`).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct TimelapseExportMeta {
    pub fps: u32,
    pub hold_secs: f64,
    pub trim_start: usize,
    pub trim_end: usize,
    pub align: bool,
    pub deflicker: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_secs: Option<f64>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub ease_end: bool,
    #[serde(default = "default_ease_secs")]
    pub ease_secs: f64,
    #[serde(default = "default_ease_curve")]
    pub ease_curve: String,
    #[serde(default = "quality_before_choice")]
    pub quality: String,
    #[serde(default, skip_serializing_if = "is_zero_usize")]
    pub dropped_dead_frames: usize,
    pub width: u32,
    pub height: u32,
    pub size_bytes: u64,
    pub exported_at: String,
}

fn is_zero_usize(v: &usize) -> bool {
    *v == 0
}

/// Status returned by `media_export_status` and `media_export_cancel`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ExportJobStatus {
    pub job: String,
    /// `"running"`, `"done"`, `"cancelled"`, or `"failed"`.
    pub state: String,
    pub frame: usize,
    pub total: usize,
    #[serde(default, skip_serializing_if = "is_zero_usize")]
    pub dropped_dead_frames: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub video_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub size_bytes: Option<u64>,
}

/// Picks frame indices (`0..n_frames`) to fit `target_s` seconds at `fps`.
///
/// Keeps the video's frame rate by evenly dropping frames when `target_count < n_frames` or
/// repeating them when `target_count > n_frames`. The first (`0`) and last (`n_frames - 1`)
/// frames are always kept when `target_count >= 2`.
pub fn pick_frames(n_frames: usize, fps: u32, target_s: f64) -> Vec<usize> {
    if n_frames == 0 || fps == 0 || !target_s.is_finite() || target_s <= 0.0 {
        return Vec::new();
    }
    let target_count = ((target_s * (fps as f64)).round() as isize).max(1) as usize;
    if n_frames == 1 {
        return vec![0; target_count];
    }
    if target_count == 1 {
        return vec![0];
    }
    let last = n_frames - 1;
    let denom = (target_count - 1) as f64;
    (0..target_count)
        .map(|i| {
            if i == 0 {
                0
            } else if i == target_count - 1 {
                last
            } else {
                (((i as f64) * (last as f64)) / denom)
                    .round()
                    .clamp(0.0, last as f64) as usize
            }
        })
        .collect()
}

fn ease_exponent(curve: &str) -> f64 {
    match curve {
        "gentle" => 1.8,
        "sharp" => 5.0,
        _ => 3.0,
    }
}

/// Computes mean absolute BT.601 luminance difference (0..255) on a 64x36 sample grid.
pub fn mean_frame_luma_diff(a: &RgbImage, b: &RgbImage) -> f32 {
    let (aw, ah) = (a.width(), a.height());
    let (bw, bh) = (b.width(), b.height());
    if aw == 0 || ah == 0 || bw == 0 || bh == 0 {
        return 0.0;
    }
    const GX: u32 = 64;
    const GY: u32 = 36;
    let mut sum = 0.0f64;
    let mut count = 0u32;
    for gy in 0..GY {
        let ay = ((gy as f64 + 0.5) * ah as f64 / GY as f64) as u32;
        let by = ((gy as f64 + 0.5) * bh as f64 / GY as f64) as u32;
        let ay = ay.min(ah - 1);
        let by = by.min(bh - 1);
        for gx in 0..GX {
            let ax = ((gx as f64 + 0.5) * aw as f64 / GX as f64) as u32;
            let bx = ((gx as f64 + 0.5) * bw as f64 / GX as f64) as u32;
            let ax = ax.min(aw - 1);
            let bx = bx.min(bw - 1);
            let pa = a.get_pixel(ax, ay).0;
            let pb = b.get_pixel(bx, by).0;
            let la = 0.299 * pa[0] as f64 + 0.587 * pa[1] as f64 + 0.114 * pa[2] as f64;
            let lb = 0.299 * pb[0] as f64 + 0.587 * pb[1] as f64 + 0.114 * pb[2] as f64;
            sum += (la - lb).abs();
            count += 1;
        }
    }
    if count == 0 { 0.0 } else { (sum / count as f64) as f32 }
}

/// Drops finish-burst frames that are near-identical to the previous kept finish frame,
/// returning `(kept_indices, dropped_count)`.
#[cfg_attr(not(test), allow(dead_code))]
pub fn drop_dead_finish_from_images(images: &[RgbImage], is_finish: &[bool]) -> (Vec<usize>, usize) {
    let n = images.len().min(is_finish.len());
    if n == 0 {
        return (Vec::new(), 0);
    }
    let mut finish_start = n;
    while finish_start > 0 && is_finish[finish_start - 1] {
        finish_start -= 1;
    }
    if finish_start >= n {
        return ((0..n).collect(), 0);
    }
    let mut kept: Vec<usize> = (0..finish_start).collect();
    kept.push(finish_start);
    let mut last_kept = finish_start;
    let mut dropped = 0usize;
    for i in (finish_start + 1)..n {
        if mean_frame_luma_diff(&images[last_kept], &images[i]) < DEAD_FRAME_DIFF_THRESH {
            dropped += 1;
        } else {
            kept.push(i);
            last_kept = i;
        }
    }
    (kept, dropped)
}

/// Loads trailing finish-burst frames from disk and drops consecutive near-identical static frames.
fn filter_dead_finish_frames(slice: &[PathBuf], is_finish: &[bool]) -> (Vec<usize>, usize) {
    let n = slice.len().min(is_finish.len());
    let mut finish_start = n;
    while finish_start > 0 && is_finish[finish_start - 1] {
        finish_start -= 1;
    }
    if finish_start + 1 >= n {
        return ((0..n).collect(), 0);
    }
    let mut kept: Vec<usize> = (0..finish_start).collect();
    let Ok(mut prev_img) = image::open(&slice[finish_start]).map(|im| im.to_rgb8()) else {
        return ((0..n).collect(), 0);
    };
    kept.push(finish_start);
    let mut dropped = 0usize;
    for i in (finish_start + 1)..n {
        let Ok(curr_img) = image::open(&slice[i]).map(|im| im.to_rgb8()) else {
            kept.push(i);
            continue;
        };
        if mean_frame_luma_diff(&prev_img, &curr_img) < DEAD_FRAME_DIFF_THRESH {
            dropped += 1;
        } else {
            kept.push(i);
            prev_img = curr_img;
        }
    }
    (kept, dropped)
}

/// Builds the output frame schedule for a trimmed slice, optionally easing finish-burst frames
/// smoothly from timelapse speed down to ~1:1 real time (1 s capture ~ 1 s video),
/// honoring `ease_secs`, `ease_curve`, and capping the finish burst to `ease_secs + hold_secs`.
pub fn plan_frames_with_ease(
    selected_is_finish: &[bool],
    fps: u32,
    target_secs: Option<f64>,
    ease_end: bool,
    ease_secs: f64,
    ease_curve: &str,
    hold_secs: f64,
) -> Vec<OutputFrameSpec> {
    let n = selected_is_finish.len();
    if n == 0 || fps == 0 {
        return Vec::new();
    }
    let mut finish_start = n;
    while finish_start > 0 && selected_is_finish[finish_start - 1] {
        finish_start -= 1;
    }
    let has_finish = finish_start < n;
    if !ease_end || !has_finish {
        let indices = match target_secs {
            Some(target_s) => pick_frames(n, fps, target_s),
            None => (0..n).collect(),
        };
        return indices
            .into_iter()
            .map(|src_a| OutputFrameSpec { src_a, blend: None })
            .collect();
    }

    let mut specs = Vec::new();
    if finish_start > 0 {
        let main_indices = match target_secs {
            Some(target_s) => pick_frames(finish_start, fps, target_s),
            None => (0..finish_start).collect(),
        };
        specs.extend(
            main_indices
                .into_iter()
                .map(|src_a| OutputFrameSpec { src_a, blend: None }),
        );
    }

    let finish_len = n - finish_start;
    let exp = ease_exponent(ease_curve);
    // Target ~ease_secs of ramp duration: average span across the ramp is roughly (1 + fps) / 2.
    let avg_span = (1.0 + fps as f64) * 0.5;
    let ramp_len = ((ease_secs.max(1.0) * fps as f64) / avg_span)
        .clamp(1.0, (finish_len.saturating_sub(1)).max(1) as f64);
    let max_finish_out = ((ease_secs.max(1.0) + hold_secs.max(0.0)) * fps as f64)
        .round()
        .max(1.0) as usize;
    let mut finish_specs = Vec::new();
    for k in 0..finish_len {
        let src_idx = finish_start + k;
        if k + 1 == finish_len {
            finish_specs.push(OutputFrameSpec {
                src_a: src_idx,
                blend: None,
            });
            break;
        }
        let u = ((k + 1) as f64 / ramp_len).min(1.0);
        let eased = 1.0 - (1.0 - u).powf(exp);
        let span = (1.0 + (fps.saturating_sub(1) as f64) * eased)
            .round()
            .max(1.0) as usize;
        for j in 0..span {
            let blend = if j == 0 {
                None
            } else {
                Some((src_idx + 1, (j as f32) / (span as f32)))
            };
            finish_specs.push(OutputFrameSpec {
                src_a: src_idx,
                blend,
            });
        }
    }
    if finish_specs.len() > max_finish_out {
        // Cap finish burst output to ease_secs + hold_secs while preserving the start and final frame.
        let keep = max_finish_out.max(1);
        if keep == 1 {
            let last = *finish_specs.last().unwrap();
            finish_specs = vec![last];
        } else {
            let last_idx = finish_specs.len() - 1;
            let denom = (keep - 1) as f64;
            finish_specs = (0..keep)
                .map(|i| {
                    let pick = if i == 0 {
                        0
                    } else if i + 1 == keep {
                        last_idx
                    } else {
                        (((i as f64) * (last_idx as f64)) / denom)
                            .round()
                            .clamp(0.0, last_idx as f64) as usize
                    };
                    finish_specs[pick]
                })
                .collect();
        }
    }
    specs.extend(finish_specs);
    specs
}

/// Validates export options without frame metadata (no finish-phase easing).
#[cfg_attr(not(test), allow(dead_code))]
pub fn validate_options(opts: &ExportOptions, frame_count: usize) -> Result<ValidatedExport, String> {
    validate_options_with_flags(opts, &vec![false; frame_count])
}

/// Validates export options using frame paths and sidecar metadata (for finish-phase easing).
pub fn validate_options_with_meta(
    opts: &ExportOptions,
    frame_paths: &[String],
    frame_meta: &[TimelapseFrameMeta],
) -> Result<ValidatedExport, String> {
    let finish_files: std::collections::HashSet<&str> = frame_meta
        .iter()
        .filter(|m| m.phase.as_deref() == Some("finish"))
        .map(|m| m.file.rsplit('/').next().unwrap_or(m.file.as_str()))
        .collect();
    let is_finish: Vec<bool> = frame_paths
        .iter()
        .map(|p| {
            let key = p.rsplit('/').next().unwrap_or(p.as_str());
            finish_files.contains(key)
        })
        .collect();
    validate_options_with_flags(opts, &is_finish)
}

/// Validates export options given per-frame finish-phase flags.
pub fn validate_options_with_flags(
    opts: &ExportOptions,
    is_finish: &[bool],
) -> Result<ValidatedExport, String> {
    let frame_count = is_finish.len();
    if frame_count == 0 {
        return Err("This timelapse has no frames to export.".into());
    }
    if !ALLOWED_FPS.contains(&opts.fps) {
        return Err(format!("Frame rate must be 15, 24, or 30 fps (got {}).", opts.fps));
    }
    if !opts.hold_secs.is_finite() || !(0.0..=5.0).contains(&opts.hold_secs) {
        return Err(format!("Hold duration must be between 0 and 5 seconds (got {}).", opts.hold_secs));
    }
    let ease_secs = opts.ease_secs.unwrap_or(DEFAULT_EASE_SECS);
    if !ease_secs.is_finite() || !(1.0..=8.0).contains(&ease_secs) {
        return Err(format!("Ease speed must be between 1 and 8 seconds (got {ease_secs})."));
    }
    let ease_curve = opts.ease_curve.as_deref().unwrap_or("normal").to_string();
    if !ALLOWED_EASE_CURVES.contains(&ease_curve.as_str()) {
        return Err(format!("Ease curve must be gentle, normal, or sharp (got {ease_curve})."));
    }
    if !ALLOWED_QUALITIES.contains(&opts.quality.as_str()) {
        return Err(format!("Quality must be small, standard, or high (got {}).", opts.quality));
    }
    if let Some(target_s) = opts.target_secs {
        if !target_s.is_finite() || !(1.0..=MAX_TARGET_SECS).contains(&target_s) {
            return Err(format!("Length must be between 1 and {MAX_TARGET_SECS} seconds."));
        }
    }
    let trim_end = opts.trim_end.unwrap_or(frame_count - 1);
    if opts.trim_start >= frame_count {
        return Err("Trim start is past the end of the timelapse.".into());
    }
    if trim_end >= frame_count {
        return Err("Trim end is past the end of the timelapse.".into());
    }
    if opts.trim_start > trim_end {
        return Err("Trim start must be before or equal to trim end.".into());
    }
    let selected_flags = is_finish[opts.trim_start..=trim_end].to_vec();
    let selected_frames = selected_flags.len();
    let has_trailing_finish = selected_flags.last().copied().unwrap_or(false);
    let ease_end = opts.ease_end.unwrap_or(has_trailing_finish) && has_trailing_finish;
    let frame_specs = plan_frames_with_ease(
        &selected_flags,
        opts.fps,
        opts.target_secs,
        ease_end,
        ease_secs,
        &ease_curve,
        opts.hold_secs,
    );
    let frame_indices: Vec<usize> = frame_specs.iter().map(|s| s.src_a).collect();
    let hold_frames = (opts.hold_secs * opts.fps as f64).round().max(0.0) as usize;
    let total_frames = frame_specs.len() + hold_frames;
    Ok(ValidatedExport {
        fps: opts.fps,
        hold_secs: opts.hold_secs,
        trim_start: opts.trim_start,
        trim_end,
        align: opts.align,
        deflicker: opts.deflicker,
        target_secs: opts.target_secs,
        ease_end,
        ease_secs,
        ease_curve,
        quality: opts.quality.clone(),
        selected_frames,
        selected_is_finish: selected_flags,
        frame_indices,
        frame_specs,
        hold_frames,
        total_frames,
    })
}

/// The widest picture and the share of the reference bitrate for a quality.
fn quality_limits(quality: &str) -> (u32, f64) {
    match quality {
        "small" => (854, 0.5),
        "standard" => (1280, 0.5),
        _ => (1920, 1.0),
    }
}

/// Computes the output video dimensions from source frame dimensions:
/// - at most `max_w` wide, preserving aspect ratio;
/// - both width and height rounded down to even numbers (`>= 2`).
pub fn output_dimensions(src_w: u32, src_h: u32, max_w: u32) -> (u32, u32) {
    let sw = src_w.max(2);
    let sh = src_h.max(2);
    let (w, h) = if sw > max_w {
        let scaled_h = ((sh as f64) * (max_w as f64 / sw as f64)).round() as u32;
        (max_w, scaled_h)
    } else {
        (sw, sh)
    };
    let even_w = (w & !1).max(2);
    let even_h = (h & !1).max(2);
    (even_w, even_h)
}

/// Computes target H.264 bitrate (`share` of ~8 Mbit/s at 1080p, scaled linearly by pixel count).
pub fn target_bitrate(w: u32, h: u32, share: f64) -> u32 {
    let pixels = (w as f64) * (h as f64);
    let scaled = (BITRATE_1080P * share * (pixels / PIXELS_1080P)).round() as u32;
    scaled.clamp(500_000, 12_000_000)
}

/// Builds the argument list for `ffmpeg` on Linux (passed directly to `Command::args`, never a shell).
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
///
/// Frames arrive as raw BGRA on standard input, so nothing is written to the temp folder:
/// that is often memory on a small server.
pub fn ffmpeg_args(encoder: &str, w: u32, h: u32, fps: u32, bitrate: u32, output_path: &str) -> Vec<String> {
    vec![
        "-hide_banner".into(),
        "-loglevel".into(),
        "error".into(),
        "-y".into(),
        "-f".into(),
        "rawvideo".into(),
        "-pix_fmt".into(),
        "bgra".into(),
        "-video_size".into(),
        format!("{w}x{h}"),
        "-framerate".into(),
        fps.to_string(),
        "-i".into(),
        "pipe:0".into(),
        "-c:v".into(),
        encoder.into(),
        "-b:v".into(),
        bitrate.to_string(),
        "-pix_fmt".into(),
        "yuv420p".into(),
        "-movflags".into(),
        "+faststart".into(),
        "-f".into(),
        "mp4".into(),
        output_path.into(),
    ]
}

/// Returns whether a system H.264 encoder is available on this platform, plus an optional explanation when not.
pub fn encoder_availability() -> (bool, Option<String>) {
    #[cfg(any(target_os = "macos", windows))]
    {
        (true, None)
    }
    #[cfg(target_os = "linux")]
    {
        match find_encoder() {
            Ok(_) => (true, None),
            Err(note) => (false, Some(note)),
        }
    }
    #[cfg(not(any(target_os = "macos", windows, target_os = "linux")))]
    {
        (false, Some("Video export is only available on desktop.".into()))
    }
}

#[cfg(target_os = "linux")]
pub(crate) fn find_ffmpeg() -> Option<PathBuf> {
    let path_var = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path_var) {
        let candidate = dir.join("ffmpeg");
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

/// H.264 encoders ffmpeg may have, best first. Fedora's ffmpeg has only OpenH264;
/// the last one is the hardware encoder on some ARM boards.
#[cfg(target_os = "linux")]
const FFMPEG_ENCODERS: [&str; 3] = ["libx264", "libopenh264", "h264_v4l2m2m"];

/// The first of [`FFMPEG_ENCODERS`] in what `ffmpeg -encoders` printed.
#[cfg(target_os = "linux")]
fn pick_encoder(listing: &str) -> Option<&'static str> {
    let has = |name: &str| listing.lines().any(|l| l.split_whitespace().nth(1) == Some(name));
    FFMPEG_ENCODERS.into_iter().find(|e| has(e))
}

/// ffmpeg and the encoder to use with it. Remembered once found; asked again
/// until then, so installing ffmpeg doesn't need a restart.
#[cfg(target_os = "linux")]
fn find_encoder() -> Result<(PathBuf, &'static str), String> {
    static FOUND: OnceLock<(PathBuf, &'static str)> = OnceLock::new();
    if let Some(f) = FOUND.get() {
        return Ok(f.clone());
    }
    let ffmpeg = find_ffmpeg().ok_or("Install ffmpeg on this computer to make timelapse videos.")?;
    let out = std::process::Command::new(&ffmpeg)
        .args(["-hide_banner", "-encoders"])
        .stdin(std::process::Stdio::null())
        .output()
        .map_err(|e| format!("Could not start ffmpeg: {e}"))?;
    let encoder = pick_encoder(&String::from_utf8_lossy(&out.stdout))
        .ok_or("The ffmpeg on this computer can't make H.264 videos. Install the full ffmpeg package.")?;
    Ok(FOUND.get_or_init(|| (ffmpeg, encoder)).clone())
}

/// Per-frame correction parameters (alignment shift & deflicker gain).
#[derive(Debug, Clone, Copy)]
struct FrameCorrection {
    dx: f32,
    dy: f32,
    gain: f32,
}

/// Computes the crop scale needed to hide border shifts when alignment is enabled.
/// `max_dx` and `max_dy` are normalized fractions of width/height (matching `TimelapsePlayer.tsx`).
fn compute_crop_scale(max_dx: f32, max_dy: f32) -> f32 {
    if max_dx <= 0.0 && max_dy <= 0.0 {
        return 1.0;
    }
    let sx = 1.0 / (1.0 - 2.0 * max_dx).max(0.5);
    let sy = 1.0 / (1.0 - 2.0 * max_dy).max(0.5);
    sx.max(sy)
}

/// Renders a decoded RGB frame into a tightly-packed BGRA8 buffer of `(out_w, out_h)`,
/// applying optional translation alignment + center crop and deflicker gain.
fn render_frame_bgra(
    src: &RgbImage,
    out_w: u32,
    out_h: u32,
    corr: FrameCorrection,
    crop_scale: f32,
) -> Vec<u8> {
    let sw = src.width();
    let sh = src.height();
    let mut out = vec![0u8; (out_w as usize) * (out_h as usize) * 4];
    let identity_geom = sw == out_w
        && sh == out_h
        && corr.dx.abs() < 1e-4
        && corr.dy.abs() < 1e-4
        && (crop_scale - 1.0).abs() < 1e-5;
    let gain = corr.gain;
    let apply_gain = (gain - 1.0).abs() > 1e-4;

    if identity_geom {
        let raw = src.as_raw();
        for i in 0..(out_w as usize * out_h as usize) {
            let s = i * 3;
            let d = i * 4;
            let (r, g, b) = if apply_gain {
                (
                    (raw[s] as f32 * gain).round().clamp(0.0, 255.0) as u8,
                    (raw[s + 1] as f32 * gain).round().clamp(0.0, 255.0) as u8,
                    (raw[s + 2] as f32 * gain).round().clamp(0.0, 255.0) as u8,
                )
            } else {
                (raw[s], raw[s + 1], raw[s + 2])
            };
            out[d] = b;
            out[d + 1] = g;
            out[d + 2] = r;
            out[d + 3] = 255;
        }
        return out;
    }

    let raw = src.as_raw();
    let sw_f = sw as f32;
    let sh_f = sh as f32;
    let ow_f = out_w as f32;
    let oh_f = out_h as f32;
    let max_x = (sw - 1) as i32;
    let max_y = (sh - 1) as i32;
    let sw_usize = sw as usize;

    for oy in 0..out_h {
        let ny = (oy as f32 + 0.5) / oh_f - 0.5;
        let sy = sh_f * 0.5 + (ny * sh_f) / crop_scale + corr.dy * sh_f - 0.5;
        let y0 = (sy.floor() as i32).clamp(0, max_y);
        let y1 = (y0 + 1).clamp(0, max_y);
        let fy = (sy - y0 as f32).clamp(0.0, 1.0);
        let wy0 = 1.0 - fy;
        let wy1 = fy;
        let row0 = (y0 as usize) * sw_usize * 3;
        let row1 = (y1 as usize) * sw_usize * 3;

        for ox in 0..out_w {
            let nx = (ox as f32 + 0.5) / ow_f - 0.5;
            let sx = sw_f * 0.5 + (nx * sw_f) / crop_scale + corr.dx * sw_f - 0.5;
            let x0 = (sx.floor() as i32).clamp(0, max_x);
            let x1 = (x0 + 1).clamp(0, max_x);
            let fx = (sx - x0 as f32).clamp(0.0, 1.0);
            let wx0 = 1.0 - fx;
            let wx1 = fx;

            let i00 = row0 + (x0 as usize) * 3;
            let i10 = row0 + (x1 as usize) * 3;
            let i01 = row1 + (x0 as usize) * 3;
            let i11 = row1 + (x1 as usize) * 3;

            let w00 = wx0 * wy0;
            let w10 = wx1 * wy0;
            let w01 = wx0 * wy1;
            let w11 = wx1 * wy1;

            let mut r = raw[i00] as f32 * w00
                + raw[i10] as f32 * w10
                + raw[i01] as f32 * w01
                + raw[i11] as f32 * w11;
            let mut g = raw[i00 + 1] as f32 * w00
                + raw[i10 + 1] as f32 * w10
                + raw[i01 + 1] as f32 * w01
                + raw[i11 + 1] as f32 * w11;
            let mut b = raw[i00 + 2] as f32 * w00
                + raw[i10 + 2] as f32 * w10
                + raw[i01 + 2] as f32 * w01
                + raw[i11 + 2] as f32 * w11;

            if apply_gain {
                r *= gain;
                g *= gain;
                b *= gain;
            }

            let d = ((oy as usize) * (out_w as usize) + (ox as usize)) * 4;
            out[d] = b.round().clamp(0.0, 255.0) as u8;
            out[d + 1] = g.round().clamp(0.0, 255.0) as u8;
            out[d + 2] = r.round().clamp(0.0, 255.0) as u8;
            out[d + 3] = 255;
        }
    }
    out
}

/// Linearly blends two same-sized BGRA8 buffers (`(1 - alpha) * a + alpha * b`).
fn blend_bgra(a: &[u8], b: &[u8], alpha: f32) -> Vec<u8> {
    let w1 = alpha.clamp(0.0, 1.0);
    let w0 = 1.0 - w1;
    let mut out = vec![0u8; a.len()];
    for i in (0..a.len()).step_by(4) {
        out[i] = (a[i] as f32 * w0 + b[i] as f32 * w1).round().clamp(0.0, 255.0) as u8;
        out[i + 1] = (a[i + 1] as f32 * w0 + b[i + 1] as f32 * w1).round().clamp(0.0, 255.0) as u8;
        out[i + 2] = (a[i + 2] as f32 * w0 + b[i + 2] as f32 * w1).round().clamp(0.0, 255.0) as u8;
        out[i + 3] = 255;
    }
    out
}

/// Small cache of rendered BGRA frames by source slice index so eased/repeated
/// finish frames decode and align each JPEG at most once.
struct RenderedFrameCache<'a> {
    slice: &'a [PathBuf],
    first_img: &'a RgbImage,
    corrs: &'a [FrameCorrection],
    crop_scale: f32,
    out_w: u32,
    out_h: u32,
    slots: Vec<(usize, Arc<Vec<u8>>)>,
}

impl<'a> RenderedFrameCache<'a> {
    fn new(
        slice: &'a [PathBuf],
        first_img: &'a RgbImage,
        corrs: &'a [FrameCorrection],
        crop_scale: f32,
        out_w: u32,
        out_h: u32,
    ) -> Self {
        Self {
            slice,
            first_img,
            corrs,
            crop_scale,
            out_w,
            out_h,
            slots: Vec::with_capacity(3),
        }
    }

    fn get(&mut self, src_idx: usize) -> Result<Arc<Vec<u8>>, ExportRunError> {
        if let Some((_, buf)) = self.slots.iter().find(|(i, _)| *i == src_idx) {
            return Ok(Arc::clone(buf));
        }
        let rendered = if src_idx == 0 {
            render_frame_bgra(self.first_img, self.out_w, self.out_h, self.corrs[0], self.crop_scale)
        } else {
            let img = image::open(&self.slice[src_idx])
                .map_err(|e| {
                    ExportRunError::Failed(format!("Could not read frame {}: {e}", src_idx + 1))
                })?
                .to_rgb8();
            render_frame_bgra(&img, self.out_w, self.out_h, self.corrs[src_idx], self.crop_scale)
        };
        let arc = Arc::new(rendered);
        if self.slots.len() >= 2 {
            self.slots.remove(0);
        }
        self.slots.push((src_idx, Arc::clone(&arc)));
        Ok(arc)
    }

    fn render_spec(&mut self, spec: OutputFrameSpec) -> Result<Arc<Vec<u8>>, ExportRunError> {
        let a = self.get(spec.src_a)?;
        match spec.blend {
            Some((src_b, alpha)) if alpha > 0.001 && alpha < 0.999 => {
                let b = self.get(src_b)?;
                Ok(Arc::new(blend_bgra(&a, &b, alpha)))
            }
            _ => Ok(a),
        }
    }
}

// ---------------------------------------------------------------------------
// Background job tracking
// ---------------------------------------------------------------------------

struct JobEntry {
    status: ExportJobStatus,
    cancel: Arc<AtomicBool>,
    sidecar_rel: String,
    video_rel: String,
}

static JOBS: OnceLock<Mutex<HashMap<String, JobEntry>>> = OnceLock::new();
/// One video at a time: several printers can finish together, and a small Hub has other work.
static ENCODING: Mutex<()> = Mutex::new(());
static NEXT_JOB_ID: AtomicU64 = AtomicU64::new(1);

fn jobs_map() -> &'static Mutex<HashMap<String, JobEntry>> {
    JOBS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn update_job(job_id: &str, f: impl FnOnce(&mut ExportJobStatus)) {
    let mut map = jobs_map().lock().unwrap();
    if let Some(entry) = map.get_mut(job_id) {
        f(&mut entry.status);
    }
}

pub fn export_status(job_id: &str) -> CmdResult<ExportJobStatus> {
    let map = jobs_map().lock().unwrap();
    map.get(job_id)
        .map(|e| e.status.clone())
        .ok_or_else(|| "Export job not found.".into())
}

/// Whether a video is being made right now.
#[cfg(desktop)]
pub(crate) fn any_running() -> bool {
    running_count() > 0
}

/// Videos being made or waiting their turn.
pub(crate) fn running_count() -> usize {
    jobs_map().lock().unwrap().values().filter(|e| e.status.state == "running").count()
}

/// The job making this timelapse's video right now, if there is one.
pub(crate) fn running_job(base_folder: &str) -> Option<String> {
    let sidecar = format!("{base_folder}.json");
    let map = jobs_map().lock().unwrap();
    map.values()
        .find(|e| e.status.state == "running" && e.sidecar_rel == sidecar)
        .map(|e| e.status.job.clone())
}

pub fn export_cancel(job_id: &str) -> CmdResult<ExportJobStatus> {
    let mut map = jobs_map().lock().unwrap();
    let entry = map
        .get_mut(job_id)
        .ok_or_else(|| "Export job not found.".to_string())?;
    entry.cancel.store(true, Ordering::SeqCst);
    if entry.status.state == "running" {
        entry.status.state = "cancelled".into();
    }
    Ok(entry.status.clone())
}

pub(crate) fn is_timelapse_exporting(base_folder: &str) -> bool {
    let sidecar = format!("{base_folder}.json");
    let video = format!("{base_folder}.m4v");
    let map = jobs_map().lock().unwrap();
    map.values().any(|e| {
        e.status.state == "running" && (e.sidecar_rel == sidecar || e.video_rel == video)
    })
}

#[cfg(test)]
pub(crate) fn set_test_running_export(job_id: &str, base_folder: &str) {
    let mut map = jobs_map().lock().unwrap();
    map.insert(
        job_id.to_string(),
        JobEntry {
            status: ExportJobStatus {
                job: job_id.to_string(),
                state: "running".into(),
                frame: 0,
                total: 10,
                dropped_dead_frames: 0,
                error: None,
                video_path: None,
                size_bytes: None,
            },
            cancel: Arc::new(AtomicBool::new(false)),
            sidecar_rel: format!("{base_folder}.json"),
            video_rel: format!("{base_folder}.m4v"),
        },
    );
}

#[cfg(test)]
pub(crate) fn clear_test_export(job_id: &str) {
    let mut map = jobs_map().lock().unwrap();
    map.remove(job_id);
}

/// Inputs prepared on the caller thread before spawning the background export worker.
pub struct ExportJobInput {
    pub lib_root: PathBuf,
    pub sidecar_rel: String,
    pub video_rel: String,
    pub frame_paths: Vec<PathBuf>,
    pub frame_meta: Vec<TimelapseFrameMeta>,
    pub plan: ValidatedExport,
}

/// Starts a background timelapse export job and returns its job ID.
pub fn start_export(input: ExportJobInput) -> CmdResult<String> {
    let (avail, note) = encoder_availability();
    if !avail {
        return Err(note.unwrap_or_else(|| "No video encoder available.".into()));
    }
    let id = format!("exp-{}", NEXT_JOB_ID.fetch_add(1, Ordering::Relaxed));
    let cancel = Arc::new(AtomicBool::new(false));
    let initial = ExportJobStatus {
        job: id.clone(),
        state: "running".into(),
        frame: 0,
        total: input.plan.total_frames,
        dropped_dead_frames: 0,
        error: None,
        video_path: None,
        size_bytes: None,
    };
    {
        let mut map = jobs_map().lock().unwrap();
        // Prune finished jobs if map grows large.
        if map.len() > 32 {
            map.retain(|_, v| v.status.state == "running");
        }
        map.insert(
            id.clone(),
            JobEntry {
                status: initial,
                cancel: Arc::clone(&cancel),
                sidecar_rel: input.sidecar_rel.clone(),
                video_rel: input.video_rel.clone(),
            },
        );
    }

    let job_id = id.clone();
    std::thread::Builder::new()
        .name(format!("tl-export-{id}"))
        .spawn(move || {
            match run_export(&job_id, &input, &cancel) {
                Ok((width, height, size_bytes, dropped_dead_frames)) => {
                    if let Err(e) = update_sidecar_export(&input, width, height, size_bytes, dropped_dead_frames) {
                        update_job(&job_id, |s| {
                            s.state = "failed".into();
                            s.error = Some(e);
                        });
                    } else {
                        update_job(&job_id, |s| {
                            s.state = "done".into();
                            s.frame = s.total;
                            s.dropped_dead_frames = dropped_dead_frames;
                            s.video_path = Some(input.video_rel.clone());
                            s.size_bytes = Some(size_bytes);
                        });
                    }
                }
                Err(ExportRunError::Cancelled) => {
                    update_job(&job_id, |s| {
                        s.state = "cancelled".into();
                    });
                }
                Err(ExportRunError::Failed(msg)) => {
                    update_job(&job_id, |s| {
                        s.state = "failed".into();
                        s.error = Some(msg);
                    });
                }
            }
        })
        .map_err(|e| format!("Could not start export thread: {e}"))?;

    Ok(id)
}

enum ExportRunError {
    Cancelled,
    Failed(String),
}

fn update_sidecar_export(
    input: &ExportJobInput,
    width: u32,
    height: u32,
    size_bytes: u64,
    dropped_dead_frames: usize,
) -> Result<(), String> {
    let sc_abs = input.lib_root.join(&input.sidecar_rel);
    let Ok(bytes) = std::fs::read(&sc_abs) else {
        return Ok(());
    };
    let Ok(mut sc) = serde_json::from_slice::<TimelapseSidecar>(&bytes) else {
        return Ok(());
    };
    sc.export = Some(TimelapseExportMeta {
        fps: input.plan.fps,
        hold_secs: input.plan.hold_secs,
        trim_start: input.plan.trim_start,
        trim_end: input.plan.trim_end,
        align: input.plan.align,
        deflicker: input.plan.deflicker,
        target_secs: input.plan.target_secs,
        ease_end: input.plan.ease_end,
        ease_secs: input.plan.ease_secs,
        ease_curve: input.plan.ease_curve.clone(),
        quality: input.plan.quality.clone(),
        dropped_dead_frames,
        width,
        height,
        size_bytes,
        exported_at: now_rfc3339(),
    });
    let json = to_pretty(&sc).map_err(|e| format!("Could not serialize sidecar: {e}"))?;
    let tmp = sc_abs.with_extension("json.tmp");
    std::fs::write(&tmp, &json).map_err(|e| format!("Could not write sidecar: {e}"))?;
    std::fs::rename(&tmp, &sc_abs).map_err(|e| format!("Could not replace sidecar: {e}"))?;
    Ok(())
}

fn build_corrections(
    frame_paths: &[PathBuf],
    meta: &[TimelapseFrameMeta],
    align: bool,
    deflicker: bool,
) -> (Vec<FrameCorrection>, f32, f32) {
    let by_file: HashMap<&str, &TimelapseFrameMeta> = meta
        .iter()
        .map(|m| (m.file.rsplit('/').next().unwrap_or(m.file.as_str()), m))
        .collect();
    let mut max_dx: f32 = 0.0;
    let mut max_dy: f32 = 0.0;
    let mut corrs = Vec::with_capacity(frame_paths.len());
    for p in frame_paths {
        let name = p
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or_default();
        let m = by_file.get(name).copied();
        let skipped = m.and_then(|x| x.align.as_deref()) == Some("skipped");
        let (dx, dy) = if align && !skipped {
            let dx = m.and_then(|x| x.dx).unwrap_or(0.0) as f32;
            let dy = m.and_then(|x| x.dy).unwrap_or(0.0) as f32;
            max_dx = max_dx.max(dx.abs());
            max_dy = max_dy.max(dy.abs());
            (dx, dy)
        } else {
            (0.0, 0.0)
        };
        let gain = if deflicker {
            m.and_then(|x| x.gain).unwrap_or(1.0) as f32
        } else {
            1.0
        };
        corrs.push(FrameCorrection { dx, dy, gain });
    }
    (corrs, max_dx, max_dy)
}

fn temp_video_path(dest: &Path, job_id: &str) -> PathBuf {
    let parent = dest.parent().unwrap_or_else(|| Path::new("."));
    let stem = dest
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("timelapse");
    // Leading dot keeps it invisible to media_list; `.m4v` suffix satisfies AVAssetWriter / Media Foundation.
    parent.join(format!(".{stem}.{job_id}.m4v"))
}

fn run_export(
    job_id: &str,
    input: &ExportJobInput,
    cancel: &AtomicBool,
) -> Result<(u32, u32, u64, usize), ExportRunError> {
    let raw_slice = &input.frame_paths[input.plan.trim_start..=input.plan.trim_end];
    if raw_slice.is_empty() {
        return Err(ExportRunError::Failed("No frames selected.".into()));
    }
    let _turn = ENCODING.lock().unwrap_or_else(|e| e.into_inner());
    if cancel.load(Ordering::SeqCst) {
        return Err(ExportRunError::Cancelled);
    }

    // Drop near-identical static frames from the finish burst so the end doesn't hang.
    let (kept_indices, dropped_dead) = if input.plan.selected_is_finish.iter().any(|&f| f) {
        filter_dead_finish_frames(raw_slice, &input.plan.selected_is_finish)
    } else {
        ((0..raw_slice.len()).collect(), 0)
    };
    let filtered_paths: Vec<PathBuf>;
    let filtered_specs: Vec<OutputFrameSpec>;
    let (slice, frame_specs): (&[PathBuf], &[OutputFrameSpec]) = if dropped_dead > 0 {
        filtered_paths = kept_indices.iter().map(|&i| raw_slice[i].clone()).collect();
        let filtered_flags: Vec<bool> = kept_indices
            .iter()
            .map(|&i| input.plan.selected_is_finish.get(i).copied().unwrap_or(false))
            .collect();
        filtered_specs = plan_frames_with_ease(
            &filtered_flags,
            input.plan.fps,
            input.plan.target_secs,
            input.plan.ease_end,
            input.plan.ease_secs,
            &input.plan.ease_curve,
            input.plan.hold_secs,
        );
        let new_total = filtered_specs.len() + input.plan.hold_frames;
        update_job(job_id, |s| {
            s.total = new_total;
            s.dropped_dead_frames = dropped_dead;
        });
        (&filtered_paths, &filtered_specs)
    } else {
        (raw_slice, &input.plan.frame_specs)
    };

    // Probe first frame for dimensions.
    let first_img = image::open(&slice[0])
        .map_err(|e| ExportRunError::Failed(format!("Could not read first frame: {e}")))?
        .to_rgb8();
    let (src_w, src_h) = (first_img.width(), first_img.height());
    let (max_w, share) = quality_limits(&input.plan.quality);
    let (out_w, out_h) = output_dimensions(src_w, src_h, max_w);
    let bitrate = target_bitrate(out_w, out_h, share);

    let (corrs, max_dx, max_dy) = build_corrections(
        slice,
        &input.frame_meta,
        input.plan.align,
        input.plan.deflicker,
    );
    let crop_scale = if input.plan.align {
        compute_crop_scale(max_dx, max_dy)
    } else {
        1.0
    };

    let dest = input.lib_root.join(&input.video_rel);
    if let Some(parent) = dest.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| ExportRunError::Failed(format!("Could not create media folder: {e}")))?;
    }
    let tmp = temp_video_path(&dest, job_id);
    let _ = std::fs::remove_file(&tmp);

    let encode_res = encode_platform(
        &tmp,
        slice,
        frame_specs,
        first_img,
        &corrs,
        crop_scale,
        out_w,
        out_h,
        input.plan.fps,
        bitrate,
        input.plan.hold_frames,
        cancel,
        |done_frames| {
            update_job(job_id, |s| s.frame = done_frames);
        },
    );

    if let Err(e) = encode_res {
        let _ = std::fs::remove_file(&tmp);
        return Err(e);
    }
    if cancel.load(Ordering::SeqCst) {
        let _ = std::fs::remove_file(&tmp);
        return Err(ExportRunError::Cancelled);
    }

    // Atomic replacement of destination file (temp + rename).
    #[cfg(windows)]
    if dest.exists() {
        let _ = std::fs::remove_file(&dest);
    }
    std::fs::rename(&tmp, &dest)
        .map_err(|e| {
            let _ = std::fs::remove_file(&tmp);
            ExportRunError::Failed(format!("Could not save exported video: {e}"))
        })?;

    let size_bytes = std::fs::metadata(&dest)
        .map(|m| m.len())
        .unwrap_or(0);

    Ok((out_w, out_h, size_bytes, dropped_dead))
}

// ---------------------------------------------------------------------------
// macOS encoder: AVFoundation AVAssetWriter (H.264, .m4v)
// ---------------------------------------------------------------------------

#[cfg(target_os = "macos")]
#[allow(clippy::too_many_arguments)]
fn encode_platform(
    output: &Path,
    slice: &[PathBuf],
    specs: &[OutputFrameSpec],
    first_img: RgbImage,
    corrs: &[FrameCorrection],
    crop_scale: f32,
    out_w: u32,
    out_h: u32,
    fps: u32,
    bitrate: u32,
    hold_frames: usize,
    cancel: &AtomicBool,
    on_progress: impl Fn(usize),
) -> Result<(), ExportRunError> {
    let writer = MacAssetWriter::new(output, out_w, out_h, fps, bitrate)
        .map_err(ExportRunError::Failed)?;
    let mut cache = RenderedFrameCache::new(slice, &first_img, corrs, crop_scale, out_w, out_h);

    let mut last_bgra: Option<Arc<Vec<u8>>> = None;
    let mut frame_index: usize = 0;

    for (idx, &spec) in specs.iter().enumerate() {
        if cancel.load(Ordering::SeqCst) {
            writer.cancel();
            return Err(ExportRunError::Cancelled);
        }
        let bgra = cache.render_spec(spec).inspect_err(|_| writer.cancel())?;
        writer
            .append_bgra(&bgra, frame_index, cancel)
            .inspect_err(|_| writer.cancel())?;
        frame_index += 1;
        on_progress(frame_index);
        if idx + 1 == specs.len() {
            last_bgra = Some(bgra);
        }
    }

    if let Some(bgra) = last_bgra {
        for _ in 0..hold_frames {
            if cancel.load(Ordering::SeqCst) {
                writer.cancel();
                return Err(ExportRunError::Cancelled);
            }
            writer
                .append_bgra(&bgra, frame_index, cancel)
                .inspect_err(|_| writer.cancel())?;
            frame_index += 1;
            on_progress(frame_index);
        }
    }

    writer.finish().map_err(ExportRunError::Failed)
}

#[cfg(target_os = "macos")]
struct MacAssetWriter {
    writer: objc2::rc::Retained<objc2_av_foundation::AVAssetWriter>,
    input: objc2::rc::Retained<objc2_av_foundation::AVAssetWriterInput>,
    adaptor: objc2::rc::Retained<objc2_av_foundation::AVAssetWriterInputPixelBufferAdaptor>,
    width: u32,
    height: u32,
    fps: u32,
}

#[cfg(target_os = "macos")]
impl MacAssetWriter {
    fn new(output: &Path, width: u32, height: u32, fps: u32, bitrate: u32) -> Result<Self, String> {
        use objc2::runtime::AnyObject;
        use objc2_av_foundation::{
            AVAssetWriter, AVAssetWriterInput, AVAssetWriterInputPixelBufferAdaptor,
            AVFileTypeAppleM4V, AVMediaTypeVideo, AVVideoAverageBitRateKey, AVVideoCodecKey,
            AVVideoCodecTypeH264, AVVideoCompressionPropertiesKey, AVVideoHeightKey,
            AVVideoWidthKey,
        };
        use objc2_core_media::CMTime;
        use objc2_foundation::{NSDictionary, NSNumber, NSString, NSURL};

        let path_str = output
            .to_str()
            .ok_or_else(|| "Output path is not valid UTF-8.".to_string())?;

        unsafe {
            let url = NSURL::fileURLWithPath(&NSString::from_str(path_str));
            let file_type = AVFileTypeAppleM4V
                .ok_or_else(|| "AVFileTypeAppleM4V unavailable.".to_string())?;
            let writer = AVAssetWriter::assetWriterWithURL_fileType_error(&url, file_type)
                .map_err(|e| format!("Could not create AVAssetWriter: {e}"))?;
            writer.setShouldOptimizeForNetworkUse(true);

            let bitrate_key = AVVideoAverageBitRateKey
                .ok_or_else(|| "AVVideoAverageBitRateKey unavailable.".to_string())?;
            let bitrate_num = NSNumber::new_u32(bitrate);
            let comp_props: objc2::rc::Retained<NSDictionary<NSString, AnyObject>> =
                NSDictionary::from_slices(&[bitrate_key], &[&*bitrate_num as &AnyObject]);

            let codec_key = AVVideoCodecKey
                .ok_or_else(|| "AVVideoCodecKey unavailable.".to_string())?;
            let codec_val = AVVideoCodecTypeH264
                .ok_or_else(|| "AVVideoCodecTypeH264 unavailable.".to_string())?;
            let width_key = AVVideoWidthKey
                .ok_or_else(|| "AVVideoWidthKey unavailable.".to_string())?;
            let height_key = AVVideoHeightKey
                .ok_or_else(|| "AVVideoHeightKey unavailable.".to_string())?;
            let comp_key = AVVideoCompressionPropertiesKey
                .ok_or_else(|| "AVVideoCompressionPropertiesKey unavailable.".to_string())?;

            let w_num = NSNumber::new_u32(width);
            let h_num = NSNumber::new_u32(height);
            let settings: objc2::rc::Retained<NSDictionary<NSString, AnyObject>> =
                NSDictionary::from_slices(
                    &[codec_key, width_key, height_key, comp_key],
                    &[
                        codec_val as &AnyObject,
                        &*w_num as &AnyObject,
                        &*h_num as &AnyObject,
                        &*comp_props as &AnyObject,
                    ],
                );

            let media_type = AVMediaTypeVideo
                .ok_or_else(|| "AVMediaTypeVideo unavailable.".to_string())?;
            let input = AVAssetWriterInput::assetWriterInputWithMediaType_outputSettings(
                media_type,
                Some(&settings),
            );
            input.setExpectsMediaDataInRealTime(false);

            let fmt_key = NSString::from_str("PixelFormatType");
            let w_pb_key = NSString::from_str("Width");
            let h_pb_key = NSString::from_str("Height");
            let fmt_num = NSNumber::new_u32(objc2_core_video::kCVPixelFormatType_32BGRA);
            let pb_attrs: objc2::rc::Retained<NSDictionary<NSString, AnyObject>> =
                NSDictionary::from_slices(
                    &[&*fmt_key, &*w_pb_key, &*h_pb_key],
                    &[
                        &*fmt_num as &AnyObject,
                        &*w_num as &AnyObject,
                        &*h_num as &AnyObject,
                    ],
                );
            let adaptor = AVAssetWriterInputPixelBufferAdaptor::assetWriterInputPixelBufferAdaptorWithAssetWriterInput_sourcePixelBufferAttributes(
                &input,
                Some(&pb_attrs),
            );

            if !writer.canAddInput(&input) {
                return Err("AVAssetWriter rejected H.264 video input.".into());
            }
            writer.addInput(&input);
            if !writer.startWriting() {
                let detail = writer
                    .error()
                    .map(|e| {
                        let reason = e
                            .localizedFailureReason()
                            .map(|r| format!(": {r}"))
                            .unwrap_or_default();
                        format!("{e}{reason} (code={})", e.code())
                    })
                    .unwrap_or_else(|| "unknown error".into());
                return Err(format!("AVAssetWriter could not start writing: {detail}"));
            }
            writer.startSessionAtSourceTime(CMTime::new(0, fps as i32));

            Ok(Self {
                writer,
                input,
                adaptor,
                width,
                height,
                fps,
            })
        }
    }

    fn append_bgra(
        &self,
        bgra: &[u8],
        frame_index: usize,
        cancel: &AtomicBool,
    ) -> Result<(), ExportRunError> {
        use std::ptr::NonNull;
        use objc2_core_foundation::CFRetained;
        use objc2_core_media::CMTime;
        use objc2_core_video::{
            kCVPixelFormatType_32BGRA, kCVReturnSuccess, CVPixelBuffer, CVPixelBufferCreate,
            CVPixelBufferGetBaseAddress, CVPixelBufferGetBytesPerRow, CVPixelBufferLockBaseAddress,
            CVPixelBufferLockFlags, CVPixelBufferUnlockBaseAddress,
        };

        unsafe {
            while !self.input.isReadyForMoreMediaData() {
                if cancel.load(Ordering::SeqCst) {
                    return Err(ExportRunError::Cancelled);
                }
                std::thread::sleep(std::time::Duration::from_millis(5));
            }

            let mut pb_ptr: *mut CVPixelBuffer = std::ptr::null_mut();
            let ret = CVPixelBufferCreate(
                None,
                self.width as usize,
                self.height as usize,
                kCVPixelFormatType_32BGRA,
                None,
                NonNull::from(&mut pb_ptr),
            );
            if ret != kCVReturnSuccess || pb_ptr.is_null() {
                return Err(ExportRunError::Failed(format!(
                    "CVPixelBufferCreate failed (code {ret})."
                )));
            }
            let pb = CFRetained::from_raw(NonNull::new(pb_ptr).unwrap());

            let lock_ret = CVPixelBufferLockBaseAddress(&pb, CVPixelBufferLockFlags::empty());
            if lock_ret != kCVReturnSuccess {
                return Err(ExportRunError::Failed(format!(
                    "CVPixelBufferLockBaseAddress failed (code {lock_ret})."
                )));
            }

            let dst_base = CVPixelBufferGetBaseAddress(&pb) as *mut u8;
            let dst_stride = CVPixelBufferGetBytesPerRow(&pb);
            let src_stride = (self.width as usize) * 4;
            if dst_base.is_null() || dst_stride < src_stride {
                CVPixelBufferUnlockBaseAddress(&pb, CVPixelBufferLockFlags::empty());
                return Err(ExportRunError::Failed("Invalid CVPixelBuffer base address.".into()));
            }
            for row in 0..(self.height as usize) {
                let src_off = row * src_stride;
                let dst_off = row * dst_stride;
                std::ptr::copy_nonoverlapping(
                    bgra.as_ptr().add(src_off),
                    dst_base.add(dst_off),
                    src_stride,
                );
            }
            CVPixelBufferUnlockBaseAddress(&pb, CVPixelBufferLockFlags::empty());

            let pts = CMTime::new(frame_index as i64, self.fps as i32);
            let ok = self
                .adaptor
                .appendPixelBuffer_withPresentationTime(&pb, pts);
            if !ok {
                let detail = self
                    .writer
                    .error()
                    .map(|e| e.to_string())
                    .unwrap_or_else(|| "unknown error".into());
                return Err(ExportRunError::Failed(format!(
                    "AVAssetWriter failed to append frame {frame_index}: {detail}"
                )));
            }
        }
        Ok(())
    }

    fn cancel(&self) {
        unsafe {
            self.writer.cancelWriting();
        }
    }

    fn finish(self) -> Result<(), String> {
        use objc2_av_foundation::AVAssetWriterStatus;
        let (tx, rx) = std::sync::mpsc::channel::<()>();
        let tx = Mutex::new(Some(tx));
        let block = block2::RcBlock::new(move || {
            if let Some(sender) = tx.lock().unwrap().take() {
                let _ = sender.send(());
            }
        });
        unsafe {
            self.input.markAsFinished();
            self.writer.finishWritingWithCompletionHandler(&block);
        }
        rx.recv_timeout(std::time::Duration::from_secs(60))
            .map_err(|_| "Timed out waiting for AVAssetWriter to finish.".to_string())?;
        let status = unsafe { self.writer.status() };
        if status == AVAssetWriterStatus::Completed {
            Ok(())
        } else {
            let detail = unsafe { self.writer.error() }
                .map(|e| e.to_string())
                .unwrap_or_else(|| format!("status {:?}", status.0));
            Err(format!("AVAssetWriter did not complete: {detail}"))
        }
    }
}

// ---------------------------------------------------------------------------
// Windows encoder: Media Foundation Sink Writer (H.264 MP4, saved as .m4v)
// ---------------------------------------------------------------------------

#[cfg(windows)]
#[allow(clippy::too_many_arguments)]
fn encode_platform(
    output: &Path,
    slice: &[PathBuf],
    specs: &[OutputFrameSpec],
    first_img: RgbImage,
    corrs: &[FrameCorrection],
    crop_scale: f32,
    out_w: u32,
    out_h: u32,
    fps: u32,
    bitrate: u32,
    hold_frames: usize,
    cancel: &AtomicBool,
    on_progress: impl Fn(usize),
) -> Result<(), ExportRunError> {
    use std::os::windows::ffi::OsStrExt;
    use windows::core::PCWSTR;
    use windows::Win32::Media::MediaFoundation::{
        IMFAttributes, IMFMediaBuffer, IMFMediaType, IMFSample, IMFSinkWriter,
        MFCreateAttributes, MFCreateMediaType, MFCreateMemoryBuffer, MFCreateSample,
        MFCreateSinkWriterFromURL, MFMediaType_Video, MFShutdown, MFStartup,
        MFTranscodeContainerType_MPEG4, MFVideoFormat_H264, MFVideoFormat_RGB32,
        MFVideoInterlace_Progressive, MFSTARTUP_NOSOCKET, MF_MT_AVG_BITRATE,
        MF_MT_DEFAULT_STRIDE, MF_MT_FRAME_RATE, MF_MT_FRAME_SIZE, MF_MT_INTERLACE_MODE,
        MF_MT_MAJOR_TYPE, MF_MT_PIXEL_ASPECT_RATIO, MF_MT_SUBTYPE,
        MF_READWRITE_ENABLE_HARDWARE_TRANSFORMS, MF_TRANSCODE_CONTAINERTYPE, MF_VERSION,
    };
    use windows::Win32::System::Com::{CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED};

    fn pack_u64(hi: u32, lo: u32) -> u64 {
        ((hi as u64) << 32) | (lo as u64)
    }

    struct ComMfGuard {
        com_ok: bool,
        mf_ok: bool,
    }
    impl Drop for ComMfGuard {
        fn drop(&mut self) {
            unsafe {
                if self.mf_ok {
                    let _ = MFShutdown();
                }
                if self.com_ok {
                    CoUninitialize();
                }
            }
        }
    }

    let mut guard = ComMfGuard {
        com_ok: false,
        mf_ok: false,
    };
    unsafe {
        if CoInitializeEx(None, COINIT_APARTMENTTHREADED).is_ok() {
            guard.com_ok = true;
        }
        MFStartup(MF_VERSION, MFSTARTUP_NOSOCKET)
            .map_err(|e| ExportRunError::Failed(format!("MFStartup failed: {e}")))?;
        guard.mf_ok = true;

        let mut attrs: Option<IMFAttributes> = None;
        MFCreateAttributes(&mut attrs, 2)
            .map_err(|e| ExportRunError::Failed(format!("MFCreateAttributes failed: {e}")))?;
        let attrs = attrs.ok_or_else(|| ExportRunError::Failed("No MF attributes".into()))?;
        attrs
            .SetGUID(&MF_TRANSCODE_CONTAINERTYPE, &MFTranscodeContainerType_MPEG4)
            .map_err(|e| ExportRunError::Failed(format!("SetGUID container failed: {e}")))?;
        attrs
            .SetUINT32(&MF_READWRITE_ENABLE_HARDWARE_TRANSFORMS, 1)
            .map_err(|e| ExportRunError::Failed(format!("SetUINT32 hw failed: {e}")))?;

        let wide: Vec<u16> = output
            .as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        let writer: IMFSinkWriter =
            MFCreateSinkWriterFromURL(PCWSTR(wide.as_ptr()), None, &attrs).map_err(|e| {
                ExportRunError::Failed(format!("MFCreateSinkWriterFromURL failed: {e}"))
            })?;

        let out_type: IMFMediaType = MFCreateMediaType()
            .map_err(|e| ExportRunError::Failed(format!("MFCreateMediaType failed: {e}")))?;
        out_type.SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Video).map_err(|e| ExportRunError::Failed(e.to_string()))?;
        out_type.SetGUID(&MF_MT_SUBTYPE, &MFVideoFormat_H264).map_err(|e| ExportRunError::Failed(e.to_string()))?;
        out_type.SetUINT32(&MF_MT_AVG_BITRATE, bitrate).map_err(|e| ExportRunError::Failed(e.to_string()))?;
        out_type.SetUINT32(&MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive.0 as u32).map_err(|e| ExportRunError::Failed(e.to_string()))?;
        out_type.SetUINT64(&MF_MT_FRAME_SIZE, pack_u64(out_w, out_h)).map_err(|e| ExportRunError::Failed(e.to_string()))?;
        out_type.SetUINT64(&MF_MT_FRAME_RATE, pack_u64(fps, 1)).map_err(|e| ExportRunError::Failed(e.to_string()))?;
        out_type.SetUINT64(&MF_MT_PIXEL_ASPECT_RATIO, pack_u64(1, 1)).map_err(|e| ExportRunError::Failed(e.to_string()))?;
        let stream_index = writer
            .AddStream(&out_type)
            .map_err(|e| ExportRunError::Failed(format!("AddStream failed: {e}")))?;

        let in_type: IMFMediaType = MFCreateMediaType()
            .map_err(|e| ExportRunError::Failed(format!("MFCreateMediaType failed: {e}")))?;
        in_type.SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Video).map_err(|e| ExportRunError::Failed(e.to_string()))?;
        in_type.SetGUID(&MF_MT_SUBTYPE, &MFVideoFormat_RGB32).map_err(|e| ExportRunError::Failed(e.to_string()))?;
        in_type.SetUINT32(&MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive.0 as u32).map_err(|e| ExportRunError::Failed(e.to_string()))?;
        in_type.SetUINT64(&MF_MT_FRAME_SIZE, pack_u64(out_w, out_h)).map_err(|e| ExportRunError::Failed(e.to_string()))?;
        in_type.SetUINT64(&MF_MT_FRAME_RATE, pack_u64(fps, 1)).map_err(|e| ExportRunError::Failed(e.to_string()))?;
        in_type.SetUINT64(&MF_MT_PIXEL_ASPECT_RATIO, pack_u64(1, 1)).map_err(|e| ExportRunError::Failed(e.to_string()))?;
        in_type.SetUINT32(&MF_MT_DEFAULT_STRIDE, out_w * 4).map_err(|e| ExportRunError::Failed(e.to_string()))?;
        writer
            .SetInputMediaType(stream_index, &in_type, None)
            .map_err(|e| ExportRunError::Failed(format!("SetInputMediaType failed: {e}")))?;

        writer
            .BeginWriting()
            .map_err(|e| ExportRunError::Failed(format!("BeginWriting failed: {e}")))?;

        let frame_dur: i64 = 10_000_000 / (fps as i64);
        let write_one = |bgra: &[u8], idx: usize| -> Result<(), ExportRunError> {
            let buf: IMFMediaBuffer = MFCreateMemoryBuffer(bgra.len() as u32)
                .map_err(|e| ExportRunError::Failed(format!("MFCreateMemoryBuffer failed: {e}")))?;
            let mut ptr: *mut u8 = std::ptr::null_mut();
            buf.Lock(&mut ptr, None, None)
                .map_err(|e| ExportRunError::Failed(format!("Buffer Lock failed: {e}")))?;
            std::ptr::copy_nonoverlapping(bgra.as_ptr(), ptr, bgra.len());
            buf.Unlock()
                .map_err(|e| ExportRunError::Failed(format!("Buffer Unlock failed: {e}")))?;
            buf.SetCurrentLength(bgra.len() as u32)
                .map_err(|e| ExportRunError::Failed(format!("SetCurrentLength failed: {e}")))?;

            let sample: IMFSample = MFCreateSample()
                .map_err(|e| ExportRunError::Failed(format!("MFCreateSample failed: {e}")))?;
            sample.AddBuffer(&buf).map_err(|e| ExportRunError::Failed(e.to_string()))?;
            sample.SetSampleTime((idx as i64) * frame_dur).map_err(|e| ExportRunError::Failed(e.to_string()))?;
            sample.SetSampleDuration(frame_dur).map_err(|e| ExportRunError::Failed(e.to_string()))?;
            writer
                .WriteSample(stream_index, &sample)
                .map_err(|e| ExportRunError::Failed(format!("WriteSample failed: {e}")))?;
            Ok(())
        };

        let mut cache = RenderedFrameCache::new(slice, &first_img, corrs, crop_scale, out_w, out_h);
        let mut last_bgra: Option<Arc<Vec<u8>>> = None;
        let mut frame_index: usize = 0;

        for (idx, &spec) in specs.iter().enumerate() {
            if cancel.load(Ordering::SeqCst) {
                return Err(ExportRunError::Cancelled);
            }
            let bgra = cache.render_spec(spec)?;
            write_one(&bgra, frame_index)?;
            frame_index += 1;
            on_progress(frame_index);
            if idx + 1 == specs.len() {
                last_bgra = Some(bgra);
            }
        }

        if let Some(bgra) = last_bgra {
            for _ in 0..hold_frames {
                if cancel.load(Ordering::SeqCst) {
                    return Err(ExportRunError::Cancelled);
                }
                write_one(&bgra, frame_index)?;
                frame_index += 1;
                on_progress(frame_index);
            }
        }

        writer
            .Finalize()
            .map_err(|e| ExportRunError::Failed(format!("Finalize failed: {e}")))?;
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Linux encoder: external ffmpeg on PATH (argument list only, never a shell)
// ---------------------------------------------------------------------------

#[cfg(target_os = "linux")]
#[allow(clippy::too_many_arguments)]
fn encode_platform(
    output: &Path,
    slice: &[PathBuf],
    specs: &[OutputFrameSpec],
    first_img: RgbImage,
    corrs: &[FrameCorrection],
    crop_scale: f32,
    out_w: u32,
    out_h: u32,
    fps: u32,
    bitrate: u32,
    hold_frames: usize,
    cancel: &AtomicBool,
    on_progress: impl Fn(usize),
) -> Result<(), ExportRunError> {
    use std::io::{Read, Write};
    use std::process::{Command, Stdio};

    let (ffmpeg, encoder) = find_encoder().map_err(ExportRunError::Failed)?;
    let mut child = Command::new(&ffmpeg)
        .args(ffmpeg_args(encoder, out_w, out_h, fps, bitrate, output.to_string_lossy().as_ref()))
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| ExportRunError::Failed(format!("Could not start ffmpeg: {e}")))?;
    let mut stdin = child.stdin.take().expect("stdin is piped");
    let mut stderr = child.stderr.take().expect("stderr is piped");
    // Read on its own thread, so a talkative ffmpeg can't fill the pipe and stop.
    let said = std::thread::spawn(move || {
        let mut text = String::new();
        let _ = stderr.read_to_string(&mut text);
        text
    });

    let mut feed = || -> Result<(), ExportRunError> {
        let mut cache = RenderedFrameCache::new(slice, &first_img, corrs, crop_scale, out_w, out_h);
        let mut done = 0;
        let last = specs.len().saturating_sub(1);
        for (idx, &spec) in specs.iter().enumerate() {
            let bgra = cache.render_spec(spec)?;
            let times = if idx == last { 1 + hold_frames } else { 1 };
            for _ in 0..times {
                if cancel.load(Ordering::SeqCst) {
                    return Err(ExportRunError::Cancelled);
                }
                // ffmpeg stopped early: its own words, read below, say why.
                if stdin.write_all(&bgra).is_err() {
                    return Ok(());
                }
                done += 1;
                on_progress(done);
            }
        }
        Ok(())
    };
    let fed = feed();
    if fed.is_err() {
        let _ = child.kill();
    }
    drop(stdin);
    let status = child.wait();
    let said = said.join().unwrap_or_default();
    fed?;
    match status {
        Ok(st) if st.success() => Ok(()),
        Ok(_) => Err(ExportRunError::Failed(format!(
            "ffmpeg failed: {}",
            said.lines().last().unwrap_or("it stopped with an error")
        ))),
        Err(e) => Err(ExportRunError::Failed(format!("ffmpeg wait error: {e}"))),
    }
}

#[cfg(not(any(target_os = "macos", windows, target_os = "linux")))]
#[allow(clippy::too_many_arguments)]
fn encode_platform(
    _output: &Path,
    _slice: &[PathBuf],
    _specs: &[OutputFrameSpec],
    _first_img: RgbImage,
    _corrs: &[FrameCorrection],
    _crop_scale: f32,
    _out_w: u32,
    _out_h: u32,
    _fps: u32,
    _bitrate: u32,
    _hold_frames: usize,
    _cancel: &AtomicBool,
    _on_progress: impl Fn(usize),
) -> Result<(), ExportRunError> {
    Err(ExportRunError::Failed(
        "Video export is only available on desktop.".into(),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn options_validation_and_trim_maths() {
        let def = ExportOptions::default();
        assert_eq!(def.fps, 24);
        assert!((def.hold_secs - 1.5).abs() < 1e-6);

        let plan = validate_options(&def, 100).unwrap();
        assert_eq!(plan.trim_start, 0);
        assert_eq!(plan.trim_end, 99);
        assert_eq!(plan.selected_frames, 100);
        assert_eq!(plan.hold_frames, 36);
        assert_eq!(plan.total_frames, 136);
        assert!((plan.ease_secs - 3.0).abs() < 1e-6);
        assert_eq!(plan.ease_curve, "normal");

        let trimmed = ExportOptions {
            fps: 30,
            hold_secs: 4.0,
            trim_start: 10,
            trim_end: Some(19),
            align: true,
            deflicker: false,
            target_secs: None,
            ease_end: None,
            ease_secs: Some(5.0),
            ease_curve: Some("gentle".into()),
            quality: "small".into(),
        };
        let plan2 = validate_options(&trimmed, 100).unwrap();
        assert_eq!(plan2.selected_frames, 10);
        assert_eq!(plan2.hold_frames, 120);
        assert_eq!(plan2.total_frames, 130);
        assert_eq!(plan2.ease_curve, "gentle");

        let zero_hold = ExportOptions {
            fps: 15,
            hold_secs: 0.0,
            trim_start: 5,
            trim_end: Some(5),
            align: false,
            deflicker: false,
            target_secs: None,
            ease_end: None,
            ease_secs: None,
            ease_curve: None,
            quality: "high".into(),
        };
        let plan3 = validate_options(&zero_hold, 10).unwrap();
        assert_eq!(plan3.selected_frames, 1);
        assert_eq!(plan3.hold_frames, 0);
        assert_eq!(plan3.total_frames, 1);

        // Invalid FPS
        assert!(validate_options(&ExportOptions { fps: 60, ..def.clone() }, 10).is_err());
        assert!(validate_options(&ExportOptions { fps: 0, ..def.clone() }, 10).is_err());
        // Invalid hold_secs, ease_secs, ease_curve
        assert!(validate_options(&ExportOptions { hold_secs: 6.0, ..def.clone() }, 10).is_err());
        assert!(validate_options(&ExportOptions { hold_secs: -0.5, ..def.clone() }, 10).is_err());
        assert!(validate_options(&ExportOptions { ease_secs: Some(0.5), ..def.clone() }, 10).is_err());
        assert!(validate_options(&ExportOptions { ease_secs: Some(9.0), ..def.clone() }, 10).is_err());
        assert!(validate_options(&ExportOptions { ease_curve: Some("weird".into()), ..def.clone() }, 10).is_err());
        // Empty timelapse
        assert!(validate_options(&def, 0).is_err());
        // Trim bounds
        assert!(validate_options(&ExportOptions { trim_start: 10, ..def.clone() }, 10).is_err());
        assert!(validate_options(&ExportOptions { trim_end: Some(10), ..def.clone() }, 10).is_err());
        assert!(validate_options(
            &ExportOptions {
                trim_start: 6,
                trim_end: Some(4),
                ..def
            },
            10
        )
        .is_err());
    }

    #[test]
    fn even_dimensions_and_bitrate_scaling() {
        assert_eq!(output_dimensions(1280, 720, 1920), (1280, 720));
        assert_eq!(output_dimensions(1279, 721, 1920), (1278, 720));
        assert_eq!(output_dimensions(1920, 1080, 1920), (1920, 1080));
        assert_eq!(output_dimensions(3840, 2160, 1920), (1920, 1080));
        assert_eq!(output_dimensions(2561, 1441, 1920), (1920, 1080));
        assert_eq!(output_dimensions(1, 1, 1920), (2, 2));

        let (w, h) = output_dimensions(1921, 1081, 1920);
        assert!(w <= 1920 && w % 2 == 0 && h % 2 == 0);

        assert_eq!(target_bitrate(1920, 1080, 1.0), 8_000_000);
        let b720 = target_bitrate(1280, 720, 1.0);
        // (1280*720)/(1920*1080) = 4/9 -> ~3.555 Mbit/s
        assert!((b720 as i64 - 3_555_556).abs() < 1000, "got {b720}");
    }

    #[test]
    fn ffmpeg_argument_list_is_direct_and_shell_free() {
        let args = ffmpeg_args("libx264", 1280, 720, 24, 3_555_556, "/tmp/out.m4v");
        assert!(args.iter().all(|a| !a.contains("sh -c") && !a.contains(';')));
        let expected_pairs = [
            ("-f", "rawvideo"),
            ("-video_size", "1280x720"),
            ("-framerate", "24"),
            ("-i", "pipe:0"),
            ("-c:v", "libx264"),
            ("-pix_fmt", "bgra"),
            ("-movflags", "+faststart"),
        ];
        for (flag, val) in expected_pairs {
            let pos = args
                .iter()
                .position(|a| a == flag)
                .unwrap_or_else(|| panic!("missing flag {flag}"));
            assert_eq!(args.get(pos + 1).map(String::as_str), Some(val));
        }
        assert_eq!(args.last().map(String::as_str), Some("/tmp/out.m4v"));
    }

    #[cfg(target_os = "macos")]
    #[test]
    #[ignore = "requires macOS VideoToolbox XPC encoder (blocked inside agent sandbox); run with --ignored on host"]
    fn macos_encodes_30_synthetic_frames_to_m4v_with_ftyp_box() {
        let dir = tempfile::tempdir().unwrap();
        let mut paths = Vec::new();
        for i in 0..30u32 {
            let img = RgbImage::from_fn(320, 240, |x, y| {
                let r = ((x + i * 8) % 256) as u8;
                let g = ((y + i * 4) % 256) as u8;
                let b = ((i * 8) % 256) as u8;
                image::Rgb([r, g, b])
            });
            let p = dir.path().join(format!("{:04}.jpg", i + 1));
            img.save(&p).unwrap();
            paths.push(p);
        }
        let out_m4v = dir.path().join("synthetic-timelapse.m4v");
        let first = image::open(&paths[0]).unwrap().to_rgb8();
        let corrs = vec![
            FrameCorrection {
                dx: 0.0,
                dy: 0.0,
                gain: 1.0,
            };
            paths.len()
        ];
        let specs: Vec<OutputFrameSpec> = (0..paths.len())
            .map(|src_a| OutputFrameSpec { src_a, blend: None })
            .collect();
        let cancel = AtomicBool::new(false);
        encode_platform(
            &out_m4v,
            &paths,
            &specs,
            first,
            &corrs,
            1.0,
            320,
            240,
            24,
            target_bitrate(320, 240, 1.0),
            0,
            &cancel,
            |_| {},
        )
        .map_err(|e| match e {
            ExportRunError::Cancelled => "cancelled".to_string(),
            ExportRunError::Failed(m) => m,
        })
        .unwrap();

        let bytes = std::fs::read(&out_m4v).unwrap();
        assert!(bytes.len() > 256, "m4v too small: {}", bytes.len());
        assert_eq!(&bytes[4..8], b"ftyp", "expected MP4/M4V ftyp box at bytes 4..8");
    }

    #[test]
    fn quality_makes_smaller_videos() {
        let size = |q: &str| {
            let (max_w, share) = quality_limits(q);
            let (w, h) = output_dimensions(1280, 900, max_w);
            (w, target_bitrate(w, h, share))
        };
        assert_eq!(size("high").0, 1280);
        assert_eq!(size("standard"), (1280, size("high").1 / 2));
        assert!(size("small").0 == 854 && size("small").1 < size("standard").1);
        assert!(validate_options(&ExportOptions { quality: "huge".into(), ..Default::default() }, 10).is_err());
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn picks_an_encoder_ffmpeg_has() {
        let line = |n: &str| format!(" V....D {n}   some words about h264\n");
        assert_eq!(pick_encoder(&(line("h264_v4l2m2m") + &line("libx264"))), Some("libx264"));
        assert_eq!(pick_encoder(&(line("h264_v4l2m2m") + &line("libopenh264"))), Some("libopenh264"));
        assert_eq!(pick_encoder(&line("mpeg4")), None);
    }

    #[test]
    fn pick_frames_shorter_longer_and_exact() {
        // Exact: 300 frames at 15 fps = 20 s -> 1:1 0..300
        let exact = pick_frames(300, 15, 20.0);
        assert_eq!(exact, (0..300).collect::<Vec<_>>());

        // Shorter target: 100 frames fit to 2 s at 15 fps -> 30 frames, evenly dropped, first & last kept
        let shorter = pick_frames(100, 15, 2.0);
        assert_eq!(shorter.len(), 30);
        assert_eq!(shorter.first().copied(), Some(0));
        assert_eq!(shorter.last().copied(), Some(99));
        assert!(shorter.windows(2).all(|w| w[0] <= w[1]));

        // Longer target: 10 frames fit to 2 s at 15 fps -> 30 frames, evenly repeated, first & last kept
        let longer = pick_frames(10, 15, 2.0);
        assert_eq!(longer.len(), 30);
        assert_eq!(longer.first().copied(), Some(0));
        assert_eq!(longer.last().copied(), Some(9));
        assert!(longer.windows(2).all(|w| w[0] <= w[1]));
        // Every source frame appears at least once when stretching
        for idx in 0..10 {
            assert!(longer.contains(&idx), "missing source frame {idx}");
        }

        // Validation rejects invalid target_secs and computes total_frames with target_secs
        let def = ExportOptions::default();
        assert!(validate_options(&ExportOptions { target_secs: Some(0.0), ..def.clone() }, 100).is_err());
        assert!(validate_options(&ExportOptions { target_secs: Some(-5.0), ..def.clone() }, 100).is_err());
        assert!(validate_options(&ExportOptions { target_secs: Some(f64::NAN), ..def.clone() }, 100).is_err());
        let plan = validate_options(&ExportOptions { fps: 24, hold_secs: 2.0, target_secs: Some(15.0), ..def }, 100).unwrap();
        assert_eq!(plan.frame_indices.len(), 360);
        assert_eq!(plan.hold_frames, 48);
        assert_eq!(plan.total_frames, 408);
    }

    #[test]
    fn ease_end_honors_curve_caps_finish_burst_and_fit_excludes_finish() {
        let mut flags = vec![false; 100];
        flags.extend(vec![true; 8]);
        let fps = 24u32;

        let opts = ExportOptions {
            fps,
            hold_secs: 2.0,
            target_secs: Some(5.0),
            ease_end: None,
            ease_secs: Some(4.0),
            ease_curve: Some("normal".into()),
            ..Default::default()
        };
        let plan = validate_options_with_flags(&opts, &flags).unwrap();
        assert!(plan.ease_end);

        let main_specs: Vec<_> = plan.frame_specs.iter().filter(|s| s.src_a < 100).collect();
        let finish_specs: Vec<_> = plan.frame_specs.iter().filter(|s| s.src_a >= 100).collect();
        assert_eq!(main_specs.len(), 120);
        assert_eq!(main_specs.first().unwrap().src_a, 0);
        assert_eq!(main_specs.last().unwrap().src_a, 99);
        // Finish burst is capped at (ease_secs + hold_secs) * fps.
        assert!(finish_specs.len() <= ((4.0 + 2.0) * fps as f64).round() as usize);
        assert_eq!(finish_specs.last().unwrap().src_a, 107);
        assert!(finish_specs.iter().any(|s| s.blend.is_some()));

        // Long finish burst (40 frames) is capped cleanly to ease_secs + hold_secs.
        let mut long_flags = vec![false; 50];
        long_flags.extend(vec![true; 40]);
        let capped = validate_options_with_flags(
            &ExportOptions { fps: 24, hold_secs: 1.5, ease_secs: Some(3.0), ..Default::default() },
            &long_flags,
        ).unwrap();
        let capped_finish = capped.frame_specs.iter().filter(|s| s.src_a >= 50).count();
        assert_eq!(capped_finish, ((3.0 + 1.5) * 24.0_f64).round() as usize);

        let flat_plan = validate_options_with_flags(
            &ExportOptions {
                ease_end: Some(false),
                ..opts
            },
            &flags,
        )
        .unwrap();
        assert!(!flat_plan.ease_end);
        assert_eq!(flat_plan.frame_specs.len(), 120);
        assert!(flat_plan.frame_specs.iter().all(|s| s.blend.is_none()));
    }

    #[test]
    fn drop_dead_finish_frames_trims_static_tail_and_keeps_motion() {
        let mk = |luma: u8| RgbImage::from_pixel(64, 36, image::Rgb([luma, luma, luma]));
        // 3 main frames (even if identical, main frames are never dropped) + 6 finish frames
        // where frames 3->4->5 move (+30 luma each) and frames 6, 7, 8 are static copies of 5.
        let images = vec![
            mk(40), mk(40), mk(40),
            mk(60), mk(90), mk(120), mk(120), mk(121), mk(120),
        ];
        let is_finish = vec![false, false, false, true, true, true, true, true, true];
        let (kept, dropped) = drop_dead_finish_from_images(&images, &is_finish);
        assert_eq!(dropped, 3);
        assert_eq!(kept, vec![0, 1, 2, 3, 4, 5]);
    }
}
