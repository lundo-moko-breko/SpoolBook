//! Bambu Lab printers over the local network, read-only (spec §6, "Scrying").
//!
//! Status comes from the printer's own MQTT broker (TLS on port 8883, user
//! `bblp`, password = the access code shown on the printer's screen). The
//! printer sends a full report when asked (`pushall`) and then only what
//! changed, so a [`Watch`] keeps one connection open while someone is looking
//! and merges the pieces. The camera on the A1 and P1 series is a stream of
//! JPEG pictures on port 6000, behind the same access code.
//!
//! Nothing here starts, stops or changes a print, and no Bambu account or
//! cloud service is involved: only what the printer offers on the local
//! network to anyone who has its access code. Bambu's firmware may require
//! LAN mode or "LAN Only Liveview" for some of this; the errors say so.

use std::io::{Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use base64::Engine;
use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::pki_types::{CertificateDer, ServerName, UnixTime};
use rustls::{ClientConfig, ClientConnection, DigitallySignedStruct, SignatureScheme, StreamOwned};
use serde_json::{json, Map, Value};

use crate::{color_hex, split_host, Fan, Feeder, Live, Slot, Temp};

pub const MQTT_PORT: u16 = 8883;
pub const CAMERA_PORT: u16 = 6000;

/// What's needed to reach one printer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Target {
    /// Address, with an optional port.
    pub host: String,
    /// The printer's serial number (on its screen and its box): the MQTT topics use it.
    pub serial: String,
    /// The LAN access code from the printer's screen.
    pub code: String,
    /// The fingerprint (SHA-256, hex) of the printer's certificate when it was first
    /// trusted; a different one is refused. None: take whatever it shows.
    pub pin: Option<String>,
}

// ---- TLS: the printer's own certificate, pinned on first use -----------------

/// Bambu printers present a certificate signed by Bambu's own authority for
/// their serial, which no system trusts. SpoolBook remembers its fingerprint
/// instead (trust on first use) and refuses a printer that shows another one.
#[derive(Debug)]
struct Pinned {
    want: Option<String>,
    seen: Arc<Mutex<Option<String>>>,
    schemes: Vec<SignatureScheme>,
}

fn sha256_hex(b: &[u8]) -> String {
    ring::digest::digest(&ring::digest::SHA256, b).as_ref().iter().map(|x| format!("{x:02x}")).collect()
}

impl ServerCertVerifier for Pinned {
    fn verify_server_cert(&self, end: &CertificateDer<'_>, _: &[CertificateDer<'_>], _: &ServerName<'_>, _: &[u8], _: UnixTime) -> Result<ServerCertVerified, rustls::Error> {
        let fp = sha256_hex(end.as_ref());
        *self.seen.lock().unwrap() = Some(fp.clone());
        match &self.want {
            Some(w) if !w.eq_ignore_ascii_case(&fp) => Err(rustls::Error::General("certificate changed".into())),
            _ => Ok(ServerCertVerified::assertion()),
        }
    }
    // Bambu's certificates are X.509 version 1, which rustls's own checker (webpki)
    // refuses outright. The fingerprint pin already decides trust, so the handshake
    // signature is checked here straight against the certificate's public key.
    fn verify_tls12_signature(&self, m: &[u8], c: &CertificateDer<'_>, d: &DigitallySignedStruct) -> Result<HandshakeSignatureValid, rustls::Error> {
        verify_signature(m, c.as_ref(), d)
    }
    fn verify_tls13_signature(&self, m: &[u8], c: &CertificateDer<'_>, d: &DigitallySignedStruct) -> Result<HandshakeSignatureValid, rustls::Error> {
        verify_signature(m, c.as_ref(), d)
    }
    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.schemes.clone()
    }
}

/// The handshake signatures SpoolBook can check itself.
const SCHEMES: [SignatureScheme; 8] = [
    SignatureScheme::RSA_PKCS1_SHA256,
    SignatureScheme::RSA_PKCS1_SHA384,
    SignatureScheme::RSA_PKCS1_SHA512,
    SignatureScheme::RSA_PSS_SHA256,
    SignatureScheme::RSA_PSS_SHA384,
    SignatureScheme::RSA_PSS_SHA512,
    SignatureScheme::ECDSA_NISTP256_SHA256,
    SignatureScheme::ECDSA_NISTP384_SHA384,
];

