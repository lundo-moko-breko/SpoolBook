//! Slicer presets (spec §6, step 3): Pull presets people made in their
//! slicers into the library as specs, and Cast specs back into any
//! Orca-family slicer. Both are opt-in per slicer (Settings, Slicers).
//!
//! Specs live in the library under `presets/<kind>/<id>.json`. What this
//! computer cast, and into which file, is logged in `casts/<device id>.json`
//! so a later scan knows its own presets and notices edits made in the slicer.
//! Before a cast writes anything, the preset folder it writes into is backed
//! up on this computer (newest 20 kept).

use std::collections::{BTreeMap, HashMap};
use std::path::PathBuf;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use spoolbook_core::library::RecordKind;
use spoolbook_core::slug::slugify;
use spoolbook_core::store::Expect;
use spoolbook_slicers as sl;
use spoolbook_slicers::kept::{Keep, Kept};
use tauri::State;

use crate::{err, slicers, AppState, CmdResult};

fn now_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

pub(crate) fn now_iso() -> String {
    spoolbook_core::library::now_rfc3339()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct CastEntry {
    at: String,
    slicer: String,
    account_key: String,
    file: String,
    hash: String,
    spec_path: String,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct CastLog {
    #[serde(default)]
    casts: Vec<CastEntry>,
}

fn log_path(state: &AppState) -> String {
    format!("casts/{}.json", state.settings.lock().unwrap().device_id)
}

fn read_log(state: &AppState) -> CastLog {
    let path = log_path(state);
    let lib = state.library.read().unwrap();
    lib.as_ref()
        .and_then(|l| l.store().read(&path).ok().flatten())
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

fn write_log(state: &AppState, log: &CastLog) -> CmdResult<()> {
    let path = log_path(state);
    let lib = state.library.read().unwrap();
    let lib = lib.as_ref().ok_or("No library folder is open.")?;
    let mut data = serde_json::to_vec_pretty(log).map_err(err)?;
    data.push(b'\n');
    lib.store().write(&path, &data, Expect::Any).map_err(err)?;
    Ok(())
}

fn record_cast(state: &AppState, e: CastEntry) -> CmdResult<()> {
    let mut log = read_log(state);
    log.casts
        .retain(|c| !(c.slicer == e.slicer && c.account_key == e.account_key && c.file == e.file));
    log.casts.push(e);
    write_log(state, &log)
}

struct Spec {
    path: String,
    version: String,
    record: Value,
}

fn specs(state: &AppState) -> CmdResult<Vec<Spec>> {
    let lib = state.library.read().unwrap();
    let Some(lib) = lib.as_ref() else {
        return Ok(Vec::new());
    };
    let (records, _) = lib.list_records(RecordKind::Preset).map_err(err)?;
    Ok(records
        .into_iter()
        .map(|r| Spec {
            path: r.path,
            version: r.version.to_string(),
            record: r.record,
        })
        .collect())
}

fn spec_at(state: &AppState, path: &str) -> CmdResult<Spec> {
    specs(state)?
        .into_iter()
        .find(|s| s.path == path)
        .ok_or_else(|| "That preset isn't in the library any more.".into())
}

fn save_spec(
    state: &AppState,
    record: Value,
    path: Option<String>,
    version: Option<String>,
) -> CmdResult<String> {
    let lib = state.library.read().unwrap();
    let lib = lib
        .as_ref()
        .ok_or("Choose a library folder first (Settings, Library).")?;
    let device = state.settings.lock().unwrap().device_id.clone();
    let (path, _) = lib
        .save_record(
            RecordKind::Preset,
            record,
            path.as_deref(),
            version,
            &device,
        )
        .map_err(err)?;
    Ok(path)
}

fn switches(state: &AppState, slicer: &str) -> crate::PresetSwitches {
    state
        .settings
        .lock()
        .unwrap()
        .slicer_presets
        .get(slicer)
        .copied()
        .unwrap_or_default()
}

fn cfg_for(slicer: &str) -> CmdResult<PathBuf> {
    slicers::config_root(slicer).ok_or_else(|| format!("{}'s presets folder isn't on this computer. Open {0} once, or set where it is in Settings, Slicers.", slicers::name_of(slicer)))
}

#[derive(Serialize)]
pub struct FoundView {
    #[serde(flatten)]
    found: sl::Found,
    /// new, imported (same as the library), changed (since it was pulled),
    /// ours (cast by SpoolBook, unchanged), edited (cast by SpoolBook, then changed in the slicer)
    status: &'static str,
    /// The library spec it belongs to, if any.
    spec_path: Option<String>,
    /// Settings that differ from that spec.
    changes: Vec<sl::Change>,
}

#[derive(Serialize)]
pub struct SlicerPresets {
    slicer: String,
    name: &'static str,
    running: bool,
    accounts: Vec<sl::Account>,
    found: Vec<FoundView>,
    skipped: usize,
    error: Option<String>,
}

fn spec_values(v: &Value) -> Map<String, Value> {
    v.get("values")
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default()
}

/// Every watched slicer's user presets, each matched to the library.
#[tauri::command]
pub fn presets_scan(state: State<'_, Arc<AppState>>) -> CmdResult<Vec<SlicerPresets>> {
    let watched: Vec<String> = state
        .settings
        .lock()
        .unwrap()
        .slicer_presets
        .iter()
        .filter(|(_, s)| s.watch)
        .map(|(k, _)| k.clone())
        .collect();
    let specs = specs(&state)?;
    let log = read_log(&state);
    let mut out = Vec::new();
    for slicer in watched {
        let name = slicers::name_of(&slicer);
        let Some(cfg) = slicers::config_root(&slicer) else {
            out.push(SlicerPresets {
                slicer,
                name,
                running: false,
                accounts: Vec::new(),
                found: Vec::new(),
                skipped: 0,
                error: Some(format!("No presets folder for {name} on this computer.")),
            });
            continue;
        };
        let (found, skipped) = sl::scan(&cfg);
        let found = found
            .into_iter()
            .map(|f| {
                let cast = log.casts.iter().find(|c| {
                    c.slicer == slicer && c.account_key == f.account_key && c.file == f.file
                });
                let pulled = specs.iter().find(|s| {
                    let src = &s.record["source"];
                    src["slicer"] == slicer.as_str()
                        && src["account_key"] == f.account_key.as_str()
                        && src["file"] == f.file.as_str()
                });
                let (status, spec) = match (cast, pulled) {
                    (Some(c), _) => (
                        if c.hash == f.hash { "ours" } else { "edited" },
                        specs.iter().find(|s| s.path == c.spec_path),
                    ),
                    (None, Some(s)) => (
                        if s.record["source"]["hash"] == f.hash.as_str() {
                            "imported"
                        } else {
                            "changed"
                        },
                        Some(s),
                    ),
                    (None, None) => ("new", None),
                };
                let changes = match spec {
                    Some(s) if status == "edited" || status == "changed" => {
                        sl::diff(&spec_values(&s.record), &f.values)
                    }
                    _ => Vec::new(),
                };
                FoundView {
                    status,
                    spec_path: spec.map(|s| s.path.clone()),
                    changes,
                    found: f,
                }
            })
            .collect();
        out.push(SlicerPresets {
            running: slicers::is_running(&slicer),
            accounts: sl::accounts(&cfg),
            slicer,
            name,
            found,
            skipped: skipped.len(),
            error: None,
        });
    }
    Ok(out)
}

fn unique_id(state: &AppState, kind: &str, name: &str) -> CmdResult<String> {
    let base = {
        let s = slugify(name);
        if s.is_empty() {
            "preset".to_string()
        } else {
            s
        }
    };
    let taken: Vec<String> = specs(state)?
        .into_iter()
        .filter(|s| s.record["kind"] == kind)
        .filter_map(|s| s.record["id"].as_str().map(str::to_string))
        .collect();
    let mut id = base.clone();
    let mut n = 2;
    while taken.contains(&id) {
        id = format!("{base}-{n}");
        n += 1;
    }
    Ok(id)
}

/// Pulls a preset from a slicer into the library: a new spec, or an update to
/// the one it came from (or was cast from), with the change kept in its history.
#[tauri::command]
pub fn preset_pull(
    state: State<'_, Arc<AppState>>,
    slicer: String,
    account: String,
    kind: String,
    file: String,
    spec_path: Option<String>,
) -> CmdResult<String> {
    if !switches(&state, &slicer).watch {
        return Err(format!(
            "Turn on Watch presets for {} first (Settings, Slicers).",
            slicers::name_of(&slicer)
        ));
    }
    let cfg = cfg_for(&slicer)?;
    let f = sl::read_user_preset(&cfg, &account, &kind, &file)?;
    let source = json!({
        "slicer": slicer,
        "account_key": f.account_key,
        "file": f.file,
        "hash": f.hash,
        "updated": f.updated,
    });
    let path = match spec_path {
        Some(p) => {
            let old = spec_at(&state, &p)?;
            let changes = sl::diff(&spec_values(&old.record), &f.values);
            let mut rec = old.record.clone();
            rec["values"] = Value::Object(f.values.clone());
            if let Some(b) = &f.inherits {
                rec["base"] = json!(b);
            }
            // A preset cast from here keeps its own source; a pulled one follows the file.
            if rec["source"]["slicer"] == slicer.as_str()
                && rec["source"]["file"] == f.file.as_str()
                || rec.get("source").map(Value::is_null).unwrap_or(true)
            {
                rec["source"] = source;
            }
            let entry = json!({ "at": now_iso(), "slicer": slicer, "note": format!("Brought back from {}", slicers::name_of(&slicer)), "changes": changes });
            match rec.get_mut("history").and_then(Value::as_array_mut) {
                Some(h) => h.push(entry),
                None => rec["history"] = json!([entry]),
            }
            let saved = save_spec(&state, rec, Some(p.clone()), Some(old.version))?;
            // The spec matches the file again.
            let log = read_log(&state);
            if let Some(c) = log
                .casts
                .iter()
                .find(|c| c.slicer == slicer && c.account_key == f.account_key && c.file == f.file)
            {
                let mut c = c.clone();
                c.hash = f.hash.clone();
                record_cast(&state, c)?;
            }
            saved
        }
        None => {
            let id = unique_id(&state, &kind, &f.name)?;
            let rec = json!({
                "id": id,
                "kind": kind,
                "name": f.name,
                "base": f.inherits,
                "values": f.values,
                "source": source,
                "history": [{ "at": now_iso(), "slicer": slicer, "note": format!("Pulled from {}", slicers::name_of(&slicer)), "changes": [] }],
            });
            save_spec(&state, rec, None, None)?
        }
    };
    Ok(path)
}

/// A slicer's user preset folders (signed out, and each signed-in account),
/// the one used most recently first.
#[tauri::command]
pub fn slicer_accounts(slicer: String) -> CmdResult<Vec<sl::Account>> {
    Ok(sl::accounts(&cfg_for(&slicer)?))
}

/// The presets a slicer has of one kind, to build on.
#[tauri::command]
pub fn slicer_bases(
    state: State<'_, Arc<AppState>>,
    slicer: String,
    kind: String,
    account: Option<String>,
) -> CmdResult<Vec<sl::BaseName>> {
    Ok(index(&state, &slicer, account.as_deref())?.names(&kind))
}

type IndexCache = Mutex<HashMap<String, (Instant, Arc<sl::Index>)>>;

/// A slicer's preset index, kept for a couple of minutes: building one reads
/// every bundled preset (thousands of small files).
pub(crate) fn index(state: &AppState, slicer: &str, account: Option<&str>) -> CmdResult<Arc<sl::Index>> {
    static CACHE: OnceLock<IndexCache> = OnceLock::new();
    let key = format!("{slicer}/{}", account.unwrap_or(""));
    let cache = CACHE.get_or_init(Default::default);
    if let Some((at, ix)) = cache.lock().unwrap().get(&key) {
        if at.elapsed() < Duration::from_secs(120) {
            return Ok(ix.clone());
        }
    }
    let cfg = cfg_for(slicer)?;
    let bundle = slicers::bundle_profiles(state, slicer);
    let ix = Arc::new(sl::Index::build_with(&cfg, account, bundle.as_deref()));
    cache.lock().unwrap().insert(key, (Instant::now(), ix.clone()));
    Ok(ix)
}

#[derive(Serialize)]
pub struct Standards {
    slicer: String,
    name: &'static str,
    /// The slicer's printer presets, for filtering and pairing.
    printers: Vec<String>,
    presets: Vec<sl::Standard>,
}

/// A slicer's built-in presets of one kind ("standards"), read where the
/// slicer keeps them. Nothing is copied into the library.
#[tauri::command]
pub fn slicer_standards(state: State<'_, Arc<AppState>>, slicer: String, kind: String) -> CmdResult<Standards> {
    standards_now(&state, slicer, kind)
}

fn standards_now(state: &AppState, slicer: String, kind: String) -> CmdResult<Standards> {
    let ix = index(state, &slicer, None)?;
    let printers = ix.standards("machine").into_iter().map(|s| s.name).collect();
    Ok(Standards { name: slicers::name_of(&slicer), presets: ix.standards(&kind), printers, slicer })
}

/// The standard in `to_slicer` that does the same job on `printer` as
/// `name` does in `from_slicer`: same layer height and quality for a process,
/// same brand and type for a filament.
#[tauri::command]
pub fn standard_pair(state: State<'_, Arc<AppState>>, from_slicer: String, kind: String, name: String, to_slicer: String, printer: String) -> CmdResult<Option<String>> {
    pair_now(&state, from_slicer, kind, name, to_slicer, printer)
}

fn pair_now(state: &AppState, from_slicer: String, kind: String, name: String, to_slicer: String, printer: String) -> CmdResult<Option<String>> {
    let from = index(state, &from_slicer, None)?.standard(&kind, &name).ok_or_else(|| format!("{} has no preset called {name}.", slicers::name_of(&from_slicer)))?;
    Ok(index(state, &to_slicer, None)?.pair(&from, &printer))
}

#[derive(Serialize)]
pub struct CastView {
    #[serde(flatten)]
    plan: sl::CastPlan,
    /// A preset with this name is there and SpoolBook didn't write it.
    foreign: bool,
    running: bool,
    slicer_name: &'static str,
    /// The base this slicer would use when none was picked.
    suggested_base: Option<String>,
}

fn plan(
    state: &AppState,
    path: &str,
    slicer: &str,
    account: &str,
    name: &str,
    base: Option<String>,
) -> CmdResult<(Spec, CastView)> {
    if !switches(state, slicer).cast {
        return Err(format!(
            "Turn on Cast to slicer for {} first (Settings, Slicers).",
            slicers::name_of(slicer)
        ));
    }
    let cfg = cfg_for(slicer)?;
    let spec = spec_at(state, path)?;
    let kind = spec.record["kind"]
        .as_str()
        .unwrap_or("filament")
        .to_string();
    let wanted = spec.record["base"].as_str().map(str::to_string);
    let ix = index(state, slicer, Some(account))?;
    let suggested_base = wanted.as_deref().and_then(|w| ix.best_base(&kind, w));
    let base = base
        .filter(|b| !b.trim().is_empty())
        .or_else(|| suggested_base.clone());
    let bundle = slicers::bundle_profiles(state, slicer);
    let p = sl::plan_cast(
        &cfg,
        bundle.as_deref(),
        account,
        &kind,
        name,
        base.as_deref(),
        &spec_values(&spec.record),
        now_secs(),
    )?;
    let key = sl::account_key(account);
    let ours = read_log(state)
        .casts
        .iter()
        .any(|c| c.slicer == slicer && c.account_key == key && c.file == p.file);
    let foreign = p.exists && !ours;
    Ok((
        spec,
        CastView {
            foreign,
            running: slicers::is_running(slicer),
            slicer_name: slicers::name_of(slicer),
            suggested_base,
            plan: p,
        },
    ))
}

/// What casting a spec into a slicer would do, before anything is written.
#[tauri::command]
pub fn preset_cast_plan(
    state: State<'_, Arc<AppState>>,
    path: String,
    slicer: String,
    account: String,
    name: String,
    base: Option<String>,
) -> CmdResult<CastView> {
    Ok(plan(&state, &path, &slicer, &account, &name, base)?.1)
}

#[derive(Serialize)]
pub struct CastDone {
    file: String,
    running: bool,
    backup: String,
}

/// Casts a spec into a slicer: backs up the folder, writes the preset and its
/// `.info`, and logs it. A preset SpoolBook didn't write is only replaced when
/// `replace` says so.
#[tauri::command]
pub fn preset_cast(
    state: State<'_, Arc<AppState>>,
    path: String,
    slicer: String,
    account: String,
    name: String,
    base: Option<String>,
    replace: bool,
) -> CmdResult<CastDone> {
    let (spec, view) = plan(&state, &path, &slicer, &account, &name, base)?;
    if view.foreign && !replace {
        return Err(format!("{} already has a preset called {}, and SpoolBook didn't make it. Choose another name, or replace it.", view.slicer_name, view.plan.name));
    }
    let cfg = cfg_for(&slicer)?;
    let backups = state
        .settings_path
        .parent()
        .map(|p| {
            p.join("slicer-backups")
                .join(&slicer)
                .join(sl::account_key(&account))
        })
        .ok_or("No settings folder")?;
    let backup = sl::backup(&cfg, &account, &view.plan.kind, &backups, now_secs(), 20)?;
    sl::write_cast(&view.plan)?;
    record_cast(
        &state,
        CastEntry {
            at: now_iso(),
            slicer: slicer.clone(),
            account_key: sl::account_key(&account),
            file: view.plan.file.clone(),
            hash: view.plan.hash(),
            spec_path: spec.path.clone(),
        },
    )?;
    Ok(CastDone {
        file: view.plan.file.clone(),
        running: view.running,
        backup: backup.display().to_string(),
    })
}

// ---- your filaments as presets ------------------------------------------------

#[derive(Deserialize, Clone)]
pub struct FilamentIn {
    reagent_id: String,
    facts: sl::FilamentFacts,
    /// A preset picked by hand to build on, instead of the one SpoolBook finds.
    #[serde(default)]
    base: Option<String>,
    /// Your own settings for this filament (Orca's string form), applied last.
    #[serde(default)]
    overrides: Map<String, Value>,
    /// A saved variant's name ("Fast"); empty for the main one.
    #[serde(default)]
    variant: String,
    /// The tuning style it starts from (sl::STYLES); empty for Balanced.
    #[serde(default)]
    style: String,
    /// For a variant that follows the main preset: the main one's changes,
    /// applied under the variant's own.
    #[serde(default)]
    inherited: Map<String, Value>,
    /// Calibrated values for this printer, filament and nozzle (Attunement),
    /// applied over the style and under your changes.
    #[serde(default)]
    attuned: Option<sl::Attuned>,
    /// Cast with the filament's color. Off by default: one preset serves every
    /// color of the line (projects carry each spool's color themselves).
    #[serde(default)]
    keep_color: bool,
}

/// The brand's own preset, borrowed from a slicer.
#[derive(Serialize, Clone)]
pub struct Donor {
    slicer: String,
    slicer_name: &'static str,
    preset: String,
}

#[derive(Serialize)]
pub struct FilamentRow {
    reagent_id: String,
    variant: String,
    style: String,
    name: String,
    file: String,
    base: Option<String>,
    /// brand, generic or type (found by SpoolBook), related (a close
    /// material's preset), material (another material's, with this one's
    /// typical settings on top), picked (by hand), or none.
    how: &'static str,
    /// new (not cast yet), current, outdated (SpoolBook knows more now),
    /// edited (changed in the slicer since the cast), foreign (a preset with
    /// this name that SpoolBook didn't make), or none (nothing to build on).
    state: &'static str,
    unknown_keys: Vec<String>,
    /// Where the brand's values came from, when the base isn't the brand's own.
    donor: Option<Donor>,
    /// Every setting SpoolBook sets over the base, and where each came from:
    /// brand (the brand's preset), library (your filament data), style (the
    /// tuning style), attuned (your calibration), main (the main preset's
    /// changes, for a variant) or yours.
    values: Map<String, Value>,
    sources: BTreeMap<String, &'static str>,
    /// When edited: each setting where the slicer's copy (before) differs from what SpoolBook would cast (after).
    slicer_changes: Vec<sl::Change>,
}

struct Planned {
    row: FilamentRow,
    plan: Option<sl::CastPlan>,
}

fn plan_filaments(state: &AppState, slicer: &str, account: &str, printer: &str, filaments: &[FilamentIn]) -> CmdResult<Vec<Planned>> {
    let cfg = cfg_for(slicer)?;
    let ix = index(state, slicer, Some(account))?;
    let key = sl::account_key(account);
    let log = read_log(state);
    let now = now_secs();
    let mut out = Vec::new();
    for f in filaments {
        let name = sl::filament_preset_name(&f.facts, &f.variant, printer);
        let file = sl::file_name_for(&name);
        let (base, how) = match f.base.as_deref().filter(|b| !b.trim().is_empty()) {
            Some(b) => (Some(b.to_string()), "picked"),
            None => match ix.match_filament(&f.facts.brand, &f.facts.name, &f.facts.material, printer) {
                Some((b, how)) => (Some(b), how),
                None => (None, "none"),
            },
        };
        let Some(base_name) = base.clone() else {
            out.push(Planned {
                row: FilamentRow { reagent_id: f.reagent_id.clone(), variant: f.variant.clone(), style: f.style.clone(), name, file, base: None, how, state: "none", unknown_keys: Vec::new(), donor: None, values: Map::new(), sources: BTreeMap::new(), slicer_changes: Vec::new() },
                plan: None,
            });
            continue;
        };
        // Layers, later ones win: the brand's own preset (from any slicer,
        // when the base isn't already it), your library's data, the tuning
        // style, your overrides.
        let mut values = Map::new();
        let mut sources = BTreeMap::new();
        // Built on another material's preset: that material's typical
        // settings, under everything else.
        if matches!(how, "related" | "material") {
            for (k, v) in sl::material_defaults(&f.facts.material) {
                sources.insert(k.clone(), "material");
                values.insert(k, v);
            }
        }
        let donor = if how == "brand" { None } else { donor_for(state, slicer, &f.facts) };
        if let Some(d) = &donor {
            for (k, v) in index(state, &d.slicer, None)?.filament_settings(&d.preset) {
                sources.insert(k.clone(), "brand");
                values.insert(k, v);
            }
        }
        // On the slicer's own preset for this filament, a copy of another slicer's values adds nothing but drift.
        let facts = if how == "brand" && f.facts.from_slicer { f.facts.without_print_values() } else { f.facts.clone() };
        for (k, v) in sl::filament_values(&facts, printer) {
            if k != "compatible_printers" {
                sources.insert(k.clone(), "library");
            }
            values.insert(k, v);
        }
        // The tuning style works from what the slicer would end up with so far.
        if !f.style.is_empty() {
            let mut current = ix.resolve("filament", &base_name).unwrap_or_default();
            current.extend(values.clone());
            for (k, v) in sl::style_values(&f.style, &current, &f.facts.material) {
                sources.insert(k.clone(), "style");
                values.insert(k, v);
            }
        }
        if let Some(a) = &f.attuned {
            for (k, v) in sl::attuned_values(a) {
                sources.insert(k.clone(), "attuned");
                values.insert(k, v);
            }
        }
        for (k, v) in &f.inherited {
            if !v.is_null() {
                sources.insert(k.clone(), "main");
                values.insert(k.clone(), v.clone());
            }
        }
        for (k, v) in &f.overrides {
            if !v.is_null() {
                sources.insert(k.clone(), "yours");
                values.insert(k.clone(), v.clone());
            }
        }
        let mut cast_values = values.clone();
        if !f.keep_color {
            cast_values.remove("default_filament_colour");
        }
        let plan = sl::plan_cast_with(&ix, &cfg, account, "filament", &name, Some(&base_name), &cast_values, now)?;
        let logged = log.casts.iter().find(|c| c.slicer == slicer && c.account_key == key && c.file == plan.file);
        let on_disk = if plan.exists { sl::read_user_preset(&cfg, account, "filament", &plan.file).ok() } else { None };
        let state_ = match (&on_disk, logged) {
            (None, _) => "new",
            (Some(_), None) => "foreign",
            (Some(d), Some(c)) if d.hash != c.hash => "edited",
            (Some(d), Some(_)) if sl::diff(&d.values, &settings_without_meta(&plan)).is_empty() => "current",
            _ => "outdated",
        };
        let slicer_changes = slicer_changes(state_, on_disk.as_ref(), &plan);
        out.push(Planned {
            row: FilamentRow { reagent_id: f.reagent_id.clone(), variant: f.variant.clone(), style: f.style.clone(), name, file: plan.file.clone(), base, how, state: state_, unknown_keys: plan.unknown_keys.clone(), donor, values, sources, slicer_changes },
            plan: Some(plan),
        });
    }
    Ok(out)
}

/// The brand's own preset for a filament in another Orca-family slicer on
/// this computer, for when the target slicer has none.
fn donor_for(state: &AppState, target: &str, f: &sl::FilamentFacts) -> Option<Donor> {
    for id in slicers::orca_ids() {
        if id == target || slicers::config_root(id).is_none() {
            continue;
        }
        let Ok(ix) = index(state, id, None) else { continue };
        if let Some(preset) = ix.brand_preset(&f.brand, &f.name, &f.material) {
            return Some(Donor { slicer: id.to_string(), slicer_name: slicers::name_of(id), preset });
        }
    }
    None
}

#[derive(Serialize)]
pub struct FilamentDetail {
    row: FilamentRow,
    /// The base preset with its whole chain applied: what the slicer would
    /// use for every setting SpoolBook doesn't set.
    base_values: Map<String, Value>,
}

/// One filament's preset on one printer, in full, for the editor.
#[tauri::command]
pub fn filament_preset_detail(state: State<'_, Arc<AppState>>, slicer: String, account: String, printer: String, filament: FilamentIn) -> CmdResult<FilamentDetail> {
    let row = plan_filaments(&state, &slicer, &account, &printer, std::slice::from_ref(&filament))?.into_iter().next().ok_or("Nothing planned")?.row;
    let base_values = match &row.base {
        Some(b) => index(&state, &slicer, Some(&account))?.resolve("filament", b).unwrap_or_default(),
        None => Map::new(),
    };
    Ok(FilamentDetail { row, base_values })
}

/// For a preset changed in the slicer: what differs between the slicer's copy and SpoolBook's.
fn slicer_changes(state: &str, on_disk: Option<&sl::Found>, plan: &sl::CastPlan) -> Vec<sl::Change> {
    match on_disk {
        Some(d) if state == "edited" => sl::diff(&d.values, &settings_without_meta(plan)),
        _ => Vec::new(),
    }
}

fn settings_without_meta(plan: &sl::CastPlan) -> Map<String, Value> {
    serde_json::from_slice::<Map<String, Value>>(&plan.json).map(|m| sl::settings_of(&m)).unwrap_or_default()
}

/// For each of your filaments: the preset SpoolBook would cast for it on
/// `printer` (a printer preset name in that slicer), what it's built on, and
/// whether it's already there.
#[tauri::command]
pub fn filament_presets(state: State<'_, Arc<AppState>>, slicer: String, account: String, printer: String, filaments: Vec<FilamentIn>) -> CmdResult<Vec<FilamentRow>> {
    Ok(plan_filaments(&state, &slicer, &account, &printer, &filaments)?.into_iter().map(|p| p.row).collect())
}

#[derive(Serialize)]
pub struct FilamentCastDone {
    cast: usize,
    /// Left alone: changed in the slicer, made by someone else, or nothing to build on.
    skipped: Vec<String>,
    running: bool,
    backup: Option<String>,
}

/// Casts a preset for each filament that's new or out of date. Presets
/// changed in the slicer are left alone unless `overwrite`; ones SpoolBook
/// didn't make always are.
#[tauri::command]
pub fn filament_presets_cast(state: State<'_, Arc<AppState>>, slicer: String, account: String, printer: String, filaments: Vec<FilamentIn>, overwrite: Option<bool>) -> CmdResult<FilamentCastDone> {
    if !switches(&state, &slicer).cast {
        return Err(format!("Turn on Cast to slicer for {} first (Settings, Slicers).", slicers::name_of(&slicer)));
    }
    // Overwrite: presets changed in the slicer get SpoolBook's version too (after the backup).
    let overwrite = overwrite.unwrap_or(false);
    let planned = plan_filaments(&state, &slicer, &account, &printer, &filaments)?;
    let todo: Vec<&Planned> = planned.iter().filter(|p| matches!(p.row.state, "new" | "outdated") || (overwrite && p.row.state == "edited")).collect();
    let skipped = planned.iter().filter(|p| matches!(p.row.state, "foreign" | "none") || (!overwrite && p.row.state == "edited")).map(|p| p.row.name.clone()).collect();
    let mut backup = None;
    if !todo.is_empty() {
        let cfg = cfg_for(&slicer)?;
        let dir = state.settings_path.parent().map(|p| p.join("slicer-backups").join(&slicer).join(sl::account_key(&account))).ok_or("No settings folder")?;
        backup = Some(sl::backup(&cfg, &account, "filament", &dir, now_secs(), 20)?.display().to_string());
    }
    let mut log = read_log(&state);
    let key = sl::account_key(&account);
    for p in &todo {
        let plan = p.plan.as_ref().expect("planned");
        sl::write_cast(plan)?;
        log.casts.retain(|c| !(c.slicer == slicer && c.account_key == key && c.file == plan.file));
        log.casts.push(CastEntry { at: now_iso(), slicer: slicer.clone(), account_key: key.clone(), file: plan.file.clone(), hash: plan.hash(), spec_path: format!("reagent:{}", p.row.reagent_id) });
    }
    if !todo.is_empty() {
        write_log(&state, &log)?;
    }
    Ok(FilamentCastDone { cast: todo.len(), skipped, running: slicers::is_running(&slicer), backup })
}

// ---- process recipes ---------------------------------------------------------

/// A process recipe (a goal plus a few settings, from the library) as it
/// goes to one printer: its own settings with that printer's tuning on top.
#[derive(Deserialize)]
pub struct RecipeIn {
    id: String,
    name: String,
    #[serde(default)]
    values: Map<String, Value>,
    /// A recipe from the Enchantments lab: built on the printer's own
    /// process at this layer height instead of its default process.
    #[serde(default)]
    layer: Option<f64>,
    /// The exact preset name (Print setup's process name) instead of "SB · <name> @<printer>".
    #[serde(default)]
    full_name: Option<String>,
    /// The process to build on (Print setup's pick) instead of the printer's default.
    #[serde(default)]
    base: Option<String>,
    /// Print setup with an existing project: its own settings go on the base first.
    #[serde(default)]
    from_file: Option<FromFile>,
}

/// An existing project whose own process settings are kept.
#[derive(Deserialize)]
pub struct FromFile {
    path: String,
    #[serde(default)]
    keep: Option<Keep>,
    #[serde(default)]
    remap: Vec<usize>,
    #[serde(default)]
    picks: Picks,
}

/// Compare's picks: which side a setting comes from, over everything else.
pub type Picks = BTreeMap<String, Side>;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Side {
    /// The project being fitted.
    File,
    /// The printer's own process.
    Printer,
}

/// A process being fitted to a printer: the printer's own (`base`, named
/// `process`), and where the project's filaments go.
struct Fit<'a> {
    slicer: &'a str,
    process: &'a str,
    base: &'a Map<String, Value>,
    machine: &'a Map<String, Value>,
    remap: &'a [usize],
}

impl Fit<'_> {
    /// The project's own process settings, to go over the printer's.
    fn kept(&self, original: &[u8], keep: Keep) -> CmdResult<Kept> {
        let cfg = sl::project::project_settings(original).ok_or("That project has no slicer settings to keep.")?;
        // The slicer's own process, unchanged: it's named in the project, not copied.
        let plain = sl::kept::process_changes(&cfg).is_some_and(|c| c.is_empty()) && cfg.get("print_settings_id").and_then(Value::as_str) == Some(self.process);
        if plain {
            return Ok(Kept::default());
        }
        let mut kept = sl::kept::kept_process(&cfg, keep, self.base, self.machine, self.remap);
        sl::kept::for_slicer(&mut kept.values, self.slicer);
        Ok(kept)
    }

    /// Puts each picked setting on its side's value.
    fn pick(&self, original: &[u8], picks: &Picks, to: &mut Map<String, Value>) -> CmdResult<()> {
        if picks.is_empty() {
            return Ok(());
        }
        let cfg = sl::project::project_settings(original).ok_or("That project has no slicer settings to keep.")?;
        let mut file = sl::kept::kept_process(&cfg, Keep::All, self.base, self.machine, self.remap).values;
        sl::kept::for_slicer(&mut file, self.slicer);
        for (k, side) in picks {
            let (from, own) = match side {
                Side::File => (&file, false),
                Side::Printer => (self.base, true),
            };
            match from.get(k) {
                Some(v) => {
                    to.insert(k.clone(), v.clone());
                }
                // Not in the printer's process: the slicer's default.
                None if own => {
                    to.remove(k);
                }
                None => {}
            }
        }
        Ok(())
    }

    /// The process as the project gets it, and what to tell the user: the
    /// project's own settings first, enchantments over those in order (later
    /// ones win), then Compare's picks, then settings that need each other.
    fn apply(&self, original: Option<&[u8]>, keep: Option<Keep>, recipes: &[RecipeIn], picks: &Picks) -> CmdResult<(Map<String, Value>, Vec<String>)> {
        let mut out = self.base.clone();
        let mut notes = Vec::new();
        if let (Some(keep), Some(orig)) = (keep, original) {
            let kept = self.kept(orig, keep)?;
            out.extend(kept.values);
            notes = kept.notes;
        }
        let under = out.clone();
        for r in recipes {
            for (k, v) in &r.values {
                if v.is_null() || v.as_str().is_some_and(|t| t.trim().is_empty()) {
                    continue;
                }
                if let Some(x) = sl::recipe_value(v, under.get(k)) {
                    out.insert(k.clone(), x);
                }
            }
        }
        if let Some(orig) = original {
            self.pick(orig, picks, &mut out)?;
        }
        let mut warnings = setting_rules(&mut out);
        warnings.extend(notes);
        Ok((out, warnings))
    }
}

/// `project_compare`'s arguments: what Print setup would open, without writing it.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompareIn {
    slicer: String,
    account: String,
    printer: String,
    process: String,
    pub(crate) source: String,
    #[serde(default)]
    recipes: Vec<RecipeIn>,
    #[serde(default)]
    remap: Vec<usize>,
    #[serde(default)]
    keep: Option<Keep>,
    #[serde(default)]
    picks: Picks,
}

