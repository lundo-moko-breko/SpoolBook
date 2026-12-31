//! Orca-family slicer presets on this computer (spec §6, research/slicers.md §3):
//! reading the presets people made in a slicer (Pull) and writing SpoolBook's
//! own back (Cast).
//!
//! Orca, Bambu Studio, Anycubic Slicer Next, Creality Print and Elegoo all keep
//! user presets as `<config>/user/<account>/{filament,process,machine}/<name>.json`
//! with a `.info` sidecar, and their bundled presets under `<config>/system/`.
//!
//! **Only those files are ever opened.** Anything else in a slicer's folder,
//! such as `AnycubicSlicerNext.conf` (it holds a login token) or Creality's
//! `user_info.json`, is never read, and names that look like login, account
//! or token files are refused even inside the preset folders.

use std::collections::{BTreeMap, HashMap};
use std::path::{Component, Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use sha2::{Digest, Sha256};

/// Preset kinds, as folder names.
pub const KINDS: [&str; 3] = ["filament", "process", "machine"];

/// Keys that describe a preset file rather than a setting. They're dropped on
/// Pull and written fresh on Cast.
pub mod kept;
pub mod mixed;
pub mod opc;
pub mod paint;
pub mod project;
pub mod sliced;

const META: &[&str] = &[
    "name",
    "inherits",
    "from",
    "version",
    "setting_id",
    "base_id",
    "user_id",
    "updated_time",
    "instantiation",
    "is_custom_defined",
    "filament_settings_id",
    "print_settings_id",
    "printer_settings_id",
    "type",
    "include",
    "renamed_from",
];

/// Settings every Orca-family slicer understands, even when a base omits them.
const ALWAYS_KNOWN: &[&str] = &[
    "compatible_printers",
    "compatible_printers_condition",
    "compatible_prints",
    "compatible_prints_condition",
    "filament_id",
    "filament_vendor",
    "inherits",
    "default_filament_colour",
    "supertack_plate_temp",
    "supertack_plate_temp_initial_layer",
];

/// Settings that belong to the filament itself rather than the printer: what
/// a brand's own preset in any slicer can lend to another printer's generic.
pub const FILAMENT_KEYS: &[&str] = &[
    "nozzle_temperature",
    "nozzle_temperature_initial_layer",
    "nozzle_temperature_range_low",
    "nozzle_temperature_range_high",
    "cool_plate_temp",
    "cool_plate_temp_initial_layer",
    "eng_plate_temp",
    "eng_plate_temp_initial_layer",
    "hot_plate_temp",
    "hot_plate_temp_initial_layer",
    "textured_plate_temp",
    "textured_plate_temp_initial_layer",
    "supertack_plate_temp",
    "supertack_plate_temp_initial_layer",
    "chamber_temperature",
    "temperature_vitrification",
    "filament_flow_ratio",
    "filament_max_volumetric_speed",
    "filament_density",
    "filament_diameter",
    "filament_cost",
    "filament_shrink",
    "filament_shrinkage_compensation_z",
    "filament_soluble",
    "filament_is_support",
    "fan_min_speed",
    "fan_max_speed",
    "fan_cooling_layer_time",
    "slow_down_layer_time",
    "slow_down_min_speed",
    "overhang_fan_speed",
    "overhang_fan_threshold",
    "close_fan_the_first_x_layers",
    "full_fan_speed_layer",
    "reduce_fan_stop_start_freq",
    "additional_cooling_fan_speed",
    "activate_air_filtration",
    "complete_print_exhaust_fan_speed",
    "during_print_exhaust_fan_speed",
];

/// Words in a file name that mean "login, account or token": never opened.
const BLOCKED_WORDS: &[&str] = &[
    "token",
    "login",
    "account",
    "cookie",
    "credential",
    "secret",
    "password",
    "oauth",
    "user_info",
];

pub type Result<T> = std::result::Result<T, String>;

/// Whether a file name is one SpoolBook must never open.
pub fn is_blocked(file_name: &str) -> bool {
    let n = file_name.to_ascii_lowercase();
    n.ends_with(".conf")
        || n.ends_with(".db")
        || n.ends_with(".sqlite")
        || BLOCKED_WORDS.iter().any(|w| n.contains(w))
}

/// Whether `path` is a file SpoolBook may read inside the slicer's config
/// folder `cfg`: a user preset or its `.info`, or a bundled system preset.
pub fn may_read(cfg: &Path, path: &Path) -> bool {
    let Ok(rel) = path.strip_prefix(cfg) else {
        return false;
    };
    let parts: Vec<String> = rel
        .components()
        .map(|c| match c {
            Component::Normal(s) => s.to_string_lossy().into_owned(),
            _ => "..".into(),
        })
        .collect();
    if parts.iter().any(|p| p == ".." || p.starts_with('.')) {
        return false;
    }
    let Some(file) = parts.last() else {
        return false;
    };
    if is_blocked(file) {
        return false;
    }
    // Never follow links out of the preset folders.
    if std::fs::symlink_metadata(path)
        .map(|m| m.file_type().is_symlink())
        .unwrap_or(false)
    {
        return false;
    }
    match parts.first().map(String::as_str) {
        Some("user") => {
            parts.len() == 4
                && KINDS.contains(&parts[2].as_str())
                && (file.ends_with(".json") || file.ends_with(".info"))
        }
        Some("system") => {
            parts.len() <= 7
                && file.ends_with(".json")
                && parts[..parts.len() - 1]
                    .iter()
                    .any(|p| KINDS.contains(&p.as_str()))
        }
        _ => false,
    }
}

fn read_checked(cfg: &Path, path: &Path) -> Result<Vec<u8>> {
    if !may_read(cfg, path) {
        return Err(format!("SpoolBook doesn't open {}", path.display()));
    }
    std::fs::read(path).map_err(|e| format!("Couldn't read {}: {e}", path.display()))
}

fn version_key(name: &str) -> Vec<u32> {
    name.split(|c: char| !c.is_ascii_digit())
        .filter(|s| !s.is_empty())
        .filter_map(|s| s.parse().ok())
        .collect()
}

/// The config folder that holds `user/` and `system/`. Most slicers use their
/// presets folder itself; Creality Print adds a version folder (`7.3`), and
/// the newest one with presets wins.
pub fn config_root(presets_dir: &Path) -> Option<PathBuf> {
    if presets_dir.join("user").is_dir() {
        return Some(presets_dir.to_path_buf());
    }
    let mut versions: Vec<PathBuf> = std::fs::read_dir(presets_dir)
        .ok()?
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.join("user").is_dir())
        .collect();
    versions.sort_by_key(|p| version_key(&p.file_name().unwrap_or_default().to_string_lossy()));
    versions.pop()
}

/// A short, stable stand-in for an account folder name, for logs kept in the
/// library: the folder name itself is the slicer account's id.
pub fn account_key(folder: &str) -> String {
    if folder == "default" {
        return "default".into();
    }
    hex::encode(&Sha256::digest(folder.as_bytes())[..6])
}

fn short_hash(bytes: &[u8]) -> String {
    hex::encode(&Sha256::digest(bytes)[..8])
}

/// One user preset folder of a slicer: `default` when signed out, else one per
/// signed-in account.
#[derive(Debug, Clone, Serialize)]
pub struct Account {
    pub folder: String,
    /// `account_key(folder)`: what logs in the library use.
    pub key: String,
    pub signed_in: bool,
    pub presets: usize,
    /// Unix seconds of the newest preset, to guess the account in use.
    pub newest: Option<u64>,
}

fn mtime(p: &Path) -> Option<u64> {
    std::fs::metadata(p)
        .ok()?
        .modified()
        .ok()?
        .duration_since(std::time::UNIX_EPOCH)
        .ok()
        .map(|d| d.as_secs())
}

/// The user preset folders, the one used most recently first.
pub fn accounts(cfg: &Path) -> Vec<Account> {
    let Ok(rd) = std::fs::read_dir(cfg.join("user")) else {
        return Vec::new();
    };
    let mut out: Vec<Account> = rd
        .flatten()
        .filter(|e| e.path().is_dir())
        .filter_map(|e| {
            let folder = e.file_name().to_string_lossy().into_owned();
            if folder.starts_with('.') {
                return None;
            }
            let mut presets = 0;
            let mut newest = None;
            for k in KINDS {
                for f in std::fs::read_dir(e.path().join(k))
                    .into_iter()
                    .flatten()
                    .flatten()
                {
                    let p = f.path();
                    if p.extension().map(|x| x == "json").unwrap_or(false) {
                        presets += 1;
                        newest = newest.max(mtime(&p));
                    }
                }
            }
            Some(Account {
                key: account_key(&folder),
                signed_in: folder != "default",
                folder,
                presets,
                newest,
            })
        })
        .collect();
    out.sort_by(|a, b| b.newest.cmp(&a.newest).then(a.folder.cmp(&b.folder)));
    out
}

/// A user preset found in a slicer.
#[derive(Debug, Clone, Serialize)]
pub struct Found {
    pub account: String,
    pub account_key: String,
    pub kind: String,
    pub name: String,
    /// The file name, e.g. `Inland PLA @BBL A1.json`.
    pub file: String,
    pub inherits: Option<String>,
    /// Unix seconds: the `.info` file's `updated_time`, else the file's date.
    pub updated: Option<u64>,
    /// A hash of the file, to notice changes.
    pub hash: String,
    /// The settings it changes (no file details).
    pub values: Map<String, Value>,
}

/// Reads a `.info` sidecar: `key = value` lines.
pub fn parse_info(text: &str) -> BTreeMap<String, String> {
    text.lines()
        .filter_map(|l| l.split_once('='))
        .map(|(k, v)| (k.trim().to_string(), v.trim().to_string()))
        .collect()
}

/// The settings in a preset file, without the details about the file itself.
pub fn settings_of(preset: &Map<String, Value>) -> Map<String, Value> {
    preset
        .iter()
        .filter(|(k, _)| !META.contains(&k.as_str()))
        .map(|(k, v)| (k.clone(), v.clone()))
        .collect()
}

fn str_of(m: &Map<String, Value>, key: &str) -> Option<String> {
    match m.get(key)? {
        Value::String(s) => Some(s.clone()),
        Value::Array(a) => a.first().and_then(Value::as_str).map(str::to_string),
        _ => None,
    }
}

/// Reads one user preset.
pub fn read_user_preset(cfg: &Path, account: &str, kind: &str, file: &str) -> Result<Found> {
    if !KINDS.contains(&kind)
        || file.contains(['/', '\\'])
        || account.contains(['/', '\\'])
        || account.starts_with('.')
    {
        return Err("Not a preset file.".into());
    }
    let path = cfg.join("user").join(account).join(kind).join(file);
    let bytes = read_checked(cfg, &path)?;
    let json: Map<String, Value> =
        serde_json::from_slice(&bytes).map_err(|e| format!("{file} isn't a preset: {e}"))?;
    let info_path = path.with_extension("info");
    let info = if info_path.is_file() {
        read_checked(cfg, &info_path)
            .ok()
            .map(|b| parse_info(&String::from_utf8_lossy(&b)))
    } else {
        None
    };
    let updated = info
        .as_ref()
        .and_then(|i| i.get("updated_time")?.parse::<u64>().ok())
        .filter(|t| *t > 0)
        .or_else(|| mtime(&path));
    Ok(Found {
        account: account.to_string(),
        account_key: account_key(account),
        kind: kind.to_string(),
        name: str_of(&json, "name").unwrap_or_else(|| file.trim_end_matches(".json").to_string()),
        file: file.to_string(),
        inherits: str_of(&json, "inherits").filter(|s| !s.is_empty()),
        updated,
        hash: short_hash(&bytes),
        values: settings_of(&json),
    })
}

/// Every user preset in every account folder. Files that can't be read are
/// listed by name in the second list.
pub fn scan(cfg: &Path) -> (Vec<Found>, Vec<String>) {
    let mut found = Vec::new();
    let mut skipped = Vec::new();
    for acct in accounts(cfg) {
        for kind in KINDS {
            let dir = cfg.join("user").join(&acct.folder).join(kind);
            let Ok(rd) = std::fs::read_dir(&dir) else {
                continue;
            };
            let mut files: Vec<String> = rd
                .flatten()
                .map(|e| e.file_name().to_string_lossy().into_owned())
                .filter(|n| n.ends_with(".json"))
                .collect();
            files.sort();
            for f in files {
                match read_user_preset(cfg, &acct.folder, kind, &f) {
                    Ok(p) => found.push(p),
                    Err(_) => skipped.push(format!("{}/{kind}/{f}", acct.key)),
                }
            }
        }
    }
    (found, skipped)
}

/// Settings that are a print host's login (API key, user, password, certificate file). They
/// stay in the user's own printer preset in the slicer; SpoolBook never copies them into
/// projects, its library, logs or the Hub. The host's address and type are not secret and stay,
/// so a project's printer matches the user's preset exactly.
pub fn is_host_secret(key: &str) -> bool {
    key.starts_with("printhost_") && ["apikey", "password", "user", "cafile", "token", "secret"].iter().any(|w| key.contains(w))
}

