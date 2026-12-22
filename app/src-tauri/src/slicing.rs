//! Slicing in SpoolBook: a Vault project is sliced by the slicer's own
//! command line (OrcaSlicer and its family), with no window, using the
//! settings the project already holds. SpoolBook never changes the slicer's
//! presets here. The slicer works on a copy in a temporary folder; the result
//! is kept in the model's `sliced/` folder, where Ready to print shows it.
//!
//! A slice runs in the background. `status` reports it, and the first status
//! after it finishes keeps the file (so the work that needs the library runs
//! on a call that has it). One slice at a time per computer.
//!
//! What the slicer can tell us depends on its version and the computer, so
//! SpoolBook asks its `--help` once and uses only what it lists:
//! - `--pipe`: OrcaSlicer sends its progress (percent, stage, plate, warnings)
//!   as JSON lines to a named pipe. Orca only does this on Linux.
//! - `--export-statistics` (OrcaSlicer 2.5.3 and later): each plate's time,
//!   grams per filament, support, flush and per object, as
//!   `plate_N.statistics.json`.
//! - `result.json` in the output folder (Orca writes it on Linux): the exit
//!   reason in its own words.
//!
//! Without them, progress is counted from the plates' G-code files as they
//! appear, and the exit code says why a slice failed. Warnings the slicer
//! prints never fail a slice: only its exit code (or result) and a missing
//! file do.

use std::collections::HashMap;
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::Serialize;

/// Longest a slice may take before SpoolBook stops it.
const TIME_LIMIT: Duration = Duration::from_secs(30 * 60);

/// Which slicers can slice from the command line, best first.
pub(crate) const CLI_SLICERS: &[&str] = &["orcaslicer", "bambu-studio", "anycubic-slicer-next", "elegoo-slicer"];

#[derive(Clone, Serialize, Default)]
pub(crate) struct SliceStatus {
    pub job: String,
    /// running, done, failed, cancelled
    pub state: String,
    pub artifact: String,
    /// The project sliced, as the Vault names it.
    pub source: String,
    pub slicer: String,
    pub seconds: u64,
    /// What the slicer is doing now, when it says.
    pub stage: String,
    /// Plain-words warnings from the slicer.
    pub warnings: Vec<String>,
    pub error: String,
    /// The kept file in the model (`sliced/…`), once done.
    pub file: String,
    /// How far along, 0–100, when it's known.
    pub percent: Option<f32>,
    /// The plate being sliced now (from 1) and how many there are; 0 = not known.
    pub plate: u32,
    pub plate_count: u32,
    /// What each plate takes, once done (slicers that export statistics).
    pub plates: Vec<PlateStats>,
}

/// What one sliced plate takes, from the slicer's statistics.
#[derive(Clone, Serialize, Default, Debug, PartialEq)]
pub(crate) struct PlateStats {
    pub plate: u32,
    pub time_s: f64,
    pub grams: f64,
    /// From the project's filament prices; 0 when they aren't set.
    pub cost: f64,
    pub layers: u64,
    pub filament_changes: u64,
    /// Grams that aren't the model: supports, the prime tower, flushing.
    pub support_g: f64,
    pub tower_g: f64,
    pub flush_g: f64,
    pub filaments: Vec<FilamentUse>,
    pub objects: Vec<ObjectUse>,
}

/// One project filament's use on a plate.
#[derive(Clone, Serialize, Default, Debug, PartialEq)]
pub(crate) struct FilamentUse {
    /// The project's filament number, from 1.
    pub id: u64,
    pub grams: f64,
    pub meters: f64,
}

#[derive(Clone, Serialize, Default, Debug, PartialEq)]
pub(crate) struct ObjectUse {
    pub name: String,
    pub grams: f64,
    pub support_g: f64,
}

/// What a slicer's command line offers, from its `--help`.
#[derive(Clone, Copy, Default, Debug, PartialEq)]
pub(crate) struct Caps {
    /// Progress to a named pipe (used on Linux only, the one place Orca sends it).
    pub pipe: bool,
    pub statistics: bool,
    /// `--allow-mix-temp`: filaments whose temperatures are far apart may print together.
    pub mix_temp: bool,
}

pub(crate) fn caps_from_help(help: &str) -> Caps {
    Caps { pipe: help.contains("--pipe"), statistics: help.contains("--export-statistics"), mix_temp: help.contains("--allow-mix-temp") }
}

/// Asks the slicer once (per program and build) what it can do. A slicer that
/// won't say gets today's command line.
fn caps(program: &Path) -> Caps {
    type Known = HashMap<(PathBuf, Option<std::time::SystemTime>), Caps>;
    static C: OnceLock<Mutex<Known>> = OnceLock::new();
    let key = (program.to_path_buf(), std::fs::metadata(program).and_then(|m| m.modified()).ok());
    if let Some(c) = C.get_or_init(Default::default).lock().unwrap().get(&key) {
        return *c;
    }
    let c = ask_help(program).map(|h| caps_from_help(&h)).unwrap_or_default();
    C.get_or_init(Default::default).lock().unwrap().insert(key, c);
    c
}

fn ask_help(program: &Path) -> Option<String> {
    let dir = std::env::temp_dir().join("spoolbook-slice").join(format!("help-{}", std::process::id()));
    std::fs::create_dir_all(&dir).ok()?;
    let out = dir.join("help.txt");
    let mut child = Command::new(program).arg("--help").current_dir(&dir).stdin(Stdio::null()).stdout(std::fs::File::create(&out).ok()?).stderr(Stdio::null()).spawn().ok()?;
    let started = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if started.elapsed() > Duration::from_secs(20) => {
                let _ = child.kill();
                let _ = child.wait();
                break;
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(100)),
            Err(_) => break,
        }
    }
    let text = std::fs::read_to_string(&out).ok();
    let _ = std::fs::remove_dir_all(&dir);
    text
}

struct Job {
    status: SliceStatus,
    started: Instant,
    child: Option<Arc<Mutex<Child>>>,
    /// The slicer's output, still to be kept in the model.
    output: Option<PathBuf>,
    /// The name it gets in the model.
    name: String,
    from_rev: Option<String>,
    tmp: PathBuf,
}

fn jobs() -> &'static Mutex<HashMap<String, Job>> {
    static J: OnceLock<Mutex<HashMap<String, Job>>> = OnceLock::new();
    J.get_or_init(Default::default)
}

/// The program inside a slicer app (`OrcaSlicer.app/Contents/MacOS/OrcaSlicer`),
/// or the program itself on Windows and Linux.
pub(crate) fn cli_program(app: &Path) -> Option<PathBuf> {
    if app.extension().map(|e| e == "app").unwrap_or(false) {
        let dir = app.join("Contents/MacOS");
        let stem = app.file_stem()?.to_string_lossy().replace(' ', "");
        let mut found: Vec<PathBuf> = std::fs::read_dir(&dir).ok()?.flatten().map(|e| e.path()).filter(|p| p.is_file()).collect();
        found.sort();
        found.iter().find(|p| p.file_name().map(|n| n.to_string_lossy().replace(' ', "").eq_ignore_ascii_case(&stem)).unwrap_or(false)).or(found.first()).cloned()
    } else {
        app.is_file().then(|| app.to_path_buf())
    }
}

