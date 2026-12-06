// No display, Shell or D-Bus: gjs -m tools/app-drawer-layout-test.js
import {
    MAX_FOLDER_APPS, UNNAMED_FOLDER, addToFolder, canPersistReconciledLayout, createFolder, isSorted, knownRecent, move, moveFolderApp,
    parseLayout, pushRecent, reconcile, removeFromFolder, renameFolder, renamedApps, resortAfterRename, serializeLayout, sortByName,
} from '../lib/drawerLayout.js';

function assert(condition, message) {
    if (!condition)
        throw new Error(message);
}

function equal(actual, expected, message) {
    const result = JSON.stringify(actual);
    const wanted = JSON.stringify(expected);
    assert(result === wanted, `${message}\nExpected ${wanted}\nReceived ${result}`);
}

const app = id => ({app: id});
const folder = (id, name, ...apps) => ({folder: id, name, apps});
const apps = (...ids) => ids.map(app);

function freezeLayout(entries) {
    for (const entry of entries) {
        if (entry.folder)
            Object.freeze(entry.apps);
        Object.freeze(entry);
    }
    return Object.freeze(entries);
}

{
    const group = folder('folder-1', '', 'a', 'b', 'c');
    const entries = freezeLayout([app('d'), group]);
    equal(moveFolderApp(entries, group.folder, 'a', 2), [app('d'), folder('folder-1', '', 'b', 'c', 'a')],
        'a folder member reorders without moving the folder');
    equal(moveFolderApp(entries, group.folder, 'd', 0), entries, 'only members can reorder within the folder');
    equal(renameFolder(entries, group.folder, '  My\t\n  Apps  ')[1].name, 'My Apps', 'rename collapses whitespace');
    equal(renameFolder(entries, group.folder, '  \t  '), entries, 'an all-whitespace name is empty');
    equal(renameFolder(entries, group.folder, '😀'.repeat(29))[1].name, '😀'.repeat(28),
        'folder names cap at 28 characters without splitting surrogate pairs');
    const full = freezeLayout([folder('folder-1', '', ...Array.from({length: MAX_FOLDER_APPS}, (_, i) => String(i))), app('d')]);
    equal(addToFolder(full, 'folder-1', 'd'), full, 'a full folder leaves the source app at its slot');
}

{
    for (const json of ['', '{', 'null', '{}', 'true', '"layout"'])
        equal(parseLayout(json), [], 'invalid or non-array JSON is empty');

    const stored = [
        null, 13, [], 'a', {}, {app: 13}, app(''),
        {app: 'ambiguous', folder: 'folder-8', name: '', apps: ['x', 'y']},
        {folder: 'folder-4', name: '', apps: 'a'},
        app('a'),
        folder('folder-1', 'Tools', 'a', 'b', 'b', 1, '', null, app('nested'), 'c'),
        app('c'),
        folder('folder-2', 'Only one', 'b', 'd', 'd'),
        folder('folder-3', 'Empty', 'a', 'd'),
        app('d'), app('e'),
    ];
    const repaired = [app('a'), folder('folder-1', 'Tools', 'b', 'c'), ...apps('d', 'e')];
    equal(parseLayout(JSON.stringify(stored)), repaired,
        'unknown entries and duplicates are removed in encounter order, and short folders collapse');
    const compact = '[{"app":"a"},{"folder":"folder-1","name":"Tools","apps":["b","c"]},{"app":"d"},{"app":"e"}]';
    equal(serializeLayout(freezeLayout(repaired)), compact, 'serialization is compact');
    equal(parseLayout(compact), repaired, 'canonical layouts round-trip');

    const duplicateIds = [folder('folder-1', '', 'a', 'b'), folder('folder-1', 'Other', 'c', 'd'),
        folder('folder-2', 'Later', 'e', 'f')];
    equal(parseLayout(serializeLayout(duplicateIds)), [duplicateIds[0], folder('folder-3', 'Other', 'c', 'd'),
        duplicateIds[2]], 'colliding folder IDs are repaired while preserving each group');

    for (const id of ['', 'folder-0', 'folder-01', 'folder-2-extra', 2, null]) {
        const storedFolder = folder(id, 'Tools', 'a', 'b');
        equal(parseLayout(serializeLayout([storedFolder])), [folder('folder-1', 'Tools', 'a', 'b')],
            `invalid folder ID ${JSON.stringify(id)} is replaced`);
    }
}

