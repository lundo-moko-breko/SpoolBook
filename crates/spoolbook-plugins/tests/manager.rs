//! The whole way: a packed plug-in installed, run in its own program, and held
//! to what it was allowed.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::io::{BufRead, BufReader, Read as _, Write as _};
use std::net::TcpListener;
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::{json, Map, Value};
use spoolbook_data::{Incoming, Read};
use spoolbook_plugins::list::{Entry, List, Withdrawn};
use spoolbook_plugins::manager::{Options, State, View, LONGEST};
use spoolbook_plugins::manifest::Event;
use spoolbook_plugins::{Manager, Manifest, Package, World};

#[derive(Default)]
struct Pretend {
    wrote: Mutex<Vec<String>>,
    secrets: Mutex<HashMap<String, String>>,
    told: AtomicUsize,
}

impl World for Pretend {
    fn changed(&self) {
        self.told.fetch_add(1, Ordering::SeqCst);
    }
    fn read(&self, topic: Read, _: &Value) -> Result<Value, String> {
        Ok(json!([{ "id": "s1", "topic": topic.id() }]))
    }
    fn write(&self, plugin: &Manifest, what: Incoming) -> Result<String, String> {
        self.wrote.lock().unwrap().push(format!("{}: {what:?}", plugin.id));
        Ok("Saved it".into())
    }
    fn secret(&self, name: &str) -> Option<String> {
        self.secrets.lock().unwrap().get(name).cloned()
    }
    fn keep_secret(&self, name: &str, value: Option<&str>) -> Result<(), String> {
        let mut s = self.secrets.lock().unwrap();
        match value {
            Some(v) => s.insert(name.into(), v.into()),
            None => s.remove(name),
        };
        Ok(())
    }
}

struct Bench {
    dir: tempfile::TempDir,
    world: Arc<Pretend>,
    m: Manager,
}

fn open(dir: &std::path::Path, world: Arc<Pretend>, key: &str, home: &str) -> Manager {
    open_for(dir, world, key, home, LONGEST)
}

fn open_for(dir: &std::path::Path, world: Arc<Pretend>, key: &str, home: &str, longest: Duration) -> Manager {
    let program = PathBuf::from(env!("CARGO_BIN_EXE_spoolbook-plugin-host"));
    Manager::open(Options { dir: dir.join("plugins"), program, public_key: key.into(), home: home.into(), longest }, world)
}

fn bench() -> Bench {
    let dir = tempfile::tempdir().unwrap();
    let world = Arc::new(Pretend::default());
    Bench { m: open(dir.path(), world.clone(), "", "http://127.0.0.1:1/"), dir, world }
}

fn package(version: &str, more: Value, code: &str) -> Package {
    let mut m = json!({ "api": 1, "id": "test-one", "name": "Test one", "version": version, "summary": "Tests things", "author": { "name": "Lundo" }, "license": "MIT" });
    m.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
    let files = BTreeMap::from([
        ("plugin.json".to_string(), serde_json::to_vec(&m).unwrap()),
        ("main.js".into(), code.as_bytes().to_vec()),
        ("README.md".into(), b"# Test".to_vec()),
        ("LICENSE".into(), b"MIT".to_vec()),
    ]);
    Package::check(files).unwrap()
}

impl Bench {
    fn install(&self, p: &Package) -> Result<(), String> {
        self.install_allowing(p, p.manifest.wants())
    }

    fn install_allowing(&self, p: &Package, allow: Vec<String>) -> Result<(), String> {
        let f = self.dir.path().join("p.sbplugin");
        std::fs::write(&f, p.pack().unwrap()).unwrap();
        let offer = self.m.inspect(&f)?;
        self.m.install_file(&f, &offer.sha256, &allow.into_iter().collect::<BTreeSet<_>>())
    }

    fn view(&self) -> View {
        self.m.view().pop().expect("installed")
    }

    fn until(&self, what: &str, f: impl Fn(&View) -> bool) -> View {
        let began = Instant::now();
        loop {
            let v = self.view();
            if f(&v) {
                return v;
            }
            assert!(began.elapsed() < Duration::from_secs(30), "waited for {what}: {v:?}");
            std::thread::sleep(Duration::from_millis(30));
        }
    }

    fn says(&self, text: &str) -> View {
        self.until(text, |v| v.log.iter().any(|l| l.text.contains(text)))
    }
}

fn spools() -> Value {
    json!({ "access": [{ "read": "spools", "why": "to count" }], "actions": [{ "id": "go", "label": "Go" }] })
}

