//! What's loaded in a printer's slots, in the shape slicers read from a
//! Klipper host: Moonraker's `lane_data` database namespace (one entry per
//! slot with `lane`, `material`, `color` and `filament_id`). OrcaSlicer's
//! filament Sync button reads this when the printer preset uses its
//! "Moonraker" printer agent and points at SpoolBook's slicer bridge.
//!
//! The spool in each slot comes from the library (where you loaded it); the
//! printer's own report fills in what the library doesn't know. The
//! `filament_id` is the one OrcaSlicer's own preset for that filament carries,
//! so Sync picks the right brand's preset; without one, Orca matches by type.

use std::collections::HashMap;

use serde_json::{json, Map, Value};
use spoolbook_core::library::RecordKind;
use spoolbook_scrying::Slot;

use crate::{AppState, CmdResult};

/// One filament feed of a printer, as far as slot numbering goes.
struct FeedInfo {
    id: String,
    kind: String,
    slots: u32,
}

/// A printer's feeds: its own list, or one made from its unit (as the app does).
fn feeds_of(c: &Value) -> Vec<FeedInfo> {
    let list: Vec<FeedInfo> = c
        .get("feeds")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|f| {
            Some(FeedInfo {
                id: f.get("id")?.as_str()?.to_string(),
                kind: f.get("kind").and_then(Value::as_str).unwrap_or("other").to_string(),
                slots: f.get("slots").and_then(Value::as_u64).unwrap_or(1).max(1) as u32,
            })
        })
        .collect();
    if !list.is_empty() {
        return list;
    }
    let unit = c.get("unit").and_then(Value::as_str).filter(|u| !u.is_empty());
    let slots = c.get("slots").and_then(Value::as_u64).filter(|n| *n > 0).map(|n| n as u32).unwrap_or(if unit.is_some() { 4 } else { 1 });
    vec![FeedInfo { id: "main".into(), kind: if unit.is_some() { "unit" } else { "holder" }.into(), slots }]
}

/// The slicer's printer preset for a printer, as the app's guessPrinter does:
/// every model word in the name and as few extra ones as possible ("S1" must
/// not match "S1 Max"), the 0.4 nozzle first.
pub(crate) fn guess_printer(names: &[String], brand: &str, model: &str) -> Option<String> {
    let words = |s: &str| -> Vec<String> {
        s.to_lowercase()
            .split(|c: char| !(c.is_ascii_alphanumeric() || c == '.' || c == '+'))
            .filter(|w| !w.is_empty() && !matches!(*w, "combo" | "kit" | "bundle" | "edition"))
            .map(String::from)
            .collect()
    };
    let b = words(brand);
    let m: Vec<String> = words(model).into_iter().filter(|w| !b.contains(w)).collect();
    if m.is_empty() {
        return None;
    }
    let head = |n: &str| -> Vec<String> {
        let cut = n.to_lowercase().find(" nozzle").and_then(|i| n[..i].rfind(' ')).map(|i| &n[..i]).unwrap_or(n).to_string();
        words(&cut).into_iter().filter(|w| !b.contains(w)).collect()
    };
    let mut scored: Vec<(usize, &String)> = names
        .iter()
        .filter_map(|n| {
            let h = head(n);
            m.iter().all(|w| h.contains(w)).then(|| (h.iter().filter(|w| !m.contains(w)).count(), n))
        })
        .collect();
    scored.sort_by_key(|(x, _)| *x);
    let least = scored.first()?.0;
    let best: Vec<&String> = scored.into_iter().filter(|(x, _)| *x == least).map(|(_, n)| n).collect();
    best.iter().find(|n| n.contains("0.4 nozzle")).or_else(|| best.first()).map(|n| n.to_string())
}

/// The filament type a product name gives away: "PLA Basic" is PLA, "High Speed Matte PETG" is PETG.
pub(crate) fn material_in_name(name: &str) -> Option<String> {
    const TYPES: &[&str] = &["PETG", "PLA", "ABS", "ASA", "TPU", "PCTG", "PET", "PA", "PC", "PVA", "HIPS", "PEBA"];
    name.split(|c: char| !c.is_alphanumeric())
        .filter(|w| !w.is_empty())
        .find_map(|w| TYPES.iter().find(|t| t.eq_ignore_ascii_case(w)).map(|t| t.to_string()))
}

