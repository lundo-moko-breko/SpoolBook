//! Syslog / SIEM log forwarding for SpoolBook (Lore L8).
//!
//! Supports RFC 5424 (`local0`, SD-ID `spoolbook@32473`), CEF, and JSON lines
//! over UDP and TCP (RFC 6587 §3.4.1 octet-counting), with durable disk queues
//! per destination and exponential retry backoff.
//!
//! **Seams for Claude's follow-up:**
//! - `transport::connect`: `TransportKind::Tls` arm (RFC 5425 syslog over TLS with `rustls`)
//! - `Destination::tls` (`TlsOptions`) and `Destination::secret_ref`: stored and passed through untouched

mod format;
mod queue;
mod transport;

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex};
use std::thread::{self, JoinHandle};
use std::time::Duration;

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};

pub use format::{format, frame_for_transport, frame_octet_counted, UDP_RFC5424_MAX_BYTES};
pub use queue::{DiskQueue, MAX_BYTES, MAX_EVENTS};
pub use transport::{connect, Transport};

const APP_NAME: &str = "spoolbook";
const DEFAULT_INITIAL_BACKOFF: Duration = Duration::from_secs(1);
const MAX_BACKOFF: Duration = Duration::from_secs(5 * 60);

/// RFC 5424 syslog severity levels (0 = most severe, 7 = least severe).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Severity {
    Emergency = 0,
    Alert = 1,
    Critical = 2,
    Error = 3,
    Warning = 4,
    Notice = 5,
    Info = 6,
    Debug = 7,
}

impl Severity {
    pub fn as_u8(self) -> u8 {
        self as u8
    }

