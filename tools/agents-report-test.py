#!/usr/bin/env python3
"""Unit tests for addons/agents/report.py (display-free, fake gdbus and fake /proc)."""

import importlib.util
import json
import os
from pathlib import Path
import shlex
import stat
import subprocess
import sys
import time
from datetime import datetime, timezone
from tempfile import TemporaryDirectory

ROOT = Path(__file__).resolve().parent.parent
REPORTER = ROOT / 'addons' / 'agents' / 'report.py'


def load_reporter():
    spec = importlib.util.spec_from_file_location('agents_report', REPORTER)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def unquote_gvariant_string(text):
    assert len(text) >= 2 and text[0] == "'" and text[-1] == "'", f'not single-quoted: {text!r}'
    out = []
    i = 1
    end = len(text) - 1
    while i < end:
        ch = text[i]
        if ch == '\\':
            i += 1
            assert i < end, f'dangling escape in {text!r}'
            esc = text[i]
            if esc in ('\\', "'", '"'):
                out.append(esc)
            elif esc == 'n':
                out.append('\n')
            elif esc == 'r':
                out.append('\r')
            elif esc == 't':
                out.append('\t')
            elif esc == 'u':
                code = int(text[i + 1:i + 5], 16)
                out.append(chr(code))
                i += 4
            else:
                raise AssertionError(f'unexpected escape \\{esc} in {text!r}')
        else:
            assert ch != "'", f'unescaped single quote in {text!r}'
            out.append(ch)
        i += 1
    return ''.join(out)


def write_stat(proc_dir, pid, comm, ppid, tty_nr, start, cmdline=None):
    entry = proc_dir / str(pid)
    entry.mkdir(parents=True, exist_ok=True)
    # Fields after (comm): state ppid pgrp session tty_nr tpgid flags minflt cminflt majflt cmajflt
    # utime stime cutime cstime priority nice num_threads itrealvalue starttime
    after = ['S', str(ppid), '1', '1', str(tty_nr)] + ['0'] * 14 + [str(start), '0']
    (entry / 'stat').write_text(f'{pid} ({comm}) {" ".join(after)}\n', encoding='utf-8')
    if cmdline is not None:
        (entry / 'cmdline').write_bytes(b'\0'.join(part.encode('utf-8') for part in cmdline) + b'\0')


def make_proc_tree(proc_dir, agent_comm='claude', tty_nr=34816, agent_cmdline=None, with_agent=True):
    # Clear existing entries if any
    if proc_dir.exists():
        for child in proc_dir.iterdir():
            if child.is_dir():
                for sub in child.iterdir():
                    sub.unlink()
                child.rmdir()
            else:
                child.unlink()
    proc_dir.mkdir(parents=True, exist_ok=True)
    write_stat(proc_dir, 'self', 'python3', 500, tty_nr, 900)
    write_stat(proc_dir, 500, 'sh', 400, tty_nr, 800)
    if with_agent:
        write_stat(proc_dir, 400, agent_comm, 300, tty_nr, 456789, cmdline=agent_cmdline)
    else:
        write_stat(proc_dir, 400, 'bash', 300, tty_nr, 456789)
    write_stat(proc_dir, 300, 'zsh (login)', 200, tty_nr, 234567)
    write_stat(proc_dir, 200, 'ptyxis', 1, 0, 123456)


def make_fake_gdbus(bin_dir, log_file, exit_code=0, stderr_text='', delay=0):
    script = bin_dir / 'gdbus'
    script.write_text(
        f'#!{sys.executable}\n'
        'import json, sys, time\n'
        f'time.sleep({delay!r})\n'
        f'with open({str(log_file)!r}, "a", encoding="utf-8") as stream:\n'
        '    stream.write(json.dumps(sys.argv[1:], ensure_ascii=False) + "\\n")\n'
        + (f'sys.stderr.write({stderr_text!r})\n' if stderr_text else '')
        + f'sys.exit({exit_code})\n',
        encoding='utf-8',
    )
    script.chmod(0o755)


def read_calls(log_file):
    if not log_file.exists():
        return []
    lines = [line for line in log_file.read_text(encoding='utf-8').splitlines() if line]
    log_file.write_text('', encoding='utf-8')
    return [json.loads(line) for line in lines]


def run_reporter(payload, env, args=()):
    data = payload.encode('utf-8') if isinstance(payload, str) else payload
    result = subprocess.run(
        [sys.executable, '-I', str(REPORTER), *args],
        input=data,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        env=env,
        timeout=5,
        check=False,
    )
    assert result.returncode == 0, f'expected exit 0, got {result.returncode}'
    assert result.stdout == b'', f'expected silent stdout, got {result.stdout!r}'
    assert result.stderr == b'', f'expected silent stderr, got {result.stderr!r}'
    return result


