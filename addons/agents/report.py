#!/usr/bin/env python3
"""Report Claude Code, Codex and Antigravity hook events to Andromeda's GNOME Shell extension."""

import json
import mmap
import os
import re
import signal
import stat
import subprocess
import sys
from datetime import datetime
from itertools import islice
from pathlib import Path, PurePath
from time import monotonic

DEFAULT_AGENTS = ('claude', 'codex')
AGENTS = (*DEFAULT_AGENTS, 'agy')
EVENTS = frozenset((
    'SessionStart', 'UserPromptSubmit', 'PermissionRequest', 'Notification',
    'PostToolUse', 'Stop', 'StopFailure', 'Interrupt', 'SessionEnd',
))
NOTIFICATION_TYPES = frozenset(('permission_prompt', 'elicitation_dialog'))
SAFE_SESSION_RE = re.compile(r'^[A-Za-z0-9_-]{1,64}$')
# Closing emphasis, quotes and brackets may follow the mark. A backtick may not: `colou?r?` is code.
QUESTION_RE = re.compile('[?\uff1f\u061f][\\s*_~"\'\u2019\u201d\u00bb)\\]]*$')
MAX_STDIN = 1024 * 1024
MAX_TRANSCRIPT_BYTES = 256 * 1024
MAX_WORKTREE_TRANSCRIPT_BYTES = 256 * 1024 * 1024
MAX_REPORT_BYTES = 8192
MAX_FIELD_CHARS = 200
MAX_WORKTREES = 8
MAX_CWD_CHARS = 1024
MAX_ANCESTORS = 64
TOTAL_TIMEOUT = 5
INVALID_WORKTREE_PATH_RE = re.compile(r'[\0\n\v\f\r\x1c-\x1e\x85\u2028\u2029\ud800-\udfff]')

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


def _agent_from_proc(proc_root, pid, comm, allowed):
    if comm == 'codex' and comm in allowed:
        return comm, ()
    try:
        with open(os.path.join(proc_root, str(pid), 'cmdline'), 'rb') as stream:
            raw = stream.read(4096)
    except OSError:
        raw = b''
    argv0, *args = raw.decode('utf-8', errors='replace').split('\0')
    first = os.path.basename(argv0)
    name = comm if comm in allowed else first
    if name in allowed:
        return name, args
    if 'agy' not in allowed and first in ('node', 'nodejs', 'bun', 'deno'):
        for index, arg in enumerate(args):
            if not arg or arg.startswith('-'):
                continue
            name = os.path.basename(arg)
            if name in allowed:
                return name, args[index + 1:]
            break
    return None


AGY_PRINT_FLAGS = frozenset(('p', 'print', 'prompt'))
AGY_INTERACTIVE_FLAGS = frozenset(('i', 'prompt-interactive'))


def _agy_print_mode(args):
    """Whether agy runs one prompt and exits (`-p`, `--print`, `--prompt`, also `-print` and `=value`)."""
    skip = False
    for arg in args:
        if skip:
            skip = False
            continue
        if arg == '--':
            break
        if not arg.startswith('-'):
            continue
        name, has_value, _ = arg.lstrip('-').partition('=')
        if name in AGY_PRINT_FLAGS:
            return True
        # The prompt after -i is text, even when it reads like a flag.
        skip = name in AGY_INTERACTIVE_FLAGS and not has_value
    return False


def find_agent_process(proc_root, wanted=None):
    """Find the nearest matching ancestor and, for a terminal-less child, its Claude parent."""
    self_stat = _read_stat(proc_root, 'self')
    if self_stat is None:
        return None
    _, pid, _, at = self_stat
    allowed = (wanted,) if wanted in AGENTS else DEFAULT_AGENTS
    seen = set()
    agent = None
    agent_pid = 0
    agent_start = 0
    agent_tty = 0
    parent = 0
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
            match = _agent_from_proc(proc_root, pid, comm, allowed)
            if match is not None:
                agent, args = match
                if agent == 'claude':
                    options = args[:args.index('--')] if '--' in args else args
                    if not tty_nr or '-p' in options or '--print' in options:
                        return None
                if agent == 'agy' and tty_nr and _agy_print_mode(args):
                    return None
                agent_pid = pid
                agent_start = start
                agent_tty = tty_nr
        else:
            ancestors.append(pid)
            if not agent_tty and not parent and tty_nr and _agent_from_proc(proc_root, pid, comm, ('claude',)):
                parent = pid
            if len(ancestors) >= MAX_ANCESTORS:
                break
        pid = ppid

    if agent is None or (not agent_tty and not parent) or agent_pid <= 0 or agent_start < 0:
        return None
    return agent, agent_pid, agent_start, ancestors, at, parent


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


def _agy_event(data):
    event = data.get('hookEventName')
    if event == 'SessionStart':
        return event
    if event == 'PreInvocation':
        invocation = data.get('invocationNum')
        return 'UserPromptSubmit' if invocation == 0 and invocation is not False else None
    if event != 'Stop':
        return None
    reason = data.get('terminationReason')
    if reason == 'USER_CANCELED':
        return 'Interrupt'
    if reason in ('ERROR', 'MAX_INVOCATIONS', 'MAX_FORCED_INVOCATIONS', 'MAX_TOKEN_BUDGET_EXCEEDED'):
        return 'StopFailure'
    return 'Stop'


