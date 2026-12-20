import GLib from 'gi://GLib';

import {sourceRegistry} from './contactsData.js';

// GNOME always has these two, so the calendar server's HasCalendars is true without any account.
const BUILT_IN = ['system-calendar', 'birthdays'];
// The Shell never says that an empty calendar read finished, so a newly found calendar gets this long.
const SETTLE_SECONDS = 5;

export function hasAddedCalendar(sources) {
    return sources.some(source => !BUILT_IN.includes(source.get_uid()));
}

// Whether someone added a calendar of their own: an online account, a web calendar or another
// local one. `connected` stays null until Evolution Data Server answers, and `settled` turns true
// once a connected calendar has had time to deliver its events (spec 32 Rev 44).
export class CalendarAccounts {
    constructor(load = () => import('gi://EDataServer?version=1.2')) {
        this._load = load;
        this._users = new Set();
        this._registry = null;
        this._serial = 0;
        this._settleId = 0;
        this.connected = null;
        this.settled = false;
    }

    ref(callback) {
        this._users.add(callback);
        if (this._users.size === 1)
            this._start();
        return () => {
            this._users.delete(callback);
            if (!this._users.size)
                this._stop();
        };
    }

    async _start() {
        const serial = ++this._serial;
        try {
            const {default: EDataServer} = await this._load();
            if (serial !== this._serial)
                return;
            const registry = await sourceRegistry(EDataServer);
            if (serial !== this._serial)
                return;
            this._registry = registry;
            const sync = () => {
                this._set(hasAddedCalendar(registry.list_enabled(EDataServer.SOURCE_EXTENSION_CALENDAR)));
            };
            // The registry outlives every widget, so its handlers are disconnected by id.
            this._signals = ['source-added', 'source-removed', 'source-enabled', 'source-disabled']
                .map(signal => registry.connect(signal, sync));
            sync();
        } catch (_) {
            // No Evolution Data Server: nothing can be connected.
            if (serial === this._serial)
                this._set(false);
        }
    }

    _set(connected) {
        if (connected !== this.connected) {
            this.connected = connected;
            this.settled = false;
            this._cancelSettle();
            this._notify();
        }
        if (connected && !this.settled && !this._settleId) {
            this._settleId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, SETTLE_SECONDS, () => {
                this._settleId = 0;
                this.settled = true;
                this._notify();
                return GLib.SOURCE_REMOVE;
            });
        }
    }

    _notify() {
        for (const callback of [...this._users])
            callback();
    }

    _cancelSettle() {
        if (this._settleId)
            GLib.source_remove(this._settleId);
        this._settleId = 0;
    }

    _stop() {
        this._serial++;
        this._cancelSettle();
        if (this._registry) {
            for (const id of this._signals)
                this._registry.disconnect(id);
        }
        this._registry = null;
        // Keep the last answers, so a remapped widget doesn't flash its loading text.
    }
}

export const calendarAccounts = new CalendarAccounts();
