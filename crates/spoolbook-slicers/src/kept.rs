//! A project's own process settings, carried to another printer (spec §6,
//! "Transmogrify from the Print tab"): which settings are the process's, which
//! were changed for the model, and what has to change on the way.

use serde_json::{Map, Value};

use crate::project::one_of;

/// The process settings of the Orca-family slicers (OrcaSlicer, Bambu Studio,
/// Anycubic Slicer Next…). A project mixes them with the printer's and the
/// filaments', without saying which is which.
#[rustfmt::skip]
const PROCESS_KEYS: &[&str] = &[
    "accel_to_decel_enable", "accel_to_decel_factor", "align_infill_direction_to_model", "alternate_extra_wall",
    "apply_scarf_seam_on_circles", "avoid_crossing_wall_includes_support", "bottom_color_penetration_layers",
    "bottom_shell_layers", "bottom_shell_thickness", "bottom_solid_infill_flow_ratio", "bottom_surface_density",
    "bottom_surface_filament_id", "bottom_surface_pattern", "bridge_acceleration", "bridge_angle",
    "bridge_density", "bridge_flow", "bridge_no_support", "bridge_speed", "brim_ears_detection_length",
    "brim_ears_max_angle", "brim_flow_ratio", "brim_object_gap", "brim_type", "brim_width",
    "circle_compensation_manual_offset", "conformal_hub_radius", "conformal_infill", "conformal_link_flip_layers",
    "conformal_link_keep_layers", "conformal_pole", "conformal_ray_count", "conformal_stagger",
    "counterbore_hole_bridging", "default_acceleration", "default_jerk", "default_junction_deviation",
    "detect_floating_vertical_shell", "detect_narrow_internal_solid_infill", "detect_overhang_wall",
    "detect_thin_wall", "dont_filter_internal_bridges", "draft_shield", "elefant_foot_compensation",
    "elefant_foot_compensation_layers", "embedding_wall_into_infill", "enable_arc_fitting",
    "enable_circle_compensation", "enable_extra_bridge_layer", "enable_height_slowdown",
    "enable_mixed_color_sublayer", "enable_order_independent_overlap_carving", "enable_overhang_speed",
    "enable_prime_tower", "enable_support", "enable_support_ironing", "enable_tower_interface_features",
    "enable_wrapping_detection", "enforce_support_layers", "ensure_vertical_shell_thickness", "exclude_object",
    "extra_perimeters_on_overhangs", "extra_solid_infills", "extrusion_rate_smoothing_external_perimeter_only",
    "fill_multiline", "filter_out_gap_fill", "first_layer_flow_ratio", "flush_into_infill", "flush_into_objects",
    "flush_into_support", "fuzzy_skin", "fuzzy_skin_first_layer", "fuzzy_skin_mode", "fuzzy_skin_noise_type",
    "fuzzy_skin_octaves", "fuzzy_skin_persistence", "fuzzy_skin_point_distance", "fuzzy_skin_scale",
    "fuzzy_skin_thickness", "gap_fill_flow_ratio", "gap_fill_target", "gap_infill_speed", "gcode_add_line_number",
    "gcode_comments", "gcode_label_objects", "has_scarf_joint_seam", "hole_to_polyhole",
    "hole_to_polyhole_threshold", "hole_to_polyhole_twisted", "independent_support_layer_height", "infill_anchor",
    "infill_anchor_max", "infill_combination", "infill_combination_max_layer_height", "infill_direction",
    "infill_instead_top_bottom_surfaces", "infill_jerk", "infill_lock_depth", "infill_overhang_angle",
    "infill_rotate_step", "infill_shift_step", "infill_wall_overlap", "initial_layer_acceleration",
    "initial_layer_flow_ratio", "initial_layer_infill_line_width", "initial_layer_infill_speed",
    "initial_layer_jerk", "initial_layer_line_width", "initial_layer_min_bead_width",
    "initial_layer_print_height", "initial_layer_speed", "initial_layer_travel_acceleration",
    "initial_layer_travel_speed", "inner_wall_acceleration", "inner_wall_filament_id", "inner_wall_flow_ratio",
    "inner_wall_jerk", "inner_wall_line_width", "inner_wall_speed", "interface_shells", "interlocking_beam",
    "interlocking_beam_layer_count", "interlocking_beam_width", "interlocking_boundary_avoidance",
    "interlocking_depth", "interlocking_orientation", "internal_bridge_angle", "internal_bridge_density",
    "internal_bridge_flow", "internal_bridge_speed", "internal_bridge_support_thickness",
    "internal_solid_filament_id", "internal_solid_infill_acceleration", "internal_solid_infill_flow_ratio",
    "internal_solid_infill_line_width", "internal_solid_infill_pattern", "internal_solid_infill_speed",
    "ironing_angle", "ironing_direction", "ironing_flow", "ironing_inset", "ironing_pattern", "ironing_spacing",
    "ironing_speed", "ironing_type", "is_infill_first", "lateral_lattice_angle_1", "lateral_lattice_angle_2",
    "layer_height", "line_width", "locked_skeleton_infill_pattern", "locked_skin_infill_pattern",
    "make_overhang_printable", "make_overhang_printable_angle", "make_overhang_printable_hole_size",
    "max_bridge_length", "max_travel_detour_distance", "max_volumetric_extrusion_rate_slope",
    "max_volumetric_extrusion_rate_slope_segment_length", "min_bead_width", "min_feature_size",
    "min_length_factor", "min_skirt_length", "min_width_top_surface", "minimum_sparse_infill_area",
    "mmu_segmented_region_interlocking_depth", "mmu_segmented_region_max_width", "modifier_ignore_infill",
    "monotonic_travel_into_wall", "only_one_wall_first_layer", "only_one_wall_top", "ooze_prevention",
    "outer_wall_acceleration", "outer_wall_filament_id", "outer_wall_flow_ratio", "outer_wall_jerk",
    "outer_wall_line_width", "outer_wall_speed", "overhang_1_4_speed", "overhang_2_4_speed", "overhang_3_4_speed",
    "overhang_4_4_speed", "overhang_flow_ratio", "overhang_reverse", "overhang_reverse_internal_only",
    "overhang_reverse_threshold", "overhang_totally_speed", "override_filament_scarf_seam_setting",
    "periodic_modifier", "periodic_modifier_apply_layers", "periodic_modifier_skip_layers", "precise_outer_wall",
    "precise_z_height", "preheat_steps", "preheat_time", "prime_tower_brim_width", "prime_tower_enable_framework",
    "prime_tower_extra_rib_length", "prime_tower_fillet_wall", "prime_tower_flat_ironing",
    "prime_tower_infill_gap", "prime_tower_lift_height", "prime_tower_lift_speed", "prime_tower_max_speed",
    "prime_tower_rib_wall", "prime_tower_rib_width", "prime_tower_skip_points", "prime_tower_width",
    "prime_volume", "prime_volume_mode", "print_flow_ratio", "print_in_clockwise", "print_order",
    "print_sequence", "raft_contact_distance", "raft_expansion", "raft_first_layer_density",
    "raft_first_layer_expansion", "raft_layers", "reduce_crossing_wall", "reduce_infill_retraction",
    "reduce_infill_retraction_mode", "resolution", "role_base_wipe_speed", "role_based_wipe_speed",
    "scarf_angle_threshold", "scarf_joint_flow_ratio", "scarf_joint_speed", "scarf_overhang_threshold",
    "seam_gap", "seam_placement_away_from_overhangs", "seam_position", "seam_slope_conditional",
    "seam_slope_entire_loop", "seam_slope_gap", "seam_slope_inner_walls", "seam_slope_min_length",
    "seam_slope_start_height", "seam_slope_steps", "seam_slope_type", "set_other_flow_ratios",
    "single_extruder_multi_material_priming", "single_loop_draft_shield", "skeleton_infill_density",
    "skeleton_infill_line_width", "skin_infill_density", "skin_infill_depth", "skin_infill_line_width",
    "skirt_distance", "skirt_height", "skirt_loops", "skirt_per_object", "skirt_speed", "skirt_start_angle",
    "skirt_type", "slice_closing_radius", "slicing_mode", "slow_down_layers", "slowdown_end_acc",
    "slowdown_end_height", "slowdown_end_speed", "slowdown_for_curled_perimeters", "slowdown_start_acc",
    "slowdown_start_height", "slowdown_start_speed", "small_area_infill_flow_compensation",
    "small_area_infill_flow_compensation_model", "small_perimeter_speed", "small_perimeter_threshold",
    "smooth_coefficient", "smooth_speed_discontinuity_area", "solid_infill_direction", "solid_infill_filament",
    "solid_infill_rotate_template", "sparse_infill_acceleration", "sparse_infill_anchor",
    "sparse_infill_anchor_max", "sparse_infill_density", "sparse_infill_filament", "sparse_infill_filament_id",
    "sparse_infill_flow_ratio", "sparse_infill_lattice_angle_1", "sparse_infill_lattice_angle_2",
    "sparse_infill_line_width", "sparse_infill_pattern", "sparse_infill_rotate_template", "sparse_infill_speed",
    "spiral_finishing_flow_ratio", "spiral_mode", "spiral_mode_max_xy_smoothing", "spiral_mode_smooth",
    "spiral_starting_flow_ratio", "staggered_inner_seams", "standby_temperature_delta", "sub_top_surface_pattern",
    "support_angle", "support_base_pattern", "support_base_pattern_spacing", "support_bottom_interface_spacing",
    "support_bottom_z_distance", "support_critical_regions_only", "support_expansion", "support_filament",
    "support_flow_ratio", "support_interface_bottom_layers", "support_interface_filament",
    "support_interface_flow_ratio", "support_interface_loop_pattern", "support_interface_not_for_body",
    "support_interface_pattern", "support_interface_spacing", "support_interface_speed",
    "support_interface_top_layers", "support_ironing", "support_ironing_direction", "support_ironing_flow",
    "support_ironing_inset", "support_ironing_pattern", "support_ironing_spacing", "support_ironing_speed",
    "support_line_width", "support_object_first_layer_gap", "support_object_xy_distance",
    "support_on_build_plate_only", "support_remove_small_overhang", "support_speed", "support_style",
    "support_threshold_angle", "support_threshold_overlap", "support_top_z_distance", "support_type",
    "symmetric_infill_y_axis", "thick_bridges", "thick_internal_bridges", "timelapse_type", "top_area_threshold",
    "top_bottom_infill_wall_overlap", "top_color_penetration_layers", "top_one_wall_type", "top_shell_layers",
    "top_shell_thickness", "top_solid_infill_flow_ratio", "top_surface_acceleration", "top_surface_density",
    "top_surface_filament_id", "top_surface_jerk", "top_surface_line_width", "top_surface_pattern",
    "top_surface_speed", "top_z_overrides_xy_distance", "travel_acceleration", "travel_jerk",
    "travel_short_distance_acceleration", "travel_speed", "travel_speed_z", "tree_support_adaptive_layer_height",
    "tree_support_angle_slow", "tree_support_auto_brim", "tree_support_branch_angle",
    "tree_support_branch_angle_organic", "tree_support_branch_diameter", "tree_support_branch_diameter_angle",
    "tree_support_branch_diameter_organic", "tree_support_branch_distance",
    "tree_support_branch_distance_organic", "tree_support_brim_width", "tree_support_tip_diameter",
    "tree_support_top_rate", "tree_support_wall_count", "vertical_shell_speed", "wall_direction",
    "wall_distribution_count", "wall_filament", "wall_generator", "wall_loops", "wall_sequence",
    "wall_transition_angle", "wall_transition_filter_deviation", "wall_transition_length",
    "wipe_before_external_loop", "wipe_on_loops", "wipe_speed", "wipe_tower_bridging", "wipe_tower_cone_angle",
    "wipe_tower_extra_flow", "wipe_tower_extra_rib_length", "wipe_tower_extra_spacing", "wipe_tower_filament",
    "wipe_tower_fillet_wall", "wipe_tower_max_purge_speed", "wipe_tower_no_sparse_layers", "wipe_tower_rib_width",
    "wipe_tower_rotation_angle", "wipe_tower_type", "wipe_tower_wall_type", "xy_contour_compensation",
    "xy_hole_compensation", "z_direction_outwall_speed_continuous",
];

