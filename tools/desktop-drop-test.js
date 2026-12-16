// Checks desktop-drop.js's drop target wiring with a mock target, without a display.
// Usage: gjs -m tools/desktop-drop-test.js
import Gio from 'gi://Gio';
import {groupDragCells, overlaps} from '../lib/desktopStore.js';

const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const source = new TextDecoder().decode(root.get_child('desktop-drop.js').load_contents(null)[1]);
const extract = name => source.match(new RegExp(`function ${name}\\([\\s\\S]*?\\n\\}`))[0];
const Gdk = {DragAction: {COPY: 1, MOVE: 2}};
const {preferredAction, connectDropTarget} = new Function('Gdk',
    `${extract('preferredAction')}\n${extract('connectDropTarget')}\nreturn {preferredAction, connectDropTarget};`)(Gdk);

let checks = 0;
function assert(value, message) {
    if (!value)
        throw new Error(message);
    checks++;
}

class Target {
    constructor() {
        this.actions = Gdk.DragAction.COPY | Gdk.DragAction.MOVE;
        this.value = null;
        this.handlers = {};
        this.statuses = [];
        this.drop = {
            negotiated: 0,
            get_actions: () => this.drop.negotiated,
            status: (actions, preferred) => this.statuses.push([actions, preferred]),
        };
    }

    connect(name, callback) { this.handlers[name] = callback; }
    get_value() { return this.value; }
    get_current_drop() { return this.drop; }
    emit(name, ...args) { return this.handlers[name](this, ...args); }
}

const local = uri => ({is_native: () => true, get_uri: () => uri});
const remote = uri => ({is_native: () => false, get_uri: () => uri});
const same = () => true;
assert(preferredAction([local('file:///a')], same) === Gdk.DragAction.MOVE, 'same file system prefers move');
assert(preferredAction([local('file:///a')], () => false) === Gdk.DragAction.COPY, 'another file system prefers copy');
assert(preferredAction([local('file:///a'), remote('sftp://h/b')], same) === Gdk.DragAction.COPY,
    'any remote file prefers copy');
assert(preferredAction([], same) === Gdk.DragAction.COPY, 'no files prefers copy');

{
    // Enter before the preloaded file list arrives, then the value arrives with the pointer still.
    const target = new Target();
    const reports = [];
    connectDropTarget(target, same, (event, fields = {}) => reports.push({event, ...fields}));
    const x = 63 + 255 / 256, y = 1 / 256;
    assert(target.emit('enter', x, y) === Gdk.DragAction.COPY, 'enter without data offers copy');
    assert(reports.at(-1).x === x && reports.at(-1).y === y, 'enter preserves Wayland subpixels near a corner');
    target.value = {get_files: () => [local('file:///same/a.txt')]};
    target.emit('notify::value');
    assert(target.statuses.length === 1 && target.statuses[0][0] === target.actions &&
        target.statuses[0][1] === Gdk.DragAction.MOVE, 'arriving data renegotiates the preferred action to move');
    target.drop.negotiated = Gdk.DragAction.MOVE;
    assert(target.emit('drop', target.value, x, y) === true, 'file drops are accepted');
    const drop = reports.find(report => report.event === 'drop');
    assert(drop?.action === 'move' && drop.uris[0] === 'file:///same/a.txt' && drop.x === x && drop.y === y,
        'a stationary drop after preload moves at the same fractional surface coordinates');
}

{
    // Ctrl: the compositor's single negotiated action wins over the preference.
    const target = new Target();
    const reports = [];
    connectDropTarget(target, same, (event, fields = {}) => reports.push({event, ...fields}));
    target.value = {get_files: () => [local('file:///same/a.txt')]};
    target.emit('notify::value');
    assert(target.emit('motion', 1, 2) === Gdk.DragAction.MOVE, 'motion offers move once data is in');
    target.drop.negotiated = Gdk.DragAction.COPY;
    target.emit('drop', target.value, 1, 2);
    assert(reports.at(-1).action === 'copy', 'a negotiated copy (Ctrl) is reported as copy');
    target.value = null;
    target.emit('notify::value');
    assert(target.statuses.length === 1, 'clearing the value at the end of a drag sends no status');
}