fn verify_signature(msg: &[u8], cert: &[u8], d: &DigitallySignedStruct) -> Result<HandshakeSignatureValid, rustls::Error> {
    use ring::signature as sig;
    let bad = || rustls::Error::General("unreadable printer certificate".into());
    let key = cert_public_key(cert).ok_or_else(bad)?;
    let alg: &dyn sig::VerificationAlgorithm = match d.scheme {
        SignatureScheme::RSA_PKCS1_SHA256 => &sig::RSA_PKCS1_2048_8192_SHA256,
        SignatureScheme::RSA_PKCS1_SHA384 => &sig::RSA_PKCS1_2048_8192_SHA384,
        SignatureScheme::RSA_PKCS1_SHA512 => &sig::RSA_PKCS1_2048_8192_SHA512,
        SignatureScheme::RSA_PSS_SHA256 => &sig::RSA_PSS_2048_8192_SHA256,
        SignatureScheme::RSA_PSS_SHA384 => &sig::RSA_PSS_2048_8192_SHA384,
        SignatureScheme::RSA_PSS_SHA512 => &sig::RSA_PSS_2048_8192_SHA512,
        SignatureScheme::ECDSA_NISTP256_SHA256 => &sig::ECDSA_P256_SHA256_ASN1,
        SignatureScheme::ECDSA_NISTP384_SHA384 => &sig::ECDSA_P384_SHA384_ASN1,
        _ => return Err(rustls::Error::PeerIncompatible(rustls::PeerIncompatible::NoSignatureSchemesInCommon)),
    };
    sig::UnparsedPublicKey::new(alg, key)
        .verify(msg, d.signature())
        .map(|_| HandshakeSignatureValid::assertion())
        .map_err(|_| rustls::Error::InvalidCertificate(rustls::CertificateError::BadSignature))
}

/// One DER element: (tag, contents, rest).
fn der(b: &[u8]) -> Option<(u8, &[u8], &[u8])> {
    let (&tag, b) = b.split_first()?;
    let (&first, mut b) = b.split_first()?;
    let len = if first < 0x80 {
        first as usize
    } else {
        let n = (first & 0x7f) as usize;
        if n == 0 || n > 4 || b.len() < n {
            return None;
        }
        let v = b[..n].iter().fold(0usize, |a, &x| a << 8 | x as usize);
        b = &b[n..];
        v
    };
    (b.len() >= len).then(|| (tag, &b[..len], &b[len..]))
}

/// The public key bits from a certificate's SubjectPublicKeyInfo (any X.509 version):
/// the RSAPublicKey for RSA, the point for EC, as ring wants them.
fn cert_public_key(cert: &[u8]) -> Option<&[u8]> {
    let (0x30, c, _) = der(cert)? else { return None };
    let (0x30, mut tbs, _) = der(c)? else { return None };
    // [0] version is only there on v2/v3 certificates.
    if tbs.first() == Some(&0xa0) {
        tbs = der(tbs)?.2;
    }
    // serial, signature algorithm, issuer, validity, subject
    for _ in 0..5 {
        tbs = der(tbs)?.2;
    }
    let (0x30, spki, _) = der(tbs)? else { return None };
    let (0x30, _, rest) = der(spki)? else { return None };
    let (0x03, bits, _) = der(rest)? else { return None };
    let (&0, key) = bits.split_first()? else { return None };
    Some(key)
}

pub(crate) type Tls = StreamOwned<ClientConnection, TcpStream>;

/// Opens a TLS connection to the printer. Returns the stream and the certificate fingerprint it showed.
fn connect(host: &str, port: u16, pin: Option<&str>, timeout: Duration) -> Result<(Tls, String), String> {
    let (h, p) = split_host(host, port);
    let addr = (h.as_str(), p).to_socket_addrs().map_err(|_| "That address can't be found on the network.".to_string())?.next().ok_or("That address can't be found on the network.")?;
    let tcp = TcpStream::connect_timeout(&addr, Duration::from_millis(2500)).map_err(|_| "The printer isn't answering. Is it on, and is this the right address?".to_string())?;
    tcp.set_read_timeout(Some(timeout)).ok();
    tcp.set_write_timeout(Some(Duration::from_secs(5))).ok();
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let seen = Arc::new(Mutex::new(None));
    let verifier = Pinned { want: pin.map(str::to_string), seen: seen.clone(), schemes: SCHEMES.to_vec() };
    let cfg = ClientConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .map_err(|e| e.to_string())?
        .dangerous()
        .with_custom_certificate_verifier(Arc::new(verifier))
        .with_no_client_auth();
    let name = ServerName::try_from(h.clone()).map_err(|_| "That isn't a printer address.".to_string())?;
    let conn = ClientConnection::new(Arc::new(cfg), name).map_err(|e| e.to_string())?;
    let mut tls = StreamOwned::new(conn, tcp);
    // Finish the handshake now, so a refused certificate shows up here.
    while tls.conn.is_handshaking() {
        if let Err(e) = tls.conn.complete_io(&mut tls.sock) {
            let detail = e.to_string();
            let changed = detail.contains("certificate changed");
            return Err(if changed {
                "This printer showed a different security certificate from the one SpoolBook trusted. If you replaced or reset it, choose Trust again in its Live status settings.".into()
            } else {
                format!("The secure connection to the printer failed ({detail}).")
            });
        }
    }
    let fp = seen.lock().unwrap().clone().unwrap_or_default();
    Ok((tls, fp))
}

