//! Joins a real Hub over HTTPS, and refuses one that isn't the right one.

use std::io::Read;
use std::sync::Arc;

use serde_json::{json, Value};
use spoolbook_hub::{Assets, Ca, Dispatch, Hub, Options};
use spoolbook_link::{agent, call, check, file, join, parse_link, send_file, status, Code};

async fn hub(dir: &std::path::Path, ca: &Ca) -> Hub {
    let dispatch: Dispatch = Arc::new(|cmd, args| if cmd == "vault_inspect" {
        let path = args["path"].as_str().unwrap();
        Ok(json!({ "text": std::fs::read_to_string(path).unwrap(), "name": std::path::Path::new(path).file_name().unwrap().to_string_lossy() }))
    } else if cmd == "list_records" { Ok(json!({ "kind": args["kind"], "from": args["_device"]["kind"] })) } else { Err("No.".into()) });
    let assets: Assets = Arc::new(|_| None);
    Hub::start(Options { port: 0, data_dir: dir.into(), library_name: "Workshop".into(), library_id: "lib1".into(), address: Some("localhost".into()), other_addresses: Vec::new(), bridge_port: None }, ca, dispatch, assets).await.unwrap()
}

async fn off<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> T {
    tokio::task::spawn_blocking(f).await.unwrap()
}

#[tokio::test(flavor = "multi_thread")]
async fn joins_calls_and_is_removed() {
    let data = tempfile::tempdir().unwrap();
    let hub = hub(data.path(), &Ca::generate("Test").unwrap()).await;
    let link = parse_link(&hub.new_pairing().url).unwrap();
    assert!(!format!("{link:?}").contains(&link.secret), "the code must not be printable");

    // Looking doesn't use the code up, and works past an address that's gone.
    let mut l = link.clone();
    l.alt.insert(0, l.origin.clone());
    l.origin = "https://localhost:1".into();
    let found = off(move || check(&l)).await.unwrap();
    assert_eq!((found.library_name.as_str(), found.library_id.as_str()), ("Workshop", "lib1"));
    assert!(hub.devices().is_empty());

    let (l, f) = (link.clone(), found.clone());
    let joined = off(move || join(&l, f, "Desk A1", "computer")).await.unwrap();
    assert_eq!(hub.devices()[0].kind.as_deref(), Some("computer"));
    let used = off(move || join(&link, found, "Desk A1", "computer")).await.err().unwrap();
    assert_eq!(used.code, Code::ExpiredOrUsed);

    let (token, ca) = (joined.token.clone(), joined.ca_pem.clone());
    let mut urls = joined.urls.clone();
    urls.insert(0, "https://localhost:1".into());
    let (answer, urls) = off(move || {
        let a = agent(&ca).unwrap();
        let v = call(&a, &mut urls, &token, "list_records", &json!({ "kind": "printer" })).unwrap();
        assert_eq!(status(&a, &mut urls, &token).unwrap()["paired"], true);
        assert_eq!(call(&a, &mut urls, "wrong", "list_records", &json!({})).unwrap_err().code, Code::NotPaired);
        assert_eq!(status(&a, &mut urls, "wrong").unwrap_err().code, Code::NotPaired);
        assert_eq!(call(&a, &mut urls, &token, "../hub", &Value::Null).unwrap_err().code, Code::Other);
        (v, urls)
    })
    .await;
    assert_eq!(answer, json!({ "kind": "printer", "from": "computer" }));
    assert_ne!(urls[0], "https://localhost:1", "the address that answered comes first");
    hub.stop();
}

#[tokio::test(flavor = "multi_thread")]
async fn refuses_another_hubs_certificate() {
    let (d1, d2) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let ours = Ca::generate("Ours").unwrap();
    let theirs = hub(d2.path(), &Ca::generate("Theirs").unwrap()).await;
    let mine = hub(d1.path(), &ours).await;

    // Our link, but another Hub answers at its address.
    let mut l = parse_link(&mine.new_pairing().url).unwrap();
    l.origin = parse_link(&theirs.new_pairing().url).unwrap().origin;
    l.alt.clear();
    let to = l.origin.clone();
    assert_eq!(off(move || check(&l)).await.unwrap_err().code, Code::WrongCertificate);

    // Already joined: the token isn't sent to it either.
    let e = off(move || call(&agent(&ours.cert_pem).unwrap(), &mut vec![to], "token", "list_records", &json!({}))).await.unwrap_err();
    assert_eq!(e.code, Code::WrongCertificate, "{e}");
    mine.stop();
    theirs.stop();
}