def test_gvariant_quote():
    mod = load_reporter()
    samples = [
        'plain ascii',
        "single ' quote and double \" quote",
        'back\\slash and \\\'combo',
        'line1\nline2\r\ttab',
        'ctrl\x01\x07\x1f\x7fend',
        'non-ASCII café 日本語 😀 ﷽',
        json.dumps({'title': "it's \"a\" \\test\ncafé 😀"}, ensure_ascii=False),
    ]
    glib = None
    try:
        from gi.repository import GLib  # type: ignore
        glib = GLib
    except Exception:
        pass
    for sample in samples:
        quoted = mod.gvariant_quote(sample)
        assert unquote_gvariant_string(quoted) == sample, f'roundtrip failed for {sample!r}: {quoted!r}'
        if glib is not None:
            parsed = glib.Variant.parse(glib.VariantType.new('s'), quoted)
            assert parsed.get_string() == sample, f'GLib.Variant.parse mismatch for {sample!r}'


def test_events_and_privacy():
    events = [
        'SessionStart', 'UserPromptSubmit', 'PermissionRequest', 'Notification',
        'PostToolUse', 'Stop', 'StopFailure', 'Interrupt', 'SessionEnd',
    ]
    secrets = [
        'SECRET_PROMPT_TEXT', 'SECRET_ANSWER_TEXT', 'SECRET_SHELL_COMMAND',
        'SECRET_TOOL_INPUT', '/home/secret/transcript.jsonl', 'SECRET_BODY',
    ]
    with TemporaryDirectory(prefix='andromeda-agents-report-') as tmp:
        tmp_path = Path(tmp)
        bin_dir = tmp_path / 'bin'
        bin_dir.mkdir()
        log_file = tmp_path / 'gdbus.log'
        make_fake_gdbus(bin_dir, log_file)
        proc_dir = tmp_path / 'proc'
        runtime_dir = tmp_path / 'runtime'
        runtime_dir.mkdir(mode=0o700)

        base_env = {
            'PATH': f'{bin_dir}:{os.environ.get("PATH", "/usr/bin:/bin")}',
            'XDG_RUNTIME_DIR': str(runtime_dir),
            'DBUS_SESSION_BUS_ADDRESS': 'unix:path=/tmp/fake-bus',
            'ANDROMEDA_AGENTS_PROC': str(proc_dir),
        }

        for agent in ('claude', 'codex'):
            make_proc_tree(proc_dir, agent_comm=agent)
            for event in events:
                fixture = {
                    'hook_event_name': event,
                    'session_id': f'{agent}-sess-1',
                    'cwd': f'/work/{agent}/café',
                    'session_title': f"Fix 'quotes' \"&\" \\slash {agent}",
                    'prompt': secrets[0],
                    'last_assistant_message': secrets[1],
                    'command': secrets[2],
                    'tool_input': {'cmd': secrets[3]},
                    'transcript_path': secrets[4],
                    'message': secrets[5],
                    'background_tasks': [{'id': 'bg1'}] if event == 'Stop' and agent == 'claude' else [],
                }
                if event == 'Notification':
                    fixture['notification_type'] = 'permission_prompt'

                # Invoke without agent arg (auto-detected from ancestors) and with explicit arg.
                run_reporter(json.dumps(fixture), base_env)
                calls = read_calls(log_file)
                assert len(calls) == 1, f'expected 1 gdbus call for {agent}/{event}, got {len(calls)}'
                argv = calls[0]
                assert argv[:-1] == [
                    'call', '--session', '--timeout', '2',
                    '--dest', 'org.gnome.Shell',
                    '--object-path', '/org/gnome/Shell/Extensions/Andromeda/Agents',
                    '--method', 'org.gnome.Andromeda.Agents.Report',
                ], f'unexpected gdbus argv: {argv[:-1]}'
                raw_json = unquote_gvariant_string(argv[-1])
                assert len(raw_json.encode('utf-8')) <= 8192
                for secret in secrets:
                    assert secret not in raw_json, f'private field leaked in {agent}/{event}: {secret}'
                report = json.loads(raw_json)
                assert set(report.keys()) == {
                    'v', 'agent', 'event', 'session', 'cwd', 'title', 'background', 'question', 'pid', 'start', 'ancestors', 'at',
                    'parent', 'worktrees',
                }
                assert report['v'] == 1
                assert report['agent'] == agent
                assert report['event'] == event
                assert report['session'] == f'{agent}-sess-1'
                assert report['cwd'] == f'/work/{agent}/café'
                assert report['title'] == f"Fix 'quotes' \"&\" \\slash {agent}"
                assert report['background'] is (event == 'Stop' and agent == 'claude')
                assert report['pid'] == 400
                assert report['start'] == 456789
                assert report['ancestors'] == [300, 200]
                assert report['at'] == 900
                assert report['parent'] == 0 and report['worktrees'] == []

        # A last message that ends with a question waits for the user. Only the answer yes or no is sent.
        for message, asks in [('Do you want me to run it?', True), ('Done.\n\n**Ship it?**\n', True), ('Which one ("a" or "b?")', True),
                              ('\u5b9f\u884c\u3057\u307e\u3059\u304b\uff1f', True), ('Continue?\u00a0', True), ('Use `colou?r?`', False), ('Why? Because it broke.', False), ('', False), (None, False), (['?'], False)]:
            run_reporter(json.dumps({'hook_event_name': 'Stop', 'session_id': 'asks', 'cwd': '/tmp',
                                     'last_assistant_message': message, 'background_tasks': [{'id': 'bg1'}]}), base_env)
            report = json.loads(unquote_gvariant_string(read_calls(log_file)[0][-1]))
            assert report['question'] is asks and report['background'] is True, f'{message!r}: {report}'
        run_reporter(json.dumps({'hook_event_name': 'UserPromptSubmit', 'session_id': 'asks', 'cwd': '/tmp',
                                 'last_assistant_message': 'Run it?'}), base_env)
        assert json.loads(unquote_gvariant_string(read_calls(log_file)[0][-1]))['question'] is False

        # Node-wrapped codex process (comm='node', cmdline=['node', '/home/u/.npm-global/bin/codex'])
        make_proc_tree(proc_dir, agent_comm='node', agent_cmdline=['node', '/home/u/.npm-global/bin/codex'])
        run_reporter(json.dumps({'hook_event_name': 'SessionStart', 'session_id': 's-node', 'cwd': '/tmp'}), base_env)
        calls = read_calls(log_file)
        assert len(calls) == 1 and json.loads(unquote_gvariant_string(calls[0][-1]))['agent'] == 'codex'

        # Explicit agent arg overrides ambiguity
        make_proc_tree(proc_dir, agent_comm='claude')
        run_reporter(json.dumps({'hook_event_name': 'SessionStart', 'session_id': 's-arg', 'cwd': '/tmp'}),
                     base_env, args=('claude',))
        assert len(read_calls(log_file)) == 1
        run_reporter(json.dumps({'hook_event_name': 'SessionStart', 'session_id': 's-arg', 'cwd': '/tmp'}),
                     base_env, args=('codex',))
        assert len(read_calls(log_file)) == 0, 'mismatched explicit agent arg exits without sending'


