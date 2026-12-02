"""直播画面设置：独立于后台配置，验证后原子保存。"""
import copy
import hashlib
import io
import json
import math
import os
import re
import tempfile
from dataclasses import dataclass
from pathlib import Path

from PIL import Image, UnidentifiedImageError


MAX_IMAGE_SIZE = 8 * 1024 * 1024
BUILTIN_BACKGROUNDS = {
    'portrait': 'assets/aquarium-portrait-20261028.png',
    'landscape': 'assets/aquarium-landscape-20261028.png',
}
DEFAULTS = {
    'version': 1,
    'portrait': {
        'background': BUILTIN_BACKGROUNDS['portrait'],
        'header': {'title': '潮汐直播间', 'show_usage': False},
        'model': {'x': -22, 'y': 500, 'scale': 1.25},
        'caption': {'x': 540, 'bottom': 145, 'width': 920, 'font_size': 40,
                    'color': '#f3fbff', 'background': '#05162a', 'opacity': 0.78},
    },
    'landscape': {
        'background': BUILTIN_BACKGROUNDS['landscape'],
        'header': {'title': '潮汐直播间', 'show_usage': False},
        'model': {'x': 510, 'y': -5, 'scale': 1.0},
        'caption': {'x': 960, 'bottom': 54, 'width': 1240, 'font_size': 36,
                    'color': '#f3fbff', 'background': '#05162a', 'opacity': 0.78},
    },
}
BACKGROUND_RE = re.compile(r'^assets/stage-backgrounds/[0-9a-f]{64}\.(png|jpg|webp)$')
COLOR_RE = re.compile(r'^#[0-9a-fA-F]{6}$')
LIMITS = {
    ('model', 'x'): (-2000, 4000), ('model', 'y'): (-2000, 4000),
    ('model', 'scale'): (0.2, 3), ('caption', 'x'): (-2000, 4000),
    ('caption', 'bottom'): (-1000, 2400), ('caption', 'width'): (150, 3000),
    ('caption', 'font_size'): (12, 150), ('caption', 'opacity'): (0, 1),
}


class StageSettingsError(ValueError):
    pass


class StageConflictError(StageSettingsError):
    pass


@dataclass(frozen=True)
class BackgroundImage:
    path: str
    content: bytes
    mime: str


def inspect_background(content):
    if not content or len(content) > MAX_IMAGE_SIZE:
        raise StageSettingsError('图片须小于 8 MB，且不能为空')
    try:
        with Image.open(io.BytesIO(content)) as image:
            kind = image.format
            width, height = image.size
            if kind not in ('PNG', 'JPEG', 'WEBP') or width > 8192 or height > 8192 or width * height > 40_000_000:
                raise StageSettingsError('请选择不超过 8192 像素、4000 万像素的 PNG、JPEG 或 WebP 图片')
            image.verify()
    except (UnidentifiedImageError, OSError, Image.DecompressionBombError) as error:
        raise StageSettingsError('图片无法读取或已损坏') from error
    ext, mime = {'PNG': ('png', 'image/png'), 'JPEG': ('jpg', 'image/jpeg'), 'WEBP': ('webp', 'image/webp')}[kind]
    digest = hashlib.sha256(content).hexdigest()
    return BackgroundImage(f'assets/stage-backgrounds/{digest}.{ext}', content, mime)


