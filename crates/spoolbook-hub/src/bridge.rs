//! The slicer bridge: the Hub answers like a small OctoPrint server, one
//! address per printer (`http://<hub>:<port>/p/<printer-id>/`), so a slicer's
//! "physical printer" (OrcaSlicer, PrusaSlicer and their forks) can send a
//! sliced file to SpoolBook from any computer, SpoolBook installed or not.
//!
//! An upload doesn't start anything. It waits for that printer until someone
//! confirms it on the printer's page (`/p/<printer-id>/ui`), which the slicer
//! shows in its Device tab: slots, options, then the monitor.
//!
//! This listener is plain HTTP, because a slicer can't be told to trust the
//! Hub's own certificate authority. Only slicer keys work on it, and a slicer
//! key reaches one printer and nothing that changes the library besides
//! print records.
//!
//! The OctoPrint routes follow OctoPrint's public REST documentation; only
//! what slicers call is answered.

use std::path::{Path as FsPath, PathBuf};
use std::sync::Arc;

use axum::extract::{Multipart, Path, Query, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::{fail, Device, Shared};

/// The bridge's usual port; the next few are tried if it's taken.
pub const BRIDGE_PORT: u16 = 7130;

/// The biggest sliced file a slicer may send.
const MAX_UPLOAD: usize = 1 << 30;

/// Commands a slicer's page (the printer's page in its Device tab) may run:
/// reading what the page shows, the one printer's controls, its waiting file,
/// and saving the print record that takes filament off the spools afterwards.
pub const SLICER_ALLOWED: &[&str] = &[
    "get_status",
    "load_reagents_cmd",
    "load_printers",
    "list_records",
    "save_record",
    "printers_live",
    "printer_camera",
    "printer_thumbnail",
    "printer_history",
    "printer_trend",
    "printer_light",
    "printer_job",
    "printer_fan",
    "printer_dry",
    "printer_queue",
    "printer_queue_start",
    "printer_queue_save",
    "printer_queue_remove",
    "printer_watch_info",
    // Keeping a file it sent in the Vault model it came from.
    "vault_sliced_match",
    "vault_sliced_keep",
];

/// Commands that name no printer.
const ANY_PRINTER: &[&str] = &["get_status", "load_reagents_cmd", "load_printers", "list_records", "save_record", "printers_live"];

/// The record kinds a slicer's Device tab needs: the printer, what is loaded, and its prints.
const SLICER_READS: &[&str] = &["companion", "stash_filament", "spool", "place", "setting", "print"];

/// Whether a slicer key gets the records it asks for.
pub(crate) fn slicer_reads(args: &Value) -> bool {
    args.get("kind").and_then(Value::as_str).is_some_and(|k| SLICER_READS.contains(&k))
}

/// Whether a slicer key may run `cmd` with `args`: only on its own printer,
/// and the only record it may save is a print record.
pub(crate) fn slicer_may(device: &Device, cmd: &str, args: &Value) -> Result<(), &'static str> {
    if !SLICER_ALLOWED.contains(&cmd) {
        return Err("A slicer key can only print to and watch its printer.");
    }
    if cmd == "save_record" {
        return if args.get("kind").and_then(Value::as_str) == Some("print") { Ok(()) } else { Err("A slicer key can only save print records.") };
    }
    if ANY_PRINTER.contains(&cmd) {
        return Ok(());
    }
    let id = args.get("id").or_else(|| args.pointer("/args/id")).and_then(Value::as_str);
    match (id, device.printer.as_deref()) {
        (Some(a), Some(b)) if a == b => Ok(()),
        _ => Err("This slicer key belongs to another printer."),
    }
}

/// A printer id as it may appear in a folder name.
pub(crate) fn safe_id(id: &str) -> Option<String> {
    let ok = !id.is_empty() && id.len() <= 80 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') && !id.starts_with('-');
    ok.then(|| id.to_string())
}

/// A file name that is safe to keep: the last part only, odd characters made plain.
pub(crate) fn safe_file_name(name: &str) -> String {
    let base = name.rsplit(['/', '\\']).next().unwrap_or(name).trim();
    let clean: String = base.chars().map(|c| if c.is_alphanumeric() || matches!(c, '.' | '-' | '_' | ' ' | '(' | ')' | '+') { c } else { '_' }).collect();
    let clean = clean.trim_start_matches('.').trim().to_string();
    if clean.is_empty() { "print.gcode".into() } else { clean.chars().take(120).collect() }
}

