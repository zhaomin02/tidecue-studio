import threading

enabled = False
config = None
paused = threading.Event()
manual = threading.local()
binding = None
publisher = lambda *_args, **_values: None


def publish(event, **payload):
    if enabled:
        publisher(event, **payload)


def suppress_automatic():
    return enabled and paused.is_set() and not getattr(manual, 'active', False)
