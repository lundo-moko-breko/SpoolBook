//! Cached STL meshes converted from STEP/STP parts (STEP-a).
//!
//! Each STEP part is converted once per file sha256 into
//! `<model folder>/.spoolbook/parts/<sha256>.stl` by the bundled
//! `spoolbook-step` OpenCascade helper, with a small `<sha256>.json` sidecar
//! tracking which part path produced it so older cached meshes for the same
//! part can be pruned when the STEP changes.

use std::ffi::OsString;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

use crate::mesh::{read_3mf_bytes, Tri};
use crate::{sha_file, Result};

/// Base name of the bundled STEP-to-STL helper executable.
pub const HELPER_NAME: &str = "spoolbook-step";
/// Error shown when the bundled helper cannot be found next to the app.
pub const MISSING_HELPER_ERR: &str =
    "SpoolBook's STEP converter is missing. Reinstall SpoolBook.";
/// Maximum wall-clock time allowed for one STEP conversion (5 minutes).
pub const DEFAULT_TIMEOUT: Duration = Duration::from_secs(300);
/// Virtual address space cap applied to the helper on Unix (4 GB).
#[cfg(unix)]
const MEMORY_LIMIT_BYTES: u64 = 4 * 1024 * 1024 * 1024;

static TMP_SEQ: AtomicU64 = AtomicU64::new(1);

/// Metadata stored next to a cached STEP mesh so stale hashes for the same
/// source part can be removed when the STEP file changes.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct StepSidecar {
    pub source: String,
    pub sha256: String,
    pub made_at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rebuilt_at: Option<String>,
}

/// Whether a file path is a STEP/STP CAD file.
pub fn is_step(path: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    lower.ends_with(".step") || lower.ends_with(".stp")
}

/// Where the cached binary STL for a STEP file's sha256 lives inside the model folder.
pub fn cached_mesh_path(model_folder: &Path, step_sha256: &str) -> PathBuf {
    model_folder
        .join(".spoolbook")
        .join("parts")
        .join(format!("{step_sha256}.stl"))
}

/// Sidecar path paired with [`cached_mesh_path`].
pub fn sidecar_path(model_folder: &Path, step_sha256: &str) -> PathBuf {
    model_folder
        .join(".spoolbook")
        .join("parts")
        .join(format!("{step_sha256}.json"))
}

/// Builds the argument list for `spoolbook-step <in.step> <out.stl> [tolerance]`.
/// Arguments are always passed as separate OS strings (never through a shell).
pub fn helper_args(input: &Path, output_stl: &Path, tolerance: Option<f64>) -> Vec<OsString> {
    let mut args = vec![input.as_os_str().to_owned(), output_stl.as_os_str().to_owned()];
    if let Some(tol) = tolerance {
        args.push(OsString::from(tol.to_string()));
    }
    args
}

/// Target triple suffix Tauri uses for sidecar binaries in dev builds.
fn current_target_triple() -> Option<&'static str> {
    #[cfg(all(target_arch = "aarch64", target_os = "macos"))]
    {
        Some("aarch64-apple-darwin")
    }
    #[cfg(all(target_arch = "x86_64", target_os = "macos"))]
    {
        Some("x86_64-apple-darwin")
    }
    #[cfg(all(target_arch = "x86_64", target_os = "windows", target_env = "msvc"))]
    {
        Some("x86_64-pc-windows-msvc")
    }
    #[cfg(all(target_arch = "aarch64", target_os = "windows", target_env = "msvc"))]
    {
        Some("aarch64-pc-windows-msvc")
    }
    #[cfg(all(target_arch = "x86_64", target_os = "windows", target_env = "gnu"))]
    {
        Some("x86_64-pc-windows-gnu")
    }
    #[cfg(all(target_arch = "x86_64", target_os = "linux", target_env = "gnu"))]
    {
        Some("x86_64-unknown-linux-gnu")
    }
    #[cfg(all(target_arch = "aarch64", target_os = "linux", target_env = "gnu"))]
    {
        Some("aarch64-unknown-linux-gnu")
    }
    #[cfg(not(any(
        all(target_arch = "aarch64", target_os = "macos"),
        all(target_arch = "x86_64", target_os = "macos"),
        all(target_arch = "x86_64", target_os = "windows", target_env = "msvc"),
        all(target_arch = "aarch64", target_os = "windows", target_env = "msvc"),
        all(target_arch = "x86_64", target_os = "windows", target_env = "gnu"),
        all(target_arch = "x86_64", target_os = "linux", target_env = "gnu"),
        all(target_arch = "aarch64", target_os = "linux", target_env = "gnu"),
    )))]
    {
        None
    }
}

