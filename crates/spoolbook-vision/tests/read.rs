#[test]
fn reads_an_ean13_from_a_png() {
    // A plain EAN-13 drawn for the test (Anycubic PLA Basic Cyan in the catalog).
    let r = spoolbook_vision::read_image(include_bytes!("ean13.png")).unwrap();
    assert!(r.codes.iter().any(|c| c.text == "6974662351838"), "{r:?}");
}
