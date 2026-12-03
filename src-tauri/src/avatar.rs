use std::{
    fs::{self, File},
    io::{Read, Write},
    path::{Path, PathBuf},
};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use uuid::Uuid;

use crate::settings::Result;

const MANIFEST_SUFFIX: &str = ".model3.json";
const CORE_NAME: &str = "live2dcubismcore.min.js";
const CORE_SHA256: [u8; 32] = [
    0x25, 0xae, 0x93, 0x8c, 0xb4, 0xfe, 0x28, 0x2c, 0xe1, 0x89, 0xb3, 0x57, 0xbc, 0xc9, 0x7e, 0x60,
    0x3d, 0x1e, 0x1f, 0x7e, 0xc7, 0x8b, 0xf0, 0x41, 0x50, 0xd4, 0x01, 0xc2, 0x3c, 0xdc, 0x79, 0x2f,
];
const MAX_HEADER: u64 = 32 * 1024;
const MAX_CORE: u64 = 512 * 1024;
const MAX_MANIFEST: u64 = 1024 * 1024;
const MAX_MODEL: u64 = 80 * 1024 * 1024;
const MAX_TEXTURE_PIXELS: u64 = 8192 * 8192;
const MAX_CHARACTERS: usize = 24;
const PNG_HEADER: &[u8] = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR";

#[derive(Clone, Debug, Serialize)]
pub struct Character {
    pub id: String,
    pub name: String,
}

