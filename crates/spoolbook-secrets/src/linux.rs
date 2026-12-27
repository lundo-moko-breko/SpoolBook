//! Linux: the desktop keyring, else private files. The rules live in `Vault`, which
//! takes the keyring as a trait so they can be tested on any system.

use crate::Error;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// After someone dismisses the "unlock your keyring" window, reading doesn't open it
/// again for this long: printers are read every few seconds.
const ASK_AGAIN_AFTER: Duration = Duration::from_secs(600);

pub(crate) trait Ring {
    fn get(&self, service: &str, name: &str) -> Result<String, Error>;
    fn set(&self, service: &str, name: &str, value: &str) -> Result<(), Error>;
    fn delete(&self, service: &str, name: &str) -> Result<(), Error>;
    /// Where 0.4.1 and older kept secrets: memory that a restart clears.
    fn old_get(&self, service: &str, name: &str) -> Option<String>;
    fn old_delete(&self, service: &str, name: &str);
}

#[derive(Default)]
struct Seen {
    values: HashMap<(String, String), String>,
    denied: Option<(Instant, Error)>,
}

pub(crate) struct Vault<R> {
    ring: R,
    dir: PathBuf,
    // Held while the keyring is asked, so several readers never open several windows.
    seen: Mutex<Seen>,
}

impl<R: Ring> Vault<R> {
    pub(crate) fn new(ring: R, dir: PathBuf) -> Self {
        Vault { ring, dir, seen: Mutex::default() }
    }

    fn file(&self, service: &str, name: &str) -> PathBuf {
        self.dir.join(hex::encode(Sha256::digest(format!("{service}\0{name}"))))
    }

    /// An empty note that the keyring has this one, so a keyring that can't be reached
    /// is never mistaken for "nothing saved".
    fn note(&self, service: &str, name: &str) -> PathBuf {
        self.file(service, name).with_extension("in-keyring")
    }

    fn seen(&self) -> std::sync::MutexGuard<'_, Seen> {
        self.seen.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub(crate) fn get(&self, service: &str, name: &str) -> Result<String, Error> {
        let key = (service.to_string(), name.to_string());
        let mut seen = self.seen();
        if let Some(v) = seen.values.get(&key) {
            return Ok(v.clone());
        }
        // A file only exists when the keyring couldn't take the newest value, so it wins.
        let value = match std::fs::read_to_string(self.file(service, name)) {
            Ok(v) => v,
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(Error::Denied(format!("couldn't read the saved secret: {e}"))),
            Err(_) => {
                if let Some((at, e)) = &seen.denied {
                    if at.elapsed() < ASK_AGAIN_AFTER {
                        return Err(e.clone());
                    }
                }
                match self.ring.get(service, name) {
                    Ok(v) => v,
                    Err(e) => {
                        if matches!(e, Error::Denied(_)) {
                            seen.denied = Some((Instant::now(), e.clone()));
                            return Err(e);
                        }
                        // Bring over what an older version still holds since the last restart.
                        let Some(old) = self.ring.old_get(service, name) else {
                            let lost = matches!(e, Error::Unavailable(_)) && self.note(service, name).exists();
                            return Err(if lost { e } else { Error::NoEntry });
                        };
                        if self.store(service, name, &old).is_ok() {
                            self.ring.old_delete(service, name);
                        }
                        old
                    }
                }
            }
        };
        seen.values.insert(key, value.clone());
        Ok(value)
    }

    pub(crate) fn set(&self, service: &str, name: &str, value: &str) -> Result<(), Error> {
        let mut seen = self.seen();
        self.store(service, name, value)?;
        self.ring.old_delete(service, name);
        seen.denied = None;
        seen.values.insert((service.into(), name.into()), value.into());
        Ok(())
    }

    fn store(&self, service: &str, name: &str, value: &str) -> Result<(), Error> {
        let file = self.file(service, name);
        match self.ring.set(service, name, value) {
            Ok(()) => {
                let _ = write_private(&self.note(service, name), "");
                remove(&file)
            }
            Err(Error::Unavailable(_)) => write_private(&file, value).map_err(|e| Error::Denied(format!("couldn't save the secret in a private file: {e}"))),
            Err(e) => Err(e),
        }
    }

    pub(crate) fn delete(&self, service: &str, name: &str) -> Result<(), Error> {
        let mut seen = self.seen();
        seen.values.remove(&(service.to_string(), name.to_string()));
        self.ring.old_delete(service, name);
        remove(&self.file(service, name))?;
        let note = self.note(service, name);
        match self.ring.delete(service, name) {
            Ok(()) | Err(Error::NoEntry) => remove(&note),
            // No keyring here: the file was the only copy.
            Err(Error::Unavailable(_)) if !note.exists() => Ok(()),
            Err(e) => Err(e),
        }
    }
}