const names = new Map([
    ['a', 'Alpha'], ['b', 'Bravo'], ['c', 'Charlie'], ['d', 'Delta'], ['e', 'Echo'], ['f', 'Foxtrot'],
    ['eye', 'Eye of GNOME'], ['dropper', 'Eyedropper'], ['roller', 'File Roller'],
    ['shredder', 'File Shredder'], ['files', 'Files'],
    ['item-10', 'Item 10'], ['item-2', 'Item 2'], ['zulu-a', 'Zulu'], ['zulu-b', 'ZULU'],
    ['alpha', 'Alpha'], ['tango', 'Tango'], ['victor', 'Victor'],
    ['mpv', 'mpv'], ['toolblex', 'toolBLEx'],
]);
const nameOf = id => names.get(id);
const installed = (...ids) => Object.freeze(ids.map(id => Object.freeze({id, name: nameOf(id)})));
const compareEnglish = (a, b, idA, idB) =>
    a.localeCompare(b, 'en-US', {sensitivity: 'base', numeric: true}) || idA.localeCompare(idB, 'en-US');
const reverse = (a, b, idA, idB) => compareEnglish(b, a, idB, idA);

{
    const mixed = freezeLayout(apps('zulu-b', 'files', 'item-10', 'dropper', 'shredder', 'eye',
        'roller', 'zulu-a', 'item-2'));
    const sorted = apps('eye', 'dropper', 'roller', 'shredder', 'files', 'item-2', 'item-10', 'zulu-a', 'zulu-b');
    equal(sortByName(mixed, nameOf, compareEnglish), sorted,
        'Rev 12 word order, numeric names and ID ties for equal names');
    assert(isSorted(sorted, nameOf, compareEnglish), 'Rev 12 order is sorted');
    assert(!isSorted(mixed, nameOf, compareEnglish), 'a scrambled layout is unsorted');

    const withFolder = freezeLayout([app('a'), folder('folder-1', 'Delta', 'f', 'c', 'b'), app('e')]);
    assert(!isSorted(withFolder, nameOf, compareEnglish), 'out-of-order folder members make the layout unsorted');
    const sortedFolder = [app('a'), folder('folder-1', 'Delta', 'b', 'c', 'f'), app('e')];
    equal(sortByName(withFolder, nameOf, compareEnglish), sortedFolder, 'sorting orders the apps inside every folder');
    assert(isSorted(sortedFolder, nameOf, compareEnglish), 'the sorted folder and entries are in name order');
    const renamed = freezeLayout(renameFolder(sortedFolder, 'folder-1', 'Zen'));
    assert(!isSorted(renamed, nameOf, compareEnglish), 'a folder is ranked by its own name');
    equal(sortByName(renamed, nameOf, compareEnglish), [...apps('a', 'e'), renamed[1]],
        'a folder moves among apps by name');

    const reversed = [app('e'), folder('folder-1', 'Delta', 'f', 'c', 'b'), app('a')];
    equal(sortByName(withFolder, nameOf, reverse), reversed, 'sorting uses the supplied comparator at both levels');
    assert(isSorted(reversed, nameOf, reverse), 'the sorted check uses the supplied comparator at both levels');
}

{
    assert(isSorted(apps('a', 'missing', 'b'), nameOf), 'an unknown app is skipped when checking sorted order');
    assert(!isSorted(apps('b', 'missing', 'a'), nameOf), 'an unknown app does not hide a shuffled pair');
    assert(!isSorted([folder('folder-1', 'Tools', 'b', 'missing', 'a')], nameOf),
        'the sorted check also skips unknown members inside a folder');
}

{
    const unnamed = folder('folder-1', '', 'b', 'c');
    const entries = freezeLayout([app('alpha'), unnamed]);
    const sorted = [...apps('alpha', 'tango'), unnamed, app('victor')];
    equal(UNNAMED_FOLDER, 'Unnamed', 'the default folder label is exported for the UI');
    assert(isSorted(entries, nameOf, compareEnglish), 'an unnamed folder sorts after Alpha');
    equal(sortByName(freezeLayout([app('victor'), unnamed, ...apps('tango', 'alpha')]), nameOf, compareEnglish),
        sorted, 'sorting ranks an unnamed folder between Tango and Victor and keeps its stored name empty');
    equal(reconcile(entries, installed('victor', 'b', 'alpha', 'c', 'tango'), compareEnglish),
        {entries: sorted, changed: true}, 'new apps take their sorted places around an unnamed folder');
}