def test_waiting_markers_and_post_tool_gate():
    with TemporaryDirectory(prefix='andromeda-agents-marker-') as tmp:
        tmp_path = Path(tmp)
        bin_dir = tmp_path / 'bin'
        bin_dir.mkdir()
        log_file = tmp_path / 'gdbus.log'
        make_fake_gdbus(bin_dir, log_file)
        proc_dir = tmp_path / 'proc'
        make_proc_tree(proc_dir, agent_comm='claude')
        runtime_dir = tmp_path / 'runtime'
        runtime_dir.mkdir(mode=0o700)

        env = {
            'PATH': f'{bin_dir}:{os.environ.get("PATH", "/usr/bin:/bin")}',
            'XDG_RUNTIME_DIR': str(runtime_dir),
            'DBUS_SESSION_BUS_ADDRESS': 'unix:path=/tmp/fake-bus',
            'ANDROMEDA_AGENTS_PROC': str(proc_dir),
        }
        waiting_dir = runtime_dir / 'andromeda' / 'agents'
        marker = waiting_dir / 'safe_Session-1'

        # PermissionRequest creates marker file (mode 0600 in 0700 dir).
        run_reporter(json.dumps({'hook_event_name': 'PermissionRequest', 'session_id': 'safe_Session-1', 'cwd': '/tmp'}), env)
        assert marker.is_file(), 'PermissionRequest must create waiting marker'
        assert stat.S_IMODE(waiting_dir.stat().st_mode) == 0o700
        assert stat.S_IMODE(marker.stat().st_mode) == 0o600
        assert len(read_calls(log_file)) == 1

        # PostToolUse shell check runs report.py when marker exists and deletes marker.
        post_cmd = (
            'd="$XDG_RUNTIME_DIR/andromeda/agents"; '
            'if [ -n "$XDG_RUNTIME_DIR" ] && [ -d "$d" ]; then '
            f'for f in "$d"/*; do if [ -e "$f" ]; then {shlex.quote(sys.executable)} -I {shlex.quote(str(REPORTER))}; break; fi; done; fi; exit 0'
        )
        res = subprocess.run(
            ['sh', '-c', post_cmd],
            input=json.dumps({'hook_event_name': 'PostToolUse', 'session_id': 'safe_Session-1', 'cwd': '/tmp'}).encode(),
            stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=env, timeout=5, check=False,
        )
        assert res.returncode == 0 and res.stdout == b'' and res.stderr == b''
        assert not marker.exists(), 'PostToolUse deletes the session waiting marker'
        assert len(read_calls(log_file)) == 1

        # With marker gone, PostToolUse shell check exits 0 immediately without calling report.py or gdbus.
        res = subprocess.run(
            ['sh', '-c', post_cmd],
            input=json.dumps({'hook_event_name': 'PostToolUse', 'session_id': 'safe_Session-1', 'cwd': '/tmp'}).encode(),
            stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=env, timeout=5, check=False,
        )
        assert res.returncode == 0 and res.stdout == b'' and res.stderr == b''
        assert len(read_calls(log_file)) == 0, 'empty waiting dir skips python3 completely'

        # Matching Notification (elicitation_dialog) creates marker; non-matching Notification is ignored.
        run_reporter(json.dumps({
            'hook_event_name': 'Notification', 'notification_type': 'idle_prompt',
            'session_id': 'safe_Session-1', 'cwd': '/tmp',
        }), env)
        assert not marker.exists() and len(read_calls(log_file)) == 0

        run_reporter(json.dumps({
            'hook_event_name': 'Notification', 'notification_type': 'elicitation_dialog',
            'session_id': 'safe_Session-1', 'cwd': '/tmp', 'title': 'Permission needed',
        }), env)
        calls = read_calls(log_file)
        assert marker.is_file() and len(calls) == 1
        assert 'Permission needed' not in json.dumps(calls), "a notification's heading is not the session's title"

        # Next event (UserPromptSubmit) deletes the marker.
        run_reporter(json.dumps({'hook_event_name': 'UserPromptSubmit', 'session_id': 'safe_Session-1', 'cwd': '/tmp'}), env)
        assert not marker.exists() and len(read_calls(log_file)) == 1

        # Unsafe session ids never create a marker file.
        for unsafe in ('../escape', 'has/slash', 'with space', 'a' * 65):
            run_reporter(json.dumps({'hook_event_name': 'PermissionRequest', 'session_id': unsafe, 'cwd': '/tmp'}), env)
            assert list(waiting_dir.iterdir()) == [], f'unsafe session id created a file: {unsafe!r}'
            assert len(read_calls(log_file)) == 1


