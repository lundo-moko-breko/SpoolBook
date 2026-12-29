//! When a print that ended stops counting as "Finished".
//!
//! Printers (Klipper especially) say "complete" until the next print. The
//! library's rule says when SpoolBook shows Idle again: after a time, when the
//! plate check sees an empty plate, or whichever comes first. It is worked out
//! here, so every phone and computer on a Hub shows the same. The printer's own
//! `state` is passed on unchanged; the app shows Idle when `Ended::over` is set.

use std::collections::HashMap;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use spoolbook_core::library::RecordKind;

use crate::scrying::LiveEntry;
use crate::watching::{PlateState, PlateWatch};
use crate::{AppState, CmdResult};

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Ended {
    /// `complete` or `cancelled`.
    pub(crate) state: String,
    pub(crate) at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) file: Option<String>,
    /// The rule says it is over: show Idle.
    pub(crate) over: bool,
    /// Someone or the plate check said the plate is empty. Time alone never does.
    pub(crate) cleared: bool,
    /// It was over before SpoolBook first looked, so `at` is only when it looked.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub(crate) unseen: bool,
}

/// What is remembered about a printer between looks and restarts.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "is", rename_all = "snake_case")]
enum Seen {
    Printing,
    Ended {
        state: String,
        #[serde(default)]
        file: Option<String>,
        #[serde(default)]
        job: Option<String>,
        at: String,
        #[serde(default)]
        cleared: bool,
        #[serde(default)]
        unseen: bool,
    },
}

type All = HashMap<String, Seen>;

/// Kept in this computer's app folder, not in the library: each computer that
/// reads the printers itself has its own.
#[derive(Default)]
pub(crate) struct Memory(Option<All>);

#[derive(Debug, Clone, Copy, PartialEq, Default, Deserialize)]
#[serde(rename_all = "snake_case")]
enum How {
    Time,
    /// The plate check decides; time does for a printer without one.
    #[default]
    Picture,
    Either,
}

#[derive(Debug, Clone, Copy, PartialEq)]
struct Rule {
    how: How,
    /// 0: until the next print.
    minutes: i64,
}

fn rule(state: &AppState) -> Rule {
    let lib = state.library.read().unwrap();
    let settings = lib.as_ref().and_then(|l| l.list_records(RecordKind::Setting).ok()).map(|(r, _)| r).unwrap_or_default();
    rule_from(settings.iter().find(|r| r.record.get("id").and_then(Value::as_str) == Some("stash")).and_then(|r| r.record.get("finished")))
}

fn rule_from(v: Option<&Value>) -> Rule {
    Rule {
        how: v.and_then(|v| v.get("rule")).and_then(|x| serde_json::from_value(x.clone()).ok()).unwrap_or_default(),
        minutes: v.and_then(|v| v.get("minutes")).and_then(Value::as_i64).filter(|m| (0..=7 * 24 * 60).contains(m)).unwrap_or(30),
    }
}

fn is_over(rule: Rule, plate: Option<&PlateState>, age_secs: i64) -> bool {
    let by_time = rule.minutes > 0 && age_secs > rule.minutes * 60;
    match (rule.how, plate) {
        (How::Time, _) => by_time,
        (_, Some(PlateState::Clear)) => true,
        (How::Picture, Some(PlateState::Objects | PlateState::Waiting)) => false,
        _ => by_time,
    }
}

