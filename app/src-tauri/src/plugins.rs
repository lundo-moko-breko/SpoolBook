//! Plug-ins in the app (spec §6h): what they may read comes from the library,
//! what they send is saved like any other change, and the page's commands.
//! Installing, running and refusing is `spoolbook-plugins`; which fields go out
//! and what may come in is `spoolbook-data`.
//!
//! They run on the computer with the background work, so one Hub never runs a
//! plug-in twice.

use std::cell::RefCell;
use std::collections::{BTreeSet, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::Deserialize;
use serde_json::{json, Map, Value};
use spoolbook_core::library::{now_rfc3339, RecordKind};
use spoolbook_data::{self as data, Incoming, Read};
use spoolbook_plugins::manager::{Manager, Options, World};
use spoolbook_plugins::manifest::{Event, Manifest};
use spoolbook_secrets::{Error as SecretError, Secret};
use tauri::State;

use crate::host::Host;
use crate::{err, AppState, CmdResult, KEYCHAIN_SERVICE};

/// Longest list a plug-in gets.
const MOST: usize = 500;
/// A print that ended longer ago was read back from history, and isn't news.
const NEWS: Duration = Duration::from_secs(2 * 60 * 60);
/// Most messages one plug-in can have at a time, and send or change in an hour.
const NOTICES: usize = 20;
const NOTICES_AN_HOUR: usize = 30;

fn slot() -> &'static OnceLock<Arc<Manager>> {
    static M: OnceLock<Arc<Manager>> = OnceLock::new();
    &M
}

thread_local! {
    /// The plug-in whose change is being saved on this thread. It isn't told
    /// about its own change, or two of its runs could chase each other forever.
    static SAVING: RefCell<Option<String>> = const { RefCell::new(None) };
}

struct Workshop(Host);

pub(crate) fn start(host: Host, data_dir: PathBuf) {
    let Ok(program) = std::env::current_exe() else { return };
    let opts = Options { dir: data_dir.join("plugins"), program, public_key: public_key(), home: spoolbook_plugins::list::HOME.into(), longest: spoolbook_plugins::manager::LONGEST };
    let m = Arc::new(Manager::open(opts, Arc::new(Workshop(host.clone()))));
    if slot().set(m.clone()).is_err() {
        return;
    }
    std::thread::spawn(move || {
        // They have nothing to read until the library is open.
        crate::status_now(host.state());
        settle(host.state());
        share(host.state());
        loop {
            // For newer versions, and ones that must not run any more. Without
            // plug-ins, nothing goes out.
            if m.any() && !crate::hub_link::joined(host.state()) {
                if let Err(e) = m.keep_list_fresh() {
                    eprintln!("plug-ins: {e}");
                }
            }
            // Asks only when the last list is a few hours old, or didn't come.
            std::thread::sleep(Duration::from_secs(5 * 60));
        }
    });
}

/// A computer that joined a Hub has no library of its own, so its plug-ins rest
/// until it leaves.
pub(crate) fn settle(state: &AppState) {
    if let Some(m) = slot().get() {
        match crate::hub_link::joined(state) {
            true => m.stop(),
            false => m.start(),
        }
    }
}

/// The key the updates are signed with; the list uses the same one.
fn public_key() -> String {
    let conf: Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap_or_default();
    conf["plugins"]["updater"]["pubkey"].as_str().unwrap_or_default().into()
}

/// Folders with filaments from plug-ins, and a stamp for them.
pub(crate) fn filament_folders() -> (Vec<PathBuf>, String) {
    slot().get().map(|m| m.filament_folders()).unwrap_or_default()
}

/// Puts the enchantments of plug-ins in the library, where phones and the
/// other computers find them too. Each computer keeps a record of its own.
fn share(state: &AppState) {
    if let Some(m) = slot().get() {
        if let Err(e) = write_shared(state, m.enchantments().into_iter().map(|(from, e)| {
            let mut v = json!(e);
            v["from"] = json!(from);
            v["group"] = json!("Shared by others");
            v
        }).collect()) {
            eprintln!("plug-ins: couldn't share the enchantments: {e}");
        }
    }
}

