// No compositor or D-Bus: real placement methods, deferred Wayland acks and procfs ancestry.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {isHiddenPlayerWindow} from '../lib/hiddenWindows.js';

const assert = (condition, message) => {
    if (!condition)
        throw new Error(message);
};
const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const read = path => new TextDecoder().decode(root.resolve_relative_path(path).load_contents(null)[1]);
const scopedCommand = new Function('GLib', read('lib/helperScope.js').replace(/^import .*;\n/gm, '')
    .replace('export function ', 'return function '))({
    getenv: () => '/tmp/fixture-runtime', find_program_in_path: () => '/usr/bin/systemd-run',
    file_test: () => true, FileTest: {EXISTS: 1},
});
const scoped = scopedCommand(['gjs', '-m', 'helper.js'],
    {unit: 'our.scope', memoryHigh: '3G', memoryMax: '4G', swapMax: '1G'});
assert(scoped.includes('--unit=our.scope') && scoped.includes('MemoryHigh=3G') &&
    scoped.includes('MemoryMax=4G') && scoped.includes('MemorySwapMax=1G') && scoped.at(-1) === 'helper.js',
'named helper scopes retain the existing memory limits and command');
const earlySource = read('lib/webWindowPlacement.js').replace(/^import .*;\n/gm, '').replace('export class ', 'return class ');
let serial = 0;
const emitter = () => ({signals: new Map(),
    connect(name, callback) { const id = ++serial; this.signals.set(id, {name, callback}); return id; },
    disconnect(id) { this.signals.delete(id); },
    emit(name) {
        for (const [id, signal] of [...this.signals])
            if (this.signals.has(id) && signal.name === name)
                signal.callback(this);
    }});
const laters = new Map();
const globals = {compositor: {get_laters: () => ({
    add(_type, callback) { const id = ++serial; laters.set(id, callback); return id; },
    remove(id) { laters.delete(id); },
})}};
const meta = {WindowType: {NORMAL: 0, DIALOG: 1, POPUP_MENU: 2}, LaterType: {BEFORE_REDRAW: 0}};
const load = (gio = Gio) => new Function('Gio', 'GLib', 'Meta', 'global', 'isHiddenPlayerWindow', earlySource)
    (gio, GLib, meta, globals, isHiddenPlayerWindow);
const WebWindowPlacement = load();
const flush = () => {
    for (const [id, callback] of [...laters]) {
        laters.delete(id);
        callback();
    }
};
const rect = {x: 1136, y: 200, width: 640, height: 845};
const helper = {engine: 'chromium', processPid: 42};
const window = (pid = 42, delayed = false) => Object.assign(emitter(), {
    pid, type: meta.WindowType.NORMAL, parent: null, monitor: 0,
    frame: {x: 400, y: 100, width: 700, height: 500}, calls: [],
    get_pid() { return this.pid; }, get_window_type() { return this.type; },
    get_transient_for() { return this.parent; }, get_monitor() { return this.monitor; },
    get_frame_rect() { return this.frame; },
    move_to_monitor(index) { this.calls.push('monitor'); this.monitor = index; },
    move_resize_frame(_user, x, y, width, height) {
        this.calls.push('frame');
        this.requested = {x, y, width, height};
        if (!delayed)
            this.ack();
    },
    ack() { this.frame = this.requested; this.emit('position-changed'); this.emit('size-changed'); },
});
const newActor = () => {
    const object = Object.assign(emitter(), {_opacity: 255, remove_transition() {}, get_transition: () => null});
    Object.defineProperty(object, 'opacity', {
        get() { return this._opacity; },
        set(value) { this._opacity = value; this.emit('notify::opacity'); },
    });
    return object;
};
const placement = (win, owner = helper, Class = WebWindowPlacement) => {
    let ready = 0;
    const early = new Class(win, owner, {index: 1}, rect, () => ready++);
    early.start();
    return {early, ready: () => ready};
};

