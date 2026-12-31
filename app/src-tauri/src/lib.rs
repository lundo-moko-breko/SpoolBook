//! Tauri shell: thin commands over `spoolbook-core`. All real logic lives in
//! the core crate so it stays testable without a window.

mod finished;
mod forward;
mod ble;
mod media;
mod notices;
mod notifications;
mod sensors;
mod network;
mod runs;
mod scrying;
mod tester;
mod lanes;
mod handoff;
mod presets;
mod slicers;
mod slicing;
mod timelapse;
mod timelapse_export;
mod trash;
mod vault;
mod watchers;
mod watching;
mod portals;
#[cfg(desktop)]
mod window_state;
#[cfg(desktop)]
mod os_permissions;
#[cfg(not(desktop))]
mod os_permissions {
    #[tauri::command]
    pub fn os_permissions() -> Vec<()> {
        Vec::new()
    }
    #[tauri::command]
    pub fn os_open_settings(_id: String) -> Result<(), String> {
        Err("System permissions are only available on desktop.".into())
    }
}
#[cfg(desktop)]
mod keep_awake;
#[cfg(desktop)]
mod links;
#[cfg(not(desktop))]
mod keep_awake {
    #[derive(serde::Serialize)]
    pub struct KeepAwake {
        pub enabled: bool,
        pub active: bool,
        pub note: Option<String>,
    }
    #[tauri::command]
    pub fn keep_awake_get() -> KeepAwake {
        KeepAwake { enabled: false, active: false, note: None }
    }
    #[tauri::command]
    pub fn keep_awake_set(_enabled: bool) -> Result<KeepAwake, String> {
        Err("Keep awake is only available on desktop.".into())
    }
}
mod host;
mod hub_cert;
mod hub_link;
mod hub_ports;
mod library_move;
#[cfg(desktop)]
mod background;
#[cfg(desktop)]
mod service;
#[cfg(desktop)]
mod donate;
#[cfg(not(desktop))]
mod donate {
    #[derive(Debug, Default, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
    pub(crate) struct DonateSettings {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        pub(crate) last_prompt_version: Option<String>,
        #[serde(default)]
        pub(crate) donated: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        pub(crate) donated_at: Option<String>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        pub(crate) use_days: Vec<String>,
    }
    #[derive(serde::Serialize)]
    pub struct DonateStatus {
        pub desktop: bool,
        pub app_version: String,
        pub last_prompt_version: Option<String>,
        pub donated: bool,
        pub donated_at: Option<String>,
        pub use_days: Vec<String>,
    }
    #[tauri::command]
    pub fn donate_get() -> DonateStatus {
        DonateStatus {
            desktop: false,
            app_version: String::new(),
            last_prompt_version: None,
            donated: false,
            donated_at: None,
            use_days: Vec::new(),
        }
    }
    #[tauri::command]
    pub fn donate_set(_last_prompt_version: Option<String>, _donated: Option<bool>, _donated_at: Option<String>) -> Result<DonateStatus, String> {
        Err("Support SpoolBook is only available on desktop.".into())
    }
}

#[cfg(desktop)]
mod open_files;
#[cfg(desktop)]
mod plugins;
#[cfg(not(desktop))]
mod plugins {
    //! Plug-ins run on the Hub's computer, never on a phone.
    pub(crate) fn filament_folders() -> (Vec<std::path::PathBuf>, String) {
        Default::default()
    }
    pub(crate) fn on_record_saved(_: spoolbook_core::library::RecordKind, _: &serde_json::Value) {}
    pub(crate) fn settle(_: &crate::AppState) {}
    #[tauri::command]
    pub(crate) fn plugins() -> Result<(), String> {
        Err("Plug-ins are managed on the Hub's computer.".into())
    }
}

#[cfg(desktop)]
mod updates;
#[cfg(not(desktop))]
mod updates {
    //! Phones get new versions from their app store.
    #[derive(Debug, Default, Clone, serde::Serialize, serde::Deserialize)]
    pub(crate) struct UpdateSettings {}
    const NO: &str = "SpoolBook updates itself only on a computer.";
    #[tauri::command]
    pub fn update_status() -> Result<(), String> {
        Err(NO.into())
    }
    #[tauri::command]
    pub fn update_check() -> Result<(), String> {
        Err(NO.into())
    }
    #[tauri::command]
    pub fn update_set() -> Result<(), String> {
        Err(NO.into())
    }
    #[tauri::command]
    pub fn update_install() -> Result<(), String> {
        Err(NO.into())
    }
}

use spoolbook_secrets::{Error as SecretError, Secret};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, RwLock};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use spoolbook_core::index::{Index, ReconcileStats};
use spoolbook_core::library::{now_rfc3339, to_pretty, Library, RecordKind, StoredRecord};
use spoolbook_core::lore::{load_with_packs, over_pack, Layer, Loaded, Source};
use spoolbook_core::store::{version_of, FolderStore};
use host::Host;
use tauri::{Manager, State};

/// This computer's settings. Lives in the OS app-config folder, never in the
/// synced library.
#[derive(Debug, Default, Clone, Serialize, Deserialize)]
pub(crate) struct Settings {
    pub(crate) library_path: Option<String>,
    pub(crate) device_id: String,
    /// Hub mode: serve this library to phones and tablets on the network.
    #[serde(default)]
    hub_enabled: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    hub_port: Option<u16>,
    /// Ports the Hub had before, which paired devices may still use.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    hub_old_ports: Vec<u16>,
    /// Extra host names or IP addresses the Hub also answers on (this computer only, never synced).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    hub_other_addresses: Vec<String>,
    /// The slicer bridge's port (plain HTTP); 0 turns it off. Default 7130.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    bridge_port: Option<u16>,
    /// Watch folders on this computer, by printer id: a sliced file dropped in joins that printer's queue.
    #[serde(default, skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    pub(crate) watch_folders: std::collections::BTreeMap<String, String>,
    /// Slicer locations set by hand on this computer, by slicer id.
    #[serde(default, skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    pub(crate) slicer_paths: std::collections::BTreeMap<String, String>,
    /// Per slicer: watch its presets, cast into it. Off unless turned on.
    #[serde(default, skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    pub(crate) slicer_presets: std::collections::BTreeMap<String, PresetSwitches>,
    /// Where each model store is on this computer, by store id (spec §6f).
    #[serde(default, skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    pub(crate) model_stores: std::collections::BTreeMap<String, String>,
    /// Syslog / SIEM log forwarding destinations on this computer (never synced).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub(crate) forward_destinations: Vec<spoolbook_forward::Destination>,
    /// Keep this computer awake while it is acting as the Hub (default off).
    #[serde(default)]
    pub(crate) keep_awake: bool,
    /// Listen for passive BLE hygrometers on this computer (default off, never synced).
    #[serde(default)]
    pub(crate) ble_listening: bool,
    /// Local-only donation prompt and "I've donated" settings (never synced).
    #[serde(default)]
    pub(crate) donate: donate::DonateSettings,
    /// Checking for new versions of SpoolBook (this computer only, never synced).
    #[serde(default)]
    pub(crate) updates: updates::UpdateSettings,
    /// The Hub this computer joined, when its library comes from one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) joined_hub: Option<hub_link::Saved>,
    /// The person's own certificate for the Hub.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) hub_cert: Option<hub_cert::Saved>,
}

#[derive(Debug, Default, Clone, Copy, Serialize, Deserialize)]
pub(crate) struct PresetSwitches {
    #[serde(default)]
    pub(crate) watch: bool,
    #[serde(default)]
    pub(crate) cast: bool,
}

pub(crate) struct AppState {
    pub(crate) settings: Mutex<Settings>,
    pub(crate) library: RwLock<Option<Library>>,
    lore_dir: PathBuf,
    pub(crate) settings_path: PathBuf,
    pub(crate) index_dir: PathBuf,
    hub: Mutex<Option<spoolbook_hub::Hub>>,
    hub_error: Mutex<Option<String>>,
    /// What a starting Hub is waiting on, shown while it starts.
    hub_stage: Mutex<Option<String>>,
    /// Why the person's own certificate isn't used.
    hub_cert_error: Mutex<Option<String>>,
    /// Prints that ended, for the Finished rule.
    finished: Mutex<finished::Memory>,
    /// When sensors were last checked, and the last problem.
    sensor_poll: Mutex<Option<std::time::Instant>>,
    sensor_error: Mutex<Option<String>>,
    /// Latest Homebridge sensors fetched, for ambiguous ID re-link detection.
    pub(crate) last_homebridge_sensors: Mutex<Vec<spoolbook_sensors::Sensor>>,
    /// The filament catalog with your own filaments on top, and the stamp of
    /// your reagent files it was built from. Rebuilding it reads thousands of
    /// Lore files, so a reload only does that when your filaments changed.
    reagents_cache: Mutex<Option<(String, Arc<Loaded>)>>,
    /// Moving the library to another folder.
    pub(crate) library_move: library_move::Moving,
    /// Durable background syslog / SIEM log forwarder (desktop-only).
    pub(crate) forwarder: Arc<spoolbook_forward::Forwarder>,
    /// Keeps this computer awake while acting as the Hub (desktop-only).
    #[cfg(desktop)]
    pub(crate) keep_awake: Mutex<keep_awake::KeepAwakeController>,
    /// Passive BLE hygrometer listener state (local-only).
    pub(crate) ble: Arc<ble::BleManager>,
}

#[cfg(test)]
impl AppState {
    pub(crate) fn for_test(lib: Library, dir: PathBuf) -> Self {
        Self {
            settings: Mutex::new(Settings { device_id: "test-device".into(), ..Default::default() }),
            library: RwLock::new(Some(lib)),
            lore_dir: dir.join("lore"),
            settings_path: dir.join("settings.json"),
            index_dir: dir.join("index"),
            hub: Mutex::new(None),
            hub_error: Mutex::new(None),
            hub_stage: Mutex::new(None),
            hub_cert_error: Mutex::new(None),
            finished: Default::default(),
            sensor_poll: Mutex::new(None),
            sensor_error: Mutex::new(None),
            last_homebridge_sensors: Mutex::new(Vec::new()),
            library_move: Default::default(),
            reagents_cache: Mutex::new(None),
            forwarder: Arc::new(spoolbook_forward::Forwarder::open(&dir, Vec::new())),
            #[cfg(desktop)]
            keep_awake: Mutex::new(keep_awake::KeepAwakeController::new_platform(false)),
            ble: Arc::new(ble::BleManager::new()),
        }
    }
}

#[derive(Serialize)]
struct LibraryStatus {
    /// The cloud drive its folder is in, if any.
    #[serde(skip_serializing_if = "Option::is_none")]
    cloud: Option<&'static str>,
    path: String,
    name: String,
    id: String,
}

