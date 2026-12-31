//! The Vault (spec §4.8, §6f): models kept in a **model store**, a folder
//! people can browse without SpoolBook, one folder per model:
//!
//! ```text
//! <store>/personal/tools/3d-printer-tools/hex-key-holder/
//! ├── hex-key-holder.3mf            the base (newest revision on main)
//! ├── hex-key-holder_r1.3mf         a kept revision
//! ├── hex-key-holder_imperial.3mf   a variant (branch)
//! ├── source/                       the download as it came
//! ├── images/                       cover and photos
//! └── .spoolbook/model.json         the record, so the store describes itself
//! ```
//!
//! The Library keeps the index (`artifacts/<id>.json`); this crate does the
//! file work: looking at what's about to come in, copying it in (Ingest) or
//! indexing it where it is (Link), revisions, moving a model when its
//! classification changes, and finding models in a store again.

pub mod arrange;
pub mod drafts;
pub mod files;
pub mod model_trash;
pub mod sheet;
pub mod mesh;
pub mod naming;
pub mod pictures;
pub mod project;
pub mod record;
pub mod sliced;
pub mod step;
pub mod watch;
pub mod work;

use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

pub use record::{clamp_crop, Amend, Artifact, FileEntry, Incoming, Link, Part, PrintPicture, Revision, SlicedFor, Source, MIN_CROP};

/// The record's copy inside the model's folder.
pub const MIRROR: &str = ".spoolbook/model.json";
/// A small picture for grids (PNG, at most `THUMB_SIZE` pixels).
pub const THUMB: &str = ".spoolbook/thumb.png";
pub const THUMB_SIZE: u32 = 480;
/// At most this many files come in at once.
const MAX_FILES: usize = 20_000;
/// Models bigger than this aren't rendered for a cover.
const MAX_RENDER: u64 = 80 << 20;
/// The source kind of a model started from just a name.
const NEW: &str = "new";

pub type Result<T> = std::result::Result<T, String>;

// ---- looking before bringing in -------------------------------------------------

#[derive(Debug, Clone, Serialize)]
pub struct InFile {
    pub path: String,
    pub size: u64,
    pub role: String,
}

/// What a file, folder or zip holds, before it comes in.
#[derive(Debug, Clone, Serialize, Default)]
pub struct Inspect {
    /// `3mf`, `model`, `folder` or `zip`.
    pub kind: String,
    pub name: String,
    pub title: String,
    pub designer: Option<String>,
    pub license: Option<String>,
    pub description: Option<String>,
    pub url: Option<String>,
    pub files: Vec<InFile>,
    pub total: u64,
    pub models: usize,
    pub images: usize,
    pub docs: usize,
    pub plates: Option<u32>,
    pub objects: Vec<String>,
    /// Only folders can be linked where they are.
    pub can_link: bool,
    /// A cover picture (PNG) when one could be found or drawn.
    #[serde(skip)]
    pub cover_png: Option<Vec<u8>>,
}

pub(crate) fn stem_of(name: &str) -> String {
    let lower = name.to_ascii_lowercase();
    let cut = if lower.ends_with(".gcode.3mf") {
        name.len() - 10
    } else {
        name.rfind('.').filter(|i| *i > 0).unwrap_or(name.len())
    };
    name[..cut].to_string()
}

/// A file or folder name as a title: "hex_key-holder_v2" → "hex key holder v2".
pub fn title_from_name(name: &str) -> String {
    let s = stem_of(name).replace(['_', '-'], " ");
    let s = s.split_whitespace().collect::<Vec<_>>().join(" ");
    if s.is_empty() {
        "Model".into()
    } else {
        s
    }
}

/// Every file under `dir`, relative and `/`-separated, skipping the
/// computer's own leftovers (`.DS_Store`, `__MACOSX`…) and symlinks.
pub fn walk(dir: &Path) -> Result<Vec<(String, PathBuf, u64)>> {
    let mut out = Vec::new();
    let mut stack = vec![(dir.to_path_buf(), String::new())];
    while let Some((d, rel)) = stack.pop() {
        let rd = fs::read_dir(&d).map_err(|e| format!("Couldn't read {}: {e}", d.display()))?;
        for e in rd.flatten() {
            let name = e.file_name().to_string_lossy().into_owned();
            if naming::is_junk(&name) {
                continue;
            }
            let Ok(ft) = e.file_type() else { continue };
            let r = if rel.is_empty() {
                name.clone()
            } else {
                format!("{rel}/{name}")
            };
            if ft.is_dir() {
                stack.push((e.path(), r));
            } else if ft.is_file() {
                let size = e.metadata().map(|m| m.len()).unwrap_or(0);
                out.push((r, e.path(), size));
                if out.len() > MAX_FILES {
                    return Err(format!(
                        "That folder has more than {MAX_FILES} files. Pick the model's own folder."
                    ));
                }
            }
        }
    }
    out.sort_by(|a, b| a.0.cmp(&b.0));
    Ok(out)
}

/// Pictures most likely to be the cover come first.
fn cover_rank(path: &str) -> u32 {
    let l = path.to_ascii_lowercase();
    let name = l.rsplit('/').next().unwrap_or(&l);
    let depth = l.matches('/').count() as u32;
    let word = ["cover", "preview", "render", "main", "thumb", "hero"]
        .iter()
        .position(|w| name.contains(w))
        .map(|i| i as u32)
        .unwrap_or(10);
    word * 10 + depth
}

fn counts(files: &[InFile]) -> (usize, usize, usize) {
    let c = |r: &str| files.iter().filter(|f| f.role == r).count();
    (c("model"), c("image"), c("doc"))
}

fn file_mtime(meta: &fs::Metadata) -> Option<u64> {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_nanos().min(u64::MAX as u128) as u64)
}

/// Verifies `path` is a real regular file (never a symlink or folder) and
/// returns its metadata and canonical absolute path.
fn check_regular_file(path: &Path) -> Result<(fs::Metadata, PathBuf)> {
    let meta = fs::symlink_metadata(path)
        .map_err(|e| format!("Couldn't open {}: {e}", path.display()))?;
    if meta.file_type().is_symlink() {
        return Err("Symlinks can't be linked. Pick the real file instead.".into());
    }
    if !meta.file_type().is_file() {
        return Err("Only a regular file can be linked here, not a folder.".into());
    }
    let abs = fs::canonicalize(path)
        .map_err(|e| format!("Couldn't resolve {}: {e}", path.display()))?;
    let abs_meta = fs::symlink_metadata(&abs)
        .map_err(|e| format!("Couldn't open {}: {e}", abs.display()))?;
    if !abs_meta.file_type().is_file() {
        return Err("Only a regular file can be linked here, not a folder.".into());
    }
    Ok((meta, abs))
}

