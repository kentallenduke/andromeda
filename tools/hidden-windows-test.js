// No display, Shell or D-Bus: node tools/hidden-windows-test.js
/* global require, __dirname */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const read = name => fs.readFileSync(path.join(__dirname, '..', name), 'utf8');

class Signals {
    constructor() { this.signals = []; }
    connectObject(...args) {
        const owner = args.pop();
        for (let i = 0; i < args.length; i += 2)
            this.signals.push({name: args[i], callback: args[i + 1], owner});
    }
    disconnectObject(owner) { this.signals = this.signals.filter(signal => signal.owner !== owner); }
    emit(name, ...args) {
        for (const signal of [...this.signals]) {
            if (signal.name === name && this.signals.includes(signal))
                signal.callback(this, ...args);
        }
    }
}

const stage = {}, windowGroup = {}, liftGroup = {parent: stage};
const shell = {stage, window_group: windowGroup, window_manager: new Signals()};
const {isHiddenPlayerWindow, hasOnlyHiddenPlayerWindows, trackHiddenPlayerWindows, untrackHiddenPlayerWindows,
    WindowParentWatch} = new Function('global',
    read('lib/hiddenWindows.js').replace(/^export /gm, '') +
    '\nreturn {isHiddenPlayerWindow, hasOnlyHiddenPlayerWindows, trackHiddenPlayerWindows, untrackHiddenPlayerWindows, WindowParentWatch};')(shell);
const window = new Signals();
const actor = new Signals();
actor.meta_window = window;
actor.parent = windowGroup;
actor.visible = true;
actor.opacity = 255;
actor.get_parent = () => actor.parent;
const reparent = parent => {
    const old = actor.parent;
    actor.parent = parent;
    actor.emit('parent-set', old);
};
const setVisible = visible => {
    actor.visible = visible;
    actor.emit('notify::visible');
};
const setOpacity = opacity => {
    actor.opacity = opacity;
    actor.emit('notify::opacity');
};
window.get_compositor_private = () => null;
assert.equal(isHiddenPlayerWindow(null), false);
assert.equal(isHiddenPlayerWindow(window), false);
const changes = [];
const observer = new WindowParentWatch(changed => changes.push(isHiddenPlayerWindow(changed)));
observer.watch(window);
window.get_compositor_private = () => actor;
shell.window_manager.emit('map', actor);
assert.equal(isHiddenPlayerWindow(window), false);
const otherChanges = [];
const otherObserver = new WindowParentWatch(changed => otherChanges.push(isHiddenPlayerWindow(changed)));
otherObserver.watch(window);

const taskbar = read('features/taskbar.js');
const helpers = taskbar.slice(taskbar.indexOf('let settingsWindowTitle'), taskbar.indexOf('// Closing a menu'));
const extract = name => taskbar.match(new RegExp(`^    ${name}\\([\\s\\S]*?^    }`, 'm'))[0];
const actions = read('lib/appMenuActions.js').replace(/^import .*;\n/gm, '').replace(/^export /gm, '');
const {appWindows, visibleApp, runningApp, unlockItems} = new Function('Shell',
    'isHiddenPlayerWindow', 'hasOnlyHiddenPlayerWindows', `
    ${actions}
    const menuAppWindows = appWindows;
    return (() => {
        ${helpers}
        return {appWindows, visibleApp, runningApp, unlockItems: ({${extract('unlockItems')}}).unlockItems};
    })();
`)({AppState: {RUNNING: 1}}, isHiddenPlayerWindow, hasOnlyHiddenPlayerWindows);
const normal = {get_compositor_private: () => ({get_parent: () => windowGroup})};
let windows = [window];
const app = {get_windows: () => windows, state: 1, get_id: () => 'mpv.desktop', is_window_backed: () => false};
const button = {app, visible: true, _overflowed: false, _slot: {visible: true}};
const bar = {_bars: [{visible: true, _hidden: false, _allButtons: () => [button]}]};
assert(runningApp(app));
assert.deepEqual(unlockItems.call(bar), [button]);
reparent(liftGroup);
assert.equal(isHiddenPlayerWindow(window), false);
assert.deepEqual(changes, []);
reparent(stage);
assert.equal(isHiddenPlayerWindow(window), true);
assert(!runningApp(app));
assert(visibleApp(app), 'a desktop-backed favorite remains eligible');
assert.deepEqual(appWindows(app), [], 'hidden player produces neither a dot nor a window preview');
assert.deepEqual(unlockItems.call(bar), [], 'even a stale or pinned player button stays out of unlock');
windows = [window, normal];
assert(runningApp(app));
assert.deepEqual(appWindows(app), [normal]);
assert.deepEqual(unlockItems.call(bar), [button]);
windows = [window];
setOpacity(0);
setVisible(false);
reparent(null);
reparent(windowGroup);
assert.equal(isHiddenPlayerWindow(window), true);
assert(!runningApp(app), 'the hidden player stays off the shelf after returning to the window group');
assert.deepEqual(appWindows(app), []);
assert.deepEqual(changes, [true]);
setVisible(true);
assert.equal(isHiddenPlayerWindow(window), true, 'reparenting can show the actor while it is still transparent');
assert(!runningApp(app));
assert.deepEqual(changes, [true]);
setOpacity(1);
assert.equal(isHiddenPlayerWindow(window), false);
assert(runningApp(app));
assert.deepEqual(changes, [true, false]);
reparent(stage);
setVisible(false);
reparent(windowGroup);
assert.equal(isHiddenPlayerWindow(window), true);
window.emit('unmanaged');
assert.equal(isHiddenPlayerWindow(window), false, 'unmanage forgets the still-hidden window');
windows = [];
assert(runningApp(app), 'a running desktop-backed app can have zero windows');
assert.equal(observer.has(window), false);
assert.equal(actor.signals.length, 0);
assert.equal(window.signals.length, 0);
assert.deepEqual(otherChanges, [true, false, true], 'every watcher sees the same hide and show transitions');
observer.watch(window);
otherObserver.watch(window);
reparent(stage);
reparent(windowGroup);
observer.destroy();
assert.equal(isHiddenPlayerWindow(window), true);
assert.equal(window.signals.length, 2, 'The remaining watcher and shared tracker both observe unmanage');
const runtime = {};
trackHiddenPlayerWindows(runtime);
otherObserver.destroy();
assert.equal(window.signals.length, 1, 'The runtime reading hidden state keeps the shared handler alive');
assert.equal(isHiddenPlayerWindow(window), true);
untrackHiddenPlayerWindows(runtime);
assert.equal(window.signals.length, 0, 'Releasing the last owner disconnects unmanage even on a live window');
assert.equal(actor.signals.length, 0);
assert.equal(isHiddenPlayerWindow(window), false, 'Releasing the last owner clears remembered hidden state');
reparent(stage);
assert.equal(isHiddenPlayerWindow(window), true, 'Current stage parenting needs no tracker');
assert.equal(window.signals.length, 0, 'An ownerless query does not install a signal handler');
assert.equal(shell.window_manager.signals.length, 0);
console.log('hidden-windows: stage parenting, late actors, cleanup and taskbar running state PASS');
