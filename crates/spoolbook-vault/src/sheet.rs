//! A project's details for the Vault's project sheet: what the slicer
//! settings say (printer, process, filaments), and its plates with their
//! objects and pictures, read from the .3mf (`Metadata/model_settings.config`,
//! `Metadata/plate_N.png`).

use serde::Serialize;
use spoolbook_slicers::project::{read_project, unzip, zip_names, ProjectInfo};

#[derive(Debug, Clone, Serialize, Default)]
pub struct PlateObject {
    pub name: String,
    /// How many times it's on the plate.
    pub count: u32,
    /// The filament number it prints with (1-based), when it says.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub filament: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Default)]
pub struct Plate {
    /// 1-based, as the slicer counts.
    pub index: u32,
    pub name: String,
    pub objects: Vec<PlateObject>,
    /// The slicer's picture of the plate (PNG bytes), skipped when large.
    #[serde(skip)]
    pub picture: Option<Vec<u8>>,
}

#[derive(Debug, Clone, Serialize, Default)]
pub struct Sheet {
    /// What the settings hold; `None` when the project has no slicer settings
    /// (a plain .3mf model), and `problem` says so.
    pub info: Option<ProjectInfo>,
    pub problem: Option<String>,
    /// The printer model (`printer_model`), beside the preset name in `info`.
    pub printer_model: String,
    pub plates: Vec<Plate>,
}

fn attr(tag: &str, key: &str) -> Option<String> {
    let k = format!("{key}=\"");
    let i = tag.find(&k)? + k.len();
    Some(tag[i..i + tag[i..].find('"')?].to_string())
}

/// `<metadata key="k" value="v"/>` values in a block.
fn meta(block: &str, key: &str) -> Option<String> {
    let k = format!("key=\"{key}\"");
    let i = block.find(&k)?;
    let start = block[..i].rfind('<')?;
    let end = i + block[i..].find('>')?;
    attr(&block[start..end], "value")
}

/// The blocks `<tag …>…</tag>` in `text`.
fn blocks<'a>(text: &'a str, tag: &str) -> Vec<&'a str> {
    let (open, close) = (format!("<{tag}"), format!("</{tag}>"));
    let mut out = Vec::new();
    let mut at = 0;
    while let Some(i) = text[at..].find(&open) {
        let s = at + i;
        // `<plate>` or `<plate …>`, not `<plater…>`.
        let next = text[s + open.len()..].chars().next();
        if !matches!(next, Some('>') | Some(' ') | Some('/')) {
            at = s + open.len();
            continue;
        }
        let e = text[s..].find(&close).map(|e| s + e + close.len()).unwrap_or(text.len());
        out.push(&text[s..e]);
        at = e;
    }
    out
}

