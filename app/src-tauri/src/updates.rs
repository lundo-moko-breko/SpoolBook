//! New versions of SpoolBook: looks for one, says so, and installs it when asked.
//!
//! What keeps a bad download out (docs/UPDATES.md has the whole picture):
//! - Every download must carry a signature made with SpoolBook's update key, whose
//!   public half is built into this app. The private half is never on GitHub.
//! - The signature names the version it was made for (`requireSignedVersion`), so
//!   an old release can't be passed off as a new one, and only newer ones install.
//! - Downloads come only from SpoolBook's own GitHub releases, over HTTPS.
//! - Nothing installs without a click, or while a printer or slicer is busy.
//!
//! Only this app's own window can call these commands: they aren't served by the
//! Hub, and the updater plugin's own commands aren't allowed in `capabilities/`.

use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use spoolbook_core::library::now_rfc3339;
use std::sync::Arc;

use tauri::utils::config::BundleType;
use tauri::{AppHandle, Manager};
use tauri_plugin_updater::{Error as UpdaterError, Update, UpdaterExt};

use crate::{save_settings, AppState};

const DOWNLOADS: &str = "https://github.com/lundo-moko-breko/SpoolBook/releases/download/";
/// Written when someone sets up SpoolBook's apt repository.
const APT_SOURCE: &str = "/etc/apt/sources.list.d/spoolbook.sources";
const CHECK_EVERY: Duration = Duration::from_secs(24 * 60 * 60);
/// After a check that didn't get through (offline, say).
const RETRY_AFTER: Duration = Duration::from_secs(60 * 60);
/// A stuck download gives up in the end.
const DOWNLOAD_LIMIT: Duration = Duration::from_secs(30 * 60);
const FIRST_CHECK: Duration = Duration::from_secs(20);

/// Stored under `Settings.updates` in this computer's local `settings.json`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct UpdateSettings {
    /// Look for a new version once a day.
    #[serde(default = "yes")]
    pub(crate) auto: bool,
    /// The version you chose to skip.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) skipped: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) last_checked: Option<String>,
}

fn yes() -> bool {
    true
}

impl Default for UpdateSettings {
    fn default() -> Self {
        Self { auto: true, skipped: None, last_checked: None }
    }
}

/// How this copy of SpoolBook gets a new version.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Way {
    /// It downloads and installs it itself.
    Itself,
    /// Installed as a Linux package, so the system's package manager does it.
    Package,
    /// Built by hand or unpacked: download it from the website.
    Manual,
}

fn way(bundle: Option<BundleType>) -> Way {
    match bundle {
        // A build run straight from the source tree is no .app, whatever it says.
        Some(BundleType::App) if cfg!(debug_assertions) => Way::Manual,
        Some(BundleType::App | BundleType::AppImage | BundleType::Msi | BundleType::Nsis) => Way::Itself,
        Some(BundleType::Deb | BundleType::Rpm | BundleType::Pacman) => Way::Package,
        _ => Way::Manual,
    }
}

