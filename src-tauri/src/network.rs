use std::{net::SocketAddr, time::Duration};

use reqwest::{Client, Response, redirect::Policy};
use url::{Host, Url};

use crate::{
    profiles::{LanguageProfile, VoiceConfig, is_loopback},
    providers::{self, CosyStream, MAX_AUDIO_BYTES},
    settings::{
        DEFAULT_PROXY, LANGUAGE_PROXY, Network, ProxyRule, Result, Secrets, Settings, VOICE_PROXY,
        validate_proxy,
    },
};

#[derive(Clone, Copy)]
pub enum Service {
    Language,
    Voice,
}

impl Service {
    fn label(self) -> &'static str {
        match self {
            Self::Language => "语言模型",
            Self::Voice => "语音模型",
        }
    }
}

fn parse_proxy(address: &str) -> Result<Url> {
    let address = address.trim();
    let address = if address.contains("://") {
        address.to_string()
    } else {
        format!("http://{address}")
    };
    let address = address
        .strip_prefix("socks5://")
        .map(|rest| format!("socks5h://{rest}"))
        .unwrap_or(address);
    let proxy = Url::parse(&address).map_err(|_| "代理地址格式无效。")?;
    if !matches!(proxy.scheme(), "http" | "https" | "socks5h")
        || proxy.host().is_none()
        || proxy.port_or_known_default().unwrap_or(0) == 0
        || !proxy.username().is_empty()
        || proxy.password().is_some()
        || !matches!(proxy.path(), "" | "/")
        || proxy.query().is_some()
        || proxy.fragment().is_some()
    {
        return Err("代理地址须为 HTTP 或 SOCKS5 主机和端口；凭据请另填。".into());
    }
    Ok(proxy)
}

pub fn manual_address(address: &str) -> Result<Url> {
    let proxy = parse_proxy(address)?;
    if !match proxy.host() {
        Some(Host::Ipv4(address)) => address.is_loopback(),
        Some(Host::Ipv6(address)) => address.is_loopback(),
        Some(Host::Domain(address)) => {
            address.eq_ignore_ascii_case("localhost")
                || address
                    .parse::<std::net::IpAddr>()
                    .is_ok_and(|address| address.is_loopback())
        }
        None => false,
    } {
        return Err("指定代理只接受本机地址，例如 127.0.0.1:7890。".into());
    }
    Ok(proxy)
}

pub fn effective(network: &Network, service: Service) -> (&ProxyRule, &'static str) {
    let (rule, field) = match service {
        Service::Language => (&network.language, LANGUAGE_PROXY),
        Service::Voice => (&network.voice, VOICE_PROXY),
    };
    rule.as_ref()
        .map(|rule| (rule, field))
        .unwrap_or((&network.default, DEFAULT_PROXY))
}

fn wildcard_matches(pattern: &str, host: &str) -> bool {
    let pattern = pattern.as_bytes();
    let host = host.as_bytes();
    let (mut pattern_index, mut host_index, mut checkpoint, mut star) = (0, 0, 0, None);
    while host_index < host.len() {
        if pattern
            .get(pattern_index)
            .is_some_and(|byte| byte.eq_ignore_ascii_case(&host[host_index]) || *byte == b'?')
        {
            pattern_index += 1;
            host_index += 1;
        } else if pattern.get(pattern_index) == Some(&b'*') {
            star = Some(pattern_index);
            pattern_index += 1;
            checkpoint = host_index;
        } else if let Some(star) = star {
            checkpoint += 1;
            host_index = checkpoint;
            pattern_index = star + 1;
        } else {
            return false;
        }
    }
    pattern[pattern_index..].iter().all(|byte| *byte == b'*')
}

fn windows_bypasses(bypass: &str, target: &Url) -> bool {
    let host = target.host_str().unwrap_or_default();
    let authority = format!("{host}:{}", target.port_or_known_default().unwrap_or(443));
    bypass
        .split(|char: char| char == ';' || char == ',' || char.is_ascii_whitespace())
        .any(|pattern| {
            if pattern.eq_ignore_ascii_case("<local>") {
                return !host.contains('.') && !host.contains(':');
            }
            let pattern = if let Some((scheme, rest)) = pattern.split_once("://") {
                if !scheme.eq_ignore_ascii_case(target.scheme()) {
                    return false;
                }
                rest
            } else {
                pattern
            };
            wildcard_matches(pattern, host) || wildcard_matches(pattern, &authority)
        })
}

