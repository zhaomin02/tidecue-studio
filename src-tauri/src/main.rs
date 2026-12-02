#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod host;
mod windows;

use host::Host;
use serde_json::{json, Value};
use std::io::{Read, Write};
use tauri::{AppHandle, Manager, WebviewWindow, WindowEvent};
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
use tauri_plugin_opener::OpenerExt;

fn verify_window(window: &WebviewWindow) -> Result<(), String> {
    let url = window.url().map_err(|_| "窗口未就绪")?;
    let host = url.host_str().unwrap_or("");
    let local = (host == "tauri.localhost" && matches!(url.scheme(), "http" | "https"))
        || (url.scheme() == "tauri" && host == "localhost")
        || (cfg!(debug_assertions) && host == "127.0.0.1" && url.port() == Some(1420));
    if window.label() == "main" && local { Ok(()) } else { Err("此窗口没有本地管理权限".into()) }
}

#[tauri::command]
async fn studio(window: WebviewWindow, app: AppHandle, op: String, payload: Value) -> Result<Value, String> {
    verify_window(&window)?;
    if !host::COMMANDS.contains(&op.as_str()) || !payload.is_object() {
        return Err("不支持的本地操作".into());
    }
    tauri::async_runtime::spawn_blocking(move || app.state::<Host>().request(&op, payload))
        .await.map_err(|_| "本地操作被中断".to_string())?
}

#[tauri::command]
async fn native_file(window: WebviewWindow, app: AppHandle, kind: String, orientation: Option<String>, text: Option<String>) -> Result<Value, String> {
    verify_window(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let (selection, op) = match kind.as_str() {
            "import" => (app.dialog().file().add_filter("旧项目配置", &["json"]).blocking_pick_file(), "import_preview"),
            "background" => (app.dialog().file().add_filter("背景图片", &["png", "jpg", "jpeg", "webp"]).blocking_pick_file(), "background_import"),
            "diagnostics" => (app.dialog().file().set_file_name("TideCue-diagnostics.json").add_filter("脱敏诊断", &["json"]).blocking_save_file(), "export_diagnostics"),
            "advanced_python" => (app.dialog().file().add_filter("受信任的 Python 解释器", &["exe"]).blocking_pick_file(), "alternate_python"),
            "reset_python" => return app.state::<Host>().request("alternate_python", json!({})),
            "obs" => (app.dialog().file().set_file_name("TideCue-OBS.json").add_filter("OBS 场景集合", &["json"]).blocking_save_file(), "export_obs"),
            "live2d" => (app.dialog().file().blocking_pick_folder(), "import_avatar"),
            "open_copy" => (app.dialog().file().add_filter("文案文本", &["txt"]).blocking_pick_file(), "read_copy"),
            "save_copy" => (app.dialog().file().add_filter("文案文本", &["txt"]).set_file_name("潮汐文案.txt").blocking_save_file(), "write_copy"),
            "save_copy_audio" => (app.dialog().file().add_filter("WAV 音频", &["wav"]).set_file_name("潮汐文案.wav").blocking_save_file(), "copy_audio_save"),
            _ => return Err("不支持的文件操作".into()),
        };
        let Some(selection) = selection else { return Ok(Value::Null); };
        let path = selection.into_path().map_err(|_| "请选择本地文件或目录")?;
        app.state::<Host>().request(op, json!({"path": path, "orientation": orientation, "text": text}))
    }).await.map_err(|_| "文件操作被中断".to_string())?
}

#[tauri::command]
fn project_link(window: WebviewWindow, app: AppHandle, link: String) -> Result<(), String> {
    verify_window(&window)?;
    let url = match link.as_str() {
        "releases" => "https://github.com/Wangzhaomin123/tidecue-studio/releases",
        "obs" => "https://obsproject.com/",
        "webview2" => "https://developer.microsoft.com/microsoft-edge/webview2/",
        "ffmpeg" => "https://ffmpeg.org/download.html",
        _ => return Err("不支持的外部链接".into()),
    };
    app.opener().open_url(url, None::<&str>).map_err(|_| "无法打开默认浏览器".into())
}

fn show_main(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

fn vault_helper() -> Option<bool> {
    let mut args = std::env::args().skip(1);
    if args.next().as_deref() != Some("--vault") {
        return None;
    }
    let Some(action) = args.next() else { return Some(false); };
    let mut input = Vec::new();
    let ok = std::io::stdin().take(4 * 1024 * 1024 + 1).read_to_end(&mut input).is_ok() && input.len() <= 4 * 1024 * 1024;
    let success = ok && windows::vault(&action, &mut input).is_ok_and(|mut output| {
        let mut stream = std::io::stdout().lock();
        let written = stream.write_all(&output).and_then(|_| stream.flush()).is_ok();
        output.fill(0);
        written
    });
    input.fill(0);
    Some(success)
}

fn main() {
    if let Some(ok) = vault_helper() {
        std::process::exit(if ok { 0 } else { 1 });
    }
    let result = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| show_main(app)))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(Host::default())
        .invoke_handler(tauri::generate_handler![studio, native_file, project_link])
        .setup(|app| {
            let show = MenuItem::with_id(app, "show", "打开潮汐直播台", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "停止本地主播并退出…", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show, &quit])?;
            let mut tray = TrayIconBuilder::new().tooltip("潮汐直播台 · 关闭窗口后仍运行")
                .menu(&menu).show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id().as_ref() {
                    "show" => show_main(app),
                    "quit" => {
                        let app = app.clone();
                        app.dialog().message("只停止潮汐直播台启动的本地组件，不会关闭 OBS、弹幕监听或直播伴侣。")
                            .title("退出潮汐直播台？").buttons(MessageDialogButtons::OkCancel)
                            .show(move |confirmed| {
                                if confirmed {
                                    tauri::async_runtime::spawn_blocking(move || {
                                        app.state::<Host>().shutdown();
                                        app.exit(0);
                                    });
                                }
                            });
                    }
                    _ => (),
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                        show_main(tray.app_handle());
                    }
                });
            if let Some(icon) = app.default_window_icon() {
                tray = tray.icon(icon.clone());
            }
            tray.build(app)?;
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .run(tauri::generate_context!());
    if result.is_err() {
        windows::startup_error("无法打开潮汐直播台。若未安装 Microsoft Edge WebView2 Runtime，请从 https://developer.microsoft.com/microsoft-edge/webview2/ 安装后重试。");
    }
}