fn remove(file: &Path) -> Result<(), Error> {
    match std::fs::remove_file(file) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(Error::Denied(format!("couldn't remove the saved secret: {e}"))),
        _ => Ok(()),
    }
}

/// Written beside the old file and moved over it, and private from the first byte.
fn write_private(file: &Path, value: &str) -> std::io::Result<()> {
    use std::io::Write;
    let dir = file.parent().expect("a file in a folder");
    let mut folder = std::fs::DirBuilder::new();
    folder.recursive(true);
    let mut open = std::fs::OpenOptions::new();
    open.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
        folder.mode(0o700);
        open.mode(0o600);
    }
    folder.create(dir)?;
    let part = file.with_extension("part");
    let _ = std::fs::remove_file(&part);
    let mut f = open.open(&part)?;
    f.write_all(value.as_bytes())?;
    f.sync_all()?;
    std::fs::rename(&part, file)
}

#[cfg(target_os = "linux")]
pub(crate) struct Desktop;

#[cfg(target_os = "linux")]
impl Ring for Desktop {
    fn get(&self, service: &str, name: &str) -> Result<String, Error> {
        Ok(keyring::Entry::new(service, name)?.get_password()?)
    }
    fn set(&self, service: &str, name: &str, value: &str) -> Result<(), Error> {
        Ok(keyring::Entry::new(service, name)?.set_password(value)?)
    }
    fn delete(&self, service: &str, name: &str) -> Result<(), Error> {
        Ok(keyring::Entry::new(service, name)?.delete_credential()?)
    }
    fn old_get(&self, service: &str, name: &str) -> Option<String> {
        use keyring::credential::CredentialApi;
        keyring::keyutils::KeyutilsCredential::new_with_target(None, service, name).ok()?.get_password().ok()
    }
    fn old_delete(&self, service: &str, name: &str) {
        use keyring::credential::CredentialApi;
        if let Ok(c) = keyring::keyutils::KeyutilsCredential::new_with_target(None, service, name) {
            let _ = c.delete_credential();
        }
    }
}

