//! A plug-in's files: read from a folder or a `.sbplugin` file (a zip), and
//! checked. Checking never runs any of its code.

use std::collections::BTreeMap;
use std::io::{Cursor, Read, Write};
use std::path::Path;

use serde_json::Value;
use sha2::{Digest, Sha256};
use zip::write::SimpleFileOptions;

use crate::enchantment::Enchantment;
use crate::manifest::Manifest;

pub const MANIFEST: &str = "plugin.json";
pub const CODE: &str = "main.js";
/// The ending of a packed plug-in.
pub const EXTENSION: &str = "sbplugin";
/// Largest packed file, and largest once unpacked.
pub const MAX_PACKED: u64 = 2 * 1024 * 1024;
const MAX_TOTAL: u64 = 8 * 1024 * 1024;
const MAX_FILES: usize = 1000;
const MAX_CODE: usize = 512 * 1024;

#[derive(Debug, Clone)]
pub struct Package {
    pub manifest: Manifest,
    /// Every file, by its path with `/` between folders.
    pub files: BTreeMap<String, Vec<u8>>,
}

/// The only files a plug-in can have, and how big each may be.
fn limit(path: &str) -> Option<usize> {
    match path {
        MANIFEST => Some(64 * 1024),
        CODE => Some(MAX_CODE),
        "README.md" | "LICENSE" => Some(256 * 1024),
        "icon.svg" | "icon.png" => Some(128 * 1024),
        p => {
            let name = p.strip_prefix("reagents/").or(p.strip_prefix("enchantments/"))?.strip_suffix(".json")?;
            spoolbook_data::is_key(name, 120).then_some(64 * 1024)
        }
    }
}

impl Package {
    /// Checks a set of files. The error lists everything that's wrong.
    pub fn check(files: BTreeMap<String, Vec<u8>>) -> Result<Package, Vec<String>> {
        let mut bad = Vec::new();
        for (path, bytes) in &files {
            match limit(path) {
                None => bad.push(format!("{path}: a plug-in can only hold plugin.json, main.js, README.md, LICENSE, icon.svg or icon.png, reagents/<id>.json and enchantments/<id>.json")),
                Some(max) if bytes.len() > max => bad.push(format!("{path}: {} KB is more than the {} KB allowed", bytes.len() / 1024, max / 1024)),
                _ => {}
            }
        }
        let manifest = match files.get(MANIFEST) {
            Some(b) => Manifest::parse(b).map_err(|e| bad.extend(e)).ok(),
            None => {
                bad.push("There is no plugin.json, so this isn't a SpoolBook plug-in.".into());
                None
            }
        };
        for need in ["README.md", "LICENSE"] {
            if !files.get(need).is_some_and(|b| std::str::from_utf8(b).is_ok_and(|s| !s.trim().is_empty())) {
                bad.push(format!("{need} is missing or empty"));
            }
        }
        if let Some(svg) = files.get("icon.svg") {
            // Shown as a picture, where scripts don't run; refused anyway.
            let s = String::from_utf8_lossy(svg).to_lowercase();
            if !s.contains("<svg") || ["<script", "javascript:", "<foreignobject", "<!entity", "href=\"http", "href='http"].iter().any(|x| s.contains(x)) {
                bad.push("icon.svg must be a plain drawing: no scripts, links or outside files".into());
            }
        }
        if files.get("icon.png").is_some_and(|b| !b.starts_with(b"\x89PNG\r\n\x1a\n")) {
            bad.push("icon.png isn't a PNG picture".into());
        }
        if files.get(CODE).is_some_and(|b| std::str::from_utf8(b).is_err()) {
            bad.push("main.js isn't UTF-8 text".into());
        }
        if let Some(m) = &manifest {
            let filaments = files.keys().filter(|k| k.starts_with("reagents/")).count();
            if !files.contains_key(CODE) {
                if filaments == 0 && !files.keys().any(|k| k.starts_with("enchantments/")) {
                    bad.push("There is nothing in it: a plug-in needs main.js, filaments in reagents/, or enchantments in enchantments/".into());
                }
                if !(m.access.is_empty() && m.network.is_empty() && m.events.is_empty() && m.actions.is_empty() && m.settings.is_empty() && m.every_minutes.is_none()) {
                    bad.push("Without main.js it can't use access, network, events, actions, settings or every_minutes".into());
                }
            }
            for (path, bytes) in files.iter().filter(|(k, _)| k.starts_with("reagents/")) {
                if let Err(e) = filament(m, path, bytes) {
                    bad.push(format!("{path}: {e}"));
                }
            }
            for (path, bytes) in files.iter().filter(|(k, _)| k.starts_with("enchantments/")) {
                if let Err(e) = Enchantment::parse(&m.id, path, bytes) {
                    bad.push(format!("{path}: {e}"));
                }
            }
        }
        match manifest {
            Some(manifest) if bad.is_empty() => Ok(Package { manifest, files }),
            _ => Err(bad),
        }
    }

