#!/usr/bin/python3
"""Download verified translation voices and speak through the local audio session."""

import argparse
from array import array
import asyncio
from contextlib import contextmanager, suppress
import errno
import fcntl
import hashlib
import http.client
import json
import os
from pathlib import Path
from queue import SimpleQueue
import re
import shutil
import signal
import subprocess
import sys
import tarfile
from tempfile import TemporaryDirectory
from threading import Thread
import time
import urllib.error
import urllib.request
from uuid import uuid4

# Isolated Python does not add the script's directory to sys.path.
HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from andromeda_pip import PipDownloadError, pip_argv

RELEASE = 'https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models'
PACKS = {
    'supertonic': ('sherpa-onnx-supertonic-3-tts-int8-2026-05-11', 128774318,
                   '82fa96f91c4ef8abaae3a14a3f4153facf88bed821d1f7331cec2700f432c427'),
    'kokoro': ('kokoro-int8-multi-lang-v1_1', 147052523,
               '259c9c8bc906d6078e4e0570421885dabb68b539c2f970fcbb890a58eeaf3e9c'),
}
SUPERTONIC_FILES = ('duration_predictor.int8.onnx', 'text_encoder.int8.onnx', 'vector_estimator.int8.onnx',
                    'vocoder.int8.onnx', 'tts.json', 'unicode_indexer.bin', 'voice.bin')
KOKORO_FILES = ('model.int8.onnx', 'voices.bin', 'tokens.txt', 'lexicon-us-en.txt', 'lexicon-zh.txt', 'espeak-ng-data')
# Same pip transport failures as Dictation. HTTP and integrity failures get their own code.
PIP_NETWORK_ERROR = re.compile(
    rb'name resolution|name or service not known|getaddrinfo failed|network is unreachable|'
    rb'connection refused|no route to host|newconnectionerror|connecttimeout|readtimeout|'
    rb'connection (?:reset|timed out)|read timed out', re.IGNORECASE)
OUTPUT = sys.stdout
MIN_FREE = 600_000_000


class Failure(Exception):
    """A code safe to send to the drawer."""


class Terminated(BaseException):
    pass


def terminate(_signal, _frame):
    signal.signal(signal.SIGTERM, signal.SIG_IGN)
    raise Terminated


def emit(event, **fields):
    print(json.dumps(dict(event=event, **fields)), file=OUTPUT, flush=True)


def voices_root():
    data = os.environ.get('XDG_DATA_HOME') or Path.home() / '.local/share'
    return Path(data) / 'andromeda/voices'


@contextmanager
def locked(root):
    root.mkdir(mode=0o700, parents=True, exist_ok=True)
    with (root / '.lock').open('a') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise Failure('busy') from None
        yield


def remove_path(path):
    if path.is_dir() and not path.is_symlink():
        shutil.rmtree(path)
    else:
        path.unlink(missing_ok=True)


def remove(root):
    with locked(root):
        paths = list(root.iterdir())
        with TemporaryDirectory(prefix='.partial-', dir=root) as staging:
            for path in paths:
                # Keep the lock inode so concurrent launchers always contend on the same lock.
                if path.name != '.lock':
                    path.rename(Path(staging) / path.name)


def engine_available(engine):
    if not engine.is_dir():
        return False
    return subprocess.run([sys.executable, '-I', '-B', '-c',
                           'import sys; sys.path.insert(0, sys.argv[1]); import sherpa_onnx; '
                           'sys.exit(not sherpa_onnx.__file__.startswith(sys.argv[1] + "/"))', str(engine)],
                          stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                          timeout=30, check=False).returncode == 0


def install_command(argv, downloads):
    # Defer SIGTERM across spawn so that even an immediate Cancel can reap pip and its children.
    interrupted = False

    def defer(_signal, _frame):
        nonlocal interrupted
        interrupted = True

    handler = signal.signal(signal.SIGTERM, defer)
    process = None
    try:
        process = subprocess.Popen(argv, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                   start_new_session=True, env=os.environ | {'TMPDIR': str(downloads),
                                                                             'PIP_CONFIG_FILE': os.devnull})
        signal.signal(signal.SIGTERM, handler)
        if interrupted:
            terminate(None, None)
        output, _ = process.communicate()
    finally:
        if signal.getsignal(signal.SIGTERM) is defer:
            signal.signal(signal.SIGTERM, handler)
        if process:
            if process.returncode is None:
                with suppress(ProcessLookupError):
                    os.killpg(process.pid, signal.SIGTERM)
                try:
                    process.wait(timeout=2)
                except subprocess.TimeoutExpired:
                    with suppress(ProcessLookupError):
                        os.killpg(process.pid, signal.SIGKILL)
                    process.wait()
            process.stdout.close()
    if process.returncode:
        if re.search(rb'no space left on device|disk quota exceeded', output, re.IGNORECASE):
            raise Failure('no-space')
        raise Failure('no-network' if PIP_NETWORK_ERROR.search(output) else 'download-failed')


