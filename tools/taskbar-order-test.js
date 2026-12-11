/* global require, __dirname */
const assert = require('assert/strict');
const fs = require('fs');
const path = require('path');

const source = fs.readFileSync(path.join(__dirname, '..', 'features/taskbar.js'), 'utf8');
const featureSource = source.slice(source.indexOf('export class TaskbarFeature'));
const methods = ['_rebuild', '_appStateChanged', 'queueApps', '_syncApps'].map(name =>
    featureSource.match(new RegExp(`^    ${name}\\([\\s\\S]*?^    }`, 'm'))[0]).join(',\n');
const appFilters = ['visibleApp', 'runningApp'].map(name =>
    source.match(new RegExp(`^function ${name}\\([\\s\\S]*?^}`, 'm'))[0]).join('\n');
const Shell = {AppState: {STOPPED: 0, RUNNING: 2}};
const Main = {layoutManager: {monitors: [{}]}};
let pendingSync = null;
const GLib = {
    PRIORITY_DEFAULT_IDLE: 200,
    SOURCE_REMOVE: false,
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
    _runningApps: new Map(launchOrder.map(app => [app.get_id(), app])),
    _appSystem: {
        get_running: () => [newWindow, window5, second, stopped, favorites[1], replacement, newApp, first],
        lookup_app: () => null,
    },
    _favorites: {getFavorites: () => favorites},
    _extension: {_features: new Map()},
    _bars: [new Taskbar()],
    _drawer() {}, _clearIconGeometry() {}, hideTooltip() {}, _cancelDrags() {}, _restoreBarStacking() {},
    _syncWorkspaceSwitcherMargins() {}, _syncPanelInset() {}, _syncStyle() {}, queueIconGeometry() {},
    syncVisibility() {}, _stopWindowTitleUpdates() {},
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
    const dropFavorite = featureSource.match(/^    dropFavorite\([\s\S]*?^    }/m)[0];
    const appSlots = source.match(/^    _appSlots\([\s\S]*?^    }/m)[0];
    const allButtons = source.match(/^    \*_allButtons\([\s\S]*?^    }/m)[0];
    let later;
    const globals = {settings: {is_writable: () => true}, compositor: {get_laters: () => ({
        add(_type, callback) { later = callback; return 1; },
    })}};
    const {dropFavorite: drop} = new Function('global', 'Meta', 'GLib', `return {${dropFavorite}};`)(
        globals, {LaterType: {BEFORE_REDRAW: 'before-redraw'}}, GLib);
    const app = favorites[0];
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
    let moves = 0;
    const feature = {interactive: true, _bars: [bar], _favorites: {isFavorite: () => true,
        moveFavoriteToPos(id, position) { assert.deepEqual([id, position], [app.get_id(), 1]); moves++; }},
    clearDropTargets() {}, _syncApps() {}};
    assert.deepEqual([...bar._allButtons()], [combined, firstWindow, secondWindow, overflow]);
    drop.call(feature, app.get_id(), 1, bar);
    assert.deepEqual(animating, [], 'dropping queues the grow animation');
    later();
    assert.deepEqual(animating, [firstWindow, secondWindow]);
    drop.call(feature, app.get_id(), 1, bar);
    feature._bars = [];
    later();
    assert.equal(moves, 2, 'a rebuild still saves an accepted drop');
    assert.deepEqual(animating, [firstWindow, secondWindow], 'a retired slot never animates');
}
console.log('Taskbar drop order: each visible group member grows to its own rest length PASS');