    /// Reads the files in a folder. Hidden files are left out.
    pub fn from_dir(dir: &Path) -> Result<Package, Vec<String>> {
        let mut files = BTreeMap::new();
        gather(dir, "", &mut files).map_err(|e| vec![e])?;
        Package::check(files)
    }

    /// Reads a packed plug-in.
    pub fn from_bytes(bytes: &[u8]) -> Result<Package, Vec<String>> {
        Package::check(unpack(bytes).map_err(|e| vec![e])?)
    }

    pub fn from_file(path: &Path) -> Result<(Package, String), Vec<String>> {
        let bytes = read_up_to(std::fs::File::open(path).map_err(|e| vec![format!("Couldn't open the file: {e}")])?, MAX_PACKED).map_err(|e| vec![e])?;
        Ok((Package::from_bytes(&bytes)?, sha256(&bytes)))
    }

    /// Packs it. The same files always make the same bytes: nothing is squeezed,
    /// so a newer version of the zip code can't change them.
    pub fn pack(&self) -> Result<Vec<u8>, String> {
        let mut z = zip::ZipWriter::new(Cursor::new(Vec::new()));
        let opts = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored).last_modified_time(zip::DateTime::default()).unix_permissions(0o644);
        for (path, bytes) in &self.files {
            z.start_file(path.as_str(), opts).map_err(|e| e.to_string())?;
            z.write_all(bytes).map_err(|e| e.to_string())?;
        }
        let bytes = z.finish().map_err(|e| e.to_string())?.into_inner();
        if bytes.len() as u64 > MAX_PACKED {
            return Err(format!("Packed it is {} KB; {} KB is the most", bytes.len() / 1024, MAX_PACKED / 1024));
        }
        Ok(bytes)
    }

    /// Whether its code can be read as JavaScript. For the tools: SpoolBook
    /// itself leaves reading a stranger's code to the engine's own program.
    pub fn check_code(&self) -> Result<(), String> {
        self.code().map_or(Ok(()), |c| crate::engine::parses(&c).map_err(|e| format!("main.js can't be read as JavaScript: {e}")))
    }

    /// How many filaments or enchantments it has.
    pub fn count(&self, folder: &str) -> usize {
        self.files.keys().filter(|k| k.starts_with(folder)).count()
    }

    /// The ids of its filaments.
    pub fn filaments(&self) -> Vec<&str> {
        self.files.keys().filter_map(|k| k.strip_prefix("reagents/")?.strip_suffix(".json")).collect()
    }

    pub fn enchantments(&self) -> Vec<Enchantment> {
        self.files.iter().filter(|(k, _)| k.starts_with("enchantments/")).filter_map(|(k, b)| Enchantment::parse(&self.manifest.id, k, b).ok()).collect()
    }

    pub fn code(&self) -> Option<String> {
        self.files.get(CODE).map(|b| String::from_utf8_lossy(b).into_owned())
    }
}

