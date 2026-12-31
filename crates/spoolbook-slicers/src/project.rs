//! Starter projects (spec, "Loaded slots in the slicer"): a `.3mf` with no
//! objects, only the printer, process and filament settings, so the slicer
//! opens a blank plate already set up for a printer and the spools in it.
//! The slicer's own settings files are never touched.

use serde_json::{Map, Value};

use crate::kept::{self, FileSetting};
use crate::settings_of;

/// A preset as a project carries it: its name, its settings in full, and how
/// it relates to the slicer's own preset, so the slicer can match it up
/// instead of treating it as a stranger.
#[derive(Clone, Debug, Default)]
pub struct Preset {
    pub name: String,
    pub settings: Map<String, Value>,
    /// The slicer's own (system) preset it's built on; empty when it is one.
    pub inherits: String,
    /// The settings that differ from `inherits` (or from the system preset of
    /// the same name). The slicer resets every other setting to its own value.
    pub different: Vec<String>,
}

impl Preset {
    /// A preset taken as it is: the slicer's own, unchanged.
    pub fn system(name: &str, settings: Map<String, Value>) -> Preset {
        Preset { name: name.into(), settings, ..Default::default() }
    }
}

/// One filament slot: its preset and its color.
pub struct Slot {
    pub preset: Preset,
    /// "#RRGGBB"
    pub color: String,
}

/// The slicer a project is for, as it marks its own projects.
#[derive(Clone, Debug)]
pub struct Target {
    /// The `Application` line: "OrcaSlicer-2.3.1", "BambuStudio-02.08.04.61",
    /// or "BambuStudio-2.0.0.7" for Anycubic Slicer Next, which keeps Bambu
    /// Studio's name with its own version.
    pub app: String,
    /// The mark Bambu Studio ("X-BBL", "02.08.04.61") and Anycubic Slicer Next
    /// ("X-ACNext", "2.0.0.7") put in `Metadata/slice_info.config`. Anycubic
    /// Slicer Next asks which printer to use for a project without its own.
    pub client: Option<(&'static str, String)>,
}

impl Target {
    /// The version as the project settings carry it ("02.08.04.61", "2.0.0.7").
    pub fn version(&self) -> &str {
        self.app.split_once('-').map(|(_, v)| v).unwrap_or("")
    }
}

/// The project settings a blank project opens with, laid out the way Orca and
/// Bambu Studio write them: the printer's and process's settings as they are,
/// each filament's settings as one entry per slot, and for every preset its
/// name, the slicer preset it inherits from (`inherits_group`: process, each
/// filament, printer) and the settings changed from it
/// (`different_settings_to_system`, same order). Without those last two the
/// slicer can't tell a project's printer is the one it already has, and asks
/// again or makes a copy named after the file.
pub fn project_config(printer: &Preset, process: &Preset, slots: &[Slot]) -> Map<String, Value> {
    let mut out = Map::new();
    for (k, v) in settings_of(&printer.settings).into_iter().chain(settings_of(&process.settings)) {
        // Which printers a preset suits is the preset's business, not the project's.
        if !k.starts_with("compatible_") && k != "description" {
            let v = point_text(&k, v);
            out.insert(k, v);
        }
    }
    // Except the process's own list, which the slicers keep under this name.
    if let Some(v) = process.settings.get("compatible_printers").filter(|v| v.as_array().is_some_and(|a| !a.is_empty())) {
        out.insert("print_compatible_printers".into(), v.clone());
    }
    // Which printers and processes a filament suits only matters for its own preset.
    // So does the note about it, and Bambu Studio refuses all of a project's settings
    // when `description` is a list.
    let per: Vec<Map<String, Value>> = slots
        .iter()
        .map(|s| settings_of(&s.preset.settings).into_iter().filter(|(k, _)| !k.starts_with("compatible_") && k != "filament_id" && k != "description").collect())
        .collect();
    let mut keys: Vec<&String> = per.iter().flat_map(|m| m.keys()).collect();
    keys.sort();
    keys.dedup();
    for k in keys {
        // A filament without this key borrows the first one that has it.
        let fallback = per.iter().find_map(|m| m.get(k)).map(first).unwrap_or(Value::String(String::new()));
        let list: Vec<Value> = per.iter().map(|m| m.get(k).map(first).unwrap_or_else(|| fallback.clone())).collect();
        out.insert(k.clone(), Value::Array(list));
    }
    let strs = |v: Vec<String>| Value::Array(v.into_iter().map(Value::String).collect());
    let joined = |p: &Preset| {
        let mut d = p.different.clone();
        d.sort();
        d.dedup();
        d.join(";")
    };
    out.insert("printer_settings_id".into(), Value::String(printer.name.clone()));
    out.insert("print_settings_id".into(), Value::String(process.name.clone()));
    out.insert("filament_settings_id".into(), strs(slots.iter().map(|s| s.preset.name.clone()).collect()));
    out.insert(
        "filament_ids".into(),
        strs(slots.iter().map(|s| s.preset.settings.get("filament_id").map(first).and_then(|v| v.as_str().map(str::to_string)).unwrap_or_default()).collect()),
    );
    out.insert("filament_colour".into(), strs(slots.iter().map(|s| norm_color(&s.color)).collect()));
    // Bambu Studio checks these cover every filament, and otherwise opens
    // only the shapes and keeps whatever printer was picked before.
    out.insert("filament_self_index".into(), strs((1..=slots.len()).map(|i| i.to_string()).collect()));
    let mut inherits = vec![process.inherits.clone()];
    inherits.extend(slots.iter().map(|s| s.preset.inherits.clone()));
    inherits.push(printer.inherits.clone());
    out.insert("inherits_group".into(), strs(inherits));
    let mut different = vec![joined(process)];
    different.extend(slots.iter().map(|s| joined(&s.preset)));
    different.push(joined(printer));
    out.insert("different_settings_to_system".into(), strs(different));
    out.insert("name".into(), Value::String("project_settings".into()));
    out.insert("from".into(), Value::String("project".into()));
    out
}

/// Settings that hold one point, which Orca and Bambu Studio write as "x,y".
/// Orca 2.5 refuses "0x0" in these and then drops every setting in the project,
/// so the printer, process and filaments all fall back to its defaults.
const POINT_KEYS: [&str; 4] = ["bed_mesh_min", "bed_mesh_max", "bed_mesh_probe_distance", "best_object_pos"];

fn point_text(key: &str, v: Value) -> Value {
    match v {
        Value::String(s) if POINT_KEYS.contains(&key) && !s.contains(',') && s.contains('x') => Value::String(s.replacen('x', ",", 1)),
        other => other,
    }
}

fn first(v: &Value) -> Value {
    match v {
        Value::Array(a) => a.first().cloned().unwrap_or(Value::String(String::new())),
        other => other.clone(),
    }
}

fn norm_color(c: &str) -> String {
    let h = c.trim().trim_start_matches('#');
    if h.len() == 6 && h.chars().all(|c| c.is_ascii_hexdigit()) {
        format!("#{}", h.to_ascii_uppercase())
    } else {
        "#808080".into()
    }
}

/// The `.3mf` itself: a blank plate with these project settings, marked as
/// the target slicer's own project so it opens as one.
pub fn starter_3mf(target: &Target, title: &str, config: &Map<String, Value>) -> Vec<u8> {
    test_3mf(target, title, config, &[])
}

fn xml_escape(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

pub(crate) fn crc32(data: &[u8]) -> u32 {
    let mut c = !0u32;
    for &b in data {
        c ^= b as u32;
        for _ in 0..8 {
            c = if c & 1 != 0 { (c >> 1) ^ 0xEDB8_8320 } else { c >> 1 };
        }
    }
    !c
}

/// A zip with every file stored as is (no compression): small, and readable by every slicer.
pub fn zip_store(files: &[(&str, &[u8])]) -> Vec<u8> {
    let mut out = Vec::new();
    let mut central = Vec::new();
    for (name, data) in files {
        let crc = crc32(data);
        let offset = out.len() as u32;
        let n = name.as_bytes();
        let size = data.len() as u32;
        // local header
        out.extend_from_slice(&0x0403_4b50u32.to_le_bytes());
        out.extend_from_slice(&20u16.to_le_bytes()); // version needed
        out.extend_from_slice(&0u16.to_le_bytes()); // flags
        out.extend_from_slice(&0u16.to_le_bytes()); // stored
        out.extend_from_slice(&0u16.to_le_bytes()); // time
        out.extend_from_slice(&0x21u16.to_le_bytes()); // date: 1980-01-01
        out.extend_from_slice(&crc.to_le_bytes());
        out.extend_from_slice(&size.to_le_bytes());
        out.extend_from_slice(&size.to_le_bytes());
        out.extend_from_slice(&(n.len() as u16).to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(n);
        out.extend_from_slice(data);
        // central directory entry
        central.extend_from_slice(&0x0201_4b50u32.to_le_bytes());
        central.extend_from_slice(&20u16.to_le_bytes()); // made by
        central.extend_from_slice(&20u16.to_le_bytes()); // needed
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0x21u16.to_le_bytes());
        central.extend_from_slice(&crc.to_le_bytes());
        central.extend_from_slice(&size.to_le_bytes());
        central.extend_from_slice(&size.to_le_bytes());
        central.extend_from_slice(&(n.len() as u16).to_le_bytes());
        central.extend_from_slice(&[0u8; 12]); // extra, comment, disk, internal attrs, external attrs (4)
        central.extend_from_slice(&offset.to_le_bytes());
        central.extend_from_slice(n);
    }
    let start = out.len() as u32;
    let len = central.len() as u32;
    out.extend_from_slice(&central);
    out.extend_from_slice(&0x0605_4b50u32.to_le_bytes());
    out.extend_from_slice(&[0u8; 4]); // disk numbers
    out.extend_from_slice(&(files.len() as u16).to_le_bytes());
    out.extend_from_slice(&(files.len() as u16).to_le_bytes());
    out.extend_from_slice(&len.to_le_bytes());
    out.extend_from_slice(&start.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn m(v: Value) -> Map<String, Value> {
        v.as_object().unwrap().clone()
    }

    #[test]
    fn one_entry_per_slot() {
        let printer = m(json!({ "name": "Bambu Lab A1 0.4 nozzle", "inherits": "fdm_bbl", "nozzle_diameter": ["0.4"], "printable_area": ["0x0", "256x0", "256x256", "0x256"], "bed_mesh_max": "0x0", "best_object_pos": "0.5x0.5" }));
        let process = m(json!({ "name": "0.20mm Standard @BBL A1", "layer_height": "0.2" }));
        let a = Slot {
            preset: Preset { name: "Inland PLA @BBL A1".into(), settings: m(json!({ "name": "x", "description": "A note", "nozzle_temperature": ["215"], "filament_flow_ratio": ["0.98"], "filament_id": "GFL99" })), inherits: "Generic PLA @BBL A1".into(), different: vec!["nozzle_temperature".into(), "filament_flow_ratio".into()] },
            color: "f3e325".into(),
        };
        let b = Slot { preset: Preset::system("SUNLU PETG @BBL A1", m(json!({ "nozzle_temperature": ["245"] }))), color: "#1b1b1b".into() };
        let c = project_config(&Preset::system("Bambu Lab A1 0.4 nozzle", printer), &Preset::system("0.20mm Standard @BBL A1", process), &[a, b]);
        assert_eq!(c["nozzle_temperature"], json!(["215", "245"]));
        // One point as Orca writes it; a list of points keeps its "x".
        assert_eq!((&c["bed_mesh_max"], &c["best_object_pos"]), (&json!("0,0"), &json!("0.5,0.5")));
        assert_eq!(c["printable_area"][1], "256x0");
        assert!(c.get("description").is_none());
        assert_eq!(c["filament_flow_ratio"], json!(["0.98", "0.98"]));
        assert_eq!(c["filament_colour"], json!(["#F3E325", "#1B1B1B"]));
        assert_eq!(c["filament_settings_id"], json!(["Inland PLA @BBL A1", "SUNLU PETG @BBL A1"]));
        assert_eq!(c["filament_ids"], json!(["GFL99", ""]));
        assert_eq!(c["filament_self_index"], json!(["1", "2"]));
        assert_eq!(c["inherits_group"], json!(["", "Generic PLA @BBL A1", "", ""]));
        assert_eq!(c["different_settings_to_system"], json!(["", "filament_flow_ratio;nozzle_temperature", "", ""]));
        assert_eq!(c["layer_height"], json!("0.2"));
        assert_eq!(c["printer_settings_id"], json!("Bambu Lab A1 0.4 nozzle"));
        assert!(!c.contains_key("inherits"));
    }

    #[test]
    fn zip_is_readable() {
        let z = starter_3mf(&Target { app: "OrcaSlicer-2.3.1".into(), client: None }, "Kobra", &Map::new());
        assert_eq!(&z[..4], b"PK\x03\x04");
        assert_eq!(&z[z.len() - 22..z.len() - 18], b"PK\x05\x06");
        assert_eq!(crc32(b"123456789"), 0xCBF4_3926);
        let s = String::from_utf8_lossy(&z);
        assert!(s.contains("<metadata name=\"OrcaSlicer\">2.3.1</metadata>"));
        assert!(s.contains("Metadata/project_settings.config"));
        assert!(!s.contains("slice_info"));
        let cfg: Map<String, Value> = serde_json::from_slice(&unzip(&z, "Metadata/project_settings.config").unwrap()).unwrap();
        assert_eq!(cfg["version"], json!("2.3.1"));
        // Anycubic Slicer Next: Bambu Studio's name with its own version, and its mark.
        let acn = Target { app: "BambuStudio-2.0.0.7".into(), client: Some(("X-ACNext", "2.0.0.7".into())) };
        let z = starter_3mf(&acn, "Kobra", &Map::new());
        let info = String::from_utf8(unzip(&z, "Metadata/slice_info.config").unwrap()).unwrap();
        assert!(info.contains(r#"key="X-ACNext-Client-Version" value="2.0.0.7""#));
        let model = String::from_utf8(unzip(&z, "3D/3dmodel.model").unwrap()).unwrap();
        assert!(model.contains("<metadata name=\"Application\">BambuStudio-2.0.0.7</metadata>"));
    }
}

// ---- calibration test projects ------------------------------------------------

/// One printable object: a name and a triangle mesh.
#[derive(Clone, Debug)]
pub struct Mesh {
    pub name: String,
    pub vertices: Vec<[f64; 3]>,
    pub triangles: Vec<[u32; 3]>,
}

/// An object in a test project, with its own settings (Orca's per-object
/// settings, e.g. `print_flow_ratio`).
pub struct TestObject {
    pub mesh: Mesh,
    pub settings: Vec<(String, String)>,
}

/// The largest file SpoolBook reads out of a project. Painted models with
/// millions of triangles pass 500 MB unzipped.
const MAX_UNZIPPED: u64 = 1 << 30;

/// One file out of a zip (stored or deflated). `None` when it isn't there,
/// is damaged or is too large: never part of a file.
pub fn unzip(bytes: &[u8], want: &str) -> Option<Vec<u8>> {
    unzip_up_to(bytes, want, MAX_UNZIPPED).ok()
}

/// Like [`unzip`], with the reason in words when the file can't be read whole.
fn unzip_whole(bytes: &[u8], want: &str) -> Result<Vec<u8>, String> {
    unzip_up_to(bytes, want, MAX_UNZIPPED)
}

fn unzip_up_to(bytes: &[u8], want: &str, max: u64) -> Result<Vec<u8>, String> {
    let damaged = || format!("Couldn't read {want} inside the project.");
    let (method, data, size) = zip_entry(bytes, want).ok_or_else(damaged)?;
    if size > max {
        return Err(format!(
            "This project is too large for SpoolBook: {want} is {:.1} GB unzipped, and the most it can read is {:.0} GB. Simplify the model in your slicer first.",
            size as f64 / (1u64 << 30) as f64,
            max as f64 / (1u64 << 30) as f64
        ));
    }
    let out = match method {
        0 => data.to_vec(),
        8 => {
            use std::io::Read;
            let mut out = Vec::with_capacity(size.min(64 << 20) as usize);
            // One byte more than it says shows a wrong size.
            flate2::read::DeflateDecoder::new(data).take(size + 1).read_to_end(&mut out).map_err(|_| damaged())?;
            out
        }
        _ => return Err(damaged()),
    };
    if out.len() as u64 != size {
        return Err(damaged());
    }
    Ok(out)
}

/// A file in a zip: how it's packed, its packed bytes and its real size.
fn zip_entry<'a>(bytes: &'a [u8], want: &str) -> Option<(u16, &'a [u8], u64)> {
    let u16_at = |i: usize| bytes.get(i..i + 2).map(|b| u16::from_le_bytes([b[0], b[1]]));
    let u32_at = |i: usize| bytes.get(i..i + 4).map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]]));
    // End of central directory: the last "PK\x05\x06".
    let end = (0..bytes.len().saturating_sub(21)).rev().take(70_000).find(|&i| u32_at(i) == Some(0x0605_4b50))?;
    let u64_at = |i: usize| bytes.get(i..i + 8).map(|b| u64::from_le_bytes(b.try_into().unwrap()));
    let mut count = u16_at(end + 10)? as usize;
    let mut at = u32_at(end + 16)? as usize;
    // Zip64: the real count and offset are in the zip64 end record.
    if (at == 0xFFFF_FFFF || count == 0xFFFF) && end >= 20 && u32_at(end - 20) == Some(0x0706_4b50) {
        let z = u64_at(end - 12)? as usize;
        if u32_at(z) == Some(0x0606_4b50) {
            count = u64_at(z + 32)? as usize;
            at = u64_at(z + 48)? as usize;
        }
    }
    for _ in 0..count.min(10_000) {
        if u32_at(at)? != 0x0201_4b50 {
            return None;
        }
        let method = u16_at(at + 10)?;
        let mut csize = u32_at(at + 20)? as u64;
        let mut usize_ = u32_at(at + 24)? as u64;
        let nlen = u16_at(at + 28)? as usize;
        let elen = u16_at(at + 30)? as usize;
        let clen = u16_at(at + 32)? as usize;
        let mut local = u32_at(at + 42)? as u64;
        // Zip64 (the slicers write it): the real sizes are in the extra field.
        let mut e = at + 46 + nlen;
        while e + 4 <= at + 46 + nlen + elen {
            let (id, len) = (u16_at(e)?, u16_at(e + 2)? as usize);
            if id == 1 {
                let mut f = e + 4;
                for v in [&mut usize_, &mut csize, &mut local] {
                    if *v == 0xFFFF_FFFF {
                        *v = u64_at(f)?;
                        f += 8;
                    }
                }
            }
            e += 4 + len;
        }
        let (csize, local) = (csize as usize, local as usize);
        let name = std::str::from_utf8(bytes.get(at + 46..at + 46 + nlen)?).ok()?;
        if name.eq_ignore_ascii_case(want) {
            let lnlen = u16_at(local + 26)? as usize;
            let lelen = u16_at(local + 28)? as usize;
            let start = local + 30 + lnlen + lelen;
            return Some((method, bytes.get(start..start.checked_add(csize)?)?, usize_));
        }
        at += 46 + nlen + elen + clen;
    }
    None
}

