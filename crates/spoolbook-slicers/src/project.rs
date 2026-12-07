//! Starter projects (spec, "Loaded slots in the slicer"): a `.3mf` with no
//! objects, only the printer, process and filament settings, so the slicer
//! opens a blank plate already set up for a printer and the spools in it.
//! The slicer's own settings files are never touched.

use serde_json::{Map, Value};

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
        if !k.starts_with("compatible_") {
            out.insert(k, v);
        }
    }
    // Except the process's own list, which the slicers keep under this name.
    if let Some(v) = process.settings.get("compatible_printers").filter(|v| v.as_array().is_some_and(|a| !a.is_empty())) {
        out.insert("print_compatible_printers".into(), v.clone());
    }
    // Which printers and processes a filament suits only matters for its own preset.
    let per: Vec<Map<String, Value>> = slots
        .iter()
        .map(|s| settings_of(&s.preset.settings).into_iter().filter(|(k, _)| !k.starts_with("compatible_") && k != "filament_id").collect())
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
        let printer = m(json!({ "name": "Bambu Lab A1 0.4 nozzle", "inherits": "fdm_bbl", "nozzle_diameter": ["0.4"], "printable_area": ["0x0", "256x0", "256x256", "0x256"] }));
        let process = m(json!({ "name": "0.20mm Standard @BBL A1", "layer_height": "0.2" }));
        let a = Slot {
            preset: Preset { name: "Inland PLA @BBL A1".into(), settings: m(json!({ "name": "x", "nozzle_temperature": ["215"], "filament_flow_ratio": ["0.98"], "filament_id": "GFL99" })), inherits: "Generic PLA @BBL A1".into(), different: vec!["nozzle_temperature".into(), "filament_flow_ratio".into()] },
            color: "f3e325".into(),
        };
        let b = Slot { preset: Preset::system("SUNLU PETG @BBL A1", m(json!({ "nozzle_temperature": ["245"] }))), color: "#1b1b1b".into() };
        let c = project_config(&Preset::system("Bambu Lab A1 0.4 nozzle", printer), &Preset::system("0.20mm Standard @BBL A1", process), &[a, b]);
        assert_eq!(c["nozzle_temperature"], json!(["215", "245"]));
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

/// One file out of a zip (stored or deflated).
pub fn unzip(bytes: &[u8], want: &str) -> Option<Vec<u8>> {
    use std::io::Read;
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
        let (csize, usize_, local) = (csize as usize, usize_ as usize, local as usize);
        let name = std::str::from_utf8(bytes.get(at + 46..at + 46 + nlen)?).ok()?;
        if name.eq_ignore_ascii_case(want) {
            let lnlen = u16_at(local + 26)? as usize;
            let lelen = u16_at(local + 28)? as usize;
            let start = local + 30 + lnlen + lelen;
            let data = bytes.get(start..start + csize)?;
            return match method {
                0 => Some(data.to_vec()),
                8 => {
                    let mut out = Vec::with_capacity(usize_.min(64 << 20));
                    flate2::read::DeflateDecoder::new(data).take(256 << 20).read_to_end(&mut out).ok()?;
                    Some(out)
                }
                _ => None,
            };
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

/// A project with objects: the model, each object's own settings, and the
/// project settings, for the slicer named by `app` (see [`starter_3mf`]).
pub fn test_3mf(target: &Target, title: &str, config: &Map<String, Value>, objects: &[TestObject]) -> Vec<u8> {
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
        let _ = writeln!(settings, "  <object id=\"{id}\">\n    <metadata key=\"name\" value=\"{}\"/>\n    <metadata key=\"extruder\" value=\"1\"/>", xml_escape(&o.mesh.name));
        for (k, v) in &o.settings {
            let _ = writeln!(settings, "    <metadata key=\"{}\" value=\"{}\"/>", xml_escape(k), xml_escape(v));
        }
        let _ = writeln!(settings, "    <part id=\"{id}\" subtype=\"normal_part\">\n      <metadata key=\"name\" value=\"{}\"/>\n    </part>\n  </object>", xml_escape(&o.mesh.name));
    }
    model.push_str(" </resources>\n <build>\n");
    for i in 0..objects.len() {
        let _ = writeln!(model, "  <item objectid=\"{}\" printable=\"1\"/>", i + 1);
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
}
