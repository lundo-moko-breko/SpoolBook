//! Is the plate clear? Compares a camera picture with an empty-plate picture
//! of the same plate taken earlier. No model: both pictures are shrunk, turned
//! grey, blurred and evened out for brightness, and patches that differ a lot
//! are found and measured. Small changes (noise, a reflection) are ignored.
//!
//! What it can't do: thin flat leftovers (a skirt, a purge line) barely change
//! the picture, and a plate that moved (a bed-slinger parked elsewhere) or a
//! very different light shows up as "not sure" rather than a clear answer.
//! It only ever warns; the person decides.

use image::{imageops, GrayImage};
use serde::Serialize;

/// Pictures are compared at this width (height follows the picture).
const WIDTH: u32 = 160;
/// A pixel differs when it is this many standard deviations away.
const PIXEL_DIFF: f32 = 1.0;
/// A patch counts from this share of the picture (about 0.3%).
const MIN_PATCH: f32 = 0.003;
/// More than this share changed: the camera or plate moved, or the light changed a lot.
const TOO_MUCH: f32 = 0.45;
/// Brightness moved this much (0–255 scale) since the empty picture.
const LIGHT_CHANGE: f32 = 25.0;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum PlateVerdict {
    /// Looks like the empty picture.
    Clear,
    /// Something is there.
    Objects,
    /// Too much changed to tell.
    Unsure,
}

/// A patch that differs, as fractions of the picture.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Patch {
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
    /// Its share of the whole picture.
    pub area: f32,
}

#[derive(Debug, Clone, Serialize)]
pub struct PlateCheck {
    pub verdict: PlateVerdict,
    /// The share of the picture that differs (0–1).
    pub changed: f32,
    pub patches: Vec<Patch>,
    /// The light is clearly different from the empty picture's: worth taking a new one.
    pub light_changed: bool,
}

fn prepare(picture: &[u8], height: Option<u32>) -> Result<(Vec<f32>, u32, u32, f32), String> {
    let img = image::load_from_memory(picture).map_err(|e| format!("That picture couldn't be read: {e}"))?;
    let h = height.unwrap_or_else(|| ((img.height() as f32 * WIDTH as f32 / img.width().max(1) as f32).round() as u32).max(1));
    let small: GrayImage = imageops::resize(&img.to_luma8(), WIDTH, h, imageops::FilterType::Triangle);
    let small = imageops::blur(&small, 1.2);
    let px: Vec<f32> = small.pixels().map(|p| p[0] as f32).collect();
    let n = px.len() as f32;
    let mean = px.iter().sum::<f32>() / n;
    let sd = (px.iter().map(|v| (v - mean).powi(2)).sum::<f32>() / n).sqrt().max(1.0);
    Ok((px.iter().map(|v| (v - mean) / sd).collect(), WIDTH, h, mean))
}

/// Compares `now` with the empty-plate picture `empty` (JPEG or PNG, any size).
pub fn compare(empty: &[u8], now: &[u8]) -> Result<PlateCheck, String> {
    let (a, w, h, mean_a) = prepare(empty, None)?;
    let (b, _, _, mean_b) = prepare(now, Some(h))?;
    let mut diff: Vec<bool> = a.iter().zip(&b).map(|(x, y)| (x - y).abs() > PIXEL_DIFF).collect();
    // Drop lone pixels: keep one only when at least 3 of its 8 neighbours differ too.
    let at = |d: &[bool], x: i64, y: i64| x >= 0 && y >= 0 && x < w as i64 && y < h as i64 && d[(y * w as i64 + x) as usize];
    let snapshot = diff.clone();
    for y in 0..h as i64 {
        for x in 0..w as i64 {
            if snapshot[(y * w as i64 + x) as usize] {
                let n = [(-1, -1), (0, -1), (1, -1), (-1, 0), (1, 0), (-1, 1), (0, 1), (1, 1)].iter().filter(|(dx, dy)| at(&snapshot, x + dx, y + dy)).count();
                if n < 3 {
                    diff[(y * w as i64 + x) as usize] = false;
                }
            }
        }
    }
    let total = (w * h) as f32;
    let changed = diff.iter().filter(|d| **d).count() as f32 / total;
    let light_changed = (mean_a - mean_b).abs() > LIGHT_CHANGE;
    let patches = patches(&diff, w, h);
    let verdict = if changed > TOO_MUCH {
        PlateVerdict::Unsure
    } else if patches.is_empty() {
        PlateVerdict::Clear
    } else {
        PlateVerdict::Objects
    };
    Ok(PlateCheck { verdict, changed, patches, light_changed })
}

