import Gio from 'gi://Gio';

import {AsyncProxy} from './asyncProxy.js';

const PowerProfilesProxy = Gio.DBusProxy.makeProxyWrapper(`
<node>
  <interface name="org.freedesktop.UPower.PowerProfiles">
    <property name="ActiveProfile" type="s" access="read"/>
  </interface>
</node>`);

// Calls back with whether power-profiles-daemon is in power-saver mode, once it's known and on
// every change. Without the daemon it stays off.
export class PowerSaverWatch {
    constructor(callback) {
        this._callback = callback;
        this._subscribers = new Map();
        this.ready = false;
        this.active = false;
        this._watch = new AsyncProxy(PowerProfilesProxy, Gio.DBus.system,
            'org.freedesktop.UPower.PowerProfiles', '/org/freedesktop/UPower/PowerProfiles',
            (_proxy, error) => {
                if (error && !error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                    console.debug(`andromeda: no power profiles (${error.message})`);
                this._sync();
            });
        this._proxy = this._watch.proxy;
        // Plain connect: preferences use this too, and connectObject only exists inside Shell.
        this._propertiesId = this._proxy.connect('g-properties-changed', () => this._sync());
    }

    _sync() {
        const active = this._proxy.ActiveProfile === 'power-saver';
        if (this.ready && active === this.active)
            return;
        this.ready = true;
        this.active = active;
        this._callback(active);
        for (const callback of this._subscribers.values()) callback(active);
    }

    subscribe(owner, callback) {
        this._subscribers.set(owner, callback);
        if (this.ready) callback(this.active);
    }

    unsubscribe(owner) {
        this._subscribers.delete(owner);
    }

    destroy() {
        this._proxy.disconnect(this._propertiesId);
        this._watch.destroy();
        this._proxy = null;
        this._callback = null;
        this._subscribers.clear();
    }
}

// GTK apps follow the interface key; Shell's separate inhibition stays in extension.js.
export class PowerSaverAnimations {
    constructor(extension, settings, watch) {
        this._extension = extension;
        this._settings = settings;
        this._watch = watch;
    }

    enable() {
        // Clearing the restore marker opts out for this whole profile interval, even across a rebase.
        this._active = this._extension._powerSaverAnimationsActive === true ? true : null;
        this._writtenAnimations = null;
        this._changedWhileLoading = false;
        this._interface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        if (this._active && this._interface.get_boolean('enable-animations')) this._clearRestore();
        this._interface.connectObject('changed::enable-animations', () => {
            const value = this._interface.get_boolean('enable-animations');
            if (value !== this._writtenAnimations && this._active !== false) {
                if (!this._watch.ready) this._changedWhileLoading = true;
                this._clearRestore();
            }
            this._writtenAnimations = null;
        }, this);
        this._watch.subscribe(this, active => this._sync(active));
    }

    _clearRestore() {
        if (this._settings.get_boolean('power-saver-animations-restore'))
            this._settings.set_boolean('power-saver-animations-restore', false);
    }

    _write(value) {
        if (this._interface.get_boolean('enable-animations') === value) return;
        this._writtenAnimations = value;
        this._interface.set_boolean('enable-animations', value);
    }

    _sync(active) {
        if (active === this._active) return;
        this._active = active;
        if (active) {
            if (!this._changedWhileLoading && this._interface.get_boolean('enable-animations')) {
                this._settings.set_boolean('power-saver-animations-restore', true);
                this._write(false);
            }
        } else {
            this._restore();
        }
        this._changedWhileLoading = false;
    }

    _restore() {
        if (this._settings.get_boolean('power-saver-animations-restore')) this._write(true);
        this._clearRestore();
    }

    disable() {
        if (this._extension.disablingExtension) delete this._extension._powerSaverAnimationsActive;
        else this._extension._powerSaverAnimationsActive = this._active;
        this._watch.unsubscribe(this);
        this._interface.disconnectObject(this);
        // A rebase and session teardown keep the saved preference for the next enable.
        if (this._extension.disablingExtension) this._restore();
        this._interface = null;
    }
}