fn attr<'a>(tag: &'a str, name: &str) -> Option<&'a str> {
    let key = format!(" {name}=\"");
    let i = tag.find(&key)? + key.len();
    let j = tag[i..].find('"')? + i;
    Some(&tag[i..j])
}

/// The objects in a `.3mf` model with their meshes in place (objects whose
/// meshes are inline, like the slicers' calibration models).
pub fn read_meshes(model_3mf: &[u8]) -> Result<Vec<Mesh>, String> {
    let model = unzip(model_3mf, "3D/3dmodel.model").ok_or("The test model couldn't be read.")?;
    let text = String::from_utf8_lossy(&model);
    let mut out = Vec::new();
    for chunk in text.split("<object ").skip(1) {
        let head = &chunk[..chunk.find('>').unwrap_or(0)];
        let name = attr(&format!(" {head}"), "name").unwrap_or("object").to_string();
        let body = &chunk[..chunk.find("</object>").unwrap_or(chunk.len())];
        let mut vertices = Vec::new();
        for v in body.split("<vertex ").skip(1) {
            let t = format!(" {}", &v[..v.find("/>").unwrap_or(v.len())]);
            let n = |k| attr(&t, k).and_then(|x| x.parse::<f64>().ok());
            if let (Some(x), Some(y), Some(z)) = (n("x"), n("y"), n("z")) {
                vertices.push([x, y, z]);
            }
        }
        let mut triangles = Vec::new();
        for v in body.split("<triangle ").skip(1) {
            let t = format!(" {}", &v[..v.find("/>").unwrap_or(v.len())]);
            let n = |k| attr(&t, k).and_then(|x| x.parse::<u32>().ok());
            if let (Some(a), Some(b), Some(c)) = (n("v1"), n("v2"), n("v3")) {
                if (a.max(b).max(c) as usize) < vertices.len() {
                    triangles.push([a, b, c]);
                }
            }
        }
        if !triangles.is_empty() {
            out.push(Mesh { name: xml_unescape(&name), vertices, triangles });
        }
    }
    if out.is_empty() {
        return Err("The test model has no objects.".into());
    }
    Ok(out)
}

fn xml_unescape(s: &str) -> String {
    s.replace("&quot;", "\"").replace("&lt;", "<").replace("&gt;", ">").replace("&amp;", "&")
}

