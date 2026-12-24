// Display-free shield and core idle monitor checks.
// Run with: gjs -m tools/lock-blank-test.js
import {acquireLockBlank} from '../lib/lockBlank.js';

const State = {HIDDEN: 0, SHOWN: 2};
const PresenceStatus = {AVAILABLE: 0, IDLE: 3};
const IdleMonitorWatchFlags = {START_NOW: 2, UNINHIBITABLE: 1};
const watchFlags = IdleMonitorWatchFlags.START_NOW | IdleMonitorWatchFlags.UNINHIBITABLE;

function assert(value, message) {
    if (!value)
        throw new Error(message);
}

class IdleMonitor {
    watches = new Map();
    inhibited = false;
    _nextId = 0;
    _now = 0;
    _lastInput = 0;

    add_idle_watch_full(ms, callback, flags) {
        const id = ++this._nextId;
        const since = flags & IdleMonitorWatchFlags.START_NOW ? this._now : this._lastInput;
        this.watches.set(id, {ms, callback, flags, since});
        return id;
    }

    remove_watch(id) {
        assert(this.watches.delete(id), 'only remove a live idle watch');
    }

    get_idletime() {
        return this._now - this._lastInput;
    }

    input() {
        this._lastInput = this._now;
        for (const watch of this.watches.values())
            watch.since = this._now;
    }

    advance(ms) {
        this._now += ms;
        for (const watch of this.watches.values()) {
            if (this._now - watch.since >= watch.ms &&
                (!this.inhibited || watch.flags & IdleMonitorWatchFlags.UNINHIBITABLE))
                watch.callback();
        }
    }
}

class Lightbox {
    visible = false;
    active = false;
    handlers = new Map();

    connectObject(activeSignal, activeCallback, visibleSignal, visibleCallback, owner) {
        assert(activeSignal === 'notify::active' && visibleSignal === 'notify::visible', 'watch lightbox state');
        assert(!this.handlers.has(owner), 'connect once with LockBlank as owner');
        this.handlers.set(owner, {[activeSignal]: activeCallback, [visibleSignal]: visibleCallback});
    }

    disconnectObject(owner) {
        assert(this.handlers.delete(owner), 'disconnect the owner');
    }

    notify(property, value) {
        this[property] = value;
        for (const handlers of this.handlers.values())
            handlers[`notify::${property}`]();
    }

    lightOff() {
        this.notify('active', false);
        this.notify('visible', false);
    }
}

function fixture() {
    const monitor = new IdleMonitor();
    const calls = [];
    const shield = {
        idleMonitor: monitor,
        _lockScreenState: State.HIDDEN,
        _isGreeter: false,
        _longLightbox: {visible: false},
        _shortLightbox: new Lightbox(),
        _isActive: false,
        _isLocked: true,
        _grab: {},
        get active() { return this._isActive; },
        get locked() { return this._isLocked; },
        get lockScreenShown() { return this._lockScreenState === State.SHOWN; },
        _hidePointerUntilMotion() { calls.push('hide pointer'); },
        emit(name) { calls.push(name); },
        finishFade() {
            this._isActive = true;
            this._shortLightbox.notify('active', true);
        },
        _activateFade(lightbox, time) {
            assert(lightbox === this._shortLightbox && monitor.watches.size === 0,
                'remove the watch before activating the short lightbox');
            calls.push(['fade', time]);
            lightbox.notify('visible', true);
            if (time === 0)
                this.finishFade();
        },
        _lockScreenShown(params) {
            calls.push(['stock shown', params]);
            if (params.fadeToBlack && !params.animateFade)
                this._activateFade(this._shortLightbox, 0);
        },
        _completeDeactivate() {
            this._isActive = this._isLocked = false;
            calls.push('stock unlocked');
        },
        _onStatusChanged(status) { calls.push(['stock status', status, monitor.watches.size]); },
        _prepareForSleep(_manager, sleeping) { calls.push(['stock sleep', sleeping, this.active]); },
    };
    const prepareForSleep = shield._prepareForSleep.bind(shield);
    const login = shield._loginManager = {
        preparingForSleep: false,
        emit(name, ...args) {
            if (name === 'prepare-for-sleep')
                prepareForSleep(this, ...args);
            return name;
        },
        sleep() {
            this.preparingForSleep = true;
            this.emit('prepare-for-sleep', true);
        },
    };
    const originals = [];
    const injections = {
        overrideMethod(target, name, create) {
            assert(!originals.some(([obj, key]) => obj === target && key === name), 'inject each method once');
            originals.push([target, name, target[name]]);
            target[name] = create(target[name]);
        },
        clear() {
            for (const [target, name, original] of originals)
                target[name] = original;
        },
    };
    const {blank, release} = acquireLockBlank(shield, {injections, idleStatus: PresenceStatus.IDLE,
        shownState: State.SHOWN, watchFlags, now: () => monitor._now});
    const show = (params = {fadeToBlack: true, animateFade: true}) => shield._lockScreenShown(params);
    const watch = () => [...monitor.watches.values()][0];
    return {blank, calls, release, login, monitor, originals, shield, show, watch, short: shield._shortLightbox};
}

