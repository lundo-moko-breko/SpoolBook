use std::path::PathBuf;

use spoolbook_vault::project::{
    bed_from_area, project_mesh, project_view, project_view_with_budgets, OBJECT_TRI_BUDGET,
};

fn fixture(name: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests")
        .join("fixtures")
        .join(name)
}

#[test]
fn two_plates_bambu_project() {
    let p = fixture("two_plates_bambu.3mf");
    let view = project_view(&p).expect("parse two_plates_bambu.3mf");

    assert_eq!(view.slicer.as_deref(), Some("bambu-studio"));
    assert!(!view.thinned);
    assert_eq!(view.bed.width, 256.0);
    assert_eq!(view.bed.depth, 256.0);
    assert_eq!(view.bed.origin, [0.0, 0.0]);
    assert_eq!(view.bed.shape.len(), 4);

    assert_eq!(view.plates.len(), 2);
    assert_eq!(view.plates[0].index, 1);
    assert_eq!(view.plates[0].name.as_deref(), Some("Main Body"));
    assert_eq!(view.plates[0].offset, [0.0, 0.0]);
    assert_eq!(view.plates[1].index, 2);
    assert_eq!(view.plates[1].name.as_deref(), Some("Top Lid"));
    assert!((view.plates[1].offset[0] - 307.2).abs() < 0.01);
    assert_eq!(view.plates[1].offset[1], 0.0);

    assert_eq!(view.filaments.len(), 2);
    assert_eq!(view.filaments[0].index, 1);
    assert_eq!(view.filaments[0].color, "#1B6EF3");
    assert_eq!(view.filaments[0].kind.as_deref(), Some("PLA"));
    assert_eq!(view.filaments[1].index, 2);
    assert_eq!(view.filaments[1].color, "#F59E0B");
    assert_eq!(view.filaments[1].kind.as_deref(), Some("PETG"));

    assert_eq!(view.objects.len(), 2);
    let o1 = &view.objects[0];
    assert_eq!(o1.id, "3D/Objects/object_1.model#10/1");
    assert_eq!(o1.plate, 1);
    assert_eq!(o1.filament, Some(1));
    assert!((o1.transform[9] - 98.0).abs() < 0.01);
    assert!((o1.transform[10] - 108.0).abs() < 0.01);
    assert_eq!(o1.triangles, 12);

    let o2 = &view.objects[1];
    assert_eq!(o2.id, "3D/Objects/object_2.model#20/2");
    assert_eq!(o2.plate, 2);
    assert_eq!(o2.filament, Some(2));
    // Plate 2 offset (307.2) removed from 405.2 -> 98.0
    assert!((o2.transform[9] - 98.0).abs() < 0.01);
    assert!((o2.transform[10] - 108.0).abs() < 0.01);

    let mesh = project_mesh(&p, &o2.id, OBJECT_TRI_BUDGET).expect("load o2 mesh");
    assert_eq!(mesh.tris.len(), 12);
    assert!(mesh.colors.is_none(), "unpainted object must omit colors");
}

