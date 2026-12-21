//! Durable per-destination disk queue with deduplication and cap enforcement.

use std::collections::{HashSet, VecDeque};
use std::fs::{self, OpenOptions};
use std::io::{self, BufRead, BufReader, Write};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::LogEvent;

/// Maximum queued events per destination before dropping the oldest.
pub const MAX_EVENTS: usize = 10_000;

/// Maximum queued bytes per destination (10 MB) before dropping the oldest.
pub const MAX_BYTES: usize = 10 * 1024 * 1024;

/// Maximum remembered sent event IDs per destination for deduplication.
const MAX_SEEN_IDS: usize = 20_000;

#[derive(Debug, Default, Serialize, Deserialize)]
struct QueueMeta {
    sent: u64,
    dropped: u64,
}

/// Disk-backed FIFO queue for one destination under `state_dir/forward/<dest_id>/`.
pub struct DiskQueue {
    dir: PathBuf,
    queue_path: PathBuf,
    seen_path: PathBuf,
    meta_path: PathBuf,
    entries: VecDeque<(LogEvent, usize)>,
    total_bytes: usize,
    queued_ids: HashSet<String>,
    seen_order: VecDeque<String>,
    seen_ids: HashSet<String>,
    sent: u64,
    dropped: u64,
}

impl DiskQueue {
    pub fn open(state_dir: &Path, dest_id: &str) -> io::Result<Self> {
        let dir = state_dir.join("forward").join(safe_dir_name(dest_id));
        fs::create_dir_all(&dir)?;
        let queue_path = dir.join("queue.jsonl");
        let seen_path = dir.join("seen.jsonl");
        let meta_path = dir.join("meta.json");

        let meta: QueueMeta = fs::read(&meta_path)
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default();

        let mut seen_order = VecDeque::new();
        let mut seen_ids = HashSet::new();
        if let Ok(f) = fs::File::open(&seen_path) {
            for line in BufReader::new(f).lines().map_while(Result::ok) {
                let id = line.trim().to_string();
                if !id.is_empty() && seen_ids.insert(id.clone()) {
                    seen_order.push_back(id);
                }
            }
            while seen_order.len() > MAX_SEEN_IDS {
                if let Some(old) = seen_order.pop_front() {
                    seen_ids.remove(&old);
                }
            }
        }

        let mut entries = VecDeque::new();
        let mut total_bytes = 0usize;
        let mut queued_ids = HashSet::new();
        if let Ok(f) = fs::File::open(&queue_path) {
            for line in BufReader::new(f).lines().map_while(Result::ok) {
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                if let Ok(ev) = serde_json::from_str::<LogEvent>(trimmed) {
                    if seen_ids.contains(&ev.id) || queued_ids.contains(&ev.id) {
                        continue;
                    }
                    let sz = trimmed.len() + 1;
                    queued_ids.insert(ev.id.clone());
                    total_bytes += sz;
                    entries.push_back((ev, sz));
                }
            }
        }

        let mut q = Self {
            dir,
            queue_path,
            seen_path,
            meta_path,
            entries,
            total_bytes,
            queued_ids,
            seen_order,
            seen_ids,
            sent: meta.sent,
            dropped: meta.dropped,
        };
        if q.enforce_caps() {
            let _ = q.rewrite_queue();
            let _ = q.save_meta();
        }
        Ok(q)
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn sent(&self) -> u64 {
        self.sent
    }

    pub fn dropped(&self) -> u64 {
        self.dropped
    }

    /// Pushes an event if its `id` has never been seen or queued for this destination.
    /// Returns `true` if enqueued, `false` if deduplicated.
    pub fn push(&mut self, event: LogEvent) -> io::Result<bool> {
        if self.seen_ids.contains(&event.id) || self.queued_ids.contains(&event.id) {
            return Ok(false);
        }
        let line = serde_json::to_string(&event)
            .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))?;
        let line_bytes = line.len() + 1;

