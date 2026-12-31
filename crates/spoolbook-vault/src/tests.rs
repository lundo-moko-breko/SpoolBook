use super::*;
use std::collections::HashSet;

fn png(w: u32) -> Vec<u8> {
    let img = image::RgbaImage::from_pixel(w, w, image::Rgba([200, 40, 40, 255]));
    let mut out = std::io::Cursor::new(Vec::new());
    image::DynamicImage::ImageRgba8(img)
        .write_to(&mut out, image::ImageFormat::Png)
        .unwrap();
    out.into_inner()
}

fn project(title: &str, extra: &str) -> Vec<u8> {
    let model = format!(
        r#"<?xml version="1.0"?><model unit="millimeter"><metadata name="Title">{title}</metadata><metadata name="Designer">Lundo</metadata><metadata name="License">CC-BY-4.0</metadata><metadata name="DesignModelId">12345</metadata><metadata name="Description">&lt;p&gt;A bin{extra}&lt;/p&gt;</metadata><resources><object id="1" type="model"><mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="10" y="0" z="0"/><vertex x="0" y="10" z="0"/><vertex x="0" y="0" z="10"/></vertices><triangles><triangle v1="0" v2="1" v3="2"/><triangle v1="0" v2="1" v3="3"/><triangle v1="1" v2="2" v3="3"/><triangle v1="0" v2="2" v3="3"/></triangles></mesh></object></resources><build><item objectid="1"/></build></model>"#
    );
    let cfg = r#"<config><object id="1"><metadata key="name" value="Bin body"/></object></config>"#;
    let thumb = png(64);
    let photo = png(32);
    spoolbook_slicers::project::zip_deflated(&[
        ("3D/3dmodel.model", model.as_bytes()),
        ("Metadata/plate_1.png", &thumb),
        ("Metadata/plate_2.json", b"{}"),
        ("Metadata/model_settings.config", cfg.as_bytes()),
        ("Auxiliaries/Model Pictures/photo one.png", &photo),
    ])
}

fn plan(title: &str) -> Plan {
    Plan {
        title: title.into(),
        category: "Home and decor".into(),
        subcategory: Some("Organization".into()),
        tags: vec!["Gift".into(), " ".into()],
        ..Default::default()
    }
}

#[test]
fn a_3mf_comes_in_with_its_pictures_and_revisions() {
    let tmp = tempfile::tempdir().unwrap();
    let (src, root) = (tmp.path().join("in"), tmp.path().join("store"));
    fs::create_dir_all(&src).unwrap();
    fs::create_dir_all(&root).unwrap();
    let file = src.join("Swing_Bin.3mf");
    fs::write(&file, project("Swing Bin", "")).unwrap();

    let look = inspect(&file).unwrap();
    assert_eq!(
        (look.kind.as_str(), look.title.as_str()),
        ("3mf", "Swing Bin")
    );
    assert_eq!(
        look.url.as_deref(),
        Some("https://makerworld.com/en/models/12345")
    );
    assert_eq!(look.description.as_deref(), Some("A bin"));
    assert_eq!(look.plates, Some(2));
    assert_eq!(look.objects, vec!["Bin body"]);
    assert!(look.cover_png.is_some());
    assert!(!look.can_link);

    let mut p = plan("Swing Bin");
    p.designer = look.designer.clone();
    let a = ingest(&file, &root, "store1", &p, &|_| false, "dev1").unwrap();
    assert_eq!(a.id, "swing-bin");
    assert_eq!(a.folder, "personal/home-and-decor/organization/swing-bin");
    assert_eq!(a.tags, vec!["gift"]);
    assert_eq!(a.description, "A bin");
    let dir = root.join(&a.folder);
    assert!(dir.join("swing-bin.3mf").is_file());
    assert!(dir.join("images/photo one.png").is_file());
    assert_eq!(a.cover.as_deref(), Some("images/cover.png"));
    assert!(dir.join(THUMB).is_file() && dir.join(MIRROR).is_file());
    assert_eq!(a.branches.get("main").map(String::as_str), Some("r1"));
    assert!(file.is_file(), "the original is left alone");

    // Taken ids and folders get a number.
    let b = ingest(&file, &root, "store1", &p, &|id| id == "swing-bin", "dev1").unwrap();
    assert_eq!(b.id, "swing-bin-2");

    // A new revision keeps the old file as _r1.
    let v2 = src.join("edited.3mf");
    fs::write(&v2, project("Swing Bin", " with a label")).unwrap();
    let a2 = add_revision(&root, &a, &v2, "main", None, "Added a label", "dev1").unwrap();
    assert!(dir.join("swing-bin_r1.3mf").is_file() && dir.join("swing-bin.3mf").is_file());
    assert_eq!(a2.revisions.len(), 2);
    assert_eq!(a2.revisions[0].file, "swing-bin_r1.3mf");
    assert_eq!(a2.revisions[1].parents, vec!["r1"]);
    assert_eq!(a2.branches["main"], "r2");
    assert!(add_revision(&root, &a2, &v2, "main", None, "", "dev1")
        .unwrap_err()
        .contains("same as revision r2"));
    // A variant on its own branch.
    let v3 = src.join("imperial.3mf");
    fs::write(&v3, project("Swing Bin", " imperial")).unwrap();
    let a3 = add_revision(&root, &a2, &v3, "Imperial", None, "", "dev1").unwrap();
    assert!(dir.join("swing-bin_imperial.3mf").is_file());
    assert_eq!(a3.revisions[2].parents, vec!["r2"]);
    let roles: Vec<(&str, &str)> = a3
        .files
        .iter()
        .filter(|f| f.path.ends_with(".3mf"))
        .map(|f| (f.path.as_str(), f.role.as_str()))
        .collect();
    assert!(
        roles.contains(&("swing-bin_r1.3mf", "revision"))
            && roles.contains(&("swing-bin.3mf", "base"))
            && roles.contains(&("swing-bin_imperial.3mf", "variant"))
    );

    // Moving its classification moves the folder and tidies empty ones.
    let moved = move_to(&root, &a3, "personal", None, "Tools", None).unwrap();
    assert_eq!(moved.folder, "personal/tools/swing-bin");
    assert!(root
        .join("personal/tools/swing-bin/swing-bin.3mf")
        .is_file());
    assert!(
        root.join("personal/home-and-decor/organization/swing-bin-2")
            .is_dir(),
        "the other copy stays"
    );

    // The store describes itself.
    let found = find_models(&root);
    let ids: HashSet<&str> = found.iter().map(|a| a.id.as_str()).collect();
    assert_eq!(ids, HashSet::from(["swing-bin", "swing-bin-2"]));
    assert_eq!(
        found
            .iter()
            .find(|a| a.id == "swing-bin")
            .unwrap()
            .revisions
            .len(),
        3
    );
}

