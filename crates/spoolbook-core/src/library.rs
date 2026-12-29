//! The user's library folder (spec §3): `library.json` plus one file per record.

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::error::{Error, Result};
use crate::model::{Companion, Place, Reagent, ShoppingItem, Spool, StashFilament};
use crate::slug::slugify;
use crate::store::{is_sync_conflict_name, version_of, Expect, Store, Version};

pub const LIBRARY_FILE: &str = "library.json";
pub const LIBRARY_SCHEMA: u32 = 1;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LibraryInfo {
    pub schema: u32,
    pub id: String,
    pub name: String,
    pub created_at: String,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

pub struct Library {
    store: Box<dyn Store>,
    pub info: LibraryInfo,
    /// Records already read, by path, with the size and change time they
    /// had. Listing a kind re-reads only files that changed since, which
    /// matters on a network share where every read is a round trip.
    cache: Mutex<HashMap<String, Cached>>,
    /// Other small files read by [`Library::read_listed`], the same way.
    files: Mutex<HashMap<String, CachedFile>>,
    #[cfg(feature = "index")]
    index: Option<crate::index::Index>,
}

struct CachedFile {
    size: u64,
    modified: u128,
    bytes: std::sync::Arc<[u8]>,
}

struct Cached {
    size: u64,
    modified: u128,
    record: StoredRecord,
}

impl Library {
    /// Opens an existing library. An empty folder becomes a new library;
    /// a folder with other files in it is refused so we never scatter records
    /// into, say, someone's Documents folder by mistake.
    pub fn open_or_create(store: Box<dyn Store>, name: &str) -> Result<Self> {
        match store.read(LIBRARY_FILE)? {
            Some(bytes) => {
                let info: LibraryInfo = serde_json::from_slice(&bytes)
                    .map_err(|source| Error::Json { path: LIBRARY_FILE.into(), source })?;
                if info.schema > LIBRARY_SCHEMA {
                    return Err(Error::Invalid(format!(
                        "This library was made by a newer SpoolBook (schema {}). Please update SpoolBook.",
                        info.schema
                    )));
                }
                Ok(Library {
                    store,
                    info,
                    cache: Mutex::new(HashMap::new()),
                    files: Mutex::new(HashMap::new()),
                    #[cfg(feature = "index")]
                    index: None,
                })
            }
            None => {
                if let Some(to) = store.read(crate::moving::MOVED_FILE)?.and_then(|b| crate::moving::moved_note(&b)) {
                    return Err(Error::Invalid(to.says()));
                }
                if !store.list("")?.is_empty() {
                    return Err(Error::Invalid(
                        "This folder already has other files in it. Pick an empty folder for a new SpoolBook library, or one that already has a library.json.".into(),
                    ));
                }
                let created_at = now_rfc3339();
                let info = LibraryInfo {
                    schema: LIBRARY_SCHEMA,
                    id: version_of(format!("{created_at}{}{name}", std::process::id()).as_bytes())[..16].to_string(),
                    name: name.to_string(),
                    created_at,
                    extra: Map::new(),
                };
                store.write(LIBRARY_FILE, &to_pretty(&info)?, Expect::Absent)?;
                Ok(Library {
                    store,
                    info,
                    cache: Mutex::new(HashMap::new()),
                    files: Mutex::new(HashMap::new()),
                    #[cfg(feature = "index")]
                    index: None,
                })
            }
        }
    }

    /// Renames the library. The name lives in `library.json`, so every
    /// computer sees it; the folder itself keeps its name.
    pub fn rename(&mut self, name: &str) -> Result<()> {
        let name = name.trim();
        if name.is_empty() || name.chars().count() > 80 {
            return Err(Error::Invalid("A library name needs 1 to 80 characters.".into()));
        }
        // Re-read so a rename from another computer, or fields a newer
        // SpoolBook added, aren't lost.
        let bytes = self.store.read(LIBRARY_FILE)?.ok_or_else(|| Error::Invalid("library.json is missing".into()))?;
        let mut info: LibraryInfo =
            serde_json::from_slice(&bytes).map_err(|source| Error::Json { path: LIBRARY_FILE.into(), source })?;
        info.name = name.to_string();
        self.store.write(LIBRARY_FILE, &to_pretty(&info)?, Expect::Version(version_of(&bytes)))?;
        self.info = info;
        Ok(())
    }

    pub fn store(&self) -> &dyn Store {
        self.store.as_ref()
    }

    #[cfg(feature = "index")]
    pub fn attach_index(&mut self, index: crate::index::Index) -> Result<crate::index::ReconcileStats> {
        let stats = index.reconcile(self.store.as_ref(), RecordKind::ALL)?;
        self.index = Some(index);
        Ok(stats)
    }

    #[cfg(feature = "index")]
    pub fn reconcile(&self) -> Result<Option<crate::index::ReconcileStats>> {
        match &self.index {
            Some(idx) => Ok(Some(idx.reconcile(self.store.as_ref(), RecordKind::ALL)?)),
            None => Ok(None),
        }
    }

    #[cfg(feature = "index")]
    fn refresh_index_from_store(&self, kind: RecordKind, path: &str) {
        let Some(idx) = &self.index else { return };
        match self.store.read(path) {
            Ok(Some(bytes)) => {
                if let Ok(record @ Value::Object(_)) = serde_json::from_slice::<Value>(&bytes) {
                    let rec = StoredRecord { path: path.to_string(), version: version_of(&bytes), record };
                    let (size, mtime) = match self.store.stat(path) {
                        Ok(Some(e)) if e.size == bytes.len() as u64 => (e.size, e.modified.unwrap_or(0)),
                        _ => (bytes.len() as u64, 0),
                    };
                    let _ = idx.put(kind, &rec, size, mtime);
                }
            }
            Ok(None) => {
                let _ = idx.remove(path);
            }
            Err(_) => {}
        }
    }

    /// Saves one of your records. `path` and `expect` come from the loaded
    /// file when editing; a new record goes to its kind's folder and must not
    /// exist yet, so two computers can't silently create the same one.
    pub fn save_record(
        &self,
        kind: RecordKind,
        record: Value,
        path: Option<&str>,
        expect: Option<Version>,
        device_id: &str,
    ) -> Result<(String, Version)> {
        let saved = self.save_record_full(kind, record, path, expect, device_id)?;
        Ok((saved.path, saved.version))
    }

    /// Saves a record and returns the stored record with server-stamped fields
    /// (`updated_at`, `updated_by`, `schema`).
    pub fn save_record_full(
        &self,
        kind: RecordKind,
        record: Value,
        path: Option<&str>,
        expect: Option<Version>,
        device_id: &str,
    ) -> Result<StoredRecord> {
        let Value::Object(mut obj) = record else {
            return Err(Error::Invalid("record must be a JSON object".into()));
        };
        obj.insert("updated_at".into(), Value::String(now_rfc3339()));
        obj.insert("updated_by".into(), Value::String(device_id.to_string()));
        obj.entry("schema").or_insert(Value::from(1));
        let v = Value::Object(obj.clone());
        let bad = |e: serde_json::Error| Error::Invalid(format!("not a valid {}: {e}", kind.noun()));
        let (id, default_path) = match kind {
            RecordKind::Reagent => {
                let r: Reagent = serde_json::from_value(v).map_err(bad)?;
                let brand = slugify(&r.brand);
                let brand = if brand.is_empty() { "other".to_string() } else { brand };
                let p = format!("reagents/{brand}/{}.json", r.id);
                (r.id, p)
            }
            RecordKind::Companion => {
                let c: Companion = serde_json::from_value(v).map_err(bad)?;
                if let Some(e) = &c.enclosure {
                    if !["open", "enclosed", "heated"].contains(&e.as_str()) {
                        return Err(Error::Invalid(format!("enclosure {e:?} must be open, enclosed or heated")));
                    }
                }
                let mut ids = std::collections::HashSet::new();
                for f in &c.feeds {
                    if f.id.is_empty() || !ids.insert(f.id.as_str()) || f.slots == 0 {
                        return Err(Error::Invalid(format!("feed {:?} needs its own id and at least 1 slot", f.name)));
                    }
                    let heads = c.heads.unwrap_or(1);
                    if f.head.into_iter().chain(f.slot_heads.iter().copied()).any(|h| h == 0 || h > heads) {
                        return Err(Error::Invalid(format!("feed {:?} goes to a nozzle this printer doesn't have", f.name)));
                    }
                    if !f.slot_heads.is_empty() && f.slot_heads.len() != f.slots as usize {
                        return Err(Error::Invalid(format!("feed {:?} needs a nozzle for each of its {} slots", f.name, f.slots)));
                    }
                }
                let p = format!("companions/{}.json", c.id);
                (c.id, p)
            }
            RecordKind::StashFilament => {
                let f: StashFilament = serde_json::from_value(v).map_err(bad)?;
                if f.id != f.reagent_id {
                    return Err(Error::Invalid("stash filament id must equal its reagent_id".into()));
                }
                if let Some(ks) = &f.keep_stocked {
                    ks.check().map_err(Error::Invalid)?;
                }
                for c in &f.colors {
                    if let Some(ks) = &c.keep_stocked {
                        ks.check().map_err(Error::Invalid)?;
                    }
                }
                let p = format!("stash/filaments/{}.json", f.id);
                (f.id, p)
            }
            RecordKind::Spool => {
                let sp: Spool = serde_json::from_value(v).map_err(bad)?;
                sp.check().map_err(|e| Error::Invalid(format!("not a valid spool: {e}")))?;
                let p = format!("stash/spools/{}.json", sp.id);
                (sp.id, p)
            }
            RecordKind::Place => {
                let pl: Place = serde_json::from_value(v).map_err(bad)?;
                if pl.name.trim().is_empty() {
                    return Err(Error::Invalid("a place needs a name".into()));
                }
                if pl.slots == Some(0) {
                    return Err(Error::Invalid("a place needs at least 1 slot (leave it empty for no limit)".into()));
                }
                if let Some(st) = &pl.storage {
                    if !crate::model::STORAGE.contains(&st.as_str()) {
                        return Err(Error::Invalid(format!("storage {st:?} must be one of {:?}", crate::model::STORAGE)));
                    }
                }
                let p = format!("stash/places/{}.json", pl.id);
                (pl.id, p)
            }
            RecordKind::Setting => {
                let id = v.get("id").and_then(Value::as_str).unwrap_or("").to_string();
                if let Some(inv) = v.get("inventory").and_then(Value::as_str) {
                    if !["spools", "colors"].contains(&inv) {
                        return Err(Error::Invalid(format!("inventory {inv:?} must be spools or colors")));
                    }
                }
                let p = format!("settings/{id}.json");
                (id, p)
            }
            RecordKind::Label => {
                let id = v.get("id").and_then(Value::as_str).unwrap_or("").to_string();
                if !crate::model::is_label_code(&id) {
                    return Err(Error::Invalid(format!(
                        "label code {id:?} must be 6 characters from {:?} (lowercase)",
                        crate::model::LABEL_ALPHABET
                    )));
                }
                if let Some(t) = v.get("target") {
                    let kind = t.get("kind").and_then(Value::as_str).unwrap_or("");
                    if !crate::model::LABEL_TARGETS.contains(&kind) || t.get("id").and_then(Value::as_str).unwrap_or("").is_empty() {
                        return Err(Error::Invalid(format!("a label's target needs a kind ({:?}) and an id", crate::model::LABEL_TARGETS)));
                    }
                }
                let p = format!("labels/{id}.json");
                (id, p)
            }
            RecordKind::Preset => {
                let id = v.get("id").and_then(Value::as_str).unwrap_or("").to_string();
                if id.is_empty() || slugify(&id) != id {
                    return Err(Error::Invalid(format!("preset id {id:?} must be lowercase letters, digits and dashes")));
                }
                let kind = v.get("kind").and_then(Value::as_str).unwrap_or("");
                if !["filament", "process", "machine"].contains(&kind) {
                    return Err(Error::Invalid(format!("preset kind {kind:?} must be filament, process or machine")));
                }
                if v.get("name").and_then(Value::as_str).unwrap_or("").trim().is_empty() {
                    return Err(Error::Invalid("a preset needs a name".into()));
                }
                if !v.get("values").map(Value::is_object).unwrap_or(false) {
                    return Err(Error::Invalid("a preset needs its settings (values)".into()));
                }
                let p = format!("presets/{kind}/{id}.json");
                (id, p)
            }
            RecordKind::Pack => {
                let id = v.get("id").and_then(Value::as_str).unwrap_or("").to_string();
                if id.is_empty() || slugify(&id) != id {
                    return Err(Error::Invalid(format!("pack id {id:?} must be lowercase letters, digits and dashes")));
                }
                if v.get("name").and_then(Value::as_str).unwrap_or("").trim().is_empty() {
                    return Err(Error::Invalid("a pack needs a name".into()));
                }
                let items = v.get("items").and_then(Value::as_array).cloned().unwrap_or_default();
                if items.is_empty() {
                    return Err(Error::Invalid("a pack needs what's in it (items)".into()));
                }
                for it in &items {
                    let filament = it.get("reagent_id").and_then(Value::as_str).unwrap_or("");
                    let color = it.get("color").and_then(Value::as_str).unwrap_or("");
                    let count = it.get("count").and_then(Value::as_u64).unwrap_or(0);
                    if filament.is_empty() || color.trim().is_empty() || !(1..=100).contains(&count) {
                        return Err(Error::Invalid("each item in a pack needs a filament, a color and a count (1 to 100)".into()));
                    }
                }
                let p = format!("stash/packs/{id}.json");
                (id, p)
            }
            RecordKind::Attunement => {
                let id = v.get("id").and_then(Value::as_str).unwrap_or("").to_string();
                let companion = v.get("companion").and_then(Value::as_str).unwrap_or("");
                if companion.is_empty() || slugify(companion) != companion {
                    return Err(Error::Invalid("a calibration needs its printer (companion id)".into()));
                }
                if v.get("reagent").and_then(Value::as_str).unwrap_or("").is_empty() {
                    return Err(Error::Invalid("a calibration needs its filament (reagent id)".into()));
                }
                if v.get("nozzle").and_then(Value::as_str).unwrap_or("").trim().is_empty() {
                    return Err(Error::Invalid("a calibration needs its nozzle".into()));
                }
                if !v.get("current").map(Value::is_object).unwrap_or(false) {
                    return Err(Error::Invalid("a calibration needs its values (current)".into()));
                }
                let p = format!("attunements/{companion}/{id}.json");
                (id, p)
            }
            RecordKind::Print => {
                // One print attempt (spec §6f print log): `prints/<yyyy>/<id>.json`.
                let id = v.get("id").and_then(Value::as_str).unwrap_or("").to_string();
                let companion = v.get("companion").and_then(Value::as_str).unwrap_or("");
                if companion.is_empty() || slugify(companion) != companion {
                    return Err(Error::Invalid("a print needs its printer (companion id)".into()));
                }
                let status = v.get("status").and_then(Value::as_str).unwrap_or("");
                if !["completed", "cancelled", "error", "printing", "unknown"].contains(&status) {
                    return Err(Error::Invalid("a print's status is completed, cancelled, error, printing or unknown".into()));
                }
                if let Some(verdict) = v.get("verdict").and_then(Value::as_str) {
                    if !["good", "usable", "failed"].contains(&verdict) {
                        return Err(Error::Invalid("a print's verdict is good, usable or failed".into()));
                    }
                }
                let start = v.get("start").and_then(Value::as_str).unwrap_or("");
                let year = start.get(0..4).filter(|y| y.chars().all(|c| c.is_ascii_digit())).ok_or_else(|| Error::Invalid("a print needs when it started (start, UTC)".into()))?;
                let p = format!("prints/{year}/{id}.json");
                (id, p)
            }
            RecordKind::Artifact => {
                let id = v.get("id").and_then(Value::as_str).unwrap_or("").to_string();
                if v.get("title").and_then(Value::as_str).unwrap_or("").trim().is_empty() {
                    return Err(Error::Invalid("a model needs a name (title)".into()));
                }
                let folder = v.get("folder").and_then(Value::as_str).unwrap_or("");
                if crate::store::check_path(folder).is_err() {
                    return Err(Error::Invalid(format!("a model's folder {folder:?} must be a path inside its model store")));
                }
                if v.get("store").and_then(Value::as_str).unwrap_or("").is_empty() {
                    return Err(Error::Invalid("a model needs its model store (store)".into()));
                }
                let p = format!("artifacts/{id}.json");
                (id, p)
            }
            RecordKind::Watcher => {
                // A Vault watch folder (spec §6f Watchers): `watchers/<id>.json`.
                let id = v.get("id").and_then(Value::as_str).unwrap_or("").to_string();
                if v.get("name").and_then(Value::as_str).unwrap_or("").trim().is_empty() {
                    return Err(Error::Invalid("a watcher needs a name".into()));
                }
                let p = format!("watchers/{id}.json");
                (id, p)
            }
            RecordKind::Notice => {
                // Something that wants your attention (spec §6g Notifications):
                // `notices/<id>.json`. The id is the notice's key, so the same
                // thing seen by two computers makes one notice, not two.
                let id = v.get("id").and_then(Value::as_str).unwrap_or("").to_string();
                let kind = v.get("kind").and_then(Value::as_str).unwrap_or("");
                if !crate::model::NOTICE_KINDS.contains(&kind) {
                    return Err(Error::Invalid(format!("notice kind {kind:?} must be one of {:?}", crate::model::NOTICE_KINDS)));
                }
                if v.get("title").and_then(Value::as_str).unwrap_or("").trim().is_empty() {
                    return Err(Error::Invalid("a notice needs a title".into()));
                }
                if let Some(l) = v.get("level") {
                    if !matches!(l.as_str(), Some("info" | "warning" | "critical")) {
                        return Err(Error::Invalid("a notice's level is info, warning or critical".into()));
                    }
                }
                let p = format!("notices/{id}.json");
                (id, p)
            }
            RecordKind::AlertLog => {
                // Permanent history of a cleared or resolved notice:
                // `alert-log/<yyyy>/<notice id>--<yyyymmddThhmmss>.json`.
                let id = v.get("id").and_then(Value::as_str).unwrap_or("").to_string();
                if !is_valid_alert_log_id(&id) {
                    return Err(Error::Invalid(format!("alert log id {id:?} must be ASCII letters, digits and dashes")));
                }
                if v.get("notice").and_then(Value::as_str).unwrap_or("").trim().is_empty() {
                    return Err(Error::Invalid("an alert log needs its notice id".into()));
                }
                let nkind = v.get("kind").and_then(Value::as_str).unwrap_or("");
                if !crate::model::NOTICE_KINDS.contains(&nkind) {
                    return Err(Error::Invalid(format!("alert log kind {nkind:?} must be one of {:?}", crate::model::NOTICE_KINDS)));
                }
                if v.get("title").and_then(Value::as_str).unwrap_or("").trim().is_empty() {
                    return Err(Error::Invalid("an alert log needs a title".into()));
                }
                if let Some(l) = v.get("level") {
                    if !matches!(l.as_str(), Some("info" | "warning" | "critical")) {
                        return Err(Error::Invalid("an alert log's level is info, warning or critical".into()));
                    }
                }
                let how = v.get("how").and_then(Value::as_str).unwrap_or("");
                if !crate::model::ALERT_LOG_HOWS.contains(&how) {
                    return Err(Error::Invalid(format!("alert log how {how:?} must be one of {:?}", crate::model::ALERT_LOG_HOWS)));
                }
                let at = v.get("at").and_then(Value::as_str).unwrap_or("");
                let year = at
                    .get(0..4)
                    .filter(|y| y.chars().all(|c| c.is_ascii_digit()))
                    .ok_or_else(|| Error::Invalid("an alert log needs when it happened (at, RFC3339)".into()))?;
                let p = format!("alert-log/{year}/{id}.json");
                (id, p)
            }
            RecordKind::Ticket => {
                let id = v.get("id").and_then(Value::as_str).unwrap_or("").to_string();
                if v.get("title").and_then(Value::as_str).unwrap_or("").trim().is_empty() {
                    return Err(Error::Invalid("a ticket needs a title".into()));
                }
                let status = v.get("status").and_then(Value::as_str).unwrap_or("");
                if !crate::model::TICKET_STATUSES.contains(&status) {
                    return Err(Error::Invalid(format!("ticket status {status:?} must be one of {:?}", crate::model::TICKET_STATUSES)));
                }
                let tkind = v.get("kind").and_then(Value::as_str).unwrap_or("");
                if !crate::model::TICKET_KINDS.contains(&tkind) {
                    return Err(Error::Invalid(format!("ticket kind {tkind:?} must be one of {:?}", crate::model::TICKET_KINDS)));
                }
                let has_companion = !v.get("companion").and_then(Value::as_str).unwrap_or("").trim().is_empty();
                let has_place = !v.get("place").and_then(Value::as_str).unwrap_or("").trim().is_empty();
                if !has_companion && !has_place {
                    return Err(Error::Invalid("a ticket needs a printer or a place".into()));
                }
                if let Some(d) = v.get("down") {
                    if !d.is_boolean() {
                        return Err(Error::Invalid("ticket down flag must be true or false".into()));
                    }
                }
                let p = format!("tickets/{id}.json");
                (id, p)
            }
            RecordKind::Maintenance => {
                let id = v.get("id").and_then(Value::as_str).unwrap_or("").to_string();
                if v.get("companion").and_then(Value::as_str).unwrap_or("").trim().is_empty() {
                    return Err(Error::Invalid("a maintenance schedule needs a printer".into()));
                }
                if v.get("task").and_then(Value::as_str).unwrap_or("").trim().is_empty() {
                    return Err(Error::Invalid("a maintenance schedule needs a task".into()));
                }
                let Some(every) = v.get("every").and_then(Value::as_object) else {
                    return Err(Error::Invalid("a maintenance schedule needs an interval (every)".into()));
                };
                let mut count = 0usize;
                for key in ["hours", "days"] {
                    if let Some(val) = every.get(key).filter(|x| !x.is_null()) {
                        let Some(n) = val.as_f64().filter(|n| n.is_finite() && *n > 0.0) else {
                            return Err(Error::Invalid(format!("maintenance interval {key} must be > 0")));
                        };
                        let _ = n;
                        count += 1;
                    }
                }
                if let Some(val) = every.get("prints").filter(|x| !x.is_null()) {
                    let Some(n) = val.as_u64().filter(|&n| n > 0) else {
                        return Err(Error::Invalid("maintenance interval prints must be a positive integer".into()));
                    };
                    let _ = n;
                    count += 1;
                }
                if count == 0 {
                    return Err(Error::Invalid("a maintenance schedule needs at least one interval (hours, days or prints)".into()));
                }
                if let Some(p) = v.get("paused") {
                    if !p.is_boolean() {
                        return Err(Error::Invalid("maintenance paused flag must be true or false".into()));
                    }
                }
                if let Some(src) = v.get("source").filter(|x| !x.is_null()) {
                    let s = src.as_str().unwrap_or("");
                    if !crate::model::MAINTENANCE_SOURCES.contains(&s) {
                        return Err(Error::Invalid(format!("maintenance source {s:?} must be one of {:?}", crate::model::MAINTENANCE_SOURCES)));
                    }
                }
                let p = format!("maintenance/{id}.json");
                (id, p)
            }
            RecordKind::ShoppingItem => {
                let it: ShoppingItem = serde_json::from_value(v).map_err(bad)?;
                if it.name.trim().is_empty() {
                    return Err(Error::Invalid("a shopping item needs a name".into()));
                }
                if !(1..=100).contains(&it.qty) {
                    return Err(Error::Invalid("a shopping item quantity must be between 1 and 100".into()));
                }
                if let Some(price) = it.price {
                    if !price.is_finite() || price < 0.0 {
                        return Err(Error::Invalid("a shopping item price can't be negative".into()));
                    }
                }
                if let Some(ba) = &it.buy_again {
                    if !crate::model::BUY_AGAIN_VALUES.contains(&ba.as_str()) {
                        return Err(Error::Invalid(format!(
                            "buy_again {ba:?} must be one of {:?}",
                            crate::model::BUY_AGAIN_VALUES
                        )));
                    }
                }
                if let Some(url) = &it.store_url {
                    let u = url.trim().to_ascii_lowercase();
                    if !u.is_empty() && !u.starts_with("http://") && !u.starts_with("https://") {
                        return Err(Error::Invalid("store_url must be an http or https link".into()));
                    }
                }
                let p = format!("shopping/{}.json", it.id);
                (it.id, p)
            }
            RecordKind::Note => {
                let id = v.get("id").and_then(Value::as_str).unwrap_or("").to_string();
                if v.get("title").and_then(Value::as_str).unwrap_or("").trim().is_empty() {
                    return Err(Error::Invalid("a note needs a title".into()));
                }
                let nkind = v.get("kind").and_then(Value::as_str).unwrap_or("");
                if !crate::model::NOTE_KINDS.contains(&nkind) {
                    return Err(Error::Invalid(format!(
                        "note kind {nkind:?} must be one of {:?}",
                        crate::model::NOTE_KINDS
                    )));
                }
                let vis = v.get("visibility").and_then(Value::as_str).unwrap_or("");
                if vis != "private" {
                    return Err(Error::Invalid("notes must have visibility \"private\"".into()));
                }
                if let Some(body_val) = v.get("body") {
                    let Some(body) = body_val.as_str() else {
                        return Err(Error::Invalid("note body must be a string".into()));
                    };
                    if body.len() > crate::model::NOTE_MAX_BODY_BYTES {
                        return Err(Error::Invalid(format!(
                            "note body exceeds {} bytes",
                            crate::model::NOTE_MAX_BODY_BYTES
                        )));
                    }
                }
                if let Some(p) = v.get("pinned") {
                    if !p.is_boolean() {
                        return Err(Error::Invalid("note pinned flag must be true or false".into()));
                    }
                }
                if let Some(mentions_val) = v.get("mentions") {
                    let Some(mentions) = mentions_val.as_array() else {
                        return Err(Error::Invalid("note mentions must be an array".into()));
                    };
                    for m in mentions {
                        let mkind = m.get("kind").and_then(Value::as_str).unwrap_or("");
                        let mid = m.get("id").and_then(Value::as_str).unwrap_or("").trim();
                        if !crate::model::NOTE_MENTION_KINDS.contains(&mkind) || mid.is_empty() {
                            return Err(Error::Invalid(format!(
                                "each note mention needs a valid kind ({:?}) and non-empty id",
                                crate::model::NOTE_MENTION_KINDS
                            )));
                        }
                    }
                }
                if let Some(tags_val) = v.get("tags") {
                    let Some(tags) = tags_val.as_array() else {
                        return Err(Error::Invalid("note tags must be an array".into()));
                    };
                    if tags.iter().any(|t| !t.is_string()) {
                        return Err(Error::Invalid("each note tag must be a string".into()));
                    }
                }
                let p = format!("notes/{id}.json");
                (id, p)
            }
            RecordKind::Journal => {
                let id = v.get("id").and_then(Value::as_str).unwrap_or("").to_string();
                let text = v.get("text").and_then(Value::as_str).unwrap_or("").trim().to_string();
                let issue = v.get("issue").and_then(Value::as_str);
                if text.is_empty() && issue.is_none() {
                    return Err(Error::Invalid("a journal entry needs some text or an issue".into()));
                }
                if let Some(i) = issue {
                    if !crate::model::JOURNAL_ISSUES.contains(&i) {
                        return Err(Error::Invalid(format!("issue {i:?} must be one of {:?}", crate::model::JOURNAL_ISSUES)));
                    }
                }
                if let Some(sev) = v.get("severity") {
                    if !matches!(sev.as_u64(), Some(1..=3)) {
                        return Err(Error::Invalid("severity is 1 (minor), 2 or 3 (ruined a print)".into()));
                    }
                }
                let links = v.get("links").and_then(Value::as_object);
                if !links.is_some_and(|l| l.values().any(|x| x.as_str().is_some_and(|s| !s.is_empty()))) {
                    return Err(Error::Invalid("a journal entry needs to be about something (a filament, spool or printer)".into()));
                }
                let p = format!("journal/{id}.json");
                (id, p)
            }
        };
        if kind != RecordKind::AlertLog && (id.is_empty() || slugify(&id) != id) {
            return Err(Error::Invalid(format!("id {id:?} must be a lowercase slug")));
        }
        let (path, expect) = match path {
            Some(p) => (p.to_string(), expect.map(Expect::Version).unwrap_or(Expect::Any)),
            None => (default_path, Expect::Absent),
        };
        if !path.starts_with(kind.dir()) {
            return Err(Error::BadPath(path));
        }
        self.forget(&path);
        let stored_value = Value::Object(obj);
        let bytes = to_pretty(&stored_value)?;
        let version = match self.store.write(&path, &bytes, expect) {
            Ok(v) => v,
            Err(e @ (Error::Changed(_) | Error::Exists(_))) => {
                #[cfg(feature = "index")]
                self.refresh_index_from_store(kind, &path);
                return Err(e);
            }
            Err(e) => return Err(e),
        };
        let stored = StoredRecord { path, version, record: stored_value };
        #[cfg(feature = "index")]
        if let Some(idx) = &self.index {
            let (size, mtime) = match self.store.stat(&stored.path) {
                Ok(Some(e)) if e.size == bytes.len() as u64 => (e.size, e.modified.unwrap_or(0)),
                _ => (bytes.len() as u64, 0),
            };
            let _ = idx.put(kind, &stored, size, mtime);
        }
        Ok(stored)
    }

    /// All of your records of one kind, with sync-conflict copies and broken
    /// files reported separately.
    pub fn list_records(&self, kind: RecordKind) -> Result<(Vec<StoredRecord>, Vec<String>)> {
        #[cfg(feature = "index")]
        if let Some(idx) = &self.index {
            return idx.list(kind);
        }
        let mut out = Vec::new();
        let mut problems = Vec::new();
        for e in self.store.list(kind.dir().trim_end_matches('/'))? {
            if !e.path.ends_with(".json") {
                continue;
            }
            let name = e.path.rsplit('/').next().unwrap_or("");
            if is_sync_conflict_name(name) {
                problems.push(format!("{}: looks like a sync conflict copy made by your cloud drive", e.path));
                continue;
            }
            if let Some(m) = e.modified {
                if let Some(c) = self.cache.lock().unwrap().get(&e.path) {
                    if c.size == e.size && c.modified == m {
                        out.push(c.record.clone());
                        continue;
                    }
                }
            }
            let Some(bytes) = self.store.read(&e.path)? else { continue };
            match serde_json::from_slice::<Value>(&bytes) {
                Ok(record @ Value::Object(_)) => {
                    let rec = StoredRecord { path: e.path, version: version_of(&bytes), record };
                    if let Some(m) = e.modified {
                        // Only cache what we read whole: a file caught mid-write by
                        // another computer would have another size next time.
                        if bytes.len() as u64 == e.size {
                            self.cache.lock().unwrap().insert(rec.path.clone(), Cached { size: e.size, modified: m, record: rec.clone() });
                        }
                    }
                    out.push(rec)
                }
                _ => problems.push(format!("{}: not valid JSON", e.path)),
            }
        }
        Ok((out, problems))
    }

    pub fn delete_record(&self, path: &str, expect: Version) -> Result<()> {
        #[cfg_attr(not(feature = "index"), allow(unused_variables))]
        let Some(kind) = RecordKind::from_path(path) else {
            return Err(Error::BadPath(path.to_string()));
        };
        self.forget(path);
        match self.store.remove(path, Expect::Version(expect)) {
            Ok(()) => {
                #[cfg(feature = "index")]
                if let Some(idx) = &self.index {
                    let _ = idx.remove(path);
                }
                Ok(())
            }
            Err(e @ Error::Changed(_)) => {
                #[cfg(feature = "index")]
                self.refresh_index_from_store(kind, path);
                Err(e)
            }
            Err(e) => Err(e),
        }
    }

    /// One record by its id, without reading all the others of its kind.
    pub fn find_record(&self, kind: RecordKind, id: &str) -> Result<Option<StoredRecord>> {
        #[cfg(feature = "index")]
        if let Some(idx) = &self.index {
            return idx.find(kind, id);
        }
        Ok(self.list_records(kind)?.0.into_iter().find(|r| r.record.get("id").and_then(Value::as_str) == Some(id)))
    }

    /// A small file the store just listed (a picture's notes, say), read again
    /// only when its size or date changed since the last time.
    pub fn read_listed(&self, e: &crate::store::Entry) -> Result<Option<std::sync::Arc<[u8]>>> {
        if let Some(m) = e.modified {
            if let Some(c) = self.files.lock().unwrap().get(&e.path) {
                if c.size == e.size && c.modified == m {
                    return Ok(Some(c.bytes.clone()));
                }
            }
        }
        let Some(bytes) = self.store.read(&e.path)? else {
            self.files.lock().unwrap().remove(&e.path);
            return Ok(None);
        };
        let bytes: std::sync::Arc<[u8]> = bytes.into();
        // Only what was read whole, as with records.
        if let Some(modified) = e.modified.filter(|_| bytes.len() as u64 == e.size) {
            self.files.lock().unwrap().insert(e.path.clone(), CachedFile { size: e.size, modified, bytes: bytes.clone() });
        }
        Ok(Some(bytes))
    }

    /// Drops a record from the read cache, so the next list reads the file.
    fn forget(&self, path: &str) {
        self.cache.lock().unwrap().remove(path);
    }
}

/// The kinds of records you keep in your library folder.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RecordKind {
    Reagent,
    Companion,
    StashFilament,
    Spool,
    Place,
    /// Library-wide preferences that should follow you to every computer,
    /// e.g. `settings/stash.json` with `"inventory": "colors"`.
    Setting,
    /// A printed label's short code and the thing it's stuck on (spec §6e).
    Label,
    /// A note or issue about filaments, spools and printers (spec §4.2e).
    Journal,
    /// A slicer preset kept as a neutral spec: pulled from a slicer or made
    /// here, and cast into any Orca-family slicer (spec §6).
    Preset,
    /// Calibration for one printer + filament + nozzle, with history
    /// (Attunement, spec §4.4): `attunements/<printer>/<id>.json`.
    Attunement,
    /// A box of several spools sold under one code (spec §6e): scanning it
    /// adds one spool per roll inside. `stash/packs/<id>.json`.
    Pack,
    /// One print attempt from a printer's history (spec §6f): `prints/<yyyy>/<id>.json`.
    Print,
    /// A model in the Vault (spec §4.8, §6f): the index of its folder in the
    /// model store. `artifacts/<id>.json`.
    Artifact,
    /// A folder that feeds the Vault (spec §6f Watchers): `watchers/<id>.json`.
    Watcher,
    /// Something that wants your attention, shown on the Notifications page
    /// (spec §6g): `notices/<id>.json`.
    Notice,
    /// Permanent history of a cleared or resolved notice (B13 L3):
    /// `alert-log/<yyyy>/<log id>.json`.
    AlertLog,
    /// A break/fix or maintenance ticket (spec §5): `tickets/<id>.json`.
    Ticket,
    /// A recommended or custom maintenance schedule (B13 L4): `maintenance/<id>.json`.
    Maintenance,
    /// A private note or article with `@`-mentions (B13 L5): `notes/<id>.json`.
    Note,
    /// An item on the shared shopping list: `shopping/<id>.json`.
    ShoppingItem,
}

