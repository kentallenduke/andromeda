import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const MARKETPLACE = 'andromeda';
const PLUGIN_NAME = 'andromeda-agents';
const PLUGIN_VERSION = '1.2.0';
const PLUGIN_ID = `${PLUGIN_NAME}@${MARKETPLACE}`;
const DESCRIPTION = "Report Claude Code, Codex and Antigravity session status to Andromeda's top bar";
const AGENTS = new Set(['claude', 'codex', 'agy']);
const HOOK_EVENTS = [
    'SessionStart', 'UserPromptSubmit', 'PermissionRequest', 'Notification',
    'PostToolUse', 'Stop', 'StopFailure', 'Interrupt', 'SessionEnd',
];
const NOFOLLOW = Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS;
const INFO_ATTRS = 'standard::type,standard::is-symlink,unix::mode';
const LIST_TIMEOUT_MS = 10000;
const ACTION_TIMEOUT_MS = 60000;
const NOT_INSTALLED_RE = /not\s+(?:installed|found|registered|configured)|does\s+not\s+exist|no\s+(?:such\s+)?(?:plugin|marketplace)/i;

// Codex asks OpenAI for its online plugins and can wait for that forever; ours is on this computer.
const ONLINE_PLUGINS = 'remote_plugin';

const nowMs = () => GLib.get_monotonic_time() / 1000;

function homeDir() {
    const home = GLib.getenv('HOME');
    return home && GLib.path_is_absolute(home) ? home : GLib.get_home_dir();
}

function userDataDir() {
    const xdg = GLib.getenv('XDG_DATA_HOME');
    if (xdg && GLib.path_is_absolute(xdg))
        return xdg;
    const home = GLib.getenv('HOME');
    if (home && GLib.path_is_absolute(home))
        return GLib.build_filenamev([home, '.local', 'share']);
    return GLib.get_user_data_dir();
}

function io(object, start, finish, ...args) {
    return new Promise((resolve, reject) => object[start](...args, (source, result) => {
        try {
            resolve(source[finish](result));
        } catch (error) {
            reject(error);
        }
    }));
}

