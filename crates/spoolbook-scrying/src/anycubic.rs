//! Anycubic printers in LAN Mode (Kobra S1, S1 Max, Kobra X, Kobra 3 and 4
//! families): status, ACE slots, pause / resume / stop, the light, and
//! starting a print.
//!
//! With LAN Mode on (printer screen › Settings › Network › LAN Mode), the
//! printer runs its own MQTT broker. Port 18910 answers `/info` with a token;
//! a request signed with half of it returns the broker's login, encrypted
//! with the other half. The login changes when the printer restarts, so it is
//! only kept in memory. No Anycubic account or cloud service is involved.
//!
//! Protocol facts: the MIT-licensed `anycubic-lan` project's PROTOCOL.md
//! (Nino Bondonno, github.com/Nino6689/anycubic-lan), checked against Lundo's
//! Kobra S1 Max. This is SpoolBook's own code.
//!
//! Printing: the printer can't be handed a file over this link. Instead it is
//! given a plain-HTTP address on the local network to fetch the file from
//! (the computer running SpoolBook serves it once), plus which ACE slot feeds
//! each of the file's filaments.

use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use base64::Engine;
use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::pki_types::{CertificateDer, ServerName, UnixTime};
use rustls::{ClientConfig, ClientConnection, DigitallySignedStruct, SignatureScheme, StreamOwned};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

use crate::bambu::{client_id, connect_packet, parse_publish, publish_packet, subscribe_packet, Tls};
use crate::{split_host, Drying, Fan, Feeder, Job, JobOption, Live, Slot, Temp};

pub const INFO_PORT: u16 = 18910;
pub const BROKER_PORT: u16 = 9883;
const TOPIC: &str = "anycubic/anycubicCloud/v1";

// ---- Discovery and the signed handshake -------------------------------------

/// What `http://<printer>:18910/info` says. The token is a secret: never log it.
#[derive(Clone)]
pub struct Discovery {
    token: String,
    ctrl_url: String,
    pub model_id: String,
    /// `lan` when LAN Mode is on, `cloud` when it's off.
    pub ctrl_type: String,
    pub serial: Option<String>,
    pub name: Option<String>,
    pub model_name: Option<String>,
}

impl std::fmt::Debug for Discovery {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Discovery").field("model_id", &self.model_id).field("ctrl_type", &self.ctrl_type).field("model_name", &self.model_name).finish()
    }
}

fn agent() -> ureq::Agent {
    ureq::AgentBuilder::new().timeout_connect(Duration::from_millis(2500)).timeout(Duration::from_secs(10)).build()
}

/// Reads the printer's discovery document. `Ok` with `ctrl_type` "cloud" means LAN Mode is off.
pub fn discover(host: &str) -> Result<Discovery, String> {
    let (h, _) = split_host(host, INFO_PORT);
    let url = format!("http://{h}:{INFO_PORT}/info");
    let started = Instant::now();
    let body = agent().get(&url).call().map_err(|e| {
        if let Some(msg) = crate::net::ureq_connect_problem(&h, &e, started.elapsed()) {
            return msg;
        }
        match e {
            ureq::Error::Status(c, _) => format!("The printer answered {c} on port {INFO_PORT}: not an Anycubic printer in LAN Mode?"),
            _ => "The printer isn't answering on its LAN Mode port. Is it on, and is this the right address?".to_string(),
        }
    })?;
    let text = body.into_string().map_err(|e| e.to_string())?;
    parse_discovery(&serde_json::from_str(&text).map_err(|_| "The printer's answer wasn't readable (an older Anycubic model?).".to_string())?)
}

pub fn parse_discovery(v: &Value) -> Result<Discovery, String> {
    let s = |k: &str| v.get(k).and_then(Value::as_str).map(str::to_string).filter(|x| !x.is_empty());
    let ctrl_type = s("ctrlType").unwrap_or_default();
    let model_id = match v.get("modelId") {
        Some(Value::Number(n)) => n.to_string(),
        Some(Value::String(t)) if t.chars().all(|c| c.is_ascii_digit()) && !t.is_empty() => t.clone(),
        _ => String::new(),
    };
    let token = s("token").unwrap_or_default();
    let ctrl_url = s("ctrlInfoUrl").unwrap_or_default();
    if ctrl_type != "cloud" && (token.len() != 32 || !token.is_ascii() || ctrl_url.is_empty() || model_id.is_empty()) {
        return Err("This Anycubic printer doesn't offer LAN Mode the way SpoolBook knows (an older model?).".into());
    }
    Ok(Discovery { token, ctrl_url, model_id, ctrl_type, serial: s("cn"), name: s("deviceName"), model_name: s("modelName") })
}

fn md5_hex(s: &str) -> String {
    use md5::{Digest, Md5};
    Md5::digest(s.as_bytes()).iter().map(|b| format!("{b:02x}")).collect()
}

/// The control request's signature: md5(md5(first half of the token) + ts + nonce), lower-case hex.
pub fn sign(token: &str, ts: u128, nonce: &str) -> String {
    md5_hex(&format!("{}{ts}{nonce}", md5_hex(&token[..16])))
}

/// AES-128-CBC with PKCS#7: key = second half of the token, IV = `iv_source` cut or zero-padded to 16 bytes.
pub fn decrypt(info_b64: &str, iv_source: &str, token: &str) -> Result<Vec<u8>, String> {
    use aes::cipher::{block_padding::Pkcs7, BlockDecryptMut, KeyIvInit};
    let data = base64::engine::general_purpose::STANDARD.decode(info_b64.trim()).map_err(|_| "The printer's login answer wasn't readable.".to_string())?;
    let mut iv = [0u8; 16];
    for (i, b) in iv_source.as_bytes().iter().take(16).enumerate() {
        iv[i] = *b;
    }
    let key: [u8; 16] = token.as_bytes()[16..32].try_into().map_err(|_| "Bad token".to_string())?;
    cbc::Decryptor::<aes::Aes128>::new(&key.into(), &iv.into()).decrypt_padded_vec_mut::<Pkcs7>(&data).map_err(|_| "The printer's login answer couldn't be unlocked.".to_string())
}

fn random(n: usize, alphabet: &[u8]) -> String {
    let mut b = vec![0u8; n];
    ring::rand::SecureRandom::fill(&ring::rand::SystemRandom::new(), &mut b).ok();
    b.iter().map(|x| alphabet[*x as usize % alphabet.len()] as char).collect()
}

/// The broker login for one connection. Never stored or logged.
#[derive(Clone)]
pub struct Session {
    pub host: String,
    pub port: u16,
    user: String,
    pass: String,
    pub device_id: String,
    pub model_id: String,
}

impl std::fmt::Debug for Session {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Session").field("host", &self.host).field("port", &self.port).field("model_id", &self.model_id).finish()
    }
}

/// Discovery, then the signed request, then the decrypted broker login.
pub fn handshake(host: &str) -> Result<(Discovery, Session), String> {
    let d = discover(host)?;
    if d.ctrl_type == "cloud" {
        return Err("LAN Mode is off on this printer. Turn it on at the printer: Settings › Network › LAN Mode.".into());
    }
    let ts = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|t| t.as_millis()).unwrap_or(0);
    let nonce = random(6, b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789");
    let did = random(32, b"ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789");
    let sep = if d.ctrl_url.contains('?') { '&' } else { '?' };
    let url = format!("{}{sep}ts={ts}&nonce={nonce}&sign={}&did={did}", d.ctrl_url, sign(&d.token, ts, &nonce));
    let started = Instant::now();
    let text = agent()
        .post(&url)
        .call()
        .map_err(|e| crate::net::ureq_connect_problem(&url, &e, started.elapsed()).unwrap_or_else(|| "The printer didn't answer the LAN Mode login.".to_string()))?
        .into_string()
        .map_err(|e| e.to_string())?;
    let v: Value = serde_json::from_str(&text).map_err(|_| "The printer's login answer wasn't readable.".to_string())?;
    let session = parse_control(&v, &d, host)?;
    Ok((d, session))
}

