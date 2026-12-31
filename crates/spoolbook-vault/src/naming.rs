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
        (
            "Tabletop and RPG",
            &[
                "Heroes and characters",
                "Monsters and mobs",
                "Terrain and scenery",
                "Buildings",
                "Dungeon tiles",
                "Vehicles and mounts",
                "Dice and accessories",
            ],
        ),
        (
            "Vehicles",
            &[
                "Cars and trucks",
                "Motorcycles",
                "Aircraft",
                "Spacecraft",
                "Ships and boats",
                "Trains",
                "Military",
                "RC",
            ],
        ),
        (
            "Robots and mechs",
            &["Robots", "Mechs", "Droids", "Working robotics"],
        ),
        (
            "Characters and creatures",
            &[
                "Sci-fi",
                "Fantasy",
                "Video games",
                "Movies and TV",
                "Anime",
                "Animals",
                "Dragons",
            ],
        ),
        ("Seasonal", &[]),
        ("Fashion and jewelry", &[]),
        ("Science and education", &[]),
        ("Pets", &[]),
        ("Sports and outdoors", &[]),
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

/// Every category and `category/sub` folder key in `cats`.
pub fn starter_keys(cats: &[Category]) -> Vec<String> {
    let mut keys = Vec::new();
    for c in cats {
        keys.push(c.folder.clone());
        for s in &c.subs {
            keys.push(format!("{}/{}", c.folder, s.folder));
        }
    }
    keys
}

/// Merges any starter categories or subcategories not yet in `offered` into a
/// Vault's saved `categories` list. Never renames, reorders, or removes what
/// the user already has, and never re-adds something already in `offered`.
/// Returns `true` if `saved` or `offered` changed.
pub fn merge_starter_categories(
    saved: &mut Vec<Category>,
    offered: &mut Vec<String>,
    starters: &[Category],
) -> bool {
    let mut changed = false;
    let mut seen: std::collections::HashSet<String> = offered.iter().cloned().collect();

    if offered.is_empty() {
        for key in starter_keys(saved) {
            if seen.insert(key.clone()) {
                offered.push(key);
                changed = true;
            }
        }
    }

    for sc in starters {
        if seen.insert(sc.folder.clone()) {
            offered.push(sc.folder.clone());
            changed = true;
            if let Some(cat) = saved.iter_mut().find(|c| c.folder == sc.folder) {
                for ss in &sc.subs {
                    let sub_key = format!("{}/{}", sc.folder, ss.folder);
                    if seen.insert(sub_key.clone()) {
                        offered.push(sub_key);
                        if !cat.subs.iter().any(|x| x.folder == ss.folder) {
                            cat.subs.push(ss.clone());
                        }
                    }
                }
            } else {
                let pos = saved
                    .iter()
                    .position(|c| c.folder == "other")
                    .unwrap_or(saved.len());
                saved.insert(pos, sc.clone());
                for ss in &sc.subs {
                    let sub_key = format!("{}/{}", sc.folder, ss.folder);
                    if seen.insert(sub_key.clone()) {
                        offered.push(sub_key);
                    }
                }
            }
        } else if let Some(cat) = saved.iter_mut().find(|c| c.folder == sc.folder) {
            for ss in &sc.subs {
                let sub_key = format!("{}/{}", sc.folder, ss.folder);
                if seen.insert(sub_key.clone()) {
                    offered.push(sub_key);
                    changed = true;
                    if !cat.subs.iter().any(|x| x.folder == ss.folder) {
                        cat.subs.push(ss.clone());
                    }
                }
            }
        } else {
            for ss in &sc.subs {
                let sub_key = format!("{}/{}", sc.folder, ss.folder);
                if seen.insert(sub_key.clone()) {
                    offered.push(sub_key);
                    changed = true;
                }
            }
        }
    }

    changed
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

/// Loose 3D part formats that can be linked where they are (never `.3mf`,
/// `.zip`, sliced files, or pictures).
pub fn part_kind(path: &str) -> Option<&'static str> {
    let lower = path.to_ascii_lowercase();
    let name = lower.rsplit('/').next().unwrap_or(&lower);
    if name.ends_with(".gcode.3mf") || name.ends_with(".gcode") || name.ends_with(".bgcode") {
        return None;
    }
    let ext = name.rsplit_once('.').map(|(_, e)| e).unwrap_or("");
    match ext {
        "stl" => Some("stl"),
        "obj" => Some("obj"),
        "step" | "stp" => Some("step"),
        "ply" => Some("ply"),
        "amf" => Some("amf"),
        _ => None,
    }
}

