//! The one door for data between SpoolBook and anything that isn't SpoolBook:
//! plug-ins today, the API later (spec §6h).
//!
//! - Out: each [`Read`] topic hands over a fixed list of fields. A field that
//!   isn't listed here never leaves, also when records gain new ones.
//! - In: each [`Write`] topic is one narrow change with its own strict shape.
//!   Unknown fields, odd numbers and overlong text are refused before anything
//!   is saved.
//!
//! This crate only knows shapes. Who may use a topic, and saving, is up to the
//! caller.

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

/// Goes up when a field is taken away or changes meaning. Adding one doesn't count.
pub const VERSION: u32 = 1;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Read {
    Spools,
    Filaments,
    Printers,
    Prints,
    Sensors,
    Places,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
pub enum Write {
    #[serde(rename = "spools.weight")]
    SpoolWeight,
    #[serde(rename = "sensors.readings")]
    SensorReadings,
    #[serde(rename = "notices")]
    Notices,
}

impl Read {
    pub const ALL: [Read; 6] = [Read::Spools, Read::Filaments, Read::Printers, Read::Prints, Read::Sensors, Read::Places];

    pub fn id(self) -> &'static str {
        match self {
            Read::Spools => "spools",
            Read::Filaments => "filaments",
            Read::Printers => "printers",
            Read::Prints => "prints",
            Read::Sensors => "sensors",
            Read::Places => "places",
        }
    }

    pub fn from_id(id: &str) -> Option<Read> {
        Read::ALL.into_iter().find(|t| t.id() == id)
    }

    /// What allowing it means, for the person who decides.
    pub fn words(self) -> &'static str {
        match self {
            Read::Spools => "See your spools: color, weight left, dates and where they are",
            Read::Filaments => "See the filaments you own and their temperatures",
            Read::Printers => "See your printers: name, model, and what they're doing now",
            Read::Prints => "See your print log, file names included",
            Read::Sensors => "See your temperature and humidity readings",
            Read::Places => "See your storage places",
        }
    }
}

impl Write {
    pub const ALL: [Write; 3] = [Write::SpoolWeight, Write::SensorReadings, Write::Notices];

    pub fn id(self) -> &'static str {
        match self {
            Write::SpoolWeight => "spools.weight",
            Write::SensorReadings => "sensors.readings",
            Write::Notices => "notices",
        }
    }

    pub fn from_id(id: &str) -> Option<Write> {
        Write::ALL.into_iter().find(|t| t.id() == id)
    }

    pub fn words(self) -> &'static str {
        match self {
            Write::SpoolWeight => "Change how much filament is left on a spool",
            Write::SensorReadings => "Add temperature and humidity readings from its own sensors",
            Write::Notices => "Put messages on your Notifications page",
        }
    }
}

// ---- out ---------------------------------------------------------------------

/// Copies `from` to `to` for each pair, leaving out what isn't there.
fn pick(v: &Value, fields: &[(&str, &str)]) -> Map<String, Value> {
    fields.iter().filter_map(|(from, to)| Some((to.to_string(), v.get(from).filter(|x| !x.is_null())?.clone()))).collect()
}