/// Process settings that describe what the printer can do, not how the model
/// should print: on another printer, that printer's own are used.
const PRINTER_TIED: &[&str] = &[
    "accel_to_decel_enable", "accel_to_decel_factor", "default_junction_deviation", "enable_arc_fitting", "enable_height_slowdown", "enable_wrapping_detection",
    "exclude_object", "gcode_add_line_number", "gcode_comments", "gcode_label_objects", "single_extruder_multi_material_priming",
    "slowdown_end_acc", "slowdown_end_height", "slowdown_end_speed", "slowdown_start_acc", "slowdown_start_height", "slowdown_start_speed", "timelapse_type",
];

/// The same setting under Bambu Studio's name and OrcaSlicer's.
const SAME_SETTING: &[(&str, &str)] = &[
    ("role_base_wipe_speed", "role_based_wipe_speed"),
    ("sparse_infill_anchor", "infill_anchor"),
    ("sparse_infill_anchor_max", "infill_anchor_max"),
    ("prime_tower_rib_width", "wipe_tower_rib_width"),
    ("prime_tower_extra_rib_length", "wipe_tower_extra_rib_length"),
    ("prime_tower_fillet_wall", "wipe_tower_fillet_wall"),
    ("sparse_infill_filament", "sparse_infill_filament_id"),
    ("solid_infill_filament", "internal_solid_filament_id"),
];