/// Joined areas of differing pixels (4-way), biggest first, small ones left out.
fn patches(diff: &[bool], w: u32, h: u32) -> Vec<Patch> {
    let (w, h) = (w as usize, h as usize);
    let mut seen = vec![false; diff.len()];
    let mut out = Vec::new();
    for start in 0..diff.len() {
        if !diff[start] || seen[start] {
            continue;
        }
        let (mut x0, mut y0, mut x1, mut y1, mut n) = (w, h, 0, 0, 0usize);
        let mut stack = vec![start];
        seen[start] = true;
        while let Some(i) = stack.pop() {
            let (x, y) = (i % w, i / w);
            n += 1;
            x0 = x0.min(x);
            y0 = y0.min(y);
            x1 = x1.max(x);
            y1 = y1.max(y);
            let mut push = |j: usize| {
                if diff[j] && !seen[j] {
                    seen[j] = true;
                    stack.push(j);
                }
            };
            if x > 0 {
                push(i - 1);
            }
            if x + 1 < w {
                push(i + 1);
            }
            if y > 0 {
                push(i - w);
            }
            if y + 1 < h {
                push(i + w);
            }
        }
        let area = n as f32 / (w * h) as f32;
        if area >= MIN_PATCH {
            out.push(Patch { x: x0 as f32 / w as f32, y: y0 as f32 / h as f32, w: (x1 + 1 - x0) as f32 / w as f32, h: (y1 + 1 - y0) as f32 / h as f32, area });
        }
    }
    out.sort_by(|a, b| b.area.total_cmp(&a.area));
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{Rgb, RgbImage};

    /// A plate-like picture: a textured grey plate on a dark frame.
    fn plate(light: i16) -> RgbImage {
        RgbImage::from_fn(640, 480, |x, y| {
            let base: i16 = if (80..560).contains(&x) && (120..440).contains(&y) { 150 } else { 40 };
            let tex = (((x * 7 + y * 13) % 11) as i16) - 5;
            let v = (base + tex + light).clamp(0, 255) as u8;
            Rgb([v, v, v.saturating_add(4)])
        })
    }

    fn jpeg(img: &RgbImage) -> Vec<u8> {
        let mut out = std::io::Cursor::new(Vec::new());
        img.write_to(&mut out, image::ImageFormat::Jpeg).unwrap();
        out.into_inner()
    }

    #[test]
    fn same_plate_is_clear() {
        let c = compare(&jpeg(&plate(0)), &jpeg(&plate(0))).unwrap();
        assert_eq!(c.verdict, PlateVerdict::Clear, "{c:?}");
        assert!(!c.light_changed);
    }

    #[test]
    fn a_leftover_part_is_found_where_it_is() {
        let mut now = plate(0);
        for y in 250..330 {
            for x in 300..380 {
                now.put_pixel(x, y, Rgb([200, 40, 40]));
            }
        }
        let c = compare(&jpeg(&plate(0)), &jpeg(&now)).unwrap();
        assert_eq!(c.verdict, PlateVerdict::Objects, "{c:?}");
        let p = &c.patches[0];
        assert!(p.x > 0.4 && p.x < 0.5 && p.y > 0.45 && p.y < 0.56, "{p:?}");
    }

    #[test]
    fn brighter_light_alone_is_still_clear_but_noted() {
        let c = compare(&jpeg(&plate(0)), &jpeg(&plate(40))).unwrap();
        assert_eq!(c.verdict, PlateVerdict::Clear, "{c:?}");
        assert!(c.light_changed);
    }

    #[test]
    fn a_different_view_is_unsure() {
        let other = RgbImage::from_fn(640, 480, |x, _| if x < 320 { Rgb([220, 220, 220]) } else { Rgb([10, 10, 10]) });
        let c = compare(&jpeg(&plate(0)), &jpeg(&other)).unwrap();
        assert_eq!(c.verdict, PlateVerdict::Unsure, "{c:?}");
    }
}
