//! "Keep the Hub running": SpoolBook stays on without its window, and starts
//! that way when the person signs in to the computer.
//!
//! It is the same program all the time, not a second one beside the app: with
//! two, each would keep its own copy of the settings and undo the other's
//! changes. (`--service` is for a computer that never opens the window.)
//!
//! On a Mac, a file in ~/Library/LaunchAgents both starts it and says that it
//! is switched on. The other systems follow.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde::Serialize;
use tauri::{AppHandle, State};

use crate::host::Host;
use crate::{AppState, CmdResult};

const LABEL: &str = "app.spoolbook.hub";
const HIDDEN: &str = "--background";
/// Left by an update, so the new version comes back with its window.
const SHOW: &str = "show-window";

#[derive(Debug, Default, Serialize)]
pub(crate) struct BackgroundHub {
    supported: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    why_not: Option<&'static str>,
    installed: bool,
    running: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    waiting: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    version: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    log: Option<String>,
}

// ---- the file that starts it -----------------------------------------------

fn home() -> Option<PathBuf> {
    std::env::var_os("HOME").map(PathBuf::from).filter(|h| h.is_absolute())
}

fn agent_file(home: &Path) -> PathBuf {
    home.join("Library/LaunchAgents").join(format!("{LABEL}.plist"))
}

fn log_file(home: &Path) -> PathBuf {
    home.join("Library/Logs/SpoolBook/hub.log")
}

/// Why this copy of the program can't be started at sign-in.
fn why_not(exe: &Path) -> Option<&'static str> {
    let p = exe.to_string_lossy();
    if p.starts_with("/Volumes/") || p.contains("/AppTranslocation/") {
        return Some("This copy of SpoolBook runs from a disk image. Move it to Applications first.");
    }
    (!p.contains(".app/Contents/MacOS/")).then_some("Only the installed app can do this.")
}

fn xml(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
}

/// Starts it at sign-in, and again after a crash, but not after it was quit.
fn plist(exe: &str, log: &str) -> String {
    let (exe, log) = (xml(exe), xml(log));
    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>Label</key><string>{LABEL}</string>
	<key>ProgramArguments</key>
	<array><string>{exe}</string><string>{HIDDEN}</string></array>
	<key>RunAtLoad</key><true/>
	<key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
	<key>ThrottleInterval</key><integer>30</integer>
	<key>ProcessType</key><string>Interactive</string>
	<key>LimitLoadToSessionType</key><string>Aqua</string>
	<key>StandardOutPath</key><string>{log}</string>
	<key>StandardErrorPath</key><string>{log}</string>
</dict>
</plist>
"#
    )
}

/// Written beside its place first, so a half-written file never counts.
fn install_at(home: &Path, exe: &Path) -> std::io::Result<()> {
    let (file, log) = (agent_file(home), log_file(home));
    let text = plist(&exe.to_string_lossy(), &log.to_string_lossy());
    if std::fs::read_to_string(&file).is_ok_and(|t| t == text) {
        return Ok(());
    }
    for dir in [file.parent(), log.parent()].into_iter().flatten() {
        std::fs::create_dir_all(dir)?;
    }
    let part = file.with_extension("part");
    std::fs::write(&part, text)?;
    std::fs::rename(&part, &file)
}

/// The system reads the file at the next sign-in. Told to forget it now, it
/// would stop this program when it was the one that started it.
fn remove_at(home: &Path) -> std::io::Result<()> {
    match std::fs::remove_file(agent_file(home)) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e),
        _ => Ok(()),
    }
}

fn installed() -> bool {
    cfg!(target_os = "macos") && home().is_some_and(|h| agent_file(&h).is_file())
}

/// Whether closing the window leaves SpoolBook on: set up, and there is a Hub
/// to keep. Off for a computer that joined another Hub.
pub(crate) fn stays(state: &AppState) -> bool {
    let hub = {
        let s = state.settings.lock().unwrap();
        s.hub_enabled && s.joined_hub.is_none()
    };
    hub && installed()
}

/// The app may have been moved since: start the one that is running now.
pub(crate) fn refresh() {
    if let (true, Some(home), Ok(exe)) = (installed(), home(), std::env::current_exe()) {
        if why_not(&exe).is_none() {
            let _ = install_at(&home, &exe);
        }
    }
}

// ---- with and without the window -------------------------------------------