/// Scales every object (x and y by `xy`, z by `z`), sits them on the bed and
/// centers the group on `center`.
pub fn place(objects: &mut [TestObject], xy: f64, z: f64, center: [f64; 2]) {
    let mut lo = [f64::MAX; 3];
    let mut hi = [f64::MIN; 3];
    for o in objects.iter_mut() {
        for v in &mut o.mesh.vertices {
            *v = [v[0] * xy, v[1] * xy, v[2] * z];
            for i in 0..3 {
                lo[i] = lo[i].min(v[i]);
                hi[i] = hi[i].max(v[i]);
            }
        }
    }
    let dx = center[0] - (lo[0] + hi[0]) / 2.0;
    let dy = center[1] - (lo[1] + hi[1]) / 2.0;
    for o in objects.iter_mut() {
        for v in &mut o.mesh.vertices {
            *v = [v[0] + dx, v[1] + dy, v[2] - lo[2]];
        }
    }
}

/// The middle of the printable area ("0x0", "256x0", ...), or 128,128.
pub fn bed_center(printer: &Map<String, Value>) -> [f64; 2] {
    let pts: Vec<[f64; 2]> = printer
        .get("printable_area")
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(Value::as_str)
                .filter_map(|p| p.split_once('x'))
                .filter_map(|(x, y)| Some([x.trim().parse().ok()?, y.trim().parse().ok()?]))
                .collect()
        })
        .unwrap_or_default();
    if pts.is_empty() {
        return [128.0, 128.0];
    }
    let (minx, maxx) = pts.iter().fold((f64::MAX, f64::MIN), |(a, b), p| (a.min(p[0]), b.max(p[0])));
    let (miny, maxy) = pts.iter().fold((f64::MAX, f64::MIN), |(a, b), p| (a.min(p[1]), b.max(p[1])));
    [(minx + maxx) / 2.0, (miny + maxy) / 2.0]
}

/// The flow-rate test (Orca's Calibration › Flow rate): one block per flow
/// step, each printing at `print_flow_ratio` = 1 + step/100 of the filament's
/// flow ratio. The blocks' names say their step: "flowrate_m5" is -5.
/// Returns the objects and the process settings the test needs.
pub fn flow_test(meshes: Vec<Mesh>, nozzle: f64, first_layer: f64, orca: bool, center: [f64; 2]) -> (Vec<TestObject>, Vec<(String, String)>) {
    let layer = nozzle / 2.0;
    let first = first_layer.max(layer);
    // Orca prints 10 layers (2 bottom, 5 top, 3 infill); Bambu Studio 7.
    let target = first + if orca { 9.0 } else { 6.0 } * layer;
    let height = meshes.iter().flat_map(|m| m.vertices.iter().map(|v| v[2])).fold(f64::MIN, f64::max)
        - meshes.iter().flat_map(|m| m.vertices.iter().map(|v| v[2])).fold(f64::MAX, f64::min);
    let z = if height > 0.0 { target / height } else { 1.0 };
    let xy = if nozzle / 0.6 > 1.2 { nozzle / 0.6 } else { 1.0 };
    let width = format!("{:.2}", nozzle * 1.2);
    let mut objects: Vec<TestObject> = meshes
        .into_iter()
        .map(|mesh| {
            let step = mesh.name.strip_prefix("flowrate_").map(|s| s.replacen('m', "-", 1)).and_then(|s| s.parse::<f64>().ok()).unwrap_or(0.0);
            let mut settings: Vec<(String, String)> = vec![
                ("print_flow_ratio".into(), num(1.0 + step / 100.0)),
                ("wall_loops".into(), if orca { "1" } else { "3" }.into()),
                ("sparse_infill_density".into(), "35%".into()),
                ("bottom_shell_layers".into(), if orca { "2" } else { "1" }.into()),
                ("top_shell_layers".into(), "5".into()),
                ("detect_thin_wall".into(), "1".into()),
                ("sparse_infill_pattern".into(), "zig-zag".into()),
                ("top_surface_line_width".into(), width.clone()),
                ("internal_solid_infill_line_width".into(), width.clone()),
                ("top_surface_pattern".into(), "monotonic".into()),
                ("infill_direction".into(), "45".into()),
                ("ironing_type".into(), "no ironing".into()),
            ];
            if orca {
                settings.push(("only_one_wall_top".into(), "1".into()));
            }
            TestObject { mesh, settings }
        })
        .collect();
    // Lowest step first, so the plate reads in order.
    objects.sort_by(|a, b| step_of(&a.mesh.name).total_cmp(&step_of(&b.mesh.name)));
    place(&mut objects, xy, z, center);
    let process = vec![("layer_height".into(), num(layer)), ("initial_layer_print_height".into(), num(first)), ("reduce_crossing_wall".into(), "1".into())];
    (objects, process)
}

/// A number as the slicers write it: "1.05", "0.8", "1".
fn num(v: f64) -> String {
    let s = format!("{v:.4}");
    s.trim_end_matches('0').trim_end_matches('.').to_string()
}

fn step_of(name: &str) -> f64 {
    name.strip_prefix("flowrate_").map(|s| s.replacen('m', "-", 1)).and_then(|s| s.parse().ok()).unwrap_or(0.0)
}

/// Where an object sits on its build plate (0-based plate index, and center
/// on that plate's bed in mm, relative to the bed's corner).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct PlatePlacement {
    pub plate: usize,
    pub x: f64,
    pub y: f64,
}

fn fmt_coord(v: f64) -> String {
    let s = format!("{v:.6}");
    let s = s.trim_end_matches('0').trim_end_matches('.');
    if s == "-0" || s.is_empty() {
        "0".to_string()
    } else {
        s.to_string()
    }
}

/// A project with objects: the model, each object's own settings, and the
/// project settings, for the slicer named by `app` (see [`starter_3mf`]).
pub fn test_3mf(target: &Target, title: &str, config: &Map<String, Value>, objects: &[TestObject]) -> Vec<u8> {
    test_3mf_with_plates(target, title, config, objects, None)
}

/// Like [`test_3mf`], optionally placing objects onto numbered build plates
/// (`<plate>` blocks in `Metadata/model_settings.config` and 12-number
/// `transform`s on each `<item>`). When `plates` is `None`, the output is
/// byte-for-byte identical to [`test_3mf`].
pub fn test_3mf_with_plates(
    target: &Target,
    title: &str,
    config: &Map<String, Value>,
    objects: &[TestObject],
    plates: Option<&[PlatePlacement]>,
) -> Vec<u8> {
    use std::fmt::Write;
    let app = target.app.as_str();
    let orca = app.strip_prefix("OrcaSlicer-");
    let mut model = String::new();
    let _ = write!(
        model,
        r#"<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:BambuStudio="http://schemas.bambulab.com/package/2021">
 <metadata name="Application">{}</metadata>
 <metadata name="BambuStudio:3mfVersion">1</metadata>{}
 <metadata name="Title">{}</metadata>
 <resources>
"#,
        xml_escape(app),
        orca.map(|v| format!("\n <metadata name=\"OrcaSlicer\">{}</metadata>", xml_escape(v))).unwrap_or_default(),
        xml_escape(title)
    );
    let mut settings = String::from("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<config>\n");
    for (i, o) in objects.iter().enumerate() {
        let id = i + 1;
        let _ = writeln!(model, "  <object id=\"{id}\" name=\"{}\" type=\"model\">\n   <mesh>\n    <vertices>", xml_escape(&o.mesh.name));
        for v in &o.mesh.vertices {
            let _ = writeln!(model, "     <vertex x=\"{:.6}\" y=\"{:.6}\" z=\"{:.6}\"/>", v[0], v[1], v[2]);
        }
        model.push_str("    </vertices>\n    <triangles>\n");
        for t in &o.mesh.triangles {
            let _ = writeln!(model, "     <triangle v1=\"{}\" v2=\"{}\" v3=\"{}\"/>", t[0], t[1], t[2]);
        }
        model.push_str("    </triangles>\n   </mesh>\n  </object>\n");
        let _ = writeln!(settings, "  <object id=\"{id}\">\n    <metadata key=\"name\" value=\"{}\"/>\n    <metadata key=\"extruder\" value=\"{}\"/>", xml_escape(&o.mesh.name), o.settings.iter().find(|(k, _)| k == "extruder").map(|(_, v)| xml_escape(v)).unwrap_or_else(|| "1".into()));
        for (k, v) in o.settings.iter().filter(|(k, _)| k != "extruder") {
            let _ = writeln!(settings, "    <metadata key=\"{}\" value=\"{}\"/>", xml_escape(k), xml_escape(v));
        }
        let _ = writeln!(settings, "    <part id=\"{id}\" subtype=\"normal_part\">\n      <metadata key=\"name\" value=\"{}\"/>\n    </part>\n  </object>", xml_escape(&o.mesh.name));
    }
    let active_plates = plates.filter(|p| p.len() == objects.len() && !p.is_empty());
    model.push_str(" </resources>\n <build>\n");
    if let Some(placements) = active_plates {
        let plate_count = placements.iter().map(|p| p.plate + 1).max().unwrap_or(1);
        let [x0, y0, bed_w, bed_d] = bed_of(config).unwrap_or([0.0, 0.0, 256.0, 256.0]);
        for (i, pl) in placements.iter().enumerate() {
            let (ox, oy) = plate_origin(pl.plate, plate_count, bed_w, bed_d);
            let tx = fmt_coord(ox + x0 + pl.x);
            let ty = fmt_coord(oy + y0 + pl.y);
            let _ = writeln!(
                model,
                "  <item objectid=\"{}\" transform=\"1 0 0 0 1 0 0 0 1 {tx} {ty} 0\" printable=\"1\"/>",
                i + 1
            );
        }
        for p in 0..plate_count {
            let _ = writeln!(
                settings,
                "  <plate>\n    <metadata key=\"plater_id\" value=\"{}\"/>\n    <metadata key=\"plater_name\" value=\"\"/>",
                p + 1
            );
            for (i, pl) in placements.iter().enumerate() {
                if pl.plate == p {
                    let id = i + 1;
                    let _ = writeln!(
                        settings,
                        "    <model_instance>\n      <metadata key=\"object_id\" value=\"{id}\"/>\n      <metadata key=\"instance_id\" value=\"0\"/>\n      <metadata key=\"identify_id\" value=\"{id}\"/>\n    </model_instance>"
                    );
                }
            }
            settings.push_str("  </plate>\n");
        }
    } else {
        for i in 0..objects.len() {
            let _ = writeln!(model, "  <item objectid=\"{}\" printable=\"1\"/>", i + 1);
        }
    }
    model.push_str(" </build>\n</model>\n");
    settings.push_str("</config>\n");
    let types = r#"<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
 <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
 <Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>
 <Default Extension="config" ContentType="text/plain"/>
</Types>
"#;
    let rels = r#"<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
 <Relationship Target="/3D/3dmodel.model" Id="rel-1" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>
</Relationships>
"#;
    let mut config = config.clone();
    if !target.version().is_empty() {
        config.insert("version".into(), Value::String(target.version().into()));
    }
    let project = serde_json::to_vec_pretty(&config).unwrap_or_default();
    let mut files: Vec<(&str, Vec<u8>)> = vec![
        ("[Content_Types].xml", types.as_bytes().to_vec()),
        ("_rels/.rels", rels.as_bytes().to_vec()),
        ("3D/3dmodel.model", model.into_bytes()),
        ("Metadata/model_settings.config", settings.into_bytes()),
        ("Metadata/project_settings.config", project),
    ];
    if let Some((mark, v)) = &target.client {
        let info = format!(
            "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<config>\n  <header>\n    <header_item key=\"{mark}-Client-Type\" value=\"slicer\"/>\n    <header_item key=\"{mark}-Client-Version\" value=\"{}\"/>\n  </header>\n</config>\n",
            xml_escape(v)
        );
        files.push(("Metadata/slice_info.config", info.into_bytes()));
    }
    let refs: Vec<(&str, &[u8])> = files.iter().map(|(n, b)| (*n, b.as_slice())).collect();
    zip_store(&refs)
}

