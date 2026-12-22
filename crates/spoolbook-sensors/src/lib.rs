//! Temperature and humidity sensors for SpoolBook's locations.
//!
//! First source: Homebridge, through its web interface's API (Config UI X,
//! usually port 8581). It lists every accessory Homebridge serves, including
//! ones bridged from other systems (a Meross hub, Alexa-only devices), with
//! their current values. Reading accessories needs Homebridge's "insecure
//! mode"; the person sets that in Homebridge.
//!
//! The person types the address and a login; the app keeps the login in the
//! OS keychain. Nothing here stores anything.

use std::collections::BTreeMap;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

pub mod ble;
pub use ble::{decode, BleDecode, BleReading};

#[cfg(feature = "radio")]
pub mod scan;

/// A Homebridge login, as the person typed it.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Login {
    pub username: String,
    pub password: String,
}

/// One sensor: an accessory with a temperature and/or humidity reading.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Sensor {
    /// Stable id: `homebridge:<bridge>:<accessory>`, or from a Familiar
    /// `apple-home:<accessory>` or `ble:<address>`.
    pub id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub maker: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub temperature_c: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub humidity_pct: Option<f64>,
    /// Battery low, if the sensor says.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub battery_low: Option<bool>,
}

/// Normalizes what the person typed: "homebridge.lan" → "http://homebridge.lan:8581".
pub fn normalize_url(input: &str) -> Result<String, String> {
    let t = input.trim().trim_end_matches('/');
    if t.is_empty() {
        return Err("Type Homebridge's address, like http://homebridge.local:8581".into());
    }
    let with_scheme = if t.starts_with("http://") || t.starts_with("https://") { t.to_string() } else { format!("http://{t}") };
    let after = with_scheme.split_once("://").map(|(_, r)| r).unwrap_or("");
    let host = after.split('/').next().unwrap_or("");
    if host.is_empty() || host.contains(' ') {
        return Err("That address doesn't look right. Try http://homebridge.local:8581".into());
    }
    // Homebridge's web interface listens on 8581 unless changed.
    let has_port = host.rsplit_once(':').map(|(_, p)| p.chars().all(|c| c.is_ascii_digit())).unwrap_or(false) && !host.ends_with(']');
    Ok(if has_port { with_scheme } else { with_scheme.replacen(host, &format!("{host}:8581"), 1) })
}

fn agent() -> ureq::Agent {
    ureq::AgentBuilder::new().timeout_connect(Duration::from_secs(5)).timeout(Duration::from_secs(15)).build()
}

/// A readable message from a failed Homebridge call.
fn explain(what: &str, e: ureq::Error) -> String {
    match e {
        ureq::Error::Status(code, resp) => {
            let body = resp.into_string().unwrap_or_default();
            let msg = serde_json::from_str::<Value>(&body).ok().and_then(|v| v.get("message").map(|m| match m {
                Value::String(s) => s.clone(),
                other => other.to_string(),
            }));
            if body.to_lowercase().contains("insecure") {
                return "Homebridge only shares accessories in its \"insecure mode\". Turn it on in Homebridge (Settings, Homebridge Settings, Insecure Mode), restart Homebridge, then test again.".into();
            }
            match code {
                401 | 403 if what == "login" => "Homebridge didn't accept that username and password.".into(),
                401 | 403 => "Homebridge turned SpoolBook away. Check the login under Settings, Homebridge.".into(),
                404 => format!("That address answered, but it isn't Homebridge's web interface ({what}). Its port is usually 8581."),
                _ => format!("Homebridge said {code}{}", msg.map(|m| format!(": {m}")).unwrap_or_default()),
            }
        }
        ureq::Error::Transport(t) => format!("Can't reach Homebridge at that address ({}). Is it on, and is this computer on the same network?", t.kind()),
    }
}