/// Takes the logins out of a preset's settings.
pub fn without_secrets(settings: &mut Map<String, Value>) {
    settings.retain(|k, _| !is_host_secret(k));
}

/// A printer connection found in a user's own printer preset: where the slicer sends jobs.
/// Never carries the login.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Connection {
    /// The user's printer preset: what a project names so the slicer picks it.
    pub name: String,
    pub account: String,
    /// "moonraker", "octoprint", "prusalink"...
    pub host_type: String,
    /// The address as typed (never a key).
    pub host: String,
    /// The preset it builds on (the slicer's own printer, usually).
    pub inherits: Option<String>,
}

/// The user's printer presets that have a print host set.
pub fn connections(cfg: &Path) -> Vec<Connection> {
    let mut out = Vec::new();
    for acct in accounts(cfg) {
        let dir = cfg.join("user").join(&acct.folder).join("machine");
        let Ok(rd) = std::fs::read_dir(&dir) else { continue };
        let mut files: Vec<String> = rd.flatten().map(|e| e.file_name().to_string_lossy().into_owned()).filter(|n| n.ends_with(".json")).collect();
        files.sort();
        for f in files {
            let Ok(p) = read_user_preset(cfg, &acct.folder, "machine", &f) else { continue };
            let host = str_of(&p.values, "print_host").unwrap_or_default();
            if host.trim().is_empty() {
                continue;
            }
            out.push(Connection {
                name: p.name,
                account: acct.folder.clone(),
                host_type: str_of(&p.values, "host_type").unwrap_or_default(),
                host: host.trim().to_string(),
                inherits: p.inherits,
            });
        }
    }
    out
}

/// Whether `path` is a bundled preset under `root`, a slicer's own profiles
/// folder (`<config>/system`, or the app's `Resources/profiles`).
pub fn may_read_bundled(root: &Path, path: &Path) -> bool {
    let Ok(rel) = path.strip_prefix(root) else {
        return false;
    };
    let parts: Vec<String> = rel
        .components()
        .map(|c| match c {
            Component::Normal(s) => s.to_string_lossy().into_owned(),
            _ => "..".into(),
        })
        .collect();
    let Some(file) = parts.last() else {
        return false;
    };
    !parts.iter().any(|p| p == ".." || p.starts_with('.'))
        && parts.len() <= 6
        && file.ends_with(".json")
        && !is_blocked(file)
        && parts[..parts.len() - 1].iter().any(|p| KINDS.contains(&p.as_str()))
        && !std::fs::symlink_metadata(path).map(|m| m.file_type().is_symlink()).unwrap_or(true)
}

/// Keys kept in memory for every indexed preset, enough to list and pair them.
const LITE: &[&str] = &[
    "name",
    "inherits",
    "instantiation",
    "setting_id",
    "version",
    "layer_height",
    "compatible_printers",
    "printer_model",
    "printer_variant",
    "nozzle_diameter",
    "filament_type",
    "filament_vendor",
    "filament_id",
    "default_filament_colour",
];

struct Entry {
    root: PathBuf,
    path: PathBuf,
    /// The whole preset, for one read out of an Orca preset pack (`.opc`).
    packed: Option<std::sync::Arc<Map<String, Value>>>,
    /// The vendor folder it came from ("BBL", "Anycubic"), or "user".
    vendor: String,
    lite: Map<String, Value>,
}

/// A slicer's bundled presets by kind and name, plus the account's own, so
/// `inherits` chains can be followed and standards listed and paired.
#[derive(Default)]
pub struct Index {
    files: HashMap<(String, String), Entry>,
    /// Presets whose name another vendor already has, by vendor, kind and name.
    /// Every vendor has its own `fdm_filament_common`, with other values.
    twins: HashMap<(String, String, String), Entry>,
}

/// A bundled preset's name and whether people can pick it (abstract `@base`
/// presets can't).
#[derive(Debug, Clone, Serialize)]
pub struct BaseName {
    pub name: String,
    pub concrete: bool,
}

/// One of a slicer's built-in presets (a "standard"), with what it's for.
#[derive(Debug, Clone, Serialize)]
pub struct Standard {
    pub kind: String,
    pub name: String,
    pub vendor: String,
    pub layer_height: Option<f64>,
    pub nozzle: Option<f64>,
    /// Printer presets it shows up for (empty: all).
    pub printers: Vec<String>,
    pub filament_type: Option<String>,
    pub filament_vendor: Option<String>,
    /// Quality words from the name: "Standard", "Fine", "Strength"...
    pub quality: Option<String>,
}

const QUALITY: &[&str] = &[
    "extra fine", "fine", "high quality", "quality", "optimal", "standard", "balanced", "draft", "extra draft",
    "strength", "speed", "fast", "detail",
];

/// The quality word in a process preset's name: "0.20mm Standard @BBL A1" -> "standard".
pub fn quality_of(name: &str) -> Option<String> {
    let head = name.split('@').next().unwrap_or(name).to_lowercase();
    QUALITY.iter().find(|q| head.contains(*q)).map(|q| q.to_string())
}

fn walk_bundled(root: &Path, dir: &Path, depth: usize, kind: Option<&str>, vendor: Option<&str>, ix: &mut Index) {
    if depth > 5 {
        return;
    }
    let Ok(rd) = std::fs::read_dir(dir) else {
        return;
    };
    for e in rd.flatten() {
        let p = e.path();
        let name = e.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') || e.file_type().map(|t| t.is_symlink()).unwrap_or(true) {
            continue;
        }
        if p.is_dir() {
            let k = KINDS.iter().find(|k| **k == name).copied().or(kind);
            let v = vendor.or(if depth == 0 { Some(name.as_str()) } else { None });
            walk_bundled(root, &p, depth + 1, k, v, ix);
        } else if let Some(k) = kind {
            if name.ends_with(".json") && may_read_bundled(root, &p) {
                add_entry(root, &p, k, vendor.unwrap_or(""), ix);
            }
        }
    }
}

/// Whether `path` is an Orca preset pack (`<Vendor>.opc`) right inside `root`.
pub fn may_read_pack(root: &Path, path: &Path) -> bool {
    let Some(name) = path.file_name().map(|n| n.to_string_lossy().into_owned()) else {
        return false;
    };
    path.parent() == Some(root)
        && name.ends_with(".opc")
        && !name.starts_with('.')
        && !is_blocked(&name)
        && std::fs::symlink_metadata(path).map(|m| m.file_type().is_file() && m.len() < 128 << 20).unwrap_or(false)
}

/// Adds every preset in an Orca preset pack. A pack this can't read is skipped.
fn add_pack(root: &Path, p: &Path, ix: &mut Index) -> bool {
    let Some(pack) = std::fs::read(p).ok().and_then(|b| opc::read(&b).ok()) else {
        return false;
    };
    for x in pack.presets {
        let lite: Map<String, Value> = x.preset.iter().filter(|(k, _)| LITE.contains(&k.as_str())).map(|(k, v)| (k.clone(), v.clone())).collect();
        ix.add(x.kind, x.name, Entry {
            root: root.to_path_buf(),
            path: p.to_path_buf(),
            packed: Some(std::sync::Arc::new(x.preset)),
            vendor: pack.vendor.clone(),
            lite,
        });
    }
    true
}

fn add_entry(root: &Path, p: &Path, kind: &str, vendor: &str, ix: &mut Index) {
    let Some(m) = std::fs::read(p).ok().and_then(|b| serde_json::from_slice::<Map<String, Value>>(&b).ok()) else {
        return;
    };
    let Some(n) = str_of(&m, "name") else {
        return;
    };
    let lite: Map<String, Value> = m.into_iter().filter(|(k, _)| LITE.contains(&k.as_str())).collect();
    ix.add(kind, n, Entry {
        root: root.to_path_buf(),
        path: p.to_path_buf(),
        packed: None,
        vendor: vendor.to_string(),
        lite,
    });
}

/// Two setting values that mean the same thing: `"0.4"` and `["0.4"]` do.
fn same_value(a: &Value, b: &Value) -> bool {
    let flat = |v: &Value| match v {
        Value::Array(x) if x.len() == 1 => x[0].clone(),
        other => other.clone(),
    };
    a == b || flat(a) == flat(b)
}

fn num_of(m: &Map<String, Value>, key: &str) -> Option<f64> {
    str_of(m, key).and_then(|s| s.trim().trim_end_matches('%').parse().ok())
}

impl Index {
    /// Indexes `<cfg>/system/**/<kind>/*.json`, and the account's user presets.
    pub fn build(cfg: &Path, account: Option<&str>) -> Index {
        Self::build_with(cfg, account, None)
    }

    /// Like [`Index::build`], adding the app's own `profiles` folder for
    /// presets the config folder doesn't have (a freshly installed slicer).
    pub fn build_with(cfg: &Path, account: Option<&str>, bundle: Option<&Path>) -> Index {
        let mut ix = Index::default();
        let system = cfg.join("system");
        walk_bundled(&system, &system, 0, None, None, &mut ix);
        // OrcaSlicer 2.5 and later keep each vendor's presets packed in one file.
        let packs = |dir: &Path, ix: &mut Index| {
            let mut found: Vec<PathBuf> = std::fs::read_dir(dir).into_iter().flatten().flatten().map(|e| e.path()).filter(|p| may_read_pack(dir, p)).collect();
            found.sort();
            for p in found {
                add_pack(dir, &p, ix);
            }
        };
        packs(&system, &mut ix);
        if let Some(b) = bundle {
            walk_bundled(b, b, 0, None, None, &mut ix);
            // The app's own packs only for a slicer that hasn't set up its
            // vendors yet: there are well over a hundred.
            if ix.is_empty() {
                packs(b, &mut ix);
            }
        }
        if let Some(acct) = account {
            for k in KINDS {
                for e in std::fs::read_dir(cfg.join("user").join(acct).join(k)).into_iter().flatten().flatten() {
                    let p = e.path();
                    if p.extension().map(|x| x == "json").unwrap_or(false) && may_read(cfg, &p) {
                        add_entry(cfg, &p, k, "user", &mut ix);
                    }
                }
            }
        }
        ix
    }

    fn entry(&self, kind: &str, name: &str) -> Option<&Entry> {
        self.files.get(&(kind.to_string(), name.to_string()))
    }

    /// The first preset of a name counts; another vendor's is kept beside it.
    fn add(&mut self, kind: &str, name: String, e: Entry) {
        match self.files.get(&(kind.to_string(), name.clone())) {
            None => {
                self.files.insert((kind.to_string(), name), e);
            }
            Some(first) if first.vendor != e.vendor && e.vendor != "user" => {
                self.twins.entry((e.vendor.clone(), kind.to_string(), name)).or_insert(e);
            }
            Some(_) => {}
        }
    }

    /// The preset `from` means by `name` (its parent, or a template it includes):
    /// its own vendor's when there is one, else whoever has it.
    fn near(&self, kind: &str, name: &str, from: Option<&Entry>) -> Option<&Entry> {
        from.and_then(|f| self.twins.get(&(f.vendor.clone(), kind.to_string(), name.to_string()))).or_else(|| self.entry(kind, name))
    }

    fn raw(&self, kind: &str, name: &str) -> Option<Map<String, Value>> {
        Self::read(self.entry(kind, name)?)
    }

    fn read(e: &Entry) -> Option<Map<String, Value>> {
        if let Some(m) = &e.packed {
            return Some((**m).clone());
        }
        let ok = if e.vendor == "user" { may_read(&e.root, &e.path) } else { may_read_bundled(&e.root, &e.path) };
        if !ok {
            return None;
        }
        serde_json::from_slice(&std::fs::read(&e.path).ok()?).ok()
    }

    pub fn has(&self, kind: &str, name: &str) -> bool {
        self.files.contains_key(&(kind.to_string(), name.to_string()))
    }

    pub fn len(&self) -> usize {
        self.files.len()
    }

    pub fn is_empty(&self) -> bool {
        self.files.is_empty()
    }

    /// The preset itself, unflattened.
    pub fn get(&self, kind: &str, name: &str) -> Option<Map<String, Value>> {
        self.raw(kind, name)
    }

    /// The slicer's own (system) preset under `name`: itself when it is one,
    /// else the first one up its `inherits` chain.
    pub fn system_parent(&self, kind: &str, name: &str) -> Option<String> {
        let mut n = name.to_string();
        let mut from = None;
        for _ in 0..20 {
            let e = self.near(kind, &n, from)?;
            from = Some(e);
            if e.vendor != "user" {
                return Some(n);
            }
            n = str_of(&e.lite, "inherits").filter(|s| !s.is_empty())?;
        }
        None
    }