/// A filament in a pack. Its id starts with the plug-in's, and SpoolBook skips
/// one whose id it already has, so a pack only adds filaments. Every value has
/// to be one we know, and a number that some printer could use.
fn filament(m: &Manifest, path: &str, bytes: &[u8]) -> Result<(), String> {
    let v: Value = serde_json::from_slice(bytes).map_err(|e| format!("not valid JSON: {e}"))?;
    let v = v.as_object().ok_or("not a filament")?;
    let text = |k: &str| v.get(k).and_then(Value::as_str).unwrap_or_default();
    let id = text("id");
    if path != format!("reagents/{id}.json") {
        return Err("the file's name must be its id".into());
    }
    if !id.starts_with(&format!("{}-", m.id)) {
        return Err(format!("the id must start with \"{}-\"", m.id));
    }
    for need in ["brand", "name", "family"] {
        if text(need).trim().is_empty() {
            return Err(format!("needs a {need}"));
        }
    }
    let sources = v.get("sources").and_then(Value::as_array).filter(|a| !a.is_empty()).ok_or("needs \"sources\": where the values come from")?;
    sources.iter().try_for_each(source)?;
    if v.contains_key("variant_of") {
        return Err("\"variant_of\" is for your own filaments; write all the values here".into());
    }
    let (nozzle, bed) = hottest(text("family"));
    for (k, x) in v {
        match k.as_str() {
            "id" | "brand" | "name" | "family" | "material" | "notes" | "hardness" | "status" | "updated_at" | "updated_by" => {
                if k != "hardness" && !x.is_string() || x.as_str().is_some_and(|s| s.len() > 4000) {
                    return Err(format!("{k} must be text"));
                }
            }
            "sources" => {}
            "traits" => words(k, x)?,
            "colors" => x.as_array().ok_or("colors must be a list")?.iter().try_for_each(color)?,
            "support_role" => {
                if !x.as_object().is_some_and(|o| o.iter().all(|(k, v)| k == "support" && v.is_boolean())) {
                    return Err("support_role must be { \"support\": true } or left out".into());
                }
            }
            "needs_enclosure" | "abrasive" | "soluble" if x.is_boolean() => {}
            "needs_enclosure" | "abrasive" | "soluble" => return Err(format!("{k} must be true or false")),
            "schema" => number(k, x, 1.0, 1.0)?,
            "diameter" => number(k, x, 1.0, 5.0)?,
            "density" => number(k, x, 0.3, 10.0)?,
            "chamber_temp" => number(k, x, 0.0, 120.0)?,
            "max_volumetric_speed" => number(k, x, 0.1, 100.0)?,
            "flow_ratio" => number(k, x, 0.5, 1.5)?,
            "storage_rh_max" => number(k, x, 0.0, 100.0)?,
            "nozzle_temp" => numbers(k, x, &["min", "max", "recommended", "first_layer"], 60.0, nozzle)?,
            "bed_temp" => numbers(k, x, &["default", "range", "textured_pei", "smooth_pei", "cool_plate", "engineering", "supertack"], 0.0, bed)?,
            "fan" => numbers(k, x, &["min", "max", "overhang"], 0.0, 100.0)?,
            "drying" => numbers(k, x, &["temp", "hours", "max_c", "range", "hours_range"], 0.0, 160.0)?,
            "print_speed" => numbers(k, x, &["min", "max"], 1.0, 1000.0)?,
            _ => return Err(format!("{k} isn't something a pack can set")),
        }
    }
    Ok(())
}

/// Where the values come from. Lore shows these, so each must be what it expects.
fn source(v: &Value) -> Result<(), String> {
    let o = v.as_object().ok_or("each of \"sources\" must hold \"kind\" and \"name\"")?;
    for need in ["kind", "name"] {
        if !o.contains_key(need) {
            return Err(format!("each of \"sources\" needs a {need}"));
        }
    }
    for (k, x) in o {
        if !["kind", "name", "url", "ref", "retrieved", "license", "note", "date", "file"].contains(&k.as_str()) {
            return Err(format!("sources: {k} isn't something a pack can set"));
        }
        let s = x.as_str().filter(|s| !s.trim().is_empty() && s.len() <= 1000).ok_or_else(|| format!("sources: {k} must be text"))?;
        if k == "url" && !url::Url::parse(s).is_ok_and(|u| u.scheme() == "https" && u.username().is_empty()) {
            return Err("sources: url must be an https:// link".into());
        }
    }
    Ok(())
}

/// A color. Barcodes and store numbers aren't taken: with them, a pack could
/// claim someone else's spool when it is scanned.
fn color(v: &Value) -> Result<(), String> {
    let o = v.as_object().ok_or("each color must hold a name")?;
    if !o.get("name").and_then(Value::as_str).is_some_and(|n| !n.trim().is_empty()) {
        return Err("each color needs a name".into());
    }
    let hex = |x: &Value| x.as_str().is_some_and(|h| h.len() == 7 && h.starts_with('#') && h[1..].bytes().all(|b| b.is_ascii_hexdigit()));
    for (k, x) in o {
        let good = match k.as_str() {
            "name" => x.as_str().is_some_and(|n| n.len() <= 200),
            "hex" => hex(x),
            "hexes" => x.as_array().is_some_and(|a| a.len() <= 20 && a.iter().all(hex)),
            "pattern" => matches!(x.as_str(), Some("split" | "gradient")),
            "td" => number("td", x, 0.0, 100.0).is_ok(),
            "traits" => words(k, x).is_ok(),
            "discontinued" => x.is_boolean(),
            _ => return Err(format!("colors: {k} isn't something a pack can set")),
        };
        if !good {
            return Err(format!("colors: {k} isn't right"));
        }
    }
    Ok(())
}

fn words(name: &str, v: &Value) -> Result<(), String> {
    if v.as_array().is_some_and(|a| a.iter().all(|w| w.as_str().is_some_and(|w| w.len() <= 100))) {
        return Ok(());
    }
    Err(format!("{name} must be a list of words"))
}

