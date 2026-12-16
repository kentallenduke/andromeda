import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import System from 'system';

const GC_SOURCE_NAME = '[gjs] Garbage Collection';
const IDLE_MS = 1000;
const PAINT_QUIET_US = 150_000;
const MAX_PAINT_WAIT_US = 5_000_000;
// GJS's own period: the earliest a collection is due after the previous one.
const PERIOD_US = 10_000_000;
const MAX_DEFER_US = 20_000_000;
const MAX_INTERVAL_US = 30_000_000;
// Without input since the last collection, collect this often.
const PARK_US = 300_000_000;
// The held source fires as stock this long after a deadline the pacer missed.
const DEADMAN_US = 30_000_000;
const BOOTSTRAP_TICKS = 32;
const TICK_US = 1_000_000;
const MAX_MISMATCHES = 64;

// Pin foreign wrappers for the Shell session. A later GC could finalize a
// foreign source after its owner is gone, even after the pacer is disabled.
const retainedMismatches = [];

function freshSourceId(context) {
    const source = GLib.idle_source_new();
    const id = source.attach(context);
    source.destroy();
    return id;
}

// Returns a function that tells whether a major GC ran since this call. GJS never
// clears WeakRef targets, so watch a GObject that only its JS wrapper keeps alive.
function gcSentinel() {
    const group = new GObject.SignalGroup({target_type: GObject.Object});
    group.set_target(new GObject.Object());
    return () => group.dup_target() === null;
}

export class GcPacer {
    constructor(idleMonitor, stage, {
        getContext = () => GLib.MainContext.default(),
        now = GLib.get_monotonic_time,
        getFreshId = freshSourceId,
        newTimeout = () => GLib.timeout_source_new(0),
        newSecondsTimeout = () => GLib.timeout_source_new_seconds(1),
        collect = System.gc,
        newGcSentinel = gcSentinel,
        idleWatchFlags = 0,
        debug = () => {},
    } = {}) {
        this._idleMonitor = idleMonitor;
        this._stage = stage;
        this._getContext = getContext;
        this._now = now;
        this._getFreshId = getFreshId;
        this._newTimeout = newTimeout;
        this._newSecondsTimeout = newSecondsTimeout;
        this._collect = collect;
        this._newGcSentinel = newGcSentinel;
        this._idleWatchFlags = idleWatchFlags;
        this._debug = debug;
        this._idleWatch = 0;
        this._activeWatch = 0;
        this._bootstrap = null;
        this._held = null;
        this._lastGc = 0;
        this._lastCollectAt = null;
        this._firstInput = null;
        this._due = false;
        this._timer = null;
        this._collects = new Set();
        this._paintWatch = 0;
        this._staticTimer = null;
        this._counters = {captures: 0, captureSkips: 0, captureDisabled: 0, nameMismatches: 0,
            mismatchNames: Object.create(null), lostChains: 0, lossLog: [], bootstrapTicks: 0,
            bootstrapCaptures: 0, stockGcs: 0, preCollects: 0, collects: 0, capCollects: 0};
    }

    enable() {
        if (this._idleWatch)
            return;
        this._idleWatch = this._idleMonitor.add_idle_watch_full(IDLE_MS, () => {
            if (this._activeWatch)
                return;
            this._watchActive();
            this._schedule();
            if (this._collects.size)
                this._waitForStatic();
            this._debug('idle');
        }, this._idleWatchFlags);
        if (this._idleMonitor.get_idletime() >= IDLE_MS)
            this._watchActive();
        this._startBootstrap();
    }

    disable() {
        if (this._idleWatch)
            this._idleMonitor.remove_watch(this._idleWatch);
        if (this._activeWatch)
            this._idleMonitor.remove_watch(this._activeWatch);
        this._idleWatch = this._activeWatch = 0;
        this._stopBootstrap();
        this._stopStaticWait();
        this._timer?.destroy();
        this._timer = null;
        // Hand the source back with a full stock period.
        const held = this._held;
        if (held && !held.source.is_destroyed())
            held.source.set_ready_time(this._now() + PERIOD_US);
        this._held = null;
        this._firstInput = null;
        this._due = false;
        for (const request of [...this._collects]) {
            if (this._collects.delete(request))
                request.done?.(true);
        }
    }

    get counters() {
        return {...this._counters, mismatchNames: {...this._counters.mismatchNames},
            lossLog: this._counters.lossLog.map(entry => ({...entry})),
            held: !!this._held && !this._held.source.is_destroyed()};
    }

    // Return a cancellation function. Pass true to done when the caller needs its fallback.
    collectAtIdle(canCollect, done) {
        if (!this._idleWatch)
            return null;
        const request = {canCollect, done};
        this._collects.add(request);
        if (this._activeWatch)
            this._waitForStatic();
        return () => {
            if (this._collects.delete(request) && !this._collects.size && !this._due)
                this._stopStaticWait();
        };
    }