#[cfg(test)]
mod test_projects {
    use super::*;

    fn cube(name: &str, x: f64) -> Mesh {
        let v = |a: f64, b: f64, c: f64| [x + a * 10.0, b * 10.0, c * 2.0];
        Mesh {
            name: name.into(),
            vertices: vec![v(0., 0., 0.), v(1., 0., 0.), v(1., 1., 0.), v(0., 1., 0.), v(0., 0., 1.), v(1., 0., 1.), v(1., 1., 1.), v(0., 1., 1.)],
            triangles: vec![[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]],
        }
    }

    #[test]
    fn flow_blocks_get_their_ratio_and_sit_on_the_bed() {
        let (objs, process) = flow_test(vec![cube("flowrate_5", 20.0), cube("flowrate_m5", 0.0), cube("flowrate_0", 40.0)], 0.4, 0.2, true, [128.0, 128.0]);
        let names: Vec<&str> = objs.iter().map(|o| o.mesh.name.as_str()).collect();
        assert_eq!(names, ["flowrate_m5", "flowrate_0", "flowrate_5"]);
        let ratio = |o: &TestObject| o.settings.iter().find(|(k, _)| k == "print_flow_ratio").unwrap().1.clone();
        assert_eq!(ratio(&objs[0]), "0.95");
        assert_eq!(ratio(&objs[2]), "1.05");
        let zs: Vec<f64> = objs.iter().flat_map(|o| o.mesh.vertices.iter().map(|v| v[2])).collect();
        assert!((zs.iter().cloned().fold(f64::MAX, f64::min)).abs() < 1e-9);
        // 0.2 first layer + 9 × 0.2 = 2.0 mm.
        assert!((zs.iter().cloned().fold(f64::MIN, f64::max) - 2.0).abs() < 1e-9);
        let xs: Vec<f64> = objs.iter().flat_map(|o| o.mesh.vertices.iter().map(|v| v[0])).collect();
        let mid = (xs.iter().cloned().fold(f64::MAX, f64::min) + xs.iter().cloned().fold(f64::MIN, f64::max)) / 2.0;
        assert!((mid - 128.0).abs() < 1e-9);
        assert!(process.contains(&("layer_height".into(), "0.2".into())));
    }

    #[test]
    fn test_project_reads_back() {
        let (objs, _) = flow_test(vec![cube("flowrate_0", 0.0)], 0.4, 0.2, false, [100.0, 100.0]);
        let z = test_3mf(&Target { app: "BambuStudio-02.04.00.70".into(), client: None }, "Flow", &Map::new(), &objs);
        let back = read_meshes(&z).unwrap();
        assert_eq!(back.len(), 1);
        assert_eq!(back[0].triangles.len(), 12);
        let cfg = String::from_utf8(unzip(&z, "Metadata/model_settings.config").unwrap()).unwrap();
        assert!(cfg.contains("<metadata key=\"print_flow_ratio\" value=\"1\"/>"));
        assert!(cfg.contains("<part id=\"1\" subtype=\"normal_part\">"));
    }

    #[test]
    fn test_3mf_without_plates_is_byte_identical_and_omits_plate_blocks() {
        let (objs, _) = flow_test(vec![cube("flowrate_0", 0.0)], 0.4, 0.2, true, [128.0, 128.0]);
        let target = Target { app: "OrcaSlicer-2.3.1".into(), client: None };
        let cfg = Map::new();
        let a = test_3mf(&target, "Flow", &cfg, &objs);
        let b = test_3mf_with_plates(&target, "Flow", &cfg, &objs, None);
        assert_eq!(a, b);
        let model = String::from_utf8(unzip(&a, "3D/3dmodel.model").unwrap()).unwrap();
        assert!(model.contains("  <item objectid=\"1\" printable=\"1\"/>\n"));
        assert!(!model.contains("transform="));
        let settings = String::from_utf8(unzip(&a, "Metadata/model_settings.config").unwrap()).unwrap();
        assert!(!settings.contains("<plate>"));
    }

    #[test]
    fn test_3mf_with_plates_writes_grid_transforms_and_plate_blocks() {
        let objs = vec![
            TestObject { mesh: cube("A", 0.0), settings: vec![("extruder".into(), "1".into())] },
            TestObject { mesh: cube("B", 0.0), settings: vec![("extruder".into(), "2".into())] },
            TestObject { mesh: cube("C", 0.0), settings: vec![("extruder".into(), "1".into())] },
        ];
        let mut cfg = Map::new();
        cfg.insert("printable_area".into(), serde_json::json!(["0x0", "256x0", "256x256", "0x256"]));
        cfg.insert("printable_height".into(), serde_json::json!("256"));
        let placements = vec![
            PlatePlacement { plate: 0, x: 128.0, y: 128.0 },
            PlatePlacement { plate: 1, x: 128.0, y: 128.0 },
            PlatePlacement { plate: 2, x: 128.0, y: 128.0 },
        ];
        let z = test_3mf_with_plates(
            &Target { app: "OrcaSlicer-2.3.0".into(), client: None },
            "Multi",
            &cfg,
            &objs,
            Some(&placements),
        );
        let model = String::from_utf8(unzip(&z, "3D/3dmodel.model").unwrap()).unwrap();
        // 3 plates -> 2 columns: plate 0 (0,0), plate 1 (307.2, 0), plate 2 (0, -307.2)
        assert!(model.contains("objectid=\"1\" transform=\"1 0 0 0 1 0 0 0 1 128 128 0\""), "{model}");
        assert!(model.contains("objectid=\"2\" transform=\"1 0 0 0 1 0 0 0 1 435.2 128 0\""), "{model}");
        assert!(model.contains("objectid=\"3\" transform=\"1 0 0 0 1 0 0 0 1 128 -179.2 0\""), "{model}");
        let settings = String::from_utf8(unzip(&z, "Metadata/model_settings.config").unwrap()).unwrap();
        assert_eq!(settings.matches("<plate>").count(), 3);
        assert!(settings.contains("<metadata key=\"plater_id\" value=\"3\"/>"));
        assert!(settings.contains("<metadata key=\"plater_name\" value=\"\"/>"));
        assert!(settings.contains("<metadata key=\"object_id\" value=\"2\"/>"));
        assert!(settings.contains("<metadata key=\"instance_id\" value=\"0\"/>"));
        assert!(settings.contains("<metadata key=\"identify_id\" value=\"2\"/>"));
    }
}

// ---- Transmogrify: an existing project for another printer --------------------

/// Every file name in a zip, in order.
pub fn zip_names(bytes: &[u8]) -> Option<Vec<String>> {
    let u16_at = |i: usize| {
        bytes
            .get(i..i + 2)
            .map(|b| u16::from_le_bytes([b[0], b[1]]))
    };
    let u32_at = |i: usize| {
        bytes
            .get(i..i + 4)
            .map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]]))
    };
    let u64_at = |i: usize| {
        bytes
            .get(i..i + 8)
            .map(|b| u64::from_le_bytes(b.try_into().unwrap()))
    };
    let end = (0..bytes.len().saturating_sub(21))
        .rev()
        .take(70_000)
        .find(|&i| u32_at(i) == Some(0x0605_4b50))?;
    let mut count = u16_at(end + 10)? as usize;
    let mut at = u32_at(end + 16)? as usize;
    if (at == 0xFFFF_FFFF || count == 0xFFFF) && end >= 20 && u32_at(end - 20) == Some(0x0706_4b50)
    {
        let z = u64_at(end - 12)? as usize;
        if u32_at(z) == Some(0x0606_4b50) {
            count = u64_at(z + 32)? as usize;
            at = u64_at(z + 48)? as usize;
        }
    }
    let mut out = Vec::new();
    for _ in 0..count.min(10_000) {
        if u32_at(at)? != 0x0201_4b50 {
            return None;
        }
        let nlen = u16_at(at + 28)? as usize;
        let elen = u16_at(at + 30)? as usize;
        let clen = u16_at(at + 32)? as usize;
        out.push(
            std::str::from_utf8(bytes.get(at + 46..at + 46 + nlen)?)
                .ok()?
                .to_string(),
        );
        at += 46 + nlen + elen + clen;
    }
    Some(out)
}

