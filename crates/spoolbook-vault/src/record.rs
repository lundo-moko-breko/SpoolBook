//! An artifact as the Library keeps it (`artifacts/<id>.json`), mirrored to
//! `.spoolbook/model.json` in the model's folder so the store describes
//! itself and the Library index can be rebuilt from it.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Artifact {
    pub id: String,
    pub title: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub description: String,
    #[serde(default)]
    pub tags: Vec<String>,
    /// `personal`, `for-sale` or `client-owned`.
    #[serde(default = "personal")]
    pub ownership: String,
    /// The shop (for sale) or client (client owned).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub owner: Option<String>,
    /// Category and subcategory folder names.
    pub category: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subcategory: Option<String>,
    /// Optional per-model details for filtering and browsing.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub genre: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub universe: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scale: Option<String>,
    /// Shown as "Type" in the UI (e.g. Display piece, Game piece, Kit).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
    /// The model store it lives in, and its folder there.
    pub store: String,
    pub folder: String,
    /// Linked: the files stay in a folder outside the store, by computer.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub link: Option<Link>,
    #[serde(default)]
    pub source: Source,
    /// The cover picture, relative to the model's folder (in the store).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cover: Option<String>,
    /// Every file, relative to the model's files (the store folder, or the
    /// linked folder).
    #[serde(default)]
    pub files: Vec<FileEntry>,
    /// The printable parts (one per model file), grouped by folder.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub parts: Vec<Part>,
    /// Branch name → its newest revision.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub branches: BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub revisions: Vec<Revision>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub plates: Option<u32>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub objects: Vec<String>,
    #[serde(default)]
    pub created_at: String,
    /// Brought in by a watcher (spec §6f Watchers): where it came from and
    /// anything to check, shown while it's tagged Incoming review.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub incoming: Option<Incoming>,
    /// Print pictures starred or cropped for this model's cover.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub print_pictures: Vec<PrintPicture>,
    /// Fields a newer SpoolBook (or the Library) added: kept as they are.
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// Minimum fractional width/height for a print-picture crop (`> 0.02`).
pub const MIN_CROP: f32 = 0.021;

/// Clamps a `[x, y, w, h]` fractional crop rectangle into `0..=1` with `w > 0.02`,
/// `h > 0.02`, `x + w <= 1.0`, and `y + h <= 1.0`.
pub fn clamp_crop(crop: [f32; 4]) -> [f32; 4] {
    if !crop.iter().all(|v| v.is_finite()) {
        return [0.0, 0.0, 1.0, 1.0];
    }
    let mut x = crop[0].clamp(0.0, 1.0 - MIN_CROP);
    let mut y = crop[1].clamp(0.0, 1.0 - MIN_CROP);
    let w = crop[2].clamp(MIN_CROP, 1.0);
    let h = crop[3].clamp(MIN_CROP, 1.0);
    if x + w > 1.0 {
        x = (1.0 - w).max(0.0);
    }
    if y + h > 1.0 {
        y = (1.0 - h).max(0.0);
    }
    let w = w.min(1.0 - x).max(MIN_CROP);
    let h = h.min(1.0 - y).max(MIN_CROP);
    [x, y, w, h]
}

/// A finished-print picture starred or cropped for a model.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct PrintPicture {
    pub path: String,
    #[serde(default)]
    pub favourite: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub crop: Option<[f32; 4]>,
}

fn personal() -> String {
    "personal".into()
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct Incoming {
    /// The watcher's id and its name when the model came in.
    pub watcher: String,
    #[serde(default)]
    pub watcher_name: String,
    /// The file or folder it came from, inside the watched folder.
    pub file: String,
    pub at: String,
    /// Things to check, e.g. "Category Foo isn't in your list".
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub notes: Vec<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Link {
    /// Device id → the folder's path on that computer.
    pub paths: BTreeMap<String, String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Source {
    /// `3mf`, `model` (one STL/STEP/OBJ), `folder`, `zip`, or `new` (started
    /// from just a name, with no original file).
    #[serde(default)]
    pub kind: String,
    #[serde(default)]
    pub original_name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub designer: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub license: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct FileEntry {
    pub path: String,
    pub size: u64,
    pub sha256: String,
    /// `base`, `variant`, `revision`, `model`, `design`, `image`, `doc`,
    /// `sliced` or `other`.
    pub role: String,
    /// A sliced file: what it was sliced for and from, read when it was kept.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sliced: Option<SlicedFor>,
    /// Your own name for it, shown instead of the file name.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub notes: String,
    /// `tested`, `good`, `failed` or `archived`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<String>,
    /// The one to use first (for its printer, when it's sliced).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub favorite: bool,
    /// Linked loose part: the file stays outside the store, by computer
    /// (`device -> absolute path`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub linked: Option<BTreeMap<String, String>>,
    /// Last observed modification time (epoch nanoseconds) for a linked file.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mtime: Option<u64>,
    /// True when a linked file's original was missing during the last check.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub missing: bool,
}

impl FileEntry {
    pub fn is_linked(&self) -> bool {
        self.linked.as_ref().is_some_and(|m| !m.is_empty())
    }

    /// Copies what you set on a file (label, notes, status, favorite, sliced facts).
    pub fn keep_meta(&mut self, old: &FileEntry) {
        self.label = old.label.clone();
        self.notes = old.notes.clone();
        self.status = old.status.clone();
        self.favorite = old.favorite;
        if self.sliced.is_none() {
            self.sliced = old.sliced.clone();
        }
    }
}

/// What a sliced file was made for: the printer model or preset the slicer
/// wrote into it, and the revision it was sliced from, where known.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct SlicedFor {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub printer: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub nozzle: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub plate: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub time_s: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub total_g: Option<f64>,
    /// Which of your printers sent it back, when a slicer did.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub received_by: Option<String>,
    /// The revision it was sliced from (`r3`), when known.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from_rev: Option<String>,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub kept_at: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct Part {
    pub path: String,
    pub name: String,
    /// The folder it came in ("Head", "Left arm"…), empty at the top.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub group: String,
    #[serde(default = "one")]
    pub qty: u32,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub notes: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub material: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    /// `todo`, `printed`, `failed` or `done` (painted, assembled…).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub supports: Option<bool>,
}

fn one() -> u32 {
    1
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct Revision {
    /// `r1`, `r2`… counted across the whole artifact.
    pub id: String,
    pub branch: String,
    #[serde(default)]
    pub parents: Vec<String>,
    /// Where its file is now (kept revisions are renamed `_r<n>`).
    pub file: String,
    pub sha256: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub notes: String,
    pub created_at: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub created_by: String,
    /// Times its file was overwritten in place, oldest first.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub amended: Vec<Amend>,
    /// Previous relative paths before this revision's file was renamed, oldest first.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub renamed_from: Vec<String>,
    /// Its file was deleted (it's in the trash for a while); the history stays.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub removed: bool,
}

/// One overwrite of a revision's file. The file before it went to
/// `.spoolbook/trash/` for a while.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct Amend {
    pub at: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub by: String,
    /// The hash of the file it replaced.
    pub previous: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub notes: String,
}

impl Artifact {
    pub fn is_linked(&self) -> bool {
        self.link.is_some()
    }

    /// The number in `r<n>`.
    pub fn rev_number(id: &str) -> u32 {
        id.trim_start_matches('r').parse().unwrap_or(0)
    }

    pub fn next_revision(&self) -> u32 {
        self.revisions
            .iter()
            .map(|r| Self::rev_number(&r.id))
            .max()
            .unwrap_or(0)
            + 1
    }
}