/// The slicer preset a lane names, by its filament_id, and why it was chosen.
pub(crate) struct Pick {
    pub id: String,
    pub preset: String,
    pub why: String,
}

/// What the library knows about a filament: brand, name, material, colors.
pub(crate) struct Filament {
    pub brand: String,
    pub name: String,
    pub material: String,
    /// Color name to hex, from your stash and the catalog.
    pub colors: Vec<(String, String)>,
}

fn same_color(a: &str, b: &str) -> bool {
    let n = |s: &str| s.to_lowercase().chars().filter(|c| c.is_alphanumeric()).collect::<String>();
    n(a) == n(b)
}

/// The slots as lanes. `units` slots are numbered across a printer's units in
/// order (AMS/ACE 1 slots 0-3, unit 2 slots 4-7...), the same numbers the
/// printer and Start print use. The external spool holder isn't a lane.
pub(crate) fn lanes_of(
    printer: &Value,
    live: &[Slot],
    spools: &[Value],
    filament: &dyn Fn(&str) -> Option<Filament>,
    pick: &dyn Fn(Option<&str>, Option<&Filament>, Option<&Slot>) -> Option<Pick>,
) -> Map<String, Value> {
    let pid = printer.get("id").and_then(Value::as_str).unwrap_or("");
    let feeds = feeds_of(printer);
    let first = feeds.first().map(|f| f.id.clone()).unwrap_or_else(|| "main".into());
    let feed_of = |id: Option<&str>| id.filter(|i| feeds.iter().any(|f| f.id == *i)).map(str::to_string).unwrap_or_else(|| first.clone());
    let in_slot = |feed: &str, n: u32| {
        spools.iter().find(|s| {
            let l = s.get("location");
            s.get("emptied").is_none()
                && l.and_then(|l| l.get("companion")).and_then(Value::as_str) == Some(pid)
                && feed_of(l.and_then(|l| l.get("feed")).and_then(Value::as_str)) == feed
                && l.and_then(|l| l.get("slot")).and_then(Value::as_u64).unwrap_or(1) as u32 == n
        })
    };
    let units: Vec<&FeedInfo> = feeds.iter().filter(|f| f.kind == "unit").collect();
    let mut out = Map::new();
    let mut index = 0u32;
    for u in units {
        for n in 1..=u.slots {
            let slot = live.iter().find(|s| s.index == index && s.unit.as_deref() != Some("External spool"));
            let spool = in_slot(&u.id, n);
            let f = spool.and_then(|s| s.get("reagent_id")).and_then(Value::as_str).and_then(filament);
            // The printer saying "empty" wins over the library: the spool may have been pulled.
            let loaded = match slot.map(|s| s.status.as_str()) {
                Some("empty") => false,
                Some("loaded") => true,
                _ => spool.is_some(),
            };
            let mut lane = Map::new();
            lane.insert("lane".into(), json!(index.to_string()));
            if loaded {
                let material = f.as_ref().map(|f| f.material.clone()).filter(|m| !m.is_empty()).or_else(|| slot.and_then(|s| s.material.clone())).unwrap_or_else(|| "PLA".into());
                let color_name = spool.and_then(|s| s.get("color")).and_then(Value::as_str).unwrap_or("");
                let hex = spool
                    .and_then(|s| s.get("hex"))
                    .and_then(Value::as_str)
                    .map(str::to_string)
                    .or_else(|| f.as_ref().and_then(|f| f.colors.iter().find(|(n, _)| same_color(n, color_name)).map(|(_, h)| h.clone())))
                    .or_else(|| slot.and_then(|s| s.color.clone()));
                lane.insert("material".into(), json!(material));
                if let Some(h) = hex {
                    lane.insert("color".into(), json!(h));
                }
                let rid = spool.and_then(|s| s.get("reagent_id")).and_then(Value::as_str);
                if let Some(p) = pick(rid, f.as_ref(), slot) {
                    lane.insert("filament_id".into(), json!(p.id));
                    lane.insert("preset".into(), json!(p.preset));
                    lane.insert("why".into(), json!(p.why));
                }
                if let Some(f) = &f {
                    lane.insert("vendor".into(), json!(f.brand));
                    lane.insert("filament_name".into(), json!(format!("{} {}", f.brand, f.name).trim()));
                } else if let Some(n) = slot.and_then(|s| s.name.clone()) {
                    lane.insert("filament_name".into(), json!(n));
                }
                if let Some(id) = spool.and_then(|s| s.get("id")) {
                    lane.insert("spool_id".into(), id.clone());
                }
            } else {
                lane.insert("material".into(), json!(""));
            }
            out.insert(format!("lane{}", index + 1), Value::Object(lane));
            index += 1;
        }
    }
    out
}