def _agy_last_reply(path):
    home = os.environ.get('HOME', '')
    if not os.path.isabs(home) or not isinstance(path, str) or not path.endswith('.jsonl'):
        return None
    root = PurePath(home) / '.gemini'
    try:
        parts = PurePath(path).relative_to(root).parts
        if '..' in parts:
            return None
        # Open each directory without following symlinks. NONBLOCK also lets us reject a FIFO without waiting.
        flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_DIRECTORY
        directory = os.open(root, flags)
        try:
            for part in parts[:-1]:
                child = os.open(part, flags, dir_fd=directory)
                os.close(directory)
                directory = child
            fd = os.open(parts[-1], os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=directory)
        finally:
            os.close(directory)
        with os.fdopen(fd, 'rb') as stream:
            info = os.fstat(stream.fileno())
            if not stat.S_ISREG(info.st_mode):
                return None
            stream.seek(max(0, info.st_size - MAX_TRANSCRIPT_BYTES))
            tail = stream.read(MAX_TRANSCRIPT_BYTES)
    except (OSError, ValueError):
        return None
    for line in reversed(tail.split(b'\n')):
        try:
            entry = json.loads(line)
        except (ValueError, RecursionError):
            continue
        if (isinstance(entry, dict) and entry.get('source') == 'MODEL' and
                entry.get('type') == 'PLANNER_RESPONSE' and isinstance(entry.get('content'), str)):
            return entry['content']
    return None


def _transcript_line(log, match):
    start = log.rfind(b'\n', 0, match) + 1
    end = log.find(b'\n', match)
    if end < 0:
        end = len(log)
    return log[start:end], end + 1


def _transcript_time(entry):
    timestamp = entry['timestamp']
    if not timestamp.endswith('Z'):
        raise ValueError
    return datetime.fromisoformat(timestamp).timestamp()


def _worktree_result_end(log, tool_id, after, deadline):
    marker = json.dumps(tool_id).encode()
    while monotonic() < deadline:
        match = log.find(marker, after)
        if match < 0:
            return float('inf')
        line, after = _transcript_line(log, match)
        try:
            entry = json.loads(line)
            if any(isinstance(tool, dict) and tool.get('type') == 'tool_result' and tool.get('tool_use_id') == tool_id
                   for tool in entry['message']['content']):
                return _transcript_time(entry) + 2
        except (ValueError, KeyError, TypeError, AttributeError):
            continue
    raise TimeoutError


def _worktree_windows(log, deadline):
    markers = (b'worktree add', b'EnterWorktree')
    matches = [log.find(marker) for marker in markers]
    windows = {}
    while any(match >= 0 for match in matches):
        if monotonic() >= deadline:
            raise TimeoutError
        line, after = _transcript_line(log, min(match for match in matches if match >= 0))
        for index, match in enumerate(matches):
            if 0 <= match < after:
                matches[index] = log.find(markers[index], after)
        try:
            entry = json.loads(line)
            if not isinstance(entry, dict) or entry.get('type') != 'assistant':
                continue
            times = set()
            for tool in entry.get('message', {}).get('content', []):
                if not isinstance(tool, dict) or tool.get('type') != 'tool_use':
                    continue
                name = tool.get('name')
                if name == 'Bash':
                    command = tool.get('input', {}).get('command')
                    if not isinstance(command, str) or 'worktree add' not in command:
                        continue
                elif name != 'EnterWorktree':
                    continue
                if monotonic() >= deadline:
                    raise TimeoutError
                cwd = Path(entry['cwd'])
                if not cwd.is_absolute():
                    raise ValueError
                start = _transcript_time(entry) - 1
                end = _worktree_result_end(log, tool['id'], after, deadline)
                times.add((start, end))
        except (ValueError, KeyError, TypeError, AttributeError):
            continue
        if times:
            windows.setdefault(cwd, set()).update(times)
    return windows


def _read_git_path(path):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, 'rb') as stream:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or not 0 < info.st_size <= 8192:
            raise ValueError
        return os.fsdecode(stream.read(8192).rstrip(b'\r\n'))


def _git_directory(folder):
    git = folder / '.git'
    try:
        mode = git.stat().st_mode
        if stat.S_ISDIR(mode):
            return git.resolve()
        if stat.S_ISREG(mode):
            prefix = 'gitdir: '
            target = _read_git_path(git)
            if target.startswith(prefix):
                admin = (folder / target[len(prefix):]).resolve()
                if admin.parent.name == 'worktrees':
                    return admin.parent.parent
    except (OSError, ValueError):
        return None
    return None