/// AlertLog ids take `<notice id>--<yyyymmddThhmmss>`: file-safe ASCII letters,
/// digits and dashes, with no leading/trailing dash.
fn is_valid_alert_log_id(id: &str) -> bool {
    !id.is_empty()
        && !id.starts_with('-')
        && !id.ends_with('-')
        && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

impl RecordKind {
    pub const ALL: &'static [RecordKind] = &[
        RecordKind::Reagent,
        RecordKind::Companion,
        RecordKind::StashFilament,
        RecordKind::Spool,
        RecordKind::Place,
        RecordKind::Setting,
        RecordKind::Label,
        RecordKind::Journal,
        RecordKind::Preset,
        RecordKind::Attunement,
        RecordKind::Pack,
        RecordKind::Print,
        RecordKind::Artifact,
        RecordKind::Watcher,
        RecordKind::Notice,
        RecordKind::AlertLog,
        RecordKind::Ticket,
        RecordKind::Maintenance,
        RecordKind::Note,
        RecordKind::ShoppingItem,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            RecordKind::Reagent => "reagent",
            RecordKind::Companion => "companion",
            RecordKind::StashFilament => "stash_filament",
            RecordKind::Spool => "spool",
            RecordKind::Place => "place",
            RecordKind::Setting => "setting",
            RecordKind::Label => "label",
            RecordKind::Journal => "journal",
            RecordKind::Preset => "preset",
            RecordKind::Attunement => "attunement",
            RecordKind::Pack => "pack",
            RecordKind::Print => "print",
            RecordKind::Artifact => "artifact",
            RecordKind::Watcher => "watcher",
            RecordKind::Notice => "notice",
            RecordKind::AlertLog => "alert_log",
            RecordKind::Ticket => "ticket",
            RecordKind::Maintenance => "maintenance",
            RecordKind::Note => "note",
            RecordKind::ShoppingItem => "shopping_item",
        }
    }

    pub fn from_path(path: &str) -> Option<RecordKind> {
        Self::ALL.iter().copied().find(|k| path.starts_with(k.dir()))
    }

    pub fn dir(self) -> &'static str {
        match self {
            RecordKind::Reagent => "reagents/",
            RecordKind::Companion => "companions/",
            RecordKind::StashFilament => "stash/filaments/",
            RecordKind::Spool => "stash/spools/",
            RecordKind::Place => "stash/places/",
            RecordKind::Setting => "settings/",
            RecordKind::Label => "labels/",
            RecordKind::Journal => "journal/",
            RecordKind::Preset => "presets/",
            RecordKind::Attunement => "attunements/",
            RecordKind::Pack => "stash/packs/",
            RecordKind::Print => "prints/",
            RecordKind::Artifact => "artifacts/",
            RecordKind::Watcher => "watchers/",
            RecordKind::Notice => "notices/",
            RecordKind::AlertLog => "alert-log/",
            RecordKind::Ticket => "tickets/",
            RecordKind::Maintenance => "maintenance/",
            RecordKind::Note => "notes/",
            RecordKind::ShoppingItem => "shopping/",
        }
    }
    fn noun(self) -> &'static str {
        match self {
            RecordKind::Reagent => "reagent",
            RecordKind::Companion => "printer",
            RecordKind::StashFilament => "stash entry",
            RecordKind::Spool => "spool",
            RecordKind::Place => "storage place",
            RecordKind::Setting => "setting",
            RecordKind::Label => "label",
            RecordKind::Journal => "journal entry",
            RecordKind::Preset => "preset",
            RecordKind::Attunement => "calibration",
            RecordKind::Pack => "pack",
            RecordKind::Print => "print",
            RecordKind::Artifact => "model",
            RecordKind::Watcher => "watcher",
            RecordKind::Notice => "notice",
            RecordKind::AlertLog => "alert log",
            RecordKind::Ticket => "ticket",
            RecordKind::Maintenance => "maintenance schedule",
            RecordKind::Note => "note",
            RecordKind::ShoppingItem => "shopping item",
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct StoredRecord {
    pub path: String,
    pub version: Version,
    pub record: Value,
}

/// Pretty JSON with a trailing newline: friendly to diffs and cloud drives.
/// Whole numbers are written without a trailing ".0" (245, not 245.0).
pub fn to_pretty<T: Serialize>(v: &T) -> Result<Vec<u8>> {
    let mut value = serde_json::to_value(v).map_err(|source| Error::Json { path: String::new(), source })?;
    tidy_numbers(&mut value);
    let mut b = serde_json::to_vec_pretty(&value).map_err(|source| Error::Json { path: String::new(), source })?;
    b.push(b'\n');
    Ok(b)
}

fn tidy_numbers(v: &mut Value) {
    match v {
        Value::Number(n) => {
            if let Some(f) = n.as_f64().filter(|_| n.is_f64()) {
                if f.fract() == 0.0 && f.abs() < 1e15 {
                    *v = Value::from(f as i64);
                }
            }
        }
        Value::Array(a) => a.iter_mut().for_each(tidy_numbers),
        Value::Object(o) => o.values_mut().for_each(tidy_numbers),
        _ => {}
    }
}

/// Current UTC time as `YYYY-MM-DDTHH:MM:SSZ`.
pub fn now_rfc3339() -> String {
    let secs = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    rfc3339(secs as i64)
}

pub fn rfc3339(secs: i64) -> String {
    let days = secs.div_euclid(86_400);
    let rem = secs.rem_euclid(86_400);
    // Civil-from-days (Howard Hinnant's algorithm).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!("{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}Z", rem / 3600, rem % 3600 / 60, rem % 60)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::FolderStore;
    use serde_json::json;

    #[test]
    fn time_format() {
        assert_eq!(rfc3339(0), "1970-01-01T00:00:00Z");
        assert_eq!(rfc3339(1_796_096_000), "2026-12-01T03:33:20Z");
    }

    #[test]
    fn create_save_and_refuse_stale_writes() {
        let dir = tempfile::tempdir().unwrap();
        let lib = Library::open_or_create(Box::new(FolderStore::new(dir.path())), "Test").unwrap();
        let again = Library::open_or_create(Box::new(FolderStore::new(dir.path())), "ignored").unwrap();
        assert_eq!(lib.info.id, again.info.id);

        let r = json!({"id": "jayo-petg", "brand": "JAYO", "name": "PETG", "family": "PETG"});
        let k = RecordKind::Reagent;
        let (path, v1) = lib.save_record(k, r.clone(), None, None, "dev1").unwrap();
        assert_eq!(path, "reagents/jayo/jayo-petg.json");
        assert!(lib.save_record(k, r.clone(), None, None, "dev1").is_err(), "new record must not overwrite");
        let mut edited = r.clone();
        edited["notes"] = json!("dry first");
        let (_, _v2) = lib.save_record(k, edited, Some(&path), Some(v1.clone()), "dev1").unwrap();
        assert!(matches!(lib.save_record(k, r, Some(&path), Some(v1), "dev2"), Err(Error::Changed(_))));
    }

    #[test]
    fn rename_keeps_id() {
        let dir = tempfile::tempdir().unwrap();
        let mut lib = Library::open_or_create(Box::new(FolderStore::new(dir.path())), "SpoolBook-NAS").unwrap();
        lib.rename("  Lundo's Workshop ").unwrap();
        assert!(lib.rename(" ").is_err());
        let again = Library::open_or_create(Box::new(FolderStore::new(dir.path())), "ignored").unwrap();
        assert_eq!(again.info.name, "Lundo's Workshop");
        assert_eq!(again.info.id, lib.info.id);
    }

    #[test]
    fn journal_and_weighings() {
        let dir = tempfile::tempdir().unwrap();
        let lib = Library::open_or_create(Box::new(FolderStore::new(dir.path())), "Test").unwrap();
        let ok = json!({"id": "2026-12-01-ab12", "at": "2026-12-01", "text": "Tangled", "issue": "tangle", "severity": 2,
                        "links": {"reagent": "sunlu-petg", "companion": "a1-combo", "feed": "main"}});
        assert_eq!(lib.save_record(RecordKind::Journal, ok, None, None, "d").unwrap().0, "journal/2026-12-01-ab12.json");
        assert!(lib.save_record(RecordKind::Journal, json!({"id": "x1", "text": "hi", "links": {}}), None, None, "d").is_err());
        assert!(lib.save_record(RecordKind::Journal, json!({"id": "x2", "issue": "gremlins", "links": {"reagent": "a"}}), None, None, "d").is_err());
        assert!(lib.save_record(RecordKind::Journal, json!({"id": "x3", "text": "a", "severity": 5, "links": {"reagent": "a"}}), None, None, "d").is_err());
        let sp = |w: serde_json::Value| json!({"id": "s-1", "reagent_id": "r", "color": "Black", "price": 19.99, "weighings": [w]});
        assert!(lib.save_record(RecordKind::Spool, sp(json!({"at": "2026-12-01", "step": "opened", "gross_g": 1180, "tare_g": 180, "net_g": 1000})), None, None, "d").is_ok());
        assert!(lib.save_record(RecordKind::Spool, sp(json!({"at": "2026-12-01", "step": "dunked", "gross_g": 1})), Some("stash/spools/s-1.json"), None, "d").is_err());
    }

    #[test]
    fn corrects_a_loaded_spools_weighing() {
        // A spool loaded in a printer whose reading was typed in kilograms (1.13 for 1130 g).
        let dir = tempfile::tempdir().unwrap();
        let lib = Library::open_or_create(Box::new(FolderStore::new(dir.path())), "Test").unwrap();
        let mut sp = json!({"id": "inland-pla-basic-black-1", "reagent_id": "inland-pla-basic", "color": "Black", "weight_g": 1000, "spool_weight_g": 144,
            "location": {"companion": "bambu-lab-a1", "feed": "main", "slot": 1}, "opened": "2026-12-08",
            "weighings": [{"at": "2026-12-08T20:53:10.012Z", "step": "opened", "gross_g": 1.13, "tare_g": 144, "net_g": 0, "source": "manual"}], "remaining_g": 0, "schema": 1});
        let (path, _) = lib.save_record(RecordKind::Spool, sp.clone(), None, None, "d").unwrap();
        let (all, _) = lib.list_records(RecordKind::Spool).unwrap();
        let mut rec = all[0].record.clone();
        rec["weighings"][0]["gross_g"] = json!(1130);
        rec["weighings"][0]["net_g"] = json!(986);
        rec["weighings"][0]["was_gross_g"] = json!(1.13);
        rec["remaining_g"] = json!(986);
        lib.save_record(RecordKind::Spool, rec, Some(&path), Some(all[0].version.clone()), "d").unwrap();
        let (all, _) = lib.list_records(RecordKind::Spool).unwrap();
        assert_eq!(all[0].record["remaining_g"], json!(986));
        sp["remaining_g"] = json!(5);
        assert!(lib.save_record(RecordKind::Spool, sp, Some(&path), Some(all[0].version.clone()), "d").is_ok());
    }

    #[test]
    fn notices() {
        let dir = tempfile::tempdir().unwrap();
        let lib = Library::open_or_create(Box::new(FolderStore::new(dir.path())), "Test").unwrap();
        let n = json!({"id": "print-end-kobra-benchy", "kind": "print_done", "title": "Kobra finished benchy", "at": "2026-12-16T17:00:00Z", "link": {"page": "prints", "focus": "kobra"}});
        assert_eq!(lib.save_record(RecordKind::Notice, n.clone(), None, None, "d").unwrap().0, "notices/print-end-kobra-benchy.json");
        // The same thing seen again (another computer): refused, still one notice.
        assert!(lib.save_record(RecordKind::Notice, n.clone(), None, None, "d2").is_err());
        let (all, _) = lib.list_records(RecordKind::Notice).unwrap();
        assert_eq!(all.len(), 1);
        let mut bad = n.clone();
        bad["kind"] = json!("gossip");
        bad["id"] = json!("x");
        assert!(lib.save_record(RecordKind::Notice, bad, None, None, "d").is_err());
        let mut bad = n;
        bad["id"] = json!("y");
        bad["level"] = json!("loud");
        assert!(lib.save_record(RecordKind::Notice, bad, None, None, "d").is_err());
        lib.delete_record(&all[0].path, all[0].version.clone()).unwrap();
        assert!(lib.list_records(RecordKind::Notice).unwrap().0.is_empty());
    }

    #[test]
    fn prints() {
        let dir = tempfile::tempdir().unwrap();
        let lib = Library::open_or_create(Box::new(FolderStore::new(dir.path())), "Test").unwrap();
        let p = json!({"id": "kobra-000003", "companion": "kobra", "status": "completed", "start": "2026-12-07T15:04:00Z", "file": "benchy.gcode", "used_g": 12.6});
        assert_eq!(lib.save_record(RecordKind::Print, p.clone(), None, None, "d").unwrap().0, "prints/2026/kobra-000003.json");
        let (all, _) = lib.list_records(RecordKind::Print).unwrap();
        assert_eq!(all.len(), 1);
        let mut v = p.clone();
        v["verdict"] = json!("good");
        assert!(lib.save_record(RecordKind::Print, v, Some("prints/2026/kobra-000003.json"), Some(all[0].version.clone()), "d").is_ok());
        let mut bad = p.clone();
        bad["verdict"] = json!("meh");
        assert!(lib.save_record(RecordKind::Print, bad, None, None, "d").is_err());
        let mut bad = p.clone();
        bad["status"] = json!("exploded");
        assert!(lib.save_record(RecordKind::Print, bad, None, None, "d").is_err());
        let mut bad = p;
        bad.as_object_mut().unwrap().remove("start");
        assert!(lib.save_record(RecordKind::Print, bad, None, None, "d").is_err());
    }

    #[test]
    fn companions_and_stash() {
        let dir = tempfile::tempdir().unwrap();
        let lib = Library::open_or_create(Box::new(FolderStore::new(dir.path())), "Test").unwrap();
        let c = json!({"id": "sparky", "nickname": "Sparky", "brand": "Creality", "model": "Creality SPARKX i8", "catalog_id": "creality-sparkx-i7"});
        let (p, _) = lib.save_record(RecordKind::Companion, c, None, None, "d").unwrap();
        assert_eq!(p, "companions/sparky.json");
        let two = json!({"id": "a1", "nickname": "A1", "brand": "Bambu", "model": "A1",
            "feeds": [{"id": "main", "name": "AMS Lite", "kind": "unit", "slots": 4}, {"id": "main", "name": "Side port", "slots": 1}]});
        assert!(lib.save_record(RecordKind::Companion, two, None, None, "d").is_err());
        let h2d = json!({"id": "h2d", "nickname": "H2D", "brand": "Bambu", "model": "H2D", "heads": 2,
            "feeds": [{"id": "main", "name": "AMS 2 Pro", "kind": "unit", "slots": 4, "head": 1},
                      {"id": "ht", "name": "AMS HT", "kind": "unit", "slots": 1, "head": 2},
                      {"id": "holder", "name": "Spool holder", "kind": "holder", "slots": 1, "head": 2, "manual": true}],
            "manual_in_use": ["holder"], "enclosure": "heated"});
        lib.save_record(RecordKind::Companion, h2d.clone(), None, None, "d").unwrap();
        let mut bad_head = h2d;
        bad_head["id"] = json!("h2d-b");
        bad_head["feeds"][1]["head"] = json!(3);
        assert!(lib.save_record(RecordKind::Companion, bad_head, None, None, "d").is_err());
        // Labels: a short code, optionally pointing at something; codes can't be taken twice.
        let blank = json!({"id": "k7q2mx"});
        assert!(lib.save_record(RecordKind::Label, blank.clone(), None, None, "d").is_ok());
        assert!(lib.save_record(RecordKind::Label, blank, None, None, "e").is_err());
        assert!(lib.save_record(RecordKind::Label, json!({"id": "k0q2mx"}), None, None, "d").is_err());
        assert!(lib.save_record(RecordKind::Label, json!({"id": "abcdef", "target": {"kind": "spool", "id": "x-1"}}), None, None, "d").is_ok());
        assert!(lib.save_record(RecordKind::Label, json!({"id": "abcdeg", "target": {"kind": "toaster", "id": "x"}}), None, None, "d").is_err());
        // A dry box feeding both nozzles, one spool each.
        let shared = json!({"id": "h2d-s", "nickname": "H2D", "brand": "Bambu", "model": "H2D", "heads": 2,
            "feeds": [{"id": "box", "name": "Dry box", "kind": "unit", "slots": 2, "slot_heads": [1, 2]}]});
        assert!(lib.save_record(RecordKind::Companion, shared.clone(), None, None, "d").is_ok());
        let mut short = shared.clone();
        short["id"] = json!("h2d-t");
        short["feeds"][0]["slot_heads"] = json!([1]);
        assert!(lib.save_record(RecordKind::Companion, short, None, None, "d").is_err());
        let mut far = shared;
        far["id"] = json!("h2d-u");
        far["feeds"][0]["slot_heads"] = json!([1, 3]);
        assert!(lib.save_record(RecordKind::Companion, far, None, None, "d").is_err());
        let s = json!({"id": "sunlu-petg", "reagent_id": "sunlu-petg", "colors": [{"name": "Black", "hex": "#111111", "spools": 2}, {"name": "Light Green"}]});
        let (p, _) = lib.save_record(RecordKind::StashFilament, s, None, None, "d").unwrap();
        assert_eq!(p, "stash/filaments/sunlu-petg.json");
        let bad = json!({"id": "x", "reagent_id": "y"});
        assert!(lib.save_record(RecordKind::StashFilament, bad, None, None, "d").is_err());
        let (recs, problems) = lib.list_records(RecordKind::StashFilament).unwrap();
        assert_eq!(recs.len(), 1);
        assert_eq!(recs[0].record["colors"][1]["name"], "Light Green");
        assert!(problems.is_empty());
        assert!(lib.delete_record("library.json", recs[0].version.clone()).is_err());
    }

    #[test]
    fn spools_are_records() {
        let dir = tempfile::tempdir().unwrap();
        let lib = Library::open_or_create(Box::new(FolderStore::new(dir.path())), "Test").unwrap();
        let s = json!({"id": "sunlu-petg-black-1", "reagent_id": "sunlu-petg", "color": "Black", "weight_g": 1000,
                       "spool_weight_g": 160, "remaining_g": 640, "added": "2026-12-01",
                       "location": {"companion": "sparky", "slot": 2}});
        let (p, v) = lib.save_record(RecordKind::Spool, s.clone(), None, None, "d").unwrap();
        assert_eq!(p, "stash/spools/sunlu-petg-black-1.json");
        // Two computers adding the same spool id: the second is refused, not overwritten.
        assert!(lib.save_record(RecordKind::Spool, s.clone(), None, None, "e").is_err());
        let mut bad = s.clone();
        bad["remaining_g"] = json!(-5);
        assert!(lib.save_record(RecordKind::Spool, bad, Some(&p), Some(v.clone()), "d").is_err());
        let mut empty_loaded = s.clone();
        empty_loaded["emptied"] = json!("2026-12-02");
        assert!(lib.save_record(RecordKind::Spool, empty_loaded, Some(&p), Some(v.clone()), "d").is_err());
        let mut both = s.clone();
        both["location"]["place"] = json!("dry-box");
        assert!(lib.save_record(RecordKind::Spool, both, Some(&p), Some(v.clone()), "d").is_err());
        let (recs, _) = lib.list_records(RecordKind::Spool).unwrap();
        assert_eq!(recs[0].record["location"]["slot"], 2);
        let mut stored = s.clone();
        stored["location"] = json!({"place": "dry-box"});
        stored["dried"] = json!("2026-12-01");
        let (_, v) = lib.save_record(RecordKind::Spool, stored, Some(&p), Some(v), "d").unwrap();
        lib.delete_record(&p, v).unwrap();
        let place = json!({"id": "dry-box", "name": "Dry box", "kind": "dry_box", "humidity_pct": 15});
        let (pp, _) = lib.save_record(RecordKind::Place, place, None, None, "d").unwrap();
        assert_eq!(pp, "stash/places/dry-box.json");
        assert!(lib.save_record(RecordKind::Place, json!({"id": "x", "name": " "}), None, None, "d").is_err());
        assert!(lib.save_record(RecordKind::Place, json!({"id": "x", "name": "X", "slots": 0}), None, None, "d").is_err());
        assert!(lib.save_record(RecordKind::Place, json!({"id": "x", "name": "X", "storage": "damp"}), None, None, "d").is_err());
        let dryer = json!({"id": "dryer", "name": "Dryer", "kind": "dryer", "slots": 2, "storage": "drying"});
        lib.save_record(RecordKind::Place, dryer, None, None, "d").unwrap();
    }

    #[test]
    fn keeps_calibrations_per_printer() {
        let dir = tempfile::tempdir().unwrap();
        let lib = Library::open_or_create(Box::new(FolderStore::new(dir.path())), "Workshop").unwrap();
        let a = json!({ "id": "a1-jayo-petg-0-4-brass", "companion": "a1", "reagent": "jayo/petg", "nozzle": "0.4 brass", "current": { "flow_ratio": 0.97 }, "history": [] });
        let (path, _) = lib.save_record(RecordKind::Attunement, a, None, None, "d").unwrap();
        assert_eq!(path, "attunements/a1/a1-jayo-petg-0-4-brass.json");
        assert_eq!(lib.list_records(RecordKind::Attunement).unwrap().0.len(), 1);
        let pack = json!({"id": "inland-cmyk-4pk", "name": "Inland PLA CMYK 4-pack", "codes": ["123456789012"], "items": [{"reagent_id": "inland-pla-basic", "color": "Cyan", "count": 1}]});
        let (pp, _) = lib.save_record(RecordKind::Pack, pack, None, None, "d").unwrap();
        assert_eq!(pp, "stash/packs/inland-cmyk-4pk.json");
        assert!(lib.save_record(RecordKind::Pack, json!({"id": "x", "name": "x", "items": [{"reagent_id": "a", "color": "b", "count": 0}]}), None, None, "d").is_err());
        let bad = json!({ "id": "x", "companion": "a1", "reagent": "r", "nozzle": "0.4" });
        assert!(lib.save_record(RecordKind::Attunement, bad, None, None, "d").is_err());
    }

    #[test]
    fn refuses_non_empty_folder() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("taxes.pdf"), b"x").unwrap();
        assert!(Library::open_or_create(Box::new(FolderStore::new(dir.path())), "x").is_err());
    }

    #[test]
    fn list_rereads_only_changed_files() {
        let dir = tempfile::tempdir().unwrap();
        let lib = Library::open_or_create(Box::new(FolderStore::new(dir.path())), "Test").unwrap();
        lib.save_record(RecordKind::Place, json!({"id": "shelf", "name": "Shelf"}), None, None, "d").unwrap();
        let (a, _) = lib.list_records(RecordKind::Place).unwrap();
        assert_eq!(a.len(), 1);
        // Another computer edits the file: the next list sees it.
        let file = dir.path().join(&a[0].path);
        std::thread::sleep(std::time::Duration::from_millis(20));
        std::fs::write(&file, br#"{"id": "shelf", "name": "Top shelf, left"}"#).unwrap();
        let (b, _) = lib.list_records(RecordKind::Place).unwrap();
        assert_eq!(b[0].record["name"], "Top shelf, left");
        assert_ne!(a[0].version, b[0].version);
        // A save here is seen at once, and the old version is refused.
        lib.save_record(RecordKind::Place, json!({"id": "shelf", "name": "Rack"}), Some(&b[0].path), Some(b[0].version.clone()), "d").unwrap();
        let (c, _) = lib.list_records(RecordKind::Place).unwrap();
        assert_eq!(c[0].record["name"], "Rack");
        assert!(lib.save_record(RecordKind::Place, json!({"id": "shelf", "name": "x"}), Some(&b[0].path), Some(b[0].version.clone()), "d").is_err());
        // A deleted file is gone from the list.
        lib.delete_record(&c[0].path, c[0].version.clone()).unwrap();
        assert!(lib.list_records(RecordKind::Place).unwrap().0.is_empty());
    }

    #[test]
    fn tickets_save_list_validate_and_delete() {
        let dir = tempfile::tempdir().unwrap();
        let lib = Library::open_or_create(Box::new(FolderStore::new(dir.path())), "Test").unwrap();
        assert_eq!(RecordKind::Ticket.as_str(), "ticket");
        assert_eq!(RecordKind::Ticket.dir(), "tickets/");
        assert_eq!(RecordKind::from_path("tickets/hotend-clog.json"), Some(RecordKind::Ticket));

        let ticket = json!({
            "id": "hotend-clog",
            "schema": 1,
            "title": "Hotend clog",
            "status": "open",
            "kind": "break_fix",
            "companion": "bambu-a1",
            "down": true,
            "opened_at": "2026-12-20T20:00:00Z",
            "down_from": "2026-12-20T20:00:00Z",
            "activity": [
                { "at": "2026-12-20T20:00:00Z", "by": "desk-mac", "text": "Nozzle jammed mid-print." }
            ],
            "tags": ["hotend"]
        });
        let (path, v1) = lib.save_record(RecordKind::Ticket, ticket.clone(), None, None, "desk-mac").unwrap();
        assert_eq!(path, "tickets/hotend-clog.json");

        let (list, problems) = lib.list_records(RecordKind::Ticket).unwrap();
        assert!(problems.is_empty());
        assert_eq!(list.len(), 1);
        let parsed: crate::model::Ticket = serde_json::from_value(list[0].record.clone()).unwrap();
        assert_eq!(parsed.title, "Hotend clog");
        assert_eq!(parsed.companion, "bambu-a1");
        assert!(parsed.down);
        assert_eq!(parsed.activity.len(), 1);

        // Validation rejects missing title, bad status, bad kind, missing companion.
        for bad in [
            json!({"id": "t1", "title": "   ", "status": "open", "kind": "break_fix", "companion": "a1"}),
            json!({"id": "t2", "title": "Ok", "status": "closed", "kind": "break_fix", "companion": "a1"}),
            json!({"id": "t3", "title": "Ok", "status": "open", "kind": "bogus", "companion": "a1"}),
            json!({"id": "t4", "title": "Ok", "status": "open", "kind": "break_fix", "companion": ""}),
        ] {
            assert!(lib.save_record(RecordKind::Ticket, bad, None, None, "d").is_err());
        }

        // Delete works via RecordKind::from_path allow-list.
        lib.delete_record(&path, v1).unwrap();
        assert!(lib.list_records(RecordKind::Ticket).unwrap().0.is_empty());
    }

    #[test]
    fn alert_logs_save_list_validate_and_idempotent() {
        let dir = tempfile::tempdir().unwrap();
        let lib = Library::open_or_create(Box::new(FolderStore::new(dir.path())), "Test").unwrap();
        assert_eq!(RecordKind::AlertLog.as_str(), "alert_log");
        assert_eq!(RecordKind::AlertLog.dir(), "alert-log/");
        assert_eq!(
            RecordKind::from_path("alert-log/2026/print-done-kobra--20261221T101500.json"),
            Some(RecordKind::AlertLog)
        );

        let entry = json!({
            "id": "print-done-kobra--20261221T101500",
            "schema": 1,
            "notice": "print-done-kobra",
            "kind": "print_done",
            "level": "info",
            "title": "Kobra finished benchy.gcode",
            "text": "Take it off the plate.",
            "at": "2026-12-21T10:15:00Z",
            "cleared_at": "2026-12-21T10:30:00Z",
            "cleared_by": "desk-mac",
            "how": "cleared",
            "about": { "printer": "kobra-s1", "file": "benchy.gcode" }
        });
        let (path, v1) = lib.save_record(RecordKind::AlertLog, entry.clone(), None, None, "desk-mac").unwrap();
        assert_eq!(path, "alert-log/2026/print-done-kobra--20261221T101500.json");

        // Second save of the same log id is refused with Error::Exists (no duplicate, no overwrite).
        let second = lib.save_record(RecordKind::AlertLog, entry.clone(), None, None, "other-mac");
        assert!(matches!(second, Err(Error::Exists(_))), "expected Exists, got {second:?}");

        let (list, problems) = lib.list_records(RecordKind::AlertLog).unwrap();
        assert!(problems.is_empty());
        assert_eq!(list.len(), 1);
        let parsed: crate::model::AlertLog = serde_json::from_value(list[0].record.clone()).unwrap();
        assert_eq!(parsed.notice, "print-done-kobra");
        assert_eq!(parsed.how, "cleared");
        assert_eq!(parsed.about.as_ref().and_then(|a| a.printer.as_deref()), Some("kobra-s1"));

        // Validation rejects bad kind, bad how, bad level, missing year in at, missing notice/title, bad id.
        for bad in [
            json!({"id": "a--20261221T100000", "notice": "", "kind": "print_done", "title": "Hi", "at": "2026-12-21T10:00:00Z", "how": "cleared"}),
            json!({"id": "a--20261221T100000", "notice": "a", "kind": "bogus", "title": "Hi", "at": "2026-12-21T10:00:00Z", "how": "cleared"}),
            json!({"id": "a--20261221T100000", "notice": "a", "kind": "print_done", "title": " ", "at": "2026-12-21T10:00:00Z", "how": "cleared"}),
            json!({"id": "a--20261221T100000", "notice": "a", "kind": "print_done", "level": "loud", "title": "Hi", "at": "2026-12-21T10:00:00Z", "how": "cleared"}),
            json!({"id": "a--20261221T100000", "notice": "a", "kind": "print_done", "title": "Hi", "at": "2026-12-21T10:00:00Z", "how": "vanished"}),
            json!({"id": "a--20261221T100000", "notice": "a", "kind": "print_done", "title": "Hi", "at": "soon", "how": "cleared"}),
            json!({"id": "../evil", "notice": "a", "kind": "print_done", "title": "Hi", "at": "2026-12-21T10:00:00Z", "how": "cleared"}),
        ] {
            assert!(lib.save_record(RecordKind::AlertLog, bad, None, None, "d").is_err());
        }

        // Delete works via RecordKind::from_path allow-list (with year folder).
        lib.delete_record(&path, v1).unwrap();
        assert!(lib.list_records(RecordKind::AlertLog).unwrap().0.is_empty());
    }

    #[test]
    fn maintenance_save_list_validate_delete_and_notice_kind() {
        let dir = tempfile::tempdir().unwrap();
        let lib = Library::open_or_create(Box::new(FolderStore::new(dir.path())), "Test").unwrap();
        assert_eq!(RecordKind::Maintenance.as_str(), "maintenance");
        assert_eq!(RecordKind::Maintenance.dir(), "maintenance/");
        assert_eq!(
            RecordKind::from_path("maintenance/h2d-lubricate-z.json"),
            Some(RecordKind::Maintenance)
        );

        let sched = json!({
            "id": "h2d-lubricate-z",
            "schema": 1,
            "companion": "h2d",
            "task": "Lubricate Z lead screws",
            "every": { "hours": 200, "days": 90, "prints": null },
            "created_at": "2026-12-01T00:00:00Z",
            "last_done": { "at": "2026-12-10T12:00:00Z", "by": "desk-mac" },
            "paused": false,
            "source": "recommended",
            "template": "lubricate-z"
        });
        let (path, v1) = lib.save_record(RecordKind::Maintenance, sched, None, None, "desk-mac").unwrap();
        assert_eq!(path, "maintenance/h2d-lubricate-z.json");

        let (list, problems) = lib.list_records(RecordKind::Maintenance).unwrap();
        assert!(problems.is_empty());
        assert_eq!(list.len(), 1);
        let parsed: crate::model::Maintenance = serde_json::from_value(list[0].record.clone()).unwrap();
        assert_eq!(parsed.companion, "h2d");
        assert_eq!(parsed.task, "Lubricate Z lead screws");
        assert_eq!(parsed.every.hours, Some(200.0));
        assert_eq!(parsed.every.days, Some(90.0));
        assert_eq!(parsed.every.prints, None);
        assert!(!parsed.paused);

        // Validation rejects empty/non-positive every, missing companion/task, bad source.
        for bad in [
            json!({"id": "m1", "companion": "h2d", "task": "Clean", "every": {}}),
            json!({"id": "m2", "companion": "h2d", "task": "Clean", "every": {"hours": null, "days": null, "prints": null}}),
            json!({"id": "m3", "companion": "h2d", "task": "Clean", "every": {"hours": 0}}),
            json!({"id": "m4", "companion": "h2d", "task": "Clean", "every": {"days": -5}}),
            json!({"id": "m5", "companion": "h2d", "task": "Clean", "every": {"prints": 0}}),
            json!({"id": "m6", "companion": "", "task": "Clean", "every": {"hours": 10}}),
            json!({"id": "m7", "companion": "h2d", "task": "   ", "every": {"hours": 10}}),
            json!({"id": "m8", "companion": "h2d", "task": "Clean", "every": {"hours": 10}, "source": "vendor"}),
        ] {
            assert!(lib.save_record(RecordKind::Maintenance, bad, None, None, "d").is_err());
        }

        // maintenance_due is accepted as a Notice kind.
        let notice = json!({
            "id": "maint-h2d-lubricate-z",
            "kind": "maintenance_due",
            "level": "info",
            "title": "H2D: Lubricate Z lead screws",
            "at": "2026-12-21T10:00:00Z",
            "about": { "printer": "h2d" }
        });
        assert_eq!(
            lib.save_record(RecordKind::Notice, notice, None, None, "desk-mac").unwrap().0,
            "notices/maint-h2d-lubricate-z.json"
        );

        lib.delete_record(&path, v1).unwrap();
        assert!(lib.list_records(RecordKind::Maintenance).unwrap().0.is_empty());
    }

    #[test]
    fn note_save_list_validate_and_delete() {
        let dir = tempfile::tempdir().unwrap();
        let lib = Library::open_or_create(Box::new(FolderStore::new(dir.path())), "Test").unwrap();
        assert_eq!(RecordKind::Note.as_str(), "note");
        assert_eq!(RecordKind::Note.dir(), "notes/");
        assert_eq!(RecordKind::from_path("notes/petg-drying-guide.json"), Some(RecordKind::Note));

        let note = json!({
            "id": "petg-drying-guide",
            "schema": 1,
            "kind": "article",
            "title": "PETG drying guide",
            "body": "Dry @[Sunlu PETG](reagent:sunlu-petg) at 65C before loading on @[H2D](companion:h2d).",
            "tags": ["drying", "petg"],
            "mentions": [
                { "kind": "reagent", "id": "sunlu-petg" },
                { "kind": "companion", "id": "h2d" }
            ],
            "visibility": "private",
            "pinned": true,
            "created_at": "2026-12-21T08:00:00Z"
        });
        let (path, v1) = lib.save_record(RecordKind::Note, note, None, None, "desk-mac").unwrap();
        assert_eq!(path, "notes/petg-drying-guide.json");

        let (list, problems) = lib.list_records(RecordKind::Note).unwrap();
        assert!(problems.is_empty());
        assert_eq!(list.len(), 1);
        let parsed: crate::model::Note = serde_json::from_value(list[0].record.clone()).unwrap();
        assert_eq!(parsed.title, "PETG drying guide");
        assert_eq!(parsed.kind, "article");
        assert_eq!(parsed.visibility, "private");
        assert!(parsed.pinned);
        assert_eq!(parsed.mentions.len(), 2);

        // Validation rejects empty title, bad kind, non-private visibility, bad mention kind/id, oversized body, non-bool pinned.
        let huge_body = "a".repeat(crate::model::NOTE_MAX_BODY_BYTES + 1);
        for bad in [
            json!({"id": "n1", "kind": "note", "title": "   ", "body": "x", "visibility": "private"}),
            json!({"id": "n2", "kind": "blog", "title": "Ok", "body": "x", "visibility": "private"}),
            json!({"id": "n3", "kind": "note", "title": "Ok", "body": "x", "visibility": "public"}),
            json!({"id": "n4", "kind": "note", "title": "Ok", "body": "x"}),
            json!({"id": "n5", "kind": "note", "title": "Ok", "body": huge_body, "visibility": "private"}),
            json!({"id": "n6", "kind": "note", "title": "Ok", "body": "x", "visibility": "private", "pinned": "yes"}),
            json!({"id": "n7", "kind": "note", "title": "Ok", "body": "x", "visibility": "private", "mentions": [{"kind": "bogus", "id": "a"}]}),
            json!({"id": "n8", "kind": "note", "title": "Ok", "body": "x", "visibility": "private", "mentions": [{"kind": "companion", "id": ""}]}),
        ] {
            assert!(lib.save_record(RecordKind::Note, bad, None, None, "d").is_err());
        }

        lib.delete_record(&path, v1).unwrap();
        assert!(lib.list_records(RecordKind::Note).unwrap().0.is_empty());
    }

    #[test]
    fn keep_stocked_validation_and_restock_notice_kind() {
        let dir = tempfile::tempdir().unwrap();
        let lib = Library::open_or_create(Box::new(FolderStore::new(dir.path())), "Test").unwrap();

        // Valid filament-level and color-level keep_stocked.
        let ok = json!({
            "id": "sunlu-petg",
            "reagent_id": "sunlu-petg",
            "keep_stocked": { "min_spools": 2, "min_g": 1500 },
            "colors": [
                { "name": "Black", "spools": 0, "keep_stocked": { "min_spools": 1 } },
                { "name": "White", "spools": 0, "keep_stocked": { "min_g": 500.5 } }
            ]
        });
        let (path, _) = lib.save_record(RecordKind::StashFilament, ok, None, None, "d").unwrap();
        assert_eq!(path, "stash/filaments/sunlu-petg.json");

        // Invalid keep_stocked cases: empty object, null values, zero, negative (on filament or color).
        for bad in [
            json!({"id": "b1", "reagent_id": "b1", "keep_stocked": {}, "colors": []}),
            json!({"id": "b2", "reagent_id": "b2", "keep_stocked": {"min_spools": null, "min_g": null}, "colors": []}),
            json!({"id": "b3", "reagent_id": "b3", "keep_stocked": {"min_spools": 0}, "colors": []}),
            json!({"id": "b4", "reagent_id": "b4", "keep_stocked": {"min_g": 0}, "colors": []}),
            json!({"id": "b5", "reagent_id": "b5", "keep_stocked": {"min_g": -10}, "colors": []}),
            json!({"id": "b6", "reagent_id": "b6", "keep_stocked": {"min_spools": -1}, "colors": []}),
            json!({"id": "b7", "reagent_id": "b7", "colors": [{"name": "Red", "spools": 0, "keep_stocked": {}}]}),
            json!({"id": "b8", "reagent_id": "b8", "colors": [{"name": "Red", "spools": 0, "keep_stocked": {"min_spools": 0}}]}),
            json!({"id": "b9", "reagent_id": "b9", "colors": [{"name": "Red", "spools": 0, "keep_stocked": {"min_g": -5}}]}),
        ] {
            assert!(lib.save_record(RecordKind::StashFilament, bad, None, None, "d").is_err());
        }

        // restock is accepted as a Notice kind and AlertLog kind.
        let notice = json!({
            "id": "restock-sunlu-petg",
            "kind": "restock",
            "level": "info",
            "mode": "condition",
            "title": "SUNLU PETG is running low",
            "text": "0 unopened spools, 420 g left (~12 days left).",
            "at": "2026-12-21T11:00:00Z",
            "link": { "page": "my-filaments", "focus": "sunlu-petg", "label": "Open the filament" }
        });
        assert_eq!(
            lib.save_record(RecordKind::Notice, notice, None, None, "d").unwrap().0,
            "notices/restock-sunlu-petg.json"
        );
        let log = json!({
            "id": "restock-sunlu-petg--20261221T110000",
            "notice": "restock-sunlu-petg",
            "kind": "restock",
            "level": "info",
            "title": "SUNLU PETG is running low",
            "at": "2026-12-21T11:00:00Z",
            "cleared_at": "2026-12-21T12:00:00Z",
            "how": "resolved_itself"
        });
        assert_eq!(
            lib.save_record(RecordKind::AlertLog, log, None, None, "d").unwrap().0,
            "alert-log/2026/restock-sunlu-petg--20261221T110000.json"
        );
    }

    #[test]
    fn shopping_item_save_list_validate_and_delete() {
        let dir = tempfile::tempdir().unwrap();
        let lib = Library::open_or_create(Box::new(FolderStore::new(dir.path())), "Test").unwrap();
        assert_eq!(RecordKind::ShoppingItem.as_str(), "shopping_item");
        assert_eq!(RecordKind::ShoppingItem.dir(), "shopping/");
        assert_eq!(
            RecordKind::from_path("shopping/sunlu-petg-black.json"),
            Some(RecordKind::ShoppingItem)
        );

        let item = json!({
            "id": "sunlu-petg-black",
            "schema": 1,
            "reagent_id": "sunlu-petg",
            "brand": "SUNLU",
            "material": "PETG",
            "name": "SUNLU PETG Black",
            "color": "Black",
            "hex": "#111111",
            "qty": 2,
            "note": "Check multipack",
            "store": "Example Shop",
            "price": 17.99,
            "buy_again": "yes",
            "ticked": false,
            "added_at": "2026-12-24T04:00:00Z"
        });
        let (path, v1) = lib
            .save_record(RecordKind::ShoppingItem, item, None, None, "desk-mac")
            .unwrap();
        assert_eq!(path, "shopping/sunlu-petg-black.json");

        let (list, problems) = lib.list_records(RecordKind::ShoppingItem).unwrap();
        assert!(problems.is_empty());
        assert_eq!(list.len(), 1);
        let parsed: crate::model::ShoppingItem = serde_json::from_value(list[0].record.clone()).unwrap();
        assert_eq!(parsed.name, "SUNLU PETG Black");
        assert_eq!(parsed.qty, 2);
        assert_eq!(parsed.buy_again.as_deref(), Some("yes"));
        assert!(!parsed.ticked);

        for bad in [
            json!({"id": "s1", "name": "   ", "qty": 1}),
            json!({"id": "s2", "name": "PLA", "qty": 0}),
            json!({"id": "s3", "name": "PLA", "qty": 101}),
            json!({"id": "s4", "name": "PLA", "qty": 1, "price": -1.5}),
            json!({"id": "s5", "name": "PLA", "qty": 1, "buy_again": "definitely"}),
            json!({"id": "s6", "name": "PLA", "qty": 1, "store_url": "javascript:alert(1)"}),
        ] {
            assert!(lib.save_record(RecordKind::ShoppingItem, bad, None, None, "d").is_err());
        }

        lib.delete_record(&path, v1).unwrap();
        assert!(lib.list_records(RecordKind::ShoppingItem).unwrap().0.is_empty());
    }

    #[test]
    fn spool_exposed_notice_kind() {
        let dir = tempfile::tempdir().unwrap();
        let lib = Library::open_or_create(Box::new(FolderStore::new(dir.path())), "Test").unwrap();

        let notice = json!({
            "id": "exposed-sunlu-petg-black-1",
            "kind": "spool_exposed",
            "level": "info",
            "mode": "condition",
            "title": "SUNLU PETG Black #1 has been open too long",
            "text": "20 days in open air. PETG is usually fine for about 14. Consider drying it.",
            "at": "2026-12-21T12:00:00Z",
            "link": { "page": "my-filaments", "focus": "sunlu-petg#sunlu-petg-black-1", "label": "Open the filament" },
            "about": { "spool": "sunlu-petg-black-1" }
        });
        assert_eq!(
            lib.save_record(RecordKind::Notice, notice, None, None, "d").unwrap().0,
            "notices/exposed-sunlu-petg-black-1.json"
        );

        let log = json!({
            "id": "exposed-sunlu-petg-black-1--20261221T120000",
            "notice": "exposed-sunlu-petg-black-1",
            "kind": "spool_exposed",
            "level": "info",
            "title": "SUNLU PETG Black #1 has been open too long",
            "at": "2026-12-21T12:00:00Z",
            "cleared_at": "2026-12-21T13:00:00Z",
            "how": "resolved_itself",
            "about": { "spool": "sunlu-petg-black-1" }
        });
        assert_eq!(
            lib.save_record(RecordKind::AlertLog, log, None, None, "d").unwrap().0,
            "alert-log/2026/exposed-sunlu-petg-black-1--20261221T120000.json"
        );
    }
}
