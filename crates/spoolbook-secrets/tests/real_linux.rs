//! Against the real thing on Linux. Ignored by default: it needs a session bus with an
//! unlocked keyring, or none at all. The "Core" job in ci.yml runs both.
#![cfg(target_os = "linux")]

use keyring::credential::CredentialApi;
use keyring::keyutils::KeyutilsCredential;
use spoolbook_secrets::{Error, Secret};
use std::path::PathBuf;

const SERVICE: &str = "SpoolBook test";

/// Files with something in them (an empty one only notes "it's in the keyring").
fn files() -> usize {
    let dir = PathBuf::from(std::env::var_os("XDG_DATA_HOME").expect("set XDG_DATA_HOME to an empty folder")).join("spoolbook/secrets");
    std::fs::read_dir(dir).map(|d| d.filter(|f| f.as_ref().unwrap().metadata().unwrap().len() > 0).count()).unwrap_or(0)
}

fn round_trip() {
    let s = Secret::new(SERVICE, "code");
    assert_eq!(s.get(), Err(Error::NoEntry));
    s.set("1234").unwrap();
    assert_eq!(s.get().unwrap(), "1234");
    // What 0.4.1 kept in memory comes over.
    let old = KeyutilsCredential::new_with_target(None, SERVICE, "old").unwrap();
    old.set_password("5678").unwrap();
    assert_eq!(Secret::new(SERVICE, "old").get().unwrap(), "5678");
    assert!(old.get_password().is_err());
}

fn forget() {
    for name in ["code", "old"] {
        Secret::new(SERVICE, name).delete().unwrap();
        assert_eq!(Secret::new(SERVICE, name).get(), Err(Error::NoEntry));
    }
    assert_eq!(files(), 0);
}

#[test]
#[ignore = "needs an unlocked keyring"]
fn with_a_keyring() {
    round_trip();
    assert_eq!(files(), 0);
    // Asked directly, the desktop keyring itself has them.
    for (name, value) in [("code", "1234"), ("old", "5678")] {
        assert_eq!(keyring::Entry::new(SERVICE, name).unwrap().get_password().unwrap(), value);
    }
    forget();
}

#[test]
#[ignore = "needs a computer without a keyring"]
fn without_a_keyring() {
    round_trip();
    assert_eq!(files(), 2);
    forget();
}
