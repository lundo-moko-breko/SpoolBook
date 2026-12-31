//! Prints started from SpoolBook: closes the print record when the printer says
//! it is over, and takes its filament off the spools. All of it for a finished
//! print, the share it got through for a stopped or failed one.
//!
//! This used to run in the window, so a Hub without one left prints open. It
//! runs where the printers are watched. Two computers on one library can't both
//! do it: the print record is saved first, and only one of them gets to. The
//! same look raises the printers' notices (`notices.rs`).

use std::time::Duration;

use chrono::{DateTime, SecondsFormat, Utc};
use serde_json::{json, Value};
use spoolbook_core::library::{RecordKind, StoredRecord};
use spoolbook_scrying::Live;

use crate::host::Host;
use crate::scrying::LiveEntry;
use crate::watching::PrinterState;
use crate::{save_now, AppState, CmdResult};

const EVERY: Duration = Duration::from_secs(20);
/// Seen printing this recently: it ended just now.
const JUST_NOW: chrono::TimeDelta = chrono::TimeDelta::minutes(2);
/// A print that never got going is given up on after this.
const NEVER_STARTED: chrono::TimeDelta = chrono::TimeDelta::minutes(30);

pub(crate) fn start(host: Host) {
    std::thread::spawn(move || {
        let mut active = crate::notices::Active::new();
        loop {
            std::thread::sleep(EVERY);
            let state = host.state();
            // Reads nothing while no library is open here (also on a joined computer).
            let Ok(live) = crate::scrying::live_now(state) else { continue };
            let now = Utc::now();
            let closed = settle_ended(state, &live, now).unwrap_or(false);
            let news = crate::notices::raise(state, &live, &mut active, now).unwrap_or(false);
            if closed || news {
                host.emit("library-changed", "print_ended");
            }
        }
    });
}

fn iso(t: DateTime<Utc>) -> String {
    t.to_rfc3339_opts(SecondsFormat::Millis, true)
}

fn time(v: Option<&str>) -> Option<DateTime<Utc>> {
    DateTime::parse_from_rfc3339(v?).ok().map(|t| t.to_utc())
}

fn text<'a>(r: &'a Value, key: &str) -> Option<&'a str> {
    r.get(key).and_then(Value::as_str)
}

fn num(r: &Value, key: &str) -> Option<f64> {
    r.get(key).and_then(Value::as_f64)
}

fn round1(n: f64) -> f64 {
    (n * 10.0).round() / 10.0
}

fn plan(r: &Value) -> &[Value] {
    r.get("plan").and_then(Value::as_array).map(Vec::as_slice).unwrap_or_default()
}

fn is_open(r: &Value) -> bool {
    text(r, "source") == Some("spoolbook") && r.get("plan").is_some_and(Value::is_array) && r.get("settled") != Some(&Value::Bool(true))
}

fn records(state: &AppState, kind: RecordKind) -> CmdResult<Vec<StoredRecord>> {
    let lib = state.library.read().unwrap();
    let Some(lib) = lib.as_ref() else { return Ok(Vec::new()) };
    lib.list_records(kind).map(|(r, _)| r).map_err(crate::err)
}

/// Whether a print was closed.
fn settle_ended(state: &AppState, live: &[LiveEntry], now: DateTime<Utc>) -> CmdResult<bool> {
    let open: Vec<StoredRecord> = records(state, RecordKind::Print)?.into_iter().filter(|p| is_open(&p.record)).collect();
    if open.is_empty() {
        return Ok(false);
    }
    Ok(settle_these(state, open, live, now))
}