pub(crate) fn router(shared: Arc<Shared>) -> Router {
    Router::new()
        .route("/p/{id}/api/version", get(version))
        .route("/p/{id}/api/server", get(server))
        .route("/p/{id}/api/settings", get(settings))
        .route("/p/{id}/api/connection", get(connection))
        .route("/p/{id}/api/printer", get(printer))
        .route("/p/{id}/api/job", get(job))
        .route("/p/{id}/api/files", get(files))
        .route("/p/{id}/api/files/local", post(upload).layer(axum::extract::DefaultBodyLimit::max(MAX_UPLOAD)))
        .merge(moonraker_routes(Router::new()))
        .route("/api/hub", get(crate::hub_info))
        .route("/api/call/{cmd}", post(call_plain))
        .route("/camera/{id}/stream", get(camera_plain))
        .route("/camera/{id}/stream/open", get(camera_open_plain))
        .fallback(get(crate::asset))
        .with_state(shared)
}

/// On plain HTTP only slicer keys work: a phone's key never crosses the network unencrypted.
fn only_slicers(s: &Shared, token: Option<&str>) -> Result<(), Response> {
    match token.and_then(|t| s.devices.lock().unwrap().check(t)) {
        Some(d) if d.kind.as_deref() == Some("slicer") => Ok(()),
        Some(_) => Err(fail(StatusCode::FORBIDDEN, "Use the Hub's secure address for this device.")),
        None => Err(fail(StatusCode::UNAUTHORIZED, "This key doesn't work. Make a new one in SpoolBook: Printers, this printer, Send from your slicer.")),
    }
}

async fn call_plain(State(s): State<Arc<Shared>>, Path(cmd): Path<String>, headers: HeaderMap, body: Option<Json<Value>>) -> Response {
    if let Err(r) = only_slicers(&s, crate::bearer(&headers)) {
        return r;
    }
    crate::call(State(s), Path(cmd), headers, body).await
}

async fn camera_plain(State(s): State<Arc<Shared>>, Path(id): Path<String>, q: Query<crate::StreamQuery>) -> Response {
    if let Err(r) = only_slicers(&s, Some(q.t.as_str()).filter(|t| !t.is_empty())) {
        return r;
    }
    crate::camera_stream(State(s), Path(id), q).await
}

async fn camera_open_plain(State(s): State<Arc<Shared>>, Path(id): Path<String>, q: Query<crate::StreamQuery>) -> Response {
    if let Err(r) = only_slicers(&s, Some(q.t.as_str()).filter(|t| !t.is_empty())) {
        return r;
    }
    crate::stream_open(State(s), Path(id), q).await
}

#[derive(Deserialize, Default)]
struct KeyQuery {
    #[serde(default)]
    apikey: Option<String>,
}

/// The slicer key for printer `id`, from the X-Api-Key header (or `?apikey=`).
fn slicer(s: &Shared, id: &str, headers: &HeaderMap, q: &KeyQuery) -> Result<Device, Response> {
    let key = headers.get("x-api-key").and_then(|v| v.to_str().ok()).map(str::trim).or(q.apikey.as_deref()).filter(|k| !k.is_empty());
    let Some(key) = key else {
        return Err(fail(StatusCode::UNAUTHORIZED, "Put this printer's SpoolBook key in the slicer's API key field."));
    };
    let Some(device) = s.devices.lock().unwrap().check(key) else {
        return Err(fail(StatusCode::FORBIDDEN, "That key doesn't work. Make a new one in SpoolBook: Printers, this printer, Send from your slicer."));
    };
    if device.kind.as_deref() != Some("slicer") || device.printer.as_deref() != Some(id) {
        return Err(fail(StatusCode::FORBIDDEN, "That key belongs to another printer."));
    }
    Ok(device)
}

async fn version(State(s): State<Arc<Shared>>, Path(id): Path<String>, headers: HeaderMap, Query(q): Query<KeyQuery>) -> Response {
    if let Err(r) = slicer(&s, &id, &headers, &q) {
        return r;
    }
    // Slicers check that `text` starts with "OctoPrint".
    Json(json!({ "api": "0.1", "server": "1.10.0", "text": "OctoPrint 1.10.0 (SpoolBook)" })).into_response()
}

async fn server(State(s): State<Arc<Shared>>, Path(id): Path<String>, headers: HeaderMap, Query(q): Query<KeyQuery>) -> Response {
    if let Err(r) = slicer(&s, &id, &headers, &q) {
        return r;
    }
    Json(json!({ "version": "1.10.0", "safemode": null })).into_response()
}