function queryInfo(file) {
    try {
        return file.query_info(INFO_ATTRS, NOFOLLOW, null);
    } catch (error) {
        if (error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
            return null;
        throw error;
    }
}

function isExecutableFile(path) {
    return GLib.file_test(path, GLib.FileTest.IS_EXECUTABLE) && !GLib.file_test(path, GLib.FileTest.IS_DIR);
}

export function findAgent(name, {home = homeDir(), systemBin = '/usr/local/bin'} = {}) {
    if (!AGENTS.has(name))
        return null;
    const fromPath = GLib.find_program_in_path(name);
    if (fromPath)
        return fromPath;
    for (const dir of [
        GLib.build_filenamev([home, '.local', 'bin']),
        GLib.build_filenamev([home, '.npm-global', 'bin']),
        systemBin,
    ]) {
        if (!dir)
            continue;
        const candidate = GLib.build_filenamev([dir, name]);
        if (isExecutableFile(candidate))
            return candidate;
    }
    return null;
}

function hookCommands(dataDir, args = '') {
    const reportPath = GLib.build_filenamev([dataDir, 'andromeda', 'agents', 'plugin', 'report.py']);
    const quoted = GLib.shell_quote(reportPath);
    // Hooks stay silent: an agent may show a hook's output or errors, for example when python3 is missing.
    const reportCommand = `python3 -I ${quoted}${args} >/dev/null 2>&1`;
    // Python exits with 2 when the file is gone, and an agent can take a hook's 2 as "block this".
    const safeCommand = `[ ! -f ${quoted} ] || ${reportCommand}; exit 0`;
    const postToolCommand = 'd="$XDG_RUNTIME_DIR/andromeda/agents"; ' +
        'if [ -n "$XDG_RUNTIME_DIR" ] && [ -d "$d" ]; then ' +
        `for f in "$d"/*; do if [ -e "$f" ]; then [ ! -f ${quoted} ] || ${reportCommand}; break; fi; done; fi; exit 0`;
    return {safeCommand, postToolCommand};
}

export function pluginFiles(dataDir, reportSource, mcpSource) {
    const {safeCommand, postToolCommand} = hookCommands(dataDir);

    const marketplace = {
        name: MARKETPLACE,
        owner: {name: 'Andromeda'},
        plugins: [{
            name: PLUGIN_NAME,
            source: './plugin',
            description: DESCRIPTION,
            version: PLUGIN_VERSION,
        }],
    };
    const manifest = {
        name: PLUGIN_NAME,
        version: PLUGIN_VERSION,
        description: DESCRIPTION,
    };
    const mcp = {mcpServers: {andromeda: {command: 'python3',
        args: ['-I', GLib.build_filenamev([dataDir, 'andromeda', 'agents', 'plugin', 'mcp.py'])]}}};
    const hooks = {};
    for (const event of HOOK_EVENTS) {
        const hook = {
            type: 'command',
            command: event === 'PostToolUse' ? postToolCommand : safeCommand,
            timeout: 5,
        };
        if (event !== 'SessionEnd')
            hook.async = true;
        const entry = event === 'Notification'
            ? {matcher: 'permission_prompt|elicitation_dialog', hooks: [hook]}
            : {hooks: [hook]};
        hooks[event] = [entry];
    }
    const agyHook = {type: 'command', command: hookCommands(dataDir, ' agy').safeCommand, timeout: 5};
    const agyHooks = {[PLUGIN_NAME]: {SessionStart: [agyHook], PreInvocation: [agyHook], Stop: [agyHook]}};

    return new Map([
        ['.claude-plugin/marketplace.json', `${JSON.stringify(marketplace, null, 2)}\n`],
        ['plugin/.claude-plugin/plugin.json', `${JSON.stringify(manifest, null, 2)}\n`],
        ['plugin/.codex-plugin/plugin.json', `${JSON.stringify(manifest, null, 2)}\n`],
        ['plugin/.mcp.json', `${JSON.stringify(mcp, null, 2)}\n`],
        ['plugin/hooks/hooks.json', `${JSON.stringify({hooks}, null, 2)}\n`],
        ['plugin/agy/plugin.json', `${JSON.stringify(manifest, null, 2)}\n`],
        ['plugin/agy/hooks.json', `${JSON.stringify(agyHooks, null, 2)}\n`],
        ['plugin/report.py', reportSource],
        ['plugin/mcp.py', mcpSource],
    ]);
}

function ensurePrivateDir(root, parts) {
    let dir = Gio.File.new_for_path(root);
    if (!queryInfo(dir))
        GLib.mkdir_with_parents(root, 0o700);
    for (const [index, part] of parts.entries()) {
        dir = dir.get_child(part);
        const current = queryInfo(dir);
        if (current) {
            if (current.get_is_symlink())
                throw new Error(`Refusing to follow a symlink: ${dir.get_path()}`);
            if (current.get_file_type() !== Gio.FileType.DIRECTORY)
                throw new Error(`Expected a directory: ${dir.get_path()}`);
        } else {
            dir.make_directory(null);
        }
        if ((!current || index > 0) && (current?.get_attribute_uint32('unix::mode') & 0o777) !== 0o700)
            dir.set_attribute_uint32('unix::mode', 0o700, NOFOLLOW, null);
    }
    return dir;
}

function checkNoSymlinkPath(root, parts) {
    let file = Gio.File.new_for_path(root);
    for (const part of parts) {
        file = file.get_child(part);
        const current = queryInfo(file);
        if (!current)
            return null;
        if (current.get_is_symlink())
            throw new Error(`Refusing to follow a symlink: ${file.get_path()}`);
        if (current.get_file_type() !== Gio.FileType.DIRECTORY)
            throw new Error(`Expected a directory: ${file.get_path()}`);
    }
    return file;
}

async function readSource(extensionPath, name) {
    const source = Gio.File.new_for_path(GLib.build_filenamev([extensionPath, 'addons', 'agents', name]));
    const [, bytes] = await io(source, 'load_contents_async', 'load_contents_finish', null);
    return new TextDecoder('utf-8', {fatal: true}).decode(bytes);
}

async function syncPluginFiles(extensionPath, onlyChanged) {
    const dataDir = userDataDir();
    const [reportSource, mcpSource] = await Promise.all([
        readSource(extensionPath, 'report.py'), readSource(extensionPath, 'mcp.py'),
    ]);
    const files = pluginFiles(dataDir, reportSource, mcpSource);
    const pluginDir = ensurePrivateDir(dataDir, ['andromeda', 'agents']);
    const encoder = new TextEncoder();

    for (const [relative, text] of files) {
        const parts = relative.split('/');
        const filename = parts.pop();
        const dir = ensurePrivateDir(dataDir, ['andromeda', 'agents', ...parts]);
        const target = dir.get_child(filename);
        const current = queryInfo(target);
        if (current) {
            if (current.get_is_symlink())
                throw new Error(`Refusing to overwrite a symlink: ${target.get_path()}`);
            if (current.get_file_type() !== Gio.FileType.REGULAR)
                throw new Error(`Expected a regular file: ${target.get_path()}`);
        }
        const mode = relative.endsWith('.py') ? 0o700 : 0o600;
        const encoded = encoder.encode(text);
        let write = true;
        if (onlyChanged && current) {
            const [, existing] = await io(target, 'load_contents_async', 'load_contents_finish', null);
            if (existing.length === encoded.length && existing.every((byte, index) => byte === encoded[index]))
                write = false;
        }
        if (write) {
            await io(target, 'replace_contents_bytes_async', 'replace_contents_finish',
                new GLib.Bytes(encoded), null, false,
                Gio.FileCreateFlags.PRIVATE | Gio.FileCreateFlags.REPLACE_DESTINATION, null);
        }
        const updated = write ? queryInfo(target) : current;
        if ((updated?.get_attribute_uint32('unix::mode') & 0o777) !== mode)
            target.set_attribute_uint32('unix::mode', mode, NOFOLLOW, null);
    }
    return pluginDir.get_path();
}

export function writePlugin(extensionPath) {
    return syncPluginFiles(extensionPath, false);
}

export async function refreshPlugin(extensionPath) {
    try {
        if (!checkNoSymlinkPath(userDataDir(), ['andromeda', 'agents']))
            return;
        await syncPluginFiles(extensionPath, true);
    } catch (error) {
        console.warn(`Andromeda Agents: couldn't refresh plugin: ${error.message}`);
    }
}

async function removeTree(file) {
    const current = queryInfo(file);
    if (!current)
        return;
    if (!current.get_is_symlink() && current.get_file_type() === Gio.FileType.DIRECTORY) {
        const children = await io(file, 'enumerate_children_async', 'enumerate_children_finish',
            'standard::name,standard::type,standard::is-symlink', NOFOLLOW, GLib.PRIORITY_DEFAULT, null);
        try {
            let batch;
            do {
                batch = await io(children, 'next_files_async', 'next_files_finish', 64, GLib.PRIORITY_DEFAULT, null);
                for (const child of batch)
                    await removeTree(children.get_child(child));
            } while (batch.length);
        } finally {
            await io(children, 'close_async', 'close_finish', GLib.PRIORITY_DEFAULT, null);
        }
    }
    await io(file, 'delete_async', 'delete_finish', GLib.PRIORITY_DEFAULT, null);
}

export async function removePlugin() {
    const dir = checkNoSymlinkPath(userDataDir(), ['andromeda', 'agents']);
    if (!dir)
        return;
    await removeTree(dir);
}

function lastLine(stderr, stdout) {
    const lines = `${stderr || ''}\n${stdout || ''}`.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    return lines.at(-1) || '';
}

function limitProcess(proc, remaining, cancellable) {
    const limit = {operation: new Gio.Cancellable(), timedOut: false};
    const stop = () => {
        limit.operation.cancel();
        proc.force_exit();
    };
    const cancelId = cancellable ? cancellable.connect(stop) : 0;
    let timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, remaining, () => {
        timer = 0;
        limit.timedOut = true;
        stop();
        return GLib.SOURCE_REMOVE;
    });
    limit.release = () => {
        if (timer)
            GLib.Source.remove(timer);
        if (cancelId)
            cancellable.disconnect(cancelId);
    };
    return limit;
}