    _watchActive() {
        // Mutter removes this watch after input. Rearm it at the next idle transition.
        this._activeWatch = this._idleMonitor.add_user_active_watch(() => {
            this._activeWatch = 0;
            this._due = false;
            this._firstInput ??= this._now();
            // Diagnose a lost hold before clearing the paint wait.
            if (this._held)
                this._schedule();
            else
                this._startBootstrap();
            this._stopStaticWait();
            this._debug('active');
        });
    }

    _liveHeld() {
        const held = this._held;
        if (held?.source.is_destroyed()) {
            // The dead man fired: GJS collected on its own and owns a new source.
            const at = this._now();
            const {lossLog} = this._counters;
            const sinceCollectMs = this._lastCollectAt === null ? null : (at - this._lastCollectAt) / 1000;
            lossLog.push({at, sinceCollectMs, overdueMs: (at - held.parkedAt) / 1000, paintWait: !!this._staticTimer});
            if (lossLog.length > 4)
                lossLog.shift();
            this._held = null;
            this._due = false;
            this._timer?.destroy();
            this._timer = null;
            this._counters.lostChains++;
            this._startBootstrap();
            return null;
        }
        return held;
    }

    _parkHeld(held, at) {
        held.source.set_ready_time(at);
        held.parkedAt = at;
    }

    // A late dispatch may reach the source's old dead-man time.
    _reparkHeld() {
        const held = this._liveHeld();
        if (held)
            this._parkHeld(held, this._now() + DEADMAN_US);
        return held;
    }

    // Move the pacer's own deadline, and park GJS's source behind it.
    _schedule() {
        const held = this._liveHeld();
        if (!held)
            return;
        let at;
        if (this._firstInput === null)
            at = this._lastGc + PARK_US;
        else if (this._activeWatch)
            at = this._lastGc + PERIOD_US;
        else
            at = Math.max(this._lastGc + MAX_INTERVAL_US, this._firstInput + MAX_DEFER_US);
        at = Math.max(at, this._now());
        if (!this._timer) {
            const timer = this._timer = this._newTimeout();
            // Dispatch before GJS's parked source if both deadlines are overdue.
            timer.set_priority(GLib.PRIORITY_LOW - 1);
            timer.set_callback(() => {
                this._timer = null;
                this._onDeadline();
                return GLib.SOURCE_REMOVE;
            });
            timer.set_ready_time(at);
            timer.attach(this._getContext());
        } else {
            this._timer.set_ready_time(at);
        }
        this._parkHeld(held, at + DEADMAN_US);
    }

    _onDeadline() {
        if (!this._reparkHeld())
            return;
        if (this._activeWatch) {
            this._due = true;
            this._waitForStatic();
        } else {
            // Input never paused within the cap.
            this._counters.capCollects++;
            this._collectNow();
            this._afterCollect();
        }
    }

    _afterCollect(count = 1) {
        this._counters.collects += count;
        this._due = false;
        this._lastGc = this._now();
        this._firstInput = this._activeWatch ? null : this._lastGc;
        this._schedule();
    }

    _startBootstrap() {
        if (this._bootstrap || !this._idleWatch || this._held || !this._canCapture())
            return;
        // With no source pending, returning from this callback would create one unseen.
        if (this._capture() || !this._canCapture())
            return;
        const state = this._bootstrap = {ticks: 0, expectAt: null, gcRan: null, pre: null, tick: null};
        const context = this._getContext();
        const alignedSlot = at => at + Math.floor((this._now() - at) / TICK_US) * TICK_US;
        const inStockWindow = slot => state.expectAt !== null &&
            slot >= state.expectAt && slot <= state.expectAt + TICK_US;
        // GJS's source is as old as its last run, so sources added now dispatch after it.
        // The pre-marker has a higher priority: it runs in an iteration before both.
        const arm = at => {
            const pre = state.pre = this._newSecondsTimeout();
            const tick = state.tick = this._newSecondsTimeout();
            // Take GLib's seconds alignment once. Late callbacks keep the same phase.
            at ??= pre.get_ready_time();
            let markedAt;
            pre.set_priority(GLib.PRIORITY_LOW - 1);
            pre.set_ready_time(at);
            pre.set_callback(() => {
                state.pre = null;
                markedAt = alignedSlot(at);
                if (inStockWindow(markedAt)) {
                    // Finalize GObject garbage now, so that GJS's run right after this
                    // releases nothing and leaves its next source to the tick.
                    this._counters.preCollects++;
                    this._collectNow();
                }
                state.gcRan = this._newGcSentinel();
                return GLib.SOURCE_REMOVE;
            });
            tick.set_priority(GLib.PRIORITY_LOW);
            tick.set_ready_time(at);
            tick.set_callback(() => {
                state.tick = null;
                this._counters.bootstrapTicks++;
                const gcRan = state.gcRan?.() ?? false;
                state.gcRan = null;
                if (gcRan)
                    this._counters.stockGcs++;
                if (this._capture()) {
                    this._counters.bootstrapCaptures++;
                    this._stopBootstrap();
                    return GLib.SOURCE_REMOVE;
                }
                // Anchor to the marker's slot even if dispatch reached this tick much later.
                if (gcRan && (state.expectAt === null || markedAt >= state.expectAt))
                    state.expectAt = markedAt + PERIOD_US;
                else if (state.expectAt !== null && markedAt >= state.expectAt + TICK_US)
                    state.expectAt = null;
                if (++state.ticks < BOOTSTRAP_TICKS && this._canCapture())
                    arm(alignedSlot(at) + TICK_US);
                else
                    this._stopBootstrap();
                return GLib.SOURCE_REMOVE;
            });
            pre.attach(context);
            tick.attach(context);
        };
        arm();
    }

