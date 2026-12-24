const LOCK_BLANK_DELAY = 15000;
const MANUAL_FADE_TIME = 300;
const shared = new WeakMap();

export function acquireLockBlank(shield, options) {
    let entry = shared.get(shield);
    if (!entry) {
        entry = {blank: new LockBlank(shield, options), users: 0};
        shared.set(shield, entry);
    }
    entry.users++;
    return {
        blank: entry.blank,
        release({finish = true} = {}) {
            if (--entry.users === 0) {
                shared.delete(shield);
                entry.blank.disable(finish);
            }
            return entry.users > 0;
        },
    };
}

class LockBlank {
    constructor(shield, {injections, idleStatus, shownState, watchFlags, now}) {
        this._enabled = true;
        this._shield = shield;
        this._injections = injections;
        this._idleStatus = idleStatus;
        this._watchFlags = watchFlags;
        this._now = now;
        this._watchId = 0;
        this._since = null;
        this._delay = 0;
        this._fading = false;
        this._saver = null;
        this._bridgedSaver = null;
        this._stockStatus = null;
        this._handoff = false;
        const blank = this;
        const short = shield._shortLightbox;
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
            const covered = blank._currentSaver?.blocksBlank() && !blank._handoff;
            if (!covered) {
                if (!params.fadeToBlack || this._isGreeter || this._longLightbox.visible || blank._handoff)
                    return original.call(this, params);
                if (this._loginManager.preparingForSleep)
                    return original.call(this, {...params, animateFade: false});
            }

            this._hidePointerUntilMotion();
            this._lockScreenState = shownState;
            if (!covered)
                blank._arm();
            this.emit('lock-screen-shown');
        });
        // stock: ui/screenShield.js ScreenShield
        injections.overrideMethod(shield, '_onStatusChanged', original => {
            blank._stockStatus = () => original.call(shield, idleStatus);
            return function (status) {
                if (blank._enabled) {
                    if (blank._currentSaver?.statusChanged(status))
                        return;
                    if (status === idleStatus)
                        blank.cancel();
                }
                return original.call(this, status);
            };
        });
        // stock: ui/screenShield.js ScreenShield
        injections.overrideMethod(shield, '_completeDeactivate', original => function () {
            original.call(this);
            // Stock turns the lightboxes off before its unlock slide and drops the wake watch after it.
            // One turned on in between would stay black over the unlocked desktop, with nothing to wake it.
            blank._lightsOff();
        });
        // stock: misc/loginManager.js LoginManagerSystemd
        injections.overrideMethod(shield._loginManager, 'emit', original => function (name, ...args) {
            if (blank._enabled && name === 'prepare-for-sleep') {
                blank._currentSaver?.sleep(args[0]);
                if (args[0])
                    blank._fade(0);
            }
            return original.call(this, name, ...args);
        });
    }

    setSaver(saver) {
        this._saver = saver;
    }

    setBridgedSaver(saver) {
        this._bridgedSaver = saver;
        if (saver)
            this.cancel();
    }

    get _currentSaver() {
        return this._bridgedSaver ?? this._saver;
    }

    refresh() {
        const shield = this._shield;
        if (this._currentSaver?.blocksBlank() || (!shield.locked && !shield.lockScreenShown)) {
            this.cancel();
        } else if (shield.locked && !shield.active && shield.lockScreenShown && !this._fading &&
            !shield._longLightbox.visible && !shield._shortLightbox.visible) {
            this._arm();
        }
    }

    cancel() {
        this._fading = false;
        this._since = null;
        this._removeWatch();
    }

    stockIdle() {
        this.cancel();
        this._stockStatus();
    }

    // Stock drops the grab when the unlock slide starts, but stays locked until it ends.
    get _unlocking() {
        return this._shield._isLocked && !this._shield._grab;
    }

    _lightsOff() {
        for (const lightbox of [this._shield._longLightbox, this._shield._shortLightbox]) {
            if (lightbox.visible)
                lightbox.lightOff();
        }
    }

    fade(time) {
        this.cancel();
        if (this._unlocking)
            return;
        this._shield._activateFade(this._shield._shortLightbox, time);
    }

    force() {
        const shield = this._shield;
        if (this._unlocking)
            return;
        this._handoff = true;
        try {
            shield.activate(false);
            if (!shield._shortLightbox.active && !shield._longLightbox.active)
                this.fade(0);
        } finally {
            this._handoff = false;
        }
    }

    _arm(stockOnly = false) {
        if (this._bridgedSaver)
            return;
        const saverDelay = stockOnly ? null : this._saver?.lockDelay();
        const delay = saverDelay ?? LOCK_BLANK_DELAY;
        if (this._watchId && this._delay === delay && this._startSaver === (saverDelay != null))
            return;
        let wait = delay;
        if (this._since !== null)
            wait -= Math.min(this._now() - this._since, this._shield.idleMonitor.get_idletime());
        else
            this._since = this._now();
        this._removeWatch();
        this._delay = delay;
        this._startSaver = saverDelay != null;
        const watchId = this._shield.idleMonitor.add_idle_watch_full(Math.max(1, Math.ceil(wait)), () => {
            if (this._watchId !== watchId)
                return;
            // Starting the saver now would take a grab that outlives the lock.
            if (this._unlocking) {
                this.cancel();
                return;
            }
            // A shortened watch may have restarted on input after a delay edit.
            if (wait < delay && Math.min(this._now() - this._since, this._shield.idleMonitor.get_idletime()) < delay) {
                this._removeWatch();
                this._arm(stockOnly);
                return;
            }
            if (saverDelay != null && this._shield.locked) {
                this._removeWatch();
                if (this._saver.start())
                    return;
                this._since = null;
                this._arm(true);
            } else {
                this._fade(MANUAL_FADE_TIME);
            }
        }, this._watchFlags);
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
        this._since = null;
        if (this._unlocking)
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

    disable(finish) {
        this._enabled = false;
        this._shield._shortLightbox.disconnectObject(this);
        if (finish)
            this._fade(0);
        this.cancel();
        // The hook that does this after the unlock slide goes away here.
        if (this._unlocking)
            this._lightsOff();
        this._injections.clear();
    }
}