function runCommand(argv, deadline, cancellable) {
    return new Promise((resolve, reject) => {
        if (cancellable?.is_cancelled()) {
            reject(new GLib.Error(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED, 'Operation was cancelled'));
            return;
        }
        const remaining = Math.ceil(deadline - nowMs());
        if (remaining <= 0) {
            reject(new Error('Timed out'));
            return;
        }
        let proc;
        try {
            proc = Gio.Subprocess.new(argv, Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE);
        } catch (error) {
            reject(error);
            return;
        }
        const limit = limitProcess(proc, remaining, cancellable);
        proc.communicate_utf8_async(null, limit.operation, (_source, result) => {
            limit.release();
            try {
                const [, stdout, stderr] = proc.communicate_utf8_finish(result);
                if (!proc.get_successful()) {
                    const error = new Error(lastLine(stderr, stdout) || 'The command failed');
                    error.output = `${stderr || ''}\n${stdout || ''}`.trim();
                    throw error;
                }
                resolve(stdout || '');
            } catch (error) {
                reject(limit.timedOut ? new Error('Timed out') : error);
            }
        });
    });
}

// Codex's app server: one JSON message per line. It's what Codex's own /hooks screen talks to.
async function withCodex(path, deadline, cancellable, task) {
    const remaining = Math.ceil(deadline - nowMs());
    if (remaining <= 0)
        throw new Error('Timed out');
    const proc = Gio.Subprocess.new([path, 'app-server'], Gio.SubprocessFlags.STDIN_PIPE |
        Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
    const limit = limitProcess(proc, remaining, cancellable);
    const input = proc.get_stdin_pipe();
    const output = new Gio.DataInputStream({base_stream: proc.get_stdout_pipe()});
    const send = message => input.write_all(new TextEncoder().encode(`${JSON.stringify(message)}\n`), limit.operation);
    let id = 0;
    const call = async (method, params) => {
        send({id: ++id, method, params});
        for (;;) {
            const [line] = await io(output, 'read_line_async', 'read_line_finish_utf8',
                GLib.PRIORITY_DEFAULT, limit.operation);
            if (line === null)
                throw new Error("Codex didn't answer");
            const message = JSON.parse(line);
            if (message.id !== id || message.method)
                continue;
            if (message.error)
                throw new Error(message.error.message);
            return message.result;
        }
    };
    try {
        await call('initialize', {clientInfo: {name: 'andromeda', title: 'Andromeda', version: PLUGIN_VERSION}});
        send({method: 'initialized'});
        return await task(call);
    } catch (error) {
        if (limit.timedOut)
            throw new Error('Timed out');
        if (error instanceof GLib.Error && error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.BROKEN_PIPE))
            throw new Error("Codex didn't answer");
        throw error;
    } finally {
        limit.release();
        // Closing its input ends the server.
        input.close_async(GLib.PRIORITY_DEFAULT, null, null);
    }
}

