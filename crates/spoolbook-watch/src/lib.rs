//! Watching printer cameras for failed prints, on your own computer (spec §6c).
//!
//! - [`model`]: Obico's open failure-detection model (AGPL-3.0, like SpoolBook),
//!   run with tract, a pure-Rust ONNX runner, so it works the same on Apple
//!   Silicon and Intel Macs, Windows, Linux and a Raspberry Pi with nothing else
//!   to install. It finds boxes around spaghetti, blobs and detached parts.
//! - [`rules`]: when a run of pictures is worth telling someone about, with the
//!   numbers Obico tuned on years of real prints. One picture never alerts.
//! - [`plate`]: is the plate clear? A comparison with an empty-plate picture
//!   taken earlier, no model needed.
//! - [`download`]: fetches the model once, on the computer that watches, and
//!   checks it against the published checksum.
//!
//! Pictures never leave the computer: nothing here sends anything anywhere
//! except the one model download from Obico's GitHub release.

pub mod download;
pub mod model;
pub mod plate;
pub mod rules;

/// The image crate this one reads pictures with, for callers that convert them.
pub use image;

pub use download::{ModelInfo, OBICO_MODEL};
pub use model::{Area, Detection, Detector};
pub use plate::{PlateCheck, PlateVerdict};
pub use rules::{CameraLevel, PrintScore, Sensitivity, Verdict};
