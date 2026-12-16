// No display or Shell required: gjs -m tools/gc-pacing-test.js
import GLib from 'gi://GLib';

import {GcPacer} from '../lib/gcPacer.js';

const SECOND = 1_000_000;
const QUIET = 150_000;
const LOW = GLib.PRIORITY_LOW;
const DEADLINE = LOW - 1;
const PAINT = GLib.PRIORITY_DEFAULT_IDLE;

function equal(actual, expected, label) {
    if (JSON.stringify(actual) !== JSON.stringify(expected))
        throw new Error(`${label}: got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`);
}

class Source {
    constructor(ready, name, priority = GLib.PRIORITY_DEFAULT) {
        this.ready = ready;
        this.name = name;
        this.priority = priority;
        this.destroyed = false;
        this.writes = [];
    }

    attach(context) {
        this.context = context;
        this.id = ++context.serial;
        context.sources.set(this.id, this);
        return this.id;
    }

    destroy() {
        equal(this.context.sources.delete(this.id), true, 'destroy a live source');
        this.destroyed = true;
    }

    is_destroyed() { return this.destroyed; }
    get_name() { return this.name; }
    get_ready_time() { return this.ready; }
    set_priority(priority) { this.priority = priority; }
    set_callback(callback) { this.callback = callback; }

    set_ready_time(ready) {
        equal(this.destroyed, false, 'only retime live sources');
        equal(Number.isFinite(ready) && ready >= 0, true, 'only write finite ready times');
        this.ready = ready;
        this.writes.push(ready);
    }
}

class Context {
    serial = 2000;
    now = SECOND;
    sources = new Map();
    lookups = [];
    gc = null;
    invokeExtras = [];
    generation = 0;
    stockCollections = [];
    afterStockGc = () => {};
    afterDispatch = () => {};

    invoke_full(priority, callback) {
        equal(priority, GLib.PRIORITY_DEFAULT, 'invoke at default priority');
        equal(callback(), GLib.SOURCE_REMOVE, 'invoke the nested callback once');
        if (!this.gc)
            this.addGc(this.now + 10 * SECOND);
        for (const source of this.invokeExtras.splice(0))
            source.attach(this);
    }

    find_source_by_id(id) {
        this.lookups.push(id);
        return this.sources.get(id);
    }

    freshId() {
        const dummy = new Source(0, 'dummy');
        const id = dummy.attach(this);
        dummy.destroy();
        return id;
    }

    addGc(ready) {
        equal(this.gc, null, 'GJS owns one pending source');
        const gc = this.gc = new Source(ready, '[gjs] Garbage Collection (Big Hammer)', LOW);
        gc.set_callback(() => {
            this.gc = null;
            this.generation++;
            this.stockCollections.push(this.now);
            this.afterStockGc();
            return GLib.SOURCE_REMOVE;
        });
        gc.attach(this);
        return gc;
    }

    advance(at) {
        equal(at >= this.now, true, 'the test clock is monotonic');
        for (;;) {
            const next = Math.min(...Array.from(this.sources.values(), source => source.ready));
            if (next > at) {
                this.now = at;
                return;
            }
            this.now = Math.max(this.now, next);
            const ready = [...this.sources.values()].filter(source => source.ready <= this.now);
            const priority = Math.min(...ready.map(source => source.priority));
            // GLib dispatches a snapshot of the highest-priority ready sources in attach order.
            for (const source of ready) {
                if (source.priority !== priority || source.destroyed)
                    continue;
                equal(source.callback(), GLib.SOURCE_REMOVE, 'pacer and fake stock sources are one-shot');
                source.destroy();
                this.afterDispatch(source);
            }
        }
    }

    byName(name) {
        return [...this.sources.values()].filter(source => source.name === name);
    }
}

class IdleMonitor {
    watches = new Map();
    _serial = 0;

    constructor(idle) { this.idletime = idle ? 1000 : 0; }

    get_idletime() { return this.idletime; }

    add_idle_watch_full(ms, callback, flags) {
        equal(ms, 1000, 'idle threshold');
        equal(flags, 1, 'use the uninhibitable watch');
        this.watches.set(++this._serial, {idle: true, callback});
        return this._serial;
    }

    add_user_active_watch(callback) {
        this.watches.set(++this._serial, {idle: false, callback});
        return this._serial;
    }

