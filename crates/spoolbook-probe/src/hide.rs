//! Takes private details out of what a printer said, before anyone sees it.
//!
//! Two nets, because a printer nobody has tried can call things anything:
//! by the field's name (serials, tokens, Wi-Fi, file names…), and by what the
//! value looks like (addresses, emails, long codes) wherever it turns up.
//! When unsure, it hides. The person still reads the result before sharing it.

use std::net::IpAddr;

use serde_json::{Map, Value};
use spoolbook_scrying::net::is_private_ip;

pub const HIDDEN: &str = "(hidden)";

/// Endings that mark the name of something the person printed.
const FILES: &[&str] = &[".gcode", ".bgcode", ".gco", ".gx", ".3mf", ".stl", ".obj", ".step", ".goo", ".ctb"];

/// Field names, lowercase without `_`, `-` and spaces, that are hidden whatever they hold.
const EXACT: &[&str] = &[
    "sn", "cn", "usn", "ip", "mac", "id", "uid", "did", "host", "file", "path", "title", "dir", "job", "sign", "user", "owner", "mask", "gateway", "gw", "dns", "lat", "lon", "key", "jobname", "taskname",
];

/// Parts of field names that are hidden.
const PARTS: &[&str] = &[
    "token", "password", "passwd", "secret", "accesscode", "checkcode", "apikey", "auth", "cookie", "ssid", "wifi", "email", "phone", "username", "nickname", "printername", "serial", "deviceid", "devid", "mainboardid", "machineid",
    "uuid", "guid", "hostname", "macaddr", "ipaddr", "filename", "filepath", "gcodefile", "subtaskname", "projectid", "profileid", "taskid", "jobid", "taguid", "cloud", "account", "location", "timezone", "configfile",
];

fn plain(key: &str) -> String {
    key.chars().filter(|c| c.is_ascii_alphanumeric()).collect::<String>().to_ascii_lowercase()
}

fn private_key(key: &str) -> bool {
    let k = plain(key);
    EXACT.contains(&k.as_str()) || PARTS.iter().any(|p| k.contains(p))
}

/// The part of a field name to judge it by. An MQTT topic with a message under it
/// goes by its last step: "anycubic/anycubicCloud/…/info" isn't an account. What
/// the message holds is still looked through field by field.
fn name_of<'a>(key: &'a str, v: &Value) -> &'a str {
    match v {
        Value::Object(_) => key.rsplit('/').next().unwrap_or(key),
        _ => key,
    }
}

fn version_key(key: &str) -> bool {
    let k = plain(key);
    k.contains("ver") || k.contains("firmware") || k.contains("software")
}

/// Names worth looking for everywhere once a printer has said them: Klipper repeats
/// its hostname in places that aren't called that.
const NAMES: &[&str] = &["hostname", "nickname", "username", "ssid", "serial", "serialnumber", "sn", "mainboardid", "deviceid", "devname", "machinename"];
/// Factory names that say nothing about a person, and are also ordinary words here.
const COMMON: &[&str] = &["klipper", "moonraker", "localhost", "printer", "creality", "anycubic", "elegoo", "flashforge", "octopi", "octoprint", "mainsail", "mainsailos", "fluidd", "fluiddpi", "raspberrypi", "bambu", "none", "null", "unknown"];

/// The names in an answer, to hand to [`Hider::new`].
pub fn names_in(v: &Value, out: &mut Vec<String>) {
    match v {
        Value::Object(m) => {
            for (k, x) in m {
                match x {
                    Value::String(s) if NAMES.contains(&plain(k).as_str()) && s.trim().len() >= 4 && !COMMON.contains(&s.trim().to_ascii_lowercase().as_str()) => out.push(s.trim().to_string()),
                    _ => names_in(x, out),
                }
            }
        }
        Value::Array(a) => a.iter().for_each(|x| names_in(x, out)),
        Value::String(s) if s.trim_start().starts_with('{') => {
            if let Ok(v) = serde_json::from_str::<Value>(s) {
                names_in(&v, out);
            }
        }
        _ => {}
    }
}

/// What to hide besides the usual: the printer's address, serial, nickname, access code.
#[derive(Default)]
pub struct Hider {
    known: Vec<String>,
}

impl Hider {
    pub fn new(known: impl IntoIterator<Item = String>) -> Hider {
        let mut known: Vec<String> = known.into_iter().map(|k| k.trim().to_string()).filter(|k| k.chars().count() >= 3).collect();
        // Longest first, so a name inside another doesn't leave the rest behind.
        known.sort_by_key(|k| std::cmp::Reverse(k.len()));
        Hider { known }
    }

    pub fn value(&self, v: &Value) -> Value {
        self.at("", v)
    }

