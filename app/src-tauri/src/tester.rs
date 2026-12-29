//! Trying a printer nobody has tried yet (spec §6i): check it, show the report,
//! and, only when the person presses Send, put it in the private inbox.
//!
//! Which reports were sent, and the key to follow or delete each, stay in this
//! computer's app folder, never in the library. Not offered to phones or
//! through the Hub: the check reaches into this computer's network.

use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use spoolbook_core::library::now_rfc3339;
use spoolbook_probe::{check, Ask, Report};
use tauri::State;

use crate::{AppState, CmdResult};

const INBOX: &str = "https://spoolbook.net/inbox/reports";
const UNREACHABLE: &str = "SpoolBook's inbox can't be reached. Save the report as a file and try again later.";

/// One change to the list at a time.
static LIST: Mutex<()> = Mutex::new(());

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
struct Sent {
    id: String,
    key: String,
    at: String,
    printer: String,
    #[serde(default)]
    status: String,
    #[serde(default)]
    message: String,
    #[serde(default)]
    version: String,
    #[serde(default)]
    changed: String,
}

/// What the screen gets: everything but the key.
#[derive(Debug, Clone, Serialize)]
pub struct SentReport {
    id: String,
    at: String,
    printer: String,
    /// `received`, `looking`, `question`, `try_this`, `fixed`, `closed`, or `gone`.
    status: String,
    message: String,
    version: String,
    changed: String,
}

impl From<Sent> for SentReport {
    fn from(s: Sent) -> Self {
        SentReport { id: s.id, at: s.at, printer: s.printer, status: s.status, message: s.message, version: s.version, changed: s.changed }
    }
}

fn file(state: &AppState) -> CmdResult<PathBuf> {
    Ok(state.settings_path.parent().ok_or("No settings folder")?.join("printer-reports.json"))
}

fn load(path: &PathBuf) -> Vec<Sent> {
    std::fs::read(path).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}

fn save(path: &PathBuf, list: &[Sent]) -> CmdResult<()> {
    if let Some(d) = path.parent() {
        std::fs::create_dir_all(d).map_err(crate::err)?;
    }
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, serde_json::to_vec_pretty(list).map_err(crate::err)?).map_err(crate::err)?;
    std::fs::rename(&tmp, path).map_err(crate::err)
}

fn agent() -> ureq::Agent {
    ureq::AgentBuilder::new().redirects(0).timeout_connect(Duration::from_secs(6)).timeout(Duration::from_secs(20)).build()
}

/// The inbox's answer: its JSON, or (code, words to show).
fn answer(r: Result<ureq::Response, ureq::Error>) -> Result<Value, (u16, String)> {
    use std::io::Read;
    let (ok, r) = match r {
        Ok(r) => ((200..300).contains(&r.status()), r),
        Err(ureq::Error::Status(_, r)) => (false, r),
        Err(ureq::Error::Transport(_)) => return Err((0, UNREACHABLE.into())),
    };
    let code = r.status();
    let mut text = String::new();
    let _ = r.into_reader().take(64 * 1024).read_to_string(&mut text);
    // Not the inbox's JSON (the website's "not found" page): the inbox isn't there.
    let v: Value = serde_json::from_str(&text).map_err(|_| (0, UNREACHABLE.to_string()))?;
    if ok {
        Ok(v)
    } else {
        Err((code, v["error"].as_str().map(|e| words(e, 200)).unwrap_or_else(|| UNREACHABLE.into())))
    }
}

/// "Anycubic" + "Anycubic Kobra S1 Max" says the maker once.
fn full_name(maker: &str, model: &str) -> String {
    if model.to_lowercase().starts_with(&maker.to_lowercase()) {
        model.to_string()
    } else {
        format!("{maker} {model}").trim().to_string()
    }
}

fn words(s: &str, most: usize) -> String {
    s.chars().filter(|c| !c.is_control() || *c == '\n').take(most).collect()
}

fn valid_id(id: &str) -> bool {
    id.len() == 16 && id.chars().all(|c| c.is_ascii_hexdigit())
}