    remove_watch(id) { equal(this.watches.delete(id), true, 'remove a live watch'); }

    emit(idle) {
        this.idletime = idle ? 1000 : 0;
        for (const [id, watch] of [...this.watches]) {
            if (watch.idle !== idle)
                continue;
            if (!idle)
                this.remove_watch(id);
            watch.callback();
        }
    }
}

class Stage {
    paintHandler = null;

    connect(signal, callback) {
        equal(signal, 'after-paint', 'watch completed paints');
        equal(this.paintHandler, null, 'connect only one paint handler');
        this.paintHandler = callback;
        return 1;
    }

    disconnect(id) {
        equal(id === 1 && !!this.paintHandler, true, 'disconnect the live paint handler');
        this.paintHandler = null;
    }
}

function fixture({idle = true} = {}) {
    const monitor = new IdleMonitor(idle);
    const context = new Context();
    const stage = new Stage();
    const collections = [];
    const readyAtCollect = [];
    const pacer = new GcPacer(monitor, stage, {
        getContext: () => context,
        getFreshId: ctx => ctx.freshId(),
        now: () => context.now,
        newTimeout: () => new Source(0, 'pacer timeout'),
        newSecondsTimeout: () => {
            // Model GLib's alignment rounding up again just past a quarter of a slot.
            const ready = (Math.floor((context.now + 750_000) / SECOND) + 1) * SECOND;
            return new Source(ready, 'bootstrap');
        },
        collect: () => {
            collections.push(context.now);
            readyAtCollect.push(context.gc?.ready);
            context.generation++;
        },
        newGcSentinel: () => {
            const generation = context.generation;
            return () => context.generation !== generation;
        },
        idleWatchFlags: 1,
    });
    return {
        pacer, monitor, context, stage, collections, readyAtCollect,
        get gc() { return context.gc; },
        get bootstrap() { return context.byName('bootstrap'); },
        timers: priority => context.byName('pacer timeout').filter(source => source.priority === priority),
        advance: at => context.advance(at),
        input: at => { context.advance(at); monitor.emit(false); },
        idle: at => { context.advance(at); monitor.emit(true); },
        paint: at => { context.advance(at); stage.paintHandler?.(); },
    };
}

function deadlines(f, at) {
    equal(f.timers(DEADLINE).map(source => source.ready), [at], 'one deadline at the expected time');
    equal(f.gc.ready, at + 30 * SECOND, 'park GJS 30 seconds past the deadline');
}

// Skip without a lookup when the nested call allocates zero or more than one ID.
{
    const f = fixture();
    const gc = f.context.addGc(100 * SECOND);
    f.pacer.enable();
    equal(f.pacer.counters.captureSkips, 1, 'skip when GJS already has a source');
    equal(f.context.lookups, [], 'look up no source when the ID gap is one');

    const extras = [new Source(100 * SECOND, 'foreign A'), new Source(100 * SECOND, 'foreign B')];
    f.context.invokeExtras.push(...extras);
    f.advance(2 * SECOND);
    equal(f.pacer.counters.captureSkips, 2, 'skip a wider ID gap');
    equal(f.context.lookups, [], 'look up no source when the ID gap exceeds two');
    equal(gc.writes, [], 'leave the pending GC at stock timing');
    f.pacer.disable();
}

// Quiet stock GC leaves one successor to capture and park, even during steady idle.
{
    const f = fixture();
    const stock = f.context.addGc(3 * SECOND);
    f.pacer.enable();
    equal(f.bootstrap.map(source => [source.priority, source.ready]),
        [[LOW - 1, 2 * SECOND], [LOW, 2 * SECOND]], 'arm an aligned pre/tick pair from idle');
    f.advance(3 * SECOND);

    equal(stock.destroyed, true, 'stock dispatches before the LOW capture tick');
    equal(f.context.lookups, [f.gc.id], 'look up only the newly allocated successor');
    equal(f.bootstrap.length, 0, 'capture stops bootstrap');
    deadlines(f, 303 * SECOND);
    equal(f.pacer.counters, {captures: 1, captureSkips: 2, captureDisabled: 0,
        nameMismatches: 0, mismatchNames: {}, lostChains: 0, lossLog: [], bootstrapTicks: 2,
        bootstrapCaptures: 1, stockGcs: 1, preCollects: 0, collects: 0, capCollects: 0,
        held: true}, 'report the pacing counters');
    f.pacer.disable();
}

