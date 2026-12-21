import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {quickSharePaths, shareTextWithQuickShare, shareWithQuickShare} from './quickShareEntry.js';

const CREATE = Gio.FileCreateFlags.PRIVATE | Gio.FileCreateFlags.REPLACE_DESTINATION;

export function clipboardImageExtension(mime) {
    const known = {'image/jpeg': 'jpg', 'image/svg+xml': 'svg', 'image/x-icon': 'ico'};
    return (known[mime] ?? mime.split('/')[1].replace(/[^a-z0-9]/gu, '')) || 'img';
}

export function clipboardShareable(item) {
    if (item.sensitive)
        return false;
    if (item.type === 'text')
        return /\S/u.test(item.text);
    return item.type === 'image' || quickSharePaths(item.uris) !== null;
}

export function clipboardShareDirectory() {
    return Gio.File.new_for_path(`${GLib.get_user_runtime_dir()}/andromeda/clipboard-share`);
}

// Swoop Share sends files by path, so a copied image needs one. Only the last shared image is kept, in
// the memory-backed runtime folder. Connect holds its own open file once a send is prepared.
async function writeImage(item, directory, now, cancellable) {
    GLib.mkdir_with_parents(directory.get_path(), 0o700);
    const name = `Copied image ${now.format('%Y-%m-%d %H-%M-%S')}.${clipboardImageExtension(item.mime)}`;
    const entries = directory.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
    for (const info of entries)
        entries.get_child(info).delete(null);
    entries.close(null);
    const file = directory.get_child(name);
    await new Promise((resolve, reject) => {
        file.replace_contents_bytes_async(item.bytes, null, false, CREATE, cancellable, (source, result) => {
            try {
                resolve(source.replace_contents_finish(result));
            } catch (error) {
                reject(error);
            }
        });
    });
    return file.get_path();
}

export async function shareClipboardItem(item, {keyboard = false, directory = clipboardShareDirectory(),
    now = GLib.DateTime.new_now_local()} = {}) {
    if (!clipboardShareable(item))
        return false;
    if (item.type === 'text')
        return shareTextWithQuickShare(item.text, {keyboard});
    return shareWithQuickShare(item.type === 'image'
        ? cancellable => writeImage(item, directory, now, cancellable) : quickSharePaths(item.uris),
    {keyboard, allowSelectedFileLinks: true});
}