/// Looks at a `.3mf`, STL/STEP/OBJ, folder or `.zip` without changing it.
pub fn inspect(path: &Path) -> Result<Inspect> {
    let lmeta = fs::symlink_metadata(path)
        .map_err(|e| format!("Couldn't open {}: {e}", path.display()))?;
    let is_symlink = lmeta.file_type().is_symlink();
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    let mut out = Inspect {
        name: name.clone(),
        title: title_from_name(&name),
        ..Default::default()
    };
    if path.is_dir() {
        out.kind = "folder".into();
        out.title = title_from_name(&format!("{name}.x"));
        out.can_link = !is_symlink && lmeta.file_type().is_dir();
        let files = walk(path)?;
        if files.is_empty() {
            return Err("That folder has no files in it.".into());
        }
        out.files = files
            .iter()
            .map(|(r, _, s)| InFile {
                path: r.clone(),
                size: *s,
                role: naming::role_of(r).into(),
            })
            .collect();
        out.total = files.iter().map(|f| f.2).sum();
        // A picture the designer chose; else the first project's own picture; else a drawing of the biggest part.
        let mut images: Vec<&(String, PathBuf, u64)> = files
            .iter()
            .filter(|f| naming::role_of(&f.0) == "image")
            .collect();
        images.sort_by_key(|f| cover_rank(&f.0));
        out.cover_png = images
            .first()
            .and_then(|f| fs::read(&f.1).ok())
            .and_then(|b| pictures::thumbnail(&b, THUMB_SIZE));
        if let Some((_, p, _)) = files.iter().find(|f| {
            f.0.to_ascii_lowercase().ends_with(".3mf") && naming::role_of(&f.0) == "model"
        }) {
            if let Ok(info) = pictures::read_3mf(p) {
                if out.cover_png.is_none() {
                    out.cover_png = info
                        .thumbnail
                        .as_deref()
                        .and_then(|b| pictures::thumbnail(b, THUMB_SIZE));
                }
                out.designer = info.designer;
                out.license = info.license;
                out.url = info.url;
            }
        }
        if out.cover_png.is_none() {
            out.cover_png = biggest_stl(files.iter().map(|f| (f.0.as_str(), f.1.as_path(), f.2)))
                .and_then(|p| pictures::render_file(p, THUMB_SIZE, MAX_RENDER));
        }
    } else {
        let lower = name.to_ascii_lowercase();
        let size = fs::metadata(path)
            .map_err(|e| format!("Couldn't open {}: {e}", path.display()))?
            .len();
        if lower.ends_with(".zip") {
            out.kind = "zip".into();
            let file = fs::File::open(path).map_err(|e| e.to_string())?;
            let mut z = zip::ZipArchive::new(file)
                .map_err(|_| "That .zip couldn't be read.".to_string())?;
            let entries = zip_entries(&mut z);
            if entries.is_empty() {
                return Err("That .zip has no files in it.".into());
            }
            let top = common_top(entries.iter().map(|e| e.1.as_str()));
            out.files = entries
                .iter()
                .map(|(_, r, s)| {
                    let r = strip_top(r, top.as_deref());
                    InFile {
                        role: naming::role_of(&r).into(),
                        path: r,
                        size: *s,
                    }
                })
                .collect();
            out.total = entries.iter().map(|e| e.2).sum();
            let mut imgs: Vec<&(usize, String, u64)> = entries
                .iter()
                .filter(|e| naming::role_of(&e.1) == "image")
                .collect();
            imgs.sort_by_key(|e| cover_rank(&e.1));
            out.cover_png = imgs
                .first()
                .and_then(|e| zip_read(&mut z, e.0, 30 << 20))
                .and_then(|b| pictures::thumbnail(&b, THUMB_SIZE));
            if out.cover_png.is_none() {
                let stl = entries
                    .iter()
                    .filter(|e| e.1.to_ascii_lowercase().ends_with(".stl") && e.2 <= MAX_RENDER)
                    .max_by_key(|e| e.2);
                if let Some(e) = stl {
                    out.cover_png = zip_read(&mut z, e.0, MAX_RENDER)
                        .and_then(|b| pictures::render(&pictures::read_stl(&b), THUMB_SIZE));
                }
            }
        } else {
            let role = naming::role_of(&name);
            if role != "model" {
                return Err(format!("{name} isn't a model SpoolBook can keep. Bring in a .3mf, .stl, .step or .obj file, a folder or a .zip."));
            }
            out.files = vec![InFile {
                path: name.clone(),
                size,
                role: role.into(),
            }];
            out.total = size;
            if lower.ends_with(".3mf") {
                out.kind = "3mf".into();
                let info = pictures::read_3mf(path)?;
                if let Some(t) = info.title.filter(|t| !t.trim().is_empty()) {
                    out.title = t;
                }
                out.designer = info.designer;
                out.license = info.license;
                out.description = info.description;
                out.url = info.url;
                out.plates = info.plates;
                out.objects = info.objects;
                out.images = info.pictures.len();
                out.cover_png = info
                    .thumbnail
                    .as_deref()
                    .and_then(|b| pictures::thumbnail(b, THUMB_SIZE))
                    .or_else(|| pictures::render_file(path, THUMB_SIZE, MAX_RENDER));
            } else {
                out.kind = "model".into();
                out.can_link = !is_symlink
                    && lmeta.file_type().is_file()
                    && naming::is_linkable_part(&name);
                out.cover_png = pictures::render_file(path, THUMB_SIZE, MAX_RENDER);
            }
        }
    }
    let (m, i, d) = counts(&out.files);
    out.models = m;
    out.images = out.images.max(i);
    out.docs = d;
    Ok(out)
}

fn biggest_stl<'a>(files: impl Iterator<Item = (&'a str, &'a Path, u64)>) -> Option<&'a Path> {
    files
        .filter(|f| f.0.to_ascii_lowercase().ends_with(".stl") && f.2 <= MAX_RENDER)
        .max_by_key(|f| f.2)
        .map(|f| f.1)
}

/// The files in a zip: index, its path, size. Folders and leftovers skipped.
fn zip_entries(z: &mut zip::ZipArchive<fs::File>) -> Vec<(usize, String, u64)> {
    let mut out = Vec::new();
    for i in 0..z.len().min(MAX_FILES) {
        let Ok(f) = z.by_index_raw(i) else { continue };
        if f.is_dir() {
            continue;
        }
        let Some(p) = f.enclosed_name() else { continue };
        let parts: Vec<String> = p
            .components()
            .map(|c| c.as_os_str().to_string_lossy().into_owned())
            .collect();
        if parts.is_empty() || parts.iter().any(|c| naming::is_junk(c)) {
            continue;
        }
        out.push((i, parts.join("/"), f.size()));
    }
    out
}

fn zip_read(z: &mut zip::ZipArchive<fs::File>, i: usize, cap: u64) -> Option<Vec<u8>> {
    let f = z.by_index(i).ok()?;
    if f.size() > cap {
        return None;
    }
    let mut b = Vec::new();
    f.take(cap).read_to_end(&mut b).ok()?;
    Some(b)
}

/// The one folder everything in a zip sits in, if there is one.
fn common_top<'a>(paths: impl Iterator<Item = &'a str>) -> Option<String> {
    let mut top: Option<&str> = None;
    for p in paths {
        let (first, rest) = p.split_once('/')?;
        if rest.is_empty() {
            return None;
        }
        match top {
            None => top = Some(first),
            Some(t) if t == first => {}
            _ => return None,
        }
    }
    top.map(str::to_string)
}

fn strip_top(p: &str, top: Option<&str>) -> String {
    match top {
        Some(t) => p.strip_prefix(&format!("{t}/")).unwrap_or(p).to_string(),
        None => p.to_string(),
    }
}

// ---- bringing in ------------------------------------------------------------------

/// The choices made in the Add dialog.
#[derive(Debug, Clone, Default, Deserialize)]
pub struct Plan {
    pub title: String,
    #[serde(default)]
    pub ownership: Option<String>,
    #[serde(default)]
    pub owner: Option<String>,
    #[serde(default)]
    pub category: String,
    #[serde(default)]
    pub subcategory: Option<String>,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub url: Option<String>,
    #[serde(default)]
    pub designer: Option<String>,
    #[serde(default)]
    pub license: Option<String>,
    #[serde(default)]
    pub genre: Option<String>,
    #[serde(default)]
    pub universe: Option<String>,
    #[serde(default)]
    pub scale: Option<String>,
    #[serde(default)]
    pub kind: Option<String>,
    /// Index the folder where it is instead of copying it.
    #[serde(default)]
    pub link: bool,
}

