//! Storage behind one small interface (spec §3b), so the same features work on
//! a synced folder today and on S3, WebDAV or a Sanctum server later.
//!
//! Paths are always relative, `/`-separated and stay inside the store root.

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

use sha2::{Digest, Sha256};

use crate::error::{Error, Result};

/// Content version of a stored file: SHA-256 of its bytes, in hex.
pub type Version = String;

pub fn version_of(bytes: &[u8]) -> Version {
    hex::encode(Sha256::digest(bytes))
}

/// What a write expects to find, so two computers can't silently overwrite each other.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Expect {
    /// Write no matter what is there.
    Any,
    /// The file must not exist yet.
    Absent,
    /// The file must still have this version (the one we read).
    Version(Version),
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct Entry {
    /// Path relative to the store root.
    pub path: String,
    pub size: u64,
    /// Last change time in nanoseconds since 1970, when the store knows it.
    /// With `size` it tells a caller whether a file it read before changed.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub modified: Option<u128>,
}

pub trait Store: Send + Sync {
    /// All files under `dir` (recursive), sorted by path. A missing dir is empty.
    fn list(&self, dir: &str) -> Result<Vec<Entry>>;
    /// Like [`Store::list`], without the folders whose name `skip` picks out:
    /// they aren't even opened, which matters for a folder of thousands of
    /// video frames on a network share.
    fn list_without(&self, dir: &str, skip: &dyn Fn(&str) -> bool) -> Result<Vec<Entry>> {
        let under = dir.trim_end_matches('/').len();
        let mut out = self.list(dir)?;
        out.retain(|e| {
            let rest = e.path.get(under..).unwrap_or("").trim_start_matches('/');
            rest.rsplit_once('/').is_none_or(|(folders, _)| !folders.split('/').any(skip))
        });
        Ok(out)
    }
    /// The file's bytes, or `None` if it doesn't exist.
    fn read(&self, path: &str) -> Result<Option<Vec<u8>>>;
    /// Metadata for one file, or `None` if missing or unsupported by this store.
    fn stat(&self, _path: &str) -> Result<Option<Entry>> {
        Ok(None)
    }
    /// Writes the file if it matches `expect`, and returns the new version.
    fn write(&self, path: &str, data: &[u8], expect: Expect) -> Result<Version>;
    /// Removes the file if it matches `expect`. Missing files are fine.
    fn remove(&self, path: &str, expect: Expect) -> Result<()>;
    /// A short human description, e.g. the folder path.
    fn describe(&self) -> String;
}

/// Checks a store path and splits it into components.
pub fn check_path(path: &str) -> Result<Vec<&str>> {
    let bad = || Error::BadPath(path.to_string());
    if path.is_empty() || path.starts_with('/') || path.contains('\\') || path.contains(':') {
        return Err(bad());
    }
    let parts: Vec<&str> = path.split('/').collect();
    if parts.iter().any(|p| p.is_empty() || *p == "." || *p == "..") {
        return Err(bad());
    }
    Ok(parts)
}

/// True for the duplicate files cloud drives create when two computers edit the
/// same file, e.g. `inland-pla (1).json` (iCloud, Google Drive),
/// or Dropbox's `inland-pla (Lundo's conflicted copy 2026-12-01).json`.
/// OneDrive's `name-ComputerName.json` copies can't be told apart from a real
/// name, so those are caught later by duplicate record ids instead.
pub fn is_sync_conflict_name(file_name: &str) -> bool {
    let lower = file_name.to_ascii_lowercase();
    let stem = lower.rsplit_once('.').map(|(s, _)| s).unwrap_or(&lower);
    if stem.contains("conflicted copy") || stem.contains("conflict-") || stem.contains("(case conflict)") {
        return true;
    }
    // "name (1)", "name (2)" ...
    if let Some(open) = stem.rfind(" (") {
        let inner = &stem[open + 2..];
        if let Some(num) = inner.strip_suffix(')') {
            return !num.is_empty() && num.chars().all(|c| c.is_ascii_digit());
        }
    }
    false
}

