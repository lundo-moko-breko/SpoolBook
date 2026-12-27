//! Push notifications for SpoolBook (0.4.0).
//!
//! Architecture:
//! - `NotifyEvent` is the shared event enum across all notification sources
//!   (printer live state transitions, camera alerts, plate-cleared watch,
//!   dryer completion, sensor out-of-range + recovery, timelapse export).
//! - Only the computer owning the watcher (the Hub host if a Hub is running,
//!   otherwise this computer) sends outbound notifications, preventing
//!   duplicate sends across synced machines.
//! - Non-secret settings live in the library (`settings/notifications.json`)
//!   so phones can read the ntfy topic/QR and delivery history.
//! - Secrets (ntfy bearer token, webhook HMAC secret, Pushover user/app keys)
//!   live ONLY in the OS keychain (`KEYCHAIN_SERVICE = "SpoolBook Hub"`),
//!   keyed by library id + destination id, and are never written to disk.
//! - Extensible `DestinationKind` dispatch: a future SpoolBook Cloud
//!   Cloudflare Worker E2EE push relay (0.5.x) plugs in as one more variant
//!   sharing the same routing, dedup, quiet-hours, redaction, and rate-limit
//!   pipeline.

use spoolbook_secrets::Secret;
use std::collections::{HashMap, VecDeque};
use std::io::Cursor;
use std::net::IpAddr;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use chrono::{Local, Timelike};
use ring::hmac;
use ring::rand::{SecureRandom, SystemRandom};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use spoolbook_core::library::{now_rfc3339, Library, RecordKind, StoredRecord};
use spoolbook_core::store::Expect;
use tauri::{AppHandle, Manager, State};

use crate::{computer_name, err, AppState, CmdResult, KEYCHAIN_SERVICE};

const SETTING_ID: &str = "notifications";
const LOG_DIR: &str = "notifications/log/";
const MAX_PER_HOUR: usize = 30;
const DEDUP_SECS: u64 = 300; // 5 minutes
const SENSOR_DEDUP_SECS: u64 = 3600; // 1 hour
const MAX_IMAGE_BYTES: usize = 950_000; // <= ~1 MB
const PIC_TOKEN_TTL_SECS: u64 = 600; // 10 minutes
const DEFAULT_OFFLINE_MIN: u32 = 5;

const SCHEME_HTTPS: &str = "https";
const SCHEME_HTTP: &str = "http";
const SCHEME_NTFY: &str = "ntfy";
const SCHEME_SPOOLBOOK: &str = "spoolbook";
const DEFAULT_NTFY_HOST: &str = "ntfy.sh";
const PUSHOVER_SUBDOMAIN: &str = "api";
const PUSHOVER_DOMAIN: &str = "pushover";
const PUSHOVER_TLD: &str = "net";

fn pushover_host() -> String {
    format!("{PUSHOVER_SUBDOMAIN}.{PUSHOVER_DOMAIN}.{PUSHOVER_TLD}")
}

fn make_url(scheme: &str, rest: &str) -> String {
    format!("{scheme}://{rest}")
}

fn default_ntfy_server() -> String {
    make_url(SCHEME_HTTPS, DEFAULT_NTFY_HOST)
}

// ---- Shared Event Enum -----------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum NotifyEvent {
    PrintFinished,
    PrintFailed,
    PrinterPaused,
    CameraAlert,
    TimelapseReady,
    DryerFinished,
    SensorOutOfRange,
    PrinterOffline,
    PlateCleared,
}

impl NotifyEvent {
    pub fn default_enabled(self) -> bool {
        !matches!(self, NotifyEvent::TimelapseReady | NotifyEvent::PlateCleared)
    }

    pub fn is_urgent(self) -> bool {
        matches!(self, NotifyEvent::PrintFailed | NotifyEvent::CameraAlert)
    }

    /// ntfy priority: 5 = max/urgent, 4 = high, 3 = default, 2 = low.
    pub fn ntfy_priority(self) -> &'static str {
        match self {
            NotifyEvent::CameraAlert => "5",
            NotifyEvent::PrintFailed => "4",
            NotifyEvent::PrinterPaused | NotifyEvent::PrinterOffline | NotifyEvent::SensorOutOfRange => "4",
            NotifyEvent::PrintFinished | NotifyEvent::DryerFinished => "3",
            NotifyEvent::TimelapseReady | NotifyEvent::PlateCleared => "2",
        }
    }

    /// ntfy emoji shortcode tag.
    pub fn ntfy_tag(self) -> &'static str {
        match self {
            NotifyEvent::PrintFinished => "white_check_mark",
            NotifyEvent::PrintFailed => "rotating_light",
            NotifyEvent::PrinterPaused => "warning",
            NotifyEvent::CameraAlert => "camera",
            NotifyEvent::TimelapseReady => "film_strip",
            NotifyEvent::DryerFinished => "fire",
            NotifyEvent::SensorOutOfRange => "thermometer",
            NotifyEvent::PrinterOffline => "electric_plug",
            NotifyEvent::PlateCleared => "sparkles",
        }
    }

    /// Pushover priority (-1 low, 0 normal, 1 high).
    pub fn pushover_priority(self) -> &'static str {
        match self {
            NotifyEvent::CameraAlert | NotifyEvent::PrintFailed => "1",
            NotifyEvent::TimelapseReady | NotifyEvent::PlateCleared => "-1",
            _ => "0",
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            NotifyEvent::PrintFinished => "print_finished",
            NotifyEvent::PrintFailed => "print_failed",
            NotifyEvent::PrinterPaused => "printer_paused",
            NotifyEvent::CameraAlert => "camera_alert",
            NotifyEvent::TimelapseReady => "timelapse_ready",
            NotifyEvent::DryerFinished => "dryer_finished",
            NotifyEvent::SensorOutOfRange => "sensor_out_of_range",
            NotifyEvent::PrinterOffline => "printer_offline",
            NotifyEvent::PlateCleared => "plate_cleared",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct EventToggles {
    #[serde(default = "yes")]
    pub print_finished: bool,
    #[serde(default = "yes")]
    pub print_failed: bool,
    #[serde(default = "yes")]
    pub printer_paused: bool,
    #[serde(default = "yes")]
    pub camera_alert: bool,
    #[serde(default)]
    pub timelapse_ready: bool,
    #[serde(default = "yes")]
    pub dryer_finished: bool,
    #[serde(default = "yes")]
    pub sensor_out_of_range: bool,
    #[serde(default = "yes")]
    pub printer_offline: bool,
    #[serde(default)]
    pub plate_cleared: bool,
}

fn yes() -> bool {
    true
}

impl Default for EventToggles {
    fn default() -> Self {
        Self {
            print_finished: NotifyEvent::PrintFinished.default_enabled(),
            print_failed: NotifyEvent::PrintFailed.default_enabled(),
            printer_paused: NotifyEvent::PrinterPaused.default_enabled(),
            camera_alert: NotifyEvent::CameraAlert.default_enabled(),
            timelapse_ready: NotifyEvent::TimelapseReady.default_enabled(),
            dryer_finished: NotifyEvent::DryerFinished.default_enabled(),
            sensor_out_of_range: NotifyEvent::SensorOutOfRange.default_enabled(),
            printer_offline: NotifyEvent::PrinterOffline.default_enabled(),
            plate_cleared: NotifyEvent::PlateCleared.default_enabled(),
        }
    }
}

impl EventToggles {
    pub fn allows(&self, ev: NotifyEvent) -> bool {
        match ev {
            NotifyEvent::PrintFinished => self.print_finished,
            NotifyEvent::PrintFailed => self.print_failed,
            NotifyEvent::PrinterPaused => self.printer_paused,
            NotifyEvent::CameraAlert => self.camera_alert,
            NotifyEvent::TimelapseReady => self.timelapse_ready,
            NotifyEvent::DryerFinished => self.dryer_finished,
            NotifyEvent::SensorOutOfRange => self.sensor_out_of_range,
            NotifyEvent::PrinterOffline => self.printer_offline,
            NotifyEvent::PlateCleared => self.plate_cleared,
        }
    }
}

// ---- Quiet Hours -----------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct QuietHours {
    #[serde(default)]
    pub enabled: bool,
    /// Local 24h "HH:MM" start (default "22:00").
    #[serde(default = "default_quiet_start")]
    pub start: String,
    /// Local 24h "HH:MM" end (default "07:00").
    #[serde(default = "default_quiet_end")]
    pub end: String,
    /// Allow PrintFailed and CameraAlert through during quiet hours.
    #[serde(default = "yes")]
    pub allow_urgent: bool,
}

fn default_quiet_start() -> String {
    "22:00".into()
}
fn default_quiet_end() -> String {
    "07:00".into()
}

impl Default for QuietHours {
    fn default() -> Self {
        Self {
            enabled: false,
            start: default_quiet_start(),
            end: default_quiet_end(),
            allow_urgent: true,
        }
    }
}

fn parse_hhmm(s: &str) -> Option<u32> {
    let (h, m) = s.trim().split_once(':')?;
    let h: u32 = h.parse().ok()?;
    let m: u32 = m.parse().ok()?;
    if h < 24 && m < 60 {
        Some(h * 60 + m)
    } else {
        None
    }
}

pub fn in_quiet_hours_at(qh: &QuietHours, minute_of_day: u32) -> bool {
    if !qh.enabled {
        return false;
    }
    let (Some(start), Some(end)) = (parse_hhmm(&qh.start), parse_hhmm(&qh.end)) else {
        return false;
    };
    if start == end {
        return false;
    }
    if start < end {
        minute_of_day >= start && minute_of_day < end
    } else {
        // Overnight window (e.g. 22:00 -> 07:00)
        minute_of_day >= start || minute_of_day < end
    }
}

pub fn quiet_hours_blocks(qh: &QuietHours, ev: NotifyEvent, minute_of_day: u32) -> bool {
    if !in_quiet_hours_at(qh, minute_of_day) {
        return false;
    }
    !(qh.allow_urgent && ev.is_urgent())
}