#[test]
fn multipart_orca_two_extruders() {
    let p = fixture("multipart_orca.3mf");
    let view = project_view(&p).expect("parse multipart_orca.3mf");

    assert_eq!(view.slicer.as_deref(), Some("orcaslicer"));
    assert_eq!(view.bed.width, 300.0);
    assert_eq!(view.bed.depth, 300.0);
    assert_eq!(view.plates.len(), 1);
    assert_eq!(view.objects.len(), 2);

    let body = &view.objects[0];
    assert_eq!(body.id, "3D/Objects/object_5.model#5/1");
    assert_eq!(body.name, "Badge Body");
    assert_eq!(body.filament, Some(1));
    assert_eq!(body.transform[9], 130.0);
    assert_eq!(body.transform[10], 130.0);
    assert_eq!(body.transform[11], 0.0);

    let cap = &view.objects[1];
    assert_eq!(cap.id, "3D/Objects/object_5.model#5/2");
    assert_eq!(cap.name, "Badge Cap");
    assert_eq!(cap.filament, Some(2));
    // Component z=+20 composed with build item (130, 130, 0)
    assert_eq!(cap.transform[9], 130.0);
    assert_eq!(cap.transform[10], 130.0);
    assert_eq!(cap.transform[11], 20.0);

    // Object-space mesh for cap should have z in [0, 5] (not shifted by 20)
    let cap_mesh = project_mesh(&p, &cap.id, OBJECT_TRI_BUDGET).expect("load cap mesh");
    assert_eq!(cap_mesh.tris.len(), 12);
    assert!(cap_mesh.colors.is_none());
    let max_z = cap_mesh
        .tris
        .iter()
        .flat_map(|t| t.iter())
        .map(|v| v[2])
        .fold(f32::MIN, f32::max);
    assert!((max_z - 5.0).abs() < 0.01);
}

#[test]
fn plain_3mf_basematerials_and_bbox_bed() {
    let p = fixture("plain_basematerials.3mf");
    let view = project_view(&p).expect("parse plain_basematerials.3mf");

    assert_eq!(view.slicer, None);
    assert_eq!(view.plates.len(), 1);
    assert_eq!(view.plates[0].index, 1);
    assert_eq!(view.plates[0].offset, [0.0, 0.0]);

    // Bed derived from bounding box [10..70, 10..40] + margin, >= 100x100
    assert!(view.bed.width >= 100.0);
    assert!(view.bed.depth >= 100.0);
    assert_eq!(view.bed.shape.len(), 4);

    assert_eq!(view.filaments.len(), 2);
    assert_eq!(view.filaments[0].color, "#2D333B");
    assert_eq!(view.filaments[0].name.as_deref(), Some("Matte Charcoal"));
    assert_eq!(view.filaments[1].color, "#FF6B00");
    assert_eq!(view.filaments[1].name.as_deref(), Some("Signal Orange"));

    assert_eq!(view.objects.len(), 2);
    assert_eq!(view.objects[0].id, "3D/3dmodel.model#2");
    assert_eq!(view.objects[0].filament, Some(1));
    assert_eq!(view.objects[1].id, "3D/3dmodel.model#3");
    assert_eq!(view.objects[1].filament, Some(2));
}

#[test]
fn zip_safety_skips_traversal_and_oversized_entries() {
    let p = fixture("zip_safety.3mf");
    let view = project_view(&p).expect("safe entries still load");
    assert_eq!(view.objects.len(), 1);
    assert_eq!(view.objects[0].id, "3D/3dmodel.model#1");
    assert_eq!(view.objects[0].name, "SafeCube");

    // Traversal object_id is rejected
    assert!(project_mesh(&p, "../escape.model#1", OBJECT_TRI_BUDGET).is_err());
    assert!(project_mesh(&p, "/abs/escape.model#1", OBJECT_TRI_BUDGET).is_err());
    // Oversized entry was skipped, so it's not found
    assert!(project_mesh(&p, "3D/Objects/oversized.model#1", OBJECT_TRI_BUDGET).is_err());
}

#[test]
fn bed_comes_from_a_presets_printable_area() {
    let bed = bed_from_area(&serde_json::json!(["-5x0", "345x0", "345x320", "-5x320"])).unwrap();
    assert_eq!((bed.width, bed.depth, bed.origin), (350.0, 320.0, [-5.0, 0.0]));
    assert!(bed_from_area(&serde_json::json!(["0x0", "1x0"])).is_none());
    assert!(bed_from_area(&serde_json::json!("0x0")).is_none());
}

fn write_temp_3mf(files: &[(&str, &[u8])]) -> (tempfile::TempDir, PathBuf) {
    let dir = tempfile::tempdir().unwrap();
    let p = dir.path().join("test.3mf");
    std::fs::write(&p, spoolbook_slicers::project::zip_deflated(files)).unwrap();
    (dir, p)
}

