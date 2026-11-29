#!/bin/bash
# Real WebKit hand-offs in an isolated headless Shell. No provider sites are opened.
# Run outside the Codex sandbox: a private D-Bus and Wayland compositor are required.
set -euo pipefail
mp_test_here=$(dirname "$(realpath "$0")")
mp_test_repo=$(realpath "$mp_test_here/../..")
mp_test_tmp=$(mktemp -d /tmp/andromeda-web-test.XXXXXX)
mp_test_cleanup() {
    local mp_test_status=$?
    trap - EXIT
    if mountpoint -q "$mp_test_tmp/runtime/doc"; then
        fusermount3 -uz "$mp_test_tmp/runtime/doc" 2>/dev/null ||
            umount -l "$mp_test_tmp/runtime/doc" 2>/dev/null || true
    fi
    rm -rf "$mp_test_tmp" 2>/dev/null || true
    exit "$mp_test_status"
}
trap mp_test_cleanup EXIT
mkdir -p "$mp_test_tmp"/{runtime,config/glib-2.0/settings,data,cache}
chmod 700 "$mp_test_tmp/runtime"
mkdir -p "$mp_test_tmp/data/gnome-shell/extensions/mp-web-test@andromeda"
cat > "$mp_test_tmp/data/gnome-shell/extensions/mp-web-test@andromeda/metadata.json" <<'META'
{"uuid":"mp-web-test@andromeda","name":"Glint Web fixture desktop","description":"Isolated test desktop","shell-version":["51"]}
META
cat > "$mp_test_tmp/data/gnome-shell/extensions/mp-web-test@andromeda/extension.js" <<'DRIVER'
import GLib from 'gi://GLib';
import St from 'gi://St';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
export default class FixtureDesktop extends Extension {
    enable() {
        const ready = () => GLib.file_set_contents(`${GLib.get_user_cache_dir()}/mp-web-test-ready`, 'ready');
        Main.overview.connectObject('hidden', ready, this);
        const desktop = () => { Main.overview.hide(); if (!Main.overview.visible) ready(); };
        if (Main.layoutManager._startingUp)
            Main.layoutManager.connectObject('startup-complete', desktop, this);
        else
            desktop();
        const commandPath = `${GLib.get_user_cache_dir()}/mp-web-test-command`;
        const responsePath = `${GLib.get_user_cache_dir()}/mp-web-test-response`;
        this._commandSource = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 100, () => {
            if (!GLib.file_test(commandPath, GLib.FileTest.EXISTS))
                return GLib.SOURCE_CONTINUE;
            const reply = response => GLib.file_set_contents(responsePath, JSON.stringify(response));
            try {
                const command = JSON.parse(new TextDecoder().decode(GLib.file_get_contents(commandPath)[1]));
                GLib.unlink(commandPath);
                const clipboard = St.Clipboard.get_default();
                if (command.action === 'close') {
                    const windows = global.get_window_actors().map(actor => actor.meta_window)
                        .filter(window => command.titles.includes(window.get_title()));
                    for (const window of windows)
                        window.delete(global.get_current_time());
                    reply({closed: windows.length});
                } else if (command.action === 'clipboard') {
                    clipboard.set_text(St.ClipboardType.CLIPBOARD, command.text);
                    reply({copied: true});
                } else if (command.action === 'clipboard-text') {
                    clipboard.get_text(St.ClipboardType.CLIPBOARD, (_clipboard, text) => reply({text}));
                } else if (command.action === 'clipboard-image') {
                    // GLib.base64_encode takes bytes, not a GLib.Bytes; a throw here would leave no reply.
                    clipboard.get_content(St.ClipboardType.CLIPBOARD, 'image/png', (_clipboard, bytes) => {
                        try {
                            reply({image: bytes ? GLib.base64_encode(bytes.get_data()) : null});
                        } catch (error) {
                            reply({error: error.message});
                        }
                    });
                } else {
                    throw new Error(`Unknown fixture command: ${command.action}`);
                }
            } catch (error) {
                reply({error: error.message});
            }
            return GLib.SOURCE_CONTINUE;
        });
    }
    disable() {
        if (this._commandSource)
            GLib.source_remove(this._commandSource);
        this._commandSource = 0;
        Main.layoutManager.disconnectObject(this);
        Main.overview.disconnectObject(this);
    }
}
DRIVER
cat > "$mp_test_tmp/config/glib-2.0/settings/keyfile" <<'KF'
[org/gnome/shell]
enabled-extensions=['mp-web-test@andromeda']
welcome-dialog-last-shown-version='999'
[org/gnome/desktop/screensaver]
lock-enabled=false
KF
# This flag is intentionally set here only. PROBE_MODE cannot enable the override.
env -i PATH=/usr/bin:/bin LANG=C.UTF-8 USER="${USER:-probe}" HOME="$mp_test_tmp" \
    XDG_RUNTIME_DIR="$mp_test_tmp/runtime" XDG_CONFIG_HOME="$mp_test_tmp/config" \
    XDG_DATA_HOME="$mp_test_tmp/data" XDG_CACHE_HOME="$mp_test_tmp/cache" \
    GSETTINGS_BACKEND=keyfile GDK_BACKEND=wayland WAYLAND_DISPLAY=wl-mp-web-test \
    ANDROMEDA_MAGIC_POINTER_WEB_TEST=local-fixtures \
    ANDROMEDA_UNINSTALL_FAKE=1 \
    timeout 180 dbus-run-session -- bash -s -- "$mp_test_repo" "$mp_test_tmp" <<'SESSION'
