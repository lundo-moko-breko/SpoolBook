//! The plug-ins on this computer: installing, settings, what each may do, and
//! keeping them running.

use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::io::Read as _;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{sync_channel, Receiver, RecvTimeoutError, SyncSender};
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use spoolbook_data::{Incoming, Read, Write};

use crate::enchantment::Enchantment;
use crate::engine;
use crate::list::{self, Entry, List, Withdrawn};
use crate::manifest::{version, Event, Kind, Manifest, Setting};
use crate::net::{self, Place};
use crate::package::{Package, MAX_PACKED};
use crate::process::{Fail, Process, Switch};

/// What SpoolBook does for its plug-ins. By the time one of these is called
/// the plug-in was allowed to, and what it sent was checked.
pub trait World: Send + Sync {
    fn read(&self, topic: Read, options: &Value) -> Result<Value, String>;
    /// Saves it, and says what changed in a few words for the activity list.
    fn write(&self, plugin: &Manifest, what: Incoming) -> Result<String, String>;
    fn secret(&self, name: &str) -> Option<String>;
    /// None forgets it.
    fn keep_secret(&self, name: &str, value: Option<&str>) -> Result<(), String>;
    /// Something people see changed.
    fn changed(&self) {}
}

pub struct Options {
    /// This computer's folder for plug-ins. Never in the library.
    pub dir: PathBuf,
    /// The program to start as the engine.
    pub program: PathBuf,
    /// The key the list is signed with, as in the update settings.
    pub public_key: String,
    /// Where the list is; [`list::HOME`].
    pub home: String,
    /// Longest a plug-in may be busy with one thing; [`LONGEST`].
    pub longest: Duration,
}

pub const LONGEST: Duration = Duration::from_secs(120);