/// Process settings that really are lists. Every other list has one entry per
/// nozzle (Bambu Studio 2), where other slicers have a single value.
const LISTS: &[&str] = &["small_area_infill_flow_compensation_model"];

/// How much of a project's own process to keep.
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Keep {
    /// Every process setting in the file.
    All,
    /// Only the ones changed from the slicer's own process.
    Changes,
}

/// A project's process settings, ready to go over the new printer's process.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Kept {
    pub values: Map<String, Value>,
    /// What changed or stayed behind on the way, in words.
    pub notes: Vec<String>,
}

/// One setting changed in a project, as its slicer recorded it.
#[derive(Clone, Debug, PartialEq, serde::Serialize)]
pub struct FileSetting {
    pub key: String,
    pub value: String,
}

/// Whether the project holds a real process, not just shapes and colors.
pub fn has_process(cfg: &Map<String, Value>) -> bool {
    cfg.contains_key("layer_height") && cfg.contains_key("wall_loops")
}

/// The settings listed as changed for one preset in the project: 0 is the
/// process, then each filament, then the printer. `None` when it doesn't say.
fn changed_at(cfg: &Map<String, Value>, at: usize) -> Option<Vec<String>> {
    let list = cfg.get("different_settings_to_system")?.as_array()?;
    let keys = list.get(at)?.as_str()?;
    Some(keys.split(';').map(str::trim).filter(|k| !k.is_empty() && !k.starts_with("compatible_")).map(str::to_string).collect())
}

