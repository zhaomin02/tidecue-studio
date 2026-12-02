"""Live2D 静态资源服务器。"""
import http.server
import io
import json
import socketserver
from functools import partial
from pathlib import Path
from urllib.parse import unquote, urlsplit

from utils.model_usage import model_usage


class ThreadedStaticServer(socketserver.ThreadingTCPServer):
    """浏览器会并行请求动作、纹理和模型资源，必须并发处理连接。"""

    allow_reuse_address = True
    daemon_threads = True
    # 模型启动时会并行请求数十份动作、表情和纹理文件。
    request_queue_size = 128


class Live2DRequestHandler(http.server.SimpleHTTPRequestHandler):
    def send_head(self):
        path = unquote(urlsplit(self.path).path)
        if "\\" in path or any(part in {".", ".."} for part in path.split("/")):
            self.send_error(404)
            return None

        if path == '/out/songroom/model-usage.json':
            raw = json.dumps(model_usage.snapshot(), ensure_ascii=False).encode('utf-8')
            self.send_response(200)
            self.send_header('Content-Type', 'application/json; charset=utf-8')
            self.send_header('Cache-Control', 'no-store')
            self.send_header('Content-Length', str(len(raw)))
            self.end_headers()
            return io.BytesIO(raw)

        root = Path(self.directory).resolve()
        relative = path.lstrip("/")
        target = (root / relative).resolve()
        live2d_root = (root / "Live2D").resolve()
        mouth_dir = (root / "out" / "songroom").resolve()
        allowed_live2d = (relative == "Live2D" or relative.startswith("Live2D/")) and live2d_root.is_relative_to(root) and target.is_relative_to(live2d_root)
        allowed_mouth = relative == "out/songroom/mouth.json" and mouth_dir.is_relative_to(root) and target == mouth_dir / "mouth.json"
        if not (allowed_live2d or allowed_mouth):
            self.send_error(404)
            return None
        return super().send_head()


def create_live2d_server(port, root=None):
    root = Path(root) if root is not None else Path(__file__).resolve().parent.parent
    handler = partial(Live2DRequestHandler, directory=str(root))
    return ThreadedStaticServer(("127.0.0.1", port), handler)
