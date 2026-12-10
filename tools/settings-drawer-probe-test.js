// No display, Shell or D-Bus: node tools/settings-drawer-probe-test.js
/* global require, __dirname, process */
const fs = require('fs');
const path = require('path');
const assert = require('assert/strict');
const read = name => fs.readFileSync(path.join(__dirname, '..', name), 'utf8');
const method = (source, name) => source.match(new RegExp(`^    ${name}\\([\\s\\S]*?^    }`, 'm'))[0];
const drawerSource = read('features/appDrawer.js');
const taskbarSource = read('features/taskbar.js');
const rebuildSignals = method(taskbarSource, 'enable').match(/^        let alignmentOrigins = null;[\s\S]*?(?=^        connectShellStyle)/m)[0];
const probe = read('tools/probe/probe-ext/extension.js').split('async function settingsDrawer(ext, check) {')[1];
const openSource = probe.match(/^    const openDrawer = async \(\) => \{[\s\S]*?^    };/m)[0];
const main = {sessionMode: {currentMode: 'user'},
    layoutManager: {primaryIndex: 0, monitors: [{index: 0}], findIndexForActor: () => 0, panelBox: {connectObject() {}}}};
const Drawer = new Function('Main', `return class {
    ${method(drawerSource, 'open')}
    ${method(drawerSource, 'close')}
    ${method(drawerSource, '_endGridDrag')}
    ${method(drawerSource, '_cancelMoveFocus')}
    ${method(drawerSource, '_cancelRecentMotion')}
    ${method(drawerSource, '_setLauncherMonitor')}
    ${method(drawerSource, '_hide')}
    ${method(drawerSource, '_restorePickAfterDragClose')}
};`)(main);
const {taskbarEdge} = new Function(`${read('lib/taskbarGeometry.js').replace(/^export /gm, '')}\nreturn {taskbarEdge};`)();
class Bar {
    constructor(owner, _monitor, origin) {
        this._edgeName = taskbarEdge(owner._settings);
        this._centered = owner._settings.get_boolean('taskbar-centered');
        this.origin = origin;
        this.launcher = {bar: this};
    }
    destroy() { this.destroyed = true; }
}
let pendingRebuild = null;
const laters = {
    add(_type, callback) {
        assert.equal(pendingRebuild, null, 'setting changes coalesce into one rebuild');
        pendingRebuild = callback;
        return 1;
    },
    remove() {
        assert.fail('the scheduled callback clears its later before rebuilding');
    },
};
const Taskbar = new Function('Main', 'Taskbar', 'taskbarEdge', 'Shell', 'global', 'Meta', 'GLib', `
    const St = {Settings: {get: () => ({enable_animations: true})}, ReducedMotion: {REDUCE: 1}};
    const ALIGNMENT_DURATION = 500, motionTime = ms => ms, adjustAnimationTime = ms => ms;
    return class {
        connectRebuildSignals() {
            ${rebuildSignals}
        }
        ${method(taskbarSource, '_rebuild')}
    };
`)(main, Bar, taskbarEdge, {AppState: {RUNNING: 1}}, {compositor: {get_laters: () => laters}},
    {LaterType: {BEFORE_REDRAW: 0}}, {SOURCE_REMOVE: false});

