//! SpoolBook's side of a running plug-in: starts the engine, talks to it, and
//! ends it when it takes too long.

use std::io::{BufRead, BufReader, Read, Write};
use std::path::Path;
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{sync_channel, Receiver, RecvTimeoutError};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::Value;

use crate::engine::{Answer, Done, Down, Up, ARG};

/// Longest it may think without asking for anything.
const SILENT: Duration = Duration::from_secs(15);
/// Longest line it may send: what a web request may hold, with every character escaped.
const LINE: u64 = 4 * 1024 * 1024;
/// Longest message of its own that is kept.
const WORDS: usize = 1000;
const OFF: &str = "It was turned off.";

/// Turns a plug-in off for good. The program is killed from here, so it doesn't
/// matter what its code, or SpoolBook's side of it, is busy with.
#[derive(Default)]
pub(crate) struct Switch {
    off: AtomicBool,
    child: Mutex<Option<Child>>,
}

impl Switch {
    pub(crate) fn off(&self) {
        self.off.store(true, Ordering::SeqCst);
        self.kill();
    }

    pub(crate) fn is_off(&self) -> bool {
        self.off.load(Ordering::SeqCst)
    }

    /// Ends the program; another may be started unless this is off.
    fn kill(&self) {
        if let Some(mut c) = self.child.lock().unwrap().take() {
            let _ = c.kill();
            let _ = c.wait();
        }
    }

    /// Starts the program, unless it was turned off a moment ago.
    fn start(&self, c: &mut Command) -> Result<(ChildStdin, ChildStdout), Fail> {
        let mut here = self.child.lock().unwrap();
        if self.is_off() {
            return Err(Fail::Gone(OFF.into()));
        }
        let mut child = c.spawn().map_err(|e| Fail::Gone(format!("Couldn't start it: {e}")))?;
        let pipes = (child.stdin.take().expect("piped"), child.stdout.take().expect("piped"));
        *here = Some(child);
        Ok(pipes)
    }
}

pub(crate) enum Fail {
    /// The code threw an error; the plug-in is still there.
    Threw(String),
    /// The program ended or had to be ended.
    Gone(String),
}

pub(crate) struct Process {
    input: ChildStdin,
    output: Receiver<Up>,
    switch: Arc<Switch>,
    /// Longest one job may take in all.
    whole: Duration,
}

impl Process {
    /// Starts it and runs the code once. `answer` handles what it asks for.
    pub(crate) fn start(program: &Path, code: String, info: Value, switch: Arc<Switch>, whole: Duration, answer: &mut dyn FnMut(&str, &str) -> Result<Value, String>) -> Result<Process, Fail> {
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
        let (input, out) = switch.start(&mut c)?;
        let mut out = BufReader::new(out);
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
        let mut p = Process { input, output, switch, whole };
        p.job(Down::Start { code, info }, answer)?;
        Ok(p)
    }

    /// Runs one of its functions and gives back the text it returned.
    pub(crate) fn run(&mut self, function: &str, args: Vec<Value>, answer: &mut dyn FnMut(&str, &str) -> Result<Value, String>) -> Result<Option<String>, Fail> {
        self.job(Down::Run { function: function.into(), args }, answer)
    }

    fn send(&mut self, down: &Down) -> Result<(), Fail> {
        let mut line = serde_json::to_vec(down).map_err(|e| Fail::Gone(e.to_string()))?;
        line.push(b'\n');
        self.input.write_all(&line).and_then(|_| self.input.flush()).map_err(|_| self.gone())
    }

    fn gone(&mut self) -> Fail {
        self.end();
        if self.switch.is_off() {
            return Fail::Gone(OFF.into());
        }
        Fail::Gone("It stopped by itself. It may have used too much memory.".into())
    }

    fn job(&mut self, down: Down, answer: &mut dyn FnMut(&str, &str) -> Result<Value, String>) -> Result<Option<String>, Fail> {
        let began = Instant::now();
        self.send(&down)?;
        loop {
            match self.next(began)? {
                Up::Ask { name, args } => {
                    let a = match answer(&name, args.get()) {
                        Ok(v) => Answer::Ok(v),
                        Err(e) => Answer::Error(e),
                    };
                    self.send(&Down::Answer(a))?;
                }
                Up::Done(Done::Ok(v)) => return Ok(v),
                Up::Done(Done::Error(e)) => return Err(Fail::Threw(e.chars().take(WORDS).collect())),
            }
        }
    }

    fn next(&mut self, began: Instant) -> Result<Up, Fail> {
        let quiet = Instant::now();
        loop {
            // Before every message, so one that never stops asking ends too.
            if self.switch.is_off() {
                self.end();
                return Err(Fail::Gone(OFF.into()));
            }
            if quiet.elapsed() > SILENT || began.elapsed() > self.whole {
                self.end();
                return Err(Fail::Gone("It took too long, so SpoolBook stopped it.".into()));
            }
            match self.output.recv_timeout(Duration::from_millis(100)) {
                Ok(up) => return Ok(up),
                Err(RecvTimeoutError::Disconnected) => return Err(self.gone()),
                Err(RecvTimeoutError::Timeout) => {}
            }
        }
    }

    fn end(&mut self) {
        self.switch.kill();
    }
}

impl Drop for Process {
    fn drop(&mut self) {
        self.end();
    }
}