def normalize_settings(data):
    """补齐缺省值，同时保留未来可能加入的未知字段。"""
    if not isinstance(data, dict) or data.get('version', 1) != 1:
        raise StageSettingsError('画面设置格式或版本不受支持，请检查设置文件')
    result = copy.deepcopy(data)
    result['version'] = 1
    for layout in ('portrait', 'landscape'):
        panel = result.setdefault(layout, {})
        if not isinstance(panel, dict):
            raise StageSettingsError('画面设置格式不正确')
        panel.setdefault('background', DEFAULTS[layout]['background'])
        background = panel['background']
        if not isinstance(background, str) or (background not in BUILTIN_BACKGROUNDS.values() and not BACKGROUND_RE.fullmatch(background)):
            raise StageSettingsError('背景图片路径不受支持')
        header = panel.setdefault('header', {})
        if not isinstance(header, dict):
            raise StageSettingsError('顶部信息格式不正确')
        header.setdefault('title', DEFAULTS[layout]['header']['title'])
        header.setdefault('show_usage', DEFAULTS[layout]['header']['show_usage'])
        if (not isinstance(header['title'], str) or len(header['title']) > 20 or
                any(ord(char) < 32 or ord(char) == 127 for char in header['title'])):
            raise StageSettingsError('直播间标题最多 20 个字符，不能包含换行')
        if not isinstance(header['show_usage'], bool):
            raise StageSettingsError('Token 用量显示设置不正确')
        for group in ('model', 'caption'):
            values = panel.setdefault(group, {})
            if not isinstance(values, dict):
                raise StageSettingsError('画面设置格式不正确')
            for key, default in DEFAULTS[layout][group].items():
                value = values.setdefault(key, default)
                if (group, key) in LIMITS:
                    low, high = LIMITS[(group, key)]
                    if isinstance(value, bool) or not isinstance(value, (float, int)) or not math.isfinite(value) or not low <= value <= high:
                        raise StageSettingsError(f'{layout} 的 {key} 超出允许范围')
                elif not isinstance(value, str) or not COLOR_RE.fullmatch(value):
                    raise StageSettingsError('字幕颜色需要使用 #RRGGBB 格式')
    return result


def _read(path):
    try:
        return path.read_bytes()
    except FileNotFoundError:
        return None


class StageSettingsFile:
    def __init__(self, stage_root):
        self.root = Path(stage_root).resolve()
        self.path = self.root / 'stage-settings.json'
        self.raw = _read(self.path)

    def initial_data(self):
        if self.raw is None:
            return copy.deepcopy(DEFAULTS)
        try:
            return normalize_settings(json.loads(self.raw.decode('utf-8')))
        except (ValueError, UnicodeError) as error:
            raise StageSettingsError('画面设置文件无法读取，请检查后重新打开页面') from error

    def verify(self):
        if _read(self.path) != self.raw:
            raise StageConflictError('画面设置已被其他页面或程序修改，请刷新 WebUI 后再编辑')

    def write(self, data, backgrounds=()):
        validated = normalize_settings(data)
        self.verify()
        images = {image.path: image for image in backgrounds}
        for layout in ('portrait', 'landscape'):
            name = validated[layout]['background']
            if name in BUILTIN_BACKGROUNDS.values():
                continue
            path = self.root / name
            if not path.resolve().is_relative_to(self.root / 'assets'):
                raise StageSettingsError('背景图片目录不安全')
            image = images.get(name)
            if image is not None:
                if inspect_background(image.content).path != name:
                    raise StageSettingsError('背景图片内容与路径不匹配')
                path.parent.mkdir(parents=True, exist_ok=True)
                try:
                    with path.open('xb') as stream:
                        stream.write(image.content)
                        stream.flush()
                        os.fsync(stream.fileno())
                except FileExistsError:
                    if path.is_symlink() or hashlib.sha256(path.read_bytes()).hexdigest() != name.split('/')[-1].split('.')[0]:
                        raise StageSettingsError('背景图片文件已存在但内容不匹配')
            elif not path.is_file():
                raise StageSettingsError('背景图片不存在，请重新上传')
        contents = json.dumps(validated, indent=2, ensure_ascii=False).encode('utf-8')
        temporary = None
        try:
            with tempfile.NamedTemporaryFile('wb', dir=self.root, prefix='.stage-save-', suffix='.tmp', delete=False) as stream:
                temporary = stream.name
                stream.write(contents)
                stream.flush()
                os.fsync(stream.fileno())
            self.verify()
            os.replace(temporary, self.path)
            temporary = None
            self.raw = contents
        finally:
            if temporary and os.path.exists(temporary):
                os.unlink(temporary)
        return validated