/// True when `path` is a loose part file that SpoolBook can link in place.
pub fn is_linkable_part(path: &str) -> bool {
    part_kind(path).is_some()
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

    #[test]
    fn starter_categories_order_and_new_entries() {
        let cats = starter_categories();
        let folders: Vec<&str> = cats.iter().map(|c| c.folder.as_str()).collect();
        assert_eq!(folders.last().copied(), Some("other"));
        let repairs_idx = folders
            .iter()
            .position(|&f| f == "repairs-and-replacement-parts")
            .unwrap();
        let other_idx = folders.iter().position(|&f| f == "other").unwrap();
        assert_eq!(repairs_idx + 1, other_idx);

        for expected in [
            "tabletop-and-rpg",
            "vehicles",
            "robots-and-mechs",
            "characters-and-creatures",
            "seasonal",
            "fashion-and-jewelry",
            "science-and-education",
            "pets",
            "sports-and-outdoors",
        ] {
            let idx = folders
                .iter()
                .position(|&f| f == expected)
                .unwrap_or_else(|| panic!("missing starter category {expected}"));
            assert!(idx < repairs_idx, "{expected} should come before repairs");
        }

        // Existing Toys and games > Vehicles stays in place.
        let toys = cats.iter().find(|c| c.folder == "toys-and-games").unwrap();
        assert!(toys.subs.iter().any(|s| s.folder == "vehicles"));

        let tabletop = cats
            .iter()
            .find(|c| c.folder == "tabletop-and-rpg")
            .unwrap();
        assert_eq!(tabletop.subs.len(), 7);
    }

    #[test]
    fn merge_starter_categories_keeps_edits_and_respects_deletes() {
        let starters = starter_categories();
        // Simulate an existing Vault that had an older saved list:
        // - Renamed "Tools" -> "Shop tools", added custom sub "CNC", deleted "Jigs"
        // - Deleted "Cosplay" (which was already offered)
        // - Added a custom category "My shop"
        let mut saved = vec![
            Category {
                name: "Shop tools".into(),
                folder: "tools".into(),
                subs: vec![
                    Sub {
                        name: "3D printer tools".into(),
                        folder: "3d-printer-tools".into(),
                    },
                    Sub {
                        name: "CNC".into(),
                        folder: "cnc".into(),
                    },
                ],
            },
            Category {
                name: "My shop".into(),
                folder: "my-shop".into(),
                subs: vec![],
            },
            Category {
                name: "Other".into(),
                folder: "other".into(),
                subs: vec![],
            },
        ];
        let mut offered = vec![
            "tools".into(),
            "tools/3d-printer-tools".into(),
            "tools/power-tools".into(),
            "tools/hand-tools".into(),
            "tools/jigs".into(),
            "tools/measurement".into(),
            "tools/adapters".into(),
            "cosplay".into(),
            "cosplay/armor".into(),
            "cosplay/props".into(),
            "cosplay/helmets".into(),
            "cosplay/accessories".into(),
            "other".into(),
        ];

        assert!(merge_starter_categories(&mut saved, &mut offered, &starters));

        // User's renamed category and custom sub stay untouched in place.
        assert_eq!(saved[0].name, "Shop tools");
        assert_eq!(saved[0].folder, "tools");
        assert!(saved[0].subs.iter().any(|s| s.folder == "cnc"));
        // Deleted sub "tools/jigs" was already offered, so not added back.
        assert!(!saved[0].subs.iter().any(|s| s.folder == "jigs"));
        // Custom category stays in place.
        assert_eq!(saved[1].folder, "my-shop");
        // Deleted starter "cosplay" was already offered, so not added back.
        assert!(!saved.iter().any(|c| c.folder == "cosplay"));
        // New starters appeared once before "other".
        assert!(saved.iter().any(|c| c.folder == "tabletop-and-rpg"));
        assert!(saved.iter().any(|c| c.folder == "vehicles"));
        assert!(saved.iter().any(|c| c.folder == "robots-and-mechs"));
        assert_eq!(saved.last().unwrap().folder, "other");

        // Second run changes nothing.
        let snapshot_saved = saved.clone();
        let snapshot_offered = offered.clone();
        assert!(!merge_starter_categories(&mut saved, &mut offered, &starters));
        assert_eq!(saved, snapshot_saved);
        assert_eq!(offered, snapshot_offered);
    }

    #[test]
    fn merge_starter_categories_first_run_without_offered() {
        let starters = starter_categories();
        let mut saved = vec![
            Category {
                name: "Workshop".into(),
                folder: "tools".into(),
                subs: vec![Sub {
                    name: "Hand tools".into(),
                    folder: "hand-tools".into(),
                }],
            },
            Category {
                name: "Other".into(),
                folder: "other".into(),
                subs: vec![],
            },
        ];
        let mut offered = Vec::new();

        assert!(merge_starter_categories(&mut saved, &mut offered, &starters));
        // Renamed category keeps its name, missing starter subs merge in, new categories appear before Other.
        assert_eq!(saved[0].name, "Workshop");
        assert!(saved[0].subs.iter().any(|s| s.folder == "hand-tools"));
        assert!(saved[0].subs.iter().any(|s| s.folder == "jigs"));
        assert!(saved.iter().any(|c| c.folder == "tabletop-and-rpg"));
        assert_eq!(saved.last().unwrap().folder, "other");
        // Second run is a no-op.
        assert!(!merge_starter_categories(&mut saved, &mut offered, &starters));
    }
}
