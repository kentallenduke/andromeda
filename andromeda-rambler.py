#!/usr/bin/env python3
"""Capture and transcribe dictation locally. Stdout carries only JSON lines."""

import argparse
import asyncio
from contextlib import ExitStack, contextmanager, suppress
import errno
import fcntl
import hashlib
import json
import math
import os
from pathlib import Path
import re
import resource
import shutil
import signal
import socket
import stat
import struct
import sys
import threading
import time

from andromeda_pip import PipDownloadError, pip_argv
from rambler_cleanup import (ENERGY_FLOOR_DBFS, INITIAL_PROMPTS, SAMPLE_RATE, SpeechEnd, clean,
                             passes_audio_gate, pcm_rms, pcm_samples)


CACHE_LIMIT = 2_000_000_000
CACHE_GRACE_NS = 60 * 1_000_000_000
# OpenVINO never deletes a compiled blob: a model, device or OpenVINO change leaves the old one behind.
CACHE_UNUSED_NS = 14 * 24 * 3600 * 1_000_000_000
MODEL_IDLE_SECONDS = 300
TURBO_IDLE_SECONDS = 60
CAPTURE_SECONDS = 30
CAPTURE_BYTES = CAPTURE_SECONDS * SAMPLE_RATE * 2
LEVEL_INTERVAL = 0.1
MIC_TIMEOUT = 2
INSTALL_TERM_TIMEOUT = 1
FRAME_SIZE = struct.Struct('<I')
# The top bit of a load or PCM frame requests multilingual decoding for this capture.
DETECT_FRAME = 1 << 31
ENGINE = 'ov-genai'
DEFAULT_LANGUAGE = 'en'
LANGUAGES = ('en', 'de', 'es', 'fr', 'it', 'nl', 'pt', 'ja', 'zh-hans', 'zh-hant')
MODEL = 'whisper-small.en-int8-ov'
MODEL_REPO = f'OpenVINO/{MODEL}'
TURBO_MODEL = 'whisper-large-v3-turbo-int8-ov'
TURBO_MODEL_REPO = f'OpenVINO/{TURBO_MODEL}'
REQUIREMENTS = Path(__file__).resolve().parent / 'data/rambler-requirements.txt'
PREVIOUS_REQUIREMENTS = b'2872edd01b4096343c72ab6f7c21eafd4a85456c03eec9c439baa3c31ff9d690'
COMMANDS = ('start', 'stop', 'cancel', 'status', 'prepare')
CAPTURE_COMMANDS = ('start', 'stop', 'cancel')
STAGES = ('engine', 'model')
PIP_NETWORK_ERROR = re.compile(
    rb'name resolution|name or service not known|getaddrinfo failed|network is unreachable|'
    rb'connection refused|no route to host|newconnectionerror|connecttimeout|readtimeout|'
    rb'connection (?:reset|timed out)|read timed out', re.IGNORECASE)


class Failure(Exception):
    """An error code safe to send over the protocol."""

    def __init__(self, code, *, stage=None, progress=None):
        super().__init__(code)
        self.stage = stage
        self.progress = progress


def data_root():
    return Path(os.environ.get('XDG_DATA_HOME') or Path.home() / '.local/share') / 'andromeda'


def model_name(language=DEFAULT_LANGUAGE):
    return MODEL if language == DEFAULT_LANGUAGE else TURBO_MODEL


def model_repo(language=DEFAULT_LANGUAGE):
    return MODEL_REPO if language == DEFAULT_LANGUAGE else TURBO_MODEL_REPO


def idle_seconds(language=DEFAULT_LANGUAGE):
    return MODEL_IDLE_SECONDS if language == DEFAULT_LANGUAGE else TURBO_IDLE_SECONDS


def model_path(language=DEFAULT_LANGUAGE):
    return data_root() / 'models/rambler' / model_name(language)


def venv_python():
    return data_root() / 'rambler-venv/bin/python'


def cache_root():
    return Path(os.environ.get('XDG_CACHE_HOME') or Path.home() / '.cache') / 'andromeda/rambler'


def cpu_fallback():
    return cache_root() / '.cpu-fallback'


def prune_cache(directory, limit=CACHE_LIMIT):
    now = time.time_ns()
    cutoff = now - CACHE_GRACE_NS
    # relatime refreshes the access time of a file read at least once a day, so a blob
    # the engine loads stays; files not read for 14 days go even under the limit.
    unused = now - CACHE_UNUSED_NS
    fallback = cpu_fallback()
    files = []
    for path in directory.rglob('*'):
        if path == fallback:
            continue
        try:
            info = path.lstat()
        except OSError:
            continue
        if stat.S_ISREG(info.st_mode):
            files.append((info.st_mtime_ns, path, info.st_size, max(info.st_atime_ns, info.st_mtime_ns)))

    remaining = sum(file[2] for file in files)
    for modified, path, size, used in sorted(files):
        if modified > cutoff:
            break
        if remaining <= limit and used >= unused:
            continue
        try:
            info = path.lstat()
            if not stat.S_ISREG(info.st_mode) or info.st_mtime_ns != modified:
                continue
            path.unlink(missing_ok=True)
        except OSError:
            continue
        remaining -= size


def model_available(directory):
    files = ('generation_config.json', 'preprocessor_config.json',
             *(f'openvino_{part}.{extension}'
               for part in ('encoder_model', 'decoder_model', 'tokenizer', 'detokenizer')
               for extension in ('xml', 'bin')))
    return all((directory / name).is_file() for name in files)


def emit(event, **fields):
    print(json.dumps(dict(event=event, **fields), allow_nan=False), flush=True)


def audio_ms(pcm):
    return round(len(pcm) * 1000 / (2 * SAMPLE_RATE))


