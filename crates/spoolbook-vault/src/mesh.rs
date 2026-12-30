//! Triangles out of model files, for the 3D viewer and drawn covers: STL
//! (binary or text) and 3MF, including the slicers' projects whose objects
//! sit in `3D/Objects/*.model` and are placed by components and build items.

use std::collections::{HashMap, HashSet};
use std::io::Read;
use std::path::Path;

pub type Tri = [[f32; 3]; 3];

/// A 3MF transform: 3×4, column-major as the spec writes it
/// (`m00 m01 m02 m10 m11 m12 m20 m21 m22 m30 m31 m32`).
pub(crate) type Xf = [f32; 12];
pub(crate) const IDENT: Xf = [1., 0., 0., 0., 1., 0., 0., 0., 1., 0., 0., 0.];

/// Shared zip safety limits for `.3mf` archives.
pub(crate) const MAX_ZIP_ENTRIES: usize = 10_000;
pub(crate) const MAX_ZIP_ENTRY_BYTES: u64 = 256 << 20;
pub(crate) const MAX_ZIP_TOTAL_BYTES: u64 = 1 << 30;

/// Normalizes a zip entry name and rejects absolute paths or `..` traversal.
pub(crate) fn safe_zip_entry_name(raw: &str) -> Option<String> {
    if raw.is_empty() || raw.starts_with('/') || raw.starts_with('\\') {
        return None;
    }
    if raw.as_bytes().get(1) == Some(&b':') {
        return None;
    }
    let norm = raw.replace('\\', "/");
    let mut parts = Vec::new();
    for seg in norm.split('/') {
        if seg.is_empty() || seg == "." {
            continue;
        }
        if seg == ".." {
            return None;
        }
        parts.push(seg);
    }
    if parts.is_empty() {
        None
    } else {
        Some(parts.join("/"))
    }
}

/// Reads selected entries from a `.3mf` zip archive while enforcing safety limits:
/// refuses archives with more than `MAX_ZIP_ENTRIES` entries, skips entries with
/// `..` or absolute paths, skips entries exceeding `MAX_ZIP_ENTRY_BYTES`
/// uncompressed, and stops reading once `MAX_ZIP_TOTAL_BYTES` have been read.
pub(crate) fn read_zip_entries_filtered<F>(
    path: &Path,
    want: F,
) -> Result<Vec<(String, Vec<u8>)>, String>
where
    F: FnMut(&str) -> bool,
{
    let file = std::fs::File::open(path).map_err(|e| e.to_string())?;
    let mut z =
        zip::ZipArchive::new(file).map_err(|_| "That .3mf couldn't be read.".to_string())?;
    read_zip_entries_from_archive(&mut z, want)
}

fn read_zip_entries_from_archive<R, F>(
    z: &mut zip::ZipArchive<R>,
    mut want: F,
) -> Result<Vec<(String, Vec<u8>)>, String>
where
    R: Read + std::io::Seek,
    F: FnMut(&str) -> bool,
{
    if z.len() > MAX_ZIP_ENTRIES {
        return Err(format!(
            "That .3mf has too many entries (more than {MAX_ZIP_ENTRIES})."
        ));
    }
    let mut out = Vec::new();
    let mut total_read: u64 = 0;
    for i in 0..z.len() {
        if total_read >= MAX_ZIP_TOTAL_BYTES {
            break;
        }
        let Ok(f) = z.by_index(i) else { continue };
        if f.is_dir() {
            continue;
        }
        let Some(clean) = f.name().ok().and_then(|n| safe_zip_entry_name(&n)) else {
            continue;
        };
        if f.enclosed_name().is_none() {
            continue;
        }
        if !want(&clean) {
            continue;
        }
        if f.size() > MAX_ZIP_ENTRY_BYTES {
            continue;
        }
        let mut buf = Vec::new();
        if f.take(MAX_ZIP_ENTRY_BYTES + 1).read_to_end(&mut buf).is_err() {
            continue;
        }
        if buf.len() as u64 > MAX_ZIP_ENTRY_BYTES {
            continue;
        }
        if total_read.saturating_add(buf.len() as u64) > MAX_ZIP_TOTAL_BYTES {
            break;
        }
        total_read += buf.len() as u64;
        out.push((clean, buf));
    }
    Ok(out)
}

