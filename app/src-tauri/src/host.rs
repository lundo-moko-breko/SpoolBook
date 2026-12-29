//! What the background work and the Hub need from the program around them.
//! In the app that is the window; as a service there is no window, so nothing
//! that runs in the background may reach for one.

use std::fs::{File, TryLockError};
use std::path::Path;
use std::sync::{Arc, OnceLock};

use serde_json::Value;

use crate::AppState;

/// The part of the program people see, if there is one.
pub(crate) trait Surface: Send + Sync {
    /// Tells open pages that something changed.
    fn emit(&self, event: &str, payload: Value);
    /// Shows a notification on this computer's desktop.
    fn notify(&self, title: &str, body: &str) -> Result<(), String>;
}

/// The shared state and the surface, handed to every background loop and the Hub.
#[derive(Clone)]
pub(crate) struct Host {
    state: Arc<AppState>,
    surface: Arc<dyn Surface>,
    /// The web pages the Hub serves.
    assets: spoolbook_hub::Assets,
}

impl Host {
    pub(crate) fn new(state: Arc<AppState>, surface: Arc<dyn Surface>, assets: spoolbook_hub::Assets) -> Self {
        Self { state, surface, assets }
    }

    /// The shared state itself, for work on another thread.
    pub(crate) fn shared(&self) -> Arc<AppState> {
        self.state.clone()
    }

    pub(crate) fn state(&self) -> &AppState {
        &self.state
    }

    pub(crate) fn assets(&self) -> spoolbook_hub::Assets {
        self.assets.clone()
    }

    pub(crate) fn emit(&self, event: &str, payload: impl Into<Value>) {
        self.surface.emit(event, payload.into());
    }

    pub(crate) fn notify(&self, title: &str, body: &str) -> Result<(), String> {
        self.surface.notify(title, body)
    }
}

/// The desktop app's window.
pub(crate) struct Window(pub(crate) tauri::AppHandle);

impl Surface for Window {
    fn emit(&self, event: &str, payload: Value) {
        use tauri::Emitter;
        let _ = self.0.emit(event, payload);
    }

    fn notify(&self, title: &str, body: &str) -> Result<(), String> {
        use tauri_plugin_notification::NotificationExt;
        self.0.notification().builder().title(title).body(body).show().map_err(|e| e.to_string())
    }
}

/// No window: a service. Pages reach it through the Hub, and a phone or
/// webhook gets the alerts a desktop would have shown.
#[cfg(desktop)]
pub(crate) struct NoWindow;

#[cfg(desktop)]
impl Surface for NoWindow {
    fn emit(&self, _event: &str, _payload: Value) {}

    fn notify(&self, _title: &str, _body: &str) -> Result<(), String> {
        Err("SpoolBook is running in the background here, without a window to show notifications from.".into())
    }
}

// ---- one at a time ---------------------------------------------------------

/// Held for as long as this program runs the background work.
static CLAIM: OnceLock<Option<File>> = OnceLock::new();

/// Takes on the background work for this computer. Only one program may: the
/// app and the service share a settings folder, and two of them would each
/// watch the printers, send every notification twice and fight over the port.
/// False when another one has it already. The system lets go of the lock when
/// the program ends, however it ends.
pub(crate) fn claim(config_dir: &Path) -> bool {
    CLAIM
        .get_or_init(|| lock(&config_dir.join("background.lock")))
        .is_some()
}

/// True when another program on this computer has the background work.
pub(crate) fn elsewhere() -> bool {
    matches!(CLAIM.get(), Some(None))
}

/// None only when someone else holds it. A folder that can't lock files (some
/// network shares) mustn't stop SpoolBook from working.
fn lock(path: &Path) -> Option<File> {
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let open = || File::options().create(true).truncate(false).write(true).open(path);
    match open() {
        Ok(f) => match f.try_lock() {
            Err(TryLockError::WouldBlock) => None,
            _ => Some(f),
        },
        // Nothing to lock with: carry on, as before there was a lock.
        Err(_) => File::open(std::env::current_exe().ok()?).ok(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_one_program_gets_the_background_work() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("new folder/background.lock");
        let first = lock(&path);
        assert!(first.is_some());
        assert!(lock(&path).is_none(), "a second one must not get it");
        drop(first);
        // Another test may be starting a program right now, which has a copy of
        // the open file for a moment.
        let free = (0..40).any(|_| lock(&path).is_some() || { std::thread::sleep(std::time::Duration::from_millis(50)); false });
        assert!(free, "free again once the first one ends");
    }
}
