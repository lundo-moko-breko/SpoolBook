//! Sliced files coming back from a slicer (spec §4.8 round trip): a file a
//! slicer sends to a SpoolBook printer is matched to the model it came from,
//! by name, and can be kept in that model's `sliced/` folder for later.

use std::fs;
use std::path::Path;

use crate::{naming, work, Artifact, Result, SlicedFor};

/// Sliced files bigger than this aren't opened just to read their header.
const READ_MAX: u64 = 400 * 1024 * 1024;

/// Reads what a sliced file was made for (printer, nozzle, plate, time, grams).
pub fn read_for(p: &Path) -> Option<SlicedFor> {
    if fs::metadata(p).ok()?.len() > READ_MAX {
        return None;
    }
    let name = p.file_name()?.to_string_lossy().into_owned();
    let info = spoolbook_slicers::sliced::read_sliced(&name, &fs::read(p).ok()?).ok()?;
    Some(SlicedFor {
        printer: info.printer,
        nozzle: info.nozzle,
        plate: info.plate,
        time_s: info.time_s,
        total_g: info.total_g,
        kept_at: spoolbook_core::library::now_rfc3339(),
        ..Default::default()
    })
}

/// `name.gcode.3mf` → `name_CODE.gcode.3mf`, unless the code is already in it.
pub fn with_code(name: &str, code: &str) -> String {
    let code: String = code
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-')
        .collect();
    if code.is_empty()
        || name
            .to_ascii_lowercase()
            .contains(&code.to_ascii_lowercase())
    {
        return name.to_string();
    }
    let lower = name.to_ascii_lowercase();
    let cut = [".gcode.3mf", ".bgcode", ".gcode", ".gco"]
        .iter()
        .find_map(|e| lower.ends_with(e).then(|| name.len() - e.len()))
        .unwrap_or(name.len());
    let (base, ext) = name.split_at(cut);
    // Before a trailing "_plate_N", so the plate stays last.
    match base.to_ascii_lowercase().rfind("_plate_") {
        Some(i) if base[i + 7..].chars().all(|c| c.is_ascii_digit()) && i + 7 < base.len() => {
            format!("{}_{code}{}{ext}", &base[..i], &base[i..])
        }
        _ => format!("{base}_{code}{ext}"),
    }
}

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
pub fn find_model(root: &Path, models: &[Artifact], name: &str, printer: Option<&str>) -> Option<(usize, String)> {
    Finder::new(root, models).find(name, printer)
}

/// [`find_model`] for many files: each model's work folder is read once, not
/// once for every file.
pub struct Finder<'a> {
    models: &'a [Artifact],
    work: Vec<work::Peek>,
}

impl<'a> Finder<'a> {
    pub fn new(root: &Path, models: &'a [Artifact]) -> Self {
        Finder { models, work: models.iter().map(|a| work::peek(root, a)).collect() }
    }

    pub fn find(&self, name: &str, printer: Option<&str>) -> Option<(usize, String)> {
        best_match(self.models, &self.work, name, printer)
    }
}

