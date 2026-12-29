//! Notices about printers: a print ended, paused, or the printer has an error.
//! They happen once, so they are raised where the printers are watched, with or
//! without a window. Notices about lasting things (a low spool, maintenance)
//! are worked out by the window (`notices.ts`): they are still true when it opens.

use std::collections::HashMap;

use chrono::{DateTime, Utc};
use serde_json::{json, Value};
use spoolbook_core::library::{now_rfc3339, RecordKind};
use spoolbook_core::slug::slugify;

use crate::scrying::LiveEntry;
use crate::{save_now, AppState, CmdResult};

/// Whether each printer was paused or in error at the last look, by notice id.
pub(crate) type Active = HashMap<String, bool>;

fn file_name(f: Option<&str>) -> &str {
    f.and_then(|f| f.rsplit(['/', '\\']).next()).filter(|f| !f.is_empty()).unwrap_or("a print")
}

fn cut(s: String, n: usize) -> String {
    s.chars().take(n).collect()
}

/// A print that ended, unless it is old news.
fn ended(e: &LiveEntry, now: DateTime<Utc>) -> Option<Value> {
    let x = e.ended.as_ref().filter(|x| !x.unseen)?;
    let at = DateTime::parse_from_rfc3339(&x.at).ok()?.to_utc();
    if now - at >= chrono::TimeDelta::hours(12) {
        return None;
    }
    let done = x.state == "complete";
    let file = file_name(x.file.as_deref());
    Some(json!({
        // News once: the key is the printer, file and day.
        "id": cut(slugify(&format!("print-{}-{}-{file}-{}", if done { "done" } else { "stopped" }, e.id, at.format("%Y%m%d"))), 120),
        "kind": if done { "print_done" } else { "print_failed" },
        "level": if done { "info" } else { "warning" },
        "mode": "event",
        "title": format!("{} {} {file}", e.nickname, if done { "finished" } else { "stopped" }),
        "text": if done { "Take it off the plate, and give it a verdict in the Print log if you like." } else { "The print was cancelled before the end. Say why in the Print log, so the filament use is right." },
        "at": x.at,
        "link": { "page": "prints", "focus": e.id, "label": "Open the Print log" },
        "about": { "printer": e.id, "file": x.file },
    }))
}

fn job(e: &LiveEntry) -> String {
    let j = cut(slugify(file_name(e.live.file.as_deref())), 60);
    if j.is_empty() { "idle".into() } else { j }
}

fn now_wrong(e: &LiveEntry, state: &str) -> Option<Value> {
    let l = &e.live;
    let own = l.message.as_deref().filter(|m| !m.is_empty());
    let (prefix, kind, level, title, text) = match state {
        "error" => ("error", "printer_error", "critical", format!("{} reports an error", e.nickname), own.or(l.problem.as_deref()).unwrap_or("The printer stopped with an error. Check it before starting another print.")),
        "paused" => ("paused", "print_paused", "warning", format!("{} paused {}", e.nickname, file_name(l.file.as_deref())), own.unwrap_or("The print is waiting. It may need filament, or a look at the plate.")),
        _ => return None,
    };
    Some(json!({
        "id": format!("{prefix}-{}-{}", e.id, job(e)),
        "kind": kind, "level": level, "mode": "event", "title": title, "text": text,
        "at": now_rfc3339(),
        "link": { "page": "monitor", "focus": e.id, "label": "Open the printer" },
        "about": { "printer": e.id, "file": l.file },
    }))
}

