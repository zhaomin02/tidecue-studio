import base64
from collections.abc import Sequence
import copy
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import subprocess
import tempfile
from urllib.parse import urlsplit

from core.secrets import name_key, scrub, secret_name, secret_values
from core.stage_validation import normalize_settings, inspect_background


ROOT = Path(__file__).resolve().parents[1]
VERS = 1
MAX_PROFILE = 4 * 1024 * 1024
CREDS_TO_IMPORT = {('openai', 'api_key'), ('deepseek', 'api_key'), ('fish_audio', 'api_key')}
RETIRED = {'login', 'webui', 'api_ip', 'api_port', 'trends_config', 'coordination_program'}
SAFE_BACKGROUND = re.compile(r'assets/stage-backgrounds/[0-9a-f]{64}\.(png|jpg|webp)\Z')
LEGACY_DATA_PATHS = {
    ('database', 'path'): 'data/data.db', ('play_audio', 'out_path'): './out',
    ('bgm', 'cache_dir'): 'bgm_cache', ('captions', 'file_path'): './log/captions.txt',
    ('captions', 'raw_file_path'): './log/captions-raw.txt', ('copywriting', 'audio_save_path'): './out/copywriting',
}


def read_json(path, limit=MAX_PROFILE):
    with path.open('rb') as stream:
        data = stream.read(limit + 1)
    if len(data) > limit:
        raise ValueError('文件过大，未读取')
    return json.loads(data.decode('utf-8-sig'), parse_constant=lambda _: None)


def atomic_bytes(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    descriptor, name = tempfile.mkstemp(dir=path.parent, prefix='.write-')
    try:
        with os.fdopen(descriptor, 'wb') as stream:
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(name, path)
    finally:
        Path(name).unlink(missing_ok=True)


def atomic_json(path, value):
    atomic_bytes(path, (json.dumps(value, ensure_ascii=False, allow_nan=False, indent=2) + '\n').encode('utf-8'))


def merge_known(defaults, source):
    if isinstance(defaults, dict) and isinstance(source, dict):
        return {key: merge_known(item, source[key]) if key in source else copy.deepcopy(item) for key, item in defaults.items()} | {
            key: copy.deepcopy(item) for key, item in source.items() if key not in defaults and key not in {'__proto__', 'constructor', 'prototype'}
        }
    if isinstance(defaults, bool):
        return source if isinstance(source, bool) else defaults
    if isinstance(defaults, (int, float)):
        return source if isinstance(source, (int, float)) and not isinstance(source, bool) else defaults
    if isinstance(defaults, list):
        if isinstance(source, str) and source.strip():
            return [source]
        return copy.deepcopy(source) if isinstance(source, list) else copy.deepcopy(defaults)
    if isinstance(defaults, str):
        return source if isinstance(source, str) else defaults
    return copy.deepcopy(defaults)


def lookup(value, path):
    for component in path:
        value = value[component]
    return value


def set_value(value, path, item):
    lookup(value, path[:-1])[path[-1]] = item


def safe_url(value):
    try:
        url = urlsplit(value)
        port = url.port
        return bool(url.scheme in {'http', 'https'} and url.hostname and not url.username and not url.password and not url.query and not url.fragment and (port is None or port > 0))
    except (ValueError, TypeError, AttributeError):
        return False


class NativeVault:
    def transform(self, action, raw):
        program = os.environ.get('TIDECUE_HOST_EXE')
        if not program:
            raise ValueError('请在桌面应用内管理 Windows 凭据')
        result = subprocess.run([program, '--vault', action], input=raw, capture_output=True, timeout=8,
                                creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0), check=False)
        if result.returncode or not result.stdout:
            raise ValueError('Windows 凭据库无法访问，请在原 Windows 用户下运行或重填密钥')
        return result.stdout

    def seal(self, values):
        if not values:
            return ''
        raw = json.dumps([[list(path), value] for path, value in values.items()], ensure_ascii=False).encode()
        return base64.b64encode(self.transform('seal', raw)).decode('ascii')

    def open(self, sealed):
        if not sealed:
            return {}
        raw = self.transform('open', base64.b64decode(sealed, validate=True))
        return {tuple(path): value for path, value in json.loads(raw)}