    /// A preset as a project should carry it (see [`project::project_config`]):
    /// `name` with these `settings`, built on `base` (a preset in this
    /// slicer; the same as `name` for one taken as it is). Works out the
    /// slicer's own preset it comes from and which settings differ from it.
    pub fn project_preset(&self, kind: &str, name: &str, base: &str, settings: Map<String, Value>) -> project::Preset {
        let Some(sys) = self.system_parent(kind, base) else {
            return project::Preset { name: name.into(), settings, ..Default::default() };
        };
        let sys_values = self.resolve(kind, &sys).unwrap_or_default();
        let mut different: Vec<String> = settings_of(&settings)
            .into_iter()
            .filter(|(k, v)| !k.starts_with("compatible_") && sys_values.get(k).map(|s| !same_value(s, v)).unwrap_or(true))
            .map(|(k, _)| k)
            .collect();
        different.sort();
        project::Preset { inherits: if sys == name { String::new() } else { sys }, name: name.into(), settings, different }
    }

    /// The preset with its whole `inherits` chain applied.
    pub fn resolve(&self, kind: &str, name: &str) -> Option<Map<String, Value>> {
        let mut chain: Vec<(&Entry, Map<String, Value>)> = Vec::new();
        let mut next = Some(name.to_string());
        while let Some(n) = next.take() {
            if chain.len() > 20 {
                break;
            }
            let e = self.near(kind, &n, chain.last().map(|(e, _)| *e))?;
            let m = Self::read(e)?;
            next = str_of(&m, "inherits").filter(|s| !s.is_empty());
            chain.push((e, m));
        }
        let mut out = Map::new();
        for (e, m) in chain.into_iter().rev() {
            // Templates a preset includes go under its own settings, in order.
            if let Some(Value::Array(inc)) = m.get("include") {
                for name in inc.iter().filter_map(Value::as_str) {
                    if let Some(t) = self.near(kind, name, Some(e)).and_then(Self::read) {
                        out.extend(settings_of(&t));
                    }
                }
            }
            for (k, v) in m {
                if k != "include" {
                    out.insert(k, v);
                }
            }
        }
        Some(out)
    }

    /// A few keys, following `inherits` in memory (no file reads).
    fn lite(&self, kind: &str, name: &str) -> Map<String, Value> {
        let mut chain = Vec::new();
        let mut next = Some(name.to_string());
        let mut from = None;
        while let Some(n) = next.take() {
            let Some(e) = self.near(kind, &n, from) else { break };
            from = Some(e);
            if chain.len() > 20 {
                break;
            }
            next = str_of(&e.lite, "inherits").filter(|s| !s.is_empty());
            chain.push(&e.lite);
        }
        let mut out = Map::new();
        for m in chain.into_iter().rev() {
            for (k, v) in m {
                out.insert(k.clone(), v.clone());
            }
        }
        out
    }

    fn is_concrete(&self, kind: &str, name: &str) -> bool {
        let e = self.entry(kind, name);
        let inst = e.and_then(|e| str_of(&e.lite, "instantiation"));
        inst.as_deref() != Some("false") && !name.ends_with("@base") && !name.starts_with("fdm_")
    }

    /// Names of one kind, pickable ones first.
    pub fn names(&self, kind: &str) -> Vec<BaseName> {
        let mut v: Vec<BaseName> = self
            .files
            .keys()
            .filter(|(k, _)| k == kind)
            .map(|(_, n)| BaseName { concrete: self.is_concrete(kind, n), name: n.clone() })
            .collect();
        v.sort_by(|a, b| b.concrete.cmp(&a.concrete).then(a.name.to_lowercase().cmp(&b.name.to_lowercase())));
        v
    }

    /// The slicer's own pickable presets of one kind (not the user's).
    pub fn standards(&self, kind: &str) -> Vec<Standard> {
        let mut out: Vec<Standard> = self
            .files
            .iter()
            .filter(|((k, n), e)| k == kind && e.vendor != "user" && self.is_concrete(k, n))
            .map(|((k, n), e)| {
                let m = self.lite(k, n);
                let printers = match m.get("compatible_printers") {
                    Some(Value::Array(a)) => a.iter().filter_map(Value::as_str).filter(|s| !s.is_empty()).map(str::to_string).collect(),
                    _ => Vec::new(),
                };
                Standard {
                    kind: k.clone(),
                    name: n.clone(),
                    vendor: e.vendor.clone(),
                    layer_height: num_of(&m, "layer_height"),
                    nozzle: num_of(&m, "nozzle_diameter"),
                    printers,
                    filament_type: str_of(&m, "filament_type"),
                    filament_vendor: str_of(&m, "filament_vendor"),
                    quality: if k == "process" { quality_of(n) } else { None },
                }
            })
            .collect();
        out.sort_by(|a, b| a.vendor.cmp(&b.vendor).then(a.name.to_lowercase().cmp(&b.name.to_lowercase())));
        out
    }

    /// The standard of `kind` in this slicer that does the same job on
    /// `printer` as `from` does on its printer: same layer height and quality
    /// for a process, same brand and type for a filament.
    pub fn pair(&self, from: &Standard, printer: &str) -> Option<String> {
        let mut best: Option<(f64, String)> = None;
        for s in self.standards(&from.kind) {
            if !s.printers.is_empty() && !s.printers.iter().any(|p| p == printer) {
                continue;
            }
            let score = match from.kind.as_str() {
                "process" => {
                    let (Some(a), Some(b)) = (from.layer_height, s.layer_height) else { continue };
                    if (a - b).abs() > 0.001 {
                        continue;
                    }
                    1.0 + if from.quality.is_some() && from.quality == s.quality { 1.0 } else { 0.0 }
                }
                "filament" => {
                    let same_type = from.filament_type.as_deref().map(str::to_lowercase) == s.filament_type.as_deref().map(str::to_lowercase);
                    if !same_type {
                        continue;
                    }
                    let same_vendor = from.filament_vendor.is_some() && from.filament_vendor.as_deref().map(str::to_lowercase) == s.filament_vendor.as_deref().map(str::to_lowercase);
                    let name_head = |n: &str| tokens(n.split('@').next().unwrap_or(n));
                    let (a, b) = (name_head(&from.name), name_head(&s.name));
                    let shared = a.iter().filter(|t| b.contains(t)).count() as f64 / a.len().max(b.len()).max(1) as f64;
                    1.0 + if same_vendor { 1.0 } else { 0.0 } + shared
                }
                _ => continue,
            };
            // Prefer presets made for this printer over ones for every printer.
            let score = score + if s.printers.is_empty() { 0.0 } else { 0.5 };
            if best.as_ref().map(|(b, n)| score > *b || (score == *b && s.name < *n)).unwrap_or(true) {
                best = Some((score, s.name));
            }
        }
        best.map(|(_, n)| n)
    }

    /// The slicer's own process for `printer` at `layer` mm (Enchantments:
    /// a recipe's base). The printer's default wins when it has that layer
    /// height; otherwise an everyday quality (standard, optimal, balanced)
    /// before fine or fast ones.
    pub fn process_at_layer(&self, printer: &str, layer: f64) -> Option<String> {
        let default = self.resolve("machine", printer).and_then(|m| m.get("default_print_profile").and_then(Value::as_str).map(str::to_string));
        let layer_of = |s: &Standard| s.layer_height.or_else(|| self.resolve("process", &s.name).and_then(|m| num_of(&m, "layer_height"))).or_else(|| {
            let head = s.name.split("mm").next()?;
            head.trim().parse::<f64>().ok()
        });
        let rank = |q: Option<&str>| match q {
            Some("standard" | "optimal" | "balanced") => 3,
            Some("quality" | "high quality" | "fine" | "detail") => 2,
            None => 2,
            Some(_) => 1,
        };
        let mut best: Option<(i32, String)> = None;
        for s in self.standards("process") {
            if !s.printers.is_empty() && !s.printers.iter().any(|p| p == printer) {
                continue;
            }
            let Some(l) = layer_of(&s) else { continue };
            if (l - layer).abs() > 0.001 {
                continue;
            }
            let score = if default.as_deref() == Some(s.name.as_str()) { 10 } else { rank(s.quality.as_deref()) } + if s.printers.is_empty() { 0 } else { 4 };
            if best.as_ref().map(|(b, n)| score > *b || (score == *b && s.name < *n)).unwrap_or(true) {
                best = Some((score, s.name));
            }
        }
        best.map(|(_, n)| n)
    }

    /// The slicer's filament preset that best fits a filament from the
    /// library on `printer` (a printer preset name, or "" for any): the
    /// brand's own preset when the slicer ships one ("brand"), else the
    /// generic one for its type ("generic"), else any of that type ("type").
    pub fn match_filament(&self, brand: &str, name: &str, material: &str, printer: &str) -> Option<(String, &'static str)> {
        if let Some(hit) = self.match_filament_of(brand, name, material, printer) {
            return Some(hit);
        }
        // "PLA+", "PLA-CF", "PETG HF": fall back to the plain family.
        let family = material.split(|c: char| !c.is_alphanumeric()).next().unwrap_or("");
        if !family.is_empty() && family.len() < material.trim().len() {
            if let Some((n, _)) = self.match_filament_of(brand, name, family, printer) {
                return Some((n, "type"));
            }
        }
        if printer.is_empty() {
            return None;
        }
        // Nothing of its type for this printer: a close material's preset
        // ("related"), else any filament this printer has ("material"). The
        // printer-specific parts (start code, cooling setup) are right either
        // way; the material's own values go on top (see [`material_defaults`]).
        for t in related_materials(material) {
            if let Some((n, _)) = self.match_filament_of("Generic", "", t, printer) {
                return Some((n, "related"));
            }
        }
        for t in ["PLA", "PETG"] {
            if let Some((n, _)) = self.match_filament_of("Generic", "", t, printer) {
                return Some((n, "material"));
            }
        }
        None
    }

    /// The brand's own filament preset for this filament, for any printer:
    /// what another slicer can lend when the target slicer has none.
    pub fn brand_preset(&self, brand: &str, name: &str, material: &str) -> Option<String> {
        match self.match_filament_of(brand, name, material, "") {
            Some((n, "brand")) => Some(n),
            _ => None,
        }
    }

    /// A preset's filament settings (see [`FILAMENT_KEYS`]), inherits applied.
    pub fn filament_settings(&self, name: &str) -> Map<String, Value> {
        self.resolve("filament", name)
            .map(|m| m.into_iter().filter(|(k, _)| FILAMENT_KEYS.contains(&k.as_str())).collect())
            .unwrap_or_default()
    }

