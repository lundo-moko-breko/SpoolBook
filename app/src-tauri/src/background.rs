//! "Keep the Hub running": SpoolBook stays on without its window, and starts
//! that way when the person signs in to the computer.
//!
//! It is the same program all the time, not a second one beside the app: with
//! two, each would keep its own copy of the settings and undo the other's
//! changes. (`--service` is for a computer that never opens the window.)
//!
//! What starts it at sign-in also says that it is switched on: a file in
//! ~/Library/LaunchAgents (Mac) or ~/.config/autostart (Linux), or a value in
//! the user's Run key (Windows).
//!
//! macOS brings the running program back when someone opens SpoolBook again.
//! Elsewhere that starts a second one, which asks the first for its window
//! through a file in the settings folder, and ends.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde::Serialize;
use tauri::{AppHandle, State};

use crate::host::Host;
use crate::{AppState, CmdResult};

#[cfg(any(not(windows), test))]
const LABEL: &str = "app.spoolbook.hub";
const HIDDEN: &str = "--background";
/// Asks for the window: left by an update for the new version, or by a second
/// start for the program that is already running.
const SHOW: &str = "show-window";
/// There while the running program has no window.
#[cfg(any(not(target_os = "macos"), test))]
const WITHOUT: &str = "without-window";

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

// ---- what starts it --------------------------------------------------------

/// The program to start at sign-in. An AppImage runs from a folder that is
/// gone after it ends, so there it is the AppImage itself.
fn program() -> std::io::Result<PathBuf> {
    let exe = std::env::current_exe()?;
    #[cfg(target_os = "linux")]
    if let (Some(image), Some(dir)) = (std::env::var_os("APPIMAGE"), std::env::var_os("APPDIR")) {
        if exe.starts_with(dir) {
            return Ok(image.into());
        }
    }
    Ok(exe)
}

/// Why this copy of the program can't be started at sign-in.
fn why_not(exe: &Path) -> Option<&'static str> {
    if cfg!(target_os = "macos") {
        why_not_mac(exe)
    } else if cfg!(debug_assertions) {
        Some("Only the installed app can do this.")
    } else {
        // Linux: the package was updated while SpoolBook was open.
        (!exe.is_file()).then_some("SpoolBook's program file was moved or replaced. Close SpoolBook, open it again, then try again.")
    }
}

fn why_not_mac(exe: &Path) -> Option<&'static str> {
    let p = exe.to_string_lossy();
    if p.starts_with("/Volumes/") || p.contains("/AppTranslocation/") {
        return Some("This copy of SpoolBook runs from a disk image. Move it to Applications first.");
    }
    (!p.contains(".app/Contents/MacOS/")).then_some("Only the installed app can do this.")
}

/// Written beside its place first, so a half-written file never counts.
#[cfg(any(not(windows), test))]
fn write_file(file: &Path, text: &str) -> std::io::Result<()> {
    if std::fs::read_to_string(file).is_ok_and(|t| t == text) {
        return Ok(());
    }
    if let Some(dir) = file.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let part = file.with_extension("part");
    std::fs::write(&part, text)?;
    std::fs::rename(&part, file)
}

#[cfg(any(not(windows), test))]
fn remove_file(file: &Path) -> std::io::Result<()> {
    match std::fs::remove_file(file) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e),
        _ => Ok(()),
    }
}

#[cfg(any(target_os = "macos", test))]
mod mac {
    use super::*;

    pub(super) fn agent_file(home: &Path) -> PathBuf {
        home.join("Library/LaunchAgents").join(format!("{LABEL}.plist"))
    }

    pub(super) fn log_file(home: &Path) -> PathBuf {
        home.join("Library/Logs/SpoolBook/hub.log")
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

    pub(super) fn install_at(home: &Path, exe: &Path) -> std::io::Result<()> {
        let log = log_file(home);
        if let Some(dir) = log.parent() {
            std::fs::create_dir_all(dir)?;
        }
        write_file(&agent_file(home), &plist(&exe.to_string_lossy(), &log.to_string_lossy()))
    }
}

/// The desktop entry a Linux desktop starts at sign-in.
#[cfg(any(target_os = "linux", test))]
fn desktop_entry(exe: &str) -> String {
    let mut quoted = String::new();
    for c in exe.chars() {
        if matches!(c, '"' | '`' | '$' | '\\') {
            quoted.push('\\');
        }
        quoted.push(c);
    }
    // The file's own escapes come on top of the quoting.
    let quoted = quoted.replace('\\', r"\\").replace('%', "%%");
    format!("[Desktop Entry]\nType=Application\nName=SpoolBook Hub\nComment=Keeps SpoolBook's Hub running without its window\nExec=\"{quoted}\" {HIDDEN}\nTerminal=false\nX-GNOME-Autostart-enabled=true\n")
}

#[cfg(target_os = "macos")]
mod start {
    use super::*;

    fn home() -> std::io::Result<PathBuf> {
        dirs::home_dir().ok_or_else(|| std::io::Error::other("this computer has no home folder for you"))
    }

