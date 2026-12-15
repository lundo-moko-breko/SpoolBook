//! What a sliced file says it needs: its filaments (material, color, grams),
//! the print time, the plate and the printer it was sliced for. Reads the
//! `.gcode.3mf` the Orca family exports (Metadata/slice_info.config, else the
//! plate's G-code header) and plain `.gcode` (its header comments).

use serde::{Deserialize, Serialize};

use crate::project::{unzip, zip_names};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
pub struct SlicedFilament {
    /// The file's filament number, from 0 (the slicer's filament 1 is 0).
    pub index: u32,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub material: String,
    /// `#rrggbb`.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub color: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub grams: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub meters: Option<f64>,
    /// The slicer's filament preset id, where it says (e.g. "GFL99").
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preset_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
pub struct SlicedInfo {
    /// `gcode.3mf` or `gcode`.
    pub kind: String,
    /// The filaments this plate uses (unused ones left out).
    pub filaments: Vec<SlicedFilament>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub plate: Option<u32>,
    /// Estimated print time, seconds.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub time_s: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub total_g: Option<f64>,
    /// The printer preset or model it was sliced for, where the file says.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub printer: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub nozzle: Option<f64>,
    /// A plate thumbnail (PNG data URL), where the file has one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thumbnail: Option<String>,
}

/// Reads a sliced file. `name` decides the kind; the bytes are checked too.
pub fn read_sliced(name: &str, bytes: &[u8]) -> Result<SlicedInfo, String> {
    let lower = name.to_ascii_lowercase();
    let zipped = bytes.starts_with(b"PK\x03\x04");
    if zipped {
        if !lower.ends_with(".3mf") {
            return Err("That file is a zip but not a sliced .gcode.3mf.".into());
        }
        return read_3mf(bytes);
    }
    if lower.ends_with(".3mf") {
        return Err("That .3mf isn't readable.".into());
    }
    if !(lower.ends_with(".gcode") || lower.ends_with(".gco") || lower.ends_with(".g")) {
        return Err("Choose a sliced file: .gcode.3mf or .gcode.".into());
    }
    let text = String::from_utf8_lossy(&bytes[..bytes.len().min(4 << 20)]).into_owned();
    let tail = if bytes.len() > 4 << 20 { String::from_utf8_lossy(&bytes[bytes.len() - (1 << 20)..]).into_owned() } else { String::new() };
    let mut info = from_gcode(&format!("{text}\n{tail}"));
    info.kind = "gcode".into();
    Ok(info)
}

fn attr(tag: &str, key: &str) -> Option<String> {
    let pat = format!(" {key}=\"");
    let at = tag.find(&pat)? + pat.len();
    let end = tag[at..].find('"')?;
    Some(tag[at..at + end].replace("&amp;", "&").replace("&quot;", "\"").replace("&lt;", "<").replace("&gt;", ">"))
}

fn meta(block: &str, key: &str) -> Option<String> {
    let pat = format!("key=\"{key}\"");
    let at = block.find(&pat)?;
    let tag_end = block[at..].find('>')? + at;
    attr(&block[at - 1..tag_end], "value")
}

fn hex_color(c: &str) -> String {
    let c = c.trim().trim_start_matches('#');
    if (c.len() == 6 || c.len() == 8) && c.chars().all(|x| x.is_ascii_hexdigit()) {
        format!("#{}", c[..6].to_ascii_lowercase())
    } else {
        String::new()
    }
}

fn read_3mf(bytes: &[u8]) -> Result<SlicedInfo, String> {
    let names = zip_names(bytes).ok_or("That .3mf isn't readable.")?;
    let gcodes: Vec<&String> = names.iter().filter(|n| n.starts_with("Metadata/plate_") && n.ends_with(".gcode")).collect();
    if gcodes.is_empty() {
        return Err("This .3mf hasn't been sliced: export it from the slicer with \"Export plate sliced file\" (.gcode.3mf).".into());
    }
    let mut info = SlicedInfo { kind: "gcode.3mf".into(), ..Default::default() };
    if let Some(cfg) = unzip(bytes, "Metadata/slice_info.config").and_then(|b| String::from_utf8(b).ok()) {
        // The first plate that has G-code (an exported plate file has one).
        if let Some(start) = cfg.find("<plate>") {
            let end = cfg[start..].find("</plate>").map(|e| start + e).unwrap_or(cfg.len());
            let plate = &cfg[start..end];
            info.plate = meta(plate, "index").and_then(|x| x.parse().ok());
            info.time_s = meta(plate, "prediction").and_then(|x| x.parse().ok());
            info.total_g = meta(plate, "weight").and_then(|x| x.parse().ok());
            info.nozzle = meta(plate, "nozzle_diameters").and_then(|x| x.split(',').next().and_then(|n| n.trim().parse().ok()));
            info.printer = meta(plate, "printer_model_id").filter(|x| !x.is_empty());
            let mut at = 0;
            while let Some(i) = plate[at..].find("<filament ") {
                let s = at + i;
                let e = plate[s..].find('>').map(|e| s + e).unwrap_or(plate.len());
                let tag = &plate[s..e];
                if let Some(id) = attr(tag, "id").and_then(|x| x.parse::<u32>().ok()) {
                    info.filaments.push(SlicedFilament {
                        index: id.saturating_sub(1),
                        material: attr(tag, "type").unwrap_or_default(),
                        color: hex_color(&attr(tag, "color").unwrap_or_default()),
                        grams: attr(tag, "used_g").and_then(|x| x.parse().ok()),
                        meters: attr(tag, "used_m").and_then(|x| x.parse().ok()),
                        preset_id: attr(tag, "tray_info_idx").filter(|x| !x.is_empty()),
                    });
                }
                at = e;
            }
        }
    }
    // The readable printer name ("Bambu Lab A1") beats Bambu's model code ("N2S").
    if let Some(ps) = unzip(bytes, "Metadata/project_settings.config").and_then(|b| serde_json::from_slice::<serde_json::Value>(&b).ok()) {
        let named = ["printer_model", "printer_settings_id"]
            .iter()
            .find_map(|k| ps.get(*k).and_then(|v| v.as_str()).map(str::trim).filter(|v| !v.is_empty()).map(String::from));
        if named.is_some() {
            info.printer = named;
        }
    }
    let plate_no = info.plate.unwrap_or(1);
    let gname = format!("Metadata/plate_{plate_no}.gcode");
    let g = if names.contains(&gname) { gname } else { gcodes[0].clone() };
    if let Some(head) = unzip(bytes, &g) {
        let text = String::from_utf8_lossy(&head[..head.len().min(4 << 20)]).into_owned();
        let tail = if head.len() > 4 << 20 { String::from_utf8_lossy(&head[head.len() - (1 << 20)..]).into_owned() } else { String::new() };
        let from = from_gcode(&format!("{text}\n{tail}"));
        if info.filaments.is_empty() {
            info.filaments = from.filaments;
        }
        info.time_s = info.time_s.or(from.time_s);
        info.total_g = info.total_g.or(from.total_g);
        if info.printer.as_deref().is_none_or(|p| printer_from_code(p).is_some()) {
            info.printer = from.printer.or(info.printer);
        }
        info.nozzle = info.nozzle.or(from.nozzle);
    }
    if info.total_g.is_none() {
        let sum: f64 = info.filaments.iter().filter_map(|f| f.grams).sum();
        if sum > 0.0 {
            info.total_g = Some(sum);
        }
    }
    let png = format!("Metadata/plate_{plate_no}.png");
    if let Some(p) = unzip(bytes, &png).or_else(|| names.iter().find(|n| n.starts_with("Metadata/plate_") && n.ends_with(".png") && !n.contains("no_light") && !n.contains("small")).and_then(|n| unzip(bytes, n))) {
        if p.len() < 600_000 {
            use base64::Engine;
            info.thumbnail = Some(format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(p)));
        }
    }
    info.printer = info.printer.map(|p| printer_from_code(&p).map(String::from).unwrap_or(p));
    Ok(info)
}

