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

const INDEX_SCHEMA_VERSION: &str = "1";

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
             state TEXT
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
        "INSERT INTO meta (key, value) VALUES ('schema', ?1), ('library_id', ?2)",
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

struct PendingUpsert {
    path: String,
    kind: RecordKind,
    rec: StoredRecord,
    size: Option<i64>,
    mtime: Option<i64>,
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
    /// writes are never blocked by slow storage.
    pub fn reconcile(&self, store: &dyn Store, kinds: &[RecordKind]) -> Result<ReconcileStats> {
        let start = Instant::now();
        let mut stats = ReconcileStats::default();

        for &kind in kinds {
            let kind_str = kind.as_str();
            let dir = kind.dir();
            let dir_prefix = format!("{dir}%");

            // 1. Snapshot existing indexed rows & problem paths for this kind.
            let (existing_records, existing_problems) = {
                let conn = self.conn.lock().unwrap();
                let mut rec_map: HashMap<String, (Option<i64>, Option<i64>)> = HashMap::new();
                {
                    let mut stmt = conn
                        .prepare("SELECT path, size, mtime FROM records WHERE kind = ?1")
                        .map_err(db_err)?;
                    let rows = stmt
                        .query_map(params![kind_str], |r| {
                            Ok((r.get::<_, String>(0)?, r.get::<_, Option<i64>>(1)?, r.get::<_, Option<i64>>(2)?))
                        })
                        .map_err(db_err)?;
                    for row in rows {
                        let (p, s, m) = row.map_err(db_err)?;
                        rec_map.insert(p, (s, m));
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
            let mut problem_upserts: Vec<(String, String)> = Vec::new();

            for e in entries {
                if !e.path.ends_with(".json") {
                    continue;
                }
                stats.listed += 1;
                let name = e.path.rsplit('/').next().unwrap_or("");
                if is_sync_conflict_name(name) {
                    let msg = format!("{}: looks like a sync conflict copy made by your cloud drive", e.path);
                    problem_upserts.push((e.path.clone(), msg));
                    seen_problems.insert(e.path);
                    stats.problems += 1;
                    continue;
                }
                if let Some(m) = e.modified {
                    if let Some(&(Some(prev_size), Some(prev_mtime))) = existing_records.get(&e.path) {
                        if prev_size == e.size as i64 && prev_mtime == m as i64 {
                            seen_records.insert(e.path);
                            continue;
                        }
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
                        });
                    }
                    _ => {
                        let msg = format!("{}: not valid JSON", e.path);
                        problem_upserts.push((e.path.clone(), msg));
                        seen_problems.insert(e.path);
                        stats.problems += 1;
                    }
                }
            }

            let vanished_records: Vec<String> = existing_records
                .keys()
                .filter(|p| !seen_records.contains(*p))
                .cloned()
                .collect();
            let vanished_problems: Vec<String> = existing_problems
                .iter()
                .filter(|p| !seen_problems.contains(*p))
                .cloned()
                .collect();
            stats.removed += vanished_records.len();

            if upserts.is_empty()
                && problem_upserts.is_empty()
                && vanished_records.is_empty()
                && vanished_problems.is_empty()
            {
                continue;
            }

            // 3. Apply all changes for this kind in one transaction.
            let mut conn = self.conn.lock().unwrap();
            let tx = conn.transaction().map_err(db_err)?;
            {
                let mut upsert_rec = tx
                    .prepare(
                        "INSERT INTO records (path, kind, id, version, size, mtime, json, code, reagent, place, state)
                         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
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
                             state = excluded.state",
                    )
                    .map_err(db_err)?;
                let mut del_prob = tx.prepare("DELETE FROM problems WHERE path = ?1").map_err(db_err)?;
                for u in &upserts {
                    let id = str_field(&u.rec.record, "id");
                    let h = hot(u.kind, &u.rec.record);
                    let json = serde_json::to_string(&u.rec.record)
                        .map_err(|source| Error::Json { path: u.path.clone(), source })?;
                    upsert_rec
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
                        .map_err(db_err)?;
                    del_prob.execute(params![u.path]).map_err(db_err)?;
                }
            }
            {
                let mut upsert_prob = tx
                    .prepare(
                        "INSERT INTO problems (path, message) VALUES (?1, ?2)
                         ON CONFLICT(path) DO UPDATE SET message = excluded.message",
                    )
                    .map_err(db_err)?;
                let mut del_rec = tx.prepare("DELETE FROM records WHERE path = ?1").map_err(db_err)?;
                for (path, msg) in &problem_upserts {
                    upsert_prob.execute(params![path, msg]).map_err(db_err)?;
                    del_rec.execute(params![path]).map_err(db_err)?;
                }
            }
            {
                let mut del_rec = tx.prepare("DELETE FROM records WHERE path = ?1").map_err(db_err)?;
                for p in &vanished_records {
                    del_rec.execute(params![p]).map_err(db_err)?;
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

    /// Inserts or updates a single record in the index and clears any problem
    /// entry for its path.
    pub fn put(&self, kind: RecordKind, rec: &StoredRecord, size: u64, mtime: u128) -> Result<()> {
        let id = str_field(&rec.record, "id");
        let h = hot(kind, &rec.record);
        let json = serde_json::to_string(&rec.record)
            .map_err(|source| Error::Json { path: rec.path.clone(), source })?;
        let size_val = Some(size as i64);
        let mtime_val = if mtime == 0 { None } else { Some(mtime as i64) };
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO records (path, kind, id, version, size, mtime, json, code, reagent, place, state)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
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
                 state = excluded.state",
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
            ],
        )
        .map_err(db_err)?;
        conn.execute("DELETE FROM problems WHERE path = ?1", params![rec.path])
            .map_err(db_err)?;
        Ok(())
    }

    /// Removes a record (and any problem entry) at `path` from the index.
    pub fn remove(&self, path: &str) -> Result<()> {
        let conn = self.conn.lock().unwrap();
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
        let stats = lib.attach_index(idx).unwrap();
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
        // First reconcile captures real mtime/size from disk.
        lib.reconcile().unwrap();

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
}
