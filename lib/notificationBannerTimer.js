import GLib from 'gi://GLib';

export const BANNER_DECAY = 5000;
const MINIMUM_TIME = 500;

const clock = {
    now: () => GLib.get_monotonic_time() / 1000,
    add: (delay, callback) => GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, delay, callback),
    remove: id => GLib.source_remove(id),
};

// The post time and minimum deadline both move forward while paused. Queue
// pressure changes the budget measured from that post time, even mid-pause.
export class NotificationBannerTimer {
    constructor(expire, time = clock) {
        this._expire = expire;
        this._time = time;
        this._source = 0;
        this.running = false;
    }

    restart({paused, budget, minimum = false}) {
        const now = this._time.now();
        this.running = true;
        this._post = now;
        this._minimum = now + (minimum ? MINIMUM_TIME : 0);
        this._paused = paused ? now : null;
        this._budget = budget;
        this._schedule();
    }

    sync(paused, budget) {
        if (!this.running || (paused === (this._paused !== null) && budget === this._budget))
            return;
        const now = this._time.now();
        if (paused) {
            this._paused ??= now;
        } else if (this._paused !== null) {
            const elapsed = now - this._paused;
            this._post += elapsed;
            this._minimum = Math.max(this._minimum + elapsed, now + MINIMUM_TIME);
            this._paused = null;
        }
        this._budget = budget;
        this._schedule();
    }

    _schedule() {
        this._cancel();
        if (this._paused !== null)
            return;
        const remaining = Math.max(this._post + this._budget, this._minimum) - this._time.now();
        this._source = this._time.add(Math.max(0, Math.ceil(remaining)), () => {
            this._source = 0;
            this.running = false;
            this._expire();
        });
    }

    _cancel() {
        if (this._source)
            this._time.remove(this._source);
        this._source = 0;
    }

    stop() {
        this._cancel();
        this.running = false;
    }
}

export function notificationBannerBudget(showing, waiting, critical, decay = BANNER_DECAY) {
    if (waiting === undefined || waiting < showing)
        return decay;
    if (waiting === critical && showing !== critical)
        return 0;
    return waiting > showing ? 500 : 1000;
}
