// No display, Shell or D-Bus: node tools/probe-motion-geometry-test.js
/* global require, __dirname */
const fs = require('fs');
const path = require('path');
const assert = require('assert/strict');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const tray = read('tools/probe/systemTray.js');
const trayGeometry = new Function(tray.slice(tray.indexOf('function trayStatusGeometry('),
    tray.indexOf('export async function')) + '\nreturn trayStatusGeometry;')();
for (const [monitorScale, uiScale] of [[1, 1], [5 / 3, 1], [2, 2]]) {
    for (const textScale of [1, 1.25]) {
        const size = 16.00104921875 * textScale * uiScale;
        const width = Math.round(size) + 24 * uiScale;
        const trayBox = [100, 0, width, 36 * uiScale];
        for (const role of ['clipboard', 'magic-pointer', 'notifications']) {
            const neighbourBox = [200, 0, role === 'magic-pointer' ? 40 * uiScale : width, 36 * uiScale];
            assert(trayGeometry(size, size, trayBox, neighbourBox, role, uiScale).fits,
                `${monitorScale}/${textScale}: fractional em length, integer glyph and each specified button width`);
            for (const [wrongSize, wrongTray, wrongNeighbour] of [
                [size + 2, trayBox, neighbourBox],
                [size, trayBox, [200, 0, neighbourBox[2] + 3, neighbourBox[3]]],
                [size, trayBox, [200, 0, neighbourBox[2], neighbourBox[3] - 3]],
                ...(role === 'magic-pointer' ? [[size, [100, 0, width + 3, 36 * uiScale], neighbourBox]] : []),
            ]) {
                assert(!trayGeometry(size, wrongSize, wrongTray, wrongNeighbour, role, uiScale).fits,
                    'wrong icon sizes, heights and either button width still fail');
            }
        }
    }
}

const probe = read('tools/probe/probe-ext/extension.js');
// Use the real hook/restore machinery: work spans must preserve returns, nested
// timings, method ownership and the normal rendering path when tracing stops.
{
    let time = 0;
    const events = [];
    const traceSource = read('lib/motionTrace.js').replace(/^import .*;\n/gm, '').replace(/^export /gm, '');
    const MotionTrace = new Function('global', `${traceSource}\nreturn MotionTrace;`)(
        {stage: {disconnect() { assert.fail('no stage hooks in this fixture'); }}});
    const trace = new MotionTrace();
    trace.mark = (ev, data) => events.push({ev, ...data});
    const d = Object.create({
        _position(depth = 0) {
            if (depth) this._position(depth - 1);
            time += 5;
        },
        _prepareOpen(value) { this._position(); time += 10; return value; },
        _releaseSurface() { time += 80; this._surface.enabled = false; },
        _queryChanged() { time += 7; }, _syncStyle() { time += 9; },
    });
    d._surface = {enabled: true};
    d._actor = {visible: false};
    const original = d._releaseSurface;
    d._releaseSurface = original; // Exercise restoration of an own method too.
    const armSource = read('lib/drawerMotionTrace.js').match(/^    _arm\([\s\S]*?^    }/m)[0];
    const arm = new Function('GLib', `return {${armSource}}._arm;`)({get_monotonic_time: () => time});
    const owner = {_drawer: d, _trace: trace};
    arm.call(owner);
    const hooks = trace._hooks.length;
    arm.call(owner);
    assert.equal(trace._hooks.length, hooks, 'rearming cannot stack wrappers');
    assert.equal(d._prepareOpen(37), 37, 'work spans preserve this and return values');
    assert.equal(events.find(event => event.ev === 'drawer.work.prepare-open.done').elapsed_us, 15);
    assert.equal(events.find(event => event.ev === 'drawer.work.position.done').elapsed_us, 5);
    d._position(1);
    assert.deepEqual(events.filter(event => event.ev === 'drawer.work.position.done').map(event => event.elapsed_us),
        [5, 5, 10], 'recursive work retains each start time');
    d._releaseSurface();
    const released = events.find(event => event.ev === 'drawer.work.release-surface.done');
    assert.equal(released.elapsed_us, 80);
    assert.equal(released.surface, false, 'record the cache-to-direct-paint handoff explicitly');
    trace.stop();
    assert.equal(d._releaseSurface, original);
    assert(Object.hasOwn(d, '_releaseSurface') && !Object.hasOwn(d, '_position'), 'restore instance and prototype ownership');
    const before = events.length;
    d._prepareOpen(9);
    assert.equal(events.length, before, 'no work instrumentation remains after trace stop');

    let nextId = 0;
    const actor = () => {
        const handlers = new Map();
        return {handlers, connect(name, fn) {
            assert.equal(name, 'destroy');
            handlers.set(++nextId, fn);
            return nextId;
        }, disconnect(id) {
            assert(handlers.delete(id), 'each destroy handler is disconnected once');
        }, destroy() {
            for (const fn of handlers.values())
                fn();
        }};
    };
    const live = actor(), dead = actor();
    assert(trace._alive(live) && trace._alive(live) && trace._alive(dead));
    assert.equal(live.handlers.size, 1);
    dead.destroy();
    assert(!trace._alive(dead));
    trace.stop();
    assert.equal(live.handlers.size + dead.handlers.size, 0, 'stop releases the remaining sample handlers');
    assert(trace._alive(live));
    assert.equal(live.handlers.size, 1, 'the next trace can watch the same actor');
    trace.stop();
}
const motionSource = probe.slice(probe.indexOf('async function notificationGroupMotion('),
    probe.indexOf('async function notificationsAtScale('));