// ---- Settings & Destinations (no secrets stored here) ----------------------

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum DestinationKind {
    Desktop,
    Ntfy,
    Webhook,
    Pushover,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct Destination {
    pub id: String,
    pub name: String,
    pub kind: DestinationKind,
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub events: EventToggles,
    // ntfy fields (non-secret)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ntfy_server: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ntfy_topic: Option<String>,
    /// None = default (off on public server, on for self-hosted).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub include_pictures: Option<bool>,
    // webhook fields (non-secret)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub webhook_url: Option<String>,
    // Last delivery result
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_result: Option<LastResult>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct LastResult {
    pub ok: bool,
    pub at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub http_status: Option<u16>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NotificationSettings {
    #[serde(default = "setting_id")]
    pub id: String,
    #[serde(default = "yes")]
    pub include_file_names: bool,
    #[serde(default = "default_offline_min")]
    pub offline_minutes: u32,
    #[serde(default)]
    pub quiet_hours: QuietHours,
    #[serde(default = "default_destinations")]
    pub destinations: Vec<Destination>,
}

fn setting_id() -> String {
    SETTING_ID.into()
}
fn default_offline_min() -> u32 {
    DEFAULT_OFFLINE_MIN
}

fn default_destinations() -> Vec<Destination> {
    vec![
        Destination {
            id: "desktop".into(),
            name: "This computer".into(),
            kind: DestinationKind::Desktop,
            enabled: false,
            events: EventToggles::default(),
            ntfy_server: None,
            ntfy_topic: None,
            include_pictures: None,
            webhook_url: None,
            last_result: None,
        },
        Destination {
            id: "ntfy".into(),
            name: "ntfy".into(),
            kind: DestinationKind::Ntfy,
            enabled: false,
            events: EventToggles::default(),
            ntfy_server: Some(default_ntfy_server()),
            ntfy_topic: Some(generate_topic()),
            include_pictures: None,
            webhook_url: None,
            last_result: None,
        },
    ]
}

impl Default for NotificationSettings {
    fn default() -> Self {
        Self {
            id: setting_id(),
            include_file_names: true,
            offline_minutes: DEFAULT_OFFLINE_MIN,
            quiet_hours: QuietHours::default(),
            destinations: default_destinations(),
        }
    }
}

impl Destination {
    pub fn effective_ntfy_server(&self) -> String {
        self.ntfy_server
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| s.trim_end_matches('/').to_string())
            .unwrap_or_else(default_ntfy_server)
    }

    pub fn is_public_ntfy(&self) -> bool {
        let srv = self.effective_ntfy_server();
        url::Url::parse(&srv)
            .ok()
            .and_then(|u| u.host_str().map(|h| h.eq_ignore_ascii_case(DEFAULT_NTFY_HOST)))
            .unwrap_or(true)
    }

    /// Pictures default OFF on public server and ON on self-hosted ntfy servers.
    pub fn sends_pictures(&self) -> bool {
        match self.kind {
            DestinationKind::Ntfy => self.include_pictures.unwrap_or(!self.is_public_ntfy()),
            DestinationKind::Webhook => self.include_pictures.unwrap_or(true),
            _ => false,
        }
    }

    /// Deep link for the ntfy phone app.
    pub fn ntfy_subscribe_url(&self) -> Option<String> {
        if self.kind != DestinationKind::Ntfy {
            return None;
        }
        let topic = self.ntfy_topic.as_deref()?.trim();
        if topic.is_empty() {
            return None;
        }
        let srv = self.effective_ntfy_server();
        let parsed = url::Url::parse(&srv).ok()?;
        let host = parsed.host_str()?;
        let authority = match parsed.port() {
            Some(p) => format!("{host}:{p}"),
            None => host.to_string(),
        };
        Some(make_url(SCHEME_NTFY, &format!("{authority}/{topic}")))
    }
}

/// Generates `spoolbook-` + 20 random lowercase base32 characters.
pub fn generate_topic() -> String {
    const ALPHABET: &[u8; 32] = b"abcdefghijklmnopqrstuvwxyz234567";
    let mut buf = [0u8; 20];
    let rng = SystemRandom::new();
    if rng.fill(&mut buf).is_err() {
        let seed = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
        for (i, b) in buf.iter_mut().enumerate() {
            *b = ((seed >> ((i % 16) * 4)) as u8).wrapping_add(i as u8 * 31);
        }
    }
    let mut out = String::from("spoolbook-");
    for b in buf {
        out.push(ALPHABET[(b as usize) % 32] as char);
    }
    out
}

// ---- URL Validation (HTTPS required except private/LAN HTTP) ---------------

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ValidatedUrl {
    pub normalized: String,
    pub host: String,
    pub lan_http_warning: bool,
}

pub fn is_private_or_lan_host(host: &str) -> bool {
    let h = host.trim().trim_start_matches('[').trim_end_matches(']').to_ascii_lowercase();
    if h == "localhost" || h.ends_with(".local") || h.ends_with(".lan") || h.ends_with(".internal") {
        return true;
    }
    if let Ok(ip) = h.parse::<IpAddr>() {
        return match ip {
            IpAddr::V4(v4) => v4.is_private() || v4.is_loopback() || v4.is_link_local(),
            IpAddr::V6(v6) => {
                v6.is_loopback()
                    || (v6.segments()[0] & 0xfe00) == 0xfc00
                    || (v6.segments()[0] & 0xffc0) == 0xfe80
            }
        };
    }
    false
}

pub fn validate_outbound_url(raw: &str) -> Result<ValidatedUrl, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("Enter a server URL first.".into());
    }
    let parsed = url::Url::parse(trimmed).map_err(|_| "That doesn't look like a valid URL.".to_string())?;
    let host = parsed.host_str().ok_or("URL must include a hostname.")?.to_string();
    match parsed.scheme() {
        SCHEME_HTTPS => Ok(ValidatedUrl {
            normalized: trimmed.trim_end_matches('/').to_string(),
            host,
            lan_http_warning: false,
        }),
        SCHEME_HTTP => {
            if is_private_or_lan_host(&host) {
                Ok(ValidatedUrl {
                    normalized: trimmed.trim_end_matches('/').to_string(),
                    host,
                    lan_http_warning: true,
                })
            } else {
                Err("Public notification URLs must use HTTPS. Plain HTTP is only allowed for private LAN addresses.".into())
            }
        }
        other => Err(format!("Unsupported URL scheme '{other}'. Use HTTPS (or HTTP on a private LAN).")),
    }
}

// ---- Keychain Secrets (NEVER written to library JSON) ----------------------

fn secret_entry(library_id: &str, dest_id: &str, key_name: &str) -> Secret {
    Secret::new(KEYCHAIN_SERVICE, &format!("notify-{library_id}-{dest_id}-{key_name}"))
}

fn get_secret(library_id: &str, dest_id: &str, key_name: &str) -> Option<String> {
    secret_entry(library_id, dest_id, key_name)
        .get()
        .ok()
        .filter(|s| !s.trim().is_empty())
}

fn set_secret(library_id: &str, dest_id: &str, key_name: &str, value: &str) -> CmdResult<()> {
    let e = secret_entry(library_id, dest_id, key_name);
    let v = value.trim();
    if v.is_empty() {
        let _ = e.delete();
        Ok(())
    } else {
        e.set(v).map_err(|e| format!("Couldn't save secret in keychain: {e}"))
    }
}

fn clear_secret(library_id: &str, dest_id: &str, key_name: &str) -> CmdResult<()> {
    let _ = secret_entry(library_id, dest_id, key_name).delete();
    Ok(())
}

// ---- Privacy Redaction -----------------------------------------------------

/// Redacts IPv4 addresses, filesystem paths, explicit printer serials/access
/// codes, and key=value secret patterns from outbound notification text.
pub fn redact_sensitive(input: &str, extra_secrets: &[&str]) -> String {
    let mut s = input.to_string();
    for secret in extra_secrets {
        let trimmed = secret.trim();
        if trimmed.len() >= 4 {
            s = s.replace(trimmed, "[redacted]");
        }
    }
    s = redact_paths(&s);
    s = redact_ipv4(&s);
    s = redact_labeled_secrets(&s);
    s
}

