//! Times the reads a window reload does: `cargo run --release -p spoolbook-core --example timing -- <lore dir> [library dir]`.
use spoolbook_core::library::{Library, RecordKind};
use spoolbook_core::lore::{load_reagents, printer_catalog, Layer, Source};
use spoolbook_core::store::FolderStore;
use std::time::Instant;

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let lore = std::path::PathBuf::from(&args[0]);
    let bundled = FolderStore::new(&lore);
    let lib = args.get(1).map(|p| Library::open_or_create(Box::new(FolderStore::new(p)), "Timing").unwrap());
    for round in 1..=3 {
        let t = Instant::now();
        let mut sources = vec![
            Source { layer: Layer::Core, store: &bundled, dir: "core".into() },
            Source { layer: Layer::Catalog, store: &bundled, dir: "catalog".into() },
            Source { layer: Layer::Community, store: &bundled, dir: "community".into() },
        ];
        if let Some(l) = &lib {
            sources.push(Source { layer: Layer::Personal, store: l.store(), dir: "reagents".into() });
        }
        let loaded = load_reagents(&sources).unwrap();
        let t_load = t.elapsed();
        let t2 = Instant::now();
        let json = serde_json::to_vec(&loaded).unwrap();
        let t_ser = t2.elapsed();
        let t3 = Instant::now();
        let cat = printer_catalog(&lore).unwrap();
        let t_cat = t3.elapsed();
        let cat_len = serde_json::to_vec(&cat).unwrap().len();
        let t4 = Instant::now();
        let mut n = 0;
        if let Some(l) = &lib {
            for k in [RecordKind::Companion, RecordKind::StashFilament, RecordKind::Spool, RecordKind::Place, RecordKind::Setting, RecordKind::Label, RecordKind::Journal, RecordKind::Pack] {
                n += l.list_records(k).unwrap().0.len();
            }
        }
        let t_list = t4.elapsed();
        println!(
            "round {round}: reagents {} ({:.1} MB) load {:?} + json {:?}; printers {:.1} MB {:?}; library {n} records {:?}",
            loaded.reagents.len(),
            json.len() as f64 / 1e6,
            t_load,
            t_ser,
            cat_len as f64 / 1e6,
            t_cat,
            t_list
        );
    }
}