#[derive(Clone, Default, Serialize)]
pub struct Catalog {
    pub characters: Vec<Character>,
    pub core_ready: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct Manifest {
    version: u8,
    file_references: References,
    #[serde(default)]
    groups: Vec<Group>,
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct References {
    moc: String,
    textures: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct Group {
    target: String,
    name: String,
    ids: Vec<String>,
}

#[derive(Deserialize, Serialize)]
struct Header {
    name: String,
    moc_length: usize,
    texture_lengths: Vec<usize>,
    lipsync: Vec<String>,
    blink: Vec<String>,
}

pub struct Library {
    root: PathBuf,
    catalog: Catalog,
}

pub fn valid_id(id: &str) -> bool {
    Uuid::parse_str(id).is_ok_and(|parsed| parsed.hyphenated().to_string() == id)
}

fn plain(metadata: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        metadata.file_attributes() & 0x400 == 0
    }
    #[cfg(not(windows))]
    {
        !metadata.file_type().is_symlink()
    }
}

fn local_path(path: &Path) -> Result<()> {
    #[cfg(windows)]
    let local = matches!(path.components().next(), Some(std::path::Component::Prefix(prefix))
        if matches!(prefix.kind(), std::path::Prefix::Disk(_) | std::path::Prefix::VerbatimDisk(_)));
    #[cfg(not(windows))]
    let local = true;
    if !path.is_absolute() || !local {
        return Err("请选择本机磁盘上的角色文件。".into());
    }
    Ok(())
}

fn file_size(path: &Path, limit: u64) -> Result<u64> {
    let info = fs::symlink_metadata(path).map_err(|_| "无法读取本地角色资源文件。")?;
    if !info.is_file() || !plain(&info) || info.len() == 0 || info.len() > limit {
        return Err("角色资源为空、过大，或不是普通本地文件。".into());
    }
    Ok(info.len())
}

fn read_file(path: &Path, limit: u64) -> Result<Vec<u8>> {
    let length = file_size(path, limit)?;
    let mut bytes = Vec::with_capacity(length as usize);
    File::open(path)
        .and_then(|file| file.take(limit + 1).read_to_end(&mut bytes))
        .map_err(|_| "无法读取本地角色资源文件。")?;
    if bytes.len() as u64 != length {
        return Err("角色资源在读取时发生变化，请重新选择文件。".into());
    }
    Ok(bytes)
}

fn resource(root: &Path, reference: &str, extension: &str) -> Result<PathBuf> {
    let reference = reference.replace('\\', "/");
    let reference = reference.strip_prefix("./").unwrap_or(&reference);
    if reference.len() > 512
        || reference.split('/').any(|part| {
            part.is_empty()
                || part.ends_with([' ', '.'])
                || part
                    .chars()
                    .any(|value| value.is_control() || ":<>|?*\"".contains(value))
        })
    {
        return Err("模型包含非本地或越出模型目录的资源路径。".into());
    }
    let path = root.join(reference);
    if !path
        .extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case(extension))
    {
        return Err(format!("模型需要 .{extension} 格式的资源。"));
    }
    let resolved = path
        .canonicalize()
        .map_err(|_| "模型缺少引用的 .moc3 或 PNG 贴图，请保留原模型目录结构。")?;
    if !resolved.starts_with(root) {
        return Err("模型资源不能指向模型目录之外。".into());
    }
    Ok(path)
}

fn parameter_ids(groups: &[Group], name: &str) -> Vec<String> {
    groups
        .iter()
        .filter(|group| group.target == "Parameter" && group.name == name)
        .flat_map(|group| &group.ids)
        .filter(|id| {
            !id.is_empty() && id.len() <= 96 && id.chars().all(|value| !value.is_control())
        })
        .take(32)
        .cloned()
        .collect()
}

fn pixels(texture: &[u8]) -> Result<u64> {
    if texture.len() < 24 || !texture.starts_with(PNG_HEADER) {
        return Err("模型包含无效的 PNG 贴图。".into());
    }
    let width = u32::from_be_bytes(texture[16..20].try_into().unwrap());
    let height = u32::from_be_bytes(texture[20..24].try_into().unwrap());
    if !(1..=8192).contains(&width) || !(1..=8192).contains(&height) {
        return Err("角色贴图尺寸须在 1–8192 像素之间。".into());
    }
    Ok(u64::from(width) * u64::from(height))
}

fn verified_core(path: &Path) -> Result<Vec<u8>> {
    let source = read_file(path, MAX_CORE)?;
    let normalized = std::str::from_utf8(&source)
        .map_err(|_| "Cubism Core 文件不是有效的 JavaScript。")?
        .replace("\r\n", "\n");
    if Sha256::digest(normalized.as_bytes()).as_slice() != CORE_SHA256 {
        return Err("未识别此 Cubism Core 版本。请选择帮助中指定的 Live2D 官方 Web Core 文件，不支持运行任意脚本。".into());
    }
    Ok(normalized.into_bytes())
}

fn read_header(path: &Path) -> Result<Header> {
    let size = file_size(path, MAX_MODEL + MAX_HEADER + 4)?;
    let mut prefix = [0u8; 4];
    let mut file = File::open(path).map_err(|_| "无法打开已导入角色。")?;
    file.read_exact(&mut prefix)
        .map_err(|_| "已导入角色损坏。")?;
    let length = u32::from_le_bytes(prefix) as u64;
    if length == 0 || length > MAX_HEADER || length + 4 >= size {
        return Err("已导入角色损坏。".into());
    }
    let mut bytes = vec![0; length as usize];
    file.read_exact(&mut bytes)
        .map_err(|_| "已导入角色损坏。")?;
    let header: Header = serde_json::from_slice(&bytes).map_err(|_| "已导入角色损坏。")?;
    if header.name.is_empty()
        || header.texture_lengths.is_empty()
        || header.texture_lengths.len() > 16
        || header.moc_length == 0
        || header.texture_lengths.contains(&0)
        || header
            .texture_lengths
            .iter()
            .try_fold(header.moc_length, |total, next| total.checked_add(*next))
            != Some((size - 4 - length) as usize)
    {
        return Err("已导入角色损坏。".into());
    }
    Ok(header)
}

impl Library {
    pub fn open(data: &Path) -> Self {
        let mut library = Self {
            root: data.join("avatars"),
            catalog: Catalog::default(),
        };
        if let Ok(root) = library.directory(false) {
            library.catalog.core_ready = verified_core(&root.join(CORE_NAME)).is_ok();
            if let Ok(files) = fs::read_dir(root) {
                for entry in files.flatten() {
                    let name = entry.file_name();
                    if let Some(id) = name
                        .to_str()
                        .and_then(|value| value.strip_suffix(".avatar"))
                        .filter(|id| valid_id(id))
                        && let Ok(header) = read_header(&entry.path())
                    {
                        library.catalog.characters.push(Character {
                            id: id.into(),
                            name: header.name,
                        });
                    }
                }
                library.sort();
            }
        }
        library
    }

    fn sort(&mut self) {
        self.catalog
            .characters
            .sort_by(|first, second| first.name.cmp(&second.name).then(first.id.cmp(&second.id)));
    }

    fn directory(&self, create: bool) -> Result<PathBuf> {
        if create {
            match fs::create_dir(&self.root) {
                Ok(()) => (),
                Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => (),
                Err(_) => return Err("无法创建本机角色库。".into()),
            }
        }
        let metadata = fs::symlink_metadata(&self.root).map_err(|_| "本机角色库不可用。")?;
        if !metadata.is_dir() || !plain(&metadata) {
            return Err("本机角色库不能位于重定向的目录中。".into());
        }
        self.root
            .canonicalize()
            .map_err(|_| "本机角色库不可用。".into())
    }

