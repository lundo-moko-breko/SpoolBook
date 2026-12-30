//! Joining a Hub from another computer (spec, Hub mode).
//!
//! The link under the Hub's QR code carries a one-time code and the
//! fingerprint of the Hub's own certificate authority. The certificate is
//! fetched first and must match that fingerprint before the code is sent, and
//! from then on only that authority is trusted. Used by the Familiar and by
//! computers that join a Hub.

use std::fmt;
use std::sync::Arc;
use std::time::Duration;

use serde::Serialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

/// Pages choose their words by this, never by searching the message.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Code {
    NotALink,
    ExpiredOrUsed,
    Unreachable,
    WrongCertificate,
    AlreadyConnected,
    NotPaired,
    HubTooOld,
    /// A folder that holds a different library than the Hub's, or none.
    WrongLibrary,
    Other,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Error {
    pub code: Code,
    pub message: String,
}

impl Error {
    pub fn new(code: Code, message: impl Into<String>) -> Error {
        Error { code, message: message.into() }
    }
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for Error {}

impl From<Error> for String {
    fn from(e: Error) -> String {
        e.message
    }
}

fn other(e: impl fmt::Display) -> Error {
    Error::new(Code::Other, e.to_string())
}

// ---- the pairing link ----

/// A pairing link: `https://host:port/pair#<code>&alt=h1,h2&ca=<fingerprint>`.
#[derive(Clone, PartialEq)]
pub struct PairLink {
    pub origin: String,
    pub secret: String,
    pub alt: Vec<String>,
    pub ca: Option<String>,
}

/// Without the code, so it can't end up in a log.
impl fmt::Debug for PairLink {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("PairLink").field("origin", &self.origin).field("alt", &self.alt).field("ca", &self.ca).finish_non_exhaustive()
    }
}

/// `https://` and a host with an optional port, nothing else.
fn is_origin(url: &str) -> bool {
    url.strip_prefix("https://").is_some_and(|h| !h.is_empty() && h.chars().all(|c| c.is_ascii_alphanumeric() || "-._:[]".contains(c)))
}

pub fn parse_link(link: &str) -> Result<PairLink, Error> {
    let link = link.trim();
    let bad = || Error::new(Code::NotALink, "That isn't a pairing link. On the Hub computer, open Settings, Devices, Pair a phone, tablet or Familiar, and copy the link under the QR code.");
    let (base, fragment) = link.split_once('#').ok_or_else(bad)?;
    let origin = base.strip_suffix("/pair").or_else(|| base.strip_suffix("/pair/")).ok_or_else(bad)?;
    if !is_origin(origin) {
        return Err(bad());
    }
    let mut parts = fragment.split('&');
    let secret = parts.next().unwrap_or("").trim().to_string();
    if secret.is_empty() || !secret.chars().all(|c| c.is_ascii_alphanumeric()) {
        return Err(bad());
    }
    let (mut alt, mut ca) = (Vec::new(), None);
    for p in parts {
        if let Some(v) = p.strip_prefix("alt=") {
            alt = v.split(',').map(|h| format!("https://{h}")).filter(|u| is_origin(u)).collect();
        } else if let Some(v) = p.strip_prefix("ca=") {
            ca = Some(v.to_lowercase());
        }
    }
    Ok(PairLink { origin: origin.to_string(), secret, alt, ca })
}

// ---- HTTPS to the Hub ----

fn pem_der(pem: &str) -> Result<Vec<u8>, Error> {
    use base64::Engine;
    let b64: String = pem.lines().skip_while(|l| !l.starts_with("-----BEGIN")).skip(1).take_while(|l| !l.starts_with("-----END")).collect();
    base64::engine::general_purpose::STANDARD.decode(b64).map_err(|e| other(format!("Bad certificate: {e}")))
}

/// The Hub CA's fingerprint, as in the pairing link.
pub fn fingerprint(pem: &str) -> Result<String, Error> {
    Ok(hex::encode(&Sha256::digest(pem_der(pem)?)[..16]))
}

