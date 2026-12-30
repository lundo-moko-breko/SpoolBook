//! `plugin.json`: what a plug-in is, and everything it may ever ask for.

use std::collections::HashSet;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use spoolbook_data::{clean, is_key, Read, Write};

/// The plug-in format this SpoolBook knows.
pub const API: u32 = 1;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Manifest {
    /// The format version: 1.
    pub api: u32,
    /// Lowercase letters, digits and dashes. Never changes.
    pub id: String,
    pub name: String,
    /// Like 1.2.0.
    pub version: String,
    /// One sentence on what it does.
    pub summary: String,
    pub author: Author,
    /// An SPDX name, like "MIT".
    pub license: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub homepage: Option<String>,
    /// SpoolBook data it reads or changes.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub access: Vec<Access>,
    /// Where it may connect to.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub network: Vec<Network>,
    /// What wakes it up, besides its timer and buttons.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub events: Vec<Event>,
    /// Runs `onTimer` this often.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub every_minutes: Option<u32>,
    /// Buttons in its box.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub actions: Vec<Action>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub settings: Vec<Setting>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Author {
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Access {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub read: Option<Read>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub write: Option<Write>,
    /// Why it needs this, in the maker's words.
    pub why: String,
}

impl Access {
    /// "read:spools", "write:notices".
    pub fn key(&self) -> String {
        match (self.read, self.write) {
            (Some(r), _) => format!("read:{}", r.id()),
            (_, Some(w)) => format!("write:{}", w.id()),
            _ => String::new(),
        }
    }

    pub fn words(&self) -> &'static str {
        self.read.map(Read::words).or(self.write.map(Write::words)).unwrap_or("")
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Network {
    /// A fixed public website, like "api.example.com". HTTPS only.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub host: Option<String>,
    /// The key of a "url" setting: the person types the address, which may be
    /// on their own network.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub setting: Option<String>,
    pub why: String,
}

impl Network {
    pub fn key(&self) -> String {
        match (&self.host, &self.setting) {
            (Some(h), _) => format!("net:{h}"),
            (_, Some(s)) => format!("net-setting:{s}"),
            _ => String::new(),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum Event {
    /// A print finished, failed or was stopped. Needs to read prints.
    #[serde(rename = "print.ended")]
    PrintEnded,
    /// A spool was added or changed. Needs to read spools.
    #[serde(rename = "spool.changed")]
    SpoolChanged,
}

impl Event {
    pub fn id(self) -> &'static str {
        match self {
            Event::PrintEnded => "print.ended",
            Event::SpoolChanged => "spool.changed",
        }
    }

    /// The data it hands over, which has to be allowed.
    pub fn needs(self) -> Read {
        match self {
            Event::PrintEnded => Read::Prints,
            Event::SpoolChanged => Read::Spools,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Action {
    pub id: String,
    pub label: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Kind {
    Text,
    /// Kept in the system's keychain.
    Password,
    Number,
    Switch,
    Choice,
    /// An address, like http://spoolman.local:7912.
    Url,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Setting {
    pub key: String,
    pub label: String,
    #[serde(rename = "type")]
    pub kind: Kind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub help: Option<String>,
    /// The tab of the form it is on. All settings have one, or none has.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tab: Option<String>,
    /// Settings with the same one stand together under this heading.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub placeholder: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default: Option<Value>,
    /// It doesn't run until this is filled in.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub required: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max: Option<f64>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub choices: Vec<Choice>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Choice {
    pub value: String,
    pub label: String,
}

impl Setting {
    /// Whether a value fits, and the value as it's kept.
    pub fn accept(&self, v: &Value) -> Result<Value, String> {
        let no = |why: &str| Err(format!("{}: {why}", self.label));
        match self.kind {
            Kind::Switch => match v {
                Value::Bool(_) => Ok(v.clone()),
                _ => no("choose on or off"),
            },
            Kind::Number => {
                let Some(n) = v.as_f64().filter(|n| n.is_finite()) else { return no("type a number") };
                if self.min.is_some_and(|m| n < m) || self.max.is_some_and(|m| n > m) {
                    return no(&match (self.min, self.max) {
                        (Some(a), Some(b)) => format!("type a number from {a} to {b}"),
                        (Some(a), None) => format!("type {a} or more"),
                        (_, b) => format!("type {} or less", b.unwrap_or_default()),
                    });
                }
                Ok(v.clone())
            }
            Kind::Choice => match v.as_str() {
                Some(s) if self.choices.iter().any(|c| c.value == s) => Ok(v.clone()),
                _ => no("pick one from the list"),
            },
            Kind::Text | Kind::Password | Kind::Url => {
                let Some(s) = v.as_str() else { return no("type some text") };
                let s = s.trim();
                if s.len() > 2000 || s.chars().any(char::is_control) {
                    return no("that text is too long or has characters that don't belong");
                }
                if self.kind == Kind::Url && !s.is_empty() {
                    crate::net::address(s).map_err(|e| format!("{}: {e}", self.label))?;
                }
                Ok(Value::String(s.to_string()))
            }
        }
    }
}

/// "1.2.0" as numbers, so versions can be compared.
pub fn version(s: &str) -> Option<(u32, u32, u32)> {
    let mut it = s.split('.').map(|p| (p == "0" || !p.starts_with('0')).then(|| p.parse::<u32>().ok()).flatten());
    match (it.next()??, it.next()??, it.next()??, it.next()) {
        (a, b, c, None) if s.bytes().all(|c| c.is_ascii_digit() || c == b'.') => Some((a, b, c)),
        _ => None,
    }
}

/// A public website's name: no address, port or wildcard.
fn website(h: &str) -> bool {
    h.len() <= 253
        && h.contains('.')
        && !h.ends_with(".local")
        && !h.ends_with(".localhost")
        && h.split('.').all(|l| !l.is_empty() && l.len() <= 63 && !l.starts_with('-') && !l.ends_with('-') && l.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-'))
        && h.rsplit('.').next().is_some_and(|l| l.bytes().any(|b| b.is_ascii_alphabetic()))
}

impl Manifest {
    pub fn parse(bytes: &[u8]) -> Result<Manifest, Vec<String>> {
        // An older SpoolBook should say "too new", not trip over a new field.
        let v: Value = serde_json::from_slice(bytes).map_err(|e| vec![format!("plugin.json isn't valid JSON: {e}")])?;
        match v.get("api").and_then(Value::as_u64) {
            Some(n) if n > API as u64 => return Err(vec!["This plug-in needs a newer SpoolBook.".into()]),
            Some(1) => {}
            _ => return Err(vec!["plugin.json: \"api\" must be 1".into()]),
        }
        let m: Manifest = serde_json::from_value(v).map_err(|e| vec![format!("plugin.json: {e}")])?;
        let problems = m.problems();
        if problems.is_empty() {
            Ok(m)
        } else {
            Err(problems)
        }
    }

    /// Everything wrong with it, so a maker can fix it in one go.
    fn problems(&self) -> Vec<String> {
        let mut out: Vec<String> = Vec::new();
        let mut bad = |m: String| out.push(format!("plugin.json: {m}"));
        if !is_key(&self.id, 40) || self.id.len() < 3 {
            bad("\"id\" must be 3 to 40 lowercase letters, digits and dashes".into());
        }
        if self.id.starts_with("spoolbook") {
            bad("\"id\" can't start with \"spoolbook\": that is for plug-ins that come with it".into());
        }
        if version(&self.version).is_none() {
            bad("\"version\" must look like 1.2.0".into());
        }
        let mut text = |what: &str, s: &str, max: usize| {
            if s.trim().is_empty() || s.chars().count() > max || clean(s) != s || s.contains('\n') {
                bad(format!("{what} needs one line of 1 to {max} plain characters"));
            }
        };
        text("\"name\"", &self.name, 40);
        text("\"summary\"", &self.summary, 160);
        text("author \"name\"", &self.author.name, 60);
        text("\"license\"", &self.license, 60);
        for a in &self.access {
            text("each \"why\"", &a.why, 160);
        }
        for n in &self.network {
            text("each \"why\"", &n.why, 160);
        }
        for a in &self.actions {
            text("each action's \"label\"", &a.label, 30);
        }
        for s in &self.settings {
            text("each setting's \"label\"", &s.label, 60);
            if let Some(h) = &s.help {
                text("a setting's \"help\"", h, 300);
            }
            if let Some(t) = &s.tab {
                text("a setting's \"tab\"", t, 24);
            }
            if let Some(g) = &s.group {
                text("a setting's \"group\"", g, 40);
            }
            if let Some(h) = &s.placeholder {
                text("a setting's \"placeholder\"", h, 100);
            }
            for c in &s.choices {
                text("each choice's \"label\"", &c.label, 60);
            }
        }
        for (what, s) in [("\"name\"", &self.name), ("author \"name\"", &self.author.name)] {
            if s.chars().filter(|c| c.is_alphanumeric()).collect::<String>().to_lowercase().contains("spoolbook") {
                bad(format!("{what} can't have \"SpoolBook\" in it: that would look as if it comes from us"));
            }
        }
        for (what, link) in [("\"homepage\"", &self.homepage), ("author \"url\"", &self.author.url)] {
            if link.as_ref().is_some_and(|l| !url::Url::parse(l).is_ok_and(|u| u.scheme() == "https" && u.username().is_empty()) || l.len() > 300) {
                bad(format!("{what} must be an https:// link"));
            }
        }

        let mut seen = HashSet::new();
        for a in &self.access {
            if a.read.is_some() == a.write.is_some() {
                bad("each \"access\" line needs either \"read\" or \"write\"".into());
            } else if !seen.insert(a.key()) {
                bad(format!("{} is in \"access\" twice", a.key()));
            }
        }
        for n in &self.network {
            match (&n.host, &n.setting) {
                (Some(h), None) if !website(h) => bad(format!("network host {h:?} must be a website's name, like api.example.com; for an address people type, use \"setting\"")),
                (None, Some(s)) if !self.settings.iter().any(|x| &x.key == s && x.kind == Kind::Url) => bad(format!("network setting {s:?} must be the key of a \"url\" setting")),
                (Some(_), None) | (None, Some(_)) => {}
                _ => bad("each \"network\" line needs either \"host\" or \"setting\"".into()),
            }
            if !seen.insert(n.key()) {
                bad(format!("{} is in \"network\" twice", n.key()));
            }
        }
        if self.network.len() > 10 {
            bad("10 \"network\" lines at most".into());
        }
        for e in &self.events {
            if !seen.insert(format!("event:{}", e.id())) {
                bad(format!("{} is in \"events\" twice", e.id()));
            }
            if !self.access.iter().any(|a| a.read == Some(e.needs())) {
                bad(format!("the event {} needs \"access\" to read {}", e.id(), e.needs().id()));
            }
        }
        if self.every_minutes.is_some_and(|m| !(1..=1440).contains(&m)) {
            bad("\"every_minutes\" must be 1 to 1440".into());
        }
        if self.actions.len() > 5 {
            bad("5 \"actions\" at most".into());
        }
        for a in &self.actions {
            if !is_key(&a.id, 40) || !seen.insert(format!("action:{}", a.id)) {
                bad(format!("action id {:?} must be lowercase letters, digits and dashes, and used once", a.id));
            }
        }
        if self.settings.len() > 30 {
            bad("30 \"settings\" at most".into());
        }
        let tabs: HashSet<&str> = self.settings.iter().filter_map(|s| s.tab.as_deref()).collect();
        if tabs.len() > 6 {
            bad("6 different \"tab\" names at most".into());
        }
        if !tabs.is_empty() && self.settings.iter().any(|s| s.tab.is_none()) {
            bad("when one setting has a \"tab\", all of them need one".into());
        }
        for s in &self.settings {
            let fits = !s.key.is_empty() && s.key.len() <= 40 && s.key.starts_with(|c: char| c.is_ascii_lowercase()) && s.key.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_');
            if !fits || !seen.insert(format!("setting:{}", s.key)) {
                bad(format!("setting key {:?} must be lowercase letters, digits and underscores, and used once", s.key));
            }
            if (s.kind == Kind::Choice) != !s.choices.is_empty() {
                bad(format!("setting {}: \"choices\" go with type \"choice\"", s.key));
            }
            match &s.default {
                Some(_) if matches!(s.kind, Kind::Password | Kind::Url) => bad(format!("setting {}: a password or address can't have a default", s.key)),
                Some(d) => {
                    if let Err(e) = s.accept(d) {
                        bad(format!("setting {}: the default doesn't fit ({e})", s.key));
                    }
                }
                None => {}
            }
        }
        out
    }

    /// Everything that has to be allowed, by key.
    pub fn wants(&self) -> Vec<String> {
        self.access.iter().map(Access::key).chain(self.network.iter().map(Network::key)).collect()
    }
}