fn settle_these(state: &AppState, open: Vec<StoredRecord>, live: &[LiveEntry], now: DateTime<Utc>) -> bool {
    let mut changed = false;
    for p in open {
        let Some(e) = live.iter().find(|e| Some(e.id.as_str()) == text(&p.record, "companion")) else { continue };
        if let Some(end) = end_of(&p.record, &e.live, now) {
            let at = ended_at(&p.record, &e.live, crate::watching::printer_state(state, &e.id).as_ref(), now);
            changed |= close(state, &p, end, at, now).is_ok();
            continue;
        }
        let had = num(&p.record, "progress").unwrap_or(0.0);
        let seen_lately = time(text(&p.record, "last_seen_printing")).is_some_and(|t| now - t < chrono::TimeDelta::minutes(1));
        let seen = p.record.get("seen_printing") == Some(&Value::Bool(true));
        // The newest word counts, also a lower one: at the start some printers still say how far
        // the print before got. 0 % is only news before the first layer; nothing at all never is.
        let far = match e.live.progress {
            Some(x) if x > 0.0 || e.live.layer == Some(0) => x,
            _ => had,
        };
        let before = e.live.last_job.as_ref().map(job_mark).filter(|_| p.record.get("job_before").is_none());
        if busy(&e.live) && (!seen || (far - had).abs() >= 0.05 || !seen_lately || before.is_some()) {
            let mut r = p.record.clone();
            r["seen_printing"] = json!(true);
            r["progress"] = json!(far);
            r["last_seen_printing"] = json!(iso(now));
            if let Some(b) = before {
                r["job_before"] = json!(b);
            }
            let _ = save_now(state, RecordKind::Print, r, Some(p.path), Some(p.version), None);
        }
    }
    changed
}

fn busy(l: &Live) -> bool {
    matches!(l.state.as_str(), "printing" | "paused")
}

/// Tells the printer's last job apart from the one before it (LAN Mode gives them all the id -1).
fn job_mark(j: &spoolbook_scrying::Job) -> String {
    format!("{}|{}|{}", j.file, j.used_mm.unwrap_or(0.0), j.print_s.unwrap_or(0.0))
}

/// How a print ended, and how far it got (0 to 1). None: not over yet.
fn end_of(r: &Value, l: &Live, now: DateTime<Utc>) -> Option<(&'static str, f64)> {
    if !l.online || busy(l) {
        return None;
    }
    let progress = num(r, "progress").unwrap_or(0.0).max(l.progress.unwrap_or(0.0));
    let planned_m: f64 = plan(r).iter().filter_map(|s| num(s, "planned_m")).sum();
    let by_length = |mm: Option<f64>| mm.filter(|mm| *mm > 0.0 && planned_m > 0.0).map(|mm| (mm / 1000.0 / planned_m).min(1.0));
    let given_up = || time(text(r, "start")).is_some_and(|t| now - t > NEVER_STARTED).then_some(("error", 0.0));
    // Until this print has been seen running, an ended state belongs to the job before it
    // (Bambu printers keep showing FINISH or FAILED until the next print begins).
    if r.get("seen_printing") != Some(&Value::Bool(true)) {
        return given_up();
    }
    match l.state.as_str() {
        "complete" => Some(("completed", 1.0)),
        "cancelled" => Some(("cancelled", by_length(l.used_mm).unwrap_or(progress))),
        "error" => Some(("error", by_length(l.used_mm).unwrap_or(progress))),
        // Idle: the printer may already have cleared the job.
        _ => Some(match l.last_job.as_ref().filter(|j| !j.status.is_empty()) {
            // Still the job before this one: the printer restarted and lost this print.
            Some(j) if progress < 0.99 && text(r, "job_before") == Some(job_mark(j).as_str()) => ("error", progress),
            Some(j) if j.status == "completed" => ("completed", 1.0),
            Some(j) => (if j.status == "cancelled" { "cancelled" } else { "error" }, by_length(j.used_mm).unwrap_or(progress)),
            None if progress >= 0.99 => ("completed", 1.0),
            None => ("cancelled", progress),
        }),
    }
}