async fn settings(State(s): State<Arc<Shared>>, Path(id): Path<String>, headers: HeaderMap, Query(q): Query<KeyQuery>) -> Response {
    if let Err(r) = slicer(&s, &id, &headers, &q) {
        return r;
    }
    Json(json!({ "api": { "allowCrossOrigin": false }, "feature": { "sdSupport": false }, "webcam": { "webcamEnabled": false } })).into_response()
}

async fn connection(State(s): State<Arc<Shared>>, Path(id): Path<String>, headers: HeaderMap, Query(q): Query<KeyQuery>) -> Response {
    if let Err(r) = slicer(&s, &id, &headers, &q) {
        return r;
    }
    Json(json!({ "current": { "state": "Operational", "port": "SpoolBook", "baudrate": 0, "printerProfile": "_default" }, "options": {} })).into_response()
}

/// What the printer is doing, roughly in OctoPrint's words.
fn live_state(s: &Shared, id: &str) -> Option<Value> {
    let all = (s.dispatch)("printers_live", Value::Null).ok()?;
    all.as_array()?.iter().find(|e| e.get("id").and_then(Value::as_str) == Some(id)).and_then(|e| e.get("live")).cloned()
}

async fn printer(State(s): State<Arc<Shared>>, Path(id): Path<String>, headers: HeaderMap, Query(q): Query<KeyQuery>) -> Response {
    if let Err(r) = slicer(&s, &id, &headers, &q) {
        return r;
    }
    let sh = s.clone();
    let pid = id.clone();
    let live = tokio::task::spawn_blocking(move || live_state(&sh, &pid)).await.ok().flatten().unwrap_or(Value::Null);
    let state = live.get("state").and_then(Value::as_str).unwrap_or("offline");
    let text = match state {
        "printing" => "Printing",
        "paused" => "Paused",
        "error" => "Error",
        "offline" => "Offline",
        _ => "Operational",
    };
    let mut temps = serde_json::Map::new();
    for t in live.get("temps").and_then(Value::as_array).into_iter().flatten() {
        let name = match t.get("name").and_then(Value::as_str) {
            Some("nozzle") => "tool0",
            Some("bed") => "bed",
            Some("chamber") => "chamber",
            _ => continue,
        };
        temps.insert(name.into(), json!({ "actual": t.get("actual"), "target": t.get("target").cloned().unwrap_or(json!(0)) }));
    }
    Json(json!({
        "state": { "text": text, "flags": { "operational": state != "offline", "printing": state == "printing", "paused": state == "paused", "error": state == "error", "ready": state == "idle" || state == "complete" } },
        "temperature": temps,
    }))
    .into_response()
}

async fn job(State(s): State<Arc<Shared>>, Path(id): Path<String>, headers: HeaderMap, Query(q): Query<KeyQuery>) -> Response {
    if let Err(r) = slicer(&s, &id, &headers, &q) {
        return r;
    }
    let sh = s.clone();
    let pid = id.clone();
    let live = tokio::task::spawn_blocking(move || live_state(&sh, &pid)).await.ok().flatten().unwrap_or(Value::Null);
    let state = match live.get("state").and_then(Value::as_str) {
        Some("printing") => "Printing",
        Some("paused") => "Paused",
        Some("offline") | None => "Offline",
        _ => "Operational",
    };
    Json(json!({
        "job": { "file": { "name": live.get("file") } },
        "progress": { "completion": live.get("progress").and_then(Value::as_f64).map(|p| p * 100.0), "printTimeLeft": live.get("remaining_s") },
        "state": state,
    }))
    .into_response()
}

async fn files(State(s): State<Arc<Shared>>, Path(id): Path<String>, headers: HeaderMap, Query(q): Query<KeyQuery>) -> Response {
    if let Err(r) = slicer(&s, &id, &headers, &q) {
        return r;
    }
    Json(json!({ "files": [], "free": 0 })).into_response()
}

/// A printer's queue: one folder per waiting job (`<job-id>/` with the file and `job.json`).
pub(crate) fn printer_dir(bridge: &FsPath, id: &str) -> PathBuf {
    bridge.join(id)
}

/// A new job id that sorts by arrival: milliseconds since 1970, then a few random letters.
pub fn job_id() -> String {
    let ms = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
    format!("{ms:015}-{}", crate::random_token(4))
}