/// Looks for `spoolbook-step` inside `dir`: first the plain binary name
/// (`spoolbook-step` or `spoolbook-step.exe`), then the Tauri dev sidecar name
/// `spoolbook-step-<target-triple>` (and finally any `spoolbook-step-*` file in `dir`).
pub fn find_helper_in(dir: &Path) -> Option<PathBuf> {
    let ext = if cfg!(windows) { ".exe" } else { "" };
    let plain = dir.join(format!("{HELPER_NAME}{ext}"));
    if plain.is_file() {
        return Some(plain);
    }
    if let Some(triple) = current_target_triple() {
        let suffixed = dir.join(format!("{HELPER_NAME}-{triple}{ext}"));
        if suffixed.is_file() {
            return Some(suffixed);
        }
    }
    let prefix = format!("{HELPER_NAME}-");
    let mut matches: Vec<PathBuf> = fs::read_dir(dir)
        .ok()?
        .flatten()
        .map(|e| e.path())
        .filter(|p| {
            p.is_file()
                && p.file_name()
                    .and_then(|n| n.to_str())
                    .map(|n| n.starts_with(&prefix) && (ext.is_empty() || n.ends_with(ext)))
                    .unwrap_or(false)
        })
        .collect();
    matches.sort();
    matches.into_iter().next()
}

/// Locates the bundled `spoolbook-step` helper next to the current executable.
pub fn find_helper() -> Result<PathBuf> {
    let exe = std::env::current_exe().map_err(|_| MISSING_HELPER_ERR.to_string())?;
    let dir = exe.parent().ok_or_else(|| MISSING_HELPER_ERR.to_string())?;
    find_helper_in(dir).ok_or_else(|| MISSING_HELPER_ERR.to_string())
}

/// Formats a failure from `spoolbook-step`, prefixing its stderr line with
/// `"Couldn't convert the STEP file: "`.
pub fn format_helper_error(stderr: &str, exit_code: Option<i32>) -> String {
    if let Some(line) = stderr.lines().map(str::trim).find(|l| !l.is_empty()) {
        return format!("Couldn't convert the STEP file: {line}");
    }
    match exit_code {
        Some(0) => "Couldn't convert the STEP file: no STL file was created.".into(),
        Some(c) => format!("Couldn't convert the STEP file: converter exited with code {c}."),
        None => "Couldn't convert the STEP file: converter stopped unexpectedly.".into(),
    }
}