/// The process settings changed for this project, or `None` when the file
/// doesn't say (SpoolBook's own named processes stand alone, so their list is empty).
pub fn process_changes(cfg: &Map<String, Value>) -> Option<Vec<String>> {
    let keys = changed_at(cfg, 0)?;
    if keys.is_empty() && one_of(cfg, "print_settings_id").starts_with("SB ·") {
        return None;
    }
    Some(keys.into_iter().filter(|k| k != "print_settings_id").collect())
}

/// A setting as text; `slot` picks one filament's entry.
fn text(cfg: &Map<String, Value>, key: &str, slot: Option<usize>) -> String {
    let one = |v: &Value| match v {
        Value::String(s) => s.clone(),
        v => v.to_string(),
    };
    match cfg.get(key) {
        Some(Value::Array(a)) => match slot {
            Some(i) => a.get(i).map(one).unwrap_or_default(),
            None if a.iter().all(|x| Some(x) == a.first()) => a.first().map(one).unwrap_or_default(),
            None => a.iter().map(one).collect::<Vec<_>>().join(", "),
        },
        Some(v) => one(v),
        None => String::new(),
    }
}

/// One setting where the file, the printer's own process and the result aren't all the same.
#[derive(Clone, Debug, PartialEq, serde::Serialize)]
pub struct CompareRow {
    pub key: String,
    /// The file's value, as this slicer and printer would take it. None: it can't come along.
    pub file: Option<String>,
    /// The printer's own process. None: the slicer's default, which the process doesn't list.
    pub printer: Option<String>,
    pub result: Option<String>,
    /// Whether the file lists it as changed for the model.
    pub changed: bool,
}

/// "0.20" and "0.2" are the same setting; "50%" and "50" aren't.
fn same_text(a: &str, b: &str) -> bool {
    a == b
        || match (a.trim_end_matches('%').parse::<f64>(), b.trim_end_matches('%').parse::<f64>()) {
            (Ok(x), Ok(y)) => x == y && a.ends_with('%') == b.ends_with('%'),
            _ => false,
        }
}

/// The file's settings (`file`, from [`kept_process`] with everything kept)
/// beside the printer's process and the result. `touched` are the settings
/// enchantments change: those show even when the process doesn't list them.
pub fn compare(cfg: &Map<String, Value>, file: &Map<String, Value>, base: &Map<String, Value>, result: &Map<String, Value>, touched: &[&str]) -> Vec<CompareRow> {
    let changes = process_changes(cfg).unwrap_or_default();
    let base = crate::settings_of(base);
    let mut keys: Vec<&String> = file.keys().chain(base.keys()).chain(result.keys()).filter(|k| !k.starts_with("compatible_") && !k.starts_with("print_extruder_") && *k != "print_settings_id").collect();
    keys.sort();
    keys.dedup();
    let show = |m: &Map<String, Value>, k: &str| m.contains_key(k).then(|| text(m, k, None));
    keys.into_iter()
        .filter_map(|k| {
            let changed = changes.contains(k);
            let row = CompareRow { key: k.clone(), file: show(file, k), printer: show(&base, k), result: show(result, k), changed };
            let known = changed || touched.contains(&k.as_str()) || (row.file.is_some() && row.printer.is_some());
            let differ = |a: &Option<String>, b: &Option<String>| match (a, b) {
                (Some(a), Some(b)) => !same_text(a, b),
                (a, b) => a != b,
            };
            (known && (differ(&row.file, &row.result) || differ(&row.printer, &row.result))).then_some(row)
        })
        .collect()
}

pub(crate) fn process_settings(cfg: &Map<String, Value>) -> Option<Vec<FileSetting>> {
    Some(process_changes(cfg)?.into_iter().map(|key| FileSetting { value: text(cfg, &key, None), key }).collect())
}

/// Per filament of the project: the settings changed from its preset.
pub(crate) fn filament_settings(cfg: &Map<String, Value>, filaments: usize) -> Vec<Vec<FileSetting>> {
    (0..filaments)
        .map(|i| changed_at(cfg, i + 1).unwrap_or_default().into_iter().filter(|k| k != "filament_settings_id").map(|key| FileSetting { value: text(cfg, &key, Some(i)), key }).collect())
        .collect()
}

/// The printer settings changed in the project. They never go to another printer.
pub(crate) fn printer_settings(cfg: &Map<String, Value>, filaments: usize) -> Vec<String> {
    changed_at(cfg, filaments + 1).unwrap_or_default().into_iter().filter(|k| k != "printer_settings_id").collect()
}

/// The filament-number settings: 0 is "the object's own", others follow the slots.
pub(crate) fn is_filament_no(key: &str) -> bool {
    key.ends_with("_filament") || key.ends_with("_filament_id")
}

fn number(v: Option<&Value>) -> Option<f64> {
    match v? {
        Value::Array(a) => number(a.first()),
        Value::String(s) => s.trim().parse().ok(),
        Value::Number(n) => n.as_f64(),
        _ => None,
    }
}