/// Header and footer comments of Orca-family (and PrusaSlicer) G-code.
fn from_gcode(text: &str) -> SlicedInfo {
    let mut values: std::collections::HashMap<String, String> = Default::default();
    for line in text.lines() {
        let Some(rest) = line.strip_prefix(';') else { continue };
        let Some((k, v)) = rest.split_once('=').or_else(|| rest.split_once(':')) else { continue };
        let k = k.trim().to_ascii_lowercase();
        if k.is_empty() || k.len() > 60 {
            continue;
        }
        values.entry(k).or_insert_with(|| v.trim().to_string());
    }
    let list = |k: &str| -> Vec<String> { values.get(k).map(|v| v.split([';', ',']).map(|x| x.trim().trim_matches('"').to_string()).collect()).unwrap_or_default() };
    let nums = |k: &str| -> Vec<f64> { list(k).iter().map(|x| x.parse().unwrap_or(0.0)).collect() };
    let grams = nums("filament used [g]");
    let mm = nums("filament used [mm]");
    let types = list("filament_type");
    let colors = { let c = list("filament_colour"); if c.iter().any(|x| !x.is_empty()) { c } else { list("extruder_colour") } };
    let ids = list("filament_settings_id");
    let n = grams.len().max(mm.len()).max(types.len()).max(colors.len());
    let mut filaments = Vec::new();
    for i in 0..n {
        let g = grams.get(i).copied().filter(|g| *g > 0.0);
        let m = mm.get(i).copied().filter(|m| *m > 0.0).map(|m| m / 1000.0);
        // Only the filaments this file uses (when the file says per filament).
        if n > 1 && g.is_none() && m.is_none() && (!grams.is_empty() || !mm.is_empty()) {
            continue;
        }
        filaments.push(SlicedFilament {
            index: i as u32,
            material: types.get(i).cloned().unwrap_or_default(),
            color: hex_color(colors.get(i).map(String::as_str).unwrap_or("")),
            grams: g,
            meters: m,
            preset_id: ids.get(i).cloned().filter(|x| !x.is_empty()),
        });
    }
    let time_s = values.get("estimated printing time (normal mode)").or(values.get("model printing time")).and_then(|t| duration(t));
    let total_g = values.get("total filament used [g]").and_then(|x| x.parse().ok()).or_else(|| { let s: f64 = grams.iter().sum(); (s > 0.0).then_some(s) });
    SlicedInfo {
        kind: String::new(),
        filaments,
        plate: None,
        time_s,
        total_g,
        printer: values.get("printer_model").or(values.get("printer_settings_id")).map(|x| x.trim_matches('"').to_string()).filter(|x| !x.is_empty()),
        nozzle: values.get("nozzle_diameter").and_then(|x| x.split(',').next()?.trim().parse().ok()),
        thumbnail: None,
    }
}

