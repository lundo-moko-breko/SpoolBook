//! Synthetic library benchmark: `cargo run --release -p spoolbook-core --example bench_library -- [--slow-ms N]`.
use std::fs;
use std::path::PathBuf;
use std::thread;
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use spoolbook_core::error::Result;
use spoolbook_core::index::Index;
use spoolbook_core::library::{Library, RecordKind};
use spoolbook_core::model::{BedTemp, Color, Drying, Fan, NozzleTemp, Place, Reagent, Spool, SpoolLocation, Weighing};
use spoolbook_core::store::{Entry, Expect, FolderStore, Store, Version};

const SPOOLS: usize = 500;
const REAGENTS: usize = 200;
const PLACES: usize = 50;
const JOURNAL: usize = 1000;
const LABELS: usize = 300;
const BATCH_SAVE: usize = 50;

/// Decorator that sleeps `delay` before every `list` and `read` to mimic a NAS.
struct SlowStore {
    inner: FolderStore,
    delay: Duration,
}

impl SlowStore {
    fn new(inner: FolderStore, delay: Duration) -> Self {
        Self { inner, delay }
    }

    fn pause(&self) {
        if !self.delay.is_zero() {
            thread::sleep(self.delay);
        }
    }
}

impl Store for SlowStore {
    fn list(&self, dir: &str) -> Result<Vec<Entry>> {
        self.pause();
        self.inner.list(dir)
    }

    fn read(&self, path: &str) -> Result<Option<Vec<u8>>> {
        self.pause();
        self.inner.read(path)
    }

    fn stat(&self, path: &str) -> Result<Option<Entry>> {
        self.inner.stat(path)
    }

    fn write(&self, path: &str, data: &[u8], expect: Expect) -> Result<Version> {
        self.inner.write(path, data, expect)
    }

    fn remove(&self, path: &str, expect: Expect) -> Result<()> {
        self.inner.remove(path, expect)
    }

    fn describe(&self) -> String {
        format!("SlowStore({:?}, {})", self.delay, self.inner.describe())
    }
}

struct TempDir(PathBuf);

