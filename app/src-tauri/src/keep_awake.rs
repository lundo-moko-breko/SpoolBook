//! Keep this computer awake while it is acting as the Hub (desktop only).
//!
//! Only system sleep is prevented; the display may still sleep. The power
//! assertion is active only while BOTH `enabled` (computer-scoped setting,
//! default off) AND the Hub is running. Turning the Hub off, turning the
//! setting off, or quitting the app releases the assertion immediately.

use serde::Serialize;
use std::sync::Arc;

use tauri::State;

use crate::{save_settings, AppState};

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct KeepAwake {
    pub enabled: bool,
    pub active: bool,
    pub note: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum AcquireError {
    /// Platform tool missing or unavailable (e.g. `systemd-inhibit` not installed).
    /// Setting stays enabled, `active` stays `false`, and `note` explains why.
    #[allow(dead_code)]
    Unavailable(String),
    /// Unexpected OS error when creating the assertion.
    Failed(String),
}

pub(crate) trait AwakeBackend: Send {
    fn acquire(&mut self) -> Result<(), AcquireError>;
    fn release(&mut self);
    fn default_note(&self) -> Option<String>;
}

pub(crate) struct KeepAwakeController {
    enabled: bool,
    hub_running: bool,
    active: bool,
    unavailable_note: Option<String>,
    backend: Box<dyn AwakeBackend>,
}

impl KeepAwakeController {
    pub(crate) fn new_platform(enabled: bool) -> Self {
        Self::new(enabled, platform_backend())
    }

    pub(crate) fn new(enabled: bool, backend: Box<dyn AwakeBackend>) -> Self {
        Self {
            enabled,
            hub_running: false,
            active: false,
            unavailable_note: None,
            backend,
        }
    }

    pub(crate) fn status(&self) -> KeepAwake {
        KeepAwake {
            enabled: self.enabled,
            active: self.active,
            note: self
                .unavailable_note
                .clone()
                .or_else(|| self.backend.default_note()),
        }
    }

    pub(crate) fn sync(&mut self, enabled: bool, hub_running: bool) -> Result<KeepAwake, String> {
        self.enabled = enabled;
        self.hub_running = hub_running;
        let want_active = enabled && hub_running;

        if want_active && !self.active {
            match self.backend.acquire() {
                Ok(()) => {
                    self.active = true;
                    self.unavailable_note = None;
                }
                Err(AcquireError::Unavailable(msg)) => {
                    self.active = false;
                    self.unavailable_note = Some(msg);
                }
                Err(AcquireError::Failed(msg)) => {
                    self.active = false;
                    return Err(msg);
                }
            }
        } else if !want_active && self.active {
            self.backend.release();
            self.active = false;
        }

        if !enabled {
            self.unavailable_note = None;
        }

        Ok(self.status())
    }

    pub(crate) fn on_quit(&mut self) {
        if self.active {
            self.backend.release();
            self.active = false;
        }
    }
}

impl Drop for KeepAwakeController {
    fn drop(&mut self) {
        self.on_quit();
    }
}

/// Synchronises the OS sleep assertion with the current `keep_awake` setting
/// and whether the Hub is currently running.
pub(crate) fn sync_state(state: &AppState) -> Result<KeepAwake, String> {
    let enabled = state.settings.lock().unwrap().keep_awake;
    let hub_running = state.hub.lock().unwrap().is_some();
    state.keep_awake.lock().unwrap().sync(enabled, hub_running)
}

/// Releases any active sleep assertion (called on app exit).
pub(crate) fn release(state: &AppState) {
    state.keep_awake.lock().unwrap().on_quit();
}

#[tauri::command]
pub fn keep_awake_get(state: State<'_, Arc<AppState>>) -> KeepAwake {
    let enabled = state.settings.lock().unwrap().keep_awake;
    let hub_running = state.hub.lock().unwrap().is_some();
    let mut ctrl = state.keep_awake.lock().unwrap();
    let _ = ctrl.sync(enabled, hub_running);
    ctrl.status()
}

#[tauri::command]
pub fn keep_awake_set(state: State<'_, Arc<AppState>>, enabled: bool) -> Result<KeepAwake, String> {
    let settings = {
        let mut s = state.settings.lock().unwrap();
        s.keep_awake = enabled;
        s.clone()
    };
    save_settings(&state, &settings)?;
    sync_state(&state)
}

// ---- Platform backends ------------------------------------------------------

#[cfg(target_os = "macos")]
fn platform_backend() -> Box<dyn AwakeBackend> {
    Box::new(macos::MacOsBackend::default())
}

#[cfg(target_os = "windows")]
fn platform_backend() -> Box<dyn AwakeBackend> {
    Box::new(windows::WindowsBackend::default())
}

#[cfg(target_os = "linux")]
fn platform_backend() -> Box<dyn AwakeBackend> {
    Box::new(linux::LinuxBackend::default())
}

#[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
fn platform_backend() -> Box<dyn AwakeBackend> {
    Box::new(UnsupportedBackend)
}

#[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
struct UnsupportedBackend;

#[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
impl AwakeBackend for UnsupportedBackend {
    fn acquire(&mut self) -> Result<(), AcquireError> {
        Err(AcquireError::Unavailable(
            "Keeping the computer awake is not supported on this operating system.".into(),
        ))
    }
    fn release(&mut self) {}
    fn default_note(&self) -> Option<String> {
        None
    }
}

#[cfg(target_os = "macos")]
mod macos {
    use std::ffi::c_void;

    use super::{AcquireError, AwakeBackend};

    type CFAllocatorRef = *const c_void;
    type CFStringRef = *const c_void;
    type CFStringEncoding = u32;
    type IOPMAssertionID = u32;
    type IOPMAssertionLevel = u32;
    type IOReturn = i32;

    const K_CF_STRING_ENCODING_UTF8: CFStringEncoding = 0x0800_0100;
    const K_IOPM_ASSERTION_LEVEL_ON: IOPMAssertionLevel = 255;
    const K_IO_RETURN_SUCCESS: IOReturn = 0;

    /// Matches `kIOPMAssertionTypePreventSystemSleep` in `<IOKit/pwr_mgt/IOPMLib.h>`.
    const ASSERTION_TYPE: &str = "PreventSystemSleep";
    const ASSERTION_NAME: &str = "SpoolBook Hub is running";

    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        fn CFStringCreateWithBytes(
            alloc: CFAllocatorRef,
            bytes: *const u8,
            num_bytes: isize,
            encoding: CFStringEncoding,
            is_external_representation: u8,
        ) -> CFStringRef;
        fn CFRelease(cf: *const c_void);
    }

    #[link(name = "IOKit", kind = "framework")]
    extern "C" {
        fn IOPMAssertionCreateWithName(
            assertion_type: CFStringRef,
            assertion_level: IOPMAssertionLevel,
            assertion_name: CFStringRef,
            assertion_id: *mut IOPMAssertionID,
        ) -> IOReturn;
        fn IOPMAssertionRelease(assertion_id: IOPMAssertionID) -> IOReturn;
    }

    struct CfString(CFStringRef);

    impl CfString {
        fn new(s: &str) -> Option<Self> {
            let ptr = unsafe {
                CFStringCreateWithBytes(
                    std::ptr::null(),
                    s.as_ptr(),
                    s.len() as isize,
                    K_CF_STRING_ENCODING_UTF8,
                    0,
                )
            };
            if ptr.is_null() {
                None
            } else {
                Some(Self(ptr))
            }
        }
    }

    impl Drop for CfString {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe { CFRelease(self.0) };
            }
        }
    }

    #[derive(Default)]
    pub(super) struct MacOsBackend {
        assertion_id: Option<IOPMAssertionID>,
    }

    impl AwakeBackend for MacOsBackend {
        fn acquire(&mut self) -> Result<(), AcquireError> {
            if self.assertion_id.is_some() {
                return Ok(());
            }
            let ty = CfString::new(ASSERTION_TYPE)
                .ok_or_else(|| AcquireError::Failed("Could not allocate assertion type.".into()))?;
            let name = CfString::new(ASSERTION_NAME)
                .ok_or_else(|| AcquireError::Failed("Could not allocate assertion name.".into()))?;
            let mut id: IOPMAssertionID = 0;
            let rc = unsafe {
                IOPMAssertionCreateWithName(ty.0, K_IOPM_ASSERTION_LEVEL_ON, name.0, &mut id)
            };
            if rc != K_IO_RETURN_SUCCESS {
                return Err(AcquireError::Failed(format!(
                    "macOS rejected the keep-awake assertion (IOReturn {rc:#x})."
                )));
            }
            self.assertion_id = Some(id);
            Ok(())
        }

        fn release(&mut self) {
            if let Some(id) = self.assertion_id.take() {
                unsafe {
                    let _ = IOPMAssertionRelease(id);
                }
            }
        }

        fn default_note(&self) -> Option<String> {
            Some(
                "On a laptop, closing the lid can still put this Mac to sleep unless it is on power with an external display."
                    .into(),
            )
        }
    }

    impl Drop for MacOsBackend {
        fn drop(&mut self) {
            self.release();
        }
    }
}