/// The one place that picks the cryptography for talking to a Hub.
fn provider() -> Arc<rustls::crypto::CryptoProvider> {
    Arc::new(rustls::crypto::ring::default_provider())
}

/// No redirects: a Hub never sends one, and a token shouldn't follow it.
fn builder(tls: rustls::ClientConfig, timeout: Duration) -> ureq::Agent {
    ureq::AgentBuilder::new().tls_config(Arc::new(tls)).redirects(0).timeout_connect(timeout.min(Duration::from_secs(5))).timeout(timeout).build()
}

/// An agent that trusts only the Hub's own certificate authority.
pub fn agent(ca_pem: &str) -> Result<ureq::Agent, Error> {
    agent_within(ca_pem, Duration::from_secs(15))
}

pub fn agent_within(ca_pem: &str, timeout: Duration) -> Result<ureq::Agent, Error> {
    let mut roots = rustls::RootCertStore::empty();
    roots.add(rustls::pki_types::CertificateDer::from(pem_der(ca_pem)?)).map_err(|e| other(format!("Bad certificate: {e}")))?;
    let tls = rustls::ClientConfig::builder_with_provider(provider()).with_safe_default_protocol_versions().map_err(other)?.with_root_certificates(roots).with_no_client_auth();
    Ok(builder(tls, timeout))
}

/// Only for fetching the CA certificate at pairing, which is then checked
/// against the fingerprint in the link before anything else is sent.
#[derive(Debug)]
struct AcceptOnce(Arc<rustls::crypto::CryptoProvider>);

