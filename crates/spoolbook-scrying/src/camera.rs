//! Shared camera relay: one upstream connection per printer, shared by every
//! viewer (Mac app, camera watch, phones via the Hub).
//!
//! Many printers serve only one camera connection at a time (e.g. Bambu A1/P1
//! on port 6000) or struggle under multiple concurrent MJPEG streams. A relay
//! thread holds a single upstream [`Frames`] reader per [`Source::key`], keeps
//! the latest JPEG frame, hands each new frame to waiting snapshots and MJPEG
//! streams, and closes the upstream connection after [`RELAY_IDLE`] with no
//! active viewers so makers' apps can still reach the camera.

use std::collections::{HashMap, VecDeque};
use std::io::Read;
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};

use base64::Engine;

/// One upstream camera. Implementations: `bambu::CameraSource`, and Moonraker/Anycubic sources.
pub trait Source: Send + Sync + 'static {
    /// Relay map key. Must change when host or credentials change (Bambu: `host|serial|code`).
    fn key(&self) -> String;
    /// Opens the upstream connection (blocking).
    fn open(&self) -> Result<Box<dyn Frames>, String>;
    /// Message shown when `open`/`next` fails (e.g. Bambu's "Check the access code, and that LAN Only Liveview is on.").
    fn hint(&self) -> &str {
        ""
    }
}

/// An open upstream frame stream.
pub trait Frames: Send {
    /// The next JPEG (blocking). `Err` ends this connection; the relay retries per its rules.
    fn next(&mut self) -> std::io::Result<Vec<u8>>;
    /// Hang up cleanly so the printer frees its slot (Bambu: `send_close_notify` + `shutdown`).
    fn close(&mut self) {}
}

pub const MJPEG_TYPE: &str = "multipart/x-mixed-replace; boundary=frame";

/// How long the relay keeps the connection after the last viewer or picture request.
const RELAY_IDLE: Duration = Duration::from_secs(30);
/// A picture this recent is good enough for "a picture right now".
const FRESH: Duration = Duration::from_secs(2);
/// How long to wait for the next picture before giving up.
const FRAME_WAIT: Duration = Duration::from_secs(15);
/// How long an open stream keeps trying to get the camera back before it ends.
const STREAM_GIVE_UP: Duration = Duration::from_secs(90);
/// Rolling window for [`Health::fps`].
const FPS_WINDOW: Duration = Duration::from_secs(5);

#[derive(Debug, Clone, serde::Serialize, PartialEq)]
pub struct Health {
    /// Relay thread running with an open upstream.
    pub connected: bool,
    /// Open streams.
    pub viewers: usize,
    /// Frames per second over the last ~5 s, 0 when idle.
    pub fps: f32,
    pub last_frame_age_ms: Option<u64>,
    pub fails: u64,
    pub last_error: Option<String>,
}

struct Feed {
    /// The latest picture and when it came.
    latest: Option<(Instant, Arc<Vec<u8>>)>,
    /// Counts pictures, so a waiter knows a new one came.
    seq: u64,
    /// Counts failed connections; the last reason is in `err`.
    fails: u64,
    err: String,
    /// Relay thread is currently spawned (connecting or reading).
    running: bool,
    /// Upstream `open()` succeeded and is currently active.
    connected: bool,
    connected_at: Option<Instant>,
    /// Recent frame arrival instants within [`FPS_WINDOW`].
    frame_times: VecDeque<Instant>,
    /// Open streams.
    viewers: usize,
    last_want: Instant,
}

struct Relay {
    feed: Mutex<Feed>,
    wake: Condvar,
}

fn relays() -> &'static Mutex<HashMap<String, Arc<Relay>>> {
    static R: OnceLock<Mutex<HashMap<String, Arc<Relay>>>> = OnceLock::new();
    R.get_or_init(Default::default)
}

