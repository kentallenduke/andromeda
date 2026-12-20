#!/usr/bin/env python3
"""Andromeda's desktop tools over MCP stdio."""
import ast
from contextlib import suppress
import json
import subprocess
import sys
import threading


BUS = ('gdbus', 'call', '--session', '--dest', 'org.gnome.Shell',
       '--object-path', '/org/gnome/Shell/Extensions/Andromeda/Agents')
INTERFACE = 'org.gnome.Andromeda.Agents'
VERSIONS = ('2024-11-05', '2025-03-26', '2025-06-18')
UNAVAILABLE = "Couldn't reach Andromeda's desktop tools"


def tool(name, description, properties=None, required=(), reading=False, destructive=False):
    return {
        'name': name,
        'description': description,
        'inputSchema': {
            'type': 'object',
            'properties': properties or {},
            'required': list(required),
            'additionalProperties': False,
        },
        'annotations': {'readOnlyHint': reading, 'destructiveHint': destructive},
    }


WINDOW_ID = {'id': {'type': 'integer', 'minimum': 1, 'description': 'ID from list_windows'}}
ON = {'on': {'type': 'boolean'}}
TOOLS = [
    tool('read_selection', 'Read the text selected on the desktop.', reading=True),
    tool('list_windows', 'List open windows, their IDs, desk numbers and focus.', reading=True),
    tool('list_desks', 'List desks and their numbers, starting at 1.', reading=True),
    tool('open_app', 'Open an app by its desktop ID or exact name.',
         {'name': {'type': 'string'}}, ('name',)),
    tool('open_file', 'Open a document in its default app. Use an absolute path or ~/.',
         {'path': {'type': 'string'}}, ('path',)),
    tool('switch_window', 'Bring an open window to the front.', WINDOW_ID, ('id',)),
    tool('switch_desk', 'Switch to a desk by its number.',
         {'index': {'type': 'integer', 'minimum': 1}}, ('index',)),
    tool('see_window', 'Ask to see one window. With no ID, use the last window outside the agent.',
         WINDOW_ID, reading=True),
    tool('read_clipboard', 'Ask to read the current clipboard text.', reading=True),
    tool('close_window', 'Ask to close one window.', WINDOW_ID, ('id',), destructive=True),
    tool('set_dark_style', 'Ask to turn dark style on or off.', ON, ('on',)),
    tool('set_do_not_disturb', 'Ask to turn Do Not Disturb on or off.', ON, ('on',)),
    tool('set_volume', 'Ask to set the output volume.',
         {'percent': {'type': 'number', 'minimum': 0, 'maximum': 100}}, ('percent',)),
]


def gvariant_quote(text):
    """Quote one string as GVariant text passed to gdbus without a shell."""
    escapes = {'\\': '\\\\', "'": "\\'", '\n': '\\n', '\r': '\\r', '\t': '\\t'}
    out = ["'"]
    for ch in text:
        code = ord(ch)
        if code == 0 or 0xD800 <= code <= 0xDFFF:
            raise ValueError('Invalid D-Bus string')
        out.append(escapes.get(ch, f'\\u{code:04x}' if code < 0x20 or code == 0x7F else ch))
    out.append("'")
    return ''.join(out)


def gdbus_command(method, timeout, *args):
    return (*BUS, '--timeout', str(timeout), '--method', f'{INTERFACE}.{method}',
            *(gvariant_quote(arg) for arg in args))


def access_enabled():
    try:
        reply = subprocess.run(gdbus_command('Access', 2), stdout=subprocess.PIPE,
                               stderr=subprocess.DEVNULL, check=True, timeout=3)
        return reply.stdout.strip() == b'(true,)'
    except (subprocess.SubprocessError, OSError):
        return False


def tool_reply(text, failed=False, image=None):
    content = [{'type': 'text', 'text': text}]
    if image:
        content.append({'type': 'image', 'data': image, 'mimeType': 'image/png'})
    return {'content': content, 'isError': failed}


def parse_tool_reply(output):
    (encoded,) = ast.literal_eval(output.decode('utf-8').strip())
    result = json.loads(encoded)
    ok, text = result['ok'], result['text']
    image = result.get('image')
    if not isinstance(ok, bool) or not isinstance(text, str) or not (image is None or isinstance(image, str)):
        raise ValueError('Invalid desktop reply')
    return tool_reply(text, not ok, image if ok else None)


