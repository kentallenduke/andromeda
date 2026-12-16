import GLib from 'gi://GLib';
import Shell from 'gi://Shell';

export class PendingLaunches {
    constructor(timeout, onTimeout = null) {
        this._timeout = timeout;
        this._onTimeout = onTimeout;
        this._records = new Map();
        this._contextWatches = new Set();
    }

    get size() {
        return this._records.size;
    }

    get(key) {
        return this._records.get(key);
    }

    has(key) {
        return this._records.has(key);
    }

    record(key, data) {
        this.forget(this.get(key));
        const activatedAt = GLib.get_monotonic_time();
        const record = {...data, key, activatedAt, deadline: activatedAt + this._timeout * 1000};
        record.timeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, this._timeout, () => {
            this._records.delete(key);
            this._onTimeout?.(record);
            return GLib.SOURCE_REMOVE;
        });
        this._records.set(key, record);
        return record;
    }

    forget(record) {
        if (!record || this.get(record.key) !== record)
            return;
        this._records.delete(record.key);
        GLib.source_remove(record.timeout);
    }

    watchContext(context, getRecord, {launchStarted = false} = {}) {
        const owner = {};
        const remember = (_context, info, platformData) => {
            const record = getRecord(info);
            if (!record || this.get(record.key) !== record)
                return;
            const pid = platformData?.lookup_value('pid', null)?.unpack();
            if (pid > 0)
                record.pid = pid;
        };
        if (launchStarted)
            context.connectObject('launch-started', remember, 'launched', remember, owner);
        else
            context.connectObject('launched', remember, owner);
        const disconnect = () => {
            if (this._contextWatches.delete(disconnect))
                context.disconnectObject(owner);
        };
        this._contextWatches.add(disconnect);
        return disconnect;
    }

    clear() {
        for (const record of this._records.values())
            this.forget(record);
        for (const disconnect of this._contextWatches)
            disconnect();
    }

    // A splash or a focus change needs the same match without consuming it.
    lookup(window, {keyFor, fallbackKey, canMatchPid} = {}) {
        const id = Shell.WindowTracker.get_default().get_window_app(window)?.get_id();
        let record = this.get(keyFor ? keyFor(id) : id);
        if (!record && fallbackKey)
            record = this.get(fallbackKey(id));
        if (!record) {
            const pid = window.get_pid();
            if (pid > 0)
                record = [...this._records.values()].find(pending =>
                    pending.pid === pid && (!canMatchPid || canMatchPid(id, pending)));
        }
        return record;
    }

    // Consume the first match. A deadline can pass before GLib dispatches the timer.
    match(window, options) {
        const record = this.lookup(window, options);
        if (!record)
            return null;
        this.forget(record);
        if (record.deadline <= GLib.get_monotonic_time()) {
            this._onTimeout?.(record);
            return null;
        }
        return record;
    }
}