// ---- MQTT 3.1.1, just what's needed: connect, subscribe, publish, read -------

fn put_len(out: &mut Vec<u8>, mut n: usize) {
    loop {
        let mut b = (n % 128) as u8;
        n /= 128;
        if n > 0 {
            b |= 0x80;
        }
        out.push(b);
        if n == 0 {
            break;
        }
    }
}

fn put_str(out: &mut Vec<u8>, s: &str) {
    out.extend_from_slice(&(s.len() as u16).to_be_bytes());
    out.extend_from_slice(s.as_bytes());
}

fn packet(kind: u8, body: &[u8]) -> Vec<u8> {
    let mut out = vec![kind];
    put_len(&mut out, body.len());
    out.extend_from_slice(body);
    out
}

pub fn connect_packet(client_id: &str, user: &str, pass: &str) -> Vec<u8> {
    let mut b = Vec::new();
    put_str(&mut b, "MQTT");
    b.push(4); // 3.1.1
    b.push(0xC2); // user name, password, clean session
    b.extend_from_slice(&60u16.to_be_bytes()); // keep alive
    put_str(&mut b, client_id);
    put_str(&mut b, user);
    put_str(&mut b, pass);
    packet(0x10, &b)
}

pub fn subscribe_packet(id: u16, topic: &str) -> Vec<u8> {
    let mut b = id.to_be_bytes().to_vec();
    put_str(&mut b, topic);
    b.push(0);
    packet(0x82, &b)
}

pub fn publish_packet(topic: &str, payload: &[u8]) -> Vec<u8> {
    let mut b = Vec::new();
    put_str(&mut b, topic);
    b.extend_from_slice(payload);
    packet(0x30, &b)
}

/// Reads one MQTT packet: its first byte and body.
pub fn read_packet(r: &mut impl Read) -> std::io::Result<(u8, Vec<u8>)> {
    let mut first = [0u8; 1];
    r.read_exact(&mut first)?;
    let (mut len, mut mul) = (0usize, 1usize);
    for _ in 0..4 {
        let mut b = [0u8; 1];
        r.read_exact(&mut b)?;
        len += (b[0] & 0x7F) as usize * mul;
        if b[0] & 0x80 == 0 {
            break;
        }
        mul *= 128;
    }
    if len > 4 << 20 {
        return Err(std::io::Error::new(std::io::ErrorKind::InvalidData, "message too large"));
    }
    let mut body = vec![0u8; len];
    r.read_exact(&mut body)?;
    Ok((first[0], body))
}

/// The topic and payload of a PUBLISH packet.
pub fn parse_publish(first: u8, body: &[u8]) -> Option<(String, &[u8])> {
    if first >> 4 != 3 || body.len() < 2 {
        return None;
    }
    let tl = u16::from_be_bytes([body[0], body[1]]) as usize;
    let topic = String::from_utf8_lossy(body.get(2..2 + tl)?).into_owned();
    let mut at = 2 + tl;
    if (first >> 1) & 3 > 0 {
        at += 2; // packet id
    }
    Some((topic, body.get(at..)?))
}

pub(crate) fn client_id() -> String {
    let t = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    format!("spoolbook-{:x}", t & 0xFFFF_FFFF)
}

