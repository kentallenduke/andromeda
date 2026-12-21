"""Test the dictation helper without a microphone, models, or native dependencies."""

import asyncio
from contextlib import nullcontext, redirect_stdout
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
import andromeda_pip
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
                 b'{"cmd":"start","id":0}', b'{"cmd":"stop","id":1.0}', b'{"cmd":"status","id":1}',
                 b'{"cmd":"start","id":1,"other":true}', b'{"cmd":"start","id":1,"words":1}',
                 b'{"cmd":"start","id":1,"finish":null}', b'{"cmd":"stop","id":1,"words":true}',
                 b'{"cmd":"start","id":1,"detect":1}', b'{"cmd":"stop","id":1,"detect":true}']
        self.process.stdin.write(b'\n'.join(lines) + b'\n')
        for line in lines:
            with self.subTest(line=line):
                self.assertEqual(self.receive(), {'event': 'error', 'code': 'bad-request'})
        self.send('status')
        self.assertEqual(self.receive(), {'event': 'ready', 'engine': 'fake', 'device': 'CPU'})

    def test_fake_words_and_done_wait_for_stop(self):
        self.send('start', id=1, words=True, finish=True)
        self.assertEqual(self.receive(), {'event': 'listening', 'id': 1})
        words = []
        while (event := self.receive())['event'] != 'done':
            if event['event'] == 'words':
                words.append(event['text'])
        self.assertEqual(event, {'event': 'done', 'id': 1})
        self.assertEqual((words[0], words[-1]), ("Let's", "Let's meet on Thursday."))
        self.assertEqual(len(words), len(set(words)))
        self.assert_quiet()
        self.send('stop', id=1)
        self.assertEqual(self.receive()['text'], "Let's meet on Thursday.")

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

    def test_language_argument_validation_and_non_english_fake_cleanup(self):
        invalid = subprocess.run(
            [sys.executable, '-B', '-S', str(ROOT / 'andromeda-rambler.py'), '--language', 'xx'],
            capture_output=True, text=True, timeout=3)
        self.assertNotEqual(invalid.returncode, 0)
        self.assertIn('invalid choice', invalid.stderr)

        for language, raw, expected in (
                ('de', '  die   die  ', 'die die'),
                ('es', '  no,  espera  ', 'no, espera'),
                ('fr', "C'est, like,  bon.", "C'est, like, bon."),
                ('ja', '以下は, 句読点を含む日本語の文章です.', ''),
                ('zh-hans', '以下是普通话的句子, 使用简体中文', ''),
                ('zh-hant', '以下是普通話的句子，使用繁體中文。', '')):
            with self.subTest(language=language):
                process = subprocess.Popen(
                    [sys.executable, '-B', '-S', str(ROOT / 'andromeda-rambler.py'), '--language', language],
                    env=os.environ | {'ANDROMEDA_RAMBLER_FAKE': raw},
                    stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
                try:
                    process.stdin.write('{"cmd":"start","id":1}\n{"cmd":"stop","id":1}\n')
                    process.stdin.flush()
                    result = None
                    for line in process.stdout:
                        event = json.loads(line)
                        if event['event'] == 'result':
                            result = event
                            break
                    process.stdin.close()
                    self.assertEqual(process.wait(timeout=3), 0, process.stderr.read())
                finally:
                    if process.poll() is None:
                        process.kill()
                        process.wait(timeout=3)
                    for stream in (process.stdin, process.stdout, process.stderr):
                        stream.close()
                self.assertIsNotNone(result)
                self.assertEqual(result['raw'], raw)
                self.assertEqual(result['text'], expected)


def fake_pip_wheel(test):
    data = b'fixture wheel'

    async def fixture_thread(callback):
        return callback()

    # The sandbox can lose the default thread executor's shutdown notification.
    test.enterContext(patch.object(andromeda_pip, 'asyncio', SimpleNamespace(to_thread=fixture_thread)))
    test.enterContext(patch.object(andromeda_pip, 'WHEEL_SIZE', len(data)))
    test.enterContext(patch.object(andromeda_pip, 'WHEEL_SHA256', hashlib.sha256(data).hexdigest()))
    return test.enterContext(patch.object(andromeda_pip.urllib.request, 'urlopen',
                                          side_effect=lambda *_args, **_kwargs: io.BytesIO(data)))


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

    def test_bench_other_languages_use_the_ship_rule(self):
        for rate, count, verdict in ((0.08, 40, 'PASS'), (0.09, 40, 'FAIL'), (0.02, 39, 'INCOMPLETE')):
            with self.subTest(rate=rate, count=count):
                clips = [dict(id=f'f{i}', kind='scripted', duration_s=12, latency_s=2, cleanup_s=0.01,
                              wer=None, cer=rate, correctness='wrong') for i in range(count)]
                results = dict(language='ja', metric='cer', clips=clips, cold_load_s=1, peak_rss_mb=1929,
                               worker_peak_rss_mb=1929)
                self.assertEqual(bench._gate(bench._summarize(results))['verdict'], verdict)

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
                ('OpenVINO/whisper-large-v3-turbo-int8-ov', 'MIT'),
                ('Systran/faster-whisper-base.en', 'MIT'), ('distil-whisper/distil-small.en', 'MIT'),
                ('openvino.genai', 'Apache-2.0'), ('SYSTRAN/faster-whisper', 'MIT')):
            with self.subTest(repository=repository):
                self.assertTrue(any(repository in line and license_name in line for line in notice.splitlines()))


class PrepareTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        temporary = Path(self.enterContext(tempfile.TemporaryDirectory()))
        creator = temporary / 'fake-python'
        self.command_log = temporary / 'commands'
        self.wheel = fake_pip_wheel(self)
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
expected_model = os.environ.get('RAMBLER_TEST_MODEL', 'whisper-small.en-int8-ov')
model = data / f'models/rambler/.{expected_model}.lock'
engine_lock_path = data / '.rambler-venv.lock'
installed = venv / 'installed'

def record(action):
    with open(os.environ['RAMBLER_TEST_COMMAND_LOG'], 'a') as log:
        print(json.dumps([action, sys.argv[0], args]), file=log)

def assert_locked(path=None):
    target = path or model
    if target == model and expected_model == 'any':
        return
    with target.open('rb') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return
    raise AssertionError(f'prepare released {target.name} early')