fn relay_for(key: String) -> Arc<Relay> {
    relays()
        .lock()
        .unwrap()
        .entry(key)
        .or_insert_with(|| {
            Arc::new(Relay {
                feed: Mutex::new(Feed {
                    latest: None,
                    seq: 0,
                    fails: 0,
                    err: String::new(),
                    running: false,
                    connected: false,
                    connected_at: None,
                    frame_times: VecDeque::new(),
                    viewers: 0,
                    last_want: Instant::now(),
                }),
                wake: Condvar::new(),
            })
        })
        .clone()
}

/// Starts the relay thread if it isn't running. Called with the feed locked.
fn relay_start(r: &Arc<Relay>, f: &mut Feed, src: &Arc<dyn Source>) {
    if f.running {
        return;
    }
    f.running = true;
    let (r, src) = (r.clone(), src.clone());
    std::thread::spawn(move || relay_run(r, src));
}

fn relay_run(r: Arc<Relay>, src: Arc<dyn Source>) {
    let fail = |e: String| {
        let mut f = r.feed.lock().unwrap();
        f.running = false;
        f.connected = false;
        f.connected_at = None;
        f.frame_times.clear();
        f.fails += 1;
        f.err = e;
        r.wake.notify_all();
    };

    let mut frames = match src.open() {
        Ok(frames) => frames,
        Err(e) => {
            let msg = if e.is_empty() && !src.hint().is_empty() {
                src.hint().to_string()
            } else {
                e
            };
            return fail(msg);
        }
    };

    {
        let mut f = r.feed.lock().unwrap();
        f.connected = true;
        f.connected_at = Some(Instant::now());
        f.err.clear();
    }

    loop {
        match frames.next() {
            Ok(b) => {
                let now = Instant::now();
                let mut f = r.feed.lock().unwrap();
                f.latest = Some((now, Arc::new(b)));
                f.seq += 1;
                f.err.clear();
                f.frame_times.push_back(now);
                while let Some(&oldest) = f.frame_times.front() {
                    if now.duration_since(oldest) > FPS_WINDOW {
                        f.frame_times.pop_front();
                    } else {
                        break;
                    }
                }
                r.wake.notify_all();
                if f.viewers == 0 && f.last_want.elapsed() > RELAY_IDLE {
                    break;
                }
            }
            Err(e) => {
                // Hang up cleanly so the printer frees its camera slot for the retry.
                frames.close();
                drop(frames);
                let msg = if !src.hint().is_empty() {
                    src.hint().to_string()
                } else {
                    format!("The camera stopped sending pictures ({e}).")
                };
                return fail(msg);
            }
        }
    }

    // Say goodbye properly so the printer frees its camera slot at once.
    frames.close();
    drop(frames);

    let mut f = r.feed.lock().unwrap();
    f.running = false;
    f.connected = false;
    f.connected_at = None;
    f.frame_times.clear();
    // Someone asked while it was closing: open again.
    if f.viewers > 0 || f.last_want.elapsed() < RELAY_IDLE {
        relay_start(&r, &mut f, &src);
    }
}

/// Waits for a picture newer than `after`, starting the relay if needed.
fn next_frame(r: &Arc<Relay>, src: &Arc<dyn Source>, after: u64) -> Result<(u64, Arc<Vec<u8>>), String> {
    let mut f = r.feed.lock().unwrap();
    f.last_want = Instant::now();
    let fails = f.fails;
    relay_start(r, &mut f, src);
    let until = Instant::now() + FRAME_WAIT;
    loop {
        if f.seq > after {
            if let Some((_, b)) = &f.latest {
                return Ok((f.seq, b.clone()));
            }
        }
        if f.fails > fails {
            return Err(f.err.clone());
        }
        let left = until.saturating_duration_since(Instant::now());
        if left.is_zero() {
            return Err("The camera didn't send a picture in time.".to_string());
        }
        f = r.wake.wait_timeout(f, left).unwrap().0;
    }
}