/// Takes the inbox's answer into the list. Text from the inbox is cut, and only ever shown as text.
fn take_answer(s: &mut Sent, r: Result<Value, (u16, String)>) {
    match r {
        Ok(v) => {
            let t = |k: &str, n| words(v[k].as_str().unwrap_or(""), n);
            s.status = t("status", 20);
            s.message = t("message", 1000);
            s.version = t("version", 40);
            s.changed = t("changed", 40);
        }
        Err((404, _)) => s.status = "gone".into(),
        Err(_) => {}
    }
}

fn send_to(inbox: &str, path: &PathBuf, report: &Value) -> CmdResult<SentReport> {
    let v = answer(agent().post(inbox).set("Content-Type", "application/json").send_string(&report.to_string())).map_err(|(_, e)| e)?;
    let (id, key) = (v["id"].as_str().unwrap_or(""), v["key"].as_str().unwrap_or(""));
    if !valid_id(id) || key.is_empty() || key.len() > 200 {
        return Err(UNREACHABLE.into());
    }
    let printer = words(&full_name(report["maker"].as_str().unwrap_or(""), report["model"].as_str().unwrap_or("")), 120);
    let at = now_rfc3339();
    let s = Sent { id: id.into(), key: key.into(), at: at.clone(), printer, status: "received".into(), message: String::new(), version: String::new(), changed: at };
    let _one = LIST.lock().unwrap();
    let mut list = load(path);
    list.insert(0, s.clone());
    save(path, &list)?;
    Ok(s.into())
}

fn refresh_from(inbox: &str, path: &PathBuf) -> CmdResult<()> {
    let open: Vec<Sent> = load(path).into_iter().filter(|s| s.status != "gone").collect();
    let a = agent();
    let mut news = Vec::new();
    for s in open {
        news.push((s.id.clone(), answer(a.get(&format!("{inbox}/{}", s.id)).set("Authorization", &format!("Bearer {}", s.key)).call())));
    }
    let _one = LIST.lock().unwrap();
    let mut list = load(path);
    for (id, r) in news {
        if let Some(s) = list.iter_mut().find(|s| s.id == id) {
            take_answer(s, r);
        }
    }
    save(path, &list)
}

fn remove_from(inbox: &str, path: &PathBuf, id: &str) -> CmdResult<()> {
    let s = load(path).into_iter().find(|s| s.id == id).ok_or("That report isn't in your list.")?;
    if s.status != "gone" {
        match answer(agent().delete(&format!("{inbox}/{}", s.id)).set("Authorization", &format!("Bearer {}", s.key)).call()) {
            Ok(_) | Err((404, _)) => {}
            // Keep it (and its key) so deleting can be tried again.
            Err((_, _)) => return Err("SpoolBook's inbox can't be reached, so the report is still there. Try again later.".into()),
        }
    }
    let _one = LIST.lock().unwrap();
    let mut list = load(path);
    list.retain(|s| s.id != id);
    save(path, &list)
}

#[derive(Deserialize)]
pub struct CheckArgs {
    /// The printer's record, for the access code already saved for it.
    id: Option<String>,
    host: String,
    maker: String,
    model: String,
    kind: String,
    serial: Option<String>,
    code: Option<String>,
    /// More to keep out: its nickname, its linked serial.
    #[serde(default)]
    hide: Vec<String>,
}