/// Connects and logs in to the printer's MQTT broker, subscribed to its reports.
fn mqtt_open(t: &Target, timeout: Duration) -> Result<(Tls, String), String> {
    let (mut s, fp) = connect(&t.host, MQTT_PORT, t.pin.as_deref(), timeout)?;
    let io = |e: std::io::Error| if e.kind() == std::io::ErrorKind::WouldBlock || e.kind() == std::io::ErrorKind::TimedOut { "The printer didn't answer in time.".to_string() } else { "The printer closed the connection.".to_string() };
    s.write_all(&connect_packet(&client_id(), "bblp", t.code.trim())).map_err(io)?;
    let (k, b) = read_packet(&mut s).map_err(io)?;
    if k >> 4 != 2 || b.len() < 2 {
        return Err("The printer didn't accept the connection.".into());
    }
    match b[1] {
        0 => {}
        4 | 5 => return Err("The printer refused the access code. Check it on the printer's screen (it changes when LAN mode is switched).".into()),
        n => return Err(format!("The printer refused the connection (code {n}).")),
    }
    s.write_all(&subscribe_packet(1, &format!("device/{}/report", t.serial.trim()))).map_err(io)?;
    s.write_all(&publish_packet(&format!("device/{}/request", t.serial.trim()), json!({"pushing": {"sequence_id": "0", "command": "pushall"}}).to_string().as_bytes())).map_err(io)?;
    s.flush().map_err(io)?;
    Ok((s, fp))
}

// ---- Reports -------------------------------------------------------------------

/// Folds a partial report into what's known: objects merge key by key, anything else replaces.
pub fn merge(into: &mut Value, part: &Value) {
    match (into, part) {
        (Value::Object(a), Value::Object(b)) => {
            for (k, v) in b {
                match a.get_mut(k) {
                    Some(x) if x.is_object() && v.is_object() => merge(x, v),
                    _ => {
                        a.insert(k.clone(), v.clone());
                    }
                }
            }
        }
        (a, b) => *a = b.clone(),
    }
}

fn num(v: Option<&Value>) -> Option<f64> {
    match v? {
        Value::Number(n) => n.as_f64(),
        Value::String(s) => s.trim().parse().ok(),
        _ => None,
    }
}

fn text(v: Option<&Value>) -> Option<String> {
    v.and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()).map(String::from)
}

/// One AMS tray (or the external spool) as a slot.
fn tray_slot(index: u32, tray: &Value, unit: String) -> Slot {
    let kind = text(tray.get("tray_type"));
    let color = text(tray.get("tray_color")).and_then(|c| color_hex(&c));
    let uuid = text(tray.get("tray_uuid")).filter(|u| u.chars().any(|c| c != '0'));
    let remain = num(tray.get("remain")).filter(|r| *r >= 0.0);
    Slot {
        index,
        status: if kind.is_some() { "loaded".into() } else { "empty".into() },
        material: kind.clone(),
        color: if kind.is_some() { color } else { None },
        name: text(tray.get("tray_sub_brands")),
        vendor: uuid.as_ref().map(|_| "Bambu Lab".to_string()),
        spool_id: None,
        // The AMS only measures what's left on spools it can read the tag of; others say 100.
        remain_pct: if kind.is_some() && uuid.is_some() { remain } else { None },
        tag: uuid.clone(),
        unit: Some(unit),
        preset_id: text(tray.get("tray_info_idx")),
    }
}

/// Bambu's stage numbers (`stg_cur`), in plain words.
fn bambu_stage(n: i64) -> Option<&'static str> {
    Some(match n {
        0 => "Printing",
        1 => "Bed leveling",
        2 => "Heating the bed",
        3 => "Resonance compensation",
        4 => "Changing filament",
        5 | 16 | 30 => "Paused",
        6 => "Paused: filament ran out",
        7 => "Heating the nozzle",
        8 | 19 => "Flow calibration",
        9 => "Scanning the bed",
        10 => "Checking the first layer",
        11 => "Checking the build plate",
        12 | 18 => "Calibrating the lidar",
        13 => "Homing",
        14 => "Cleaning the nozzle",
        15 => "Checking the nozzle temperature",
        17 => "Paused: front cover fell",
        20 => "Paused: nozzle temperature problem",
        21 => "Paused: bed temperature problem",
        22 => "Unloading filament",
        24 => "Loading filament",
        25 | 31 => "Motor noise calibration",
        26 => "Paused: AMS lost",
        27 => "Paused: hotend fan too slow",
        28 => "Paused: chamber temperature problem",
        29 => "Cooling the chamber",
        32 => "Paused: filament on the nozzle",
        33 => "Paused: cutter problem",
        34 => "Paused: first layer problem",
        35 => "Paused: nozzle clog",
        _ => return None,
    })
}