/// A picture right now: reuses a frame < [`FRESH`] old, else waits for the next one.
pub fn snapshot(src: Arc<dyn Source>) -> Result<Vec<u8>, String> {
    let r = relay_for(src.key());
    let fresh = {
        let mut f = r.feed.lock().unwrap();
        f.last_want = Instant::now();
        match &f.latest {
            Some((at, b)) if f.running && at.elapsed() < FRESH => Ok(b.clone()),
            _ => Err(f.seq),
        }
    };
    let b = match fresh {
        Ok(b) => b,
        Err(seq) => next_frame(&r, &src, seq)?.1,
    };
    Ok((*b).clone())
}

/// A camera picture right now, as a `data:image/jpeg;base64,...` data URL.
pub fn snapshot_data_url(src: Arc<dyn Source>) -> Result<String, String> {
    let b = snapshot(src)?;
    Ok(format!(
        "data:image/jpeg;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(&b)
    ))
}

/// The camera as a multipart MJPEG stream (what browsers show in an `<img>`).
pub struct Mjpeg {
    relay: Arc<Relay>,
    src: Arc<dyn Source>,
    seq: u64,
    buf: Vec<u8>,
    at: usize,
}

impl Mjpeg {
    fn fill(&mut self, jpg: &[u8]) {
        self.buf.clear();
        self.buf.extend_from_slice(
            format!(
                "--frame\r\nContent-Type: image/jpeg\r\nContent-Length: {}\r\n\r\n",
                jpg.len()
            )
            .as_bytes(),
        );
        self.buf.extend_from_slice(jpg);
        self.buf.extend_from_slice(b"\r\n");
        self.at = 0;
    }
}

impl Read for Mjpeg {
    fn read(&mut self, out: &mut [u8]) -> std::io::Result<usize> {
        if self.at >= self.buf.len() {
            // A dropped camera connection is opened again; the stream waits through
            // it rather than ending (an <img> keeps the last picture, looking frozen).
            let since = Instant::now();
            let (seq, jpg) = loop {
                match next_frame(&self.relay, &self.src, self.seq) {
                    Ok(x) => break x,
                    Err(e) if since.elapsed() > STREAM_GIVE_UP => return Err(std::io::Error::other(e)),
                    Err(_) => std::thread::sleep(Duration::from_secs(2)),
                }
            };
            self.seq = seq;
            self.fill(&jpg);
        }
        let n = out.len().min(self.buf.len() - self.at);
        out[..n].copy_from_slice(&self.buf[self.at..self.at + n]);
        self.at += n;
        Ok(n)
    }
}

impl Drop for Mjpeg {
    fn drop(&mut self) {
        let mut f = self.relay.feed.lock().unwrap();
        f.viewers = f.viewers.saturating_sub(1);
        f.last_want = Instant::now();
    }
}

/// The first picture for a new stream: the latest if it's fresh, else the next one.
fn first_frame(r: &Arc<Relay>, src: &Arc<dyn Source>) -> Result<(u64, Arc<Vec<u8>>), String> {
    // Read under the lock and let it go BEFORE waiting: next_frame takes the same
    // lock (holding it here froze the printer's camera for everyone).
    let (seq, fresh) = {
        let f = r.feed.lock().unwrap();
        (
            f.seq,
            f.latest
                .as_ref()
                .filter(|(at, _)| at.elapsed() < FRESH)
                .map(|(_, b)| b.clone()),
        )
    };
    match fresh {
        Some(b) => Ok((seq, b)),
        None => next_frame(r, src, seq),
    }
}

/// A multipart MJPEG reader fed by the shared relay (counts as a viewer until dropped).
pub fn open_stream(src: Arc<dyn Source>) -> Result<(String, Box<dyn Read + Send>), String> {
    let r = relay_for(src.key());
    // The first picture now, so a camera that won't answer says why instead of a blank stream.
    let (seq, jpg) = first_frame(&r, &src)?;
    r.feed.lock().unwrap().viewers += 1;
    let mut m = Mjpeg {
        relay: r,
        src,
        seq,
        buf: Vec::new(),
        at: 0,
    };
    m.fill(&jpg);
    Ok((MJPEG_TYPE.to_string(), Box::new(m)))
}