#[derive(Serialize)]
struct Status {
    library: Option<LibraryStatus>,
    library_error: Option<String>,
    lore_dir: String,
    device_id: String,
}

pub(crate) type CmdResult<T> = Result<T, String>;

pub(crate) fn err<E: std::fmt::Display>(e: E) -> String {
    e.to_string()
}

fn status_of(state: &AppState, library_error: Option<String>) -> Status {
    let lib = state.library.read().unwrap();
    let settings = state.settings.lock().unwrap();
    Status {
        library: lib.as_ref().map(|l| LibraryStatus {
            cloud: settings.library_path.as_deref().and_then(|p| spoolbook_core::cloud::cloud_drive(Path::new(p))),
            path: settings.library_path.clone().unwrap_or_default(),
            name: l.info.name.clone(),
            id: l.info.id.clone(),
        }),
        library_error,
        lore_dir: state.lore_dir.display().to_string(),
        device_id: settings.device_id.clone(),
    }
}

fn open_library(path: &str, index_dir: &Path) -> CmdResult<Library> {
    let p = Path::new(path);
    if !p.is_dir() {
        return Err(format!("Folder not found: {path}. If it is on a network or cloud drive, check that the drive is connected."));
    }
    let name = p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| "SpoolBook Library".into());
    let mut lib = Library::open_or_create(Box::new(FolderStore::new(p)), &name).map_err(err)?;
    let db_path = index_dir.join(format!("{}.sqlite", lib.info.id));
    match Index::open(&db_path, &lib.info.id).and_then(|idx| lib.attach_index(idx)) {
        Ok(_) => {}
        Err(e) => eprintln!("library index unavailable ({}): {e}; running without index", db_path.display()),
    }
    Ok(lib)
}

/// Opens a library that was chosen before. Never starts a new one: a network drive that
/// isn't connected can leave an empty folder in its place.
fn reopen_library(path: &str, index_dir: &Path) -> CmdResult<Library> {
    let p = Path::new(path);
    if p.is_dir() && !p.join("library.json").is_file() && spoolbook_core::moving::moved(p).is_none() {
        return Err(format!("There is no library in {path} right now. If it is on a network or cloud drive, check that the drive is connected."));
    }
    open_library(path, index_dir)
}

/// Waits until the library can be opened: at sign-in a network drive is often connected
/// later than SpoolBook starts. False: the Hub was turned off or started meanwhile.
fn wait_for_library(state: &AppState, pause: impl Fn()) -> bool {
    loop {
        let Some(e) = status_now(state).library_error else { return true };
        *state.hub_error.lock().unwrap() = Some(format!("{e} The Hub starts by itself when the library is there."));
        pause();
        let wanted = {
            let s = state.settings.lock().unwrap();
            s.hub_enabled && s.joined_hub.is_none()
        };
        if !wanted || state.hub.lock().unwrap().is_some() {
            return false;
        }
    }
}

pub(crate) fn save_settings(state: &AppState, settings: &Settings) -> CmdResult<()> {
    if let Some(dir) = state.settings_path.parent() {
        std::fs::create_dir_all(dir).map_err(err)?;
    }
    // In one step, so a crash or a full disk can't leave half a file behind.
    let tmp = state.settings_path.with_extension("json.tmp");
    std::fs::write(&tmp, to_pretty(settings).map_err(err)?).map_err(err)?;
    std::fs::rename(&tmp, &state.settings_path).map_err(err)
}

#[tauri::command]
async fn get_status(state: State<'_, Arc<AppState>>) -> CmdResult<Status> {
    // On a thread of its own: a network drive that is going away can take long to answer.
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || status_now(&state)).await.map_err(err)
}

fn status_now(state: &AppState) -> Status {
    let path = state.settings.lock().unwrap().library_path.clone();
    let mut error = None;
    // Another computer moved it away: nothing may be written to the old copy.
    if path.as_deref().is_some_and(|p| spoolbook_core::moving::moved(Path::new(p)).is_some()) {
        let mut lib = state.library.write().unwrap();
        // Unless this computer just moved it, and has the new one open.
        if state.settings.lock().unwrap().library_path == path {
            *lib = None;
        }
    }
    if state.library.read().unwrap().is_none() {
        if let Some(path) = path {
            match reopen_library(&path, &state.index_dir) {
                Ok(lib) => *state.library.write().unwrap() = Some(lib),
                Err(e) => error = Some(e),
            }
        }
    }
    status_of(state, error)
}

/// Opens (or starts) the library in `path` and remembers it on this computer.
#[tauri::command]
fn set_library(state: State<'_, Arc<AppState>>, path: String) -> CmdResult<Status> {
    hub_link::refuse_if_joined(&state)?;
    let lib = open_library(&path, &state.index_dir)?;
    *state.library.write().unwrap() = Some(lib);
    let settings = {
        let mut s = state.settings.lock().unwrap();
        s.library_path = Some(path);
        s.clone()
    };
    save_settings(&state, &settings)?;
    state.ble.notify();
    Ok(status_of(&state, None))
}

/// What a folder holds, before anything is opened or written there.
#[derive(Debug, Default, Serialize)]
struct FolderLook {
    /// The folder can be read. A drive that isn't connected can't be.
    readable: bool,
    /// Nothing in it, apart from hidden files.
    empty: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    library: Option<FoundLibrary>,
    /// The cloud drive it is in, if any.
    #[serde(skip_serializing_if = "Option::is_none")]
    cloud: Option<&'static str>,
    /// Where the library that was here went, when it was moved.
    #[serde(skip_serializing_if = "Option::is_none")]
    moved: Option<spoolbook_core::moving::MovedTo>,
}

#[derive(Debug, Serialize, Deserialize)]
struct FoundLibrary {
    id: String,
    name: String,
}

fn look(dir: &Path) -> FolderLook {
    let Ok(entries) = std::fs::read_dir(dir) else { return FolderLook::default() };
    FolderLook {
        cloud: spoolbook_core::cloud::cloud_drive(dir),
        moved: spoolbook_core::moving::moved(dir),
        readable: true,
        empty: !entries.flatten().any(|e| !e.file_name().to_string_lossy().starts_with('.')),
        library: std::fs::read(dir.join("library.json")).ok().and_then(|b| serde_json::from_slice(&b).ok()),
    }
}

/// Looks into a folder for the setup wizard. Reads only.
#[tauri::command]
async fn library_look(path: String) -> CmdResult<FolderLook> {
    tauri::async_runtime::spawn_blocking(move || look(Path::new(&path))).await.map_err(err)
}

/// Renames the open library (its `library.json`, not the folder).
#[tauri::command]
fn rename_library(state: State<'_, Arc<AppState>>, name: String) -> CmdResult<Status> {
    {
        let mut lib = state.library.write().unwrap();
        lib.as_mut().ok_or("No library is open.")?.rename(&name).map_err(err)?;
    }
    Ok(status_of(&state, None))
}

/// Every reagent with Core, Catalog, Community and your own layers applied.
/// `known` is the stamp from the last answer: when nothing changed since,
/// the answer is just `{ stamp, unchanged: true }` instead of the whole
/// catalog (about 12 MB, which a phone would otherwise fetch on every save).
#[tauri::command]
fn load_reagents_cmd(state: State<'_, Arc<AppState>>, known: Option<String>) -> CmdResult<ReagentsReply> {
    reagents_reply(&state, known)
}

/// Serializes the shared catalog without copying it.
struct SharedLoaded(Arc<Loaded>);

impl Serialize for SharedLoaded {
    fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        self.0.serialize(s)
    }
}

#[derive(Serialize)]
struct ReagentsReply {
    stamp: String,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    unchanged: bool,
    #[serde(flatten, skip_serializing_if = "Option::is_none")]
    loaded: Option<SharedLoaded>,
}

fn reagents_reply(state: &AppState, known: Option<String>) -> CmdResult<ReagentsReply> {
    let (stamp, loaded) = reagents_now(state)?;
    if known.as_deref() == Some(stamp.as_str()) {
        return Ok(ReagentsReply { stamp, unchanged: true, loaded: None });
    }
    Ok(ReagentsReply { stamp, unchanged: false, loaded: Some(SharedLoaded(loaded)) })
}

/// The merged catalog, rebuilt only when your own reagent files changed
/// (here or on another computer sharing the library).
pub(crate) fn reagents_now(state: &AppState) -> CmdResult<(String, Arc<Loaded>)> {
    let lib = state.library.read().unwrap();
    let (packs, packs_stamp) = plugins::filament_folders();
    let stamp = match lib.as_ref() {
        Some(lib) => {
            let mut s = lib.info.id.clone();
            for e in lib.store().list("reagents").map_err(err)? {
                s.push_str(&format!("|{}:{}:{}", e.path, e.size, e.modified.unwrap_or(0)));
            }
            version_of((s + &packs_stamp).as_bytes())
        }
        None => format!("none{packs_stamp}"),
    };
    if let Some((s, l)) = state.reagents_cache.lock().unwrap().as_ref() {
        if *s == stamp {
            return Ok((stamp, l.clone()));
        }
    }
    let bundled = FolderStore::new(&state.lore_dir);
    let mut sources = vec![
        Source { layer: Layer::Core, store: &bundled, dir: "core".into() },
        Source { layer: Layer::Catalog, store: &bundled, dir: "catalog".into() },
        Source { layer: Layer::Community, store: &bundled, dir: "community".into() },
    ];
    let packs: Vec<FolderStore> = packs.iter().map(FolderStore::new).collect();
    let packs: Vec<Source> = packs.iter().map(|p| Source { layer: Layer::Community, store: p, dir: "reagents".into() }).collect();
    if let Some(lib) = lib.as_ref() {
        sources.push(Source { layer: Layer::Personal, store: lib.store(), dir: "reagents".into() });
    }
    let loaded = Arc::new(load_with_packs(&sources, &packs).map_err(err)?);
    *state.reagents_cache.lock().unwrap() = Some((stamp.clone(), loaded.clone()));
    Ok((stamp, loaded))
}

/// The printer catalog built from OrcaSlicer's profiles, plus printers taken from other slicers.
#[tauri::command]
fn load_printers(state: State<'_, Arc<AppState>>) -> CmdResult<Value> {
    printers_now(&state)
}

fn printers_now(state: &AppState) -> CmdResult<Value> {
    let mut cat = spoolbook_core::lore::printer_catalog(&state.lore_dir)?;
    if let Ok(lib_guard) = state.library.read() {
        if let Some(lib) = lib_guard.as_ref() {
            if let Ok(Some(bytes)) = lib.store().read("added/storage-units.json") {
                if let Ok(personal) = serde_json::from_slice::<Value>(&bytes) {
                    spoolbook_core::lore::merge_storage_units(&mut cat, &personal);
                }
            }
        }
    }
    Ok(cat)
}

