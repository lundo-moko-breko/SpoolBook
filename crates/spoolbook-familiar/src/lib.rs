//! SpoolBook Familiar (spec, "Familiars: helpers near the printers").
//!
//! A small background helper on any computer near the printers. It pairs
//! with the Hub using the same one-time link a phone scans, then reports what
//! it hears every few minutes: on a Mac, temperature and humidity from Apple
//! Home (through the SpoolBook Home reader). Later: Bluetooth hygrometers, a
//! USB scale, an NFC reader (read only), slicer hand-off folders.
//!
//! It can only report: the Hub refuses every other command from a Familiar.
//! Its token lives in this computer's keychain; the Hub's certificate is
//! pinned at pairing, checked against the fingerprint in the pairing link.

pub mod apple_home;
pub mod login_item;

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
pub use spoolbook_sensors::Sensor;

pub const KEYCHAIN_SERVICE: &str = "SpoolBook Familiar";
pub const VERSION: &str = env!("CARGO_PKG_VERSION");

/// This computer's kind of system, as the Hub shows it.
pub fn os() -> &'static str {
    if cfg!(target_os = "macos") {
        "macos"
    } else if cfg!(windows) {
        "windows"
    } else {
        "linux"
    }
}

/// Where the Familiar keeps its settings (never the token).
pub fn default_dir() -> PathBuf {
    let home = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")).map(PathBuf::from).unwrap_or_else(|| ".".into());
    if cfg!(target_os = "macos") {
        home.join("Library/Application Support/SpoolBook Familiar")
    } else if cfg!(windows) {
        std::env::var_os("APPDATA").map(PathBuf::from).unwrap_or(home).join("SpoolBook Familiar")
    } else {
        std::env::var_os("XDG_CONFIG_HOME").map(PathBuf::from).unwrap_or_else(|| home.join(".config")).join("spoolbook-familiar")
    }
}

// ---- the Hub ----

pub use spoolbook_link::{agent, fingerprint, parse_link, PairLink};
use spoolbook_link::reach;
// ---- settings ----

/// The Familiar's settings, kept in `familiar.json` in its folder.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Config {
    /// What the Hub calls this Familiar.
    pub name: String,
    pub device_id: String,
    pub library_name: String,
    pub library_id: String,
    /// The Hub's addresses, the one that worked last first.
    pub urls: Vec<String>,
    /// The Hub's certificate authority, pinned at pairing.
    pub ca_pem: String,
    #[serde(default)]
    pub modules: Modules,
    /// Minutes between reports; the Hub sets it.
    #[serde(default = "five")]
    pub every_min: u64,
}
fn five() -> u64 {
    5
}

/// Abilities, each switched on separately.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Modules {
    /// Temperature and humidity from Apple Home (Mac, through the Home reader).
    #[serde(default = "on_mac")]
    pub apple_home: bool,
    /// Look for printers on the local network (off unless turned on).
    #[serde(default)]
    pub network: bool,
    /// When looking, also check every address on the local network for
    /// printer ports, not only the neighbours this computer knows. Slower.
    #[serde(default)]
    pub network_sweep: bool,
}
fn on_mac() -> bool {
    cfg!(target_os = "macos")
}
impl Default for Modules {
    fn default() -> Self {
        Modules { apple_home: on_mac(), network: false, network_sweep: false }
    }
}
impl Modules {
    pub fn names(&self) -> Vec<String> {
        let mut v = Vec::new();
        if self.apple_home {
            v.push("apple-home".to_string());
        }
        if self.network {
            v.push("network".to_string());
        }
        if self.network_sweep {
            v.push("network-sweep".to_string());
        }
        v
    }
}

impl Config {
    pub fn load(dir: &Path) -> Option<Config> {
        serde_json::from_slice(&std::fs::read(dir.join("familiar.json")).ok()?).ok()
    }
    pub fn save(&self, dir: &Path) -> Result<(), String> {
        std::fs::create_dir_all(dir).map_err(|e| format!("Couldn't make {}: {e}", dir.display()))?;
        let json = serde_json::to_vec_pretty(self).map_err(|e| e.to_string())?;
        std::fs::write(dir.join("familiar.json"), json).map_err(|e| format!("Couldn't save the settings: {e}"))
    }
}

