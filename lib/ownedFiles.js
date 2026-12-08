import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {deleteFile, io} from './appColors.js';

const NOFOLLOW = Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS;

export function info(file) {
    try {
        return file.query_info('standard::type,standard::is-symlink,standard::symlink-target', NOFOLLOW, null);
    } catch (error) {
        if (error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
            return null;
        throw error;
    }
}

// Trust the user-directory root, but never follow a linked parent below it.
export function checkParents(file, root) {
    const trustedRoot = Gio.File.new_for_path(root);
    const parent = file.get_parent();
    if (!parent || !file.has_prefix(trustedRoot))
        throw new Error(`Refusing to access a path outside its trusted root: ${file.get_path()}`);
    if (parent.equal(trustedRoot))
        return;
    checkParents(parent, root);
    if (info(parent)?.get_is_symlink())
        throw new Error(`Refusing to follow a symlink: ${parent.get_path()}`);
}

export function fixedFile(root, relative, shared = false) {
    const file = Gio.File.new_for_path(GLib.build_filenamev([root, relative]));
    checkParents(file, root);
    if (shared && info(file)?.get_is_symlink())
        throw new Error(`Refusing to edit a symlink: ${file.get_path()}`);
    return file;
}

export async function removeTree(file, root, preserve = []) {
    if (preserve.some(keep => file.equal(keep)))
        return;
    checkParents(file, root);
    const current = info(file);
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
                    // children.get_child keeps a non-UTF-8 name in Gio; get_name() would throw converting it.
                    await removeTree(children.get_child(child), root, preserve);
            } while (batch.length);
        } finally {
            await io(children, 'close_async', 'close_finish', GLib.PRIORITY_DEFAULT, null);
        }
        if (preserve.some(keep => keep.has_prefix(file) && info(keep)))
            return;
    }
    // GFile.delete removes a link itself, including a dangling link.
    checkParents(file, root);
    await deleteFile(file);
}
