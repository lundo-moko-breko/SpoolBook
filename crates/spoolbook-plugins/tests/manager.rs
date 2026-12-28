//! The whole way: a packed plug-in installed, run in its own program, and held
//! to what it was allowed.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::io::{BufRead, BufReader, Read as _, Write as _};
use std::net::TcpListener;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::{json, Map, Value};
use spoolbook_data::{Incoming, Read};
use spoolbook_plugins::manager::{Options, State, View};
use spoolbook_plugins::manifest::Event;
use spoolbook_plugins::{Manager, Manifest, Package, World};

#[derive(Default)]
struct Pretend {
    wrote: Mutex<Vec<String>>,
    secrets: Mutex<HashMap<String, String>>,
}

impl World for Pretend {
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
    let program = PathBuf::from(env!("CARGO_BIN_EXE_spoolbook-plugin-host"));
    Manager::open(Options { dir: dir.join("plugins"), program, public_key: key.into(), home: home.into() }, world)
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

    // Removed but kept, then back; then removed for good.
    b.m.remove("test-one", true).unwrap();
    assert!(b.m.view().is_empty());
    b.install(&p).unwrap();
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

#[test]
fn the_checked_list() {
    use base64::Engine;
    use spoolbook_plugins::list::{Entry, List, Withdrawn};
    let b64 = |s: String| base64::engine::general_purpose::STANDARD.encode(s);
    let keys = minisign::KeyPair::generate_unencrypted_keypair(minisign::KeyAlgorithm::Ed25519).unwrap();
    let public = b64(keys.pk.to_box().unwrap().to_string());
    let files: Arc<Mutex<HashMap<String, Vec<u8>>>> = Default::default();
    let there = files.clone();
    let home = serve(move |p| there.lock().unwrap().get(p.trim_start_matches('/')).cloned());
    let publish = |l: &List| {
        let bytes = serde_json::to_vec(l).unwrap();
        let sig = minisign::sign(None, &keys.sk, &bytes[..], None, None).unwrap().to_string();
        files.lock().unwrap().extend([("plugins.json".to_string(), bytes), ("plugins.json.sig".into(), b64(sig).into_bytes())]);
    };
    let dir = tempfile::tempdir().unwrap();
    let world = Arc::new(Pretend::default());
    let m = open(dir.path(), world.clone(), &public, &home);
    assert!(m.update_list().unwrap_err().contains("isn't published"));

    let more = json!({ "settings": [{ "key": "token", "label": "Token", "type": "password" }] });
    let p = package("1.0.0", more.clone(), "");
    let packed = p.pack().unwrap();
    let e = Entry::new(&p, &packed);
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

    // A newer version shows, then this one is withdrawn, also after a restart.
    let p2 = package("1.1.0", json!({}), "");
    let e2 = Entry::new(&p2, &p2.pack().unwrap());
    publish(&List::new(6, vec![e2], vec![Withdrawn { id: "test-one".into(), up_to: Some("1.0.0".into()), why: "It lost weights.".into() }]));
    m.update_list().unwrap();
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
