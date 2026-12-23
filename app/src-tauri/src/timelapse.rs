//! Pure-Rust steady-timelapse burst selection, translation alignment, and deflicker.
//!
//! No external binaries (ffmpeg/OpenCV) and no new crates: uses the `image` crate
//! already re-exported by `spoolbook_watch::image`.

use spoolbook_watch::image::{imageops::FilterType, DynamicImage};

/// Width used for per-layer burst matching (fast, 96 px grayscale).
pub const BURST_WIDTH: u32 = 96;
/// Width used for translation alignment and deflicker luminance analysis.
pub const ALIGN_WIDTH: u32 = 256;
/// Top and bottom band fraction ignored by burst matching, alignment, and deflicker
/// (skips camera overlay clocks and timestamps).
pub const MASK_BAND_FRAC: f64 = 0.08;
/// Shifts smaller than 0.3% of frame width/height are treated as noise (0).
pub const ALIGN_DEADZONE: f64 = 0.003;
/// Maximum allowed shift fraction (10%). Larger shifts are marked `align: "skipped"`.
pub const ALIGN_MAX_SHIFT: f64 = 0.10;
/// Search radius fraction (slightly above 10% so >10% shifts are detected and skipped).
const ALIGN_SEARCH_FRAC: f64 = 0.125;
/// Deflicker rolling median window size (frames).
pub const DEFLICKER_WINDOW: usize = 9;
/// Deflicker gain clamp bounds.
pub const DEFLICKER_MIN_GAIN: f64 = 0.8;
pub const DEFLICKER_MAX_GAIN: f64 = 1.25;
/// Moonraker toolhead Y mode tolerance in mm.
pub const MOONRAKER_Y_TOL_MM: f64 = 1.0;

/// Compact grayscale image buffer (`w * h` bytes, row-major).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GrayBuf {
    pub w: usize,
    pub h: usize,
    pub data: Vec<u8>,
}

impl GrayBuf {
    pub fn new(w: usize, h: usize, data: Vec<u8>) -> Self {
        debug_assert_eq!(w * h, data.len());
        Self { w, h, data }
    }
}

/// Downscales `img` to `target_w` wide (preserving aspect ratio) and converts to 8-bit grayscale.
pub fn downscale_gray(img: &DynamicImage, target_w: u32) -> GrayBuf {
    let tw = target_w.max(1);
    let th = if img.width() > 0 {
        ((img.height() as u64 * tw as u64) / img.width() as u64).max(1) as u32
    } else {
        1
    };
    let resized = img.resize_exact(tw, th, FilterType::Triangle).to_luma8();
    GrayBuf::new(tw as usize, th as usize, resized.into_raw())
}

/// Decodes raw image bytes and downscales to `target_w` wide grayscale.
pub fn decode_gray(bytes: &[u8], target_w: u32) -> Result<GrayBuf, String> {
    let img = spoolbook_watch::image::load_from_memory(bytes)
        .map_err(|e| format!("Couldn't decode frame: {e}"))?;
    Ok(downscale_gray(&img, target_w))
}

/// Returns `(y_start, y_end)` (exclusive) skipping the top and bottom 8% mask bands.
pub fn masked_y_range(h: usize) -> (usize, usize) {
    if h <= 2 {
        return (0, h);
    }
    let band = ((h as f64) * MASK_BAND_FRAC).round() as usize;
    let y0 = band.min(h.saturating_sub(1) / 2);
    let y1 = h.saturating_sub(y0).max(y0 + 1);
    (y0, y1)
}

/// Mean absolute difference between two same-size grayscale buffers over the unmasked band.
pub fn masked_mad(a: &GrayBuf, b: &GrayBuf) -> f64 {
    if a.w == 0 || a.h == 0 || a.w != b.w || a.h != b.h {
        return f64::INFINITY;
    }
    let (y0, y1) = masked_y_range(a.h);
    let mut sum: u64 = 0;
    let mut count: u64 = 0;
    for y in y0..y1 {
        let row = y * a.w;
        for x in 0..a.w {
            let da = a.data[row + x] as i32;
            let db = b.data[row + x] as i32;
            sum += (da - db).unsigned_abs() as u64;
            count += 1;
        }
    }
    if count == 0 {
        0.0
    } else {
        sum as f64 / count as f64
    }
}