#[tauri::command]
pub async fn tester_check(app: tauri::AppHandle, args: CheckArgs) -> CmdResult<Report> {
    let version = app.package_info().version.to_string();
    tauri::async_runtime::spawn_blocking(move || {
        let bambu = if args.kind == "bambu" { crate::scrying::bambu_try(args.id.as_deref(), &args.host, args.serial.as_deref().unwrap_or(""), args.code.as_deref()).ok() } else { None };
        check(&Ask { host: args.host, maker: args.maker, model: args.model, kind: args.kind, bambu, hide: args.hide, app: version })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn tester_send(state: State<'_, Arc<AppState>>, report: Value) -> CmdResult<SentReport> {
    let path = file(&state)?;
    tauri::async_runtime::spawn_blocking(move || send_to(INBOX, &path, &report)).await.map_err(|e| e.to_string())?
}

/// The reports sent from this computer. `refresh` asks the inbox for news; with
/// nothing sent, nothing is asked.
#[tauri::command]
pub async fn tester_reports(state: State<'_, Arc<AppState>>, refresh: bool) -> CmdResult<Vec<SentReport>> {
    let path = file(&state)?;
    tauri::async_runtime::spawn_blocking(move || {
        if refresh && !load(&path).is_empty() {
            refresh_from(INBOX, &path)?;
        }
        Ok(load(&path).into_iter().map(Into::into).collect())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Deletes a report from the inbox, then from the list.
#[tauri::command]
pub async fn tester_remove(state: State<'_, Arc<AppState>>, id: String) -> CmdResult<()> {
    let path = file(&state)?;
    tauri::async_runtime::spawn_blocking(move || remove_from(INBOX, &path, &id)).await.map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::io::{Read, Write};
    use std::net::TcpListener;

    /// Answers one request after another with these, and hands back what was asked.
    fn inbox(answers: Vec<(&'static str, String)>) -> (String, std::thread::JoinHandle<Vec<String>>) {
        let l = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/inbox/reports", l.local_addr().unwrap());
        let j = std::thread::spawn(move || {
            answers
                .into_iter()
                .map(|(code, body)| {
                    let (mut s, _) = l.accept().unwrap();
                    let _ = s.set_read_timeout(Some(Duration::from_millis(400)));
                    let mut all = Vec::new();
                    let mut b = [0u8; 4096];
                    while let Ok(n) = s.read(&mut b) {
                        if n == 0 {
                            break;
                        }
                        all.extend(&b[..n]);
                    }
                    let _ = write!(s, "HTTP/1.1 {code}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
                    String::from_utf8_lossy(&all).into_owned()
                })
                .collect()
        });
        (url, j)
    }

    const ID: &str = "0123456789abcdef";

    #[test]
    fn send_follow_delete() {
        let d = tempfile::tempdir().unwrap();
        let path = d.path().join("printer-reports.json");
        let (url, j) = inbox(vec![
            ("201 Created", json!({ "id": ID, "key": "k".repeat(48) }).to_string()),
            ("200 OK", json!({ "status": "try_this", "message": "Slots\u{7} show now", "version": "0.5.1", "changed": "2027-01-02T00:00:00Z" }).to_string()),
            ("500 Oops", "{}".into()),
            ("200 OK", "{}".into()),
        ]);
        let s = send_to(&url, &path, &json!({ "maker": "Creality", "model": "Creality K2 Plus" })).unwrap();
        assert_eq!((s.printer.as_str(), s.status.as_str()), ("Creality K2 Plus", "received"));
        assert!(!serde_json::to_string(&s).unwrap().contains("kkk"), "the key stays here");
        refresh_from(&url, &path).unwrap();
        assert_eq!((load(&path)[0].status.as_str(), load(&path)[0].message.as_str()), ("try_this", "Slots show now"));
        assert!(remove_from(&url, &path, ID).is_err());
        assert_eq!(load(&path).len(), 1, "kept, to try again");
        remove_from(&url, &path, ID).unwrap();
        assert!(load(&path).is_empty());
        let asked = j.join().unwrap();
        assert!(asked[0].starts_with("POST /inbox/reports ") && asked[0].contains("K2 Plus"));
        assert!(asked[1].starts_with(&format!("GET /inbox/reports/{ID} ")) && asked[1].contains("Bearer kkk"));
        assert!(asked[3].starts_with("DELETE "));
    }

    #[test]
    fn no_inbox_there_says_so_and_keeps_nothing() {
        let d = tempfile::tempdir().unwrap();
        let path = d.path().join("printer-reports.json");
        let (url, _) = inbox(vec![("404 Not Found", "<html>Not found</html>".into())]);
        assert_eq!(send_to(&url, &path, &json!({})).unwrap_err(), UNREACHABLE);
        assert!(load(&path).is_empty());
    }

    #[test]
    fn a_report_removed_there_is_gone_and_a_bad_moment_changes_nothing() {
        let mut s = Sent { id: ID.into(), key: "k".into(), at: "".into(), printer: "".into(), status: "looking".into(), message: "".into(), version: "".into(), changed: "".into() };
        take_answer(&mut s, Err((0, UNREACHABLE.into())));
        assert_eq!(s.status, "looking");
        take_answer(&mut s, Err((404, "".into())));
        assert_eq!(s.status, "gone");
    }
}
