//! RFC 5425 syslog over TLS (rustls, ring provider).
//!
//! Trust: a destination with its own CA (`TlsOptions::ca_pem`) trusts **only**
//! that CA, which is how a home or company SIEM with a private CA is pinned.
//! Without one, the public web roots (webpki-roots) are used. Certificates are
//! always verified; there is no "skip verification" switch.
//!
//! Mutual TLS: `TlsOptions::client_cert_ref` names a client identity (PEM
//! certificate chain plus private key) that the app keeps in the system
//! keychain. This crate never touches the keychain itself: the app registers a
//! loader with [`set_identity_loader`], and the PEM is only held in memory for
//! the length of a handshake setup.

use std::io::{self, Write};
use std::net::TcpStream;
use std::sync::{Arc, RwLock};

use rustls::pki_types::pem::PemObject;
use rustls::pki_types::{CertificateDer, PrivateKeyDer, ServerName};
use rustls::{ClientConfig, ClientConnection, RootCertStore, StreamOwned};

use crate::transport::Transport;
use crate::TlsOptions;

/// Loads the PEM client identity (certificate chain and private key) stored
/// under a `client_cert_ref`. The app backs this with the system keychain.
pub type IdentityLoader = Arc<dyn Fn(&str) -> Result<String, String> + Send + Sync>;

static IDENTITY_LOADER: RwLock<Option<IdentityLoader>> = RwLock::new(None);

/// Registers (or removes) the loader used for `client_cert_ref`.
pub fn set_identity_loader(loader: Option<IdentityLoader>) {
    *IDENTITY_LOADER.write().unwrap() = loader;
}

fn bad(msg: impl Into<String>) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidInput, msg.into())
}

/// Parses a PEM client identity: one or more certificates (leaf first) and
/// one private key (PKCS#8, PKCS#1 or SEC1).
pub fn parse_identity(
    pem: &str,
) -> io::Result<(Vec<CertificateDer<'static>>, PrivateKeyDer<'static>)> {
    let chain = CertificateDer::pem_slice_iter(pem.as_bytes())
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| bad(format!("The client certificate PEM could not be read: {e}")))?;
    if chain.is_empty() {
        return Err(bad("The client certificate PEM has no CERTIFICATE block."));
    }
    let key = PrivateKeyDer::from_pem_slice(pem.as_bytes())
        .map_err(|_| bad("The client certificate PEM has no private key (PKCS#8, RSA or EC)."))?;
    Ok((chain, key))
}

fn roots_for(tls: Option<&TlsOptions>) -> io::Result<RootCertStore> {
    let mut roots = RootCertStore::empty();
    match tls
        .and_then(|t| t.ca_pem.as_deref())
        .filter(|p| !p.trim().is_empty())
    {
        Some(pem) => {
            let certs = CertificateDer::pem_slice_iter(pem.as_bytes())
                .collect::<Result<Vec<_>, _>>()
                .map_err(|e| bad(format!("The CA certificate PEM could not be read: {e}")))?;
            if certs.is_empty() {
                return Err(bad("The CA certificate PEM has no CERTIFICATE block."));
            }
            for c in certs {
                roots
                    .add(c)
                    .map_err(|e| bad(format!("The CA certificate is not usable: {e}")))?;
            }
        }
        None => roots.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned()),
    }
    Ok(roots)
}

/// Builds the rustls client config for a destination.
pub fn client_config(
    tls: Option<&TlsOptions>,
    identity_pem: Option<&str>,
) -> io::Result<Arc<ClientConfig>> {
    let builder =
        ClientConfig::builder_with_provider(Arc::new(rustls::crypto::ring::default_provider()))
            .with_safe_default_protocol_versions()
            .map_err(|e| io::Error::other(format!("TLS setup failed: {e}")))?
            .with_root_certificates(roots_for(tls)?);
    let cfg = match identity_pem {
        Some(pem) => {
            let (chain, key) = parse_identity(pem)?;
            builder.with_client_auth_cert(chain, key).map_err(|e| {
                bad(format!(
                    "The client certificate and key don't work together: {e}"
                ))
            })?
        }
        None => builder.with_no_client_auth(),
    };
    Ok(Arc::new(cfg))
}

fn load_identity(tls: Option<&TlsOptions>) -> io::Result<Option<String>> {
    let Some(r) = tls
        .and_then(|t| t.client_cert_ref.as_deref())
        .filter(|r| !r.trim().is_empty())
    else {
        return Ok(None);
    };
    let loader = IDENTITY_LOADER.read().unwrap().clone();
    let loader =
        loader.ok_or_else(|| io::Error::other("The client certificate store isn't available."))?;
    loader(r).map(Some).map_err(io::Error::other)
}

