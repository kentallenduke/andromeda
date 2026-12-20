// No display, Shell or D-Bus: node tools/settings-drawer-probe-test.js
/* global require, __dirname, process */
const fs = require('fs');
const path = require('path');
const assert = require('assert/strict');
const {probeSource} = require('./probe-source.js');
const {isUserSession} = require('../lib/sessionMode.js');
const read = name => fs.readFileSync(path.join(__dirname, '..', name), 'utf8');
const method = (source, name) => source.match(new RegExp(`^    ${name}\\([\\s\\S]*?^    }`, 'm'))[0];
const drawerSource = read('features/appDrawer.js');
const taskbarSource = read('features/taskbar.js');
const rebuildSignals = method(taskbarSource, 'enable').match(/^        let alignmentOrigins = null;[\s\S]*?(?=^        connectShellStyle)/m)[0];
const probe = probeSource().split('async function settingsDrawer(ext, check) {')[1];
const openSource = probe.match(/^    const openDrawer = async \(\) => \{[\s\S]*?^    };/m)[0];
const main = {sessionMode: {currentMode: 'user'},
    wm: {_workspaceSwitcherPopup: null},
    layoutManager: {primaryIndex: 0, monitors: [{index: 0, height: 800}, {index: 1, height: 960}],
        findIndexForActor: () => 0, panelBox: {connectObject() {}}}};
const Drawer = new Function('isUserSession', 'Main', `return class {
    ${method(drawerSource, 'open')}
    ${method(drawerSource, 'close')}
    ${method(drawerSource, '_endGridDrag')}
    ${method(drawerSource, '_cancelMoveFocus')}
    ${method(drawerSource, '_cancelRecentMotion')}
    ${method(drawerSource, '_setLauncherMonitor')}
    ${method(drawerSource, '_hide')}
    ${method(drawerSource, '_restorePickAfterDragClose')}
};`)(isUserSession, main);
const {COMPACT, NORMAL, taskbarEdge, taskbarTable} = new Function(`${read('lib/barSize.js').replace(/^export /gm, '')}
    ${read('lib/taskbarGeometry.js').replace(/^import .*;\n|^export /gm, '')}
    return {COMPACT, NORMAL, taskbarEdge, taskbarTable};`)();
class Bar {
    constructor(owner, monitor, origin) {
        this._edgeName = taskbarEdge(owner._settings);
        this._sizes = taskbarTable(owner._settings, monitor);
        this._centered = owner._settings.get_boolean('taskbar-centered');
        this.monitorIndex = monitor.index;
        this.origin = origin;
        this.launcher = {bar: this};
    }
    destroy() { this.destroyed = true; }
}
let pendingRebuild = null;
let flushingRebuild = false;
const laters = {
    add(_type, callback) {
        assert.equal(pendingRebuild, null, 'setting changes coalesce into one rebuild');
        pendingRebuild = callback;
        return 1;
    },
    remove(id) {
        assert(flushingRebuild && id === 1, 'the scheduled callback clears its later before rebuilding');
        pendingRebuild = null;
    },
};
class WorkspaceSwitcherPopup extends Array {
    _redisplayAllPopups() { return 'redisplayed'; }
}
class InjectionManager {
    overrideMethod(proto, name, wrap) {
        const original = proto[name];
        this.clear = () => { proto[name] = original; };
        proto[name] = wrap(original);
    }
}
const Taskbar = new Function('Main', 'Taskbar', 'taskbarEdge', 'WorkspaceSwitcherPopup', 'InjectionManager', 'Shell', 'global', 'Meta', 'GLib', `
    const St = {Settings: {get: () => ({enable_animations: true})}, ReducedMotion: {REDUCE: 1}};
    const ALIGNMENT_DURATION = 500, motionTime = ms => ms, adjustAnimationTime = ms => ms;
    return class {
        connectRebuildSignals() {
            ${rebuildSignals}
        }
        ${method(taskbarSource, '_rebuild')}
        ${method(taskbarSource, '_overrideWorkspaceSwitcher')}
        ${method(taskbarSource, '_syncWorkspaceSwitcherMargins')}
    };
`)(main, Bar, taskbarEdge, WorkspaceSwitcherPopup, InjectionManager, {AppState: {RUNNING: 1}}, {compositor: {get_laters: () => laters}},
    {LaterType: {BEFORE_REDRAW: 0}}, {SOURCE_REMOVE: false});