#[derive(Serialize)]
pub struct CompareOut {
    rows: Vec<sl::kept::CompareRow>,
    notes: Vec<String>,
}

/// The project's own settings beside the printer's process and what the new
/// project would get. Writes nothing.
#[tauri::command]
pub fn slicer_compare_project(state: State<'_, Arc<AppState>>, args: CompareIn) -> CmdResult<CompareOut> {
    compare_now(&state, args)
}

fn compare_now(state: &AppState, a: CompareIn) -> CmdResult<CompareOut> {
    let original = std::fs::read(&a.source).map_err(|e| format!("Couldn't open {}: {e}", a.source))?;
    let cfg = sl::project::project_settings(&original).ok_or("That project has no slicer settings to compare.")?;
    let ix = index(state, &a.slicer, Some(&a.account))?;
    let machine = ix.resolve("machine", &a.printer).ok_or_else(|| format!("{} has no printer preset called “{}”.", slicers::name_of(&a.slicer), a.printer))?;
    let base = ix.resolve("process", &a.process).ok_or_else(|| format!("{} has no process preset called “{}”.", slicers::name_of(&a.slicer), a.process))?;
    let fit = Fit { slicer: &a.slicer, process: &a.process, base: &base, machine: &machine, remap: &a.remap };
    let (result, notes) = fit.apply(Some(&original), a.keep, &a.recipes, &a.picks)?;
    let mut file = sl::kept::kept_process(&cfg, Keep::All, &base, &machine, &a.remap).values;
    sl::kept::for_slicer(&mut file, &a.slicer);
    let touched: Vec<&str> = a.recipes.iter().flat_map(|r| r.values.keys().map(String::as_str)).chain(a.picks.keys().map(String::as_str)).collect();
    Ok(CompareOut { rows: sl::kept::compare(&cfg, &file, &base, &result, &touched), notes })
}

