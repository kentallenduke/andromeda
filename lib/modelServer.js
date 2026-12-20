import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const PRIORITY = GLib.PRIORITY_DEFAULT;
const MANIFEST = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent().get_child('data/model-server.json');
const HELPER = MANIFEST.get_parent().get_parent().get_child('andromeda-model-server.py').get_path();
const DATA = GLib.build_filenamev([GLib.get_user_data_dir(), 'andromeda', 'model-server']);
const RUNTIME = GLib.build_filenamev([GLib.get_user_runtime_dir(), 'andromeda']);
const SOCKET = `${RUNTIME}/model.sock`;
export const MODEL_SETUP_UNIT = 'andromeda-model-setup';
export const MODEL_SERVER_UNIT = 'andromeda-model-server';
export const SETUP_TERMINAL_STATES = new Set(['ready', 'no-network', 'no-space', 'download-failed', 'cancelled', 'failed']);

export function modelIO(object, method, finish, ...args) {
    return new Promise((resolve, reject) => {
        object[method](...args, (source, result) => {
            try {
                resolve(source[finish](result));
            } catch (error) {
                reject(error);
            }
        });
    });
}

async function readJson(file, cancellable) {
    try {
        const [, bytes] = await modelIO(file, 'load_contents_async', 'load_contents_finish', cancellable);
        return JSON.parse(new TextDecoder().decode(bytes));
    } catch {
        return null;
    }
}

function dataFile(name) {
    return Gio.File.new_for_path(DATA).get_child(name);
}

export function modelManifest(cancellable = null) {
    return readJson(MANIFEST, cancellable);
}

export function setupState(cancellable = null) {
    return readJson(Gio.File.new_for_path(`${RUNTIME}/model-setup.json`), cancellable);
}

export function driverChecked(cancellable = null) {
    return readJson(dataFile('.driver-checked'), cancellable);
}

async function info(file, attributes, cancellable) {
    return modelIO(file, 'query_info_async', 'query_info_finish', attributes,
        Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, PRIORITY, cancellable);
}

export async function installedModel(cancellable = null) {
    const installed = await readJson(dataFile('installed.json'), cancellable);
    if (!installed || typeof installed.engine !== 'string' || typeof installed.model !== 'string' ||
        !/^[a-z0-9-]+$/.test(installed.model) || typeof installed.title !== 'string' || !installed.title ||
        !Number.isSafeInteger(installed.size) || installed.size <= 0 || installed.vision !== true ||
        typeof installed.gpu !== 'boolean' || ('starts' in installed && typeof installed.starts !== 'boolean'))
        return null;
    const model = `models/${installed.model}`;
    const names = ['engine/llama-server', `${model}/model.gguf`, `${model}/mmproj.gguf`];
    try {
        const files = await Promise.all(names.map(name => info(dataFile(name), 'standard::type,standard::size', cancellable)));
        return files.every(file => file.get_file_type() === Gio.FileType.REGULAR && file.get_size() > 0) &&
            files[1].get_size() + files[2].get_size() === installed.size ? installed : null;
    } catch {
        return null;
    }
}

export function checkInstalledModelReady(settings, cancellable) {
    if (settings.get_boolean('local-model-ready') || settings.get_string('local-model-server').trim() ||
        (GLib.getenv('PROBE_MODE') !== null && !GLib.getenv('ANDROMEDA_MODEL_SERVER_FAKE')))
        return null;
    return installedModel(cancellable).then(installed => {
        if (!installed || installed.starts === false || cancellable.is_cancelled() ||
            settings.get_string('local-model-server').trim())
            return false;
        settings.set_boolean('local-model-ready', true);
        return true;
    });
}

export async function modelRuntime(cancellable = null) {
    const dir = Gio.File.new_for_path(RUNTIME);
    try {
        await modelIO(dir, 'make_directory_async', 'make_directory_finish', PRIORITY, cancellable);
    } catch (error) {
        if (!error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.EXISTS))
            throw error;
    }
    const current = await info(dir, 'standard::type,unix::mode', cancellable);
    if (current.get_file_type() !== Gio.FileType.DIRECTORY)
        throw new Error('Model runtime directory is unavailable');
    if ((current.get_attribute_uint32('unix::mode') & 0o777) !== 0o700) {
        const mode = new Gio.FileInfo();
        mode.set_attribute_uint32('unix::mode', 0o700);
        await modelIO(dir, 'set_attributes_async', 'set_attributes_finish', mode,
            Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, PRIORITY, cancellable);
    }
    return dir;
}