fn this_way() -> Way {
    way(tauri::utils::platform::bundle_type())
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct NewVersion {
    pub version: String,
    /// What changed, as Markdown.
    pub notes: String,
    pub date: Option<String>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Phase {
    #[default]
    Idle,
    Checking,
    Downloading,
    Installing,
}

#[derive(Default)]
struct Now {
    phase: Phase,
    found: Option<(NewVersion, Update)>,
    downloaded: u64,
    total: Option<u64>,
    /// Why the last check or install you asked for didn't work.
    error: Option<String>,
}

fn now() -> &'static Mutex<Now> {
    static NOW: OnceLock<Mutex<Now>> = OnceLock::new();
    NOW.get_or_init(Default::default)
}

#[derive(Debug, Clone, Serialize)]
pub struct UpdateStatus {
    current: String,
    way: Way,
    /// Linux packages: SpoolBook's apt repository is set up on this computer.
    apt: bool,
    auto: bool,
    last_checked: Option<String>,
    phase: Phase,
    available: Option<NewVersion>,
    /// You chose to skip the version in `available`.
    skipped: bool,
    downloaded: u64,
    total: Option<u64>,
    error: Option<String>,
}

fn status(app: &AppHandle) -> UpdateStatus {
    let settings = app.state::<Arc<AppState>>().settings.lock().unwrap().updates.clone();
    let n = now().lock().unwrap();
    let available = n.found.as_ref().map(|(v, _)| v.clone());
    UpdateStatus {
        current: app.package_info().version.to_string(),
        way: this_way(),
        apt: this_way() == Way::Package && std::path::Path::new(APT_SOURCE).exists(),
        auto: settings.auto,
        last_checked: settings.last_checked,
        phase: n.phase,
        skipped: available.as_ref().is_some_and(|v| settings.skipped.as_deref() == Some(&v.version)),
        available,
        downloaded: n.downloaded,
        total: n.total,
        error: n.error.clone(),
    }
}

fn change_settings(app: &AppHandle, f: impl FnOnce(&mut UpdateSettings)) -> Result<(), String> {
    let state = app.state::<Arc<AppState>>();
    let mut s = state.settings.lock().unwrap();
    f(&mut s.updates);
    save_settings(&state, &s)
}

/// What a problem means for the person, without the internals.
fn plain(e: &UpdaterError) -> String {
    match e {
        UpdaterError::Minisign(_)
        | UpdaterError::Base64(_)
        | UpdaterError::SignatureUtf8(_)
        | UpdaterError::MissingSignedVersion
        | UpdaterError::SignedVersionMismatch { .. } => {
            "The download isn't signed by SpoolBook or was changed on the way, so it was thrown away. Nothing was installed.".into()
        }
        UpdaterError::Reqwest(_) | UpdaterError::Network(_) => "Couldn't reach GitHub. Check your internet connection and try again.".into(),
        UpdaterError::ReleaseNotFound => "Couldn't read the list of versions on GitHub. Try again later.".into(),
        UpdaterError::TargetNotFound(_) | UpdaterError::TargetsNotFound(_) => "The new version has no download for this kind of computer yet. Try again later.".into(),
        UpdaterError::TempDirNotOnSameMountPoint => "SpoolBook can't replace itself where it is now. Move it to Applications, open it from there, and try again.".into(),
        UpdaterError::PreviousAppNotRestored(at) => format!("The update couldn't be put in place. Your previous SpoolBook is at {}.", at.display()),
        UpdaterError::Io(e) if matches!(e.kind(), std::io::ErrorKind::PermissionDenied | std::io::ErrorKind::ReadOnlyFilesystem) => {
            "SpoolBook isn't allowed to replace itself where it is now. If you opened it from the disk image, move it to Applications first.".into()
        }
        other => format!("The update didn't work: {other}"),
    }
}

/// Only SpoolBook's own release files for that very version.
fn from_our_releases(url: &str, version: &str) -> bool {
    url.strip_prefix(DOWNLOADS)
        .and_then(|rest| rest.strip_prefix(&format!("v{version}/")))
        .is_some_and(|file| !file.is_empty() && !file.contains(['/', '\\', '?', '#', '%']))
}

async fn look(app: &AppHandle) -> Result<Option<(NewVersion, Update)>, String> {
    let handle = app.clone();
    // Windows quits as soon as its installer starts, without the usual goodbye.
    let mut b = app.updater_builder().timeout(Duration::from_secs(30)).on_before_exit(move || {
        let state = handle.state::<Arc<AppState>>();
        crate::keep_awake::release(&state);
        crate::ble::stop(&state);
    });
    if this_way() != Way::Itself {
        // Only the version and notes are used, so any download will do as the target.
        b = b.target(if cfg!(windows) {
            "windows-x86_64-nsis"
        } else if cfg!(target_os = "macos") {
            "darwin-aarch64"
        } else {
            "linux-x86_64-appimage"
        });
    }
    let found = b.build().map_err(|e| plain(&e))?.check().await.map_err(|e| plain(&e))?;
    Ok(found.map(|mut u| {
        u.timeout = Some(DOWNLOAD_LIMIT);
        let v = NewVersion {
            version: u.version.clone(),
            notes: u.body.clone().unwrap_or_default(),
            date: u.raw_json.get("pub_date").and_then(|d| d.as_str()).map(str::to_string),
        };
        (v, u)
    }))
}

/// Looks for a new version. Says why it failed only when someone asked.
async fn check(app: &AppHandle, asked: bool) -> bool {
    {
        let mut n = now().lock().unwrap();
        if n.phase != Phase::Idle {
            return true;
        }
        n.phase = Phase::Checking;
        if asked {
            n.error = None;
        }
    }
    let got = look(app).await;
    if got.is_ok() {
        let _ = change_settings(app, |s| s.last_checked = Some(now_rfc3339()));
    }
    let mut n = now().lock().unwrap();
    n.phase = Phase::Idle;
    match got {
        Ok(found) => {
            n.found = found;
            true
        }
        Err(e) => {
            if asked {
                n.error = Some(e);
            } else {
                eprintln!("update check: {e}");
            }
            false
        }
    }
}

/// Looks shortly after opening, then once a day, unless it's turned off.
pub(crate) fn start(app: AppHandle) {
    if cfg!(debug_assertions) {
        return;
    }
    std::thread::spawn(move || {
        std::thread::sleep(FIRST_CHECK);
        let mut next = Instant::now();
        loop {
            let auto = app.state::<Arc<AppState>>().settings.lock().unwrap().updates.auto;
            if auto && Instant::now() >= next {
                let ok = tauri::async_runtime::block_on(check(&app, false));
                next = Instant::now() + if ok { CHECK_EVERY } else { RETRY_AFTER };
            }
            std::thread::sleep(Duration::from_secs(60));
        }
    });
}

/// Why now is a bad time to restart, from what the printers and jobs are doing.
fn busy_because(printers: &[(String, bool, String)], slicing: bool, video: bool) -> Option<String> {
    let mut names: Vec<&str> = printers.iter().filter(|(_, online, state)| *online && matches!(state.as_str(), "printing" | "paused")).map(|(n, _, _)| n.as_str()).collect();
    if let Some(last) = names.pop() {
        let (who, verb) = if names.is_empty() { (last.to_string(), "is") } else { (format!("{} and {last}", names.join(", ")), "are") };
        return Some(format!("{who} {verb} in the middle of a print. Update when it's done, so the camera watch and timelapse aren't cut off."));
    }
    if slicing {
        return Some("A model is being sliced. Update when it's done.".into());
    }
    video.then(|| "A timelapse video is being made. Update when it's done.".into())
}

/// Reads the printers, so it can take a few seconds.
fn busy(app: &AppHandle) -> Option<String> {
    let state = app.state::<Arc<AppState>>();
    let printers: Vec<_> = crate::scrying::live_now(&state).unwrap_or_default().into_iter().map(|e| (e.nickname, e.live.online, e.live.state)).collect();
    busy_because(&printers, crate::slicing::current().is_some(), crate::timelapse_export::any_running())
}

async fn not_busy(app: &AppHandle) -> Result<(), String> {
    let app = app.clone();
    match tauri::async_runtime::spawn_blocking(move || busy(&app)).await {
        Ok(None) => Ok(()),
        Ok(Some(why)) => Err(why),
        Err(e) => Err(format!("Couldn't check the printers: {e}")),
    }
}

async fn install(app: &AppHandle, update: &Update) -> Result<(), String> {
    not_busy(app).await?;
    // `download` checks the signature and the version it was made for.
    let bytes = update
        .download(
            |got, total| {
                let mut n = now().lock().unwrap();
                n.downloaded += got as u64;
                n.total = total;
            },
            || {},
        )
        .await
        .map_err(|e| plain(&e))?;
    // A print may have started during the download.
    not_busy(app).await?;
    now().lock().unwrap().phase = Phase::Installing;
    // Checks the signature again. On Windows this starts the installer and quits.
    let update = update.clone();
    let state = app.state::<std::sync::Arc<crate::AppState>>();
    crate::background::show_next_start(&state, true);
    let done = tauri::async_runtime::spawn_blocking(move || update.install(bytes)).await.map_err(|e| e.to_string()).and_then(|r| r.map_err(|e| plain(&e)));
    if done.is_err() {
        crate::background::show_next_start(&state, false);
    }
    done
}

#[tauri::command]
pub fn update_status(app: AppHandle) -> UpdateStatus {
    status(&app)
}

#[tauri::command]
pub async fn update_check(app: AppHandle) -> UpdateStatus {
    check(&app, true).await;
    status(&app)
}

/// Turns the daily check on or off, or skips a version (an empty one skips none).
#[tauri::command]
pub fn update_set(app: AppHandle, auto: Option<bool>, skip: Option<String>) -> Result<UpdateStatus, String> {
    change_settings(&app, |s| {
        if let Some(on) = auto {
            s.auto = on;
        }
        if let Some(v) = skip {
            s.skipped = Some(v).filter(|v| !v.is_empty());
        }
    })?;
    Ok(status(&app))
}

/// Downloads, checks and installs the version you were shown, then restarts.
#[tauri::command]
pub async fn update_install(app: AppHandle, version: String) -> Result<(), String> {
    if this_way() != Way::Itself {
        return Err("This copy of SpoolBook doesn't update itself.".into());
    }
    let update = {
        let mut n = now().lock().unwrap();
        if n.phase != Phase::Idle {
            return Err("SpoolBook is already looking for or installing a new version.".into());
        }
        let update = n.found.as_ref().filter(|(v, _)| v.version == version).map(|(_, u)| u.clone()).ok_or("That version isn't the newest any more. Check again.")?;
        if !from_our_releases(update.download_url.as_str(), &update.version) {
            return Err("The new version's download isn't on SpoolBook's own GitHub page, so it wasn't used. Nothing was installed.".into());
        }
        n.phase = Phase::Downloading;
        n.downloaded = 0;
        n.total = None;
        n.error = None;
        update
    };
    let done = install(&app, &update).await;
    if let Err(e) = done {
        let mut n = now().lock().unwrap();
        n.phase = Phase::Idle;
        n.error = Some(e.clone());
        return Err(e);
    }
    app.request_restart();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn older_settings_check_by_default_and_choices_are_kept() {
        let old: crate::Settings = serde_json::from_str(r#"{"library_path":null,"device_id":"d"}"#).unwrap();
        assert_eq!(old.updates, UpdateSettings::default());
        assert!(old.updates.auto);
        let off = UpdateSettings { auto: false, skipped: Some("0.5.0".into()), last_checked: None };
        assert_eq!(serde_json::from_str::<UpdateSettings>(&serde_json::to_string(&off).unwrap()).unwrap(), off);
    }

    #[test]
    fn linux_packages_are_left_to_the_package_manager() {
        assert_eq!(way(Some(BundleType::Deb)), Way::Package);
        assert_eq!(way(Some(BundleType::AppImage)), Way::Itself);
        assert_eq!(way(Some(BundleType::Nsis)), Way::Itself);
        assert_eq!(way(None), Way::Manual);
    }

    #[test]
    fn only_our_own_release_files_are_downloaded() {
        let ok = format!("{DOWNLOADS}v0.5.0/SpoolBook_0.5.0_x64-setup.exe");
        assert!(from_our_releases(&ok, "0.5.0"));
        assert!(!from_our_releases(&ok, "0.6.0"));
        for bad in [
            "https://example.com/SpoolBook_0.5.0_x64-setup.exe",
            "http://github.com/lundo-moko-breko/SpoolBook/releases/download/v0.5.0/a.exe",
            "https://github.com/someone/SpoolBook/releases/download/v0.5.0/a.exe",
            "https://github.com/lundo-moko-breko/SpoolBook/releases/download/v0.5.0/../../../../../x/a.exe",
            "https://github.com/lundo-moko-breko/SpoolBook/releases/download/v0.5.0/",
        ] {
            assert!(!from_our_releases(bad, "0.5.0"), "{bad}");
        }
    }

    #[test]
    fn waits_for_prints_and_jobs() {
        let p = |n: &str, online: bool, s: &str| (n.to_string(), online, s.to_string());
        assert_eq!(busy_because(&[p("A", true, "ready"), p("B", true, "complete"), p("C", false, "printing")], false, false), None);
        assert!(busy_because(&[p("Big Max", true, "printing")], false, false).unwrap().starts_with("Big Max is in the middle"));
        assert!(busy_because(&[p("A", true, "printing"), p("B", true, "paused"), p("C", true, "printing")], true, false).unwrap().starts_with("A, B and C are in the middle"));
        assert!(busy_because(&[], true, false).unwrap().contains("sliced"));
        assert!(busy_because(&[], false, true).unwrap().contains("video"));
    }

    /// The updater's safety settings, which nothing else would notice missing.
    #[test]
    fn the_app_is_set_to_refuse_unsigned_downloads() {
        let conf: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let u = &conf["plugins"]["updater"];
        assert_eq!(u["requireSignedVersion"], true);
        assert_eq!(u["endpoints"], serde_json::json!([format!("{DOWNLOADS}updates/latest.json")]));
        for k in ["allowDowngrades", "dangerousInsecureTransportProtocol", "dangerousAcceptInvalidCerts", "dangerousAcceptInvalidHostnames"] {
            assert!(u.get(k).is_none(), "{k}");
        }
        use base64::Engine;
        let key = base64::engine::general_purpose::STANDARD.decode(u["pubkey"].as_str().unwrap()).unwrap();
        assert!(String::from_utf8(key).unwrap().starts_with("untrusted comment: minisign public key"));
        assert!(!include_str!("../capabilities/default.json").contains("updater:"));
    }
}