#[test]
fn a_kit_folder_comes_in_whole_or_linked() {
    let tmp = tempfile::tempdir().unwrap();
    let (src, root) = (tmp.path().join("Dragon Kit"), tmp.path().join("store"));
    fs::create_dir_all(src.join("Head")).unwrap();
    fs::create_dir_all(src.join("Body/Left arm")).unwrap();
    fs::create_dir_all(&root).unwrap();
    let stl = "solid t\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 10 0 0\nvertex 0 10 5\nendloop\nendfacet\nendsolid t\n";
    fs::write(src.join("Head/head_01.stl"), stl).unwrap();
    fs::write(src.join("Body/Left arm/arm.stl"), stl).unwrap();
    fs::write(src.join("Assembly guide.pdf"), b"%PDF-1.4").unwrap();
    fs::write(src.join("render.png"), png(40)).unwrap();
    fs::write(src.join(".DS_Store"), b"junk").unwrap();

    let look = inspect(&src).unwrap();
    assert_eq!(
        (look.kind.as_str(), look.title.as_str()),
        ("folder", "Dragon Kit")
    );
    assert_eq!((look.models, look.images, look.docs), (2, 1, 1));
    assert_eq!(look.files.len(), 4, "leftovers aren't counted");
    assert!(look.can_link && look.cover_png.is_some());

    let a = ingest(&src, &root, "s", &plan("Dragon Kit"), &|_| false, "dev1").unwrap();
    assert_eq!(a.parts.len(), 2);
    assert!(a
        .parts
        .iter()
        .any(|p| p.group == "Body/Left arm" && p.name == "arm"));
    assert_eq!(a.cover.as_deref(), Some("source/render.png"));
    assert!(root
        .join(&a.folder)
        .join("source/Head/head_01.stl")
        .is_file());
    assert!(!root.join(&a.folder).join("source/.DS_Store").exists());

    // Linked: nothing is copied; the store gets a placeholder that says where it is.
    let mut p = plan("Dragon Kit linked");
    p.link = true;
    let l = ingest(&src, &root, "s", &p, &|_| false, "dev1").unwrap();
    let place = root.join(&l.folder);
    assert!(place.join("LOCATION.txt").is_file());
    assert!(fs::read_to_string(place.join("LOCATION.txt"))
        .unwrap()
        .contains("Dragon Kit"));
    assert!(!place.join("source").exists());
    assert_eq!(l.files.len(), 4);
    assert_eq!(
        files_root(&l, &root, "dev1").unwrap(),
        fs::canonicalize(&src).unwrap()
    );
    assert!(files_root(&l, &root, "other-computer").is_none());
    assert!(add_revision(
        &root,
        &l,
        &src.join("Head/head_01.stl"),
        "main",
        None,
        "",
        "dev1"
    )
    .is_err());

    // A file dropped in later is picked up.
    fs::write(src.join("Head/horn.stl"), stl).unwrap();
    let r = refresh_files(&root, &l, "dev1").unwrap();
    assert_eq!(r.parts.len(), 3);
    assert!(file_path(&l, &root, "dev1", "../etc/passwd").is_err());
    assert!(file_path(&l, &root, "dev1", ".spoolbook/model.json").is_err());
}

#[test]
fn a_zip_loses_its_wrapper_folder() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("store");
    fs::create_dir_all(&root).unwrap();
    let z = tmp.path().join("bracket.zip");
    let stl = b"solid t\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 10 0 0\nvertex 0 10 5\nendloop\nendfacet\nendsolid t\n";
    fs::write(
        &z,
        spoolbook_slicers::project::zip_deflated(&[
            ("bracket/files/bracket.stl", stl),
            ("bracket/README.txt", b"hi"),
            ("__MACOSX/bracket/._x", b"junk"),
        ]),
    )
    .unwrap();
    let look = inspect(&z).unwrap();
    assert_eq!(look.kind, "zip");
    let paths: Vec<&str> = look.files.iter().map(|f| f.path.as_str()).collect();
    assert_eq!(paths, vec!["files/bracket.stl", "README.txt"]);
    assert!(look.cover_png.is_some(), "drawn from the STL");
    let a = ingest(&z, &root, "s", &plan("Bracket"), &|_| false, "d").unwrap();
    assert!(root
        .join(&a.folder)
        .join("source/files/bracket.stl")
        .is_file());
    assert_eq!(a.cover.as_deref(), Some("images/cover.png"));
    assert_eq!(a.parts[0].group, "files");
    assert!(inspect(&tmp.path().join("nope.txt")).is_err());
}

#[test]
fn opening_uses_a_working_copy_and_keeping_it_makes_a_revision() {
    let tmp = tempfile::tempdir().unwrap();
    let (src, root) = (tmp.path().join("in"), tmp.path().join("store"));
    fs::create_dir_all(&src).unwrap();
    fs::create_dir_all(&root).unwrap();
    let file = src.join("Swing_Bin.3mf");
    fs::write(&file, project("Swing Bin", "")).unwrap();
    let a = ingest(&file, &root, "s", &plan("Swing Bin"), &|_| false, "d").unwrap();
    let kept = root.join(&a.folder).join("swing-bin.3mf");
    let before = fs::read(&kept).unwrap();

    let copy = work::open_copy(&root, &a, "d", "swing-bin.3mf").unwrap();
    assert!(copy.starts_with(root.join(&a.folder).join(work::WORK)));
    let w = work::list(&root, &a);
    assert_eq!(w.len(), 1);
    assert!(!w[0].changed && w[0].rev.as_deref() == Some("r1"));
    // Opening again goes back to the same copy.
    assert_eq!(
        work::open_copy(&root, &a, "d", "swing-bin.3mf").unwrap(),
        copy
    );

    // "Saved in the slicer": the kept file doesn't change; the copy does.
    fs::write(&copy, project("Swing Bin", " edited")).unwrap();
    assert_eq!(fs::read(&kept).unwrap(), before);
    assert!(work::list(&root, &a)[0].changed);
    let a2 = work::keep(&root, &a, "swing-bin.3mf", "main", "Edited", "d").unwrap();
    assert_eq!(a2.branches["main"], "r2");
    assert_eq!(a2.revisions[1].parents, vec!["r1"]);
    assert!(work::list(&root, &a2).is_empty());
    assert!(work::path(&root, &a2, "../x").is_err());
}

#[test]
fn chosen_parts_become_a_project() {
    let tmp = tempfile::tempdir().unwrap();
    let (src, root) = (tmp.path().join("Kit"), tmp.path().join("store"));
    fs::create_dir_all(src.join("Arms")).unwrap();
    fs::create_dir_all(&root).unwrap();
    let stl = |x: f32| {
        format!("solid t\nfacet normal 0 0 1\nouter loop\nvertex {x} 0 5\nvertex {} 0 5\nvertex {x} 10 9\nendloop\nendfacet\nendsolid t\n", x + 10.0)
    };
    fs::write(src.join("Arms/arm.stl"), stl(0.0)).unwrap();
    fs::write(src.join("body.stl"), stl(50.0)).unwrap();
    let mut a = ingest(&src, &root, "s", &plan("Kit"), &|_| false, "d").unwrap();
    a.parts.iter_mut().find(|p| p.name == "arm").unwrap().qty = 2;
    let p = work::parts_project(
        &root,
        &a,
        "d",
        &["source/Arms/arm.stl".into(), "source/body.stl".into()],
        [128.0, 128.0],
        &[],
        &Default::default(),
    )
    .unwrap();
    let meshes = spoolbook_slicers::project::read_meshes(&fs::read(&p).unwrap()).unwrap();
    assert_eq!(meshes.len(), 3, "two arms and a body");
    let zs: Vec<f64> = meshes
        .iter()
        .flat_map(|m| m.vertices.iter().map(|v| v[2]))
        .collect();
    assert_eq!(
        zs.iter().cloned().fold(f64::MAX, f64::min),
        0.0,
        "sitting on the bed"
    );
    let xs: Vec<f64> = meshes
        .iter()
        .flat_map(|m| m.vertices.iter().map(|v| v[0]))
        .collect();
    let mid = (xs.iter().cloned().fold(f64::MAX, f64::min)
        + xs.iter().cloned().fold(f64::MIN, f64::max))
        / 2.0;
    assert!((mid - 128.0).abs() < 1e-6);
    assert!(
        spoolbook_slicers::project::read_project(&fs::read(&p).unwrap()).is_ok(),
        "the Print setup can read it"
    );
    // Each part on the slot picked for it: project filament N is printer slot N.
    let slots: Vec<(String, String, String)> = ["#FF0000", "#00FF00", "#0000FF"]
        .iter()
        .map(|c| (c.to_string(), "PLA".to_string(), format!("PLA {c}")))
        .collect();
    let picks = [("source/body.stl".to_string(), 3u32)].into_iter().collect();
    let p = work::parts_project(&root, &a, "d", &["source/Arms/arm.stl".into(), "source/body.stl".into()], [128.0, 128.0], &slots, &picks).unwrap();
    let info = spoolbook_slicers::project::read_project(&fs::read(&p).unwrap()).unwrap();
    assert_eq!(info.colors.len(), 3);
    assert_eq!(info.filaments.len(), 3);
    assert_eq!(info.used, vec![true, false, true], "arms on 1 (the default), body on 3");
    assert!(part_thumb(&root, &a, "d", "source/body.stl")
        .unwrap()
        .is_some());
}

