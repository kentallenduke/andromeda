"""Test the dictation helper without a microphone, models, or native dependencies."""

import asyncio
from contextlib import redirect_stdout
import fcntl
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import selectors
import signal
import struct
import subprocess
import sys
import tempfile
import time
import unittest
from types import SimpleNamespace
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from rambler_cleanup import MIN_AUDIO_SAMPLES, SAMPLE_RATE, passes_audio_gate

spec = importlib.util.spec_from_file_location('rambler', ROOT / 'andromeda-rambler.py')
rambler = importlib.util.module_from_spec(spec)
spec.loader.exec_module(rambler)

bench_spec = importlib.util.spec_from_file_location('rambler_bench', ROOT / 'tools/rambler-bench/bench.py')
bench = importlib.util.module_from_spec(bench_spec)
sys.modules[bench_spec.name] = bench
bench_spec.loader.exec_module(bench)

FAKE_TEXT = "Um, let's meet on Tuesday. No wait, Thursday."
MODEL_FILES = ('generation_config.json', 'preprocessor_config.json',
               *(f'openvino_{part}.{suffix}' for part in ('encoder_model', 'decoder_model', 'tokenizer', 'detokenizer')
                 for suffix in ('xml', 'bin')))


class ProtocolTests(unittest.TestCase):
    def setUp(self):
        temporary = self.enterContext(tempfile.TemporaryDirectory())
        env = os.environ | {'ANDROMEDA_RAMBLER_FAKE': FAKE_TEXT, 'XDG_DATA_HOME': temporary}
        self.process = subprocess.Popen(
            [sys.executable, '-B', '-S', str(ROOT / 'andromeda-rambler.py')],
            env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            bufsize=0,
        )
        self.addCleanup(self.close)
        self.selector = selectors.DefaultSelector()
        self.selector.register(self.process.stdout, selectors.EVENT_READ)
        self.addCleanup(self.selector.close)
        self.pending = b''

    def close(self):
        if self.process.poll() is None:
            self.process.kill()
        self.process.wait(timeout=3)
        for stream in (self.process.stdin, self.process.stdout, self.process.stderr):
            stream.close()

    def send(self, cmd, **fields):
        self.process.stdin.write(json.dumps(dict(cmd=cmd, **fields)).encode() + b'\n')

    def receive(self):
        deadline = time.monotonic() + 3
        while b'\n' not in self.pending:
            self.assertTrue(self.selector.select(max(0, deadline - time.monotonic())), 'No reply')
            chunk = os.read(self.process.stdout.fileno(), 4096)
            self.assertTrue(chunk, 'Unexpected EOF')
            self.pending += chunk
        line, self.pending = self.pending.split(b'\n', 1)
        return json.loads(line)

    def assert_quiet(self):
        self.assertFalse(self.pending)
        self.assertFalse(self.selector.select(0.4), 'Unexpected protocol output')

    def assert_clean_exit(self):
        self.assertEqual(self.process.wait(timeout=3), 0)
        self.assertEqual(self.process.stderr.read(), b'')
        self.assertEqual(self.process.stdout.read(), b'')

    def test_start_stop(self):
        self.send('start', id=1)
        self.assertEqual(self.receive(), {'event': 'listening', 'id': 1})
        for _ in range(3):
            level = self.receive()
            self.assertEqual(level['event'], 'level')
            self.assertEqual(level['id'], 1)
            self.assertTrue(0 <= level['value'] <= 1)

        start = time.monotonic()
        self.send('stop', id=1)
        result = self.receive()
        self.assertGreaterEqual(result.pop('audio_ms'), 190)
        self.assertEqual(result, {'event': 'result', 'id': 1, 'raw': FAKE_TEXT, 'text': "Let's meet on Thursday.",
                                  'engine_ms': 300, 'device': 'CPU'})
        self.assertGreaterEqual(time.monotonic() - start, 0.29)
        self.assert_quiet()

    def test_capture_ids_and_stale_commands(self):
        self.process.stdin.write(b'{"cmd":"start","id":1}\n{"cmd":"cancel","id":1}\n'
                                 b'{"cmd":"start","id":2}\n{"cmd":"stop","id":1}\n'
                                 b'{"cmd":"cancel","id":1}\n{"cmd":"stop","id":2}\n')
        for session_id in (1, 2):
            self.assertEqual(self.receive(), {'event': 'listening', 'id': session_id})
            self.assertEqual(self.receive(), {'event': 'level', 'value': 0.4, 'id': session_id})
        result = self.receive()
        self.assertGreaterEqual(result.pop('audio_ms'), 0)
        self.assertEqual(result, {'event': 'result', 'id': 2, 'raw': FAKE_TEXT, 'text': "Let's meet on Thursday.",
                                  'engine_ms': 300, 'device': 'CPU'})
        self.assert_quiet()

    def test_cancel_while_listening(self):
        self.process.stdin.write(b'{"cmd":"start","id":1}\n{"cmd":"cancel","id":1}\n{"cmd":"stop","id":1}\n')
        self.assertEqual(self.receive(), {'event': 'listening', 'id': 1})
        self.assertEqual(self.receive()['event'], 'level')
        self.assert_quiet()

    def test_cancel_while_writing(self):
        self.process.stdin.write(b'{"cmd":"start","id":1}\n{"cmd":"stop","id":1}\n{"cmd":"cancel","id":1}\n')
        self.assertEqual(self.receive(), {'event': 'listening', 'id': 1})
        self.assertEqual(self.receive()['event'], 'level')
        self.assert_quiet()

    def test_bad_requests_and_status(self):
        lines = [b'not json', b'\xff', b'null', b'[]', b'{}', b'{"cmd":[]}', b'{"cmd":"unknown"}',
                 b'{"cmd":"start","other":true}', b'{"cmd":"start"}', b'{"cmd":"start","id":true}',
                 b'{"cmd":"start","id":0}', b'{"cmd":"stop","id":1.0}', b'{"cmd":"status","id":1}']
        self.process.stdin.write(b'\n'.join(lines) + b'\n')
        for line in lines:
            with self.subTest(line=line):
                self.assertEqual(self.receive(), {'event': 'error', 'code': 'bad-request'})
        self.send('status')
        self.assertEqual(self.receive(), {'event': 'ready', 'engine': 'fake', 'device': 'CPU'})

    def test_prepare(self):
        self.send('prepare')
        self.assertEqual(self.receive(), {'event': 'progress', 'stage': 'engine', 'value': 1.0})
        self.assertEqual(self.receive(), {'event': 'progress', 'stage': 'model', 'value': 1.0})
        self.assertEqual(self.receive(), {'event': 'ready', 'engine': 'fake', 'device': 'CPU'})

    def test_eof_while_listening(self):
        self.send('start', id=1)
        self.assertEqual(self.receive(), {'event': 'listening', 'id': 1})
        self.assertEqual(self.receive()['event'], 'level')
        self.process.stdin.close()
        self.assert_clean_exit()

    def test_sigterm_while_writing(self):
        self.send('start', id=1)
        self.assertEqual(self.receive(), {'event': 'listening', 'id': 1})
        self.assertEqual(self.receive()['event'], 'level')
        self.send('stop', id=1)
        self.process.terminate()
        self.assert_clean_exit()


