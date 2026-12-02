use std::{
    collections::BTreeMap,
    fs,
    io::Write,
    path::{Path, PathBuf},
};

use base64::{Engine, engine::general_purpose::STANDARD};
use serde::{Deserialize, Serialize};
use uuid::Uuid;
use zeroize::{Zeroize, Zeroizing};

pub type Result<Value> = std::result::Result<Value, String>;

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
}

impl Default for Scene {
    fn default() -> Self {
        Self {
            title: "夜航电台".into(),
            orientation: Orientation::Portrait,
            atmosphere: Atmosphere::Moon,
            subtitles: true,
            port: 17568,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
pub struct Settings {
    pub scene: Scene,
    pub network: Network,
    pub language_model: String,
    pub persona: String,
    pub voice_model: String,
    pub voice_id: String,
    pub output_device: String,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            scene: Scene::default(),
            network: Network::default(),
            language_model: "deepseek-v4-flash".into(),
            persona: "你是夜航电台的主播。用自然、简短的中文回复，最多两句话。".into(),
            voice_model: "s2.1-pro".into(),
            voice_id: String::new(),
            output_device: String::new(),
        }
    }
}

impl Settings {
    pub fn validate(&self) -> Result<()> {
        if self.scene.port < 1024
            || self.scene.title.trim().is_empty()
            || self.scene.title.chars().count() > 32
        {
            return Err("舞台标题须为 1–32 个字符，端口须为 1024–65535。".into());
        }
        if !matches!(
            self.language_model.as_str(),
            "deepseek-v4-flash" | "deepseek-v4-pro"
        ) || !matches!(self.voice_model.as_str(), "s2.1-pro" | "s2.1-pro-free")
        {
            return Err("请选择已支持的语言或语音模型。".into());
        }
        if self.persona.trim().is_empty()
            || self.persona.chars().count() > 1000
            || self.voice_id.len() > 128
            || self
                .voice_id
                .chars()
                .any(|char| !char.is_ascii_alphanumeric() && char != '-' && char != '_')
            || self.output_device.chars().count() > 256
        {
            return Err("请检查人设文本、音色 ID 和输出设备。".into());
        }
        for rule in std::iter::once(&self.network.default)
            .chain(&self.network.language)
            .chain(&self.network.voice)
        {
            if let ProxyRule::Manual { address, username } = rule {
                crate::network::manual_address(address)?;
                if username.chars().count() > 128 || username.chars().any(char::is_control) {
                    return Err("代理用户名格式无效。".into());
                }
            }
        }
        Ok(())
    }
}

#[derive(Clone, Copy, Debug, Ord, PartialOrd, Eq, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum SecretField {
    LanguageKey,
    VoiceKey,
    DefaultProxy,
    LanguageProxy,
    VoiceProxy,
}

#[derive(Clone, Default, Deserialize, Serialize)]
pub struct Secrets(BTreeMap<SecretField, String>);

impl Drop for Secrets {
    fn drop(&mut self) {
        self.0.values_mut().for_each(Zeroize::zeroize);
    }
}

impl Secrets {
    pub fn get(&self, field: SecretField) -> Option<&str> {
        self.0.get(&field).map(String::as_str)
    }

    fn remove(&mut self, field: SecretField) {
        if let Some(mut value) = self.0.remove(&field) {
            value.zeroize();
        }
    }

    fn apply(&mut self, updates: Vec<SecretUpdate>) -> Result<()> {
        for update in updates {
            self.remove(update.field);
            if let Some(value) = update.value {
                let value = Zeroizing::new(value);
                if value.is_empty() || value.len() > 1024 || value.chars().any(char::is_control) {
                    return Err("凭据为空或格式无效。清空凭据请使用移除操作。".into());
                }
                self.0.insert(update.field, value.as_str().into());
            }
        }
        Ok(())
    }

    pub fn fields(&self) -> Vec<SecretField> {
        self.0.keys().copied().collect()
    }
}

#[derive(Deserialize)]
pub struct SecretUpdate {
    pub field: SecretField,
    pub value: Option<String>,
}

#[derive(Clone, Serialize, Deserialize)]
struct FileData {
    schema: u32,
    settings: Settings,
    stage_token: String,
    vault: String,
}

pub struct Store {
    directory: PathBuf,
    file: FileData,
    secrets: Secrets,
    pub recovery: Option<String>,
}

