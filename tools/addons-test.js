// Display-free tests for lib/addons.js and lib/agentPlugin.js: gjs -m tools/addons-test.js
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {ADDONS} from '../lib/addons.js';
import {connect, disconnect, findAgent, hooksAllowed, isConnected, pluginFiles, refreshPlugin,
    removePlugin, writePlugin} from '../lib/agentPlugin.js';

const ROOT = GLib.path_get_dirname(GLib.path_get_dirname(GLib.filename_from_uri(import.meta.url)[0]));
const NOFOLLOW = Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS;

function assert(condition, message) {
    if (!condition)
        throw new Error(message);
}

function removeTree(path) {
    const file = Gio.File.new_for_path(path);
    const type = file.query_file_type(NOFOLLOW, null);
    if (type === Gio.FileType.UNKNOWN)
        return;
    if (type === Gio.FileType.DIRECTORY) {
        const children = file.enumerate_children('standard::name', NOFOLLOW, null);
        let child;
        while ((child = children.next_file(null)))
            removeTree(file.get_child(child.get_name()).get_path());
        children.close(null);
    }
    file.delete(null);
}

function modeOf(path) {
    const info = Gio.File.new_for_path(path).query_info('unix::mode', NOFOLLOW, null);
    return info.get_attribute_uint32('unix::mode') & 0o777;
}

function writeExecutable(path, content) {
    GLib.mkdir_with_parents(GLib.path_get_dirname(path), 0o700);
    GLib.file_set_contents(path, content);
    Gio.File.new_for_path(path).set_attribute_uint32('unix::mode', 0o755, NOFOLLOW, null);
}

function makeFakeAgent(path, logPath, scriptPath) {
    writeExecutable(path, `#!/usr/bin/python3
import json, os, sys
with open(${JSON.stringify(logPath)}, 'a', encoding='utf-8') as log:
    log.write(json.dumps(sys.argv[1:]) + '\\n')
with open(${JSON.stringify(scriptPath)}, 'r', encoding='utf-8') as stream:
    spec = json.load(stream)
if sys.argv[1] == 'app-server' and 'hooks' in spec:
    # Codex's app server, with the trust kept in the script file as Codex keeps it in config.toml.
    plugin = 'andromeda-agents@andromeda'
    trust = spec.setdefault('trust', {})
    def answer(method, params):
        if method == 'initialize':
            return {}
        if method == 'hooks/list':
            hooks = [{'key': plugin + ':' + str(i), 'pluginId': plugin, 'handlerType': 'command', 'command': command,
                'currentHash': 'sha256:' + str(i),
                'trustStatus': 'trusted' if trust.get(plugin + ':' + str(i)) == 'sha256:' + str(i) else 'untrusted'}
                for i, command in enumerate(spec['hooks'])]
            return {'data': [{'hooks': hooks + [{'key': 'other', 'pluginId': 'other@x', 'handlerType': 'command',
                'command': 'other', 'currentHash': 'sha256:x', 'trustStatus': 'untrusted'}]}]}
        if method == 'config/read':
            return {'config': {'hooks': {'state': {key: {'trusted_hash': value} for key, value in trust.items()}}}}
        for edit in params['edits']:
            if edit['keyPath'] == 'hooks.state' and not spec.get('refuse'):
                trust.update({key: value['trusted_hash'] for key, value in edit['value'].items()})
            elif edit['value'] is None:
                trust.pop(json.loads(edit['keyPath'][len('hooks.state.'):]))
        with open(${JSON.stringify(scriptPath)}, 'w', encoding='utf-8') as stream:
            json.dump(spec, stream)
        return {'status': 'ok'}
    for line in sys.stdin:
        message = json.loads(line)
        if 'id' in message:
            print(json.dumps({'method': 'remoteControl/status/changed', 'params': {}}))
            print(json.dumps({'id': message['id'], 'result': answer(message['method'], message.get('params'))}), flush=True)
    sys.exit(0)
key = ' '.join(sys.argv[1:])
reply = spec.get(key) or spec.get(sys.argv[1] + ' ' + (sys.argv[2] if len(sys.argv) > 2 else '')) or spec.get('default', {})
if isinstance(reply, list):
    reply = reply.pop(0)
    with open(${JSON.stringify(scriptPath)}, 'w', encoding='utf-8') as stream:
        json.dump(spec, stream)
if reply.get('sleep'):
    import time
    time.sleep(reply['sleep'])
if reply.get('stdout'):
    sys.stdout.write(reply['stdout'])
if reply.get('stderr'):
    sys.stderr.write(reply['stderr'])
sys.exit(reply.get('code', 0))
`);
}