def emit_failure(error, **fields):
    if error.stage is not None:
        fields['stage'] = error.stage
    if error.progress is not None:
        fields['progress'] = error.progress
    emit('error', code=str(error), **fields)


def openvino_device(language=DEFAULT_LANGUAGE):
    if language != DEFAULT_LANGUAGE:
        return 'CPU'
    if cpu_fallback().is_file():
        return 'CPU'
    try:
        from openvino import Core
        # Use Magic Pointer's device enumeration. OpenVINO exposes Intel NPUs.
        if any(device.split('.')[0] == 'NPU' for device in Core().available_devices):
            return 'NPU'
    except Exception:
        pass
    return 'CPU'


def whisper_language(language):
    return '<|zh|>' if language in ('zh-hans', 'zh-hant') else f'<|{language}|>'


def generate_options(language=DEFAULT_LANGUAGE):
    if language == DEFAULT_LANGUAGE:
        return {}
    options = {'language': whisper_language(language), 'task': 'transcribe'}
    if prompt := INITIAL_PROMPTS.get(language):
        options['initial_prompt'] = prompt
    return options


def load_model(factory, directory, device, language=DEFAULT_LANGUAGE):
    cache = cache_root()
    cache.mkdir(parents=True, exist_ok=True)
    emit('loading', device=device)
    try:
        pipeline = factory(str(directory), device, CACHE_DIR=str(cache))
    except Exception:
        if language != DEFAULT_LANGUAGE or device != 'NPU':
            raise
        cpu_fallback().touch()
        device = 'CPU'
        emit('loading', device=device)
        pipeline = factory(str(directory), device, CACHE_DIR=str(cache))

    def transcribe(pcm, detect=False):
        audio = [sample / 32768 for sample in pcm_samples(pcm)]
        options = {'task': 'transcribe'} if detect else generate_options(language)
        result = pipeline.generate(audio, **options)
        raw = ' '.join(result.texts).strip()
        if not detect:
            return raw, language
        # WhisperDecodedResults has one bare code such as 'en'; only ASRDecodedResults has a languages list.
        code = result.language
        return raw, 'zh-hans' if code == 'zh' else code

    return transcribe, device


def speech_worker(language=DEFAULT_LANGUAGE):
    sys.modules['openvino_telemetry'] = None
    from openvino_genai import WhisperPipeline

    directory = None
    device = openvino_device(language)
    emit('ready', engine=ENGINE, device=device)
    transcribe = None
    stream = sys.stdin.buffer
    # An empty frame loads the model. Nonempty frames carry bounded S16LE PCM.
    while header := stream.read(FRAME_SIZE.size):
        if len(header) != FRAME_SIZE.size:
            return
        size, = FRAME_SIZE.unpack(header)
        detect = bool(size & DETECT_FRAME)
        size &= ~DETECT_FRAME
        if size > CAPTURE_BYTES:
            return
        if not size:
            try:
                selected = 'auto' if detect else language
                path = model_path(selected)
                if directory != path:
                    # Release the previous pipeline before constructing the other one.
                    transcribe = None
                    directory = path
                if transcribe is None:
                    # Loading can outlast the hold and its lock.
                    with shared_download_lock(directory):
                        if not model_available(directory):
                            raise Failure('no-model')
                        transcribe, device = load_model(WhisperPipeline, directory, openvino_device(selected), language)
                    prune_cache(cache_root())
                emit('loaded', device=device)
            except Failure as error:
                emit_failure(error)
            except Exception:
                emit('error', code='model-load-failed')
            continue
        pcm = stream.read(size)
        if len(pcm) != size:
            return
        try:
            started = time.monotonic()
            raw, spoken = transcribe(pcm, detect)
            text = clean(raw, spoken) if spoken in LANGUAGES else raw
            emit('result', raw=raw, text=text, audio_ms=audio_ms(pcm),
                 engine_ms=round((time.monotonic() - started) * 1000), device=device,
                 **({'language': spoken} if detect else {}))
        except Exception:
            emit('error', code='transcription-failed')
        finally:
            del pcm


def download_lock(path):
    return path.with_name(f'.{path.name}.lock')


def engine_lock():
    return download_lock(venv_python().parents[1])


def worker_lock():
    return data_root() / '.rambler-worker.lock'


async def acquire_lock(fd, mode=fcntl.LOCK_EX):
    while True:
        try:
            fcntl.flock(fd, mode | fcntl.LOCK_NB)
            return
        except BlockingIOError:
            await asyncio.sleep(0.1)


def open_directory(stack, name, parent=None, create=False):
    if create:
        with suppress(FileExistsError):
            os.mkdir(name, mode=0o700, dir_fd=parent)
    fd = os.open(name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=parent)
    stack.callback(os.close, fd)
    return fd


def open_removal_lock(stack, parent, name):
    fd = os.open(name, os.O_RDONLY | os.O_CREAT | os.O_NOFOLLOW | os.O_NONBLOCK, 0o600, dir_fd=parent)
    stack.callback(os.close, fd)
    if not stat.S_ISREG(os.fstat(fd).st_mode):
        raise OSError(errno.EINVAL, 'Invalid speech lock')
    return fd


def remove_tree(parent, name):
    with suppress(FileNotFoundError):
        if stat.S_ISDIR(os.stat(name, dir_fd=parent, follow_symlinks=False).st_mode):
            shutil.rmtree(name, dir_fd=parent)
        else:
            os.unlink(name, dir_fd=parent)