def install_engine(root, stage, progress):
    downloads = stage / 'downloads'
    downloads.mkdir()
    engine = stage / 'engine'
    progress(0)
    # Closing the loop on SIGTERM lets prepare remove staging while the wheel download thread unwinds.
    loop = asyncio.new_event_loop()
    try:
        pip = loop.run_until_complete(pip_argv(sys.executable, downloads))
    except PipDownloadError as error:
        raise Failure('no-network' if str(error) == 'no-network' else 'download-failed') from None
    finally:
        loop.close()
    progress(0.05)
    install_command([*pip, '--isolated', 'install', '--require-hashes', '--only-binary=:all:', '--no-deps',
                     '--disable-pip-version-check', '--no-cache-dir', '--index-url', 'https://pypi.org/simple',
                     '--target', str(engine), '-r', str(HERE / 'data/voice-requirements.txt')], downloads)
    if not engine_available(engine):
        raise Failure('download-failed')
    remove_path(root / 'engine')
    engine.rename(root / 'engine')


def pack_available(path, pack):
    files = SUPERTONIC_FILES if pack == 'supertonic' else KOKORO_FILES
    return all((path / name).exists() for name in files)


def download_pack(archive, url, size, sha256, progress):
    digest = hashlib.sha256()
    received = 0
    try:
        with urllib.request.urlopen(url, timeout=30) as response, archive.open('xb') as output:
            while chunk := response.read1(1024 * 1024):
                received += len(chunk)
                if received > size:
                    break
                output.write(chunk)
                digest.update(chunk)
                progress(0.1 + 0.87 * received / size)
    except urllib.error.HTTPError:
        raise Failure('download-failed') from None
    except (urllib.error.URLError, TimeoutError, ConnectionError, http.client.HTTPException):
        raise Failure('no-network') from None
    if received != size or digest.hexdigest() != sha256:
        raise Failure('download-failed')


def prepare(root, pack):
    last = -1.0

    def progress(value):
        nonlocal last
        now = time.monotonic()
        if now - last >= 0.1:
            last = now
            emit('progress', value=value)

    with locked(root):
        for path in root.glob('.partial-*'):
            remove_path(path)
        if shutil.disk_usage(root).free < MIN_FREE:
            raise Failure('no-space')
        stage = root / f'.partial-{uuid4().hex}'
        try:
            stage.mkdir(mode=0o700)
            if not engine_available(root / 'engine'):
                install_engine(root, stage, progress)
            progress(0.1)
            if not pack_available(root / pack, pack):
                name, size, sha256 = PACKS[pack]
                archive = stage / 'voice.tar.bz2'
                download_pack(archive, f'{RELEASE}/{name}.tar.bz2', size, sha256, progress)
                with archive.open('rb') as source, tarfile.open(fileobj=source, mode='r|bz2') as tar:
                    def members():
                        for member in tar:
                            progress(0.97 + 0.03 * source.tell() / size)
                            yield member

                    tar.extractall(stage, members=members(), filter='data')
                archive.unlink()
                if not pack_available(stage / name, pack):
                    raise Failure('download-failed')
                remove_path(root / pack)
                (stage / name).rename(root / pack)
        finally:
            remove_path(stage)
    emit('ready')


def load_voice(engine, path, pack):
    sys.path.insert(0, str(engine))
    import sherpa_onnx as sherpa

    if not sherpa.__file__.startswith(f'{engine}/'):
        raise ImportError('translation voice engine is missing')
    if pack == 'supertonic':
        model = sherpa.OfflineTtsSupertonicModelConfig(*(str(path / name) for name in SUPERTONIC_FILES))
        models = {'supertonic': model}
    else:
        model, voices, tokens, en, zh, data = (str(path / name) for name in KOKORO_FILES)
        models = {'kokoro': sherpa.OfflineTtsKokoroModelConfig(
            model=model, voices=voices, tokens=tokens, lexicon=f'{en},{zh}', data_dir=data)}
    config = sherpa.OfflineTtsModelConfig(num_threads=min(4, os.cpu_count() or 1), provider='cpu', **models)
    return sherpa.OfflineTts(sherpa.OfflineTtsConfig(model=config)), sherpa.GenerationConfig


def speech_pieces(text):
    # A Latin period needs a space after it, so 3.14 stays whole.
    return (piece.strip() for piece in re.split(r'(?<=[.!?…])\s+|(?<=[。！？])|\n', text) if piece.strip())


def synthesize(voice, config, pack, text, lang):
    config = config()
    if pack == 'supertonic':
        config.sid = 1
        config.num_steps = 8
        config.speed = 0.9
        # The binding returns a copy, so setting one key would be lost and every language read as English.
        config.extra = {'lang': lang}
    else:
        config.sid = 3
        config.speed = 0.9
    for piece in speech_pieces(text):
        audio = voice.generate(piece, config)
        pcm = array('h', (int(max(-1, min(1, sample)) * 32767) for sample in audio.samples))
        if sys.byteorder == 'big':
            pcm.byteswap()
        if pcm:
            yield pcm.tobytes()


