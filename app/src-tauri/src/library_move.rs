//! Moving the library to another folder from inside the app, for example out
//! of a cloud drive once a Hub looks after it (`spoolbook_core::moving`).

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::Serialize;
use serde_json::Value;
use spoolbook_core::moving::{self, Move, Size};
use tauri::State;

use crate::host::{self, Host};
use crate::{err, open_library, save_settings, watching, AppState, CmdResult};

/// The move going on, or the last one, for the page that shows it.
#[derive(Debug, Clone, Default, Serialize)]
pub(crate) struct MoveStatus {
    /// `none`, `copying`, `switching`, `finishing`, `done`, `failed` or `stopped`.
    state: &'static str,
    files: u64,
    files_total: u64,
    bytes: u64,
    bytes_total: u64,
    /// The old folder, which stays as a backup.
    from: String,
    to: String,
    /// Why it failed.
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
    /// Done, but there's something to know or do.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    notes: Vec<String>,
}

#[derive(Default)]
pub(crate) struct Moving {
    status: Mutex<Option<MoveStatus>>,
    stop: AtomicBool,
}

impl Moving {
    fn set(&self, f: impl FnOnce(&mut MoveStatus)) {
        if let Some(s) = self.status.lock().unwrap().as_mut() {
            f(s);
        }
    }

    fn now(&self) -> MoveStatus {
        self.status.lock().unwrap().clone().unwrap_or(MoveStatus { state: "none", ..Default::default() })
    }

    fn running(&self) -> bool {
        matches!(self.now().state, "copying" | "switching" | "finishing")
    }
}

/// What a move would be, before anything is written.
#[derive(Debug, Serialize)]
pub(crate) struct MoveCheck {
    from: String,
    to: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    from_cloud: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    to_cloud: Option<&'static str>,
    files: u64,
    bytes: u64,
    /// Free space in the new place, when the system tells.
    #[serde(skip_serializing_if = "Option::is_none")]
    free: Option<u64>,
    /// The Vault's folder when it isn't in the library: it stays where it is.
    #[serde(skip_serializing_if = "Option::is_none")]
    vault_elsewhere: Option<String>,
    /// Why it can't be moved there now.
    #[serde(skip_serializing_if = "Option::is_none")]
    problem: Option<String>,
}

fn library_folder(state: &AppState) -> CmdResult<PathBuf> {
    state.settings.lock().unwrap().library_path.clone().map(PathBuf::from).ok_or_else(|| "No library is open.".into())
}

/// Why the library can't be moved right now, wherever to.
fn busy(state: &AppState) -> CmdResult<()> {
    crate::hub_link::refuse_if_joined(state)?;
    if host::elsewhere() {
        return Err("SpoolBook also runs in the background on this computer and is using the library. Stop it there first.".into());
    }
    if state.library_move.running() {
        return Err("The library is already being moved.".into());
    }
    if crate::timelapse_export::running_count() > 0 {
        return Err("A timelapse video is being made. Try again when it's done.".into());
    }
    if watching::recording_now(state) {
        return Err("A timelapse is being recorded. Try again when the print is done.".into());
    }
    let lib = state.library.read().unwrap();
    let lib = lib.as_ref().ok_or("No library is open.")?;
    let me = state.settings.lock().unwrap().device_id.clone();
    if let Some(h) = crate::hub_record(lib) {
        let text = |k: &str| h.get(k).and_then(Value::as_str).unwrap_or_default().to_string();
        if h.get("running").and_then(Value::as_bool) == Some(true) && text("host_device") != me {
            return Err(format!("The Hub for this library runs on {}. Move the library from there.", text("host_name")));
        }
    }
    Ok(())
}

