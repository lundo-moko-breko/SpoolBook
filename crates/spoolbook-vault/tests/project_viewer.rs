use std::path::PathBuf;

use spoolbook_vault::project::{bed_from_area, project_mesh, project_view, OBJECT_TRI_BUDGET};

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

    let tris = project_mesh(&p, &o2.id, OBJECT_TRI_BUDGET).expect("load o2 mesh");
    assert_eq!(tris.len(), 12);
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
    let cap_tris = project_mesh(&p, &cap.id, OBJECT_TRI_BUDGET).expect("load cap mesh");
    assert_eq!(cap_tris.len(), 12);
    let max_z = cap_tris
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
