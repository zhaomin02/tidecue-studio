use std::time::Duration;

use tauri::{
    App, AppHandle, Manager, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
    http::{Method, Request, Response, StatusCode},
    webview::{Color, PageLoadEvent},
};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use tokio::{
    sync::oneshot,
    time::{Instant, timeout, timeout_at},
};
use tokio_util::sync::CancellationToken;

pub const LABEL: &str = "startup";
pub const SCHEME: &str = "tidecue-startup";
const PROGRESS_URL: &str = "tidecue-startup://localhost/";
const PROGRESS_DELAY: Duration = Duration::from_millis(500);
const LOAD_TIMEOUT: Duration = Duration::from_secs(15);

fn progress_url(url: &Url) -> bool {
    matches!(
        url.as_str(),
        PROGRESS_URL | "http://tidecue-startup.localhost/"
    )
}

pub fn asset(label: &str, request: &Request<Vec<u8>>) -> Response<Vec<u8>> {
    if label != LABEL || request.method() != Method::GET || request.uri().path() != "/" {
        return Response::builder()
            .status(StatusCode::NOT_FOUND)
            .body(Vec::new())
            .expect("valid startup response");
    }
    Response::builder()
        .header("Content-Type", "text/html; charset=utf-8")
        .header("Cache-Control", "no-store")
        .header(
            "Content-Security-Policy",
            "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'",
        )
        .body(
            include_str!("startup.html")
                .replace("%MOON_TIDE%", include_str!("../../branding/moon-tide.svg"))
                .into_bytes(),
        )
        .expect("valid startup response")
}

pub fn activate(app: &AppHandle) {
    if let Some(window) = ["main", LABEL]
        .into_iter()
        .filter_map(|label| app.get_webview_window(label))
        .find(|window| window.is_visible().unwrap_or(false))
    {
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

fn show_progress(app: &AppHandle, complete: CancellationToken) -> tauri::Result<()> {
    if complete.is_cancelled() {
        return Ok(());
    }
    let during_load = complete.clone();
    let url = PROGRESS_URL.parse().expect("valid startup URL");
    let window = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::CustomProtocol(url))
        .title("潮汐直播台 · 正在启动")
        .inner_size(430.0, 176.0)
        .center()
        .resizable(false)
        .visible(false)
        .background_color(Color(26, 17, 36, 255))
        .on_navigation(progress_url)
        .on_page_load(move |window, payload| {
            if payload.event() == PageLoadEvent::Finished
                && progress_url(payload.url())
                && !during_load.is_cancelled()
            {
                let _ = window.show();
            }
        })
        .build()?;
    if complete.is_cancelled() {
        let _ = window.destroy();
    }
    Ok(())
}

async fn ask_retry(app: &AppHandle) -> bool {
    let text = if tauri::is_dev() {
        "工作台还没有加载完成。请检查 IDE 中的 Vite 运行日志，然后重试，或退出应用。"
    } else {
        "工作台还没有加载完成。可以重试；若反复出现，请检查 WebView2 Runtime，或完整解压、重装应用。"
    };
    let mut dialog = app
        .dialog()
        .message(text)
        .title("潮汐直播台 · 加载超时")
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom(
            "重试".into(),
            "退出".into(),
        ));
    if let Some(progress) = app.get_webview_window(LABEL)
        && progress.is_visible().unwrap_or(false)
    {
        dialog = dialog.parent(&progress);
    }
    let (send, receive) = oneshot::channel();
    dialog.show(move |retry| {
        let _ = send.send(retry);
    });
    receive.await.unwrap_or(false)
}

fn fail(app: &AppHandle) {
    let handle = app.clone();
    app.dialog()
        .message("无法显示工作台窗口。请关闭后重新打开潮汐直播台。")
        .title("潮汐直播台无法启动")
        .kind(MessageDialogKind::Error)
        .show(move |_| handle.exit(1));
}

async fn wait_for_workbench(
    main: WebviewWindow,
    ready: CancellationToken,
    complete: CancellationToken,
    started: Instant,
) {
    let app = main.app_handle();
    let mut deadline = started + LOAD_TIMEOUT;
    while timeout_at(deadline, ready.cancelled()).await.is_err() && !ready.is_cancelled() {
        if tauri::is_dev() {
            eprintln!("TideCue: timed out waiting for the workbench");
        }
        if !ask_retry(app).await {
            app.exit(0);
            return;
        }
        if !ready.is_cancelled() && main.reload().is_err() {
            fail(app);
            return;
        }
        deadline = Instant::now() + LOAD_TIMEOUT;
    }
    complete.cancel();
    if main.show().is_err() {
        fail(app);
        return;
    }
    if let Some(progress) = app.get_webview_window(LABEL) {
        let _ = progress.destroy();
    }
    let _ = main.set_focus();
    if tauri::is_dev() {
        eprintln!(
            "TideCue: workbench ready after {} ms",
            started.elapsed().as_millis()
        );
    }
}

pub fn launch(app: &App) -> tauri::Result<()> {
    let config = app
        .config()
        .app
        .windows
        .iter()
        .find(|window| window.label == "main")
        .ok_or(tauri::Error::WindowNotFound)?;
    let title = config.title.clone();
    let started = Instant::now();
    let ready = CancellationToken::new();
    let on_commit = ready.clone();
    let main = WebviewWindowBuilder::from_config(app, config)?
        .on_document_title_changed(move |_, document_title| {
            if document_title == title {
                on_commit.cancel();
            }
        })
        .build()?;
    let complete = CancellationToken::new();
    let progress_complete = complete.clone();
    let handle = app.handle().clone();
    tauri::async_runtime::spawn(async move {
        if timeout(PROGRESS_DELAY, progress_complete.cancelled())
            .await
            .is_err()
        {
            let _ = tauri::async_runtime::spawn_blocking(move || {
                show_progress(&handle, progress_complete)
            })
            .await;
        }
    });
    tauri::async_runtime::spawn(wait_for_workbench(main, ready, complete, started));
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn startup_page_is_embedded_and_only_served_to_the_loading_window() {
        let request = Request::new(Vec::new());
        let loading = asset(LABEL, &request);
        assert_eq!(loading.status(), StatusCode::OK);
        let body = std::str::from_utf8(loading.body()).unwrap();
        assert!(body.contains("<svg"));
        assert!(body.contains("正在加载工作台"));
        assert_eq!(asset("main", &request).status(), StatusCode::NOT_FOUND);
        let wrong_path = Request::builder().uri("/other").body(Vec::new()).unwrap();
        assert_eq!(asset(LABEL, &wrong_path).status(), StatusCode::NOT_FOUND);
        let post = Request::builder()
            .method(Method::POST)
            .body(Vec::new())
            .unwrap();
        assert_eq!(asset(LABEL, &post).status(), StatusCode::NOT_FOUND);
        assert!(progress_url(&PROGRESS_URL.parse().unwrap()));
        assert!(!progress_url(&"http://127.0.0.1:1420/".parse().unwrap()));
    }
}
