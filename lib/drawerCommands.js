import GLib from 'gi://GLib';

// Each terminal with the argument that comes before a command.
const TERMINALS = new Map([
    ['xdg-terminal-exec', null], ['ptyxis', '--'], ['kgx', '--'], ['gnome-terminal', '--'], ['konsole', '-e'],
    ['kitty', '--'], ['alacritty', '-e'], ['foot', '--'], ['wezterm', 'start'], ['xterm', '-e'],
]);
const POWER = new Set(['reboot', 'poweroff', 'halt', 'shutdown', 'systemctl', 'init', 'telinit']);

export function commandQuery(text, findProgram = GLib.find_program_in_path) {
    const query = text.trim();
    if (/\p{Cc}/u.test(query))
        return null;
    if (query.startsWith('>')) {
        const command = query.slice(1).trim();
        return command ? {command, forced: true} : null;
    }
    if (query.length < 2 || !findProgram(query.split(/\s/u, 1)[0]))
        return null;
    return {command: query, forced: false};
}

// Ordinary searches can start with a program's name, so Enter needs the text to look like a command.
export function commandEnter(text) {
    const query = text.trim();
    if (query.startsWith('>'))
        return 'always';
    const [program, argument] = query.split(/\s+/u);
    if (POWER.has(program.split('/').at(-1)))
        return 'never';
    return !argument || /^[-/~.]/u.test(argument) ? 'no-apps' : 'never';
}

export function terminalPrefix(exec, execArg, findProgram = GLib.find_program_in_path) {
    if (exec && findProgram(exec)) {
        const name = exec.split('/').at(-1);
        const argument = TERMINALS.has(name) ? TERMINALS.get(name) : execArg;
        return argument ? [exec, argument] : [exec];
    }
    for (const [name, argument] of TERMINALS) {
        if (findProgram(name))
            return argument ? [name, argument] : [name];
    }
    return null;
}

// The user's shell runs the command as a child, so the prompt still opens after an error or Ctrl+C.
export function shellArgv(command, shell) {
    return ['/bin/sh', '-c', 'trap : INT; "$1" -ic "$2"; exec "$1" -i', 'sh', shell, command];
}

// GIO reads % as a desktop entry field code.
export function appCommandLine(argv) {
    return argv.map(arg => GLib.shell_quote(arg.replaceAll('%', '%%'))).join(' ');
}