#[cfg(target_os = "windows")]
mod windows {
    use std::sync::mpsc;
    use std::thread::JoinHandle;

    use super::{AcquireError, AwakeBackend};

    const ES_CONTINUOUS: u32 = 0x8000_0000;
    const ES_SYSTEM_REQUIRED: u32 = 0x0000_0001;

    #[link(name = "kernel32")]
    extern "system" {
        fn SetThreadExecutionState(es_flags: u32) -> u32;
    }

    #[derive(Default)]
    pub(super) struct WindowsBackend {
        stop_tx: Option<mpsc::Sender<()>>,
        worker: Option<JoinHandle<()>>,
    }

    impl AwakeBackend for WindowsBackend {
        fn acquire(&mut self) -> Result<(), AcquireError> {
            if self.worker.is_some() {
                return Ok(());
            }
            let (stop_tx, stop_rx) = mpsc::channel::<()>();
            let (ready_tx, ready_rx) = mpsc::channel::<Result<(), String>>();
            let handle = std::thread::Builder::new()
                .name("spoolbook-keep-awake".into())
                .spawn(move || {
                    let prev = unsafe { SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED) };
                    if prev == 0 {
                        let _ = ready_tx.send(Err(
                            "Windows rejected SetThreadExecutionState.".into(),
                        ));
                        return;
                    }
                    let _ = ready_tx.send(Ok(()));
                    let _ = stop_rx.recv();
                    unsafe {
                        let _ = SetThreadExecutionState(ES_CONTINUOUS);
                    }
                })
                .map_err(|e| AcquireError::Failed(format!("Could not start keep-awake thread: {e}")))?;

