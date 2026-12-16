import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {updateInstallAvailable} from './adminHelper.js';
import {io} from './appColors.js';
import {isAtomic, isLayered} from './compatibility.js';

const PHASES = ['idle', 'available', 'downloading', 'building', 'installing', 'ready-to-install', 'installed', 'failed'];
const CHANNELS = ['stable', 'branch'];
const STEPS = ['download', 'build', 'install', 'done'];
const COMMANDS = ['check', 'start', 'install', 'cancel', 'reconcile'];
const SYSTEM_EXTENSIONS = '/usr/share/gnome-shell/extensions';

const defaults = {
    schema: 1, phase: 'idle', percent: 0, channel: 'stable', branch: null, installed: null,
    target: null, targetDate: null, changes: [], moreChanges: 0, ancestor: true,
    step: null, error: null, logTail: [], checked: null, publisher: null, buildDuration: null,
    steps: {}, failedAt: null, checkError: null,
};

const isCommit = value => typeof value === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value);
const isString = value => typeof value === 'string';
const isDate = value => isString(value) && /^\d{4}-\d{2}-\d{2}T/.test(value) && Number.isFinite(Date.parse(value));
const isStringList = value => Array.isArray(value) && value.every(isString);
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isError = value => isString(value) && /^(?:github-auth|interrupted|network|build-mismatch|install-mismatch|[a-z-]+-failed)$/.test(value);
const nullable = validate => value => value === null || validate(value);

const validators = {
    schema: value => value === 1,
    phase: value => PHASES.includes(value),
    percent: value => Number.isInteger(value) && value >= 0 && value <= 100,
    channel: value => CHANNELS.includes(value),
    branch: nullable(isString),
    installed: nullable(isCommit),
    target: nullable(isCommit),
    targetDate: nullable(isDate),
    changes: isStringList,
    moreChanges: value => Number.isSafeInteger(value) && value >= 0,
    ancestor: value => typeof value === 'boolean',
    step: nullable(value => STEPS.includes(value)),
    error: nullable(isError),
    logTail: isStringList,
    checked: nullable(isDate),
    publisher: nullable(isString),
    buildDuration: nullable(value => Number.isFinite(value) && value >= 0),
    steps: value => isObject(value) && Object.entries(value).every(([step, timing]) =>
        STEPS.includes(step) && step !== 'done' && isObject(timing) && isDate(timing.start) && nullable(isDate)(timing.end)),
    failedAt: nullable(isDate),
    checkError: nullable(isError),
};

const idle = () => ({...defaults, changes: [], logTail: [], steps: {}});

function normalizeUpdateChannel(channel) {
    return channel === 'dev' ? 'stable' : channel;
}

export function selectedUpdateSource(settings) {
    return {
        channel: normalizeUpdateChannel(settings.get_string('update-channel')),
        branch: settings.get_string('update-branch') || 'master',
    };
}

export function validateUpdateState(value) {
    const state = idle();
    if (value?.schema !== state.schema || !PHASES.includes(value.phase))
        return state;
    for (const [key, validate] of Object.entries(validators)) {
        if (!Object.hasOwn(value, key))
            continue;
        const field = key === 'channel' ? normalizeUpdateChannel(value[key]) : value[key];
        if (!validate(field))
            return idle();
        state[key] = field;
    }
    if (value.channel === 'dev' && ['available', 'ready-to-install', 'failed'].includes(state.phase))
        return {...idle(), installed: state.installed, checked: state.checked, buildDuration: state.buildDuration};
    return state.phase !== 'idle' && !state.target ? idle() : state;
}

function readJson(file) {
    try {
        const [, bytes] = file.load_contents(null);
        return JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(bytes));
    } catch {
        return null;
    }
}

export function updateStateDirectory() {
    return GLib.getenv('ANDROMEDA_UPDATE_STATE_DIR') ||
        GLib.build_filenamev([GLib.get_user_state_dir(), 'andromeda', 'update']);
}

export function readUpdateState(directory = updateStateDirectory()) {
    const file = Gio.File.new_for_path(directory).get_child('state.json');
    return validateUpdateState(readJson(file));
}

export function updateReleasesFile(target, directory = updateStateDirectory()) {
    if (!isCommit(target))
        return null;
    const path = GLib.build_filenamev([directory, `whats-new-${target}.json`]);
    return GLib.file_test(path, GLib.FileTest.EXISTS) ? path : null;
}

export function readBuildCommit(extensionPath) {
    const info = readJson(Gio.File.new_for_path(extensionPath).get_child('build-info.json'));
    return isCommit(info?.commit) ? info.commit : null;
}

export class UpdateState {
    constructor(onChanged, directory = updateStateDirectory()) {
        const dir = Gio.File.new_for_path(directory);
        const file = dir.get_child('state.json');
        if (GLib.mkdir_with_parents(directory, 0o700) < 0)
            throw new Error(`Could not create update state directory: ${directory}`);
        this._monitor = dir.monitor_directory(Gio.FileMonitorFlags.WATCH_MOVES, null);
        this._changedId = this._monitor.connect('changed', (_monitor, changed, other) => {
            if (changed.equal(file) || other?.equal(file))
                onChanged(this.read());
        });
        this.directory = directory;
    }

    read() {
        return readUpdateState(this.directory);
    }

