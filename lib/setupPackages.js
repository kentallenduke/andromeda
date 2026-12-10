import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {readTextWithEtag, writeText} from './appColors.js';
import {fixedFile, info} from './ownedFiles.js';

const installedNames = names => [...new Set(names.filter(name => /^[a-zA-Z0-9][a-zA-Z0-9+._-]*$/.test(name)))].sort();

async function readInstalled(record) {
    const state = GLib.get_user_state_dir();
    if (info(fixedFile(state, 'andromeda'))?.get_file_type() !== Gio.FileType.DIRECTORY)
        return [];
    const file = fixedFile(state, record);
    if (info(file)?.get_file_type() !== Gio.FileType.REGULAR)
        return [];
    const {text} = await readTextWithEtag(file);
    return text === null ? [] : installedNames(text.split('\n'));
}

async function recordInstalled(record, names) {
    const file = fixedFile(GLib.get_user_state_dir(), record, true);
    const {text, etag} = await readTextWithEtag(file);
    const installed = installedNames([...(text === null ? [] : text.split('\n')), ...names]);
    if (installed.length)
        await writeText(file, `${installed.join('\n')}\n`, etag);
}

export const readInstalledPackages = () => readInstalled('andromeda/installed-packages');
export const recordInstalledPackages = names => recordInstalled('andromeda/installed-packages', names);

export async function readInstalledFlatpaks() {
    try {
        return await readInstalled('andromeda/installed-flatpaks');
    } catch (error) {
        console.warn(`Could not read installed-flatpaks: ${error.message}`);
        return [];
    }
}

export const recordInstalledFlatpaks = ids => recordInstalled('andromeda/installed-flatpaks', ids);
