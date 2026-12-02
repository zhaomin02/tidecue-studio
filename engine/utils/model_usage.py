"""只记录主程序本次运行中模型实际返回的 token 用量。"""
from threading import Lock


def _field(value, name):
    if isinstance(value, dict):
        return value.get(name)
    return getattr(value, name, None)


class ModelUsage:
    def __init__(self):
        self._lock = Lock()
        self.reset()

    def reset(self):
        with self._lock:
            self._known = 0
            self._missing = 0
            self._total = 0

    def record(self, usage):
        total = _field(usage, 'total_tokens')
        valid = isinstance(total, int) and not isinstance(total, bool) and 0 <= total <= 10**12
        with self._lock:
            if not valid:
                self._missing += 1
                return
            self._known += 1
            self._total += total

    def snapshot(self):
        with self._lock:
            status = ('partial' if self._known and self._missing else 'available' if self._known
                      else 'unavailable' if self._missing else 'waiting')
            return {'status': status, 'total_tokens': self._total, 'known_requests': self._known,
                    'missing_requests': self._missing}


model_usage = ModelUsage()