fn timing_on() -> bool {
    static ON: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *ON.get_or_init(|| std::env::var("SPOOLBOOK_TIMING").as_deref() == Ok("1"))
}

#[derive(Serialize)]
struct Saved {
    path: String,
    version: String,
    record: Value,
}

/// Saves one of your records (reagent, printer or stash entry).
#[tauri::command]
fn save_record(
    state: State<'_, Arc<AppState>>,
    kind: RecordKind,
    record: Value,
    path: Option<String>,
    version: Option<String>,
) -> CmdResult<Saved> {
    let t = timing_on().then(std::time::Instant::now);
    let res = save_now(&state, kind, record, path, version, None);
    if let Some(t) = t {
        eprintln!("[timing] save_record kind={kind:?} count=1 ms={:.2}", t.elapsed().as_secs_f64() * 1000.0);
    }
    res
}

/// The library's shared settings another device may change: how filament is
/// tracked, prints, labels, Lore, recipes and presets. Everything else under
/// `settings/` (the Hub, notifications, printer search, sensors, the model
/// store) belongs to the Hub's own computer, also what is added later.
const DEVICE_SETTINGS: &[&str] = &["camera-watch", "labels", "lore", "preset-pairs", "presets", "prints", "recipes", "stash", "vault-columns"];

const OWNERS_SETTING: &str = "Change this on the computer that runs the Hub.";

/// Whether a path is in the settings folder; disks may not tell capitals apart.
fn in_settings(path: &str) -> bool {
    path.trim_start_matches('/').split('/').next().is_some_and(|p| p.eq_ignore_ascii_case("settings"))
}

/// Puts the address the library has now into label settings from another device.
fn keep_label_address(state: &AppState, record: &mut Value) -> CmdResult<()> {
    let lib = state.library.read().unwrap();
    let lib = lib.as_ref().ok_or("Choose a library folder first (Library page).")?;
    let now = lib.list_records(RecordKind::Setting).map_err(err)?.0.into_iter().find(|r| r.path == "settings/labels.json").and_then(|r| r.record.get("address").cloned());
    if let Some(obj) = record.as_object_mut() {
        match now {
            Some(a) => obj.insert("address".into(), a),
            None => obj.remove("address"),
        };
    }
    Ok(())
}

/// Refuses a phone's or joined computer's save of a setting that isn't theirs
/// to change, whatever kind or path it comes with.
fn device_may_save(kind: RecordKind, record: &Value, path: Option<&str>) -> CmdResult<()> {
    let setting = kind == RecordKind::Setting;
    if !setting && !path.is_some_and(in_settings) {
        device_may_touch(kind)?;
        // A record stays among its own kind.
        return match path {
            Some(p) if RecordKind::from_path(p) != Some(kind) => Err("That record can't be saved there.".into()),
            _ => Ok(()),
        };
    }
    let id = record.get("id").and_then(Value::as_str).unwrap_or("");
    let own = setting && DEVICE_SETTINGS.contains(&id) && path.is_none_or(|p| p == format!("settings/{id}.json"));
    if own { Ok(()) } else { Err(OWNERS_SETTING.into()) }
}

/// Models and watched folders have commands of their own, which check what a
/// device asks for; it never writes or deletes their records directly.
fn device_may_touch(kind: RecordKind) -> CmdResult<()> {
    match kind {
        RecordKind::Artifact | RecordKind::Watcher => Err("Change this on the computer that runs the Hub.".into()),
        _ => Ok(()),
    }
}

/// Whether a printer's address may come from another device: a printer is
/// somewhere on the network, never the Hub's own computer.
fn device_address_ok(host: &str) -> bool {
    let h = host.trim();
    if h.chars().any(|c| c.is_whitespace() || matches!(c, '/' | '\\' | '@' | '?' | '#' | '%')) {
        return false;
    }
    // The port goes; an IPv6 address keeps its colons.
    let name = match h.strip_prefix('[') {
        Some(rest) => rest.split(']').next().unwrap_or(""),
        None if h.matches(':').count() == 1 => h.split(':').next().unwrap_or(""),
        None => h,
    };
    let own = |ip: std::net::IpAddr| {
        let ip = ip.to_canonical();
        ip.is_loopback() || ip.is_unspecified() || ip.is_multicast() || matches!(ip, std::net::IpAddr::V4(v) if v.is_link_local() || v.is_broadcast())
    };
    match name.parse::<std::net::IpAddr>() {
        Ok(ip) => !own(ip),
        Err(_) => {
            let n = name.trim_end_matches('.').to_ascii_lowercase();
            // "127.1" and "2130706433" are addresses too for some resolvers.
            let numeric = n.split('.').all(|p| !p.is_empty() && (p.chars().all(|c| c.is_ascii_digit()) || p.starts_with("0x")));
            !n.is_empty() && !numeric && n != "localhost" && !n.ends_with(".localhost")
        }
    }
}

/// Refuses a printer address from another device that points at the Hub's own
/// computer, unless it was there already.
fn device_printer_ok(state: &AppState, record: &Value) -> CmdResult<()> {
    let hosts = |r: &Value| -> Vec<String> {
        ["/scrying/host", "/network/ip", "/network/host"].iter().filter_map(|p| r.pointer(p).and_then(Value::as_str)).filter(|h| !h.trim().is_empty()).map(String::from).collect()
    };
    let bad: Vec<String> = hosts(record).into_iter().filter(|h| !device_address_ok(h)).collect();
    if bad.is_empty() {
        return Ok(());
    }
    let id = record.get("id").and_then(Value::as_str).unwrap_or("");
    let lib = state.library.read().unwrap();
    let lib = lib.as_ref().ok_or("Choose a library folder first (Library page).")?;
    let had = lib.find_record(RecordKind::Companion, id).map_err(err)?.map(|r| hosts(&r.record)).unwrap_or_default();
    if bad.iter().all(|h| had.contains(h)) { Ok(()) } else { Err("That address can only be set on the computer that runs the Hub.".into()) }
}

/// Wall screens and slicer keys see the shared settings only.
fn only_shared_settings(kind: RecordKind, device: Option<&Value>, records: &mut Records) {
    let limited = matches!(device.and_then(|d| d.get("kind")).and_then(Value::as_str), Some("viewer" | "slicer"));
    if limited && kind == RecordKind::Setting {
        records.records.retain(|r| r.record.get("id").and_then(Value::as_str).is_some_and(|id| DEVICE_SETTINGS.contains(&id)));
        records.problems.clear();
    }
}

fn save_now(
    state: &AppState,
    kind: RecordKind,
    mut record: Value,
    path: Option<String>,
    version: Option<String>,
    device: Option<&Value>,
) -> CmdResult<Saved> {
    let targets_camera_watch = (kind == RecordKind::Setting
        && record.get("id").and_then(Value::as_str) == Some("camera-watch"))
        || path.as_deref().map(|p| p.trim_start_matches('/')) == Some("settings/camera-watch.json");
    if device.is_some() && targets_camera_watch {
        if record.get("id").and_then(Value::as_str) != Some("camera-watch") {
            return Err("Only the computer that keeps the library can replace camera watch settings.".into());
        }
        let cur = watching::load_settings(state)
            .map(|(s, _)| s.phone_media_delete)
            .unwrap_or(false);
        if let Some(obj) = record.as_object_mut() {
            obj.insert("phone_media_delete".into(), Value::Bool(cur));
        }
    }
    if device.is_some() {
        device_may_save(kind, &record, path.as_deref())?;
        if kind == RecordKind::Companion {
            device_printer_ok(state, &record)?;
        }
        // The Hub answers on the labels' address, so only its computer sets that.
        if kind == RecordKind::Setting && record.get("id").and_then(Value::as_str) == Some("labels") {
            keep_label_address(state, &mut record)?;
        }
    }
    if kind == RecordKind::Print {
        watching::apply_timelapse_skipped(&mut record);
    }
    if kind == RecordKind::Reagent {
        let (_, loaded) = reagents_now(state)?;
        if let Some(r) = loaded.reagents.iter().find(|r| Some(r.id.as_str()) == record["id"].as_str() && r.hits.iter().any(|h| h.pack)) {
            over_pack(r, &mut record);
        }
    }
    let lib = state.library.read().unwrap();
    let lib = lib.as_ref().ok_or("Choose a library folder first (Library page).")?;
    let dev_id = state.settings.lock().unwrap().device_id.clone();
    let saved = lib.save_record_full(kind, record, path.as_deref(), version, &dev_id).map_err(err)?;
    if kind == RecordKind::Print {
        if !media::on_print_saved(lib, &saved.record) {
            watching::on_print_saved_if_not_watching(state, lib, &saved.record);
        }
    }
    forward::on_record_saved(state, kind, &saved.record);
    plugins::on_record_saved(kind, &saved.record);
    Ok(Saved { path: saved.path, version: saved.version, record: saved.record })
}

/// One record of a batch save.
#[derive(Deserialize)]
struct SaveItem {
    kind: RecordKind,
    record: Value,
    path: Option<String>,
    version: Option<String>,
}

/// How one record of a batch went: saved, or why not.
#[derive(Serialize)]
#[serde(untagged)]
enum SaveOutcome {
    Saved(Saved),
    Failed { error: String },
}

/// Saves many records in one go, e.g. a whole bulk scan from the phone: one
/// round trip instead of one per spool. Each record is checked and saved on
/// its own, in order, so one stale record doesn't lose the rest.
#[tauri::command]
fn save_records(state: State<'_, Arc<AppState>>, items: Vec<SaveItem>) -> CmdResult<Vec<SaveOutcome>> {
    let t = timing_on().then(std::time::Instant::now);
    let count = items.len();
    let kind = match items.first() {
        Some(first) if items.iter().all(|i| i.kind == first.kind) => format!("{:?}", first.kind),
        Some(_) => "mixed".to_string(),
        None => "none".to_string(),
    };
    let out = save_many(&state, items, None);
    if let Some(t) = t {
        eprintln!("[timing] save_records kind={kind} count={count} ms={:.2}", t.elapsed().as_secs_f64() * 1000.0);
    }
    Ok(out)
}

fn save_many(state: &AppState, items: Vec<SaveItem>, device: Option<&Value>) -> Vec<SaveOutcome> {
    items
        .into_iter()
        .map(|i| match save_now(state, i.kind, i.record, i.path, i.version, device) {
            Ok(s) => SaveOutcome::Saved(s),
            Err(error) => SaveOutcome::Failed { error },
        })
        .collect()
}

#[tauri::command]
fn delete_record(state: State<'_, Arc<AppState>>, path: String, version: String) -> CmdResult<()> {
    delete_now(&state, path, version, None)
}