// ---- the token: in the keychain ----

/// Where the token lives. The OS keychain, except where there is none (a
/// Raspberry Pi with no desktop): then a file only this user can read.
pub enum Tokens {
    Keychain,
    File(PathBuf),
}

impl Tokens {
    pub fn for_dir(dir: &Path) -> Tokens {
        if std::env::var_os("SPOOLBOOK_FAMILIAR_TOKEN_FILE").is_some() {
            return Tokens::File(dir.join("token"));
        }
        Tokens::Keychain
    }
    fn entry(library_id: &str) -> Result<keyring::Entry, String> {
        keyring::Entry::new(KEYCHAIN_SERVICE, &format!("hub-{library_id}")).map_err(|e| format!("Keychain: {e}"))
    }
    pub fn set(&self, library_id: &str, token: &str) -> Result<(), String> {
        match self {
            Tokens::Keychain => match Self::entry(library_id)?.set_password(token) {
                Ok(()) => Ok(()),
                Err(e) if cfg!(target_os = "linux") => {
                    eprintln!("No keychain here ({e}); keeping the token in a private file.");
                    write_private(&default_dir().join("token"), token)
                }
                Err(e) => Err(format!("Keychain: {e}")),
            },
            Tokens::File(p) => write_private(p, token),
        }
    }
    pub fn get(&self, library_id: &str) -> Option<String> {
        match self {
            Tokens::Keychain => Self::entry(library_id).ok()?.get_password().ok().or_else(|| {
                if cfg!(target_os = "linux") {
                    std::fs::read_to_string(default_dir().join("token")).ok()
                } else {
                    None
                }
            }),
            Tokens::File(p) => std::fs::read_to_string(p).ok(),
        }
        .map(|t| t.trim().to_string())
        .filter(|t| !t.is_empty())
    }
    pub fn forget(&self, library_id: &str) {
        match self {
            Tokens::Keychain => {
                if let Ok(e) = Self::entry(library_id) {
                    let _ = e.delete_credential();
                }
                let _ = std::fs::remove_file(default_dir().join("token"));
            }
            Tokens::File(p) => {
                let _ = std::fs::remove_file(p);
            }
        }
    }
}

