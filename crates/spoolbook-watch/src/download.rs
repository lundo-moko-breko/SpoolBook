//! Fetching the model once, on the computer that watches. It is about 200 MB,
//! so it is not in the installer: it comes from Obico's own GitHub release
//! when someone turns watching on, and is checked against the published
//! SHA-256 before it is used.

use std::io::{Read, Write};
use std::path::Path;

use sha2::{Digest, Sha256};

#[derive(Debug, Clone, Copy)]
pub struct ModelInfo {
    /// Our name for it, also its file name (`<id>.onnx`).
    pub id: &'static str,
    pub url: &'static str,
    pub sha256: &'static str,
    /// Bytes, for the progress bar.
    pub size: u64,
    pub credit: &'static str,
    pub license: &'static str,
}

/// Obico's failure-detection model, release `ml-models-2026-11-23`
/// (`ml_api/model/model-weights.onnx.url` and `.sha256` in obico-server).
pub const OBICO_MODEL: ModelInfo = ModelInfo {
    id: "obico-2026-11-23",
    url: "https://github.com/TheSpaghettiDetective/obico-server/releases/download/ml-models-2026-11-23/model-weights-5a6b1be1fa.onnx",
    sha256: "0a6ebd8e30dbf6a450c50f9c0a5406f04ba7eb1c99fd5996e888c78bb383b9aa",
    size: 202_223_918,
    credit: "Obico (TheSpaghettiDetective/obico-server)",
    license: "AGPL-3.0",
};

impl ModelInfo {
    pub fn file_name(&self) -> String {
        format!("{}.onnx", self.id)
    }
}

/// Whether the file at `path` is this model (checks the SHA-256; takes a
/// second or two for 200 MB).
pub fn verify(info: &ModelInfo, path: &Path) -> bool {
    let Ok(mut f) = std::fs::File::open(path) else { return false };
    let mut h = Sha256::new();
    let mut buf = vec![0u8; 1 << 20];
    loop {
        match f.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => h.update(&buf[..n]),
            Err(_) => return false,
        }
    }
    hex::encode(h.finalize()) == info.sha256
}

/// Downloads the model to `dest`, through a `.part` file that only becomes
/// `dest` once its checksum matches. `progress(done, total)` is called as it
/// comes in; returning false from it stops the download.
pub fn fetch(info: &ModelInfo, dest: &Path, mut progress: impl FnMut(u64, u64) -> bool) -> Result<(), String> {
    if let Some(dir) = dest.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let part = dest.with_extension("part");
    let resp = ureq::get(info.url).timeout(std::time::Duration::from_secs(60 * 30)).call().map_err(|e| format!("The model couldn't be downloaded: {e}"))?;
    let total = resp.header("Content-Length").and_then(|v| v.parse().ok()).unwrap_or(info.size);
    let mut body = resp.into_reader();
    let mut out = std::fs::File::create(&part).map_err(|e| e.to_string())?;
    let mut h = Sha256::new();
    let mut buf = vec![0u8; 1 << 16];
    let mut done = 0u64;
    loop {
        let n = body.read(&mut buf).map_err(|e| format!("The download stopped: {e}"))?;
        if n == 0 {
            break;
        }
        out.write_all(&buf[..n]).map_err(|e| e.to_string())?;
        h.update(&buf[..n]);
        done += n as u64;
        if !progress(done, total) {
            drop(out);
            let _ = std::fs::remove_file(&part);
            return Err("Download stopped.".into());
        }
    }
    out.flush().map_err(|e| e.to_string())?;
    drop(out);
    if hex::encode(h.finalize()) != info.sha256 {
        let _ = std::fs::remove_file(&part);
        return Err("The downloaded model didn't match its published checksum, so it wasn't used. Try again later.".into());
    }
    std::fs::rename(&part, dest).map_err(|e| e.to_string())
}