#[test]
fn backups_from_other_computers_can_become_a_revision() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("store");
    fs::create_dir_all(&root).unwrap();
    let file = tmp.path().join("Swing_Bin.3mf");
    fs::write(&file, project("Swing Bin", "")).unwrap();
    let a = ingest(&file, &root, "s", &plan("Swing Bin"), &|_| false, "d").unwrap();
    let files = a.files.len();

    let sent = tmp.path().join("sent.3mf");
    for text in [" one", " two"] {
        fs::write(&sent, project("Swing Bin", text)).unwrap();
        drafts::save(&root, &a, &sent, "dev-1", "Laptop", "swing-bin.3mf", "swing-bin.3mf").unwrap();
    }
    fs::write(&sent, project("Swing Bin", " other")).unwrap();
    drafts::save(&root, &a, &sent, "dev-2", "Desk Mini", "swing-bin.3mf", "swing-bin.3mf").unwrap();
    let all = drafts::list(&root, &a);
    assert_eq!(all.len(), 2, "the newest of each computer");
    assert!(all.iter().any(|d| d.computer == "Laptop") && all.iter().any(|d| d.computer == "Desk Mini"));
    // Not a file of the model, and not one of this computer's working copies.
    assert_eq!(refresh_files(&root, &a, "d").unwrap().files.len(), files);
    assert!(work::list(&root, &a).is_empty());

    // Paired again under a new id: one backup, not two.
    drafts::save(&root, &a, &sent, "dev-3", "Desk Mini", "swing-bin.3mf", "swing-bin.3mf").unwrap();
    assert_eq!(drafts::list(&root, &a).iter().map(|d| d.device.as_str()).filter(|d| *d != "dev-1").collect::<Vec<_>>(), ["dev-3"]);

    for (device, name) in [("..", "x.3mf"), ("dev-1", "../x.3mf"), ("dev-1", "x.gcode.3mf"), ("dev-1", "x.command"), ("a/b", "x.3mf"), ("dev-1", ".3mf")] {
        assert!(drafts::save(&root, &a, &sent, device, "Laptop", name, "").is_err(), "{device} {name}");
        assert!(drafts::discard(&root, &a, device, name).is_err(), "{device} {name}");
    }
    // Sending stopped halfway: the backup before stays.
    assert!(drafts::save(&root, &a, &tmp.path().join("gone.3mf"), "dev-1", "Laptop", "swing-bin.3mf", "").is_err());
    assert_eq!(drafts::list(&root, &a).len(), 2);

    let a2 = drafts::keep(&root, &a, "dev-1", "swing-bin.3mf", "main", "From the laptop", "d").unwrap();
    assert_eq!((a2.branches["main"].as_str(), a2.revisions[1].parents.clone()), ("r2", vec!["r1".to_string()]));
    let kept = fs::read(root.join(&a2.folder).join("swing-bin.3mf")).unwrap();
    assert_eq!(kept, project("Swing Bin", " two"));
    assert!(drafts::keep(&root, &a2, "dev-1", "swing-bin.3mf", "main", "", "d").is_err(), "gone now");
    drafts::discard(&root, &a2, "dev-3", "swing-bin.3mf").unwrap();
    drafts::discard(&root, &a2, "dev-3", "swing-bin.3mf").unwrap();
    assert!(!root.join(&a2.folder).join(drafts::DRAFTS).exists());
}

#[test]
fn overwriting_a_revision_keeps_the_old_file_in_the_trash() {
    let tmp = tempfile::tempdir().unwrap();
    let (src, root) = (tmp.path().join("in"), tmp.path().join("store"));
    fs::create_dir_all(&src).unwrap();
    fs::create_dir_all(&root).unwrap();
    let file = src.join("Swing_Bin.3mf");
    fs::write(&file, project("Swing Bin", "")).unwrap();
    let a = ingest(&file, &root, "s", &plan("Swing Bin"), &|_| false, "d").unwrap();
    let kept = root.join(&a.folder).join("swing-bin.3mf");
    let before = fs::read(&kept).unwrap();
    let copy = work::open_copy(&root, &a, "d", "swing-bin.3mf").unwrap();
    // Unchanged: nothing to overwrite.
    assert!(work::overwrite(&root, &a, "swing-bin.3mf", "", "d").is_err());
    fs::write(&copy, project("Swing Bin", " fixed")).unwrap();
    let a2 = work::overwrite(&root, &a, "swing-bin.3mf", "Fixed a typo", "d").unwrap();
    assert_eq!(a2.revisions.len(), 1);
    assert_eq!(a2.revisions[0].amended.len(), 1);
    assert_eq!(a2.revisions[0].amended[0].previous, a.revisions[0].sha256);
    assert_eq!(fs::read(&kept).unwrap(), fs::read(&kept).unwrap());
    assert_ne!(fs::read(&kept).unwrap(), before);
    let trash: Vec<_> = fs::read_dir(root.join(&a.folder).join(work::TRASH))
        .unwrap()
        .flatten()
        .collect();
    assert_eq!(trash.len(), 1);
    assert_eq!(fs::read(trash[0].path()).unwrap(), before);
    assert!(work::list(&root, &a2).is_empty());
    // The file list follows the new file.
    let f = a2.files.iter().find(|f| f.path == "swing-bin.3mf").unwrap();
    assert_eq!(f.sha256, a2.revisions[0].sha256);
}

