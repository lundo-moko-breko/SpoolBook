//! Slicers on this computer (Settings, Slicers): where each one is installed
//! and where it keeps its own presets. Found automatically in the usual
//! places; a location set by hand wins. Only checks that files exist and
//! reads the app's version: nothing inside the slicer's folders is opened
//! here, and never its login files.

use std::path::{Path, PathBuf};

use serde::Serialize;
use std::sync::Arc;

use tauri::State;

use crate::{save_settings, AppState, CmdResult, PresetSwitches};

struct Known {
    id: &'static str,
    name: &'static str,
    /// macOS app bundle names, looked for in /Applications and ~/Applications.
    mac_apps: &'static [&'static str],
    /// Windows: (folder under Program Files, file name). A `*` folder matches any.
    win_exes: &'static [(&'static str, &'static str)],
    /// Linux programs on PATH.
    linux_bins: &'static [&'static str],
    /// The presets folder, under Application Support (Mac), %APPDATA% (Windows) or ~/.config (Linux).
    /// Several when builds keep their own (Bambu Studio's beta uses "BambuStudioBeta"): the one in use wins.
    presets: &'static [&'static str],
    /// Its preset family: "orca" (JSON with inherits), "prusa" (INI), "cura".
    family: &'static str,
}

const KNOWN: &[Known] = &[
    Known { id: "bambu-studio", name: "Bambu Studio", mac_apps: &["BambuStudio.app", "Bambu Studio.app"], win_exes: &[("Bambu Studio", "bambu-studio.exe")], linux_bins: &["bambu-studio"], presets: &["BambuStudio", "BambuStudioBeta"], family: "orca" },
    Known { id: "orcaslicer", name: "OrcaSlicer", mac_apps: &["OrcaSlicer.app"], win_exes: &[("OrcaSlicer", "orca-slicer.exe")], linux_bins: &["orca-slicer"], presets: &["OrcaSlicer"], family: "orca" },
    Known {
        id: "anycubic-slicer-next",
        name: "Anycubic Slicer Next",
        mac_apps: &["AnycubicSlicerNext.app", "Anycubic Slicer Next.app"],
        win_exes: &[("AnycubicSlicerNext", "AnycubicSlicerNext.exe"), ("Anycubic Slicer Next", "AnycubicSlicerNext.exe")],
        linux_bins: &[],
        presets: &["AnycubicSlicerNext"],
        family: "orca",
    },
    Known {
        id: "creality-print",
        name: "Creality Print",
        mac_apps: &["CrealityPrint.app", "Creality Print.app"],
        win_exes: &[("Creality/*", "CrealityPrint.exe"), ("Creality Print*", "CrealityPrint.exe")],
        linux_bins: &[],
        presets: &["Creality/Creality Print"],
        family: "orca",
    },
    Known { id: "elegoo-slicer", name: "ElegooSlicer", mac_apps: &["ElegooSlicer.app"], win_exes: &[("ElegooSlicer", "elegoo-slicer.exe")], linux_bins: &[], presets: &["ElegooSlicer"], family: "orca" },
    Known {
        id: "prusaslicer",
        name: "PrusaSlicer",
        mac_apps: &["PrusaSlicer.app", "Original Prusa Drivers/PrusaSlicer.app"],
        win_exes: &[("Prusa3D/PrusaSlicer", "prusa-slicer.exe")],
        linux_bins: &["prusa-slicer"],
        presets: &["PrusaSlicer"],
        family: "prusa",
    },
    Known { id: "cura", name: "UltiMaker Cura", mac_apps: &["UltiMaker Cura.app", "Ultimaker Cura.app"], win_exes: &[("UltiMaker Cura*", "UltiMaker-Cura.exe")], linux_bins: &["cura"], presets: &["cura"], family: "cura" },
];