/// One look at a printer. None when it isn't at the end of a print.
fn look(all: &mut All, e: &LiveEntry, plate: Option<&PlateWatch>, rule: Rule, now: chrono::DateTime<chrono::Utc>) -> Option<Ended> {
    let l = &e.live;
    match l.state.as_str() {
        "printing" | "paused" => {
            if all.get(&e.id) != Some(&Seen::Printing) {
                all.insert(e.id.clone(), Seen::Printing);
            }
            return None;
        }
        "complete" | "cancelled" => {}
        _ => return None,
    }
    let same = matches!(all.get(&e.id), Some(Seen::Ended { state, file, job, .. })
        if *state == l.state && *file == l.file && (job.is_none() || l.job_id.is_none() || *job == l.job_id));
    if !same {
        let unseen = !all.contains_key(&e.id);
        all.insert(e.id.clone(), Seen::Ended { state: l.state.clone(), file: l.file.clone(), job: l.job_id.clone(), at: e.at.clone(), cleared: false, unseen });
    }
    let Some(Seen::Ended { at, cleared, unseen, .. }) = all.get(&e.id) else { return None };
    let watched = plate.and_then(|p| p.ended_at.clone());
    let unseen = *unseen && watched.is_none();
    let at = watched.unwrap_or_else(|| at.clone());
    let age = chrono::DateTime::parse_from_rfc3339(&at).map(|t| (now - t.to_utc()).num_seconds()).unwrap_or(0);
    let plate = plate.map(|p| &p.state);
    Some(Ended {
        state: l.state.clone(),
        at,
        file: l.file.clone(),
        over: *cleared || is_over(rule, plate, age),
        cleared: *cleared || plate == Some(&PlateState::Clear),
        unseen,
    })
}

fn file(state: &AppState) -> PathBuf {
    state.settings_path.with_file_name("finished-prints.json")
}

/// Runs `f` on what is remembered, and saves it when that changed.
fn with<T>(state: &AppState, f: impl FnOnce(&mut All) -> T) -> T {
    let mut m = state.finished.lock().unwrap();
    let all = m.0.get_or_insert_with(|| std::fs::read(file(state)).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default());
    let before = all.clone();
    let out = f(all);
    if *all != before {
        let (to, part) = (file(state), file(state).with_extension("part"));
        // Not saved: only forgotten at the next start.
        let _ = serde_json::to_vec(all).map_err(std::io::Error::other).and_then(|b| std::fs::write(&part, b)).and_then(|_| std::fs::rename(&part, &to));
    }
    out
}

/// Adds how the last print ended to what was just read.
pub(crate) fn note(state: &AppState, entries: &mut [LiveEntry]) {
    let rule = rule(state);
    let now = chrono::Utc::now();
    with(state, |all| {
        for e in entries {
            let plate = crate::watching::plate_watch_now(&e.id);
            e.ended = look(all, e, plate.as_ref(), rule, now);
            e.plate_watch = e.ended.is_some().then_some(plate).flatten();
        }
    });
}

/// "Bed cleared", for everyone. Nothing is sent to the printer. False when the
/// printer isn't at the end of a print.
pub(crate) fn bed_cleared(state: &AppState, id: &str) -> bool {
    with(state, |all| match all.get_mut(id) {
        Some(Seen::Ended { cleared, .. }) => {
            *cleared = true;
            true
        }
        _ => false,
    })
}

