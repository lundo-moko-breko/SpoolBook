//! Printer check: finds out how far SpoolBook gets with a printer nobody has
//! tried yet, and writes down what it answered so a connection can be built or
//! fixed without having that printer (spec §6i).
//!
//! Rules, in this order:
//! - It only asks. No question here moves, heats, starts, stops or changes
//!   anything, and nothing takes control of the printer.
//! - Only the address the person gave, and only on their own network.
//! - Private details are taken out here, before the report leaves this crate.
//! - Nothing is sent anywhere. The app shows the report; the person decides.

pub mod hide;
mod ws;

use std::io::{Read, Write};
use std::net::{IpAddr, SocketAddr, TcpStream, ToSocketAddrs, UdpSocket};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use spoolbook_scrying::{anycubic, bambu, moonraker, net, split_host, Live};

use hide::{names_in, shorten, Hider};

/// The report's shape. Raise it when a field changes meaning.
pub const FORMAT: u32 = 1;
/// The most one answer may hold.
const MAX_ANSWER: u64 = 512 * 1024;

/// Ports printers are known to use (docs/research/printer-control.md).
const PORTS: &[(u16, &str)] = &[
    (80, "Web page"),
    (990, "Bambu file transfer"),
    (1883, "MQTT"),
    (3030, "Elegoo"),
    (4408, "Klipper web page (Creality)"),
    (5000, "OctoPrint"),
    (6000, "Bambu camera"),
    (7125, "Moonraker"),
    (8080, "Web page or camera"),
    (8883, "Bambu status"),
    (8888, "Snapmaker"),
    (8898, "Flashforge"),
    (8899, "Flashforge (older)"),
    (9883, "Anycubic LAN Mode"),
    (9999, "Creality"),
    (18910, "Anycubic LAN Mode login"),
];

/// What to check.
#[derive(Default)]
pub struct Ask {
    pub host: String,
    pub maker: String,
    pub model: String,
    /// The connection chosen in SpoolBook: `moonraker`, `bambu`, `anycubic`, or empty.
    pub kind: String,
    /// Bambu printers only answer with their serial and access code.
    pub bambu: Option<bambu::Target>,
    /// More that must not show up: the printer's nickname, its serial.
    pub hide: Vec<String>,
    pub app: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Report {
    pub format: u32,
    pub app: String,
    pub os: String,
    pub maker: String,
    pub model: String,
    /// The connection that worked, or the closest guess: `moonraker`, `bambu`, `anycubic`,
    /// `creality`, `elegoo`, `flashforge`, `octoprint`, `prusalink`, `duet`, `snapmaker`, `unknown`.
    pub family: String,
    /// SpoolBook has a connection for that family.
    pub supported: bool,
    /// What SpoolBook could read, for the person to compare with the printer.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub live: Option<Value>,
    pub sections: Vec<Section>,
}

/// One question and its answer. Each can be left out of what's sent.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Section {
    pub id: String,
    pub title: String,
    pub ok: bool,
    pub data: Value,
}

fn section(id: &str, title: &str, r: Result<Value, String>) -> Section {
    let (ok, data) = match r {
        Ok(v) => (true, v),
        Err(e) => (false, Value::String(e)),
    };
    Section { id: id.into(), title: title.into(), ok, data }
}

/// The address to ask: one on the person's own network, looked up once so the
/// name can't lead somewhere else halfway through.
fn own_network(host: &str) -> Result<(IpAddr, Option<u16>), String> {
    let (name, port) = split_host(host, 0);
    if name.is_empty() {
        return Err("Type the printer's address first.".into());
    }
    let ip = (name.as_str(), 80)
        .to_socket_addrs()
        .map_err(|_| "That address can't be found on the network.".to_string())?
        .map(|a| a.ip())
        .find(|ip| net::is_private_ip(*ip) || (cfg!(test) && ip.is_loopback()))
        .ok_or("Printer check only works with a printer on your own network.")?;
    Ok((ip, (port != 0).then_some(port)))
}

/// Runs the whole check. Takes up to about 30 seconds.
pub fn check(ask: &Ask) -> Result<Report, String> {
    let (ip, own_port) = own_network(&ask.host)?;
    check_ports(ask, ip, own_port, PORTS)
}

