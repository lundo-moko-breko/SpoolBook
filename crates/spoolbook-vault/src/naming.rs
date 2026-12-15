//! Folder and file names in the model store (spec §6f, "Folders, file names
//! and classifications"): compact, lowercase, no spaces, safe on Windows,
//! macOS, SMB shares and in URLs.

use serde::{Deserialize, Serialize};
use spoolbook_core::slug::slugify;

/// A tier 1 category and its optional tier 2 subcategories.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Category {
    pub name: String,
    pub folder: String,
    #[serde(default)]
    pub subs: Vec<Sub>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Sub {
    pub name: String,
    pub folder: String,
}

/// The starter list from the spec. "Other" is always there.
pub fn starter_categories() -> Vec<Category> {
    let list: &[(&str, &[&str])] = &[
        (
            "Tools",
            &[
                "3D printer tools",
                "Power tools",
                "Hand tools",
                "Jigs",
                "Measurement",
                "Adapters",
            ],
        ),
        (
            "Home and decor",
            &["Organization", "Kitchen", "Garden", "Lighting", "Wall art"],
        ),
        ("Art", &["Sculptures", "Figures", "Lithophanes", "Signs"]),
        (
            "Toys and games",
            &[
                "Fidgets",
                "Puzzles",
                "Board games",
                "Articulated",
                "Vehicles",
            ],
        ),
        ("Cosplay", &["Armor", "Props", "Helmets", "Accessories"]),
        (
            "Gadgets and electronics",
            &["Enclosures", "Mounts", "Cable management"],
        ),
        (
            "Printer parts and upgrades",
            &["Mods", "Spare parts", "Spool holders"],
        ),
        ("Repairs and replacement parts", &[]),
        ("Other", &[]),
    ];
    list.iter()
        .map(|(name, subs)| Category {
            name: name.to_string(),
            folder: folder_name(name),
            subs: subs
                .iter()
                .map(|s| Sub {
                    name: s.to_string(),
                    folder: folder_name(s),
                })
                .collect(),
        })
        .collect()
}

/// A display name as a folder name: "Home and Decor" → `home-and-decor`.
pub fn folder_name(name: &str) -> String {
    let s = slugify(name);
    let s: String = s.chars().take(48).collect();
    s.trim_end_matches('-').to_string()
}

/// A model's folder and file stem from its title: at most 60 characters.
pub fn model_slug(title: &str) -> String {
    let s: String = slugify(title).chars().take(60).collect();
    let s = s.trim_end_matches('-').to_string();
    if s.is_empty() {
        "model".into()
    } else {
        s
    }
}

/// Where a model's folder sits in the store, from its classification.
pub fn folder_for(
    ownership: &str,
    owner: Option<&str>,
    category: &str,
    sub: Option<&str>,
    model: &str,
) -> String {
    let mut parts: Vec<String> = Vec::new();
    match ownership {
        "for-sale" => {
            parts.push("for-sale".into());
            parts.push(
                owner
                    .map(folder_name)
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| "default-store".into()),
            );
        }
        "client-owned" => {
            parts.push("client-owned".into());
            parts.push(
                owner
                    .map(folder_name)
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| "unnamed-client".into()),
            );
        }
        _ => parts.push("personal".into()),
    }
    let cat = folder_name(category);
    parts.push(if cat.is_empty() { "other".into() } else { cat });
    if let Some(s) = sub.map(folder_name).filter(|s| !s.is_empty()) {
        parts.push(s);
    }
    parts.push(model.to_string());
    parts.join("/")
}

/// A printable file's name: `<model>[_<variant>][_r<n>].<ext>`, with only
/// the parts that differ from the base (`hex-key-holder_imperial_r5.3mf`).
pub fn file_name(model: &str, variant: Option<&str>, revision: Option<u32>, ext: &str) -> String {
    let mut s = model.to_string();
    if let Some(v) = variant
        .map(folder_name)
        .filter(|v| !v.is_empty() && v != "main")
    {
        s.push('_');
        s.push_str(&v);
    }
    if let Some(r) = revision {
        s.push_str(&format!("_r{r}"));
    }
    format!("{s}.{ext}")
}

/// What a file is, from its name.
pub fn role_of(path: &str) -> &'static str {
    let lower = path.to_ascii_lowercase();
    let name = lower.rsplit('/').next().unwrap_or(&lower);
    if name.ends_with(".gcode.3mf") || name.ends_with(".gcode") || name.ends_with(".bgcode") {
        return "sliced";
    }
    let ext = name.rsplit_once('.').map(|(_, e)| e).unwrap_or("");
    match ext {
        "3mf" | "stl" | "step" | "stp" | "obj" | "amf" | "ply" => "model",
        "scad" | "f3d" | "f3z" | "blend" | "skp" | "fcstd" | "iges" | "igs" | "dwg" | "dxf"
        | "svg" | "ai" | "eps" => "design",
        "png" | "jpg" | "jpeg" | "webp" | "gif" => "image",
        "pdf" | "txt" | "md" | "html" | "htm" | "rtf" | "doc" | "docx" | "odt" => "doc",
        _ => "other",
    }
}

/// Files the computer or a cloud drive left behind, never brought in.
pub fn is_junk(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower.starts_with('.')
        || lower == "thumbs.db"
        || lower == "desktop.ini"
        || lower == "__macosx"
        || lower.starts_with("~$")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_follow_the_spec() {
        assert_eq!(folder_name("Home and Decor"), "home-and-decor");
        assert_eq!(folder_name("3D printer tools"), "3d-printer-tools");
        assert_eq!(model_slug("Hex Key Holder (v2)"), "hex-key-holder-v2");
        assert_eq!(model_slug("!!!"), "model");
        assert_eq!(
            folder_for(
                "personal",
                None,
                "Tools",
                Some("3D printer tools"),
                "hex-key-holder"
            ),
            "personal/tools/3d-printer-tools/hex-key-holder"
        );
        assert_eq!(
            folder_for("for-sale", None, "art", None, "vase"),
            "for-sale/default-store/art/vase"
        );
        assert_eq!(
            file_name("hex-key-holder", None, None, "3mf"),
            "hex-key-holder.3mf"
        );
        assert_eq!(
            file_name("hex-key-holder", Some("Imperial"), Some(5), "3mf"),
            "hex-key-holder_imperial_r5.3mf"
        );
        assert_eq!(
            file_name("hex-key-holder", Some("main"), Some(2), "3mf"),
            "hex-key-holder_r2.3mf"
        );
        assert_eq!(role_of("a/b/Dragon.gcode.3mf"), "sliced");
        assert_eq!(role_of("Head/part_01.STL"), "model");
        assert_eq!(role_of("Guide.pdf"), "doc");
        assert!(is_junk(".DS_Store") && is_junk("__MACOSX") && !is_junk("readme.txt"));
        assert_eq!(starter_categories().last().unwrap().folder, "other");
    }
}
