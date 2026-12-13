//! OrcaSlicer's packed vendor presets (`<Vendor>.opc`, OrcaSlicer 2.5 and
//! later): one file per vendor in place of thousands of JSON files, both in
//! the app's `profiles` folder and in its `system` folder.
//!
//! The layout is Orca's own (`PresetCacheFormat.cpp`, cache version 2): a
//! 20-byte header (magic "ZCRO", version, body size, CRC-32), then a cereal
//! binary body: the version again, vendor name and profile version, a
//! dictionary of setting names, their types and enum value names, the vendor's
//! printer models, then the process, filament and machine presets, each as its
//! name, its own settings (not inherited ones) and its `inherits`.
//!
//! Presets come back as the JSON a vendor folder would hold, settings in
//! Orca's text form ("0.2", ["215"], "0,0" for one point, ["0x0", "350x0"]
//! for a list of points, "50%"), so the rest of this crate
//! reads them like any other preset. Anything unexpected stops the read: a
//! file this can't follow is skipped, never half read.

use serde_json::{Map, Value};

const MAGIC: u32 = 0x4F52_435A; // "ZCRO" on disk
const VERSION: u32 = 2;
/// Every length is checked against what's left, and these caps keep a damaged
/// file from asking for absurd amounts of memory.
const MAX_FILE: usize = 128 << 20;

const VECTOR: u16 = 0x4000;
const FLOAT: u16 = 1;
const INT: u16 = 2;
const STRING: u16 = 3;
const PERCENT: u16 = 4;
const FLOAT_OR_PERCENT: u16 = 5;
const POINT: u16 = 6;
const POINT3: u16 = 7;
const BOOL: u16 = 8;
const ENUM: u16 = 9;
const POINTS_GROUPS: u16 = 10 + VECTOR;
const INTS_GROUPS: u16 = 11 + VECTOR;

/// One preset out of a pack: its kind ("process", "filament", "machine"),
/// name, and the preset as JSON.
#[derive(Debug, Clone)]
pub struct Packed {
    pub kind: &'static str,
    pub name: String,
    pub preset: Map<String, Value>,
}

/// The vendor's name and profile version, and its presets.
#[derive(Debug, Clone)]
pub struct Pack {
    pub vendor: String,
    pub version: String,
    pub presets: Vec<Packed>,
}

/// Whether these bytes start like a pack.
pub fn is_pack(bytes: &[u8]) -> bool {
    bytes.len() >= 8 && u32::from_le_bytes(bytes[0..4].try_into().unwrap()) == MAGIC && u32::from_le_bytes(bytes[4..8].try_into().unwrap()) == VERSION
}

/// Reads a whole pack, or says why it couldn't.
pub fn read(bytes: &[u8]) -> Result<Pack, String> {
    if bytes.len() > MAX_FILE {
        return Err("too big".into());
    }
    if bytes.len() < 20 || !is_pack(bytes) {
        return Err("not an Orca preset pack this version of SpoolBook knows".into());
    }
    let size = u64::from_le_bytes(bytes[8..16].try_into().unwrap());
    let crc = u32::from_le_bytes(bytes[16..20].try_into().unwrap());
    let body = &bytes[20..];
    if size != body.len() as u64 {
        return Err("size doesn't match".into());
    }
    if crate::project::crc32(body) != crc {
        return Err("damaged (checksum)".into());
    }
    let mut r = Reader { b: body, at: 0 };
    if r.u32()? != VERSION {
        return Err("unknown pack version".into());
    }
    let vendor = r.string()?;
    let version = r.string()?;
    let dict = Dict::read(&mut r)?;
    skip_vendor_map(&mut r)?;
    let mut presets = Vec::new();
    for kind in ["process", "filament", "machine"] {
        let n = r.u32()?;
        for _ in 0..n {
            presets.push(read_entry(&mut r, &dict, kind)?);
        }
    }
    Ok(Pack { vendor, version, presets })
}

struct Reader<'a> {
    b: &'a [u8],
    at: usize,
}

