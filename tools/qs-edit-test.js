// No display, session bus or real settings writes: gjs -m tools/qs-edit-test.js
import {TILE_IDS, readTileLayout, discoverTiles, insertTile, placeTile, dropAnchor, resetTiles} from '../lib/qsTiles.js';

const assert = (condition, message) => {
    if (!condition)
        throw new Error(message);
};
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);

assert(readTileLayout('') === null && readTileLayout('{') === null && readTileLayout('null') === null,
    'empty and malformed data must use the stock layout');
const sanitized = readTileLayout(JSON.stringify({order: [{id: 'wifi', size: 'bad'},
    {id: 'wifi', size: 'small'}, null, {id: 3}], known: ['bluetooth', 'bluetooth', null]}));
assert(equal(sanitized, {order: [{id: 'wifi', size: 'wide'}], known: ['bluetooth', 'wifi']}),
    'saved data must deduplicate ids, normalize sizes and retain removed known tiles');
assert(equal(discoverTiles(sanitized, ['bluetooth', 'ext:Caffeine']), [{id: 'ext:Caffeine', size: 'wide'}]) &&
    !sanitized.order.some(e => e.id === 'bluetooth') && sanitized.order.at(-1).id === 'ext:Caffeine',
    'discovery must append unseen tiles without resurrecting removed ones');
{
    // Active apps and Quick note stay last while only they end the layout.
    const found = (order, ids) => {
        const layout = {order: order.map(id => ({id, size: 'small'})), known: [...order]};
        discoverTiles(layout, ids);
        return layout.order.map(entry => entry.id).join(' ');
    };
    assert(found(['wifi', 'background-apps', 'quick-note'], ['ext:A', 'ext:B']) === 'wifi ext:A ext:B background-apps quick-note',
        'new tiles go before Active apps and Quick note, in the order they were found');
    assert(found(['background-apps', 'wifi', 'quick-note'], ['ext:A']) === 'background-apps wifi ext:A quick-note' &&
        found(['wifi', 'background-apps'], ['ext:A']) === 'wifi ext:A background-apps' &&
        found(['wifi', 'quick-note', 'background-apps'], ['ext:A']) === 'wifi ext:A quick-note background-apps',
    'whichever of the two still end the layout stay last');
    assert(found(['background-apps', 'quick-note', 'wifi'], ['ext:A']) === 'background-apps quick-note wifi ext:A',
        'a tile the user put after them makes discovery append again');
    assert(found(['wifi', 'quick-note'], ['background-apps']) === 'wifi background-apps quick-note' &&
        found(['wifi', 'background-apps'], ['quick-note']) === 'wifi background-apps quick-note' &&
        found([], ['quick-note', 'ext:A', 'background-apps']) === 'ext:A background-apps quick-note',
    'Active apps and Quick note found late keep their own order at the end');
    const snapshot = [{id: 'wifi', size: 'small'}, {id: 'quick-note', size: 'wide'}];
    insertTile(snapshot, {id: 'ext:A', size: 'wide'});
    assert(equal(snapshot.map(entry => entry.id), ['wifi', 'ext:A', 'quick-note']), 'undo snapshots follow the same rule');
}
{
    // User, 2026-12-15: a small tile held over a wide one swapped with it on every motion event.
    const all = () => true;
    const tiles = spec => spec.split(' ').map(id => ({id, size: /^[a-z]/.test(id) ? 'small' : 'wide'}));
    const names = order => order.map(entry => entry.id).join(' ');
    const step = (base, order, id, cell) => {
        const anchor = dropAnchor(base, order, id, cell, all);
        return anchor ? placeTile(base, id, anchor, all) : order;
    };
    const base = tiles('a b W X Y');
    assert(names(step(base, base, 'b', [0, 2.6])) === 'a b W X Y' && names(step(base, base, 'b', [0, 3.2])) === 'a W b X Y',
        'a small tile passes a wide one only once its new slot is under the pointer');
    const swapped = tiles('a W b X Y');
    assert(names(step(base, swapped, 'b', [0, 2.6])) === 'a W b X Y' && names(step(base, swapped, 'b', [0, 1.5])) === 'a b W X Y',
        'the way back has the same rule, so the middle never flips');
    assert(names(step(base, base, 'W', [0, 1.5])) === 'a W b X Y' && names(step(base, base, 'X', [1, 2.5])) === 'a b W Y X',
        'a wide tile passes a small one, and equal tiles swap on entry');

    assert(names(step(tiles('A b C'), tiles('A b C'), 'b', [1, 0.5])) === 'A C b',
        'a small tile takes the slot under the pointer in another row at once');

    // Every mix of five sizes, every dragged tile, pointer cell and reachable order: one move, then it holds.
    for (let mix = 0; mix < 32; mix++) {
        const mixed = [0, 1, 2, 3, 4].map(index => ({id: `t${index}`, size: mix >> index & 1 ? 'wide' : 'small'}));
        for (const {id} of mixed) {
            const others = mixed.filter(entry => entry.id !== id);
            const orders = [mixed, ...others.map(entry => placeTile(mixed, id, {id: entry.id, after: true}, all)),
                placeTile(mixed, id, {id: others[0].id, after: false}, all)];
            for (const order of orders) {
                for (let cell = 0; cell < 48; cell++) {
                    const pointer = [Math.floor(cell / 16), (cell % 16) / 4 + 0.125];
                    const once = step(mixed, order, id, pointer);
                    assert(names(step(mixed, once, id, pointer)) === names(once),
                        `a still pointer must not move ${id} twice: ${JSON.stringify({mixed, order: names(order), pointer})}`);
                }
            }
        }
    }
}
const reset = resetTiles(sanitized, ['wifi']);
assert(['bluetooth', 'wifi'].every(id => reset.known.includes(id)) && !reset.known.includes('ext:Caffeine'),
    'reset must keep removed and present tiles known and forget an absent tile that was in the grid');
{
    // The user's layout of 2026-12-14 is the default for new installs and Reset.
    const userLayout = readTileLayout('{"order":[{"id":"wired","size":"wide"},{"id":"wifi","size":"wide"},{"id":"mobile","size":"wide"},{"id":"nm-bluetooth","size":"wide"},{"id":"bluetooth","size":"wide"},{"id":"power-mode","size":"wide"},{"id":"night-light","size":"wide"},{"id":"dark-mode","size":"wide"},{"id":"quick-share","size":"wide"},{"id":"focus","size":"wide"},{"id":"dnd","size":"small"},{"id":"keyboard-brightness","size":"wide"},{"id":"rotation","size":"wide"},{"id":"keep-display-on","size":"small"},{"id":"screenshot","size":"wide"},{"id":"background-apps","size":"wide"},{"id":"quick-note","size":"wide"}],"known":["wired","wifi","mobile","nm-bluetooth","vpn","bluetooth","power-mode","night-light","dark-mode","dnd","keyboard-brightness","airplane","rotation","quick-share","focus","screenshot","background-apps","quick-note","keep-display-on"]}');
    const present = ['wifi', 'vpn', 'airplane', 'bluetooth', 'power-mode', 'dark-mode', 'dnd', 'quick-share', 'focus',
        'keep-display-on', 'screenshot', 'ext:Caffeine', 'background-apps', 'quick-note'];
    const fresh = resetTiles({order: [], known: []}, present);
    assert(equal(fresh.order.filter(entry => entry.id !== 'ext:Caffeine'), userLayout.order),
        'the default order and sizes are the user\'s 2026-12-14 layout, absent tiles included');
    assert(equal(fresh.order.slice(-3), [{id: 'ext:Caffeine', size: 'wide'}, {id: 'background-apps', size: 'wide'},
        {id: 'quick-note', size: 'wide'}]) && !fresh.order.some(entry => ['vpn', 'airplane'].includes(entry.id)),
    'other present tiles go wide before Active apps and Quick note; VPN and Airplane Mode start in the add list');
    assert(userLayout.known.every(id => fresh.known.includes(id)) && fresh.known.includes('ext:Caffeine'),
        'the default catalog knows every listed tile, so a device tile appearing later keeps its place');
    assert(!discoverTiles(fresh, ['vpn', 'airplane', 'wired']).length, 'removed and listed tiles are never rediscovered');
}
assert(TILE_IDS.QuickNoteToggle === 'quick-note', 'Quick note has a stable catalog id');
assert(TILE_IDS.ActiveAppsToggle === 'background-apps' && !TILE_IDS.BackgroundAppsToggle,
    'only the new Active apps tile carries the saved background-apps id');
assert(TILE_IDS.FocusToggle === 'focus', 'Focus has a stable catalog id');
assert(TILE_IDS.QuickShareToggle === 'quick-share', 'Quick Share has a stable catalog id');
const migrated = readTileLayout(JSON.stringify({order: [{id: 'wifi', size: 'small'}], known: ['wifi']}));
assert(discoverTiles(migrated, ['quick-note']).length === 1 && migrated.order.at(-1).id === 'quick-note',
    'existing custom layouts must acquire Quick note once');
migrated.order.pop();
assert(!discoverTiles(readTileLayout(JSON.stringify(migrated)), ['quick-note']).length,
    'a removed Quick note must stay removed after reloading the layout');