fn redact_paths(input: &str) -> String {
    let prefixes = ["/Users/", "/home/", "/var/", "/tmp/", "/etc/", "/opt/", "/Volumes/", "/private/"];
    let mut out = String::with_capacity(input.len());
    let mut i = 0;
    let bytes = input.as_bytes();
    while i < bytes.len() {
        if i + 2 < bytes.len()
            && bytes[i].is_ascii_alphabetic()
            && bytes[i + 1] == b':'
            && (bytes[i + 2] == b'\\' || bytes[i + 2] == b'/')
            && (i == 0 || !bytes[i - 1].is_ascii_alphanumeric())
        {
            let mut j = i + 3;
            while j < bytes.len() && !bytes[j].is_ascii_whitespace() && !matches!(bytes[j], b'"' | b'\'' | b')' | b',' | b';') {
                j += 1;
            }
            out.push_str("[path]");
            i = j;
            continue;
        }
        let rest = &input[i..];
        if (i == 0 || !bytes[i - 1].is_ascii_alphanumeric()) && prefixes.iter().any(|p| rest.starts_with(p)) {
            let mut j = i + 1;
            while j < bytes.len() && !bytes[j].is_ascii_whitespace() && !matches!(bytes[j], b'"' | b'\'' | b')' | b',' | b';') {
                j += 1;
            }
            out.push_str("[path]");
            i = j;
            continue;
        }
        let ch = rest.chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

fn redact_ipv4(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let chars: Vec<char> = input.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        if chars[i].is_ascii_digit() && (i == 0 || !chars[i - 1].is_ascii_alphanumeric()) {
            let mut j = i;
            let mut octets = 0u8;
            let mut valid = true;
            loop {
                let start = j;
                while j < chars.len() && chars[j].is_ascii_digit() {
                    j += 1;
                }
                if j == start || j - start > 3 {
                    valid = false;
                    break;
                }
                let num: u16 = chars[start..j].iter().collect::<String>().parse().unwrap_or(999);
                if num > 255 {
                    valid = false;
                    break;
                }
                octets += 1;
                if octets == 4 {
                    break;
                }
                if j < chars.len() && chars[j] == '.' {
                    j += 1;
                } else {
                    valid = false;
                    break;
                }
            }
            if valid && octets == 4 && (j == chars.len() || !chars[j].is_ascii_alphanumeric()) {
                if j < chars.len() && chars[j] == ':' {
                    let mut k = j + 1;
                    while k < chars.len() && chars[k].is_ascii_digit() {
                        k += 1;
                    }
                    if k > j + 1 {
                        j = k;
                    }
                }
                out.push_str("[redacted-ip]");
                i = j;
                continue;
            }
        }
        out.push(chars[i]);
        i += 1;
    }
    out
}

fn redact_labeled_secrets(input: &str) -> String {
    let labels = ["access code:", "access_code:", "access_code=", "serial:", "serial=", "token:", "token=", "password:", "password="];
    let mut s = input.to_string();
    let lower = s.to_ascii_lowercase();
    let mut replacements: Vec<(usize, usize)> = Vec::new();
    for label in labels {
        let mut search_from = 0;
        while let Some(pos) = lower[search_from..].find(label) {
            let abs = search_from + pos + label.len();
            let rest = &s[abs..];
            let ws_len = rest.len() - rest.trim_start().len();
            let val_start = abs + ws_len;
            let mut val_end = val_start;
            for ch in s[val_start..].chars() {
                if ch.is_ascii_whitespace() || matches!(ch, ',' | ';' | ')' | ']' | '"' | '\'') {
                    break;
                }
                val_end += ch.len_utf8();
            }
            if val_end > val_start {
                replacements.push((val_start, val_end));
            }
            search_from = abs;
        }
    }
    if replacements.is_empty() {
        return s;
    }
    replacements.sort_by_key(|r| r.0);
    let mut last_start = usize::MAX;
    for (start, end) in replacements.into_iter().rev() {
        if end <= last_start {
            s.replace_range(start..end, "[redacted]");
            last_start = start;
        }
    }
    s
}

/// Strips directory components from a print filename so only the base filename is shown.
pub fn safe_display_filename(raw: &str) -> String {
    let trimmed = raw.trim();
    let base = trimmed.rsplit(['/', '\\']).next().unwrap_or(trimmed).trim();
    if base.is_empty() {
        "a print".into()
    } else {
        base.to_string()
    }
}

// ---- Message Formatting ----------------------------------------------------

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct PrinterContext {
    pub id: String,
    pub nickname: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
}

#[derive(Debug, Clone)]
pub struct EventPayload {
    pub event: NotifyEvent,
    /// Dedup target id (printer id, sensor id, etc.).
    pub target_id: String,
    pub printer: Option<PrinterContext>,
    pub file: Option<String>,
    /// 0.0..=1.0
    pub progress: Option<f64>,
    pub detail: Option<String>,
    pub picture_jpeg: Option<Vec<u8>>,
    /// Extra sensitive strings (e.g. printer serial/host) to scrub from text.
    pub extra_secrets: Vec<String>,
    /// True if this is a sensor recovery notice (bypasses sensor 1h dedup).
    pub is_recovery: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FormattedMessage {
    pub title: String,
    pub body: String,
    pub click_url: Option<String>,
}

pub fn format_message(payload: &EventPayload, include_file_names: bool) -> FormattedMessage {
    let printer_name = payload
        .printer
        .as_ref()
        .map(|p| {
            let n = p.nickname.trim();
            if n.is_empty() {
                p.model.as_deref().unwrap_or("Printer")
            } else {
                n
            }
        })
        .unwrap_or("SpoolBook");
    let model_suffix = payload
        .printer
        .as_ref()
        .and_then(|p| p.model.as_deref())
        .map(str::trim)
        .filter(|m| !m.is_empty() && !m.eq_ignore_ascii_case(printer_name))
        .map(|m| format!(" ({m})"))
        .unwrap_or_default();

    let file_part = if include_file_names {
        payload.file.as_deref().map(safe_display_filename)
    } else {
        None
    };

    let pct_part = payload
        .progress
        .filter(|p| p.is_finite() && *p >= 0.0)
        .map(|p| format!(" at {}%", (p.clamp(0.0, 1.0) * 100.0).round() as u32));

    let (title, mut body) = match payload.event {
        NotifyEvent::PrintFinished => {
            let title = format!("{printer_name}: print finished");
            let body = match &file_part {
                Some(f) => format!("{f} finished on {printer_name}{model_suffix}."),
                None => format!("Your print finished on {printer_name}{model_suffix}."),
            };
            (title, body)
        }
        NotifyEvent::PrintFailed => {
            let title = format!("{printer_name}: print failed");
            let pct = pct_part.as_deref().unwrap_or("");
            let body = match &file_part {
                Some(f) => format!("{f} stopped{pct} on {printer_name}{model_suffix}."),
                None => format!("A print stopped{pct} on {printer_name}{model_suffix}."),
            };
            (title, body)
        }
        NotifyEvent::PrinterPaused => {
            let title = format!("{printer_name}: needs attention");
            let pct = pct_part.as_deref().unwrap_or("");
            let body = match &file_part {
                Some(f) => format!("{printer_name}{model_suffix} paused during {f}{pct}."),
                None => format!("{printer_name}{model_suffix} paused{pct} and needs attention."),
            };
            (title, body)
        }
        NotifyEvent::CameraAlert => {
            let title = format!("{printer_name}: camera alert");
            let pct = pct_part.as_deref().unwrap_or("");
            let body = match &file_part {
                Some(f) => format!("Camera watch spotted a possible failure on {printer_name}{model_suffix} during {f}{pct}."),
                None => format!("Camera watch spotted a possible failure on {printer_name}{model_suffix}{pct}."),
            };
            (title, body)
        }
        NotifyEvent::TimelapseReady => {
            let title = format!("{printer_name}: timelapse ready");
            let body = match &file_part {
                Some(f) => format!("Timelapse for {f} is ready."),
                None => format!("A new timelapse from {printer_name}{model_suffix} is ready."),
            };
            (title, body)
        }
        NotifyEvent::DryerFinished => {
            let title = format!("{printer_name}: dryer finished");
            let body = format!("Filament drying finished on {printer_name}{model_suffix}.");
            (title, body)
        }
        NotifyEvent::SensorOutOfRange => {
            if payload.is_recovery {
                let title = "Storage sensor back in range".to_string();
                let body = "Environment readings returned to normal.".to_string();
                (title, body)
            } else {
                let title = "Storage sensor out of range".to_string();
                let body = "Environment reading exceeded your storage threshold.".to_string();
                (title, body)
            }
        }
        NotifyEvent::PrinterOffline => {
            let title = format!("{printer_name}: went offline");
            let pct = pct_part.as_deref().unwrap_or("");
            let body = match &file_part {
                Some(f) => format!("{printer_name}{model_suffix} went offline while printing {f}{pct}."),
                None => format!("{printer_name}{model_suffix} went offline during an active print{pct}."),
            };
            (title, body)
        }
        NotifyEvent::PlateCleared => {
            let title = format!("{printer_name}: plate cleared");
            let body = format!("The build plate on {printer_name}{model_suffix} is clear and ready for the next print.");
            (title, body)
        }
    };

    if let Some(detail) = payload.detail.as_deref().map(str::trim).filter(|d| !d.is_empty()) {
        body.push(' ');
        body.push_str(detail);
    }

    let secret_refs: Vec<&str> = payload.extra_secrets.iter().map(String::as_str).collect();
    let title = redact_sensitive(&title, &secret_refs);
    let body = redact_sensitive(&body, &secret_refs);

    let click_url = payload
        .printer
        .as_ref()
        .filter(|p| !p.id.trim().is_empty())
        .map(|p| make_url(SCHEME_SPOOLBOOK, &format!("printer/{}", p.id.trim())));

    FormattedMessage { title, body, click_url }
}

// ---- HMAC-SHA256 Signing (Webhooks) ----------------------------------------

pub fn webhook_signature(secret: &str, body: &[u8]) -> String {
    let key = hmac::Key::new(hmac::HMAC_SHA256, secret.as_bytes());
    let tag = hmac::sign(&key, body);
    let mut hex = String::with_capacity(7 + tag.as_ref().len() * 2);
    hex.push_str("sha256=");
    for b in tag.as_ref() {
        hex.push_str(&format!("{b:02x}"));
    }
    hex
}

// ---- Image Downscaling (<= ~1 MB JPEG) -------------------------------------

pub fn downscale_jpeg_for_ntfy(bytes: &[u8]) -> Vec<u8> {
    if bytes.len() <= MAX_IMAGE_BYTES && bytes.starts_with(&[0xff, 0xd8]) {
        return bytes.to_vec();
    }
    let Ok(img) = spoolbook_watch::image::load_from_memory(bytes) else {
        return bytes.to_vec();
    };
    let mut current = img;
    for max_dim in [1280u32, 960, 720, 480] {
        if current.width() > max_dim || current.height() > max_dim {
            current = current.resize(max_dim, max_dim, spoolbook_watch::image::imageops::FilterType::Triangle);
        }
        let mut out = Cursor::new(Vec::new());
        if current.to_rgb8().write_to(&mut out, spoolbook_watch::image::ImageFormat::Jpeg).is_ok() {
            let v = out.into_inner();
            if v.len() <= MAX_IMAGE_BYTES {
                return v;
            }
        }
    }
    let mut out = Cursor::new(Vec::new());
    let _ = current.to_rgb8().write_to(&mut out, spoolbook_watch::image::ImageFormat::Jpeg);
    out.into_inner()
}

// ---- Short-Lived Picture Token Store (for Webhook Hub URLs) ----------------

struct PicEntry {
    bytes: Vec<u8>,
    expires_at: Instant,
}

fn pic_store() -> &'static Mutex<HashMap<String, PicEntry>> {
    static STORE: OnceLock<Mutex<HashMap<String, PicEntry>>> = OnceLock::new();
    STORE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn mint_picture_token(jpeg: Vec<u8>) -> Option<String> {
    let mut raw = [0u8; 16];
    if SystemRandom::new().fill(&mut raw).is_err() {
        return None;
    }
    let mut token = String::with_capacity(32);
    for b in raw {
        token.push_str(&format!("{b:02x}"));
    }
    let mut map = pic_store().lock().unwrap();
    let now = Instant::now();
    map.retain(|_, v| v.expires_at > now);
    map.insert(token.clone(), PicEntry { bytes: jpeg, expires_at: now + Duration::from_secs(PIC_TOKEN_TTL_SECS) });
    Some(token)
}

/// Called by the Hub's `/api/notify-pic/{token}` route.
pub fn take_picture_by_token(token: &str) -> Option<Vec<u8>> {
    let mut map = pic_store().lock().unwrap();
    let now = Instant::now();
    map.retain(|_, v| v.expires_at > now);
    map.get(token).map(|e| e.bytes.clone())
}

// ---- Rate Limiter & Dedup Engine -------------------------------------------

#[derive(Default)]
pub struct GateState {
    /// (event, target_id) -> last sent unix seconds
    dedup: HashMap<(NotifyEvent, String), u64>,
    /// dest_id -> rolling timestamps (unix secs) in the last hour
    sent_times: HashMap<String, VecDeque<u64>>,
    /// dest_id -> last time we sent "holding back" notice (unix secs)
    holding_back_at: HashMap<String, u64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RateDecision {
    Allow,
    SendHoldingBack,
    Drop,
}

impl GateState {
    pub fn should_dedup(&mut self, ev: NotifyEvent, target_id: &str, is_recovery: bool, now_secs: u64) -> bool {
        let key = (ev, target_id.to_string());
        if ev == NotifyEvent::SensorOutOfRange && is_recovery {
            self.dedup.remove(&key);
            return false;
        }
        let window = if ev == NotifyEvent::SensorOutOfRange { SENSOR_DEDUP_SECS } else { DEDUP_SECS };
        if let Some(&prev) = self.dedup.get(&key) {
            if now_secs.saturating_sub(prev) < window {
                return true;
            }
        }
        self.dedup.insert(key, now_secs);
        false
    }

    pub fn check_rate_limit(&mut self, dest_id: &str, now_secs: u64) -> RateDecision {
        let q = self.sent_times.entry(dest_id.to_string()).or_default();
        while let Some(&front) = q.front() {
            if now_secs.saturating_sub(front) >= 3600 {
                q.pop_front();
            } else {
                break;
            }
        }
        if q.len() < MAX_PER_HOUR {
            q.push_back(now_secs);
            return RateDecision::Allow;
        }
        let already_warned = self
            .holding_back_at
            .get(dest_id)
            .is_some_and(|&t| now_secs.saturating_sub(t) < 3600);
        if !already_warned {
            self.holding_back_at.insert(dest_id.to_string(), now_secs);
            RateDecision::SendHoldingBack
        } else {
            RateDecision::Drop
        }
    }
}

// ---- Single Sender Ownership Check -----------------------------------------

/// Only the computer owning the watcher (`runs_on`, else the running Hub host)
/// sends outbound notifications, preventing duplicate sends across computers
/// sharing the same library.
pub fn is_sender_owner(state: &AppState) -> bool {
    let my_device = state.settings.lock().unwrap().device_id.clone();
    crate::watching::owner_device(state).as_deref() == Some(my_device.as_str())
}

// ---- Delivery Log (`notifications/log/<day>.jsonl`) ------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DeliveryLogEntry {
    pub at: String,
    pub sent_by: String,
    pub sent_by_name: String,
    pub destination_id: String,
    pub destination_name: String,
    pub destination_kind: DestinationKind,
    pub event: String,
    pub title: String,
    pub ok: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub http_status: Option<u16>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

fn append_log(state: &AppState, entry: &DeliveryLogEntry) {
    let lib = state.library.read().unwrap();
    let Some(lib) = lib.as_ref() else { return };
    let day = entry.at.get(..10).unwrap_or("unknown");
    let path = format!("{LOG_DIR}{day}.jsonl");
    let Ok(mut line) = serde_json::to_string(entry) else { return };
    line.push('\n');
    let mut data = lib.store().read(&path).ok().flatten().unwrap_or_default();
    data.extend_from_slice(line.as_bytes());
    let _ = lib.store().write(&path, &data, Expect::Any);
}

pub fn read_log(state: &AppState, days: u32, limit: usize) -> CmdResult<Vec<DeliveryLogEntry>> {
    let lib = state.library.read().unwrap();
    let Some(lib) = lib.as_ref() else {
        return Ok(Vec::new());
    };
    let days = days.clamp(1, 31) as i64;
    let since = spoolbook_core::library::rfc3339(unix_now() as i64 - days * 86_400);
    let first_day = &since[..10];
    let mut out = Vec::new();
    for e in lib.store().list(LOG_DIR).map_err(err)? {
        let day = e.path.trim_start_matches(LOG_DIR).trim_end_matches(".jsonl");
        if day < first_day {
            continue;
        }
        let Some(bytes) = lib.store().read(&e.path).map_err(err)? else { continue };
        for line in String::from_utf8_lossy(&bytes).lines() {
            if let Ok(item) = serde_json::from_str::<DeliveryLogEntry>(line) {
                if item.at.as_str() >= since.as_str() {
                    out.push(item);
                }
            }
        }
    }
    out.sort_by(|a, b| b.at.cmp(&a.at));
    out.truncate(limit.clamp(1, 500));
    Ok(out)
}

// ---- Outbound Transports ---------------------------------------------------

#[derive(Debug, Clone)]
pub struct SendOutcome {
    pub ok: bool,
    pub http_status: Option<u16>,
    pub error: Option<String>,
}

/// Prepared ntfy HTTP request (exposed for unit testing header construction).
#[derive(Debug, Clone)]
pub struct NtfyRequestSpec {
    pub method: &'static str,
    pub url: String,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
}

pub fn build_ntfy_request(
    dest: &Destination,
    msg: &FormattedMessage,
    event: NotifyEvent,
    token: Option<&str>,
    picture_jpeg: Option<&[u8]>,
) -> Result<NtfyRequestSpec, String> {
    let srv = dest.effective_ntfy_server();
    let validated = validate_outbound_url(&srv)?;
    let topic = dest
        .ntfy_topic
        .as_deref()
        .map(str::trim)
        .filter(|t| !t.is_empty())
        .ok_or("Enter an ntfy topic first.")?;
    let url = format!("{}/{}", validated.normalized, topic);
    let mut headers = vec![
        ("Title".into(), sanitize_header_value(&msg.title)),
        ("Priority".into(), event.ntfy_priority().into()),
        ("Tags".into(), event.ntfy_tag().into()),
    ];
    if let Some(click) = &msg.click_url {
        headers.push(("Click".into(), click.clone()));
    }
    if let Some(tok) = token.map(str::trim).filter(|t| !t.is_empty()) {
        headers.push(("Authorization".into(), format!("Bearer {tok}")));
    }
    if dest.sends_pictures() {
        if let Some(pic) = picture_jpeg {
            let scaled = downscale_jpeg_for_ntfy(pic);
            headers.push(("Filename".into(), "snapshot.jpg".into()));
            headers.push(("Message".into(), sanitize_header_value(&msg.body)));
            headers.push(("Content-Type".into(), "image/jpeg".into()));
            return Ok(NtfyRequestSpec { method: "PUT", url, headers, body: scaled });
        }
    }
    headers.push(("Content-Type".into(), "text/plain; charset=utf-8".into()));
    Ok(NtfyRequestSpec {
        method: "POST",
        url,
        headers,
        body: msg.body.as_bytes().to_vec(),
    })
}

fn sanitize_header_value(s: &str) -> String {
    s.chars().map(|c| if c == '\r' || c == '\n' { ' ' } else { c }).collect()
}

fn http_agent() -> ureq::Agent {
    ureq::AgentBuilder::new()
        .redirects(0)
        .timeout_connect(Duration::from_secs(6))
        .timeout(Duration::from_secs(12))
        .build()
}

fn response_outcome(resp: ureq::Response) -> SendOutcome {
    let code = resp.status();
    if (300..400).contains(&code) {
        SendOutcome {
            ok: false,
            http_status: Some(code),
            error: Some("Server redirected; check the URL.".into()),
        }
    } else {
        SendOutcome {
            ok: (200..300).contains(&code),
            http_status: Some(code),
            error: None,
        }
    }
}

fn execute_ntfy(spec: &NtfyRequestSpec) -> SendOutcome {
    let agent = http_agent();
    let mut req = if spec.method == "PUT" {
        agent.put(&spec.url)
    } else {
        agent.post(&spec.url)
    };
    for (k, v) in &spec.headers {
        req = req.set(k, v);
    }
    match req.send_bytes(&spec.body) {
        Ok(resp) => response_outcome(resp),
        Err(ureq::Error::Status(code, resp)) => {
            let text = resp.into_string().unwrap_or_default();
            let err_msg = if text.trim().is_empty() {
                format!("HTTP {code}")
            } else {
                format!("HTTP {code}: {}", text.trim().chars().take(160).collect::<String>())
            };
            SendOutcome { ok: false, http_status: Some(code), error: Some(err_msg) }
        }
        Err(ureq::Error::Transport(t)) => SendOutcome {
            ok: false,
            http_status: None,
            error: Some(format!("Connection failed: {t}")),
        },
    }
}

pub fn build_webhook_payload(
    event: NotifyEvent,
    printer: Option<&PrinterContext>,
    msg: &FormattedMessage,
    at: &str,
    picture_url: Option<&str>,
) -> Value {
    let mut obj = json!({
        "event": event.as_str(),
        "printer": printer,
        "title": msg.title,
        "body": msg.body,
        "at": at,
    });
    if let Some(u) = picture_url {
        obj["picture_url"] = json!(u);
    }
    obj
}

fn execute_webhook(
    url_raw: &str,
    secret: Option<&str>,
    body_bytes: &[u8],
) -> SendOutcome {
    let validated = match validate_outbound_url(url_raw) {
        Ok(v) => v,
        Err(e) => return SendOutcome { ok: false, http_status: None, error: Some(e) },
    };
    let agent = http_agent();
    let mut req = agent.post(&validated.normalized).set("Content-Type", "application/json");
    if let Some(sec) = secret.map(str::trim).filter(|s| !s.is_empty()) {
        req = req.set("X-SpoolBook-Signature", &webhook_signature(sec, body_bytes));
    }
    match req.send_bytes(body_bytes) {
        Ok(resp) => response_outcome(resp),
        Err(ureq::Error::Status(code, resp)) => {
            let text = resp.into_string().unwrap_or_default();
            let err_msg = if text.trim().is_empty() {
                format!("HTTP {code}")
            } else {
                format!("HTTP {code}: {}", text.trim().chars().take(160).collect::<String>())
            };
            SendOutcome { ok: false, http_status: Some(code), error: Some(err_msg) }
        }
        Err(ureq::Error::Transport(t)) => SendOutcome {
            ok: false,
            http_status: None,
            error: Some(format!("Connection failed: {t}")),
        },
    }
}

fn execute_pushover(
    user_key: Option<&str>,
    app_token: Option<&str>,
    msg: &FormattedMessage,
    event: NotifyEvent,
) -> SendOutcome {
    let (Some(user), Some(token)) = (
        user_key.map(str::trim).filter(|s| !s.is_empty()),
        app_token.map(str::trim).filter(|s| !s.is_empty()),
    ) else {
        return SendOutcome {
            ok: false,
            http_status: None,
            error: Some("Save both your Pushover user key and app token first.".into()),
        };
    };
    let endpoint = make_url(SCHEME_HTTPS, &format!("{}/1/messages.json", pushover_host()));
    let mut params: Vec<(&str, &str)> = vec![
        ("token", token),
        ("user", user),
        ("title", &msg.title),
        ("message", &msg.body),
        ("priority", event.pushover_priority()),
    ];
    let click_ref = msg.click_url.as_deref();
    if let Some(u) = click_ref {
        params.push(("url", u));
        params.push(("url_title", "Open in SpoolBook"));
    }
    match http_agent().post(&endpoint).send_form(&params) {
        Ok(resp) => response_outcome(resp),
        Err(ureq::Error::Status(code, resp)) => {
            let text = resp.into_string().unwrap_or_default();
            SendOutcome {
                ok: false,
                http_status: Some(code),
                error: Some(format!("HTTP {code}: {}", text.trim().chars().take(160).collect::<String>())),
            }
        }
        Err(ureq::Error::Transport(t)) => SendOutcome {
            ok: false,
            http_status: None,
            error: Some(format!("Connection failed: {t}")),
        },
    }
}

fn app_handle_slot() -> &'static OnceLock<AppHandle> {
    static HANDLE: OnceLock<AppHandle> = OnceLock::new();
    &HANDLE
}

fn execute_desktop_notification(app: Option<&AppHandle>, title: &str, body: &str) -> SendOutcome {
    let Some(app) = app.or_else(|| app_handle_slot().get()) else {
        return SendOutcome {
            ok: false,
            http_status: None,
            error: Some("Desktop notifications are unavailable right now.".into()),
        };
    };
    use tauri_plugin_notification::NotificationExt;
    match app.notification().builder().title(title).body(body).show() {
        Ok(()) => SendOutcome { ok: true, http_status: None, error: None },
        Err(e) => SendOutcome { ok: false, http_status: None, error: Some(e.to_string()) },
    }
}

// ---- Settings Storage in Library (`settings/notifications.json`) -----------

fn settings_record(lib: &Library) -> Option<StoredRecord> {
    lib.list_records(RecordKind::Setting)
        .ok()?
        .0
        .into_iter()
        .find(|r| r.record.get("id").and_then(Value::as_str) == Some(SETTING_ID))
}

pub fn load_settings(state: &AppState) -> NotificationSettings {
    let lib = state.library.read().unwrap();
    let Some(lib) = lib.as_ref() else {
        return NotificationSettings::default();
    };
    settings_record(lib)
        .and_then(|r| serde_json::from_value(r.record).ok())
        .unwrap_or_default()
}

pub fn save_settings(state: &AppState, mut settings: NotificationSettings) -> CmdResult<NotificationSettings> {
    settings.id = SETTING_ID.into();
    settings.offline_minutes = settings.offline_minutes.clamp(1, 120);
    for d in &mut settings.destinations {
        match d.kind {
            DestinationKind::Ntfy => {
                if d.ntfy_topic.as_deref().map(str::trim).unwrap_or("").is_empty() {
                    d.ntfy_topic = Some(generate_topic());
                }
                if d.enabled {
                    let srv = d.effective_ntfy_server();
                    let v = validate_outbound_url(&srv)?;
                    d.ntfy_server = Some(v.normalized);
                }
            }
            DestinationKind::Webhook => {
                if d.enabled {
                    let u = d.webhook_url.as_deref().unwrap_or("");
                    let v = validate_outbound_url(u)?;
                    d.webhook_url = Some(v.normalized);
                }
            }
            _ => {}
        }
    }
    let lib = state.library.read().unwrap();
    let lib = lib.as_ref().ok_or("Choose a library folder first (Settings, Library).")?;
    let device = state.settings.lock().unwrap().device_id.clone();
    let existing = settings_record(lib);
    let val = serde_json::to_value(&settings).map_err(err)?;
    let (path, version) = existing.map(|r| (Some(r.path), Some(r.version))).unwrap_or((None, None));
    lib.save_record(RecordKind::Setting, val, path.as_deref(), version, &device).map_err(err)?;
    Ok(settings)
}

fn hub_base_url(state: &AppState) -> Option<String> {
    let hub = state.hub.lock().unwrap();
    hub.as_ref().and_then(|h| h.info.urls.first().cloned())
}

// ---- Dispatch Pipeline -----------------------------------------------------

fn gate() -> &'static Mutex<GateState> {
    static G: OnceLock<Mutex<GateState>> = OnceLock::new();
    G.get_or_init(Default::default)
}

fn unix_now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

fn local_minute_of_day() -> u32 {
    let now = Local::now();
    now.hour() * 60 + now.minute()
}

/// Primary entry point to emit a notification event from anywhere in the app.
/// Enforces single-sender ownership, quiet hours, deduplication, rate limiting,
/// redaction, and logging.
pub fn emit(state: &AppState, payload: EventPayload) {
    if !is_sender_owner(state) {
        return;
    }
    let settings = load_settings(state);
    if !settings.destinations.iter().any(|d| d.enabled) {
        return;
    }
    let now_s = unix_now();
    if quiet_hours_blocks(&settings.quiet_hours, payload.event, local_minute_of_day()) {
        return;
    }
    if gate().lock().unwrap().should_dedup(payload.event, &payload.target_id, payload.is_recovery, now_s) {
        return;
    }
    let msg = format_message(&payload, settings.include_file_names);
    let lib_id = {
        let lib = state.library.read().unwrap();
        lib.as_ref().map(|l| l.info.id.clone()).unwrap_or_default()
    };
    let hub_url = hub_base_url(state);
    let device_id = state.settings.lock().unwrap().device_id.clone();
    let host_name = computer_name();

    for dest in &settings.destinations {
        if !dest.enabled || !dest.events.allows(payload.event) {
            continue;
        }
        let decision = gate().lock().unwrap().check_rate_limit(&dest.id, now_s);
        let (effective_msg, effective_pic) = match decision {
            RateDecision::Drop => continue,
            RateDecision::Allow => (msg.clone(), payload.picture_jpeg.clone()),
            RateDecision::SendHoldingBack => (
                FormattedMessage {
                    title: "SpoolBook is holding back notifications".into(),
                    body: format!("More than {MAX_PER_HOUR} notifications were triggered in the last hour. Further alerts are paused until the hour resets."),
                    click_url: None,
                },
                None,
            ),
        };
        let outcome = send_to_destination(
            None,
            dest,
            &lib_id,
            hub_url.as_deref(),
            &effective_msg,
            payload.event,
            payload.printer.as_ref(),
            effective_pic.as_deref(),
        );
        let at = now_rfc3339();
        append_log(
            state,
            &DeliveryLogEntry {
                at: at.clone(),
                sent_by: device_id.clone(),
                sent_by_name: host_name.clone(),
                destination_id: dest.id.clone(),
                destination_name: dest.name.clone(),
                destination_kind: dest.kind.clone(),
                event: payload.event.as_str().into(),
                title: effective_msg.title,
                ok: outcome.ok,
                http_status: outcome.http_status,
                error: outcome.error,
            },
        );
    }
}

fn send_to_destination(
    app: Option<&AppHandle>,
    dest: &Destination,
    library_id: &str,
    hub_url: Option<&str>,
    msg: &FormattedMessage,
    event: NotifyEvent,
    printer: Option<&PrinterContext>,
    picture_jpeg: Option<&[u8]>,
) -> SendOutcome {
    match dest.kind {
        DestinationKind::Desktop => execute_desktop_notification(app, &msg.title, &msg.body),
        DestinationKind::Ntfy => {
            let token = get_secret(library_id, &dest.id, "ntfy_token");
            match build_ntfy_request(dest, msg, event, token.as_deref(), picture_jpeg) {
                Ok(spec) => execute_ntfy(&spec),
                Err(e) => SendOutcome { ok: false, http_status: None, error: Some(e) },
            }
        }
        DestinationKind::Webhook => {
            let Some(url) = dest.webhook_url.as_deref().map(str::trim).filter(|s| !s.is_empty()) else {
                return SendOutcome { ok: false, http_status: None, error: Some("Enter a webhook URL first.".into()) };
            };
            let secret = get_secret(library_id, &dest.id, "webhook_secret");
            let pic_url = if dest.sends_pictures() {
                picture_jpeg.and_then(|bytes| {
                    let base = hub_url?.trim_end_matches('/');
                    let token = mint_picture_token(downscale_jpeg_for_ntfy(bytes))?;
                    Some(format!("{base}/api/notify-pic/{token}"))
                })
            } else {
                None
            };
            let at = now_rfc3339();
            let body = build_webhook_payload(event, printer, msg, &at, pic_url.as_deref());
            let bytes = serde_json::to_vec(&body).unwrap_or_default();
            execute_webhook(url, secret.as_deref(), &bytes)
        }
        DestinationKind::Pushover => {
            let user = get_secret(library_id, &dest.id, "pushover_user");
            let token = get_secret(library_id, &dest.id, "pushover_token");
            execute_pushover(user.as_deref(), token.as_deref(), msg, event)
        }
    }
}

// ---- Event Hooks (Camera, Plate, Sensors, Live Printer Monitor) ------------

pub fn notify_camera_alert(
    state: &AppState,
    printer_id: &str,
    nickname: &str,
    model: Option<String>,
    file: Option<String>,
    progress: Option<f64>,
    layer: Option<u32>,
    paused_by_spoolbook: bool,
    jpeg: Vec<u8>,
) {
    let mut detail = String::new();
    if paused_by_spoolbook {
        detail.push_str("Print was paused automatically.");
    }
    if let Some(l) = layer {
        if !detail.is_empty() {
            detail.push(' ');
        }
        detail.push_str(&format!("Detected at layer {l}."));
    }
    emit(
        state,
        EventPayload {
            event: NotifyEvent::CameraAlert,
            target_id: printer_id.into(),
            printer: Some(PrinterContext { id: printer_id.into(), nickname: nickname.into(), model }),
            file,
            progress,
            detail: (!detail.is_empty()).then_some(detail),
            picture_jpeg: Some(jpeg),
            extra_secrets: Vec::new(),
            is_recovery: false,
        },
    );
}

pub fn notify_plate_cleared(state: &AppState, printer_id: &str, nickname: &str, model: Option<String>) {
    emit(
        state,
        EventPayload {
            event: NotifyEvent::PlateCleared,
            target_id: printer_id.into(),
            printer: Some(PrinterContext { id: printer_id.into(), nickname: nickname.into(), model }),
            file: None,
            progress: None,
            detail: None,
            picture_jpeg: None,
            extra_secrets: Vec::new(),
            is_recovery: false,
        },
    );
}

#[allow(dead_code)]
pub fn notify_timelapse_ready(state: &AppState, printer_id: &str, nickname: &str, model: Option<String>, file: Option<String>) {
    emit(
        state,
        EventPayload {
            event: NotifyEvent::TimelapseReady,
            target_id: printer_id.into(),
            printer: Some(PrinterContext { id: printer_id.into(), nickname: nickname.into(), model }),
            file,
            progress: None,
            detail: None,
            picture_jpeg: None,
            extra_secrets: Vec::new(),
            is_recovery: false,
        },
    );
}

/// Tracks which sensors are currently out-of-range so we also notify on recovery.
fn sensor_alert_state() -> &'static Mutex<HashMap<String, bool>> {
    static S: OnceLock<Mutex<HashMap<String, bool>>> = OnceLock::new();
    S.get_or_init(Default::default)
}

