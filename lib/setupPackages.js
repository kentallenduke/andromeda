import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {readTextWithEtag, writeText} from './appColors.js';
import {fixedFile, info} from './ownedFiles.js';

const recordFile = () => fixedFile(GLib.get_user_state_dir(), 'andromeda/installed-packages', true);
const packageNames = names => [...new Set(names.filter(name => /^[a-zA-Z0-9][a-zA-Z0-9+._-]*$/.test(name)))].sort();

export async function readInstalledPackages() {
    const state = GLib.get_user_state_dir();
    if (info(fixedFile(state, 'andromeda'))?.get_file_type() !== Gio.FileType.DIRECTORY)
        return [];
    const file = fixedFile(state, 'andromeda/installed-packages');
    if (info(file)?.get_file_type() !== Gio.FileType.REGULAR)
        return [];
    const {text} = await readTextWithEtag(file);
    return text === null ? [] : packageNames(text.split('\n'));
}

export async function recordInstalledPackages(names) {
    const file = recordFile();
    const {text, etag} = await readTextWithEtag(file);
    const packages = packageNames([...(text === null ? [] : text.split('\n')), ...names]);
    if (packages.length)
        await writeText(file, `${packages.join('\n')}\n`, etag);
}
