use serde::{Deserialize, Serialize};
use url::{Host, Url};
use uuid::Uuid;

use crate::settings::Result;

pub const DEFAULT_LANGUAGE: &str = "00000000-0000-4000-8000-000000000001";
pub const DEFAULT_VOICE: &str = "00000000-0000-4000-8000-000000000002";
pub const DEEPSEEK_URL: &str = "https://api.deepseek.com";
pub const FISH_URL: &str = "https://api.fish.audio/v1/tts";

#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
pub struct Profile<Config> {
    pub id: String,
    pub name: String,
    pub config: Config,
}

pub type LanguageProfile = Profile<LanguageConfig>;
pub type VoiceProfile = Profile<VoiceConfig>;

pub fn valid_id(id: &str) -> bool {
    id.len() == 36 && Uuid::parse_str(id).is_ok_and(|value| value.to_string() == id)
}

impl<Config> Profile<Config> {
    fn validate_identity(&self) -> Result<()> {
        if !valid_id(&self.id)
            || self.name.trim().is_empty()
            || self.name.chars().count() > 40
            || self.name.chars().any(char::is_control)
        {
            return Err("配置档名称须为 1–40 个字符。".into());
        }
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(tag = "format", rename_all = "snake_case")]
pub enum ChatConnection {
    Deepseek { base_url: String },
    Zhipu { base_url: String },
    Openai { base_url: String },
    Compatible { base_url: String },
}

impl ChatConnection {
    fn base_url(&self) -> &str {
        match self {
            Self::Deepseek { base_url }
            | Self::Zhipu { base_url }
            | Self::Openai { base_url }
            | Self::Compatible { base_url } => base_url,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum AnthropicAuth {
    Bearer,
    ApiKey,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
pub enum AnthropicVersion {
    #[serde(rename = "2026-10-21")]
    Current,
    #[serde(rename = "2023-06-01")]
    Legacy,
}

impl AnthropicVersion {
    pub fn header(self) -> &'static str {
        match self {
            Self::Current => "2026-10-21",
            Self::Legacy => "2023-06-01",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(tag = "protocol", rename_all = "snake_case")]
pub enum LanguageConfig {
    ChatCompletions {
        connection: ChatConnection,
        model: String,
    },
    Responses {
        base_url: String,
        model: String,
    },
    AnthropicMessages {
        base_url: String,
        model: String,
        auth: AnthropicAuth,
        version: AnthropicVersion,
    },
}

impl LanguageConfig {
    pub fn endpoint(&self) -> Result<Url> {
        let (base, path) = match self {
            Self::ChatCompletions { connection, .. } => (connection.base_url(), "chat/completions"),
            Self::Responses { base_url, .. } => (base_url.as_str(), "responses"),
            Self::AnthropicMessages { base_url, .. } => (base_url.as_str(), "messages"),
        };
        endpoint(base, path)
    }

    pub fn model_list_endpoint(&self) -> Result<Url> {
        match self {
            Self::ChatCompletions {
                connection:
                    ChatConnection::Deepseek { base_url }
                    | ChatConnection::Compatible { base_url }
                    | ChatConnection::Openai { base_url },
                ..
            } => endpoint(base_url, "models"),
            _ => Err("此服务未配置模型列表接口，请手动填写模型 ID。".into()),
        }
    }

    fn validate_base(&self) -> Result<()> {
        match self {
            Self::ChatCompletions {
                connection: ChatConnection::Compatible { base_url },
                ..
            } if base_url.is_empty() => Ok(()),
            _ => self.endpoint().map(|_| ()),
        }
    }

    pub fn model(&self) -> &str {
        match self {
            Self::ChatCompletions { model, .. }
            | Self::Responses { model, .. }
            | Self::AnthropicMessages { model, .. } => model,
        }
    }

    pub fn same_key_scope(&self, other: &Self) -> bool {
        match (self, other) {
            (
                Self::ChatCompletions {
                    connection: first, ..
                },
                Self::ChatCompletions {
                    connection: second, ..
                },
            ) => first == second,
            (
                Self::Responses {
                    base_url: first, ..
                },
                Self::Responses {
                    base_url: second, ..
                },
            ) => first == second,
            (
                Self::AnthropicMessages {
                    base_url: first,
                    auth: first_auth,
                    ..
                },
                Self::AnthropicMessages {
                    base_url: second,
                    auth: second_auth,
                    ..
                },
            ) => first == second && first_auth == second_auth,
            _ => false,
        }
    }
}

impl LanguageProfile {
    pub fn deepseek(model: String) -> Self {
        Self {
            id: DEFAULT_LANGUAGE.into(),
            name: "DeepSeek".into(),
            config: LanguageConfig::ChatCompletions {
                connection: ChatConnection::Deepseek {
                    base_url: DEEPSEEK_URL.into(),
                },
                model,
            },
        }
    }

    pub fn key_field(&self) -> String {
        format!("language:{}", self.id)
    }

    pub fn validate(&self) -> Result<()> {
        self.validate_identity()?;
        self.config.validate_base()?;
        let model = self.config.model();
        if !model.is_empty() && !valid_model_id(model) {
            return Err("模型 ID 不得超过 160 字节或含空白字符。".into());
        }
        Ok(())
    }
}

pub fn valid_model_id(model: &str) -> bool {
    !model.is_empty()
        && model.len() <= 160
        && !model
            .chars()
            .any(|character| character.is_whitespace() || character.is_control())
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(tag = "provider", rename_all = "snake_case")]
pub enum VoiceConfig {
    FishAudio {
        model: String,
        voice_id: String,
    },
    Cosyvoice {
        model: String,
        voice_id: String,
        workspace: String,
        rate: u16,
    },
}

impl VoiceConfig {
    pub fn model(&self) -> &str {
        match self {
            Self::FishAudio { model, .. } | Self::Cosyvoice { model, .. } => model,
        }
    }

    pub fn endpoint(&self) -> Result<Url> {
        match self {
            Self::FishAudio { .. } => {
                Url::parse(FISH_URL).map_err(|_| "Fish Audio 服务地址无效。".into())
            }
            Self::Cosyvoice { workspace, .. } => {
                if workspace.is_empty() {
                    return Err("请填写百炼北京业务空间 ID。".into());
                }
                if !valid_workspace(workspace) {
                    return Err("百炼业务空间 ID 格式无效。".into());
                }
                Url::parse(&format!("https://{workspace}.cn-beijing.maas.aliyuncs.com/api/v1/services/audio/tts/SpeechSynthesizer"))
                    .map_err(|_| "百炼 CosyVoice 服务地址无效。".into())
            }
        }
    }

    pub fn voice_id(&self) -> &str {
        match self {
            Self::FishAudio { voice_id, .. } | Self::Cosyvoice { voice_id, .. } => voice_id,
        }
    }

    pub fn same_key_scope(&self, other: &Self) -> bool {
        match (self, other) {
            (Self::FishAudio { .. }, Self::FishAudio { .. }) => true,
            (
                Self::Cosyvoice {
                    workspace: first, ..
                },
                Self::Cosyvoice {
                    workspace: second, ..
                },
            ) => first == second,
            _ => false,
        }
    }
}

impl VoiceProfile {
    pub fn fish(model: String, voice_id: String) -> Self {
        Self {
            id: DEFAULT_VOICE.into(),
            name: "Fish Audio".into(),
            config: VoiceConfig::FishAudio { model, voice_id },
        }
    }

    pub fn key_field(&self) -> String {
        format!("voice:{}", self.id)
    }

    pub fn validate(&self) -> Result<()> {
        self.validate_identity()?;
        if !valid_slug(self.config.voice_id()) {
            return Err("音色 ID 须使用字母、数字、连字符或下划线，最长 128 字符。".into());
        }
        match &self.config {
            VoiceConfig::FishAudio { model, .. }
                if !matches!(model.as_str(), "" | "s2.1-pro" | "s2.1-pro-free" | "s3-pro") =>
            {
                Err("请选择支持的 Fish Audio 模型。".into())
            }
            VoiceConfig::Cosyvoice {
                model,
                workspace,
                rate,
                ..
            } if !matches!(
                model.as_str(),
                "" | "cosyvoice-v3-flash" | "cosyvoice-v3-plus"
            ) || !workspace.is_empty() && !valid_workspace(workspace)
                || !(50..=200).contains(rate) =>
            {
                Err("请检查百炼业务空间 ID、模型和 0.5–2.0 倍语速。".into())
            }
            _ => Ok(()),
        }
    }
}

fn valid_slug(value: &str) -> bool {
    value.len() <= 128
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
}

fn valid_workspace(value: &str) -> bool {
    value.len() <= 63
        && value
            .as_bytes()
            .first()
            .is_some_and(u8::is_ascii_alphanumeric)
        && value
            .as_bytes()
            .last()
            .is_some_and(u8::is_ascii_alphanumeric)
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
}

pub fn is_loopback(url: &Url) -> bool {
    match url.host() {
        Some(Host::Ipv4(address)) => address.is_loopback(),
        Some(Host::Ipv6(address)) => address.is_loopback(),
        Some(Host::Domain(address)) => address.eq_ignore_ascii_case("localhost"),
        None => false,
    }
}

fn endpoint(base: &str, path: &str) -> Result<Url> {
    let invalid = "API 基础地址须为不含凭据、查询或片段的 HTTPS 地址；本机回环可用 HTTP。";
    let Some((_, rest)) = base.split_once("://") else {
        return Err(invalid.into());
    };
    let authority = rest.split('/').next().unwrap_or_default();
    if base.len() > 512
        || base
            .chars()
            .any(|character| character.is_whitespace() || character.is_control())
        || base.contains('\\')
        || authority.is_empty()
        || authority.contains('@')
    {
        return Err(invalid.into());
    }
    let mut url = Url::parse(base.trim_end_matches('/')).map_err(|_| invalid)?;
    if url.host().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || url.port_or_known_default() == Some(0)
        || !(url.scheme() == "https" || url.scheme() == "http" && is_loopback(&url))
    {
        return Err(invalid.into());
    }
    let base_path = url.path().trim_end_matches('/');
    if ["/chat/completions", "/responses", "/messages"]
        .iter()
        .any(|suffix| base_path.ends_with(suffix))
        || path == "models" && base_path.ends_with("/models")
    {
        return Err(
            "请填写 API 基础地址（例如 https://api.openai.com/v1），不要包含协议端点。".into(),
        );
    }
    url.path_segments_mut()
        .map_err(|_| invalid)?
        .pop_if_empty()
        .extend(path.split('/'));
    Ok(url)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn zhipu_coding_uses_its_own_chat_endpoint_and_key_scope() {
        let config = |base_url: &str| LanguageConfig::ChatCompletions {
            connection: ChatConnection::Zhipu {
                base_url: base_url.into(),
            },
            model: "glm-5.4".into(),
        };
        let coding = config("https://open.bigmodel.cn/api/coding/paas/v4/");
        let standard = config("https://open.bigmodel.cn/api/paas/v4");
        assert_eq!(
            coding.endpoint().unwrap().as_str(),
            "https://open.bigmodel.cn/api/coding/paas/v4/chat/completions"
        );
        assert!(coding.model_list_endpoint().is_err());
        assert!(!coding.same_key_scope(&standard));
    }

    #[test]
    fn joins_protocol_paths_and_rejects_unsafe_bases() {
        assert_eq!(
            endpoint("https://gateway.example/tenant/v1///", "chat/completions")
                .unwrap()
                .path(),
            "/tenant/v1/chat/completions"
        );
        assert_eq!(
            endpoint("http://[::1]:11434/v1", "responses")
                .unwrap()
                .path(),
            "/v1/responses"
        );
        assert_eq!(
            endpoint("http://localhost:11434/v1/", "messages")
                .unwrap()
                .host_str(),
            Some("localhost")
        );
        for address in [
            "http://gateway.example/v1",
            "http://192.168.1.4:11434/v1",
            "http://localhost.example/v1",
            "https://fixture:password@gateway.example/v1",
            "https://@gateway.example/v1",
            "https://gateway.example/v1?key=fixture",
            "https://gateway.example/v1#fragment",
            "https://gateway.example/v1/responses",
            "https:///gateway.example/v1",
            "https://gateway.example:0/v1",
            "file:///C:/test",
            "https://gateway.example\\v1",
        ] {
            assert!(endpoint(address, "responses").is_err(), "{address}");
        }
    }
}
