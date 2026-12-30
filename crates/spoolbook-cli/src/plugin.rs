//! Tools for plug-ins (docs/PLUGINS.md): for makers, for the check on GitHub,
//! and for publishing the list. None of them run a plug-in's code.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use spoolbook_core::lore::load_reagents;
use spoolbook_core::store::FolderStore;
use spoolbook_plugins::list::{file_name, Entry, List, Withdrawn, FILE};
use spoolbook_plugins::manifest::version;
use spoolbook_plugins::Package;

pub const USAGE: &str = "  spoolbook plugin check <plug-in folder>
  spoolbook plugin pack <plug-in folder> [out folder]
  spoolbook plugin check-all <plugins folder> [--before <older plugins folder>]
  spoolbook plugin list <plugins folder> <out folder> --serial <number> [--was <published plugins.json>]
  spoolbook plugin verify <plugins.json with its .sig>";

/// Our own plug-ins with code. Nobody else's go in the list until the system
/// shuts the engine in, not only JavaScript (SPEC §6h, Next).
const OUR_CODE: &[&str] = &["low-filament-list", "print-finished-note", "print-webhook", "weekly-summary"];

pub fn run(args: &[String]) -> Result<(), String> {
    let dir = |i: usize| args.get(i).filter(|a| !a.starts_with("--")).map(PathBuf::from);
    match (args.first().map(String::as_str), dir(1)) {
        (Some("check"), Some(d)) => {
            print!("{}", describe(&open(&d)?, None));
            println!("\nIt's a good plug-in. Try it in SpoolBook: pack it, then Hub Settings, Plug-ins, Install from a file.");
            Ok(())
        }
        (Some("pack"), Some(d)) => {
            let p = open(&d)?;
            let out = dir(2).unwrap_or_default().join(file_name(&p.manifest));
            std::fs::write(&out, p.pack()?).map_err(|e| format!("{}: {e}", out.display()))?;
            println!("Wrote {}", out.display());
            Ok(())
        }
        (Some("check-all"), Some(d)) => check_all(&d, super::flag(args, "--before").as_deref().map(Path::new)),
        (Some("list"), Some(d)) => {
            let out = dir(2).ok_or(USAGE)?;
            let serial = super::flag(args, "--serial").and_then(|s| s.parse().ok()).ok_or("--serial <number> is needed")?;
            list(&d, &out, serial, super::flag(args, "--was").as_deref().map(Path::new))
        }
        (Some("verify"), Some(f)) => verify(&f),
        _ => Err(format!("usage:\n{USAGE}")),
    }
}

/// Reads and checks one, its code included.
fn open(dir: &Path) -> Result<Package, String> {
    let lines = |e: Vec<String>| e.iter().map(|l| format!("{}: {l}", dir.display())).collect::<Vec<_>>().join("\n");
    let p = if dir.is_file() { Package::from_bytes(&std::fs::read(dir).map_err(|e| e.to_string())?) } else { Package::from_dir(dir) }.map_err(lines)?;
    p.check_code().map_err(|e| lines(vec![e]))?;
    p.pack().map_err(|e| lines(vec![e]))?;
    let taken = match p.filaments() {
        f if f.is_empty() => vec![],
        f => {
            let known = known()?;
            f.into_iter().filter(|id| known.contains(*id)).map(|id| format!("reagents/{id}.json: SpoolBook has a filament with this id already, and a pack can only add. Give it another id")).collect()
        }
    };
    if !taken.is_empty() {
        return Err(lines(taken));
    }
    Ok(p)
}

/// The ids of SpoolBook's own filaments, from this repository.
fn known() -> Result<&'static HashSet<String>, String> {
    static KNOWN: OnceLock<Result<HashSet<String>, String>> = OnceLock::new();
    let read = || {
        let store = FolderStore::new(Path::new(env!("CARGO_MANIFEST_DIR")).join("../../lore"));
        let all = load_reagents(&super::bundled_layers(&store)).map_err(|e| e.to_string())?;
        // Without them nothing would be refused.
        if all.reagents.is_empty() {
            return Err("SpoolBook's own filaments (lore/) weren't found. Run this from its repository.".into());
        }
        Ok(all.reagents.into_iter().map(|r| r.id).collect())
    };
    KNOWN.get_or_init(read).as_ref().map_err(Clone::clone)
}