#[test]
fn unpainted_mesh_has_no_colors_and_filaments_without_mix_arrays() {
    let model = r#"<model><metadata name="Application">OrcaSlicer-2.3.1</metadata>
<resources><object id="1" name="PlainBox" type="model"><mesh>
<vertices><vertex x="0" y="0" z="0"/><vertex x="10" y="0" z="0"/><vertex x="0" y="10" z="0"/></vertices>
<triangles><triangle v1="0" v2="1" v3="2"/></triangles>
</mesh></object></resources><build><item objectid="1" printable="1"/></build></model>"#;
    let cfg = serde_json::to_vec(&serde_json::json!({
        "printable_area": ["0x0", "256x0", "256x256", "0x256"],
        "filament_colour": ["#112233", "#445566"],
        "filament_type": ["PLA", "PETG"],
        "filament_settings_id": ["Slate PLA", "Ocean PETG"]
    }))
    .unwrap();
    let (_dir, p) = write_temp_3mf(&[
        ("3D/3dmodel.model", model.as_bytes()),
        ("Metadata/project_settings.config", &cfg),
    ]);
    let view = project_view(&p).unwrap();
    assert_eq!(view.filaments.len(), 2);
    assert_eq!(view.filaments[0].filaments, vec![1]);
    assert_eq!(view.filaments[1].filaments, vec![2]);
    assert!(view.objects[0].painted_colors.is_empty());
    let vjson = serde_json::to_value(&view).unwrap();
    assert!(vjson["objects"][0].get("painted_colors").is_none());

    let mesh = project_mesh(&p, &view.objects[0].id, OBJECT_TRI_BUDGET).unwrap();
    assert_eq!(mesh.tris.len(), 1);
    assert!(mesh.colors.is_none());
    assert_eq!(spoolbook_vault::mesh::to_bytes(&mesh.tris).len(), 36);
}

#[test]
fn painted_splits_prusa_attr_extended_states_and_damaged_text() {
    // 6 triangles: unpainted, whole painted (4=slot 1), 1-side split (481 -> 2 tris: [2,1]),
    // 2-side split via slic3rpe:mmu_segmentation (480C2 -> 3 tris: [3,2,1]),
    // nested 3-side split with state > 3 (2C848431 -> 5 tris: [1,2,1,2,5]),
    // damaged paint text ("ZZZZ" -> falls back to 1 tri, color 0).
    let model = r#"<model><metadata name="Application">OrcaSlicer-2.5.0</metadata>
<resources><object id="1" name="PaintedTile" type="model"><mesh>
<vertices><vertex x="0" y="0" z="0"/><vertex x="10" y="0" z="0"/><vertex x="0" y="10" z="0"/></vertices>
<triangles>
<triangle v1="0" v2="1" v3="2"/>
<triangle v1="0" v2="1" v3="2" paint_color="4"/>
<triangle v1="0" v2="1" v3="2" paint_color="481"/>
<triangle v1="0" v2="1" v3="2" slic3rpe:mmu_segmentation="480C2"/>
<triangle v1="0" v2="1" v3="2" paint_color="2C848431"/>
<triangle v1="0" v2="1" v3="2" paint_color="ZZZZ"/>
</triangles></mesh></object></resources>
<build><item objectid="1" printable="1"/></build></model>"#;
    let cfg = serde_json::to_vec(&serde_json::json!({
        "printable_area": ["0x0", "256x0", "256x256", "0x256"],
        "filament_colour": ["#FFFFFF", "#FF0000", "#00FF00", "#0000FF", "#FFFF00"]
    }))
    .unwrap();
    let (_dir, p) = write_temp_3mf(&[
        ("3D/3dmodel.model", model.as_bytes()),
        ("Metadata/project_settings.config", &cfg),
    ]);
    let view = project_view(&p).unwrap();
    // Post-split triangle count: 1 + 1 + 2 + 3 + 5 + 1 = 13
    assert_eq!(view.objects[0].triangles, 13);
    assert_eq!(view.objects[0].painted_colors, vec![1, 2, 3, 5]);

    let mesh = project_mesh(&p, &view.objects[0].id, OBJECT_TRI_BUDGET).unwrap();
    assert_eq!(mesh.tris.len(), 13);
    assert_eq!(
        mesh.colors.as_deref(),
        Some(&[0, 1, 2, 1, 3, 2, 1, 1, 2, 1, 2, 5, 0][..])
    );
}