/// Bambu Studio's and OrcaSlicer's words for how solid vertical shells are.
fn shell_word(v: &str, base: Option<&Value>) -> Option<&'static str> {
    const WORDS: [(&str, &str); 3] = [("enabled", "ensure_all"), ("partial", "ensure_moderate"), ("disabled", "none")];
    let base = base?.as_str()?;
    let bambu = WORDS.iter().any(|w| w.0 == base);
    if bambu {
        WORDS.iter().find(|w| w.1 == v).map(|w| w.0).or((v == "ensure_critical_only").then_some("partial"))
    } else {
        WORDS.iter().find(|w| w.0 == v).map(|w| w.1)
    }
}

/// Whether one slicer has an on/off switch where the other has a word ("1"
/// and "disabled" for arc fitting): neither would understand the other's.
fn other_words(v: &Value, base: Option<&Value>) -> bool {
    let first = |v: &Value| match v {
        Value::Array(a) => a.first().and_then(Value::as_str).map(str::to_string),
        v => v.as_str().map(str::to_string),
    };
    let (Some(v), Some(b)) = (first(v), base.and_then(first)) else { return false };
    let switch = |s: &str| s == "0" || s == "1";
    let word = |s: &str| s.starts_with(|c: char| c.is_ascii_alphabetic());
    (switch(&v) && word(&b)) || (word(&v) && switch(&b))
}

/// `v` in the shape this slicer uses for the setting.
fn shaped(key: &str, v: &Value, base: Option<&Value>) -> Value {
    if LISTS.contains(&key) {
        return v.clone();
    }
    match (v, base) {
        (Value::Array(a), Some(Value::Array(b))) if a.len() != b.len() && !a.is_empty() => Value::Array(vec![a[0].clone(); b.len().max(1)]),
        (Value::Array(a), Some(b)) if !b.is_array() && !a.is_empty() => a[0].clone(),
        (v, Some(Value::Array(b))) if !v.is_array() => Value::Array(vec![v.clone(); b.len().max(1)]),
        _ => v.clone(),
    }
}

/// The project's own process settings for a printer: `cfg` is the project's
/// settings, `base` the new printer's process they go over, `machine` the
/// printer, and `remap` the new number of each of the project's filaments.
/// On another printer, speeds and accelerations stay inside its limits and
/// settings that belong to the printer itself are left as they are there.
pub fn kept_process(cfg: &Map<String, Value>, keep: Keep, base: &Map<String, Value>, machine: &Map<String, Value>, remap: &[usize]) -> Kept {
    let mut out = Kept::default();
    let changes = process_changes(cfg).unwrap_or_default();
    let same_printer = !one_of(cfg, "printer_model").is_empty()
        && one_of(cfg, "printer_model") == one_of(machine, "printer_model")
        && number(cfg.get("nozzle_diameter")) == number(machine.get("nozzle_diameter"));
    // A setting changed on purpose is taken even when it isn't on the list,
    // unless it could run a program or names the preset itself.
    let wanted: Vec<&str> = match keep {
        Keep::All => PROCESS_KEYS.iter().copied().chain(changes.iter().map(String::as_str)).collect(),
        Keep::Changes => changes.iter().map(String::as_str).collect(),
    };
    let mut left: Vec<&str> = Vec::new();
    let mut reworded: Vec<&str> = Vec::new();
    for key in wanted {
        let Some(v) = cfg.get(key) else { continue };
        if out.values.contains_key(key) || matches!(key, "post_process" | "filename_format") || key.starts_with("print_extruder_") {
            continue;
        }
        if !same_printer && PRINTER_TIED.contains(&key) {
            if changes.iter().any(|c| c == key) {
                left.push(key);
            }
            continue;
        }
        let mut v = v.clone();
        if is_filament_no(key) {
            let n = number(Some(&v)).unwrap_or(0.0) as usize;
            if n > 0 {
                v = Value::String(remap.get(n - 1).copied().unwrap_or(n).to_string());
            }
        }
        if key == "ensure_vertical_shell_thickness" {
            if let Some(w) = v.as_str().and_then(|s| shell_word(s, base.get(key))) {
                v = Value::String(w.into());
            }
        }
        if other_words(&v, base.get(key)) {
            if changes.iter().any(|c| c == key) {
                reworded.push(key);
            }
            continue;
        }
        out.values.insert(key.to_string(), shaped(key, &v, base.get(key)));
    }
    // The other slicer family's name for the same setting, when the file has only one.
    let alias = |values: &mut Map<String, Value>, from: &str, to: &str, v: Value| {
        if values.contains_key(from) && !cfg.contains_key(to) {
            values.insert(to.to_string(), shaped(to, &v, base.get(to)));
        }
    };
    for (a, b) in SAME_SETTING {
        for (from, to) in [(a, b), (b, a)] {
            if let Some(v) = out.values.get(*from).cloned() {
                alias(&mut out.values, from, to, v);
            }
        }
    }
    if let Some(v) = out.values.get("wall_filament").cloned() {
        alias(&mut out.values, "wall_filament", "outer_wall_filament_id", v.clone());
        alias(&mut out.values, "wall_filament", "inner_wall_filament_id", v);
    }
    if let Some(v) = out.values.get("top_one_wall_type").and_then(Value::as_str).map(str::to_string) {
        alias(&mut out.values, "top_one_wall_type", "only_one_wall_top", Value::String(if v == "not apply" { "0" } else { "1" }.into()));
    } else if let Some(v) = out.values.get("only_one_wall_top").and_then(Value::as_str).map(str::to_string) {
        alias(&mut out.values, "only_one_wall_top", "top_one_wall_type", Value::String(if v == "1" { "all top" } else { "not apply" }.into()));
    }
    if !same_printer {
        clamp(&mut out, machine);
    }
    if let (Some(h), Some(max)) = (number(out.values.get("layer_height")), number(machine.get("max_layer_height")).filter(|m| *m > 0.0)) {
        if h > max + 1e-6 {
            out.notes.push(format!("The file's {h} mm layers are thicker than this printer's nozzle allows ({max} mm): pick one of the printer's own processes, or lower the layer height in the slicer."));
        }
    }
    if !left.is_empty() {
        out.notes.push(format!("These changes in the file belong to its old printer, so this printer's own are used: {}.", words(&left)));
    }
    if !reworded.is_empty() {
        out.notes.push(format!("This slicer has other choices for these changes in the file, so set them there if you need them: {}.", words(&reworded)));
    }
    if cfg.get("post_process").is_some_and(|v| match v {
        Value::Array(a) => a.iter().any(|x| x.as_str().is_some_and(|s| !s.trim().is_empty())),
        Value::String(s) => !s.trim().is_empty(),
        _ => false,
    }) {
        out.notes.push("The file runs a post-processing script when it's sliced. SpoolBook left that out, because scripts from a file can run programs on your computer. Add it back in the slicer if it's yours.".into());
    }
    out
}