/// Reads a project's sheet. Never fails on a readable zip: what's missing is left out.
pub fn read(bytes: &[u8]) -> Result<Sheet, String> {
    let names = zip_names(bytes).ok_or("That file isn't a .3mf (it isn't a zip).")?;
    let mut sheet = Sheet::default();
    match read_project(bytes) {
        Ok(i) => sheet.info = Some(i),
        Err(e) => sheet.problem = Some(e),
    }
    if let Some(cfg) = unzip(bytes, "Metadata/project_settings.config").and_then(|b| serde_json::from_slice::<serde_json::Value>(&b).ok()) {
        sheet.printer_model = cfg.get("printer_model").and_then(|v| v.as_str()).unwrap_or("").to_string();
    }
    let settings = unzip(bytes, "Metadata/model_settings.config").map(|b| String::from_utf8_lossy(&b).into_owned()).unwrap_or_default();
    // Objects: id → (name, filament).
    let mut objects: std::collections::HashMap<String, (String, Option<u32>)> = Default::default();
    for o in blocks(&settings, "object") {
        let head_end = o.find('>').unwrap_or(o.len());
        let Some(id) = attr(&o[..head_end], "id") else { continue };
        // The object's own name and filament come before its parts.
        let own = &o[..o.find("<part").unwrap_or(o.len())];
        let name = meta(own, "name").unwrap_or_else(|| format!("Object {id}"));
        let filament = meta(own, "extruder").and_then(|x| x.parse().ok()).filter(|n| *n > 0);
        objects.insert(id, (name, filament));
    }
    for p in blocks(&settings, "plate") {
        let index: u32 = meta(p, "plater_id").and_then(|x| x.parse().ok()).unwrap_or(sheet.plates.len() as u32 + 1);
        let mut plate = Plate { index, name: meta(p, "plater_name").unwrap_or_default(), ..Default::default() };
        for inst in blocks(p, "model_instance") {
            let Some(oid) = meta(inst, "object_id") else { continue };
            let (name, filament) = objects.get(&oid).cloned().unwrap_or((format!("Object {oid}"), None));
            match plate.objects.iter_mut().find(|x| x.name == name && x.filament == filament) {
                Some(x) => x.count += 1,
                None => plate.objects.push(PlateObject { name, count: 1, filament }),
            }
        }
        sheet.plates.push(plate);
    }
    // A project with no plate list (a plain model): one plate with every object.
    if sheet.plates.is_empty() {
        let mut plate = Plate { index: 1, ..Default::default() };
        if let Some(i) = &sheet.info {
            for o in &i.objects {
                match plate.objects.iter_mut().find(|x| x.name == o.name) {
                    Some(x) => x.count += 1,
                    None => plate.objects.push(PlateObject { name: o.name.clone(), count: 1, filament: None }),
                }
            }
        }
        sheet.plates.push(plate);
    }
    sheet.plates.sort_by_key(|p| p.index);
    for p in &mut sheet.plates {
        let png = format!("Metadata/plate_{}.png", p.index);
        if names.contains(&png) {
            p.picture = unzip(bytes, &png).filter(|b| b.len() < 800_000);
        }
    }
    Ok(sheet)
}

#[cfg(test)]
mod tests {
    use super::*;
    use spoolbook_slicers::project::zip_store;

    #[test]
    fn plates_list_their_objects_and_pictures() {
        let ms = r#"<?xml version="1.0" encoding="UTF-8"?>
<config>
  <object id="2">
    <metadata key="name" value="Button"/>
    <metadata key="extruder" value="2"/>
    <part id="1" subtype="normal_part"><metadata key="name" value="Button.stl"/></part>
  </object>
  <object id="5">
    <metadata key="name" value="Base"/>
  </object>
  <plate>
    <metadata key="plater_id" value="1"/>
    <metadata key="plater_name" value="Buttons"/>
    <model_instance><metadata key="object_id" value="2"/><metadata key="instance_id" value="0"/></model_instance>
    <model_instance><metadata key="object_id" value="2"/><metadata key="instance_id" value="1"/></model_instance>
  </plate>
  <plate>
    <metadata key="plater_id" value="2"/>
    <model_instance><metadata key="object_id" value="5"/></model_instance>
  </plate>
</config>"#;
        let ps = br##"{"printer_model": "Bambu Lab A1", "printer_settings_id": "Bambu Lab A1 0.4 nozzle", "print_settings_id": "0.20mm Standard @BBL A1", "filament_settings_id": ["Generic PLA", "Generic PLA"], "filament_colour": ["#000000", "#00AA00"], "filament_type": ["PLA", "PLA"]}"##;
        let z = zip_store(&[("Metadata/project_settings.config", ps), ("Metadata/model_settings.config", ms.as_bytes()), ("Metadata/plate_2.png", b"png")]);
        let s = read(&z).unwrap();
        assert_eq!(s.printer_model, "Bambu Lab A1");
        assert_eq!(s.info.as_ref().unwrap().process, "0.20mm Standard @BBL A1");
        assert_eq!(s.plates.len(), 2);
        assert_eq!(s.plates[0].name, "Buttons");
        assert_eq!((s.plates[0].objects[0].name.as_str(), s.plates[0].objects[0].count, s.plates[0].objects[0].filament), ("Button", 2, Some(2)));
        assert_eq!(s.plates[1].objects[0].name, "Base");
        assert!(s.plates[0].picture.is_none() && s.plates[1].picture.is_some());
        // Not a project at all.
        assert!(read(b"nope").is_err());
    }
}
