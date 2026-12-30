//! Model sites (spec "Portals"): a model site's live pages in a SpoolBook
//! window of its own. You sign in and browse as usual; when you download a
//! model, SpoolBook keeps the file and opens Add model with the page it came
//! from as its source. Nothing is scraped, and the site's pages never reach
//! SpoolBook's commands (only the main window has those).

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};

use serde::{Deserialize, Serialize};
use tauri::webview::{DownloadEvent, NewWindowResponse};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

use crate::CmdResult;

/// A model site SpoolBook knows.
#[derive(Debug, Clone, Serialize)]
pub struct Site {
    pub id: &'static str,
    pub name: &'static str,
    pub url: &'static str,
    /// Hosts that belong to it (downloads may come from a CDN elsewhere).
    pub hosts: &'static [&'static str],
}

pub const SITES: &[Site] = &[
    Site { id: "makerworld", name: "MakerWorld", url: "https://makerworld.com/", hosts: &["makerworld.com"] },
    Site { id: "printables", name: "Printables", url: "https://www.printables.com/", hosts: &["printables.com"] },
    Site { id: "thingiverse", name: "Thingiverse", url: "https://www.thingiverse.com/", hosts: &["thingiverse.com"] },
    Site { id: "thangs", name: "Thangs", url: "https://thangs.com/", hosts: &["thangs.com"] },
    Site { id: "cults3d", name: "Cults3D", url: "https://cults3d.com/", hosts: &["cults3d.com"] },
    Site { id: "myminifactory", name: "MyMiniFactory", url: "https://www.myminifactory.com/", hosts: &["myminifactory.com"] },
];

/// A finished download, sent to the main window.
#[derive(Debug, Clone, Serialize)]
pub struct Downloaded {
    pub site: String,
    pub site_name: String,
    pub path: String,
    pub name: String,
    /// The page it was downloaded from (the model's page, for credit).
    pub page: String,
    pub ok: bool,
}

/// Where each download in progress is going: download url → (path, page).
fn pending() -> &'static Mutex<HashMap<String, (PathBuf, String)>> {
    static P: OnceLock<Mutex<HashMap<String, (PathBuf, String)>>> = OnceLock::new();
    P.get_or_init(Default::default)
}

fn label(site: &str) -> String {
    format!("portal-{site}")
}

/// A file name nothing refuses, from what the site suggested.
fn clean_name(name: &str) -> String {
    let s: String = name.chars().map(|c| if c.is_control() || "/\\:*?\"<>|".contains(c) { '_' } else { c }).collect();
    let s = s.trim_matches(|c: char| c == '.' || c == ' ').to_string();
    if s.is_empty() { "download".into() } else { s }
}

/// A free path in `dir` for `name`: "name (2).ext" when taken.
fn free_path(dir: &std::path::Path, name: &str) -> PathBuf {
    let p = dir.join(name);
    if !p.exists() {
        return p;
    }
    let (stem, ext) = match name.rsplit_once('.') {
        Some((s, e)) if !s.is_empty() => (s.to_string(), format!(".{e}")),
        _ => (name.to_string(), String::new()),
    };
    (2..1000).map(|n| dir.join(format!("{stem} ({n}){ext}"))).find(|p| !p.exists()).unwrap_or(p)
}

#[derive(Deserialize)]
pub struct OpenArgs {
    site: String,
    /// A page to open instead of the site's home page (another site, for "Other").
    #[serde(default)]
    url: Option<String>,
}

