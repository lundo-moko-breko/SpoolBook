//! When to speak up. Obico's alert rules (`backend/lib/prediction.py`, with
//! `FD_1ST_GEN_PARAMS`), tuned on years of real prints at one picture about
//! every 10 seconds:
//!
//! 1. The first 30 pictures of a print are never a failure (purge lines and an
//!    empty bed are easy to misread).
//! 2. A smoothed score: an exponentially weighted average, span 12.
//! 3. Minus the camera's normal level: its long-run average over about 7,200
//!    pictures (20 hours of printing). Some cameras always see a box or two.
//! 4. Under 0.38 is fine, over 0.78 is a warning; in between, a warning when
//!    it is also 3.8× this print's own recent level (its last 310 pictures).
//! 5. Pausing takes 1.75× what a warning takes.
//!
//! Sensitivity scales the score: 0.8 (fewer alerts), 1.0, 1.2 (more).

use serde::{Deserialize, Serialize};

pub const EWM_SPAN: f64 = 12.0;
pub const ROLLING_WIN_SHORT: f64 = 310.0;
pub const ROLLING_WIN_LONG: f64 = 7200.0;
pub const THRESHOLD_LOW: f64 = 0.38;
pub const THRESHOLD_HIGH: f64 = 0.78;
pub const INIT_SAFE_FRAMES: u64 = 30;
pub const SHORT_MEAN_MULTIPLE: f64 = 3.8;
pub const ESCALATING_FACTOR: f64 = 1.75;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Sensitivity {
    Low,
    #[default]
    Normal,
    High,
}

impl Sensitivity {
    pub fn factor(self) -> f64 {
        match self {
            Sensitivity::Low => 0.8,
            Sensitivity::Normal => 1.0,
            Sensitivity::High => 1.2,
        }
    }
}

/// A camera's normal level, kept across prints (and saved, so it survives a
/// restart).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct CameraLevel {
    pub frames: u64,
    pub mean: f64,
}

/// One print's running scores; starts over with each print.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct PrintScore {
    pub frames: u64,
    pub ewm: f64,
    pub short_mean: f64,
    /// The latest picture's own score.
    pub last: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Verdict {
    Fine,
    Warn,
    Pause,
}

fn rolling(mean: f64, p: f64, count: u64, win: f64) -> f64 {
    let n = if win <= count as f64 { win } else { count as f64 + 1.0 };
    mean + (p - mean) / n
}

/// Adds one picture's score (see [`crate::model::score`]).
pub fn add(cam: &mut CameraLevel, print: &mut PrintScore, p: f64) {
    let alpha = 2.0 / (EWM_SPAN + 1.0);
    print.last = p;
    print.frames += 1;
    cam.frames += 1;
    print.ewm = p * alpha + print.ewm * (1.0 - alpha);
    print.short_mean = rolling(print.short_mean, p, print.frames, ROLLING_WIN_SHORT);
    cam.mean = rolling(cam.mean, p, cam.frames, ROLLING_WIN_LONG);
}

/// The smoothed score above the camera's normal level, scaled by sensitivity:
/// the number the thresholds compare with (shown as the "how sure" bar).
pub fn level(cam: &CameraLevel, print: &PrintScore, s: Sensitivity) -> f64 {
    (print.ewm - cam.mean) * s.factor()
}

fn failing(cam: &CameraLevel, print: &PrintScore, s: Sensitivity, escalate: f64) -> bool {
    if print.frames < INIT_SAFE_FRAMES {
        return false;
    }
    let adjusted = level(cam, print, s) / escalate;
    if adjusted < THRESHOLD_LOW {
        return false;
    }
    if adjusted > THRESHOLD_HIGH {
        return true;
    }
    adjusted > (print.short_mean - cam.mean) * SHORT_MEAN_MULTIPLE
}

pub fn verdict(cam: &CameraLevel, print: &PrintScore, s: Sensitivity) -> Verdict {
    if failing(cam, print, s, ESCALATING_FACTOR) {
        Verdict::Pause
    } else if failing(cam, print, s, 1.0) {
        Verdict::Warn
    } else {
        Verdict::Fine
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(scores: &[f64], s: Sensitivity) -> Vec<Verdict> {
        let (mut cam, mut print) = (CameraLevel::default(), PrintScore::default());
        scores
            .iter()
            .map(|p| {
                add(&mut cam, &mut print, *p);
                verdict(&cam, &print, s)
            })
            .collect()
    }

    #[test]
    fn nothing_in_the_first_30_pictures() {
        let v = run(&[8.0; 30], Sensitivity::High);
        assert!(v.iter().all(|v| *v == Verdict::Fine));
    }

    #[test]
    fn a_clean_print_stays_fine_and_one_odd_picture_does_not_alert() {
        let mut s = vec![0.0; 60];
        s[45] = 2.0;
        assert!(run(&s, Sensitivity::Normal).iter().all(|v| *v == Verdict::Fine));
    }

    #[test]
    fn spaghetti_warns_then_pauses() {
        let mut s = vec![0.0; 40];
        s.extend(std::iter::repeat_n(7.5, 30));
        let v = run(&s, Sensitivity::Normal);
        let first_warn = v.iter().position(|v| *v != Verdict::Fine).unwrap();
        let first_pause = v.iter().position(|v| *v == Verdict::Pause).unwrap();
        assert!(first_warn >= 40 && first_warn < 45, "warned at {first_warn}");
        assert!(first_pause >= first_warn, "paused at {first_pause}");
        assert_eq!(*v.last().unwrap(), Verdict::Pause);
    }

    #[test]
    fn a_camera_that_always_sees_a_little_learns_its_level() {
        // A busy background reads 0.6 on every picture: on a fresh camera that
        // warns, but once its normal level is learned it doesn't.
        let (mut cam, mut print) = (CameraLevel { frames: 7200, mean: 0.6 }, PrintScore::default());
        for _ in 0..80 {
            add(&mut cam, &mut print, 0.6);
        }
        assert_eq!(verdict(&cam, &print, Sensitivity::High), Verdict::Fine);
    }

    #[test]
    fn sensitivity_moves_the_line() {
        // Smoothed level ~0.7: between the thresholds, so the print's own
        // recent level decides; here it was steady, so Normal stays quiet…
        let s = vec![0.7; 60];
        assert!(run(&s, Sensitivity::Normal).iter().all(|v| *v == Verdict::Fine));
        // …and a jump over 0.78 / 1.2 warns only on High.
        let mut s = vec![0.0; 40];
        s.extend(std::iter::repeat_n(0.72, 40));
        assert_eq!(*run(&s, Sensitivity::High).last().unwrap(), Verdict::Warn);
        assert_eq!(*run(&s, Sensitivity::Low).last().unwrap(), Verdict::Fine);
    }
}