{
    const monitorPopup = (constraint, style = null) => ({get_constraints: () => [constraint],
        _list: {style, get_style() { return this.style; }, set_style(value) { this.style = value; }}});
    const compact = monitorPopup({index: 0});
    const normal = monitorPopup({index: 1}, 'padding: 12px');
    const primary = monitorPopup({primary: true, index: -1});
    const custom = Object.assign(monitorPopup({index: 1}, 'margin-bottom: 84px;'), {_andromedaDeskSwitcher: {}});
    const popup = main.wm._workspaceSwitcherPopup = new WorkspaceSwitcherPopup(compact, normal, primary, custom);
    const taskbar = Object.assign(new Taskbar(), {_enabled: true, _bars: [
        {monitorIndex: 0, _edgeName: 'bottom', _sizes: COMPACT}, {monitorIndex: 1, _edgeName: 'bottom', _sizes: NORMAL},
    ]});
    const styles = () => Array.from(popup, child => child._list.style);
    const original = popup._redisplayAllPopups;
    taskbar._overrideWorkspaceSwitcher();
    const redisplay = popup._redisplayAllPopups.bind(popup);
    assert.equal(redisplay(), 'redisplayed', 'stock redisplay still runs');
    assert.deepEqual(styles(), ['margin-bottom: 48px;', 'padding: 12px; margin-bottom: 68px;',
        'margin-bottom: 48px;', 'margin-bottom: 84px;']);
    main.layoutManager.primaryIndex = 1;
    taskbar._bars[0]._edgeName = 'left';
    taskbar._syncWorkspaceSwitcherMargins();
    assert.deepEqual(styles(), [null, 'padding: 12px; margin-bottom: 68px;', 'margin-bottom: 68px;', 'margin-bottom: 84px;']);
    taskbar._enabled = false;
    taskbar._workspaceSwitcherInjection.clear();
    taskbar._syncWorkspaceSwitcherMargins();
    assert.equal(popup._redisplayAllPopups, original);
    assert.equal(redisplay(), 'redisplayed', 'a callback bound before disable falls back to stock');
    assert.deepEqual(styles(), [null, 'padding: 12px', null, 'margin-bottom: 84px;']);
    main.layoutManager.primaryIndex = 0;
    main.wm._workspaceSwitcherPopup = null;
}
console.log('stock workspace switcher: mixed bar sizes, primary constraint, side bar and style restoration PASS');