/// Runs `helper` to convert `input` (STEP/STP) into a binary STL at `output_stl`.
///
/// Writes to a temporary file inside `output_stl`'s parent directory and atomically
/// renames it into place on success. Kills the helper if it exceeds `timeout` and,
/// on Unix, caps its virtual address space at 4 GB (`RLIMIT_AS`).
pub fn convert_step_with(
    helper: &Path,
    input: &Path,
    output_stl: &Path,
    tolerance: Option<f64>,
    timeout: Duration,
) -> Result<()> {
    if let Some(parent) = output_stl.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Couldn't create {}: {e}", parent.display()))?;
    }
    let stem = output_stl
        .file_stem()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "mesh".into());
    let seq = TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp_out = output_stl.with_file_name(format!(".{stem}.{}.{seq}.part.stl", std::process::id()));

    let mut cmd = Command::new(helper);
    cmd.args(helper_args(input, &tmp_out, tolerance))
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());

    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        // SAFETY: `getrlimit`/`setrlimit` are async-signal-safe syscalls.
        unsafe {
            cmd.pre_exec(|| {
                let mut lim = libc::rlimit {
                    rlim_cur: 0,
                    rlim_max: 0,
                };
                if libc::getrlimit(libc::RLIMIT_AS, &mut lim) == 0 {
                    let cap = MEMORY_LIMIT_BYTES as libc::rlim_t;
                    let max = if lim.rlim_max == libc::RLIM_INFINITY || lim.rlim_max > cap {
                        cap
                    } else {
                        lim.rlim_max
                    };
                    let cur = if lim.rlim_cur == libc::RLIM_INFINITY || lim.rlim_cur > max {
                        max
                    } else {
                        lim.rlim_cur
                    };
                    let new_lim = libc::rlimit {
                        rlim_cur: cur,
                        rlim_max: max,
                    };
                    let _ = libc::setrlimit(libc::RLIMIT_AS, &new_lim);
                }
                Ok(())
            });
        }
    }

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Couldn't convert the STEP file: couldn't start the converter ({e})."))?;

    // Drain stderr on a helper thread so the child can never block on a full pipe.
    let stderr_handle = child.stderr.take().map(|mut pipe| {
        std::thread::spawn(move || {
            let mut buf = Vec::new();
            let _ = pipe.read_to_end(&mut buf);
            String::from_utf8_lossy(&buf).into_owned()
        })
    });

    let started = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(s)) => break s,
            Ok(None) if started.elapsed() > timeout => {
                let _ = child.kill();
                let _ = child.wait();
                if let Some(h) = stderr_handle {
                    let _ = h.join();
                }
                let _ = fs::remove_file(&tmp_out);
                return Err(
                    "Couldn't convert the STEP file: conversion took too long and was stopped."
                        .into(),
                );
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(25)),
            Err(e) => {
                let _ = child.kill();
                let _ = child.wait();
                if let Some(h) = stderr_handle {
                    let _ = h.join();
                }
                let _ = fs::remove_file(&tmp_out);
                return Err(format!("Couldn't convert the STEP file: {e}"));
            }
        }
    };

    let stderr_text = stderr_handle
        .and_then(|h| h.join().ok())
        .unwrap_or_default();

    if status.success() && tmp_out.is_file() {
        #[cfg(windows)]
        if output_stl.exists() {
            let _ = fs::remove_file(output_stl);
        }
        fs::rename(&tmp_out, output_stl).map_err(|e| {
            let _ = fs::remove_file(&tmp_out);
            format!("Couldn't save {}: {e}", output_stl.display())
        })?;
        Ok(())
    } else {
        let _ = fs::remove_file(&tmp_out);
        Err(format_helper_error(&stderr_text, status.code()))
    }
}

/// Converts `input` (STEP/STP) into a binary STL at `output_stl` using the
/// bundled `spoolbook-step` helper (5-minute timeout, 4 GB memory cap on Unix).
pub fn convert_step(input: &Path, output_stl: &Path) -> Result<()> {
    let helper = find_helper()?;
    convert_step_with(&helper, input, output_stl, None, DEFAULT_TIMEOUT)
}

/// Converts a `.3mf` into a single binary STL containing all printable
/// triangles with transforms applied.
pub fn stl_from_3mf(bytes: &[u8]) -> Result<Vec<u8>> {
    let tris = read_3mf_bytes(bytes, usize::MAX)?;
    if tris.is_empty() {
        return Err("No triangles found in the converted .3mf.".into());
    }
    encode_binary_stl(&tris)
}

fn face_normal(tri: &Tri) -> [f32; 3] {
    let [a, b, c] = *tri;
    let ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    let ac = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    let n = [
        ab[1] * ac[2] - ab[2] * ac[1],
        ab[2] * ac[0] - ab[0] * ac[2],
        ab[0] * ac[1] - ab[1] * ac[0],
    ];
    let len = (n[0] * n[0] + n[1] * n[1] + n[2] * n[2]).sqrt();
    if len > 0.0 && len.is_finite() {
        [n[0] / len, n[1] / len, n[2] / len]
    } else {
        [0.0, 0.0, 0.0]
    }
}