if args[:2] == ['-m', 'venv']:
    assert args == ['-m', 'venv', '--without-pip', str(venv)]
    assert_locked()
    assert_locked(engine_lock_path)
    record('venv')
    (venv / 'bin').mkdir()
    driver = venv / 'bin/python'
    driver.write_text(Path(sys.argv[0]).read_text())
    driver.chmod(0o755)
    if (ready := os.environ.get('RAMBLER_TEST_INSTALL_CHILD')) and not Path(ready).exists():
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

if args[:2] == ['-I', '-B'] and args[2].endswith('.whl/pip'):
    assert_locked()
    assert_locked(engine_lock_path)
    assert os.environ['TMPDIR'] == str(venv / 'tmp'), 'pip must not unpack in /tmp, which is RAM'
    assert Path(args[2]).parent.read_bytes() == b'fixture wheel'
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
    assert_locked(engine_lock_path)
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
    assert (expected_model == 'any' or repo == f'OpenVINO/{expected_model}') and token is False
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

    def generate(pcm, **kwargs):
        if kwargs == {'task': 'transcribe'}:
            assert Path(directory).name == 'whisper-large-v3-turbo-int8-ov'
            record('detect')
            return SimpleNamespace(texts=['buenos   días'], languages=['<|es|>'])
        if kwargs:
            record(f"generate-{kwargs.get('language')}-{kwargs.get('task')}")
        if crash == 'transcription':
            os._exit(139)
        return SimpleNamespace(texts=[os.environ.get('RAMBLER_TEST_RAW', 'Um, first words.')])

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

    async def dictate(self, detect=False):
        pcm = struct.pack('<h', 1000) * (SAMPLE_RATE * 42 // 10)
        with (patch.object(rambler, 'Capture', return_value=SimpleNamespace(close=lambda: pcm)),
              redirect_stdout(io.StringIO()) as output):
            rambler.dispatch(self.helper, json.dumps(dict(cmd='start', id=1, detect=detect)).encode())
            self.assertIsNotNone(self.helper.session, output.getvalue())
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
        self.assertEqual(commands[1][2][3:], [
            'install', '--require-hashes', '--no-deps', '--only-binary=:all:', '--disable-pip-version-check',
            '-r', str(ROOT / 'data/rambler-requirements.txt')])
        self.assertEqual((await self.prepare())[-1], events[-1])
        self.assertEqual([action for action, _, _ in self.commands()[len(commands):]], ['import'])
        (rambler.venv_python().parents[1] / '.requirements.sha256').write_bytes(rambler.PREVIOUS_REQUIREMENTS)
        self.assertEqual((await self.prepare())[-1], events[-1])
        self.wheel.assert_called_once()
        (rambler.venv_python().parents[1] / 'installed').unlink()
        self.assertEqual((await self.prepare())[-1], events[-1])
        self.assertEqual([action for action, _, _ in self.commands()[len(commands):]],
                         ['import', 'import', 'import', 'venv', 'pip', 'import', 'speech'])

    async def test_wrong_wheel_hash_removes_venv_before_pip(self):
        with patch.object(andromeda_pip, 'WHEEL_SHA256', '0' * 64):
            self.assertEqual((await self.prepare())[-1], {'event': 'error', 'code': 'engine-install-failed'})
        self.assertFalse(rambler.venv_python().parents[1].exists())
        self.assertEqual([action for action, _, _ in self.commands()], ['venv'])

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

    async def test_turbo_prepare_and_dictate_pass_language_and_keep_cpu_fallback(self):
        rambler.cache_root().mkdir(parents=True, exist_ok=True)
        rambler.cpu_fallback().touch()
        helper = rambler.Rambler('de')
        self.addAsyncCleanup(helper.close)
        pcm = struct.pack('<h', 1000) * (SAMPLE_RATE * 42 // 10)
        with patch.dict(os.environ, {'RAMBLER_TEST_MODEL': rambler.TURBO_MODEL,
                                     'RAMBLER_TEST_RAW': '  die   die  '}):
            with redirect_stdout(io.StringIO()) as output:
                helper.prepare()
                await asyncio.wait_for(helper.prepare_task, 5)
            events = [json.loads(line) for line in output.getvalue().splitlines()]
            self.assertEqual(events[-1], {'event': 'ready', 'engine': 'ov-genai', 'device': 'CPU'})
            self.assertTrue(rambler.model_available(rambler.model_path('de')))
            self.assertFalse(rambler.model_path('en').exists())
            self.assertTrue(rambler.cpu_fallback().is_file(),
                            'Turbo download must never touch the English NPU fallback marker')
            with (patch.object(rambler, 'Capture', return_value=SimpleNamespace(close=lambda: pcm)),
                  redirect_stdout(io.StringIO()) as output):
                helper.start(1)
                helper.stop(1)
                await asyncio.wait_for(helper.session, 5)
            result = json.loads(output.getvalue())
            self.assertEqual((result['event'], result['device'], result['raw'], result['text']),
                             ('result', 'CPU', 'die   die', 'die die'))
        commands = self.commands()
        worker_args = {action: argv for action, _, argv in commands if action in ('model', 'speech')}
        self.assertEqual(worker_args['model'][-4:], ['--language', 'de', '--worker', 'model'])
        self.assertEqual(worker_args['speech'][-4:], ['--language', 'de', '--worker', 'speech'])
        self.assertEqual([action for action, _, _ in commands if action.startswith(('load-', 'generate-'))],
                         ['load-CPU', 'generate-<|de|>-transcribe'])

    async def test_turbo_download_blocks_detection_but_not_english(self):
        self.assertEqual((await self.prepare())[-1]['event'], 'ready')
        await self.helper.close()
        self.helper = rambler.Rambler('en', prepare_turbo=True)
        self.addAsyncCleanup(self.helper.close)
        downloading = asyncio.Event()
        resume = asyncio.Event()
        worker = self.helper._worker

        async def paused_worker(role, **options):
            if role == 'model' and options['turbo']:
                self.helper._prepare_progress(options['pass_fds'][0], 'model', 0.43)
                downloading.set()
                await resume.wait()
            return await worker(role, **options)

        with (patch.dict(os.environ, {'RAMBLER_TEST_MODEL': 'any'}),
              patch.object(self.helper, '_worker', paused_worker), redirect_stdout(io.StringIO()) as output):
            self.helper.prepare()
            await asyncio.wait_for(downloading.wait(), 5)
            with self.assertRaisesRegex(rambler.Failure, 'downloading'), rambler.shared_download_lock(rambler.model_path('auto')):
                pass
            with patch.object(rambler, 'Capture') as capture:
                rambler.dispatch(self.helper, b'{"cmd":"start","id":42,"detect":true}')
                capture.assert_not_called()
            self.assertIsNone(self.helper.session)
            self.assertEqual(json.loads(output.getvalue().splitlines()[-1]),
                             {'event': 'error', 'id': 42, 'code': 'downloading', 'stage': 'model', 'progress': 0.43})
            result = await self.dictate()
            self.assertEqual(result['text'], 'First words.')
            self.assertNotIn('language', result)
            resume.set()
            await asyncio.wait_for(self.helper.prepare_task, 5)
            self.assertEqual(json.loads(output.getvalue().splitlines()[-1])['event'], 'ready')
            self.assertEqual((await self.dictate(True))['language'], 'es')

    async def test_detect_switches_models_and_preserves_chosen_language(self):
        self.helper = rambler.Rambler('en', prepare_turbo=True)
        self.addAsyncCleanup(self.helper.close)
        with patch.dict(os.environ, {'RAMBLER_TEST_MODEL': 'any'}):
            self.assertEqual((await self.prepare())[-1]['event'], 'ready')
            self.assertTrue(rambler.model_available(rambler.model_path('en')))
            self.assertTrue(rambler.model_available(rambler.model_path('auto')))
            for detect in (True, True, False, True):
                result = await self.dictate(detect)
                self.assertEqual(result['event'], 'result')
                if detect:
                    self.assertEqual((result['language'], result['text']), ('es', 'buenos días'))
                else:
                    self.assertNotIn('language', result)
                    self.assertEqual(result['text'], 'First words.')
                remaining = self.helper.idle.when() - self.helper.loop.time()
                self.assertAlmostEqual(remaining, 60 if detect else 300, delta=1)
        self.assertEqual([action for action, _, _ in self.commands() if action.startswith(('load-', 'detect'))],
                         ['load-CPU', 'detect', 'detect', 'load-NPU', 'load-CPU', 'load-CPU', 'detect'])

    async def test_detect_reuses_turbo_without_forcing_prompt_or_language(self):
        self.helper = rambler.Rambler('ja', prepare_turbo=True)
        self.addAsyncCleanup(self.helper.close)
        with patch.dict(os.environ, {'RAMBLER_TEST_MODEL': rambler.TURBO_MODEL}):
            self.assertEqual((await self.prepare())[-1]['event'], 'ready')
            self.assertEqual((await self.dictate(True))['language'], 'es')
            self.assertNotIn('language', await self.dictate())
        self.assertEqual([action for action, _, _ in self.commands() if action.startswith(('load-', 'generate-', 'detect'))],
                         ['load-CPU', 'detect', 'generate-<|ja|>-transcribe'])

    async def test_cancelled_install_holds_engine_lock_until_cleanup_for_other_language(self):
        ready = self.command_log.with_name('shared-install-child')
        other = rambler.Rambler('de')
        self.addAsyncCleanup(other.close)
        with (patch.dict(os.environ, {'RAMBLER_TEST_INSTALL_CHILD': str(ready), 'RAMBLER_TEST_MODEL': 'any'}),
              redirect_stdout(io.StringIO()) as output):
            self.helper.prepare()
            for _ in range(300):
                if ready.exists() and ready.stat().st_size:
                    break
                await asyncio.sleep(0.01)
            self.assertTrue(ready.is_file(), 'first installer did not spawn its child')
            other.prepare()
            await asyncio.sleep(0.2)
            self.assertEqual([action for action, _, _ in self.commands()], ['venv'],
                             'second helper must wait for the shared engine lock')
            await asyncio.wait_for(self.helper.close(), 5)
            await asyncio.wait_for(other.prepare_task, 5)
        events = [json.loads(line) for line in output.getvalue().splitlines()]
        self.assertEqual(events[-1], {'event': 'ready', 'engine': 'ov-genai', 'device': 'CPU'})
        venv = rambler.venv_python().parents[1]
        self.assertTrue(rambler.venv_python().is_file())
        self.assertTrue((venv / '.requirements.sha256').is_file())
        self.assertTrue(rambler.model_available(rambler.model_path('de')))
        with rambler.engine_lock().open('rb') as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)


class RemoveModelTests(unittest.TestCase):
    def setUp(self):
        directory = self.enterContext(tempfile.TemporaryDirectory(prefix='andromeda-remove-model-'))
        self.enterContext(patch.dict(os.environ, {'XDG_DATA_HOME': directory, 'XDG_CACHE_HOME': directory}))
        self.data = Path(directory)
        self.model = rambler.model_path()
        self.partial = self.model.with_name(f'.{self.model.name}.partial')
        self.engine = rambler.venv_python().parents[1]
        self.command = [sys.executable, '-B', str(ROOT / 'andromeda-rambler.py'), '--remove-model']
        self.model.parent.mkdir(parents=True)
        self.engine.mkdir()

    def remove(self, **options):
        return subprocess.run(self.command, timeout=5, capture_output=True, **options)

    def test_removes_model_and_partial_but_keeps_engine_for_another_language(self):
        other = rambler.model_path('de')
        for folder in (self.model, self.partial, other):
            folder.mkdir()
            (folder / 'model-file').touch()
        self.remove(check=True)
        self.assertFalse(self.model.exists())
        self.assertFalse(self.partial.exists())
        self.assertTrue((other / 'model-file').is_file())
        self.assertTrue(self.engine.is_dir())
        self.assertTrue(rambler.download_lock(self.model).is_file())
        self.assertTrue(rambler.engine_lock().is_file())

    def test_removes_partial_and_engine_when_no_other_model_exists(self):
        self.partial.mkdir()
        (self.engine / 'packages').touch()
        self.remove(check=True)
        self.assertFalse(self.partial.exists())
        self.assertFalse(self.engine.exists())
        self.remove(check=True)

    def test_waits_for_model_engine_and_worker_locks(self):
        for path in (rambler.download_lock(self.model), rambler.engine_lock(), rambler.worker_lock()):
            with self.subTest(lock=path.name), path.open('ab') as lock:
                self.model.mkdir()
                fcntl.flock(lock, fcntl.LOCK_SH)
                with subprocess.Popen(self.command) as process:
                    try:
                        with self.assertRaises(subprocess.TimeoutExpired):
                            process.wait(timeout=0.3)
                        self.assertTrue(self.model.is_dir())
                    finally:
                        fcntl.flock(lock, fcntl.LOCK_UN)
                        process.wait(timeout=5)
                    self.assertEqual(process.returncode, 0)
                self.assertFalse(self.model.exists())

    def test_never_follows_model_inner_or_parent_links(self):
        outside = self.data / 'outside'
        outside.mkdir()
        marker = outside / 'keep'
        marker.touch()
        self.model.symlink_to(outside, target_is_directory=True)
        self.partial.mkdir()
        (self.partial / 'link').symlink_to(outside, target_is_directory=True)
        self.remove(check=True)
        self.assertFalse(self.model.is_symlink())
        self.assertFalse(self.partial.exists())
        self.assertTrue(marker.exists())

        moved = self.data / 'moved-rambler'
        self.model.parent.rename(moved)
        self.model.parent.symlink_to(moved, target_is_directory=True)
        (moved / self.model.name).mkdir()
        self.assertNotEqual(self.remove().returncode, 0)
        self.assertTrue((moved / self.model.name).is_dir())

        alias = self.data / 'linked-data'
        alias.symlink_to(self.data, target_is_directory=True)
        with patch.dict(os.environ, {'XDG_DATA_HOME': str(alias)}):
            self.assertNotEqual(self.remove().returncode, 0)
            self.assertTrue((moved / self.model.name).is_dir())
            self.model.parent.unlink()
            moved.rename(self.model.parent)
            self.remove(check=True)
        self.assertFalse(self.model.exists())


class ColdStartTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        temporary = self.enterContext(tempfile.TemporaryDirectory())
        self.enterContext(patch.dict(os.environ, {'XDG_DATA_HOME': temporary, 'XDG_CACHE_HOME': temporary}))
        self.path = rambler.model_path()

    def _install_model(self):
        self.path.mkdir(parents=True)
        for name in MODEL_FILES:
            (self.path / name).touch()

    def _speech_helper(self, *, ready_delay=0):
        self._install_model()
        helper = rambler.Rambler()
        self.addAsyncCleanup(helper.close)
        speech = """
import runpy, sys, time
from pathlib import Path
from types import SimpleNamespace
sys.path.insert(0, str(Path(sys.argv[1]).parent))
worker = runpy.run_path(sys.argv[1])['speech_worker']
def load_model(*args):
    time.sleep(1)
    return (lambda pcm, detect: ('First words.', 'en')), 'CPU'
def device(*args):
    time.sleep(float(sys.argv[2]))
    return 'CPU'
sys.modules['openvino_genai'] = SimpleNamespace(WhisperPipeline=object())
worker.__globals__.update(openvino_device=device, load_model=load_model)
worker()
"""

        async def worker(role, **options):
            self.assertEqual(role, 'speech')
            return await helper._spawn([sys.executable, '-B', '-c', speech, rambler.__file__, str(ready_delay)], **options)

        self.enterContext(patch.object(helper, '_worker', worker))
        pcm = struct.pack('<h', 1000) * (2 * SAMPLE_RATE)
        self.enterContext(patch.object(rambler, 'Capture', return_value=SimpleNamespace(close=lambda: pcm)))
        return helper

    async def _slow_speech_helper(self):
        helper = self._speech_helper()
        # The helper can already have an idle worker when the shortcut is pressed.
        await asyncio.wait_for(helper._engine_info(), 3)
        return helper

    async def test_cancel_keeps_worker_for_waiting_status(self):
        helper = self._speech_helper(ready_delay=1)
        replies = []
        self.enterContext(patch.object(rambler, 'emit', lambda *args, **fields: replies.append((args, fields))))
        helper.start(1)
        await asyncio.sleep(0.1)
        worker, connection = helper.engine, helper.connection
        helper.status()
        await asyncio.sleep(0.05)
        helper.cancel(1)
        self.assertIs(helper.engine, worker)
        self.assertFalse(connection.cancelled())
        await asyncio.wait_for(asyncio.shield(connection), 3)
        for _ in range(100):
            if helper.status_waiters == 0:
                break
            await asyncio.sleep(0.02)
        self.assertEqual(helper.status_waiters, 0)
        self.assertTrue(any('device' in fields or (args and args[0] == 'status') for args, fields in replies), replies)
        self.assertIsNotNone(helper.idle)

    async def test_cancel_after_100_ms_ends_connecting_worker(self):
        helper = self._speech_helper(ready_delay=1)
        helper.start(1)
        session = helper.session
        await asyncio.sleep(0.1)
        worker, connection = helper.engine, helper.connection
        self.assertIsNotNone(worker)
        self.assertFalse(connection.done())
        self.assertIsNone(helper.loading)
        helper.cancel(1)
        self.assertEqual(await asyncio.wait_for(worker.wait(), 1), -signal.SIGTERM)
        self.assertTrue(connection.cancelled())
        self.assertTrue(session.cancelled())
        self.assertIsNone(helper.engine)
        self.assertIsNone(helper.idle)

    async def test_cancel_keeps_connection_started_by_prepare(self):
        helper = self._speech_helper(ready_delay=1)
        # Start at prepare's connection step so the install lock does not block start().
        prepare = helper._task(helper._engine_info())
        await asyncio.sleep(0.1)
        worker, connection = helper.engine, helper.connection
        self.assertIsNotNone(worker)
        helper.start(1)
        session = helper.session
        await asyncio.sleep(0.1)
        self.assertFalse(connection.done())
        self.assertIsNone(helper.loading)
        before = helper.loop.time()
        helper.cancel(1)
        with self.assertRaises(asyncio.CancelledError):
            await session
        self.assertGreaterEqual(helper.idle.when(), before + 300)
        self.assertLessEqual(helper.idle.when(), helper.loop.time() + 300)
        self.assertIs(helper.connection, connection)
        self.assertEqual((await asyncio.wait_for(prepare, 3))['event'], 'ready')
        self.assertIs(helper.engine, worker)
        self.assertIsNone(worker.returncode)

    async def test_cancel_after_100_ms_ends_loading_worker(self):
        helper = await self._slow_speech_helper()
        worker = helper.engine
        helper.start(1)
        await asyncio.sleep(0.1)
        loading = helper.loading
        self.assertIsNotNone(loading)
        self.assertFalse(loading.done())
        helper.cancel(1)
        self.assertEqual(await asyncio.wait_for(worker.wait(), 1), -signal.SIGTERM)
        self.assertTrue(loading.cancelled())
        self.assertIsNone(helper.engine)
        self.assertIsNone(helper.idle)

    async def test_two_second_hold_returns_result(self):
        helper = await self._slow_speech_helper()
        with redirect_stdout(io.StringIO()) as output:
            helper.start(1)
            session = helper.session
            await asyncio.sleep(2)
            helper.stop(1)
            await asyncio.wait_for(session, 3)
        result = json.loads(output.getvalue())
        self.assertGreaterEqual(result.pop('engine_ms'), 0)
        self.assertEqual(result, {'event': 'result', 'id': 1, 'raw': 'First words.', 'text': 'First words.',
                                  'audio_ms': 2000, 'device': 'CPU'})

    async def test_cancel_after_load_keeps_worker_for_300_seconds(self):
        helper = await self._slow_speech_helper()
        worker = helper.engine
        helper.start(1)
        await asyncio.sleep(0.1)
        await asyncio.wait_for(helper.loading, 3)
        before = helper.loop.time()
        helper.cancel(1)
        self.assertIs(helper.engine, worker)
        self.assertIsNone(worker.returncode)
        self.assertGreaterEqual(helper.idle.when(), before + 300)
        self.assertLessEqual(helper.idle.when(), helper.loop.time() + 300)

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

    async def test_worker_that_dies_at_start_is_not_an_install_failure(self):
        self._install_model()
        python = rambler.venv_python()
        python.parent.mkdir(parents=True)
        threads = self.path / 'threads'
        python.write_text(f'#!/bin/sh\necho "$OPENBLAS_NUM_THREADS" > "{threads}"\nkill -INT $$\n')
        python.chmod(0o755)
        helper = rambler.Rambler()
        self.addAsyncCleanup(helper.close)
        with redirect_stdout(io.StringIO()) as output:
            helper.status()
            for _ in range(200):
                if output.getvalue():
                    break
                await asyncio.sleep(0.01)
        self.assertEqual(json.loads(output.getvalue().splitlines()[-1]), {'event': 'error', 'code': 'engine-start-failed'})
        self.assertEqual(threads.read_text(), '1\n')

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
    return (lambda pcm, detect: ('result', 'en')), 'CPU'
sys.modules['openvino_genai'] = SimpleNamespace(WhisperPipeline=object())
worker.__globals__.update(openvino_device=lambda *_: 'CPU', load_model=load_model)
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


class LiveWordsTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.helper = rambler.Rambler()
        self.addAsyncCleanup(self.helper.close)
        self.time = 0
        self.frames = []
        self.replies = []
        self.events = []
        self.handles = []
        loop = self.helper.loop
        self.helper.loop = SimpleNamespace(time=lambda: self.time, call_at=self.schedule,
                                           create_task=loop.create_task, create_future=loop.create_future,
                                           call_later=loop.call_later)
        self.enterContext(patch.object(rambler, 'Capture', side_effect=self.capture))
        self.enterContext(patch.object(rambler, 'emit', side_effect=self.emit))
        self.enterContext(patch.object(rambler, 'shared_download_lock', return_value=nullcontext()))
        self.enterContext(patch.object(rambler, 'model_available', return_value=True))
        self.enterContext(patch.object(self.helper, '_engine_info', return_value={'device': 'CPU'}))
        self.enterContext(patch.object(self.helper, '_frame', side_effect=self.frame))

    def schedule(self, at, callback):
        handle = asyncio.TimerHandle(at, callback, (), asyncio.get_running_loop())
        self.handles.append(handle)
        return handle

    def emit(self, event, **fields):
        self.events.append(dict(event=event, **fields))

    def capture(self, _loop, _stop, _no_mic, _id, on_level=None):
        mic = self.mic = SimpleNamespace(pcm=b'', level=on_level)
        mic.snapshot = mic.close = lambda: mic.pcm
        return mic

    async def frame(self, pcm):
        if not pcm:
            return {'event': 'loaded', 'device': 'CPU'}
        self.assertTrue(all(reply.done() for reply in self.replies), 'one frame in flight')
        self.frames.append((rambler.audio_ms(pcm), self.time))
        reply = asyncio.get_running_loop().create_future()
        self.replies.append(reply)
        return await reply

    async def advance(self, time, position=None, dbfs=-70):
        self.time = time
        if position is not None:
            self.mic.pcm = struct.pack('<h', 1000) * (SAMPLE_RATE * position // 1000)
            if self.mic.level:
                self.mic.level(dbfs, position)
        for handle in self.handles[:]:
            if handle.when() <= time:
                self.handles.remove(handle)
                if not handle.cancelled():
                    handle._run()
        for _ in range(8):
            await asyncio.sleep(0)

    async def start(self, session_id=1, words=True, finish=False):
        self.helper.start(session_id, words=words, finish=finish)
        for position, dbfs in ((100, -70), (200, -70), (300, -30), (400, -30),
                               (500, -30), (600, -30)):
            await self.advance(position / 1000, position, dbfs)
        self.assertFalse(self.frames)

    async def reply(self, text='Open files', engine_ms=100):
        self.replies[-1].set_result(dict(event='result', text=text, raw=text,
                                         engine_ms=engine_ms, device='CPU', audio_ms=self.frames[-1][0]))
        await self.advance(self.time)

    async def test_plain_start_only_decodes_the_final_frame(self):
        await self.start(words=False)
        await self.advance(2, 2000, -30)
        self.assertFalse(self.frames or self.events)
        self.helper.stop(1)
        await self.advance(2)
        self.assertEqual(self.frames, [(2000, 2)])
        await self.reply()
        self.assertEqual([event['event'] for event in self.events], ['result'])

    async def test_pacing_quiet_exception_and_manual_stop(self):
        await self.start()
        await self.advance(.7, 700, -30)
        await self.advance(1.1, 1100, -30)
        await self.reply()
        await self.advance(1.49, 1490, -30)
        self.assertEqual(self.frames, [(700, .7)])
        await self.advance(1.51, 1510, -30)
        await self.advance(1.55, 1550, -30)
        await self.reply()
        await self.advance(1.85, 1850)
        self.assertEqual(self.frames, [(700, .7), (1510, 1.51), (1850, 1.85)])
        self.helper.stop(1)
        await self.advance(1.85)
        await self.reply('Open the')
        self.assertFalse(any(event['event'] == 'result' for event in self.events))
        self.assertEqual(self.frames[3:], [(1850, 1.85)])
        await self.reply('Open the files', engine_ms=137)
        self.assertEqual([event['event'] for event in self.events], ['words', 'result'])
        self.assertEqual((self.events[-1]['text'], self.events[-1]['engine_ms']), ('Open the files', 137))

    async def test_tail_after_last_decode_gets_a_final_frame(self):
        await self.start()
        await self.advance(.7, 700, -30)
        await self.reply()
        await self.advance(.9, 900, -30)
        self.helper.stop(1)
        await self.advance(.9)
        self.assertEqual(self.frames, [(700, .7), (900, .9)])
        await self.reply('Open the files')
        self.assertEqual((self.events[-1]['text'], self.events[-1]['audio_ms']), ('Open the files', 900))

    async def test_manual_stop_decodes_a_soft_last_word(self):
        await self.start()
        await self.advance(.9, 900)
        await self.reply('Turn dark style')
        self.assertEqual(self.frames, [(900, .9)])
        await self.advance(1, 1000)
        self.helper.stop(1)
        await self.advance(1)
        self.assertEqual(self.frames, [(900, .9), (1000, 1)])
        await self.reply('Turn dark style off')
        self.assertEqual((self.events[-1]['text'], self.events[-1]['audio_ms']), ('Turn dark style off', 1000))

    async def test_manual_stop_decodes_with_fewer_than_three_loud_levels(self):
        self.helper.start(1, words=True, finish=True)
        await self.advance(.1, 100)
        await self.advance(.2, 200, -30)
        await self.advance(.3, 300, -30)
        self.assertEqual(self.helper.live.end.loud, 2)
        self.assertFalse(self.frames)
        self.helper.stop(1)
        await self.advance(.3)
        self.assertEqual(self.frames, [(300, .3)])
        await self.reply('Stop')
        self.assertEqual(self.events[-1]['text'], 'Stop')

    async def test_canceled_frame_drains_before_the_next_recording(self):
        await self.start()
        await self.advance(.7, 700, -30)
        self.helper.cancel(1)
        loaded = self.helper.loading
        self.helper.start(2, words=True)
        for i in range(1, 9):
            await self.advance(.7 + i / 10, i * 100, -30 if 3 <= i <= 5 else -70)
        self.assertEqual(self.frames, [(700, .7)])
        self.assertFalse(self.replies[0].cancelled())
        await self.reply('Discard this')
        self.assertIs(self.helper.loading, loaded)
        self.assertEqual(len(self.frames), 2)
        self.assertFalse(self.events)
        await self.reply('New recording')
        await self.advance(1.8, 1100)
        self.helper.stop(2)
        await self.advance(1.8)
        await self.reply('New recording')
        self.assertEqual([(event['event'], event['id']) for event in self.events], [('words', 2), ('result', 2)])
        self.assertEqual(self.events[-1]['audio_ms'], 1100)

    async def test_failed_live_decode_falls_back_to_level_and_final_decode(self):
        await self.start(finish=True)
        await self.advance(.7, 700, -30)
        self.replies[-1].set_exception(rambler.Failure('transcription-failed'))
        await self.advance(2.49, 2490)
        self.assertFalse(self.events)
        await self.advance(2.5, 2500)
        await self.advance(3, 3000)
        self.assertEqual(self.events, [{'event': 'done', 'id': 1}])
        self.assertIsNotNone(self.helper.capture)
        self.helper.stop(1)
        await self.advance(3)
        self.assertEqual(self.frames, [(700, .7), (3000, 3)])
        await self.reply()
        self.assertEqual(self.events[-1]['event'], 'result')

    async def test_slow_live_decode_only_runs_again_after_quiet(self):
        await self.start(finish=True)
        await self.advance(.7, 700, -30)
        await self.advance(2.21, 2210, -30)
        await self.reply(engine_ms=1510)
        await self.advance(4, 4000, -30)
        self.assertEqual(len(self.frames), 1)
        await self.advance(4.3, 4300)
        self.assertEqual(self.frames[-1], (4300, 4.3))
        await self.reply('Open the files')
        await self.advance(5.8, 5800)
        await self.advance(6.2, 6200)
        self.assertEqual([event['event'] for event in self.events], ['words', 'words', 'done'])
        self.helper.stop(1)
        await self.advance(6.2)
        self.assertEqual(len(self.frames), 2)
        self.assertEqual((self.events[-1]['text'], self.events[-1]['audio_ms']), ('Open the files', 6200))

    async def test_noise_ends_without_decoding(self):
        self.helper.start(1, words=True, finish=True)
        for i in range(1, 81):
            await self.advance(i / 10, i * 100, -35)
        self.assertEqual(self.events, [{'event': 'done', 'id': 1}])
        self.helper.stop(1)
        await self.advance(8)
        self.assertFalse(self.frames)
        self.assertEqual(self.events[-1]['text'], '')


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

    def test_prunes_files_unused_for_14_days_under_the_limit(self):
        with tempfile.TemporaryDirectory() as temporary:
            cache = Path(temporary)
            day = 24 * 3600
            now = time.time()
            stale, read, fresh = cache / 'stale.blob', cache / 'read.blob', cache / 'fresh.blob'
            for path in (stale, read, fresh):
                path.write_bytes(b'1')
            os.utime(stale, (now - 15 * day, now - 20 * day))
            os.utime(read, (now - day, now - 20 * day))
            os.utime(fresh, (now - 13 * day, now - 13 * day))
            rambler.prune_cache(cache)
            self.assertFalse(stale.exists())
            self.assertTrue(read.is_file())
            self.assertTrue(fresh.is_file())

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
            recent = time.time() - 3600
            for timestamp, path in enumerate((oldest, middle, newest), start=1):
                path.write_bytes(b'1234')
                os.utime(path, (recent + timestamp, recent + timestamp))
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


class LanguageTests(unittest.IsolatedAsyncioTestCase):
    def test_detect_maps_chinese_and_leaves_unsupported_languages_alone(self):
        pcm = struct.pack('<h', 1000) * 160
        load = rambler.FRAME_SIZE.pack(rambler.DETECT_FRAME)
        frame = rambler.FRAME_SIZE.pack(rambler.DETECT_FRAME | len(pcm)) + pcm
        replies = iter([SimpleNamespace(texts=['早 上 好!'], languages=['<|zh|>']),
                        SimpleNamespace(texts=['goed   so'], languages=['<|af|>'])])
        pipeline = SimpleNamespace(generate=lambda *_args, **_kwargs: next(replies))
        genai = SimpleNamespace(WhisperPipeline=lambda *_args, **_kwargs: pipeline)
        with (tempfile.TemporaryDirectory() as directory,
              patch.dict(os.environ, {'XDG_DATA_HOME': directory, 'XDG_CACHE_HOME': directory}),
              patch.dict(sys.modules, {'openvino_genai': genai}),
              patch.object(rambler, 'model_available', return_value=True),
              patch.object(sys, 'stdin', SimpleNamespace(buffer=io.BytesIO(load + frame + frame))),
              redirect_stdout(io.StringIO()) as output):
            rambler.speech_worker('fr')
        events = [json.loads(line) for line in output.getvalue().splitlines()]
        self.assertEqual([(event['language'], event['text']) for event in events if event['event'] == 'result'],
                         [('zh-hans', '早上好！'), ('af', 'goed   so')])

    def test_model_folder_device_and_idle_per_language(self):
        self.assertEqual(rambler.LANGUAGES, ('en', 'de', 'es', 'fr', 'it', 'nl', 'pt', 'ja', 'zh-hans', 'zh-hant'))
        with tempfile.TemporaryDirectory() as temporary, patch.dict(os.environ, {
                'XDG_DATA_HOME': temporary, 'XDG_CACHE_HOME': temporary}):
            self.assertEqual(rambler.model_name('en'), 'whisper-small.en-int8-ov')
            self.assertEqual(rambler.model_repo('en'), 'OpenVINO/whisper-small.en-int8-ov')
            self.assertEqual(rambler.model_path('en'), Path(temporary) / 'andromeda/models/rambler/whisper-small.en-int8-ov')
            self.assertEqual(rambler.download_lock(rambler.model_path('en')).name, '.whisper-small.en-int8-ov.lock')
            self.assertEqual(rambler.idle_seconds('en'), 300)

            npu_module = SimpleNamespace(Core=lambda: SimpleNamespace(available_devices=['NPU.0', 'CPU']))
            with patch.dict(sys.modules, {'openvino': npu_module}):
                self.assertEqual(rambler.openvino_device('en'), 'NPU')
                for language in ('de', 'es', 'fr', 'it', 'nl', 'pt', 'ja', 'zh-hans', 'zh-hant'):
                    with self.subTest(language=language):
                        self.assertEqual(rambler.model_name(language), 'whisper-large-v3-turbo-int8-ov')
                        self.assertEqual(rambler.model_repo(language), 'OpenVINO/whisper-large-v3-turbo-int8-ov')
                        self.assertEqual(rambler.model_path(language),
                                         Path(temporary) / 'andromeda/models/rambler/whisper-large-v3-turbo-int8-ov')
                        self.assertEqual(rambler.download_lock(rambler.model_path(language)).name,
                                         '.whisper-large-v3-turbo-int8-ov.lock')
                        self.assertEqual(rambler.idle_seconds(language), 60)
                        with patch.object(rambler, 'cpu_fallback', side_effect=AssertionError('must not read fallback')):
                            self.assertEqual(rambler.openvino_device(language), 'CPU')

    def test_load_model_generate_tokens_and_no_turbo_fallback(self):
        with tempfile.TemporaryDirectory() as temporary, patch.dict(os.environ, {'XDG_CACHE_HOME': temporary}):
            pcm = struct.pack('<h', 1000) * 160
            for language in rambler.LANGUAGES:
                calls = []

                def factory(directory, device, **options):
                    def generate(audio, **kwargs):
                        calls.append(kwargs)
                        return SimpleNamespace(texts=['ok'])
                    return SimpleNamespace(generate=generate)

                with patch.object(rambler, 'emit'):
                    transcribe, device = rambler.load_model(factory, Path(temporary), 'CPU', language)
                self.assertEqual(device, 'CPU')
                self.assertEqual(transcribe(pcm), ('ok', language))
                expected_tokens = {
                    'en': {},
                    'ja': {'language': '<|ja|>', 'task': 'transcribe',
                           'initial_prompt': '以下は、句読点を含む日本語の文章です。'},
                    'zh-hans': {'language': '<|zh|>', 'task': 'transcribe',
                                'initial_prompt': '以下是普通话的句子，使用简体中文。'},
                    'zh-hant': {'language': '<|zh|>', 'task': 'transcribe',
                                'initial_prompt': '以下是普通話的句子，使用繁體中文。'},
                }
                expected = expected_tokens.get(language, {'language': f'<|{language}|>', 'task': 'transcribe'})
                self.assertEqual(calls, [expected])

            def broken(*_args, **_kwargs):
                raise RuntimeError('load failed')

            with patch.object(rambler, 'emit'), self.assertRaises(RuntimeError):
                rambler.load_model(broken, Path(temporary), 'NPU', 'de')
            self.assertFalse(rambler.cpu_fallback().exists(), 'non-English load failure never writes cpu_fallback')

    async def test_schedule_idle_uses_language_timeout(self):
        for language, expected in (('en', 300), ('de', 60), ('pt', 60)):
            helper = rambler.Rambler(language)
            self.addAsyncCleanup(helper.close)
            delays = []
            with patch.object(helper.loop, 'call_later',
                              side_effect=lambda delay, cb: (delays.append(delay), SimpleNamespace(cancel=lambda: None))[1]):
                helper._schedule_idle()
            self.assertEqual(delays, [expected])

    def test_bench_language_option(self):
        ov_calls = []

        class FakeWhisperPipeline:
            def __init__(self, model, device):
                self.model = model
                self.device = device

            def generate(self, audio, **kwargs):
                ov_calls.append(kwargs)
                return SimpleNamespace(texts=['  die   die  '])

        with patch.object(bench, '_openvino_genai', return_value=SimpleNamespace(WhisperPipeline=FakeWhisperPipeline)):
            prepare, transcribe, _ = bench._load_openvino('turbo', 'CPU', 'de')
            self.assertEqual(transcribe(prepare(struct.pack('<h', 1000) * 160)), 'die   die')
            prepare, transcribe, _ = bench._load_openvino('turbo', 'CPU', 'zh-hans')
            transcribe(prepare(struct.pack('<h', 1000) * 160))
        self.assertEqual(ov_calls, [
            {'language': '<|de|>', 'task': 'transcribe'},
            {'language': '<|zh|>', 'task': 'transcribe', 'initial_prompt': '以下是普通话的句子，使用简体中文。'},
        ])

        fw_calls = []

        class FakeWhisperModel:
            def __init__(self, *_args, **_kwargs):
                pass

            def transcribe(self, audio, **kwargs):
                fw_calls.append(kwargs)
                return [SimpleNamespace(text='bonjour')], None

        fake_np = SimpleNamespace(
            float32='f32',
            frombuffer=lambda *_args, **_kwargs: SimpleNamespace(astype=lambda _dtype: SimpleNamespace(__imul__=lambda s, _v: s)),
        )
        with patch.dict(sys.modules, {'faster_whisper': SimpleNamespace(WhisperModel=FakeWhisperModel), 'numpy': fake_np}):
            _, transcribe, _ = bench._load_faster_whisper('small', 2, 'fr')
            self.assertEqual(transcribe(b''), 'bonjour')
        self.assertEqual(fw_calls[0]['language'], 'fr')

        cpp_commands = []
        with patch.object(bench.subprocess, 'run',
                          side_effect=lambda cmd, **_kw: (cpp_commands.append(cmd), SimpleNamespace(returncode=0, stdout='hola', stderr=''))[1]):
            bench._run_cpp('whisper-cli', 'model.bin', Path('a.wav'), 4, quiet=True, language='es')
        self.assertIn('-l', cpp_commands[0])
        self.assertEqual(cpp_commands[0][cpp_commands[0].index('-l') + 1], 'es')

        with tempfile.TemporaryDirectory() as temporary:
            wav = Path(temporary) / 'clip.wav'
            import wave
            with wave.open(str(wav), 'wb') as out:
                out.setnchannels(1)
                out.setsampwidth(2)
                out.setframerate(SAMPLE_RATE)
                out.writeframes(struct.pack('<h', 1000) * SAMPLE_RATE)
            clip = bench.Clip(wav, 'die die', 'die die', 'scripted')
            with patch.object(bench, '_load_openvino', return_value=(lambda pcm: pcm, lambda _a: '  die   die  ', 0.1)):
                result = bench._transcribe_all([clip], 'ov-genai', 'turbo', 'CPU', 4, 'de')
            self.assertEqual(result['clips'][0]['cleaned'], 'die die')

        with patch.object(sys, 'argv', ['bench.py', '--clips', '/tmp', '--engine', 'ov-genai',
                                        '--model', 'm', '--language', 'BAD']), \
                redirect_stdout(io.StringIO()), patch('sys.stderr', io.StringIO()):
            with self.assertRaises(SystemExit) as exited:
                bench.main()
            self.assertEqual(exited.exception.code, 2)

    def test_bench_cer_scoring_reporting_and_gate(self):
        self.assertEqual(bench.characters('３.５、Wi-Fi!'), ['3', '5', 'w', 'i', 'f', 'i'])
        self.assertAlmostEqual(bench.error_rate('今日は雪です。', '今日は雨です。', 'ja'), 1 / 6)
        self.assertAlmostEqual(bench.error_rate('今天天气很好。', '今天天气很差。', 'zh-hans'), 1 / 6)
        self.assertAlmostEqual(bench.error_rate('今天天氣很好。', '今天天氣很好', 'zh-hant'), 0.0)
        self.assertAlmostEqual(bench.error_rate('hello world', 'hello earth', 'en'), 0.5)

        clips = [dict(id=clip_id, kind=kind, duration_s=12, latency_s=0.5, cleanup_s=0.01,
                      real_time_factor=0.04, wer=None, cer=0.05 if kind == 'scripted' else None,
                      correctness='exact')
                 for clip_id, kind in bench._prompt_kinds().items()]
        passing = dict(metric='cer', clips=clips, cold_load_s=1, peak_rss_mb=100, worker_peak_rss_mb=100)
        summary = bench._summarize(passing)
        gate = bench._gate(summary)
        self.assertEqual(summary['metric'], 'cer')
        self.assertAlmostEqual(summary['mean_cer_pct'], 5.0)
        self.assertIsNone(summary['mean_wer_pct'])
        self.assertEqual(gate['verdict'], 'PASS')
        self.assertTrue(gate['checks']['mean_cer_pct']['passed'])

        with redirect_stdout(io.StringIO()) as output:
            bench.print_report(dict(engine='ov-genai', model='turbo', device='CPU', language='ja',
                                    notes=[], clips=clips[:1], summary=summary, gate=gate))
        rendered = output.getvalue()
        self.assertIn('CER (%)', rendered)
        self.assertIn('Mean CER (%) 5.0', rendered)
        self.assertIn('CER ≤ 8%', rendered)

        failing_clips = [clip | {'cer': 0.12 if clip['kind'] == 'scripted' else None} for clip in clips]
        failing_summary = bench._summarize(passing | {'clips': failing_clips})
        failing_gate = bench._gate(failing_summary)
        self.assertEqual(failing_gate['verdict'], 'FAIL')
        self.assertFalse(failing_gate['checks']['mean_cer_pct']['passed'])


if __name__ == '__main__':
    unittest.main()
