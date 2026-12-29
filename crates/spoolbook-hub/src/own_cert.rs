//! The person's own certificate, for browsers and proxies that should trust
//! the Hub without its certificate authority.
//!
//! Phones, joined computers and Familiars trust only the Hub's own authority,
//! kept since pairing. So this certificate answers only for names the Hub
//! doesn't use itself; every other name, every IP address and a caller that
//! names nothing get the Hub's own certificate, as before.

use std::collections::HashSet;
use std::sync::{Arc, RwLock};
use std::time::{SystemTime, UNIX_EPOCH};

use rustls::pki_types::pem::PemObject;
use rustls::pki_types::{CertificateDer, PrivateKeyDer};
use rustls::server::{ClientHello, ResolvesServerCert};
use rustls::sign::CertifiedKey;
use serde::Serialize;
use x509_parser::prelude::{FromDer, GeneralName, ParsedExtension, X509Certificate};

/// A checked certificate with its key.
#[derive(Clone)]
pub struct OwnCert {
    key: Arc<CertifiedKey>,
    /// Lower case; may start with `*.`.
    names: Vec<String>,
    issuer: String,
    until: i64,
}

/// What Settings shows. Nothing secret.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct OwnCertInfo {
    pub names: Vec<String>,
    /// Those the Hub uses itself, which keep the Hub's own certificate.
    pub kept_by_hub: Vec<String>,
    pub issuer: String,
    /// Unix seconds.
    pub until: i64,
    pub expired: bool,
}

fn unix_now() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

/// Whether `name` in a certificate stands for `host`. A star is one label.
fn covers(name: &str, host: &str) -> bool {
    match name.strip_prefix("*.") {
        Some(rest) => host.split_once('.').is_some_and(|(first, r)| !first.is_empty() && r == rest),
        None => name == host,
    }
}

impl std::fmt::Debug for OwnCert {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("OwnCert").field("names", &self.names).field("until", &self.until).finish_non_exhaustive()
    }
}

impl OwnCert {
    /// `chain` is the certificate with the ones above it, `key` its private
    /// key, both PEM. Says in plain words what is wrong with them.
    pub fn check(chain: &str, key: &str) -> Result<OwnCert, String> {
        Self::check_at(chain, key, unix_now())
    }

    fn check_at(chain: &str, key: &str, now: i64) -> Result<OwnCert, String> {
        let certs: Vec<CertificateDer<'static>> = CertificateDer::pem_slice_iter(chain.as_bytes()).collect::<Result<_, _>>().map_err(|_| "The certificate file is damaged.")?;
        let first = certs.first().ok_or("There is no certificate in that file. It should be a PEM file that has BEGIN CERTIFICATE in it.")?.clone();
        if key.contains("ENCRYPTED") {
            return Err("The key file is protected with a password. SpoolBook needs it without one.".into());
        }
        let key = PrivateKeyDer::from_pem_slice(key.as_bytes()).map_err(|_| "There is no private key in that file. It should be a PEM file that has BEGIN PRIVATE KEY in it.")?;
        let (_, x) = X509Certificate::from_der(&first).map_err(|_| "SpoolBook can't read that certificate.")?;
        let mut names: Vec<String> = Vec::new();
        let mut for_servers = true;
        for ext in x.extensions() {
            match ext.parsed_extension() {
                ParsedExtension::SubjectAlternativeName(san) => names.extend(san.general_names.iter().filter_map(|n| match n {
                    GeneralName::DNSName(d) => Some(d.trim_end_matches('.').to_ascii_lowercase()),
                    _ => None,
                })),
                ParsedExtension::ExtendedKeyUsage(u) => for_servers = u.server_auth || u.any,
                _ => {}
            }
        }
        if !for_servers {
            return Err("That certificate isn't made for servers.".into());
        }
        if names.is_empty() {
            return Err("That certificate has no host names in it, so browsers wouldn't accept it.".into());
        }
        let (from, until) = (x.validity().not_before.timestamp(), x.validity().not_after.timestamp());
        if until <= now {
            return Err("That certificate has expired.".into());
        }
        if from > now {
            return Err("That certificate isn't valid yet.".into());
        }
        let issuer = x.issuer().iter_organization().chain(x.issuer().iter_common_name()).find_map(|a| a.as_str().ok()).unwrap_or("Unknown").to_string();
        let key = CertifiedKey::from_der(certs, key, &rustls::crypto::ring::default_provider()).map_err(|e| match e {
            rustls::Error::InconsistentKeys(_) => "That key doesn't belong to that certificate.".to_string(),
            _ => "SpoolBook can't use that kind of key.".to_string(),
        })?;
        Ok(OwnCert { key: Arc::new(key), names, issuer, until })
    }

    fn info(&self, hub: &HashSet<String>) -> OwnCertInfo {
        let mut kept: Vec<String> = hub.iter().filter(|h| self.names.iter().any(|n| covers(n, h))).cloned().collect();
        kept.sort();
        OwnCertInfo { names: self.names.clone(), kept_by_hub: kept, issuer: self.issuer.clone(), until: self.until, expired: self.until <= unix_now() }
    }
}

/// Picks the certificate for each connection.
#[derive(Debug)]
pub(crate) struct Resolver {
    hub: Arc<CertifiedKey>,
    /// Names paired devices may use.
    hub_names: HashSet<String>,
    own: RwLock<Option<OwnCert>>,
}