/// A zip with each file deflated (models get big), readable by every slicer.
pub fn zip_deflated(files: &[(&str, &[u8])]) -> Vec<u8> {
    use std::io::Write;
    let mut out = Vec::new();
    let mut central = Vec::new();
    for (name, data) in files {
        let crc = crc32(data);
        let offset = out.len() as u32;
        let n = name.as_bytes();
        let mut enc =
            flate2::write::DeflateEncoder::new(Vec::new(), flate2::Compression::default());
        let _ = enc.write_all(data);
        let packed = enc.finish().unwrap_or_default();
        let (method, body): (u16, &[u8]) = if packed.len() < data.len() {
            (8, &packed)
        } else {
            (0, data)
        };
        let (csize, usize_) = (body.len() as u32, data.len() as u32);
        out.extend_from_slice(&0x0403_4b50u32.to_le_bytes());
        out.extend_from_slice(&20u16.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&method.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&0x21u16.to_le_bytes());
        out.extend_from_slice(&crc.to_le_bytes());
        out.extend_from_slice(&csize.to_le_bytes());
        out.extend_from_slice(&usize_.to_le_bytes());
        out.extend_from_slice(&(n.len() as u16).to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(n);
        out.extend_from_slice(body);
        central.extend_from_slice(&0x0201_4b50u32.to_le_bytes());
        central.extend_from_slice(&20u16.to_le_bytes());
        central.extend_from_slice(&20u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&method.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0x21u16.to_le_bytes());
        central.extend_from_slice(&crc.to_le_bytes());
        central.extend_from_slice(&csize.to_le_bytes());
        central.extend_from_slice(&usize_.to_le_bytes());
        central.extend_from_slice(&(n.len() as u16).to_le_bytes());
        central.extend_from_slice(&[0u8; 12]);
        central.extend_from_slice(&offset.to_le_bytes());
        central.extend_from_slice(n);
    }
    let start = out.len() as u32;
    let len = central.len() as u32;
    out.extend_from_slice(&central);
    out.extend_from_slice(&0x0605_4b50u32.to_le_bytes());
    out.extend_from_slice(&[0u8; 4]);
    out.extend_from_slice(&(files.len() as u16).to_le_bytes());
    out.extend_from_slice(&(files.len() as u16).to_le_bytes());
    out.extend_from_slice(&len.to_le_bytes());
    out.extend_from_slice(&start.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out
}

/// One object's size in a project, from its mesh (before the plate's own
/// scaling or rotation, so a rough guide).
#[derive(Clone, Debug, serde::Serialize)]
pub struct ObjectSize {
    pub name: String,
    pub size: [f64; 3],
}

/// What an existing project holds, for Transmogrify's mapping table and warnings.
#[derive(Clone, Debug, Default, serde::Serialize)]
pub struct ProjectInfo {
    /// "OrcaSlicer-2.3.1", "BambuStudio-02.04.00.70"…
    pub app: String,
    pub printer: String,
    pub process: String,
    pub nozzle: Option<f64>,
    /// One per filament slot in the project.
    pub filaments: Vec<String>,
    pub colors: Vec<String>,
    pub types: Vec<String>,
    pub objects: Vec<ObjectSize>,
    pub plates: usize,
    /// Faces painted with colors (or supports, seams): kept as they are.
    pub painted: bool,
    /// Settings changed on single objects or parts (kept as they are).
    pub object_settings: Vec<String>,
    /// Per filament slot: whether anything uses it (an object or part, a
    /// painted face, supports, the wipe tower). Unused slots needn't be mapped.
    pub used: Vec<bool>,
    /// Whether the file holds a process of its own to keep (not just shapes and colors).
    pub has_process: bool,
    pub layer_height: Option<f64>,
    /// The process settings changed from the slicer's own, or none when the file doesn't say.
    pub process_changes: Option<Vec<FileSetting>>,
    /// Per filament slot: the settings changed from its preset (they stay behind).
    pub filament_changes: Vec<Vec<FileSetting>>,
    /// Printer settings changed in the project (they stay behind too).
    pub printer_changes: Vec<String>,
}

fn strings(v: Option<&Value>) -> Vec<String> {
    match v {
        Some(Value::Array(a)) => a
            .iter()
            .map(|x| x.as_str().unwrap_or("").to_string())
            .collect(),
        Some(Value::String(s)) => s.split(';').map(str::to_string).collect(),
        _ => Vec::new(),
    }
}

/// Reads an existing `.3mf` project (Orca family).
pub fn read_project(bytes: &[u8]) -> Result<ProjectInfo, String> {
    let names = zip_names(bytes).ok_or("That file isn't a .3mf project (it isn't a zip).")?;
    let cfg: Map<String, Value> = unzip(bytes, "Metadata/project_settings.config")
        .and_then(|b| serde_json::from_slice(&b).ok())
        .ok_or("That project has no slicer settings in it. Only projects saved by an Orca-family slicer (Orca, Bambu Studio, Creality Print, Anycubic Slicer Next…) can be transmogrified.")?;
    let one = |k: &str| match cfg.get(k) {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Array(a)) => a.first().and_then(|x| x.as_str()).unwrap_or("").to_string(),
        _ => String::new(),
    };
    let mut info = ProjectInfo {
        printer: one("printer_settings_id"),
        process: one("print_settings_id"),
        nozzle: one("nozzle_diameter").parse().ok(),
        filaments: strings(cfg.get("filament_settings_id")),
        colors: strings(cfg.get("filament_colour")),
        types: strings(cfg.get("filament_type")),
        has_process: kept::has_process(&cfg),
        layer_height: one("layer_height").parse().ok(),
        process_changes: kept::process_settings(&cfg),
        ..Default::default()
    };
    info.filament_changes = kept::filament_settings(&cfg, info.filaments.len());
    info.printer_changes = kept::printer_settings(&cfg, info.filaments.len());
    let mut used_no: std::collections::BTreeSet<usize> = std::collections::BTreeSet::new();
    let num = |k: &str| one_of(&cfg, k).parse::<usize>().unwrap_or(0);
    let on = |k: &str| matches!(one_of(&cfg, k).as_str(), "1" | "true");
    let mut supports_on = on("enable_support");
    if on("enable_prime_tower") && num("wipe_tower_filament") > 0 {
        used_no.insert(num("wipe_tower_filament"));
    }
    // OrcaSlicer 2.5's filament for walls, infill and surfaces: 0 is the
    // object's own. (Older slicers' names default to 1, which says nothing.)
    for k in cfg.keys().filter(|k| k.ends_with("_filament_id")) {
        if num(k) > 0 {
            used_no.insert(num(k));
        }
    }
    let models: Vec<&String> = names
        .iter()
        .filter(|n| n.starts_with("3D/") && n.ends_with(".model"))
        .collect();
    for m in &models {
        let b = unzip_whole(bytes, m)?;
        let text = String::from_utf8_lossy(&b);
        if info.app.is_empty() {
            let key = "<metadata name=\"Application\">";
            if let Some(i) = text.find(key) {
                let rest = &text[i + key.len()..];
                info.app = rest[..rest.find('<').unwrap_or(0)].to_string();
            }
        }
        // Painted faces: each paint string holds the filament numbers it uses.
        for key in ["paint_color=\"", "slic3rpe:mmu_segmentation=\""] {
            let mut r: &str = &text;
            while let Some(i) = r.find(key) {
                let s = i + key.len();
                let e = r[s..].find('"').map(|j| s + j).unwrap_or(r.len());
                for n in paint_states(&r[s..e]) {
                    used_no.insert(n);
                }
                r = &r[e.min(r.len())..];
            }
        }
        if text.contains("paint_color=")
            || text.contains("slic3rpe:mmu_segmentation=")
            || text.contains("paint_supports=")
            || text.contains("paint_seam=")
        {
            info.painted = true;
        }
        // Each object with a mesh: its extents.
        let mut rest: &str = &text;
        while let Some(i) = rest.find("<object ") {
            let tag_end = rest[i..].find('>').map(|j| i + j).unwrap_or(rest.len());
            let tag = &rest[i..tag_end];
            let close = rest[tag_end..]
                .find("</object>")
                .map(|j| tag_end + j)
                .unwrap_or(rest.len());
            let body = &rest[tag_end..close];
            if body.contains("<mesh") {
                let (mut lo, mut hi) = ([f64::MAX; 3], [f64::MIN; 3]);
                let mut v: &str = body;
                while let Some(k) = v.find("<vertex ") {
                    let e = v[k..].find("/>").map(|j| k + j).unwrap_or(v.len());
                    let t = &v[k..e];
                    for (a, axis) in ["x", "y", "z"].iter().enumerate() {
                        if let Some(n) = attr(t, axis).and_then(|s| s.parse::<f64>().ok()) {
                            lo[a] = lo[a].min(n);
                            hi[a] = hi[a].max(n);
                        }
                    }
                    v = &v[e..];
                }
                if lo[0] <= hi[0] {
                    let name = attr(tag, "name")
                        .map(str::to_string)
                        .unwrap_or_else(|| format!("Object {}", info.objects.len() + 1));
                    info.objects.push(ObjectSize {
                        name,
                        size: [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]],
                    });
                }
            }
            if close >= rest.len() {
                break;
            }
            rest = &rest[close..];
        }
    }
    if let Some(b) = unzip(bytes, "Metadata/model_settings.config") {
        let text = String::from_utf8_lossy(&b);
        info.plates = text.matches("<plate>").count();
        let mut keys: Vec<String> = Vec::new();
        let mut in_obj = false;
        for line in text.lines() {
            let l = line.trim();
            if l.starts_with("<object") {
                in_obj = true;
            } else if l.starts_with("</object") {
                in_obj = false;
            } else if in_obj && l.starts_with("<metadata ") {
                if let Some(k) = attr(l, "key") {
                    if !matches!(
                        k,
                        "name"
                            | "extruder"
                            | "matrix"
                            | "source_file"
                            | "source_object_id"
                            | "source_volume_id"
                            | "source_offset_x"
                            | "source_offset_y"
                            | "source_offset_z"
                            | "source_in_inches"
                            | "source_in_meters"
                            | "mesh_stat"
                            | "face_count"
                            | "volume_type"
                    ) {
                        keys.push(k.to_string());
                    }
                }
            }
        }
        keys.sort();
        keys.dedup();
        info.object_settings = keys;
        // Which filament each object and part prints with (an object without one uses filament 1).
        let mut has = true;
        let mut depth = 0;
        for line in text.lines() {
            let l = line.trim();
            if l.starts_with("<object") {
                depth = 1;
                has = false;
            } else if l.starts_with("</object") {
                if !has {
                    used_no.insert(1);
                }
                depth = 0;
            } else if depth > 0 && l.starts_with("<metadata ") {
                let k = attr(l, "key").unwrap_or("");
                let v = attr(l, "value").unwrap_or("");
                let n = v.parse::<usize>().unwrap_or(0);
                if k == "extruder" {
                    has = true;
                    if n > 0 {
                        used_no.insert(n);
                    }
                } else if k == "enable_support" && (v == "1" || v == "true") {
                    supports_on = true;
                } else if kept::is_filament_no(k) && n > 0 {
                    used_no.insert(n);
                }
            }
        }
    } else {
        used_no.insert(1);
    }
    if supports_on {
        for k in ["support_filament", "support_interface_filament"] {
            if num(k) > 0 {
                used_no.insert(num(k));
            }
        }
    }
    if info.plates == 0 {
        info.plates = 1;
    }
    info.used = (1..=info.filaments.len()).map(|n| used_no.contains(&n)).collect();
    // Nothing found (an unusual project): treat every slot as used.
    if !info.used.iter().any(|u| *u) {
        info.used = vec![true; info.filaments.len()];
    }
    Ok(info)
}

/// The settings an existing project holds (printer, process and filaments in one map).
pub fn project_settings(bytes: &[u8]) -> Option<Map<String, Value>> {
    unzip(bytes, "Metadata/project_settings.config").and_then(|b| serde_json::from_slice(&b).ok())
}

pub(crate) fn one_of(cfg: &Map<String, Value>, k: &str) -> String {
    match cfg.get(k) {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Array(a)) => a.first().and_then(|x| x.as_str()).unwrap_or("").to_string(),
        Some(Value::Number(n)) => n.to_string(),
        Some(Value::Bool(b)) => (if *b { "1" } else { "0" }).to_string(),
        _ => String::new(),
    }
}

/// The filament numbers in a painted-faces string (PrusaSlicer's, Orca's, and
/// Bambu Studio's triangle-selector format): hex nibbles read from the end; a
/// nibble whose low two bits are 0 is a leaf whose state is its top two bits,
/// 3 (`0xC`) meaning zero or more `0xF` continuation nibbles followed by a
/// digit `d < 0xF` for `d + 15 * (# of 0xF) + 3` up to `MAX_PAINT_STATE`.
/// Other nibbles split the triangle and their children follow. State 0 is
/// the object's own filament.
pub fn paint_states(s: &str) -> Vec<usize> {
    let nib: Vec<u8> = s.bytes().rev().filter_map(crate::paint::hex_nibble).collect();
    let mut out = Vec::new();
    let mut i = 0;
    while i < nib.len() {
        let code = nib[i];
        i += 1;
        if code & 0b11 != 0 {
            continue;
        }
        let Some(state) = crate::paint::decode_leaf_state(code, || {
            let v = nib.get(i).copied();
            if v.is_some() {
                i += 1;
            }
            v
        }) else {
            break;
        };
        if state > 0 && !out.contains(&state) {
            out.push(state);
        }
    }
    out
}