/// What a printer's merged report says, in SpoolBook's shape.
pub fn live_from(report: &Value) -> Live {
    let p = report.get("print").cloned().unwrap_or(Value::Null);
    let g = |k: &str| p.get(k);
    let raw = text(g("gcode_state")).unwrap_or_default().to_ascii_uppercase();
    let state = match raw.as_str() {
        "RUNNING" | "PREPARE" | "SLICING" => "printing",
        "PAUSE" => "paused",
        "FINISH" => "complete",
        "FAILED" => "error",
        "IDLE" | "" => "idle",
        _ => "idle",
    };
    let mut temps = Vec::new();
    if let Some(a) = num(g("nozzle_temper")) {
        temps.push(Temp { name: "nozzle".into(), actual: a, target: num(g("nozzle_target_temper")).filter(|t| *t > 0.0) });
    }
    if let Some(a) = num(g("bed_temper")) {
        temps.push(Temp { name: "bed".into(), actual: a, target: num(g("bed_target_temper")).filter(|t| *t > 0.0) });
    }
    if let Some(a) = num(g("chamber_temper")).filter(|a| *a > 0.0) {
        temps.push(Temp { name: "chamber".into(), actual: a, target: None });
    }
    let mut slots = Vec::new();
    let mut feeders = Vec::new();
    let ams = g("ams");
    if let Some(units) = ams.and_then(|a| a.get("ams")).and_then(Value::as_array) {
        for u in units {
            let uid = num(u.get("id")).unwrap_or(0.0) as u32;
            let label = if units.len() > 1 { format!("AMS {}", uid + 1) } else { "AMS".into() };
            // Only newer firmware sends humidity in % (humidity_raw); "humidity" alone is a 1-5 level.
            let (temp, humidity) = (num(u.get("temp")).filter(|t| *t > 0.0), num(u.get("humidity_raw")).filter(|h| *h > 0.0));
            if temp.is_some() || humidity.is_some() {
                feeders.push(Feeder { unit: label.clone(), id: uid, temp, humidity, drying: None, can_dry: false });
            }
            for t in u.get("tray").and_then(Value::as_array).into_iter().flatten() {
                let tid = num(t.get("id")).unwrap_or(0.0) as u32;
                slots.push(tray_slot(uid * 4 + tid, t, label.clone()));
            }
        }
    }
    slots.sort_by_key(|s| s.index);
    let ext_index = slots.iter().map(|s| s.index + 1).max().unwrap_or(0);
    if let Some(vt) = g("vt_tray").filter(|v| v.is_object()) {
        slots.push(tray_slot(ext_index, vt, "External spool".into()));
    }
    let active_slot = match num(ams.and_then(|a| a.get("tray_now"))) {
        Some(n) if n == 254.0 && g("vt_tray").is_some() => Some(ext_index),
        Some(n) if (0.0..254.0).contains(&n) => Some(n as u32),
        _ => None,
    };
    let err = num(g("print_error")).unwrap_or(0.0) as u64;
    let hms: Vec<String> = g("hms")
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(|h| {
                    let attr = num(h.get("attr"))? as u64;
                    let code = num(h.get("code"))? as u64;
                    Some(format!("HMS_{:04X}_{:04X}_{:04X}_{:04X}", attr >> 16, attr & 0xFFFF, code >> 16, code & 0xFFFF))
                })
                .collect()
        })
        .unwrap_or_default();
    let message = if err != 0 {
        Some(format!("Printer error {:04X}_{:04X}", err >> 16, err & 0xFFFF))
    } else if !hms.is_empty() {
        Some(format!("Printer notice: {}", hms.join(", ")))
    } else {
        None
    };
    // Fan speeds come as 0-15 steps.
    let mut fans = Vec::new();
    for (k, id, name) in [("cooling_fan_speed", "part", "Part cooling"), ("big_fan1_speed", "aux", "Aux"), ("big_fan2_speed", "box", "Chamber"), ("heatbreak_fan_speed", "heatbreak", "Hotend")] {
        // Printers without an aux or chamber fan (A1) still send 0 for it.
        if let Some(v) = num(g(k)).filter(|v| *v > 0.0 || matches!(id, "part" | "heatbreak")) {
            fans.push(Fan { id: id.into(), name: name.into(), pct: (v / 15.0 * 100.0).clamp(0.0, 100.0).round(), settable: false });
        }
    }
    let light = g("lights_report").and_then(Value::as_array).and_then(|a| a.iter().find(|l| l.get("node").and_then(Value::as_str) == Some("chamber_light"))).and_then(|l| l.get("mode")).and_then(Value::as_str).map(|m| m == "on");
    Live {
        online: true,
        state: if state == "idle" && raw.is_empty() && p.is_null() { "offline".into() } else { state.into() },
        message,
        file: text(g("subtask_name")).or_else(|| text(g("gcode_file"))),
        progress: num(g("mc_percent")).map(|x| (x / 100.0).clamp(0.0, 1.0)),
        layer: num(g("layer_num")).map(|x| x as u32),
        layers: num(g("total_layer_num")).map(|x| x as u32).filter(|x| *x > 0),
        elapsed_s: None,
        remaining_s: num(g("mc_remaining_time")).map(|m| m * 60.0).filter(|_| state == "printing" || state == "paused"),
        used_mm: None,
        used_g: None,
        total_g: None,
        temps,
        slots,
        active_slot,
        camera: true,
        thumbnail: false,
        model: None,
        firmware: None,
        light,
        problem: None,
        job_id: None,
        last_job: None,
        control: None,
        fans,
        feeders,
        stage: num(g("stg_cur")).and_then(|n| bambu_stage(n as i64)).filter(|_| state == "printing" || state == "paused").map(str::to_string),
        options: Vec::new(),
    }
}

