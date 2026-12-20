// No display, Shell or D-Bus: node tools/probe-motion-geometry-test.js
/* global require, __dirname */
const fs = require('fs');
const path = require('path');
const assert = require('assert/strict');
const {probeSource} = require('./probe-source.js');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const tray = read('tools/probe/systemTray.js');
const trayGeometry = new Function(tray.slice(tray.indexOf('function trayStatusGeometry('),
    tray.indexOf('export async function')) + '\nreturn trayStatusGeometry;')();
for (const [monitorScale, uiScale] of [[1, 1], [5 / 3, 1], [2, 2]]) {
    for (const textScale of [1, 1.25]) {
        const size = 16.00104921875 * textScale * uiScale;
        // Spec 06 Rev 2026-12-17: every one-icon button is a pill a third wider than the 24dp highlight + 6dp per side.
        const minimumWidth = (Math.round(24 * textScale * 4 / 3) + 12) * uiScale;
        const width = Math.max(Math.round(size) + 28 * uiScale, minimumWidth);
        const glint = minimumWidth;
        const trayBox = [100, 0, width, 36 * uiScale];
        for (const role of ['clipboard', 'magic-pointer', 'notifications']) {
            const neighbourBox = [200, 0, role === 'magic-pointer' ? glint : width, 36 * uiScale];
            assert(trayGeometry(size, size, trayBox, neighbourBox, role, uiScale, minimumWidth).fits,
                `${monitorScale}/${textScale}: fractional em length, integer glyph and each specified button width`);
            for (const [wrongSize, wrongTray, wrongNeighbour] of [
                [size + 2, trayBox, neighbourBox],
                [size, trayBox, [200, 0, neighbourBox[2] + 3, neighbourBox[3]]],
                [size, trayBox, [200, 0, neighbourBox[2], neighbourBox[3] - 3]],
                [size, [100, 0, width + 3, 36 * uiScale], neighbourBox],
            ]) {
                assert(!trayGeometry(size, wrongSize, wrongTray, wrongNeighbour, role, uiScale, minimumWidth).fits,
                    'wrong icon sizes, heights and either button width still fail');
            }
        }
    }
    for (const [textScale, height, width, glint] of [[1, 28, 36, 36], [1.25, 33, 40, 36], [1.5, 38, 44, 40]]) {
        const size = 16 * textScale * uiScale;
        const minimumWidth = (textScale === 1.5 ? 38 : 36) * uiScale;
        const tray = [100, 0, width * uiScale, height * uiScale];
        const neighbour = [200, 0, glint * uiScale, height * uiScale];
        assert(trayGeometry(size, size, tray, neighbour, 'magic-pointer', uiScale, minimumWidth, 4 * uiScale).fits,
            `${monitorScale}/${textScale}: tray and Glint fit the compact panel`);
    }
}

const panelArrival = read('tools/probe/panelArrival.js');
const {skippedLeaveFade, checkLeaveSamples} = new Function(panelArrival.slice(panelArrival.indexOf('function skippedLeaveFade('),
    panelArrival.indexOf('// runprobe.sh supplies')) + '\nreturn {skippedLeaveFade, checkLeaveSamples};')();
{
    const linear = 1;
    const sample = (paintMs, opacity, elapsed) => ({paintMs, opacity, fade: {duration: 100, mode: linear, elapsed}});
    const start = sample(400, 255, 0);
    const gap = (...frames) => skippedLeaveFade(frames, 100, linear);
    assert.equal(gap(start, {...start, paintMs: 416}, {paintMs: 970}), 554,
        'retry when the panel skips both the fade and slot close after the first tick');
    assert.equal(gap(start, sample(525, 0, 100)), 125,
        'retry when the panel skips the fade but still paints the closing slot');
    assert.equal(gap(start, sample(432, 0, 100)), 0, 'a fade that jumps within one ordinary frame still fails');
    assert.equal(gap(start, sample(416, 214, 16), sample(999, 0, 100)), 0,
        'a subsequent paint gap does not erase an observed intermediate opacity');
    assert.equal(gap(start, sample(600, 255, 0)), 0, 'an unchanged fade after a long paint gap still fails');
    assert.equal(skippedLeaveFade([start, {paintMs: 970}], 100, 2), 0, 'the fade must match the expected mode');
    assert.equal(skippedLeaveFade([start, {paintMs: 970}], 200, linear), 0, 'the fade must match the expected duration');
}

{
    const linear = 1;
    const options = {hasSource: true, playsOff: true, fadeDuration: 100, linear, edgeDirection: 1};
    const boxes = x => [[], [], [x]];
    const copy = (paintMs, x, opacity, elapsed, shrink) => ({paintMs, opacity, shrink, boxes: boxes(x),
        position: [200 - Math.round(-shrink / 2), 10], content: 30 - shrink,
        fade: {duration: 100, mode: linear, elapsed}});
    const baseline = {boxes: boxes(100)};
    const start = copy(400, 100, 255, 0, 0);
    const middle = copy(450, 104, 128, 50, 4);
    const zero = copy(525, 115, 0, 100, 15);
    const removed = {paintMs: 700, boxes: boxes(130)};
    const failures = [];
    const verify = (frames, allowRetry = true, finishedClosing = true) => {
        failures.length = 0;
        return checkLeaveSamples({frames: [baseline, ...frames], startPosition: [200, 10], removed: true, finishedClosing},
            'Focus leave', options, (name, passed) => { if (!passed) failures.push(name); }, allowRetry);
    };
    assert.equal(verify([start, middle, zero, removed]), 0, 'a fully sampled leave finishes on its first attempt');
    assert.deepEqual(failures, []);
    assert.equal(verify([start, zero, removed]), 125, 'retry when a paint gap hides the fade and still samples the slot');
    assert.equal(verify([start, removed]), 300, 'retry when a paint gap hides both the fade and slot close');
    assert.deepEqual(failures, []);
    assert.equal(verify([start, {...zero, paintMs: 432}, removed]), 0, 'an ordinary frame gap cannot excuse missing samples');
    assert(failures.some(name => name.includes('linearly')));
    assert.equal(verify([start, removed], true, false), 0, 'an unfinished slot close cannot be retried');
    assert(failures.length > 0);
    assert.equal(verify([start, removed], false), 0, 'a second paint gap fails the retry');
    assert(failures.length > 0);
    for (const [frames, name] of [
        [[start, {...zero, fade: {...zero.fade, elapsed: 80}}, removed], 'linearly'],
        [[{...start, position: [202, 10]}, zero, removed], 'centered'],
        [[start, {...zero, boxes: boxes(99)}, removed], 'clock-side neighbor'],
        [[{...middle, paintMs: 384, boxes: baseline.boxes}, start, zero, removed], 'fades to zero'],
    ]) {
        assert.equal(skippedLeaveFade(frames, 100, linear), 125, 'fixture includes a paint gap');
        for (const allowRetry of [true, false]) {
            assert.equal(verify(frames, allowRetry), 0, `${name}: a sampled violation cannot trigger a retry`);
            assert(failures.some(failure => failure.includes(name)), `${name}: report the violating samples`);
        }
    }
}

const probe = probeSource();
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
    console.log('probe geometry: rounded status glyphs, Glint footprint, Focus fade sampling, painted group heights and strict failures PASS');
})().catch(error => { throw error; });