{
    for (const entries of [undefined, parseLayout('')]) {
        equal(reconcile(entries, installed('c', 'a', 'b', 'a'), compareEnglish),
            {entries: apps('a', 'b', 'c'), changed: true},
            'a missing or empty layout starts sorted with each installed app once');
    }

    const sorted = freezeLayout([app('a'), folder('folder-1', 'Delta', 'b', 'f')]);
    equal(reconcile(sorted, installed('e', 'f', 'c', 'b', 'a'), compareEnglish),
        {entries: [...apps('a', 'c'), sorted[1], app('e')], changed: true},
        'new apps take their sorted places around an existing folder');
    const drawerApps = ['f', 'a', 'b'].map(id => ({get_id: () => id, get_name: () => nameOf(id)}));
    equal(reconcile(sorted, drawerApps, compareEnglish), {entries: sorted, changed: false},
        'the filtered drawer app list in a different input order leaves the layout unchanged');

    const custom = freezeLayout([app('e'), folder('folder-1', 'Alpha', 'c', 'b'), app('a')]);
    equal(reconcile(custom, installed('f', 'e', 'd', 'c', 'b', 'a'), compareEnglish),
        {entries: [...apps('d', 'f'), ...custom], changed: true}, 'new apps are prepended in order to a custom layout');
    const customFolder = freezeLayout([app('a'), folder('folder-1', 'Bravo', 'f', 'c'), app('e')]);
    equal(reconcile(customFolder, installed('a', 'c', 'd', 'e', 'f'), compareEnglish),
        {entries: [app('d'), ...customFolder], changed: true}, 'a custom folder order also makes new apps go first');

    const removed = freezeLayout([app('a'), folder('folder-1', 'Tools', 'b', 'c', 'd'),
        app('e'), folder('folder-2', 'More tools', 'f', 'eye'), app('files')]);
    equal(reconcile(removed, installed('a', 'c', 'b', 'files'), compareEnglish),
        {entries: [app('a'), folder('folder-1', 'Tools', 'b', 'c'), app('files')], changed: true},
        'unavailable apps disappear from the grid and folders, and an emptied folder is dropped');
    equal(reconcile(removed, installed('a', 'd', 'files'), compareEnglish),
        {entries: apps('a', 'd', 'files'), changed: true}, 'a folder with one remaining app dissolves in place');
    equal(reconcile(freezeLayout(apps('f', 'a', 'd')), installed('a', 'c', 'd'), compareEnglish),
        {entries: apps('a', 'c', 'd'), changed: true}, 'new apps follow the surviving order after removals');
    equal(reconcile(freezeLayout(apps('e', 'a')), installed('a', 'b', 'c', 'e'), reverse),
        {entries: apps('e', 'c', 'b', 'a'), changed: true}, 'reconcile uses the supplied comparator for sorted insertion');
    equal(reconcile([], []), {entries: [], changed: false}, 'an empty app list needs no initial write');

    const newId = 'org.example.New.desktop';
    const stored = parseLayout(serializeLayout([folder(newId, 'Tools', 'a', 'b')]));
    const repaired = folder('folder-1', 'Tools', 'a', 'b');
    const newApp = app(newId);
    const reconciled = reconcile(stored, [...installed('a', 'b'), {id: newId, name: 'Victor'}], compareEnglish);
    equal(reconciled, {entries: [repaired, newApp], changed: true}, 'a repaired folder ID stays distinct from a new app');
    equal(move(reconciled.entries, newId, 0), [newApp, repaired], 'moving the newly installed app moves its own entry');
}

{
    const members = Array.from({length: MAX_FOLDER_APPS + 2}, (_, i) => `Member ${i + 1}`);
    const saved = serializeLayout([folder('folder-1', 'A Folder', 'uninstalled', ...members), app('Zulu')]);
    const stored = freezeLayout(parseLayout(saved));
    const visible = [...members, 'Between', 'Zulu'].map(id => ({id, name: id}));
    const repaired = [folder('folder-1', 'A Folder', ...members.slice(0, MAX_FOLDER_APPS)),
        ...apps(...members.slice(MAX_FOLDER_APPS), 'Between', 'Zulu')];
    equal(reconcile(stored, visible, compareEnglish), {entries: repaired, changed: true},
        'load repair filters missing members and places overflow immediately after the capped folder in saved order');
    equal(reconcile(parseLayout(serializeLayout(repaired)), visible, compareEnglish), {entries: repaired, changed: false},
        'a saved repair needs no further write');
}