/// Leaves out values only another slicer understands, so the printer's own
/// are used. Bambu Studio's -1 for the first raft layer's expansion means
/// "auto"; the others refuse a project with it.
pub fn for_slicer(values: &mut Map<String, Value>, slicer: &str) {
    const KEY: &str = "raft_first_layer_expansion";
    if slicer != "bambu-studio" && number(values.get(KEY)).is_some_and(|n| n < 0.0) {
        values.remove(KEY);
    }
}

fn words(keys: &[&str]) -> String {
    keys.iter().map(|k| k.replace('_', " ")).collect::<Vec<_>>().join(", ")
}

/// Keeps plain speeds, accelerations and jerks inside the printer's limits.
fn clamp(out: &mut Kept, machine: &Map<String, Value>) {
    // The lower of X and Y, in the printer's normal mode (the first entry).
    let limit = |k: &str| {
        let xy = [number(machine.get(&format!("{k}_x"))), number(machine.get(&format!("{k}_y")))];
        xy.into_iter().flatten().filter(|n| *n > 0.0).reduce(f64::min)
    };
    let (speed, jerk, axis) = (limit("machine_max_speed"), limit("machine_max_jerk"), limit("machine_max_acceleration"));
    let extruding = [number(machine.get("machine_max_acceleration_extruding")).filter(|n| *n > 0.0), axis].into_iter().flatten().reduce(f64::min);
    let travel = [number(machine.get("machine_max_acceleration_travel")).filter(|n| *n > 0.0), axis].into_iter().flatten().reduce(f64::min);
    let mut lowered: Vec<String> = Vec::new();
    for (k, v) in out.values.iter_mut() {
        let max = if k == "travel_speed_z" {
            number(machine.get("machine_max_speed_z")).filter(|n| *n > 0.0)
        } else if k.ends_with("_speed") {
            speed
        } else if k.ends_with("_acceleration") {
            if k.contains("travel") { travel } else { extruding }
        } else if k.ends_with("_jerk") {
            jerk
        } else {
            None
        };
        let Some(max) = max else { continue };
        // "50%" is a share of another setting, which has its own limit.
        let lower = |x: &mut Value| {
            let over = number(Some(x)).is_some_and(|n| n > max);
            if over {
                *x = Value::String(format!("{max}"));
            }
            over
        };
        let hit = match v {
            Value::Array(a) => a.iter_mut().map(lower).fold(false, |a, b| a || b),
            x => lower(x),
        };
        if hit {
            lowered.push(format!("{} ({max})", k.replace('_', " ")));
        }
    }
    if !lowered.is_empty() {
        out.notes.push(format!("Lowered to what this printer allows: {}.", lowered.join(", ")));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn m(v: Value) -> Map<String, Value> {
        v.as_object().unwrap().clone()
    }
    fn file() -> Map<String, Value> {
        m(json!({
            "print_settings_id": "0.16mm Optimal @BBL A1", "printer_model": "Bambu Lab A1", "nozzle_diameter": ["0.4"],
            "layer_height": "0.16", "wall_loops": "5", "sparse_infill_density": "40%", "outer_wall_speed": ["200"], "travel_speed": ["700"],
            "outer_wall_acceleration": ["5000"], "sparse_infill_acceleration": ["100%"], "support_filament": "0", "support_interface_filament": "3",
            "enable_arc_fitting": "1", "ensure_vertical_shell_thickness": "enabled", "top_one_wall_type": "all top", "sparse_infill_anchor": "400%",
            "nozzle_temperature": ["225", "220"], "machine_start_gcode": "A1 ONLY", "post_process": [],
            "different_settings_to_system": ["wall_loops;sparse_infill_density;enable_arc_fitting", "nozzle_temperature", "", "machine_start_gcode"],
        }))
    }
    fn base() -> Map<String, Value> {
        m(json!({ "layer_height": "0.2", "wall_loops": "2", "outer_wall_speed": "160", "travel_speed": "500", "outer_wall_acceleration": "3000", "enable_arc_fitting": "0", "ensure_vertical_shell_thickness": "ensure_all" }))
    }
    fn machine() -> Map<String, Value> {
        m(json!({ "printer_model": "Other", "nozzle_diameter": ["0.4"], "machine_max_speed_x": ["500", "200"], "machine_max_speed_y": ["500", "200"], "machine_max_acceleration_extruding": ["4000"], "max_layer_height": ["0.28"] }))
    }

    #[test]
    fn bambu_auto_raft_stays_in_bambu_studio() {
        let v = || m(json!({ "raft_first_layer_expansion": "-1", "raft_layers": "2" }));
        let after = |mut x: Map<String, Value>, slicer| {
            for_slicer(&mut x, slicer);
            x
        };
        assert_eq!(after(v(), "bambu-studio"), v());
        assert_eq!(after(v(), "orcaslicer"), m(json!({ "raft_layers": "2" })));
        let own = m(json!({ "raft_first_layer_expansion": "3" }));
        assert_eq!(after(own.clone(), "orcaslicer"), own);
    }

    #[test]
    fn everything_in_the_file_is_kept() {
        let k = kept_process(&file(), Keep::All, &base(), &machine(), &[2, 1, 4]);
        assert_eq!(k.values["layer_height"], json!("0.16"));
        assert_eq!(k.values["wall_loops"], json!("5"));
        assert_eq!(k.values["sparse_infill_density"], json!("40%"));
        // One value per nozzle becomes this slicer's single value.
        assert_eq!(k.values["outer_wall_speed"], json!("200"));
        // Filament numbers follow the slots; 0 stays "the object's own".
        assert_eq!(k.values["support_interface_filament"], json!("4"));
        assert_eq!(k.values["support_filament"], json!("0"));
        // The other slicer's names and words.
        assert_eq!(k.values["ensure_vertical_shell_thickness"], json!("ensure_all"));
        assert_eq!(k.values["only_one_wall_top"], json!("1"));
        assert_eq!(k.values["infill_anchor"], json!("400%"));
        // Never the printer's or the filaments' settings.
        for key in ["machine_start_gcode", "nozzle_temperature", "nozzle_diameter", "printer_model", "print_settings_id", "different_settings_to_system"] {
            assert!(!k.values.contains_key(key), "{key}");
        }
    }

    #[test]
    fn another_printer_keeps_its_own_limits() {
        let k = kept_process(&file(), Keep::All, &base(), &machine(), &[]);
        assert_eq!(k.values["travel_speed"], json!("500"));
        assert_eq!(k.values["outer_wall_acceleration"], json!("4000"));
        assert_eq!(k.values["sparse_infill_acceleration"], json!(["100%"]));
        assert!(!k.values.contains_key("enable_arc_fitting"));
        assert!(k.notes.iter().any(|n| n.contains("travel speed (500)") && n.contains("outer wall acceleration (4000)")));
        assert!(k.notes.iter().any(|n| n.contains("enable arc fitting")));
        // The printer it was made for: nothing is touched.
        let mut same = machine();
        same.insert("printer_model".into(), json!("Bambu Lab A1"));
        let k = kept_process(&file(), Keep::All, &base(), &same, &[]);
        assert_eq!(k.values["travel_speed"], json!("700"));
        assert_eq!(k.values["enable_arc_fitting"], json!("1"));
        assert!(k.notes.is_empty(), "{:?}", k.notes);
    }

    #[test]
    fn a_switch_never_replaces_a_word() {
        let mut b = base();
        b.insert("enable_arc_fitting".into(), json!("disabled"));
        let mut same = machine();
        same.insert("printer_model".into(), json!("Bambu Lab A1"));
        let k = kept_process(&file(), Keep::All, &b, &same, &[]);
        assert!(!k.values.contains_key("enable_arc_fitting"));
        assert!(k.notes.iter().any(|n| n.contains("other choices") && n.contains("enable arc fitting")));
    }

    #[test]
    fn only_the_models_changes() {
        let k = kept_process(&file(), Keep::Changes, &base(), &machine(), &[]);
        assert_eq!(k.values.keys().collect::<std::collections::BTreeSet<_>>().into_iter().collect::<Vec<_>>(), ["sparse_infill_density", "wall_loops"]);
    }

    #[test]
    fn compares_file_printer_and_result() {
        let (f, b) = (file(), base());
        let all = kept_process(&f, Keep::All, &b, &machine(), &[]).values;
        let mut result = b.clone();
        result.extend(kept_process(&f, Keep::Changes, &b, &machine(), &[]).values);
        result.insert("ironing_type".into(), json!("top"));
        let rows = compare(&f, &all, &b, &result, &["ironing_type"]);
        let row = |k: &str| rows.iter().find(|r| r.key == k);
        let s = |x: &str| Some(x.to_string());
        assert_eq!(row("wall_loops"), Some(&CompareRow { key: "wall_loops".into(), file: s("5"), printer: s("2"), result: s("5"), changed: true }));
        assert_eq!(row("layer_height"), Some(&CompareRow { key: "layer_height".into(), file: s("0.16"), printer: s("0.2"), result: s("0.2"), changed: false }));
        assert_eq!(row("ironing_type").unwrap().printer, None);
        // The same everywhere, or only the slicer's default against the file's: not worth a row.
        assert!(row("ensure_vertical_shell_thickness").is_none() && row("support_filament").is_none());
        assert!(same_text("0.20", "0.2") && !same_text("50%", "50"));
    }

    #[test]
    fn scripts_stay_behind_and_thick_layers_are_named() {
        let mut f = file();
        f.insert("post_process".into(), json!(["/tmp/run.sh"]));
        f.insert("layer_height".into(), json!("0.4"));
        f.insert("different_settings_to_system".into(), json!(["post_process;layer_height"]));
        for keep in [Keep::All, Keep::Changes] {
            let k = kept_process(&f, keep, &base(), &machine(), &[]);
            assert!(!k.values.contains_key("post_process"));
            assert!(k.notes.iter().any(|n| n.contains("post-processing script")));
            assert!(k.notes.iter().any(|n| n.contains("0.4 mm layers")));
        }
    }

    #[test]
    fn says_what_changed_in_the_file() {
        let f = file();
        let p = process_settings(&f).unwrap();
        assert_eq!(p[0], FileSetting { key: "wall_loops".into(), value: "5".into() });
        assert_eq!(filament_settings(&f, 2), vec![vec![FileSetting { key: "nozzle_temperature".into(), value: "225".into() }], vec![]]);
        assert_eq!(printer_settings(&f, 2), ["machine_start_gcode"]);
        // SpoolBook's own processes don't list theirs, and some files have no list at all.
        let mut sb = f.clone();
        sb.insert("print_settings_id".into(), json!("SB · 0.16mm Optimal @Big One"));
        sb.insert("different_settings_to_system".into(), json!(["", ""]));
        assert_eq!(process_settings(&sb), None);
        sb.remove("different_settings_to_system");
        assert_eq!(process_settings(&sb), None);
    }

    /// A real Bambu Studio project onto a real Anycubic printer, and an Anycubic
    /// one onto a Bambu (SPOOLBOOK_OPC_DIR holds the packs and samples, not in CI).
    #[test]
    fn real_projects_keep_their_settings() {
        let Some(dir) = std::env::var_os("SPOOLBOOK_OPC_DIR").map(std::path::PathBuf::from) else { return };
        let d = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(d.path().join("system")).unwrap();
        for f in ["Anycubic.opc", "BBL.opc"] {
            std::fs::copy(dir.join(f), d.path().join("system").join(f)).unwrap();
        }
        let ix = crate::Index::build(d.path(), None);
        for (file, printer, process) in [
            ("bambu-a1.3mf", "Anycubic Kobra S1 Max 0.4 nozzle", "0.20mm Standard @Anycubic Kobra S1 Max 0.4 nozzle"),
            ("acn-sn1.3mf", "Bambu Lab A1 0.4 nozzle", "0.20mm Standard @BBL A1"),
        ] {
            let cfg = crate::project::project_settings(&std::fs::read(dir.join(file)).unwrap()).unwrap();
            let (base, machine) = (ix.resolve("process", process).unwrap(), ix.resolve("machine", printer).unwrap());
            for keep in [Keep::All, Keep::Changes] {
                let k = kept_process(&cfg, keep, &base, &machine, &[]);
                eprintln!("{file} {keep:?}: {} kept; {:?}", k.values.len(), k.notes);
                for (key, v) in &k.values {
                    if let Some(b) = base.get(key) {
                        assert_eq!(b.is_array(), v.is_array(), "{key}");
                    }
                    if keep == Keep::Changes || ["ensure_vertical_shell_thickness", "layer_height", "wall_loops", "travel_speed"].contains(&key.as_str()) {
                        eprintln!("  {key}: {} -> {v}", base.get(key).unwrap_or(&Value::Null));
                    }
                }
                if keep == Keep::All {
                    assert_eq!(k.values["layer_height"], cfg["layer_height"]);
                    assert_eq!(k.values["enable_support"], cfg["enable_support"]);
                }
                assert!(!k.values.keys().any(|k| k.starts_with("machine_") || k.starts_with("filament_") || k.contains("nozzle_temperature")));
            }
        }
    }
}