/// The hottest nozzle and bed any maker asks for, for the everyday materials
/// (from lore/), so a pack can't have a printer burn them.
fn hottest(family: &str) -> (f64, f64) {
    match family.trim().to_uppercase().as_str() {
        "PLA" => (290.0, 100.0),
        "PETG" | "PCTG" | "TPU" | "PVA" | "HIPS" => (310.0, 125.0),
        "ABS" | "ASA" => (330.0, 130.0),
        _ => (500.0, 200.0),
    }
}

fn number(name: &str, v: &Value, min: f64, max: f64) -> Result<(), String> {
    match v.as_f64() {
        Some(n) if (min..=max).contains(&n) => Ok(()),
        Some(n) => Err(format!("{name} {n} is out of range: {min} to {max}")),
        None => Err(format!("{name} must be a number")),
    }
}

/// The same for each value in an object; one may be a list of two.
fn numbers(name: &str, v: &Value, keys: &[&str], min: f64, max: f64) -> Result<(), String> {
    for (k, x) in v.as_object().ok_or_else(|| format!("{name} must hold values like \"{}\"", keys[0]))? {
        let name = format!("{name} {k}");
        if !keys.contains(&k.as_str()) {
            return Err(format!("{name} isn't something a pack can set"));
        }
        match x.as_array() {
            Some(two) if k.ends_with("range") && two.len() == 2 => two.iter().try_for_each(|x| number(&name, x, min, max))?,
            None if !k.ends_with("range") => number(&name, x, min, max)?,
            _ => return Err(format!("{name} must be {}", if k.ends_with("range") { "a list of two numbers" } else { "a number" })),
        }
    }
    Ok(())
}

fn gather(dir: &Path, prefix: &str, out: &mut BTreeMap<String, Vec<u8>>) -> Result<(), String> {
    for e in std::fs::read_dir(dir).map_err(|e| format!("Couldn't read {}: {e}", dir.display()))? {
        let e = e.map_err(|e| e.to_string())?;
        let name = e.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') {
            continue;
        }
        let path = format!("{prefix}{name}");
        let kind = e.file_type().map_err(|e| e.to_string())?;
        if kind.is_symlink() {
            return Err(format!("{path} is a link; put the file itself there"));
        }
        if kind.is_dir() {
            if !["reagents", "enchantments"].contains(&path.as_str()) {
                return Err(format!("{path}/: the only folders a plug-in can have are reagents/ and enchantments/"));
            }
            gather(&e.path(), &format!("{path}/"), out)?;
        } else {
            let f = std::fs::File::open(e.path()).map_err(|x| format!("{path}: {x}"))?;
            out.insert(path, read_up_to(f, MAX_TOTAL)?);
        }
        if out.len() > MAX_FILES {
            return Err(format!("More than {MAX_FILES} files"));
        }
    }
    Ok(())
}

fn read_up_to(r: impl Read, max: u64) -> Result<Vec<u8>, String> {
    let mut out = Vec::new();
    r.take(max + 1).read_to_end(&mut out).map_err(|e| format!("Couldn't read it: {e}"))?;
    if out.len() as u64 > max {
        return Err(format!("It is more than {} MB, which is too big for a plug-in", max / 1024 / 1024));
    }
    Ok(out)
}

fn unpack(bytes: &[u8]) -> Result<BTreeMap<String, Vec<u8>>, String> {
    if bytes.len() as u64 > MAX_PACKED {
        return Err("It is too big for a plug-in".into());
    }
    let mut z = zip::ZipArchive::new(Cursor::new(bytes)).map_err(|_| "This isn't a SpoolBook plug-in file.".to_string())?;
    if z.len() > MAX_FILES {
        return Err(format!("More than {MAX_FILES} files"));
    }
    let mut out = BTreeMap::new();
    let mut left = MAX_TOTAL;
    for i in 0..z.len() {
        let f = z.by_index(i).map_err(|e| format!("The file is damaged: {e}"))?;
        let name = f.name().map_err(|e| format!("The file is damaged: {e}"))?.to_string();
        // Names are only ever compared with the short list of allowed ones.
        if f.is_dir() && ["reagents/", "enchantments/"].contains(&name.as_str()) {
            continue;
        }
        // What it unpacks to is counted, not what the zip claims.
        let data = read_up_to(f, left)?;
        left -= data.len() as u64;
        if out.insert(name.clone(), data).is_some() {
            return Err(format!("{name} is in it twice"));
        }
    }
    Ok(out)
}

pub fn sha256(bytes: &[u8]) -> String {
    hex::encode(Sha256::digest(bytes))
}