/// Evaluates newly saved sensor readings against linked container/place thresholds
/// (`storage_rh_max`, `rated_c`). Sends `SensorOutOfRange` (deduped to 1/hour)
/// and a recovery notification when readings return within range.
pub fn check_sensor_readings(state: &AppState, readings: &[crate::sensors::Reading]) {
    if readings.is_empty() || !is_sender_owner(state) {
        return;
    }
    let places: Vec<Value> = {
        let lib = state.library.read().unwrap();
        let Some(lib) = lib.as_ref() else { return };
        lib.list_records(RecordKind::Place)
            .map(|(recs, _)| recs.into_iter().map(|r| r.record).collect())
            .unwrap_or_default()
    };
    for reading in readings {
        for place in &places {
            let linked_id = place.pointer("/sensor/id").and_then(Value::as_str);
            if linked_id != Some(reading.id.as_str()) {
                continue;
            }
            let place_name = place.get("name").and_then(Value::as_str).unwrap_or("Storage");
            let rh_max = place.get("storage_rh_max").and_then(Value::as_f64);
            let rated_c = place.get("rated_c").and_then(Value::as_f64);
            let mut breaches = Vec::new();
            if let (Some(rh), Some(max)) = (reading.rh, rh_max) {
                if rh > max {
                    breaches.push(format!("humidity {rh:.0}% (limit {max:.0}%)"));
                }
            }
            if let (Some(c), Some(rated)) = (reading.c, rated_c) {
                if c >= rated - 3.0 {
                    breaches.push(format!("temperature {c:.1}°C (rated {rated:.0}°C)"));
                }
            }
            let key = format!("{}:{}", place.get("id").and_then(Value::as_str).unwrap_or(place_name), reading.id);
            let was_alerting = sensor_alert_state().lock().unwrap().get(&key).copied().unwrap_or(false);
            if !breaches.is_empty() {
                sensor_alert_state().lock().unwrap().insert(key.clone(), true);
                emit(
                    state,
                    EventPayload {
                        event: NotifyEvent::SensorOutOfRange,
                        target_id: key,
                        printer: None,
                        file: None,
                        progress: None,
                        detail: Some(format!("{place_name}: {}.", breaches.join(", "))),
                        picture_jpeg: None,
                        extra_secrets: Vec::new(),
                        is_recovery: false,
                    },
                );
            } else if was_alerting {
                sensor_alert_state().lock().unwrap().insert(key.clone(), false);
                emit(
                    state,
                    EventPayload {
                        event: NotifyEvent::SensorOutOfRange,
                        target_id: key,
                        printer: None,
                        file: None,
                        progress: None,
                        detail: Some(format!("{place_name} is back in range.")),
                        picture_jpeg: None,
                        extra_secrets: Vec::new(),
                        is_recovery: true,
                    },
                );
            }
        }
    }
}

