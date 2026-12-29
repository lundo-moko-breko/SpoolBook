//! Links that leave the app (Donate, stores, sources): they open in the
//! person's own browser, never in a SpoolBook window.

use tauri::{webview::NewWindowResponse, AppHandle, Url, WebviewWindowBuilder};

/// Only web pages with a real host leave the app.
fn may_open(url: &Url) -> bool {
    matches!(url.scheme(), "https" | "http") && url.host_str().is_some_and(|h| !h.is_empty()) && url.username().is_empty() && url.password().is_none()
}

/// Hands a web page to the default browser. The address is one argument, never part of a shell line.
fn open_in_browser(url: &Url) {
    if !may_open(url) {
        return;
    }
    #[cfg(target_os = "macos")]
    let mut cmd = std::process::Command::new("/usr/bin/open");
    #[cfg(target_os = "windows")]
    let mut cmd = {
        let mut c = std::process::Command::new("rundll32");
        c.arg("url.dll,FileProtocolHandler");
        c
    };
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let mut cmd = std::process::Command::new("xdg-open");
    match cmd.arg(url.as_str()).spawn() {
        // Wait elsewhere, so no finished process is left behind.
        Ok(mut child) => {
            std::thread::spawn(move || child.wait());
        }
        Err(e) => eprintln!("couldn't open the browser: {e}"),
    }
}

/// Makes the main window from `tauri.conf.json` (`"create": false` there): only a window built
/// in code can say what happens to links that ask for a new window. Without this they do nothing.
pub fn build_main_window(app: &AppHandle) -> tauri::Result<()> {
    let Some(conf) = app.config().app.windows.iter().find(|w| w.label == "main") else {
        return Ok(());
    };
    WebviewWindowBuilder::from_config(app, conf)?
        .on_new_window(|url, _| {
            open_in_browser(&url);
            NewWindowResponse::Deny
        })
        .build()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_web_pages_leave_the_app() {
        let ok = |s: &str| may_open(&s.parse().unwrap());
        assert!(ok("https://spoolbook.net/donate"));
        assert!(ok("http://192.0.2.10/"));
        for bad in ["file:///Applications/Calculator.app", "about:blank", "javascript:alert(1)", "tauri://localhost/", "ssh://host/", "https://name:secret@example.com/"] {
            assert!(!ok(bad), "{bad}");
        }
    }

    #[test]
    fn the_main_window_is_made_here_not_by_the_config() {
        let conf: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let main = conf["app"]["windows"].as_array().unwrap().iter().find(|w| w["label"] == "main").unwrap();
        assert_eq!(main["create"], false);
    }
}