#[derive(Serialize)]
pub struct SlicerInfo {
    id: &'static str,
    name: &'static str,
    family: &'static str,
    /// Where it is: the location set by hand, else the one found.
    path: Option<String>,
    /// Whether `path` was set by hand.
    custom: bool,
    /// The location set by hand no longer exists.
    missing: bool,
    version: Option<String>,
    /// Its presets folder, if it exists.
    presets: Option<String>,
    /// Opt-in switches for this slicer (both off until turned on).
    watch: bool,
    cast: bool,
}

fn home() -> PathBuf {
    std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")).map(PathBuf::from).unwrap_or_default()
}

/// Folders matching `pattern` under `base`; `*` matches any folder or the end of a name.
fn expand(base: &Path, pattern: &str) -> Vec<PathBuf> {
    let mut out = vec![base.to_path_buf()];
    for part in pattern.split('/') {
        let mut next = Vec::new();
        for dir in &out {
            if let Some(prefix) = part.strip_suffix('*') {
                if let Ok(rd) = std::fs::read_dir(dir) {
                    let mut found: Vec<PathBuf> = rd.flatten().map(|e| e.path()).filter(|p| p.is_dir() && p.file_name().map(|n| n.to_string_lossy().starts_with(prefix)).unwrap_or(false)).collect();
                    // Newest version first.
                    found.sort();
                    found.reverse();
                    next.extend(found);
                }
            } else {
                next.push(dir.join(part));
            }
        }
        out = next;
    }
    out
}

fn find(k: &Known) -> Option<PathBuf> {
    if cfg!(target_os = "macos") {
        for base in [PathBuf::from("/Applications"), home().join("Applications")] {
            for app in k.mac_apps {
                let p = base.join(app);
                if p.exists() {
                    return Some(p);
                }
            }
        }
        None
    } else if cfg!(windows) {
        let bases: Vec<PathBuf> = ["ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"].iter().filter_map(|v| std::env::var_os(v)).map(PathBuf::from).collect();
        for base in &bases {
            for (folder, exe) in k.win_exes {
                for dir in expand(base, folder) {
                    let p = dir.join(exe);
                    if p.is_file() {
                        return Some(p);
                    }
                }
            }
        }
        None
    } else {
        let path = std::env::var_os("PATH")?;
        std::env::split_paths(&path).flat_map(|d| k.linux_bins.iter().map(move |b| d.join(b))).find(|p| p.is_file())
    }
}

fn presets_dir(k: &Known) -> Option<PathBuf> {
    let base = if cfg!(target_os = "macos") {
        home().join("Library/Application Support")
    } else if cfg!(windows) {
        PathBuf::from(std::env::var_os("APPDATA")?)
    } else {
        std::env::var_os("XDG_CONFIG_HOME").map(PathBuf::from).unwrap_or_else(|| home().join(".config"))
    };
    pick_in_use(k.presets.iter().map(|f| base.join(f)).filter(|p| p.is_dir()).collect())
}

/// Of several presets folders, the one the slicer uses now: the one most
/// recently written to (its log, or its user presets). Only dates are read.
fn pick_in_use(dirs: Vec<PathBuf>) -> Option<PathBuf> {
    if dirs.len() <= 1 {
        return dirs.into_iter().next();
    }
    let newest = |d: &Path| -> std::time::SystemTime {
        let mut best = std::time::UNIX_EPOCH;
        let mut see = |p: &Path| {
            if let Ok(t) = std::fs::metadata(p).and_then(|m| m.modified()) {
                best = best.max(t);
            }
        };
        let log = d.join("log");
        see(&log);
        for e in std::fs::read_dir(&log).into_iter().flatten().flatten() {
            see(&e.path());
        }
        for acct in std::fs::read_dir(d.join("user")).into_iter().flatten().flatten() {
            for kind in ["filament", "process", "machine"] {
                let k = acct.path().join(kind);
                see(&k);
                for e in std::fs::read_dir(&k).into_iter().flatten().flatten() {
                    see(&e.path());
                }
            }
        }
        best
    };
    dirs.into_iter().max_by_key(|d| newest(d))
}

#[cfg(test)]
mod folder_tests {
    use super::*;