    fn at(&self, key: &str, v: &Value) -> Value {
        match v {
            Value::Object(m) => {
                let mut out = Map::new();
                for (k, x) in m {
                    // A private field holding a group ("location": {…}) is hidden whole.
                    let shown = if private_key(name_of(k, x)) && !blank(x) && !(k == "id" && counts(x)) { Value::String(HIDDEN.into()) } else { self.at(k, x) };
                    // Two names can turn into the same hidden one: keep both.
                    let base = self.text(k);
                    let mut name = base.clone();
                    let mut n = 2;
                    while out.contains_key(&name) {
                        name = format!("{base} {n}");
                        n += 1;
                    }
                    out.insert(name, shown);
                }
                Value::Object(out)
            }
            Value::Array(a) => Value::Array(a.iter().map(|x| self.at(key, x)).collect()),
            Value::String(s) => Value::String(self.string(s, version_key(key))),
            other => other.clone(),
        }
    }

    /// Free text: an error, a page title, a line of G-code answer.
    pub fn text(&self, s: &str) -> String {
        self.string(s, false)
    }

    fn string(&self, s: &str, version: bool) -> String {
        // JSON inside a string is common (Creality's boxsInfo): look inside it.
        let t = s.trim();
        if t.starts_with('{') || t.starts_with('[') {
            if let Ok(v) = serde_json::from_str::<Value>(t) {
                return self.value(&v).to_string();
            }
        }
        let mut s = s.to_string();
        for k in &self.known {
            s = replace_nocase(&s, k, HIDDEN);
        }
        let low = s.to_ascii_lowercase();
        if FILES.iter().any(|e| low.contains(e)) {
            return "(names a file)".into();
        }
        for home in ["/home/", "/users/", "\\users\\"] {
            if low.contains(home) {
                return "(names a folder)".into();
            }
        }
        let mut out = String::with_capacity(s.len());
        let mut word = String::new();
        for c in s.chars().chain(std::iter::once('\0')) {
            if c.is_alphanumeric() || "._:@-+".contains(c) {
                word.push(c);
                continue;
            }
            if !word.is_empty() {
                out.push_str(&hide_word(&word, version));
                word.clear();
            }
            if c != '\0' {
                out.push(c);
            }
        }
        out
    }
}

/// "id": 0 (or "0") is the first feeder box or slot, not anyone's number.
fn counts(v: &Value) -> bool {
    v.as_u64().or_else(|| v.as_str()?.parse().ok()).is_some_and(|n| n < 100)
}

fn blank(v: &Value) -> bool {
    match v {
        Value::Null | Value::Bool(_) => true,
        Value::String(s) => s.trim().is_empty(),
        Value::Array(a) => a.is_empty(),
        Value::Object(m) => m.is_empty(),
        Value::Number(_) => false,
    }
}

fn replace_nocase(s: &str, what: &str, with: &str) -> String {
    // ASCII lowercase keeps byte positions, so the found places fit the original.
    let (low, w) = (s.to_ascii_lowercase(), what.to_ascii_lowercase());
    let mut out = String::new();
    let mut from = 0;
    while let Some(i) = low[from..].find(&w) {
        out.push_str(&s[from..from + i]);
        out.push_str(with);
        from += i + w.len();
    }
    out.push_str(&s[from..]);
    out
}

fn is_mac(w: &str) -> bool {
    for sep in [':', '-'] {
        let p: Vec<&str> = w.split(sep).collect();
        if p.len() == 6 && p.iter().all(|x| x.len() == 2 && x.chars().all(|c| c.is_ascii_hexdigit())) {
            return true;
        }
    }
    w.len() == 12 && w.chars().all(|c| c.is_ascii_hexdigit()) && w.chars().any(|c| c.is_ascii_alphabetic()) && w.chars().any(|c| c.is_ascii_digit())
}

fn hide_word(w: &str, version: bool) -> String {
    let core = w.trim_matches(|c| ".:-+".contains(c));
    let hide = || w.replacen(core, HIDDEN, 1);
    if core.is_empty() {
        return w.to_string();
    }
    if core.contains('@') || is_mac(core) || core.split(|c: char| !c.is_ascii_alphanumeric()).any(is_mac) {
        return hide();
    }
    let low = core.to_ascii_lowercase();
    if [".local", ".lan", ".home"].iter().any(|e| low.ends_with(e) || low.contains(&format!("{e}:"))) {
        return hide();
    }
    let ip = core.parse::<IpAddr>().ok().or_else(|| core.rsplit_once(':').filter(|(a, p)| !a.contains(':') && p.parse::<u16>().is_ok()).and_then(|(a, _)| a.parse().ok()));
    if let Some(ip) = ip {
        // "2.6.0.7" is a firmware version as often as an address.
        return if version && !is_private_ip(ip) { w.to_string() } else { hide() };
    }
    // Serials, tokens, tag codes: long, with letters and digits, and no breaks.
    let longest = core.split(|c: char| !c.is_ascii_alphanumeric()).map(|p| (p.len(), p)).max().map(|(_, p)| p).unwrap_or("");
    let digits = longest.chars().filter(|c| c.is_ascii_digit()).count();
    if (longest.len() >= 14 && digits >= 4) || longest.len() >= 32 {
        return hide();
    }
    w.to_string()
}