impl Reader<'_> {
    fn take(&mut self, n: usize) -> Result<&[u8], String> {
        let end = self.at.checked_add(n).filter(|e| *e <= self.b.len()).ok_or("ends early")?;
        let s = &self.b[self.at..end];
        self.at = end;
        Ok(s)
    }
    fn u8(&mut self) -> Result<u8, String> {
        Ok(self.take(1)?[0])
    }
    fn u16(&mut self) -> Result<u16, String> {
        Ok(u16::from_le_bytes(self.take(2)?.try_into().unwrap()))
    }
    fn u32(&mut self) -> Result<u32, String> {
        Ok(u32::from_le_bytes(self.take(4)?.try_into().unwrap()))
    }
    fn i32(&mut self) -> Result<i32, String> {
        Ok(i32::from_le_bytes(self.take(4)?.try_into().unwrap()))
    }
    fn u64(&mut self) -> Result<u64, String> {
        Ok(u64::from_le_bytes(self.take(8)?.try_into().unwrap()))
    }
    fn f64(&mut self) -> Result<f64, String> {
        Ok(f64::from_le_bytes(self.take(8)?.try_into().unwrap()))
    }
    /// A count that the rest of the file must be able to hold, at `each` bytes apiece.
    fn count(&mut self, each: usize) -> Result<usize, String> {
        let n = self.u64()?;
        let left = (self.b.len() - self.at) as u64;
        if n.saturating_mul(each.max(1) as u64) > left {
            return Err("count past the end".into());
        }
        Ok(n as usize)
    }
    fn string(&mut self) -> Result<String, String> {
        let n = self.count(1)?;
        Ok(String::from_utf8_lossy(self.take(n)?).into_owned())
    }
    fn strings(&mut self) -> Result<Vec<String>, String> {
        let n = self.count(8)?;
        (0..n).map(|_| self.string()).collect()
    }
}

struct Dict {
    keys: Vec<String>,
    types: Vec<u16>,
    enums: Vec<String>,
}

impl Dict {
    fn read(r: &mut Reader) -> Result<Dict, String> {
        let keys = r.strings()?;
        let n = r.count(2)?;
        let types = (0..n).map(|_| r.u16()).collect::<Result<Vec<_>, _>>()?;
        let enums = r.strings()?;
        if keys.len() != types.len() || enums.first().map(|e| !e.is_empty()).unwrap_or(true) {
            return Err("bad dictionary".into());
        }
        Ok(Dict { keys, types, enums })
    }
}

/// The vendor's own profile (name, version, printer models): read past it.
fn skip_vendor_map(r: &mut Reader) -> Result<(), String> {
    let vendors = r.count(8)?;
    for _ in 0..vendors {
        r.string()?; // key
        for _ in 0..5 {
            r.string()?; // name, id, config_version, update url, changelog url
        }
        let models = r.count(8)?;
        for _ in 0..models {
            r.string()?; // id
            r.string()?; // name
            r.string()?; // model_id
            r.u8()?; // technology
            r.string()?; // family
            r.strings()?; // variants (one name each)
            r.strings()?; // default_materials
            r.strings()?; // not_support_bed_types
            for _ in 0..9 {
                r.string()?; // bed model, textures, rects, hotend model
            }
        }
        r.strings()?; // default_filaments
        r.strings()?; // default_sla_materials
    }
    Ok(())
}

