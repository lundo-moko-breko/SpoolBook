//! The plug-ins that come with the repository, run for real. Submitted ones
//! are only ever checked, never run.

use std::io::{BufRead, BufReader, Read as _, Write as _};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{json, Map, Value};
use spoolbook_data::{Incoming, Read};
use spoolbook_plugins::manager::Options;
use spoolbook_plugins::manifest::Event;
use spoolbook_plugins::{Manager, Manifest, Package, World};

struct Prints(Mutex<Vec<String>>);

impl World for Prints {
    fn read(&self, what: Read, _: &Value) -> Result<Value, String> {
        Ok(match what {
            Read::Spools => {
                let mut l = vec![
                    json!({ "id": "a", "filament": "acme-petg", "color": "Black", "remaining_g": 90.4 }),
                    json!({ "id": "b", "filament": "gone", "remaining_g": 12 }),
                    json!({ "id": "c", "filament": "acme-petg", "color": "Red" }),
                    json!({ "id": "d", "filament": "acme-petg", "color": "Blue", "remaining_g": 0, "used_up": "2026-12-01" }),
                    json!({ "id": "e", "filament": "acme-petg", "color": "White", "remaining_g": 800 }),
                ];
                l.extend((0..40).map(|i| json!({ "id": format!("s{i}"), "filament": "acme-petg", "color": "Green", "remaining_g": 300 + i })));
                Value::Array(l)
            }
            Read::Filaments => json!([{ "id": "acme-petg", "brand": "Acme", "name": "PETG" }]),
            Read::Printers => json!([{ "id": "p1", "name": "Desk" }]),
            _ => json!([{ "status": "completed", "used_g": 12.6 }, { "status": "error", "used_g": 3 }, { "status": "printing" }]),
        })
    }
    fn write(&self, _: &Manifest, what: Incoming) -> Result<String, String> {
        self.0.lock().unwrap().push(format!("{what:?}"));
        Ok("ok".into())
    }
    fn secret(&self, _: &str) -> Option<String> {
        Some("abc".into())
    }
    fn keep_secret(&self, _: &str, _: Option<&str>) -> Result<(), String> {
        Ok(())
    }
}

fn install(dir: &Path, id: &str) -> Manager {
    let p = Package::from_dir(&Path::new(env!("CARGO_MANIFEST_DIR")).join("../../plugins").join(id)).unwrap();
    let f = dir.join("p.sbplugin");
    std::fs::write(&f, p.pack().unwrap()).unwrap();
    let m = Manager::open(Options { dir: dir.join("plugins"), program: PathBuf::from(env!("CARGO_BIN_EXE_spoolbook-plugin-host")), public_key: String::new(), home: String::new(), longest: spoolbook_plugins::manager::LONGEST }, Arc::new(Prints(Mutex::default())));
    let digest = m.inspect(&f).unwrap().sha256;
    m.install_file(&f, &digest, &p.manifest.wants().into_iter().collect()).unwrap();
    m
}

#[test]
fn weekly_summary() {
    let dir = tempfile::tempdir().unwrap();
    let m = install(dir.path(), "weekly-summary");
    assert_eq!(m.act("weekly-summary", "now").unwrap(), "2 prints, 1 finished, 16 g of filament.");
}

#[test]
fn low_filament_list() {
    let dir = tempfile::tempdir().unwrap();
    let m = install(dir.path(), "low-filament-list");
    let id = "low-filament-list";
    // Emptiest first; not the used up one, nor the one nobody knows about.
    assert_eq!(m.act(id, "now").unwrap(), "gone: 12 g\nAcme PETG, Black: 90 g");
    m.set(id, Map::from_iter([("threshold_g".to_string(), json!(5))])).unwrap();
    assert_eq!(m.act(id, "now").unwrap(), "No spool has 5 g or less left.");
    // A long list has to fit in a message.
    m.set(id, Map::from_iter([("threshold_g".to_string(), json!(500))])).unwrap();
    let all = m.act(id, "now").unwrap();
    assert!(all.len() < 300 && all.starts_with("gone: 12 g\n") && all.ends_with(" more"), "{all}");
}

#[test]
fn print_finished_note() {
    let dir = tempfile::tempdir().unwrap();
    let m = install(dir.path(), "print-finished-note");
    let last = || m.act("print-finished-note", "last").unwrap();
    assert_eq!(last(), "No print has ended since this was turned on.");
    m.event(Event::PrintEnded, &json!({ "printer": "p1", "file": "cube.3mf", "start": "2026-12-01T10:00:00Z", "end": "2026-12-01T11:05:00Z", "used_g": 12.6, "status": "completed" }), None);
    assert_eq!(last(), "Desk, cube.3mf, 1 h 5 min, 13 g, completed");
    m.event(Event::PrintEnded, &json!({ "printer": "old", "status": "error" }), None);
    assert_eq!(last(), "old, error");
}

#[test]
fn print_webhook() {
    let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let address = format!("http://{}/hook", l.local_addr().unwrap());
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        for s in l.incoming() {
            let mut s = s.unwrap();
            let mut r = BufReader::new(s.try_clone().unwrap());
            let (mut head, mut line) = (String::new(), String::new());
            while r.read_line(&mut line).unwrap() > 2 {
                head += &std::mem::take(&mut line).to_lowercase();
            }
            let n: usize = head.split("content-length: ").nth(1).unwrap().lines().next().unwrap().parse().unwrap();
            let mut body = vec![0; n];
            r.read_exact(&mut body).unwrap();
            write!(s, "HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").unwrap();
            tx.send((head, serde_json::from_slice::<Value>(&body).unwrap())).unwrap();
        }
    });
    let dir = tempfile::tempdir().unwrap();
    let m = install(dir.path(), "print-webhook");
    m.set("print-webhook", Map::from_iter([("address".to_string(), json!(address)), ("when".into(), json!("failed"))])).unwrap();
    m.act("print-webhook", "test").unwrap();
    let (head, body) = rx.recv_timeout(Duration::from_secs(10)).unwrap();
    assert!(head.starts_with("post /hook") && head.contains("authorization: bearer abc") && body["event"] == "test");
    m.event(Event::PrintEnded, &json!({ "file": "ok.gcode", "status": "completed" }), None);
    m.event(Event::PrintEnded, &json!({ "file": "bad.gcode", "status": "error" }), None);
    let (_, body) = rx.recv_timeout(Duration::from_secs(10)).unwrap();
    assert_eq!(body, json!({ "event": "print.ended", "print": { "file": "bad.gcode", "status": "error" } }));
}
