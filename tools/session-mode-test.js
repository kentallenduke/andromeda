import Gio from 'gi://Gio';

import {isUserSession, normalizeSessionMode} from '../lib/sessionMode.js';

for (const [sessionMode, expected] of [
    [{currentMode: 'user', parentMode: null}, 'user'],
    [{currentMode: 'ubuntu', parentMode: 'user'}, 'user'],
    [{currentMode: 'unlock-dialog', parentMode: null}, 'unlock-dialog'],
    [{currentMode: 'gdm', parentMode: null}, 'gdm'],
    [{currentMode: 'unlock-dialog', parentMode: undefined}, 'unlock-dialog'],
]) {
    if (isUserSession(sessionMode) !== (expected === 'user') || normalizeSessionMode(sessionMode) !== expected)
        throw new Error(`Incorrect session check for ${sessionMode.currentMode} with parent ${sessionMode.parentMode}`);
}

const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const decoder = new TextDecoder();
const currentMode = String.raw`(?:\bcurrentMode\b|\[\s*['"]currentMode['"]\s*\])`;
const user = String.raw`['"\x60]user['"\x60]`;
const operator = String.raw`\s*[!=]==\s*`;
const receiver = String.raw`(?:[\w$]+\s*\??\.\s*)*(?:[\w$]+\s*)?`;
const directCheck = new RegExp(`${currentMode}${operator}${user}|${user}${operator}${receiver}${currentMode}`, 'u');

function scan(directory) {
    const entries = directory.enumerate_children('standard::name,standard::type', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
    try {
        for (let info; (info = entries.next_file(null));) {
            const name = info.get_name();
            const file = directory.get_child(name);
            const path = root.get_relative_path(file);
            if (name.startsWith('.') || name === 'node_modules' || path === 'tools' || path === 'wt' || path === 'lib/sessionMode.js')
                continue;
            if (info.get_file_type() === Gio.FileType.DIRECTORY) {
                scan(file);
            } else if (info.get_file_type() === Gio.FileType.REGULAR && /\.[cm]?js$/u.test(name)) {
                const source = decoder.decode(file.load_contents(null)[1]);
                const match = directCheck.exec(source);
                if (match) {
                    const line = source.slice(0, match.index).split('\n').length;
                    throw new Error(`${path}:${line} must use isUserSession()`);
                }
            }
        }
    } finally {
        entries.close(null);
    }
}

scan(root);
print('session-mode-test: PASS');