/// A sliced file from the slicer. It joins the end of this printer's queue
/// and waits until someone starts or removes it on the printer's page.
async fn upload(State(s): State<Arc<Shared>>, Path(id): Path<String>, headers: HeaderMap, Query(q): Query<KeyQuery>, form: Multipart) -> Response {
    let device = match slicer(&s, &id, &headers, &q) {
        Ok(d) => d,
        Err(r) => return r,
    };
    let (_, name) = match keep_upload(&s, &device, &id, form).await {
        Ok(v) => v,
        Err(r) => return r,
    };
    (
        StatusCode::CREATED,
        [(header::LOCATION, format!("/p/{id}/api/files/local/{name}"))],
        Json(json!({
            "done": true,
            "files": { "local": { "name": name, "display": name, "origin": "local", "path": name, "refs": { "resource": format!("/p/{id}/api/files/local/{name}") } } },
        })),
    )
        .into_response()
}

/// Keeps an upload as a new job in printer `id`'s queue: `(job, file name)`.
/// Reads OctoPrint's fields (`print`, `plateindex`) and Moonraker's (`print`).
async fn keep_upload(s: &Arc<Shared>, device: &Device, id: &str, mut form: Multipart) -> Result<(String, String), Response> {
    let Some(id) = safe_id(id) else {
        return Err(fail(StatusCode::BAD_REQUEST, "That isn't a printer id."));
    };
    let job = job_id();
    let dir = printer_dir(&s.bridge_dir, &id).join(&job);
    if let Err(e) = std::fs::create_dir_all(&dir) {
        return Err(fail(StatusCode::INTERNAL_SERVER_ERROR, &format!("Couldn't keep the file: {e}")));
    }
    let part = dir.join("upload.part");
    let mut name = None;
    let mut print = false;
    let mut plate: Option<u32> = None;
    let mut size: u64 = 0;
    let gone = |dir: &FsPath, r: Response| {
        let _ = std::fs::remove_dir_all(dir);
        Err(r)
    };
    loop {
        let field = match form.next_field().await {
            Ok(Some(f)) => f,
            Ok(None) => break,
            Err(e) => return gone(&dir, fail(StatusCode::BAD_REQUEST, &format!("The upload didn't arrive whole: {e}"))),
        };
        match field.name().unwrap_or_default() {
            "file" => {
                name = Some(safe_file_name(field.file_name().unwrap_or("print.gcode")));
                let mut out = match std::fs::File::create(&part) {
                    Ok(f) => f,
                    Err(e) => return gone(&dir, fail(StatusCode::INTERNAL_SERVER_ERROR, &format!("Couldn't keep the file: {e}"))),
                };
                let mut field = field;
                loop {
                    match field.chunk().await {
                        Ok(Some(bytes)) => {
                            size += bytes.len() as u64;
                            if let Err(e) = std::io::Write::write_all(&mut out, &bytes) {
                                return gone(&dir, fail(StatusCode::INTERNAL_SERVER_ERROR, &format!("Couldn't keep the file: {e}")));
                            }
                        }
                        Ok(None) => break,
                        Err(e) => return gone(&dir, fail(StatusCode::BAD_REQUEST, &format!("The upload didn't arrive whole: {e}"))),
                    }
                }
            }
            "print" => print = field.text().await.map(|t| t.trim().eq_ignore_ascii_case("true")).unwrap_or(false),
            "plateindex" => plate = field.text().await.ok().and_then(|t| t.trim().parse().ok()).filter(|p| *p > 0),
            _ => {}
        }
    }
    let Some(name) = name else {
        return gone(&dir, fail(StatusCode::BAD_REQUEST, "No file came with the upload."));
    };
    let lower = name.to_ascii_lowercase();
    if !(lower.ends_with(".gcode") || lower.ends_with(".gcode.3mf") || lower.ends_with(".3mf") || lower.ends_with(".gco") || lower.ends_with(".g") || lower.ends_with(".bgcode")) {
        return gone(&dir, fail(StatusCode::UNSUPPORTED_MEDIA_TYPE, "SpoolBook takes sliced files: .gcode or .gcode.3mf."));
    }
    if let Err(e) = std::fs::rename(&part, dir.join(&name)) {
        return gone(&dir, fail(StatusCode::INTERNAL_SERVER_ERROR, &format!("Couldn't keep the file: {e}")));
    }
    let at = time::OffsetDateTime::now_utc().format(&time::format_description::well_known::Rfc3339).unwrap_or_default();
    let meta = json!({ "job": job, "name": name, "print": print, "plate": plate, "from": device.name, "at": at, "size": size });
    if let Err(e) = std::fs::write(dir.join("job.json"), serde_json::to_vec_pretty(&meta).unwrap_or_default()) {
        return gone(&dir, fail(StatusCode::INTERNAL_SERVER_ERROR, &format!("Couldn't keep the file: {e}")));
    }
    // Lets the app note it (and tell the window); nothing starts here.
    let dispatch = s.dispatch.clone();
    let note = json!({ "id": id, "job": job, "name": name, "print": print });
    let _ = tokio::task::spawn_blocking(move || dispatch("printer_bridge_received", note)).await;
    Ok((job, name))
}