pub fn parse_control(v: &Value, d: &Discovery, host: &str) -> Result<Session, String> {
    if v.get("code").and_then(Value::as_i64) != Some(200) {
        let msg = v.get("message").and_then(Value::as_str).unwrap_or("");
        return Err(format!("The printer refused the LAN Mode login ({}{}).", v.get("code").map(|c| c.to_string()).unwrap_or_default(), if msg.is_empty() { String::new() } else { format!(": {msg}") }));
    }
    let info = v.pointer("/data/info").and_then(Value::as_str).ok_or("The printer's login answer was incomplete.")?;
    let iv = v.pointer("/data/token").and_then(Value::as_str).ok_or("The printer's login answer was incomplete.")?;
    let plain = decrypt(info, iv, &d.token)?;
    let c: Value = serde_json::from_slice(&plain).map_err(|_| "The printer's login answer couldn't be unlocked.".to_string())?;
    let s = |k: &str| c.get(k).and_then(Value::as_str).map(str::to_string).filter(|x| !x.is_empty());
    let (Some(broker), Some(user), Some(pass), Some(device_id)) = (s("broker"), s("username"), s("password"), s("deviceId")) else {
        return Err("The printer's login answer was incomplete.".into());
    };
    if device_id.contains(['/', '+', '#', '\0']) {
        return Err("The printer's login answer was unusual; not connecting.".into());
    }
    let rest = broker.trim_start_matches("mqtts://").trim_start_matches("mqtt://");
    let (bh, bp) = split_host(rest, BROKER_PORT);
    let bh = if bh.is_empty() { split_host(host, BROKER_PORT).0 } else { bh };
    Ok(Session { host: bh, port: bp, user, pass, device_id, model_id: d.model_id.clone() })
}

// ---- TLS: the printer's broker has a self-signed certificate ------------------

/// The broker's certificate is self-signed for an address that varies per printer,
/// so there's nothing to check it against. The link is still encrypted, and it
/// only carries status and commands on the local network.
#[derive(Debug)]
struct AnyCert;

impl ServerCertVerifier for AnyCert {
    fn verify_server_cert(&self, _: &CertificateDer<'_>, _: &[CertificateDer<'_>], _: &ServerName<'_>, _: &[u8], _: UnixTime) -> Result<ServerCertVerified, rustls::Error> {
        Ok(ServerCertVerified::assertion())
    }
    fn verify_tls12_signature(&self, _: &[u8], _: &CertificateDer<'_>, _: &DigitallySignedStruct) -> Result<HandshakeSignatureValid, rustls::Error> {
        Ok(HandshakeSignatureValid::assertion())
    }
    fn verify_tls13_signature(&self, _: &[u8], _: &CertificateDer<'_>, _: &DigitallySignedStruct) -> Result<HandshakeSignatureValid, rustls::Error> {
        Ok(HandshakeSignatureValid::assertion())
    }
    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        rustls::crypto::ring::default_provider().signature_verification_algorithms.supported_schemes()
    }
}

fn tls(host: &str, port: u16) -> Result<Tls, String> {
    let addr = (host, port).to_socket_addrs().map_err(|_| "That address can't be found on the network.".to_string())?.next().ok_or("That address can't be found on the network.")?;
    let started = Instant::now();
    let tcp = TcpStream::connect_timeout(&addr, Duration::from_millis(2500))
        .map_err(|e| crate::net::connect_problem_for(addr.ip(), &e, started.elapsed(), "The printer's LAN Mode connection isn't answering."))?;
    tcp.set_read_timeout(Some(Duration::from_millis(150))).ok();
    tcp.set_write_timeout(Some(Duration::from_secs(5))).ok();
    let cfg = ClientConfig::builder_with_provider(Arc::new(rustls::crypto::ring::default_provider()))
        .with_safe_default_protocol_versions()
        .map_err(|e| e.to_string())?
        .dangerous()
        .with_custom_certificate_verifier(Arc::new(AnyCert))
        .with_no_client_auth();
    let name = ServerName::try_from(host.to_string()).map_err(|_| "That isn't a printer address.".to_string())?;
    let conn = ClientConnection::new(Arc::new(cfg), name).map_err(|e| e.to_string())?;
    let mut s = StreamOwned::new(conn, tcp);
    let until = Instant::now() + Duration::from_secs(8);
    while s.conn.is_handshaking() {
        match s.conn.complete_io(&mut s.sock) {
            Ok(_) => {}
            Err(e) if matches!(e.kind(), std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut) && Instant::now() < until => {}
            Err(e) => return Err(format!("The secure connection to the printer failed ({e}).")),
        }
    }
    Ok(s)
}

// ---- MQTT: packets read whole, even when a read times out halfway ------------

/// Collects bytes and hands out whole MQTT packets.
#[derive(Default)]
struct Packets {
    buf: Vec<u8>,
}

impl Packets {
    /// Reads what's there (waiting up to the socket's timeout) and returns the next whole packet, if any.
    fn next(&mut self, s: &mut impl Read) -> std::io::Result<Option<(u8, Vec<u8>)>> {
        if let Some(p) = self.take() {
            return Ok(Some(p));
        }
        let mut chunk = [0u8; 8192];
        match s.read(&mut chunk) {
            Ok(0) => Err(std::io::Error::new(std::io::ErrorKind::UnexpectedEof, "closed")),
            Ok(n) => {
                self.buf.extend_from_slice(&chunk[..n]);
                Ok(self.take())
            }
            Err(e) if matches!(e.kind(), std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut) => Ok(None),
            Err(e) => Err(e),
        }
    }

    fn take(&mut self) -> Option<(u8, Vec<u8>)> {
        let b = &self.buf;
        if b.len() < 2 {
            return None;
        }
        let (mut len, mut mul, mut i) = (0usize, 1usize, 1usize);
        loop {
            let x = *b.get(i)?;
            len += (x & 0x7F) as usize * mul;
            i += 1;
            if x & 0x80 == 0 {
                break;
            }
            mul *= 128;
            if i > 4 {
                self.buf.clear();
                return None;
            }
        }
        if b.len() < i + len {
            return None;
        }
        let first = b[0];
        let body = b[i..i + len].to_vec();
        self.buf.drain(..i + len);
        Some((first, body))
    }
}

/// The report kinds asked for, with the action each one answers to.
const QUERIES: [(&str, &str); 7] = [("info", "query"), ("tempature", "query"), ("multiColorBox", "getInfo"), ("print", "query"), ("light", "query"), ("peripherie", "query"), ("fan", "query")];

fn command_topic(s: &Session, kind: &str) -> String {
    format!("{TOPIC}/web/printer/{}/{}/{kind}", s.model_id, s.device_id)
}

fn open(s: &Session) -> Result<(Tls, Packets), String> {
    let mut t = tls(&s.host, s.port)?;
    let io = |_| "The printer closed the LAN Mode connection.".to_string();
    t.write_all(&connect_packet(&client_id(), &s.user, &s.pass)).map_err(io)?;
    let mut p = Packets::default();
    let until = Instant::now() + Duration::from_secs(10);
    loop {
        match p.next(&mut t).map_err(io)? {
            Some((k, b)) if k >> 4 == 2 && b.len() >= 2 => match b[1] {
                0 => break,
                4 | 5 => return Err("The printer refused SpoolBook's LAN Mode login; it may have just restarted. Trying again…".into()),
                n => return Err(format!("The printer refused the LAN Mode connection (code {n}).")),
            },
            _ if Instant::now() > until => return Err("The printer didn't answer in time.".into()),
            _ => {}
        }
    }
    t.write_all(&subscribe_packet(1, &format!("{TOPIC}/printer/public/{}/{}/#", s.model_id, s.device_id))).map_err(io)?;
    ask_all(&mut t, s).map_err(io)?;
    Ok((t, p))
}

fn ask_all(t: &mut Tls, s: &Session) -> std::io::Result<()> {
    for (kind, action) in QUERIES {
        t.write_all(&publish_packet(&command_topic(s, kind), json!({"type": kind, "action": action, "data": {}}).to_string().as_bytes()))?;
    }
    // What the current job runs with (Anycubic's slicer asks the same, about once a minute).
    t.write_all(&publish_packet(&command_topic(s, "print"), json!({"type": "print", "action": "getTaskSettings", "msgid": random(8, b"0123456789abcdef"), "data": {"taskid": "-1"}}).to_string().as_bytes()))?;
    t.flush()
}

// ---- A watch: one connection kept while someone is looking, which also sends commands ----

#[derive(Default)]
struct Shared {
    /// The latest `data` per report kind.
    reports: Map<String, Value>,
    got: bool,
    problem: Option<String>,
    touched: Option<Instant>,
    stop: bool,
    outbox: Vec<(String, Vec<u8>)>,
    /// Answers to commands, by msgid.
    answers: Vec<(String, Value)>,
    /// Answers to file listings and print starts that carry no msgid, newest last.
    events: Vec<(Instant, Value)>,
    /// When the last fan and light reports came.
    came: HashMap<String, Instant>,
    /// The number of the newest change per fan and for the light.
    newest: HashMap<String, u64>,
    session: Option<Session>,
    discovery: Option<Discovery>,
}

