//! `.3mf` project viewer (phase A): plates, real bed size, per-object/part
//! filament assignments, and lazy per-object mesh loading.
//!
//! Streams `.model` XML and reads settings from the archive through the shared
//! hardened zip reader in `crate::mesh`.

use std::collections::HashMap;
use std::path::Path;

use serde::Serialize;

use crate::mesh::{
    apply, attr, parse_model_stream, read_entry_to_string, safe_zip_entry_name, stream_zip_entries,
    then, thin_tris, thin_tris_with_colors, ModelParseMode, ModelStreamMeta, Obj, ReadLimits, Tri,
    Xf,
};

/// Default per-object triangle budget for the project viewer.
pub const OBJECT_TRI_BUDGET: usize = 150_000;
/// Default per-file triangle budget across all objects in a project.
pub const FILE_TRI_BUDGET: usize = 1_500_000;

const DEFAULT_FILAMENT_COLOR: &str = "#8B949E";

#[derive(Debug, Clone, Serialize)]
pub struct ProjectView {
    pub bed: Bed,
    pub plates: Vec<Plate>,
    pub objects: Vec<ViewObject>,
    pub filaments: Vec<ViewFilament>,
    pub slicer: Option<String>,
    pub thinned: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct Bed {
    pub width: f32,
    pub depth: f32,
    pub origin: [f32; 2],
    pub shape: Vec<[f32; 2]>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Plate {
    pub index: u32,
    pub name: Option<String>,
    pub offset: [f32; 2],
}

#[derive(Debug, Clone, Serialize)]
pub struct ViewObject {
    pub id: String,
    pub name: String,
    pub plate: u32,
    pub filament: Option<u32>,
    pub transform: [f32; 12],
    pub triangles: u32,
    /// Distinct non-zero painted color slot numbers used on this object's faces.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub painted_colors: Vec<u8>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ViewFilament {
    pub index: u32,
    pub color: String,
    pub kind: Option<String>,
    pub name: Option<String>,
    /// One filament number for a normal slot, or two or more for a mixed slot.
    pub filaments: Vec<u32>,
    /// Each component's share (adding up to 1), for a mixed slot.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub shares: Vec<f64>,
    /// True when a mixed slot's shares change with height.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub gradient: bool,
}

#[derive(Debug, Clone)]
pub struct ProjectMesh {
    pub tris: Vec<Tri>,
    /// Per-triangle painted color slot (`0` = part's own filament).
    /// `None` when nothing in this object is painted.
    pub colors: Option<Vec<u8>>,
}

fn want_project_entry(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower.ends_with(".model")
        || lower == "metadata/model_settings.config"
        || lower == "metadata/project_settings.config"
}

fn normalize_hex_color(raw: &str) -> Option<String> {
    let s = raw.trim().trim_start_matches('#');
    let hex = s.get(..6)?;
    if hex.chars().all(|c| c.is_ascii_hexdigit()) {
        Some(format!("#{}", hex.to_ascii_uppercase()))
    } else {
        None
    }
}

fn unescape_xml(s: &str) -> String {
    s.replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
}

#[derive(Default)]
struct ProjectSettings {
    bed: Option<Bed>,
    filaments: Vec<ViewFilament>,
}

/// A printer's bed from a preset's `printable_area`: ["0x0", "256x0", "256x256", "0x256"].
pub fn bed_from_area(area: &serde_json::Value) -> Option<Bed> {
    let arr = area.as_array()?;
    let mut shape = Vec::new();
    for item in arr {
        let Some(s) = item.as_str() else { continue };
        let Some((xs, ys)) = s.split_once('x').or_else(|| s.split_once('X')) else {
            continue;
        };
        let (Ok(x), Ok(y)) = (xs.trim().parse::<f32>(), ys.trim().parse::<f32>()) else {
            continue;
        };
        if x.is_finite() && y.is_finite() {
            shape.push([x, y]);
        }
    }
    if shape.len() < 3 {
        return None;
    }
    let (mut min_x, mut max_x) = (f32::MAX, f32::MIN);
    let (mut min_y, mut max_y) = (f32::MAX, f32::MIN);
    for p in &shape {
        min_x = min_x.min(p[0]);
        max_x = max_x.max(p[0]);
        min_y = min_y.min(p[1]);
        max_y = max_y.max(p[1]);
    }
    let width = max_x - min_x;
    let depth = max_y - min_y;
    if width > 0.0 && depth > 0.0 && width.is_finite() && depth.is_finite() {
        Some(Bed {
            width,
            depth,
            origin: [min_x, min_y],
            shape,
        })
    } else {
        None
    }
}

fn parse_project_settings(text: &str) -> ProjectSettings {
    let Ok(v) = serde_json::from_str::<serde_json::Value>(text) else {
        return ProjectSettings::default();
    };

    let bed = v.get("printable_area").and_then(bed_from_area);

    let str_vec = |key: &str| -> Vec<String> {
        v.get(key)
            .and_then(|a| a.as_array())
            .map(|arr| {
                arr.iter()
                    .map(|x| x.as_str().unwrap_or("").trim().to_string())
                    .collect()
            })
            .unwrap_or_default()
    };

    let colors = str_vec("filament_colour");
    let types = str_vec("filament_type");
    let names = str_vec("filament_settings_id");
    let parsed_mixes = v
        .as_object()
        .map(spoolbook_slicers::mixed::mixes)
        .unwrap_or_default();
    let mix_by_num: HashMap<usize, &spoolbook_slicers::mixed::Mix> = parsed_mixes
        .iter()
        .map(|m| (m.number, m))
        .collect();
    let count = colors
        .len()
        .max(types.len())
        .max(names.len())
        .max(
            v.get("filament_is_mixed")
                .and_then(|a| a.as_array())
                .map_or(0, Vec::len),
        );
    let mut filaments = Vec::with_capacity(count);
    for i in 0..count {
        let index = (i + 1) as u32;
        let color = colors
            .get(i)
            .and_then(|c| normalize_hex_color(c))
            .unwrap_or_else(|| DEFAULT_FILAMENT_COLOR.to_string());
        let kind = types.get(i).filter(|s| !s.is_empty()).cloned();
        let name = names.get(i).filter(|s| !s.is_empty()).cloned();
        let (filaments_list, shares, gradient) = if let Some(m) = mix_by_num.get(&(i + 1)) {
            (
                m.components.iter().map(|&c| c as u32).collect(),
                m.shares.clone(),
                m.gradient,
            )
        } else {
            (vec![index], Vec::new(), false)
        };
        filaments.push(ViewFilament {
            index,
            color,
            kind,
            name,
            filaments: filaments_list,
            shares,
            gradient,
        });
    }

    ProjectSettings { bed, filaments }
}

#[derive(Default)]
struct ModelSettings {
    object_name: HashMap<String, String>,
    object_extruder: HashMap<String, u32>,
    part_name: HashMap<(String, String), String>,
    part_extruder: HashMap<(String, String), u32>,
    plates: Vec<RawPlate>,
}

struct RawPlate {
    index: u32,
    name: Option<String>,
    /// Object IDs placed on this plate (may repeat for multiple instances).
    object_ids: Vec<String>,
}

fn meta_value(xml: &str, key: &str) -> Option<String> {
    for chunk in xml.split("<metadata ").skip(1) {
        let end = chunk
            .find("/>")
            .or_else(|| chunk.find('>'))
            .unwrap_or(chunk.len());
        let tag = format!(" {}", &chunk[..end]);
        if attr(&tag, "key") == Some(key) {
            return attr(&tag, "value").map(str::to_string);
        }
    }
    None
}

fn parse_model_settings(xml: &str) -> ModelSettings {
    let mut out = ModelSettings::default();

    for chunk in xml.split("<object ").skip(1) {
        let Some(gt) = chunk.find('>') else { continue };
        let head = format!(" {}", &chunk[..gt]);
        let Some(oid) = attr(&head, "id") else {
            continue;
        };
        let body = &chunk[gt + 1..chunk.find("</object>").unwrap_or(chunk.len())];
        let own_end = body.find("<part ").unwrap_or(body.len());
        let own = &body[..own_end];
        if let Some(n) = meta_value(own, "name")
            .map(|s| unescape_xml(&s))
            .filter(|s| !s.trim().is_empty())
        {
            out.object_name.insert(oid.to_string(), n);
        }
        if let Some(e) = meta_value(own, "extruder")
            .and_then(|s| s.parse::<u32>().ok())
            .filter(|&n| n > 0)
        {
            out.object_extruder.insert(oid.to_string(), e);
        }
        for part in body.split("<part ").skip(1) {
            let Some(pgt) = part.find('>') else { continue };
            let phead = format!(" {}", &part[..pgt]);
            let Some(pid) = attr(&phead, "id") else {
                continue;
            };
            let pbody = &part[pgt + 1..part.find("</part>").unwrap_or(part.len())];
            if let Some(n) = meta_value(pbody, "name")
                .map(|s| unescape_xml(&s))
                .filter(|s| !s.trim().is_empty())
            {
                out.part_name.insert((oid.to_string(), pid.to_string()), n);
            }
            if let Some(e) = meta_value(pbody, "extruder")
                .and_then(|s| s.parse::<u32>().ok())
                .filter(|&n| n > 0)
            {
                out.part_extruder
                    .insert((oid.to_string(), pid.to_string()), e);
            }
        }
    }

    for (pos, chunk) in xml.split("<plate>").skip(1).enumerate() {
        let body = &chunk[..chunk.find("</plate>").unwrap_or(chunk.len())];
        let header_end = body.find("<model_instance>").unwrap_or(body.len());
        let header = &body[..header_end];
        let index = meta_value(header, "plater_id")
            .and_then(|s| s.parse::<u32>().ok())
            .filter(|&n| n > 0)
            .unwrap_or((pos + 1) as u32);
        let name = meta_value(header, "plater_name")
            .map(|s| unescape_xml(&s))
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let mut object_ids = Vec::new();
        for inst in body.split("<model_instance>").skip(1) {
            let ibody = &inst[..inst.find("</model_instance>").unwrap_or(inst.len())];
            if let Some(oid) = meta_value(ibody, "object_id") {
                object_ids.push(oid.to_string());
            }
        }
        out.plates.push(RawPlate {
            index,
            name,
            object_ids,
        });
    }

    out.plates.sort_by_key(|p| p.index);
    out
}

/// Plate grid offset matching Bambu Studio / OrcaSlicer's layout (`cols = ceil(sqrt(count))`).
fn plate_offset(
    plate_index_1based: u32,
    plate_count: usize,
    bed_width: f32,
    bed_depth: f32,
) -> [f32; 2] {
    let i = plate_index_1based.saturating_sub(1) as usize;
    let v = (plate_count.max(1) as f64).sqrt();
    let r = v.round();
    let cols = (if v > r { r + 1.0 } else { r }).max(1.0) as usize;
    let col = (i % cols) as f32;
    let row = (i / cols) as f32;
    [col * bed_width * 1.2, -(row) * bed_depth * 1.2]
}

struct LeafMesh {
    id: String,
    model_file: String,
    mesh_id: String,
    part_id: Option<String>,
    transform: Xf,
    level_deltas: spoolbook_slicers::paint::LevelDeltas,
    painted_colors: Vec<u8>,
    mesh_name: Option<String>,
    basemat_key: Option<(String, String, u32)>,
}

fn collect_leaves(
    objs: &HashMap<(String, String), Obj>,
    key: &(String, String),
    root_id: &str,
    m: &Xf,
    depth: u32,
    via_component: bool,
    out: &mut Vec<LeafMesh>,
) {
    if depth > 8 {
        return;
    }
    match objs.get(key) {
        Some(Obj::Mesh {
            tris,
            tri_paint,
            summary,
            name,
            pid,
            pindex,
            tri_mat,
            ..
        }) => {
            let (tri_count, level_deltas, painted_colors) = if let Some(s) = summary {
                (s.tri_count, s.level_deltas, s.painted_colors.clone())
            } else {
                let mut deltas: spoolbook_slicers::paint::LevelDeltas =
                    [0; spoolbook_slicers::paint::MAX_PAINT_DEPTH + 1];
                let mut colors = Vec::new();
                if tri_paint.is_empty() {
                    deltas[0] = tris.len();
                } else {
                    deltas[0] = tris.len().saturating_sub(tri_paint.len());
                    for (_, p) in tri_paint.iter() {
                        spoolbook_slicers::paint::inspect_paint_levels(p, &mut deltas, &mut colors);
                    }
                    colors.sort_unstable();
                }
                (tris.len(), deltas, colors)
            };
            if tri_count == 0 {
                return;
            }
            let (id, part_id) = if via_component {
                (
                    format!("{}#{}/{}", key.0, root_id, key.1),
                    Some(key.1.clone()),
                )
            } else {
                (format!("{}#{}", key.0, key.1), None)
            };
            let basemat_key = match (pid, pindex) {
                (Some(p), Some(idx)) => Some((key.0.clone(), p.clone(), *idx)),
                _ => tri_mat
                    .as_ref()
                    .map(|(p, idx)| (key.0.clone(), p.clone(), *idx)),
            };
            out.push(LeafMesh {
                id,
                model_file: key.0.clone(),
                mesh_id: key.1.clone(),
                part_id,
                transform: *m,
                level_deltas,
                painted_colors,
                mesh_name: name.clone(),
                basemat_key,
            });
        }
        Some(Obj::Parts { parts, .. }) => {
            for (f, oid, x) in parts {
                collect_leaves(
                    objs,
                    &(f.clone(), oid.clone()),
                    root_id,
                    &then(x, m),
                    depth + 1,
                    true,
                    out,
                );
            }
        }
        None => {}
    }
}

fn bbox_bed(objs: &HashMap<(String, String), Obj>, leaves: &[LeafMesh]) -> Bed {
    let (mut min_x, mut max_x) = (f32::MAX, f32::MIN);
    let (mut min_y, mut max_y) = (f32::MAX, f32::MIN);
    for leaf in leaves {
        if let Some(Obj::Mesh { verts, .. }) =
            objs.get(&(leaf.model_file.clone(), leaf.mesh_id.clone()))
        {
            for v in verts {
                let p = apply(&leaf.transform, *v);
                if p[0].is_finite() && p[1].is_finite() {
                    min_x = min_x.min(p[0]);
                    max_x = max_x.max(p[0]);
                    min_y = min_y.min(p[1]);
                    max_y = max_y.max(p[1]);
                }
            }
        }
    }
    if !min_x.is_finite() || !max_x.is_finite() || !min_y.is_finite() || !max_y.is_finite() {
        return Bed {
            width: 200.0,
            depth: 200.0,
            origin: [0.0, 0.0],
            shape: vec![[0.0, 0.0], [200.0, 0.0], [200.0, 200.0], [0.0, 200.0]],
        };
    }
    let span = (max_x - min_x).max(max_y - min_y).max(1.0);
    let margin = (span * 0.15).clamp(15.0, 40.0);
    let ox = (min_x - margin).floor();
    let oy = (min_y - margin).floor();
    let width = ((max_x - min_x) + margin * 2.0).ceil().max(100.0);
    let depth = ((max_y - min_y) + margin * 2.0).ceil().max(100.0);
    Bed {
        width,
        depth,
        origin: [ox, oy],
        shape: vec![
            [ox, oy],
            [ox + width, oy],
            [ox + width, oy + depth],
            [ox, oy + depth],
        ],
    }
}

/// Parses a `.3mf` project into plates, bed geometry, filament list, and object
/// placements (without returning triangle arrays — call `project_mesh` per object).
pub fn project_view(path: &Path) -> Result<ProjectView, String> {
    project_view_with_budgets(path, OBJECT_TRI_BUDGET, FILE_TRI_BUDGET)
}

/// Same as [`project_view`], with explicit per-object and per-file triangle budgets.
pub fn project_view_with_budgets(
    path: &Path,
    object_budget: usize,
    file_budget: usize,
) -> Result<ProjectView, String> {
    project_view_with_limits(path, object_budget, file_budget, ReadLimits::default())
}

pub(crate) fn project_view_with_limits(
    path: &Path,
    object_budget: usize,
    file_budget: usize,
    limits: ReadLimits,
) -> Result<ProjectView, String> {
    let file = std::fs::File::open(path).map_err(|e| e.to_string())?;
    let mut z =
        zip::ZipArchive::new(file).map_err(|_| "That .3mf couldn't be read.".to_string())?;

    let mut objs: HashMap<(String, String), Obj> = HashMap::new();
    let mut items: Vec<(String, String, Xf)> = Vec::new();
    let mut slicer: Option<String> = None;
    let mut settings = ProjectSettings::default();
    let mut model_cfg = ModelSettings::default();
    let mut basemat_filaments: Vec<ViewFilament> = Vec::new();
    let mut basemat_map: HashMap<(String, String, u32), u32> = HashMap::new();
    let mut file_triangles = 0usize;

    let _large_guard = stream_zip_entries(&mut z, limits, want_project_entry, |name, reader| {
        let lower = name.to_ascii_lowercase();
        if lower.ends_with(".model") {
            let mut meta = ModelStreamMeta {
                capture_slicer: lower == "3d/3dmodel.model",
                capture_basematerials: true,
                ..Default::default()
            };
            let its = parse_model_stream(
                name,
                reader,
                ModelParseMode::Summary,
                limits,
                &mut file_triangles,
                &mut objs,
                Some(&mut meta),
            )?;
            for (mat_id, idx, raw_color, raw_name) in meta.basematerials {
                let Some(color) = normalize_hex_color(&raw_color) else {
                    continue;
                };
                let bm_name = raw_name
                    .map(|s| unescape_xml(&s))
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty());
                let f_index = (basemat_filaments.len() + 1) as u32;
                basemat_filaments.push(ViewFilament {
                    index: f_index,
                    color,
                    kind: None,
                    name: bm_name,
                    filaments: vec![f_index],
                    shares: Vec::new(),
                    gradient: false,
                });
                basemat_map.insert((name.to_string(), mat_id, idx), f_index);
            }
            if lower == "3d/3dmodel.model" {
                items = its;
                slicer = meta.slicer;
            }
        } else if lower == "metadata/project_settings.config" {
            let text = read_entry_to_string(reader)?;
            settings = parse_project_settings(&text);
        } else if lower == "metadata/model_settings.config" {
            let text = read_entry_to_string(reader)?;
            model_cfg = parse_model_settings(&text);
        }
        Ok(())
    })?;

    // Collect all leaves first so plain 3MF can compute a bounding-box bed.
    let mut item_leaves: Vec<(String, Vec<LeafMesh>)> = Vec::new();
    let mut all_leaves: Vec<LeafMesh> = Vec::new();
    for (file, oid, xf) in &items {
        let mut leaves = Vec::new();
        collect_leaves(
            &objs,
            &(file.clone(), oid.clone()),
            oid,
            xf,
            0,
            false,
            &mut leaves,
        );
        if !leaves.is_empty() {
            for l in &leaves {
                all_leaves.push(LeafMesh {
                    id: l.id.clone(),
                    model_file: l.model_file.clone(),
                    mesh_id: l.mesh_id.clone(),
                    part_id: l.part_id.clone(),
                    transform: l.transform,
                    level_deltas: l.level_deltas,
                    painted_colors: l.painted_colors.clone(),
                    mesh_name: l.mesh_name.clone(),
                    basemat_key: l.basemat_key.clone(),
                });
            }
            item_leaves.push((oid.clone(), leaves));
        }
    }

    if item_leaves.is_empty() {
        return Err("No printable objects found in that .3mf.".into());
    }

    let bed = settings.bed.unwrap_or_else(|| bbox_bed(&objs, &all_leaves));

    // Build plates list (at least one).
    let plates: Vec<Plate> = if model_cfg.plates.is_empty() {
        vec![Plate {
            index: 1,
            name: None,
            offset: [0.0, 0.0],
        }]
    } else {
        let count = model_cfg.plates.len();
        model_cfg
            .plates
            .iter()
            .map(|p| Plate {
                index: p.index,
                name: p.name.clone(),
                offset: plate_offset(p.index, count, bed.width, bed.depth),
            })
            .collect()
    };

    // Map each object_id occurrence to its plate index (matching model_instance order).
    let mut oid_plate_queue: HashMap<String, Vec<u32>> = HashMap::new();
    for rp in &model_cfg.plates {
        for oid in &rp.object_ids {
            oid_plate_queue
                .entry(oid.clone())
                .or_default()
                .push(rp.index);
        }
    }
    let plate_offsets: HashMap<u32, [f32; 2]> = plates.iter().map(|p| (p.index, p.offset)).collect();
    let default_plate = plates.first().map(|p| p.index).unwrap_or(1);

    // Choose filaments: project_settings > plain 3MF <basematerials> > single default.
    let use_basemat = settings.filaments.is_empty() && !basemat_filaments.is_empty();
    let filaments = if !settings.filaments.is_empty() {
        settings.filaments
    } else if !basemat_filaments.is_empty() {
        basemat_filaments
    } else {
        vec![ViewFilament {
            index: 1,
            color: DEFAULT_FILAMENT_COLOR.to_string(),
            kind: None,
            name: Some("Default".into()),
            filaments: vec![1],
            shares: Vec::new(),
            gradient: false,
        }]
    };

    // Build ViewObjects with plate offsets removed and triangle budgets accounted for.
    let mut objects = Vec::new();
    let mut thinned = false;
    let mut total_tris: usize = 0;

    for (root_oid, leaves) in item_leaves {
        let plate_idx = oid_plate_queue
            .get_mut(&root_oid)
            .and_then(|q| if q.is_empty() { None } else { Some(q.remove(0)) })
            .unwrap_or(default_plate);
        let offset = plate_offsets.get(&plate_idx).copied().unwrap_or([0.0, 0.0]);
        let root_obj_name = model_cfg.object_name.get(&root_oid).cloned().or_else(|| {
            objs.get(&("3D/3dmodel.model".to_string(), root_oid.clone()))
                .and_then(|o| match o {
                    Obj::Parts { name, .. } | Obj::Mesh { name, .. } => name.clone(),
                })
        });

        for leaf in leaves {
            let mut xf = leaf.transform;
            xf[9] -= offset[0];
            xf[10] -= offset[1];

            let filament = leaf
                .part_id
                .as_ref()
                .and_then(|pid| {
                    model_cfg
                        .part_extruder
                        .get(&(root_oid.clone(), pid.clone()))
                        .copied()
                })
                .or_else(|| model_cfg.object_extruder.get(&root_oid).copied())
                .or_else(|| {
                    if use_basemat {
                        leaf.basemat_key
                            .as_ref()
                            .and_then(|k| basemat_map.get(k).copied())
                    } else {
                        None
                    }
                });

            let name = leaf
                .part_id
                .as_ref()
                .and_then(|pid| {
                    model_cfg
                        .part_name
                        .get(&(root_oid.clone(), pid.clone()))
                        .cloned()
                })
                .or(leaf.mesh_name)
                .or_else(|| root_obj_name.clone())
                .unwrap_or_else(|| format!("Object {root_oid}"));

            let remaining = file_budget.saturating_sub(total_tris);
            let eff_budget = object_budget.min(remaining);
            let plan = spoolbook_slicers::paint::choose_paint_level(&leaf.level_deltas, eff_budget);
            if plan.coarsened || plan.drop_thinned {
                thinned = true;
            }
            total_tris = total_tris.saturating_add(plan.final_tris);

            objects.push(ViewObject {
                id: leaf.id,
                name,
                plate: plate_idx,
                filament,
                transform: xf,
                triangles: plan.final_tris as u32,
                painted_colors: leaf.painted_colors,
            });
        }
    }

    Ok(ProjectView {
        bed,
        plates,
        objects,
        filaments,
        slicer,
        thinned,
    })
}

/// Returns one object's triangles in object space (splitting painted faces),
/// simplified to at most `budget` while preserving each triangle's painted color.
/// A part whose own mesh is over budget can come out a little below the count
/// `project_view` gives.
/// `object_id` has the form `"<model path>#<object id>[/<part id>]"`.
pub fn project_mesh(path: &Path, object_id: &str, budget: usize) -> Result<ProjectMesh, String> {
    project_mesh_with_limits(path, object_id, budget, ReadLimits::default())
}

pub(crate) fn project_mesh_with_limits(
    path: &Path,
    object_id: &str,
    budget: usize,
    limits: ReadLimits,
) -> Result<ProjectMesh, String> {
    let Some((raw_model_path, id_part)) = object_id.split_once('#') else {
        return Err("Invalid object id.".into());
    };
    let Some(clean_model_path) = safe_zip_entry_name(raw_model_path) else {
        return Err("Invalid model path in object id.".into());
    };
    let mesh_id = id_part.rsplit_once('/').map(|(_, p)| p).unwrap_or(id_part);
    if mesh_id.is_empty() {
        return Err("Invalid object id.".into());
    }

    let file = std::fs::File::open(path).map_err(|e| e.to_string())?;
    let mut z =
        zip::ZipArchive::new(file).map_err(|_| "That .3mf couldn't be read.".to_string())?;

    let target_lower = clean_model_path.to_ascii_lowercase();
    let mut objs: HashMap<(String, String), Obj> = HashMap::new();
    let mut file_triangles = 0usize;
    let _large_guard = stream_zip_entries(
        &mut z,
        limits,
        |n| n.to_ascii_lowercase() == target_lower,
        |name, reader| {
            parse_model_stream(
                name,
                reader,
                ModelParseMode::Full {
                    only_object_id: Some(mesh_id),
                    keep_paint: true,
                },
                limits,
                &mut file_triangles,
                &mut objs,
                None,
            )?;
            Ok(())
        },
    )?;

    let found = objs
        .iter()
        .find(|((f, id), _)| f.eq_ignore_ascii_case(&clean_model_path) && id == mesh_id)
        .map(|(k, _)| k.clone());

    let Some(found_key) = found else {
        return Err(format!("Object {object_id} not found in .3mf."));
    };
    let Some(Obj::Mesh {
        verts,
        tris,
        tri_paint,
        ..
    }) = objs.remove(&found_key)
    else {
        return Err(format!("Object {object_id} not found in .3mf."));
    };
    drop(objs);

    if tris.is_empty() {
        return Err(format!("Object {object_id} has no triangles."));
    }
    let eff_budget = if budget == 0 {
        OBJECT_TRI_BUDGET
    } else {
        budget
    };
    if tri_paint.is_empty() {
        let raw: Vec<Tri> = tris
            .iter()
            .map(|t| {
                [
                    verts[t[0] as usize],
                    verts[t[1] as usize],
                    verts[t[2] as usize],
                ]
            })
            .collect();
        drop(verts);
        drop(tris);
        let (thinned_tris, _) = thin_tris(raw, eff_budget);
        return Ok(ProjectMesh {
            tris: thinned_tris,
            colors: None,
        });
    }

    let mut level_deltas: spoolbook_slicers::paint::LevelDeltas =
        [0; spoolbook_slicers::paint::MAX_PAINT_DEPTH + 1];
    level_deltas[0] = tris.len().saturating_sub(tri_paint.len());
    let mut unused_colors = Vec::new();
    for (_, paint) in tri_paint.iter() {
        spoolbook_slicers::paint::inspect_paint_levels(paint, &mut level_deltas, &mut unused_colors);
    }
    let plan = spoolbook_slicers::paint::choose_paint_level(&level_deltas, eff_budget);

    let mut out_tris = Vec::with_capacity(plan.split_tris);
    let mut out_colors = Vec::with_capacity(plan.split_tris);
    let mut pi = 0usize;
    for (idx, t) in tris.iter().enumerate() {
        let v = [
            verts[t[0] as usize],
            verts[t[1] as usize],
            verts[t[2] as usize],
        ];
        if let Some((tidx, paint)) = tri_paint.get(pi) {
            if tidx == idx {
                pi += 1;
                spoolbook_slicers::paint::split_triangle_max_depth(
                    v,
                    paint,
                    plan.max_depth,
                    &mut out_tris,
                    &mut out_colors,
                );
                continue;
            }
        }
        out_tris.push(v);
        out_colors.push(0);
    }
    // Free source mesh & paint buffer before simplifying to minimize peak memory.
    drop(verts);
    drop(tris);
    drop(tri_paint);

    let any_painted = out_colors.iter().any(|&c| c != 0);
    if plan.drop_thinned {
        let (thinned_tris, thinned_colors, _) =
            thin_tris_with_colors(out_tris, any_painted.then_some(out_colors), eff_budget);
        Ok(ProjectMesh {
            tris: thinned_tris,
            colors: thinned_colors,
        })
    } else {
        Ok(ProjectMesh {
            tris: out_tris,
            colors: any_painted.then_some(out_colors),
        })
    }
}
