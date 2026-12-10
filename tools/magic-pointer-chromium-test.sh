#!/bin/bash
# Headless installed Chromium, a scratch profile and loopback fixtures only.
# Run outside the Codex sandbox; no GNOME Shell or provider sites are needed.
# Set FLATPAK_USER_DIR to test its org.chromium.Chromium instead of a native browser.
set -euo pipefail
mp_chromium_repo=$(realpath "$(dirname "$0")/..")
mp_chromium_flatpak=0
if [[ -n ${FLATPAK_USER_DIR:-} && -f $FLATPAK_USER_DIR/exports/bin/org.chromium.Chromium &&
    -x $FLATPAK_USER_DIR/exports/bin/org.chromium.Chromium ]]; then
    mp_chromium_flatpak=1
    # The sandbox can read the host home directory and has its own /tmp.
    mp_chromium_tmp=$(mktemp -d "$HOME/.andromeda-chromium-test.XXXXXX")
else
    echo 'SKIP: Flatpak Chromium launcher not found under FLATPAK_USER_DIR'
    mp_chromium_tmp=$(mktemp -d /tmp/andromeda-chromium-test.XXXXXX)
fi
trap 'rm -rf "$mp_chromium_tmp"' EXIT
python3 - "$mp_chromium_repo" "$mp_chromium_tmp" "$mp_chromium_flatpak" <<'PY'
import base64
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import selectors
import shutil
import struct
import subprocess
import sys
import threading
import time
from urllib.parse import urlsplit
import zlib

repo, scratch = map(Path, sys.argv[1:3])
flatpak_mode = sys.argv[3] == '1'
gjs = shutil.which('gjs')
if not gjs:
    print('SKIP: gjs is not installed')
    sys.exit(77)
env = dict(os.environ, ANDROMEDA_MAGIC_POINTER_WEB_TEST='local-fixtures',
           ANDROMEDA_MAGIC_POINTER_CHROMIUM_HEADLESS='1',
           XDG_DATA_HOME=str(scratch / 'data'), XDG_CACHE_HOME=str(scratch / 'cache'),
           XDG_CONFIG_HOME=str(scratch / 'config'))
env.pop('ANDROMEDA_MAGIC_POINTER_CHROMIUM_FIRST_URL', None)
for name in ('data', 'cache', 'config', 'empty'):
    (scratch / name).mkdir(mode=0o700)
if flatpak_mode:
    programs = scratch / 'bin'
    programs.mkdir(mode=0o700)
    for name in ('gjs', 'flatpak', 'systemctl', 'kill'):
        executable = shutil.which(name)
        assert executable, f'{name} is required for the Flatpak Chromium fixture'
        (programs / name).symlink_to(Path(executable).absolute())
    env.update(PATH=str(programs), XDG_DATA_DIRS=str(scratch / 'empty'), XDG_CONFIG_DIRS=str(scratch / 'empty'))
    applications = scratch / 'data/applications'
    applications.mkdir()
    (applications / 'org.chromium.Chromium.desktop').write_text(
        '[Desktop Entry]\nType=Application\nName=Chromium\nExec=flatpak run org.chromium.Chromium %u\n'
        'MimeType=x-scheme-handler/https;\n')
    (scratch / 'config/mimeapps.list').write_text('[Default Applications]\n'
                                                  'x-scheme-handler/https=org.chromium.Chromium.desktop;\n')
discovery = scratch / 'browser.js'
discovery.write_text(f"import {{findChromiumBrowser}} from {json.dumps((repo / 'lib/chromiumBrowser.js').as_uri())};\n"
                     "print(JSON.stringify(findChromiumBrowser()));\n")

def discover(environment):
    return json.loads(subprocess.check_output([gjs, '-m', str(discovery)], env=environment, text=True))

browser = discover(env)
if flatpak_mode:
    launcher = Path(env['FLATPAK_USER_DIR']) / 'exports/bin/org.chromium.Chromium'
    assert browser and browser.get('flatpak') == 'org.chromium.Chromium' and Path(browser['executable']) == launcher, browser