fn delete_now(state: &AppState, path: String, version: String, device: Option<&Value>) -> CmdResult<()> {
    if device.is_some() && path.trim_start_matches('/') == "settings/camera-watch.json" {
        return Err("Only the computer that keeps the library can delete camera watch settings.".into());
    }
    if device.is_some() && in_settings(&path) {
        return Err(OWNERS_SETTING.into());
    }
    if device.is_some() {
        device_may_touch(RecordKind::from_path(&path).ok_or("That can't be deleted from here.")?)?;
    }
    let lib = state.library.read().unwrap();
    let lib = lib.as_ref().ok_or("No library folder is open.")?;
    lib.delete_record(&path, version).map_err(err)
}

/// Writes a file you chose in a save dialog, e.g. a sheet of labels as a PDF.
#[tauri::command]
fn save_file(path: String, data: Vec<u8>) -> CmdResult<()> {
    std::fs::write(&path, data).map_err(|e| format!("Couldn't save {path}: {e}"))
}

#[derive(Serialize)]
struct Records {
    records: Vec<StoredRecord>,
    problems: Vec<String>,
}

/// Your printers or stash entries. Empty when no library is open.
#[tauri::command]
fn list_records(state: State<'_, Arc<AppState>>, kind: RecordKind) -> CmdResult<Records> {
    let t = timing_on().then(std::time::Instant::now);
    let res = list_now(&state, kind);
    if let Some(t) = t {
        let count = res.as_ref().map(|r| r.records.len()).unwrap_or(0);
        eprintln!("[timing] list_records kind={kind:?} count={count} ms={:.2}", t.elapsed().as_secs_f64() * 1000.0);
    }
    res
}

fn list_now(state: &AppState, kind: RecordKind) -> CmdResult<Records> {
    let lib = state.library.read().unwrap();
    let Some(lib) = lib.as_ref() else {
        return Ok(Records { records: Vec::new(), problems: Vec::new() });
    };
    let (records, problems) = lib.list_records(kind).map_err(err)?;
    Ok(Records { records, problems })
}

/// Reconciles the local SQLite index against the library folder on disk.
#[tauri::command]
fn rescan_library(state: State<'_, Arc<AppState>>) -> CmdResult<ReconcileStats> {
    rescan_now(&state)
}

fn rescan_now(state: &AppState) -> CmdResult<ReconcileStats> {
    let lib = state.library.read().unwrap();
    let lib = lib.as_ref().ok_or("No library is open.")?;
    lib.reconcile()
        .map_err(err)?
        .ok_or_else(|| "Library index is not active on this computer.".to_string())
}

// ---- the Hub (spec §6e) ------------------------------------------------------

/// Runs a command for a paired phone or tablet: the same code the window uses.
/// The Hub only passes on commands in `spoolbook_hub::ALLOWED`.
fn dispatch(state: &AppState, cmd: &str, args: Value) -> CmdResult<Value> {
    #[derive(Deserialize)]
    struct ReadLabel {
        image: String,
    }
    #[derive(Deserialize)]
    struct Kind {
        kind: RecordKind,
    }
    #[derive(Deserialize)]
    struct Save {
        kind: RecordKind,
        record: Value,
        path: Option<String>,
        version: Option<String>,
    }
    #[derive(Deserialize)]
    struct Delete {
        path: String,
        version: String,
    }
    let parse = |e: serde_json::Error| format!("Bad request: {e}");
    let device = args.get("_device").cloned();
    let v = match cmd {
        "get_status" => serde_json::to_value(status_now(state)),
        "load_reagents_cmd" => {
            #[derive(Deserialize)]
            struct Known {
                known: Option<String>,
            }
            let a: Known = serde_json::from_value(args).unwrap_or(Known { known: None });
            serde_json::to_value(reagents_reply(state, a.known)?)
        }
        "load_printers" => return printers_now(state),
        "list_records" => {
            let a: Kind = serde_json::from_value(args).map_err(parse)?;
            let mut out = list_now(state, a.kind)?;
            only_shared_settings(a.kind, device.as_ref(), &mut out);
            serde_json::to_value(out)
        }
        "save_record" => {
            let a: Save = serde_json::from_value(args).map_err(parse)?;
            serde_json::to_value(save_now(state, a.kind, a.record, a.path, a.version, device.as_ref())?)
        }
        "save_records" => {
            #[derive(Deserialize)]
            struct Many {
                items: Vec<SaveItem>,
            }
            let a: Many = serde_json::from_value(args).map_err(parse)?;
            serde_json::to_value(save_many(state, a.items, device.as_ref()))
        }
        "rescan_library" => serde_json::to_value(rescan_now(state)?),
        "delete_record" => {
            let a: Delete = serde_json::from_value(args).map_err(parse)?;
            delete_now(state, a.path, a.version, device.as_ref())?;
            Ok(Value::Null)
        }
        "sensor_readings" => {
            #[derive(Deserialize)]
            struct Days {
                days: Option<u32>,
            }
            let a: Days = serde_json::from_value(args).map_err(parse)?;
            serde_json::to_value(sensors::readings_now(state, a.days.unwrap_or(7))?)
        }
        "familiar_report" => return sensors::familiar_report(state, args),
        c if c.starts_with("vault_") => return vault::dispatch(state, c, args),
        // Only the Hub's upload route sends this; it isn't in the Hub's allowed list.
        "site_download_in" => return vault::site_download_in(state, serde_json::from_value(args).map_err(parse)?),
        c if c.starts_with("watch_") => return watching::dispatch(state, c, args),
        c if c.starts_with("media_") => return media::dispatch(state, c, args),
        c if c.starts_with("trash_") => return trash::dispatch(state, c, args),
        c if c.starts_with("notifications_") => return notifications::dispatch(state, c, args),
        c if c.starts_with("slicer_") || c == "standard_pair" || c == "project_read" => return presets::dispatch(state, c, args).unwrap_or_else(|| Err(format!("Unknown command: {c}"))),
        c if c.starts_with("network_") => return network::dispatch(state, c).unwrap_or_else(|| Err(format!("Unknown command: {c}"))),
        c if c.starts_with("printer") => return scrying::dispatch(state, c, args).unwrap_or_else(|| Err(format!("Unknown command: {c}"))),
        "read_label" => {
            let a: ReadLabel = serde_json::from_value(args).map_err(parse)?;
            serde_json::to_value(read_label_now(&a.image)?)
        }
        _ => return Err(format!("Unknown command: {cmd}")),
    };
    v.map_err(err)
}

/// Reads barcodes and printed text from a photo (base64 JPEG or PNG) with
/// the computer's own reader: Apple Vision on a Mac.
fn read_label_now(image_b64: &str) -> CmdResult<spoolbook_vision::Reading> {
    use base64::Engine;
    let b64 = image_b64.split_once(',').map(|(_, b)| b).unwrap_or(image_b64);
    let bytes = base64::engine::general_purpose::STANDARD.decode(b64.trim()).map_err(|e| format!("That photo didn't arrive whole: {e}"))?;
    spoolbook_vision::read_image(&bytes)
}

#[tauri::command]
async fn read_label(image: String) -> CmdResult<spoolbook_vision::Reading> {
    tauri::async_runtime::spawn_blocking(move || read_label_now(&image)).await.map_err(|e| e.to_string())?
}

pub(crate) const KEYCHAIN_SERVICE: &str = "SpoolBook Hub";

/// The Hub's certificate authority for this library. The certificate sits in
/// this computer's app folder; its private key lives in the OS keychain.
fn load_ca(config_dir: &Path, library_id: &str, library_name: &str) -> CmdResult<spoolbook_hub::Ca> {
    let cert_path = config_dir.join(format!("hub-ca-{library_id}.crt"));
    let entry = Secret::new(KEYCHAIN_SERVICE, &format!("ca-key-{library_id}"));
    match entry.get() {
        Ok(key_pem) => {
            if let Ok(cert_pem) = std::fs::read_to_string(&cert_path) {
                return Ok(spoolbook_hub::Ca { cert_pem, key_pem });
            }
        }
        Err(SecretError::NoEntry) => {}
        // Never make a new CA because the keychain said no: phones that
        // trusted the old one would stop trusting the Hub.
        Err(e) => {
            #[cfg(target_os = "linux")]
            return Err(format!(
                "Couldn't read the Hub's key from this computer's keyring ({e}). Unlock the keyring (signing out and in does it), then try again."
            ));
            #[cfg(not(target_os = "linux"))]
            return Err(format!(
                "Couldn't read the Hub's key from the keychain ({e}). If macOS asked whether SpoolBook may use it, choose Always Allow, then try again."
            ))
        }
    }
    let ca = spoolbook_hub::Ca::generate(library_name)?;
    entry.set(&ca.key_pem).map_err(|e| format!("Couldn't save the Hub's key in the keychain: {e}"))?;
    std::fs::create_dir_all(config_dir).map_err(err)?;
    std::fs::write(&cert_path, &ca.cert_pem).map_err(err)?;
    Ok(ca)
}

#[derive(Serialize)]
struct HubStatus {
    enabled: bool,
    running: bool,
    info: Option<spoolbook_hub::HubInfo>,
    devices: Vec<spoolbook_hub::Device>,
    other_addresses: Vec<String>,
    error: Option<String>,
    stage: Option<String>,
}

fn hub_status_now(state: &AppState) -> HubStatus {
    let hub = state.hub.lock().unwrap();
    let settings = state.settings.lock().unwrap();
    HubStatus {
        enabled: settings.hub_enabled,
        running: hub.is_some(),
        info: hub.as_ref().map(|h| h.info.clone()),
        devices: hub.as_ref().map(|h| h.devices()).unwrap_or_default(),
        other_addresses: settings.hub_other_addresses.clone(),
        error: state.hub_error.lock().unwrap().clone(),
        stage: state.hub_stage.lock().unwrap().clone(),
    }
}

/// This computer's name, as people know it ("Lundos-Mac-mini").
pub(crate) fn computer_name() -> String {
    // The first part only: "Studio-Mac.home.lan" → "Studio-Mac".
    gethostname::gethostname().to_string_lossy().split('.').next().unwrap_or("").to_string()
}

/// The library's record of who shares it (`settings/hub.json`), so every
/// computer can see it and only one serves a library at a time.
pub(crate) fn hub_record(lib: &Library) -> Option<Value> {
    lib.list_records(RecordKind::Setting).ok()?.0.into_iter().find(|r| r.record.get("id").and_then(Value::as_str) == Some("hub")).map(|r| r.record)
}

