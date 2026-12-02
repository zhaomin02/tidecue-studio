fn main() {
    println!("cargo:rerun-if-changed=icons/icon.ico");
    let manifest = tauri_build::AppManifest::new().commands(&["studio", "native_file", "project_link"]);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(manifest))
        .expect("failed to build desktop manifest");
}