#[derive(Serialize)]
pub struct RecipeRow {
    id: String,
    name: String,
    file: String,
    /// The printer's own default process, which the recipe builds on.
    base: Option<String>,
    /// As for filaments: new, current, outdated, edited, foreign, or none.
    state: &'static str,
    /// Settings this slicer's base doesn't list (it may not have them).
    unknown_keys: Vec<String>,
    /// Scaled settings ("*0.7") with no number in the base to scale: left out.
    left_out: Vec<String>,
    /// What's cast over the base, in the slicer's own shapes.
    values: Map<String, Value>,
    /// When edited: the slicer's copy (before) against SpoolBook's (after).
    slicer_changes: Vec<sl::Change>,
}

struct PlannedRecipe {
    row: RecipeRow,
    plan: Option<sl::CastPlan>,
}

fn plan_recipes(state: &AppState, slicer: &str, account: &str, printer: &str, recipes: &[RecipeIn]) -> CmdResult<Vec<PlannedRecipe>> {
    let cfg = cfg_for(slicer)?;
    let ix = index(state, slicer, Some(account))?;
    let key = sl::account_key(account);
    let log = read_log(state);
    let now = now_secs();
    let default_base = ix
        .resolve("machine", printer)
        .and_then(|m| m.get("default_print_profile").and_then(Value::as_str).map(str::to_string))
        .filter(|b| !b.trim().is_empty() && ix.has("process", b));
    let mut out = Vec::new();
    for r in recipes {
        let name = r.full_name.clone().filter(|n| !n.trim().is_empty()).unwrap_or_else(|| format!("SB · {} @{printer}", r.name.trim()));
        // A layer height picks the printer's own process at that height; with
        // none there, the default process with the layer height set over it.
        let at_layer = r.layer.and_then(|l| ix.process_at_layer(printer, l));
        let base = r.base.clone().filter(|b| ix.has("process", b)).or_else(|| at_layer.clone()).or_else(|| default_base.clone());
        let mut current = base.as_deref().and_then(|b| ix.resolve("process", b)).unwrap_or_default();
        let Some(base_name) = base else {
            out.push(PlannedRecipe {
                row: RecipeRow { id: r.id.clone(), file: sl::file_name_for(&name), name, base: None, state: "none", unknown_keys: Vec::new(), left_out: Vec::new(), values: Map::new(), slicer_changes: Vec::new() },
                plan: None,
            });
            continue;
        };
        let own = current.clone();
        let mut values = Map::new();
        let mut picked = None;
        if let Some(f) = &r.from_file {
            let original = std::fs::read(&f.path).map_err(|e| format!("Couldn't open {}: {e}", f.path))?;
            let machine = ix.resolve("machine", printer).unwrap_or_default();
            let fit = Fit { slicer: &slicer, process: &base_name, base: &current, machine: &machine, remap: &f.remap };
            if let Some(keep) = f.keep {
                values = fit.kept(&original, keep)?.values;
            }
            picked = Some((original, machine));
            current.extend(values.clone());
        }
        let mut left_out = Vec::new();
        for (k, v) in &r.values {
            if v.is_null() || v.as_str().is_some_and(|t| t.trim().is_empty()) {
                continue;
            }
            match sl::recipe_value(v, current.get(k)) {
                Some(x) => {
                    values.insert(k.clone(), x);
                }
                None => left_out.push(k.clone()),
            }
        }
        if let (Some(l), None) = (r.layer, &at_layer) {
            values.entry("layer_height".to_string()).or_insert_with(|| Value::String(format!("{l}")));
        }
        // Compare's picks go over everything else, as on open.
        if let (Some(f), Some((original, machine))) = (&r.from_file, &picked) {
            let fit = Fit { slicer: &slicer, process: &base_name, base: &own, machine, remap: &f.remap };
            fit.pick(original, &f.picks, &mut values)?;
        }
        // Settings that need each other, as on open, so the cast matches the project.
        let mut merged = own.clone();
        merged.extend(values.clone());
        if !setting_rules(&mut merged).is_empty() {
            for (k, v) in merged {
                if own.get(&k) != Some(&v) && !values.contains_key(&k) {
                    values.insert(k, v);
                }
            }
        }
        values.insert("compatible_printers".into(), Value::Array(vec![Value::String(printer.to_string())]));
        let plan = sl::plan_cast_with(&ix, &cfg, account, "process", &name, Some(&base_name), &values, now)?;
        let logged = log.casts.iter().find(|c| c.slicer == slicer && c.account_key == key && c.file == plan.file);
        let on_disk = if plan.exists { sl::read_user_preset(&cfg, account, "process", &plan.file).ok() } else { None };
        let state_ = match (&on_disk, logged) {
            (None, _) => "new",
            (Some(_), None) => "foreign",
            (Some(d), Some(c)) if d.hash != c.hash => "edited",
            (Some(d), Some(_)) if sl::diff(&d.values, &settings_without_meta(&plan)).is_empty() => "current",
            _ => "outdated",
        };
        values.remove("compatible_printers");
        let slicer_changes = slicer_changes(state_, on_disk.as_ref(), &plan);
        out.push(PlannedRecipe {
            row: RecipeRow { id: r.id.clone(), name, file: plan.file.clone(), base: Some(base_name), state: state_, unknown_keys: plan.unknown_keys.clone(), left_out, values, slicer_changes },
            plan: Some(plan),
        });
    }
    Ok(out)
}