{
    const target = new Target();
    let queries = 0, lists = 0;
    connectDropTarget(target, () => { queries++; return true; }, () => {});
    const value = {get_files() { lists++; return [local('file:///same/a'), local('file:///same/b')]; }};
    target.value = value;
    target.emit('notify::value');
    target.emit('enter', 0, 0);
    for (let i = 0; i < 20; i++)
        assert(target.emit('motion', i, i) === Gdk.DragAction.MOVE, 'cached motion retains the preferred action');
    assert(queries === 2 && lists === 1, 'fresh get_files arrays never repeat filesystem queries during one drag value');
    target.emit('drop', value, 20, 20);
    assert(queries === 2 && lists === 1, 'drop reuses the cached files and action');
    target.emit('enter', 0, 0);
    assert(queries === 4 && lists === 2, 'a completed drop clears the cache even if the next drag reuses the value');
    target.emit('leave');
    target.emit('enter', 0, 0);
    assert(queries === 6 && lists === 3, 'leaving clears the drag cache');
    target.emit('notify::value');
    assert(queries === 8 && lists === 4, 'a value notification invalidates the cached action');
    target.value = {get_files: () => [remote('sftp://host/changed')]};
    assert(target.emit('motion', 1, 1) === Gdk.DragAction.COPY && queries === 8,
        'a changed drag value recomputes the action');
    target.value = null;
    target.emit('notify::value');
    assert(target.emit('motion', 1, 1) === Gdk.DragAction.COPY, 'clearing the drag value cannot retain a previous move action');
}

{
    const a = {type: 'file', col: 2, row: 1}, b = {type: 'file', col: 4, row: 2};
    const items = [a, b];
    const snapshot = JSON.stringify(items);
    const cells = result => result?.map(entry => `${entry.cell.col},${entry.cell.row}`).join('|');
    assert(cells(groupDragCells(items, a, {col: 3, row: 2}, items, 8, 6)) === '3,2|5,3',
        'group translation preserves gaps and relative rows');
    assert(cells(groupDragCells(items, b, {col: 7, row: 5}, items, 8, 6)) === '5,4|7,5',
        'any selected member can anchor the layout');
    assert(cells(groupDragCells(items, a, {col: 7, row: 5}, items, 8, 6)) === '5,4|7,5',
        'right and bottom clamp apply to the whole group');
    assert(cells(groupDragCells(items, b, {col: 0, row: 0}, items, 8, 6)) === '0,0|2,1',
        'left and top clamp apply to the whole group');
    const blocker = {type: 'file', col: 3, row: 2};
    assert(cells(groupDragCells(items, a, blocker, [...items, blocker], 8, 6)) === '3,1|5,3',
        'collision uses the nearest free cell with row-major ties');
    assert(JSON.stringify(items) === snapshot, 'assignment never mutates selected items');
    const adjacent = [{type: 'file', col: 0, row: 0}, {type: 'file', col: 1, row: 0}];
    assert(cells(groupDragCells(adjacent, adjacent[0], {col: 0, row: 1},
        [{type: 'file', col: 0, row: 1}], 2, 2)) === '0,0|1,1',
    'fallback reserves valid destinations before looking for displaced members');
    const widget = {type: 'widget', col: 0, row: 0, w: 2, h: 2};
    const icon = {type: 'file', col: 2, row: 1};
    const mixed = [widget, icon];
    assert(cells(groupDragCells(mixed, widget, {col: 9, row: 9}, mixed, 6, 4)) === '3,2|5,3',
        'mixed widget layout clamps using its full span');
    const occupied = [{type: 'widget', col: 2, row: 1, w: 2, h: 1}];
    const result = groupDragCells(mixed, widget, {col: 2, row: 1}, occupied, 6, 4);
    assert(cells(result) === '2,2|4,2', 'widget fallback finds a whole free rectangle');
    const all = [...occupied, ...result.map(entry => ({...entry.item, ...entry.cell}))];
    assert(all.every((item, i) => all.slice(i + 1).every(other => !overlaps(item, other))),
        'mixed assignment overlaps neither stationary items nor another member');
    assert(groupDragCells(mixed, widget, {col: 1, row: 0},
        [{type: 'widget', col: 0, row: 0, w: 6, h: 4}], 6, 4) === null,
    'no free widget rectangle rejects the entire assignment');
    assert(groupDragCells(mixed, widget, {col: 0, row: 0}, [], 2, 2) === null,
        'a group larger than the grid is rejected');
    assert(groupDragCells(mixed, widget, null, [], 6, 4) === null, 'outside-grid candidates are rejected');
    // Only (3,0) and (2,2) are free: Manhattan chooses (3,0), unlike squared distance.
    const filled = [];
    for (let row = 0; row < 3; row++) {
        for (let col = 0; col < 4; col++) {
            if (!(col === 3 && row === 0) && !(col === 2 && row === 2))
                filled.push({type: 'file', col, row});
        }
    }
    assert(cells(groupDragCells([a], a, {col: 0, row: 0}, filled, 4, 3)) === '3,0',
        'nearest fallback uses Manhattan rather than squared distance');
}

print(`desktop-drop: ${checks} checks passed`);
