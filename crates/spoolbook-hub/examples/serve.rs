//! Runs a Hub without the desktop app, for trying the phone pages:
//!
//!     cargo run -p spoolbook-hub --example serve -- <library dir> <built web app dir> <lore dir> [port]
//!
//! It prints a pairing link. The CA is made fresh each run and kept in memory.

use std::path::PathBuf;
use std::sync::Arc;

use serde_json::{json, Value};
use spoolbook_core::index::Index;
use spoolbook_core::library::{Library, RecordKind};
use spoolbook_core::lore::{load_reagents, Layer, Source};
use spoolbook_core::store::FolderStore;
use spoolbook_hub::{Assets, Ca, Dispatch, Hub, Options};

#[tokio::main]
async fn main() -> Result<(), String> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let [lib_dir, dist, lore] = [0, 1, 2].map(|i| PathBuf::from(args.get(i).cloned().unwrap_or_else(|| panic!("usage: serve <library> <dist> <lore> [port]"))));
    let port: u16 = args.get(3).and_then(|p| p.parse().ok()).unwrap_or(8443);
    std::fs::create_dir_all(&lib_dir).map_err(|e| e.to_string())?;
    let mut lib = Library::open_or_create(Box::new(FolderStore::new(&lib_dir)), "Test Workshop").map_err(|e| e.to_string())?;
    let idx_path = std::env::temp_dir()
        .join("spoolbook-hub-example")
        .join("index")
        .join(format!("{}.sqlite", lib.info.id));
    match Index::open(&idx_path, &lib.info.id).and_then(|idx| lib.attach_index(idx)) {
        Ok(_) => {}
        Err(e) => eprintln!("hub index unavailable ({}): {e}; running without index", idx_path.display()),
    }
    let lib = Arc::new(lib);
    {
        let bg = lib.clone();
        std::thread::spawn(move || loop {
            std::thread::sleep(std::time::Duration::from_secs(5));
            if let Err(e) = bg.reconcile() {
                eprintln!("hub index reconcile failed: {e}");
            }
        });
    }
    let (name, id) = (lib.info.name.clone(), lib.info.id.clone());

    let l = lib.clone();
    let dispatch: Dispatch = Arc::new(move |cmd: &str, a: Value| -> Result<Value, String> {
        let e = |x: spoolbook_core::Error| x.to_string();
        let kind = || serde_json::from_value::<RecordKind>(a["kind"].clone()).map_err(|x| x.to_string());
        Ok(match cmd {
            "get_status" => json!({ "library": { "path": "(hub example)", "name": l.info.name, "id": l.info.id }, "library_error": null, "lore_dir": "", "device_id": "hub-example" }),
            "load_reagents_cmd" => {
                let bundled = FolderStore::new(&lore);
                let sources = vec![
                    Source { layer: Layer::Core, store: &bundled, dir: "core".into() },
                    Source { layer: Layer::Catalog, store: &bundled, dir: "catalog".into() },
                    Source { layer: Layer::Community, store: &bundled, dir: "community".into() },
                    Source { layer: Layer::Personal, store: l.store(), dir: "reagents".into() },
                ];
                serde_json::to_value(load_reagents(&sources).map_err(e)?).unwrap()
            }
            "load_printers" => spoolbook_core::lore::printer_catalog(&lore)?,
            "list_records" => {
                let (records, problems) = l.list_records(kind()?).map_err(e)?;
                json!({ "records": records, "problems": problems })
            }
            "save_record" => {
                let saved = l.save_record_full(kind()?, a["record"].clone(), a["path"].as_str(), a["version"].as_str().map(String::from), "hub-example").map_err(e)?;
                json!({ "path": saved.path, "version": saved.version, "record": saved.record })
            }
            "rescan_library" => {
                let stats = l.reconcile().map_err(e)?.ok_or_else(|| "Library index is not active.".to_string())?;
                serde_json::to_value(stats).unwrap()
            }
            "delete_record" => {
                l.delete_record(a["path"].as_str().unwrap_or_default(), a["version"].as_str().unwrap_or_default().to_string()).map_err(e)?;
                Value::Null
            }
            _ => return Err(format!("unknown command {cmd}")),
        })
    });
    let assets: Assets = Arc::new(move |p: &str| {
        let bytes = std::fs::read(dist.join(p)).ok()?;
        let mime = match p.rsplit('.').next() {
            Some("html") => "text/html",
            Some("js") => "text/javascript",
            Some("css") => "text/css",
            Some("png") => "image/png",
            Some("svg") => "image/svg+xml",
            Some("webp") => "image/webp",
            Some("wasm") => "application/wasm",
            Some("json") => "application/json",
            _ => "application/octet-stream",
        };
        Some((bytes, mime.to_string()))
    });
    let ca = Ca::generate(&name)?;
    let hub = Hub::start(Options { port, data_dir: lib_dir.join(".hub-example"), library_name: name, library_id: id, address: None, other_addresses: Vec::new(), bridge_port: None }, &ca, dispatch, assets).await?;
    println!("Hub running: {}", hub.info.urls.join(", "));
    println!("PAIR {}", hub.new_pairing().url);
    // Runs until stopped.
    std::future::pending::<()>().await;
    hub.stop();
    #[allow(unreachable_code)]
    Ok(())
}
