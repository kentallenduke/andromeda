const allowedMode = mode => mode === 'user' || mode === 'unlock-dialog';

export function startsAlone(idleDelay, enabledUserValue) {
    return idleDelay !== 0 || enabledUserValue !== null;
}

export class ScreenSaverPolicy {
    constructor(now) {
        this._now = now;
        this.phase = 'waiting';
        this.settings = {};
        this.mode = '';
        this.onBattery = null;
        this.locked = false;
        this.active = false;
        this.blanked = false;
        this.sleeping = false;
        this.suspend = false;
        this.foreignIdle = false;
        this.preview = false;
        this._batteryPreview = false;
        this.startedAt = 0;
        this.lastInput = 0;
        this._scenes = [];
        this._graceOver = false;
        this._lockAttempted = false;
        this._fallback = false;
    }

    get allowed() {
        return this.settings.enabled && allowedMode(this.mode) && !this.sleeping;
    }

    get eligible() {
        return this.allowed && this.onBattery !== null && (!this.onBattery || this.settings.batteryTime > 0);
    }

    get pending() {
        const delay = this.locked ? this.lockDelay : this.desktopDelay;
        return this.phase === 'waiting' && this.settings.startsAlone && this.eligible &&
            !this.active && !this.blanked && delay > 0;
    }

    get desktopDelay() {
        const {delay, idleDelay} = this.settings;
        return this.onBattery && idleDelay ? Math.min(delay, idleDelay) : delay;
    }

    get lockDelay() {
        return this.settings.lockDelay || this.settings.delay;
    }

    get waitingForSuspendHold() {
        return this.pending && !this.onBattery;
    }

    get showing() {
        return ['intro', 'locking', 'running'].includes(this.phase);
    }

    get lockWaiting() {
        return !this._graceOver && this._needsLock;
    }

    get _needsLock() {
        return this.phase === 'running' && !this.locked && !this.preview && !this._lockAttempted &&
            this.settings.lock && this.settings.lockAllowed;
    }

    get scene() {
        return this._scenes[0];
    }

    get resumeState() {
        return {startedAt: this.startedAt, lastInput: this.lastInput, scenes: [...this._scenes], preview: this.preview,
            batteryPreview: this._batteryPreview, suspend: this.suspend};
    }

    get remaining() {
        return Math.max(1, this.deadline - this._now());
    }

    get deadline() {
        if (!this.showing)
            return 0;
        const time = this.onBattery && this.settings.batteryTime > 0
            ? this.settings.batteryTime : this.settings.pluggedInTime;
        const limit = time ? this.startedAt + time : 0;
        const suspend = this._suspendDeadline;
        return limit && suspend ? Math.min(limit, suspend) : limit || suspend;
    }

    get _suspendDeadline() {
        const {batterySuspendType, batterySuspendTimeout} = this.settings;
        return this.onBattery && batterySuspendType !== 'nothing' && batterySuspendTimeout > 0
            ? this.lastInput + batterySuspendTimeout : 0;
    }

