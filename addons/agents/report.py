#!/usr/bin/env python3
"""Report Claude Code and Codex hook events to Andromeda's GNOME Shell extension."""

import json
import os
import re
import signal
import subprocess
import sys

AGENTS = ('claude', 'codex')
EVENTS = frozenset((
    'SessionStart', 'UserPromptSubmit', 'PermissionRequest', 'Notification',
    'PostToolUse', 'Stop', 'StopFailure', 'Interrupt', 'SessionEnd',
))
NOTIFICATION_TYPES = frozenset(('permission_prompt', 'elicitation_dialog'))
SAFE_SESSION_RE = re.compile(r'^[A-Za-z0-9_-]{1,64}$')
# Closing emphasis, quotes and brackets may follow the mark. A backtick may not: `colou?r?` is code.
QUESTION_RE = re.compile('[?\uff1f\u061f][\\s*_~"\'\u2019\u201d\u00bb)\\]]*$')
MAX_STDIN = 1024 * 1024
MAX_REPORT_BYTES = 8192
MAX_FIELD_CHARS = 200
MAX_CWD_CHARS = 1024
MAX_ANCESTORS = 64
TOTAL_TIMEOUT = 5

DBUS_DEST = 'org.gnome.Shell'
DBUS_PATH = '/org/gnome/Shell/Extensions/Andromeda/Agents'
DBUS_METHOD = 'org.gnome.Andromeda.Agents.Report'


def gvariant_quote(text):
    """Quote a string as a GVariant text-format string literal."""
    out = ["'"]
    for ch in text:
        code = ord(ch)
        if code == 0 or 0xD800 <= code <= 0xDFFF:
            continue
        if ch == '\\':
            out.append('\\\\')
        elif ch == "'":
            out.append("\\'")
        elif ch == '\n':
            out.append('\\n')
        elif ch == '\r':
            out.append('\\r')
        elif ch == '\t':
            out.append('\\t')
        elif code < 0x20 or code == 0x7F:
            out.append(f'\\u{code:04x}')
        else:
            out.append(ch)
    out.append("'")
    return ''.join(out)


def _read_stat(proc_root, pid):
    try:
        with open(os.path.join(proc_root, str(pid), 'stat'), 'r', encoding='utf-8', errors='replace') as stream:
            raw = stream.read()
    except OSError:
        return None
    left = raw.find('(')
    right = raw.rfind(')')
    if left < 0 or right <= left:
        return None
    comm = raw[left + 1:right]
    fields = raw[right + 1:].split()
    if len(fields) < 20:
        return None
    try:
        ppid = int(fields[1])
        tty_nr = int(fields[4])
        start = int(fields[19])
    except ValueError:
        return None
    return comm, ppid, tty_nr, start


def _agent_from_proc(proc_root, pid, comm):
    if comm in AGENTS:
        return comm
    try:
        with open(os.path.join(proc_root, str(pid), 'cmdline'), 'rb') as stream:
            raw = stream.read(4096)
    except OSError:
        return None
    parts = [part.decode('utf-8', errors='replace') for part in raw.split(b'\0') if part]
    if not parts:
        return None
    first = os.path.basename(parts[0])
    if first in AGENTS:
        return first
    if first in ('node', 'nodejs', 'bun', 'deno'):
        for arg in parts[1:]:
            if arg.startswith('-'):
                continue
            name = os.path.basename(arg)
            if name in AGENTS:
                return name
            break
    return None


def find_agent_process(proc_root, wanted=None):
    """Walk ancestors from /proc/self/stat to find the nearest claude or codex process."""
    self_stat = _read_stat(proc_root, 'self')
    if self_stat is None:
        return None
    _, pid, _, at = self_stat
    allowed = {wanted} if wanted in AGENTS else set(AGENTS)
    seen = set()
    agent = None
    agent_pid = 0
    agent_start = 0
    agent_tty = 0
    ancestors = []

    for _ in range(MAX_ANCESTORS * 2):
        if pid <= 1 or pid in seen:
            break
        seen.add(pid)
        stat = _read_stat(proc_root, pid)
        if stat is None:
            break
        comm, ppid, tty_nr, start = stat
        if agent is None:
            matched = _agent_from_proc(proc_root, pid, comm)
            if matched in allowed:
                agent = matched
                agent_pid = pid
                agent_start = start
                agent_tty = tty_nr
        else:
            ancestors.append(pid)
            if len(ancestors) >= MAX_ANCESTORS:
                break
        pid = ppid

    if agent is None or agent_tty == 0 or agent_pid <= 0 or agent_start < 0:
        return None
    return agent, agent_pid, agent_start, ancestors, at