    _stopBootstrap() {
        const state = this._bootstrap;
        if (!state)
            return;
        this._bootstrap = null;
        state.pre?.destroy();
        state.tick?.destroy();
    }

    _canCapture() {
        if (retainedMismatches.length < MAX_MISMATCHES)
            return true;
        this._counters.captureDisabled++;
        return false;
    }

    _capture() {
        if (!this._canCapture())
            return false;
        const context = this._getContext();
        const n = this._getFreshId(context);
        let ran = false;
        context.invoke_full(GLib.PRIORITY_DEFAULT, () => {
            ran = true;
            return GLib.SOURCE_REMOVE;
        });
        const m = this._getFreshId(context);
        if (m !== n + 2) {
            this._counters.captureSkips++;
            return false;
        }
        if (!ran)
            return false;

        // Returning from the nested JS callback schedules GJS's GC if none is pending.
        // Only look at the single source created in that interval.
        const source = context.find_source_by_id(n + 1);
        if (!source)
            return false;
        const name = source.get_name();
        if (!name?.startsWith(GC_SOURCE_NAME)) {
            retainedMismatches.push(source);
            this._counters.nameMismatches++;
            const counts = this._counters.mismatchNames;
            counts[name] = (counts[name] ?? 0) + 1;
            return false;
        }
        if (source.is_destroyed() || source.get_ready_time() < 0)
            return false;

        // The source never dispatches while it is held, so GJS creates no other one.
        this._held = {source};
        this._counters.captures++;
        this._lastGc = this._now();
        this._firstInput = this._activeWatch ? null : this._lastGc;
        this._due = false;
        this._schedule();
        return true;
    }

    _waitForStatic() {
        if (this._staticTimer)
            return;
        const start = this._now();
        const limit = start + MAX_PAINT_WAIT_US;
        const timer = this._staticTimer = this._newTimeout();
        timer.set_priority(GLib.PRIORITY_DEFAULT_IDLE);
        timer.set_callback(() => {
            this._reparkHeld();
            this._staticTimer = null;
            this._stopStaticWait();
            let count = this._runCollects();
            const held = this._liveHeld();
            if (held && this._due && !count) {
                this._collectNow();
                count++;
            }
            if (count)
                this._afterCollect(count);
            else if (held && this._timer)
                // A denied request leaves the existing deadline in place.
                this._parkHeld(held, Math.max(this._timer.get_ready_time(), this._now()) + DEADMAN_US);
            return GLib.SOURCE_REMOVE;
        });
        timer.set_ready_time(start + PAINT_QUIET_US);
        timer.attach(this._getContext());
        this._paintWatch = this._stage.connect('after-paint', () => {
            timer.set_ready_time(Math.min(this._now() + PAINT_QUIET_US, limit));
        });
    }

    _stopStaticWait() {
        if (this._paintWatch)
            this._stage.disconnect(this._paintWatch);
        this._paintWatch = 0;
        this._staticTimer?.destroy();
        this._staticTimer = null;
    }

    _collectNow() {
        this._reparkHeld();
        const state = this._bootstrap;
        const sentinel = state?.gcRan;
        const observed = sentinel?.();
        this._collect();
        this._lastCollectAt = this._now();
        // Keep any evidence from before our GC and watch for stock GC after it.
        if (sentinel && !observed)
            state.gcRan = this._newGcSentinel();
    }

    _runCollects() {
        let count = 0;
        for (const request of [...this._collects]) {
            if (!this._collects.delete(request))
                continue;
            // The first eligible request collects for the batch. Still check every predicate.
            if (request.canCollect() && !count) {
                this._collectNow();
                count = 1;
            }
            request.done?.(false);
        }
        return count;
    }
}