#[tokio::test(flavor = "multi_thread")]
async fn fetches_files_but_only_files() {
    let dir = tempfile::tempdir().unwrap();
    let sliced = dir.path().join("cube.gcode.3mf");
    std::fs::write(&sliced, b"0123456789").unwrap();
    let at = sliced.display().to_string();
    let dispatch: Dispatch = Arc::new(move |cmd, args| match (cmd, args["path"].as_str()) {
        ("vault_sliced_where", Some("cube.gcode.3mf")) => Ok(json!({ "path": at })),
        ("vault_path", Some("Grün & blau..3mf")) => Ok(json!(at)),
        _ => Err("No.".into()),
    });
    let ca = Ca::generate("Test").unwrap();
    let assets: Assets = Arc::new(|_| None);
    let hub = Hub::start(Options { port: 0, data_dir: dir.path().into(), library_name: "Workshop".into(), library_id: "lib1".into(), address: Some("localhost".into()), other_addresses: Vec::new(), bridge_port: None }, &ca, dispatch, assets).await.unwrap();
    let l = parse_link(&hub.new_pairing().url).unwrap();
    off(move || {
        let mut j = join(&l, check(&l).unwrap(), "Desk A1", "computer").unwrap();
        let a = agent(&j.ca_pem).unwrap();
        let mut get = |token: &str, path: &str, part| {
            file(&a, &mut j.urls, token, path, part).map(|(size, mut r)| {
                let mut b = String::new();
                r.read_to_string(&mut b).unwrap();
                (size, b)
            })
        };
        const SLICED: &str = "/api/sliced?artifact=cube&path=cube.gcode.3mf&work=false";
        assert_eq!(get(&j.token, SLICED, None).unwrap(), (10, "0123456789".into()));
        assert_eq!(get(&j.token, SLICED, Some((2, 4))).unwrap(), (10, "234".into()));
        assert_eq!(get("wrong", SLICED, None).unwrap_err().code, Code::NotPaired);
        assert_eq!(get(&j.token, "/api/vault/file?artifact=cube&path=Gr%C3%BCn%20%26%20blau%2E%2E3mf&work=false", None).unwrap(), (10, "0123456789".into()));
        assert_eq!(get(&j.token, "/api/vault/file?artifact=cube&path=other%2E3mf&work=false", None).unwrap_err().message, "No.");
        for bad in ["/api/call/get_status", "/api/hub", "/api/sliced", "/api/media/download/../../hub", "@evil.example/api/sliced?", "/api/sliced?a b"] {
            assert_eq!(get(&j.token, bad, None).unwrap_err().code, Code::Other, "{bad}");
        }
    })
    .await;
    hub.stop();
}

#[test]
fn says_what_is_wrong_with_a_link() {
    for bad in ["", "hello", "http://hub/pair#abc", "https://hub/other#abc", "https://hub/pair", "https://me@hub/pair#abc", "https://hub/x/pair#abc"] {
        assert_eq!(parse_link(bad).unwrap_err().code, Code::NotALink, "{bad}");
    }
    let l = parse_link("https://hub:8443/pair#abc&alt=ok:1,bad/path,&ca=FF").unwrap();
    assert_eq!((l.alt, l.ca.as_deref()), (vec!["https://ok:1".to_string()], Some("ff")));
    let old = parse_link("https://hub:8443/pair#abc").unwrap();
    assert_eq!(check(&old).unwrap_err().code, Code::HubTooOld);
    let (gone, code) = (parse_link("https://localhost:1/pair#abc&ca=ff").unwrap(), Code::Unreachable);
    assert_eq!(check(&gone).unwrap_err().code, code);
    assert_eq!(serde_json::to_value(code).unwrap(), "unreachable");
}

#[tokio::test(flavor = "multi_thread")]
async fn still_answers_on_its_earlier_port() {
    let dir = tempfile::tempdir().unwrap();
    let ca = Ca::generate("Test").unwrap();
    let free = || std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
    let (now, before) = (free(), free());
    let dispatch: Dispatch = Arc::new(|_, _| Ok(Value::Null));
    let assets: Assets = Arc::new(|_| None);
    let opts = Options { port: now, data_dir: dir.path().into(), library_name: "Workshop".into(), library_id: "lib1".into(), address: Some("localhost".into()), other_addresses: Vec::new(), bridge_port: None };
    let rules = spoolbook_hub::ports::Rules { hub_chosen: true, bridge_chosen: false, also: vec![before] };
    let hub = Hub::start_on(opts, rules, &ca, dispatch, assets).await.unwrap();
    assert_eq!((hub.info.port, hub.info.also_ports.clone()), (now, vec![before]));
    // A device that only knows the old port gets there, and learns the new one.
    let mut l = parse_link(&hub.new_pairing().url).unwrap();
    l.origin = format!("https://localhost:{before}");
    l.alt.clear();
    let joined = off(move || join(&l, check(&l).unwrap(), "Desk A1", "computer")).await.unwrap();
    assert!(joined.urls.iter().any(|u| u.ends_with(&format!(":{now}"))), "it learned the new port");
    hub.stop();
}