/// Per-pixel median of up to 3 (or more) same-size grayscale frames.
pub fn pixel_median(frames: &[GrayBuf]) -> Option<GrayBuf> {
    let first = frames.first()?;
    if frames.len() == 1 {
        return Some(first.clone());
    }
    let w = first.w;
    let h = first.h;
    let same: Vec<&GrayBuf> = frames.iter().filter(|f| f.w == w && f.h == h).collect();
    if same.len() == 1 {
        return Some(same[0].clone());
    }
    let n = w * h;
    let mut out = vec![0u8; n];
    if same.len() == 2 {
        let (a, b) = (&same[0].data, &same[1].data);
        for i in 0..n {
            out[i] = ((a[i] as u16 + b[i] as u16) / 2) as u8;
        }
    } else if same.len() == 3 {
        let (a, b, c) = (&same[0].data, &same[1].data, &same[2].data);
        for i in 0..n {
            let (x, y, z) = (a[i], b[i], c[i]);
            out[i] = x.max(y.min(z)).min(y.max(z));
        }
    } else {
        let mut scratch = Vec::with_capacity(same.len());
        let mid = same.len() / 2;
        for (i, slot) in out.iter_mut().enumerate() {
            scratch.clear();
            for f in &same {
                scratch.push(f.data[i]);
            }
            scratch.sort_unstable();
            *slot = scratch[mid];
        }
    }
    Some(GrayBuf::new(w, h, out))
}

/// Finds a clear Y-position mode (within ±1 mm) among kept Moonraker frames.
/// Returns `Some(mode_y)` when at least 2 kept Y values exist and at least half fall
/// within ±1 mm of the mode cluster.
pub fn find_y_mode(kept_ys: &[f64]) -> Option<f64> {
    if kept_ys.len() < 2 {
        return None;
    }
    let mut best_count = 0usize;
    let mut best_center = 0.0f64;
    for &cand in kept_ys {
        if !cand.is_finite() {
            continue;
        }
        let mut count = 0usize;
        let mut sum = 0.0f64;
        for &y in kept_ys {
            if (y - cand).abs() <= MOONRAKER_Y_TOL_MM {
                count += 1;
                sum += y;
            }
        }
        if count > best_count {
            best_count = count;
            best_center = sum / count as f64;
        }
    }
    if best_count * 2 >= kept_ys.len() && best_count >= 2 {
        Some(best_center)
    } else {
        None
    }
}

/// One candidate frame captured during a per-layer burst.
#[derive(Debug, Clone)]
pub struct BurstCandidate {
    pub gray: GrayBuf,
    pub toolhead_y: Option<f64>,
}

/// Picks the best frame from a burst.
///
/// - If `reference` is `None` (first layer): keeps the middle frame with score `0.0`.
/// - Otherwise: if `kept_ys` has a clear mode (±1 mm) and at least one candidate has
///   `toolhead_y` within ±1 mm of it, prefers those candidates before comparing pixels.
/// - Among eligible candidates, returns `(index, masked_mad)` with the smallest difference.
pub fn pick_burst_frame(
    candidates: &[BurstCandidate],
    reference: Option<&GrayBuf>,
    kept_ys: &[f64],
) -> Option<(usize, f64)> {
    if candidates.is_empty() {
        return None;
    }
    let Some(ref_buf) = reference else {
        return Some((candidates.len() / 2, 0.0));
    };

    let y_mode = find_y_mode(kept_ys);
    let preferred: Vec<usize> = if let Some(mode) = y_mode {
        let hits: Vec<usize> = candidates
            .iter()
            .enumerate()
            .filter(|(_, c)| c.toolhead_y.is_some_and(|y| (y - mode).abs() <= MOONRAKER_Y_TOL_MM))
            .map(|(i, _)| i)
            .collect();
        if hits.is_empty() {
            (0..candidates.len()).collect()
        } else {
            hits
        }
    } else {
        (0..candidates.len()).collect()
    };

    let mut best_idx = preferred[0];
    let mut best_score = f64::INFINITY;
    for idx in preferred {
        let s = masked_mad(&candidates[idx].gray, ref_buf);
        if s < best_score {
            best_score = s;
            best_idx = idx;
        }
    }
    Some((best_idx, round4(best_score)))
}