async function ownHooks(call) {
    const {data} = await call('hooks/list', {cwds: [homeDir()]});
    return data.flatMap(entry => entry.hooks).filter(hook => hook.pluginId === PLUGIN_ID);
}

const isAllowed = hook => hook.trustStatus === 'trusted' || hook.trustStatus === 'managed';
const allAllowed = hooks => hooks.length > 0 && hooks.every(isAllowed);

// Codex runs a plugin's hooks only after the user allows them. Connect is that permission, so it
// covers exactly the commands Andromeda writes and nothing else.
function allowHooks(path, deadline, cancellable) {
    return withCodex(path, deadline, cancellable, async call => {
        const commands = Object.values(hookCommands(userDataDir()));
        const hooks = await ownHooks(call);
        if (!hooks.length || !hooks.every(hook => commands.includes(hook.command)))
            throw new Error("Codex didn't load Andromeda's plugin");
        const waiting = hooks.filter(hook => !isAllowed(hook));
        if (!waiting.length)
            return;
        await call('config/batchWrite', {
            edits: [{
                keyPath: 'hooks.state',
                mergeStrategy: 'upsert',
                value: Object.fromEntries(waiting.map(hook => [hook.key, {trusted_hash: hook.currentHash}])),
            }],
            reloadUserConfig: true,
        });
        if (!allAllowed(await ownHooks(call)))
            throw new Error("Codex didn't allow Andromeda's plugin to run");
    });
}