def _repositories(cwd):
    cwd = cwd.resolve()
    for folder in (cwd, *cwd.parents):
        try:
            if stat.S_ISDIR(folder.stat().st_mode):
                break
        except (OSError, ValueError):
            continue
    # A removed worktree can be the call's cwd. Look around the first folder still there.
    for ancestor in (folder, *folder.parents):
        git = _git_directory(ancestor)
        if git is not None:
            yield git
            break
    with os.scandir(folder) as entries:
        for entry in islice(entries, 256):
            try:
                if not entry.is_dir():
                    continue
                git = _git_directory(Path(entry.path))
            except OSError:
                continue
            if git is not None:
                yield git


def _open_worktrees(path):
    if not isinstance(path, str) or not os.path.isabs(path) or not path.endswith('.jsonl'):
        return []
    # Leave the D-Bus call time to deliver even when a transcript is large.
    deadline = monotonic() + 1
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        with os.fdopen(fd, 'rb'):
            info = os.fstat(fd)
            if not stat.S_ISREG(info.st_mode) or not 0 < info.st_size <= MAX_WORKTREE_TRANSCRIPT_BYTES:
                return []
            with mmap.mmap(fd, info.st_size, access=mmap.ACCESS_READ) as log:
                windows = _worktree_windows(log, deadline)
        repos = {}
        for cwd, times in windows.items():
            if monotonic() >= deadline:
                return []
            try:
                for git in _repositories(cwd):
                    repos.setdefault(git, set()).update(times)
            except (OSError, ValueError):
                continue
        open_trees = []
        for git, times in repos.items():
            try:
                entries = os.scandir(git / 'worktrees')
            except OSError:
                continue
            with entries:
                for entry in entries:
                    if monotonic() >= deadline:
                        return []
                    try:
                        if not entry.is_dir():
                            continue
                        admin = Path(entry.path)
                        created = (admin / 'commondir').stat().st_mtime
                        if not any(start <= created <= end for start, end in times):
                            continue
                        checkout = admin / _read_git_path(admin / 'gitdir')
                        if checkout.name != '.git':
                            continue
                        checkout.stat()
                        folder = str(checkout.parent.resolve())
                        if len(folder) > MAX_FIELD_CHARS or INVALID_WORKTREE_PATH_RE.search(folder) or folder in open_trees:
                            continue
                        open_trees.append(folder)
                        if len(open_trees) == MAX_WORKTREES:
                            return open_trees
                    except (OSError, ValueError):
                        continue
        return open_trees if monotonic() < deadline else []
    except Exception:
        return []


def _build_payload(data, agent, pid, start, ancestors, at, parent=0):
    agy = agent == 'agy'
    event = _agy_event(data) if agy else data.get('hook_event_name')
    if not isinstance(event, str) or event not in EVENTS:
        return None
    if event == 'Notification':
        kind = data.get('notification_type')
        if kind is not None and kind not in NOTIFICATION_TYPES:
            return None
    if data.get('agent_id') and event != 'PermissionRequest':
        return None

    session = data.get('conversationId' if agy else 'session_id')
    cwd = data.get('cwd')
    if not isinstance(session, str) or not session.strip():
        return None
    if not isinstance(cwd, str) or not cwd.startswith('/'):
        return None

    # A Notification's own 'title' is a heading such as "Permission needed", not the session's name.
    raw_title = None if agy else data.get('session_title')
    title = raw_title.strip()[:MAX_FIELD_CHARS] if isinstance(raw_title, str) and raw_title.strip() else None

    background = question = False
    if event == 'Stop':
        if agy:
            background = data.get('fullyIdle') is False
            question = _asks(_agy_last_reply(data.get('transcriptPath')))
        else:
            background = bool(data.get('background_tasks'))
            question = _asks(data.get('last_assistant_message'))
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
        'parent': parent,
        'worktrees': _open_worktrees(data.get('transcript_path')) if agent == 'claude' and event == 'Stop' else [],
    }
    encoded = json.dumps(payload, ensure_ascii=False, separators=(',', ':'))
    if len(encoded.encode('utf-8')) > MAX_REPORT_BYTES:
        payload['cwd'] = payload['cwd'][:MAX_FIELD_CHARS]
        while True:
            encoded = json.dumps(payload, ensure_ascii=False, separators=(',', ':'))
            if len(encoded.encode('utf-8')) <= MAX_REPORT_BYTES:
                break
            if not payload['worktrees']:
                return None
            payload['worktrees'].pop()
    return event, session, encoded


def _run():
    if not _has_session_bus():
        return
    wanted = sys.argv[1] if len(sys.argv) > 1 and sys.argv[1] in AGENTS else None
    proc_root = os.environ.get('ANDROMEDA_AGENTS_PROC') or '/proc'
    found = find_agent_process(proc_root, wanted)
    if found is None:
        return
    agent, pid, start, ancestors, at, parent = found

    raw = sys.stdin.buffer.read(MAX_STDIN + 1)
    if not raw or len(raw) > MAX_STDIN:
        return
    data = json.loads(raw.decode('utf-8'))
    if not isinstance(data, dict):
        return

    built = _build_payload(data, agent, pid, start, ancestors, at, parent)
    if built is None:
        return
    event, session, payload_json = built
    if agent == 'agy':
        if os.fork():
            return
        # The CLI can finish reading the hook's pipes as soon as the parent exits.
        os.closerange(0, 3)
    else:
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