/// The lanes of printer `id` right now.
pub(crate) fn lanes_now(state: &AppState, id: &str) -> CmdResult<Value> {
    let companions = crate::list_now(state, RecordKind::Companion)?.records;
    let printer = companions.into_iter().map(|r| r.record).find(|r| r.get("id").and_then(Value::as_str) == Some(id)).ok_or("That printer isn't in the library.")?;
    let spools: Vec<Value> = crate::list_now(state, RecordKind::Spool)?
        .records
        .into_iter()
        .map(|r| r.record)
        .filter(|r| r.pointer("/location/companion").and_then(Value::as_str) == Some(id))
        .collect();
    let stash: Vec<Value> = crate::list_now(state, RecordKind::StashFilament)?.records.into_iter().map(|r| r.record).collect();
    let live = crate::scrying::live_one(state, id).map(|l| l.slots).unwrap_or_default();
    let (_, reagents) = crate::reagents_now(state)?;
    let colors_in = |v: Option<&Value>| -> Vec<(String, String)> {
        v.and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(|c| Some((c.get("name")?.as_str()?.to_string(), c.get("hex")?.as_str()?.to_string())))
            .collect()
    };
    let filament = |rid: &str| -> Option<Filament> {
        let r = reagents.reagents.iter().find(|r| r.id == rid)?;
        let s = |k: &str| r.reagent.get(k).and_then(Value::as_str).unwrap_or("").to_string();
        let mut colors = stash.iter().filter(|x| x.get("reagent_id").and_then(Value::as_str) == Some(rid)).flat_map(|x| colors_in(x.get("colors"))).collect::<Vec<_>>();
        colors.extend(colors_in(r.reagent.get("colors")));
        Some(Filament { brand: s("brand"), name: s("name"), material: s("material"), colors })
    };
    // OrcaSlicer's own presets, for each filament's filament_id. Without
    // them on this computer the lanes go without; Orca then matches by type.
    let ix = crate::presets::index(state, "orcaslicer", None).ok();
    // The base you picked for a filament in SpoolBook (Presets), OrcaSlicer's first.
    let tuned: Vec<Value> = crate::list_now(state, RecordKind::Preset)?.records.into_iter().map(|r| r.record).collect();
    let picked_base = |rid: &str| -> Option<String> {
        let mine: Vec<&Value> = tuned.iter().filter(|t| t.get("reagent_id").and_then(Value::as_str) == Some(rid) && t.get("base").and_then(Value::as_str).is_some_and(|b| !b.is_empty())).collect();
        let score = |t: &&Value| {
            (t.get("slicer").and_then(Value::as_str) == Some("orcaslicer")) as u8 * 4
                + (t.get("default").and_then(Value::as_bool) == Some(true)) as u8 * 2
                + t.get("variant").and_then(Value::as_str).map_or(1, |v| v.is_empty() as u8)
        };
        mine.into_iter().max_by_key(score).and_then(|t| t.get("base").and_then(Value::as_str)).map(String::from)
    };
    // Bambu printers report Bambu's own catalog ids; OrcaSlicer ships the map to its ids.
    let bambu: HashMap<String, (String, String)> = crate::slicers::bundle_profiles(state, "orcaslicer")
        .and_then(|p| std::fs::read(p.parent()?.join("printers/bambu_filament_ids.json")).ok())
        .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
        .and_then(|v| v.get("filaments").and_then(Value::as_object).cloned())
        .map(|m| {
            m.into_iter()
                .filter_map(|(of, r)| Some((r.get("bambu_id")?.as_str()?.to_string(), (of, format!("{} {}", r.get("vendor").and_then(Value::as_str).unwrap_or(""), r.get("name").and_then(Value::as_str).unwrap_or("")).trim().to_string()))))
                .collect()
        })
        .unwrap_or_default();
    // OrcaSlicer's printer preset for this printer, so filament presets are this printer's.
    let printer_preset = ix.as_ref().and_then(|ix| {
        let names: Vec<String> = ix.standards("machine").into_iter().map(|s| s.name).collect();
        guess_printer(&names, printer.get("brand").and_then(Value::as_str).unwrap_or(""), printer.get("model").and_then(Value::as_str).unwrap_or(""))
    });
    let id_of = |name: &str| -> Option<String> {
        let id = ix.as_ref()?.resolve("filament", name)?.get("filament_id")?.as_str()?.to_string();
        (!id.is_empty()).then_some(id)
    };
    let pick = |rid: Option<&str>, f: Option<&Filament>, slot: Option<&Slot>| -> Option<Pick> {
        if let Some(base) = rid.and_then(picked_base) {
            if let Some(id) = id_of(&base) {
                return Some(Pick { id, why: "the base of your preset for this filament".into(), preset: base });
            }
        }
        // A catalog entry without a material (Anycubic PLA Basic): the printer's
        // reading, else the type in its name.
        let material = f.map(|f| f.material.clone()).filter(|m| !m.trim().is_empty()).or_else(|| slot.and_then(|s| s.material.clone()).filter(|m| !m.trim().is_empty())).or_else(|| f.and_then(|f| material_in_name(&f.name)));
        // This printer's presets first: a maker's preset made for another printer
        // may have no twin on this one, and then Orca picks by type anyway.
        let matched = f.and_then(|f| {
            let ix = ix.as_ref()?;
            let m = material.as_deref()?;
            let hit = ix.match_filament(&f.brand, &f.name, m, printer_preset.as_deref().unwrap_or(""));
            // A brand's preset found only through the material's family still counts as the brand's.
            hit.map(|(n, how)| {
                let brandish = !f.brand.is_empty() && n.to_lowercase().starts_with(&f.brand.to_lowercase());
                let how = if brandish { "brand" } else if n.to_lowercase().starts_with("generic") { "generic" } else { how };
                (n, how)
            })
        });
        let for_this = printer_preset.as_deref().map(|p| format!(" for {p}")).unwrap_or_default();
        if let Some((name, "brand")) = &matched {
            if let Some(id) = id_of(name) {
                return Some(Pick { id, preset: name.clone(), why: format!("the maker's preset{for_this}") });
            }
        }
        if let Some((of, name)) = slot.and_then(|s| s.preset_id.as_deref()).and_then(|b| bambu.get(b)) {
            return Some(Pick { id: of.clone(), preset: name.clone(), why: "what the printer has set for this slot".into() });
        }
        if let Some((name, "generic")) = &matched {
            if let Some(id) = id_of(name) {
                return Some(Pick { id, preset: name.clone(), why: format!("OrcaSlicer has no preset of this brand{for_this}: the generic one for its type. Cast one from SpoolBook to use your own.") });
            }
        }
        None
    };
    Ok(json!({ "namespace": "lane_data", "value": Value::Object(lanes_of(&printer, &live, &spools, &filament, &pick)) }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn slot(index: u32, status: &str, material: Option<&str>, color: Option<&str>) -> Slot {
        Slot { index, status: status.into(), material: material.map(String::from), color: color.map(String::from), ..Default::default() }
    }

    #[test]
    fn lanes_follow_the_library_and_the_printer() {
        let printer = json!({ "id": "big-max", "unit": "ACE Pro", "slots": 4 });
        let spools = vec![
            json!({ "id": "sp-1", "reagent_id": "inland-pla", "color": "Black", "location": { "companion": "big-max", "slot": 1 } }),
            json!({ "id": "sp-2", "reagent_id": "inland-pla", "color": "Red", "hex": "#ff0000", "location": { "companion": "big-max", "slot": 2 } }),
            json!({ "id": "sp-3", "reagent_id": "inland-pla", "color": "Blue", "location": { "companion": "big-max", "slot": 3 } }),
            json!({ "id": "sp-old", "reagent_id": "inland-pla", "color": "Blue", "emptied": "2026-12-01", "location": { "companion": "big-max", "slot": 4 } }),
        ];
        // The printer reads slot 3 as empty (pulled), slot 4 as loaded with something SpoolBook doesn't know.
        let live = vec![slot(0, "loaded", Some("PLA"), Some("#111111")), slot(1, "loaded", None, None), slot(2, "empty", None, None), slot(3, "loaded", Some("PETG"), Some("#00ff00"))];
        let filament = |rid: &str| (rid == "inland-pla").then(|| Filament { brand: "Inland".into(), name: "PLA".into(), material: "PLA".into(), colors: vec![("Black".into(), "#000000".into())] });
        let fid = |_: Option<&str>, f: Option<&Filament>, _: Option<&Slot>| f.map(|_| Pick { id: "OFtest01".into(), preset: "Inland PLA".into(), why: "test".into() });
        let lanes = lanes_of(&printer, &live, &spools, &filament, &fid);
        assert_eq!(lanes.len(), 4);
        assert_eq!(lanes["lane1"], json!({ "lane": "0", "material": "PLA", "color": "#000000", "filament_id": "OFtest01", "preset": "Inland PLA", "why": "test", "vendor": "Inland", "filament_name": "Inland PLA", "spool_id": "sp-1" }));
        assert_eq!(lanes["lane2"]["color"], "#ff0000");
        assert_eq!(lanes["lane3"], json!({ "lane": "2", "material": "" }));
        assert_eq!(lanes["lane4"]["material"], "PETG");
        assert_eq!(lanes["lane4"]["color"], "#00ff00");
        assert!(lanes["lane4"].get("filament_id").is_none());
    }

    #[test]
    fn finds_the_printers_own_preset() {
        let names: Vec<String> = ["Anycubic Kobra S1 0.4 nozzle", "Anycubic Kobra S1 Max 0.4 nozzle", "Anycubic Kobra S1 Max 0.6 nozzle", "Bambu Lab A1 0.4 nozzle", "Bambu Lab A1 mini 0.4 nozzle"].iter().map(|s| s.to_string()).collect();
        assert_eq!(guess_printer(&names, "Anycubic", "Kobra S1 Max Combo").as_deref(), Some("Anycubic Kobra S1 Max 0.4 nozzle"));
        assert_eq!(guess_printer(&names, "Anycubic", "Kobra S1").as_deref(), Some("Anycubic Kobra S1 0.4 nozzle"));
        assert_eq!(guess_printer(&names, "Bambu Lab", "A1").as_deref(), Some("Bambu Lab A1 0.4 nozzle"));
    }

    #[test]
    fn names_give_away_their_material() {
        assert_eq!(material_in_name("PLA Basic").as_deref(), Some("PLA"));
        assert_eq!(material_in_name("High Speed Matte PETG").as_deref(), Some("PETG"));
        assert_eq!(material_in_name("Silk+").as_deref(), None);
    }

    #[test]
    fn offline_printers_use_the_library_and_skip_holders() {
        let printer = json!({ "id": "lil-panda", "feeds": [
            { "id": "ams", "name": "AMS Lite", "kind": "unit", "slots": 4 },
            { "id": "holder", "name": "Spool holder", "kind": "holder", "slots": 1 }
        ] });
        let spools = vec![
            json!({ "id": "sp-9", "reagent_id": "x", "color": "Green", "location": { "companion": "lil-panda", "feed": "ams", "slot": 2 } }),
            json!({ "id": "sp-10", "reagent_id": "x", "color": "Green", "location": { "companion": "lil-panda", "feed": "holder", "slot": 1 } }),
        ];
        let filament = |_: &str| None;
        let fid = |_: Option<&str>, _: Option<&Filament>, _: Option<&Slot>| None;
        let lanes = lanes_of(&printer, &[], &spools, &filament, &fid);
        assert_eq!(lanes.len(), 4);
        assert_eq!(lanes["lane1"]["material"], "");
        assert_eq!(lanes["lane2"]["material"], "PLA");
        assert_eq!(lanes["lane2"]["spool_id"], "sp-9");
    }
}
