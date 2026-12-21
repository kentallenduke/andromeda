import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {scopedCommand} from './helperScope.js';

export const RAMBLER_BUS_NAME = 'org.gnome.Shell';
export const RAMBLER_OBJECT_PATH = '/org/gnome/Shell/Extensions/Andromeda/Dictation';
const STATUS_INTERFACE = `<node>
  <interface name="org.gnome.Shell.Extensions.Andromeda.Dictation">
    <property name="ModelStatus" type="(si)" access="read"/>
    <method name="Retry"/>
  </interface>
</node>`;
export const RamblerStatusProxy = Gio.DBusProxy.makeProxyWrapper(STATUS_INTERFACE);

export function exportRamblerStatus(implementation) {
    const object = Gio.DBusExportedObject.wrapJSObject(STATUS_INTERFACE, implementation);
    object.export(Gio.DBus.session, RAMBLER_OBJECT_PATH);
    return object;
}

export function modelStatus(event) {
    if (event.id !== undefined)
        return null;
    if (event.event === 'ready')
        return ['ready', 0];
    if (event.event === 'progress' || event.code === 'downloading') {
        if (event.stage === 'engine')
            return ['installing', 0];
        const value = event.event === 'progress' ? event.value : event.progress;
        return ['downloading', Number.isFinite(value) ? Math.round(Math.max(0, Math.min(1, value)) * 100) : 0];
    }
    if (['engine-install-failed', 'engine-start-failed', 'download-failed', 'no-network'].includes(event.code))
        return [event.code, 0];
    if (event.code === 'no-model')
        return ['download-failed', 0];
    return null;
}

function io(object, method, finish, ...args) {
    return new Promise((resolve, reject) => object[method](...args, (source, result) => {
        try {
            resolve(source[finish](result));
        } catch (error) {
            reject(error);
        }
    }));
}

export const DICTATION_LANGUAGE_CHOICES = [
    ['en', 'English'], ['de', 'Deutsch'], ['es', 'Español'], ['fr', 'Français'],
    ['it', 'Italiano'], ['nl', 'Nederlands'], ['pt', 'Português'],
    ['ja', '日本語'], ['zh-hans', '简体中文'], ['zh-hant', '繁體中文'],
];
export const DICTATION_LANGUAGES = DICTATION_LANGUAGE_CHOICES.map(([code]) => code);
export const DEFAULT_LANGUAGE_SUBTITLE = 'Languages other than English download a larger model (about 830 MB)';

export function dictationLanguageSubtitle(currentLanguage, languageNames = GLib.get_language_names()) {
    const entry = languageNames.find(name => {
        const base = name.split(/[.@]/, 1)[0];
        return base && base !== 'C' && base !== 'POSIX';
    });
    if (!entry)
        return DEFAULT_LANGUAGE_SUBTITLE;
    const parts = entry.split(/[.@]/, 1)[0].toLowerCase().split(/[_-]/);
    const code = parts[0] === 'zh'
        ? (parts.slice(1).some(part => ['tw', 'hk', 'mo', 'hant'].includes(part)) ? 'zh-hant' : 'zh-hans')
        : parts[0];
    if (code === 'en' || code === currentLanguage)
        return DEFAULT_LANGUAGE_SUBTITLE;
    const match = DICTATION_LANGUAGE_CHOICES.find(([value]) => value === code);
    return match ? `Your system is in ${match[1]}, which needs a larger model (about 830 MB)` : DEFAULT_LANGUAGE_SUBTITLE;
}

export function helperOptions(language = 'en') {
    const selected = language.code ?? language;
    const code = DICTATION_LANGUAGES.includes(selected) ? selected : 'en';
    const turbo = code !== 'en' || language.prepareTurbo;
    return {
        language: code,
        memoryHigh: turbo ? '2200M' : '900M',
        memoryMax: turbo ? '3000M' : '1600M',
        // 30 s after the helper drops its model (TURBO_IDLE_SECONDS / MODEL_IDLE_SECONDS).
        stopSeconds: code !== 'en' || language.usingTurbo ? 90 : 330,
    };
}

