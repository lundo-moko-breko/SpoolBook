//! Moves a library to another folder without ever risking it.
//!
//! Everything is copied and each copy is read back and compared. The old
//! folder is never changed until the new one is in use; then only its
//! `library.json` gets another name, so no computer keeps writing there. Until
//! the last step the copies sit in a hidden folder of the new place, which
//! can be thrown away at any time.

use std::collections::BTreeMap;
use std::fs::{self, File, OpenOptions};
use std::io::{ErrorKind, Read, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use serde_json::{Map, Value};
use sha2::{Digest, Sha256};

use crate::library::{now_rfc3339, to_pretty, LIBRARY_FILE};
use crate::{Error, Result};

/// What `library.json` is called in a library that was moved away.
pub const MOVED_FILE: &str = "library.moved.json";
const STAGING: &str = ".spoolbook-moving";
/// Some disks and shares keep times this coarsely.
const COARSE: Duration = Duration::from_secs(3);

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Size {
    pub files: u64,
    pub bytes: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Seen {
    len: u64,
    modified: Option<SystemTime>,
}

#[derive(Debug, Clone)]
struct Copied {
    seen: Seen,
    at: SystemTime,
    hash: [u8; 32],
}

/// Where a library went, from the note left in its old folder.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct MovedTo {
    pub to: String,
    pub at: String,
}

fn invalid(m: impl Into<String>) -> Error {
    Error::Invalid(m.into())
}

/// Files that systems make for themselves, and our own unfinished writes.
fn clutter(name: &str) -> bool {
    name.ends_with(".sbtmp") || name.starts_with("._") || matches!(name, ".DS_Store" | "Thumbs.db" | "desktop.ini" | ".localized") || name == STAGING
}

/// Every file under `root`, hidden ones too (the Trash is one).
fn scan(root: &Path) -> Result<BTreeMap<PathBuf, Seen>> {
    let mut out = BTreeMap::new();
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let entries = match fs::read_dir(&dir) {
            Ok(r) => r,
            // Removed while we were looking.
            Err(e) if e.kind() == ErrorKind::NotFound && dir != root => continue,
            Err(e) => return Err(Error::io(&dir, e)),
        };
        for e in entries {
            let e = e.map_err(|x| Error::io(&dir, x))?;
            let (path, name) = (e.path(), e.file_name().to_string_lossy().into_owned());
            if clutter(&name) {
                continue;
            }
            let rel = path.strip_prefix(root).expect("found under root").to_path_buf();
            if name.starts_with('.') && name.ends_with(".icloud") {
                return Err(invalid(format!("{} is still only in iCloud. Open the library's folder in Finder, choose Download Now, and try again.", rel.display())));
            }
            let kind = e.file_type().map_err(|x| Error::io(&path, x))?;
            if kind.is_dir() {
                stack.push(path);
            } else if kind.is_file() {
                match e.metadata() {
                    Ok(m) => drop(out.insert(rel, Seen { len: m.len(), modified: m.modified().ok() })),
                    Err(x) if x.kind() == ErrorKind::NotFound => {}
                    Err(x) => return Err(Error::io(&path, x)),
                }
            } else {
                return Err(invalid(format!("{} is a link to another place, which can't be moved along. Put the real folder or file there first.", rel.display())));
            }
        }
    }
    Ok(out)
}

/// How much there is to move. Also finds what can't be moved, before anything starts.
pub fn size(from: &Path) -> Result<Size> {
    let all = scan(from)?;
    Ok(Size { files: all.len() as u64, bytes: all.values().map(|s| s.len).sum() })
}

