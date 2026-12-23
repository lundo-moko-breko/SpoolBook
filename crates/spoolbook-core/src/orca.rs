//! OrcaSlicer-family profiles: loading a `resources/profiles` tree, resolving
//! `inherits` chains, and turning the result into SpoolBook Core Lore
//! (reagents and the printer catalog).
//!
//! Orca values are strings or arrays of strings (one per extruder); the
//! helpers here read the first value.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::fs;
use std::path::{Path, PathBuf};

use serde_json::{json, Map, Value};

use crate::error::{Error, Result};
use crate::model::{
    BedTemp, BuildVolume, CatalogPrinter, Drying, Fan, NozzleTemp, Reagent, REAGENT_SCHEMA,
};
use crate::slug::slugify;

/// The vendor folder whose filaments every printer vendor can inherit from.
pub const SHARED_FILAMENT_LIBRARY: &str = "OrcaFilamentLibrary";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum Kind {
    Filament,
    Machine,
    MachineModel,
}

#[derive(Debug, Default)]
pub struct Vendor {
    /// Folder name under `resources/profiles`, e.g. "BBL".
    pub dir: String,
    /// Name from the vendor index, e.g. "Bambulab".
    pub name: String,
    pub version: Option<String>,
    pub profiles: BTreeMap<(Kind, String), Map<String, Value>>,
    pub covers: BTreeSet<String>,
}

/// A loaded `resources/profiles` tree.
#[derive(Debug, Default)]
pub struct ProfileSet {
    pub vendors: BTreeMap<String, Vendor>,
    pub warnings: Vec<String>,
}

impl ProfileSet {
    pub fn load(root: &Path) -> Result<Self> {
        let mut set = ProfileSet::default();
        let rd = fs::read_dir(root).map_err(|e| Error::io(root, e))?;
        let mut dirs: Vec<PathBuf> = rd
            .filter_map(|e| e.ok())
            .map(|e| e.path())
            .filter(|p| p.is_dir())
            .collect();
        dirs.sort();
        for dir in dirs {
            let dir_name = dir.file_name().unwrap().to_string_lossy().into_owned();
            let index = root.join(format!("{dir_name}.json"));
            if !index.is_file() {
                continue;
            }
            let idx = read_json(&index)?;
            let mut vendor = Vendor {
                dir: dir_name.clone(),
                name: idx.get("name").and_then(Value::as_str).unwrap_or(&dir_name).to_string(),
                version: idx.get("version").and_then(Value::as_str).map(str::to_string),
                ..Default::default()
            };
            let mut files = Vec::new();
            collect_json(&dir, &mut files)?;
            for file in files {
                let obj = match read_json(&file) {
                    Ok(o) => o,
                    Err(e) => {
                        set.warnings.push(e.to_string());
                        continue;
                    }
                };
                let kind = match obj.get("type").and_then(Value::as_str) {
                    Some("filament") => Kind::Filament,
                    Some("machine") => Kind::Machine,
                    Some("machine_model") => Kind::MachineModel,
                    _ => continue, // process presets and others aren't needed here
                };
                let Some(name) = obj.get("name").and_then(Value::as_str).map(str::to_string) else {
                    set.warnings.push(format!("{}: no name", file.display()));
                    continue;
                };
                vendor.profiles.insert((kind, name), obj);
            }
            if let Ok(rd) = fs::read_dir(&dir) {
                for e in rd.flatten() {
                    let n = e.file_name().to_string_lossy().into_owned();
                    if n.ends_with("_cover.png") {
                        vendor.covers.insert(n);
                    }
                }
            }
            set.vendors.insert(dir_name, vendor);
        }
        Ok(set)
    }

    fn lookup(&self, vendor: &str, kind: Kind, name: &str) -> Option<&Map<String, Value>> {
        let key = (kind, name.to_string());
        self.vendors
            .get(vendor)
            .and_then(|v| v.profiles.get(&key))
            .or_else(|| {
                (kind == Kind::Filament)
                    .then(|| self.vendors.get(SHARED_FILAMENT_LIBRARY))
                    .flatten()
                    .and_then(|v| v.profiles.get(&key))
            })
    }

