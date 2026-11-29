// gjs -m tools/pixel-shift-test.js
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {nextPixelShiftChange, pixelShiftOffset} from '../lib/pixelShiftSchedule.js';

function assert(condition, message) {
    if (!condition)
        throw new Error(message);
}

const SECOND = 1e6;
const MINUTE = 60 * SECOND;
function reference(time, period) {
    let fraction = (time % period) / (period / 2);
    if (fraction > 1)
        fraction = 2 - fraction;
    return Math.min(4, Math.floor(5 * fraction)) - 2;
}
for (const minutes of [0, 1, 5.375, 10.75, 16.125, 21.5, 22, 32.25, 33.5, 36, 42.9, 43, 67, 1440]) {
    const [x, y] = pixelShiftOffset(minutes * MINUTE);
    assert(x === reference(minutes, 43) && y === reference(minutes, 67), `reference zigzag at ${minutes} min`);
}

for (const [axis, period] of [43, 67].entries()) {
    const step = period * MINUTE / 10;
    // Each half has five intervals of exactly one step, including the left
    // endpoint on the rise and the right endpoint on the descent.
    for (let tenth = 0; tenth < 10; tenth++) {
        const expected = Math.min(tenth, 9 - tenth) - 2;
        const start = tenth * step + (tenth < 5 ? 0 : 1);
        for (const time of [start, start + step / 2, start + step - 1])
            assert(pixelShiftOffset(time)[axis] === expected, `${period} min axis dwells at ${expected} in interval ${tenth}`);
    }
}

const xStep = 43 * MINUTE / 10, yStep = 67 * MINUTE / 10;
assert(nextPixelShiftChange(0) === 4.3 * MINUTE, 'the first x transition is at 4.3 min');
assert(nextPixelShiftChange(xStep) === yStep, 'the first y transition is at 6.7 min');
assert(nextPixelShiftChange(5 * xStep) === 6 * xStep + 1, 'the x peak holds through the sixth boundary');
assert(nextPixelShiftChange(6 * yStep - 2 * SECOND) === 6 * yStep + 1,
    'the y descent changes one microsecond after the boundary');
assert(nextPixelShiftChange(30 * xStep - 1) === 31 * xStep, 'the x trough holds across rollover');
assert(nextPixelShiftChange(xStep - 1) === xStep - 1 + SECOND,
    'a change less than one second away uses the minimum delay');

const now = 29_909_134 * MINUTE;
const pairs = new Set();
for (let time = now; time < now + 43 * 67 * MINUTE; time += 23 * SECOND) {
    const [x, y] = pixelShiftOffset(time);
    assert([x, y].every(axis => Number.isInteger(axis) && axis >= -2 && axis <= 2), 'whole pixels in range');
    pairs.add(`${x},${y}`);
    const next = nextPixelShiftChange(time);
    assert(next >= time + SECOND, 'next change is at least one second ahead');
    if (next > time + SECOND) {
        const [beforeX, beforeY] = pixelShiftOffset(next - 1);
        const [afterX, afterY] = pixelShiftOffset(next);
        assert(x === beforeX && y === beforeY, 'the earlier offset holds until the boundary');
        assert(x !== afterX || y !== afterY, 'at least one axis changes at the scheduled boundary');
    }
}
assert(pairs.size === 25, `the joint period visits all 25 offset pairs, got ${pairs.size}`);
print('Pixel shift schedule: equal dwell, all 25 pairs, threshold timing and minimum delay PASS');

// Exercise the source and the D-Bus property reply without a Shell or session bus.
const file = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent().resolve_relative_path('features/pixelShift.js');
const source = new TextDecoder().decode(file.load_contents(null)[1])
    .replace(/^import[^;]+;\n/gmu, '').replace('export class ', 'class ');
const monitor = {index: 0, fullscreen: false};
const actor = () => ({
    translation_x: 0, translation_y: 0,
    connectObject() {}, disconnectObject() {},
    set(values) { Object.assign(this, values); },
});
const panel = {_leftBox: actor(), _centerBox: actor(), _rightBox: actor()};
const desktop = {_layer: actor(), _pinnedLayer: actor()};
const taskbar = {_bars: [{monitorIndex: 0, _content: actor()}], queueIconGeometry() {}};
const shield = {locked: false, disconnectObject() {}};
const main = {layoutManager: {primaryIndex: 0, monitors: [monitor], disconnectObject() {}}, panel,
    screenShield: shield, uiGroup: {get_children: () => []}};
const shell = {stage: {mapped: true, disconnectObject() {}},
    display: {get_monitor_in_fullscreen: () => monitor.fullscreen, disconnectObject() {}}};
const Feature = new Function('Gio', 'GLib', 'Main', 'global', 'pixelShiftOffset', 'nextPixelShiftChange',
    `${source}\nreturn PixelShiftFeature;`)(Gio, GLib, main, shell, pixelShiftOffset, nextPixelShiftChange);
