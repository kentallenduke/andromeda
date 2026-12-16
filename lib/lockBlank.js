import Meta from 'gi://Meta';

import {PresenceStatus} from 'resource:///org/gnome/shell/misc/gnomeSession.js';
import {State} from 'resource:///org/gnome/shell/ui/messageTray.js';

const LOCK_BLANK_DELAY = 15000;
const MANUAL_FADE_TIME = 300;

export class LockBlank {
    constructor(shield) {
        this._shield = shield;
        this._watchId = 0;
        this._fading = false;
    }

    enable(injections) {
        this._enabled = true;
        const blank = this;
        const shield = this._shield;
        const short = shield._shortLightbox;
        // lightOff() notifies active even when the fade never finished.
        short.connectObject('notify::active', () => this._finishFade(),
            'notify::visible', () => {
                if (!short.visible)
                    this._finishFade();
            }, this);
        // stock: ui/screenShield.js ScreenShield
        injections.overrideMethod(shield, '_lockScreenShown', original => function (params) {
            if (!blank._enabled)
                return original.call(this, params);
            blank.cancel();
            if (!params.fadeToBlack || this._isGreeter || this._longLightbox.visible)
                return original.call(this, params);
            if (this._loginManager.preparingForSleep)
                return original.call(this, {...params, animateFade: false});

            this._hidePointerUntilMotion();
            this._lockScreenState = State.SHOWN;
            blank._arm();
            this.emit('lock-screen-shown');
        });
        // stock: ui/screenShield.js ScreenShield
        injections.overrideMethod(shield, '_onStatusChanged', original => function (status) {
            if (blank._enabled && status === PresenceStatus.IDLE)
                blank._removeWatch();
            return original.call(this, status);
        });
        // Fade before the bound sleep handler to release the delay inhibitor.
        // stock: misc/loginManager.js LoginManagerSystemd
        injections.overrideMethod(shield._loginManager, 'emit', original => function (name, ...args) {
            if (blank._enabled && name === 'prepare-for-sleep' && args[0])
                blank._fade(0);
            return original.call(this, name, ...args);
        });
    }

    cancel() {
        this._fading = false;
        this._removeWatch();
    }

    _arm() {
        const watchId = this._shield.idleMonitor.add_idle_watch_full(LOCK_BLANK_DELAY, () => {
            if (this._watchId === watchId)
                this._fade(MANUAL_FADE_TIME);
        }, Meta.IdleMonitorWatchFlags.START_NOW | Meta.IdleMonitorWatchFlags.UNINHIBITABLE);
        this._watchId = watchId;
    }

    _removeWatch() {
        if (!this._watchId)
            return false;
        const id = this._watchId;
        this._watchId = 0;
        this._shield.idleMonitor.remove_watch(id);
        return true;
    }

    _fade(time) {
        if (!this._removeWatch())
            return;
        this._fading = time > 0;
        this._shield._activateFade(this._shield._shortLightbox, time);
    }

    _finishFade() {
        if (!this._fading)
            return;
        this._fading = false;
        const shield = this._shield;
        if (this._enabled && shield._isLocked && !shield._isActive && !shield._shortLightbox.active)
            this._arm();
    }

    disable() {
        this._enabled = false;
        this._shield._shortLightbox.disconnectObject(this);
        this._fading = false;
        this._fade(0);
    }
}
