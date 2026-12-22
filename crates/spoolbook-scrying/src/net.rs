//! Shared network-connect error classification for printers on the local LAN.

use std::error::Error as StdError;
use std::io;
use std::net::IpAddr;
use std::time::Duration;

/// Plain-language message shown when macOS Local Network privacy blocks SpoolBook.
pub const MACOS_LAN_BLOCKED: &str = "macOS is blocking SpoolBook from your local network. Turn SpoolBook on in System Settings › Privacy & Security › Local Network, then reopen SpoolBook.";

/// Default message when a printer does not answer a connection attempt.
pub const DEFAULT_CONNECT_PROBLEM: &str = "The printer isn't answering. Is it on, and is this the right address?";

/// Fast-fail threshold for macOS Local Network privacy blocks.
const FAST_FAIL_MS: u64 = 50;

// macOS errno values (stable POSIX/BSD ABI; avoids adding a libc dependency).
const MACOS_EPERM: i32 = 1;
const MACOS_ENETUNREACH: i32 = 51;
const MACOS_EHOSTUNREACH: i32 = 65;

/// Whether `ip` is a private (RFC 1918 / IPv6 ULA) or link-local LAN address.
pub fn is_private_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => v4.is_private() || v4.is_link_local(),
        IpAddr::V6(v6) => {
            let s0 = v6.segments()[0];
            // fc00::/7 (ULA) or fe80::/10 (link-local)
            (s0 & 0xfe00) == 0xfc00 || (s0 & 0xffc0) == 0xfe80
        }
    }
}

/// Whether a host string (or URL) refers to a private/local-network address.
pub fn is_private_host(host_or_url: &str) -> bool {
    let mut s = host_or_url.trim();
    if let Some((_, rest)) = s.split_once("://") {
        s = rest;
    }
    if let Some((authority, _)) = s.split_once('/') {
        s = authority;
    }
    if let Some((_, host_port)) = s.rsplit_once('@') {
        s = host_port;
    }
    let host = if let Some(rest) = s.strip_prefix('[') {
        rest.split_once(']').map(|(h, _)| h).unwrap_or(rest)
    } else if let Some((h, port)) = s.rsplit_once(':') {
        if !h.contains(':') && port.chars().all(|c| c.is_ascii_digit()) {
            h
        } else {
            s
        }
    } else {
        s
    };
    if let Ok(ip) = host.parse::<IpAddr>() {
        return is_private_ip(ip);
    }
    let lower = host.to_ascii_lowercase();
    let lower = lower.trim_end_matches('.');
    lower.ends_with(".local") || lower.ends_with(".lan") || lower.ends_with(".home")
}

/// Whether `e` is one of the OS errors macOS returns immediately when Local Network
/// privacy blocks a connection (`EHOSTUNREACH`, `ENETUNREACH`, `EPERM`).
fn is_blocked_io_error(e: &io::Error) -> bool {
    if matches!(e.raw_os_error(), Some(MACOS_EPERM | MACOS_ENETUNREACH | MACOS_EHOSTUNREACH)) {
        return true;
    }
    matches!(
        e.kind(),
        io::ErrorKind::PermissionDenied
            | io::ErrorKind::HostUnreachable
            | io::ErrorKind::NetworkUnreachable
    )
}

fn classify(
    e: &io::Error,
    elapsed: Duration,
    is_macos: bool,
    is_private: bool,
    fallback: &str,
) -> String {
    if is_macos && is_private && elapsed < Duration::from_millis(FAST_FAIL_MS) && is_blocked_io_error(e) {
        MACOS_LAN_BLOCKED.to_string()
    } else {
        fallback.to_string()
    }
}

/// Classifies a connect `io::Error` for a local-network printer.
pub fn connect_problem(e: &io::Error, elapsed: Duration) -> String {
    classify(e, elapsed, cfg!(target_os = "macos"), true, DEFAULT_CONNECT_PROBLEM)
}

/// Classifies a connect `io::Error` to a specific resolved IP address, falling back
/// to `fallback` when the failure does not look like a macOS Local Network block.
pub fn connect_problem_for(addr: IpAddr, e: &io::Error, elapsed: Duration, fallback: &str) -> String {
    classify(e, elapsed, cfg!(target_os = "macos"), is_private_ip(addr), fallback)
}