/// Whether `to` can take the library in `from`.
pub fn check_target(from: &Path, to: &Path) -> Result<()> {
    let real = |p: &Path| p.canonicalize().map_err(|e| Error::io(p, e));
    let (f, t) = (real(from)?, real(to)?);
    if !t.is_dir() {
        return Err(invalid("Pick a folder to move the library to."));
    }
    if f == t {
        return Err(invalid("The library is already in that folder."));
    }
    if t.starts_with(&f) || f.starts_with(&t) {
        return Err(invalid("Pick a folder that isn't inside the library's folder, or around it."));
    }
    for e in fs::read_dir(&t).map_err(|e| Error::io(&t, e))? {
        let name = e.map_err(|e| Error::io(&t, e))?.file_name().to_string_lossy().into_owned();
        if !clutter(&name) {
            return Err(invalid(format!("That folder isn't empty ({name}). Pick an empty one.")));
        }
    }
    Ok(())
}

/// The file's fingerprint, and its bytes to `each` on the way.
fn read_all(path: &Path, mut each: impl FnMut(&[u8]) -> Result<()>) -> Result<[u8; 32]> {
    let mut f = File::open(path).map_err(|e| Error::io(path, e))?;
    let (mut hash, mut buf) = (Sha256::new(), vec![0u8; 512 * 1024]);
    loop {
        match f.read(&mut buf) {
            Ok(0) => return Ok(hash.finalize().into()),
            Ok(n) => {
                hash.update(&buf[..n]);
                each(&buf[..n])?;
            }
            Err(e) if e.kind() == ErrorKind::Interrupted => {}
            Err(e) => return Err(Error::io(path, e)),
        }
    }
}

fn gone(e: &Error) -> bool {
    matches!(e, Error::Io { source, .. } if source.kind() == ErrorKind::NotFound)
}

/// A move under way. Dropping it before [`Move::place`] throws the copies away.
pub struct Move {
    from: PathBuf,
    to: PathBuf,
    done: BTreeMap<PathBuf, Copied>,
    /// Top-level names that were put in place.
    placed: Vec<PathBuf>,
    kept: bool,
}

impl Move {
    pub fn begin(from: &Path, to: &Path) -> Result<Move> {
        check_target(from, to)?;
        let staging = to.join(STAGING);
        // Copies from a move that was cut off, by a crash for example.
        if staging.exists() {
            fs::remove_dir_all(&staging).map_err(|e| Error::io(&staging, e))?;
        }
        fs::create_dir(&staging).map_err(|e| Error::io(&staging, e))?;
        Ok(Move { from: from.into(), to: to.into(), done: BTreeMap::new(), placed: Vec::new(), kept: false })
    }

    /// Copies what is new or changed since the last time, and checks each
    /// copy. Returns how many files that were. `tick` hears how far it is
    /// (files and bytes that are right, of all there are) and stops it by
    /// answering false.
    pub fn copy(&mut self, mut tick: impl FnMut(Size, Size) -> bool) -> Result<usize> {
        let staging = self.to.join(STAGING);
        let now = scan(&self.from)?;
        let removed: Vec<PathBuf> = self.done.keys().filter(|p| !now.contains_key(*p)).cloned().collect();
        for p in removed {
            let copy = staging.join(&p);
            fs::remove_file(&copy).map_err(|e| Error::io(&copy, e))?;
            self.done.remove(&p);
        }
        let all = Size { files: now.len() as u64, bytes: now.values().map(|s| s.len).sum() };
        let todo: Vec<(PathBuf, Seen)> = now.into_iter().filter(|(p, s)| self.done.get(p).is_none_or(|c| changed(c, s))).collect();
        let mut so_far = Size { files: all.files - todo.len() as u64, bytes: all.bytes - todo.iter().map(|(_, s)| s.len).sum::<u64>() };
        let mut copied = 0;
        for (rel, seen) in todo {
            let start = so_far.bytes;
            let mut stop = !tick(so_far, all);
            if !stop {
                let (src, dst) = (self.from.join(&rel), staging.join(&rel));
                let result = self.copy_one(&src, &dst, &rel, seen, |n| {
                    so_far.bytes = start + n.min(seen.len);
                    stop = !tick(so_far, all);
                    !stop
                });
                match result {
                    Ok(()) => copied += 1,
                    Err(_) if stop => {}
                    // Removed while we were copying it.
                    Err(e) if gone(&e) && !src.exists() => {
                        let _ = fs::remove_file(&dst);
                        self.done.remove(&rel);
                    }
                    Err(e) => return Err(e),
                }
            }
            if stop {
                return Err(invalid("The move was stopped. Nothing changed."));
            }
            so_far = Size { files: so_far.files + 1, bytes: start + seen.len };
        }
        tick(so_far, all);
        Ok(copied)
    }

