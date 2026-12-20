"""Local HTTP fixtures for the Andromeda model installer."""

import errno
import hashlib
import http.client
import http.server
import importlib.util
import io
import json
import os
from pathlib import Path
import platform
import signal
import subprocess
import tarfile
import tempfile
import threading
import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch
import urllib.request


spec = importlib.util.spec_from_file_location(
    'model_server', Path(__file__).resolve().parents[1] / 'andromeda-model-server.py')
helper = importlib.util.module_from_spec(spec)
spec.loader.exec_module(helper)


def archive(extra=None):
    data = io.BytesIO()
    with tarfile.open(fileobj=data, mode='w:gz') as tar:
        binary = tarfile.TarInfo('llama-fixture/llama-server')
        binary.mode, binary.size = 0o755, 1
        tar.addfile(binary, io.BytesIO(b'x'))
        if extra:
            tar.addfile(extra)
    return data.getvalue()


class InstallerTests(unittest.TestCase):
    def setUp(self):
        self.directory = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.runtime = self.directory / 'runtime/andromeda'
        self.runtime.parent.mkdir()
        self.bodies = {'/engine': archive(), '/one': b'a' * 4096, '/two': b'b' * 4096, '/vision': b'p' * 4096}
        self.requests = []
        self.ignore_range = False
        self.cancel_download = False
        fixture = self

        class Handler(http.server.BaseHTTPRequestHandler):
            def log_message(self, *_args):
                pass

            def do_HEAD(self):
                self.send_body(head=True)

            def do_GET(self):
                self.send_body(head=False)

            def send_body(self, head):
                body = fixture.bodies[self.path]
                value = self.headers.get('Range')
                fixture.requests.append((self.path, value))
                start = int(value[6:-1]) if value and not fixture.ignore_range else 0
                self.send_response(206 if start else 200)
                if start:
                    self.send_header('Content-Range', f'bytes {start}-{len(body) - 1}/{len(body)}')
                self.send_header('Content-Length', str(len(body) - start))
                self.end_headers()
                if not head:
                    if fixture.cancel_download and self.path == '/one':
                        self.wfile.write(body[start:start + 1024])
                        time.sleep(0.1)
                        os.kill(os.getpid(), signal.SIGTERM)
                    else:
                        self.wfile.write(body[start:])

        try:
            self.server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        except PermissionError:
            self.server = None
        if self.server:
            self.addCleanup(self.server.server_close)
            thread = threading.Thread(target=self.server.serve_forever)
            thread.start()
            self.addCleanup(thread.join)
            self.addCleanup(self.server.shutdown)
        base = f'http://127.0.0.1:{self.server.server_port if self.server else 80}'
        self.assets = {name: {'url': base + name, 'size': len(data), 'sha256': hashlib.sha256(data).hexdigest()}
                       for name, data in self.bodies.items()}
        self.manifest = self.directory / 'manifest.json'
        self.manifest.write_text(json.dumps({
            'engine': {'version': 'fixture', platform.machine(): self.assets['/engine']},
            'models': {name: {'title': name.title(), 'files': {'model.gguf': self.assets[f'/{name}'],
                                                              'mmproj.gguf': self.assets['/vision']}}
                       for name in ('one', 'two')},
        }))
        self.setup = helper.Setup(self.directory / 'data/andromeda/model-server', self.runtime, self.manifest, ('http',))
        if not self.server:
            # Use the same HTTP handler and parser when the sandbox blocks loopback.
            class MemoryHandler(Handler):
                def setup(self):
                    self.rfile, self.wfile = self.request

                def finish(self):
                    pass

            class Connection(http.client.HTTPConnection):
                def connect(self):
                    self.sock = self
                    self.input = io.BytesIO()

                def sendall(self, data):
                    self.input.write(data)

                def makefile(self, _mode):
                    self.input.seek(0)
                    output = io.BytesIO()
                    cancel = fixture.cancel_download and b'GET /one ' in self.input.getvalue()
                    if cancel:
                        fixture.cancel_download = False
                    MemoryHandler((self.input, output), ('127.0.0.1', 0), None)
                    fixture.cancel_download = cancel or fixture.cancel_download
                    output.seek(0)
                    if not cancel:
                        return output

                    class Interrupted(io.BytesIO):
                        def read1(self, size=-1):
                            if self.tell() - self.body_start >= 1024:
                                helper.cancel(signal.SIGTERM, None)
                            return super().read1(min(size, 1024))

                    interrupted = Interrupted(output.getvalue())
                    interrupted.body_start = output.getvalue().index(b'\r\n\r\n') + 4
                    return interrupted

                def close(self):
                    self.sock = None

            class Transport(urllib.request.HTTPHandler):
                def http_open(self, request):
                    return self.do_open(Connection, request)

            self.setup.download.opener = urllib.request.build_opener(
                urllib.request.ProxyHandler({}), Transport(), helper.Redirect(('http',)))
        self.state = self.runtime / 'model-setup.json'
        self.engine_status = helper.engine_status
        self.engine = self.enterContext(patch.object(helper, 'engine_status'))
        self.engine.return_value = True, True
        self.enterContext(patch.object(helper.shutil, 'disk_usage', return_value=SimpleNamespace(free=2_000_000_000)))

    def install(self, model_id):
        old_umask = os.umask(0o077)
        try:
            with patch.dict(os.environ, XDG_DATA_HOME=str(self.directory / 'data'),
                            XDG_RUNTIME_DIR=str(self.runtime.parent)), patch.object(helper, 'Setup', return_value=self.setup):
                return helper.main(['install', model_id])
        finally:
            os.umask(old_umask)

    def test_resume_and_ignore_range(self):
        target = self.directory / 'model.gguf'
        asset = self.assets['/one']
        for ignored in (False, True):
            self.ignore_range = ignored
            target.unlink(missing_ok=True)
            target.with_suffix('.gguf.part').write_bytes(b'a' * 100)
            self.setup.download.file(target, asset, 4096, lambda _: None)
            self.assertEqual(target.read_bytes(), self.bodies['/one'])
            self.assertEqual(self.requests[-1], ('/one', 'bytes=100-'))
            self.assertFalse(target.with_suffix('.gguf.part').exists())

    def test_bad_hash_and_refused_downgrade(self):
        target = self.directory / 'model.gguf'
        asset = self.assets['/one']
        with self.assertRaisesRegex(helper.Failure, 'download-failed'):
            self.setup.download.file(target, dict(asset, sha256='0' * 64), 4096, lambda _: None)
        self.assertFalse(target.with_suffix('.gguf.part').exists())
        request = urllib.request.Request('https://example.test/engine')
        with self.assertRaisesRegex(helper.Failure, 'download-failed'):
            helper.Redirect(('https',)).redirect_request(request, None, 302, '', {}, asset['url'])
        with self.assertRaisesRegex(helper.Failure, 'download-failed'):
            helper.Download(('https',)).size({'url': asset['url']})

    def test_no_space_and_busy_leave_state(self):
        with patch.object(helper.shutil, 'disk_usage', return_value=SimpleNamespace(free=0)):
            self.assertEqual(self.install('one'), 1)
        self.assertEqual(json.loads(self.state.read_bytes())['state'], 'no-space')
        self.assertFalse(self.requests)
        before = self.state.read_bytes()
        with self.setup.locked():
            self.assertEqual(self.install('two'), 3)
        self.assertEqual(self.state.read_bytes(), before)

    def test_startup_errors_publish_terminal_state(self):
        full = OSError(errno.ENOSPC, 'full')
        original_mkdir = Path.mkdir
        original_open = os.open

        def mkdir(path, *args, **kwargs):
            if path == self.setup.root.parent:
                raise full
            return original_mkdir(path, *args, **kwargs)

        def open_file(path, *args, **kwargs):
            if path == self.setup.root / '.lock':
                raise full
            return original_open(path, *args, **kwargs)

        for patcher, expected in (
            (patch.object(Path, 'mkdir', mkdir), 'no-space'),
            (patch.object(os, 'open', open_file), 'no-space'),
            (patch.object(self.setup, 'install', side_effect=RuntimeError), 'failed'),
        ):
            with patcher:
                self.assertEqual(self.install('one'), 1)
            self.assertEqual(json.loads(self.state.read_bytes())['state'], expected)
        with self.setup.locked():
            self.setup.installed.mkdir()
            self.assertIsNone(helper.read_json(self.setup.installed))
            self.setup.installed.rmdir()
            for value in ('{', '[]', 'true'):
                self.setup.installed.write_text(value)
                self.assertIsNone(helper.read_json(self.setup.installed))

    def test_install_state_and_replace_then_remove(self):
        publications = []
        write = helper.write_json

        def record(path, value):
            if path == self.state:
                publications.append((time.monotonic(), value['state']))
            write(path, value)

        with patch.object(helper, 'write_json', side_effect=record):
            self.assertEqual(self.install('one'), 0)
        self.assertEqual([state for _, state in publications], ['downloading', 'checking', 'ready'])
        self.assertTrue(all(b - a >= 0.24 for (a, _), (b, _) in zip(publications, publications[1:])))
        self.assertEqual(json.loads(self.state.read_bytes()), {'state': 'ready', 'progress': 100, 'id': 'one'})
        self.assertEqual(self.runtime.stat().st_mode & 0o777, 0o700)
        self.assertEqual(json.loads(self.setup.installed.read_bytes()),
                         dict(engine='fixture', model='one', title='One', size=8192, vision=True, starts=True, gpu=True))
        self.engine.return_value = True, False
        self.setup.check()
        self.assertFalse(json.loads(self.setup.installed.read_bytes())['gpu'])
        self.assertEqual(self.install('two'), 0)
        self.assertFalse((self.setup.root / 'models/one').exists())
        self.assertEqual([request for request in self.requests if request[0] == '/engine'], [('/engine', None)])
        unrelated = self.directory / 'unrelated'
        unrelated.mkdir()
        (unrelated / 'data').touch()
        (self.setup.root / 'link').symlink_to(unrelated, target_is_directory=True)
        self.setup.remove()
        self.assertTrue((unrelated / 'data').exists())
        self.assertFalse(self.setup.root.exists())
        self.assertFalse(self.state.exists())

    def test_retired_partial_is_removed_before_the_space_check(self):
        models = self.setup.root / 'models'
        models.mkdir(parents=True)
        for name in ('retired', 'kept', 'one'):
            (models / name).mkdir()
            (models / name / 'model.gguf.part').write_bytes(b'x')
        self.setup.installed.write_text(json.dumps({'model': 'kept', 'engine': 'old'}))
        with patch.object(helper.shutil, 'disk_usage', return_value=SimpleNamespace(free=0)):
            self.assertEqual(self.install('two'), 1)
        self.assertEqual({path.name for path in models.iterdir()}, {'kept', 'one', 'two'})

    def test_cancel_keeps_partial_and_can_resume(self):
        self.cancel_download = True
        self.assertEqual(self.install('one'), 1)
        self.assertEqual(json.loads(self.state.read_bytes())['state'], 'cancelled')
        part = self.setup.root / 'models/one/model.gguf.part'
        self.assertEqual(part.read_bytes(), b'a' * 1024)
        self.cancel_download = False
        self.assertEqual(self.install('one'), 0)
        self.assertIn(('/one', 'bytes=1024-'), self.requests)

    def test_engine_start_and_gpu_are_independent(self):
        self.engine.side_effect = self.engine_status
        heading = 'Available devices:'
        device = '  Vulkan0: AMD Radeon 8060S Graphics (RADV STRIX_HALO) (48622 MiB, 45527 MiB free)'
        for output, code, expected in (
            (f'{heading}\n{device}', 0, (True, True)),
            (f'{heading}\n  Vulkan0: llvmpipe', 0, (True, False)),
            (heading, 0, (True, False)),
            (device, 0, (False, False)),
            (f'{heading}\n{device}', 127, (False, False)),
        ):
            result = subprocess.CompletedProcess([], code, '', output)
            with patch.object(helper.subprocess, 'run', return_value=result):
                self.assertEqual(helper.engine_status(self.directory), expected)
        with patch.object(helper.subprocess, 'run', side_effect=subprocess.TimeoutExpired([], 10)):
            self.assertEqual(self.install('one'), 0)
            installed = json.loads(self.setup.installed.read_bytes())
            self.assertFalse(installed['starts'])
            self.assertFalse(installed['gpu'])
        with patch.object(helper.subprocess, 'run', return_value=subprocess.CompletedProcess([], 0, heading, '')):
            self.setup.check()
        self.assertTrue(json.loads(self.setup.installed.read_bytes())['starts'])

    def test_archive_rejects_links_and_parent_traversal(self):
        path = self.directory / 'fixture.tar.gz'
        link = tarfile.TarInfo('llama-fixture/link')
        link.type, link.linkname = tarfile.SYMTYPE, '/etc/passwd'
        for index, member in enumerate((link, tarfile.TarInfo('llama-fixture/../outside'))):
            path.write_bytes(archive(member))
            with self.assertRaisesRegex(helper.Failure, 'download-failed'):
                helper.unpack_engine(path, self.directory / f'out{index}')

    def test_release_library_aliases_become_regular_files(self):
        path = self.directory / 'fixture.tar.gz'
        with tarfile.open(path, 'w:gz') as tar:
            for name in ('llama-server', 'libllama.so.0.1'):
                member = tarfile.TarInfo(f'llama-fixture/{name}')
                member.size = 1
                tar.addfile(member, io.BytesIO(b'x'))
            link = tarfile.TarInfo('llama-fixture/libllama.so.0')
            link.type, link.linkname = tarfile.SYMTYPE, 'libllama.so.0.1'
            tar.addfile(link)
        binary = helper.unpack_engine(path, self.directory / 'out')
        alias = binary / 'libllama.so.0'
        self.assertFalse(alias.is_symlink())
        self.assertEqual(alias.read_bytes(), b'x')


if __name__ == '__main__':
    unittest.main()