pub(crate) fn xf_parse(s: &str) -> Xf {
    let v: Vec<f32> = s
        .split_whitespace()
        .filter_map(|x| x.parse::<f32>().ok().filter(|n| n.is_finite()))
        .collect();
    if v.len() == 12 {
        v.try_into().unwrap_or(IDENT)
    } else {
        IDENT
    }
}

pub(crate) fn apply(m: &Xf, p: [f32; 3]) -> [f32; 3] {
    [
        p[0] * m[0] + p[1] * m[3] + p[2] * m[6] + m[9],
        p[0] * m[1] + p[1] * m[4] + p[2] * m[7] + m[10],
        p[0] * m[2] + p[1] * m[5] + p[2] * m[8] + m[11],
    ]
}

/// `a` then `b` (a point goes through `a` first).
pub(crate) fn then(a: &Xf, b: &Xf) -> Xf {
    let c = |p: [f32; 3]| apply(b, p);
    let o = c(apply(a, [0., 0., 0.]));
    let x = c(apply(a, [1., 0., 0.]));
    let y = c(apply(a, [0., 1., 0.]));
    let z = c(apply(a, [0., 0., 1.]));
    [
        x[0] - o[0],
        x[1] - o[1],
        x[2] - o[2],
        y[0] - o[0],
        y[1] - o[1],
        y[2] - o[2],
        z[0] - o[0],
        z[1] - o[1],
        z[2] - o[2],
        o[0],
        o[1],
        o[2],
    ]
}

pub(crate) fn attr<'a>(tag: &'a str, name: &str) -> Option<&'a str> {
    let key = format!(" {name}=\"");
    let i = tag.find(&key)? + key.len();
    let j = tag[i..].find('"')? + i;
    Some(&tag[i..j])
}

pub(crate) enum Obj {
    Mesh {
        verts: Vec<[f32; 3]>,
        tris: Vec<[u32; 3]>,
        tri_paint: Vec<(usize, String)>,
        name: Option<String>,
        pid: Option<String>,
        pindex: Option<u32>,
        tri_mat: Option<(String, u32)>,
    },
    /// (file, object id, transform)
    Parts {
        parts: Vec<(String, String, Xf)>,
        name: Option<String>,
    },
}