function forgetHooks(path, deadline, cancellable) {
    return withCodex(path, deadline, cancellable, async call => {
        const {config} = await call('config/read', {includeLayers: false});
        const keys = Object.keys(config.hooks?.state ?? {}).filter(key => key.startsWith(`${PLUGIN_ID}:`));
        if (keys.length) {
            await call('config/batchWrite', {edits: keys.map(key =>
                ({keyPath: `hooks.state.${JSON.stringify(key)}`, mergeStrategy: 'replace', value: null}))});
        }
    });
}

export function hooksAllowed(path, cancellable = null) {
    return withCodex(path, nowMs() + LIST_TIMEOUT_MS, cancellable,
        async call => allAllowed(await ownHooks(call)));
}

function hasPluginId(value) {
    if (typeof value === 'string')
        return value === PLUGIN_ID;
    if (Array.isArray(value))
        return value.some(hasPluginId);
    if (!value || typeof value !== 'object')
        return false;
    if (value.installed === false)
        return false;
    if (value.id === PLUGIN_ID || value.pluginId === PLUGIN_ID || value.plugin === PLUGIN_ID)
        return true;
    if (value.name === PLUGIN_NAME && value.marketplace === MARKETPLACE)
        return true;
    return Object.values(value).some(item => (Array.isArray(item) || (item && typeof item === 'object')) && hasPluginId(item));
}

async function listAgyPlugin(path, deadline, cancellable) {
    const stdout = await runCommand([path, 'plugin', 'list', '--json'], deadline, cancellable);
    return JSON.parse(stdout).find(entry => entry?.name === PLUGIN_NAME);
}

export async function isConnected(name, path, cancellable = null) {
    if (!AGENTS.has(name) || !path)
        return false;
    const deadline = nowMs() + LIST_TIMEOUT_MS;
    if (name === 'agy')
        return (await listAgyPlugin(path, deadline, cancellable))?.enabled === true;
    const argv = [path, 'plugin', 'list', '--json'];
    // Naming the marketplace also keeps Codex from asking for its online plugins.
    if (name === 'codex')
        argv.push('--marketplace', MARKETPLACE);
    const stdout = await runCommand(argv, deadline, cancellable);
    return hasPluginId(JSON.parse(stdout));
}