class Server:
    def __init__(self):
        self.jobs = {}
        self.lock = threading.Lock()
        self.output = threading.Lock()

    def write(self, message):
        with self.output, suppress(OSError, ValueError):
            sys.stdout.write(json.dumps({'jsonrpc': '2.0', **message}, allow_nan=False) + '\n')
            sys.stdout.flush()

    def result(self, request_id, result):
        self.write({'id': request_id, 'result': result})

    def error(self, request_id, code, message):
        self.write({'id': request_id, 'error': {'code': code, 'message': message}})

    def cancel(self, request_id):
        with self.lock:
            job = self.jobs.pop(request_id, None)
            if job is not None and job[0] is not None:
                with suppress(OSError):
                    job[0].kill()

    def close(self):
        with self.lock:
            jobs = list(self.jobs.values())
            self.jobs.clear()
            for (process,) in jobs:
                if process is not None:
                    with suppress(OSError):
                        process.kill()
        for (process,) in jobs:
            if process is not None:
                with suppress(subprocess.SubprocessError, OSError):
                    process.wait()

    def call(self, request_id, name, arguments):
        job = [None]
        with self.lock:
            duplicate = request_id in self.jobs
            if not duplicate:
                self.jobs[request_id] = job
        if duplicate:
            self.error(request_id, -32600, 'Request ID is already in use')
            return
        threading.Thread(target=self.run_call, args=(request_id, job, name, arguments), daemon=True).start()

    def run_call(self, request_id, job, name, arguments):
        result = tool_reply(UNAVAILABLE, True)
        try:
            encoded = json.dumps(arguments, ensure_ascii=False, allow_nan=False, separators=(',', ':'))
            # Keep unpaired surrogates JSON-escaped so Shell can reject them as arguments.
            encoded = encoded.encode('utf-8', 'backslashreplace').decode('utf-8')
            if len(encoded.encode('utf-8')) > 4096:
                result = tool_reply('Arguments must fit in 4 KB', True)
            else:
                with self.lock:
                    if self.jobs.get(request_id) is not job:
                        return
                    process = subprocess.Popen(gdbus_command('Call', 120, name, encoded),
                                               stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
                    job[0] = process
                try:
                    output, _ = process.communicate(timeout=121)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.communicate()
                else:
                    if process.returncode == 0:
                        result = parse_tool_reply(output)
        except (OSError, subprocess.SubprocessError, ValueError, SyntaxError, TypeError, KeyError, RecursionError):
            pass
        with self.lock:
            if self.jobs.get(request_id) is not job:
                return
            del self.jobs[request_id]
        self.result(request_id, result)

    def receive(self, message):
        if not isinstance(message, dict) or message.get('jsonrpc') != '2.0' or not isinstance(message.get('method'), str):
            self.error(None, -32600, 'Invalid Request')
            return
        method = message['method']
        request_id = message.get('id')
        params = message.get('params', {})
        if 'id' not in message:
            if method == 'notifications/cancelled' and isinstance(params, dict):
                cancelled = params.get('requestId')
                if type(cancelled) in (str, int) or ('requestId' in params and cancelled is None):
                    self.cancel(cancelled)
            return
        if request_id is not None and type(request_id) not in (str, int):
            self.error(None, -32600, 'Invalid Request')
        elif not isinstance(params, dict):
            self.error(request_id, -32602, 'Invalid params')
        elif method == 'initialize':
            version = params.get('protocolVersion')
            self.result(request_id, {'protocolVersion': version if version in VERSIONS else VERSIONS[-1],
                                     'capabilities': {'tools': {}},
                                     'serverInfo': {'name': 'andromeda', 'version': '1.1.0'}})
        elif method == 'ping':
            self.result(request_id, {})
        elif method == 'tools/list':
            self.result(request_id, {'tools': TOOLS if access_enabled() else []})
        elif method == 'tools/call':
            name, arguments = params.get('name'), params.get('arguments', {})
            if not isinstance(name, str) or not isinstance(arguments, dict):
                self.error(request_id, -32602, 'Invalid params')
            else:
                self.call(request_id, name, arguments)
        else:
            self.error(request_id, -32601, 'Method not found')


def main():
    server = Server()
    try:
        for line in sys.stdin.buffer:
            try:
                message = json.loads(line)
            except (ValueError, RecursionError):
                server.error(None, -32700, 'Parse error')
            else:
                server.receive(message)
    finally:
        server.close()


if __name__ == '__main__':
    with suppress(Exception, KeyboardInterrupt):
        main()