pub(crate) fn parse_model(
    file: &str,
    text: &str,
    out: &mut HashMap<(String, String), Obj>,
) -> Vec<(String, String, Xf)> {
    for chunk in text.split("<object ").skip(1) {
        let head_end = chunk.find('>').unwrap_or(0);
        let head = format!(" {}", &chunk[..head_end]);
        let Some(id) = attr(&head, "id") else {
            continue;
        };
        let name = attr(&head, "name").map(str::to_string);
        let pid = attr(&head, "pid").map(str::to_string);
        let pindex = attr(&head, "pindex").and_then(|s| s.parse::<u32>().ok());
        let body = &chunk[..chunk.find("</object>").unwrap_or(chunk.len())];
        if body.contains("<mesh") {
            let mut verts = Vec::new();
            for v in body.split("<vertex ").skip(1) {
                let t = format!(" {}", &v[..v.find("/>").unwrap_or(v.len())]);
                let n = |k| attr(&t, k).and_then(|x| x.parse::<f32>().ok()).filter(|x| x.is_finite());
                if let (Some(x), Some(y), Some(z)) = (n("x"), n("y"), n("z")) {
                    verts.push([x, y, z]);
                }
            }
            let mut tris = Vec::new();
            let mut tri_paint: Vec<(usize, String)> = Vec::new();
            let mut tri_mat: Option<(String, u32)> = None;
            for v in body.split("<triangle ").skip(1) {
                let t = format!(" {}", &v[..v.find("/>").unwrap_or(v.len())]);
                let n = |k| attr(&t, k).and_then(|x| x.parse::<u32>().ok());
                if let (Some(a), Some(b), Some(c)) = (n("v1"), n("v2"), n("v3")) {
                    if (a.max(b).max(c) as usize) < verts.len() {
                        if tri_mat.is_none() {
                            if let (Some(tp), Some(p1)) = (attr(&t, "pid"), n("p1")) {
                                tri_mat = Some((tp.to_string(), p1));
                            }
                        }
                        if let Some(paint) = attr(&t, "paint_color")
                            .or_else(|| attr(&t, "slic3rpe:mmu_segmentation"))
                            .filter(|s| !s.trim().is_empty())
                        {
                            tri_paint.push((tris.len(), paint.to_string()));
                        }
                        tris.push([a, b, c]);
                    }
                }
            }
            out.insert(
                (file.to_string(), id.to_string()),
                Obj::Mesh {
                    verts,
                    tris,
                    tri_paint,
                    name,
                    pid,
                    pindex,
                    tri_mat,
                },
            );
        } else if body.contains("<component ") {
            let mut parts = Vec::new();
            for c in body.split("<component ").skip(1) {
                let t = format!(" {}", &c[..c.find("/>").unwrap_or(c.len())]);
                let Some(oid) = attr(&t, "objectid") else {
                    continue;
                };
                let raw_path = attr(&t, "p:path").map(|p| p.trim_start_matches('/'));
                let path = match raw_path {
                    Some(p) => match safe_zip_entry_name(p) {
                        Some(clean) => clean,
                        None => continue,
                    },
                    None => file.to_string(),
                };
                parts.push((
                    path,
                    oid.to_string(),
                    attr(&t, "transform").map(xf_parse).unwrap_or(IDENT),
                ));
            }
            out.insert(
                (file.to_string(), id.to_string()),
                Obj::Parts { parts, name },
            );
        }
    }
    let mut items = Vec::new();
    if let Some(b) = text.find("<build") {
        for it in text[b..].split("<item ").skip(1) {
            let t = format!(
                " {}",
                &it[..it.find("/>").or_else(|| it.find('>')).unwrap_or(it.len())]
            );
            if attr(&t, "printable") == Some("0") {
                continue;
            }
            if let Some(oid) = attr(&t, "objectid") {
                let raw_path = attr(&t, "p:path").map(|p| p.trim_start_matches('/'));
                let path = match raw_path {
                    Some(p) => match safe_zip_entry_name(p) {
                        Some(clean) => clean,
                        None => continue,
                    },
                    None => file.to_string(),
                };
                items.push((
                    path,
                    oid.to_string(),
                    attr(&t, "transform").map(xf_parse).unwrap_or(IDENT),
                ));
            }
        }
    }
    items
}

/// Fewest and most cells along the longest side when a mesh is simplified.
const GRID_MIN: u32 = 2;
const GRID_MAX: u32 = 8192;

/// Merges corners that share a cell of a grid until the mesh fits `cap`, so the
/// surface stays closed instead of losing triangles all over. Returns the new
/// triangles and, for each, the index of the triangle it came from (its color).
/// `None` when a grid can't help: the caller then leaves triangles out.
pub(crate) fn merge_corners(tris: &[Tri], cap: usize) -> Option<(Vec<Tri>, Vec<u32>)> {
    let (mut lo, mut hi) = ([f32::INFINITY; 3], [f32::NEG_INFINITY; 3]);
    for p in tris.iter().flatten() {
        for k in 0..3 {
            if !p[k].is_finite() {
                return None;
            }
            lo[k] = lo[k].min(p[k]);
            hi[k] = hi[k].max(p[k]);
        }
    }
    let side = (0..3).map(|k| hi[k] - lo[k]).fold(0.0f32, f32::max);
    if !side.is_finite() || side <= 0.0 {
        return None;
    }
    let cell = |p: &[f32; 3], grid: u32| -> u64 {
        let f = grid as f32 / side;
        (0..3).fold(0u64, |key, k| (key << 16) | u64::from((((p[k] - lo[k]) * f) as u32).min(grid)))
    };
    let corners = |t: &Tri, grid: u32| {
        let c = [cell(&t[0], grid), cell(&t[1], grid), cell(&t[2], grid)];
        (c[0] != c[1] && c[1] != c[2] && c[2] != c[0]).then_some(c)
    };
    // The finest grid that fits. Stops counting as soon as one is too fine.
    let fits = |grid: u32| {
        let mut n = 0usize;
        tris.iter().all(|t| {
            n += usize::from(corners(t, grid).is_some());
            n <= cap
        })
    };
    let (mut good, mut bad) = (GRID_MIN, GRID_MAX + 1);
    if !fits(good) {
        return None;
    }
    while bad - good > 1 {
        let mid = good + (bad - good) / 2;
        if fits(mid) {
            good = mid;
        } else {
            bad = mid;
        }
    }

    // Each cell's corner goes to the middle of the corners that fell in it.
    let mut middle: HashMap<u64, ([f64; 3], u32)> = HashMap::new();
    let mut kept: Vec<([u64; 3], u32)> = Vec::new();
    let mut seen: HashSet<[u64; 3]> = HashSet::new();
    for (i, t) in tris.iter().enumerate() {
        let Some(mut c) = corners(t, good) else { continue };
        for (p, key) in t.iter().zip(c) {
            let m = middle.entry(key).or_default();
            for k in 0..3 {
                m.0[k] += f64::from(p[k]);
            }
            m.1 += 1;
        }
        // Same corners in the same direction: one triangle is enough.
        let first = (0..3).min_by_key(|&k| c[k]).unwrap_or(0);
        c.rotate_left(first);
        if seen.insert(c) {
            kept.push((c, i as u32));
        }
    }
    let at = |key: &u64| {
        let (sum, n) = middle[key];
        [0, 1, 2].map(|k| (sum[k] / f64::from(n)) as f32)
    };
    let out: Vec<Tri> = kept.iter().map(|(c, _)| [at(&c[0]), at(&c[1]), at(&c[2])]).collect();
    // Hardly anything left: a mesh of loose or identical triangles.
    if out.len() < cap / 10 || out.is_empty() {
        return None;
    }
    Some((out, kept.into_iter().map(|(_, i)| i).collect()))
}