#[tauri::command]
pub(crate) fn printer_bed_cleared(state: tauri::State<'_, std::sync::Arc<AppState>>, id: String) -> CmdResult<bool> {
    Ok(bed_cleared(&state, &id))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn entry(state: &str, at: &str) -> LiveEntry {
        LiveEntry {
            id: "a1".into(),
            nickname: "Desk A1".into(),
            kind: "bambu".into(),
            host: None,
            live: spoolbook_scrying::Live { online: true, state: state.into(), file: Some("vase.3mf".into()), ..Default::default() },
            needs: None,
            at: at.into(),
            ended: None,
            plate_watch: None,
        }
    }
    fn at(s: &str) -> chrono::DateTime<chrono::Utc> {
        chrono::DateTime::parse_from_rfc3339(s).unwrap().to_utc()
    }

    #[test]
    fn each_rule_decides_as_it_says() {
        let r = |how| Rule { how, minutes: 30 };
        let (clear, objects) = (Some(&PlateState::Clear), Some(&PlateState::Objects));
        for (how, plate, mins, over) in [
            (How::Time, clear, 5, false),
            (How::Time, objects, 31, true),
            (How::Picture, clear, 5, true),
            (How::Picture, objects, 600, false),
            (How::Picture, Some(&PlateState::Unsure), 31, true),
            (How::Picture, None, 29, false),
            (How::Picture, None, 31, true),
            (How::Either, clear, 5, true),
            (How::Either, objects, 5, false),
            (How::Either, objects, 31, true),
        ] {
            assert_eq!(is_over(r(how), plate, mins * 60), over, "{how:?} {plate:?} {mins}");
        }
        assert!(!is_over(Rule { how: How::Time, minutes: 0 }, None, 9_999_999));
    }

    #[test]
    fn a_missing_or_odd_rule_is_todays_behaviour() {
        let usual = Rule { how: How::Picture, minutes: 30 };
        assert_eq!(rule_from(None), usual);
        assert_eq!(rule_from(Some(&json!({ "rule": "moon", "minutes": -4 }))), usual);
        assert_eq!(rule_from(Some(&json!({ "rule": "either", "minutes": 0 }))), Rule { how: How::Either, minutes: 0 });
    }

    #[test]
    fn follows_a_print_from_start_to_the_next() {
        let rule = Rule { how: How::Time, minutes: 30 };
        let mut all = All::new();
        // Finished before SpoolBook ever looked.
        let e = entry("complete", "2026-12-28T10:00:00Z");
        assert!(look(&mut all, &e, None, rule, at("2026-12-28T10:00:00Z")).unwrap().unseen);

        assert_eq!(look(&mut all, &entry("printing", "2026-12-28T11:00:00Z"), None, rule, at("2026-12-28T11:00:00Z")), None);
        // The same file again: a new end.
        let e = entry("complete", "2026-12-28T12:00:00Z");
        let x = look(&mut all, &e, None, rule, at("2026-12-28T12:00:00Z")).unwrap();
        assert_eq!((x.at.as_str(), x.over, x.cleared, x.unseen), ("2026-12-28T12:00:00Z", false, false, false));
        // Offline in between changes nothing.
        assert_eq!(look(&mut all, &entry("offline", "2026-12-28T12:10:00Z"), None, rule, at("2026-12-28T12:10:00Z")), None);
        let e = entry("complete", "2026-12-28T12:31:00Z");
        let x = look(&mut all, &e, None, rule, at("2026-12-28T12:31:00Z")).unwrap();
        // Over by time, but nobody has said the plate is empty.
        assert_eq!((x.at.as_str(), x.over, x.cleared), ("2026-12-28T12:00:00Z", true, false));
    }

    #[test]
    fn bed_cleared_counts_for_everyone_and_survives_a_restart() {
        let dir = tempfile::tempdir().unwrap();
        let lib_dir = dir.path().join("library");
        std::fs::create_dir_all(&lib_dir).unwrap();
        let open = || {
            let lib = spoolbook_core::library::Library::open_or_create(Box::new(spoolbook_core::store::FolderStore::new(&lib_dir)), "Test").unwrap();
            AppState::for_test(lib, dir.path().to_path_buf())
        };
        let state = open();
        let now = spoolbook_core::library::now_rfc3339();
        assert!(!bed_cleared(&state, "a1"));
        note(&state, &mut [entry("printing", &now)]);
        assert!(!bed_cleared(&state, "a1"));
        let mut e = [entry("complete", &now)];
        note(&state, &mut e);
        assert!(!e[0].ended.as_ref().unwrap().over);
        assert!(bed_cleared(&state, "a1"));

        let state = open();
        note(&state, &mut e);
        let x = e[0].ended.as_ref().unwrap();
        assert!(x.over && x.cleared && !x.unseen);
        // The printer's own state is passed on as it is.
        assert_eq!(e[0].live.state, "complete");
        // The next print starts clean.
        note(&state, &mut [entry("printing", &now)]);
        note(&state, &mut e);
        assert!(!e[0].ended.as_ref().unwrap().cleared);
    }
}