/// Writes this computer's hosting state into the library.
fn publish_hub_record(state: &AppState) {
    let lib = state.library.read().unwrap();
    let Some(lib) = lib.as_ref() else { return };
    let device = state.settings.lock().unwrap().device_id.clone();
    let hub = state.hub.lock().unwrap();
    let existing = lib.list_records(RecordKind::Setting).ok().and_then(|(recs, _)| recs.into_iter().find(|r| r.path == "settings/hub.json"));
    // Only the computer that hosts it may mark it stopped.
    if hub.is_none() {
        if let Some(e) = &existing {
            if e.record.get("host_device").and_then(Value::as_str) != Some(device.as_str()) {
                return;
            }
        }
    }
    let record = serde_json::json!({
        "id": "hub",
        "host_device": device,
        "host_name": computer_name(),
        "running": hub.is_some(),
        "urls": hub.as_ref().map(|h| h.info.urls.clone()).unwrap_or_default(),
        "devices": hub.as_ref().map(|h| h.devices().into_iter().map(|d| serde_json::json!({ "name": d.name, "paired_at": d.paired_at })).collect::<Vec<_>>()).unwrap_or_default(),
        "updated_at": now_rfc3339(),
    });
    let (path, version) = existing.map(|e| (Some(e.path), Some(e.version))).unwrap_or((None, None));
    let _ = lib.save_record(RecordKind::Setting, record, path.as_deref(), version, &device);
}

async fn start_hub(host: &Host, take_over: bool) -> CmdResult<()> {
    if host::elsewhere() {
        return Err("SpoolBook is already running in the background on this computer, and shares the library from there.".into());
    }
    let (opts, ca, rules) = {
        let state = host.state();
        if state.hub.lock().unwrap().is_some() {
            return Ok(());
        }
        let lib = state.library.read().unwrap();
        let lib = lib.as_ref().ok_or("Choose a library folder first (Hub Settings › Library).")?;
        // One Hub per library.
        let me = state.settings.lock().unwrap().device_id.clone();
        if let Some(h) = hub_record(lib) {
            let other = h.get("host_device").and_then(Value::as_str).unwrap_or_default();
            if !take_over && other != me && h.get("running").and_then(Value::as_bool) == Some(true) {
                let name = h.get("host_name").and_then(Value::as_str).unwrap_or("another computer");
                return Err(format!("This library is already shared from {name}. Turn it off there first, or take over sharing here if that computer is gone."));
            }
        }
        let config_dir = state.settings_path.parent().map(Path::to_path_buf).unwrap_or_default();
        // macOS may ask whether SpoolBook may use its key (a new build asks
        // again), and this waits until someone answers.
        *state.hub_stage.lock().unwrap() = Some("keychain".into());
        let ca = load_ca(&config_dir, &lib.info.id, &lib.info.name);
        *state.hub_stage.lock().unwrap() = None;
        let ca = ca?;
        let (port, bridge_port, other_addresses, rules) = {
            let s = state.settings.lock().unwrap();
            let port = s.hub_port.unwrap_or(spoolbook_hub::ports::HUB_PORT);
            let bridge_port = match s.bridge_port {
                Some(0) => None,
                Some(p) => Some(p),
                None => Some(spoolbook_hub::BRIDGE_PORT),
            };
            (port, bridge_port, s.hub_other_addresses.clone(), hub_ports::rules(&s))
        };
        // The address on labels (Library and sync, Sharing), if one was chosen.
        let address = lib
            .list_records(RecordKind::Setting)
            .ok()
            .and_then(|(recs, _)| recs.into_iter().find(|r| r.path == "settings/labels.json"))
            .and_then(|r| r.record.get("address").and_then(Value::as_str).map(String::from));
        (spoolbook_hub::Options { port, data_dir: config_dir, library_name: lib.info.name.clone(), library_id: lib.info.id.clone(), address, other_addresses, bridge_port }, ca, rules)
    };
    let h = host.clone();
    let dispatch: spoolbook_hub::Dispatch = Arc::new(move |cmd: &str, args: Value| {
        let out = dispatch(h.state(), cmd, args);
        // A phone or browser changed the library through the Hub: tell this window to read it again.
        if out.is_ok() && matches!(cmd, "save_record" | "delete_record" | "site_download_in") {
            h.emit("library-changed", cmd);
        }
        out
    });
    let hub = spoolbook_hub::Hub::start_on(opts, rules, &ca, dispatch, host.assets()).await?;
    let c = host.clone();
    hub.set_camera(std::sync::Arc::new(move |id: &str| scrying::camera_stream_open(c.state(), id)));
    let fwd = host.state().forwarder.clone();
    hub.set_audit(Some(std::sync::Arc::new(move |ev| fwd.submit(ev))));
    hub.set_notify_pic(Some(std::sync::Arc::new(notifications::take_picture_by_token)));
    *host.state().hub.lock().unwrap() = Some(hub);
    // After the Hub is up: the keychain may ask first, and phones shouldn't wait for that.
    let state = host.shared();
    std::thread::spawn(move || hub_cert::load(&state));
    #[cfg(desktop)]
    {
        let _ = keep_awake::sync_state(host.state());
    }
    publish_hub_record(host.state());
    Ok(())
}

#[tauri::command]
fn hub_status(state: State<'_, Arc<AppState>>) -> HubStatus {
    let s = hub_status_now(&state);
    // Keep the library's list of paired devices current after a phone pairs.
    if s.running {
        let shown = state.library.read().unwrap().as_ref().and_then(hub_record).and_then(|h| h.get("devices").and_then(Value::as_array).map(Vec::len));
        if shown != Some(s.devices.len()) {
            publish_hub_record(&state);
        }
    }
    s
}

/// Turns Hub mode on or off, and remembers the choice on this computer.
#[tauri::command]
async fn hub_set_enabled(host: State<'_, Host>, enabled: bool, take_over: Option<bool>) -> CmdResult<HubStatus> {
    set_hub(&host, enabled, take_over.unwrap_or(false)).await?;
    Ok(hub_status_now(host.state()))
}

pub(crate) async fn set_hub(host: &Host, enabled: bool, take_over: bool) -> CmdResult<()> {
    {
        let state = host.state();
        if enabled {
            hub_link::refuse_if_joined(state)?;
        }
        let settings = {
            let mut s = state.settings.lock().unwrap();
            s.hub_enabled = enabled;
            s.clone()
        };
        save_settings(state, &settings)?;
        *state.hub_error.lock().unwrap() = None;
        if !enabled {
            let stopped = state.hub.lock().unwrap().take();
            if let Some(h) = stopped {
                h.stop();
                publish_hub_record(state);
            }
            #[cfg(desktop)]
            {
                let _ = keep_awake::sync_state(state);
            }
        }
    }
    if enabled {
        if let Err(e) = start_hub(host, take_over).await {
            *host.state().hub_error.lock().unwrap() = Some(e.clone());
            return Err(e);
        }
    }
    Ok(())
}

/// A one-time link for a phone to pair, shown as a QR code.
#[tauri::command]
fn hub_pair(state: State<'_, Arc<AppState>>) -> CmdResult<spoolbook_hub::Pairing> {
    let hub = state.hub.lock().unwrap();
    Ok(hub.as_ref().ok_or("Turn the Hub on first.")?.new_pairing())
}

/// A link that opens All cameras on another screen, as a view-only device.
#[tauri::command]
fn hub_wall_link(state: State<'_, Arc<AppState>>, name: String) -> CmdResult<String> {
    let link = {
        let hub = state.hub.lock().unwrap();
        let name = name.trim();
        hub.as_ref().ok_or("Turn the Hub on first (Hub Settings › Overview).")?.add_viewer(if name.is_empty() { "Wall screen" } else { name })?
    };
    publish_hub_record(&state);
    Ok(link)
}

/// A slicer key for one printer, and the addresses to paste into the
/// slicer. Replaces that printer's earlier key. Shown once.
#[derive(Serialize)]
struct SlicerKey {
    key: String,
    urls: Vec<String>,
}

#[tauri::command]
fn hub_slicer_key(state: State<'_, Arc<AppState>>, id: String, name: Option<String>) -> CmdResult<SlicerKey> {
    let out = {
        let hub = state.hub.lock().unwrap();
        let hub = hub.as_ref().ok_or("Turn the Hub on first (Hub Settings › Overview). Slicers send through it.")?;
        let label = name.as_deref().map(str::trim).filter(|n| !n.is_empty()).map(String::from).unwrap_or_else(|| format!("Slicer → {id}"));
        let (key, urls) = hub.add_slicer(&id, &label)?;
        SlicerKey { key, urls }
    };
    publish_hub_record(&state);
    Ok(out)
}

/// The slicer addresses for a printer (no key), while the Hub runs.
#[tauri::command]
fn hub_slicer_urls(state: State<'_, Arc<AppState>>, id: String) -> Vec<String> {
    state.hub.lock().unwrap().as_ref().map(|h| h.bridge_urls(&id)).unwrap_or_default()
}

#[tauri::command]
fn hub_revoke(state: State<'_, Arc<AppState>>, id: String) -> CmdResult<HubStatus> {
    state.hub.lock().unwrap().as_ref().ok_or("The Hub isn't running.")?.revoke(&id)?;
    publish_hub_record(&state);
    Ok(hub_status_now(&state))
}

/// Saves extra host names or IP addresses the Hub also answers on (this computer
/// only, owner-only — never exposed in `spoolbook_hub::ALLOWED`). If the Hub is
/// running, restarts it with the same CA so the leaf certificate includes them.
#[tauri::command]
async fn hub_set_other_addresses(host: State<'_, Host>, addresses: Vec<String>) -> CmdResult<HubStatus> {
    let mut normalized: Vec<String> = Vec::new();
    for raw in addresses {
        let clean = spoolbook_hub::validate_other_address(&raw)?;
        if !normalized.contains(&clean) {
            normalized.push(clean);
        }
    }
    let was_running = {
        let state = host.state();
        let settings = {
            let mut s = state.settings.lock().unwrap();
            s.hub_other_addresses = normalized;
            s.clone()
        };
        save_settings(state, &settings)?;
        let stopped = state.hub.lock().unwrap().take();
        if let Some(h) = stopped {
            h.stop();
            true
        } else {
            false
        }
    };
    if was_running {
        if let Err(e) = start_hub(&host, true).await {
            *host.state().hub_error.lock().unwrap() = Some(e.clone());
            return Err(e);
        }
    }
    Ok(hub_status_now(host.state()))
}

/// Bundled Lore: next to the app in a release build, or the repo's `lore/`
/// folder while developing.
fn find_lore_dir(resources: Option<PathBuf>) -> PathBuf {
    if let Some(p) = resources.map(|r| r.join("lore")).filter(|p| p.join("core").is_dir()) {
        return p;
    }
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../lore")
}