/// A plain folder on disk, usually inside iCloud Drive, OneDrive or Google Drive.
pub struct FolderStore {
    root: PathBuf,
}

impl FolderStore {
    pub fn new(root: impl Into<PathBuf>) -> Self {
        FolderStore { root: root.into() }
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    fn full(&self, path: &str) -> Result<PathBuf> {
        let mut p = self.root.clone();
        for part in check_path(path)? {
            p.push(part);
        }
        Ok(p)
    }

    fn current_version(&self, full: &Path) -> Result<Option<Version>> {
        match fs::read(full) {
            Ok(bytes) => Ok(Some(version_of(&bytes))),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(Error::io(full, e)),
        }
    }

    fn check_expect(&self, path: &str, full: &Path, expect: &Expect) -> Result<()> {
        match expect {
            Expect::Any => Ok(()),
            Expect::Absent => match self.current_version(full)? {
                None => Ok(()),
                Some(_) => Err(Error::Exists(path.to_string())),
            },
            Expect::Version(v) => match self.current_version(full)? {
                Some(cur) if &cur == v => Ok(()),
                _ => Err(Error::Changed(path.to_string())),
            },
        }
    }
}

impl Store for FolderStore {
    fn list(&self, dir: &str) -> Result<Vec<Entry>> {
        self.list_without(dir, &|_| false)
    }

    fn list_without(&self, dir: &str, skip: &dyn Fn(&str) -> bool) -> Result<Vec<Entry>> {
        // "sensors/readings/" means the same folder as "sensors/readings".
        let dir = dir.trim_end_matches('/');
        let base = if dir.is_empty() { self.root.clone() } else { self.full(dir)? };
        let mut out = Vec::new();
        if !base.is_dir() {
            return Ok(out);
        }
        let mut stack = vec![base];
        while let Some(d) = stack.pop() {
            let rd = fs::read_dir(&d).map_err(|e| Error::io(&d, e))?;
            for ent in rd {
                let ent = ent.map_err(|e| Error::io(&d, e))?;
                let name = ent.file_name();
                let name = name.to_string_lossy();
                // Hidden files, our temp files and OS clutter are not records.
                if name.starts_with('.') || name.ends_with(".sbtmp") {
                    continue;
                }
                let ft = ent.file_type().map_err(|e| Error::io(ent.path(), e))?;
                if ft.is_dir() {
                    if !skip(&name) {
                        stack.push(ent.path());
                    }
                } else if ft.is_file() {
                    let rel = ent
                        .path()
                        .strip_prefix(&self.root)
                        .expect("listed path is under root")
                        .components()
                        .map(|c| c.as_os_str().to_string_lossy().into_owned())
                        .collect::<Vec<_>>()
                        .join("/");
                    let meta = ent.metadata().ok();
                    let size = meta.as_ref().map(|m| m.len()).unwrap_or(0);
                    let modified = meta
                        .and_then(|m| m.modified().ok())
                        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                        .map(|d| d.as_nanos());
                    out.push(Entry { path: rel, size, modified });
                }
            }
        }
        out.sort_by(|a, b| a.path.cmp(&b.path));
        Ok(out)
    }

    fn read(&self, path: &str) -> Result<Option<Vec<u8>>> {
        let full = self.full(path)?;
        match fs::read(&full) {
            Ok(b) => Ok(Some(b)),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(Error::io(full, e)),
        }
    }