/// Each recipe as an "SB ·" process preset on `printer` (a printer preset
/// name in that slicer), built on that printer's default process.
#[tauri::command]
pub fn recipe_presets(state: State<'_, Arc<AppState>>, slicer: String, account: String, printer: String, recipes: Vec<RecipeIn>) -> CmdResult<Vec<RecipeRow>> {
    Ok(plan_recipes(&state, &slicer, &account, &printer, &recipes)?.into_iter().map(|p| p.row).collect())
}

/// Casts each recipe that's new or out of date on `printer`. Presets changed
/// in the slicer are left alone unless `overwrite`; ones SpoolBook didn't make always are.
#[tauri::command]
pub fn recipe_presets_cast(state: State<'_, Arc<AppState>>, slicer: String, account: String, printer: String, recipes: Vec<RecipeIn>, overwrite: Option<bool>) -> CmdResult<FilamentCastDone> {
    if !switches(&state, &slicer).cast {
        return Err(format!("Turn on Cast to slicer for {} first (Settings, Slicers).", slicers::name_of(&slicer)));
    }
    let overwrite = overwrite.unwrap_or(false);
    let planned = plan_recipes(&state, &slicer, &account, &printer, &recipes)?;
    let todo: Vec<&PlannedRecipe> = planned.iter().filter(|p| matches!(p.row.state, "new" | "outdated") || (overwrite && p.row.state == "edited")).collect();
    let skipped = planned.iter().filter(|p| matches!(p.row.state, "foreign" | "none") || (!overwrite && p.row.state == "edited")).map(|p| p.row.name.clone()).collect();
    let mut backup = None;
    if !todo.is_empty() {
        let cfg = cfg_for(&slicer)?;
        let dir = state.settings_path.parent().map(|p| p.join("slicer-backups").join(&slicer).join(sl::account_key(&account)).join("process")).ok_or("No settings folder")?;
        backup = Some(sl::backup(&cfg, &account, "process", &dir, now_secs(), 20)?.display().to_string());
    }
    let mut log = read_log(&state);
    let key = sl::account_key(&account);
    for p in &todo {
        let plan = p.plan.as_ref().expect("planned");
        sl::write_cast(plan)?;
        log.casts.retain(|c| !(c.slicer == slicer && c.account_key == key && c.file == plan.file));
        log.casts.push(CastEntry { at: now_iso(), slicer: slicer.clone(), account_key: key.clone(), file: plan.file.clone(), hash: plan.hash(), spec_path: format!("recipe:{}", p.row.id) });
    }
    if !todo.is_empty() {
        write_log(&state, &log)?;
    }
    Ok(FilamentCastDone { cast: todo.len(), skipped, running: slicers::is_running(&slicer), backup })
}

/// One loaded slot for a starter project: the filament as the preset views
/// build it, and the spool's color.
#[derive(Deserialize)]
pub struct StarterSlot {
    /// None: an empty slot, kept as a generic filament so the numbers match the printer's slots.
    #[serde(default)]
    filament: Option<FilamentIn>,
    color: String,
}

#[derive(Serialize)]
pub struct StarterDone {
    /// Where the project was written.
    file: String,
    /// Filaments left out: nothing in the slicer to build their preset on.
    skipped: Vec<String>,
    /// Transmogrify: what didn't carry over cleanly (an object bigger than the bed…).
    #[serde(skip_serializing_if = "Vec::is_empty")]
    warnings: Vec<String>,
}

/// What an existing project holds (Transmogrify, spec §6): its printer,
/// process, filament slots, objects and plates.
#[tauri::command]
pub fn project_read(path: String) -> CmdResult<ProjectRead> {
    let bytes = std::fs::read(&path).map_err(|e| format!("Couldn't open {path}: {e}"))?;
    let info = sl::project::read_project(&bytes)?;
    let mixes = sl::project::project_settings(&bytes).map(|c| sl::mixed::mixes(&c)).unwrap_or_default();
    Ok(ProjectRead { info, mixes })
}

/// An existing project, and the mixed filaments in it.
#[derive(Serialize)]
pub struct ProjectRead {
    #[serde(flatten)]
    info: sl::project::ProjectInfo,
    mixes: Vec<sl::mixed::Mix>,
}

/// A .3mf on this computer for the plate viewer, with the bed of the printer it's being fitted to.
#[derive(Serialize)]
pub struct FileView {
    #[serde(flatten)]
    view: spoolbook_vault::project::ProjectView,
    /// None when the slicer's preset doesn't say.
    fit_bed: Option<spoolbook_vault::project::Bed>,
}

fn viewable(path: &str) -> CmdResult<&std::path::Path> {
    if !path.to_ascii_lowercase().ends_with(".3mf") {
        return Err("Only .3mf projects can be opened in the project viewer.".into());
    }
    Ok(std::path::Path::new(path))
}

/// The plates of a .3mf anywhere on this computer (Transmogrify's preview). Only reads it.
#[tauri::command]
pub async fn project_file_view(app: tauri::AppHandle, path: String, slicer: String, account: String, printer: String) -> CmdResult<FileView> {
    use tauri::Manager;
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<Arc<AppState>>();
        let view = spoolbook_vault::project::project_view(viewable(&path)?)?;
        let machine = index(&state, &slicer, Some(&account))?.resolve("machine", &printer);
        let fit_bed = machine.as_ref().and_then(|m| m.get("printable_area")).and_then(spoolbook_vault::project::bed_from_area);
        Ok(FileView { view, fit_bed })
    })
    .await
    .map_err(|e| e.to_string())?
}

