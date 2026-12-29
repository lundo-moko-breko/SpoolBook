//! Local SQLite index for a SpoolBook library.
//!
//! The JSON files in the library folder remain canonical. This index is a
//! local-only, rebuildable cache that speeds up cold start and record listing
//! (especially over a NAS or cloud-synced share). Deleting the database file is
//! always safe and only costs a rescan.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::Path;
use std::sync::Mutex;
use std::time::Instant;

use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use serde_json::Value;

use crate::error::{Error, Result};
use crate::library::{RecordKind, StoredRecord};
use crate::store::{is_sync_conflict_name, version_of, Store};

const INDEX_SCHEMA_VERSION: &str = "2";

fn db_err(e: rusqlite::Error) -> Error {
    Error::Index(e.to_string())
}

/// Statistics returned by [`Index::reconcile`].
#[derive(Debug, Clone, Default, Serialize)]
pub struct ReconcileStats {
    pub listed: usize,
    pub reread: usize,
    pub removed: usize,
    pub problems: usize,
    pub ms: u64,
}

/// Local SQLite index over a library's JSON records.
pub struct Index {
    conn: Mutex<Connection>,
}

struct HotColumns {
    code: Option<String>,
    reagent: Option<String>,
    place: Option<String>,
    state: Option<String>,
}

fn str_field(v: &Value, key: &str) -> Option<String> {
    v.get(key)
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
}

/// Extracts indexed "hot" columns for a record. All columns are nullable.
fn hot(kind: RecordKind, v: &Value) -> HotColumns {
    match kind {
        RecordKind::Spool => {
            let loc = v.get("location");
            let state = if str_field(v, "emptied").is_some() {
                Some("empty".to_string())
            } else if loc.and_then(|l| str_field(l, "companion")).is_some() {
                Some("loaded".to_string())
            } else if str_field(v, "opened").is_some() {
                Some("opened".to_string())
            } else {
                Some("sealed".to_string())
            };
            HotColumns {
                code: str_field(v, "gtin").or_else(|| str_field(v, "code")),
                reagent: str_field(v, "reagent_id"),
                place: loc.and_then(|l| str_field(l, "place")),
                state,
            }
        }
        RecordKind::Label => HotColumns {
            code: str_field(v, "id"),
            reagent: None,
            place: None,
            state: None,
        },
        RecordKind::Pack => HotColumns {
            code: str_field(v, "gtin").or_else(|| str_field(v, "code")),
            reagent: None,
            place: None,
            state: None,
        },
        RecordKind::StashFilament => HotColumns {
            code: None,
            reagent: str_field(v, "reagent_id"),
            place: None,
            state: None,
        },
        RecordKind::Journal => HotColumns {
            code: None,
            reagent: v.get("links").and_then(|l| str_field(l, "reagent")),
            place: None,
            state: None,
        },
        RecordKind::Attunement => HotColumns {
            code: None,
            reagent: str_field(v, "reagent_id").or_else(|| str_field(v, "reagent")),
            place: None,
            state: None,
        },
        RecordKind::Print => HotColumns {
            code: None,
            reagent: None,
            place: None,
            state: str_field(v, "outcome").or_else(|| str_field(v, "state")),
        },
        RecordKind::Notice => HotColumns {
            code: None,
            reagent: None,
            place: None,
            state: str_field(v, "state"),
        },
        RecordKind::AlertLog => HotColumns {
            code: None,
            reagent: None,
            place: v.get("about").and_then(|a| str_field(a, "printer")),
            state: str_field(v, "kind"),
        },
        RecordKind::Ticket => HotColumns {
            code: None,
            reagent: None,
            place: str_field(v, "companion"),
            state: str_field(v, "status"),
        },
        RecordKind::Maintenance => HotColumns {
            code: None,
            reagent: None,
            place: str_field(v, "companion"),
            state: Some(if v.get("paused").and_then(Value::as_bool).unwrap_or(false) {
                "paused".to_string()
            } else {
                "active".to_string()
            }),
        },
        RecordKind::Note => {
            let place = v.get("mentions").and_then(Value::as_array).and_then(|arr| {
                arr.iter().find_map(|m| {
                    if m.get("kind").and_then(Value::as_str) == Some("companion") {
                        str_field(m, "id")
                    } else {
                        None
                    }
                })
            });
            HotColumns {
                code: None,
                reagent: None,
                place,
                state: str_field(v, "kind"),
            }
        }
        RecordKind::ShoppingItem => {
            let state = if str_field(v, "deleted_at").is_some() {
                "deleted"
            } else if str_field(v, "bought_at").is_some() {
                "bought"
            } else if str_field(v, "ticked_at").is_some() {
                "ticked"
            } else {
                "open"
            };
            HotColumns {
                code: None,
                reagent: str_field(v, "reagent_id"),
                place: None,
                state: Some(state.to_string()),
            }
        }
        _ => HotColumns {
            code: None,
            reagent: None,
            place: None,
            state: None,
        },
    }
}

fn configure(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "PRAGMA journal_mode = WAL;
         PRAGMA synchronous = NORMAL;
         PRAGMA busy_timeout = 5000;",
    )
}

fn next_gen(conn: &Connection) -> rusqlite::Result<i64> {
    let cur: i64 = conn
        .query_row("SELECT CAST(value AS INTEGER) FROM meta WHERE key = 'gen'", [], |r| r.get(0))
        .optional()?
        .unwrap_or(0);
    let next = cur + 1;
    conn.execute(
        "INSERT INTO meta (key, value) VALUES ('gen', ?1)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![next.to_string()],
    )?;
    Ok(next)
}