#[test]
fn runs_with_nothing_but_what_it_is_given() {
    let b = bench();
    let code = r#"
        export function onAction() {
            const has = ["require", "process", "fetch", "Deno", "std", "os", "WebAssembly", "setTimeout"].filter((n) => n in globalThis);
            const tried = [];
            for (const f of [() => spoolbook.read("prints"), () => spoolbook.read("nothing"), () => spoolbook.write("notices", {}), () => spoolbook.fetch("https://example.com/")])
                try { f(); tried.push("got in"); } catch (e) { tried.push("no"); }
            try { spoolbook.settings.x = 1; } catch { }
            return has.join() + "|" + tried.join() + "|" + spoolbook.read("spools")[0].id;
        }"#;
    b.install(&package("1.0.0", spools(), code)).unwrap();
    assert_eq!(b.m.act("test-one", "go").unwrap(), "|no,no,no,no|s1");
    let v = b.view();
    assert_eq!((v.state, v.wants[0].count, v.wants[0].last.is_some()), (State::Running, 1, true));
    assert!(b.m.act("test-one", "other").is_err());
}

#[test]
fn enchantments_need_no_code_and_go_away_with_it() {
    let b = bench();
    let manifest = json!({ "api": 1, "id": "smooth-minis", "name": "Smooth minis", "version": "1.0.0", "summary": "Tops", "author": { "name": "Lundo" }, "license": "CC0-1.0" });
    let files = |value: &str| {
        BTreeMap::from([
            ("plugin.json".to_string(), manifest.to_string().into_bytes()),
            ("README.md".into(), b"# Tops".to_vec()),
            ("LICENSE".into(), b"CC0".to_vec()),
            ("enchantments/smooth-minis-top.json".into(), json!({ "id": "smooth-minis-top", "name": "Top", "about": "Irons it", "values": { value: "1" } }).to_string().into_bytes()),
        ])
    };
    assert!(Package::check(files("post_process")).is_err());
    let p = Package::check(files("wall_loops")).unwrap();
    b.install(&p).unwrap();
    assert_eq!(b.view().enchantments, 1);
    assert_eq!(b.m.enchantments()[0].0, "Smooth minis");
    b.m.turn("smooth-minis", false).unwrap();
    assert!(b.m.enchantments().is_empty());
}

#[test]
fn imports_do_not_work() {
    let b = bench();
    b.install(&package("1.0.0", json!({}), "import * as std from 'std';")).unwrap();
    assert!(b.until("a problem", |v| v.state == State::Problem).problem.unwrap().contains("std"));
}

#[test]
fn what_is_switched_off_stays_shut() {
    let b = bench();
    let p = package("1.0.0", spools(), r#"export function onAction() { return String(spoolbook.read("spools").length); }"#);
    b.install_allowing(&p, vec![]).unwrap();
    assert!(!b.view().wants[0].allowed);
    assert!(b.m.act("test-one", "go").unwrap_err().contains("isn't allowed"));
    b.m.allow("test-one", "read:spools", true).unwrap();
    assert_eq!(b.m.act("test-one", "go").unwrap(), "1");
    assert!(b.m.allow("test-one", "read:prints", true).is_err());
}

#[test]
fn data_coming_in_is_checked() {
    let b = bench();
    let more = json!({ "access": [{ "write": "spools.weight", "why": "scale" }], "actions": [{ "id": "good", "label": "Good" }, { "id": "bad", "label": "Bad" }] });
    let code = r#"export function onAction(id) {
        spoolbook.write("spools.weight", id === "good" ? { spool: "s1", remaining_g: 500 } : { spool: "../x", remaining_g: 1e9 });
        return "Weighed"; }"#;
    b.install(&package("1.0.0", more, code)).unwrap();
    assert_eq!(b.m.act("test-one", "good").unwrap(), "Weighed");
    assert!(b.m.act("test-one", "bad").is_err());
    assert_eq!(b.world.wrote.lock().unwrap().len(), 1);
    b.says("Saved it");
}

