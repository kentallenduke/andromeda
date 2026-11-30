// No display, Shell or D-Bus: node tools/settings-drawer-probe-test.js
/* global require, __dirname, process */
const fs = require('fs');
const path = require('path');
const assert = require('assert/strict');
const read = name => fs.readFileSync(path.join(__dirname, '..', name), 'utf8');
const method = (source, name) => source.match(new RegExp(`^    ${name}\\([\\s\\S]*?^    }`, 'm'))[0];
const drawerSource = read('features/appDrawer.js');
const probe = read('tools/probe/probe-ext/extension.js').split('async function settingsDrawer(ext, check) {')[1];
const openSource = probe.match(/^    const openDrawer = async \(\) => \{[\s\S]*?^    };/m)[0];
const main = {sessionMode: {currentMode: 'user'},
    layoutManager: {primaryIndex: 0, monitors: [{}], findIndexForActor: () => 0}};
const Drawer = new Function('Main', `return class {
    ${method(drawerSource, 'open')}
    ${method(drawerSource, 'close')}
    ${method(drawerSource, '_setLauncherMonitor')}
    ${method(drawerSource, '_hide')}
};`)(main);
const {taskbarEdge} = new Function(`${read('lib/taskbarGeometry.js').replace(/^export /gm, '')}\nreturn {taskbarEdge};`)();
class Bar {
    constructor(owner) {
        this._edgeName = taskbarEdge(owner._settings);
        this.launcher = {bar: this};
    }
    destroy() { this.destroyed = true; }
}
const Taskbar = new Function('Main', 'Taskbar', 'taskbarEdge', 'Shell', 'global', `return class {
    ${method(read('features/taskbar.js'), '_rebuild')}
};`)(main, Bar, taskbarEdge, {AppState: {RUNNING: 1}}, {compositor: {get_laters() {
    assert.fail('the scheduled callback clears its later before rebuilding');
}}});

async function test() {
    for (const [before, after] of [['left', 'bottom'], ['bottom', 'left'], ['right', 'bottom'], ['bottom', 'right']]) {
        const drawer = new Drawer();
        const actor = {visible: true, hide() { this.visible = false; }, get mapped() { return this.visible; }};
        Object.assign(drawer, {
            _enabled: true, isOpen: true, _monitorIndex: 0, _actor: actor, _extension: {_features: new Map()},
            _panel: {opacity: 255}, _sheetMotion: {}, _shiftRange: 800, _previous: new Map(),
            _wheelScroll: {stop() {}}, _fastScroller: {stop() {}},
            _cancelHandleDrag() {}, _closeMenu() {}, _cancelSearch() {}, _cancelResultsRender() {},
            _cancelResultReveal() {}, _stopSearchAnimation() {},
            _stopAnimation() {}, _clipSheet() {}, _setOpenProgress() {}, _animate() {}, syncStacking() {},
            _prepareOpen() { this.isOpen = actor.visible = true; return true; },
        });
        const row = {get mapped() { return actor.mapped; }};
        row._drawerSwitchButton = {get mapped() { return row.mapped; }};
        drawer._resultRows = new Map([['quick-settings:bluetooth', row]]);
        const taskbar = new Taskbar();
        Object.assign(taskbar, {
            _rebuildLater: 1, _settings: {get_string: () => after},
            _bars: [{_edgeName: before, destroy() { this.destroyed = true; }}],
            _drawer: () => drawer, _appSystem: {get_running: () => []}, _runningApps: new Map(),
            _extension: {_features: new Map()},
        });
        for (const name of ['_clearIconGeometry', 'hideTooltip', '_cancelDrags', '_restoreBarStacking',
            '_syncPanelInset', '_syncStyle', '_syncApps', 'queueApps', 'syncVisibility', 'setLauncherExpanded'])
            taskbar[name] = () => {};
        drawer._taskbar = taskbar;
        const oldBar = taskbar._bars[0];
        const rebuild = () => { taskbar._rebuildLater = 0; taskbar._rebuild(); };

        // Reproduce full7: close() retains the live row map while its root is hidden.
        rebuild();
        assert(!drawer.isOpen && !row._drawerSwitchButton.mapped);
        assert.equal(drawer._resultRows.get('quick-settings:bluetooth'), row);
        assert(oldBar.destroyed);

        // Repeat the same pending position restore with the real probe helper.
        actor.visible = drawer.isOpen = true;
        oldBar.destroyed = false;
        taskbar._bars = [oldBar];
        taskbar._rebuildLater = 1;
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
    console.log('settings drawer: deferred taskbar position restore, retained rows and replacement launcher PASS');
}
test().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
