//! The person's own certificate for the Hub (`spoolbook_hub::OwnCert`): where
//! it is kept, and picking up a renewed one.
//!
//! Either SpoolBook keeps a copy, with the key in the keychain, or it follows
//! the files where they are, for a program that renews them.

use std::path::{Path, PathBuf};
use std::time::Duration;

use base64::Engine;
use serde::{Deserialize, Serialize};
use spoolbook_hub::{OwnCert, OwnCertInfo};
use tauri::State;

use crate::host::Host;
use crate::{err, save_settings, AppState, CmdResult, Secret, SecretError, KEYCHAIN_SERVICE};

const CHAIN: &str = "hub-own-cert.pem";
const LOOK_AGAIN: Duration = Duration::from_secs(60 * 60);
/// How long before it runs out this computer starts to say so.
const WARN_DAYS: i64 = 14;
/// Windows keeps at most 2560 bytes in one entry, less than some keys.
const PIECE: usize = if cfg!(windows) { 1000 } else { usize::MAX };

/// In this computer's settings: that there is one, and the files it follows.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub(crate) struct Saved {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    follow: Option<Files>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub(crate) struct Files {
    cert: PathBuf,
    key: PathBuf,
}

#[derive(Debug, Default, Serialize)]
pub(crate) struct HubCert {
    /// Whether one was set, also when it can't be used.
    set: bool,
    /// The one in use; only known while the Hub runs.
    #[serde(skip_serializing_if = "Option::is_none")]
    cert: Option<OwnCertInfo>,
    /// Addresses it answers at. For `*.` the person fills in the name.
    addresses: Vec<String>,
    /// The files it follows.
    #[serde(skip_serializing_if = "Option::is_none")]
    follows: Option<Files>,
    /// Why it isn't used, or why a renewed one wasn't taken.
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

// ---- the kept copy ---------------------------------------------------------

fn piece(i: usize) -> Secret {
    Secret::new(KEYCHAIN_SERVICE, &format!("own-cert-key-{i}"))
}

/// The pieces of a key; each says whether another follows.
fn split(key: &str, size: usize) -> Vec<String> {
    let b64 = base64::engine::general_purpose::STANDARD.encode(key);
    let all: Vec<&[u8]> = b64.as_bytes().chunks(size.min(b64.len().max(1))).collect();
    let last = all.len().saturating_sub(1);
    all.iter().enumerate().map(|(i, p)| format!("{}{}", if i == last { '.' } else { '+' }, String::from_utf8_lossy(p))).collect()
}

fn join(mut next: impl FnMut(usize) -> CmdResult<String>) -> CmdResult<String> {
    let mut b64 = String::new();
    for i in 0..64 {
        let p = next(i)?;
        b64.push_str(p.get(1..).unwrap_or_default());
        if !p.starts_with('+') {
            let key = base64::engine::general_purpose::STANDARD.decode(b64).map_err(err)?;
            return String::from_utf8(key).map_err(err);
        }
    }
    Err("The saved key is damaged.".into())
}

fn keep_key(key: &str) -> CmdResult<()> {
    for (i, p) in split(key, PIECE).iter().enumerate() {
        piece(i).set(p).map_err(|e| format!("Couldn't save the key: {e}"))?;
    }
    Ok(())
}

fn kept_key() -> CmdResult<String> {
    join(|i| {
        piece(i).get().map_err(|e| match e {
            SecretError::NoEntry => "The certificate's key is gone from this computer. Add the certificate again.".into(),
            e => format!("Couldn't read the certificate's key: {e}"),
        })
    })
}

fn forget_key() {
    for i in 0..if cfg!(windows) { 16 } else { 1 } {
        let _ = piece(i).delete();
    }
}

fn chain_file(state: &AppState) -> PathBuf {
    state.settings_path.parent().map(Path::to_path_buf).unwrap_or_default().join(CHAIN)
}

// ---- reading and using it --------------------------------------------------

/// Text files only, and never a big one: the person may choose anything.
fn read(path: &Path, what: &str) -> CmdResult<String> {
    let size = std::fs::metadata(path).map_err(|e| format!("Couldn't read the {what} file: {e}"))?.len();
    if size > 256 * 1024 {
        return Err(format!("That isn't a {what} file: it is too big."));
    }
    std::fs::read_to_string(path).map_err(|e| match e.kind() {
        std::io::ErrorKind::InvalidData => format!("The {what} file isn't a PEM file. SpoolBook can't read .pfx, .p12 or .der files yet."),
        _ => format!("Couldn't read the {what} file: {e}"),
    })
}

fn read_files(f: &Files) -> CmdResult<(String, String, OwnCert)> {
    let (chain, key) = (read(&f.cert, "certificate")?, read(&f.key, "key")?);
    let own = OwnCert::check(&chain, &key)?;
    Ok((chain, key, own))
}

fn saved(state: &AppState) -> Option<Saved> {
    state.settings.lock().unwrap().hub_cert.clone()
}

fn set_error(state: &AppState, e: Option<String>) {
    *state.hub_cert_error.lock().unwrap() = e;
}

/// Gives the running Hub the certificate that was set. If it can't be used,
/// the Hub goes on with what it has.
pub(crate) fn load(state: &AppState) {
    let Some(s) = saved(state) else { return };
    let own = match &s.follow {
        Some(f) => read_files(f).map(|(_, _, own)| own),
        None => read(&chain_file(state), "certificate").and_then(|chain| OwnCert::check(&chain, &kept_key()?)),
    };
    match own {
        Ok(own) => {
            // Removed or changed while this was reading.
            if saved(state).as_ref() == Some(&s) {
                if let Some(h) = state.hub.lock().unwrap().as_ref() {
                    h.set_own_cert(Some(own));
                }
                set_error(state, None);
            }
        }
        Err(e) => set_error(state, Some(e)),
    }
}

/// Picks up renewed files, and says when it runs out soon.
pub(crate) fn start(host: Host) {
    std::thread::spawn(move || {
        let mut said = None;
        loop {
            std::thread::sleep(LOOK_AGAIN);
            let state = host.state();
            if saved(state).is_some_and(|s| s.follow.is_some()) {
                load(state);
            }
            let info = state.hub.lock().unwrap().as_ref().and_then(|h| h.own_cert());
            let Some(info) = info else { continue };
            let days = (info.until - chrono::Utc::now().timestamp()).div_euclid(24 * 60 * 60);
            // Once a day.
            if days < WARN_DAYS && said != Some((info.until, days)) {
                said = Some((info.until, days));
                let body = if info.expired { "The Hub uses its own certificate again until you add a new one.".to_string() } else { format!("It runs out in {} days. Add a renewed one in Hub Settings.", days.max(1)) };
                let _ = host.notify("Your certificate for the Hub", &body);
            }
        }
    });
}

fn status(state: &AppState) -> HubCert {
    let Some(s) = saved(state) else { return HubCert::default() };
    let (cert, port) = match state.hub.lock().unwrap().as_ref() {
        Some(h) => (h.own_cert(), h.info.port),
        None => (None, 443),
    };
    let addresses = cert.as_ref().map(|c| addresses(c, port)).unwrap_or_default();
    HubCert { set: true, cert, addresses, follows: s.follow, error: state.hub_cert_error.lock().unwrap().clone() }
}

fn addresses(c: &OwnCertInfo, port: u16) -> Vec<String> {
    let port = if port == 443 { String::new() } else { format!(":{port}") };
    c.names.iter().filter(|n| !c.expired && !c.kept_by_hub.contains(n)).map(|n| format!("https://{n}{port}")).collect()
}

// ---- commands (this computer's window only) ---------------------------------

#[tauri::command]
pub(crate) fn hub_cert_status(state: State<'_, std::sync::Arc<AppState>>) -> HubCert {
    status(&state)
}

/// Looks at the two files and saves nothing.
#[tauri::command]
pub(crate) fn hub_cert_check(state: State<'_, std::sync::Arc<AppState>>, cert: PathBuf, key: PathBuf) -> CmdResult<OwnCertInfo> {
    check(&state, &Files { cert, key }).map(|(_, _, _, info)| info)
}

fn check(state: &AppState, f: &Files) -> CmdResult<(String, String, OwnCert, OwnCertInfo)> {
    let (chain, key, own) = read_files(f)?;
    let hub = state.hub.lock().unwrap();
    let info = hub.as_ref().ok_or("Turn the Hub on first.")?.own_cert_info(&own);
    if info.names.iter().all(|n| info.kept_by_hub.contains(n)) {
        return Err(format!("Your paired phones and computers already use {}, and they only trust the Hub's own certificate there. Use a certificate for another name.", info.names.join(", ")));
    }
    Ok((chain, key, own, info))
}

/// Uses them from now on. With `follow` it reads the files again when they
/// change; otherwise SpoolBook keeps a copy and they can go.
#[tauri::command]
pub(crate) async fn hub_cert_set(host: State<'_, Host>, cert: PathBuf, key: PathBuf, follow: bool) -> CmdResult<HubCert> {
    let state = host.shared();
    tauri::async_runtime::spawn_blocking(move || {
        let files = Files { cert, key };
        let (chain, key, own, _) = check(&state, &files)?;
        if follow {
            forget_key();
            let _ = std::fs::remove_file(chain_file(&state));
        } else {
            keep_key(&key)?;
            let to = chain_file(&state);
            let part = to.with_extension("part");
            std::fs::write(&part, chain).and_then(|_| std::fs::rename(&part, &to)).map_err(|e| format!("Couldn't save the certificate: {e}"))?;
        }
        change(&state, Some(Saved { follow: follow.then_some(files) }))?;
        if let Some(h) = state.hub.lock().unwrap().as_ref() {
            h.set_own_cert(Some(own));
        }
        set_error(&state, None);
        Ok(status(&state))
    })
    .await
    .map_err(err)?
}

/// Back to the Hub's own certificate for every name. Followed files stay.
#[tauri::command]
pub(crate) fn hub_cert_remove(state: State<'_, std::sync::Arc<AppState>>) -> CmdResult<HubCert> {
    change(&state, None)?;
    if let Some(h) = state.hub.lock().unwrap().as_ref() {
        h.set_own_cert(None);
    }
    set_error(&state, None);
    forget_key();
    let _ = std::fs::remove_file(chain_file(&state));
    Ok(status(&state))
}

fn change(state: &AppState, to: Option<Saved>) -> CmdResult<()> {
    let mut s = state.settings.lock().unwrap();
    let mut new = s.clone();
    new.hub_cert = to;
    save_settings(state, &new)?;
    *s = new;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_long_key_survives_being_split() {
        let key = "-----BEGIN PRIVATE KEY-----\n".to_string() + &"abcd".repeat(900);
        for size in [1000, usize::MAX] {
            let parts = split(&key, size);
            assert!(parts.iter().all(|p| size == usize::MAX || p.len() <= size + 1));
            assert_eq!(join(|i| parts.get(i).cloned().ok_or("gone".into())).unwrap(), key);
        }
        // A piece is missing.
        let parts = split(&key, 1000);
        assert!(join(|i| parts.get(i).filter(|_| i != 1).cloned().ok_or("gone".into())).is_err());
    }

    #[test]
    fn shows_only_addresses_that_use_it() {
        let c = OwnCertInfo { names: vec!["*.example.com".into(), "desk.example.com".into(), "prints.example.com".into()], kept_by_hub: vec!["desk.example.com".into()], issuer: "Test".into(), until: 0, expired: false };
        assert_eq!(addresses(&c, 8443), ["https://*.example.com:8443", "https://prints.example.com:8443"]);
        assert_eq!(addresses(&c, 443)[1], "https://prints.example.com");
        assert!(addresses(&OwnCertInfo { expired: true, ..c }, 443).is_empty());
    }

    #[test]
    fn a_wrong_file_is_refused_in_plain_words() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("cert.pfx");
        std::fs::write(&p, [0u8, 159, 146, 150]).unwrap();
        assert!(read(&p, "certificate").unwrap_err().contains("isn't a PEM file"));
        std::fs::write(&p, vec![b'a'; 300_000]).unwrap();
        assert!(read(&p, "certificate").unwrap_err().contains("too big"));
    }
}