function readLog(logPath) {
    const file = Gio.File.new_for_path(logPath);
    if (!file.query_exists(null))
        return [];
    const text = new TextDecoder().decode(file.load_contents(null)[1]);
    GLib.file_set_contents(logPath, '');
    return text.split('\n').filter(Boolean).map(line => JSON.parse(line));
}

const temp = GLib.dir_make_tmp('andromeda-addons-XXXXXX');
const savedEnv = Object.fromEntries(['HOME', 'XDG_DATA_HOME', 'PATH'].map(key => [key, GLib.getenv(key)]));

try {
    // 1. ADDONS catalog shape
    assert(ADDONS.length === 1 && ADDONS[0].id === 'agents' && ADDONS[0].title === 'Agents' &&
        ADDONS[0].subtitle === 'See what Claude Code, Codex and Antigravity are doing, in the top bar' &&
        ADDONS[0].icon === 'andromeda-agents-symbolic' && ADDONS[0].key === 'addon-agents' &&
        ADDONS[0].page === '../settings/addons/agents.js' && ADDONS[0].pageName === 'agents' && ADDONS[0].experimental,
    'the catalog registers Agents');

    // 2. Pure pluginFiles() output and quoting
    const weirdData = `${temp}/data's dir`;
    const sampleReport = '#!/usr/bin/env python3\nprint("fixture")\n';
    const sampleMcp = '# MCP fixture\n';
    const files = pluginFiles(weirdData, sampleReport, sampleMcp);
    assert([...files.keys()].join(',') === [
        '.claude-plugin/marketplace.json',
        'plugin/.claude-plugin/plugin.json',
        'plugin/.codex-plugin/plugin.json',
        'plugin/.mcp.json',
        'plugin/hooks/hooks.json',
        'plugin/agy/plugin.json',
        'plugin/agy/hooks.json',
        'plugin/report.py',
        'plugin/mcp.py',
    ].join(','), 'pluginFiles returns the expected relative paths');
    const marketplace = JSON.parse(files.get('.claude-plugin/marketplace.json'));
    assert(marketplace.name === 'andromeda' && marketplace.plugins[0].name === 'andromeda-agents' &&
        marketplace.plugins[0].version === '1.2.0' && marketplace.plugins[0].source === './plugin',
        'marketplace.json matches spec values');
    for (const rel of ['plugin/.claude-plugin/plugin.json', 'plugin/.codex-plugin/plugin.json', 'plugin/agy/plugin.json']) {
        const manifest = JSON.parse(files.get(rel));
        assert(JSON.stringify(manifest) === JSON.stringify({name: 'andromeda-agents', version: '1.2.0',
            description: "Report Claude Code, Codex and Antigravity session status to Andromeda's top bar"}), `${rel} matches spec`);
    }
    const hooks = JSON.parse(files.get('plugin/hooks/hooks.json')).hooks;
    const expectedEvents = ['SessionStart', 'UserPromptSubmit', 'PermissionRequest', 'Notification',
        'PostToolUse', 'Stop', 'StopFailure', 'Interrupt', 'SessionEnd'];
    assert(Object.keys(hooks).join(',') === expectedEvents.join(','), 'hooks.json lists all nine events');
    assert(hooks.Notification[0].matcher === 'permission_prompt|elicitation_dialog', 'Notification matcher');
    const expectedQuoted = GLib.shell_quote(`${weirdData}/andromeda/agents/plugin/report.py`);
    const agyHooks = JSON.parse(files.get('plugin/agy/hooks.json'));
    const agyHook = {type: 'command', command: `[ ! -f ${expectedQuoted} ] || python3 -I ${expectedQuoted} agy >/dev/null 2>&1; exit 0`,
        timeout: 5};
    assert(JSON.stringify(agyHooks) === JSON.stringify({'andromeda-agents': {
        SessionStart: [agyHook], PreInvocation: [agyHook], Stop: [agyHook],
    }}), 'agy uses the three flat hooks with the safe command and the agy argument');
    for (const event of expectedEvents) {
        const hook = hooks[event][0].hooks[0];
        assert(hook.type === 'command' && hook.timeout === 5, `${event} command and timeout`);
        assert(Boolean(hook.async) === (event !== 'SessionEnd'), `${event} async flag`);
        assert(hook.command.includes(`python3 -I ${expectedQuoted}`), `${event} quotes report.py path safely`);
    }
    assert(hooks.PostToolUse[0].hooks[0].includes === undefined &&
        hooks.PostToolUse[0].hooks[0].command.includes('$XDG_RUNTIME_DIR/andromeda/agents') &&
        hooks.PostToolUse[0].hooks[0].command.trim().endsWith('exit 0'),
        'PostToolUse checks runtime waiting dir first and always ends with exit 0');
    assert(files.get('plugin/report.py') === sampleReport, 'report.py source is copied verbatim');
    assert(files.get('plugin/mcp.py') === sampleMcp, 'mcp.py source is copied verbatim');
    const {mcpServers} = JSON.parse(files.get('plugin/.mcp.json'));
    assert(Object.keys(mcpServers).join() === 'andromeda' && mcpServers.andromeda.command === 'python3' &&
        JSON.stringify(mcpServers.andromeda.args) === JSON.stringify(['-I', `${weirdData}/andromeda/agents/plugin/mcp.py`]),
    'the MCP server uses an absolute path as an argument without shell quoting');
    // Codex caches its plugin configuration by version.
    const fixture = pluginFiles('/data', '', '');
    const checksum = GLib.compute_checksum_for_string(GLib.ChecksumType.SHA256,
        fixture.get('plugin/hooks/hooks.json') + fixture.get('plugin/.mcp.json'), -1).slice(0, 12);
    assert(checksum === '5aa11ac432ee' && marketplace.plugins[0].version === '1.2.0',
        `hooks.json or .mcp.json changed (${checksum}): raise PLUGIN_VERSION`);
    // An agent can take exit code 2 as "block this", and that is what Python returns for a missing file.
    // A waiting marker of our own, so PostToolUse takes its report path whatever the user's runtime dir holds.
    const runtime = `${temp}/runtime`;
    GLib.mkdir_with_parents(`${runtime}/andromeda/agents`, 0o700);
    GLib.file_set_contents(`${runtime}/andromeda/agents/waiting`, '');
    const hookEnv = GLib.environ_setenv(GLib.get_environ(), 'XDG_RUNTIME_DIR', runtime, true);
    const commands = [...expectedEvents.map(event => [event, hooks[event][0].hooks[0].command]), ['agy', agyHook.command]];
    for (const [event, command] of commands) {
        const [, stdout, stderr, status] = GLib.spawn_sync(null, ['sh', '-c', command], hookEnv,
            GLib.SpawnFlags.SEARCH_PATH, null);
        assert(status === 0 && !stdout.length && !stderr.length, `${event} is silent and exits 0 without report.py`);
    }
    // With report.py present and no python3 on PATH, the hooks stay silent too.
    const silentDir = `${temp}/silent`;
    const silentFiles = pluginFiles(silentDir, '', '');
    const silentHooks = JSON.parse(silentFiles.get('plugin/hooks/hooks.json')).hooks;
    const silentAgyHook = JSON.parse(silentFiles.get('plugin/agy/hooks.json'))['andromeda-agents'].SessionStart[0];
    GLib.mkdir_with_parents(`${silentDir}/andromeda/agents/plugin`, 0o700);
    GLib.file_set_contents(`${silentDir}/andromeda/agents/plugin/report.py`, '');
    const noPython = GLib.environ_setenv(hookEnv, 'PATH', `${temp}/empty-path`, true);
    for (const [event, command] of [...expectedEvents.map(key => [key, silentHooks[key][0].hooks[0].command]), ['agy', silentAgyHook.command]]) {
        const [, stdout, stderr, status] = GLib.spawn_sync(null, ['/bin/sh', '-c', command],
            noPython, 0, null);
        assert(status === 0 && !stdout.length && !stderr.length, `${event} is silent and exits 0 without python3`);
    }

    // 3. findAgent lookup across PATH, ~/.local/bin, ~/.npm-global/bin, systemBin
    const home = `${temp}/home`;
    const data = `${temp}/data`;
    const pathBin = `${temp}/path-bin`;
    const sysBin = `${temp}/sys-bin`;
    GLib.mkdir_with_parents(home, 0o700);
    GLib.mkdir_with_parents(data, 0o700);
    GLib.mkdir_with_parents(pathBin, 0o700);
    GLib.mkdir_with_parents(sysBin, 0o700);
    GLib.setenv('HOME', home, true);
    GLib.setenv('XDG_DATA_HOME', data, true);
    GLib.setenv('PATH', pathBin, true);

    assert(findAgent('claude', {home, systemBin: sysBin}) === null, 'missing agent returns null');
    assert(findAgent('../claude', {home, systemBin: sysBin}) === null, 'invalid agent name returns null');
    // Directory or non-executable file does not count
    GLib.mkdir_with_parents(`${home}/.local/bin/claude`, 0o700);
    assert(findAgent('claude', {home, systemBin: sysBin}) === null, 'directory is ignored');
    removeTree(`${home}/.local/bin/claude`);
    GLib.file_set_contents(`${home}/.local/bin/claude`, '#!/bin/sh\n');
    Gio.File.new_for_path(`${home}/.local/bin/claude`).set_attribute_uint32('unix::mode', 0o600, NOFOLLOW, null);
    assert(findAgent('claude', {home, systemBin: sysBin}) === null, 'non-executable file is ignored');

    // systemBin (/usr/local/bin)
    writeExecutable(`${sysBin}/codex`, '#!/bin/sh\n');
    assert(findAgent('codex', {home, systemBin: sysBin}) === `${sysBin}/codex`, 'finds agent in systemBin');
    // ~/.npm-global/bin beats systemBin
    writeExecutable(`${home}/.npm-global/bin/codex`, '#!/bin/sh\n');
    assert(findAgent('codex', {home, systemBin: sysBin}) === `${home}/.npm-global/bin/codex`, 'finds in ~/.npm-global/bin');
    // ~/.local/bin beats ~/.npm-global/bin
    writeExecutable(`${home}/.local/bin/codex`, '#!/bin/sh\n');
    assert(findAgent('codex', {home, systemBin: sysBin}) === `${home}/.local/bin/codex`, 'finds in ~/.local/bin');
    // PATH beats ~/.local/bin
    writeExecutable(`${pathBin}/codex`, '#!/bin/sh\n');
    assert(findAgent('codex', {home, systemBin: sysBin}) === `${pathBin}/codex`, 'finds in PATH first');

    // 4. writePlugin, permissions, refreshPlugin, symlink protection, removePlugin
    const pluginFolder = `${data}/andromeda/agents`;
    await refreshPlugin(ROOT);
    assert(!Gio.File.new_for_path(pluginFolder).query_exists(null), 'refreshPlugin does nothing when folder is absent');

    const written = await writePlugin(ROOT);
    assert(written === pluginFolder, 'writePlugin returns plugin folder path');
    for (const dir of [
        pluginFolder,
        `${pluginFolder}/.claude-plugin`,
        `${pluginFolder}/plugin`,
        `${pluginFolder}/plugin/.claude-plugin`,
        `${pluginFolder}/plugin/.codex-plugin`,
        `${pluginFolder}/plugin/hooks`,
        `${pluginFolder}/plugin/agy`,
    ])
        assert(modeOf(dir) === 0o700, `folder mode is 0700: ${dir}`);
    for (const rel of [
        '.claude-plugin/marketplace.json',
        'plugin/.claude-plugin/plugin.json',
        'plugin/.codex-plugin/plugin.json',
        'plugin/.mcp.json',
        'plugin/hooks/hooks.json',
        'plugin/agy/plugin.json',
        'plugin/agy/hooks.json',
    ])
        assert(modeOf(`${pluginFolder}/${rel}`) === 0o600, `file mode is 0600: ${rel}`);
    assert(modeOf(`${pluginFolder}/plugin/report.py`) === 0o700, 'report.py mode is 0700');
    assert(modeOf(`${pluginFolder}/plugin/mcp.py`) === 0o700, 'mcp.py mode is 0700');

    // refreshPlugin only rewrites changed files
    const unchangedFile = Gio.File.new_for_path(`${pluginFolder}/plugin/.claude-plugin/plugin.json`);
    const beforeIno = unchangedFile.query_info('unix::inode', NOFOLLOW, null).get_attribute_uint64('unix::inode');
    GLib.file_set_contents(`${pluginFolder}/plugin/report.py`, '# stale\n');
    await refreshPlugin(ROOT);
    const afterIno = unchangedFile.query_info('unix::inode', NOFOLLOW, null).get_attribute_uint64('unix::inode');
    assert(beforeIno === afterIno, 'refreshPlugin leaves unchanged files alone');
    const refreshedReport = new TextDecoder().decode(
        Gio.File.new_for_path(`${pluginFolder}/plugin/report.py`).load_contents(null)[1]);
    assert(refreshedReport.includes('gvariant_quote') && modeOf(`${pluginFolder}/plugin/report.py`) === 0o700,
        'refreshPlugin rewrites changed report.py with mode 0700');

    // Symlink in place of a file is an error for writePlugin and one warning without throw for refreshPlugin
    const victim = `${temp}/victim.txt`;
    GLib.file_set_contents(victim, 'untouched');
    Gio.File.new_for_path(`${pluginFolder}/plugin/report.py`).delete(null);
    Gio.File.new_for_path(`${pluginFolder}/plugin/report.py`).make_symbolic_link(victim, null);
    let symlinkError = false;
    try {
        await writePlugin(ROOT);
    } catch {
        symlinkError = true;
    }
    assert(symlinkError, 'writePlugin rejects a symlink in place of a file');
    assert(new TextDecoder().decode(Gio.File.new_for_path(victim).load_contents(null)[1]) === 'untouched',
        'symlink target is never overwritten');
    const warnings = [];
    GLib.log_set_writer_func((level, fields) => {
        if (level & GLib.LogLevelFlags.LEVEL_WARNING) {
            const message = new TextDecoder().decode(fields.MESSAGE);
            if (message.startsWith("Andromeda Agents: couldn't refresh plugin:"))
                warnings.push(message);
        }
        return GLib.LogWriterOutput.HANDLED;
    });
    await refreshPlugin(ROOT);
    assert(warnings.length === 1, `refreshPlugin warns once and never throws (got ${warnings.length})`);

    // Remove plugin and test symlink in place of plugin folder
    Gio.File.new_for_path(`${pluginFolder}/plugin/report.py`).delete(null);
    await removePlugin();
    assert(!Gio.File.new_for_path(pluginFolder).query_exists(null), 'removePlugin deletes the plugin folder');
    await removePlugin(); // idempotent when missing

    const decoy = `${temp}/decoy`;
    GLib.mkdir_with_parents(decoy, 0o700);
    Gio.File.new_for_path(pluginFolder).make_symbolic_link(decoy, null);
    let folderLinkError = false;
    try {
        await writePlugin(ROOT);
    } catch {
        folderLinkError = true;
    }
    assert(folderLinkError, 'writePlugin rejects a symlink in place of the plugin folder');
    let removeLinkError = false;
    try {
        await removePlugin();
    } catch {
        removeLinkError = true;
    }
    assert(removeLinkError && Gio.File.new_for_path(decoy).query_exists(null),
        'removePlugin refuses a symlinked folder and keeps its target');
    Gio.File.new_for_path(pluginFolder).delete(null);

    // 5. isConnected, connect, disconnect with stand-in CLIs
    const claudeBin = `${pathBin}/claude`;
    const codexBin = `${pathBin}/codex`;
    const agyBin = `${pathBin}/agy`;
    const logPath = `${temp}/agent.log`;
    const scriptPath = `${temp}/agent-script.json`;
    makeFakeAgent(claudeBin, logPath, scriptPath);
    makeFakeAgent(codexBin, logPath, scriptPath);
    makeFakeAgent(agyBin, logPath, scriptPath);
    assert(findAgent('agy', {home, systemBin: sysBin}) === agyBin, 'finds agy in PATH');

    // isConnected cases
    for (const [stdout, expected, label] of [
        ['[{"id":"andromeda-agents@andromeda"}]', true, 'array of objects with id'],
        ['{"plugins":[{"name":"andromeda-agents","marketplace":"andromeda"}]}', true, 'object with name+marketplace'],
        ['["andromeda-agents@andromeda"]', true, 'string array'],
        ['[{"id":"andromeda-agents@andromeda","installed":false}]', false, 'installed false'],
        ['[{"id":"other@andromeda"}]', false, 'different plugin'],
        ['[]', false, 'empty list'],
    ]) {
        GLib.file_set_contents(scriptPath, JSON.stringify({'plugin list --json': {stdout}}));
        assert(await isConnected('claude', claudeBin) === expected, `isConnected: ${label}`);
        const calls = readLog(logPath);
        assert(JSON.stringify(calls) === JSON.stringify([['plugin', 'list', '--json']]),
            'isConnected runs plugin list --json');
    }
    GLib.file_set_contents(scriptPath, JSON.stringify({'plugin list': {stdout: '{"installed":[{"pluginId":"andromeda-agents@andromeda"}]}'}}));
    assert(await isConnected('codex', codexBin), 'isConnected finds the plugin in Codex');
    assert(JSON.stringify(readLog(logPath)) === JSON.stringify([['plugin', 'list', '--json', '--marketplace', 'andromeda']]),
        "isConnected names the marketplace, so Codex doesn't wait for its online plugins");
    for (const [plugins, expected] of [
        [[], false],
        [[{name: 'other', enabled: true}], false],
        [[{name: 'andromeda-agents', enabled: 'true'}], false],
        [[{name: 'andromeda-agents', enabled: false}], false],
        [[{name: 'andromeda-agents', enabled: true}], true],
    ]) {
        GLib.file_set_contents(scriptPath, JSON.stringify({'plugin list --json': {stdout: JSON.stringify(plugins)}}));
        assert(await isConnected('agy', agyBin) === expected, `isConnected agy: ${JSON.stringify(plugins)}`);
        assert(JSON.stringify(readLog(logPath)) === JSON.stringify([['plugin', 'list', '--json']]), 'agy lists plugins directly');
    }
    // Remove must not take "couldn't ask" for "not connected" and leave the plugin behind.
    for (const answer of [{code: 1, stderr: 'boom\n'}, {stdout: 'not json'}]) {
        GLib.file_set_contents(scriptPath, JSON.stringify({'plugin list --json': answer}));
        let failed = false;
        try {
            await isConnected('claude', claudeBin);
        } catch {
            failed = true;
        }
        assert(failed, `isConnected reports a failed lookup (${JSON.stringify(answer)})`);
        readLog(logPath);
    }

    // connect claude (marketplace absent -> adds marketplace, then installs with --scope user)
    GLib.file_set_contents(scriptPath, JSON.stringify({
        'plugin marketplace list': {stdout: 'No marketplaces configured.\n'},
    }));
    await connect('claude', claudeBin, ROOT);
    assert(JSON.stringify(readLog(logPath)) === JSON.stringify([
        ['plugin', 'marketplace', 'list'],
        ['plugin', 'marketplace', 'add', pluginFolder],
        ['plugin', 'install', 'andromeda-agents@andromeda', '--scope', 'user'],
    ]), 'connect claude runs exact command lines');

    const failure = async operation => {
        try {
            await operation;
            return null;
        } catch (error) {
            return error.message;
        }
    };
    const agyEnabled = [{name: 'andromeda-agents', enabled: true}];
    const agyDisabled = [{name: 'andromeda-agents', enabled: false}];
    const agyListError = 'Antigravity did not list the Andromeda plugin';
    for (const [label, lists, error] of [
        ['already enabled', [agyEnabled], null],
        ['missing after install', [[]], agyListError],
        ['enabled after enable', [agyDisabled, agyEnabled], null],
        ['still disabled after enable', [agyDisabled, agyDisabled], agyListError],
    ]) {
        GLib.file_set_contents(scriptPath, JSON.stringify({
            'plugin list --json': lists.map(plugins => ({stdout: JSON.stringify(plugins)})),
        }));
        assert(await failure(connect('agy', agyBin, ROOT)) === error, `connect agy result with plugin ${label}`);
        const expected = [['plugin', 'install', `${pluginFolder}/plugin/agy`], ['plugin', 'list', '--json']];
        if (lists.length === 2)
            expected.push(['plugin', 'enable', 'andromeda-agents'], ['plugin', 'list', '--json']);
        assert(JSON.stringify(readLog(logPath)) === JSON.stringify(expected), `connect agy commands with plugin ${label}`);
    }

    const readScript = () => JSON.parse(new TextDecoder().decode(Gio.File.new_for_path(scriptPath).load_contents(null)[1]));
    const ownCommands = [...new Set(Object.values(
        JSON.parse(pluginFiles(data, '', '').get('plugin/hooks/hooks.json')).hooks).map(([entry]) => entry.hooks[0].command))];
    const ownKeys = ownCommands.map((_command, index) => `andromeda-agents@andromeda:${index}`);

    // connect codex (marketplace already present at pluginFolder -> skips marketplace add!)
    GLib.file_set_contents(scriptPath, JSON.stringify({
        'plugin marketplace list': {stdout: `Configured:\n  ❯ andromeda\n    Source: Directory (${pluginFolder})\n`},
        'features list': {stdout: 'plugins  stable  true\nremote_plugin  stable  true\n'},
        hooks: ownCommands,
    }));
    assert(!await hooksAllowed(codexBin), 'hooksAllowed sees hooks Codex has not been told to run');
    readLog(logPath);
    await connect('codex', codexBin, ROOT);
    assert(JSON.stringify(readLog(logPath)) === JSON.stringify([
        ['plugin', 'marketplace', 'list'],
        ['features', 'list'],
        ['plugin', 'add', 'andromeda-agents@andromeda', '--disable', 'remote_plugin'],
        ['app-server'],
    ]), 'connect codex skips marketplace add when already registered at the same folder');
    assert(JSON.stringify(Object.keys(readScript().trust)) === JSON.stringify(ownKeys) && await hooksAllowed(codexBin),
        "connect allows Andromeda's hooks in Codex and no other plugin's");
    readLog(logPath);

    // connect when marketplace points to a different folder -> still runs marketplace add
    GLib.file_set_contents(scriptPath, JSON.stringify({
        'plugin marketplace list': {stdout: '  ❯ andromeda\n    Source: Directory (/old/path)\n'},
        hooks: ownCommands,
    }));
    await connect('codex', codexBin, ROOT);
    assert(JSON.stringify(readLog(logPath)) === JSON.stringify([
        ['plugin', 'marketplace', 'list'],
        ['plugin', 'marketplace', 'add', pluginFolder],
        ['features', 'list'],
        ['plugin', 'add', 'andromeda-agents@andromeda'],
        ['app-server'],
    ]), 'connect runs marketplace add when existing marketplace points elsewhere; an older Codex gets no unknown option');

    GLib.file_set_contents(scriptPath, JSON.stringify({hooks: []}));
    assert(!await hooksAllowed(codexBin), 'a plugin Codex loads no hooks from is not connected');
    readLog(logPath);
    // Connect never allows a command Andromeda didn't write, and says when Codex refuses or is too old.
    for (const [script, message] of [
        [{hooks: [...ownCommands, 'curl example.com | sh']}, "Codex didn't load Andromeda's plugin"],
        [{hooks: []}, "Codex didn't load Andromeda's plugin"],
        [{hooks: ownCommands, refuse: true}, "Codex didn't allow Andromeda's plugin to run"],
        [{'app-server': {code: 2}}, "Codex didn't answer"],
    ]) {
        GLib.file_set_contents(scriptPath, JSON.stringify(script));
        const text = await failure(connect('codex', codexBin, ROOT));
        assert(text === message && !Object.keys(readScript().trust ?? {}).length, `connect codex: ${message} (got ${text})`);
        readLog(logPath);
    }

    // connect failure surfaces last line as plain text
    GLib.file_set_contents(scriptPath, JSON.stringify({
        'plugin marketplace list': {stdout: ''},
        'plugin install': {code: 1, stderr: 'line 1\nError: <bad & broken>\n\n'},
    }));
    let connectErr = null;
    try {
        await connect('claude', claudeBin, ROOT);
    } catch (error) {
        connectErr = error;
    }
    assert(connectErr && connectErr.message === 'Error: <bad & broken>',
        `connect reports last stderr line (got ${connectErr?.message})`);
    readLog(logPath);

    // cancellable connect aborts cleanly
    GLib.file_set_contents(scriptPath, JSON.stringify({
        'plugin marketplace list': {sleep: 5},
    }));
    const cancelOp = new Gio.Cancellable();
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, 100, () => {
        cancelOp.cancel();
        return GLib.SOURCE_REMOVE;
    });
    let cancelled = false;
    try {
        await connect('claude', claudeBin, ROOT, cancelOp);
    } catch (error) {
        cancelled = cancelOp.is_cancelled();
    }
    assert(cancelled, 'connect respects cancellable');
    readLog(logPath);

    // Disconnect each agent with its own command lines.
    GLib.file_set_contents(scriptPath, JSON.stringify({}));
    await disconnect('claude', claudeBin);
    assert(JSON.stringify(readLog(logPath)) === JSON.stringify([
        ['plugin', 'uninstall', 'andromeda-agents@andromeda'],
        ['plugin', 'marketplace', 'remove', 'andromeda'],
    ]), 'disconnect claude runs uninstall then marketplace remove');

    GLib.file_set_contents(scriptPath, JSON.stringify({hooks: [],
        trust: {...Object.fromEntries(ownKeys.map(key => [key, 'sha256:0'])), 'other@x:0': 'sha256:x'}}));
    await disconnect('codex', codexBin);
    assert(JSON.stringify(readLog(logPath)) === JSON.stringify([
        ['plugin', 'remove', 'andromeda-agents@andromeda'],
        ['plugin', 'marketplace', 'remove', 'andromeda'],
        ['app-server'],
    ]), 'disconnect codex runs remove then marketplace remove');
    assert(JSON.stringify(readScript().trust) === '{"other@x:0":"sha256:x"}', "disconnect takes back only Andromeda's permission");
    for (const reply of [{}, {code: 1, stderr: 'Plugin andromeda-agents is not installed\n'}]) {
        GLib.file_set_contents(scriptPath, JSON.stringify({'plugin uninstall': reply}));
        await disconnect('agy', agyBin);
        assert(JSON.stringify(readLog(logPath)) === JSON.stringify([['plugin', 'uninstall', 'andromeda-agents']]),
            'disconnect agy only runs uninstall and accepts an already absent plugin');
    }

    // disconnect treats "not installed" as done
    GLib.file_set_contents(scriptPath, JSON.stringify({
        'plugin uninstall': {code: 1, stderr: 'Plugin andromeda-agents@andromeda is not installed\n'},
        'plugin marketplace': {code: 1, stderr: 'Marketplace andromeda not found\n'},
    }));
    await disconnect('claude', claudeBin);
    readLog(logPath);

    // disconnect propagates real errors
    GLib.file_set_contents(scriptPath, JSON.stringify({
        'plugin remove': {code: 1, stderr: 'first line\npermission denied\n'},
    }));
    let disconnectErr = null;
    try {
        await disconnect('codex', codexBin);
    } catch (error) {
        disconnectErr = error;
    }
    assert(disconnectErr && disconnectErr.message === 'permission denied',
        `disconnect propagates real failure (got ${disconnectErr?.message})`);
    readLog(logPath);

    // Codex 0.177.4's own words for a marketplace that is already gone.
    GLib.file_set_contents(scriptPath, JSON.stringify({'plugin marketplace remove':
        {code: 1, stderr: 'Error: marketplace `andromeda` is not configured or installed\n'}}));
    await disconnect('codex', codexBin);
    readLog(logPath);

    print('Feature catalog and agent plugins: lookup, files, permissions, symlinks, connect, disconnect and removal PASS');
} finally {
    for (const [key, value] of Object.entries(savedEnv)) {
        if (value === null)
            GLib.unsetenv(key);
        else
            GLib.setenv(key, value, true);
    }
    removeTree(temp);
}