/// Result of post-pass alignment & deflicker analysis for one frame.
#[derive(Debug, Clone, PartialEq)]
pub struct FrameAnalysis {
    /// Horizontal shift as fraction of frame width (`dx > 0` means frame shifted right
    /// relative to reference; player translates by `-dx`).
    pub dx: f64,
    /// Vertical shift as fraction of frame height (`dy > 0` means frame shifted down
    /// relative to reference; player translates by `-dy`).
    pub dy: f64,
    /// `"skipped"` when the detected shift exceeds 10% of width/height.
    pub align: Option<String>,
    /// Deflicker brightness gain (`target / mean`, clamped to `0.8..=1.25`).
    pub gain: f64,
}

fn round4(v: f64) -> f64 {
    if !v.is_finite() {
        return 0.0;
    }
    (v * 10_000.0).round() / 10_000.0
}

#[derive(Clone, Copy)]
struct CoreRect {
    x0: usize,
    x1: usize,
    y0: usize,
    y1: usize,
}

/// Evaluates MAD when comparing `ref_buf[x, y]` against `cur[x + dx, y + dy]` over a
/// fixed inner core that stays inside both images for every shift in `[-max_dx..=max_dx]`.
fn shifted_core_mad(
    ref_buf: &GrayBuf,
    cur: &GrayBuf,
    dx: isize,
    dy: isize,
    rect: CoreRect,
    step: usize,
) -> f64 {
    let mut sum: u64 = 0;
    let mut count: u64 = 0;
    let mut y = rect.y0;
    while y < rect.y1 {
        let cy = (y as isize + dy) as usize;
        let r_row = y * ref_buf.w;
        let c_row = cy * cur.w;
        let mut x = rect.x0;
        while x < rect.x1 {
            let cx = (x as isize + dx) as usize;
            let a = ref_buf.data[r_row + x] as i32;
            let b = cur.data[c_row + cx] as i32;
            sum += (a - b).unsigned_abs() as u64;
            count += 1;
            x += step;
        }
        y += step;
    }
    if count == 0 {
        f64::INFINITY
    } else {
        sum as f64 / count as f64
    }
}

/// Coarse-to-fine translation estimate between `ref_buf` and `cur` (both `ALIGN_WIDTH` wide),
/// ignoring the top and bottom 8% mask bands.
///
/// Returns `(dx_frac, dy_frac, skipped)`.
pub fn estimate_shift(ref_buf: &GrayBuf, cur: &GrayBuf) -> (f64, f64, bool) {
    if ref_buf.w < 16 || ref_buf.h < 16 || ref_buf.w != cur.w || ref_buf.h != cur.h {
        return (0.0, 0.0, false);
    }
    let w = ref_buf.w;
    let h = ref_buf.h;
    let max_dx = ((w as f64) * ALIGN_SEARCH_FRAC).ceil() as isize;
    let max_dy = ((h as f64) * ALIGN_SEARCH_FRAC).ceil() as isize;

    let (mask_y0, mask_y1) = masked_y_range(h);
    let rect = CoreRect {
        x0: max_dx as usize,
        x1: w.saturating_sub(max_dx as usize),
        y0: mask_y0.max(max_dy as usize),
        y1: mask_y1.min(h.saturating_sub(max_dy as usize)),
    };
    if rect.x1 <= rect.x0 + 4 || rect.y1 <= rect.y0 + 4 {
        return (0.0, 0.0, false);
    }

    // 1. Coarse search: step 4 px in shift, strided 2 px in image.
    let mut best_dx: isize = 0;
    let mut best_dy: isize = 0;
    let mut best_score = shifted_core_mad(ref_buf, cur, 0, 0, rect, 2);
    let mut dy = -max_dy;
    while dy <= max_dy {
        let mut dx = -max_dx;
        while dx <= max_dx {
            let s = shifted_core_mad(ref_buf, cur, dx, dy, rect, 2);
            if s < best_score {
                best_score = s;
                best_dx = dx;
                best_dy = dy;
            }
            dx += 4;
        }
        dy += 4;
    }

    // 2. Medium refinement: step 2 px around coarse best, stride 2.
    let (cx, cy) = (best_dx, best_dy);
    for ddy in [-4, -2, 0, 2, 4] {
        for ddx in [-4, -2, 0, 2, 4] {
            let dx = (cx + ddx).clamp(-max_dx, max_dx);
            let dy = (cy + ddy).clamp(-max_dy, max_dy);
            let s = shifted_core_mad(ref_buf, cur, dx, dy, rect, 2);
            if s < best_score {
                best_score = s;
                best_dx = dx;
                best_dy = dy;
            }
        }
    }

    // 3. Fine refinement: step 1 px around medium best, full pixel resolution.
    let (mx, my) = (best_dx, best_dy);
    best_score = shifted_core_mad(ref_buf, cur, mx, my, rect, 1);
    for ddy in -2..=2 {
        for ddx in -2..=2 {
            let dx = (mx + ddx).clamp(-max_dx, max_dx);
            let dy = (my + ddy).clamp(-max_dy, max_dy);
            let s = shifted_core_mad(ref_buf, cur, dx, dy, rect, 1);
            if s < best_score {
                best_score = s;
                best_dx = dx;
                best_dy = dy;
            }
        }
    }

    let mut fx = best_dx as f64 / w as f64;
    let mut fy = best_dy as f64 / h as f64;
    if fx.abs() > ALIGN_MAX_SHIFT || fy.abs() > ALIGN_MAX_SHIFT {
        return (0.0, 0.0, true);
    }
    if fx.abs() < ALIGN_DEADZONE {
        fx = 0.0;
    }
    if fy.abs() < ALIGN_DEADZONE {
        fy = 0.0;
    }
    (round4(fx), round4(fy), false)
}