// Noisy stock GC needs a pre-collection ten ticks later, with at most one slip.
for (const slip of [0, 1, 2]) {
    const f = fixture();
    f.context.addGc(3 * SECOND);
    f.context.afterStockGc = () => {
        const now = f.context.now;
        if (now === 3 * SECOND)
            f.context.addGc((13 + slip) * SECOND);
        else if (f.collections.at(-1) !== now)
            f.context.addGc(now + 10 * SECOND);
    };
    f.pacer.enable();
    f.advance(13 * SECOND - 1);
    equal(f.pacer.counters.stockGcs, 1, 'the sentinel sees the first noisy stock GC');
    equal(f.context.lookups, [], 'the noisy GC already scheduled its successor');
    equal(f.collections, [], 'do not pre-collect before ten ticks have passed');
    f.advance((13 + slip) * SECOND);
    equal(f.collections, (slip ? [13, 14] : [13]).map(at => at * SECOND),
        'pre-collect on the tenth tick and allow only one late retry');
    equal(f.pacer.counters.preCollects, f.collections.length, 'count the bootstrap pre-collections');
    equal(f.pacer.counters.stockGcs, 2, 'sentinels distinguish both stock GCs from pre-collections');
    equal(f.pacer.counters.held, slip < 2, 'capture the successor only when the stock GC ran quiet');
    equal(f.pacer.counters.bootstrapCaptures, slip < 2 ? 1 : 0, 'count a successful bootstrap capture');
    equal(f.context.lookups, slip < 2 ? [f.gc.id] : [], 'verify no scan for a noisy successor');
    f.pacer.disable();
}

// An unrelated GC can anchor both preparation slots to the wrong time.
{
    const f = fixture();
    f.context.addGc(5 * SECOND);
    f.context.afterStockGc = () => {
        if (f.collections.at(-1) !== f.context.now)
            f.context.addGc(f.context.now + 10 * SECOND);
    };
    const unrelated = new Source(2 * SECOND, 'unrelated GC', LOW);
    unrelated.set_callback(() => {
        f.context.generation++;
        return GLib.SOURCE_REMOVE;
    });
    unrelated.attach(f.context);
    f.pacer.enable();
    f.advance(25 * SECOND);
    equal(f.context.stockCollections, [5, 15, 25].map(at => at * SECOND), 'stock keeps its own schedule');
    equal(f.collections, [12, 13, 25].map(at => at * SECOND), 'reanchor at 15 seconds after both predicted slots miss');
    equal(f.pacer.counters.held, true, 'capture the successor at 25 seconds within the original bootstrap');
    f.pacer.disable();
}

// Late callbacks keep the original phase and account for elapsed slots.
for (const [slot, delay, nextSlot] of [[8, 300_000, 9], [8, 1_300_000, 10], [3, 1_300_000, 5]]) {
    const f = fixture();
    const stock = f.context.addGc(3 * SECOND);
    f.context.afterStockGc = () => {
        if (!f.collections.length)
            f.context.addGc(f.context.now + 10 * SECOND);
    };
    f.context.afterDispatch = source => {
        if (f.context.now === slot * SECOND && (slot === 3 ? source === stock : source.priority === LOW - 1))
            f.context.now += delay;
    };
    f.pacer.enable();
    f.advance(slot * SECOND + delay);
    equal(f.bootstrap.map(source => source.ready), [nextSlot * SECOND, nextSlot * SECOND],
        'both sources keep the next absolute slot after delayed dispatch');
    f.advance(13 * SECOND);
    equal(f.collections, [13 * SECOND], 'pre-collect before stock GC even with delayed or skipped ticks');
    equal(f.pacer.counters.held, true, 'capture the successor on the original schedule');
    f.pacer.disable();
}