    fn copy_one(&mut self, src: &Path, dst: &Path, rel: &Path, seen: Seen, mut tick: impl FnMut(u64) -> bool) -> Result<()> {
        let at = SystemTime::now();
        if self.done.remove(rel).is_some() {
            fs::remove_file(dst).map_err(|e| Error::io(dst, e))?;
        }
        let dir = dst.parent().expect("inside the staging folder");
        fs::create_dir_all(dir).map_err(|e| Error::io(dir, e))?;
        // A new file each time: on a disk that ignores upper and lower case,
        // two names that differ only in that must not end up as one file.
        let mut out = OpenOptions::new().write(true).create_new(true).open(dst).map_err(|e| match e.kind() {
            ErrorKind::AlreadyExists => invalid(format!("{} and another file have the same name in the new place, which doesn't tell upper and lower case apart.", rel.display())),
            _ => Error::io(dst, e),
        })?;
        let mut n = 0u64;
        let hash = read_all(src, |b| {
            out.write_all(b).map_err(|e| match e.kind() {
                ErrorKind::StorageFull => invalid("The new place is full. Nothing changed."),
                _ => Error::io(dst, e),
            })?;
            n += b.len() as u64;
            if tick(n) { Ok(()) } else { Err(invalid("stopped")) }
        })?;
        if let Some(m) = seen.modified {
            let _ = out.set_modified(m);
        }
        out.sync_all().map_err(|e| Error::io(dst, e))?;
        drop(out);
        if read_all(dst, |_| Ok(()))? != hash {
            return Err(invalid(format!("{} didn't arrive whole in the new place. Check that disk. Nothing changed.", rel.display())));
        }
        self.done.insert(rel.into(), Copied { seen, at, hash });
        Ok(())
    }

    /// Puts the copies in place, `library.json` last. Nothing may be writing
    /// to the library from the last [`Move::copy`] until this is done.
    pub fn place(&mut self) -> Result<()> {
        let staging = self.to.join(STAGING);
        if !self.done.contains_key(Path::new(LIBRARY_FILE)) {
            return Err(invalid("The library's folder can't be read any more. Nothing changed."));
        }
        // Someone may have used the folder in the meantime.
        check_target(&self.from, &self.to)?;
        let mut names: Vec<PathBuf> = Vec::new();
        for e in fs::read_dir(&staging).map_err(|e| Error::io(&staging, e))? {
            names.push(e.map_err(|e| Error::io(&staging, e))?.file_name().into());
        }
        names.sort_by_key(|n| n == Path::new(LIBRARY_FILE));
        for n in names {
            let dst = self.to.join(&n);
            fs::rename(staging.join(&n), &dst).map_err(|e| Error::io(&dst, e))?;
            self.placed.push(n);
        }
        Ok(())
    }

    /// The new library is in use: from here on its files stay.
    pub fn keep(&mut self) {
        self.kept = true;
        let _ = fs::remove_dir(self.to.join(STAGING));
    }