/// The slicer's command line: slice `plate` (0 = every plate) of `input`
/// and export a project with the G-code in it (`.gcode.3mf`) to `out_dir/out_name`.
/// `pipe` sends progress there; `statistics` adds each plate's statistics;
/// `mix_temp` lets filaments with far-apart temperatures print together.
#[allow(clippy::too_many_arguments)]
pub(crate) fn args(input: &Path, out_dir: &Path, out_name: &str, plate: u32, strict: bool, pipe: Option<&Path>, statistics: bool, mix_temp: bool) -> Vec<OsString> {
    let mut a: Vec<OsString> = vec![
        "--slice".into(),
        plate.to_string().into(),
        "--outputdir".into(),
        out_dir.into(),
        "--export-3mf".into(),
        out_name.into(),
        "--allow-newer-file".into(),
        // Warnings and errors into its output, where SpoolBook reads them.
        "--debug".into(),
        "2".into(),
    ];
    if strict {
        a.push("--strict".into());
    }
    if statistics {
        a.push("--export-statistics".into());
    }
    if mix_temp {
        a.push("--allow-mix-temp".into());
    }
    if let Some(p) = pipe {
        a.push("--pipe".into());
        a.push(p.into());
    }
    a.push(input.into());
    a
}

/// The name a slice gets: the project's name, `_plate<N>` for one plate.
pub(crate) fn out_name(project: &str, plate: u32) -> String {
    let base = project.rsplit(['/', '\\']).next().unwrap_or(project);
    let base = base.strip_suffix(".3mf").or_else(|| base.strip_suffix(".3MF")).unwrap_or(base);
    if plate > 0 {
        format!("{base}_plate{plate}.gcode.3mf")
    } else {
        format!("{base}.gcode.3mf")
    }
}

/// The slicer's own lines worth showing, in plain words: warnings and errors,
/// without the log's time and thread stamps, each once.
pub(crate) fn notes_from(output: &str) -> (Vec<String>, Vec<String>) {
    let (mut warnings, mut errors) = (Vec::new(), Vec::new());
    for line in output.lines() {
        let l = line.trim();
        let lower = l.to_ascii_lowercase();
        let (is_err, is_warn) = (lower.contains("[error]") || lower.starts_with("error:"), lower.contains("[warning]") || lower.starts_with("warning:"));
        if !is_err && !is_warn {
            continue;
        }
        // "[2026-12-15 08:00:00.123] [0x1] [warning] text" → "text"
        let text = l.rsplit_once(']').map(|(_, t)| t).unwrap_or(l);
        let text = text.trim().trim_start_matches("error:").trim_start_matches("warning:").trim();
        let text = text.strip_prefix(':').unwrap_or(text).trim();
        if text.is_empty() || text.len() > 400 || is_noise(text) {
            continue;
        }
        let list = if is_err { &mut errors } else { &mut warnings };
        if !list.iter().any(|x: &String| x == text) {
            list.push(text.to_string());
        }
    }
    (warnings, errors)
}

/// Log lines about the slicer's own setup, not the print.
fn is_noise(t: &str) -> bool {
    let l = t.to_ascii_lowercase();
    ["opengl", "font", "locale", "language", "network", "plugin", "datadir", "gtk", "theme", "user_presets", "can not find", "load_from_json", "xdg_runtime_dir"].iter().any(|w| l.contains(w))
}

/// Orca's exit code as it means it: its codes are negative, which Mac and
/// Linux report as 256 minus the code (Windows keeps the sign).
pub(crate) fn orca_code(code: i32) -> i32 {
    if (128..=255).contains(&code) {
        code - 256
    } else {
        code
    }
}

pub(crate) const MIX_TEMP_REFUSED: &str = "The filaments on a plate need temperatures too far apart, so the slicer stopped. If they can print together, tick \"Let filaments with different temperatures print together\" and slice again.";

/// Whether the filaments a project uses are all one material (PETG and a
/// high-speed PETG, say): their temperatures differ, but they print together.
pub(crate) fn one_material(info: &spoolbook_slicers::project::ProjectInfo) -> bool {
    let used: Vec<String> = info
        .types
        .iter()
        .enumerate()
        .filter(|(i, _)| info.used.get(*i).copied().unwrap_or(true))
        .map(|(_, t)| t.trim().to_ascii_uppercase())
        .filter(|t| !t.is_empty())
        .collect();
    used.len() > 1 && used.iter().all(|t| *t == used[0])
}

/// Why an Orca-family slicer stopped, in plain words, by its exit code
/// (`CLI_*` in its source); the same on every computer.
pub(crate) fn orca_error(code: i32) -> Option<&'static str> {
    Some(match code {
        -2 => "The slicer didn't accept SpoolBook's command line. It may be too old or too new for this version of SpoolBook.",
        -3 => "The slicer couldn't find the project file.",
        -5 => "The slicer couldn't read the settings in the project.",
        -6 => "The slicer couldn't read the models in the project.",
        -14 => "The slicer ran out of memory. Try a model with fewer faces.",
        -15 | -16 => "The slicer doesn't support the project's printer.",
        -17 => "The project's process settings aren't made for its printer.",
        -18 => "The project has a setting with a value the slicer won't take.",
        -20 => "The printer's bed is smaller than the one the project was set up for.",
        -24 => "The project was saved by a newer or test version of the slicer.",
        -25 => "The slicer couldn't write the plate's statistics.",
        -50 | -60 => "There's nothing to slice: the plate is empty, or nothing on it is printable and fully on the bed.",
        -51 => "Some slicing settings in the project don't work together. Open it in the slicer to see which.",
        -52 => "Some objects hang over the edge of the bed.",
        -58 => "A plate took too long to slice. Try a simpler model or thicker layers.",
        -59 => "A plate has too many faces. Try a simpler model.",
        -61 => "A filament doesn't suit the build plate the project uses.",
        -62 => MIX_TEMP_REFUSED,
        -63 | -64 => "Objects collide while printing. Open the project in the slicer to see where.",
        -65 => "Some settings can't be used with spiral vase mode.",
        -66 | -68 => "Some filaments can't be printed by the nozzle they're mapped to.",
        -67 => "Only one TPU filament can be used in a print.",
        -69 => "A mixed filament isn't set up right.",
        -100 => "The slicer couldn't slice the model. Open the project in the slicer to see why.",
        -101 => "The sliced paths run into each other (often the prime tower). Try moving the prime tower away from the models.",
        -102 => "The sliced paths reach a part of the bed this printer's nozzles can't print.",
        _ => return None,
    })
}

/// The settings Orca's check turned down, as it prints them after
/// "Param values in 3mf/config error:" ("key: reason" lines).
pub(crate) fn bad_settings(output: &str) -> Vec<(String, String)> {
    let mut out = Vec::new();
    let mut on = false;
    for line in output.lines() {
        let l = line.trim();
        if l.contains("Param values in 3mf/config error") {
            on = true;
            continue;
        }
        if !on {
            continue;
        }
        match l.split_once(": ") {
            Some((k, why)) if !k.is_empty() && k.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') => {
                let pair = (k.to_string(), why.trim().to_string());
                if !out.contains(&pair) {
                    out.push(pair);
                }
            }
            _ => on = false,
        }
    }
    out
}