def test_filters_and_error_resilience():
    with TemporaryDirectory(prefix='andromeda-agents-edge-') as tmp:
        tmp_path = Path(tmp)
        bin_dir = tmp_path / 'bin'
        bin_dir.mkdir()
        log_file = tmp_path / 'gdbus.log'
        make_fake_gdbus(bin_dir, log_file)
        proc_dir = tmp_path / 'proc'
        runtime_dir = tmp_path / 'runtime'
        runtime_dir.mkdir(mode=0o700)

        env = {
            'PATH': f'{bin_dir}:{os.environ.get("PATH", "/usr/bin:/bin")}',
            'XDG_RUNTIME_DIR': str(runtime_dir),
            'DBUS_SESSION_BUS_ADDRESS': 'unix:path=/tmp/fake-bus',
            'ANDROMEDA_AGENTS_PROC': str(proc_dir),
        }
        valid = json.dumps({'hook_event_name': 'UserPromptSubmit', 'session_id': 's1', 'cwd': '/tmp'})

        # Without session bus: exit 0 silently, no gdbus call.
        make_proc_tree(proc_dir, agent_comm='claude', tty_nr=34816)
        no_bus_env = {k: v for k, v in env.items() if k != 'DBUS_SESSION_BUS_ADDRESS'}
        run_reporter(valid, no_bus_env)
        assert read_calls(log_file) == [], 'no session bus must not call gdbus'

        # Without controlling terminal (tty_nr == 0): exit 0 silently, no gdbus call.
        make_proc_tree(proc_dir, agent_comm='claude', tty_nr=0)
        run_reporter(valid, env)
        assert read_calls(log_file) == [], 'no controlling terminal must not call gdbus'

        # Without agent ancestor: exit 0 silently.
        make_proc_tree(proc_dir, with_agent=False)
        run_reporter(valid, env)
        assert read_calls(log_file) == [], 'no agent ancestor must not call gdbus'

        # Subagent events dropped except PermissionRequest.
        make_proc_tree(proc_dir, agent_comm='claude', tty_nr=34816)
        for dropped in ('SessionStart', 'UserPromptSubmit', 'PostToolUse', 'Stop', 'SessionEnd'):
            run_reporter(json.dumps({
                'hook_event_name': dropped, 'session_id': 's1', 'cwd': '/tmp', 'agent_id': 'sub-1',
            }), env)
        assert read_calls(log_file) == [], 'subagent non-permission events must be dropped'

        run_reporter(json.dumps({
            'hook_event_name': 'PermissionRequest', 'session_id': 's1', 'cwd': '/tmp', 'agent_id': 'sub-1',
        }), env)
        assert len(read_calls(log_file)) == 1, 'subagent PermissionRequest must be sent'

        # Broken JSON, empty stdin, invalid UTF-8, > 1 MB, bad fields: all exit 0 silently.
        for bad in (
            b'', b'{broken', b'[]', b'"string"', b'\xff\xfe',
            b'{"hook_event_name":"UserPromptSubmit","session_id":"s1","cwd":"relative"}',
            b'{"hook_event_name":"UnknownEvent","session_id":"s1","cwd":"/tmp"}',
            b'{"hook_event_name":"UserPromptSubmit","session_id":"  ","cwd":"/tmp"}',
            b'{"hook_event_name":"UserPromptSubmit","session_id":"s1","cwd":"/tmp","pad":"' + b'x' * (1024 * 1024) + b'"}',
        ):
            run_reporter(bad, env)
        assert read_calls(log_file) == [], 'malformed inputs must not call gdbus'

        # Failing gdbus (exit 1 + stderr) and missing gdbus both stay silent and exit 0.
        make_fake_gdbus(bin_dir, log_file, exit_code=1, stderr_text='GDBus.Error: boom\n')
        run_reporter(valid, env)
        assert len(read_calls(log_file)) == 1
        no_gdbus_env = {**env, 'PATH': str(tmp_path / 'empty-bin')}
        (tmp_path / 'empty-bin').mkdir()
        run_reporter(valid, no_gdbus_env)