#[tokio::test(flavor = "multi_thread")]
async fn sends_a_file_and_never_a_path() {
    let (data, mine) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let hub = hub(data.path(), &Ca::generate("Test").unwrap()).await;
    let link = parse_link(&hub.new_pairing().url).unwrap();
    let model = mine.path().join("Kabelhalter größer.stl");
    std::fs::write(&model, "solid").unwrap();
    off(move || {
        let found = check(&link).unwrap();
        let j = join(&link, found, "Desk A1", "computer").unwrap();
        let (a, mut urls) = (agent(&j.ca_pem).unwrap(), j.urls.clone());
        let ticket = send_file(&a, &mut urls, &j.token, &model).unwrap();
        let seen = call(&a, &mut urls, &j.token, "vault_inspect", &json!({ "path": ticket })).unwrap();
        assert_eq!(seen, json!({ "text": "solid", "name": "Kabelhalter größer.stl" }));
        assert!(call(&a, &mut urls, &j.token, "vault_inspect", &json!({ "path": model })).is_err());
        let gone = call(&a, &mut urls, &j.token, "vault_inspect", &json!({ "path": "upload:0" })).unwrap_err();
        assert_eq!(gone.message, spoolbook_hub::FILE_GONE);
        assert!(send_file(&a, &mut urls, &j.token, model.parent().unwrap()).is_err());
    })
    .await;
    hub.stop();
}

/// Who answers at `name` to a program that trusts only `root`.
fn answers(port: u16, name: &str, root: &str) -> bool {
    use rustls::pki_types::{pem::PemObject, CertificateDer, ServerName};
    let mut roots = rustls::RootCertStore::empty();
    roots.add(CertificateDer::from_pem_slice(root.as_bytes()).unwrap()).unwrap();
    let config = rustls::ClientConfig::builder_with_provider(Arc::new(rustls::crypto::ring::default_provider())).with_safe_default_protocol_versions().unwrap().with_root_certificates(roots).with_no_client_auth();
    let mut c = rustls::ClientConnection::new(Arc::new(config), ServerName::try_from(name.to_string()).unwrap()).unwrap();
    let mut tcp = std::net::TcpStream::connect(("127.0.0.1", port)).unwrap();
    while c.is_handshaking() {
        if c.complete_io(&mut tcp).is_err() {
            return false;
        }
    }
    true
}

#[tokio::test(flavor = "multi_thread")]
async fn an_own_certificate_never_locks_out_joined_computers() {
    let data = tempfile::tempdir().unwrap();
    let (ca, theirs) = (Ca::generate("Test").unwrap(), Ca::generate("A public authority").unwrap());
    let hub = hub(data.path(), &ca).await;
    let link = parse_link(&hub.new_pairing().url).unwrap();
    let joined = off(move || join(&link, check(&link).unwrap(), "Desk A1", "computer").unwrap()).await;

    // It covers the name the computer uses, too.
    let (chain, key) = theirs.leaf(&["prints.example.com".into(), "localhost".into()], &[]).unwrap();
    hub.set_own_cert(Some(spoolbook_hub::OwnCert::check(&chain, &key).unwrap()));
    let info = hub.own_cert().unwrap();
    assert_eq!((info.kept_by_hub, info.expired), (vec!["localhost".to_string()], false));

    let (port, ours, public) = (hub.info.port, ca.cert_pem.clone(), theirs.cert_pem.clone());
    off(move || {
        assert!(answers(port, "prints.example.com", &public));
        assert!(!answers(port, "prints.example.com", &ours));
        assert!(answers(port, "localhost", &ours));
        assert!(!answers(port, "localhost", &public));
        let mut urls = joined.urls.clone();
        assert_eq!(status(&agent(&joined.ca_pem).unwrap(), &mut urls, &joined.token).unwrap()["paired"], true);
    })
    .await;

    hub.set_own_cert(None);
    let (port, public) = (hub.info.port, theirs.cert_pem);
    assert!(!off(move || answers(port, "prints.example.com", &public)).await);
    hub.stop();
}