/// Values Orca's command line turns down although its own presets ship them
/// and its window slices them, set right in the copy that's sliced, only
/// where the print doesn't use them. Returns the settings changed.
///
/// - `retraction_distances_when_cut` must be 10–18 for the command line, but
///   Orca's Anycubic Kobra S1 Max presets (2.5.4) carry 0. It's only used with
///   long retraction when cutting, which those presets have off.
pub(crate) fn cli_safe_config(cfg: &mut serde_json::Map<String, serde_json::Value>) -> Vec<String> {
    use serde_json::Value;
    let off = |v: &Value| matches!(v.as_str(), Some("0" | "false" | "nil" | "")) || v.as_i64() == Some(0) || v.as_bool() == Some(false);
    let long_off = cfg.get("enable_long_retraction_when_cut").map(off).unwrap_or(true)
        || cfg.get("long_retractions_when_cut").and_then(|v| v.as_array()).map(|a| a.iter().all(off)).unwrap_or(false);
    let mut changed = Vec::new();
    if long_off {
        if let Some(Value::Array(a)) = cfg.get_mut("retraction_distances_when_cut") {
            let mut any = false;
            for x in a.iter_mut() {
                let n = x.as_str().and_then(|s| s.trim().parse::<f64>().ok()).or(x.as_f64());
                if n.map(|n| !(10.0..=18.0).contains(&n)).unwrap_or(false) {
                    *x = Value::String("18".into());
                    any = true;
                }
            }
            if any {
                changed.push("retraction_distances_when_cut".to_string());
            }
        }
    }
    // Orca's command line refreshes every printer setting the project doesn't
    // list as its own from the printer's system preset (which has the 0 again),
    // so list them as the project's own: the printer's entry is the last one.
    if !changed.is_empty() {
        if let Some(Value::Array(diffs)) = cfg.get_mut("different_settings_to_system") {
            if let Some(Value::String(last)) = diffs.last_mut() {
                for k in &changed {
                    if !last.split(';').any(|x| x == k) {
                        if !last.is_empty() {
                            last.push(';');
                        }
                        last.push_str(k);
                    }
                }
            }
        }
    }
    changed
}

/// Applies `cli_safe_config` to a project file in place (the slice's copy).
fn make_cli_safe(project: &Path) -> Vec<String> {
    use spoolbook_slicers::project::{unzip, zip_deflated, zip_names};
    const CFG: &str = "Metadata/project_settings.config";
    let Ok(bytes) = std::fs::read(project) else { return Vec::new() };
    let Some(mut cfg) = unzip(&bytes, CFG).and_then(|b| serde_json::from_slice::<serde_json::Map<String, serde_json::Value>>(&b).ok()) else { return Vec::new() };
    let changed = cli_safe_config(&mut cfg);
    if changed.is_empty() {
        return changed;
    }
    let Some(names) = zip_names(&bytes) else { return Vec::new() };
    let Ok(new_cfg) = serde_json::to_vec_pretty(&cfg) else { return Vec::new() };
    let mut files: Vec<(String, Vec<u8>)> = Vec::new();
    for n in names {
        let data = if n == CFG { new_cfg.clone() } else { match unzip(&bytes, &n) { Some(d) => d, None => return Vec::new() } };
        files.push((n, data));
    }
    let refs: Vec<(&str, &[u8])> = files.iter().map(|(n, d)| (n.as_str(), d.as_slice())).collect();
    match std::fs::write(project, zip_deflated(&refs)) {
        Ok(()) => changed,
        Err(_) => Vec::new(),
    }
}

/// What `result.json` (Orca on Linux) says: its code, its words, and the
/// warnings it noted for each plate.
pub(crate) fn read_result(text: &str) -> Option<(i32, String, Vec<String>)> {
    let v: serde_json::Value = serde_json::from_str(text).ok()?;
    let code = v.get("return_code")?.as_i64()? as i32;
    let words = v.get("error_string").and_then(|x| x.as_str()).unwrap_or("").trim().to_string();
    let warns = v
        .get("sliced_plates")
        .and_then(|x| x.as_array())
        .map(|a| a.iter().filter_map(|p| p.get("warning_message").and_then(|m| m.as_str())).flat_map(|m| m.lines().map(|l| l.trim().to_string())).filter(|l| !l.is_empty()).collect())
        .unwrap_or_default();
    Some((code, words, warns))
}

/// Whether a slice worked, and if not, why: the result file's reason, then
/// the exit code's, then the slicer's last error line. Warnings never fail it.
pub(crate) fn outcome(code: Option<i32>, made: bool, result: Option<&(i32, String, Vec<String>)>, log_errors: &[String], bad: &[(String, String)]) -> Result<(), String> {
    let rc = result.map(|r| r.0).or(code.map(orca_code));
    if rc == Some(0) && made {
        return Ok(());
    }
    if !bad.is_empty() {
        let list = bad.iter().map(|(k, why)| format!("{k} ({why})")).collect::<Vec<_>>().join("; ");
        return Err(format!("The slicer won't take {} in the project: {list}. Change {} in the slicer, save the project, and slice again.", if bad.len() == 1 { "a setting" } else { "some settings" }, if bad.len() == 1 { "it" } else { "them" }));
    }
    if let Some(words) = rc.filter(|c| *c != 0).and_then(orca_error) {
        return Err(words.to_string());
    }
    if let Some((c, words, _)) = result {
        if *c != 0 && !words.is_empty() {
            return Err(words.clone());
        }
    }
    Err(log_errors.last().cloned().unwrap_or_else(|| match code {
        Some(0) => "The slicer finished but made no file. Open the project in the slicer to see why.".into(),
        Some(c) => format!("The slicer stopped with code {} and made no file. Open the project in the slicer to see why.", orca_code(c)),
        None => "The slicer stopped without making a file.".into(),
    }))
}

/// One line of Orca's progress pipe, applied to a status: overall percent
/// (never going back), the stage in its words, the plate, and warnings.
pub(crate) fn apply_progress(s: &mut SliceStatus, line: &str) -> bool {
    let Ok(v) = serde_json::from_str::<serde_json::Value>(line.trim()) else { return false };
    if let Some(p) = v.get("total_percent").and_then(|x| x.as_f64()) {
        let p = (p as f32).clamp(0.0, 100.0);
        s.percent = Some(s.percent.map_or(p, |old| old.max(p)));
    }
    if let Some(n) = v.get("plate_count").and_then(|x| x.as_u64()).filter(|n| *n > 0) {
        s.plate_count = n as u32;
    }
    if let Some(i) = v.get("plate_index").and_then(|x| x.as_u64()).filter(|i| *i > 0) {
        s.plate = i as u32;
    }
    if let Some(w) = v.get("warning").and_then(|x| x.as_str()) {
        for l in w.lines().map(str::trim).filter(|l| !l.is_empty()).map(plain_warning) {
            if !s.warnings.iter().any(|x| x == l) {
                s.warnings.push(l.to_string());
            }
        }
    } else if let Some(m) = v.get("message").and_then(|x| x.as_str()).map(str::trim).filter(|m| !m.is_empty()) {
        s.stage = match m {
            "Start to load files" => "Opening the project".into(),
            "Slicing finished" => "Writing the G-code".into(),
            "Exporting 3mf" => "Saving the sliced project".into(),
            m => m.to_string(),
        };
    }
    true
}

/// A slicer warning in plain words, where SpoolBook knows it.
pub(crate) fn plain_warning(w: &str) -> &str {
    if w.starts_with("Selected nozzle temperatures are incompatible") {
        "These filaments print at temperatures far apart. Watch the first layers and the filament changes."
    } else {
        w
    }
}

