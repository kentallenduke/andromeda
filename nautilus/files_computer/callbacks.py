from functools import wraps
import os
import sys
import traceback


_logged = False


def log_once(error):
    global _logged
    if (os.environ.get('ANDROMEDA_FILES_DEBUG') == '1' and isinstance(error, BaseException)
            and error.__traceback__ is not None):
        _logged = True
        traceback.print_exception(error)
    elif not _logged:
        _logged = True
        print(f"Andromeda Files Computer: {' '.join(str(error).splitlines())}", file=sys.stderr)


def guarded(callback):
    @wraps(callback)
    def run(*args, **kwargs):
        try:
            return callback(*args, **kwargs)
        except Exception as error:
            log_once(error)
            return None

    return run


class Signals:
    def __init__(self):
        self._handlers = []

    def connect(self, obj, name, callback, *args, after=False):
        connect = obj.connect_after if after else obj.connect
        self._handlers.append((obj.weak_ref(), connect(name, callback, *args)))

    def clear(self):
        for ref, handler in reversed(self._handlers):
            obj = ref()
            if obj is not None and obj.handler_is_connected(handler):
                obj.disconnect(handler)
        self._handlers.clear()
