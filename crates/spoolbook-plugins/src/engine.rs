//! The program a plug-in's code runs in. SpoolBook starts itself again with
//! [`ARG`], and this takes over before anything else does.
//!
//! The code gets no way to files, the network, the keychain or the library: the
//! environment is empty, and this JavaScript engine can't load or import. Its
//! only way out is a line on standard output asking SpoolBook for something.
//!
//! That wall is the JavaScript engine, not the system: the program itself still
//! runs as the person. Until the system shuts it in too, a hole in the engine
//! would be a hole in this, so only plug-ins we wrote are in the list (spec §6h).

use std::io::{BufRead, Write};
use std::sync::mpsc::{channel, Receiver};
use std::sync::{Mutex, OnceLock};

use rquickjs::promise::MaybePromise;
use rquickjs::{CatchResultExt, Context, Function, Module, Runtime, Value as Js};
use serde::{Deserialize, Serialize};
use serde_json::value::RawValue;
use serde_json::Value;

/// The argument that starts it.
pub const ARG: &str = "--plugin-engine";
const MEMORY: usize = 64 * 1024 * 1024;
const JS_STACK: usize = 1024 * 1024;
/// Windows gives a program's main thread 1 MB, less than the engine needs.
const THREAD_STACK: usize = 8 * 1024 * 1024;

/// SpoolBook to the plug-in.
#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Down {
    Start { code: String, info: Value },
    Run { function: String, args: Vec<Value> },
    Answer(Answer),
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Answer {
    Ok(Value),
    Error(String),
}

/// The plug-in to SpoolBook.
#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Up {
    /// The arguments stay text until SpoolBook knows the name and the size fit.
    Ask { name: String, args: Box<RawValue> },
    Done(Done),
}

/// How a run ended. Only text comes back; anything else a function returns is left out.
#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Done {
    Ok(Option<String>),
    Error(String),
}

/// What a plug-in sees as `spoolbook`.
const PRELUDE: &str = r#"(function (send, info) {
  const { parse, stringify } = JSON;
  // The name goes by itself, and the rest has no prototype, so changing
  // Object.prototype can't change what is asked for.
  const ask = (name, args) => {
    const r = parse(send(name, stringify({ __proto__: null, ...args })));
    if (r.error !== undefined) throw new Error(r.error);
    return r.ok;
  };
  const words = (list) => list.map((v) => (typeof v === "string" ? v : v instanceof Error ? v.message : stringify(v))).join(" ");
  const log = (...list) => { ask("log", { text: words(list) }); };
  const deep = (o) => { if (o && typeof o === "object") { Object.values(o).forEach(deep); Object.freeze(o); } return o; };
  const { settings, ...about } = parse(info);
  const lock = (name, value) => Object.defineProperty(globalThis, name, { value: Object.freeze(value), writable: false, configurable: false, enumerable: true });
  lock("spoolbook", {
    ...deep(about),
    settings: deep(settings),
    log,
    read: (topic, options = null) => ask("read", { topic, options }),
    write: (topic, value) => ask("write", { topic, value }),
    fetch: (url, options = {}) => ask("fetch", { url, ...options }),
    memory: Object.freeze({ get: () => ask("memory.get", {}), set: (value) => { ask("memory.set", { value: value === undefined ? null : value }); } }),
  });
  lock("console", { log, info: log, warn: log, error: log });
})"#;

/// Runs the engine if this program was started for that. False: carry on.
pub fn run_if_asked() -> bool {
    if std::env::args().nth(1).as_deref() != Some(ARG) {
        return false;
    }
    let _ = std::thread::Builder::new().stack_size(THREAD_STACK).spawn(serve).map(|t| t.join());
    true
}

fn context(rt: &Runtime) -> Result<Context, String> {
    rt.set_memory_limit(MEMORY);
    rt.set_max_stack_size(JS_STACK);
    Context::full(rt).map_err(|e| e.to_string())
}