// ---- A watch: one connection kept while someone is looking ---------------------

#[derive(Default)]
struct Shared {
    report: Value,
    got: bool,
    problem: Option<String>,
    fingerprint: Option<String>,
    touched: Option<Instant>,
    stop: bool,
}

/// Keeps a printer's MQTT connection open in the background while it's being
/// read, and stops a while after the last read.
pub struct Watch {
    target: Target,
    shared: Arc<Mutex<Shared>>,
}

/// A watch stops this long after the last read.
const IDLE: Duration = Duration::from_secs(90);

impl Watch {
    pub fn start(target: Target) -> Watch {
        let shared = Arc::new(Mutex::new(Shared { touched: Some(Instant::now()), ..Default::default() }));
        let (t, sh) = (target.clone(), shared.clone());
        std::thread::spawn(move || run(t, sh));
        Watch { target, shared }
    }

    pub fn target(&self) -> &Target {
        &self.target
    }

    /// Still connected or trying (not given up for lack of readers).
    pub fn alive(&self) -> bool {
        !self.shared.lock().unwrap().stop
    }

    /// What's known now. Waits up to `wait` for the first report.
    pub fn live(&self, wait: Duration) -> Live {
        let until = Instant::now() + wait;
        loop {
            {
                let mut s = self.shared.lock().unwrap();
                s.touched = Some(Instant::now());
                if s.got {
                    return live_from(&s.report);
                }
                if let Some(p) = &s.problem {
                    return Live::offline(p.clone());
                }
            }
            if Instant::now() >= until {
                return Live::offline("Waiting for the printer's first report…");
            }
            std::thread::sleep(Duration::from_millis(100));
        }
    }

    /// The printer's certificate fingerprint, once connected.
    pub fn fingerprint(&self) -> Option<String> {
        self.shared.lock().unwrap().fingerprint.clone()
    }
}

impl Drop for Watch {
    fn drop(&mut self) {
        self.shared.lock().unwrap().stop = true;
    }
}

fn run(t: Target, sh: Arc<Mutex<Shared>>) {
    let mut backoff = Duration::from_secs(2);
    loop {
        if sh.lock().unwrap().stop {
            return;
        }
        match mqtt_open(&t, Duration::from_secs(5)) {
            Ok((mut s, fp)) => {
                {
                    let mut g = sh.lock().unwrap();
                    g.problem = None;
                    g.fingerprint = Some(fp);
                }
                backoff = Duration::from_secs(2);
                let mut last_ping = Instant::now();
                loop {
                    {
                        let mut g = sh.lock().unwrap();
                        if g.stop || g.touched.is_some_and(|x| x.elapsed() > IDLE) {
                            g.stop = true;
                            let _ = s.write_all(&[0xE0, 0]); // DISCONNECT
                            return;
                        }
                    }
                    if last_ping.elapsed() > Duration::from_secs(30) {
                        if s.write_all(&[0xC0, 0]).is_err() {
                            break;
                        }
                        last_ping = Instant::now();
                    }
                    match read_packet(&mut s) {
                        Ok((k, body)) => {
                            if let Some((_, payload)) = parse_publish(k, &body) {
                                if let Ok(v) = serde_json::from_slice::<Value>(payload) {
                                    if v.get("print").is_some() {
                                        let mut g = sh.lock().unwrap();
                                        merge(&mut g.report, &v);
                                        g.got = true;
                                    }
                                }
                            }
                        }
                        Err(e) if matches!(e.kind(), std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut) => continue,
                        Err(_) => break,
                    }
                }
                sh.lock().unwrap().problem = Some("Lost the connection to the printer; trying again…".into());
            }
            Err(e) => {
                let fatal = e.contains("access code") || e.contains("certificate");
                let mut g = sh.lock().unwrap();
                g.problem = Some(e);
                g.got = false;
                if fatal {
                    g.stop = true;
                    return;
                }
            }
        }
        std::thread::sleep(backoff);
        backoff = (backoff * 2).min(Duration::from_secs(30));
    }
}