def test_agy_events_and_transcript():
    reporter = load_reporter()
    base = {'conversationId': 'agy-1', 'cwd': '/tmp/project', 'session_title': 'Ignored'}

    def build(event, **fields):
        built = reporter._build_payload({**base, **fields, 'hookEventName': event}, 'agy', 400, 456789, [300], 900)
        return json.loads(built[2]) if built else None

    assert build('SessionStart') == {
        'v': 1, 'agent': 'agy', 'event': 'SessionStart', 'session': 'agy-1', 'cwd': '/tmp/project',
        'title': None, 'background': False, 'question': False, 'pid': 400, 'start': 456789,
        'ancestors': [300], 'at': 900, 'parent': 0, 'worktrees': [],
    }
    for value in (0, 0.0):
        assert build('PreInvocation', invocationNum=value)['event'] == 'UserPromptSubmit'
    for value in (False, '0', 1, -1, None):
        assert build('PreInvocation', invocationNum=value) is None
    assert build('PreInvocation') is None
    for event in ('PreToolUse', 'PostToolUse', 'PostInvocation', 'PermissionRequest', 'Notification', None):
        assert build(event) is None
    assert build('SessionStart', conversationId='') is None
    assert build('SessionStart', cwd='relative') is None
    for reason, event in (
        ('USER_CANCELED', 'Interrupt'), ('ERROR', 'StopFailure'), ('MAX_INVOCATIONS', 'StopFailure'),
        ('MAX_FORCED_INVOCATIONS', 'StopFailure'), ('MAX_TOKEN_BUDGET_EXCEEDED', 'StopFailure'),
        ('NO_TOOL_CALL', 'Stop'), ('TERMINAL_STEP_TYPE', 'Stop'), ('TERMINAL_CUSTOM_HOOK', 'Stop'),
        ('INJECTED_RESPONSE', 'Stop'), ('FUTURE_REASON', 'Stop'),
    ):
        payload = build('Stop', terminationReason=reason, fullyIdle=False)
        assert (payload['event'], payload['background'], payload['question']) == (event, event == 'Stop', False), reason
    for fields in ({}, {'fullyIdle': True}, {'fullyIdle': 0}):
        assert build('Stop', **fields)['background'] is False

    with TemporaryDirectory(prefix='andromeda-agy-transcript-') as tmp:
        home = Path(tmp)
        directory = home / '.gemini' / 'sessions'
        directory.mkdir(parents=True)
        transcript = directory / 'turn.jsonl'
        question = json.dumps({'source': 'MODEL', 'type': 'PLANNER_RESPONSE', 'content': 'Private reply?'}) + '\n'
        other_lines = '\n'.join((
            '{malformed', 'null', json.dumps({'source': 'USER', 'type': 'PLANNER_RESPONSE', 'content': 'Ignore me'}),
            json.dumps({'source': 'MODEL', 'type': 'TOOL_CALL', 'content': 'Ignore me'}),
            json.dumps({'source': 'MODEL', 'type': 'PLANNER_RESPONSE', 'content': ['Ignore me']}),
        ))
        outside = home / 'outside.jsonl'
        outside.write_text(question, encoding='utf-8')
        wrong_suffix = directory / 'turn.json'
        wrong_suffix.write_text(question, encoding='utf-8')
        symlink = directory / 'link.jsonl'
        symlink.symlink_to(transcript)
        symlink_dir = directory / 'linked-dir'
        symlink_dir.symlink_to(home, target_is_directory=True)
        fifo = directory / 'pipe.jsonl'
        os.mkfifo(fifo)
        saved_home = os.environ.get('HOME')
        os.environ['HOME'] = str(home)
        try:
            filler = 'x' * (reporter.MAX_TRANSCRIPT_BYTES + 1) + '\n'
            transcript.write_text(filler + question + other_lines, encoding='utf-8')
            payload = build('Stop', transcriptPath=str(transcript))
            assert payload == {**build('Stop'), 'question': True}, 'only the question flag leaves the reporter'
            for reason in ('USER_CANCELED', 'ERROR'):
                assert not build('Stop', terminationReason=reason, transcriptPath=str(transcript))['question']
            for path in (outside, wrong_suffix, symlink, symlink_dir / outside.name, fifo,
                         '../../outside.jsonl', directory / '../../outside.jsonl', directory / 'missing.jsonl'):
                assert not build('Stop', transcriptPath=str(path))['question'], path
            transcript.write_text(question + filler + other_lines, encoding='utf-8')
            assert not build('Stop', transcriptPath=str(transcript))['question'], 'the reply is before the tail'
            transcript.write_text(other_lines, encoding='utf-8')
            assert not build('Stop', transcriptPath=str(transcript))['question'], 'no model reply'
            transcript.write_text(question + question.replace('Private reply?', 'Later answer.'), encoding='utf-8')
            assert not build('Stop', transcriptPath=str(transcript))['question'], 'use the latest reply'
        finally:
            if saved_home is None:
                del os.environ['HOME']
            else:
                os.environ['HOME'] = saved_home


