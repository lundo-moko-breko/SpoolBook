//! Paired phones, tablets and Familiars. Only a hash of each device's token is kept, so
//! the file holds nothing that could be used to get in.

use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Device {
    pub id: String,
    pub name: String,
    pub paired_at: String,
    /// "familiar" for a helper computer or board, "viewer" for a wall screen,
    /// "slicer" for a slicer sending to one printer; none for a phone or tablet.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
    /// For a slicer key: the one printer it may send to and watch.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub printer: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_seen: Option<String>,
    #[serde(skip)]
    pub(crate) token_sha256: String,
}

#[derive(Serialize, Deserialize)]
struct Stored {
    #[serde(flatten)]
    device: Device,
    pub(crate) token_sha256: String,
}

pub(crate) struct Devices {
    path: PathBuf,
    list: Vec<Device>,
}

fn hash(token: &str) -> String {
    hex::encode(Sha256::digest(token.as_bytes()))
}

fn now() -> String {
    time::OffsetDateTime::now_utc().format(&time::format_description::well_known::Rfc3339).unwrap_or_default()
}

impl Devices {
    pub fn load(path: PathBuf) -> Devices {
        let list = std::fs::read(&path)
            .ok()
            .and_then(|b| serde_json::from_slice::<Vec<Stored>>(&b).ok())
            .unwrap_or_default()
            .into_iter()
            .map(|s| Device { token_sha256: s.token_sha256, ..s.device })
            .collect();
        Devices { path, list }
    }

    fn save(&self) -> Result<(), String> {
        if let Some(dir) = self.path.parent() {
            std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        }
        let stored: Vec<Stored> = self.list.iter().map(|d| Stored { device: d.clone(), token_sha256: d.token_sha256.clone() }).collect();
        let json = serde_json::to_vec_pretty(&stored).map_err(|e| e.to_string())?;
        std::fs::write(&self.path, json).map_err(|e| format!("Couldn't save the paired devices: {e}"))
    }

    pub fn list(&self) -> Vec<Device> {
        self.list.clone()
    }

    /// Adds a device and returns it with its token, which is shown only once.
    pub fn add(&mut self, name: &str, kind: Option<&str>) -> Result<(Device, String), String> {
        let token = crate::random_token(32);
        let device = Device { id: crate::random_token(8), name: name.to_string(), paired_at: now(), kind: kind.map(String::from), printer: None, last_seen: None, token_sha256: hash(&token) };
        self.list.push(device.clone());
        self.save()?;
        Ok((device, token))
    }

    /// A key for a slicer that sends to one printer. Replaces that printer's
    /// earlier slicer key, so a lost key stops working when a new one is made.
    pub fn add_slicer(&mut self, name: &str, printer: &str) -> Result<(Device, String), String> {
        self.list.retain(|d| !(d.kind.as_deref() == Some("slicer") && d.printer.as_deref() == Some(printer)));
        let token = crate::random_token(32);
        let device = Device { id: crate::random_token(8), name: name.to_string(), paired_at: now(), kind: Some("slicer".into()), printer: Some(printer.to_string()), last_seen: None, token_sha256: hash(&token) };
        self.list.push(device.clone());
        self.save()?;
        Ok((device, token))
    }

    /// The device a token belongs to, noting when it was last seen.
    pub fn check(&mut self, token: &str) -> Option<Device> {
        let h = hash(token);
        let d = self.list.iter_mut().find(|d| d.token_sha256 == h)?;
        d.last_seen = Some(now());
        Some(d.clone())
    }

    pub fn revoke(&mut self, id: &str) -> Result<(), String> {
        let before = self.list.len();
        self.list.retain(|d| d.id != id);
        if self.list.len() == before {
            return Err("That device isn't paired.".into());
        }
        self.save()
    }
}