fn write_private(path: &Path, token: &str) -> Result<(), String> {
    if let Some(d) = path.parent() {
        std::fs::create_dir_all(d).map_err(|e| e.to_string())?;
    }
    std::fs::write(path, token).map_err(|e| format!("Couldn't save the token: {e}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600)).map_err(|e| e.to_string())?;
    }
    Ok(())
}

// ---- pairing and reporting ----

/// This computer's name, for the Hub's device list.
pub fn computer_name() -> String {
    let n = gethostname::gethostname().to_string_lossy().to_string();
    let n = n.trim_end_matches(".local").trim_end_matches(".lan");
    if n.is_empty() { "Familiar".into() } else { n.to_string() }
}

/// Pairs with the Hub from a pairing link, and saves the settings and token.
pub fn pair(link: &str, name: Option<&str>, dir: &Path, tokens: &Tokens) -> Result<Config, String> {
    let mut l = parse_link(link)?;
    if l.ca.is_none() {
        // An older Hub without a fingerprint in its links: trust on first use.
        l.ca = Some(fingerprint(&spoolbook_link::fetch_ca(&l.origin, None)?)?);
    }
    let name = name.map(str::to_string).unwrap_or_else(computer_name);
    let j = spoolbook_link::join(&l, spoolbook_link::check(&l)?, &name, "familiar")?;
    let old = Config::load(dir);
    let cfg = Config {
        name,
        device_id: j.device_id,
        library_name: j.library_name,
        library_id: j.library_id,
        urls: j.urls,
        ca_pem: j.ca_pem,
        modules: old.map(|o| o.modules).unwrap_or_default(),
        every_min: 5,
    };
    tokens.set(&cfg.library_id, &j.token)?;
    cfg.save(dir)?;
    Ok(cfg)
}

/// What one report carries.
#[derive(Debug, Default, Serialize)]
pub struct Report {
    pub sensors: Vec<Sensor>,
    /// Printers seen on the network (with the "network" ability on).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub printers: Option<Vec<spoolbook_discovery::Find>>,
    pub notes: Vec<String>,
}

/// Gathers readings from every ability that is on.
pub fn gather(cfg: &Config, dir: &Path) -> Report {
    let mut r = Report::default();
    if cfg.modules.apple_home {
        match apple_home::read(dir) {
            Ok(s) => r.sensors.extend(s),
            Err(note) => r.notes.push(note),
        }
    }
    if cfg.modules.network {
        let scan = network_scan(dir, cfg.modules.network_sweep, false);
        r.notes.extend(scan.notes.iter().take(3).cloned());
        r.printers = Some(scan.finds);
    }
    r
}

/// Bumped when the scanner's results change, so a kept look is redone.
const VERSION_LOOK: &str = "2";

/// Minutes between network looks; reports in between reuse the last one.
pub const NETWORK_EVERY_MIN: u64 = 15;

/// Looks for printers, at most every 15 minutes unless `now` is set. The
/// last look is kept in `network.json` in the Familiar's folder.
pub fn network_scan(dir: &Path, sweep: bool, now: bool) -> spoolbook_discovery::Scan {
    #[derive(Serialize, Deserialize)]
    struct Kept {
        at: u64,
        sweep: bool,
        /// A look kept by an older Familiar is looked at again.
        #[serde(default)]
        version: String,
        scan: spoolbook_discovery::Scan,
    }
    let secs = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    let path = dir.join("network.json");
    if !now {
        if let Some(k) = std::fs::read(&path).ok().and_then(|b| serde_json::from_slice::<Kept>(&b).ok()) {
            if k.sweep == sweep && k.version == VERSION_LOOK && secs.saturating_sub(k.at) < NETWORK_EVERY_MIN * 60 {
                return k.scan;
            }
        }
    }
    let scan = spoolbook_discovery::scan(&spoolbook_discovery::Options { sweep, ..Default::default() });
    let _ = std::fs::create_dir_all(dir);
    let _ = std::fs::write(&path, serde_json::to_vec_pretty(&Kept { at: secs, sweep, version: VERSION_LOOK.into(), scan: scan.clone() }).unwrap_or_default());
    scan
}

/// Sends a report to the Hub, trying each of its addresses. Returns the
/// minutes until the next one. Moves the address that worked to the front.
pub fn send(cfg: &mut Config, token: &str, report: &Report) -> Result<u64, String> {
    let a = agent(&cfg.ca_pem)?;
    let mut body = json!({ "version": VERSION, "os": os(), "modules": cfg.modules.names(), "sensors": report.sensors, "notes": report.notes });
    if let Some(p) = &report.printers {
        body["printers"] = json!(p);
    }
    let mut last = String::from("The Hub has no addresses.");
    for (i, url) in cfg.urls.clone().iter().enumerate() {
        match a.post(&format!("{url}/api/call/familiar_report")).set("Authorization", &format!("Bearer {token}")).send_json(body.clone()) {
            Ok(r) => {
                let v: Value = r.into_json().unwrap_or(Value::Null);
                if i > 0 {
                    let u = cfg.urls.remove(i);
                    cfg.urls.insert(0, u);
                }
                cfg.every_min = v["every_min"].as_u64().unwrap_or(5).clamp(1, 240);
                return Ok(cfg.every_min);
            }
            // The Hub answered and said no: other addresses will say the same.
            Err(e @ ureq::Error::Status(..)) => return Err(reach(url, e).message),
            Err(e) => last = reach(url, e).message,
        }
    }
    Err(last)
}

/// Now, in UTC, for logs.
pub fn now() -> String {
    time::OffsetDateTime::now_utc().format(&time::format_description::well_known::Rfc3339).unwrap_or_default()
}