        self.queued_ids.insert(event.id.clone());
        self.entries.push_back((event, line_bytes));
        self.total_bytes += line_bytes;

        let dropped_any = self.enforce_caps();
        if dropped_any {
            self.rewrite_queue()?;
            let _ = self.save_meta();
        } else {
            let mut f = OpenOptions::new()
                .create(true)
                .append(true)
                .open(&self.queue_path)?;
            f.write_all(line.as_bytes())?;
            f.write_all(b"\n")?;
            f.flush()?;
        }
        Ok(true)
    }

    pub fn peek(&self) -> Option<&LogEvent> {
        self.entries.front().map(|(e, _)| e)
    }

    /// Removes the head event after successful delivery and records its ID as seen.
    pub fn ack_front(&mut self) -> io::Result<()> {
        if let Some((ev, sz)) = self.entries.pop_front() {
            self.total_bytes = self.total_bytes.saturating_sub(sz);
            self.queued_ids.remove(&ev.id);
            self.sent += 1;
            self.record_seen(ev.id)?;
            self.rewrite_queue()?;
            let _ = self.save_meta();
        }
        Ok(())
    }

    fn enforce_caps(&mut self) -> bool {
        let mut dropped_any = false;
        while self.entries.len() > MAX_EVENTS
            || (self.entries.len() > 1 && self.total_bytes > MAX_BYTES)
        {
            if let Some((old, sz)) = self.entries.pop_front() {
                self.total_bytes = self.total_bytes.saturating_sub(sz);
                self.queued_ids.remove(&old.id);
                self.dropped += 1;
                dropped_any = true;
            } else {
                break;
            }
        }
        dropped_any
    }

    fn record_seen(&mut self, id: String) -> io::Result<()> {
        if !self.seen_ids.insert(id.clone()) {
            return Ok(());
        }
        self.seen_order.push_back(id.clone());
        if self.seen_order.len() > MAX_SEEN_IDS {
            while self.seen_order.len() > MAX_SEEN_IDS {
                if let Some(old) = self.seen_order.pop_front() {
                    self.seen_ids.remove(&old);
                }
            }
            self.rewrite_seen()?;
        } else {
            let mut f = OpenOptions::new()
                .create(true)
                .append(true)
                .open(&self.seen_path)?;
            f.write_all(id.as_bytes())?;
            f.write_all(b"\n")?;
            f.flush()?;
        }
        Ok(())
    }

    fn rewrite_queue(&self) -> io::Result<()> {
        let tmp = self.dir.join("queue.jsonl.tmp");
        {
            let mut f = fs::File::create(&tmp)?;
            for (ev, _) in &self.entries {
                let line = serde_json::to_string(ev)
                    .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))?;
                f.write_all(line.as_bytes())?;
                f.write_all(b"\n")?;
            }
            f.flush()?;
        }
        fs::rename(tmp, &self.queue_path)
    }

    fn rewrite_seen(&self) -> io::Result<()> {
        let tmp = self.dir.join("seen.jsonl.tmp");
        {
            let mut f = fs::File::create(&tmp)?;
            for id in &self.seen_order {
                f.write_all(id.as_bytes())?;
                f.write_all(b"\n")?;
            }
            f.flush()?;
        }
        fs::rename(tmp, &self.seen_path)
    }

    fn save_meta(&self) -> io::Result<()> {
        let tmp = self.dir.join("meta.json.tmp");
        let meta = QueueMeta {
            sent: self.sent,
            dropped: self.dropped,
        };
        fs::write(&tmp, serde_json::to_vec(&meta).unwrap_or_default())?;
        fs::rename(tmp, &self.meta_path)
    }
}

fn safe_dir_name(id: &str) -> String {
    let clean: String = id
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '-' | '_') {
                c
            } else {
                '_'
            }
        })
        .take(64)
        .collect();
    if clean.is_empty() {
        "default".to_string()
    } else {
        clean
    }
}