const FAILS: u32 = 3;
const LOG_LINES: usize = 100;
const MAX_MEMORY: usize = 256 * 1024;
/// Everything a plug-in's code can ask for, and how often in a minute.
const KINDS: [(&str, u32); 6] = [("log", 120), ("read", 120), ("write", 30), ("fetch", 120), ("memory.get", 120), ("memory.set", 120)];
/// How often it may ask for anything at all in a minute, answered or not.
const PER_MINUTE: u32 = 400;
/// How long one that asks too often waits for each answer, so it can't keep SpoolBook busy.
const SLOW: Duration = Duration::from_millis(50);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Source {
    /// Checked, from the signed list.
    List,
    /// A file someone picked. Nobody checked it.
    File,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct Installed {
    version: String,
    source: Source,
    on: bool,
    /// What the person allowed, by [`Manifest::wants`] key.
    allowed: BTreeSet<String>,
    settings: Map<String, Value>,
    /// Its password settings. They are in the keychain, and this is how they
    /// are found again when its files can't be read or no longer name them.
    #[serde(default)]
    secrets: BTreeSet<String>,
    installed_at: String,
}

/// Settings of a removed plug-in that were kept.
#[derive(Debug, Clone, Serialize, Deserialize)]
struct Kept {
    source: Source,
    settings: Map<String, Value>,
    /// Its password settings, which are in the keychain.
    #[serde(default)]
    secrets: BTreeSet<String>,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct Saved {
    #[serde(default)]
    serial: u64,
    #[serde(default)]
    plugins: BTreeMap<String, Installed>,
    #[serde(default)]
    kept: BTreeMap<String, Kept>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum State {
    Off,
    /// A required setting is empty.
    NeedsSetup,
    Running,
    /// Filaments or enchantments only: nothing to run.
    Ready,
    Problem,
}

#[derive(Debug, Clone, Serialize)]
pub struct Line {
    pub at: String,
    pub text: String,
    pub problem: bool,
}

#[derive(Debug, Clone, Default, Serialize)]
struct Use {
    count: u64,
    last: Option<String>,
}

/// What a plug-in is up to; lives as long as SpoolBook runs.
struct Live {
    state: State,
    problem: Option<String>,
    log: VecDeque<Line>,
    uses: BTreeMap<String, Use>,
}

impl Live {
    fn say(&mut self, text: impl Into<String>, problem: bool) {
        let text: String = spoolbook_data::clean(&text.into()).chars().take(500).collect();
        if self.log.len() == LOG_LINES {
            self.log.pop_front();
        }
        self.log.push_back(Line { at: now(), text, problem });
    }
}

enum Job {
    Event(Event, Value),
    Action(String, SyncSender<Result<Option<String>, String>>),
}

struct Running {
    jobs: SyncSender<Job>,
    switch: Arc<Switch>,
}

struct Plugin {
    package: Package,
    live: Arc<Mutex<Live>>,
    allowed: Arc<RwLock<BTreeSet<String>>>,
    running: Option<Running>,
}

struct Inner {
    saved: Saved,
    plugins: BTreeMap<String, Plugin>,
    list: Option<List>,
    /// When the list was last asked for, and whether it came.
    asked: Option<(Instant, bool)>,
}

/// How long a list is new enough, and how soon to try again after a failure.
const FRESH: Duration = Duration::from_secs(6 * 60 * 60);
const AGAIN: Duration = Duration::from_secs(15 * 60);
/// The same, when someone is about to install a file.
const JUST_NOW: Duration = Duration::from_secs(5 * 60);

pub struct Manager {
    opts: Options,
    world: Arc<dyn World>,
    inner: Mutex<Inner>,
}

/// One plug-in, as its box shows it.
#[derive(Debug, Serialize)]
pub struct View {
    pub manifest: Manifest,
    pub icon: Option<String>,
    pub readme: String,
    pub source: Source,
    pub on: bool,
    pub state: State,
    pub problem: Option<String>,
    /// Filaments and enchantments it adds.
    pub filaments: usize,
    pub enchantments: usize,
    pub wants: Vec<Want>,
    /// Values by key; a password only as `true` when one is saved.
    pub values: Map<String, Value>,
    pub log: Vec<Line>,
    /// A newer version in the list.
    pub update: Option<Offer>,
    /// Why it must not run any more.
    pub withdrawn: Option<String>,
}

/// One thing it wants, and whether it may.
#[derive(Debug, Clone, Serialize)]
pub struct Want {
    pub key: String,
    /// "read", "change" or "connect".
    pub kind: &'static str,
    pub words: String,
    pub why: String,
    pub allowed: bool,
    pub count: u64,
    pub last: Option<String>,
}

/// A plug-in that could be installed.
#[derive(Debug, Clone, Serialize)]
pub struct Offer {
    pub manifest: Manifest,
    pub icon: Option<String>,
    pub readme: String,
    pub source: Source,
    /// Of the packed file: installing names it, so what was shown is what is installed.
    pub sha256: String,
    pub wants: Vec<Want>,
    pub filaments: usize,
    pub enchantments: usize,
    /// The version here now.
    pub installed: Option<String>,
    /// Things it wants that the installed version didn't.
    pub new_wants: Vec<String>,
    pub withdrawn: Option<String>,
}

fn now() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true)
}

fn secret_name(id: &str, key: &str) -> String {
    format!("plugin-{id}-{key}")
}

fn wants(m: &Manifest, allowed: Option<&BTreeSet<String>>, uses: Option<&BTreeMap<String, Use>>, settings: Option<&Map<String, Value>>) -> Vec<Want> {
    let want = |key: String, kind, words: String, why: &str| {
        let u = uses.and_then(|u| u.get(&key)).cloned().unwrap_or_default();
        Want { allowed: allowed.is_none_or(|a| a.contains(&key)), key, kind, words, why: why.into(), count: u.count, last: u.last }
    };
    let data = m.access.iter().map(|a| want(a.key(), if a.write.is_some() { "change" } else { "read" }, a.words().into(), &a.why));
    let net = m.network.iter().map(|n| {
        let words = match (&n.host, &n.setting) {
            (Some(h), _) => format!("Connect to {h}"),
            (_, Some(s)) => {
                let typed = settings.and_then(|v| v.get(s)).and_then(Value::as_str).and_then(|a| net::address(a).ok()).map(|u| Place::Typed(u).name());
                let label = m.settings.iter().find(|x| &x.key == s).map(|x| x.label.as_str()).unwrap_or(s);
                typed.map(|t| format!("Connect to {t}")).unwrap_or(format!("Connect to the address you type in “{label}”"))
            }
            _ => String::new(),
        };
        want(n.key(), "connect", words, &n.why)
    });
    data.chain(net).collect()
}

fn write(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let bad = |e: std::io::Error| format!("Couldn't save {}: {e}", path.display());
    if let Some(d) = path.parent() {
        std::fs::create_dir_all(d).map_err(bad)?;
    }
    // Whole or not at all, even if the computer stops halfway.
    let part = path.with_extension("part");
    std::fs::write(&part, bytes).map_err(bad)?;
    std::fs::rename(&part, path).map_err(bad)
}

impl Manager {
    /// Opens what's installed. Nothing runs until [`Manager::start`].
    pub fn open(opts: Options, world: Arc<dyn World>) -> Manager {
        let mut saved: Saved = std::fs::read(opts.dir.join("installed.json")).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
        // The last list, checked again, so a withdrawn plug-in stays off without a connection too.
        let list = std::fs::read(opts.dir.join(list::FILE)).ok().and_then(|b| {
            let sig = std::fs::read_to_string(opts.dir.join(format!("{}.sig", list::FILE))).ok()?;
            List::verify(&b, &sig, &opts.public_key, saved.serial).ok()
        });
        let mut plugins = BTreeMap::new();
        let ids: Vec<String> = saved.plugins.keys().cloned().collect();
        for id in ids {
            match Package::from_dir(&opts.dir.join(&id).join("files")) {
                Ok(p) if p.manifest.id == id => {
                    plugins.insert(id.clone(), Plugin::new(p, saved.plugins[&id].allowed.clone()));
                }
                other => {
                    eprintln!("plug-in {id} couldn't be read: {:?}", other.err());
                    // As if it was removed and its settings kept: the checked one gets
                    // them back, and a file with its name doesn't get its passwords.
                    if let Some(s) = saved.plugins.remove(&id) {
                        saved.kept.insert(id.clone(), Kept { source: s.source, settings: s.settings, secrets: s.secrets });
                    }
                }
            }
        }
        Manager { opts, world, inner: Mutex::new(Inner { saved, plugins, list, asked: None }) }
    }

    /// Starts every plug-in that is on.
    pub fn start(&self) {
        let mut inner = self.inner.lock().unwrap();
        let ids: Vec<String> = inner.plugins.keys().cloned().collect();
        for id in ids {
            self.refresh(&mut inner, &id);
        }
    }

    /// Stops them all, for quitting.
    pub fn stop(&self) {
        for p in self.inner.lock().unwrap().plugins.values_mut() {
            p.halt();
        }
    }

    pub fn any(&self) -> bool {
        !self.inner.lock().unwrap().plugins.is_empty()
    }

    /// Folders with filaments from plug-ins that are on, and a stamp that
    /// changes when they do.
    pub fn filament_folders(&self) -> (Vec<PathBuf>, String) {
        let inner = self.inner.lock().unwrap();
        let mut stamp = String::new();
        let dirs = inner
            .plugins
            .iter()
            .filter(|(id, p)| inner.saved.plugins.get(*id).is_some_and(|s| s.on) && p.package.count("reagents/") > 0 && inner.withdrawn(&p.package.manifest).is_none())
            .map(|(id, _)| {
                let s = &inner.saved.plugins[id];
                stamp.push_str(&format!("|plugin:{id}:{}:{}", s.version, s.installed_at));
                self.opts.dir.join(id).join("files")
            })
            .collect();
        (dirs, stamp)
    }

    /// Enchantments from plug-ins that are on, each with its plug-in's name.
    pub fn enchantments(&self) -> Vec<(String, Enchantment)> {
        let inner = self.inner.lock().unwrap();
        let on = |id: &String, p: &Plugin| inner.saved.plugins.get(id).is_some_and(|s| s.on) && inner.withdrawn(&p.package.manifest).is_none();
        inner.plugins.iter().filter(|(id, p)| on(id, p)).flat_map(|(_, p)| p.package.enchantments().into_iter().map(|e| (p.package.manifest.name.clone(), e))).collect()
    }

    fn save(&self, saved: &Saved) -> Result<(), String> {
        write(&self.opts.dir.join("installed.json"), &serde_json::to_vec_pretty(saved).map_err(|e| e.to_string())?)
    }

    /// Makes a plug-in run, or not, as its settings now say.
    fn refresh(&self, inner: &mut Inner, id: &str) {
        let Some(s) = inner.saved.plugins.get(id).cloned() else { return };
        let withdrawn = inner.plugins.get(id).and_then(|p| inner.withdrawn(&p.package.manifest));
        let Some(p) = inner.plugins.get_mut(id) else { return };
        p.halt();
        *p.allowed.write().unwrap() = s.allowed.clone();
        let m = &p.package.manifest;
        let missing = m.settings.iter().find(|x| x.required && !self.filled(id, x, &s.settings));
        let mut live = p.live.lock().unwrap();
        live.problem = None;
        live.state = match (&withdrawn, s.on, p.package.code(), missing) {
            (Some(why), ..) => {
                live.problem = Some(why.clone());
                State::Problem
            }
            (_, false, ..) => State::Off,
            (_, _, None, _) => State::Ready,
            (_, _, _, Some(x)) => {
                live.problem = Some(format!("Fill in “{}” first.", x.label));
                State::NeedsSetup
            }
            (_, _, Some(code), None) => {
                let (jobs, waiting) = sync_channel(64);
                let switch = Arc::new(Switch::default());
                let w = Worker {
                    manifest: m.clone(),
                    code,
                    settings: self.values(id, m, &s.settings),
                    program: self.opts.program.clone(),
                    memory: self.opts.dir.join(id).join("memory.json"),
                    world: self.world.clone(),
                    live: p.live.clone(),
                    allowed: p.allowed.clone(),
                    switch: switch.clone(),
                    longest: self.opts.longest,
                    minute: (Instant::now(), 0, [0; KINDS.len()]),
                };
                std::thread::spawn(move || w.work(waiting));
                p.running = Some(Running { jobs, switch });
                State::Running
            }
        };
    }

    fn filled(&self, id: &str, s: &Setting, values: &Map<String, Value>) -> bool {
        match s.kind {
            Kind::Password => self.world.secret(&secret_name(id, &s.key)).is_some(),
            _ => match values.get(&s.key).or(s.default.as_ref()) {
                Some(Value::String(t)) => !t.is_empty(),
                other => other.is_some(),
            },
        }
    }

    /// Every setting's value for the plug-in itself, passwords included.
    fn values(&self, id: &str, m: &Manifest, values: &Map<String, Value>) -> Map<String, Value> {
        m.settings
            .iter()
            .map(|s| {
                let v = match s.kind {
                    Kind::Password => self.world.secret(&secret_name(id, &s.key)).map(Value::String),
                    _ => values.get(&s.key).or(s.default.as_ref()).cloned(),
                };
                (s.key.clone(), v.unwrap_or(if s.kind == Kind::Switch { Value::Bool(false) } else { Value::Null }))
            })
            .collect()
    }

    // ---- for the page ---------------------------------------------------------

    pub fn view(&self) -> Vec<View> {
        let inner = self.inner.lock().unwrap();
        inner
            .plugins
            .iter()
            .filter_map(|(id, p)| {
                let s = inner.saved.plugins.get(id)?;
                let live = p.live.lock().unwrap();
                let m = &p.package.manifest;
                let values = m
                    .settings
                    .iter()
                    .filter_map(|x| match x.kind {
                        Kind::Password => self.world.secret(&secret_name(id, &x.key)).map(|_| (x.key.clone(), Value::Bool(true))),
                        _ => s.settings.get(&x.key).or(x.default.as_ref()).map(|v| (x.key.clone(), v.clone())),
                    })
                    .collect();
                let update = inner
                    .list
                    .as_ref()
                    .and_then(|l| l.plugins.iter().find(|e| &e.manifest.id == id))
                    .filter(|e| s.source == Source::List && version(&e.manifest.version) > version(&s.version))
                    .map(|e| inner.offer(e, Source::List));
                Some(View {
                    icon: list::icon(&p.package.files),
                    readme: p.package.files.get("README.md").map(|b| String::from_utf8_lossy(b).into_owned()).unwrap_or_default(),
                    source: s.source,
                    on: s.on,
                    state: live.state,
                    problem: live.problem.clone(),
                    filaments: p.package.count("reagents/"),
                    enchantments: p.package.count("enchantments/"),
                    wants: wants(m, Some(&s.allowed), Some(&live.uses), Some(&s.settings)),
                    values,
                    log: live.log.iter().rev().cloned().collect(),
                    update,
                    withdrawn: inner.withdrawn(m),
                    manifest: m.clone(),
                })
            })
            .collect()
    }

    /// Gets the list again if it isn't new any more. For calling often.
    pub fn keep_list_fresh(&self) -> Result<(), String> {
        self.list_within(FRESH, AGAIN)
    }

    fn list_within(&self, fresh: Duration, again: Duration) -> Result<(), String> {
        let asked = self.inner.lock().unwrap().asked;
        match asked {
            Some((at, came)) if at.elapsed() < if came { fresh } else { again } => Ok(()),
            _ => self.update_list(),
        }
    }

    /// Gets the newest list. Nothing about this computer is sent.
    pub fn update_list(&self) -> Result<(), String> {
        let done = self.get_list();
        self.inner.lock().unwrap().asked = Some((Instant::now(), done.is_ok()));
        done
    }

    fn get_list(&self) -> Result<(), String> {
        let bytes = self.download(list::FILE, 8 * 1024 * 1024)?;
        let sig = String::from_utf8(self.download(&format!("{}.sig", list::FILE), 4096)?).map_err(|e| e.to_string())?;
        let mut inner = self.inner.lock().unwrap();
        let l = List::verify(&bytes, &sig, &self.opts.public_key, inner.saved.serial)?;
        write(&self.opts.dir.join(list::FILE), &bytes)?;
        write(&self.opts.dir.join(format!("{}.sig", list::FILE)), sig.as_bytes())?;
        inner.saved.serial = l.serial;
        self.save(&inner.saved)?;
        let before: BTreeMap<String, Option<String>> = inner.plugins.iter().map(|(id, p)| (id.clone(), inner.withdrawn(&p.package.manifest))).collect();
        inner.list = Some(l);
        // Turn off what must not run any more, packs without code too.
        let changed: Vec<String> = inner.plugins.iter().filter(|(id, p)| inner.withdrawn(&p.package.manifest) != before[*id]).map(|(id, _)| id.clone()).collect();
        for id in &changed {
            self.refresh(&mut inner, id);
        }
        drop(inner);
        if !changed.is_empty() {
            self.world.changed();
        }
        Ok(())
    }

    fn download(&self, file: &str, max: u64) -> Result<Vec<u8>, String> {
        let url = format!("{}{file}", self.opts.home);
        // A test's own server is the only plain one.
        let agent = ureq::AgentBuilder::new().https_only(self.opts.home.starts_with("https://")).timeout_connect(Duration::from_secs(10)).timeout(Duration::from_secs(60)).build();
        let r = agent.get(&url).call().map_err(|e| match e {
            ureq::Error::Status(404, _) if file == list::FILE => "The list of checked plug-ins isn't published yet.".to_string(),
            ureq::Error::Status(s, _) => format!("GitHub answered with an error ({s}). Try again later."),
            ureq::Error::Transport(_) => "Couldn't reach GitHub. Check your internet connection and try again.".into(),
        })?;
        let mut out = Vec::new();
        r.into_reader().take(max + 1).read_to_end(&mut out).map_err(|_| "The download stopped halfway. Try again.".to_string())?;
        if out.len() as u64 > max {
            return Err("The download is bigger than it should be, so it was thrown away.".into());
        }
        Ok(out)
    }

    /// The plug-ins in the list.
    pub fn browse(&self) -> Vec<Offer> {
        let inner = self.inner.lock().unwrap();
        inner.list.iter().flat_map(|l| &l.plugins).map(|e| inner.offer(e, Source::List)).collect()
    }

    /// Looks into a file before installing it.
    pub fn inspect(&self, path: &Path) -> Result<Offer, String> {
        let (p, digest) = Package::from_file(path).map_err(|e| e.join("\n"))?;
        // It may have been withdrawn. Without a connection, the last list has to do.
        let _ = self.list_within(JUST_NOW, JUST_NOW);
        let inner = self.inner.lock().unwrap();
        // What the list would say about it, but from a file.
        let e = Entry { sha256: digest, ..Entry::new(&p, &[]) };
        Ok(inner.offer(&e, Source::File))
    }

    /// Installs or updates one from the list, with what the person allowed.
    pub fn install_listed(&self, id: &str, digest: &str, allow: &BTreeSet<String>) -> Result<(), String> {
        let entry = self.inner.lock().unwrap().list.as_ref().and_then(|l| l.plugins.iter().find(|e| e.manifest.id == id).cloned()).ok_or("That plug-in isn't in the list any more.")?;
        if entry.sha256 != digest {
            return Err("There is a newer version than the one you looked at. Open it again.".into());
        }
        let bytes = self.download(&entry.file(), MAX_PACKED)?;
        self.install(entry.open(&bytes)?, Source::List, allow)
    }

    pub fn install_file(&self, path: &Path, digest: &str, allow: &BTreeSet<String>) -> Result<(), String> {
        let (p, found) = Package::from_file(path).map_err(|e| e.join("\n"))?;
        if found != digest {
            return Err("The file changed since you looked at it. Open it again.".into());
        }
        self.install(p, Source::File, allow)
    }

    fn install(&self, p: Package, source: Source, allow: &BTreeSet<String>) -> Result<(), String> {
        let mut inner = self.inner.lock().unwrap();
        let id = p.manifest.id.clone();
        let done = self.put(&mut inner, p, source, allow);
        // The new one, or after a failure the one that was there.
        self.refresh(&mut inner, &id);
        drop(inner);
        self.world.changed();
        done
    }

    fn put(&self, inner: &mut Inner, p: Package, source: Source, allow: &BTreeSet<String>) -> Result<(), String> {
        let m = p.manifest.clone();
        if let Some(why) = inner.withdrawn(&m) {
            return Err(format!("This plug-in was withdrawn: {why}"));
        }
        // "sun" and "sun-lu" may both name something "sun-lu-petg". The first one keeps it.
        let clash = inner.plugins.iter().filter(|(other, _)| **other != m.id).find_map(|(_, o)| p.files.keys().find(|f| f.contains('/') && o.package.files.contains_key(*f)).map(|f| (f, &o.package.manifest.name)));
        if let Some((file, other)) = clash {
            return Err(format!("{other} already has {file}, so this one can't be installed next to it."));
        }
        let id = m.id.clone();
        let here = self.opts.dir.join(&id);
        if let Some(old) = inner.plugins.get_mut(&id) {
            old.halt();
        }

        // Settings carry over, except from a checked plug-in to a file that only
        // says it is the same one. Passwords never go to a file: another may
        // have made it. Nor do they stay once no setting is theirs.
        let before = inner.saved.plugins.get(&id).map(|s| (s.source, s.settings.clone(), s.secrets.clone())).or(inner.saved.kept.get(&id).map(|k| (k.source, k.settings.clone(), k.secrets.clone())));
        let secrets: BTreeSet<String> = m.settings.iter().filter(|s| s.kind == Kind::Password).map(|s| s.key.clone()).collect();
        // Also when nothing is known of an earlier one: installed.json may have been lost.
        if source == Source::File || before.is_none() {
            for k in &secrets {
                self.world.keep_secret(&secret_name(&id, k), None)?;
            }
        }
        let mut settings = Map::new();
        if let Some((from, old, had)) = before {
            let carry = !(from == Source::List && source == Source::File);
            if !carry || (source == Source::File && !had.is_empty()) {
                self.forget(inner, &id)?;
            }
            for k in had.difference(&secrets) {
                self.world.keep_secret(&secret_name(&id, k), None)?;
            }
            if carry {
                settings = old.into_iter().filter(|(k, v)| m.settings.iter().any(|s| &s.key == k && s.kind != Kind::Password && s.accept(v).is_ok())).collect();
            }
        }

        // New files next to the old, then swapped.
        let (fresh, files) = (here.join("files.new"), here.join("files"));
        let _ = std::fs::remove_dir_all(&fresh);
        for (path, bytes) in &p.files {
            write(&fresh.join(path), bytes)?;
        }
        if files.exists() {
            std::fs::remove_dir_all(&files).map_err(|e| format!("Couldn't replace the old version: {e}"))?;
        }
        std::fs::rename(&fresh, &files).map_err(|e| format!("Couldn't put the plug-in in place: {e}"))?;

        let allowed: BTreeSet<String> = m.wants().into_iter().filter(|w| allow.contains(w)).collect();
        let on = inner.saved.plugins.get(&id).is_none_or(|s| s.on);
        inner.saved.kept.remove(&id);
        inner.saved.plugins.insert(id.clone(), Installed { version: m.version.clone(), source, on, allowed: allowed.clone(), settings, secrets, installed_at: now() });
        self.save(&inner.saved)?;
        let plugin = Plugin::new(p, allowed);
        plugin.live.lock().unwrap().say(format!("Installed version {}", m.version), false);
        inner.plugins.insert(id, plugin);
        Ok(())
    }

    /// Deletes a plug-in's passwords and memory.
    fn forget(&self, inner: &Inner, id: &str) -> Result<(), String> {
        let (kept, now) = (inner.saved.kept.get(id).map(|k| &k.secrets), inner.saved.plugins.get(id).map(|s| &s.secrets));
        let keys: BTreeSet<&String> = kept.into_iter().chain(now).flatten().collect();
        for k in keys {
            self.world.keep_secret(&secret_name(id, k), None)?;
        }
        let _ = std::fs::remove_file(self.opts.dir.join(id).join("memory.json"));
        Ok(())
    }

    /// Takes a plug-in away. Its settings stay for next time if `keep`.
    pub fn remove(&self, id: &str, keep: bool) -> Result<(), String> {
        let mut inner = self.inner.lock().unwrap();
        let p = inner.plugins.get_mut(id).ok_or("That plug-in isn't installed.")?;
        p.halt();
        if !keep {
            self.forget(&inner, id)?;
        }
        if let Some(s) = inner.saved.plugins.remove(id) {
            if keep {
                inner.saved.kept.insert(id.into(), Kept { source: s.source, settings: s.settings, secrets: s.secrets });
            }
        }
        self.save(&inner.saved)?;
        inner.plugins.remove(id);
        let here = self.opts.dir.join(id);
        let _ = std::fs::remove_dir_all(if keep { here.join("files") } else { here });
        drop(inner);
        self.world.changed();
        Ok(())
    }

    fn change(&self, id: &str, f: impl FnOnce(&Manifest, &mut Installed) -> Result<(), String>) -> Result<(), String> {
        let mut inner = self.inner.lock().unwrap();
        let m = inner.plugins.get(id).ok_or("That plug-in isn't installed.")?.package.manifest.clone();
        let old = inner.saved.plugins.get(id).cloned().ok_or("That plug-in isn't installed.")?;
        let mut new = old.clone();
        f(&m, &mut new)?;
        inner.saved.plugins.insert(id.into(), new);
        if let Err(e) = self.save(&inner.saved) {
            inner.saved.plugins.insert(id.into(), old);
            return Err(e);
        }
        self.refresh(&mut inner, id);
        drop(inner);
        self.world.changed();
        Ok(())
    }

    pub fn turn(&self, id: &str, on: bool) -> Result<(), String> {
        self.change(id, |_, s| {
            s.on = on;
            Ok(())
        })
    }

    /// Allows or stops one thing it wants.
    pub fn allow(&self, id: &str, key: &str, yes: bool) -> Result<(), String> {
        self.change(id, |m, s| {
            if !m.wants().iter().any(|w| w == key) {
                return Err("It doesn't ask for that.".into());
            }
            if yes {
                s.allowed.insert(key.into());
            } else {
                s.allowed.remove(key);
            }
            Ok(())
        })
    }

    /// Saves settings. Left out: unchanged. An empty text clears it.
    pub fn set(&self, id: &str, values: Map<String, Value>) -> Result<(), String> {
        self.change(id, |m, s| {
            let mut secrets = Vec::new();
            for (k, v) in values {
                let x = m.settings.iter().find(|x| x.key == k).ok_or("It has no such setting.")?;
                if v.is_null() || v.as_str() == Some("") {
                    match x.kind {
                        Kind::Password => secrets.push((k, None)),
                        _ => {
                            s.settings.remove(&k);
                        }
                    }
                    continue;
                }
                let v = x.accept(&v)?;
                match (x.kind, &v) {
                    (Kind::Password, Value::String(t)) => secrets.push((k, Some(t.clone()))),
                    _ => {
                        s.settings.insert(k, v);
                    }
                }
            }
            // After every value was accepted.
            for (k, v) in secrets {
                self.world.keep_secret(&secret_name(id, &k), v.as_deref())?;
            }
            Ok(())
        })
    }

    /// Presses one of its buttons, and waits for what it says.
    pub fn act(&self, id: &str, action: &str) -> Result<String, String> {
        let (tx, rx) = sync_channel(1);
        {
            let inner = self.inner.lock().unwrap();
            let p = inner.plugins.get(id).ok_or("That plug-in isn't installed.")?;
            if !p.package.manifest.actions.iter().any(|a| a.id == action) {
                return Err("It has no such button.".into());
            }
            let r = p.running.as_ref().ok_or("Turn it on first.")?;
            r.jobs.try_send(Job::Action(action.into(), tx)).map_err(|_| "It is busy or has stopped. Try again in a moment.")?;
        }
        match rx.recv_timeout(Duration::from_secs(130)) {
            Ok(Ok(v)) => Ok(spoolbook_data::clean(v.as_deref().unwrap_or("Done")).chars().take(300).collect()),
            Ok(Err(e)) => Err(e),
            Err(_) => Err("It stopped before it was done.".into()),
        }
    }

    /// Tells plug-ins that something happened. `from` caused it and isn't told.
    pub fn event(&self, e: Event, data: &Value, from: Option<&str>) {
        for (id, p) in &self.inner.lock().unwrap().plugins {
            if from == Some(id) || !p.package.manifest.events.contains(&e) || !p.allowed.read().unwrap().contains(&format!("read:{}", e.needs().id())) {
                continue;
            }
            if let Some(r) = &p.running {
                if r.jobs.try_send(Job::Event(e, data.clone())).is_err() {
                    p.live.lock().unwrap().say("Missed something that happened, because it was still busy", true);
                }
            }
        }
    }
}

impl Drop for Manager {
    fn drop(&mut self) {
        self.stop();
    }
}

impl Inner {
    fn withdrawn(&self, m: &Manifest) -> Option<String> {
        self.list.as_ref()?.withdrawn.iter().find(|w: &&Withdrawn| w.covers(m)).map(|w| w.why.clone())
    }

    fn offer(&self, e: &Entry, source: Source) -> Offer {
        let m = &e.manifest;
        let had: Option<Vec<String>> = self.plugins.get(&m.id).map(|p| p.package.manifest.wants());
        Offer {
            icon: e.icon.clone(),
            readme: e.readme.clone(),
            source,
            sha256: e.sha256.clone(),
            wants: wants(m, None, None, None),
            filaments: e.filaments,
            enchantments: e.enchantments,
            installed: self.saved.plugins.get(&m.id).map(|s| s.version.clone()),
            new_wants: had.map(|h| m.wants().into_iter().filter(|w| !h.contains(w)).collect()).unwrap_or_default(),
            withdrawn: self.withdrawn(m),
            manifest: m.clone(),
        }
    }
}

impl Plugin {
    fn new(package: Package, allowed: BTreeSet<String>) -> Plugin {
        let live = Live { state: State::Off, problem: None, log: VecDeque::new(), uses: BTreeMap::new() };
        Plugin { package, live: Arc::new(Mutex::new(live)), allowed: Arc::new(RwLock::new(allowed)), running: None }
    }

    /// Ends its program at once, whatever it is doing.
    fn halt(&mut self) {
        if let Some(r) = self.running.take() {
            r.switch.off();
        }
    }
}

/// Runs one plug-in, on its own thread.
struct Worker {
    manifest: Manifest,
    code: String,
    settings: Map<String, Value>,
    program: PathBuf,
    memory: PathBuf,
    world: Arc<dyn World>,
    live: Arc<Mutex<Live>>,
    allowed: Arc<RwLock<BTreeSet<String>>>,
    switch: Arc<Switch>,
    longest: Duration,
    /// When it began, all requests since, and those of each kind.
    minute: (Instant, u32, [u32; KINDS.len()]),
}

impl Worker {
    fn stopped(&self) -> bool {
        self.switch.is_off()
    }

    fn note(&self, state: State, problem: Option<String>) {
        // A stopped worker's plug-in may already run again, in another.
        if self.stopped() {
            return;
        }
        let changed = {
            let mut l = self.live.lock().unwrap();
            if let Some(p) = &problem {
                l.say(p.clone(), true);
            }
            let changed = l.state != state || l.problem != problem;
            l.state = state;
            l.problem = problem;
            changed
        };
        if changed {
            self.world.changed();
        }
    }

    fn work(mut self, jobs: Receiver<Job>) {
        let info = json!({ "api": crate::manifest::API, "data": spoolbook_data::VERSION, "id": self.manifest.id, "version": self.manifest.version, "settings": self.settings });
        let every = self.manifest.every_minutes.map(|m| Duration::from_secs(m as u64 * 60));
        let mut fails = 0;
        let mut next = every.map(|e| Instant::now() + e);
        let mut process: Option<Process> = None;
        while !self.stopped() {
            if process.is_none() {
                let (program, code, switch, longest) = (self.program.clone(), self.code.clone(), self.switch.clone(), self.longest);
                let started = Process::start(&program, code, info.clone(), switch, longest, &mut |n, a| self.answer(n, a)).and_then(|mut p| {
                    p.run("onStart", vec![], &mut |n, a| self.answer(n, a))?;
                    Ok(p)
                });
                match started {
                    Ok(p) => {
                        process = Some(p);
                        self.note(State::Running, None);
                    }
                    Err(Fail::Threw(e) | Fail::Gone(e)) => {
                        fails += 1;
                        if self.gave_up(fails, e) {
                            return;
                        }
                        // A little longer each time.
                        let until = Instant::now() + Duration::from_secs(10 * fails as u64);
                        while Instant::now() < until && !self.stopped() {
                            std::thread::sleep(Duration::from_millis(100));
                        }
                        continue;
                    }
                }
            }
            let (function, args, reply) = match jobs.recv_timeout(Duration::from_millis(200)) {
                Ok(Job::Event(e, data)) => ("onEvent", vec![json!(e.id()), data], None),
                Ok(Job::Action(id, tx)) => ("onAction", vec![json!(id)], Some(tx)),
                Err(RecvTimeoutError::Disconnected) => return,
                Err(RecvTimeoutError::Timeout) => {
                    if next.is_none_or(|n| Instant::now() < n) {
                        continue;
                    }
                    next = every.map(|e| Instant::now() + e);
                    ("onTimer", vec![], None)
                }
            };
            let Some(p) = process.as_mut() else { continue };
            let done = p.run(function, args, &mut |n, a| self.answer(n, a));
            if let Some(tx) = reply {
                let _ = tx.send(match &done {
                    Ok(v) => Ok(v.clone()),
                    Err(Fail::Threw(e) | Fail::Gone(e)) => Err(e.clone()),
                });
            }
            match done {
                Ok(_) => {
                    fails = 0;
                    self.note(State::Running, None);
                }
                // It went wrong this time; it can try again at the next one.
                Err(Fail::Threw(e)) => self.note(State::Problem, Some(e)),
                Err(Fail::Gone(e)) => {
                    process = None;
                    fails += 1;
                    if self.gave_up(fails, e) {
                        return;
                    }
                }
            }
        }
    }

    fn gave_up(&self, fails: u32, e: String) -> bool {
        if fails < FAILS {
            self.note(State::Problem, Some(e));
            return false;
        }
        self.note(State::Problem, Some(format!("{e} It failed {FAILS} times in a row, so SpoolBook stopped trying. Turn it off and on to try again.")));
        true
    }

    /// Counts a request, and refuses when it isn't one of [`KINDS`] or there are too many.
    fn count(&mut self, name: &str) -> Result<(), String> {
        if self.minute.0.elapsed() > Duration::from_secs(60) {
            self.minute = (Instant::now(), 0, [0; KINDS.len()]);
        }
        let (_, all, each) = &mut self.minute;
        *all = all.saturating_add(1);
        let no = match KINDS.iter().position(|k| k.0 == name) {
            _ if *all > PER_MINUTE => format!("too many requests: {PER_MINUTE} a minute is the most"),
            None => "SpoolBook has nothing with that name".into(),
            Some(i) => {
                each[i] = each[i].saturating_add(1);
                let most = KINDS[i].1;
                if each[i] <= most {
                    return Ok(());
                }
                format!("too many requests: {most} a minute is the most for {name}")
            }
        };
        std::thread::sleep(SLOW);
        Err(no)
    }

    /// Refuses what the person didn't allow, and remembers what was used.
    fn may(&self, key: &str) -> Result<(), String> {
        if !self.manifest.wants().iter().any(|w| w == key) {
            return Err(format!("plugin.json doesn't ask for {key}"));
        }
        if !self.allowed.read().unwrap().contains(key) {
            return Err(format!("this isn't allowed in SpoolBook's settings ({key})"));
        }
        let mut l = self.live.lock().unwrap();
        let u = l.uses.entry(key.into()).or_default();
        u.count += 1;
        u.last = Some(now());
        Ok(())
    }

    /// Answers one thing the plug-in asks for. The only way from its code to anything.
    fn answer(&mut self, name: &str, args: &str) -> Result<Value, String> {
        if self.stopped() {
            return Err("it was turned off".into());
        }
        self.count(name)?;
        if args.len() > engine::most(name) {
            return Err(engine::TOO_MUCH.into());
        }
        let mut args: Value = serde_json::from_str(args).map_err(|e| format!("{name}: {e}"))?;
        match name {
            "log" => {
                self.live.lock().unwrap().say(args["text"].as_str().unwrap_or_default(), false);
                Ok(Value::Null)
            }
            "read" => {
                let topic = args["topic"].as_str().unwrap_or_default();
                let topic = Read::from_id(topic).ok_or(format!("there is no data called {topic:?}"))?;
                self.may(&format!("read:{}", topic.id()))?;
                self.world.read(topic, &args["options"])
            }
            "write" => {
                let topic = args["topic"].as_str().unwrap_or_default();
                let topic = Write::from_id(topic).ok_or(format!("there is nothing to change called {topic:?}"))?;
                self.may(&format!("write:{}", topic.id()))?;
                let what = spoolbook_data::check(topic, args["value"].take())?;
                let said = self.world.write(&self.manifest, what)?;
                self.live.lock().unwrap().say(said, false);
                Ok(Value::Null)
            }
            "fetch" => {
                let r: net::Request = serde_json::from_value(args).map_err(|e| format!("fetch: {e}"))?;
                let places: Vec<(String, Place)> = self
                    .manifest
                    .network
                    .iter()
                    .filter_map(|n| {
                        let place = match (&n.host, &n.setting) {
                            (Some(h), _) => Place::Website(h.clone()),
                            (_, Some(s)) => Place::Typed(net::address(self.settings.get(s)?.as_str()?).ok()?),
                            _ => return None,
                        };
                        Some((n.key(), place))
                    })
                    .collect();
                let only: Vec<Place> = places.iter().map(|p| p.1.clone()).collect();
                let (url, place) = net::place(&r, &only)?;
                let key = &places.iter().find(|p| &p.1 == place).expect("one of them").0;
                self.may(key)?;
                net::fetch(&r, &url, place)
            }
            "memory.get" => Ok(std::fs::read(&self.memory).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or(Value::Null)),
            "memory.set" => {
                let bytes = serde_json::to_vec(&args["value"]).map_err(|e| e.to_string())?;
                if bytes.len() > MAX_MEMORY {
                    return Err(format!("memory can hold {} KB at most", MAX_MEMORY / 1024));
                }
                write(&self.memory, &bytes)?;
                Ok(Value::Null)
            }
            _ => Err("SpoolBook has nothing with that name".into()),
        }
    }
}