export class RamblerHelper {
    constructor(path, onEvent, onFailure, language = 'en', previous = Promise.resolve()) {
        Object.assign(this, {path, onEvent, onFailure, language, _exited: previous});
        this._child = null;
    }

    send(cmd, id, fields) {
        const child = this._child ?? this._spawn();
        if (!child)
            return false;
        if (cmd === 'start' && this.language.prepareTurbo)
            this.language.usingTurbo = fields?.detect === true;
        const bytes = new TextEncoder().encode(`${JSON.stringify({cmd, id, ...fields})}\n`);
        child.writes = child.writes.then(() => {
            if (this._child !== child)
                return;
            return io(child.output, 'write_all_async', 'write_all_finish', bytes,
                GLib.PRIORITY_DEFAULT, child.cancellable);
        }).catch(() => this._failed(child));
        return true;
    }

    _spawn() {
        const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.STDIN_PIPE |
            Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE});
        try {
            const fake = GLib.getenv('ANDROMEDA_RAMBLER_FAKE');
            if (fake !== null)
                launcher.setenv('ANDROMEDA_RAMBLER_FAKE', fake, true);
            const unit = `andromeda-rambler-${GLib.uuid_string_random()}`;
            const {language, memoryHigh, memoryMax} = helperOptions(this.language);
            const command = scopedCommand(['nice', '-n', '10', 'python3', '-u', '-B',
                `${this.path}/andromeda-rambler.py`, '--language', language,
                ...(this.language.prepareTurbo ? ['--prepare-turbo'] : [])], {
                memoryHigh, memoryMax, unit,
            });
            const process = launcher.spawnv(command);
            const child = {process, unit: command[0] === 'systemd-run' ? `${unit}.scope` : null,
                cancellable: new Gio.Cancellable(), writes: this._exited,
                input: new Gio.DataInputStream({base_stream: process.get_stdout_pipe()}),
                output: process.get_stdin_pipe()};
            this._child = child;
            this._read(child);
            return child;
        } catch {
            console.warn('Andromeda Dictation: could not launch the speech helper');
            return null;
        } finally {
            launcher.close();
        }
    }

    async _read(child) {
        try {
            while (this._child === child) {
                const [line] = await io(child.input, 'read_line_async', 'read_line_finish_utf8',
                    GLib.PRIORITY_DEFAULT, child.cancellable);
                if (this._child !== child)
                    return;
                if (line === null)
                    break;
                const event = JSON.parse(line);
                if (typeof event?.event === 'string')
                    this.onEvent(event);
            }
        } catch {
            // Never include a protocol line or an exception that may quote one.
        }
        this._failed(child);
    }

    _failed(child) {
        if (this._child !== child)
            return;
        this.kill();
        console.warn('Andromeda Dictation: speech helper disconnected');
        this.onFailure();
    }

    restart() {
        console.warn('Andromeda Dictation: result timed out; restarting speech helper');
        this.kill();
        return this.send('status');
    }

    kill() {
        const child = this._child;
        if (!child)
            return this._exited;
        this._child = null;
        child.cancellable.cancel();
        // SIGTERM lets Python stop capture and reap its workers even without a user systemd.
        child.process.send_signal(15);
        if (child.unit) {
            try {
                Gio.Subprocess.new(['systemctl', '--user', '--no-block', 'stop', child.unit],
                    Gio.SubprocessFlags.STDOUT_SILENCE | Gio.SubprocessFlags.STDERR_SILENCE);
            } catch {
                // The helper also handles SIGTERM directly.
            }
        }
        // Resolve to nothing: idle stops are routine, so a chain of results would grow all session.
        this._exited = Promise.all([this._exited, io(child.process, 'wait_async', 'wait_finish', null).catch(() => {})])
            .then(() => {});
        return this._exited;
    }
}