// ---- the Moonraker side ------------------------------------------------------
//
// OrcaSlicer's "Moonraker" printer agent (Printer settings, Printer Agent)
// reads a Klipper host's filament slots for its Sync button and sends prints
// with Moonraker's upload. These answer just those calls, from Moonraker's
// public API documentation. Orca drops any path from the host for its status
// websocket, so every route also works at the root: the key says which printer.

/// The printer a Moonraker call is for: the path's, or the key's own.
fn moon_slicer(s: &Shared, id: Option<&str>, headers: &HeaderMap, q: &KeyQuery) -> Result<(Device, String), Response> {
    let key = headers.get("x-api-key").and_then(|v| v.to_str().ok()).map(str::trim).or(q.apikey.as_deref()).filter(|k| !k.is_empty());
    let Some(key) = key else {
        return Err(moon_err(StatusCode::UNAUTHORIZED, "Put this printer's SpoolBook key in the slicer's API key field."));
    };
    let Some(device) = s.devices.lock().unwrap().check(key) else {
        return Err(moon_err(StatusCode::FORBIDDEN, "That key doesn't work. Make a new one in SpoolBook: Printers, this printer, Send from your slicer."));
    };
    let printer = match (device.kind.as_deref(), device.printer.clone(), id) {
        (Some("slicer"), Some(p), None) => p,
        (Some("slicer"), Some(p), Some(i)) if p == i => p,
        _ => return Err(moon_err(StatusCode::FORBIDDEN, "That key belongs to another printer.")),
    };
    Ok((device, printer))
}

/// Moonraker's error shape.
fn moon_err(code: StatusCode, message: &str) -> Response {
    (code, Json(json!({ "error": { "code": code.as_u16(), "message": message } }))).into_response()
}

fn ok(result: Value) -> Response {
    Json(json!({ "result": result })).into_response()
}

#[derive(Deserialize, Default)]
struct MoonQuery {
    #[serde(default)]
    apikey: Option<String>,
    #[serde(default)]
    namespace: Option<String>,
    #[serde(default)]
    filename: Option<String>,
}

impl MoonQuery {
    fn key(&self) -> KeyQuery {
        KeyQuery { apikey: self.apikey.clone() }
    }
}

macro_rules! moon_routes {
    ($r:expr, $path:literal, $method:ident, $root:ident, $pathed:ident) => {
        $r.route($path, $method($root)).route(concat!("/p/{id}", $path), $method($pathed))
    };
}