/// When it ended, and whether that is an estimate. The printer's own word goes
/// first; then "now" if it was seen printing just before; then the best sighting.
/// Never "now" for a print that ended while nobody looked.
fn ended_at(r: &Value, l: &Live, watch: Option<&PrinterState>, now: DateTime<Utc>) -> (String, bool) {
    let start = time(text(r, "start"));
    let after_start = |t: DateTime<Utc>| start.is_none_or(|s| t >= s);
    if let Some(t) = l.last_job.as_ref().and_then(|j| j.end).filter(|e| *e > 0.0).and_then(|e| DateTime::from_timestamp_millis((e * 1000.0) as i64)) {
        if after_start(t) {
            return (iso(t), false);
        }
    }
    let seen = time(text(r, "last_seen_printing"));
    if seen.is_some_and(|t| now >= t && now - t <= JUST_NOW) {
        return (iso(now), false);
    }
    let watched = time(watch.and_then(|w| w.last_printing_at.as_deref())).filter(|t| after_start(*t));
    let sighting = watched.or(seen.filter(|t| after_start(*t)));
    if let (Some(s), Some(elapsed)) = (start, l.elapsed_s.filter(|e| e.is_finite() && *e > 0.0)) {
        let t = s + chrono::TimeDelta::milliseconds((elapsed * 1000.0) as i64);
        // Some printers never stop that clock: "just now" is then no answer.
        let still_counting = t >= now - JUST_NOW * 5;
        return (iso(sighting.filter(|_| still_counting).unwrap_or(t.min(now))), true);
    }
    let active = watch.filter(|w| matches!(w.state.as_str(), "watching" | "starting" | "alert" | "paused")).and_then(|w| time(Some(&w.at))).filter(|t| after_start(*t));
    (sighting.or(active).map(iso).unwrap_or_else(|| text(r, "start").unwrap_or_default().to_string()), true)
}

fn close(state: &AppState, p: &StoredRecord, (status, share): (&str, f64), (end, estimated): (String, bool), now: DateTime<Utc>) -> CmdResult<()> {
    let share = share.clamp(0.0, 1.0);
    let mut r = p.record.clone();
    let mut total = 0.0;
    let mut takes: Vec<(String, f64)> = Vec::new();
    for s in r["plan"].as_array_mut().into_iter().flatten() {
        let Some(g) = num(s, "planned_g").map(|g| round1(g * share)) else { continue };
        s["used_g"] = json!(g);
        total += g;
        if let Some(id) = text(s, "spool").filter(|_| g > 0.0) {
            // Two slots can hold the same spool.
            match takes.iter_mut().find(|(x, _)| x == id) {
                Some((_, sum)) => *sum += g,
                None => takes.push((id.to_string(), g)),
            }
        }
    }
    r["status"] = json!(status);
    r["end"] = json!(end);
    if estimated {
        r["end_estimated"] = json!(true);
    }
    r["settled"] = json!(true);
    if let Some(o) = r.as_object_mut() {
        o.remove("job_before");
    }
    r["progress"] = json!(share);
    r["used_g"] = json!(round1(total));
    let id = text(&r, "id").unwrap_or_default().to_string();
    // The print record first: if that fails (someone else closed it), the spools stay as they are.
    save_now(state, RecordKind::Print, r, Some(p.path.clone()), Some(p.version.clone()), None)?;
    for (spool, g) in takes {
        // Someone may be saving the same spool right now.
        for _ in 0..3 {
            match take_from(state, &spool, &id, g, now) {
                Ok(()) => break,
                Err(e) => eprintln!("Couldn't take {g} g off {spool} for {id}: {e}"),
            }
        }
    }
    Ok(())
}

fn take_from(state: &AppState, spool: &str, print: &str, g: f64, now: DateTime<Utc>) -> CmdResult<()> {
    let Some(s) = records(state, RecordKind::Spool)?.into_iter().find(|s| text(&s.record, "id") == Some(spool)) else { return Ok(()) };
    let mut r = s.record;
    let mut uses = r.get("used_in").and_then(Value::as_array).cloned().unwrap_or_default();
    if uses.iter().any(|u| text(u, "print") == Some(print)) {
        return Ok(());
    }
    uses.push(json!({ "print": print, "g": round1(g), "at": iso(now) }));
    r["used_in"] = json!(uses);
    if let Some(had) = num(&r, "remaining_g").or_else(|| num(&r, "weight_g")) {
        r["remaining_g"] = json!(round1(had - g).max(0.0));
    }
    if text(&r, "opened").is_none_or(str::is_empty) {
        r["opened"] = json!(now.format("%Y-%m-%d").to_string());
    }
    save_now(state, RecordKind::Spool, r, Some(s.path), Some(s.version), None).map(|_| ())
}

#[cfg(test)]
mod tests {
    use super::*;
    use spoolbook_core::library::Library;
    use spoolbook_core::store::FolderStore;
    use spoolbook_scrying::Job;