    /// Brings over what something still wrote to the old folder after the
    /// last copy. Returns the files that changed in both places, which stay
    /// as they are in each.
    pub fn sweep(&mut self) -> Result<Vec<PathBuf>> {
        let mut both = Vec::new();
        for (rel, seen) in scan(&self.from)? {
            if rel == Path::new(LIBRARY_FILE) || rel == Path::new(MOVED_FILE) {
                continue;
            }
            let before = self.done.get(&rel).cloned();
            if before.as_ref().is_some_and(|c| !changed(c, &seen)) {
                continue;
            }
            let (src, dst) = (self.from.join(&rel), self.to.join(&rel));
            let at = SystemTime::now();
            let hash = match read_all(&src, |_| Ok(())) {
                Ok(h) => h,
                Err(e) if gone(&e) => continue,
                Err(e) => return Err(e),
            };
            if before.as_ref().is_some_and(|c| c.hash == hash) {
                self.done.insert(rel, Copied { seen, at, hash });
                continue;
            }
            let there = match read_all(&dst, |_| Ok(())) {
                Ok(h) => Some(h),
                Err(e) if gone(&e) => None,
                Err(e) => return Err(e),
            };
            if there == Some(hash) {
                self.done.insert(rel, Copied { seen, at, hash });
                continue;
            }
            // Only over what we put there ourselves. Changed or deleted since: leave it.
            if there != before.as_ref().map(|c| c.hash) {
                both.push(rel);
                continue;
            }
            let part = dst.with_file_name(format!(".{}.moving.sbtmp", dst.file_name().unwrap_or_default().to_string_lossy()));
            let _ = fs::remove_file(&part);
            self.copy_one(&src, &part, &rel_part(&rel), seen, |_| true)?;
            let copied = self.done.remove(&rel_part(&rel)).expect("just copied");
            fs::rename(&part, &dst).map_err(|e| Error::io(&dst, e))?;
            self.done.insert(rel, copied);
        }
        Ok(both)
    }
}

fn rel_part(rel: &Path) -> PathBuf {
    rel.with_file_name(format!(".{}.moving.sbtmp", rel.file_name().unwrap_or_default().to_string_lossy()))
}

/// A file written close to when it was copied may have changed within the
/// same tick of the clock, so it counts as changed.
fn changed(c: &Copied, now: &Seen) -> bool {
    c.seen != *now || now.modified.is_none_or(|m| m + COARSE >= c.at)
}

impl Drop for Move {
    fn drop(&mut self) {
        if self.kept {
            return;
        }
        // Back into the staging folder first: from the moment `library.json`
        // is away, nothing takes what's left for a library.
        let staging = self.to.join(STAGING);
        for n in self.placed.drain(..).rev() {
            let _ = fs::rename(self.to.join(&n), staging.join(&n));
        }
        let _ = fs::remove_dir_all(&staging);
    }
}

/// Marks the old folder as moved. Its files all stay, as a backup; giving
/// `library.moved.json` its old name back makes it a library again.
pub fn retire(from: &Path, to: &Path) -> Result<()> {
    let (old, new) = (from.join(LIBRARY_FILE), from.join(MOVED_FILE));
    let bytes = fs::read(&old).map_err(|e| Error::io(&old, e))?;
    let mut info: Map<String, Value> = serde_json::from_slice(&bytes).map_err(|source| Error::Json { path: LIBRARY_FILE.into(), source })?;
    info.insert("moved_to".into(), to.display().to_string().into());
    info.insert("moved_at".into(), now_rfc3339().into());
    let mut f = File::create(&new).map_err(|e| Error::io(&new, e))?;
    f.write_all(&to_pretty(&info)?).and_then(|_| f.sync_all()).map_err(|e| Error::io(&new, e))?;
    fs::remove_file(&old).map_err(|e| Error::io(&old, e))
}

/// Where the library that was in `dir` went, if it was moved away.
pub fn moved(dir: &Path) -> Option<MovedTo> {
    if dir.join(LIBRARY_FILE).exists() {
        return None;
    }
    moved_note(&fs::read(dir.join(MOVED_FILE)).ok()?)
}

