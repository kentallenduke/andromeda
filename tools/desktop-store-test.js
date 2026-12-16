// No display, D-Bus, Desktop directory or dconf: gjs -m tools/desktop-store-test.js
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {DESKTOP_PITCH, arrange, toDisplay, fromDisplay, defaultLayout, placeDrives, DesktopStore, enumerate, freeCell, gridSize, legacyGridSize, io, keepBothName, overlaps,
    desktopHost, setDesktopHost, watchDesktop, isRegularFile, REGULAR_FILE_TIMEOUT} from '../lib/desktopStore.js';

let checks = 0;
function assert(value, message) {
    if (!value)
        throw new Error(message);
    checks++;
}
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
assert(DESKTOP_PITCH === 104, 'one shared 104dp desktop pitch');
for (const [width, height, expected] of [[1536, 822, [14, 7]], [1536, 960, [14, 8]],
    [1920, 1080, [18, 10]], [2560, 1440, [24, 13]], [1280, 720, [12, 6]],
    [136, 136, [1, 1]], [0, 0, [1, 1]], [5000, 5000, [24, 14]]]) {
    for (const scale of [1, 1.667])
        assert(equal(gridSize(Math.round(width * scale), Math.round(height * scale), width, height), expected),
            `fixed-pitch grid in ${width}x${height} logical area at framebuffer scale ${scale}`);
}
for (const [width, height, expected] of [[2560, 1600, [19, 12]], [1920, 1080, [15, 8]],
    [1600, 900, [13, 6]], [1366, 768, [11, 5]], [1280, 720, [10, 5]], [1920, 900, [13, 6]]])
    assert(equal(legacyGridSize(width, height), expected), `migration retains legacy counts for ${width}x${height}`);
assert(equal(legacyGridSize(2560, 1600, 1536, 900), [12, 7]), 'legacy laptop counts use the physical tier and logical area');
assert(equal(gridSize(2560, 1600, 1536, 900), [14, 8]), 'new counts ignore physical tiers');
const savedLayout = [{type: 'app', col: 15, row: 7}, {type: 'widget', col: 12, row: 4, w: 3, h: 2}];
const beforeGrowth = JSON.stringify(savedLayout);
assert(arrange(savedLayout, 19, 10).length === 2 && JSON.stringify(savedLayout) === beforeGrowth,
    'grid growth preserves saved app cells and widget spans');
const shrunken = arrange(savedLayout, 12, 7);
assert(shrunken.length === 2 && shrunken[0].col === 11 && shrunken[0].row === 6 &&
    shrunken[1].col === 9 && shrunken[1].row === 4 && JSON.stringify(savedLayout) === beforeGrowth,
    'grid shrink clamps only the display cells and retains stored positions and spans');
// Anchors cross the store boundary exactly once; pure layout never edits them.
for (const type of ['app', 'widget']) {
    for (const anchor of [undefined, 'start', 'end']) {
        for (const columns of [10, 12, 14]) {
            const item = {type, anchor, col: 2, row: 1, w: 4, h: 2};
            const before = JSON.stringify(item), display = toDisplay(item, columns);
            assert(display === (anchor === 'end' ? columns - (type === 'widget' ? 4 : 1) - 2 : 2) &&
                fromDisplay(item, display, columns) === 2 && JSON.stringify(item) === before,
            'both helpers preserve rows, spans and model state and round-trip columns');
        }
    }
}
{
    const items = [{type: 'app', anchor: 'end', col: 0, row: 0, follows: 'drives'},
        {type: 'place', anchor: 'end', col: 1, row: 2},
        {type: 'widget', anchor: 'end', col: 2, row: 3, w: 3, h: 2}];
    const before = JSON.stringify(items);
    for (const columns of [12, 14, 10, 14]) {
        const placed = arrange(items.map(item => ({...item, col: toDisplay(item, columns)})), columns, 8);
        assert(placed[0].col === columns - 1 && placed[1].col === columns - 2 && placed[2].col === columns - 5 &&
            JSON.stringify(items) === before, '12 → 14 → 10 → 14 keeps end offsets and follows unchanged');
    }
    const collision = [{type: 'app', anchor: 'start', col: 9, row: 0},
        {type: 'app', anchor: 'end', col: 0, row: 0, follows: 'drives'}];
    const saved = JSON.stringify(collision);
    for (const columns of [14, 10, 14]) {
        const placed = arrange(collision.map(item => ({...item, col: toDisplay(item, columns)})), columns, 4);
        assert(!overlaps(...placed) && placed[1].col === columns - 1 &&
            placed[1].row === (columns === 10 ? 1 : 0) && JSON.stringify(collision) === saved,
        'start/end collisions on narrow grids resolve for display and recover without persisting');
    }
}
const cells = Array.from({length: 5}, (_, col) => ({type: 'file', name: `${col}`, col, row: 0}));
assert(equal(freeCell(cells, 5, 3), {col: 0, row: 1}), 'first free cell scans row by row');
assert(equal(freeCell(cells, 5, 3, 1, 1, {fromRight: true}), {col: 4, row: 1}), 'right scan fills columns downward');
assert(equal(freeCell([{type: 'file', col: 2, row: 0}, {type: 'file', col: 2, row: 1}], 3, 2,
    1, 1, {fromRight: true}), {col: 1, row: 0}), 'full right column wraps left');