// A pacer-owned GC can run between the marker and the low-priority tick.
{
    const f = fixture();
    f.context.addGc(3 * SECOND);
    f.context.afterStockGc = () => {
        if (f.context.now === 3 * SECOND)
            f.context.addGc(13 * SECOND);
        else if (!f.collections.includes(13 * SECOND))
            f.context.addGc(23 * SECOND);
    };
    f.context.afterDispatch = source => {
        if (source.priority === LOW - 1 && [8, 13].includes(f.context.now / SECOND))
            f.context.now++;
    };
    // A separate major GC clears the marker outside the expected stock window.
    const unrelated = new Source(9 * SECOND, 'unrelated GC', LOW);
    unrelated.set_callback(() => {
        f.context.generation++;
        return GLib.SOURCE_REMOVE;
    });
    unrelated.attach(f.context);
    f.pacer.enable();
    for (const slot of [8, 13]) {
        const overviewAt = slot * SECOND + 1;
        f.advance(overviewAt - QUIET);
        f.pacer.collectAtIdle(() => true);
        f.advance(overviewAt);
        equal(f.pacer.counters.stockGcs, slot === 8 ? 1 : 3,
            'ignore the overview collection but still observe a later GC');
    }
    equal(f.collections, [8 * SECOND + 1, 13 * SECOND, 13 * SECOND + 1],
        'an out-of-window GC leaves the pre-collection at the expected stock deadline');
    equal(f.pacer.counters.held, true, 'capture the quiet successor after the overview collection');
    f.pacer.disable();
}

// Bound an attempt to 32 ticks and restart only on the next active edge.
{
    const f = fixture({idle: false});
    f.context.addGc(100 * SECOND);
    f.pacer.enable();
    f.advance(33 * SECOND);
    equal(f.pacer.counters.bootstrapTicks, 32, 'stop after 32 ticks');
    equal(f.pacer.counters.captureSkips, 33, 'attempt a capture immediately and at each tick');
    equal(f.bootstrap.length, 0, 'stop both sources at the bound');
    f.idle(34 * SECOND);
    f.advance(35 * SECOND);
    equal(f.bootstrap.length, 0, 'an idle edge does not restart an exhausted bootstrap');
    equal(f.pacer.counters.captureSkips, 33, 'no capture attempt on the idle edge');
    f.input(36 * SECOND);
    equal(f.bootstrap.map(source => source.ready), [37 * SECOND, 37 * SECOND], 'restart on input');
    f.advance(37 * SECOND);
    equal(f.pacer.counters.bootstrapTicks, 33, 'the new attempt ticks');
    equal(f.context.lookups, [], 'a pending stock source never causes foreign ID lookups');
    f.pacer.disable();
}

// Idle after input brings the deadline forward. Paint extends the wait and the GC re-parks for five minutes.
{
    const f = fixture();
    f.pacer.enable();
    equal(f.pacer.counters.bootstrapTicks, 0, 'capture immediately while idle if no source is pending');
    deadlines(f, 301 * SECOND);
    f.input(2 * SECOND);
    deadlines(f, 31 * SECOND);
    f.idle(3 * SECOND);
    deadlines(f, 11 * SECOND);
    f.advance(11 * SECOND);
    equal(f.collections, [], 'an idle deadline waits for paint quiet');
    equal(f.timers(DEADLINE).length, 0, 'the idle deadline is one-shot');
    f.paint(11 * SECOND + 100_000);
    f.advance(11 * SECOND + 100_000 + QUIET - 1);
    equal(f.collections, [], 'paint rearms the quiet timer');
    const collectedAt = 11 * SECOND + 100_000 + QUIET;
    f.advance(collectedAt);
    equal(f.collections, [collectedAt], 'collect after the final paint');
    equal(f.pacer.counters.collects, 1, 'count the idle collection');
    equal(f.stage.paintHandler, null, 'disconnect after collecting');
    deadlines(f, collectedAt + 300 * SECOND);
    f.advance(collectedAt + 300 * SECOND - 1);
    equal(f.collections, [collectedAt], 'no further collection before the five-minute deadline');
    equal(f.context.stockCollections, [], 'the held stock source stays parked');
    f.pacer.disable();
}

