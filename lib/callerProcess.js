import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {processStart} from './agentSessions.js';

export function processStat(pid) {
    try {
        return new TextDecoder().decode(GLib.file_get_contents(`/proc/${pid}/stat`)[1]);
    } catch {
        return '';
    }
}

export function processCgroup(pid) {
    try {
        return new TextDecoder().decode(GLib.file_get_contents(`/proc/${pid}/cgroup`)[1]);
    } catch {
        return '';
    }
}

export function processArgs(pid) {
    try {
        const stream = Gio.File.new_for_path(`/proc/${pid}/cmdline`).read(null);
        try {
            return new TextDecoder().decode(stream.read_bytes(4096, null).get_data()).split('\0');
        } finally {
            stream.close(null);
        }
    } catch {
        return [];
    }
}

export function callerProcesses(pid, mcpPath) {
    const processes = [];
    while (pid > 1 && processes.length < 32) {
        const stat = processStat(pid);
        const start = processStart(stat);
        if (start === null)
            break;
        const end = stat.lastIndexOf(')');
        const name = stat.slice(stat.indexOf('(') + 1, end);
        const [program = '', ...args] = processArgs(pid);
        const script = args.find(arg => !arg.startsWith('-'));
        // The Claude npm launcher can be a Node process whose first script is claude.
        const scriptName = script && script.slice(script.lastIndexOf('/') + 1);
        const nodeAgent = /(?:^|\/)(?:node|nodejs|bun|deno)$/.test(program) &&
            (scriptName === 'claude' || scriptName === 'codex');
        const mcp = /(?:^|\/)python3(?:\.\d+)?$/.test(program) && script === mcpPath;
        processes.push({pid, start, name, argv0: nodeAgent || mcp ? script : program});
        pid = Number(stat.slice(end + 1).trim().split(/\s+/)[1]);
    }
    return processes;
}
