import threading


def run_scheduler(scheduler, stop_event=None, interval=1):
    stop_event = stop_event if stop_event is not None else threading.Event()
    while not stop_event.is_set():
        scheduler.run_pending()
        stop_event.wait(interval)