function containsFolder(text, folder) {
    const clean = folder.replace(/\/+$/, '');
    let index = text.indexOf(clean);
    while (index !== -1) {
        const before = index === 0 ? '' : text[index - 1];
        const after = text[index + clean.length] || '';
        const beforeOk = !before || /[\s("'=:]/.test(before);
        const afterOk = !after || /[\s)"',]/.test(after) || (after === '/' && (!text[index + clean.length + 1] || /[\s)"',]/.test(text[index + clean.length + 1])));
        if (beforeOk && afterOk)
            return true;
        index = text.indexOf(clean, index + 1);
    }
    return false;
}

function hasMarketplaceAt(output, folder) {
    try {
        const parsed = JSON.parse(output);
        const entries = Array.isArray(parsed) ? parsed : Object.values(parsed).find(Array.isArray) ?? [];
        return entries.some(entry => entry && typeof entry === 'object' &&
            entry.name === MARKETPLACE && containsFolder(JSON.stringify(entry), folder));
    } catch {
        // Plain-text output from `plugin marketplace list`.
    }
    const lines = output.split(/\r?\n/);
    let inAndromeda = false;
    for (const line of lines) {
        if (/(?:^|[\s❯*•-])andromeda(?:\s|$|:)/.test(line)) {
            if (containsFolder(line, folder))
                return true;
            inAndromeda = true;
            continue;
        }
        if (inAndromeda) {
            if (!line.trim() || /^\s*[❯*•-]/.test(line)) {
                inAndromeda = false;
            } else if (containsFolder(line, folder)) {
                return true;
            }
        }
    }
    return false;
}

export async function connect(name, path, extensionPath, cancellable = null) {
    if (!AGENTS.has(name) || !path)
        throw new Error(`Unknown agent: ${name}`);
    const deadline = nowMs() + ACTION_TIMEOUT_MS;
    const folder = await writePlugin(extensionPath);
    if (cancellable?.is_cancelled())
        throw new GLib.Error(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED, 'Operation was cancelled');
    if (name === 'agy') {
        const agyDir = GLib.build_filenamev([folder, 'plugin', 'agy']);
        await runCommand([path, 'plugin', 'install', agyDir], deadline, cancellable);
        let plugin = await listAgyPlugin(path, deadline, cancellable);
        if (plugin?.enabled === false) {
            await runCommand([path, 'plugin', 'enable', PLUGIN_NAME], deadline, cancellable);
            plugin = await listAgyPlugin(path, deadline, cancellable);
        }
        if (plugin?.enabled !== true)
            throw new Error('Antigravity did not list the Andromeda plugin');
        return;
    }
    let listed = false;
    try {
        const output = await runCommand([path, 'plugin', 'marketplace', 'list'], deadline, cancellable);
        listed = hasMarketplaceAt(output, folder);
    } catch (error) {
        if (cancellable?.is_cancelled())
            throw error;
    }
    if (!listed)
        await runCommand([path, 'plugin', 'marketplace', 'add', folder], deadline, cancellable);
    if (name === 'claude') {
        await runCommand([path, 'plugin', 'install', PLUGIN_ID, '--scope', 'user'], deadline, cancellable);
        return;
    }
    // A Codex that doesn't know the feature refuses the option.
    const features = await runCommand([path, 'features', 'list'], deadline, cancellable);
    const offline = features.split(/\s+/).includes(ONLINE_PLUGINS) ? ['--disable', ONLINE_PLUGINS] : [];
    await runCommand([path, 'plugin', 'add', PLUGIN_ID, ...offline], deadline, cancellable);
    await allowHooks(path, deadline, cancellable);
}

export async function disconnect(name, path, cancellable = null) {
    if (!AGENTS.has(name) || !path)
        throw new Error(`Unknown agent: ${name}`);
    const deadline = nowMs() + ACTION_TIMEOUT_MS;
    const commands = [[path, 'plugin', name === 'codex' ? 'remove' : 'uninstall', name === 'agy' ? PLUGIN_NAME : PLUGIN_ID]];
    if (name !== 'agy')
        commands.push([path, 'plugin', 'marketplace', 'remove', MARKETPLACE]);
    for (const argv of commands) {
        try {
            await runCommand(argv, deadline, cancellable);
        } catch (error) {
            if (cancellable?.is_cancelled())
                throw error;
            if (!NOT_INSTALLED_RE.test(error.output || error.message))
                throw error;
        }
    }
    if (name === 'codex') {
        try {
            await forgetHooks(path, Math.min(deadline, nowMs() + LIST_TIMEOUT_MS), cancellable);
        } catch (error) {
            if (cancellable?.is_cancelled())
                throw error;
            // The plugin is gone, so a permission left behind allows nothing.
        }
    }
}