    #[test]
    fn picks_the_presets_folder_in_use() {
        let t = tempfile::tempdir().unwrap();
        let old = t.path().join("BambuStudio");
        let beta = t.path().join("BambuStudioBeta");
        for d in [&old, &beta] {
            std::fs::create_dir_all(d.join("user/123/filament")).unwrap();
        }
        std::fs::write(old.join("user/123/filament/a.json"), "{}").unwrap();
        std::thread::sleep(std::time::Duration::from_millis(1100));
        std::fs::create_dir_all(beta.join("log")).unwrap();
        std::fs::write(beta.join("log/today.log"), "x").unwrap();
        assert_eq!(pick_in_use(vec![old.clone(), beta.clone()]), Some(beta));
        assert_eq!(pick_in_use(vec![old.clone()]), Some(old));
    }
}

/// The version in a Mac app's Info.plist (XML ones; binary ones are skipped).
fn mac_version(app: &Path) -> Option<String> {
    let text = std::fs::read_to_string(app.join("Contents/Info.plist")).ok()?;
    let after = text.split("<key>CFBundleShortVersionString</key>").nth(1)?;
    let v = after.split("<string>").nth(1)?.split("</string>").next()?.trim();
    (!v.is_empty() && v.len() < 40).then(|| v.to_string())
}

fn info(k: &'static Known, custom: Option<&String>, sw: Option<&PresetSwitches>) -> SlicerInfo {
    let (path, custom, missing) = match custom {
        Some(c) => (Some(PathBuf::from(c)), true, !Path::new(c).exists()),
        None => (find(k), false, false),
    };
    let version = path.as_deref().filter(|p| p.extension().map(|e| e == "app").unwrap_or(false)).and_then(mac_version);
    SlicerInfo {
        id: k.id,
        name: k.name,
        family: k.family,
        path: path.map(|p| p.display().to_string()),
        custom,
        missing,
        version,
        presets: presets_dir(k).map(|p| p.display().to_string()),
        watch: sw.map(|s| s.watch).unwrap_or(false),
        cast: sw.map(|s| s.cast).unwrap_or(false),
    }
}

/// Every slicer SpoolBook knows, found or not.
#[tauri::command]
pub async fn slicer_list(app: tauri::AppHandle) -> CmdResult<Vec<SlicerInfo>> {
    use tauri::Manager;
    // It looks through the slicers' folders, so not on the window's own thread.
    tauri::async_runtime::spawn_blocking(move || list_now(&app.state::<Arc<AppState>>())).await.map_err(|e| e.to_string())
}

pub(crate) fn list_now(state: &AppState) -> Vec<SlicerInfo> {
    let s = state.settings.lock().unwrap().clone();
    KNOWN.iter().map(|k| info(k, s.slicer_paths.get(k.id), s.slicer_presets.get(k.id))).collect()
}

/// Sets where a slicer is by hand, or clears it (empty) to find it again.
#[tauri::command]
pub fn slicer_set_path(state: State<'_, Arc<AppState>>, id: String, path: String) -> CmdResult<Vec<SlicerInfo>> {
    if !KNOWN.iter().any(|k| k.id == id) {
        return Err("Unknown slicer.".into());
    }
    {
        let mut s = state.settings.lock().unwrap();
        if path.trim().is_empty() {
            s.slicer_paths.remove(&id);
        } else {
            s.slicer_paths.insert(id, path.trim().to_string());
        }
        let copy = s.clone();
        drop(s);
        save_settings(&state, &copy)?;
    }
    Ok(list_now(&state))
}

/// Turns a slicer's "Watch presets" and "Cast to slicer" switches on or off.
/// Only Orca-family slicers have them for now.
#[tauri::command]
pub fn slicer_set_switches(state: State<'_, Arc<AppState>>, id: String, watch: bool, cast: bool) -> CmdResult<Vec<SlicerInfo>> {
    let k = KNOWN.iter().find(|k| k.id == id).ok_or("Unknown slicer.")?;
    if k.family != "orca" && (watch || cast) {
        return Err(format!("{} presets aren't supported yet.", k.name));
    }
    {
        let mut s = state.settings.lock().unwrap();
        if watch || cast {
            s.slicer_presets.insert(id, PresetSwitches { watch, cast });
        } else {
            s.slicer_presets.remove(&id);
        }
        let copy = s.clone();
        drop(s);
        save_settings(&state, &copy)?;
    }
    Ok(list_now(&state))
}

