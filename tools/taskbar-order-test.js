/* global require, __dirname */
const assert = require('assert/strict');
const fs = require('fs');
const path = require('path');

const source = fs.readFileSync(path.join(__dirname, '..', 'features/taskbar.js'), 'utf8');
const order = fs.readFileSync(path.join(__dirname, '..', 'lib/favoriteOrder.js'), 'utf8').replace(/^import .*;\n/gm, '').replace(/^export /gm, '');
const {placeFavorite, restoreFavorite, saveFavorite} = new Function('GLib', `${order}
    return {placeFavorite, restoreFavorite, saveFavorite};`)({dgettext: (_domain, title) => title});
const featureSource = source.slice(source.indexOf('export class TaskbarFeature'));
const methods = ['_rebuild', '_appStateChanged', 'queueApps', '_runQueuedApps', '_syncApps', '_recordLaunch'].map(name =>
    featureSource.match(new RegExp(`^    ${name}\\([\\s\\S]*?^    }`, 'm'))[0]).join(',\n');
const appFilters = ['visibleApp', 'runningApp'].map(name =>
    source.match(new RegExp(`^function ${name}\\([\\s\\S]*?^}`, 'm'))[0]).join('\n');
const Shell = {AppState: {STOPPED: 0, STARTING: 1, RUNNING: 2}};
const Main = {layoutManager: {monitors: [{}]}};
let pendingSync = null;
const GLib = {
    PRIORITY_DEFAULT_IDLE: 200,
    SOURCE_REMOVE: false,
    timeout_add: () => 1,
    idle_add(_priority, callback) {
        assert.equal(pendingSync, null, 'app syncs are coalesced');
        pendingSync = callback;
        return 1;
    },
};
function flushAppSync() {
    assert(pendingSync, 'an app sync was queued');
    const sync = pendingSync;
    pendingSync = null;
    assert.equal(sync(), GLib.SOURCE_REMOVE);
}

class Taskbar {
    _edgeName = 'bottom';

    sync(apps, pinnedCount) {
        this.apps = apps;
        this.pinnedCount = pinnedCount;
    }

    destroy() {}
}
const feature = new Function('Main', 'Shell', 'GLib', 'Taskbar', `
    const taskbarEdge = () => 'bottom';
    const EXTENSIONS_APP_ID = 'extensions.desktop', SETTINGS_APP_ID = 'settings.desktop';
    const appWindows = app => app.get_windows();
    const hasOnlyHiddenPlayerWindows = () => false;
    const currentApp = app => app;
    const LAUNCH_WAIT = 350;
    const launchAnimationsEnabled = () => true;
    const launchState = () => 'waiting';
    ${appFilters}
    return {${methods}};
`)(Main, Shell, GLib, Taskbar);

const makeApp = (id, state = Shell.AppState.RUNNING) => ({
    state, get_id: () => id, is_window_backed: () => id.startsWith('window:'), get_windows: () => [{}],
});
const favorites = [makeApp('pinned-b.desktop', Shell.AppState.STOPPED), makeApp('pinned-a.desktop')];
const first = makeApp('first.desktop');
const second = makeApp('second.desktop');
const window6 = makeApp('window:6');
const window5 = makeApp('window:5');
const stopped = makeApp('stopped.desktop');
const closed = makeApp('window:4');
const launchOrder = [first, stopped, window6, second, window5, closed, favorites[1]];
const replacement = makeApp('window:6');
const newWindow = makeApp('window:7');
const newApp = makeApp('new.desktop');
Object.assign(feature, {
    _enabled: true,
    interactive: true,
    _launchFeedback: new Map(),
    _pendingLaunches: {record: (key, details) => ({key, ...details})},
    _runningApps: new Map(launchOrder.map(app => [app.get_id(), app])),
    _appSystem: {
        get_running: () => [newWindow, window5, second, stopped, favorites[1], replacement, newApp, first],
        lookup_app: () => null,
    },
    _favorites: {getFavorites: () => favorites, isFavorite: id => favorites.some(app => app.get_id() === id)},
    _extension: {_features: new Map()},
    _bars: [new Taskbar()],
    _drawer() {}, _clearIconGeometry() {}, hideTooltip() {}, _cancelDrags() {}, _restoreBarStacking() {},
    _syncWorkspaceSwitcherMargins() {}, _syncPanelInset() {}, _syncStyle() {}, queueIconGeometry() {},
    syncVisibility() {}, _stopWindowTitleUpdates() {}, _dismissLaunchCard() {}, _showPendingLaunchCard() {}, _queueNotificationDots() {},
});

const ids = apps => apps.map(app => app.get_id());
feature._syncApps();
assert.deepEqual(ids(feature._bars[0].apps), ids([...favorites, first, stopped, window6, second, window5, closed]));
stopped.state = Shell.AppState.STOPPED;
feature._rebuild();
const [bar] = feature._bars;
assert.deepEqual(ids(bar.apps), ids([...favorites, first, window6, second, window5, newWindow, newApp]),
    'rebuild retains launch order across app and window IDs and appends new entries in Shell order');