fn encode_binary_stl(tris: &[Tri]) -> Result<Vec<u8>> {
    let count: u32 = tris
        .len()
        .try_into()
        .map_err(|_| "Converted mesh has too many triangles for binary STL.".to_string())?;
    let mut out = Vec::with_capacity(84 + tris.len() * 50);
    let mut header = [0u8; 80];
    let tag = b"SpoolBook STEP mesh";
    header[..tag.len()].copy_from_slice(tag);
    out.extend_from_slice(&header);
    out.extend_from_slice(&count.to_le_bytes());
    for tri in tris {
        let n = face_normal(tri);
        for c in n {
            out.extend_from_slice(&c.to_le_bytes());
        }
        for v in tri {
            for c in v {
                out.extend_from_slice(&c.to_le_bytes());
            }
        }
        out.extend_from_slice(&0u16.to_le_bytes());
    }
    Ok(out)
}

fn write_atomic(path: &Path, bytes: &[u8]) -> Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Couldn't create {}: {e}", parent.display()))?;
    }
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "file".into());
    let tmp = path.with_file_name(format!(".{name}.{}.part", std::process::id()));
    fs::write(&tmp, bytes).map_err(|e| format!("Couldn't write {}: {e}", path.display()))?;
    fs::rename(&tmp, path).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        format!("Couldn't save {}: {e}", path.display())
    })
}

fn find_old_shas(parts_dir: &Path, rel_path: &str, sha256: &str) -> Vec<String> {
    let mut old_shas = Vec::new();
    if let Ok(rd) = fs::read_dir(parts_dir) {
        for entry in rd.flatten() {
            let p = entry.path();
            if p.extension().and_then(|e| e.to_str()) != Some("json") {
                continue;
            }
            if let Ok(bytes) = fs::read(&p) {
                if let Ok(sc) = serde_json::from_slice::<StepSidecar>(&bytes) {
                    if sc.source == rel_path && sc.sha256 != sha256 {
                        old_shas.push(sc.sha256);
                    }
                }
            }
        }
    }
    old_shas
}

fn write_sidecar_and_prune(
    model_folder: &Path,
    rel_path: &str,
    sha256: &str,
    old_shas: Vec<String>,
    now: &str,
) -> Result<bool> {
    let hash_changed = !old_shas.is_empty();
    let sidecar = StepSidecar {
        source: rel_path.to_string(),
        sha256: sha256.to_string(),
        made_at: now.to_string(),
        rebuilt_at: hash_changed.then(|| now.to_string()),
    };
    let sc_bytes = serde_json::to_vec_pretty(&sidecar).map_err(|e| e.to_string())?;
    write_atomic(&sidecar_path(model_folder, sha256), &sc_bytes)?;

    for old in old_shas {
        let _ = fs::remove_file(cached_mesh_path(model_folder, &old));
        let _ = fs::remove_file(sidecar_path(model_folder, &old));
    }
    Ok(hash_changed)
}

/// Atomically writes the cached STL + sidecar for `rel_path` at `sha256`,
/// removes any older cached meshes produced from the same `rel_path`, and
/// returns `(mesh_path, hash_changed)`.
pub fn write_cached_mesh(
    model_folder: &Path,
    rel_path: &str,
    sha256: &str,
    stl_bytes: &[u8],
    now: &str,
) -> Result<(PathBuf, bool)> {
    let parts_dir = model_folder.join(".spoolbook").join("parts");
    fs::create_dir_all(&parts_dir)
        .map_err(|e| format!("Couldn't create {}: {e}", parts_dir.display()))?;
    let old_shas = find_old_shas(&parts_dir, rel_path, sha256);
    let mesh_path = cached_mesh_path(model_folder, sha256);
    write_atomic(&mesh_path, stl_bytes)?;
    let hash_changed = write_sidecar_and_prune(model_folder, rel_path, sha256, old_shas, now)?;
    Ok((mesh_path, hash_changed))
}

