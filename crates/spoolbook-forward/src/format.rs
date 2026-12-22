//! Formatting and framing for RFC 5424, CEF, and JSON lines.

use chrono::SecondsFormat;
use serde_json::json;

use crate::{Format, LogEvent, Severity, TransportKind};

/// RFC 5424 facility `local0` (16).
const LOCAL0: u8 = 16;

/// Maximum safe UDP payload size for RFC 5424 datagrams.
pub const UDP_RFC5424_MAX_BYTES: usize = 1024;

/// Formats a [`LogEvent`] according to the requested wire [`Format`].
pub fn format(e: &LogEvent, f: Format, hostname: &str, app: &str) -> Vec<u8> {
    match f {
        Format::Rfc5424 => format_rfc5424(e, hostname, app),
        Format::Cef => format_cef(e),
        Format::JsonLines => format_json_lines(e, hostname, app),
    }
}

/// Frames a formatted payload for the given transport.
///
/// - UDP + RFC 5424: safely truncated at 1,024 UTF-8 bytes.
/// - UDP + other formats: sent as one datagram.
/// - TCP / TLS: RFC 6587 §3.4.1 octet-counting (`<len> <payload>`).
pub fn frame_for_transport(payload: &[u8], transport: TransportKind, fmt: Format) -> Vec<u8> {
    match transport {
        TransportKind::Udp => {
            if fmt == Format::Rfc5424 {
                truncate_utf8(payload, UDP_RFC5424_MAX_BYTES)
            } else {
                payload.to_vec()
            }
        }
        TransportKind::Tcp | TransportKind::Tls => frame_octet_counted(payload),
    }
}

/// RFC 6587 §3.4.1 octet-counting framing: `<length> <msg>`.
pub fn frame_octet_counted(payload: &[u8]) -> Vec<u8> {
    let prefix = format!("{} ", payload.len());
    let mut out = Vec::with_capacity(prefix.len() + payload.len());
    out.extend_from_slice(prefix.as_bytes());
    out.extend_from_slice(payload);
    out
}

fn truncate_utf8(bytes: &[u8], max_bytes: usize) -> Vec<u8> {
    if bytes.len() <= max_bytes {
        return bytes.to_vec();
    }
    let mut end = max_bytes;
    while end > 0 && (bytes[end] & 0xC0) == 0x80 {
        end -= 1;
    }
    bytes[..end].to_vec()
}

/// Sanitizes an RFC 5424 header token (PRINTUSASCII 33..=126) up to `max_len`.
fn rfc5424_token(raw: &str, max_len: usize) -> String {
    let clean: String = raw
        .chars()
        .filter(|&c| c.is_ascii() && (33..=126).contains(&(c as u32)))
        .take(max_len)
        .collect();
    if clean.is_empty() {
        "-".to_string()
    } else {
        clean
    }
}

/// Sanitizes an RFC 5424 SD-NAME (PRINTUSASCII except `=`, ` `, `]`, `"`, max 32).
fn rfc5424_sd_name(raw: &str) -> String {
    let clean: String = raw
        .chars()
        .filter(|&c| {
            c.is_ascii()
                && (33..=126).contains(&(c as u32))
                && !matches!(c, '=' | ' ' | ']' | '"')
        })
        .take(32)
        .collect();
    if clean.is_empty() {
        "field".to_string()
    } else {
        clean
    }
}

/// Escapes an RFC 5424 SD-PARAM value (`\`, `"`, `]`) and collapses newlines.
fn rfc5424_sd_escape(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for c in raw.chars() {
        match c {
            '\\' => out.push_str("\\\\"),
            '"' => out.push_str("\\\""),
            ']' => out.push_str("\\]"),
            '\r' | '\n' => out.push(' '),
            other => out.push(other),
        }
    }
    out
}

fn single_line(raw: &str) -> String {
    raw.replace(['\r', '\n'], " ")
}