fn init_or_rebuild(conn: &Connection, library_id: &str) -> rusqlite::Result<()> {
    let schema_ok = (|| -> rusqlite::Result<bool> {
        let has_meta: Option<String> = conn
            .query_row(
                "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'meta'",
                [],
                |r| r.get(0),
            )
            .optional()?;
        if has_meta.is_none() {
            return Ok(false);
        }
        let ver: Option<String> = conn
            .query_row("SELECT value FROM meta WHERE key = 'schema'", [], |r| r.get(0))
            .optional()?;
        let lib: Option<String> = conn
            .query_row("SELECT value FROM meta WHERE key = 'library_id'", [], |r| r.get(0))
            .optional()?;
        if ver.as_deref() != Some(INDEX_SCHEMA_VERSION) || lib.as_deref() != Some(library_id) {
            return Ok(false);
        }
        // Verify required tables exist.
        let has_records: Option<String> = conn
            .query_row(
                "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'records'",
                [],
                |r| r.get(0),
            )
            .optional()?;
        let has_problems: Option<String> = conn
            .query_row(
                "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'problems'",
                [],
                |r| r.get(0),
            )
            .optional()?;
        Ok(has_records.is_some() && has_problems.is_some())
    })()?;

    if schema_ok {
        return Ok(());
    }

    conn.execute_batch(
        "DROP TABLE IF EXISTS records;
         DROP TABLE IF EXISTS problems;
         DROP TABLE IF EXISTS meta;

         CREATE TABLE meta (
             key TEXT PRIMARY KEY,
             value TEXT
         );
         CREATE TABLE records (
             path TEXT PRIMARY KEY,
             kind TEXT NOT NULL,
             id TEXT,
             version TEXT NOT NULL,
             size INTEGER,
             mtime INTEGER,
             json TEXT NOT NULL,
             code TEXT,
             reagent TEXT,
             place TEXT,
             state TEXT,
             gen INTEGER NOT NULL DEFAULT 0
         );
         CREATE INDEX idx_records_kind ON records(kind);
         CREATE INDEX idx_records_code ON records(code);
         CREATE INDEX idx_records_reagent ON records(reagent);
         CREATE INDEX idx_records_place ON records(place);
         CREATE TABLE problems (
             path TEXT PRIMARY KEY,
             message TEXT
         );",
    )?;
    conn.execute(
        "INSERT INTO meta (key, value) VALUES ('schema', ?1), ('library_id', ?2), ('gen', '0')",
        params![INDEX_SCHEMA_VERSION, library_id],
    )?;
    Ok(())
}

fn remove_db_files(db_path: &Path) {
    let _ = fs::remove_file(db_path);
    let mut wal = db_path.as_os_str().to_os_string();
    wal.push("-wal");
    let _ = fs::remove_file(&wal);
    let mut shm = db_path.as_os_str().to_os_string();
    shm.push("-shm");
    let _ = fs::remove_file(&shm);
}

fn open_and_init(db_path: &Path, library_id: &str) -> rusqlite::Result<Connection> {
    let conn = Connection::open(db_path)?;
    configure(&conn)?;
    init_or_rebuild(&conn, library_id)?;
    Ok(conn)
}

struct SnapshotRow {
    size: Option<i64>,
    mtime: Option<i64>,
    gen: i64,
}

struct PendingUpsert {
    path: String,
    kind: RecordKind,
    rec: StoredRecord,
    size: Option<i64>,
    mtime: Option<i64>,
    /// `Some(g)` if this path existed at snapshot time with generation `g`,
    /// or `None` if it was absent at snapshot time (a newly discovered path).
    snapshot_gen: Option<i64>,
}

struct PendingProblem {
    path: String,
    message: String,
    snapshot_gen: Option<i64>,
}

impl Index {
    /// Opens the local SQLite index at `db_path`, creating it or dropping and
    /// rebuilding on a schema mismatch, library-id mismatch, or corruption.
    pub fn open(db_path: &Path, library_id: &str) -> Result<Index> {
        if let Some(parent) = db_path.parent() {
            fs::create_dir_all(parent).map_err(|e| Error::io(parent, e))?;
        }
        let conn = match open_and_init(db_path, library_id) {
            Ok(c) => c,
            Err(_) => {
                // Corrupt or unreadable database: remove and recreate from scratch.
                remove_db_files(db_path);
                open_and_init(db_path, library_id).map_err(db_err)?
            }
        };
        Ok(Index { conn: Mutex::new(conn) })
    }

    /// Reconciles the index against `store` for the given `kinds`.
    ///
    /// Lists each kind's directory, compares file size and mtime against stored
    /// rows, re-reads only changed or new files, removes vanished paths, and
    /// records sync-conflict copies and invalid JSON in `problems`.
    ///
    /// All store I/O happens outside the SQLite lock so concurrent reads and
    /// writes are never blocked by slow storage. Each row carries a monotonic
    /// `gen` counter bumped on `put`/`remove`; the apply transaction guards
    /// updates and deletes with `WHERE gen = <snapshot_gen>` and uses
    /// `INSERT OR IGNORE` for newly discovered paths, so a concurrent save or
    /// delete that landed during the read phase is never undone.
    pub fn reconcile(&self, store: &dyn Store, kinds: &[RecordKind]) -> Result<ReconcileStats> {
        self.reconcile_with_hook(store, kinds, || {})
    }