impl Store {
    pub fn open(directory: PathBuf) -> Result<Self> {
        fs::create_dir_all(&directory).map_err(|_| "无法创建潮汐的应用数据目录。")?;
        let current = directory.join("settings.json");
        if current.exists() {
            match Self::read(&current) {
                Ok((file, secrets)) => {
                    return Ok(Self {
                        directory,
                        file,
                        secrets,
                        recovery: None,
                    });
                }
                Err(error) => {
                    return Ok(Self {
                        directory,
                        file: Self::initial(),
                        secrets: Secrets::default(),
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
            recovery: None,
        })
    }

    fn initial() -> FileData {
        FileData {
            schema: 1,
            settings: Settings::default(),
            stage_token: Uuid::new_v4().simple().to_string(),
            vault: String::new(),
        }
    }

    fn read(path: &Path) -> Result<(FileData, Secrets)> {
        let bytes = fs::read(path).map_err(|_| "无法读取配置或备份。")?;
        if bytes.len() > 262144 {
            return Err("配置文件过大，未读取。".into());
        }
        let file: FileData =
            serde_json::from_slice(&bytes).map_err(|_| "配置损坏；可恢复本版本的备份。")?;
        if file.schema != 1 {
            return Err("配置版本不兼容，未覆盖原文件。".into());
        }
        file.settings.validate()?;
        if file.stage_token.len() != 32
            || !file
                .stage_token
                .bytes()
                .all(|byte| byte.is_ascii_hexdigit())
        {
            return Err("舞台配置无效；请恢复备份。".into());
        }
        let secrets = if file.vault.is_empty() {
            Secrets::default()
        } else {
            let encrypted = STANDARD
                .decode(&file.vault)
                .map_err(|_| "本机凭据文件损坏。")?;
            let plain = Zeroizing::new(dpapi(&encrypted, false)?);
            serde_json::from_slice(&plain).map_err(|_| "本机凭据无法解析。")?
        };
        Ok((file, secrets))
    }

    fn write(path: &Path, file: &FileData) -> Result<()> {
        let bytes = serde_json::to_vec_pretty(file).map_err(|_| "无法编码配置。")?;
        let parent = path.parent().ok_or("配置目录无效。")?;
        let mut temp = tempfile::NamedTempFile::new_in(parent).map_err(|_| "配置目录不可写。")?;
        temp.write_all(&bytes)
            .and_then(|()| temp.as_file().sync_all())
            .map_err(|_| "配置未保存。")?;
        temp.persist(path)
            .map_err(|_| "无法替换配置文件；上一次配置保持不变。")?;
        Ok(())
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
        let previous = &self.file.settings.network;
        let mut secrets = self.secrets.clone();
        for (previous, next, field) in [
            (
                Some(&previous.default),
                Some(&settings.network.default),
                SecretField::DefaultProxy,
            ),
            (
                previous.language.as_ref(),
                settings.network.language.as_ref(),
                SecretField::LanguageProxy,
            ),
            (
                previous.voice.as_ref(),
                settings.network.voice.as_ref(),
                SecretField::VoiceProxy,
            ),
        ] {
            if previous != next {
                secrets.remove(field);
            }
        }
        for update in &updates {
            let rule = match update.field {
                SecretField::DefaultProxy => Some(&settings.network.default),
                SecretField::LanguageProxy => settings.network.language.as_ref(),
                SecretField::VoiceProxy => settings.network.voice.as_ref(),
                _ => continue,
            };
            if update.value.is_some()
                && !matches!(rule, Some(ProxyRule::Manual { username, .. }) if !username.is_empty())
            {
                return Err("保存代理密码前，请先选择指定代理并填写用户名。".into());
            }
        }
        secrets.apply(updates)?;
        let mut next = self.file.clone();
        next.settings = settings;
        let plain = Zeroizing::new(serde_json::to_vec(&secrets).map_err(|_| "无法保存凭据。")?);
        next.vault = if secrets.0.is_empty() {
            String::new()
        } else {
            STANDARD.encode(dpapi(&plain, true)?)
        };
        Self::write(&self.directory.join("previous.json"), &self.file)?;
        Self::write(&self.directory.join("settings.json"), &next)?;
        self.file = next;
        self.secrets = secrets;
        Ok(())
    }

    pub fn backup(&self) -> Result<()> {
        if self.recovery.is_some() {
            return Err("不能备份异常配置。".into());
        }
        Self::write(&self.directory.join("backup.json"), &self.file)
    }

    pub fn restore(&mut self) -> Result<()> {
        let (file, secrets) = Self::read(&self.directory.join("backup.json"))?;
        if self.recovery.is_none() {
            Self::write(&self.directory.join("previous.json"), &self.file)?;
        }
        Self::write(&self.directory.join("settings.json"), &file)?;
        self.file = file;
        self.secrets = secrets;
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

    #[test]
    fn round_trip_keeps_credentials_out_of_files_and_restores_same_user() {
        let folder = tempfile::tempdir().unwrap();
        let mut store = Store::open(folder.path().into()).unwrap();
        let token = store.stage_token().to_string();
        store
            .save(
                Settings::default(),
                vec![SecretUpdate {
                    field: SecretField::LanguageKey,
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
                    field: SecretField::LanguageKey,
                    value: None,
                }],
            )
            .unwrap();
        assert!(store.secrets().fields().is_empty());
        store.restore().unwrap();
        assert_eq!(
            store.secrets().get(SecretField::LanguageKey),
            Some("fixture-only-secret")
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