fn windows_named(addresses: &str, bypass: &str, target: &Url) -> Result<Option<Url>> {
    if addresses.trim().is_empty() || windows_bypasses(bypass, target) {
        return Ok(None);
    }
    let addresses = addresses
        .split(';')
        .map(str::trim)
        .filter(|address| !address.is_empty());
    for address in addresses {
        if let Some((scheme, value)) = address.split_once('=') {
            if scheme.trim().eq_ignore_ascii_case(target.scheme()) {
                return parse_proxy(value).map(Some);
            }
            continue;
        }
        if address.eq_ignore_ascii_case("DIRECT") {
            return Ok(None);
        }
        if let Some((kind, value)) = address.split_once(char::is_whitespace) {
            let value = value.trim();
            if !value.contains(char::is_whitespace) {
                match kind.to_ascii_uppercase().as_str() {
                    "PROXY" | "HTTP" => return parse_proxy(value).map(Some),
                    "HTTPS" => return parse_proxy(&format!("https://{value}")).map(Some),
                    "SOCKS5" => return parse_proxy(&format!("socks5h://{value}")).map(Some),
                    _ => {}
                }
            }
        }
        let first = address.split_ascii_whitespace().next().unwrap_or_default();
        return parse_proxy(first).map(Some);
    }
    Ok(None)
}

#[cfg(windows)]
fn system_proxy(target: &Url) -> Result<Option<Url>> {
    use std::{ffi::c_void, ptr, slice};
    use windows_sys::Win32::{
        Foundation::{ERROR_FILE_NOT_FOUND, GetLastError, GlobalFree},
        Networking::WinHttp::*,
    };

    struct WinHttp(*mut c_void);
    impl Drop for WinHttp {
        fn drop(&mut self) {
            unsafe {
                WinHttpCloseHandle(self.0);
            }
        }
    }

    fn take_wide(pointer: *mut u16) -> String {
        if pointer.is_null() {
            return String::new();
        }
        unsafe {
            let mut length = 0;
            while *pointer.add(length) != 0 {
                length += 1;
            }
            let result = String::from_utf16_lossy(slice::from_raw_parts(pointer, length));
            GlobalFree(pointer.cast());
            result
        }
    }

    let mut config = WINHTTP_CURRENT_USER_IE_PROXY_CONFIG::default();
    if unsafe { WinHttpGetIEProxyConfigForCurrentUser(&mut config) } == 0 {
        if unsafe { GetLastError() } == ERROR_FILE_NOT_FOUND {
            return Ok(None);
        }
        return Err("无法读取 Windows 当前用户的代理设置。".into());
    }
    let script = take_wide(config.lpszAutoConfigUrl);
    let addresses = take_wide(config.lpszProxy);
    let bypass = take_wide(config.lpszProxyBypass);
    if !script.is_empty() || config.fAutoDetect != 0 {
        let handle = WinHttp(unsafe {
            WinHttpOpen(
                ptr::null(),
                WINHTTP_ACCESS_TYPE_NO_PROXY,
                ptr::null(),
                ptr::null(),
                0,
            )
        });
        if handle.0.is_null() {
            return Err("Windows 自动代理不可用。".into());
        }
        unsafe {
            WinHttpSetTimeouts(handle.0, 2500, 2500, 3000, 3000);
        }
        let script_url: Vec<u16> = script.encode_utf16().chain([0]).collect();
        let target_wide: Vec<u16> = target.as_str().encode_utf16().chain([0]).collect();
        let mut options = WINHTTP_AUTOPROXY_OPTIONS {
            dwFlags: if script.is_empty() {
                WINHTTP_AUTOPROXY_AUTO_DETECT
            } else {
                WINHTTP_AUTOPROXY_CONFIG_URL
            },
            dwAutoDetectFlags: if script.is_empty() {
                WINHTTP_AUTO_DETECT_TYPE_DHCP | WINHTTP_AUTO_DETECT_TYPE_DNS_A
            } else {
                0
            },
            lpszAutoConfigUrl: if script.is_empty() {
                ptr::null()
            } else {
                script_url.as_ptr()
            },
            ..Default::default()
        };
        let mut output = WINHTTP_PROXY_INFO::default();
        if unsafe {
            WinHttpGetProxyForUrl(handle.0, target_wide.as_ptr(), &mut options, &mut output)
        } != 0
        {
            let proxy = take_wide(output.lpszProxy);
            let bypass = take_wide(output.lpszProxyBypass);
            return match output.dwAccessType {
                WINHTTP_ACCESS_TYPE_NO_PROXY => Ok(None),
                WINHTTP_ACCESS_TYPE_NAMED_PROXY if !proxy.is_empty() => {
                    windows_named(&proxy, &bypass, target)
                }
                _ => Err("Windows 未返回可用的自动代理路由。".into()),
            };
        }
        let error = unsafe { GetLastError() };
        if !script.is_empty() || error != ERROR_WINHTTP_AUTODETECTION_FAILED {
            return Err(format!(
                "Windows 自动代理解析失败（{error}）。请检查系统代理或在潮汐指定本机代理。"
            ));
        }
    }
    windows_named(&addresses, &bypass, target)
}

