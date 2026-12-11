/* global require, __dirname */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const source = ['../lib/sessionMode.js', '../features/fullscreenFront.js', '../lib/quickSettingsOpen.js']
    .map(file => fs.readFileSync(path.join(__dirname, file), 'utf8')).join('\n')
    .replace(/^import .*;\n/gm, '').replace(/^export /gm, '');
const load = new Function('global', 'Main', 'Meta', 'GLib', 'GObject',
    `${source}\nreturn {monitorInFullscreen, FullscreenFrontFeature, openQuickSettings};`);
const Meta = {
    WindowType: {NORMAL: 0, DIALOG: 1, MODAL_DIALOG: 2, UTILITY: 3, DOCK: 4},
    LaterType: {BEFORE_REDRAW: 1},
    Display: {$gtype: {}},
};
const workspace = {};
const primary = {x: 0, width: 800};
const secondary = {x: 800, width: 800};

class Emitter {
    handlers = [];

    connectObject(...args) {
        const owner = args.pop();
        for (let i = 0; i < args.length; i += 2)
            this.handlers.push({signal: args[i], callback: args[i + 1], owner});
    }

    disconnectObject(owner) {
        this.handlers = this.handlers.filter(handler => handler.owner !== owner);
    }

    emit(signal) {
        for (const handler of this.handlers) {
            if (handler.signal === signal)
                handler.callback(this);
        }
    }
}

function windowDouble({rect = primary, type = Meta.WindowType.NORMAL, fullscreen = false, above = false,
    minimized = false, hidden = false, showing = true, workspace: location = workspace, sticky = false,
    overrideRedirect = false, parent = null, skipTaskbar = false} = {}) {
    return Object.assign(new Emitter(), {
        minimized,
        is_hidden: () => hidden,
        showing_on_its_workspace: () => showing,
        located_on_workspace: active => sticky || location === active,
        is_override_redirect: () => overrideRedirect,
        get_window_type: () => type,
        is_above: () => above,
        get_frame_rect: () => ({overlap: monitor => rect.x < monitor.x + monitor.width && rect.x + rect.width > monitor.x}),
        get_transient_for: () => parent,
        is_fullscreen: () => fullscreen,
        is_skip_taskbar: () => skipTaskbar,
    });
}

const fullscreen = windowDouble({fullscreen: true});
const normal = windowDouble();
const pip = windowDouble({above: true});
const {monitorInFullscreen} = load(null, null, Meta);
const countsAsFullscreen = (stack, {mutter = true, launcher = -1, focus = fullscreen} = {}) =>
    monitorInFullscreen(mutter, 0, new Set([launcher]), primary, stack, workspace, focus);
assert.equal(countsAsFullscreen([normal, fullscreen]), true);
assert.equal(countsAsFullscreen([fullscreen, normal]), false);
assert.equal(countsAsFullscreen([fullscreen, windowDouble({type: Meta.WindowType.MODAL_DIALOG,
    parent: windowDouble({type: Meta.WindowType.DIALOG, parent: fullscreen})})]), true);
assert.equal(countsAsFullscreen([fullscreen, pip]), true);
assert.equal(countsAsFullscreen([fullscreen, pip], {focus: pip}), false);
for (const options of [
    {minimized: true}, {hidden: true}, {showing: false}, {workspace: {}}, {overrideRedirect: true},
    {type: Meta.WindowType.DOCK}, {rect: secondary}, {skipTaskbar: true},
    {parent: windowDouble({skipTaskbar: true})},
])
    assert.equal(countsAsFullscreen([fullscreen, windowDouble(options)]), true, JSON.stringify(options));
assert.equal(countsAsFullscreen([fullscreen, windowDouble({workspace: {}, sticky: true})]), false);
assert.equal(countsAsFullscreen([fullscreen, windowDouble({rect: {x: 799, width: 10}})]), false);
assert.equal(countsAsFullscreen([windowDouble({fullscreen: true, skipTaskbar: true})]), true);
assert.equal(countsAsFullscreen([fullscreen], {launcher: 0}), false);
assert.equal(countsAsFullscreen([fullscreen], {launcher: 1}), true);
assert.equal(countsAsFullscreen([fullscreen], {mutter: false}), false);
assert.equal(countsAsFullscreen([]), false);

let fullscreenHook;
class Display extends Emitter {
    mutter = [true, true];
    stack = [fullscreen, windowDouble({rect: secondary, fullscreen: true})];
    focus_window = fullscreen;

    get_n_monitors() { return this.mutter.length; }
    get_monitor_in_fullscreen(index) { return this.mutter[index]; }
    get_monitor_geometry(index) { return [primary, secondary][index]; }
    list_all_windows() { return this.stack; }
    sort_windows_by_stacking(windows) { return windows; }