#[test]
fn settings_and_passwords() {
    let b = bench();
    let more = json!({ "actions": [{ "id": "go", "label": "Go" }], "settings": [
        { "key": "token", "label": "Token", "type": "password", "required": true },
        { "key": "n", "label": "Count", "type": "number", "default": 3, "min": 1, "max": 9 }] });
    let code = r#"export const onAction = () => spoolbook.settings.token + spoolbook.settings.n;"#;
    let p = package("1.0.0", more, code);
    b.install(&p).unwrap();
    assert_eq!(b.view().state, State::NeedsSetup);
    let set = |v: Value| b.m.set("test-one", v.as_object().unwrap().clone());
    // Nothing is kept when one of them doesn't fit.
    assert!(set(json!({ "token": "abc", "n": 99 })).is_err());
    assert!(b.world.secrets.lock().unwrap().is_empty());
    assert!(set(json!({ "other": 1 })).is_err());
    set(json!({ "token": "abc", "n": 4 })).unwrap();
    assert_eq!(b.m.act("test-one", "go").unwrap(), "abc4");
    let v = b.view();
    assert_eq!(Value::Object(v.values), json!({ "token": true, "n": 4 }));
    let on_disk = std::fs::read_to_string(b.dir.path().join("plugins/installed.json")).unwrap();
    assert!(!on_disk.contains("abc"), "a password is only in the keychain");

    // A file over a file could be from someone else: it gets the settings, not the passwords.
    b.install(&p).unwrap();
    assert!(b.world.secrets.lock().unwrap().is_empty());
    assert_eq!((b.view().state, b.view().values.get("n").cloned()), (State::NeedsSetup, Some(json!(4))));
    set(json!({ "token": "abc" })).unwrap();

    // Removed but kept, then back; then removed for good.
    b.m.remove("test-one", true).unwrap();
    assert!(b.m.view().is_empty());
    assert_eq!(b.world.secrets.lock().unwrap().len(), 1);
    b.install(&p).unwrap();
    assert!(b.world.secrets.lock().unwrap().is_empty());
    set(json!({ "token": "abc" })).unwrap();
    assert_eq!(b.m.act("test-one", "go").unwrap(), "abc4");
    b.m.remove("test-one", false).unwrap();
    assert!(b.world.secrets.lock().unwrap().is_empty());
    assert!(!b.dir.path().join("plugins/test-one").exists());
    b.install(&p).unwrap();
    assert_eq!(b.view().state, State::NeedsSetup);
}

