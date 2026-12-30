//! Lore layers (spec §5): Core ships with the app (OrcaSlicer's profiles),
//! Catalog is imported from the open filament databases, Community comes from
//! the Great Library, Guild is shared by a team, Personal is yours. Later layers
//! win field by field, and the app always shows where each value came from.

use std::collections::BTreeMap;

use serde::Serialize;
use serde_json::{Map, Value};

use crate::error::Result;
use crate::model::Reagent;
use crate::store::{is_sync_conflict_name, Store};

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Layer {
    Core,
    Catalog,
    Community,
    Guild,
    Personal,
}

/// One place records are read from: a store, a folder inside it, and its layer.
pub struct Source<'a> {
    pub layer: Layer,
    pub store: &'a dyn Store,
    /// Folder holding the records, e.g. "core" or "reagents".
    pub dir: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct Hit {
    pub layer: Layer,
    pub path: String,
    /// Content version, used as the expected version when saving over it.
    pub version: String,
    /// From a filament pack (a plug-in).
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub pack: bool,
}

/// A reagent after all layers are applied.
#[derive(Debug, Clone, Serialize)]
pub struct ResolvedReagent {
    pub id: String,
    /// The merged record.
    pub reagent: Value,
    /// Every file that contributed, lowest layer first.
    pub hits: Vec<Hit>,
    /// Which layer each top-level field came from.
    pub field_layers: BTreeMap<String, Layer>,
    /// For a variant (`variant_of`), the fields it takes from its base
    /// reagent instead of setting them itself.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub inherited: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Issue {
    pub layer: Layer,
    pub path: String,
    pub message: String,
}

#[derive(Debug, Default, Serialize)]
pub struct Loaded {
    pub reagents: Vec<ResolvedReagent>,
    pub issues: Vec<Issue>,
}

/// True for record files under `dir`: JSON files whose path contains a
/// `reagents` folder.
fn is_reagent_path(path: &str) -> bool {
    path.ends_with(".json") && path.split('/').any(|p| p == "reagents")
}