/// Shifts a grayscale buffer by `(-dx_px, -dy_px)` (undoing a `+dx, +dy` shift) so it can
/// be added into the aligned rolling median reference without drift.
fn warp_back(buf: &GrayBuf, dx_frac: f64, dy_frac: f64) -> GrayBuf {
    let dx_px = (dx_frac * buf.w as f64).round() as isize;
    let dy_px = (dy_frac * buf.h as f64).round() as isize;
    if dx_px == 0 && dy_px == 0 {
        return buf.clone();
    }
    let mut out = vec![0u8; buf.w * buf.h];
    for y in 0..buf.h {
        let sy = (y as isize + dy_px).clamp(0, buf.h as isize - 1) as usize;
        let dst_row = y * buf.w;
        let src_row = sy * buf.w;
        for x in 0..buf.w {
            let sx = (x as isize + dx_px).clamp(0, buf.w as isize - 1) as usize;
            out[dst_row + x] = buf.data[src_row + sx];
        }
    }
    GrayBuf::new(buf.w, buf.h, out)
}

/// Mean luminance (0..=255) over the unmasked area of a grayscale frame.
pub fn unmasked_mean_luma(buf: &GrayBuf) -> f64 {
    if buf.w == 0 || buf.h == 0 {
        return 0.0;
    }
    let (y0, y1) = masked_y_range(buf.h);
    let mut sum: u64 = 0;
    let mut count: u64 = 0;
    for y in y0..y1 {
        let row = y * buf.w;
        for x in 0..buf.w {
            sum += buf.data[row + x] as u64;
            count += 1;
        }
    }
    if count == 0 {
        0.0
    } else {
        sum as f64 / count as f64
    }
}

/// Computes deflicker gain per frame using a 9-frame rolling median luminance target,
/// clamped to `[0.8, 1.25]`.
pub fn compute_deflicker_gains(means: &[f64]) -> Vec<f64> {
    let n = means.len();
    let half = DEFLICKER_WINDOW / 2;
    let mut gains = Vec::with_capacity(n);
    let mut window = Vec::with_capacity(DEFLICKER_WINDOW);
    for i in 0..n {
        let lo = i.saturating_sub(half);
        let hi = (i + half).min(n - 1);
        window.clear();
        for &m in &means[lo..=hi] {
            if m.is_finite() {
                window.push(m);
            }
        }
        if window.is_empty() {
            gains.push(1.0);
            continue;
        }
        window.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
        let target = if window.len() % 2 == 1 {
            window[window.len() / 2]
        } else {
            let mid = window.len() / 2;
            (window[mid - 1] + window[mid]) * 0.5
        };
        let mean = means[i];
        let gain = if mean > 1e-6 {
            (target / mean).clamp(DEFLICKER_MIN_GAIN, DEFLICKER_MAX_GAIN)
        } else {
            1.0
        };
        gains.push(round4(gain));
    }
    gains
}