/// Resolves the cached STL for `step_file` (`rel_path` in the model).
/// Reuses the cached file when its sha256 matches and `!force`; otherwise
/// invokes `convert(step_file, target_stl)` to write the STL directly into the
/// cache folder, updates the `<sha256>.json` sidecar, and prunes older cached
/// hashes for `rel_path`. Returns `(mesh_path, hash_changed)`.
pub fn resolve_cached_step<F>(
    model_folder: &Path,
    step_file: &Path,
    rel_path: &str,
    force: bool,
    convert: F,
) -> Result<(PathBuf, bool)>
where
    F: FnOnce(&Path, &Path) -> Result<()>,
{
    let (_, sha) = sha_file(step_file)?;
    let target = cached_mesh_path(model_folder, &sha);
    if !force && target.is_file() {
        return Ok((target, false));
    }
    let parts_dir = model_folder.join(".spoolbook").join("parts");
    fs::create_dir_all(&parts_dir)
        .map_err(|e| format!("Couldn't create {}: {e}", parts_dir.display()))?;
    let old_shas = find_old_shas(&parts_dir, rel_path, &sha);
    convert(step_file, &target)?;
    let now = spoolbook_core::library::now_rfc3339();
    let hash_changed = write_sidecar_and_prune(model_folder, rel_path, &sha, old_shas, &now)?;
    Ok((target, hash_changed))
}