    /// The profile with its whole `inherits` chain applied (parents first).
    pub fn resolve(&self, vendor: &str, kind: Kind, name: &str) -> Result<Map<String, Value>> {
        let mut chain = Vec::new();
        let mut seen = BTreeSet::new();
        let mut cur = name.to_string();
        loop {
            if !seen.insert(cur.clone()) {
                return Err(Error::Invalid(format!("{vendor}/{name}: inherits loop at {cur}")));
            }
            let p = self
                .lookup(vendor, kind, &cur)
                .ok_or_else(|| Error::NotFound(format!("{vendor}/{cur} (needed by {name})")))?;
            chain.push(p);
            match p.get("inherits").and_then(Value::as_str) {
                Some(parent) if !parent.is_empty() => cur = parent.to_string(),
                _ => break,
            }
        }
        let mut out = Map::new();
        for p in chain.into_iter().rev() {
            for (k, v) in p {
                out.insert(k.clone(), v.clone());
            }
        }
        out.insert("name".into(), Value::String(name.to_string()));
        Ok(out)
    }
}

fn collect_json(dir: &Path, out: &mut Vec<PathBuf>) -> Result<()> {
    let rd = fs::read_dir(dir).map_err(|e| Error::io(dir, e))?;
    let mut entries: Vec<PathBuf> = rd.filter_map(|e| e.ok()).map(|e| e.path()).collect();
    entries.sort();
    for p in entries {
        if p.is_dir() {
            collect_json(&p, out)?;
        } else if p.extension().is_some_and(|e| e == "json") {
            out.push(p);
        }
    }
    Ok(())
}

fn read_json(path: &Path) -> Result<Map<String, Value>> {
    let bytes = fs::read(path).map_err(|e| Error::io(path, e))?;
    match serde_json::from_slice::<Value>(&bytes) {
        Ok(Value::Object(m)) => Ok(m),
        Ok(_) => Err(Error::Invalid(format!("{}: not a JSON object", path.display()))),
        Err(source) => Err(Error::Json { path: path.display().to_string(), source }),
    }
}

// ---- value helpers ---------------------------------------------------------

/// First string of an Orca value (string or array of strings).
pub fn first_str<'a>(m: &'a Map<String, Value>, key: &str) -> Option<&'a str> {
    let v = m.get(key)?;
    let s = match v {
        Value::String(s) => s.as_str(),
        Value::Array(a) => a.first()?.as_str()?,
        _ => return None,
    };
    let s = s.trim();
    (!s.is_empty() && s != "nil").then_some(s)
}


pub fn num(m: &Map<String, Value>, key: &str) -> Option<f64> {
    let s = first_str(m, key)?;
    let s = s.trim_end_matches('%');
    s.parse::<f64>().ok().filter(|n| n.is_finite())
}

/// Like [`num`] but treats 0 as "not set" (Orca uses 0 for unsupported plates).
fn pos(m: &Map<String, Value>, key: &str) -> Option<f64> {
    num(m, key).filter(|n| *n > 0.0)
}

fn flag(m: &Map<String, Value>, key: &str) -> Option<bool> {
    first_str(m, key).map(|s| s == "1" || s.eq_ignore_ascii_case("true"))
}

fn list(m: &Map<String, Value>, key: &str) -> Vec<String> {
    match m.get(key) {
        Some(Value::String(s)) => s.split(';').map(str::trim).filter(|s| !s.is_empty()).map(String::from).collect(),
        Some(Value::Array(a)) => a.iter().filter_map(Value::as_str).map(String::from).collect(),
        _ => Vec::new(),
    }
}

// ---- import ----------------------------------------------------------------