impl Resolver {
    pub(crate) fn new(chain: &str, key: &str, names: &[String]) -> Result<Self, String> {
        let certs = CertificateDer::pem_slice_iter(chain.as_bytes()).collect::<Result<Vec<_>, _>>().map_err(|e| format!("Certificate error: {e}"))?;
        let key = PrivateKeyDer::from_pem_slice(key.as_bytes()).map_err(|e| format!("Certificate error: {e}"))?;
        let hub = CertifiedKey::from_der(certs, key, &rustls::crypto::ring::default_provider()).map_err(|e| format!("Certificate error: {e}"))?;
        Ok(Self { hub: Arc::new(hub), hub_names: names.iter().map(|n| n.to_ascii_lowercase()).collect(), own: RwLock::new(None) })
    }

    pub(crate) fn set(&self, own: Option<OwnCert>) {
        *self.own.write().unwrap() = own;
    }

    pub(crate) fn info(&self) -> Option<OwnCertInfo> {
        self.own.read().unwrap().as_ref().map(|o| o.info(&self.hub_names))
    }

    pub(crate) fn info_of(&self, own: &OwnCert) -> OwnCertInfo {
        own.info(&self.hub_names)
    }

    /// The person's certificate, if it is the one for this name now.
    fn own_for(&self, host: Option<&str>) -> Option<Arc<CertifiedKey>> {
        let host = host?.trim_end_matches('.').to_ascii_lowercase();
        let own = self.own.read().unwrap();
        let own = own.as_ref()?;
        let theirs = !self.hub_names.contains(&host) && own.until > unix_now() && own.names.iter().any(|n| covers(n, &host));
        theirs.then(|| own.key.clone())
    }
}

impl ResolvesServerCert for Resolver {
    fn resolve(&self, hello: ClientHello<'_>) -> Option<Arc<CertifiedKey>> {
        Some(self.own_for(hello.server_name()).unwrap_or_else(|| self.hub.clone()))
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use rcgen::{CertificateParams, KeyPair};

    pub(crate) fn made(names: &[&str], change: impl FnOnce(&mut CertificateParams)) -> (String, String) {
        let key = KeyPair::generate().unwrap();
        let mut p = CertificateParams::new(names.iter().map(|n| n.to_string()).collect::<Vec<_>>()).unwrap();
        change(&mut p);
        (p.self_signed(&key).unwrap().pem(), key.serialize_pem())
    }

    #[test]
    fn says_what_is_wrong_with_the_files() {
        let (cert, key) = made(&["prints.example.com"], |_| {});
        let ok = OwnCert::check(&cert, &key).unwrap();
        assert_eq!(ok.names, ["prints.example.com"]);
        assert!(!format!("{ok:?}").contains("PRIVATE"));

        let (_, other_key) = made(&["x.example.com"], |_| {});
        let now = time::OffsetDateTime::now_utc();
        let old = made(&["a.example.com"], |p| p.not_after = now - time::Duration::days(1));
        let early = made(&["a.example.com"], |p| p.not_before = now + time::Duration::days(1));
        let client = made(&["a.example.com"], |p| p.extended_key_usages = vec![rcgen::ExtendedKeyUsagePurpose::ClientAuth]);
        let nameless = made(&[], |_| {});
        for (c, k, says) in [
            (cert.as_str(), other_key.as_str(), "doesn't belong"),
            (&key, &key, "no certificate"),
            (&cert, &cert, "no private key"),
            (&cert, "-----BEGIN ENCRYPTED PRIVATE KEY-----", "password"),
            (&old.0, &old.1, "expired"),
            (&early.0, &early.1, "yet"),
            (&client.0, &client.1, "servers"),
            (&nameless.0, &nameless.1, "no host names"),
        ] {
            let e = OwnCert::check(c, k).unwrap_err();
            assert!(e.contains(says), "{e}");
        }
    }

    #[test]
    fn never_takes_a_name_paired_devices_use() {
        let _ = rustls::crypto::ring::default_provider().install_default();
        let ca = crate::Ca::generate("Test").unwrap();
        let hub_names = ["workshop.local".to_string(), "desk.example.com".to_string()];
        let (chain, key) = ca.leaf(&hub_names, &[]).unwrap();
        let r = Resolver::new(&chain, &key, &hub_names).unwrap();
        assert!(r.own_for(Some("prints.example.com")).is_none());

        let (c, k) = made(&["*.example.com", "example.com"], |_| {});
        r.set(Some(OwnCert::check(&c, &k).unwrap()));
        assert!(r.own_for(Some("Prints.example.com")).is_some());
        assert!(r.own_for(Some("example.com")).is_some());
        for hub in [Some("desk.example.com"), Some("DESK.example.com."), Some("workshop.local"), Some("a.b.example.com"), Some("other.net"), None] {
            assert!(r.own_for(hub).is_none(), "{hub:?}");
        }
        assert_eq!(r.info().unwrap().kept_by_hub, ["desk.example.com"]);

        // Run out while the Hub runs.
        r.own.write().unwrap().as_mut().unwrap().until = unix_now() - 1;
        assert!(r.own_for(Some("prints.example.com")).is_none());
        assert!(r.info().unwrap().expired);
    }
}
