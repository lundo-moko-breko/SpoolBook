//! The list of checked plug-ins. It is one file on GitHub, signed with
//! SpoolBook's update key on the maintainer's Mac, so nobody who gets into the
//! GitHub account can add to it (docs/PLUGINS.md).

use std::collections::BTreeMap;

use base64::Engine;
use serde::{Deserialize, Serialize};

use crate::manifest::{version, Manifest};
use crate::package::{sha256, Package};

const KIND: &str = "spoolbook-plugins";
/// Where the list and the packed plug-ins are.
pub const HOME: &str = "https://github.com/lundo-moko-breko/SpoolBook/releases/download/plugins/";
pub const FILE: &str = "plugins.json";

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct List {
    /// Always "spoolbook-plugins", so nothing else signed with the key passes for a list.
    pub kind: String,
    /// Goes up with each list. An older one is never taken for new.
    pub serial: u64,
    /// Ones made for a newer SpoolBook are left out, so the rest, and what is
    /// withdrawn, still counts.
    #[serde(deserialize_with = "readable")]
    pub plugins: Vec<Entry>,
    /// Ones that must not run any more.
    #[serde(default, deserialize_with = "called_back")]
    pub withdrawn: Vec<Withdrawn>,
}

fn readable<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Vec<Entry>, D::Error> {
    Ok(Vec::<serde_json::Value>::deserialize(d)?.into_iter().filter_map(|v| serde_json::from_value::<Entry>(v).ok()).filter(|e| e.manifest.api == 1).collect())
}

/// A newer SpoolBook may write more in these, or write it differently. What
/// can't be read then withdraws more, never less.
fn called_back<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Vec<Withdrawn>, D::Error> {
    let text = |v: &serde_json::Value, k: &str| v.get(k).and_then(|x| x.as_str()).map(String::from);
    Ok(Vec::<serde_json::Value>::deserialize(d)?
        .iter()
        .filter_map(|v| Some(Withdrawn { id: text(v, "id")?, up_to: text(v, "up_to").filter(|u| version(u).is_some()), why: text(v, "why").unwrap_or_else(|| "A problem was found with it.".into()) }))
        .collect())
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Entry {
    pub manifest: Manifest,
    /// Of the packed file.
    pub sha256: String,
    pub size: u64,
    /// Filaments in it.
    #[serde(default)]
    pub filaments: usize,
    #[serde(default)]
    pub enchantments: usize,
    /// README.md, so it can be read before installing.
    #[serde(default)]
    pub readme: String,
    /// A data: address.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
}

/// Strict where it is written, in withdrawn.json, so a typing mistake shows.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Withdrawn {
    pub id: String,
    /// Versions up to this one. Left out: all of them.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub up_to: Option<String>,
    pub why: String,
}

impl Withdrawn {
    pub fn covers(&self, m: &Manifest) -> bool {
        self.id == m.id && self.up_to.as_deref().is_none_or(|v| version(&m.version) <= version(v))
    }
}

impl Entry {
    pub fn new(p: &Package, packed: &[u8]) -> Entry {
        Entry {
            manifest: p.manifest.clone(),
            sha256: sha256(packed),
            size: packed.len() as u64,
            filaments: p.count("reagents/"),
            enchantments: p.count("enchantments/"),
            readme: p.files.get("README.md").map(|b| String::from_utf8_lossy(b).into_owned()).unwrap_or_default(),
            icon: icon(&p.files),
        }
    }

    pub fn file(&self) -> String {
        file_name(&self.manifest)
    }

    /// Checks a download against the list.
    pub fn open(&self, packed: &[u8]) -> Result<Package, String> {
        if sha256(packed) != self.sha256 {
            return Err("The download isn't the plug-in that was checked, so it was thrown away. Nothing was installed.".into());
        }
        let p = Package::from_bytes(packed).map_err(|e| e.join("\n"))?;
        if p.manifest != self.manifest {
            return Err("The download doesn't match the list, so it was thrown away. Nothing was installed.".into());
        }
        Ok(p)
    }
}

pub fn file_name(m: &Manifest) -> String {
    format!("{}-{}.{}", m.id, m.version, crate::package::EXTENSION)
}

/// Its icon, for showing as a picture.
pub fn icon(files: &BTreeMap<String, Vec<u8>>) -> Option<String> {
    [("icon.svg", "image/svg+xml"), ("icon.png", "image/png")]
        .into_iter()
        .find_map(|(f, mime)| Some(format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(files.get(f)?))))
}