// Input cancels a due paint wait, leaving the overview request queued for the next idle period.
{
    const f = fixture();
    f.pacer.enable();
    f.input(2 * SECOND);
    f.idle(3 * SECOND);
    f.advance(11 * SECOND);
    const done = [];
    f.pacer.collectAtIdle(() => true, fallback => done.push(fallback));
    equal(f.timers(PAINT).length, 1, 'overview joins the active paint wait');
    f.paint(11 * SECOND + 100_000);
    f.input(11 * SECOND + 110_000);
    equal(f.stage.paintHandler, null, 'input disconnects the paint handler');
    equal(f.timers(PAINT).length, 0, 'input removes the quiet timer');
    deadlines(f, 31 * SECOND);
    f.advance(12 * SECOND);
    equal(f.collections, [], 'no collection on the cancelled deadline');
    equal(done, [], 'leave the overview request pending during input');
    f.idle(13 * SECOND);
    f.advance(13 * SECOND + QUIET);
    equal(f.collections, [13 * SECOND + QUIET], 'one idle GC serves the deadline and the overview');
    equal(done, [false], 'complete the request after collecting');
    deadlines(f, 313 * SECOND + QUIET);
    f.pacer.disable();
}

// The cap collects during continuous input and keeps overview work queued.
{
    const f = fixture({idle: false});
    f.pacer.enable();
    const done = [];
    f.pacer.collectAtIdle(() => true, fallback => done.push(fallback));
    deadlines(f, 31 * SECOND);
    f.advance(31 * SECOND);
    equal(f.collections, [31 * SECOND], 'collect at the active cap without waiting for paint');
    equal(f.pacer.counters.capCollects, 1, 'count cap collections');
    equal(f.pacer.counters.collects, 1, 'the cap GC is also a collection');
    equal(f.stage.paintHandler, null, 'no paint handler during continuous input');
    equal(done, [], 'cap GC leaves the overview request pending');
    deadlines(f, 61 * SECOND);
    f.idle(32 * SECOND);
    f.advance(32 * SECOND + QUIET);
    equal(done, [false], 'the next idle GC completes the overview request');
    f.pacer.disable();
}

// After a long park, first input gets 20 seconds even though last GC plus 30 seconds elapsed.
{
    const f = fixture();
    f.pacer.enable();
    f.input(250 * SECOND);
    deadlines(f, 270 * SECOND);
    f.advance(270 * SECOND - 1);
    equal(f.collections, [], 'no immediate cap GC on input after a long park');
    f.advance(270 * SECOND);
    equal(f.collections, [270 * SECOND], 'collect at first input plus 20 seconds');
    f.pacer.disable();
}

// A brief burst after a long park makes the pacer due now with a fresh dead-man gap.
{
    const f = fixture();
    f.pacer.enable();
    const stock = f.gc;
    f.input(250 * SECOND);
    const idleAt = 251 * SECOND;
    f.idle(idleAt);
    deadlines(f, idleAt);
    f.advance(idleAt + QUIET - 1);
    equal(f.collections, [], 'an overdue deadline still waits for paint quiet');
    equal(stock.destroyed, false, 'stock GC stays parked while waiting for paint quiet');
    f.advance(idleAt + QUIET);
    equal(f.collections, [idleAt + QUIET], 'the pacer collects after the overdue idle edge');
    equal(f.context.stockCollections, [], 'stock never dispatches on the idle edge');
    equal(f.pacer.counters.held, true, 'a brief burst preserves the held source');
    f.pacer.disable();
}

// Overview requests made while already idle re-base only if their predicates still allow collection.
for (const valid of [true, false]) {
    const f = fixture();
    f.pacer.enable();
    f.advance(2 * SECOND);
    const done = [];
    let canCollect = true;
    f.pacer.collectAtIdle(() => canCollect, fallback => done.push(fallback));
    f.advance(2 * SECOND + QUIET - 1);
    equal(done, [], 'requests made while idle still wait for paint quiet');
    canCollect = valid;
    f.advance(2 * SECOND + QUIET);
    equal(done, [false], 'settle valid and denied requests without fallback');
    equal(f.collections, valid ? [2 * SECOND + QUIET] : [], 'recheck request validity at dispatch');
    equal(f.pacer.counters.collects, valid ? 1 : 0, 'count only actual collections');
    deadlines(f, valid ? 302 * SECOND + QUIET : 301 * SECOND);
    f.pacer.disable();
}