async def remove_model():
    # The home or data folder itself may be a link, as /home is on Fedora Atomic. Nothing below it may be.
    root = data_root().parent.resolve() / data_root().name
    path = model_path()
    with ExitStack() as stack:
        # Keep all lookups relative to directories opened without following a symlink.
        try:
            data = open_directory(stack, root.anchor)
            for name in root.parts[1:]:
                data = open_directory(stack, name, data)
        except FileNotFoundError:
            return
        models = open_directory(stack, 'models', data, create=True)
        models = open_directory(stack, 'rambler', models, create=True)
        await acquire_lock(open_removal_lock(stack, models, download_lock(path).name))
        await acquire_lock(open_removal_lock(stack, data, engine_lock().name))
        await acquire_lock(open_removal_lock(stack, data, worker_lock().name))
        remove_tree(models, path.name)
        remove_tree(models, f'.{path.name}.partial')
        with os.scandir(models) as entries:
            keep_engine = any(entry.name.startswith('whisper-') and entry.is_dir(follow_symlinks=False)
                              for entry in entries)
        if not keep_engine:
            remove_tree(data, venv_python().parents[1].name)


@contextmanager
def shared_download_lock(path):
    # A setup in another helper can replace either the model or the venv.
    path.parent.mkdir(parents=True, exist_ok=True)
    with os.fdopen(os.open(download_lock(path), os.O_CREAT | os.O_RDONLY, 0o600), 'rb') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_SH | fcntl.LOCK_NB)
        except BlockingIOError:
            state = lock.read(2)
            stage, progress = state if len(state) == 2 else (0, 0)
            raise Failure('downloading', stage=STAGES[min(stage, 1)], progress=progress / 100) from None
        yield lock.fileno()


def is_network_error(error):
    transport_errors = {'ConnectError', 'ConnectTimeout', 'ReadTimeout', 'NetworkError',
                        'ProxyError', 'OfflineModeIsEnabled'}
    while error is not None:
        if isinstance(error, (socket.gaierror, ConnectionError, TimeoutError)):
            return True
        if any(cls.__name__ in transport_errors for cls in type(error).__mro__):
            return True
        error = error.__cause__
    return False


def download_model(language=DEFAULT_LANGUAGE):
    os.environ['HF_HUB_DISABLE_TELEMETRY'] = '1'
    os.environ['HF_HUB_CACHE'] = str(cache_root() / 'hub')
    os.environ['HF_XET_CACHE'] = str(cache_root() / 'xet')
    from huggingface_hub import snapshot_download
    from tqdm.auto import tqdm

    path = model_path(language)
    staging = path.with_name(f'.{path.name}.partial')
    progress = 0.0

    class Progress(tqdm):
        def update(self, n=1):
            nonlocal progress
            updated = super().update(n)
            if self.total:
                value = min(0.99, self.n / self.total)
                if value > progress:
                    progress = value
                    emit('progress', stage='model', value=value)
            return updated

    # Keep interrupted downloads resumable and publish only complete models.
    target = path if path.is_dir() else staging
    target.mkdir(exist_ok=True)
    patterns = ['*.json', 'openvino_*.xml', 'openvino_*.bin', 'merges.txt']
    try:
        snapshot_download(model_repo(language), local_dir=target, allow_patterns=patterns, tqdm_class=Progress, token=False)
    except Exception as error:
        raise Failure('no-network' if is_network_error(error) else 'download-failed') from None
    if not model_available(target):
        raise Failure('download-failed')
    if language == DEFAULT_LANGUAGE:
        cpu_fallback().unlink(missing_ok=True)
    if target == staging:
        staging.replace(path)


class Capture:
    def __init__(self, loop, stop, no_mic, session_id, on_level=None):
        self._loop = loop
        self._stop = stop
        self._no_mic = no_mic
        self._id = session_id
        self._on_level = on_level
        self._pcm = bytearray()
        self._lock = threading.Lock()
        self._listening = False
        self._pipeline = None
        self._meter = self._limit = self._timeout = None

        import gi
        gi.require_version('Gst', '1.0')
        from gi.repository import Gst

        self._gst = Gst
        Gst.init(None)
        self._pipeline = Gst.parse_launch(
            'pipewiresrc name=mic on-disconnect=error ! audioconvert ! audioresample ! '
            f'audio/x-raw,format=S16LE,rate={SAMPLE_RATE},channels=1 ! '
            'appsink name=sink emit-signals=true sync=false')
        try:
            properties = Gst.Structure.new_empty('props')
            properties.set_value('application.name', 'Dictation')
            properties.set_value('application.id', 'andromeda-dictation')
            self._pipeline.get_by_name('mic').set_property('stream-properties', properties)
            self._sink = self._pipeline.get_by_name('sink')
            self._sample_handler = self._sink.connect('new-sample', self._on_sample)
            self._pipeline.get_bus().set_sync_handler(self._on_bus)
            if self._pipeline.set_state(Gst.State.PLAYING) == Gst.StateChangeReturn.FAILURE:
                raise Failure('no-mic')
            self._meter = loop.call_later(LEVEL_INTERVAL, self._emit_level)
            self._limit = loop.call_later(CAPTURE_SECONDS, stop, session_id)
            self._timeout = loop.call_later(MIC_TIMEOUT, no_mic, self)
        except Exception:
            self.close()
            raise

    def _on_bus(self, _bus, message):
        gst = self._gst
        if message.type in (gst.MessageType.ERROR, gst.MessageType.EOS):
            self._loop.call_soon_threadsafe(self._no_mic, self)
        return gst.BusSyncReply.DROP

    def _on_sample(self, sink):
        sample = sink.emit('pull-sample')
        if sample is None:
            return self._gst.FlowReturn.ERROR
        buffer = sample.get_buffer()
        with self._lock:
            size = min(buffer.get_size(), CAPTURE_BYTES - len(self._pcm)) & ~1
            if size:
                self._pcm.extend(buffer.extract_dup(0, size))
        return self._gst.FlowReturn.OK

    def _emit_level(self):
        with self._lock:
            recent = self._pcm[-round(SAMPLE_RATE * LEVEL_INTERVAL) * 2:]
            size = len(self._pcm)
        if recent:
            if not self._listening:
                self._listening = True
                self._timeout.cancel()
                emit('listening', id=self._id)
            rms = pcm_rms(recent)
            dbfs = 20 * math.log10(rms) if rms else ENERGY_FLOOR_DBFS
            emit('level', id=self._id, value=min(1.0, max(0.0, 1 - dbfs / ENERGY_FLOOR_DBFS)))
            if self._on_level is not None:
                self._on_level(dbfs, round(size * 1000 / (2 * SAMPLE_RATE)))
        self._meter = self._loop.call_later(LEVEL_INTERVAL, self._emit_level)

    def snapshot(self):
        with self._lock:
            return bytes(self._pcm)

    def close(self):
        for handle in (self._meter, self._limit, self._timeout):
            if handle is not None:
                handle.cancel()
        if self._pipeline is not None:
            self._pipeline.set_state(self._gst.State.NULL)
            self._pipeline.get_bus().set_sync_handler(None)
            if hasattr(self, '_sample_handler'):
                self._sink.disconnect(self._sample_handler)
                self._sink = None
            self._pipeline = None
        with self._lock:
            pcm = bytes(self._pcm)
            self._pcm.clear()
        return pcm


