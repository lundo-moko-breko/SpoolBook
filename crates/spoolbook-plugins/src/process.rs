//! SpoolBook's side of a running plug-in: starts the engine, talks to it, and
//! ends it when it takes too long.

use std::io::{BufRead, BufReader, Read, Write};
use std::path::Path;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{sync_channel, Receiver, RecvTimeoutError};
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde_json::Value;

use crate::engine::{Answer, Down, Up, ARG};

/// Longest it may think without asking for anything.
const SILENT: Duration = Duration::from_secs(15);
/// Longest one job may take in all.
const WHOLE: Duration = Duration::from_secs(120);
/// Longest line it may send.
const LINE: u64 = 4 * 1024 * 1024;

pub(crate) enum Fail {
    /// The code threw an error; the plug-in is still there.
    Threw(String),
    /// The program ended or had to be ended.
    Gone(String),
}

pub(crate) struct Process {
    child: Child,
    input: ChildStdin,
    output: Receiver<Up>,
    stop: Arc<AtomicBool>,
}

impl Process {
    /// Starts it and runs the code once. `answer` handles what it asks for.
    pub(crate) fn start(program: &Path, code: String, info: Value, stop: Arc<AtomicBool>, answer: &mut dyn FnMut(&str, Value) -> Result<Value, String>) -> Result<Process, Fail> {
        let mut c = Command::new(program);
        c.arg(ARG).env_clear().stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
        // Nothing it could need is in the folder SpoolBook was started from.
        c.current_dir(std::env::temp_dir());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            c.creation_flags(CREATE_NO_WINDOW);
            // Windows programs can't start without knowing where Windows is.
            if let Some(root) = std::env::var_os("SystemRoot") {
                c.env("SystemRoot", root);
            }
        }
        // An AppImage finds its own libraries through this.
        #[cfg(target_os = "linux")]
        if let Some(p) = std::env::var_os("LD_LIBRARY_PATH") {
            c.env("LD_LIBRARY_PATH", p);
        }
        let mut child = c.spawn().map_err(|e| Fail::Gone(format!("Couldn't start it: {e}")))?;
        let input = child.stdin.take().expect("piped");
        let mut out = BufReader::new(child.stdout.take().expect("piped"));
        let (tx, output) = sync_channel(1);
        std::thread::spawn(move || loop {
            let mut line = Vec::new();
            match out.by_ref().take(LINE).read_until(b'\n', &mut line) {
                Ok(n) if n > 0 && line.ends_with(b"\n") => {}
                _ => return,
            }
            let Ok(up) = serde_json::from_slice(&line) else { return };
            if tx.send(up).is_err() {
                return;
            }
        });
        let mut p = Process { child, input, output, stop };
        p.job(Down::Start { code, info }, answer)?;
        Ok(p)
    }

    /// Runs one of its functions and gives back what it returned.
    pub(crate) fn run(&mut self, function: &str, args: Vec<Value>, answer: &mut dyn FnMut(&str, Value) -> Result<Value, String>) -> Result<Value, Fail> {
        self.job(Down::Run { function: function.into(), args }, answer)
    }

    fn send(&mut self, down: &Down) -> Result<(), Fail> {
        let mut line = serde_json::to_vec(down).map_err(|e| Fail::Gone(e.to_string()))?;
        line.push(b'\n');
        self.input.write_all(&line).and_then(|_| self.input.flush()).map_err(|_| self.gone())
    }

    fn gone(&mut self) -> Fail {
        self.end();
        Fail::Gone("It stopped by itself. It may have used too much memory.".into())
    }

    fn job(&mut self, down: Down, answer: &mut dyn FnMut(&str, Value) -> Result<Value, String>) -> Result<Value, Fail> {
        let began = Instant::now();
        self.send(&down)?;
        loop {
            match self.next(began)? {
                Up::Ask { name, args } => {
                    let a = match answer(&name, args) {
                        Ok(v) => Answer::Ok(v),
                        Err(e) => Answer::Error(e),
                    };
                    self.send(&Down::Answer(a))?;
                }
                Up::Done(Answer::Ok(v)) => return Ok(v),
                Up::Done(Answer::Error(e)) => return Err(Fail::Threw(e)),
            }
        }
    }

    fn next(&mut self, began: Instant) -> Result<Up, Fail> {
        let quiet = Instant::now();
        loop {
            match self.output.recv_timeout(Duration::from_millis(100)) {
                Ok(up) => return Ok(up),
                Err(RecvTimeoutError::Disconnected) => return Err(self.gone()),
                Err(RecvTimeoutError::Timeout) => {}
            }
            if self.stop.load(Ordering::Relaxed) {
                self.end();
                return Err(Fail::Gone("It was turned off.".into()));
            }
            if quiet.elapsed() > SILENT || began.elapsed() > WHOLE {
                self.end();
                return Err(Fail::Gone("It took too long, so SpoolBook stopped it.".into()));
            }
        }
    }

    fn end(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

impl Drop for Process {
    fn drop(&mut self) {
        self.end();
    }
}