pub fn sha_file(path: &Path) -> Result<(u64, String)> {
    let mut f =
        fs::File::open(path).map_err(|e| format!("Couldn't read {}: {e}", path.display()))?;
    let mut h = Sha256::new();
    let mut buf = vec![0u8; 1 << 20];
    let mut n = 0u64;
    loop {
        let k = f.read(&mut buf).map_err(|e| e.to_string())?;
        if k == 0 {
            break;
        }
        h.update(&buf[..k]);
        n += k as u64;
    }
    Ok((n, hex::encode(h.finalize())))
}

/// Copies a file, hashing it on the way; refuses to overwrite.
fn copy_hashed(mut from: impl Read, to: &Path) -> Result<(u64, String)> {
    if let Some(d) = to.parent() {
        fs::create_dir_all(d).map_err(|e| format!("Couldn't make {}: {e}", d.display()))?;
    }
    let mut out = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(to)
        .map_err(|e| format!("Couldn't write {}: {e}", to.display()))?;
    let mut h = Sha256::new();
    let mut buf = vec![0u8; 1 << 20];
    let mut n = 0u64;
    loop {
        let k = from.read(&mut buf).map_err(|e| e.to_string())?;
        if k == 0 {
            break;
        }
        h.update(&buf[..k]);
        out.write_all(&buf[..k])
            .map_err(|e| format!("Couldn't write {}: {e}", to.display()))?;
        n += k as u64;
    }
    out.flush().map_err(|e| e.to_string())?;
    Ok((n, hex::encode(h.finalize())))
}

fn write_new(path: &Path, bytes: &[u8]) -> Result<FileEntryParts> {
    copy_hashed(bytes, path).map(|(size, sha)| FileEntryParts { size, sha })
}

struct FileEntryParts {
    size: u64,
    sha: String,
}

/// The model's folder name: its id's own slug.
fn model_slug_of(a: &Artifact) -> String {
    a.folder.rsplit('/').next().unwrap_or(&a.id).to_string()
}

/// The free id and folder for a new model: `-2`, `-3`… when taken.
fn free_id(root: &Path, plan: &Plan, taken: &dyn Fn(&str) -> bool) -> (String, String) {
    let base = naming::model_slug(&plan.title);
    for n in 1..1000 {
        let id = if n == 1 {
            base.clone()
        } else {
            format!("{base}-{n}")
        };
        let folder = naming::folder_for(
            plan.ownership.as_deref().unwrap_or("personal"),
            plan.owner.as_deref(),
            &plan.category,
            plan.subcategory.as_deref(),
            &id,
        );
        if !taken(&id) && !root.join(&folder).exists() {
            return (id, folder);
        }
    }
    let id = format!(
        "{base}-{}",
        spoolbook_core::library::now_rfc3339().replace([':', '-'], "")
    );
    let folder = naming::folder_for("personal", None, &plan.category, None, &id);
    (id, folder)
}

fn clean_opt(s: &Option<String>) -> Option<String> {
    s.as_ref()
        .map(|x| x.trim().to_string())
        .filter(|x| !x.is_empty())
}

fn new_record(
    id: &str,
    folder: &str,
    store: &str,
    plan: &Plan,
    kind: &str,
    name: &str,
) -> Artifact {
    let mut tags: Vec<String> = plan
        .tags
        .iter()
        .map(|t| t.trim().to_lowercase())
        .filter(|t| !t.is_empty())
        .collect();
    tags.dedup();
    Artifact {
        id: id.into(),
        title: plan.title.trim().into(),
        description: plan.description.clone().unwrap_or_default().trim().into(),
        tags,
        ownership: plan.ownership.clone().unwrap_or_else(|| "personal".into()),
        owner: clean_opt(&plan.owner),
        category: {
            let c = naming::folder_name(&plan.category);
            if c.is_empty() {
                "other".into()
            } else {
                c
            }
        },
        subcategory: plan
            .subcategory
            .as_deref()
            .map(naming::folder_name)
            .filter(|s| !s.is_empty()),
        genre: clean_opt(&plan.genre),
        universe: clean_opt(&plan.universe),
        scale: clean_opt(&plan.scale),
        kind: clean_opt(&plan.kind),
        store: store.into(),
        folder: folder.into(),
        source: Source {
            kind: kind.into(),
            original_name: name.into(),
            url: clean_opt(&plan.url),
            designer: clean_opt(&plan.designer),
            license: clean_opt(&plan.license),
        },
        created_at: spoolbook_core::library::now_rfc3339(),
        ..Default::default()
    }
}

/// Starts a model from just a name: its folder in the store, with no files
/// yet. Projects, parts and pictures are added later.
pub fn create(
    root: &Path,
    store: &str,
    plan: &Plan,
    taken: &dyn Fn(&str) -> bool,
) -> Result<Artifact> {
    if plan.title.trim().is_empty() {
        return Err("A model needs a name.".into());
    }
    if !root.is_dir() {
        return Err(format!(
            "The model store isn't reachable at {}. Is the drive or share connected?",
            root.display()
        ));
    }
    let (id, folder) = free_id(root, plan, taken);
    let dest = root.join(&folder);
    fs::create_dir_all(&dest).map_err(|e| format!("Couldn't make {}: {e}", dest.display()))?;
    let a = new_record(&id, &folder, store, plan, NEW, "");
    if let Err(e) = write_mirror(root, &a) {
        // Only the folder made just now is removed: it didn't exist before.
        let _ = fs::remove_dir_all(&dest);
        prune_empty(root, dest.parent());
        return Err(e);
    }
    Ok(a)
}

/// Gives a model without a cover its first one: `found` (a slicer's picture),
/// else the best of its own pictures, else a drawing of its biggest part.
/// Linked models are left alone, since their folder is yours.
fn first_cover(root: &Path, a: &mut Artifact, device: &str, found: Option<Vec<u8>>) -> Result<()> {
    if a.cover.is_some() || a.is_linked() {
        return Ok(());
    }
    let dir = root.join(&a.folder);
    if found.is_none() {
        let mut imgs: Vec<&FileEntry> = a.files.iter().filter(|f| f.role == "image").collect();
        imgs.sort_by_key(|f| cover_rank(&f.path));
        let own = imgs.iter().find_map(|f| {
            let p = file_path(a, root, device, &f.path).ok()?;
            let png = pictures::thumbnail(&fs::read(p).ok()?, THUMB_SIZE)?;
            Some((f.path.clone(), png))
        });
        if let Some((path, png)) = own {
            write_thumb(root, a, &png)?;
            a.cover = Some(path);
            return Ok(());
        }
    }
    let png = found.or_else(|| {
        let paths: Vec<(PathBuf, u64)> = a
            .files
            .iter()
            .filter(|f| matches!(f.role.as_str(), "model" | "base"))
            .filter_map(|f| file_path(a, root, device, &f.path).ok().map(|p| (p, f.size)))
            .collect();
        biggest_stl(paths.iter().map(|(p, n)| (p.to_str().unwrap_or(""), p.as_path(), *n)))
            .or_else(|| paths.first().map(|(p, _)| p.as_path()))
            .and_then(|p| pictures::render_file(p, THUMB_SIZE, MAX_RENDER))
    });
    let Some(png) = png else { return Ok(()) };
    let rel = "images/cover.png".to_string();
    // Never over a file that's already there.
    let Ok(f) = write_new(&dir.join(&rel), &png) else {
        return Ok(());
    };
    a.files.push(FileEntry {
        path: rel.clone(),
        size: f.size,
        sha256: f.sha,
        role: "image".into(),
        ..Default::default()
    });
    write_thumb(root, a, &png)?;
    a.cover = Some(rel);
    Ok(())
}