#[test]
fn added_parts_and_documents_land_in_their_folders() {
    let tmp = tempfile::tempdir().unwrap();
    let (src, root, more) = (
        tmp.path().join("Kit"),
        tmp.path().join("store"),
        tmp.path().join("more"),
    );
    fs::create_dir_all(&src).unwrap();
    fs::create_dir_all(&root).unwrap();
    fs::create_dir_all(&more).unwrap();
    let stl = "solid t\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 1 0 0\nvertex 0 1 0\nendloop\nendfacet\nendsolid t\n";
    fs::write(src.join("body.stl"), stl).unwrap();
    let a = ingest(&src, &root, "s", &plan("Kit"), &|_| false, "d").unwrap();
    fs::write(more.join("tail.stl"), stl).unwrap();
    fs::write(more.join("steps.pdf"), b"%PDF-1.4").unwrap();
    let a = add_files(
        &root,
        &a,
        "d",
        &[more.join("tail.stl")],
        "part",
        "Back/Tail",
        false,
    )
    .unwrap();
    let p = a.parts.iter().find(|p| p.name == "tail").unwrap();
    assert_eq!(
        (p.path.as_str(), p.group.as_str()),
        ("source/Back/Tail/tail.stl", "Back/Tail")
    );
    // A second one with the same name doesn't replace the first.
    let a = add_files(
        &root,
        &a,
        "d",
        &[more.join("tail.stl")],
        "part",
        "Back/Tail",
        false,
    )
    .unwrap();
    assert!(a
        .files
        .iter()
        .any(|f| f.path == "source/Back/Tail/tail (2).stl"));
    assert!(add_files(&root, &a, "d", &[more.join("steps.pdf")], "part", "", false).is_err());
    let a = add_files(&root, &a, "d", &[more.join("steps.pdf")], "doc", "", false).unwrap();
    assert!(a
        .files
        .iter()
        .any(|f| f.path == "guides/steps.pdf" && f.role == "doc"));
    assert!(
        add_files(&root, &a, "d", &[more.join("tail.stl")], "part", "../../x", false)
            .map(|a| a.files.iter().all(|f| !f.path.contains("..")))
            .unwrap_or(true)
    );
    // The originals stay where they were.
    assert!(more.join("tail.stl").is_file());
}

#[test]
fn a_sliced_file_finds_its_model_and_is_kept_there() {
    let tmp = tempfile::tempdir().unwrap();
    let (src, root, q) = (
        tmp.path().join("in"),
        tmp.path().join("store"),
        tmp.path().join("queue"),
    );
    for d in [&src, &root, &q] {
        fs::create_dir_all(d).unwrap();
    }
    fs::write(src.join("Swing_Bin.3mf"), project("Swing Bin", "")).unwrap();
    fs::write(src.join("Other.3mf"), project("Other", "")).unwrap();
    let a = ingest(
        &src.join("Swing_Bin.3mf"),
        &root,
        "s",
        &plan("Swing Bin"),
        &|_| false,
        "d",
    )
    .unwrap();
    let b = ingest(
        &src.join("Other.3mf"),
        &root,
        "s",
        &plan("Other"),
        &|_| false,
        "d",
    )
    .unwrap();
    let models = vec![b.clone(), a.clone()];
    // A kept project of the same name.
    assert_eq!(
        sliced::find_model(&root, &models, "swing-bin_plate_1.gcode.3mf", None),
        Some((1, "swing-bin.3mf".into()))
    );
    // A working copy made for a printer wins.
    let out = work::new_output(&root, &a, "swing-bin_BL-A1.3mf", "New project", Some("desk-a1")).unwrap();
    fs::write(&out, project("Swing Bin", " a1")).unwrap();
    assert_eq!(
        sliced::find_model(&root, &models, "swing-bin_BL-A1.gcode.3mf", None),
        Some((1, ".spoolbook/work/swing-bin_BL-A1.3mf".into()))
    );
    // Orca adds material and time to the name.
    assert_eq!(
        sliced::find_model(&root, &models, "swing-bin_BL-A1_PLA_16m2s.gcode.3mf", None),
        Some((1, ".spoolbook/work/swing-bin_BL-A1.3mf".into()))
    );
    assert_eq!(sliced::find_model(&root, &models, "benchy.gcode.3mf", None), None);
    // Any name, from the printer a project was just set up for.
    assert_eq!(
        sliced::find_model(&root, &models, "Plate 1 for printing.gcode.3mf", Some("desk-a1")),
        Some((1, ".spoolbook/work/swing-bin_BL-A1.3mf".into()))
    );
    assert_eq!(sliced::find_model(&root, &models, "Plate 1 for printing.gcode.3mf", Some("big-one")), None);

    let g = q.join("swing-bin_BL-A1.gcode.3mf");
    fs::write(&g, b"PK fake").unwrap();
    let a2 = sliced::keep(
        &root,
        &a,
        "d",
        &g,
        "swing-bin_BL-A1.gcode.3mf",
        SlicedFor {
            received_by: Some("desk-a1".into()),
            ..Default::default()
        },
    )
    .unwrap();
    assert!(a2
        .files
        .iter()
        .any(|f| f.path == "sliced/swing-bin_BL-A1.gcode.3mf" && f.role == "sliced"));
    // The same file again is already kept: no second copy.
    let same = sliced::keep(&root, &a2, "d", &g, "swing-bin_BL-A1.gcode.3mf", SlicedFor::default()).unwrap();
    assert_eq!(same.files.iter().filter(|f| f.role == "sliced").count(), 1);
    // A different file with the same name gets a free name.
    fs::write(&g, b"PK other").unwrap();
    let a3 = sliced::keep(
        &root,
        &a2,
        "d",
        &g,
        "swing-bin_BL-A1.gcode.3mf",
        SlicedFor::default(),
    )
    .unwrap();
    assert!(a3
        .files
        .iter()
        .any(|f| f.path == "sliced/swing-bin_BL-A1 (2).gcode.3mf"));
    assert!(sliced::keep(&root, &a3, "d", &g, "notes.txt", SlicedFor::default()).is_err());
    assert!(g.is_file());
}

