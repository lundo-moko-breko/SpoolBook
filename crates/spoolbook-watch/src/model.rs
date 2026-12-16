//! Obico's failure-detection model: a small YOLO-style detector (one class,
//! "failure") that takes a 416×416 picture and answers 845 candidate boxes,
//! each with a confidence. Pre- and post-processing follow Obico's
//! `ml_api/lib/onnx.py`: bilinear resize, RGB scaled to 0–1, boxes above 0.08
//! kept, overlapping boxes merged at 0.45.

use std::path::Path;
use std::time::Instant;

use serde::{Deserialize, Serialize};
use tract_onnx::prelude::*;

/// The model's input size, both ways.
pub const INPUT: usize = 416;
/// A box counts from this confidence (Obico's `THRESH`).
pub const BOX_THRESH: f32 = 0.08;
/// Boxes overlapping more than this are one finding.
pub const NMS_THRESH: f32 = 0.45;
/// Obico draws boxes from this confidence; weaker ones still count in the score.
pub const DRAW_THRESH: f32 = 0.2;

/// One box the model drew, as fractions of the picture (0–1), so it can be
/// drawn over a picture of any size.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Detection {
    pub conf: f32,
    /// Left edge.
    pub x: f32,
    /// Top edge.
    pub y: f32,
    pub w: f32,
    pub h: f32,
}

/// A part of the picture to look at, as fractions (0–1). A printer camera
/// often sees the whole room or frame; the model shrinks every picture to
/// 416×416, so a small failure is only a few pixels unless the picture is
/// cropped to the plate first.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Area {
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
}

impl Area {
    /// Clamped into the picture; None when it's too small to use.
    pub fn clean(self) -> Option<Area> {
        let x = self.x.clamp(0.0, 1.0);
        let y = self.y.clamp(0.0, 1.0);
        let w = self.w.min(1.0 - x);
        let h = self.h.min(1.0 - y);
        (w >= 0.05 && h >= 0.05).then_some(Area { x, y, w, h })
    }
}

type Plan = std::sync::Arc<TypedSimplePlan>;

/// The loaded model, ready to look at pictures. Loading takes a few seconds
/// and about 400 MB of memory, so it is loaded once and kept.
pub struct Detector {
    plan: Plan,
}

impl Detector {
    pub fn load(path: &Path) -> Result<Self, String> {
        let plan = tract_onnx::onnx()
            .model_for_path(path)
            .and_then(|m| m.with_input_fact(0, f32::fact([1, 3, INPUT, INPUT]).into()))
            .and_then(|m| m.into_optimized())
            .and_then(|m| m.into_runnable())
            .map_err(|e| format!("The failure-detection model couldn't be loaded: {e}"))?;
        Ok(Detector { plan })
    }

    /// Looks at one camera picture (JPEG or PNG) and answers the boxes it sees.
    pub fn detect(&self, picture: &[u8]) -> Result<Vec<Detection>, String> {
        self.detect_in(picture, None, BOX_THRESH)
    }

    /// Looks at `area` of the picture only (the whole picture when None), and
    /// answers boxes from `min` confidence, placed on the whole picture.
    pub fn detect_in(&self, picture: &[u8], area: Option<Area>, min: f32) -> Result<Vec<Detection>, String> {
        let img = image::load_from_memory(picture).map_err(|e| format!("That camera picture couldn't be read: {e}"))?.to_rgb8();
        let Some(a) = area.and_then(Area::clean) else {
            return Ok(post_process_from(&self.raw(&img)?, min));
        };
        let (w, h) = (img.width() as f32, img.height() as f32);
        let (cx, cy) = ((a.x * w) as u32, (a.y * h) as u32);
        let (cw, ch) = (((a.w * w) as u32).max(1), ((a.h * h) as u32).max(1));
        let crop = image::imageops::crop_imm(&img, cx, cy, cw, ch).to_image();
        Ok(post_process_from(&self.raw(&crop)?, min)
            .into_iter()
            .map(|d| Detection { conf: d.conf, x: a.x + d.x * a.w, y: a.y + d.y * a.h, w: d.w * a.w, h: d.h * a.h })
            .collect())
    }

    pub fn detect_rgb(&self, img: &image::RgbImage) -> Result<Vec<Detection>, String> {
        Ok(post_process(&self.raw(img)?))
    }

    /// Every candidate box, before any are dropped: (confidence, corners).
    fn raw(&self, img: &image::RgbImage) -> Result<Vec<(f32, [f32; 4])>, String> {
        let input = to_input(img);
        let out = self.plan.run(tvec!(input.into())).map_err(|e| format!("The model couldn't look at that picture: {e}"))?;
        let (b0, c0) = (out[0].clone().into_tensor(), out[1].clone().into_tensor());
        let boxes = b0.try_as_plain_ram().and_then(|v| v.as_slice::<f32>()).map_err(|e| e.to_string())?;
        let confs = c0.try_as_plain_ram().and_then(|v| v.as_slice::<f32>()).map_err(|e| e.to_string())?;
        Ok(confs.iter().enumerate().filter_map(|(i, c)| Some((*c, boxes.get(i * 4..i * 4 + 4)?.try_into().ok()?))).collect())
    }

    /// How long one picture takes on this computer, in milliseconds (the
    /// middle of a few runs, after a warm-up).
    pub fn time_one(&self) -> Result<u32, String> {
        let img = image::RgbImage::from_pixel(640, 480, image::Rgb([90, 90, 96]));
        self.detect_rgb(&img)?;
        let mut times: Vec<u128> = (0..3)
            .map(|_| {
                let t = Instant::now();
                let _ = self.detect_rgb(&img);
                t.elapsed().as_millis()
            })
            .collect();
        times.sort();
        Ok(times[1] as u32)
    }
}

