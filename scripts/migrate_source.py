import argparse
import hashlib
import json
from pathlib import Path
import re
import shutil
import subprocess
import sys


ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from core.secrets import scrub


EXACT = (
    'main.py', 'dy_pb2.py', 'ks_pb2.py', 'kuaishou_pb2.py', 'tools/caption_printer.py',
    'tools/songroom_lipsync.py', 'dy.proto', 'ks.proto', 'vendor/blivedm/LICENSE',
    'vendor/blivedm/README.md', 'sensevoice/LICENSE', 'sensevoice/model.py',
    'data/badwords.txt', 'data/违禁拼音.txt', 'data/keyboard.txt', 'data/edge-tts-voice-list.txt',
    'data/抖音礼物价格表.json', 'data/tiktok礼物价格表.json',
    'webui_app/stage_settings.py',
)
TREES = ('utils', 'protobuf', 'vendor/blivedm/blivedm', 'game')
MODEL_DEMOS = {
    'utils/gpt_model/anythingllm.py', 'utils/gpt_model/dify.py',
    'utils/gpt_model/volcengine.py', 'utils/gpt_model/zhipu.py',
}
MAIN_GUARD = re.compile(rb'''(?m)^if __name__ == ['"]__main__['"]:\r?$''')
UNEXPECTED = re.compile(rb'(?:sk-[A-Za-z0-9_-]{24,}|app-[A-Za-z0-9_-]{24,}|gh[pousr]_[A-Za-z0-9]{24,}|-----BEGIN [A-Z ]*PRIVATE KEY-----)')


def disabled_defaults(value):
    if isinstance(value, dict):
        for key, item in value.items():
            if key in {'enable', 'auto_run', 'direct_run_talk', 'key_listener_enable'} and isinstance(item, bool):
                value[key] = False
            else:
                disabled_defaults(item)
    elif isinstance(value, list):
        for item in value:
            disabled_defaults(item)
    return value


def migrate(source):
    if source == ROOT or ROOT.is_relative_to(source) or not (source / 'main.py').is_file():
        raise ValueError('Choose the read-only legacy project directory')
    if (ROOT / 'engine' / 'main.py').exists():
        raise ValueError('The engine is already migrated; never replace the destination automatically')
    candidates = {source / relative for relative in EXACT}
    for tree in TREES:
        candidates.update((source / tree).rglob('*.py'))
    candidates = sorted(path for path in candidates if path.is_file() and '__pycache__' not in path.parts)
    source_hashes = {}
    sanitized_sources = {}
    for path in candidates:
        relative = path.relative_to(source).as_posix()
        if not path.resolve().is_relative_to(source):
            raise ValueError(f'Manual review required: {relative}')
        original = path.read_bytes()
        clean = MAIN_GUARD.split(original, maxsplit=1)[0] if relative in MODEL_DEMOS else original
        if UNEXPECTED.search(clean):
            raise ValueError(f'Manual review required: {relative}')
        source_hashes[relative] = hashlib.sha256(original).hexdigest()
        sanitized_sources[path] = clean
    for path in candidates:
        relative = path.relative_to(source)
        if relative.as_posix() == 'webui_app/stage_settings.py':
            target = ROOT / 'core' / 'stage_validation.py'
        else:
            target = ROOT / 'engine' / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(sanitized_sources[path])
    for name in ('LICENSE',):
        shutil.copyfile(source / name, ROOT / name)
    defaults = disabled_defaults(scrub(json.loads((source / 'config.example.json').read_text(encoding='utf-8-sig'))))
    defaults.update(platform='talk', room_display_id='', visual_body='other', chat_type='none', audio_synthesis_type='none')
    defaults['live2d'].update(enable=True, name='TideCue')
    defaults['play_audio'].update(enable=True, out_path='./out')
    defaults['web_captions_printer'].update(enable=True, api_ip_port='http://127.0.0.1:5500')
    defaults['openai'].update(api='https://open.bigmodel.cn/api/paas/v4/', api_key=[])
    defaults['deepseek']['api_key'] = []
    defaults['chatgpt']['preset'] = ''
    defaults['dify']['api_ip_port'] = ''
    defaults['multitts']['api_ip_port'] = ''
    defaults['index_tts']['prompt_audio'] = ''
    for mapping in defaults['key_mapping']['config']:
        if 'img_path' in mapping:
            mapping['img_path'] = []
    defaults['bgm']['sources'] = []
    defaults['talk']['show_chat_log'] = True
    defaults['webui']['local_dir_to_endpoint'] = {'enable': False, 'config': []}
    defaults['coordination_program'] = []
    defaults['trends_config'] = {'enable': False, 'path': []}
    for key in ('login',):
        defaults.pop(key, None)
    (ROOT / 'engine' / 'defaults.json').write_text(json.dumps(defaults, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    requirements = ROOT / 'requirements'
    requirements.mkdir(exist_ok=True)
    for file in sorted((source / 'requirements').glob('*.txt')):
        if file.name != 'core.lock.txt':
            shutil.copyfile(file, requirements / file.name)
    locked = (source / 'requirements' / 'core.lock.txt').read_text(encoding='utf-8')
    (requirements / 'core.lock.txt').write_text('\n'.join(line for line in locked.splitlines() if not line.startswith('nicegui==')) + '\n', encoding='utf-8')
    commit = subprocess.check_output(['git', '-C', str(source), 'rev-parse', 'HEAD'], text=True).strip()
    (ROOT / 'MIGRATION-SOURCE.json').write_text(json.dumps({
        'source': 'https://github.com/zbsdsb/dafeiyu-ai-vtuber',
        'upstream': 'https://github.com/Ikaros-521/AI-Vtuber',
        'head': commit, 'includes_reviewed_working_tree': True, 'source_sha256': source_hashes,
        'defaults': 'sanitized config.example.json; no user config copied',
    }, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('source', type=Path)
    migrate(parser.parse_args().source.resolve())