/// Saves the new ones. Whether there were any.
pub(crate) fn raise(state: &AppState, live: &[LiveEntry], active: &mut Active, now: DateTime<Utc>) -> CmdResult<bool> {
    let ends: Vec<Value> = live.iter().filter_map(|e| ended(e, now)).collect();
    let mut wrong: Vec<Value> = Vec::new();
    for e in live.iter().filter(|e| e.live.online) {
        let n = now_wrong(e, &e.live.state);
        let id = n.as_ref().and_then(|n| n["id"].as_str()).map(String::from);
        // The others of this printer are over.
        let mine = [format!("error-{}-", e.id), format!("paused-{}-", e.id)];
        for (k, on) in active.iter_mut() {
            if Some(k) != id.as_ref() && mine.iter().any(|m| k.starts_with(m)) {
                *on = false;
            }
        }
        wrong.extend(n);
    }
    if ends.is_empty() && wrong.is_empty() {
        return Ok(false);
    }
    let have = {
        let lib = state.library.read().unwrap();
        let Some(lib) = lib.as_ref() else { return Ok(false) };
        lib.list_records(RecordKind::Notice).map_err(crate::err)?.0
    };
    let find = |id: &Value| have.iter().find(|h| h.record.get("id") == Some(id));
    let mut changed = false;
    // A save that is refused: another computer raised it a moment ago.
    for n in ends {
        // The same printer and file within 3 hours is the same print, seen by another computer.
        let near = have.iter().any(|h| {
            h.record["kind"] == n["kind"] && h.record["about"] == n["about"] && match (h.record["at"].as_str().map(DateTime::parse_from_rfc3339), n["at"].as_str().map(DateTime::parse_from_rfc3339)) {
                (Some(Ok(a)), Some(Ok(b))) => (a - b).abs() < chrono::TimeDelta::hours(3),
                _ => false,
            }
        });
        if !near && find(&n["id"]).is_none() {
            changed |= save_now(state, RecordKind::Notice, n, None, None, None).is_ok();
        }
    }
    for n in wrong {
        let id = n["id"].as_str().unwrap_or_default().to_string();
        let before = active.insert(id, true);
        match find(&n["id"]) {
            None => changed |= save_now(state, RecordKind::Notice, n, None, None, None).is_ok(),
            // Cleared, over, and now it happens again.
            Some(h) if before == Some(false) && h.record.get("cleared_at").is_some() => {
                changed |= save_now(state, RecordKind::Notice, n, Some(h.path.clone()), Some(h.version.clone()), None).is_ok();
            }
            Some(_) => {}
        }
    }
    Ok(changed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use spoolbook_core::library::Library;
    use spoolbook_core::store::FolderStore;
    use spoolbook_scrying::Live;

    fn entry(state: &str) -> LiveEntry {
        LiveEntry {
            id: "a1".into(),
            nickname: "Desk A1".into(),
            kind: "bambu".into(),
            host: None,
            live: Live { online: true, state: state.into(), file: Some("jobs/Vase.3mf".into()), ..Default::default() },
            needs: None,
            at: now_rfc3339(),
            ended: None,
            plate_watch: None,
        }
    }

    #[test]
    fn raises_each_thing_once() {
        let dir = tempfile::tempdir().unwrap();
        let lib_dir = dir.path().join("library");
        std::fs::create_dir_all(&lib_dir).unwrap();
        let lib = Library::open_or_create(Box::new(FolderStore::new(&lib_dir)), "Test").unwrap();
        let state = AppState::for_test(lib, dir.path().to_path_buf());
        let mut active = Active::new();
        let all = || state.library.read().unwrap().as_ref().unwrap().list_records(RecordKind::Notice).unwrap().0;
        let now = Utc::now();
        let mut look = |e: &LiveEntry| raise(&state, std::slice::from_ref(e), &mut active, now).unwrap();

        // Finished before SpoolBook looked: no news.
        let mut done = [entry("complete")];
        crate::finished::note(&state, &mut done);
        assert!(!look(&done[0]));

        crate::finished::note(&state, &mut [entry("printing")]);
        crate::finished::note(&state, &mut done);
        assert!(look(&done[0]));
        assert!(!look(&done[0]), "once");
        let n = all()[0].record.clone();
        assert_eq!(n["title"], "Desk A1 finished Vase.3mf");
        assert_eq!(n["id"], format!("print-done-a1-vase-3mf-{}", now.format("%Y%m%d")));

        // Paused, cleared by someone, still paused: stays cleared. Paused again: back.
        assert!(look(&entry("paused")));
        let p = all().into_iter().find(|n| n.record["kind"] == "print_paused").unwrap();
        assert_eq!(p.record["id"], "paused-a1-vase-3mf");
        let mut r = p.record.clone();
        r["cleared_at"] = json!(now_rfc3339());
        save_now(&state, RecordKind::Notice, r, Some(p.path), Some(p.version), None).unwrap();
        assert!(!look(&entry("paused")));
        assert!(!look(&entry("printing")));
        assert!(look(&entry("paused")));
        let p = all().into_iter().find(|n| n.record["kind"] == "print_paused").unwrap();
        assert!(p.record.get("cleared_at").is_none_or(Value::is_null));

        assert!(look(&entry("error")));
        assert!(!look(&LiveEntry { live: Live::offline("off"), ..entry("x") }));
        assert_eq!(all().len(), 3);
    }
}