    pub fn catalog(&self) -> Catalog {
        self.catalog.clone()
    }

    pub fn contains(&self, id: &str) -> bool {
        self.catalog
            .characters
            .iter()
            .any(|character| character.id == id)
    }

    pub fn install_core(&mut self, source: &Path) -> Result<()> {
        local_path(source)?;
        let approved = verified_core(source)?;
        let root = self.directory(true)?;
        let mut temp =
            tempfile::NamedTempFile::new_in(&root).map_err(|_| "无法写入本机角色库。")?;
        temp.write_all(&approved)
            .and_then(|_| temp.as_file().sync_all())
            .map_err(|_| "无法写入本机角色库。")?;
        temp.persist(root.join(CORE_NAME))
            .map_err(|_| "无法保存 Cubism Core。")?;
        self.catalog.core_ready = true;
        Ok(())
    }

    pub fn import(&mut self, selected: &Path) -> Result<()> {
        local_path(selected)?;
        if self.catalog.characters.len() >= MAX_CHARACTERS {
            return Err("本机角色库最多保存 24 个角色。".into());
        }
        let filename = selected
            .file_name()
            .and_then(|name| name.to_str())
            .ok_or("请选择一个 .model3.json 文件。")?;
        if !filename.to_ascii_lowercase().ends_with(MANIFEST_SUFFIX) {
            return Err("请选择模型的 .model3.json 入口文件。".into());
        }
        let name: String = filename[..filename.len() - MANIFEST_SUFFIX.len()]
            .trim()
            .chars()
            .filter(|value| !value.is_control())
            .take(48)
            .collect();
        if name.is_empty() {
            return Err("模型文件名需要包含角色名称。".into());
        }
        let bytes = read_file(selected, MAX_MANIFEST)?;
        let manifest: Manifest =
            serde_json::from_slice(bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(&bytes))
                .map_err(|_| "无法解析 .model3.json，请选择有效的 Live2D Cubism 模型。")?;
        if manifest.version != 3 || !(1..=16).contains(&manifest.file_references.textures.len()) {
            return Err("需要 Version 3 的 .model3.json 和 1–16 张 PNG 贴图。".into());
        }
        let source = selected
            .parent()
            .and_then(|dir| dir.canonicalize().ok())
            .ok_or("无法打开模型目录。")?;
        local_path(&source)?;
        let moc = read_file(
            &resource(&source, &manifest.file_references.moc, "moc3")?,
            MAX_MODEL,
        )?;
        if !moc.starts_with(b"MOC3") {
            return Err("模型引用的 .moc3 文件无效。".into());
        }
        let mut remaining = MAX_MODEL - moc.len() as u64;
        let mut remaining_pixels = MAX_TEXTURE_PIXELS;
        let mut textures = Vec::new();
        for reference in &manifest.file_references.textures {
            let texture = read_file(&resource(&source, reference, "png")?, remaining)?;
            remaining -= texture.len() as u64;
            remaining_pixels = remaining_pixels
                .checked_sub(pixels(&texture)?)
                .ok_or("模型贴图总像素数过大。")?;
            textures.push(texture);
        }
        let header = Header {
            name: name.clone(),
            moc_length: moc.len(),
            texture_lengths: textures.iter().map(Vec::len).collect(),
            lipsync: parameter_ids(&manifest.groups, "LipSync"),
            blink: parameter_ids(&manifest.groups, "EyeBlink"),
        };
        let header = serde_json::to_vec(&header).map_err(|_| "无法保存角色索引。")?;
        if header.len() > MAX_HEADER as usize {
            return Err("模型参数索引过大。".into());
        }
        let root = self.directory(true)?;
        let id = Uuid::new_v4().to_string();
        let mut temp =
            tempfile::NamedTempFile::new_in(&root).map_err(|_| "无法写入本机角色库。")?;
        temp.write_all(&(header.len() as u32).to_le_bytes())
            .and_then(|_| temp.write_all(&header))
            .and_then(|_| temp.write_all(&moc))
            .map_err(|_| "无法保存角色模型。")?;
        for texture in textures {
            temp.write_all(&texture).map_err(|_| "无法保存角色贴图。")?;
        }
        temp.as_file()
            .sync_all()
            .map_err(|_| "无法保存角色模型。")?;
        temp.persist_noclobber(root.join(format!("{id}.avatar")))
            .map_err(|_| "无法保存角色模型。")?;
        self.catalog.characters.push(Character { id, name });
        self.sort();
        Ok(())
    }