/// Brings a model into the store (copied, or linked where it is) and returns
/// its record. Nothing at `src` is changed. `taken` says whether an id is
/// already in the Library.
pub fn ingest(
    src: &Path,
    root: &Path,
    store: &str,
    plan: &Plan,
    taken: &dyn Fn(&str) -> bool,
    device: &str,
) -> Result<Artifact> {
    if plan.title.trim().is_empty() {
        return Err("A model needs a name.".into());
    }
    if !root.is_dir() {
        return Err(format!(
            "The model store isn't reachable at {}. Is the drive or share connected?",
            root.display()
        ));
    }
    let look = inspect(src)?;
    if plan.link && !look.can_link {
        return Err("Only folders and loose part files (STL, OBJ, STEP, PLY, AMF) can be linked where they are. Projects (.3mf), archives (.zip) and pictures are always copied in.".into());
    }
    let (id, folder) = free_id(root, plan, taken);
    let dest = root.join(&folder);
    fs::create_dir_all(&dest).map_err(|e| format!("Couldn't make {}: {e}", dest.display()))?;
    let made = (|| -> Result<Artifact> {
        let mut a = new_record(&id, &folder, store, plan, &look.kind, &look.name);
        if plan
            .description
            .as_deref()
            .map(str::trim)
            .unwrap_or("")
            .is_empty()
        {
            a.description = look.description.clone().unwrap_or_default();
        }
        a.plates = look.plates;
        a.objects = look.objects.clone();
        if plan.link && look.kind == "folder" {
            let lmeta = fs::symlink_metadata(src).map_err(|e| e.to_string())?;
            if lmeta.file_type().is_symlink() || !lmeta.file_type().is_dir() {
                return Err("Symlinks can't be linked. Pick the real folder instead.".into());
            }
            let abs = fs::canonicalize(src).map_err(|e| e.to_string())?;
            a.link = Some(Link {
                paths: [(device.to_string(), abs.to_string_lossy().into_owned())].into(),
            });
            for (rel, p, _) in walk(src)? {
                let (size, sha) = sha_file(&p)?;
                a.files.push(FileEntry {
                    role: naming::role_of(&rel).into(),
                    path: rel,
                    size,
                    sha256: sha,
                    ..Default::default()
                });
            }
            write_location(&dest, &a, &abs)?;
        } else if plan.link && look.kind == "model" {
            if !naming::is_linkable_part(&look.name) {
                return Err("Only loose part files (STL, OBJ, STEP, PLY, AMF) can be linked where they are.".into());
            }
            let (meta, abs) = check_regular_file(src)?;
            let rel = format!("source/{}", safe_name(&look.name));
            let (size, sha) = sha_file(&abs)?;
            a.files.push(FileEntry {
                path: rel,
                size,
                sha256: sha,
                role: "model".into(),
                linked: Some([(device.to_string(), abs.to_string_lossy().into_owned())].into()),
                mtime: file_mtime(&meta),
                missing: false,
                ..Default::default()
            });
        } else {
            match look.kind.as_str() {
                "3mf" => {
                    let file = naming::file_name(&id, None, None, "3mf");
                    let (size, sha) = copy_hashed(
                        fs::File::open(src).map_err(|e| e.to_string())?,
                        &dest.join(&file),
                    )?;
                    a.files.push(FileEntry {
                        path: file.clone(),
                        size,
                        sha256: sha.clone(),
                        role: "base".into(),
                        ..Default::default()
                    });
                    a.revisions.push(Revision {
                        id: "r1".into(),
                        branch: "main".into(),
                        parents: vec![],
                        file,
                        sha256: sha,
                        notes: String::new(),
                        created_at: a.created_at.clone(),
                        created_by: device.into(),
                        amended: Vec::new(),
                        removed: false,
                        renamed_from: Vec::new(),
                    });
                    a.branches.insert("main".into(), "r1".into());
                    let info = pictures::read_3mf(src)?;
                    for (name, bytes) in info.pictures {
                        let rel = format!("images/{}", safe_name(&name));
                        if let Ok(f) = write_new(&dest.join(&rel), &bytes) {
                            a.files.push(FileEntry {
                                path: rel,
                                size: f.size,
                                sha256: f.sha,
                                role: "image".into(),
                                ..Default::default()
                            });
                        }
                    }
                }
                "model" => {
                    let rel = format!("source/{}", safe_name(&look.name));
                    let (size, sha) = copy_hashed(
                        fs::File::open(src).map_err(|e| e.to_string())?,
                        &dest.join(&rel),
                    )?;
                    a.files.push(FileEntry {
                        path: rel,
                        size,
                        sha256: sha,
                        role: "model".into(),
                        ..Default::default()
                    });
                }
                "folder" => {
                    for (rel, p, _) in walk(src)? {
                        let to = format!("source/{rel}");
                        let (size, sha) = copy_hashed(
                            fs::File::open(&p).map_err(|e| e.to_string())?,
                            &dest.join(&to),
                        )?;
                        a.files.push(FileEntry {
                            role: naming::role_of(&rel).into(),
                            path: to,
                            size,
                            sha256: sha,
                            ..Default::default()
                        });
                    }
                }
                "zip" => {
                    let file = fs::File::open(src).map_err(|e| e.to_string())?;
                    let mut z = zip::ZipArchive::new(file)
                        .map_err(|_| "That .zip couldn't be read.".to_string())?;
                    let entries = zip_entries(&mut z);
                    let top = common_top(entries.iter().map(|e| e.1.as_str()));
                    for (i, rel, _) in entries {
                        let rel = format!("source/{}", strip_top(&rel, top.as_deref()));
                        let f = z.by_index(i).map_err(|e| e.to_string())?;
                        let (size, sha) = copy_hashed(f, &dest.join(&rel))?;
                        a.files.push(FileEntry {
                            role: naming::role_of(&rel).into(),
                            path: rel,
                            size,
                            sha256: sha,
                            ..Default::default()
                        });
                    }
                }
                k => return Err(format!("Unknown kind {k}")),
            }
        }
        a.parts = parts_of(&a.files);
        // The cover: a picture that came with it, else the one found or drawn while looking.
        let mut imgs: Vec<&FileEntry> = a.files.iter().filter(|f| f.role == "image").collect();
        imgs.sort_by_key(|f| cover_rank(&f.path));
        a.cover = imgs.first().map(|f| f.path.clone());
        let thumb = match (&a.cover, &look.cover_png) {
            (_, Some(png)) if look.kind == "3mf" || a.cover.is_none() => Some(png.clone()),
            (Some(c), _) => files_root(&a, root, device)
                .and_then(|r| fs::read(r.join(c)).ok())
                .and_then(|b| pictures::thumbnail(&b, THUMB_SIZE)),
            _ => None,
        };
        if let Some(png) = &thumb {
            if a.cover.is_none() || look.kind == "3mf" {
                // A drawn or slicer cover is kept with the model too (in the store's folder).
                if !a.is_linked() {
                    let rel = "images/cover.png".to_string();
                    if let Ok(f) = write_new(&dest.join(&rel), png) {
                        a.files.push(FileEntry {
                            path: rel.clone(),
                            size: f.size,
                            sha256: f.sha,
                            role: "image".into(),
                            ..Default::default()
                        });
                        a.cover = Some(rel);
                    }
                }
            }
            write_thumb(root, &a, png)?;
        }
        write_mirror(root, &a)?;
        Ok(a)
    })();
    if made.is_err() {
        // Only the folder made just now is removed: it didn't exist before.
        let _ = fs::remove_dir_all(&dest);
        prune_empty(root, dest.parent());
    }
    made
}