/// How many printers this computer can watch at one picture every
/// `every_secs`, leaving half its time for everything else.
pub fn printers_per_computer(ms_per_picture: u32, every_secs: u32) -> u32 {
    (every_secs.max(1) * 1000 / 2 / ms_per_picture.max(1)).max(1)
}

fn to_input(img: &image::RgbImage) -> Tensor {
    let small = image::imageops::resize(img, INPUT as u32, INPUT as u32, image::imageops::FilterType::Triangle);
    let mut data = vec![0f32; 3 * INPUT * INPUT];
    for (x, y, p) in small.enumerate_pixels() {
        let i = y as usize * INPUT + x as usize;
        for c in 0..3 {
            data[c * INPUT * INPUT + i] = p[c] as f32 / 255.0;
        }
    }
    tract_ndarray::Array4::from_shape_vec((1, 3, INPUT, INPUT), data).expect("input shape").into()
}

/// Keeps boxes above [`BOX_THRESH`] and merges overlapping ones, strongest
/// first. Input boxes are corners (x1, y1, x2, y2) as fractions.
pub fn post_process(raw: &[(f32, [f32; 4])]) -> Vec<Detection> {
    post_process_from(raw, BOX_THRESH)
}

/// [`post_process`] from another confidence (lower to see what the model
/// almost found).
pub fn post_process_from(raw: &[(f32, [f32; 4])], min: f32) -> Vec<Detection> {
    let mut cands: Vec<&(f32, [f32; 4])> = raw.iter().filter(|(c, _)| *c > min).collect();
    cands.sort_by(|a, b| b.0.total_cmp(&a.0));
    let mut kept: Vec<&(f32, [f32; 4])> = Vec::new();
    for c in cands {
        if kept.iter().all(|k| iou(&k.1, &c.1) <= NMS_THRESH) {
            kept.push(c);
        }
    }
    kept.into_iter()
        .map(|(conf, b)| {
            let (x1, y1) = (b[0].clamp(0.0, 1.0), b[1].clamp(0.0, 1.0));
            let (x2, y2) = (b[2].clamp(0.0, 1.0), b[3].clamp(0.0, 1.0));
            Detection { conf: *conf, x: x1, y: y1, w: (x2 - x1).max(0.0), h: (y2 - y1).max(0.0) }
        })
        .collect()
}

fn iou(a: &[f32; 4], b: &[f32; 4]) -> f32 {
    let w = (a[2].min(b[2]) - a[0].max(b[0])).max(0.0);
    let h = (a[3].min(b[3]) - a[1].max(b[1])).max(0.0);
    let inter = w * h;
    let area = |r: &[f32; 4]| (r[2] - r[0]) * (r[3] - r[1]);
    let union = area(a) + area(b) - inter;
    if union <= 0.0 {
        0.0
    } else {
        inter / union
    }
}

/// A picture's score: all its boxes' confidences added up (Obico's `p`).
pub fn score(found: &[Detection]) -> f64 {
    found.iter().map(|d| d.conf as f64).sum()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn weak_boxes_go_and_overlaps_merge() {
        let raw = vec![
            (0.9, [0.1, 0.1, 0.3, 0.3]),
            (0.5, [0.12, 0.12, 0.31, 0.31]), // same place, weaker: merged away
            (0.4, [0.6, 0.6, 0.8, 0.9]),
            (0.05, [0.0, 0.0, 1.0, 1.0]), // under 0.08: ignored
        ];
        let d = post_process(&raw);
        assert_eq!(d.len(), 2);
        assert_eq!(d[0].conf, 0.9);
        assert!((d[1].h - 0.3).abs() < 1e-6);
        assert!((score(&d) - 1.3).abs() < 1e-6);
    }

    #[test]
    fn areas_are_kept_inside_the_picture() {
        assert_eq!(Area { x: 0.8, y: -0.1, w: 0.5, h: 0.5 }.clean(), Some(Area { x: 0.8, y: 0.0, w: 0.19999999, h: 0.5 }));
        assert_eq!(Area { x: 0.5, y: 0.5, w: 0.01, h: 0.5 }.clean(), None);
    }

    #[test]
    fn capacity() {
        assert_eq!(printers_per_computer(150, 10), 33);
        assert_eq!(printers_per_computer(1200, 10), 4);
        assert_eq!(printers_per_computer(20000, 10), 1);
    }

    /// Runs the real model when `SPOOLBOOK_OBICO_MODEL` points at it (it is
    /// 200 MB, so not part of the repo): `SPOOLBOOK_OBICO_MODEL=… SPOOLBOOK_TEST_PICTURE=… cargo test -p spoolbook-watch -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn real_model() {
        let Ok(path) = std::env::var("SPOOLBOOK_OBICO_MODEL") else { return };
        let d = Detector::load(Path::new(&path)).unwrap();
        println!("one picture: {} ms", d.time_one().unwrap());
        if let Ok(pic) = std::env::var("SPOOLBOOK_TEST_PICTURE") {
            let bytes = std::fs::read(pic).unwrap();
            let mut raw = d.raw(&image::load_from_memory(&bytes).unwrap().to_rgb8()).unwrap();
            raw.sort_by(|a, b| b.0.total_cmp(&a.0));
            println!("top raw: {:?}", raw.iter().take(5).map(|r| r.0).collect::<Vec<_>>());
            let found = d.detect(&bytes).unwrap();
            println!("score {:.3} from {} boxes: {found:?}", score(&found), found.len());
        }
    }
}
