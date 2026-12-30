//! Enchantments in a plug-in: a goal and a few slicer settings to share. They
//! end up in people's slicers, so only settings that shape a print get
//! through. Ones that hold G-code or start programs (a slicer's
//! `post_process` does) never do.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use spoolbook_data::{clean, is_key};

/// The settings a shared enchantment may set: the ones SpoolBook has plain
/// words for (`SETTING_LABELS` in app/src/recipes.pure.ts; a test compares them).
pub const SETTINGS: [&str; 54] = [
    "layer_height",
    "wall_loops",
    "top_shell_layers",
    "bottom_shell_layers",
    "sparse_infill_density",
    "sparse_infill_pattern",
    "top_surface_pattern",
    "top_surface_speed",
    "outer_wall_speed",
    "inner_wall_speed",
    "initial_layer_speed",
    "wall_generator",
    "wall_sequence",
    "precise_outer_wall",
    "ironing_type",
    "ironing_flow",
    "ironing_spacing",
    "ironing_speed",
    "fuzzy_skin",
    "fuzzy_skin_thickness",
    "fuzzy_skin_point_distance",
    "enable_support",
    "support_type",
    "support_top_z_distance",
    "support_bottom_z_distance",
    "support_interface_top_layers",
    "support_interface_spacing",
    "support_interface_pattern",
    "support_object_xy_distance",
    "spiral_mode",
    "print_sequence",
    "enable_prime_tower",
    "flush_into_infill",
    "flush_into_support",
    "flush_into_objects",
    "reduce_crossing_wall",
    "reduce_infill_retraction",
    "elefant_foot_compensation",
    "brim_type",
    "brim_width",
    "brim_ears_max_angle",
    "brim_ears_detection_length",
    "skirt_loops",
    "raft_layers",
    "raft_contact_distance",
    "draft_shield",
    "seam_position",
    "seam_slope_type",
    "enable_overhang_speed",
    "overhang_3_4_speed",
    "overhang_4_4_speed",
    "bridge_flow",
    "bridge_speed",
    "thick_bridges",
];
const MATERIALS: [&str; 7] = ["PLA", "PETG", "ABS", "ASA", "TPU", "PA", "PC"];

type Values = BTreeMap<String, String>;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Enchantment {
    pub id: String,
    pub name: String,
    pub about: String,
    /// "4", "12%", or "*0.7" for 70% of the printer's own value.
    pub values: Values,
    /// Changes for a material, like PETG.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub materials: BTreeMap<String, Values>,
    /// Changes for a slicer. Null leaves a setting out there.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub slicers: BTreeMap<String, BTreeMap<String, Option<String>>>,
}

fn value(key: &str, v: &str) -> Result<(), String> {
    if !SETTINGS.contains(&key) {
        return Err(format!("{key} isn't a setting that can be shared"));
    }
    let (scaled, n) = v.strip_prefix('*').map_or((false, v), |n| (true, n));
    let number = !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit() || b == b'.');
    let fits = if scaled {
        number && n.parse::<f64>().is_ok_and(|n| (0.05..=3.0).contains(&n))
    } else if let Some(p) = n.strip_suffix('%') {
        p.parse::<f64>().is_ok_and(|p| (0.0..=300.0).contains(&p))
    } else if number {
        n.parse::<f64>().is_ok_and(|n| (0.0..=1000.0).contains(&n))
    } else {
        // A choice, like "inner wall/outer wall" or "tree(auto)".
        n.len() <= 40 && n.starts_with(|c: char| c.is_ascii_lowercase()) && n.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b" /()_-".contains(&b))
    };
    fits.then_some(()).ok_or(format!("{key} can't be {v:?}"))
}

impl Enchantment {
    pub fn parse(plugin: &str, path: &str, bytes: &[u8]) -> Result<Enchantment, String> {
        let e: Enchantment = serde_json::from_slice(bytes).map_err(|e| e.to_string())?;
        if path != format!("enchantments/{}.json", e.id) {
            return Err("the file's name must be its id".into());
        }
        if !is_key(&e.id, 120) || !e.id.starts_with(&format!("{plugin}-")) {
            return Err(format!("the id must start with \"{plugin}-\""));
        }
        for (what, s, max) in [("name", &e.name, 60), ("about", &e.about, 300)] {
            if s.is_empty() || s.chars().count() > max || clean(s) != *s || s.contains('\n') {
                return Err(format!("\"{what}\" needs one line of 1 to {max} characters"));
            }
        }
        if e.values.is_empty() {
            return Err("needs at least one setting in \"values\"".into());
        }
        for (m, v) in &e.materials {
            if !MATERIALS.contains(&m.as_str()) {
                return Err(format!("{m} isn't one of {}", MATERIALS.join(", ")));
            }
            v.iter().try_for_each(|(k, v)| value(k, v))?;
        }
        if let Some(s) = e.slicers.keys().find(|s| !is_key(s, 40)) {
            return Err(format!("{s:?} isn't a slicer's id"));
        }
        let slicers = e.slicers.values().flatten().map(|(k, v)| (k, v.as_deref().unwrap_or("0")));
        e.values.iter().map(|(k, v)| (k, v.as_str())).chain(slicers).try_for_each(|(k, v)| value(k, v))?;
        Ok(e)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn with(key: &str, v: &str) -> Result<Enchantment, String> {
        let j = serde_json::json!({ "id": "my-pack-smooth", "name": "Smooth", "about": "For tops", "values": { key: v } });
        Enchantment::parse("my-pack", "enchantments/my-pack-smooth.json", j.to_string().as_bytes())
    }

    #[test]
    fn only_settings_that_shape_a_print() {
        for (k, v) in [("wall_loops", "4"), ("ironing_flow", "12%"), ("ironing_speed", "*0.7"), ("support_type", "tree(auto)"), ("wall_sequence", "inner wall/outer wall")] {
            with(k, v).unwrap();
        }
        for (k, v) in [
            ("post_process", "/bin/sh x"),
            ("post_process", "1"),
            ("change_filament_gcode", "M104 S400"),
            ("wall_loops", "99999"),
            ("wall_loops", "-1"),
            ("outer_wall_speed", "*50"),
            ("outer_wall_speed", "*nan"),
            ("outer_wall_speed", "nan%"),
            ("seam_position", "back\nM104 S400"),
            ("seam_position", "Back;"),
        ] {
            assert!(with(k, v).is_err(), "{k} {v:?}");
        }
    }

    #[test]
    fn the_same_settings_as_the_app_has_words_for() {
        let ts = include_str!("../../../app/src/recipes.pure.ts");
        let body = ts.split("SETTING_LABELS: Record<string, string> = {").nth(1).unwrap().split("};").next().unwrap();
        let words: Vec<&str> = body.lines().filter_map(|l| l.trim().split_once(": ").map(|x| x.0)).collect();
        assert_eq!(words, SETTINGS);
    }
}
