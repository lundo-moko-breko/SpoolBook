fn main() {
    // tauri-codegen only embeds Info.plist into the Mach-O binary when `dev` is
    // true (`!tauri_build::is_dev()` is false, i.e., without `tauri/custom-protocol`).
    // Production `tauri build` binaries enable `tauri/custom-protocol`, which skips
    // `embed_info_plist!`, leaving the release executable with no `__TEXT,__info_plist`
    // section. Embed `Info.plist` on macOS non-dev builds so macOS attributes Local
    // Network access to SpoolBook rather than a bare `spoolbook-app` binary.
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") && !tauri_build::is_dev() {
        let plist = std::path::PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").unwrap()).join("Info.plist");
        println!("cargo:rerun-if-changed={}", plist.display());
        println!(
            "cargo:rustc-link-arg-bin=spoolbook-app=-Wl,-sectcreate,__TEXT,__info_plist,{}",
            plist.display()
        );
    }
    tauri_build::build()
}