fn write_shared(state: &AppState, recipes: Vec<Value>) -> CmdResult<()> {
    static ONE: Mutex<()> = Mutex::new(());
    let _one = ONE.lock().unwrap();
    let device = state.settings.lock().unwrap().device_id.clone();
    let id = format!("shared-enchantments-{device}");
    let old = crate::list_now(state, RecordKind::Setting)?.records.into_iter().find(|r| r.record["id"].as_str() == Some(id.as_str()));
    let was = old.as_ref().map(|r| r.record["recipes"].clone()).unwrap_or(json!([]));
    if was == json!(recipes) {
        return Ok(());
    }
    let (path, version) = old.map(|o| (o.path, o.version)).unzip();
    crate::save_now(state, RecordKind::Setting, json!({ "id": id, "recipes": recipes }), path, version, None)?;
    Ok(())
}

// ---- what happened -----------------------------------------------------------

/// Tells plug-ins about a saved record, on another thread: the library is held here.
pub(crate) fn on_record_saved(kind: RecordKind, record: &Value) {
    let Some(m) = slot().get() else { return };
    let Some((event, what)) = event_of(kind, record, chrono::Utc::now()) else { return };
    if event == Event::PrintEnded && !first_time(&what) {
        return;
    }
    let from = SAVING.with(|s| s.borrow().clone());
    let m = m.clone();
    std::thread::spawn(move || m.event(event, &what, from.as_deref()));
}

fn event_of(kind: RecordKind, record: &Value, now: chrono::DateTime<chrono::Utc>) -> Option<(Event, Value)> {
    match kind {
        RecordKind::Spool => Some((Event::SpoolChanged, data::spool(record))),
        RecordKind::Print => {
            let ended = matches!(record["status"].as_str()?, "completed" | "cancelled" | "error");
            let at = chrono::DateTime::parse_from_rfc3339(record["end"].as_str()?).ok()?;
            let ago = now.signed_duration_since(at).num_seconds();
            (ended && ago < NEWS.as_secs() as i64).then(|| (Event::PrintEnded, data::print(record)))
        }
        _ => None,
    }
}

/// A print's record is saved again for a note or a weight; it only ends once.
fn first_time(print: &Value) -> bool {
    static SEEN: OnceLock<Mutex<HashMap<String, Instant>>> = OnceLock::new();
    let mut seen = SEEN.get_or_init(Default::default).lock().unwrap();
    seen.retain(|_, t| t.elapsed() < NEWS * 2);
    seen.insert(format!("{}|{}", print["id"], print["status"]), Instant::now()).is_none()
}

// ---- data --------------------------------------------------------------------

fn records(state: &AppState, kind: RecordKind) -> Result<Vec<Value>, String> {
    if state.library.read().unwrap().is_none() {
        return Err("no library is open".into());
    }
    Ok(crate::list_now(state, kind)?.records.into_iter().map(|r| r.record).collect())
}