    fn reconcile_with_hook<F>(&self, store: &dyn Store, kinds: &[RecordKind], mut before_apply: F) -> Result<ReconcileStats>
    where
        F: FnMut(),
    {
        let start = Instant::now();
        let mut stats = ReconcileStats::default();

        for &kind in kinds {
            let kind_str = kind.as_str();
            let dir = kind.dir();
            let dir_prefix = format!("{dir}%");

            // 1. Snapshot existing indexed rows (with gen) & problem paths for this kind.
            let (existing_records, existing_problems) = {
                let conn = self.conn.lock().unwrap();
                let mut rec_map: HashMap<String, SnapshotRow> = HashMap::new();
                {
                    let mut stmt = conn
                        .prepare("SELECT path, size, mtime, gen FROM records WHERE kind = ?1")
                        .map_err(db_err)?;
                    let rows = stmt
                        .query_map(params![kind_str], |r| {
                            Ok((
                                r.get::<_, String>(0)?,
                                SnapshotRow {
                                    size: r.get::<_, Option<i64>>(1)?,
                                    mtime: r.get::<_, Option<i64>>(2)?,
                                    gen: r.get::<_, i64>(3)?,
                                },
                            ))
                        })
                        .map_err(db_err)?;
                    for row in rows {
                        let (p, snap) = row.map_err(db_err)?;
                        rec_map.insert(p, snap);
                    }
                }
                let mut prob_set: HashSet<String> = HashSet::new();
                {
                    let mut stmt = conn
                        .prepare("SELECT path FROM problems WHERE path LIKE ?1")
                        .map_err(db_err)?;
                    let rows = stmt
                        .query_map(params![dir_prefix], |r| r.get::<_, String>(0))
                        .map_err(db_err)?;
                    for row in rows {
                        prob_set.insert(row.map_err(db_err)?);
                    }
                }
                (rec_map, prob_set)
            };

            // 2. List & read from store without holding the DB lock.
            let entries = store.list(dir.trim_end_matches('/'))?;
            let mut seen_records: HashSet<String> = HashSet::new();
            let mut seen_problems: HashSet<String> = HashSet::new();
            let mut upserts: Vec<PendingUpsert> = Vec::new();
            let mut problem_upserts: Vec<PendingProblem> = Vec::new();

            for e in entries {
                if !e.path.ends_with(".json") {
                    continue;
                }
                stats.listed += 1;
                let snap = existing_records.get(&e.path);
                let name = e.path.rsplit('/').next().unwrap_or("");
                if is_sync_conflict_name(name) {
                    let msg = format!("{}: looks like a sync conflict copy made by your cloud drive", e.path);
                    problem_upserts.push(PendingProblem {
                        path: e.path.clone(),
                        message: msg,
                        snapshot_gen: snap.map(|s| s.gen),
                    });
                    seen_problems.insert(e.path);
                    stats.problems += 1;
                    continue;
                }
                if let (Some(m), Some(s)) = (e.modified, snap) {
                    if s.size == Some(e.size as i64) && s.mtime == Some(m as i64) {
                        seen_records.insert(e.path);
                        continue;
                    }
                }
                let Some(bytes) = store.read(&e.path)? else {
                    continue;
                };
                stats.reread += 1;
                match serde_json::from_slice::<Value>(&bytes) {
                    Ok(record @ Value::Object(_)) => {
                        let rec = StoredRecord {
                            path: e.path.clone(),
                            version: version_of(&bytes),
                            record,
                        };
                        let (size, mtime) = match e.modified {
                            Some(m) if bytes.len() as u64 == e.size => (Some(e.size as i64), Some(m as i64)),
                            _ => (None, None),
                        };
                        seen_records.insert(e.path.clone());
                        upserts.push(PendingUpsert {
                            path: e.path,
                            kind,
                            rec,
                            size,
                            mtime,
                            snapshot_gen: snap.map(|s| s.gen),
                        });
                    }
                    _ => {
                        let msg = format!("{}: not valid JSON", e.path);
                        problem_upserts.push(PendingProblem {
                            path: e.path.clone(),
                            message: msg,
                            snapshot_gen: snap.map(|s| s.gen),
                        });
                        seen_problems.insert(e.path);
                        stats.problems += 1;
                    }
                }
            }

            let vanished_records: Vec<(String, i64)> = existing_records
                .iter()
                .filter(|(p, _)| !seen_records.contains(*p))
                .map(|(p, s)| (p.clone(), s.gen))
                .collect();
            let vanished_problems: Vec<String> = existing_problems
                .iter()
                .filter(|p| !seen_problems.contains(*p))
                .cloned()
                .collect();

            // Test hook runs right between the unlocked read phase and the apply transaction.
            before_apply();

            if upserts.is_empty()
                && problem_upserts.is_empty()
                && vanished_records.is_empty()
                && vanished_problems.is_empty()
            {
                continue;
            }

            // 3. Apply all changes for this kind in one transaction, guarded by `gen`.
            let mut conn = self.conn.lock().unwrap();
            let tx = conn.transaction().map_err(db_err)?;
            {
                let mut update_rec = tx
                    .prepare(
                        "UPDATE records SET
                             kind = ?2,
                             id = ?3,
                             version = ?4,
                             size = ?5,
                             mtime = ?6,
                             json = ?7,
                             code = ?8,
                             reagent = ?9,
                             place = ?10,
                             state = ?11
                         WHERE path = ?1 AND gen = ?12",
                    )
                    .map_err(db_err)?;
                let mut insert_rec = tx
                    .prepare(
                        "INSERT OR IGNORE INTO records
                             (path, kind, id, version, size, mtime, json, code, reagent, place, state, gen)
                         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, 0)",
                    )
                    .map_err(db_err)?;
                let mut del_prob = tx.prepare("DELETE FROM problems WHERE path = ?1").map_err(db_err)?;
                for u in &upserts {
                    let id = str_field(&u.rec.record, "id");
                    let h = hot(u.kind, &u.rec.record);
                    let json = serde_json::to_string(&u.rec.record)
                        .map_err(|source| Error::Json { path: u.path.clone(), source })?;
                    let applied = match u.snapshot_gen {
                        Some(snap_gen) => update_rec
                            .execute(params![
                                u.path,
                                u.kind.as_str(),
                                id,
                                u.rec.version,
                                u.size,
                                u.mtime,
                                json,
                                h.code,
                                h.reagent,
                                h.place,
                                h.state,
                                snap_gen,
                            ])
                            .map_err(db_err)?,
                        None => insert_rec
                            .execute(params![
                                u.path,
                                u.kind.as_str(),
                                id,
                                u.rec.version,
                                u.size,
                                u.mtime,
                                json,
                                h.code,
                                h.reagent,
                                h.place,
                                h.state,
                            ])
                            .map_err(db_err)?,
                    };
                    if applied > 0 {
                        del_prob.execute(params![u.path]).map_err(db_err)?;
                    }
                }
            }
            {
                let mut del_rec_gen = tx
                    .prepare("DELETE FROM records WHERE path = ?1 AND gen = ?2")
                    .map_err(db_err)?;
                let mut has_rec = tx
                    .prepare("SELECT 1 FROM records WHERE path = ?1")
                    .map_err(db_err)?;
                let mut upsert_prob = tx
                    .prepare(
                        "INSERT INTO problems (path, message) VALUES (?1, ?2)
                         ON CONFLICT(path) DO UPDATE SET message = excluded.message",
                    )
                    .map_err(db_err)?;
                for prob in &problem_upserts {
                    if let Some(snap_gen) = prob.snapshot_gen {
                        del_rec_gen.execute(params![prob.path, snap_gen]).map_err(db_err)?;
                    }
                    let still_has_rec = has_rec
                        .query_row(params![prob.path], |r| r.get::<_, i64>(0))
                        .optional()
                        .map_err(db_err)?
                        .is_some();
                    if !still_has_rec {
                        upsert_prob.execute(params![prob.path, prob.message]).map_err(db_err)?;
                    }
                }
            }
            {
                let mut del_rec = tx
                    .prepare("DELETE FROM records WHERE path = ?1 AND gen = ?2")
                    .map_err(db_err)?;
                for (p, snap_gen) in &vanished_records {
                    let deleted = del_rec.execute(params![p, snap_gen]).map_err(db_err)?;
                    stats.removed += deleted;
                }
            }
            {
                let mut del_prob = tx.prepare("DELETE FROM problems WHERE path = ?1").map_err(db_err)?;
                for p in &vanished_problems {
                    del_prob.execute(params![p]).map_err(db_err)?;
                }
            }
            tx.commit().map_err(db_err)?;
        }