for (const animateFade of [true, false]) {
    const {calls, monitor, shield, show, watch} = fixture();
    monitor.inhibited = true;
    monitor.advance(20000);
    show({fadeToBlack: true, animateFade});
    assert(calls.join() === 'hide pointer,lock-screen-shown' && shield._lockScreenState === State.SHOWN,
        'manual lock keeps the stock pointer, state and signal sequence');
    assert(!shield.active && !shield._shortLightbox.visible && watch()?.ms === 15000,
        'manual lock arms a 15 s idle watch even when the lock appearance does not animate');
    assert(watch().flags === watchFlags, 'use START_NOW and UNINHIBITABLE');
    monitor.advance(14999);
    assert(!shield._shortLightbox.visible, 'pre-lock idle time does not shorten the wait');
    monitor.input();
    monitor.advance(14999);
    assert(!shield._shortLightbox.visible, 'input restarts the idle interval');
    monitor.advance(1);
    assert(!watch() && calls.at(-1).join() === 'fade,300' && !shield.active && shield._shortLightbox.visible,
        'the watch fires once and hands off to the stock 300 ms fade');
    shield.finishFade();
    assert(shield.active, 'stock activates the shield when the short lightbox finishes');
}

for (const property of ['active', 'visible']) {
    const {monitor, shield, short, show, watch} = fixture();
    show();
    const old = watch();
    monitor.advance(15000);
    assert(!watch() && short.visible && !short.active, 'only track the fade after the watch fires');
    monitor.input();
    short.notify(property, false);
    const retry = watch();
    assert(monitor.watches.size === 1 && retry?.ms === 15000 && retry.flags === watchFlags,
        `notify::${property} while locked and inactive starts a fresh wait with the same flags`);
    short.lightOff();
    assert(monitor.watches.size === 1 && watch() === retry, 'lightOff does not replace the retry');
    old.callback();
    monitor.advance(14999);
    assert(watch() === retry && !short.visible, 'the retry keeps the full delay');
    monitor.advance(1);
    assert(!watch() && short.visible && !shield.active, 'the retry starts the stock fade');
}

for (const state of ['active', 'deactivating', 'unlocked', 'disabled']) {
    const {blank, release, monitor, shield, short, show, watch} = fixture();
    show();
    monitor.advance(15000);
    if (state === 'active') {
        shield.finishFade();
        assert(!blank._fading, 'activation ends fade tracking');
    } else if (state === 'deactivating') {
        blank.cancel();
    } else if (state === 'unlocked') {
        shield._isLocked = false;
    } else {
        release();
    }
    short.lightOff();
    assert(!watch(), `cancel after ${state} does not restart the wait`);
    if (state === 'disabled')
        assert(short.handlers.size === 0, 'disable disconnects the lightbox handlers');
}

for (const [path, greeter, longVisible, fadeToBlack] of [
    ['greeter', true, false, true], ['idle lock', false, true, true], ['unlock failure', false, false, false],
]) {
    const {calls, shield, show, watch} = fixture();
    shield._isGreeter = greeter;
    shield._longLightbox.visible = longVisible;
    const params = {fadeToBlack, animateFade: true};
    show(params);
    assert(!watch() && calls[0][0] === 'stock shown' && calls[0][1] === params,
        `${path} passes the original flags to stock without starting a watch`);
}

{
    const {blank, calls, show, watch} = fixture();
    show();
    const old = watch();
    show();
    const current = watch();
    old.callback();
    assert(current && current !== old && watch() === current, 'a new lock replaces the old watch');
    blank.cancel();
    current.callback();
    assert(!watch() && calls.every(call => !Array.isArray(call)), 'unlock cancellation prevents a late fade');
    show();
    const canceled = watch();
    show({fadeToBlack: false, animateFade: true});
    canceled.callback();
    assert(!watch() && calls.at(-1)[0] === 'stock shown', 'a new stock path also cancels the watch');
}

{
    const {calls, shield, show, watch} = fixture();
    show();
    shield._onStatusChanged(PresenceStatus.AVAILABLE);
    assert(watch() && calls.at(-1).join() === 'stock status,0,1', 'non-idle status leaves the watch armed');
    const old = watch();
    shield._onStatusChanged(PresenceStatus.IDLE);
    old.callback();
    assert(!watch() && calls.at(-1).join() === 'stock status,3,0' && !shield.active,
        'session idle cancels the watch before handing the fade to stock');
}

{
    const {calls, login, shield, show, watch} = fixture();
    show();
    assert(login.emit('prepare-for-sleep', false) === 'prepare-for-sleep' && watch(),
        'resuming leaves the pending watch and stock handler in place');
    const old = watch();
    login.sleep();
    old.callback();
    assert(!watch() && shield.active && calls.at(-2).join() === 'fade,0' &&
        calls.at(-1).join() === 'stock sleep,true,true', 'suspend fades immediately before the bound stock handler');
}