async def read_worker(process):
    line = await process.stdout.readline()
    if not line:
        raise EOFError
    return json.loads(line)


def terminate(process):
    if process is not None and process.returncode is None:
        with suppress(ProcessLookupError):
            process.terminate()


def install_group_running(pgid):
    try:
        os.killpg(pgid, 0)
    except ProcessLookupError:
        return False
    # A dead descendant may still be waiting for its new parent to reap it.
    group = str(pgid).encode()
    with os.scandir('/proc') as processes:
        for process in processes:
            if not process.name.isdecimal():
                continue
            with suppress(OSError):
                status = (Path(process.path) / 'stat').read_bytes()
                fields = status.rpartition(b') ')[2].split(maxsplit=3)
                if len(fields) > 2 and fields[2] == group and fields[0] not in (b'Z', b'X'):
                    return True
    return False


async def finish_install_command(process):
    try:
        os.killpg(process.pid, signal.SIGTERM)
    except ProcessLookupError:
        pass
    else:
        loop = asyncio.get_running_loop()
        deadline = loop.time() + INSTALL_TERM_TIMEOUT
        while install_group_running(process.pid):
            if loop.time() >= deadline:
                with suppress(ProcessLookupError):
                    os.killpg(process.pid, signal.SIGKILL)
                break
            await asyncio.sleep(0.05)
        while install_group_running(process.pid):
            await asyncio.sleep(0.05)
    await process.communicate()


class LiveSpeech:
    def __init__(self, helper, session_id, words, finish):
        self.helper = helper
        self.session_id = session_id
        self.words = words
        self.finish = finish
        self.end = SpeechEnd()
        self.next_at = helper.loop.time() + 0.7
        self.timer = self.task = self.result = self.pcm = None
        self.text = ''
        self.active = True
        self.ready = self.decoding = self.failed = self.slow = self.sent = self.ended = self.empty = False

    def level(self, dbfs, position):
        if position > self.end.now:
            self.end.level(dbfs, position)
            self.check()

    def check(self):
        self._cancel_timer()
        if not self.active or self.sent:
            return
        levels_only = self.failed or not self.words
        if self.finish and self.end.done(levels_only):
            self.ended = True
            self.empty = self.end.loud < (1 if levels_only else 3)
            self.send_done()
            return
        if not self.ready or levels_only or self.task is not None or self.end.loud < 3:
            return
        quiet = self.end.now - self.end.last_loud >= 300 and self.end.covered < self.end.last_loud + 250
        if quiet or (not self.slow and self.helper.loop.time() >= self.next_at):
            self.task = self.helper._task(self._decode())
        elif not self.slow:
            self.timer = self.helper.loop.call_at(self.next_at, self.check)

    async def _decode(self):
        try:
            async with self.helper.frame_lock:
                # A previous recording's canceled frame may have held the lock.
                if not self.active or self.sent:
                    return
                pcm = self.helper.capture.snapshot()
                started = self.helper.loop.time()
                engine = self.helper.engine
                self.decoding = True
                try:
                    result = await self.helper._frame(pcm)
                except (EOFError, OSError):
                    if engine is self.helper.engine:
                        self.helper._drop_engine()
                    raise
                ended = self.helper.loop.time()
            duration = ended - started
            self.next_at = max(started + 0.7, ended + duration)
            self.slow |= duration > 1.5
            if self.helper.live is not self:
                return
            self.result = result
            text = result['text']
            self.end.decoded(text, audio_ms(pcm), result['raw'])
            if self.active and text and text != self.text:
                self.text = text
                emit('words', id=self.session_id, text=text)
        except Exception:
            self.result = None
            self.failed = True
        finally:
            self.decoding = False
            self.task = None
            self.check()

    def send_done(self):
        if not self.sent:
            self.sent = True
            emit('done', id=self.session_id)

    def _cancel_timer(self):
        if self.timer is not None:
            self.timer.cancel()
            self.timer = None

    def stop(self):
        self.active = False
        self._cancel_timer()
        if self.task is not None and not self.decoding:
            self.task.cancel()
            self.task = None