/// Opens (or brings forward) a model site's window.
#[tauri::command]
pub fn portal_open(app: AppHandle, args: OpenArgs) -> CmdResult<()> {
    let site = SITES.iter().find(|s| s.id == args.site);
    let (id, name, start) = match (site, args.url.as_deref()) {
        (Some(s), None) => (s.id.to_string(), s.name.to_string(), s.url.to_string()),
        (Some(s), Some(u)) => (s.id.to_string(), s.name.to_string(), u.to_string()),
        (None, Some(u)) => ("other".to_string(), "Model site".to_string(), u.to_string()),
        (None, None) => return Err("Unknown model site.".into()),
    };
    let url: tauri::Url = start.parse().map_err(|_| format!("That isn't a web address: {start}"))?;
    if url.scheme() != "https" && url.scheme() != "http" {
        return Err("Only web pages (https://) open here.".into());
    }
    let lbl = label(&id);
    if let Some(w) = app.get_webview_window(&lbl) {
        if args.url.is_some() {
            w.navigate(url).map_err(|e| e.to_string())?;
        }
        let _ = w.unminimize();
        let _ = w.show();
        return w.set_focus().map_err(|e| e.to_string());
    }
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?.join("site-downloads").join(&id);
    std::fs::create_dir_all(&dir).map_err(|e| format!("Couldn't make {}: {e}", dir.display()))?;
    let (dl_app, dl_id, dl_name) = (app.clone(), id.clone(), name.clone());
    let nav_app = app.clone();
    let nav_label = lbl.clone();
    WebviewWindowBuilder::new(&app, &lbl, WebviewUrl::External(url))
        .title(format!("{name} · SpoolBook"))
        .inner_size(1200.0, 860.0)
        .min_inner_size(480.0, 400.0)
        // Back, forward and reload, in the window itself.
        .initialization_script(include_str!("portal_bar.js"))
        // Links that open a new window open here instead.
        .on_new_window(move |u, _| {
            if let Some(w) = nav_app.get_webview_window(&nav_label) {
                let _ = w.navigate(u);
            }
            NewWindowResponse::Deny
        })
        .on_download(move |webview, event| {
            match event {
                DownloadEvent::Requested { url, destination } => {
                    let suggested = destination.file_name().map(|n| n.to_string_lossy().into_owned()).filter(|n| !n.is_empty()).or_else(|| url.path_segments().and_then(|mut s| s.next_back().map(str::to_string)).filter(|n| !n.is_empty())).unwrap_or_else(|| "download".into());
                    let to = free_path(&dir, &clean_name(&suggested));
                    *destination = to.clone();
                    let page = webview.url().map(|u| u.to_string()).unwrap_or_default();
                    pending().lock().unwrap().insert(url.to_string(), (to, page));
                }
                DownloadEvent::Finished { url, path, success } => {
                    let (to, page) = pending().lock().unwrap().remove(url.as_str()).unwrap_or_else(|| (path.clone().unwrap_or_default(), String::new()));
                    let to = path.filter(|p| !p.as_os_str().is_empty()).unwrap_or(to);
                    let ok = success && to.is_file();
                    let d = Downloaded {
                        site: dl_id.clone(),
                        site_name: dl_name.clone(),
                        name: to.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(),
                        path: to.display().to_string(),
                        page,
                        ok,
                    };
                    let _ = dl_app.emit_to("main", "portal-download", d);
                    if ok {
                        if let Some(main) = dl_app.get_webview_window("main") {
                            let _ = main.set_focus();
                        }
                    }
                }
                _ => {}
            }
            true
        })
        .build()
        .map_err(|e| format!("Couldn't open {name}: {e}"))?;
    Ok(())
}

#[derive(Deserialize)]
pub struct GoArgs {
    site: String,
    /// `back`, `forward`, `reload` or `home`.
    how: String,
}

/// Back, forward, reload or home in a model site's window.
#[tauri::command]
pub fn portal_go(app: AppHandle, args: GoArgs) -> CmdResult<()> {
    let w = app.get_webview_window(&label(&args.site)).ok_or("That site isn't open.")?;
    match args.how.as_str() {
        "back" => w.eval("history.back()").map_err(|e| e.to_string())?,
        "forward" => w.eval("history.forward()").map_err(|e| e.to_string())?,
        "reload" => w.eval("location.reload()").map_err(|e| e.to_string())?,
        "home" => {
            let s = SITES.iter().find(|s| s.id == args.site).ok_or("That site has no home page here.")?;
            w.navigate(s.url.parse().map_err(|_| "Bad address")?).map_err(|e| e.to_string())?
        }
        _ => return Err("Unknown move.".into()),
    }
    let _ = w.set_focus();
    Ok(())
}

/// The sites, and which have a window open now.
#[tauri::command]
pub fn portal_sites(app: AppHandle) -> Vec<serde_json::Value> {
    SITES
        .iter()
        .map(|s| {
            let open = app.get_webview_window(&label(s.id));
            serde_json::json!({ "id": s.id, "name": s.name, "url": s.url, "open": open.is_some(), "page": open.and_then(|w| w.url().ok()).map(|u| u.to_string()) })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_and_paths() {
        assert_eq!(clean_name("Benchy: v2?.3mf"), "Benchy_ v2_.3mf");
        assert_eq!(clean_name("..."), "download");
        let t = std::env::temp_dir().join(format!("sb-portal-{}", std::process::id()));
        std::fs::create_dir_all(&t).unwrap();
        std::fs::write(t.join("a.stl"), b"x").unwrap();
        assert_eq!(free_path(&t, "a.stl"), t.join("a (2).stl"));
        assert_eq!(free_path(&t, "b.stl"), t.join("b.stl"));
        let _ = std::fs::remove_dir_all(&t);
        assert!(SITES.iter().all(|s| s.url.starts_with("https://")));
    }
}
