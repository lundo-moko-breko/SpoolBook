//! Pairs a Familiar with a real Hub over HTTPS and sends a report.

use std::sync::{Arc, Mutex};

use serde_json::{json, Value};
use spoolbook_familiar::{pair, parse_link, send, Config, Report, Sensor, Tokens};
use spoolbook_hub::{Assets, Ca, Dispatch, Hub, Options};

#[tokio::test(flavor = "multi_thread")]
async fn pairs_and_reports() {
    let data = tempfile::tempdir().unwrap();
    let fam = tempfile::tempdir().unwrap();
    let ca = Ca::generate("Test").unwrap();
    let seen: Arc<Mutex<Vec<(String, Value)>>> = Arc::default();
    let s2 = seen.clone();
    let dispatch: Dispatch = Arc::new(move |cmd, args| {
        s2.lock().unwrap().push((cmd.to_string(), args));
        Ok(json!({ "ok": true, "every_min": 3 }))
    });
    let assets: Assets = Arc::new(|_| None);
    let hub = Hub::start(Options { port: 0, data_dir: data.path().into(), library_name: "Test Shop".into(), library_id: "lib1".into(), address: Some("localhost".into()), other_addresses: Vec::new(), bridge_port: None }, &ca, dispatch, assets).await.unwrap();
    let link = hub.new_pairing().url;
    assert!(parse_link(&link).unwrap().ca.is_some(), "{link}");

    let dir = fam.path().to_path_buf();
    let tokens = Tokens::File(dir.join("token"));
    let cfg = tokio::task::spawn_blocking({
        let (link, dir) = (link.clone(), dir.clone());
        move || pair(&link, Some("Wall mini"), &dir, &Tokens::File(dir.join("token")))
    })
    .await
    .unwrap()
    .unwrap();
    assert_eq!(cfg.library_name, "Test Shop");
    assert_eq!(hub.devices()[0].kind.as_deref(), Some("familiar"));
    assert_eq!(Config::load(&dir).unwrap(), cfg);
    let token = tokens.get("lib1").unwrap();

    // The same link can't be used twice.
    let again = tokio::task::spawn_blocking({
        let dir = dir.clone();
        move || pair(&link, None, &dir, &Tokens::File(dir.join("token2")))
    })
    .await
    .unwrap();
    assert!(again.is_err());

    let every = tokio::task::spawn_blocking(move || {
        let mut c = cfg;
        let r = Report { sensors: vec![Sensor { id: "apple-home:abc".into(), name: "Garage · Meross".into(), maker: None, model: None, temperature_c: Some(18.0), humidity_pct: Some(40.0), battery_low: None }], printers: None, notes: vec![] };
        send(&mut c, &token, &r)
    })
    .await
    .unwrap()
    .unwrap();
    assert_eq!(every, 3);
    let seen = seen.lock().unwrap();
    let (cmd, args) = seen.last().unwrap();
    assert_eq!(cmd, "familiar_report");
    assert_eq!(args["_device"]["name"], "Wall mini");
    assert_eq!(args["_device"]["kind"], "familiar");
    assert_eq!(args["sensors"][0]["humidity_pct"], 40.0);
    hub.stop();
}

#[test]
fn reads_pairing_links() {
    let l = parse_link("https://spoolbook.home.lan:8443/pair#abc123&alt=192.168.1.10:8443,mini.local:8443&ca=00FF").unwrap();
    assert_eq!(l.origin, "https://spoolbook.home.lan:8443");
    assert_eq!(l.secret, "abc123");
    assert_eq!(l.alt, vec!["https://192.168.1.10:8443", "https://mini.local:8443"]);
    assert_eq!(l.ca.as_deref(), Some("00ff"));
    assert!(parse_link("https://example.com/other#x").is_err());
    assert!(parse_link("http://hub/pair#x").is_err());
}