class Rambler:
    def __init__(self, language=DEFAULT_LANGUAGE, prepare_turbo=False):
        self.language = language
        self.prepare_turbo = prepare_turbo and language == DEFAULT_LANGUAGE
        self.detect = False
        self.loop = asyncio.get_running_loop()
        self.children = set()
        self.tasks = set()
        self.capture = None
        self.session = None
        self.session_id = None
        self.release = None
        self.live = None
        self.transcribing = False
        self.engine = None
        self.connection = None
        self.loading = None
        self.session_connection = None
        self.session_started_load = False
        # A status request waiting on the worker keeps a canceled tap from ending it.
        self.status_waiters = 0
        # Hold through the reply even when a live recording has been canceled.
        self.frame_lock = asyncio.Lock()
        self.idle = None
        self.prepare_task = None
        self.stage = 'engine'
        self.progress = 0.0

    def _task(self, operation):
        task = self.loop.create_task(operation)
        self.tasks.add(task)

        def done(task):
            self.tasks.discard(task)
            if not task.cancelled():
                task.exception()

        task.add_done_callback(done)
        return task

    async def _spawn(self, command, **options):
        process = await asyncio.create_subprocess_exec(*command, stdout=asyncio.subprocess.PIPE, **options)
        self.children.add(process)

        async def reap():
            await process.wait()
            self.children.discard(process)

        self.loop.create_task(reap())
        return process

    async def _worker(self, role, turbo=False, **options):
        if role == 'speech':
            turbo = self.prepare_turbo or self.detect
        command = [str(venv_python()), '-E', '-s', '-B', str(Path(__file__).resolve()),
                   *(['--prepare-turbo'] if turbo else []), '--language', self.language, '--worker', role]
        # OpenBLAS reserves memory for every CPU thread. With many threads that alone passes the worker's limit.
        options.setdefault('env', os.environ | {'OPENBLAS_NUM_THREADS': '1'})
        return await self._spawn(command, **options)

    async def _connect(self):
        try:
            # The child keeps this lock through exit, including after the Shell closes its port.
            data_root().mkdir(parents=True, exist_ok=True)
            with os.fdopen(os.open(worker_lock(), os.O_CREAT | os.O_RDONLY, 0o600), 'rb') as lock:
                fd = lock.fileno()
                await acquire_lock(fd, fcntl.LOCK_SH)
                self.engine = await self._worker('speech', stdin=asyncio.subprocess.PIPE, pass_fds=(fd,))
            info = await read_worker(self.engine)
        except (OSError, EOFError):
            # No venv yet means "not set up", not a failed start.
            raise Failure('engine-start-failed' if venv_python().exists() else 'no-engine') from None
        if info['event'] == 'error':
            raise Failure(info['code'])
        return info

    async def _engine_info(self):
        # The load task handles the worker exit and can replace the connection itself.
        loading = self.loading is not None and not self.loading.done()
        if self.engine is not None and self.engine.returncode is not None and not loading:
            self._drop_engine()
        if self.connection is None:
            self.connection = self._task(self._connect())
            if asyncio.current_task() is self.session:
                self.session_connection = self.connection
        connection = self.connection
        discarded = False
        try:
            return await asyncio.shield(connection)
        except asyncio.CancelledError:
            # Dropping the engine during a CPU retry cancels this connection too.
            discarded = connection is not self.connection
            raise
        except Exception:
            if connection is self.connection:
                self._disconnect_engine()
            raise
        finally:
            if not discarded and self.session is None and self.idle is None:
                self._schedule_idle()

    def _drop_engine(self):
        if self.idle is not None:
            self.idle.cancel()
            self.idle = None
        if self.loading is not None and not self.loading.done():
            self.loading.cancel()
        self.loading = None
        self._disconnect_engine()

    def _disconnect_engine(self):
        if self.connection is not None and not self.connection.done():
            self.connection.cancel()
        if self.engine is not None:
            terminate(self.engine)
            prune_cache(cache_root())
        self.engine = self.connection = None

    def _schedule_idle(self):
        if self.idle is not None:
            self.idle.cancel()
        self.idle = self.loop.call_later(idle_seconds(self._model_language()), self._drop_engine)

    def _model_language(self):
        return 'auto' if self.detect else self.language

    def _models(self):
        return (self.language, 'auto') if self.prepare_turbo else (self.language,)

    def _check_prepare(self, **fields):
        if self.prepare_task is not None and not self.prepare_task.done():
            emit('error', code='downloading', stage=self.stage, progress=self.progress, **fields)
            return True
        return False

    async def _status(self):
        self.status_waiters += 1
        try:
            with ExitStack() as locks:
                paths = [model_path(language) for language in self._models()]
                for path in paths:
                    locks.enter_context(shared_download_lock(path))
                info = await self._engine_info()
                if not all(model_available(path) for path in paths):
                    raise Failure('no-model')
                emit(**info)
        except Failure as error:
            emit_failure(error)
        except Exception:
            emit('error', code='engine-install-failed')
        finally:
            self.status_waiters -= 1

    def status(self):
        if not self._check_prepare():
            self._task(self._status())

    def _prepare_progress(self, lock, stage, value):
        self.stage, self.progress = stage, value
        os.pwrite(lock, bytes([STAGES.index(stage), round(value * 100)]), 0)
        emit('progress', stage=stage, value=value)

    async def _run_install_command(self, command, locks, **options):
        spawn = self.loop.create_task(self._spawn(
            command, stdin=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.STDOUT,
            start_new_session=True, pass_fds=locks, **options))
        process = None
        try:
            process = await asyncio.shield(spawn)
            stdout, _ = await process.communicate()
            return process.returncode, stdout
        finally:
            # Cancellation can arrive after the fork but before _spawn returns.
            if process is None:
                with suppress(OSError):
                    process = await spawn
            if process is not None:
                await finish_install_command(process)

    async def _engine_available(self, locks):
        if not venv_python().is_file():
            return False
        try:
            code, _ = await self._run_install_command(
                [str(venv_python()), '-I', '-B', '-c', 'import openvino_genai, huggingface_hub'], locks)
        except OSError:
            return False
        return code == 0

    async def _install_engine(self, lock, engine_fd):
        locks = (lock, engine_fd)
        venv = venv_python().parents[1]
        fingerprint = venv / '.requirements.sha256'
        requirements_hash = hashlib.sha256(REQUIREMENTS.read_bytes()).hexdigest().encode('ascii')
        installed_hash = None
        with suppress(OSError):
            installed_hash = fingerprint.read_bytes()
        if installed_hash in (requirements_hash, PREVIOUS_REQUIREMENTS) and await self._engine_available(locks):
            return
        self._drop_engine()
        if venv.is_symlink() or not venv.is_dir():
            venv.unlink(missing_ok=True)
        else:
            shutil.rmtree(venv)
        venv.mkdir()
        installed = False
        try:
            python = os.environ.get('ANDROMEDA_RAMBLER_VENV_PYTHON') or 'python3'
            code, _ = await self._run_install_command([python, '-m', 'venv', '--without-pip', str(venv)], locks)
            if code:
                raise Failure('engine-install-failed')
            self._prepare_progress(lock, 'engine', 0.25)
            # /tmp is RAM, and pip leaves its downloads there when it is killed.
            downloads = venv / 'tmp'
            downloads.mkdir()
            pip = await pip_argv(venv_python(), downloads)
            code, output = await self._run_install_command(
                [*pip, 'install', '--require-hashes', '--no-deps',
                 '--only-binary=:all:', '--disable-pip-version-check', '-r', str(REQUIREMENTS)], locks,
                env=os.environ | {'PIP_NO_CACHE_DIR': '1', 'TMPDIR': str(downloads)})
            if code:
                network_error = PIP_NETWORK_ERROR.search(output)
                raise Failure('no-network' if network_error else 'engine-install-failed')
            if not await self._engine_available(locks):
                raise Failure('engine-install-failed')
            shutil.rmtree(downloads)
            fingerprint.write_bytes(requirements_hash)
            installed = True
        except PipDownloadError as error:
            raise Failure(str(error)) from None
        finally:
            if not installed:
                shutil.rmtree(venv)

    async def _prepare_model(self, lock, engine_fd, path):
        self._prepare_progress(lock, 'model', 0.0)
        if not model_available(path):
            optional = path != model_path(self.language)
            if not optional:
                self._drop_engine()
            process = await self._worker('model', turbo=optional,
                                         stdin=asyncio.subprocess.DEVNULL, pass_fds=(lock, engine_fd))
            try:
                while line := await process.stdout.readline():
                    event = json.loads(line)
                    if event['event'] == 'error':
                        raise Failure(event['code'])
                    self._prepare_progress(lock, 'model', event['value'])
                if await process.wait() or not model_available(path):
                    raise Failure('download-failed')
            finally:
                terminate(process)
                await process.communicate()

    async def _prepare(self):
        try:
            # Release English before waiting for turbo. Always take the model lock before the engine lock.
            for language in self._models():
                path = model_path(language)
                path.parent.mkdir(parents=True, exist_ok=True)
                with (os.fdopen(os.open(download_lock(path), os.O_CREAT | os.O_RDWR, 0o600), 'rb+') as lock,
                      os.fdopen(os.open(engine_lock(), os.O_CREAT | os.O_RDWR, 0o600), 'rb+') as shared_engine):
                    fd = lock.fileno()
                    engine_fd = shared_engine.fileno()
                    await acquire_lock(fd)
                    if language == self.language:
                        self._prepare_progress(fd, 'engine', 0.0)
                    await acquire_lock(engine_fd)
                    if language == self.language:
                        await self._install_engine(fd, engine_fd)
                        self._prepare_progress(fd, 'engine', 1.0)
                    await self._prepare_model(fd, engine_fd, path)
                    self._prepare_progress(fd, 'model', 1.0)
            await self._status()
        except Failure as error:
            emit_failure(error)
        except Exception:
            if self.stage == 'engine':
                emit('error', code='engine-install-failed')
            else:
                emit('error', code='download-failed')

    def prepare(self):
        if not self._check_prepare():
            self.stage = 'engine'
            self.progress = 0.0
            self.prepare_task = self._task(self._prepare())

    async def _frame(self, pcm):
        for retry in (False, True):
            process = self.engine
            # The pipe can close before drain sees a load announcement already on stdout.
            with suppress(ConnectionError):
                process.stdin.write(FRAME_SIZE.pack(len(pcm) | (DETECT_FRAME if self.detect else 0)))
                process.stdin.write(pcm)
                await process.stdin.drain()
            device = None
            try:
                while (reply := await read_worker(process))['event'] == 'loading':
                    device = reply['device']
            except EOFError:
                if pcm:
                    raise
                self._disconnect_engine()
                if retry or self._model_language() != DEFAULT_LANGUAGE or device != 'NPU':
                    raise Failure('model-load-failed') from None
                cpu_fallback().touch()
                await self._engine_info()
                continue
            if reply['event'] == 'error':
                raise Failure(reply['code'], stage=reply.get('stage'), progress=reply.get('progress'))
            return reply

    async def _load(self):
        # Keep setup out between the crashed worker releasing its lock and the CPU retry.
        async with self.frame_lock:
            with shared_download_lock(model_path(self._model_language())):
                return await self._frame(b'')

    def _loading(self):
        if self.loading is None or (self.loading.done() and
                                    (self.loading.cancelled() or self.loading.exception() is not None)):
            self.loading = self._task(self._load())
            self.session_started_load = True
        return self.loading

    async def _final_frame(self, pcm):
        async with self.frame_lock:
            self.transcribing = True
            return await self._frame(pcm)

    async def _dictate(self, release, session_id, resources, live):
        try:
            info = await self._engine_info()
            loading = self._loading()
            # Fail promptly during a hold, but let a silent release finish while the model warms.
            done, _ = await asyncio.wait((loading, release), return_when=asyncio.FIRST_COMPLETED)
            if loading in done:
                loading.result()
                if live is not None and live.active:
                    live.ready = True
                    live.check()
            pcm = await release
            if live is not None and live.task is not None:
                await asyncio.shield(live.task)
            # Someone who sends by hand may have just said a soft last word, so only a quiet end can reuse a live decode.
            if live is not None and live.ended and live.result is not None and live.end.covers_tail(audio_ms(pcm)):
                emit(**dict(live.result, audio_ms=audio_ms(pcm)), id=session_id)
            elif (live is None or not live.empty) and passes_audio_gate(pcm):
                if self.loading is None:
                    await self._engine_info()
                    loading = self._loading()
                await asyncio.shield(loading)
                result = await self._final_frame(pcm)
                emit(**result, id=session_id)
            else:
                device = loading.result()['device'] if loading.done() else info['device']
                emit('result', raw='', text='', audio_ms=audio_ms(pcm), engine_ms=0, device=device, id=session_id)
        except asyncio.CancelledError:
            if self.release is release:
                self._close_capture()
                emit('error', code='model-load-failed', id=session_id)
            raise
        except Failure as error:
            self._close_capture()
            emit_failure(error, id=session_id)
        except Exception:
            self._close_capture()
            self._drop_engine()
            emit('error', code='transcription-failed', id=session_id)
        finally:
            resources.close()
            if live is not None:
                live.stop()
            if self.release is release:
                self.session = self.session_id = self.release = None
                self.session_connection = None
                self.live = None
                self.transcribing = False
                self._schedule_idle()

    def start(self, session_id, words=False, finish=False, detect=False):
        # English can record while turbo downloads. Detection must wait for turbo.
        if self.session is not None or (self.stage == 'engine' and self._check_prepare(id=session_id)):
            return
        path = model_path('auto' if detect else self.language)
        release = self.loop.create_future()
        live = LiveSpeech(self, session_id, words, finish) if words or finish else None
        with ExitStack() as resources:
            try:
                resources.enter_context(shared_download_lock(path))
                if not model_available(path):
                    # On first setup the English download can still be ahead of turbo.
                    if detect and self._check_prepare(id=session_id):
                        return
                    raise Failure('no-model')
                try:
                    if live is None:
                        self.capture = Capture(self.loop, self.stop, self._no_mic, session_id)
                    else:
                        self.capture = Capture(self.loop, self._limit_live, self._no_mic, session_id, live.level)
                except Exception:
                    raise Failure('no-mic') from None
            except Failure as error:
                emit_failure(error, id=session_id)
                return
            except OSError:
                emit('error', code='transcription-failed', id=session_id)
                return
            resources = resources.pop_all()
        if self.idle is not None:
            self.idle.cancel()
            self.idle = None
        if path != model_path(self._model_language()):
            self.loading = None
        self.detect = detect
        self.session_id = session_id
        self.release = release
        self.live = live
        self.session_started_load = False
        self.session = self._task(self._dictate(release, session_id, resources, live))
        # A task cancelled before its first turn never enters _dictate's finally.
        self.session.add_done_callback(lambda _task: resources.close())

    def stop(self, session_id):
        if self.session_id == session_id and self.release is not None and not self.release.done():
            live = self.live
            if live is not None:
                live.stop()
            pcm = live.pcm if live is not None and live.pcm is not None else self._close_capture()
            self.release.set_result(pcm)

    def _limit_live(self, session_id):
        if self.session_id == session_id:
            live = self.live
            live.stop()
            live.pcm = self._close_capture()
            if live.finish:
                live.send_done()

    def _close_capture(self):
        capture, self.capture = self.capture, None
        return capture.close() if capture is not None else b''

    def _no_mic(self, capture):
        if capture is self.capture:
            session_id = self.session_id
            self.cancel(session_id)
            emit('error', code='no-mic', id=session_id)

    def cancel(self, session_id):
        if self.session is not None and self.session_id == session_id:
            connection = self.session_connection
            cancel_connection = connection is not None and connection is self.connection and not connection.done()
            cancel_loading = self.session_started_load and self.loading is not None and not self.loading.done()
            cancel_warmup = (cancel_connection or cancel_loading) and self.status_waiters == 0
            if self.live is not None:
                self.live.stop()
                self.live = None
            self.session.cancel()
            self.session = self.session_id = self.release = None
            self.session_connection = None
            self._close_capture()
            if self.transcribing or cancel_warmup:
                self._drop_engine()
            self.transcribing = False
            if not cancel_warmup:
                self._schedule_idle()

    async def close(self):
        self.cancel(self.session_id)
        self._drop_engine()
        tasks = list(self.tasks)
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        children = list(self.children)
        for process in children:
            terminate(process)
        await asyncio.gather(*(process.wait() for process in children))


