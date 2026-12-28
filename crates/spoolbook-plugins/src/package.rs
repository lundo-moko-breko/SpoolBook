//! A plug-in's files: read from a folder or a `.sbplugin` file (a zip), and
//! checked. Checking never runs any of its code.

use std::collections::BTreeMap;
use std::io::{Cursor, Read, Write};
use std::path::Path;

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

    pub fn enchantments(&self) -> Vec<Enchantment> {
        self.files.iter().filter(|(k, _)| k.starts_with("enchantments/")).filter_map(|(k, b)| Enchantment::parse(&self.manifest.id, k, b).ok()).collect()
    }

    pub fn code(&self) -> Option<String> {
        self.files.get(CODE).map(|b| String::from_utf8_lossy(b).into_owned())
    }
}

/// A filament in a pack. Its id starts with the plug-in's, so a pack can only
/// add filaments and never change the temperatures of one you already use.
fn filament(m: &Manifest, path: &str, bytes: &[u8]) -> Result<(), String> {
    let v: serde_json::Value = serde_json::from_slice(bytes).map_err(|e| format!("not valid JSON: {e}"))?;
    let id = v.get("id").and_then(|x| x.as_str()).unwrap_or_default();
    if path != format!("reagents/{id}.json") {
        return Err("the file's name must be its id".into());
    }
    if !id.starts_with(&format!("{}-", m.id)) {
        return Err(format!("the id must start with \"{}-\"", m.id));
    }
    for need in ["brand", "name", "family"] {
        if v.get(need).and_then(|x| x.as_str()).is_none_or(|s| s.trim().is_empty()) {
            return Err(format!("needs a {need}"));
        }
    }
    if !v.get("sources").and_then(|x| x.as_array()).is_some_and(|a| !a.is_empty()) {
        return Err("needs \"sources\": where the values come from".into());
    }
    let within = |key: &str, max: f64| match v.get(key) {
        Some(serde_json::Value::Object(o)) => o.values().flat_map(|x| x.as_array().cloned().unwrap_or_else(|| vec![x.clone()])).filter_map(|x| x.as_f64()).all(|t| (0.0..=max).contains(&t)),
        _ => true,
    };
    if !within("nozzle_temp", 500.0) || !within("bed_temp", 200.0) || !within("drying", 200.0) {
        return Err("a temperature is out of range".into());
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
