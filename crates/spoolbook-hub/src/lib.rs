//! The Hub (spec §6e): serves SpoolBook to phones and tablets on your network.
//!
//! It runs inside the desktop app when Hub mode is on, and nothing listens
//! otherwise. Every API call needs a paired device's token. A phone pairs by
//! scanning a one-time QR code shown on the computer. The Hub speaks HTTPS
//! with its own certificate authority, which a phone trusts once, because
//! phone browsers only allow the camera on secure pages.
//!
//! The Hub knows nothing about records: the app hands it a `Dispatch`
//! function that runs the same commands the desktop window uses, and an
//! `Assets` function that returns the built web app's files.

mod bridge;
pub mod ports;
mod certs;
mod devices;
mod own_cert;
mod uploads;

use std::collections::{BTreeMap, HashMap};
use std::net::{IpAddr, TcpListener};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::io::Read;
use std::time::{Duration, Instant};

use axum::body::Body;
use axum::extract::{Path, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use spoolbook_forward::{Category, LogEvent, Severity};

pub use own_cert::{OwnCert, OwnCertInfo};
pub use uploads::{uses_up_files, FILE_COMMANDS, FILE_GONE};
pub use bridge::{job_id, BRIDGE_PORT, SLICER_ALLOWED};
pub use certs::{fingerprint as ca_fingerprint, Ca};
pub use devices::Device;
use devices::Devices;

/// Runs one app command (`get_status`, `list_records`...) with JSON arguments.
pub type Dispatch = Arc<dyn Fn(&str, Value) -> Result<Value, String> + Send + Sync>;
/// The web app's files by path (`index.html`, `assets/x.js`): bytes and MIME type.
pub type Assets = Arc<dyn Fn(&str) -> Option<(Vec<u8>, String)> + Send + Sync>;

/// Opens a printer's live camera stream by printer id: its content type and a reader of the stream.
pub type CameraStream = Arc<dyn Fn(&str) -> Result<(String, Box<dyn std::io::Read + Send>), String> + Send + Sync>;

/// Receives Hub device & security audit events for log forwarding (never includes bearer tokens).
pub type Audit = Arc<dyn Fn(LogEvent) + Send + Sync>;

/// Resolves a short-lived notification picture token to JPEG bytes.
pub type NotifyPic = Arc<dyn Fn(&str) -> Option<Vec<u8>> + Send + Sync>;

static AUDIT_SEQ: AtomicU64 = AtomicU64::new(1);

/// Most viewers of one printer's camera at once; more would only slow its camera down.
const CAMERA_VIEWERS: usize = 3;

/// Commands a paired phone may run. Choosing a library folder, renaming it
/// and saving files stay on the computer.
pub const ALLOWED: &[&str] = &["get_status", "printer_bed_cleared", "load_reagents_cmd", "load_printers", "list_records", "save_record", "save_records", "delete_record", "rescan_library", "read_label", "sensor_readings", "printers_live", "printer_camera", "printer_thumbnail", "printer_history", "printer_light", "printer_job", "printer_trend", "printer_fan", "printer_dry", "printer_queue", "printer_queue_start", "printer_queue_save", "printer_queue_remove", "vault_store", "vault_image", "vault_update", "vault_found", "vault_mesh", "vault_part_thumb", "vault_work", "vault_sliced_match", "vault_sliced_keep", "vault_sliced_info", "vault_sliced_queue", "vault_file_edit", "vault_file_delete", "vault_model_trash", "vault_trash", "vault_trash_restore", "vault_make_project", "vault_parts_project", "vault_step_rebuild", "vault_work_keep", "slicer_list", "slicer_accounts", "slicer_standards", "standard_pair", "slicer_connections", "project_read", "slicer_open_project", "slicer_compare_project", "vault_slice_slicers", "vault_slice_start", "vault_slice_status", "vault_slice_cancel", "vault_slice_current", "vault_project_sheet", "vault_watchers", "vault_watcher_pause", "vault_watcher_run", "vault_watcher_retry", "vault_watcher_name", "vault_review_count", "watch_status", "watch_settings", "watch_printer", "watch_feedback", "watch_frame", "watch_plate", "watch_plate_save", "watch_plate_check", "watch_test", "watch_test_result", "media_for_print", "media_for_model", "media_list", "media_snapshot", "media_timelapse", "media_picture", "media_video", "media_timelapse_live", "media_timelapse_control", "media_timelapse_trim", "media_timelapse_export", "media_export_status", "media_export_cancel", "media_delete", "media_download_token", "notifications_phone_info", "notifications_log", "printer_watch_info"];

/// What a computer that joined the Hub may run besides [`ALLOWED`]. A pairing
/// link works for a phone or a computer, and the device says itself which it
/// is, so nothing here may change a setting or delete anything. Adding to the
/// Vault and starting a print are things a phone can do in its own ways too.
/// Those that take a file take one the computer sent (`uploads.rs`).
/// `vault_draft_drop` takes back a backup, and only the caller's own.
pub const COMPUTER_ALLOWED: &[&str] = &["network_settings", "network_scan", "network_finds", "printer_camera_health", "printer_plate_watch", "printer_lanes", "printer_print_info", "printer_print_start", "printer_queue_add", "vault_project_view", "vault_project_mesh", "vault_inspect", "vault_new", "vault_add", "vault_revision", "vault_add_files", "vault_drafts", "vault_draft_save", "vault_draft_drop", "vault_draft_keep", "media_timelapse_analyse"];

/// Commands a paired Familiar (a helper computer or board near the printers)
/// may run: it only reports what it hears.
pub const FAMILIAR_ALLOWED: &[&str] = &["get_status", "familiar_report"];

/// Commands a view-only screen (a wall display from "Link for another screen")
/// may run: it reads printers, cameras and the records the overlay needs, and
/// changes nothing.
/// Record kinds a wall screen (viewer) or slicer bridge may not list: private
/// writing (Lore notes and articles) stays on the people's own devices.
pub const PRIVATE_RECORD_KINDS: &[&str] = &["note", "watcher"];

pub const VIEWER_ALLOWED: &[&str] = &["get_status", "load_reagents_cmd", "load_printers", "list_records", "printers_live", "printer_camera", "printer_thumbnail", "printer_history", "printer_trend", "vault_store", "vault_image", "vault_mesh", "vault_part_thumb", "vault_sliced_info", "vault_project_sheet", "vault_review_count", "watch_status", "watch_frame", "media_for_print", "media_for_model", "media_list", "media_timelapse", "media_timelapse_live", "media_picture", "media_video"];

/// How long a pairing code shown on the computer stays valid.
const PAIRING_TTL: Duration = Duration::from_secs(10 * 60);
/// How long a signed media download token stays valid.
const DOWNLOAD_TOKEN_TTL: Duration = Duration::from_secs(5 * 60);

#[derive(Clone)]
struct DownloadEntry {
    path: String,
    filename: String,
    content_type: String,
    expires_at: Instant,
}

pub struct Options {
    /// Preferred port. What happens when it's taken: [`ports::Rules`].
    pub port: u16,
    /// Where the paired-device list is kept (this computer's app folder).
    pub data_dir: PathBuf,
    pub library_name: String,
    pub library_id: String,
    /// The address chosen for labels and QR codes (a name the network
    /// resolves, e.g. "spoolbook.home.lan"). Added to the certificate
    /// and used for pairing.
    pub address: Option<String>,
    /// Extra host names or IP addresses the Hub also answers on (e.g. a
    /// Tailscale name or IP). Added to the leaf certificate SANs, `/api/hub`
    /// `urls`, and pairing link `&alt=`.
    pub other_addresses: Vec<String>,
    /// Port for the slicer bridge (plain HTTP); None turns the bridge off.
    pub bridge_port: Option<u16>,
}

#[derive(Debug, Clone, Serialize)]
pub struct HubInfo {
    pub port: u16,
    /// The `.local` name the Hub announces, from the library's name.
    pub host: String,
    /// Addresses a phone can use: the library's `.local` name, this
    /// computer's own `.local` name, then IPs.
    pub urls: Vec<String>,
    /// The address the pairing QR uses: the chosen label address, else the
    /// library's `.local` name.
    pub pair_url: String,
    /// The slicer bridge's port, when it's listening.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bridge_port: Option<u16>,
    /// Earlier ports it still answers on.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub also_ports: Vec<u16>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Pairing {
    pub url: String,
    pub expires_in_s: u64,
}

struct Shared {
    dispatch: Dispatch,
    assets: Assets,
    devices: Mutex<Devices>,
    camera: Mutex<Option<CameraStream>>,
    audit: Mutex<Option<Audit>>,
    notify_pic: Mutex<Option<NotifyPic>>,
    viewers: Mutex<std::collections::HashMap<String, usize>>,
    /// Open camera streams by the id the page gave each (see [`stream_open`]).
    streams: Mutex<std::collections::HashMap<String, usize>>,
    pairing: Mutex<Option<(String, Instant)>>,
    ca_pem: String,
    #[cfg(test)]
    leaf_pem: String,
    library_name: String,
    library_id: String,
    /// Every address the Hub answers on, the preferred one first. The iPhone
    /// app keeps them and tries the next when one doesn't resolve.
    urls: Mutex<Vec<String>>,
    /// Where sliced files wait for their printer (`<printer-id>/`).
    bridge_dir: PathBuf,
    /// Short-lived signed tokens for `/api/media/download/{token}` (owner & paired devices only).
    download_tokens: Mutex<HashMap<String, DownloadEntry>>,
    /// Files joined computers sent, waiting for the command that uses them.
    uploads: uploads::Uploads,
}

impl Shared {
    fn emit_audit(&self, category: Category, severity: Severity, action: &str, message: impl Into<String>, fields: BTreeMap<String, String>) {
        let cb = self.audit.lock().unwrap().clone();
        if let Some(cb) = cb {
            let at = Utc::now();
            let seq = AUDIT_SEQ.fetch_add(1, Ordering::Relaxed);
            cb(LogEvent {
                id: format!("hub-{}-{}-{seq}", action, at.timestamp_millis()),
                at,
                category,
                severity,
                action: action.to_string(),
                message: message.into(),
                fields,
            });
        }
    }

    fn emit_denied(&self, status: StatusCode, command: &str, device: Option<&Device>, reason: &str) {
        let mut fields = BTreeMap::new();
        fields.insert("command".to_string(), command.to_string());
        fields.insert("status".to_string(), status.as_u16().to_string());
        fields.insert("device".to_string(), device.map(|d| d.name.clone()).unwrap_or_else(|| "unauthenticated".to_string()));
        if let Some(d) = device {
            fields.insert("device_id".to_string(), d.id.clone());
            if let Some(k) = &d.kind {
                fields.insert("device_kind".to_string(), k.clone());
            }
        }
        fields.insert("reason".to_string(), reason.to_string());
        let who = device.map(|d| d.name.as_str()).unwrap_or("unauthenticated device");
        self.emit_audit(
            Category::Audit,
            Severity::Warning,
            "hub.denied",
            format!("Hub denied {command} for {who} ({})", status.as_u16()),
            fields,
        );
    }
}

pub struct Hub {
    certs: Arc<own_cert::Resolver>,
    shared: Arc<Shared>,
    handle: axum_server::Handle,
    announce: Option<Announcer>,
    pub info: HubInfo,
}

/// Announces the Hub on the network. On macOS the system's own Bonjour
/// service does it (through `dns-sd`), because a second mDNS responder there
/// can't reliably answer for a host name. Elsewhere `mdns-sd` does.
enum Announcer {
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    System(std::process::Child),
    #[cfg_attr(target_os = "macos", allow(dead_code))]
    Own(mdns_sd::ServiceDaemon),
}

impl Announcer {
    fn start(name: &str, host: &str, ips: &[IpAddr], port: u16, props: HashMap<String, String>) -> Option<Announcer> {
        #[cfg(target_os = "macos")]
        {
            let ip = ips.first()?.to_string();
            let txt: Vec<String> = props.iter().map(|(k, v)| format!("{k}={v}")).collect();
            // `dns-sd -P` registers the service and a host record for our
            // .local name, for as long as it runs. The shell wrapper stops it
            // when our end of its input closes: when the Hub stops, and also
            // when SpoolBook quits or crashes without stopping the Hub.
            let script = r#"dns-sd -P "$@" >/dev/null 2>&1 & c=$!; cat >/dev/null; kill $c"#;
            let mut args = vec![name.to_string(), "_spoolbook._tcp".into(), "local".into(), port.to_string(), host.to_string(), ip];
            args.extend(txt);
            return std::process::Command::new("/bin/sh")
                .arg("-c")
                .arg(script)
                .arg("sh")
                .args(args)
                .stdin(std::process::Stdio::piped())
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .spawn()
                .ok()
                .map(Announcer::System);
        }
        #[cfg(not(target_os = "macos"))]
        {
            let d = mdns_sd::ServiceDaemon::new().ok()?;
            let info = mdns_sd::ServiceInfo::new("_spoolbook._tcp.local.", name, &format!("{host}."), ips, port, props).ok()?;
            d.register(info).ok()?;
            Some(Announcer::Own(d))
        }
    }

    fn stop(self) {
        match self {
            Announcer::System(mut c) => {
                // Not `kill`: that would leave `dns-sd` announcing a Hub that's off.
                drop(c.stdin.take());
                let _ = c.wait();
            }
            Announcer::Own(d) => {
                let _ = d.shutdown();
            }
        }
    }
}

#[cfg(all(test, target_os = "macos"))]
#[test]
fn stops_announcing_when_the_hub_stops() {
    let name = format!("Test announcer {}", std::process::id());
    let running = || std::process::Command::new("/usr/bin/pgrep").args(["-f", &format!("^dns-sd -P {name}")]).output().unwrap().status.success();
    let wait_for = |want: bool| (0..50).any(|_| running() == want || { std::thread::sleep(std::time::Duration::from_millis(100)); false });
    let a = Announcer::start(&name, "test-announcer.local", &["127.0.0.1".parse().unwrap()], 1, HashMap::new()).unwrap();
    assert!(wait_for(true), "it announces");
    a.stop();
    assert!(wait_for(false), "and stops");
}

/// This computer's own `.local` name, which the system already answers for,
/// and its full name on the home network if the router gave it one
/// ("studio-mac.home.lan").
fn computer_hosts() -> (Option<String>, Option<String>) {
    computer_hosts_of(&gethostname::gethostname().to_string_lossy())
}

fn computer_hosts_of(raw: &str) -> (Option<String>, Option<String>) {
    let h = raw.trim().trim_end_matches('.').to_lowercase();
    let short = h.split('.').next().unwrap_or("").to_string();
    let local = (!short.is_empty() && short != "localhost").then(|| format!("{short}.local"));
    let full = (h.contains('.') && !h.ends_with(".local")).then_some(h);
    (local, full)
}

/// A host name made from the library's name: "Lundo's Workshop" → "lundos-workshop".
pub fn host_slug(name: &str) -> String {
    let mut out = String::new();
    for c in name.to_lowercase().chars() {
        if c.is_ascii_alphanumeric() {
            out.push(c);
        } else if c == '\'' || c == '’' {
            continue;
        } else if !out.ends_with('-') && !out.is_empty() {
            out.push('-');
        }
    }
    let out = out.trim_end_matches('-').to_string();
    if out.is_empty() { "spoolbook".into() } else { out.chars().take(63).collect() }
}

/// Interfaces phones can't reach this computer on: virtual machine and
/// container bridges (VMware's bridge100/vmnet, Hyper-V, VirtualBox, Docker),
/// VPN tunnels, and self-assigned links (an iPhone on a USB cable).
fn real_lan(name: &str, ip: &IpAddr) -> bool {
    let n = name.to_lowercase();
    // bridge0 is a Mac's Thunderbolt Bridge, which can be a real network; VMware and Internet Sharing use bridge100 and up.
    let virtual_name = n.starts_with("bridge1") || ["vmnet", "vboxnet", "docker", "br-", "veth", "virbr", "utun", "tun", "tap", "awdl", "llw", "anpi", "vethernet", "hyper-v", "virtualbox", "vmware", "zt", "tailscale", "wsl"]
        .iter()
        .any(|p| n.starts_with(p) || n.contains(&format!("({p}")) || (p.len() > 4 && n.contains(p)));
    ip.is_ipv4() && !ip.is_loopback() && !ip.to_string().starts_with("169.254.") && !virtual_name
}

/// This computer's IPv4 addresses on the local network (no loopback), the
/// one on the default route first.
fn lan_ips() -> Vec<IpAddr> {
    let mut ips: Vec<IpAddr> = local_ip_address::list_afinet_netifas()
        .map(|l| l.into_iter().filter(|(name, ip)| real_lan(name, ip)).map(|(_, ip)| ip).collect())
        .unwrap_or_default();
    ips.sort();
    ips.dedup();
    // The address on the default route always counts, whatever its interface is called.
    if let Ok(main) = local_ip_address::local_ip() {
        if main.is_ipv4() && !main.is_loopback() {
            ips.retain(|ip| *ip != main);
            ips.insert(0, main);
        }
    }
    ips
}

pub(crate) fn random_token(bytes: usize) -> String {
    let mut b = vec![0u8; bytes];
    getrandom::getrandom(&mut b).expect("no system randomness");
    // Letters and digits only, so it's easy to type if a QR won't scan.
    const ABC: &[u8] = b"abcdefghjkmnpqrstuvwxyz23456789";
    b.iter().map(|x| ABC[*x as usize % ABC.len()] as char).collect()
}

/// Validates and normalizes one owner-entered extra Hub address (a plain host
/// name or IP address, e.g. a Tailscale name or IP). Refuses schemes, userinfo,
/// paths, queries, fragments, ports, wildcards, spaces, `localhost`, loopback,
/// and unspecified addresses.
pub fn validate_other_address(raw: &str) -> Result<String, String> {
    let s = raw.trim();
    if s.is_empty() {
        return Err("Enter a host name or IP address.".into());
    }
    if s.contains("://") {
        return Err("Leave out https:// — enter just the host name or IP address.".into());
    }
    if s.chars().any(|c| c.is_whitespace() || c.is_control() || matches!(c, '@' | '/' | '?' | '#' | '*')) {
        return Err("Enter a plain host name or IP address (no wildcards, paths, or spaces).".into());
    }
    let ip_candidate = if s.starts_with('[') && s.ends_with(']') {
        &s[1..s.len() - 1]
    } else if s.contains('[') || s.contains(']') {
        return Err("That doesn't look like a valid host name or IP address.".into());
    } else {
        s
    };
    if let Ok(ip) = ip_candidate.parse::<IpAddr>() {
        if ip.is_loopback() {
            return Err("Loopback addresses can't be reached from a phone.".into());
        }
        if ip.is_unspecified() {
            return Err("Enter a real IP address.".into());
        }
        return Ok(ip.to_string());
    }
    if s.contains(':') {
        return Err("Leave out the port — the Hub uses its own port.".into());
    }
    let host = s.trim_end_matches('.').to_ascii_lowercase();
    if host.is_empty() || host == "localhost" || host.ends_with(".localhost") {
        return Err("localhost can't be reached from a phone.".into());
    }
    if host.len() > 253 {
        return Err("That host name is too long.".into());
    }
    let labels: Vec<&str> = host.split('.').collect();
    for label in &labels {
        if label.is_empty()
            || label.len() > 63
            || label.starts_with('-')
            || label.ends_with('-')
            || !label.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
        {
            return Err("That doesn't look like a valid host name or IP address.".into());
        }
    }
    if labels.last().is_some_and(|l| l.chars().all(|c| c.is_ascii_digit())) {
        return Err("That doesn't look like a valid host name or IP address.".into());
    }
    Ok(host)
}

impl Hub {
    /// Starts serving. Must be called inside a Tokio runtime.
    pub async fn start(opts: Options, ca: &Ca, dispatch: Dispatch, assets: Assets) -> Result<Hub, String> {
        Self::start_on(opts, ports::Rules::default(), ca, dispatch, assets).await
    }

    pub async fn start_on(opts: Options, rules: ports::Rules, ca: &Ca, dispatch: Dispatch, assets: Assets) -> Result<Hub, String> {
        let _ = rustls::crypto::ring::default_provider().install_default();
        let slug = host_slug(&opts.library_name);
        let host = format!("{slug}.local");
        let mut ips = lan_ips();

        let (computer, full_name) = computer_hosts();
        let computer = computer.filter(|c| *c != host);
        let mut names = vec![host.clone(), "localhost".to_string()];
        names.extend(computer.clone());
        names.extend(full_name.clone());
        let address = opts.address.as_deref().map(|a| a.trim().trim_start_matches("https://").trim_end_matches('/').to_lowercase()).filter(|a| !a.is_empty());
        // The certificate needs the bare name; an IP address goes in as an IP.
        let address_host = address.as_deref().map(|a| a.split(':').next().unwrap_or(a).to_string());
        if let Some(h) = &address_host {
            if let Ok(ip) = h.parse::<IpAddr>() {
                if !ips.contains(&ip) {
                    ips.push(ip);
                }
            } else if !names.contains(h) {
                names.push(h.clone());
            }
        }
        let mut extra_hosts: Vec<String> = Vec::new();
        for raw in &opts.other_addresses {
            let norm = validate_other_address(raw)?;
            if let Ok(ip) = norm.parse::<IpAddr>() {
                if !ips.contains(&ip) {
                    ips.push(ip);
                }
            } else if !names.contains(&norm) {
                names.push(norm.clone());
            }
            if !extra_hosts.contains(&norm) {
                extra_hosts.push(norm);
            }
        }
        let (cert_pem, key_pem) = ca.leaf(&names, &ips)?;
        #[cfg(test)]
        let leaf_pem = cert_pem.clone();
        let certs = Arc::new(own_cert::Resolver::new(&cert_pem, &key_pem, &names)?);
        let mut tls = rustls::ServerConfig::builder().with_no_client_auth().with_cert_resolver(certs.clone());
        tls.alpn_protocols = vec![b"h2".to_vec(), b"http/1.1".to_vec()];
        let config = axum_server::tls_rustls::RustlsConfig::from_config(Arc::new(tls));

        let listener = ports::hub(opts.port, rules.hub_chosen).await?;
        let port = listener.local_addr().map_err(|e| e.to_string())?.port();

        let shared = Arc::new(Shared {
            dispatch,
            assets,
            devices: Mutex::new(Devices::load(opts.data_dir.join("hub-devices.json"))),
            camera: Mutex::new(None),
            audit: Mutex::new(None),
            notify_pic: Mutex::new(None),
            viewers: Mutex::new(std::collections::HashMap::new()),
            streams: Mutex::new(std::collections::HashMap::new()),
            pairing: Mutex::new(None),
            ca_pem: ca.cert_pem.clone(),
            #[cfg(test)]
            leaf_pem,
            library_name: opts.library_name.clone(),
            library_id: opts.library_id.clone(),
            urls: Mutex::new(Vec::new()),
            bridge_dir: opts.data_dir.join("bridge"),
            download_tokens: Mutex::new(HashMap::new()),
            uploads: uploads::Uploads::new(opts.data_dir.join("hub-uploads")),
        });
        let app = router(shared.clone());
        let handle = axum_server::Handle::new();
        // The ports from before, for devices that only know those.
        let also: Vec<(u16, TcpListener)> = rules.also.iter().filter(|p| **p != port && **p != 0).filter_map(|p| Some((*p, ports::listen(*p).ok()?))).collect();
        let also_ports = also.iter().map(|(p, _)| *p).collect();
        for l in std::iter::once(listener).chain(also.into_iter().map(|(_, l)| l)) {
            let server = axum_server::from_tcp_rustls(l, config.clone()).handle(handle.clone()).serve(app.clone().into_make_service());
            tokio::spawn(async move {
                let _ = server.await;
            });
        }
        // The slicer bridge, on plain HTTP (slicers can't be told to trust our certificate).
        // If its ports are all taken, the Hub runs without it.
        let mut bridge_port = None;
        if let Some(l) = opts.bridge_port.and_then(|first| ports::bridge(first, rules.bridge_chosen)) {
            bridge_port = l.local_addr().ok().map(|a| a.port());
            let plain = axum_server::from_tcp(l).handle(handle.clone()).serve(bridge::router(shared.clone()).into_make_service());
            tokio::spawn(async move {
                let _ = plain.await;
            });
        }

        let suffix = if port == 443 { String::new() } else { format!(":{port}") };
        let fmt_host = |h: &str| {
            if h.contains(':') {
                format!("https://[{h}]{suffix}")
            } else {
                format!("https://{h}{suffix}")
            }
        };
        let mut urls = vec![format!("https://{host}{suffix}")];
        urls.extend(computer.iter().chain(full_name.iter()).map(|c| fmt_host(c)));
        for h in &extra_hosts {
            let u = fmt_host(h);
            if !urls.contains(&u) {
                urls.push(u);
            }
        }
        for ip in &ips {
            let u = fmt_host(&ip.to_string());
            if !urls.contains(&u) {
                urls.push(u);
            }
        }

        let pair_url = match &address {
            Some(a) if a.contains(':') => format!("https://{a}"),
            Some(a) => format!("https://{a}{suffix}"),
            None => urls[0].clone(),
        };
        if !urls.contains(&pair_url) {
            urls.insert(0, pair_url.clone());
        }
        // The preferred address first, then names, then IPs; never localhost for a phone.
        *shared.urls.lock().unwrap() = std::iter::once(pair_url.clone()).chain(urls.iter().cloned()).filter(|u| !u.contains("://localhost")).fold(Vec::new(), |mut v, u| {
            if !v.contains(&u) {
                v.push(u);
            }
            v
        });

        // Announce on the network. A failure here only loses the .local name;
        // the IP addresses still work.
        let props: HashMap<String, String> = [("id".to_string(), opts.library_id.clone()), ("name".to_string(), opts.library_name.clone())].into();
        let announce = Announcer::start(&opts.library_name, &host, &ips, port, props);

        Ok(Hub { shared, certs, handle, announce, info: HubInfo { port, host, pair_url, urls, bridge_port, also_ports } })
    }

    pub fn stop(self) {
        self.handle.shutdown();
        if let Some(a) = self.announce {
            a.stop();
        }
    }

    /// A fresh one-time pairing link for the QR code. Replaces any earlier one.
    pub fn new_pairing(&self) -> Pairing {
        let secret = random_token(10);
        *self.shared.pairing.lock().unwrap() = Some((secret.clone(), Instant::now()));
        // Other addresses ride along, so the phone app can fall back if the first
        // name doesn't resolve on the phone (a .local name, a VLAN, or Tailscale).
        let alt: Vec<String> = self
            .shared
            .urls
            .lock()
            .unwrap()
            .iter()
            .filter(|u| **u != self.info.pair_url)
            .map(|u| u.trim_start_matches("https://").to_string())
            .take(8)
            .collect();
        let alt = if alt.is_empty() { String::new() } else { format!("&alt={}", alt.join(",")) };
        // The CA's fingerprint, so a Familiar can trust the Hub's certificate.
        let ca = certs::fingerprint(&self.shared.ca_pem).map(|f| format!("&ca={f}")).unwrap_or_default();
        Pairing { url: format!("{}/pair#{secret}{alt}{ca}", self.info.pair_url), expires_in_s: PAIRING_TTL.as_secs() }
    }

    /// Uses the person's own certificate from the next connection on, for the
    /// names in it that the Hub doesn't use itself. None: only the Hub's.
    pub fn set_own_cert(&self, own: Option<OwnCert>) {
        self.certs.set(own);
    }

    pub fn own_cert(&self) -> Option<OwnCertInfo> {
        self.certs.info()
    }

    /// What it would do here, before it is used.
    pub fn own_cert_info(&self, own: &OwnCert) -> OwnCertInfo {
        self.certs.info_of(own)
    }

    pub fn devices(&self) -> Vec<Device> {
        self.shared.devices.lock().unwrap().list()
    }

    /// Lets paired phones watch printer cameras through the Hub (`/camera/<id>/stream`).
    pub fn set_camera(&self, open: CameraStream) {
        *self.shared.camera.lock().unwrap() = Some(open);
    }

    /// Registers an optional callback for Hub device and security audit events.
    pub fn set_audit(&self, audit: Option<Audit>) {
        *self.shared.audit.lock().unwrap() = audit;
    }

    /// Registers an optional resolver for short-lived notification picture tokens (`/api/notify-pic/{token}`).
    pub fn set_notify_pic(&self, cb: Option<NotifyPic>) {
        *self.shared.notify_pic.lock().unwrap() = cb;
    }

    pub fn revoke(&self, id: &str) -> Result<(), String> {
        let removed = {
            let mut devs = self.shared.devices.lock().unwrap();
            let info = devs.list().into_iter().find(|d| d.id == id);
            devs.revoke(id)?;
            info
        };
        let mut fields = BTreeMap::new();
        fields.insert("device_id".to_string(), id.to_string());
        if let Some(d) = &removed {
            fields.insert("device".to_string(), d.name.clone());
            if let Some(k) = &d.kind {
                fields.insert("device_kind".to_string(), k.clone());
            }
        }
        let label = removed.as_ref().map(|d| d.name.as_str()).unwrap_or(id);
        self.shared.emit_audit(
            Category::Device,
            Severity::Notice,
            "device.forgotten",
            format!("Hub device forgotten: {label}"),
            fields,
        );
        Ok(())
    }

    /// A slicer key for one printer, and the addresses a slicer uses for it:
    /// this computer first, then the Hub's names and IPs on the network.
    /// Replaces that printer's earlier key.
    pub fn add_slicer(&self, printer: &str, name: &str) -> Result<(String, Vec<String>), String> {
        let id = bridge::safe_id(printer).ok_or("That isn't a printer id.")?;
        self.info.bridge_port.ok_or("The slicer bridge isn't listening: it is off, or its port is in use. See the advanced service settings.")?;
        let (device, token) = self.shared.devices.lock().unwrap().add_slicer(name, &id)?;
        let mut fields = BTreeMap::new();
        fields.insert("device".to_string(), device.name.clone());
        fields.insert("device_id".to_string(), device.id.clone());
        fields.insert("device_kind".to_string(), "slicer".to_string());
        fields.insert("printer".to_string(), id.clone());
        self.shared.emit_audit(
            Category::Device,
            Severity::Notice,
            "device.paired",
            format!("Hub slicer paired: {}", device.name),
            fields,
        );
        Ok((token, self.bridge_urls(&id)))
    }

    /// The slicer addresses for a printer, without a key.
    pub fn bridge_urls(&self, printer: &str) -> Vec<String> {
        let Some(port) = self.info.bridge_port else { return Vec::new() };
        let mut out = vec![format!("http://127.0.0.1:{port}/p/{printer}")];
        for u in self.shared.urls.lock().unwrap().iter() {
            let host = u.trim_start_matches("https://").split('/').next().unwrap_or("");
            let host = host.rsplit_once(':').map(|(h, p)| if p.chars().all(|c| c.is_ascii_digit()) { h } else { host }).unwrap_or(host);
            let url = format!("http://{host}:{port}/p/{printer}");
            if !host.is_empty() && !out.contains(&url) {
                out.push(url);
            }
        }
        out
    }

    /// A view-only screen for the camera wall: adds it as a device and returns the
    /// link that opens All cameras on it, key included (after the #, so it never
    /// reaches a server log). Remove it in Settings like any device.
    pub fn add_viewer(&self, name: &str) -> Result<String, String> {
        let (device, token) = self.shared.devices.lock().unwrap().add(name, Some("viewer"))?;
        let mut fields = BTreeMap::new();
        fields.insert("device".to_string(), device.name.clone());
        fields.insert("device_id".to_string(), device.id.clone());
        fields.insert("device_kind".to_string(), "viewer".to_string());
        self.shared.emit_audit(
            Category::Device,
            Severity::Notice,
            "device.paired",
            format!("Hub viewer paired: {}", device.name),
            fields,
        );
        Ok(format!("{}/#wall&t={token}", self.info.pair_url))
    }
}

fn router(shared: Arc<Shared>) -> Router {
    Router::new()
        .route("/api/hub", get(hub_info))
        .route("/api/pair", post(pair))
        // Room for a phone photo of a label (read_label).
        .route("/api/call/{cmd}", post(call).layer(axum::extract::DefaultBodyLimit::max(16 * 1024 * 1024)))
        // A model downloaded in the iPhone app's Model sites sheet, on its way to the Vault.
        .route("/api/upload", post(upload).layer(axum::extract::DefaultBodyLimit::max(UPLOAD_MAX)))
        .route("/api/files", post(computer_file))
        .route("/camera/{id}/stream", get(camera_stream))
        .route("/camera/{id}/stream/open", get(stream_open))
        // A sliced file kept with a model, in pieces, for the G-code preview.
        .route("/api/sliced", get(sliced_bytes))
        // A Vault file, for a joined computer to open in its own slicer.
        .route("/api/vault/file", get(vault_file_bytes))
        // An exported timelapse video (.m4v), streamed in chunks with Range support.
        .route("/api/media/video", get(media_video_bytes))
        // Short-lived signed media download URL (pictures and clips; paired devices only).
        .route("/api/media/download/{token}", get(media_download_bytes))
        // Short-lived tokenized notification snapshots for webhook receivers.
        .route("/api/notify-pic/{token}", get(notify_pic))
        .route("/spoolbook-ca.crt", get(ca_cert))
        .route("/spoolbook-ca.mobileconfig", get(ca_profile))
        .fallback(get(asset))
        .with_state(shared)
}

async fn notify_pic(State(s): State<Arc<Shared>>, Path(token): Path<String>) -> Response {
    let cb = s.notify_pic.lock().unwrap().clone();
    let Some(cb) = cb else {
        return fail(StatusCode::NOT_FOUND, "Picture not found or expired.");
    };
    match tokio::task::spawn_blocking(move || cb(&token)).await {
        Ok(Some(bytes)) => (
            [
                (header::CONTENT_TYPE, "image/jpeg"),
                (header::CACHE_CONTROL, "no-store"),
            ],
            Body::from(bytes),
        )
            .into_response(),
        _ => fail(StatusCode::NOT_FOUND, "Picture not found or expired."),
    }
}

pub(crate) fn bearer(headers: &HeaderMap) -> Option<&str> {
    headers.get(header::AUTHORIZATION)?.to_str().ok()?.strip_prefix("Bearer ")
}

pub(crate) fn fail(status: StatusCode, msg: &str) -> Response {
    (status, Json(json!({ "error": msg }))).into_response()
}

pub(crate) async fn hub_info(State(s): State<Arc<Shared>>, headers: HeaderMap) -> Response {
    let paired = bearer(&headers).and_then(|t| s.devices.lock().unwrap().check(t)).is_some();
    let urls = s.urls.lock().unwrap().clone();
    Json(json!({ "name": s.library_name, "id": s.library_id, "paired": paired, "urls": urls })).into_response()
}

#[derive(Deserialize)]
struct PairBody {
    secret: String,
    name: String,
    /// "familiar" when a helper pairs, "computer" when another computer joins; left out by phones.
    #[serde(default)]
    kind: Option<String>,
}

async fn pair(State(s): State<Arc<Shared>>, Json(body): Json<PairBody>) -> Response {
    let ok = {
        let mut p = s.pairing.lock().unwrap();
        match p.as_ref() {
            Some((secret, at)) if at.elapsed() < PAIRING_TTL && constant_eq(secret, body.secret.trim()) => {
                // One phone per code.
                *p = None;
                true
            }
            _ => false,
        }
    };
    if !ok {
        let mut fields = BTreeMap::new();
        fields.insert("reason".to_string(), "invalid_or_expired_code".to_string());
        let attempted = body.name.trim().chars().take(60).collect::<String>();
        if !attempted.is_empty() {
            fields.insert("device".to_string(), attempted);
        }
        s.emit_audit(
            Category::Audit,
            Severity::Warning,
            "hub.pair_rejected",
            "Hub rejected pairing code",
            fields,
        );
        return fail(StatusCode::FORBIDDEN, "That pairing code has expired or was already used. Show a new one on the computer: Settings, Devices, Pair a phone, tablet or Familiar.");
    }
    let name = body.name.trim().chars().take(60).collect::<String>();
    let kind = body.kind.as_deref().filter(|k| matches!(*k, "familiar" | "computer"));
    let fallback = match kind {
        Some("familiar") => "Familiar",
        Some(_) => "Computer",
        None => "Phone",
    };
    match s.devices.lock().unwrap().add(if name.is_empty() { fallback } else { &name }, kind) {
        Ok((device, token)) => {
            let mut fields = BTreeMap::new();
            fields.insert("device".to_string(), device.name.clone());
            fields.insert("device_id".to_string(), device.id.clone());
            fields.insert("device_kind".to_string(), device.kind.clone().unwrap_or_else(|| "phone".to_string()));
            s.emit_audit(
                Category::Device,
                Severity::Notice,
                "device.paired",
                format!("Hub device paired: {}", device.name),
                fields,
            );
            Json(json!({ "token": token, "device": device })).into_response()
        }
        Err(e) => fail(StatusCode::INTERNAL_SERVER_ERROR, &e),
    }
}

fn constant_eq(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

/// Whether a list_records call asks for a private kind. Anything that isn't a
/// plain known-public string kind is treated as private (fail closed).
fn private_kind(args: &Value) -> bool {
    match args.get("kind") {
        Some(Value::String(k)) => PRIVATE_RECORD_KINDS.contains(&k.as_str()),
        _ => true,
    }
}

pub(crate) async fn call(State(s): State<Arc<Shared>>, Path(cmd): Path<String>, headers: HeaderMap, body: Option<Json<Value>>) -> Response {
    let Some(token) = bearer(&headers) else {
        s.emit_denied(StatusCode::UNAUTHORIZED, &cmd, None, "missing_token");
        return fail(StatusCode::UNAUTHORIZED, "This device isn't paired with the Hub.");
    };
    let Some(device) = s.devices.lock().unwrap().check(token) else {
        s.emit_denied(StatusCode::UNAUTHORIZED, &cmd, None, "invalid_token");
        return fail(StatusCode::UNAUTHORIZED, "This device isn't paired with the Hub, or was removed.");
    };
    let familiar = device.kind.as_deref() == Some("familiar");
    let viewer = device.kind.as_deref() == Some("viewer");
    if device.kind.as_deref() == Some("slicer") {
        let args = body.as_ref().map(|Json(v)| v.clone()).unwrap_or(Value::Null);
        if let Err(e) = bridge::slicer_may(&device, &cmd, &args) {
            s.emit_denied(StatusCode::FORBIDDEN, &cmd, Some(&device), "slicer_not_allowed");
            return fail(StatusCode::FORBIDDEN, e);
        }
    }
    let slicer = device.kind.as_deref() == Some("slicer");
    let allowed = if familiar { FAMILIAR_ALLOWED } else if viewer { VIEWER_ALLOWED } else if slicer { SLICER_ALLOWED } else { ALLOWED };
    let computer = device.kind.as_deref() == Some("computer") && COMPUTER_ALLOWED.contains(&cmd.as_str());
    if !computer && !allowed.contains(&cmd.as_str()) {
        s.emit_denied(StatusCode::FORBIDDEN, &cmd, Some(&device), "command_not_allowed");
        return fail(
            StatusCode::FORBIDDEN,
            if familiar {
                "A Familiar can only report readings."
            } else if viewer {
                "This screen can only watch printers."
            } else {
                "That can only be done on the computer."
            },
        );
    }
    let mut args = body.map(|Json(v)| v).unwrap_or(Value::Null);
    if (viewer || slicer) && cmd == "list_records" && private_kind(&args) {
        s.emit_denied(StatusCode::FORBIDDEN, &cmd, Some(&device), "private_record_kind");
        return fail(StatusCode::FORBIDDEN, "That's private to your own devices.");
    }
    // The page in a slicer loads like any other, with nothing in the lists it has no use for.
    if slicer && cmd == "list_records" && !bridge::slicer_reads(&args) {
        return Json(json!({ "records": [], "problems": [] })).into_response();
    }
    let used_uploads = if computer {
        match s.uploads.resolve(&device.id, &cmd, &mut args) {
            Ok(ids) => ids,
            Err(e) => return fail(StatusCode::BAD_REQUEST, &e),
        }
    } else {
        Vec::new()
    };
    // The app learns who is calling from the Hub, never from the caller.
    if let Value::Object(m) = &mut args {
        m.insert("_device".into(), json!({ "id": device.id, "name": device.name, "kind": device.kind }));
    } else if familiar {
        args = json!({ "_device": { "id": device.id, "name": device.name, "kind": device.kind } });
    }
    let dispatch = s.dispatch.clone();
    if cmd == "media_download_token" {
        let located = tokio::task::spawn_blocking(move || dispatch("media_download_where", args)).await;
        let at = match located {
            Ok(Ok(v)) => v,
            Ok(Err(e)) => return fail(StatusCode::BAD_REQUEST, &e),
            Err(e) => return fail(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
        };
        let Some(fs_path) = at.get("path").and_then(Value::as_str).map(String::from) else {
            return fail(StatusCode::NOT_FOUND, "That file isn't there any more.");
        };
        let filename = upload_name(at.get("filename").and_then(Value::as_str).unwrap_or("media"));
        let content_type = at
            .get("content_type")
            .and_then(Value::as_str)
            .unwrap_or("application/octet-stream")
            .to_string();
        let size = at.get("size").and_then(Value::as_u64).unwrap_or(0);
        let tok = random_token(24);
        let now = Instant::now();
        {
            let mut map = s.download_tokens.lock().unwrap();
            map.retain(|_, v| v.expires_at > now);
            map.insert(
                tok.clone(),
                DownloadEntry {
                    path: fs_path,
                    filename: filename.clone(),
                    content_type: content_type.clone(),
                    expires_at: now + DOWNLOAD_TOKEN_TTL,
                },
            );
        }
        return Json(json!({
            "token": tok,
            "url": format!("/api/media/download/{tok}"),
            "filename": filename,
            "content_type": content_type,
            "size": size,
            "expires_in_s": DOWNLOAD_TOKEN_TTL.as_secs(),
        }))
        .into_response();
    }
    // Commands read and write files; keep them off the async threads.
    match tokio::task::spawn_blocking(move || dispatch(&cmd, args)).await {
        Ok(Ok(v)) => {
            s.uploads.consume(&used_uploads);
            Json(v).into_response()
        }
        Ok(Err(e)) => fail(StatusCode::BAD_REQUEST, &e),
        Err(e) => fail(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
    }
}

/// Streams a picture or clip using a short-lived signed token minted by `media_download_token`.
pub(crate) async fn media_download_bytes(
    State(s): State<Arc<Shared>>,
    Path(token): Path<String>,
) -> Response {
    let entry = {
        let now = Instant::now();
        let mut map = s.download_tokens.lock().unwrap();
        map.retain(|_, v| v.expires_at > now);
        map.get(&token).cloned()
    };
    let Some(entry) = entry else {
        return fail(StatusCode::NOT_FOUND, "That download link has expired.");
    };
    let mut file = match std::fs::File::open(&entry.path) {
        Ok(f) => f,
        Err(_) => return fail(StatusCode::NOT_FOUND, "That file isn't there any more."),
    };
    let size = file.metadata().map(|m| m.len()).unwrap_or(0);
    let (tx, rx) = tokio::sync::mpsc::channel::<Result<Vec<u8>, std::io::Error>>(4);
    tokio::task::spawn_blocking(move || {
        let mut buf = vec![0u8; 64 * 1024];
        loop {
            match file.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => {
                    if tx.blocking_send(Ok(buf[..n].to_vec())).is_err() {
                        break;
                    }
                }
                Err(e) => {
                    let _ = tx.blocking_send(Err(e));
                    break;
                }
            }
        }
    });
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, entry.content_type)
        .header(header::CONTENT_LENGTH, size.to_string())
        .header(
            header::CONTENT_DISPOSITION,
            format!("attachment; filename=\"{}\"", upload_name(&entry.filename)),
        )
        .header(header::CACHE_CONTROL, "no-store")
        .body(Body::from_stream(ChunkStream(rx)))
        .unwrap_or_else(|_| fail(StatusCode::INTERNAL_SERVER_ERROR, "Couldn't stream the file."))
}

/// A model's file, whole. Only for joined computers: they open it in a slicer of
/// their own. The app says where it is, and refuses files that aren't the model's.
pub(crate) async fn vault_file_bytes(State(s): State<Arc<Shared>>, headers: HeaderMap, axum::extract::Query(q): axum::extract::Query<SlicedQuery>) -> Response {
    let Some(token) = bearer(&headers) else {
        s.emit_denied(StatusCode::UNAUTHORIZED, "vault_file", None, "missing_token");
        return fail(StatusCode::UNAUTHORIZED, "This device isn't paired with the Hub.");
    };
    let Some(device) = s.devices.lock().unwrap().check(token) else {
        s.emit_denied(StatusCode::UNAUTHORIZED, "vault_file", None, "invalid_token");
        return fail(StatusCode::UNAUTHORIZED, "This device isn't paired with the Hub, or was removed.");
    };
    if device.kind.as_deref() != Some("computer") {
        s.emit_denied(StatusCode::FORBIDDEN, "vault_file", Some(&device), "device_kind_not_allowed");
        return fail(StatusCode::FORBIDDEN, "That can only be done on a computer connected to the Hub.");
    }
    let dispatch = s.dispatch.clone();
    let found = tokio::task::spawn_blocking(move || {
        let at = dispatch("vault_path", json!({ "id": q.artifact, "path": q.path, "work": q.work, "parts_send": true })).map_err(|e| fail(StatusCode::BAD_REQUEST, &e))?;
        let gone = || fail(StatusCode::NOT_FOUND, "That file isn't there any more. Use Check files on the Hub's computer to update the list.");
        let file = std::fs::File::open(at.as_str().unwrap_or_default()).map_err(|_| gone())?;
        match file.metadata() {
            Ok(m) if m.is_file() => Ok((file, m.len())),
            _ => Err(gone()),
        }
    })
    .await;
    let (mut file, size) = match found {
        Ok(Ok(f)) => f,
        Ok(Err(r)) => return r,
        Err(e) => return fail(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
    };
    let (tx, rx) = tokio::sync::mpsc::channel::<Result<Vec<u8>, std::io::Error>>(4);
    tokio::task::spawn_blocking(move || {
        let mut buf = vec![0u8; 64 * 1024];
        loop {
            let next = match file.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => Ok(buf[..n].to_vec()),
                Err(e) => Err(e),
            };
            let stop = next.is_err();
            if tx.blocking_send(next).is_err() || stop {
                break;
            }
        }
    });
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "application/octet-stream")
        .header(header::CONTENT_LENGTH, size.to_string())
        .header(header::CACHE_CONTROL, "no-store")
        .body(Body::from_stream(ChunkStream(rx)))
        .unwrap_or_else(|_| fail(StatusCode::INTERNAL_SERVER_ERROR, "Couldn't send the file."))
}

#[derive(Deserialize)]
pub(crate) struct SlicedQuery {
    artifact: String,
    path: String,
    #[serde(default)]
    work: bool,
}

/// Most bytes one request may ask for; the preview reads a big file in pieces.
const SLICED_PIECE_MAX: u64 = 32 * 1024 * 1024;

/// `bytes=a-b`, `bytes=a-` or `bytes=-n` → (first, last), inside `size`.
fn byte_range(h: &str, size: u64) -> Option<(u64, u64)> {
    let spec = h.trim().strip_prefix("bytes=")?;
    // One range only; the preview never asks for more.
    if spec.contains(',') || size == 0 {
        return None;
    }
    let (a, b) = spec.split_once('-')?;
    let (a, b) = (a.trim(), b.trim());
    let (first, last) = if a.is_empty() {
        let n: u64 = b.parse().ok()?;
        (size.saturating_sub(n), size - 1)
    } else {
        let first: u64 = a.parse().ok()?;
        let last = if b.is_empty() { size - 1 } else { b.parse::<u64>().ok()?.min(size - 1) };
        (first, last)
    };
    (first <= last && first < size).then_some((first, last))
}

/// A sliced file (.gcode.3mf or .gcode) kept with a model, for the G-code
/// preview on a phone: answers `Range` requests, so the phone reads the zip's
/// directory and then only the plate it shows, piece by piece, however big the
/// file is. Phones and view-only screens may read; the app says where the file
/// is (`vault_sliced_where`) and refuses anything that isn't a sliced file.
pub(crate) async fn sliced_bytes(State(s): State<Arc<Shared>>, headers: HeaderMap, axum::extract::Query(q): axum::extract::Query<SlicedQuery>) -> Response {
    let Some(token) = bearer(&headers) else {
        s.emit_denied(StatusCode::UNAUTHORIZED, "sliced_bytes", None, "missing_token");
        return fail(StatusCode::UNAUTHORIZED, "This device isn't paired with the Hub.");
    };
    let Some(device) = s.devices.lock().unwrap().check(token) else {
        s.emit_denied(StatusCode::UNAUTHORIZED, "sliced_bytes", None, "invalid_token");
        return fail(StatusCode::UNAUTHORIZED, "This device isn't paired with the Hub, or was removed.");
    };
    if !matches!(device.kind.as_deref(), None | Some("viewer" | "computer")) {
        s.emit_denied(StatusCode::FORBIDDEN, "sliced_bytes", Some(&device), "device_kind_not_allowed");
        return fail(StatusCode::FORBIDDEN, "That can only be done on a paired phone or tablet.");
    }
    let range = headers.get(header::RANGE).and_then(|v| v.to_str().ok()).map(String::from);
    let dispatch = s.dispatch.clone();
    let job = move || -> Result<Response, Response> {
        let at = dispatch("vault_sliced_where", json!({ "artifact": q.artifact, "path": q.path, "work": q.work })).map_err(|e| fail(StatusCode::BAD_REQUEST, &e))?;
        let path = at.get("path").and_then(Value::as_str).ok_or_else(|| fail(StatusCode::NOT_FOUND, "That file isn't there."))?;
        let mut f = std::fs::File::open(path).map_err(|e| fail(StatusCode::NOT_FOUND, &format!("Couldn't open the file: {e}")))?;
        let size = f.metadata().map(|m| m.len()).unwrap_or(0);
        let (first, last, partial) = match range.as_deref() {
            Some(r) => match byte_range(r, size) {
                Some((a, b)) => (a, b.min(a + SLICED_PIECE_MAX - 1), true),
                None => {
                    return Err(Response::builder()
                        .status(StatusCode::RANGE_NOT_SATISFIABLE)
                        .header(header::CONTENT_RANGE, format!("bytes */{size}"))
                        .body(Body::empty())
                        .unwrap());
                }
            },
            None if size <= SLICED_PIECE_MAX => (0, size.saturating_sub(1), false),
            None => return Err(fail(StatusCode::BAD_REQUEST, "That file is big: ask for it in pieces (Range).")),
        };
        let len = if size == 0 { 0 } else { last - first + 1 };
        let mut buf = vec![0u8; len as usize];
        use std::io::Seek;
        f.seek(std::io::SeekFrom::Start(first)).and_then(|_| f.read_exact(&mut buf)).map_err(|e| fail(StatusCode::INTERNAL_SERVER_ERROR, &format!("Couldn't read the file: {e}")))?;
        let mut b = Response::builder()
            .status(if partial { StatusCode::PARTIAL_CONTENT } else { StatusCode::OK })
            .header(header::CONTENT_TYPE, "application/octet-stream")
            .header(header::ACCEPT_RANGES, "bytes")
            .header(header::CACHE_CONTROL, "no-store");
        if partial {
            b = b.header(header::CONTENT_RANGE, format!("bytes {first}-{last}/{size}"));
        }
        Ok(b.body(Body::from(buf)).unwrap())
    };
    match tokio::task::spawn_blocking(job).await {
        Ok(Ok(r)) | Ok(Err(r)) => r,
        Err(e) => fail(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
    }
}

#[derive(Deserialize)]
pub(crate) struct MediaVideoQuery {
    path: String,
    #[serde(default)]
    t: String,
    #[serde(default)]
    download: bool,
}

/// Streams an exported timelapse `.m4v` file in 64 KiB chunks with `Range` support
/// so phones and tablets can play or download large videos without loading them into memory.
pub(crate) async fn media_video_bytes(
    State(s): State<Arc<Shared>>,
    headers: HeaderMap,
    axum::extract::Query(q): axum::extract::Query<MediaVideoQuery>,
) -> Response {
    let token = bearer(&headers).or_else(|| (!q.t.is_empty()).then_some(q.t.as_str()));
    let Some(token) = token else {
        s.emit_denied(StatusCode::UNAUTHORIZED, "media_video_bytes", None, "missing_token");
        return fail(StatusCode::UNAUTHORIZED, "This device isn't paired with the Hub.");
    };
    let Some(device) = s.devices.lock().unwrap().check(token) else {
        s.emit_denied(StatusCode::UNAUTHORIZED, "media_video_bytes", None, "invalid_token");
        return fail(StatusCode::UNAUTHORIZED, "This device isn't paired with the Hub, or was removed.");
    };
    if !matches!(device.kind.as_deref(), None | Some("viewer" | "computer")) {
        s.emit_denied(StatusCode::FORBIDDEN, "media_video_bytes", Some(&device), "device_kind_not_allowed");
        return fail(StatusCode::FORBIDDEN, "That can only be done on a paired phone or tablet.");
    }
    let range = headers.get(header::RANGE).and_then(|v| v.to_str().ok()).map(String::from);
    let dispatch = s.dispatch.clone();
    let req_path = q.path.clone();
    let located = tokio::task::spawn_blocking(move || {
        dispatch("media_video_where", json!({ "path": req_path }))
    })
    .await;
    let at = match located {
        Ok(Ok(v)) => v,
        Ok(Err(e)) => return fail(StatusCode::BAD_REQUEST, &e),
        Err(e) => return fail(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
    };
    let Some(fs_path) = at.get("path").and_then(Value::as_str).map(String::from) else {
        return fail(StatusCode::NOT_FOUND, "That video isn't there.");
    };
    let filename = upload_name(
        at.get("filename")
            .and_then(Value::as_str)
            .unwrap_or("timelapse.m4v"),
    );
    let mut file = match std::fs::File::open(&fs_path) {
        Ok(f) => f,
        Err(e) => return fail(StatusCode::NOT_FOUND, &format!("Couldn't open the video: {e}")),
    };
    let size = file.metadata().map(|m| m.len()).unwrap_or(0);
    let (first, last, partial) = match range.as_deref() {
        Some(r) => match byte_range(r, size) {
            Some((a, b)) => (a, b, true),
            None => {
                return Response::builder()
                    .status(StatusCode::RANGE_NOT_SATISFIABLE)
                    .header(header::CONTENT_RANGE, format!("bytes */{size}"))
                    .body(Body::empty())
                    .unwrap();
            }
        },
        None => (0, size.saturating_sub(1), false),
    };
    let remaining = if size == 0 { 0 } else { last - first + 1 };
    let (tx, rx) = tokio::sync::mpsc::channel::<Result<Vec<u8>, std::io::Error>>(4);
    tokio::task::spawn_blocking(move || {
        use std::io::Seek;
        if first > 0 {
            if let Err(e) = file.seek(std::io::SeekFrom::Start(first)) {
                let _ = tx.blocking_send(Err(e));
                return;
            }
        }
        let mut left = remaining;
        let mut buf = vec![0u8; 64 * 1024];
        while left > 0 {
            let want = (left as usize).min(buf.len());
            match file.read(&mut buf[..want]) {
                Ok(0) => break,
                Ok(n) => {
                    left = left.saturating_sub(n as u64);
                    if tx.blocking_send(Ok(buf[..n].to_vec())).is_err() {
                        break;
                    }
                }
                Err(e) => {
                    let _ = tx.blocking_send(Err(e));
                    break;
                }
            }
        }
    });
    let disp = if q.download {
        format!("attachment; filename=\"{filename}\"")
    } else {
        format!("inline; filename=\"{filename}\"")
    };
    let mut b = Response::builder()
        .status(if partial { StatusCode::PARTIAL_CONTENT } else { StatusCode::OK })
        .header(header::CONTENT_TYPE, "video/x-m4v")
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::CONTENT_LENGTH, remaining.to_string())
        .header(header::CONTENT_DISPOSITION, disp)
        .header(header::CACHE_CONTROL, "no-store");
    if partial {
        b = b.header(header::CONTENT_RANGE, format!("bytes {first}-{last}/{size}"));
    }
    b.body(Body::from_stream(ChunkStream(rx)))
        .unwrap_or_else(|_| fail(StatusCode::INTERNAL_SERVER_ERROR, "Couldn't stream the video."))
}

/// Big enough for a kit's zip; model files are rarely near it.
const UPLOAD_MAX: usize = 1024 * 1024 * 1024;

/// `X-SpoolBook-*` headers are percent-encoded UTF-8 (names and titles aren't ASCII-only).
fn header_text(headers: &HeaderMap, name: &str) -> Option<String> {
    let raw = headers.get(name)?.to_str().ok()?.as_bytes();
    let mut out = Vec::with_capacity(raw.len());
    let mut i = 0;
    while i < raw.len() {
        if raw[i] == b'%' && i + 2 < raw.len() {
            if let Ok(b) = u8::from_str_radix(std::str::from_utf8(&raw[i + 1..i + 3]).unwrap_or(""), 16) {
                out.push(b);
                i += 3;
                continue;
            }
        }
        out.push(raw[i]);
        i += 1;
    }
    let t = String::from_utf8_lossy(&out).trim().to_string();
    (!t.is_empty()).then_some(t)
}

/// A file name that's safe to write: no folders, no control characters.
fn upload_name(name: &str) -> String {
    let base = name.rsplit(['/', '\\']).next().unwrap_or("");
    let clean: String = base.chars().filter(|c| !c.is_control() && !matches!(c, ':' | '*' | '?' | '"' | '<' | '>' | '|')).collect();
    let clean = clean.trim().trim_start_matches('.').to_string();
    if clean.is_empty() { "download".into() } else { clean.chars().take(160).collect() }
}

/// Takes a file from a joined computer and answers with its ticket.
async fn computer_file(State(s): State<Arc<Shared>>, headers: HeaderMap, body: Body) -> Response {
    let Some(token) = bearer(&headers) else {
        s.emit_denied(StatusCode::UNAUTHORIZED, "computer_file", None, "missing_token");
        return fail(StatusCode::UNAUTHORIZED, "This device isn't paired with the Hub.");
    };
    let Some(device) = s.devices.lock().unwrap().check(token) else {
        s.emit_denied(StatusCode::UNAUTHORIZED, "computer_file", None, "invalid_token");
        return fail(StatusCode::UNAUTHORIZED, "This device isn't paired with the Hub, or was removed.");
    };
    if device.kind.as_deref() != Some("computer") {
        s.emit_denied(StatusCode::FORBIDDEN, "computer_file", Some(&device), "device_kind_not_allowed");
        return fail(StatusCode::FORBIDDEN, "Only a computer connected to the Hub can send files this way.");
    }
    let name = upload_name(&header_text(&headers, "x-spoolbook-name").unwrap_or_default());
    match s.uploads.receive(&device.id, &name, body).await {
        Ok(ticket) => Json(json!({ "file": ticket })).into_response(),
        Err(e) => fail(StatusCode::BAD_REQUEST, &e),
    }
}

/// Saves the upload in a folder of its own, then hands it to the app
/// (`site_download_in`), which brings it into the Vault for Incoming review and
/// removes the folder. Only a phone or tablet paired as a full device may send one.
async fn upload(State(s): State<Arc<Shared>>, headers: HeaderMap, body: axum::body::Bytes) -> Response {
    let Some(token) = bearer(&headers) else {
        s.emit_denied(StatusCode::UNAUTHORIZED, "upload", None, "missing_token");
        return fail(StatusCode::UNAUTHORIZED, "This device isn't paired with the Hub.");
    };
    let Some(device) = s.devices.lock().unwrap().check(token) else {
        s.emit_denied(StatusCode::UNAUTHORIZED, "upload", None, "invalid_token");
        return fail(StatusCode::UNAUTHORIZED, "This device isn't paired with the Hub, or was removed.");
    };
    if device.kind.is_some() {
        s.emit_denied(StatusCode::FORBIDDEN, "upload", Some(&device), "device_kind_not_allowed");
        return fail(StatusCode::FORBIDDEN, "Only a paired phone or tablet can send models to the Vault.");
    }
    if body.is_empty() {
        return fail(StatusCode::BAD_REQUEST, "The download was empty.");
    }
    let name = upload_name(&header_text(&headers, "x-spoolbook-name").unwrap_or_default());
    let args_base = json!({
        "name": name,
        "page": header_text(&headers, "x-spoolbook-page"),
        "title": header_text(&headers, "x-spoolbook-title"),
        "site": header_text(&headers, "x-spoolbook-site"),
        "_device": { "id": device.id, "name": device.name, "kind": device.kind },
    });
    let dispatch = s.dispatch.clone();
    let job = move || -> Result<Value, String> {
        let mut id = [0u8; 8];
        getrandom::getrandom(&mut id).map_err(|e| e.to_string())?;
        let dir = std::env::temp_dir().join("spoolbook-uploads").join(id.iter().map(|b| format!("{b:02x}")).collect::<String>());
        std::fs::create_dir_all(&dir).map_err(|e| format!("Couldn't save the upload: {e}"))?;
        let path = dir.join(&name);
        if let Err(e) = std::fs::write(&path, &body) {
            let _ = std::fs::remove_dir_all(&dir);
            return Err(format!("Couldn't save the upload: {e}"));
        }
        let mut args = args_base;
        args["path"] = json!(path.to_string_lossy());
        let out = dispatch("site_download_in", args);
        // The app removes it; make sure, whatever happened.
        let _ = std::fs::remove_dir_all(&dir);
        out
    };
    match tokio::task::spawn_blocking(job).await {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => fail(StatusCode::BAD_REQUEST, &e),
        Err(e) => fail(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
    }
}

#[derive(Deserialize)]
pub(crate) struct StreamQuery {
    /// An <img> can't send headers, so the pairing token comes in the address.
    #[serde(default)]
    pub(crate) t: String,
    /// The page's own id for this stream, so it can ask later if the stream is still open.
    #[serde(default)]
    v: String,
}

/// Counts a viewer of one printer's camera, and takes it off again when the stream ends.
struct Viewer {
    shared: Arc<Shared>,
    id: String,
    /// The page's id for the stream, if it gave one.
    stream: Option<String>,
}
impl Drop for Viewer {
    fn drop(&mut self) {
        one_less(&mut self.shared.viewers.lock().unwrap(), &self.id);
        if let Some(v) = &self.stream {
            one_less(&mut self.shared.streams.lock().unwrap(), v);
        }
    }
}

fn one_less(counts: &mut std::collections::HashMap<String, usize>, key: &str) {
    if let Some(n) = counts.get_mut(key) {
        *n = n.saturating_sub(1);
        if *n == 0 {
            counts.remove(key);
        }
    }
}

/// Whether this key may watch this printer's camera.
fn may_watch(s: &Shared, id: &str, q: &StreamQuery) -> Result<(), Response> {
    let token = if q.t.is_empty() { None } else { Some(q.t.as_str()) };
    let Some(device) = token.and_then(|t| s.devices.lock().unwrap().check(t)) else {
        s.emit_denied(StatusCode::UNAUTHORIZED, "camera_stream", None, "invalid_or_missing_token");
        return Err(fail(StatusCode::UNAUTHORIZED, "This device isn't paired with the Hub."));
    };
    if device.kind.as_deref() == Some("familiar") {
        s.emit_denied(StatusCode::FORBIDDEN, "camera_stream", Some(&device), "device_kind_not_allowed");
        return Err(fail(StatusCode::FORBIDDEN, "A Familiar can only report readings."));
    }
    if device.kind.as_deref() == Some("slicer") && device.printer.as_deref() != Some(id) {
        s.emit_denied(StatusCode::FORBIDDEN, "camera_stream", Some(&device), "slicer_wrong_printer");
        return Err(fail(StatusCode::FORBIDDEN, "This slicer key belongs to another printer."));
    }
    Ok(())
}

/// Whether the stream a page opened as `v` is still running. A browser doesn't tell a page
/// when a camera stream in an `<img>` ends (the last picture just stays), so the page asks,
/// and opens a new one if this Hub was restarted or the stream ended.
pub(crate) async fn stream_open(State(s): State<Arc<Shared>>, Path(id): Path<String>, axum::extract::Query(q): axum::extract::Query<StreamQuery>) -> Response {
    if let Err(r) = may_watch(&s, &id, &q) {
        return r;
    }
    let open = s.streams.lock().unwrap().contains_key(&q.v);
    ([(header::CACHE_CONTROL, "no-store")], Json(json!({ "open": open }))).into_response()
}

/// A printer's live camera, passed straight through (no re-encoding) to a paired phone.
/// Only printers the app knows can be asked for, and only by paired devices.
pub(crate) async fn camera_stream(State(s): State<Arc<Shared>>, Path(id): Path<String>, axum::extract::Query(q): axum::extract::Query<StreamQuery>) -> Response {
    if let Err(r) = may_watch(&s, &id, &q) {
        return r;
    }
    let Some(open) = s.camera.lock().unwrap().clone() else {
        return fail(StatusCode::NOT_FOUND, "This Hub has no camera streaming.");
    };
    {
        let mut v = s.viewers.lock().unwrap();
        let n = v.entry(id.clone()).or_insert(0);
        if *n >= CAMERA_VIEWERS {
            return fail(StatusCode::TOO_MANY_REQUESTS, "Too many people are watching this camera.");
        }
        *n += 1;
    }
    let stream = Some(q.v).filter(|v| !v.is_empty() && v.len() <= 64);
    if let Some(v) = &stream {
        *s.streams.lock().unwrap().entry(v.clone()).or_insert(0) += 1;
    }
    let viewer = Viewer { shared: s.clone(), id: id.clone(), stream };
    let pid = id.clone();
    let opened = tokio::task::spawn_blocking(move || open(&pid)).await;
    let (mime, mut reader) = match opened {
        Ok(Ok(x)) => x,
        Ok(Err(e)) => return fail(StatusCode::BAD_GATEWAY, &e),
        Err(e) => return fail(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
    };
    let (tx, rx) = tokio::sync::mpsc::channel::<Result<Vec<u8>, std::io::Error>>(4);
    // A thread reads the printer's stream; when the phone goes away the send fails and it stops.
    tokio::task::spawn_blocking(move || {
        let _viewer = viewer;
        let mut buf = vec![0u8; 32 * 1024];
        loop {
            match reader.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => {
                    if tx.blocking_send(Ok(buf[..n].to_vec())).is_err() {
                        break;
                    }
                }
                Err(e) => {
                    let _ = tx.blocking_send(Err(e));
                    break;
                }
            }
        }
    });
    let body = Body::from_stream(ChunkStream(rx));
    Response::builder()
        .header(header::CONTENT_TYPE, mime)
        .header(header::CACHE_CONTROL, "no-store")
        .body(body)
        .unwrap_or_else(|_| fail(StatusCode::INTERNAL_SERVER_ERROR, "Couldn't start the stream."))
}

/// A channel as a stream (axum wants one for a streamed body).
struct ChunkStream(tokio::sync::mpsc::Receiver<Result<Vec<u8>, std::io::Error>>);
impl futures_core::Stream for ChunkStream {
    type Item = Result<Vec<u8>, std::io::Error>;
    fn poll_next(mut self: std::pin::Pin<&mut Self>, cx: &mut std::task::Context<'_>) -> std::task::Poll<Option<Self::Item>> {
        self.0.poll_recv(cx)
    }
}

async fn ca_cert(State(s): State<Arc<Shared>>) -> Response {
    ([(header::CONTENT_TYPE, "application/x-x509-ca-cert"), (header::CONTENT_DISPOSITION, "attachment; filename=\"spoolbook-ca.crt\"")], s.ca_pem.clone()).into_response()
}

async fn ca_profile(State(s): State<Arc<Shared>>) -> Response {
    match certs::mobileconfig(&s.ca_pem, &s.library_name) {
        Ok(xml) => ([(header::CONTENT_TYPE, "application/x-apple-aspen-config")], xml).into_response(),
        Err(e) => fail(StatusCode::INTERNAL_SERVER_ERROR, &e),
    }
}

/// The web app. Unknown paths (like a label link `/L/K7Q2MX`) get the page,
/// which reads the path itself.
pub(crate) async fn asset(State(s): State<Arc<Shared>>, uri: axum::http::Uri) -> Response {
    let path = uri.path().trim_start_matches('/');
    let found = if path.is_empty() || path.ends_with(".html") { None } else { (s.assets)(path) };
    // The desktop app's file lookup answers unknown paths (like /pair) with
    // index.html; every page must carry the Hub marker.
    let found = found.filter(|(_, mime)| !mime.starts_with("text/html"));
    if let Some((bytes, mime)) = found {
        let cache = if path.starts_with("assets/") { "public, max-age=31536000, immutable" } else { "no-cache" };
        return ([(header::CONTENT_TYPE, mime), (header::CACHE_CONTROL, cache.to_string())], Body::from(bytes)).into_response();
    }
    match (s.assets)("index.html") {
        Some((bytes, _)) => {
            // Tells the page it's being served by a Hub, not the desktop window.
            let html = String::from_utf8_lossy(&bytes).replacen("<head>", "<head><meta name=\"spoolbook-hub\" content=\"1\">", 1);
            ([(header::CONTENT_TYPE, "text/html; charset=utf-8".to_string()), (header::CACHE_CONTROL, "no-cache".to_string())], html).into_response()
        }
        None => fail(StatusCode::NOT_FOUND, "The app's files are missing from this build."),
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn leaves_out_virtual_and_self_assigned_networks() {
        let ip = |s: &str| s.parse::<IpAddr>().unwrap();
        assert!(real_lan("en0", &ip("192.168.1.10")));
        assert!(real_lan("Ethernet", &ip("192.168.1.20")));
        assert!(real_lan("Wi-Fi", &ip("192.168.1.21")));
        assert!(!real_lan("bridge100", &ip("192.168.73.1")));
        assert!(real_lan("bridge0", &ip("192.168.1.10")));
        assert!(!real_lan("bridge101", &ip("172.16.5.1")));
        assert!(!real_lan("vmnet8", &ip("172.16.5.1")));
        assert!(!real_lan("en11", &ip("169.254.3.4")));
        assert!(!real_lan("utun3", &ip("100.64.0.2")));
        assert!(!real_lan("vEthernet (WSL)", &ip("172.20.0.1")));
        assert!(!real_lan("VMware Network Adapter VMnet8", &ip("192.168.73.1")));
        assert!(!real_lan("docker0", &ip("172.17.0.1")));
        assert!(!real_lan("lo0", &ip("127.0.0.1")));
    }

    use super::*;

    #[test]
    fn computer_names() {
        assert_eq!(computer_hosts_of("Studio-Mac.home.lan"), (Some("studio-mac.local".into()), Some("studio-mac.home.lan".into())));
        assert_eq!(computer_hosts_of("Lundos-Mac-mini.local"), (Some("lundos-mac-mini.local".into()), None));
        assert_eq!(computer_hosts_of("pi4"), (Some("pi4.local".into()), None));
        assert_eq!(computer_hosts_of("localhost"), (None, None));
    }

    #[test]
    fn byte_ranges() {
        assert_eq!(byte_range("bytes=0-99", 1000), Some((0, 99)));
        assert_eq!(byte_range("bytes=900-", 1000), Some((900, 999)));
        assert_eq!(byte_range("bytes=-22", 1000), Some((978, 999)));
        assert_eq!(byte_range("bytes=990-5000", 1000), Some((990, 999)));
        assert_eq!(byte_range("bytes=1000-", 1000), None);
        assert_eq!(byte_range("bytes=5-1", 1000), None);
        assert_eq!(byte_range("bytes=0-1,5-6", 1000), None);
        assert_eq!(byte_range("items=0-1", 1000), None);
        assert_eq!(byte_range("bytes=0-0", 0), None);
    }

    #[tokio::test]
    async fn serves_sliced_files_in_pieces() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("bin_BL-A1.gcode.3mf");
        std::fs::write(&file, (0..=255u8).cycle().take(1000).collect::<Vec<u8>>()).unwrap();
        let at = file.to_string_lossy().into_owned();
        let ca = Ca::generate("Test").unwrap();
        let dispatch: Dispatch = Arc::new(move |cmd, args| match cmd {
            "vault_sliced_where" if args["path"] == "sliced/bin_BL-A1.gcode.3mf" => Ok(json!({ "path": at, "size": 1000 })),
            "vault_sliced_where" => Err("That isn't a sliced file.".into()),
            _ => Ok(Value::Null),
        });
        let assets: Assets = Arc::new(|_| None);
        let hub = Hub::start(Options { port: 0, data_dir: dir.path().into(), library_name: "Test".into(), library_id: "lib1".into(), address: None, other_addresses: Vec::new(), bridge_port: None }, &ca, dispatch, assets).await.unwrap();
        let s = hub.shared.clone();
        let (_, token) = s.devices.lock().unwrap().add("iPhone", None).unwrap();
        let (_, familiar) = s.devices.lock().unwrap().add("Mini", Some("familiar")).unwrap();
        let q = |path: &str| axum::extract::Query(SlicedQuery { artifact: "bin".into(), path: path.into(), work: false });
        let ask = |t: &str, range: Option<&str>| {
            let mut h = HeaderMap::new();
            h.insert(header::AUTHORIZATION, format!("Bearer {t}").parse().unwrap());
            if let Some(r) = range {
                h.insert(header::RANGE, r.parse().unwrap());
            }
            h
        };
        let r = sliced_bytes(State(s.clone()), ask(&token, Some("bytes=10-19")), q("sliced/bin_BL-A1.gcode.3mf")).await;
        assert_eq!(r.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(r.headers()[header::CONTENT_RANGE], "bytes 10-19/1000");
        let body = axum::body::to_bytes(r.into_body(), 1 << 16).await.unwrap();
        assert_eq!(body.as_ref(), &(10..20u8).collect::<Vec<u8>>()[..]);
        // The end of the file, where a zip keeps its directory.
        let r = sliced_bytes(State(s.clone()), ask(&token, Some("bytes=-4")), q("sliced/bin_BL-A1.gcode.3mf")).await;
        assert_eq!(r.headers()[header::CONTENT_RANGE], "bytes 996-999/1000");
        // Whole, when small.
        let r = sliced_bytes(State(s.clone()), ask(&token, None), q("sliced/bin_BL-A1.gcode.3mf")).await;
        assert_eq!(r.status(), StatusCode::OK);
        assert_eq!(axum::body::to_bytes(r.into_body(), 1 << 16).await.unwrap().len(), 1000);
        let r = sliced_bytes(State(s.clone()), ask(&token, Some("bytes=2000-")), q("sliced/bin_BL-A1.gcode.3mf")).await;
        assert_eq!(r.status(), StatusCode::RANGE_NOT_SATISFIABLE);
        // Only sliced files, only paired phones.
        assert_eq!(sliced_bytes(State(s.clone()), ask(&token, None), q("parts/secret.stl")).await.status(), StatusCode::BAD_REQUEST);
        assert_eq!(sliced_bytes(State(s.clone()), ask(&familiar, None), q("sliced/bin_BL-A1.gcode.3mf")).await.status(), StatusCode::FORBIDDEN);
        assert_eq!(sliced_bytes(State(s.clone()), ask("nope", None), q("sliced/bin_BL-A1.gcode.3mf")).await.status(), StatusCode::UNAUTHORIZED);
        hub.stop();
    }

    #[tokio::test]
    async fn only_joined_computers_get_vault_files() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("bin.3mf");
        let payload: Vec<u8> = (0..=255u8).cycle().take(150_000).collect();
        std::fs::write(&file, &payload).unwrap();
        let (at, folder) = (file.to_string_lossy().into_owned(), dir.path().to_string_lossy().into_owned());
        let ca = Ca::generate("Test").unwrap();
        let sent_rel = "parts/0123456789abcdef0123456789abcdef.3mf";
        let dispatch: Dispatch = Arc::new(move |cmd, args| match (cmd, args["path"].as_str()) {
            ("vault_path", Some("bin.3mf")) if args["parts_send"] == json!(true) => Ok(json!(at)),
            ("vault_path", Some(p)) if p == sent_rel && args["work"] == json!(true) && args["parts_send"] == json!(true) => Ok(json!(at)),
            ("vault_path", Some("parts")) => Ok(json!(folder)),
            ("vault_path", Some("gone.3mf")) => Ok(json!("/nowhere/gone.3mf")),
            _ => Err("That file isn't shared.".into()),
        });
        let assets: Assets = Arc::new(|_| None);
        let hub = Hub::start(Options { port: 0, data_dir: dir.path().into(), library_name: "Test".into(), library_id: "lib1".into(), address: None, other_addresses: Vec::new(), bridge_port: None }, &ca, dispatch, assets).await.unwrap();
        let s = hub.shared.clone();
        let add = |name: &str, kind: Option<&str>| s.devices.lock().unwrap().add(name, kind).unwrap().1;
        let (computer, phone, familiar) = (add("Laptop", Some("computer")), add("iPhone", None), add("Mini", Some("familiar")));
        let ask_work = |t: &str, path: &str, work: bool| {
            let mut h = HeaderMap::new();
            h.insert(header::AUTHORIZATION, format!("Bearer {t}").parse().unwrap());
            vault_file_bytes(State(s.clone()), h, axum::extract::Query(SlicedQuery { artifact: "bin".into(), path: path.into(), work }))
        };
        let ask = |t: &str, path: &str| ask_work(t, path, false);
        let r = ask(&computer, "bin.3mf").await;
        assert_eq!(r.status(), StatusCode::OK);
        assert_eq!(r.headers()[header::CONTENT_LENGTH], "150000");
        assert_eq!(axum::body::to_bytes(r.into_body(), 1 << 20).await.unwrap().as_ref(), &payload[..]);
        let r_parts = ask_work(&computer, sent_rel, true).await;
        assert_eq!(r_parts.status(), StatusCode::OK);
        assert_eq!(axum::body::to_bytes(r_parts.into_body(), 1 << 20).await.unwrap().as_ref(), &payload[..]);
        assert_eq!(ask(&computer, "../secret").await.status(), StatusCode::BAD_REQUEST);
        assert_eq!(ask(&computer, "gone.3mf").await.status(), StatusCode::NOT_FOUND);
        assert_eq!(ask(&computer, "parts").await.status(), StatusCode::NOT_FOUND);
        for t in [&phone, &familiar] {
            assert_eq!(ask(t, "bin.3mf").await.status(), StatusCode::FORBIDDEN);
            assert_eq!(ask_work(t, sent_rel, true).await.status(), StatusCode::FORBIDDEN);
        }
        assert_eq!(ask("nope", "bin.3mf").await.status(), StatusCode::UNAUTHORIZED);
        assert_eq!(ask_work("nope", sent_rel, true).await.status(), StatusCode::UNAUTHORIZED);
        hub.stop();
    }

    #[tokio::test]
    async fn serves_media_videos_streamed_and_ranged_and_guards_export_commands() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("20261222-140000-timelapse.m4v");
        let payload: Vec<u8> = (0..=255u8).cycle().take(150_000).collect();
        std::fs::write(&file, &payload).unwrap();
        let at = file.to_string_lossy().into_owned();
        let ca = Ca::generate("Test").unwrap();
        let dispatch: Dispatch = Arc::new(move |cmd, args| match cmd {
            "media_video_where" if args["path"] == "media/kobra/2026/20261222-140000-timelapse.m4v" => {
                Ok(json!({ "path": at, "size": 150_000, "filename": "20261222-140000-timelapse.m4v" }))
            }
            "media_video_where" => Err("Invalid video path.".into()),
            "media_video" => Ok(json!({ "path": args["path"], "size": 150_000 })),
            _ => Ok(Value::Null),
        });
        let assets: Assets = Arc::new(|_| None);
        let hub = Hub::start(
            Options {
                port: 0,
                data_dir: dir.path().into(),
                library_name: "Test".into(),
                library_id: "lib1".into(),
                address: None,
                other_addresses: Vec::new(),
                bridge_port: None,
            },
            &ca,
            dispatch,
            assets,
        )
        .await
        .unwrap();
        let s = hub.shared.clone();
        let (_, token) = s.devices.lock().unwrap().add("iPhone", None).unwrap();
        let (_, familiar) = s.devices.lock().unwrap().add("Mini", Some("familiar")).unwrap();
        let viewer_link = hub.add_viewer("TV").unwrap();
        let viewer_tok = viewer_link.rsplit("t=").next().unwrap().to_string();

        let mut ph = HeaderMap::new();
        ph.insert(header::AUTHORIZATION, format!("Bearer {token}").parse().unwrap());
        let mut vh = HeaderMap::new();
        vh.insert(header::AUTHORIZATION, format!("Bearer {viewer_tok}").parse().unwrap());

        // media_video and media_timelapse_live are allowed for both phone and viewer;
        // media_timelapse_control is allowed for phone (200) and denied for viewer (403);
        // export/cancel/status are for a paired phone, never a viewer; reveal stays computer-only.
        assert_eq!(call(State(s.clone()), Path("media_video".into()), ph.clone(), Some(Json(json!({"path": "media/kobra/2026/20261222-140000-timelapse.m4v"})))).await.status(), StatusCode::OK);
        assert_eq!(call(State(s.clone()), Path("media_video".into()), vh.clone(), Some(Json(json!({"path": "media/kobra/2026/20261222-140000-timelapse.m4v"})))).await.status(), StatusCode::OK);
        assert_eq!(call(State(s.clone()), Path("media_timelapse_live".into()), ph.clone(), Some(Json(json!({"printer": "kobra"})))).await.status(), StatusCode::OK);
        assert_eq!(call(State(s.clone()), Path("media_timelapse_live".into()), vh.clone(), Some(Json(json!({"printer": "kobra"})))).await.status(), StatusCode::OK);
        assert_eq!(call(State(s.clone()), Path("media_timelapse_control".into()), ph.clone(), Some(Json(json!({"printer": "kobra", "action": "start"})))).await.status(), StatusCode::OK);
        assert_eq!(call(State(s.clone()), Path("media_timelapse_control".into()), vh.clone(), Some(Json(json!({"printer": "kobra", "action": "start"})))).await.status(), StatusCode::FORBIDDEN);
        assert_eq!(call(State(s.clone()), Path("media_reveal".into()), ph.clone(), None).await.status(), StatusCode::FORBIDDEN);
        for blocked in ["media_timelapse_export", "media_export_status", "media_export_cancel", "media_reveal"] {
            if blocked != "media_reveal" {
                assert_eq!(call(State(s.clone()), Path(blocked.into()), ph.clone(), None).await.status(), StatusCode::OK, "{blocked} is for a paired phone");
            }
            assert_eq!(call(State(s.clone()), Path(blocked.into()), vh.clone(), None).await.status(), StatusCode::FORBIDDEN, "{blocked} must be blocked for viewer");
        }

        // Streamed full download via ?t= query token and download=1.
        let q = axum::extract::Query(MediaVideoQuery {
            path: "media/kobra/2026/20261222-140000-timelapse.m4v".into(),
            t: token.clone(),
            download: true,
        });
        let r = media_video_bytes(State(s.clone()), HeaderMap::new(), q).await;
        assert_eq!(r.status(), StatusCode::OK);
        assert_eq!(r.headers()[header::CONTENT_TYPE], "video/x-m4v");
        assert_eq!(r.headers()[header::ACCEPT_RANGES], "bytes");
        assert!(r.headers()[header::CONTENT_DISPOSITION].to_str().unwrap().starts_with("attachment;"));
        let body = axum::body::to_bytes(r.into_body(), 1 << 20).await.unwrap();
        assert_eq!(body.as_ref(), payload.as_slice());

        // Byte-range request.
        let mut rh = ph.clone();
        rh.insert(header::RANGE, "bytes=100-199".parse().unwrap());
        let q = axum::extract::Query(MediaVideoQuery {
            path: "media/kobra/2026/20261222-140000-timelapse.m4v".into(),
            t: String::new(),
            download: false,
        });
        let r = media_video_bytes(State(s.clone()), rh, q).await;
        assert_eq!(r.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(r.headers()[header::CONTENT_RANGE], "bytes 100-199/150000");
        let body = axum::body::to_bytes(r.into_body(), 1 << 16).await.unwrap();
        assert_eq!(body.as_ref(), &payload[100..200]);

        // Auth & role checks.
        let q_bad = axum::extract::Query(MediaVideoQuery {
            path: "media/kobra/2026/20261222-140000-timelapse.m4v".into(),
            t: familiar,
            download: false,
        });
        assert_eq!(media_video_bytes(State(s.clone()), HeaderMap::new(), q_bad).await.status(), StatusCode::FORBIDDEN);
        let q_none = axum::extract::Query(MediaVideoQuery {
            path: "media/kobra/2026/20261222-140000-timelapse.m4v".into(),
            t: String::new(),
            download: false,
        });
        assert_eq!(media_video_bytes(State(s.clone()), HeaderMap::new(), q_none).await.status(), StatusCode::UNAUTHORIZED);
        hub.stop();
    }

    #[test]
    fn slugs() {
        assert_eq!(host_slug("Lundo's Workshop"), "lundos-workshop");
        assert_eq!(host_slug("  SpoolBook Library!! "), "spoolbook-library");
        assert_eq!(host_slug("???"), "spoolbook");
    }

    #[test]
    fn tokens_are_random_letters() {
        let a = random_token(10);
        assert_eq!(a.len(), 10);
        assert_ne!(a, random_token(10));
        assert!(a.chars().all(|c| c.is_ascii_alphanumeric()));
    }

    #[tokio::test]
    async fn pairs_once_and_guards_commands() {
        let dir = tempfile::tempdir().unwrap();
        let ca = Ca::generate("Test").unwrap();
        let dispatch: Dispatch = Arc::new(|cmd, args| {
            if cmd == "familiar_report" {
                assert_eq!(args["_device"]["name"], "Wall mini");
            }
            Ok(json!({ "ran": cmd }))
        });
        // Like the desktop app's resolver: unknown paths get index.html.
        let assets: Assets = Arc::new(|p| Some(if p == "app.js" { (b"x".to_vec(), "text/javascript".into()) } else { (b"<html><head></head></html>".to_vec(), "text/html".into()) }));
        let hub = Hub::start(Options { port: 0, data_dir: dir.path().into(), library_name: "Test Shop".into(), library_id: "lib1".into(), address: Some("SpoolBook.Example.lan".into()), other_addresses: Vec::new(), bridge_port: None }, &ca, dispatch, assets)
            .await
            .unwrap();
        assert!(hub.info.pair_url.starts_with("https://spoolbook.example.lan"), "{}", hub.info.pair_url);
        let p = hub.new_pairing();
        let secret = p.url.split('#').nth(1).unwrap().split('&').next().unwrap().to_string();
        let s = hub.shared.clone();

        let r = pair(State(s.clone()), Json(PairBody { secret: secret.clone(), name: "iPhone".into(), kind: None })).await;
        assert_eq!(r.status(), StatusCode::OK);
        let body = axum::body::to_bytes(r.into_body(), 1 << 16).await.unwrap();
        let token = serde_json::from_slice::<Value>(&body).unwrap()["token"].as_str().unwrap().to_string();
        // A code works once.
        let again = pair(State(s.clone()), Json(PairBody { secret, name: "Other".into(), kind: None })).await;
        assert_eq!(again.status(), StatusCode::FORBIDDEN);

        let mut h = HeaderMap::new();
        assert_eq!(call(State(s.clone()), Path("list_records".into()), h.clone(), None).await.status(), StatusCode::UNAUTHORIZED);
        h.insert(header::AUTHORIZATION, format!("Bearer {token}").parse().unwrap());
        assert_eq!(call(State(s.clone()), Path("list_records".into()), h.clone(), None).await.status(), StatusCode::OK);
        assert_eq!(
            call(
                State(s.clone()),
                Path("save_record".into()),
                h.clone(),
                Some(Json(json!({
                    "kind": "ticket",
                    "record": {
                        "id": "phone-clog",
                        "schema": 1,
                        "title": "Hotend clog",
                        "status": "open",
                        "kind": "break_fix",
                        "companion": "bambu-a1",
                        "down": true,
                        "opened_at": "2026-12-20T20:00:00Z"
                    }
                })))
            )
            .await
            .status(),
            StatusCode::OK
        );
        assert_eq!(call(State(s.clone()), Path("set_library".into()), h.clone(), None).await.status(), StatusCode::FORBIDDEN);

        // A Familiar may only report, and the app is told which one it is.
        let p = hub.new_pairing();
        let secret = p.url.split('#').nth(1).unwrap().split('&').next().unwrap().to_string();
        let r = pair(State(s.clone()), Json(PairBody { secret, name: "Wall mini".into(), kind: Some("familiar".into()) })).await;
        let body = axum::body::to_bytes(r.into_body(), 1 << 16).await.unwrap();
        let fam = serde_json::from_slice::<Value>(&body).unwrap()["token"].as_str().unwrap().to_string();
        let mut fh = HeaderMap::new();
        fh.insert(header::AUTHORIZATION, format!("Bearer {fam}").parse().unwrap());
        assert_eq!(call(State(s.clone()), Path("list_records".into()), fh.clone(), None).await.status(), StatusCode::FORBIDDEN);
        assert_eq!(call(State(s.clone()), Path("familiar_report".into()), fh.clone(), Some(Json(json!({ "sensors": [] })))).await.status(), StatusCode::OK);
        assert_eq!(call(State(s.clone()), Path("familiar_report".into()), h.clone(), None).await.status(), StatusCode::FORBIDDEN);
        assert_eq!(hub.devices()[1].kind.as_deref(), Some("familiar"));
        hub.revoke(&hub.devices()[1].id.clone()).unwrap();

        // A joined computer sees more than a phone, but manages no more.
        let (_, joined) = s.devices.lock().unwrap().add("Office", Some("computer")).unwrap();
        let mut jh = HeaderMap::new();
        jh.insert(header::AUTHORIZATION, format!("Bearer {joined}").parse().unwrap());
        for cmd in COMPUTER_ALLOWED {
            assert!(!ALLOWED.contains(cmd), "{cmd} is listed twice");
            // Those that take a file want one that was sent first.
            let takes_file = FILE_COMMANDS.iter().any(|(c, _)| c == cmd);
            let expect = if takes_file { StatusCode::BAD_REQUEST } else { StatusCode::OK };
            let args = Some(Json(json!({ "path": "/etc/hosts", "paths": ["/etc/hosts"] })));
            assert_eq!(call(State(s.clone()), Path(cmd.to_string()), jh.clone(), args).await.status(), expect, "{cmd}");
            assert_eq!(call(State(s.clone()), Path(cmd.to_string()), h.clone(), None).await.status(), StatusCode::FORBIDDEN, "{cmd}");
        }
        for cmd in ["trash_empty", "vault_remove", "notifications_save", "set_library", "background_hub_quit", "vault_draft_discard"] {
            assert_eq!(call(State(s.clone()), Path(cmd.into()), jh.clone(), None).await.status(), StatusCode::FORBIDDEN, "{cmd}");
        }
        assert!(FILE_COMMANDS.iter().all(|(c, _)| COMPUTER_ALLOWED.contains(c) && !ALLOWED.contains(c)));
        assert_eq!(computer_file(State(s.clone()), h.clone(), Body::from("x")).await.status(), StatusCode::FORBIDDEN, "not from a phone");
        assert_eq!(computer_file(State(s.clone()), jh.clone(), Body::from("x")).await.status(), StatusCode::OK);
        let office = hub.devices().iter().find(|d| d.kind.as_deref() == Some("computer")).unwrap().id.clone();
        hub.revoke(&office).unwrap();

        // A wall screen's link carries its key after the #, and it may only watch.
        let link = hub.add_viewer("Garage TV").unwrap();
        assert!(link.starts_with(&format!("{}/#wall&t=", hub.info.pair_url)), "{link}");
        let mut vh = HeaderMap::new();
        vh.insert(header::AUTHORIZATION, format!("Bearer {}", link.rsplit("t=").next().unwrap()).parse().unwrap());
        assert_eq!(call(State(s.clone()), Path("printers_live".into()), vh.clone(), None).await.status(), StatusCode::OK);
        assert_eq!(call(State(s.clone()), Path("save_record".into()), vh.clone(), None).await.status(), StatusCode::FORBIDDEN);
        assert_eq!(call(State(s.clone()), Path("printer_light".into()), vh.clone(), None).await.status(), StatusCode::FORBIDDEN);
        // ...and never reads private notes, however the kind is sent.
        let ask = |k: Value| Some(Json(json!({ "kind": k })));
        assert_eq!(call(State(s.clone()), Path("list_records".into()), vh.clone(), ask(json!("note"))).await.status(), StatusCode::FORBIDDEN);
        assert_eq!(call(State(s.clone()), Path("list_records".into()), vh.clone(), ask(json!(["note"]))).await.status(), StatusCode::FORBIDDEN);
        assert_eq!(call(State(s.clone()), Path("list_records".into()), vh.clone(), None).await.status(), StatusCode::FORBIDDEN);
        assert_eq!(call(State(s.clone()), Path("list_records".into()), vh.clone(), ask(json!("companion"))).await.status(), StatusCode::OK);
        // Shared shopping list: viewer can read, cannot save; paired phone can save.
        assert_eq!(call(State(s.clone()), Path("list_records".into()), vh.clone(), ask(json!("shopping_item"))).await.status(), StatusCode::OK);
        assert_eq!(
            call(
                State(s.clone()),
                Path("save_record".into()),
                vh.clone(),
                Some(Json(json!({ "kind": "shopping_item", "record": { "id": "s1", "name": "PLA Black", "qty": 1 } })))
            )
            .await
            .status(),
            StatusCode::FORBIDDEN
        );
        assert_eq!(
            call(
                State(s.clone()),
                Path("save_record".into()),
                h.clone(),
                Some(Json(json!({ "kind": "shopping_item", "record": { "id": "s1", "name": "PLA Black", "qty": 1 } })))
            )
            .await
            .status(),
            StatusCode::OK
        );
        // A paired phone still can.
        assert_eq!(call(State(s.clone()), Path("list_records".into()), h.clone(), ask(json!("note"))).await.status(), StatusCode::OK);
        hub.revoke(&hub.devices()[1].id.clone()).unwrap();

        // Removing the device locks it out.
        let id = hub.devices()[0].id.clone();
        hub.revoke(&id).unwrap();
        assert_eq!(call(State(s.clone()), Path("list_records".into()), h, None).await.status(), StatusCode::UNAUTHORIZED);
        // And the list survives a restart.
        assert!(Devices::load(dir.path().join("hub-devices.json")).list().is_empty());

        for path in ["/", "/pair", "/L/K7Q2MX"] {
            let page = asset(State(s.clone()), path.parse().unwrap()).await;
            let html = axum::body::to_bytes(page.into_body(), 1 << 16).await.unwrap();
            assert!(String::from_utf8_lossy(&html).contains("spoolbook-hub"), "{path} lacks the Hub marker");
        }
        let js = asset(State(s), "/app.js".parse().unwrap()).await;
        assert_eq!(axum::body::to_bytes(js.into_body(), 1 << 16).await.unwrap().as_ref(), b"x");
        hub.stop();
    }

    /// Sends one HTTP/1.1 request to 127.0.0.1:port and returns the status and body.
    fn http(port: u16, req: Vec<u8>) -> (u16, String) {
        use std::io::Write;
        let mut c = std::net::TcpStream::connect(("127.0.0.1", port)).unwrap();
        c.write_all(&req).unwrap();
        let mut out = String::new();
        c.read_to_string(&mut out).unwrap();
        let status = out.split(' ').nth(1).and_then(|s| s.parse().ok()).unwrap_or(0);
        (status, out.split("\r\n\r\n").nth(1).unwrap_or("").to_string())
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_page_can_ask_if_its_camera_stream_is_still_open() {
        use std::io::Write;
        let dir = tempfile::tempdir().unwrap();
        let ca = Ca::generate("Test").unwrap();
        let dispatch: Dispatch = Arc::new(|_, _| Ok(json!([])));
        let assets: Assets = Arc::new(|_| None);
        let hub = Hub::start(Options { port: 0, data_dir: dir.path().into(), library_name: "Test Shop".into(), library_id: "lib1".into(), address: None, other_addresses: Vec::new(), bridge_port: Some(0) }, &ca, dispatch, assets)
            .await
            .unwrap();
        // A camera that sends whatever the test gives it, and ends when the test hangs up.
        struct Cam(std::sync::mpsc::Receiver<Vec<u8>>);
        impl std::io::Read for Cam {
            fn read(&mut self, out: &mut [u8]) -> std::io::Result<usize> {
                let Ok(b) = self.0.recv() else { return Ok(0) };
                out[..b.len()].copy_from_slice(&b);
                Ok(b.len())
            }
        }
        let (tx, rx) = std::sync::mpsc::channel::<Vec<u8>>();
        let cam = Mutex::new(Some(rx));
        hub.set_camera(Arc::new(move |_| {
            let rx = cam.lock().unwrap().take().ok_or("busy")?;
            Ok(("multipart/x-mixed-replace; boundary=frame".into(), Box::new(Cam(rx)) as Box<dyn std::io::Read + Send>))
        }));
        let port = hub.info.bridge_port.unwrap();
        let (key, _) = hub.add_slicer("desk-a1", "OrcaSlicer").unwrap();
        let get = |path: String| format!("GET {path} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n").into_bytes();
        let ask = |v: &str, k: &str, printer: &str| {
            let req = get(format!("/camera/{printer}/stream/open?t={k}&v={v}"));
            tokio::task::spawn_blocking(move || http(port, req))
        };
        assert_eq!(ask("a1", &key, "desk-a1").await.unwrap(), (200, r#"{"open":false}"#.into()));

        tx.send(b"--frame".to_vec()).unwrap();
        let req = get(format!("/camera/desk-a1/stream?t={key}&v=a1"));
        let watching = tokio::task::spawn_blocking(move || {
            let mut c = std::net::TcpStream::connect(("127.0.0.1", port)).unwrap();
            c.write_all(&req).unwrap();
            let mut first = [0u8; 16];
            c.read_exact(&mut first).unwrap();
            c
        })
        .await
        .unwrap();
        assert_eq!(ask("a1", &key, "desk-a1").await.unwrap().1, r#"{"open":true}"#);
        assert_eq!(ask("b2", &key, "desk-a1").await.unwrap().1, r#"{"open":false}"#);
        // The same rules as the stream itself.
        assert_eq!(ask("a1", "nope", "desk-a1").await.unwrap().0, 401);
        assert_eq!(ask("a1", &key, "big-one").await.unwrap().0, 403);

        // The camera ends: the page hears its stream is gone.
        drop(tx);
        let mut open = true;
        for _ in 0..50 {
            open = ask("a1", &key, "desk-a1").await.unwrap().1.contains("true");
            if !open {
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        assert!(!open);
        drop(watching);
        hub.stop();
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_slicer_sends_a_file_to_one_printer() {
        let dir = tempfile::tempdir().unwrap();
        let ca = Ca::generate("Test").unwrap();
        let seen = Arc::new(Mutex::new(Vec::<(String, Value)>::new()));
        let log = seen.clone();
        let dispatch: Dispatch = Arc::new(move |cmd, args| {
            log.lock().unwrap().push((cmd.to_string(), args));
            Ok(json!([]))
        });
        let assets: Assets = Arc::new(|_| Some((b"<html><head></head></html>".to_vec(), "text/html".into())));
        let hub = Hub::start(Options { port: 0, data_dir: dir.path().into(), library_name: "Test Shop".into(), library_id: "lib1".into(), address: None, other_addresses: Vec::new(), bridge_port: Some(0) }, &ca, dispatch, assets)
            .await
            .unwrap();
        let port = hub.info.bridge_port.unwrap();
        let (key, urls) = hub.add_slicer("desk-a1", "OrcaSlicer").unwrap();
        assert_eq!(urls[0], format!("http://127.0.0.1:{port}/p/desk-a1"));
        let get = |path: &str, key: &str| format!("GET {path} HTTP/1.1\r\nHost: x\r\nX-Api-Key: {key}\r\nConnection: close\r\n\r\n").into_bytes();
        let k = key.clone();
        let (status, body) = tokio::task::spawn_blocking(move || http(port, get("/p/desk-a1/api/version", &k))).await.unwrap();
        assert_eq!(status, 200);
        assert!(body.contains("\"text\":\"OctoPrint"), "{body}");
        // The key is for Desk A1 only, and a wrong key gets nothing.
        let k = key.clone();
        assert_eq!(tokio::task::spawn_blocking(move || http(port, get("/p/big-one/api/version", &k))).await.unwrap().0, 403);
        assert_eq!(tokio::task::spawn_blocking(move || http(port, get("/p/desk-a1/api/version", "nope"))).await.unwrap().0, 403);

        // An upload like a slicer's: print, path, plateindex, then the file.
        let b = "XyZboundary";
        let mut form = String::new();
        for (n, v) in [("print", "true"), ("path", ""), ("plateindex", "2")] {
            form += &format!("--{b}\r\nContent-Disposition: form-data; name=\"{n}\"\r\n\r\n{v}\r\n");
        }
        form += &format!("--{b}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"../Cube.gcode.3mf\"\r\nContent-Type: application/octet-stream\r\n\r\nPK-data\r\n--{b}--\r\n");
        let req = format!("POST /p/desk-a1/api/files/local HTTP/1.1\r\nHost: x\r\nX-Api-Key: {key}\r\nContent-Type: multipart/form-data; boundary={b}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{form}", form.len());
        let (status, body) = tokio::task::spawn_blocking(move || http(port, req.into_bytes())).await.unwrap();
        assert_eq!(status, 201, "{body}");
        let queue = dir.path().join("bridge/desk-a1");
        let waiting = std::fs::read_dir(&queue).unwrap().next().unwrap().unwrap().path();
        assert_eq!(std::fs::read(waiting.join("Cube.gcode.3mf")).unwrap(), b"PK-data");
        let meta: Value = serde_json::from_slice(&std::fs::read(waiting.join("job.json")).unwrap()).unwrap();
        assert_eq!((meta["print"].clone(), meta["plate"].clone(), meta["from"].clone()), (json!(true), json!(2), json!("OrcaSlicer")));
        assert!(seen.lock().unwrap().iter().any(|(c, a)| c == "printer_bridge_received" && a["id"] == "desk-a1"));

        // The printer's page can run its own printer's commands only, over plain HTTP.
        let call = |cmd: &str, body: &str, key: &str| format!("POST /api/call/{cmd} HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer {key}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).into_bytes();
        let k = key.clone();
        let ok = call("printer_queue", r#"{"id":"desk-a1"}"#, &k);
        assert_eq!(tokio::task::spawn_blocking(move || http(port, ok)).await.unwrap().0, 200);
        let other = call("printer_job", r#"{"id":"big-one","action":"stop"}"#, &k);
        assert_eq!(tokio::task::spawn_blocking(move || http(port, other)).await.unwrap().0, 403);
        let spool = call("save_record", r#"{"kind":"spool","record":{}}"#, &k);
        assert_eq!(tokio::task::spawn_blocking(move || http(port, spool)).await.unwrap().0, 403);
        // A phone's key isn't taken on plain HTTP.
        let p = hub.new_pairing();
        let secret = p.url.split('#').nth(1).unwrap().split('&').next().unwrap().to_string();
        let r = pair(State(hub.shared.clone()), Json(PairBody { secret, name: "iPhone".into(), kind: None })).await;
        let body = axum::body::to_bytes(r.into_body(), 1 << 16).await.unwrap();
        let phone = serde_json::from_slice::<Value>(&body).unwrap()["token"].as_str().unwrap().to_string();
        let req = call("printers_live", "{}", &phone);
        assert_eq!(tokio::task::spawn_blocking(move || http(port, req)).await.unwrap().0, 403);
        // A new key replaces the old one.
        hub.add_slicer("desk-a1", "OrcaSlicer").unwrap();
        assert_eq!(tokio::task::spawn_blocking(move || http(port, get("/p/desk-a1/api/version", &key))).await.unwrap().0, 403);
        hub.stop();
    }

    #[tokio::test]
    async fn a_slicer_reads_slots_and_sends_like_moonraker() {
        let dir = tempfile::tempdir().unwrap();
        let ca = Ca::generate("Test").unwrap();
        let seen = Arc::new(Mutex::new(Vec::<(String, Value)>::new()));
        let log = seen.clone();
        let dispatch: Dispatch = Arc::new(move |cmd, args| {
            log.lock().unwrap().push((cmd.to_string(), args.clone()));
            Ok(match cmd {
                "printer_lanes" => json!({ "namespace": "lane_data", "value": { "lane1": { "lane": "0", "material": "PLA", "color": "#000000" } } }),
                _ => json!([]),
            })
        });
        let assets: Assets = Arc::new(|_| None);
        let hub = Hub::start(Options { port: 0, data_dir: dir.path().into(), library_name: "Test Shop".into(), library_id: "lib1".into(), address: None, other_addresses: Vec::new(), bridge_port: Some(0) }, &ca, dispatch, assets)
            .await
            .unwrap();
        let port = hub.info.bridge_port.unwrap();
        let (key, _) = hub.add_slicer("big-one", "OrcaSlicer").unwrap();
        let get = |path: &str, key: &str| format!("GET {path} HTTP/1.1\r\nHost: x\r\nX-Api-Key: {key}\r\nConnection: close\r\n\r\n").into_bytes();
        // At the root (the key names the printer) and under the printer's path.
        for path in ["/server/info", "/p/big-one/server/info"] {
            let req = get(path, &key);
            let (status, body) = tokio::task::spawn_blocking(move || http(port, req)).await.unwrap();
            assert_eq!(status, 200, "{path}");
            assert!(body.contains("\"klippy_state\":\"ready\""), "{body}");
        }
        let req = get("/p/desk-a1/server/info", &key);
        assert_eq!(tokio::task::spawn_blocking(move || http(port, req)).await.unwrap().0, 403);
        let req = get("/server/database/item?namespace=lane_data", &key);
        let (status, body) = tokio::task::spawn_blocking(move || http(port, req)).await.unwrap();
        assert_eq!(status, 200);
        assert!(body.contains("\"lane1\""), "{body}");
        assert!(seen.lock().unwrap().iter().any(|(c, a)| c == "printer_lanes" && a["id"] == "big-one"));
        let req = get("/server/database/item?namespace=other", &key);
        assert_eq!(tokio::task::spawn_blocking(move || http(port, req)).await.unwrap().0, 404);

        // Moonraker's upload, then print/start: the job waits, marked to print.
        let b = "XyZboundary";
        let form = format!("--{b}\r\nContent-Disposition: form-data; name=\"root\"\r\n\r\ngcodes\r\n--{b}\r\nContent-Disposition: form-data; name=\"print\"\r\n\r\nfalse\r\n--{b}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"Cube.gcode\"\r\nContent-Type: application/octet-stream\r\n\r\nG28\r\n--{b}--\r\n");
        let req = format!("POST /server/files/upload HTTP/1.1\r\nHost: x\r\nX-Api-Key: {key}\r\nContent-Type: multipart/form-data; boundary={b}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{form}", form.len());
        let (status, body) = tokio::task::spawn_blocking(move || http(port, req.into_bytes())).await.unwrap();
        assert_eq!(status, 201, "{body}");
        let start = r#"{"jsonrpc":"2.0","method":"printer.print.start","params":{"filename":"Cube.gcode"},"id":7}"#;
        let req = format!("POST /printer/print/start HTTP/1.1\r\nHost: x\r\nX-Api-Key: {key}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{start}", start.len());
        let (status, body) = tokio::task::spawn_blocking(move || http(port, req.into_bytes())).await.unwrap();
        assert_eq!(status, 200, "{body}");
        let waiting = std::fs::read_dir(dir.path().join("bridge/big-one")).unwrap().next().unwrap().unwrap().path();
        let meta: Value = serde_json::from_slice(&std::fs::read(waiting.join("job.json")).unwrap()).unwrap();
        assert_eq!(meta["print"], json!(true));
        // G-code commands aren't run.
        let req = format!("POST /printer/gcode/script HTTP/1.1\r\nHost: x\r\nX-Api-Key: {key}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
        assert_eq!(tokio::task::spawn_blocking(move || http(port, req.into_bytes())).await.unwrap().0, 403);
        hub.stop();
    }

    #[tokio::test]
    async fn audit_logs_pairing_denials_and_revocation_without_tokens() {
        let dir = tempfile::tempdir().unwrap();
        let ca = Ca::generate("Test").unwrap();
        let dispatch: Dispatch = Arc::new(|_, _| Ok(Value::Null));
        let assets: Assets = Arc::new(|_| None);
        let hub = Hub::start(
            Options {
                port: 0,
                data_dir: dir.path().into(),
                library_name: "Audit Shop".into(),
                library_id: "lib-audit".into(),
                address: None,
                other_addresses: Vec::new(),
                bridge_port: None,
            },
            &ca,
            dispatch,
            assets,
        )
        .await
        .unwrap();

        let events = Arc::new(Mutex::new(Vec::<LogEvent>::new()));
        let sink = events.clone();
        hub.set_audit(Some(Arc::new(move |ev| sink.lock().unwrap().push(ev))));
        let s = hub.shared.clone();

        // 1. Rejected pairing code.
        let bad_secret = "wrong-pairing-secret-999";
        let r = pair(State(s.clone()), Json(PairBody { secret: bad_secret.into(), name: "Rogue".into(), kind: None })).await;
        assert_eq!(r.status(), StatusCode::FORBIDDEN);

        // 2. Successful pairing.
        let p = hub.new_pairing();
        let secret = p.url.split('#').nth(1).unwrap().split('&').next().unwrap().to_string();
        let r = pair(State(s.clone()), Json(PairBody { secret: secret.clone(), name: "Shop iPhone".into(), kind: None })).await;
        assert_eq!(r.status(), StatusCode::OK);
        let body = axum::body::to_bytes(r.into_body(), 1 << 16).await.unwrap();
        let token = serde_json::from_slice::<Value>(&body).unwrap()["token"].as_str().unwrap().to_string();

        // 3. Denied 401 with bad bearer token.
        let bad_token = "super-secret-bad-token-xyz";
        let mut bad_h = HeaderMap::new();
        bad_h.insert(header::AUTHORIZATION, format!("Bearer {bad_token}").parse().unwrap());
        assert_eq!(call(State(s.clone()), Path("list_records".into()), bad_h, None).await.status(), StatusCode::UNAUTHORIZED);

        // 4. Denied 403 for desktop-only command with valid paired phone token.
        let mut h = HeaderMap::new();
        h.insert(header::AUTHORIZATION, format!("Bearer {token}").parse().unwrap());
        assert_eq!(call(State(s.clone()), Path("forward_set".into()), h, None).await.status(), StatusCode::FORBIDDEN);

        // 5. Device forgotten.
        let dev_id = hub.devices()[0].id.clone();
        hub.revoke(&dev_id).unwrap();

        let log = events.lock().unwrap().clone();
        let actions: Vec<&str> = log.iter().map(|e| e.action.as_str()).collect();
        assert_eq!(actions, vec!["hub.pair_rejected", "device.paired", "hub.denied", "hub.denied", "device.forgotten"]);

        // Check 403 event carries command name and device label.
        let denied_403 = &log[3];
        assert_eq!(denied_403.category, Category::Audit);
        assert_eq!(denied_403.fields.get("command").map(String::as_str), Some("forward_set"));
        assert_eq!(denied_403.fields.get("device").map(String::as_str), Some("Shop iPhone"));
        assert_eq!(denied_403.fields.get("status").map(String::as_str), Some("403"));

        // No event anywhere may contain any token or pairing secret.
        for ev in &log {
            let serialized = serde_json::to_string(ev).unwrap();
            assert!(!serialized.contains(&token), "audit event leaked paired token: {serialized}");
            assert!(!serialized.contains(bad_token), "audit event leaked bad token: {serialized}");
            assert!(!serialized.contains(&secret), "audit event leaked pairing secret: {serialized}");
            assert!(!serialized.contains(bad_secret), "audit event leaked bad pairing secret: {serialized}");
        }
        hub.stop();
    }

    #[tokio::test]
    async fn media_download_tokens_delete_trim_and_trash_permissions() {
        let dir = tempfile::tempdir().unwrap();
        let pic = dir.path().join("20261223-100000-finished.jpg");
        let pic_bytes = b"\xff\xd8\xff\xe0test-jpeg-bytes";
        std::fs::write(&pic, pic_bytes).unwrap();
        let pic_at = pic.to_string_lossy().into_owned();
        let ca = Ca::generate("Test").unwrap();
        let dispatch: Dispatch = Arc::new(move |cmd, args| match cmd {
            "media_download_where" if args["path"] == "media/kobra/2026/20261223-100000-finished.jpg" => Ok(json!({
                "path": pic_at,
                "size": pic_bytes.len(),
                "filename": "20261223-100000-finished.jpg",
                "content_type": "image/jpeg",
            })),
            "media_download_where" => Err("Invalid media path.".into()),
            "media_delete" => Ok(json!({ "trashed": true })),
            "media_timelapse_trim" => Ok(json!({ "frames": [] })),
            _ => Ok(Value::Null),
        });
        let assets: Assets = Arc::new(|_| None);
        let hub = Hub::start(
            Options {
                port: 0,
                data_dir: dir.path().into(),
                library_name: "Test".into(),
                library_id: "lib1".into(),
                address: None,
                other_addresses: Vec::new(),
                bridge_port: Some(0),
            },
            &ca,
            dispatch,
            assets,
        )
        .await
        .unwrap();
        let s = hub.shared.clone();
        let (_, phone_tok) = s.devices.lock().unwrap().add("iPhone", None).unwrap();
        let (_, fam_tok) = s.devices.lock().unwrap().add("Mini", Some("familiar")).unwrap();
        let (slicer_tok, _) = hub.add_slicer("kobra", "OrcaSlicer").unwrap();
        let viewer_link = hub.add_viewer("Wall TV").unwrap();
        let viewer_tok = viewer_link.rsplit("t=").next().unwrap().to_string();

        let hdr = |t: &str| {
            let mut h = HeaderMap::new();
            h.insert(header::AUTHORIZATION, format!("Bearer {t}").parse().unwrap());
            h
        };
        let ph = hdr(&phone_tok);
        let vh = hdr(&viewer_tok);
        let sh = hdr(&slicer_tok);
        let fh = hdr(&fam_tok);

        // 1. Download token: paired phone succeeds and token streams exact bytes; viewer/slicer/familiar denied.
        let pic_arg = Some(Json(json!({ "path": "media/kobra/2026/20261223-100000-finished.jpg" })));
        let r = call(State(s.clone()), Path("media_download_token".into()), ph.clone(), pic_arg.clone()).await;
        assert_eq!(r.status(), StatusCode::OK);
        let body = axum::body::to_bytes(r.into_body(), 1 << 16).await.unwrap();
        let tok_json: Value = serde_json::from_slice(&body).unwrap();
        let dl_tok = tok_json["token"].as_str().unwrap().to_string();
        assert_eq!(tok_json["url"], format!("/api/media/download/{dl_tok}"));

        let dl_res = media_download_bytes(State(s.clone()), Path(dl_tok)).await;
        assert_eq!(dl_res.status(), StatusCode::OK);
        assert_eq!(dl_res.headers()[header::CONTENT_TYPE], "image/jpeg");
        assert!(dl_res.headers()[header::CONTENT_DISPOSITION].to_str().unwrap().starts_with("attachment;"));
        let dl_body = axum::body::to_bytes(dl_res.into_body(), 1 << 16).await.unwrap();
        assert_eq!(dl_body.as_ref(), pic_bytes);

        // Bad/expired token -> 404.
        assert_eq!(media_download_bytes(State(s.clone()), Path("no-such-token".into())).await.status(), StatusCode::NOT_FOUND);

        // Viewer, slicer, and familiar cannot mint download tokens.
        assert_eq!(call(State(s.clone()), Path("media_download_token".into()), vh.clone(), pic_arg.clone()).await.status(), StatusCode::FORBIDDEN);
        assert_eq!(call(State(s.clone()), Path("media_download_token".into()), sh.clone(), pic_arg.clone()).await.status(), StatusCode::FORBIDDEN);
        assert_eq!(call(State(s.clone()), Path("media_download_token".into()), fh.clone(), pic_arg.clone()).await.status(), StatusCode::FORBIDDEN);

        // 2. media_delete & media_timelapse_trim: Hub allows paired phone through to app (where setting is checked),
        //    and blocks viewer, slicer, and familiar.
        // vault_model_trash is the same: moving to Trash is for paired devices.
        for cmd in ["media_delete", "media_timelapse_trim", "vault_model_trash"] {
            assert_eq!(call(State(s.clone()), Path(cmd.into()), ph.clone(), pic_arg.clone()).await.status(), StatusCode::OK, "phone {cmd}");
            assert_eq!(call(State(s.clone()), Path(cmd.into()), vh.clone(), pic_arg.clone()).await.status(), StatusCode::FORBIDDEN, "viewer {cmd}");
            assert_eq!(call(State(s.clone()), Path(cmd.into()), sh.clone(), pic_arg.clone()).await.status(), StatusCode::FORBIDDEN, "slicer {cmd}");
            assert_eq!(call(State(s.clone()), Path(cmd.into()), fh.clone(), pic_arg.clone()).await.status(), StatusCode::FORBIDDEN, "familiar {cmd}");
        }

        // 3. Trash page commands are strictly owner-only (never allowed over Hub, even for paired phones).
        for cmd in ["trash_list", "trash_restore", "trash_delete", "trash_empty"] {
            assert_eq!(call(State(s.clone()), Path(cmd.into()), ph.clone(), None).await.status(), StatusCode::FORBIDDEN, "phone {cmd}");
            assert_eq!(call(State(s.clone()), Path(cmd.into()), vh.clone(), None).await.status(), StatusCode::FORBIDDEN, "viewer {cmd}");
            assert_eq!(call(State(s.clone()), Path(cmd.into()), sh.clone(), None).await.status(), StatusCode::FORBIDDEN, "slicer {cmd}");
            assert_eq!(call(State(s.clone()), Path(cmd.into()), fh.clone(), None).await.status(), StatusCode::FORBIDDEN, "familiar {cmd}");
        }
        hub.stop();
    }
    fn decode_pem_der(pem: &str) -> Vec<u8> {
        let b64: String = pem.lines().filter(|l| !l.starts_with("-----")).collect();
        let val = |c: u8| -> Option<u8> {
            match c {
                b'A'..=b'Z' => Some(c - b'A'),
                b'a'..=b'z' => Some(c - b'a' + 26),
                b'0'..=b'9' => Some(c - b'0' + 52),
                b'+' => Some(62),
                b'/' => Some(63),
                _ => None,
            }
        };
        let mut out = Vec::new();
        let bytes = b64.as_bytes();
        let mut i = 0;
        while i + 3 < bytes.len() {
            let a = val(bytes[i]).unwrap_or(0);
            let b = val(bytes[i + 1]).unwrap_or(0);
            out.push((a << 2) | (b >> 4));
            if bytes[i + 2] != b'=' {
                let c = val(bytes[i + 2]).unwrap_or(0);
                out.push((b << 4) | (c >> 2));
                if bytes[i + 3] != b'=' {
                    let d = val(bytes[i + 3]).unwrap_or(0);
                    out.push((c << 6) | d);
                }
            }
            i += 4;
        }
        out
    }

    #[test]
    fn validates_other_addresses() {
        assert_eq!(validate_other_address("Workshop.Tail1234.ts.net.").unwrap(), "workshop.tail1234.ts.net");
        assert_eq!(validate_other_address("  100.64.1.2  ").unwrap(), "100.64.1.2");
        assert_eq!(validate_other_address("192.0.2.50").unwrap(), "192.0.2.50");
        assert_eq!(validate_other_address("[fd7a:115c:a1e0::1]").unwrap(), "fd7a:115c:a1e0::1");
        assert_eq!(validate_other_address("spoolbook.home.arpa").unwrap(), "spoolbook.home.arpa");

        let with_https = format!("{}://workshop.tail1234.ts.net", "https");
        let with_http = format!("{}://100.64.1.2", "http");
        for bad in [
            "",
            "   ",
            with_https.as_str(),
            with_http.as_str(),
            "user@workshop.tail1234.ts.net",
            "workshop.tail1234.ts.net/path",
            "workshop.tail1234.ts.net?a=1",
            "workshop.tail1234.ts.net#frag",
            "workshop.tail1234.ts.net:8443",
            "*.tail1234.ts.net",
            "localhost",
            "sub.localhost",
            "127.0.0.1",
            "127.0.0.5",
            "::1",
            "0.0.0.0",
            "::",
            "bad host.local",
            "-leading.local",
            "trailing-.local",
            "a..b.local",
            "192.168.1.999",
        ] {
            assert!(validate_other_address(bad).is_err(), "should reject {bad:?}");
        }
    }

    #[tokio::test]
    async fn other_addresses_join_cert_sans_api_hub_and_pairing_alt() {
        let dir = tempfile::tempdir().unwrap();
        let ca = Ca::generate("Test").unwrap();
        let dispatch: Dispatch = Arc::new(|_, _| Ok(Value::Null));
        let assets: Assets = Arc::new(|_| None);
        let hub = Hub::start(
            Options {
                port: 0,
                data_dir: dir.path().into(),
                library_name: "Test Shop".into(),
                library_id: "lib1".into(),
                address: None,
                other_addresses: vec!["Workshop.Tail1234.ts.net".into(), "100.64.1.2".into()],
                bridge_port: None,
            },
            &ca,
            dispatch,
            assets,
        )
        .await
        .unwrap();
        let port = hub.info.port;
        let ts_url = format!("{}://workshop.tail1234.ts.net:{port}", "https");
        let ip_url = format!("{}://100.64.1.2:{port}", "https");

        // 1. Leaf certificate DER contains both DNS SAN and IPv4 SAN.
        let der = decode_pem_der(&hub.shared.leaf_pem);
        assert!(der.windows(b"workshop.tail1234.ts.net".len()).any(|w| w == b"workshop.tail1234.ts.net"), "DNS SAN missing");
        let ip_san = [0x87u8, 0x04, 100, 64, 1, 2];
        assert!(der.windows(ip_san.len()).any(|w| w == ip_san), "IPv4 SAN missing");

        // 2. /api/hub returns both extra URLs.
        let resp = hub_info(State(hub.shared.clone()), HeaderMap::new()).await;
        assert_eq!(resp.status(), StatusCode::OK);
        let body = axum::body::to_bytes(resp.into_body(), 1 << 16).await.unwrap();
        let v: Value = serde_json::from_slice(&body).unwrap();
        let urls: Vec<&str> = v["urls"].as_array().unwrap().iter().filter_map(Value::as_str).collect();
        assert!(urls.contains(&ts_url.as_str()), "missing ts_url in {urls:?}");
        assert!(urls.contains(&ip_url.as_str()), "missing ip_url in {urls:?}");

        // 3. Pairing link carries both in &alt=.
        let pair = hub.new_pairing();
        assert!(pair.url.contains(&format!("workshop.tail1234.ts.net:{port}")), "{}", pair.url);
        assert!(pair.url.contains(&format!("100.64.1.2:{port}")), "{}", pair.url);

        // 4. hub_set_other_addresses is desktop-only, never allowed over Hub.
        assert!(!ALLOWED.contains(&"hub_set_other_addresses"));
        hub.stop();
    }
}

#[cfg(test)]
mod upload_tests {
    use super::*;

    #[test]
    fn upload_headers_and_names() {
        let mut h = HeaderMap::new();
        h.insert("x-spoolbook-title", "Cable%20clip%20%E2%80%94%20v2".parse().unwrap());
        assert_eq!(header_text(&h, "x-spoolbook-title").as_deref(), Some("Cable clip — v2"));
        assert_eq!(header_text(&h, "x-spoolbook-name"), None);
        assert_eq!(upload_name("../../etc/passwd"), "passwd");
        assert_eq!(upload_name("..\\a:b.3mf"), "ab.3mf");
        assert_eq!(upload_name(".hidden.stl"), "hidden.stl");
        assert_eq!(upload_name(""), "download");
    }

    #[test]
    fn media_snapshot_allowed_for_paired_phone_not_viewer() {
        assert!(ALLOWED.contains(&"media_snapshot"));
        assert!(!VIEWER_ALLOWED.contains(&"media_snapshot"));
    }

    #[test]
    fn watched_folders_are_set_up_on_the_hubs_computer() {
        for cmd in ["vault_watcher_save", "vault_watcher_delete", "vault_watcher_takeover", "vault_watcher_dry"] {
            assert!(!ALLOWED.contains(&cmd) && !COMPUTER_ALLOWED.contains(&cmd) && !VIEWER_ALLOWED.contains(&cmd), "{cmd}");
        }
        assert!(!VIEWER_ALLOWED.contains(&"vault_watchers"));
        assert!(private_kind(&json!({ "kind": "watcher" })) && !private_kind(&json!({ "kind": "spool" })));
    }
}