/// "1h 2m 3s", "2d 1h", "45m 10s" → seconds.
fn duration(t: &str) -> Option<f64> {
    let mut total = 0.0;
    let mut any = false;
    for part in t.split_whitespace() {
        let (n, unit) = part.split_at(part.find(|c: char| c.is_ascii_alphabetic())?);
        let n: f64 = n.parse().ok()?;
        total += n * match unit {
            "d" => 86400.0,
            "h" => 3600.0,
            "m" => 60.0,
            "s" => 1.0,
            _ => return None,
        };
        any = true;
    }
    any.then_some(total)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::project::zip_store;

    #[test]
    fn reads_plain_gcode_header() {
        let g = "; HEADER_BLOCK_START\n; estimated printing time (normal mode) = 1h 2m 3s\n; HEADER_BLOCK_END\nG1 X0\n; filament used [mm] = 1000.0, 0.00, 250.5\n; filament used [g] = 3.10, 0.00, 0.78\n; filament_type = PLA;PLA;PETG\n; filament_colour = #FFFFFF;#000000;#FF8800\n; printer_settings_id = \"Anycubic Kobra S1 Max 0.4 nozzle\"\n";
        let i = read_sliced("cube.gcode", g.as_bytes()).unwrap();
        assert_eq!(i.kind, "gcode");
        assert_eq!(i.filaments.len(), 2);
        assert_eq!((i.filaments[1].index, i.filaments[1].material.as_str(), i.filaments[1].color.as_str()), (2, "PETG", "#ff8800"));
        assert_eq!(i.time_s, Some(3723.0));
        assert_eq!(i.printer.as_deref(), Some("Anycubic Kobra S1 Max 0.4 nozzle"));
    }

    #[test]
    fn reads_gcode_3mf_slice_info() {
        let cfg = r##"<?xml version="1.0" encoding="UTF-8"?>
<config>
  <plate>
    <metadata key="index" value="2"/>
    <metadata key="prediction" value="5400"/>
    <metadata key="weight" value="12.50"/>
    <filament id="1" tray_info_idx="GFL99" type="PLA" color="#FFFFFF" used_m="2.10" used_g="6.25" />
    <filament id="3" tray_info_idx="" type="PETG" color="#1A1A1AFF" used_m="2.00" used_g="6.25" />
  </plate>
</config>"##;
        let z = zip_store(&[("Metadata/slice_info.config", cfg.as_bytes()), ("Metadata/plate_2.gcode", b"G1 X0\n")]);
        let i = read_sliced("a.gcode.3mf", &z).unwrap();
        assert_eq!(i.plate, Some(2));
        assert_eq!(i.filaments.len(), 2);
        assert_eq!((i.filaments[1].index, i.filaments[1].color.as_str()), (2, "#1a1a1a"));
        assert_eq!(i.total_g, Some(12.5));
        assert_eq!(i.time_s, Some(5400.0));
        let unsliced = zip_store(&[("3D/3dmodel.model", b"x")]);
        assert!(read_sliced("a.3mf", &unsliced).unwrap_err().contains("hasn't been sliced"));
    }

    #[test]
    fn bambu_model_codes_become_printer_names() {
        let cfg = r#"<config><plate><metadata key="index" value="1"/><metadata key="printer_model_id" value="N2S"/></plate></config>"#;
        // Only the code: it reads as the printer it stands for.
        let z = zip_store(&[("Metadata/slice_info.config", cfg.as_bytes()), ("Metadata/plate_1.gcode", b"G1 X0\n")]);
        assert_eq!(read_sliced("a.gcode.3mf", &z).unwrap().printer.as_deref(), Some("Bambu Lab A1"));
        // The project's own printer name wins.
        let ps = br#"{"printer_model": "Bambu Lab A1", "printer_settings_id": "My A1 via Moonraker"}"#;
        let z = zip_store(&[("Metadata/slice_info.config", cfg.as_bytes()), ("Metadata/project_settings.config", ps), ("Metadata/plate_1.gcode", b"G1 X0\n")]);
        let i = read_sliced("a.gcode.3mf", &z).unwrap();
        assert_eq!(i.printer.as_deref(), Some("Bambu Lab A1"));
        assert!(super::fits_printer(i.printer.as_deref().unwrap(), "Bambu Lab", "Bambu Lab A1"));
        assert!(!super::fits_printer(i.printer.as_deref().unwrap(), "Bambu Lab", "Bambu Lab A1 mini"));
    }
}