/// The project rewritten for another printer: every model, plate, painted
/// face, modifier and per-object setting kept, the project settings replaced
/// with `config`, and anything sliced for the old printer (G-code, slice
/// results) left out. `remap[i]` is the new filament number for the
/// original's filament `i + 1` (the new printer's slot order); every object,
/// part, painted face and layer change follows it. An empty `remap` keeps the
/// numbers, so `config` then has one filament per slot of the original.
pub fn transmogrify_3mf(
    original: &[u8],
    target: &Target,
    config: &Map<String, Value>,
    remap: &[usize],
) -> Result<Vec<u8>, String> {
    let names = zip_names(original).ok_or("That file isn't a .3mf project.")?;
    let sliced = |n: &str| {
        let l = n.to_ascii_lowercase();
        l == "metadata/slice_info.config"
            || l == "metadata/project_settings.config"
            || l.ends_with(".gcode")
            || l.ends_with(".gcode.md5")
            || l.ends_with(".md5")
            || (l.starts_with("metadata/plate_") && l.ends_with(".json"))
    };
    // A bed of another size moves the slicer's plate grid: objects follow their plate.
    let old_cfg: Map<String, Value> = unzip(original, "Metadata/project_settings.config")
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default();
    let moves = match (bed_of(&old_cfg), bed_of(config)) {
        (Some(a), Some(b)) if a != b => unzip(original, "Metadata/model_settings.config")
            .map(|s| plate_moves(&String::from_utf8_lossy(&s), a, b))
            .unwrap_or_default(),
        _ => PlateMoves::default(),
    };
    let mut files: Vec<(String, Vec<u8>)> = Vec::new();
    for n in &names {
        if n.ends_with('/') || sliced(n) {
            continue;
        }
        let mut data = unzip_whole(original, n)?;
        let l = n.to_ascii_lowercase();
        let renumber = !remap.is_empty() && remap.iter().enumerate().any(|(i, n)| *n != i + 1);
        if renumber && l.ends_with(".model") {
            data = renumber_paint(&String::from_utf8_lossy(&data), remap).into_bytes();
        } else if renumber && (l.ends_with(".config") || l.ends_with(".xml")) {
            data = renumber_settings(&String::from_utf8_lossy(&data), remap).into_bytes();
        }
        if n == "3D/3dmodel.model" {
            data = mark_app(&String::from_utf8_lossy(&data), target).into_bytes();
            if !moves.by_instance.is_empty() {
                data = move_items(&String::from_utf8_lossy(&data), &moves).into_bytes();
            }
        }
        files.push((n.clone(), data));
    }
    let mut config = config.clone();
    if !target.version().is_empty() {
        config.insert("version".into(), Value::String(target.version().into()));
    }
    files.push((
        "Metadata/project_settings.config".into(),
        serde_json::to_vec_pretty(&config).unwrap_or_default(),
    ));
    if let Some(info) = slice_info(target) {
        files.push(("Metadata/slice_info.config".into(), info.into_bytes()));
    }
    let refs: Vec<(&str, &[u8])> = files
        .iter()
        .map(|(n, b)| (n.as_str(), b.as_slice()))
        .collect();
    let out = zip_deflated(&refs);
    // The zip SpoolBook writes holds 4 GB.
    if out.len() as u64 > u32::MAX as u64 {
        return Err("This project is too large for SpoolBook to write.".into());
    }
    Ok(out)
}

/// A printer's bed: its corner and size, from `printable_area` ("0x0", "256x0"...).
pub fn bed_of(cfg: &Map<String, Value>) -> Option<[f64; 4]> {
    let pts: Vec<(f64, f64)> = match cfg.get("printable_area")? {
        Value::Array(a) => a.iter().filter_map(|v| v.as_str()).filter_map(|s| {
            let (x, y) = s.split_once('x')?;
            Some((x.trim().parse().ok()?, y.trim().parse().ok()?))
        }).collect(),
        _ => return None,
    };
    if pts.len() < 3 {
        return None;
    }
    let (x0, x1) = pts.iter().fold((f64::MAX, f64::MIN), |(a, b), p| (a.min(p.0), b.max(p.0)));
    let (y0, y1) = pts.iter().fold((f64::MAX, f64::MIN), |(a, b), p| (a.min(p.1), b.max(p.1)));
    (x1 > x0 && y1 > y0).then_some([x0, y0, x1 - x0, y1 - y0])
}

/// How far each object instance moves, by (object id, instance number).
#[derive(Default)]
pub struct PlateMoves {
    by_instance: std::collections::HashMap<(String, usize), (f64, f64)>,
}

/// The Bambu-family plate grid: as many columns as the square root of the
/// plate count (rounded up), a gap of a fifth of the bed between plates,
/// rows going toward -Y (PartPlate's LOGICAL_PART_PLATE_GAP).
pub fn plate_origin(i: usize, count: usize, w: f64, d: f64) -> (f64, f64) {
    let v = (count.max(1) as f64).sqrt();
    let r = v.round();
    let cols = (if v > r { r + 1.0 } else { r }).max(1.0) as usize;
    let (col, row) = (i % cols, i / cols);
    (col as f64 * w * 1.2, -(row as f64) * d * 1.2)
}

/// Each instance on a plate keeps its place relative to the middle of its plate's bed.
fn plate_moves(settings: &str, old: [f64; 4], new: [f64; 4]) -> PlateMoves {
    let count = settings.matches("<plate>").count();
    let mut out = PlateMoves::default();
    let mut plate: Option<usize> = None;
    let mut obj: Option<String> = None;
    let mut inst: Option<usize> = None;
    let mut in_inst = false;
    let mut pending: Vec<(String, usize)> = Vec::new();
    for line in settings.lines() {
        let l = line.trim();
        if l.starts_with("<plate>") {
            plate = None;
            pending.clear();
        } else if l.starts_with("</plate>") {
            if let Some(p) = plate {
                let (ox, oy) = plate_origin(p, count, old[2], old[3]);
                let (nx, ny) = plate_origin(p, count, new[2], new[3]);
                let dx = (nx + new[0] + new[2] / 2.0) - (ox + old[0] + old[2] / 2.0);
                let dy = (ny + new[1] + new[3] / 2.0) - (oy + old[1] + old[3] / 2.0);
                for k in pending.drain(..) {
                    out.by_instance.insert(k, (dx, dy));
                }
            }
        } else if l.starts_with("<model_instance") {
            in_inst = true;
            obj = None;
            inst = None;
        } else if l.starts_with("</model_instance") {
            if let (Some(o), Some(i)) = (obj.take(), inst.take()) {
                pending.push((o, i));
            }
            in_inst = false;
        } else if l.starts_with("<metadata ") {
            let k = attr(l, "key").unwrap_or("");
            let v = attr(l, "value").unwrap_or("");
            match (in_inst, k) {
                (false, "plater_id") => plate = v.parse::<usize>().ok().map(|n| n.saturating_sub(1)),
                (true, "object_id") => obj = Some(v.to_string()),
                (true, "instance_id") => inst = v.parse().ok(),
                _ => {}
            }
        }
    }
    out
}

/// The build items moved: `transform` holds 12 numbers, the translation last.
fn move_items(model: &str, moves: &PlateMoves) -> String {
    let mut seen: std::collections::HashMap<String, usize> = std::collections::HashMap::new();
    let mut out = String::with_capacity(model.len());
    let mut r = model;
    while let Some(i) = r.find("<item ") {
        let e = r[i..].find('>').map(|j| i + j).unwrap_or(r.len());
        out.push_str(&r[..i]);
        let tag = &r[i..e];
        let id = attr(tag, "objectid").unwrap_or("").to_string();
        let n = seen.entry(id.clone()).or_insert(0);
        let key = (id, *n);
        *n += 1;
        let moved = moves.by_instance.get(&key).and_then(|(dx, dy)| {
            let pat = " transform=\"";
            let s = tag.find(pat)? + pat.len();
            let t_end = s + tag[s..].find('"')?;
            let mut v: Vec<f64> = tag[s..t_end].split_whitespace().filter_map(|x| x.parse().ok()).collect();
            if v.len() != 12 {
                return None;
            }
            v[9] += dx;
            v[10] += dy;
            let nums: Vec<String> = v.iter().map(|x| {
                let s = format!("{:.9}", x);
                let s = s.trim_end_matches('0').trim_end_matches('.');
                if s == "-0" { "0".to_string() } else { s.to_string() }
            }).collect();
            Some(format!("{}{}{}", &tag[..s], nums.join(" "), &tag[t_end..]))
        });
        out.push_str(moved.as_deref().unwrap_or(tag));
        r = &r[e..];
    }
    out.push_str(r);
    out
}

/// The new number for an original filament number (0, "the object's own", stays 0).
fn renumbered(remap: &[usize], n: usize) -> usize {
    if n == 0 {
        0
    } else {
        remap.get(n - 1).copied().unwrap_or(n)
    }
}

/// A painted-faces string with its filament numbers changed (format as in
/// [`paint_states`]; splits are kept, leaves re-encoded up to
/// [`crate::paint::MAX_PAINT_STATE`]).
pub fn remap_paint(s: &str, remap: &[usize]) -> String {
    let nib: Vec<u8> = s.bytes().rev().filter_map(crate::paint::hex_nibble).collect();
    let mut out: Vec<u8> = Vec::with_capacity(nib.len() + 4);
    let mut i = 0;
    while i < nib.len() {
        let code = nib[i];
        i += 1;
        if code & 0b11 != 0 {
            out.push(code);
            continue;
        }
        let start = i;
        let Some(state) = crate::paint::decode_leaf_state(code, || {
            let v = nib.get(i).copied();
            if v.is_some() {
                i += 1;
            }
            v
        }) else {
            out.push(code);
            out.extend_from_slice(&nib[start..i]);
            continue;
        };
        crate::paint::encode_leaf_state(renumbered(remap, state), &mut out);
    }
    out.iter().rev().map(|d| char::from_digit(*d as u32, 16).unwrap_or('0').to_ascii_uppercase()).collect()
}

fn renumber_paint(model: &str, remap: &[usize]) -> String {
    // Models can be hundreds of MB: copied only when there's paint to change.
    let mut text = std::borrow::Cow::Borrowed(model);
    for key in ["paint_color=\"", "slic3rpe:mmu_segmentation=\""] {
        if !text.contains(key) {
            continue;
        }
        let mut out = String::with_capacity(text.len());
        let mut r: &str = &text;
        while let Some(i) = r.find(key) {
            let s = i + key.len();
            let e = r[s..].find('"').map(|j| s + j).unwrap_or(r.len());
            out.push_str(&r[..s]);
            out.push_str(&remap_paint(&r[s..e], remap));
            r = &r[e..];
        }
        out.push_str(r);
        text = out.into();
    }
    text.into_owned()
}