class FakeRambler:
    def __init__(self, text, language=DEFAULT_LANGUAGE):
        self.text = text
        self.language = language
        self.loop = asyncio.get_running_loop()
        self.session_id = None
        self.started = 0
        self.meter = self.limit = self.result = self.live = None

    def _level(self, remaining):
        emit('level', id=self.session_id, value=0.4)
        if remaining > 1:
            self.meter = self.loop.call_later(LEVEL_INTERVAL, self._level, remaining - 1)

    def start(self, session_id, words=False, finish=False, detect=False):
        if self.session_id is not None:
            return
        self.session_id = session_id
        self.started = self.loop.time()
        emit('listening', id=session_id)
        self._level(3)
        self.limit = self.loop.call_later(CAPTURE_SECONDS, self.stop, session_id)
        tokens = self.text.split() if words else []
        self._words(tokens, 0, '', finish)

    def _words(self, tokens, count, previous, finish):
        if count:
            text = clean(' '.join(tokens[:count]), self.language)
            if text and text != previous:
                emit('words', id=self.session_id, text=text)
                previous = text
        if count < len(tokens):
            self.live = self.loop.call_later(0.1, self._words, tokens, count + 1, previous, finish)
        elif finish:
            session_id = self.session_id
            self.live = self.loop.call_later(0.3, lambda: emit('done', id=session_id))

    def stop(self, session_id):
        if self.session_id != session_id or self.result is not None:
            return
        self.cancel(session_id)
        self.session_id = session_id
        duration = round((self.loop.time() - self.started) * 1000)
        self.result = self.loop.call_later(0.3, self._result, session_id, duration)

    def _result(self, session_id, duration):
        self.cancel(session_id)
        emit('result', id=session_id, raw=self.text, text=clean(self.text, self.language), audio_ms=duration,
             engine_ms=300, device='CPU')

    def cancel(self, session_id):
        if self.session_id != session_id:
            return
        for handle in (self.meter, self.limit, self.result, self.live):
            if handle is not None:
                handle.cancel()
        self.meter = self.limit = self.result = self.live = None
        self.session_id = None

    def status(self):
        emit('ready', engine='fake', device='CPU')

    def prepare(self):
        for stage in STAGES:
            emit('progress', stage=stage, value=1.0)
        self.status()

    async def close(self):
        self.cancel(self.session_id)


