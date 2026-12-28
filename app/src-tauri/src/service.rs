//! SpoolBook without a window: `spoolbook-app --service`. It runs the Hub and
//! everything else that works in the background, from the same settings folder
//! as the app, until it is told to stop.
//!
//! It is the same signed program as the app, so the system's keychain lets it
//! read what the app saved.

use std::path::PathBuf;
use std::sync::Arc;

use tauri::utils::assets::AssetKey;
use tauri::utils::mime_type::MimeType;

use crate::host::{self, Host, NoWindow};
use crate::{build_state, start_background};

/// Whether this program was started as a service.
pub(crate) fn asked() -> bool {
    std::env::args().skip(1).any(|a| a == "--service")
}

/// Runs until stopped. Returns the exit code.
pub(crate) fn run(context: tauri::Context) -> i32 {
    match start(context) {
        Ok(host) => {
            println!("SpoolBook is running in the background.");
            tauri::async_runtime::block_on(stop_asked());
            crate::keep_awake::release(host.state());
            crate::ble::stop(host.state());
            println!("SpoolBook has stopped.");
            0
        }
        Err(e) => {
            eprintln!("{e}");
            1
        }
    }
}

fn start(context: tauri::Context) -> Result<Host, String> {
    // The same folders the app uses.
    let id = context.config().identifier.clone();
    let folder = |d: Option<PathBuf>| d.map(|d| d.join(&id)).ok_or("This computer has no folder for SpoolBook's settings.");
    let (config_dir, data_dir) = (folder(dirs::config_dir())?, folder(dirs::data_dir())?);
    if !host::claim(&config_dir) {
        return Err("SpoolBook is already running on this computer. Quit it first.".into());
    }
    let resources = tauri::utils::platform::resource_dir(context.package_info(), &tauri::Env::default()).ok();
    let (state, hub_on) = build_state(config_dir, data_dir, resources);
    let host = Host::new(Arc::new(state), Arc::new(NoWindow), pages(context));
    start_background(&host, hub_on);
    Ok(host)
}

/// The built-in web pages, found the way the app's window finds them.
fn pages(context: tauri::Context) -> spoolbook_hub::Assets {
    Arc::new(move |path: &str| {
        let path = path.trim_matches('/');
        let path = if path.is_empty() { "index.html" } else { path };
        [path.to_string(), format!("{path}.html"), format!("{path}/index.html"), "index.html".into()].into_iter().find_map(|p| {
            let bytes = context.assets().get(&AssetKey::from(p.as_str()))?.into_owned();
            let mime = MimeType::parse(&bytes, &p);
            Some((bytes, mime))
        })
    })
}

/// Waits for the system (or Ctrl+C) to ask it to stop.
async fn stop_asked() {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{signal, SignalKind};
        if let Ok(mut term) = signal(SignalKind::terminate()) {
            tokio::select! {
                _ = term.recv() => {}
                _ = tokio::signal::ctrl_c() => {}
            }
            return;
        }
    }
    let _ = tokio::signal::ctrl_c().await;
}