elif browser and browser.get('flatpak'):
    # Ignore a Flatpak default handler when looking for a native test browser.
    env.update(XDG_DATA_DIRS=str(scratch / 'empty'), XDG_CONFIG_DIRS=str(scratch / 'empty'))
    browser = discover(env)
if not browser or (not flatpak_mode and browser.get('flatpak')):
    print('SKIP: no supported native Chromium browser is installed')
    sys.exit(77)
profile = scratch / 'data/andromeda/web-chromium' / Path(browser['executable']).name
if 'brave-origin' in Path(browser['executable']).name or 'brave origin' in browser['name'].lower():
    profile.mkdir(mode=0o700, parents=True)
    # Only this disposable test profile skips Brave Origin's own free-tier choice.
    (profile / 'Local State').write_text(json.dumps({'brave': {'origin': {'free_tier_accepted': True}}}))

page = r'''<!doctype html><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; connect-src 'self'; img-src blob:; style-src 'unsafe-inline'">
<style>form {width:500px;padding:24px} textarea {width:450px;height:100px} img {width:40px;height:40px}</style>
<form><textarea aria-label="Message"></textarea><div id="previews"></div>
<button type="button" aria-label="Send message" disabled>Send</button></form>
<script>
const tag = new URL(location.href).searchParams.get('tag');
const documentId = Math.random().toString(36);
const report = value => fetch('/report', {method:'POST', body:JSON.stringify({tag, documentId, ...value})});
const form = document.querySelector('form'), editor = document.querySelector('textarea');
const button = document.querySelector('button'), files = [], events = [];
form.addEventListener('dragover', event => event.preventDefault());
form.addEventListener('drop', event => {
    event.preventDefault();
    events.push({trusted:event.isTrusted, count:event.dataTransfer.files.length});
    for (const file of event.dataTransfer.files) {
        files.push(file);
        const image = document.createElement('img');
        image.src = URL.createObjectURL(file);
        document.querySelector('#previews').append(image);
    }
    button.disabled = files.length !== 1;
});
button.addEventListener('click', async () => {
    const contents = [];
    for (const file of files) {
        const bytes = new Uint8Array(await file.arrayBuffer());
        contents.push(btoa(String.fromCharCode(...bytes)));
    }
    report({kind:'send', text:editor.value, files:contents, events, webdriver:navigator.webdriver});
});
report({kind:'loaded', webdriver:navigator.webdriver, href:location.href});
if (tag === 'sign-in') {
    let inspected = 0;
    setInterval(async () => {
        const state = await (await fetch('/signin-state')).json();
        if (state.navigate && location.pathname === '/fixture') {
            location.href = '/signin-progress?tag=sign-in';
            return;
        }
        if (state.inspect > inspected) {
            inspected = state.inspect;
            report({kind:'signin-state', phase:inspected, href:location.href,
                handoffDefined:typeof window.__andromedaHandoff !== 'undefined',
                queueDefined:typeof window.__andromedaHandoffQueue !== 'undefined'});
        }
    }, 100);
}
</script>'''
startup_page = r'''<!doctype html><title>Browser startup fixture</title><script>
const report = kind => fetch('/report', {method:'POST', body:JSON.stringify({kind, tag:'startup'})});
report('startup');
const timer = setInterval(async () => {
    if (!(await (await fetch('/startup-state')).json()).close)
        return;
    clearInterval(timer);
    await report('startup-closing');
    window.close();
}, 200);
</script>'''
reports = []
close_startup = threading.Event()
signin_state = {'navigate': False, 'inspect': 0}
class Handler(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass
    def do_GET(self):
        path = urlsplit(self.path).path
        body = (json.dumps(signin_state) if path == '/signin-state' else
                json.dumps({'close': close_startup.is_set()}) if path == '/startup-state' else
                startup_page if path == '/startup' else page).encode()
        self.send_response(200)
        self.send_header('Content-Type', 'application/json' if path in ('/startup-state', '/signin-state') else 'text/html; charset=utf-8')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)
    def do_POST(self):
        reports.append(json.loads(self.rfile.read(int(self.headers['Content-Length']))))
        self.send_response(204)
        self.end_headers()