        stats.ms = start.elapsed().as_millis() as u64;
        Ok(stats)
    }

    /// Returns all indexed records of `kind` (sorted by path) and any problems
    /// recorded under `kind`'s directory.
    pub fn list(&self, kind: RecordKind) -> Result<(Vec<StoredRecord>, Vec<String>)> {
        let conn = self.conn.lock().unwrap();
        let mut records = Vec::new();
        {
            let mut stmt = conn
                .prepare("SELECT path, version, json FROM records WHERE kind = ?1 ORDER BY path")
                .map_err(db_err)?;
            let rows = stmt
                .query_map(params![kind.as_str()], |r| {
                    Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?))
                })
                .map_err(db_err)?;
            for row in rows {
                let (path, version, json) = row.map_err(db_err)?;
                let record: Value = serde_json::from_str(&json)
                    .map_err(|source| Error::Json { path: path.clone(), source })?;
                records.push(StoredRecord { path, version, record });
            }
        }
        let mut problems = Vec::new();
        {
            let dir_prefix = format!("{}%", kind.dir());
            let mut stmt = conn
                .prepare("SELECT message FROM problems WHERE path LIKE ?1 ORDER BY path")
                .map_err(db_err)?;
            let rows = stmt
                .query_map(params![dir_prefix], |r| r.get::<_, String>(0))
                .map_err(db_err)?;
            for row in rows {
                problems.push(row.map_err(db_err)?);
            }
        }
        Ok((records, problems))
    }

    /// The first record of `kind` with this id, as [`Index::list`] orders them.
    pub fn find(&self, kind: RecordKind, id: &str) -> Result<Option<StoredRecord>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn
            .prepare_cached("SELECT path, version, json FROM records WHERE kind = ?1 AND id = ?2 ORDER BY path LIMIT 1")
            .map_err(db_err)?;
        let mut rows = stmt.query(params![kind.as_str(), id]).map_err(db_err)?;
        let Some(r) = rows.next().map_err(db_err)? else { return Ok(None) };
        let path: String = r.get(0).map_err(db_err)?;
        let version: String = r.get(1).map_err(db_err)?;
        let json: String = r.get(2).map_err(db_err)?;
        let record = serde_json::from_str(&json).map_err(|source| Error::Json { path: path.clone(), source })?;
        Ok(Some(StoredRecord { path, version, record }))
    }

    /// Inserts or updates a single record in the index, bumps `gen`, and clears
    /// any problem entry for its path.
    pub fn put(&self, kind: RecordKind, rec: &StoredRecord, size: u64, mtime: u128) -> Result<()> {
        let id = str_field(&rec.record, "id");
        let h = hot(kind, &rec.record);
        let json = serde_json::to_string(&rec.record)
            .map_err(|source| Error::Json { path: rec.path.clone(), source })?;
        let size_val = Some(size as i64);
        let mtime_val = if mtime == 0 { None } else { Some(mtime as i64) };
        let conn = self.conn.lock().unwrap();
        let gen = next_gen(&conn).map_err(db_err)?;
        conn.execute(
            "INSERT INTO records (path, kind, id, version, size, mtime, json, code, reagent, place, state, gen)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)
             ON CONFLICT(path) DO UPDATE SET
                 kind = excluded.kind,
                 id = excluded.id,
                 version = excluded.version,
                 size = excluded.size,
                 mtime = excluded.mtime,
                 json = excluded.json,
                 code = excluded.code,
                 reagent = excluded.reagent,
                 place = excluded.place,
                 state = excluded.state,
                 gen = excluded.gen",
            params![
                rec.path,
                kind.as_str(),
                id,
                rec.version,
                size_val,
                mtime_val,
                json,
                h.code,
                h.reagent,
                h.place,
                h.state,
                gen,
            ],
        )
        .map_err(db_err)?;
        conn.execute("DELETE FROM problems WHERE path = ?1", params![rec.path])
            .map_err(db_err)?;
        Ok(())
    }

    /// Removes a record (and any problem entry) at `path` from the index and
    /// bumps `gen`.
    pub fn remove(&self, path: &str) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        let _ = next_gen(&conn).map_err(db_err)?;
        conn.execute("DELETE FROM records WHERE path = ?1", params![path])
            .map_err(db_err)?;
        conn.execute("DELETE FROM problems WHERE path = ?1", params![path])
            .map_err(db_err)?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::library::Library;
    use crate::store::FolderStore;
    use serde_json::json;
    use tempfile::tempdir;

    fn sample_place(id: &str, name: &str) -> Value {
        json!({
            "id": id,
            "name": name,
            "kind": "shelf"
        })
    }

    fn sample_spool(id: &str, color: &str) -> Value {
        json!({
            "id": id,
            "reagent_id": "inland-pla",
            "color": color,
            "weight_g": 1000.0,
            "remaining_g": 800.0
        })
    }

    #[test]
    fn delete_db_reopen_and_schema_mismatch_rebuilds() {
        let lib_dir = tempdir().unwrap();
        let idx_dir = tempdir().unwrap();
        let db_path = idx_dir.path().join("idx.sqlite");

        let mut lib = Library::open_or_create(Box::new(FolderStore::new(lib_dir.path())), "Test").unwrap();
        lib.save_record(RecordKind::Place, sample_place("shelf-a", "Shelf A"), None, None, "dev1").unwrap();
        lib.save_record(RecordKind::Spool, sample_spool("sp-1", "Black"), None, None, "dev1").unwrap();

        let idx = Index::open(&db_path, &lib.info.id).unwrap();
        let find = |lib: &Library, id: &str| lib.find_record(RecordKind::Place, id).unwrap().map(|r| r.record);
        let without = find(&lib, "shelf-a");
        let stats = lib.attach_index(idx).unwrap();
        assert!(without.is_some());
        assert_eq!(find(&lib, "shelf-a"), without);
        assert_eq!(find(&lib, "sp-1"), None);
        assert_eq!(stats.listed, 2);
        assert_eq!(stats.reread, 2);
        assert_eq!(lib.list_records(RecordKind::Place).unwrap().0.len(), 1);
        assert_eq!(lib.list_records(RecordKind::Spool).unwrap().0.len(), 1);

        // Delete the DB and reopen: same records come back.
        drop(lib);
        remove_db_files(&db_path);
        assert!(!db_path.exists());

        let mut lib2 = Library::open_or_create(Box::new(FolderStore::new(lib_dir.path())), "Test").unwrap();
        let idx2 = Index::open(&db_path, &lib2.info.id).unwrap();
        let stats2 = lib2.attach_index(idx2).unwrap();
        assert_eq!(stats2.listed, 2);
        assert_eq!(stats2.reread, 2);
        assert_eq!(lib2.list_records(RecordKind::Place).unwrap().0[0].record["name"], "Shelf A");
        assert_eq!(lib2.list_records(RecordKind::Spool).unwrap().0[0].record["color"], "Black");

        // Force a schema mismatch in meta, reopen -> rebuilds cleanly.
        drop(lib2);
        {
            let conn = Connection::open(&db_path).unwrap();
            conn.execute("UPDATE meta SET value = '999' WHERE key = 'schema'", []).unwrap();
        }
        let mut lib3 = Library::open_or_create(Box::new(FolderStore::new(lib_dir.path())), "Test").unwrap();
        let idx3 = Index::open(&db_path, &lib3.info.id).unwrap();
        // Freshly rebuilt DB has 0 rows until attach_index reconciles.
        assert_eq!(idx3.list(RecordKind::Spool).unwrap().0.len(), 0);
        let stats3 = lib3.attach_index(idx3).unwrap();
        assert_eq!(stats3.reread, 2);
        assert_eq!(lib3.list_records(RecordKind::Spool).unwrap().0.len(), 1);
    }

    #[test]
    fn external_edit_delete_and_sync_conflict_show_up_on_reconcile() {
        let lib_dir = tempdir().unwrap();
        let idx_dir = tempdir().unwrap();
        let db_path = idx_dir.path().join("idx.sqlite");

        let mut lib = Library::open_or_create(Box::new(FolderStore::new(lib_dir.path())), "Test").unwrap();
        let idx = Index::open(&db_path, &lib.info.id).unwrap();
        lib.attach_index(idx).unwrap();

        let (p1, _) = lib.save_record(RecordKind::Place, sample_place("bin-1", "Bin One"), None, None, "dev1").unwrap();
        let (p2, _) = lib.save_record(RecordKind::Place, sample_place("bin-2", "Bin Two"), None, None, "dev1").unwrap();
        // Save stored real size + mtime via Store::stat, so reconcile does 0 rereads.
        let clean_stats = lib.reconcile().unwrap().unwrap();
        assert_eq!(clean_stats.reread, 0);

        // 1. Edit bin-1 behind the index (different size so mtime granularity can't hide it).
        let full_p1 = lib_dir.path().join(&p1);
        let edited = json!({ "id": "bin-1", "name": "Bin One (Renamed Externally)", "kind": "dry_box" });
        fs::write(&full_p1, serde_json::to_vec_pretty(&edited).unwrap()).unwrap();

        // 2. Delete bin-2 behind the index.
        fs::remove_file(lib_dir.path().join(&p2)).unwrap();

        // 3. Drop a sync-conflict copy.
        let conflict_path = lib_dir.path().join("stash/places/bin-1 (1).json");
        fs::write(&conflict_path, b"{}").unwrap();

        let stats = lib.reconcile().unwrap().unwrap();
        assert_eq!(stats.reread, 1);
        assert_eq!(stats.removed, 1);
        assert_eq!(stats.problems, 1);

        let (places, problems) = lib.list_records(RecordKind::Place).unwrap();
        assert_eq!(places.len(), 1);
        assert_eq!(places[0].record["name"], "Bin One (Renamed Externally)");
        assert_eq!(problems.len(), 1);
        assert!(problems[0].contains("sync conflict"));
    }

    #[test]
    fn stale_version_is_refused_against_disk_even_when_index_differs() {
        let lib_dir = tempdir().unwrap();
        let idx_dir = tempdir().unwrap();
        let db_path = idx_dir.path().join("idx.sqlite");

        let mut lib = Library::open_or_create(Box::new(FolderStore::new(lib_dir.path())), "Test").unwrap();
        let idx = Index::open(&db_path, &lib.info.id).unwrap();
        lib.attach_index(idx).unwrap();

        let (path, v1) = lib.save_record(RecordKind::Place, sample_place("rack-1", "Rack 1"), None, None, "dev1").unwrap();

        // Case A: File on disk is newer than the index (edited behind index).
        let disk_rec = json!({ "id": "rack-1", "name": "Rack 1 (Disk)", "kind": "shelf" });
        let disk_bytes = serde_json::to_vec_pretty(&disk_rec).unwrap();
        fs::write(lib_dir.path().join(&path), &disk_bytes).unwrap();
        let v_disk = version_of(&disk_bytes);

        let err = lib.save_record(
            RecordKind::Place,
            sample_place("rack-1", "Rack 1 (Stale)"),
            Some(&path),
            Some(v1.clone()),
            "dev1",
        );
        assert!(matches!(err, Err(Error::Changed(_))), "expected Changed, got {err:?}");

        // Conflict should have refreshed the index row from disk.
        let (places, _) = lib.list_records(RecordKind::Place).unwrap();
        assert_eq!(places[0].version, v_disk);
        assert_eq!(places[0].record["name"], "Rack 1 (Disk)");

        // Case B: Index row is manually given a fake newer version while disk still has v_disk.
        {
            let conn = Connection::open(&db_path).unwrap();
            conn.execute(
                "UPDATE records SET version = 'fake-newer-version' WHERE path = ?1",
                params![path],
            )
            .unwrap();
        }
        let err2 = lib.save_record(
            RecordKind::Place,
            sample_place("rack-1", "Rack 1 (Fake)"),
            Some(&path),
            Some("fake-newer-version".to_string()),
            "dev1",
        );
        assert!(matches!(err2, Err(Error::Changed(_))), "expected Changed against disk, got {err2:?}");
    }

    #[test]
    fn two_libraries_with_separate_indexes_converge_after_reconcile() {
        let lib_dir = tempdir().unwrap();
        let idx_dir_a = tempdir().unwrap();
        let idx_dir_b = tempdir().unwrap();

        let mut lib_a = Library::open_or_create(Box::new(FolderStore::new(lib_dir.path())), "Shared").unwrap();
        let idx_a = Index::open(&idx_dir_a.path().join("a.sqlite"), &lib_a.info.id).unwrap();
        lib_a.attach_index(idx_a).unwrap();

        let mut lib_b = Library::open_or_create(Box::new(FolderStore::new(lib_dir.path())), "Shared").unwrap();
        let idx_b = Index::open(&idx_dir_b.path().join("b.sqlite"), &lib_b.info.id).unwrap();
        lib_b.attach_index(idx_b).unwrap();

        lib_a.save_record(RecordKind::Spool, sample_spool("spool-from-a", "Red"), None, None, "dev-a").unwrap();
        lib_b.save_record(RecordKind::Spool, sample_spool("spool-from-b", "Blue"), None, None, "dev-b").unwrap();

        lib_a.reconcile().unwrap();
        lib_b.reconcile().unwrap();

        let a_spools = lib_a.list_records(RecordKind::Spool).unwrap().0;
        let b_spools = lib_b.list_records(RecordKind::Spool).unwrap().0;
        assert_eq!(a_spools.len(), 2);
        assert_eq!(b_spools.len(), 2);
        assert_eq!(a_spools[0].path, b_spools[0].path);
        assert_eq!(a_spools[1].path, b_spools[1].path);
    }

    #[test]
    fn reconcile_race_preserves_concurrent_update_and_new_record() {
        let lib_dir = tempdir().unwrap();
        let idx_dir = tempdir().unwrap();
        let db_path = idx_dir.path().join("idx.sqlite");
        let store = FolderStore::new(lib_dir.path());

        let lib = Library::open_or_create(Box::new(FolderStore::new(lib_dir.path())), "Race").unwrap();
        let idx = Index::open(&db_path, &lib.info.id).unwrap();

        // Seed one existing record on disk (v1) and index it.
        let (p_existing, _v1) = lib
            .save_record(RecordKind::Place, sample_place("shelf-1", "Shelf v1"), None, None, "dev1")
            .unwrap();
        idx.reconcile(&store, &[RecordKind::Place]).unwrap();

        // Simulate an external edit on disk so reconcile will re-read `shelf-1` as "Shelf external".
        let ext_bytes = serde_json::to_vec_pretty(&sample_place("shelf-1", "Shelf external (longer)")).unwrap();
        fs::write(lib_dir.path().join(&p_existing), &ext_bytes).unwrap();

        // Also seed a record in the index whose file was removed on disk, then recreated in the gap!
        let ghost_path = "stash/places/ghost.json";
        let ghost_v0 = StoredRecord {
            path: ghost_path.to_string(),
            version: "v0".to_string(),
            record: sample_place("ghost", "Ghost v0"),
        };
        idx.put(RecordKind::Place, &ghost_v0, 10, 1).unwrap();

        let mut saved_v2: Option<StoredRecord> = None;
        let mut saved_new: Option<StoredRecord> = None;
        let mut saved_ghost_v2: Option<StoredRecord> = None;

        // Run reconcile with a hook between the unlocked read phase and the apply transaction.
        idx.reconcile_with_hook(&store, &[RecordKind::Place], || {
            // 1. Concurrent update to existing `shelf-1` lands after reconcile read older bytes.
            let v2 = lib
                .save_record_full(
                    RecordKind::Place,
                    sample_place("shelf-1", "Shelf v2 (concurrent save)"),
                    Some(&p_existing),
                    None,
                    "dev1",
                )
                .unwrap();
            idx.put(RecordKind::Place, &v2, 99, 0).unwrap();
            saved_v2 = Some(v2);

            // 2. Concurrent brand-new record created after `store.list()` ran.
            let fresh = lib
                .save_record_full(
                    RecordKind::Place,
                    sample_place("brand-new", "Brand New (concurrent save)"),
                    None,
                    None,
                    "dev1",
                )
                .unwrap();
            idx.put(RecordKind::Place, &fresh, 99, 0).unwrap();
            saved_new = Some(fresh);

            // 3. Concurrent save recreating `ghost.json` (which was absent during `store.list()`).
            let ghost_new = lib
                .save_record_full(
                    RecordKind::Place,
                    sample_place("ghost", "Ghost v2 (recreated)"),
                    None,
                    None,
                    "dev1",
                )
                .unwrap();
            idx.put(RecordKind::Place, &ghost_new, 99, 0).unwrap();
            saved_ghost_v2 = Some(ghost_new);
        })
        .unwrap();

        let (places, _) = idx.list(RecordKind::Place).unwrap();
        let by_path: HashMap<String, StoredRecord> =
            places.into_iter().map(|r| (r.path.clone(), r)).collect();

        // 1. Concurrent update survived (not overwritten by older read bytes).
        let got_v2 = by_path.get(&p_existing).expect("existing record must remain");
        assert_eq!(got_v2.version, saved_v2.unwrap().version);
        assert_eq!(got_v2.record["name"], "Shelf v2 (concurrent save)");

        // 2. Concurrent brand-new record survived (not deleted or lost).
        let expected_new = saved_new.unwrap();
        let got_new = by_path.get(&expected_new.path).expect("brand-new record must survive");
        assert_eq!(got_new.version, expected_new.version);
        assert_eq!(got_new.record["name"], "Brand New (concurrent save)");

        // 3. Concurrent save on a path absent from `list` survived (not deleted by vanished cleanup).
        let expected_ghost = saved_ghost_v2.unwrap();
        let got_ghost = by_path.get(ghost_path).expect("recreated ghost record must survive");
        assert_eq!(got_ghost.version, expected_ghost.version);
        assert_eq!(got_ghost.record["name"], "Ghost v2 (recreated)");
    }

    #[test]
    fn ticket_hot_columns_track_status_and_companion() {
        let v = json!({
            "id": "clog-1",
            "schema": 1,
            "title": "Hotend clog",
            "status": "open",
            "kind": "break_fix",
            "companion": "kobra-s1",
            "down": true,
            "opened_at": "2026-12-20T20:00:00Z"
        });
        let cols = hot(RecordKind::Ticket, &v);
        assert_eq!(cols.state.as_deref(), Some("open"));
        assert_eq!(cols.place.as_deref(), Some("kobra-s1"));
        assert_eq!(cols.code, None);
        assert_eq!(cols.reagent, None);

        let lib_dir = tempdir().unwrap();
        let idx_dir = tempdir().unwrap();
        let db_path = idx_dir.path().join("idx.sqlite");
        let mut lib = Library::open_or_create(Box::new(FolderStore::new(lib_dir.path())), "Test").unwrap();
        let idx = Index::open(&db_path, &lib.info.id).unwrap();
        lib.attach_index(idx).unwrap();
        let (path, _) = lib.save_record(RecordKind::Ticket, v, None, None, "dev1").unwrap();
        let conn = Connection::open(&db_path).unwrap();
        let (state, place): (Option<String>, Option<String>) = conn
            .query_row("SELECT state, place FROM records WHERE path = ?1", [path], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap();
        assert_eq!(state.as_deref(), Some("open"));
        assert_eq!(place.as_deref(), Some("kobra-s1"));
    }

    #[test]
    fn alert_log_hot_columns_track_printer_and_kind() {
        let v = json!({
            "id": "error-kobra-s1-benchy--20261221T080500",
            "schema": 1,
            "notice": "error-kobra-s1-benchy",
            "kind": "printer_error",
            "level": "critical",
            "title": "Kobra reports an error",
            "at": "2026-12-21T08:05:00Z",
            "cleared_at": "2026-12-21T08:12:00Z",
            "how": "logged",
            "about": { "printer": "kobra-s1", "file": "benchy.gcode" },
            "journal": "2026-12-21-ab12"
        });
        let cols = hot(RecordKind::AlertLog, &v);
        assert_eq!(cols.place.as_deref(), Some("kobra-s1"));
        assert_eq!(cols.state.as_deref(), Some("printer_error"));
        assert_eq!(cols.code, None);
        assert_eq!(cols.reagent, None);

        let lib_dir = tempdir().unwrap();
        let idx_dir = tempdir().unwrap();
        let db_path = idx_dir.path().join("idx.sqlite");
        let mut lib = Library::open_or_create(Box::new(FolderStore::new(lib_dir.path())), "Test").unwrap();
        let idx = Index::open(&db_path, &lib.info.id).unwrap();
        lib.attach_index(idx).unwrap();
        let (path, _) = lib.save_record(RecordKind::AlertLog, v, None, None, "dev1").unwrap();
        assert_eq!(path, "alert-log/2026/error-kobra-s1-benchy--20261221T080500.json");
        let conn = Connection::open(&db_path).unwrap();
        let (state, place): (Option<String>, Option<String>) = conn
            .query_row("SELECT state, place FROM records WHERE path = ?1", [&path], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap();
        assert_eq!(state.as_deref(), Some("printer_error"));
        assert_eq!(place.as_deref(), Some("kobra-s1"));

        let (listed, problems) = lib.list_records(RecordKind::AlertLog).unwrap();
        assert!(problems.is_empty());
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].path, path);
    }

    #[test]
    fn maintenance_hot_columns_track_companion_and_paused_state() {
        let active = json!({
            "id": "h2d-clean-plate",
            "schema": 1,
            "companion": "h2d",
            "task": "Clean build plate",
            "every": { "prints": 15 },
            "paused": false
        });
        let cols = hot(RecordKind::Maintenance, &active);
        assert_eq!(cols.place.as_deref(), Some("h2d"));
        assert_eq!(cols.state.as_deref(), Some("active"));

        let paused = json!({
            "id": "h2d-belt-tension",
            "schema": 1,
            "companion": "h2d",
            "task": "Check belt tension",
            "every": { "hours": 300 },
            "paused": true
        });
        let cols_p = hot(RecordKind::Maintenance, &paused);
        assert_eq!(cols_p.place.as_deref(), Some("h2d"));
        assert_eq!(cols_p.state.as_deref(), Some("paused"));

        let lib_dir = tempdir().unwrap();
        let idx_dir = tempdir().unwrap();
        let db_path = idx_dir.path().join("idx.sqlite");
        let mut lib = Library::open_or_create(Box::new(FolderStore::new(lib_dir.path())), "Test").unwrap();
        let idx = Index::open(&db_path, &lib.info.id).unwrap();
        lib.attach_index(idx).unwrap();
        let (p1, _) = lib.save_record(RecordKind::Maintenance, active, None, None, "dev1").unwrap();
        let (p2, _) = lib.save_record(RecordKind::Maintenance, paused, None, None, "dev1").unwrap();

        let conn = Connection::open(&db_path).unwrap();
        let (s1, pl1): (Option<String>, Option<String>) = conn
            .query_row("SELECT state, place FROM records WHERE path = ?1", [&p1], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap();
        assert_eq!(s1.as_deref(), Some("active"));
        assert_eq!(pl1.as_deref(), Some("h2d"));
        let (s2, pl2): (Option<String>, Option<String>) = conn
            .query_row("SELECT state, place FROM records WHERE path = ?1", [&p2], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap();
        assert_eq!(s2.as_deref(), Some("paused"));
        assert_eq!(pl2.as_deref(), Some("h2d"));
    }

    #[test]
    fn note_hot_columns_track_kind_and_first_printer_mention() {
        let with_printer = json!({
            "id": "hotend-swap",
            "schema": 1,
            "kind": "article",
            "title": "Hotend swap",
            "body": "Swapped on @[Kobra](companion:kobra-s1) and @[H2D](companion:h2d)",
            "mentions": [
                { "kind": "reagent", "id": "sunlu-petg" },
                { "kind": "companion", "id": "kobra-s1" },
                { "kind": "companion", "id": "h2d" }
            ],
            "visibility": "private"
        });
        let cols = hot(RecordKind::Note, &with_printer);
        assert_eq!(cols.state.as_deref(), Some("article"));
        assert_eq!(cols.place.as_deref(), Some("kobra-s1"));
        assert_eq!(cols.code, None);
        assert_eq!(cols.reagent, None);

        let without_printer = json!({
            "id": "petg-notes",
            "schema": 1,
            "kind": "note",
            "title": "PETG notes",
            "body": "Keep dry",
            "mentions": [{ "kind": "reagent", "id": "sunlu-petg" }],
            "visibility": "private"
        });
        let cols2 = hot(RecordKind::Note, &without_printer);
        assert_eq!(cols2.state.as_deref(), Some("note"));
        assert_eq!(cols2.place, None);

        let lib_dir = tempdir().unwrap();
        let idx_dir = tempdir().unwrap();
        let db_path = idx_dir.path().join("idx.sqlite");
        let mut lib = Library::open_or_create(Box::new(FolderStore::new(lib_dir.path())), "Test").unwrap();
        let idx = Index::open(&db_path, &lib.info.id).unwrap();
        lib.attach_index(idx).unwrap();
        let (p1, _) = lib.save_record(RecordKind::Note, with_printer, None, None, "dev1").unwrap();
        let (p2, _) = lib.save_record(RecordKind::Note, without_printer, None, None, "dev1").unwrap();

        let conn = Connection::open(&db_path).unwrap();
        let (s1, pl1): (Option<String>, Option<String>) = conn
            .query_row("SELECT state, place FROM records WHERE path = ?1", [&p1], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap();
        assert_eq!(s1.as_deref(), Some("article"));
        assert_eq!(pl1.as_deref(), Some("kobra-s1"));
        let (s2, pl2): (Option<String>, Option<String>) = conn
            .query_row("SELECT state, place FROM records WHERE path = ?1", [&p2], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap();
        assert_eq!(s2.as_deref(), Some("note"));
        assert_eq!(pl2, None);
    }
}