// A theme swap and an overview close share a single quiet collection.
{
    const f = fixture();
    f.pacer.enable();
    const checked = [], done = [];
    for (const request of ['theme', 'overview']) {
        f.pacer.collectAtIdle(() => {
            checked.push(request);
            return true;
        }, fallback => {
            equal(f.collections, [SECOND + QUIET], 'complete each request after the shared collection');
            done.push([request, fallback]);
        });
    }
    f.advance(SECOND + QUIET);
    equal(checked, ['theme', 'overview'], 'check both predicates');
    equal(done, [['theme', false], ['overview', false]], 'settle both requests without fallback');
    equal(f.pacer.counters.collects, 1, 'count the batch as one collection');
    deadlines(f, 301 * SECOND + QUIET);
    f.pacer.disable();
}

// Callbacks can cancel a later request or queue one for the next quiet wait.
{
    const f = fixture();
    f.pacer.enable();
    const checked = [], done = [];
    const request = (name, valid) => () => { checked.push(name); return valid; };
    const complete = name => fallback => done.push([name, fallback]);
    f.pacer.collectAtIdle(request('denied', false), fallback => {
        done.push(['denied', fallback]);
        cancel();
        f.pacer.collectAtIdle(request('added', true), complete('added'));
    });
    const cancel = f.pacer.collectAtIdle(request('cancelled', true), complete('cancelled'));
    f.advance(SECOND + QUIET);
    equal(checked, ['denied'], 'skip cancelled and newly queued predicates in this batch');
    equal(done, [['denied', false]], 'complete only the denied request');
    equal(f.collections, [], 'a denied request does not collect');
    f.advance(SECOND + 2 * QUIET);
    equal(checked, ['denied', 'added'], 'check the new request on the next wait');
    equal(done, [['denied', false], ['added', false]], 'settle the newly queued request');
    equal(f.collections, [SECOND + 2 * QUIET], 'collect only for the newly queued request');
    f.pacer.disable();
}

// Overview collection still works before acquisition. Continuous painting is bounded to five seconds.
{
    const f = fixture();
    const stock = f.context.addGc(100 * SECOND);
    f.pacer.enable();
    const done = [];
    f.pacer.collectAtIdle(() => true, fallback => done.push(fallback));
    for (let at = SECOND + 100_000; at < 6 * SECOND; at += 100_000)
        f.paint(at);
    f.advance(6 * SECOND - 1);
    equal(f.collections, [], 'continuous paint delays overview collection up to its limit');
    f.advance(6 * SECOND);
    equal(f.collections, [6 * SECOND], 'collect at the five-second paint limit');
    equal(f.pacer.counters.collects, 1, 'count overview collections before acquisition');
    equal(done, [false], 'complete the overview request at the limit');
    equal(f.stage.paintHandler, null, 'remove the paint watch at the limit');
    equal(stock.writes, [], 'leave unowned stock timing alone');
    f.pacer.disable();
}

// Cancelling the last overview request removes an otherwise unnecessary paint wait.
{
    const f = fixture();
    f.pacer.enable();
    const done = [];
    const cancel = f.pacer.collectAtIdle(() => true, fallback => done.push(fallback));
    cancel();
    cancel();
    equal(f.stage.paintHandler, null, 'cancelling the only request disconnects the paint handler');
    equal(f.timers(PAINT).length, 0, 'cancellation removes the quiet timer');
    f.advance(SECOND + QUIET);
    f.pacer.disable();
    equal(f.collections, [], 'cancellation skips the GC');
    equal(done, [], 'cancellation needs no completion or fallback');
}

// A deadline selected before the dead man became ready can dispatch late.
for (const idle of [true, false]) {
    const f = fixture({idle});
    f.pacer.enable();
    const [deadline] = f.timers(DEADLINE);
    const at = f.gc.ready + SECOND;
    f.context.now = at;
    equal(deadline.callback(), GLib.SOURCE_REMOVE, 'dispatch the already selected deadline');
    deadline.destroy();
    if (idle) {
        equal(f.collections, [], 'a late idle deadline still waits for paint quiet');
        equal(f.gc.ready, at + 30 * SECOND, 're-park before starting the paint wait');
        f.advance(at + QUIET);
    }
    const collectedAt = at + (idle ? QUIET : 0);
    equal(f.collections, [collectedAt], 'collect once after a late deadline');
    equal(f.readyAtCollect, [collectedAt + 30 * SECOND], 're-park before collecting');
    equal(f.context.stockCollections, [], 'a late deadline keeps stock parked');
    equal(f.pacer.counters.lostChains, 0, 'a late deadline preserves the hold');
    f.pacer.disable();
}