    emit(signal) {
        if (signal === 'in-fullscreen-changed') {
            if (fullscreenHook)
                assert.equal(fullscreenHook(null, [this]), true);
        }
        super.emit(signal);
    }
}

const display = new Display();
const workspaceManager = Object.assign(new Emitter(), {get_active_workspace: () => workspace});
const layoutManager = Object.assign(new Emitter(), {primaryIndex: 0});
const sessionMode = Object.assign(new Emitter(), {currentMode: 'user'});
const menu = Object.assign(new Emitter(), {open: () => assert.fail('released Quick Settings request opened')});
const indicator = Object.assign(new Emitter(), {menu, mapped: true, reactive: true});
const panel = Object.assign(new Emitter(), {statusArea: {quickSettings: indicator}, translation_y: 0});
const pending = new Map();
let nextId = 0;
const laters = {
    add(type, callback) {
        assert.equal(type, Meta.LaterType.BEFORE_REDRAW);
        pending.set(++nextId, callback);
        return nextId;
    },
    remove(id) { assert(pending.delete(id)); },
};
function redraw() {
    assert.equal(pending.size, 1);
    const [id, callback] = pending.entries().next().value;
    pending.delete(id);
    assert.equal(callback(), false);
    assert.equal(pending.size, 0);
}
const GObject = {
    signal_lookup(name, type) {
        assert.equal(name, 'in-fullscreen-changed');
        assert.equal(type, Meta.Display.$gtype);
        return 1;
    },
    signal_add_emission_hook(signal, detail, hook) {
        assert.equal(signal, 1);
        assert.equal(detail, 0);
        fullscreenHook = hook;
        return 2;
    },
    signal_remove_emission_hook(signal, id) {
        assert.equal(signal, 1);
        assert.equal(id, 2);
        fullscreenHook = null;
    },
};
const unredirect = [];
const compositor = {
    get_laters: () => laters,
    disable_unredirect: () => unredirect.push('hold'),
    enable_unredirect: () => unredirect.push('release'),
};
const timers = new Map();
const GLib = {SOURCE_REMOVE: false,
    timeout_add(_priority, _delay, callback) { timers.set(++nextId, callback); return nextId; },
    source_remove(id) { assert(timers.delete(id)); },
};
const {FullscreenFrontFeature, openQuickSettings} = load({display, workspace_manager: workspaceManager, compositor},
    {layoutManager, panel, sessionMode}, Meta, GLib, GObject);
const original = display.get_monitor_in_fullscreen;
const seen = [];
const stock = {};
display.connectObject('in-fullscreen-changed', () => {
    seen.push([display.get_monitor_in_fullscreen(0), display.get_monitor_in_fullscreen(1)]);
}, stock);
const features = new Map();
const feature = new FullscreenFrontFeature({_features: features});
feature.enable();
assert(Object.hasOwn(display, 'get_monitor_in_fullscreen'));
assert.deepEqual(seen, []);
display.stack.push(normal);
display.emit('restacked');
display.emit('notify::focus-window');
workspaceManager.emit('active-workspace-changed');
layoutManager.emit('monitors-changed');
redraw();
assert.deepEqual(seen, [[false, true]]);
display.emit('restacked');
redraw();
assert.equal(seen.length, 1);

display.stack.pop();
display.emit('restacked');
display.mutter[1] = false;
display.emit('in-fullscreen-changed');
assert.equal(pending.size, 0);
assert.deepEqual(seen.at(-1), [true, false], 'stock sees the refreshed cache during the native signal');
assert.equal(seen.length, 2, 'native changes are not re-emitted');
feature.setLauncherMonitor(0);
feature.setLauncherMonitor(-1);
redraw();
assert.equal(seen.length, 2, 'an open and close in the same frame do not emit');
feature.setLauncherMonitor(0);
redraw();
assert.deepEqual(seen.at(-1), [false, false]);
assert.equal(feature.isMutterFullscreen(0), true, 'the original fullscreen state ignores launcher holds');
feature.setLauncherMonitor(-1);
feature.disable();
assert.equal(feature.isMutterFullscreen(0), false);
assert(!Object.hasOwn(display, 'get_monitor_in_fullscreen'));
assert.equal(display.get_monitor_in_fullscreen, original);
assert.deepEqual(seen, [[false, true], [true, false], [false, false], [true, false]]);
assert.equal(pending.size, 0);
assert.equal(fullscreenHook, null);
assert.deepEqual(display.handlers.map(handler => handler.owner), [stock]);
assert.equal(workspaceManager.handlers.length, 0);
assert.equal(layoutManager.handlers.length, 0);
feature.enable();
feature.disable();
assert.equal(seen.length, 4, 'disable emits only if restoring Mutter changes a value');
features.set('app-drawer', {launcherMonitor: 0});
feature.enable();
assert.deepEqual(seen.at(-1), [false, false], 'enabling while the drawer is visible reveals its monitor');
feature.disable();
assert.deepEqual(seen.slice(4), [[false, false], [true, false]]);