/// Every plug-in in the folder, by id. The error names everything that's wrong.
fn open_all(dir: &Path) -> Result<BTreeMap<String, Package>, String> {
    let (mut out, mut bad) = (BTreeMap::new(), Vec::new());
    for e in std::fs::read_dir(dir).map_err(|e| format!("{}: {e}", dir.display()))? {
        let e = e.map_err(|e| e.to_string())?;
        let name = e.file_name().to_string_lossy().into_owned();
        let kind = e.file_type().map_err(|e| e.to_string())?;
        if !kind.is_dir() {
            if kind.is_symlink() || !["README.md", "withdrawn.json"].contains(&name.as_str()) {
                bad.push(format!("{name}: only folders with a plug-in belong here"));
            }
            continue;
        }
        match open(&e.path()) {
            Ok(p) if p.manifest.id != name => bad.push(format!("{name}: the folder's name must be the plug-in's id, {}", p.manifest.id)),
            Ok(p) => {
                out.insert(name, p);
            }
            Err(e) => bad.push(e),
        }
    }
    // One plug-in's id can be the start of another's.
    let mut whose: HashMap<&String, &String> = HashMap::new();
    for (id, p) in &out {
        for f in p.files.keys().filter(|f| f.contains('/')) {
            if let Some(other) = whose.insert(f, id) {
                bad.push(format!("{id}: {f} is in {other} too"));
            }
        }
    }
    if bad.is_empty() {
        Ok(out)
    } else {
        Err(bad.join("\n"))
    }
}

fn withdrawn(dir: &Path) -> Result<Vec<Withdrawn>, String> {
    let bytes = std::fs::read(dir.join("withdrawn.json")).map_err(|e| format!("withdrawn.json: {e}"))?;
    let list: Vec<Withdrawn> = serde_json::from_slice(&bytes).map_err(|e| format!("withdrawn.json: {e}"))?;
    match list.iter().find(|w| w.why.trim().is_empty() || w.up_to.as_deref().is_some_and(|v| version(v).is_none())) {
        Some(w) => Err(format!("withdrawn.json: {} needs a \"why\", and \"up_to\" must look like 1.2.0", w.id)),
        None => Ok(list),
    }
}

/// What someone should look at before saying yes.
fn describe(p: &Package, old: Option<&Package>) -> String {
    let m = &p.manifest;
    let had = old.map(|o| o.manifest.wants()).unwrap_or_default();
    let new = |key: &str| if old.is_some() && !had.iter().any(|h| h == key) { "  <- new in this version" } else { "" };
    let mut s = match old {
        Some(o) => format!("{} {} -> {}, by {}\n", m.name, o.manifest.version, m.version, m.author.name),
        None => format!("{} {}, by {}\n", m.name, m.version, m.author.name),
    };
    s.push_str(&format!("  {}\n  License: {}\n", m.summary, m.license));
    for a in &m.access {
        s.push_str(&format!("  {} (\"{}\"){}\n", a.words(), a.why, new(&a.key())));
    }
    for n in &m.network {
        let to = n.host.clone().unwrap_or_else(|| format!("the address typed in {:?}", n.setting.as_deref().unwrap_or_default()));
        s.push_str(&format!("  Connect to {to} (\"{}\"){}\n", n.why, new(&n.key())));
    }
    if m.wants().is_empty() {
        s.push_str("  Asks for no data and no connection\n");
    }
    if !m.name.is_ascii() || !m.author.name.is_ascii() {
        s.push_str("  LOOK: a name has letters that aren't plain English ones. Make sure it doesn't imitate another name.\n");
    }
    if p.count("reagents/") > 0 {
        s.push_str(&format!("  Filaments: {}\n", p.count("reagents/")));
    }
    for e in p.enchantments() {
        let values: Vec<String> = e.values.iter().map(|(k, v)| format!("{k} {v}")).collect();
        s.push_str(&format!("  Enchantment: {} ({})\n", e.name, values.join(", ")));
    }
    if let Some(c) = p.code() {
        s.push_str(&format!("  Code: {} lines, {} KB\n", c.lines().count(), c.len().div_ceil(1024)));
        // Not wrong by itself, but nobody can review what they can't read.
        let long = c.lines().map(str::len).max().unwrap_or(0);
        if long > 500 {
            s.push_str(&format!("  LOOK: a line of code is {long} characters long. It may be squeezed or hidden; ask for the readable code.\n"));
        }
        for word in ["eval(", "Function(", "fromCharCode", "atob"] {
            if c.contains(word) {
                s.push_str(&format!("  LOOK: the code uses {word:?}, which can hide what it does.\n"));
            }
        }
    }
    s
}

fn check_all(dir: &Path, before: Option<&Path>) -> Result<(), String> {
    let now = open_all(dir)?;
    withdrawn(dir)?;
    let mut bad = Vec::new();
    let mut changed = 0;
    for (id, p) in &now {
        // An older one that no longer passes counts as new.
        let old = before.map(|b| b.join(id)).filter(|d| d.is_dir()).and_then(|d| Package::from_dir(&d).ok());
        if old.as_ref().is_some_and(|o| o.files == p.files) {
            continue;
        }
        if old.as_ref().is_some_and(|o| version(&p.manifest.version) <= version(&o.manifest.version)) {
            bad.push(format!("{id}: it changed, so \"version\" in plugin.json has to go up from {}", old.as_ref().unwrap().manifest.version));
        }
        changed += 1;
        println!("{}", describe(p, old.as_ref()));
    }
    if !bad.is_empty() {
        return Err(bad.join("\n"));
    }
    println!("{} plug-ins, {changed} new or changed. All of them pass.", now.len());
    Ok(())
}