    fn match_filament_of(&self, brand: &str, name: &str, material: &str, printer: &str) -> Option<(String, &'static str)> {
        let norm = |s: &str| s.to_lowercase().chars().filter(|c| c.is_alphanumeric()).collect::<String>();
        let brand_n = norm(brand);
        let material_n = norm(material);
        let want = tokens(name);
        let mut best: Option<(f64, String, &'static str)> = None;
        for s in self.standards("filament") {
            if !printer.is_empty() && !s.printers.is_empty() && !s.printers.iter().any(|p| p == printer) {
                continue;
            }
            let Some(t) = s.filament_type.as_deref().map(norm) else { continue };
            if t != material_n {
                continue;
            }
            let vendor = s.filament_vendor.as_deref().map(norm).unwrap_or_default();
            let same_brand = !brand_n.is_empty() && !vendor.is_empty() && (vendor.starts_with(&brand_n) || brand_n.starts_with(&vendor));
            let generic = vendor == "generic" || s.name.to_lowercase().starts_with("generic");
            let got = tokens(s.name.split('@').next().unwrap_or(&s.name));
            let shared = want.iter().filter(|t| got.contains(t)).count() as f64 / want.len().max(got.len()).max(1) as f64;
            let (score, how) = if same_brand {
                (3.0 + shared, "brand")
            } else if generic {
                (2.0 + shared, "generic")
            } else {
                (1.0 + shared, "type")
            };
            let score = score + if s.printers.is_empty() { 0.0 } else { 0.25 };
            if best.as_ref().map(|(b, n, _)| score > *b || (score == *b && s.name < *n)).unwrap_or(true) {
                best = Some((score, s.name, how));
            }
        }
        best.map(|(_, n, h)| (n, h))
    }

    /// The standard called `name`, if this slicer has it.
    pub fn standard(&self, kind: &str, name: &str) -> Option<Standard> {
        self.standards(kind).into_iter().find(|s| s.name == name)
    }

    /// The closest base this slicer has for `wanted` (from another slicer):
    /// the same name, else the most similar name, if it's similar enough.
    pub fn best_base(&self, kind: &str, wanted: &str) -> Option<String> {
        if self.has(kind, wanted) {
            return Some(wanted.to_string());
        }
        let want = tokens(wanted);
        let mut best: Option<(f64, String)> = None;
        for b in self.names(kind).into_iter().filter(|b| b.concrete) {
            let got = tokens(&b.name);
            let shared = want.iter().filter(|t| got.contains(t)).count() as f64;
            let score = shared / (want.len().max(got.len()).max(1) as f64);
            if score >= 0.6 && best.as_ref().map(|(s, _)| score > *s).unwrap_or(true) {
                best = Some((score, b.name));
            }
        }
        best.map(|(_, n)| n)
    }
}

fn tokens(s: &str) -> Vec<String> {
    s.to_lowercase()
        .split(|c: char| !c.is_alphanumeric() && c != '.')
        .filter(|t| !t.is_empty())
        .map(str::to_string)
        .collect()
}

/// A safe file name for a preset name.
pub fn file_name_for(name: &str) -> String {
    let clean: String = name
        .trim()
        .chars()
        .map(|c| {
            if "/\\:*?\"<>|".contains(c) || c.is_control() {
                '-'
            } else {
                c
            }
        })
        .collect();
    format!("{}.json", clean.trim_matches(['.', ' ']))
}

/// What casting would do, worked out before anything is written.
#[derive(Debug, Clone, Serialize)]
pub struct CastPlan {
    pub kind: String,
    pub name: String,
    pub file: String,
    pub account: String,
    pub base: Option<String>,
    /// The slicer has the base preset.
    pub base_found: bool,
    /// A preset with this file name is already there.
    pub exists: bool,
    /// Settings the base doesn't have, which this slicer may ignore.
    pub unknown_keys: Vec<String>,
    /// Printers in `compatible_printers` this slicer doesn't know.
    pub unknown_printers: Vec<String>,
    #[serde(skip)]
    pub json: Vec<u8>,
    #[serde(skip)]
    pub info: Vec<u8>,
    #[serde(skip)]
    pub path: PathBuf,
}

impl CastPlan {
    /// The hash the written file will have, for the cast log.
    pub fn hash(&self) -> String {
        short_hash(&self.json)
    }
}

/// Plans writing a preset of `kind` called `name`, built on `base`, with
/// `values` (settings in Orca's string form), into an account folder.
#[allow(clippy::too_many_arguments)]
pub fn plan_cast(
    cfg: &Path,
    bundle: Option<&Path>,
    account: &str,
    kind: &str,
    name: &str,
    base: Option<&str>,
    values: &Map<String, Value>,
    now: u64,
) -> Result<CastPlan> {
    let index = Index::build_with(cfg, Some(account), bundle);
    plan_cast_with(&index, cfg, account, kind, name, base, values, now)
}

/// Like [`plan_cast`], with an index already built for this account (for
/// casting many presets at once).
#[allow(clippy::too_many_arguments)]
pub fn plan_cast_with(
    index: &Index,
    cfg: &Path,
    account: &str,
    kind: &str,
    name: &str,
    base: Option<&str>,
    values: &Map<String, Value>,
    now: u64,
) -> Result<CastPlan> {
    if !KINDS.contains(&kind) {
        return Err(format!("{kind} isn't a preset kind."));
    }
    if account.is_empty()
        || account.contains(['/', '\\'])
        || account.starts_with('.')
        || !cfg.join("user").join(account).is_dir()
    {
        return Err(
            "That slicer account folder isn't there. Open the slicer once, then try again.".into(),
        );
    }
    if name.trim().is_empty() {
        return Err("The preset needs a name.".into());
    }
    let file = file_name_for(name);
    if is_blocked(&file) {
        return Err("Choose another name: that one looks like a login file.".into());
    }
    let base = base.map(str::trim).filter(|b| !b.is_empty());
    let base_raw = base.and_then(|b| index.get(kind, b));
    let flat = base.and_then(|b| index.resolve(kind, b));
    let unknown_keys = match &flat {
        Some(f) => values
            .keys()
            .filter(|k| !f.contains_key(*k) && !ALWAYS_KNOWN.contains(&k.as_str()))
            .cloned()
            .collect(),
        None => Vec::new(),
    };
    let unknown_printers = match values.get("compatible_printers") {
        Some(Value::Array(a)) => a
            .iter()
            .filter_map(Value::as_str)
            .filter(|p| !p.is_empty() && !index.has("machine", p))
            .map(str::to_string)
            .collect(),
        _ => Vec::new(),
    };
    let mut out = Map::new();
    for (k, v) in values {
        if !META.contains(&k.as_str()) {
            out.insert(k.clone(), v.clone());
        }
    }
    out.insert("from".into(), Value::String("User".into()));
    if let Some(b) = base {
        out.insert("inherits".into(), Value::String(b.into()));
    }
    out.insert("name".into(), Value::String(name.trim().into()));
    let id_key = match kind {
        "filament" => "filament_settings_id",
        "process" => "print_settings_id",
        _ => "printer_settings_id",
    };
    out.insert(
        id_key.into(),
        Value::Array(vec![Value::String(name.trim().into())]),
    );
    // The base's version, or the nearest one up its inherits chain (Bambu's
    // "@BBL A1" presets leave it to their parents), like the slicer's own presets.
    let version = base_raw
        .as_ref()
        .and_then(|m| str_of(m, "version"))
        .or_else(|| flat.as_ref().and_then(|m| str_of(m, "version")))
        .unwrap_or_else(|| "1.0.0.0".into());
    out.insert("version".into(), Value::String(version));
    let mut json = serde_json::to_vec_pretty(&Value::Object(out)).map_err(|e| e.to_string())?;
    json.push(b'\n');
    // Bambu points at its system preset's id; Anycubic and others use its name.
    let base_id = base_raw
        .as_ref()
        .and_then(|m| str_of(m, "setting_id"))
        .filter(|s| !s.is_empty())
        .or_else(|| base.map(str::to_string))
        .unwrap_or_default();
    let user_id = if account == "default" { "" } else { account };
    let info = format!("sync_info = \nuser_id = {user_id}\nsetting_id = \nbase_id = {base_id}\nupdated_time = {now}\n").into_bytes();
    let path = cfg.join("user").join(account).join(kind).join(&file);
    Ok(CastPlan {
        kind: kind.into(),
        name: name.trim().into(),
        exists: path.exists(),
        file,
        account: account.into(),
        base: base.map(str::to_string),
        base_found: base_raw.is_some(),
        unknown_keys,
        unknown_printers,
        json,
        info,
        path,
    })
}

fn write_atomic(path: &Path, data: &[u8]) -> Result<()> {
    let tmp = path.with_extension("spoolbook-tmp");
    std::fs::write(&tmp, data).map_err(|e| format!("Couldn't write {}: {e}", path.display()))?;
    std::fs::rename(&tmp, path).map_err(|e| format!("Couldn't write {}: {e}", path.display()))
}

/// Copies the preset folder a cast writes into (its `.json` and `.info` files
/// only) to `<backups>/<unix time>/<kind>/`, keeping the newest `keep`.
pub fn backup(
    cfg: &Path,
    account: &str,
    kind: &str,
    backups: &Path,
    now: u64,
    keep: usize,
) -> Result<PathBuf> {
    let src = cfg.join("user").join(account).join(kind);
    let mut dest = backups.join(now.to_string());
    let mut n = 1;
    while dest.exists() {
        dest = backups.join(format!("{now}-{n}"));
        n += 1;
    }
    let to = dest.join(kind);
    std::fs::create_dir_all(&to)
        .map_err(|e| format!("Couldn't make a backup in {}: {e}", to.display()))?;
    for e in std::fs::read_dir(&src).into_iter().flatten().flatten() {
        let p = e.path();
        let name = e.file_name().to_string_lossy().into_owned();
        if (name.ends_with(".json") || name.ends_with(".info")) && may_read(cfg, &p) {
            std::fs::copy(&p, to.join(&name))
                .map_err(|e| format!("Couldn't back up {name}: {e}"))?;
        }
    }
    let mut all: Vec<PathBuf> = std::fs::read_dir(backups)
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.is_dir())
        .collect();
    all.sort_by_key(|p| version_key(&p.file_name().unwrap_or_default().to_string_lossy()));
    while all.len() > keep.max(1) {
        let old = all.remove(0);
        let _ = std::fs::remove_dir_all(old);
    }
    Ok(dest)
}

/// Writes a planned preset and its `.info`.
pub fn write_cast(plan: &CastPlan) -> Result<()> {
    let dir = plan.path.parent().ok_or("No folder")?;
    std::fs::create_dir_all(dir).map_err(|e| format!("Couldn't make {}: {e}", dir.display()))?;
    write_atomic(&plan.path, &plan.json)?;
    write_atomic(&plan.path.with_extension("info"), &plan.info)
}

/// Calibrated values for one printer + filament + nozzle (Attunement). Only
/// what was calibrated is set.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Attuned {
    #[serde(default)]
    pub flow_ratio: Option<f64>,
    #[serde(default)]
    pub pressure_advance: Option<f64>,
    #[serde(default)]
    pub max_volumetric_speed: Option<f64>,
    #[serde(default)]
    pub nozzle_temp: Option<f64>,
    #[serde(default)]
    pub retraction_length: Option<f64>,
    #[serde(default)]
    pub retraction_speed: Option<f64>,
}

/// The filament preset settings a calibration sets (Orca's string form).
pub fn attuned_values(a: &Attuned) -> Map<String, Value> {
    let mut m = Map::new();
    let ok = |v: Option<f64>| v.filter(|v| v.is_finite() && *v >= 0.0);
    if let Some(v) = ok(a.flow_ratio).filter(|v| *v > 0.0) {
        m.insert("filament_flow_ratio".into(), orca_num(v));
    }
    if let Some(v) = ok(a.pressure_advance) {
        m.insert("enable_pressure_advance".into(), json_strs(&["1"]));
        m.insert("pressure_advance".into(), orca_num(v));
    }
    if let Some(v) = ok(a.max_volumetric_speed).filter(|v| *v > 0.0) {
        m.insert("filament_max_volumetric_speed".into(), orca_num(v));
    }
    if let Some(v) = ok(a.nozzle_temp).filter(|v| *v > 0.0) {
        m.insert("nozzle_temperature".into(), orca_num(v));
    }
    if let Some(v) = ok(a.retraction_length) {
        m.insert("filament_retraction_length".into(), orca_num(v));
    }
    if let Some(v) = ok(a.retraction_speed).filter(|v| *v > 0.0) {
        m.insert("filament_retraction_speed".into(), orca_num(v));
    }
    m
}

/// What SpoolBook knows about a filament, for building its slicer preset.
/// Temperatures in °C, speeds in mm³/s, cost per kg in the library's currency.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct FilamentFacts {
    pub brand: String,
    pub name: String,
    /// The slicer's filament type: PLA, PETG, PLA-CF...
    pub material: String,
    #[serde(default)]
    pub diameter: Option<f64>,
    #[serde(default)]
    pub density: Option<f64>,
    #[serde(default)]
    pub nozzle: Option<f64>,
    #[serde(default)]
    pub nozzle_first_layer: Option<f64>,
    #[serde(default)]
    pub nozzle_min: Option<f64>,
    #[serde(default)]
    pub nozzle_max: Option<f64>,
    #[serde(default)]
    pub bed_textured: Option<f64>,
    #[serde(default)]
    pub bed_smooth: Option<f64>,
    #[serde(default)]
    pub bed_cool: Option<f64>,
    #[serde(default)]
    pub bed_engineering: Option<f64>,
    #[serde(default)]
    pub bed_supertack: Option<f64>,
    /// When the maker gives one bed temperature for every plate.
    #[serde(default)]
    pub bed: Option<f64>,
    #[serde(default)]
    pub max_volumetric_speed: Option<f64>,
    #[serde(default)]
    pub flow_ratio: Option<f64>,
    #[serde(default)]
    pub fan_min: Option<f64>,
    #[serde(default)]
    pub fan_max: Option<f64>,
    #[serde(default)]
    pub cost_per_kg: Option<f64>,
    /// `#RRGGBB`
    #[serde(default)]
    pub color: Option<String>,
    /// The printing values (temperatures, flow, fan) are only a copy of a
    /// slicer's bundled preset (Lore core), not the maker's or yours.
    #[serde(default)]
    pub from_slicer: bool,
}

impl FilamentFacts {
    /// Without the printing values: for a preset built on the slicer's own
    /// preset for this filament, which knows them better than a copy of
    /// another slicer's.
    pub fn without_print_values(&self) -> Self {
        Self {
            nozzle: None,
            nozzle_first_layer: None,
            nozzle_min: None,
            nozzle_max: None,
            bed_textured: None,
            bed_smooth: None,
            bed_cool: None,
            bed_engineering: None,
            bed_supertack: None,
            bed: None,
            max_volumetric_speed: None,
            flow_ratio: None,
            fan_min: None,
            fan_max: None,
            ..self.clone()
        }
    }
}

fn orca_num(v: f64) -> Value {
    let s = if (v - v.round()).abs() < 1e-9 { format!("{}", v.round() as i64) } else { format!("{}", (v * 1000.0).round() / 1000.0) };
    Value::Array(vec![Value::String(s)])
}