            match ready_rx.recv() {
                Ok(Ok(())) => {
                    self.stop_tx = Some(stop_tx);
                    self.worker = Some(handle);
                    Ok(())
                }
                Ok(Err(msg)) => {
                    let _ = handle.join();
                    Err(AcquireError::Failed(msg))
                }
                Err(_) => {
                    let _ = handle.join();
                    Err(AcquireError::Failed("Keep-awake thread exited unexpectedly.".into()))
                }
            }
        }

        fn release(&mut self) {
            self.stop_tx.take();
            if let Some(handle) = self.worker.take() {
                let _ = handle.join();
            }
        }

        fn default_note(&self) -> Option<String> {
            Some("On a laptop, closing the lid can still put this computer to sleep.".into())
        }
    }

    impl Drop for WindowsBackend {
        fn drop(&mut self) {
            self.release();
        }
    }
}

#[cfg(target_os = "linux")]
mod linux {
    use std::io::ErrorKind;
    use std::process::{Child, Command, Stdio};

    use super::{AcquireError, AwakeBackend};

    #[derive(Default)]
    pub(super) struct LinuxBackend {
        child: Option<Child>,
    }

    impl AwakeBackend for LinuxBackend {
        fn acquire(&mut self) -> Result<(), AcquireError> {
            if let Some(child) = self.child.as_mut() {
                if matches!(child.try_wait(), Ok(None)) {
                    return Ok(());
                }
                self.child = None;
            }
            match Command::new("systemd-inhibit")
                .args([
                    "--what=sleep",
                    "--who=SpoolBook",
                    "--why=SpoolBook Hub is running",
                    "sleep",
                    "infinity",
                ])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
            {
                Ok(child) => {
                    self.child = Some(child);
                    Ok(())
                }
                Err(e) if e.kind() == ErrorKind::NotFound => Err(AcquireError::Unavailable(
                    "systemd-inhibit is not installed on this computer, so SpoolBook cannot prevent sleep."
                        .into(),
                )),
                Err(e) => Err(AcquireError::Unavailable(format!(
                    "Could not start systemd-inhibit ({e}), so SpoolBook cannot prevent sleep."
                ))),
            }
        }

