import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {deleteTree} from '../lib/desktopActions.js';
import {DesktopStore} from '../lib/desktopStore.js';

let checks = 0;
function assert(value, message) { if (!value) throw new Error(message); checks++; }

const directory = Gio.File.new_for_path(GLib.dir_make_tmp('andromeda-note-delete-test-XXXXXX'));
const store = new DesktopStore(directory.get_child('desktop.json'));
try {
    await store.load();
    const earlier = store.createNote(false, {text: 'Earlier note'});
    const image = '12345678-1234-1234-1234-123456789abc.png';
    const note = store.createNote(true, {title: 'Checklist with an image', image, color: 'coral'});
    store.updateNote(note.id, {text: '☑ Pick up apples\nCoffee', spans: [{start: 2, end: 6, style: 'bold'}]});
    const later = store.createNote(false, {text: 'Later note'});
    const widget = {type: 'widget', kind: 'note', config: {noteId: note.id}};
    store.items.push(widget);
    store.changed();
    const before = JSON.stringify(note);
    const quickNote = store.quickNote;
    const images = store.noteDirectory;
    images.make_directory(null);
    const png = images.get_child(image);
    png.replace_contents('fixture', null, false, Gio.FileCreateFlags.NONE, null);

    const taken = store.takeNote(note.id);
    assert(taken.index === 1 && taken.quickNoteId === note.id && taken.quickNote === quickNote,
        'take captures the original index and Quick note state');
    assert(!store.notes.get(note.id) && !store.items.includes(widget) && store.quickNoteId === earlier.id &&
        store.quickNote === earlier.text && png.query_exists(null), 'take removes the linked widget and keeps the image for Undo');
    assert(store.takeNote(note.id) === null, 'taking a missing note returns null');

    const added = store.createNote(false, {text: 'Added while Undo was available'});
    store.items.push(widget);
    store.restoreNote(taken);
    assert(store.notes.notes.map(item => item.id).join() === [earlier.id, note.id, later.id, added.id].join(),
        'restore inserts the note at its old index and preserves notes added in the meantime');
    assert(JSON.stringify(store.notes.get(note.id)) === before && note.checklist[0].checked && note.spans.length === 1,
        'restore preserves id, title, text, checklist, spans, color, image, and modified time');
    assert(store.quickNoteId === note.id && store.quickNote === quickNote && png.query_exists(null),
        'restore returns Quick note to its previous state and keeps the image');

    const shared = store.createNote(false, {image});
    const firstRemoval = store.takeNote(note.id);
    await store.discardNote(firstRemoval);
    assert(png.query_exists(null), 'committing a deletion keeps a PNG still referenced by another note');
    const held = store.takeNote(shared.id);
    const legacy = store.createNote(false, {image});
    await store.deleteNote(legacy.id);
    assert(png.query_exists(null), 'the existing deleteNote keeps a PNG held for Undo');
    await store.discardNote(held);
    assert(!png.query_exists(null), 'committing the last deletion removes the unreferenced image');
} finally {
    store.flush();
    await deleteTree(directory, null);
}
print(`${checks} note deletion checks passed`);
