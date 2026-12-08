// Probe reporting must not count its own synchronous log writes as Shell stalls.
import Gio from 'gi://Gio';

const assert = (condition, message) => {
    if (!condition)
        throw new Error(message);
};
const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const source = new TextDecoder().decode(root.resolve_relative_path('tools/probe/probe-ext/extension.js').load_contents(null)[1]);
const methods = source.slice(source.indexOf('function magicPointerProbeStamp('), source.indexOf('// Rev C: real GPU pixels'));

{
    const start = source.indexOf('async function magicPointerPanelBackdrop(');
    const end = source.indexOf('async function magicPointerPanel(', start);
    let lightInk = false, pendingColor, appliedColor, settled = 0;
    const background = {
        set_string(key, value) {
            assert(key === 'primary-color', 'drive the status bar through its wallpaper input');
            pendingColor = value;
        },
        apply() { appliedColor = pendingColor; },
    };
    const panel = {has_style_class_name: name => name === 'chromeos-status-bar-light' && lightInk};
    const poll = async predicate => {
        if (!predicate())
            lightInk = appliedColor === '#ffffff';
        return predicate();
    };
    const setBackdrop = new Function('Main', 'poll', 'wait',
        `${source.slice(start, end)} return magicPointerPanelBackdrop;`)({panel}, poll, async () => { settled++; });
    await setBackdrop(background, true);
    assert(appliedColor === '#ffffff' && lightInk && settled === 1, 'wait for the status bar to switch to dark ink');
    await setBackdrop(background, false);
    assert(appliedColor === '#101010' && !lightInk && settled === 2, 'wait for the status bar to switch back to light ink');
}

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