class GateTests(unittest.TestCase):
    def test_requires_300_ms(self):
        loud_sample = struct.pack('<h', -1000)
        self.assertFalse(passes_audio_gate(loud_sample * (MIN_AUDIO_SAMPLES - 1)))
        self.assertTrue(passes_audio_gate(loud_sample * MIN_AUDIO_SAMPLES))

    def test_rms_floor(self):
        self.assertFalse(passes_audio_gate(b''))
        self.assertFalse(passes_audio_gate(b'\0\0' * SAMPLE_RATE))
        for sample, allowed in [(103, False), (104, True)]:
            with self.subTest(sample=sample):
                pcm = struct.pack('<hh', sample, -sample) * (SAMPLE_RATE // 2)
                self.assertEqual(passes_audio_gate(pcm), allowed)

    def test_bench_requires_every_prompt(self):
        clips = [dict(id=clip_id, kind=kind, duration_s=12, latency_s=0.5, cleanup_s=0.01,
                      wer=0 if kind == 'scripted' else None, correctness='exact')
                 for clip_id, kind in bench._prompt_kinds().items()]
        results = dict(clips=clips, cold_load_s=1, peak_rss_mb=100, worker_peak_rss_mb=100)
        self.assertEqual(bench._gate(bench._summarize(results))['verdict'], 'PASS')
        for missing in ('s01', 'f01', 'z01'):
            with self.subTest(missing=missing):
                partial = results | {'clips': [clip for clip in clips if clip['id'] != missing]}
                self.assertEqual(bench._gate(bench._summarize(partial))['verdict'], 'INCOMPLETE')

    def test_bench_reports_engine_and_shell_timing(self):
        clips = [dict(id='s01', kind='scripted', duration_s=12, latency_s=0.75, cleanup_s=0.30,
                      real_time_factor=0.0625, wer=0, correctness='exact')]
        results = dict(clips=clips, cold_load_s=1, peak_rss_mb=100, worker_peak_rss_mb=100)
        summary = bench._summarize(results)
        with redirect_stdout(io.StringIO()) as output:
            bench.print_report(dict(engine='fake', model='fake', device='CPU', notes=[],
                                    clips=clips, summary=summary, gate=bench._gate(summary)))
        self.assertAlmostEqual(summary['latency_up_to_20_s']['p90_s'], 1.05)
        self.assertIn('engine latency (ASR + cleanup)', output.getvalue())
        self.assertIn('release→insert: measure in nested shell (see spec)', output.getvalue())


class DistributionTests(unittest.TestCase):
    def test_installer_accepts_ref_before_dictation(self):
        with tempfile.TemporaryDirectory() as temporary:
            checkout = Path(temporary)
            (checkout / 'meson.build').write_text("project('andromeda')\ninstall_data('metadata.json')\n")
            script = r'''
source <(head -n -1 "$1")
checkout_source() { [[ $2 == before-dictation ]]; }
run() {
    case $1 in
        cd) cd -- "$FIXTURE_CHECKOUT" ;;
        test) "$@" ;;
        meson) [[ -f meson.build ]] ;;
        sudo)
            if [[ $* == 'sudo flock /run/andromeda-install.lock meson install -C build' ]]; then
                echo 'meson install reached'
            fi ;;
    esac
}
findmnt() { echo rw; }
command() { if [[ $* == '-v rpm-ostree' ]]; then return 1; fi; builtin command "$@"; }
gsettings() { if [[ $1 == get ]]; then echo '@as []'; fi; }
gnome-extensions() { :; }
main --skip-deps
'''
            result = subprocess.run(['bash', '-c', script, 'installer-test', str(ROOT / 'install.sh')],
                                    env=os.environ | {'FIXTURE_CHECKOUT': temporary,
                                                      'HOME': temporary, 'XDG_STATE_HOME': temporary,
                                                      'DBUS_SESSION_BUS_ADDRESS': '',
                                                      'ANDROMEDA_REF': 'before-dictation'},
                                    capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn('meson install reached', result.stdout)

    def test_notice_attributes_speech_models_and_engines(self):
        notice = (ROOT / 'NOTICE.md').read_text()
        heading = 'Speech models (downloaded at runtime, not shipped)'
        self.assertTrue(any(heading in line for line in notice.splitlines()), f'Missing NOTICE section: {heading}')
        for repository, license_name in (
                ('openai/whisper-base.en', 'Apache-2.0'), ('openai/whisper-small.en', 'Apache-2.0'),
                ('OpenVINO/whisper-base.en-int8-ov', 'Apache-2.0'), ('OpenVINO/whisper-small.en-int4-ov', 'Apache-2.0'),
                ('OpenVINO/whisper-small.en-int8-ov', 'Apache-2.0'),
                ('Systran/faster-whisper-base.en', 'MIT'), ('distil-whisper/distil-small.en', 'MIT'),
                ('openvino.genai', 'Apache-2.0'), ('SYSTRAN/faster-whisper', 'MIT')):
            with self.subTest(repository=repository):
                self.assertTrue(any(repository in line and license_name in line for line in notice.splitlines()))


class PrepareTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        temporary = Path(self.enterContext(tempfile.TemporaryDirectory()))
        creator = temporary / 'fake-python'
        self.command_log = temporary / 'commands'
        self.enterContext(patch.dict(os.environ, {
            'XDG_DATA_HOME': str(temporary), 'XDG_CACHE_HOME': str(temporary),
            'ANDROMEDA_RAMBLER_VENV_PYTHON': str(creator), 'RAMBLER_TEST_COMMAND_LOG': str(self.command_log),
            'RAMBLER_TEST_MODEL_FILES': json.dumps(MODEL_FILES),
        }))
        creator.write_text(f'#!{sys.executable}\n' + r'''
import fcntl
import json
import os
from pathlib import Path
import runpy
import signal
import sys
import time
from types import SimpleNamespace

args = sys.argv[1:]
data = Path(os.environ['XDG_DATA_HOME']) / 'andromeda'
venv = data / 'rambler-venv'
model = data / 'models/rambler/.whisper-small.en-int8-ov.lock'
installed = venv / 'installed'

def record(action):
    with open(os.environ['RAMBLER_TEST_COMMAND_LOG'], 'a') as log:
        print(json.dumps([action, sys.argv[0], args]), file=log)

def assert_locked():
    with model.open('rb') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return
    raise AssertionError('prepare released the lock early')

if args[:2] == ['-m', 'venv']:
    assert args == ['-m', 'venv', str(venv)]
    assert_locked()
    record('venv')
    (venv / 'bin').mkdir()
    driver = venv / 'bin/python'
    driver.write_text(Path(sys.argv[0]).read_text())
    driver.chmod(0o755)
    if ready := os.environ.get('RAMBLER_TEST_INSTALL_CHILD'):
        if os.fork() == 0:
            os.close(1)
            os.close(2)
            ready = Path(ready)
            signal.signal(signal.SIGTERM, lambda *_: ready.with_suffix('.term').touch())
            ready.write_text(str(os.getpid()))
            while True:
                time.sleep(60)
        while True:
            time.sleep(60)
    sys.exit()

if args[:4] == ['-I', '-B', '-m', 'pip']:
    assert_locked()
    assert os.environ['TMPDIR'] == str(venv / 'tmp'), 'pip must not unpack in /tmp, which is RAM'
    (venv / 'tmp/pip-unpack').mkdir()
    record('pip')
    if failure := os.environ.get('RAMBLER_TEST_PIP_FAILURE'):
        print(failure, file=sys.stderr)
        sys.exit(1)
    installed.touch()
    sys.exit()

if args[:3] == ['-I', '-B', '-c']:
    modules = args[3].removeprefix('import ').split(', ')
    assert modules[0] == 'openvino_genai'
    assert_locked()
    record('import')
    broken = 'huggingface_hub' in modules and (venv / 'broken-downloader').exists()
    sys.exit(0 if installed.is_file() and not broken else 1)

assert installed.is_file()
role = args[-1]
record(role)

class Progress:
    total = 100
    n = 0

    def update(self, n):
        self.n += n

def snapshot_download(repo, *, local_dir, allow_patterns, tqdm_class, token):
    assert_locked()
    assert repo == 'OpenVINO/whisper-small.en-int8-ov' and token is False
    assert os.environ.get('HF_HUB_DISABLE_TELEMETRY') == '1'
    tqdm_class().update(43)
    if os.environ.get('RAMBLER_TEST_MODEL_OFFLINE'):
        raise ConnectionError('offline')
    for name in json.loads(os.environ['RAMBLER_TEST_MODEL_FILES']):
        (local_dir / name).touch()

def pipeline(directory, device, **options):
    record(f'load-{device}')
    crash = os.environ.get('RAMBLER_TEST_WORKER_CRASH')
    if device == 'NPU':
        if crash == 'load':
            os._exit(139)
        if crash != 'transcription':
            raise RuntimeError('NPU compiler failed')

    def generate(pcm):
        if crash == 'transcription':
            os._exit(139)
        return SimpleNamespace(texts=['Um, first words.'])

    return SimpleNamespace(generate=generate)

sys.modules['huggingface_hub'] = SimpleNamespace(snapshot_download=snapshot_download)
sys.modules['tqdm.auto'] = SimpleNamespace(tqdm=Progress)
sys.modules['openvino'] = SimpleNamespace(Core=lambda: SimpleNamespace(available_devices=['NPU.0', 'CPU']))
sys.modules['openvino_genai'] = SimpleNamespace(WhisperPipeline=pipeline)
sys.argv = args[3:]
sys.path.insert(0, str(Path(sys.argv[0]).parent))
runpy.run_path(sys.argv[0], run_name='__main__')
''')
        creator.chmod(0o755)

    async def asyncSetUp(self):
        self.helper = rambler.Rambler()
        self.addAsyncCleanup(self.helper.close)

    def commands(self):
        return [json.loads(line) for line in self.command_log.read_text().splitlines()]

    async def prepare(self):
        with redirect_stdout(io.StringIO()) as output:
            self.helper.prepare()
            await asyncio.wait_for(self.helper.prepare_task, 5)
        return [json.loads(line) for line in output.getvalue().splitlines()]

    async def dictate(self):
        pcm = struct.pack('<h', 1000) * (SAMPLE_RATE * 42 // 10)
        with (patch.object(rambler, 'Capture', return_value=SimpleNamespace(close=lambda: pcm)),
              redirect_stdout(io.StringIO()) as output):
            self.helper.start(1)
            self.helper.stop(1)
            await asyncio.wait_for(self.helper.session, 5)
        return json.loads(output.getvalue())

    async def test_prepare_waits_for_shared_lock_and_uses_pinned_venv(self):
        path = rambler.model_path()
        with redirect_stdout(io.StringIO()) as output:
            with rambler.shared_download_lock(path):
                self.helper.prepare()
                await asyncio.sleep(0)
                self.assertFalse(self.command_log.exists(), 'prepare must wait for the shared lock')
            await asyncio.wait_for(self.helper.prepare_task, 5)
        events = [json.loads(line) for line in output.getvalue().splitlines()]
        self.assertTrue(rambler.model_available(path))
        self.assertEqual([(event['stage'], event['value']) for event in events[:-1]],
                         [('engine', 0.0), ('engine', 0.25), ('engine', 1.0),
                          ('model', 0.0), ('model', 0.43), ('model', 1.0)])
        self.assertEqual(events[-1], {'event': 'ready', 'engine': 'ov-genai', 'device': 'NPU'})
        commands = self.commands()
        self.assertEqual([action for action, _, _ in commands], ['venv', 'pip', 'import', 'model', 'speech'])
        self.assertTrue(all(executable == str(rambler.venv_python()) for _, executable, _ in commands[1:]))
        self.assertFalse((rambler.venv_python().parents[1] / 'tmp').exists(), "pip's downloads are removed")
        self.assertEqual(commands[1][2][4:], [
            'install', '--require-hashes', '--no-deps', '--only-binary=:all:', '--disable-pip-version-check',
            '-r', str(ROOT / 'data/rambler-requirements.txt')])
        self.assertEqual((await self.prepare())[-1], events[-1])
        self.assertEqual([action for action, _, _ in self.commands()[len(commands):]], ['import'])
        (rambler.venv_python().parents[1] / 'installed').unlink()
        self.assertEqual((await self.prepare())[-1], events[-1])
        self.assertEqual([action for action, _, _ in self.commands()[len(commands):]],
                         ['import', 'import', 'venv', 'pip', 'import', 'speech'])

    async def test_pip_failure_removes_venv_and_can_retry(self):
        for message, code in [('ERROR: No matching distribution found', 'engine-install-failed'),
                              ('WARNING: Temporary failure in name resolution', 'no-network')]:
            with self.subTest(code=code), patch.dict(os.environ, {'RAMBLER_TEST_PIP_FAILURE': message}):
                events = await self.prepare()
                self.assertEqual(events[-1], {'event': 'error', 'code': code})
                self.assertFalse(rambler.venv_python().parents[1].exists())
                self.assertFalse(rambler.model_path().exists())
                with rambler.shared_download_lock(rambler.model_path()):
                    pass
        self.assertEqual((await self.prepare())[-1]['event'], 'ready')

    async def test_prepare_rebuilds_venv_when_requirements_change(self):
        requirements = self.command_log.with_name('requirements.txt')
        requirements.write_bytes(b'original requirements\n')
        venv = rambler.venv_python().parents[1]
        with patch.object(rambler, 'REQUIREMENTS', requirements):
            self.assertEqual((await self.prepare())[-1]['event'], 'ready')
            leftover = venv / 'old-install-file'
            leftover.touch()
            requirements.write_bytes(b'updated requirements\n')
            before = len(self.commands())
            self.assertEqual((await self.prepare())[-1]['event'], 'ready')
            self.assertEqual([action for action, _, _ in self.commands()[before:]],
                             ['venv', 'pip', 'import', 'speech'])
            self.assertFalse(leftover.exists())
            fingerprint = (venv / '.requirements.sha256').read_text().strip()
            self.assertEqual(fingerprint, hashlib.sha256(requirements.read_bytes()).hexdigest())

    async def test_prepare_rebuilds_venv_when_downloader_import_fails(self):
        self.assertEqual((await self.prepare())[-1]['event'], 'ready')
        broken = rambler.venv_python().parents[1] / 'broken-downloader'
        broken.touch()
        before = len(self.commands())
        self.assertEqual((await self.prepare())[-1]['event'], 'ready')
        self.assertEqual([action for action, _, _ in self.commands()[before:]],
                         ['import', 'venv', 'pip', 'import', 'speech'])
        self.assertFalse(broken.exists())

    async def test_close_kills_setup_group_before_releasing_lock(self):
        ready = self.command_log.with_name('install-child')

        def child_running(pid):
            try:
                state = Path(f'/proc/{pid}/stat').read_text().rsplit(') ', 1)[1].split()[0]
            except FileNotFoundError:
                return False
            return state not in ('Z', 'X')

        with (patch.dict(os.environ, {'RAMBLER_TEST_INSTALL_CHILD': str(ready)}),
              redirect_stdout(io.StringIO())):
            self.helper.prepare()
            for _ in range(300):
                if ready.exists() and ready.stat().st_size:
                    break
                await asyncio.sleep(0.01)
            self.assertTrue(ready.is_file(), 'setup command did not spawn its child')
            pid = int(ready.read_text())
            try:
                await asyncio.wait_for(self.helper.close(), 5)
                self.assertFalse(child_running(pid), 'setup descendant survived close')
                self.assertTrue(ready.with_suffix('.term').is_file(), 'descendant did not receive SIGTERM')
                self.assertFalse(rambler.venv_python().parents[1].exists())
                with rambler.download_lock(rambler.model_path()).open('rb') as lock:
                    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            finally:
                if child_running(pid):
                    os.kill(pid, signal.SIGKILL)

    async def test_model_network_failure_keeps_engine_for_retry(self):
        with patch.dict(os.environ, {'RAMBLER_TEST_MODEL_OFFLINE': '1'}):
            events = await self.prepare()
        self.assertEqual(events[-1], {'event': 'error', 'code': 'no-network'})
        self.assertTrue(rambler.venv_python().is_file())
        self.assertFalse(rambler.model_path().exists())
        self.assertEqual((await self.prepare())[-1]['event'], 'ready')
        self.assertEqual([action for action, _, _ in self.commands()].count('pip'), 1)

    async def test_worker_reports_timing_and_retries_npu_after_model_download(self):
        self.assertEqual((await self.prepare())[-1]['device'], 'NPU')
        result = await self.dictate()
        self.assertGreaterEqual(result.pop('engine_ms'), 0)
        self.assertEqual(result, {'event': 'result', 'id': 1, 'raw': 'Um, first words.', 'text': 'First words.',
                                  'audio_ms': 4200, 'device': 'CPU'})
        self.assertTrue(rambler.cpu_fallback().is_file())
        self.helper._drop_engine()
        self.assertEqual((await self.prepare())[-1]['device'], 'CPU')
        self.assertEqual((await self.dictate())['device'], 'CPU')
        self.assertEqual([action for action, _, _ in self.commands() if action.startswith('load-')],
                         ['load-NPU', 'load-CPU', 'load-CPU'])
        (rambler.model_path() / MODEL_FILES[0]).unlink()
        self.assertEqual((await self.prepare())[-1]['device'], 'NPU')
        self.assertFalse(rambler.cpu_fallback().exists())

    async def test_worker_exit_during_npu_load_retries_same_request_on_cpu(self):
        with patch.dict(os.environ, {'RAMBLER_TEST_WORKER_CRASH': 'load'}):
            self.assertEqual((await self.prepare())[-1]['device'], 'NPU')
            result = await self.dictate()
            self.assertEqual((result.get('event'), result.get('device'), result.get('text')),
                             ('result', 'CPU', 'First words.'))
            self.assertTrue(rambler.cpu_fallback().is_file())
            self.helper._drop_engine()
            self.assertEqual((await self.dictate())['device'], 'CPU')
        self.assertEqual([action for action, _, _ in self.commands() if action.startswith('load-')],
                         ['load-NPU', 'load-CPU', 'load-CPU'])

    async def test_worker_exit_during_npu_transcription_does_not_fall_back(self):
        with patch.dict(os.environ, {'RAMBLER_TEST_WORKER_CRASH': 'transcription'}):
            self.assertEqual((await self.prepare())[-1]['device'], 'NPU')
            self.assertEqual(await self.dictate(), {'event': 'error', 'code': 'transcription-failed', 'id': 1})
        self.assertFalse(rambler.cpu_fallback().exists())
        self.assertEqual([action for action, _, _ in self.commands() if action.startswith('load-')], ['load-NPU'])


class ColdStartTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        temporary = self.enterContext(tempfile.TemporaryDirectory())
        self.enterContext(patch.dict(os.environ, {'XDG_DATA_HOME': temporary, 'XDG_CACHE_HOME': temporary}))
        self.path = rambler.model_path()

    def _install_model(self):
        self.path.mkdir(parents=True)
        for name in MODEL_FILES:
            (self.path / name).touch()

    async def test_status_without_engine_is_not_an_install_failure(self):
        self._install_model()
        helper = rambler.Rambler()
        self.addAsyncCleanup(helper.close)
        with redirect_stdout(io.StringIO()) as output:
            helper.status()
            for _ in range(50):
                if output.getvalue():
                    break
                await asyncio.sleep(0.01)
        self.assertEqual(json.loads(output.getvalue().splitlines()[-1]), {'event': 'error', 'code': 'no-engine'})

    async def test_exclusive_prepare_blocks_capture(self):
        self.path.parent.mkdir(parents=True)
        helper = rambler.Rambler()
        self.addAsyncCleanup(helper.close)
        with rambler.download_lock(self.path).open('wb') as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            with (patch.object(rambler, 'model_available') as available,
                  patch.object(rambler, 'Capture') as capture,
                  redirect_stdout(io.StringIO()) as output):
                for index, stage in enumerate(('engine', 'model')):
                    os.pwrite(lock.fileno(), bytes([index, 43]), 0)
                    helper.start(42)
                    self.assertEqual(json.loads(output.getvalue().splitlines()[-1]),
                                     {'event': 'error', 'code': 'downloading', 'stage': stage,
                                      'progress': 0.43, 'id': 42})
                available.assert_not_called()
                capture.assert_not_called()

    async def test_speech_worker_keeps_lock_until_model_load_finishes(self):
        self._install_model()
        helper = rambler.Rambler()
        self.addAsyncCleanup(helper.close)
        speech = """
import runpy, sys
from pathlib import Path
from types import SimpleNamespace
sys.path.insert(0, str(Path(sys.argv[1]).parent))
worker = runpy.run_path(sys.argv[1])['speech_worker']
def load_model(*args):
    print('loading', file=sys.stderr, flush=True)
    assert sys.stdin.buffer.read(1) == b'!'
    return (lambda pcm: 'result'), 'CPU'
sys.modules['openvino_genai'] = SimpleNamespace(WhisperPipeline=object())
worker.__globals__.update(openvino_device=lambda: 'CPU', load_model=load_model)
worker()
"""
        exclusive = """
import fcntl, sys
with open(sys.argv[1], 'rb') as lock:
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        print('busy')
    else:
        print('available')
"""

        async def lock_status():
            locker = await asyncio.create_subprocess_exec(
                sys.executable, '-B', '-c', exclusive, str(rambler.download_lock(self.path)),
                stdout=asyncio.subprocess.PIPE)
            stdout, _ = await asyncio.wait_for(locker.communicate(), 3)
            self.assertEqual(locker.returncode, 0)
            return stdout.strip()

        worker = await asyncio.create_subprocess_exec(
            sys.executable, '-B', '-c', speech, rambler.__file__, stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE)
        try:
            with (patch.object(helper, '_worker', return_value=worker),
                  patch.object(rambler, 'Capture', return_value=SimpleNamespace(close=lambda: b'')),
                  redirect_stdout(io.StringIO()) as output):
                helper.start(1)
                self.assertEqual(await asyncio.wait_for(worker.stderr.readline(), 3), b'loading\n')
                self.assertEqual(await lock_status(), b'busy')
                helper.stop(1)
                await asyncio.wait_for(helper.session, 3)
                self.assertEqual(json.loads(output.getvalue()), {'event': 'result', 'raw': '', 'text': '', 'id': 1,
                                                                  'audio_ms': 0, 'engine_ms': 0, 'device': 'CPU'})
                self.assertFalse(helper.loading.done(), 'the load continues after the silent hold')
                self.assertEqual(await lock_status(), b'busy', 'an exclusive lock cannot interrupt model loading')
                worker.stdin.write(b'!')
                await worker.stdin.drain()
                self.assertEqual(await asyncio.wait_for(helper.loading, 3), {'event': 'loaded', 'device': 'CPU'})
                self.assertEqual(await lock_status(), b'available')
        finally:
            if worker.returncode is None:
                worker.kill()
                await worker.wait()

    async def test_close_releases_lock_before_session_task_runs(self):
        helper = rambler.Rambler()
        self.addAsyncCleanup(helper.close)
        with (patch.object(rambler, 'model_available', return_value=True),
              patch.object(rambler, 'Capture', return_value=SimpleNamespace(close=lambda: b''))):
            helper.start(1)
            with rambler.download_lock(self.path).open('rb') as lock:
                with self.assertRaises(BlockingIOError):
                    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                await helper.close()
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)

    async def test_captures_audio_before_engine_ready(self):
        helper = rambler.Rambler()
        self.addAsyncCleanup(helper.close)
        ready = asyncio.Event()
        opening_audio = struct.pack('<h', 1000) * MIN_AUDIO_SAMPLES
        transcribed = []

        async def engine_info():
            await ready.wait()
            return {'engine': 'ov-genai', 'device': 'CPU'}

        async def frame(pcm):
            if not pcm:
                return {'event': 'loaded', 'device': 'CPU'}
            transcribed.append(pcm)
            return {'event': 'result', 'raw': 'First words.', 'text': 'First words.'}

        capture = SimpleNamespace(close=lambda: opening_audio if not ready.is_set() else b'')
        with (patch.object(helper, '_engine_info', engine_info), patch.object(helper, '_frame', frame),
              patch.object(rambler, 'model_available', return_value=True),
              patch.object(rambler, 'Capture', return_value=capture) as start,
              redirect_stdout(io.StringIO()) as output):
            helper.start(1)
            self.assertTrue(start.called, 'Capture must open synchronously on press')
            await asyncio.sleep(0)
            helper.stop(1)
            ready.set()
            await helper.session
        self.assertEqual(transcribed, [opening_audio])
        self.assertEqual(json.loads(output.getvalue())['text'], 'First words.')

    async def test_captures_audio_during_worker_restart_after_idle(self):
        self._install_model()
        helper = rambler.Rambler()
        self.addAsyncCleanup(helper.close)
        dropped = asyncio.Event()
        starting = asyncio.Event()
        ready = asyncio.Event()
        first_worker = SimpleNamespace(returncode=None, terminate=dropped.set)
        restarted_worker = SimpleNamespace(returncode=None, terminate=lambda: None)
        opening_audio = struct.pack('<h', 1000) * MIN_AUDIO_SAMPLES
        transcribed = []

        async def read_worker(process):
            if process is restarted_worker:
                starting.set()
                await ready.wait()
            return {'event': 'ready', 'engine': 'ov-genai', 'device': 'CPU'}

        async def frame(pcm):
            if not pcm:
                return {'event': 'loaded', 'device': 'CPU'}
            transcribed.append(pcm)
            return {'event': 'result', 'raw': 'First words.', 'text': 'First words.'}

        capture = SimpleNamespace(close=lambda: opening_audio if not ready.is_set() else b'')
        with (patch.object(helper, '_worker', side_effect=[first_worker, restarted_worker]) as spawn,
              patch.object(rambler, 'read_worker', read_worker), patch.object(helper, '_frame', frame),
              patch.object(rambler, 'Capture', return_value=capture) as start,
              redirect_stdout(io.StringIO()) as output):
            with patch.object(rambler, 'MODEL_IDLE_SECONDS', 0):
                await helper._engine_info()
                await asyncio.wait_for(dropped.wait(), 3)
            self.assertIsNone(helper.engine)
            helper.start(1)
            start.assert_called_once()
            with rambler.download_lock(self.path).open('rb') as lock:
                with self.assertRaises(BlockingIOError):
                    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            await asyncio.wait_for(starting.wait(), 3)
            helper.stop(1)
            self.assertFalse(helper.session.done(), 'speech waits for the restarting worker')
            ready.set()
            await asyncio.wait_for(helper.session, 3)
        self.assertEqual(spawn.await_args.args, ('speech',))
        self.assertEqual(transcribed, [opening_audio])
        self.assertEqual(json.loads(output.getvalue())['text'], 'First words.')

    async def test_silence_returns_while_the_model_loads(self):
        helper = rambler.Rambler()
        self.addAsyncCleanup(helper.close)
        loading = asyncio.Event()

        async def frame(_pcm):
            await loading.wait()

        with (patch.object(helper, '_engine_info', return_value={'engine': 'ov-genai', 'device': 'CPU'}),
              patch.object(helper, '_frame', frame), patch.object(rambler, 'model_available', return_value=True),
              patch.object(rambler, 'Capture', return_value=SimpleNamespace(close=lambda: b'')),
              redirect_stdout(io.StringIO()) as output):
            helper.start(1)
            session = helper.session
            helper.stop(1)
            done, _ = await asyncio.wait((session,), timeout=0.1)
            self.assertIn(session, done, 'Silent holds can finish while the model warms')
        self.assertEqual(json.loads(output.getvalue()), {'event': 'result', 'raw': '', 'text': '', 'id': 1,
                                                                  'audio_ms': 0, 'engine_ms': 0, 'device': 'CPU'})

    async def test_closes_capture_if_engine_or_model_fails(self):
        for code in ('engine-install-failed', 'model-load-failed'):
            with self.subTest(code=code):
                helper = rambler.Rambler()
                with (patch.object(helper, '_engine_info',
                                   side_effect=rambler.Failure(code) if code == 'engine-install-failed' else None,
                                   return_value={'engine': 'ov-genai', 'device': 'CPU'}),
                      patch.object(helper, '_frame', side_effect=rambler.Failure(code)),
                      patch.object(rambler, 'model_available', return_value=True),
                      patch.object(rambler, 'Capture') as capture,
                      redirect_stdout(io.StringIO()) as output):
                    helper.start(1)
                    await helper.session
                    capture.return_value.close.assert_called_once()
                    self.assertIsNone(helper.capture)
                    self.assertEqual(json.loads(output.getvalue()), {'event': 'error', 'code': code, 'id': 1})
                await helper.close()


class CacheTests(unittest.TestCase):
    def test_keeps_recent_cache_files_even_over_limit(self):
        with tempfile.TemporaryDirectory() as temporary:
            cache = Path(temporary)
            old = cache / 'old'
            recent = cache / 'recent'
            old.write_bytes(b'old')
            os.utime(old, (1, 1))
            recent.write_bytes(b'recent')
            rambler.prune_cache(cache, limit=0)
            self.assertFalse(old.exists())
            self.assertEqual(recent.read_bytes(), b'recent')

    def test_prunes_after_model_load_and_on_engine_drop(self):
        async def drop():
            helper = rambler.Rambler()
            helper.engine = SimpleNamespace(returncode=0)
            helper._drop_engine()

        with (patch.object(rambler, 'prune_cache') as prune,
              patch.object(rambler, 'openvino_device', return_value='CPU'),
              patch.object(rambler, 'load_model', return_value=(object(), 'CPU')),
              patch.object(rambler, 'shared_download_lock'), patch.object(rambler, 'model_available', return_value=True),
              patch.object(rambler, 'emit'), patch.object(sys, 'stdin',
              SimpleNamespace(buffer=io.BytesIO(rambler.FRAME_SIZE.pack(0)))),
              patch.dict(sys.modules, {'openvino_genai': SimpleNamespace(WhisperPipeline=object())})):
            rambler.speech_worker()
            asyncio.run(drop())
        self.assertEqual([call.args for call in prune.call_args_list], [(rambler.cache_root(),)] * 2)
    def test_prunes_oldest_files_across_directories(self):
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            cache = directory / 'rambler'
            cache.mkdir()
            nested = cache / 'compiled'
            nested.mkdir()
            oldest = nested / 'old'
            middle = cache / 'middle'
            newest = nested / 'new'
            for timestamp, path in enumerate((oldest, middle, newest), start=1):
                path.write_bytes(b'1234')
                os.utime(path, (timestamp, timestamp))
            outside = directory / 'outside'
            outside.write_bytes(b'do not prune')
            linked = cache / 'link'
            linked.symlink_to(outside)

            rambler.prune_cache(cache, limit=8)
            self.assertFalse(oldest.exists())
            self.assertTrue(middle.is_file())
            self.assertTrue(newest.is_file())

            rambler.prune_cache(cache, limit=4)
            self.assertFalse(middle.exists())
            self.assertTrue(newest.is_file())

            rambler.prune_cache(cache, limit=0)
            self.assertFalse(newest.exists())
            self.assertTrue(linked.is_symlink())
            self.assertEqual(outside.read_bytes(), b'do not prune')


if __name__ == '__main__':
    unittest.main()
