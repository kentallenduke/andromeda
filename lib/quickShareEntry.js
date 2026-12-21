import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {quickShareTextSelection} from './quickShare.js';

export const MAX_QUICK_SHARE_FILES = 1000;
export class QuickShareSelectionError extends Error {}

let entry = null;
let request = null;

// The feature owns the send panel; callers only hand over local paths.
export function setQuickShareEntry(value) {
    cancelQuickShareRequest();
    entry = value;
}

export function cancelQuickShareRequest() {
    request?.cancel();
    request = null;
}

export function quickShareAvailable() {
    return entry !== null;
}

// Local paths for file URIs, or null when any of them can't be sent.
export function quickSharePaths(uris) {
    if (!Array.isArray(uris) || !uris.length || uris.length > MAX_QUICK_SHARE_FILES)
        return null;
    const paths = [];
    try {
        for (const uri of uris) {
            if (typeof uri !== 'string' || !uri.startsWith('file://') || /[\s?#\x00-\x1f\x7f]/u.test(uri))
                return null;
            const [path, host] = GLib.filename_from_uri(uri);
            if (host && host.toLowerCase() !== 'localhost')
                return null;
            paths.push(path);
        }
    } catch {
        return null;
    }
    return paths;
}

export async function shareQuickShareUris(uris) {
    // Refuse before busy(), which can bring a running send's panel forward.
    const paths = quickSharePaths(uris);
    return paths !== null && shareWithQuickShare(paths);
}

export function shareTextWithQuickShare(text, {keyboard = false} = {}) {
    if (!entry || request || entry.busy())
        return false;
    const selection = quickShareTextSelection(text);
    return selection !== null && entry.share(selection, keyboard);
}

// paths is a list, or a function that writes one file for this send and resolves to its path.
export async function shareWithQuickShare(paths, {keyboard = false, allowSelectedFileLinks = false} = {}) {
    const target = entry;
    let cancellable = null;
    try {
        if (!target || request || target.busy() || typeof paths !== 'function' && !validQuickSharePaths(paths))
            return false;
        cancellable = request = new Gio.Cancellable();
        if (typeof paths === 'function')
            paths = [await paths(cancellable)];
        const selection = await prepareQuickShareSelection(paths, cancellable, {allowSelectedFileLinks});
        return !cancellable.is_cancelled() && entry === target && await target.share(selection, keyboard);
    } catch {
        // File errors can contain private paths. Refuse the selection silently.
        return false;
    } finally {
        if (request === cancellable)
            request = null;
    }
}

function validQuickSharePaths(paths) {
    return Array.isArray(paths) && paths.length > 0 && paths.length <= MAX_QUICK_SHARE_FILES &&
        paths.every(path => typeof path === 'string' && GLib.path_is_absolute(path) && !path.includes('\0'));
}

const fileAttributes = 'standard::name,standard::type,standard::size';
const noFollow = Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS;
const priority = GLib.PRIORITY_DEFAULT;

function fileOperation(file, method, args) {
    return new Promise((resolve, reject) => {
        file[`${method}_async`](...args, (source, result) => {
            try {
                resolve(source[`${method}_finish`](result));
            } catch (error) {
                reject(error);
            }
        });
    });
}

// Collect the summary without blocking Shell. The daemon opens and validates the
// original selection again when sending.
export async function prepareQuickShareSelection(paths, cancellable,
    {allowSelectedFileLinks = false, mode = null} = {}) {
    if (!validQuickSharePaths(paths))
        throw new QuickShareSelectionError('Invalid selection');
    paths = [...paths];
    const files = [];
    let size = 0;
    let hasFolders = false;

    const addFile = (file, info) => {
        if (files.length >= MAX_QUICK_SHARE_FILES)
            throw new QuickShareSelectionError('Too many files');
        const bytes = info.get_size();
        size += bytes;
        if (!Number.isSafeInteger(bytes) || bytes < 0 || !Number.isSafeInteger(size))
            throw new QuickShareSelectionError('Invalid size');
        files.push(file.get_path());
    };
    const walk = async (directory, depth) => {
        if (depth > 64)
            throw new QuickShareSelectionError('Too many files');
        const entries = await fileOperation(directory, 'enumerate_children', [fileAttributes, noFollow, priority, cancellable]);
        try {
            for (;;) {
                const infos = await fileOperation(entries, 'next_files', [32, priority, cancellable]);
                if (!infos.length)
                    break;
                for (const info of infos) {
                    const file = entries.get_child(info);
                    if (info.get_file_type() === Gio.FileType.DIRECTORY)
                        await walk(file, depth + 1);
                    else if (info.get_file_type() === Gio.FileType.REGULAR)
                        addFile(file, info);
                }
            }
        } finally {
            await fileOperation(entries, 'close', [priority, null]);
        }
    };
    for (const path of paths) {
        const file = Gio.File.new_for_path(path);
        const info = await fileOperation(file, 'query_info', [fileAttributes, noFollow, priority, cancellable]);
        const type = info.get_file_type();
        if ((mode === 'files' && type === Gio.FileType.DIRECTORY) ||
            (mode === 'folders' && type !== Gio.FileType.DIRECTORY))
            throw new QuickShareSelectionError('Selection does not match the chooser mode');
        if (type === Gio.FileType.DIRECTORY) {
            hasFolders = true;
            await walk(file, 1);
        } else if (type === Gio.FileType.REGULAR) {
            addFile(file, info);
        } else if (allowSelectedFileLinks && type === Gio.FileType.SYMBOLIC_LINK) {
            const target = await fileOperation(file, 'query_info',
                [fileAttributes, Gio.FileQueryInfoFlags.NONE, priority, cancellable]);
            if (target.get_file_type() !== Gio.FileType.REGULAR)
                throw new QuickShareSelectionError('Invalid file type');
            addFile(file, target);
        } else {
            throw new QuickShareSelectionError('Invalid file type');
        }
    }
    if (!files.length)
        throw new QuickShareSelectionError('No files to share');
    return hasFolders ? {paths, size, files} : {paths, size};
}