/// Progress from the files the slicer leaves, when it sends none: each plate's
/// G-code appears as it's done.
pub(crate) fn progress_from_files(s: &mut SliceStatus, out_dir: &Path) {
    let done = std::fs::read_dir(out_dir)
        .map(|d| d.flatten().filter(|e| e.file_name().to_str().map(|n| n.starts_with("plate_") && n.ends_with(".gcode")).unwrap_or(false)).count() as u32)
        .unwrap_or(0);
    let n = s.plate_count;
    if n > 0 && done >= n {
        s.stage = "Saving the sliced project".into();
        s.plate = n;
        s.percent = Some(95.0);
    } else if n > 1 {
        s.plate = done + 1;
        s.stage = format!("Slicing plate {} of {n}", done + 1);
        s.percent = Some(done as f32 * 95.0 / n as f32);
    }
}

/// Each plate's statistics (`plate_N.statistics.json`), in plate order.
pub(crate) fn read_stats(out_dir: &Path) -> Vec<PlateStats> {
    let mut all: Vec<PlateStats> = std::fs::read_dir(out_dir)
        .map(|d| {
            d.flatten()
                .filter_map(|e| {
                    let name = e.file_name().to_string_lossy().into_owned();
                    let n: u32 = name.strip_prefix("plate_")?.strip_suffix(".statistics.json")?.parse().ok()?;
                    plate_stats(n, &std::fs::read_to_string(e.path()).ok()?)
                })
                .collect()
        })
        .unwrap_or_default();
    all.sort_by_key(|p| p.plate);
    all
}

/// One plate's statistics file (format version 1).
pub(crate) fn plate_stats(plate: u32, text: &str) -> Option<PlateStats> {
    let v: serde_json::Value = serde_json::from_str(text).ok()?;
    if v.get("version").and_then(|x| x.as_u64()) != Some(1) {
        return None;
    }
    let s = v.get("summary")?;
    let f = |o: &serde_json::Value, k: &str| o.get(k).and_then(|x| x.as_f64()).unwrap_or(0.0);
    let part = |o: &serde_json::Value, k: &str| o.get(k).map(|p| f(p, "weight")).unwrap_or(0.0);
    let fil: Vec<&serde_json::Value> = s.get("filaments").and_then(|x| x.as_array()).map(|a| a.iter().collect()).unwrap_or_default();
    Some(PlateStats {
        plate,
        time_s: f(s, "time"),
        grams: f(s, "weight"),
        cost: f(s, "filament_cost"),
        layers: s.get("layer_count").and_then(|x| x.as_u64()).unwrap_or(0),
        filament_changes: s.get("filament_changes").and_then(|x| x.as_u64()).unwrap_or(0),
        support_g: fil.iter().map(|x| part(x, "support")).sum(),
        tower_g: fil.iter().map(|x| part(x, "prime_tower")).sum(),
        flush_g: fil.iter().map(|x| part(x, "flush")).sum(),
        filaments: fil.iter().map(|x| FilamentUse { id: x.get("id").and_then(|i| i.as_u64()).unwrap_or(0), grams: f(x, "weight"), meters: f(x, "length") / 1000.0 }).collect(),
        objects: v
            .get("objects")
            .and_then(|x| x.as_array())
            .map(|a| a.iter().map(|o| ObjectUse { name: o.get("name").and_then(|n| n.as_str()).unwrap_or("").to_string(), grams: f(o, "weight"), support_g: f(o, "support_weight") }).collect())
            .unwrap_or_default(),
    })
}

/// A named pipe for the slicer's progress, opened to read without waiting,
/// so the slicer (which opens it without waiting too) finds a reader.
#[cfg(target_os = "linux")]
fn progress_pipe(path: &Path) -> Option<std::fs::File> {
    use std::os::unix::ffi::OsStrExt;
    use std::os::unix::fs::OpenOptionsExt;
    let c = std::ffi::CString::new(path.as_os_str().as_bytes()).ok()?;
    // SAFETY: a valid, NUL-terminated path.
    if unsafe { libc::mkfifo(c.as_ptr(), 0o600) } != 0 {
        return None;
    }
    std::fs::OpenOptions::new().read(true).custom_flags(libc::O_NONBLOCK).open(path).ok()
}

#[cfg(not(target_os = "linux"))]
fn progress_pipe(_: &Path) -> Option<std::fs::File> {
    None
}

/// What's waiting in the pipe, as whole lines (a part line waits in `rest`).
fn read_lines(pipe: &mut std::fs::File, rest: &mut String) -> Vec<String> {
    use std::io::Read;
    let mut buf = [0u8; 8192];
    loop {
        match pipe.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => rest.push_str(&String::from_utf8_lossy(&buf[..n])),
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(_) => break,
        }
    }
    let mut lines = Vec::new();
    while let Some(i) = rest.find('\n') {
        lines.push(rest[..i].to_string());
        rest.drain(..=i);
    }
    lines
}

/// Starts a slice in the background; returns its job id.
#[allow(clippy::too_many_arguments)]
/// `mix_temp`: you said filaments with far-apart temperatures may print together.
pub(crate) fn start(program: PathBuf, slicer: &str, input: &Path, artifact: &str, source: &str, plate: u32, strict: bool, mix_temp: bool, from_rev: Option<String>) -> Result<String, String> {
    let mut all = jobs().lock().unwrap();
    if let Some(j) = all.values().find(|j| j.status.state == "running") {
        return Err(format!("{} is already slicing {}. Wait for it, or cancel it first.", j.status.slicer, j.status.source));
    }
    let job = format!("s{}", std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0));
    let tmp = std::env::temp_dir().join("spoolbook-slice").join(&job);
    std::fs::create_dir_all(&tmp).map_err(|e| format!("Couldn't make a folder to slice in: {e}"))?;
    // A copy: the slicer never opens the kept file.
    let copy = tmp.join("project.3mf");
    std::fs::copy(input, &copy).map_err(|e| format!("Couldn't copy the project to slice: {e}"))?;
    make_cli_safe(&copy);
    let name = out_name(source, plate);
    let out_dir = tmp.join("out");
    std::fs::create_dir_all(&out_dir).map_err(|e| e.to_string())?;
    let can = caps(&program);
    let pipe_path = tmp.join("progress.pipe");
    let pipe = if can.pipe { progress_pipe(&pipe_path) } else { None };
    // How many plates, so progress can count them when the slicer doesn't say.
    let info = std::fs::read(&copy).ok().and_then(|b| spoolbook_slicers::project::read_project(&b).ok());
    let plate_count = if plate > 0 { 1 } else { info.as_ref().map(|i| i.plates as u32).unwrap_or(0) };
    // One material at different temperatures (two PETGs) always may.
    let mix = can.mix_temp && (mix_temp || info.as_ref().map(one_material).unwrap_or(false));
    let child = Command::new(&program)
        .args(args(&copy, &out_dir, "slice.gcode.3mf", plate, strict, pipe.as_ref().map(|_| pipe_path.as_path()), can.statistics, mix))
        .current_dir(&tmp)
        .stdin(Stdio::null())
        .stdout(std::fs::File::create(tmp.join("out.log")).map_err(|e| e.to_string())?)
        .stderr(std::fs::File::create(tmp.join("err.log")).map_err(|e| e.to_string())?)
        .spawn()
        .map_err(|e| format!("Couldn't start {}: {e}", crate::slicers::name_of(slicer)))?;
    let child = Arc::new(Mutex::new(child));
    all.insert(
        job.clone(),
        Job {
            status: SliceStatus { job: job.clone(), state: "running".into(), artifact: artifact.into(), source: source.into(), slicer: crate::slicers::name_of(slicer).into(), stage: "Slicing".into(), plate_count, ..Default::default() },
            started: Instant::now(),
            child: Some(child.clone()),
            output: None,
            name,
            from_rev,
            tmp: tmp.clone(),
        },
    );
    drop(all);
    let id = job.clone();
    std::thread::spawn(move || watch(&id, child, &tmp, &out_dir, pipe));
    Ok(job)
}

