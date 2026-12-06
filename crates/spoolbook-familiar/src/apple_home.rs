//! Apple Home, on a Mac. Reading Apple Home takes Apple's HomeKit framework,
//! which only a Mac app (Mac Catalyst) can use, so a tiny companion app,
//! "SpoolBook Home", does it: it runs at login with no window, asks once for
//! Home access, and writes what it reads to `apple-home.json` in the
//! Familiar's folder every minute. The Familiar reads that file.

use std::path::Path;

use serde::Deserialize;
use spoolbook_sensors::Sensor;

pub const FILE: &str = "apple-home.json";
/// The Home reader's bundle id.
pub const BUNDLE_ID: &str = "app.spoolbook.home";
/// Older than this, the Home reader is taken to be stopped.
const STALE_S: i64 = 15 * 60;

#[derive(Debug, Deserialize)]
struct HomeFile {
    /// When it was written (UTC).
    t: String,
    /// "ok", "denied" (Home access turned off), "no-homes", "starting".
    #[serde(default)]
    status: String,
    #[serde(default)]
    sensors: Vec<HomeSensor>,
}

#[derive(Debug, Deserialize)]
struct HomeSensor {
    /// HomeKit's id for the accessory (stable for this app).
    uuid: String,
    name: String,
    #[serde(default)]
    room: Option<String>,
    #[serde(default)]
    home: Option<String>,
    #[serde(default)]
    manufacturer: Option<String>,
    #[serde(default)]
    model: Option<String>,
    #[serde(default)]
    temperature_c: Option<f64>,
    #[serde(default)]
    humidity_pct: Option<f64>,
    #[serde(default)]
    battery_low: Option<bool>,
}

/// Seconds between an RFC 3339 time and now.
fn age_s(t: &str) -> Option<i64> {
    let then = time::OffsetDateTime::parse(t, &time::format_description::well_known::Rfc3339).ok()?;
    Some((time::OffsetDateTime::now_utc() - then).whole_seconds())
}

/// Temperature and humidity sensors in Apple Home, or a note on why not.
pub fn read(dir: &Path) -> Result<Vec<Sensor>, String> {
    let path = dir.join(FILE);
    let Ok(bytes) = std::fs::read(&path) else {
        start_reader();
        return Err("Apple Home: the SpoolBook Home reader hasn't run yet. Open it once to allow Home access.".into());
    };
    let f: HomeFile = serde_json::from_slice(&bytes).map_err(|e| format!("Apple Home: couldn't read {FILE}: {e}"))?;
    if age_s(&f.t).map(|a| a > STALE_S).unwrap_or(true) {
        start_reader();
        return Err("Apple Home: the SpoolBook Home reader has stopped. Starting it again.".into());
    }
    match f.status.as_str() {
        "denied" => return Err("Apple Home: Home access is off for SpoolBook Home. Turn it on in System Settings, Privacy & Security, Home.".into()),
        "no-homes" => return Err("Apple Home: this Mac's Apple account has no homes.".into()),
        _ => {}
    }
    Ok(f.sensors.into_iter().filter(|s| s.temperature_c.is_some() || s.humidity_pct.is_some()).map(to_sensor).collect())
}

fn to_sensor(s: HomeSensor) -> Sensor {
    let id: String = s.uuid.to_lowercase().chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-').collect();
    // "Garage · Meross sensor" reads better in a list of many rooms.
    let name = match s.room.as_deref().filter(|r| !r.is_empty() && !s.name.contains(*r)) {
        Some(r) => format!("{r} · {}", s.name),
        None => s.name,
    };
    let _ = s.home;
    Sensor { id: format!("apple-home:{id}"), name, maker: s.manufacturer, model: s.model, temperature_c: s.temperature_c, humidity_pct: s.humidity_pct, battery_low: s.battery_low }
}

/// Starts the Home reader in the background if it's installed (Mac only).
fn start_reader() {
    #[cfg(target_os = "macos")]
    {
        let _ = std::process::Command::new("/usr/bin/open").args(["-g", "-j", "-b", BUNDLE_ID]).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null()).status();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_fresh_file_and_names_rooms() {
        let d = tempfile::tempdir().unwrap();
        let t = time::OffsetDateTime::now_utc().format(&time::format_description::well_known::Rfc3339).unwrap();
        let f = serde_json::json!({ "t": t, "status": "ok", "sensors": [
            { "uuid": "ABC-123", "name": "Meross sensor", "room": "Garage", "manufacturer": "Meross", "model": "MS100", "temperature_c": 18.5, "humidity_pct": 41.0 },
            { "uuid": "LIGHT-1", "name": "Lamp", "room": "Garage" }
        ]});
        std::fs::write(d.path().join(FILE), f.to_string()).unwrap();
        let s = read(d.path()).unwrap();
        assert_eq!(s.len(), 1);
        assert_eq!(s[0].id, "apple-home:abc-123");
        assert_eq!(s[0].name, "Garage · Meross sensor");
        assert_eq!(s[0].humidity_pct, Some(41.0));
    }

    #[test]
    fn explains_stale_or_denied() {
        let d = tempfile::tempdir().unwrap();
        assert!(read(d.path()).unwrap_err().contains("hasn't run"));
        std::fs::write(d.path().join(FILE), r#"{"t":"2020-01-01T00:00:00Z","status":"ok"}"#).unwrap();
        assert!(read(d.path()).unwrap_err().contains("stopped"));
        let t = time::OffsetDateTime::now_utc().format(&time::format_description::well_known::Rfc3339).unwrap();
        std::fs::write(d.path().join(FILE), format!(r#"{{"t":"{t}","status":"denied"}}"#)).unwrap();
        assert!(read(d.path()).unwrap_err().contains("Privacy"));
    }
}
