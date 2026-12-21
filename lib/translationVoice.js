// Spec 155 E. The drawer and Settings use the same storage and helper protocol.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {io} from './appColors.js';
import {enumerate} from './desktopStore.js';

const SUPERTONIC = new Set('ar cs da nl en fi fr de el hi hu id it ja ko pl pt ro ru es sv tr uk vi'.split(' '));
const PACK_SIZES = new Map([['supertonic', 129], ['kokoro', 147]]);

export const VOICES_TITLE = 'Translation voices';
export const VOICE_ERRORS = {
    'no-network': "Couldn't download the voice. Check your connection and try again.",
    'download-failed': "Couldn't download the voice. Check your connection and try again.",
    'no-space': "There isn't enough free space for the voice.",
    busy: 'Another download is running. Try again in a moment.',
    'voice-failed': "Couldn't play the translation.",
};

export function voicePack(code) {
    if (code === 'zh-CN' || code === 'zh-TW')
        return 'kokoro';
    return SUPERTONIC.has(code) ? 'supertonic' : null;
}

export function voiceDownloadSize(pack, hasEngine, hasPack) {
    return (hasEngine ? 0 : 17) + (hasPack ? 0 : PACK_SIZES.get(pack));
}

export function voiceDownloadMessage(target, size) {
    const language = voicePack(target.code) === 'kokoro' ? 'Chinese' : target.name;
    return `Listening needs a voice for ${language}, about ${size} MB. It stays on this computer.`;
}

export function voiceProgressMessage(value) {
    const percent = Math.round(Math.max(0, Math.min(1, value)) * 100);
    return `Downloading the voice… ${percent}%`;
}

export function voiceDirectory() {
    return Gio.File.new_for_path(GLib.build_filenamev([GLib.get_user_data_dir(), 'andromeda', 'voices']));
}

function hasDirectory(root, name) {
    return root.get_child(name).query_file_type(Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null) === Gio.FileType.DIRECTORY;
}

export function hasVoicePacks(root = voiceDirectory()) {
    return [...PACK_SIZES.keys()].some(pack => hasDirectory(root, pack));
}

export async function voiceDiskSize(root, cancellable) {
    if (!hasVoicePacks(root))
        return null;
    const directories = ['engine', ...PACK_SIZES.keys()].filter(name => hasDirectory(root, name))
        .map(name => root.get_child(name));
    let size = 0;
    while (directories.length) {
        const directory = directories.pop();
        const entries = await enumerate(directory, 'standard::name,standard::type,standard::size', cancellable);
        for (const entry of entries) {
            if (entry.get_file_type() === Gio.FileType.DIRECTORY)
                directories.push(directory.get_child(entry.get_name()));
            else
                size += entry.get_size();
        }
    }
    return Math.round(size / 1_000_000);
}

function voiceCommand(path, ...args) {
    return ['python3', '-I', '-B', `${path}/andromeda-voice.py`, ...args];
}

export async function removeVoices(path) {
    const child = Gio.Subprocess.new(voiceCommand(path, 'remove'), Gio.SubprocessFlags.STDOUT_PIPE |
        Gio.SubprocessFlags.STDERR_SILENCE);
    const [, stdout] = await io(child, 'communicate_utf8_async', 'communicate_utf8_finish', null, null);
    return JSON.parse(stdout).code;
}

export class TranslationVoice {
    constructor(path, directory = voiceDirectory()) {
        this._path = path;
        this._directory = directory;
        this._jobs = {prepare: null, speak: null};
        this._exiting = {prepare: Promise.resolve(), speak: Promise.resolve()};
        this._listeners = new Set();
        this._nextId = 0;
    }

    installed(pack) {
        return hasDirectory(this._directory, 'engine') && hasDirectory(this._directory, pack);
    }

    downloadSize(pack, missing) {
        return voiceDownloadSize(pack, missing !== 'engine' && hasDirectory(this._directory, 'engine'),
            missing !== 'pack' && hasDirectory(this._directory, pack));
    }

