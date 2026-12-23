fn main() {
    println!("cargo:rerun-if-changed=macos/Info.plist");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        let manifest_dir = std::env::var("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR");
        let plist = std::path::PathBuf::from(manifest_dir).join("macos/Info.plist");
        println!(
            "cargo:rustc-link-arg-bin=spoolbook=-Wl,-sectcreate,__TEXT,__info_plist,{}",
            plist.display()
        );
    }
}
