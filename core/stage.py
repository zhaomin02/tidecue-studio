from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import mimetypes
import json
from pathlib import Path
import re
import threading
import time
from urllib.parse import unquote, urlsplit

from core.storage import ROOT, SAFE_BACKGROUND, read_json


SIZE = {'landscape': (1920, 1080), 'portrait': (1080, 1920)}
FILES = {
    '/Live2D/studio.css': (ROOT / 'public/scene/studio.css', 'text/css; charset=utf-8'),
    '/Live2D/studio.js': (ROOT / 'public/scene/studio.js', 'text/javascript; charset=utf-8'),
    '/assets/tidefield.svg': (ROOT / 'public/assets/tidefield.svg', 'image/svg+xml'),
    '/assets/ray.svg': (ROOT / 'public/assets/ray.svg', 'image/svg+xml'),
}


def url_picker(port, orientation):
    if orientation not in SIZE or not isinstance(port, int) or not 1024 <= port <= 65535:
        raise ValueError('不支持的舞台方向或端口')
    return f'http://127.0.0.1:{port}/Live2D/stage-{orientation}.html'


def render(layout, avatar):
    template = (ROOT / 'public/scene/studio.html').read_text(encoding='utf-8')
    if avatar:
        template = template.replace('<div id="character">', '<div id="character" data-cubism="true"><canvas id="live2d" class="live2d" width="900" height="1040"></canvas>')
        template = template.replace('</body>', '<script src="./js/model_name.js"></script><script src="./js/live2dcubismcore.js"></script><script src="./js/bundle.songroom-lipsync.js"></script></body>')
    return template.replace('@@LAYOUT@@', layout).encode('utf-8')


def start_output(session, port):
    class StageServer(ThreadingHTTPServer):
        request_queue_size = 64

    class Output(BaseHTTPRequestHandler):
        def send_media(self, body, kind):
            self.send_response(200)
            self.send_header('Content-Type', kind)
            self.send_header('Content-Length', str(len(body)))
            self.send_header('X-Content-Type-Options', 'nosniff')
            self.send_header('Cache-Control', 'no-store')
            self.send_header('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'")
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self):
            accepted_host = {'127.0.0.1', 'localhost', f'127.0.0.1:{port}', f'localhost:{port}'}
            if self.headers.get('Host') not in accepted_host:
                self.send_error(403)
                return
            route = unquote(urlsplit(self.path).path)
            match = re.fullmatch('/Live2D/stage-(landscape|portrait)\\.html', route)
            if match:
                self.send_media(render(match[1], session.avatar), 'text/html; charset=utf-8')
                return
            if route == '/Live2D/studio-state.json':
                mouth = 0
                try:
                    data = read_json(session.run_dir / 'out/songroom/mouth.json', 16384)
                    if time.time() - float(data.get('updated_at', 0)) < 2:
                        mouth = min(1, max(0, float(data.get('peak', 0)) * 2.5))
                except (OSError, ValueError, TypeError, AttributeError):
                    pass
                with session.lock:
                    state = {'stage': session.active.get('stage'), 'usage': session.usage, 'mouth': mouth,
                             'caption': session.caption if time.time() - session.caption.get('at', 0) < 8 else {},
                             'thinking': session.stage_signals.get('thinking', False) and time.time() - session.stage_signals.get('thinkingAt', 0) < 25,
                             'effect': session.stage_signals.get('effect')}
                    raw = json.dumps(state, ensure_ascii=False, allow_nan=False).encode('utf-8')
                self.send_media(raw, 'application/json; charset=utf-8')
                return
            if route in FILES:
                target, mime = FILES[route]
            elif session.avatar and route == '/Live2D/js/model_name.js':
                name = json.dumps(session.avatar['name'], ensure_ascii=True)
                self.send_media(f'var model_name = {name};'.encode('ascii'), 'text/javascript; charset=utf-8')
                return
            elif session.avatar and (route in {'/Live2D/js/live2dcubismcore.js', '/Live2D/js/bundle.songroom-lipsync.js'}
                                     or route.startswith('/Live2D/live2d-model/')):
                root = session.home / 'avatars' / session.avatar['id']
                target = (root / route.removeprefix('/Live2D/')).resolve()
                if not target.is_relative_to(root) or not target.is_file():
                    self.send_error(404)
                    return
                mime = mimetypes.guess_type(target.name)[0] or 'application/octet-stream'
            else:
                asset = route.removeprefix('/Live2D/').removeprefix('/')
                if not SAFE_BACKGROUND.fullmatch(asset):
                    self.send_error(404)
                    return
                target = (session.home / asset).resolve()
                if not target.is_relative_to(session.home / 'assets' / 'stage-backgrounds'):
                    self.send_error(404)
                    return
                mime = {'png': 'image/png', 'webp': 'image/webp', 'jpg': 'image/jpeg'}[target.suffix[1:]]
            try:
                with target.open('rb') as stream:
                    raw = stream.read(24 * 1024 * 1024 + 1)
            except OSError:
                self.send_error(404)
                return
            if len(raw) > 24 * 1024 * 1024:
                self.send_error(404)
                return
            self.send_media(raw, mime)

        def log_message(self, *_):
            return

    server = StageServer(('127.0.0.1', port), Output)
    threading.Thread(target=server.serve_forever, kwargs={'poll_interval': .2}, name='stage-output', daemon=True).start()
    return server