        fn release(&mut self) {
            if let Some(mut child) = self.child.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
        }

        fn default_note(&self) -> Option<String> {
            Some("On a laptop, closing the lid can still put this computer to sleep.".into())
        }
    }

    impl Drop for LinuxBackend {
        fn drop(&mut self) {
            self.release();
        }
    }
}

#[cfg(test)]
mod tests {
    use std::sync::{
        atomic::{AtomicUsize, Ordering},
        Arc,
    };

    use super::*;

    #[derive(Clone, Default)]
    struct FakeCounters {
        acquires: Arc<AtomicUsize>,
        releases: Arc<AtomicUsize>,
    }

    struct FakeBackend {
        counters: FakeCounters,
        unavailable: Option<String>,
        note: Option<String>,
    }

    impl FakeBackend {
        fn ok(counters: FakeCounters) -> Self {
            Self {
                counters,
                unavailable: None,
                note: Some("Laptop lid note".into()),
            }
        }

        fn unavailable(counters: FakeCounters, msg: &str) -> Self {
            Self {
                counters,
                unavailable: Some(msg.into()),
                note: Some("Laptop lid note".into()),
            }
        }
    }

    impl AwakeBackend for FakeBackend {
        fn acquire(&mut self) -> Result<(), AcquireError> {
            if let Some(msg) = &self.unavailable {
                return Err(AcquireError::Unavailable(msg.clone()));
            }
            self.counters.acquires.fetch_add(1, Ordering::SeqCst);
            Ok(())
        }

        fn release(&mut self) {
            self.counters.releases.fetch_add(1, Ordering::SeqCst);
        }

        fn default_note(&self) -> Option<String> {
            self.note.clone()
        }
    }

    #[test]
    fn state_machine_tracks_hub_and_enabled_transitions() {
        let counters = FakeCounters::default();
        let mut ctrl = KeepAwakeController::new(false, Box::new(FakeBackend::ok(counters.clone())));

        assert_eq!(ctrl.status().enabled, false);
        assert_eq!(ctrl.status().active, false);

        // Enabled while Hub is off: stays inactive.
        let s = ctrl.sync(true, false).unwrap();
        assert_eq!(s.enabled, true);
        assert_eq!(s.active, false);
        assert_eq!(counters.acquires.load(Ordering::SeqCst), 0);

        // Hub starts while enabled: acquires assertion.
        let s = ctrl.sync(true, true).unwrap();
        assert_eq!(s.enabled, true);
        assert_eq!(s.active, true);
        assert_eq!(counters.acquires.load(Ordering::SeqCst), 1);

        // Repeated sync while already active does not acquire twice.
        let s = ctrl.sync(true, true).unwrap();
        assert_eq!(s.active, true);
        assert_eq!(counters.acquires.load(Ordering::SeqCst), 1);

        // Hub turns off: releases assertion, setting remains enabled.
        let s = ctrl.sync(true, false).unwrap();
        assert_eq!(s.enabled, true);
        assert_eq!(s.active, false);
        assert_eq!(counters.releases.load(Ordering::SeqCst), 1);

        // Hub turns back on: re-takes assertion.
        let s = ctrl.sync(true, true).unwrap();
        assert_eq!(s.active, true);
        assert_eq!(counters.acquires.load(Ordering::SeqCst), 2);

        // Disabled while Hub is on: releases assertion.
        let s = ctrl.sync(false, true).unwrap();
        assert_eq!(s.enabled, false);
        assert_eq!(s.active, false);
        assert_eq!(counters.releases.load(Ordering::SeqCst), 2);
    }