fn read_entry(r: &mut Reader, dict: &Dict, kind: &'static str) -> Result<Packed, String> {
    let name = r.string()?;
    let _sub_path = r.string()?;
    let mut preset = Map::new();
    let n = r.u32()?;
    for _ in 0..n {
        let idx = r.u16()? as usize;
        let (key, ty) = match (dict.keys.get(idx), dict.types.get(idx)) {
            (Some(k), Some(t)) => (k, *t),
            _ => return Err("setting index past the dictionary".into()),
        };
        let v = read_value(r, dict, ty)?;
        preset.insert(key.clone(), v);
    }
    let inherits = r.string()?;
    let includes = r.strings()?;
    let _description = r.string()?;
    let instantiation = r.string()?;
    let setting_id = r.string()?;
    let filament_id = r.string()?;
    let renamed_from = r.strings()?;
    let mut put = |k: &str, v: Value| {
        preset.insert(k.into(), v);
    };
    put("type", Value::String(kind.into()));
    put("name", Value::String(name.clone()));
    put("from", Value::String("system".into()));
    put("inherits", Value::String(inherits));
    if !includes.is_empty() {
        put("include", Value::Array(includes.into_iter().map(Value::String).collect()));
    }
    if !instantiation.is_empty() {
        put("instantiation", Value::String(instantiation));
    }
    if !setting_id.is_empty() {
        put("setting_id", Value::String(setting_id));
    }
    if !filament_id.is_empty() {
        put("filament_id", Value::String(filament_id));
    }
    if !renamed_from.is_empty() {
        put("renamed_from", Value::Array(renamed_from.into_iter().map(Value::String).collect()));
    }
    Ok(Packed { kind, name, preset })
}

/// A number as Orca writes it: "0.2", "15", "1.05".
fn num(v: f64) -> String {
    if v.is_nan() {
        return "nil".into();
    }
    if v == v.trunc() && v.abs() < 1e15 {
        return format!("{}", v as i64);
    }
    format!("{v}")
}