/// Words that make a different printer when they follow a model name
/// ("A1" vs "A1 mini", "Kobra S1" vs "Kobra S1 Max").
const SIZE_WORDS: &[&str] = &["mini", "max", "plus", "pro", "ultra", "lite", "se", "neo"];

fn words(s: &str) -> Vec<String> {
    s.to_ascii_lowercase()
        .split(|c: char| !c.is_ascii_alphanumeric() && c != '.')
        .map(|w| w.trim_matches('.').to_string())
        .filter(|w| !w.is_empty())
        .collect()
}

/// Bambu Lab's model codes, as files and printers report them, and the
/// printer each one is (the `model_id` of Orca's Bambu Lab machine profiles).
const BAMBU_CODES: &[(&str, &str)] = &[
    ("N2S", "Bambu Lab A1"),
    ("N1", "Bambu Lab A1 mini"),
    ("N9", "Bambu Lab A2L"),
    ("C11", "Bambu Lab P1P"),
    ("C12", "Bambu Lab P1S"),
    ("N7", "Bambu Lab P2S"),
    ("BL-P001", "Bambu Lab X1 Carbon"),
    ("BL-P002", "Bambu Lab X1"),
    ("C13", "Bambu Lab X1E"),
    ("N6", "Bambu Lab X2D"),
    ("O1D", "Bambu Lab H2D"),
    ("O1E", "Bambu Lab H2D Pro"),
    ("O1S", "Bambu Lab H2S"),
    ("O1C2", "Bambu Lab H2C"),
];