/// One object of that .3mf: nine little-endian floats per triangle, base64.
#[tauri::command]
pub async fn project_file_mesh(path: String, object_id: String) -> CmdResult<Value> {
    use base64::Engine;
    tauri::async_runtime::spawn_blocking(move || {
        let mesh = spoolbook_vault::project::project_mesh(viewable(&path)?, &object_id, spoolbook_vault::project::OBJECT_TRI_BUDGET)?;
        let mut out = serde_json::json!({
            "data": base64::engine::general_purpose::STANDARD.encode(spoolbook_vault::mesh::to_bytes(&mesh.tris)),
            "triangles": mesh.tris.len(),
        });
        if let Some(colors) = mesh.colors {
            out["colors"] = serde_json::json!(base64::engine::general_purpose::STANDARD.encode(colors));
        }
        Ok(out)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// A file name next to the original that doesn't exist yet:
/// "Dragon · transmogrified for Big One.3mf", then "… 2.3mf"…
fn transmogrified_path(source: &std::path::Path, printer: &str) -> PathBuf {
    let dir = source.parent().map(PathBuf::from).unwrap_or_default();
    let stem = source.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_else(|| "Project".into());
    // Transmogrifying a transmogrified file names it after the first original.
    let stem = stem.split(" · transmogrified for ").next().unwrap_or(&stem).to_string();
    let base = project_file_name(&format!("{stem} · transmogrified for {printer}"));
    let mut n = 1;
    loop {
        let name = if n == 1 { format!("{base}.3mf") } else { format!("{base} {n}.3mf") };
        let p = dir.join(name);
        if !p.exists() {
            return p;
        }
        n += 1;
    }
}

/// A user's printer connection in a slicer (address and type; never the login).
#[derive(Serialize)]
pub struct ConnectionRow {
    pub name: String,
    pub host_type: String,
    pub host: String,
}

/// The printer presets the user made in a slicer for this printer, with a connection set up.
#[tauri::command]
pub fn slicer_connections(state: State<'_, Arc<AppState>>, slicer: String, account: String, printer: String) -> CmdResult<Vec<ConnectionRow>> {
    connections_now(&state, slicer, account, printer)
}

fn connections_now(state: &AppState, slicer: String, account: String, printer: String) -> CmdResult<Vec<ConnectionRow>> {
    let cfg = cfg_for(&slicer)?;
    let ix = index(state, &slicer, Some(&account))?;
    Ok(sl::connections(&cfg)
        .into_iter()
        .filter(|c| c.account == account || account.is_empty())
        .filter(|c| c.inherits.as_deref() == Some(printer.as_str()) || ix.system_parent("machine", &c.name).as_deref() == Some(printer.as_str()))
        .map(|c| ConnectionRow { name: c.name, host_type: c.host_type, host: c.host })
        .collect())
}

/// "Open in slicer" with a blank project: a `.3mf` with no objects, set to
/// the printer preset, the process, and a filament preset per loaded slot
/// (with your library data, style and calibration applied), opened in the
/// slicer. Nothing in the slicer's own folders is written.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub fn slicer_open_project(state: State<'_, Arc<AppState>>, slicer: String, account: String, printer: String, process: String, slots: Vec<StarterSlot>, title: String, recipes: Option<Vec<RecipeIn>>, source: Option<String>, process_name: Option<String>, bed_type: Option<String>, remap: Option<Vec<usize>>, connection: Option<String>, output: Option<String>, open: Option<bool>, keep: Option<Keep>, picks: Option<Picks>, mixes: Option<Vec<sl::mixed::KeepMix>>) -> CmdResult<StarterDone> {
    open_project_now(&state, OpenProject { slicer, account, printer, process, slots, title, recipes, source, process_name, bed_type, remap, connection, output, open, keep, picks: picks.unwrap_or_default(), mixes: mixes.unwrap_or_default() })
}

/// `slicer_open_project`'s arguments, as a phone sends them to the Hub.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct OpenProject {
    slicer: String,
    account: String,
    printer: String,
    process: String,
    slots: Vec<StarterSlot>,
    title: String,
    #[serde(default)]
    recipes: Option<Vec<RecipeIn>>,
    #[serde(default)]
    pub source: Option<String>,
    #[serde(default)]
    process_name: Option<String>,
    #[serde(default)]
    bed_type: Option<String>,
    #[serde(default)]
    remap: Option<Vec<usize>>,
    #[serde(default)]
    connection: Option<String>,
    #[serde(default)]
    pub output: Option<String>,
    #[serde(default)]
    pub open: Option<bool>,
    /// With `source`: how much of the project's own process to keep.
    #[serde(default)]
    keep: Option<Keep>,
    /// With `source`: settings picked in Compare.
    #[serde(default)]
    picks: Picks,
    /// With `source`: its mixed filaments to keep, numbered after `slots`.
    #[serde(default)]
    mixes: Vec<sl::mixed::KeepMix>,
}

pub(crate) fn open_project_now(state: &AppState, a: OpenProject) -> CmdResult<StarterDone> {
    let OpenProject { slicer, account, printer, process, slots, title, recipes, source, process_name, bed_type, remap, connection, output, open, keep, picks, mixes } = a;
    // Transmogrify: read the original first, so a bad file stops before anything is built.
    let original = match &source {
        Some(p) => Some(std::fs::read(p).map_err(|e| format!("Couldn't open {p}: {e}"))?),
        None => None,
    };
    let ix = index(state, &slicer, Some(&account))?;
    // The printer as the user set it up in the slicer (its own preset with the connection
    // to the printer), when one is chosen; the slicer's own printer otherwise. Only the
    // preset's name goes in the project: the address and login stay in the slicer.
    let machine_name = connection.as_deref().map(str::trim).filter(|c| !c.is_empty() && *c != printer).unwrap_or(&printer).to_string();
    let mut machine = ix.resolve("machine", &machine_name).ok_or_else(|| format!("{} has no printer preset called “{machine_name}”.", slicers::name_of(&slicer)))?;
    sl::without_secrets(&mut machine);
    let proc_ = ix.resolve("process", &process).ok_or_else(|| format!("{} has no process preset called “{process}”.", slicers::name_of(&slicer)))?;
    // Slots in the printer's order: filament N in the project is the printer's slot N.
    let filaments: Vec<FilamentIn> = slots.iter().filter_map(|s| s.filament.clone()).collect();
    let planned = plan_filaments(state, &slicer, &account, &printer, &filaments)?;
    let mut planned = planned.iter();
    let generic = |color: &str| -> Option<sl::project::Slot> {
        let (g, _) = ix.match_filament("Generic", "PLA", "PLA", &printer)?;
        let settings = ix.resolve("filament", &g).unwrap_or_default();
        Some(sl::project::Slot { preset: ix.project_preset("filament", &g, &g, settings), color: color.to_string() })
    };
    let mut out = Vec::new();
    let mut skipped = Vec::new();
    for s in &slots {
        let p = match &s.filament {
            Some(_) => planned.next(),
            None => None,
        };
        let built = p.and_then(|p| match (&p.row.base, &p.plan) {
            (Some(base), Some(plan)) => {
                let mut settings = ix.resolve("filament", base).unwrap_or_default();
                settings.extend(settings_without_meta(plan));
                let mut preset = ix.project_preset("filament", &p.row.name, base, settings);
                if !ix.has("filament", &p.row.name) {
                    // Only this project has it: linked to the slicer's own, the Bambu-family
                    // slicers would open that one with "unsaved changes" (same as the process).
                    preset.inherits = String::new();
                    preset.different.clear();
                }
                Some(sl::project::Slot { preset, color: s.color.clone() })
            }
            _ => {
                skipped.push(p.row.name.clone());
                None
            }
        });
        // Nothing to build on, or an empty slot: a generic filament keeps the numbering.
        if let Some(x) = built.or_else(|| generic(&s.color)) {
            out.push(x);
        }
    }
    if out.is_empty() {
        // An empty filament list would leave the slicer with none at all.
        let generic = ix.match_filament("Generic", "PLA", "PLA", &printer).map(|(b, _)| b).ok_or("No filament preset to start with.")?;
        let settings = ix.resolve("filament", &generic).unwrap_or_default();
        out.push(sl::project::Slot { preset: ix.project_preset("filament", &generic, &generic, settings), color: "#808080".into() });
    }
    let old = original.as_deref().and_then(sl::project::project_settings).unwrap_or_default();
    let real = out.len();
    if !mixes.is_empty() && real != slots.len() {
        return Err("The project's mixed filaments need a filament preset in every slot, and this slicer has none for one of them.".into());
    }
    let mixes = sl::mixed::place(&old, remap.as_deref().unwrap_or(&[]), real, &mixes)?;
    sl::mixed::add_slots(&mut out, &mixes);
    let target = slicers::project_app(state, &slicer);
    // Past its limit a slicer drops painted colors without a word.
    let last = remap.iter().flatten().copied().max().unwrap_or(0).max(out.len());
    let most = sl::mixed::most_filaments(&slicer, target.version());
    if original.is_some() && last > most {
        return Err(format!("{} can only use {most} filaments and mixes in a project, and this one would have {last}. Nothing was written.", slicers::name_of(&slicer)));
    }
    let recipes = recipes.unwrap_or_default();
    let base_proc = proc_;
    let fit = Fit { slicer: &slicer, process: &process, base: &base_proc, machine: &machine, remap: remap.as_deref().unwrap_or(&[]) };
    let (mut proc_, mut warnings) = fit.apply(original.as_deref(), keep, &recipes, &picks)?;
    if !mixes.is_empty() {
        let is_on = |m: &Map<String, Value>, k: &str| m.get(k).is_some_and(|v| matches!(v.as_str().or_else(|| v.get(0).and_then(Value::as_str)), Some("1" | "true")));
        // How the mixes are layered is part of how they look, so it comes along with them.
        let k = "enable_mixed_color_sublayer";
        if is_on(&old, k) != is_on(&proc_, k) && !picks.contains_key(k) {
            proc_.insert(k.into(), Value::String(if is_on(&old, k) { "1" } else { "0" }.into()));
        }
        if !is_on(&proc_, "enable_prime_tower") {
            warnings.push("Mixed filaments change filament on almost every layer, and the prime tower is off. Turn it on in the slicer, or colors can smear into each other.".into());
        }
    }
    let changed = proc_ != base_proc;
    let proc_name = match process_name.filter(|n| !n.trim().is_empty() && changed) {
        Some(n) => n.trim().to_string(),
        None if recipes.is_empty() => process.clone(),
        None => format!("{process} + {}", recipes.iter().map(|r| r.name.trim()).collect::<Vec<_>>().join(" + ")),
    };
    if let Some(orig) = &original {
        warnings.extend(bed_warnings(&machine, &sl::project::read_project(orig)?));
    }
    let mut proc_preset = ix.project_preset("process", &proc_name, &process, proc_);
    if changed && !ix.has("process", &proc_name) {
        // A process only this project has. Pointing it at the slicer's own makes the
        // Bambu-family slicers open that one with "unsaved changes" instead; on its
        // own, the slicer keeps it as the project's preset.
        proc_preset.inherits = String::new();
        proc_preset.different.clear();
    }
    let mut config = sl::project::project_config(&ix.project_preset("machine", &machine_name, &machine_name, machine), &proc_preset, &out);
    sl::mixed::write(&mut config, real, &mixes);
    // The build plate picked in Print setup: the filaments' bed temperatures for it apply.
    if let Some(b) = bed_type.filter(|b| !b.trim().is_empty()) {
        config.insert("curr_bed_type".into(), Value::String(b));
    }
    // The prime tower stays where the project had it, when the bed is the same.
    if let Some(old) = original.as_deref().and_then(sl::project::project_settings) {
        if sl::project::bed_of(&old).is_some_and(|b| Some(b) == sl::project::bed_of(&config)) {
            for k in ["wipe_tower_x", "wipe_tower_y"] {
                if let Some(v) = old.get(k) {
                    config.insert(k.into(), v.clone());
                }
            }
        }
    }
    let file = match (&source, &original) {
        (Some(src), Some(orig)) => {
            // Always a new file next to the original; the original is only read.
            let bytes = sl::project::transmogrify_3mf(orig, &target, &config, remap.as_deref().unwrap_or(&[]))?;
            // The Vault names its own output (a working copy in the model's folder).
            let next = match output.as_deref().map(std::path::PathBuf::from) {
                Some(o) if o.extension().is_some_and(|e| e == "3mf") && !o.exists() => o,
                _ => transmogrified_path(std::path::Path::new(src), &title),
            };
            match std::fs::write(&next, &bytes) {
                Ok(()) => next,
                // A folder we can't write to (a download, a read-only share): SpoolBook's own.
                Err(_) => write_project(state, &format!("{} · transmogrified for {title}", std::path::Path::new(src).file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default()), bytes)?,
            }
        }
        _ => write_project(state, &title, sl::project::starter_3mf(&target, &title, &config))?,
    };
    // Saved only (to the Vault): no slicer is opened.
    if open.unwrap_or(true) {
        slicers::launch(state, &slicer, Some(&file))?;
    }
    Ok(StarterDone { file: file.display().to_string(), skipped, warnings })
}

/// Settings that only work together. The slicer silently ignores one when
/// the other is wrong (e.g. "The precise wall option will be ignored for
/// outer-inner or inner-outer-inner wall sequences"), so SpoolBook sets the
/// partner and says so.
fn setting_rules(p: &mut Map<String, Value>) -> Vec<String> {
    let get = |p: &Map<String, Value>, k: &str| match p.get(k) {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Array(a)) => a.first().and_then(|x| x.as_str()).unwrap_or("").to_string(),
        Some(Value::Bool(b)) => (if *b { "1" } else { "0" }).into(),
        _ => String::new(),
    };
    let mut out = Vec::new();
    if matches!(get(p, "precise_outer_wall").as_str(), "1" | "true") {
        let seq = get(p, "wall_sequence");
        if !seq.is_empty() && seq != "inner wall/outer wall" {
            p.insert("wall_sequence".into(), Value::String("inner wall/outer wall".into()));
            out.push(format!("Precise outer wall only works when the inner walls print first, so the wall order is set to inner/outer (it was {seq})."));
        }
    }
    out
}

