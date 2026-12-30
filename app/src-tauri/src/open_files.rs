//! A plug-in file opened from Finder, Explorer or a Linux file manager. It only
//! ever leads to the question on the Plug-ins page; nothing is installed here.
//!
//! macOS hands the file to the program that runs. Elsewhere a second SpoolBook
//! starts with the file's path, and leaves it in the settings folder for the first.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use tauri::{AppHandle, Emitter};

use crate::background;

/// The file waiting for the page to ask about it.
static WAITING: Mutex<Option<PathBuf>> = Mutex::new(None);

/// The window can be shown. A Mac hands the file over before that when it
/// starts SpoolBook to open it; the page then finds it by itself.
static READY: AtomicBool = AtomicBool::new(false);

pub(crate) fn ready() {
    READY.store(true, Ordering::SeqCst);
}

fn is_plugin(path: &Path) -> bool {
    path.extension().is_some_and(|e| e.eq_ignore_ascii_case(spoolbook_plugins::package::EXTENSION)) && path.is_file()
}

/// Remembers the file. The page asks for it when it starts, or when told.
fn remember(path: PathBuf) -> bool {
    let ok = is_plugin(&path);
    if ok {
        *WAITING.lock().unwrap() = Some(path);
    }
    ok
}

/// What the page asks about; `take` when it is about to show it.
pub(crate) fn waiting(take: bool) -> Option<PathBuf> {
    let mut w = WAITING.lock().unwrap();
    if take {
        w.take()
    } else {
        w.clone()
    }
}

/// Brings up the window with the question, if it is a plug-in's file.
pub(crate) fn opened(app: &AppHandle, path: PathBuf) {
    if remember(path) && READY.load(Ordering::SeqCst) {
        background::show(app);
        let _ = app.emit("plugin-file", ());
    }
}

#[cfg(any(not(target_os = "macos"), test))]
mod others {
    use super::*;

    /// Holds the path a second SpoolBook was started with.
    const FILE: &str = "open-plugin.json";

    /// The plug-in's file this program was started with.
    fn asked(args: impl Iterator<Item = std::ffi::OsString>, here: &Path) -> Option<PathBuf> {
        args.skip(1).map(|a| here.join(a)).find(|p| is_plugin(p))
    }

    pub(super) fn leave(config_dir: &Path, path: &Path) -> std::io::Result<()> {
        // Whole or not at all: the other one looks for it all the time.
        let part = config_dir.join(format!("{FILE}.part"));
        std::fs::write(&part, serde_json::to_vec(path)?)?;
        std::fs::rename(part, config_dir.join(FILE))
    }

    pub(super) fn pick_up(config_dir: &Path) -> Option<PathBuf> {
        let file = config_dir.join(FILE);
        let bytes = std::fs::read(&file).ok()?;
        std::fs::remove_file(&file).ok()?;
        serde_json::from_slice(&bytes).ok()
    }

    /// Remembers the file this program was started with. True: the SpoolBook
    /// that runs already has it, and this one can go.
    #[cfg(not(target_os = "macos"))]
    pub(crate) fn from_start(config_dir: &Path, first: bool) -> bool {
        let Some(path) = asked(std::env::args_os(), &std::env::current_dir().unwrap_or_default()) else { return false };
        if !first && leave(config_dir, &path).is_ok() {
            background::let_it_come_forward();
            for _ in 0..30 {
                std::thread::sleep(std::time::Duration::from_millis(100));
                if !config_dir.join(FILE).exists() {
                    return true;
                }
            }
            // Nobody took it: that one has no window, or is stuck.
            let _ = std::fs::remove_file(config_dir.join(FILE));
        }
        remember(path);
        false
    }

    /// Looks for files later ones were started with.
    #[cfg(not(target_os = "macos"))]
    pub(crate) fn watch(app: AppHandle, config_dir: PathBuf) {
        // One left by a SpoolBook that is long gone.
        let _ = pick_up(&config_dir);
        std::thread::spawn(move || loop {
            std::thread::sleep(std::time::Duration::from_millis(500));
            if let Some(path) = pick_up(&config_dir) {
                opened(&app, path);
            }
        });
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn only_a_plug_in_s_file_counts_and_it_is_handed_over_once() {
            let d = tempfile::tempdir().unwrap();
            let file = d.path().join("My pack ü.SBPLUGIN");
            std::fs::write(&file, b"x").unwrap();
            std::fs::write(d.path().join("other.zip"), b"x").unwrap();
            let args = |a: &[&str]| asked(a.iter().map(|s| (*s).into()).collect::<Vec<std::ffi::OsString>>().into_iter(), d.path());
            assert_eq!(args(&["spoolbook", "My pack ü.SBPLUGIN"]), Some(file.clone()));
            assert_eq!(args(&["spoolbook", "--background", "other.zip", "gone.sbplugin"]), None);

            leave(d.path(), &file).unwrap();
            assert_eq!(pick_up(d.path()), Some(file.clone()));
            assert_eq!(pick_up(d.path()), None);

            assert!(!remember(d.path().join("other.zip")) && waiting(false).is_none());
            assert!(remember(file.clone()));
            assert_eq!((waiting(false), waiting(true), waiting(true)), (Some(file.clone()), Some(file), None));
        }
    }
}
#[cfg(not(target_os = "macos"))]
pub(crate) use others::{from_start, watch};