/// Loads reagents from every source and merges them by id.
pub fn load_reagents(sources: &[Source<'_>]) -> Result<Loaded> {
    load_with_packs(sources, &[])
}

/// The same, with filament packs from plug-ins. A pack only adds: one whose id
/// is in any source, or in an earlier pack, is left out whole.
pub fn load_with_packs(sources: &[Source<'_>], packs: &[Source<'_>]) -> Result<Loaded> {
    let mut out = Loaded::default();
    type Layered = Vec<(Hit, Map<String, Value>)>;
    let mut by_id: BTreeMap<String, Layered> = BTreeMap::new();

    let mut ordered: Vec<(&Source, bool)> = sources.iter().map(|s| (s, false)).collect();
    ordered.sort_by_key(|(s, _)| s.layer);
    ordered.extend(packs.iter().map(|s| (s, true)));
    for (src, pack) in ordered {
        let mut seen_in_layer: BTreeMap<String, String> = BTreeMap::new();
        for entry in src.store.list(&src.dir)? {
            if !is_reagent_path(&entry.path) {
                continue;
            }
            let issue = |msg: String| Issue { layer: src.layer, path: entry.path.clone(), message: msg };
            let file_name = entry.path.rsplit('/').next().unwrap_or("");
            if is_sync_conflict_name(file_name) {
                out.issues.push(issue(
                    "Looks like a sync conflict copy made by your cloud drive. Compare it with the original and delete the one you don't want.".into(),
                ));
                continue;
            }
            let Some(bytes) = src.store.read(&entry.path)? else { continue };
            let obj = match serde_json::from_slice::<Value>(&bytes) {
                Ok(Value::Object(m)) => m,
                Ok(_) => {
                    out.issues.push(issue("Not a JSON object".into()));
                    continue;
                }
                Err(e) => {
                    out.issues.push(issue(format!("Invalid JSON: {e}")));
                    continue;
                }
            };
            if let Err(e) = serde_json::from_value::<Reagent>(Value::Object(obj.clone())) {
                out.issues.push(issue(format!("Not a valid reagent: {e}")));
                continue;
            }
            let id = obj.get("id").and_then(Value::as_str).unwrap_or_default().to_string();
            if let Some(first) = seen_in_layer.insert(id.clone(), entry.path.clone()) {
                out.issues.push(issue(format!("Same id \"{id}\" as {first}; this copy is ignored.")));
                seen_in_layer.insert(id.clone(), first);
                continue;
            }
            if pack && by_id.contains_key(&id) {
                out.issues.push(issue(format!("\"{id}\" is there already, so the one from this pack is left out.")));
                continue;
            }
            let hit = Hit { layer: src.layer, path: entry.path.clone(), version: crate::store::version_of(&bytes), pack };
            by_id.entry(id).or_default().push((hit, obj));
        }
    }

    for (id, layers) in by_id {
        let mut merged = Map::new();
        let mut field_layers = BTreeMap::new();
        let mut sources: Vec<Value> = Vec::new();
        let mut hits = Vec::new();
        for (hit, obj) in layers {
            for (k, v) in obj {
                if v.is_null() {
                    continue; // "not known here" never erases a lower layer's value
                }
                if k == "colors" {
                    // Colors from different layers add up: same name (ignoring case)
                    // merges field by field, later layer winning; new names append.
                    if let (Some(Value::Array(have)), Value::Array(add)) = (merged.get_mut("colors"), &v) {
                        merge_colors(have, add);
                        field_layers.insert(k, hit.layer);
                        continue;
                    }
                }
                if k == "sources" {
                    if let Value::Array(a) = &v {
                        for s in a {
                            if !sources.contains(s) {
                                sources.push(s.clone());
                            }
                        }
                    }
                    field_layers.insert(k, hit.layer);
                    continue;
                }
                field_layers.insert(k.clone(), hit.layer);
                merged.insert(k, v);
            }
            hits.push(hit);
        }
        if !sources.is_empty() {
            merged.insert("sources".into(), Value::Array(sources));
        }
        out.reagents.push(ResolvedReagent { id, reagent: Value::Object(merged), hits, field_layers, inherited: Vec::new() });
    }
    apply_variants(&mut out);
    Ok(out)
}

/// Your changes to a filament from a pack, with the rest of it filled in. Your
/// record stands on its own from then on: the pack can't change it, and it
/// stays when the pack goes.
pub fn over_pack(from: &ResolvedReagent, record: &mut Value) {
    let (Value::Object(base), Value::Object(mine)) = (&from.reagent, record) else { return };
    for (k, v) in base {
        match (k.as_str(), mine.get_mut(k), v) {
            ("colors", Some(Value::Array(own)), Value::Array(theirs)) => {
                let mut all = theirs.clone();
                merge_colors(&mut all, own);
                *own = all;
            }
            (_, None, _) => {
                mine.insert(k.clone(), v.clone());
            }
            _ => {}
        }
    }
}

fn color_key(c: &Value) -> Option<String> {
    c.get("name").and_then(Value::as_str).map(|n| n.trim().to_lowercase())
}

/// Adds `add` into `have`: entries with the same name merge field by field
/// (non-null fields in `add` win), and new names are appended in order.
fn merge_colors(have: &mut Vec<Value>, add: &[Value]) {
    for c in add {
        let key = color_key(c);
        let existing = key.as_ref().and_then(|k| have.iter_mut().find(|h| color_key(h).as_ref() == Some(k)));
        match (existing, c) {
            (Some(Value::Object(h)), Value::Object(n)) => {
                for (k, v) in n {
                    if !v.is_null() {
                        h.insert(k.clone(), v.clone());
                    }
                }
            }
            _ => have.push(c.clone()),
        }
    }
}

/// A variant is your own copy of a reagent ("SUNLU PETG, tuned for Sparky")
/// that only stores what differs. Missing fields come from the base, so base
/// updates still reach it. One level only: a variant of a variant is refused.
fn apply_variants(out: &mut Loaded) {
    type Base = (Map<String, Value>, BTreeMap<String, Layer>);
    let bases: BTreeMap<String, Base> = out
        .reagents
        .iter()
        .filter(|r| r.reagent.get("variant_of").is_none())
        .filter_map(|r| r.reagent.as_object().map(|o| (r.id.clone(), (o.clone(), r.field_layers.clone()))))
        .collect();
    for r in &mut out.reagents {
        let Some(base_id) = r.reagent.get("variant_of").and_then(Value::as_str).map(str::to_string) else {
            continue;
        };
        let Some((base, base_layers)) = bases.get(&base_id) else {
            let path = r.hits.last().map(|h| h.path.clone()).unwrap_or_default();
            out.issues.push(Issue {
                layer: r.hits.last().map(|h| h.layer).unwrap_or(Layer::Personal),
                path,
                message: format!("Variant of \"{base_id}\", which isn't in the library (or is itself a variant)."),
            });
            continue;
        };
        let Value::Object(obj) = &mut r.reagent else { continue };
        for (k, v) in base {
            if matches!(k.as_str(), "id" | "updated_at" | "updated_by" | "confidence") || obj.contains_key(k) {
                continue;
            }
            obj.insert(k.clone(), v.clone());
            if let Some(l) = base_layers.get(k) {
                r.field_layers.insert(k.clone(), *l);
            }
            r.inherited.push(k.clone());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::{Expect, FolderStore};
    use serde_json::json;

    fn put(s: &FolderStore, path: &str, v: Value) {
        s.write(path, &serde_json::to_vec(&v).unwrap(), Expect::Any).unwrap();
    }

    #[test]
    fn a_pack_adds_and_never_changes() {
        let (b, p, one, two) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let [b, p, one, two] = [&b, &p, &one, &two].map(|d| FolderStore::new(d.path()));
        let petg = |id: &str, t: u32| json!({ "id": id, "brand": "eSUN", "name": id, "family": "PETG", "flow_ratio": 0.9, "nozzle_temp": { "max": t }, "colors": [{ "name": "Black", "hex": "#000000" }] });
        put(&b, "catalog/reagents/esun-petg-basic.json", petg("esun-petg-basic", 250));
        // Yours says nothing about the fan, and a pack must not either.
        put(&p, "reagents/esun-mine.json", json!({ "id": "esun-mine", "brand": "eSUN", "name": "Mine", "family": "PETG" }));
        for (s, t) in [(&one, 300), (&two, 310)] {
            for id in ["esun-petg-basic", "esun-mine", "esun-new"] {
                put(s, &format!("reagents/{id}.json"), petg(id, t));
            }
        }
        let load = || {
            let src = |layer, store, dir: &str| Source { layer, store, dir: dir.into() };
            load_with_packs(&[src(Layer::Personal, &p, "reagents"), src(Layer::Catalog, &b, "catalog")], &[src(Layer::Community, &one, "reagents"), src(Layer::Community, &two, "reagents")]).unwrap()
        };
        let l = load();
        let get = |l: &Loaded, id: &str| l.reagents.iter().find(|r| r.id == id).unwrap().clone();
        assert_eq!(get(&l, "esun-petg-basic").reagent["nozzle_temp"]["max"], 250);
        assert!(get(&l, "esun-mine").reagent["flow_ratio"].is_null());
        let new = get(&l, "esun-new");
        assert_eq!((new.reagent["nozzle_temp"]["max"].as_u64(), new.hits.len(), new.hits[0].pack), (Some(300), 1, true));
        assert_eq!(l.issues.len(), 5);

        // Changing one makes it yours, whole.
        let mut mine = json!({ "id": "esun-new", "brand": "eSUN", "name": "esun-new", "family": "PETG", "nozzle_temp": { "max": 240 }, "colors": [{ "name": "Red" }] });
        over_pack(&new, &mut mine);
        put(&p, "reagents/esun-new.json", mine);
        let r = get(&load(), "esun-new").reagent;
        assert_eq!((r["nozzle_temp"]["max"].as_u64(), r["flow_ratio"].as_f64(), r["colors"].as_array().unwrap().len()), (Some(240), Some(0.9), 2));
    }

    #[test]
    fn later_layers_win_field_by_field() {
        let bundled = tempfile::tempdir().unwrap();
        let personal = tempfile::tempdir().unwrap();
        let b = FolderStore::new(bundled.path());
        let p = FolderStore::new(personal.path());
        put(&b, "core/orca/reagents/sunlu/sunlu-petg.json", json!({
            "id": "sunlu-petg", "brand": "SUNLU", "name": "PETG", "family": "PETG",
            "max_volumetric_speed": 14, "density": 1.27,
            "sources": [{"kind": "orca"}]
        }));
        put(&b, "community/reagents/sunlu/sunlu-petg.json", json!({
            "id": "sunlu-petg", "brand": "SUNLU", "name": "PETG", "family": "PETG",
            "max_volumetric_speed": 12, "density": null,
            "sources": [{"kind": "community"}]
        }));
        put(&p, "reagents/sunlu/sunlu-petg.json", json!({
            "id": "sunlu-petg", "brand": "SUNLU", "name": "PETG", "family": "PETG",
            "notes": "Dry it first"
        }));
        put(&p, "reagents/sunlu/sunlu-petg (1).json", json!({"id": "sunlu-petg"}));
        put(&p, "reagents/broken.json", json!({"id": "x"}));

        let loaded = load_reagents(&[
            Source { layer: Layer::Personal, store: &p, dir: "reagents".into() },
            Source { layer: Layer::Core, store: &b, dir: "core".into() },
            Source { layer: Layer::Community, store: &b, dir: "community".into() },
        ])
        .unwrap();

        assert_eq!(loaded.reagents.len(), 1);
        let r = &loaded.reagents[0];
        assert_eq!(r.reagent["max_volumetric_speed"], 12);
        assert_eq!(r.reagent["density"], 1.27, "null must not erase Core's value");
        assert_eq!(r.reagent["notes"], "Dry it first");
        assert_eq!(r.field_layers["max_volumetric_speed"], Layer::Community);
        assert_eq!(r.field_layers["density"], Layer::Core);
        assert_eq!(r.field_layers["notes"], Layer::Personal);
        assert_eq!(r.reagent["sources"].as_array().unwrap().len(), 2);
        assert_eq!(r.hits.len(), 3);
        assert_eq!(loaded.issues.len(), 2, "{:?}", loaded.issues);
    }

    #[test]
    fn variants_take_missing_fields_from_their_base() {
        let bundled = tempfile::tempdir().unwrap();
        let personal = tempfile::tempdir().unwrap();
        let b = FolderStore::new(bundled.path());
        let p = FolderStore::new(personal.path());
        put(&b, "core/reagents/sunlu-petg.json", json!({
            "id": "sunlu-petg", "brand": "SUNLU", "name": "PETG", "family": "PETG",
            "max_volumetric_speed": 14, "density": 1.27, "sources": [{"kind": "orca"}]
        }));
        put(&p, "reagents/sunlu/sunlu-petg-sparky.json", json!({
            "id": "sunlu-petg-sparky", "brand": "SUNLU", "name": "PETG (Sparky)", "family": "PETG",
            "variant_of": "sunlu-petg", "max_volumetric_speed": 11
        }));
        put(&p, "reagents/x/orphan.json", json!({
            "id": "orphan", "brand": "X", "name": "Y", "family": "PLA", "variant_of": "missing"
        }));
        let loaded = load_reagents(&[
            Source { layer: Layer::Core, store: &b, dir: "core".into() },
            Source { layer: Layer::Personal, store: &p, dir: "reagents".into() },
        ])
        .unwrap();
        let v = loaded.reagents.iter().find(|r| r.id == "sunlu-petg-sparky").unwrap();
        assert_eq!(v.reagent["max_volumetric_speed"], 11);
        assert_eq!(v.reagent["density"], 1.27);
        assert_eq!(v.field_layers["density"], Layer::Core);
        assert_eq!(v.field_layers["max_volumetric_speed"], Layer::Personal);
        assert!(v.inherited.contains(&"density".to_string()));
        assert_eq!(loaded.issues.len(), 1);
    }

    #[test]
    fn colors_add_up_across_layers() {
        let a = tempfile::tempdir().unwrap();
        let st = FolderStore::new(a.path());
        let core = json!({"id": "x-pla", "schema": 1, "brand": "X", "name": "PLA", "family": "PLA",
            "colors": [{"name": "Black", "hex": "#000000"}, {"name": "Red"}]});
        let cat = json!({"id": "x-pla", "schema": 1, "brand": "X", "name": "PLA", "family": "PLA",
            "colors": [{"name": "red", "hex": "#ff0000", "hex_source": "community"}, {"name": "Blue", "hex": "#0000ff"}]});
        st.write("core/reagents/x/x-pla.json", &serde_json::to_vec(&core).unwrap(), Expect::Any).unwrap();
        st.write("catalog/reagents/x/x-pla.json", &serde_json::to_vec(&cat).unwrap(), Expect::Any).unwrap();
        let out = load_reagents(&[
            Source { layer: Layer::Core, store: &st, dir: "core".into() },
            Source { layer: Layer::Catalog, store: &st, dir: "catalog".into() },
        ])
        .unwrap();
        let colors = out.reagents[0].reagent["colors"].as_array().unwrap().clone();
        let names: Vec<&str> = colors.iter().map(|c| c["name"].as_str().unwrap()).collect();
        assert_eq!(names, vec!["Black", "red", "Blue"]);
        assert_eq!(colors[1]["hex"], "#ff0000");
        assert_eq!(out.reagents[0].field_layers["colors"], Layer::Catalog);
    }
}

/// The printer catalog: OrcaSlicer's snapshot (`core/orca/printers.json`)
/// plus printers Orca doesn't have yet, taken from other slicers
/// (`core/added/printers.json`). Orca wins: an added printer whose id Orca
/// already has is left out, so it retires itself on the next Orca update.
pub fn printer_catalog(lore_dir: &std::path::Path) -> std::result::Result<serde_json::Value, String> {
    let read = |p: std::path::PathBuf| -> std::result::Result<Option<serde_json::Value>, String> {
        match std::fs::read(&p) {
            Ok(b) => serde_json::from_slice(&b).map(Some).map_err(|e| format!("{}: {e}", p.display())),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(format!("{}: {e}", p.display())),
        }
    };
    let main = lore_dir.join("core/orca/printers.json");
    let mut cat = read(main.clone())?.ok_or_else(|| format!("{}: not found", main.display()))?;
    if let Some(added) = read(lore_dir.join("core/added/printers.json"))? {
        let extra = added.get("printers").and_then(|v| v.as_array()).cloned().unwrap_or_default();
        if let Some(list) = cat.get_mut("printers").and_then(|v| v.as_array_mut()) {
            let have: std::collections::HashSet<String> = list.iter().filter_map(|p| p.get("id")?.as_str().map(str::to_string)).collect();
            for p in extra {
                if p.get("id").and_then(|v| v.as_str()).is_some_and(|id| !have.contains(id)) {
                    list.push(p);
                }
            }
        }
    }
    // Facts the slicer profiles don't carry (`core/added/printer-traits.json`),
    // laid under each printer by id: a field the catalog already has wins.
    if let Some(traits) = read(lore_dir.join("core/added/printer-traits.json"))? {
        let by_id = traits.get("printers").and_then(|v| v.as_object()).cloned().unwrap_or_default();
        if let Some(list) = cat.get_mut("printers").and_then(|v| v.as_array_mut()) {
            for p in list.iter_mut() {
                let Some(t) = p.get("id").and_then(|v| v.as_str()).and_then(|id| by_id.get(id)).and_then(|t| t.as_object()).cloned() else { continue };
                if let Some(o) = p.as_object_mut() {
                    for (k, v) in t {
                        o.entry(k).or_insert(v);
                    }
                }
            }
        }
    }
    // Derive `bedslinger: bool` (default false) for any printer that doesn't set it explicitly.
    if let Some(list) = cat.get_mut("printers").and_then(|v| v.as_array_mut()) {
        for p in list.iter_mut() {
            let Some(o) = p.as_object_mut() else { continue };
            if o.get("bedslinger").and_then(|v| v.as_bool()).is_some() {
                continue;
            }
            let bs = infer_bedslinger(
                o.get("structure").and_then(|v| v.as_str()),
                o.get("brand").and_then(|v| v.as_str()).unwrap_or(""),
                o.get("model").and_then(|v| v.as_str()).unwrap_or(""),
            );
            o.insert("bedslinger".into(), Value::Bool(bs));
        }
    }
    // Which materials print a good support interface for which (`core/added/support-interfaces.json`).
    if let Some(pairs) = read(lore_dir.join("core/added/support-interfaces.json"))? {
        if let (Some(o), Some(list)) = (cat.as_object_mut(), pairs.get("pairs")) {
            o.insert("support_interfaces".into(), list.clone());
        }
    }
    // What each multi-material unit can't feed (`core/added/feeder-limits.json`).
    if let Some(limits) = read(lore_dir.join("core/added/feeder-limits.json"))? {
        if let (Some(o), Some(list)) = (cat.as_object_mut(), limits.get("units")) {
            o.insert("feeder_limits".into(), list.clone());
        }
    }
    // Searchable feed units, dryers, dry boxes and add-ons (`core/added/storage-units.json`).
    if let Some(units) = read(lore_dir.join("core/added/storage-units.json"))? {
        if let (Some(o), Some(list)) = (cat.as_object_mut(), units.get("units")) {
            o.insert("storage_units".into(), list.clone());
        }
    }
    Ok(cat)
}

/// Overlays a personal `added/storage-units.json` onto a loaded catalog.
/// Matching unit `id`s are replaced (or merged field-by-field); new `id`s are appended.
pub fn merge_storage_units(cat: &mut serde_json::Value, personal: &serde_json::Value) {
    let Some(extra) = personal.get("units").and_then(|v| v.as_array()) else {
        return;
    };
    let Some(obj) = cat.as_object_mut() else {
        return;
    };
    let list = obj
        .entry("storage_units")
        .or_insert_with(|| serde_json::Value::Array(Vec::new()));
    let Some(arr) = list.as_array_mut() else {
        return;
    };
    for u in extra {
        let Some(id) = u.get("id").and_then(|v| v.as_str()) else {
            continue;
        };
        if let Some(existing) = arr
            .iter_mut()
            .find(|x| x.get("id").and_then(|v| v.as_str()) == Some(id))
        {
            if let (Some(dst), Some(src)) = (existing.as_object_mut(), u.as_object()) {
                for (k, v) in src {
                    if !v.is_null() {
                        dst.insert(k.clone(), v.clone());
                    }
                }
            }
        } else {
            arr.push(u.clone());
        }
    }
}

/// Infers whether a printer is a bedslinger (moving-Y bed) from its frame `structure`
/// or well-known model families when Orca's snapshot omits `structure`.
pub fn infer_bedslinger(structure: Option<&str>, brand: &str, model: &str) -> bool {
    if let Some(s) = structure {
        let s = s.trim().to_ascii_lowercase();
        if s == "i3" || s == "bedslinger" || s == "cartesian" {
            return true;
        }
        if matches!(s.as_str(), "corexy" | "hbot" | "delta" | "corexz") {
            return false;
        }
    }
    let m = format!("{brand} {model}").to_ascii_lowercase();
    if m.contains("corexy") || m.contains("kobra s1") || m.contains("p1p") || m.contains("p1s") || m.contains("x1") || m.contains("h2d") || m.contains("prusa xl") || m.contains("core one") {
        return false;
    }
    m.contains("bambu lab a1")
        || m.contains(" a1 mini")
        || m.ends_with(" a1")
        || m.contains("prusa mk")
        || m.contains("prusa mini")
        || m.contains("ender-3")
        || m.contains("ender 3")
        || m.contains("ender-2")
        || m.contains("ender 2")
        || m.contains("kobra 2")
        || m.contains("kobra 3")
        || m.contains("neptune 3")
        || m.contains("neptune 4")
        || m.contains("sv06")
        || m.contains("sv07")
        || m.contains("prusa i3")
}

#[cfg(test)]
mod printer_catalog_tests {
    #[test]
    fn adds_printers_orca_lacks() {
        let d = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(d.path().join("core/orca")).unwrap();
        std::fs::create_dir_all(d.path().join("core/added")).unwrap();
        std::fs::write(d.path().join("core/orca/printers.json"), r#"{"printers":[{"id":"a"}]}"#).unwrap();
        std::fs::write(d.path().join("core/added/printers.json"), r#"{"printers":[{"id":"a","x":1},{"id":"b"}]}"#).unwrap();
        let c = super::printer_catalog(d.path()).unwrap();
        let ids: Vec<_> = c["printers"].as_array().unwrap().iter().map(|p| p["id"].as_str().unwrap().to_string()).collect();
        assert_eq!(ids, ["a", "b"]);
        assert!(c["printers"][0].get("x").is_none(), "Orca's own entry wins");
    }

    #[test]
    fn lays_traits_and_support_pairs_on() {
        let d = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(d.path().join("core/orca")).unwrap();
        std::fs::create_dir_all(d.path().join("core/added")).unwrap();
        std::fs::write(d.path().join("core/orca/printers.json"), r#"{"printers":[{"id":"a","mixed_temps":true},{"id":"b"}]}"#).unwrap();
        std::fs::write(d.path().join("core/added/printer-traits.json"), r#"{"printers":{"a":{"mixed_temps":false},"b":{"mixed_temps":false}}}"#).unwrap();
        std::fs::write(d.path().join("core/added/support-interfaces.json"), r#"{"pairs":[{"main":["PLA"],"interface":"PETG"}]}"#).unwrap();
        let c = super::printer_catalog(d.path()).unwrap();
        assert_eq!(c["printers"][0]["mixed_temps"], true, "the catalog's own value wins");
        assert_eq!(c["printers"][1]["mixed_temps"], false);
        assert_eq!(c["support_interfaces"][0]["interface"], "PETG");
        assert!(c.get("feeder_limits").is_none());
    }

    #[test]
    fn loads_and_merges_storage_units() {
        let d = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(d.path().join("core/orca")).unwrap();
        std::fs::create_dir_all(d.path().join("core/added")).unwrap();
        std::fs::write(d.path().join("core/orca/printers.json"), r#"{"printers":[]}"#).unwrap();
        std::fs::write(
            d.path().join("core/added/storage-units.json"),
            r#"{"schema":1,"units":[{"id":"sovol-sh01","name":"Sovol SH01","slots":2,"max_dry_c":50},{"id":"sunlu-s4","name":"SUNLU S4","slots":4,"max_dry_c":70}]}"#,
        )
        .unwrap();
        let mut c = super::printer_catalog(d.path()).unwrap();
        assert_eq!(c["storage_units"].as_array().unwrap().len(), 2);
        let personal = serde_json::json!({
            "units": [
                { "id": "sovol-sh01", "max_dry_c": 52, "note": "Modded" },
                { "id": "custom-diy-box", "name": "My DIY Dry Box", "slots": 3 }
            ]
        });
        super::merge_storage_units(&mut c, &personal);
        let arr = c["storage_units"].as_array().unwrap();
        assert_eq!(arr.len(), 3);
        let sh01 = arr.iter().find(|u| u["id"] == "sovol-sh01").unwrap();
        assert_eq!(sh01["name"], "Sovol SH01");
        assert_eq!(sh01["max_dry_c"], 52);
        assert_eq!(sh01["note"], "Modded");
        assert!(arr.iter().any(|u| u["id"] == "custom-diy-box"));
    }
}