assert.equal(bar.pinnedCount, favorites.length);
assert.equal(bar.apps.find(app => app.get_id() === 'window:6'), replacement);
assert(!feature._runningApps.has(stopped.get_id()) && !feature._runningApps.has(closed.get_id()),
    'rebuild drops stopped and missing IDs');
flushAppSync();

const beforeRetrack = ids(bar.apps);
const retracked = makeApp(replacement.get_id());
replacement.state = Shell.AppState.STOPPED;
feature._appStateChanged(replacement);
feature._appStateChanged(retracked);
flushAppSync();
assert.deepEqual(ids(bar.apps), beforeRetrack, 'a re-tracked window keeps its slot');
assert.equal(bar.apps[beforeRetrack.indexOf(retracked.get_id())], retracked,
    'the original slot uses the new Shell.App');

retracked.state = Shell.AppState.STOPPED;
feature._appStateChanged(retracked);
assert.equal(feature._runningApps.get(retracked.get_id()), retracked, 'removal waits for the sync');
flushAppSync();
assert.deepEqual(ids(bar.apps), beforeRetrack.filter(id => id !== retracked.get_id()),
    'a window that stays stopped is removed at the next sync');
assert(!feature._runningApps.has(retracked.get_id()), 'the stopped ID is removed from launch order');
console.log('Taskbar order: rebuild, window re-tracking and stopped app removal PASS');

{
    const waiting = makeApp('waiting.desktop', Shell.AppState.STARTING);
    const fast = makeApp('fast.desktop', Shell.AppState.STARTING);
    feature._recordLaunch(waiting, [], null, null);
    feature._recordLaunch(fast, [], null, null);
    feature._syncApps();
    const order = ids(bar.apps);
    assert.deepEqual(order.slice(-2), ids([waiting, fast]), 'live launches reserve slots after the running apps');
    fast.state = Shell.AppState.RUNNING;
    feature._appStateChanged(fast);
    flushAppSync();
    assert.deepEqual(ids(bar.apps), order, 'a later launch that maps first keeps its slot');
    favorites.push(waiting);
    feature._syncApps();
    assert.equal(bar.apps[favorites.length - 1], waiting);
    assert.equal(bar.apps.filter(app => app === waiting).length, 1, 'pinning reuses the waiting app slot');
    favorites.pop();
    feature._rebuild();
    flushAppSync();
    assert.deepEqual(ids(feature._bars[0].apps).slice(-2), ids([waiting, fast]), 'a rebuild retains live launch slots');
    waiting.state = Shell.AppState.RUNNING;
    feature._appStateChanged(waiting);
    flushAppSync();
    assert.deepEqual(ids(feature._bars[0].apps).slice(-2), ids([waiting, fast]), 'promotion keeps the reserved running order');
}

{
    const dropMethods = ['dropFavorite', '_commitDrop', '_saveDrop', '_runQueuedApps'].map(name =>
        featureSource.match(new RegExp(`^    ${name}\\([\\s\\S]*?^    }`, 'm'))[0]).join(',\n');
    const appSlots = source.match(/^    _appSlots\([\s\S]*?^    }/m)[0];
    const allButtons = source.match(/^    \*_allButtons\([\s\S]*?^    }/m)[0];
    let later;
    const app = favorites[0];
    const other = favorites[1];
    const a = app.get_id(), b = other.get_id();
    const initial = ['missing.desktop', a, 'blocked.desktop', b, 'missing-last.desktop'];
    let raw = initial;
    const writes = [];
    const settings = {
        is_writable: () => true,
        get_strv() { return [...raw]; },
        set_strv(_key, pins) { writes.push(pins); raw = pins; return true; },
    };
    const globals = {settings, compositor: {get_laters: () => ({
        add(_type, callback) { later = callback; return 1; },
    })}};
    const drop = new Function('global', 'Meta', 'GLib', 'appDragActive', 'canFavoriteApp', 'saveFavorite',
        `return {${dropMethods}};`)(
        globals, {LaterType: {BEFORE_REDRAW: 'before-redraw'}}, GLib, () => false, () => true, saveFavorite);
    const makeButton = (length, visible = true) => {
        const button = {app, _restLength: length, set_scale() {}};
        button._slot = {visible, child: button};
        return button;
    };
    const combined = makeButton(64, false);
    const firstWindow = makeButton(120);
    const secondWindow = makeButton(88);
    const overflow = makeButton(64);
    const animating = [];
    const bar = Object.assign(new Function(`return {${appSlots}, ${allButtons}};`)(), {
        _length: 'width', buttons: new Map([[app.get_id(), combined]]),
        _windowButtons: new Map([[1, firstWindow], [2, secondWindow]]), _overflowButtons: new Map([['overflow', overflow]]),
        row: {get_children: () => [combined._slot, firstWindow._slot, secondWindow._slot]},
        _canAnimateApps: () => true,
        _animateButton(button, showing, animate) {
            assert(showing && animate);
            assert.equal(button._slot.width, button._restLength);
            animating.push(button);
        },
    });
    const feature = {...drop, _enabled: true, interactive: true, _bars: [bar], _favorites: {
        getFavorites: () => raw.filter(id => id === a || id === b).map(id => id === a ? app : other),
        _showNotification() { assert.fail('reordering a pin is silent'); },
        isFavorite: () => true, // Mirror the old stock move path for the regression.
        moveFavoriteToPos() { settings.set_strv('favorite-apps', [b, a]); },
    }, _appSystem: {lookup_app: () => app}, clearDropTargets() {}, _syncApps() {}};
    assert.deepEqual([...bar._allButtons()], [combined, firstWindow, secondWindow, overflow]);
    feature.dropFavorite(a, 1, bar, {});
    assert.deepEqual(animating, [], 'dropping queues the grow animation');
    later();
    assert.deepEqual(writes, [['missing.desktop', 'blocked.desktop', b, a, 'missing-last.desktop']],
        'an accepted drag moves one pin in one write and keeps every hidden pin');
    assert.deepEqual(animating, [firstWindow, secondWindow]);
    feature.dropFavorite(a, 0, bar, {});
    feature._bars = [];
    later();
    assert.deepEqual(writes[1], ['missing.desktop', 'blocked.desktop', a, b, 'missing-last.desktop'],
        'a rebuild still saves an accepted drop');
    assert.deepEqual(animating, [firstWindow, secondWindow], 'a retired slot never animates');
}
console.log('Taskbar drop order: each visible group member grows to its own rest length PASS');