#[cfg(target_os = "linux")]
pub(crate) fn shared() -> &'static Vault<Desktop> {
    static VAULT: std::sync::OnceLock<Vault<Desktop>> = std::sync::OnceLock::new();
    VAULT.get_or_init(|| {
        let data = std::env::var_os("XDG_DATA_HOME")
            .map(PathBuf::from)
            .filter(|p| p.is_absolute())
            .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".local/share")))
            .unwrap_or_else(|| PathBuf::from("/var/lib"));
        Vault::new(Desktop, data.join("spoolbook/secrets"))
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::{Cell, RefCell};

    #[derive(Clone, Copy, PartialEq)]
    enum State {
        Open,
        Locked,
        Missing,
    }

    struct Fake {
        state: Cell<State>,
        saved: RefCell<HashMap<String, String>>,
        old: RefCell<HashMap<String, String>>,
        asked: Cell<u32>,
    }

    impl Fake {
        fn new(state: State) -> Fake {
            Fake { state: Cell::new(state), saved: RefCell::default(), old: RefCell::default(), asked: Cell::new(0) }
        }
        fn check(&self) -> Result<(), Error> {
            self.asked.set(self.asked.get() + 1);
            match self.state.get() {
                State::Open => Ok(()),
                State::Locked => Err(Error::Denied("locked".into())),
                State::Missing => Err(Error::Unavailable("no keyring".into())),
            }
        }
    }

    impl Ring for Fake {
        fn get(&self, _: &str, name: &str) -> Result<String, Error> {
            self.check()?;
            self.saved.borrow().get(name).cloned().ok_or(Error::NoEntry)
        }
        fn set(&self, _: &str, name: &str, value: &str) -> Result<(), Error> {
            self.check()?;
            self.saved.borrow_mut().insert(name.into(), value.into());
            Ok(())
        }
        fn delete(&self, _: &str, name: &str) -> Result<(), Error> {
            self.check()?;
            self.saved.borrow_mut().remove(name).map(|_| ()).ok_or(Error::NoEntry)
        }
        fn old_get(&self, _: &str, name: &str) -> Option<String> {
            self.old.borrow().get(name).cloned()
        }
        fn old_delete(&self, _: &str, name: &str) {
            self.old.borrow_mut().remove(name);
        }
    }

    fn vault(state: State) -> (tempfile::TempDir, Vault<Fake>) {
        let dir = tempfile::tempdir().unwrap();
        let v = Vault::new(Fake::new(state), dir.path().join("secrets"));
        (dir, v)
    }

    /// The same disk and keyring after SpoolBook starts again.
    fn restart(v: Vault<Fake>) -> Vault<Fake> {
        v.ring.old.borrow_mut().clear();
        Vault::new(v.ring, v.dir)
    }

    #[test]
    fn a_keyring_keeps_the_secret_and_no_file_holds_it() {
        let (_d, v) = vault(State::Open);
        v.set("s", "code", "1234").unwrap();
        for f in std::fs::read_dir(&v.dir).unwrap() {
            assert_eq!(f.unwrap().metadata().unwrap().len(), 0);
        }
        let v = restart(v);
        assert_eq!(v.get("s", "code").unwrap(), "1234");
        v.delete("s", "code").unwrap();
        v.delete("s", "code").unwrap();
        assert_eq!(v.get("s", "code"), Err(Error::NoEntry));
    }

    #[test]
    fn without_a_keyring_a_private_file_keeps_it() {
        let (_d, v) = vault(State::Missing);
        assert_eq!(v.get("s", "code"), Err(Error::NoEntry));
        v.set("s", "code", "1234").unwrap();
        v.set("s", "code", "5678").unwrap();
        let v = restart(v);
        assert_eq!(v.get("s", "code").unwrap(), "5678");
        assert_eq!(v.get("other", "code"), Err(Error::NoEntry));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = |p: &Path| std::fs::metadata(p).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode(&v.dir), 0o700);
            assert_eq!(mode(&v.file("s", "code")), 0o600);
        }
        v.delete("s", "code").unwrap();
        assert!(!v.file("s", "code").exists());
    }

    #[test]
    fn a_keyring_that_is_not_up_yet_is_not_the_same_as_nothing_saved() {
        let (_d, v) = vault(State::Open);
        v.set("s", "key", "1234").unwrap();
        v.ring.state.set(State::Missing);
        let v = restart(v);
        assert!(matches!(v.get("s", "key"), Err(Error::Unavailable(_))));
        assert!(matches!(v.delete("s", "key"), Err(Error::Unavailable(_))));
        v.ring.state.set(State::Open);
        assert_eq!(v.get("s", "key").unwrap(), "1234");
    }

    #[test]
    fn a_locked_keyring_never_falls_back_to_a_file() {
        let (_d, v) = vault(State::Locked);
        assert!(matches!(v.set("s", "code", "1234"), Err(Error::Denied(_))));
        assert!(!v.dir.exists());
    }

    #[test]
    fn a_dismissed_unlock_window_does_not_come_back_on_every_read() {
        let (_d, v) = vault(State::Locked);
        for _ in 0..5 {
            assert!(matches!(v.get("s", "code"), Err(Error::Denied(_))));
        }
        assert_eq!(v.ring.asked.get(), 1);
        // Saving asks again, and reading works from then on.
        v.ring.state.set(State::Open);
        v.set("s", "code", "1234").unwrap();
        v.ring.saved.borrow_mut().insert("two".into(), "x".into());
        assert_eq!(v.get("s", "two").unwrap(), "x");
    }

    #[test]
    fn a_newer_file_wins_over_the_keyring_until_the_next_save() {
        let (_d, v) = vault(State::Open);
        v.set("s", "code", "old").unwrap();
        v.ring.state.set(State::Missing);
        v.set("s", "code", "new").unwrap();
        v.ring.state.set(State::Open);
        let v = restart(v);
        assert_eq!(v.get("s", "code").unwrap(), "new");
        v.set("s", "code", "newest").unwrap();
        assert!(!v.file("s", "code").exists());
        assert_eq!(restart(v).get("s", "code").unwrap(), "newest");
    }

    #[test]
    fn secrets_from_an_older_version_move_over() {
        for state in [State::Open, State::Missing] {
            let (_d, v) = vault(state);
            v.ring.old.borrow_mut().insert("code".into(), "1234".into());
            assert_eq!(v.get("s", "code").unwrap(), "1234");
            assert!(v.ring.old.borrow().is_empty());
            assert_eq!(restart(v).get("s", "code").unwrap(), "1234");
        }
        // Forgetting one forgets the old copy too.
        let (_d, v) = vault(State::Open);
        v.ring.old.borrow_mut().insert("code".into(), "1234".into());
        v.delete("s", "code").unwrap();
        assert_eq!(v.get("s", "code"), Err(Error::NoEntry));
    }
}