pub(crate) fn moved_note(bytes: &[u8]) -> Option<MovedTo> {
    let v: Value = serde_json::from_slice(bytes).ok()?;
    let s = |k: &str| v.get(k).and_then(Value::as_str).unwrap_or_default().to_string();
    Some(MovedTo { to: s("moved_to"), at: s("moved_at") })
}

impl MovedTo {
    /// What to tell someone who opens the old folder.
    pub fn says(&self) -> String {
        format!("This library was moved to {} on {}. What's here is the old copy. Open it in its new place, or connect to its Hub.", self.to, self.at.get(..10).unwrap_or("another day"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::library::Library;
    use crate::store::FolderStore;

    fn write(root: &Path, rel: &str, what: &str) {
        let p = root.join(rel);
        fs::create_dir_all(p.parent().unwrap()).unwrap();
        fs::write(p, what).unwrap();
    }

    fn read(root: &Path, rel: &str) -> String {
        fs::read_to_string(root.join(rel)).unwrap()
    }

    /// What a folder holds, to compare before and after.
    fn all(root: &Path) -> BTreeMap<PathBuf, Vec<u8>> {
        scan(root).unwrap().into_keys().map(|p| (p.clone(), fs::read(root.join(p)).unwrap())).collect()
    }

    fn library() -> (tempfile::TempDir, PathBuf, PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let (from, to) = (dir.path().join("old"), dir.path().join("new"));
        fs::create_dir_all(&from).unwrap();
        fs::create_dir_all(&to).unwrap();
        Library::open_or_create(Box::new(FolderStore::new(&from)), "Workshop").unwrap();
        write(&from, "companions/desk-a1.json", "{}");
        write(&from, "models/toys/boat/boat.3mf", "a boat");
        write(&from, ".trash/media/gone.jpg", "a picture");
        write(&from, "media/größe.jpg", "umlaut");
        write(&from, ".DS_Store", "junk");
        write(&from, "companions/.x.json.1.sbtmp", "half");
        (dir, from, to)
    }

    fn go(_: Size, _: Size) -> bool {
        true
    }

    #[test]
    fn moves_everything_and_keeps_the_old_one() {
        let (_d, from, to) = library();
        let before = all(&from);
        let mut m = Move::begin(&from, &to).unwrap();
        let mut last = (Size::default(), Size::default());
        assert_eq!(m.copy(|a, b| { last = (a, b); true }).unwrap(), 5);
        assert_eq!(last.0, last.1);
        assert_eq!(last.1, size(&from).unwrap());
        assert!(!to.join(LIBRARY_FILE).exists(), "not a library until it's all there");
        m.place().unwrap();
        assert_eq!(all(&to), before);
        assert!(!to.join(".DS_Store").exists());
        let time = |r: &Path| fs::metadata(r.join("models/toys/boat/boat.3mf")).unwrap().modified().unwrap();
        assert_eq!(time(&from), time(&to), "files keep their dates");
        m.keep();
        assert_eq!(all(&from), before, "the old folder hasn't been touched");
        retire(&from, &to).unwrap();
        drop(m);
        assert_eq!(all(&to), before);
        assert!(!to.join(STAGING).exists());

        // The old folder says where it went, and nothing makes a new library in it.
        let e = Library::open_or_create(Box::new(FolderStore::new(&from)), "Workshop").err().unwrap().to_string();
        assert!(e.contains("was moved to") && e.contains("new"), "{e}");
        assert_eq!(moved(&from).unwrap().to, to.display().to_string());
        assert_eq!(moved(&to), None);
        // It is still whole, and works again under its old name.
        fs::rename(from.join(MOVED_FILE), from.join(LIBRARY_FILE)).unwrap();
        let back = Library::open_or_create(Box::new(FolderStore::new(&from)), "x").unwrap();
        assert_eq!((back.info.name.as_str(), read(&from, ".trash/media/gone.jpg").as_str()), ("Workshop", "a picture"));
    }

    #[test]
    fn takes_along_what_changes_meanwhile() {
        let (_d, from, to) = library();
        let mut m = Move::begin(&from, &to).unwrap();
        m.copy(go).unwrap();
        write(&from, "companions/desk-a1.json", "{1}");
        write(&from, "spools/new.json", "new");
        fs::remove_file(from.join("models/toys/boat/boat.3mf")).unwrap();
        m.copy(go).unwrap();
        m.place().unwrap();
        m.keep();
        assert_eq!(read(&to, "companions/desk-a1.json"), "{1}");
        assert_eq!(read(&to, "spools/new.json"), "new");
        assert!(!to.join("models/toys/boat/boat.3mf").exists());

        // Something still wrote to the old folder at the last moment.
        write(&from, "media/late.jpg", "late");
        write(&from, "spools/new.json", "newer");
        write(&from, "companions/desk-a1.json", "{old side}");
        write(&to, "companions/desk-a1.json", "{new side}");
        assert_eq!(m.sweep().unwrap(), [PathBuf::from("companions/desk-a1.json")]);
        assert_eq!((read(&to, "media/late.jpg"), read(&to, "spools/new.json")), ("late".into(), "newer".into()));
        assert_eq!(read(&to, "companions/desk-a1.json"), "{new side}", "never over a newer change");
        retire(&from, &to).unwrap();
        m.sweep().unwrap();
        assert!(!to.join(MOVED_FILE).exists());
        assert!(moved(&to).is_none());
    }

    #[test]
    fn a_stopped_or_failed_move_leaves_no_trace() {
        let (_d, from, to) = library();
        let before = all(&from);
        let mut m = Move::begin(&from, &to).unwrap();
        let mut n = 0;
        assert!(m.copy(|_, _| { n += 1; n < 4 }).unwrap_err().to_string().contains("stopped"));
        drop(m);
        assert_eq!(fs::read_dir(&to).unwrap().count(), 0);

        // Even once it's in place, until the new library is in use.
        let mut m = Move::begin(&from, &to).unwrap();
        m.copy(go).unwrap();
        m.place().unwrap();
        assert!(to.join(LIBRARY_FILE).exists());
        drop(m);
        assert_eq!(fs::read_dir(&to).unwrap().count(), 0);
        assert_eq!(all(&from), before);

        // Leftovers from a crash don't get in the way.
        write(&to, ".spoolbook-moving/old.json", "x");
        let mut m = Move::begin(&from, &to).unwrap();
        m.copy(go).unwrap();
        m.place().unwrap();
        m.keep();
        assert_eq!(all(&to), before);
    }

    #[test]
    fn refuses_a_place_that_cant_work() {
        let (_d, from, to) = library();
        let no = |to: &Path| check_target(&from, to).unwrap_err().to_string();
        assert!(no(&from).contains("already"));
        assert!(no(&from.join("media")).contains("inside"));
        assert!(no(from.parent().unwrap()).contains("around"));
        assert!(matches!(check_target(&from, &to.join("missing")), Err(Error::Io { .. })));
        write(&to, "holiday.jpg", "mine");
        assert!(no(&to).contains("holiday.jpg"));
        // Filled while we were copying: nothing of theirs is touched.
        fs::remove_file(to.join("holiday.jpg")).unwrap();
        let mut m = Move::begin(&from, &to).unwrap();
        m.copy(go).unwrap();
        write(&to, "holiday.jpg", "mine");
        assert!(m.place().is_err());
        drop(m);
        assert_eq!(all(&to).len(), 1);

        write(&from, "media/.far.jpg.icloud", "stub");
        assert!(size(&from).unwrap_err().to_string().contains("iCloud"));
        fs::remove_file(from.join("media/.far.jpg.icloud")).unwrap();
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink("/tmp", from.join("models/elsewhere")).unwrap();
            assert!(size(&from).unwrap_err().to_string().contains("link"));
        }
    }
}