const feature = new Feature({_features: new Map([['desktop', desktop], ['taskbar', taskbar]])});
const layout = main.layoutManager;
const pendingReads = [];
let mode = 0;
Object.assign(feature, {
    _actors: new Set(), _active: new Set(), _layout: layout.monitors,
    _oled: new Map([[0, '[0,"eDP-1"]']]), _cache: new Map(),
    _theme: {scale_factor: 2, disconnectObject() {}}, _now: () => 0,
    _monitorManager: {
        get_logical_monitors: () => ['HDMI-1', 'eDP-1'].map((connector, index) => ({
            get_number: () => index, get_monitors: () => [{get_connector: () => connector}],
        })),
        disconnectObject() {},
    },
    _detectPanel(_panel, connector, cancellable) {
        const {promise, resolve} = Promise.withResolvers();
        pendingReads.push({connector, cancellable, resolve});
        return promise;
    },
    _powerProxy: {
        call(_method, _args, _flags, _timeout, _cancel, done) { done(this, null); },
        call_finish() { return new GLib.Variant('(v)', [new GLib.Variant('i', mode)]); },
        disconnectObject() {},
    },
});
const primaryActors = [panel._leftBox, panel._centerBox, panel._rightBox, desktop._layer, desktop._pinnedLayer];
const atOffset = (value, offset) => value.translation_x === offset && value.translation_y === offset;
const positionIs = offset => [...primaryActors, ...taskbar._bars.map(bar => bar._content)]
    .every(value => atOffset(value, offset));
const nextIdle = () => new Promise(resolve => GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
    resolve();
    return GLib.SOURCE_REMOVE;
}));
const context = GLib.MainContext.default();
let syncIdle;
try {
    feature._readPowerMode();
    const activeSource = feature._timer;
    assert(positionIs(-4) && context.find_source_by_id(activeSource)?.get_priority() === GLib.PRIORITY_LOW,
        'OLED chrome gets the scaled offset and a low-priority source');
    mode = 3;
    feature._readPowerMode();
    assert(positionIs(0) && !feature._timer && !context.find_source_by_id(activeSource),
        'DPMS blanking cancels the source');
    mode = 0;
    feature._readPowerMode();
    assert(positionIs(-4) && feature._timer, 'unblanking reapplies the wall-clock offset');
    monitor.fullscreen = true;
    feature._sync();
    assert(positionIs(0) && !feature._timer, 'fullscreen suppresses the shift and source');
    monitor.fullscreen = false;
    shield.locked = true;
    feature._sync();
    assert(positionIs(0) && !feature._timer, 'locking suppresses the shift and source');
    shield.locked = false;
    feature._sync();
    assert(positionIs(-4) && feature._timer, 'unlocking reapplies the wall-clock offset');

    // An LCD takes over index 0 while the OLED moves to index 1.
    const oldTimer = feature._timer;
    layout.monitors = [{index: 0}, {index: 1}];
    feature.monitorLayoutChanged();
    assert(positionIs(0) && !feature._active.size && !context.find_source_by_id(oldTimer),
        'monitor changes synchronously clear offsets, active detections and the timer before rebuild');
    const detectionIdle = feature._detectIdle;
    taskbar._bars = layout.monitors.map(({index}) => ({monitorIndex: index, _content: actor()}));
    feature.syncActors();
    feature.monitorLayoutChanged(); // The pixel shift signal handler also sees the new layout.
    assert(positionIs(0) && !pendingReads.length && detectionIdle === feature._detectIdle,
        'the rebuilt chrome stays at rest and EDID reads are deferred once per layout');
    await nextIdle();
    const staleReads = pendingReads.splice(0);
    assert(staleReads.length === 2 && positionIs(0), 'both connector reads start after the rebuild');

    layout.monitors = layout.monitors.map(value => ({...value}));
    feature.monitorLayoutChanged();
    assert(staleReads.every(({cancellable}) => cancellable.is_cancelled()), 'a new layout cancels the in-flight reads');
    await nextIdle();
    for (const {connector, resolve} of staleReads)
        resolve(connector === 'HDMI-1');
    await nextIdle();
    assert(positionIs(0) && !feature._timer, 'stale OLED detection cannot shift the LCD or arm a timer');

    assert(pendingReads.length === 2, 'the current layout starts fresh connector reads');
    for (const {connector, resolve} of pendingReads)
        resolve(connector === 'eDP-1');
    await nextIdle();
    const onlyOledShifted = () => [...primaryActors, taskbar._bars[0]._content].every(value => atOffset(value, 0)) &&
        atOffset(taskbar._bars[1]._content, -4);
    assert(onlyOledShifted() && feature._timer, 'current detection reapplies the offset only to OLED chrome');

    feature._queueSync();
    syncIdle = feature._syncIdle;
    assert(syncIdle && onlyOledShifted() && !feature._timer, 'stage mapping defers actor changes to idle');
} finally {
    feature.disable();
}
assert(positionIs(0) && !feature._timer && !context.find_source_by_id(syncIdle),
    'disable restores all translations and removes the pending source');
print('Pixel shift lifecycle: DPMS, fullscreen, lock, monitor changes and disable PASS');
