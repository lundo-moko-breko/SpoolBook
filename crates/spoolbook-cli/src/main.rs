//! `spoolbook` command line tools.
//!
//!   spoolbook import-orca <orca resources/profiles> <out dir> --ref <tag> [--commit <sha>] [--control <csv>]
//!   spoolbook check-lore <lore dir>
//!   spoolbook dump-lore <lore dir> <out dir>   (preview data for UI work in a browser)
//!   spoolbook scry <address[:port]> [--history]   (read a Klipper printer's live status once; read-only)
//!   spoolbook anycubic-listen <address> [minutes] [--all]   (show what an Anycubic printer in LAN Mode hears and says, secrets hidden)
//!   spoolbook sensors ble-scan [--seconds 30] [--all]   (listen passively for Bluetooth hygrometers)

use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::process::ExitCode;

use spoolbook_core::library::to_pretty;
use spoolbook_core::lore::{load_reagents, Layer, Source};
use spoolbook_core::orca::{import, ProfileSet, SourceInfo};
use spoolbook_core::slug::slugify;
use spoolbook_core::store::FolderStore;

mod plugin;

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let res = match args.first().map(String::as_str) {
        Some("import-orca") => import_orca(&args[1..]),
        Some("check-lore") => check_lore(&args[1..]),
        Some("dump-lore") => dump_lore(&args[1..]),
        Some("scry") => scry(&args[1..]),
        Some("anycubic-listen") => anycubic_listen(&args[1..]),
        Some("sensors") => sensors(&args[1..]),
        Some("plugin") => plugin::run(&args[1..]),
        _ => Err(format!("{USAGE}\n{}", plugin::USAGE)),
    };
    match res {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("{e}");
            ExitCode::FAILURE
        }
    }
}

const USAGE: &str = "usage:
  spoolbook import-orca <orca resources/profiles> <out dir> --ref <tag> [--commit <sha>] [--control <printer-control.csv>]
  spoolbook check-lore <lore dir>
  spoolbook dump-lore <lore dir> <out dir>
  spoolbook scry <address[:port]> [--history]
  spoolbook anycubic-listen <address> [minutes] [--all]
  spoolbook sensors ble-scan [--seconds 30] [--all]";

fn flag(args: &[String], name: &str) -> Option<String> {
    args.iter().position(|a| a == name).and_then(|i| args.get(i + 1)).cloned()
}

fn import_orca(args: &[String]) -> Result<(), String> {
    let (Some(src), Some(out)) = (args.first(), args.get(1)) else { return Err(USAGE.into()) };
    let tag = flag(args, "--ref").ok_or("--ref <tag> is required, e.g. --ref v2.5.3")?;
    let commit = flag(args, "--commit");
    let control = match flag(args, "--control") {
        Some(p) => read_control_csv(Path::new(&p))?,
        None => HashMap::new(),
    };

    let set = ProfileSet::load(Path::new(src)).map_err(|e| e.to_string())?;
    let result = import(&set, &SourceInfo { tag: tag.clone(), commit: commit.clone() }, &control);

    let out = PathBuf::from(out);
    let reagents_dir = out.join("reagents");
    if reagents_dir.exists() {
        // The snapshot is generated; replace it wholesale so removed profiles disappear.
        std::fs::remove_dir_all(&reagents_dir).map_err(|e| format!("{}: {e}", reagents_dir.display()))?;
    }
    for r in &result.reagents {
        let brand = slugify(&r.brand);
        let path = reagents_dir.join(if brand.is_empty() { "other".into() } else { brand }).join(format!("{}.json", r.id));
        write(&path, &to_pretty(r).map_err(|e| e.to_string())?)?;
    }
    let catalog = serde_json::json!({
        "schema": 1,
        "source": { "name": "OrcaSlicer bundled profiles", "url": "https://github.com/SoftFever/OrcaSlicer", "ref": tag, "commit": commit },
        "printers": result.printers,
    });
    write(&out.join("printers.json"), &to_pretty(&catalog).map_err(|e| e.to_string())?)?;

    let brands: std::collections::BTreeSet<_> = result.printers.iter().map(|p| p.brand.as_str()).collect();
    let fil_brands: std::collections::BTreeSet<_> = result.reagents.iter().map(|r| r.brand.as_str()).collect();
    println!(
        "Imported {} reagents ({} brands) and {} printers ({} brands) from OrcaSlicer {tag}.",
        result.reagents.len(),
        fil_brands.len(),
        result.printers.len(),
        brands.len()
    );
    if !result.warnings.is_empty() {
        println!("{} warnings:", result.warnings.len());
        for w in result.warnings.iter().take(30) {
            println!("  {w}");
        }
    }
    Ok(())
}