    /// Returns true if an event with `event_severity` meets or exceeds this
    /// minimum severity threshold (in RFC 5424, smaller numeric value = higher severity).
    pub fn allows(self, event_severity: Severity) -> bool {
        event_severity.as_u8() <= self.as_u8()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Category {
    Alert,
    Ticket,
    Maintenance,
    Print,
    Stock,
    Device,
    Audit,
    Test,
}

impl Category {
    pub fn as_str(self) -> &'static str {
        match self {
            Category::Alert => "alert",
            Category::Ticket => "ticket",
            Category::Maintenance => "maintenance",
            Category::Print => "print",
            Category::Stock => "stock",
            Category::Device => "device",
            Category::Audit => "audit",
            Category::Test => "test",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LogEvent {
    pub id: String,
    pub at: DateTime<Utc>,
    pub category: Category,
    pub severity: Severity,
    pub action: String,
    pub message: String,
    pub fields: BTreeMap<String, String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Format {
    Rfc5424,
    Cef,
    JsonLines,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TransportKind {
    Udp,
    Tcp,
    Tls,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct TlsOptions {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ca_pem: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub server_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub client_cert_ref: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Destination {
    pub id: String,
    pub name: String,
    pub enabled: bool,
    pub host: String,
    pub port: u16,
    pub transport: TransportKind,
    pub format: Format,
    pub min_severity: Severity,
    pub categories: Vec<Category>,
    /// Stored and passed through untouched for Claude's TLS follow-up.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tls: Option<TlsOptions>,
    /// Keychain account name; never the secret itself. Stored and passed through untouched.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub secret_ref: Option<String>,
}

impl Destination {
    /// Returns true if this destination should accept the given event based on
    /// its `enabled` flag, `min_severity`, and `categories` filter.
    pub fn matches(&self, e: &LogEvent) -> bool {
        if !self.enabled {
            return false;
        }
        if !self.min_severity.allows(e.severity) {
            return false;
        }
        if e.category == Category::Test {
            return true;
        }
        self.categories.contains(&e.category)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DestStatus {
    pub id: String,
    pub queued: usize,
    pub sent: u64,
    pub dropped: u64,
    pub last_ok_at: Option<DateTime<Utc>>,
    pub last_error: Option<String>,
}

struct WorkerState {
    dest: Destination,
    queue: DiskQueue,
    last_ok_at: Option<DateTime<Utc>>,
    last_error: Option<String>,
    stop: bool,
}

struct WorkerHandle {
    shared: Arc<(Mutex<WorkerState>, Condvar)>,
    thread: Option<JoinHandle<()>>,
}

impl WorkerHandle {
    fn spawn(
        state_dir: &Path,
        dest: Destination,
        hostname: String,
        initial_backoff: Duration,
    ) -> Self {
        let queue = DiskQueue::open(state_dir, &dest.id).unwrap_or_else(|_| {
            let fallback = std::env::temp_dir().join("spoolbook-forward-fallback");
            DiskQueue::open(&fallback, &dest.id).expect("fallback queue")
        });
        let enabled = dest.enabled;
        let shared = Arc::new((
            Mutex::new(WorkerState {
                dest,
                queue,
                last_ok_at: None,
                last_error: None,
                stop: false,
            }),
            Condvar::new(),
        ));
        let thread = if enabled {
            let s = shared.clone();
            Some(thread::spawn(move || {
                worker_loop(s, &hostname, initial_backoff);
            }))
        } else {
            None
        };
        Self { shared, thread }
    }

    fn stop_and_join(&mut self) {
        {
            let (lock, cv) = &*self.shared;
            let mut st = lock.lock().unwrap();
            st.stop = true;
            cv.notify_all();
        }
        if let Some(handle) = self.thread.take() {
            let _ = handle.join();
        }
    }
}

fn worker_loop(shared: Arc<(Mutex<WorkerState>, Condvar)>, hostname: &str, initial_backoff: Duration) {
    let (lock, cv) = &*shared;
    let mut conn: Option<Box<dyn Transport>> = None;
    let mut backoff = initial_backoff;

    loop {
        let (dest, next_event) = {
            let mut st = lock.lock().unwrap();
            loop {
                if st.stop {
                    return;
                }
                if let Some(ev) = st.queue.peek().cloned() {
                    break (st.dest.clone(), ev);
                }
                st = cv.wait(st).unwrap();
            }
        };

        let payload = format(&next_event, dest.format, hostname, APP_NAME);
        let frame = frame_for_transport(&payload, dest.transport, dest.format);

        let send_res = (|| -> std::io::Result<()> {
            if conn.is_none() {
                conn = Some(connect(&dest)?);
            }
            let tx = conn.as_mut().unwrap();
            match tx.send(&frame) {
                Ok(()) => Ok(()),
                Err(first_err) => {
                    // For TCP, reconnect once in case the peer closed an idle connection.
                    conn = None;
                    if dest.transport == TransportKind::Tcp {
                        let mut fresh = connect(&dest)?;
                        fresh.send(&frame)?;
                        conn = Some(fresh);
                        Ok(())
                    } else {
                        Err(first_err)
                    }
                }
            }
        })();

        match send_res {
            Ok(()) => {
                backoff = initial_backoff;
                let mut st = lock.lock().unwrap();
                let _ = st.queue.ack_front();
                st.last_ok_at = Some(Utc::now());
                st.last_error = None;
            }
            Err(e) => {
                conn = None;
                let wait = backoff;
                backoff = (backoff * 2).min(MAX_BACKOFF);
                let mut st = lock.lock().unwrap();
                st.last_error = Some(e.to_string());
                if st.stop {
                    return;
                }
                let _ = cv.wait_timeout(st, wait).unwrap();
            }
        }
    }
}

/// Manages per-destination durable queues and background delivery threads.
pub struct Forwarder {
    state_dir: PathBuf,
    hostname: String,
    initial_backoff: Duration,
    workers: Mutex<Vec<WorkerHandle>>,
}

impl Forwarder {
    pub fn open(state_dir: &Path, dests: Vec<Destination>) -> Self {
        Self::open_with_backoff(state_dir, dests, DEFAULT_INITIAL_BACKOFF)
    }

    pub(crate) fn open_with_backoff(
        state_dir: &Path,
        dests: Vec<Destination>,
        initial_backoff: Duration,
    ) -> Self {
        let hostname = local_hostname();
        let workers = dests
            .into_iter()
            .map(|d| WorkerHandle::spawn(state_dir, d, hostname.clone(), initial_backoff))
            .collect();
        Self {
            state_dir: state_dir.to_path_buf(),
            hostname,
            initial_backoff,
            workers: Mutex::new(workers),
        }
    }

    /// Enqueues an event for every matching enabled destination.
    /// Never blocks on network I/O and never fails.
    pub fn submit(&self, e: LogEvent) {
        let workers = self.workers.lock().unwrap();
        for w in workers.iter() {
            let (lock, cv) = &*w.shared;
            let mut st = lock.lock().unwrap();
            if st.dest.matches(&e) && st.queue.push(e.clone()).unwrap_or(false) {
                cv.notify_one();
            }
        }
    }

    /// Returns live status for each configured destination.
    pub fn status(&self) -> Vec<DestStatus> {
        let workers = self.workers.lock().unwrap();
        workers
            .iter()
            .map(|w| {
                let (lock, _) = &*w.shared;
                let st = lock.lock().unwrap();
                DestStatus {
                    id: st.dest.id.clone(),
                    queued: st.queue.len(),
                    sent: st.queue.sent(),
                    dropped: st.queue.dropped(),
                    last_ok_at: st.last_ok_at,
                    last_error: st.last_error.clone(),
                }
            })
            .collect()
    }

    /// Sends a single synchronous test event directly to `dest_id` and records
    /// the outcome on its status.
    pub fn send_test(&self, dest_id: &str) -> Result<(), String> {
        let (dest, shared) = {
            let workers = self.workers.lock().unwrap();
            let found = workers.iter().find_map(|w| {
                let (lock, _) = &*w.shared;
                let st = lock.lock().unwrap();
                if st.dest.id == dest_id {
                    Some((st.dest.clone(), w.shared.clone()))
                } else {
                    None
                }
            });
            found.ok_or_else(|| format!("Destination not found: {dest_id}"))?
        };

        let mut fields = BTreeMap::new();
        fields.insert("destination".to_string(), dest.name.clone());
        let event = LogEvent {
            id: format!("test-{}-{}", dest.id, Utc::now().timestamp_millis()),
            at: Utc::now(),
            category: Category::Test,
            severity: Severity::Info,
            action: "forward.test".to_string(),
            message: format!("SpoolBook test event for {}", dest.name),
            fields,
        };

        let payload = format(&event, dest.format, &self.hostname, APP_NAME);
        let frame = frame_for_transport(&payload, dest.transport, dest.format);

        let result = connect(&dest)
            .and_then(|mut tx| tx.send(&frame))
            .map_err(|e| e.to_string());

        let (lock, _) = &*shared;
        let mut st = lock.lock().unwrap();
        match &result {
            Ok(()) => {
                st.last_ok_at = Some(Utc::now());
                st.last_error = None;
            }
            Err(err) => {
                st.last_error = Some(err.clone());
            }
        }
        result
    }

    /// Replaces the destination set, stopping old worker threads cleanly and
    /// starting fresh workers backed by each destination's disk queue.
    pub fn reconfigure(&self, dests: Vec<Destination>) {
        let mut workers = self.workers.lock().unwrap();
        for w in workers.iter_mut() {
            w.stop_and_join();
        }
        workers.clear();
        for d in dests {
            workers.push(WorkerHandle::spawn(
                &self.state_dir,
                d,
                self.hostname.clone(),
                self.initial_backoff,
            ));
        }
    }
}

impl Drop for Forwarder {
    fn drop(&mut self) {
        if let Ok(mut workers) = self.workers.lock() {
            for w in workers.iter_mut() {
                w.stop_and_join();
            }
        }
    }
}

fn local_hostname() -> String {
    let raw = gethostname::gethostname().to_string_lossy().into_owned();
    let short = raw.split('.').next().unwrap_or("").trim().to_string();
    if short.is_empty() {
        "spoolbook".to_string()
    } else {
        short
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;
    use std::io::Read;
    use std::net::{TcpListener, UdpSocket};

    fn sample_event() -> LogEvent {
        let mut fields = BTreeMap::new();
        fields.insert("printer".into(), "Shop A1".into());
        fields.insert("detail".into(), "quote=\"hi\" path=C:\\tmp]pipe|eq=1".into());
        LogEvent {
            id: "ev-1".into(),
            at: Utc.with_ymd_and_hms(2026, 12, 21, 18, 30, 0).unwrap(),
            category: Category::Alert,
            severity: Severity::Warning,
            action: "alert.raised".into(),
            message: "Spaghetti | detected \\ layer=37".into(),
            fields,
        }
    }

    #[test]
    fn golden_rfc5424_with_escaping_and_bomless_utf8() {
        let ev = sample_event();
        let bytes = format(&ev, Format::Rfc5424, "studio-mac", "spoolbook");
        // Must not start with UTF-8 BOM.
        assert!(!bytes.starts_with(&[0xEF, 0xBB, 0xBF]));
        let s = std::str::from_utf8(&bytes).unwrap();
        // local0 (16) * 8 + Warning (4) = 132
        assert_eq!(
            s,
            r#"<132>1 2026-12-21T18:30:00.000Z studio-mac spoolbook - alert.raised [spoolbook@32473 id="ev-1" category="alert" detail="quote=\"hi\" path=C:\\tmp\]pipe|eq=1" printer="Shop A1"] Spaghetti | detected \ layer=37"#
        );
    }

    #[test]
    fn golden_cef_with_escaping() {
        let ev = sample_event();
        let bytes = format(&ev, Format::Cef, "studio-mac", "spoolbook");
        let s = std::str::from_utf8(&bytes).unwrap();
        let ver = env!("CARGO_PKG_VERSION");
        let expected = format!(
            "CEF:0|SpoolBook|SpoolBook|{ver}|alert.raised|Spaghetti \\| detected \\\\ layer=37|5|externalId=ev-1 cat=alert rt={} detail=quote\\=\"hi\" path\\=C:\\\\tmp]pipe|eq\\=1 printer=Shop A1",
            ev.at.timestamp_millis()
        );
        assert_eq!(s, expected);
    }

    #[test]
    fn golden_json_lines() {
        let ev = sample_event();
        let bytes = format(&ev, Format::JsonLines, "studio-mac", "spoolbook");
        let s = std::str::from_utf8(&bytes).unwrap();
        assert!(!s.contains('\n'));
        let v: serde_json::Value = serde_json::from_str(s).unwrap();
        assert_eq!(v["id"], "ev-1");
        assert_eq!(v["category"], "alert");
        assert_eq!(v["severity"], "warning");
        assert_eq!(v["action"], "alert.raised");
        assert_eq!(v["hostname"], "studio-mac");
        assert_eq!(v["app"], "spoolbook");
        assert_eq!(v["fields"]["printer"], "Shop A1");
    }

    #[test]
    fn framing_octet_counting_and_udp_truncation() {
        let payload = b"hello world";
        assert_eq!(frame_octet_counted(payload), b"11 hello world");
        assert_eq!(
            frame_for_transport(payload, TransportKind::Tcp, Format::Rfc5424),
            b"11 hello world"
        );
        assert_eq!(
            frame_for_transport(payload, TransportKind::Tls, Format::Cef),
            b"11 hello world"
        );

        // Long RFC 5424 message with multi-byte UTF-8 chars is safely cut <= 1024 bytes on UDP.
        let mut long_ev = sample_event();
        long_ev.message = "🔥".repeat(400);
        let formatted = format(&long_ev, Format::Rfc5424, "studio-mac", "spoolbook");
        assert!(formatted.len() > UDP_RFC5424_MAX_BYTES);
        let framed = frame_for_transport(&formatted, TransportKind::Udp, Format::Rfc5424);
        assert!(framed.len() <= UDP_RFC5424_MAX_BYTES);
        assert!(std::str::from_utf8(&framed).is_ok());
    }

    #[test]
    fn queue_survives_reopen_dedups_and_drops_oldest_on_cap() {
        let dir = tempfile::tempdir().unwrap();
        {
            let mut q = DiskQueue::open(dir.path(), "siem-1").unwrap();
            let mut e1 = sample_event();
            e1.id = "e1".into();
            let mut e2 = sample_event();
            e2.id = "e2".into();
            assert!(q.push(e1.clone()).unwrap());
            // Duplicate ID is ignored.
            assert!(!q.push(e1).unwrap());
            assert!(q.push(e2).unwrap());
            assert_eq!(q.len(), 2);
        }
        // Reopen from disk.
        {
            let mut q = DiskQueue::open(dir.path(), "siem-1").unwrap();
            assert_eq!(q.len(), 2);
            assert_eq!(q.peek().unwrap().id, "e1");
            q.ack_front().unwrap();
            assert_eq!(q.sent(), 1);
            assert_eq!(q.len(), 1);
            // Already-sent event ID cannot be re-queued.
            let mut e1 = sample_event();
            e1.id = "e1".into();
            assert!(!q.push(e1).unwrap());
        }
        // Reopen again: seen IDs and meta persist.
        {
            let q = DiskQueue::open(dir.path(), "siem-1").unwrap();
            assert_eq!(q.sent(), 1);
            assert_eq!(q.len(), 1);
            assert_eq!(q.peek().unwrap().id, "e2");
        }
        // Cap enforcement: pushing > MAX_EVENTS drops the oldest.
        {
            let mut q = DiskQueue::open(dir.path(), "cap-test").unwrap();
            for i in 0..(MAX_EVENTS + 5) {
                let mut e = sample_event();
                e.id = format!("cap-{i}");
                e.message = "m".into();
                e.fields.clear();
                q.push(e).unwrap();
            }
            assert_eq!(q.len(), MAX_EVENTS);
            assert_eq!(q.dropped(), 5);
            assert_eq!(q.peek().unwrap().id, "cap-5");
        }
    }

    #[test]
    fn severity_and_category_filter() {
        let dest = Destination {
            id: "d1".into(),
            name: "SIEM".into(),
            enabled: true,
            host: "127.0.0.1".into(),
            port: 5514,
            transport: TransportKind::Udp,
            format: Format::Rfc5424,
            min_severity: Severity::Warning,
            categories: vec![Category::Alert, Category::Audit],
            tls: None,
            secret_ref: None,
        };
        let mut ev = sample_event();
        assert!(dest.matches(&ev)); // Warning + Alert

        ev.severity = Severity::Error;
        assert!(dest.matches(&ev)); // Error is more severe than Warning

        ev.severity = Severity::Info;
        assert!(!dest.matches(&ev)); // Info is less severe than Warning

        ev.severity = Severity::Critical;
        ev.category = Category::Print;
        assert!(!dest.matches(&ev)); // Print not in categories
    }

    #[test]
    fn tls_seam_returns_not_built_error() {
        let dest = Destination {
            id: "tls1".into(),
            name: "TLS SIEM".into(),
            enabled: false,
            host: "127.0.0.1".into(),
            port: 6514,
            transport: TransportKind::Tls,
            format: Format::Rfc5424,
            min_severity: Severity::Info,
            categories: vec![Category::Alert],
            tls: Some(TlsOptions::default()),
            secret_ref: Some("siem-token".into()),
        };
        let err = connect(&dest).err().unwrap();
        assert_eq!(err.to_string(), "TLS forwarding is not built yet");
    }

    #[test]
    fn round_trip_udp_listener() {
        let dir = tempfile::tempdir().unwrap();
        let sock = UdpSocket::bind("127.0.0.1:0").unwrap();
        sock.set_read_timeout(Some(Duration::from_secs(3))).unwrap();
        let port = sock.local_addr().unwrap().port();

        let dest = Destination {
            id: "udp1".into(),
            name: "Local UDP".into(),
            enabled: true,
            host: "127.0.0.1".into(),
            port,
            transport: TransportKind::Udp,
            format: Format::Rfc5424,
            min_severity: Severity::Info,
            categories: vec![Category::Alert],
            tls: None,
            secret_ref: None,
        };
        let fwd = Forwarder::open(dir.path(), vec![dest]);
        fwd.submit(sample_event());

        let mut buf = [0u8; 4096];
        let (n, _) = sock.recv_from(&mut buf).unwrap();
        let msg = std::str::from_utf8(&buf[..n]).unwrap();
        assert!(msg.starts_with("<132>1 "));
        assert!(msg.contains("spoolbook@32473"));
        assert!(msg.contains("alert.raised"));

        // Wait briefly for worker to record sent=1.
        for _ in 0..20 {
            if fwd.status()[0].sent == 1 {
                break;
            }
            thread::sleep(Duration::from_millis(25));
        }
        let st = fwd.status();
        assert_eq!(st[0].sent, 1);
        assert_eq!(st[0].queued, 0);
        assert!(st[0].last_ok_at.is_some());
    }

    #[test]
    fn round_trip_tcp_listener_octet_counted() {
        let dir = tempfile::tempdir().unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();

        let reader = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(3)))
                .unwrap();
            let mut buf = vec![0u8; 4096];
            let n = stream.read(&mut buf).unwrap();
            String::from_utf8(buf[..n].to_vec()).unwrap()
        });

        let dest = Destination {
            id: "tcp1".into(),
            name: "Local TCP".into(),
            enabled: true,
            host: "127.0.0.1".into(),
            port,
            transport: TransportKind::Tcp,
            format: Format::JsonLines,
            min_severity: Severity::Info,
            categories: vec![Category::Alert],
            tls: None,
            secret_ref: None,
        };
        let fwd = Forwarder::open(dir.path(), vec![dest]);
        fwd.submit(sample_event());

        let received = reader.join().unwrap();
        let (len_str, payload) = received.split_once(' ').expect("octet-counted prefix");
        let declared_len: usize = len_str.parse().unwrap();
        assert_eq!(declared_len, payload.len());
        let v: serde_json::Value = serde_json::from_str(payload).unwrap();
        assert_eq!(v["id"], "ev-1");
    }

    #[test]
    fn tcp_backoff_while_down_then_delivers_when_up() {
        let dir = tempfile::tempdir().unwrap();
        // Reserve a free port, then drop the listener so nothing is listening yet.
        let probe = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = probe.local_addr().unwrap().port();
        drop(probe);

        let dest = Destination {
            id: "tcp-retry".into(),
            name: "Retry TCP".into(),
            enabled: true,
            host: "127.0.0.1".into(),
            port,
            transport: TransportKind::Tcp,
            format: Format::Cef,
            min_severity: Severity::Info,
            categories: vec![Category::Alert],
            tls: None,
            secret_ref: None,
        };
        let fwd = Forwarder::open_with_backoff(dir.path(), vec![dest], Duration::from_millis(50));
        fwd.submit(sample_event());

        // Wait until the worker records a connection error and keeps the event queued.
        let mut saw_error = false;
        for _ in 0..40 {
            let st = &fwd.status()[0];
            if st.last_error.is_some() && st.queued == 1 && st.sent == 0 {
                saw_error = true;
                break;
            }
            thread::sleep(Duration::from_millis(25));
        }
        assert!(saw_error, "expected worker to record error while TCP listener is down");

        // Now bring the TCP listener up on the same port and confirm delivery.
        let listener = TcpListener::bind(("127.0.0.1", port)).unwrap();
        let (mut stream, _) = listener.accept().unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(3)))
            .unwrap();
        let mut buf = vec![0u8; 4096];
        let n = stream.read(&mut buf).unwrap();
        let received = String::from_utf8(buf[..n].to_vec()).unwrap();
        let (_, payload) = received.split_once(' ').unwrap();
        assert!(payload.starts_with("CEF:0|SpoolBook|SpoolBook|"));

        for _ in 0..40 {
            let st = &fwd.status()[0];
            if st.sent == 1 && st.queued == 0 && st.last_error.is_none() {
                break;
            }
            thread::sleep(Duration::from_millis(25));
        }
        let st = &fwd.status()[0];
        assert_eq!(st.sent, 1);
        assert_eq!(st.queued, 0);
        assert!(st.last_error.is_none());
    }
}
