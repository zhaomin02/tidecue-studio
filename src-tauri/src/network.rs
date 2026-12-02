use std::time::Duration;

use reqwest::{Client, Response, redirect::Policy};
use serde::{Deserialize, Serialize};
use serde_json::json;
use url::{Host, Url};

use crate::settings::{Network, ProxyRule, Result, SecretField, Secrets, Settings};

pub const LANGUAGE_URL: &str = "https://api.deepseek.com/chat/completions";
pub const VOICE_URL: &str = "https://api.fish.audio/v1/tts";

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Service {
    Language,
    Voice,
}

impl Service {
    pub fn label(self) -> &'static str {
        match self {
            Self::Language => "语言模型",
            Self::Voice => "语音模型",
        }
    }
    fn endpoint(self) -> &'static str {
        match self {
            Self::Language => LANGUAGE_URL,
            Self::Voice => VOICE_URL,
        }
    }
    fn key(self) -> SecretField {
        match self {
            Self::Language => SecretField::LanguageKey,
            Self::Voice => SecretField::VoiceKey,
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

fn effective(network: &Network, service: Service) -> (&ProxyRule, SecretField) {
    let (rule, field) = match service {
        Service::Language => (&network.language, SecretField::LanguageProxy),
        Service::Voice => (&network.voice, SecretField::VoiceProxy),
    };
    rule.as_ref()
        .map(|rule| (rule, field))
        .unwrap_or((&network.default, SecretField::DefaultProxy))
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
    settings: &Settings,
    secrets: &Secrets,
    service: Service,
) -> Result<(Client, bool)> {
    let (rule, field) = effective(&settings.network, service);
    let target = Url::parse(service.endpoint()).map_err(|_| "内置服务地址无效。")?;
    let route = match rule {
        ProxyRule::Direct => None,
        ProxyRule::System => tokio::time::timeout(
            Duration::from_secs(10),
            tokio::task::spawn_blocking(move || system_proxy(&target)),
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
    Ok((build_client(route)?, proxied))
}

fn build_client(route: Option<Url>) -> Result<Client> {
    let mut builder = Client::builder()
        .no_proxy()
        .https_only(true)
        .redirect(Policy::none())
        .retry(reqwest::retry::never())
        .connect_timeout(Duration::from_secs(8))
        .read_timeout(Duration::from_secs(18))
        .timeout(Duration::from_secs(40));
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

async fn response_bytes(
    mut response: Response,
    maximum: usize,
    service: Service,
    proxied: bool,
) -> Result<Vec<u8>> {
    let label = service.label();
    match response.status().as_u16() {
        200..=299 => {}
        401 | 403 => return Err(format!("{label}凭据无效或权限不足。")),
        402 => return Err(format!("{label}额度不足。")),
        407 => return Err(format!("{label}的代理需要验证，请检查代理用户名和密码。")),
        429 => return Err(format!("{label}请求达到服务限额，请稍后手动重试。")),
        status => return Err(format!("{label}服务拒绝请求（HTTP {status}）。")),
    }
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

#[derive(Deserialize)]
struct Completion {
    choices: Vec<Choice>,
}
#[derive(Deserialize)]
struct Choice {
    message: Message,
}
#[derive(Deserialize)]
struct Message {
    content: Option<String>,
}

pub async fn reply(settings: &Settings, secrets: &Secrets, text: &str) -> Result<String> {
    let service = Service::Language;
    let key = secrets
        .get(service.key())
        .ok_or("请先保存 DeepSeek API Key。")?;
    let (client, proxied) = client(settings, secrets, service).await?;
    let response = client.post(service.endpoint()).bearer_auth(key).json(&json!({
        "model": settings.language_model,
        "messages": [{"role": "system", "content": settings.persona}, {"role": "user", "content": text}],
        "thinking": {"type": "disabled"}, "stream": false, "max_tokens": 256
    })).send().await.map_err(|error| transport_error(error, service, proxied))?;
    let bytes = response_bytes(response, 1_048_576, service, proxied).await?;
    let result: Completion =
        serde_json::from_slice(&bytes).map_err(|_| "语言模型返回的内容无法读取。")?;
    let reply: String = result
        .choices
        .into_iter()
        .next()
        .and_then(|choice| choice.message.content)
        .unwrap_or_default()
        .trim()
        .chars()
        .filter(|char| !char.is_control() || *char == '\n')
        .take(280)
        .collect();
    if reply.is_empty() {
        return Err("语言模型没有返回有效文本。".into());
    }
    Ok(reply)
}

pub async fn synthesize(settings: &Settings, secrets: &Secrets, text: &str) -> Result<Vec<u8>> {
    let service = Service::Voice;
    let key = secrets
        .get(service.key())
        .ok_or("请先保存 Fish Audio API Key。")?;
    if settings.voice_id.is_empty() {
        return Err("请先填写你有使用权的 Fish Audio 音色 ID。".into());
    }
    let (client, proxied) = client(settings, secrets, service).await?;
    let response = client
        .post(service.endpoint())
        .bearer_auth(key)
        .header("model", &settings.voice_model)
        .json(&json!({
            "text": text, "reference_id": settings.voice_id, "format": "wav", "sample_rate": 44100
        }))
        .send()
        .await
        .map_err(|error| transport_error(error, service, proxied))?;
    response_bytes(response, 16 * 1024 * 1024, service, proxied).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::{
        io::{AsyncReadExt, AsyncWriteExt},
        net::TcpListener,
    };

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
            (&manual, SecretField::DefaultProxy)
        );
        assert_eq!(
            effective(&network, Service::Voice),
            (&manual, SecretField::DefaultProxy)
        );
        network.language = Some(ProxyRule::Direct);
        assert_eq!(
            effective(&network, Service::Language),
            (&ProxyRule::Direct, SecretField::LanguageProxy)
        );
        assert_eq!(
            effective(&network, Service::Voice),
            (&manual, SecretField::DefaultProxy)
        );
        network.language = None;
        network.voice = Some(ProxyRule::Direct);
        assert_eq!(
            effective(&network, Service::Voice),
            (&ProxyRule::Direct, SecretField::VoiceProxy)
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
            build_client(Some(route))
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
            build_client(Some(route))
                .unwrap()
                .post(VOICE_URL)
                .send()
                .await
                .is_err()
        );
        guard.await.unwrap();
    }
}