def dispatch(helper, line):
    try:
        request = json.loads(line.decode('utf-8'))
        if not isinstance(request, dict) or request.get('cmd') not in COMMANDS:
            raise ValueError
        cmd = request['cmd']
        options = {}
        if cmd in CAPTURE_COMMANDS:
            keys = {'cmd', 'id'}
            if cmd == 'start':
                options = {key: request[key] for key in ('words', 'finish', 'detect') if key in request}
                if any(type(value) is not bool for value in options.values()):
                    raise ValueError
                keys.update(options)
            if request.keys() != keys or type(request['id']) is not int or request['id'] < 1:
                raise ValueError
            args = (request['id'],)
        else:
            if request.keys() != {'cmd'}:
                raise ValueError
            args = ()
    except (ValueError, RecursionError):
        emit('error', code='bad-request')
        return
    getattr(helper, cmd.replace('-', '_'))(*args, **options)


async def serve(language=DEFAULT_LANGUAGE, prepare_turbo=False):
    loop = asyncio.get_running_loop()
    done = loop.create_future()
    fake = os.environ.get('ANDROMEDA_RAMBLER_FAKE')
    if fake is None:
        prune_cache(cache_root())
    helper = Rambler(language, prepare_turbo) if fake is None else FakeRambler(fake, language)
    fd = sys.stdin.fileno()
    pending = bytearray()

    def quit_helper():
        if not done.done():
            done.set_result(None)

    def read_input():
        try:
            chunk = os.read(fd, 65536)
        except OSError:
            quit_helper()
            return
        if not chunk:
            if pending:
                dispatch(helper, pending)
            quit_helper()
            loop.remove_reader(fd)
            return
        pending.extend(chunk)
        lines = pending.split(b'\n')
        pending[:] = lines.pop()
        for line in lines:
            dispatch(helper, line)

    for sig in (signal.SIGTERM, signal.SIGINT):
        loop.add_signal_handler(sig, quit_helper)
    try:
        try:
            loop.add_reader(fd, read_input)
        except PermissionError:
            # epoll cannot watch a redirected regular file or /dev/null.
            while not done.done():
                read_input()
                await asyncio.sleep(0)
        await done
    finally:
        loop.remove_reader(fd)
        await helper.close()