{
    const stored = freezeLayout([app('e'), folder('folder-1', 'Tools', 'c', 'b'), app('a')]);
    const visible = installed('a', 'b', 'c', 'e');
    const empty = installed();
    equal(reconcile(stored, empty, compareEnglish), {entries: [], changed: true},
        'an empty filtered list can produce an empty grid while there is still a stored layout');
    assert(!canPersistReconciledLayout(false, empty), 'login must preserve the stored layout');
    assert(!canPersistReconciledLayout(false, visible), 'a partial list before initialization must never be written');
    assert(!canPersistReconciledLayout(true, empty), 'an empty filtered list must never be written');
    assert(canPersistReconciledLayout(true, visible), 'an initialized, nonempty list can be reconciled and written');

    const fresh = reconcile(parseLayout(''), installed('files', 'eye'), compareEnglish);
    const later = reconcile(fresh.entries, installed('toolblex', 'eye', 'mpv', 'files'), compareEnglish);
    equal(later.entries, apps('eye', 'files', 'mpv', 'toolblex'), 'later installs preserve alphabetical order on a fresh layout');
    assert(isSorted(later.entries, nameOf, compareEnglish), 'the alphabet scroller stays enabled after later installs');
}

{
    const existing = folder('folder-1', 'Existing', 'eye', 'files');
    const original = freezeLayout([...apps('a', 'b', 'c', 'd'), existing]);
    const created = freezeLayout(createFolder(original, 'c', 'a'));
    const newFolder = folder('folder-2', '', 'c', 'a');
    equal(created, [app('b'), newFolder, app('d'), existing],
        'creation replaces the target, keeps target first inside the folder and assigns a free ID');
    equal(createFolder(original, 'a', 'c', 'Tools'), [folder('folder-2', 'Tools', 'a', 'c'), ...apps('b', 'd'), existing],
        'creation also works when the dragged app follows the target');

    const added = freezeLayout(addToFolder(created, 'folder-2', 'b'));
    equal(added, [folder('folder-2', '', 'c', 'a', 'b'), app('d'), existing],
        'adding removes the top-level app and appends it to the folder');
    const renamed = freezeLayout(renameFolder(added, 'folder-2', 'My apps'));
    equal(renamed, [folder('folder-2', 'My apps', 'c', 'a', 'b'), app('d'), existing], 'rename changes only the folder name');
    equal(renameFolder(renamed, 'folder-2', ''), added, 'a name can be cleared');

    const removed = freezeLayout(removeFromFolder(renamed, 'folder-2', 'a', 1));
    const smaller = folder('folder-2', 'My apps', 'c', 'b');
    equal(removed, [smaller, ...apps('a', 'd'), existing], 'removal inserts an app at the given top-level position');
    equal(removeFromFolder(removed, 'folder-2', 'c', 99), [...apps('b', 'a', 'd'), existing, app('c')],
        'removal dissolves a one-member folder in place and clamps the new app to the end');
    equal(removeFromFolder(removed, 'folder-2', 'b', -5), [...apps('b', 'c', 'a', 'd'), existing],
        'removal clamps a negative destination to the start');

    equal(move(original, 'd', -99), [...apps('d', 'a', 'b', 'c'), existing], 'move clamps to the start');
    equal(move(original, 'a', 99), [...apps('b', 'c', 'd'), existing, app('a')], 'move clamps to the end');
    equal(move(original, 'folder-1', 1), [app('a'), existing, ...apps('b', 'c', 'd')], 'move supports folder IDs');
    equal(move(original, 'b', 2), [...apps('a', 'c', 'b', 'd'), existing], 'move uses the final index');

    for (const next of [move(original, 'eye', 1), createFolder(original, 'a', 'a'),
        createFolder(original, 'folder-1', 'a'), addToFolder(original, 'folder-1', 'eye'),
        addToFolder(original, 'missing', 'a'), removeFromFolder(original, 'folder-1', 'a', 0),
        renameFolder(original, 'missing', 'Tools')]) {
        assert(next !== original, 'an inapplicable edit still returns a new array');
        equal(next, original, 'an inapplicable edit preserves the entries');
    }
}