fn check_ports(ask: &Ask, ip: IpAddr, own_port: Option<u16>, ports: &[(u16, &str)]) -> Result<Report, String> {
    let mut known = ask.hide.clone();
    known.push(split_host(&ask.host, 0).0);
    known.push(ip.to_string());
    if let Some(b) = &ask.bambu {
        known.extend([b.serial.clone(), b.code.clone()]);
    }

    let mut list: Vec<(u16, &str)> = ports.to_vec();
    if let Some(p) = own_port.filter(|p| !list.iter().any(|(x, _)| x == p)) {
        list.push((p, "The port you typed"));
    }
    let started = Instant::now();
    // Each is closed right away: a Bambu A1 lets nobody else in while a silent one stays open.
    let tried: Vec<(u16, &str, std::io::Result<()>)> = std::thread::scope(|s| {
        let js: Vec<_> = list.iter().map(|&(p, n)| s.spawn(move || (p, n, TcpStream::connect_timeout(&SocketAddr::new(ip, p), Duration::from_millis(1500)).map(drop)))).collect();
        js.into_iter().map(|j| j.join().unwrap()).collect()
    });
    let open: Vec<u16> = tried.iter().filter(|(_, _, r)| r.is_ok()).map(|(p, ..)| *p).collect();
    if open.is_empty() {
        // Say what's wrong with the network, rather than make a report about nothing.
        if let Some((_, _, Err(e))) = tried.iter().find(|(_, _, r)| r.as_ref().is_err_and(|e| e.kind() != std::io::ErrorKind::ConnectionRefused)) {
            return Err(net::connect_problem(e, started.elapsed()));
        }
    }
    let mut sections = vec![section(
        "ports",
        "Ways to connect that are open",
        Ok(Value::Array(tried.iter().filter(|(_, _, r)| r.is_ok()).map(|(p, n, _)| json!({ "port": p, "usual_use": n })).collect())),
    )];
    let has = |p: u16| open.contains(&p);
    let mut live: Option<Live> = None;
    let mut family = String::new();

    // Klipper with Moonraker, wherever it listens.
    let mut klipper: Vec<u16> = own_port.into_iter().filter(|_| ask.kind == "moonraker").collect();
    klipper.extend([7125, 4408, 80]);
    let mut asked = Vec::new();
    for p in klipper {
        if !has(p) || asked.contains(&p) {
            continue;
        }
        asked.push(p);
        let info = http(ip, p, "/printer/info");
        if !info.as_ref().is_ok_and(|v| v.pointer("/body/result").is_some()) {
            continue;
        }
        family = "moonraker".into();
        sections.push(section("moonraker-info", "Klipper: version and state", info));
        sections.push(section("moonraker-server", "Moonraker: version and parts", http(ip, p, "/server/info")));
        sections.push(section("moonraker-cameras", "Moonraker: cameras", http(ip, p, "/server/webcams/list")));
        sections.push(section("moonraker-switches", "Moonraker: lights and switches", http(ip, p, "/machine/device_power/devices")));
        let host = SocketAddr::new(ip, p).to_string();
        let c = moonraker::Client::new(&host);
        match c.objects() {
            Ok(o) => {
                // Long lists are cut, so the many macros go last.
                let mut names = o.names.clone();
                names.sort_by_key(|n| n.starts_with("gcode_macro "));
                sections.push(section("klipper-objects", "Klipper: what the printer has", Ok(json!(names))));
                sections.push(section("klipper-status", "Klipper: temperatures, progress and slots", c.query(&o)));
            }
            Err(e) => sections.push(section("klipper-objects", "Klipper: what the printer has", Err(e))),
        }
        live = Some(c.live(&mut None, &mut None));
        break;
    }

    if has(18910) || ask.kind == "anycubic" {
        let mut said = Map::new();
        // Secrets are already hidden by `listen`; the newest message of each kind is kept.
        let r = anycubic::listen(&ip.to_string(), 8, |topic, v| {
            said.insert(topic.to_string(), v.clone());
        });
        let got = !said.is_empty();
        sections.push(section("anycubic", "Anycubic LAN Mode: status messages", if got { Ok(Value::Object(said)) } else { Err(r.err().unwrap_or_else(|| "It sent nothing.".into())) }));
        if got && family.is_empty() {
            live = anycubic::test(&ip.to_string()).ok();
        }
        if family.is_empty() {
            family = "anycubic".into();
        }
    }

    if let Some(t) = &ask.bambu {
        let t = bambu::Target { host: ip.to_string(), ..t.clone() };
        let r = bambu::first_report(&t);
        if let Ok((v, _)) = &r {
            live = Some(bambu::live_from(v));
        }
        sections.push(section("bambu", "Bambu Lab: full status message", r.map(|(v, _)| v)));
        family = "bambu".into();
    } else if has(8883) && family.is_empty() {
        family = "bambu".into();
    }

    if let Some(v) = elegoo_hello(ip) {
        let id = v.pointer("/Data/MainboardID").or_else(|| v.pointer("/Data/Attributes/MainboardID")).and_then(Value::as_str).unwrap_or("").to_string();
        let mut v = v;
        // The name its owner gave it.
        for at in ["/Data/Name", "/Data/Attributes/Name"] {
            if let Some(n) = v.pointer_mut(at) {
                *n = Value::String(hide::HIDDEN.into());
            }
        }
        sections.push(section("elegoo-hello", "Elegoo: what it says it is", Ok(v)));
        if has(3030) {
            // 0: send your status. 1: send your details.
            let ask: Vec<String> = [0, 1]
                .iter()
                .map(|cmd| json!({ "Id": "", "Data": { "Cmd": cmd, "Data": {}, "RequestID": format!("{cmd:032x}"), "MainboardID": id, "TimeStamp": 0, "From": 0 }, "Topic": format!("sdcp/request/{id}") }).to_string())
                .collect();
            sections.push(section("elegoo-status", "Elegoo: status messages", messages(ws::listen(ip, 3030, "/websocket", &ask, Duration::from_secs(5)))));
        }
        family = "elegoo".into();
    }

    if has(9999) {
        // `get` only reads: the printer's state, and its filament boxes.
        let ask = [r#"{"method":"get","params":{"ReqPrinterPara":1}}"#.to_string(), r#"{"method":"get","params":{"boxsInfo":1}}"#.to_string()];
        let r = ws::listen(ip, 9999, "/", &ask, Duration::from_secs(6)).map(|m| merge_messages(&m));
        if r.is_ok() && family.is_empty() {
            family = "creality".into();
        }
        sections.push(section("creality", "Creality: status messages", r));
    }

    if has(8899) && matches!(family.as_str(), "" | "flashforge") {
        // Reports only: details, state, temperatures, progress. `~M601` (take control) is never sent.
        let r = flashforge(ip, &["~M115", "~M119", "~M105", "~M27"]);
        if r.is_ok() {
            family = "flashforge".into();
        }
        sections.push(section("flashforge", "Flashforge: details and state", r));
    }
    if has(8898) && family.is_empty() {
        family = "flashforge".into();
    }

    if family.is_empty() {
        // Who else could it be? One question each; a refusal is an answer too.
        for (id, title, ports, path, fam) in [
            ("octoprint", "OctoPrint or PrusaLink: version", &[5000u16, 80][..], "/api/version", "octoprint"),
            ("duet", "Duet: status", &[80], "/rr_model?flags=d99fn", "duet"),
            ("snapmaker", "Snapmaker: status", &[8080], "/api/v1/status", "snapmaker"),
        ] {
            let Some(p) = own_port.into_iter().chain(ports.iter().copied()).find(|p| has(*p)) else { continue };
            let r = http(ip, p, path);
            let code = r.as_ref().ok().and_then(|v| v["status"].as_u64()).unwrap_or(0);
            let json = r.as_ref().is_ok_and(|v| v["body"].is_object());
            if family.is_empty() && ((code == 200 && json) || (matches!(code, 401 | 403) && fam != "duet")) {
                let prusa = r.as_ref().is_ok_and(|v| v.to_string().to_ascii_lowercase().contains("prusa")) || ask.maker.to_ascii_lowercase().contains("prusa");
                family = if fam == "octoprint" && prusa { "prusalink".into() } else { fam.into() };
            }
            sections.push(section(id, title, r));
        }
    }
    if family.is_empty() {
        family = "unknown".into();
    }
    for p in [80, 8080] {
        if has(p) {
            sections.push(section(&format!("web-{p}"), &format!("Its web page (port {p})"), http(ip, p, "/")));
        }
    }

    for s in &sections {
        names_in(&s.data, &mut known);
    }
    // A name that is the maker's or model's own isn't private, and hiding it would hurt.
    let public = format!("{} {}", ask.maker, ask.model).to_ascii_lowercase();
    known.retain(|k| !public.contains(&k.to_ascii_lowercase()));
    let hider = Hider::new(known);
    let supported = matches!(family.as_str(), "moonraker" | "bambu" | "anycubic");
    for s in &mut sections {
        s.data = shorten(hider.value(&s.data));
    }
    Ok(Report {
        format: FORMAT,
        app: ask.app.clone(),
        os: std::env::consts::OS.into(),
        maker: ask.maker.clone(),
        model: ask.model.clone(),
        family,
        supported,
        live: live.map(|l| shorten(hider.value(&serde_json::to_value(l).unwrap_or_default()))),
        sections,
    })
}

/// One GET: the answer's code, and its JSON or page title. No redirects, no login.
fn http(ip: IpAddr, port: u16, path: &str) -> Result<Value, String> {
    let agent = ureq::AgentBuilder::new().timeout_connect(Duration::from_millis(1500)).timeout(Duration::from_secs(5)).redirects(0).build();
    let r = match agent.get(&format!("http://{}{path}", SocketAddr::new(ip, port))).call() {
        Ok(r) | Err(ureq::Error::Status(_, r)) => r,
        Err(ureq::Error::Transport(_)) => return Err("No readable answer.".into()),
    };
    let (status, kind) = (r.status(), r.content_type().to_string());
    let server = r.header("server").map(String::from);
    let mut buf = Vec::new();
    // A camera's video never ends: only read what says it's text.
    if !kind.starts_with("multipart/") && !kind.starts_with("image/") && !kind.starts_with("video/") {
        let _ = r.into_reader().take(MAX_ANSWER).read_to_end(&mut buf);
    }
    let text = String::from_utf8_lossy(&buf);
    let body = match serde_json::from_str::<Value>(&text) {
        Ok(v) => v,
        Err(_) if kind.contains("html") => json!({ "page_title": title(&text) }),
        Err(_) => Value::String(text.into_owned()),
    };
    // "title" as a field name is hidden (print titles), so the page's goes by another name.
    let mut out = json!({ "status": status, "type": kind, "body": body });
    if let Some(s) = server {
        out["server"] = Value::String(s);
    }
    Ok(out)
}

fn title(html: &str) -> Option<String> {
    let low = html.to_ascii_lowercase();
    let a = low.find("<title")?;
    let a = a + low[a..].find('>')? + 1;
    let b = a + low[a..].find("</title")?;
    Some(html[a..b].trim().to_string())
}

/// Asks this one address the Elegoo discovery question.
fn elegoo_hello(ip: IpAddr) -> Option<Value> {
    let s = UdpSocket::bind(if ip.is_ipv4() { "0.0.0.0:0" } else { "[::]:0" }).ok()?;
    s.set_read_timeout(Some(Duration::from_millis(1500))).ok()?;
    s.connect(SocketAddr::new(ip, 3000)).ok()?;
    s.send(b"M99999").ok()?;
    let mut b = [0u8; 4096];
    let n = s.recv(&mut b).ok()?;
    serde_json::from_slice::<Value>(&b[..n]).ok().filter(|v| v.get("Data").is_some())
}

fn messages(r: Result<Vec<String>, String>) -> Result<Value, String> {
    let m = r?;
    if m.is_empty() {
        return Err("It connected but sent nothing.".into());
    }
    Ok(Value::Array(m.iter().map(|t| serde_json::from_str(t).unwrap_or_else(|_| Value::String(t.clone()))).collect()))
}

/// Creality sends its state in many small messages: one picture of the newest values.
fn merge_messages(m: &[String]) -> Value {
    let mut all = Map::new();
    let mut other = Vec::new();
    for t in m {
        match serde_json::from_str::<Value>(t) {
            Ok(Value::Object(o)) => all.extend(o),
            Ok(v) => other.push(v),
            Err(_) => other.push(Value::String(t.clone())),
        }
    }
    json!({ "messages": m.len(), "newest_values": all, "other": other })
}

fn flashforge(ip: IpAddr, ask: &[&str]) -> Result<Value, String> {
    let e = |_| "No readable answer.".to_string();
    let mut s = TcpStream::connect_timeout(&SocketAddr::new(ip, 8899), Duration::from_secs(2)).map_err(e)?;
    s.set_read_timeout(Some(Duration::from_millis(1500))).map_err(e)?;
    s.set_write_timeout(Some(Duration::from_secs(2))).map_err(e)?;
    let mut out = Map::new();
    for a in ask {
        s.write_all(format!("{a}\r\n").as_bytes()).map_err(e)?;
        let mut got = Vec::new();
        let mut b = [0u8; 2048];
        let until = Instant::now() + Duration::from_secs(3);
        while Instant::now() < until && got.len() < 16 * 1024 {
            match s.read(&mut b) {
                Ok(n) if n > 0 => got.extend(&b[..n]),
                _ => break,
            }
            if String::from_utf8_lossy(&got).lines().any(|l| l.trim() == "ok") {
                break;
            }
        }
        // "Machine Name: Ana's printer" is private; one line per value, by its name.
        let mut lines = Map::new();
        for (i, l) in String::from_utf8_lossy(&got).lines().map(str::trim).filter(|l| !l.is_empty()).enumerate() {
            match l.split_once(':') {
                Some((k, _)) if k.eq_ignore_ascii_case("Machine Name") => lines.insert(k.into(), hide::HIDDEN.into()),
                Some((k, v)) if !k.contains(' ') || k.len() < 24 => lines.insert(k.trim().into(), v.trim().into()),
                _ => lines.insert(format!("line {}", i + 1), l.into()),
            };
        }
        out.insert(a.trim_start_matches('~').into(), Value::Object(lines));
    }
    if out.values().all(|v| v.as_object().is_some_and(Map::is_empty)) {
        return Err("It connected but didn't answer.".into());
    }
    Ok(Value::Object(out))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;
    use std::sync::{Arc, Mutex};

    type Log = Arc<Mutex<Vec<String>>>;

    /// A pretend printer on this computer: answers by path, and remembers every request.
    fn server(answers: &'static [(&'static str, &'static str)]) -> (u16, Log) {
        let l = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = l.local_addr().unwrap().port();
        let log: Log = Arc::default();
        let seen = log.clone();
        std::thread::spawn(move || {
            for s in l.incoming() {
                let Ok(mut s) = s else { continue };
                let seen = seen.clone();
                std::thread::spawn(move || {
                    let _ = s.set_read_timeout(Some(Duration::from_millis(800)));
                    // The whole question, body included: closing with some of it unread resets
                    // the connection on a Mac, and the answer is lost.
                    let mut req = String::new();
                    let mut b = [0u8; 8192];
                    loop {
                        let whole = req.split_once("\r\n\r\n").is_some_and(|(head, body)| {
                            let want = head.to_ascii_lowercase().lines().find_map(|l| l.strip_prefix("content-length:").and_then(|n| n.trim().parse().ok())).unwrap_or(0);
                            body.len() >= want
                        });
                        if whole {
                            break;
                        }
                        match s.read(&mut b) {
                            Ok(n) if n > 0 => req.push_str(&String::from_utf8_lossy(&b[..n])),
                            _ => break,
                        }
                    }
                    let Some(line) = req.lines().next().filter(|l| !l.is_empty()) else { return };
                    seen.lock().unwrap().push(line.to_string());
                    let path = line.split(' ').nth(1).unwrap_or("");
                    let (code, body) = answers.iter().find(|(p, _)| *p == path).map_or(("404 Not Found", "{}"), |(_, b)| ("200 OK", *b));
                    let _ = write!(s, "HTTP/1.1 {code}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
                });
            }
        });
        (port, log)
    }

    #[test]
    fn a_klipper_printer_gives_a_clean_report_and_is_only_read() {
        let (port, log) = server(&[
            ("/printer/info", r#"{"result":{"state":"ready","hostname":"anas-voron","software_version":"v0.12.0-85-gd785b396","klipper_path":"/home/ana/klipper"}}"#),
            ("/server/info", r#"{"result":{"klippy_state":"ready","components":["webcam"]}}"#),
            ("/server/webcams/list", r#"{"result":{"webcams":[{"name":"front","stream_url":"http://192.168.1.77/stream"}]}}"#),
            ("/printer/objects/list", r#"{"result":{"objects":["extruder","heater_bed","print_stats"]}}"#),
            ("/printer/objects/query", r#"{"result":{"status":{"extruder":{"temperature":210.1,"target":215},"print_stats":{"state":"printing","filename":"gift for ana.gcode"}}}}"#),
        ]);
        let ask = Ask { host: format!("127.0.0.1:{port}"), maker: "Voron".into(), model: "2.4".into(), kind: "moonraker".into(), app: "test".into(), ..Default::default() };
        let r = check_ports(&ask, "127.0.0.1".parse().unwrap(), Some(port), &[]).unwrap();
        assert_eq!((r.family.as_str(), r.supported), ("moonraker", true));
        let live = r.live.as_ref().unwrap();
        assert_eq!(live["state"], "printing");
        let text = serde_json::to_string(&r).unwrap();
        for private in ["ana", "voron\"", "192.168", "127.0.0.1"] {
            assert!(!text.contains(private), "{private} is in {text}");
        }
        assert!(text.contains("v0.12.0-85-gd785b396") && text.contains("210.1"));
        // Only reading: every request is a GET, or the status question that Moonraker takes as a POST.
        for l in log.lock().unwrap().iter() {
            assert!(l.starts_with("GET ") || l.starts_with("POST /printer/objects/query "), "{l}");
        }
    }

    /// A Bambu A1 serves nobody else while a connection that says nothing is open.
    #[test]
    fn looking_for_open_ports_doesnt_keep_the_printer_busy() {
        let l = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = l.local_addr().unwrap().port();
        std::thread::spawn(move || {
            for mut s in l.incoming().flatten() {
                let mut b = [0u8; 2048];
                if s.read(&mut b).is_ok_and(|n| n > 0) {
                    let _ = write!(s, "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 17\r\nConnection: close\r\n\r\n{{\"hello\":\"there\"}}");
                }
            }
        });
        let ask = Ask { host: format!("127.0.0.1:{port}"), ..Default::default() };
        let r = check_ports(&ask, "127.0.0.1".parse().unwrap(), Some(port), &[]).unwrap();
        assert!(serde_json::to_string(&r).unwrap().contains("there"));
    }

    #[test]
    fn an_unknown_printer_still_gives_a_report() {
        let (port, _) = server(&[("/", r#"{"hello":"there"}"#)]);
        let ask = Ask { host: format!("127.0.0.1:{port}"), ..Default::default() };
        let r = check_ports(&ask, "127.0.0.1".parse().unwrap(), Some(port), &[]).unwrap();
        assert_eq!((r.family.as_str(), r.supported), ("unknown", false));
        assert!(r.live.is_none());
        assert_eq!(r.sections[0].data[0]["port"], port);
    }

    #[test]
    fn only_your_own_network() {
        assert!(own_network("").is_err());
        assert!(own_network("8.8.8.8").unwrap_err().contains("own network"));
        assert_eq!(own_network("192.168.1.9:7125").unwrap(), ("192.168.1.9".parse().unwrap(), Some(7125)));
    }

    #[test]
    fn creality_messages_become_one_picture() {
        let v = merge_messages(&[r#"{"nozzleTemp":"30","state":0}"#.into(), r#"{"nozzleTemp":"31"}"#.into(), "ok".into()]);
        assert_eq!(v["newest_values"]["nozzleTemp"], "31");
        assert_eq!(v["newest_values"]["state"], 0);
        assert_eq!(v["other"][0], "ok");
    }

    #[test]
    fn page_titles() {
        assert_eq!(title("<html><TITLE lang=en> Fluidd </title>").as_deref(), Some("Fluidd"));
        assert_eq!(title("<p>"), None);
    }
}
