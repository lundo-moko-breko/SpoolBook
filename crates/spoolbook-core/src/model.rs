//! Record types (spec §4). Every record keeps fields it doesn't know about in
//! `extra`, so a newer SpoolBook on another computer never loses data when an
//! older one re-saves the file.

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

pub const REAGENT_SCHEMA: u32 = 1;

/// A filament product (spec §4.1).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Reagent {
    pub id: String,
    #[serde(default = "one")]
    pub schema: u32,
    pub brand: String,
    pub name: String,
    /// Material family from the Lore: PLA, PETG, ABS, ASA, PA, TPU, PC...
    pub family: String,
    /// The slicer's filament type when it's more specific, e.g. "PLA-CF".
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub material: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub traits: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub colors: Vec<Color>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub diameter: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub density: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub nozzle_temp: Option<NozzleTemp>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bed_temp: Option<BedTemp>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub chamber_temp: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_volumetric_speed: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub flow_ratio: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fan: Option<Fan>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub drying: Option<Drying>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub storage_rh_max: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub needs_enclosure: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub abrasive: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub soluble: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub support_role: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub notes: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub sources: Vec<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub confidence: Option<Confidence>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

fn one() -> u32 {
    1
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Color {
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hex: Option<String>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct NozzleTemp {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub recommended: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub first_layer: Option<f64>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// Bed temperature, per plate type where known. `default` / `range` are used
/// when a source doesn't split by plate.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct BedTemp {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub range: Option<[f64; 2]>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub textured_pei: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub smooth_pei: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cool_plate: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub engineering: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub supertack: Option<f64>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Fan {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub overhang: Option<f64>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Drying {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub temp: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hours: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_c: Option<f64>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// How far a Lore entry has been proved (spec §5, Proving).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Confidence {
    pub level: ConfidenceLevel,
    #[serde(default)]
    pub proved_by: u32,
    #[serde(default)]
    pub printers_tested: Vec<String>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ConfidenceLevel {
    Draft,
    Tested,
    Proven,
    Verified,
}

/// A printer model you can pick when adding a companion (spec §4.2a).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CatalogPrinter {
    pub id: String,
    pub brand: String,
    pub model: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub family: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub nozzles: Vec<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub build_volume: Option<BuildVolume>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_plate: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub firmware: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub host_type: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_nozzle_temp: Option<f64>,
    /// Frame type from the slicer profile: "i3" (bed slinger), "corexy", "hbot", "delta".
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub structure: Option<String>,
    /// True for bedslinger (moving-Y bed) printers such as Bambu A1/A1 mini, Prusa MK-series, Ender-3.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub bedslinger: bool,
    /// The slicer profile says the printer can set and hold a chamber temperature.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub chamber_control: Option<bool>,
    /// The slicer profile says the printer has air filtration.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub air_filtration: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_speed: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_accel: Option<f64>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub default_filaments: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cover: Option<String>,
    /// Ways SpoolBook could connect to it (from research/printer-control.md).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub control: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub machine_presets: Vec<String>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BuildVolume {
    pub x: f64,
    pub y: f64,
    pub z: f64,
}

pub const COMPANION_SCHEMA: u32 = 1;

/// One of your printers (spec §4.2). Starts from a catalog model.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Companion {
    pub id: String,
    #[serde(default = "one")]
    pub schema: u32,
    /// Your name for it, e.g. "Sparky".
    pub nickname: String,
    /// Catalog printer it's based on (`CatalogPrinter::id`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub catalog_id: Option<String>,
    pub brand: String,
    pub model: String,
    /// Nozzles you own for it, e.g. ["0.4 hardened", "0.6"].
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub nozzles: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub plates: Vec<String>,
    /// Multi-material unit, e.g. "AMS Lite", "ACE Pro", "QuarTeks".
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unit: Option<String>,
    /// Every way filament reaches the head: units, the spool holder, a side
    /// port, a direct-to-head mount. Empty means one feed made from `unit`.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub feeds: Vec<Feed>,
    /// Nozzles that print independently (an H2D has 2). None means 1.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub heads: Option<u32>,
    /// `open`, `enclosed` (passive: the bed warms the chamber) or `heated`
    /// (an active chamber heater), stock or added later. None means not set.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub enclosure: Option<String>,
    /// Manual feeds switched in right now, by feed id.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub manual_in_use: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub notes: Option<String>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// One filament feed on a printer (spec §4.2b).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Feed {
    /// Stable id; spools refer to it. The first feed of older printers is "main".
    pub id: String,
    /// e.g. "AMS Lite", "Side port", "Top TPU mount".
    pub name: String,
    /// `unit`, `holder`, `port`, `direct` or `other`.
    #[serde(default = "other_kind")]
    pub kind: String,
    #[serde(default = "one")]
    pub slots: u32,
    /// One of [`STORAGE`]. None means the usual for this kind of feed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub storage: Option<String>,
    /// Switched over by hand (a spool holder or a top TPU mount on a printer
    /// with a unit): while it's in use, the automatic feeds on its nozzle pause.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub manual: bool,
    /// Which nozzle (print head) it feeds, from 1, on printers with more than one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub head: Option<u32>,
    /// A box that feeds several nozzles: the nozzle for each slot, in slot
    /// order (`[1, 2]` is 1 to 1). Empty means every slot goes to `head`.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub slot_heads: Vec<u32>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// Minimum stock target for a filament or one of its colors (B13 L6).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct KeepStocked {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min_spools: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min_g: Option<f64>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

impl KeepStocked {
    pub fn check(&self) -> std::result::Result<(), String> {
        let mut count = 0usize;
        if let Some(n) = self.min_spools {
            if n == 0 {
                return Err("keep_stocked.min_spools must be > 0".into());
            }
            count += 1;
        }
        if let Some(g) = self.min_g {
            if !g.is_finite() || g <= 0.0 {
                return Err("keep_stocked.min_g must be > 0".into());
            }
            count += 1;
        }
        if count == 0 {
            return Err("keep_stocked needs at least one of min_spools or min_g".into());
        }
        Ok(())
    }
}

/// A filament you own, in the Stash (spec §4.2b): which reagent, and which
/// colors. Each physical spool is its own [`Spool`] record; `spools` on a
/// color only counts older spools that don't have one yet.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct StashFilament {
    /// Same as the reagent id it points to.
    pub id: String,
    #[serde(default = "one")]
    pub schema: u32,
    pub reagent_id: String,
    #[serde(default)]
    pub colors: Vec<OwnedColor>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub notes: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub keep_stocked: Option<KeepStocked>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct OwnedColor {
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hex: Option<String>,
    /// Spools of this color without their own [`Spool`] record (libraries
    /// made before individual spools). SpoolBook turns them into records the
    /// next time you edit the filament, and writes 0 here.
    #[serde(default = "one")]
    pub spools: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub keep_stocked: Option<KeepStocked>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// One physical spool (spec §4.2b, §6a Barcodes), in `stash/spools/<id>.json`.
/// Where it is lives here and only here: no `location` means the Stash.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Spool {
    /// e.g. "sunlu-petg-black-3".
    pub id: String,
    #[serde(default = "one")]
    pub schema: u32,
    pub reagent_id: String,
    /// Color name, matching the color in the stash filament.
    pub color: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hex: Option<String>,
    /// Filament on a full spool, in grams (usually 1000).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub weight_g: Option<f64>,
    /// The empty spool, so a weighing on a kitchen scale gives what's left.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub spool_weight_g: Option<f64>,
    /// Filament left, in grams. None means not weighed yet.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub remaining_g: Option<f64>,
    /// Barcode of the package it came in, as a 14-digit GTIN.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub gtin: Option<String>,
    /// Dates (YYYY-MM-DD).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub added: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub opened: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub emptied: Option<String>,
    /// When it last moved (YYYY-MM-DD), so time in open air can be counted.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub moved: Option<String>,
    /// Last time it was dried.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dried: Option<String>,
    /// Loaded on a printer or kept in a place. None means it's on the shelf.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub location: Option<SpoolLocation>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub notes: Option<String>,
    /// What you paid for this spool, in the library's currency.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub price: Option<f64>,
    /// Weighings over its life (spec §4.2e), oldest first.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub weighings: Vec<Weighing>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// Where a spool is: loaded in a printer slot, or in one of your storage
/// places. A spool with no location is on the shelf (the Stash).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SpoolLocation {
    /// Companion id, when loaded.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub companion: Option<String>,
    /// Which of the printer's filament feeds (an AMS, the spool holder, a side
    /// port...), by feed id. None means its first feed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub feed: Option<String>,
    /// Slot number from 1 within that feed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub slot: Option<u32>,
    /// Storage place id (`stash/places/<id>.json`), when stored.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub place: Option<String>,
}

/// Kinds of storage place. Free text is allowed too; these are the ones the app offers.
pub const PLACE_KINDS: &[&str] = &["shelf", "dry_box", "feeder_box", "humidity_bin", "dryer", "vacuum_bag", "cabinet", "other"];

/// A place where you keep spools (spec §4.2b): a shelf, a dry box, a dryer...
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Place {
    pub id: String,
    #[serde(default = "one")]
    pub schema: u32,
    /// Your name for it, e.g. "Garage rack, top shelf".
    pub name: String,
    /// One of [`PLACE_KINDS`]. Spools leaving a `dryer` get a dried date.
    #[serde(default = "other_kind")]
    pub kind: String,
    /// How many spools fit. None means no limit (an open shelf).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub slots: Option<u32>,
    /// One of [`STORAGE`]. None means the usual for its kind.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub storage: Option<String>,
    /// Target humidity in %, for dry boxes and controlled bins.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub humidity_pct: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub notes: Option<String>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// How well a place or a printer's filament feed keeps moisture out, used for
/// "been in open air for N days" notes: `open`, `enclosed` (no desiccant),
/// `desiccant` (enclosed with desiccant) or `drying` (heated or humidity-controlled).
pub const STORAGE: &[&str] = &["open", "enclosed", "desiccant", "drying"];

fn other_kind() -> String {
    "other".into()
}

impl Spool {
    pub fn check(&self) -> std::result::Result<(), String> {
        if let Some(p) = self.price {
            if !p.is_finite() || p < 0.0 {
                return Err("price can't be negative".into());
            }
        }
        for w in &self.weighings {
            if !WEIGH_STEPS.contains(&w.step.as_str()) {
                return Err(format!("weighing step {:?} must be one of {WEIGH_STEPS:?}", w.step));
            }
            for v in [Some(w.gross_g), w.tare_g, w.net_g].into_iter().flatten() {
                if !v.is_finite() || v < 0.0 {
                    return Err("weights can't be negative".into());
                }
            }
        }
        if self.reagent_id.is_empty() {
            return Err("a spool needs a filament (reagent_id)".into());
        }
        if self.color.trim().is_empty() {
            return Err("a spool needs a color".into());
        }
        for (name, v) in [("weight_g", self.weight_g), ("spool_weight_g", self.spool_weight_g), ("remaining_g", self.remaining_g)] {
            if let Some(v) = v {
                if !v.is_finite() || v < 0.0 {
                    return Err(format!("{name} can't be negative"));
                }
            }
        }
        if let Some(l) = &self.location {
            match (&l.companion, &l.place) {
                (Some(c), None) if !c.is_empty() && l.slot != Some(0) => {}
                (None, Some(p)) if !p.is_empty() && l.slot.is_none() && l.feed.is_none() => {}
                _ => return Err("a spool is either loaded in a printer slot (from 1) or in one place".into()),
            }
            if self.emptied.is_some() {
                return Err("a used up spool can't be loaded or stored".into());
            }
        }
        Ok(())
    }
}

/// Characters a label code may use: no 0/O, 1/I/L, so a code can be read
/// off a scuffed sticker and typed in (spec §6e). Stored lowercase.
pub const LABEL_ALPHABET: &str = "23456789abcdefghjkmnpqrstuvwxyz";
/// What a label can be stuck on.
pub const LABEL_TARGETS: &[&str] = &["spool", "place", "slot", "companion", "item"];

/// A label code: 6 characters from [`LABEL_ALPHABET`].
pub fn is_label_code(s: &str) -> bool {
    s.len() == 6 && s.chars().all(|c| LABEL_ALPHABET.contains(c))
}

/// When a spool was weighed.
pub const WEIGH_STEPS: [&str; 5] = ["added", "opened", "stored", "check", "used_up"];

/// One reading from a scale, portable to Spoolman and OpenPrintTag: the
/// spool on the scale (`gross_g`), the empty spool (`tare_g`) and the
/// filament (`net_g`).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Weighing {
    pub at: String,
    pub step: String,
    pub gross_g: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tare_g: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub net_g: Option<f64>,
    /// "manual", or the scale's id.
    #[serde(default = "manual")]
    pub source: String,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}
fn manual() -> String {
    "manual".into()
}

/// Issue tags for Journal entries.
pub const JOURNAL_ISSUES: [&str; 12] = [
    "tangle", "brittle", "wet", "clog", "adhesion", "stringing", "warping", "diameter", "color", "spool", "feed", "other",
];

/// Kinds of notices (spec §6g). Each kind is one row in Settings ›
/// Notifications, where you pick how it reaches you.
pub const NOTICE_KINDS: [&str; 16] = [
    "print_done", "print_failed", "print_paused", "printer_error", "printer_offline", "camera_problem", "spool_low", "spool_exposed", "restock", "drying_done", "desiccant_due",
    "humidity", "vault_review", "watcher_problem", "maintenance_due", "other",
];

/// Ticket lifecycle states (spec §5 Lore).
pub const TICKET_STATUSES: [&str; 2] = ["open", "resolved"];
/// Ticket categories (spec §5 Lore).
pub const TICKET_KINDS: [&str; 3] = ["break_fix", "maintenance", "other"];

/// One activity note on a ticket.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct TicketActivity {
    pub at: String,
    pub by: String,
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub photo: Option<String>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// Optional links from a ticket to related library records.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct TicketLinks {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reagent: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub spool: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub artifact: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub print: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub journal: Option<String>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// A break/fix or maintenance ticket (`tickets/<id>.json`).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Ticket {
    pub id: String,
    #[serde(default = "schema_one")]
    pub schema: u32,
    pub title: String,
    pub status: String,
    pub kind: String,
    #[serde(default)]
    pub companion: String,
    #[serde(default)]
    pub down: bool,
    pub opened_at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub down_from: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub down_to: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resolved_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resolution: Option<String>,
    #[serde(default)]
    pub activity: Vec<TicketActivity>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub links: Option<TicketLinks>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub tags: Vec<String>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}
/// How an alert entered the permanent alert log (`alert-log/<yyyy>/<id>.json`).
pub const ALERT_LOG_HOWS: [&str; 3] = ["cleared", "resolved_itself", "logged"];

/// What an alert log entry was about.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct AlertLogAbout {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub printer: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub spool: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub artifact: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file: Option<String>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// Permanent history of a cleared or resolved notice (`alert-log/<yyyy>/<log id>.json`).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct AlertLog {
    pub id: String,
    #[serde(default = "schema_one")]
    pub schema: u32,
    pub notice: String,
    pub kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub level: Option<String>,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    pub at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cleared_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cleared_by: Option<String>,
    pub how: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub about: Option<AlertLogAbout>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub journal: Option<String>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// Origin of a maintenance schedule (`maintenance/<id>.json`).
pub const MAINTENANCE_SOURCES: [&str; 2] = ["recommended", "custom"];

/// Interval thresholds for a maintenance schedule. Due when any present limit is reached.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct MaintenanceEvery {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hours: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub days: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prints: Option<u32>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// When and by which device a maintenance task was last completed.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct MaintenanceDone {
    pub at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub by: Option<String>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// A recommended or custom maintenance schedule for one printer (`maintenance/<id>.json`).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Maintenance {
    pub id: String,
    #[serde(default = "schema_one")]
    pub schema: u32,
    pub companion: String,
    pub task: String,
    pub every: MaintenanceEvery,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub created_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_done: Option<MaintenanceDone>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub snooze_until: Option<String>,
    #[serde(default)]
    pub paused: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub template: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub notes: Option<String>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// Allowed kinds for a private note record (`notes/<id>.json`).
pub const NOTE_KINDS: [&str; 2] = ["note", "article"];

/// Allowed mention target kinds inside a note's `mentions` array.
pub const NOTE_MENTION_KINDS: [&str; 8] = [
    "companion",
    "reagent",
    "spool",
    "stash_filament",
    "artifact",
    "ticket",
    "print",
    "maintenance",
];

/// Maximum body size in bytes (200 KB) for a private note.
pub const NOTE_MAX_BODY_BYTES: usize = 200 * 1024;

/// A record referenced via `@`-tag in a note's Markdown body.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct NoteMention {
    pub kind: String,
    pub id: String,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// A private note or article (`notes/<id>.json`, B13 L5).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Note {
    pub id: String,
    #[serde(default = "schema_one")]
    pub schema: u32,
    pub kind: String,
    pub title: String,
    #[serde(default)]
    pub body: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub tags: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub mentions: Vec<NoteMention>,
    pub visibility: String,
    #[serde(default)]
    pub pinned: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub created_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub updated_at: Option<String>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// Allowed `buy_again` values on a shopping list item.
pub const BUY_AGAIN_VALUES: [&str; 3] = ["yes", "maybe", "no"];

/// One item on the shared shopping list (`shopping/<id>.json`).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ShoppingItem {
    pub id: String,
    #[serde(default = "schema_one")]
    pub schema: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reagent_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub brand: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub material: Option<String>,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hex: Option<String>,
    pub qty: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub store: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub store_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub price: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub buy_again: Option<String>,
    #[serde(default)]
    pub ticked: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ticked_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bought_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub deleted_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub added_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub updated_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub updated_by: Option<String>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

fn schema_one() -> u32 {
    1
}