fn check(state: &AppState, to: &Path) -> CmdResult<MoveCheck> {
    let from = library_folder(state)?;
    let size = moving::size(&from);
    let free = crate::media::available_space_bytes(to);
    let Size { files, bytes } = *size.as_ref().unwrap_or(&Size::default());
    let problem = busy(state).err().or_else(|| moving::check_target(&from, to).err().map(err)).or_else(|| size.err().map(err)).or_else(|| {
        // Some room to work in, on top of the library itself.
        free.filter(|f| *f < bytes + bytes / 50 + 100_000_000).map(|_| "There isn't enough free space in that place.".to_string())
    });
    let vault = crate::vault::store_root_checked(state).ok().filter(|v| !v.starts_with(&from));
    Ok(MoveCheck {
        from_cloud: spoolbook_core::cloud::cloud_drive(&from),
        to_cloud: spoolbook_core::cloud::cloud_drive(to),
        from: from.display().to_string(),
        to: to.display().to_string(),
        files,
        bytes,
        free,
        vault_elsewhere: vault.map(|v| v.display().to_string()),
        problem,
    })
}

/// Checks the place, then copies in the background. [`MoveStatus`] tells the rest.
fn start(state: &Arc<AppState>, to: PathBuf, done: impl FnOnce() + Send + 'static) -> CmdResult<MoveStatus> {
    let c = check(state, &to)?;
    if let Some(p) = c.problem {
        return Err(p);
    }
    {
        let mut s = state.library_move.status.lock().unwrap();
        if s.as_ref().is_some_and(|s| matches!(s.state, "copying" | "switching" | "finishing")) {
            return Err("The library is already being moved.".into());
        }
        *s = Some(MoveStatus { state: "copying", files_total: c.files, bytes_total: c.bytes, from: c.from.clone(), to: c.to, ..Default::default() });
    }
    state.library_move.stop.store(false, Ordering::Relaxed);
    let (s, from) = (state.clone(), PathBuf::from(c.from));
    std::thread::spawn(move || {
        // Something going wrong in here must not leave the page waiting.
        let r = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| run(&s, &from, &to, &[2, 5, 15]))).unwrap_or_else(|_| Err("Something went wrong while moving.".into()));
        let stopped = s.library_move.stop.load(Ordering::Relaxed);
        s.library_move.set(|m| match r {
            Ok(notes) => (m.state, m.notes) = ("done", notes),
            Err(_) if stopped => m.state = "stopped",
            Err(e) => (m.state, m.error) = ("failed", Some(e)),
        });
        done();
    });
    Ok(state.library_move.now())
}

/// The move itself. Until the new library is open and saved as this
/// computer's library, any failure leaves everything as it was.
fn run(state: &AppState, from: &Path, to: &Path, sweeps: &[u64]) -> CmdResult<Vec<String>> {
    let mv = &state.library_move;
    let mut m = Move::begin(from, to).map_err(err)?;
    let tick = |now: Size, all: Size| {
        mv.set(|s| (s.files, s.files_total, s.bytes, s.bytes_total) = (now.files, all.files, now.bytes, all.bytes));
        !mv.stop.load(Ordering::Relaxed)
    };
    m.copy(tick).map_err(err)?;
    // What changed while the first copy ran, so the pause below stays short.
    m.copy(tick).map_err(err)?;

    {
        // Nothing reads or writes the library until this block ends.
        let mut lib = state.library.write().unwrap();
        m.copy(tick).map_err(err)?;
        mv.set(|s| s.state = "switching");
        m.place().map_err(err)?;
        *lib = None;
        let switched = open_library(&to.display().to_string(), &state.index_dir).and_then(|new| {
            let mut s = state.settings.lock().unwrap();
            let mut next = s.clone();
            next.library_path = Some(to.display().to_string());
            for p in next.model_stores.values_mut().chain(next.watch_folders.values_mut()) {
                if let Ok(rest) = Path::new(p.as_str()).strip_prefix(from) {
                    *p = to.join(rest).display().to_string();
                }
            }
            save_settings(state, &next)?;
            *s = next;
            Ok(new)
        });
        match switched {
            Ok(new) => *lib = Some(new),
            Err(e) => {
                *lib = open_library(&from.display().to_string(), &state.index_dir).ok();
                return Err(e);
            }
        }
        m.keep();
    }
    mv.set(|s| s.state = "finishing");

    let mut notes = Vec::new();
    if let Err(e) = moving::retire(from, to) {
        notes.push(format!("The old folder couldn't be marked as moved ({e}). Don't open it in SpoolBook on another computer: changes made there won't reach this library."));
    }
    // A picture or a file that was still being saved when we switched.
    let mut both = Vec::new();
    for secs in sweeps {
        std::thread::sleep(Duration::from_secs(*secs));
        match m.sweep() {
            Ok(b) => both = b,
            Err(e) => {
                notes.push(format!("The old folder couldn't be checked again for late changes ({e})."));
                break;
            }
        }
    }
    if !both.is_empty() {
        let names: Vec<String> = both.iter().take(5).map(|p| p.display().to_string()).collect();
        notes.push(format!("Changed in both places during the move. The new library has its own version, and the other one is still in the old folder: {}{}.", names.join(", "), if both.len() > 5 { " and more" } else { "" }));
    }
    Ok(notes)
}

