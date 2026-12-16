import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {io} from '../lib/desktopStore.js';
import {selectionStatus} from '../lib/rewrite.js';

let Meta;
try {
    ({default: Meta} = await import('gi://Meta'));
} catch {
    print('SKIP: Mutter typelib is unavailable for the rewrite clipboard test');
}

function check(condition, message) {
    if (!condition)
        throw new Error(message);
}

if (Meta) {
    const {snapshotClipboard, restoreClipboard} = await import('../lib/clipboardPaste.js');
    const entries = new Map([['text/plain;charset=utf-8', 'Original'], ['UTF8_STRING', 'Original']]);
    let changed, changeMime, unclipped;
    const selection = {
        connect(_name, callback) { changed = callback; return 1; },
        disconnect() { changed = null; },
        get_mimetypes() { return [...entries.keys()]; },
        transfer_async(type, mime, _limit, stream, _cancellable, callback) {
            stream.write_all(new TextEncoder().encode(entries.get(mime)), null);
            if (mime === changeMime)
                changed(this, type);
            callback(this, {});
        },
        transfer_finish() {},
        unset_owner(type, owner) { unclipped = [type, owner]; },
    };
    const {valid, owner} = await snapshotClipboard(selection, null);
    const mime = 'text/plain;charset=utf-8';
    check(valid && changed === null && owner.get_mimetypes().join() === mime, 'plain text aliases snapshot as UTF-8');
    const stream = await io(owner, 'read_async', 'read_finish', mime, null);
    check(new TextDecoder().decode(stream.read_bytes(100, null).get_data()) === 'Original', 'restore original text');
    changeMime = mime;
    check(!(await snapshotClipboard(selection, null)).valid, 'clipboard changes during snapshot invalidate it');
    changeMime = null;
    entries.set('text/html', '<b>Original</b>');
    check(!(await snapshotClipboard(selection, null)).valid, 'leave a rich multi-format clipboard alone');
    entries.delete(mime);
    entries.delete('UTF8_STRING');
    const rich = await snapshotClipboard(selection, null);
    check(rich.valid && rich.owner.get_mimetypes().join() === 'text/html', 'snapshot a single rich format');
    entries.clear();
    const empty = await snapshotClipboard(selection, null);
    check(empty.valid && empty.owner === null, 'snapshot an empty clipboard');
    let restored;
    const temporary = {is_active: () => true};
    restoreClipboard(selection, temporary, owner, value => { restored = value; });
    check(restored === owner, 'restore prior clipboard owner');
    restoreClipboard(selection, temporary, null, value => { restored = value; });
    check(restored.get_mimetypes().join() === 'application/x-andromeda-empty-clipboard' &&
        unclipped[0] === Meta.SelectionType.SELECTION_CLIPBOARD && unclipped[1] === restored,
    'clear the transient saved text before restoring an empty clipboard');
    unclipped = null;
    restoreClipboard(selection, {is_active: () => false}, null);
    check(!unclipped, 'a new clipboard owner wins');
    print('PASS: rewrite clipboard formats, empty clipboard and ownership changes');

    const directory = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
    const source = new TextDecoder().decode(directory.resolve_relative_path('lib/selectedText.js').load_contents(null)[1]);
    const St = {Clipboard: {get_default: () => ({get_mimetypes(type) {
        check(type === St.ClipboardType.PRIMARY, 'reads only primary selection MIME types');
        return selection.get_mimetypes();
    }})}, ClipboardType: {PRIMARY: 1}};
    const readPrimary = new Function('Gio', 'GLib', 'Meta', 'St', 'io', 'selectionStatus',
        source.slice(source.indexOf('const PRIMARY'), source.indexOf('// The search entry')) + '\nreturn readPrimary;')(
        Gio, GLib, Meta, St, io, selectionStatus);
    let transfers = 0;
    const transfer = selection.transfer_async;
    selection.transfer_async = (type, mime, limit, stream, cancellable, callback) => {
        check(type === Meta.SelectionType.SELECTION_PRIMARY && limit === 64 * 1024 &&
            !cancellable.is_cancelled(), 'primary-only bounded transfer');
        transfers++;
        transfer.call(selection, type, mime, limit, stream, cancellable, callback);
    };
    const read = () => readPrimary(selection, new Gio.Cancellable());
    entries.set('image/png', '');
    check((await read()).state === 'empty' && !transfers, 'non-text selection triggers no transfer');
    entries.set('UTF8_STRING', 'ignored alias');
    entries.set('text/plain;charset=utf-8', '  First\0 line\nSecond line  ');
    check((await read()).text === 'First\ufffd line\nSecond line', 'UTF-8 selection is decoded and trimmed with line breaks intact');
    entries.set('text/plain;charset=utf-8', '────');
    check((await read()).state === 'empty', 'the read drops punctuation-only selections');
    entries.set('text/plain;charset=utf-8', 'x'.repeat(64 * 1024));
    const capped = await read();
    check(capped.state === 'too-long' && !capped.text, 'a transfer at the cap is too long and discards its text');
    print('PASS: primary selection MIME order, decoding and limits');
}