/// The settings a filament preset sets for this filament on `printer`, over
/// whatever base preset it's built on. Only what's known is set.
pub fn filament_values(f: &FilamentFacts, printer: &str) -> Map<String, Value> {
    let mut m = Map::new();
    let mut set = |k: &str, v: Option<f64>| {
        if let Some(v) = v.filter(|v| v.is_finite() && *v > 0.0) {
            m.insert(k.into(), orca_num(v));
        }
    };
    set("nozzle_temperature", f.nozzle);
    set("nozzle_temperature_initial_layer", f.nozzle_first_layer.or(f.nozzle));
    // The recommended range goes in whole or not at all: half of one (only the
    // top from the data sheet, the bottom left from the base preset) can end up
    // above the print temperature, and the slicer then refuses to mix it with
    // filaments that print a little cooler. A missing end comes from the
    // material's usual range, and the range always holds the print temperature.
    if f.nozzle_min.is_some() || f.nozzle_max.is_some() {
        let usual = material_defaults(&f.material);
        let usual_of = |k: &str| usual.get(k).and_then(|v| v.as_array()?.first()?.as_str()?.parse::<f64>().ok());
        let mut low = f.nozzle_min.or_else(|| usual_of("nozzle_temperature_range_low"));
        let mut high = f.nozzle_max.or_else(|| usual_of("nozzle_temperature_range_high"));
        for t in [f.nozzle, f.nozzle_first_layer].into_iter().flatten() {
            low = low.map(|l| l.min(t));
            high = high.map(|h| h.max(t));
        }
        if let (Some(l), Some(h)) = (low, high) {
            if l <= h {
                set("nozzle_temperature_range_low", Some(l));
                set("nozzle_temperature_range_high", Some(h));
            }
        }
    }
    let any_plate = f.bed_textured.or(f.bed_smooth).or(f.bed_cool).or(f.bed_engineering).or(f.bed_supertack).is_some();
    let fallback = if any_plate { None } else { f.bed };
    for (key, v) in [
        ("textured_plate_temp", f.bed_textured.or(fallback)),
        ("hot_plate_temp", f.bed_smooth.or(fallback)),
        ("cool_plate_temp", f.bed_cool),
        ("eng_plate_temp", f.bed_engineering.or(fallback)),
        ("supertack_plate_temp", f.bed_supertack),
    ] {
        set(key, v);
        set(&format!("{key}_initial_layer"), v);
    }
    set("filament_max_volumetric_speed", f.max_volumetric_speed);
    set("filament_flow_ratio", f.flow_ratio);
    set("filament_density", f.density);
    set("filament_diameter", f.diameter);
    set("filament_cost", f.cost_per_kg);
    set("fan_min_speed", f.fan_min);
    set("fan_max_speed", f.fan_max);
    if !f.brand.trim().is_empty() {
        m.insert("filament_vendor".into(), json_strs(&[f.brand.trim()]));
    }
    if !f.material.trim().is_empty() {
        m.insert("filament_type".into(), json_strs(&[f.material.trim()]));
    }
    if let Some(c) = f.color.as_deref().filter(|c| c.len() == 7 && c.starts_with('#') && c[1..].chars().all(|x| x.is_ascii_hexdigit())) {
        m.insert("default_filament_colour".into(), json_strs(&[&c.to_uppercase()]));
    }
    if !printer.is_empty() {
        m.insert("compatible_printers".into(), json_strs(&[printer]));
    }
    m
}

fn json_strs(v: &[&str]) -> Value {
    Value::Array(v.iter().map(|s| Value::String(s.to_string())).collect())
}

/// The name SpoolBook casts a filament under: "SB · SUNLU PETG @Bambu Lab A1 0.4 nozzle",
/// or with a variant, "SB · SUNLU PETG · Fast @Bambu Lab A1 0.4 nozzle".
pub fn filament_preset_name(f: &FilamentFacts, variant: &str, printer: &str) -> String {
    let brand = f.brand.trim();
    let name = f.name.trim();
    let label = if brand.is_empty() || name.to_lowercase().starts_with(&brand.to_lowercase()) { name.to_string() } else { format!("{brand} {name}") };
    let label = match variant.trim() {
        "" => label,
        v => format!("{label} · {v}"),
    };
    if printer.is_empty() {
        format!("SB · {label}")
    } else {
        format!("SB · {label} @{printer}")
    }
}

/// Tuning styles: starting points for a filament's variants. Each is a set of
/// changes over the base, the brand's preset and your library's data, which
/// your own changes and calibration results then sit on top of.
/// (id, label, what it does)
pub const STYLES: &[(&str, &str, &str)] = &[
    ("balanced", "Balanced", "The filament's own settings, unchanged."),
    ("quality", "High quality", "A little cooler and slower to flow, with more time to cool each layer, for cleaner surfaces and overhangs."),
    ("fast", "Fast", "Hotter so it can melt faster, a higher flow limit, and full cooling where the material takes it."),
    ("large", "Large prints", "Shrinkage compensation, less cooling, a warmer bed and a warm chamber for materials that warp, so big parts stay flat and true to size."),
    ("strong", "Strong", "Hotter with less cooling and a gentler flow limit, so layers bond better for functional parts."),
    ("draft", "Draft", "As fast as the filament will reasonably go, for test fits and rough parts."),
];

/// The material family a filament type belongs to, for the style rules.
fn family_of(material: &str) -> &'static str {
    let m = material.to_uppercase();
    let has = |s: &str| m.contains(s);
    if has("TPU") || has("TPE") || has("FLEX") {
        "flex"
    } else if has("ASA") {
        "asa"
    } else if has("ABS") {
        "abs"
    } else if has("PC") && !has("PCTG") {
        "pc"
    } else if has("PA") || has("NYLON") || has("PPA") {
        "pa"
    } else if has("PETG") || has("PCTG") || has("PET") {
        "petg"
    } else if has("PLA") {
        "pla"
    } else {
        "other"
    }
}

/// Materials whose presets make a fair starting point for `material` on a
/// printer that has none of its own, closest first.
fn related_materials(material: &str) -> &'static [&'static str] {
    match family_of(material) {
        "asa" => &["ABS", "PETG"],
        "abs" => &["ASA", "PETG"],
        "pc" => &["PC", "ABS", "ASA"],
        "pa" => &["PA", "PA-CF", "PA6-CF", "PAHT-CF", "PC"],
        "petg" => &["PETG", "PCTG", "PET"],
        "pla" => &["PLA"],
        "flex" => &["TPU", "TPU-AMS", "FLEX"],
        _ => &[],
    }
}

/// Typical settings for a material family, for a preset built on another
/// material's base: nozzle and plate temperatures, cooling, density and a
/// modest flow limit. Values from the filament's own data and the brand's
/// preset go on top of these.
pub fn material_defaults(material: &str) -> Map<String, Value> {
    // (nozzle, low, high, bed, cool plate (0: not for it), fan min, fan max, density, max volumetric speed)
    let (nozzle, low, high, bed, cool, fan_min, fan_max, density, mvs) = match family_of(material) {
        "pla" => (210.0, 190.0, 230.0, 55.0, 35.0, 100.0, 100.0, 1.24, 15.0),
        "petg" => (240.0, 220.0, 260.0, 70.0, 0.0, 20.0, 40.0, 1.27, 12.0),
        "abs" => (255.0, 240.0, 270.0, 100.0, 0.0, 10.0, 30.0, 1.04, 16.0),
        "asa" => (260.0, 240.0, 280.0, 100.0, 0.0, 10.0, 40.0, 1.07, 16.0),
        "pc" => (270.0, 260.0, 290.0, 110.0, 0.0, 0.0, 20.0, 1.20, 12.0),
        "pa" => (270.0, 260.0, 290.0, 100.0, 0.0, 0.0, 20.0, 1.14, 10.0),
        "flex" => (225.0, 210.0, 240.0, 45.0, 35.0, 50.0, 100.0, 1.21, 3.6),
        _ => return Map::new(),
    };
    let mut m = Map::new();
    for (k, v) in [
        ("nozzle_temperature", nozzle),
        ("nozzle_temperature_initial_layer", nozzle),
        ("nozzle_temperature_range_low", low),
        ("nozzle_temperature_range_high", high),
        ("textured_plate_temp", bed),
        ("textured_plate_temp_initial_layer", bed),
        ("hot_plate_temp", bed),
        ("hot_plate_temp_initial_layer", bed),
        ("eng_plate_temp", bed),
        ("eng_plate_temp_initial_layer", bed),
        ("cool_plate_temp", cool),
        ("cool_plate_temp_initial_layer", cool),
        ("fan_min_speed", fan_min),
        ("fan_max_speed", fan_max),
        ("filament_density", density),
        ("filament_max_volumetric_speed", mvs),
    ] {
        // A plate temperature of 0 means "not for this plate" in Orca.
        m.insert(k.into(), orca_num(v));
    }
    m
}

/// Typical shrinkage after cooling, as Orca's `filament_shrink` (the size a
/// 100 mm part comes out at). A starting point for the shrinkage test.
fn typical_shrink(family: &str) -> Option<f64> {
    match family {
        "pla" => Some(99.8),
        "petg" => Some(99.7),
        "abs" => Some(99.3),
        "asa" => Some(99.4),
        "pc" => Some(99.4),
        "pa" => Some(99.0),
        _ => None,
    }
}

/// What a tuning style changes, given the settings it starts from (`current`:
/// the base with every earlier layer applied) and the filament type. Unknown
/// styles and "balanced" change nothing. Temperatures stay inside the
/// filament's own range when the preset has one.
pub fn style_values(style: &str, current: &Map<String, Value>, material: &str) -> Map<String, Value> {
    let mut out = Map::new();
    let mut shrink = None;
    let fam = family_of(material);
    let warps = matches!(fam, "abs" | "asa" | "pc" | "pa");
    let lo = num_of(current, "nozzle_temperature_range_low");
    let hi = num_of(current, "nozzle_temperature_range_high");
    let clamp_t = |t: f64| {
        let t = match hi { Some(h) if h > 0.0 && t > h => h, _ => t };
        match lo { Some(l) if l > 0.0 && t < l => l, _ => t }
    };
    let mut set = |k: &str, v: f64| {
        out.insert(k.into(), orca_num(v));
    };
    let cur = |k: &str| num_of(current, k).filter(|v| v.is_finite());
    let nozzle = |d: f64, set: &mut dyn FnMut(&str, f64)| {
        if let Some(t) = cur("nozzle_temperature") {
            set("nozzle_temperature", clamp_t(t + d));
        }
    };
    let flow = |x: f64, set: &mut dyn FnMut(&str, f64)| {
        if let Some(v) = cur("filament_max_volumetric_speed").filter(|v| *v > 0.0) {
            set("filament_max_volumetric_speed", (v * x * 10.0).round() / 10.0);
        }
    };
    let fan = |key: &str, x: f64, cap: Option<f64>, set: &mut dyn FnMut(&str, f64)| {
        if let Some(v) = cur(key) {
            let n = (v * x).round();
            set(key, cap.map_or(n, |c| n.min(c)).clamp(0.0, 100.0));
        }
    };
    match style {
        "quality" => {
            nozzle(-5.0, &mut set);
            flow(0.7, &mut set);
            let t = cur("slow_down_layer_time").unwrap_or(4.0);
            set("slow_down_layer_time", t.max(8.0));
            if matches!(fam, "pla" | "petg") {
                set("overhang_fan_speed", 100.0);
            }
        }
        "fast" | "draft" => {
            let (dt, x) = if style == "fast" { (10.0, 1.3) } else { (15.0, 1.5) };
            nozzle(dt, &mut set);
            flow(x, &mut set);
            if fam == "pla" {
                set("fan_max_speed", 100.0);
                if let Some(m) = cur("fan_min_speed") {
                    set("fan_min_speed", m.max(80.0));
                }
            }
            if style == "draft" {
                if let Some(t) = cur("slow_down_layer_time") {
                    set("slow_down_layer_time", (t / 2.0).max(2.0));
                }
            }
        }
        "large" => {
            let already = cur("filament_shrink").is_some_and(|s| (s - 100.0).abs() > 1e-6);
            if let (false, Some(s)) = (already, typical_shrink(fam)) {
                shrink = Some(s);
            }
            let cap = if warps { Some(20.0) } else { None };
            fan("fan_max_speed", 0.6, cap, &mut set);
            fan("fan_min_speed", 0.5, cap, &mut set);
            for k in ["textured_plate_temp", "hot_plate_temp", "eng_plate_temp", "cool_plate_temp"] {
                if let Some(t) = cur(k).filter(|t| *t > 0.0) {
                    set(k, t + 5.0);
                    set(&format!("{k}_initial_layer"), cur(&format!("{k}_initial_layer")).unwrap_or(t) + 5.0);
                }
            }
            if warps && cur("chamber_temperature").unwrap_or(0.0) < 40.0 {
                set("chamber_temperature", if fam == "pa" || fam == "pc" { 50.0 } else { 45.0 });
            }
        }
        "strong" => {
            nozzle(10.0, &mut set);
            flow(0.85, &mut set);
            fan("fan_max_speed", 0.6, None, &mut set);
            fan("fan_min_speed", 0.5, None, &mut set);
        }
        _ => {}
    }
    if let Some(s) = shrink {
        out.insert("filament_shrink".into(), Value::Array(vec![Value::String(format!("{s}%"))]));
    }
    // Nothing that's already the value it would be set to.
    out.retain(|k, v| current.get(k) != Some(v));
    out
}