pub(crate) fn moonraker_routes(r: Router<Arc<Shared>>) -> Router<Arc<Shared>> {
    macro_rules! both {
        ($name:ident, $pathed:ident) => {
            async fn $pathed(st: State<Arc<Shared>>, Path(id): Path<String>, headers: HeaderMap, q: Query<MoonQuery>, body: axum::body::Bytes) -> Response {
                $name(st, Some(id), headers, q, body).await
            }
        };
    }
    async fn server_info_root(st: State<Arc<Shared>>, headers: HeaderMap, q: Query<MoonQuery>, body: axum::body::Bytes) -> Response {
        server_info(st, None, headers, q, body).await
    }
    both!(server_info, server_info_p);
    async fn printer_info_root(st: State<Arc<Shared>>, headers: HeaderMap, q: Query<MoonQuery>, body: axum::body::Bytes) -> Response {
        printer_info(st, None, headers, q, body).await
    }
    both!(printer_info, printer_info_p);
    async fn objects_list_root(st: State<Arc<Shared>>, headers: HeaderMap, q: Query<MoonQuery>, body: axum::body::Bytes) -> Response {
        objects_list(st, None, headers, q, body).await
    }
    both!(objects_list, objects_list_p);
    async fn objects_query_root(st: State<Arc<Shared>>, headers: HeaderMap, q: Query<MoonQuery>, body: axum::body::Bytes) -> Response {
        objects_query(st, None, headers, q, body).await
    }
    both!(objects_query, objects_query_p);
    async fn files_dir_root(st: State<Arc<Shared>>, headers: HeaderMap, q: Query<MoonQuery>, body: axum::body::Bytes) -> Response {
        files_dir(st, None, headers, q, body).await
    }
    both!(files_dir, files_dir_p);
    async fn database_root(st: State<Arc<Shared>>, headers: HeaderMap, q: Query<MoonQuery>, body: axum::body::Bytes) -> Response {
        database(st, None, headers, q, body).await
    }
    both!(database, database_p);
    async fn print_start_root(st: State<Arc<Shared>>, headers: HeaderMap, q: Query<MoonQuery>, body: axum::body::Bytes) -> Response {
        print_start(st, None, headers, q, body).await
    }
    both!(print_start, print_start_p);
    async fn gcode_root(st: State<Arc<Shared>>, headers: HeaderMap, q: Query<MoonQuery>, body: axum::body::Bytes) -> Response {
        gcode(st, None, headers, q, body).await
    }
    both!(gcode, gcode_p);
    async fn upload_root(st: State<Arc<Shared>>, headers: HeaderMap, q: Query<MoonQuery>, form: Multipart) -> Response {
        moon_upload(st, None, headers, q, form).await
    }
    async fn upload_p(st: State<Arc<Shared>>, Path(id): Path<String>, headers: HeaderMap, q: Query<MoonQuery>, form: Multipart) -> Response {
        moon_upload(st, Some(id), headers, q, form).await
    }
    let r = moon_routes!(r, "/server/info", get, server_info_root, server_info_p);
    let r = moon_routes!(r, "/printer/info", get, printer_info_root, printer_info_p);
    let r = moon_routes!(r, "/printer/objects/list", get, objects_list_root, objects_list_p);
    let r = moon_routes!(r, "/printer/objects/query", get, objects_query_root, objects_query_p);
    let r = moon_routes!(r, "/server/files/directory", get, files_dir_root, files_dir_p);
    let r = moon_routes!(r, "/server/database/item", get, database_root, database_p);
    let r = moon_routes!(r, "/printer/print/start", post, print_start_root, print_start_p);
    let r = moon_routes!(r, "/printer/gcode/script", post, gcode_root, gcode_p);
    r.route("/server/files/upload", post(upload_root).layer(axum::extract::DefaultBodyLimit::max(MAX_UPLOAD)))
        .route("/p/{id}/server/files/upload", post(upload_p).layer(axum::extract::DefaultBodyLimit::max(MAX_UPLOAD)))
}

async fn server_info(State(s): State<Arc<Shared>>, id: Option<String>, headers: HeaderMap, Query(q): Query<MoonQuery>, _: axum::body::Bytes) -> Response {
    let (_, printer) = match moon_slicer(&s, id.as_deref(), &headers, &q.key()) {
        Ok(v) => v,
        Err(r) => return r,
    };
    ok(json!({ "klippy_connected": true, "klippy_state": "ready", "moonraker_version": "v0.9.3-SpoolBook", "api_version": [1, 5, 0], "hostname": printer, "machine_name": printer, "components": ["database", "file_manager"], "warnings": [] }))
}

async fn printer_info(State(s): State<Arc<Shared>>, id: Option<String>, headers: HeaderMap, Query(q): Query<MoonQuery>, _: axum::body::Bytes) -> Response {
    let (_, printer) = match moon_slicer(&s, id.as_deref(), &headers, &q.key()) {
        Ok(v) => v,
        Err(r) => return r,
    };
    ok(json!({ "state": "ready", "state_message": "SpoolBook is ready", "hostname": printer, "software_version": "SpoolBook" }))
}

async fn objects_list(State(s): State<Arc<Shared>>, id: Option<String>, headers: HeaderMap, Query(q): Query<MoonQuery>, _: axum::body::Bytes) -> Response {
    if let Err(r) = moon_slicer(&s, id.as_deref(), &headers, &q.key()) {
        return r;
    }
    ok(json!({ "objects": ["print_stats", "virtual_sdcard", "extruder", "heater_bed", "fan"] }))
}