    pub(super) fn set(exe: &Path) -> std::io::Result<()> {
        mac::install_at(&home()?, exe)
    }

    /// The system reads the file at the next sign-in. Told to forget it now, it
    /// would stop this program when it was the one that started it.
    pub(super) fn unset() -> std::io::Result<()> {
        remove_file(&mac::agent_file(&home()?))
    }

    pub(super) fn is_set() -> bool {
        home().is_ok_and(|h| mac::agent_file(&h).is_file())
    }

    pub(super) fn log() -> Option<PathBuf> {
        home().ok().map(|h| mac::log_file(&h))
    }
}

#[cfg(target_os = "linux")]
mod start {
    use super::*;

    fn file() -> std::io::Result<PathBuf> {
        let dir = dirs::config_dir().ok_or_else(|| std::io::Error::other("this computer has no settings folder for you"))?;
        Ok(dir.join("autostart").join(format!("{LABEL}.desktop")))
    }

    pub(super) fn set(exe: &Path) -> std::io::Result<()> {
        write_file(&file()?, &desktop_entry(&exe.to_string_lossy()))
    }

    pub(super) fn unset() -> std::io::Result<()> {
        remove_file(&file()?)
    }

    pub(super) fn is_set() -> bool {
        file().is_ok_and(|f| f.is_file())
    }

    pub(super) fn log() -> Option<PathBuf> {
        None
    }
}

#[cfg(windows)]
mod start {
    use super::*;
    use windows::core::{w, PCWSTR};
    use windows::Win32::Foundation::ERROR_FILE_NOT_FOUND;
    use windows::Win32::System::Registry::{RegDeleteKeyValueW, RegGetValueW, RegSetKeyValueW, HKEY_CURRENT_USER, REG_SZ, RRF_RT_REG_SZ};

    const KEY: PCWSTR = w!(r"Software\Microsoft\Windows\CurrentVersion\Run");
    /// The uninstaller clears the value that has the app's name.
    const NAME: PCWSTR = w!("SpoolBook");

    pub(super) fn set(exe: &Path) -> std::io::Result<()> {
        // A Windows path can't contain a quote.
        let line: Vec<u16> = format!("\"{}\" {HIDDEN}", exe.display()).encode_utf16().chain([0]).collect();
        let bytes = std::mem::size_of_val(line.as_slice()) as u32;
        // SAFETY: the data pointer and its size in bytes describe `line`, which outlives the call.
        let done = unsafe { RegSetKeyValueW(HKEY_CURRENT_USER, KEY, NAME, REG_SZ.0, Some(line.as_ptr().cast()), bytes) };
        done.ok().map_err(|e| std::io::Error::other(e.message()))
    }

    pub(super) fn unset() -> std::io::Result<()> {
        // SAFETY: only constant strings are passed.
        let done = unsafe { RegDeleteKeyValueW(HKEY_CURRENT_USER, KEY, NAME) };
        if done == ERROR_FILE_NOT_FOUND {
            return Ok(());
        }
        done.ok().map_err(|e| std::io::Error::other(e.message()))
    }

    pub(super) fn is_set() -> bool {
        // SAFETY: nothing is read back, only whether the value is there.
        unsafe { RegGetValueW(HKEY_CURRENT_USER, KEY, NAME, RRF_RT_REG_SZ, None, None, None) }.is_ok()
    }