/// Where a snapshot came from, recorded on every imported record.
#[derive(Debug, Clone)]
pub struct SourceInfo {
    /// Release tag, e.g. "v2.5.3".
    pub tag: String,
    pub commit: Option<String>,
}

#[derive(Debug, Default)]
pub struct Import {
    pub reagents: Vec<Reagent>,
    pub printers: Vec<CatalogPrinter>,
    pub warnings: Vec<String>,
}

/// Name without the "@printer" part: "Bambu PLA Basic @BBL A1" -> "Bambu PLA Basic".
pub fn base_name(preset: &str) -> &str {
    preset.split_once(" @").map(|(b, _)| b).unwrap_or(preset).trim()
}

/// Brand names as people say them, for vendor index names that differ.
fn pretty_brand(s: &str) -> String {
    match s {
        "Bambulab" | "BBL" => "Bambu Lab".into(),
        other => other.to_string(),
    }
}

/// Splits a slicer filament type into a Lore family plus traits:
/// "PLA-CF" -> ("PLA", ["cf"]), "PA6-GF" -> ("PA", ["gf"]).
pub fn family_of(material: &str) -> (String, Vec<String>) {
    let upper = material.trim().to_ascii_uppercase();
    let mut parts = upper.split(['-', ' ']).filter(|p| !p.is_empty());
    let head = parts.next().unwrap_or("OTHER").to_string();
    let mut traits = Vec::new();
    for p in parts {
        match p {
            "CF" => traits.push("cf".to_string()),
            "GF" => traits.push("gf".to_string()),
            "AERO" => traits.push("foaming".to_string()),
            "HT" => traits.push("high_temp".to_string()),
            _ => {}
        }
    }
    let family = match head.as_str() {
        h if h.starts_with("PAHT") => "PA".to_string(),
        h if h.starts_with("PA") && h[2..].chars().all(|c| c.is_ascii_digit()) => "PA".to_string(),
        "NYLON" => "PA".to_string(),
        "PLA+" => {
            traits.push("plus".into());
            "PLA".into()
        }
        h => h.to_string(),
    };
    (family, traits)
}

/// Traits a product name implies ("Silk", "Matte", "High Speed"...).
pub fn name_traits(name: &str) -> Vec<String> {
    let lower = format!(" {} ", name.to_ascii_lowercase().replace(['-', '_', '(', ')'], " "));
    let has = |w: &str| lower.contains(&format!(" {w} "));
    let mut t = Vec::new();
    let mut add = |cond: bool, trait_: &str| {
        if cond && !t.iter().any(|x: &String| x == trait_) {
            t.push(trait_.to_string());
        }
    };
    add(has("silk") || has("slik"), "silk");
    add(has("matte") || has("matt"), "matte");
    add(has("marble") || has("rock") || has("stone"), "speckle");
    add(has("galaxy") || has("sparkle") || has("glitter") || has("starlight"), "glitter");
    add(has("glow") || has("luminous"), "glow");
    add(has("translucent") || has("transparent") || has("clear"), "translucent");
    add(has("wood"), "wood");
    add(has("metal"), "metal");
    add(
        has("hs") || has("hf") || has("hyper") || has("speed") || has("rapid") || has("fast"),
        "high_speed",
    );
    add(lower.contains('+') || has("plus") || has("pro"), "plus");
    add(has("tough"), "tough");
    add(has("rainbow") || has("dual") || has("tri") || has("multicolor") || has("gradient"), "multicolor");
    add(has("cf"), "cf");
    add(has("gf"), "gf");
    add(has("support"), "support");
    for w in lower.split_whitespace() {
        if w.len() == 3 && w.ends_with('a') && w[..2].chars().all(|c| c.is_ascii_digit()) {
            add(true, w); // shore hardness, e.g. "95a"
        }
    }
    t
}