fn best_match(models: &[Artifact], peeks: &[work::Peek], name: &str, printer: Option<&str>) -> Option<(usize, String)> {
    let want = stem(name);
    if want.is_empty() {
        return None;
    }
    // Slicers add to the name ("<name>_PLA_16m", "<name>_plate_1"), so a
    // name that starts with a project's name and "_" counts too.
    let named = |s: &str| !s.is_empty() && (want == s || want.starts_with(&format!("{s}_")));
    let since = {
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0);
        spoolbook_core::library::rfc3339(now - 2 * 86_400)
    };
    let mut best: Option<(u8, String, usize, String)> = None;
    let mut offer = |score: u8, when: String, i: usize, from: String| {
        if best.as_ref().is_none_or(|(s, w, _, _)| score > *s || (score == *s && when > *w)) {
            best = Some((score, when, i, from));
        }
    };
    for (i, (a, peek)) in models.iter().zip(peeks).enumerate() {
        for file in &peek.projects {
            if named(&stem(file)) {
                offer(if stem(file) == want { 5 } else { 4 }, String::new(), i, format!("{}/{file}", work::WORK));
            }
        }
        for f in a
            .files
            .iter()
            .filter(|f| matches!(f.role.as_str(), "base" | "variant" | "revision"))
        {
            if named(&stem(&f.path)) {
                offer(if stem(&f.path) == want { 3 } else { 2 }, String::new(), i, f.path.clone());
            }
        }
        // Short-lived rename aliases and revision rename history so returning sliced
        // files with the old stem still match the renamed project.
        for (old_name, new_rel) in &peek.aliases {
            if named(&stem(old_name)) {
                offer(if stem(old_name) == want { 3 } else { 2 }, String::new(), i, new_rel.clone());
            }
        }
        for r in &a.revisions {
            for old in &r.renamed_from {
                if named(&stem(old)) {
                    offer(if stem(old) == want { 3 } else { 2 }, String::new(), i, r.file.clone());
                }
            }
        }
        // A project set up for this printer lately: its file is on the way back.
        if let Some((file, at)) = printer.and_then(|p| peek.expected_for(p, &since)) {
            offer(2, at.to_string(), i, format!("{}/{}", work::WORK, file));
        }
        let slug = a
            .folder
            .rsplit('/')
            .next()
            .unwrap_or(&a.id)
            .to_ascii_lowercase();
        if named(&slug) {
            offer(1, String::new(), i, String::new());
        }
    }
    best.map(|(_, _, i, f)| (i, f))
}

/// Copies a sliced file into the model's `sliced/` folder (never over another
/// file) and lists it. Linked models keep theirs in the model store's folder.
pub fn keep(
    root: &Path,
    a: &Artifact,
    device: &str,
    src: &Path,
    name: &str,
    made: SlicedFor,
) -> Result<Artifact> {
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
    // The same file sent again: it's already kept, so don't keep a copy.
    let (_, sha) = crate::sha_file(src)?;
    if a.files.iter().any(|f| f.role == "sliced" && f.sha256 == sha && root.join(&a.folder).join(&f.path).is_file()) {
        return crate::refresh_files(root, a, device);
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
    let mut next = crate::refresh_files(root, a, device)?;
    // What the file says it was sliced for, plus who sent it and from which revision.
    let rel = format!(
        "{SLICED}/{}",
        dest.file_name().unwrap_or_default().to_string_lossy()
    );
    if let Some(f) = next.files.iter_mut().find(|f| f.path == rel) {
        let mut s = f.sliced.clone().unwrap_or_default();
        s.received_by = made.received_by.or(s.received_by);
        s.from_rev = made.from_rev.or(s.from_rev);
        if s.kept_at.is_empty() {
            s.kept_at = spoolbook_core::library::now_rfc3339();
        }
        f.sliced = Some(s);
    }
    crate::write_mirror(root, &next)?;
    Ok(next)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn printer_codes_go_before_the_plate() {
        assert_eq!(
            with_code("bin_plate_1.gcode.3mf", "BL-A1"),
            "bin_BL-A1_plate_1.gcode.3mf"
        );
        assert_eq!(
            with_code("bin.gcode", "AC-KobraS1M"),
            "bin_AC-KobraS1M.gcode"
        );
        assert_eq!(
            with_code("bin_bl-a1.gcode.3mf", "BL-A1"),
            "bin_bl-a1.gcode.3mf"
        );
    }

    #[test]
    fn stems_drop_plates_and_copies() {
        assert_eq!(stem("Swing-Bin_BL-A1_plate_2.gcode.3mf"), "swing-bin_bl-a1");
        assert_eq!(stem("swing-bin (2).gcode"), "swing-bin");
        assert_eq!(stem("dir/swing-bin_plate_1 (3).gcode.3mf"), "swing-bin");
        assert_eq!(stem("swing-bin.3mf"), "swing-bin");
        assert_eq!(stem("my plate_holder.gcode"), "my plate_holder");
    }
}