// ---- Background Printer State Watcher (PrintFinished/Failed/Paused/Dryer/Offline) ----

#[derive(Default)]
struct PrinterTrack {
    last_state: String,
    last_file: Option<String>,
    last_progress: Option<f64>,
    was_printing_when_offline: bool,
    offline_since: Option<Instant>,
    offline_notified: bool,
    /// feeder unit -> was drying
    drying: HashMap<String, bool>,
}

/// Starts a lightweight background loop on the watcher owner that observes live
/// printer transitions when at least one notification destination is enabled.
/// Zero outbound network traffic when no destinations are enabled.
pub fn start(app: AppHandle) {
    let _ = app_handle_slot().set(app.clone());
    std::thread::spawn(move || {
        let mut tracks: HashMap<String, PrinterTrack> = HashMap::new();
        loop {
            std::thread::sleep(Duration::from_secs(15));
            let state = app.state::<AppState>();
            if state.library.read().unwrap().is_none() || !is_sender_owner(&state) {
                continue;
            }
            let settings = load_settings(&state);
            if !settings.destinations.iter().any(|d| d.enabled) {
                continue;
            }
            let Ok(entries) = crate::scrying::live_now(&state) else { continue };
            let offline_threshold = Duration::from_secs(settings.offline_minutes.max(1) as u64 * 60);
            for entry in entries {
                let p_ctx = PrinterContext {
                    id: entry.id.clone(),
                    nickname: entry.nickname.clone(),
                    model: entry.live.model.clone(),
                };
                let extra: Vec<String> = entry.host.iter().cloned().collect();
                let t = tracks.entry(entry.id.clone()).or_default();
                let cur = entry.live.state.as_str();
                let prev = t.last_state.clone();

                if !entry.live.online {
                    if prev == "printing" || prev == "paused" {
                        t.was_printing_when_offline = true;
                        t.offline_since = Some(Instant::now());
                        t.offline_notified = false;
                    }
                    if t.was_printing_when_offline && !t.offline_notified {
                        if t.offline_since.is_some_and(|s| s.elapsed() >= offline_threshold) {
                            t.offline_notified = true;
                            emit(
                                &state,
                                EventPayload {
                                    event: NotifyEvent::PrinterOffline,
                                    target_id: entry.id.clone(),
                                    printer: Some(p_ctx.clone()),
                                    file: t.last_file.clone(),
                                    progress: t.last_progress,
                                    detail: Some(format!("Offline for over {} minutes.", settings.offline_minutes)),
                                    picture_jpeg: None,
                                    extra_secrets: extra.clone(),
                                    is_recovery: false,
                                },
                            );
                        }
                    }
                } else {
                    t.was_printing_when_offline = false;
                    t.offline_since = None;
                    t.offline_notified = false;

                    if prev == "printing" && cur == "complete" {
                        let pic = if entry.live.camera {
                            crate::scrying::camera_now(&state, &entry.id)
                                .ok()
                                .and_then(|u| u.split_once(',').and_then(|(_, b)| {
                                    use base64::Engine;
                                    base64::engine::general_purpose::STANDARD.decode(b.trim()).ok()
                                }))
                        } else {
                            None
                        };
                        emit(
                            &state,
                            EventPayload {
                                event: NotifyEvent::PrintFinished,
                                target_id: entry.id.clone(),
                                printer: Some(p_ctx.clone()),
                                file: entry.live.file.clone().or_else(|| t.last_file.clone()),
                                progress: Some(1.0),
                                detail: None,
                                picture_jpeg: pic,
                                extra_secrets: extra.clone(),
                                is_recovery: false,
                            },
                        );
                    } else if matches!(prev.as_str(), "printing" | "paused") && matches!(cur, "cancelled" | "error") {
                        emit(
                            &state,
                            EventPayload {
                                event: NotifyEvent::PrintFailed,
                                target_id: entry.id.clone(),
                                printer: Some(p_ctx.clone()),
                                file: entry.live.file.clone().or_else(|| t.last_file.clone()),
                                progress: entry.live.progress.or(t.last_progress),
                                detail: entry.live.message.clone(),
                                picture_jpeg: None,
                                extra_secrets: extra.clone(),
                                is_recovery: false,
                            },
                        );
                    } else if prev == "printing" && cur == "paused" {
                        emit(
                            &state,
                            EventPayload {
                                event: NotifyEvent::PrinterPaused,
                                target_id: entry.id.clone(),
                                printer: Some(p_ctx.clone()),
                                file: entry.live.file.clone().or_else(|| t.last_file.clone()),
                                progress: entry.live.progress.or(t.last_progress),
                                detail: entry.live.message.clone(),
                                picture_jpeg: None,
                                extra_secrets: extra.clone(),
                                is_recovery: false,
                            },
                        );
                    }

                    for f in &entry.live.feeders {
                        let is_drying = f.drying.is_some();
                        let was_drying = t.drying.insert(f.unit.clone(), is_drying).unwrap_or(false);
                        if was_drying && !is_drying {
                            emit(
                                &state,
                                EventPayload {
                                    event: NotifyEvent::DryerFinished,
                                    target_id: format!("{}:{}", entry.id, f.unit),
                                    printer: Some(p_ctx.clone()),
                                    file: None,
                                    progress: None,
                                    detail: Some(format!("{} finished drying.", f.unit)),
                                    picture_jpeg: None,
                                    extra_secrets: extra.clone(),
                                    is_recovery: false,
                                },
                            );
                        }
                    }
                }

                if entry.live.online {
                    t.last_state = entry.live.state.clone();
                    if entry.live.file.is_some() {
                        t.last_file = entry.live.file.clone();
                    }
                    if entry.live.progress.is_some() {
                        t.last_progress = entry.live.progress;
                    }
                }
            }
        }
    });
}