    pub(super) fn log() -> Option<PathBuf> {
        None
    }
}

use start::is_set as installed;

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
    if let (true, Ok(exe)) = (installed(), program()) {
        if why_not(&exe).is_none() {
            let _ = start::set(&exe);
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
pub(crate) fn show_next_start(state: &AppState, show: bool) {
    if let Some(dir) = state.settings_path.parent() {
        let file = dir.join(SHOW);
        let _ = if show { std::fs::write(file, b"") } else { std::fs::remove_file(file) };
    }
}

/// Windows lets only the program someone just opened bring a window to the front.
#[cfg(any(not(target_os = "macos"), test))]
pub(crate) fn let_it_come_forward() {
    #[cfg(windows)]
    {
        use windows::Win32::UI::WindowsAndMessaging::{AllowSetForegroundWindow, ASFW_ANY};
        // SAFETY: takes no pointers; failing only leaves the window behind others.
        let _ = unsafe { AllowSetForegroundWindow(ASFW_ANY) };
    }
}

/// Asks a SpoolBook that is running without a window to show it. False when
/// there is none, or it doesn't answer (it crashed and left its mark).
#[cfg(any(not(target_os = "macos"), test))]
pub(crate) fn hand_over(config_dir: &Path) -> bool {
    let (without, show) = (config_dir.join(WITHOUT), config_dir.join(SHOW));
    if !without.is_file() {
        return false;
    }
    let_it_come_forward();
    if std::fs::write(&show, b"").is_err() {
        return false;
    }
    for _ in 0..40 {
        std::thread::sleep(std::time::Duration::from_millis(100));
        if !show.exists() {
            return true;
        }
    }
    let _ = std::fs::remove_file(&show);
    let _ = std::fs::remove_file(&without);
    false
}

/// No window: out of the Dock, and not slowed down by the system.
#[cfg(target_os = "macos")]
pub(crate) fn hide(app: &AppHandle) {
    let _ = app.set_activation_policy(tauri::ActivationPolicy::Accessory);
    stay_awake_enough();
}

/// No window: wait for the next start to ask for it.
#[cfg(not(target_os = "macos"))]
pub(crate) fn hide(app: &AppHandle) {
    use tauri::Manager;
    let Ok(dir) = app.path().app_config_dir() else { return };
    // An old request isn't for this window.
    let _ = std::fs::remove_file(dir.join(SHOW));
    let _ = std::fs::write(dir.join(WITHOUT), b"");
    let app = app.clone();
    // On a thread of its own: Windows can't build a window from an event.
    std::thread::spawn(move || loop {
        std::thread::sleep(std::time::Duration::from_millis(300));
        if std::fs::remove_file(dir.join(SHOW)).is_ok() {
            show(&app);
            if app.get_webview_window("main").is_some() {
                let _ = std::fs::remove_file(dir.join(WITHOUT));
                return;
            }
        }
    });
}

/// Says once that closing the window didn't end it: there is no menu bar or
/// Dock here to see that from.
pub(crate) fn closed(app: &AppHandle) {
    hide(app);
    #[cfg(not(target_os = "macos"))]
    {
        use tauri_plugin_notification::NotificationExt;
        static ONCE: std::sync::Once = std::sync::Once::new();
        ONCE.call_once(|| {
            let _ = app.notification().builder().title("SpoolBook's Hub keeps running").body("Open SpoolBook to get the window back. To stop it, go to Hub Settings › Overview.").show();
        });
    }
}

/// Brings the window back, or to the front.
pub(crate) fn show(app: &AppHandle) {
    use tauri::Manager;
    #[cfg(target_os = "macos")]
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
    let on = installed();
    // One that is set up can always be removed.
    let why_not = match program() {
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
        log: start::log().filter(|l| on && l.is_file()).map(|l| l.to_string_lossy().into_owned()),
    }
}

#[tauri::command]
pub(crate) fn background_hub_status(state: State<'_, Arc<AppState>>) -> BackgroundHub {
    status(&state)
}

/// Turns the Hub on if it is off, then sets this up.
#[tauri::command]
pub(crate) async fn background_hub_install(host: State<'_, Host>) -> CmdResult<BackgroundHub> {
    let exe = program().map_err(crate::err)?;
    if let Some(why) = why_not(&exe) {
        return Err(why.into());
    }
    crate::set_hub(&host, true, false).await?;
    start::set(&exe).map_err(|e| format!("Couldn't set SpoolBook up to start when you sign in: {e}"))?;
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
    start::unset().map_err(crate::err)?;
    Ok(status(&state))
}

/// Ends SpoolBook, Hub and all, until it is opened or the next sign-in.
#[tauri::command]
pub(crate) fn background_hub_quit(app: AppHandle) {
    app.exit(0);
}

#[cfg(test)]
mod tests {
    use super::mac::{agent_file, install_at};
    use super::*;

    #[test]
    fn only_an_installed_app_can_start_at_sign_in() {
        assert!(why_not_mac(Path::new("/Applications/SpoolBook.app/Contents/MacOS/spoolbook-app")).is_none());
        for bad in [
            "/Volumes/SpoolBook/SpoolBook.app/Contents/MacOS/spoolbook-app",
            "/private/var/folders/x/T/AppTranslocation/1/d/SpoolBook.app/Contents/MacOS/spoolbook-app",
            "/home/sam/SpoolBook/target/debug/spoolbook-app",
        ] {
            assert!(why_not_mac(Path::new(bad)).is_some(), "{bad}");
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

        remove_file(&agent_file(home.path())).unwrap();
        remove_file(&agent_file(home.path())).unwrap();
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

    #[test]
    fn a_linux_desktop_gets_a_quoted_path() {
        assert!(desktop_entry("/home/sam/My Apps/SpoolBook.AppImage").contains("\nExec=\"/home/sam/My Apps/SpoolBook.AppImage\" --background\n"));
        assert!(desktop_entry(r"/opt/50% $x\y/app").contains(r#"Exec="/opt/50%% \\$x\\\\y/app" --background"#));
    }

    #[test]
    fn a_second_start_reaches_the_one_without_a_window() {
        let dir = tempfile::tempdir().unwrap();
        assert!(!hand_over(dir.path()), "none is running that way");

        std::fs::write(dir.path().join(WITHOUT), b"").unwrap();
        let show = dir.path().join(SHOW);
        let running = std::thread::spawn(move || (0..100).any(|_| std::fs::remove_file(&show).is_ok() || { std::thread::sleep(std::time::Duration::from_millis(20)); false }));
        assert!(hand_over(dir.path()));
        assert!(running.join().unwrap());
    }

    #[test]
    fn a_mark_left_by_a_crash_does_not_keep_the_window_away() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join(WITHOUT), b"").unwrap();
        assert!(!hand_over(dir.path()));
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 0);
    }
}