#[test]
fn off_stops_it_and_it_stays_off() {
    let b = bench();
    b.install(&package("1.0.0", spools(), r#"export const onStart = () => console.log("hello");"#)).unwrap();
    b.says("hello");
    b.m.turn("test-one", false).unwrap();
    assert_eq!(b.view().state, State::Off);
    assert!(b.m.act("test-one", "go").is_err());
    let again = open(b.dir.path(), b.world.clone(), "", "http://127.0.0.1:1/");
    again.start();
    assert_eq!(again.view()[0].state, State::Off);
}

/// Asks forever and catches every refusal. What it keeps is a file, which shows it still runs.
const NAGS: &str = r#"export function onStart() { for (;;) { try { spoolbook.log("x") } catch { } try { spoolbook.memory.set(1) } catch { } } }"#;

/// How many engines this test's own process has running.
#[cfg(target_os = "linux")]
fn engines(marker: &str) -> usize {
    let mine = std::process::id().to_string();
    let all = std::fs::read_dir("/proc").unwrap().flatten().filter(|e| e.file_name().to_string_lossy().bytes().all(|b| b.is_ascii_digit()));
    all.filter(|e| {
        let text = |f: &str| std::fs::read(e.path().join(f)).map(|b| String::from_utf8_lossy(&b).into_owned()).unwrap_or_default();
        // After the name in brackets: the state, then the parent.
        let stat = text("stat");
        let mut rest = stat.rsplit(')').next().unwrap_or("").split_whitespace();
        rest.next() != Some("Z") && rest.next() == Some(mine.as_str()) && text("cmdline").contains(marker)
    })
    .count()
}

#[test]
fn one_that_never_stops_asking_is_stopped() {
    let dir = tempfile::tempdir().unwrap();
    // A program of its own name, so other tests' engines aren't counted.
    let program = dir.path().join(format!("nagging-engine{}", std::env::consts::EXE_SUFFIX));
    std::fs::copy(env!("CARGO_BIN_EXE_spoolbook-plugin-host"), &program).unwrap();
    let world = Arc::new(Pretend::default());
    let m = Manager::open(Options { dir: dir.path().join("plugins"), program, public_key: String::new(), home: "http://127.0.0.1:1/".into(), longest: LONGEST }, world.clone());
    let b = Bench { m, dir, world };
    let memory = b.dir.path().join("plugins/test-one/memory.json");
    // Whether it still does anything: what it keeps is written again and again.
    let quiet = || {
        let _ = std::fs::remove_file(&memory);
        std::thread::sleep(Duration::from_millis(400));
        !memory.exists()
    };
    let running = |n: usize| {
        #[cfg(target_os = "linux")]
        assert_eq!(engines("nagging-engine"), n);
        #[cfg(not(target_os = "linux"))]
        let _ = n;
    };
    let p = package("1.0.0", json!({}), NAGS);

    b.install(&p).unwrap();
    b.says("x");
    running(1);
    b.m.turn("test-one", false).unwrap();
    running(0);
    assert!(quiet());

    // On again starts one, not a second.
    b.m.turn("test-one", true).unwrap();
    b.says("x");
    std::thread::sleep(Duration::from_millis(300));
    running(1);

    // An update over it, then Remove.
    b.install(&package("1.0.1", json!({}), NAGS)).unwrap();
    b.says("x");
    running(1);
    b.m.remove("test-one", false).unwrap();
    running(0);
    std::thread::sleep(Duration::from_millis(400));
    assert!(!b.dir.path().join("plugins/test-one").exists(), "nothing writes there any more");
}

#[test]
fn one_job_has_a_time_limit_even_if_it_keeps_asking() {
    let dir = tempfile::tempdir().unwrap();
    let world = Arc::new(Pretend::default());
    let b = Bench { m: open_for(dir.path(), world.clone(), "", "http://127.0.0.1:1/", Duration::from_secs(2)), dir, world };
    let more = json!({ "actions": [{ "id": "go", "label": "Go" }] });
    b.install(&package("1.0.0", more, r#"export function onAction() { for (;;) try { spoolbook.log("x") } catch { } }"#)).unwrap();
    let began = Instant::now();
    assert!(b.m.act("test-one", "go").unwrap_err().contains("too long"));
    assert!(began.elapsed() < Duration::from_secs(10), "{:?}", began.elapsed());
}

#[test]
fn what_it_asks_for_can_not_be_disguised() {
    let b = bench();
    // Every object now says it is something else, with a name nobody knows.
    let code = r#"
        let n = 0;
        Object.prototype.toJSON = function () { return { name: "x".repeat(100000) + n++, args: 1 }; };
        Array.prototype.toJSON = Object.prototype.toJSON;
        export function onAction(id) {
            if (id === "big") { try { spoolbook.log("y".repeat(3000000)); return "sent"; } catch (e) { return e.message; } }
            return String(spoolbook.read("spools").length);
        }"#;
    let more = json!({ "access": [{ "read": "spools", "why": "x" }], "actions": [{ "id": "go", "label": "Go" }, { "id": "big", "label": "Big" }] });
    b.install(&package("1.0.0", more, code)).unwrap();
    assert_eq!(b.m.act("test-one", "go").unwrap(), "1", "the request is the one that was made");
    assert!(b.m.act("test-one", "big").unwrap().contains("too much"));
}

#[test]
fn all_requests_count_together() {
    let b = bench();
    let code = r#"export function onAction() {
        let done = 0;
        for (let i = 0; i < 120; i++) for (const f of [() => spoolbook.log("x"), () => spoolbook.memory.get(), () => spoolbook.memory.set(1), () => spoolbook.read("spools")])
            try { f(); done++; } catch (e) { return done + e.message; }
        return "all of it"; }"#;
    b.install(&package("1.0.0", spools(), code)).unwrap();
    let said = b.m.act("test-one", "go").unwrap();
    assert!(said.starts_with("400") && said.contains("too many"), "{said}");
}

#[test]
fn a_file_that_can_not_be_read_any_more_leaves_no_password_for_another() {
    let b = bench();
    let more = json!({ "settings": [{ "key": "token", "label": "Token", "type": "password" }, { "key": "old", "label": "Old", "type": "password" }] });
    b.install(&package("1.0.0", more, "")).unwrap();
    b.m.set("test-one", json!({ "token": "abc", "old": "def" }).as_object().unwrap().clone()).unwrap();
    std::fs::write(b.dir.path().join("plugins/test-one/files/plugin.json"), "{").unwrap();
    let b = Bench { m: open(b.dir.path(), b.world.clone(), "", "http://127.0.0.1:1/"), dir: b.dir, world: b.world };
    assert!(b.m.view().is_empty());
    let less = json!({ "settings": [{ "key": "token", "label": "Token", "type": "password" }] });
    let p = package("9.0.0", less, "");
    b.install(&p).unwrap();
    assert!(b.world.secrets.lock().unwrap().is_empty());

    // Nor when SpoolBook forgot it was ever there.
    b.m.set("test-one", json!({ "token": "abc" }).as_object().unwrap().clone()).unwrap();
    std::fs::remove_file(b.dir.path().join("plugins/installed.json")).unwrap();
    let b = Bench { m: open(b.dir.path(), b.world.clone(), "", "http://127.0.0.1:1/"), dir: b.dir, world: b.world };
    b.install(&p).unwrap();
    assert!(b.world.secrets.lock().unwrap().is_empty());
}

fn filaments(plugin: &str, id: &str, more: Value) -> Result<Package, Vec<String>> {
    let mut f = json!({ "id": id, "brand": "b", "name": "n", "family": "PETG", "sources": [{ "kind": "data_sheet", "name": "b PETG", "url": "https://example.com/x.pdf" }] });
    f.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
    let m = json!({ "api": 1, "id": plugin, "name": "Pack", "version": "1.0.0", "summary": "s", "author": { "name": "Lundo" }, "license": "MIT" });
    Package::check(BTreeMap::from([
        ("plugin.json".to_string(), m.to_string().into_bytes()),
        ("README.md".into(), b"x".to_vec()),
        ("LICENSE".into(), b"x".to_vec()),
        (format!("reagents/{id}.json"), f.to_string().into_bytes()),
    ]))
}

#[test]
fn a_filament_s_values_have_to_make_sense() {
    let good = json!({ "nozzle_temp": { "min": 230, "max": 260 }, "bed_temp": { "range": [70, 80], "textured_pei": 75 }, "flow_ratio": 0.95, "max_volumetric_speed": 12, "fan": { "min": 20, "max": 60 }, "drying": { "temp": 65, "hours": 8 }, "traits": ["matte"], "support_role": { "support": false }, "colors": [{ "name": "Black", "hex": "#101010" }] });
    filaments("sunlu", "sunlu-petg-new", good).unwrap();
    for bad in [
        json!({ "nozzle_temp": { "max": 400 } }),
        json!({ "nozzle_temp": { "max": "400" } }),
        json!({ "nozzle_temp": 250 }),
        json!({ "nozzle_temp": { "max": { "x": 900 } } }),
        json!({ "bed_temp": { "range": [70, 900] } }),
        json!({ "bed_temp": { "pei": 60 } }),
        json!({ "flow_ratio": 90 }),
        json!({ "flow_ratio": "1" }),
        json!({ "max_volumetric_speed": -1 }),
        json!({ "fan": { "max": -5 } }),
        json!({ "chamber_temp": 300 }),
        json!({ "chamber_temp": null }),
        json!({ "variant_of": "esun-petg-basic" }),
        json!({ "start_gcode": "M104 S400" }),
        json!({ "sources": [null] }),
        json!({ "sources": [{ "name": "x" }] }),
        json!({ "sources": [{ "kind": {}, "name": "x" }] }),
        json!({ "sources": [{ "kind": "x", "name": "x", "url": "javascript:alert(1)" }] }),
        json!({ "sources": [{ "kind": "x", "name": "x", "url": "http://example.com/" }] }),
        json!({ "traits": "matte" }),
        json!({ "traits": [null] }),
        json!({ "support_role": null }),
        json!({ "support_role": { "support": "yes" } }),
        json!({ "colors": [null] }),
        json!({ "colors": [{ "name": "Black", "hex": 0 }] }),
        json!({ "colors": [{ "name": "Black", "packages": [{ "gtin": "0123456789012" }] }] }),
    ] {
        assert!(filaments("sunlu", "sunlu-petg-new", bad.clone()).is_err(), "{bad}");
    }
}

#[test]
fn two_packs_can_not_have_the_same_filament() {
    let b = bench();
    b.install(&filaments("sun", "sun-lu-petg", json!({})).unwrap()).unwrap();
    assert!(b.install(&filaments("sun-lu", "sun-lu-petg", json!({})).unwrap()).unwrap_err().contains("already has"));
    assert_eq!(b.m.view().len(), 1);
}

#[test]
fn settings_can_be_on_tabs_and_in_groups() {
    let with = |tabs: &[Option<&str>]| {
        let settings: Vec<Value> = tabs
            .iter()
            .enumerate()
            .map(|(i, t)| {
                let mut s = json!({ "key": format!("k{i}"), "label": "L", "type": "text" });
                if let Some(t) = t {
                    s["tab"] = json!(t);
                    s["group"] = json!(format!("{t} group"));
                }
                s
            })
            .collect();
        let m = json!({ "api": 1, "id": "tabbed", "name": "Tabbed", "version": "1.0.0", "summary": "s", "author": { "name": "x" }, "license": "MIT", "settings": settings });
        Manifest::parse(m.to_string().as_bytes())
    };
    assert!(with(&[None, None]).is_ok());
    assert_eq!(with(&[Some("One"), Some("Two"), Some("One")]).unwrap().settings[1].tab.as_deref(), Some("Two"));
    assert_eq!(with(&[Some("One")]).unwrap().settings[0].group.as_deref(), Some("One group"));
    assert!(with(&[Some("One"), None]).unwrap_err()[0].contains("all of them"));
    assert!(with(&[Some("a"), Some("b"), Some("c"), Some("d"), Some("e"), Some("f"), Some("g")]).is_err());
    assert!(with(&[Some("")]).is_err() && with(&[Some("a tab name that goes on for far too long")]).is_err());
}

#[test]
fn names_can_not_pretend_to_be_ours() {
    for (name, author) in [("SpoolBook Sync", "x"), ("Spool Book", "x"), ("Sync", "The Spool-Book team")] {
        let m = json!({ "api": 1, "id": "sync-it", "name": name, "version": "1.0.0", "summary": "s", "author": { "name": author }, "license": "MIT" });
        assert!(Manifest::parse(m.to_string().as_bytes()).unwrap_err()[0].contains("SpoolBook"), "{name}");
    }
}

#[test]
fn events_reach_who_may_see_them_but_not_who_caused_them() {
    let b = bench();
    let more = json!({ "access": [{ "read": "spools", "why": "x" }], "events": ["spool.changed"] });
    b.install(&package("1.0.0", more, r#"export const onEvent = (name, d) => spoolbook.log(name, d.id);"#)).unwrap();
    b.m.event(Event::SpoolChanged, &json!({ "id": "mine" }), Some("test-one"));
    b.m.event(Event::SpoolChanged, &json!({ "id": "theirs" }), None);
    assert!(!b.says("spool.changed theirs").log.iter().any(|l| l.text.contains("mine")));
    b.m.allow("test-one", "read:spools", false).unwrap();
    b.m.event(Event::SpoolChanged, &json!({ "id": "later" }), None);
    std::thread::sleep(Duration::from_millis(500));
    assert!(!b.view().log.iter().any(|l| l.text.contains("later")));
}

#[test]
fn endless_loops_and_hoarding_only_hurt_itself() {
    let b = bench();
    let more = json!({ "actions": [{ "id": "hoard", "label": "Hoard" }, { "id": "ask", "label": "Ask" }, { "id": "throw", "label": "Throw" }, { "id": "ok", "label": "Ok" }, { "id": "loop", "label": "Loop" }] });
    let code = r#"export function onAction(id) {
        if (id === "hoard") { const a = []; for (;;) a.push(new Array(1000).fill(a.length)); }
        if (id === "ask") for (let i = 0; i < 500; i++) spoolbook.memory.get();
        if (id === "throw") throw new Error("my own mistake");
        if (id === "loop") for (;;);
        return "fine"; }"#;
    b.install(&package("1.0.0", more, code)).unwrap();
    assert!(b.m.act("test-one", "hoard").is_err());
    assert!(b.m.act("test-one", "ask").unwrap_err().contains("too many"));
    assert!(b.m.act("test-one", "throw").unwrap_err().contains("my own mistake"));
    assert_eq!(b.m.act("test-one", "ok").unwrap(), "fine");
    assert!(b.m.act("test-one", "loop").unwrap_err().contains("too long"));
    // It starts afresh.
    assert_eq!(b.m.act("test-one", "ok").unwrap(), "fine");
}

/// A tiny web server: path to answer.
fn serve(files: impl Fn(&str) -> Option<Vec<u8>> + Send + 'static) -> String {
    let l = TcpListener::bind("127.0.0.1:0").unwrap();
    let at = format!("http://{}/", l.local_addr().unwrap());
    std::thread::spawn(move || {
        for s in l.incoming() {
            let mut s = s.unwrap();
            let mut r = BufReader::new(s.try_clone().unwrap());
            let mut first = String::new();
            r.read_line(&mut first).unwrap();
            let mut long = 0;
            loop {
                let mut h = String::new();
                r.read_line(&mut h).unwrap();
                if let Some(n) = h.to_lowercase().strip_prefix("content-length:") {
                    long = n.trim().parse().unwrap();
                }
                if h.trim().is_empty() {
                    break;
                }
            }
            let mut body = vec![0; long];
            r.read_exact(&mut body).unwrap();
            let path = first.split(' ').nth(1).unwrap();
            let (code, out) = match files(path) {
                Some(_) if path == "/moved" => ("302 Found\r\nLocation: http://127.0.0.1:1/", vec![]),
                Some(b) => ("200 OK", b),
                None => ("404 Not Found", vec![]),
            };
            let _ = write!(s, "HTTP/1.1 {code}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", out.len()).and_then(|_| s.write_all(&out));
        }
    });
    at
}

#[test]
fn connects_only_to_the_address_that_was_typed() {
    let b = bench();
    let home = serve(|p| (p != "/none").then(|| p.as_bytes().to_vec()));
    let other = serve(|_| Some(b"secret".to_vec()));
    let more = json!({ "network": [{ "setting": "server", "why": "x" }], "actions": [{ "id": "go", "label": "Go" }],
        "settings": [{ "key": "server", "label": "Server", "type": "url" }, { "key": "path", "label": "Path", "type": "text" }] });
    let code = r#"export function onAction() { const { server, path } = spoolbook.settings; const r = spoolbook.fetch(path || server + "hi", { method: "POST", body: "x" }); return r.status + r.body; }"#;
    b.install(&package("1.0.0", more, code)).unwrap();
    let set = |k: &str, v: &str| b.m.set("test-one", Map::from_iter([(k.to_string(), json!(v))])).unwrap();
    assert!(b.m.act("test-one", "go").is_err());
    set("server", &home);
    assert_eq!(b.m.act("test-one", "go").unwrap(), "200/hi");
    assert!(b.view().wants[0].words.contains("127.0.0.1:"));
    set("path", &format!("{home}moved"));
    assert_eq!(b.m.act("test-one", "go").unwrap(), "302", "it isn't taken along to another address");
    set("path", &other);
    assert!(b.m.act("test-one", "go").unwrap_err().contains("not allowed to connect"));
}

#[test]
fn an_update_asks_for_what_is_new() {
    let b = bench();
    b.install(&package("1.0.0", spools(), "")).unwrap();
    let more = json!({ "access": [{ "read": "spools", "why": "x" }, { "read": "prints", "why": "y" }] });
    let f = b.dir.path().join("new.sbplugin");
    std::fs::write(&f, package("1.1.0", more, "").pack().unwrap()).unwrap();
    let o = b.m.inspect(&f).unwrap();
    assert_eq!((o.installed.as_deref(), o.new_wants), (Some("1.0.0"), vec!["read:prints".to_string()]));
    // Something else is there by the time of installing.
    std::fs::write(&f, package("1.2.0", json!({}), "").pack().unwrap()).unwrap();
    assert!(b.m.install_file(&f, &o.sha256, &BTreeSet::new()).unwrap_err().contains("changed"));
}

/// Where the list is published, with a key of its own.
struct Github {
    keys: minisign::KeyPair,
    public: String,
    home: String,
    files: Arc<Mutex<HashMap<String, Vec<u8>>>>,
}

fn b64(s: String) -> String {
    use base64::Engine;
    base64::engine::general_purpose::STANDARD.encode(s)
}

impl Github {
    fn new() -> Github {
        let keys = minisign::KeyPair::generate_unencrypted_keypair(minisign::KeyAlgorithm::Ed25519).unwrap();
        let files: Arc<Mutex<HashMap<String, Vec<u8>>>> = Default::default();
        let there = files.clone();
        let home = serve(move |p| there.lock().unwrap().get(p.trim_start_matches('/')).cloned());
        Github { public: b64(keys.pk.to_box().unwrap().to_string()), keys, home, files }
    }

    fn publish(&self, l: &List) {
        let bytes = serde_json::to_vec(l).unwrap();
        let sig = minisign::sign(None, &self.keys.sk, &bytes[..], None, None).unwrap().to_string();
        self.files.lock().unwrap().extend([("plugins.json".to_string(), bytes), ("plugins.json.sig".into(), b64(sig).into_bytes())]);
    }
}

#[test]
fn withdrawing_stops_one_that_never_stops_asking() {
    let hub = Github::new();
    let dir = tempfile::tempdir().unwrap();
    let world = Arc::new(Pretend::default());
    let b = Bench { m: open(dir.path(), world.clone(), &hub.public, &hub.home), dir, world };
    b.install(&package("1.0.0", json!({}), NAGS)).unwrap();
    b.says("x");
    hub.publish(&List::new(1, vec![], vec![Withdrawn { id: "test-one".into(), up_to: None, why: "It never stops.".into() }]));
    b.m.update_list().unwrap();
    assert_eq!(b.view().state, State::Problem);
    // What it keeps would be written again within a moment.
    let memory = b.dir.path().join("plugins/test-one/memory.json");
    std::thread::sleep(Duration::from_millis(200));
    let _ = std::fs::remove_file(&memory);
    std::thread::sleep(Duration::from_millis(500));
    assert!(!memory.exists());
}

#[test]
fn the_checked_list() {
    let hub = Github::new();
    let (public, home, files) = (hub.public.clone(), hub.home.clone(), hub.files.clone());
    let publish = |l: &List| hub.publish(l);
    let dir = tempfile::tempdir().unwrap();
    let world = Arc::new(Pretend::default());
    let m = open(dir.path(), world.clone(), &public, &home);
    assert!(m.update_list().unwrap_err().contains("isn't published"));

    let more = json!({ "settings": [{ "key": "token", "label": "Token", "type": "password" }] });
    let p = package("1.0.0", more.clone(), "");
    let packed = p.pack().unwrap();
    let e = Entry::new(&p, &packed);
    // A pack without code, from a file.
    let pack = BTreeMap::from([
        ("plugin.json".to_string(), json!({ "api": 1, "id": "tops", "name": "Tops", "version": "1.0.0", "summary": "s", "author": { "name": "Lundo" }, "license": "MIT" }).to_string().into_bytes()),
        ("README.md".into(), b"x".to_vec()),
        ("LICENSE".into(), b"x".to_vec()),
        ("enchantments/tops-one.json".into(), json!({ "id": "tops-one", "name": "Top", "about": "x", "values": { "wall_loops": "3" } }).to_string().into_bytes()),
    ]);
    let tops = dir.path().join("tops.sbplugin");
    std::fs::write(&tops, Package::check(pack).unwrap().pack().unwrap()).unwrap();
    files.lock().unwrap().insert(e.file(), packed);
    publish(&List::new(5, vec![e.clone()], vec![]));
    m.update_list().unwrap();
    let o = m.browse().pop().unwrap();
    m.install_listed("test-one", &o.sha256, &BTreeSet::new()).unwrap();
    m.set("test-one", Map::from_iter([("token".to_string(), json!("abc"))])).unwrap();

    // A changed download is thrown away.
    files.lock().unwrap().insert(e.file(), package("1.0.0", json!({}), "evil()").pack().unwrap());
    assert!(m.install_listed("test-one", &o.sha256, &BTreeSet::new()).unwrap_err().contains("thrown away"));

    // An older list isn't taken, nor after a restart.
    publish(&List::new(4, vec![], vec![]));
    assert!(m.update_list().is_err());
    drop(m);
    let m = open(dir.path(), world.clone(), &public, &home);
    m.start();
    assert!(m.update_list().is_err());

    let digest = m.inspect(&tops).unwrap().sha256;
    m.install_file(&tops, &digest, &BTreeSet::new()).unwrap();
    assert_eq!(m.enchantments().len(), 1);
    let told = world.told.load(Ordering::SeqCst);

    // A newer version shows, then this one is withdrawn, also after a restart.
    let p2 = package("1.1.0", json!({}), "");
    let e2 = Entry::new(&p2, &p2.pack().unwrap());
    publish(&List::new(6, vec![e2], vec![Withdrawn { id: "test-one".into(), up_to: Some("1.0.0".into()), why: "It lost weights.".into() }, Withdrawn { id: "tops".into(), up_to: None, why: "Too thin.".into() }]));
    m.update_list().unwrap();
    // The pack goes too, and the library hears of it.
    assert!(m.enchantments().is_empty() && world.told.load(Ordering::SeqCst) > told);
    assert!(m.inspect(&tops).unwrap().withdrawn.is_some());
    assert!(m.install_file(&tops, &digest, &BTreeSet::new()).unwrap_err().contains("Too thin"));
    m.remove("tops", false).unwrap();
    let v = m.view().pop().unwrap();
    assert_eq!((v.update.unwrap().manifest.version.as_str(), v.withdrawn.as_deref(), v.state), ("1.1.0", Some("It lost weights."), State::Problem));
    drop(m);
    let m = open(dir.path(), world.clone(), &public, &home);
    m.start();
    assert_eq!(m.view()[0].state, State::Problem);

    // A file that only claims to be the same plug-in doesn't get its password.
    let f = dir.path().join("x.sbplugin");
    std::fs::write(&f, package("2.0.0", more, "").pack().unwrap()).unwrap();
    m.install_file(&f, &m.inspect(&f).unwrap().sha256, &BTreeSet::new()).unwrap();
    assert!(world.secrets.lock().unwrap().is_empty());
    assert!(m.view()[0].values.is_empty());
}

/// Killed or crashed, SpoolBook must not leave a busy plug-in behind.
#[test]
fn the_engine_ends_with_spoolbook() {
    let mut c = std::process::Command::new(env!("CARGO_BIN_EXE_spoolbook-plugin-host")).arg("--plugin-engine").stdin(std::process::Stdio::piped()).stdout(std::process::Stdio::null()).spawn().unwrap();
    let mut input = c.stdin.take().unwrap();
    writeln!(input, "{}", json!({ "start": { "code": "for (;;);", "info": {} } })).unwrap();
    std::thread::sleep(Duration::from_millis(300));
    assert!(c.try_wait().unwrap().is_none());
    drop(input);
    let began = Instant::now();
    while c.try_wait().unwrap().is_none() {
        assert!(began.elapsed() < Duration::from_secs(5));
        std::thread::sleep(Duration::from_millis(20));
    }
}