/// Extracts the underlying `io::Error` from a `ureq::Error` (if any) and returns
/// [`MACOS_LAN_BLOCKED`] when it matches a fast macOS Local Network block to a
/// private host.
pub fn ureq_connect_problem(host: &str, e: &ureq::Error, elapsed: Duration) -> Option<String> {
    if !cfg!(target_os = "macos") || !is_private_host(host) || elapsed >= Duration::from_millis(FAST_FAIL_MS) {
        return None;
    }
    let ureq::Error::Transport(t) = e else {
        return None;
    };
    let mut cur: Option<&(dyn StdError + 'static)> = t.source();
    while let Some(err) = cur {
        if let Some(io_err) = err.downcast_ref::<io::Error>() {
            if is_blocked_io_error(io_err) {
                return Some(MACOS_LAN_BLOCKED.to_string());
            }
        }
        cur = err.source();
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn private_and_link_local_addresses() {
        for priv_ip in [
            "10.0.0.5",
            "172.16.0.1",
            "172.31.255.254",
            "192.168.1.50",
            "169.254.10.20",
            "fe80::1",
            "fd12:3456:789a::1",
        ] {
            assert!(is_private_ip(priv_ip.parse().unwrap()), "{priv_ip} should be private");
        }
        for pub_ip in ["1.1.1.1", "8.8.8.8", "172.15.0.1", "172.32.0.1", "127.0.0.1", "2606:4700::1"] {
            assert!(!is_private_ip(pub_ip.parse().unwrap()), "{pub_ip} should not be private");
        }
        assert!(is_private_host("192.168.1.50"));
        assert!(is_private_host("printer.local"));
        assert!(!is_private_host("example.com"));
        assert!(!is_private_host("8.8.8.8"));
    }

    #[test]
    fn fast_macos_private_blocked_errors_return_plain_message() {
        let private: IpAddr = "192.168.1.50".parse().unwrap();
        let fast = Duration::from_millis(5);
        for code in [MACOS_EHOSTUNREACH, MACOS_ENETUNREACH, MACOS_EPERM] {
            let err = io::Error::from_raw_os_error(code);
            let msg = classify(&err, fast, true, is_private_ip(private), DEFAULT_CONNECT_PROBLEM);
            assert_eq!(msg, MACOS_LAN_BLOCKED, "errno {code}");
        }
        for kind in [
            io::ErrorKind::HostUnreachable,
            io::ErrorKind::NetworkUnreachable,
            io::ErrorKind::PermissionDenied,
        ] {
            let err = io::Error::new(kind, "blocked");
            let msg = classify(&err, fast, true, is_private_ip(private), DEFAULT_CONNECT_PROBLEM);
            assert_eq!(msg, MACOS_LAN_BLOCKED, "kind {kind:?}");
        }
    }

    #[test]
    fn slow_or_public_or_other_errors_keep_default_wording() {
        let private: IpAddr = "192.168.1.50".parse().unwrap();
        let public: IpAddr = "8.8.8.8".parse().unwrap();
        let fast = Duration::from_millis(5);
        let slow = Duration::from_millis(50);

        let ehost = io::Error::from_raw_os_error(MACOS_EHOSTUNREACH);
        // Slow failure (>= 50 ms) is a normal unreachable printer, not Local Network privacy.
        assert_eq!(
            classify(&ehost, slow, true, is_private_ip(private), DEFAULT_CONNECT_PROBLEM),
            DEFAULT_CONNECT_PROBLEM
        );
        // Public IP does not trigger Local Network privacy.
        assert_eq!(
            classify(&ehost, fast, true, is_private_ip(public), DEFAULT_CONNECT_PROBLEM),
            DEFAULT_CONNECT_PROBLEM
        );
        // Non-macOS keeps default wording.
        assert_eq!(
            classify(&ehost, fast, false, is_private_ip(private), DEFAULT_CONNECT_PROBLEM),
            DEFAULT_CONNECT_PROBLEM
        );
        // Other errors (e.g. ConnectionRefused / TimedOut) keep custom fallback wording.
        let refused = io::Error::new(io::ErrorKind::ConnectionRefused, "refused");
        assert_eq!(
            classify(&refused, fast, true, is_private_ip(private), "Custom fallback"),
            "Custom fallback"
        );
    }

    #[test]
    fn connect_problem_public_helper_works() {
        let fast = Duration::from_millis(2);
        let err = io::Error::from_raw_os_error(MACOS_EHOSTUNREACH);
        let msg = connect_problem(&err, fast);
        if cfg!(target_os = "macos") {
            assert_eq!(msg, MACOS_LAN_BLOCKED);
        } else {
            assert_eq!(msg, DEFAULT_CONNECT_PROBLEM);
        }
        let slow = Duration::from_millis(200);
        assert_eq!(connect_problem(&err, slow), DEFAULT_CONNECT_PROBLEM);
    }
}