    const START: &str = "2026-12-22T10:00:00.000Z";

    fn at(s: &str) -> DateTime<Utc> {
        time(Some(s)).unwrap()
    }
    fn live(state: &str) -> Live {
        Live { online: true, state: state.into(), ..Default::default() }
    }
    fn job(status: &str, end: Option<&str>, used_mm: Option<f64>) -> Option<Job> {
        Some(Job { id: "1".into(), file: "a.gcode".into(), status: status.into(), start: None, end: end.map(|e| at(e).timestamp() as f64), print_s: None, used_mm, used_g: None })
    }
    fn run() -> Value {
        json!({ "id": "p1", "companion": "a1", "source": "spoolbook", "status": "printing", "start": START, "seen_printing": true, "progress": 0.4,
            "plan": [{ "index": 0, "slot": 0, "spool": "pla-1", "planned_g": 50.0, "planned_m": 10.0 }, { "index": 1, "slot": 1, "planned_g": 4.0, "planned_m": 2.0 }] })
    }

    #[test]
    fn reads_how_it_ended() {
        let now = at("2026-12-22T11:00:00Z");
        let end = |l: &Live| end_of(&run(), l, now);
        assert_eq!(end(&live("printing")), None);
        assert_eq!(end(&live("paused")), None);
        assert_eq!(end(&Live::offline("off")), None);
        assert_eq!(end(&live("complete")), Some(("completed", 1.0)));
        assert_eq!(end(&live("cancelled")), Some(("cancelled", 0.4)));
        assert_eq!(end(&Live { used_mm: Some(6000.0), ..live("error") }), Some(("error", 0.5)));
        assert_eq!(end(&live("idle")), Some(("cancelled", 0.4)));
        assert_eq!(end(&Live { progress: Some(1.0), ..live("idle") }), Some(("completed", 1.0)));
        assert_eq!(end(&Live { last_job: job("completed", None, None), ..live("idle") }), Some(("completed", 1.0)));
        assert_eq!(end(&Live { last_job: job("cancelled", None, Some(3000.0)), ..live("idle") }), Some(("cancelled", 0.25)));

        // The printer restarted mid-print: it comes back idle, and its last job is the one before.
        let mut lost = run();
        lost["job_before"] = json!(job_mark(&job("completed", None, Some(4969.0)).unwrap()));
        let back = |mm: f64| Live { last_job: job("completed", None, Some(mm)), ..live("idle") };
        assert_eq!(end_of(&lost, &back(4969.0), now), Some(("error", 0.4)));
        assert_eq!(end_of(&lost, &back(12000.0), now), Some(("completed", 1.0)), "this print's own");
        lost["progress"] = json!(1.0);
        assert_eq!(end_of(&lost, &back(4969.0), now), Some(("completed", 1.0)));

        // Not seen running yet: "complete" is the print before it.
        let mut r = run();
        r["seen_printing"] = json!(false);
        assert_eq!(end_of(&r, &live("complete"), at("2026-12-22T10:29:00Z")), None);
        assert_eq!(end_of(&r, &live("complete"), at("2026-12-22T10:31:00Z")), Some(("error", 0.0)));
        assert_eq!(end_of(&r, &live("idle"), at("2026-12-22T10:31:00Z")), Some(("error", 0.0)));
    }

