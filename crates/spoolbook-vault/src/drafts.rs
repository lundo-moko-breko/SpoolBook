//! Backups of working copies that are open on other computers. A computer
//! connected to a Hub keeps its working copies on its own disk; each time the
//! slicer saves one, a backup comes here, into the model's
//! `.spoolbook/drafts/<device>/`. It isn't a revision until someone keeps it.

use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::{naming, sha_file, Artifact, Result};

pub const DRAFTS: &str = ".spoolbook/drafts";

/// The last backup of a working copy on another computer.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Draft {
    /// The computer's id on the Hub, and the name it was paired with.
    pub device: String,
    pub computer: String,
    pub file: String,
    /// The kept file it was opened from.
    #[serde(default)]
    pub from: String,
    pub size: u64,
    pub sha256: String,
    /// When this backup arrived (RFC 3339).
    pub at: String,
}

fn plain(name: &str) -> bool {
    !name.is_empty() && name.len() < 200 && !name.starts_with('.') && !name.contains(['/', '\\', ':']) && !name.chars().any(char::is_control)
}

fn is_project(name: &str) -> bool {
    plain(name) && name.to_ascii_lowercase().ends_with(".3mf") && naming::role_of(name) == "model"
}

fn place(root: &Path, a: &Artifact, device: &str, file: &str) -> Result<PathBuf> {
    if !plain(device) || !is_project(file) {
        return Err("That isn't a working copy of a project.".into());
    }
    Ok(root.join(&a.folder).join(DRAFTS).join(device).join(file))
}

fn note_of(copy: &Path) -> PathBuf {
    let mut n = copy.file_name().unwrap_or_default().to_os_string();
    n.push(".json");
    copy.with_file_name(n)
}

/// Keeps `src` as the newest backup of `file` on that computer, in place of the
/// one before. Half a file never replaces a whole one.
pub fn save(root: &Path, a: &Artifact, src: &Path, device: &str, computer: &str, file: &str, from: &str) -> Result<Draft> {
    let dest = place(root, a, device, file)?;
    let cant = |e: std::io::Error| format!("The Hub couldn't save the backup of {file}: {e}");
    fs::create_dir_all(dest.parent().unwrap_or(root)).map_err(cant)?;
    let part = dest.with_file_name(format!(".{file}.part"));
    let done = fs::copy(src, &part).map_err(cant).and_then(|_| sha_file(&part)).and_then(|(size, sha256)| {
        fs::rename(&part, &dest).map_err(cant)?;
        Ok((size, sha256))
    });
    if done.is_err() {
        let _ = fs::remove_file(&part);
    }
    let (size, sha256) = done?;
    let draft = Draft { device: device.into(), computer: computer.into(), file: file.into(), from: from.into(), size, sha256, at: spoolbook_core::library::now_rfc3339() };
    fs::write(note_of(&dest), serde_json::to_vec_pretty(&draft).unwrap_or_default()).map_err(cant)?;
    // A computer that was paired again has a new id: its old backup of the same thing goes.
    for old in list(root, a) {
        if old.device != draft.device && old.computer == draft.computer && old.file == draft.file && old.sha256 == draft.sha256 {
            let _ = discard(root, a, &old.device, &old.file);
        }
    }
    Ok(draft)
}

/// The backups of a model's working copies, newest first.
pub fn list(root: &Path, a: &Artifact) -> Vec<Draft> {
    let mut out: Vec<Draft> = Vec::new();
    for device in fs::read_dir(root.join(&a.folder).join(DRAFTS)).into_iter().flatten().flatten() {
        let id = device.file_name().to_string_lossy().into_owned();
        for f in fs::read_dir(device.path()).into_iter().flatten().flatten() {
            let name = f.file_name().to_string_lossy().into_owned();
            let Some(file) = name.strip_suffix(".json") else { continue };
            let Some(d) = fs::read(f.path()).ok().and_then(|b| serde_json::from_slice::<Draft>(&b).ok()) else { continue };
            // Where it is counts, not what the note says.
            if d.device == id && d.file == file && place(root, a, &id, file).is_ok_and(|p| p.is_file()) {
                out.push(d);
            }
        }
    }
    out.sort_by(|x, y| y.at.cmp(&x.at));
    out
}

/// Makes a backup the newest revision on `branch`, then removes the backup. The
/// copy on the other computer stays as it is.
pub fn keep(root: &Path, a: &Artifact, device: &str, file: &str, branch: &str, notes: &str, here: &str) -> Result<Artifact> {
    let p = place(root, a, device, file)?;
    let d = list(root, a).into_iter().find(|d| d.device == device && d.file == file).ok_or("That backup isn't there any more.")?;
    let rev = a.revisions.iter().find(|r| r.file == d.from).map(|r| r.id.clone());
    let next = crate::add_revision(root, a, &p, branch, rev.as_deref(), notes, here)?;
    // It's a revision now, so a backup that can't be removed doesn't make this fail.
    let _ = discard(root, a, device, file);
    Ok(next)
}

/// Removes a backup. One that is gone already is fine.
pub fn discard(root: &Path, a: &Artifact, device: &str, file: &str) -> Result<()> {
    let p = place(root, a, device, file)?;
    for f in [note_of(&p), p.clone()] {
        match fs::remove_file(&f) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(format!("Couldn't remove the backup of {file}: {e}")),
            _ => {}
        }
    }
    // The folders too, when nothing is left in them.
    let _ = p.parent().map(fs::remove_dir);
    let _ = fs::remove_dir(root.join(&a.folder).join(DRAFTS));
    Ok(())
}