#[test]
fn mixed_filament_slot_with_and_without_shares() {
    for ratios in ["0.7000,0.3000", ""] {
        let model = r#"<model><metadata name="Application">OrcaSlicer-2.5.0</metadata>
<resources><object id="1" name="MixBadge" type="model"><mesh>
<vertices><vertex x="0" y="0" z="0"/><vertex x="10" y="0" z="0"/><vertex x="0" y="10" z="0"/></vertices>
<triangles><triangle v1="0" v2="1" v3="2" paint_color="2C"/></triangles>
</mesh></object></resources><build><item objectid="1" printable="1"/></build></model>"#;
        let cfg = serde_json::to_vec(&serde_json::json!({
            "printable_area": ["0x0", "256x0", "256x256", "0x256"],
            "filament_colour": ["#FF0000", "#00FF00", "#0000FF", "#FFFFFF", "#800080"],
            "filament_type": ["PLA", "PLA", "PLA", "PLA", "PLA"],
            "filament_settings_id": ["Red", "Green", "Blue", "White", "Red+Blue Mix"],
            "filament_is_mixed": ["0", "0", "0", "0", "1"],
            "filament_mixed_components": ["", "", "", "", "1,3"],
            "filament_mixed_sublayer_ratios": ["", "", "", "", ratios]
        }))
        .unwrap();
        let (_dir, p) = write_temp_3mf(&[
            ("3D/3dmodel.model", model.as_bytes()),
            ("Metadata/project_settings.config", &cfg),
        ]);
        let view = project_view(&p).unwrap();
        assert_eq!(view.filaments.len(), 5);
        assert_eq!(view.filaments[0].filaments, vec![1]);
        assert_eq!(view.filaments[4].index, 5);
        assert_eq!(view.filaments[4].color, "#800080");
        assert_eq!(view.filaments[4].filaments, vec![1, 3]);
        assert_eq!(view.objects[0].painted_colors, vec![5]);

        let mesh = project_mesh(&p, &view.objects[0].id, OBJECT_TRI_BUDGET).unwrap();
        assert_eq!(mesh.colors.as_deref(), Some(&[5u8][..]));
    }
}