/// Resolves the cached STL for `step_file` when `convert` returns STL bytes in memory.
pub fn resolve_cached_mesh<F>(
    model_folder: &Path,
    step_file: &Path,
    rel_path: &str,
    force: bool,
    convert: F,
) -> Result<(PathBuf, bool)>
where
    F: FnOnce(&Path) -> Result<Vec<u8>>,
{
    resolve_cached_step(model_folder, step_file, rel_path, force, |src, out| {
        let stl = convert(src)?;
        write_atomic(out, &stl)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture_3mf() -> Vec<u8> {
        let obj = r#"<model><resources><object id="1" type="model"><mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="10" y="0" z="0"/><vertex x="0" y="10" z="0"/><vertex x="0" y="0" z="10"/></vertices><triangles><triangle v1="0" v2="1" v3="2"/><triangle v1="0" v2="1" v3="3"/></triangles></mesh></object></resources></model>"#;
        let main = r#"<model><resources><object id="2" type="model"><components><component p:path="/3D/Objects/object_1.model" objectid="1" transform="1 0 0 0 1 0 0 0 1 5 0 0"/></components></object></resources><build><item objectid="2" transform="1 0 0 0 1 0 0 0 1 10 20 0" printable="1"/></build></model>"#;
        spoolbook_slicers::project::zip_deflated(&[
            ("3D/3dmodel.model", main.as_bytes()),
            ("3D/Objects/object_1.model", obj.as_bytes()),
        ])
    }

    #[test]
    fn cached_mesh_path_uses_spoolbook_parts_dir() {
        let p = cached_mesh_path(Path::new("/store/personal/other/widget"), "deadbeef");
        assert_eq!(
            p,
            PathBuf::from("/store/personal/other/widget/.spoolbook/parts/deadbeef.stl")
        );
    }

    #[test]
    fn helper_args_passes_separate_items_and_optional_tolerance() {
        let a = helper_args(Path::new("/tmp/my part.step"), Path::new("/tmp/out mesh.stl"), None);
        assert_eq!(a, vec![OsString::from("/tmp/my part.step"), OsString::from("/tmp/out mesh.stl")]);
        let b = helper_args(Path::new("/tmp/a.step"), Path::new("/tmp/b.stl"), Some(0.004));
        assert_eq!(
            b,
            vec![OsString::from("/tmp/a.step"), OsString::from("/tmp/b.stl"), OsString::from("0.004")]
        );
    }

    #[test]
    fn find_helper_in_checks_plain_and_target_triple() {
        let tmp = tempfile::tempdir().unwrap();
        assert!(find_helper_in(tmp.path()).is_none());

        let ext = if cfg!(windows) { ".exe" } else { "" };
        let triple_name = format!(
            "{HELPER_NAME}-{}{ext}",
            current_target_triple().unwrap_or("aarch64-apple-darwin")
        );
        let triple_path = tmp.path().join(&triple_name);
        fs::write(&triple_path, b"fake").unwrap();
        assert_eq!(find_helper_in(tmp.path()), Some(triple_path));

        let plain_path = tmp.path().join(format!("{HELPER_NAME}{ext}"));
        fs::write(&plain_path, b"fake").unwrap();
        assert_eq!(find_helper_in(tmp.path()), Some(plain_path));
    }

    #[test]
    fn format_helper_error_prefixes_stderr_line() {
        assert_eq!(
            format_helper_error("unsupported STEP entity\nsecond line\n", Some(1)),
            "Couldn't convert the STEP file: unsupported STEP entity"
        );
        assert_eq!(
            format_helper_error("   \n", Some(2)),
            "Couldn't convert the STEP file: converter exited with code 2."
        );
        assert_eq!(
            format_helper_error("", Some(0)),
            "Couldn't convert the STEP file: no STL file was created."
        );
    }

    #[cfg(unix)]
    #[test]
    fn convert_step_with_runs_fake_helper_and_reports_errors() {
        use std::os::unix::fs::PermissionsExt;

        let tmp = tempfile::tempdir().unwrap();
        let step_in = tmp.path().join("part.step");
        let stl_out = tmp.path().join("cache/abc123.stl");
        fs::write(&step_in, b"ISO-10303-21;").unwrap();

        // Successful fake helper: writes binary STL payload to $2.
        let ok_helper = tmp.path().join("spoolbook-step");
        fs::write(&ok_helper, "#!/bin/sh\nprintf 'STL-OK' > \"$2\"\n").unwrap();
        fs::set_permissions(&ok_helper, fs::Permissions::from_mode(0o755)).unwrap();

        convert_step_with(&ok_helper, &step_in, &stl_out, None, Duration::from_secs(5)).unwrap();
        assert_eq!(fs::read(&stl_out).unwrap(), b"STL-OK");
        // No leftover temp files in cache folder.
        let entries: Vec<_> = fs::read_dir(stl_out.parent().unwrap())
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(entries, vec!["abc123.stl"]);

        // Failing fake helper: writes one line on stderr and exits non-zero.
        let bad_helper = tmp.path().join("spoolbook-step-fail");
        fs::write(&bad_helper, "#!/bin/sh\necho 'no solid shapes in file' >&2\nexit 1\n").unwrap();
        fs::set_permissions(&bad_helper, fs::Permissions::from_mode(0o755)).unwrap();

        let bad_out = tmp.path().join("cache/bad.stl");
        let err = convert_step_with(&bad_helper, &step_in, &bad_out, None, Duration::from_secs(5))
            .unwrap_err();
        assert_eq!(err, "Couldn't convert the STEP file: no solid shapes in file");
        assert!(!bad_out.exists());
    }

    #[cfg(unix)]
    #[test]
    fn convert_step_with_kills_sleeping_helper_on_timeout() {
        use std::os::unix::fs::PermissionsExt;

        let tmp = tempfile::tempdir().unwrap();
        let step_in = tmp.path().join("slow.step");
        let stl_out = tmp.path().join("cache/slow.stl");
        fs::write(&step_in, b"ISO-10303-21;").unwrap();

        let slow_helper = tmp.path().join("spoolbook-step-slow");
        fs::write(&slow_helper, "#!/bin/sh\nexec sleep 30\n").unwrap();
        fs::set_permissions(&slow_helper, fs::Permissions::from_mode(0o755)).unwrap();

        let started = Instant::now();
        let err = convert_step_with(&slow_helper, &step_in, &stl_out, None, Duration::from_millis(150))
            .unwrap_err();
        assert!(started.elapsed() < Duration::from_secs(5), "timeout should kill helper quickly");
        assert!(err.starts_with("Couldn't convert the STEP file:"), "{err}");
        assert!(!stl_out.exists());
        let leftovers = fs::read_dir(stl_out.parent().unwrap()).unwrap().count();
        assert_eq!(leftovers, 0, "temp file should be cleaned up on timeout");
    }

    #[test]
    fn stl_from_3mf_writes_valid_binary_stl_with_transforms() {
        let stl = stl_from_3mf(&fixture_3mf()).unwrap();
        // 80-byte header + 4-byte count + 2 * 50-byte triangles = 184 bytes.
        assert_eq!(stl.len(), 84 + 2 * 50);
        assert!(stl[..80].starts_with(b"SpoolBook STEP mesh"));
        let count = u32::from_le_bytes(stl[80..84].try_into().unwrap());
        assert_eq!(count, 2);
        // Round-trip through pictures::read_stl and verify transform (x + 15, y + 20).
        let tris = crate::pictures::read_stl(&stl);
        assert_eq!(tris.len(), 2);
        assert_eq!(tris[0][0], [15.0, 20.0, 0.0]);
        assert_eq!(tris[0][1], [25.0, 20.0, 0.0]);
        assert_eq!(tris[0][2], [15.0, 30.0, 0.0]);

        // Empty 3mf fails cleanly.
        let empty = spoolbook_slicers::project::zip_deflated(&[(
            "3D/3dmodel.model",
            b"<model><resources></resources><build></build></model>",
        )]);
        assert!(stl_from_3mf(&empty).is_err());
    }

    #[test]
    fn cache_reuses_same_hash_and_prunes_old_hash_on_change() {
        let tmp = tempfile::tempdir().unwrap();
        let model_dir = tmp.path().join("model");
        let step_file = model_dir.join("source/bracket.step");
        fs::create_dir_all(step_file.parent().unwrap()).unwrap();
        fs::write(&step_file, b"ISO-10303-21; v1").unwrap();

        let stl_bytes = stl_from_3mf(&fixture_3mf()).unwrap();
        let mut calls = 0usize;

        // First conversion writes cache.
        let (p1, changed1) = resolve_cached_mesh(&model_dir, &step_file, "source/bracket.step", false, |_| {
            calls += 1;
            Ok(stl_bytes.clone())
        })
        .unwrap();
        assert_eq!(calls, 1);
        assert!(!changed1);
        assert!(p1.is_file());

        // Second call with same hash reuses cache without invoking converter.
        let (p2, changed2) = resolve_cached_mesh(&model_dir, &step_file, "source/bracket.step", false, |_| {
            calls += 1;
            Ok(stl_bytes.clone())
        })
        .unwrap();
        assert_eq!(calls, 1);
        assert!(!changed2);
        assert_eq!(p1, p2);

        // Unrelated STEP part's cache should not be touched when bracket.step changes.
        let other_step = model_dir.join("source/lid.step");
        fs::write(&other_step, b"ISO-10303-21; lid").unwrap();
        let (other_p, _) = resolve_cached_mesh(&model_dir, &other_step, "source/lid.step", false, |_| {
            Ok(stl_bytes.clone())
        })
        .unwrap();
        assert!(other_p.is_file());

        // Modify bracket.step -> new hash, old cache + sidecar removed, rebuilt_at populated.
        fs::write(&step_file, b"ISO-10303-21; v2 updated").unwrap();
        let (p3, changed3) = resolve_cached_mesh(&model_dir, &step_file, "source/bracket.step", false, |_| {
            calls += 1;
            Ok(stl_bytes.clone())
        })
        .unwrap();
        assert_eq!(calls, 2);
        assert!(changed3);
        assert_ne!(p1, p3);
        assert!(p3.is_file());
        assert!(!p1.exists(), "old cached STL should be removed");
        assert!(other_p.is_file(), "other part's cached STL should remain");

        let sc_path = p3.with_extension("json");
        let sc: StepSidecar = serde_json::from_slice(&fs::read(sc_path).unwrap()).unwrap();
        assert_eq!(sc.source, "source/bracket.step");
        assert!(sc.rebuilt_at.is_some());

        // Force rebuild invokes converter even when hash is unchanged.
        let (p4, changed4) = resolve_cached_mesh(&model_dir, &step_file, "source/bracket.step", true, |_| {
            calls += 1;
            Ok(stl_bytes.clone())
        })
        .unwrap();
        assert_eq!(calls, 3);
        assert!(!changed4);
        assert_eq!(p3, p4);
    }
}
