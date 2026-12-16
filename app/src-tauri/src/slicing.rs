//! Slicing in SpoolBook: a Vault project is sliced by the slicer's own
//! command line (OrcaSlicer and its family), with no window, using the
//! settings the project already holds. SpoolBook never changes the slicer's
//! presets here. The slicer works on a copy in a temporary folder; the result
//! is kept in the model's `sliced/` folder, where Ready to print shows it.
//!
//! A slice runs in the background. `status` reports it, and the first status
//! after it finishes keeps the file (so the work that needs the library runs
//! on a call that has it). One slice at a time per computer.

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
pub(crate) fn args(input: &Path, out_dir: &Path, out_name: &str, plate: u32, strict: bool) -> Vec<OsString> {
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
    ["opengl", "font", "locale", "language", "network", "plugin", "datadir", "gtk", "theme", "user_presets", "can not find", "load_from_json"].iter().any(|w| l.contains(w))
}

/// Starts a slice in the background; returns its job id.
#[allow(clippy::too_many_arguments)]
pub(crate) fn start(program: PathBuf, slicer: &str, input: &Path, artifact: &str, source: &str, plate: u32, strict: bool, from_rev: Option<String>) -> Result<String, String> {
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
    let name = out_name(source, plate);
    let out_dir = tmp.join("out");
    std::fs::create_dir_all(&out_dir).map_err(|e| e.to_string())?;
    let child = Command::new(&program)
        .args(args(&copy, &out_dir, "slice.gcode.3mf", plate, strict))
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
            status: SliceStatus { job: job.clone(), state: "running".into(), artifact: artifact.into(), source: source.into(), slicer: crate::slicers::name_of(slicer).into(), stage: "Slicing".into(), ..Default::default() },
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
    std::thread::spawn(move || watch(&id, child, &tmp, &out_dir));
    Ok(job)
}

/// Waits for the slicer, then notes what it made or why not.
fn watch(job: &str, child: Arc<Mutex<Child>>, tmp: &Path, out_dir: &Path) {
    let started = Instant::now();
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
            Ok(None) => std::thread::sleep(Duration::from_millis(400)),
            Err(_) => break None,
        }
    };
    let text = [std::fs::read_to_string(tmp.join("err.log")).unwrap_or_default(), std::fs::read_to_string(tmp.join("out.log")).unwrap_or_default()].join("\n");
    let (warnings, errors) = notes_from(&text);
    let made = out_dir.join("slice.gcode.3mf");
    let mut all = jobs().lock().unwrap();
    let Some(j) = all.get_mut(job) else { return };
    j.child = None;
    if j.status.state == "cancelled" {
        return;
    }
    j.status.warnings = warnings;
    if code == Some(0) && made.is_file() {
        j.output = Some(made);
        j.status.stage = "Keeping it in the Vault".into();
    } else {
        j.status.state = "failed".into();
        j.status.error = errors.last().cloned().unwrap_or_else(|| match code {
            Some(c) => format!("The slicer stopped with code {c} and made no file. Open the project in the slicer to see why."),
            None => "The slicer stopped without making a file.".into(),
        });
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
        let a: Vec<String> = args(Path::new("/t/project.3mf"), Path::new("/t/out"), "slice.gcode.3mf", 0, false).iter().map(|s| s.to_string_lossy().into_owned()).collect();
        assert_eq!(a[..6], ["--slice", "0", "--outputdir", "/t/out", "--export-3mf", "slice.gcode.3mf"]);
        assert_eq!(a.last().unwrap(), "/t/project.3mf");
        assert!(!a.contains(&"--strict".to_string()));
        // Never the slicer's presets: no settings files are loaded.
        assert!(!a.iter().any(|x| x.starts_with("--load")));
        let s: Vec<String> = args(Path::new("p.3mf"), Path::new("o"), "x", 2, true).iter().map(|s| s.to_string_lossy().into_owned()).collect();
        assert!(s.contains(&"--strict".to_string()) && s[1] == "2");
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
        let job = start(fake, "orcaslicer", &input, "a1", "bin_BL-A1.3mf", 0, false, Some("r2".into())).unwrap();
        assert!(start(PathBuf::from("/nope"), "orcaslicer", &input, "a1", "x.3mf", 0, false, None).unwrap_err().contains("already slicing"));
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
}