async function test() {
    for (const [before, after, wasCentered = true, alignments = []] of [
        ['left', 'bottom'], ['bottom', 'left'], ['right', 'bottom'], ['bottom', 'right'],
        ['bottom', 'bottom', true, [false]], ['right', 'right', false, [true]],
        ['bottom', 'bottom', true, [false, true]], ['bottom', 'left', true, [false]],
    ]) {
        const drawer = new Drawer();
        const actor = {visible: true, hide() { this.visible = false; }, get mapped() { return this.visible; }};
        Object.assign(drawer, {
            _enabled: true, isOpen: true, _monitorIndex: 0, _actor: actor, _extension: {_features: new Map()},
            _styleWarmup: {queue() {}},
            _panel: {opacity: 255}, _sheetMotion: {}, _shiftRange: 800, _previous: new Map(),
            _wheelScroll: {stop() {}}, _fastScroller: {stop() {}}, _browse: {remove_transition() {}},
            _cancelHandleDrag() {}, _closeMenu() {}, _closeFolder() {}, _cancelSearch() {}, _cancelResultsRender() {},
            _cancelResultReveal() {}, _stopSearchAnimation() {},
            _stopAnimation() {}, _clipSheet() {}, _setOpenProgress() {}, _animate() {}, syncStacking() {},
            _prepareOpen() { this.isOpen = actor.visible = true; return true; },
        });
        const row = {get mapped() { return actor.mapped; }};
        row._drawerSwitchButton = {get mapped() { return row.mapped; }};
        drawer._resultRows = new Map([['quick-settings:bluetooth', row]]);
        const taskbar = new Taskbar();
        const handlers = new Map();
        let edge = before, centered = wasCentered;
        const origin = {start: 132, length: 200, rtl: false};
        Object.assign(taskbar, {
            _rebuildLater: 0, _alignmentChangePending: false,
            _settings: {
                get_string: () => edge,
                get_boolean: () => centered,
                connectObject(...args) {
                    for (let i = 0; i < args.length - 1; i += 2)
                        handlers.set(args[i], args[i + 1]);
                },
            },
            _bars: [{_edgeName: before, _centered: wasCentered, monitorIndex: 0, _alignmentOrigin: () => origin, destroy() {
                assert(!drawer.isOpen, 'drawer closes before the old launcher is destroyed');
                this.destroyed = true;
            }}],
            _drawer: () => drawer, _appSystem: {get_running: () => []}, _runningApps: new Map(),
            _extension: {_features: new Map()},
        });
        for (const name of ['_clearIconGeometry', 'hideTooltip', '_cancelDrags', '_restoreBarStacking',
            '_syncPanelInset', '_syncStyle', '_syncApps', 'queueApps', 'syncVisibility', 'setLauncherExpanded',
            '_syncEdgeClass', '_stopWindowTitleUpdates'])
            taskbar[name] = () => {};
        drawer._taskbar = taskbar;
        const oldBar = taskbar._bars[0];
        taskbar.connectRebuildSignals();
        const queueChange = () => {
            edge = before;
            centered = wasCentered;
            if (before !== after) {
                edge = after;
                handlers.get('changed::taskbar-position')();
            }
            for (const value of alignments) {
                centered = value;
                handlers.get('changed::taskbar-centered')();
            }
            assert(drawer.isOpen && !oldBar.destroyed, 'the rebuild waits for the scheduled callback');
        };
        const rebuild = () => {
            const callback = pendingRebuild;
            pendingRebuild = null;
            callback();
        };

        // Reproduce full7: close() retains the live row map while its root is hidden.
        queueChange();
        rebuild();
        assert(!drawer.isOpen && !row._drawerSwitchButton.mapped);
        assert.equal(taskbar._alignmentChangePending, false);
        assert.equal(drawer._resultRows.get('quick-settings:bluetooth'), row);
        assert(oldBar.destroyed);
        assert.equal(taskbar._bars[0]._centered, centered);
        assert.equal(taskbar._bars[0].origin, before === after && wasCentered !== centered ? origin : undefined);

        // Repeat the same pending change with the real probe helper.
        actor.visible = drawer.isOpen = true;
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
        assert(drawer.isOpen && row._drawerSwitchButton.mapped, 'the drawer stays mapped after the queued rebuild');
        assert.equal(drawer._source, taskbar._bars[0].launcher, 'open uses the replacement launcher');
        assert.notEqual(drawer._source?.bar, oldBar);
        assert.equal(drawer._resultRows.get('quick-settings:bluetooth'), row);
    }
    console.log('settings drawer: deferred taskbar position and alignment rebuilds, retained rows and replacement launcher PASS');
}
test().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
