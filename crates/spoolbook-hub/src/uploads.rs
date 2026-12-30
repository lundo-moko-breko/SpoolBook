//! Files a joined computer sends, to add to the Vault or to print.
//!
//! Such a command names a file on the Hub's own disk, so a path from another
//! device is never taken: the file comes here first, and the device gets a
//! ticket, `upload:…`, that only it can use. [`Uploads::resolve`] puts the
//! path in its place.

use std::collections::HashMap;
use std::io::Write;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use axum::body::Body;
use futures_core::Stream;
use serde_json::Value;

/// The commands that take a file, and where in their arguments it is.
pub const FILE_COMMANDS: &[(&str, &str)] = &[
    ("vault_inspect", "path"),
    ("vault_add", "path"),
    ("vault_revision", "path"),
    ("vault_add_files", "paths"),
    ("vault_draft_save", "path"),
    ("printer_print_info", "path"),
    ("printer_print_start", "path"),
    ("printer_queue_add", "path"),
];

/// These only look at the file. The command that uses it comes next, so it stays.
const ONLY_LOOKS: &[&str] = &["vault_inspect", "printer_print_info"];

/// Whether the Hub deletes the files it was sent once this command succeeds.
pub fn uses_up_files(cmd: &str) -> bool {
    !ONLY_LOOKS.contains(&cmd)
}

/// Said when a ticket is no good any more; the computer then sends the file again.
pub const FILE_GONE: &str = "The Hub doesn't have that file any more. Try again.";

const TICKET: &str = "upload:";
/// Time to fill in the form after choosing the file.
const KEEP: Duration = Duration::from_secs(2 * 60 * 60);
/// Big enough for a kit's zip.
const FILE_MAX: u64 = 1024 * 1024 * 1024;
/// What one device may have waiting here.
const DEVICE_MAX: u64 = 4 * 1024 * 1024 * 1024;

struct Upload {
    device: String,
    file: PathBuf,
    size: u64,
    until: Instant,
}

pub(crate) struct Uploads {
    dir: PathBuf,
    list: Mutex<HashMap<String, Upload>>,
}

/// Removes a half-received file when sending stops for any reason.
struct Partial(Option<PathBuf>);
impl Drop for Partial {
    fn drop(&mut self) {
        if let Some(dir) = self.0.take() {
            let _ = std::fs::remove_dir_all(dir);
        }
    }
}

impl Uploads {
    /// `dir` is only for this. What an earlier run left in it has no ticket any more.
    pub(crate) fn new(dir: PathBuf) -> Self {
        let _ = std::fs::remove_dir_all(&dir);
        Self { dir, list: Mutex::new(HashMap::new()) }
    }

    /// Keeps the file and says its ticket. `name` must be safe to write.
    pub(crate) async fn receive(&self, device: &str, name: &str, body: Body) -> Result<String, String> {
        let cant = |e: std::io::Error| format!("The Hub couldn't save the file: {e}");
        self.forget_old();
        let waiting: u64 = self.list.lock().unwrap().values().filter(|u| u.device == device && u.file.is_file()).map(|u| u.size).sum();
        let id = crate::random_token(16);
        let dir = self.dir.join(&id);
        std::fs::create_dir_all(&dir).map_err(cant)?;
        let mut partial = Partial(Some(dir.clone()));
        let file = dir.join(name);
        let mut out = std::fs::File::create(&file).map_err(cant)?;
        let mut size = 0u64;
        let mut data = body.into_data_stream();
        while let Some(piece) = std::future::poll_fn(|cx| std::pin::Pin::new(&mut data).poll_next(cx)).await {
            let piece = piece.map_err(|_| "The file didn't arrive whole. Try again.".to_string())?;
            size += piece.len() as u64;
            if size > FILE_MAX {
                return Err("That file is too big to send to the Hub (over 1 GB). Add it on the Hub's computer.".into());
            }
            if waiting + size > DEVICE_MAX {
                return Err("This computer sent the Hub too many files at once. Try again later.".into());
            }
            out.write_all(&piece).map_err(cant)?;
        }
        if size == 0 {
            return Err("That file is empty.".into());
        }
        partial.0 = None;
        self.list.lock().unwrap().insert(id.clone(), Upload { device: device.into(), file, size, until: Instant::now() + KEEP });
        Ok(format!("{TICKET}{id}"))
    }