def test_agy_process_and_fork():
    reporter = load_reporter()
    with TemporaryDirectory(prefix='andromeda-agy-hook-') as tmp:
        root = Path(tmp)
        proc = root / 'proc'
        make_proc_tree(proc, agent_comm='agy')
        assert reporter.find_agent_process(proc) is None, 'no argument never picks agy'
        assert reporter.find_agent_process(proc, 'agy')[:2] == ('agy', 400), 'agy comm'
        write_stat(proc, 300, 'claude', 200, 34816, 234567)
        assert reporter.find_agent_process(proc)[:2] == ('claude', 300), 'ordinary hooks skip inner agy'
        write_stat(proc, 300, 'launcher', 200, 34816, 234567, ['/fixture/bin/agy'])
        write_stat(proc, 400, 'codex', 300, 34816, 456789)
        assert reporter.find_agent_process(proc, 'agy')[:2] == ('agy', 300), 'explicit agy skips inner Codex and reads argv[0]'
        write_stat(proc, 300, 'agy', 200, 0, 234567)
        assert reporter.find_agent_process(proc, 'agy') is None, 'no controlling terminal'
        write_stat(proc, 300, 'node', 200, 34816, 234567, ['node', '/fixture/bin/agy'])
        assert reporter.find_agent_process(proc, 'agy') is None, 'agy looks only at comm and argv[0]'

        for comm in ('agy', 'launcher'):
            for flag in ('-p', '--print', '--print=x', '-p=x', '--prompt', '-prompt=x'):
                make_proc_tree(proc, agent_comm=comm, agent_cmdline=['/fixture/bin/agy', flag])
                write_stat(proc, 300, 'agy', 200, 34816, 234567, ['/fixture/bin/agy'])
                assert reporter.find_agent_process(proc, 'agy') is None, f'{comm}: {flag} suppresses the report'

        for args in (['-i', '--print'], ['--prompt-interactive', '-p'], ['--model', 'x'], ['--', '-p'], ['--print-timeout=5s']):
            assert not reporter._agy_print_mode(args), f'{args}: interactive'
        for args in (['--prompt-interactive=x', '-p', 'y'], ['--model', 'x', '--prompt', 'y']):
            assert reporter._agy_print_mode(args), f'{args}: print mode'

        make_proc_tree(proc, agent_comm='agy', tty_nr=0, agent_cmdline=['/fixture/bin/agy', '-p', 'fixture'])
        write_stat(proc, 300, 'claude', 200, 34816, 234567)
        log = root / 'gdbus.log'
        runtime = root / 'runtime'
        marker = runtime / 'andromeda' / 'agents' / 'agy-1'
        marker.parent.mkdir(parents=True)
        marker.touch()
        env = {'HOME': tmp, 'PATH': tmp, 'XDG_RUNTIME_DIR': str(runtime),
               'ANDROMEDA_AGENTS_PROC': str(proc), 'DBUS_SESSION_BUS_ADDRESS': 'unix:path=/tmp/fake-bus'}
        make_fake_gdbus(root, log, stderr_text='fixture error\n', delay=2)
        request = json.dumps({'hookEventName': 'PreInvocation', 'invocationNum': 0, 'conversationId': 'agy-1', 'cwd': tmp})
        run_reporter(request, env, ('agy',))
        finished_before_delivery = not log.exists()
        deadline = time.monotonic() + 4
        while time.monotonic() < deadline and not (log.exists() and log.stat().st_size):
            time.sleep(0.02)
        [call] = read_calls(log)
        assert finished_before_delivery, 'the reporter returns before the two-second gdbus call'
        sent = json.loads(unquote_gvariant_string(call[-1]))
        assert (sent['agent'], sent['event'], sent['session'], sent['parent']) == ('agy', 'UserPromptSubmit', 'agy-1', 300)
        assert marker.exists(), 'agy leaves another agent\'s waiting marker alone'


