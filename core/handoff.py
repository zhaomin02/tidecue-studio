import json
from pathlib import Path
import re
import secrets
import shutil
import uuid

from core.stage import SIZE, url_picker
from core.storage import atomic_json, read_json


SDK = {'live2dcubismcore.js', 'bundle.songroom-lipsync.js'}
MODEL_SUFFIXES = {'.json', '.moc3', '.png', '.jpg', '.webp', '.wav', '.ogg'}
AVATAR_ID = re.compile(r'[0-9a-f]{32}\Z')


def import_avatar(home, path):
    root = Path(path).resolve()
    stub = (root / 'js' / 'model_name.js').resolve()
    if not stub.is_relative_to(root) or not stub.is_file() or stub.stat().st_size > 16384:
        raise ValueError('请选择包含 model_name.js 和 Live2D 模型的已授权舞台目录')
    match = re.search(r'\bmodel_name\s*=\s*["\']([\w -]{1,60})["\']\s*;', stub.read_text(encoding='utf-8-sig'))
    if not match:
        raise ValueError('找不到受支持的 Live2D 模型名称')
    name = match[1]
    model = (root / 'live2d-model' / name).resolve()
    entry = model / f'{name}.model3.json'
    if not model.is_relative_to(root) or not entry.is_file() or not isinstance(read_json(entry), dict):
        raise ValueError('找不到 Live2D 模型的 model3.json')
    items = [(root / 'js' / file).resolve() for file in sorted(SDK)]
    if not all(path.is_file() and path.is_relative_to(root) and 0 < path.stat().st_size <= 24 * 1024 * 1024 for path in items):
        raise ValueError('缺少授权的 Cubism 或旧舞台渲染脚本')
    items.extend(path for path in model.rglob('*') if path.is_file() and path.suffix.lower() in MODEL_SUFFIXES)
    if len(items) > 512 or any(not path.resolve().is_relative_to(root) for path in items):
        raise ValueError('素材文件太多，或包含目录之外的链接')
    if sum(path.stat().st_size for path in items) > 256 * 1024 * 1024:
        raise ValueError('素材总大小不能超过 256 MB')
    identifier = secrets.token_hex(16)
    destination = Path(home) / 'avatars' / identifier
    for item in items:
        target = destination / item.relative_to(root)
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(item, target)
    result = {'id': identifier, 'name': name}
    atomic_json(Path(home) / 'avatar.json', result)
    return result


def read_avatar(home):
    try:
        value = read_json(Path(home) / 'avatar.json', 16384)
        if AVATAR_ID.fullmatch(value['id']) and re.fullmatch(r'[\w -]{1,60}', value['name']):
            return value
    except (OSError, ValueError, TypeError, KeyError):
        pass
    return None


def export_collection(path, port, orientation):
    width, height = SIZE[orientation]
    location = url_picker(port, orientation)
    layout = '竖屏' if orientation == 'portrait' else '横屏'
    name = f'潮汐直播台 · {layout}'
    browser = f'潮汐舞台 · {width}×{height}'
    browser_id, scene_id = str(uuid.uuid4()), str(uuid.uuid4())
    item = {'name': browser, 'source_uuid': browser_id, 'id': 1, 'visible': True, 'locked': False,
            'rot': 0.0, 'pos': {'x': 0.0, 'y': 0.0}, 'scale': {'x': 1.0, 'y': 1.0}, 'align': 5,
            'bounds_type': 0, 'bounds_align': 0, 'bounds': {'x': 0.0, 'y': 0.0}}
    common = {'enabled': True, 'muted': False, 'volume': 1.0}
    sources = [{**common, 'name': browser, 'uuid': browser_id, 'id': 'browser_source', 'versioned_id': 'browser_source',
                'settings': {'is_local_file': False, 'url': location, 'width': width, 'height': height, 'shutdown': False}},
               {**common, 'name': name, 'uuid': scene_id, 'id': 'scene', 'versioned_id': 'scene',
                'settings': {'id_counter': 1, 'items': [item]}}]
    atomic_json(Path(path), {'name': name, 'current_scene': name, 'current_program_scene': name, 'scene_order': [{'name': name,
                'uuid': scene_id}], 'sources': sources, 'groups': [], 'transitions': [], 'current_transition': 'Fade', 'transition_duration': 300})
    return name
