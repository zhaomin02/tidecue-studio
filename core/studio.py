import base64
from collections import Counter
import json
import os
from pathlib import Path
import re
import shutil
import sqlite3
import subprocess
import sys
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

from core.session import Session, now
from core.stage import SIZE, url_picker
from core.storage import SAFE_BACKGROUND, Profile, atomic_bytes, atomic_json

BUILD = '1.0.0'
PROTOCOL = 1
WIRE_LIMIT = 16 * 1024 * 1024


class Studio:
    def __init__(self, home):
        self.profile = Profile(home)
        self.session = Session(home)
        from core.handoff import read_avatar
        self.session.avatar = read_avatar(home)
        self.update = {'state': 'unchecked'}
        self.last_check = None
        self.serial = None

    def snapshot(self, probe=False):
        profile = self.profile.public()
        if probe:
            self.last_check = (profile['revision'], self.session.phase, self.session.checks(profile, True))
        checks = self.last_check[2] if self.last_check and self.last_check[:2] == (profile['revision'], self.session.phase) else self.session.checks(profile)
        return {**profile, 'appVersion': BUILD, 'coreVersion': f'Python {sys.version.split()[0]} · {BUILD}',
                'session': self.session.snapshot(), 'checks': checks, 'avatar': self.session.avatar and self.session.avatar['name'],
                'update': self.update, 'backups': self.profile.list_backups(),
                'environment': {'python': '用户选定' if self.session.trusted_interpreter else '应用环境',
                                'ffmpeg': bool(shutil.which('ffmpeg'))}}

    def dispatch(self, op, payload):
        profile, session = self.profile, self.session
        if op == 'hello':
            if payload.get('protocol') != PROTOCOL:
                raise ValueError('桌面端与核心的协议版本不相容')
            return {'protocol': PROTOCOL, 'core': BUILD}
        if op == 'snapshot':
            return self.snapshot()
        if op == 'check':
            return self.snapshot(probe=True)
        if op == 'start':
            if self.serial:
                raise ValueError('请先关闭用于测试的串口，避免与主播引擎争用设备')
            session.start(profile)
        elif op == 'stop':
            session.stop()
        elif op == 'confirm_platform':
            if session.phase != 'local_ready':
                raise ValueError('本地主播尚未启动')
            session.confirmed = bool(payload['value'])
        elif op == 'pause':
            session.engine_command({'op': op, 'paused': bool(payload['paused'])})
        elif op == 'copy_pause':
            session.engine_command({'op': op, 'paused': bool(payload['paused'])})
        elif op in {'speak', 'simulate'}:
            text = str(payload['text']).strip()
            if not text or len(text) > 500:
                raise ValueError('请输入 1–500 个字符')
            if op == 'speak' and session.active.get('voice') == 'none':
                raise ValueError('当前未启用语音合成；请配置声音后重新启动')
            session.engine_command({'op': op, 'text': text})
        elif op == 'save_config':
            profile.save_config(payload['revision'], payload['config'], payload.get('secrets', []))
        elif op == 'save_stage':
            profile.save_stage(payload['revision'], payload['stage'])
        elif op == 'import_preview':
            return profile.preview_import(payload['path'])
        elif op == 'import_commit':
            session.ensure_idle()
            profile.commit_import(payload['token'], payload.get('keys') is True)
        elif op == 'background_import':
            return {'asset': profile.put_background(payload['path'])}
        elif op == 'background_read':
            name = payload['asset']
            if not SAFE_BACKGROUND.fullmatch(name):
                return None
            target = (profile.home / name).resolve()
            if not target.is_relative_to(profile.home / 'assets' / 'stage-backgrounds'):
                raise ValueError('背景目录不安全')
            with target.open('rb') as stream:
                data = stream.read(8 * 1024 * 1024 + 1)
            if len(data) > 8 * 1024 * 1024:
                raise ValueError('背景图片超过大小限制')
            mime = {'png': 'image/png', 'webp': 'image/webp', 'jpg': 'image/jpeg'}[target.suffix[1:]]
            return f'data:{mime};base64,{base64.b64encode(data).decode("ascii")}'
        elif op == 'backup':
            profile.backup()
        elif op == 'restore':
            session.ensure_idle()
            profile.restore(payload['name'])
        elif op == 'export_diagnostics':
            checks = session.checks(profile.public())
            atomic_json(Path(payload['path']), {'app': BUILD, 'protocol': PROTOCOL, 'schema': profile.saved['schema'],
                                                'generated': now(), 'sessionPhase': session.phase,
                                                'checks': [{'label': row['label'], 'status': row['status']} for row in checks],
                                                'environment': self.snapshot()['environment']})
            return {'saved': True}
        elif op == 'online_test':
            kind = payload.get('kind')
            if kind not in {'model', 'voice'} or payload.get('confirmed') is not True:
                raise ValueError('请先确认进行真实联网测试；服务可能计费')
            session.online_test(profile.effective(), kind, profile.saved['revision'])
        elif op == 'copy_render':
            text = payload.get('text')
            if payload.get('confirmed') is not True or not isinstance(text, str) or not 0 < len(text.strip()) <= 1800:
                raise ValueError('请确认联网后合成 1–1800 字的文案')
            session.online_test(profile.effective(), 'copy', profile.saved['revision'], text.strip())
        elif op == 'copy_audio_save':
            audio = session.test.get('audio')
            if session.test.get('kind') != 'copy' or not audio or audio['mime'] != 'audio/wav':
                raise ValueError('尚无已合成的 WAV 文案')
            status = Path(payload['path'])
            if status.suffix.lower() != '.wav':
                raise ValueError('请选择 .wav 文件')
            atomic_bytes(status, base64.b64decode(audio['bytes'], validate=True))
            return {'saved': True}
        elif op == 'test_audio':
            return session.test.get('audio')
        elif op == 'source':
            orientation = payload['orientation']
            port = session.active.get('port', profile.saved['config']['live2d']['port']) if session.source_url else profile.saved['config']['live2d']['port']
            width, height = SIZE[orientation]
            return {'url': url_picker(port, orientation), 'width': width, 'height': height, 'active': bool(session.source_url)}
        elif op == 'export_obs':
            from core.handoff import export_collection
            port = session.active['port'] if session.source_url else profile.saved['config']['live2d']['port']
            return {'collection': export_collection(payload['path'], port, payload['orientation'])}
        elif op == 'import_avatar':
            session.ensure_idle()
            from core.handoff import import_avatar
            session.avatar = import_avatar(profile.home, payload['path'])
        elif op == 'read_copy':
            path = Path(payload['path'])
            if path.suffix.lower() != '.txt':
                raise ValueError('请选择 UTF-8 文案文本文件')
            with path.open('rb') as stream:
                raw = stream.read(262145)
            if len(raw) > 262144:
                raise ValueError('文案文件不得超过 256 KB')
            return {'text': raw.decode('utf-8-sig')}
        elif op == 'write_copy':
            text = payload.get('text')
            path = Path(payload['path'])
            if not isinstance(text, str) or len(text.encode('utf-8')) > 262144 or path.suffix.lower() != '.txt':
                raise ValueError('请保存 UTF-8 文案文本；上限 256 KB')
            atomic_bytes(path, text.encode('utf-8'))
            return {'saved': True}
        elif op == 'serial_list':
            from serial.tools.list_ports import comports
            return {'ports': sorted(item.device for item in comports()), 'active': self.serial.port if self.serial else ''}
        elif op == 'serial_open':
            import serial
            from serial.tools.list_ports import comports
            session.ensure_idle()
            selected = payload.get('port', '')
            baud = payload.get('baud')
            if selected not in {item.device for item in comports()} or baud not in {9600, 19200, 38400, 57600, 115200}:
                raise ValueError('请选择检测到的串口和标准波特率')
            if self.serial:
                self.serial.close()
                self.serial = None
            self.serial = serial.Serial(selected, baudrate=baud, timeout=1, write_timeout=1)
            return {'active': self.serial.port}
        elif op == 'serial_close':
            if self.serial:
                self.serial.close()
                self.serial = None
            return {'active': ''}
        elif op == 'serial_send':
            if not self.serial or not self.serial.is_open:
                raise ValueError('请先打开串口')
            source = str(payload.get('text', ''))
            if len(source) > 8192:
                raise ValueError('测试数据不能超过 4096 字节')
            data = bytes.fromhex(source) if payload.get('format') == 'hex' else source.encode('ascii')
            if not 0 < len(data) <= 4096:
                raise ValueError('请填写 1–4096 字节的测试数据')
            return {'bytes': self.serial.write(data)}
        elif op == 'updates':
            self.update = self.check_updates()
        elif op == 'analytics':
            return self.analytics(payload.get('ranking', 'integral'))
        elif op == 'alternate_python':
            session.ensure_idle()
            target = Path(payload['path']).resolve() if payload.get('path') else None
            if target:
                if target.name.lower() != 'python.exe' or not target.is_file():
                    raise ValueError('请选择受信任环境的 python.exe')
                result = subprocess.run([str(target), '-I', '-c', "import struct,sys,PIL,pygame; print(sys.version_info[:2] == (3,11) and struct.calcsize('P') == 8)"],
                                        capture_output=True, timeout=8, check=False,
                                        creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
                if result.returncode or not result.stdout.strip().endswith(b'True'):
                    raise ValueError('需要带核心依赖的 Python 3.11 x64；当前环境未切换')
            session.trusted_interpreter = str(target) if target else None
        elif op == 'shutdown':
            if self.serial:
                self.serial.close()
            session.cancel.set()
            session.cleanup()
            return True
        else:
            raise ValueError('不支持的本地操作')
        return self.snapshot()

    def analytics(self, ranking):
        rankings = {'integral', 'view_num', 'sign_num', 'total_price'}
        if ranking not in rankings:
            raise ValueError('不支持的榜单类型')
        configured = self.profile.saved['config'].get('database', {}).get('path', '')
        target = (self.session.run_dir / configured).resolve()
        if not target.is_file() or not target.is_relative_to(self.session.run_dir):
            return {'available': False, 'counters': {}}
        try:
            with sqlite3.connect(target.as_uri() + '?mode=ro', uri=True, timeout=1) as db:
                tables = {row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
                queries = {'弹幕': 'danmu', '礼物': 'gift', '积分': 'integral', '进场': 'entrance'}
                scores = db.execute(f'SELECT username, {ranking} FROM integral ORDER BY {ranking} DESC LIMIT 12').fetchall() if 'integral' in tables else []
                gifts = db.execute('SELECT gift_name, SUM(gift_num) FROM gift GROUP BY gift_name ORDER BY SUM(gift_num) DESC LIMIT 12').fetchall() if 'gift' in tables else []
                terms = Counter()
                if 'danmu' in tables:
                    import jieba
                    for (text,) in db.execute('SELECT substr(content, 1, 600) FROM danmu ORDER BY rowid DESC LIMIT 1000'):
                        terms.update(term for term in jieba.cut(text) if len(term) >= 2 and term.isalnum())
                redact = lambda rows: [[self.public_chart_label(label), value] for label, value in rows]
                return {'available': True, 'counters': {label: db.execute(f'SELECT COUNT(*) FROM {table}').fetchone()[0]
                                                       for label, table in queries.items() if table in tables},
                        'scores': redact(scores), 'gifts': redact(gifts), 'words': redact(terms.most_common(18))}
        except sqlite3.Error:
            return {'available': False, 'counters': {}}

    def public_chart_label(self, value):
        from core.secrets import redact_text
        return redact_text(value, self.session.sensitive)[:80]

    def check_updates(self):
        try:
            request = Request('https://api.github.com/repos/Wangzhaomin123/tidecue-studio/releases/latest',
                              headers={'User-Agent': f'TideCueStudio/{BUILD}', 'Accept': 'application/vnd.github+json'})
            with urlopen(request, timeout=6) as response:
                data = json.loads(response.read(512 * 1024))
            version = data.get('tag_name', '')
            if not re.fullmatch(r'v?\d+\.\d+\.\d+', version) or data.get('prerelease') or data.get('draft'):
                return {'state': 'unavailable', 'detail': '未找到可识别的稳定发行版', 'checkedAt': now()}
            update = tuple(map(int, version.removeprefix('v').split('.'))) > tuple(map(int, BUILD.split('.')))
            return {'state': 'available' if update else 'current', 'version': version, 'checkedAt': now()}
        except HTTPError as error:
            return {'state': 'unavailable', 'detail': '发布仓库暂无可见稳定版' if error.code == 404 else '无法检查版本，请稍后重试', 'checkedAt': now()}
        except (URLError, OSError, ValueError):
            return {'state': 'unavailable', 'detail': '无法连接 GitHub；不影响本地使用', 'checkedAt': now()}


def run(home):
    studio = Studio(home)
    try:
        while raw := sys.stdin.buffer.readline(WIRE_LIMIT + 1):
            if len(raw) > WIRE_LIMIT:
                break
            request = None
            try:
                request = json.loads(raw)
                if not isinstance(request.get('id'), int) or not isinstance(request.get('op'), str) or not isinstance(request.get('payload'), dict):
                    raise ValueError('本地控制请求无效')
                result = studio.dispatch(request['op'], request['payload'])
                message = {'id': request['id'], 'ok': True, 'result': result}
            except (OSError, TypeError, ValueError, KeyError, AttributeError, subprocess.TimeoutExpired) as error:
                if isinstance(error, ValueError) and type(error) is ValueError:
                    from core.secrets import redact_text
                    detail = redact_text(error, studio.session.sensitive)[:400]
                else:
                    detail = '本地操作未完成，请检查所选文件、配置或进程状态'
                message = {'id': request.get('id') if isinstance(request, dict) else None, 'ok': False, 'error': detail}
            print(json.dumps(message, ensure_ascii=True, allow_nan=False), flush=True)
            if isinstance(request, dict) and request.get('op') == 'shutdown':
                break
    finally:
        studio.session.cancel.set()
        studio.session.cleanup()


if __name__ == '__main__':
    run(Path(os.environ.get('TIDECUE_HOME') or Path(os.environ['LOCALAPPDATA']) / 'TideCueStudio'))