/// Settings files (model_settings.config, layer changes): filament numbers
/// of objects, parts, ranges and tool changes renumbered.
fn renumber_settings(text: &str, remap: &[usize]) -> String {
    let swap = |line: &str, name: &str| -> String {
        let pat = format!(" {name}=\"");
        let Some(i) = line.find(&pat) else { return line.to_string() };
        let s = i + pat.len();
        let e = line[s..].find('"').map(|j| s + j).unwrap_or(line.len());
        match line[s..e].trim().parse::<usize>() {
            Ok(n) => format!("{}{}{}", &line[..s], renumbered(remap, n), &line[e..]),
            Err(_) => line.to_string(),
        }
    };
    let mut out = String::with_capacity(text.len());
    for line in text.split_inclusive('\n') {
        let l = line.trim_start();
        let new = if l.starts_with("<metadata") && attr(l, "key").is_some_and(|k| k == "extruder" || kept::is_filament_no(k)) {
            swap(line, "value")
        } else if l.starts_with("<layer") || l.starts_with("<code") {
            swap(line, "extruder")
        } else {
            line.to_string()
        };
        out.push_str(&new);
    }
    out
}

/// The slicer's mark in `slice_info.config`, for slicers that check it.
fn slice_info(target: &Target) -> Option<String> {
    target.client.as_ref().map(|(mark, v)| {
        format!(
            "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<config>\n  <header>\n    <header_item key=\"{mark}-Client-Type\" value=\"slicer\"/>\n    <header_item key=\"{mark}-Client-Version\" value=\"{}\"/>\n  </header>\n</config>\n",
            xml_escape(v)
        )
    })
}

/// Marks the model as the target slicer's own, so it opens the project's settings.
fn mark_app(model: &str, target: &Target) -> String {
    let set = |text: &str, name: &str, value: Option<&str>| -> String {
        let open = format!("<metadata name=\"{name}\">");
        match (text.find(&open), value) {
            (Some(i), Some(v)) => {
                let s = i + open.len();
                let e = text[s..].find("</metadata>").map(|j| s + j).unwrap_or(s);
                format!("{}{}{}", &text[..s], xml_escape(v), &text[e..])
            }
            (Some(i), None) => {
                let e = text[i..]
                    .find("</metadata>")
                    .map(|j| i + j + 11)
                    .unwrap_or(i);
                format!("{}{}", &text[..i], &text[e..])
            }
            (None, Some(v)) => match text.find("<resources") {
                Some(r) => format!(
                    "{}{open}{}</metadata>\n {}",
                    &text[..r],
                    xml_escape(v),
                    &text[r..]
                ),
                None => text.to_string(),
            },
            (None, None) => text.to_string(),
        }
    };
    let out = set(model, "Application", Some(&target.app));
    set(&out, "OrcaSlicer", target.app.strip_prefix("OrcaSlicer-"))
}

#[cfg(test)]
mod transmogrify_tests {
    use super::*;
    use serde_json::json;

    fn painted_project() -> Vec<u8> {
        let model = r#"<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter"><metadata name="Application">BambuStudio-02.04.00.70</metadata>
 <resources>
  <object id="1" name="Dragon" type="model"><mesh><vertices>
   <vertex x="0" y="0" z="0"/><vertex x="300" y="10" z="0"/><vertex x="0" y="10" z="50"/>
  </vertices><triangles><triangle v1="0" v2="1" v3="2" paint_color="4"/></triangles></mesh></object>
 </resources><build><item objectid="1"/></build></model>"#;
        let settings = "<config>\n<object id=\"1\">\n<metadata key=\"name\" value=\"Dragon\"/>\n<metadata key=\"extruder\" value=\"2\"/>\n<metadata key=\"wall_loops\" value=\"5\"/>\n</object>\n<plate>\n</plate>\n<plate>\n</plate>\n</config>";
        let cfg = json!({ "printer_settings_id": "Bambu Lab A1 0.4 nozzle", "print_settings_id": "0.20mm Standard @BBL A1", "nozzle_diameter": ["0.4"],
            "filament_settings_id": ["Bambu PLA Basic @BBL A1", "Bambu PETG HF @BBL A1"], "filament_colour": ["#FFFFFF", "#000000"], "filament_type": ["PLA", "PETG"] });
        let cfg = serde_json::to_vec(&cfg).unwrap();
        zip_deflated(&[
            ("3D/3dmodel.model", model.as_bytes()),
            ("Metadata/model_settings.config", settings.as_bytes()),
            ("Metadata/project_settings.config", &cfg),
            ("Metadata/plate_1.gcode", b"G28"),
            ("Metadata/plate_1.png", b"png"),
        ])
    }

    #[test]
    fn reads_what_a_project_holds() {
        let i = read_project(&painted_project()).unwrap();
        assert_eq!(i.app, "BambuStudio-02.04.00.70");
        assert_eq!(i.printer, "Bambu Lab A1 0.4 nozzle");
        assert_eq!(i.filaments.len(), 2);
        assert_eq!(i.types, ["PLA", "PETG"]);
        assert_eq!(i.nozzle, Some(0.4));
        assert_eq!(i.plates, 2);
        assert!(i.painted);
        assert_eq!(i.object_settings, ["wall_loops"]);
        // Filament 2 (the object's) and 1 (painted "4" = state 1) are used.
        assert_eq!(i.used, [true, true]);
        assert_eq!(i.objects[0].name, "Dragon");
        assert_eq!(i.objects[0].size, [300.0, 10.0, 50.0]);
    }

    #[test]
    fn paint_strings_name_their_filaments() {
        assert_eq!(paint_states("8"), [2]);
        assert_eq!(paint_states("4"), [1]);
        // State 3..=17: "C", then (state - 3) (strings are read from the end).
        assert_eq!(paint_states("0C"), [3]);
        assert_eq!(paint_states("1C"), [4]);
        assert_eq!(paint_states("EC"), [17]);
        // State 18..=32: "C", then "F", then (state - 18).
        assert_eq!(paint_states("0FC"), [18]);
        assert_eq!(paint_states("1FC"), [19]);
        assert_eq!(paint_states("EFC"), [32]);
        // States past 32: multiple "F" continuation nibbles.
        assert_eq!(paint_states("0FFC"), [33]);
        assert_eq!(paint_states("4FFC"), [37]);
        assert_eq!(paint_states("EFFC"), [47]);
        assert_eq!(paint_states("0FFFC"), [48]);
        // A split triangle ("3": four children), then leaves 1, 2 and 0.
        assert_eq!(paint_states("0843"), [1, 2]);
        // Extended states inside a 3-side split (4 children: 17, 18, 19, 32).
        assert_eq!(paint_states("EFC1FC0FCEC3"), [17, 18, 19, 32]);
        // Multi-F states inside a 3-side split (4 children: 32, 33, 37, 48).
        assert_eq!(paint_states("0FFFC4FFC0FFCEFC3"), [32, 33, 37, 48]);
    }

    #[test]
    fn unused_slots_are_found() {
        let model = r#"<model><metadata name="Application">OrcaSlicer-2.3.1</metadata><resources><object id="1" name="Box"><mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="1" y="1" z="1"/></vertices></mesh></object></resources></model>"#;
        let settings = "<config>\n<object id=\"1\">\n<metadata key=\"extruder\" value=\"3\"/>\n</object>\n</config>";
        let cfg = serde_json::to_vec(&json!({ "filament_settings_id": ["A", "B", "C", "D", "E"], "enable_support": "0", "support_filament": "5" })).unwrap();
        let z = zip_deflated(&[("3D/3dmodel.model", model.as_bytes()), ("Metadata/model_settings.config", settings.as_bytes()), ("Metadata/project_settings.config", &cfg)]);
        assert_eq!(read_project(&z).unwrap().used, [false, false, true, false, false]);
    }

    #[test]
    fn walls_infill_and_surfaces_with_their_own_filament() {
        let keys = ["outer_wall_filament_id", "inner_wall_filament_id", "sparse_infill_filament_id", "internal_solid_filament_id", "top_surface_filament_id", "bottom_surface_filament_id", "wall_filament"];
        for k in keys {
            let line = format!("<metadata key=\"{k}\" value=\"2\"/>\n");
            assert_eq!(renumber_settings(&line, &[1, 4]), line.replace("\"2\"", "\"4\""));
            // 0 is the object's own.
            let own = line.replace("\"2\"", "\"0\"");
            assert_eq!(renumber_settings(&own, &[3, 4]), own);
        }
        let model = r#"<model><resources><object id="1"><mesh><vertices><vertex x="0" y="0" z="0"/></vertices></mesh></object></resources></model>"#;
        let settings = "<config>\n<object id=\"1\">\n<metadata key=\"extruder\" value=\"1\"/>\n<metadata key=\"top_surface_filament_id\" value=\"3\"/>\n</object>\n</config>";
        let cfg = serde_json::to_vec(&json!({ "filament_settings_id": ["A", "B", "C", "D"], "outer_wall_filament_id": "4", "inner_wall_filament_id": "0" })).unwrap();
        let z = zip_deflated(&[("3D/3dmodel.model", model.as_bytes()), ("Metadata/model_settings.config", settings.as_bytes()), ("Metadata/project_settings.config", &cfg)]);
        assert_eq!(read_project(&z).unwrap().used, [true, false, true, true]);
    }