/// Connects once and waits for the first full report: for trying settings before they're saved.
/// Returns what the printer says and its certificate fingerprint (to pin).
pub fn test(t: &Target) -> Result<(Live, String), String> {
    let (mut s, fp) = mqtt_open(t, Duration::from_secs(8))?;
    let until = Instant::now() + Duration::from_secs(10);
    let mut report = Value::Object(Map::new());
    while Instant::now() < until {
        match read_packet(&mut s) {
            Ok((k, body)) => {
                if let Some((_, payload)) = parse_publish(k, &body) {
                    if let Ok(v) = serde_json::from_slice::<Value>(payload) {
                        if v.get("print").is_some() {
                            merge(&mut report, &v);
                            // pushall's answer is the full one: it names the state.
                            if report.pointer("/print/gcode_state").is_some() {
                                let _ = s.write_all(&[0xE0, 0]);
                                return Ok((live_from(&report), fp));
                            }
                        }
                    }
                }
            }
            Err(_) => break,
        }
    }
    let _ = s.write_all(&[0xE0, 0]);
    Err("The printer accepted the access code but sent no status. Check the serial number (Settings › Device on the printer).".into())
}

// ---- Camera (A1 and P1 series: JPEG pictures on port 6000) ---------------------

fn camera_open(t: &Target) -> Result<Tls, String> {
    let (mut s, _) = connect(&t.host, CAMERA_PORT, t.pin.as_deref(), Duration::from_secs(10)).map_err(|e| {
        if e.contains("isn't answering") {
            "The camera isn't answering. On the printer, turn on LAN Only Liveview (Settings), or this model may stream another way.".to_string()
        } else {
            e
        }
    })?;
    let mut auth = Vec::with_capacity(80);
    auth.extend_from_slice(&0x40u32.to_le_bytes());
    auth.extend_from_slice(&0x3000u32.to_le_bytes());
    auth.extend_from_slice(&0u32.to_le_bytes());
    auth.extend_from_slice(&0u32.to_le_bytes());
    let mut field = |s: &str| {
        let mut b = [0u8; 32];
        let x = s.as_bytes();
        b[..x.len().min(32)].copy_from_slice(&x[..x.len().min(32)]);
        auth.extend_from_slice(&b);
    };
    field("bblp");
    field(t.code.trim());
    s.write_all(&auth).map_err(|_| "The camera closed the connection.".to_string())?;
    Ok(s)
}

/// Reads the next JPEG picture from the camera connection.
pub fn read_frame(r: &mut impl Read) -> std::io::Result<Vec<u8>> {
    let mut head = [0u8; 16];
    r.read_exact(&mut head)?;
    let size = u32::from_le_bytes([head[0], head[1], head[2], head[3]]) as usize;
    if size == 0 || size > 8 << 20 {
        return Err(std::io::Error::new(std::io::ErrorKind::InvalidData, "not a picture"));
    }
    let mut b = vec![0u8; size];
    r.read_exact(&mut b)?;
    if !b.starts_with(&[0xFF, 0xD8]) {
        return Err(std::io::Error::new(std::io::ErrorKind::InvalidData, "not a picture"));
    }
    Ok(b)
}

/// A camera picture right now, as a data URL.
pub fn snapshot(t: &Target) -> Result<String, String> {
    let mut s = camera_open(t)?;
    let b = read_frame(&mut s).map_err(|_| "The camera didn't send a picture. Check the access code, and that LAN Only Liveview is on.".to_string())?;
    Ok(format!("data:image/jpeg;base64,{}", base64::engine::general_purpose::STANDARD.encode(&b)))
}

/// The camera as a multipart MJPEG stream (what browsers show in an `<img>`).
pub struct Mjpeg {
    s: Tls,
    buf: Vec<u8>,
    at: usize,
}

pub const MJPEG_TYPE: &str = "multipart/x-mixed-replace; boundary=frame";

impl Read for Mjpeg {
    fn read(&mut self, out: &mut [u8]) -> std::io::Result<usize> {
        if self.at >= self.buf.len() {
            let jpg = read_frame(&mut self.s)?;
            self.buf.clear();
            self.buf.extend_from_slice(format!("--frame\r\nContent-Type: image/jpeg\r\nContent-Length: {}\r\n\r\n", jpg.len()).as_bytes());
            self.buf.extend_from_slice(&jpg);
            self.buf.extend_from_slice(b"\r\n");
            self.at = 0;
        }
        let n = out.len().min(self.buf.len() - self.at);
        out[..n].copy_from_slice(&self.buf[self.at..self.at + n]);
        self.at += n;
        Ok(n)
    }
}