/// Builds reagents and the printer catalog from a loaded profile tree.
///
/// `control` maps (vendor index name, model name) to the control-route summary
/// from `docs/research/data/printer-control.csv`.
pub fn import(set: &ProfileSet, source: &SourceInfo, control: &HashMap<(String, String), String>) -> Import {
    let mut out = Import { warnings: set.warnings.clone(), ..Default::default() };

    // Machine preset name -> printer model name, across all vendors.
    let mut machine_model: HashMap<String, String> = HashMap::new();
    for v in set.vendors.values() {
        for ((kind, name), p) in &v.profiles {
            if *kind == Kind::Machine {
                if let Some(m) = p.get("printer_model").and_then(Value::as_str) {
                    machine_model.insert(name.clone(), m.to_string());
                }
            }
        }
    }

    // ---- reagents: group instantiable filament presets by (vendor, base name)
    struct Member {
        vendor_dir: String,
        preset: String,
        brand: String,
        base: String,
        resolved: Map<String, Value>,
    }
    // Keyed by the would-be id, so "Generic PLA-Silk" and "Generic PLA Silk"
    // (same product, spelled differently by two vendors) become one reagent.
    let mut groups: BTreeMap<String, Vec<Member>> = BTreeMap::new();
    for v in set.vendors.values() {
        for ((kind, name), p) in &v.profiles {
            if *kind != Kind::Filament || p.get("instantiation").and_then(Value::as_str) != Some("true") {
                continue;
            }
            let resolved = match set.resolve(&v.dir, Kind::Filament, name) {
                Ok(r) => r,
                Err(e) => {
                    out.warnings.push(e.to_string());
                    continue;
                }
            };
            let brand = first_str(&resolved, "filament_vendor").unwrap_or("Generic").to_string();
            let base = base_name(name).to_string();
            let key = slugify(&format!("{brand} {}", strip_brand(&base, &brand)));
            groups.entry(key).or_default().push(Member {
                vendor_dir: v.dir.clone(),
                preset: name.clone(),
                brand,
                base,
                resolved,
            });
        }
    }

    let mut used_ids: BTreeSet<String> = BTreeSet::new();
    let mut preset_to_reagent: HashMap<String, String> = HashMap::new();
    for (key, mut members) in groups {
        // The most generic preset represents the product: no printer suffix,
        // then "@System", then presets not tied to specific printers.
        members.sort_by_key(|m| {
            let rank = if !m.preset.contains(" @") {
                0
            } else if m.preset.ends_with("@System") {
                1
            } else if list(&m.resolved, "compatible_printers").is_empty() {
                2
            } else {
                3
            };
            (rank, m.vendor_dir != SHARED_FILAMENT_LIBRARY, m.preset.clone())
        });
        let rep = &members[0].resolved;
        let brand = members[0].brand.clone();
        let base = members[0].base.clone();
        let name = strip_brand(&base, &brand);
        let mut id = key;
        if id.is_empty() {
            out.warnings.push(format!("no id for {brand} {base}"));
            continue;
        }
        if used_ids.contains(&id) {
            let mut n = 2;
            while used_ids.contains(&format!("{id}-{n}")) {
                n += 1;
            }
            id = format!("{id}-{n}");
        }
        used_ids.insert(id.clone());

        let material = first_str(rep, "filament_type").unwrap_or("PLA").to_string();
        let (family, mut traits) = family_of(&material);
        for t in name_traits(&base) {
            if !traits.contains(&t) {
                traits.push(t);
            }
        }
        let hrc = num(rep, "required_nozzle_HRC").unwrap_or(0.0);
        let abrasive = hrc >= 30.0 || traits.iter().any(|t| t == "cf" || t == "gf");
        let is_support = flag(rep, "filament_is_support").unwrap_or(false);
        let soluble = flag(rep, "filament_soluble");

        let mut printers = BTreeSet::new();
        for m in &members {
            for cp in list(&m.resolved, "compatible_printers") {
                printers.insert(machine_model.get(&cp).cloned().unwrap_or(cp));
            }
            preset_to_reagent.insert(m.preset.clone(), id.clone());
        }

        let bed = BedTemp {
            textured_pei: pos(rep, "textured_plate_temp"),
            smooth_pei: pos(rep, "hot_plate_temp"),
            cool_plate: pos(rep, "cool_plate_temp"),
            engineering: pos(rep, "eng_plate_temp"),
            supertack: pos(rep, "supertack_plate_temp"),
            ..Default::default()
        };
        let fan = Fan {
            min: num(rep, "fan_min_speed"),
            max: num(rep, "fan_max_speed"),
            overhang: num(rep, "overhang_fan_speed"),
            ..Default::default()
        };
        let drying = match (pos(rep, "filament_dev_ams_drying_temperature"), pos(rep, "filament_dev_ams_drying_time")) {
            (None, None) => None,
            (temp, hours) => Some(Drying { temp, hours, ..Default::default() }),
        };

        let mut src = json!({
            "kind": "orca",
            "name": "OrcaSlicer bundled profiles",
            "url": "https://github.com/SoftFever/OrcaSlicer",
            "ref": source.tag,
            "vendor_dir": members[0].vendor_dir,
            "preset": members[0].preset,
            "variants": members.len(),
        });
        if let Some(c) = &source.commit {
            src["commit"] = json!(c);
        }
        if let Some(fid) = first_str(rep, "filament_id") {
            src["filament_id"] = json!(fid);
        }
        if !printers.is_empty() {
            src["tuned_for"] = json!(printers);
        }

        out.reagents.push(Reagent {
            id,
            schema: REAGENT_SCHEMA,
            brand: brand.clone(),
            name,
            family,
            material: Some(material),
            traits,
            diameter: num(rep, "filament_diameter"),
            density: pos(rep, "filament_density"),
            nozzle_temp: Some(NozzleTemp {
                min: pos(rep, "nozzle_temperature_range_low"),
                max: pos(rep, "nozzle_temperature_range_high"),
                recommended: pos(rep, "nozzle_temperature"),
                first_layer: pos(rep, "nozzle_temperature_initial_layer"),
                ..Default::default()
            }),
            bed_temp: (bed != BedTemp::default()).then_some(bed),
            chamber_temp: pos(rep, "chamber_temperature"),
            max_volumetric_speed: pos(rep, "filament_max_volumetric_speed"),
            flow_ratio: pos(rep, "filament_flow_ratio"),
            fan: (fan != Fan::default()).then_some(fan),
            drying,
            abrasive: Some(abrasive),
            soluble,
            support_role: is_support.then(|| json!({ "support": true })),
            sources: vec![src],
            ..Default::default()
        });
    }

    // ---- printer catalog
    let mut used_printer_ids = BTreeSet::new();
    for v in set.vendors.values() {
        for ((kind, model_name), model) in &v.profiles {
            if *kind != Kind::MachineModel {
                continue;
            }
            // Machine presets for this model, 0.4 mm first.
            let mut presets: Vec<(&String, Map<String, Value>)> = v
                .profiles
                .iter()
                .filter(|((k, _), p)| {
                    *k == Kind::Machine
                        && p.get("instantiation").and_then(Value::as_str) == Some("true")
                        && p.get("printer_model").and_then(Value::as_str) == Some(model_name.as_str())
                })
                .filter_map(|((_, n), _)| set.resolve(&v.dir, Kind::Machine, n).ok().map(|r| (n, r)))
                .collect();
            presets.sort_by_key(|(n, r)| (first_str(r, "nozzle_diameter") != Some("0.4"), (*n).clone()));
            let main = presets.first().map(|(_, r)| r);

            let mut nozzles: Vec<f64> = list(model, "nozzle_diameter").iter().filter_map(|s| s.parse().ok()).collect();
            nozzles.sort_by(|a, b| a.partial_cmp(b).unwrap());
            nozzles.dedup();

            let build_volume = main.and_then(|r| {
                let (mut x, mut y) = (0.0f64, 0.0f64);
                let pts: Vec<String> = list(r, "printable_area")
                    .iter()
                    .flat_map(|s| s.split(',').map(|p| p.trim().to_string()).collect::<Vec<_>>())
                    .filter(|p| !p.is_empty())
                    .collect();
                for pt in pts {
                    let (px, py) = pt.split_once('x')?;
                    x = x.max(px.trim().parse().ok()?);
                    y = y.max(py.trim().parse().ok()?);
                }
                let z = num(r, "printable_height")?;
                (x > 0.0 && y > 0.0).then_some(BuildVolume { x, y, z })
            });

            let brand = pretty_brand(&v.name);
            let mut id = slugify(model_name);
            if used_printer_ids.contains(&id) {
                id = slugify(&format!("{} {}", v.dir, model_name));
            }
            used_printer_ids.insert(id.clone());

            let default_filaments: Vec<String> = {
                let mut seen = BTreeSet::new();
                list(model, "default_materials")
                    .into_iter()
                    .filter_map(|n| preset_to_reagent.get(&n).cloned())
                    .filter(|id| seen.insert(id.clone()))
                    .collect()
            };
            let control = control
                .get(&(v.name.clone(), model_name.clone()))
                .map(|s| s.split(" | ").map(str::to_string).collect())
                .unwrap_or_default();
            let cover = format!("{model_name}_cover.png");

            let structure = main
                .and_then(|r| first_str(r, "printer_structure"))
                .filter(|s| !s.is_empty() && *s != "undefine")
                .map(str::to_string);
            let bedslinger = structure.as_deref() == Some("i3");
            out.printers.push(CatalogPrinter {
                id,
                brand,
                model: model_name.clone(),
                model_id: model.get("model_id").and_then(Value::as_str).map(str::to_string),
                family: model.get("family").and_then(Value::as_str).map(str::to_string),
                nozzles,
                build_volume,
                default_plate: model.get("default_bed_type").and_then(Value::as_str).map(str::to_string),
                firmware: main.and_then(|r| first_str(r, "gcode_flavor")).map(str::to_string),
                host_type: main.and_then(|r| first_str(r, "host_type")).map(str::to_string),
                max_nozzle_temp: None,
                structure,
                bedslinger,
                chamber_control: main.and_then(|r| flag(r, "support_chamber_temp_control")),
                air_filtration: main.and_then(|r| flag(r, "support_air_filtration")),
                max_speed: main.and_then(|r| pos(r, "machine_max_speed_x")),
                max_accel: main.and_then(|r| pos(r, "machine_max_acceleration_extruding")),
                default_filaments,
                cover: v.covers.contains(&cover).then(|| format!("{}/{}", v.dir, cover)),
                control,
                machine_presets: presets.iter().map(|(n, _)| (*n).clone()).collect(),
                extra: Map::new(),
            });
        }
    }
    out.printers.sort_by(|a, b| (&a.brand, &a.model).cmp(&(&b.brand, &b.model)));
    out
}