struct TlsTransport {
    stream: StreamOwned<ClientConnection, TcpStream>,
}

impl Transport for TlsTransport {
    fn send(&mut self, frame: &[u8]) -> io::Result<()> {
        self.stream.write_all(frame)?;
        self.stream.flush()
    }
}

/// Opens a TLS session over an already connected TCP stream and finishes the
/// handshake, so certificate problems show up at connect time (and in
/// "Send test") instead of on the first event.
pub(crate) fn connect_tls(
    tcp: TcpStream,
    host: &str,
    tls: Option<&TlsOptions>,
) -> io::Result<Box<dyn Transport>> {
    let identity = load_identity(tls)?;
    let cfg = client_config(tls, identity.as_deref())?;
    let sni = tls
        .and_then(|t| t.server_name.as_deref())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(host.trim())
        .to_string();
    let name = ServerName::try_from(sni.clone())
        .map_err(|_| bad(format!("\"{sni}\" is not a valid server name.")))?;
    let conn = ClientConnection::new(cfg, name)
        .map_err(|e| io::Error::other(format!("TLS setup failed: {e}")))?;
    let mut stream = StreamOwned::new(conn, tcp);
    while stream.conn.is_handshaking() {
        stream.conn.complete_io(&mut stream.sock).map_err(|e| {
            io::Error::new(e.kind(), format!("TLS handshake with {sni} failed: {e}"))
        })?;
    }
    Ok(Box::new(TlsTransport { stream }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::transport::connect;
    use crate::{Destination, Format, Severity, TransportKind};
    use rcgen::{BasicConstraints, CertificateParams, IsCa, KeyPair};
    use rustls::server::WebPkiClientVerifier;
    use rustls::{ServerConfig, ServerConnection};
    use std::io::Read;
    use std::net::TcpListener;
    use std::sync::Mutex;
    use std::thread;

    // The identity loader is global: tests that set it run one at a time.
    static LOADER_LOCK: Mutex<()> = Mutex::new(());

    struct Pki {
        ca_pem: String,
        server_chain: Vec<CertificateDer<'static>>,
        server_key: PrivateKeyDer<'static>,
        client_pem: String,
        ca_der: CertificateDer<'static>,
    }

    fn pki() -> Pki {
        let ca_key = KeyPair::generate().unwrap();
        let mut p = CertificateParams::new(Vec::<String>::new()).unwrap();
        p.is_ca = IsCa::Ca(BasicConstraints::Unconstrained);
        let ca = p.self_signed(&ca_key).unwrap();
        let srv_key = KeyPair::generate().unwrap();
        let srv = CertificateParams::new(vec!["localhost".to_string()])
            .unwrap()
            .signed_by(&srv_key, &ca, &ca_key)
            .unwrap();
        let cli_key = KeyPair::generate().unwrap();
        let cli = CertificateParams::new(vec!["spoolbook-client".to_string()])
            .unwrap()
            .signed_by(&cli_key, &ca, &ca_key)
            .unwrap();
        Pki {
            ca_pem: ca.pem(),
            ca_der: ca.der().clone(),
            server_chain: vec![srv.der().clone()],
            server_key: PrivateKeyDer::from_pem_slice(srv_key.serialize_pem().as_bytes()).unwrap(),
            client_pem: format!("{}{}", cli.pem(), cli_key.serialize_pem()),
        }
    }

    /// One-connection TLS syslog listener; returns what it read (or "" on a
    /// failed handshake).
    fn serve(pki: &Pki, require_client: bool) -> (u16, thread::JoinHandle<String>) {
        let provider = Arc::new(rustls::crypto::ring::default_provider());
        let b = ServerConfig::builder_with_provider(provider.clone())
            .with_safe_default_protocol_versions()
            .unwrap();
        let b = if require_client {
            let mut roots = RootCertStore::empty();
            roots.add(pki.ca_der.clone()).unwrap();
            b.with_client_cert_verifier(
                WebPkiClientVerifier::builder_with_provider(Arc::new(roots), provider)
                    .build()
                    .unwrap(),
            )
        } else {
            b.with_no_client_auth()
        };
        let cfg = Arc::new(
            b.with_single_cert(pki.server_chain.clone(), pki.server_key.clone_key())
                .unwrap(),
        );
        let l = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = l.local_addr().unwrap().port();
        let h = thread::spawn(move || {
            let (sock, _) = l.accept().unwrap();
            sock.set_read_timeout(Some(std::time::Duration::from_secs(5)))
                .unwrap();
            let mut s = StreamOwned::new(ServerConnection::new(cfg).unwrap(), sock);
            let mut buf = Vec::new();
            let mut chunk = [0u8; 4096];
            loop {
                match s.read(&mut chunk) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => buf.extend_from_slice(&chunk[..n]),
                }
            }
            String::from_utf8_lossy(&buf).into_owned()
        });
        (port, h)
    }

    fn dest(port: u16, tls: TlsOptions) -> Destination {
        Destination {
            id: "siem".into(),
            name: "SIEM".into(),
            enabled: true,
            host: "127.0.0.1".into(),
            port,
            transport: TransportKind::Tls,
            format: Format::Rfc5424,
            min_severity: Severity::Debug,
            categories: vec![],
            tls: Some(tls),
            secret_ref: None,
        }
    }

    #[test]
    fn delivers_over_tls_to_a_pinned_private_ca() {
        let pki = pki();
        let (port, h) = serve(&pki, false);
        let d = dest(
            port,
            TlsOptions {
                ca_pem: Some(pki.ca_pem.clone()),
                server_name: Some("localhost".into()),
                client_cert_ref: None,
            },
        );
        let mut t = connect(&d).expect("TLS connect");
        t.send(b"11 hello world").unwrap();
        drop(t);
        assert_eq!(h.join().unwrap(), "11 hello world");
    }

    #[test]
    fn rejects_a_server_from_another_ca() {
        let pki = pki();
        let other = pki_ca_only();
        let (port, h) = serve(&pki, false);
        let d = dest(
            port,
            TlsOptions {
                ca_pem: Some(other),
                server_name: Some("localhost".into()),
                client_cert_ref: None,
            },
        );
        let err = connect(&d).err().expect("must not trust a different CA");
        assert!(err.to_string().contains("handshake"), "{err}");
        assert_eq!(h.join().unwrap(), "");
    }

    #[test]
    fn rejects_a_wrong_server_name() {
        let pki = pki();
        let (port, h) = serve(&pki, false);
        let d = dest(
            port,
            TlsOptions {
                ca_pem: Some(pki.ca_pem.clone()),
                server_name: Some("siem.example".into()),
                client_cert_ref: None,
            },
        );
        assert!(connect(&d).is_err());
        assert_eq!(h.join().unwrap(), "");
    }

    #[test]
    fn mutual_tls_uses_the_identity_from_the_loader() {
        let _g = LOADER_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let pki = pki();
        let client_pem = pki.client_pem.clone();
        set_identity_loader(Some(Arc::new(move |r: &str| {
            if r == "siem" {
                Ok(client_pem.clone())
            } else {
                Err("no such identity".into())
            }
        })));
        let (port, h) = serve(&pki, true);
        let d = dest(
            port,
            TlsOptions {
                ca_pem: Some(pki.ca_pem.clone()),
                server_name: Some("localhost".into()),
                client_cert_ref: Some("siem".into()),
            },
        );
        let mut t = connect(&d).expect("mTLS connect");
        t.send(b"2 ok").unwrap();
        drop(t);
        assert_eq!(h.join().unwrap(), "2 ok");

        // Without a client certificate the server refuses the session.
        let (port, h) = serve(&pki, true);
        let d = dest(
            port,
            TlsOptions {
                ca_pem: Some(pki.ca_pem.clone()),
                server_name: Some("localhost".into()),
                client_cert_ref: None,
            },
        );
        if let Ok(mut t) = connect(&d) {
            // TLS 1.3 may finish the client side before the server checks the
            // certificate; the server must still read nothing.
            let _ = t.send(b"2 no");
        }
        assert_eq!(h.join().unwrap(), "");
        set_identity_loader(None);
    }

    #[test]
    fn bad_pem_is_explained() {
        assert!(parse_identity("not a pem")
            .unwrap_err()
            .to_string()
            .contains("no CERTIFICATE"));
        let pki = pki();
        let cert_only: String = pki
            .client_pem
            .split("-----BEGIN PRIVATE KEY-----")
            .next()
            .unwrap()
            .to_string();
        assert!(parse_identity(&cert_only)
            .unwrap_err()
            .to_string()
            .contains("no private key"));
        assert!(parse_identity(&pki.client_pem).is_ok());
        let err = client_config(
            Some(&TlsOptions {
                ca_pem: Some("junk".into()),
                server_name: None,
                client_cert_ref: None,
            }),
            None,
        )
        .unwrap_err();
        assert!(err.to_string().contains("CA certificate"), "{err}");
    }

    fn pki_ca_only() -> String {
        let k = KeyPair::generate().unwrap();
        let mut p = CertificateParams::new(Vec::<String>::new()).unwrap();
        p.is_ca = IsCa::Ca(BasicConstraints::Unconstrained);
        p.self_signed(&k).unwrap().pem()
    }
}