/// Objects that won't fit the new printer's bed or height.
fn bed_warnings(machine: &Map<String, Value>, info: &sl::project::ProjectInfo) -> Vec<String> {
    let first = |k: &str| match machine.get(k) {
        Some(Value::Array(a)) => a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect::<Vec<_>>(),
        Some(Value::String(s)) => s.split(',').map(str::to_string).collect(),
        _ => Vec::new(),
    };
    let pts: Vec<(f64, f64)> = first("printable_area").iter().filter_map(|p| p.split_once('x')).filter_map(|(x, y)| Some((x.trim().parse().ok()?, y.trim().parse().ok()?))).collect();
    let (w, d) = if pts.is_empty() {
        (f64::MAX, f64::MAX)
    } else {
        let xs = pts.iter().map(|p| p.0);
        let ys = pts.iter().map(|p| p.1);
        (xs.clone().fold(f64::MIN, f64::max) - xs.fold(f64::MAX, f64::min), ys.clone().fold(f64::MIN, f64::max) - ys.fold(f64::MAX, f64::min))
    };
    let h: f64 = first("printable_height").first().and_then(|s| s.trim().parse().ok()).unwrap_or(f64::MAX);
    info.objects
        .iter()
        .filter(|o| {
            let [x, y, z] = o.size;
            // Either way round on the bed.
            let flat = (x <= w + 0.01 && y <= d + 0.01) || (y <= w + 0.01 && x <= d + 0.01);
            !flat || z > h + 0.01
        })
        .map(|o| format!("{} ({:.0} × {:.0} × {:.0} mm) is bigger than this printer's {:.0} × {:.0} × {:.0} mm build space: scale or split it in the slicer.", o.name, o.size[0], o.size[1], o.size[2], w, d, h))
        .collect()
}

#[derive(Serialize)]
pub struct TestDone {
    file: String,
    /// The filament's flow ratio in the project: the blocks print at this
    /// times their own ratio, so the result is worked out from it.
    flow_ratio: Option<f64>,
}

/// Writes a project SpoolBook made into its own folder, named after the
/// printer ("Kobra S1 Max.3mf"): the slicer names presets it keeps from a
/// project after the file, so a plain name reads better there than a number.
fn write_project(state: &AppState, title: &str, bytes: Vec<u8>) -> CmdResult<PathBuf> {
    let dir = state.settings_path.parent().map(|p| p.join("projects")).ok_or("No settings folder")?;
    std::fs::create_dir_all(&dir).map_err(err)?;
    // Keep the newest 20.
    if let Ok(rd) = std::fs::read_dir(&dir) {
        let mut old: Vec<(std::time::SystemTime, PathBuf)> = rd.flatten().filter_map(|e| Some((e.metadata().ok()?.modified().ok()?, e.path()))).collect();
        old.sort();
        let n = old.len();
        for (_, p) in old.into_iter().take(n.saturating_sub(19)) {
            let _ = if p.is_dir() { std::fs::remove_dir_all(p) } else { std::fs::remove_file(p) };
        }
    }
    let folder = dir.join(now_secs().to_string());
    std::fs::create_dir_all(&folder).map_err(err)?;
    let file = folder.join(format!("{}.3mf", project_file_name(title)));
    std::fs::write(&file, bytes).map_err(err)?;
    Ok(file)
}

/// A title as a file name: readable, without characters any system refuses.
fn project_file_name(title: &str) -> String {
    let clean: String = title.chars().map(|c| if c.is_control() || "/\\:*?\"<>|".contains(c) { ' ' } else { c }).collect();
    let clean: String = clean.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(60).collect();
    let clean = clean.trim_matches(|c: char| c == '.' || c == ' ').to_string();
    if clean.is_empty() { "SpoolBook project".into() } else { clean }
}

/// A calibration test made by SpoolBook (flow rate pass 1 or 2 for now):
/// the slicer's own test model, each block set to its flow, with the printer,
/// process and this filament's tuned preset, opened in the slicer.
#[tauri::command]
pub fn calibration_project(state: State<'_, Arc<AppState>>, slicer: String, account: String, printer: String, process: String, filament: FilamentIn, color: String, test: String) -> CmdResult<TestDone> {
    let (rel, title) = match test.as_str() {
        "flow1" => ("filament_flow/flowrate-test-pass1.3mf", "Flow rate pass 1"),
        "flow2" => ("filament_flow/flowrate-test-pass2.3mf", "Flow rate pass 2"),
        _ => return Err("SpoolBook can't make that test yet: print it from the slicer's Calibration menu.".into()),
    };
    let ix = index(&state, &slicer, Some(&account))?;
    let machine = ix.resolve("machine", &printer).ok_or_else(|| format!("{} has no printer preset called “{printer}”.", slicers::name_of(&slicer)))?;
    let mut proc_ = ix.resolve("process", &process).ok_or_else(|| format!("{} has no process preset called “{process}”.", slicers::name_of(&slicer)))?;
    let model = slicers::calib_file(&state, &slicer, rel).ok_or("No slicer on this computer has the flow test model (OrcaSlicer, Bambu Studio and their family ship it).")?;
    let meshes = sl::project::read_meshes(&std::fs::read(&model).map_err(err)?)?;
    let planned = plan_filaments(&state, &slicer, &account, &printer, std::slice::from_ref(&filament))?.into_iter().next().ok_or("Nothing planned")?;
    let (Some(base), Some(plan)) = (&planned.row.base, &planned.plan) else {
        return Err(format!("{} has no filament preset to build {} on.", slicers::name_of(&slicer), planned.row.name));
    };
    let mut settings = ix.resolve("filament", base).unwrap_or_default();
    settings.extend(settings_without_meta(plan));
    let first_num = |m: &Map<String, Value>, k: &str| -> Option<f64> {
        match m.get(k)? {
            Value::Array(a) => a.first()?.as_str()?.parse().ok(),
            Value::String(s) => s.parse().ok(),
            v => v.as_f64(),
        }
    };
    let flow_ratio = first_num(&settings, "filament_flow_ratio");
    let nozzle = first_num(&machine, "nozzle_diameter").unwrap_or(0.4);
    let first_layer = first_num(&proc_, "initial_layer_print_height").unwrap_or(0.2);
    let orca = !matches!(slicer.as_str(), "bambu-studio" | "anycubic-slicer-next");
    let (objects, process_changes) = sl::project::flow_test(meshes, nozzle, first_layer, orca, sl::project::bed_center(&machine));
    for (k, v) in process_changes {
        proc_.insert(k, Value::String(v));
    }
    // Orca's own flow test switches these off when it has them.
    for (k, v) in [("max_volumetric_extrusion_rate_slope", "0"), ("enable_volumetric_speeds", "0"), ("enable_wrapping_detection", "0")] {
        if proc_.contains_key(k) {
            proc_.insert(k.into(), Value::String(v.into()));
        }
    }
    let slot = sl::project::Slot { preset: ix.project_preset("filament", &planned.row.name, base, settings), color };
    let config = sl::project::project_config(&ix.project_preset("machine", &printer, &printer, machine), &ix.project_preset("process", &process, &process, proc_), &[slot]);
    let bytes = sl::project::test_3mf(&slicers::project_app(&state, &slicer), title, &config, &objects);
    let file = write_project(&state, title, bytes)?;
    slicers::launch(&state, &slicer, Some(&file))?;
    Ok(TestDone { file: file.display().to_string(), flow_ratio })
}

// ---- Slicers: what SpoolBook added, take out and put back (Presets stage 5) ----

const KINDS_ADDED: [&str; 3] = ["filament", "process", "machine"];