impl rustls::client::danger::ServerCertVerifier for AcceptOnce {
    fn verify_server_cert(
        &self,
        _: &rustls::pki_types::CertificateDer<'_>,
        _: &[rustls::pki_types::CertificateDer<'_>],
        _: &rustls::pki_types::ServerName<'_>,
        _: &[u8],
        _: rustls::pki_types::UnixTime,
    ) -> Result<rustls::client::danger::ServerCertVerified, rustls::Error> {
        Ok(rustls::client::danger::ServerCertVerified::assertion())
    }
    fn verify_tls12_signature(&self, m: &[u8], c: &rustls::pki_types::CertificateDer<'_>, d: &rustls::DigitallySignedStruct) -> Result<rustls::client::danger::HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls12_signature(m, c, d, &self.0.signature_verification_algorithms)
    }
    fn verify_tls13_signature(&self, m: &[u8], c: &rustls::pki_types::CertificateDer<'_>, d: &rustls::DigitallySignedStruct) -> Result<rustls::client::danger::HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls13_signature(m, c, d, &self.0.signature_verification_algorithms)
    }
    fn supported_verify_schemes(&self) -> Vec<rustls::SignatureScheme> {
        self.0.signature_verification_algorithms.supported_schemes()
    }
}

/// The Hub's certificate authority from one address, checked against `expect`.
/// `None` is only for a Familiar joining an older Hub: trust on first use.
pub fn fetch_ca(origin: &str, expect: Option<&str>) -> Result<String, Error> {
    let p = provider();
    let tls = rustls::ClientConfig::builder_with_provider(p.clone())
        .with_safe_default_protocol_versions()
        .map_err(other)?
        .dangerous()
        .with_custom_certificate_verifier(Arc::new(AcceptOnce(p)))
        .with_no_client_auth();
    let a = builder(tls, Duration::from_secs(10));
    let pem = a.get(&format!("{origin}/spoolbook-ca.crt")).call().map_err(|e| reach(origin, e))?.into_string().map_err(other)?;
    match expect {
        Some(f) if fingerprint(&pem).ok().as_deref() != Some(f) => Err(Error::new(Code::WrongCertificate, "The Hub's certificate doesn't match the pairing link. Make a new link on the Hub computer and try again.")),
        _ => Ok(pem),
    }
}

/// What went wrong, in words, from a request to `origin`.
pub fn reach(origin: &str, e: ureq::Error) -> Error {
    match e {
        ureq::Error::Status(status, r) => {
            let v: Value = r.into_json().unwrap_or(Value::Null);
            let said = v.get("error").and_then(Value::as_str).unwrap_or("The Hub said no.");
            Error::new(if status == 401 { Code::NotPaired } else { Code::Other }, said)
        }
        ureq::Error::Transport(t) if bad_certificate(&t) => {
            Error::new(Code::WrongCertificate, format!("What answered at {origin} doesn't have your Hub's certificate, so nothing was sent to it."))
        }
        ureq::Error::Transport(t) => Error::new(Code::Unreachable, format!("Couldn't reach the Hub at {origin}: {t}")),
    }
}

fn bad_certificate(t: &ureq::Transport) -> bool {
    let mut e: Option<&(dyn std::error::Error + 'static)> = std::error::Error::source(t);
    while let Some(x) = e {
        // An io::Error keeps the TLS error inside it, not as its source.
        let inner = x.downcast_ref::<std::io::Error>().and_then(|io| io.get_ref()).and_then(|i| i.downcast_ref::<rustls::Error>());
        if matches!(inner.or_else(|| x.downcast_ref::<rustls::Error>()), Some(rustls::Error::InvalidCertificate(_))) {
            return true;
        }
        e = x.source();
    }
    false
}

/// Whether the request can't have arrived, so another address may be tried
/// without the Hub doing the same thing twice.
fn never_sent(e: &ureq::Error) -> bool {
    matches!(e, ureq::Error::Transport(t) if matches!(t.kind(), ureq::ErrorKind::Dns | ureq::ErrorKind::ConnectionFailed))
}

/// Of two addresses that failed, a wrong certificate is worth telling most.
fn worse(old: Option<Error>, new: Error) -> Option<Error> {
    match old {
        Some(o) if o.code == Code::WrongCertificate => Some(o),
        _ => Some(new),
    }
}

// ---- joining ----

/// The Hub behind a link, checked. The code hasn't been sent.
#[derive(Debug, Clone)]
pub struct Found {
    /// The address that answered.
    pub address: String,
    pub ca_pem: String,
    pub library_name: String,
    pub library_id: String,
}

/// Finds the Hub a link points to, trying each address in it.
pub fn check(link: &PairLink) -> Result<Found, Error> {
    let Some(ca) = link.ca.as_deref() else {
        return Err(Error::new(Code::HubTooOld, "This link is from an older SpoolBook. Update SpoolBook on the Hub computer, then make a new link."));
    };
    let mut failed = None;
    for origin in std::iter::once(&link.origin).chain(&link.alt) {
        let found = fetch_ca(origin, Some(ca)).and_then(|ca_pem| {
            let hub = info(&agent(&ca_pem)?, origin, None)?;
            let text = |k: &str| hub[k].as_str().map(str::to_string).ok_or_else(|| other("That address didn't answer like a SpoolBook Hub."));
            Ok(Found { address: origin.clone(), ca_pem, library_name: text("name")?, library_id: text("id")? })
        });
        match found {
            Ok(f) => return Ok(f),
            Err(e) => failed = worse(failed, e),
        }
    }
    Err(failed.unwrap_or_else(|| Error::new(Code::Unreachable, "The Hub has no addresses.")))
}

fn info(a: &ureq::Agent, origin: &str, token: Option<&str>) -> Result<Value, Error> {
    let mut r = a.get(&format!("{origin}/api/hub"));
    if let Some(t) = token {
        r = r.set("Authorization", &format!("Bearer {t}"));
    }
    r.call().map_err(|e| reach(origin, e))?.into_json().map_err(other)
}

/// A finished pairing. The token belongs in the keychain, nowhere else.
#[derive(Clone)]
pub struct Joined {
    pub token: String,
    pub device_id: String,
    pub library_name: String,
    pub library_id: String,
    /// The Hub's addresses, the one that answered first.
    pub urls: Vec<String>,
    pub ca_pem: String,
}

/// Uses a link's one-time code. `kind` is "familiar" or "computer".
pub fn join(link: &PairLink, found: Found, name: &str, kind: &str) -> Result<Joined, Error> {
    let a = agent(&found.ca_pem)?;
    let r: Value = a
        .post(&format!("{}/api/pair", found.address))
        .send_json(json!({ "secret": link.secret, "name": name, "kind": kind }))
        .map_err(|e| match e {
            ureq::Error::Status(403, r) => Error { code: Code::ExpiredOrUsed, ..reach(&found.address, ureq::Error::Status(403, r)) },
            e => reach(&found.address, e),
        })?
        .into_json()
        .map_err(other)?;
    let token = r["token"].as_str().ok_or_else(|| other("The Hub didn't send a token."))?.to_string();
    let mut urls = vec![found.address.clone(), link.origin.clone()];
    urls.extend(link.alt.iter().cloned());
    // Paired already: the addresses in the link do if the Hub doesn't answer now.
    if let Ok(hub) = info(&a, &found.address, Some(&token)) {
        urls.extend(hub_urls(&hub));
    }
    let mut seen = std::collections::HashSet::new();
    urls.retain(|u| seen.insert(u.clone()));
    Ok(Joined {
        token,
        device_id: r["device"]["id"].as_str().unwrap_or_default().to_string(),
        library_name: found.library_name,
        library_id: found.library_id,
        urls,
        ca_pem: found.ca_pem,
    })
}

fn hub_urls(hub: &Value) -> impl Iterator<Item = String> + '_ {
    hub["urls"].as_array().into_iter().flatten().filter_map(|u| u.as_str()).filter(|u| is_origin(u)).map(String::from)
}

// ---- once joined ----

/// Runs `ask` at each address until one can be reached, and moves that one to
/// the front. An address is only skipped when the request can't have arrived.
fn each<T>(urls: &mut Vec<String>, ask: impl Fn(&str) -> Result<T, ureq::Error>) -> Result<T, Error> {
    let mut failed = None;
    for i in 0..urls.len() {
        match ask(&urls[i]) {
            Ok(v) => {
                let u = urls.remove(i);
                urls.insert(0, u);
                return Ok(v);
            }
            Err(e) => {
                let next = never_sent(&e);
                let e = reach(&urls[i], e);
                if !next {
                    return Err(e);
                }
                failed = worse(failed, e);
            }
        }
    }
    Err(failed.unwrap_or_else(|| Error::new(Code::Unreachable, "The Hub has no addresses.")))
}

/// One command, as this device. Only names like `list_records` are sent.
pub fn call(a: &ureq::Agent, urls: &mut Vec<String>, token: &str, cmd: &str, args: &Value) -> Result<Value, Error> {
    if cmd.is_empty() || !cmd.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_') {
        return Err(other("Unknown command."));
    }
    each(urls, |u| a.post(&format!("{u}/api/call/{cmd}")).set("Authorization", &format!("Bearer {token}")).send_json(args.clone()))?.into_json().map_err(other)
}