    fn stat(&self, path: &str) -> Result<Option<Entry>> {
        let full = self.full(path)?;
        match fs::metadata(&full) {
            Ok(meta) => {
                let size = meta.len();
                let modified = meta
                    .modified()
                    .ok()
                    .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                    .map(|d| d.as_nanos());
                Ok(Some(Entry { path: path.to_string(), size, modified }))
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(Error::io(full, e)),
        }
    }

    fn write(&self, path: &str, data: &[u8], expect: Expect) -> Result<Version> {
        let full = self.full(path)?;
        self.check_expect(path, &full, &expect)?;
        let dir = full.parent().expect("store path has a parent").to_path_buf();
        fs::create_dir_all(&dir).map_err(|e| Error::io(&dir, e))?;
        // Write a temp file next to the target, then rename over it, so a sync
        // client never uploads a half-written file.
        let tmp = dir.join(format!(
            ".{}.{}.sbtmp",
            full.file_name().unwrap().to_string_lossy(),
            std::process::id()
        ));
        {
            let mut f = fs::File::create(&tmp).map_err(|e| Error::io(&tmp, e))?;
            f.write_all(data).map_err(|e| Error::io(&tmp, e))?;
            f.sync_all().map_err(|e| Error::io(&tmp, e))?;
        }
        fs::rename(&tmp, &full).map_err(|e| {
            let _ = fs::remove_file(&tmp);
            Error::io(&full, e)
        })?;
        Ok(version_of(data))
    }

    fn remove(&self, path: &str, expect: Expect) -> Result<()> {
        let full = self.full(path)?;
        if expect != Expect::Any {
            self.check_expect(path, &full, &expect)?;
        }
        match fs::remove_file(&full) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(Error::io(full, e)),
        }
    }

    fn describe(&self) -> String {
        self.root.display().to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lists_a_folder_given_with_a_trailing_slash() {
        let d = tempfile::tempdir().unwrap();
        let s = FolderStore::new(d.path());
        s.write("sensors/readings/2026-12-04.jsonl", b"{}\n", Expect::Any).unwrap();
        assert_eq!(s.list("sensors/readings/").unwrap().len(), 1);
        assert_eq!(s.list("sensors/familiars/").unwrap().len(), 0);
    }

    #[test]
    fn folders_can_be_left_out_of_a_list() {
        let d = tempfile::tempdir().unwrap();
        let s = FolderStore::new(d.path());
        for p in ["media/a1/2026/x-timelapse.json", "media/a1/2026/x-timelapse/0001.jpg", "media/a1/2026/y.jpg"] {
            s.write(p, b"{}", Expect::Any).unwrap();
        }
        let got: Vec<String> = s.list_without("media", &|n| n.ends_with("-timelapse")).unwrap().into_iter().map(|e| e.path).collect();
        assert_eq!(got, ["media/a1/2026/x-timelapse.json", "media/a1/2026/y.jpg"]);
        // Asking for such a folder itself still lists it.
        assert_eq!(s.list_without("media/a1/2026/x-timelapse", &|n| n.ends_with("-timelapse")).unwrap().len(), 1);
    }

    #[test]
    fn paths_are_checked() {
        for bad in ["", "/etc/passwd", "../x", "a/../b", "a//b", "a\\b", "C:/x", "./a"] {
            assert!(check_path(bad).is_err(), "{bad}");
        }
        assert_eq!(check_path("reagents/inland/a.json").unwrap().len(), 3);
    }

    #[test]
    fn conflict_names() {
        assert!(is_sync_conflict_name("inland-pla (1).json"));
        assert!(is_sync_conflict_name("inland-pla (Lundo's conflicted copy 2026-12-01).json"));
        assert!(!is_sync_conflict_name("inland-pla.json"));
        assert!(!is_sync_conflict_name("pla (matte).json"));
    }

    #[test]
    fn write_if_unchanged() {
        let dir = tempfile::tempdir().unwrap();
        let s = FolderStore::new(dir.path());
        let v1 = s.write("reagents/a.json", b"one", Expect::Absent).unwrap();
        assert!(matches!(s.write("reagents/a.json", b"x", Expect::Absent), Err(Error::Exists(_))));
        let v2 = s.write("reagents/a.json", b"two", Expect::Version(v1.clone())).unwrap();
        // A second writer still holding v1 is refused instead of overwriting.
        assert!(matches!(
            s.write("reagents/a.json", b"three", Expect::Version(v1)),
            Err(Error::Changed(_))
        ));
        assert_eq!(s.read("reagents/a.json").unwrap().unwrap(), b"two");
        let list = s.list("").unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].path, "reagents/a.json");
        s.remove("reagents/a.json", Expect::Version(v2)).unwrap();
        assert!(s.read("reagents/a.json").unwrap().is_none());
    }
}