/// Brings a mesh down to at most `cap` triangles.
pub(crate) fn thin_tris(tris: Vec<Tri>, cap: usize) -> (Vec<Tri>, bool) {
    let (tris, _, thinned) = thin_tris_with_colors(tris, None, cap);
    (tris, thinned)
}

/// Brings a mesh down to at most `cap` triangles, each with its own color.
/// Corners are merged so the surface stays whole; only where that can't work
/// is every n-th triangle kept instead.
pub(crate) fn thin_tris_with_colors(
    tris: Vec<Tri>,
    colors: Option<Vec<u8>>,
    cap: usize,
) -> (Vec<Tri>, Option<Vec<u8>>, bool) {
    if cap == 0 || tris.len() <= cap {
        return (tris, colors, false);
    }
    if let Some((merged, from)) = merge_corners(&tris, cap) {
        let colors = colors.map(|c| from.iter().map(|&i| c[i as usize]).collect());
        return (merged, colors, true);
    }
    let step = tris.len().div_ceil(cap);
    let colors = colors.map(|c| c.into_iter().step_by(step).collect());
    (tris.into_iter().step_by(step).collect(), colors, true)
}

fn emit(
    objs: &HashMap<(String, String), Obj>,
    key: &(String, String),
    m: &Xf,
    out: &mut Vec<Tri>,
    depth: u32,
    cap: usize,
) {
    if depth > 8 || out.len() >= cap {
        return;
    }
    match objs.get(key) {
        Some(Obj::Mesh { verts: v, tris: t, .. }) => {
            for tri in t {
                if out.len() >= cap {
                    return;
                }
                out.push([
                    apply(m, v[tri[0] as usize]),
                    apply(m, v[tri[1] as usize]),
                    apply(m, v[tri[2] as usize]),
                ]);
            }
        }
        Some(Obj::Parts { parts, .. }) => {
            for (f, id, x) in parts {
                emit(
                    objs,
                    &(f.clone(), id.clone()),
                    &then(x, m),
                    out,
                    depth + 1,
                    cap,
                );
            }
        }
        None => {}
    }
}

/// The printable triangles of a `.3mf` from bytes, as placed on the plate(s).
pub fn read_3mf_bytes(bytes: &[u8], cap: usize) -> Result<Vec<Tri>, String> {
    let cursor = std::io::Cursor::new(bytes);
    let mut z =
        zip::ZipArchive::new(cursor).map_err(|_| "That .3mf couldn't be read.".to_string())?;
    let entries =
        read_zip_entries_from_archive(&mut z, |n| n.to_ascii_lowercase().ends_with(".model"))?;
    tris_from_model_entries(&entries, cap)
}