const rightOverflow = [{type: 'app', col: 1, row: 0}, {type: 'file', col: 1, row: 0}, {type: 'app', col: 1, row: 0}];
assert(equal(arrange(rightOverflow, 3, 2).map(({col, row}) => [col, row]), [[1, 0], [2, 0], [2, 1]]), 'icon overflow fills the right column downward');
const leftOverflow = [{type: 'file', col: 0, row: 0}, {type: 'file', col: 0, row: 0}];
assert(equal(arrange(leftOverflow, 3, 2, {fromRight: false}).map(({col, row}) => [col, row]), [[0, 0], [1, 0]]), 'arrange supports explicit row-major order');
for (const bazaar of [false, true]) {
    for (const software of [false, true]) {
        for (const settings of [false, true]) {
            const installed = new Set([bazaar && 'io.github.kolunmi.Bazaar.desktop', software && 'org.gnome.Software.desktop',
                settings && 'org.gnome.Settings.desktop', settings && 'org.gnome.Andromeda.Settings.desktop'].filter(Boolean));
            for (const documents of [null, '/home/test', '/home/test/.', '/home/test/Documents']) {
                const hasDocuments = documents === '/home/test/Documents';
                const seed = defaultLayout(id => {
                    assert(false, `the seed never looks up installed apps (${id})`);
                    return installed.has(id);
                }, '/home/test', documents);
                const widgets = seed.slice(0, 1), icons = seed.slice(1);
                assert(equal(icons.map(item => item.label ?? item.app),
                    ['My Computer', 'Home', ...(hasDocuments ? ['Documents'] : []), 'org.gnome.Andromeda.Settings.desktop']),
                `seed order, with no Software or Bazaar: Bazaar ${bazaar}, Software ${software}, Settings ${settings}, Documents ${documents}`);
                assert(equal(widgets.map(({type, kind, anchor, col, row, w, h, config}) => [type, kind, anchor, col, row, w, h, config]),
                    [['widget', 'up-next', 'start', 0, 0, 4, 5, {}]]) &&
                    icons[0].type === 'place' && icons[0].uri === 'computer:///' && icons[0].row === 0 &&
                    icons[1].type === 'place' && icons[1].uri === 'file:///home/test' && icons[1].row === 1,
                'every new user gets Up next at the top left and My Computer above Home at the top right');
                if (hasDocuments)
                    assert(icons[2].type === 'place' && icons[2].uri === 'file:///home/test/Documents' && icons[2].row === 2,
                        'Documents is a place below Home without checking whether its directory exists');
                assert(icons.every((item, row) => item.anchor === 'end' && item.col === 0 && item.row === row),
                    'seed icons count from the right edge with contiguous rows for skipped places and apps');
                const snapshot = JSON.stringify(seed);
                for (const count of [0, 1, 3, 0]) {
                    const drives = Array.from({length: count}, () => ({type: 'drive'}));
                    const placed = placeDrives(seed.map(item => ({...item, col: toDisplay(item, 10)})), drives, 10, 7);
                    const follower = placed.find(item => item.follows === 'drives');
                    assert(placed.length === seed.length + count && follower?.col === 9 &&
                        follower.row === 2 + Number(hasDocuments) + count, `Settings follows ${count} drives`);
                }
                arrange(seed, 2, 1);
                assert(JSON.stringify(seed) === snapshot, 'transient startup clamping never changes seeds or clears Settings follows');
            }
        }
    }
}
const clock = {type: 'widget', col: 0, row: 1, w: 2, h: 1};
assert(overlaps(clock, {type: 'app', col: 1, row: 1}), 'widget reserves every cell in its span');
assert(!overlaps(clock, {type: 'app', col: 2, row: 1}), 'adjacent edges do not collide');
assert(equal(freeCell([...cells, clock], 5, 3, 2, 1), {col: 2, row: 1}), 'span fits first free rectangle');
const items = [{type: 'app', col: 50, row: 50}, {type: 'file', col: 2, row: 1},
    {type: 'widget', col: 0, row: 0, w: 2, h: 1}];
assert(arrange(items, 3, 2).length === 3, 'clamping and collision placement retains all fitting items');
assert(equal(arrange(items, 3, 2).map(({col, row}) => [col, row]), [[2, 1], [2, 0], [0, 0]]),
    'icon collisions fill from the right while widgets retain row-major placement');
const overflow = [...cells, {type: 'file', col: 0, row: 0}];
assert(arrange(overflow, 5, 1).length === 5 && overflow.length === 6, 'overflow remains persisted');
assert(keepBothName('report.txt', 2) === 'report (2).txt', 'keep-both retains extensions');
assert(keepBothName('.hidden', 3) === '.hidden (3)', 'dotfile keep-both retains the basename');
let updates = 0;
const unwatch = watchDesktop(() => updates++);
setDesktopHost({test: true});
assert(desktopHost().test && updates === 1, 'app menus observe live desktop availability');
unwatch();
setDesktopHost(null);
assert(updates === 1 && desktopHost() === null, 'menu observers disconnect');