/// Keeps a report readable: long lists and texts are cut, and say so.
pub fn shorten(v: Value) -> Value {
    const LIST: usize = 60;
    const TEXT: usize = 600;
    match v {
        Value::Array(mut a) => {
            let n = a.len();
            a.truncate(LIST);
            let mut a: Vec<Value> = a.into_iter().map(shorten).collect();
            if n > LIST {
                a.push(Value::String(format!("(and {} more)", n - LIST)));
            }
            Value::Array(a)
        }
        Value::Object(m) => Value::Object(m.into_iter().map(|(k, x)| (k, shorten(x))).collect()),
        Value::String(s) if s.chars().count() > TEXT => Value::String(s.chars().take(TEXT).collect::<String>() + " (cut)"),
        other => other,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn h() -> Hider {
        Hider::new(["192.168.1.50".into(), "Big Max".into(), "".into()])
    }

    #[test]
    fn private_fields_are_hidden_whatever_they_hold() {
        let v = h().value(&json!({
            "sn": "00M00A123", "accessCode": 12345678, "wifi_signal": "-50dBm", "ssid": "Home net", "net": { "ip": 838969536 },
            "tray_uuid": "ABC", "filename": "gift for mum.gcode", "hostname": "pi", "nozzle_temper": 210.5, "serial_empty": "", "light": true,
        }));
        for k in ["sn", "accessCode", "wifi_signal", "ssid", "tray_uuid", "filename", "hostname"] {
            assert_eq!(v[k], HIDDEN, "{k}");
        }
        assert_eq!(v["net"]["ip"], HIDDEN);
        assert_eq!(v["nozzle_temper"], 210.5);
        assert_eq!(v["serial_empty"], "");
        assert_eq!(v["light"], true);
    }

    #[test]
    fn private_values_are_hidden_wherever_they_are() {
        let t = |s: &str| h().text(s);
        assert_eq!(t("Lost big max at http://192.168.1.50:7125/x"), "Lost (hidden) at http://(hidden):7125/x");
        assert_eq!(t("from 10.0.4.7:80, ok"), "from (hidden), ok");
        assert_eq!(t("a4:cf:12:9b:01:ff"), HIDDEN);
        assert_eq!(t("K1-A4CF129B01FF"), "(hidden)");
        assert_eq!(t("ask me@example.com."), "ask (hidden).");
        assert_eq!(t("at printer.local"), "at (hidden)");
        assert_eq!(t("fe80::1"), HIDDEN);
        assert_eq!(t("Unable to open Gift Box.gcode"), "(names a file)");
        assert_eq!(t("/home/ana/klipper"), "(names a folder)");
        assert_eq!(t("code 01S00C123456789"), "code (hidden)");
    }

    #[test]
    fn what_helps_is_kept() {
        let v = h().value(&json!({ "software_version": "2.6.0.7", "firmware": "v0.12.0-85-gd785b396", "state": "printing", "text": "2.6.0.7", "sw_ver": "10.0.0.3" }));
        assert_eq!(v["software_version"], "2.6.0.7");
        assert_eq!(v["firmware"], "v0.12.0-85-gd785b396");
        assert_eq!(v["state"], "printing");
        assert_eq!(v["text"], HIDDEN);
        assert_eq!(v["sw_ver"], HIDDEN);
        assert_eq!(h().text("extruder: 210.0 of 215.0, 14:22:05"), "extruder: 210.0 of 215.0, 14:22:05");
    }

    #[test]
    fn looks_inside_json_text_and_names() {
        let v = h().value(&json!({ "boxsInfo": "{\"sn\":\"X1\",\"type\":\"PLA\"}", "printer/01S00C123456789": 1 }));
        assert_eq!(v["boxsInfo"], "{\"sn\":\"(hidden)\",\"type\":\"PLA\"}");
        assert_eq!(v["printer/(hidden)"], 1);
    }

    #[test]
    fn a_topic_doesnt_hide_its_whole_message() {
        let v = h().value(&json!({
            "anycubic/anycubicCloud/v1/web/printer/20029/<device>/info": { "type": "info", "data": { "ip": "192.168.1.50", "printerName": "Big Max", "state": "free", "project": { "filename": "gift.gcode" } } },
            "x/cloud/note": "plain text",
            "boxes": [{ "id": 1 }, { "id": 4711 }, { "id": "7" }, { "id": "x7" }],
            "home/wifi": { "name": "Home net" },
        }));
        let m = &v["anycubic/anycubicCloud/v1/web/printer/20029/<device>/info"]["data"];
        assert_eq!(m["state"], "free");
        for k in ["ip", "printerName"] {
            assert_eq!(m[k], HIDDEN, "{k}");
        }
        assert_eq!(m["project"]["filename"], HIDDEN);
        assert_eq!(v["boxes"], json!([{ "id": 1 }, { "id": HIDDEN }, { "id": "7" }, { "id": HIDDEN }]));
        assert_eq!(v["x/cloud/note"], HIDDEN);
        assert_eq!(v["home/wifi"], HIDDEN);
    }

    #[test]
    fn long_answers_are_cut_and_say_so() {
        let v = shorten(json!((0..100).collect::<Vec<_>>()));
        assert_eq!(v.as_array().unwrap().len(), 61);
        assert_eq!(v[60], "(and 40 more)");
    }
}