class Profile:
    def __init__(self, home, vault=None):
        self.home = Path(home).resolve()
        self.file = self.home / 'profile.json'
        self.vault = vault or NativeVault()
        self.defaults = read_json(ROOT / 'engine' / 'defaults.json')
        self.pending = None
        self.recovery = ''
        if self.file.exists():
            try:
                self.saved = read_json(self.file)
                if self.saved['schema'] != VERS:
                    raise ValueError('配置由不同版本创建，请恢复匹配版本的备份')
                if not isinstance(self.saved['config'], dict) or not isinstance(self.saved['stage'], dict):
                    raise ValueError('用户配置损坏，请恢复备份')
            except (OSError, KeyError, ValueError, TypeError):
                self.recovery = '配置损坏或版本不兼容；文件未覆盖，请在「系统」恢复备份。'
                self.saved = self.initial()
        else:
            self.saved = self.initial()

    def initial(self):
        return {'schema': VERS, 'revision': 0, 'stageRevision': 0, 'config': copy.deepcopy(self.defaults),
                'stage': normalize_settings({}), 'vault': '', 'credentialPaths': [], 'configured': False}

    def public(self):
        data = {key: copy.deepcopy(value) for key, value in self.saved.items() if key != 'vault'}
        data['config'] = scrub(data['config'])
        data['recovery'] = self.recovery
        return data

    def credentials(self):
        return self.vault.open(self.saved['vault'])

    def effective(self):
        data = copy.deepcopy(self.saved['config'])
        for path, value in self.credentials().items():
            try:
                set_value(data, path, value)
            except (KeyError, IndexError, TypeError):
                continue
        return data

    def write(self, value, restore=False):
        if self.recovery and not restore:
            raise ValueError(self.recovery)
        atomic_json(self.file, value)
        self.saved = value
        self.recovery = ''

    def save_config(self, revision, config, edits: Sequence):
        if revision != self.saved['revision']:
            raise ValueError('配置已更改；请重新加载再保存')
        if not isinstance(config, dict) or not isinstance(edits, list) or len(edits) > 120:
            raise ValueError('配置格式不正确')
        clean = scrub(merge_known(self.defaults, config))
        for key in RETIRED:
            if key in self.defaults:
                clean[key] = copy.deepcopy(self.defaults[key])
            else:
                clean.pop(key, None)
        port = clean['live2d']['port']
        if not isinstance(port, int) or isinstance(port, bool) or not 1024 <= port <= 65535 or port == 5500:
            raise ValueError('舞台端口需为 1024–65535 的整数，且不能与字幕端口 5500 相同')
        for item in edits:
            if not isinstance(item, dict) or not isinstance(item.get('path'), list):
                raise ValueError('凭据格式不正确')
        previous = self.credentials() if edits or self.saved['credentialPaths'] else {}
        values = {}
        for path, value in previous.items():
            try:
                lookup(clean, path)
                if not any(isinstance(part, int) and lookup(clean, path[:index]) != lookup(self.saved['config'], path[:index])
                           for index, part in enumerate(path)):
                    values[path] = value
            except (KeyError, IndexError, TypeError):
                continue
        for item in edits:
            path = tuple(item['path'])
            if not path or not isinstance(path[-1], str) or not secret_name(path[-1]):
                raise ValueError('只能修改指定的凭据字段')
            try:
                old = lookup(clean, path)
            except (IndexError, KeyError, TypeError) as error:
                raise ValueError('找不到凭据字段') from error
            new = item.get('value')
            if not isinstance(new, str) or len(new) > 4096:
                raise ValueError('凭据格式不正确')
            if new.strip():
                values[path] = [key.strip() for key in new.splitlines() if key.strip()] if isinstance(old, list) else new.strip()
            else:
                values.pop(path, None)
        configured = clean['platform'] != 'talk' or clean['chat_type'] != 'none' or clean['audio_synthesis_type'] != 'none'
        self.write({**self.saved, 'revision': revision + 1, 'config': clean, 'vault': self.vault.seal(values),
                    'credentialPaths': [list(path) for path in values], 'configured': configured})
        return self.public()

    def save_stage(self, revision, stage):
        if revision != self.saved['stageRevision']:
            raise ValueError('画面设置已更改；请重新加载再保存')
        validated = normalize_settings(stage)
        for orientation in ('portrait', 'landscape'):
            asset = validated[orientation]['background']
            if SAFE_BACKGROUND.fullmatch(asset) and not (self.home / asset).is_file():
                raise ValueError('找不到所选背景图片，请重新导入')
        self.write({**self.saved, 'stageRevision': revision + 1, 'stage': validated})
        return self.public()

    def put_background(self, source):
        with Path(source).open('rb') as stream:
            image = inspect_background(stream.read(8 * 1024 * 1024 + 1))
        atomic_bytes(self.home / image.path, image.content)
        return image.path

    def preview_import(self, source):
        self.pending = None
        source = Path(source).resolve()
        original = read_json(source)
        if not isinstance(original, dict) or not set(original).intersection({'platform', 'chat_type', 'live2d', 'audio_synthesis_type'}):
            raise ValueError('请选择旧项目的配置 JSON（不是 Cookie、日志或舞台设置）')
        ignored = {}
        clean = merge_known(self.defaults, scrub(original, removed=ignored))
        for key in RETIRED:
            if key in self.defaults:
                clean[key] = copy.deepcopy(self.defaults[key])
            else:
                clean.pop(key, None)
        missing = []
        for key, value in tuple(clean.items()):
            self.rebase_paths(value, source.parent, (key,), missing)
        for path, replacement in LEGACY_DATA_PATHS.items():
            set_value(clean, path, replacement)
        for item in clean.get('coordination_program', []):
            if isinstance(item, dict):
                item['enable'] = False
        stage = None
        backgrounds = []
        stage_file = source.parent / 'Live2D' / 'stage-settings.json'
        if stage_file.is_file() and stage_file.resolve().is_relative_to(source.parent):
            try:
                stage = normalize_settings(read_json(stage_file))
                for orientation in ('portrait', 'landscape'):
                    name = stage[orientation]['background']
                    if SAFE_BACKGROUND.fullmatch(name):
                        candidate = (stage_file.parent / name).resolve()
                        if candidate.is_relative_to(stage_file.parent) and candidate.is_file():
                            with candidate.open('rb') as stream:
                                image = inspect_background(stream.read(8 * 1024 * 1024 + 1))
                            if image.path == name:
                                backgrounds.append(image)
                                continue
                        missing.append(f'舞台 · {orientation} · 自定义背景')
                        stage[orientation]['background'] = self.initial()['stage'][orientation]['background']
            except (ValueError, OSError, TypeError):
                stage = None
                missing.append('舞台设置无法读取或版本不兼容')
        token = secrets.token_urlsafe(24)
        allowed = {path: value for path, value in ignored.items() if path in CREDS_TO_IMPORT}
        self.pending = (token, self.saved['revision'], self.saved['stageRevision'], clean, stage, backgrounds, allowed)
        return {'token': token, 'migratable': [key for key in original if key in self.defaults and key not in RETIRED],
                'retired': sorted(RETIRED.intersection(original)), 'missing': missing,
                'secretCount': len(ignored), 'importableKeys': ['.'.join(path) for path in allowed], 'hasStage': stage is not None,
                'resetPaths': ['.'.join(path) for path in LEGACY_DATA_PATHS]}

    def rebase_paths(self, value, base, trail, missing):
        if isinstance(value, dict):
            for name, item in value.items():
                if isinstance(item, str) and name != 'api_ip_port' and (name.endswith(('_path', '_dir')) or name == 'file_path') and item and not item.startswith(('http://', 'https://')):
                    path = Path(item)
                    path = (base / path).resolve() if not path.is_absolute() else path
                    if not path.exists():
                        missing.append('.'.join(map(str, (*trail, name))))
                    elif path.resolve().is_relative_to(base):
                        value[name] = str(path)
                else:
                    self.rebase_paths(item, base, (*trail, name), missing)
        elif isinstance(value, list):
            for index, item in enumerate(value):
                self.rebase_paths(item, base, (*trail, index), missing)

    def commit_import(self, token, keep_keys=False):
        if self.pending is None or self.pending[0] != token:
            raise ValueError('请先预览所选配置，再确认导入')
        _, revision, stage_revision, config, stage, backgrounds, values = self.pending
        if revision != self.saved['revision'] or stage_revision != self.saved['stageRevision']:
            raise ValueError('配置已变更，请重新预览')
        self.backup()
        for image in backgrounds:
            atomic_bytes(self.home / image.path, image.content)
        values = values if keep_keys else {}
        self.write({**self.saved, 'revision': revision + 1, 'stageRevision': self.saved['stageRevision'] + int(stage is not None),
                    'config': config, 'stage': self.saved['stage'] if stage is None else stage,
                    'vault': self.vault.seal(values), 'credentialPaths': [list(path) for path in values], 'configured': True})
        self.pending = None
        return self.public()

    def list_backups(self):
        return sorted((path.name for path in (self.home / 'backups').glob('profile-*.json')), reverse=True)

    def backup(self):
        if self.recovery:
            raise ValueError(self.recovery)
        import datetime
        name = f"profile-{datetime.datetime.now(datetime.timezone.utc):%Y%m%d-%H%M%S}-{secrets.token_hex(3)}.json"
        atomic_json(self.home / 'backups' / name, self.saved)
        return name

    def restore(self, name):
        if name not in self.list_backups():
            raise ValueError('找不到备份')
        value = read_json(self.home / 'backups' / name)
        if value.get('schema') != VERS:
            raise ValueError('不能跨配置版本还原；请先用对应应用版本打开备份')
        if not self.recovery:
            self.backup()
        self.write({**value, 'revision': self.saved['revision'] + 1, 'stageRevision': self.saved['stageRevision'] + 1}, restore=True)
        return self.public()