#[test]
fn files_get_labels_renames_and_a_trash_with_a_way_back() {
    let tmp = tempfile::tempdir().unwrap();
    let (src, root, q) = (
        tmp.path().join("in"),
        tmp.path().join("store"),
        tmp.path().join("q"),
    );
    for d in [&src, &root, &q] {
        fs::create_dir_all(d).unwrap();
    }
    fs::write(src.join("Swing_Bin.3mf"), project("Swing Bin", "")).unwrap();
    let a = ingest(
        &src.join("Swing_Bin.3mf"),
        &root,
        "s",
        &plan("Swing Bin"),
        &|_| false,
        "d",
    )
    .unwrap();
    let g = q.join("bin.gcode.3mf");
    fs::write(&g, b"PK fake").unwrap();
    let a = sliced::keep(&root, &a, "d", &g, "bin.gcode.3mf", SlicedFor::default()).unwrap();

    // Label, notes, status, favorite; then a rename keeps them.
    let e = files::FileEdit {
        label: Some("Tall one".into()),
        notes: Some("Good on Big One".into()),
        status: Some("good".into()),
        favorite: Some(true),
        rename: Some("bin tall".into()),
    };
    let a = files::edit(&root, &a, "sliced/bin.gcode.3mf", &e).unwrap();
    let f = a
        .files
        .iter()
        .find(|f| f.path == "sliced/bin tall.gcode.3mf")
        .unwrap();
    assert_eq!(
        (f.label.as_deref(), f.status.as_deref(), f.favorite),
        (Some("Tall one"), Some("good"), true)
    );
    assert!(root
        .join(&a.folder)
        .join("sliced/bin tall.gcode.3mf")
        .is_file());
    // Metadata survives a file check.
    let a = refresh_files(&root, &a, "d").unwrap();
    assert_eq!(
        a.files
            .iter()
            .find(|f| f.path == "sliced/bin tall.gcode.3mf")
            .unwrap()
            .notes,
        "Good on Big One"
    );
    // Bad names can't be used; base .3mf files can be renamed and record renamed_from history.
    assert!(files::edit(
        &root,
        &a,
        "sliced/bin tall.gcode.3mf",
        &files::FileEdit {
            rename: Some("../x".into()),
            ..Default::default()
        }
    )
    .is_err());
    let renamed = files::edit(
        &root,
        &a,
        "swing-bin.3mf",
        &files::FileEdit {
            rename: Some("other".into()),
            ..Default::default()
        },
    )
    .unwrap();
    assert!(renamed.files.iter().any(|f| f.path == "other.3mf"));
    assert_eq!(renamed.revisions[0].file, "other.3mf");
    assert_eq!(renamed.revisions[0].renamed_from, vec!["swing-bin.3mf"]);
    let a = files::edit(
        &root,
        &renamed,
        "other.3mf",
        &files::FileEdit {
            rename: Some("swing-bin".into()),
            ..Default::default()
        },
    )
    .unwrap();
    assert!(files::edit(
        &root,
        &a,
        "sliced/bin tall.gcode.3mf",
        &files::FileEdit {
            status: Some("great".into()),
            ..Default::default()
        }
    )
    .is_err());

    // Delete to the trash, and back.
    let a = files::delete(&root, &a, "d", "sliced/bin tall.gcode.3mf").unwrap();
    assert!(!a.files.iter().any(|f| f.path.starts_with("sliced/")));
    let t = files::trash(&root, &a);
    assert_eq!(t.len(), 1);
    assert_eq!(t[0].from, "sliced/bin tall.gcode.3mf");
    let a = files::restore(&root, &a, "d", &t[0].file).unwrap();
    assert!(a
        .files
        .iter()
        .any(|f| f.path == "sliced/bin tall.gcode.3mf"));
    assert!(files::trash(&root, &a).is_empty());

    // The newest on main stays; an older revision can go and come back.
    assert!(files::delete(&root, &a, "d", "swing-bin.3mf").is_err());
    let copy = work::open_copy(&root, &a, "d", "swing-bin.3mf").unwrap();
    fs::write(&copy, project("Swing Bin", " v2")).unwrap();
    let a = work::keep(&root, &a, "swing-bin.3mf", "main", "v2", "d").unwrap();
    let old = a.revisions[0].file.clone();
    let a = files::delete(&root, &a, "d", &old).unwrap();
    assert!(a.revisions[0].removed);
    let t = files::trash(&root, &a);
    let a = files::restore(&root, &a, "d", &t[0].file).unwrap();
    assert!(!a.revisions[0].removed);
    assert!(a
        .files
        .iter()
        .any(|f| f.path == old && f.role == "revision"));
}

#[test]
fn artifact_details_round_trip_and_backwards_compat() {
    // Old model JSON without genre/universe/scale/kind loads cleanly and omits them on save.
    let legacy = r#"{
        "id": "old-bin",
        "title": "Old Bin",
        "category": "tools",
        "store": "s1",
        "folder": "personal/tools/old-bin"
    }"#;
    let parsed: Artifact = serde_json::from_str(legacy).unwrap();
    assert_eq!(
        (
            parsed.genre.as_deref(),
            parsed.universe.as_deref(),
            parsed.scale.as_deref(),
            parsed.kind.as_deref()
        ),
        (None, None, None, None)
    );
    let out = serde_json::to_value(&parsed).unwrap();
    assert!(out.get("genre").is_none());
    assert!(out.get("universe").is_none());
    assert!(out.get("scale").is_none());
    assert!(out.get("kind").is_none());

    // New model with detail fields ingests, mirrors, and round-trips cleanly.
    let tmp = tempfile::tempdir().unwrap();
    let (src, root) = (tmp.path().join("in"), tmp.path().join("store"));
    fs::create_dir_all(&src).unwrap();
    fs::create_dir_all(&root).unwrap();
    let file = src.join("Mech.3mf");
    fs::write(&file, project("Battle Mech", "")).unwrap();

    let mut p = plan("Battle Mech");
    p.category = "Robots and mechs".into();
    p.subcategory = Some("Mechs".into());
    p.genre = Some(" Sci-fi ".into());
    p.universe = Some("Warhammer 40k".into());
    p.scale = Some("28 mm".into());
    p.kind = Some("Game piece".into());

    let a = ingest(&file, &root, "s1", &p, &|_| false, "dev1").unwrap();
    assert_eq!(a.genre.as_deref(), Some("Sci-fi"));
    assert_eq!(a.universe.as_deref(), Some("Warhammer 40k"));
    assert_eq!(a.scale.as_deref(), Some("28 mm"));
    assert_eq!(a.kind.as_deref(), Some("Game piece"));

    let mirror_bytes = fs::read(root.join(&a.folder).join(MIRROR)).unwrap();
    let reloaded: Artifact = serde_json::from_slice(&mirror_bytes).unwrap();
    assert_eq!(reloaded.genre.as_deref(), Some("Sci-fi"));
    assert_eq!(reloaded.universe.as_deref(), Some("Warhammer 40k"));
    assert_eq!(reloaded.scale.as_deref(), Some("28 mm"));
    assert_eq!(reloaded.kind.as_deref(), Some("Game piece"));
}

#[test]
fn a_model_starts_from_just_a_name_and_fills_up_later() {
    let tmp = tempfile::tempdir().unwrap();
    let (src, root) = (tmp.path().join("in"), tmp.path().join("store"));
    fs::create_dir_all(&src).unwrap();
    fs::create_dir_all(&root).unwrap();

    assert!(create(&root, "store1", &plan("  "), &|_| false).is_err());
    let a = create(&root, "store1", &plan("Lamp Shade"), &|_| false).unwrap();
    let dir = root.join(&a.folder);
    assert_eq!(a.folder, "personal/home-and-decor/organization/lamp-shade");
    assert!(dir.join(MIRROR).is_file());
    assert!(a.files.is_empty() && a.revisions.is_empty() && a.cover.is_none());
    // The same name again gets its own folder.
    let b = create(&root, "store1", &plan("Lamp Shade"), &|id| id == a.id).unwrap();
    assert_eq!(b.id, "lamp-shade-2");

    // It survives a rescan, a check of its files and a move while empty.
    assert_eq!(find_models(&root).len(), 2);
    assert!(refresh_files(&root, &a, "dev1").unwrap().files.is_empty());
    let b = move_to(&root, &b, "personal", None, "Art", None).unwrap();
    assert_eq!(b.folder, "personal/art/lamp-shade-2");
    assert!(root.join(&b.folder).join(MIRROR).is_file());

    // The first project is r1 on main and brings its pictures and credits.
    let file = src.join("shade.3mf");
    fs::write(&file, project("Shade", "")).unwrap();
    let a = add_revision(&root, &a, &file, "main", None, "", "dev1").unwrap();
    assert_eq!(a.branches.get("main").map(String::as_str), Some("r1"));
    assert!(a.revisions[0].parents.is_empty());
    assert!(dir.join("lamp-shade.3mf").is_file());
    assert!(dir.join("images/photo one.png").is_file());
    assert_eq!(a.cover.as_deref(), Some("images/cover.png"));
    assert!(dir.join(THUMB).is_file());
    assert_eq!(a.title, "Lamp Shade");
    assert_eq!(a.source.designer.as_deref(), Some("Lundo"));
    assert_eq!(
        a.source.url.as_deref(),
        Some("https://makerworld.com/en/models/12345")
    );

    // Parts first: the cover is drawn from the part, even after a document.
    let guide = src.join("guide.pdf");
    fs::write(&guide, b"%PDF").unwrap();
    let b = add_files(&root, &b, "dev1", &[guide], "doc", "", false).unwrap();
    assert!(b.cover.is_none());
    let stl = src.join("arm.stl");
    fs::write(&stl, "solid t\n facet normal 0 0 1\n outer loop\n vertex 0 0 0\n vertex 10 0 0\n vertex 0 10 5\n endloop\n endfacet\nendsolid t\n").unwrap();
    let b = add_files(&root, &b, "dev1", &[stl], "part", "", false).unwrap();
    assert_eq!(b.parts.len(), 1);
    assert_eq!(b.cover.as_deref(), Some("images/cover.png"));
    assert!(root.join(&b.folder).join("images/cover.png").is_file());

    // Pictures put in the folder by hand: found by a check, and used.
    let c = create(&root, "store1", &plan("Sketch"), &|_| false).unwrap();
    fs::write(root.join(&c.folder).join("idea.png"), png(40)).unwrap();
    let c = refresh_files(&root, &c, "dev1").unwrap();
    assert_eq!(c.cover.as_deref(), Some("idea.png"));
    assert!(root.join(&c.folder).join(THUMB).is_file());
}