def worker_main(role, language=DEFAULT_LANGUAGE, prepare_turbo=False):
    # Keep native diagnostics or exceptions out of both protocol streams.
    protocol = os.fdopen(os.dup(sys.stdout.fileno()), 'w', encoding='utf-8')
    with open(os.devnull, 'w') as sink:
        os.dup2(sink.fileno(), sys.stdout.fileno())
        os.dup2(sink.fileno(), sys.stderr.fileno())

    def reply(event, **fields):
        print(json.dumps(dict(event=event, **fields), allow_nan=False), file=protocol, flush=True)

    global emit
    emit = reply
    try:
        if role == 'speech':
            limit = (2600 if prepare_turbo or language != DEFAULT_LANGUAGE else 1200) * 1024 ** 2
            resource.setrlimit(resource.RLIMIT_DATA, (limit, limit))
            speech_worker(language)
        else:
            download_model('auto' if prepare_turbo else language)
    except Failure as error:
        emit_failure(error)
    except Exception:
        emit('error', code='engine-start-failed' if role == 'speech' else 'download-failed')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--language', choices=LANGUAGES, default=DEFAULT_LANGUAGE)
    parser.add_argument('--prepare-turbo', action='store_true', help=argparse.SUPPRESS)
    parser.add_argument('--worker', choices=('speech', 'model'), help=argparse.SUPPRESS)
    parser.add_argument('--remove-model', action='store_true')
    args = parser.parse_args()
    if args.remove_model:
        try:
            asyncio.run(remove_model())
        except OSError as error:
            sys.exit(f'Could not remove the speech model: {error.strerror}')
    elif args.worker:
        worker_main(args.worker, args.language, args.prepare_turbo)
    else:
        asyncio.run(serve(args.language, args.prepare_turbo))


if __name__ == '__main__':
    main()