/// The files a joined computer may fetch: videos, Vault files and downloads
/// the Hub just signed. Never another command, and never another server.
fn is_file_path(path: &str) -> bool {
    let plain = !path.contains("..") && !path.contains('#') && !path.chars().any(|c| c.is_control() || c == ' ' || c == '\\');
    plain && ["/api/media/video?", "/api/media/download/", "/api/sliced?", "/api/vault/file?"].iter().any(|p| path.starts_with(p))
}

/// A file from the Hub, or the part of it from the first to the last byte
/// given. Also says how big the whole file is.
pub fn file(a: &ureq::Agent, urls: &mut Vec<String>, token: &str, path: &str, part: Option<(u64, u64)>) -> Result<(u64, Box<dyn std::io::Read + Send + Sync>), Error> {
    if !is_file_path(path) {
        return Err(other("That isn't a file on the Hub."));
    }
    let r = each(urls, |u| {
        let r = a.get(&format!("{u}{path}")).set("Authorization", &format!("Bearer {token}"));
        match part {
            Some((from, to)) => r.set("Range", &format!("bytes={from}-{to}")).call(),
            None => r.call(),
        }
    })?;
    let number = |s: Option<&str>| s.and_then(|s| s.parse::<u64>().ok());
    let size = number(r.header("Content-Range").and_then(|v| v.rsplit('/').next())).or_else(|| number(r.header("Content-Length"))).unwrap_or(0);
    Ok((size, r.into_reader()))
}