pub struct Watch {
    host: String,
    shared: Arc<Mutex<Shared>>,
}

const IDLE: Duration = Duration::from_secs(120);

impl Watch {
    pub fn start(host: &str) -> Watch {
        let shared = Arc::new(Mutex::new(Shared { touched: Some(Instant::now()), ..Default::default() }));
        let (h, sh) = (host.to_string(), shared.clone());
        std::thread::spawn(move || run(h, sh));
        Watch { host: host.to_string(), shared }
    }

    pub fn host(&self) -> &str {
        &self.host
    }

    pub fn alive(&self) -> bool {
        !self.shared.lock().unwrap().stop
    }

    /// Waits up to `wait` for the connection (and the first report).
    fn ready(&self, wait: Duration) -> Result<(), String> {
        let until = Instant::now() + wait;
        loop {
            {
                let mut s = self.shared.lock().unwrap();
                s.touched = Some(Instant::now());
                if s.got {
                    return Ok(());
                }
                if let Some(p) = &s.problem {
                    if s.stop || Instant::now() >= until {
                        return Err(p.clone());
                    }
                }
            }
            if Instant::now() >= until {
                return Err("Waiting for the printer's first report…".into());
            }
            std::thread::sleep(Duration::from_millis(100));
        }
    }

    pub fn live(&self, wait: Duration) -> Live {
        match self.ready(wait) {
            Ok(()) => live_from(&self.shared.lock().unwrap().reports),
            Err(e) => Live::offline(e),
        }
    }

    /// The printer's name and model as it reports them.
    pub fn identity(&self) -> Option<(Option<String>, Option<String>)> {
        self.shared.lock().unwrap().discovery.as_ref().map(|d| (d.name.clone(), d.model_name.clone()))
    }

    /// The current job's task id ("-1" for prints started over LAN).
    pub fn task_id(&self) -> String {
        let s = self.shared.lock().unwrap();
        s.reports.get("info").and_then(|i| i.pointer("/project/task_id")).map(|t| match t {
            Value::String(x) => x.clone(),
            other => other.to_string(),
        }).unwrap_or_else(|| "-1".into())
    }

    /// Sends a command and waits for the printer's answer to it. Returns the answer's `data`
    /// (or an error with the printer's own message when it refuses).
    pub fn command(&self, kind: &str, action: &str, data: Value, wait: Duration) -> Result<Value, String> {
        self.ready(Duration::from_secs(8))?;
        let msgid = new_msgid();
        let sent = Instant::now();
        {
            let mut s = self.shared.lock().unwrap();
            let topic = command_topic(s.session.as_ref().ok_or("Not connected to the printer.")?, kind);
            s.outbox.push((topic, envelope(kind, action, &msgid, data)));
        }
        let until = sent + wait;
        loop {
            {
                let mut s = self.shared.lock().unwrap();
                s.touched = Some(Instant::now());
                let found = s.answers.iter().position(|(id, _)| *id == msgid).map(|i| s.answers.remove(i).1)
                    // Print starts are answered as print reports without our msgid.
                    .or_else(|| (kind == "print" && action == "start").then(|| s.events.iter().rev().find(|(t, v)| *t >= sent && v.get("type").and_then(Value::as_str) == Some("print") && v.get("action").and_then(Value::as_str) == Some("start")).map(|(_, v)| v.clone())).flatten())
                    .or_else(|| (kind == "file").then(|| s.events.iter().rev().find(|(t, v)| *t >= sent && v.get("type").and_then(Value::as_str) == Some("file")).map(|(_, v)| v.clone())).flatten());
                if let Some(v) = found {
                    accepted(&v)?;
                    return Ok(v.get("data").cloned().unwrap_or(Value::Null));
                }
            }
            if Instant::now() >= until {
                return Err("The printer didn't answer the command in time.".into());
            }
            std::thread::sleep(Duration::from_millis(100));
        }
    }

    /// Changes a fan or the light. A Kobra S1 Max often makes the change without answering,
    /// so a new report that shows it counts as well as an answer does. `what` names the thing
    /// changed: when a newer change to it is sent, the older one ends without an error.
    fn change(&self, kind: &str, action: &str, what: &str, data: Value, wait: Duration, shows: impl Fn(&Value) -> bool) -> Result<(), String> {
        self.ready(Duration::from_secs(8))?;
        let msgid = new_msgid();
        let sent = Instant::now();
        let mine = {
            let mut s = self.shared.lock().unwrap();
            let topic = command_topic(s.session.as_ref().ok_or("Not connected to the printer.")?, kind);
            s.outbox.push((topic, envelope(kind, action, &msgid, data)));
            let n = s.newest.entry(what.to_string()).or_default();
            *n += 1;
            *n
        };
        let mut next_ask = sent + Duration::from_millis(400);
        loop {
            {
                let mut s = self.shared.lock().unwrap();
                s.touched = Some(Instant::now());
                if let Some(i) = s.answers.iter().position(|(id, _)| *id == msgid) {
                    return accepted(&s.answers.remove(i).1);
                }
                if s.newest.get(what) != Some(&mine) {
                    return Ok(());
                }
                if s.came.get(kind).is_some_and(|t| *t >= sent) && s.reports.get(kind).is_some_and(&shows) {
                    return Ok(());
                }
                if Instant::now() >= next_ask {
                    if let Some(topic) = s.session.as_ref().map(|x| command_topic(x, kind)) {
                        s.outbox.push((topic, json!({"type": kind, "action": "query", "data": {}}).to_string().into_bytes()));
                    }
                    next_ask = Instant::now() + Duration::from_secs(1);
                }
            }
            if sent.elapsed() >= wait {
                return Err("The printer didn't confirm the change. Check it on the printer.".into());
            }
            std::thread::sleep(Duration::from_millis(100));
        }
    }
}

fn new_msgid() -> String {
    const HEX: &[u8] = b"0123456789abcdef";
    random(8, HEX) + "-" + &random(4, HEX) + "-4" + &random(3, HEX) + "-a" + &random(3, HEX) + "-" + &random(12, HEX)
}

fn envelope(kind: &str, action: &str, msgid: &str, data: Value) -> Vec<u8> {
    let ts = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|t| t.as_millis() as u64).unwrap_or(0);
    json!({"type": kind, "action": action, "timestamp": ts, "msgid": msgid, "data": data}).to_string().into_bytes()
}

/// The printer's own words when its answer is a refusal.
fn accepted(answer: &Value) -> Result<(), String> {
    let code = answer.get("code").and_then(Value::as_i64).unwrap_or(200);
    if code != 200 || answer.get("state").and_then(Value::as_str) == Some("failed") {
        let msg = answer.get("msg").and_then(Value::as_str).filter(|m| !m.is_empty()).unwrap_or("refused");
        return Err(format!("The printer said no: {msg} (code {code})."));
    }
    Ok(())
}

impl Drop for Watch {
    fn drop(&mut self) {
        self.shared.lock().unwrap().stop = true;
    }
}