/// A slicer's Orca-family config folder (with `user/` and `system/`), if it has one.
pub(crate) fn config_root(id: &str) -> Option<PathBuf> {
    let k = KNOWN.iter().find(|k| k.id == id && k.family == "orca")?;
    spoolbook_slicers::config_root(&presets_dir(k)?)
}

/// The slicer app's own bundled profiles folder (`Contents/Resources/profiles`
/// on a Mac, `resources/profiles` next to the program on Windows).
pub(crate) fn bundle_profiles(state: &AppState, id: &str) -> Option<PathBuf> {
    let k = KNOWN.iter().find(|k| k.id == id && k.family == "orca")?;
    let custom = state.settings.lock().unwrap().slicer_paths.get(id).cloned();
    let app = custom.map(PathBuf::from).or_else(|| find(k))?;
    let dir = if app.extension().map(|e| e == "app").unwrap_or(false) {
        app.join("Contents/Resources/profiles")
    } else {
        app.parent()?.join("resources/profiles")
    };
    dir.is_dir().then_some(dir)
}

/// Where the slicer app is: the location set by hand, else the one found.
pub(crate) fn app_path(state: &AppState, id: &str) -> Option<PathBuf> {
    let k = KNOWN.iter().find(|k| k.id == id)?;
    let custom = state.settings.lock().unwrap().slicer_paths.get(id).cloned();
    custom.map(PathBuf::from).filter(|p| p.exists()).or_else(|| find(k))
}

/// How the slicer marks a project as its own, with its version (see
/// [`spoolbook_slicers::project::Target`]). The Bambu Studio forks read Bambu
/// Studio's projects, and Orca reads both.
pub(crate) fn project_app(state: &AppState, id: &str) -> spoolbook_slicers::project::Target {
    let v = app_path(state, id).filter(|p| p.extension().map(|e| e == "app").unwrap_or(false)).and_then(|p| mac_version(&p));
    let digits: Vec<u32> = v.as_deref().unwrap_or("").split('.').filter_map(|x| x.parse().ok()).collect();
    let app = |s: String| spoolbook_slicers::project::Target { app: s, client: None };
    match id {
        "orcaslicer" | "elegoo-slicer" if digits.len() >= 3 => app(format!("OrcaSlicer-{}.{}.{}", digits[0], digits[1], digits[2])),
        "orcaslicer" | "elegoo-slicer" => app("OrcaSlicer-2.3.0".into()),
        "bambu-studio" if digits.len() >= 2 => {
            let d: Vec<String> = (0..4).map(|i| format!("{:02}", digits.get(i).copied().unwrap_or(0))).collect();
            let v = d.join(".");
            spoolbook_slicers::project::Target { app: format!("BambuStudio-{v}"), client: Some(("X-BBL", v)) }
        }
        // Anycubic Slicer Next 2 writes "BambuStudio-2.0.0.7" (its own version,
        // unpadded) and marks the project in slice_info.config.
        "anycubic-slicer-next" => {
            let ver = if digits.len() >= 2 { digits.iter().map(|d| d.to_string()).collect::<Vec<_>>().join(".") } else { "2.0.0.0".into() };
            spoolbook_slicers::project::Target { app: format!("BambuStudio-{ver}"), client: Some(("X-ACNext", ver)) }
        }
        _ => app("BambuStudio-02.00.00.00".into()),
    }
}

