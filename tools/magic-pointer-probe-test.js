// Probe reporting must not count its own synchronous log writes as Shell stalls.
import Gio from 'gi://Gio';

const assert = (condition, message) => {
    if (!condition)
        throw new Error(message);
};
const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const source = new TextDecoder().decode(root.resolve_relative_path('tools/probe/probe-ext/extension.js').load_contents(null)[1]);
const methods = source.slice(source.indexOf('async function magicPointerResponsive('), source.indexOf('// Rev C: real GPU pixels'));

for (const [shownMs, expected] of [[299, false], [300, true], [380, true], [null, false]]) {
    let time = 0;
    let pending = null;
    const checks = [];
    const show = function (rect) {
        this._hoverRect = rect && {...rect};
        this._hover.visible = !!rect;
        this._hoverAlphaTo = rect ? 1 : 0;
    };
    const overlay = {
        _monitor: {x: 0, y: 0, width: 800, height: 600},
        _hover: {},
        _showHover: show,
        _cancelHoverDelay() {},
        _updateHover() {
            this._showHover(null);
            this._hoverDelay = 1;
            this._hoverDelayRect = this._hoverItem.frame;
            pending = () => this._showHover(this._hoverDelayRect);
        },
    };
    const glib = {get_monotonic_time: () => time * 1000};
    const poll = async predicate => {
        if (shownMs !== null) {
            time = shownMs;
            pending();
        }
        time = 430; // The probe observes the state after a late main-loop wakeup.
        return predicate();
    };
    const start = source.indexOf('async function magicPointerWindowHighlight(');
    const end = source.indexOf('async function magicPointerDesktop(');
    const run = new Function('GLib', 'poll', `${source.slice(start, end)} return magicPointerWindowHighlight;`)(glib, poll);
    await run(overlay, (...args) => checks.push(args));
    assert(checks[0][1] && checks[1][1] === expected && checks[1][2].delayMs === shownMs,
        'the hover check measures the show callback, including early highlights and late wakeups');
    assert(overlay._showHover === show, 'the probe restores the original hover method');
}

function fixture(stall = 0, pendingFixture = 0, afterPaintStall = 0) {
    let time = 0, serial = 0;
    const timers = new Map(), paints = new Map(), reports = [];
    const stage = {
        connect(name, callback) {
            assert(['before-paint', 'after-paint'].includes(name), 'watch real stage paint signals');
            const id = ++serial;
            paints.set(id, {name, callback});
            return id;
        },
        disconnect(id) { paints.delete(id); },
        queue_redraw() {
            for (const signal of ['before-paint', 'after-paint']) {
                for (const {name, callback} of [...paints.values()]) {
                    if (name === signal)
                        callback(stage, {get_refresh_rate: () => 60});
                }
            }
        },
    };
    const glib = {
        PRIORITY_DEFAULT: 0, PRIORITY_HIGH: -100, SOURCE_CONTINUE: true,
        get_monotonic_time: () => time,
        getenv: () => '1',
        timeout_add(priority, interval, callback) {
            const id = ++serial;
            timers.set(id, {due: time + interval * 1000, interval: interval * 1000, callback});
            return id;
        },
        source_remove(id) { timers.delete(id); },
    };
    const wait = async ms => {
        const until = time + ms * 1000;
        while (true) {
            const next = [...timers.entries()].sort((a, b) => a[1].due - b[1].due)[0];
            if (!next || next[1].due > until)
                break;
            const [id, timer] = next;
            time = Math.max(time, timer.due);
            if (timer.callback())
                timer.due = time + timer.interval;
            else
                timers.delete(id);
        }
        time = Math.max(time, until);
    };
    const until = async (check, name, predicate, detail) => {
        for (let i = 0; i < 20 && !predicate(); i++)
            await wait(30);
        check(name, predicate(), detail());
    };
    const paintFrame = async () => {
        time += pendingFixture * 1000;
        pendingFixture = 0;
        stage.queue_redraw();
        await wait(16);
    };
    const globals = {stage, display: {get_monitor_scale: () => 1}};
    const main = {layoutManager: {monitors: [{index: 0}]}};
    // The probe settles the previous step (GC + one painted frame) before each timed window.
    const prepareTimedWindow = paintFrame;
    const methodsUnderTest = new Function('GLib', 'global', 'Main', 'magicPointerUntil', 'paintFrame', 'wait',
        'softwareRenderer', 'prepareTimedWindow', `${methods}\nreturn {magicPointerOpen, magicPointerResponsive};`)(
        glib, globals, main, until, paintFrame, wait, () => false, prepareTimedWindow);
    const texture = {get_width: () => 1366, get_height: () => 768};
    const overlay = {
        _monitor: {index: 0, x: 0, y: 0, width: 1366, height: 768},
        _background: {content: {get_texture: () => texture}, x: 0, y: 0, width: 1366, height: 768},
        async _readCapture() {
            time += afterPaintStall * 1000;
            await wait(5);
            this._capture = {width: 1366, height: 768};
            this._visionBytes = true;
        },
    };
    const feature = {_overlay: overlay, toggle() {
        time += (stall + pendingFixture) * 1000;
        pendingFixture = 0;
        this._active = true;
        overlay._root = {mapped: true};
        overlay._grab = {};
        let capture;
        overlay._capturePromise = new Promise(resolve => capture = resolve);
        const id = stage.connect('after-paint', () => {
            stage.disconnect(id);
            overlay._readCapture().then(capture);
        });
        stage.queue_redraw();
    }};
    const check = (...args) => {
        reports.push(args);
        // Approximate three log rewrites late in a full sweep. Do not dispatch
        // events during synchronous I/O, so old instrumentation sees the stall.
        time += 60000;
    };
    return {...methodsUnderTest, feature, check, reports, timers, paints, wait};
}