    #[test]
    fn quit_and_drop_release_active_assertion() {
        let counters = FakeCounters::default();
        let mut ctrl = KeepAwakeController::new(true, Box::new(FakeBackend::ok(counters.clone())));
        ctrl.sync(true, true).unwrap();
        assert_eq!(counters.acquires.load(Ordering::SeqCst), 1);
        assert_eq!(counters.releases.load(Ordering::SeqCst), 0);

        ctrl.on_quit();
        assert_eq!(ctrl.status().active, false);
        assert_eq!(counters.releases.load(Ordering::SeqCst), 1);

        // Second quit / drop does not double-release.
        drop(ctrl);
        assert_eq!(counters.releases.load(Ordering::SeqCst), 1);

        // Dropping an active controller releases automatically.
        let counters2 = FakeCounters::default();
        {
            let mut ctrl2 = KeepAwakeController::new(true, Box::new(FakeBackend::ok(counters2.clone())));
            ctrl2.sync(true, true).unwrap();
            assert_eq!(counters2.releases.load(Ordering::SeqCst), 0);
        }
        assert_eq!(counters2.releases.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn unavailable_backend_reports_inactive_with_note() {
        let counters = FakeCounters::default();
        let mut ctrl = KeepAwakeController::new(
            false,
            Box::new(FakeBackend::unavailable(
                counters.clone(),
                "systemd-inhibit is not installed on this computer.",
            )),
        );

        let s = ctrl.sync(true, true).unwrap();
        assert_eq!(s.enabled, true);
        assert_eq!(s.active, false);
        assert_eq!(
            s.note.as_deref(),
            Some("systemd-inhibit is not installed on this computer.")
        );

        // Turning it back off restores the default note.
        let s = ctrl.sync(false, true).unwrap();
        assert_eq!(s.enabled, false);
        assert_eq!(s.active, false);
        assert_eq!(s.note.as_deref(), Some("Laptop lid note"));
    }

    #[cfg(target_os = "macos")]
    #[test]
    #[ignore = "requires macOS PowerManagement Mach service (blocked inside agent sandbox); run with --ignored on host"]
    fn macos_assertion_appears_and_clears_in_pmset() {
        let mut ctrl = KeepAwakeController::new_platform(false);
        let s = ctrl.sync(true, true).unwrap();
        assert!(s.active);

        let out_on = std::process::Command::new("pmset")
            .args(["-g", "assertions"])
            .output()
            .expect("pmset should run on macOS");
        let text_on = String::from_utf8_lossy(&out_on.stdout);
        assert!(
            text_on.contains("SpoolBook Hub is running")
                && text_on.contains("PreventSystemSleep"),
            "expected SpoolBook PreventSystemSleep assertion in pmset output, got:\n{text_on}"
        );

        let s = ctrl.sync(false, true).unwrap();
        assert!(!s.active);

        let out_off = std::process::Command::new("pmset")
            .args(["-g", "assertions"])
            .output()
            .expect("pmset should run on macOS");
        let text_off = String::from_utf8_lossy(&out_off.stdout);
        assert!(
            !text_off.contains("SpoolBook Hub is running"),
            "expected SpoolBook assertion to be cleared after release, got:\n{text_off}"
        );
    }
}