    #[test]
    fn finds_when_it_ended_and_never_guesses_now() {
        // The next morning.
        let now = at("2026-12-23T08:00:00Z");
        let watch = |state: &str, at: &str, last: Option<&str>| PrinterState { state: state.into(), at: at.into(), last_printing_at: last.map(String::from), ..Default::default() };
        let r = |seen: Option<&str>| json!({ "start": START, "last_seen_printing": seen });
        let idle = live("idle");
        let is = |x: (String, bool), t: &str, est: bool| assert_eq!((x.0.as_str(), x.1), (t, est));

        let printer_says = Live { last_job: job("completed", Some("2026-12-22T11:25:00Z"), None), ..live("idle") };
        is(ended_at(&r(None), &printer_says, None, now), "2026-12-22T11:25:00.000Z", false);
        // An end from before this print started is another print's.
        let older = Live { last_job: job("completed", Some("2026-12-22T09:00:00Z"), None), ..live("idle") };
        is(ended_at(&r(None), &older, None, now), START, true);

        let clock = |s: f64| Live { elapsed_s: Some(s), ..live("idle") };
        is(ended_at(&r(None), &clock(3600.0), None, now), "2026-12-22T11:00:00.000Z", true);
        let never_stopped = (now - at(START)).num_seconds() as f64 - 200.0;
        let seen = "2026-12-22T10:30:00.000Z";
        is(ended_at(&r(None), &clock(never_stopped), Some(&watch("idle", seen, Some(seen))), now), seen, true);
        is(ended_at(&r(Some("2026-12-22T11:14:15.000Z")), &clock(3600.0), None, at("2026-12-22T11:15:00Z")), "2026-12-22T11:15:00.000Z", false);

        let late = "2026-12-23T08:00:00.000Z";
        is(ended_at(&r(Some("2026-12-22T10:40:00.000Z")), &idle, Some(&watch("idle", late, Some("2026-12-22T11:12:00.000Z"))), now), "2026-12-22T11:12:00.000Z", true);
        is(ended_at(&r(Some("2026-12-22T10:45:00.000Z")), &idle, Some(&watch("idle", late, None)), now), "2026-12-22T10:45:00.000Z", true);
        is(ended_at(&r(None), &idle, Some(&watch("watching", "2026-12-22T11:30:00.000Z", None)), now), "2026-12-22T11:30:00.000Z", true);
        is(ended_at(&r(None), &idle, Some(&watch("idle", late, None)), now), START, true);
    }

    fn entry(l: Live) -> LiveEntry {
        LiveEntry { id: "a1".into(), nickname: "Desk A1".into(), kind: "bambu".into(), host: None, live: l, needs: None, at: START.into(), ended: None, plate_watch: None }
    }

    #[test]
    fn takes_the_filament_once() {
        let dir = tempfile::tempdir().unwrap();
        let lib_dir = dir.path().join("library");
        std::fs::create_dir_all(&lib_dir).unwrap();
        let lib = Library::open_or_create(Box::new(FolderStore::new(&lib_dir)), "Test").unwrap();
        let mut r = run();
        r["seen_printing"] = json!(false);
        r["progress"] = json!(0);
        lib.save_record(RecordKind::Print, r, None, None, "t").unwrap();
        lib.save_record(RecordKind::Spool, json!({ "id": "pla-1", "reagent_id": "x", "color": "Grey", "weight_g": 1000.0 }), None, None, "t").unwrap();
        let state = AppState::for_test(lib, dir.path().to_path_buf());
        let prints = || records(&state, RecordKind::Print).unwrap();
        let spool = || records(&state, RecordKind::Spool).unwrap()[0].record.clone();

        let now = at("2026-12-22T10:10:00Z");
        assert!(!settle_these(&state, prints(), &[entry(Live { progress: Some(0.5), ..live("printing") })], now));
        assert_eq!((prints()[0].record["seen_printing"].clone(), prints()[0].record["progress"].clone()), (json!(true), json!(0.5)));
        for (says, kept) in [(1.0, 1.0), (0.0, 1.0), (0.1, 0.1), (0.5, 0.5)] {
            settle_these(&state, prints(), &[entry(Live { progress: Some(says), ..live("printing") })], now);
            assert_eq!(prints()[0].record["progress"].as_f64(), Some(kept));
        }
        assert_eq!(spool().get("remaining_g"), None);

        let stale = prints();
        let over = [entry(live("complete"))];
        let now = at("2026-12-22T10:11:00Z");
        assert!(settle_these(&state, prints(), &over, now));
        let p = prints()[0].record.clone();
        assert_eq!((text(&p, "status"), text(&p, "end"), num(&p, "used_g"), is_open(&p)), (Some("completed"), Some("2026-12-22T10:11:00.000Z"), Some(54.0), false));
        assert_eq!((num(&spool(), "remaining_g"), text(&spool(), "opened")), (Some(950.0), Some("2026-12-22")));
        assert_eq!(spool()["used_in"].as_array().unwrap().len(), 1);

        // Another computer that still had it open is refused, and takes nothing.
        assert!(!settle_these(&state, stale, &over, now));
        assert_eq!(num(&spool(), "remaining_g"), Some(950.0));
    }