{
    const f = fixture();
    await f.magicPointerOpen(f.feature, f.check, 'open');
    assert(f.reports.every(([, passed]) => passed), 'reporting latency must not fail an otherwise responsive activation');
    assert(!f.timers.size && !f.paints.size, 'opening sampler must release all sources and signals');
}
{
    const f = fixture(0, 170);
    await f.magicPointerResponsive(f.check, 'fixture', report => f.magicPointerOpen(f.feature, report, 'fixture'));
    assert(f.reports.every(([, passed]) => passed), 'settle the previous fixture before measuring a fresh activation');
}
{
    const f = fixture(170);
    await f.magicPointerOpen(f.feature, f.check, 'blocked');
    assert(f.reports.find(([name]) => name.includes('first overlay paint'))[1] === false &&
        f.reports.find(([name]) => name.includes('main-loop gap'))[1] === false,
    'the original 150ms paint and 100ms loop limits must still reject a real product stall');
}
{
    const f = fixture(0, 0, 135);
    const read = f.feature._overlay._readCapture;
    await f.magicPointerOpen(f.feature, f.check, 'post-paint blocked');
    const [, passed, detail] = f.reports.find(([name]) => name.includes('main-loop gap'));
    assert(!passed && detail.beforePaintGapMs < 100 && detail.work._readCapture.maxSyncMs >= 135,
        'a good first frame cannot hide later synchronous work; failures identify the opening phase');
    assert(f.feature._overlay._readCapture === read && !f.timers.size && !f.paints.size,
        'work instrumentation restores the original methods and releases samplers');
}
{
    const f = fixture();
    await f.magicPointerResponsive(f.check, 'nested', async report => {
        await f.magicPointerOpen(f.feature, report, 'open');
        await f.wait(40);
    });
    assert(f.reports.every(([, passed]) => passed), 'nested sampling must also exclude log rewrites');
    assert(!f.timers.size && !f.paints.size, 'nested samplers must release all sources and signals');
}
print('Magic Pointer probe: log stalls excluded, real latency budgets enforced, nested measurements and cleanup PASS');