/// A process recipe's setting in the shape the slicer keeps it: "*0.7" (or
/// "×0.7") scales the base's own number, and a plain value is spread over a
/// per-extruder list when the base keeps one. None when a scaled value has no
/// number in the base to scale.
pub fn recipe_value(v: &Value, base: Option<&Value>) -> Option<Value> {
    let scale = |b: &str, f: f64| -> Option<String> {
        let n: f64 = b.trim().trim_end_matches('%').parse().ok()?;
        let pct = b.trim().ends_with('%');
        let x = n * f;
        let txt = if n.fract() == 0.0 && !b.contains('.') { format!("{}", x.round()) } else { format!("{}", (x * 100.0).round() / 100.0) };
        Some(if pct { format!("{txt}%") } else { txt })
    };
    if let Some(s) = v.as_str() {
        let t = s.trim();
        if let Some(f) = t.strip_prefix('*').or_else(|| t.strip_prefix('×')).and_then(|f| f.trim().parse::<f64>().ok()) {
            return match base? {
                Value::String(b) => scale(b, f).map(Value::String),
                Value::Array(a) if !a.is_empty() => a
                    .iter()
                    .map(|x| x.as_str().and_then(|b| scale(b, f)).map(Value::String))
                    .collect::<Option<Vec<_>>>()
                    .map(Value::Array),
                _ => None,
            };
        }
        if let Some(Value::Array(a)) = base {
            return Some(Value::Array(vec![Value::String(t.to_string()); a.len().max(1)]));
        }
    }
    Some(v.clone())
}

/// One setting that differs between two presets.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Change {
    pub key: String,
    pub before: Option<Value>,
    pub after: Option<Value>,
}

/// What changed from `before` to `after` (settings only).
pub fn diff(before: &Map<String, Value>, after: &Map<String, Value>) -> Vec<Change> {
    let mut keys: Vec<&String> = before
        .keys()
        .chain(after.keys())
        .filter(|k| !META.contains(&k.as_str()))
        .collect();
    keys.sort();
    keys.dedup();
    keys.into_iter()
        .filter(|k| before.get(*k) != after.get(*k))
        .map(|k| Change {
            key: k.clone(),
            before: before.get(k).cloned(),
            after: after.get(k).cloned(),
        })
        .collect()
}

#[cfg(test)]
mod tests {

    #[test]
    fn nozzle_ranges_go_in_whole() {
        // JAYO's sheet gives only the top: the bottom is PETG's usual, not the base preset's 240.
        let f = FilamentFacts { brand: "JAYO".into(), name: "High Speed Matte PETG".into(), material: "PETG".into(), nozzle: Some(250.0), nozzle_max: Some(270.0), ..Default::default() };
        let v = filament_values(&f, "");
        assert_eq!(v["nozzle_temperature_range_low"], orca_num(220.0));
        assert_eq!(v["nozzle_temperature_range_high"], orca_num(270.0));
        // The range always holds the print temperature.
        let f = FilamentFacts { material: "PLA".into(), nozzle: Some(235.0), nozzle_min: Some(190.0), nozzle_max: Some(220.0), ..Default::default() };
        assert_eq!(filament_values(&f, "")["nozzle_temperature_range_high"], orca_num(235.0));
        // No range known: the base preset's stays.
        let f = FilamentFacts { material: "PLA".into(), nozzle: Some(210.0), ..Default::default() };
        assert!(filament_values(&f, "").get("nozzle_temperature_range_low").is_none());
    }

    #[test]
    fn recipe_values_fit_the_base() {
        use serde_json::json;
        assert_eq!(super::recipe_value(&json!("*0.7"), Some(&json!(["200"]))), Some(json!(["140"])));
        assert_eq!(super::recipe_value(&json!("×0.5"), Some(&json!("0.25"))), Some(json!("0.13")));
        assert_eq!(super::recipe_value(&json!("*2"), Some(&json!("15%"))), Some(json!("30%")));
        assert_eq!(super::recipe_value(&json!("*0.7"), None), None);
        assert_eq!(super::recipe_value(&json!("30"), Some(&json!(["25", "25"]))), Some(json!(["30", "30"])));
        assert_eq!(super::recipe_value(&json!("top"), Some(&json!("no ironing"))), Some(json!("top")));
        assert_eq!(super::recipe_value(&json!("1"), None), Some(json!("1")));
    }

    use super::*;
    use serde_json::json;

    fn put(p: &Path, s: &str) {
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(p, s).unwrap();
    }