fn read(state: &AppState, topic: Read, options: &Value) -> Result<Value, String> {
    let list: Vec<Value> = match topic {
        Read::Spools => records(state, RecordKind::Spool)?.iter().map(data::spool).collect(),
        Read::Places => records(state, RecordKind::Place)?.iter().map(data::place).collect(),
        Read::Filaments => {
            // Yours, not the whole catalog.
            let owned: HashSet<String> = records(state, RecordKind::StashFilament)?.iter().filter_map(|r| r["reagent_id"].as_str().map(String::from)).collect();
            let (_, loaded) = crate::reagents_now(state)?;
            loaded.reagents.iter().filter(|r| owned.contains(&r.id)).map(|r| data::filament(&r.reagent)).collect()
        }
        Read::Printers => {
            let live = crate::scrying::live_now(state)?;
            records(state, RecordKind::Companion)?
                .iter()
                .map(|r| {
                    let now = live.iter().find(|l| Some(l.id.as_str()) == r["id"].as_str()).and_then(|l| serde_json::to_value(&l.live).ok());
                    data::printer(r, now.as_ref())
                })
                .collect()
        }
        Read::Prints => {
            let mut all = records(state, RecordKind::Print)?;
            all.sort_by(|a, b| b["start"].as_str().cmp(&a["start"].as_str()));
            let since = options["since"].as_str().unwrap_or("");
            all.iter().filter(|p| p["start"].as_str().unwrap_or("") >= since).take(MOST).map(data::print).collect()
        }
        Read::Sensors => {
            let days = options["days"].as_u64().unwrap_or(1).clamp(1, 31) as u32;
            crate::sensors::readings_now(state, days)?.iter().filter_map(|r| serde_json::to_value(r).ok()).map(|r| data::reading(&r)).collect()
        }
    };
    Ok(Value::Array(list))
}

fn write(state: &AppState, plugin: &Manifest, what: Incoming) -> Result<String, String> {
    match what {
        Incoming::SpoolWeight(w) => {
            let r = crate::list_now(state, RecordKind::Spool)?.records.into_iter().find(|r| r.record["id"].as_str() == Some(w.spool.as_str())).ok_or("there is no spool with that id")?;
            if r.record["emptied"].is_string() {
                return Err("that spool is marked as used up".into());
            }
            let grams = (w.remaining_g * 10.0).round() / 10.0;
            let mut record = r.record;
            let before = record["remaining_g"].as_f64();
            if before == Some(grams) {
                return Ok(format!("{} still has {grams} g", w.spool));
            }
            record["remaining_g"] = json!(grams);
            // Saved over the version that was read, so a change made meanwhile isn't lost.
            crate::save_now(state, RecordKind::Spool, record, Some(r.path), Some(r.version), None)?;
            Ok(match before {
                Some(b) => format!("Changed {} from {b} g to {grams} g", w.spool),
                None => format!("Set {} to {grams} g", w.spool),
            })
        }
        Incoming::SensorReadings(list) => {
            let id = format!("plugin-{}", plugin.id);
            let sensors: Vec<Value> = list
                .iter()
                .map(|r| json!({ "id": format!("plugin:{}:{}", plugin.id, r.sensor), "name": r.name, "maker": plugin.name, "temperature_c": r.temperature_c, "humidity_pct": r.humidity_pct }))
                .collect();
            let report = json!({ "_device": { "id": id, "name": plugin.name, "kind": "familiar" }, "version": plugin.version, "sensors": sensors });
            crate::sensors::familiar_report(state, report)?;
            Ok(match list.len() {
                1 => "Added 1 reading".into(),
                n => format!("Added {n} readings"),
            })
        }
        Incoming::Notice(n) => {
            // With its length, the id ends in one place only: "a" with the key "b-c" isn't "a-b" with "c".
            let mine = format!("plugin-{}-{}-", plugin.id.len(), plugin.id);
            let id = format!("{mine}{}", n.key);
            let all = crate::list_now(state, RecordKind::Notice)?.records;
            let have = all.iter().filter(|r| r.record["id"].as_str().is_some_and(|i| i.starts_with(&mine))).count();
            let old = all.into_iter().find(|r| r.record["id"].as_str() == Some(id.as_str()));
            // The same words again are no news, also after someone cleared them.
            let text = if n.text.is_empty() { format!("From the plug-in {}", plugin.name) } else { format!("{}\nFrom the plug-in {}", n.text, plugin.name) };
            if old.as_ref().is_some_and(|o| o.record["title"].as_str() == Some(n.title.as_str()) && o.record["text"].as_str() == Some(text.as_str())) {
                return Ok(format!("The message “{}” is there already", n.title));
            }
            if old.is_none() && have >= NOTICES {
                return Err(format!("it has {NOTICES} messages already; use the same key again to replace one"));
            }
            if !room_for_notice(&plugin.id, Instant::now()) {
                return Err(format!("too many messages: {NOTICES_AN_HOUR} an hour is the most"));
            }
            let record = json!({ "id": id, "kind": "other", "title": n.title, "text": text, "level": n.level, "at": now_rfc3339() });
            let (path, version) = old.map(|o| (o.path, o.version)).unzip();
            crate::save_now(state, RecordKind::Notice, record, path, version, None)?;
            Ok(format!("Sent the message “{}”", n.title))
        }
    }
}