server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
threading.Thread(target=server.serve_forever, daemon=True).start()
base = f'http://127.0.0.1:{server.server_port}/fixture'
def chunk(kind, contents):
    return struct.pack('>I', len(contents)) + kind + contents + struct.pack('>I', zlib.crc32(kind + contents))
png = b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', 2, 2, 8, 2, 0, 0, 0)) + \
    chunk(b'IDAT', zlib.compress((b'\0' + b'\xff\0\0' * 2) * 2)) + chunk(b'IEND', b'')
image = scratch / 'selection.png'
image.write_bytes(png)
selector = selectors.DefaultSelector()
errors = (scratch / 'helper.log').open('w+')
helper = None
browser_pids = set()
stages = []
buffer = b''

def alive(pid):
    try:
        return Path(f'/proc/{pid}/stat').read_text().rsplit(') ', 1)[1].split()[0] != 'Z'
    except OSError:
        return False

def has_profile(pid):
    try:
        args = [arg for arg in Path(f'/proc/{pid}/cmdline').read_bytes().split(b'\0') if arg]
    except (FileNotFoundError, ProcessLookupError):
        return False
    argument = os.fsencode(f'--user-data-dir={profile}')
    return argument in args or len(args) == 1 and b' ' + argument + b' ' in b' ' + args[0] + b' '

def check_flatpak_ready(pid):
    assert has_profile(pid), f'Flatpak ready pid {pid} must use {profile}'
    cgroup = Path(f'/proc/{pid}/cgroup').read_text()
    leaves = (line.rsplit('/', 1)[-1] for line in cgroup.splitlines())
    scope = next((leaf for leaf in leaves if leaf.startswith('app-flatpak-') and leaf.endswith('.scope')), None)
    assert scope, cgroup
    deadline = time.monotonic() + 5
    while True:
        memory = subprocess.run(['systemctl', '--user', 'show', '-p', 'MemoryMax', scope],
                                env=env, capture_output=True, text=True, timeout=5)
        if memory.returncode == 0 and memory.stdout.strip() == 'MemoryMax=4294967296':
            return
        assert time.monotonic() < deadline, f'{scope}: {memory.stdout}{memory.stderr}'
        time.sleep(.05)

def wait_dead(pid):
    deadline = time.monotonic() + 5
    while alive(pid) and time.monotonic() < deadline:
        time.sleep(.05)
    assert not alive(pid), f'Browser {pid} survived for more than five seconds'

def until(predicate, timeout=30):
    global buffer
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return
        if selector.select(.1):
            data = os.read(helper.stdout.fileno(), 65536)
            assert data, f'Helper exited ({helper.poll()}); stages={stages}'
            buffer += data
            while b'\n' in buffer:
                line, buffer = buffer.split(b'\n', 1)
                message = json.loads(line)
                stages.append(message)
                if message.get('engine') == 'chromium':
                    browser_pids.add(message['pid'])
    raise AssertionError(f'Timed out; stages={stages[-15:]}')

def start(startup=False, tag='initial'):
    global helper, stages, buffer
    if helper is not None:
        selector.unregister(helper.stdout)
        helper.stdout.close()
        helper.stdin.close()
    helper_env = dict(env)
    if startup:
        helper_env['ANDROMEDA_MAGIC_POINTER_CHROMIUM_FIRST_URL'] = base.replace('/fixture', '/startup')
    helper = subprocess.Popen([gjs, '-m', str(repo / 'magic-pointer-chromium.js'), base + f'?tag={tag}'],
                              stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=errors, env=helper_env)
    selector.register(helper.stdout, selectors.EVENT_READ)
    stages, buffer = [], b''
    until(lambda: any('engine' in stage for stage in stages), timeout=15)
    ready = next(stage for stage in stages if 'engine' in stage)
    assert ready.get('engine') == 'chromium' and isinstance(ready.get('pid'), int) and ready['pid'] > 0, ready
    assert ready.get('browser') and alive(ready['pid']), ready
    if flatpak_mode:
        check_flatpak_ready(ready['pid'])
    return ready['pid']

def stage(request_id, name):
    return next((value for value in stages if value.get('id') == request_id and value.get('stage') == name), None)