/// The printable triangles of a `.3mf` as placed on the plate(s).
pub fn read_3mf(path: &Path, cap: usize) -> Result<Vec<Tri>, String> {
    let entries = read_zip_entries_filtered(path, |n| n.to_ascii_lowercase().ends_with(".model"))?;
    tris_from_model_entries(&entries, cap)
}

fn tris_from_model_entries(entries: &[(String, Vec<u8>)], cap: usize) -> Result<Vec<Tri>, String> {
    let mut objs = HashMap::new();
    let mut items = Vec::new();
    for (n, bytes) in entries {
        let Ok(s) = std::str::from_utf8(bytes) else {
            continue;
        };
        let its = parse_model(n, s, &mut objs);
        if n.eq_ignore_ascii_case("3D/3dmodel.model") {
            items = its;
        }
    }
    let mut out = Vec::new();
    for (f, id, x) in &items {
        emit(&objs, &(f.clone(), id.clone()), x, &mut out, 0, cap);
    }
    if out.is_empty() {
        return Err("No printable objects found in that .3mf.".into());
    }
    Ok(out)
}

/// Triangles of an STL or 3MF file, at most `cap` (big models are
/// simplified, enough to look at).
pub fn read_any(path: &Path, cap: usize) -> Result<(Vec<Tri>, bool), String> {
    let lower = path.to_string_lossy().to_ascii_lowercase();
    let tris = if lower.ends_with(".stl") {
        crate::pictures::read_stl(&std::fs::read(path).map_err(|e| e.to_string())?)
    } else if lower.ends_with(".3mf") {
        read_3mf(path, cap * 4)?
    } else if lower.ends_with(".obj") {
        read_obj(&std::fs::read_to_string(path).map_err(|e| e.to_string())?)
    } else {
        return Err(
            "SpoolBook can show STL, OBJ and 3MF files. STEP needs a CAD program for now.".into(),
        );
    };
    if tris.is_empty() {
        return Err("No triangles found in that file.".into());
    }
    Ok(thin_tris(tris, cap))
}

/// A Wavefront OBJ's faces (fans for polygons).
pub fn read_obj(text: &str) -> Vec<Tri> {
    let mut v: Vec<[f32; 3]> = Vec::new();
    let mut out = Vec::new();
    for line in text.lines() {
        let mut it = line.split_whitespace();
        match it.next() {
            Some("v") => {
                let p: Vec<f32> = it.take(3).filter_map(|x| x.parse().ok()).collect();
                if p.len() == 3 {
                    v.push([p[0], p[1], p[2]]);
                }
            }
            Some("f") => {
                let idx: Vec<usize> = it
                    .filter_map(|x| x.split('/').next()?.parse::<i64>().ok())
                    .filter_map(|i| {
                        if i > 0 {
                            Some(i as usize - 1)
                        } else if i < 0 {
                            v.len().checked_sub((-i) as usize)
                        } else {
                            None
                        }
                    })
                    .collect();
                for k in 1..idx.len().saturating_sub(1) {
                    if let (Some(a), Some(b), Some(c)) =
                        (v.get(idx[0]), v.get(idx[k]), v.get(idx[k + 1]))
                    {
                        out.push([*a, *b, *c]);
                    }
                }
            }
            _ => {}
        }
    }
    out
}

/// Flat little-endian f32s, nine per triangle, for the viewer.
pub fn to_bytes(tris: &[Tri]) -> Vec<u8> {
    let mut b = Vec::with_capacity(tris.len() * 36);
    for t in tris {
        for p in t {
            for c in p {
                b.extend_from_slice(&c.to_le_bytes());
            }
        }
    }
    b
}