fn format_rfc5424(e: &LogEvent, hostname: &str, app: &str) -> Vec<u8> {
    let pri = LOCAL0 * 8 + e.severity.as_u8();
    let ts = e.at.to_rfc3339_opts(SecondsFormat::Millis, true);
    let host = rfc5424_token(hostname, 255);
    let app_name = rfc5424_token(if app.is_empty() { "spoolbook" } else { app }, 48);
    let msgid = rfc5424_token(&e.action, 32);

    let mut params = Vec::with_capacity(e.fields.len() + 2);
    params.push(format!("id=\"{}\"", rfc5424_sd_escape(&e.id)));
    params.push(format!("category=\"{}\"", rfc5424_sd_escape(e.category.as_str())));
    for (k, v) in &e.fields {
        let key = rfc5424_sd_name(k);
        if key == "id" || key == "category" {
            continue;
        }
        params.push(format!("{key}=\"{}\"", rfc5424_sd_escape(v)));
    }
    let sd = format!("[spoolbook@32473 {}]", params.join(" "));
    let msg = single_line(&e.message);

    // BOM-less UTF-8 per spec.
    format!("<{pri}>1 {ts} {host} {app_name} - {msgid} {sd} {msg}").into_bytes()
}

fn cef_severity(sev: Severity) -> u8 {
    match sev {
        Severity::Emergency => 10,
        Severity::Alert => 9,
        Severity::Critical => 8,
        Severity::Error => 7,
        Severity::Warning => 5,
        Severity::Notice => 4,
        Severity::Info => 3,
        Severity::Debug => 1,
    }
}

fn cef_header_escape(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for c in raw.chars() {
        match c {
            '\\' => out.push_str("\\\\"),
            '|' => out.push_str("\\|"),
            '\r' | '\n' => out.push(' '),
            other => out.push(other),
        }
    }
    out
}

fn cef_ext_key(raw: &str) -> String {
    let clean: String = raw
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '_')
        .collect();
    if clean.is_empty() {
        "field".to_string()
    } else {
        clean
    }
}

fn cef_ext_escape(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for c in raw.chars() {
        match c {
            '\\' => out.push_str("\\\\"),
            '=' => out.push_str("\\="),
            '\r' => {}
            '\n' => out.push_str("\\n"),
            other => out.push(other),
        }
    }
    out
}

fn format_cef(e: &LogEvent) -> Vec<u8> {
    let version = env!("CARGO_PKG_VERSION");
    let action = cef_header_escape(&e.action);
    let message = cef_header_escape(&e.message);
    let sev = cef_severity(e.severity);

    let mut ext = Vec::with_capacity(e.fields.len() + 3);
    ext.push(format!("externalId={}", cef_ext_escape(&e.id)));
    ext.push(format!("cat={}", cef_ext_escape(e.category.as_str())));
    ext.push(format!("rt={}", e.at.timestamp_millis()));
    for (k, v) in &e.fields {
        let key = cef_ext_key(k);
        if matches!(key.as_str(), "externalId" | "cat" | "rt") {
            continue;
        }
        ext.push(format!("{key}={}", cef_ext_escape(v)));
    }

    format!(
        "CEF:0|SpoolBook|SpoolBook|{version}|{action}|{message}|{sev}|{}",
        ext.join(" ")
    )
    .into_bytes()
}

fn format_json_lines(e: &LogEvent, hostname: &str, app: &str) -> Vec<u8> {
    let obj = json!({
        "id": e.id,
        "at": e.at.to_rfc3339_opts(SecondsFormat::Millis, true),
        "category": e.category,
        "severity": e.severity,
        "action": e.action,
        "message": single_line(&e.message),
        "fields": e.fields,
        "hostname": hostname,
        "app": if app.is_empty() { "spoolbook" } else { app },
        "version": env!("CARGO_PKG_VERSION"),
    });
    serde_json::to_vec(&obj).unwrap_or_default()
}