/// Counts a message, unless the plug-in sent too many in the last hour. Turning
/// it off and on doesn't start the count again.
fn room_for_notice(plugin: &str, now: Instant) -> bool {
    static SENT: OnceLock<Mutex<HashMap<String, Vec<Instant>>>> = OnceLock::new();
    let mut sent = SENT.get_or_init(Default::default).lock().unwrap();
    let mine = sent.entry(plugin.into()).or_default();
    mine.retain(|t| now.duration_since(*t) < Duration::from_secs(60 * 60));
    let room = mine.len() < NOTICES_AN_HOUR;
    if room {
        mine.push(now);
    }
    room
}

impl World for Workshop {
    fn read(&self, topic: Read, options: &Value) -> Result<Value, String> {
        read(self.0.state(), topic, options)
    }

    fn write(&self, plugin: &Manifest, what: Incoming) -> Result<String, String> {
        SAVING.with(|s| *s.borrow_mut() = Some(plugin.id.clone()));
        let done = write(self.0.state(), plugin, what);
        SAVING.with(|s| *s.borrow_mut() = None);
        if done.is_ok() {
            self.0.emit("library-changed", "plugin");
        }
        done
    }

    fn secret(&self, name: &str) -> Option<String> {
        Secret::new(KEYCHAIN_SERVICE, name).get().ok()
    }

    fn keep_secret(&self, name: &str, value: Option<&str>) -> Result<(), String> {
        let s = Secret::new(KEYCHAIN_SERVICE, name);
        match value {
            Some(v) => s.set(v).map_err(|e| format!("Couldn't save the password in this computer's keychain: {e}")),
            None => match s.delete() {
                Ok(()) | Err(SecretError::NoEntry) => Ok(()),
                Err(e) => Err(format!("Couldn't delete the password from this computer's keychain: {e}")),
            },
        }
    }

    fn changed(&self) {
        share(self.0.state());
        self.0.emit("plugins-changed", Value::Null);
    }
}

// ---- the page ----------------------------------------------------------------

/// One command for the Plug-ins page; `cmd` names what to do. Only this
/// computer's own window can call it: it isn't in the Hub's list.
#[tauri::command]
pub(crate) async fn plugins(state: State<'_, Arc<AppState>>, cmd: String, args: Option<Value>) -> CmdResult<Value> {
    if cmd == "opened" {
        // A plug-in's file someone opened. On a joined computer it has nowhere to go.
        let take = args.is_some_and(|a| a["on"] == true);
        let file = crate::open_files::waiting(take || crate::hub_link::joined(&state));
        if file.is_some() {
            crate::hub_link::refuse_if_joined(&state).map_err(|_| "Plug-ins are installed on the Hub's computer. Open this file there.")?;
        }
        return Ok(json!(file));
    }
    crate::hub_link::refuse_if_joined(&state)?;
    let Some(m) = slot().get().cloned() else {
        return Err(match crate::host::elsewhere() {
            true => "SpoolBook also runs in the background on this computer, and plug-ins belong to that one. Quit it to change them here.".into(),
            false => "Plug-ins couldn't start on this computer.".into(),
        });
    };
    tauri::async_runtime::spawn_blocking(move || dispatch(&m, &cmd, args.unwrap_or(Value::Null))).await.map_err(err)?
}