/// Size of the model in mm (x, y, z).
pub fn size_of(tris: &[Tri]) -> [f32; 3] {
    let (mut lo, mut hi) = ([f32::MAX; 3], [f32::MIN; 3]);
    for t in tris {
        for p in t {
            for k in 0..3 {
                lo[k] = lo[k].min(p[k]);
                hi[k] = hi[k].max(p[k]);
            }
        }
    }
    [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn components_and_build_items_place_objects() {
        let obj = r#"<model><resources><object id="1" type="model"><mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="1" y="0" z="0"/><vertex x="0" y="1" z="0"/></vertices><triangles><triangle v1="0" v2="1" v3="2"/></triangles></mesh></object></resources></model>"#;
        let main = r#"<model><resources><object id="2" type="model"><components><component p:path="/3D/Objects/object_1.model" objectid="1" transform="1 0 0 0 1 0 0 0 1 10 0 0"/></components></object></resources><build><item objectid="2" transform="1 0 0 0 1 0 0 0 1 100 100 0" printable="1"/></build></model>"#;
        let tmp = tempfile::tempdir().unwrap();
        let p = tmp.path().join("a.3mf");
        std::fs::write(
            &p,
            spoolbook_slicers::project::zip_deflated(&[
                ("3D/3dmodel.model", main.as_bytes()),
                ("3D/Objects/object_1.model", obj.as_bytes()),
            ]),
        )
        .unwrap();
        let t = read_3mf(&p, 100).unwrap();
        assert_eq!(t.len(), 1);
        assert_eq!(t[0][1], [111.0, 100.0, 0.0]);
        assert_eq!(
            read_obj("v 0 0 0\nv 1 0 0\nv 1 1 0\nv 0 1 0\nf 1 2 3 4\n").len(),
            2
        );
        assert_eq!(size_of(&t), [1.0, 1.0, 0.0]);
    }
}

#[cfg(test)]
mod simplify_tests {
    use super::*;

    /// A ball of `2 * n * n` triangles, radius 10.
    fn ball(n: usize) -> Vec<Tri> {
        let at = |i: usize, j: usize| {
            let (u, v) = (i as f32 / n as f32 * std::f32::consts::TAU, j as f32 / n as f32 * std::f32::consts::PI);
            [10.0 * u.cos() * v.sin(), 10.0 * u.sin() * v.sin(), 10.0 * v.cos()]
        };
        (0..n * n)
            .flat_map(|k| {
                let (i, j) = (k / n, k % n);
                let q = [at(i, j), at(i, j + 1), at((i + 1) % n, j + 1), at((i + 1) % n, j)];
                [[q[0], q[1], q[2]], [q[0], q[2], q[3]]]
            })
            .collect()
    }

    fn area(tris: &[Tri]) -> f64 {
        tris.iter()
            .map(|t| {
                let e = |a: usize| [0, 1, 2].map(|k| f64::from(t[a][k] - t[0][k]));
                let (u, v) = (e(1), e(2));
                let c = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
                (c[0] * c[0] + c[1] * c[1] + c[2] * c[2]).sqrt() / 2.0
            })
            .sum()
    }

    #[test]
    fn a_big_mesh_keeps_its_surface_and_colors() {
        let full = ball(300);
        // The upper half has color 2, the lower half color 1.
        let colors: Vec<u8> = full.iter().map(|t| if t[0][2] > 0.0 { 2 } else { 1 }).collect();
        let (tris, colors, thinned) = thin_tris_with_colors(full.clone(), Some(colors), 9_000);
        let colors = colors.unwrap();
        assert!(thinned);
        assert!(tris.len() <= 9_000 && tris.len() > 4_500, "{}", tris.len());
        assert_eq!(tris.len(), colors.len());
        // Every 20th triangle would have kept 5%.
        assert!(area(&tris) > 0.97 * area(&full), "{} of {}", area(&tris), area(&full));
        for (t, c) in tris.iter().zip(&colors) {
            let z = (t[0][2] + t[1][2] + t[2][2]) / 3.0;
            assert!(z.abs() < 1.0 || (z > 0.0) == (*c == 2), "color {c} at height {z}");
        }
    }

    #[test]
    fn meshes_that_cannot_be_merged_still_fit() {
        let same = vec![[[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0]]; 100];
        assert_eq!(thin_tris(same, 30).0.len(), 25);
        let mut broken = ball(20);
        broken[3][1][0] = f32::NAN;
        assert!(thin_tris(broken, 100).0.len() <= 100);
        let point = vec![[[1.0f32; 3]; 3]; 50];
        assert!(thin_tris(point, 10).0.len() <= 10);
        assert_eq!(thin_tris(ball(10), 200), (ball(10), false));
    }
}