impl TempDir {
    fn new() -> Self {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!("spoolbook-bench-{}-{nanos}", std::process::id()));
        fs::create_dir_all(&dir).expect("create temp bench dir");
        Self(dir)
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn parse_slow_ms() -> u64 {
    let mut args = std::env::args().skip(1);
    let mut slow_ms = 0u64;
    while let Some(arg) = args.next() {
        if arg == "--slow-ms" {
            let v = args.next().expect("--slow-ms requires a number");
            slow_ms = v.parse().expect("--slow-ms must be an integer >= 0");
        } else if let Some(rest) = arg.strip_prefix("--slow-ms=") {
            slow_ms = rest.parse().expect("--slow-ms must be an integer >= 0");
        } else if arg == "--index" {
            // handled by parse_index_flag
        } else {
            panic!("unknown argument: {arg} (usage: --slow-ms N [--index])");
        }
    }
    slow_ms
}

fn make_reagent(i: usize) -> Value {
    let brands = ["Bambu Lab", "Polymaker", "Prusament", "eSUN", "Sunlu", "Overture"];
    let families = ["PLA", "PETG", "ABS", "ASA", "TPU"];
    let brand = brands[i % brands.len()];
    let family = families[i % families.len()];
    let r = Reagent {
        id: format!("bench-reagent-{i:04}"),
        schema: 1,
        brand: brand.into(),
        name: format!("{family} Pro Series {i}"),
        family: family.into(),
        material: Some(family.into()),
        traits: vec!["matte".into(), "high-speed".into()],
        colors: vec![
            Color { name: "Black".into(), hex: Some("#1b1b1b".into()), extra: Default::default() },
            Color { name: "White".into(), hex: Some("#f4f4f1".into()), extra: Default::default() },
        ],
        diameter: Some(1.75),
        density: Some(1.24),
        nozzle_temp: Some(NozzleTemp { min: Some(195.0), max: Some(225.0), recommended: Some(210.0), first_layer: Some(215.0), extra: Default::default() }),
        bed_temp: Some(BedTemp { default: Some(60.0), textured_pei: Some(60.0), smooth_pei: Some(55.0), ..Default::default() }),
        max_volumetric_speed: Some(18.0),
        flow_ratio: Some(0.98),
        fan: Some(Fan { min: Some(60.0), max: Some(100.0), overhang: Some(100.0), extra: Default::default() }),
        drying: Some(Drying { temp: Some(55.0), hours: Some(6.0), max_c: None, extra: Default::default() }),
        needs_enclosure: Some(family == "ABS" || family == "ASA"),
        abrasive: Some(false),
        soluble: Some(false),
        notes: Some(format!("Synthetic benchmark reagent #{i}")),
        ..Default::default()
    };
    serde_json::to_value(r).unwrap()
}

fn make_place(i: usize) -> Value {
    let kinds = ["shelf", "dry_box", "humidity_bin", "dryer", "cabinet"];
    let p = Place {
        id: format!("place-{i:03}"),
        schema: 1,
        name: format!("Rack {} Bin {}", i / 10 + 1, i % 10 + 1),
        kind: kinds[i % kinds.len()].into(),
        slots: Some(8),
        storage: Some("desiccant".into()),
        humidity_pct: Some(22.0),
        notes: Some("Synthetic storage place".into()),
        extra: Default::default(),
    };
    serde_json::to_value(p).unwrap()
}

fn make_spool(i: usize) -> Value {
    let colors = [("Black", "#1b1b1b"), ("White", "#f4f4f1"), ("Blue", "#2a5fc9"), ("Red", "#c8312b"), ("Gray", "#8a8d91")];
    let (color, hex) = colors[i % colors.len()];
    let s = Spool {
        id: format!("bench-spool-{i:04}"),
        schema: 1,
        reagent_id: format!("bench-reagent-{:04}", i % REAGENTS),
        color: color.into(),
        hex: Some(hex.into()),
        weight_g: Some(1000.0),
        spool_weight_g: Some(215.0),
        remaining_g: Some(650.0 - (i % 400) as f64),
        gtin: Some(format!("00012345{:06}", i)),
        added: Some("2026-11-15".into()),
        opened: Some("2026-11-20".into()),
        emptied: None,
        moved: Some("2026-12-01".into()),
        dried: Some("2026-12-01".into()),
        location: Some(SpoolLocation {
            companion: None,
            feed: None,
            slot: None,
            place: Some(format!("place-{:03}", i % PLACES)),
        }),
        notes: Some(format!("Benchmark spool #{i}")),
        price: Some(19.99),
        weighings: vec![Weighing {
            at: "2026-12-01T12:00:00Z".into(),
            step: "check".into(),
            gross_g: 865.0,
            tare_g: Some(215.0),
            net_g: Some(650.0),
            source: "scale".into(),
            extra: Default::default(),
        }],
        extra: Default::default(),
    };
    serde_json::to_value(s).unwrap()
}

fn make_journal(i: usize) -> Value {
    json!({
        "id": format!("j-{i:05}"),
        "at": format!("2026-12-{:02}T{:02}:{:02}:00Z", (i % 20) + 1, (i / 60) % 24, i % 60),
        "links": {
            "spool": format!("bench-spool-{:04}", i % SPOOLS),
            "reagent": format!("bench-reagent-{:04}", i % REAGENTS)
        },
        "text": format!("Synthetic journal entry #{i}")
    })
}

fn label_code(mut n: usize) -> String {
    let alpha = spoolbook_core::model::LABEL_ALPHABET.as_bytes();
    let base = alpha.len();
    let mut out = [alpha[0]; 6];
    for slot in out.iter_mut().rev() {
        *slot = alpha[n % base];
        n /= base;
    }
    String::from_utf8(out.to_vec()).unwrap()
}

fn make_label(i: usize) -> Value {
    json!({
        "id": label_code(i),
        "created": "2026-12-01T10:00:00Z",
        "target": {
            "kind": "spool",
            "id": format!("bench-spool-{:04}", i % SPOOLS)
        },
        "printed": [{
            "at": "2026-12-01T10:05:00Z",
            "address": "spoolbook.home.arpa",
            "layout": "avery-5160"
        }]
    })
}

fn populate(dir: &PathBuf) {
    let lib = Library::open_or_create(Box::new(FolderStore::new(dir)), "Benchmark").expect("create library");
    let dev = "bench-device";
    for i in 0..REAGENTS {
        lib.save_record(RecordKind::Reagent, make_reagent(i), None, None, dev).unwrap();
    }
    for i in 0..PLACES {
        lib.save_record(RecordKind::Place, make_place(i), None, None, dev).unwrap();
    }
    for i in 0..SPOOLS {
        lib.save_record(RecordKind::Spool, make_spool(i), None, None, dev).unwrap();
    }
    for i in 0..JOURNAL {
        lib.save_record(RecordKind::Journal, make_journal(i), None, None, dev).unwrap();
    }
    for i in 0..LABELS {
        lib.save_record(RecordKind::Label, make_label(i), None, None, dev).unwrap();
    }
}

fn parse_index_flag() -> bool {
    std::env::args().any(|a| a == "--index")
}

fn main() {
    let slow_ms = parse_slow_ms();
    let use_index = parse_index_flag();
    let tmp = TempDir::new();
    populate(&tmp.0);

    let idx_tmp = TempDir::new();
    let db_path = idx_tmp.0.join("bench.sqlite");
    if use_index {
        // Seed the local SQLite index once (representing an already-indexed library before restart).
        let mut seed_lib = Library::open_or_create(Box::new(FolderStore::new(&tmp.0)), "Benchmark").expect("open seed library");
        let seed_idx = Index::open(&db_path, &seed_lib.info.id).expect("open seed index");
        seed_lib.attach_index(seed_idx).expect("seed reconcile");
    }

    let store = SlowStore::new(FolderStore::new(&tmp.0), Duration::from_millis(slow_ms));
    let mut lib = Library::open_or_create(Box::new(store), "Benchmark").expect("open library");

    let kinds = [
        ("spools", RecordKind::Spool),
        ("reagents", RecordKind::Reagent),
        ("places", RecordKind::Place),
        ("journal", RecordKind::Journal),
        ("labels", RecordKind::Label),
    ];

    let mode = if use_index { "with SQLite index" } else { "no index" };
    println!("Benchmark: --slow-ms {slow_ms} [{mode}] (500 spools, 200 reagents, 50 places, 1000 journal, 300 labels)");
    println!("{:<24} {:>8} {:>12} {:>12}", "Operation", "Count", "Cold (ms)", "Warm (ms)");
    println!("{:-<60}", "");

    if use_index {
        let t_att = Instant::now();
        let idx = Index::open(&db_path, &lib.info.id).expect("open index");
        let stats = lib.attach_index(idx).expect("attach index");
        let att_ms = t_att.elapsed().as_secs_f64() * 1000.0;
        println!("{:<24} {:>8} {:>12.2} {:>12}", "attach_index (reconcile)", stats.listed, att_ms, "-");
    }

    let mut cached_spools = Vec::new();
    for (name, kind) in kinds {
        let t_cold = Instant::now();
        let (recs, problems) = lib.list_records(kind).unwrap();
        let cold_ms = t_cold.elapsed().as_secs_f64() * 1000.0;
        assert!(problems.is_empty(), "{name}: unexpected problems: {problems:?}");

        let t_warm = Instant::now();
        let (recs2, _) = lib.list_records(kind).unwrap();
        let warm_ms = t_warm.elapsed().as_secs_f64() * 1000.0;
        assert_eq!(recs.len(), recs2.len());

        println!("{:<24} {:>8} {:>12.2} {:>12.2}", format!("list_records({name})"), recs.len(), cold_ms, warm_ms);
        if kind == RecordKind::Spool {
            cached_spools = recs;
        }
    }

    // Single save_record (update an existing spool)
    let first = &cached_spools[0];
    let mut rec = first.record.clone();
    rec["notes"] = json!("Updated single save");
    let t_one = Instant::now();
    let (p, v) = lib.save_record(RecordKind::Spool, rec, Some(&first.path), Some(first.version.clone()), "bench-device").unwrap();
    let one_ms = t_one.elapsed().as_secs_f64() * 1000.0;
    assert_eq!(p, first.path);
    assert_ne!(v, first.version);
    println!("{:<24} {:>8} {:>12.2} {:>12}", "save_record (single)", 1, one_ms, "-");

    // Batch save_records of 50 (updating 50 existing spools, matching Tauri save_many)
    let t_batch = Instant::now();
    for item in cached_spools.iter().skip(1).take(BATCH_SAVE) {
        let mut r = item.record.clone();
        r["notes"] = json!("Updated batch save");
        lib.save_record(RecordKind::Spool, r, Some(&item.path), Some(item.version.clone()), "bench-device").unwrap();
    }
    let batch_ms = t_batch.elapsed().as_secs_f64() * 1000.0;
    println!("{:<24} {:>8} {:>12.2} {:>12}", "save_records (batch)", BATCH_SAVE, batch_ms, "-");
}