/// Signs in and returns a token. With no login, tries Homebridge's "no auth" mode.
fn token(agent: &ureq::Agent, url: &str, login: Option<&Login>) -> Result<String, String> {
    let resp = match login {
        Some(l) => agent.post(&format!("{url}/api/auth/login")).send_json(json!({ "username": l.username, "password": l.password })),
        None => agent.post(&format!("{url}/api/auth/noauth")).send_json(json!({})),
    }
    .map_err(|e| explain("login", e))?;
    let v: Value = resp.into_json().map_err(|e| format!("Homebridge's answer wasn't readable: {e}"))?;
    v.get("access_token").and_then(Value::as_str).map(String::from).ok_or_else(|| "Homebridge didn't hand back a sign-in token.".into())
}

/// Every temperature and humidity sensor Homebridge serves, with its values now.
pub fn homebridge_sensors(url: &str, login: Option<&Login>) -> Result<Vec<Sensor>, String> {
    let url = normalize_url(url)?;
    let agent = agent();
    let token = token(&agent, &url, login)?;
    let resp = agent.get(&format!("{url}/api/accessories")).set("Authorization", &format!("Bearer {token}")).call().map_err(|e| explain("accessories", e))?;
    let v: Value = resp.into_json().map_err(|e| format!("Homebridge's accessory list wasn't readable: {e}"))?;
    Ok(sensors_from(&v))
}

/// Groups Homebridge's services into sensors, one per accessory.
pub fn sensors_from(v: &Value) -> Vec<Sensor> {
    let mut out: BTreeMap<String, Sensor> = BTreeMap::new();
    for s in v.as_array().map(Vec::as_slice).unwrap_or_default() {
        let ty = s.get("type").and_then(Value::as_str).unwrap_or_default();
        let temp = value_of(s, "CurrentTemperature");
        let rh = value_of(s, "CurrentRelativeHumidity");
        let battery = value_of(s, "StatusLowBattery").map(|b| b != 0.0);
        if temp.is_none() && rh.is_none() && ty != "Battery" {
            continue;
        }
        let bridge = s.pointer("/instance/username").and_then(Value::as_str).unwrap_or("hb");
        let aid = s.get("aid").map(|a| a.to_string()).unwrap_or_else(|| s.get("uniqueId").and_then(Value::as_str).unwrap_or("?").to_string());
        let id = format!("homebridge:{bridge}:{aid}");
        let info = s.get("accessoryInformation");
        let text = |k: &str| info.and_then(|i| i.get(k)).and_then(Value::as_str).map(str::trim).filter(|t| !t.is_empty()).map(String::from);
        let e = out.entry(id.clone()).or_insert_with(|| Sensor {
            id,
            name: text("Name").or_else(|| s.get("serviceName").and_then(Value::as_str).map(String::from)).unwrap_or_else(|| "Sensor".into()),
            maker: text("Manufacturer"),
            model: text("Model"),
            temperature_c: None,
            humidity_pct: None,
            battery_low: None,
        });
        e.temperature_c = e.temperature_c.or(temp);
        e.humidity_pct = e.humidity_pct.or(rh);
        e.battery_low = e.battery_low.or(battery);
    }
    // An accessory with only a battery service isn't a sensor.
    out.into_values().filter(|s| s.temperature_c.is_some() || s.humidity_pct.is_some()).collect()
}