/// Started at sign-in, so without a window.
pub(crate) fn asked(config_dir: &Path) -> bool {
    let show = std::fs::remove_file(config_dir.join(SHOW)).is_ok();
    !show && std::env::args().skip(1).any(|a| a == HIDDEN)
}

/// The next start shows the window, however this one was started.
pub(crate) fn show_next_start(state: &AppState) {
    if let Some(dir) = state.settings_path.parent() {
        let _ = std::fs::write(dir.join(SHOW), b"");
    }
}

/// No window: out of the Dock, and not slowed down by the system.
pub(crate) fn hide(_app: &AppHandle) {
    #[cfg(target_os = "macos")]
    {
        let _ = _app.set_activation_policy(tauri::ActivationPolicy::Accessory);
        stay_awake_enough();
    }
}

/// Brings the window back, or to the front.
#[cfg(target_os = "macos")]
pub(crate) fn show(app: &AppHandle) {
    use tauri::Manager;
    let _ = app.set_activation_policy(tauri::ActivationPolicy::Regular);
    if app.get_webview_window("main").is_none() {
        if let Err(e) = crate::links::build_main_window(app) {
            eprintln!("The window didn't open: {e}");
            return;
        }
        if let Ok(dir) = app.path().app_config_dir() {
            crate::window_state::ensure_main_on_screen(app, &dir);
        }
    }
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

/// macOS slows down programs nobody sees ("App Nap"), and the Hub and the
/// camera watch would answer late. The computer may still go to sleep.
#[cfg(target_os = "macos")]
fn stay_awake_enough() {
    use objc2_foundation::{NSActivityOptions, NSProcessInfo, NSString};
    static ONCE: std::sync::Once = std::sync::Once::new();
    ONCE.call_once(|| {
        let why = NSString::from_str("SpoolBook's Hub is running");
        let activity = NSProcessInfo::processInfo().beginActivityWithOptions_reason(NSActivityOptions::UserInitiatedAllowingIdleSystemSleep, &why);
        // For as long as the program runs.
        std::mem::forget(activity);
    });
}

/// The usual menu, except that Quit leaves the Hub on when it should stay.
#[cfg(target_os = "macos")]
pub(crate) fn menu(app: &AppHandle) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    use tauri::menu::{Menu, MenuItem};
    let menu = Menu::default(app)?;
    if let Some(first) = menu.items()?.first().and_then(|i| i.as_submenu().cloned()) {
        if let Some(quit) = first.items()?.last().and_then(|i| i.as_predefined_menuitem().cloned()) {
            first.remove(&quit)?;
        }
        first.append(&MenuItem::with_id(app, "quit", "Quit SpoolBook", true, Some("Cmd+Q"))?)?;
        first.append(&MenuItem::with_id(app, "quit-all", "Quit and Stop the Hub", true, Some("Alt+Cmd+Q"))?)?;
    }
    Ok(menu)
}

#[cfg(target_os = "macos")]
pub(crate) fn on_menu(app: &AppHandle, id: &str) {
    use tauri::Manager;
    match id {
        "quit" => match app.get_webview_window("main").filter(|_| stays(&app.state::<Arc<AppState>>())) {
            // Closing the last window is what leaves it on without one.
            Some(w) => {
                let _ = w.close();
            }
            None => app.exit(0),
        },
        "quit-all" => app.exit(0),
        _ => {}
    }
}

// ---- commands --------------------------------------------------------------

fn status(state: &AppState) -> BackgroundHub {
    if !cfg!(target_os = "macos") {
        return BackgroundHub::default();
    }
    let on = installed();
    // One that is set up can always be removed.
    let why_not = match std::env::current_exe() {
        Ok(exe) if !on => why_not(&exe),
        _ => None,
    };
    if why_not.is_some() {
        return BackgroundHub { why_not, ..Default::default() };
    }
    let running = state.hub.lock().unwrap().is_some();
    let waiting = (state.hub_stage.lock().unwrap().as_deref() == Some("keychain")).then_some("keychain");
    let error = (on && !running && waiting.is_none()).then(|| {
        let e = state.hub_error.lock().unwrap().clone();
        e.unwrap_or_else(|| "The Hub is turned off.".into())
    });
    BackgroundHub {
        supported: true,
        why_not: None,
        installed: on,
        running: on && running,
        waiting: waiting.filter(|_| on),
        version: (on && running).then_some(env!("CARGO_PKG_VERSION")),
        error,
        log: home().map(|h| log_file(&h)).filter(|l| on && l.is_file()).map(|l| l.to_string_lossy().into_owned()),
    }
}

