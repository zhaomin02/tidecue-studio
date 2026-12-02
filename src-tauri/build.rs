fn main() {
    let manifest = tauri_build::AppManifest::new().commands(&[
        "studio_snapshot",
        "save_settings",
        "audio_devices",
        "start_action",
        "stop_action",
        "prepare_stage",
        "stop_stage",
        "confirm_platform",
        "set_pause",
        "backup_config",
        "restore_config",
        "export_diagnostics",
    ]);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(manifest))
        .expect("Tauri build configuration");
}