def handoff(request_id, tag, startup=False, provider='gemini'):
    text = f'Question for {tag}'
    handoff_id = 100 + request_id
    helper.stdin.write((json.dumps(dict(handoff=handoff_id, provider=provider,
                                        url=f'{base}?provider={provider}&tag={tag}', text=text,
                                        images=[str(image)], clipboardText='keep this text')) + '\n').encode())
    helper.stdin.flush()
    if startup:
        until(lambda: any(report['kind'] == 'startup' for report in reports))
        deadline = time.monotonic() + 11
        until(lambda: time.monotonic() >= deadline, timeout=12)
        assert not any(value.get('stage') in ('page', 'request', 'failed', 'sent') for value in stages), stages
        close_startup.set()
    def sent():
        return [report for report in reports if report.get('tag') == tag and report['kind'] == 'send']
    until(lambda: stage(request_id, 'sent') and sent())
    assert not stage(request_id, 'failed') and not stage(request_id, 'drop'), stages
    result, = sent()
    assert result['events'] == [dict(trusted=True, count=1)], result
    assert result['text'] == text and result['webdriver'] is False, result
    assert len(result['files']) == 1 and hashlib.sha256(base64.b64decode(result['files'][0])).digest() == \
        hashlib.sha256(png).digest(), result
    assert stage(request_id, 'sent')['attached'] == 1, stages
    assert stage(request_id, 'request')['handoff'] == stage(request_id, 'sent')['handoff'] == handoff_id, stages
    pages = [value for value in stages if value.get('stage') == 'page' and value.get('provider') == provider]
    assert len(pages) == 1, stages
    if request_id == 1 or provider != 'gemini':
        assert pages[0]['handoff'] == handoff_id, pages
    fallbacks = [value for value in stages if value.get('stage') == 'fallback-window' and
                 value.get('provider') == provider]
    assert fallbacks in ([], [{'stage': 'fallback-window', 'provider': provider}]), stages
    if fallbacks:
        assert stages.index(fallbacks[0]) < stages.index(pages[0]), stages
    assert stages.index(pages[0]) < \
        stages.index(stage(request_id, 'request')), stages
    return result, stage(request_id, 'request')['target']