// Exercise GLib's ordering with the older stock source and the pacer both overdue.
{
    const context = new GLib.MainContext();
    const stock = GLib.timeout_source_new(0);
    stock.set_name('[gjs] Garbage Collection (Big Hammer)');
    stock.set_priority(LOW);
    let stockRuns = 0;
    stock.set_callback(() => {
        stockRuns++;
        return GLib.SOURCE_REMOVE;
    });
    stock.attach(context);

    const at = GLib.get_monotonic_time();
    let now = at - 331 * SECOND;
    const pacer = new GcPacer(new IdleMonitor(true), new Stage(), {
        getContext: () => context,
        now: () => now,
        idleWatchFlags: 1,
    });
    try {
        // Start from an already held source and put both ready times in the past.
        pacer._held = {source: stock};
        pacer._lastGc = now;
        pacer.enable();
        pacer._schedule();
        now = at;
        equal(pacer._timer.get_ready_time() < now && stock.get_ready_time() < now, true,
            'both GLib sources are overdue before dispatch');
        equal(context.iteration(false), true, 'the main context dispatches the deadline');
        equal(stockRuns, 0, 'GLib dispatches the pacer before the older stock source');
        equal(pacer.counters.held, true, 'the real dispatch preserves the hold');
        equal(pacer.counters.lostChains, 0, 'the real dispatch records no loss');
        equal(stock.get_ready_time(), now + 30 * SECOND, 'the real dispatch re-parks stock before the paint wait');
    } finally {
        pacer.disable();
        stock.destroy();
    }
}

// A paint timer dispatches ahead of the LOW source even if both are overdue.
{
    const f = fixture();
    f.pacer.enable();
    f.advance(301 * SECOND);
    const at = f.gc.ready + SECOND;
    const collectedAt = at + 1250;
    f.pacer.collectAtIdle(() => {
        equal(f.gc.ready, at + 30 * SECOND, 're-park before the paint wait handles requests');
        f.context.now = collectedAt;
        return true;
    });
    f.context.now = at;
    f.advance(collectedAt);
    equal(f.collections, [collectedAt], 'collect once after a late paint wait');
    equal(f.readyAtCollect, [collectedAt + 30 * SECOND], 're-park again at the time of the collection');
    equal(f.context.stockCollections, [], 'a late paint wait keeps stock parked');
    equal(f.pacer.counters.lostChains, 0, 'a late paint wait preserves the hold');
    f.pacer.disable();
}

// A dead-man dispatch loses the chain and starts bootstrap, even with idle input.
{
    const f = fixture();
    f.pacer.enable();
    f.context.afterStockGc = () => f.context.addGc(f.context.now + 10 * SECOND);
    // Let the stock source run while the deadline is unavailable for dispatch.
    const at = f.gc.ready + SECOND;
    f.timers(DEADLINE)[0].set_ready_time(at);
    f.advance(at);
    equal(f.pacer.counters.lostChains, 1, 'detect the dead-man dispatch once');
    equal(f.pacer.counters.lossLog, [{at: 332 * SECOND, sinceCollectMs: null, overdueMs: 1000, paintWait: false}],
        'record the time and overdue interval of a loss before the first collection');
    equal(f.pacer.counters.held, false, 'a noisy successor remains unheld');
    equal(f.bootstrap.length, 2, 'restart bootstrap immediately on loss');
    equal(f.collections, [], 'do not collect on a stale deadline');
    f.pacer.disable();
}

// Loss after the deadline fires is also handled when the paint wait ends.
{
    const f = fixture();
    f.pacer.enable();
    f.pacer.collectAtIdle(() => true);
    f.advance(SECOND + QUIET);
    const deadline = 301 * SECOND + QUIET;
    f.advance(deadline);
    f.gc.set_ready_time(deadline + 100_000);
    f.advance(deadline + QUIET);
    equal(f.pacer.counters.lostChains, 1, 'detect a source lost during the paint wait');
    equal(f.pacer.counters.lossLog, [{at: deadline + QUIET, sinceCollectMs: 300_150, overdueMs: -29_850, paintWait: true}],
        'record the last collection, last park and active paint wait when detecting a loss');
    equal(f.pacer.counters.captures, 2, 'capture the quiet successor immediately');
    equal(f.collections, [SECOND + QUIET], 'retire the due flag for the lost source');
    deadlines(f, deadline + QUIET + 300 * SECOND);
    f.pacer.disable();
}