    watch(listener) {
        this._listeners.add(listener);
        return () => this._listeners.delete(listener);
    }

    progress(pack) {
        const job = this._jobs.prepare;
        return job?.pack === pack ? job.progress : null;
    }

    prepare(pack, owner) {
        if (this._jobs.prepare)
            return false;
        this._start('prepare', {pack, owner, progress: 0});
        return true;
    }

    cancelDownload(pack) {
        if (this._jobs.prepare?.pack === pack)
            this._stop('prepare');
    }

    speak(pack, text, lang, onEvent) {
        let job = this._jobs.speak;
        if (job && job.pack !== pack) {
            this.stopSpeaking();
            job = null;
        }
        job ??= this._start('speak', {pack});
        job.onEvent = onEvent;
        job.request = {id: ++this._nextId, text, lang};
        if (job.process)
            this._write(job);
    }

    stopSpeaking() {
        this._stop('speak');
    }

    cancelSearch() {
        this.stopSpeaking();
        if (this._jobs.prepare)
            this._jobs.prepare.owner = null;
    }

    destroy() {
        this._listeners.clear();
        this.stopSpeaking();
        this._stop('prepare');
    }

    _argv(command, pack) {
        return voiceCommand(this._path, command, pack);
    }

    _start(command, fields) {
        const job = {command, ...fields, process: null, cancellable: new Gio.Cancellable()};
        this._jobs[command] = job;
        this._exiting[command] = this._exiting[command].then(() => this._run(job));
        return job;
    }

    async _run(job) {
        if (job.cancellable.is_cancelled())
            return;
        const {command, pack} = job;
        try {
            const stdin = command === 'speak' ? Gio.SubprocessFlags.STDIN_PIPE : Gio.SubprocessFlags.NONE;
            const process = job.process = Gio.Subprocess.new(this._argv(command, pack), stdin |
                Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
            const input = new Gio.DataInputStream({base_stream: process.get_stdout_pipe()});
            if (job.request)
                this._write(job);
            while (this._jobs[command] === job) {
                const [line] = await io(input, 'read_line_async', 'read_line_finish_utf8',
                    GLib.PRIORITY_DEFAULT, job.cancellable);
                if (line === null || this._jobs[command] !== job)
                    break;
                this._event(job, JSON.parse(line));
            }
        } catch {
            // Protocol errors may contain private text.
            this._fail(job);
        } finally {
            if (job.process)
                await io(job.process, 'wait_async', 'wait_finish', null).catch(() => {});
            this._fail(job);
        }
    }

    async _write(job) {
        try {
            const bytes = new TextEncoder().encode(`${JSON.stringify(job.request)}\n`);
            await io(job.process.get_stdin_pipe(), 'write_all_async', 'write_all_finish',
                bytes, GLib.PRIORITY_DEFAULT, job.cancellable);
        } catch {
            this._fail(job);
        }
    }

    _event(job, event) {
        if (job.command === 'prepare') {
            if (event.event === 'progress' && Number.isFinite(event.value))
                job.progress = event.value;
            else if (event.event === 'ready' || event.event === 'error')
                this._jobs.prepare = null;
            else
                return;
            for (const listener of this._listeners)
                listener(job.pack, job.owner, event);
        } else if (event.code === 'not-installed') {
            this._jobs.speak = null;
            job.onEvent(event);
        } else if (event.id === job.request.id) {
            const onEvent = job.onEvent;
            if (event.event === 'done' || event.event === 'error')
                job.onEvent = null;
            onEvent?.(event);
        }
    }

    _fail(job) {
        if (this._jobs[job.command] !== job)
            return;
        this._stop(job.command);
        if (job.command === 'speak') {
            job.onEvent?.({event: 'error', code: 'voice-failed'});
        } else {
            for (const listener of this._listeners)
                listener(job.pack, job.owner, {event: 'error', code: 'download-failed'});
        }
    }

    _stop(command) {
        const job = this._jobs[command];
        if (!job)
            return;
        this._jobs[command] = null;
        job.cancellable.cancel();
        job.process?.send_signal(15);
    }
}