def _has_session_bus():
    if os.environ.get('DBUS_SESSION_BUS_ADDRESS'):
        return True
    runtime = os.environ.get('XDG_RUNTIME_DIR')
    return bool(runtime and os.path.isabs(runtime) and os.path.exists(os.path.join(runtime, 'bus')))


def _ensure_private_dir(path):
    if os.path.islink(path):
        return False
    try:
        os.mkdir(path, 0o700)
    except FileExistsError:
        if os.path.islink(path) or not os.path.isdir(path):
            return False
    except OSError:
        return False
    return True


def _update_waiting_marker(session_id, waiting):
    runtime = os.environ.get('XDG_RUNTIME_DIR')
    if not runtime or not os.path.isabs(runtime) or not SAFE_SESSION_RE.fullmatch(session_id):
        return
    base = os.path.join(runtime, 'andromeda')
    directory = os.path.join(base, 'agents')
    marker = os.path.join(directory, session_id)
    if waiting:
        if not (_ensure_private_dir(base) and _ensure_private_dir(directory)):
            return
        try:
            fd = os.open(marker, os.O_WRONLY | os.O_CREAT | os.O_NOFOLLOW, 0o600)
            os.close(fd)
        except OSError:
            pass
    else:
        if os.path.islink(base) or os.path.islink(directory):
            return
        try:
            os.unlink(marker)
        except OSError:
            pass


def _asks(text):
    """Whether an agent's last message ends with a question. Only this yes or no leaves the hook."""
    return isinstance(text, str) and QUESTION_RE.search(text[-200:]) is not None


def _build_payload(data, agent, pid, start, ancestors, at):
    event = data.get('hook_event_name')
    if not isinstance(event, str) or event not in EVENTS:
        return None
    if event == 'Notification':
        kind = data.get('notification_type')
        if kind is not None and kind not in NOTIFICATION_TYPES:
            return None
    if data.get('agent_id') and event != 'PermissionRequest':
        return None

    session = data.get('session_id')
    cwd = data.get('cwd')
    if not isinstance(session, str) or not session.strip():
        return None
    if not isinstance(cwd, str) or not cwd.startswith('/'):
        return None

    # A Notification's own 'title' is a heading such as "Permission needed", not the session's name.
    raw_title = data.get('session_title')
    title = raw_title.strip()[:MAX_FIELD_CHARS] if isinstance(raw_title, str) and raw_title.strip() else None

    background = bool(data.get('background_tasks')) if event == 'Stop' else False
    question = event == 'Stop' and _asks(data.get('last_assistant_message'))
    payload = {
        'v': 1,
        'agent': agent,
        'event': event,
        'session': session[:MAX_FIELD_CHARS],
        'cwd': cwd[:MAX_CWD_CHARS],
        'title': title,
        'background': background,
        'question': question,
        'pid': pid,
        'start': start,
        'ancestors': ancestors,
        # When this hook started: background hooks can overtake each other.
        'at': at,
    }
    encoded = json.dumps(payload, ensure_ascii=False, separators=(',', ':'))
    if len(encoded.encode('utf-8')) > MAX_REPORT_BYTES:
        payload['cwd'] = payload['cwd'][:MAX_FIELD_CHARS]
        encoded = json.dumps(payload, ensure_ascii=False, separators=(',', ':'))
        if len(encoded.encode('utf-8')) > MAX_REPORT_BYTES:
            return None
    return event, session, encoded


def _run():
    if not _has_session_bus():
        return
    wanted = sys.argv[1] if len(sys.argv) > 1 and sys.argv[1] in AGENTS else None
    proc_root = os.environ.get('ANDROMEDA_AGENTS_PROC') or '/proc'
    found = find_agent_process(proc_root, wanted)
    if found is None:
        return
    agent, pid, start, ancestors, at = found

    raw = sys.stdin.buffer.read(MAX_STDIN + 1)
    if not raw or len(raw) > MAX_STDIN:
        return
    data = json.loads(raw.decode('utf-8'))
    if not isinstance(data, dict):
        return

    built = _build_payload(data, agent, pid, start, ancestors, at)
    if built is None:
        return
    event, session, payload_json = built
    _update_waiting_marker(session, event in ('PermissionRequest', 'Notification'))

    subprocess.run(
        [
            'gdbus', 'call', '--session', '--timeout', '2',
            '--dest', DBUS_DEST,
            '--object-path', DBUS_PATH,
            '--method', DBUS_METHOD,
            gvariant_quote(payload_json),
        ],
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        timeout=3,
        check=False,
    )


def main():
    try:
        signal.signal(signal.SIGALRM, lambda *_args: os._exit(0))
        signal.alarm(TOTAL_TIMEOUT)
        _run()
    except BaseException:
        pass
    finally:
        sys.exit(0)


if __name__ == '__main__':
    main()