/// The printer a maker's model code stands for ("N2S" → "Bambu Lab A1").
pub fn printer_from_code(code: &str) -> Option<&'static str> {
    let c = code.trim();
    BAMBU_CODES.iter().find(|(k, _)| k.eq_ignore_ascii_case(c)).map(|(_, v)| *v)
}

/// A printer model without its brand in front ("Bambu Lab A1" → "A1").
pub fn model_without_brand<'a>(brand: &str, model: &'a str) -> &'a str {
    let b = brand.trim();
    match model.get(..b.len()) {
        Some(head) if !b.is_empty() && head.eq_ignore_ascii_case(b) => model[b.len()..].trim_start(),
        _ => model,
    }
}

/// Whether the printer a sliced file names (`"Anycubic Kobra S1 Max 0.4 nozzle"`,
/// `"Bambu Lab A1"`) is this printer model. The model's words must appear in
/// order, and not be followed by a size word that makes it another printer.
pub fn fits_printer(file_printer: &str, brand: &str, model: &str) -> bool {
    let brand_w = words(brand);
    let mut model_w = words(model);
    // "Bambu Lab A1" as the model: drop the brand.
    if model_w.len() > brand_w.len() && model_w[..brand_w.len()] == brand_w[..] {
        model_w.drain(..brand_w.len());
    }
    if model_w.is_empty() {
        return false;
    }
    let file_w = words(printer_from_code(file_printer).unwrap_or(file_printer));
    (0..file_w.len()).any(|i| {
        file_w.len() >= i + model_w.len()
            && file_w[i..i + model_w.len()] == model_w[..]
            && file_w.get(i + model_w.len()).is_none_or(|next| !SIZE_WORDS.contains(&next.as_str()))
            // Not the tail of a longer model name ("S1" inside "Kobra S1"), unless it's the brand before it.
            && (i == 0 || !file_w[i - 1].chars().all(|c| c.is_ascii_alphabetic()) || brand_w.contains(&file_w[i - 1]) || ["lab", "bbl", "ac", "anycubic", "bambu"].contains(&file_w[i - 1].as_str()))
    })
}

#[cfg(test)]
mod fit_tests {
    use super::fits_printer;

    #[test]
    fn printer_models_must_really_match() {
        assert!(fits_printer(
            "Anycubic Kobra S1 Max 0.4 nozzle",
            "Anycubic",
            "Kobra S1 Max"
        ));
        assert!(!fits_printer(
            "Anycubic Kobra S1 Max 0.4 nozzle",
            "Anycubic",
            "Kobra S1"
        ));
        assert!(fits_printer("Bambu Lab A1 0.4 nozzle", "Bambu Lab", "A1"));
        assert!(fits_printer("Bambu Lab A1", "Bambu Lab", "Bambu Lab A1"));
        assert!(!fits_printer(
            "Bambu Lab A1 mini 0.4 nozzle",
            "Bambu Lab",
            "A1"
        ));
        assert!(!fits_printer("Bambu Lab A1mini", "Bambu Lab", "A1"));
        assert!(!fits_printer("Anycubic Kobra S1 Max", "Bambu Lab", "A1"));
        assert!(!fits_printer("Bambu Lab P1S", "Bambu Lab", "A1"));
        assert!(fits_printer("0.20mm Standard @BBL A1", "Bambu Lab", "A1"));
        // Bambu's model codes stand for their printers.
        assert!(fits_printer("N2S", "Bambu Lab", "Bambu Lab A1"));
        assert!(fits_printer("N2S", "Bambu Lab", "A1"));
        assert!(!fits_printer("N2S", "Bambu Lab", "A1 mini"));
        assert!(!fits_printer("N1", "Bambu Lab", "A1"));
        assert!(fits_printer("N1", "Bambu Lab", "Bambu Lab A1 mini"));
        assert_eq!(super::model_without_brand("Bambu Lab", "Bambu Lab A1"), "A1");
        assert_eq!(super::model_without_brand("Anycubic", "Kobra S1 Max"), "Kobra S1 Max");
    }
}