/// Follows the slicer's progress while it runs, then notes what it made or why not.
fn watch(job: &str, child: Arc<Mutex<Child>>, tmp: &Path, out_dir: &Path, mut pipe: Option<std::fs::File>) {
    let started = Instant::now();
    let mut rest = String::new();
    let mut heard = false;
    let mut follow = |rest: &mut String, heard: &mut bool| {
        let lines = pipe.as_mut().map(|p| read_lines(p, rest)).unwrap_or_default();
        let mut all = jobs().lock().unwrap();
        let Some(j) = all.get_mut(job).filter(|j| j.status.state == "running") else { return };
        for l in &lines {
            *heard |= apply_progress(&mut j.status, l);
        }
        if !*heard {
            progress_from_files(&mut j.status, out_dir);
        }
    };
    let code = loop {
        let done = child.lock().unwrap().try_wait();
        match done {
            Ok(Some(s)) => break s.code(),
            Ok(None) if started.elapsed() > TIME_LIMIT => {
                let _ = child.lock().unwrap().kill();
                let mut all = jobs().lock().unwrap();
                if let Some(j) = all.get_mut(job) {
                    j.status.state = "failed".into();
                    j.status.error = format!("The slice took over {} minutes, so SpoolBook stopped it. Try it in the slicer to see what's slow.", TIME_LIMIT.as_secs() / 60);
                    j.child = None;
                }
                return;
            }
            Ok(None) => {
                follow(&mut rest, &mut heard);
                std::thread::sleep(Duration::from_millis(400));
            }
            Err(_) => break None,
        }
    };
    follow(&mut rest, &mut heard);
    let text = [std::fs::read_to_string(tmp.join("err.log")).unwrap_or_default(), std::fs::read_to_string(tmp.join("out.log")).unwrap_or_default()].join("\n");
    let (warnings, errors) = notes_from(&text);
    let result = std::fs::read_to_string(out_dir.join("result.json")).ok().and_then(|t| read_result(&t));
    let made = out_dir.join("slice.gcode.3mf");
    let stats = read_stats(out_dir);
    let mut all = jobs().lock().unwrap();
    let Some(j) = all.get_mut(job) else { return };
    j.child = None;
    if j.status.state == "cancelled" {
        return;
    }
    for w in warnings.into_iter().chain(result.iter().flat_map(|r| r.2.iter().cloned())) {
        if !j.status.warnings.contains(&w) {
            j.status.warnings.push(w);
        }
    }
    match outcome(code, made.is_file(), result.as_ref(), &errors, &bad_settings(&text)) {
        Ok(()) => {
            j.output = Some(made);
            j.status.stage = "Keeping it in the Vault".into();
            j.status.percent = Some(99.0);
            j.status.plates = stats;
        }
        Err(e) => {
            j.status.state = "failed".into();
            j.status.error = e;
        }
    }
}

/// Where a job is. A finished slice is kept in the model by `keep`, once.
pub(crate) fn status(job: &str, keep: impl FnOnce(&Path, &str, Option<String>) -> Result<String, String>) -> Result<SliceStatus, String> {
    let (output, name, from_rev) = {
        let mut all = jobs().lock().unwrap();
        let j = all.get_mut(job).ok_or("That slice isn't known here any more.")?;
        if j.status.state == "running" {
            j.status.seconds = j.started.elapsed().as_secs();
        }
        match j.output.take() {
            Some(o) if j.status.state == "running" => (o, j.name.clone(), j.from_rev.clone()),
            _ => return Ok(j.status.clone()),
        }
    };
    let kept = keep(&output, &name, from_rev);
    let mut all = jobs().lock().unwrap();
    let j = all.get_mut(job).ok_or("That slice isn't known here any more.")?;
    match kept {
        Ok(file) => {
            j.status.state = "done".into();
            j.status.file = file;
            j.status.stage.clear();
            j.status.percent = Some(100.0);
        }
        Err(e) => {
            j.status.state = "failed".into();
            j.status.error = format!("Sliced, but it couldn't be kept in the Vault: {e}");
        }
    }
    let _ = std::fs::remove_dir_all(&j.tmp);
    Ok(j.status.clone())
}

/// Stops a running slice.
pub(crate) fn cancel(job: &str) -> Result<SliceStatus, String> {
    let mut all = jobs().lock().unwrap();
    let j = all.get_mut(job).ok_or("That slice isn't known here any more.")?;
    if j.status.state == "running" {
        if let Some(c) = j.child.take() {
            let _ = c.lock().unwrap().kill();
        }
        j.status.state = "cancelled".into();
        j.output = None;
        let _ = std::fs::remove_dir_all(&j.tmp);
    }
    Ok(j.status.clone())
}