    dispatch(event) {
        switch (event.type) {
        case 'settings':
            if (!event.settings.lock)
                this._lockAttempted = false;
            this.settings = event.settings;
            return this._recheck();
        case 'mode':
            this.mode = event.mode;
            return this._recheck();
        case 'power':
            this.onBattery = event.onBattery;
            return this._recheck();
        case 'shield': {
            const unlocked = this.locked && !event.locked;
            if (!event.locked && !event.active)
                this.blanked = false;
            if (event.active)
                this.blanked = true;
            this.locked = event.locked;
            this.active = event.active;
            if (unlocked || (event.active && (this.phase !== 'blanking' || event.black)))
                return this._finish('stock');
            return this._recheck();
        }
        case 'foreign-idle':
            this.foreignIdle = event.inhibited;
            if (event.inhibited && this.phase === 'waiting')
                this.suspend = false;
            return [];
        case 'suspend-idle':
            if (this.waitingForSuspendHold && !this.foreignIdle)
                this.suspend = true;
            return [];
        case 'stock-wake':
            return this.phase === 'blanking' || !this.locked ? this._finish('stock') : [];
        case 'idle-reset':
            if (this.phase === 'waiting')
                this.suspend = false;
            return [];
        case 'desktop-idle':
        case 'lock-idle':
            if (!this.pending || this.locked !== (event.type === 'lock-idle'))
                return [];
            return this._start(false, event.scene);
        case 'preview':
            if (this.phase !== 'waiting' || !this.allowed || this.active || this.blanked)
                return [];
            return this._start(true, event.scene);
        case 'resume': {
            if (this.phase !== 'waiting' || !this.allowed || !this.locked || this.active || this.blanked)
                return [];
            const {startedAt, lastInput, scenes, preview, batteryPreview, suspend} = event;
            this.startedAt = startedAt;
            this.lastInput = lastInput;
            this._scenes = [...scenes];
            this.preview = preview;
            this._batteryPreview = batteryPreview;
            this.suspend = suspend;
            this._fallback = false;
            this.phase = 'running';
            const actions = this._recheck();
            return actions.length ? actions : ['scene'];
        }
        case 'modal':
            if (this.phase !== 'starting')
                return [];
            if (!event.acquired) {
                this.phase = 'waiting';
                this.suspend = false;
                return ['modal-failed'];
            }
            this.startedAt = this._now();
            this.lastInput = this.startedAt - event.idleTime;
            this.phase = 'intro';
            return ['intro', ...this._recheck()];
        case 'idle-held':
            if (this.showing)
                this.suspend = false;
            return [];
        case 'idle-failed':
            return this.showing ? this._endForLimit() : [];
        case 'cover-opaque':
            if (this.phase !== 'intro')
                return [];
            this.phase = 'running';
            if (this.settings.lockGrace === 0)
                this._graceOver = true;
            return this._lockIfNeeded();
        case 'lock-due':
            if (!this.lockWaiting)
                return [];
            this._graceOver = true;
            return this._lockIfNeeded();
        case 'intro-failed':
            return this.showing ? this._finish(this.locked ? 'sleep-blank' : 'stock-idle') : [];
        case 'lock-result':
            if (this.phase !== 'locking')
                return [];
            this.locked = event.locked;
            this.phase = 'running';
            return [];
        case 'user-active':
            if (this.phase === 'blanking')
                return this._finish('stock');
            if (this.showing) {
                this.phase = 'exiting';
                this.suspend = false;
                return ['exit'];
            }
            if (this.phase === 'waiting')
                this.suspend = false;
            return [];
        case 'exit-finished':
            return this.phase === 'exiting' ? this._finish(this.locked ? 'prompt' : 'desktop') : [];
        case 'scene-failed':
            if (!this.showing || !this.scene)
                return [];
            this._scenes.shift();
            return ['scene'];
        case 'monitors':
            return this.showing ? ['scene'] : [];
        case 'limit':
            return this._recheck();
        case 'blank-timeout':
            if (this.phase !== 'blanking')
                return [];
            if (!this._fallback) {
                this._fallback = true;
                return ['force-blank'];
            }
            return this._finish(this.locked ? 'prompt' : 'desktop');
        case 'sleep':
            this.sleeping = event.preparing;
            this.suspend = false;
            if (this.sleeping && this.phase !== 'waiting')
                return this._finish(this.locked ? 'sleep-blank' : 'desktop');
            return this._recheck();
        case 'disable':
            this.settings = {...this.settings, enabled: false};
            return this._finish(this.locked ? 'locked' : 'desktop');
        default:
            throw new Error(`Unknown screen saver event: ${event.type}`);
        }
    }

    _start(preview, scene) {
        this.phase = 'starting';
        this.preview = preview;
        this._batteryPreview = preview && this.onBattery !== false;
        this._scenes = [...new Set([scene, 'prism', 'overlap', null])];
        this._graceOver = false;
        this._lockAttempted = false;
        this._fallback = false;
        return ['modal'];
    }

    _lockIfNeeded() {
        if (!this._graceOver || !this._needsLock)
            return [];
        this.phase = 'locking';
        this._lockAttempted = true;
        return ['lock'];
    }

    _recheck() {
        if (!this.allowed && this.phase !== 'waiting')
            return this._finish(this.locked ? 'locked' : 'desktop');
        if (this.onBattery || (this.phase === 'waiting' && !this.pending))
            this.suspend = false;
        if (!this.showing)
            return [];
        if ((!this.eligible && !this._batteryPreview) || (this.deadline && this._now() >= this.deadline))
            return this._endForLimit();
        return this._lockIfNeeded();
    }

    _endForLimit() {
        this.suspend = false;
        const suspend = this._suspendDeadline;
        if (this.preview && !this.locked && (!suspend || this._now() < suspend)) {
            this.phase = 'exiting';
            return ['exit'];
        }
        this.phase = 'blanking';
        return [this.locked ? 'blank-locked' : 'blank-desktop'];
    }

    _finish(destination) {
        const hadCover = this.phase !== 'waiting' && this.phase !== 'starting';
        this.phase = 'waiting';
        this.suspend = false;
        this._scenes = [];
        return hadCover ? [destination] : [];
    }
}