{
    const raw = ['hidden-first', 'a', 'hidden-middle', 'b', 'hidden-last'];
    const visible = ['a', 'b'];
    assert.deepEqual(placeFavorite(raw, visible, 'b', 0), ['hidden-first', 'b', 'a', 'hidden-middle', 'hidden-last']);
    assert.deepEqual(placeFavorite(raw, visible, 'a', 1), ['hidden-first', 'hidden-middle', 'b', 'a', 'hidden-last']);
    assert.deepEqual(placeFavorite(raw, visible, 'c', 1), ['hidden-first', 'a', 'hidden-middle', 'c', 'b', 'hidden-last']);
    assert.deepEqual(placeFavorite(raw, visible, 'c', -1), ['hidden-first', 'a', 'hidden-middle', 'b', 'c', 'hidden-last']);
    assert.deepEqual(placeFavorite(['hidden-first'], [], 'c', 0), ['hidden-first', 'c']);
    assert.equal(placeFavorite(raw, visible, 'b', 1), raw, 'dropping a pin in its existing place makes no write');
    assert.deepEqual(restoreFavorite(['hidden-first', 'hidden-middle', 'b', 'hidden-last', 'd'], raw, 'a'),
        [...raw, 'd'], 'Undo restores the raw slot and keeps a later addition');
    assert.deepEqual(restoreFavorite(['hidden-first', 'b'], raw, 'a'), ['hidden-first', 'a', 'b'],
        'Undo can use a surviving neighbor');
    assert.deepEqual(restoreFavorite(['c', 'a'], ['a', 'b', 'c'], 'b'), ['c', 'b', 'a'],
        'Undo stays between neighbors that traded sides');
    assert.deepEqual(restoreFavorite(['a', 'd', 'c'], ['a', 'b', 'c'], 'b'), ['a', 'd', 'b', 'c'],
        'Undo stays between neighbors that moved apart');

    let ids = raw;
    const writes = [];
    const notices = [];
    const settings = {is_writable: () => true, get_strv: () => ids,
        set_strv(_key, next) { writes.push(next); ids = next; return true; }};
    const favorites = {getFavorites: () => ids.filter(id => ['a', 'b', 'c'].includes(id)).map(makeApp),
        _showNotification(title, body, undo) { notices.push({title, body, undo}); }};
    const app = id => ({get_id: () => id, get_name: () => id.toUpperCase()});
    const save = (id, position) => saveFavorite(settings, favorites, app(id), position);
    save('a', null);
    assert.deepEqual(writes, [['hidden-first', 'hidden-middle', 'b', 'hidden-last']], 'removal writes once');
    assert.equal(notices[0].title, 'A Unpinned From Dash');
    notices[0].undo();
    assert.deepEqual(writes[1], raw, 'Undo restores the hidden pins and original position');
    save('c', -1);
    assert.deepEqual(writes[2], ['hidden-first', 'a', 'hidden-middle', 'b', 'c', 'hidden-last']);
    assert.equal(notices[1].title, 'C Pinned to Dash');
    notices[1].undo();
    assert.deepEqual(writes[3], raw, 'Undo pin keeps every hidden entry');
    assert.equal(writes.length, 4, 'each add, remove or Undo saves once');
}
console.log('Favorites order: hidden pins survive add, move, remove and Undo PASS');