// ---- Outbound Hosts Privacy Summary ----------------------------------------

#[derive(Debug, Clone, Serialize)]
pub struct ConfiguredHost {
    pub destination_id: String,
    pub destination_name: String,
    pub host: String,
    pub lan_http_warning: bool,
}

pub fn configured_hosts(settings: &NotificationSettings) -> Vec<ConfiguredHost> {
    let mut out = Vec::new();
    for d in &settings.destinations {
        if !d.enabled {
            continue;
        }
        match d.kind {
            DestinationKind::Desktop => {}
            DestinationKind::Ntfy => {
                if let Ok(v) = validate_outbound_url(&d.effective_ntfy_server()) {
                    out.push(ConfiguredHost {
                        destination_id: d.id.clone(),
                        destination_name: d.name.clone(),
                        host: v.host,
                        lan_http_warning: v.lan_http_warning,
                    });
                }
            }
            DestinationKind::Webhook => {
                if let Some(u) = d.webhook_url.as_deref() {
                    if let Ok(v) = validate_outbound_url(u) {
                        out.push(ConfiguredHost {
                            destination_id: d.id.clone(),
                            destination_name: d.name.clone(),
                            host: v.host,
                            lan_http_warning: v.lan_http_warning,
                        });
                    }
                }
            }
            DestinationKind::Pushover => {
                out.push(ConfiguredHost {
                    destination_id: d.id.clone(),
                    destination_name: d.name.clone(),
                    host: pushover_host(),
                    lan_http_warning: false,
                });
            }
        }
    }
    out
}

// ---- Tauri & Hub Commands --------------------------------------------------