// Keep only the last four losses, even when bootstrap recaptures each time.
{
    const f = fixture();
    f.pacer.enable();
    const losses = [];
    for (let i = 0; i < 5; i++) {
        const at = f.gc.ready + SECOND;
        f.timers(DEADLINE)[0].set_ready_time(at);
        f.advance(at);
        losses.push({at, sinceCollectMs: null, overdueMs: 1000, paintWait: false});
    }
    equal(f.pacer.counters.lostChains, 5, 'count every loss');
    equal(f.pacer.counters.lossLog, losses.slice(1), 'keep the last four loss entries in order');
    f.pacer.disable();
}

// Disable hands back a held source at now plus ten seconds and resolves all pending requests.
for (const idle of [true, false]) {
    const f = fixture({idle});
    f.pacer.enable();
    const gc = f.gc;
    f.advance(3 * SECOND);
    const done = [];
    for (const canCollect of [true, false])
        f.pacer.collectAtIdle(() => canCollect, fallback => done.push(fallback));
    f.pacer.disable();
    f.pacer.disable();
    equal(gc.ready, 13 * SECOND, 'hand back the stock source with a full period');
    equal([...f.context.sources.keys()], [gc.id], 'disable leaves only the stock source');
    equal(f.pacer.counters.held, false, 'disable relinquishes ownership');
    equal(f.monitor.watches.size, 0, 'disable removes all idle monitor watches');
    equal(f.stage.paintHandler, null, 'disable disconnects the paint handler');
    equal(done, [true, true], 'disable hands every pending request back exactly once');
    equal(f.pacer.collectAtIdle(() => true), null, 'a disabled pacer leaves requests to the caller');
    f.advance(13 * SECOND);
    equal(f.context.stockCollections, [13 * SECOND], 'stock GC dispatches at the hand-back deadline');
    equal(f.collections, [], 'disable leaves collection to the caller fallback');
}

{
    const f = fixture();
    const stock = f.context.addGc(100 * SECOND);
    f.pacer.enable();
    f.pacer.collectAtIdle(() => true);
    equal(f.bootstrap.length, 2, 'both bootstrap sources are pending before disable');
    f.pacer.disable();
    equal(f.bootstrap.length, 0, 'disable during bootstrap removes both sources');
    equal(f.timers(PAINT).length, 0, 'disable during bootstrap also removes the quiet timer');
    equal(stock.writes, [], 'disable does not retime an unowned source');
}

// Each mismatch pins one wrapper, and the cap applies across pacer instances.
for (const [amount, name] of [[32, 'foreign timeout'], [31, null], [1, 'foreign timeout']]) {
    const f = fixture();
    f.context.addGc(100 * SECOND);
    for (let i = 0; i < amount; i++) {
        const foreign = new Source(100 * SECOND, name);
        f.context.invokeExtras.push(foreign);
        if (i === 0)
            f.pacer.enable();
        else
            f.advance((i + 1) * SECOND);
        equal(f.context.lookups, [foreign.id], 'look up only the single candidate');
        f.context.lookups.length = 0;
        equal(foreign.writes, [], 'never retime a foreign source');
        foreign.destroy();
    }
    equal(f.pacer.counters.nameMismatches, amount, 'count every pinned mismatch');
    equal(f.pacer.counters.mismatchNames, {[name]: amount}, 'count the name, including null');
    if (amount === 1) {
        equal(f.bootstrap.length, 0, 'reaching the cap on enable arms no bootstrap sources');
        equal(f.pacer.counters.captureDisabled, 1, 'the cap blocks the retry');
    }
    f.pacer.disable();
}

{
    const f = fixture();
    const stock = f.context.addGc(2 * SECOND);
    f.pacer.enable();
    equal(f.bootstrap.length, 0, 'enabling past the cap starts no bootstrap');
    equal(f.pacer.counters.captureDisabled, 1, 'report that capture is disabled by the cap');
    f.advance(2 * SECOND);
    equal(stock.destroyed, true, 'stock times its own collection after the cap');
    equal(f.context.lookups, [], 'wrap no sources after the cap');
    f.pacer.disable();
}

print('GC pacing checks passed');