/// The printer's state in Klipper's object shapes. Objects SpoolBook doesn't
/// keep (an MMU, a filament box) are left out: the slots are in `lane_data`.
async fn objects_query(State(s): State<Arc<Shared>>, id: Option<String>, headers: HeaderMap, Query(q): Query<MoonQuery>, _: axum::body::Bytes) -> Response {
    let (_, printer) = match moon_slicer(&s, id.as_deref(), &headers, &q.key()) {
        Ok(v) => v,
        Err(r) => return r,
    };
    let sh = s.clone();
    let live = tokio::task::spawn_blocking(move || live_state(&sh, &printer)).await.ok().flatten().unwrap_or(Value::Null);
    let state = match live.get("state").and_then(Value::as_str) {
        Some("printing") => "printing",
        Some("paused") => "paused",
        Some("complete") => "complete",
        Some("cancelled") => "cancelled",
        Some("error") => "error",
        _ => "standby",
    };
    let temp = |n: &str| {
        live.get("temps").and_then(Value::as_array).into_iter().flatten().find(|t| t.get("name").and_then(Value::as_str) == Some(n)).map(|t| json!({ "temperature": t.get("actual").cloned().unwrap_or(json!(0)), "target": t.get("target").cloned().unwrap_or(json!(0)) })).unwrap_or(json!({ "temperature": 0, "target": 0 }))
    };
    ok(json!({
        "eventtime": 0,
        "status": {
            "print_stats": { "state": state, "filename": live.get("file").cloned().unwrap_or(json!("")) },
            "virtual_sdcard": { "progress": live.get("progress").cloned().unwrap_or(json!(0)), "is_active": state == "printing" },
            "extruder": temp("nozzle"),
            "heater_bed": temp("bed"),
            "fan": { "speed": 0 },
        }
    }))
}

async fn files_dir(State(s): State<Arc<Shared>>, id: Option<String>, headers: HeaderMap, Query(q): Query<MoonQuery>, _: axum::body::Bytes) -> Response {
    if let Err(r) = moon_slicer(&s, id.as_deref(), &headers, &q.key()) {
        return r;
    }
    let free: u64 = 1 << 40;
    ok(json!({ "dirs": [], "files": [], "disk_usage": { "total": free, "used": 0, "free": free }, "root_info": { "name": "gcodes", "permissions": "rw" } }))
}