fn dispatch(m: &Manager, cmd: &str, args: Value) -> CmdResult<Value> {
    #[derive(Deserialize, Default)]
    #[serde(default, deny_unknown_fields)]
    struct Args {
        id: String,
        path: Option<String>,
        sha256: String,
        allow: BTreeSet<String>,
        key: String,
        on: bool,
        keep: bool,
        values: Map<String, Value>,
        action: String,
    }
    let a: Args = match args {
        Value::Null => Args::default(),
        v => serde_json::from_value(v).map_err(err)?,
    };
    match cmd {
        "list" => {}
        "browse" => {
            // An older list still helps when GitHub can't be reached.
            let problem = m.update_list().err();
            return Ok(json!({ "offers": m.browse(), "problem": problem }));
        }
        "inspect" => return serde_json::to_value(m.inspect(Path::new(&a.path.unwrap_or_default()))?).map_err(err),
        "act" => return Ok(json!(m.act(&a.id, &a.action)?)),
        "install" => match &a.path {
            Some(p) => m.install_file(Path::new(p), &a.sha256, &a.allow)?,
            None => m.install_listed(&a.id, &a.sha256, &a.allow)?,
        },
        "turn" => m.turn(&a.id, a.on)?,
        "allow" => m.allow(&a.id, &a.key, a.on)?,
        "set" => m.set(&a.id, a.values)?,
        "remove" => m.remove(&a.id, a.keep)?,
        _ => return Err(format!("Unknown command: {cmd}")),
    }
    serde_json::to_value(m.view()).map_err(err)
}

#[cfg(test)]
mod tests {
    use super::*;
    use spoolbook_core::library::Library;
    use spoolbook_core::store::FolderStore;

    fn state(dir: &Path) -> AppState {
        let lib = Library::open_or_create(Box::new(FolderStore::new(dir.join("lib"))), "Test").unwrap();
        AppState::for_test(lib, dir.into())
    }