/// This computer's settings. A file that can't be read is kept beside the new one, so
/// the library folder and the rest in it can still be looked up.
fn read_settings(path: &Path) -> Settings {
    let Ok(bytes) = std::fs::read(path) else { return Settings::default() };
    serde_json::from_slice(&bytes).unwrap_or_else(|e| {
        eprintln!("settings can't be read ({}): {e}; starting with new ones", path.display());
        let _ = std::fs::copy(path, path.with_extension("json.unreadable"));
        Settings::default()
    })
}

/// Everything SpoolBook knows while it runs, from this computer's settings.
/// Also says whether the Hub is switched on.
fn build_state(config_dir: PathBuf, data_dir: PathBuf, resources: Option<PathBuf>) -> (AppState, bool) {
    let index_dir = data_dir.join("index");
    let settings_path = config_dir.join("settings.json");
    let mut settings = read_settings(&settings_path);
    forward::install_identity_loader();
    let forwarder = Arc::new(spoolbook_forward::Forwarder::open(
        &data_dir,
        settings.forward_destinations.clone(),
    ));
    let state = AppState {
        settings: Mutex::new(Settings::default()),
        library: RwLock::new(None),
        lore_dir: find_lore_dir(resources),
        settings_path,
        index_dir,
        hub: Mutex::new(None),
        hub_error: Mutex::new(None),
        hub_stage: Mutex::new(None),
        hub_cert_error: Mutex::new(None),
        finished: Default::default(),
        sensor_poll: Mutex::new(None),
        sensor_error: Mutex::new(None),
        last_homebridge_sensors: Mutex::new(Vec::new()),
        library_move: Default::default(),
        reagents_cache: Mutex::new(None),
        forwarder,
        #[cfg(desktop)]
        keep_awake: Mutex::new(keep_awake::KeepAwakeController::new_platform(settings.keep_awake)),
        ble: Arc::new(ble::BleManager::new()),
    };
    if settings.device_id.is_empty() {
        // Random enough to tell this computer's edits apart; not secret.
        let seed = format!("{:?}{}{}", std::time::SystemTime::now(), now_rfc3339(), std::process::id());
        settings.device_id = version_of(seed.as_bytes())[..12].to_string();
        let _ = save_settings(&state, &settings);
    }
    let hub_on = settings.hub_enabled;
    *state.settings.lock().unwrap() = settings;
    (state, hub_on)
}