features.delete('app-drawer');
const frame = {x: 850, width: 300};
const movingWindow = windowDouble({rect: frame});
display.stack.push(movingWindow);
display.focus_window = movingWindow;
feature.enable();
assert.equal(display.get_monitor_in_fullscreen(0), true);
frame.x = 750;
movingWindow.emit('position-changed');
assert.equal(pending.size, 1, 'moving the focused window queues a redraw');
frame.width = 350;
movingWindow.emit('size-changed');
assert.equal(display.get_monitor_in_fullscreen(0), true);
redraw();
assert.equal(display.get_monitor_in_fullscreen(0), false, 'the moved window overlaps the fullscreen monitor');

display.focus_window = fullscreen;
display.emit('notify::focus-window');
redraw();
movingWindow.emit('position-changed');
assert.equal(pending.size, 0, 'moving the previously focused window queues nothing');
fullscreen.emit('size-changed');
redraw();

display.focus_window = movingWindow;
display.emit('notify::focus-window');
redraw();
display.stack.pop();
movingWindow.emit('unmanaged');
assert.equal(movingWindow.handlers.length, 0, 'unmanaging the focused window removes its handlers');
display.focus_window = fullscreen;
display.emit('notify::focus-window');
feature.disable();
assert.equal(fullscreen.handlers.length, 0, 'disabling removes the focused window handlers');
fullscreen.emit('position-changed');
assert.equal(pending.size, 0);

feature.enable();
feature.setRevealMonitors('taskbar', [0]);
redraw();
assert.deepEqual(seen.at(-1), [false, false]);
assert.deepEqual(unredirect, ['hold']);
const revealed = seen.length;
feature.setRevealMonitors('taskbar', [0]);
assert.equal(pending.size, 0, 'identical holds do not queue a recompute');
assert.equal(seen.length, revealed);
feature.setRevealMonitors('taskbar', []);
redraw();
assert.deepEqual(seen.at(-1), [true, false]);
assert.deepEqual(unredirect, ['hold', 'release']);

feature.setLauncherMonitor(0);
redraw();
assert.deepEqual(unredirect, ['hold', 'release'], 'the launcher supplies its own hold');
feature.setRevealMonitors('taskbar', [0, 1]);
redraw();
const shared = seen.length;
feature.setRevealMonitors('taskbar', [1, 0, 0]);
assert.equal(pending.size, 0, 'the hold is a set of monitors');
feature.setLauncherMonitor(-1);
redraw();
assert.equal(seen.length, shared, 'the taskbar still reveals monitor 0 after the launcher closes');
assert.deepEqual(unredirect, ['hold', 'release', 'hold']);

display.mutter[1] = true;
display.emit('in-fullscreen-changed');
assert.deepEqual(seen.at(-1), [false, false]);
assert.deepEqual(unredirect, ['hold', 'release', 'hold'], 'two fullscreen monitors share one compositor hold');
display.mutter[0] = display.mutter[1] = false;
display.emit('in-fullscreen-changed');
assert.deepEqual(unredirect, ['hold', 'release', 'hold', 'release']);
display.mutter[0] = true;
display.emit('in-fullscreen-changed');
assert.deepEqual(unredirect, ['hold', 'release', 'hold', 'release', 'hold']);
feature.setLauncherMonitor(0);
feature.setRevealMonitors('test', [0]);
feature.disable();
assert.equal(pending.size, 0);
assert.deepEqual(unredirect, ['hold', 'release', 'hold', 'release', 'hold', 'release']);
feature.enable();
assert.equal(display.get_monitor_in_fullscreen(0), true, 'disable clears all reveal owners');
features.set('fullscreen-front', feature);
feature.setLauncherMonitor(0);
redraw();
panel.translation_y = -16;
indicator.mapped = false;
openQuickSettings({}, {_features: features});
redraw();
assert.equal(timers.size, 1, 'the unmapped indicator starts a map deadline');
indicator.mapped = true;
indicator.emit('notify::mapped');
assert.equal(timers.size, 0, 'mapping clears the deadline while the slide is in progress');
assert.equal(panel.handlers.length, 1, 'Quick Settings keeps waiting for the slide');
feature.disable();
assert([panel, indicator, menu, layoutManager, sessionMode].every(actor => !actor.handlers.length),
    'disabling fullscreen-front releases the waiting request even while the indicator stays mapped');
panel.translation_y = 0;
panel.emit('notify::translation-y');
assert.equal(pending.size, 0, 'a later slide completion cannot queue an open');
console.log('Fullscreen front-window rule, override and reveal holds passed');