/// Whether code is valid JavaScript. Reads it, and doesn't run any of it.
pub fn parses(code: &str) -> Result<(), String> {
    let code = code.to_string();
    let read = move || {
        let rt = Runtime::new().map_err(|e| e.to_string())?;
        context(&rt)?.with(|ctx| Module::declare(ctx.clone(), crate::package::CODE, code).catch(&ctx).map(|_| ()).map_err(|e| e.to_string().trim().to_string()))
    };
    std::thread::Builder::new().stack_size(THREAD_STACK).spawn(read).map_err(|e| e.to_string())?.join().map_err(|_| "it couldn't be read".to_string())?
}

/// Reads on a thread of its own, so the program also ends with SpoolBook when
/// the code is in a loop that never asks for anything.
fn receive() -> Option<Down> {
    static LINES: OnceLock<Mutex<Receiver<Down>>> = OnceLock::new();
    let lines = LINES.get_or_init(|| {
        let (tx, rx) = channel();
        std::thread::spawn(move || {
            for line in std::io::stdin().lock().lines() {
                let Some(down) = line.ok().and_then(|l| serde_json::from_str(&l).ok()) else { break };
                if tx.send(down).is_err() {
                    break;
                }
            }
            std::process::exit(0);
        });
        Mutex::new(rx)
    });
    lines.lock().ok()?.recv().ok()
}

pub(crate) const TOO_MUCH: &str = "that is too much to send at once";

/// Most characters one request may have. A web request can carry 1 MB, which
/// JSON may write as up to six characters each.
pub(crate) fn most(name: &str) -> usize {
    match name {
        "fetch" => 4_000_000,
        "memory.set" => 300 * 1024,
        _ => 64 * 1024,
    }
}

fn send(up: &Up) {
    let mut out = std::io::stdout().lock();
    let ok = serde_json::to_writer(&mut out, up).is_ok() && out.write_all(b"\n").is_ok() && out.flush().is_ok();
    if !ok {
        // SpoolBook is gone, and so is the reason to run.
        std::process::exit(0);
    }
}

/// Asks SpoolBook and waits for its answer.
fn ask(name: String, args: String) -> String {
    let answer = match RawValue::from_string(args) {
        Ok(args) if args.get().len() > most(&name) => Answer::Error(TOO_MUCH.into()),
        Ok(args) => {
            send(&Up::Ask { name, args });
            match receive() {
                Some(Down::Answer(a)) => a,
                _ => std::process::exit(0),
            }
        }
        Err(e) => Answer::Error(e.to_string()),
    };
    serde_json::to_string(&answer).unwrap_or_else(|_| r#"{"error":"no answer"}"#.into())
}

fn serve() {
    let Some(Down::Start { code, info }) = receive() else { return };
    let Ok(rt) = Runtime::new() else { return };
    let ctx = match context(&rt) {
        Ok(c) => c,
        Err(e) => return send(&Up::Done(Done::Error(e))),
    };
    ctx.with(|ctx| {
        let words = |e: rquickjs::CaughtError| Done::Error(e.to_string().trim().chars().take(1000).collect());
        let started = (|| {
            let prelude: Function = ctx.eval(PRELUDE)?;
            prelude.call::<_, ()>((Function::new(ctx.clone(), ask)?, info.to_string()))?;
            let (module, ran) = Module::declare(ctx.clone(), crate::package::CODE, code)?.eval()?;
            ran.finish::<()>()?;
            Ok(module)
        })()
        .catch(&ctx);
        let module = match started {
            Ok(m) => m,
            Err(e) => return send(&Up::Done(words(e))),
        };
        send(&Up::Done(Done::Ok(None)));

        while let Some(Down::Run { function, args }) = receive() {
            let ran = (|| {
                // One it doesn't have is one it doesn't need.
                let Some(f) = module.get::<_, Option<Function>>(function.as_str())? else { return Ok(None) };
                let mut call = rquickjs::function::Args::new(ctx.clone(), args.len());
                for a in &args {
                    call.push_arg(ctx.json_parse(a.to_string())?)?;
                }
                let back: MaybePromise = f.call_arg(call)?;
                let v: Js = back.finish()?;
                v.as_string().map(|s| Ok(s.to_string()?.chars().take(1000).collect())).transpose()
            })()
            .catch(&ctx);
            send(&Up::Done(match ran {
                Ok(text) => Done::Ok(text),
                Err(e) => words(e),
            }));
        }
    });
}