#[cfg(not(windows))]
fn system_proxy(_: &Url) -> Result<Option<Url>> {
    Err("系统代理解析只支持 Windows。".into())
}

async fn client(
    network: &Network,
    secrets: &Secrets,
    service: Service,
    target: &Url,
) -> Result<(Client, bool)> {
    let (rule, field) = effective(network, service);
    validate_route(target, rule)?;
    let proxy_target = target.clone();
    let route = match rule {
        ProxyRule::Direct => None,
        ProxyRule::System => tokio::time::timeout(
            Duration::from_secs(10),
            tokio::task::spawn_blocking(move || system_proxy(&proxy_target)),
        )
        .await
        .map_err(|_| "Windows 自动代理解析超时；可以改用指定本机代理。")?
        .map_err(|_| "Windows 代理解析未完成。")??,
        ProxyRule::Manual { address, username } => {
            let mut proxy = manual_address(address)?;
            if !username.is_empty() {
                proxy
                    .set_username(username)
                    .map_err(|_| "代理用户名无效。")?;
                if let Some(password) = secrets.get(field) {
                    proxy
                        .set_password(Some(password))
                        .map_err(|_| "代理密码无效。")?;
                }
            }
            Some(proxy)
        }
    };
    let proxied = route.is_some();
    Ok((build_client(route, target.scheme() == "http")?, proxied))
}

fn validate_route(target: &Url, rule: &ProxyRule) -> Result<()> {
    if target.scheme() == "http" && !(is_loopback(target) && *rule == ProxyRule::Direct) {
        return Err("本机 HTTP 模型要求在「模型网络」为对应模型选择「不加应用代理」。".into());
    }
    validate_proxy(rule)
}

fn build_client(route: Option<Url>, local_http: bool) -> Result<Client> {
    let mut builder = Client::builder()
        .no_proxy()
        .https_only(!local_http)
        .redirect(Policy::none())
        .retry(reqwest::retry::never())
        .connect_timeout(Duration::from_secs(8))
        .read_timeout(Duration::from_secs(18))
        .timeout(Duration::from_secs(40));
    if local_http {
        let loopback = [
            SocketAddr::from(([127, 0, 0, 1], 0)),
            SocketAddr::from((std::net::Ipv6Addr::LOCALHOST, 0)),
        ];
        builder = builder.resolve_to_addrs("localhost", &loopback);
    }
    if let Some(route) = route {
        builder = builder.proxy(reqwest::Proxy::all(route).map_err(|_| "代理格式不受支持。")?);
    }
    builder
        .build()
        .map_err(|_| "无法创建安全的网络连接。".into())
}