    /// As a Kobra S1 Max did: the record said 100 % from the print before, then the printer
    /// restarted in its first layer and came back idle.
    #[test]
    fn a_restart_mid_print_takes_only_what_was_printed() {
        for (got_to, layer, used) in [(0.0, 0, 0.0), (0.25, 50, 13.5)] {
            let dir = tempfile::tempdir().unwrap();
            let lib_dir = dir.path().join("library");
            std::fs::create_dir_all(&lib_dir).unwrap();
            let lib = Library::open_or_create(Box::new(FolderStore::new(&lib_dir)), "Test").unwrap();
            let mut r = run();
            r["progress"] = json!(1.0);
            lib.save_record(RecordKind::Print, r, None, None, "t").unwrap();
            lib.save_record(RecordKind::Spool, json!({ "id": "pla-1", "reagent_id": "x", "color": "Grey", "weight_g": 1000.0 }), None, None, "t").unwrap();
            let state = AppState::for_test(lib, dir.path().to_path_buf());
            let prints = || records(&state, RecordKind::Print).unwrap();

            let now = at("2026-12-22T10:20:00Z");
            let old = || job("completed", None, Some(4969.0));
            assert!(!settle_these(&state, prints(), &[entry(Live { progress: Some(got_to), layer: Some(layer), last_job: old(), ..live("printing") })], now));
            assert_eq!(prints()[0].record["progress"].as_f64(), Some(got_to));
            // Gone while it restarts: not over yet.
            assert!(!settle_these(&state, prints(), &[entry(Live::offline("off"))], now));
            assert!(settle_these(&state, prints(), &[entry(Live { last_job: old(), ..live("idle") })], now));
            let p = prints()[0].record.clone();
            assert_eq!((text(&p, "status"), num(&p, "used_g"), p.get("job_before")), (Some("error"), Some(used), None));
            let spool = records(&state, RecordKind::Spool).unwrap()[0].record.clone();
            assert_eq!(num(&spool, "remaining_g"), (got_to > 0.0).then_some(987.5));
        }
    }

    #[test]
    fn two_tries_with_same_print_id_keep_one_record_and_deduct_grams_once() {
        let dir = tempfile::tempdir().unwrap();
        let lib_dir = dir.path().join("library");
        std::fs::create_dir_all(&lib_dir).unwrap();
        let lib = Library::open_or_create(Box::new(FolderStore::new(&lib_dir)), "Test").unwrap();
        lib.save_record(
            RecordKind::Spool,
            json!({ "id": "pla-1", "reagent_id": "x", "color": "Grey", "weight_g": 1000.0 }),
            None,
            None,
            "t",
        )
        .unwrap();
        let state = AppState::for_test(lib, dir.path().to_path_buf());

        // Try 1: unsure answer saves an open print record with start_warning.
        let mut r1 = run();
        r1["seen_printing"] = json!(false);
        r1["progress"] = json!(0);
        r1["start_warning"] = json!("timed out");
        let saved1 = save_now(&state, RecordKind::Print, r1, None, None, None).unwrap();

        // Try 2: same print id updates that record instead of creating a second one.
        let mut r2 = saved1.record.clone();
        r2.as_object_mut().unwrap().remove("start_warning");
        save_now(&state, RecordKind::Print, r2, Some(saved1.path), Some(saved1.version), None).unwrap();

        let prints = || records(&state, RecordKind::Print).unwrap();
        assert_eq!(prints().len(), 1, "must keep a single print record across retries");

        // Printer prints and completes: grams are deducted exactly once.
        let t1 = at("2026-12-22T10:10:00Z");
        assert!(!settle_these(&state, prints(), &[entry(Live { progress: Some(0.5), ..live("printing") })], t1));
        let t2 = at("2026-12-22T10:30:00Z");
        assert!(settle_these(&state, prints(), &[entry(live("complete"))], t2));

        let spool = records(&state, RecordKind::Spool).unwrap()[0].record.clone();
        assert_eq!(num(&spool, "remaining_g"), Some(950.0));
        assert_eq!(spool["used_in"].as_array().unwrap().len(), 1);
    }
}