#[test]
fn thinning_preserves_each_triangles_color_and_two_instances_share_mesh() {
    // 4 triangles each 3-side split -> 16 triangles total with alternating colors 1 and 2.
    let mut tri_xml = String::new();
    for _ in 0..4 {
        // 3-side split: 4 leaves [1, 2, 1, 2] -> "84843"
        tri_xml.push_str(r#"<triangle v1="0" v2="1" v3="2" paint_color="84843"/>"#);
    }
    let model = format!(
        r#"<model><metadata name="Application">OrcaSlicer-2.5.0</metadata>
<resources><object id="1" name="TwinPart" type="model"><mesh>
<vertices><vertex x="0" y="0" z="0"/><vertex x="10" y="0" z="0"/><vertex x="0" y="10" z="0"/></vertices>
<triangles>{tri_xml}</triangles></mesh></object></resources>
<build>
<item objectid="1" transform="1 0 0 0 1 0 0 0 1 10 10 0" printable="1"/>
<item objectid="1" transform="1 0 0 0 1 0 0 0 1 50 10 0" printable="1"/>
</build></model>"#,
    );
    let (_dir, p) = write_temp_3mf(&[("3D/3dmodel.model", model.as_bytes())]);
    let view = project_view(&p).unwrap();
    assert_eq!(view.objects.len(), 2);
    assert_eq!(view.objects[0].triangles, 16);
    assert_eq!(view.objects[1].triangles, 16);
    assert_eq!(view.objects[0].painted_colors, vec![1, 2]);
    assert_eq!(view.objects[1].painted_colors, vec![1, 2]);

    // Budget 8 sits between base (4) and full (16): coarsens to 4 whole triangles with zero holes.
    let full = project_mesh(&p, &view.objects[0].id, 100).unwrap();
    let coarsened = project_mesh(&p, &view.objects[0].id, 8).unwrap();
    assert_eq!(coarsened.tris.len(), 4);
    assert_eq!(coarsened.colors.as_deref(), Some(&[1u8, 1, 1, 1][..]));
    assert!((total_area(&coarsened.tris) - total_area(&full.tris)).abs() < 1e-3);

    // Budget 2 is below base (4): drop-thins the 4 base triangles to 2 while keeping each triangle's color.
    let thinned = project_mesh(&p, &view.objects[0].id, 2).unwrap();
    assert_eq!(thinned.tris.len(), 2);
    assert_eq!(thinned.colors.as_deref(), Some(&[1u8, 1][..]));
}

fn total_area(tris: &[[[f32; 3]; 3]]) -> f64 {
    tris.iter()
        .map(|t| {
            let ax = (t[1][0] - t[0][0]) as f64;
            let ay = (t[1][1] - t[0][1]) as f64;
            let az = (t[1][2] - t[0][2]) as f64;
            let bx = (t[2][0] - t[0][0]) as f64;
            let by = (t[2][1] - t[0][1]) as f64;
            let bz = (t[2][2] - t[0][2]) as f64;
            let cx = ay * bz - az * by;
            let cy = az * bx - ax * bz;
            let cz = ax * by - ay * bx;
            0.5 * (cx * cx + cy * cy + cz * cz).sqrt()
        })
        .sum()
}

fn encode_full_3side(depth: usize, leaf_fn: &mut impl FnMut(usize) -> u8) -> String {
    fn build(
        depth: usize,
        idx: &mut usize,
        out: &mut Vec<u8>,
        leaf_fn: &mut impl FnMut(usize) -> u8,
    ) {
        if depth == 0 {
            let c = leaf_fn(*idx);
            *idx += 1;
            spoolbook_slicers::paint::encode_leaf_state(c as usize, out);
            return;
        }
        out.push(3);
        for _ in 0..4 {
            build(depth - 1, idx, out, leaf_fn);
        }
    }
    let mut nibbles = Vec::new();
    let mut idx = 0usize;
    build(depth, &mut idx, &mut nibbles, leaf_fn);
    nibbles.reverse();
    nibbles
        .into_iter()
        .map(|n| char::from_digit(n as u32, 16).unwrap().to_ascii_uppercase())
        .collect()
}

#[test]
fn coarsening_preserves_total_area_keeps_painted_colors_and_agrees_with_view() {
    // 4 base triangles, each 3-level 3-side split -> 4 * 64 = 256 full tris.
    // One tiny leaf uses color 5 so it disappears at depth 1 (16 tris), yet
    // painted_colors must still list 5.
    let paint = encode_full_3side(3, &mut |i| {
        if i == 63 {
            5
        } else if i < 32 {
            2
        } else {
            1
        }
    });
    let mut tri_xml = String::new();
    for _ in 0..4 {
        tri_xml.push_str(&format!(
            r#"<triangle v1="0" v2="1" v3="2" paint_color="{paint}"/>"#
        ));
    }
    let model = format!(
        r#"<model><metadata name="Application">OrcaSlicer-2.5.0</metadata>
<resources><object id="1" name="CoarsePart" type="model"><mesh>
<vertices><vertex x="0" y="0" z="0"/><vertex x="20" y="0" z="0"/><vertex x="0" y="15" z="0"/></vertices>
<triangles>{tri_xml}</triangles></mesh></object></resources>
<build><item objectid="1" printable="1"/></build></model>"#,
    );
    let (_dir, p) = write_temp_3mf(&[("3D/3dmodel.model", model.as_bytes())]);

    // Full detail: 256 triangles, not thinned.
    let full_view = project_view_with_budgets(&p, 500, 1000).unwrap();
    assert!(!full_view.thinned);
    assert_eq!(full_view.objects[0].triangles, 256);
    assert_eq!(full_view.objects[0].painted_colors, vec![1, 2, 5]);
    let full_mesh = project_mesh(&p, &full_view.objects[0].id, 500).unwrap();
    assert_eq!(full_mesh.tris.len(), 256);

    // Budget 40 sits between depth 1 (16 tris) and depth 2 (64 tris).
    let coarse_view = project_view_with_budgets(&p, 40, 1000).unwrap();
    assert!(coarse_view.thinned);
    assert_eq!(coarse_view.objects[0].triangles, 16);
    assert_eq!(coarse_view.objects[0].painted_colors, vec![1, 2, 5]);

    let coarse_mesh = project_mesh(&p, &coarse_view.objects[0].id, 40).unwrap();
    assert_eq!(coarse_mesh.tris.len(), coarse_view.objects[0].triangles as usize);
    // Total surface area is identical before and after coarsening (no holes).
    assert!((total_area(&coarse_mesh.tris) - total_area(&full_mesh.tris)).abs() < 1e-3);
}

#[test]
fn single_face_over_16384_pieces_keeps_its_colors() {
    // 8-level 3-side split = 65,536 pieces on a single face (> 16,384).
    let paint = encode_full_3side(8, &mut |i| if i < 40_000 { 2 } else { 1 });
    let model = format!(
        r#"<model><metadata name="Application">OrcaSlicer-2.5.0</metadata>
<resources><object id="1" name="BigPlate" type="model"><mesh>
<vertices><vertex x="0" y="0" z="0"/><vertex x="100" y="0" z="0"/><vertex x="0" y="100" z="0"/></vertices>
<triangles><triangle v1="0" v2="1" v3="2" paint_color="{paint}"/></triangles></mesh></object></resources>
<build><item objectid="1" printable="1"/></build></model>"#,
    );
    let (_dir, p) = write_temp_3mf(&[("3D/3dmodel.model", model.as_bytes())]);

    // Under default OBJECT_TRI_BUDGET (150_000), 65,536 pieces fit in full.
    let view = project_view(&p).unwrap();
    assert!(!view.thinned);
    assert_eq!(view.objects[0].triangles, 65_536);
    assert_eq!(view.objects[0].painted_colors, vec![1, 2]);
    let mesh = project_mesh(&p, &view.objects[0].id, OBJECT_TRI_BUDGET).unwrap();
    assert_eq!(mesh.tris.len(), 65_536);
    let colors = mesh.colors.as_ref().expect("face must remain painted");
    assert!(colors.contains(&1) && colors.contains(&2));

    // Under a tighter budget (1000), coarsens to depth 4 (256 tris) and keeps colors.
    let coarse_view = project_view_with_budgets(&p, 1000, 10_000).unwrap();
    assert!(coarse_view.thinned);
    assert_eq!(coarse_view.objects[0].triangles, 256);
    let coarse_mesh = project_mesh(&p, &coarse_view.objects[0].id, 1000).unwrap();
    assert_eq!(coarse_mesh.tris.len(), 256);
    let c_colors = coarse_mesh.colors.as_ref().expect("coarsened face must remain painted");
    assert!(c_colors.contains(&1) && c_colors.contains(&2));
    assert!((total_area(&coarse_mesh.tris) - total_area(&mesh.tris)).abs() < 1e-2);
}

#[test]
fn coarsening_picks_majority_color_by_area_not_triangle_count() {
    // Face 0: 2-side split where child 2 (area 1/2) is color 3, child 1 (area 1/4) is
    // 4 tris of color 1, child 0 (area 1/4) is 4 tris of color 2.
    // Face 1: same, except child 2 (area 1/2) is color 0 (unpainted).
    let model = r#"<model><metadata name="Application">OrcaSlicer-2.5.0</metadata>
<resources><object id="1" name="AreaWins" type="model"><mesh>
<vertices><vertex x="0" y="0" z="0"/><vertex x="10" y="0" z="0"/><vertex x="0" y="10" z="0"/></vertices>
<triangles>
<triangle v1="0" v2="1" v3="2" paint_color="88883444430C2"/>
<triangle v1="0" v2="1" v3="2" paint_color="888834444302"/>
</triangles></mesh></object></resources>
<build><item objectid="1" printable="1"/></build></model>"#;
    let (_dir, p) = write_temp_3mf(&[("3D/3dmodel.model", model.as_bytes())]);

    // Full detail has 9 + 9 = 18 triangles. Budget 2 forces level 0 (2 whole triangles).
    let view = project_view_with_budgets(&p, 2, 100).unwrap();
    assert!(view.thinned);
    assert_eq!(view.objects[0].triangles, 2);
    let mesh = project_mesh(&p, &view.objects[0].id, 2).unwrap();
    assert_eq!(mesh.tris.len(), 2);
    assert_eq!(mesh.colors.as_deref(), Some(&[3u8, 0][..]));
}

#[test]
fn file_tri_budget_coarsens_paint_and_matches_project_mesh() {
    // Two objects, each with 4 base tris and 3-level 3-side split (256 full tris each).
    let paint = encode_full_3side(3, &mut |i| if i < 32 { 2 } else { 1 });
    let mut tri_xml = String::new();
    for _ in 0..4 {
        tri_xml.push_str(&format!(
            r#"<triangle v1="0" v2="1" v3="2" paint_color="{paint}"/>"#
        ));
    }
    let model = format!(
        r#"<model><metadata name="Application">OrcaSlicer-2.5.0</metadata>
<resources>
<object id="1" name="First" type="model"><mesh>
<vertices><vertex x="0" y="0" z="0"/><vertex x="10" y="0" z="0"/><vertex x="0" y="10" z="0"/></vertices>
<triangles>{tri_xml}</triangles></mesh></object>
<object id="2" name="Second" type="model"><mesh>
<vertices><vertex x="0" y="0" z="0"/><vertex x="10" y="0" z="0"/><vertex x="0" y="10" z="0"/></vertices>
<triangles>{tri_xml}</triangles></mesh></object>
</resources>
<build>
<item objectid="1" printable="1"/>
<item objectid="2" printable="1"/>
</build></model>"#,
    );
    let (_dir, p) = write_temp_3mf(&[("3D/3dmodel.model", model.as_bytes())]);

    // object_budget = 300 (fits 256), file_budget = 330 -> First gets 256, Second has remaining = 74
    // -> Second coarsens to depth 2 (64 tris, no holes).
    let view = project_view_with_budgets(&p, 300, 330).unwrap();
    assert!(view.thinned);
    assert_eq!(view.objects[0].triangles, 256);
    assert_eq!(view.objects[1].triangles, 64);

    let m1 = project_mesh(&p, &view.objects[0].id, 300).unwrap();
    let m2 = project_mesh(&p, &view.objects[1].id, 74).unwrap();
    assert_eq!(m1.tris.len(), view.objects[0].triangles as usize);
    assert_eq!(m2.tris.len(), view.objects[1].triangles as usize);
    assert!((total_area(&m2.tris) - total_area(&m1.tris)).abs() < 1e-3);
}