try:
    pid = start(tag='sign-in')
    def sign_in(handoff_id):
        helper.stdin.write((json.dumps(dict(handoff=handoff_id, provider='gemini',
                                           url=base + '?tag=sign-in', signIn=True)) + '\n').encode())
        helper.stdin.flush()
        until(lambda: any(value.get('stage') == 'opened' and value.get('handoff') == handoff_id
                          for value in stages))
        # Give a mistakenly armed hand-off poll time to inject before inspecting.
        deadline = time.monotonic() + 1
        until(lambda: time.monotonic() >= deadline, timeout=2)

    sign_in(91)
    pages = [value for value in stages if value.get('stage') == 'page']
    opened = [value for value in stages if value.get('stage') == 'opened']
    assert len(pages) == len(opened) == 1 and pages[0]['handoff'] == opened[0]['handoff'] == 91, stages
    assert pages[0]['provider'] == opened[0]['provider'] == 'gemini', stages
    assert stages.index(pages[0]) < stages.index(opened[0]), stages
    signin_state['inspect'] = 1
    until(lambda: any(report.get('kind') == 'signin-state' and report['phase'] == 1 for report in reports))
    first_signin = next(report for report in reports if report.get('kind') == 'signin-state' and report['phase'] == 1)
    assert first_signin['href'] == base + '?tag=sign-in', first_signin
    assert not first_signin['handoffDefined'] and not first_signin['queueDefined'], first_signin
    print('PASS fresh-profile sign-in prints page then opened without injecting a hand-off')

    signin_state['navigate'] = True
    progress_url = base.replace('/fixture', '/signin-progress') + '?tag=sign-in'
    until(lambda: any(report.get('kind') == 'loaded' and report.get('href') == progress_url for report in reports))
    progress = next(report for report in reports if report.get('kind') == 'loaded' and report.get('href') == progress_url)
    sign_in(92)
    signin_state['inspect'] = 2
    until(lambda: any(report.get('kind') == 'signin-state' and report['phase'] == 2 for report in reports))
    second_signin = next(report for report in reports if report.get('kind') == 'signin-state' and report['phase'] == 2)
    assert second_signin['href'] == progress_url and second_signin['documentId'] == progress['documentId'], second_signin
    assert not second_signin['handoffDefined'] and not second_signin['queueDefined'], second_signin
    assert len([value for value in stages if value.get('stage') == 'page']) == 1, stages
    assert not any(value.get('stage') in ('request', 'composer', 'paste', 'send', 'sent', 'failed') for value in stages), stages
    helper.stdin.close()
    assert helper.wait(timeout=5) == 0
    wait_dead(pid)
    print('PASS repeated sign-in preserves the existing page URL and document without hand-off work')

    pid = start()
    first, first_target = handoff(1, 'first')
    second, second_target = handoff(2, 'second')
    assert first_target == second_target, (first_target, second_target)
    assert first['documentId'] != second['documentId'], 'The second hand-off must navigate to a new document'
    print('PASS ready PID, trusted PNG drop, text, sent, same page navigated twice, webdriver false')
    _, later_target = handoff(3, 'later-provider', provider='chatgpt')
    assert later_target != first_target, (first_target, later_target)
    assert [(value.get('stage'), value.get('provider')) for value in stages if value.get('stage') == 'page'] == [
        ('page', 'gemini'), ('page', 'chatgpt')], stages
    print('PASS second provider opens a separate page and reaches sent')
    helper.stdin.close()
    assert helper.wait(timeout=5) == 0
    wait_dead(pid)
    print('PASS stdin EOF closes the browser within five seconds')

    pid = start(startup=True)
    handoff(1, 'after-startup', startup=True)
    assert any(report['kind'] == 'startup-closing' for report in reports), reports
    helper.stdin.close()
    assert helper.wait(timeout=5) == 0
    wait_dead(pid)
    print('PASS non-provider first page waits beyond ten seconds, closes, relaunches and sends; page reported once')

    pid = start()
    handoff(1, 'kill')
    helper.kill()
    helper.wait(timeout=5)
    wait_dead(pid)
    print('PASS SIGKILL closes the DevTools pipe and ends the browser within five seconds')

    if flatpak_mode:
        print('PASS Flatpak ready reports the host profile pid and its scope has MemoryMax=4294967296')
    absent_env = dict(env, PATH=str(scratch / 'empty'), XDG_DATA_DIRS=str(scratch / 'empty'),
                      XDG_CONFIG_DIRS=str(scratch / 'empty'), XDG_CONFIG_HOME=str(scratch / 'empty'),
                      XDG_DATA_HOME=str(scratch / 'empty'), FLATPAK_USER_DIR=str(scratch / 'empty'))
    remaining = discover(absent_env)
    if remaining:
        assert remaining.get('flatpak') and remaining['executable'].startswith('/var/lib/flatpak/exports/bin/'), remaining
        print('SKIP: the system Flatpak exports still contain a browser for the no-browser case')
    else:
        absent = subprocess.run([gjs, '-m', str(repo / 'magic-pointer-chromium.js')], input=b'',
                                stdout=subprocess.PIPE, stderr=errors, env=absent_env, timeout=5, check=True)
        assert [json.loads(line) for line in absent.stdout.splitlines()] == [{'engine': None, 'reason': 'not-found'}], absent.stdout
        print('PASS no browser on PATH or in Flatpak exports: engine null, reason not-found')
    print('DONE')
finally:
    if helper is not None:
        helper.stdin.close()
        if helper.poll() is None:
            try:
                helper.wait(timeout=5)
            except subprocess.TimeoutExpired:
                helper.kill()
                helper.wait(timeout=5)
        helper.stdout.close()
    # Only PIDs reported by our isolated helper, still using its exact profile.
    for pid in browser_pids:
        if alive(pid) and has_profile(pid):
            os.kill(pid, 9)
    server.shutdown()
    selector.close()
    errors.seek(0)
    diagnostics = errors.read()
    if diagnostics:
        print(diagnostics, file=sys.stderr)
PY