    fn forget_old(&self) {
        let now = Instant::now();
        self.list.lock().unwrap().retain(|id, u| {
            let keep = u.until > now;
            if !keep {
                let _ = std::fs::remove_dir_all(self.dir.join(id));
            }
            keep
        });
    }

    fn file(&self, device: &str, ticket: &Value) -> Result<(String, Value), String> {
        let id = ticket.as_str().and_then(|t| t.strip_prefix(TICKET)).ok_or("Send the file to the Hub first.")?;
        let list = self.list.lock().unwrap();
        let u = list.get(id).filter(|u| u.device == device && u.until > Instant::now() && u.file.is_file()).ok_or(FILE_GONE)?;
        Ok((id.to_string(), Value::String(u.file.to_string_lossy().into_owned())))
    }

    /// Puts the files in place of the tickets. Refuses anything else, so a
    /// device can't name a file that is on the Hub's computer. Returns the
    /// ticket ids to delete once the command succeeds: none if it only looks.
    pub(crate) fn resolve(&self, device: &str, cmd: &str, args: &mut Value) -> Result<Vec<String>, String> {
        let Some((_, key)) = FILE_COMMANDS.iter().find(|(c, _)| *c == cmd) else { return Ok(Vec::new()) };
        // The app reads the inner arguments when there are any.
        let at = if args.get("args").is_some() { &mut args["args"] } else { args };
        match at.get_mut(*key) {
            Some(Value::Array(all)) => {
                let mut ids = Vec::with_capacity(all.len());
                for t in all {
                    let (id, path) = self.file(device, t)?;
                    *t = path;
                    ids.push(id);
                }
                Ok(if uses_up_files(cmd) { ids } else { Vec::new() })
            }
            Some(t) => {
                let (id, path) = self.file(device, t)?;
                *t = path;
                Ok(if uses_up_files(cmd) { vec![id] } else { Vec::new() })
            }
            None => Err("Send the file to the Hub first.".into()),
        }
    }

