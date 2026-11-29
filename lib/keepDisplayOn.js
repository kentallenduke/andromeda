import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

export const DISPLAY_DURATIONS = [
    [0, 'Until you turn it off'],
    [30, 'For 30 minutes'],
    [60, 'For 1 hour'],
    [120, 'For 2 hours'],
];

export function displayDuration(minutes) {
    return DISPLAY_DURATIONS.some(([value]) => value === minutes) ? minutes : 0;
}

function sessionCall(method, parameters, replyType) {
    return new Promise((resolve, reject) => {
        Gio.DBus.session.call('org.gnome.SessionManager', '/org/gnome/SessionManager',
            'org.gnome.SessionManager', method, parameters, new GLib.VariantType(replyType),
            Gio.DBusCallFlags.NONE, -1, null, (connection, result) => {
                try {
                    resolve(connection.call_finish(result).deep_unpack());
                } catch (error) {
                    reject(error);
                }
            });
    });
}

export function displaySubtitle(active, endTime, clockFormat) {
    if (!active)
        return null;
    if (!endTime)
        return 'On';
    const time = GLib.DateTime.new_from_unix_local(Math.floor(endTime));
    return `Until ${time.format(clockFormat === '12h' ? '%-I:%M %p' : '%H:%M')}`;
}

// The deadline is wall time; GLib timeouts alone cannot account for suspend.
export class KeepDisplayOnSession {
    constructor({changed = () => {}, error = e => console.warn(`andromeda: Keep display on: ${e.message}`),
        now = () => GLib.get_real_time() / GLib.USEC_PER_SEC,
        schedule = (ms, callback) => GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, callback),
        cancel = id => GLib.source_remove(id),
        acquire = async () => (await sessionCall('Inhibit',
            new GLib.Variant('(susu)', ['andromeda@kent', 0, 'Keep display on', 8]), '(u)'))[0],
        release = cookie => sessionCall('Uninhibit', new GLib.Variant('(u)', [cookie]), '()')} = {}) {
        this._changed = changed;
        this._error = error;
        this._now = now;
        this._schedule = schedule;
        this._cancel = cancel;
        this._acquire = acquire;
        this._release = release;
        this.active = false;
        this.endTime = 0;
        this._locked = false;
        this._destroyed = false;
        this._cookie = null;
        this._request = null;
        this._timer = 0;
    }

    start(minutes) {
        if (this._destroyed)
            return;
        minutes = displayDuration(minutes);
        this.active = true;
        this.endTime = minutes ? this._now() + minutes * 60 : 0;
        this.resume();
    }

    stop() {
        this.active = false;
        this.endTime = 0;
        this.resume();
    }

    setLocked(locked) {
        this._locked = locked;
        this.resume();
    }

    resume() {
        this._clearTimer();
        if (this._destroyed)
            return;
        if (this.active && this.endTime) {
            const remaining = this.endTime - this._now();
            if (remaining <= 0) {
                this.active = false;
                this.endTime = 0;
            } else {
                this._timer = this._schedule(Math.ceil(remaining * 1000), () => {
                    this._timer = 0;
                    this.resume();
                    return GLib.SOURCE_REMOVE;
                });
            }
        }
        this._syncInhibitor();
        this._changed();
    }

    _clearTimer() {
        if (this._timer)
            this._cancel(this._timer);
        this._timer = 0;
    }

    _uninhibit(cookie) {
        // Do not cancel an Inhibit call: even after disable its reply owns a
        // cookie that must be released on the same session bus connection.
        this._release(cookie).catch(this._error);
    }

    _syncInhibitor() {
        const wanted = this.active && !this._locked && !this._destroyed;
        if (!wanted) {
            this._request = null;
            if (this._cookie !== null) {
                this._uninhibit(this._cookie);
                this._cookie = null;
            }
            return;
        }
        if (this._cookie !== null || this._request)
            return;
        const request = this._request = {};
        this._acquire().then(cookie => {
            if (this._request !== request) {
                this._uninhibit(cookie);
                return;
            }
            this._request = null;
            this._cookie = cookie;
        }).catch(error => {
            if (this._request !== request)
                return;
            this._request = null;
            this.stop();
            this._error(error);
        });
    }

    destroy() {
        this._destroyed = true;
        this.active = false;
        this.endTime = 0;
        this._clearTimer();
        this._syncInhibitor();
        this._changed = () => {};
    }
}