/// Packs every plug-in and writes the list to sign. What is out already keeps
/// its exact contents: a changed plug-in needs a new version.
fn list(dir: &Path, out: &Path, serial: u64, was: Option<&Path>) -> Result<(), String> {
    let old: Option<List> = match was {
        Some(f) => Some(serde_json::from_slice(&std::fs::read(f).map_err(|e| format!("{}: {e}", f.display()))?).map_err(|e| format!("{}: {e}", f.display()))?),
        None => None,
    };
    if old.as_ref().is_some_and(|o| o.serial >= serial) {
        return Err("The published list is newer than this one would be.".into());
    }
    std::fs::create_dir_all(out).map_err(|e| e.to_string())?;
    let mut entries = Vec::new();
    for (id, p) in open_all(dir)? {
        if p.code().is_some() && !OUR_CODE.contains(&id.as_str()) {
            println!("LEFT OUT  {} has code and isn't ours. It can be listed once the system shuts plug-ins in (docs/PLUGINS.md)\n", p.manifest.name);
            continue;
        }
        let packed = p.pack()?;
        let e = Entry::new(&p, &packed);
        let published = old.iter().flat_map(|o| &o.plugins).find(|x| x.manifest.id == id);
        match published {
            Some(x) if x.sha256 == e.sha256 => {}
            Some(x) if version(&x.manifest.version) >= version(&p.manifest.version) => return Err(format!("{id} changed since {} was published. Give it a new version.", x.manifest.version)),
            _ => {
                std::fs::write(out.join(e.file()), &packed).map_err(|e| e.to_string())?;
                println!("{}{}", if published.is_some() { "UPDATE  " } else { "NEW  " }, describe(&p, None));
            }
        }
        entries.push(e);
    }
    for x in old.iter().flat_map(|o| &o.plugins).filter(|x| !entries.iter().any(|e| e.manifest.id == x.manifest.id)) {
        println!("GONE  {} (people who have it keep it, unless withdrawn.json names it)\n", x.manifest.name);
    }
    let withdrawn = withdrawn(dir)?;
    for w in &withdrawn {
        println!("WITHDRAWN  {} up to {}: {}\n", w.id, w.up_to.as_deref().unwrap_or("every version"), w.why);
    }
    for w in old.iter().flat_map(|o| &o.withdrawn).filter(|w| !still(w, &withdrawn)) {
        println!("LOOK: {} was withdrawn up to {}, and this list withdraws less of it. People could run it again. ({})\n", w.id, w.up_to.as_deref().unwrap_or("every version"), w.why);
    }
    let json = serde_json::to_vec(&List::new(serial, entries, withdrawn)).map_err(|e| e.to_string())?;
    std::fs::write(out.join(FILE), json).map_err(|e| e.to_string())
}

/// Whether all that was withdrawn still is.
fn still(was: &Withdrawn, now: &[Withdrawn]) -> bool {
    now.iter().filter(|w| w.id == was.id).any(|w| match (&was.up_to, &w.up_to) {
        (_, None) => true,
        (None, Some(_)) => false,
        (Some(a), Some(b)) => version(a) <= version(b),
    })
}