/// A file name with nothing any system refuses.
pub(crate) fn safe_name(name: &str) -> String {
    let s: String = name
        .chars()
        .map(|c| {
            if c.is_control() || "/\\:*?\"<>|".contains(c) {
                '_'
            } else {
                c
            }
        })
        .collect();
    let s = s.trim_matches(|c: char| c == '.' || c == ' ').to_string();
    if s.is_empty() {
        "file".into()
    } else {
        s
    }
}

/// The printable parts: one per model file, grouped by the folder it's in.
pub fn parts_of(files: &[FileEntry]) -> Vec<Part> {
    files
        .iter()
        .filter(|f| f.role == "model")
        .map(|f| {
            let inner = f.path.strip_prefix("source/").unwrap_or(&f.path);
            let (group, file) = inner.rsplit_once('/').unwrap_or(("", inner));
            Part {
                path: f.path.clone(),
                name: stem_of(file),
                group: group.into(),
                qty: 1,
                ..Default::default()
            }
        })
        .collect()
}

/// Where the model's files are on this computer: its folder in the store,
/// or the linked folder (None when it's linked on another computer only).
pub fn files_root(a: &Artifact, root: &Path, device: &str) -> Option<PathBuf> {
    match &a.link {
        Some(l) => l
            .paths
            .get(device)
            .map(PathBuf::from)
            .filter(|p| p.is_dir()),
        None => Some(root.join(&a.folder)),
    }
}

/// A file of the model by its path in the record, only if it really is inside
/// (or, for a per-file linked part, its verified regular file on `device`).
pub fn file_path(a: &Artifact, root: &Path, device: &str, rel: &str) -> Result<PathBuf> {
    if rel.starts_with(".spoolbook/") && rel != THUMB && !rel.starts_with(".spoolbook/parts/") {
        return Err("That file isn't shared.".into());
    }
    spoolbook_core::store::check_path(rel).map_err(|e| e.to_string())?;
    if !rel.starts_with(".spoolbook/") && rel != "LOCATION.txt" {
        if let Some(map) = a
            .files
            .iter()
            .find(|f| f.path == rel)
            .and_then(|f| f.linked.as_ref())
            .filter(|m| !m.is_empty())
        {
            let filename = rel.rsplit('/').next().unwrap_or(rel);
            let Some(p) = map.get(device) else {
                return Err(format!("The original of {filename} is on another computer."));
            };
            let ok = fs::symlink_metadata(p)
                .map(|m| m.file_type().is_file())
                .unwrap_or(false);
            if !ok {
                return Err(format!("The original of {filename} isn't at {p} any more."));
            }
            return Ok(PathBuf::from(p));
        }
    }
    let base = if rel.starts_with(".spoolbook/") || rel == "LOCATION.txt" {
        root.join(&a.folder)
    } else {
        files_root(a, root, device).ok_or("This model is linked to a folder on another computer. Use Locate to say where it is on this one.")?
    };
    Ok(base.join(rel))
}

fn write_thumb(root: &Path, a: &Artifact, png: &[u8]) -> Result<()> {
    let p = root.join(&a.folder).join(THUMB);
    if let Some(d) = p.parent() {
        fs::create_dir_all(d).map_err(|e| e.to_string())?;
    }
    fs::write(&p, png).map_err(|e| format!("Couldn't write {}: {e}", p.display()))
}

/// Keeps `.spoolbook/model.json` in step with the Library's record.
pub fn write_mirror(root: &Path, a: &Artifact) -> Result<()> {
    let p = root.join(&a.folder).join(MIRROR);
    if let Some(d) = p.parent() {
        fs::create_dir_all(d).map_err(|e| e.to_string())?;
    }
    let bytes = spoolbook_core::library::to_pretty(a).map_err(|e| e.to_string())?;
    fs::write(&p, bytes).map_err(|e| format!("Couldn't write {}: {e}", p.display()))
}