fn transport_error(error: reqwest::Error, service: Service, proxied: bool) -> String {
    let label = service.label();
    if error.is_timeout() {
        return format!(
            "{label}请求超时；请检查{}。",
            if proxied {
                "代理和服务状态"
            } else {
                "网络和服务状态"
            }
        );
    }
    if error.is_connect() && proxied {
        return format!(
            "{label}无法通过指定路由连接；请检查代理是否可用及是否需要验证。未尝试直连。"
        );
    }
    format!("{label}网络连接失败；请检查网络、代理或 TLS。")
}

fn check_response(response: &Response, service: Service) -> Result<()> {
    let label = service.label();
    match response.status().as_u16() {
        200..=299 => Ok(()),
        401 | 403 => Err(format!("{label}凭据无效或权限不足。")),
        402 => Err(format!("{label}额度不足。")),
        404 => Err(format!(
            "{label}服务未找到（HTTP 404）；请检查 API 基础地址、协议及模型。"
        )),
        407 => Err(format!("{label}的代理需要验证，请检查代理用户名和密码。")),
        429 => Err(format!("{label}请求达到服务限额，请稍后手动重试。")),
        status => Err(format!("{label}服务拒绝请求（HTTP {status}）。")),
    }
}

async fn response_bytes(
    mut response: Response,
    maximum: usize,
    service: Service,
    proxied: bool,
) -> Result<Vec<u8>> {
    check_response(&response, service)?;
    let label = service.label();
    let mut output = Vec::new();
    if response
        .content_length()
        .is_some_and(|length| length > maximum as u64)
    {
        return Err(format!("{label}返回的数据超出限制。"));
    }
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|error| transport_error(error, service, proxied))?
    {
        if output.len() + chunk.len() > maximum {
            return Err(format!("{label}返回的数据超出限制。"));
        }
        output.extend_from_slice(&chunk);
    }
    Ok(output)
}

pub fn language_target<'scope>(
    settings: &Settings,
    secrets: &'scope Secrets,
) -> Result<(Url, Option<&'scope str>)> {
    let profile = settings.language()?;
    settings.validate_persona()?;
    if profile.config.model().is_empty() {
        return Err("请填写当前语言配置档的模型 ID。".into());
    }
    let target = profile.config.endpoint()?;
    let key = language_key(&settings.network, secrets, profile, &target)?;
    Ok((target, key))
}

fn language_key<'scope>(
    network: &Network,
    secrets: &'scope Secrets,
    profile: &LanguageProfile,
    target: &Url,
) -> Result<Option<&'scope str>> {
    validate_route(target, effective(network, Service::Language).0)?;
    let key = secrets.get(&profile.key_field());
    if key.is_none() && !is_loopback(target) {
        return Err("请填写当前语言配置档的 API 密钥。".into());
    }
    Ok(key)
}

pub fn voice_target<'scope>(
    settings: &Settings,
    secrets: &'scope Secrets,
) -> Result<(Url, &'scope str)> {
    let profile = settings.voice()?;
    settings.validate_device()?;
    if profile.config.model().is_empty() {
        return Err("请先选择语音模型。".into());
    }
    let target = profile.config.endpoint()?;
    validate_route(&target, effective(&settings.network, Service::Voice).0)?;
    if profile.config.voice_id().is_empty() {
        return Err("请填写当前语音配置档有权使用的音色 ID。".into());
    }
    let key = secrets
        .get(&profile.key_field())
        .ok_or("请填写当前语音配置档的 API 密钥。")?;
    Ok((target, key))
}

pub async fn list_language_models(settings: &Settings, secrets: &Secrets) -> Result<Vec<String>> {
    let service = Service::Language;
    let profile = settings.language()?;
    let target = profile.config.model_list_endpoint()?;
    let key = language_key(&settings.network, secrets, profile, &target)?;
    let (client, proxied) = client(&settings.network, secrets, service, &target).await?;
    let request = client.get(target).header("Accept", "application/json");
    let request = match key {
        Some(key) => request.bearer_auth(key),
        None => request,
    };
    let response = request
        .send()
        .await
        .map_err(|error| transport_error(error, service, proxied))?;
    if matches!(response.status().as_u16(), 404 | 405 | 501) {
        return Err("服务未提供模型列表，请检查 Base URL 或手动填写模型 ID。".into());
    }
    let bytes = response_bytes(response, 2 * 1024 * 1024, service, proxied).await?;
    let (_, proxy_field) = effective(&settings.network, service);
    providers::model_ids(&bytes, [key, secrets.get(proxy_field)])
}