    pub fn remove(&mut self, id: &str) -> Result<()> {
        if !valid_id(id) || !self.contains(id) {
            return Err("未找到这个本机角色。".into());
        }
        let path = self.directory(false)?.join(format!("{id}.avatar"));
        match fs::symlink_metadata(&path) {
            Ok(info) if info.is_file() && plain(&info) => {
                fs::remove_file(path).map_err(|_| "无法移除本机角色。")?
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => (),
            _ => return Err("本机角色文件不可安全移除。".into()),
        }
        self.catalog
            .characters
            .retain(|character| character.id != id);
        Ok(())
    }

    pub fn payload(&self, id: &str) -> Result<Vec<u8>> {
        if !valid_id(id) || !self.contains(id) {
            return Err("找不到已导入的角色。".into());
        }
        let root = self.directory(false)?;
        let core = verified_core(&root.join(CORE_NAME))
            .map_err(|_| "请先安装支持的 Live2D Cubism Core。")?;
        let path = root.join(format!("{id}.avatar"));
        read_header(&path)?;
        let length = file_size(&path, MAX_MODEL + MAX_HEADER + 4)?;
        let mut payload = Vec::with_capacity(4 + core.len() + length as usize);
        payload.extend_from_slice(&(core.len() as u32).to_le_bytes());
        payload.extend_from_slice(&core);
        let start = payload.len();
        File::open(path)
            .and_then(|file| file.take(length + 1).read_to_end(&mut payload))
            .map_err(|_| "无法读取本机角色。")?;
        if payload.len() - start != length as usize {
            return Err("本机角色资源在读取时发生变化。".into());
        }
        Ok(payload)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn source(folder: &Path, texture: &str, edge: u32) -> PathBuf {
        fs::create_dir_all(folder.join("贴图")).unwrap();
        let entrance = folder.join("小角色.model3.json");
        fs::write(folder.join("角色.moc3"), b"MOC3 model fixture").unwrap();
        let mut png = PNG_HEADER.to_vec();
        png.extend_from_slice(&edge.to_be_bytes());
        png.extend_from_slice(&edge.to_be_bytes());
        fs::write(folder.join("贴图").join("00.png"), png).unwrap();
        fs::write(&entrance, serde_json::to_vec(&serde_json::json!({
            "Version": 3,
            "FileReferences": { "Moc": "角色.moc3", "Textures": [texture] },
            "Groups": [{ "Target": "Parameter", "Name": "LipSync", "Ids": ["ParamMouthOpenY"] }],
        })).unwrap()).unwrap();
        entrance
    }

    #[test]
    fn imports_multiple_models_and_removes_only_the_managed_copy() {
        let temp = tempfile::tempdir().unwrap();
        let entrance = source(&temp.path().join("源模型"), "贴图\\00.png", 8192);
        let second = source(&temp.path().join("第二套"), "./贴图/00.png", 1);
        let mut library = Library::open(temp.path());
        library.import(&entrance).unwrap();
        library.import(&second).unwrap();
        let mut reopened = Library::open(temp.path());
        assert_eq!(reopened.catalog.characters.len(), 2);
        assert_eq!(reopened.catalog.characters[0].name, "小角色");
        let id = reopened.catalog.characters[0].id.clone();
        let package = reopened
            .directory(false)
            .unwrap()
            .join(format!("{id}.avatar"));
        assert_eq!(read_header(&package).unwrap().lipsync, ["ParamMouthOpenY"]);
        assert!(reopened.payload(&id).unwrap_err().contains("Cubism Core"));
        reopened.remove(&id).unwrap();
        assert!(!package.exists());
        assert!(entrance.is_file() && second.is_file());
        assert_eq!(Library::open(temp.path()).catalog.characters.len(), 1);
    }

    #[test]
    fn refuses_missing_escaping_or_remote_resources_and_unknown_scripts() {
        let temp = tempfile::tempdir().unwrap();
        let mut library = Library::open(temp.path());
        for reference in [
            "贴图/不存在.png",
            "../外部.png",
            "C:/private.png",
            "https://example.test/remote.png",
            "贴图/../../逃逸.png",
        ] {
            let entrance = source(&temp.path().join("源模型"), reference, 1);
            assert!(library.import(&entrance).is_err(), "{reference}");
        }
        let oversized = source(&temp.path().join("源模型"), "贴图/00.png", 8193);
        assert!(library.import(&oversized).is_err());
        assert!(library.catalog.characters.is_empty());
        assert!(!library.root.exists());
        assert!(library.remove("../settings.json").is_err());
        let script = temp.path().join(CORE_NAME);
        fs::write(&script, b"var Live2DCubismCore = {};").unwrap();
        assert!(library.install_core(&script).is_err());
        assert!(!library.catalog.core_ready);
        assert!(!library.root.exists());
    }
}