#[derive(Debug, Clone, Serialize)]
pub struct SecretFlags {
    pub ntfy_token: bool,
    pub webhook_secret: bool,
    pub pushover_user: bool,
    pub pushover_token: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct DestinationView {
    #[serde(flatten)]
    pub destination: Destination,
    pub secrets: SecretFlags,
    pub ntfy_subscribe_url: Option<String>,
    pub is_public_ntfy: bool,
    pub effective_pictures: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct NotificationView {
    pub settings: NotificationSettings,
    pub destinations: Vec<DestinationView>,
    pub configured_hosts: Vec<ConfiguredHost>,
    pub is_sender_owner: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct PhoneNotifyInfo {
    pub ntfy_enabled: bool,
    pub ntfy_server: Option<String>,
    pub ntfy_topic: Option<String>,
    pub ntfy_subscribe_url: Option<String>,
    pub is_public_ntfy: bool,
    pub configured_hosts: Vec<ConfiguredHost>,
}

fn view_now(state: &AppState) -> NotificationView {
    let settings = load_settings(state);
    let lib_id = {
        let lib = state.library.read().unwrap();
        lib.as_ref().map(|l| l.info.id.clone()).unwrap_or_default()
    };
    let destinations = settings
        .destinations
        .iter()
        .map(|d| {
            let secrets = SecretFlags {
                ntfy_token: !lib_id.is_empty() && get_secret(&lib_id, &d.id, "ntfy_token").is_some(),
                webhook_secret: !lib_id.is_empty() && get_secret(&lib_id, &d.id, "webhook_secret").is_some(),
                pushover_user: !lib_id.is_empty() && get_secret(&lib_id, &d.id, "pushover_user").is_some(),
                pushover_token: !lib_id.is_empty() && get_secret(&lib_id, &d.id, "pushover_token").is_some(),
            };
            DestinationView {
                ntfy_subscribe_url: d.ntfy_subscribe_url(),
                is_public_ntfy: d.kind == DestinationKind::Ntfy && d.is_public_ntfy(),
                effective_pictures: d.sends_pictures(),
                destination: d.clone(),
                secrets,
            }
        })
        .collect();
    let hosts = configured_hosts(&settings);
    NotificationView {
        settings,
        destinations,
        configured_hosts: hosts,
        is_sender_owner: is_sender_owner(state),
    }
}

pub fn phone_info_now(state: &AppState) -> PhoneNotifyInfo {
    let settings = load_settings(state);
    let ntfy = settings.destinations.iter().find(|d| d.kind == DestinationKind::Ntfy);
    PhoneNotifyInfo {
        ntfy_enabled: ntfy.is_some_and(|d| d.enabled),
        ntfy_server: ntfy.map(|d| d.effective_ntfy_server()),
        ntfy_topic: ntfy.and_then(|d| d.ntfy_topic.clone()),
        ntfy_subscribe_url: ntfy.and_then(|d| d.ntfy_subscribe_url()),
        is_public_ntfy: ntfy.is_some_and(|d| d.is_public_ntfy()),
        configured_hosts: configured_hosts(&settings),
    }
}

#[tauri::command]
pub fn notifications_get(state: State<'_, AppState>) -> NotificationView {
    view_now(&state)
}

#[tauri::command]
pub fn notifications_save(state: State<'_, AppState>, settings: NotificationSettings) -> CmdResult<NotificationView> {
    save_settings(&state, settings)?;
    Ok(view_now(&state))
}

#[tauri::command]
pub fn notifications_set_secret(state: State<'_, AppState>, dest_id: String, key: String, value: String) -> CmdResult<NotificationView> {
    if !matches!(key.as_str(), "ntfy_token" | "webhook_secret" | "pushover_user" | "pushover_token") {
        return Err("Unknown secret key.".into());
    }
    let lib_id = {
        let lib = state.library.read().unwrap();
        lib.as_ref().ok_or("Choose a library folder first.")?.info.id.clone()
    };
    set_secret(&lib_id, &dest_id, &key, &value)?;
    Ok(view_now(&state))
}

#[tauri::command]
pub fn notifications_clear_secret(state: State<'_, AppState>, dest_id: String, key: String) -> CmdResult<NotificationView> {
    if !matches!(key.as_str(), "ntfy_token" | "webhook_secret" | "pushover_user" | "pushover_token") {
        return Err("Unknown secret key.".into());
    }
    let lib_id = {
        let lib = state.library.read().unwrap();
        lib.as_ref().ok_or("Choose a library folder first.")?.info.id.clone()
    };
    clear_secret(&lib_id, &dest_id, &key)?;
    Ok(view_now(&state))
}

#[tauri::command]
pub fn notifications_generate_topic() -> String {
    generate_topic()
}

#[tauri::command]
pub async fn notifications_test(app: AppHandle, dest_id: String) -> CmdResult<LastResult> {
    tauri::async_runtime::spawn_blocking(move || {
        test_destination_now(&app.state::<AppState>(), &dest_id, Some(&app))
    })
    .await
    .map_err(err)?
}

pub fn test_destination_now(state: &AppState, dest_id: &str, app: Option<&AppHandle>) -> CmdResult<LastResult> {
    let mut settings = load_settings(state);
    let dest = settings
        .destinations
        .iter()
        .find(|d| d.id == dest_id)
        .cloned()
        .ok_or("Notification destination not found.")?;
    let lib_id = {
        let lib = state.library.read().unwrap();
        lib.as_ref().map(|l| l.info.id.clone()).unwrap_or_default()
    };
    let hub_url = hub_base_url(state);
    let msg = FormattedMessage {
        title: "SpoolBook test notification".into(),
        body: format!("Test from {} via {}.", computer_name(), dest.name),
        click_url: None,
    };
    let outcome = send_to_destination(app, &dest, &lib_id, hub_url.as_deref(), &msg, NotifyEvent::PrintFinished, None, None);
    let at = now_rfc3339();
    let res = LastResult {
        ok: outcome.ok,
        at: at.clone(),
        http_status: outcome.http_status,
        error: outcome.error.clone(),
    };
    if let Some(slot) = settings.destinations.iter_mut().find(|d| d.id == dest_id) {
        slot.last_result = Some(res.clone());
    }
    let _ = save_settings(state, settings);
    let device_id = state.settings.lock().unwrap().device_id.clone();
    append_log(
        state,
        &DeliveryLogEntry {
            at,
            sent_by: device_id,
            sent_by_name: computer_name(),
            destination_id: dest.id,
            destination_name: dest.name,
            destination_kind: dest.kind,
            event: "test".into(),
            title: msg.title,
            ok: outcome.ok,
            http_status: outcome.http_status,
            error: outcome.error,
        },
    );
    Ok(res)
}

#[tauri::command]
pub fn notifications_log(state: State<'_, AppState>, days: Option<u32>, limit: Option<usize>) -> CmdResult<Vec<DeliveryLogEntry>> {
    read_log(&state, days.unwrap_or(14), limit.unwrap_or(100))
}

#[tauri::command]
pub fn notifications_phone_info(state: State<'_, AppState>) -> PhoneNotifyInfo {
    phone_info_now(&state)
}

/// Hub dispatch (phones can only read `notifications_phone_info` and `notifications_log`).
pub(crate) fn dispatch(state: &AppState, cmd: &str, args: Value) -> CmdResult<Value> {
    match cmd {
        "notifications_phone_info" => serde_json::to_value(phone_info_now(state)).map_err(err),
        "notifications_log" => {
            #[derive(Deserialize)]
            struct LogArgs {
                days: Option<u32>,
                limit: Option<usize>,
            }
            let a: LogArgs = serde_json::from_value(args).unwrap_or(LogArgs { days: None, limit: None });
            serde_json::to_value(read_log(state, a.days.unwrap_or(14), a.limit.unwrap_or(100))?).map_err(err)
        }
        _ => Err(format!("Unknown command: {cmd}")),
    }
}

// ---- Unit Tests ------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use spoolbook_core::store::FolderStore;

    fn test_state() -> (tempfile::TempDir, AppState) {
        let dir = tempfile::tempdir().unwrap();
        let lib_dir = dir.path().join("library");
        std::fs::create_dir_all(&lib_dir).unwrap();
        let lib = Library::open_or_create(Box::new(FolderStore::new(&lib_dir)), "Test").unwrap();
        let state = AppState::for_test(lib, dir.path().to_path_buf());
        (dir, state)
    }

    #[test]
    fn event_formatting_and_redaction() {
        let payload = EventPayload {
            event: NotifyEvent::PrintFailed,
            target_id: "p1".into(),
            printer: Some(PrinterContext {
                id: "p1".into(),
                nickname: "Lil Panda".into(),
                model: Some("Bambu Lab A1".into()),
            }),
            file: Some("/Users/lundo/Prints/benchy_plate_1.gcode.3mf".into()),
            progress: Some(0.42),
            detail: Some("Host 192.168.1.55:7125 failed, access_code: 98765432, serial=01S00A999999999, path C:\\Users\\lundo\\secret.3mf".into()),
            picture_jpeg: None,
            extra_secrets: vec!["01S00A999999999".into()],
            is_recovery: false,
        };
        let msg = format_message(&payload, true);
        assert_eq!(msg.title, "Lil Panda: print failed");
        assert!(msg.body.contains("benchy_plate_1.gcode.3mf"));
        assert!(msg.body.contains("42%"));
        assert!(msg.body.contains("Bambu Lab A1"));
        assert!(!msg.body.contains("192.168.1.55"), "IP leaked: {}", msg.body);
        assert!(!msg.body.contains("98765432"), "access code leaked: {}", msg.body);
        assert!(!msg.body.contains("01S00A999999999"), "serial leaked: {}", msg.body);
        assert!(!msg.body.contains("/Users/lundo"), "unix path leaked: {}", msg.body);
        assert!(!msg.body.contains("C:\\Users\\lundo"), "win path leaked: {}", msg.body);
        assert_eq!(msg.click_url, Some(make_url(SCHEME_SPOOLBOOK, "printer/p1")));

        let msg_no_file = format_message(&payload, false);
        assert!(!msg_no_file.body.contains("benchy_plate_1.gcode.3mf"));
    }

    #[test]
    fn dedup_and_rate_limit_and_quiet_hours() {
        let qh = QuietHours {
            enabled: true,
            start: "22:00".into(),
            end: "07:00".into(),
            allow_urgent: true,
        };
        assert!(in_quiet_hours_at(&qh, 23 * 60));
        assert!(in_quiet_hours_at(&qh, 2 * 60));
        assert!(!in_quiet_hours_at(&qh, 12 * 60));
        assert!(quiet_hours_blocks(&qh, NotifyEvent::PrintFinished, 23 * 60));
        assert!(!quiet_hours_blocks(&qh, NotifyEvent::PrintFailed, 23 * 60));
        assert!(!quiet_hours_blocks(&qh, NotifyEvent::CameraAlert, 23 * 60));

        let mut g = GateState::default();
        assert!(!g.should_dedup(NotifyEvent::PrinterPaused, "p1", false, 1000));
        assert!(g.should_dedup(NotifyEvent::PrinterPaused, "p1", false, 1200));
        assert!(!g.should_dedup(NotifyEvent::PrinterPaused, "p1", false, 1301));

        assert!(!g.should_dedup(NotifyEvent::SensorOutOfRange, "s1", false, 1000));
        assert!(g.should_dedup(NotifyEvent::SensorOutOfRange, "s1", false, 2000));
        assert!(!g.should_dedup(NotifyEvent::SensorOutOfRange, "s1", true, 2000));

        for i in 0..MAX_PER_HOUR {
            assert_eq!(g.check_rate_limit("ntfy", 10_000 + i as u64), RateDecision::Allow);
        }
        assert_eq!(g.check_rate_limit("ntfy", 10_100), RateDecision::SendHoldingBack);
        assert_eq!(g.check_rate_limit("ntfy", 10_101), RateDecision::Drop);
        assert_eq!(g.check_rate_limit("ntfy", 10_000 + 3601), RateDecision::Allow);
    }

    #[test]
    fn single_sender_respects_watcher_owner() {
        let (_dir, state) = test_state();
        // No Hub and no runs_on: not sender (prevents duplicate sends on shared libraries).
        assert!(!is_sender_owner(&state));

        // No Hub, runs_on = other device: not sender.
        {
            let lib = state.library.read().unwrap();
            let lib = lib.as_ref().unwrap();
            lib.save_record(
                RecordKind::Setting,
                json!({
                    "id": "camera-watch",
                    "runs_on": "other-device",
                }),
                None,
                None,
                "other-device",
            )
            .unwrap();
        }
        assert!(!is_sender_owner(&state));

        // No Hub, runs_on = test-device: is sender.
        {
            let lib = state.library.read().unwrap();
            let lib = lib.as_ref().unwrap();
            let rec = lib.list_records(RecordKind::Setting).unwrap().0.into_iter().find(|r| r.path == "settings/camera-watch.json").unwrap();
            lib.save_record(
                RecordKind::Setting,
                json!({
                    "id": "camera-watch",
                    "runs_on": "test-device",
                }),
                Some(&rec.path),
                Some(rec.version),
                "test-device",
            )
            .unwrap();
        }
        assert!(is_sender_owner(&state));

        // runs_on wins even when a stale Hub record claims another host is running.
        {
            let lib = state.library.read().unwrap();
            let lib = lib.as_ref().unwrap();
            lib.save_record(
                RecordKind::Setting,
                json!({
                    "id": "hub",
                    "host_device": "other-computer",
                    "running": true,
                }),
                None,
                None,
                "other-computer",
            )
            .unwrap();
        }
        assert!(is_sender_owner(&state));

        // With runs_on unset, falls back to the running Hub host.
        {
            let lib = state.library.read().unwrap();
            let lib = lib.as_ref().unwrap();
            let rec = lib.list_records(RecordKind::Setting).unwrap().0.into_iter().find(|r| r.path == "settings/camera-watch.json").unwrap();
            lib.save_record(
                RecordKind::Setting,
                json!({
                    "id": "camera-watch",
                }),
                Some(&rec.path),
                Some(rec.version),
                "test-device",
            )
            .unwrap();
        }
        assert!(!is_sender_owner(&state));

        {
            let lib = state.library.read().unwrap();
            let lib = lib.as_ref().unwrap();
            let rec = lib.list_records(RecordKind::Setting).unwrap().0.into_iter().find(|r| r.path == "settings/hub.json").unwrap();
            lib.save_record(
                RecordKind::Setting,
                json!({
                    "id": "hub",
                    "host_device": "test-device",
                    "running": true,
                }),
                Some(&rec.path),
                Some(rec.version),
                "test-device",
            )
            .unwrap();
        }
        assert!(is_sender_owner(&state));
    }

    #[test]
    fn ntfy_headers_and_picture_defaults_by_server() {
        let pub_dest = Destination {
            id: "ntfy".into(),
            name: "ntfy".into(),
            kind: DestinationKind::Ntfy,
            enabled: true,
            events: EventToggles::default(),
            ntfy_server: Some(make_url(SCHEME_HTTPS, DEFAULT_NTFY_HOST)),
            ntfy_topic: Some("spoolbook-abc123".into()),
            include_pictures: None,
            webhook_url: None,
            last_result: None,
        };
        assert!(pub_dest.is_public_ntfy());
        assert!(!pub_dest.sends_pictures());

        let msg = FormattedMessage {
            title: "Lil Panda: camera alert".into(),
            body: "Possible failure".into(),
            click_url: Some(make_url(SCHEME_SPOOLBOOK, "printer/p1")),
        };
        let fake_jpg = [0xffu8, 0xd8, 0xff, 0xd9];
        let spec_pub = build_ntfy_request(&pub_dest, &msg, NotifyEvent::CameraAlert, Some("tk_123"), Some(&fake_jpg)).unwrap();
        assert_eq!(spec_pub.method, "POST");
        assert!(spec_pub.headers.iter().any(|(k, v)| k == "Title" && v == "Lil Panda: camera alert"));
        assert!(spec_pub.headers.iter().any(|(k, v)| k == "Priority" && v == "5"));
        assert!(spec_pub.headers.iter().any(|(k, v)| k == "Tags" && v == "camera"));
        assert!(spec_pub.headers.iter().any(|(k, v)| k == "Click" && v == &make_url(SCHEME_SPOOLBOOK, "printer/p1")));
        assert!(spec_pub.headers.iter().any(|(k, v)| k == "Authorization" && v == "Bearer tk_123"));
        assert!(!spec_pub.headers.iter().any(|(k, _)| k == "Filename"));

        let self_hosted = Destination {
            ntfy_server: Some(make_url(SCHEME_HTTP, "192.168.1.50:8080")),
            ..pub_dest
        };
        assert!(!self_hosted.is_public_ntfy());
        assert!(self_hosted.sends_pictures());
        let spec_lan = build_ntfy_request(&self_hosted, &msg, NotifyEvent::CameraAlert, None, Some(&fake_jpg)).unwrap();
        assert_eq!(spec_lan.method, "PUT");
        assert!(spec_lan.headers.iter().any(|(k, v)| k == "Filename" && v == "snapshot.jpg"));
    }

    #[test]
    fn url_validation_enforces_https_except_lan() {
        assert!(validate_outbound_url(&make_url(SCHEME_HTTPS, DEFAULT_NTFY_HOST)).is_ok());
        assert!(validate_outbound_url(&make_url(SCHEME_HTTP, DEFAULT_NTFY_HOST)).is_err());
        let lan = validate_outbound_url(&make_url(SCHEME_HTTP, "192.168.1.20:8080")).unwrap();
        assert!(lan.lan_http_warning);
        let local = validate_outbound_url(&make_url(SCHEME_HTTP, "127.0.0.1:9000")).unwrap();
        assert!(local.lan_http_warning);
        assert!(validate_outbound_url(&make_url("ftp", "192.168.1.20")).is_err());
    }

    #[test]
    fn webhook_hmac_sha256_is_deterministic_and_verifiable() {
        let body = br#"{"event":"print_finished"}"#;
        let sig = webhook_signature("super-secret", body);
        assert!(sig.starts_with("sha256="));
        assert_eq!(sig.len(), 7 + 64);
        let key = hmac::Key::new(hmac::HMAC_SHA256, b"super-secret");
        let hex_part = &sig[7..];
        let sig_bytes: Vec<u8> = (0..hex_part.len())
            .step_by(2)
            .map(|i| u8::from_str_radix(&hex_part[i..i + 2], 16).unwrap())
            .collect();
        assert!(hmac::verify(&key, body, &sig_bytes).is_ok());
    }

    #[test]
    fn settings_file_never_contains_secrets() {
        let (_dir, state) = test_state();
        let mut s = NotificationSettings::default();
        s.destinations.push(Destination {
            id: "wh1".into(),
            name: "Home Assistant".into(),
            kind: DestinationKind::Webhook,
            enabled: true,
            events: EventToggles::default(),
            ntfy_server: None,
            ntfy_topic: None,
            include_pictures: Some(true),
            webhook_url: Some(make_url(SCHEME_HTTPS, "hooks.local/spoolbook")),
            last_result: None,
        });
        save_settings(&state, s).unwrap();
        let lib = state.library.read().unwrap();
        let raw = lib.as_ref().unwrap().store().read("settings/notifications.json").unwrap().unwrap();
        let text = String::from_utf8(raw).unwrap();
        assert!(!text.contains("ntfy_token"));
        assert!(!text.contains("webhook_secret"));
        assert!(!text.contains("pushover_user"));
        assert!(!text.contains("pushover_token"));
    }

    #[test]
    fn mock_http_server_receives_ntfy_and_webhook_test() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let handle = std::thread::spawn(move || {
            let mut captured = Vec::new();
            for _ in 0..2 {
                let (mut stream, _) = listener.accept().unwrap();
                stream.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
                // The headers and body can arrive in separate pieces. Read it all:
                // closing with unread data resets the sender's connection.
                let mut req = Vec::new();
                let mut buf = [0u8; 4096];
                loop {
                    let text = String::from_utf8_lossy(&req).to_ascii_lowercase();
                    if let Some(head) = text.find("\r\n\r\n") {
                        let len = text[..head]
                            .lines()
                            .find_map(|l| l.strip_prefix("content-length:"))
                            .and_then(|v| v.trim().parse::<usize>().ok())
                            .unwrap_or(0);
                        if req.len() >= head + 4 + len {
                            break;
                        }
                    }
                    match stream.read(&mut buf) {
                        Ok(n) if n > 0 => req.extend_from_slice(&buf[..n]),
                        _ => break,
                    }
                }
                captured.push(String::from_utf8_lossy(&req).to_string());
                let _ = stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok");
            }
            captured
        });

        let dest = Destination {
            id: "ntfy".into(),
            name: "Local ntfy".into(),
            kind: DestinationKind::Ntfy,
            enabled: true,
            events: EventToggles::default(),
            ntfy_server: Some(make_url(SCHEME_HTTP, &addr.to_string())),
            ntfy_topic: Some("spoolbook-testtopic".into()),
            include_pictures: Some(false),
            webhook_url: None,
            last_result: None,
        };
        let msg = FormattedMessage {
            title: "SpoolBook test".into(),
            body: "Hello from test".into(),
            click_url: Some(make_url(SCHEME_SPOOLBOOK, "printer/p1")),
        };
        let spec = build_ntfy_request(&dest, &msg, NotifyEvent::PrintFinished, Some("tok123"), None).unwrap();
        let out1 = execute_ntfy(&spec);
        assert!(out1.ok, "ntfy failed: {:?}", out1.error);
        assert_eq!(out1.http_status, Some(200));

        let wh_url = make_url(SCHEME_HTTP, &format!("{addr}/hook"));
        let body = serde_json::to_vec(&build_webhook_payload(NotifyEvent::PrintFinished, None, &msg, "2026-12-22T00:00:00Z", None)).unwrap();
        let out2 = execute_webhook(&wh_url, Some("my-secret"), &body);
        assert!(out2.ok, "webhook failed: {:?}", out2.error);
        assert_eq!(out2.http_status, Some(200));

        let reqs = handle.join().unwrap();
        assert_eq!(reqs.len(), 2);
        assert!(reqs[0].contains("POST /spoolbook-testtopic"));
        assert!(reqs[0].to_ascii_lowercase().contains("authorization: bearer tok123"));
        assert!(reqs[1].contains("POST /hook"));
        assert!(reqs[1].to_ascii_lowercase().contains("x-spoolbook-signature: sha256="));
    }

    #[test]
    fn redirect_response_is_rejected_with_error() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let handle = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            // The body can arrive after the headers. Closing with it unread resets
            // the connection before the answer is seen.
            let mut got = Vec::new();
            let mut buf = [0u8; 1024];
            while !got.ends_with(b"{}") {
                match stream.read(&mut buf) {
                    Ok(n) if n > 0 => got.extend_from_slice(&buf[..n]),
                    _ => break,
                }
            }
            let _ = stream.write_all(b"HTTP/1.1 302 Found\r\nLocation: /elsewhere\r\nContent-Length: 0\r\n\r\n");
        });

        let wh_url = make_url(SCHEME_HTTP, &format!("{addr}/hook"));
        let out = execute_webhook(&wh_url, None, b"{}");
        handle.join().unwrap();
        assert!(!out.ok);
        assert_eq!(out.http_status, Some(302));
        assert_eq!(out.error.as_deref(), Some("Server redirected; check the URL."));
    }

    #[test]
    fn mint_picture_token_returns_32_hex_chars() {
        let tok = mint_picture_token(vec![0xff, 0xd8, 0xff, 0xd9]).expect("rng token");
        assert_eq!(tok.len(), 32);
        assert!(tok.chars().all(|c| c.is_ascii_hexdigit()));
        assert_eq!(take_picture_by_token(&tok), Some(vec![0xff, 0xd8, 0xff, 0xd9]));
    }

    #[test]
    fn generate_topic_has_expected_prefix_and_length() {
        let t = generate_topic();
        assert!(t.starts_with("spoolbook-"));
        assert_eq!(t.len(), "spoolbook-".len() + 20);
        assert!(t["spoolbook-".len()..].chars().all(|c| matches!(c, 'a'..='z' | '2'..='7')));
    }
}
