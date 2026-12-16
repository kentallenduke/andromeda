import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';

import {io} from './desktopStore.js';

const CLIPBOARD = Meta.SelectionType.SELECTION_CLIPBOARD;
const SNAPSHOT_LIMIT = 32 * 1024 * 1024;

const TEXT_TYPES = ['text/plain;charset=utf-8', 'UTF8_STRING', 'text/plain'];
const TEXT_ALIASES = new Set([...TEXT_TYPES, 'STRING', 'TEXT', 'COMPOUND_TEXT']);

export async function snapshotClipboard(selection, cancellable, preferred = null) {
    const types = [...new Set(selection.get_mimetypes(CLIPBOARD))];
    if (!types.length)
        return {valid: true, owner: null};
    // Mutter's in-memory source serves one format. A paste may keep equivalent
    // plain-text aliases as UTF-8, but must leave other multi-format copies intact.
    const mime = types.length === 1 ? types[0] : types.includes(preferred) ? preferred : types.every(type => TEXT_ALIASES.has(type)) &&
        TEXT_TYPES.find(type => types.includes(type));
    if (!mime)
        return {valid: false};
    let changed = false;
    const id = selection.connect('owner-changed', (_selection, type) => {
        if (type === CLIPBOARD)
            changed = true;
    });
    try {
        const stream = Gio.MemoryOutputStream.new_resizable();
        await io(selection, 'transfer_async', 'transfer_finish', CLIPBOARD, mime, SNAPSHOT_LIMIT + 1, stream, cancellable);
        stream.close(null);
        const bytes = stream.steal_as_bytes();
        if (changed || bytes.get_size() > SNAPSHOT_LIMIT)
            return {valid: false};
        return {valid: true, owner: Meta.SelectionSourceMemory.new(mime, bytes), mime, bytes};
    } catch {
        return {valid: false};
    } finally {
        selection.disconnect(id);
    }
}

export function restoreClipboard(selection, temporary, saved, setPrivateOwner) {
    if (!temporary.is_active())
        return;
    if (saved) {
        setPrivateOwner(saved);
    } else {
        // Discard Mutter's saved copy of the temporary text before unsetting.
        const empty = Meta.SelectionSourceMemory.new('application/x-andromeda-empty-clipboard', new GLib.Bytes([]));
        setPrivateOwner(empty);
        selection.unset_owner(CLIPBOARD, empty);
    }
}
