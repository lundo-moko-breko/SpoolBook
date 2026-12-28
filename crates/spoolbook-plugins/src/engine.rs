//! The program a plug-in's code runs in. SpoolBook starts itself again with
//! [`ARG`], and this takes over before anything else does.
//!
//! It holds nothing worth taking: no files, network, keychain or library, an
//! empty environment, and a JavaScript engine that can't load or import. Its
//! only way out is a line on standard output asking SpoolBook for something.

use std::io::{BufRead, Write};
use std::sync::mpsc::{channel, Receiver};
use std::sync::{Mutex, OnceLock};

use rquickjs::promise::MaybePromise;
use rquickjs::{CatchResultExt, Context, Function, Module, Runtime, Value as Js};
use serde::{Deserialize, Serialize};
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
    Ask { name: String, args: Value },
    Done(Answer),
}

/// What a plug-in sees as `spoolbook`.
const PRELUDE: &str = r#"(function (send, info) {
  const { parse, stringify } = JSON;
  const ask = (name, args) => {
    const r = parse(send(stringify({ name, args })));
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
    read: (topic, options = {}) => ask("read", { topic, options }),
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

fn send(up: &Up) {
    let mut out = std::io::stdout().lock();
    let ok = serde_json::to_writer(&mut out, up).is_ok() && out.write_all(b"\n").is_ok() && out.flush().is_ok();
    if !ok {
        // SpoolBook is gone, and so is the reason to run.
        std::process::exit(0);
    }
}

/// Asks SpoolBook and waits for its answer.
fn ask(json: String) -> String {
    #[derive(Deserialize)]
    struct Ask {
        name: String,
        #[serde(default)]
        args: Value,
    }
    let answer = match serde_json::from_str::<Ask>(&json) {
        Ok(a) => {
            send(&Up::Ask { name: a.name, args: a.args });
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
        Err(e) => return send(&Up::Done(Answer::Error(e))),
    };
    ctx.with(|ctx| {
        let words = |e: rquickjs::CaughtError| Answer::Error(e.to_string().trim().chars().take(1000).collect());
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
        send(&Up::Done(Answer::Ok(Value::Null)));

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
                ctx.json_stringify(v)?.map(|s| s.to_string()).transpose()
            })()
            .catch(&ctx);
            send(&Up::Done(match ran {
                Ok(json) => Answer::Ok(json.and_then(|j| serde_json::from_str(&j).ok()).unwrap_or(Value::Null)),
                Err(e) => words(e),
            }));
        }
    });
}
