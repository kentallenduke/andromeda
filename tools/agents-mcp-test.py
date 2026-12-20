"""Exercise the standalone MCP process with a fake gdbus."""
import json
import os
from pathlib import Path
import select
import subprocess
import sys
import tempfile
import time


MCP = Path(__file__).resolve().parents[1] / 'addons' / 'agents' / 'mcp.py'
FAKE = r"""
import ast
import json
import os
from pathlib import Path
import sys
import time

argv = sys.argv[1:]
assert argv[:2] == ['call', '--session']
assert argv[argv.index('--dest') + 1] == 'org.gnome.Shell'
assert argv[argv.index('--object-path') + 1] == '/org/gnome/Shell/Extensions/Andromeda/Agents'
method = argv[argv.index('--method') + 1]
if method == 'org.gnome.Andromeda.Agents.Access':
    assert argv[argv.index('--timeout') + 1] == '2'
    state = Path(os.environ['FIXTURE_ACCESS']).read_text()
    if state == 'down':
        sys.exit(1)
    print('(true,)' if state == 'on' else '(false,)')
else:
    assert method == 'org.gnome.Andromeda.Agents.Call'
    assert argv[argv.index('--timeout') + 1] == '120'
    name, arguments = map(ast.literal_eval, argv[-2:])
    args = json.loads(arguments)
    if name == 'pending':
        Path(os.environ['FIXTURE_PID']).write_text(str(os.getpid()))
        time.sleep(30)
    if name == 'broken':
        print('(malformed,)')
        sys.exit(0)
    result = {'ok': name != 'refuse', 'text': args.get('text', name)}
    if name == 'see_window':
        result['image'] = 'iVBORw0KGgo='
    print((json.dumps(result, ensure_ascii=False),))
"""


def read_reply(process):
    assert select.select([process.stdout], [], [], 4)[0], 'MCP response timed out'
    raw = process.stdout.readline()
    assert raw, 'MCP exited without replying'
    reply = json.loads(raw)
    assert reply['jsonrpc'] == '2.0', reply
    return reply


def send(process, method, request_id=None, params=None, notification=False):
    obj = {'jsonrpc': '2.0', 'method': method}
    if not notification:
        obj['id'] = request_id
    if params is not None:
        obj['params'] = params
    process.stdin.write(json.dumps(obj).encode() + b'\n')
    process.stdin.flush()


def exchange(process, method, request_id, params=None):
    send(process, method, request_id, params)
    reply = read_reply(process)
    assert reply['id'] == request_id, reply
    return reply


def wait_for(predicate):
    started = time.monotonic()
    while time.monotonic() - started < 4:
        if predicate():
            return
        time.sleep(0.01)
    raise AssertionError('fixture timed out')


def alive(pid):
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False


def run():
    with tempfile.TemporaryDirectory(prefix='agents-mcp-test-') as name:
        directory = Path(name)
        fake = directory / 'gdbus'
        fake.write_text(f'#!{sys.executable}\n' + FAKE)
        fake.chmod(0o700)
        access = directory / 'access'
        marker = directory / 'pid'
        access.write_text('off')
        env = {**os.environ, 'PATH': str(directory), 'FIXTURE_ACCESS': str(access), 'FIXTURE_PID': str(marker)}
        with subprocess.Popen([sys.executable, '-I', str(MCP)], env=env, bufsize=0,
                              stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE) as process:
            try:
                for idx, version in enumerate(('2024-11-05', '2025-03-26', '2025-06-18', 'unknown')):
                    result = exchange(process, 'initialize', idx, {'protocolVersion': version})['result']
                    assert result['protocolVersion'] == (version if idx < 3 else '2025-06-18'), result
                    assert result['capabilities'] == {'tools': {}} and result['serverInfo']['name'] == 'andromeda'
                send(process, 'notifications/initialized', notification=True)
                send(process, 'nobody/listens', notification=True)
                assert exchange(process, 'ping', 0)['result'] == {}
                assert exchange(process, 'ping', None)['result'] == {}
                assert exchange(process, 'unknown', 'unknown')['error']['code'] == -32601
                assert exchange(process, 'tools/call', 11, {'name': 'tool', 'arguments': []})['error']['code'] == -32602
                process.stdin.write(b'{invalid json\n')
                assert read_reply(process)['error']['code'] == -32700
                assert exchange(process, 'tools/list', 'access off')['result']['tools'] == []
                access.write_text('down')
                assert exchange(process, 'tools/list', 'bus down')['result']['tools'] == []
                access.write_text('on')
                tools = {entry['name']: entry for entry in exchange(process, 'tools/list', 12)['result']['tools']}
                assert len(tools) == 13
                assert tools['list_windows']['annotations']['readOnlyHint']
                assert tools['see_window']['inputSchema']['required'] == []
                assert tools['close_window']['annotations']['destructiveHint']
                assert tools['switch_desk']['inputSchema']['properties']['index']['minimum'] == 1
                assert tools['set_volume']['inputSchema']['properties']['percent']['maximum'] == 100

                text = "single ' and double \" quotes \\ plus \n\r\t\b\x7f — ä 😀"
                quoted_name = "odd 'name' \\\n\t\x01"
                reply = exchange(process, 'tools/call', 'quoted', {'name': quoted_name, 'arguments': {'text': text}})
                assert reply['result'] == {'content': [{'type': 'text', 'text': text}], 'isError': False}, reply
                reply = exchange(process, 'tools/call', 'quoted name', {'name': quoted_name})
                assert reply['result']['content'][0]['text'] == quoted_name, reply
                image = exchange(process, 'tools/call', 13, {'name': 'see_window'})['result']
                assert image['content'][1] == {'type': 'image', 'data': 'iVBORw0KGgo=', 'mimeType': 'image/png'}
                for name in ('refuse', 'broken'):
                    assert exchange(process, 'tools/call', name, {'name': name})['result']['isError']
                reply = exchange(process, 'tools/call', 14, {'name': 'list_desks', 'arguments': {'x': 'é' * 3000}})
                assert reply['result']['isError'] and '4 KB' in reply['result']['content'][0]['text']

                send(process, 'tools/call', 'hold', {'name': 'pending'})
                wait_for(lambda: marker.exists() and marker.stat().st_size)
                pid = int(marker.read_text())
                assert alive(pid)
                assert exchange(process, 'ping', 15)['result'] == {}
                send(process, 'notifications/cancelled', params={'requestId': 'hold'}, notification=True)
                wait_for(lambda: not alive(pid))
                assert exchange(process, 'ping', 16)['result'] == {}

                marker.unlink()
                send(process, 'tools/call', 17, {'name': 'pending'})
                wait_for(lambda: marker.exists() and marker.stat().st_size)
                pid = int(marker.read_text())
                process.stdin.close()
                assert process.wait(timeout=4) == 0
                wait_for(lambda: not alive(pid))
                assert not process.stdout.read() and not process.stderr.read(), 'cancellation is silent'
            finally:
                if process.poll() is None:
                    process.stdin.close()
                    try:
                        process.wait(timeout=4)
                    except subprocess.TimeoutExpired:
                        process.kill()
                        process.wait()


if __name__ == '__main__':
    run()
    print('PASS: MCP protocol, access discovery, GVariant quoting, images, refusal, cancellation and EOF')