fn write(path: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    }
    std::fs::write(path, bytes).map_err(|e| format!("{}: {e}", path.display()))
}

/// Reads vendor,model,...,control_methods rows. Handles quoted fields.
fn read_control_csv(path: &Path) -> Result<HashMap<(String, String), String>, String> {
    let text = std::fs::read_to_string(path).map_err(|e| format!("{}: {e}", path.display()))?;
    let mut lines = text.lines();
    let header = parse_csv_line(lines.next().unwrap_or_default());
    let col = |name: &str| header.iter().position(|h| h == name).ok_or(format!("{}: no {name} column", path.display()));
    let (v, m, c) = (col("vendor")?, col("model")?, col("control_methods")?);
    let mut map = HashMap::new();
    for line in lines.filter(|l| !l.trim().is_empty()) {
        let f = parse_csv_line(line);
        if let (Some(vendor), Some(model), Some(ctrl)) = (f.get(v), f.get(m), f.get(c)) {
            if !ctrl.is_empty() {
                map.insert((vendor.clone(), model.clone()), ctrl.clone());
            }
        }
    }
    Ok(map)
}

fn parse_csv_line(line: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut quoted = false;
    let mut chars = line.chars().peekable();
    while let Some(ch) = chars.next() {
        match (ch, quoted) {
            ('"', true) if chars.peek() == Some(&'"') => {
                cur.push('"');
                chars.next();
            }
            ('"', _) => quoted = !quoted,
            (',', false) => out.push(std::mem::take(&mut cur)),
            _ => cur.push(ch),
        }
    }
    out.push(cur);
    out
}

fn check_lore(args: &[String]) -> Result<(), String> {
    let dir = args.first().ok_or(USAGE)?;
    let store = FolderStore::new(dir);
    let loaded = load_reagents(&bundled_layers(&store)).map_err(|e| e.to_string())?;
    let merged = loaded.reagents.iter().filter(|r| r.hits.len() > 1).count();
    println!("{} reagents ({merged} with more than one layer).", loaded.reagents.len());
    for i in &loaded.issues {
        println!("  {:?} {}: {}", i.layer, i.path, i.message);
    }
    if loaded.issues.is_empty() {
        Ok(())
    } else {
        Err(format!("{} problems found", loaded.issues.len()))
    }
}

fn bundled_layers(store: &FolderStore) -> Vec<Source<'_>> {
    vec![
        Source { layer: Layer::Core, store, dir: "core".into() },
        Source { layer: Layer::Catalog, store, dir: "catalog".into() },
        Source { layer: Layer::Community, store, dir: "community".into() },
    ]
}

fn dump_lore(args: &[String]) -> Result<(), String> {
    let (Some(dir), Some(out)) = (args.first(), args.get(1)) else { return Err(USAGE.into()) };
    let store = FolderStore::new(dir);
    let loaded = load_reagents(&bundled_layers(&store)).map_err(|e| e.to_string())?;
    let out = Path::new(out);
    write(&out.join("reagents.json"), &serde_json::to_vec(&loaded).map_err(|e| e.to_string())?)?;
    let printers = spoolbook_core::lore::printer_catalog(Path::new(dir))?;
    write(&out.join("printers.json"), &serde_json::to_vec(&printers).map_err(|e| e.to_string())?)?;
    println!("Wrote {} reagents and the printer catalog to {}", loaded.reagents.len(), out.display());
    Ok(())
}