fn read_value(r: &mut Reader, dict: &Dict, ty: u16) -> Result<Value, String> {
    let s = |x: String| Value::String(x);
    let list = |v: Vec<String>| Value::Array(v.into_iter().map(Value::String).collect());
    Ok(match ty {
        FLOAT => s(num(r.f64()?)),
        INT => s(r.i32()?.to_string()),
        STRING => s(r.string()?),
        PERCENT => s(format!("{}%", num(r.f64()?))),
        FLOAT_OR_PERCENT => {
            let v = r.f64()?;
            let pct = r.u8()? != 0;
            s(if pct { format!("{}%", num(v)) } else { num(v) })
        }
        POINT => {
            let (x, y) = (r.f64()?, r.f64()?);
            s(format!("{},{}", num(x), num(y)))
        }
        POINT3 => {
            let (x, y, z) = (r.f64()?, r.f64()?, r.f64()?);
            s(format!("{},{},{}", num(x), num(y), num(z)))
        }
        BOOL => s(if r.u8()? != 0 { "1" } else { "0" }.into()),
        ENUM | 0x4009 => {
            let n = r.u32()? as usize;
            if n > r.b.len() - r.at {
                return Err("enum count past the end".into());
            }
            let mut names = Vec::with_capacity(n);
            for _ in 0..n {
                let i = r.u16()? as usize;
                if i == 0 {
                    let raw = r.i32()?;
                    names.push(if raw == i32::MAX { "nil".into() } else { raw.to_string() });
                } else {
                    names.push(dict.enums.get(i).cloned().ok_or("enum value past the dictionary")?);
                }
            }
            if ty == ENUM {
                s(names.into_iter().next().unwrap_or_default())
            } else {
                list(names)
            }
        }
        x if x == FLOAT + VECTOR => {
            let n = r.count(8)?;
            list((0..n).map(|_| r.f64().map(num)).collect::<Result<_, _>>()?)
        }
        x if x == INT + VECTOR => {
            let n = r.count(4)?;
            list((0..n).map(|_| r.i32().map(|v| if v == i32::MAX { "nil".into() } else { v.to_string() })).collect::<Result<_, _>>()?)
        }
        x if x == STRING + VECTOR => list(r.strings()?),
        x if x == PERCENT + VECTOR => {
            let n = r.count(8)?;
            list((0..n).map(|_| r.f64().map(|v| if v.is_nan() { "nil".into() } else { format!("{}%", num(v)) })).collect::<Result<_, _>>()?)
        }
        x if x == FLOAT_OR_PERCENT + VECTOR => {
            let n = r.count(9)?;
            let mut out = Vec::with_capacity(n);
            for _ in 0..n {
                let v = r.f64()?;
                let pct = r.u8()? != 0;
                out.push(if v.is_nan() { "nil".into() } else if pct { format!("{}%", num(v)) } else { num(v) });
            }
            list(out)
        }
        x if x == POINT + VECTOR => {
            let n = r.count(16)?;
            list((0..n).map(|_| Ok::<_, String>(format!("{}x{}", num(r.f64()?), num(r.f64()?)))).collect::<Result<_, _>>()?)
        }
        x if x == BOOL + VECTOR => {
            let n = r.count(1)?;
            list(r.take(n)?.iter().map(|b| match b { 0 => "0", 255 => "nil", _ => "1" }.to_string()).collect())
        }
        POINTS_GROUPS => {
            let n = r.count(8)?;
            let mut out = Vec::with_capacity(n);
            for _ in 0..n {
                let m = r.count(16)?;
                let pts: Vec<String> = (0..m).map(|_| Ok::<_, String>(format!("{}x{}", num(r.f64()?), num(r.f64()?)))).collect::<Result<_, _>>()?;
                out.push(pts.join(","));
            }
            list(out)
        }
        INTS_GROUPS => {
            let n = r.count(8)?;
            let mut out = Vec::with_capacity(n);
            for _ in 0..n {
                let m = r.count(4)?;
                let v: Vec<String> = (0..m).map(|_| r.i32().map(|x| x.to_string())).collect::<Result<_, _>>()?;
                out.push(v.join(","));
            }
            list(out)
        }
        other => return Err(format!("unknown setting type {other}")),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A small pack written the way Orca writes one.
    fn pack() -> Vec<u8> {
        let mut b = Vec::new();
        let st = |b: &mut Vec<u8>, s: &str| {
            b.extend_from_slice(&(s.len() as u64).to_le_bytes());
            b.extend_from_slice(s.as_bytes());
        };
        let strs = |b: &mut Vec<u8>, v: &[&str]| {
            b.extend_from_slice(&(v.len() as u64).to_le_bytes());
            for s in v {
                b.extend_from_slice(&(s.len() as u64).to_le_bytes());
                b.extend_from_slice(s.as_bytes());
            }
        };
        b.extend_from_slice(&2u32.to_le_bytes());
        st(&mut b, "Anycubic");
        st(&mut b, "2.4.0.11");
        // dictionary
        strs(&mut b, &["layer_height", "compatible_printers", "nozzle_temperature", "printable_area", "wall_generator", "enable_arc_fitting", "bed_mesh_max"]);
        b.extend_from_slice(&7u64.to_le_bytes());
        for t in [FLOAT, STRING + VECTOR, INT + VECTOR, POINT + VECTOR, ENUM, BOOL, POINT] {
            b.extend_from_slice(&t.to_le_bytes());
        }
        strs(&mut b, &["", "arachne"]);
        // vendor map: one vendor, one model
        b.extend_from_slice(&1u64.to_le_bytes());
        st(&mut b, "Anycubic");
        for s in ["Anycubic", "Anycubic", "2.4.0.11", "", ""] {
            st(&mut b, s);
        }
        b.extend_from_slice(&1u64.to_le_bytes());
        for s in ["Anycubic Kobra S1 Max", "Anycubic Kobra S1 Max", ""] {
            st(&mut b, s);
        }
        b.push(0);
        st(&mut b, "Anycubic");
        strs(&mut b, &["0.4"]);
        strs(&mut b, &[]);
        strs(&mut b, &[]);
        for _ in 0..9 {
            st(&mut b, "");
        }
        strs(&mut b, &[]);
        strs(&mut b, &[]);
        // one process
        b.extend_from_slice(&1u32.to_le_bytes());
        st(&mut b, "0.20mm Standard @Anycubic Kobra S1 Max 0.4 nozzle");
        st(&mut b, "process/x.json");
        b.extend_from_slice(&4u32.to_le_bytes());
        b.extend_from_slice(&0u16.to_le_bytes());
        b.extend_from_slice(&0.2f64.to_le_bytes());
        b.extend_from_slice(&1u16.to_le_bytes());
        strs(&mut b, &["Anycubic Kobra S1 Max 0.4 nozzle"]);
        b.extend_from_slice(&4u16.to_le_bytes());
        b.extend_from_slice(&1u32.to_le_bytes());
        b.extend_from_slice(&1u16.to_le_bytes());
        b.extend_from_slice(&5u16.to_le_bytes());
        b.push(1);
        st(&mut b, "fdm_process_common");
        strs(&mut b, &[]);
        st(&mut b, "");
        st(&mut b, "true");
        st(&mut b, "GP004");
        st(&mut b, "");
        strs(&mut b, &[]);
        // no filaments; one machine
        b.extend_from_slice(&0u32.to_le_bytes());
        b.extend_from_slice(&1u32.to_le_bytes());
        st(&mut b, "Anycubic Kobra S1 Max 0.4 nozzle");
        st(&mut b, "machine/x.json");
        b.extend_from_slice(&3u32.to_le_bytes());
        b.extend_from_slice(&6u16.to_le_bytes());
        for v in [250.5f64, 0.0] {
            b.extend_from_slice(&v.to_le_bytes());
        }
        b.extend_from_slice(&3u16.to_le_bytes());
        b.extend_from_slice(&2u64.to_le_bytes());
        for v in [0.0f64, 0.0, 350.0, 0.0] {
            b.extend_from_slice(&v.to_le_bytes());
        }
        b.extend_from_slice(&2u16.to_le_bytes());
        b.extend_from_slice(&1u64.to_le_bytes());
        b.extend_from_slice(&i32::MAX.to_le_bytes());
        st(&mut b, "");
        strs(&mut b, &[]);
        for s in ["", "true", "", ""] {
            st(&mut b, s);
        }
        strs(&mut b, &[]);
        b.extend_from_slice(&0u64.to_le_bytes()); // parse errors
        let mut file = Vec::new();
        file.extend_from_slice(&MAGIC.to_le_bytes());
        file.extend_from_slice(&VERSION.to_le_bytes());
        file.extend_from_slice(&(b.len() as u64).to_le_bytes());
        file.extend_from_slice(&crate::project::crc32(&b).to_le_bytes());
        file.extend_from_slice(&b);
        file
    }

    #[test]
    fn reads_a_pack() {
        let p = read(&pack()).unwrap();
        assert_eq!((p.vendor.as_str(), p.version.as_str()), ("Anycubic", "2.4.0.11"));
        assert_eq!(p.presets.len(), 2);
        let proc_ = &p.presets[0];
        assert_eq!(proc_.kind, "process");
        assert_eq!(proc_.preset["layer_height"], "0.2");
        assert_eq!(proc_.preset["compatible_printers"], serde_json::json!(["Anycubic Kobra S1 Max 0.4 nozzle"]));
        assert_eq!(proc_.preset["wall_generator"], "arachne");
        assert_eq!(proc_.preset["enable_arc_fitting"], "1");
        assert_eq!(proc_.preset["inherits"], "fdm_process_common");
        assert_eq!(proc_.preset["setting_id"], "GP004");
        let m = &p.presets[1];
        assert_eq!(m.kind, "machine");
        assert_eq!(m.preset["printable_area"], serde_json::json!(["0x0", "350x0"]));
        // One point is "x,y" (Orca refuses "0x0" there and drops the whole project's settings).
        assert_eq!(m.preset["bed_mesh_max"], "250.5,0");
        assert_eq!(m.preset["nozzle_temperature"], serde_json::json!(["nil"]));
    }

    #[test]
    fn refuses_damage() {
        let mut b = pack();
        let n = b.len();
        b[n - 3] ^= 1;
        assert!(read(&b).is_err());
        assert!(read(&pack()[..40]).is_err());
        assert!(read(b"{\"name\":\"x\"}").is_err());
    }
}

#[cfg(test)]
mod real_packs {
    /// Reads packs from a folder named by SPOOLBOOK_OPC_DIR, when set (not in CI).
    #[test]
    fn reads_real_packs() {
        let Some(dir) = std::env::var_os("SPOOLBOOK_OPC_DIR") else { return };
        for e in std::fs::read_dir(dir).unwrap().flatten() {
            if e.path().extension().map(|x| x == "opc").unwrap_or(false) {
                let p = super::read(&std::fs::read(e.path()).unwrap()).unwrap_or_else(|err| panic!("{}: {err}", e.path().display()));
                let count = |k| p.presets.iter().filter(|x| x.kind == k).count();
                eprintln!("{} {}: {} process, {} filament, {} machine", p.vendor, p.version, count("process"), count("filament"), count("machine"));
                if let Some(x) = p.presets.iter().find(|x| x.name == "0.20mm Standard @Anycubic Kobra S1 Max 0.4 nozzle") {
                    eprintln!("{}", serde_json::to_string(&x.preset).unwrap().chars().take(1500).collect::<String>());
                }
            }
        }
    }
}

#[cfg(test)]
mod real_index {
    /// An Orca config folder holding real packs (SPOOLBOOK_OPC_DIR, not in CI).
    #[test]
    fn index_reads_real_packs() {
        let Some(dir) = std::env::var_os("SPOOLBOOK_OPC_DIR") else { return };
        let cfg = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(cfg.path().join("system")).unwrap();
        std::fs::create_dir_all(cfg.path().join("user/default")).unwrap();
        for e in std::fs::read_dir(dir).unwrap().flatten() {
            if e.path().extension().map(|x| x == "opc").unwrap_or(false) {
                std::fs::copy(e.path(), cfg.path().join("system").join(e.file_name())).unwrap();
            }
        }
        let t = std::time::Instant::now();
        let ix = crate::Index::build(cfg.path(), Some("default"));
        eprintln!("indexed {} presets in {:?}", ix.len(), t.elapsed());
        let printer = "Anycubic Kobra S1 Max 0.4 nozzle";
        let procs: Vec<String> = ix.standards("process").into_iter().filter(|s| s.printers.iter().any(|p| p == printer)).map(|s| s.name).collect();
        eprintln!("{} processes for the S1 Max 0.4: {:?}", procs.len(), &procs[..procs.len().min(5)]);
        assert!(procs.iter().any(|p| p == "0.20mm Standard @Anycubic Kobra S1 Max 0.4 nozzle"));
        let flat = ix.resolve("process", "0.20mm Standard @Anycubic Kobra S1 Max 0.4 nozzle").unwrap();
        eprintln!("resolved process: {} settings, layer_height {:?}", flat.len(), flat.get("layer_height"));
        let m = ix.resolve("machine", printer).unwrap();
        eprintln!("machine: {} settings, printable_area {:?}, printer_model {:?}", m.len(), m.get("printable_area"), m.get("printer_model"));
        for (brand, name, mat) in [("Inland", "Inland PLA", "PLA"), ("SUNLU", "SUNLU PETG", "PETG"), ("Anycubic", "Anycubic TPU", "TPU"), ("JAYO", "JAYO ASA", "ASA")] {
            eprintln!("{name}: {:?}", ix.match_filament(brand, name, mat, printer));
        }
        let a1 = "Bambu Lab A1 0.4 nozzle";
        eprintln!("A1 Inland PLA: {:?}", ix.match_filament("Inland", "Inland PLA", "PLA", a1));
        let f = ix.resolve("filament", &ix.match_filament("Inland", "Inland PLA", "PLA", printer).unwrap().0).unwrap();
        eprintln!("filament resolved {} keys, nozzle_temperature {:?}, filament_type {:?}", f.len(), f.get("nozzle_temperature"), f.get("filament_type"));
    }
}