#[tauri::command]
pub(crate) fn background_hub_status(state: State<'_, Arc<AppState>>) -> BackgroundHub {
    status(&state)
}

/// Turns the Hub on if it is off, then sets this up.
#[tauri::command]
pub(crate) async fn background_hub_install(host: State<'_, Host>) -> CmdResult<BackgroundHub> {
    if !cfg!(target_os = "macos") {
        return Err("SpoolBook can't do this on this system yet.".into());
    }
    let exe = std::env::current_exe().map_err(crate::err)?;
    if let Some(why) = why_not(&exe) {
        return Err(why.into());
    }
    let home = home().ok_or("This computer has no home folder for you.")?;
    crate::set_hub(&host, true, false).await?;
    install_at(&home, &exe).map_err(|e| format!("Couldn't set SpoolBook up to start when you sign in: {e}"))?;
    Ok(status(host.state()))
}

#[tauri::command]
pub(crate) async fn background_hub_restart(host: State<'_, Host>) -> CmdResult<BackgroundHub> {
    let stopped = host.state().hub.lock().unwrap().take();
    if let Some(h) = stopped {
        h.stop();
    }
    crate::set_hub(&host, true, false).await?;
    Ok(status(host.state()))
}

/// The Hub itself stays on while SpoolBook is open.
#[tauri::command]
pub(crate) fn background_hub_remove(state: State<'_, Arc<AppState>>) -> CmdResult<BackgroundHub> {
    if let Some(home) = home() {
        remove_at(&home).map_err(crate::err)?;
    }
    Ok(status(&state))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_an_installed_app_can_start_at_sign_in() {
        assert!(why_not(Path::new("/Applications/SpoolBook.app/Contents/MacOS/spoolbook-app")).is_none());
        for bad in [
            "/Volumes/SpoolBook/SpoolBook.app/Contents/MacOS/spoolbook-app",
            "/private/var/folders/x/T/AppTranslocation/1/d/SpoolBook.app/Contents/MacOS/spoolbook-app",
            "/home/sam/SpoolBook/target/debug/spoolbook-app",
        ] {
            assert!(why_not(Path::new(bad)).is_some(), "{bad}");
        }
    }

    #[test]
    fn sets_up_replaces_and_removes_its_own_file_only() {
        let home = tempfile::tempdir().unwrap();
        let other = home.path().join("Library/LaunchAgents/com.example.other.plist");
        std::fs::create_dir_all(other.parent().unwrap()).unwrap();
        std::fs::write(&other, "theirs").unwrap();
        let read = || std::fs::read_to_string(agent_file(home.path())).unwrap();

        install_at(home.path(), Path::new("/Applications/A & B.app/Contents/MacOS/spoolbook-app")).unwrap();
        assert!(read().contains("<string>/Applications/A &amp; B.app/Contents/MacOS/spoolbook-app</string><string>--background</string>"));
        // The app was moved.
        install_at(home.path(), Path::new("/Applications/SpoolBook.app/Contents/MacOS/spoolbook-app")).unwrap();
        assert!(read().contains("/Applications/SpoolBook.app/") && !read().contains("A &amp; B"));

        remove_at(home.path()).unwrap();
        remove_at(home.path()).unwrap();
        assert!(!agent_file(home.path()).exists());
        assert_eq!(std::fs::read_to_string(&other).unwrap(), "theirs");
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn the_system_can_read_the_file() {
        let home = tempfile::tempdir().unwrap();
        install_at(home.path(), Path::new("/Applications/A & <B>.app/Contents/MacOS/spoolbook-app")).unwrap();
        let ok = std::process::Command::new("/usr/bin/plutil").arg("-lint").arg(agent_file(home.path())).output().unwrap();
        assert!(ok.status.success(), "{}", String::from_utf8_lossy(&ok.stdout));
    }

    #[test]
    fn an_update_comes_back_with_its_window_once() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join(SHOW), b"").unwrap();
        assert!(!asked(dir.path()));
        assert!(!dir.path().join(SHOW).exists());
    }
}