{
    const ids = Array.from({length: 14}, (_, index) => `app-${index}.desktop`);
    const known = new Set(ids);
    const list = Object.freeze(ids.slice(0, 12));
    assert(pushRecent(list, ids[0], known, 12) === list, 'launching the newest app requires no write');
    assert(pushRecent(list, 'hidden.desktop', known, 12) === list, 'an unknown launch leaves the list alone');
    equal(pushRecent(list, ids[3], known, 12), [ids[3], ...list.filter(id => id !== ids[3])],
        'relaunching an app moves it to the front without a duplicate');
    equal(pushRecent(list, ids[12], known, 12), [ids[12], ...list.slice(0, 11)],
        'a new launch drops the oldest item when the list reaches twelve');
    const stored = Object.freeze([ids[2], 'removed.desktop', ids[2], ids[0], ids[1], ids[3], ids[4]]);
    equal(knownRecent(stored, known, 4), [ids[2], ids[0], ids[1], ids[3]],
        'the visible slots use distinct known apps in saved order');
    equal(pushRecent(stored, ids[0], known, 12), [ids[0], ids[2], ids[1], ids[3], ids[4]],
        'a known launch repairs stale IDs and duplicates without mutating storage');
}

{
    const tips = 'org.gnome.Andromeda.Tips.desktop';
    const apps = [{id: 'files.desktop', name: 'Files'}, {id: tips, name: 'Explore'}, {id: 'zoom.desktop', name: 'Zoom'}];
    const names = new Map(apps.map(({id, name}) => [id, name]));
    const nameOf = id => names.get(id);
    const newAZ = [{app: tips}, {app: 'files.desktop'}, {app: 'zoom.desktop'}];
    const oldAZ = Object.freeze([{app: 'files.desktop'}, {app: tips}, {app: 'zoom.desktop'}]);
    equal(resortAfterRename(oldAZ, apps, [tips]), newAZ,
        'an A–Z layout saved while Explore was named Tips is re-sorted under the new name');
    equal(resortAfterRename(newAZ, apps, [tips]), null, 'an order that was not A–Z under the old name is the user’s own');
    equal(resortAfterRename([{app: 'zoom.desktop'}, {app: tips}, {app: 'files.desktop'}], apps, [tips]), null,
        'a custom order is left alone');
    equal(resortAfterRename([{app: 'files.desktop'}, {app: 'gone.desktop'}, {app: tips}], apps, [tips]), newAZ,
        'uninstalled apps are dropped and an app installed since joins the old A–Z order');
    equal(resortAfterRename([{app: 'files.desktop'}, {app: 'zoom.desktop'}], apps, [tips]), newAZ,
        'a layout saved before the app existed is still A–Z');
    equal(resortAfterRename([{app: 'zoom.desktop'}, {app: 'files.desktop'}], apps, [tips]), null,
        'new apps do not turn a custom order into A–Z');
    equal(resortAfterRename([], apps, [tips]), newAZ, 'an empty layout is A–Z');
    const folder = [{folder: 'folder-1', name: 'Andromeda', apps: ['files.desktop', tips]}, {app: 'zoom.desktop'}];
    equal(resortAfterRename(folder, apps, [tips]),
        [{folder: 'folder-1', name: 'Andromeda', apps: [tips, 'files.desktop']}, {app: 'zoom.desktop'}],
        'an A–Z folder is re-sorted too');
    equal(resortAfterRename([{folder: 'folder-1', name: 'Andromeda', apps: [tips, 'files.desktop']}, {app: 'zoom.desktop'}],
        apps, [tips]), null, 'a folder in its own order is left alone');
    equal(resortAfterRename([{app: tips}, {folder: 'folder-1', name: 'Zed', apps: ['files.desktop', 'gone.desktop']}],
        apps, [tips]), null, 'a folder that dissolves out of place reads as custom, as it does without a rename');
    equal(resortAfterRename(oldAZ, apps, []), null, 'without a pending rename only the current names count');
    const sorted = resortAfterRename(oldAZ, apps, [tips]);
    assert(!reconcile(sorted, apps).changed, 'the re-sorted layout needs no further reconciliation');
    equal(renamedApps(nameOf), [tips], 'Explore counts as renamed once its new name shows');
    for (const name of ['Tips', 'Tutorials', undefined]) {
        names.set(tips, name);
        equal(renamedApps(nameOf), [], `the rename waits while the launcher shows ${name}`);
    }
}

print('App drawer layout: repair, reconcile, sorting, folder edits, movement and recent apps PASS');