/// A characteristic's value from `values`, or from `serviceCharacteristics`.
fn value_of(s: &Value, key: &str) -> Option<f64> {
    if let Some(x) = s.get("values").and_then(|v| v.get(key)).and_then(Value::as_f64) {
        return Some(x);
    }
    s.get("serviceCharacteristics")?.as_array()?.iter().find(|c| c.get("type").and_then(Value::as_str) == Some(key))?.get("value")?.as_f64()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader, Read, Write};
    use std::net::TcpListener;

    #[test]
    fn urls() {
        assert_eq!(normalize_url("homebridge.lan").unwrap(), "http://homebridge.lan:8581");
        assert_eq!(normalize_url("http://192.168.1.20:8581/").unwrap(), "http://192.168.1.20:8581");
        assert_eq!(normalize_url("https://hb.example.com:443").unwrap(), "https://hb.example.com:443");
        assert!(normalize_url("  ").is_err());
    }

    fn sample() -> Value {
        json!([
            { "aid": 7, "type": "TemperatureSensor", "serviceName": "Garage Sensor", "instance": { "username": "0E:AA" },
              "accessoryInformation": { "Name": "Garage Sensor", "Manufacturer": "Meross", "Model": "MS100" },
              "values": { "CurrentTemperature": 18.4 } },
            { "aid": 7, "type": "HumiditySensor", "instance": { "username": "0E:AA" },
              "accessoryInformation": { "Name": "Garage Sensor" },
              "serviceCharacteristics": [ { "type": "CurrentRelativeHumidity", "value": 41 } ] },
            { "aid": 7, "type": "Battery", "instance": { "username": "0E:AA" }, "values": { "StatusLowBattery": 0 } },
            { "aid": 9, "type": "Lightbulb", "instance": { "username": "0E:AA" }, "values": { "On": 1 } }
        ])
    }

    #[test]
    fn groups_services_into_sensors() {
        let s = sensors_from(&sample());
        assert_eq!(s.len(), 1);
        assert_eq!(s[0].id, "homebridge:0E:AA:7");
        assert_eq!(s[0].name, "Garage Sensor");
        assert_eq!(s[0].maker.as_deref(), Some("Meross"));
        assert_eq!(s[0].temperature_c, Some(18.4));
        assert_eq!(s[0].humidity_pct, Some(41.0));
        assert_eq!(s[0].battery_low, Some(false));
    }

    /// A tiny stand-in for Homebridge: answers login and accessories.
    fn fake(insecure: bool) -> String {
        let l = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = l.local_addr().unwrap();
        std::thread::spawn(move || {
            for stream in l.incoming().take(2) {
                let mut stream = stream.unwrap();
                let mut r = BufReader::new(stream.try_clone().unwrap());
                let mut line = String::new();
                r.read_line(&mut line).unwrap();
                let mut len = 0;
                let mut auth = String::new();
                loop {
                    let mut h = String::new();
                    r.read_line(&mut h).unwrap();
                    if h == "\r\n" || h.is_empty() {
                        break;
                    }
                    let lower = h.to_lowercase();
                    if let Some(v) = lower.strip_prefix("content-length:") {
                        len = v.trim().parse().unwrap();
                    }
                    if lower.starts_with("authorization:") {
                        auth = h.trim().to_string();
                    }
                }
                let mut body = vec![0; len];
                r.read_exact(&mut body).unwrap();
                let (code, out) = if line.starts_with("POST /api/auth/login") {
                    let b: Value = serde_json::from_slice(&body).unwrap();
                    if b["password"] == "right" { (200, json!({ "access_token": "t0k" }).to_string()) } else { (401, json!({ "message": "Unauthorized" }).to_string()) }
                } else if line.starts_with("GET /api/accessories") {
                    if !auth.ends_with("t0k") {
                        (401, "{}".into())
                    } else if insecure {
                        (200, sample().to_string())
                    } else {
                        (400, json!({ "message": "Homebridge must be running in insecure mode to view and control accessories from this plugin." }).to_string())
                    }
                } else {
                    (404, "{}".into())
                };
                let reason = if code == 200 { "OK" } else { "Err" };
                write!(stream, "HTTP/1.1 {code} {reason}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{out}", out.len()).unwrap();
            }
        });
        format!("http://{addr}")
    }

    #[test]
    fn reads_from_homebridge() {
        let url = fake(true);
        let s = homebridge_sensors(&url, Some(&Login { username: "spoolbook".into(), password: "right".into() })).unwrap();
        assert_eq!(s.len(), 1);
        assert_eq!(s[0].humidity_pct, Some(41.0));
    }

    #[test]
    fn explains_wrong_password_and_insecure_mode() {
        let e = homebridge_sensors(&fake(true), Some(&Login { username: "x".into(), password: "wrong".into() })).unwrap_err();
        assert!(e.contains("username and password"), "{e}");
        let e = homebridge_sensors(&fake(false), Some(&Login { username: "x".into(), password: "right".into() })).unwrap_err();
        assert!(e.contains("insecure mode"), "{e}");
    }
}