    destroy() {
        this._monitor?.disconnect(this._changedId);
        this._monitor?.cancel();
        this._monitor = null;
    }
}

function workerPath() {
    return (GLib.getenv('ANDROMEDA_UPDATE_TESTING') === '1' && GLib.getenv('ANDROMEDA_UPDATE_WORKER')) ||
        '/usr/libexec/andromeda/andromeda-update';
}

export function updateWorkerAvailable() {
    return GLib.file_test(workerPath(), GLib.FileTest.IS_EXECUTABLE);
}

export async function runUpdateWorker(command, {channel, branch, target, cancellable = null} = {}) {
    if (command !== 'dev-access' && !COMMANDS.includes(command))
        throw new Error(`Unknown update command: ${command}`);
    const argv = [workerPath(), command];
    if (command === 'check') {
        if (channel !== undefined)
            argv.push(`--channel=${channel}`);
        if (branch !== undefined)
            argv.push(`--branch=${branch}`);
        if (cancellable?.is_cancelled())
            return false;
    } else if (command === 'start' || command === 'install') {
        if (!isCommit(target))
            throw new Error('Review an update before installing it.');
        argv.push(target);
    }
    const probing = command === 'dev-access';
    if (probing && (cancellable?.is_cancelled() || !GLib.find_program_in_path('gh') || !updateWorkerAvailable()))
        return false;
    const flags = probing ? Gio.SubprocessFlags.STDOUT_SILENCE | Gio.SubprocessFlags.STDERR_SILENCE
        : Gio.SubprocessFlags.NONE;
    const process = Gio.Subprocess.new(argv, flags);
    if ((!probing && command !== 'check') || !cancellable) {
        await io(process, 'wait_async', 'wait_finish', cancellable);
        return process.get_successful();
    }

    let forceExit = 0;
    const cancelled = cancellable.connect(() => {
        // The worker handles SIGTERM and cleans up Git's process group.
        process.send_signal(15);
        forceExit = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 2, () => {
            forceExit = 0;
            process.force_exit();
            return GLib.SOURCE_REMOVE;
        });
    });
    try {
        await io(process, 'wait_async', 'wait_finish', null);
        return !cancellable.is_cancelled() && process.get_successful();
    } finally {
        if (cancelled)
            cancellable.disconnect(cancelled);
        if (forceExit)
            GLib.source_remove(forceExit);
    }
}

export async function updateSourceDirectory(cancellable = null) {
    if (GLib.getenv('ANDROMEDA_UPDATE_TESTING') === '1') {
        const override = GLib.getenv('ANDROMEDA_UPDATE_SOURCE_DIR');
        if (override)
            return override;
    }
    // GLib.get_home_dir() may use HOME. The privileged helper uses the uid's passwd entry.
    const uid = new Gio.Credentials().get_unix_user();
    const process = Gio.Subprocess.new(['getent', 'passwd', String(uid)], Gio.SubprocessFlags.STDOUT_PIPE);
    const cancelled = cancellable?.connect(() => process.force_exit());
    try {
        const [, output] = await io(process, 'communicate_utf8_async', 'communicate_utf8_finish', null, cancellable);
        const [, , , , , home] = output.split(':');
        return process.get_successful() && home?.startsWith('/') ?
            GLib.build_filenamev([home, '.local', 'share', 'andromeda-source']) : null;
    } finally {
        if (cancelled)
            cancellable.disconnect(cancelled);
    }
}

function realSystemExtension(extensionPath, cancellable) {
    let dir = Gio.File.new_for_path(extensionPath);
    if (!dir.has_prefix(Gio.File.new_for_path(SYSTEM_EXTENSIONS)))
        return false;
    try {
        while (dir.get_path() !== '/') {
            if (dir.query_file_type(Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, cancellable) !== Gio.FileType.DIRECTORY)
                return false;
            dir = dir.get_parent();
        }
        return true;
    } catch {
        return false;
    }
}

function mutableSystem(cancellable) {
    if (isAtomic() || GLib.find_program_in_path('rpm-ostree'))
        return false;
    try {
        return !Gio.File.new_for_path('/usr').query_filesystem_info('filesystem::readonly', cancellable)
            .get_attribute_boolean('filesystem::readonly');
    } catch {
        return false;
    }
}

export async function updateReceiveGate(extensionPath, cancellable = null, layered = isLayered) {
    if (layered())
        return {enabled: false, reason: 'layered'};
    if (GLib.getenv('ANDROMEDA_UPDATE_TESTING') === '1' && GLib.getenv('ANDROMEDA_UPDATE_FORCE_RECEIVE') === '1')
        return {enabled: true, reason: null};
    if (!realSystemExtension(extensionPath, cancellable))
        return {enabled: false, reason: 'checkout'};
    if (!Gio.File.new_for_path(extensionPath).get_child('build-info.json').query_exists(cancellable))
        return {enabled: false, reason: 'installer'};
    const source = await updateSourceDirectory(cancellable);
    if (!source || !GLib.file_test(GLib.build_filenamev([source, '.git']), GLib.FileTest.EXISTS))
        return {enabled: false, reason: 'installer'};
    if (!mutableSystem(cancellable))
        return {enabled: false, reason: 'atomic'};
    if (!await updateInstallAvailable(cancellable))
        return {enabled: false, reason: 'installer'};
    return {enabled: true, reason: null};
}
