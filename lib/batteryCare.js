import GLib from 'gi://GLib';

const STATE_FULLY_CHARGED = 4;
// Docks and chargers drop power for a moment while they renegotiate.
const UNPLUG_DELAY = 10000;
// UPower reads the battery again after a resume.
const WAKE_DELAY = 10000;
const MIN_SLEEP_MINUTES = 10;
// If UPower refuses to turn the limit back on.
const RETRY_DELAY = 300000;

export function sleepUsage(before, after) {
    const minutes = Math.round((after.time - before.time) / 60000000);
    if (!before.onBattery || !after.onBattery || after.level > before.level || minutes < MIN_SLEEP_MINUTES)
        return null;
    const used = before.level - after.level;
    return {percent: used < 1 ? 0 : Math.round(used), minutes};
}

export function sleepUsageText({percent, minutes}) {
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    const time = !hours ? `${rest} min` : rest ? `${hours} h ${rest} min` : `${hours} h`;
    return percent < 1 ? `Last sleep: less than 1% used in ${time}` : `Last sleep: ${percent}% used in ${time}`;
}

// Full while plugged in: the one charge is over.
export function chargeOnceDone({present, state, level, onBattery}) {
    return present && !onBattery && (state === STATE_FULLY_CHARGED || level >= 100);
}

// "Charge to 100% once" and the charge the last sleep used. The setting survives a sign-out, so the
// limit comes back even if the battery fills up in another session.
export class BatteryCare {
    constructor(model) {
        this._model = model;
        this._users = new Set();
        this._settings = null;
        this._unplugId = this._wakeId = this._retryId = 0;
        this._request = null;
        this._requested = null;
        this._onBattery = null;
        this._asleep = null;
        this.lastSleep = null;
    }

    get once() {
        return !!this._settings?.get_boolean('battery-charge-once');
    }

    // A limit is in force, or lifted for this one charge.
    get available() {
        return !!this._settings && this._model.limitBatteries.length > 0 && (this.once || this._limited);
    }

    // UPower's property can change after its reply, so the request counts until then.
    get _limited() {
        return this._requested ?? this._reportedLimit;
    }

    get _reportedLimit() {
        return this._model.limitBatteries.some(battery => battery.ChargeThresholdEnabled);
    }

    watch(callback) {
        this._users.add(callback);
        return () => this._users.delete(callback);
    }

    enable(settings, login) {
        this._settings = settings;
        this._login = login;
        settings.connectObject('changed::battery-charge-once', () => this._changed(), this);
        login.connectObject('prepare-for-sleep', (_login, sleeping) => this._sleep(sleeping), this);
        this._release = this._model.ref(() => this._update());
        this._update();
    }

    disable(disablingExtension = false) {
        // Nothing else would bring the limit back once Andromeda is off.
        if (disablingExtension && this.once && this._model.limitBatteries.length) {
            const settings = this._settings;
            const setLimit = this._model.limitSetter();
            (this._request ?? Promise.resolve()).catch(() => {}).then(async () => {
                await setLimit(true);
                settings.set_boolean('battery-charge-once', false);
            }).catch(logError);
        }
        this._settings.disconnectObject(this);
        this._login.disconnectObject(this);
        this._release();
        this._release = this._login = this._settings = null;
        this._clear('_unplugId');
        this._clear('_wakeId');
        this._clear('_retryId');
        this._requested = this._onBattery = this._asleep = this.lastSleep = null;
        this._changed();
    }

    async setOnce(once) {
        // A second flip of the switch waits for the first.
        while (this._request)
            await this._request.catch(() => {});
        if (once === this.once || !this._model.limitBatteries.length)
            return;
        this._request = this._apply(once);
        try {
            await this._request;
        } finally {
            this._request = null;
            this._changed();
        }
    }

    async _apply(once) {
        const settings = this._settings;
        this._clear('_unplugId');
        this._clear('_retryId');
        try {
            // Saved first: a crash in between leaves the limit on, not off for good.
            if (once)
                settings.set_boolean('battery-charge-once', true);
            await this._setLimit(!once);
            if (!once)
                settings.set_boolean('battery-charge-once', false);
        } catch (error) {
            if (once) {
                settings.set_boolean('battery-charge-once', false);
                await this._setLimit(true).catch(logError);
            }
            throw error;
        }
    }

    async _setLimit(enabled) {
        await this._model.limitSetter()(enabled);
        if (this._settings)
            this._requested = this._reportedLimit === enabled ? null : enabled;
    }

    _reading() {
        const {device, upower} = this._model;
        return {present: !!device?.IsPresent && typeof upower?.OnBattery === 'boolean', state: device?.State, level: device?.Percentage ?? 0,
            onBattery: !!upower?.OnBattery, time: GLib.get_real_time()};
    }

    _update() {
        const reading = this._reading();
        // The first reading counts too: the charger may have gone while signed out.
        const unplugged = this._onBattery !== true && reading.onBattery;
        if (this._requested === this._reportedLimit)
            this._requested = null;
        // Before UPower answers there is nothing to compare the next reading with.
        // An unplug during a request counts once the request is done.
        if (!this._request)
            this._onBattery = reading.present && this._model.limitBatteries.length ? reading.onBattery : null;
        if (!reading.onBattery)
            this._clear('_unplugId');
        if (this.once && !this._request && reading.present && this._model.limitBatteries.length) {
            if (this._limited)
                // GNOME Settings turned the limit back on.
                this._settings.set_boolean('battery-charge-once', false);
            else if (chargeOnceDone(reading) && !this._retryId)
                this._finish();
            else if (unplugged)
                this._unplugId = this._after(UNPLUG_DELAY, '_unplugId', () => this._finish());
        }
        this._changed();
    }

    _finish() {
        this.setOnce(false).catch(error => {
            console.warn(`andromeda: restoring the charge limit: ${error.message}`);
            if (this._settings)
                this._retryId = this._after(RETRY_DELAY, '_retryId', () => this._finish());
        });
    }

    _sleep(sleeping) {
        this._clear('_wakeId');
        const reading = this._reading();
        if (sleeping) {
            this._asleep = reading.present ? reading : null;
            return;
        }
        const before = this._asleep;
        this._asleep = null;
        if (!before)
            return;
        this._wakeId = this._after(WAKE_DELAY, '_wakeId', () => {
            const minutes = (reading.time - before.time) / 60000000;
            if (minutes < MIN_SLEEP_MINUTES)
                return;
            const now = this._reading();
            this.lastSleep = sleepUsage(before, {...now, onBattery: reading.onBattery && now.onBattery, time: reading.time});
            this._changed();
        });
    }

    _changed() {
        for (const callback of [...this._users])
            callback();
    }

    _after(delay, field, callback) {
        this._clear(field);
        return GLib.timeout_add(GLib.PRIORITY_DEFAULT, delay, () => {
            this[field] = 0;
            callback();
            return GLib.SOURCE_REMOVE;
        });
    }

    _clear(field) {
        if (this[field])
            GLib.source_remove(this[field]);
        this[field] = 0;
    }
}