export async function managedServer(cancellable) {
    const probe = GLib.getenv('PROBE_MODE') !== null;
    const fake = probe && GLib.getenv('ANDROMEDA_MODEL_SERVER_FAKE');
    if ((probe && !fake) || (!probe && !GLib.getenv('XDG_RUNTIME_DIR')))
        return null;
    let installed;
    if (fake) {
        const manifest = await modelManifest(cancellable);
        if (!manifest)
            return null;
        const {models} = manifest;
        const model = 'qwen3-vl-4b';
        installed = {model, title: models[model].title,
            size: Object.values(models[model].files).reduce((size, file) => size + file.size, 0)};
    } else {
        installed = await installedModel(cancellable);
    }
    return installed && installed.starts !== false ? {url: 'http://localhost', socket: fake || SOCKET, loopback: true, kind: 'llama',
        name: 'this computer', installed, start: fake ? () => Promise.resolve() : startServer,
        active: cancel => fake ? Promise.resolve(true) : unitActive(cancel)} : null;
}

export function canSetUpModel() {
    const runtime = GLib.getenv('XDG_RUNTIME_DIR');
    return Boolean(runtime && GLib.find_program_in_path('systemd-run') &&
        GLib.file_test(`${runtime}/systemd/private`, GLib.FileTest.EXISTS));
}

function unitCommand(unit, ...properties) {
    return ['systemd-run', '--user', '--collect', '--quiet', `--unit=${unit}`, '--expand-environment=no',
        ...properties.map(property => `--property=${property}`)];
}

export function modelHelperArgv(...args) {
    return ['python3', '-I', '-B', HELPER, ...args];
}

export function installModelArgv(id) {
    return [...unitCommand(MODEL_SETUP_UNIT, 'Nice=10'), '--wait', ...modelHelperArgv('install', id)];
}

export function waitForModelInstall(id, cancellable) {
    const process = Gio.Subprocess.new(installModelArgv(id),
        Gio.SubprocessFlags.STDOUT_SILENCE | Gio.SubprocessFlags.STDERR_SILENCE);
    return modelIO(process, 'wait_async', 'wait_finish', cancellable);
}

export function modelServerArgv(installed, idleSeconds) {
    const model = `${DATA}/models/${installed.model}`;
    // A dead server leaves its Unix socket behind. Run cleanup inside the unit
    // so concurrent launchers cannot unlink a live server's socket.
    const clearSocket = `ExecStartPre=:/usr/bin/rm -f -- ${JSON.stringify(SOCKET)}`;
    return [...unitCommand(MODEL_SERVER_UNIT, 'NoNewPrivileges=yes', 'OOMPolicy=continue', 'OOMScoreAdjust=500', clearSocket),
        `${DATA}/engine/llama-server`, '-m', `${model}/model.gguf`, '--mmproj', `${model}/mmproj.gguf`,
        '--alias', installed.model, '--host', SOCKET, '--ctx-size', '16384', '--parallel', '1', '--cache-ram', '0',
        // Thinking first would hold back the first word by about 10 seconds.
        '--reasoning', 'off', '--no-ui', '--offline', '--cors-origins', 'localhost', '--sleep-idle-seconds', String(idleSeconds)];
}

export async function runModelCommand(argv, cancellable = null) {
    cancellable?.set_error_if_cancelled();
    const process = Gio.Subprocess.new(argv, Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE);
    const [, stdout] = await modelIO(process, 'communicate_utf8_async', 'communicate_utf8_finish', null, cancellable);
    return {stdout, code: process.get_if_exited() ? process.get_exit_status() : -1};
}

export function stopModelUnit(unit, cancellable = null) {
    return runModelCommand(['systemctl', '--user', 'stop', `${unit}.service`], cancellable);
}

export async function setupUnitActive(cancellable) {
    const {code} = await runModelCommand(['systemctl', '--user', 'is-active', MODEL_SETUP_UNIT], cancellable);
    return code === 0;
}

async function unitActive(cancellable) {
    const {stdout} = await runModelCommand(['systemctl', '--user', 'show', '--property=ActiveState',
        '--value', `${MODEL_SERVER_UNIT}.service`], cancellable);
    return ['active', 'activating', 'reloading'].includes(stdout.trim());
}

export async function startServer(cancellable) {
    const installed = await installedModel(cancellable);
    if (!installed || installed.starts === false)
        throw new Error('Could not start the model server');
    await modelRuntime(cancellable);
    const {localIdleSeconds} = await import('./localModelHardware.js');
    const idle = await localIdleSeconds(cancellable);
    const {code} = await runModelCommand(modelServerArgv(installed, idle), cancellable);
    if (code && !await unitActive(cancellable))
        throw new Error('Could not start the model server');
}