/// "SUNLU PETG" with brand "SUNLU" -> "PETG"; "Bambu PLA Basic" with brand
/// "Bambu Lab" -> "PLA Basic". Names that are only the brand stay as they are.
fn strip_brand(base: &str, brand: &str) -> String {
    let lower = base.to_ascii_lowercase();
    let candidates = [brand.to_string(), brand.split_whitespace().next().unwrap_or("").to_string()];
    for c in candidates {
        if c.is_empty() {
            continue;
        }
        let cl = c.to_ascii_lowercase();
        if lower.starts_with(&format!("{cl} ")) {
            let rest = base[c.len()..].trim();
            if !rest.is_empty() {
                return rest.to_string();
            }
        }
    }
    base.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn families() {
        assert_eq!(family_of("PLA-CF"), ("PLA".into(), vec!["cf".to_string()]));
        assert_eq!(family_of("PA6-GF").0, "PA");
        assert_eq!(family_of("PAHT-CF").0, "PA");
        assert_eq!(family_of("PETG").0, "PETG");
        assert_eq!(family_of("PPA-CF").0, "PPA");
    }

    #[test]
    fn traits_from_names() {
        let t = name_traits("Overture TPU 95A");
        assert!(t.contains(&"95a".to_string()));
        let t = name_traits("SUNLU Silk PLA+");
        assert!(t.contains(&"silk".to_string()) && t.contains(&"plus".to_string()));
        assert!(name_traits("Generic PLA High Speed").contains(&"high_speed".to_string()));
        assert!(name_traits("Bambu PLA Basic").is_empty());
    }

    #[test]
    fn brands() {
        assert_eq!(strip_brand("SUNLU PETG", "SUNLU"), "PETG");
        assert_eq!(strip_brand("Bambu PLA Basic", "Bambu Lab"), "PLA Basic");
        assert_eq!(strip_brand("Generic PLA", "Generic"), "PLA");
        assert_eq!(strip_brand("PolyTerra PLA", "Polymaker"), "PolyTerra PLA");
    }

    #[test]
    fn resolve_inherits_across_shared_library() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let w = |p: &str, v: Value| {
            let f = root.join(p);
            fs::create_dir_all(f.parent().unwrap()).unwrap();
            fs::write(f, serde_json::to_vec(&v).unwrap()).unwrap();
        };
        w("OrcaFilamentLibrary.json", json!({"name": "OrcaFilamentLibrary"}));
        w("OrcaFilamentLibrary/filament/base.json", json!({"type":"filament","name":"fdm_filament_pla","nozzle_temperature":["210"],"filament_type":["PLA"]}));
        w("OrcaFilamentLibrary/filament/Generic PLA @System.json", json!({"type":"filament","name":"Generic PLA @System","inherits":"fdm_filament_pla","instantiation":"true","filament_vendor":["Generic"]}));
        w("Acme.json", json!({"name": "Acme"}));
        w("Acme/filament/acme.json", json!({"type":"filament","name":"Generic PLA @Acme X1","inherits":"Generic PLA @System","instantiation":"true","nozzle_temperature":["215"],"compatible_printers":["Acme X1 0.4 nozzle"]}));
        w("Acme/machine/x1.json", json!({"type":"machine_model","name":"Acme X1","nozzle_diameter":"0.4;0.6","default_materials":"Generic PLA @Acme X1"}));
        w("Acme/machine/x1-04.json", json!({"type":"machine","name":"Acme X1 0.4 nozzle","instantiation":"true","printer_model":"Acme X1","nozzle_diameter":["0.4"],"printable_area":["0x0","220x0","220x220","0x220"],"printable_height":"250","gcode_flavor":"klipper"}));

        let set = ProfileSet::load(root).unwrap();
        let r = set.resolve("Acme", Kind::Filament, "Generic PLA @Acme X1").unwrap();
        assert_eq!(num(&r, "nozzle_temperature"), Some(215.0));
        assert_eq!(first_str(&r, "filament_type"), Some("PLA"));

        let imp = import(&set, &SourceInfo { tag: "test".into(), commit: None }, &HashMap::new());
        assert_eq!(imp.reagents.len(), 1, "{:?}", imp.warnings);
        let g = &imp.reagents[0];
        assert_eq!(g.id, "generic-pla");
        // The printer-neutral @System preset represents the product.
        assert_eq!(g.nozzle_temp.as_ref().unwrap().recommended, Some(210.0));
        assert_eq!(g.sources[0]["variants"], 2);
        assert_eq!(g.sources[0]["tuned_for"], json!(["Acme X1"]));

        assert_eq!(imp.printers.len(), 1);
        let p = &imp.printers[0];
        assert_eq!(p.build_volume, Some(BuildVolume { x: 220.0, y: 220.0, z: 250.0 }));
        assert_eq!(p.nozzles, vec![0.4, 0.6]);
        assert_eq!(p.default_filaments, vec!["generic-pla".to_string()]);
    }
}