// Hold a writer past the flush, as if its atomic rename landed after the sync replace.
// Let the resumed edit's debounce expire before delivering that writer's callback.
for (const resumed of [false, true]) {
    let contents, syncWrites = 0;
    const writers = [];
    const delayedFile = {
        replace_contents_bytes_async(bytes, _etag, _backup, _flags, cancellable, callback) {
            writers.push({cancellable, complete() {
                contents = JSON.parse(new TextDecoder().decode(bytes.get_data()));
                callback(delayedFile, {});
            }});
        },
        replace_contents_finish() {},
        replace_contents(bytes) {
            syncWrites++;
            contents = JSON.parse(new TextDecoder().decode(bytes));
        },
    };
    const delayed = new DesktopStore(delayedFile);
    delayed._directoryReady = true;
    delayed.items = [{type: 'app', app: 'test.desktop', col: 0, row: 0}];
    delayed.changed();
    delayed._save();
    delayed.items[0].col = 1;
    delayed.changed();
    delayed.flush();
    // A canceled replace racing the sync one could leave the file empty, so flush lets it finish.
    assert(!writers[0].cancellable.is_cancelled() && contents.items[0].col === 1,
        'flush leaves the held writer running and persists its newer snapshot');
    if (resumed) {
        delayed.items[0].col = 2;
        delayed.changed();
        while (delayed._timeout)
            await new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, 10,
                () => resolve() ?? GLib.SOURCE_REMOVE));
        assert(writers.length === 1 && delayed._saved < delayed._revision,
            'resumed edit is still dirty after its debounce runs into the held writer');
    }
    writers[0].complete();
    assert(!delayed._final, 'late writer releases the flushed snapshot');
    if (resumed) {
        assert(syncWrites === 1 && writers.length === 2,
            'late writer skips the stale flush snapshot and starts a normal save for the resumed edit');
        writers[1].complete();
    } else {
        assert(syncWrites === 2 && writers.length === 1,
            'late writer restores the flush snapshot when no newer revision exists');
    }
    assert(contents.items[0].col === (resumed ? 2 : 1) && delayed._saved === delayed._revision && !delayed._write,
        'late writer leaves the latest revision persisted and clean');
}