set -euo pipefail
mp_test_repo=$1
mp_test_tmp=$2
gnome-shell --headless --virtual-monitor 1366x1000 --no-x11 \
    --wayland-display=wl-mp-web-test > "$mp_test_tmp/shell.log" 2>&1 &
mp_test_shell=$!
trap 'kill "$mp_test_shell" 2>/dev/null || true' EXIT
for ((mp_test_wait=0; mp_test_wait<100; mp_test_wait++)); do
    [ -S "$XDG_RUNTIME_DIR/$WAYLAND_DISPLAY" ] && break
    kill -0 "$mp_test_shell" || { cat "$mp_test_tmp/shell.log"; exit 1; }
    sleep 0.1
done
[ -S "$XDG_RUNTIME_DIR/$WAYLAND_DISPLAY" ]
for ((mp_test_wait=0; mp_test_wait<150; mp_test_wait++)); do
    [ -f "$XDG_CACHE_HOME/mp-web-test-ready" ] && break
    kill -0 "$mp_test_shell" || { cat "$mp_test_tmp/shell.log"; exit 1; }
    sleep 0.1
done
[ -f "$XDG_CACHE_HOME/mp-web-test-ready" ] || { cat "$mp_test_tmp/shell.log"; exit 1; }
python3 -I - "$mp_test_repo" "$mp_test_tmp" <<'PY'
import base64
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import selectors
import struct
import subprocess
import sys
import threading
import time
from urllib.parse import parse_qs, urlparse
import zlib