class VoicePlayback:
    def __init__(self, rate):
        import gi
        gi.require_version('Gst', '1.0')
        from gi.repository import Gst

        self.gst = Gst
        Gst.init(None)
        self.pipeline = Gst.parse_launch(
            'appsrc name=voice format=time max-buffers=1 '
            '! audioconvert ! audioresample ! pipewiresink name=output client-name=Andromeda sync=true')
        properties = Gst.Structure.new_empty('props')
        properties.set_value('application.name', 'Andromeda')
        self.pipeline.get_by_name('output').set_property('stream-properties', properties)
        self.source = self.pipeline.get_by_name('voice')
        self.source.set_property('caps', Gst.Caps.from_string(
            f'audio/x-raw,format=S16LE,layout=interleaved,rate={rate},channels=1'))
        self.bus = self.pipeline.get_bus()
        self.rate = rate
        self.end = 0

    def _time(self):
        clock = self.pipeline.get_clock()
        return clock.get_time() - self.pipeline.get_base_time() if clock else 0

    def play(self, pieces, request_id):
        gst = self.gst
        if self.pipeline.set_state(gst.State.PLAYING) == gst.StateChangeReturn.FAILURE:
            raise Failure('voice-failed')
        for pcm in pieces:
            while self.source.get_property('current-level-buffers') >= 1:
                if self.bus.timed_pop_filtered(20 * gst.MSECOND, gst.MessageType.ERROR):
                    raise Failure('voice-failed')
            buffer = gst.Buffer.new_allocate(None, len(pcm), None)
            buffer.fill(0, pcm)
            first = self.end == 0
            buffer.pts = 0 if first else max(self.end, self._time())
            buffer.duration = len(pcm) // 2 * gst.SECOND // self.rate
            self.end = buffer.pts + buffer.duration
            if self.source.emit('push-buffer', buffer) != gst.FlowReturn.OK:
                raise Failure('voice-failed')
            if first:
                _, state, _ = self.pipeline.get_state(10 * gst.SECOND)
                if state != gst.State.PLAYING:
                    raise Failure('voice-failed')
                emit('playing', id=request_id)
        if not self.end or self.source.emit('end-of-stream') != gst.FlowReturn.OK:
            raise Failure('voice-failed')
        wait = max(0, self.end - self._time()) + 10 * gst.SECOND
        message = self.bus.timed_pop_filtered(wait, gst.MessageType.ERROR | gst.MessageType.EOS)
        if not message or message.type == gst.MessageType.ERROR:
            raise Failure('voice-failed')

    def close(self):
        self.pipeline.set_state(self.gst.State.NULL)


def speak(root, pack):
    requests = SimpleQueue()

    def read_requests():
        for line in sys.stdin.buffer:
            requests.put(line)
        # EOF must stop even a request currently in native inference or playback.
        os._exit(0)

    stdin = Thread(target=read_requests, daemon=True)
    stdin.start()
    if not pack_available(root / pack, pack):
        emit('error', code='not-installed', component='pack')
        return
    try:
        voice, config = load_voice(root / 'engine', root / pack, pack)
    except ImportError:
        emit('error', code='not-installed', component='engine')
        return
    except Exception:
        emit('error', code='not-installed', component='pack')
        return

    last = None
    while True:
        request_id = None
        try:
            request = json.loads(requests.get())
            request_id = request['id']
            key = (request['text'], request['lang'])
            audio = last[1] if last and last[0] == key else []
            if not audio:
                def record():
                    for pcm in synthesize(voice, config, pack, *key):
                        audio.append(pcm)
                        yield pcm

                pieces = record()
            else:
                pieces = audio
            playback = VoicePlayback(voice.sample_rate)
            try:
                playback.play(pieces, request_id)
            finally:
                playback.close()
            last = (key, audio)
            emit('done', id=request_id)
        except Exception:
            emit('error', id=request_id, code='voice-failed')


def main():
    global OUTPUT
    # Some native libraries write to stdout. Preserve a dedicated protocol stream.
    OUTPUT = os.fdopen(os.dup(sys.stdout.fileno()), 'w', encoding='utf-8')
    os.dup2(sys.stderr.fileno(), sys.stdout.fileno())
    parser = argparse.ArgumentParser()
    parser.add_argument('command', choices=('prepare', 'speak', 'remove'))
    parser.add_argument('pack', nargs='?', choices=PACKS)
    args = parser.parse_args()
    if args.command != 'remove' and args.pack is None:
        parser.error('a voice pack is required')
    if args.command == 'prepare':
        signal.signal(signal.SIGTERM, terminate)
    try:
        root = voices_root()
        if args.command == 'prepare':
            prepare(root, args.pack)
        elif args.command == 'speak':
            speak(root, args.pack)
        else:
            remove(root)
            emit('ready')
    except Terminated:
        # Staging and children have been cleaned up. Don't wait for a blocked pip bootstrap thread.
        os._exit(0)
    except Failure as error:
        emit('error', code=str(error))
    except OSError as error:
        emit('error', code='no-space' if error.errno in (errno.ENOSPC, errno.EDQUOT) else 'download-failed')
    except (EOFError, tarfile.TarError, subprocess.SubprocessError):
        emit('error', code='download-failed')


if __name__ == '__main__':
    main()