/// Checks a signed list the way the app will, with the key inside the app.
fn verify(file: &Path) -> Result<(), String> {
    let conf: serde_json::Value = serde_json::from_str(include_str!("../../../app/src-tauri/tauri.conf.json")).map_err(|e| e.to_string())?;
    let key = conf["plugins"]["updater"]["pubkey"].as_str().ok_or("tauri.conf.json has no update key")?;
    let bytes = std::fs::read(file).map_err(|e| format!("{}: {e}", file.display()))?;
    let sig = std::fs::read_to_string(format!("{}.sig", file.display())).map_err(|e| format!("{}.sig: {e}", file.display()))?;
    let l = List::verify(&bytes, &sig, key, 0)?;
    println!("Signed: {} plug-ins, {} withdrawn.", l.plugins.len(), l.withdrawn.len());
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn copy(name: &str, to: &Path) {
        let from = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../plugins").join(name);
        std::fs::create_dir_all(to.join(name)).unwrap();
        for e in std::fs::read_dir(from).unwrap() {
            let e = e.unwrap();
            std::fs::copy(e.path(), to.join(name).join(e.file_name())).unwrap();
        }
    }

    #[test]
    fn the_repository_s_plugins_pass() {
        check_all(&Path::new(env!("CARGO_MANIFEST_DIR")).join("../../plugins"), None).unwrap();
    }

    #[test]
    fn a_pack_cannot_name_a_filament_we_have() {
        let d = tempfile::tempdir().unwrap();
        let put = |plugin: &str, id: &str| {
            let at = d.path().join(plugin);
            std::fs::create_dir_all(at.join("reagents")).unwrap();
            let m = serde_json::json!({ "api": 1, "id": plugin, "name": "Pack", "version": "1.0.0", "summary": "s", "author": { "name": "Lundo" }, "license": "MIT" });
            let f = serde_json::json!({ "id": id, "brand": "b", "name": "n", "family": "PETG", "sources": [{ "kind": "data_sheet", "name": "x" }] });
            for (name, text) in [("plugin.json".to_string(), m.to_string()), ("README.md".into(), "x".into()), ("LICENSE".into(), "x".into()), (format!("reagents/{id}.json"), f.to_string())] {
                std::fs::write(at.join(name), text).unwrap();
            }
        };
        let ours = known().unwrap().iter().find(|id| id.starts_with("esun-petg")).unwrap();
        put("esun", ours);
        assert!(open_all(d.path()).unwrap_err().contains("already"));
        std::fs::remove_file(d.path().join(format!("esun/reagents/{ours}.json"))).unwrap();
        put("esun", "esun-two-zzz");
        open_all(d.path()).unwrap();
        put("esun-two", "esun-two-zzz");
        assert!(open_all(d.path()).unwrap_err().contains("is in esun too"));
    }

    #[test]
    fn a_withdrawal_that_shrinks_is_noticed() {
        let w = |id: &str, up_to: Option<&str>| Withdrawn { id: id.into(), up_to: up_to.map(String::from), why: "x".into() };
        assert!(still(&w("a", Some("1.9.0")), &[w("b", None), w("a", Some("1.10.0"))]));
        assert!(still(&w("a", Some("1.0.0")), &[w("a", None)]) && still(&w("a", None), &[w("a", None)]));
        assert!(!still(&w("a", Some("1.10.0")), &[w("a", Some("1.9.0"))]));
        assert!(!still(&w("a", None), &[w("a", Some("9.0.0"))]));
        assert!(!still(&w("a", None), &[w("b", None)]));
    }

    #[test]
    fn code_of_others_is_not_listed_yet() {
        let (d, out) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        copy("weekly-summary", d.path());
        copy("weekly-summary", &d.path().join("x"));
        std::fs::rename(d.path().join("x/weekly-summary"), d.path().join("their-own")).unwrap();
        std::fs::remove_dir(d.path().join("x")).unwrap();
        let file = d.path().join("their-own/plugin.json");
        std::fs::write(&file, std::fs::read_to_string(&file).unwrap().replace("weekly-summary", "their-own")).unwrap();
        std::fs::write(d.path().join("withdrawn.json"), "[]").unwrap();
        list(d.path(), out.path(), 1, None).unwrap();
        let l: List = serde_json::from_slice(&std::fs::read(out.path().join(FILE)).unwrap()).unwrap();
        assert_eq!(l.plugins.iter().map(|e| e.manifest.id.as_str()).collect::<Vec<_>>(), ["weekly-summary"]);
        assert!(!out.path().join("their-own-1.0.0.sbplugin").exists());
    }

    #[test]
    fn a_change_needs_a_new_version() {
        let (a, b, out) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        for d in [&a, &b] {
            copy("weekly-summary", d.path());
            std::fs::write(d.path().join("withdrawn.json"), "[]").unwrap();
        }
        check_all(b.path(), Some(a.path())).unwrap();
        list(a.path(), out.path(), 1, None).unwrap();
        let was = out.path().join(FILE);
        let next = tempfile::tempdir().unwrap();
        list(b.path(), next.path(), 2, Some(&was)).unwrap();
        assert!(!next.path().join("weekly-summary-1.0.0.sbplugin").exists(), "it is out already");
        assert!(list(b.path(), next.path(), 1, Some(&was)).is_err());

        let code = b.path().join("weekly-summary/main.js");
        std::fs::write(&code, "// changed").unwrap();
        assert!(check_all(b.path(), Some(a.path())).unwrap_err().contains("version"));
        assert!(list(b.path(), next.path(), 2, Some(&was)).unwrap_err().contains("new version"));
        std::fs::write(&code, "function (").unwrap();
        assert!(check_all(b.path(), None).unwrap_err().contains("JavaScript"));
        std::fs::write(b.path().join("run.sh"), "").unwrap();
        assert!(check_all(b.path(), None).unwrap_err().contains("run.sh"));
    }
}