repo, scratch = map(Path, sys.argv[1:])
page = r'''<!doctype html><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src blob:">
<style>form {margin:30px;padding:20px;border:1px solid} [contenteditable] {width:420px;min-height:90px}
.file-preview {display:inline-block} img {width:40px;height:40px} button {min-width:40px;min-height:30px}</style>
<form><div id="prompt-textarea" contenteditable="true" aria-label="Message"></div><div id="previews"></div>
<button type="button" aria-label="Send message" data-testid="send-button" disabled>Send</button></form>
<script>
const query = new URLSearchParams(location.search), mode = query.get('mode'), tag = query.get('tag');
let editor = document.querySelector('[contenteditable]'), region = document.querySelector('form');
let send = document.querySelector('[data-testid="send-button"]');
if (mode === 'hydrate') {
    region.outerHTML = '<div id="static-composer"><textarea data-testid="static-composer-input" aria-label="Write your prompt to Claude"></textarea></div>';
}
const files = [], events = [];
const report = data => fetch('/report', {method:'POST', body:JSON.stringify({tag, ...data})});
let enableTimer;
async function attach(event, source) {
    event.preventDefault();
    const incoming = [...(source === 'paste' ? event.clipboardData.files : event.dataTransfer.files)];
    events.push({source, trusted:event.isTrusted, types:incoming.map(f=>f.type)});
    if (mode === 'none' || mode === 'drop' && source !== 'drop' || mode !== 'drop' && (!event.isTrusted || source !== 'paste'))
        return;
    for (const file of incoming) {
        const bytes = new Uint8Array(await file.arrayBuffer());
        files.push({name:file.name, type:file.type, bytes:btoa(String.fromCharCode(...bytes))});
        const preview = document.createElement('div');
        if (mode === 'hydrate')
            preview.dataset.testid = 'file-thumbnail';
        else
            preview.className = 'file-preview';
        const image = document.createElement('img'); image.src = URL.createObjectURL(file);
        const remove = document.createElement('button'); remove.type='button'; remove.ariaLabel='Remove image'; remove.textContent='Remove';
        preview.append(image, remove); document.querySelector('#previews').append(preview);
    }
}
function connectComposer() {
    region.addEventListener('paste', e => attach(e, 'paste'), true);
    region.addEventListener('dragenter', e => e.preventDefault());
    region.addEventListener('dragover', e => e.preventDefault());
    region.addEventListener('drop', e => attach(e, 'drop'));
    editor.addEventListener('input', () => {
        clearTimeout(enableTimer);
        enableTimer = setTimeout(() => send.disabled = !files.length, mode === 'stale' ? 10000 : 1000);
    });
    send.addEventListener('click', () => report({kind:'send', text:editor.innerText, files, events}));
}
if (mode === 'hydrate') {
    setTimeout(() => {
        document.querySelector('#static-composer').remove();
        region = document.createElement('div');
        region.innerHTML = '<div data-testid="chat-input" contenteditable="true" aria-label="Write your prompt to Claude"></div><div id="previews"></div><button type="button" id="send-decoy" aria-label="Send to Claude Code">Decoy</button><button type="button" data-testid="chat-input-send" aria-label="Send message" disabled>Send</button>';
        region.querySelector('#send-decoy').addEventListener('click', () => report({kind:'decoy'}));
        document.body.append(region);
        editor = region.querySelector('[data-testid="chat-input"]');
        send = region.querySelector('[data-testid="chat-input-send"]');
        connectComposer();
        report({kind:'hydrated'});
    }, 1000);
} else {
    connectComposer();
}
if (tag === 'new') {
    // Explicitly inject superseded native stages into the current page.
    for (const stage of ['paste', 'failed', 'send', 'sent'])
        window.webkit.messageHandlers.andromedaHandoff.postMessage({id:4, stage, index:0, attached:2});
}
report({kind:'loaded'});
</script>'''
runaway_page = r'''<!doctype html><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; connect-src 'self'">
<p>Local memory-limit fixture</p>
<script>
const retained = [];
// 2.5 million doubles every 100 ms: about 200 MB/s, retained until the process dies.
setInterval(() => retained.push(new Array(2500000).fill(0.5)), 100);
</script>'''
reports = []
class Handler(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass
    def do_GET(self):
        mode = parse_qs(urlparse(self.path).query).get('mode', [''])[0]
        body = (runaway_page if mode == 'runaway' else page).encode()
        self.send_response(200)
        self.send_header('Content-Type', 'text/html; charset=utf-8')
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

def png(rgb):
    def chunk(kind, data):
        return struct.pack('>I', len(data)) + kind + data + struct.pack('>I', zlib.crc32(kind + data))
    return b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', 2, 2, 8, 2, 0, 0, 0)) + \
        chunk(b'IDAT', zlib.compress((b'\0' + bytes(rgb) * 2) * 2)) + chunk(b'IEND', b'')
paths = []
for i, rgb in enumerate([(255, 0, 0), (0, 0, 255)]):
    path = scratch / f'{i}.png'
    path.write_bytes(png(rgb))
    paths.append(str(path))
errors = (scratch / 'helper.log').open('w+')
selector = selectors.DefaultSelector()
helper = None
stages = []
# Read bytes through os.read: TextIO buffering can hide a second JSON line from select().
import os
buffer = ''

def start_helper():
    global helper, stages, buffer
    if helper is not None:
        assert helper.poll() == 0, 'Previous helper did not exit cleanly'
        selector.unregister(helper.stdout)
        helper.stdin.close()
        helper.stdout.close()
    helper = subprocess.Popen(['gjs', '-m', str(repo / 'magic-pointer-web.js')], stdin=subprocess.PIPE,
        stdout=subprocess.PIPE, stderr=errors, text=True, bufsize=1)
    selector.register(helper.stdout, selectors.EVENT_READ)
    stages, buffer = [], ''
    reports.clear()

def wait_for(predicate, timeout=10):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return
        time.sleep(.05)
    raise AssertionError('Timed out waiting for window or process cleanup')

def desktop(action, **values):
    response = scratch / 'cache/mp-web-test-response'
    response.unlink(missing_ok=True)
    command = scratch / 'cache/mp-web-test-command'
    pending = command.with_suffix('.tmp')
    pending.write_text(json.dumps(dict(action=action, **values)))
    pending.replace(command)
    wait_for(response.exists)
    result = json.loads(response.read_text())
    assert 'error' not in result, result
    return result

def close_windows(*providers):
    names = dict(gemini='Gemini', chatgpt='ChatGPT', claude='Claude')
    titles = [f'{names[provider]} — Glint' for provider in providers]
    assert desktop('close', titles=titles)['closed'] == len(titles), titles

def process_alive(pid):
    try:
        return Path(f'/proc/{pid}/stat').read_text().rsplit(') ', 1)[1].split()[0] != 'Z'
    except FileNotFoundError:
        return False

def web_processes():
    found, pending = set(), [helper.pid]
    while pending:
        pid = pending.pop()
        try:
            pending.extend(map(int, Path(f'/proc/{pid}/task/{pid}/children').read_text().split()))
            if Path(f'/proc/{pid}/comm').read_text().strip() == 'WebKitWebProces' and process_alive(pid):
                found.add(pid)
        except FileNotFoundError:
            pass
    return found

def pages_closed(pids):
    assert pids, 'Expected a live web process before closing the window'
    wait_for(lambda: not any(process_alive(pid) for pid in pids))

def until(predicate, timeout=30):
    global buffer
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return
        if selector.select(.1):
            chunk = os.read(helper.stdout.fileno(), 65536).decode()
            assert chunk, f'Helper exited ({helper.poll()})'
            buffer += chunk
            while '\n' in buffer:
                line, buffer = buffer.split('\n', 1)
                stages.append(json.loads(line))
    raise AssertionError(f'Timed out; stages={stages[-15:]}')

def stage(request_id, name):
    return next((s for s in stages if s.get('id') == request_id and s.get('stage') == name), None)

def request(provider, mode, tag, text, saved=None):
    message = dict(provider=provider, url=f'{base}?mode={mode}&tag={tag}', text=text, images=paths,
        clipboardText=saved)
    helper.stdin.write(json.dumps(message) + '\n')
    helper.stdin.flush()

def sends(tag):
    return [r for r in reports if r.get('tag') == tag and r['kind'] == 'send']

def check_send(request_id, provider, mode):
    tag = f'{provider}-{mode}'
    text = f'Question for {tag}'
    request(provider, mode, tag, text, f'clipboard before {tag}')
    until(lambda: stage(request_id, 'clipboard-restored') and len(sends(tag)) >= 1)
    assert not stage(request_id, 'failure'), stages
    assert stage(request_id, 'request')['banner'] is False
    assert stage(request_id, 'clipboard-restored')['text'] == f'clipboard before {tag}'
    result, = sends(tag)
    assert result['text'] == text, result
    assert [hashlib.sha256(base64.b64decode(f['bytes'])).digest() for f in result['files']] == \
        [hashlib.sha256(Path(p).read_bytes()).digest() for p in paths], result
    source = 'paste' if mode == 'hydrate' else mode
    accepted = [e for e in result['events'] if e['source'] == source]
    assert len(accepted) == 2 and all(e['trusted'] == (source == 'paste') for e in accepted), result
    print(f'PASS {tag}: two PNGs in order, text, one send, clipboard restored')

try:
    start_helper()
    until(lambda: any('webkit' in s for s in stages))
    assert any(s.get('webkit') is True for s in stages), 'WebKit 6.0 is required'
    for request_id, provider, mode in [(1, 'gemini', 'paste'), (2, 'chatgpt', 'drop')]:
        check_send(request_id, provider, mode)
    request('claude', 'none', 'reject', 'Must never send', 'clipboard before rejection')
    until(lambda: stage(3, 'failure'))
    assert stage(3, 'failure')['banner'] is True and not sends('reject')
    assert not stage(3, 'send') and stage(3, 'text'), stages
    print('PASS rejected paste and drop: text left in composer, banner shown, no send')
    request('claude', 'stale', 'old', 'Old question', 'clipboard before stale request')
    until(lambda: stage(4, 'text'))
    assert stage(4, 'text')['attached'] == 2
    # The old request owns PNG content, so Shell's next text snapshot is null.
    request('claude', 'paste', 'new', 'New question')
    until(lambda: stage(5, 'clipboard-restored') and sends('new'))
    # Wait beyond the old fixture's enable delay. Superseded controllers cannot submit.
    time.sleep(10.5)
    assert not sends('old') and len(sends('new')) == 1
    assert stage(5, 'clipboard-restored')['text'] == 'clipboard before stale request'
    assert sends('new')[0]['text'] == 'New question'
    assert len(sends('gemini-paste')) == len(sends('chatgpt-drop')) == 1
    print('PASS replacement request: old stages ignored, new request sends once, original clipboard text restored')
    check_send(6, 'claude', 'hydrate')
    assert any(r.get('tag') == 'claude-hydrate' and r['kind'] == 'hydrated' for r in reports)
    assert not any(r.get('tag') == 'claude-hydrate' and r['kind'] == 'decoy' for r in reports)
    assert not stage(6, 'drop'), stages
    request('gemini', 'runaway', 'memory-limit', 'The local fixture must be terminated')
    until(lambda: stage(7, 'web-process-terminated'), timeout=60)
    terminated = stage(7, 'web-process-terminated')
    assert terminated['reason'] == 'EXCEEDED_MEMORY_LIMIT', terminated
    assert terminated['banner'] == 'This page ran out of memory.' and terminated['revealed'] is True, terminated
    assert terminated['accelerationPolicy'] == 'NEVER', terminated
    assert terminated['webgl'] is False and terminated['canvasAcceleration'] is False, terminated
    assert stage(7, 'failure')['banner'] is True
    assert helper.poll() is None, 'The helper must survive a runaway web process'
    print('PASS local runaway allocation: EXCEEDED_MEMORY_LIMIT, memory banner, CPU rendering, helper alive')

    desktop('clipboard', text='Clipboard owned by the desktop')
    pids = web_processes()
    close_windows('gemini', 'chatgpt', 'claude')
    pages_closed(pids)
    assert helper.wait(timeout=10) == 0 and not helper.stdin.closed
    print('PASS last window closed: web processes end and helper exits with stdin still open')

    start_helper()
    check_send(1, 'gemini', 'paste')
    pids = web_processes()
    close_windows('gemini')
    pages_closed(pids)
    time.sleep(.5)
    assert helper.poll() is None, 'Restored text still needs its clipboard owner'
    assert desktop('clipboard-text')['text'] == 'clipboard before gemini-paste'
    print('PASS restored clipboard text survives window close while the web process ends')

    check_send(2, 'gemini', 'drop')
    pids = web_processes()
    desktop('clipboard', text='Desktop takes the clipboard while a new window is open')
    time.sleep(.5)
    assert helper.poll() is None, 'A new hand-off must cancel the pending exit'
    close_windows('gemini')
    pages_closed(pids)
    assert helper.wait(timeout=10) == 0
    print('PASS hand-off after close: fresh window, no exit on clipboard change until it closes')

    start_helper()
    request('claude', 'none', 'closed-rejection', 'Leave this screenshot for Ctrl+V')
    until(lambda: stage(1, 'failure'))
    pids = web_processes()
    close_windows('claude')
    pages_closed(pids)
    time.sleep(.5)
    assert helper.poll() is None, 'A failed hand-off must keep its screenshot clipboard owner'
    assert base64.b64decode(desktop('clipboard-image')['image']) == Path(paths[0]).read_bytes()
    desktop('clipboard', text='Desktop releases the screenshot owner')
    assert helper.wait(timeout=10) == 0
    print('PASS failed screenshot survives close; changing clipboard ownership exits the empty helper')

    start_helper()
    check_send(1, 'chatgpt', 'paste')
    pids = web_processes()
    helper.stdin.close()
    assert helper.wait(timeout=10) == 0
    pages_closed(pids)
    print('PASS shutdown releases an open window and its web process')
    print('DONE')
finally:
    if helper is not None:
        helper.stdin.close()
        try:
            helper.wait(timeout=10)
        except subprocess.TimeoutExpired:
            helper.kill()
            helper.wait()
    server.shutdown()
    selector.close()
    errors.seek(0)
    diagnostics = errors.read()
    if diagnostics:
        print(diagnostics, file=sys.stderr)
    assert 'A window is shown after it has been destroyed' not in diagnostics, diagnostics
PY
SESSION