function fixture(stall = 0, pendingFixture = 0, afterPaintStall = 0, queuedMs = 0, setup = false, scale = 1) {
    let time = 0, serial = 0;
    let queued = 1000000;
    let currentSource = null;
    const timers = new Map(), paints = new Map(), reports = [];
    const stage = {
        connect(name, callback) {
            assert(['before-update', 'before-paint', 'after-paint', 'after-update'].includes(name), 'watch real stage signals');
            const id = ++serial;
            paints.set(id, {name, callback});
            return id;
        },
        disconnect(id) { paints.delete(id); },
        queue_redraw() {
            const view = {get_refresh_rate: () => 60};
            for (const signal of ['before-update', 'before-paint', 'after-paint', 'after-update']) {
                for (const {name, callback} of [...paints.values()]) {
                    if (name === signal)
                        callback(stage, view);
                }
            }
        },
    };
    const glib = {
        PRIORITY_DEFAULT: 0, PRIORITY_HIGH: -100, SOURCE_CONTINUE: true,
        getenv: () => null,
        get_monotonic_time: () => time,
        file_get_contents: () => [true, new TextEncoder().encode(`0 ${queued} 0\n`)],
        main_current_source: () => currentSource,
        timeout_add(priority, interval, callback) {
            const id = ++serial;
            timers.set(id, {due: time + interval * 1000, interval: interval * 1000, callback});
            return id;
        },
        source_remove(id) { timers.delete(id); },
    };
    glib.idle_add = (priority, callback) => glib.timeout_add(priority, 1, callback);
    const wait = async ms => {
        const until = time + ms * 1000;
        while (true) {
            const next = [...timers.entries()].sort((a, b) => a[1].due - b[1].due)[0];
            if (!next || next[1].due > until)
                break;
            const [id, timer] = next;
            time = Math.max(time, timer.due);
            currentSource = {get_id: () => id, get_name: () => 'fixture GLib source'};
            const keep = timer.callback();
            currentSource = null;
            if (keep)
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
    const globals = {stage, display: {get_monitor_scale: () => scale}};
    const main = {layoutManager: {monitors: [{index: 0}]}};
    // The probe settles the previous step (GC + one painted frame) before each timed window.
    const prepareTimedWindow = paintFrame;
    const methodsUnderTest = new Function('GLib', 'global', 'Main', 'magicPointerUntil', 'paintFrame', 'wait',
        'softwareRenderer', 'prepareTimedWindow', 'paintsActor', `${methods}\nreturn {magicPointerOpen, magicPointerResponsive};`)(
        glib, globals, main, until, paintFrame, wait, () => false, prepareTimedWindow,
        actor => actor?.mapped && actor.get_paint_opacity() > 0);
    const width = 1366, height = 768;
    const texture = {get_width: () => width * scale, get_height: () => height * scale};
    const overlay = {
        _monitor: {index: 0, x: 0, y: 0, width, height},
        _build() {
            time += 12 * 1000;
            this._root = {mapped: true, opacity: 255};
            this._background = {content: {get_texture: () => texture}, x: 0, y: 0, width, height};
        },
        _queueCapture() {
            let capture;
            this._capturePromise = new Promise(resolve => capture = resolve);
            const id = stage.connect('after-paint', () => {
                stage.disconnect(id);
                this._readCapture().then(capture);
            });
        },
        async _readCapture() {
            time += afterPaintStall * 1000;
            await Promise.resolve();
            this._capture = {width: Math.round(width * scale), height: Math.round(height * scale)};
            this._visionBytes = true;
        },
    };
    const feature = {_overlay: overlay, toggle() {
        time += (stall + pendingFixture + queuedMs) * 1000;
        queued += queuedMs * 1000000;
        pendingFixture = 0;
        this._active = true;
        overlay._build();
        overlay._grab = {};
        if (setup) {
            let opacity = 0;
            overlay._setup = {mapped: true, get_paint_opacity: () => opacity, has_allocation: () => true};
            glib.timeout_add(glib.PRIORITY_DEFAULT, 25, () => { opacity = 255; });
        } else {
            overlay._queueCapture();
        }
        stage.queue_redraw();
    }};
    const check = (...args) => {
        reports.push(args);
        // Approximate three log rewrites late in a full sweep. Do not dispatch
        // events during synchronous I/O, so old instrumentation sees the stall.
        time += 60000;
    };
    return {...methodsUnderTest, feature, check, reports, timers, paints, wait, paintFrame, glib, advance: ms => time += ms * 1000};
}

{
    const f = fixture();
    await f.magicPointerOpen(f.feature, f.check, 'open');
    assert(f.reports.every(([, passed]) => passed), 'reporting latency must not fail an otherwise responsive activation');
    const [, , detail] = f.reports.find(([name]) => name.includes('main-loop gap'));
    assert(detail.work._build.maxSyncMs === 12, 'measure the synchronous overlay build');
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
    const f = fixture(0, 0, 0, 170);
    await f.magicPointerOpen(f.feature, f.check, 'preempted');
    const [, passed, detail] = f.reports.find(([name]) => name.includes('first overlay paint'));
    assert(f.reports.every(([, ok]) => ok) && passed && detail.wallFirstPaintMs >= 170 && detail.firstPaintMs < 150,
        'a measured runnable queue delay is excluded and retained in wall-time diagnostics');
}
{
    const f = fixture(0, 0, 0, 0, true);
    const timeoutAdd = f.glib.timeout_add;
    await f.magicPointerOpen(f.feature, f.check, 'setup', {setup: true, afterOpen: async () => {
        f.glib.timeout_add(f.glib.PRIORITY_DEFAULT, 5, function fixtureTail() { f.advance(40); });
        await f.wait(60);
    }});
    const [, passed, detail] = f.reports.find(([name]) => name.includes('first overlay paint'));
    assert(f.reports.every(([, ok]) => ok) && passed && detail.firstPaintMs >= 25,
        'the setup budget waits for visible card pixels and does not count the background alone');
    assert(f.feature._overlay._background && !f.feature._overlay._capturePromise,
        'setup can paint its opening snapshot while still deferring readback');
    const [, , tail] = f.reports.find(([name]) => name.includes('setup tail'));
    assert(tail.longestDispatch.callback === 'fixtureTail' && tail.longestDispatch.source === 'fixture GLib source' &&
        tail.longestDispatch.ms === 40 && tail.work._build.calls === 1 && !tail.work._queueCapture &&
        f.glib.timeout_add === timeoutAdd,
    'trace the longest observed callback through the setup tail and restore source registration');
}
for (const scale of [1, 1.6666667, 2]) {
    const f = fixture(135, 0, 0, 0, true, scale);
    await f.magicPointerOpen(f.feature, f.check, 'slow setup', {setup: true});
    const [, passed, detail] = f.reports.find(([name]) => name.includes('first overlay paint'));
    assert(detail.limit === 250 && detail.firstPaintMs > 150 && detail.firstPaintMs < 250 && passed,
        `setup uses the 250 ms first-paint budget at scale ${scale}`);
}
{
    const f = fixture(0, 0, 0, 0, true);
    const overlay = f.feature._overlay;
    await f.magicPointerOpen(f.feature, f.check, 'early readback', {setup: true, afterOpen: async () => {
        overlay._queueCapture();
    }});
    assert(f.reports.find(([name]) => name.includes('until completion'))[1] &&
        !f.reports.find(([name]) => name.includes('setup tail'))[1],
    'queuing readback during the setup tail fails even before pixels are available');
    await f.paintFrame();
    await overlay._capturePromise;
}
{
    const f = fixture(0, 0, 135);
    const read = f.feature._overlay._readCapture;
    await f.magicPointerOpen(f.feature, f.check, 'post-paint blocked');
    const [, passed, detail] = f.reports.find(([name]) => name.includes('main-loop gap'));
    assert(!passed && detail.beforePaintGapMs < 100 && detail.work._readCapture.maxSyncMs >= 135 &&
        detail.longestDispatch.callback === 'Clutter.Stage update',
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
