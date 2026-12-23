import GLib from 'gi://GLib';

const RESTORE_KEY = 'low-battery-profile-restore';

export function lowBatterySaverState({profile, holds, onBattery, restore}, chosen) {
    if (profile == null || holds == null || onBattery == null || restore == null)
        return {chosen, restore, due: false};

    if (holds.length) {
        if (!restore && (chosen === 'balanced' || chosen === 'performance') &&
            holds.some(hold => hold.Profile === 'power-saver' &&
                hold.ApplicationId === 'org.gnome.SettingsDaemon.Power'))
            restore = chosen;
        return {chosen, restore, due: false};
    }

    if (profile !== 'power-saver')
        return {chosen: profile, restore: '', due: false};
    if (!restore)
        chosen = profile;
    return {chosen, restore, due: Boolean(restore) && !onBattery};
}

export class LowBatterySaver {
    constructor(settings, model) {
        this._settings = settings;
        this._model = model;
        this._chosen = null;
        this._timer = 0;
        this._request = null;
        this._release = null;
    }

    enable() {
        this._release = this._model.ref(() => this._sync());
        this._sync();
    }

    _sync(expired = false) {
        const {profiles, upower} = this._model;
        const restore = this._settings.get_string(RESTORE_KEY);
        const holds = profiles?.ActiveProfileHolds?.map(hold => ({
            Profile: hold.Profile?.unpack(),
            ApplicationId: hold.ApplicationId?.unpack(),
            Reason: hold.Reason?.unpack(),
        }));
        const next = lowBatterySaverState({profile: profiles?.ActiveProfile, holds,
            onBattery: upower?.OnBattery, restore}, this._chosen);
        this._chosen = next.chosen;

        if (expired && next.due) {
            const request = this._request = this._model.setProfile(next.restore);
            request.then(() => {
                if (this._request !== request)
                    return;
                this._request = null;
                if (this._settings.get_string(RESTORE_KEY) === next.restore)
                    this._settings.set_string(RESTORE_KEY, '');
            }, error => {
                if (this._request !== request)
                    return;
                this._request = null;
                console.warn(`andromeda: restoring the low-battery power profile: ${error.message}`);
            });
            return;
        }
        if (next.restore !== restore)
            this._settings.set_string(RESTORE_KEY, next.restore);
        if (!next.due) {
            this._cancelTimer();
        } else if (!this._timer && !this._request) {
            // tuned-ppd can announce the empty holds list before a new profile.
            this._timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 2000, () => {
                this._timer = 0;
                this._sync(true);
                return GLib.SOURCE_REMOVE;
            });
        }
    }

    _cancelTimer() {
        if (this._timer) {
            GLib.source_remove(this._timer);
            this._timer = 0;
        }
    }

    disable(clearKey) {
        this._cancelTimer();
        this._request = null;
        this._release?.();
        this._release = null;
        this._chosen = null;
        if (clearKey && this._settings.get_string(RESTORE_KEY))
            this._settings.set_string(RESTORE_KEY, '');
    }
}