const fixture = Gio.File.new_for_path(GLib.dir_make_tmp('andromeda-desktop-test-XXXXXX'));
const file = fixture.get_child('nested').get_child('desktop.json');
const store = new DesktopStore(file);
const read = () => JSON.parse(new TextDecoder().decode(file.load_contents(null)[1]));
try {
    const geometry = {columns: 14, rows: 8, legacyColumns: 11, scale: 1, area: {width: 1536, height: 960}};
    const migrationFile = fixture.get_child('migration.json');
    const readMigration = () => new TextDecoder().decode(migrationFile.load_contents(null)[1]);
    const home = {type: 'place', uri: Gio.File.new_for_path(GLib.get_home_dir()).get_uri(), label: 'Home',
        anchor: 'start', col: 2, row: 3};
    const computer = {type: 'place', uri: 'computer:///', label: 'My Computer', anchor: home.anchor, col: home.col, row: home.row};
    const widget = {type: 'widget', kind: 'calendar', anchor: home.anchor, col: home.col, row: 6, w: 2, h: 2};
    const below = {type: 'file', name: 'below.txt', anchor: home.anchor, col: home.col, row: 7};
    const above = {type: 'app', app: 'above.desktop', anchor: home.anchor, col: home.col, row: 2};
    const otherCol = {...below, name: 'next-column.txt', col: 3};
    const otherAnchor = {...below, name: 'other-edge.txt', anchor: 'end'};
    const rightmost = {type: 'folder', apps: ['one.desktop'], anchor: 'end', col: 0, row: 0};
    const unplaced = {type: 'file', name: 'unplaced.txt'};
    const existingComputer = {...computer, label: 'Computer', anchor: 'end', col: 4, row: 5};
    for (const [label, items, expected] of [
        ['moved Home', [above, home, widget, below, otherCol, otherAnchor, rightmost, unplaced],
            [above, computer, {...home, row: 4}, widget, {...below, row: 8}, otherCol, otherAnchor, rightmost, unplaced]],
        ['no Home', [rightmost, otherAnchor, widget],
            [{...computer, anchor: 'end', col: 0, row: 0}, {...rightmost, row: 1}, otherAnchor, widget]],
        ['existing Computer', [home, existingComputer], [home, existingComputer]],
    ]) {
        const original = JSON.stringify({version: 1, grid: 3, items});
        migrationFile.replace_contents(original, null, false, Gio.FileCreateFlags.NONE, null);
        const migrating = await new DesktopStore(migrationFile).load();
        const added = !items.includes(existingComputer);
        assert(equal(migrating.items, expected) && migrating._revision === Number(added) && !!migrating._timeout === added,
            `${label}: only an insertion shifts the target column and schedules one normal save`);
        migrating.flush();
        if (added)
            assert(JSON.parse(readMigration()).computerSeeded === true, `${label}: insertion saves the migration flag`);
        else
            assert(readMigration() === original, `${label}: loading leaves the saved layout intact`);
        const reloaded = await new DesktopStore(migrationFile).load();
        assert(equal(reloaded.items, expected) && reloaded._revision === 0, `${label}: reloading makes no further edits`);
        reloaded.items = reloaded.items.filter(item => item.uri !== computer.uri);
        reloaded.changed();
        reloaded.flush();
        const removed = await new DesktopStore(migrationFile).load();
        assert(JSON.parse(readMigration()).computerSeeded === true && equal(removed.items, reloaded.items) && removed._revision === 0,
            `${label}: removing My Computer retains the flag and reload leaves it removed`);
        removed.reset();
        removed.flush();
        assert(removed.items[1].uri === computer.uri && removed.items[2].uri === home.uri &&
            JSON.parse(readMigration()).computerSeeded === true, `${label}: reset restores My Computer above Home and saves the flag`);
    }
    const gnomeSettings = 'org.gnome.Settings.desktop', andromedaSettings = 'org.gnome.Andromeda.Settings.desktop';
    const seededSettings = {type: 'app', app: gnomeSettings, anchor: 'end', col: 2, row: 4,
        follows: 'drives', extra: {kept: true}};
    const userSettings = {type: 'app', app: gnomeSettings, anchor: 'start', col: 5, row: 3};
    const existingSettings = {type: 'app', app: andromedaSettings, anchor: 'start', col: 1, row: 2};
    for (const [label, items, expected, migrated] of [
        ['seeded Settings', [seededSettings, userSettings], [{...seededSettings, app: andromedaSettings}, userSettings], true],
        ['user-added GNOME Settings', [userSettings], [userSettings], false],
        ['Andromeda Settings already present', [seededSettings, userSettings, existingSettings],
            [seededSettings, userSettings, existingSettings], false],
    ]) {
        const original = JSON.stringify({version: 1, grid: 3, computerSeeded: true, items});
        migrationFile.replace_contents(original, null, false, Gio.FileCreateFlags.NONE, null);
        const migrating = new DesktopStore(migrationFile);
        await migrating.load();
        assert(equal(migrating.items, expected), `${label}: migration preserves item order and every other field`);
        assert(migrating._revision === Number(migrated) && !!migrating._timeout === migrated,
            `${label}: only a converted seed schedules one save`);
        migrating.flush();
        assert(equal(JSON.parse(new TextDecoder().decode(migrationFile.load_contents(null)[1])).items, expected),
            `${label}: the expected layout is persisted`);
        if (!migrated)
            assert(new TextDecoder().decode(migrationFile.load_contents(null)[1]) === original,
                `${label}: unchanged layouts are not rewritten`);
        const reloaded = new DesktopStore(migrationFile);
        await reloaded.load();
        assert(equal(reloaded.items, expected) && reloaded._revision === 0 && !reloaded._timeout,
            `${label}: loading again never repeats or saves the migration`);
    }
    for (const [grid, deferred] of [[undefined, false], [undefined, true], [2, false], [2, true]]) {
        const legacy = {version: 1, grid, computerSeeded: true, items: [
            {type: 'widget', kind: 'clock-analog', col: 0, row: 0, w: 2, h: 2, config: {face: 'numbers'}},
            {type: 'app', app: 'left.desktop', col: 4, row: 3, extra: 'kept'},
            {type: 'app', app: 'middle.desktop', col: 5, row: 3},
            {type: 'app', app: 'right.desktop', col: 6, row: 3},
            {type: 'folder', name: 'Apps', apps: ['one.desktop'], col: 10, row: 0},
            {type: 'place', uri: 'file:///home/test', col: 9, row: 4},
            {type: 'widget', kind: 'calendar', col: 7, row: 5, w: 2, h: 2},
        ], notes: [{id: 'retained', text: 'Keep notes', updated: 1}], quickNoteId: 'retained'};
        const original = JSON.stringify(legacy);
        migrationFile.replace_contents(original, null, false, Gio.FileCreateFlags.NONE, null);
        const migrating = new DesktopStore(migrationFile);
        await migrating.load(deferred ? null : geometry);
        if (deferred) {
            assert(migrating.grid === grid && migrating._revision === 0 && !migrating.migrateGrid(null) &&
                !migrating.migrateGrid({...geometry, area: {width: 0, height: 0}}),
                'without geometry a legacy load leaves the grid marker unset and schedules no write');
            migrating.flush();
            assert(new TextDecoder().decode(migrationFile.load_contents(null)[1]) === original,
                'waiting for geometry preserves the original file');
            assert(migrating.migrateGrid(geometry), 'first geometry performs the deferred migration');
        }
        assert(migrating.grid === 3 && migrating._revision === 1 && !!migrating._timeout,
            'migration marks grid 3 and schedules exactly one save');
        assert(equal(migrating.items.map(({col, row}) => [col, row]), grid === 2 ? [[0, 0], [4, 3], [5, 3], [6, 3], [3, 0], [4, 4], [5, 5]]
            : [[0, 0], [4, 3], [5, 3], [4, 3], [0, 0], [1, 4], [2, 5]]),
            'both grid formats convert right-half apps, folders, places and widgets to right-edge offsets without changing rows');
        assert(equal(migrating.items.map(item => item.anchor), grid === 2
            ? ['start', 'start', 'start', 'start', 'end', 'end', 'end']
            : ['start', 'start', 'start', 'end', 'end', 'end', 'end']), 'migration sets the expected anchors');
        assert(migrating.items[0].w === 2 && migrating.items[0].h === 2 && migrating.items[0].config.face === 'numbers' &&
            migrating.items[1].extra === 'kept' && migrating.notes.text('retained') === 'Keep notes',
        'migration preserves widget sizes, config, extra item fields and notes');
        const migratedPositions = JSON.stringify(migrating.items);
        assert(!migrating.migrateGrid({...geometry, columns: 20}) && JSON.stringify(migrating.items) === migratedPositions,
            'subsequent geometry changes never repeat anchor conversion');
        migrating.flush();
        assert(JSON.parse(new TextDecoder().decode(migrationFile.load_contents(null)[1])).grid === 3, 'migration persists grid 3');
        const loaded = new DesktopStore(migrationFile);
        await loaded.load({...geometry, columns: 20});
        assert(loaded.grid === 3 && loaded._revision === 0 && JSON.stringify(loaded.items) === migratedPositions,
            'a new store with grid 3 skips migration and does not rewrite');
    }
    migrationFile.replace_contents(JSON.stringify({version: 1, items: [
        {type: 'widget', kind: 'up-next', col: 0, row: 0, w: 3, h: 4},
        {type: 'app', app: 'first.desktop', col: 10, row: 0},
        {type: 'app', app: 'second.desktop', col: 10, row: 0},
        {type: 'app', app: 'org.gnome.Settings.desktop', col: 10, row: 0, follows: 'drives'},
    ]}), null, false, Gio.FileCreateFlags.NONE, null);
    const collided = new DesktopStore(migrationFile);
    await collided.load(geometry);
    assert(equal(collided.items.map(({col, row}) => [col, row]), [[0, 0], [0, 0], [0, 1], [0, 1], [0, 1]]) &&
        collided.items[0].uri === computer.uri && collided.items[0].anchor === 'end' &&
        collided.items[1].w === 3 && collided.items[1].h === 4 && collided.items.at(-1).follows === 'drives' &&
        collided.items.at(-1).app === andromedaSettings && collided._revision === 1,
    'legacy grid and My Computer migrate in one save, leaving collisions and Up next spans intact');
    const mounts = Array.from({length: 3}, () => ({type: 'drive'}));
    const shown = placeDrives(collided.items.map(item => ({...item, col: toDisplay(item, 14)})), mounts, 14, 8);
    assert(shown.at(-1).row === 6 && shown.filter(item => item.type === 'drive').every((item, i) => item.col === 13 && item.row === 3 + i),
        'drives and Settings resolve collisions only for display after migration');
    collided.flush();
    const oldHome = {...home, anchor: undefined, col: 13};
    migrationFile.replace_contents(JSON.stringify({version: 1, grid: 2, items: [oldHome]}),
        null, false, Gio.FileCreateFlags.NONE, null);
    const deferred = await new DesktopStore(migrationFile).load();
    assert(equal(deferred.items, [oldHome]) && deferred._revision === 0, 'a legacy layout waits for grid geometry');
    assert(deferred.migrateGrid(geometry) && equal(deferred.items.map(({uri, anchor, col, row}) => [uri, anchor, col, row]),
        [[computer.uri, 'end', 0, home.row], [home.uri, 'end', 0, home.row + 1]]) && deferred._revision === 1,
    'the deferred grid migration inserts My Computer at Home in the same save');
    deferred.flush();
    migrationFile.delete(null);
    const seedFile = fixture.get_child('seed.json');
    const seeded = new DesktopStore(seedFile, {lookupApp: () => true});
    try {
        await seeded.load();
        assert(equal(seeded.items, defaultLayout(() => true)) &&
            !seeded.items.some(item => item.type === 'app' && item.app !== andromedaSettings) &&
            seeded.items.at(-1).app === andromedaSettings && seeded.items.at(-1).follows === 'drives',
        'missing desktop.json seeds Andromeda Settings and no other app, even with Bazaar installed');
        const seedSnapshot = JSON.stringify(seeded.items);
        assert(seeded.grid === 3 && !seeded.migrateGrid({columns: 14, rows: 8, legacyColumns: 11, area: {width: 1536}, scale: 1}) &&
            JSON.stringify(seeded.items) === seedSnapshot, 'new seeds carry grid 3 and never undergo the legacy shift');
        seeded.flush();
        const saved = JSON.parse(new TextDecoder().decode(seedFile.load_contents(null)[1]));
        assert(saved.grid === 3 && saved.computerSeeded === true, 'the seed saves grid 3 and the My Computer flag');
        const loaded = new DesktopStore(seedFile, {lookupApp: () => { throw new Error('must not seed again'); }});
        await loaded.load();
        assert(equal(loaded.items, seeded.items) && loaded._revision === 0, 'a saved seed loads without consulting installed apps or rewriting');
        loaded.items = [];
        loaded.reset(); loaded.flush();
        const reset = new DesktopStore(seedFile, {lookupApp: () => true});
        await reset.load();
        assert(equal(reset.items, seeded.items) && reset._revision === 0, 'reset persists the restored seed for the next load');
    } finally {
        seeded.flush(); seedFile.delete(null);
    }
    await store.load();
    assert(equal(store.items, defaultLayout(() => false)) && store.items[0].kind === 'up-next' &&
        store.items[1].label === 'My Computer' && store.items[2].label === 'Home',
        'first run seeds Up next and home places and creates the parent asynchronously');
    store.items = [];
    assert(store.load() === store.load(), 'unlock shares one load operation');
    const unknown = {type: 'future-widget', payload: {untouched: true}, col: 999};
    store.items.push(unknown, {type: 'app', app: 'missing.desktop', col: 1, row: 2});
    store.changed();
    store.flush();
    assert(equal(read(), {version: 1, grid: 3, computerSeeded: true, items: store.items, appFiles: {}, quickNote: '', quickNoteId: null, notes: []}),
        'dirty disable flush persists the versioned shape');
    assert(equal(read().items[0], unknown), 'unknown item types round-trip untouched');
    assert(read().items[1].app === 'missing.desktop', 'uninstalled applications remain persisted');
    assert(!store._timeout, 'flush removes its debounce source');
    store.items[1].col = 3;
    store.changed();
    store._save();
    store.items[1].col = 4;
    store.changed();
    store.flush();
    assert(read().items[1].col === 4, 'flush writes the final layout without spinning the main loop');
    while (store._write)
        await new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, 10, () => resolve() ?? GLib.SOURCE_REMOVE));
    assert(read().items[1].col === 4, 'in-flight replace cannot overwrite the final flush');
    const reloaded = new DesktopStore(file);
    await reloaded.load();
    assert(equal(reloaded.items, store.items) && equal(reloaded.appFiles, {}), 'persisted layout loads asynchronously');
    // Rev 43: appFiles round-trip and validation on load.
    const appFilesFile = fixture.get_child('app-files.json');
    try {
        const expectedAppFiles = {
            'org.gnome.Nautilus.desktop': 'Files.desktop',
            'org.gnome.Andromeda.Settings.desktop': 'Settings.desktop',
        };
        const appStore = new DesktopStore(appFilesFile);
        await appStore.load();
        assert(equal(appStore.appFiles, {}), 'missing desktop.json defaults appFiles to an empty object');
        appStore.appFiles = {...expectedAppFiles};
        appStore.changed();
        appStore.flush();
        const savedAppFiles = JSON.parse(new TextDecoder().decode(appFilesFile.load_contents(null)[1]));
        assert(savedAppFiles.version === 1 && equal(savedAppFiles.appFiles, expectedAppFiles),
            'appFiles saves at top level alongside version 1');
        const reloadedAppFiles = new DesktopStore(appFilesFile);
        await reloadedAppFiles.load();
        assert(equal(reloadedAppFiles.appFiles, expectedAppFiles) && reloadedAppFiles._revision === 0,
            'valid appFiles entries round-trip without triggering a rewrite');
        for (const bad of [null, 'string', 42, true, ['Files.desktop']]) {
            appFilesFile.replace_contents(JSON.stringify({version: 1, grid: 3, computerSeeded: true, items: [], appFiles: bad}),
                null, false, Gio.FileCreateFlags.REPLACE_DESTINATION, null);
            const badStore = new DesktopStore(appFilesFile);
            await badStore.load();
            assert(equal(badStore.appFiles, {}) && badStore._revision === 0,
                `non-object appFiles (${JSON.stringify(bad)}) loads as empty object`);
        }
        appFilesFile.replace_contents(JSON.stringify({version: 1, grid: 3, computerSeeded: true, items: [], appFiles: {
            'valid.desktop': 'Valid.desktop',
            'empty.desktop': '',
            'slash.desktop': 'sub/App.desktop',
            'just-slash.desktop': '/',
            'dot.desktop': '.',
            'dotdot.desktop': '..',
            'nul.desktop': 'bad\0name.desktop',
            'number.desktop': 123,
            'null.desktop': null,
            'object.desktop': {name: 'App.desktop'},
            'array.desktop': ['App.desktop'],
            '': 'NoId.desktop',
        }}), null, false, Gio.FileCreateFlags.REPLACE_DESTINATION, null);
        const filteredStore = new DesktopStore(appFilesFile);
        await filteredStore.load();
        assert(equal(filteredStore.appFiles, {'valid.desktop': 'Valid.desktop'}),
            'invalid appFiles entries are dropped while valid entries are kept');
    } finally {
        if (appFilesFile.query_exists(null))
            appFilesFile.delete(null);
    }
    for (const contents of [JSON.stringify({version: 1, grid: 3, computerSeeded: true, items: []}), '{broken']) {
        file.replace_contents(contents, null, false, Gio.FileCreateFlags.REPLACE_DESTINATION, null);
        const existing = new DesktopStore(file, {lookupApp: () => { throw new Error('existing file must not seed'); }});
        await existing.load();
        assert(!existing.items.length && existing._revision === 0, 'a cleared or invalid desktop.json is never seeded');
    }
    file.replace_contents(JSON.stringify({version: 1, items: store.items}), null, false, Gio.FileCreateFlags.REPLACE_DESTINATION, null);
    const legacy = {...read(), items: [{type: 'trash', col: 0, row: 0}, ...store.items,
        {type: 'trash', col: 9, row: 4}]};
    file.replace_contents(JSON.stringify(legacy), null, false, Gio.FileCreateFlags.REPLACE_DESTINATION, null);
    const migrated = new DesktopStore(file);
    await migrated.load();
    assert(equal(migrated.items, store.items) && migrated._revision === 1 && !!migrated._timeout,
        'load drops every legacy Trash item and schedules one migration save');
    assert(equal(freeCell(migrated.items, 10, 5), {col: 0, row: 0}),
        'legacy Trash cells are immediately free without moving other saved items');
    migrated.flush();
    assert(equal(read().items, store.items), 'the migration persists the cleaned layout');
    const clean = new DesktopStore(file);
    await clean.load();
    assert(clean._revision === 0 && !clean._timeout, 'a cleaned layout does not schedule another migration save');
    let noteUpdates = 0;
    const stopNotes = store.watchNotes(() => noteUpdates++);
    store.updateNoteForItem({text: 'Shared note ✨\nSecond line'});
    assert(store.noteText() === 'Shared note ✨\nSecond line' && store._timeout,
        'Quick note without a desktop UI updates the hidden text and uses the store debounce');
    const revision = store._revision;
    store.updateNoteForItem({text: store.noteText()});
    assert(store._revision === revision && noteUpdates === 1, 'live view echoes must not create another save');
    store.flush();
    assert(read().quickNote === store.noteText(), 'hidden note text is UTF-8 in desktop.json');
    const hiddenReloaded = new DesktopStore(file);
    await hiddenReloaded.load();
    assert(hiddenReloaded.noteText() === store.noteText(), 'hidden text survives a new store without desktop actors');
    const note = {type: 'widget', kind: 'note', config: {text: '', other: true}};
    store.items.push(note);
    store.changed();
    assert(note.config.text === 'Shared note ✨\nSecond line' && note.config.other && store.quickNote === note.config.text,
        'the first added Notes widget adopts hidden text and retains its other config');
    store.updateNoteForItem({text: 'From desktop'}, note);
    assert(store.noteText() === 'From desktop', 'desktop edits update Quick note immediately');
    store.updateNoteForItem({text: 'From QS'});
    assert(note.config.text === 'From QS', 'Quick note edits update the first widget immediately');
    const second = {type: 'widget', kind: 'note', config: {text: 'Independent second'}};
    store.items.push(second);
    store.changed();
    store.updateNoteForItem({text: 'Second changed'}, second);
    assert(store.noteText() === 'From QS', 'additional Notes widgets retain independent text');
    store.items = store.items.filter(item => item !== note);
    store.changed();
    assert(store.noteText() === 'Second changed', 'Quick note follows the first widget in store order');
    store.updateNoteForItem({text: ''});
    store.items = store.items.filter(item => item !== second);
    store.changed();
    store.flush();
    assert(store.noteText() === '' && read().quickNote === '', 'removing the last widget retains an empty note safely');
    store.updateNoteForItem({text: 'Retained after removal'});
    note.config = {text: '', other: true};
    store.items.push(note);
    store.changed();
    store.items = store.items.filter(item => item !== note);
    store.changed();
    assert(store.quickNote === 'Retained after removal', 'removing the last widget copies its live text back');
    stopNotes();
    const observed = noteUpdates;
    store.updateNoteForItem({text: 'Unwatched'});
    assert(noteUpdates === observed, 'disabled editors release their store observers');
    store.flush();
    assert((await enumerate(file.get_parent(), 'standard::name', null)).some(info => info.get_name() === 'desktop.json'),
        'batched asynchronous enumeration closes and returns entries');
    const desktop = fixture.get_child('Desktop');
    desktop.make_directory(null);
    const keptFile = desktop.get_child('keep.txt');
    const keptFolder = desktop.get_child('keep-folder');
    const launcher = desktop.get_child('launcher.desktop');
    keptFolder.make_directory(null);
    for (const entry of [keptFile, launcher])
        entry.replace_contents(entry.get_basename(), null, false, Gio.FileCreateFlags.NONE, null);
    const diskFile = {type: 'file', name: 'keep.txt', col: 8, row: 4};
    const diskFolder = {type: 'file', name: 'keep-folder', col: 7, row: 3};
    const drive = {type: 'drive', uri: 'file:///media/test', col: 9, row: 0};
    const noteId = store.createNote().id;
    store.updateNote(noteId, {text: 'Keep this note'});
    store.items = [diskFile, {type: 'app', app: 'missing.desktop'}, diskFolder,
        {type: 'folder', apps: ['one.desktop', {file: 'launcher.desktop'}]},
        {type: 'widget', kind: 'note', config: {noteId}},
        {type: 'widget', kind: 'digital-clock'}, {type: 'widget', kind: 'future-widget'},
        {type: 'place', uri: 'file:///pinned'}, drive, unknown];
    store.changed();
    const notesBeforeReset = JSON.stringify(store.notes.notes);
    const quickNoteId = store.quickNoteId;
    const resetRevision = store._revision;
    const names = ['keep-folder', 'launcher.desktop', 'keep.txt'];
    store.reset(names);
    assert(store._revision === resetRevision + 1 && !!store._timeout,
        'reset schedules one normal store change and debounced save');
    const seed = defaultLayout(() => false);
    assert(equal(store.items.filter(item => ['app', 'folder', 'widget', 'place'].includes(item.type)), seed),
        'reset replaces shortcuts, populated app folders, widgets and pinned places with the fresh install seed');
    assert(store.items.includes(drive) && store.items.includes(unknown) &&
        drive.col === 9 && drive.row === 0, 'reset preserves drives and unknown item types');
    const remainingFiles = store.items.filter(item => item.type === 'file');
    assert(equal(remainingFiles.map(item => item.name), names),
        "reset restores launchers from app folders and uses the host's normal file order");
    for (const [columns, rows] of [[10, 7], [5, 5]]) {
        const placed = placeDrives([...seed, ...remainingFiles].map(item => ({...item, col: toDisplay(item, columns)})),
            [drive], columns, rows);
        const defaults = placed.filter(item => item.type !== 'file');
        const settings = defaults.at(-1);
        assert(defaults.length === seed.length + 1 && settings.follows === 'drives' &&
            settings.col === columns - 1 && settings.row === seed.length - 1,
        'the full seed fits and Settings follows the live drive before files fill the grid');
        const files = placed.filter(item => item.type === 'file');
        assert(equal(files.map(item => item.name), names.slice(0, files.length)) &&
            files.length === (columns === 5 ? 5 - defaults.filter(item => item.type !== 'widget').length : names.length),
        'files fill the space left by the defaults in scan order and overflow stays in the store');
        for (const [index, item] of files.entries()) {
            assert(!defaults.some(other => overlaps(item, other)) &&
                equal({col: item.col, row: item.row}, freeCell([...defaults, ...files.slice(0, index)], columns, rows, 1, 1, {fromRight: true})),
            'each reset file takes the next top-right cell without overlapping a default or drive');
        }
    }
    assert(new TextDecoder().decode(keptFile.load_contents(null)[1]) === 'keep.txt' &&
        new TextDecoder().decode(launcher.load_contents(null)[1]) === 'launcher.desktop' &&
        keptFolder.query_file_type(Gio.FileQueryInfoFlags.NONE, null) === Gio.FileType.DIRECTORY,
    'reset never moves or changes files and folders in the Desktop directory');
    for (const entry of [keptFile, keptFolder, launcher, desktop])
        entry.delete(null);
    assert(JSON.stringify(store.notes.notes) === notesBeforeReset && store.quickNoteId === quickNoteId &&
        store.noteText() === 'Keep this note' && !store._noteItem,
    'reset retains the entire notes model and Quick note after removing old widget references');
    store.flush();
    const reset = new DesktopStore(file);
    await reset.load();
    assert(equal(reset.items, store.items) && JSON.stringify(reset.notes.notes) === notesBeforeReset &&
        reset.noteText() === 'Keep this note', 'the reset layout and retained notes survive a save and reload');
    store.items.push({type: 'widget', kind: 'note', config: {text: 'Legacy hidden note'}});
    store.reset();
    assert(store.notes.notes.some(value => store.notes.text(value.id) === 'Legacy hidden note'),
        'reset migrates legacy widget text before removing its layout entry');
    assert(equal(store.items.filter(item => item.type === 'file').map(item => item.name), names),
        'reset without a host file snapshot retains every stored file');
    const source = fixture.get_child('source.txt');
    await io(source, 'replace_contents_bytes_async', 'replace_contents_finish',
        new GLib.Bytes(new TextEncoder().encode('fixture')), null, false, Gio.FileCreateFlags.NONE, null);
    const target = fixture.get_child('target.txt');
    await io(source, 'copy_async', 'copy_finish', target, Gio.FileCopyFlags.NOFOLLOW_SYMLINKS,
        GLib.PRIORITY_DEFAULT, null, null);
    let collision = false;
    try {
        await io(source, 'move_async', 'move_finish', target, Gio.FileCopyFlags.NOFOLLOW_SYMLINKS,
            GLib.PRIORITY_DEFAULT, null, null);
    } catch (error) {
        collision = error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.EXISTS);
    }
    assert(collision, 'copy/move use async Gio signatures and refuse overwrite');
    source.delete(null);
    target.delete(null);
} finally {
    store.flush();
    file.delete(null);
    file.get_parent().delete(null);
    fixture.delete(null);
}
{
    // A file on a stalled mount never answers: the check gives up after REGULAR_FILE_TIMEOUT, and a cancel ends the
    // wait at once (spec 16, v45).
    const tokens = [];
    const stalled = {query_info_async(...args) { tokens.push(args[3]); }};
    const elapsed = async promise => {
        const start = GLib.get_monotonic_time();
        const value = await promise;
        return [value, (GLib.get_monotonic_time() - start) / 1000];
    };
    const [late, waited] = await elapsed(isRegularFile(stalled, null));
    assert(late === false && waited >= REGULAR_FILE_TIMEOUT - 50 && waited < REGULAR_FILE_TIMEOUT + 1500,
        'a stalled wallpaper file counts as missing after the timeout');
    assert(tokens.length === 1 && tokens[0].is_cancelled(), 'the deadline cancels the stalled query itself');
    const cancellable = new Gio.Cancellable();
    const pending = elapsed(isRegularFile(stalled, cancellable));
    const other = isRegularFile(stalled, cancellable);
    assert(tokens.length === 3 && tokens[1] !== cancellable && tokens[1] !== tokens[2] &&
        !tokens[1].is_cancelled() && !tokens[2].is_cancelled(), 'each query has its own live token');
    cancellable.cancel();
    assert(tokens[1].is_cancelled() && tokens[2].is_cancelled(), "the caller's cancel reaches every pending query");
    const [canceled, quick] = await pending;
    assert(canceled === false && await other === false && quick < 500,
        'a canceled load stops waiting for a stalled file at once');
    const spent = new Gio.Cancellable();
    spent.cancel();
    assert(await isRegularFile(stalled, spent) === false && tokens[3].is_cancelled(),
        'a query started after the cancel is canceled from the start');
    let answered = null;
    const prompt = {query_info_async(...args) { answered = args; args[4](null, 'result'); },
        query_info_finish: () => ({get_file_type: () => Gio.FileType.REGULAR})};
    const deadline = new Gio.Cancellable();
    assert(await isRegularFile(prompt, deadline) === true && !answered[3].is_cancelled(),
        'an answered query keeps its token and its answer');
    deadline.cancel();
    assert(!answered[3].is_cancelled(), "a later cancel no longer reaches a finished query's token");
    assert(await isRegularFile(Gio.File.new_for_path('/etc/os-release'), null) &&
        !await isRegularFile(Gio.File.new_for_path('/etc'), null), 'a regular file passes and a directory does not');
}
print(`desktop-store: ${checks} checks passed`);