/// Largest file a joined computer may send to the Hub (matches the Hub's limit).
pub const FILE_MAX: u64 = 1024 * 1024 * 1024;

fn check_send_size(size: u64) -> Result<(), Error> {
    if size == 0 {
        return Err(other("That file is empty."));
    }
    if size > FILE_MAX {
        return Err(other("That file is too big to send to the Hub (over 1 GB). Add it on the Hub's computer."));
    }
    Ok(())
}

/// Sends a file for a command that takes one, and gives the ticket to put in
/// its place.
pub fn send_file(a: &ureq::Agent, urls: &mut Vec<String>, token: &str, path: &std::path::Path) -> Result<String, Error> {
    let cant = |e: std::io::Error| other(format!("Couldn't read {}: {e}", path.display()));
    if path.is_dir() {
        return Err(other("A folder can't be sent to the Hub yet. Choose the file, or zip the folder first."));
    }
    let size = std::fs::metadata(path).map_err(cant)?.len();
    check_send_size(size)?;
    std::fs::File::open(path).map_err(cant)?;
    let name: String = path.file_name().unwrap_or_default().to_string_lossy().bytes().map(|b| if b.is_ascii_alphanumeric() || b"-_.".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") }).collect();
    let r: Value = each(urls, |u| {
        let f = std::fs::File::open(path)?;
        a.post(&format!("{u}/api/files"))
            .set("Authorization", &format!("Bearer {token}"))
            .set("X-SpoolBook-Name", &name)
            .set("Content-Length", &size.to_string())
            .set("Content-Type", "application/octet-stream")
            .send(f)
    })?
    .into_json()
    .map_err(other)?;
    r["file"].as_str().map(String::from).ok_or_else(|| other("The Hub didn't keep the file."))
}

/// Whether the Hub answers and still knows this device. Learns new addresses.
pub fn status(a: &ureq::Agent, urls: &mut Vec<String>, token: &str) -> Result<Value, Error> {
    let hub: Value = each(urls, |u| a.get(&format!("{u}/api/hub")).set("Authorization", &format!("Bearer {token}")).call())?.into_json().map_err(other)?;
    if hub["paired"] != true {
        return Err(Error::new(Code::NotPaired, "This computer isn't paired with the Hub any more. Make a new link on the Hub computer."));
    }
    for u in hub_urls(&hub) {
        if !urls.contains(&u) {
            urls.push(u);
        }
    }
    Ok(hub)
}

#[cfg(test)]
mod size_tests {
    use super::*;

    #[test]
    fn checks_file_size_before_sending() {
        assert!(check_send_size(0).is_err());
        assert!(check_send_size(1).is_ok());
        assert!(check_send_size(FILE_MAX).is_ok());
        let over = check_send_size(FILE_MAX + 1).unwrap_err();
        assert_eq!(over.code, Code::Other);
        assert!(over.message.contains("1 GB"), "{}", over.message);
    }

    #[test]
    fn send_file_rejects_empty_and_dir_before_network() {
        let dir = tempfile::tempdir().unwrap();
        let empty = dir.path().join("empty.3mf");
        std::fs::write(&empty, b"").unwrap();
        let agent = ureq::AgentBuilder::new().build();
        let mut urls = Vec::new();
        assert!(send_file(&agent, &mut urls, "tok", dir.path()).is_err());
        let err = send_file(&agent, &mut urls, "tok", &empty).unwrap_err();
        assert_eq!(err.code, Code::Other);
        assert!(err.message.contains("empty"), "{}", err.message);
    }
}