#[test]
fn a_working_copy_saved_again_shows_as_changed() {
    let tmp = tempfile::tempdir().unwrap();
    let a = Artifact { id: "m".into(), folder: "personal/other/m".into(), ..Default::default() };
    let d = work::dir(tmp.path(), &a);
    fs::create_dir_all(&d).unwrap();
    let f = d.join("m.3mf");
    fs::write(&f, b"one").unwrap();
    let at = |secs: u64| {
        let t = std::time::SystemTime::now() - std::time::Duration::from_secs(secs);
        fs::File::options().write(true).open(&f).unwrap().set_modified(t).unwrap();
    };
    at(60);
    let (_, sha) = sha_file(&f).unwrap();
    fs::write(d.join("work.json"), format!(r#"{{"m.3mf":{{"from":"m.3mf","sha256":"{sha}"}}}}"#)).unwrap();
    assert!(!work::list(tmp.path(), &a)[0].changed);
    assert!(!work::list(tmp.path(), &a)[0].changed);
    // Same size, saved later.
    fs::write(&f, b"two").unwrap();
    at(30);
    assert!(work::list(tmp.path(), &a)[0].changed);
}

#[test]
fn a_picture_gets_a_small_one_made_once() {
    let tmp = tempfile::tempdir().unwrap();
    let mut big = std::io::Cursor::new(Vec::new());
    image::DynamicImage::new_rgb8(1200, 600).write_to(&mut big, image::ImageFormat::Png).unwrap();
    let a = Artifact {
        id: "m".into(),
        folder: "personal/other/m".into(),
        files: vec![FileEntry { path: "images/a.png".into(), role: "image".into(), sha256: "ab".repeat(32), ..Default::default() }],
        ..Default::default()
    };
    let p = tmp.path().join(&a.folder).join("images/a.png");
    fs::create_dir_all(p.parent().unwrap()).unwrap();
    fs::write(&p, big.into_inner()).unwrap();
    let small = part_thumb(tmp.path(), &a, "d", "images/a.png").unwrap().unwrap();
    assert_eq!(image::load_from_memory(&small).unwrap().width(), 240);
    fs::remove_file(&p).unwrap();
    assert_eq!(part_thumb(tmp.path(), &a, "d", "images/a.png").unwrap().unwrap(), small);
}

#[test]
fn parts_project_refuses_when_second_part_is_too_large() {
    let tmp = tempfile::tempdir().unwrap();
    let (src, root) = (tmp.path().join("ThreeParts"), tmp.path().join("store"));
    fs::create_dir_all(&src).unwrap();
    fs::create_dir_all(&root).unwrap();

    let small_model = r#"<model><resources><object id="1" type="model"><mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="5" y="0" z="0"/><vertex x="0" y="5" z="0"/></vertices><triangles><triangle v1="0" v2="1" v3="2"/></triangles></mesh></object></resources><build><item objectid="1" printable="1"/></build></model>"#;
    let big_model = format!(
        r#"<model><resources><object id="1" type="model"><mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="5" y="0" z="0"/><vertex x="0" y="5" z="0"/></vertices><triangles>{}</triangles></mesh></object></resources><build><item objectid="1" printable="1"/></build></model>"#,
        r#"<triangle v1="0" v2="1" v3="2"/>"#.repeat(40)
    );
    let make_3mf = |xml: &str| {
        spoolbook_slicers::project::zip_deflated(&[("3D/3dmodel.model", xml.as_bytes())])
    };
    fs::write(src.join("first.3mf"), make_3mf(small_model)).unwrap();
    fs::write(src.join("second_huge.3mf"), make_3mf(&big_model)).unwrap();
    fs::write(src.join("third.3mf"), make_3mf(small_model)).unwrap();

    let a = ingest(&src, &root, "s", &plan("ThreeParts"), &|_| false, "d").unwrap();
    let limits = crate::mesh::ReadLimits {
        max_model_entry_bytes: 500,
        ..Default::default()
    };
    let err = work::parts_project_with_limits(
        &root,
        &a,
        "d",
        &[
            "source/first.3mf".into(),
            "source/second_huge.3mf".into(),
            "source/third.3mf".into(),
        ],
        [128.0, 128.0],
        &[],
        &Default::default(),
        &Default::default(),
        limits,
    )
    .unwrap_err();
    assert!(err.contains("second_huge"), "error should name 2nd part: {err}");
    assert!(err.contains("too large"), "error should explain size limit: {err}");
    let out_dir = work::dir(&root, &a).join("parts");
    assert!(
        !out_dir.exists() || fs::read_dir(&out_dir).unwrap().next().is_none(),
        "no project should be written when a part fails"
    );
}

#[test]
fn per_file_linked_drop_multi_and_one_model_and_make_project() {
    let tmp = tempfile::tempdir().unwrap();
    let (src, root) = (tmp.path().join("originals"), tmp.path().join("store"));
    fs::create_dir_all(&src).unwrap();
    fs::create_dir_all(&root).unwrap();
    let stl_a = "solid a\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 10 0 0\nvertex 0 10 5\nendloop\nendfacet\nendsolid a\n";
    let stl_b = "solid b\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 20 0 0\nvertex 0 20 5\nendloop\nendfacet\nendsolid b\n";
    let lid = src.join("lid.stl");
    let base = src.join("base.stl");
    let proj = src.join("tray.3mf");
    let zipf = src.join("pack.zip");
    fs::write(&lid, stl_a).unwrap();
    fs::write(&base, stl_b).unwrap();
    fs::write(&proj, project("Tray", "")).unwrap();
    fs::write(&zipf, spoolbook_slicers::project::zip_deflated(&[("x.stl", stl_a.as_bytes())])).unwrap();

    // Loose part can be linked; .3mf and .zip cannot.
    assert!(inspect(&lid).unwrap().can_link);
    assert!(!inspect(&proj).unwrap().can_link);
    assert!(!inspect(&zipf).unwrap().can_link);

    // 1-file linked ingest (also covers multi-model batch drops).
    let mut p = plan("Lid");
    p.link = true;
    let a = ingest(&lid, &root, "s1", &p, &|_| false, "dev1").unwrap();
    assert!(!a.is_linked(), "Artifact.link stays None for per-file links");
    assert!(!root.join(&a.folder).join("LOCATION.txt").exists());
    assert!(!root.join(&a.folder).join("source/lid.stl").exists(), "original was not copied");
    let fe = a.files.iter().find(|f| f.path == "source/lid.stl").unwrap();
    assert!(fe.is_linked());
    assert_eq!(
        file_path(&a, &root, "dev1", "source/lid.stl").unwrap(),
        fs::canonicalize(&lid).unwrap()
    );
    // Refuses .3mf and .zip with plan.link = true.
    assert!(ingest(&proj, &root, "s1", &p, &|_| false, "dev1").is_err());
    assert!(ingest(&zipf, &root, "s1", &p, &|_| false, "dev1").is_err());

    // 1-model with several linked files via create + add_files(..., link: true).
    let m = create(&root, "s1", &plan("Box Set"), &|_| false).unwrap();
    let m = add_files(&root, &m, "dev1", &[lid.clone(), base.clone(), proj.clone()], "part", "", true).unwrap();
    let f_lid = m.files.iter().find(|f| f.path == "source/lid.stl").unwrap();
    let f_base = m.files.iter().find(|f| f.path == "source/base.stl").unwrap();
    let f_proj = m.files.iter().find(|f| f.path == "source/tray.3mf").unwrap();
    assert!(f_lid.is_linked() && f_base.is_linked());
    assert!(!f_proj.is_linked(), ".3mf is always copied into store");
    assert!(root.join(&m.folder).join("source/tray.3mf").is_file());
    assert!(!root.join(&m.folder).join("source/lid.stl").exists());
    assert!(m.cover.is_some(), "cover drawn from linked parts");

    // Make a .3mf project from linked parts and keep it as a revision.
    let built = work::parts_project(
        &root,
        &m,
        "dev1",
        &["source/lid.stl".into(), "source/base.stl".into()],
        [128.0, 128.0],
        &[],
        &Default::default(),
    )
    .unwrap();
    let m2 = add_revision(&root, &m, &built, "main", None, "From linked parts", "dev1").unwrap();
    assert_eq!(m2.revisions.len(), 1);
    assert!(root.join(&m2.folder).join(&m2.revisions[0].file).is_file());
    // Originals remain byte-identical.
    assert_eq!(fs::read_to_string(&lid).unwrap(), stl_a);
    assert_eq!(fs::read_to_string(&base).unwrap(), stl_b);
}

#[test]
fn linked_file_changed_moved_missing_and_locate_with_hash_check() {
    let tmp = tempfile::tempdir().unwrap();
    let (src, moved_dir, root) = (
        tmp.path().join("orig"),
        tmp.path().join("moved"),
        tmp.path().join("store"),
    );
    fs::create_dir_all(&src).unwrap();
    fs::create_dir_all(&moved_dir).unwrap();
    fs::create_dir_all(&root).unwrap();
    let stl_v1 = "solid v1\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 5 0 0\nvertex 0 5 5\nendloop\nendfacet\nendsolid v1\n";
    let stl_v2 = "solid v2\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 15 0 0\nvertex 0 15 5\nendloop\nendfacet\nendsolid v2\n";
    let p1 = src.join("gear.stl");
    fs::write(&p1, stl_v1).unwrap();

    let mut pl = plan("Gear");
    pl.link = true;
    let a = ingest(&p1, &root, "s1", &pl, &|_| false, "dev1").unwrap();
    let sha1 = a.files.iter().find(|f| f.path == "source/gear.stl").unwrap().sha256.clone();

    // Another computer gets the exact message.
    let other_err = file_path(&a, &root, "other-pc", "source/gear.stl").unwrap_err();
    assert_eq!(other_err, "The original of gear.stl is on another computer.");

    // Original changes on disk -> refresh_files rehashes it.
    fs::write(&p1, stl_v2).unwrap();
    let a = refresh_files(&root, &a, "dev1").unwrap();
    let fe = a.files.iter().find(|f| f.path == "source/gear.stl").unwrap();
    assert!(!fe.missing);
    assert_ne!(fe.sha256, sha1);
    let sha2 = fe.sha256.clone();

    // Original moved away -> refresh_files keeps entry and marks missing = true.
    let p2 = moved_dir.join("gear-moved.stl");
    fs::rename(&p1, &p2).unwrap();
    let a = refresh_files(&root, &a, "dev1").unwrap();
    let fe = a.files.iter().find(|f| f.path == "source/gear.stl").unwrap();
    assert!(fe.missing, "missing original must not be dropped");
    let miss_err = file_path(&a, &root, "dev1", "source/gear.stl").unwrap_err();
    assert!(miss_err.starts_with("The original of gear.stl isn't at "), "{miss_err}");
    assert!(miss_err.ends_with(" any more."), "{miss_err}");

    // Locate rejects wrong file kind.
    let wrong = moved_dir.join("other.obj");
    fs::write(&wrong, "v 0 0 0\n").unwrap();
    assert!(locate_file(&root, &a, "dev1", "source/gear.stl", &wrong, false).is_err());

    // Locate with different STL content returns hash_mismatch unless accept_changed = true.
    let diff = moved_dir.join("different.stl");
    fs::write(&diff, stl_v1).unwrap();
    let mismatch = locate_file(&root, &a, "dev1", "source/gear.stl", &diff, false).unwrap();
    assert_eq!(mismatch.status, "hash_mismatch");
    assert_eq!(mismatch.expected_sha256.as_deref(), Some(sha2.as_str()));
    assert!(mismatch.artifact.is_none());

    // Locate with matching content succeeds immediately.
    let ok = locate_file(&root, &a, "dev1", "source/gear.stl", &p2, false).unwrap();
    assert_eq!(ok.status, "ok");
    let a = ok.artifact.unwrap();
    let fe = a.files.iter().find(|f| f.path == "source/gear.stl").unwrap();
    assert!(!fe.missing);
    assert_eq!(file_path(&a, &root, "dev1", "source/gear.stl").unwrap(), fs::canonicalize(&p2).unwrap());

    // Locate with changed content + accept_changed = true updates hash and path.
    let accepted = locate_file(&root, &a, "dev1", "source/gear.stl", &diff, true).unwrap();
    assert_eq!(accepted.status, "ok");
    let a = accepted.artifact.unwrap();
    let fe = a.files.iter().find(|f| f.path == "source/gear.stl").unwrap();
    assert_eq!(fe.sha256, sha1);
    assert!(!fe.missing);
}

#[test]
fn copy_in_single_file_all_files_and_linked_folder() {
    let tmp = tempfile::tempdir().unwrap();
    let (src, kit, root) = (
        tmp.path().join("loose"),
        tmp.path().join("kit"),
        tmp.path().join("store"),
    );
    fs::create_dir_all(&src).unwrap();
    fs::create_dir_all(&kit).unwrap();
    fs::create_dir_all(&root).unwrap();
    let stl1 = "solid p1\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 4 0 0\nvertex 0 4 4\nendloop\nendfacet\nendsolid p1\n";
    let stl2 = "solid p2\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 8 0 0\nvertex 0 8 4\nendloop\nendfacet\nendsolid p2\n";
    let f1 = src.join("one.stl");
    let f2 = src.join("two.stl");
    fs::write(&f1, stl1).unwrap();
    fs::write(&f2, stl2).unwrap();

    let m = create(&root, "s1", &plan("Two Parts"), &|_| false).unwrap();
    let m = add_files(&root, &m, "dev1", &[f1.clone(), f2.clone()], "part", "", true).unwrap();

    // Copy in a single file.
    let m = copy_in_file(&root, &m, "dev1", "source/one.stl").unwrap();
    assert!(!m.files.iter().find(|f| f.path == "source/one.stl").unwrap().is_linked());
    assert!(m.files.iter().find(|f| f.path == "source/two.stl").unwrap().is_linked());
    assert_eq!(fs::read_to_string(root.join(&m.folder).join("source/one.stl")).unwrap(), stl1);
    assert_eq!(fs::read_to_string(&f1).unwrap(), stl1, "original untouched");

    // Copy in all remaining linked files.
    let m = copy_in_all_files(&root, &m, "dev1").unwrap();
    assert!(m.files.iter().all(|f| !f.is_linked()));
    assert_eq!(fs::read_to_string(root.join(&m.folder).join("source/two.stl")).unwrap(), stl2);
    assert_eq!(fs::read_to_string(&f2).unwrap(), stl2, "original untouched");

    // Copy in a linked folder (Artifact.link).
    fs::write(kit.join("head.stl"), stl1).unwrap();
    fs::write(kit.join("readme.txt"), "notes").unwrap();
    let mut lp = plan("Linked Kit");
    lp.link = true;
    let k = ingest(&kit, &root, "s1", &lp, &|_| false, "dev1").unwrap();
    assert!(k.is_linked());
    assert!(root.join(&k.folder).join("LOCATION.txt").is_file());
    let k2 = copy_in_folder(&root, &k, "dev1").unwrap();
    assert!(!k2.is_linked());
    assert!(!root.join(&k2.folder).join("LOCATION.txt").exists());
    assert_eq!(fs::read_to_string(root.join(&k2.folder).join("head.stl")).unwrap(), stl1);
    assert_eq!(fs::read_to_string(kit.join("head.stl")).unwrap(), stl1, "original folder untouched");
}

#[test]
fn delete_trash_and_purge_leave_linked_originals_untouched_and_reject_symlinks() {
    let tmp = tempfile::tempdir().unwrap();
    let (src, root) = (tmp.path().join("orig"), tmp.path().join("store"));
    fs::create_dir_all(&src).unwrap();
    fs::create_dir_all(&root).unwrap();
    let stl = "solid safe\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 6 0 0\nvertex 0 6 4\nendloop\nendfacet\nendsolid safe\n";
    let p1 = src.join("keep-me.stl");
    let p2 = src.join("keep-me-2.stl");
    fs::write(&p1, stl).unwrap();
    fs::write(&p2, stl).unwrap();

    let m = create(&root, "s1", &plan("Protected"), &|_| false).unwrap();
    let m = add_files(&root, &m, "dev1", &[p1.clone(), p2.clone()], "part", "", true).unwrap();

    // Rename on a linked file is refused.
    let ren_err = files::edit(
        &root,
        &m,
        "source/keep-me.stl",
        &files::FileEdit { rename: Some("renamed".into()), ..Default::default() },
    )
    .unwrap_err();
    assert!(ren_err.contains("linked"), "{ren_err}");
    assert_eq!(fs::read_to_string(&p1).unwrap(), stl);

    // Delete on a linked file removes only the entry; original stays byte-identical.
    let m = files::delete(&root, &m, "dev1", "source/keep-me.stl").unwrap();
    assert!(!m.files.iter().any(|f| f.path == "source/keep-me.stl"));
    assert_eq!(fs::read_to_string(&p1).unwrap(), stl);

    // Trash model (Part 1) and purge leave remaining linked original byte-identical.
    let manifest = model_trash::trash_model(&root, &m, "dev1", "2026-12-31T12:00:00Z").unwrap();
    model_trash::purge(&root, &manifest.id).unwrap();
    assert_eq!(fs::read_to_string(&p2).unwrap(), stl);

    // Symlinks and directories rejected for linking.
    #[cfg(unix)]
    {
        let sym_file = src.join("link.stl");
        std::os::unix::fs::symlink(&p2, &sym_file).unwrap();
        assert!(!inspect(&sym_file).unwrap().can_link);
        let mut lp = plan("Sym");
        lp.link = true;
        assert!(ingest(&sym_file, &root, "s1", &lp, &|_| false, "dev1").is_err());
        let m2 = create(&root, "s1", &plan("M2"), &|_| false).unwrap();
        assert!(add_files(&root, &m2, "dev1", &[sym_file.clone()], "part", "", true).is_err());
        assert!(add_files(&root, &m2, "dev1", &[src.clone()], "part", "", true).is_err());

        let sym_dir = tmp.path().join("sym-dir");
        std::os::unix::fs::symlink(&src, &sym_dir).unwrap();
        assert!(!inspect(&sym_dir).unwrap().can_link);
        assert!(ingest(&sym_dir, &root, "s1", &lp, &|_| false, "dev1").is_err());
    }
}

#[test]
fn copying_linked_files_in_is_all_or_nothing() {
    let tmp = tempfile::tempdir().unwrap();
    let (src, root) = (tmp.path().join("originals"), tmp.path().join("store"));
    fs::create_dir_all(&src).unwrap();
    fs::create_dir_all(&root).unwrap();
    for n in ["a", "b"] {
        fs::write(src.join(format!("{n}.stl")), format!("solid {n}\nendsolid {n}\n")).unwrap();
    }
    let m = create(&root, "s1", &plan("Pair"), &|_| false).unwrap();
    let m = add_files(&root, &m, "dev1", &[src.join("a.stl"), src.join("b.stl")], "part", "", true).unwrap();
    let dir = root.join(&m.folder).join("source");
    // Something is in the way of the second one: nothing stays behind, and it isn't written over.
    fs::create_dir_all(&dir).unwrap();
    fs::write(dir.join("b.stl"), b"other").unwrap();
    assert!(copy_in_all_files(&root, &m, "dev1").is_err());
    assert!(!dir.join("a.stl").exists());
    assert_eq!(fs::read(dir.join("b.stl")).unwrap(), b"other");
    fs::remove_file(dir.join("b.stl")).unwrap();
    // What an interrupted copy left is never taken for the file, and doesn't block the next one.
    fs::write(dir.join(".a.stl.copying"), b"hal").unwrap();
    let again = refresh_files(&root, &m, "dev1").unwrap();
    assert_eq!(again.files.iter().filter(|f| f.is_linked()).count(), 2);
    let m = copy_in_all_files(&root, &again, "dev1").unwrap();
    assert!(m.files.iter().all(|f| !f.is_linked()));
    assert_eq!(fs::read(dir.join("a.stl")).unwrap(), fs::read(src.join("a.stl")).unwrap());
    assert!(!dir.join(".a.stl.copying").exists());
}