async function sample({duration = 200, growth = true, clip = false, stuck = false, animate = true} = {}) {
    let time = 0, end = Infinity, expanded = false, complete = false, paints = 0;
    // Model a previous expansion's stale allocation. BEFORE_REDRAW updates it
    // to the collapsed layout, and later paints allocate the completed target.
    const group = {height: 233, clip_to_allocation: false,
        get expanded() { return expanded; },
        get_transition(name) {
            assert.equal(name, 'height');
            return expanded && !complete && animate;
        }};
    const advance = delta => {
        time += delta;
        if (expanded && !stuck && time >= end) {
            complete = true;
            group.clip_to_allocation = clip;
        }
    };
    const paintFrame = async () => {
        paints++;
        advance(16);
        group.height = expanded && complete && growth ? 233 : 74;
    };
    const poll = async (predicate, timeout) => {
        assert.equal(timeout, Math.max(300, duration), 'retain the 300ms limit, adjusted only for effective slowdown');
        const deadline = time + timeout;
        while (!predicate()) {
            if (time >= deadline)
                return false;
            advance(5);
        }
        return true;
    };
    const motion = new Function('paintFrame', 'poll', 'motionTime', 'adjustAnimationTime', 'MessageTray',
        motionSource + '\nreturn notificationGroupMotion;')(paintFrame, poll, Math.round,
        ms => ms * duration / 200, {ANIMATION_TIME: 200});
    const result = await motion(group, () => {
        expanded = true;
        end = time + (animate ? duration : 0);
        group.clip_to_allocation = animate;
        advance(0);
    });
    assert.equal(paints, 2, 'measure painted allocations before and after expansion');
    assert.equal(result.detail.collapsed, 74, 'baseline cannot be the preceding expanded allocation');
    return result;
}
(async () => {
    for (const duration of [200, 400])
        assert((await sample({duration})).passed, 'frame allocation and slowdown do not cause a false failure');
    assert((await sample({animate: false})).passed, 'animations off still requires real height growth');
    for (const failure of [{growth: false}, {clip: true}, {stuck: true}])
        assert(!(await sample(failure)).passed, 'missing growth, persistent clipping or a stuck transition still fails');
    console.log('probe geometry: rounded status glyphs, Glint footprint, painted group heights, effective duration and strict failures PASS');
})().catch(error => { throw error; });