/// A linked model's placeholder: `LOCATION.txt` and a shortcut for a Mac
/// (`.webloc`) and for Windows (`.url`), so someone browsing the share knows
/// where the files really are (spec §6f: text, not a symlink).
fn write_location(dest: &Path, a: &Artifact, abs: &Path) -> Result<()> {
    let mut text = format!(
        "{}\n\nThis model is linked, managed by SpoolBook: its files stay in another folder.\n\n",
        a.title
    );
    if let Some(l) = &a.link {
        for (device, path) in &l.paths {
            text.push_str(&format!("On computer {device}: {path}\n"));
        }
    }
    text.push_str("\nOpen the shortcut next to this file, or open the folder above.\n");
    fs::write(dest.join("LOCATION.txt"), text).map_err(|e| e.to_string())?;
    let url = file_url(abs);
    let name = safe_name(&a.title);
    let webloc = format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<!DOCTYPE plist PUBLIC \"-//Apple//DTD PLIST 1.0//EN\" \"http://www.apple.com/DTDs/PropertyList-1.0.dtd\">\n<plist version=\"1.0\">\n<dict>\n\t<key>URL</key>\n\t<string>{}</string>\n</dict>\n</plist>\n",
        url.replace('&', "&amp;").replace('<', "&lt;")
    );
    fs::write(dest.join(format!("{name}.webloc")), webloc).map_err(|e| e.to_string())?;
    fs::write(
        dest.join(format!("{name}.url")),
        format!("[InternetShortcut]\r\nURL={url}\r\n"),
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

fn file_url(p: &Path) -> String {
    let s = p.to_string_lossy().replace('\\', "/");
    let s = if s.starts_with('/') {
        s
    } else {
        format!("/{s}")
    };
    let mut out = String::from("file://");
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || b"/-_.~:".contains(&b) {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

// ---- revisions ---------------------------------------------------------------------

/// Adds a `.3mf` as the newest revision of a branch (a copied-in model only).
/// The branch's previous file is kept, renamed `_r<n>`.
pub fn add_revision(
    root: &Path,
    a: &Artifact,
    src: &Path,
    branch: &str,
    from: Option<&str>,
    notes: &str,
    device: &str,
) -> Result<Artifact> {
    if a.is_linked() {
        return Err("This model is linked where it is. Copy it into the model store first to keep revisions of it.".into());
    }
    if !src.to_string_lossy().to_ascii_lowercase().ends_with(".3mf")
        || naming::role_of(&src.to_string_lossy()) != "model"
    {
        return Err("A revision is a .3mf project (not a sliced .gcode.3mf).".into());
    }
    let branch = naming::folder_name(branch);
    let branch = if branch.is_empty() {
        "main".to_string()
    } else {
        branch
    };
    let mut a = a.clone();
    let dir = root.join(&a.folder);
    let slug = model_slug_of(&a);
    let (size, sha) = sha_file(src)?;
    if let Some(same) = a.revisions.iter().find(|r| r.sha256 == sha) {
        return Err(format!(
            "That file is the same as revision {} ({}).",
            same.id, same.file
        ));
    }
    let first = a.revisions.is_empty();
    let n = a.next_revision();
    let head = a.branches.get(&branch).cloned();
    let parent = head
        .clone()
        .or_else(|| from.map(str::to_string))
        .or_else(|| a.branches.get("main").cloned());
    if let Some(h) = &head {
        // Keep the branch's previous file under its revision number.
        if let Some(r) = a.revisions.iter_mut().find(|r| &r.id == h) {
            let kept = naming::file_name(
                &slug,
                Some(&branch),
                Some(Artifact::rev_number(&r.id)),
                "3mf",
            );
            if r.file != kept && dir.join(&r.file).exists() {
                if dir.join(&kept).exists() {
                    return Err(format!(
                        "{kept} is already there. Move it aside and try again."
                    ));
                }
                fs::rename(dir.join(&r.file), dir.join(&kept))
                    .map_err(|e| format!("Couldn't rename {}: {e}", r.file))?;
                for f in a.files.iter_mut().filter(|f| f.path == r.file) {
                    f.path = kept.clone();
                    f.role = "revision".into();
                }
                r.file = kept;
            }
        }
    }
    let file = naming::file_name(&slug, Some(&branch), None, "3mf");
    let (size2, sha2) = copy_hashed(
        fs::File::open(src).map_err(|e| e.to_string())?,
        &dir.join(&file),
    )?;
    debug_assert_eq!((size, &sha), (size2, &sha2));
    a.files.push(FileEntry {
        path: file.clone(),
        size: size2,
        sha256: sha2.clone(),
        role: if branch == "main" {
            "base".into()
        } else {
            "variant".into()
        },
        ..Default::default()
    });
    let id = format!("r{n}");
    a.revisions.push(Revision {
        id: id.clone(),
        branch: branch.clone(),
        parents: parent.into_iter().collect(),
        file,
        sha256: sha2,
        notes: notes.trim().into(),
        created_at: spoolbook_core::library::now_rfc3339(),
        created_by: device.into(),
        amended: Vec::new(),
        removed: false,
        renamed_from: Vec::new(),
    });
    a.branches.insert(branch.clone(), id);
    if branch == "main" {
        if let Ok(info) = pictures::read_3mf(src) {
            a.plates = info.plates.or(a.plates);
            if !info.objects.is_empty() {
                a.objects = info.objects;
            }
            // The first project of a model started from a name brings what it
            // would have brought in itself: its credits, notes and pictures.
            if first && a.source.kind == NEW {
                let s = &mut a.source;
                if s.designer.is_none() && s.license.is_none() && s.url.is_none() {
                    s.designer = clean_opt(&info.designer);
                    s.license = clean_opt(&info.license);
                    s.url = clean_opt(&info.url);
                }
                if a.description.is_empty() {
                    a.description = info.description.unwrap_or_default();
                }
                for (name, bytes) in &info.pictures {
                    let rel = format!("images/{}", safe_name(name));
                    if let Ok(f) = write_new(&dir.join(&rel), bytes) {
                        a.files.push(FileEntry {
                            path: rel,
                            size: f.size,
                            sha256: f.sha,
                            role: "image".into(),
                            ..Default::default()
                        });
                    }
                }
            }
            if a.cover.is_none() {
                let png = info
                    .thumbnail
                    .as_deref()
                    .and_then(|b| pictures::thumbnail(b, THUMB_SIZE));
                first_cover(root, &mut a, device, png)?;
            } else if a.cover.as_deref() == Some("images/cover.png") {
                // A slicer cover follows the newest base.
                if let Some(png) = info
                    .thumbnail
                    .as_deref()
                    .and_then(|b| pictures::thumbnail(b, THUMB_SIZE))
                {
                    let p = dir.join("images/cover.png");
                    if fs::write(&p, &png).is_ok() {
                        if let Ok((s, h)) = sha_file(&p) {
                            for f in a.files.iter_mut().filter(|f| f.path == "images/cover.png") {
                                f.size = s;
                                f.sha256 = h.clone();
                            }
                        }
                        write_thumb(root, &a, &png)?;
                    }
                }
            }
        }
    }
    write_mirror(root, &a)?;
    Ok(a)
}

// ---- adding files later ---------------------------------------------------------------

/// Adds files to a model: `part` goes in `source/<group>/`, `doc` in
/// `guides/`, `image` in `images/`. When `link` is true, loose parts
/// (STL, OBJ, STEP, PLY, AMF) are linked where they are; `.3mf`, guides,
/// and pictures are always copied into the store.
pub fn add_files(
    root: &Path,
    a: &Artifact,
    device: &str,
    paths: &[PathBuf],
    kind: &str,
    group: &str,
    link: bool,
) -> Result<Artifact> {
    if a.is_linked() {
        return Err("This model is linked where it is, so SpoolBook doesn't add files to your folder. Put them in that folder yourself, then use Check files.".into());
    }
    if link && kind != "part" {
        return Err("Only loose part files (STL, OBJ, STEP, PLY, AMF) can be linked. Pictures and guides are always copied in.".into());
    }
    let group: String = group
        .split('/')
        .map(|g| g.trim().replace(['\\', ':'], "-"))
        .filter(|g| !g.is_empty() && g != "." && g != "..")
        .collect::<Vec<_>>()
        .join("/");
    let into = match kind {
        "part" if group.is_empty() => "source".to_string(),
        "part" => format!("source/{group}"),
        "doc" => "guides".to_string(),
        "image" => "images".to_string(),
        _ => return Err(format!("Unknown kind of file: {kind}")),
    };
    spoolbook_core::store::check_path(&into).map_err(|e| e.to_string())?;
    let dir = root.join(&a.folder).join(&into);
    let mut a = a.clone();
    let pick_unique = |a: &Artifact, dir: &Path, name: &str| -> (String, PathBuf) {
        let (stem, ext) = name.rsplit_once('.').unwrap_or((name, ""));
        let mut candidate = name.to_string();
        let mut n = 2;
        loop {
            let rel = format!("{into}/{candidate}");
            let disk = dir.join(&candidate);
            let taken_in_record = a.files.iter().any(|f| f.path.eq_ignore_ascii_case(&rel));
            if !taken_in_record && !disk.exists() {
                return (rel, disk);
            }
            candidate = if ext.is_empty() {
                format!("{stem} ({n})")
            } else {
                format!("{stem} ({n}).{ext}")
            };
            n += 1;
        }
    };
    for p in paths {
        let name = p
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        if name.is_empty() || naming::is_junk(&name) {
            continue;
        }
        if kind == "part" && naming::role_of(&name) != "model" {
            return Err(format!("{name} isn't a model file (STL, 3MF, OBJ, STEP…)."));
        }
        if link && kind == "part" && naming::is_linkable_part(&name) {
            let (meta, abs) = check_regular_file(p)?;
            let (rel, _) = pick_unique(&a, &dir, &safe_name(&name));
            let (size, sha) = sha_file(&abs)?;
            a.files.push(FileEntry {
                path: rel,
                size,
                sha256: sha,
                role: "model".into(),
                linked: Some([(device.to_string(), abs.to_string_lossy().into_owned())].into()),
                mtime: file_mtime(&meta),
                missing: false,
                ..Default::default()
            });
        } else {
            if !p.is_file() {
                return Err(format!("{} isn't a file.", p.display()));
            }
            fs::create_dir_all(&dir).map_err(|e| format!("Couldn't make {into}: {e}"))?;
            let (_, dest) = pick_unique(&a, &dir, &name);
            copy_hashed(
                fs::File::open(p).map_err(|e| format!("Couldn't read {name}: {e}"))?,
                &dest,
            )?;
        }
    }
    refresh_files(root, &a, device)
}

// ---- moving, checking, finding --------------------------------------------------------

/// Moves the model's folder to match a new classification. Returns the
/// record with its new folder (unchanged when it's already there).
pub fn move_to(
    root: &Path,
    a: &Artifact,
    ownership: &str,
    owner: Option<&str>,
    category: &str,
    sub: Option<&str>,
) -> Result<Artifact> {
    let mut a = a.clone();
    let folder = naming::folder_for(ownership, owner, category, sub, &model_slug_of(&a));
    a.ownership = ownership.into();
    a.owner = owner.map(str::to_string).filter(|s| !s.trim().is_empty());
    a.category = naming::folder_name(category);
    a.subcategory = sub.map(naming::folder_name).filter(|s| !s.is_empty());
    if folder != a.folder {
        let (from, to) = (root.join(&a.folder), root.join(&folder));
        if to.exists() {
            return Err(format!("There's already a folder at {folder}."));
        }
        if let Some(d) = to.parent() {
            fs::create_dir_all(d).map_err(|e| e.to_string())?;
        }
        fs::rename(&from, &to).map_err(|e| format!("Couldn't move the model's folder: {e}"))?;
        prune_empty(root, from.parent());
        a.folder = folder;
    }
    write_mirror(root, &a)?;
    Ok(a)
}

/// Removes empty folders from `dir` up to (not including) the store root.
fn prune_empty(root: &Path, mut dir: Option<&Path>) {
    while let Some(d) = dir {
        if d == root || !d.starts_with(root) {
            break;
        }
        if fs::remove_dir(d).is_err() {
            break;
        }
        dir = d.parent();
    }
}

/// What's in the model's folder now: new files are added (hashed), missing
/// store files dropped; unchanged files keep their hash without being read
/// again. Per-file linked entries are always kept, rehashed when size or
/// mtime changes, and marked `missing` (never dropped) when gone.
pub fn refresh_files(root: &Path, a: &Artifact, device: &str) -> Result<Artifact> {
    let base = files_root(a, root, device)
        .ok_or("This model is linked to a folder on another computer.")?;
    let mut a = a.clone();
    let mut files = Vec::new();
    let mut walked = std::collections::HashSet::new();
    for (rel, p, size) in walk(&base)? {
        if a.is_linked() && (rel == "LOCATION.txt") {
            continue;
        }
        walked.insert(rel.clone());
        let old = a
            .files
            .iter()
            .find(|f| f.path == rel && f.size == size && !f.is_linked());
        let same_path = a.files.iter().find(|f| f.path == rel).cloned();
        let (size, sha, role, sliced) = match old {
            Some(f) => (f.size, f.sha256.clone(), f.role.clone(), f.sliced.clone().map(|mut s| {
                // Files kept before model codes were read as names ("N2S").
                if let Some(n) = s.printer.as_deref().and_then(spoolbook_slicers::sliced::printer_from_code) {
                    s.printer = Some(n.to_string());
                }
                s
            })),
            None => {
                let (s, h) = sha_file(&p)?;
                let role: String = naming::role_of(&rel).into();
                // A sliced file found in the folder: read what it was sliced for.
                let sliced = (role == "sliced").then(|| sliced::read_for(&p)).flatten();
                (s, h, role, sliced)
            }
        };
        // Files at the top named like the model are its base, variants and revisions.
        let role = if !rel.contains('/') && role == "model" && rel.ends_with(".3mf") {
            a.revisions
                .iter()
                .find(|r| r.file == rel)
                .map(|r| {
                    if a.branches.get(&r.branch) == Some(&r.id) {
                        if r.branch == "main" {
                            "base"
                        } else {
                            "variant"
                        }
                    } else {
                        "revision"
                    }
                    .to_string()
                })
                .unwrap_or(role)
        } else {
            role
        };
        let mut entry = FileEntry {
            path: rel,
            size,
            sha256: sha,
            role,
            sliced,
            ..Default::default()
        };
        if let Some(o) = &same_path {
            entry.keep_meta(o);
        }
        files.push(entry);
    }
    // Keep per-file linked entries (never drop a missing original).
    if !a.is_linked() {
        for f in a.files.iter().filter(|f| f.is_linked()) {
            if walked.contains(&f.path) {
                continue;
            }
            let mut entry = f.clone();
            if let Some(p) = entry.linked.as_ref().and_then(|m| m.get(device)).cloned() {
                match fs::symlink_metadata(&p) {
                    Ok(meta) if meta.file_type().is_file() => {
                        let size = meta.len();
                        let mtime = file_mtime(&meta);
                        if size != entry.size || mtime != entry.mtime || entry.missing {
                            let (s, h) = sha_file(Path::new(&p))?;
                            entry.size = s;
                            entry.sha256 = h;
                            entry.mtime = mtime;
                        }
                        entry.missing = false;
                    }
                    _ => {
                        entry.missing = true;
                    }
                }
            }
            files.push(entry);
        }
    }
    files.sort_by(|x, y| x.path.cmp(&y.path));
    // A model with no cover gets one when its first pictures or parts arrive.
    let arrived = files.iter().any(|f| {
        matches!(f.role.as_str(), "image" | "model") && !a.files.iter().any(|o| o.path == f.path)
    });
    let has_visual = files
        .iter()
        .any(|f| matches!(f.role.as_str(), "image" | "model"));
    a.files = files;
    // Parts keep what you set on them; new files join, gone ones leave.
    let old = std::mem::take(&mut a.parts);
    a.parts = parts_of(&a.files)
        .into_iter()
        .map(|p| old.iter().find(|o| o.path == p.path).cloned().unwrap_or(p))
        .collect();
    if a.cover
        .as_ref()
        .is_some_and(|c| !a.files.iter().any(|f| &f.path == c))
    {
        a.cover = None;
    }
    if arrived || (a.cover.is_none() && has_visual) {
        first_cover(root, &mut a, device, None)?;
    }
    write_mirror(root, &a)?;
    Ok(a)
}

/// Result of locating a missing or moved linked file.
#[derive(Debug, Clone, Serialize)]
pub struct LocateFileResult {
    /// `"ok"` when accepted and updated, or `"hash_mismatch"` when the file
    /// is the right kind but its contents differ and `accept_changed` is false.
    pub status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub artifact: Option<Artifact>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub expected_sha256: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub actual_sha256: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub actual_size: Option<u64>,
}

/// Points a linked file entry at a new regular file on `device`.
/// Refuses symlinks, folders, and different file kinds. When the SHA-256
/// differs and `accept_changed` is false, returns `status: "hash_mismatch"`
/// so the caller can ask the user before accepting.
pub fn locate_file(
    root: &Path,
    a: &Artifact,
    device: &str,
    rel: &str,
    new_path: &Path,
    accept_changed: bool,
) -> Result<LocateFileResult> {
    let mut a = a.clone();
    let i = a
        .files
        .iter()
        .position(|f| f.path == rel)
        .ok_or_else(|| format!("{rel} isn't in this model."))?;
    if !a.files[i].is_linked() {
        return Err("That file is already in the model store.".into());
    }
    let (meta, abs) = check_regular_file(new_path)?;
    let want_kind = naming::part_kind(&a.files[i].path);
    let got_name = abs
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    let got_kind = naming::part_kind(&got_name);
    if want_kind.is_none() || want_kind != got_kind {
        let fname = a.files[i]
            .path
            .rsplit('/')
            .next()
            .unwrap_or(&a.files[i].path);
        return Err(format!(
            "Pick the same kind of file (.{}) as {fname}.",
            want_kind.unwrap_or("stl")
        ));
    }
    let (size, sha) = sha_file(&abs)?;
    if sha != a.files[i].sha256 && !accept_changed {
        return Ok(LocateFileResult {
            status: "hash_mismatch".into(),
            artifact: None,
            expected_sha256: Some(a.files[i].sha256.clone()),
            actual_sha256: Some(sha),
            actual_size: Some(size),
        });
    }
    let map = a.files[i].linked.get_or_insert_with(Default::default);
    map.insert(device.to_string(), abs.to_string_lossy().into_owned());
    a.files[i].size = size;
    a.files[i].sha256 = sha;
    a.files[i].mtime = file_mtime(&meta);
    a.files[i].missing = false;
    write_mirror(root, &a)?;
    Ok(LocateFileResult {
        status: "ok".into(),
        artifact: Some(a),
        expected_sha256: None,
        actual_sha256: None,
        actual_size: None,
    })
}

/// Copies one original into the store under a hidden name first, so a copy that
/// stops halfway is never taken for the file. Never writes over a file.
fn copy_whole(src: &Path, dest: &Path) -> Result<(u64, String)> {
    if fs::symlink_metadata(dest).is_ok() {
        return Err(format!("There's a file at {} already.", dest.display()));
    }
    let want = sha_file(src)?;
    let name = dest.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let tmp = dest.with_file_name(format!(".{name}.copying"));
    let _ = fs::remove_file(&tmp);
    let done = (|| {
        let from = fs::File::open(src).map_err(|e| format!("Couldn't read {}: {e}", src.display()))?;
        if copy_hashed(from, &tmp)? != want {
            return Err(format!("The copy of {name} didn't match the original. Nothing was changed."));
        }
        fs::rename(&tmp, dest).map_err(|e| format!("Couldn't write {}: {e}", dest.display()))
    })();
    if done.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    done.map(|_| want)
}

/// Copies a single linked file into the model store, verifies its SHA-256,
/// then clears its `linked` map. The original file stays untouched.
pub fn copy_in_file(root: &Path, a: &Artifact, device: &str, rel: &str) -> Result<Artifact> {
    let mut a = a.clone();
    let i = a
        .files
        .iter()
        .position(|f| f.path == rel)
        .ok_or_else(|| format!("{rel} isn't in this model."))?;
    if !a.files[i].is_linked() {
        return Ok(a);
    }
    let src = file_path(&a, root, device, rel)?;
    let (copied_size, copied_sha) = copy_whole(&src, &root.join(&a.folder).join(rel))?;
    a.files[i].size = copied_size;
    a.files[i].sha256 = copied_sha;
    a.files[i].linked = None;
    a.files[i].mtime = None;
    a.files[i].missing = false;
    write_mirror(root, &a)?;
    Ok(a)
}

/// Copies all per-file linked parts of a model into the model store, checking
/// every original is reachable first, verifying each hash, then updating the
/// record. Originals stay untouched.
pub fn copy_in_all_files(root: &Path, a: &Artifact, device: &str) -> Result<Artifact> {
    let rels: Vec<String> = a
        .files
        .iter()
        .filter(|f| f.is_linked())
        .map(|f| f.path.clone())
        .collect();
    if rels.is_empty() {
        return Ok(a.clone());
    }
    for rel in &rels {
        file_path(a, root, device, rel)?;
    }
    let mut cur = a.clone();
    for (i, rel) in rels.iter().enumerate() {
        match copy_in_file(root, &cur, device, rel) {
            Ok(next) => cur = next,
            Err(e) => {
                // All or nothing: the copies made so far go, the links stay.
                for done in &rels[..i] {
                    let _ = fs::remove_file(root.join(&a.folder).join(done));
                }
                write_mirror(root, a)?;
                return Err(e);
            }
        }
    }
    Ok(cur)
}

/// Copies a linked-folder model (`Artifact.link`) into the model store,
/// verifying every file's SHA-256 before clearing `Artifact.link` and
/// removing `LOCATION.txt` / shortcuts. The original folder stays untouched.
pub fn copy_in_folder(root: &Path, a: &Artifact, device: &str) -> Result<Artifact> {
    if !a.is_linked() {
        return Ok(a.clone());
    }
    let src_root = files_root(a, root, device).ok_or(
        "This model is linked to a folder on another computer. Locate it first, or copy it in on that computer.",
    )?;
    let store_dir = root.join(&a.folder);
    let walked = walk(&src_root)?;
    let mut created: Vec<PathBuf> = Vec::new();
    let copy_res = (|| -> Result<()> {
        for (rel, src_p, _) in &walked {
            if rel == "LOCATION.txt" || rel.starts_with(".spoolbook/") {
                continue;
            }
            let dest = store_dir.join(rel);
            copy_whole(src_p, &dest)?;
            created.push(dest);
        }
        Ok(())
    })();
    if let Err(e) = copy_res {
        for p in created.iter().rev() {
            let _ = fs::remove_file(p);
            prune_empty(&store_dir, p.parent());
        }
        return Err(e);
    }
    // Remove link placeholders from the store folder.
    let _ = fs::remove_file(store_dir.join("LOCATION.txt"));
    let placeholder = safe_name(&a.title);
    let _ = fs::remove_file(store_dir.join(format!("{placeholder}.webloc")));
    let _ = fs::remove_file(store_dir.join(format!("{placeholder}.url")));
    let mut next = a.clone();
    next.link = None;
    refresh_files(root, &next, device)
}

/// Every model in a store with its `.spoolbook/model.json`, with its folder
/// as found (it may have been moved by hand).
pub fn find_models(root: &Path) -> Vec<Artifact> {
    let mut out = Vec::new();
    let mut stack = vec![(root.to_path_buf(), String::new(), 0usize)];
    while let Some((d, rel, depth)) = stack.pop() {
        let mirror = d.join(MIRROR);
        if depth > 0 && mirror.is_file() {
            if let Some(mut a) = fs::read(&mirror)
                .ok()
                .and_then(|b| serde_json::from_slice::<Artifact>(&b).ok())
            {
                a.folder = rel.clone();
                out.push(a);
            }
            continue;
        }
        if depth >= 7 {
            continue;
        }
        let Ok(rd) = fs::read_dir(&d) else { continue };
        for e in rd.flatten() {
            let name = e.file_name().to_string_lossy().into_owned();
            if naming::is_junk(&name) || !e.file_type().map(|t| t.is_dir()).unwrap_or(false) {
                continue;
            }
            let r = if rel.is_empty() {
                name
            } else {
                format!("{rel}/{name}")
            };
            stack.push((e.path(), r, depth + 1));
        }
    }
    out.sort_by(|a, b| a.folder.cmp(&b.folder));
    out
}

/// A small picture of one part (drawn from its mesh), kept by the file's
/// hash in `.spoolbook/parts/` so it's drawn once.
pub fn part_thumb(root: &Path, a: &Artifact, device: &str, rel: &str) -> Result<Option<Vec<u8>>> {
    let f = a
        .files
        .iter()
        .find(|f| f.path == rel)
        .ok_or("No such file in this model.")?;
    let cache = root
        .join(&a.folder)
        .join(".spoolbook/parts")
        .join(format!("{}.png", &f.sha256[..f.sha256.len().min(16)]));
    if let Ok(b) = fs::read(&cache) {
        return Ok(Some(b));
    }
    let p = file_path(a, root, device, rel)?;
    let png = if naming::role_of(rel) == "image" {
        fs::read(&p).ok().and_then(|b| pictures::thumbnail(&b, 240))
    } else {
        pictures::render_file(&p, 240, MAX_RENDER)
    };
    let Some(png) = png else {
        return Ok(None);
    };
    if let Some(d) = cache.parent() {
        let _ = fs::create_dir_all(d);
    }
    let _ = fs::write(&cache, &png);
    Ok(Some(png))
}

#[cfg(test)]
mod tests;