pub fn open_stream(t: &Target) -> Result<(String, Box<dyn Read + Send>), String> {
    let s = camera_open(t)?;
    Ok((MJPEG_TYPE.to_string(), Box::new(Mjpeg { s, buf: Vec::new(), at: 0 })))
}

#[cfg(test)]
mod tests {
    use super::*;

    // A throwaway self-signed key made for these tests (X.509 v1, like Bambu's,
    // and the same key as v3), plus an RSA PKCS#1 SHA-256 signature of MSG.
    const MSG: &[u8] = b"spoolbook test message";

    #[test]
    fn reads_keys_from_v1_and_v3_certificates() {
        let v1 = include_bytes!("fixtures/test_cert_v1.der");
        let v3 = include_bytes!("fixtures/test_cert_v3.der");
        let k1 = cert_public_key(v1).expect("v1 key");
        assert_eq!(Some(k1), cert_public_key(v3));
        let sig = include_bytes!("fixtures/test_cert_sig.bin");
        let ok = ring::signature::UnparsedPublicKey::new(&ring::signature::RSA_PKCS1_2048_8192_SHA256, k1);
        assert!(ok.verify(MSG, sig).is_ok());
        assert!(ok.verify(b"something else", sig).is_err());
        assert!(cert_public_key(&v1[..40]).is_none());
    }

    #[test]
    fn packets_round_trip() {
        let c = connect_packet("spoolbook-1", "bblp", "12345678");
        assert_eq!(c[0], 0x10);
        assert_eq!(&c[2..8], b"\x00\x04MQTT");
        let p = publish_packet("device/X/report", b"{\"print\":{}}");
        let (k, body) = read_packet(&mut &p[..]).unwrap();
        let (topic, payload) = parse_publish(k, &body).unwrap();
        assert_eq!((topic.as_str(), payload), ("device/X/report", &b"{\"print\":{}}"[..]));
        // A long message uses a multi-byte length.
        let big = publish_packet("t", &vec![b'a'; 300]);
        assert_eq!(read_packet(&mut &big[..]).unwrap().1.len(), 3 + 300);
    }

    #[test]
    fn merges_partial_reports() {
        let mut r = json!({"print": {"gcode_state": "RUNNING", "mc_percent": 10, "ams": {"tray_now": "1"}}});
        merge(&mut r, &json!({"print": {"mc_percent": 12, "ams": {"ams": []}}}));
        assert_eq!(r["print"]["gcode_state"], "RUNNING");
        assert_eq!(r["print"]["mc_percent"], 12);
        assert_eq!(r["print"]["ams"]["tray_now"], "1");
    }

    #[test]
    fn reads_an_a1_report() {
        let v: Value = serde_json::from_str(include_str!("fixtures/bambu_a1_printing.json")).unwrap();
        let l = live_from(&v);
        assert_eq!(l.state, "printing");
        assert_eq!(l.file.as_deref(), Some("Benchy"));
        assert_eq!(l.progress, Some(0.42));
        assert_eq!((l.layer, l.layers), (Some(37), Some(120)));
        assert_eq!(l.remaining_s, Some(1500.0));
        assert_eq!(l.temps[0], Temp { name: "nozzle".into(), actual: 220.0, target: Some(220.0) });
        assert_eq!(l.temps[1].name, "bed");
        assert_eq!(l.slots.len(), 5);
        let s0 = &l.slots[0];
        assert_eq!((s0.status.as_str(), s0.material.as_deref(), s0.color.as_deref()), ("loaded", Some("PLA"), Some("#ff6a13")));
        assert_eq!(s0.remain_pct, Some(83.0));
        assert_eq!(s0.tag.as_deref(), Some("A1B2C3D4E5F60718293A4B5C6D7E8F90"));
        assert_eq!(s0.vendor.as_deref(), Some("Bambu Lab"));
        // A third-party spool: no tag, unknown amount left.
        assert_eq!((l.slots[1].tag.as_deref(), l.slots[1].remain_pct), (None, None));
        assert_eq!(l.slots[2].status, "empty");
        assert_eq!(l.slots[4].unit.as_deref(), Some("External spool"));
        assert_eq!(l.active_slot, Some(0));
        assert_eq!(l.light, Some(true));
        assert!(l.message.is_none());
    }
}
