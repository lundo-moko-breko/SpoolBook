//! The two plug-ins that come with the repository, run for real. Submitted ones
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
    fn read(&self, _: Read, _: &Value) -> Result<Value, String> {
        Ok(json!([{ "status": "completed", "used_g": 12.6 }, { "status": "error", "used_g": 3 }, { "status": "printing" }]))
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
