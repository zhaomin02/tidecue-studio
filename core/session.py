import copy
import datetime
import json
import os
from pathlib import Path
import secrets
import shutil
import socket
import subprocess
import sys
import threading
import time
from collections import deque

from core.secrets import redact_text, scrub, secret_values
from core.storage import ROOT, read_json, safe_url

ENGINE = ROOT / 'engine'
sys.path.insert(0, str(ENGINE))
from utils.llm_profile import validate_llm_profile
from utils.platforms import PLATFORM_LISTENERS


def tcp(port):
    try:
        with socket.create_connection(('127.0.0.1', port), timeout=.20):
            return True
    except OSError:
        return False


def now():
    return datetime.datetime.now(datetime.timezone.utc).isoformat(timespec='seconds')


def built_in_captions(config):
    caption = config['web_captions_printer']
    return caption['enable'] and caption['api_ip_port'].rstrip('/') in {'http://127.0.0.1:5500', 'http://localhost:5500'}


class Session:
    def __init__(self, home):
        self.home = Path(home)
        self.run_dir = self.home / 'runtime'
        self.lock = threading.RLock()
        self.phase = 'idle'
        self.detail = ''
        self.active = {}
        self.children = {}
        self.thread = None
        self.cancel = threading.Event()
        self.engine_ready = threading.Event()
        self.engine_message = ''
        self.paused = False
        self.last_comment = None
        self.listener_connected = False
        self.confirmed = False
        self.media_http = None
        self.logs = deque(maxlen=140)
        self.feed = deque(maxlen=80)
        self.caption = {}
        self.mouth = {}
        self.usage = {}
        self.stage_signals = {}
        self.sensitive = []
        self.test = {'phase': 'idle'}
        self.trusted_interpreter = None
        self.avatar = None

    @property
    def busy(self):
        return self.phase in {'starting', 'checking', 'local_ready', 'stopping'} or self.test['phase'] == 'testing'

    @property
    def source_url(self):
        return f"http://127.0.0.1:{self.active['port']}/Live2D/" if self.media_http and self.active else ''

    def log(self, detail, level='INFO'):
        with self.lock:
            self.logs.append({'at': now(), 'level': level, 'text': redact_text(detail, self.sensitive)[:1500]})

    def transition(self, phase, detail):
        with self.lock:
            self.phase, self.detail = phase, detail
        self.log(detail, 'ERROR' if phase in {'blocked', 'interrupted'} else 'INFO')

    def snapshot(self):
        with self.lock:
            return {'phase': self.phase, 'detail': self.detail, 'paused': self.paused, 'lastComment': self.last_comment,
                    'confirmed': self.confirmed, 'liveUrl': self.source_url, 'appliedRevision': self.active.get('revision'),
                    'appliedStageRevision': self.active.get('stageRevision'), 'logs': list(self.logs), 'feed': list(self.feed),
                    'usage': dict(self.usage), 'caption': self.caption.get('text', '') if time.time() - self.caption.get('at', 0) < 10 else '',
                    'test': {key: value for key, value in self.test.items() if key != 'audio'}}

    def checks(self, public, probe=False):
        config, paths = public['config'], public['credentialPaths']
        runtime = self.active if self.phase == 'local_ready' else {}
        checks = []

        def add(label, status, detail, destination, blocking=False):
            checks.append({'label': label, 'status': status, 'detail': detail, 'page': destination, 'blocking': blocking})

        chat_type = config['chat_type']
        model = ['deepseek', 'api_key'] if config['model_profile'] == 'deepseek' else ['openai', 'api_key']
        endpoint = config[model[0]].get('api')
        if chat_type == 'chatgpt' and (model not in paths or not safe_url(endpoint)):
            add('模型与人设', '缺少配置', '填写当前模型档案的地址和密钥', 'voice', True)
        else:
            add('模型与人设', '已配置' if chat_type != 'none' else '未启用', '配置检查不产生联网费用', 'voice')
        voice = config['audio_synthesis_type']
        if voice == 'fish_audio' and (['fish_audio', 'api_key'] not in paths or not config['fish_audio'].get('reference_id')):
            add('声音输出', '缺少配置', '填写 Fish API Key 和已授权音色 ID', 'voice', True)
        else:
            add('声音输出', '已配置' if voice != 'none' else '未启用', '开播前请在直播伴侣确认电脑声音', 'voice')
        platform = config['platform']
        valid_platform = platform == 'talk' or platform in PLATFORM_LISTENERS
        if not valid_platform:
            add('弹幕接入', '无效平台', '请选择支持的平台或本机模式', 'connect', True)
        elif platform == 'dy':
            reachable = tcp(8888) if probe and not self.listener_connected else False
            status = '已连接' if self.listener_connected else '端口可连接' if reachable else '待检查'
            add('弹幕接入', status, '请先手动启动信任的外部监听；收到真实消息后单独标记', 'connect', probe and not (self.listener_connected or reachable))
        else:
            add('弹幕接入', '本机模式' if platform == 'talk' else '已选择', '本机模式不会连接直播平台' if platform == 'talk' else '启动由已选适配器完成；等待真实事件', 'connect')
        stage_port = config['live2d']['port']
        occupied = probe and config['live2d']['enable'] and isinstance(stage_port, int) and runtime.get('port') != stage_port and tcp(stage_port)
        status = '端口冲突' if occupied else '未启用' if not config['live2d']['enable'] else '本机输出已启动' if runtime else '可准备'
        add('舞台与字幕', status, f'请检查舞台端口 {stage_port} 的占用；不会关闭外部程序' if occupied else '地址用于 OBS 浏览器来源', 'stage', occupied)
        if config.get('choose_song', {}).get('enable') and not shutil.which('ffmpeg'):
            add('点歌依赖', '需 FFmpeg', 'FFmpeg 未在 PATH 上；点歌读时长或切歌可能不可用', 'system')
        return checks

    def ensure_idle(self):
        if self.busy or (self.thread is not None and self.thread.is_alive()):
            raise ValueError('请先停止主播或等待当前操作完成')

    def start(self, profile):
        with self.lock:
            self.ensure_idle()
            if profile.recovery:
                raise ValueError(profile.recovery)
            public = profile.public()
            config = profile.effective()
            self.cancel.clear()
            self.engine_ready.clear()
            self.engine_message = ''
            self.paused, self.confirmed, self.last_comment = False, False, None
            self.caption, self.mouth, self.usage = {}, {}, {}
            self.feed.clear()
            self.listener_connected = False
            self.stage_signals.clear()
            self.active.clear()
            self.transition('checking', '正在检查本地引擎和外部依赖…')
            self.thread = threading.Thread(target=self.launch, args=(public, config), name='live-launch', daemon=True)
            self.thread.start()
        return self.snapshot()

    def prepare_paths(self):
        for directory in ('log', 'out', 'out/songroom', 'data', 'song', 'cookie'):
            (self.run_dir / directory).mkdir(parents=True, exist_ok=True)
        for asset in (ENGINE / 'data').iterdir():
            if asset.is_file() and not (self.run_dir / 'data' / asset.name).exists():
                shutil.copyfile(asset, self.run_dir / 'data' / asset.name)
        for name in ('caption-last.json', 'mouth.json'):
            (self.run_dir / 'out' / 'songroom' / name).unlink(missing_ok=True)

    def spawn(self, name, args, initial=None, env=None):
        interpreter = self.trusted_interpreter or sys.executable
        child_env = {**os.environ, 'PYTHONUNBUFFERED': '1', 'PYTHONIOENCODING': 'utf-8', 'PYTHONUTF8': '1',
                     'PYTHONDONTWRITEBYTECODE': '1', 'PYTHONPATH': str(ROOT), 'TIDECUE_RUN_DIR': str(self.run_dir),
                     'OPENBLAS_NUM_THREADS': '1', 'OMP_NUM_THREADS': '1', 'PYGAME_HIDE_SUPPORT_PROMPT': '1', **(env or {})}
        for variable in ('PYTHONHOME', 'OPENAI_API_KEY', 'FISH_API_KEY', 'DEEPSEEK_API_KEY'):
            child_env.pop(variable, None)
        if self.cancel.is_set():
            raise RuntimeError('操作已取消')
        process = subprocess.Popen([interpreter, '-u', *args], cwd=self.run_dir, env=child_env, stdin=subprocess.PIPE,
                                   stdout=subprocess.PIPE, stderr=subprocess.PIPE, encoding='utf-8', errors='replace',
                                   creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0), bufsize=1)
        with self.lock:
            self.children[name] = process
        if initial is not None:
            self.send(process, initial)
        for stream, structured in [(process.stdout, True), (process.stderr, False)]:
            threading.Thread(target=self.read_worker, args=(name, stream, structured), daemon=True).start()
        return process

    @staticmethod
    def send(process, value):
        process.stdin.write(json.dumps(value, ensure_ascii=True, allow_nan=False) + '\n')
        process.stdin.flush()

    def read_worker(self, name, stream, structured):
        try:
            for line in stream:
                event = None
                if structured:
                    try:
                        event = json.loads(line)
                    except (ValueError, TypeError):
                        pass
                if isinstance(event, dict) and event.get('event'):
                    self.event(name, event)
                elif line.strip():
                    self.log(line.strip())
        finally:
            stream.close()

    def event(self, name, event):
        kind = event['event']
        with self.lock:
            if name != 'engine' and name not in {'test', 'caption'}:
                return
            if kind == 'engine_ready':
                self.engine_ready.set()
            elif kind == 'engine_blocked':
                self.engine_message = event.get('detail', '主播初始化失败')
                self.log(self.engine_message, 'ERROR')
            elif kind == 'log':
                self.log(event.get('text', ''), event.get('level', 'INFO'))
            elif kind in {'comment', 'reply'}:
                origin = event.get('platform', '')
                simulated = bool(event.get('simulated')) or origin in {'', 'desktop', 'talk'}
                if kind == 'comment' and not simulated and origin == self.active.get('platform'):
                    self.last_comment = now()
                self.feed.append({'kind': kind, 'speaker': event.get('speaker', ''), 'text': event.get('text', ''),
                                  'simulated': simulated, 'at': now()})
            elif kind == 'CAPTION_RECEIVED':
                self.caption = {'text': redact_text(event.get('text', ''), self.sensitive), 'at': event.get('at', time.time()), 'id': event.get('id', 0)}
            elif kind == 'listener':
                self.listener_connected = bool(event['connected'])
            elif kind == 'THINKING':
                self.stage_signals.update(thinking=bool(event.get('on')), thinkingAt=time.time())
            elif kind == 'EFFECT':
                self.stage_signals['effect'] = {'name': event.get('name'), 'at': event.get('at'), 'seq': event.get('seq')}
            elif kind == 'paused':
                self.paused = bool(event['paused'])
            elif kind == 'usage':
                self.usage = event['usage']
            elif kind in {'test_complete', 'test_failed'}:
                self.test = {**self.test, **{key: event[key] for key in ('detail', 'audio') if key in event},
                             'phase': 'success' if kind == 'test_complete' else 'failed'}

    def wait(self, child, predicate, label, timeout=25):
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            if self.cancel.wait(.12) or child.poll() is not None:
                raise RuntimeError(f'{label}未启动或已退出；请查看日志')
            if predicate():
                return
        raise RuntimeError(f'{label}未在限时内就绪；请检查依赖后重试')

    def launch(self, public, config):
        try:
            self.sensitive = [item for value in self.extract_secrets(config).values() for item in secret_values(value)]
            blocking = [row['detail'] for row in self.checks(public, probe=True) if row['blocking']]
            model_error = validate_llm_profile(config)
            if blocking or model_error:
                raise RuntimeError('；'.join(dict.fromkeys(blocking + ([model_error] if model_error else []))))
            if self.cancel.is_set():
                return
            self.prepare_paths()
            self.transition('starting', '正在启动主播、字幕与画面…')
            with self.lock:
                self.active = {'revision': public['revision'], 'stageRevision': public['stageRevision'],
                               'port': config['live2d']['port'], 'platform': config['platform'], 'stage': public['stage'],
                               'voice': config['audio_synthesis_type']}
            if config['live2d']['enable']:
                from core.stage import start_output
                self.media_http = start_output(self, self.active['port'])
            media_env = {}
            if built_in_captions(config):
                if tcp(5500):
                    raise RuntimeError('字幕端口 5500 已占用；请在外部工具中检查或配置字幕服务')
                token = secrets.token_urlsafe(32)
                self.sensitive.append(token)
                media_env = {'TIDECUE_CAPTION_TOKEN': token}
                captions = self.spawn('caption', [str(ENGINE / 'tools' / 'caption_printer.py')], env=media_env)
                self.wait(captions, lambda: tcp(5500), '字幕服务', 6)
            engine = self.spawn('engine', ['-m', 'core.engine_worker'], {'config': self.runtime_config(config)}, env=media_env)
            try:
                self.wait(engine, self.engine_ready.is_set, '主播引擎', 55)
            except RuntimeError as error:
                raise RuntimeError(self.engine_message or str(error)) from error
            if os.name == 'nt' and config['live2d']['enable']:
                lipsync = self.spawn('mouth', [str(ENGINE / 'tools' / 'songroom_lipsync.py')], env={'TIDECUE_ENGINE_PID': str(engine.pid)})
                self.wait(lipsync, lambda: (self.run_dir / 'out/songroom/mouth.json').is_file(), '口型采样', 8)
            if self.cancel.is_set():
                return
            self.transition('local_ready', '本地主播已启动。请检查声音与画面，再在直播伴侣手动发布。')
            last_usage = 0
            while not self.cancel.wait(.25):
                for name, child in tuple(self.children.items()):
                    if child.poll() is not None:
                        raise RuntimeError(f'{name} 进程已退出；检查日志后可重试。')
                if time.monotonic() - last_usage > 4:
                    last_usage = time.monotonic()
                    self.send(engine, {'op': 'usage'})
        except (ValueError, RuntimeError, OSError, TypeError) as error:
            if not self.cancel.is_set():
                self.transition('interrupted' if self.phase == 'local_ready' else 'blocked', redact_text(error, self.sensitive))
        finally:
            self.cleanup()
            if self.cancel.is_set():
                self.transition('idle', '本地主播已停止；直播平台未被操作。')

    def runtime_config(self, config):
        runtime = copy.deepcopy(config)
        runtime['play_audio']['out_path'] = str(self.run_dir / 'out')
        runtime['webui']['local_dir_to_endpoint']['enable'] = False
        runtime['trends_config']['enable'] = False
        runtime['visual_body'] = '其他' if runtime['visual_body'] == 'other' else runtime['visual_body']
        for directory in ('bgm_cache', 'out/copywriting'):
            (self.run_dir / directory).mkdir(parents=True, exist_ok=True)
        for name in ('web_captions_printer',):
            if runtime[name].get('enable') and not safe_url(runtime[name].get('api_ip_port')):
                raise ValueError('字幕服务地址不正确')
        return runtime

    @staticmethod
    def extract_secrets(config):
        output = {}
        scrub(config, removed=output)
        return output

    def cleanup(self):
        with self.lock:
            children, self.children = self.children, {}
            media, self.media_http = self.media_http, None
            self.confirmed = False
            self.paused = False
            self.listener_connected = False
        for process in reversed(list(children.values())):
            if process.poll() is None:
                try:
                    process.terminate()
                    process.wait(timeout=2)
                except (OSError, subprocess.TimeoutExpired):
                    process.kill()
            process.stdin.close()
        if media:
            media.shutdown()
            media.server_close()

    def stop(self):
        if self.thread is not None and self.thread.is_alive() and self.test['phase'] != 'testing':
            self.cancel.set()
            self.transition('stopping', '正在停止本应用启动的组件…')
        return self.snapshot()

    def engine_command(self, command):
        with self.lock:
            child = self.children.get('engine')
            if self.phase != 'local_ready' or child is None or child.poll() is not None:
                raise ValueError('请先启动本地主播')
            self.send(child, command)

    def online_test(self, config, kind, revision, text=None):
        self.ensure_idle()
        self.cancel.clear()
        if kind == 'model' and (config['chat_type'] != 'chatgpt' or validate_llm_profile(config)):
            raise ValueError('请保存有效的 OpenAI 兼容或 DeepSeek 档案后测试')
        if kind in {'voice', 'copy'} and config['audio_synthesis_type'] not in {'fish_audio', 'edge-tts'}:
            raise ValueError('请保存 Fish Audio 或 Edge TTS 配置后试听')
        self.test = {'phase': 'testing', 'kind': kind, 'revision': revision, 'detail': '正在等待服务响应…'}
        self.sensitive = [item for value in self.extract_secrets(config).values() for item in secret_values(value)]

        def test_run():
            try:
                self.prepare_paths()
                arguments = {'config': self.runtime_config(config), 'mode': kind}
                if text is not None:
                    arguments['text'] = text
                child = self.spawn('test', ['-m', 'core.engine_worker'], arguments)
                child.wait(timeout=50)
                deadline = time.monotonic() + 0.5
                while self.test['phase'] == 'testing' and time.monotonic() < deadline:
                    time.sleep(.04)
                if self.test['phase'] == 'testing':
                    self.test.update(phase='failed', detail='测试进程未返回结果，请检查依赖。')
            except (OSError, ValueError, subprocess.TimeoutExpired):
                self.test.update(phase='failed', detail='测试未完成，请检查依赖、网络或服务响应。')
            finally:
                self.cleanup()

        self.thread = threading.Thread(target=test_run, name='provider-test', daemon=True)
        self.thread.start()
        return self.snapshot()
