// Run without a display or session bus: gjs -m tools/drawer-commands-test.js
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {appCommandLine, commandEnter, commandQuery, shellArgv, terminalPrefix} from '../lib/drawerCommands.js';

let checks = 0;
function equal(actual, expected, label) {
    if (JSON.stringify(actual) !== JSON.stringify(expected))
        throw new Error(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    checks++;
}

const installed = (...names) => name => names.includes(name) ? `/usr/bin/${name}` : null;
const find = installed('claude', 'who', 'w');
for (const [text, expected] of [
    ['claude', {command: 'claude', forced: false}],
    ['  claude --resume ', {command: 'claude --resume', forced: false}],
    ['Claude', null], ['clau', null], ['w', null], ['', null],
    ['> ll | head', {command: 'll | head', forced: true}],
    ['>claude', {command: 'claude', forced: true}],
    ['>', null], ['>  ', null], ['> ls\nrm x', null], ['claude\u001b', null],
])
    equal(commandQuery(text, find), expected, `query ${JSON.stringify(text)}`);

for (const [text, expected] of [
    ['claude', 'no-apps'], ['claude --resume', 'no-apps'], ['ls ~/x', 'no-apps'], ['code .', 'no-apps'],
    ['who is the president', 'never'], ['find flights', 'never'],
    ['reboot', 'never'], ['/usr/sbin/poweroff', 'never'], ['shutdown -h now', 'never'],
    ['> reboot', 'always'], ['> who is', 'always'],
])
    equal(commandEnter(text), expected, `Enter on ${text}`);

equal(terminalPrefix('ptyxis', '-x', installed('ptyxis', 'kgx')), ['ptyxis', '--'], 'known chosen terminal');
equal(terminalPrefix('/opt/myterm', '-x', name => name), ['/opt/myterm', '-x'], 'unknown chosen terminal');
equal(terminalPrefix('/opt/myterm', '', name => name), ['/opt/myterm'], 'no exec-arg');
equal(terminalPrefix('gone', '-x', installed('konsole', 'ptyxis')), ['ptyxis', '--'], 'fallback order');
equal(terminalPrefix('', '', installed('xdg-terminal-exec')), ['xdg-terminal-exec'], 'no argument needed');
equal(terminalPrefix('gone', '-x', () => null), null, 'no terminal');

// Launch through GIO, as the drawer does. The fake shell records what it would run.
const folder = GLib.dir_make_tmp('andromeda-commands-XXXXXX');
const shell = `${folder}/shell`;
const output = `${folder}/output`;
try {
    GLib.file_set_contents(shell, `#!/bin/sh\nprintf '%s|' "$@" >> '${output}'\n[ "$1" = -i ] && mv '${output}' '${output}.done'\nexit 1\n`);
    GLib.chmod(shell, 0o755);
    for (const command of ["printf '%s\\n' \"it's\" %U 100%", 'ls | (', 'echo "\\\\" $HOME']) {
        Gio.AppInfo.create_from_commandline(appCommandLine(shellArgv(command, shell)), null, Gio.AppInfoCreateFlags.NONE)
            .launch([], null);
        for (let tries = 0; tries < 200 && !GLib.file_test(`${output}.done`, GLib.FileTest.EXISTS); tries++)
            GLib.usleep(10000);
        equal(new TextDecoder().decode(GLib.file_get_contents(`${output}.done`)[1]), `-ic|${command}|-i|`, `runs ${command}`);
        GLib.unlink(`${output}.done`);
    }
} finally {
    for (const path of [shell, output, `${output}.done`])
        GLib.unlink(path);
    GLib.rmdir(folder);
}

print(`drawer-commands: ${checks} checks passed`);