impl List {
    pub fn new(serial: u64, mut plugins: Vec<Entry>, withdrawn: Vec<Withdrawn>) -> List {
        plugins.sort_by(|a, b| a.manifest.id.cmp(&b.manifest.id));
        List { kind: KIND.into(), serial, plugins, withdrawn }
    }

    /// Reads a list that is signed with the key and isn't older than one seen before.
    pub fn verify(bytes: &[u8], signature: &str, public_key: &str, seen: u64) -> Result<List, String> {
        let no = |_| "The list of plug-ins isn't signed by SpoolBook, so it wasn't used.".to_string();
        let text = |b64: &str| {
            let b = base64::engine::general_purpose::STANDARD.decode(b64.trim()).map_err(|e| e.to_string())?;
            String::from_utf8(b).map_err(|e| e.to_string())
        };
        let key = minisign_verify::PublicKey::decode(&text(public_key).map_err(no)?).map_err(|e| no(e.to_string()))?;
        let sig = minisign_verify::Signature::decode(&text(signature).map_err(no)?).map_err(|e| no(e.to_string()))?;
        key.verify(bytes, &sig, false).map_err(|e| no(e.to_string()))?;
        let list: List = serde_json::from_slice(bytes).map_err(|_| "This list of plug-ins needs a newer SpoolBook.".to_string())?;
        if list.kind != KIND {
            return Err("That file isn't a list of plug-ins.".into());
        }
        if list.serial < seen {
            return Err("GitHub sent an older list of plug-ins than last time, so it wasn't used.".into());
        }
        Ok(list)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn takes_only_a_signed_list_that_is_not_older() {
        let b64 = |s: String| base64::engine::general_purpose::STANDARD.encode(s);
        let kp = minisign::KeyPair::generate_unencrypted_keypair(minisign::KeyAlgorithm::Ed25519).unwrap();
        let public = b64(kp.pk.to_box().unwrap().to_string());
        let sign = |b: &[u8]| b64(minisign::sign(None, &kp.sk, b, None, None).unwrap().to_string());

        let bytes = serde_json::to_vec(&List::new(5, vec![], vec![])).unwrap();
        let sig = sign(&bytes);
        assert_eq!(List::verify(&bytes, &sig, &public, 5).unwrap().serial, 5);
        assert!(List::verify(&bytes, &sig, &public, 6).unwrap_err().contains("older"));

        let changed = serde_json::to_vec(&List::new(9, vec![], vec![])).unwrap();
        assert!(List::verify(&changed, &sig, &public, 0).unwrap_err().contains("signed"));
        let other = minisign::KeyPair::generate_unencrypted_keypair(minisign::KeyAlgorithm::Ed25519).unwrap();
        assert!(List::verify(&bytes, &sig, &b64(other.pk.to_box().unwrap().to_string()), 0).is_err());
        assert!(List::verify(&bytes, "", &public, 0).is_err());

        // Something else signed with the same key.
        let update = br#"{"kind":"update","serial":99,"plugins":[]}"#;
        assert!(List::verify(update, &sign(update), &public, 0).is_err());
    }

    #[test]
    fn one_for_a_newer_spoolbook_does_not_hide_the_rest() {
        let entry = |more: &str| {
            let mut m = serde_json::json!({ "api": 1, "id": "test-one", "name": "Test one", "version": "1.0.0", "summary": "Tests", "author": { "name": "Lundo" }, "license": "MIT" });
            if !more.is_empty() {
                m[more] = serde_json::json!(true);
            }
            serde_json::json!({ "manifest": m, "sha256": "", "size": 1 })
        };
        let l: List = serde_json::from_value(serde_json::json!({ "kind": KIND, "serial": 2, "plugins": [entry("streams"), entry("")], "testing": [], "withdrawn": [{ "id": "bad-one", "why": "x", "only_on": ["windows"] }, { "id": "bad-two", "up_to": { "major": 2 } }] })).unwrap();
        assert_eq!((l.plugins.len(), l.withdrawn.len()), (1, 2));
        assert_eq!(l.withdrawn[1].up_to, None, "all of it, when unsure");
        assert!(serde_json::from_str::<Withdrawn>(r#"{ "id": "bad-one", "why": "x", "upto": "1.0.0" }"#).is_err(), "a typing mistake in withdrawn.json");
    }
}
