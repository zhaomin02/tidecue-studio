use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    io::Write,
    path::{Path, PathBuf},
};

use base64::{Engine, engine::general_purpose::STANDARD};
use serde::{Deserialize, Serialize};
use uuid::Uuid;
use zeroize::{Zeroize, Zeroizing};

use crate::profiles::{
    DEEPSEEK_URL, DEFAULT_LANGUAGE, DEFAULT_VOICE, LanguageProfile, VoiceProfile,
};

pub type Result<Value> = std::result::Result<Value, String>;

const CONFIG_SCHEMA: u32 = 3;
const PRE_PROFILE_BACKUP: &str = "pre-model-profiles.json";
const PRE_PROVIDER_BACKUP: &str = "pre-provider-models.json";
pub const DEFAULT_PROXY: &str = "default_proxy";
pub const LANGUAGE_PROXY: &str = "language_proxy";
pub const VOICE_PROXY: &str = "voice_proxy";

#[derive(Clone, Default, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(tag = "mode", rename_all = "snake_case")]
pub enum ProxyRule {
    #[default]
    System,
    Direct,
    Manual {
        address: String,
        username: String,
    },
}

#[derive(Clone, Default, Debug, PartialEq, Eq, Deserialize, Serialize)]
pub struct Network {
    pub default: ProxyRule,
    pub language: Option<ProxyRule>,
    pub voice: Option<ProxyRule>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Orientation {
    #[default]
    Portrait,
    Landscape,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Atmosphere {
    #[default]
    Moon,
    Aurora,
    Ink,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
pub struct Scene {
    pub title: String,
    pub orientation: Orientation,
    pub atmosphere: Atmosphere,
    pub subtitles: bool,
    pub port: u16,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub avatar: Option<String>,
}

impl Default for Scene {
    fn default() -> Self {
        Self {
            title: "夜航电台".into(),
            orientation: Orientation::Portrait,
            atmosphere: Atmosphere::Moon,
            subtitles: true,
            port: 17568,
            avatar: None,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
pub struct Settings {
    pub scene: Scene,
    pub network: Network,
    pub language_profiles: Vec<LanguageProfile>,
    pub active_language: String,
    pub persona: String,
    pub voice_profiles: Vec<VoiceProfile>,
    pub active_voice: String,
    pub output_device: String,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            scene: Scene::default(),
            network: Network::default(),
            language_profiles: vec![LanguageProfile::deepseek(String::new())],
            active_language: DEFAULT_LANGUAGE.into(),
            persona: "你是夜航电台的主播。用自然、简短的中文回复，最多两句话。".into(),
            voice_profiles: vec![VoiceProfile::fish(String::new(), String::new())],
            active_voice: DEFAULT_VOICE.into(),
            output_device: String::new(),
        }
    }
}

impl Settings {
    pub fn language(&self) -> Result<&LanguageProfile> {
        self.find_language(&self.active_language)
            .ok_or_else(|| "请设为启用一个语言配置档。".into())
    }

    pub fn voice(&self) -> Result<&VoiceProfile> {
        self.find_voice(&self.active_voice)
            .ok_or_else(|| "请设为启用一个语音配置档。".into())
    }

    fn find_language(&self, id: &str) -> Option<&LanguageProfile> {
        self.language_profiles
            .iter()
            .find(|profile| profile.id == id)
    }

    fn find_voice(&self, id: &str) -> Option<&VoiceProfile> {
        self.voice_profiles.iter().find(|profile| profile.id == id)
    }

    pub fn validate_persona(&self) -> Result<()> {
        if self.persona.trim().is_empty() || self.persona.chars().count() > 1000 {
            return Err("主播人设须为 1–1000 个字符。".into());
        }
        Ok(())
    }

    pub fn validate_device(&self) -> Result<()> {
        if self.output_device.chars().count() > 256
            || self.output_device.chars().any(char::is_control)
        {
            return Err("输出设备名称无效。".into());
        }
        Ok(())
    }

    pub fn validate(&self) -> Result<()> {
        if self.scene.port < 1024
            || self.scene.title.trim().is_empty()
            || self.scene.title.chars().count() > 32
        {
            return Err("舞台标题须为 1–32 个字符，端口须为 1024–65535。".into());
        }
        if self.scene.avatar.as_deref().is_some_and(|id| !crate::avatar::valid_id(id)) {
            return Err("舞台角色标识无效。".into());
        }
        self.language()?;
        self.voice()?;
        self.validate_persona()?;
        self.validate_device()?;
        if self.language_profiles.len() > 32 || self.voice_profiles.len() > 32 {
            return Err("语言和语音各最多保存 32 套配置档。".into());
        }
        let mut ids = BTreeSet::new();
        for profile in &self.language_profiles {
            profile.validate()?;
            if !ids.insert(&profile.id) {
                return Err("配置档标识重复。".into());
            }
        }
        for profile in &self.voice_profiles {
            profile.validate()?;
            if !ids.insert(&profile.id) {
                return Err("配置档标识重复。".into());
            }
        }
        for rule in std::iter::once(&self.network.default)
            .chain(&self.network.language)
            .chain(&self.network.voice)
        {
            validate_proxy(rule)?;
        }
        Ok(())
    }

    fn proxy_rule(&self, field: &str) -> Option<&ProxyRule> {
        match field {
            DEFAULT_PROXY => Some(&self.network.default),
            LANGUAGE_PROXY => self.network.language.as_ref(),
            VOICE_PROXY => self.network.voice.as_ref(),
            _ => None,
        }
    }

    fn accepts_secret(&self, field: &str) -> bool {
        if let Some(id) = field.strip_prefix("language:") {
            self.find_language(id)
                .is_some_and(|profile| profile.config.endpoint().is_ok())
        } else if let Some(id) = field.strip_prefix("voice:") {
            self.find_voice(id).is_some()
        } else {
            matches!(self.proxy_rule(field), Some(ProxyRule::Manual { username, .. }) if !username.is_empty())
        }
    }

    fn same_secret_scope(&self, next: &Self, field: &str) -> bool {
        if let Some(id) = field.strip_prefix("language:") {
            self.find_language(id)
                .zip(next.find_language(id))
                .is_some_and(|(previous, next)| previous.config.same_key_scope(&next.config))
        } else if let Some(id) = field.strip_prefix("voice:") {
            self.find_voice(id)
                .zip(next.find_voice(id))
                .is_some_and(|(previous, next)| previous.config.same_key_scope(&next.config))
        } else {
            next.accepts_secret(field) && self.proxy_rule(field) == next.proxy_rule(field)
        }
    }
}

pub fn validate_proxy(rule: &ProxyRule) -> Result<()> {
    if let ProxyRule::Manual { address, username } = rule {
        if address.len() > 160 {
            return Err("代理地址过长。".into());
        }
        crate::network::manual_address(address)?;
        if username.chars().count() > 128 || username.chars().any(char::is_control) {
            return Err("代理用户名格式无效。".into());
        }
    }
    Ok(())
}

#[derive(Clone, Default, Deserialize, Serialize)]
pub struct Secrets(BTreeMap<String, String>);

impl Drop for Secrets {
    fn drop(&mut self) {
        self.0.values_mut().for_each(Zeroize::zeroize);
    }
}

impl Secrets {
    pub fn get(&self, field: &str) -> Option<&str> {
        self.0.get(field).map(String::as_str)
    }

    fn remove(&mut self, field: &str) {
        if let Some(mut value) = self.0.remove(field) {
            value.zeroize();
        }
    }

    pub fn reconcile(
        &self,
        previous: &Settings,
        next: &Settings,
        updates: Vec<SecretUpdate>,
    ) -> Result<Self> {
        let mut fields = BTreeSet::new();
        for update in &updates {
            if !fields.insert(&update.field) {
                return Err("重复更新同一项凭据。".into());
            }
            if update.value.is_some() && !next.accepts_secret(&update.field) {
                return Err("凭据没有对应的配置档，或代理未设置用户名。".into());
            }
        }
        let mut secrets = Self(
            self.0
                .iter()
                .filter(|(field, _)| previous.same_secret_scope(next, field))
                .map(|(field, value)| (field.clone(), value.clone()))
                .collect(),
        );
        for mut update in updates {
            secrets.remove(&update.field);
            if let Some(value) = update.value.take() {
                let value = Zeroizing::new(value);
                if value.is_empty() || value.len() > 1024 || value.chars().any(char::is_control) {
                    return Err("凭据为空或格式无效。清空凭据请使用移除操作。".into());
                }
                secrets
                    .0
                    .insert(std::mem::take(&mut update.field), value.as_str().into());
            }
        }
        Ok(secrets)
    }

    pub fn fields(&self) -> Vec<String> {
        self.0.keys().cloned().collect()
    }

    fn read(vault: &str) -> Result<Self> {
        if vault.is_empty() {
            return Ok(Self::default());
        }
        let encrypted = STANDARD.decode(vault).map_err(|_| "本机凭据文件损坏。")?;
        let plain = Zeroizing::new(dpapi(&encrypted, false)?);
        serde_json::from_slice(&plain).map_err(|_| "本机凭据无法解析。".into())
    }

    fn seal(&self) -> Result<String> {
        if self.0.is_empty() {
            return Ok(String::new());
        }
        let plain = Zeroizing::new(serde_json::to_vec(self).map_err(|_| "无法保存凭据。")?);
        Ok(STANDARD.encode(dpapi(&plain, true)?))
    }
}

#[derive(Deserialize)]
pub struct SecretUpdate {
    pub field: String,
    pub value: Option<String>,
}

impl Drop for SecretUpdate {
    fn drop(&mut self) {
        if let Some(value) = &mut self.value {
            value.zeroize();
        }
    }
}

#[derive(Clone, Serialize, Deserialize)]
struct FileData<Config = Settings> {
    schema: u32,
    settings: Config,
    stage_token: String,
    vault: String,
}

#[derive(Serialize, Deserialize)]
struct LegacySettings {
    scene: Scene,
    network: Network,
    language_model: String,
    persona: String,
    voice_model: String,
    voice_id: String,
    output_device: String,
}

impl LegacySettings {
    fn migrate(self) -> Settings {
        let model = if self.language_model == "deepseek-v4-flash" {
            "deepseek-flash".into()
        } else {
            self.language_model
        };
        Settings {
            scene: self.scene,
            network: self.network,
            language_profiles: vec![LanguageProfile::deepseek(model)],
            active_language: DEFAULT_LANGUAGE.into(),
            persona: self.persona,
            voice_profiles: vec![VoiceProfile::fish(self.voice_model, self.voice_id)],
            active_voice: DEFAULT_VOICE.into(),
            output_device: self.output_device,
        }
    }
}

struct LegacyFile {
    bytes: Vec<u8>,
    backup_name: &'static str,
}

struct Loaded {
    file: FileData,
    secrets: Secrets,
    legacy: Option<LegacyFile>,
}

pub struct Store {
    directory: PathBuf,
    file: FileData,
    secrets: Secrets,
    legacy: Option<LegacyFile>,
    pub recovery: Option<String>,
}

impl Store {
    pub fn open(directory: PathBuf) -> Result<Self> {
        fs::create_dir_all(&directory).map_err(|_| "无法创建潮汐的应用数据目录。")?;
        let current = directory.join("settings.json");
        if current.exists() {
            match Self::read(&current) {
                Ok(Loaded {
                    file,
                    secrets,
                    legacy,
                }) => {
                    return Ok(Self {
                        directory,
                        file,
                        secrets,
                        legacy,
                        recovery: None,
                    });
                }
                Err(error) => {
                    return Ok(Self {
                        directory,
                        file: Self::initial(),
                        secrets: Secrets::default(),
                        legacy: None,
                        recovery: Some(error),
                    });
                }
            }
        }
        let file = Self::initial();
        Self::write(&current, &file)?;
        Ok(Self {
            directory,
            file,
            secrets: Secrets::default(),
            legacy: None,
            recovery: None,
        })
    }

    fn initial() -> FileData {
        FileData {
            schema: CONFIG_SCHEMA,
            settings: Settings::default(),
            stage_token: Uuid::new_v4().simple().to_string(),
            vault: String::new(),
        }
    }

    fn read(path: &Path) -> Result<Loaded> {
        #[derive(Deserialize)]
        struct Header {
            schema: u32,
        }

        let bytes = fs::read(path).map_err(|_| "无法读取配置或备份。")?;
        if bytes.len() > 262144 {
            return Err("配置文件过大，未读取。".into());
        }
        let corrupt = "配置损坏；可恢复在此版本可读取的备份。";
        let header: Header = serde_json::from_slice(&bytes).map_err(|_| corrupt)?;
        let (file, secrets, legacy) = match header.schema {
            CONFIG_SCHEMA => {
                let file: FileData = serde_json::from_slice(&bytes).map_err(|_| corrupt)?;
                let secrets = Secrets::read(&file.vault)?;
                (file, secrets, None)
            }
            2 => {
                let mut original: serde_json::Value =
                    serde_json::from_slice(&bytes).map_err(|_| corrupt)?;
                let profiles = original["settings"]["language_profiles"]
                    .as_array_mut()
                    .ok_or(corrupt)?;
                for profile in profiles {
                    let config = &mut profile["config"];
                    if config["protocol"] == "chat_completions"
                        && config["connection"]["format"] == "deepseek"
                    {
                        config["connection"]["base_url"] = DEEPSEEK_URL.into();
                    }
                }
                let mut file: FileData = serde_json::from_value(original).map_err(|_| corrupt)?;
                let secrets = Secrets::read(&file.vault)?;
                file.schema = CONFIG_SCHEMA;
                (
                    file,
                    secrets,
                    Some(LegacyFile {
                        bytes,
                        backup_name: PRE_PROVIDER_BACKUP,
                    }),
                )
            }
            1 => {
                let old: FileData<LegacySettings> =
                    serde_json::from_slice(&bytes).map_err(|_| corrupt)?;
                let mut secrets = Secrets::read(&old.vault)?;
                for (old, new) in [
                    ("language_key", format!("language:{DEFAULT_LANGUAGE}")),
                    ("voice_key", format!("voice:{DEFAULT_VOICE}")),
                ] {
                    if let Some(value) = secrets.0.remove(old) {
                        secrets.remove(&new);
                        secrets.0.insert(new, value);
                    }
                }
                (
                    FileData {
                        schema: CONFIG_SCHEMA,
                        settings: old.settings.migrate(),
                        stage_token: old.stage_token,
                        vault: String::new(),
                    },
                    secrets,
                    Some(LegacyFile {
                        bytes,
                        backup_name: PRE_PROFILE_BACKUP,
                    }),
                )
            }
            _ => return Err("配置版本不兼容，未覆盖原文件。".into()),
        };
        file.settings.validate()?;
        if file.stage_token.len() != 32
            || !file
                .stage_token
                .bytes()
                .all(|byte| byte.is_ascii_hexdigit())
        {
            return Err("舞台配置无效；请恢复备份。".into());
        }
        if secrets
            .0
            .keys()
            .any(|field| !file.settings.accepts_secret(field))
        {
            return Err("本机凭据与配置档不匹配；未覆盖原文件。".into());
        }
        Ok(Loaded {
            file,
            secrets,
            legacy,
        })
    }

    fn write(path: &Path, file: &FileData<impl Serialize>) -> Result<()> {
        let bytes = serde_json::to_vec_pretty(file).map_err(|_| "无法编码配置。")?;
        Self::write_bytes(path, &bytes)
    }

    fn write_bytes(path: &Path, bytes: &[u8]) -> Result<()> {
        let parent = path.parent().ok_or("配置目录无效。")?;
        let mut temp = tempfile::NamedTempFile::new_in(parent).map_err(|_| "配置目录不可写。")?;
        temp.write_all(bytes)
            .and_then(|()| temp.as_file().sync_all())
            .map_err(|_| "配置未保存。")?;
        temp.persist(path)
            .map_err(|_| "无法替换配置文件；上一次配置保持不变。")?;
        Ok(())
    }

    fn write_current_to(&self, filename: &str) -> Result<()> {
        let path = self.directory.join(filename);
        match &self.legacy {
            Some(original) => Self::write_bytes(&path, &original.bytes),
            None => Self::write(&path, &self.file),
        }
    }

    fn before_replacement(&self) -> Result<()> {
        if let Some(original) = &self.legacy {
            let path = self.directory.join(original.backup_name);
            if !path.is_file() {
                Self::write_bytes(&path, &original.bytes)?;
            }
        }
        self.write_current_to("previous.json")
    }

    pub fn settings(&self) -> &Settings {
        &self.file.settings
    }
    pub fn secrets(&self) -> &Secrets {
        &self.secrets
    }
    pub fn stage_token(&self) -> &str {
        &self.file.stage_token
    }
    pub fn directory(&self) -> &Path {
        &self.directory
    }
    pub fn has_backup(&self) -> bool {
        self.directory.join("backup.json").is_file()
    }

    pub fn save(&mut self, settings: Settings, updates: Vec<SecretUpdate>) -> Result<()> {
        if self.recovery.is_some() {
            return Err("请先恢复备份，不会覆盖异常配置。".into());
        }
        settings.validate()?;
        let secrets = self
            .secrets
            .reconcile(&self.file.settings, &settings, updates)?;
        let mut next = self.file.clone();
        next.settings = settings;
        next.vault = secrets.seal()?;
        self.before_replacement()?;
        Self::write(&self.directory.join("settings.json"), &next)?;
        self.file = next;
        self.secrets = secrets;
        self.legacy = None;
        Ok(())
    }

    pub fn backup(&self) -> Result<()> {
        if self.recovery.is_some() {
            return Err("不能备份异常配置。".into());
        }
        self.write_current_to("backup.json")
    }

    pub fn restore(&mut self) -> Result<()> {
        let Loaded {
            file,
            secrets,
            legacy,
        } = Self::read(&self.directory.join("backup.json"))?;
        if self.recovery.is_none() {
            self.before_replacement()?;
        }
        let current = self.directory.join("settings.json");
        match &legacy {
            Some(original) => Self::write_bytes(&current, &original.bytes)?,
            None => Self::write(&current, &file)?,
        }
        self.file = file;
        self.secrets = secrets;
        self.legacy = legacy;
        self.recovery = None;
        Ok(())
    }
}

#[cfg(windows)]
fn dpapi(input: &[u8], encrypt: bool) -> Result<Vec<u8>> {
    use std::{ptr, slice};
    use windows_sys::Win32::{
        Foundation::LocalFree,
        Security::Cryptography::{
            CRYPT_INTEGER_BLOB, CRYPTPROTECT_UI_FORBIDDEN, CryptProtectData, CryptUnprotectData,
        },
    };

    let input = CRYPT_INTEGER_BLOB {
        cbData: input.len() as u32,
        pbData: input.as_ptr().cast_mut(),
    };
    let mut output = CRYPT_INTEGER_BLOB::default();
    let success = unsafe {
        if encrypt {
            CryptProtectData(
                &input,
                ptr::null(),
                ptr::null(),
                ptr::null(),
                ptr::null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        } else {
            CryptUnprotectData(
                &input,
                ptr::null_mut(),
                ptr::null(),
                ptr::null(),
                ptr::null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        }
    };
    if success == 0 || output.pbData.is_null() {
        return Err("Windows 无法使用当前用户的凭据库。".into());
    }
    let bytes = unsafe {
        let result = slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec();
        if !encrypt {
            slice::from_raw_parts_mut(output.pbData, output.cbData as usize).zeroize();
        }
        LocalFree(output.pbData.cast());
        result
    };
    Ok(bytes)
}

#[cfg(not(windows))]
fn dpapi(_: &[u8], _: bool) -> Result<Vec<u8>> {
    Err("仅 Windows 支持凭据存储。".into())
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use crate::profiles::{ChatConnection, LanguageConfig, VoiceConfig};

    #[test]
    fn round_trip_keeps_credentials_out_of_files_and_restores_same_user() {
        let folder = tempfile::tempdir().unwrap();
        let mut store = Store::open(folder.path().into()).unwrap();
        let token = store.stage_token().to_string();
        let key = store.settings().language().unwrap().key_field();
        store
            .save(
                Settings::default(),
                vec![SecretUpdate {
                    field: key.clone(),
                    value: Some("fixture-only-secret".into()),
                }],
            )
            .unwrap();
        store.backup().unwrap();
        assert!(
            !fs::read_to_string(folder.path().join("settings.json"))
                .unwrap()
                .contains("fixture-only-secret")
        );
        let mut store = Store::open(folder.path().into()).unwrap();
        assert_eq!(store.stage_token(), token);
        store
            .save(
                Settings::default(),
                vec![SecretUpdate {
                    field: key.clone(),
                    value: None,
                }],
            )
            .unwrap();
        assert!(store.secrets().fields().is_empty());
        store.restore().unwrap();
        assert_eq!(store.secrets().get(&key), Some("fixture-only-secret"));
    }

    #[test]
    fn isolates_profile_keys_and_discards_keys_when_destinations_change() {
        let folder = tempfile::tempdir().unwrap();
        let mut store = Store::open(folder.path().into()).unwrap();
        let mut settings = store.settings().clone();
        let deepseek_key = settings.language().unwrap().key_field();
        let custom = LanguageProfile {
            id: Uuid::new_v4().to_string(),
            name: "第二套".into(),
            config: LanguageConfig::ChatCompletions {
                connection: ChatConnection::Compatible {
                    base_url: "https://gateway.example/v1".into(),
                },
                model: "fixture-chat".into(),
            },
        };
        let cosy = VoiceProfile {
            id: Uuid::new_v4().to_string(),
            name: "百炼".into(),
            config: VoiceConfig::Cosyvoice {
                workspace: "llm-fixture".into(),
                voice_id: "longanyang".into(),
                model: "cosyvoice-v3-plus".into(),
                rate: 100,
            },
        };
        let custom_key = custom.key_field();
        let cosy_key = cosy.key_field();
        settings.language_profiles.push(custom.clone());
        settings.voice_profiles.push(cosy.clone());
        store
            .save(
                settings.clone(),
                vec![
                    SecretUpdate {
                        field: deepseek_key.clone(),
                        value: Some("fixture-deepseek".into()),
                    },
                    SecretUpdate {
                        field: custom_key.clone(),
                        value: Some("fixture-gateway".into()),
                    },
                    SecretUpdate {
                        field: cosy_key.clone(),
                        value: Some("fixture-cosy".into()),
                    },
                ],
            )
            .unwrap();
        assert_eq!(
            store.settings().language().unwrap().key_field(),
            deepseek_key
        );
        settings.active_language = custom.id.clone();
        store.save(settings.clone(), vec![]).unwrap();
        assert_eq!(
            store
                .secrets()
                .get(&store.settings().language().unwrap().key_field()),
            Some("fixture-gateway")
        );
        assert_eq!(store.secrets().get(&deepseek_key), Some("fixture-deepseek"));
        settings.language_profiles[1].config = LanguageConfig::Responses {
            base_url: "https://gateway.example/v1".into(),
            model: "fixture-chat".into(),
        };
        if let VoiceConfig::Cosyvoice { workspace, .. } = &mut settings.voice_profiles[1].config {
            *workspace = "llm-different".into();
        }
        store.save(settings.clone(), vec![]).unwrap();
        assert!(store.secrets().get(&custom_key).is_none());
        assert!(store.secrets().get(&cosy_key).is_none());
        assert_eq!(store.secrets().get(&deepseek_key), Some("fixture-deepseek"));
        let mut removed_active = settings.clone();
        removed_active
            .language_profiles
            .retain(|profile| profile.id != custom.id);
        assert!(store.save(removed_active, vec![]).is_err());
        settings.language_profiles.remove(0);
        store.save(settings, vec![]).unwrap();
        assert!(store.secrets().fields().is_empty());
    }

    #[test]
    fn migrates_v2_profiles_without_changing_choices_or_rebinding_credentials() {
        let folder = tempfile::tempdir().unwrap();
        let current = folder.path().join("settings.json");
        let mut old = Store::initial();
        old.schema = 2;
        old.settings.language_profiles[0] = LanguageProfile::deepseek("deepseek-v4-pro".into());
        old.settings.voice_profiles[0] = VoiceProfile::fish("s3-pro".into(), "saved-voice".into());
        let language_key = old.settings.language().unwrap().key_field();
        let voice_key = old.settings.voice().unwrap().key_field();
        old.vault = Secrets(BTreeMap::from([
            (language_key.clone(), "fixture-language".into()),
            (voice_key.clone(), "fixture-voice".into()),
        ]))
        .seal()
        .unwrap();
        let mut v2 = serde_json::to_value(&old).unwrap();
        let connection = &mut v2["settings"]["language_profiles"][0]["config"]["connection"];
        connection.as_object_mut().unwrap().remove("base_url");
        let original = serde_json::to_vec_pretty(&v2).unwrap();
        fs::write(&current, &original).unwrap();

        let mut store = Store::open(folder.path().into()).unwrap();
        assert!(store.recovery.is_none());
        assert_eq!(store.settings(), &old.settings);
        assert_eq!(store.secrets().get(&language_key), Some("fixture-language"));
        assert_eq!(fs::read(&current).unwrap(), original);
        store.backup().unwrap();
        store.save(store.settings().clone(), vec![]).unwrap();
        assert_eq!(
            fs::read(folder.path().join(PRE_PROVIDER_BACKUP)).unwrap(),
            original
        );
        assert_eq!(store.secrets().get(&voice_key), Some("fixture-voice"));
        let migrated: FileData = serde_json::from_slice(&fs::read(&current).unwrap()).unwrap();
        assert_eq!(migrated.schema, CONFIG_SCHEMA);
        assert_eq!(migrated.settings, old.settings);
        assert_eq!(migrated.stage_token, old.stage_token);
        store.restore().unwrap();
        assert_eq!(fs::read(&current).unwrap(), original);
        assert_eq!(store.secrets().get(&language_key), Some("fixture-language"));

        v2["settings"]["language_profiles"][0]["config"]["connection"]["base_url"] =
            "https://fixture.example/v1".into();
        fs::write(&current, serde_json::to_vec(&v2).unwrap()).unwrap();
        let store = Store::open(folder.path().into()).unwrap();
        assert_eq!(
            store
                .settings()
                .language()
                .unwrap()
                .config
                .endpoint()
                .unwrap()
                .host_str(),
            Some("api.deepseek.com")
        );
    }

    #[test]
    fn migrates_legacy_vault_and_preserves_byte_exact_rollback_file() {
        let folder = tempfile::tempdir().unwrap();
        let current = folder.path().join("settings.json");
        let defaults = Settings::default();
        let legacy = FileData {
            schema: 1,
            stage_token: Uuid::new_v4().simple().to_string(),
            vault: Secrets(BTreeMap::from([
                ("language_key".into(), "fixture-language".into()),
                ("voice_key".into(), "fixture-voice".into()),
                (DEFAULT_PROXY.into(), "fixture-pass".into()),
            ]))
            .seal()
            .unwrap(),
            settings: LegacySettings {
                scene: defaults.scene,
                network: Network {
                    default: ProxyRule::Manual {
                        address: "127.0.0.1:7890".into(),
                        username: "proxy-user".into(),
                    },
                    ..Network::default()
                },
                persona: "旧主播人设".into(),
                language_model: "deepseek-v4-flash".into(),
                voice_model: "s2.1-pro-free".into(),
                voice_id: "test-voice".into(),
                output_device: "测试播放设备".into(),
            },
        };
        Store::write(&current, &legacy).unwrap();
        let original = fs::read(&current).unwrap();
        let mut store = Store::open(folder.path().into()).unwrap();
        assert_eq!(
            store.settings().language().unwrap().config.model(),
            "deepseek-flash"
        );
        assert_eq!(
            store.settings().voice().unwrap().config.voice_id(),
            "test-voice"
        );
        assert_eq!(store.settings().output_device, "测试播放设备");
        assert_eq!(store.settings().persona, "旧主播人设");
        assert_eq!(store.settings().network, legacy.settings.network);
        assert_eq!(store.stage_token(), legacy.stage_token);
        assert_eq!(fs::read(&current).unwrap(), original);
        store.backup().unwrap();
        assert_eq!(
            fs::read(folder.path().join("backup.json")).unwrap(),
            original
        );
        store.save(store.settings().clone(), vec![]).unwrap();
        assert_eq!(
            fs::read(folder.path().join(PRE_PROFILE_BACKUP)).unwrap(),
            original
        );
        assert_eq!(
            fs::read(folder.path().join("previous.json")).unwrap(),
            original
        );
        let mut store = Store::open(folder.path().into()).unwrap();
        assert_eq!(
            store
                .secrets()
                .get(&store.settings().language().unwrap().key_field()),
            Some("fixture-language")
        );
        assert_eq!(
            store
                .secrets()
                .get(&store.settings().voice().unwrap().key_field()),
            Some("fixture-voice")
        );
        assert_eq!(store.secrets().get(DEFAULT_PROXY), Some("fixture-pass"));
        store.restore().unwrap();
        assert_eq!(fs::read(&current).unwrap(), original);
        let old: FileData<LegacySettings> =
            serde_json::from_slice(&fs::read(&current).unwrap()).unwrap();
        assert_eq!(
            Secrets::read(&old.vault).unwrap().get("language_key"),
            Some("fixture-language")
        );
    }

    #[test]
    fn newer_schema_is_not_overwritten() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("settings.json");
        let mut file = Store::initial();
        file.schema = 42;
        Store::write(&path, &file).unwrap();
        let before = fs::read(&path).unwrap();
        let mut store = Store::open(folder.path().into()).unwrap();
        assert!(store.save(Settings::default(), vec![]).is_err());
        assert_eq!(fs::read(path).unwrap(), before);
    }
}