/// Health of a relay by source key. `None` if this source has never been used.
pub fn health(key: &str) -> Option<Health> {
    let r = relays().lock().unwrap().get(key).cloned()?;
    let now = Instant::now();
    let f = r.feed.lock().unwrap();
    let fps = if !f.connected {
        0.0
    } else {
        let recent = f
            .frame_times
            .iter()
            .filter(|&&t| now.duration_since(t) <= FPS_WINDOW)
            .count();
        if recent == 0 {
            0.0
        } else {
            let elapsed = f
                .connected_at
                .map(|c| now.duration_since(c).min(FPS_WINDOW).max(Duration::from_secs(1)))
                .unwrap_or(FPS_WINDOW);
            recent as f32 / elapsed.as_secs_f32()
        }
    };
    Some(Health {
        connected: f.connected,
        viewers: f.viewers,
        fps,
        last_frame_age_ms: f.latest.as_ref().map(|(at, _)| at.elapsed().as_millis() as u64),
        fails: f.fails,
        last_error: (!f.err.is_empty()).then(|| f.err.clone()),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::mpsc;

    type Step = std::io::Result<Vec<u8>>;

    struct FakeSource {
        key: String,
        hint: String,
        opens: Arc<AtomicUsize>,
        closes: Arc<AtomicUsize>,
        open_fn: Box<dyn Fn(usize) -> Result<mpsc::Receiver<Step>, String> + Send + Sync>,
    }

    struct FakeFrames {
        rx: mpsc::Receiver<Step>,
        closes: Arc<AtomicUsize>,
    }

    impl Frames for FakeFrames {
        fn next(&mut self) -> std::io::Result<Vec<u8>> {
            self.rx
                .recv()
                .map_err(|_| std::io::Error::new(std::io::ErrorKind::UnexpectedEof, "closed"))?
        }

        fn close(&mut self) {
            self.closes.fetch_add(1, Ordering::SeqCst);
        }
    }

    impl Source for FakeSource {
        fn key(&self) -> String {
            self.key.clone()
        }

        fn open(&self) -> Result<Box<dyn Frames>, String> {
            let n = self.opens.fetch_add(1, Ordering::SeqCst);
            let rx = (self.open_fn)(n)?;
            Ok(Box::new(FakeFrames {
                rx,
                closes: self.closes.clone(),
            }))
        }

        fn hint(&self) -> &str {
            &self.hint
        }
    }

    fn jpg(tag: u8) -> Vec<u8> {
        vec![0xFF, 0xD8, 0xFF, tag]
    }

    fn read_some(r: &mut dyn Read) -> Vec<u8> {
        let mut buf = vec![0u8; 256];
        let n = r.read(&mut buf).expect("read stream");
        buf.truncate(n);
        buf
    }

    #[test]
    fn two_streams_and_snapshots_share_one_open() {
        let key = "test-shared-open";
        assert!(health(key).is_none());

        let opens = Arc::new(AtomicUsize::new(0));
        let closes = Arc::new(AtomicUsize::new(0));
        let (tx, rx) = mpsc::channel::<Step>();
        let rx = Mutex::new(Some(rx));

        let src: Arc<dyn Source> = Arc::new(FakeSource {
            key: key.into(),
            hint: String::new(),
            opens: opens.clone(),
            closes: closes.clone(),
            open_fn: Box::new(move |_| Ok(rx.lock().unwrap().take().expect("opened once"))),
        });

        tx.send(Ok(jpg(1))).unwrap();
        let (ct1, mut s1) = open_stream(src.clone()).expect("stream 1");
        assert_eq!(ct1, MJPEG_TYPE);
        assert!(read_some(s1.as_mut()).ends_with(&[0xFF, 0xD8, 0xFF, 1, b'\r', b'\n']));

        let (ct2, mut s2) = open_stream(src.clone()).expect("stream 2");
        assert_eq!(ct2, MJPEG_TYPE);
        assert!(read_some(s2.as_mut()).ends_with(&[0xFF, 0xD8, 0xFF, 1, b'\r', b'\n']));

        // Snapshot reuses the fresh frame without opening another upstream.
        let snap = snapshot(src.clone()).expect("snapshot");
        assert_eq!(snap, jpg(1));
        let data_url = snapshot_data_url(src.clone()).expect("data url");
        assert!(data_url.starts_with("data:image/jpeg;base64,"));

        let h = health(key).expect("health");
        assert!(h.connected);
        assert_eq!(h.viewers, 2);
        assert!(h.fps > 0.0);
        assert_eq!(h.fails, 0);
        assert_eq!(opens.load(Ordering::SeqCst), 1);

        // Clean up the background thread.
        drop(s1);
        drop(s2);
        drop(tx);
    }

    #[test]
    fn fresh_frame_reused_for_snapshot_and_stale_waits_for_next() {
        let key = "test-fresh-stale";
        let opens = Arc::new(AtomicUsize::new(0));
        let closes = Arc::new(AtomicUsize::new(0));
        let (tx, rx) = mpsc::channel::<Step>();
        let rx = Mutex::new(Some(rx));

        let src: Arc<dyn Source> = Arc::new(FakeSource {
            key: key.into(),
            hint: String::new(),
            opens: opens.clone(),
            closes: closes.clone(),
            open_fn: Box::new(move |_| Ok(rx.lock().unwrap().take().expect("opened once"))),
        });

        tx.send(Ok(jpg(10))).unwrap();
        assert_eq!(snapshot(src.clone()).unwrap(), jpg(10));
        // Fresh (< 2s): immediately returns frame 10 without sending another frame.
        assert_eq!(snapshot(src.clone()).unwrap(), jpg(10));

        // Backdate latest frame past FRESH -> snapshot must wait for frame 11.
        let r = relay_for(key.into());
        {
            let mut f = r.feed.lock().unwrap();
            f.latest = Some((Instant::now() - FRESH - Duration::from_secs(1), Arc::new(jpg(10))));
        }

        let src2 = src.clone();
        let handle = std::thread::spawn(move || snapshot(src2));
        std::thread::sleep(Duration::from_millis(50));
        tx.send(Ok(jpg(11))).unwrap();
        assert_eq!(handle.join().unwrap().unwrap(), jpg(11));
        assert_eq!(opens.load(Ordering::SeqCst), 1);

        drop(tx);
    }

    #[test]
    fn upstream_error_returns_hint_increments_fails_and_next_want_reopens() {
        let key = "test-upstream-error";
        let opens = Arc::new(AtomicUsize::new(0));
        let closes = Arc::new(AtomicUsize::new(0));
        let hint = "Check the camera settings.";

        let src: Arc<dyn Source> = Arc::new(FakeSource {
            key: key.into(),
            hint: hint.into(),
            opens: opens.clone(),
            closes: closes.clone(),
            open_fn: Box::new(move |attempt| {
                let (tx, rx) = mpsc::channel();
                if attempt == 0 {
                    tx.send(Err(std::io::Error::new(
                        std::io::ErrorKind::ConnectionReset,
                        "boom",
                    )))
                    .unwrap();
                } else {
                    tx.send(Ok(jpg(42))).unwrap();
                    // Keep channel alive briefly so relay stays connected long enough to read.
                    std::thread::spawn(move || {
                        std::thread::sleep(Duration::from_millis(200));
                        drop(tx);
                    });
                }
                Ok(rx)
            }),
        });

        let err = snapshot(src.clone()).unwrap_err();
        assert_eq!(err, hint);
        assert_eq!(closes.load(Ordering::SeqCst), 1);

        let h1 = health(key).expect("health after fail");
        assert!(!h1.connected);
        assert_eq!(h1.fails, 1);
        assert_eq!(h1.last_error.as_deref(), Some(hint));

        // Next want reopens the upstream and succeeds.
        assert_eq!(snapshot(src.clone()).unwrap(), jpg(42));
        assert_eq!(opens.load(Ordering::SeqCst), 2);
        let h2 = health(key).expect("health after recovery");
        assert!(h2.connected);
        assert_eq!(h2.fails, 1);
        assert!(h2.last_error.is_none());
    }

    #[test]
    fn last_viewer_gone_and_idle_calls_close_and_disconnects() {
        let key = "test-idle-close";
        let opens = Arc::new(AtomicUsize::new(0));
        let closes = Arc::new(AtomicUsize::new(0));
        let (tx, rx) = mpsc::channel::<Step>();
        let rx = Mutex::new(Some(rx));

        let src: Arc<dyn Source> = Arc::new(FakeSource {
            key: key.into(),
            hint: String::new(),
            opens: opens.clone(),
            closes: closes.clone(),
            open_fn: Box::new(move |_| Ok(rx.lock().unwrap().take().expect("opened once"))),
        });

        tx.send(Ok(jpg(7))).unwrap();
        let (_, s) = open_stream(src.clone()).expect("open stream");
        assert_eq!(health(key).unwrap().viewers, 1);
        assert!(health(key).unwrap().connected);

        // Drop the last viewer and backdate last_want past RELAY_IDLE.
        drop(s);
        let r = relay_for(key.into());
        r.feed.lock().unwrap().last_want = Instant::now() - RELAY_IDLE - Duration::from_secs(1);

        // Deliver one more frame so relay_run checks the idle condition and closes cleanly.
        tx.send(Ok(jpg(8))).unwrap();

        let until = Instant::now() + Duration::from_secs(5);
        while Instant::now() < until {
            let h = health(key).unwrap();
            if !h.connected && closes.load(Ordering::SeqCst) == 1 {
                break;
            }
            std::thread::sleep(Duration::from_millis(20));
        }

        let h = health(key).unwrap();
        assert!(!h.connected, "relay disconnected after idle");
        assert_eq!(h.viewers, 0);
        assert_eq!(h.fps, 0.0);
        assert_eq!(closes.load(Ordering::SeqCst), 1, "close() called on idle shutdown");
    }

    #[test]
    fn a_new_stream_never_waits_holding_the_lock() {
        // Upstream fails at once. Before the fix, open_stream held the feed lock
        // while waiting and never came back.
        let key = "test-lock-free";
        let src: Arc<dyn Source> = Arc::new(FakeSource {
            key: key.into(),
            hint: String::new(),
            opens: Arc::new(AtomicUsize::new(0)),
            closes: Arc::new(AtomicUsize::new(0)),
            open_fn: Box::new(|_| Err("no camera there".into())),
        });
        let r = relay_for(key.into());
        r.feed.lock().unwrap().latest = Some((
            Instant::now() - Duration::from_secs(60),
            Arc::new(vec![0xFF, 0xD8]),
        ));
        let (tx, rx) = mpsc::channel();
        let src2 = src.clone();
        std::thread::spawn(move || tx.send(open_stream(src2).map(|_| ())).unwrap());
        let got = rx
            .recv_timeout(Duration::from_secs(5))
            .expect("open_stream came back");
        assert!(got.is_err(), "no camera there");
        assert!(r.feed.try_lock().is_ok(), "the lock is free");

        // A fresh picture is handed out at once.
        r.feed.lock().unwrap().latest = Some((Instant::now(), Arc::new(vec![0xFF, 0xD8, 1])));
        assert_eq!(first_frame(&r, &src).unwrap().1[2], 1);
    }
}