def test_child_processes():
    reporter = load_reporter()
    with TemporaryDirectory(prefix='andromeda-agents-child-') as tmp:
        proc = Path(tmp)
        for agent, wanted, args in (('codex', None, ['codex', 'exec']), ('agy', 'agy', ['agy', '-p', 'fixture'])):
            make_proc_tree(proc, agent_comm=agent, tty_nr=0, agent_cmdline=args)
            write_stat(proc, 300, 'claude', 200, 0, 234567)
            assert reporter.find_agent_process(proc, wanted) is None, 'terminal-less Claude cannot be the parent'
            write_stat(proc, 200, 'node', 100, 34816, 123456, ['node', '/fixture/bin/claude'])
            write_stat(proc, 100, 'claude', 1, 34816, 100000)
            assert reporter.find_agent_process(proc, wanted) == (agent, 400, 456789, [300, 200, 100], 900, 200)

        for tty in (0, 34816):
            make_proc_tree(proc, agent_comm='claude', tty_nr=tty, agent_cmdline=['claude', '-p', 'fixture'])
            write_stat(proc, 300, 'claude', 200, 34816, 234567)
            assert reporter.find_agent_process(proc) is None, 'a Claude print hook is dropped'


def test_open_worktrees():
    reporter = load_reporter()
    with TemporaryDirectory(prefix='andromeda-agents-worktrees-') as tmp:
        root = Path(tmp)
        projects = root / 'projects'
        repo = projects / 'repo'
        repo.mkdir(parents=True)
        env = {**os.environ, 'GIT_CONFIG_GLOBAL': '/dev/null', 'GIT_CONFIG_NOSYSTEM': '1',
               'GIT_AUTHOR_NAME': 'Fixture', 'GIT_AUTHOR_EMAIL': 'fixture@example.com',
               'GIT_COMMITTER_NAME': 'Fixture', 'GIT_COMMITTER_EMAIL': 'fixture@example.com'}

        def git(*args):
            subprocess.run(['git', '-C', str(repo), *args], env=env, check=True, capture_output=True, timeout=5)

        epoch = 1_800_000_000
        git('init', '-q')
        git('commit', '--allow-empty', '-qm', 'Fixture')

        def add(name, when, folder=root):
            path = folder / name
            git('worktree', 'add', '--detach', str(path))
            os.utime(repo / '.git' / 'worktrees' / name / 'commondir', (epoch + when, epoch + when))
            return path

        own = add('own', 9)
        entered = add('entered', 22)
        other = add('other-session', 40)
        removed = add('removed', 11, projects)
        git('worktree', 'remove', str(removed))
        subdir = own / 'subdir'
        subdir.mkdir()

        transcript = root / 'private-transcript.jsonl'

        def stamp(when):
            return datetime.fromtimestamp(epoch + when, timezone.utc).isoformat().replace('+00:00', 'Z')

        def call(tool_id, when, cwd, name='Bash', kind='assistant'):
            tool_input = {'name': 'entered'} if name == 'EnterWorktree' else {'command': 'git worktree add "$PRIVATE"'}
            return {'type': kind, 'timestamp': stamp(when), 'cwd': str(cwd), 'message': {'content': [
                {'type': 'tool_use', 'id': tool_id, 'name': name, 'input': tool_input},
            ]}}

        def result(tool_id, when):
            return {'type': 'user', 'timestamp': stamp(when), 'message': {'content': [
                {'type': 'tool_result', 'tool_use_id': tool_id},
            ]}}

        def write(*entries, compact=True):
            separators = (',', ':') if compact else None
            transcript.write_text('\n'.join(json.dumps(entry, separators=separators) for entry in entries), encoding='utf-8')

        # The cwd can be a repo's parent, a now-deleted worktree there, or below a linked worktree's .git file.
        write(call('bash', 10, projects), result('bash', 11), call('duplicate', 10, removed), result('duplicate', 11),
              call('enter', 18, subdir, 'EnterWorktree'), result('enter', 20), call('ignore', 40, repo, kind='user'))
        open_trees = reporter._open_worktrees(str(transcript))
        assert sorted(open_trees) == sorted(map(str, (own, entered))), 'report both tool kinds and each worktree once'
        data = {'hook_event_name': 'Stop', 'session_id': 'trees', 'cwd': str(repo)}
        baseline = json.loads(reporter._build_payload(data, 'claude', 400, 456789, [300], 900)[2])
        report = {**data, 'transcript_path': str(transcript)}
        assert json.loads(reporter._build_payload(report, 'claude', 400, 456789, [300], 900)[2]) == {**baseline, 'worktrees': open_trees}
        assert json.loads(reporter._build_payload(report, 'codex', 400, 456789, [300], 900)[2])['worktrees'] == []
        assert json.loads(reporter._build_payload({**report, 'hook_event_name': 'UserPromptSubmit'},
                                                   'claude', 400, 456789, [300], 900)[2])['worktrees'] == []

        write(call('deleted-cwd', 10, removed), result('deleted-cwd', 11))
        assert reporter._open_worktrees(str(transcript)) == [str(own)], 'try the parent of a deleted cwd'
        if os.geteuid() != 0:
            unreadable = projects / 'unreadable'
            unreadable.mkdir()
            unreadable.chmod(0)
            try:
                assert reporter._open_worktrees(str(transcript)) == [str(own)], 'skip an unreadable sibling folder'
            finally:
                unreadable.chmod(0o700)
        write(result('missing-result', 11), call('missing-result', 18, repo))
        assert sorted(reporter._open_worktrees(str(transcript))) == sorted(map(str, (entered, other))), \
            'a result before the call leaves the range open-ended'
        write(call('closed-result', 18, repo), result('closed-result', 20))
        assert reporter._open_worktrees(str(transcript)) == [str(entered)], 'the result bounds the creation time'

        decoy = result('another-tool', 18)
        decoy['tool_use_id'] = 'spaced'
        write(call('spaced', 18, repo, 'EnterWorktree'), decoy, result('spaced', 20), compact=False)
        assert reporter._open_worktrees(str(transcript)) == [str(entered)], 'a spaced tool result excludes the later foreign worktree'

        admin = repo / '.git' / 'worktrees' / 'incomplete'
        admin.mkdir()
        assert reporter._open_worktrees(str(transcript)) == [str(entered)], 'skip an admin directory without commondir'
        commondir = admin / 'commondir'
        commondir.write_text('../..\n', encoding='utf-8')
        os.utime(commondir, (epoch + 20, epoch + 20))
        assert reporter._open_worktrees(str(transcript)) == [str(entered)], 'skip an admin directory without gitdir'

        valid_lines = transcript.read_text(encoding='utf-8')
        bad_line = '{"worktree add"\n'
        transcript.write_text(bad_line + valid_lines, encoding='utf-8')
        assert reporter._open_worktrees(str(transcript)) == [str(entered)], 'skip a malformed candidate line'
        odd_line = json.dumps({**call('odd', 18, repo), 'message': None, 'note': 'worktree add'})
        transcript.write_text(odd_line + '\n' + valid_lines, encoding='utf-8')
        assert reporter._open_worktrees(str(transcript)) == [str(entered)], 'skip an odd candidate line'
        transcript.write_text(valid_lines, encoding='utf-8')

        symlink = root / 'link.jsonl'
        symlink.symlink_to(transcript)
        pipe = root / 'pipe.jsonl'
        os.mkfifo(pipe)
        folder = root / 'folder.jsonl'
        folder.mkdir()
        large = root / 'large.jsonl'
        with large.open('wb') as stream:
            stream.write(transcript.read_bytes() + b'\n')
            stream.truncate(reporter.MAX_WORKTREE_TRANSCRIPT_BYTES + 1)
        for path in (None, [], transcript.name, root / 'missing.jsonl', symlink, pipe, folder, large, root / 'wrong.json'):
            assert reporter._open_worktrees(str(path) if isinstance(path, Path) else path) == [], path
        (entered / '.git').unlink()
        assert reporter._open_worktrees(str(transcript)) == [], 'a stale admin directory does not count'
        transcript.write_text(bad_line, encoding='utf-8')
        assert reporter._open_worktrees(str(transcript)) == [], 'bad candidate line fails closed'
        write(call('unrelated', 18, repo, 'Read'))
        assert reporter._open_worktrees(str(transcript)) == [], 'text in another tool call is ignored'

        name = 'x' * (200 - len(str(root)) - 1)
        longest = add(name, 55)
        add(name + 'x', 55)
        write(call('bounds', 55, repo), result('bounds', 55))
        assert reporter._open_worktrees(str(transcript)) == [str(longest)], 'skip paths over 200 characters'
        candidates = {str(add(f'bounded-{index}', 55)) for index in range(8)} | {str(longest)}
        open_trees = reporter._open_worktrees(str(transcript))
        assert len(open_trees) == len(set(open_trees)) == 8 and set(open_trees) < candidates, 'include eight valid paths'


def test_worktree_report_size():
    reporter = load_reporter()
    paths = [f'/{index}/' + '😀' * 197 for index in range(8)]
    reporter._open_worktrees = lambda path: paths.copy()
    data = {'hook_event_name': 'Stop', 'session_id': '😀' * 200, 'cwd': '/' + '😀' * 1023, 'session_title': '😀' * 200}
    _, _, payload = reporter._build_payload(data, 'claude', 400, 456789, [2 ** 31 - 1] * 64, 900)
    worktrees = json.loads(payload)['worktrees']
    assert len(payload.encode('utf-8')) <= reporter.MAX_REPORT_BYTES
    assert 0 < len(worktrees) < 8 and worktrees == paths[:len(worktrees)], 'omit whole paths to fit the byte limit'


def main():
    test_gvariant_quote()
    test_events_and_privacy()
    test_waiting_markers_and_post_tool_gate()
    test_filters_and_error_resilience()
    test_agy_events_and_transcript()
    test_agy_process_and_fork()
    test_child_processes()
    test_open_worktrees()
    test_worktree_report_size()
    print('Agents reporter: all three agents, child processes, worktrees, event mapping, privacy, transcript tail, markers, filtering, fork and silence PASS')


if __name__ == '__main__':
    main()