    #[test]
    fn paint_strings_are_renumbered() {
        // 1 -> 3, 2 -> 1: "4" (state 1) becomes "0C"; "8" (state 2) becomes "4".
        assert_eq!(remap_paint("4", &[3, 1]), "0C");
        assert_eq!(remap_paint("8", &[3, 1]), "4");
        assert_eq!(paint_states(&remap_paint("0843", &[3, 1])), [3, 1]);
        // 4 -> 1 shrinks a long leaf.
        assert_eq!(remap_paint("1C", &[1, 2, 3, 1]), "4");
        // Extended states 17, 18, 19, 32: whole triangles and inside a split.
        let mut map: Vec<usize> = (1..=32).collect();
        map[0] = 17;
        map[1] = 18;
        map[2] = 19;
        map[3] = 32;
        assert_eq!(remap_paint("4", &map), "EC");
        assert_eq!(remap_paint("8", &map), "0FC");
        assert_eq!(remap_paint("0C", &map), "1FC");
        assert_eq!(remap_paint("1C", &map), "EFC");
        // Round-trip identity on 17, 18, 19, 32.
        let id: Vec<usize> = (1..=32).collect();
        assert_eq!(remap_paint("EC", &id), "EC");
        assert_eq!(remap_paint("0FC", &id), "0FC");
        assert_eq!(remap_paint("1FC", &id), "1FC");
        assert_eq!(remap_paint("EFC", &id), "EFC");
        // Inside a 3-side split (4 leaves: 17, 18, 19, 32 -> 32, 19, 18, 17).
        let mut swap: Vec<usize> = (1..=32).collect();
        swap[16] = 32;
        swap[17] = 19;
        swap[18] = 18;
        swap[31] = 17;
        let remapped = remap_paint("EFC1FC0FCEC3", &swap);
        assert_eq!(remapped, "EC0FC1FCEFC3");
        assert_eq!(paint_states(&remapped), [32, 19, 18, 17]);
        // Remapping from and to numbers > 32, including inside a split triangle.
        let mut wide: Vec<usize> = (1..=60).collect();
        wide[0] = 33;   // 1 -> 33 ("0FFC")
        wide[1] = 48;   // 2 -> 48 ("0FFFC")
        wide[32] = 2;   // 33 -> 2 ("8")
        wide[36] = 47;  // 37 -> 47 ("EFFC")
        wide[47] = 37;  // 48 -> 37 ("4FFC")
        assert_eq!(remap_paint("4", &wide), "0FFC");
        assert_eq!(remap_paint("8", &wide), "0FFFC");
        assert_eq!(remap_paint("0FFC", &wide), "8");
        assert_eq!(remap_paint("4FFC", &wide), "EFFC");
        // 3-side split: [1, 33, 37, 48] -> [33, 2, 47, 37].
        let split_in = "0FFFC4FFC0FFC43";
        let split_out = remap_paint(split_in, &wide);
        assert_eq!(split_out, "4FFCEFFC80FFC3");
        assert_eq!(paint_states(&split_out), [33, 2, 47, 37]);
    }

    #[test]
    fn filaments_follow_the_new_printers_slots() {
        // Original: 1 PLA black, 2 PLA green, 3 PETG green. The new printer's slots:
        // 1 TPU black (not used), 2 PETG white, 3 empty, 4 PETG grey. Old 1 -> 4, 2 -> 2, 3 -> 4.
        let model = r#"<model><metadata name="Application">BambuStudio-02.04.00.70</metadata><resources><object id="1" name="Cube"><mesh><vertices><vertex x="0" y="0" z="0"/></vertices><triangles><triangle v1="0" v2="0" v3="0" paint_color="8"/><triangle v1="0" v2="0" v3="0" paint_color="0C"/></triangles></mesh></object></resources></model>"#;
        let settings = "<config>\n<object id=\"1\">\n<metadata key=\"extruder\" value=\"1\"/>\n<part id=\"1\" subtype=\"normal_part\">\n<metadata key=\"extruder\" value=\"3\"/>\n<metadata key=\"wall_loops\" value=\"3\"/>\n</part>\n</object>\n</config>\n";
        let layers = "<custom_gcodes_per_layer>\n<plate>\n<layer top_z=\"2\" type=\"0\" extruder=\"2\" color=\"#00FF00\"/>\n</plate>\n</custom_gcodes_per_layer>\n";
        let z = zip_deflated(&[("3D/3dmodel.model", model.as_bytes()), ("Metadata/model_settings.config", settings.as_bytes()), ("Metadata/custom_gcode_per_print_z.xml", layers.as_bytes())]);
        let t = Target { app: "BambuStudio-2.0.0.7".into(), client: None };
        let out = transmogrify_3mf(&z, &t, &Map::new(), &[4, 2, 4]).unwrap();
        let m = String::from_utf8(unzip(&out, "3D/3dmodel.model").unwrap()).unwrap();
        assert!(m.contains("paint_color=\"8\""), "{m}");
        assert!(m.contains("paint_color=\"1C\""), "{m}");
        let s = String::from_utf8(unzip(&out, "Metadata/model_settings.config").unwrap()).unwrap();
        assert!(s.contains("<metadata key=\"extruder\" value=\"4\"/>\n<part"), "{s}");
        assert!(s.contains("<metadata key=\"extruder\" value=\"4\"/>\n<metadata key=\"wall_loops\" value=\"3\"/>"), "{s}");
        let l = String::from_utf8(unzip(&out, "Metadata/custom_gcode_per_print_z.xml").unwrap()).unwrap();
        assert!(l.contains("extruder=\"2\""));
        // Slot 1 (the TPU) and 3 (empty) are used by nothing.
        let cfg = serde_json::to_vec(&json!({ "filament_settings_id": ["TPU", "PETG white", "Empty", "PETG grey"] })).unwrap();
        let names: Vec<String> = zip_names(&out).unwrap();
        let files: Vec<(String, Vec<u8>)> = names.iter().filter(|n| !n.ends_with('/')).map(|n| (n.clone(), unzip(&out, n).unwrap())).collect();
        let mut refs: Vec<(&str, &[u8])> = files.iter().map(|(n, b)| (n.as_str(), b.as_slice())).collect();
        refs.retain(|(n, _)| *n != "Metadata/project_settings.config");
        refs.push(("Metadata/project_settings.config", &cfg));
        assert_eq!(read_project(&zip_deflated(&refs)).unwrap().used, [false, true, false, true]);
    }

    #[test]
    fn objects_follow_their_plate_to_a_bigger_bed() {
        // Three plates on an A1 (256): two columns. Object 2 on plate 2, object 3 on plate 3.
        let model = r#"<model><metadata name="Application">BambuStudio-02.04.00.70</metadata><resources></resources><build><item objectid="1" transform="1 0 0 0 1 0 0 0 1 128 128 10" printable="1"/><item objectid="2" transform="1 0 0 0 1 0 0 0 1 435.2 100 5" printable="1"/><item objectid="3" transform="1 0 0 0 1 0 0 0 1 128 -179.2 5" printable="1"/></build></model>"#;
        let settings = "<config>\n<plate>\n<metadata key=\"plater_id\" value=\"1\"/>\n<model_instance>\n<metadata key=\"object_id\" value=\"1\"/>\n<metadata key=\"instance_id\" value=\"0\"/>\n</model_instance>\n</plate>\n<plate>\n<metadata key=\"plater_id\" value=\"2\"/>\n<model_instance>\n<metadata key=\"object_id\" value=\"2\"/>\n<metadata key=\"instance_id\" value=\"0\"/>\n</model_instance>\n</plate>\n<plate>\n<metadata key=\"plater_id\" value=\"3\"/>\n<model_instance>\n<metadata key=\"object_id\" value=\"3\"/>\n<metadata key=\"instance_id\" value=\"0\"/>\n</model_instance>\n</plate>\n</config>\n";
        let old = serde_json::to_vec(&json!({ "printable_area": ["0x0", "256x0", "256x256", "0x256"] })).unwrap();
        let z = zip_deflated(&[("3D/3dmodel.model", model.as_bytes()), ("Metadata/model_settings.config", settings.as_bytes()), ("Metadata/project_settings.config", &old)]);
        let mut cfg = Map::new();
        cfg.insert("printable_area".into(), json!(["0x0", "300x0", "300x300", "0x300"]));
        let t = Target { app: "BambuStudio-2.0.0.7".into(), client: None };
        let out = transmogrify_3mf(&z, &t, &cfg, &[]).unwrap();
        let m = String::from_utf8(unzip(&out, "3D/3dmodel.model").unwrap()).unwrap();
        // Plate 1: centred (128,128 on 256 -> 150,150 on 300).
        assert!(m.contains("transform=\"1 0 0 0 1 0 0 0 1 150 150 10\""), "{m}");
        // Plate 2 starts at 300*1.2 = 360: 435.2-307.2 = 128 from its corner, so 360+150.
        assert!(m.contains("transform=\"1 0 0 0 1 0 0 0 1 510 122 5\""), "{m}");
        // Plate 3 (row 2) starts at y = -360.
        assert!(m.contains("transform=\"1 0 0 0 1 0 0 0 1 150 -210 5\""), "{m}");
    }

    #[test]
    fn keeps_models_and_replaces_settings() {
        let orig = painted_project();
        let mut cfg = Map::new();
        cfg.insert(
            "printer_settings_id".into(),
            json!("Anycubic Kobra S1 Max 0.4 nozzle"),
        );
        let t = Target {
            app: "OrcaSlicer-2.3.1".into(),
            client: None,
        };
        let out = transmogrify_3mf(&orig, &t, &cfg, &[]).unwrap();
        let names = zip_names(&out).unwrap();
        assert!(!names.iter().any(|n| n.ends_with(".gcode")));
        assert!(names.contains(&"Metadata/plate_1.png".to_string()));
        let model = String::from_utf8(unzip(&out, "3D/3dmodel.model").unwrap()).unwrap();
        assert!(model.contains("paint_color=\"4\""));
        assert!(model.contains("<metadata name=\"Application\">OrcaSlicer-2.3.1</metadata>"));
        assert!(model.contains("<metadata name=\"OrcaSlicer\">2.3.1</metadata>"));
        let s = String::from_utf8(unzip(&out, "Metadata/model_settings.config").unwrap()).unwrap();
        assert!(s.contains("value=\"2\""));
        let c: Map<String, Value> =
            serde_json::from_slice(&unzip(&out, "Metadata/project_settings.config").unwrap())
                .unwrap();
        assert_eq!(
            c["printer_settings_id"],
            json!("Anycubic Kobra S1 Max 0.4 nozzle")
        );
        assert_eq!(c["version"], json!("2.3.1"));
        // The original is untouched by design (it's only read).
        assert_eq!(
            read_project(&orig).unwrap().printer,
            "Bambu Lab A1 0.4 nozzle"
        );
    }

    #[test]
    fn never_part_of_a_file() {
        let model = "<model>".to_string() + &"<vertex x=\"1\"/>".repeat(1000) + "</model>";
        let settings = serde_json::to_vec(&json!({ "layer_height": "0.2" })).unwrap();
        let z = zip_deflated(&[("3D/3dmodel.model", b"<model/>"), ("3D/Objects/big.model", model.as_bytes()), ("Metadata/project_settings.config", &settings)]);
        assert_eq!(unzip(&z, "3D/Objects/big.model").unwrap(), model.as_bytes());
        let size = model.len() as u64;
        assert!(unzip_up_to(&z, "3D/Objects/big.model", size).is_ok());
        let e = unzip_up_to(&z, "3D/Objects/big.model", size - 1).unwrap_err();
        assert!(e.contains("too large") && e.contains("big.model"), "{e}");
        // A file whose size is wrong in the zip, or whose data stops short, is refused, not cut.
        let at = z.windows(20).rposition(|w| w == b"3D/Objects/big.model").unwrap() - 46 + 24;
        for wrong in [size as u32 - 5, size as u32 + 5] {
            let mut bad = z.clone();
            bad[at..at + 4].copy_from_slice(&wrong.to_le_bytes());
            assert!(unzip(&bad, "3D/Objects/big.model").is_none());
            assert!(read_project(&bad).unwrap_err().contains("big.model"));
            let target = Target { app: "OrcaSlicer-2.5.5".into(), client: None };
            assert!(transmogrify_3mf(&bad, &target, &Map::new(), &[]).unwrap_err().contains("big.model"));
        }
    }
}
