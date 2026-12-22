//! Cached STL meshes converted from STEP/STP parts (STEP-a).
//!
//! Each STEP part is converted once per file sha256 into
//! `<model folder>/.spoolbook/parts/<sha256>.stl`, with a small
//! `<sha256>.json` sidecar tracking which part path produced it so older
//! cached meshes for the same part can be pruned when the STEP changes.

use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::mesh::{read_3mf_bytes, Tri};
use crate::{sha_file, Result};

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

/// Converts a `.3mf` (as exported by OrcaSlicer from a STEP file) into a
/// single binary STL containing all printable triangles with transforms applied.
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

    let mut old_shas = Vec::new();
    if let Ok(rd) = fs::read_dir(&parts_dir) {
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
    let hash_changed = !old_shas.is_empty();

    let mesh_path = cached_mesh_path(model_folder, sha256);
    write_atomic(&mesh_path, stl_bytes)?;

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

    Ok((mesh_path, hash_changed))
}

/// Resolves the cached STL for `step_file` (`rel_path` in the model).
/// Reuses the cached file when its sha256 matches and `!force`; otherwise
/// invokes `convert` to produce binary STL bytes, writes them atomically,
/// and prunes older cached hashes for `rel_path`.
/// Returns `(mesh_path, hash_changed)`.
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
    let (_, sha) = sha_file(step_file)?;
    let target = cached_mesh_path(model_folder, &sha);
    if !force && target.is_file() {
        return Ok((target, false));
    }
    let stl = convert(step_file)?;
    let now = spoolbook_core::library::now_rfc3339();
    write_cached_mesh(model_folder, rel_path, &sha, &stl, &now)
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