/// `lane_data`: what's loaded in each slot, from SpoolBook's spools.
async fn database(State(s): State<Arc<Shared>>, id: Option<String>, headers: HeaderMap, Query(q): Query<MoonQuery>, _: axum::body::Bytes) -> Response {
    let (_, printer) = match moon_slicer(&s, id.as_deref(), &headers, &q.key()) {
        Ok(v) => v,
        Err(r) => return r,
    };
    if q.namespace.as_deref() != Some("lane_data") {
        return moon_err(StatusCode::NOT_FOUND, "SpoolBook keeps only lane_data.");
    }
    let dispatch = s.dispatch.clone();
    match tokio::task::spawn_blocking(move || dispatch("printer_lanes", json!({ "id": printer }))).await {
        Ok(Ok(v)) => ok(v),
        Ok(Err(e)) => moon_err(StatusCode::INTERNAL_SERVER_ERROR, &e),
        Err(e) => moon_err(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
    }
}

async fn moon_upload(State(s): State<Arc<Shared>>, id: Option<String>, headers: HeaderMap, Query(q): Query<MoonQuery>, form: Multipart) -> Response {
    let (device, printer) = match moon_slicer(&s, id.as_deref(), &headers, &q.key()) {
        Ok(v) => v,
        Err(r) => return r,
    };
    match keep_upload(&s, &device, &printer, form).await {
        Ok((_, name)) => (StatusCode::CREATED, Json(json!({ "result": { "item": { "path": name, "root": "gcodes" }, "print_started": false, "print_queued": false, "action": "create_file" } }))).into_response(),
        Err(r) => r,
    }
}

/// "Print it": marks the newest waiting job with that file name as sent to
/// print. Nothing starts; the job's Start print card opens on the printer's page.
async fn print_start(State(s): State<Arc<Shared>>, id: Option<String>, headers: HeaderMap, Query(q): Query<MoonQuery>, body: axum::body::Bytes) -> Response {
    let (_, printer) = match moon_slicer(&s, id.as_deref(), &headers, &q.key()) {
        Ok(v) => v,
        Err(r) => return r,
    };
    let req: Value = serde_json::from_slice(&body).unwrap_or(Value::Null);
    let wanted = q.filename.clone().or_else(|| req.pointer("/params/filename").and_then(Value::as_str).map(String::from)).or_else(|| req.get("filename").and_then(Value::as_str).map(String::from));
    let Some(wanted) = wanted.map(|n| safe_file_name(&n)) else {
        return moon_err(StatusCode::BAD_REQUEST, "Which file? Send filename.");
    };
    let Some(pid) = safe_id(&printer) else {
        return moon_err(StatusCode::BAD_REQUEST, "That isn't a printer id.");
    };
    let dir = printer_dir(&s.bridge_dir, &pid);
    let mut jobs: Vec<PathBuf> = std::fs::read_dir(&dir).into_iter().flatten().flatten().map(|e| e.path()).filter(|p| p.join(&wanted).is_file()).collect();
    jobs.sort();
    let Some(job_dir) = jobs.pop() else {
        return moon_err(StatusCode::NOT_FOUND, "That file isn't waiting for this printer.");
    };
    let meta_path = job_dir.join("job.json");
    let mut meta: Value = std::fs::read(&meta_path).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or(json!({}));
    meta["print"] = json!(true);
    let _ = std::fs::write(&meta_path, serde_json::to_vec_pretty(&meta).unwrap_or_default());
    let dispatch = s.dispatch.clone();
    let note = json!({ "id": pid, "job": meta.get("job"), "name": wanted, "print": true });
    let _ = tokio::task::spawn_blocking(move || dispatch("printer_bridge_received", note)).await;
    let mut out = json!({ "result": "ok" });
    if let Some(i) = req.get("id") {
        out["id"] = i.clone();
        out["jsonrpc"] = json!("2.0");
    }
    Json(out).into_response()
}

/// SpoolBook doesn't run G-code sent by a slicer.
async fn gcode(State(s): State<Arc<Shared>>, id: Option<String>, headers: HeaderMap, Query(q): Query<MoonQuery>, _: axum::body::Bytes) -> Response {
    if let Err(r) = moon_slicer(&s, id.as_deref(), &headers, &q.key()) {
        return r;
    }
    moon_err(StatusCode::FORBIDDEN, "SpoolBook doesn't run G-code commands from a slicer. Use the printer's page.")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn slicer_for(p: &str) -> Device {
        Device { id: "d".into(), name: "Orca".into(), paired_at: String::new(), kind: Some("slicer".into()), printer: Some(p.into()), last_seen: None, token_sha256: String::new() }
    }

    #[test]
    fn a_slicer_key_reaches_one_printer() {
        let d = slicer_for("desk-a1");
        assert!(slicer_may(&d, "printer_job", &json!({"id": "desk-a1", "action": "pause"})).is_ok());
        assert!(slicer_may(&d, "printer_job", &json!({"id": "big-one", "action": "pause"})).is_err());
        assert!(slicer_may(&d, "printer_queue_start", &json!({"args": {"id": "desk-a1"}})).is_ok());
        assert!(slicer_may(&d, "printer_queue_start", &json!({"args": {"id": "big-one"}})).is_err());
        assert!(slicer_may(&d, "save_record", &json!({"kind": "print", "record": {}})).is_ok());
        assert!(slicer_may(&d, "save_record", &json!({"kind": "spool", "record": {}})).is_err());
        assert!(slicer_may(&d, "delete_record", &json!({})).is_err());
        assert!(slicer_may(&d, "printers_live", &Value::Null).is_ok());
        assert!(slicer_reads(&json!({"kind": "spool"})) && slicer_reads(&json!({"kind": "companion"})));
        for k in ["watcher", "note", "artifact", "journal", "shopping_item", "alert_log"] {
            assert!(!slicer_reads(&json!({ "kind": k })), "{k}");
        }
        assert!(!slicer_reads(&json!({"kind": ["spool"]})) && !slicer_reads(&Value::Null));
        assert!(slicer_may(&d, "printer_watch_info", &json!({"id": "desk-a1"})).is_ok());
        assert!(slicer_may(&d, "printer_watch_info", &json!({"id": "big-one"})).is_err());
        assert!(slicer_may(&d, "watch_status", &Value::Null).is_err());
    }

    #[test]
    fn keeps_names_plain() {
        assert_eq!(safe_file_name("../../etc/passwd"), "passwd");
        assert_eq!(safe_file_name("C:\\Users\\x\\Cube plate_1.gcode.3mf"), "Cube plate_1.gcode.3mf");
        assert_eq!(safe_file_name(".hidden"), "hidden");
        assert_eq!(safe_file_name(""), "print.gcode");
        assert_eq!(safe_id("desk-a1").as_deref(), Some("desk-a1"));
        assert!(safe_id("../x").is_none());
    }
}
