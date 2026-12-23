//! Scrying: live printer status (spec §6, "Scrying"). Read-only: nothing here
//! sends a command that changes what a printer does.
//!
//! Moonraker (Klipper, including Rinkhals on Anycubic printers and Creality's
//! open Klipper) is the first route. Each printer kind turns what it reports
//! into the same [`Live`] shape, so the app shows every printer the same way.

pub mod anycubic;
pub mod bambu;
pub mod camera;
pub mod moonraker;
pub mod net;

use serde::{Deserialize, Serialize};

/// How to reach a printer, from the printer record's `scrying` field.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Route {
    /// `moonraker`, `bambu` or `anycubic` (LAN Mode); `octoprint`, `prusalink` later.
    pub kind: String,
    /// Address, with an optional port ("192.168.1.50" or "printer.home.lan:7125").
    /// Unset: the printer's linked network address.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub host: Option<String>,
    /// Bambu: the printer's serial number. Unset: the one found on the network.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub serial: Option<String>,
    /// Bambu: the fingerprint of the printer's certificate, trusted on first use.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pin: Option<String>,
}

/// One printer's state right now, the same for every kind of printer.
#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
pub struct Live {
    /// The printer answered.
    pub online: bool,
    /// `idle`, `printing`, `paused`, `complete`, `cancelled`, `error` or `offline`.
    pub state: String,
    /// What the printer says, e.g. an error or "Printer is ready".
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    /// The file being printed (or last printed), as the printer names it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub file: Option<String>,
    /// 0 to 1.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub progress: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub layer: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub layers: Option<u32>,
    /// Seconds spent printing (not counting pauses).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub elapsed_s: Option<f64>,
    /// Seconds left, estimated.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub remaining_s: Option<f64>,
    /// Filament used by this print so far, in mm and (where the printer says) grams.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub used_mm: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub used_g: Option<f64>,
    /// The slicer's filament total for the whole print, in grams.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub total_g: Option<f64>,
    /// Temperatures: one per nozzle, the bed, the chamber where there is one.
    pub temps: Vec<Temp>,
    /// Filament slots the printer reports (ACE, AMS, MMU gates).
    pub slots: Vec<Slot>,
    /// The slot feeding the nozzle now, where known (0-based).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub active_slot: Option<u32>,
    /// The printer has a camera snapshot to show.
    pub camera: bool,
    /// The printer has a picture of the current file.
    pub thumbnail: bool,
    /// The printer's own name for itself and its model, where it says.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub firmware: Option<String>,
    /// The printer's light, where it can be switched: on or off.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub light: Option<bool>,
    /// Why it couldn't be read (offline, refused, not that kind of printer).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub problem: Option<String>,
    /// The printer's own id for the current job, where it gives one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub job_id: Option<String>,
    /// How the last job ended, where the printer still says (Anycubic LAN Mode).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_job: Option<Job>,
    /// How SpoolBook can start, pause and stop prints on this printer, if it can:
    /// `anycubic` (LAN Mode) or `moonraker`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub control: Option<String>,
    /// What the printer is doing within the print, in plain words: "Bed leveling",
    /// "Heating the bed", "Flow calibration", "Printing".
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stage: Option<String>,
    /// The print options the printer says it took for the current job (Anycubic LAN Mode).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub options: Vec<JobOption>,
    /// Fans the printer reports, and which SpoolBook can set.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub fans: Vec<Fan>,
    /// Filament units with their own sensors or dryer (ACE, AMS): one per unit.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub feeders: Vec<Feeder>,
    /// Toolhead position `[x, y, z]` in mm, where the printer reports it (Moonraker/Klipper).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub toolhead_pos: Option<[f64; 3]>,
    /// Whether the printer's current stage is idle (Bambu `stg_cur` < 0 or 255).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stage_idle: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
pub struct JobOption {
    pub name: String,
    pub on: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
pub struct Fan {
    /// What `set_fan` takes: `part`, `aux`, `box`, or a Klipper fan name.
    pub id: String,
    /// "Part cooling", "Aux", "Chamber".
    pub name: String,
    /// 0 to 100.
    pub pct: f64,
    /// SpoolBook can change it on this printer.
    #[serde(default)]
    pub settable: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
pub struct Feeder {
    /// The same name the slots carry in `unit` ("ACE", "ACE 2", "AMS").
    pub unit: String,
    /// The printer's number for the unit, from 0 (what drying commands take).
    pub id: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub temp: Option<f64>,
    /// Relative humidity in %, where the unit measures it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub humidity: Option<f64>,
    /// Set while the unit's dryer runs.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub drying: Option<Drying>,
    /// SpoolBook can start and stop its dryer.
    #[serde(default)]
    pub can_dry: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
pub struct Drying {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target: Option<f64>,
    /// Minutes left.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub remain_min: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Temp {
    /// `nozzle`, `nozzle 2`, `bed`, `chamber`.
    pub name: String,
    pub actual: f64,
    /// 0 or unset: off.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
pub struct Slot {
    /// 0-based.
    pub index: u32,
    /// `loaded`, `empty` or `unknown`.
    pub status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub material: Option<String>,
    /// `#rrggbb`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub vendor: Option<String>,
    /// A spool id the printer keeps for this slot (Spoolman-style), if any.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub spool_id: Option<String>,
    /// How much is left, 0 to 100, where the printer knows (Bambu AMS with Bambu spools).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub remain_pct: Option<f64>,
    /// The spool's own tag as the printer read it (Bambu tray UUID), for linking to a SpoolBook spool.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tag: Option<String>,
    /// Which unit the slot is in ("AMS", "AMS 2", "External spool").
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unit: Option<String>,
    /// The printer's filament preset id for the slot (Bambu tray_info_idx, e.g. "GFA00").
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preset_id: Option<String>,
}

/// One finished (or stopped) print from the printer's own history.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
pub struct Job {
    pub id: String,
    pub file: String,
    /// `completed`, `cancelled`, `error`, `in_progress`, `interrupted` or `klippy_shutdown` (Moonraker's words).
    pub status: String,
    /// Unix seconds.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub start: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub end: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub print_s: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub used_mm: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub used_g: Option<f64>,
}

impl Live {
    pub fn offline(problem: impl Into<String>) -> Live {
        Live { state: "offline".into(), problem: Some(problem.into()), ..Default::default() }
    }
}

/// "#rrggbb" from what printers send: "FF8800", "ff8800ff" (RGBA), "#ff8800".
pub fn color_hex(raw: &str) -> Option<String> {
    let s = raw.trim().trim_start_matches('#');
    if (s.len() == 6 || s.len() == 8) && s.chars().all(|c| c.is_ascii_hexdigit()) {
        Some(format!("#{}", s[..6].to_ascii_lowercase()))
    } else {
        None
    }
}

/// "192.168.1.5" → ("192.168.1.5", default); "host:7125" → ("host", 7125).
pub fn split_host(host: &str, default_port: u16) -> (String, u16) {
    let h = host.trim().trim_start_matches("http://").trim_start_matches("https://").trim_end_matches('/');
    if let Some((a, p)) = h.rsplit_once(':') {
        if !a.contains(':') {
            if let Ok(p) = p.parse() {
                return (a.to_string(), p);
            }
        }
    }
    (h.to_string(), default_port)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn colors() {
        assert_eq!(color_hex("FF8800").as_deref(), Some("#ff8800"));
        assert_eq!(color_hex("ff8800ff").as_deref(), Some("#ff8800"));
        assert_eq!(color_hex("#000000").as_deref(), Some("#000000"));
        assert_eq!(color_hex(""), None);
        assert_eq!(color_hex("red"), None);
    }

    #[test]
    fn hosts() {
        assert_eq!(split_host("192.168.1.5", 7125), ("192.168.1.5".into(), 7125));
        assert_eq!(split_host("printer.home.lan:80", 7125), ("printer.home.lan".into(), 80));
        assert_eq!(split_host("http://10.0.0.2:4409/", 7125), ("10.0.0.2".into(), 4409));
    }
}