    /// A slicer config folder like Bambu Studio's.
    fn bambu() -> tempfile::TempDir {
        let d = tempfile::tempdir().unwrap();
        let c = d.path();
        put(
            &c.join("system/BBL/filament/fdm_filament_pla.json"),
            r#"{"name":"fdm_filament_pla","instantiation":"false","nozzle_temperature":["220"],"filament_type":["PLA"]}"#,
        );
        put(
            &c.join("system/BBL/filament/Generic PLA @BBL A1.json"),
            r#"{"name":"Generic PLA @BBL A1","inherits":"fdm_filament_pla","setting_id":"GFSL99_05","version":"02.00.00.54","filament_max_volumetric_speed":["15"],"textured_plate_temp":["55"],"filament_cost":["20"]}"#,
        );
        put(
            &c.join("system/BBL/machine/Bambu Lab A1 0.4 nozzle.json"),
            r#"{"name":"Bambu Lab A1 0.4 nozzle"}"#,
        );
        put(
            &c.join("user/1234567890/filament/Inland PLA @BBL A1.json"),
            r#"{"name":"Inland PLA @BBL A1","inherits":"Generic PLA @BBL A1","from":"User","version":"02.00.00.54","filament_settings_id":["Inland PLA @BBL A1"],"filament_max_volumetric_speed":["24"],"textured_plate_temp":["60"],"filament_cost":["18"]}"#,
        );
        put(&c.join("user/1234567890/filament/Inland PLA @BBL A1.info"), "sync_info = update\nuser_id = 1234567890\nsetting_id = PFUS10a3dc228f161c\nbase_id = GFSL99_05\nupdated_time = 1772964541\n");
        put(
            &c.join("user/default/process/0.20 Fast.json"),
            r#"{"name":"0.20 Fast","inherits":"0.20mm Standard @BBL A1","outer_wall_speed":["250"]}"#,
        );
        // Things that must never be read.
        put(&c.join("BambuStudio.conf"), r#"{"token":"secret"}"#);
        put(
            &c.join("user/1234567890/filament/user_info.json"),
            r#"{"name":"x"}"#,
        );
        put(
            &c.join("user/1234567890/filament/login_token.json"),
            r#"{"name":"x"}"#,
        );
        d
    }

    #[test]
    fn refuses_login_files() {
        let d = bambu();
        let c = d.path();
        assert!(!may_read(c, &c.join("BambuStudio.conf")));
        assert!(!may_read(
            c,
            &c.join("user/1234567890/filament/user_info.json")
        ));
        assert!(!may_read(
            c,
            &c.join("user/1234567890/filament/login_token.json")
        ));
        assert!(!may_read(
            c,
            &c.join("user/1234567890/filament/../../BambuStudio.conf")
        ));
        assert!(!may_read(c, &c.join("AnycubicSlicerNext.conf")));
        assert!(!may_read(c, &c.join("Creality Print/7.3/user_info.json")));
        assert!(may_read(
            c,
            &c.join("user/1234567890/filament/Inland PLA @BBL A1.json")
        ));
        assert!(may_read(
            c,
            &c.join("system/BBL/filament/Generic PLA @BBL A1.json")
        ));
        assert!(read_user_preset(c, "1234567890", "filament", "user_info.json").is_err());
        assert!(read_user_preset(c, "..", "filament", "x.json").is_err());
    }

    #[test]
    fn scans_user_presets_only() {
        let d = bambu();
        let (found, skipped) = scan(d.path());
        let names: Vec<&str> = found.iter().map(|f| f.name.as_str()).collect();
        assert_eq!(names, ["Inland PLA @BBL A1", "0.20 Fast"]);
        assert_eq!(skipped.len(), 2, "{skipped:?}");
        let inland = &found[0];
        assert_eq!(inland.inherits.as_deref(), Some("Generic PLA @BBL A1"));
        assert_eq!(inland.updated, Some(1772964541));
        assert_eq!(
            inland.values.get("filament_max_volumetric_speed"),
            Some(&json!(["24"]))
        );
        assert!(
            !inland.values.contains_key("name")
                && !inland.values.contains_key("filament_settings_id")
        );
        assert_eq!(found[1].account, "default");
        assert_ne!(inland.account_key, "1234567890");
    }

    #[test]
    fn finds_printer_connections_without_logins() {
        let d = bambu();
        let c = d.path();
        put(
            &c.join("user/default/machine/Bambu Lab A1 0.4 nozzle Octo.json"),
            r#"{"name":"Bambu Lab A1 0.4 nozzle Octo","inherits":"Bambu Lab A1 0.4 nozzle","host_type":"octoprint","print_host":"10.0.1.49","printhost_apikey":"SECRETKEY","printhost_password":"pw"}"#,
        );
        put(&c.join("user/default/machine/Plain.json"), r#"{"name":"Plain","inherits":"Bambu Lab A1 0.4 nozzle"}"#);
        let found = connections(c);
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].name, "Bambu Lab A1 0.4 nozzle Octo");
        assert_eq!(found[0].host, "10.0.1.49");
        assert_eq!(found[0].host_type, "octoprint");
        assert_eq!(found[0].inherits.as_deref(), Some("Bambu Lab A1 0.4 nozzle"));
        assert!(!serde_json::to_string(&found).unwrap().contains("SECRET"));
        let mut m: Map<String, Value> = serde_json::from_str(r#"{"print_host":"x","printhost_apikey":"k","printhost_user":"u","printhost_port":"80","host_type":"moonraker","nozzle_diameter":["0.4"]}"#).unwrap();
        without_secrets(&mut m);
        let mut keys: Vec<&String> = m.keys().collect();
        keys.sort();
        assert_eq!(keys, ["host_type", "nozzle_diameter", "print_host", "printhost_port"]);
    }

    #[test]
    fn a_projects_printer_is_the_users_preset_without_its_login() {
        let d = bambu();
        let c = d.path();
        put(
            &c.join("user/default/machine/Bambu Lab A1 0.4 nozzle Octo.json"),
            r#"{"name":"Bambu Lab A1 0.4 nozzle Octo","inherits":"Bambu Lab A1 0.4 nozzle","host_type":"octoprint","print_host":"10.0.1.49","printhost_apikey":"SECRETKEY","nozzle_diameter":["0.4"]}"#,
        );
        let ix = Index::build(c, Some("default"));
        let name = "Bambu Lab A1 0.4 nozzle Octo";
        let mut m = ix.resolve("machine", name).unwrap();
        assert!(m.contains_key("printhost_apikey"), "the slicer's own preset has it");
        without_secrets(&mut m);
        let p = ix.project_preset("machine", name, name, m);
        assert_eq!(p.name, name);
        assert_eq!(p.inherits, "Bambu Lab A1 0.4 nozzle");
        let text = serde_json::to_string(&(p.settings.clone(), p.different.clone())).unwrap();
        assert!(!text.contains("SECRET") && !text.contains("printhost_apikey"), "{text}");
        // The rest matches the user's preset, so the slicer shows it selected and unchanged.
        assert_eq!(p.settings.get("print_host"), Some(&json!("10.0.1.49")));
        assert_eq!(p.settings.get("host_type"), Some(&json!("octoprint")));
    }

    #[test]
    fn a_parent_comes_from_the_same_vendor() {
        let d = tempfile::tempdir().unwrap();
        let c = d.path();
        for (v, temp, ty) in [("AAA", "111", "PLA"), ("BBL", "222", "PLA"), ("ZZZ", "333", "PETG")] {
            put(&c.join(format!("system/{v}/filament/fdm_filament_common.json")), &format!(r#"{{"name":"fdm_filament_common","instantiation":"false","nozzle_temperature":["{temp}"],"filament_type":["{ty}"]}}"#));
            put(&c.join(format!("system/{v}/filament/tpl.json")), &format!(r#"{{"name":"tpl","instantiation":"false","fan_max_speed":["{temp}"]}}"#));
            put(&c.join(format!("system/{v}/filament/Generic {v}.json")), &format!(r#"{{"name":"Generic {v}","inherits":"fdm_filament_common","include":["tpl"]}}"#));
        }
        // A vendor without its own falls back to whoever has it.
        put(&c.join("system/Solo/filament/Solo PLA.json"), r#"{"name":"Solo PLA","inherits":"Generic BBL"}"#);
        put(&c.join("user/default/filament/Mine.json"), r#"{"name":"Mine","inherits":"Generic ZZZ"}"#);
        let ix = Index::build(c, Some("default"));
        for (name, temp) in [("Generic AAA", "111"), ("Generic BBL", "222"), ("Generic ZZZ", "333"), ("Solo PLA", "222"), ("Mine", "333")] {
            let m = ix.resolve("filament", name).unwrap();
            assert_eq!((&m["nozzle_temperature"], &m["fan_max_speed"]), (&json!([temp]), &json!([temp])), "{name}");
        }
        let types: Vec<_> = ix.standards("filament").into_iter().map(|s| (s.name, s.filament_type.unwrap())).collect();
        assert!(types.contains(&("Generic ZZZ".into(), "PETG".into())) && types.contains(&("Generic BBL".into(), "PLA".into())));
    }

    #[test]
    fn resolves_inherits_chains() {
        let d = bambu();
        let ix = Index::build(d.path(), Some("1234567890"));
        let flat = ix.resolve("filament", "Inland PLA @BBL A1").unwrap();
        assert_eq!(flat.get("nozzle_temperature"), Some(&json!(["220"])));
        assert_eq!(
            flat.get("filament_max_volumetric_speed"),
            Some(&json!(["24"]))
        );
        assert_eq!(
            ix.best_base("filament", "Generic PLA @BBL A1").as_deref(),
            Some("Generic PLA @BBL A1")
        );
        assert_eq!(
            ix.best_base("filament", "Generic PLA @BBL A1 0.4 nozzle")
                .as_deref(),
            Some("Generic PLA @BBL A1")
        );
        assert_eq!(
            ix.best_base("filament", "Overture TPU @Anycubic Kobra S1"),
            None
        );
        let names = ix.names("filament");
        assert!(names[0].concrete && !names.last().unwrap().concrete);
    }

    #[test]
    fn project_presets_point_at_the_slicers_own() {
        let d = bambu();
        let ix = Index::build(d.path(), Some("1234567890"));
        // The slicer's own printer, unchanged: no parent, nothing different.
        let printer = ix.project_preset("machine", "Bambu Lab A1 0.4 nozzle", "Bambu Lab A1 0.4 nozzle", ix.resolve("machine", "Bambu Lab A1 0.4 nozzle").unwrap());
        assert_eq!(printer.inherits, "");
        assert!(printer.different.is_empty());
        // A user preset: its system parent, and only what it changes.
        let user = ix.project_preset("filament", "Inland PLA @BBL A1", "Inland PLA @BBL A1", ix.resolve("filament", "Inland PLA @BBL A1").unwrap());
        assert_eq!(user.inherits, "Generic PLA @BBL A1");
        assert_eq!(user.different, ["filament_cost", "filament_max_volumetric_speed", "textured_plate_temp"]);
        // SpoolBook's own, built on the user preset: still the system parent.
        let mut v = ix.resolve("filament", "Inland PLA @BBL A1").unwrap();
        v.insert("nozzle_temperature".into(), json!(["215"]));
        let ours = ix.project_preset("filament", "SB · Inland PLA @Bambu Lab A1 0.4 nozzle", "Inland PLA @BBL A1", v);
        assert_eq!(ours.inherits, "Generic PLA @BBL A1");
        assert!(ours.different.contains(&"nozzle_temperature".to_string()));
        assert_eq!(ix.system_parent("filament", "Generic PLA @BBL A1").as_deref(), Some("Generic PLA @BBL A1"));
    }

    #[test]
    fn casts_with_info_and_backup() {
        let d = bambu();
        let c = d.path();
        let src = read_user_preset(c, "1234567890", "filament", "Inland PLA @BBL A1.json").unwrap();
        let mut values = src.values.clone();
        values.insert("made_up_setting".into(), json!(["1"]));
        values.insert(
            "compatible_printers".into(),
            json!(["Bambu Lab A1 0.4 nozzle", "Anycubic Kobra S1 0.4 nozzle"]),
        );
        let plan = plan_cast(c, None,
            "1234567890",
            "filament",
            "Inland PLA · SpoolBook",
            Some("Generic PLA @BBL A1"),
            &values,
            1780000000,
        )
        .unwrap();
        assert!(plan.base_found && !plan.exists);
        assert_eq!(plan.unknown_keys, ["made_up_setting"]);
        assert_eq!(plan.unknown_printers, ["Anycubic Kobra S1 0.4 nozzle"]);
        let info = String::from_utf8(plan.info.clone()).unwrap();
        assert!(
            info.contains("base_id = GFSL99_05")
                && info.contains("updated_time = 1780000000")
                && info.contains("user_id = 1234567890")
        );
        let backups = c.join("backups");
        let b = backup(c, "1234567890", "filament", &backups, 1780000000, 2).unwrap();
        assert!(b.join("filament/Inland PLA @BBL A1.json").is_file());
        assert!(!b.join("filament/user_info.json").exists());
        write_cast(&plan).unwrap();
        let back = read_user_preset(c, "1234567890", "filament", &plan.file).unwrap();
        assert_eq!(back.name, "Inland PLA · SpoolBook");
        assert_eq!(back.inherits.as_deref(), Some("Generic PLA @BBL A1"));
        assert_eq!(back.hash, plan.hash());
        assert!(diff(&values, &back.values).is_empty());
        // Backups beyond `keep` are pruned.
        for t in 1..4 {
            backup(c, "1234567890", "filament", &backups, 1780000000 + t, 2).unwrap();
        }
        assert_eq!(std::fs::read_dir(&backups).unwrap().count(), 2);
    }

    #[test]
    fn refuses_bad_targets() {
        let d = bambu();
        let c = d.path();
        let v = Map::new();
        assert!(plan_cast(c, None, "nobody", "filament", "X", None, &v, 0).is_err());
        assert!(plan_cast(c, None, "../x", "filament", "X", None, &v, 0).is_err());
        assert!(plan_cast(c, None, "default", "gcode", "X", None, &v, 0).is_err());
        assert!(plan_cast(c, None, "default", "filament", "my login token", None, &v, 0).is_err());
        assert_eq!(file_name_for("PLA / fast: v2"), "PLA - fast- v2.json");
    }

    #[test]
    fn lists_and_pairs_standards() {
        let d = tempfile::tempdir().unwrap();
        let c = d.path();
        put(&c.join("system/BBL/process/fdm_process_common.json"), r#"{"name":"fdm_process_common","instantiation":"false","layer_height":"0.2"}"#);
        put(&c.join("system/BBL/process/0.20mm Standard @BBL A1.json"), r#"{"name":"0.20mm Standard @BBL A1","inherits":"fdm_process_common","compatible_printers":["Bambu Lab A1 0.4 nozzle"]}"#);
        put(&c.join("system/BBL/process/0.12mm Fine @BBL A1.json"), r#"{"name":"0.12mm Fine @BBL A1","inherits":"fdm_process_common","layer_height":"0.12","compatible_printers":["Bambu Lab A1 0.4 nozzle"]}"#);
        put(&c.join("system/BBL/filament/Generic PETG @BBL A1.json"), r#"{"name":"Generic PETG @BBL A1","filament_type":["PETG"],"filament_vendor":["Generic"],"compatible_printers":["Bambu Lab A1 0.4 nozzle"]}"#);
        let bundle = d.path().join("app/profiles");
        put(&bundle.join("Anycubic/process/0.20mm Standard @Anycubic Kobra S1 Max.json"), r#"{"name":"0.20mm Standard @Anycubic Kobra S1 Max","layer_height":"0.2","compatible_printers":["Anycubic Kobra S1 Max 0.4 nozzle"]}"#);
        put(&bundle.join("Anycubic/process/0.20mm Draft @Anycubic Kobra S1 Max.json"), r#"{"name":"0.20mm Draft @Anycubic Kobra S1 Max","layer_height":"0.2","compatible_printers":["Anycubic Kobra S1 Max 0.4 nozzle"]}"#);
        put(&bundle.join("Anycubic/process/0.20mm Standard @Anycubic Kobra 3.json"), r#"{"name":"0.20mm Standard @Anycubic Kobra 3","layer_height":"0.2","compatible_printers":["Anycubic Kobra 3 0.4 nozzle"]}"#);
        put(&bundle.join("Anycubic/filament/Anycubic PETG @Anycubic Kobra S1 Max.json"), r#"{"name":"Anycubic PETG @Anycubic Kobra S1 Max","filament_type":["PETG"],"filament_vendor":["Anycubic"],"compatible_printers":["Anycubic Kobra S1 Max 0.4 nozzle"]}"#);
        put(&bundle.join("Anycubic/filament/Generic PETG @Anycubic Kobra S1 Max.json"), r#"{"name":"Generic PETG @Anycubic Kobra S1 Max","filament_type":["PETG"],"filament_vendor":["Generic"],"compatible_printers":["Anycubic Kobra S1 Max 0.4 nozzle"]}"#);
        put(&bundle.join("Anycubic/AnycubicSlicerNext.conf"), "{}");
        let a1 = Index::build(c, None);
        let procs = a1.standards("process");
        assert_eq!(procs.iter().map(|s| s.name.as_str()).collect::<Vec<_>>(), ["0.12mm Fine @BBL A1", "0.20mm Standard @BBL A1"]);
        let std20 = a1.standard("process", "0.20mm Standard @BBL A1").unwrap();
        assert_eq!(std20.layer_height, Some(0.2));
        assert_eq!(std20.quality.as_deref(), Some("standard"));
        assert_eq!(std20.vendor, "BBL");
        let s1 = Index::build_with(&c.join("other"), None, Some(&bundle));
        assert_eq!(s1.pair(&std20, "Anycubic Kobra S1 Max 0.4 nozzle").as_deref(), Some("0.20mm Standard @Anycubic Kobra S1 Max"));
        let fine = a1.standard("process", "0.12mm Fine @BBL A1").unwrap();
        assert_eq!(s1.pair(&fine, "Anycubic Kobra S1 Max 0.4 nozzle"), None);
        // A recipe's base by layer height: everyday quality first, nothing when that height isn't there.
        assert_eq!(s1.process_at_layer("Anycubic Kobra S1 Max 0.4 nozzle", 0.2).as_deref(), Some("0.20mm Standard @Anycubic Kobra S1 Max"));
        assert_eq!(s1.process_at_layer("Anycubic Kobra S1 Max 0.4 nozzle", 0.12), None);
        assert_eq!(a1.process_at_layer("Bambu Lab A1 0.4 nozzle", 0.12).as_deref(), Some("0.12mm Fine @BBL A1"));
        let petg = a1.standard("filament", "Generic PETG @BBL A1").unwrap();
        assert_eq!(s1.pair(&petg, "Anycubic Kobra S1 Max 0.4 nozzle").as_deref(), Some("Generic PETG @Anycubic Kobra S1 Max"));
        assert!(!may_read_bundled(&bundle, &bundle.join("Anycubic/AnycubicSlicerNext.conf")));
        assert_eq!(s1.match_filament("Anycubic", "Anycubic PETG", "PETG", "Anycubic Kobra S1 Max 0.4 nozzle"), Some(("Anycubic PETG @Anycubic Kobra S1 Max".into(), "brand")));
        assert_eq!(s1.match_filament("SUNLU", "SUNLU PETG", "PETG", "Anycubic Kobra S1 Max 0.4 nozzle"), Some(("Generic PETG @Anycubic Kobra S1 Max".into(), "generic")));
        // No TPU or ASA preset for this printer: a close material, else any, never nothing.
        assert_eq!(s1.match_filament("SUNLU", "SUNLU TPU", "TPU", "Anycubic Kobra S1 Max 0.4 nozzle"), Some(("Generic PETG @Anycubic Kobra S1 Max".into(), "material")));
        assert_eq!(s1.match_filament("JAYO", "JAYO ASA", "ASA", "Anycubic Kobra S1 Max 0.4 nozzle"), Some(("Generic PETG @Anycubic Kobra S1 Max".into(), "related")));
        assert_eq!(s1.match_filament("SUNLU", "SUNLU TPU", "TPU", ""), None);
        let tpu = material_defaults("TPU 95A");
        assert_eq!(tpu["nozzle_temperature"], json!(["225"]));
        assert_eq!(tpu["filament_max_volumetric_speed"], json!(["3.6"]));
        assert!(material_defaults("Wood?").is_empty());
        assert_eq!(a1.brand_preset("Anycubic", "Anycubic PETG", "PETG"), None);
        assert_eq!(s1.brand_preset("Anycubic", "Anycubic PETG", "PETG").as_deref(), Some("Anycubic PETG @Anycubic Kobra S1 Max"));
        let lent = s1.filament_settings("Anycubic PETG @Anycubic Kobra S1 Max");
        assert!(lent.is_empty() || lent.keys().all(|k| FILAMENT_KEYS.contains(&k.as_str())));
        assert_eq!(s1.match_filament("SUNLU", "SUNLU PETG HF", "PETG-HF", "Anycubic Kobra S1 Max 0.4 nozzle").map(|x| x.1), Some("type"));
    }

    #[test]
    fn applies_tuning_styles() {
        let cur: Map<String, Value> = serde_json::from_value(json!({
            "nozzle_temperature": ["250"],
            "nozzle_temperature_range_low": ["230"],
            "nozzle_temperature_range_high": ["255"],
            "filament_max_volumetric_speed": ["12"],
            "fan_max_speed": ["90"],
            "fan_min_speed": ["30"],
            "textured_plate_temp": ["70"],
            "filament_shrink": ["100%"]
        }))
        .unwrap();
        assert!(style_values("balanced", &cur, "PETG").is_empty());
        let fast = style_values("fast", &cur, "PETG");
        assert_eq!(fast["nozzle_temperature"], json!(["255"]), "held to the filament's range");
        assert_eq!(fast["filament_max_volumetric_speed"], json!(["15.6"]));
        assert!(!fast.contains_key("fan_max_speed"), "PETG keeps its own cooling");
        let q = style_values("quality", &cur, "PETG");
        assert_eq!(q["nozzle_temperature"], json!(["245"]));
        assert_eq!(q["filament_max_volumetric_speed"], json!(["8.4"]));
        let big = style_values("large", &cur, "ABS");
        assert_eq!(big["filament_shrink"], json!(["99.3%"]));
        assert_eq!(big["fan_max_speed"], json!(["20"]));
        assert_eq!(big["textured_plate_temp"], json!(["75"]));
        assert_eq!(big["textured_plate_temp_initial_layer"], json!(["75"]));
        assert_eq!(big["chamber_temperature"], json!(["45"]));
        assert!(!style_values("large", &cur, "PLA").contains_key("chamber_temperature"));
        assert_eq!(family_of("PETG-CF"), "petg");
        assert_eq!(family_of("PA6-CF"), "pa");
        assert_eq!(family_of("TPU 95A"), "flex");
    }

    #[test]
    fn builds_filament_values() {
        let f = FilamentFacts {
            brand: "SUNLU".into(),
            name: "PETG".into(),
            material: "PETG".into(),
            nozzle: Some(245.0),
            nozzle_min: Some(230.0),
            nozzle_max: Some(260.0),
            bed: Some(75.0),
            max_volumetric_speed: Some(12.5),
            density: Some(1.27),
            cost_per_kg: Some(18.0),
            color: Some("#aabbcc".into()),
            ..Default::default()
        };
        let v = filament_values(&f, "Bambu Lab A1 0.4 nozzle");
        assert_eq!(v["nozzle_temperature"], json!(["245"]));
        assert_eq!(v["nozzle_temperature_initial_layer"], json!(["245"]));
        assert_eq!(v["textured_plate_temp"], json!(["75"]));
        assert_eq!(v["hot_plate_temp_initial_layer"], json!(["75"]));
        assert!(!v.contains_key("cool_plate_temp"));
        assert_eq!(v["filament_max_volumetric_speed"], json!(["12.5"]));
        assert_eq!(v["default_filament_colour"], json!(["#AABBCC"]));
        assert_eq!(v["compatible_printers"], json!(["Bambu Lab A1 0.4 nozzle"]));
        assert_eq!(filament_preset_name(&f, "", "Bambu Lab A1 0.4 nozzle"), "SB · SUNLU PETG @Bambu Lab A1 0.4 nozzle");
        assert_eq!(filament_preset_name(&f, "Fast", "Bambu Lab A1 0.4 nozzle"), "SB · SUNLU PETG · Fast @Bambu Lab A1 0.4 nozzle");
        let g = FilamentFacts { brand: "SUNLU".into(), name: "SUNLU PLA+".into(), ..Default::default() };
        assert_eq!(filament_preset_name(&g, "", ""), "SB · SUNLU PLA+");
    }

    #[test]
    fn finds_newest_creality_version_folder() {
        let d = tempfile::tempdir().unwrap();
        for v in ["6.0", "7.3", "7.10"] {
            std::fs::create_dir_all(d.path().join(v).join("user/default")).unwrap();
        }
        std::fs::create_dir_all(d.path().join("8.0")).unwrap();
        assert!(config_root(d.path()).unwrap().ends_with("7.10"));
    }

    #[test]
    fn calibrated_values() {
        let m = attuned_values(&Attuned { flow_ratio: Some(0.965), pressure_advance: Some(0.042), max_volumetric_speed: Some(14.0), ..Default::default() });
        assert_eq!(m["filament_flow_ratio"], json!(["0.965"]));
        assert_eq!(m["enable_pressure_advance"], json!(["1"]));
        assert_eq!(m["pressure_advance"], json!(["0.042"]));
        assert_eq!(m["filament_max_volumetric_speed"], json!(["14"]));
        assert!(!m.contains_key("nozzle_temperature"));
    }

    #[test]
    fn diffs_settings() {
        let a = json!({"name":"A","x":["1"],"y":["2"]});
        let b = json!({"name":"B","x":["1"],"y":["3"],"z":["4"]});
        let d = diff(a.as_object().unwrap(), b.as_object().unwrap());
        assert_eq!(
            d.iter().map(|c| c.key.as_str()).collect::<Vec<_>>(),
            ["y", "z"]
        );
    }

    #[test]
    fn casts_starter_bed_adhesion_and_new_enchantments_across_orca_and_bambu() {
        let orca_dir = tempfile::tempdir().unwrap();
        let oc = orca_dir.path();
        std::fs::create_dir_all(oc.join("user/default/process")).unwrap();
        put(
            &oc.join("system/Anycubic/process/fdm_process_common.json"),
            r#"{
                "name": "fdm_process_common",
                "instantiation": "false",
                "version": "2.3.0.0",
                "layer_height": "0.2",
                "initial_layer_speed": "50",
                "brim_type": "auto_brim",
                "brim_width": "5",
                "brim_ears_max_angle": "125",
                "brim_ears_detection_length": "1",
                "skirt_loops": "0",
                "raft_layers": "0",
                "raft_contact_distance": "0.1",
                "fuzzy_skin": "none",
                "fuzzy_skin_thickness": "0.3",
                "fuzzy_skin_point_distance": "0.8",
                "sparse_infill_density": "15%",
                "sparse_infill_pattern": "crosshatch",
                "wall_loops": "2",
                "draft_shield": "disabled",
                "print_sequence": "by layer"
            }"#,
        );
        put(
            &oc.join("system/Anycubic/process/0.20mm Standard @Anycubic Kobra S1 0.4 nozzle.json"),
            r#"{
                "name": "0.20mm Standard @Anycubic Kobra S1 0.4 nozzle",
                "inherits": "fdm_process_common",
                "compatible_printers": ["Anycubic Kobra S1 0.4 nozzle"]
            }"#,
        );

        let bambu_dir = tempfile::tempdir().unwrap();
        let bc = bambu_dir.path();
        std::fs::create_dir_all(bc.join("user/default/process")).unwrap();
        put(
            &bc.join("system/BBL/process/fdm_process_common.json"),
            r#"{
                "name": "fdm_process_common",
                "instantiation": "false",
                "version": "02.00.00.54",
                "layer_height": "0.2",
                "initial_layer_speed": "50",
                "brim_type": "auto_brim",
                "brim_width": "5",
                "skirt_loops": "0",
                "raft_layers": "0",
                "raft_contact_distance": "0.1",
                "fuzzy_skin": "none",
                "fuzzy_skin_thickness": "0.3",
                "fuzzy_skin_point_distance": "0.8",
                "sparse_infill_density": "15%",
                "sparse_infill_pattern": "grid",
                "wall_loops": "2",
                "draft_shield": "disabled",
                "print_sequence": "by layer"
            }"#,
        );
        put(
            &bc.join("system/BBL/process/0.20mm Standard @BBL A1.json"),
            r#"{
                "name": "0.20mm Standard @BBL A1",
                "inherits": "fdm_process_common",
                "setting_id": "GP004",
                "compatible_printers": ["Bambu Lab A1 0.4 nozzle"]
            }"#,
        );

        let recipes: Vec<(&str, &str, Vec<(&str, &str)>)> = vec![
            ("adhesion", "First-layer adhesion", vec![("initial_layer_speed", "*0.7")]),
            ("brim", "Brim", vec![("brim_type", "outer_only"), ("brim_width", "5")]),
            (
                "mouse-ears",
                "Mouse ears",
                vec![
                    ("brim_type", "brim_ears"),
                    ("brim_width", "5"),
                    ("brim_ears_max_angle", "125"),
                    ("brim_ears_detection_length", "1"),
                ],
            ),
            ("wide-brim", "Wide brim", vec![("brim_type", "outer_only"), ("brim_width", "8")]),
            ("wide-brim-abs", "Wide brim (ABS/ASA)", vec![("brim_type", "outer_only"), ("brim_width", "10")]),
            ("skirt-only", "Skirt only", vec![("brim_type", "no_brim"), ("skirt_loops", "2")]),
            ("raft", "Raft", vec![("raft_layers", "2"), ("raft_contact_distance", "0.15")]),
            (
                "fuzzy-skin",
                "Fuzzy skin",
                vec![
                    ("fuzzy_skin", "external"),
                    ("fuzzy_skin_thickness", "0.2"),
                    ("fuzzy_skin_point_distance", "0.6"),
                ],
            ),
            (
                "lightweight-infill",
                "Lightweight infill",
                vec![
                    ("sparse_infill_density", "8%"),
                    ("sparse_infill_pattern", "gyroid"),
                    ("wall_loops", "2"),
                ],
            ),
            ("draft-shield", "Draft shield", vec![("draft_shield", "enabled")]),
            ("by-object", "One object at a time", vec![("print_sequence", "by object")]),
        ];

        for (slicer, cfg, base, printer) in [
            (
                "OrcaSlicer",
                oc,
                "0.20mm Standard @Anycubic Kobra S1 0.4 nozzle",
                "Anycubic Kobra S1 0.4 nozzle",
            ),
            (
                "Bambu Studio",
                bc,
                "0.20mm Standard @BBL A1",
                "Bambu Lab A1 0.4 nozzle",
            ),
        ] {
            let ix = Index::build(cfg, Some("default"));
            let flat = ix.resolve("process", base).unwrap();
            println!("\n=== {slicer} ({base}) ===");
            for (id, label, kvs) in &recipes {
                // Mirror `enchantValues` per-slicer override for Bambu Studio mouse-ears.
                let resolved: Vec<(&str, &str)> = if slicer == "Bambu Studio" && *id == "mouse-ears" {
                    vec![("brim_type", "brim_ears"), ("brim_width", "5")]
                } else {
                    kvs.clone()
                };
                let mut vals = Map::new();
                for (k, v) in &resolved {
                    if let Some(rv) = recipe_value(&Value::String((*v).into()), flat.get(*k)) {
                        vals.insert((*k).into(), rv);
                    }
                }
                let preset_name = format!("SB · {label} @{printer}");
                let plan = plan_cast_with(
                    &ix,
                    cfg,
                    "default",
                    "process",
                    &preset_name,
                    Some(base),
                    &vals,
                    1780000000,
                )
                .unwrap();
                assert!(plan.base_found, "{slicer}/{id} base not found");
                let mut expected_base = flat.clone();
                let mut merged = flat.clone();
                for (k, v) in &vals {
                    merged.insert(k.clone(), v.clone());
                }
                expected_base.retain(|k, _| vals.contains_key(k));
                merged.retain(|k, _| vals.contains_key(k));
                let changes = diff(&expected_base, &merged);
                assert!(
                    plan.unknown_keys.is_empty(),
                    "{slicer}/{id} unexpected unknown_keys: {:?}",
                    plan.unknown_keys
                );
                if slicer == "Bambu Studio" && *id == "mouse-ears" {
                    assert!(
                        changes
                            .iter()
                            .any(|c| c.key == "brim_type" && c.after == Some(json!("brim_ears"))),
                        "expected Bambu Studio mouse-ears to set brim_type=brim_ears, got {changes:?}"
                    );
                }
                let summary: Vec<String> = changes
                    .iter()
                    .map(|c| format!("{}: {:?} -> {:?}", c.key, c.before, c.after))
                    .collect();
                println!(
                    "- {id} ({preset_name}): diff=[{}], unknown_keys={:?}",
                    summary.join(", "),
                    plan.unknown_keys
                );
            }
        }
    }
}