/// Opens the slicer, with a file if given. Mac: `open -a`; Windows and
/// Linux: the program itself, left running on its own.
pub(crate) fn launch(state: &AppState, id: &str, file: Option<&Path>) -> Result<(), String> {
    let app = app_path(state, id).ok_or_else(|| format!("{} isn't on this computer. Set where it is in Settings, Slicers.", name_of(id)))?;
    let mut cmd = if cfg!(target_os = "macos") {
        let mut c = std::process::Command::new("open");
        c.arg("-a").arg(&app);
        c
    } else {
        std::process::Command::new(&app)
    };
    if let Some(f) = file {
        cmd.arg(f);
    }
    cmd.stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null());
    cmd.spawn().map(|_| ()).map_err(|e| format!("Couldn't open {}: {e}", name_of(id)))
}

/// Opens a slicer on its own.
#[tauri::command]
pub fn slicer_open(state: State<'_, Arc<AppState>>, id: String) -> CmdResult<()> {
    launch(&state, &id, None)
}

/// A calibration model shipped with a slicer (`calib/<rel>` in its
/// resources), from this slicer if it has it, else from another Orca-family
/// slicer on this computer. These files are the slicers' own (AGPL, credited
/// in CREDITS.md); SpoolBook reads them where they're installed.
pub(crate) fn calib_file(state: &AppState, prefer: &str, rel: &str) -> Option<PathBuf> {
    let ids = std::iter::once(prefer).chain(KNOWN.iter().filter(|k| k.family == "orca" && k.id != prefer).map(|k| k.id));
    for id in ids {
        let Some(app) = app_path(state, id) else { continue };
        let dir = if app.extension().map(|e| e == "app").unwrap_or(false) {
            app.join("Contents/Resources/calib")
        } else if let Some(p) = app.parent() {
            p.join("resources/calib")
        } else {
            continue;
        };
        let f = dir.join(rel);
        if f.is_file() {
            return Some(f);
        }
    }
    None
}

/// Every Orca-family slicer SpoolBook knows.
pub(crate) fn orca_ids() -> impl Iterator<Item = &'static str> {
    KNOWN.iter().filter(|k| k.family == "orca").map(|k| k.id)
}

pub(crate) fn name_of(id: &str) -> &'static str {
    KNOWN.iter().find(|k| k.id == id).map(|k| k.name).unwrap_or("the slicer")
}

/// Whether the slicer looks open right now. Slicers read presets when they
/// start, so a cast shows up after a restart.
pub(crate) fn is_running(id: &str) -> bool {
    let Some(k) = KNOWN.iter().find(|k| k.id == id) else { return false };
    if cfg!(windows) {
        let Ok(out) = std::process::Command::new("tasklist").args(["/NH", "/FO", "CSV"]).output() else { return false };
        let text = String::from_utf8_lossy(&out.stdout).to_lowercase();
        k.win_exes.iter().any(|(_, exe)| text.contains(&format!("\"{}\"", exe.to_lowercase())))
    } else {
        let names: Vec<String> = if cfg!(target_os = "macos") {
            k.mac_apps.iter().map(|a| a.rsplit('/').next().unwrap_or(a).trim_end_matches(".app").to_string()).collect()
        } else {
            k.linux_bins.iter().map(|b| b.to_string()).collect()
        };
        names.iter().any(|n| std::process::Command::new("pgrep").args(["-x", n]).output().map(|o| o.status.success()).unwrap_or(false))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn expands_wildcard_folders_newest_first() {
        let d = tempfile::tempdir().unwrap();
        for v in ["Creality Print 6.0", "Creality Print 7.0", "Other"] {
            std::fs::create_dir_all(d.path().join("Creality").join(v)).unwrap();
        }
        let got = expand(d.path(), "Creality/Creality Print*");
        assert_eq!(got.len(), 2);
        assert!(got[0].ends_with("Creality Print 7.0"));
    }

    #[test]
    fn reads_xml_plist_version() {
        let d = tempfile::tempdir().unwrap();
        let app = d.path().join("OrcaSlicer.app");
        std::fs::create_dir_all(app.join("Contents")).unwrap();
        std::fs::write(app.join("Contents/Info.plist"), "<plist><dict><key>CFBundleShortVersionString</key>\n\t<string>2.3.1</string></dict></plist>").unwrap();
        assert_eq!(mac_version(&app).as_deref(), Some("2.3.1"));
    }
}