/// Starts everything that runs behind the window: watch folders, sensors,
/// model watchers, camera watching, notifications, the library index and,
/// when it's on, the Hub.
fn start_background(host: &Host, hub_on: bool) {
    #[cfg(desktop)]
    if let Some(data_dir) = host.state().index_dir.parent() {
        plugins::start(host.clone(), data_dir.to_path_buf());
    }
    scrying::start_watch_folders(host.clone());
    sensors::start_polling(host.clone());
    ble::start(host.clone());
    watchers::start(host.clone());
    watching::start(host.clone());
    notifications::start(host.clone());
    runs::start(host.clone());
    hub_cert::start(host.clone());
    hub_link::start_backups(host.clone());
    let h = host.clone();
    std::thread::spawn(move || loop {
        std::thread::sleep(std::time::Duration::from_secs(5));
        let lib = h.state().library.read().unwrap();
        if let Some(lib) = lib.as_ref() {
            if let Err(e) = lib.reconcile() {
                eprintln!("library index reconcile failed: {e}");
            }
        }
    });
    if hub_on {
        // Start the Hub once the library is open, without holding up the window.
        let h = host.clone();
        std::thread::spawn(move || {
            if !wait_for_library(h.state(), || std::thread::sleep(std::time::Duration::from_secs(10))) {
                return;
            }
            h.state().ble.notify();
            let started = tauri::async_runtime::block_on(start_hub(&h, false));
            if let Err(e) = &started {
                // Settings shows it; a service has only its log.
                eprintln!("The Hub didn't start: {e}");
            }
            *h.state().hub_error.lock().unwrap() = started.err();
        });
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Started again by itself, to run one plug-in's code and nothing else.
    #[cfg(desktop)]
    if spoolbook_plugins::engine::run_if_asked() {
        return;
    }
    let context = tauri::generate_context!();
    #[cfg(desktop)]
    if service::asked() {
        std::process::exit(service::run(context));
    }
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init());
    #[cfg(desktop)]
    let builder = builder.plugin(window_state::plugin()).plugin(tauri_plugin_updater::Builder::new().build());
    #[cfg(target_os = "macos")]
    let builder = builder.menu(background::menu).on_menu_event(|app, e| background::on_menu(app, e.id().as_ref()));
    builder
        .setup(|app| {
            let config_dir = app.path().app_config_dir()?;
            let data_dir = app.path().app_data_dir()?;
            #[cfg(desktop)]
            let hidden = background::asked(&config_dir);
            // Another SpoolBook on this computer (the service) may have the background work.
            let mine = host::claim(&config_dir);
            // Which then also asks about a plug-in's file this one was started with.
            #[cfg(all(desktop, not(target_os = "macos")))]
            if !hidden && open_files::from_start(&config_dir, mine) {
                std::process::exit(0);
            }
            // Or it is this app without its window, which can open it again.
            #[cfg(all(desktop, not(target_os = "macos")))]
            if !mine && !hidden && background::hand_over(&config_dir) {
                std::process::exit(0);
            }
            #[cfg(desktop)]
            if !hidden {
                links::build_main_window(app.handle())?;
                window_state::ensure_main_on_screen(app.handle(), &config_dir);
            }
            #[cfg(all(desktop, not(target_os = "macos")))]
            if mine {
                open_files::watch(app.handle().clone(), config_dir.clone());
            }
            let (state, hub_on) = build_state(config_dir, data_dir, app.path().resource_dir().ok());
            #[cfg(desktop)]
            if hidden {
                // Open already, or no Hub to keep running: nothing to do without a window.
                if !mine || !background::stays(&state) {
                    std::process::exit(0);
                }
                background::hide(app.handle());
            }
            let state = Arc::new(state);
            let pages = app.handle().clone();
            let assets: spoolbook_hub::Assets = Arc::new(move |path: &str| pages.asset_resolver().get(path.to_string()).map(|x| (x.bytes, x.mime_type)));
            let host = Host::new(state.clone(), Arc::new(host::Window(app.handle().clone())), assets);
            app.manage(state);
            app.manage(host.clone());
            if mine {
                start_background(&host, hub_on);
            }
            #[cfg(desktop)]
            {
                background::refresh();
                updates::start(app.handle().clone());
                open_files::ready();
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_status,
            set_library,
            library_look,
            #[cfg(desktop)]
            background::background_hub_status,
            #[cfg(desktop)]
            background::background_hub_install,
            #[cfg(desktop)]
            background::background_hub_restart,
            #[cfg(desktop)]
            background::background_hub_remove,
            #[cfg(desktop)]
            background::background_hub_quit,
            hub_cert::hub_cert_status,
            hub_cert::hub_cert_check,
            hub_cert::hub_cert_set,
            hub_cert::hub_cert_remove,
            library_move::library_move_check,
            library_move::library_move_start,
            library_move::library_move_status,
            library_move::library_move_stop,
            rename_library,
            load_reagents_cmd,
            save_records,
            load_printers,
            save_record,
            delete_record,
            list_records,
            rescan_library,
            save_file,
            hub_link::hub_link_status,
            hub_link::hub_link_check,
            hub_link::hub_link_connect,
            hub_link::hub_link_disconnect,
            hub_link::hub_link_folders,
            hub_link::hub_link_call,
            hub_link::hub_link_joined,
            hub_link::hub_link_bytes,
            hub_link::hub_link_save,
            hub_link::hub_copy_open,
            hub_link::hub_copy_again,
            hub_link::hub_copy_list,
            hub_link::hub_copy_path,
            hub_link::hub_copy_unsent,
            hub_link::hub_copy_discard,
            hub_link::hub_copy_fit,
            hub_link::hub_parts_fit,
            hub_status,
            hub_set_enabled,
            hub_pair,
            hub_wall_link,
            hub_slicer_key,
            hub_slicer_urls,
            hub_revoke,
            hub_set_other_addresses,
            hub_ports::hub_ports,
            hub_ports::hub_ports_check,
            hub_ports::hub_ports_set,
            read_label,
            sensors::homebridge_status,
            sensors::homebridge_connect,
            sensors::homebridge_disconnect,
            sensors::sensor_list,
            sensors::sensor_readings,
            slicers::slicer_list,
            slicers::slicer_set_path,
            slicers::slicer_set_switches,
            slicers::slicer_open,
            presets::slicer_open_project,
            presets::slicer_compare_project,
            presets::slicer_connections,
            presets::project_read,
            presets::project_file_view,
            presets::project_file_mesh,
            presets::calibration_project,
            presets::presets_scan,
            presets::preset_pull,
            presets::slicer_bases,
            presets::slicer_accounts,
            presets::slicer_standards,
            presets::standard_pair,
            presets::filament_presets,
            presets::filament_presets_cast,
            presets::recipe_presets,
            presets::recipe_presets_cast,
            presets::slicer_added,
            presets::slicer_take_out,
            presets::slicer_put_back,
            presets::filament_preset_detail,
            presets::preset_cast_plan,
            presets::preset_cast,
            sensors::familiar_list,
            network::network_settings,
            vault::vault,
            vault::vault_sliced_piece,
            vault::vault_project_view,
            vault::vault_project_mesh,
            watching::watch,
            plugins::plugins,
            media::media_for_print,
            media::media_for_model,
            media::media_list,
            media::media_snapshot,
            media::media_timelapse,
            media::media_timelapse_live,
            media::media_timelapse_control,
            media::media_timelapse_analyse,
            media::media_timelapse_trim,
            media::media_timelapse_export,
            media::media_export_status,
            media::media_export_cancel,
            media::media_video,
            media::media_video_data,
            media::media_save_copy,
            media::media_delete,
            media::media_reveal,
            media::media_picture,
            trash::trash_list,
            trash::trash_restore,
            trash::trash_delete,
            trash::trash_empty,
            portals::portal_open,
            portals::portal_go,
            portals::portal_sites,
            scrying::printers_live,
            finished::printer_bed_cleared,
            scrying::printer_camera,
            scrying::printer_camera_health,
            watching::printer_plate_watch,
            watching::printer_watch_info,
            scrying::printer_thumbnail,
            scrying::printer_history,
            scrying::printer_light,
            scrying::printer_job,
            scrying::printer_trend,
            scrying::printer_fan,
            scrying::printer_dry,
            scrying::printer_print_info,
            scrying::printer_print_start,
            scrying::printer_queue,
            scrying::printer_queue_start,
            scrying::printer_queue_save,
            scrying::printer_queue_remove,
            scrying::printer_queue_add,
            scrying::printer_watch_folder,
            scrying::printer_lanes,
            scrying::printer_set_watch_folder,
            scrying::printer_test,
            scrying::printer_bambu_test,
            scrying::printer_bambu_code,
            scrying::printer_bambu_has_code,
            tester::tester_check,
            tester::tester_send,
            tester::tester_reports,
            tester::tester_remove,
            network::network_settings_save,
            network::network_scan,
            network::network_finds,
            sensors::familiar_forget,
            sensors::sensor_error,
            sensors::sensor_relink_candidates,
            sensors::sensor_relink_confirm,
            forward::forward_get,
            forward::forward_set,
            forward::forward_status,
            forward::forward_test,
            forward::forward_set_client_identity,
            forward::forward_clear_client_identity,
            os_permissions::os_permissions,
            os_permissions::os_open_settings,
            keep_awake::keep_awake_get,
            keep_awake::keep_awake_set,
            ble::ble_settings,
            ble::ble_set_listening,
            ble::ble_heard,
            ble::ble_sensor_add,
            ble::ble_sensor_link_radio,
            ble::ble_sensor_update,
            ble::ble_sensor_forget,
            notifications::notifications_get,
            notifications::notifications_save,
            notifications::notifications_set_secret,
            notifications::notifications_clear_secret,
            notifications::notifications_generate_topic,
            notifications::notifications_test,
            notifications::notifications_log,
            notifications::notifications_phone_info,
            donate::donate_get,
            donate::donate_set,
            updates::update_status,
            updates::update_check,
            updates::update_set,
            updates::update_install
        ])
        .build(context)
        .expect("error while building SpoolBook")
        .run(|handle, event| {
            #[cfg(desktop)]
            if let tauri::RunEvent::ExitRequested { code: None, api, .. } = &event {
                // The last window closed.
                if background::stays(&handle.state::<Arc<AppState>>()) {
                    api.prevent_exit();
                    background::closed(handle);
                }
            }
            #[cfg(target_os = "macos")]
            if matches!(event, tauri::RunEvent::Reopen { has_visible_windows: false, .. }) {
                background::show(handle);
            }
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Opened { urls } = &event {
                for path in urls.iter().filter_map(|u| u.to_file_path().ok()) {
                    open_files::opened(handle, path);
                }
            }
            if matches!(event, tauri::RunEvent::Exit) {
                #[cfg(desktop)]
                keep_awake::release(&handle.state::<Arc<AppState>>());
                ble::stop(&handle.state::<Arc<AppState>>());
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn test_app() -> (tempfile::TempDir, AppState) {
        let dir = tempfile::tempdir().unwrap();
        let lib = Library::open_or_create(Box::new(FolderStore::new(dir.path())), "Test").unwrap();
        let state = AppState::for_test(lib, dir.path().to_path_buf());
        state.settings.lock().unwrap().library_path = Some(dir.path().display().to_string());
        (dir, state)
    }

    #[test]
    fn timelapse_video_settings_are_saved_and_checked() {
        let (_dir, state) = test_app();
        let s = || watching::load_settings(&state).unwrap().0;
        assert!(s().timelapse_video, "on unless turned off");
        dispatch(
            &state,
            "watch_settings",
            json!({ "timelapse_video": false, "timelapse_quality": "small", "timelapse_fps": 30, "timelapse_length_secs": 60, "timelapse_ease_secs": 5.0, "timelapse_ease_curve": "sharp", "timelapse_hold_secs": 0.5 }),
        )
        .unwrap();
        let now = s();
        assert!(!now.timelapse_video);
        let o = now.video_options();
        assert_eq!((o.quality.as_str(), o.fps, o.target_secs), ("small", 30, Some(60.0)));
        assert_eq!((o.ease_secs, o.ease_curve.as_deref(), o.hold_secs), (Some(5.0), Some("sharp"), 0.5));
        for bad in [json!({ "timelapse_quality": "huge" }), json!({ "timelapse_fps": 240 }), json!({ "timelapse_length_secs": 100_000 }), json!({ "timelapse_ease_curve": "x" })] {
            assert!(dispatch(&state, "watch_settings", bad.clone()).is_err(), "{bad}");
        }
        assert_eq!(s().timelapse_quality, "small", "a refused choice changes nothing");
    }

    /// On Linux it needs an ffmpeg that makes H.264.
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    #[test]
    fn makes_a_timelapse_video_and_keeps_the_pictures() {
        if !timelapse_export::encoder_availability().0 {
            eprintln!("skipped: no ffmpeg here");
            return;
        }
        let (_dir, state) = test_app();
        let phone = json!({ "id": "p1", "name": "iPhone", "kind": null });
        let base = "media/kobra/2026/20261228-100000-timelapse";
        let root = PathBuf::from(state.settings.lock().unwrap().library_path.clone().unwrap());
        std::fs::create_dir_all(root.join(base)).unwrap();
        for i in 1..=20u32 {
            let img = spoolbook_watch::image::RgbImage::from_fn(321, 241, |x, y| spoolbook_watch::image::Rgb([(x + i * 8) as u8, y as u8, (i * 9) as u8]));
            img.save(root.join(format!("{base}/{i:04}.jpg"))).unwrap();
        }
        std::fs::write(
            root.join(format!("{base}.json")),
            json!({ "schema": 1, "kind": "timelapse", "companion": "kobra", "job": null, "file": "x.3mf", "status": "complete", "started_at": "2026-12-28T10:00:00Z", "print_id": null, "folder": base, "frame_count": 20 }).to_string(),
        )
        .unwrap();
        let wait = |job: Value| loop {
            let st = dispatch(&state, "media_export_status", json!({ "job": job })).unwrap();
            if st["state"] != "running" {
                return st;
            }
            std::thread::sleep(std::time::Duration::from_millis(20));
        };

        // A phone can have the missing video made, the way Settings say.
        let job = dispatch(&state, "media_timelapse_export", json!({ "path": base, "_device": phone })).unwrap();
        let st = wait(job);
        assert_eq!(st["state"], "done", "{st}");
        let tl = dispatch(&state, "media_timelapse", json!({ "path": base })).unwrap();
        assert_eq!(tl["video"], format!("{base}.m4v"));
        assert_eq!(tl["export"]["quality"], "standard");
        assert_eq!(tl["frames"].as_array().unwrap().len(), 20, "the pictures stay");
        let video = std::fs::read(root.join(format!("{base}.m4v"))).unwrap();
        assert_eq!(&video[4..8], b"ftyp");

        // Replacing it needs the same permission as deleting it.
        let again = json!({ "path": base, "_device": phone, "options": { "fps": 30, "quality": "small" } });
        assert!(dispatch(&state, "media_timelapse_export", again.clone()).unwrap_err().contains("can't replace"));
        assert_eq!(std::fs::read(root.join(format!("{base}.m4v"))).unwrap(), video);
        dispatch(&state, "watch_settings", json!({ "phone_media_delete": true })).unwrap();
        let st = wait(dispatch(&state, "media_timelapse_export", again).unwrap());
        assert_eq!(st["state"], "done", "{st}");
        let tl = dispatch(&state, "media_timelapse", json!({ "path": base })).unwrap();
        assert_eq!((&tl["export"]["quality"], &tl["export"]["fps"]), (&json!("small"), &json!(30)));

        // Only a timelapse of this library, and only allowed choices.
        for bad in [json!({ "path": "/etc/passwd" }), json!({ "path": "media/../../x-timelapse" }), json!({ "path": base, "options": { "fps": 999 } }), json!({ "path": base, "options": { "target_secs": 5000 } })] {
            assert!(dispatch(&state, "media_timelapse_export", bad.clone()).is_err(), "{bad}");
        }
    }

    /// Phones and joined computers change what their screens offer, and nothing of the Hub's own.
    #[test]
    fn other_devices_keep_to_their_own_records() {
        let (_dir, state) = test_app();
        for kind in ["phone", "computer", "slicer"] {
            let dev = json!({ "id": "d", "name": "Desk", "kind": kind });
            let save = |k: &str, record: Value, path: Option<&str>| dispatch(&state, "save_record", json!({ "_device": dev, "kind": k, "record": record, "path": path }));
            assert!(save("watcher", json!({ "id": "w", "name": "W" }), None).is_err());
            assert!(save("artifact", json!({ "id": "a", "title": "A" }), None).is_err());
            for path in ["watchers/w.json", "artifacts/a.json", "companions/p.json", "Watchers/w.json", "elsewhere/x.json"] {
                assert!(save("note", json!({ "id": "n", "title": "N", "body": "" }), Some(path)).unwrap_err().contains("can't be saved there"), "{path}");
            }
            for path in ["artifacts/a.json", "watchers/w.json", "Artifacts/a.json", "elsewhere/x.json"] {
                let e = dispatch(&state, "delete_record", json!({ "_device": dev, "path": path, "version": "v" })).unwrap_err();
                assert!(e.contains("runs the Hub") || e.contains("can't be deleted"), "{path}: {e}");
            }
            let many = dispatch(&state, "save_records", json!({ "_device": dev, "items": [{ "kind": "watcher", "record": { "id": "w", "name": "W" } }] })).unwrap();
            assert!(many[0]["error"].as_str().unwrap().contains("runs the Hub"), "{many}");
            for cmd in ["vault_watcher_save", "vault_watcher_dry", "vault_watcher_delete", "vault_watcher_takeover"] {
                assert!(dispatch(&state, cmd, json!({ "_device": dev, "id": "w", "folder": "/", "watcher": { "name": "W" } })).unwrap_err().contains("runs the Hub"), "{cmd}");
            }
        }
    }

    #[test]
    fn a_printer_from_another_device_is_never_the_hub_itself() {
        for ok in ["192.0.2.10", "192.0.2.10:7125", "printer.local", "printer.local:7125", "[fd00::5]:7125", "fd00::5"] {
            assert!(device_address_ok(ok), "{ok}");
        }
        for bad in ["", "localhost", "LOCALHOST.:80", "a.localhost", "127.0.0.1", "127.0.0.1:7130", "127.1", "2130706433", "0x7f.1", "0.0.0.0", "::1", "[::1]:80", "[::ffff:127.0.0.1]:80", "169.254.169.254", "224.0.0.251", "x@127.0.0.1", "printer.local/admin", "a b"] {
            assert!(!device_address_ok(bad), "{bad}");
        }
        let (_dir, state) = test_app();
        let phone = json!({ "id": "p", "name": "Phone", "kind": "phone" });
        let printer = |host: &str| json!({ "id": "desk", "nickname": "Desk A1", "brand": "Bambu Lab", "model": "A1", "scrying": { "kind": "moonraker", "host": host } });
        let save = |dev: Option<&Value>, r: Value, old: Option<&Value>| {
            let mut a = json!({ "kind": "companion", "record": r, "path": old.map(|o| o["path"].clone()), "version": old.map(|o| o["version"].clone()) });
            if let Some(d) = dev {
                a["_device"] = d.clone();
            }
            dispatch(&state, "save_record", a)
        };
        let first = save(Some(&phone), printer("192.0.2.10"), None).unwrap();
        assert!(save(Some(&phone), printer("127.0.0.1:7130"), Some(&first)).unwrap_err().contains("address"));
        // The Hub's own computer may, and a phone can still change the rest of that printer.
        let own = save(None, printer("127.0.0.1:7125"), Some(&first)).unwrap();
        let mut named = printer("127.0.0.1:7125");
        named["nickname"] = json!("Desk");
        assert_eq!(save(Some(&phone), named, Some(&own)).unwrap()["record"]["nickname"], "Desk");
    }

    #[test]
    fn wall_screens_and_slicers_see_shared_settings_only() {
        let (_dir, state) = test_app();
        for id in ["stash", "sensors"] {
            dispatch(&state, "save_record", json!({ "kind": "setting", "record": { "id": id } })).unwrap();
        }
        let ids = |dev: Value| -> Vec<String> {
            let r = dispatch(&state, "list_records", json!({ "kind": "setting", "_device": dev })).unwrap();
            r["records"].as_array().unwrap().iter().map(|x| x["record"]["id"].as_str().unwrap().to_string()).collect()
        };
        for kind in ["viewer", "slicer"] {
            assert_eq!(ids(json!({ "id": "x", "name": "x", "kind": kind })), ["stash"], "{kind}");
        }
        assert!(ids(json!({ "id": "x", "name": "x", "kind": "computer" })).contains(&"sensors".to_string()));
    }

    #[test]
    fn settings_that_cannot_be_read_are_kept() {
        let (dir, state) = test_app();
        let path = dir.path().join("settings.json");
        assert!(read_settings(&path).library_path.is_none(), "no file yet");
        let kept = Settings { library_path: Some("somewhere".into()), device_id: "d1".into(), ..Default::default() };
        save_settings(&state, &kept).unwrap();
        assert_eq!(read_settings(&path).library_path.as_deref(), Some("somewhere"));
        assert!(!dir.path().join("settings.json.tmp").exists());

        std::fs::write(&path, "{ \"library_path\": \"some").unwrap();
        assert!(read_settings(&path).library_path.is_none());
        assert_eq!(std::fs::read_to_string(dir.path().join("settings.json.unreadable")).unwrap(), "{ \"library_path\": \"some");
    }

    #[test]
    fn the_hub_waits_for_a_library_on_a_drive_that_is_not_there_yet() {
        let (dir, state) = test_app();
        let share = dir.path().join("share");
        std::fs::create_dir_all(&share).unwrap();
        let path = share.to_string_lossy().into_owned();
        let id = open_library(&path, &state.index_dir).unwrap().info.id;
        let away = dir.path().join("away");
        std::fs::rename(&share, &away).unwrap();
        let start = || {
            *state.library.write().unwrap() = None;
            let mut s = state.settings.lock().unwrap();
            s.library_path = Some(path.clone());
            s.hub_enabled = true;
        };
        start();
        let turn = std::cell::Cell::new(0);
        let there = wait_for_library(&state, || {
            turn.set(turn.get() + 1);
            assert!(state.hub_error.lock().unwrap().as_deref().unwrap().contains("starts by itself"));
            match turn.get() {
                // The drive's place is there first, still empty: no new library in it.
                1 => std::fs::create_dir(&share).unwrap(),
                2 => {
                    assert_eq!(std::fs::read_dir(&share).unwrap().count(), 0);
                    std::fs::remove_dir(&share).unwrap();
                    std::fs::rename(&away, &share).unwrap();
                }
                n => panic!("still waiting after {n} turns"),
            }
        });
        assert!(there);
        assert_eq!(state.library.read().unwrap().as_ref().unwrap().info.id, id);

        // Turned off while waiting.
        std::fs::rename(&share, &away).unwrap();
        start();
        assert!(!wait_for_library(&state, || state.settings.lock().unwrap().hub_enabled = false));
    }

    #[test]
    fn devices_change_only_the_settings_that_are_theirs() {
        let (_dir, state) = test_app();
        for (id, extra) in [("hub", json!({ "host_name": "Desk A1" })), ("notifications", json!({})), ("labels", json!({ "address": "workshop.local" })), ("stash", json!({ "inventory": "spools" }))] {
            let mut r = extra;
            r["id"] = json!(id);
            dispatch(&state, "save_record", json!({ "kind": "setting", "record": r })).unwrap();
        }
        let get = |id: &str| {
            let all = dispatch(&state, "list_records", json!({ "kind": "setting" })).unwrap();
            all["records"].as_array().unwrap().iter().find(|r| r["record"]["id"] == id).cloned().unwrap()
        };
        for kind in [Value::Null, json!("computer")] {
            let dev = json!({ "id": "p1", "name": "Desk B2", "kind": kind });
            let save = |k: &str, record: Value, path: Option<&str>, version: Value| dispatch(&state, "save_record", json!({ "_device": dev, "kind": k, "record": record, "path": path, "version": version }));
            for id in ["hub", "Hub", "notifications", "network", "sensors", "models", "familiar-x", "new-one", ""] {
                assert!(save("setting", json!({ "id": id }), None, Value::Null).unwrap_err().contains("runs the Hub"), "{id}");
            }
            // Another id, kind or spelling doesn't get around it.
            let v = get("hub")["version"].clone();
            for (k, id, path) in [("setting", "stash", "settings/hub.json"), ("label", "abcdef", "settings/hub.json"), ("setting", "hub", "Settings/hub.json"), ("place", "stash", "SETTINGS/stash.json")] {
                assert!(save(k, json!({ "id": id, "name": "x" }), Some(path), v.clone()).is_err(), "{k} {id} {path}");
            }
            let many = dispatch(&state, "save_records", json!({ "_device": dev, "items": [{ "kind": "setting", "record": { "id": "hub" } }] })).unwrap();
            assert!(many[0]["error"].as_str().unwrap().contains("runs the Hub"));
            assert!(dispatch(&state, "delete_record", json!({ "_device": dev, "path": "settings/hub.json", "version": v })).unwrap_err().contains("runs the Hub"));
            assert_eq!(get("hub")["record"]["host_name"], "Desk A1");

            // What is theirs still works, without the labels' address.
            let s = get("stash");
            save("setting", json!({ "id": "stash", "inventory": "colors" }), s["path"].as_str(), s["version"].clone()).unwrap();
            assert_eq!(get("stash")["record"]["inventory"], "colors");
            let l = get("labels");
            save("setting", json!({ "id": "labels", "address": "elsewhere.local", "layout": "a" }), l["path"].as_str(), l["version"].clone()).unwrap();
            assert_eq!((&get("labels")["record"]["address"], &get("labels")["record"]["layout"]), (&json!("workshop.local"), &json!("a")));
        }
    }

    #[test]
    fn phone_cannot_enable_or_overwrite_phone_media_delete() {
        let (_dir, state) = test_app();
        let phone = json!({ "id": "p1", "name": "iPhone", "kind": null });

        // Phone tries save_record on camera-watch setting -> phone_media_delete stays false.
        dispatch(
            &state,
            "save_record",
            json!({
                "_device": phone,
                "kind": "setting",
                "record": { "id": "camera-watch", "phone_media_delete": true }
            }),
        )
        .unwrap();
        assert!(!watching::load_settings(&state).unwrap().0.phone_media_delete);

        // Phone tries save_records batch -> phone_media_delete stays false.
        let rec = watching::load_settings(&state).unwrap().1.unwrap();
        dispatch(
            &state,
            "save_records",
            json!({
                "_device": phone,
                "items": [{
                    "kind": "setting",
                    "path": rec.path,
                    "version": rec.version,
                    "record": { "id": "camera-watch", "phone_media_delete": true }
                }]
            }),
        )
        .unwrap();
        assert!(!watching::load_settings(&state).unwrap().0.phone_media_delete);

        // Phone tries watch_settings -> phone_media_delete stays false.
        dispatch(
            &state,
            "watch_settings",
            json!({
                "_device": phone,
                "args": { "phone_media_delete": true }
            }),
        )
        .unwrap();
        assert!(!watching::load_settings(&state).unwrap().0.phone_media_delete);

        // Phone tries delete_record on settings/camera-watch.json -> rejected.
        let rec = watching::load_settings(&state).unwrap().1.unwrap();
        let del_err = dispatch(
            &state,
            "delete_record",
            json!({
                "_device": phone,
                "path": rec.path,
                "version": rec.version
            }),
        )
        .unwrap_err();
        assert!(del_err.to_lowercase().contains("camera watch"), "{del_err}");

        // Owner (no _device) can enable phone_media_delete via watch_settings.
        dispatch(
            &state,
            "watch_settings",
            json!({ "args": { "phone_media_delete": true } }),
        )
        .unwrap();
        assert!(watching::load_settings(&state).unwrap().0.phone_media_delete);

        // Phone cannot overwrite it back to false via save_record (even with a different id or kind) or watch_settings.
        let rec = watching::load_settings(&state).unwrap().1.unwrap();
        let _ = dispatch(
            &state,
            "save_record",
            json!({
                "_device": phone,
                "kind": "print",
                "path": rec.path,
                "version": rec.version,
                "record": { "id": "camera-watch", "companion": "c1", "status": "completed", "start": "2026-12-23T00:00:00Z", "phone_media_delete": false }
            }),
        );
        assert!(watching::load_settings(&state).unwrap().0.phone_media_delete);

        let rec = watching::load_settings(&state).unwrap().1.unwrap();
        let err_other = dispatch(
            &state,
            "save_record",
            json!({
                "_device": phone,
                "kind": "setting",
                "path": rec.path,
                "version": rec.version,
                "record": { "id": "other-id", "phone_media_delete": false }
            }),
        )
        .unwrap_err();
        assert!(err_other.to_lowercase().contains("camera watch"), "{err_other}");
        assert!(watching::load_settings(&state).unwrap().0.phone_media_delete);

        let rec = watching::load_settings(&state).unwrap().1.unwrap();
        dispatch(
            &state,
            "save_record",
            json!({
                "_device": phone,
                "kind": "setting",
                "path": rec.path,
                "version": rec.version,
                "record": { "id": "camera-watch", "phone_media_delete": false }
            }),
        )
        .unwrap();
        assert!(watching::load_settings(&state).unwrap().0.phone_media_delete);

        dispatch(
            &state,
            "watch_settings",
            json!({
                "_device": phone,
                "args": { "phone_media_delete": false }
            }),
        )
        .unwrap();
        assert!(watching::load_settings(&state).unwrap().0.phone_media_delete);
    }
}
