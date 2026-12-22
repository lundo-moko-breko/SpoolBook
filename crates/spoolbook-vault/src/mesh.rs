//! Triangles out of model files, for the 3D viewer and drawn covers: STL
//! (binary or text) and 3MF, including the slicers' projects whose objects
//! sit in `3D/Objects/*.model` and are placed by components and build items.

use std::collections::HashMap;
use std::io::Read;
use std::path::Path;

pub type Tri = [[f32; 3]; 3];

/// A 3MF transform: 3×4, column-major as the spec writes it
/// (`m00 m01 m02 m10 m11 m12 m20 m21 m22 m30 m31 m32`).
type Xf = [f32; 12];
const IDENT: Xf = [1., 0., 0., 0., 1., 0., 0., 0., 1., 0., 0., 0.];

fn xf_parse(s: &str) -> Xf {
    let v: Vec<f32> = s
        .split_whitespace()
        .filter_map(|x| x.parse().ok())
        .collect();
    if v.len() == 12 {
        v.try_into().unwrap_or(IDENT)
    } else {
        IDENT
    }
}

fn apply(m: &Xf, p: [f32; 3]) -> [f32; 3] {
    [
        p[0] * m[0] + p[1] * m[3] + p[2] * m[6] + m[9],
        p[0] * m[1] + p[1] * m[4] + p[2] * m[7] + m[10],
        p[0] * m[2] + p[1] * m[5] + p[2] * m[8] + m[11],
    ]
}

/// `a` then `b` (a point goes through `a` first).
fn then(a: &Xf, b: &Xf) -> Xf {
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

fn attr<'a>(tag: &'a str, name: &str) -> Option<&'a str> {
    let key = format!(" {name}=\"");
    let i = tag.find(&key)? + key.len();
    let j = tag[i..].find('"')? + i;
    Some(&tag[i..j])
}

enum Obj {
    Mesh(Vec<[f32; 3]>, Vec<[u32; 3]>),
    /// (file, object id, transform)
    Parts(Vec<(String, String, Xf)>),
}

fn parse_model(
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
        let body = &chunk[..chunk.find("</object>").unwrap_or(chunk.len())];
        if body.contains("<mesh") {
            let mut verts = Vec::new();
            for v in body.split("<vertex ").skip(1) {
                let t = format!(" {}", &v[..v.find("/>").unwrap_or(v.len())]);
                let n = |k| attr(&t, k).and_then(|x| x.parse::<f32>().ok());
                if let (Some(x), Some(y), Some(z)) = (n("x"), n("y"), n("z")) {
                    verts.push([x, y, z]);
                }
            }
            let mut tris = Vec::new();
            for v in body.split("<triangle ").skip(1) {
                let t = format!(" {}", &v[..v.find("/>").unwrap_or(v.len())]);
                let n = |k| attr(&t, k).and_then(|x| x.parse::<u32>().ok());
                if let (Some(a), Some(b), Some(c)) = (n("v1"), n("v2"), n("v3")) {
                    if (a.max(b).max(c) as usize) < verts.len() {
                        tris.push([a, b, c]);
                    }
                }
            }
            out.insert((file.to_string(), id.to_string()), Obj::Mesh(verts, tris));
        } else if body.contains("<component ") {
            let mut parts = Vec::new();
            for c in body.split("<component ").skip(1) {
                let t = format!(" {}", &c[..c.find("/>").unwrap_or(c.len())]);
                let Some(oid) = attr(&t, "objectid") else {
                    continue;
                };
                let path = attr(&t, "p:path")
                    .map(|p| p.trim_start_matches('/').to_string())
                    .unwrap_or_else(|| file.to_string());
                parts.push((
                    path,
                    oid.to_string(),
                    attr(&t, "transform").map(xf_parse).unwrap_or(IDENT),
                ));
            }
            out.insert((file.to_string(), id.to_string()), Obj::Parts(parts));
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
                let path = attr(&t, "p:path")
                    .map(|p| p.trim_start_matches('/').to_string())
                    .unwrap_or_else(|| file.to_string());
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
        Some(Obj::Mesh(v, t)) => {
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
        Some(Obj::Parts(parts)) => {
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
    read_3mf_archive(&mut z, cap)
}

/// The printable triangles of a `.3mf` as placed on the plate(s).
pub fn read_3mf(path: &Path, cap: usize) -> Result<Vec<Tri>, String> {
    let file = std::fs::File::open(path).map_err(|e| e.to_string())?;
    let mut z =
        zip::ZipArchive::new(file).map_err(|_| "That .3mf couldn't be read.".to_string())?;
    read_3mf_archive(&mut z, cap)
}

fn read_3mf_archive<R: Read + std::io::Seek>(
    z: &mut zip::ZipArchive<R>,
    cap: usize,
) -> Result<Vec<Tri>, String> {
    let names: Vec<String> = z
        .file_names()
        .filter(|n| n.to_ascii_lowercase().ends_with(".model"))
        .map(str::to_string)
        .collect();
    let mut objs = HashMap::new();
    let mut items = Vec::new();
    for n in &names {
        let mut s = String::new();
        let Ok(f) = z.by_name(n) else { continue };
        if f.take(1 << 30).read_to_string(&mut s).is_err() {
            continue;
        }
        let its = parse_model(n, &s, &mut objs);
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

/// Triangles of an STL or 3MF file, at most `cap` (big models are thinned:
/// every n-th triangle, enough to look at).
pub fn read_any(path: &Path, cap: usize) -> Result<(Vec<Tri>, bool), String> {
    let lower = path.to_string_lossy().to_ascii_lowercase();
    let mut tris = if lower.ends_with(".stl") {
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
    let thinned = tris.len() > cap;
    if thinned {
        let step = tris.len().div_ceil(cap);
        tris = tris.into_iter().step_by(step).collect();
    }
    Ok((tris, thinned))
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
