"""Exercise voice preparation with in-memory archives and no audio or downloads."""

import fcntl
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import select
import subprocess
import sys
import tarfile
import tempfile
import unittest
from unittest.mock import patch
import urllib.error

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('voice', ROOT / 'andromeda-voice.py')
voice = importlib.util.module_from_spec(spec)
spec.loader.exec_module(voice)
PACK = 'supertonic'
MODEL = voice.PACKS[PACK][0]


def archive(extra=None):
    output = io.BytesIO()
    with tarfile.open(fileobj=output, mode='w:bz2') as tar:
        for name in [*(f'{MODEL}/{leaf}' for leaf in voice.SUPERTONIC_FILES), *([extra] if extra else [])]:
            info = tarfile.TarInfo(name)
            payload = b'test fixture'
            info.size = len(payload)
            tar.addfile(info, io.BytesIO(payload))
    return output.getvalue()


class VoiceHelperTests(unittest.TestCase):
    def setUp(self):
        self.data = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.root = self.data / 'andromeda/voices'
        engine = self.root / 'engine'
        engine.mkdir(parents=True)
        (engine / 'sherpa_onnx.py').touch()
        self.protocol = io.StringIO()
        self.enterContext(patch.object(voice, 'OUTPUT', self.protocol))

    def prepare(self, data, size=None, digest=None):
        size = len(data) if size is None else size
        digest = digest or hashlib.sha256(data).hexdigest()
        with patch.dict(voice.PACKS, {PACK: (MODEL, size, digest)}), \
                patch.object(voice.urllib.request, 'urlopen', return_value=io.BytesIO(data)):
            voice.prepare(self.root, PACK)

    def assert_clean(self):
        self.assertFalse((self.root / PACK).exists())
        self.assertEqual(list(self.root.glob('.partial-*')), [])

    def test_bad_hash_wrong_size_and_truncated_download(self):
        data = archive()
        for content, size, digest in [(data, len(data), '0' * 64), (data, len(data) - 1, None),
                                      (data[:-10], len(data), None)]:
            with self.subTest(size=size, digest=digest), self.assertRaisesRegex(voice.Failure, '^download-failed$'):
                self.prepare(content, size, digest)
            self.assert_clean()

    def test_unsafe_tar_path(self):
        with self.assertRaises(tarfile.OutsideDestinationError):
            self.prepare(archive('../../escaped'))
        self.assert_clean()
        self.assertFalse((self.root.parent / 'escaped').exists())

    def test_truncated_archive_with_matching_hash(self):
        with self.assertRaises((EOFError, tarfile.TarError)):
            self.prepare(archive()[:40])
        self.assert_clean()

    def test_busy_lock(self):
        stale = self.root / '.partial-busy'
        stale.mkdir()
        with (self.root / '.lock').open('a') as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            with self.assertRaisesRegex(voice.Failure, '^busy$'):
                self.prepare(archive())
            with self.assertRaisesRegex(voice.Failure, '^busy$'):
                voice.remove(self.root)
            self.assertTrue(stale.exists())

    def test_removes_stale_staging_and_publishes_complete_pack(self):
        (self.root / '.partial-old').mkdir()
        (self.root / '.partial-file').touch()
        self.prepare(archive())
        self.assertEqual(list(self.root.glob('.partial-*')), [])
        self.assertEqual({file.name for file in (self.root / PACK).iterdir()}, set(voice.SUPERTONIC_FILES))
        events = [json.loads(line) for line in self.protocol.getvalue().splitlines()]
        self.assertEqual(events[0], {'event': 'progress', 'value': 0.1})
        self.assertEqual(events[-1], {'event': 'ready'})
        self.assertTrue(all(0 <= event['value'] <= 1 for event in events[:-1]))
        inode = (self.root / '.lock').stat().st_ino
        voice.remove(self.root)
        self.assertEqual([path.name for path in self.root.iterdir()], ['.lock'])
        self.assertEqual((self.root / '.lock').stat().st_ino, inode)

    def test_transport_and_space_errors(self):
        with patch.object(voice.urllib.request, 'urlopen', side_effect=urllib.error.URLError('offline')), \
                self.assertRaisesRegex(voice.Failure, '^no-network$'):
            voice.prepare(self.root, PACK)
        self.assert_clean()
        with patch.object(voice.shutil, 'disk_usage', return_value=type('Disk', (), {'free': 599_999_999})()), \
                self.assertRaisesRegex(voice.Failure, '^no-space$'):
            self.prepare(archive())
        self.assert_clean()

    def test_sigterm_cleans_active_staging(self):
        code = """
import runpy, sys, time
module = runpy.run_path(sys.argv[1])
main = module['main']
def stall(*args, **kwargs):
    module['emit']('fixture-stalled')
    time.sleep(30)
main.__globals__['urllib'].request.urlopen = stall
sys.argv = [sys.argv[1], 'prepare', 'supertonic']
main()
"""
        with subprocess.Popen([sys.executable, '-I', '-B', '-c', code, str(ROOT / 'andromeda-voice.py')],
                              stdout=subprocess.PIPE, stderr=subprocess.PIPE, bufsize=0,
                              env=os.environ | {'XDG_DATA_HOME': str(self.data)}) as child:
            try:
                for event in ('progress', 'fixture-stalled'):
                    self.assertTrue(select.select([child.stdout], [], [], 5)[0], f'waiting for {event}')
                    self.assertEqual(json.loads(child.stdout.readline())['event'], event)
                self.assertTrue(list(self.root.glob('.partial-*')))
                child.terminate()
                self.assertEqual(child.wait(timeout=5), 0)
            finally:
                if child.poll() is None:
                    child.kill()
        self.assert_clean()

    def test_language_reaches_supertonic(self):
        class Config:
            # Like the sherpa-onnx binding: reading extra gives a copy.
            _extra = {}
            extra = property(lambda self: dict(self._extra), lambda self, value: setattr(self, '_extra', value))

        class Voice:
            def generate(self, text, config):
                spoken.append((text, config.extra))
                return type('Audio', (), {'samples': [0.5]})

        spoken = []
        list(voice.synthesize(Voice(), Config, 'supertonic', 'Hola. Adiós', 'es'))
        self.assertEqual(spoken, [('Hola.', {'lang': 'es'}), ('Adiós', {'lang': 'es'})])

    def test_sentence_boundaries(self):
        self.assertEqual(list(voice.speech_pieces('Pi is 3.14. Ok')), ['Pi is 3.14.', 'Ok'])
        self.assertEqual(list(voice.speech_pieces('Hi! How are you?\n Fine… 你好。再见！')),
                         ['Hi!', 'How are you?', 'Fine…', '你好。', '再见！'])


if __name__ == '__main__':
    unittest.main()