fn same<const N: usize>(names: [&'static str; N]) -> [(&'static str, &'static str); N] {
    names.map(|n| (n, n))
}

/// One of your spools. Left out: price, notes, barcodes and tags.
pub fn spool(record: &Value) -> Value {
    let mut o = pick(record, &[("id", "id"), ("reagent_id", "filament"), ("emptied", "used_up")]);
    o.extend(pick(record, &same(["color", "hex", "weight_g", "spool_weight_g", "remaining_g", "added", "opened", "dried"])));
    if let Some(l) = record.get("location").filter(|l| l.is_object()) {
        o.insert("location".into(), Value::Object(pick(l, &[("companion", "printer"), ("feed", "feed"), ("slot", "slot"), ("place", "place")])));
    }
    Value::Object(o)
}

/// A filament, from the catalog or your own.
pub fn filament(reagent: &Value) -> Value {
    let mut o = pick(reagent, &same(["id", "brand", "name", "family", "material", "diameter", "density", "chamber_temp"]));
    for (key, inner) in [
        ("nozzle_temp", &["min", "max", "recommended", "first_layer"][..]),
        ("bed_temp", &["default", "range", "textured_pei", "smooth_pei", "cool_plate", "engineering", "supertack"][..]),
        ("drying", &["temp", "hours", "max_c"][..]),
    ] {
        if let Some(v) = reagent.get(key).filter(|v| v.is_object()) {
            o.insert(key.into(), Value::Object(inner.iter().filter_map(|k| Some((k.to_string(), v.get(k).filter(|x| !x.is_null())?.clone()))).collect()));
        }
    }
    Value::Object(o)
}

/// A printer, with what it's doing now when that is known. Left out: its
/// address, serial number, access code, notes and the file it's printing.
pub fn printer(companion: &Value, live: Option<&Value>) -> Value {
    let mut o = pick(companion, &[("id", "id"), ("nickname", "name"), ("brand", "brand"), ("model", "model")]);
    if let Some(l) = live {
        o.extend(pick(l, &same(["online", "state", "progress", "layer", "layers", "elapsed_s", "remaining_s"])));
        if let Some(t) = l.get("temps").and_then(Value::as_array) {
            o.insert("temps".into(), t.iter().map(|t| Value::Object(pick(t, &same(["name", "actual", "target"])))).collect());
        }
    }
    Value::Object(o)
}

/// One print from the print log. Left out: notes, clients, costs and pictures.
pub fn print(record: &Value) -> Value {
    let mut o = pick(record, &[("id", "id"), ("companion", "printer")]);
    o.extend(pick(record, &same(["status", "verdict", "start", "end", "used_g"])));
    // The name only: a path can hold a person's name.
    if let Some(f) = record.get("file").and_then(Value::as_str) {
        o.insert("file".into(), json!(f.rsplit(['/', '\\']).next().unwrap_or(f)));
    }
    Value::Object(o)
}

/// A sensor's reading.
pub fn reading(r: &Value) -> Value {
    Value::Object(pick(r, &[("id", "sensor"), ("t", "at"), ("c", "temperature_c"), ("rh", "humidity_pct")]))
}

/// A storage place.
pub fn place(record: &Value) -> Value {
    Value::Object(pick(record, &same(["id", "name", "kind", "slots", "storage", "humidity_pct"])))
}

// ---- in ----------------------------------------------------------------------

/// Something sent to SpoolBook that passed every check.
#[derive(Debug, Clone, PartialEq)]
pub enum Incoming {
    SpoolWeight(SpoolWeight),
    SensorReadings(Vec<SensorReading>),
    Notice(Notice),
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SpoolWeight {
    /// The spool's id.
    pub spool: String,
    /// Grams of filament left, without the spool itself.
    pub remaining_g: f64,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SensorReading {
    /// The sender's own name for the sensor; always the same for the same one.
    pub sensor: String,
    /// What people see.
    pub name: String,
    #[serde(default)]
    pub temperature_c: Option<f64>,
    #[serde(default)]
    pub humidity_pct: Option<f64>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Level {
    #[default]
    Info,
    Warning,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Notice {
    /// The same key again replaces the earlier message.
    pub key: String,
    pub title: String,
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub level: Level,
}

/// Most sensors in one report.
pub const MAX_SENSORS: usize = 50;
/// More filament than any spool holds, in grams.
pub const MAX_SPOOL_G: f64 = 25_000.0;

/// Checks what came in for a topic. The error says what to fix, in words the
/// sender's maker can use.
pub fn check(topic: Write, v: Value) -> Result<Incoming, String> {
    let shape = |e: serde_json::Error| format!("{}: {e}", topic.id());
    match topic {
        Write::SpoolWeight => {
            let w: SpoolWeight = serde_json::from_value(v).map_err(shape)?;
            // Looked up among your spools, never used as a path.
            if w.spool.is_empty() || w.spool.len() > 200 || !w.spool.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c)) {
                return Err("spool must be a spool's id".into());
            }
            within("remaining_g", w.remaining_g, 0.0, MAX_SPOOL_G)?;
            Ok(Incoming::SpoolWeight(w))
        }
        Write::SensorReadings => {
            let mut list: Vec<SensorReading> = serde_json::from_value(v).map_err(shape)?;
            if list.is_empty() || list.len() > MAX_SENSORS {
                return Err(format!("sensors.readings: send 1 to {MAX_SENSORS} readings"));
            }
            let mut seen = std::collections::HashSet::new();
            for r in &mut list {
                key("sensor", &r.sensor, 40)?;
                if !seen.insert(r.sensor.clone()) {
                    return Err(format!("sensors.readings: {} is in the list twice", r.sensor));
                }
                r.name = line("name", &r.name, 80)?;
                if r.temperature_c.is_none() && r.humidity_pct.is_none() {
                    return Err(format!("sensors.readings: {} has no temperature or humidity", r.sensor));
                }
                if let Some(c) = r.temperature_c {
                    within("temperature_c", c, -60.0, 120.0)?;
                }
                if let Some(h) = r.humidity_pct {
                    within("humidity_pct", h, 0.0, 100.0)?;
                }
            }
            Ok(Incoming::SensorReadings(list))
        }
        Write::Notices => {
            let mut n: Notice = serde_json::from_value(v).map_err(shape)?;
            key("key", &n.key, 40)?;
            n.title = line("title", &n.title, 100)?;
            n.text = clean(&n.text);
            if n.text.chars().count() > 500 {
                return Err("text can be 500 characters at most".into());
            }
            Ok(Incoming::Notice(n))
        }
    }
}

/// Ids become parts of file names: lowercase letters, digits and single dashes inside.
pub fn is_key(s: &str, max: usize) -> bool {
    !s.is_empty()
        && s.len() <= max
        && !s.starts_with('-')
        && !s.ends_with('-')
        && !s.contains("--")
        && s.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

fn key(name: &str, s: &str, max: usize) -> Result<(), String> {
    if is_key(s, max) {
        return Ok(());
    }
    Err(format!("{name} must be lowercase letters, digits and dashes, {max} characters at most"))
}

fn within(name: &str, v: f64, min: f64, max: f64) -> Result<(), String> {
    if v.is_finite() && (min..=max).contains(&v) {
        return Ok(());
    }
    Err(format!("{name} must be a number from {min} to {max}"))
}

/// One line of text that isn't empty.
fn line(name: &str, s: &str, max: usize) -> Result<String, String> {
    let s = clean(&s.replace(['\n', '\r', '\t'], " "));
    if s.is_empty() || s.chars().count() > max {
        return Err(format!("{name} needs 1 to {max} characters"));
    }
    Ok(s)
}

/// Takes out characters people can't see, such as ones that turn text around
/// to make it read as something else.
pub fn clean(s: &str) -> String {
    let hidden = |c: char| {
        (c.is_control() && c != '\n') || matches!(c, '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2060}'..='\u{2069}' | '\u{feff}' | '\u{00ad}')
    };
    s.chars().filter(|c| !hidden(*c)).collect::<String>().trim().to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_listed_fields_go_out() {
        let s = spool(&json!({
            "id": "sunlu-petg-black-1", "reagent_id": "sunlu-petg", "color": "Black", "remaining_g": 640.0, "price": 14.99,
            "notes": "from a friend", "gtin": "0123", "nfc": "04AA", "location": { "companion": "kobra", "slot": 2, "secret": 1 }, "emptied": null
        }));
        assert_eq!(s, json!({ "id": "sunlu-petg-black-1", "filament": "sunlu-petg", "color": "Black", "remaining_g": 640.0, "location": { "printer": "kobra", "slot": 2 } }));

        let p = printer(
            &json!({ "id": "a1", "nickname": "Panda", "brand": "Bambu Lab", "model": "A1", "scrying": { "host": "10.0.0.9", "serial": "X" }, "notes": "n" }),
            Some(&json!({ "online": true, "state": "printing", "file": "gift for sam.3mf", "temps": [{ "name": "Bed", "actual": 60.0, "target": 60.0, "raw": 1 }] })),
        );
        assert_eq!(p, json!({ "id": "a1", "name": "Panda", "brand": "Bambu Lab", "model": "A1", "online": true, "state": "printing", "temps": [{ "name": "Bed", "actual": 60.0, "target": 60.0 }] }));

        let j = print(&json!({ "id": "p", "companion": "a1", "file": "/Users/sam/cube.3mf", "client": "ACME", "status": "completed" }));
        assert_eq!(j, json!({ "id": "p", "printer": "a1", "status": "completed", "file": "cube.3mf" }));
    }

    #[test]
    fn refuses_what_does_not_fit() {
        let w = |v| check(Write::SpoolWeight, v);
        assert!(w(json!({ "spool": "a-1", "remaining_g": 12.5 })).is_ok());
        for bad in [
            json!({ "spool": "a-1" }),
            json!({ "spool": "a-1", "remaining_g": -1 }),
            json!({ "spool": "a-1", "remaining_g": 1e9 }),
            json!({ "spool": "a-1", "remaining_g": "12" }),
            json!({ "spool": "../settings/hub", "remaining_g": 1 }),
            json!({ "spool": "a-1", "remaining_g": 1, "price": 0 }),
        ] {
            assert!(w(bad.clone()).is_err(), "{bad}");
        }

        let s = |v| check(Write::SensorReadings, v);
        assert!(s(json!([{ "sensor": "dry-box", "name": "Dry box", "humidity_pct": 18 }])).is_ok());
        for bad in [
            json!([]),
            json!([{ "sensor": "a", "name": "A" }]),
            json!([{ "sensor": "a", "name": "A", "humidity_pct": 140 }]),
            json!([{ "sensor": "a", "name": "A", "humidity_pct": 1 }, { "sensor": "a", "name": "A", "humidity_pct": 2 }]),
        ] {
            assert!(s(bad.clone()).is_err(), "{bad}");
        }

        let Incoming::Notice(n) = check(Write::Notices, json!({ "key": "low", "title": " Low\nspool\u{202e} ", "text": "a\u{200b}b" })).unwrap() else { panic!() };
        assert_eq!((n.title.as_str(), n.text.as_str(), n.level), ("Low spool", "ab", Level::Info));
        assert!(check(Write::Notices, json!({ "key": "low", "title": "x", "level": "critical" })).is_err());
        assert!(check(Write::Notices, json!({ "key": "low", "title": "\u{200b}" })).is_err());
    }

    #[test]
    fn ids_go_both_ways() {
        assert!(Read::ALL.iter().all(|t| Read::from_id(t.id()) == Some(*t) && json!(t) == json!(t.id())));
        assert!(Write::ALL.iter().all(|t| Write::from_id(t.id()) == Some(*t) && json!(t) == json!(t.id())));
    }
}