/// Shows what an Anycubic printer in LAN Mode hears and says (commands from
/// Anycubic Slicer Next included), with secrets hidden. Prints one JSON line per message.
fn anycubic_listen(args: &[String]) -> Result<(), String> {
    let host = args.first().ok_or(USAGE)?;
    let minutes: u64 = args.get(1).and_then(|m| m.parse().ok()).unwrap_or(5);
    // --all: the printer's routine status reports too (stages, temperatures).
    let all = args.iter().any(|a| a == "--all");
    eprintln!("Listening to {host} for {minutes} min. Start a print from Anycubic Slicer Next now.");
    spoolbook_scrying::anycubic::listen(host, minutes * 60, |topic, v| {
        if !all && v.get("action").and_then(|a| a.as_str()) == Some("report") && !topic.contains("/web/") && !topic.contains("/slicer/") {
            return; // routine status
        }
        println!("{}", serde_json::json!({"topic": topic, "message": v}));
    })
}

/// Reads a Klipper (Moonraker) printer once and prints what SpoolBook sees.
fn scry(args: &[String]) -> Result<(), String> {
    let host = args.first().filter(|a| !a.starts_with("--")).ok_or(USAGE)?;
    let c = spoolbook_scrying::moonraker::Client::new(host);
    let (mut o, mut m) = (None, None);
    let live = c.live(&mut o, &mut m);
    println!("{}", serde_json::to_string_pretty(&live).map_err(|e| e.to_string())?);
    if args.iter().any(|a| a == "--history") {
        println!("{}", serde_json::to_string_pretty(&c.history(10)?).map_err(|e| e.to_string())?);
    }
    Ok(())
}

fn sensors(args: &[String]) -> Result<(), String> {
    match args.first().map(String::as_str) {
        Some("ble-scan") => ble_scan(&args[1..]),
        _ => Err(USAGE.to_string()),
    }
}

fn parse_ble_scan_args(args: &[String]) -> Result<(u64, bool), String> {
    let mut seconds: u64 = 30;
    let mut all = false;
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--all" => all = true,
            "--seconds" => {
                let val = args
                    .get(i + 1)
                    .ok_or_else(|| "--seconds requires a positive integer".to_string())?;
                seconds = val
                    .parse::<u64>()
                    .map_err(|_| format!("invalid --seconds value: {val}"))?;
                i += 1;
            }
            s if s.starts_with("--seconds=") => {
                let val = &s["--seconds=".len()..];
                seconds = val
                    .parse::<u64>()
                    .map_err(|_| format!("invalid --seconds value: {val}"))?;
            }
            other => return Err(format!("unknown flag: {other}\n{USAGE}")),
        }
        i += 1;
    }
    Ok((seconds, all))
}

fn format_hex(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        use std::fmt::Write;
        let _ = write!(&mut out, "{b:02X}");
    }
    out
}

fn format_heard_line(heard: &spoolbook_sensors::scan::Heard) -> String {
    let name = heard.name.as_deref().unwrap_or("-");
    let rssi = heard
        .rssi
        .map(|r| format!("{r} dBm"))
        .unwrap_or_else(|| "-".into());

    if let Some(ref r) = heard.reading {
        let temp = r
            .temp_c
            .map(|t| format!("{t:.2} °C"))
            .unwrap_or_else(|| "-".into());
        let rh = r
            .rh
            .map(|h| format!("{h:.2} %RH"))
            .unwrap_or_else(|| "-".into());
        let batt = r
            .battery_pct
            .map(|b| format!("batt {b}%"))
            .unwrap_or_else(|| "batt -".into());
        format!("{name}  {}  {}  {temp}  {rh}  {batt}  RSSI {rssi}", heard.id, r.model)
    } else if let spoolbook_sensors::BleDecode::Encrypted(hint) = heard.raw.decode {
        format!("{name}  {}  [encrypted]  RSSI {rssi}  ({hint})", heard.id)
    } else {
        let mut parts: Vec<String> = Vec::new();
        for (cid, data) in &heard.raw.manufacturer_data {
            parts.push(format!("mfg 0x{cid:04X}:{}", format_hex(data)));
        }
        for (uuid, data) in &heard.raw.service_data {
            parts.push(format!("svc 0x{uuid:04X}:{}", format_hex(data)));
        }
        format!("{name}  {}  [undecoded]  RSSI {rssi}  {}", heard.id, parts.join(" "))
    }
}

