import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {deleteTree} from '../lib/desktopActions.js';
import {DesktopStore} from '../lib/desktopStore.js';
import {NotesModel, orphanNoteImages} from '../lib/notesModel.js';

let checks = 0;
function assert(value, message) { if (!value) throw new Error(message); checks++; }

const image = '12345678-1234-1234-1234-123456789abc.png';
const invalid = ['../image.png', 'picture.png', image.toUpperCase(), `${image}\n`, null];
const model = new NotesModel([{id: 'kept', image}, {id: 'legacy'}, ...invalid.map((name, id) => ({id: String(id), image: name}))]);
assert(model.get('kept').image === image, 'a valid image name loads');
assert(model.notes.slice(1).every(note => note.image === ''), 'legacy notes and invalid image names load without an image');
const created = model.create({title: 'Screenshot', image});
assert(created.image === image && model.text(created.id) === '', 'create keeps the image and the text stays empty');
assert(model.create({image: '../image.png'}).image === '', 'create rejects an invalid image name');
assert(!model.update(created.id, {image: ''}), 'an image-only update is a no-op');
model.update(created.id, {title: 'Renamed', image: '22222222-2222-2222-2222-222222222222.png'});
assert(created.title === 'Renamed' && created.image === image, 'editing another field does not replace the image');
assert(JSON.stringify(orphanNoteImages([image, 'orphan.png', 'other.PNG', 'readme.txt'], model.notes)) === '["orphan.png"]',
    'orphan candidates are unreferenced lowercase PNG names');
assert(orphanNoteImages([], []).length === 0, 'an empty directory has no orphans');

const directory = Gio.File.new_for_path(GLib.dir_make_tmp('andromeda-note-images-test-XXXXXX'));
const layout = directory.get_child('desktop.json');
const store = new DesktopStore(layout);
const images = store.noteDirectory;
const saveFile = name => {
    const file = images.get_child(name);
    file.replace_contents('fixture', null, false, Gio.FileCreateFlags.NONE, null);
    return file;
};
try {
    await store.load();
    assert(!store.loadFailed, 'a missing layout is a successful first load');
    images.make_directory(null);
    const kept = saveFile(image);
    const orphan = saveFile('orphan.png');
    const other = saveFile('other.txt');
    const nested = images.get_child('folder.png');
    nested.make_directory(null);
    const note = store.createNote(false, {title: 'Screenshot', image});
    assert(store.flush(), 'the image note can be saved');

    const loaded = await new DesktopStore(layout).load();
    assert(!loaded.loadFailed, 'a valid layout loads successfully');
    assert(loaded.notes.get(note.id).image === image && kept.query_exists(null), 'loading preserves the saved image reference and file');
    assert(!orphan.query_exists(null) && other.query_exists(null) && nested.query_exists(null),
        'the first load removes orphan PNGs and leaves other entries alone');
    const later = saveFile('later.png');
    await loaded.load();
    assert(later.query_exists(null), 'subsequent loads do not sweep the image directory again');
    await loaded.deleteNote(note.id);
    assert(!loaded.notes.get(note.id) && !kept.query_exists(null), 'deleting a note removes its copied image');
    const restored = await new DesktopStore(layout).load();
    assert(!restored.notes.get(note.id), 'deleting the note is persisted');

    const unreferenced = saveFile('unreferenced.png');
    layout.replace_contents('{invalid JSON', null, false, Gio.FileCreateFlags.NONE, null);
    const failed = await new DesktopStore(layout).load();
    assert(failed.loadFailed && unreferenced.query_exists(null), 'a corrupt layout reports failure and preserves images');
} finally {
    await deleteTree(directory, null);
}
print(`${checks} note image checks passed`);