/// Runs translation alignment and deflicker across a sequence of `ALIGN_WIDTH` grayscale frames.
pub fn analyse_gray_frames(frames: &[GrayBuf]) -> Vec<FrameAnalysis> {
    if frames.is_empty() {
        return Vec::new();
    }
    let means: Vec<f64> = frames.iter().map(unmasked_mean_luma).collect();
    let gains = compute_deflicker_gains(&means);

    let mut out = Vec::with_capacity(frames.len());
    let mut aligned_window: Vec<GrayBuf> = Vec::with_capacity(3);

    for (i, frame) in frames.iter().enumerate() {
        if i == 0 {
            aligned_window.push(frame.clone());
            out.push(FrameAnalysis {
                dx: 0.0,
                dy: 0.0,
                align: None,
                gain: gains[i],
            });
            continue;
        }
        let ref_buf = pixel_median(&aligned_window).unwrap_or_else(|| frames[0].clone());
        let (dx, dy, skipped) = estimate_shift(&ref_buf, frame);
        if !skipped {
            let warped = warp_back(frame, dx, dy);
            aligned_window.push(warped);
            if aligned_window.len() > 3 {
                aligned_window.remove(0);
            }
        }
        out.push(FrameAnalysis {
            dx,
            dy,
            align: if skipped { Some("skipped".into()) } else { None },
            gain: gains[i],
        });
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Generates a textured grayscale frame with deterministic high-contrast features,
    /// shifted by `(shift_x, shift_y)` pixels and optionally stamped with a bright top band.
    fn synthetic_frame(w: usize, h: usize, shift_x: isize, shift_y: isize, top_band_val: u8) -> GrayBuf {
        let mut data = vec![0u8; w * h];
        let (mask_y0, _) = masked_y_range(h);
        for y in 0..h {
            for x in 0..w {
                if y < mask_y0 {
                    data[y * w + x] = top_band_val;
                    continue;
                }
                let sx = x as isize - shift_x;
                let sy = y as isize - shift_y;
                // Distinct geometric shapes + smooth gradient so translation has a sharp minimum.
                let mut v: i32 = 40;
                if (sx - w as isize / 2).abs() < (w as isize / 5) && (sy - h as isize / 2).abs() < (h as isize / 5) {
                    v += 110;
                }
                if ((sx - w as isize / 3).pow(2) + (sy - h as isize / 3).pow(2)) < ((w as isize / 9).pow(2)) {
                    v += 80;
                }
                if ((sx / 12) + (sy / 12)) % 2 == 0 {
                    v += 25;
                }
                data[y * w + x] = v.clamp(0, 255) as u8;
            }
        }
        GrayBuf::new(w, h, data)
    }

    #[test]
    fn burst_pick_matches_reference_and_ignores_masked_top_band() {
        let ref_img = synthetic_frame(96, 54, 0, 0, 10);
        // Candidate 0: shifted away. Candidate 1: matches reference, but top clock band flipped to 250.
        // Candidate 2: shifted even further.
        let cands = vec![
            BurstCandidate { gray: synthetic_frame(96, 54, 8, 0, 10), toolhead_y: None },
            BurstCandidate { gray: synthetic_frame(96, 54, 0, 0, 250), toolhead_y: None },
            BurstCandidate { gray: synthetic_frame(96, 54, -10, 4, 10), toolhead_y: None },
        ];
        let (idx, score) = pick_burst_frame(&cands, Some(&ref_img), &[]).unwrap();
        assert_eq!(idx, 1);
        assert!(score < 0.01, "masked top band should be ignored, got score {score}");

        // First layer (no reference) picks the middle frame.
        let (first_idx, first_score) = pick_burst_frame(&cands, None, &[]).unwrap();
        assert_eq!(first_idx, 1);
        assert_eq!(first_score, 0.0);
    }

    #[test]
    fn median_reference_rejects_one_outlier_frame() {
        let a = GrayBuf::new(4, 4, vec![100; 16]);
        let b = GrayBuf::new(4, 4, vec![102; 16]);
        let outlier = GrayBuf::new(4, 4, vec![250; 16]);
        let med = pixel_median(&[a, outlier, b]).unwrap();
        assert_eq!(med.data, vec![102; 16]);
    }

    #[test]
    fn moonraker_y_mode_prefers_candidates_near_parked_y() {
        let ref_img = synthetic_frame(96, 54, 0, 0, 0);
        // Kept frames consistently parked around Y = 220.0 mm.
        let kept_ys = vec![220.0, 220.2, 219.8, 110.0];
        let mode = find_y_mode(&kept_ys).unwrap();
        assert!((mode - 220.0).abs() <= 0.3);

        // Candidate 0 is pixel-identical to reference but at Y=100 (away from mode).
        // Candidate 1 is at Y=220.3 (within ±1 mm of mode), slightly noisier.
        // Candidate 2 is at Y=219.9 (within ±1 mm of mode) and closer to reference than Candidate 1.
        let cands = vec![
            BurstCandidate { gray: synthetic_frame(96, 54, 0, 0, 0), toolhead_y: Some(100.0) },
            BurstCandidate { gray: synthetic_frame(96, 54, 4, 0, 0), toolhead_y: Some(220.3) },
            BurstCandidate { gray: synthetic_frame(96, 54, 1, 0, 0), toolhead_y: Some(219.9) },
        ];
        let (idx, _) = pick_burst_frame(&cands, Some(&ref_img), &kept_ys).unwrap();
        assert_eq!(idx, 2, "should filter to Y-mode candidates before pixel comparison");
    }

    #[test]
    fn synthetic_shift_recovered_within_one_pixel_and_cap_and_deadzone_work() {
        let w = 256;
        let h = 144;
        let base = synthetic_frame(w, h, 0, 0, 10);
        // Shift by (+10, -5) px (~3.9% x, ~3.5% y), with changing top band.
        let shifted = synthetic_frame(w, h, 10, -5, 240);
        let (dx, dy, skipped) = estimate_shift(&base, &shifted);
        assert!(!skipped);
        let rec_x = dx * w as f64;
        let rec_y = dy * h as f64;
        assert!((rec_x - 10.0).abs() <= 1.0, "expected ~10 px, got {rec_x}");
        assert!((rec_y - (-5.0)).abs() <= 1.0, "expected ~-5 px, got {rec_y}");

        // Shift beyond 10% (>25.6 px at 256 px wide) -> skipped with 0 shift.
        let huge = synthetic_frame(w, h, 30, 0, 10);
        let (sdx, sdy, sskipped) = estimate_shift(&base, &huge);
        assert!(sskipped, "30 px shift (>10% of 256) should be skipped");
        assert_eq!(sdx, 0.0);
        assert_eq!(sdy, 0.0);

        // Zero shift -> deadzone keeps exact 0.
        let (zdx, zdy, zskipped) = estimate_shift(&base, &base);
        assert!(!zskipped);
        assert_eq!(zdx, 0.0);
        assert_eq!(zdy, 0.0);
    }

    #[test]
    fn deflicker_clamps_gain_smooths_step_and_ignores_masked_bands() {
        // 1. Gain clamping: one very dark frame (50) and one very bright frame (220) among 100s.
        let means = vec![100.0, 100.0, 100.0, 50.0, 100.0, 220.0, 100.0, 100.0, 100.0];
        let gains = compute_deflicker_gains(&means);
        assert_eq!(gains[3], DEFLICKER_MAX_GAIN, "dark spike should clamp to 1.25");
        assert_eq!(gains[5], DEFLICKER_MIN_GAIN, "bright spike should clamp to 0.8");
        assert_eq!(gains[0], 1.0);

        // 2. Brightness step: 5 frames at 100 followed by 5 frames at 120.
        // At index 4 (still 100), 9-frame window has 5×100 and 4×120 -> median 100 (gain 1.0).
        // At index 5 (first 120), window [1..=9] has 4×100 and 5×120 -> median 120 (gain 1.0).
        // Single-frame flicker at index 2 (115 among 100s) gets smoothed back toward 100.
        let flicker = vec![100.0, 100.0, 115.0, 100.0, 100.0, 100.0, 100.0, 100.0, 100.0];
        let fg = compute_deflicker_gains(&flicker);
        assert!((fg[2] - (100.0 / 115.0)).abs() < 0.001);

        // 3. Masked bands ignored in unmasked_mean_luma.
        let mut a = GrayBuf::new(64, 50, vec![100; 64 * 50]);
        let (y0, y1) = masked_y_range(50);
        for y in 0..y0 {
            for x in 0..64 {
                a.data[y * 64 + x] = 255;
            }
        }
        for y in y1..50 {
            for x in 0..64 {
                a.data[y * 64 + x] = 0;
            }
        }
        assert!((unmasked_mean_luma(&a) - 100.0).abs() < 1e-6);
    }
}