    fn plugin() -> Manifest {
        Manifest::parse(br#"{"api":1,"id":"scale","name":"Scale","version":"1.0.0","summary":"s","author":{"name":"Lundo"},"license":"MIT"}"#).unwrap()
    }

    #[test]
    fn a_weight_is_saved_and_nothing_else_changes() {
        let dir = tempfile::tempdir().unwrap();
        let s = state(dir.path());
        let spool = json!({ "id": "petg-black-1", "reagent_id": "petg", "color": "Black", "remaining_g": 700.0, "price": 14.99, "notes": "mine" });
        crate::save_now(&s, RecordKind::Spool, spool, None, None, None).unwrap();
        let weigh = |id: &str, g: f64| write(&s, &plugin(), data::check(data::Write::SpoolWeight, json!({ "spool": id, "remaining_g": g })).unwrap());
        assert_eq!(weigh("petg-black-1", 512.34).unwrap(), "Changed petg-black-1 from 700 g to 512.3 g");
        assert!(weigh("petg-black-2", 1.0).is_err());
        let r = &crate::list_now(&s, RecordKind::Spool).unwrap().records[0].record;
        assert_eq!((r["remaining_g"].as_f64(), r["price"].as_f64(), r["notes"].as_str()), (Some(512.3), Some(14.99), Some("mine")));
        // What it reads back has no price or notes.
        let seen = read(&s, Read::Spools, &Value::Null).unwrap();
        assert!(seen[0]["price"].is_null() && seen[0]["notes"].is_null() && seen[0]["remaining_g"] == 512.3);
    }

    #[test]
    fn a_message_says_who_it_is_from_and_comes_once() {
        let dir = tempfile::tempdir().unwrap();
        let s = state(dir.path());
        let send = |title: &str| write(&s, &plugin(), data::check(data::Write::Notices, json!({ "key": "low", "title": title, "level": "warning" })).unwrap());
        send("Low").unwrap();
        assert!(send("Low").unwrap().contains("already"));
        send("Lower").unwrap();
        let all = crate::list_now(&s, RecordKind::Notice).unwrap().records;
        assert_eq!(all.len(), 1);
        assert_eq!((all[0].record["title"].as_str(), all[0].record["text"].as_str()), (Some("Lower"), Some("From the plug-in Scale")));
    }

    #[test]
    fn messages_have_limits() {
        let dir = tempfile::tempdir().unwrap();
        let s = state(dir.path());
        let mut p = plugin();
        p.id = "chatty".into();
        let send = |p: &Manifest, key: String, title: &str| write(&s, p, data::check(data::Write::Notices, json!({ "key": key, "title": title })).unwrap());
        for i in 0..NOTICES {
            send(&p, format!("k{i}"), "a").unwrap();
        }
        assert!(send(&p, "more".into(), "a").unwrap_err().contains("already"));
        for i in 0..NOTICES_AN_HOUR - NOTICES {
            send(&p, "k0".into(), &format!("b{i}")).unwrap();
        }
        assert!(send(&p, "k0".into(), "c").unwrap_err().contains("an hour"));
        let later = Instant::now() + Duration::from_secs(60 * 60 + 1);
        assert!(room_for_notice("chatty", later));

        // "chatty" with the key "two-k" isn't "chatty-two" with the key "k".
        p.id = "chatty-two".into();
        send(&p, "k".into(), "mine").unwrap();
        let ids: Vec<Value> = crate::list_now(&s, RecordKind::Notice).unwrap().records.into_iter().map(|r| r.record["id"].clone()).collect();
        assert!(ids.contains(&json!("plugin-10-chatty-two-k")) && ids.contains(&json!("plugin-6-chatty-k0")));
    }

    #[test]
    fn readings_are_its_own_sensors() {
        let dir = tempfile::tempdir().unwrap();
        let s = state(dir.path());
        let r = data::check(data::Write::SensorReadings, json!([{ "sensor": "box", "name": "Dry box", "humidity_pct": 18 }])).unwrap();
        assert_eq!(write(&s, &plugin(), r).unwrap(), "Added 1 reading");
        let all = crate::sensors::familiars_now(&s).unwrap();
        assert_eq!((all[0].id.as_str(), all[0].sensors[0].id.as_str()), ("plugin-scale", "plugin:scale:box"));
    }

    #[test]
    fn a_print_ends_once_and_only_when_it_is_news() {
        let now = chrono::DateTime::parse_from_rfc3339("2026-12-28T12:00:00Z").unwrap().to_utc();
        let p = |status: &str, end: &str| json!({ "id": "kobra-1", "companion": "kobra", "status": status, "end": end, "client": "ACME" });
        let (e, what) = event_of(RecordKind::Print, &p("completed", "2026-12-28T11:59:00Z"), now).unwrap();
        assert!(e == Event::PrintEnded && what["client"].is_null());
        assert!(event_of(RecordKind::Print, &p("printing", "2026-12-28T11:59:00Z"), now).is_none());
        assert!(event_of(RecordKind::Print, &p("completed", "2026-12-27T11:59:00Z"), now).is_none());
        assert!(event_of(RecordKind::Journal, &p("completed", "2026-12-28T11:59:00Z"), now).is_none());
        assert!(first_time(&what) && !first_time(&what));
    }

    #[test]
    fn shared_enchantments_come_and_go() {
        let dir = tempfile::tempdir().unwrap();
        let s = state(dir.path());
        let count = || crate::list_now(&s, RecordKind::Setting).unwrap().records.iter().find(|r| r.record["id"] == "shared-enchantments-test-device").map(|r| r.record["recipes"].as_array().unwrap().len());
        write_shared(&s, vec![]).unwrap();
        assert_eq!(count(), None, "nothing is written when there is nothing to share");
        write_shared(&s, vec![json!({ "id": "a-b" })]).unwrap();
        assert_eq!(count(), Some(1));
        write_shared(&s, vec![]).unwrap();
        assert_eq!(count(), Some(0));
    }

    #[test]
    fn the_key_is_there() {
        assert!(public_key().len() > 50);
    }
}