fn run(host: String, sh: Arc<Mutex<Shared>>) {
    let mut backoff = Duration::from_secs(2);
    loop {
        if sh.lock().unwrap().stop {
            return;
        }
        let opened = handshake(&host).and_then(|(d, s)| open(&s).map(|c| (d, s, c)));
        match opened {
            Ok((d, session, (mut t, mut p))) => {
                {
                    let mut g = sh.lock().unwrap();
                    g.problem = None;
                    g.session = Some(session.clone());
                    g.discovery = Some(d);
                }
                backoff = Duration::from_secs(2);
                let (mut last_ping, mut last_ask) = (Instant::now(), Instant::now());
                loop {
                    let out = {
                        let mut g = sh.lock().unwrap();
                        if g.stop || g.touched.is_some_and(|x| x.elapsed() > IDLE) {
                            g.stop = true;
                            let _ = t.write_all(&[0xE0, 0]);
                            return;
                        }
                        std::mem::take(&mut g.outbox)
                    };
                    let mut broken = false;
                    if !out.is_empty() {
                        for (topic, payload) in out {
                            broken |= t.write_all(&publish_packet(&topic, &payload)).is_err();
                        }
                        broken |= t.flush().is_err();
                    }
                    if last_ask.elapsed() > Duration::from_secs(10) {
                        broken |= ask_all(&mut t, &session).is_err();
                        last_ask = Instant::now();
                    }
                    if last_ping.elapsed() > Duration::from_secs(30) {
                        broken |= t.write_all(&[0xC0, 0]).is_err();
                        broken |= t.flush().is_err();
                        last_ping = Instant::now();
                    }
                    if broken {
                        break;
                    }
                    match p.next(&mut t) {
                        Ok(Some((k, body))) => {
                            if let Some((_, payload)) = parse_publish(k, &body) {
                                if let Ok(v) = serde_json::from_slice::<Value>(payload) {
                                    take_report(&mut sh.lock().unwrap(), v);
                                }
                            }
                        }
                        Ok(None) => {}
                        Err(_) => break,
                    }
                }
                let mut g = sh.lock().unwrap();
                g.problem = Some("Lost the LAN Mode connection to the printer; trying again…".into());
                g.got = false;
                g.session = None;
            }
            Err(e) => {
                let fatal = e.contains("LAN Mode is off") || e.contains("older model");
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

fn take_report(g: &mut Shared, v: Value) {
    let kind = v.get("type").and_then(Value::as_str).unwrap_or("").to_string();
    if kind.is_empty() {
        return;
    }
    let msgid = v.get("msgid").and_then(Value::as_str).unwrap_or("").to_string();
    let action = v.get("action").and_then(Value::as_str).unwrap_or("");
    if !msgid.is_empty() && !matches!(action, "report" | "query" | "getInfo") {
        g.answers.push((msgid, v.clone()));
        if g.answers.len() > 50 {
            g.answers.remove(0);
        }
    }
    if kind == "file" || (kind == "print" && action == "start") {
        g.events.push((Instant::now(), v.clone()));
        if g.events.len() > 30 {
            g.events.remove(0);
        }
    }
    // The job's stage comes as the `state` of print reports ("auto_leveling", "printing").
    if kind == "print" && matches!(action, "start" | "update" | "report") {
        if let Some(st) = v.get("state").and_then(Value::as_str).filter(|s| !matches!(*s, "done" | "success" | "failed" | "")) {
            g.reports.insert("stage".into(), json!(st));
        }
    }
    let Some(data) = v.get("data").filter(|d| d.is_object()) else { return };
    // What the printer took for the job it just started: bed leveling, flow, timelapse, AI.
    if kind == "print" && action == "getTaskSettings" {
        g.reports.insert("task_settings".into(), data.clone());
        return;
    }
    if kind == "buried" && action == "PrintStart" {
        g.reports.insert("print_start".into(), data.clone());
        return;
    }
    match kind.as_str() {
        "info" => {
            g.reports.insert("info".into(), data.clone());
            g.got = true;
        }
        "light" => {
            // A query answers with a list, a change with one light.
            let one = data.get("lights").and_then(Value::as_array).and_then(|a| a.iter().find(|l| l.get("type").and_then(Value::as_i64) == Some(2)).or(a.first())).cloned().unwrap_or_else(|| data.clone());
            g.reports.insert("light".into(), one);
            g.came.insert(kind, Instant::now());
        }
        "print" => {
            // Keeps the job's settings and last answer; the job itself comes in `info`.
            g.reports.insert("print".into(), data.clone());
        }
        "tempature" | "multiColorBox" | "peripherie" | "extfilbox" | "fan" => {
            g.reports.insert(kind.clone(), data.clone());
            g.came.insert(kind, Instant::now());
        }
        _ => {}
    }
}

// ---- Reports → Live ------------------------------------------------------------

fn num(v: Option<&Value>) -> Option<f64> {
    match v? {
        Value::Number(n) => n.as_f64(),
        Value::String(s) => s.trim().parse().ok(),
        _ => None,
    }
}

fn rgb(v: Option<&Value>) -> Option<String> {
    let a = v?.as_array()?;
    if a.len() < 3 {
        return None;
    }
    let c: Vec<u8> = a.iter().take(3).map(|x| x.as_f64().unwrap_or(0.0).clamp(0.0, 255.0) as u8).collect();
    Some(format!("#{:02x}{:02x}{:02x}", c[0], c[1], c[2]))
}

/// The file name without folders and the printer's temp prefixes.
fn base_name(f: &str) -> String {
    f.rsplit('/').next().unwrap_or(f).to_string()
}

pub fn live_from(r: &Map<String, Value>) -> Live {
    let info = r.get("info").cloned().unwrap_or(Value::Null);
    let project = info.get("project").filter(|p| p.is_object());
    let p = |k: &str| project.and_then(|x| x.get(k));
    let status = num(p("print_status")).map(|x| x as i64);
    let pstate = p("state").and_then(Value::as_str).unwrap_or("");
    let paused = num(p("pause")).unwrap_or(0.0) > 0.0 || pstate.starts_with("paus");
    let state = if project.is_none() {
        match info.get("state").and_then(Value::as_str) {
            Some("busy") => "printing",
            _ => "idle",
        }
    } else if paused {
        "paused"
    } else {
        match status {
            Some(2) => "complete",
            Some(3) => "cancelled",
            _ if pstate == "finished" => "complete",
            _ if pstate.starts_with("stop") => "cancelled",
            _ => "printing",
        }
    };
    // Before the first layer the printer sends the new job with figures that aren't its own
    // (seen on a Kobra S1 Max: 100 %, 0 min left and 1266 min printing through leveling and the vibration check).
    // Heating up, the time left is right already; the time printing stays wrong into the first layer.
    let no_layer = num(p("curr_layer")).unwrap_or(0.0) <= 0.0;
    let preparing = state == "printing" && (matches!(status, Some(4 | 5 | 6 | 9 | 10)) || is_preparing(pstate));
    let left_over = state != "complete" && no_layer && num(p("progress")).is_some_and(|x| x >= 100.0);
    let unstarted = preparing || left_over;
    // The stage: the job's own state, else the last print report's.
    let raw_stage = Some(pstate).filter(|s| !s.is_empty()).or_else(|| r.get("stage").and_then(Value::as_str).filter(|_| project.is_some()));
    let stage = if project.is_none() { None } else { raw_stage.map(stage_label) };
    let options = if project.is_some() { print_options(r.get("task_settings"), r.get("print_start")) } else { Vec::new() };
    let message = match (status, pstate) {
        (Some(4), _) | (_, "downloading") => Some("Fetching the file…".to_string()),
        (Some(5), _) | (_, "checking") => Some("Checking the file…".to_string()),
        (Some(6), _) | (_, "preheating") => Some("Heating up…".to_string()),
        (Some(9), _) | (_, "auto_leveling") => Some("Levelling the bed…".to_string()),
        (Some(10), _) | (_, "vibrating") => Some("Checking for vibration…".to_string()),
        _ => None,
    };
    let t = |k: &str| r.get("tempature").and_then(|x| x.get(k)).or_else(|| info.pointer(&format!("/temp/{k}")));
    let mut temps = Vec::new();
    if let Some(a) = num(t("curr_nozzle_temp")) {
        temps.push(Temp { name: "nozzle".into(), actual: a, target: num(t("target_nozzle_temp")).filter(|x| *x > 0.0) });
    }
    if let Some(a) = num(t("curr_hotbed_temp")) {
        temps.push(Temp { name: "bed".into(), actual: a, target: num(t("target_hotbed_temp")).filter(|x| *x > 0.0) });
    }
    if let Some(a) = num(t("curr_chamber_temp")).filter(|a| *a > 0.0) {
        temps.push(Temp { name: "chamber".into(), actual: a, target: num(t("target_chamber_temp")).filter(|x| *x > 0.0) });
    }
    let (slots, active_slot) = ace_slots(r.get("multiColorBox"));
    let feeders = ace_feeders(r.get("multiColorBox"));
    // Fans: the fan report, else the figures in `info`.
    let f = |k: &str| num(r.get("fan").and_then(|x| x.get(k))).or_else(|| num(info.get(k)));
    let mut fans = Vec::new();
    for (k, id, name, settable) in [("fan_speed_pct", "part", "Part cooling", true), ("aux_fan_speed_pct", "aux", "Aux", true), ("box_fan_level", "box", "Chamber", true)] {
        if let Some(v) = f(k) {
            fans.push(Fan { id: id.into(), name: name.into(), pct: v.clamp(0.0, 100.0), settable });
        }
    }
    let last = info.get("last_project").filter(|l| l.is_object()).map(|l| Job {
        id: l.get("task_id").map(|t| t.to_string().trim_matches('"').to_string()).unwrap_or_default(),
        file: base_name(l.get("display_filename").or(l.get("filename")).and_then(Value::as_str).unwrap_or("")),
        status: match (num(l.get("print_status")).map(|x| x as i64), l.get("state").and_then(Value::as_str).unwrap_or("")) {
            (Some(2), _) | (_, "finished") => "completed".into(),
            (Some(3), _) => "cancelled".into(),
            (_, s) if s.starts_with("stop") => "cancelled".into(),
            (_, s) => s.to_string(),
        },
        start: None,
        end: None,
        print_s: num(l.get("print_time")).map(|m| m * 60.0),
        used_mm: num(l.get("supplies_usage")),
        used_g: None,
    });
    Live {
        online: true,
        state: state.into(),
        message,
        file: p("display_filename").or(p("filename")).and_then(Value::as_str).filter(|f| !f.is_empty()).map(base_name),
        progress: if unstarted { Some(0.0) } else { num(p("progress")).map(|x| (x / 100.0).clamp(0.0, 1.0)) },
        // 0, not unknown: a per-layer timelapse waits for the first layer.
        layer: num(p("curr_layer")).map(|x| if unstarted { 0 } else { x as u32 }),
        layers: num(p("total_layers")).map(|x| x as u32).filter(|x| *x > 0),
        elapsed_s: num(p("print_time")).map(|m| m * 60.0).filter(|_| !unstarted && !(no_layer && state != "complete")),
        remaining_s: num(p("remain_time")).map(|m| m * 60.0).filter(|s| !unstarted || (!left_over && *s > 0.0)),
        used_mm: num(p("supplies_usage")).filter(|_| !unstarted),
        used_g: None,
        total_g: None,
        temps,
        slots,
        active_slot,
        camera: false,
        thumbnail: false,
        model: info.get("model").or(info.get("printerName")).and_then(Value::as_str).map(str::to_string),
        firmware: info.get("version").and_then(Value::as_str).map(str::to_string),
        light: r.get("light").and_then(|l| num(l.get("status"))).map(|s| s > 0.0),
        problem: None,
        job_id: p("task_id").map(|t| t.to_string().trim_matches('"').to_string()),
        last_job: last,
        control: Some("anycubic".into()),
        fans,
        feeders,
        stage,
        options,
        toolhead_pos: None,
        stage_idle: None,
    }
}

/// The job's states before it starts printing. (Flow calibration comes after the first lines,
/// with figures that are the job's own.)
fn is_preparing(state: &str) -> bool {
    matches!(state, "downloading" | "checking" | "preheating" | "heating" | "auto_leveling" | "leveling" | "vibration_compensation" | "resonance" | "vibrating")
}

/// The printer's word for a stage, in plain words. Unknown ones are tidied up as they are.
pub fn stage_label(raw: &str) -> String {
    match raw {
        "downloading" => "Fetching the file".into(),
        "checking" => "Checking the file".into(),
        "preheating" | "heating" => "Heating up".into(),
        "auto_leveling" | "leveling" => "Bed leveling".into(),
        "flow_calibration" | "flow_calibrating" => "Flow calibration".into(),
        "vibration_compensation" | "resonance" | "vibrating" => "Resonance compensation".into(),
        "printing" => "Printing".into(),
        "paused" | "pausing" => "Paused".into(),
        "resuming" => "Resuming".into(),
        "stoping" | "stopping" => "Stopping".into(),
        "stoped" | "stopped" => "Stopped".into(),
        "finished" => "Finished".into(),
        other => {
            let t = other.replace('_', " ");
            let mut c = t.chars();
            c.next().map(|f| f.to_uppercase().collect::<String>() + c.as_str()).unwrap_or_default()
        }
    }
}

/// The options the printer says the job runs with: its answer to getTaskSettings where it
/// gives one (the same names Anycubic's slicer sends), else what it reported when the job started.
fn print_options(settings: Option<&Value>, started: Option<&Value>) -> Vec<JobOption> {
    let on = |v: &Value| match v {
        Value::Bool(b) => Some(*b),
        Value::Number(n) => n.as_f64().map(|x| x > 0.0),
        Value::Object(o) => o.get("status").and_then(Value::as_f64).map(|x| x > 0.0),
        _ => None,
    };
    let mut out = Vec::new();
    if let Some(t) = settings.map(|s| s.get("task_settings").unwrap_or(s)) {
        for (keys, name) in [
            (&["auto_leveling"][..], "Bed leveling"),
            (&["vibration_compensation"][..], "Resonance compensation"),
            (&["flow_calibration"][..], "Flow calibration"),
            (&["timelapse", "camera_timelapse"][..], "Timelapse"),
            (&["ai_settings", "ai_detect"][..], "AI failure detection"),
        ] {
            if let Some(v) = keys.iter().find_map(|k| t.get(*k)).and_then(on) {
                out.push(JobOption { name: name.into(), on: v });
            }
        }
    }
    if out.is_empty() {
        if let Some(v) = started {
            for (k, name) in [("bed_leveling", "Bed leveling"), ("flow_calibration", "Flow calibration"), ("time_lapse", "Timelapse"), ("spaghetti_detection", "AI failure detection")] {
                if let Some(b) = v.get(k).and_then(on) {
                    out.push(JobOption { name: name.into(), on: b });
                }
            }
        }
    }
    out
}

/// The ACE units' own readings: box temperature, humidity (some units read 0: no sensor),
/// and the dryer.
pub fn ace_feeders(m: Option<&Value>) -> Vec<Feeder> {
    let boxes = m.and_then(|m| m.get("multi_color_box")).and_then(Value::as_array).cloned().unwrap_or_default();
    boxes
        .iter()
        .map(|b| {
            let id = num(b.get("id")).unwrap_or(0.0).max(0.0) as u32;
            let d = b.get("drying_status");
            let on = num(d.and_then(|d| d.get("status"))).unwrap_or(0.0) > 0.0;
            Feeder {
                unit: if boxes.len() > 1 { format!("ACE {}", id + 1) } else { "ACE".into() },
                id,
                temp: num(b.get("temp")).filter(|t| *t > 0.0),
                humidity: num(b.get("humidity")).filter(|h| *h > 0.0),
                drying: on.then(|| Drying {
                    target: num(d.and_then(|d| d.get("target_temp"))).filter(|t| *t > 0.0),
                    remain_min: num(d.and_then(|d| d.get("remain_time"))).filter(|t| *t > 0.0),
                }),
                can_dry: true,
            }
        })
        .collect()
}

/// Sets one fan: `part`, `aux` or `box` (the chamber fan), 0 to 100 %.
pub fn set_fan(w: &Watch, fan: &str, pct: u32) -> Result<(), String> {
    let asked = fan_data(fan, pct)?;
    w.change("fan", "setSpeed", &format!("fan {fan}"), asked.clone(), Duration::from_secs(10), |r| fan_matches(r, &asked))
}

/// Whether the printer's fan report has the speed that was asked for.
fn fan_matches(report: &Value, asked: &Value) -> bool {
    asked.as_object().is_some_and(|a| {
        a.iter().all(|(k, v)| matches!((num(report.get(k)), num(Some(v))), (Some(is), Some(want)) if (is - want).abs() <= 1.0))
    })
}

/// What `fan/setSpeed` carries: exactly one fan per message.
fn fan_data(fan: &str, pct: u32) -> Result<Value, String> {
    let key = match fan {
        "part" => "fan_speed_pct",
        "aux" => "aux_fan_speed_pct",
        "box" => "box_fan_level",
        _ => return Err("SpoolBook can't set that fan on this printer.".into()),
    };
    Ok(json!({ key: pct.min(100) }))
}

/// ACE slots: 4 per box, numbered across boxes from 0.
pub fn ace_slots(m: Option<&Value>) -> (Vec<Slot>, Option<u32>) {
    let mut slots = Vec::new();
    let mut active = None;
    // Slots in state 5. Every loaded slot can read 5 while idle, so only a lone one says which feeds.
    let mut ready = Vec::new();
    let boxes = m.and_then(|m| m.get("multi_color_box")).and_then(Value::as_array).cloned().unwrap_or_default();
    for b in &boxes {
        let id = num(b.get("id")).unwrap_or(0.0).max(0.0) as u32;
        let unit = if boxes.len() > 1 { format!("ACE {}", id + 1) } else { "ACE".into() };
        if let Some(l) = num(b.get("loaded_slot")).filter(|l| *l >= 0.0) {
            active = Some(id * 4 + l as u32);
        }
        for s in b.get("slots").and_then(Value::as_array).into_iter().flatten() {
            let i = num(s.get("index")).unwrap_or(0.0).max(0.0) as u32;
            let empty = num(s.get("edit_status")) == Some(2.0);
            if num(s.get("status")) == Some(5.0) {
                ready.push(id * 4 + i);
            }
            let material = s.get("type").and_then(Value::as_str).map(str::to_string).filter(|t| !t.is_empty() && !empty);
            slots.push(Slot {
                index: id * 4 + i,
                status: if empty { "empty".into() } else { "loaded".into() },
                material,
                color: if empty { None } else { rgb(s.get("color")) },
                unit: Some(unit.clone()),
                tag: s.get("sku").and_then(Value::as_str).filter(|x| !x.is_empty()).map(str::to_string),
                // The ACE's estimate of what's left, only for spools it read the tag of (hand-entered say 0).
                remain_pct: num(s.get("consumables_percent")).filter(|p| !empty && *p > 0.0 && num(s.get("edit_status")) == Some(0.0)),
                ..Default::default()
            });
        }
    }
    slots.sort_by_key(|s| s.index);
    if active.is_none() && ready.len() == 1 {
        active = Some(ready[0]);
    }
    (slots, active)
}

/// Tries a printer's address: whether it's an Anycubic printer and LAN Mode is on.
pub fn test(host: &str) -> Result<Live, String> {
    let w = Watch::start(host);
    let live = w.live(Duration::from_secs(15));
    if !live.online {
        return Err(live.problem.unwrap_or_else(|| "No answer.".into()));
    }
    Ok(live)
}

/// Hides what's secret in a message before it's shown: signed upload addresses,
/// tokens, logins.
pub fn redact(v: &mut Value) {
    match v {
        Value::Object(m) => {
            for (k, x) in m.iter_mut() {
                let lk = k.to_ascii_lowercase();
                if matches!(lk.as_str(), "token" | "password" | "username" | "cn" | "usn" | "fileuploadurl" | "file_key" | "sign") {
                    if x.is_string() && !x.as_str().unwrap_or("").is_empty() {
                        *x = Value::String("(hidden)".into());
                    }
                } else if lk == "url" {
                    if let Some(u) = x.as_str() {
                        *x = Value::String(u.split('?').next().unwrap_or("").to_string() + if u.contains('?') { "?(hidden)" } else { "" });
                    }
                } else {
                    redact(x);
                }
            }
        }
        Value::Array(a) => a.iter_mut().for_each(redact),
        _ => {}
    }
}

/// Watches what's said to and by a printer for a while (commands from the
/// vendor's slicer included, where the printer's broker shares them), and hands
/// each message over with secrets hidden. For learning which options a slicer
/// sends; nothing is sent to the printer but the usual status questions.
pub fn listen(host: &str, secs: u64, mut each: impl FnMut(&str, &Value)) -> Result<(), String> {
    let (_, s) = handshake(host)?;
    let (mut t, mut p) = open(&s)?;
    let io = |_| "The printer closed the LAN Mode connection.".to_string();
    t.write_all(&subscribe_packet(2, &format!("{TOPIC}/web/printer/{}/{}/#", s.model_id, s.device_id))).map_err(io)?;
    t.write_all(&subscribe_packet(3, &format!("{TOPIC}/slicer/printer/{}/{}/#", s.model_id, s.device_id))).map_err(io)?;
    let until = Instant::now() + Duration::from_secs(secs);
    let mut ping = Instant::now();
    while Instant::now() < until {
        if ping.elapsed() > Duration::from_secs(30) {
            t.write_all(&[0xC0, 0]).map_err(io)?;
            ping = Instant::now();
        }
        if let Some((k, body)) = p.next(&mut t).map_err(io)? {
            if let Some((topic, payload)) = parse_publish(k, &body) {
                let mut v = serde_json::from_slice::<Value>(payload).unwrap_or_else(|_| Value::String(String::from_utf8_lossy(payload).into_owned()));
                redact(&mut v);
                let short = topic.replace(&s.device_id, "<device>");
                each(&short, &v);
            }
        }
    }
    let _ = t.write_all(&[0xE0, 0]);
    Ok(())
}

// ---- Commands ------------------------------------------------------------------

/// Pause, resume or stop the current job.
pub fn job(w: &Watch, action: &str) -> Result<(), String> {
    if !matches!(action, "pause" | "resume" | "stop") {
        return Err("Unknown job command.".into());
    }
    w.command("print", action, json!({"taskid": w.task_id()}), Duration::from_secs(15)).map(|_| ())
}

pub fn set_light(w: &Watch, on: bool) -> Result<bool, String> {
    let was_printing = {
        let l = w.live(Duration::ZERO);
        l.online && (l.state == "printing" || l.state == "paused")
    };
    let data = json!({"type": 2, "status": if on { 1 } else { 0 }, "brightness": if on { 100 } else { 0 }});
    match w.change("light", "control", "light", data, Duration::from_secs(6), |r| num(r.get("status")).map(|s| s > 0.0) == Some(on)) {
        Ok(()) => Ok(on),
        Err(e) if was_printing && e.contains("said no") => {
            Err("This printer doesn't allow light changes while printing".into())
        }
        Err(e) => Err(e),
    }
}

/// Starts (or with `on` false, stops) an ACE unit's dryer: `box_id` from 0, temperature °C, minutes.
pub fn dry(w: &Watch, box_id: u32, on: bool, temp: u32, minutes: u32) -> Result<(), String> {
    let status = json!({"status": if on { 1 } else { 0 }, "target_temp": if on { temp } else { 0 }, "duration": if on { minutes } else { 0 }, "remain_time": null});
    w.command("multiColorBox", "setDry", json!({"multi_color_box": [{"id": box_id, "drying_status": status}]}), Duration::from_secs(15)).map(|_| ())
}

/// Which ACE slot feeds one of the file's filaments.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct SlotMap {
    /// The file's filament, from 0.
    pub paint_index: u32,
    /// The ACE slot, from 0 (4 per box).
    pub slot: u32,
    /// `#rrggbb` of the file's filament and of the slot.
    pub paint_color: String,
    pub slot_color: String,
    pub material: String,
}

fn rgb_of(hex: &str) -> Value {
    let h = hex.trim_start_matches('#');
    let p = |i: usize| u8::from_str_radix(h.get(i..i + 2).unwrap_or("00"), 16).unwrap_or(0);
    json!([p(0), p(2), p(4)])
}

/// Print options from the slicer's Start print dialog. The three calibration choices are
/// left out of the message when `None`, so the printer keeps its own default.
#[derive(Debug, Clone, Copy, Default, Deserialize)]
pub struct StartOptions {
    #[serde(default)]
    pub timelapse: bool,
    #[serde(default)]
    pub ai_detect: bool,
    /// Bed leveling before the print.
    #[serde(default)]
    pub auto_leveling: Option<bool>,
    /// Resonance (vibration) compensation.
    #[serde(default)]
    pub vibration_compensation: Option<bool>,
    #[serde(default)]
    pub flow_calibration: Option<bool>,
}

impl StartOptions {
    fn task_settings(&self) -> Value {
        let b = |v: bool| if v { 1 } else { 0 };
        let mut t = json!({"ai_detect": b(self.ai_detect), "camera_timelapse": b(self.timelapse)});
        for (k, v) in [("auto_leveling", self.auto_leveling), ("vibration_compensation", self.vibration_compensation), ("flow_calibration", self.flow_calibration)] {
            if let Some(v) = v {
                t[k] = json!(b(v));
            }
        }
        t
    }

    fn has_calibration(&self) -> bool {
        self.auto_leveling.is_some() || self.vibration_compensation.is_some() || self.flow_calibration.is_some()
    }

    fn without_calibration(self) -> Self {
        StartOptions { auto_leveling: None, vibration_compensation: None, flow_calibration: None, ..self }
    }
}

/// The `print` / `start` message that has the printer fetch the file from `url` and print it.
/// Key names follow what Anycubic Slicer Next sends (seen in a LAN capture).
pub fn start_message(url: &str, md5: &str, size: u64, filename: &str, map: &[SlotMap], opts: &StartOptions) -> Value {
    json!({
        "taskid": "-1",
        "url": url,
        "md5": md5,
        "filesize": size,
        "filename": filename,
        "filepath": "/",
        "filetype": 0,
        "project_type": 1,
        "file_key": "",
        "file_name": "",
        "task_settings": opts.task_settings(),
        "ams_settings": {
            "use_ams": true,
            "ams_box_mapping": map.iter().map(|m| json!({
                "paint_index": m.paint_index,
                "ams_index": m.slot,
                "paint_color": rgb_of(&m.paint_color),
                "ams_color": rgb_of(&m.slot_color),
                "material_type": m.material,
            })).collect::<Vec<_>>(),
        },
    })
}

/// Has the printer fetch and print a file. Returns once the printer has taken the job
/// (or refused it). If the printer refuses the calibration choices as unknown settings
/// (code 10110), it tries once more without them; the second value says so.
pub fn start(w: &Watch, url: &str, md5: &str, size: u64, filename: &str, map: &[SlotMap], opts: &StartOptions) -> Result<bool, String> {
    let live = w.live(Duration::from_secs(5));
    if live.state == "printing" || live.state == "paused" {
        return Err("The printer is busy with another print.".into());
    }
    match w.command("print", "start", start_message(url, md5, size, filename, map, opts), Duration::from_secs(30)) {
        Ok(_) => Ok(true),
        Err(e) if opts.has_calibration() && e.contains("10110") => {
            let plain = opts.without_calibration();
            w.command("print", "start", start_message(url, md5, size, filename, map, &plain), Duration::from_secs(30)).map(|_| false)
        }
        Err(e) => Err(e),
    }
}

/// MD5 of a file's bytes, lower-case hex (the printer checks the download with it).
pub fn md5_of(bytes: &[u8]) -> String {
    use md5::{Digest, Md5};
    Md5::digest(bytes).iter().map(|b| format!("{b:02x}")).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn signs_like_the_printer_expects() {
        // md5("0123456789abcdef") = "4032af8d61035123906e58e067140cc5"
        let token = "0123456789abcdeffedcba9876543210";
        assert_eq!(md5_hex("0123456789abcdef"), "4032af8d61035123906e58e067140cc5");
        assert_eq!(sign(token, 1700000000000, "aB3dE9"), md5_hex("4032af8d61035123906e58e067140cc51700000000000aB3dE9"));
    }

    #[test]
    fn unlocks_the_login() {
        use aes::cipher::{block_padding::Pkcs7, BlockEncryptMut, KeyIvInit};
        let token = "0123456789abcdeffedcba9876543210";
        let plain = br#"{"broker":"mqtts://10.0.0.9:9883","username":"u","password":"p","deviceId":"abc123"}"#;
        let mut iv = [0u8; 16];
        iv[..5].copy_from_slice(b"short");
        let key: [u8; 16] = token.as_bytes()[16..32].try_into().unwrap();
        let ct = cbc::Encryptor::<aes::Aes128>::new(&key.into(), &iv.into()).encrypt_padded_vec_mut::<Pkcs7>(plain);
        let info = base64::engine::general_purpose::STANDARD.encode(ct);
        let d = parse_discovery(&json!({"ctrlType": "lan", "token": token, "ctrlInfoUrl": "http://10.0.0.9:18910/ctrl", "modelId": "20029"})).unwrap();
        let s = parse_control(&json!({"code": 200, "data": {"info": info, "token": "short"}}), &d, "10.0.0.9").unwrap();
        assert_eq!((s.host.as_str(), s.port, s.device_id.as_str(), s.model_id.as_str()), ("10.0.0.9", 9883, "abc123", "20029"));
        assert!(parse_control(&json!({"code": 403, "message": "no"}), &d, "10.0.0.9").is_err());
    }

    #[test]
    fn lan_mode_off_is_not_an_error_to_read() {
        let d = parse_discovery(&json!({"ctrlType": "cloud", "modelId": 20029})).unwrap();
        assert_eq!(d.ctrl_type, "cloud");
        assert!(parse_discovery(&json!({"ctrlType": "lan", "token": "short"})).is_err());
    }

    #[test]
    fn reads_status_and_ace() {
        let mut r = Map::new();
        r.insert("info".into(), json!({"state": "busy", "model": "Anycubic Kobra S1 Max", "version": "2.1.0",
            "temp": {"curr_hotbed_temp": 60, "curr_nozzle_temp": 215, "target_hotbed_temp": 60, "target_nozzle_temp": 220},
            "project": {"remain_time": 42, "curr_layer": 3, "total_layers": 50, "supplies_usage": 1200, "print_time": 7, "progress": 60,
                "state": "printing", "print_status": 1, "filename": ".3mf_temp/Benchy_plate(01).gcode", "pause": 0, "task_id": "-1"}}));
        r.insert("multiColorBox".into(), json!({"multi_color_box": [{"id": 0, "loaded_slot": -1, "slots": [
            {"index": 0, "type": "PLA", "color": [255, 255, 255], "status": 4, "edit_status": 0},
            {"index": 1, "type": "PETG", "color": [26, 26, 26], "status": 5, "edit_status": 1},
            {"index": 2, "type": "", "color": [0, 0, 0], "status": 0, "edit_status": 2}]}]}));
        let l = live_from(&r);
        assert_eq!(l.state, "printing");
        assert_eq!(l.file.as_deref(), Some("Benchy_plate(01).gcode"));
        assert_eq!(l.progress, Some(0.6));
        assert_eq!(l.remaining_s, Some(2520.0));
        assert_eq!(l.slots.len(), 3);
        assert_eq!(l.slots[1].color.as_deref(), Some("#1a1a1a"));
        assert_eq!(l.slots[2].status, "empty");
        assert_eq!(l.active_slot, Some(1));
        assert_eq!(l.temps[0].target, Some(220.0));
        assert_eq!(l.job_id.as_deref(), Some("-1"));
    }

    #[test]
    fn hides_figures_that_are_not_the_new_jobs() {
        let live = |project: Value| {
            let mut r = Map::new();
            r.insert("info".into(), json!({"state": "busy", "project": project}));
            live_from(&r)
        };
        // As a Kobra S1 Max sent it while leveling the bed for a 2 h 46 min print.
        let leveling = json!({"remain_time": 0, "curr_layer": 0, "total_layers": 209, "supplies_usage": 0, "print_time": 1266, "progress": 100,
            "state": "auto_leveling", "print_status": 9, "filename": "Bottom.gcode", "pause": 0, "task_id": -1});
        let l = live(leveling.clone());
        assert_eq!((l.state.as_str(), l.stage.as_deref()), ("printing", Some("Bed leveling")));
        assert_eq!((l.progress, l.elapsed_s, l.remaining_s), (Some(0.0), None, None));

        // Nothing printed yet, whatever the state says.
        for (state, pause) in [("vibrating", 0), ("printing", 0), ("paused", 1)] {
            let mut p = leveling.clone();
            p["state"] = json!(state);
            p["print_status"] = json!(1);
            p["pause"] = json!(pause);
            let l = live(p);
            assert_eq!((l.progress, l.elapsed_s, l.remaining_s), (Some(0.0), None, None), "{state}");
        }

        // Heating up, the time left is right already; the time printing isn't.
        let mut p = leveling.clone();
        p["state"] = json!("preheating");
        p["print_status"] = json!(6);
        p["progress"] = json!(0);
        p["remain_time"] = json!(165);
        let l = live(p);
        assert_eq!((l.progress, l.elapsed_s, l.remaining_s), (Some(0.0), None, Some(9900.0)));

        // Its first layer.
        let mut p = leveling.clone();
        p["state"] = json!("printing");
        p["print_status"] = json!(1);
        p["progress"] = json!(0);
        p["remain_time"] = json!(165);
        let l = live(p);
        assert_eq!((l.progress, l.elapsed_s, l.remaining_s), (Some(0.0), None, Some(9900.0)));

        // Flow calibration, a minute into it.
        let l = live(json!({"remain_time": 165, "curr_layer": 0, "total_layers": 209, "supplies_usage": 298, "print_time": 1, "progress": 0, "state": "flow_calibrating", "print_status": 11}));
        assert_eq!((l.state.as_str(), l.stage.as_deref(), l.remaining_s, l.used_mm), ("printing", Some("Flow calibration"), Some(9900.0), Some(298.0)));

        // The layer and filament of the print before don't count either.
        let mut p = leveling.clone();
        p["curr_layer"] = json!(46);
        p["supplies_usage"] = json!(4969);
        let l = live(p);
        assert_eq!((l.progress, l.layer, l.used_mm), (Some(0.0), Some(0), None));

        // Stopped before it began: nothing was printed.
        let mut p = leveling.clone();
        p["state"] = json!("stoped");
        p["print_status"] = json!(3);
        let l = live(p);
        assert_eq!((l.state.as_str(), l.progress), ("cancelled", Some(0.0)));

        // The end of a real print keeps its figures.
        let l = live(json!({"remain_time": 0, "curr_layer": 209, "total_layers": 209, "print_time": 170, "progress": 100, "state": "printing", "print_status": 1}));
        assert_eq!((l.progress, l.elapsed_s, l.remaining_s), (Some(1.0), Some(10200.0), Some(0.0)));
    }

    #[test]
    fn whole_packets_from_pieces() {
        let pkt = publish_packet("a/b", b"{\"x\":1}");
        let mut p = Packets::default();
        p.buf.extend_from_slice(&pkt[..3]);
        assert!(p.take().is_none());
        p.buf.extend_from_slice(&pkt[3..]);
        p.buf.extend_from_slice(&pkt);
        let (k, body) = p.take().unwrap();
        assert_eq!(parse_publish(k, &body).unwrap().0, "a/b");
        assert!(p.take().is_some());
        assert!(p.take().is_none());
    }

    #[test]
    fn reads_ace_boxes_and_fans() {
        // Shape from a LAN capture of an S1 Max with one ACE, idle (every loaded slot reads status 5).
        let mcb = json!({"multi_color_box": [{"id": 0, "loaded_slot": -1, "temp": 28, "humidity": 29,
            "drying_status": {"status": 1, "target_temp": 55, "duration": 240, "remain_time": 130},
            "slots": [
                {"index": 0, "sku": "HTABK-101", "type": "TPU", "color": [16, 24, 32], "edit_status": 0, "status": 5, "consumables_percent": 86},
                {"index": 1, "sku": "", "type": "PETG", "color": [239, 240, 241], "edit_status": 1, "status": 5, "consumables_percent": 0},
                {"index": 2, "type": "", "color": [0, 0, 0], "edit_status": 2, "status": 0}]}]});
        let (slots, active) = ace_slots(Some(&mcb));
        assert_eq!(active, None);
        assert_eq!(slots[0].remain_pct, Some(86.0));
        assert_eq!(slots[1].remain_pct, None);
        assert_eq!(slots[2].status, "empty");
        let f = ace_feeders(Some(&mcb));
        assert_eq!((f[0].unit.as_str(), f[0].temp, f[0].humidity), ("ACE", Some(28.0), Some(29.0)));
        assert_eq!(f[0].drying, Some(Drying { target: Some(55.0), remain_min: Some(130.0) }));
        let mut r = Map::new();
        r.insert("fan".into(), json!({"fan_speed_pct": 100, "aux_fan_speed_pct": 0, "box_fan_level": 0}));
        let l = live_from(&r);
        assert_eq!(l.fans.iter().map(|f| (f.id.as_str(), f.pct, f.settable)).collect::<Vec<_>>(), [("part", 100.0, true), ("aux", 0.0, true), ("box", 0.0, true)]);
        assert_eq!(fan_data("box", 40), Ok(json!({"box_fan_level": 40})));
        assert_eq!(fan_data("aux", 140), Ok(json!({"aux_fan_speed_pct": 100})));
        assert!(fan_data("hotend", 40).is_err());
        let asked = fan_data("box", 50).unwrap();
        assert!(!fan_matches(&json!({"fan_speed_pct": 50, "box_fan_level": 0}), &asked));
        assert!(fan_matches(&json!({"box_fan_level": 50}), &asked));
    }

    #[test]
    fn reads_stage_and_options() {
        let mut r = Map::new();
        r.insert("info".into(), json!({"project": {"print_status": 1, "filename": "a.gcode"}}));
        r.insert("stage".into(), json!("auto_leveling"));
        r.insert("task_settings".into(), json!({"taskid": "-1", "task_settings": {"auto_leveling": 1, "vibration_compensation": 0, "timelapse": {"status": 1}}}));
        r.insert("print_start".into(), json!({"bed_leveling": true, "flow_calibration": true}));
        let l = live_from(&r);
        assert_eq!(l.stage.as_deref(), Some("Bed leveling"));
        assert_eq!(l.options.iter().map(|o| (o.name.as_str(), o.on)).collect::<Vec<_>>(), [("Bed leveling", true), ("Resonance compensation", false), ("Timelapse", true)]);
        r.remove("task_settings");
        assert_eq!(live_from(&r).options.len(), 2);
        assert_eq!(stage_label("purging_nozzle"), "Purging nozzle");
    }

    #[test]
    fn start_message_maps_slots() {
        let m = start_message("http://10.0.0.2:5000/x/a.gcode.3mf", "abc", 10, "a.gcode.3mf", &[SlotMap { paint_index: 0, slot: 3, paint_color: "#efF0f1".into(), slot_color: "#000000".into(), material: "PETG".into() }], &StartOptions { auto_leveling: Some(true), flow_calibration: Some(false), ..Default::default() });
        assert_eq!(m.pointer("/ams_settings/ams_box_mapping/0/ams_index"), Some(&json!(3)));
        assert_eq!(m.pointer("/task_settings/auto_leveling"), Some(&json!(1)));
        assert_eq!(m.pointer("/task_settings/flow_calibration"), Some(&json!(0)));
        assert_eq!(m.pointer("/task_settings/vibration_compensation"), None);
        assert_eq!(m.pointer("/ams_settings/ams_box_mapping/0/paint_color"), Some(&json!([239, 240, 241])));
        assert_eq!(m["filetype"], json!(0));
    }

    /// A watch with a pretend printer behind it: `reply` gets each message sent and gives the
    /// report that comes back, if any.
    fn pretend(reply: impl Fn(&Value) -> Option<Value> + Send + 'static) -> Arc<Watch> {
        let session = Session { host: "test".into(), port: 0, user: String::new(), pass: String::new(), device_id: "d".into(), model_id: "m".into() };
        let shared = Arc::new(Mutex::new(Shared { got: true, session: Some(session), ..Default::default() }));
        let sh = shared.clone();
        std::thread::spawn(move || loop {
            {
                let mut g = sh.lock().unwrap();
                if g.stop {
                    return;
                }
                for (_, body) in std::mem::take(&mut g.outbox) {
                    if let Some(v) = reply(&serde_json::from_slice(&body).unwrap()) {
                        take_report(&mut g, v);
                    }
                }
            }
            std::thread::sleep(Duration::from_millis(20));
        });
        Arc::new(Watch { host: "test".into(), shared })
    }

    #[test]
    fn changes_the_printer_never_answers_are_read_back() {
        // Like a Kobra S1 Max: does it, says nothing, and shows it when asked.
        let (fan, light) = (std::cell::Cell::new(0), std::cell::Cell::new(0));
        let w = pretend(move |m| match (m["type"].as_str()?, m["action"].as_str()?) {
            ("fan", "setSpeed") => { fan.set(m["data"]["box_fan_level"].as_i64()?); None }
            ("light", "control") => { light.set(m["data"]["status"].as_i64()?); None }
            ("fan", "query") => Some(json!({"type": "fan", "action": "query", "data": {"box_fan_level": fan.get()}})),
            ("light", "query") => Some(json!({"type": "light", "action": "query", "data": {"lights": [{"type": 2, "status": light.get()}]}})),
            _ => None,
        });
        assert_eq!(set_fan(&w, "box", 50), Ok(()));
        assert_eq!(set_light(&w, true), Ok(true));
        assert_eq!(set_light(&w, false), Ok(false));
        // Two quick changes to one fan: the newest wins, and the older one isn't an error.
        let (w2, first) = (w.clone(), Instant::now());
        let older = std::thread::spawn(move || set_fan(&w2, "box", 80));
        std::thread::sleep(Duration::from_millis(60));
        assert_eq!(set_fan(&w, "box", 0), Ok(()));
        assert_eq!(older.join().unwrap(), Ok(()));
        assert!(first.elapsed() < Duration::from_secs(5));
        assert_eq!(w.live(Duration::ZERO).fans[0].pct, 0.0);
    }

    #[test]
    fn a_refused_or_ignored_change_is_an_error() {
        let w = pretend(|m| (m["action"] == "control").then(|| json!({"type": "light", "action": "control", "msgid": m["msgid"], "state": "failed", "code": 10110, "msg": "busy"})));
        assert_eq!(set_light(&w, true), Err("The printer said no: busy (code 10110).".into()));
        // An old report that happens to match doesn't count: only a new one does.
        w.shared.lock().unwrap().reports.insert("fan".into(), json!({"box_fan_level": 30}));
        let asked = json!({"box_fan_level": 30});
        assert!(w.change("fan", "setSpeed", "fan box", asked.clone(), Duration::from_millis(700), |r| fan_matches(r, &asked)).unwrap_err().contains("didn't confirm"));
    }
}