/// Passively listens for BLE hygrometer advertisements and prints one deduped,
/// refreshed line per sensor.
fn ble_scan(args: &[String]) -> Result<(), String> {
    let (seconds, all) = parse_ble_scan_args(args)?;
    eprintln!("Listening passively for Bluetooth sensors for {seconds} s...");

    // Track the last rendered line per peripheral ID so repeated identical
    // advertisements don't flood output while updates refresh cleanly.
    let mut last_line: BTreeMap<String, String> = BTreeMap::new();
    let mut heard_any_decoded = false;

    spoolbook_sensors::scan::scan_for(seconds, |heard| {
        let is_decoded = heard.reading.is_some()
            || matches!(heard.raw.decode, spoolbook_sensors::BleDecode::Encrypted(_));
        if !is_decoded && !all {
            return;
        }
        if heard.reading.is_some() {
            heard_any_decoded = true;
        }
        let line = format_heard_line(&heard);
        if last_line.get(&heard.id).map(String::as_str) != Some(line.as_str()) {
            println!("{line}");
            last_line.insert(heard.id.clone(), line);
        }
    })?;

    if !heard_any_decoded && !all {
        eprintln!("No supported Bluetooth hygrometers heard in {seconds} s. Re-run with --all to inspect raw advertisements.");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::time::SystemTime;

    #[test]
    fn csv() {
        assert_eq!(
            super::parse_csv_line(r#"a,"b, c","say ""hi""",,"#),
            vec!["a", "b, c", r#"say "hi""#, "", ""]
        );
    }

    #[test]
    fn ble_scan_arg_parsing() {
        assert_eq!(super::parse_ble_scan_args(&[]).unwrap(), (30, false));
        assert_eq!(
            super::parse_ble_scan_args(&["--seconds".into(), "15".into(), "--all".into()]).unwrap(),
            (15, true)
        );
        assert_eq!(
            super::parse_ble_scan_args(&["--seconds=10".into()]).unwrap(),
            (10, false)
        );
        assert!(super::parse_ble_scan_args(&["--seconds".into()]).is_err());
        assert!(super::parse_ble_scan_args(&["--bogus".into()]).is_err());
    }

    #[test]
    fn ble_scan_line_formatting() {
        let decoded = spoolbook_sensors::scan::Heard {
            id: "uuid-1".into(),
            name: Some("Govee_H5074_C0A6".into()),
            rssi: Some(-58),
            reading: Some(spoolbook_sensors::BleReading {
                model: "Govee H5074",
                temp_c: Some(23.51),
                rh: Some(59.53),
                battery_pct: Some(100),
            }),
            raw: spoolbook_sensors::scan::RawAdvert {
                decode: spoolbook_sensors::BleDecode::Unknown,
                service_data: vec![],
                manufacturer_data: vec![(0xEC88, vec![0x00, 0x2F, 0x09, 0x41, 0x17, 0x64, 0x02])],
            },
            at: SystemTime::UNIX_EPOCH,
        };
        let line = super::format_heard_line(&decoded);
        assert!(line.contains("Govee_H5074_C0A6"));
        assert!(line.contains("Govee H5074"));
        assert!(line.contains("23.51 °C"));
        assert!(line.contains("59.53 %RH"));
        assert!(line.contains("batt 100%"));
        assert!(line.contains("-58 dBm"));

        let undecoded = spoolbook_sensors::scan::Heard {
            id: "uuid-2".into(),
            name: None,
            rssi: Some(-77),
            reading: None,
            raw: spoolbook_sensors::scan::RawAdvert {
                decode: spoolbook_sensors::BleDecode::Unknown,
                service_data: vec![(0xFE9F, vec![0xAA, 0xBB])],
                manufacturer_data: vec![(0x004C, vec![0x02, 0x15])],
            },
            at: SystemTime::UNIX_EPOCH,
        };
        let raw_line = super::format_heard_line(&undecoded);
        assert!(raw_line.contains("[undecoded]"));
        assert!(raw_line.contains("mfg 0x004C:0215"));
        assert!(raw_line.contains("svc 0xFE9F:AABB"));
    }
}
