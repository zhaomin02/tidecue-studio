use std::{
    net::{Ipv4Addr, SocketAddrV4},
    sync::{Arc, Mutex},
};

use axum::{
    Json, Router,
    body::Bytes,
    extract::{Path, State},
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
    routing::get,
};
use serde::Serialize;
use tauri::AppHandle;
use tokio::task::JoinHandle;
use tokio_util::sync::CancellationToken;

use crate::settings::{Result, Scene};

#[derive(Clone, Default, Serialize)]
pub struct Frame {
    pub scene: Scene,
    pub subtitle: String,
    pub mouth: f32,
}

#[derive(Clone)]
struct Output {
    host: String,
    token: String,
    stopped: CancellationToken,
    frame: Arc<Mutex<Frame>>,
    avatar: Option<Bytes>,
    asset: Arc<dyn Fn(&str) -> Option<(Vec<u8>, String)> + Send + Sync>,
}

pub struct Running {
    pub url: String,
    server: JoinHandle<()>,
    stopped: CancellationToken,
}

impl Drop for Running {
    fn drop(&mut self) {
        self.stopped.cancel();
    }
}

impl Running {
    pub async fn stop(mut self) {
        self.stopped.cancel();
        if tokio::time::timeout(std::time::Duration::from_secs(1), &mut self.server)
            .await
            .is_err()
        {
            self.server.abort();
            let _ = (&mut self.server).await;
        }
    }
}

impl Output {
    fn accepts(&self, token: &str, headers: &HeaderMap) -> bool {
        !self.stopped.is_cancelled()
            && headers
                .get(header::HOST)
                .and_then(|value| value.to_str().ok())
                .is_some_and(|host| host == self.host)
            && token == self.token
    }
}

fn secure(response: impl IntoResponse) -> Response {
    let mut response = response.into_response();
    let headers = response.headers_mut();
    headers.insert(header::CACHE_CONTROL, "no-store".parse().unwrap());
    headers.insert(header::X_CONTENT_TYPE_OPTIONS, "nosniff".parse().unwrap());
    headers.insert(header::REFERRER_POLICY, "no-referrer".parse().unwrap());
    headers.insert(header::CONTENT_SECURITY_POLICY, "default-src 'none'; script-src 'self'; worker-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'".parse().unwrap());
    response
}

fn asset(state: &Output, resource: &str) -> Response {
    if let Some((bytes, mime)) = (state.asset)(resource) {
        secure(([(header::CONTENT_TYPE, mime)], bytes))
    } else {
        secure(StatusCode::NOT_FOUND)
    }
}

async fn html(
    State(state): State<Output>,
    Path(token): Path<String>,
    headers: HeaderMap,
) -> Response {
    if !state.accepts(&token, &headers) {
        return secure(StatusCode::NOT_FOUND);
    }
    asset(&state, "stage.html")
}

async fn resource(
    State(state): State<Output>,
    Path((token, file)): Path<(String, String)>,
    headers: HeaderMap,
) -> Response {
    if !state.accepts(&token, &headers) || !allowed_asset(&file) {
        return secure(StatusCode::NOT_FOUND);
    }
    let mut response = asset(&state, &format!("assets/{file}"));
    if file.starts_with("avatar-worker-") && file.ends_with(".js") {
        response.headers_mut().insert(
            header::CONTENT_SECURITY_POLICY,
            "default-src 'none'; script-src blob: 'wasm-unsafe-eval'; connect-src 'none'"
                .parse()
                .unwrap(),
        );
    }
    response
}

async fn avatar_asset(
    State(state): State<Output>,
    Path(token): Path<String>,
    headers: HeaderMap,
) -> Response {
    if state.accepts(&token, &headers)
        && let Some(payload) = state.avatar
    {
        return secure((
            [(header::CONTENT_TYPE, "application/octet-stream")],
            payload,
        ));
    }
    secure(StatusCode::NOT_FOUND)
}

fn allowed_asset(file: &str) -> bool {
    !file.starts_with('.')
        && file.len() < 120
        && file
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-' | b'.'))
        && matches!(
            file.rsplit_once('.').map(|(_, extension)| extension),
            Some("js" | "css" | "svg" | "woff2")
        )
}

async fn frame(
    State(state): State<Output>,
    Path(token): Path<String>,
    headers: HeaderMap,
) -> Response {
    if !state.accepts(&token, &headers) {
        return secure(StatusCode::NOT_FOUND);
    }
    secure(Json(state.frame.lock().expect("stage frame").clone()))
}

pub async fn start(
    app: &AppHandle,
    port: u16,
    token: String,
    frame: Arc<Mutex<Frame>>,
    avatar: Option<Vec<u8>>,
) -> Result<Running> {
    let handle = app.clone();
    let assets = Arc::new(move |path: &str| {
        let asset = handle.asset_resolver().get(path.to_string())?;
        Some((asset.bytes, asset.mime_type))
    });
    serve(port, token, frame, assets, avatar.map(Bytes::from)).await
}