#[tauri::command]
pub(crate) async fn library_move_check(state: State<'_, Arc<AppState>>, to: String) -> CmdResult<MoveCheck> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || check(&state, Path::new(&to))).await.map_err(err)?
}

#[tauri::command]
pub(crate) async fn library_move_start(state: State<'_, Arc<AppState>>, host: State<'_, Host>, to: String) -> CmdResult<MoveStatus> {
    let (state, host) = (state.inner().clone(), host.inner().clone());
    tauri::async_runtime::spawn_blocking(move || start(&state, to.into(), move || host.emit("library-changed", "library_move"))).await.map_err(err)?
}

#[tauri::command]
pub(crate) fn library_move_status(state: State<'_, Arc<AppState>>) -> MoveStatus {
    state.library_move.now()
}

/// Stops the copying. Once the switch has begun it's too late, and it finishes.
#[tauri::command]
pub(crate) fn library_move_stop(state: State<'_, Arc<AppState>>) -> MoveStatus {
    if state.library_move.now().state == "copying" {
        state.library_move.stop.store(true, Ordering::Relaxed);
    }
    state.library_move.now()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use spoolbook_core::library::Library;
    use spoolbook_core::library::RecordKind;
    use spoolbook_core::store::FolderStore;

    fn setup() -> (tempfile::TempDir, Arc<AppState>, PathBuf, PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let (from, to) = (dir.path().join("old"), dir.path().join("new"));
        std::fs::create_dir_all(&from).unwrap();
        std::fs::create_dir_all(&to).unwrap();
        let lib = Library::open_or_create(Box::new(FolderStore::new(&from)), "Workshop").unwrap();
        let state = AppState::for_test(lib, dir.path().to_path_buf());
        state.settings.lock().unwrap().library_path = Some(from.display().to_string());
        (dir, Arc::new(state), from, to)
    }

    fn save(state: &AppState, id: &str) -> CmdResult<String> {
        let lib = state.library.read().unwrap();
        let r = lib.as_ref().unwrap().save_record(RecordKind::Setting, json!({ "id": id }), None, None, "d").map_err(err)?;
        Ok(r.0)
    }

    #[test]
    fn moves_while_the_library_is_in_use() {
        let (_d, state, from, to) = setup();
        for i in 0..40 {
            save(&state, &format!("before-{i}")).unwrap();
        }
        std::fs::create_dir_all(from.join("models/toys")).unwrap();
        std::fs::write(from.join("models/toys/boat.3mf"), "a boat").unwrap();
        state.settings.lock().unwrap().watch_folders.insert("p".into(), from.join("models").display().to_string());
        let id = state.library.read().unwrap().as_ref().unwrap().info.id.clone();
        *state.library_move.status.lock().unwrap() = Some(MoveStatus { state: "copying", ..Default::default() });

        // Someone keeps saving all the way through.
        let (s, quit) = (state.clone(), Arc::new(AtomicBool::new(false)));
        let q = quit.clone();
        let busy = std::thread::spawn(move || {
            let mut paths = Vec::new();
            while !q.load(Ordering::Relaxed) {
                paths.push(save(&s, &format!("during-{}", paths.len())).unwrap());
                std::thread::sleep(Duration::from_millis(3));
            }
            paths
        });
        std::thread::sleep(Duration::from_millis(30));
        let notes = run(&state, &from, &to, &[0]).unwrap();
        std::thread::sleep(Duration::from_millis(30));
        quit.store(true, Ordering::Relaxed);
        let paths = busy.join().unwrap();

        assert!(notes.is_empty(), "{notes:?}");
        assert!(paths.len() > 3);
        for p in &paths {
            assert!(to.join(p).is_file(), "{p} got lost");
        }
        assert!(!from.join(paths.last().unwrap()).exists(), "the last ones went to the new place only");
        assert_eq!(std::fs::read_to_string(to.join("models/toys/boat.3mf")).unwrap(), "a boat");
        assert_eq!(state.library.read().unwrap().as_ref().unwrap().info.id, id, "phones and labels keep working");
        let saved: crate::Settings = serde_json::from_slice(&std::fs::read(&state.settings_path).unwrap()).unwrap();
        assert_eq!(saved.library_path.as_deref(), to.to_str());
        assert_eq!(saved.watch_folders["p"], to.join("models").display().to_string());
        assert_eq!(moving::moved(&from).unwrap().to, to.display().to_string());
        assert!(from.join("settings/before-0.json").is_file(), "the old copy stays");
    }

    #[test]
    fn a_failed_switch_goes_back() {
        let (dir, state, from, to) = setup();
        save(&state, "one").unwrap();
        // This computer's settings can't be saved: a folder is in the way.
        std::fs::create_dir_all(dir.path().join("settings.json")).unwrap();
        assert!(run(&state, &from, &to, &[]).is_err());
        assert_eq!(library_folder(&state).unwrap(), from);
        assert_eq!(std::fs::read_dir(&to).unwrap().count(), 0);
        assert!(moving::moved(&from).is_none());
        save(&state, "two").unwrap();
        assert!(from.join("settings/two.json").is_file(), "the old library is open again");
    }

    #[test]
    fn says_why_it_cant_be_moved_now() {
        let (_d, state, from, to) = setup();
        let c = check(&state, &to).unwrap();
        assert_eq!((c.problem, c.files, c.to_cloud), (None, 1, None));
        assert!(check(&state, &from).unwrap().problem.unwrap().contains("already"));
        let hub = |device: &str| {
            let lib = state.library.read().unwrap();
            let lib = lib.as_ref().unwrap();
            let old = lib.list_records(RecordKind::Setting).unwrap().0.into_iter().find(|r| r.path == "settings/hub.json");
            let (path, version) = old.map(|r| (r.path, r.version)).unzip();
            lib.save_record(RecordKind::Setting, json!({ "id": "hub", "running": true, "host_device": device, "host_name": "Desk A1" }), path.as_deref(), version, "d").unwrap();
        };
        hub("other");
        assert!(check(&state, &to).unwrap().problem.unwrap().contains("Desk A1"));
        hub("test-device");
        assert_eq!(check(&state, &to).unwrap().problem, None);
        *state.library_move.status.lock().unwrap() = Some(MoveStatus { state: "copying", ..Default::default() });
        assert!(start(&state, to, || ()).unwrap_err().contains("already being moved"));
    }

    #[test]
    fn a_library_moved_by_another_computer_is_closed() {
        let (_d, state, from, to) = setup();
        assert!(crate::status_now(&state).library.is_some());
        moving::retire(&from, &to).unwrap();
        let s = crate::status_now(&state);
        assert!(s.library.is_none());
        assert!(s.library_error.unwrap().contains("was moved to"));
        assert!(state.library.read().unwrap().is_none(), "nothing is written to the old copy any more");
    }
}
