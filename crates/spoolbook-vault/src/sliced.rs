//! Sliced files coming back from a slicer (spec §4.8 round trip): a file a
//! slicer sends to a SpoolBook printer is matched to the model it came from,
//! by name, and can be kept in that model's `sliced/` folder for later.

use std::fs;
use std::path::Path;

use crate::{naming, work, Artifact, Result};

pub const SLICED: &str = "sliced";

/// The project name a sliced file was made from: `swing-bin_BL-A1_plate_2.gcode.3mf`
/// → `swing-bin_bl-a1`.
pub fn stem(name: &str) -> String {
    let mut s = name
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(name)
        .to_ascii_lowercase();
    for ext in [".gcode.3mf", ".bgcode", ".gcode", ".gco", ".3mf"] {
        if let Some(t) = s.strip_suffix(ext) {
            s = t.to_string();
            break;
        }
    }
    // " (2)" from a repeated upload, "_plate_1" from a multi-plate project.
    loop {
        let t = s.trim_end();
        let t = match t.rsplit_once(" (") {
            Some((a, b))
                if b.ends_with(')') && b[..b.len() - 1].chars().all(|c| c.is_ascii_digit()) =>
            {
                a.to_string()
            }
            _ => t.to_string(),
        };
        let t = match t.rsplit_once("plate_") {
            Some((a, b))
                if !b.is_empty()
                    && b.chars().all(|c| c.is_ascii_digit())
                    && (a.ends_with('_') || a.ends_with('-')) =>
            {
                a[..a.len() - 1].to_string()
            }
            _ => t,
        };
        if t == s {
            return s;
        }
        s = t;
    }
}

/// Which model a sliced file most likely came from: its index in `models`
/// and the file it was made from. A working copy of the same name wins over
/// a kept project; a name that only starts with the model's folder name
/// comes last. None when nothing fits.
pub fn find_model(root: &Path, models: &[Artifact], name: &str) -> Option<(usize, String)> {
    let want = stem(name);
    if want.is_empty() {
        return None;
    }
    let mut best: Option<(u8, usize, String)> = None;
    let mut offer = |score: u8, i: usize, from: String| {
        if best.as_ref().is_none_or(|(s, _, _)| score > *s) {
            best = Some((score, i, from));
        }
    };
    for (i, a) in models.iter().enumerate() {
        for w in work::list(root, a) {
            if w.kind == "project" && stem(&w.file) == want {
                offer(3, i, format!("{}/{}", work::WORK, w.file));
            }
        }
        for f in a
            .files
            .iter()
            .filter(|f| matches!(f.role.as_str(), "base" | "variant" | "revision"))
        {
            if stem(&f.path) == want {
                offer(2, i, f.path.clone());
            }
        }
        let slug = a
            .folder
            .rsplit('/')
            .next()
            .unwrap_or(&a.id)
            .to_ascii_lowercase();
        if !slug.is_empty() && (want == slug || want.starts_with(&format!("{slug}_"))) {
            offer(1, i, String::new());
        }
    }
    best.map(|(_, i, f)| (i, f))
}

/// Copies a sliced file into the model's `sliced/` folder (never over another
/// file) and lists it. Linked models keep theirs in the model store's folder.
pub fn keep(root: &Path, a: &Artifact, device: &str, src: &Path, name: &str) -> Result<Artifact> {
    if naming::role_of(name) != "sliced" {
        return Err("Only a sliced file (.gcode.3mf or .gcode) goes here.".into());
    }
    let name = name.rsplit(['/', '\\']).next().unwrap_or(name);
    if name.is_empty() || name.starts_with('.') {
        return Err("That file name won't do.".into());
    }
    if a.is_linked() {
        return Err("This model is linked where it is, so SpoolBook doesn't add files to your folder. Copy it into the model store first.".into());
    }
    let dir = root.join(&a.folder).join(SLICED);
    fs::create_dir_all(&dir).map_err(|e| format!("Couldn't make the sliced folder: {e}"))?;
    let (base, ext) = match name.to_ascii_lowercase().rfind(".gcode") {
        Some(i) => (&name[..i], &name[i..]),
        None => name
            .rsplit_once('.')
            .map(|(b, _)| (b, &name[b.len()..]))
            .unwrap_or((name, "")),
    };
    let mut dest = dir.join(name);
    let mut n = 2;
    while dest.exists() {
        dest = dir.join(format!("{base} ({n}){ext}"));
        n += 1;
    }
    fs::copy(src, &dest).map_err(|e| format!("Couldn't copy the sliced file: {e}"))?;
    crate::refresh_files(root, a, device)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stems_drop_plates_and_copies() {
        assert_eq!(stem("Swing-Bin_BL-A1_plate_2.gcode.3mf"), "swing-bin_bl-a1");
        assert_eq!(stem("swing-bin (2).gcode"), "swing-bin");
        assert_eq!(stem("dir/swing-bin_plate_1 (3).gcode.3mf"), "swing-bin");
        assert_eq!(stem("swing-bin.3mf"), "swing-bin");
        assert_eq!(stem("my plate_holder.gcode"), "my plate_holder");
    }
}