async fn serve(
    port: u16,
    token: String,
    frame: Arc<Mutex<Frame>>,
    assets: Arc<dyn Fn(&str) -> Option<(Vec<u8>, String)> + Send + Sync>,
    avatar: Option<Bytes>,
) -> Result<Running> {
    if assets("stage.html").is_none() {
        return Err("找不到舞台构建资源；开发模式请先运行 npm run build。".into());
    }
    let listener = tokio::net::TcpListener::bind(SocketAddrV4::new(Ipv4Addr::LOCALHOST, port))
        .await
        .map_err(|error| {
            if error.kind() == std::io::ErrorKind::AddrInUse {
                format!("舞台端口 {port} 被占用。请关闭占用程序，或在舞台设置中手动选另一端口。")
            } else {
                format!("不能使用本机舞台端口 {port}；请检查系统设置。")
            }
        })?;
    let host = format!(
        "127.0.0.1:{}",
        listener
            .local_addr()
            .map_err(|_| "无法读取舞台地址。")?
            .port()
    );
    let url = format!("http://{host}/program/{token}/");
    let stopped = CancellationToken::new();
    let state = Output {
        host,
        token,
        stopped: stopped.clone(),
        frame,
        avatar,
        asset: assets,
    };
    let router = Router::new()
        .route("/program/{token}/", get(html))
        .route("/program/{token}/frame", get(frame_handler))
        .route("/program/{token}/avatar", get(avatar_asset))
        .route("/program/{token}/assets/{file}", get(resource))
        .with_state(state);
    let shutdown = stopped.clone();
    let server = tokio::spawn(async move {
        let _ = axum::serve(listener, router)
            .with_graceful_shutdown(shutdown.cancelled_owned())
            .await;
    });
    Ok(Running {
        url,
        server,
        stopped,
    })
}

async fn frame_handler(state: State<Output>, path: Path<String>, headers: HeaderMap) -> Response {
    frame(state, path, headers).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn program_is_tokened_read_only_and_releases_its_port() {
        let program = Arc::new(Mutex::new(Frame::default()));
        let assets = Arc::new(|path: &str| {
            (path == "stage.html").then(|| (b"offline stage".to_vec(), "text/html".into()))
        });
        let stage = serve(
            0,
            "test-token".into(),
            program.clone(),
            assets.clone(),
            Some(Bytes::from_static(b"local avatar asset")),
        )
        .await
        .unwrap();
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let port = url::Url::parse(&stage.url).unwrap().port().unwrap();
        assert!(
            serve(port, "other".into(), program.clone(), assets.clone(), None)
                .await
                .is_err()
        );
        let url = stage.url.clone();
        let avatar = format!("{url}avatar");
        assert_eq!(
            client
                .get(&avatar)
                .send()
                .await
                .unwrap()
                .bytes()
                .await
                .unwrap(),
            b"local avatar asset"[..]
        );
        for request in [
            client.get(avatar.replace("test-token", "invalid")),
            client
                .get(&avatar)
                .header(header::HOST, "untrusted.example"),
        ] {
            assert_eq!(
                request.send().await.unwrap().status(),
                StatusCode::NOT_FOUND
            );
        }
        assert_eq!(
            client.post(&avatar).send().await.unwrap().status(),
            StatusCode::METHOD_NOT_ALLOWED
        );
        assert_eq!(
            client.get(&url).send().await.unwrap().text().await.unwrap(),
            "offline stage"
        );
        assert_eq!(
            client
                .get(format!("{url}frame"))
                .send()
                .await
                .unwrap()
                .status(),
            StatusCode::OK
        );
        assert_eq!(
            client
                .post(format!("{url}frame"))
                .send()
                .await
                .unwrap()
                .status(),
            StatusCode::METHOD_NOT_ALLOWED
        );
        assert_eq!(
            client
                .get(url.replace("test-token", "invalid"))
                .send()
                .await
                .unwrap()
                .status(),
            StatusCode::NOT_FOUND
        );
        assert_eq!(
            client
                .get(&url)
                .header(header::HOST, "untrusted.example")
                .send()
                .await
                .unwrap()
                .status(),
            StatusCode::NOT_FOUND
        );
        assert_eq!(
            client
                .get(format!("{url}assets/%2e%2e%2fsettings.json"))
                .send()
                .await
                .unwrap()
                .status(),
            StatusCode::NOT_FOUND
        );
        stage.stop().await;
        assert!(client.get(&url).send().await.is_err());
        assert!(
            serve(port, "test-token".into(), program, assets, None)
                .await
                .is_ok()
        );
    }
}