    /// Removes uploaded files after the command that used them has succeeded.
    pub(crate) fn consume(&self, ids: &[String]) {
        if ids.is_empty() {
            return;
        }
        let mut list = self.list.lock().unwrap();
        for id in ids {
            list.remove(id);
            let _ = std::fs::remove_dir_all(self.dir.join(id));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[tokio::test]
    async fn only_the_sender_can_use_a_file_and_never_a_path() {
        let dir = tempfile::tempdir().unwrap();
        let u = Uploads::new(dir.path().join("up"));
        let t = u.receive("a", "Clip.3mf", Body::from("solid")).await.unwrap();

        let mut ok = json!({ "path": t, "plan": {} });
        let ids = u.resolve("a", "vault_add", &mut ok).unwrap();
        assert_eq!(ids.len(), 1);
        let path = ok["path"].as_str().unwrap().to_string();
        assert!(path.ends_with("Clip.3mf"));
        assert_eq!(std::fs::read(&path).unwrap(), b"solid");

        assert_eq!(u.resolve("b", "vault_add", &mut json!({ "path": t })).unwrap_err(), FILE_GONE);
        for (cmd, args) in [
            ("vault_add", json!({ "path": path })),
            ("vault_add", json!({ "path": "/etc/hosts" })),
            ("vault_add", json!({})),
            ("vault_inspect", json!({ "path": ["/etc/hosts"] })),
            ("vault_add_files", json!({ "paths": [t, "/etc/hosts"] })),
            ("vault_add_files", json!({ "paths": "/etc/hosts" })),
            ("printer_print_start", json!({ "id": "p" })),
            ("printer_print_start", json!({ "path": t, "args": { "id": "p", "path": "/etc/hosts" } })),
        ] {
            let mut args = args;
            assert!(u.resolve("a", cmd, &mut args).is_err(), "{cmd} {args}");
        }
        // Commands without a file pass.
        assert!(u.resolve("a", "list_records", &mut json!({ "path": "x" })).unwrap().is_empty());
    }

    #[tokio::test]
    async fn looking_at_a_file_keeps_it_for_the_command_that_uses_it() {
        let dir = tempfile::tempdir().unwrap();
        let u = Uploads::new(dir.path().join("up"));
        for (look, then) in [("vault_inspect", "vault_add"), ("printer_print_info", "printer_print_start")] {
            let t = u.receive("a", "one.3mf", Body::from("one")).await.unwrap();
            let looked = u.resolve("a", look, &mut json!({ "path": t })).unwrap();
            u.consume(&looked);
            let used = u.resolve("a", then, &mut json!({ "path": t })).unwrap();
            assert_eq!(used.len(), 1, "{then}");
            u.consume(&used);
            assert_eq!(u.resolve("a", then, &mut json!({ "path": t })).unwrap_err(), FILE_GONE);
        }
    }

    #[tokio::test]
    async fn consumed_uploads_are_deleted_while_unconsumed_stay_for_retry() {
        let dir = tempfile::tempdir().unwrap();
        let at = dir.path().join("up");
        let u = Uploads::new(at.clone());
        let t1 = u.receive("a", "one.3mf", Body::from("one")).await.unwrap();
        let t2 = u.receive("a", "two.3mf", Body::from("two")).await.unwrap();

        // Resolving without consuming (e.g. command returned an error) keeps the file for another try.
        let mut first = json!({ "paths": [t1, t2] });
        let ids = u.resolve("a", "vault_add_files", &mut first).unwrap();
        assert_eq!(ids.len(), 2);
        let p1 = PathBuf::from(first["paths"][0].as_str().unwrap());
        let p2 = PathBuf::from(first["paths"][1].as_str().unwrap());
        assert!(p1.is_file() && p2.is_file());

        // Retry resolves the same tickets cleanly.
        let mut retry = json!({ "paths": [t1, t2] });
        let ids_again = u.resolve("a", "vault_add_files", &mut retry).unwrap();
        assert_eq!(ids_again, ids);

        // Once the command succeeds and consumes the tickets, files and directories are gone immediately.
        u.consume(&ids_again);
        assert!(!p1.exists() && !p2.exists());
        assert_eq!(std::fs::read_dir(&at).unwrap().count(), 0);
        assert_eq!(u.resolve("a", "vault_add", &mut json!({ "path": t1 })).unwrap_err(), FILE_GONE);
    }

    #[tokio::test]
    async fn nothing_is_left_of_an_empty_or_old_file() {
        let dir = tempfile::tempdir().unwrap();
        let at = dir.path().join("up");
        let u = Uploads::new(at.clone());
        assert!(u.receive("a", "x.stl", Body::empty()).await.is_err());
        assert_eq!(std::fs::read_dir(&at).unwrap().count(), 0);
        let t = u.receive("a", "x.stl", Body::from("x")).await.unwrap();
        u.list.lock().unwrap().values_mut().for_each(|x| x.until = Instant::now());
        assert_eq!(u.resolve("a", "vault_inspect", &mut json!({ "path": t })).unwrap_err(), FILE_GONE);
        u.forget_old();
        assert_eq!(std::fs::read_dir(&at).unwrap().count(), 0);
        u.receive("a", "x.stl", Body::from("x")).await.unwrap();
        Uploads::new(at.clone());
        assert!(!at.exists());
    }
}