pub async fn reply(settings: &Settings, secrets: &Secrets, text: &str) -> Result<String> {
    let service = Service::Language;
    let (target, key) = language_target(settings, secrets)?;
    let profile = settings.language()?;
    let (client, proxied) = client(&settings.network, secrets, service, &target).await?;
    let response = providers::language_request(
        &client,
        target,
        &profile.config,
        key,
        &settings.persona,
        text,
    )?
    .send()
    .await
    .map_err(|error| transport_error(error, service, proxied))?;
    let bytes = response_bytes(response, 1_048_576, service, proxied).await?;
    providers::language_reply(&profile.config, &bytes, key)
}

pub async fn synthesize(settings: &Settings, secrets: &Secrets, text: &str) -> Result<Vec<u8>> {
    let service = Service::Voice;
    let (target, key) = voice_target(settings, secrets)?;
    let profile = settings.voice()?;
    let (client, proxied) = client(&settings.network, secrets, service, &target).await?;
    let mut response = providers::voice_request(&client, target, &profile.config, key, text)
        .send()
        .await
        .map_err(|error| transport_error(error, service, proxied))?;
    if matches!(&profile.config, VoiceConfig::FishAudio { .. }) {
        return response_bytes(response, MAX_AUDIO_BYTES, service, proxied).await;
    }
    check_response(&response, service)?;
    if !response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .is_some_and(|value| {
            value
                .split(';')
                .next()
                .is_some_and(|value| value.trim().eq_ignore_ascii_case("text/event-stream"))
        })
    {
        return Err("百炼 CosyVoice 未返回合成事件，请检查北京业务空间和 API 密钥。".into());
    }
    let mut stream = CosyStream::default();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|error| transport_error(error, service, proxied))?
    {
        if stream.feed(&chunk)? {
            break;
        }
    }
    stream.finish()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::profiles::{
        AnthropicAuth, AnthropicVersion, ChatConnection, FISH_URL, LanguageConfig,
    };
    use crate::settings::SecretUpdate;
    use axum::{
        Json, Router,
        body::Bytes,
        extract::OriginalUri,
        http::{HeaderMap, StatusCode, header},
        routing::{get, post},
    };
    use serde_json::{Value, json};
    const LANGUAGE_URL: &str = "https://api.deepseek.com/chat/completions";
    use tokio::{
        io::{AsyncReadExt, AsyncWriteExt},
        net::TcpListener,
    };

    #[tokio::test]
    async fn all_language_protocols_send_the_expected_wire_format() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base_url = format!(
            "http://localhost:{}/tenant/v1",
            listener.local_addr().unwrap().port()
        );
        let app = Router::new().route("/tenant/v1/{*endpoint}", post(async |OriginalUri(uri): OriginalUri, headers: HeaderMap, Json(payload): Json<Value>| {
            assert_eq!(payload["stream"], false);
            let body = match uri.path() {
                "/tenant/v1/chat/completions" => {
                    assert_eq!(payload["messages"][0]["content"], "测试人设");
                    assert_eq!(payload["messages"][1]["content"], "测试输入");
                    if payload["model"] == "fixture-compatible" {
                        assert!(!headers.contains_key("authorization"));
                        assert_eq!(payload["messages"][0]["role"], "system");
                        assert_eq!(payload["max_tokens"], 256);
                        assert!(payload.get("max_completion_tokens").is_none());
                    } else if payload["model"] == "glm-5.3" {
                        assert_eq!(headers["authorization"], "Bearer fixture-key");
                        assert_eq!(payload["messages"][0]["role"], "system");
                        assert_eq!(payload["reasoning_effort"], "low");
                        assert!(payload.get("thinking").is_none());
                    } else {
                        assert_eq!(headers["authorization"], "Bearer fixture-key");
                        assert_eq!(payload["messages"][0]["role"], "developer");
                        assert_eq!(payload["max_completion_tokens"], 1024);
                        assert_eq!(payload["store"], false);
                    }
                    json!({ "choices": [{ "message": { "content": "Chat 回复" } }] })
                }
                "/tenant/v1/responses" => {
                    assert_eq!(headers["authorization"], "Bearer fixture-key");
                    assert_eq!(payload["instructions"], "测试人设");
                    assert_eq!(payload["input"], "测试输入");
                    assert_eq!(payload["store"], false);
                    assert!(payload.get("messages").is_none());
                    json!({ "status": "completed", "output": [{ "type": "message", "role": "assistant", "content": [{ "type": "output_text", "text": "Responses 回复" }] }] })
                }
                "/tenant/v1/messages" => {
                    if payload["model"] == "fixture-legacy" {
                        assert_eq!(headers["anthropic-version"], "2023-06-01");
                        assert_eq!(headers["x-api-key"], "fixture-key");
                        assert!(!headers.contains_key("authorization"));
                    } else {
                        assert_eq!(headers["anthropic-version"], "2026-10-21");
                        assert_eq!(headers["authorization"], "Bearer fixture-key");
                        assert!(!headers.contains_key("x-api-key"));
                    }
                    assert_eq!(payload["system"], "测试人设");
                    assert_eq!(payload["messages"], json!([{ "role": "user", "content": "测试输入" }]));
                    json!({ "content": [{ "type": "thinking", "thinking": "ignored" }, { "type": "text", "text": "Messages 回复" }], "stop_reason": "end_turn" })
                }
                _ => panic!("unexpected protocol endpoint"),
            };
            Json(body)
        }));
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let mut settings = Settings {
            persona: "测试人设".into(),
            ..Settings::default()
        };
        for (config, needs_key, expected) in [
            (
                LanguageConfig::ChatCompletions {
                    connection: ChatConnection::Openai {
                        base_url: base_url.clone(),
                    },
                    model: "fixture-chat".into(),
                },
                true,
                "Chat 回复",
            ),
            (
                LanguageConfig::ChatCompletions {
                    connection: ChatConnection::Compatible {
                        base_url: base_url.clone(),
                    },
                    model: "fixture-compatible".into(),
                },
                false,
                "Chat 回复",
            ),
            (
                LanguageConfig::ChatCompletions {
                    connection: ChatConnection::Zhipu {
                        base_url: base_url.clone(),
                    },
                    model: "glm-5.3".into(),
                },
                true,
                "Chat 回复",
            ),
            (
                LanguageConfig::Responses {
                    base_url: base_url.clone(),
                    model: "fixture-responses".into(),
                },
                true,
                "Responses 回复",
            ),
            (
                LanguageConfig::AnthropicMessages {
                    base_url: base_url.clone(),
                    model: "fixture-messages".into(),
                    auth: AnthropicAuth::Bearer,
                    version: AnthropicVersion::Current,
                },
                true,
                "Messages 回复",
            ),
            (
                LanguageConfig::AnthropicMessages {
                    base_url: base_url.clone(),
                    model: "fixture-legacy".into(),
                    auth: AnthropicAuth::ApiKey,
                    version: AnthropicVersion::Legacy,
                },
                true,
                "Messages 回复",
            ),
        ] {
            settings.language_profiles[0].config = config;
            settings.network.language = None;
            assert!(language_target(&settings, &Secrets::default()).is_err());
            settings.network.language = Some(ProxyRule::Direct);
            let secrets = if needs_key {
                Secrets::default()
                    .reconcile(
                        &settings,
                        &settings,
                        vec![SecretUpdate {
                            field: settings.language().unwrap().key_field(),
                            value: Some("fixture-key".into()),
                        }],
                    )
                    .unwrap()
            } else {
                Secrets::default()
            };
            assert_eq!(
                reply(&settings, &secrets, "测试输入").await.unwrap(),
                expected
            );
        }
        server.abort();
    }

    #[tokio::test]
    async fn discovers_models_with_get_and_reports_service_errors_without_redirects() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        let app = Router::new()
            .route(
                "/tenant/v1/models",
                get(async |headers: HeaderMap, body: Bytes| {
                    assert_eq!(headers[header::AUTHORIZATION], "Bearer discovery-key");
                    assert_eq!(headers[header::ACCEPT], "application/json");
                    assert!(body.is_empty());
                    Json(json!({"data": [
                        {"id": "test/zeta"}, {"id": "test/alpha"}, {"id": "test/zeta"},
                        {"id": "test with spaces"}, {"id": 12}, {"id": "echo-discovery-key"}
                    ]}))
                }),
            )
            .route(
                "/denied/models",
                get(async || (StatusCode::UNAUTHORIZED, "discovery-key")),
            )
            .route(
                "/redirect/models",
                get(async || (StatusCode::FOUND, [(header::LOCATION, "/tenant/v1/models")])),
            )
            .route("/empty/models", get(async || Json(json!({"data": []}))))
            .route("/invalid/models", get(async || "not a list"))
            .route(
                "/limited/models",
                get(async || {
                    (
                        StatusCode::TOO_MANY_REQUESTS,
                        [(header::RETRY_AFTER, "0")],
                        "try again",
                    )
                }),
            )
            .route(
                "/local/models",
                get(async |headers: HeaderMap| {
                    assert!(!headers.contains_key(header::AUTHORIZATION));
                    Json(json!({"data": [{"id": "local-model"}]}))
                }),
            );
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let mut settings = Settings::default();
        let mut profile = settings.language().unwrap().clone();
        let set_path = |profile: &mut LanguageProfile, path: &str| {
            profile.config = LanguageConfig::ChatCompletions {
                connection: ChatConnection::Compatible {
                    base_url: format!("{origin}/{path}/"),
                },
                model: String::new(),
            };
        };
        set_path(&mut profile, "tenant/v1");
        settings.language_profiles = vec![profile.clone()];
        assert!(
            list_language_models(&settings, &Secrets::default())
                .await
                .unwrap_err()
                .contains("不加应用代理")
        );
        settings.network.language = Some(ProxyRule::Direct);
        let credentials = Secrets::default()
            .reconcile(
                &settings,
                &settings,
                vec![SecretUpdate {
                    field: profile.key_field(),
                    value: Some("discovery-key".into()),
                }],
            )
            .unwrap();
        assert_eq!(
            list_language_models(&settings, &credentials).await.unwrap(),
            ["test/alpha", "test/zeta"]
        );
        assert!(settings.language().unwrap().config.model().is_empty());
        for (path, message) in [
            ("denied", "凭据无效"),
            ("absent", "未提供模型列表"),
            ("redirect", "HTTP 302"),
            ("invalid", "列表格式"),
            ("limited", "手动重试"),
        ] {
            set_path(&mut profile, path);
            settings.language_profiles[0] = profile.clone();
            let error = list_language_models(&settings, &Secrets::default())
                .await
                .unwrap_err();
            assert!(
                error.contains(message) && !error.contains("discovery-key"),
                "{error}"
            );
        }
        set_path(&mut profile, "empty");
        settings.language_profiles[0] = profile.clone();
        assert!(
            list_language_models(&settings, &Secrets::default())
                .await
                .unwrap()
                .is_empty()
        );
        set_path(&mut profile, "local");
        settings.language_profiles[0] = profile;
        assert_eq!(
            list_language_models(&settings, &Secrets::default())
                .await
                .unwrap(),
            ["local-model"]
        );
        server.abort();
    }

    #[test]
    fn both_services_share_the_default_but_can_override_it() {
        let manual = ProxyRule::Manual {
            address: "127.0.0.1:7080".into(),
            username: String::new(),
        };
        let mut network = Network {
            default: manual.clone(),
            ..Default::default()
        };
        assert_eq!(
            effective(&network, Service::Language),
            (&manual, DEFAULT_PROXY)
        );
        assert_eq!(
            effective(&network, Service::Voice),
            (&manual, DEFAULT_PROXY)
        );
        network.language = Some(ProxyRule::Direct);
        assert_eq!(
            effective(&network, Service::Language),
            (&ProxyRule::Direct, LANGUAGE_PROXY)
        );
        assert_eq!(
            effective(&network, Service::Voice),
            (&manual, DEFAULT_PROXY)
        );
        network.language = None;
        network.voice = Some(ProxyRule::Direct);
        assert_eq!(
            effective(&network, Service::Voice),
            (&ProxyRule::Direct, VOICE_PROXY)
        );
    }

    #[test]
    fn windows_proxy_uses_destination_scheme_and_bypass() {
        let target = Url::parse(LANGUAGE_URL).unwrap();
        let manual = "http=127.0.0.1:8080;https=127.0.0.1:8081";
        assert_eq!(
            windows_named(manual, "<local>", &target)
                .unwrap()
                .unwrap()
                .port(),
            Some(8081)
        );
        assert!(
            windows_named(manual, "*.deepseek.com", &target)
                .unwrap()
                .is_none()
        );
        assert!(
            windows_named("DIRECT;PROXY 127.0.0.1:7889", "", &target)
                .unwrap()
                .is_none()
        );
        assert_eq!(
            windows_named("PROXY 127.0.0.1:8082;DIRECT", "", &target)
                .unwrap()
                .unwrap()
                .port(),
            Some(8082)
        );
        assert!(manual_address("https://proxy.example.net:999").is_err());
        assert!(manual_address("http://username:secret@127.0.0.1:4321").is_err());
        assert_eq!(
            manual_address("socks5://127.0.0.1:7891").unwrap().scheme(),
            "socks5h"
        );
    }

    #[tokio::test]
    async fn https_requests_use_http_proxy_without_direct_fallback() {
        let receiver = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let route = manual_address(&receiver.local_addr().unwrap().to_string()).unwrap();
        let guard = tokio::spawn(async move {
            let (mut connection, _) = receiver.accept().await.unwrap();
            let mut request = Vec::new();
            while !request.ends_with(b"\r\n\r\n") && request.len() < 4096 {
                request.push(connection.read_u8().await.unwrap());
            }
            assert!(
                String::from_utf8(request)
                    .unwrap()
                    .starts_with("CONNECT api.deepseek.com:443 HTTP/1.1")
            );
            connection.write_all(b"HTTP/1.1 407 Proxy Authentication Required\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").await.unwrap();
        });
        assert!(
            build_client(Some(route), false)
                .unwrap()
                .post(LANGUAGE_URL)
                .send()
                .await
                .is_err()
        );
        guard.await.unwrap();
    }

    #[tokio::test]
    async fn socks_routes_voice_hostname_through_proxy() {
        let receiver = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let route =
            manual_address(&format!("socks5://{}", receiver.local_addr().unwrap())).unwrap();
        let guard = tokio::spawn(async move {
            let (mut connection, _) = receiver.accept().await.unwrap();
            assert_eq!(connection.read_u8().await.unwrap(), 5);
            let count = connection.read_u8().await.unwrap();
            let mut options = vec![0; count as usize];
            connection.read_exact(&mut options).await.unwrap();
            connection.write_all(&[5, 0]).await.unwrap();
            let mut head = [0; 5];
            connection.read_exact(&mut head).await.unwrap();
            assert_eq!(&head[..4], &[5, 1, 0, 3]);
            let mut host = vec![0; head[4] as usize];
            connection.read_exact(&mut host).await.unwrap();
            assert_eq!(&host, b"api.fish.audio");
            assert_eq!(connection.read_u16().await.unwrap(), 443);
            connection
                .write_all(&[5, 1, 0, 1, 0, 0, 0, 0, 0, 0])
                .await
                .unwrap();
        });
        assert!(
            build_client(Some(route), false)
                .unwrap()
                .post(FISH_URL)
                .send()
                .await
                .is_err()
        );
        guard.await.unwrap();
    }
}