{
    const {calls, login, shield, show, watch} = fixture();
    login.sleep();
    show();
    assert(!watch() && shield.active && calls.at(-1).join() === 'fade,0',
        'a lock shown during suspend takes the immediate fade');
}

{
    const {release, calls, login, originals, shield, show, watch} = fixture();
    const retainedShown = shield._lockScreenShown.bind(shield);
    const retainedEmit = login.emit.bind(login);
    show();
    const old = watch();
    release();
    old.callback();
    assert(!watch() && shield.active && calls.at(-1).join() === 'fade,0',
        'disabling while waiting completes the fade immediately');
    assert(originals.every(([target, name, original]) => target[name] === original), 'disable restores stock methods');
    retainedShown({fadeToBlack: true, animateFade: true});
    retainedEmit('prepare-for-sleep', true);
    assert(!watch() && calls.at(-2)[0] === 'stock shown' && calls.at(-1)[0] === 'stock sleep',
        'retained overrides pass through to stock after disable');
}

{
    const {blank, calls, release, login, monitor, shield, show, watch} = fixture();
    const second = acquireLockBlank(shield);
    assert(blank === second.blank, 'saver and lock screen share one shield patch');
    release();
    let delay = 5000, covered = false, sleep = false;
    blank.setSaver({
        blocksBlank: () => covered,
        statusChanged: status => status === PresenceStatus.IDLE,
        lockDelay: () => delay,
        start: () => {
            covered = true;
            return true;
        },
        sleep: preparing => { sleep = preparing; },
    });
    show();
    monitor.advance(1000);
    delay = 2000;
    blank.refresh();
    assert(watch().ms === 1000, 'a delay edit counts the current lock and idle time');
    shield._onStatusChanged(PresenceStatus.IDLE);
    assert(watch() && calls.at(-1) === 'lock-screen-shown', 'saver swallows stock idle');
    monitor.input();
    monitor.advance(1000);
    assert(!covered && watch().ms === 1000, 'activity after a delay edit restores the full idle interval');
    monitor.advance(1000);
    assert(covered && !watch() && !shield.active, 'lock timer starts saver without stock blank');
    show();
    assert(!watch() && !shield.active, 'locking under cover leaves shield inactive');
    login.emit('prepare-for-sleep', true);
    assert(sleep && calls.at(-1)[0] === 'stock sleep', 'saver sees sleep before stock');
    blank.setSaver(null);
    blank.refresh();
    assert(watch().ms === 15000, 'removing saver restores the manual-lock wait');
    second.release({finish: false});
    assert(!watch() && !shield.active, 'last saver release leaves the stock lock usable');
}

{
    const {blank, calls, release, shield, show, watch, originals} = fixture();
    const bridge = acquireLockBlank(shield);
    show();
    blank.setBridgedSaver({blocksBlank: () => true, statusChanged: status => status === PresenceStatus.IDLE});
    release();
    blank.setSaver(null);
    blank.refresh();
    show();
    shield._onStatusChanged(PresenceStatus.IDLE);
    assert(!watch() && !shield.active && calls.at(-1) === 'lock-screen-shown',
        'the bridge cancels the watch and keeps the idle hook after the lock screen releases');
    blank.setBridgedSaver(null);
    bridge.release({finish: false});
    assert(!watch() && !shield.active &&
        originals.every(([target, name, original]) => target[name] === original),
        'a last bridge release leaves the lock usable and restores stock methods');
}

{
    // The unlock slide: stock has dropped the grab and turned the lightboxes off, but is still locked.
    const {blank, calls, monitor, shield, short, show, watch} = fixture();
    show();
    shield._grab = null;
    const before = calls.length;
    blank.fade(300);
    blank.force();
    show({fadeToBlack: false, animateFade: false});
    monitor.advance(15000);
    assert(!watch() && !short.visible && calls.slice(before).every(call => call[0] !== 'fade'),
        'nothing blanks the screen during the unlock slide');
    short.notify('visible', true);
    shield._completeDeactivate();
    assert(!shield.locked && !short.visible && !short.active, 'a lightbox left on by anyone is off once unlocked');
}

{
    const {blank, monitor, shield, show, watch} = fixture();
    let started = false;
    blank.setSaver({blocksBlank: () => false, lockDelay: () => 1000, start: () => (started = true)});
    show();
    assert(watch().ms === 1000, 'the saver waits on the lock screen');
    shield._grab = null;
    monitor.advance(1000);
    assert(!started && !watch() && !shield._shortLightbox.visible, 'the saver does not start during the unlock slide');
}

for (const finish of [true, false]) {
    const {release, shield, short, show} = fixture();
    show();
    shield._grab = null;
    short.notify('visible', true);
    release({finish});
    assert(!short.visible, 'turning off during the unlock slide leaves no lightbox on');
}

print('Lock blank: idle flags, stock fade, re-arming, bypasses and teardown PASS');