/// A preset SpoolBook took out of a slicer, kept so it can go back in.
#[derive(Debug, Clone, Serialize, Deserialize)]
struct TakenOut {
    at: String,
    slicer: String,
    account_key: String,
    kind: String,
    file: String,
    hash: String,
    spec_path: String,
    json: String,
    info: String,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct OutLog {
    #[serde(default)]
    out: Vec<TakenOut>,
}

fn out_path(state: &AppState) -> String {
    format!("casts/out-{}.json", state.settings.lock().unwrap().device_id)
}

fn read_out(state: &AppState) -> OutLog {
    let path = out_path(state);
    let lib = state.library.read().unwrap();
    lib.as_ref()
        .and_then(|l| l.store().read(&path).ok().flatten())
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

fn write_out(state: &AppState, log: &OutLog) -> CmdResult<()> {
    let path = out_path(state);
    let lib = state.library.read().unwrap();
    let lib = lib.as_ref().ok_or("No library folder is open.")?;
    let mut data = serde_json::to_vec_pretty(log).map_err(err)?;
    data.push(b'\n');
    lib.store().write(&path, &data, Expect::Any).map_err(err)?;
    Ok(())
}

/// Only presets SpoolBook names ("SB · …") are ever taken out or put back.
fn is_ours(file: &str) -> bool {
    file.starts_with("SB · ") && file.ends_with(".json") && !file.contains('/') && !file.contains('\\') && !file.contains("..")
}

#[derive(Serialize)]
pub struct AddedPreset {
    slicer: String,
    slicer_name: &'static str,
    account: String,
    kind: String,
    file: String,
    name: String,
    /// same: as SpoolBook wrote it · changed: edited in the slicer · missing: gone from the slicer · out: taken out, can go back.
    state: &'static str,
    at: String,
    spec_path: String,
}

/// The presets SpoolBook added to each slicer on this computer, where they
/// stand now, and the ones taken out.
#[tauri::command]
pub fn slicer_added(state: State<'_, Arc<AppState>>) -> CmdResult<Vec<AddedPreset>> {
    let log = read_log(&state);
    let mut out = Vec::new();
    let mut accounts: HashMap<String, Vec<sl::Account>> = HashMap::new();
    for c in &log.casts {
        if !is_ours(&c.file) {
            continue;
        }
        let Ok(cfg) = cfg_for(&c.slicer) else { continue };
        let accs = accounts.entry(c.slicer.clone()).or_insert_with(|| sl::accounts(&cfg));
        let Some(acc) = accs.iter().find(|a| a.key == c.account_key) else { continue };
        let found = KINDS_ADDED.iter().find_map(|k| sl::read_user_preset(&cfg, &acc.folder, k, &c.file).ok().map(|f| (*k, f)));
        let (kind, st) = match &found {
            Some((k, f)) => (k.to_string(), if f.hash == c.hash { "same" } else { "changed" }),
            None => (if c.spec_path.starts_with("recipe:") { "process".to_string() } else { "filament".to_string() }, "missing"),
        };
        out.push(AddedPreset { slicer: c.slicer.clone(), slicer_name: slicers::name_of(&c.slicer), account: acc.folder.clone(), kind, file: c.file.clone(), name: c.file.trim_end_matches(".json").to_string(), state: st, at: c.at.clone(), spec_path: c.spec_path.clone() });
    }
    for t in read_out(&state).out {
        let Ok(cfg) = cfg_for(&t.slicer) else { continue };
        let accs = accounts.entry(t.slicer.clone()).or_insert_with(|| sl::accounts(&cfg));
        let Some(acc) = accs.iter().find(|a| a.key == t.account_key) else { continue };
        out.push(AddedPreset { slicer: t.slicer.clone(), slicer_name: slicers::name_of(&t.slicer), account: acc.folder.clone(), kind: t.kind.clone(), file: t.file.clone(), name: t.file.trim_end_matches(".json").to_string(), state: "out", at: t.at.clone(), spec_path: t.spec_path.clone() });
    }
    out.sort_by(|a, b| a.slicer.cmp(&b.slicer).then(a.kind.cmp(&b.kind)).then(a.name.to_lowercase().cmp(&b.name.to_lowercase())));
    Ok(out)
}

#[derive(Deserialize)]
pub struct AddedRef {
    slicer: String,
    account: String,
    kind: String,
    file: String,
}

#[derive(Serialize)]
pub struct InOutDone {
    done: usize,
    /// Left alone, with why.
    skipped: Vec<String>,
    /// Slicers open now: they need a restart to show the change.
    running: Vec<&'static str>,
    backups: Vec<String>,
}

/// Takes presets SpoolBook added out of a slicer: a backup of the folder
/// first, then the preset and its .info go, kept in the library so Put back
/// can return them. Presets changed in the slicer stay unless `changed_too`.
#[tauri::command]
pub fn slicer_take_out(state: State<'_, Arc<AppState>>, items: Vec<AddedRef>, changed_too: bool) -> CmdResult<InOutDone> {
    let mut log = read_log(&state);
    let mut outs = read_out(&state);
    let mut done = 0;
    let mut skipped = Vec::new();
    let mut running = Vec::new();
    let mut backups = Vec::new();
    let mut backed: Vec<(String, String, String)> = Vec::new();
    for it in &items {
        if !is_ours(&it.file) || !KINDS_ADDED.contains(&it.kind.as_str()) {
            skipped.push(format!("{} (not one SpoolBook added)", it.file));
            continue;
        }
        let key = sl::account_key(&it.account);
        let Some(pos) = log.casts.iter().position(|c| c.slicer == it.slicer && c.account_key == key && c.file == it.file) else {
            skipped.push(format!("{} (not in SpoolBook's cast log)", it.file));
            continue;
        };
        let cfg = cfg_for(&it.slicer)?;
        let Ok(found) = sl::read_user_preset(&cfg, &it.account, &it.kind, &it.file) else {
            // Already gone from the slicer: just forget it.
            log.casts.remove(pos);
            done += 1;
            continue;
        };
        if found.hash != log.casts[pos].hash && !changed_too {
            skipped.push(format!("{} (changed in {})", it.file.trim_end_matches(".json"), slicers::name_of(&it.slicer)));
            continue;
        }
        let b = (it.slicer.clone(), key.clone(), it.kind.clone());
        if !backed.contains(&b) {
            let dir = state.settings_path.parent().map(|p| p.join("slicer-backups").join(&it.slicer).join(&key)).ok_or("No settings folder")?;
            backups.push(sl::backup(&cfg, &it.account, &it.kind, &dir, now_secs(), 20)?.display().to_string());
            backed.push(b);
        }
        let path = cfg.join("user").join(&it.account).join(&it.kind).join(&it.file);
        let info = path.with_extension("info");
        let json = std::fs::read_to_string(&path).map_err(|e| format!("Couldn't read {}: {e}", it.file))?;
        let info_text = std::fs::read_to_string(&info).unwrap_or_default();
        std::fs::remove_file(&path).map_err(|e| format!("Couldn't take out {}: {e}", it.file))?;
        let _ = std::fs::remove_file(&info);
        let c = log.casts.remove(pos);
        outs.out.retain(|t| !(t.slicer == it.slicer && t.account_key == key && t.file == it.file));
        outs.out.push(TakenOut { at: now_iso(), slicer: it.slicer.clone(), account_key: key, kind: it.kind.clone(), file: it.file.clone(), hash: c.hash, spec_path: c.spec_path, json, info: info_text });
        if slicers::is_running(&it.slicer) && !running.contains(&slicers::name_of(&it.slicer)) {
            running.push(slicers::name_of(&it.slicer));
        }
        done += 1;
    }
    write_log(&state, &log)?;
    write_out(&state, &outs)?;
    Ok(InOutDone { done, skipped, running, backups })
}

/// Puts presets taken out back into their slicer, as they were.
#[tauri::command]
pub fn slicer_put_back(state: State<'_, Arc<AppState>>, items: Vec<AddedRef>) -> CmdResult<InOutDone> {
    let mut log = read_log(&state);
    let mut outs = read_out(&state);
    let mut done = 0;
    let mut skipped = Vec::new();
    let mut running = Vec::new();
    for it in &items {
        let key = sl::account_key(&it.account);
        let Some(pos) = outs.out.iter().position(|t| t.slicer == it.slicer && t.account_key == key && t.file == it.file && is_ours(&t.file)) else {
            skipped.push(format!("{} (not taken out)", it.file));
            continue;
        };
        if !switches(&state, &it.slicer).cast {
            skipped.push(format!("{} (turn on Cast to slicer for {})", it.file, slicers::name_of(&it.slicer)));
            continue;
        }
        let t = outs.out[pos].clone();
        let cfg = cfg_for(&t.slicer)?;
        let dir = cfg.join("user").join(&it.account).join(&t.kind);
        let path = dir.join(&t.file);
        if path.exists() {
            skipped.push(format!("{} (a preset with that name is there again)", t.file));
            continue;
        }
        std::fs::create_dir_all(&dir).map_err(|e| format!("Couldn't make {}: {e}", dir.display()))?;
        std::fs::write(&path, t.json.as_bytes()).map_err(|e| format!("Couldn't put back {}: {e}", t.file))?;
        if !t.info.is_empty() {
            std::fs::write(path.with_extension("info"), t.info.as_bytes()).map_err(|e| format!("Couldn't put back {}: {e}", t.file))?;
        }
        log.casts.retain(|c| !(c.slicer == t.slicer && c.account_key == key && c.file == t.file));
        log.casts.push(CastEntry { at: now_iso(), slicer: t.slicer.clone(), account_key: key, file: t.file.clone(), hash: t.hash.clone(), spec_path: t.spec_path.clone() });
        outs.out.remove(pos);
        if slicers::is_running(&t.slicer) && !running.contains(&slicers::name_of(&t.slicer)) {
            running.push(slicers::name_of(&t.slicer));
        }
        done += 1;
    }
    write_log(&state, &log)?;
    write_out(&state, &outs)?;
    Ok(InOutDone { done, skipped, running, backups: Vec::new() })
}

/// Print setup for a phone or tablet (spec §6e): the Hub reads its own
/// slicers' presets and writes the fitted project into the model store. It
/// never opens a slicer for a phone, and only reads or writes inside the store.
pub(crate) fn dispatch(state: &AppState, cmd: &str, args: Value) -> Option<CmdResult<Value>> {
    #[derive(Deserialize)]
    struct Slicer {
        slicer: String,
    }
    #[derive(Deserialize)]
    struct Kind {
        slicer: String,
        kind: String,
    }
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Pair {
        from_slicer: String,
        kind: String,
        name: String,
        to_slicer: String,
        printer: String,
    }
    #[derive(Deserialize)]
    struct Conn {
        slicer: String,
        account: String,
        printer: String,
    }
    #[derive(Deserialize)]
    struct Path_ {
        path: String,
    }
    fn go<A: serde::de::DeserializeOwned, T: Serialize>(args: Value, f: impl FnOnce(A) -> CmdResult<T>) -> CmdResult<Value> {
        let a: A = serde_json::from_value(args).map_err(|e| format!("Bad request: {e}"))?;
        serde_json::to_value(f(a)?).map_err(|e| e.to_string())
    }
    Some(match cmd {
        "slicer_list" => serde_json::to_value(slicers::list_now(state)).map_err(|e| e.to_string()),
        "slicer_accounts" => go(args, |a: Slicer| slicer_accounts(a.slicer)),
        "slicer_standards" => go(args, |a: Kind| standards_now(state, a.slicer, a.kind)),
        "standard_pair" => go(args, |a: Pair| pair_now(state, a.from_slicer, a.kind, a.name, a.to_slicer, a.printer)),
        "slicer_connections" => go(args, |a: Conn| connections_now(state, a.slicer, a.account, a.printer)),
        "project_read" => go(args, |a: Path_| crate::vault::in_store(state, &a.path).and_then(|_| project_read(a.path))),
        "slicer_compare_project" => {
            #[derive(Deserialize)]
            struct In {
                args: CompareIn,
            }
            go(args, |a: In| crate::vault::in_store(state, &a.args.source).and_then(|_| compare_now(state, a.args)))
        }
        "slicer_open_project" => go(args, |mut a: OpenProject| {
            let out = a.output.clone().ok_or("A phone can only save the project to the Vault.")?;
            crate::vault::in_store(state, &out)?;
            if let Some(src) = &a.source {
                crate::vault::in_store(state, src)?;
            }
            a.open = Some(false);
            open_project_now(state, a)
        }),
        _ => return None,
    })
}

#[cfg(test)]
mod keep_tests {
    use super::*;

    /// A real Bambu project fitted to a Kobra S1 Max in OrcaSlicer, start to end.
    /// Not in CI: SPOOLBOOK_OPC_DIR holds the samples, and XDG_CONFIG_HOME/OrcaSlicer/system
    /// the preset packs (Linux).
    #[test]
    fn a_real_project_keeps_its_own_settings() {
        let (Some(dir), Some(_)) = (std::env::var_os("SPOOLBOOK_OPC_DIR").map(PathBuf::from), std::env::var_os("XDG_CONFIG_HOME")) else { return };
        let tmp = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(tmp.path().join("lib")).unwrap();
        let lib = spoolbook_core::library::Library::open_or_create(Box::new(spoolbook_core::store::FolderStore::new(&tmp.path().join("lib"))), "Test").unwrap();
        let state = AppState::for_test(lib, tmp.path().to_path_buf());
        let src = tmp.path().join("a1.3mf");
        std::fs::copy(dir.join("bambu-a1.3mf"), &src).unwrap();
        let before = std::fs::read(&src).unwrap();
        let fit = |out: &str, keep: Option<&str>, recipes: Value| {
            let output = tmp.path().join(out);
            let args = json!({ "slicer": "orcaslicer", "account": "default", "printer": "Anycubic Kobra S1 Max 0.4 nozzle", "process": "0.20mm Standard @Anycubic Kobra S1 Max 0.4 nozzle",
                "slots": [{ "filament": null, "color": "#101820" }, { "filament": null, "color": "#EFF0F1" }], "title": "Big One", "source": src, "processName": "SB · a1 @Big One",
                "remap": [2, 1, 1, 1, 1], "output": output, "open": false, "keep": keep, "recipes": recipes });
            let done = open_project_now(&state, serde_json::from_value(args).unwrap()).unwrap();
            assert_eq!(std::path::Path::new(&done.file), output);
            (sl::project::project_settings(&std::fs::read(&output).unwrap()).unwrap(), done.warnings)
        };
        let (all, notes) = fit("all.3mf", Some("all"), json!([]));
        assert_eq!(all["layer_height"], json!("0.08"));
        assert_eq!(all["support_style"], json!("snug"));
        assert_eq!(all["print_settings_id"], json!("SB · a1 @Big One"));
        assert_eq!(all["printer_settings_id"], json!("Anycubic Kobra S1 Max 0.4 nozzle"));
        assert_eq!(all["filament_settings_id"].as_array().unwrap().len(), 2);
        assert!(notes.iter().any(|n| n.contains("travel speed (600)")), "{notes:?}");
        // An enchantment goes on top, and scales what the file has (0.08 mm × 2).
        let (more, _) = fit("more.3mf", Some("all"), json!([{ "id": "x", "name": "X", "values": { "wall_loops": "6", "layer_height": "*2" } }]));
        assert_eq!((&more["wall_loops"], &more["layer_height"], &more["support_style"]), (&json!("6"), &json!("0.16"), &json!("snug")));
        let (changes, _) = fit("changes.3mf", Some("changes"), json!([]));
        assert_eq!((&changes["layer_height"], &changes["enable_support"], &changes["support_type"]), (&json!("0.2"), &json!("1"), &json!("normal(auto)")));
        // Compare says the same, and its picks win over enchantments.
        let args = |picks: Value| json!({ "slicer": "orcaslicer", "account": "default", "printer": "Anycubic Kobra S1 Max 0.4 nozzle", "process": "0.20mm Standard @Anycubic Kobra S1 Max 0.4 nozzle",
            "source": src, "keep": "all", "remap": [2, 1, 1, 1, 1], "recipes": [{ "id": "x", "name": "X", "values": { "wall_loops": "6" } }], "picks": picks });
        let rows = |picks: Value| compare_now(&state, serde_json::from_value(args(picks)).unwrap()).unwrap().rows;
        let of = |rows: &[sl::kept::CompareRow], k: &str| rows.iter().find(|r| r.key == k).map(|r| (r.file.clone(), r.printer.clone(), r.result.clone()));
        let s = |x: &str| Some(x.to_string());
        let before_picks = rows(json!({}));
        eprintln!("{} rows", before_picks.len());
        assert_eq!(of(&before_picks, "wall_loops"), Some((s("2"), s("2"), s("6"))));
        assert_eq!(of(&before_picks, "layer_height"), Some((s("0.08"), s("0.2"), s("0.08"))));
        let after = rows(json!({ "wall_loops": "file", "layer_height": "printer" }));
        assert_eq!(of(&after, "layer_height"), Some((s("0.08"), s("0.2"), s("0.2"))));
        assert_eq!(of(&after, "wall_loops"), None);
        let (none, _) = fit("none.3mf", None, json!([]));
        assert_eq!((&none["layer_height"], &none["enable_support"]), (&json!("0.2"), &json!("0")));
        assert_eq!(std::fs::read(&src).unwrap(), before);
    }

    /// A project with a mixed filament fitted to another printer, start to end.
    /// Not in CI, like the one above. SPOOLBOOK_MIX_OUT says where to leave the file, ready to slice.
    #[test]
    fn a_mixed_filament_moves_with_the_project() {
        let (Some(out), Some(_)) = (std::env::var_os("SPOOLBOOK_MIX_OUT").map(PathBuf::from), std::env::var_os("XDG_CONFIG_HOME")) else { return };
        let _ = std::fs::remove_file(&out);
        let tmp = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(tmp.path().join("lib")).unwrap();
        let lib = spoolbook_core::library::Library::open_or_create(Box::new(spoolbook_core::store::FolderStore::new(&tmp.path().join("lib"))), "Test").unwrap();
        let state = AppState::for_test(lib, tmp.path().to_path_buf());
        // A 20 mm cube in filament 3, a mix of 1 and 2.
        let c = |i: usize| [(i & 1) as f64 * 20.0, (i >> 1 & 1) as f64 * 20.0, (i >> 2) as f64 * 20.0];
        let faces = [[0, 2, 1], [1, 2, 3], [4, 5, 6], [5, 7, 6], [0, 1, 4], [1, 5, 4], [2, 6, 3], [3, 6, 7], [0, 4, 2], [2, 4, 6], [1, 3, 5], [3, 7, 5]];
        let cube = sl::project::TestObject {
            mesh: sl::project::Mesh { name: "Cube".into(), vertices: (0..8).map(c).collect(), triangles: faces.to_vec() },
            settings: vec![("extruder".into(), "3".into())],
        };
        let old = json!({ "filament_settings_id": ["a", "b", "a"], "filament_colour": ["#0086D6", "#FFFF00", "#79EB2C"], "filament_type": ["PLA", "PLA", "PLA"],
            "filament_is_mixed": ["0", "0", "1"], "filament_mixed_components": ["", "", "1,2"], "filament_mixed_sublayer_ratios": ["", "", "0.3300,0.6700"], "enable_mixed_color_sublayer": "0" });
        let target = sl::project::Target { app: "OrcaSlicer-2.5.4".into(), client: None };
        let src = tmp.path().join("mix.3mf");
        std::fs::write(&src, sl::project::test_3mf(&target, "mix", old.as_object().unwrap(), &[cube])).unwrap();
        let read = project_read(src.display().to_string()).unwrap();
        assert_eq!((read.info.used, read.mixes[0].components.clone()), (vec![false, false, true], vec![1, 2]));
        // Cyan is in slot 3 and yellow in slot 1, so the mix is filament 4.
        let slot = |color: &str| json!({ "filament": null, "color": color });
        let args = json!({ "slicer": "orcaslicer", "account": "default", "printer": "Anycubic Kobra S1 Max 0.4 nozzle", "process": "0.20mm Standard @Anycubic Kobra S1 Max 0.4 nozzle",
            "slots": [slot("#FFFF00"), slot("#FFFFFF"), slot("#0086D6")], "title": "Big One", "source": src, "remap": [3, 1, 4], "output": out, "open": false,
            "mixes": [{ "from": 3, "color": "#7AE92B" }] });
        let done = open_project_now(&state, serde_json::from_value(args).unwrap()).unwrap();
        let bytes = std::fs::read(&done.file).unwrap();
        let cfg = sl::project::project_settings(&bytes).unwrap();
        assert_eq!(cfg["filament_is_mixed"], json!(["0", "0", "0", "1"]));
        assert_eq!(cfg["filament_mixed_components"][3], "3,1");
        assert_eq!((cfg["filament_settings_id"].as_array().unwrap().len(), &cfg["filament_colour"][3]), (4, &json!("#7AE92B")));
        assert_eq!(cfg["inherits_group"].as_array().unwrap().len(), 6);
        assert_eq!(sl::project::read_project(&bytes).unwrap().used, vec![false, false, false, true]);
        crate::slicing::make_cli_safe(std::path::Path::new(&done.file));
    }

    /// Loose parts spread over plates and fitted to another printer, start to end.
    /// Not in CI: SPOOLBOOK_PLATES_OUT is a folder for the finished projects, ready to slice.
    #[test]
    fn parts_on_several_plates_move_with_the_project() {
        use spoolbook_vault as vault;
        let Some(out) = std::env::var_os("SPOOLBOOK_PLATES_OUT").map(PathBuf::from) else { return };
        let tmp = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(tmp.path().join("lib")).unwrap();
        let lib = spoolbook_core::library::Library::open_or_create(Box::new(spoolbook_core::store::FolderStore::new(&tmp.path().join("lib"))), "Test").unwrap();
        let state = AppState::for_test(lib, tmp.path().to_path_buf());
        let faces = [[0, 2, 1], [1, 2, 3], [4, 5, 6], [5, 7, 6], [0, 1, 4], [1, 5, 4], [2, 6, 3], [3, 6, 7], [0, 4, 2], [2, 4, 6], [1, 3, 5], [3, 7, 5]];
        let root = tmp.path().join("store");
        let mut art = vault::Artifact { id: "plates".into(), title: "Plates".into(), folder: "plates".into(), ..Default::default() };
        // Away from the origin and below zero, as files from CAD often are.
        for (name, w, d) in [("One", 200.0, 180.0), ("Two", 200.0, 180.0), ("Three", 200.0, 180.0), ("Long", 245.0, 40.0), ("Small", 30.0, 30.0)] {
            let mut text = String::from("solid s\n");
            for f in faces {
                text.push_str("facet normal 0 0 0\nouter loop\n");
                for i in f {
                    text.push_str(&format!("vertex {} {} {}\n", 70.0 + (i & 1) as f64 * w, -40.0 + (i >> 1 & 1) as f64 * d, -3.0 + (i >> 2) as f64 * 2.0));
                }
                text.push_str("endloop\nendfacet\n");
            }
            text.push_str("endsolid s\n");
            let path = format!("source/{name}.stl");
            let file = root.join("plates").join(&path);
            std::fs::create_dir_all(file.parent().unwrap()).unwrap();
            std::fs::write(file, text).unwrap();
            art.parts.push(vault::Part { path, name: name.into(), qty: 1, ..Default::default() });
        }
        let parts: Vec<String> = art.parts.iter().map(|p| p.path.clone()).collect();
        for (slicer, printer, process, bed, name) in [
            ("orcaslicer", "Anycubic Kobra S1 Max 0.4 nozzle", "0.20mm Standard @Anycubic Kobra S1 Max 0.4 nozzle", 350.0, "orca-350.3mf"),
            // Made for a smaller bed than the printer's, so every plate has to move.
            ("orcaslicer", "Anycubic Kobra S1 Max 0.4 nozzle", "0.20mm Standard @Anycubic Kobra S1 Max 0.4 nozzle", 256.0, "orca-256-to-350.3mf"),
            ("bambu-studio", "Bambu Lab A1 0.4 nozzle", "0.20mm Standard @BBL A1", 256.0, "bambu-256.3mf"),
        ] {
            let opts = vault::work::ArrangeOptions { bed: vault::arrange::Bed { x: bed, y: bed, z: bed }, round: false, printer: None };
            let made = vault::work::parts_project_arranged(&root, &art, "dev", &parts, [128.0, 128.0], &[], &Default::default(), &Default::default(), None, Some(&opts)).unwrap();
            assert!(made.notes.is_empty(), "{:?}", made.notes);
            let file = out.join(name);
            let _ = std::fs::remove_file(&file);
            let args = json!({ "slicer": slicer, "account": "default", "printer": printer, "process": process, "slots": [{ "filament": null, "color": "#FFFFFF" }],
                "title": "Plates", "source": made.path, "remap": [1], "output": file, "open": false });
            let done = open_project_now(&state, serde_json::from_value(args).unwrap()).unwrap();
            let view = vault::project::project_view(std::path::Path::new(&done.file)).unwrap();
            assert_eq!(view.plates.len(), made.plates);
            eprintln!("{name}: {} plates {:?}", made.plates, view.objects.iter().map(|o| (o.name.clone(), o.plate)).collect::<Vec<_>>());
            crate::slicing::make_cli_safe(std::path::Path::new(&done.file));
        }
    }
}