async function test() {
    for (const [before, after, wasCentered = true, alignments = [], newSize = 'normal'] of [
        ['left', 'bottom'], ['bottom', 'left'], ['right', 'bottom'], ['bottom', 'right'],
        ['bottom', 'bottom', true, [false]], ['right', 'right', false, [true]],
        ['bottom', 'bottom', true, [false, true]], ['bottom', 'left', true, [false]],
        ['bottom', 'bottom', true, [], 'auto'], ['right', 'right', true, [false], 'compact'],
    ]) {
        const drawer = new Drawer();
        const actor = {visible: true, hide() { this.visible = false; }, get mapped() { return this.visible; }};
        Object.assign(drawer, {
            _enabled: true, isOpen: true, _monitorIndex: 0, _actor: actor, _extension: {_features: new Map()},
            _styleWarmup: {queue() {}}, _rowWarmup: {queue() {}},
            _panel: {opacity: 255}, _sheetMotion: {}, _shiftRange: 800, _previous: new Map(),
            _wheelScroll: {stop() {}}, _fastScroller: {stop() {}}, _browse: {remove_transition() {}},
            _cancelHandleDrag() {}, _closeMenu() {}, _closeFolder() {}, _cancelSearch() {}, _clearWindowSearch() {}, _cancelResultsRender() {},
            _cancelResultReveal() {}, _stopSearchAnimation() {}, _clearResults() { this._resultRows.clear(); },
            _stopAnimation() {}, _clipSheet() {}, _setOpenProgress() {}, _animate() {}, syncStacking() {},
            _prepareOpen() { this.isOpen = actor.visible = true; return true; },
        });
        const row = {get mapped() { return actor.mapped; }};
        row._drawerSwitchButton = {get mapped() { return row.mapped; }};
        drawer._resultRows = new Map([['quick-settings:bluetooth', row]]);
        const taskbar = new Taskbar();
        const handlers = new Map();
        let edge = before, centered = wasCentered, size = 'normal';
        let menusOpen = true, previewOpen = true;
        const origin = {start: 132, length: 200, rtl: false};
        Object.assign(taskbar, {
            _enabled: true, _rebuildLater: 0, _alignmentChangePending: false, _sizeChangePending: false,
            _settings: {
                get_string: key => key === 'bar-size' ? size : edge,
                get_boolean: () => centered,
                connectObject(...args) {
                    for (let i = 0; i < args.length - 1; i += 2)
                        handlers.set(args[i], args[i + 1]);
                },
            },
            _bars: [{_edgeName: before, _centered: wasCentered, monitorIndex: 0, _alignmentOrigin: () => origin, destroy() {
                assert(!drawer.isOpen, 'drawer closes before the old launcher is destroyed');
                assert(!previewOpen, 'preview closes before the old launcher is destroyed');
                if (edge !== before || newSize !== 'normal')
                    assert(!menusOpen, 'menus close before the old launcher is destroyed');
                this.destroyed = true;
            }}],
            _drawer: () => drawer, _appSystem: {get_running: () => []}, _runningApps: new Map(),
            _extension: {_features: new Map()},
            hideTooltip() { previewOpen = false; }, closeMenus() { menusOpen = false; },
        });
        for (const name of ['_clearIconGeometry', '_cancelDrags', '_restoreBarStacking',
            '_syncPanelInset', '_syncStyle', '_syncApps', 'queueApps', 'syncVisibility', 'setLauncherExpanded',
            '_stopWindowTitleUpdates'])
            taskbar[name] = () => {};
        drawer._taskbar = taskbar;
        const oldBar = taskbar._bars[0];
        taskbar.connectRebuildSignals();
        const queueChange = () => {
            edge = before;
            centered = wasCentered;
            size = 'normal';
            menusOpen = previewOpen = true;
            if (before !== after) {
                edge = after;
                handlers.get('changed::taskbar-position')();
            }
            for (const value of alignments) {
                centered = value;
                handlers.get('changed::taskbar-centered')();
            }
            if (newSize !== size) {
                size = newSize;
                handlers.get('changed::bar-size')();
            }
            assert(drawer.isOpen && !oldBar.destroyed, 'the rebuild waits for the scheduled callback');
        };
        const rebuild = () => {
            const callback = pendingRebuild;
            pendingRebuild = null;
            callback();
        };

        // Closing for a rebuild takes the switch out of the live result map.
        queueChange();
        rebuild();
        assert(!drawer.isOpen && !row._drawerSwitchButton.mapped);
        assert.equal(taskbar._alignmentChangePending, false);
        assert.equal(taskbar._sizeChangePending, false);
        assert.equal(drawer._resultRows.size, 0);
        assert(oldBar.destroyed);
        assert.equal(taskbar._bars[0]._centered, centered);
        assert.equal(taskbar._bars[0].origin,
            before === after && wasCentered !== centered && newSize === 'normal' ? origin : undefined);
        assert.equal(taskbar._bars[0]._edgeName, after);
        assert.equal(taskbar._bars[0]._sizes, size === 'normal' ? NORMAL : COMPACT);
        assert.equal(taskbar._bars[1]._sizes, size === 'compact' ? COMPACT : NORMAL);

        // Repeat the same pending change with the real probe helper.
        actor.visible = drawer.isOpen = true;
        drawer._resultRows.set('quick-settings:bluetooth', row);
        oldBar.destroyed = false;
        taskbar._bars = [oldBar];
        queueChange();
        const until = async (_name, predicate) => {
            if (predicate()) return true;
            if (taskbar._rebuildLater) rebuild();
            return predicate();
        };
        const open = new Function('drawer', 'taskbar', 'Main', 'until', 'resultsSettled',
            `${openSource}\nreturn openDrawer;`)(drawer, taskbar, main, until, () => true);
        assert(await open(), `${before} → ${after}: probe opens the drawer`);
        // An early success must not survive only until the next BEFORE_REDRAW.
        if (taskbar._rebuildLater) rebuild();
        assert(drawer.isOpen && actor.mapped, 'the drawer stays mapped after the queued rebuild');
        assert.equal(drawer._source, taskbar._bars[0].launcher, 'open uses the replacement launcher');
        assert.notEqual(drawer._source?.bar, oldBar);
        assert.equal(drawer._resultRows.size, 0);

        // A minimize runs the queued rebuild ahead of its later, with the origins it captured.
        actor.visible = drawer.isOpen = true;
        oldBar.destroyed = false;
        taskbar._bars = [oldBar];
        queueChange();
        flushingRebuild = true;
        taskbar._runRebuild();
        flushingRebuild = false;
        assert(oldBar.destroyed && !taskbar._rebuildLater && pendingRebuild === null,
            'the flushed rebuild replaces the bars and removes its later');
        assert.equal(taskbar._bars[0].origin,
            before === after && wasCentered !== centered && newSize === 'normal' ? origin : undefined);
        assert.equal(taskbar._bars[0]._edgeName, after);
    }
    console.log('settings drawer: position, alignment and size rebuilds, transient cleanup and replacement launcher PASS');
}
test().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