{
    const win = window(), a = newActor(), {early} = placement(win);
    assert(early.owned && !win.calls.length, 'identify at creation, defer geometry until type/transient hints and initial placement are settled');
    early.map(a);
    assert(early.ready && early.matches() && win.calls.join() === 'monitor,frame', 'map places synchronously, monitor before frame');
    assert(a.opacity === 255 && !a.signals.size, 'an immediate move preserves the stock map animation');
    early.map(a);
    flush();
    assert(win.calls.length === 2, 'repeated map and later callbacks never move a placed window');
    early.stop();
}
{
    const win = window(0), a = newActor(), {early} = placement(win);
    win.pid = 42;
    early.map(a);
    assert(early.ready && early.matches() && win.calls.join() === 'monitor,frame', 'late process credentials are checked again before map');
    early.stop();
}
{
    const win = window(42, true), a = newActor(), {early, ready} = placement(win);
    early.map(a);
    assert(a.opacity === 0 && !early.ready, 'a Wayland resize must remain invisible until ack');
    a.opacity = 150;
    assert(a.opacity === 0, 'stock opacity animation cannot expose an unplaced frame');
    flush();
    assert(a.opacity === 0 && !ready(), 'first redraw cannot reveal the centered old buffer');
    win.ack();
    flush();
    assert(early.ready && ready() === 1 && a.opacity === 255 && early.matches(), 'first visible frame has the exact rect after ack');
    assert(win.calls.length === 2 && !a.signals.size && !win.signals.size, 'ack only reveals; no later geometry calls or retained signals');
    early.stop();
}
for (const kind of ['dialog', 'popup', 'transient', 'late-transient']) {
    const win = window(), a = newActor();
    if (kind === 'dialog') win.type = meta.WindowType.DIALOG;
    if (kind === 'popup') win.type = meta.WindowType.POPUP_MENU;
    if (kind === 'transient') win.parent = {};
    const {early} = placement(win);
    if (kind === 'late-transient') win.parent = {};
    early.map(a);
    assert(!win.calls.length && a.opacity === 255, `${kind} must never be moved or hidden`);
    early.stop();
}
{
    const win = window(), a = newActor(), {early} = placement(win, {engine: 'webkit', processPid: 42});
    early.map(a);
    assert(early.matches(), 'WebKit uses its own gjs process before an application id/title is available');
    early.stop();
}
// Exact cgroup unit membership, including subgroups, without any ancestry I/O.
for (const suffix of ['', '/child']) {
    let reads = 0;
    const Scoped = load({Cancellable: Gio.Cancellable, File: {new_for_path(path) {
        assert(path === '/proc/99/cgroup', 'scope identity requires only one small proc read');
        return {load_contents() { reads++; return [true, new TextEncoder().encode(`0::/user.slice/our.scope${suffix}\n`)]; }};
    }}});
    const win = window(99), a = newActor(), {early} = placement(win, {...helper, scope: 'our.scope'}, Scoped);
    early.map(a);
    assert(reads === 1 && early.matches(), 'scope identifies a browser before the CDP ready pid');
    early.stop();
}
{
    const ForeignScope = load({Cancellable: Gio.Cancellable, File: {new_for_path() {
        return {load_contents: () => [true, new TextEncoder().encode('0::/user.slice/our.scope-other\n')]};
    }}});
    const win = window(99), a = newActor(), {early} = placement(win, {scope: 'our.scope'}, ForeignScope);
    early.map(a);
    assert(!early.owned && !win.calls.length && a.opacity === 255, 'a prefix of another scope is not ownership');
    early.stop();
}
{
    const win = window(42, true), a = newActor(), {early} = placement(win);
    early.map(a);
    a.get_transition = () => ({});
    win.ack();
    flush();
    assert(early.ready && a.opacity === 0 && !a.signals.size, 'release lets an active stock opacity animation continue');
    a.opacity = 255;
    assert(a.opacity === 255, 'the stock animation can reveal the correctly placed window');
    early.stop();
}
{
    const callbacks = [];
    const Async = load({Cancellable: Gio.Cancellable, File: {new_for_path() { return {
        load_contents_async(cancel, callback) { callbacks.push({cancel, callback}); },
    }; }}});
    const win = window(99), a = newActor(), {early} = placement(win, helper, Async);
    early.map(a);
    assert(a.opacity === 0 && !win.calls.length, 'pending ancestry cannot leak a centered frame');
    early.stop();
    assert(a.opacity === 255 && !a.signals.size && !win.signals.size && !laters.size, 'stop restores opacity and removes all signals and laters');
    assert(callbacks[0].cancel.is_cancelled(), 'stop cancels ancestry reads');
    callbacks[0].callback({load_contents_finish: () => [true, new TextEncoder().encode('PPid:\t42\n')]}, {});
    assert(!win.calls.length && !laters.size, 'an async completion after stop cannot move or hide a window');
}
{
    const win = window(42, true), a = newActor(), {early} = placement(win);
    early.map(a);
    early.stop(true);
    assert(a.opacity === 0 && !a.signals.size && !win.signals.size && !laters.size, 'unmanaged removes callbacks without restoring a dying actor');
}
// Real unscoped helper descendants, not a mocked process tree. Neither process uses a bus/display.
const process = Gio.Subprocess.new(['python3', '-I', '-c',
    'import subprocess, sys\np = subprocess.Popen([sys.executable, "-I", "-c", "import time; time.sleep(30)"])\nprint(p.pid, flush=True)\ntry: sys.stdin.read()\nfinally: p.terminate(); p.wait()'],
Gio.SubprocessFlags.STDIN_PIPE | Gio.SubprocessFlags.STDOUT_PIPE);
try {
    const input = new Gio.DataInputStream({base_stream: process.get_stdout_pipe()});
    const pid = Number(input.read_line_utf8(null)[0]);
    input.close(null);
    const win = window(pid), a = newActor();
    const {early} = placement(win, {engine: 'chromium', processPid: Number(process.get_identifier())});
    early.map(a);
    const loop = new GLib.MainLoop(null, false);
    let expired = false;
    const deadline = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 3000, () => {
        expired = true; loop.quit(); return GLib.SOURCE_REMOVE;
    });
    const poll = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1, () => {
        if (early.pending) return GLib.SOURCE_CONTINUE;
        flush(); loop.quit(); return GLib.SOURCE_REMOVE;
    });
    loop.run();
    if (expired) GLib.source_remove(poll);
    else GLib.source_remove(deadline);
    assert(!expired && early.owned && early.ready && early.matches() && a.opacity === 255,
        'async real procfs ancestry places an unscoped helper child before it is visible');
    early.stop();
} finally {
    process.get_stdin_pipe().close(null);
    process.wait(null);
}
// Also run the real overlay's reservation/selection teardown checks outside Shell.
const overlayText = read('features/magicPointerOverlay.js');
const overlaySource = overlayText.slice(overlayText.indexOf('export class ')).replace('export class ', 'return class ');
const Overlay = new Function(overlaySource)();
const probe = read('tools/probe/probe-ext/extension.js');
const reservations = probe.slice(probe.indexOf('function magicPointerPlacementReservations('),
    probe.indexOf('\nfunction magicPointerPlacementFrames('));
const check = (name, condition) => assert(condition, name);
new Function('Gio', 'GLib', `return ${reservations};`)(Gio, GLib)(Overlay.prototype, check, WebWindowPlacement, isHiddenPlayerWindow);
assert(!laters.size, 'all placement laters must be removed');
print('Magic Pointer placement: first visible rect, delayed ack, process/cgroup identity, popup exclusion, reservations and cancellation PASS');