/// The slice running now, if any (so a page opened later can show it).
pub(crate) fn current() -> Option<SliceStatus> {
    let all = jobs().lock().unwrap();
    all.values().find(|j| j.status.state == "running").map(|j| {
        let mut s = j.status.clone();
        s.seconds = j.started.elapsed().as_secs();
        s
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn command_line_slices_a_copy_into_a_project_with_gcode() {
        let a: Vec<String> = args(Path::new("/t/project.3mf"), Path::new("/t/out"), "slice.gcode.3mf", 0, false, None, false, false).iter().map(|s| s.to_string_lossy().into_owned()).collect();
        assert_eq!(a[..6], ["--slice", "0", "--outputdir", "/t/out", "--export-3mf", "slice.gcode.3mf"]);
        assert_eq!(a.last().unwrap(), "/t/project.3mf");
        assert!(!a.contains(&"--strict".to_string()));
        // Never the slicer's presets: no settings files are loaded.
        assert!(!a.iter().any(|x| x.starts_with("--load")));
        let s: Vec<String> = args(Path::new("p.3mf"), Path::new("o"), "x", 2, true, None, false, false).iter().map(|s| s.to_string_lossy().into_owned()).collect();
        assert!(s.contains(&"--strict".to_string()) && s[1] == "2");
        assert!(!s.contains(&"--pipe".to_string()) && !s.contains(&"--export-statistics".to_string()), "new flags only when the slicer lists them");
        let s: Vec<String> = args(Path::new("p.3mf"), Path::new("o"), "x", 0, false, Some(Path::new("/t/progress.pipe")), true, true).iter().map(|s| s.to_string_lossy().into_owned()).collect();
        let at = s.iter().position(|x| x == "--pipe").unwrap();
        assert_eq!(s[at + 1], "/t/progress.pipe");
        assert!(s.contains(&"--export-statistics".to_string()) && s.contains(&"--allow-mix-temp".to_string()));
        assert_eq!(s.last().unwrap(), "p.3mf", "the project comes last");
    }

    #[test]
    fn what_the_slicer_offers_comes_from_its_help() {
        // OrcaSlicer 2.5.4's --help, cut down.
        let orca = " --allow-mix-temp    Allow filaments with high/low temperature to be printed together.\n --export-statistics Write the statistics of each sliced plate as JSON\n --pipe pipename     Send progress to pipe.\n --strict            Exit non-zero";
        assert_eq!(caps_from_help(orca), Caps { pipe: true, statistics: true, mix_temp: true });
        assert_eq!(caps_from_help(" --pipe pipename     Send progress to pipe."), Caps { pipe: true, ..Default::default() });
        assert_eq!(caps_from_help(""), Caps::default());
    }

    #[test]
    fn progress_follows_orcas_pipe() {
        // Lines OrcaSlicer 2.5.4 sent slicing a two-object plate.
        let mut s = SliceStatus::default();
        for l in [
            r#"{"message":"Start to load files","plate_count":0,"plate_index":0,"plate_percent":1,"total_percent":1}"#,
            r#"{"message":"Slicing begins","plate_count":1,"plate_index":1,"plate_percent":4,"total_percent":6}"#,
            r#"{"message":"Generating walls","plate_count":1,"plate_index":1,"plate_percent":15,"total_percent":16}"#,
        ] {
            assert!(apply_progress(&mut s, l));
        }
        assert_eq!((s.stage.as_str(), s.percent, s.plate, s.plate_count), ("Generating walls", Some(16.0), 1, 1));
        apply_progress(&mut s, r#"{"warning":"Object a.stl can't be printed without supports.\nFloating regions","plate_count":1,"plate_index":1,"plate_percent":15,"total_percent":10}"#);
        assert_eq!(s.stage, "Generating walls", "a warning isn't a stage");
        assert_eq!(s.percent, Some(16.0), "never goes back");
        assert_eq!(s.warnings, vec!["Object a.stl can't be printed without supports.", "Floating regions"]);
        apply_progress(&mut s, r#"{"message":"Exporting 3mf","plate_count":1,"plate_index":0,"plate_percent":97,"total_percent":97}"#);
        assert_eq!((s.stage.as_str(), s.plate), ("Saving the sliced project", 1));
        assert!(!apply_progress(&mut s, "not json"));
        apply_progress(&mut s, r#"{"warning":"Selected nozzle temperatures are incompatible. Each filament's nozzle temperature must fall within the recommended nozzle temperature range of the other filaments.","total_percent":40}"#);
        assert!(s.warnings.last().unwrap().starts_with("These filaments print at temperatures far apart"));
    }

    #[test]
    fn without_a_pipe_progress_counts_plates() {
        let d = tempfile::tempdir().unwrap();
        let mut s = SliceStatus { plate_count: 3, ..Default::default() };
        progress_from_files(&mut s, d.path());
        assert_eq!((s.stage.as_str(), s.plate, s.percent), ("Slicing plate 1 of 3", 1, Some(0.0)));
        std::fs::write(d.path().join("plate_1.gcode"), "G1").unwrap();
        progress_from_files(&mut s, d.path());
        assert_eq!((s.stage.as_str(), s.plate), ("Slicing plate 2 of 3", 2));
        for n in 2..=3 {
            std::fs::write(d.path().join(format!("plate_{n}.gcode")), "G1").unwrap();
        }
        progress_from_files(&mut s, d.path());
        assert_eq!(s.stage, "Saving the sliced project");
        // One plate: only the end is known.
        let mut one = SliceStatus { stage: "Slicing".into(), plate_count: 1, ..Default::default() };
        progress_from_files(&mut one, tempfile::tempdir().unwrap().path());
        assert_eq!((one.stage.as_str(), one.percent), ("Slicing", None));
    }

    #[test]
    fn only_the_exit_code_or_result_fails_a_slice() {
        let errs = vec!["XDG noise".to_string()];
        // Warnings and error-looking lines don't fail a slice that made its file.
        assert_eq!(outcome(Some(0), true, None, &errs, &[]), Ok(()));
        // Orca's -17, as Linux and Mac report it (239) and as Windows does.
        let want = Err("The project's process settings aren't made for its printer.".to_string());
        assert_eq!(outcome(Some(239), false, None, &errs, &[]), want);
        assert_eq!(outcome(Some(-17), false, None, &errs, &[]), want);
        // result.json (Linux) wins over the exit code.
        let r = read_result(r#"{"error_string": "The selected printer is not compatible with the process preset in the 3mf.", "return_code": -17, "sliced_plates": [{"id": 1, "warning_message": ""}]}"#).unwrap();
        assert_eq!(outcome(Some(1), false, Some(&r), &errs, &[]), want);
        let odd = (-999, "Something new.".to_string(), vec![]);
        assert_eq!(outcome(Some(1), false, Some(&odd), &errs, &[]), Err("Something new.".into()));
        // Nothing better: the last error line, then the code.
        assert_eq!(outcome(Some(3), false, None, &errs, &[]), Err("XDG noise".into()));
        assert!(outcome(Some(3), false, None, &[], &[]).unwrap_err().contains("code 3"));
        assert!(outcome(Some(0), false, None, &[], &[]).unwrap_err().contains("made no file"));
        let ok = read_result(r#"{"error_string": "Success.", "return_code": 0, "sliced_plates": [{"id": 1, "warning_message": "Floating cantilever\n"}]}"#).unwrap();
        assert_eq!(ok.2, vec!["Floating cantilever"]);
        assert_eq!(outcome(Some(0), true, Some(&ok), &[], &[]), Ok(()));
    }

    /// A real slice: `SPOOLBOOK_ORCA_BIN=/path/to/orca-slicer SPOOLBOOK_SLICE_PROJECT=/path/to/project.3mf
    /// cargo test --lib real_orca -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn real_orca_slices_with_progress() {
        let (Ok(bin), Ok(project)) = (std::env::var("SPOOLBOOK_ORCA_BIN"), std::env::var("SPOOLBOOK_SLICE_PROJECT")) else { return };
        println!("{:?}", caps(Path::new(&bin)));
        let job = start(PathBuf::from(bin), "orcaslicer", Path::new(&project), "a1", "real.3mf", 0, false, std::env::var("SPOOLBOOK_MIX_TEMP").is_ok(), None).unwrap();
        let mut seen = Vec::new();
        loop {
            let s = status(&job, |p, name, _| {
                assert!(p.is_file());
                Ok(format!("sliced/{name}"))
            })
            .unwrap();
            let line = format!("{} {:?} plate {}/{} {}", s.state, s.percent, s.plate, s.plate_count, s.stage);
            if seen.last() != Some(&line) {
                println!("{line}");
                seen.push(line);
            }
            if s.state != "running" {
                assert_eq!(s.state, "done", "{}", s.error);
                println!("warnings {:?}\nplates {:#?}", s.warnings, s.plates);
                break;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
    }

    #[test]
    fn unused_values_the_command_line_refuses_are_set_right() {
        use serde_json::json;
        // As Orca 2.5.4's Kobra S1 Max preset leaves them, in a project Orca saved.
        let mut cfg = json!({"enable_long_retraction_when_cut": "0", "long_retractions_when_cut": ["0"], "retraction_distances_when_cut": ["0"], "filament_retraction_distances_when_cut": ["nil", "nil"],
            "different_settings_to_system": ["top_shell_layers", "", "", "host_type"]}).as_object().unwrap().clone();
        assert_eq!(cli_safe_config(&mut cfg), vec!["retraction_distances_when_cut"]);
        assert_eq!(cfg["retraction_distances_when_cut"], json!(["18"]));
        // Listed as the printer's own, or Orca takes it back from the system preset.
        assert_eq!(cfg["different_settings_to_system"], json!(["top_shell_layers", "", "", "host_type;retraction_distances_when_cut"]));
        let mut empty = json!({"retraction_distances_when_cut": ["0"], "different_settings_to_system": ["", ""]}).as_object().unwrap().clone();
        cli_safe_config(&mut empty);
        assert_eq!(empty["different_settings_to_system"], json!(["", "retraction_distances_when_cut"]));
        assert_eq!(cfg["filament_retraction_distances_when_cut"], json!(["nil", "nil"]));
        // In use: left for the slicer to name.
        let mut on = json!({"enable_long_retraction_when_cut": "2", "long_retractions_when_cut": ["1"], "retraction_distances_when_cut": ["0"]}).as_object().unwrap().clone();
        assert!(cli_safe_config(&mut on).is_empty());
        let mut fine = json!({"enable_long_retraction_when_cut": "0", "retraction_distances_when_cut": ["12"]}).as_object().unwrap().clone();
        assert!(cli_safe_config(&mut fine).is_empty());
        // The whole file: only the settings change.
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("project.3mf");
        let settings = serde_json::to_vec(&json!({"enable_long_retraction_when_cut": "0", "retraction_distances_when_cut": ["0"], "layer_height": "0.16"})).unwrap();
        std::fs::write(&p, spoolbook_slicers::project::zip_deflated(&[("3D/3dmodel.model", b"<model/>"), ("Metadata/project_settings.config", &settings)])).unwrap();
        assert_eq!(make_cli_safe(&p), vec!["retraction_distances_when_cut"]);
        let b = std::fs::read(&p).unwrap();
        let cfg: serde_json::Value = serde_json::from_slice(&spoolbook_slicers::project::unzip(&b, "Metadata/project_settings.config").unwrap()).unwrap();
        assert_eq!((cfg["retraction_distances_when_cut"].clone(), cfg["layer_height"].clone()), (json!(["18"]), json!("0.16")));
        assert_eq!(spoolbook_slicers::project::unzip(&b, "3D/3dmodel.model").unwrap(), b"<model/>");
        assert!(make_cli_safe(&p).is_empty(), "nothing left to change");
    }

    #[test]
    fn one_material_at_different_temperatures_may_mix() {
        use spoolbook_slicers::project::ProjectInfo;
        // Ryan's 3-button test: TPU (unused), JAYO HS PETG, PLA (unused), Anycubic PETG.
        let mut info = ProjectInfo { types: ["TPU", "PETG", "PLA", "PETG"].map(String::from).to_vec(), used: vec![false, true, false, true], ..Default::default() };
        assert!(one_material(&info));
        info.used[2] = true;
        assert!(!one_material(&info), "PLA with PETG is your call");
        assert!(!one_material(&ProjectInfo { types: vec!["PETG".into()], used: vec![true], ..Default::default() }), "one filament has nothing to mix");
    }

    #[test]
    fn a_turned_down_setting_is_named() {
        // As OrcaSlicer 2.5.4 prints it before exiting with -18.
        let err = "Param values in 3mf/config error: \ntop_surface_speed: -1 not in range [0, 1e+06]\nlayer_height: invalid value 0.000000\nrun found error, return -18, exit...\n";
        let bad = bad_settings(err);
        assert_eq!(bad, vec![("top_surface_speed".to_string(), "-1 not in range [0, 1e+06]".to_string()), ("layer_height".to_string(), "invalid value 0.000000".to_string())]);
        let e = outcome(Some(238), false, None, &[], &bad).unwrap_err();
        assert!(e.contains("top_surface_speed (-1 not in range [0, 1e+06]); layer_height"), "{e}");
        assert!(bad_settings("top_surface_speed: 5").is_empty(), "only after Orca's heading");
    }

    #[test]
    fn plate_statistics_are_read() {
        let d = tempfile::tempdir().unwrap();
        // Cut from OrcaSlicer 2.5.4's plate_1.statistics.json.
        let one = r#"{"version": 1, "generator": "OrcaSlicer 2.5.4", "summary": {"time": 2714.839, "layer_count": 300, "weight": 36.1385, "filament_cost": 0.58, "filament_changes": 0,
            "filaments": [{"id": 1, "length": 11924.32, "weight": 36.1385, "model": {"weight": 34.0}, "support": {"weight": 1.5}, "prime_tower": {"weight": 0.0}, "flush": {"weight": 0.6385}}]},
            "layers": [], "objects": [{"name": "ball.stl", "instance": 0, "weight": 32.3777, "support_weight": 1.5}]}"#;
        std::fs::write(d.path().join("plate_2.statistics.json"), one.replace("2714.839", "60")).unwrap();
        std::fs::write(d.path().join("plate_1.statistics.json"), one).unwrap();
        std::fs::write(d.path().join("plate_3.statistics.json"), r#"{"version": 2}"#).unwrap();
        let all = read_stats(d.path());
        assert_eq!(all.iter().map(|p| p.plate).collect::<Vec<_>>(), vec![1, 2], "a newer format is skipped, not misread");
        let p = &all[0];
        assert_eq!((p.time_s, p.grams, p.layers, p.support_g, p.flush_g), (2714.839, 36.1385, 300, 1.5, 0.6385));
        assert_eq!(p.filaments, vec![FilamentUse { id: 1, grams: 36.1385, meters: 11.92432 }]);
        assert_eq!(p.objects[0].name, "ball.stl");
    }

    #[test]
    fn slices_are_named_for_the_project() {
        assert_eq!(out_name("3-button-test-print_AC-KobraS1M.3mf", 0), "3-button-test-print_AC-KobraS1M.gcode.3mf");
        assert_eq!(out_name(".spoolbook/work/bin_BL-A1.3mf", 2), "bin_BL-A1_plate2.gcode.3mf");
    }

    #[test]
    fn warnings_come_out_in_plain_words() {
        let log = "[2026-12-15 08:00:00.123456] [0x00007ff] [warning] Object can't be printed without supports.\n\
                   [2026-12-15 08:00:00.2] [0x00007ff] [warning] Object can't be printed without supports.\n\
                   [2026-12-15 08:00:00.3] [0x1] [info] Slicing plate 1\n\
                   [2026-12-15 08:00:00.4] [0x1] [warning] can not find user_presets folder\n\
                   error: Some objects are located over the boundary of the heated bed.\n";
        let (w, e) = notes_from(log);
        assert_eq!(w, vec!["Object can't be printed without supports."]);
        assert_eq!(e, vec!["Some objects are located over the boundary of the heated bed."]);
    }

    #[cfg(unix)]
    #[test]
    fn a_fake_slicer_runs_and_its_file_is_kept() {
        use std::os::unix::fs::PermissionsExt;
        let d = tempfile::tempdir().unwrap();
        // A stand-in slicer: writes the file it's asked for in --outputdir.
        let fake = d.path().join("FakeSlicer");
        std::fs::write(&fake, "#!/bin/sh\nwhile [ $# -gt 0 ]; do case $1 in --outputdir) o=$2; shift;; --export-3mf) n=$2; shift;; esac; shift; done\necho '[x] [y] [warning] Plate has a small overhang.' >&2\nprintf 'PK' > \"$o/$n\"\n").unwrap();
        std::fs::set_permissions(&fake, std::fs::Permissions::from_mode(0o755)).unwrap();
        let input = d.path().join("bin_BL-A1.3mf");
        std::fs::write(&input, b"PK project").unwrap();
        let job = start(fake, "orcaslicer", &input, "a1", "bin_BL-A1.3mf", 0, false, false, Some("r2".into())).unwrap();
        assert!(start(PathBuf::from("/nope"), "orcaslicer", &input, "a1", "x.3mf", 0, false, false, None).unwrap_err().contains("already slicing"));
        let mut kept = None;
        for _ in 0..100 {
            let s = status(&job, |p, name, rev| {
                assert!(p.is_file());
                assert_eq!(rev.as_deref(), Some("r2"));
                kept = Some(name.to_string());
                Ok(format!("sliced/{name}"))
            })
            .unwrap();
            if s.state != "running" {
                assert_eq!(s.state, "done", "{}", s.error);
                assert_eq!(s.file, "sliced/bin_BL-A1.gcode.3mf");
                assert_eq!(s.warnings, vec!["Plate has a small overhang."]);
                break;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        assert_eq!(kept.as_deref(), Some("bin_BL-A1.gcode.3mf"));
        assert!(current().is_none());
    }
}

/// The slicer's command line to lay out models without slicing: each one
/// turned to its best side (`--orient`) and spread on the bed (`--arrange`),
/// saved as a project (spec §6f, Make a project).
pub(crate) fn orient_args(inputs: &[PathBuf], out_dir: &Path, out_name: &str) -> Vec<OsString> {
    let mut a: Vec<OsString> = vec!["--orient".into(), "1".into(), "--arrange".into(), "1".into(), "--outputdir".into(), out_dir.into(), "--export-3mf".into(), out_name.into(), "--allow-newer-file".into(), "--debug".into(), "2".into()];
    a.extend(inputs.iter().map(|p| p.as_os_str().to_owned()));
    a
}

/// Runs the slicer to orient and arrange `inputs` into a project, waiting
/// for it (at most 5 minutes). Returns the project and its warnings.
pub(crate) fn orient_now(program: &Path, inputs: &[PathBuf], tmp: &Path) -> Result<(PathBuf, Vec<String>), String> {
    let out_dir = tmp.join("out");
    std::fs::create_dir_all(&out_dir).map_err(|e| e.to_string())?;
    let mut child = Command::new(program)
        .args(orient_args(inputs, &out_dir, "oriented.3mf"))
        .current_dir(tmp)
        .stdin(Stdio::null())
        .stdout(std::fs::File::create(tmp.join("out.log")).map_err(|e| e.to_string())?)
        .stderr(std::fs::File::create(tmp.join("err.log")).map_err(|e| e.to_string())?)
        .spawn()
        .map_err(|e| format!("Couldn't start the slicer: {e}"))?;
    let started = Instant::now();
    let code = loop {
        match child.try_wait() {
            Ok(Some(s)) => break s.code(),
            Ok(None) if started.elapsed() > Duration::from_secs(300) => {
                let _ = child.kill();
                return Err("Orienting took over 5 minutes, so SpoolBook stopped it.".into());
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(300)),
            Err(e) => return Err(e.to_string()),
        }
    };
    let text = [std::fs::read_to_string(tmp.join("err.log")).unwrap_or_default(), std::fs::read_to_string(tmp.join("out.log")).unwrap_or_default()].join("\n");
    let (warnings, errors) = notes_from(&text);
    let made = out_dir.join("oriented.3mf");
    if code == Some(0) && made.is_file() {
        Ok((made, warnings))
    } else {
        Err(errors.last().cloned().unwrap_or_else(|| format!("The slicer couldn't orient the parts (code {}).", code.map(|c| c.to_string()).unwrap_or_else(|| "none".into()))))
    }
}

/// The slicer's command line to convert a STEP file into a `.3mf` without
/// reorienting or rearranging it: `<orca> part.step --arrange 0 --orient 0 --outputdir <tmp> --export-3mf part.3mf`.
pub(crate) fn step_to_3mf_args(input: &Path, out_dir: &Path, out_name: &str) -> Vec<OsString> {
    vec![
        input.as_os_str().to_owned(),
        "--arrange".into(),
        "0".into(),
        "--orient".into(),
        "0".into(),
        "--outputdir".into(),
        out_dir.into(),
        "--export-3mf".into(),
        out_name.into(),
    ]
}

/// Runs OrcaSlicer to convert `input` (a `.step`/`.stp` file) into a `.3mf`
/// inside `tmp` and returns its bytes. Kills the process if it exceeds 5 minutes.
pub(crate) fn step_to_3mf(program: &Path, input: &Path, tmp: &Path) -> Result<Vec<u8>, String> {
    let out_dir = tmp.join("out");
    std::fs::create_dir_all(&out_dir).map_err(|e| e.to_string())?;
    let mut child = Command::new(program)
        .args(step_to_3mf_args(input, &out_dir, "part.3mf"))
        .current_dir(tmp)
        .stdin(Stdio::null())
        .stdout(std::fs::File::create(tmp.join("out.log")).map_err(|e| e.to_string())?)
        .stderr(std::fs::File::create(tmp.join("err.log")).map_err(|e| e.to_string())?)
        .spawn()
        .map_err(|e| format!("Couldn't start OrcaSlicer: {e}"))?;
    let started = Instant::now();
    let code = loop {
        match child.try_wait() {
            Ok(Some(s)) => break s.code(),
            Ok(None) if started.elapsed() > Duration::from_secs(300) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err("Converting the STEP part took over 5 minutes, so SpoolBook stopped it.".into());
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(250)),
            Err(e) => return Err(e.to_string()),
        }
    };
    let text = [std::fs::read_to_string(tmp.join("err.log")).unwrap_or_default(), std::fs::read_to_string(tmp.join("out.log")).unwrap_or_default()].join("\n");
    let (_, errors) = notes_from(&text);
    let made = out_dir.join("part.3mf");
    if code == Some(0) && made.is_file() {
        std::fs::read(&made).map_err(|e| format!("Couldn't read converted STEP .3mf: {e}"))
    } else {
        Err(errors.last().cloned().unwrap_or_else(|| format!("OrcaSlicer couldn't convert that STEP part (code {}).", code.map(|c| c.to_string()).unwrap_or_else(|| "none".into()))))
    }
}

#[cfg(test)]
mod orient_tests {
    use super::*;

    #[test]
    fn orient_line() {
        let a = orient_args(&[PathBuf::from("/t/a.stl"), PathBuf::from("/t/b.step")], Path::new("/t/out"), "o.3mf");
        let s: Vec<String> = a.iter().map(|x| x.to_string_lossy().into_owned()).collect();
        assert_eq!(s[..8], ["--orient", "1", "--arrange", "1", "--outputdir", "/t/out", "--export-3mf", "o.3mf"]);
        assert_eq!(s[s.len() - 2..], ["/t/a.stl", "/t/b.step"]);
        assert!(!s.contains(&"--slice".to_string()), "orienting never slices");
    }

    #[test]
    fn step_to_3mf_line() {
        let a = step_to_3mf_args(Path::new("/t/part.step"), Path::new("/t/out"), "part.3mf");
        let s: Vec<String> = a.iter().map(|x| x.to_string_lossy().into_owned()).collect();
        assert_eq!(s, ["/t/part.step", "--arrange", "0", "--orient", "0", "--outputdir", "/t/out", "--export-3mf", "part.3mf"]);
    }
}
