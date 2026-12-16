import {getOffscreenRedirect, setOffscreenRedirect} from '../lib/offscreenRedirect.js';
import Gio from 'gi://Gio';
import {BANNER_DECAY, NotificationBannerTimer, notificationBannerBudget} from '../lib/notificationBannerTimer.js';
import {ScreenSharing} from '../lib/screenSharing.js';

const normal = 1;
const high = 2;
const critical = 3;
let failures = 0;

function check(label, condition) {
    if (!condition)
        failures++;
    print(`${condition ? 'PASS' : 'FAIL'}: ${label}`);
}

function fixture() {
    let now = 0;
    let nextId = 0;
    let expired = null;
    const pending = new Map();
    const clock = {
        now: () => now,
        add: (delay, callback) => {
            if (pending.size)
                throw new Error('More than one timer source');
            pending.set(++nextId, {at: now + delay, callback});
            return nextId;
        },
        remove: id => pending.delete(id),
    };
    return {
        clock,
        timer: new NotificationBannerTimer(() => { expired = now; }, clock),
        get expired() { return expired; },
        get pending() { return pending.size; },
        advance(to) {
            const entry = pending.entries().next().value;
            if (entry && entry[1].at <= to) {
                const [id, {at, callback}] = entry;
                now = at;
                pending.delete(id);
                callback();
            }
            now = to;
        },
    };
}

// Run the stock adapter with the same constructor-bound callback lifetimes
// as Shell, without loading St or starting a compositor.
{
    class Actor {
        constructor() {
            this.signals = new Map();
        }

        connectObject(signal, callback, owner) {
            this.signals.set(signal, {callback, owner});
        }

        disconnectObject(owner) {
            for (const [signal, handler] of this.signals) {
                if (handler.owner === owner)
                    this.signals.delete(signal);
            }
        }

        emit(signal, ...args) { return this.signals.get(signal)?.callback(this, ...args); }
        queue_relayout() {}
        get_pivot_point() { return this.pivot; }
        set_pivot_point(x, y) { this.pivot = [x, y]; }
        get_offscreen_redirect() { return this.redirect; }
        set_offscreen_redirect(value) { this.redirect = value; }
        set_hover(hover) {
            this.hover = hover;
            this.emit('notify::hover');
        }

        get_transformed_extents() { return {origin: {x: 300, y: 50}, size: {width: 250, height: 100}}; }
        set_scale(x, y) { this.scale = [x, y]; }
        remove_transition() {}
        get_transition() { return null; }
        ease(params) { this.motion = params; }
    }
    class Injections {
        constructor() { this.originals = []; }
        overrideMethod(object, name, wrap) {
            this.originals.push([object, name, object[name]]);
            object[name] = wrap(object[name]);
        }

        clear() {
            for (const [object, name, original] of this.originals)
                object[name] = original;
        }
    }
    const State = {HIDDEN: 0, SHOWING: 1, SHOWN: 2, HIDING: 3};
    class Tray extends Actor {
        _resetNotificationLeftTimeout() {}
        _updateNotificationTimeout(timeout) { this._notificationTimeoutId = timeout; }
        _notificationTimeout() { this.stockTimeouts++; }
        _onIdleMonitorBecameActive() {
            this._userActiveWhileNotificationShown = true;
            this._updateNotificationTimeout(2000);
            this._updateState();
        }
        _expireNotification() {
            this._notificationExpired = true;
            this._updateState();
        }
        _updateState() {
            this.expired = this._notificationExpired || (this._userActiveWhileNotificationShown &&
                this._notificationState === State.SHOWN && this._notificationTimeoutId === 0 &&
                this._notification.urgency !== critical && !this._pointerInNotification);
            if (this.expired || this._notificationRemoved)
                this._hideNotification(!this._notificationRemoved);
            this._notificationExpired = false;
        }
        _updateShowingNotification() {
            this._notificationState = State.SHOWING;
            this._bannerBin.ease({opacity: 255});
            this._bannerBin.ease({y: 0, onComplete: () => {
                this._notificationState = State.SHOWN;
                this._showNotificationCompleted();
                this._updateState();
            }});
        }
        _showNotificationCompleted() {
            if (this._notification.urgency !== critical)
                this._updateNotificationTimeout(4000);
        }
        _hideNotification() {
            this._notificationState = State.HIDING;
            this._bannerBin.ease({opacity: 0});
            this._bannerBin.ease({y: -500, onStopped: () => {
                this._notificationState = State.HIDDEN;
                this._hideNotificationCompleted();
            }});
        }
        _hideNotificationCompleted() {
            const notification = this._notification;
            this._notification = null;
            if (!this._notificationRemoved && notification.isTransient)
                notification.destroy();
            this._notificationRemoved = false;
            this._banner.emit('destroy');
            this._banner = null;
        }
    }
    const stage = new Actor();
    stage.get_key_focus = () => stage.focus ?? null;
    class Entry {}
    class Text {
        get_parent() { return this.parent; }
    }
    const time = fixture();
    class Timer extends NotificationBannerTimer {
        constructor(expire) { super(expire, time.clock); }
    }
    const EventType = {MOTION: 1};
    const EVENT_PROPAGATE = false;
    let pointer = {x: 400, y: 100};
    const cursorTracker = Object.assign(new Actor(), {get_pointer: () => [pointer, 0]});
    const global = {
        stage,
        backend: {get_cursor_tracker: () => cursorTracker, get_remote_access_controller: () => null},
        get_pointer: () => [Math.trunc(pointer.x), Math.trunc(pointer.y), 0],
    };
    let hoverBlocked = false;
    const file = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent()
        .resolve_relative_path('features/notificationBanner.js');
    const js = new TextDecoder().decode(file.load_contents(null)[1]);
    const Banner = new Function('Clutter', 'GObject', 'St', 'MessageTray', 'InjectionManager',
        'isDisposed', 'NotificationBannerTimer', 'notificationBannerBudget', 'global',
        'Main', 'ScreenSharing', 'BANNER_DECAY', 'getOffscreenRedirect', 'setOffscreenRedirect',
        js.replace(/^import .*;\n/gm, '').replace('export class', 'return class'))(
        {Text, EventType, EVENT_PROPAGATE, OffscreenRedirect: {AUTOMATIC_FOR_OPACITY: 1}, AnimationMode: {LINEAR: 1}},
        {signal_handler_find: () => 7, signal_handler_block: () => { hoverBlocked = true; },
            signal_handler_unblock: () => { hoverBlocked = false; }},
        {Entry, ThemeContext: {get_for_stage: () => ({scale_factor: 2})},
            Settings: {get: () => ({enable_animations: true})}, ReducedMotion: {REDUCE: 1}},
        {State, Urgency: {CRITICAL: critical}}, Injections, actor => !actor || actor.disposed,
        Timer, notificationBannerBudget, global, {panel: {statusArea: {}}}, ScreenSharing,
        BANNER_DECAY, getOffscreenRedirect, setOffscreenRedirect);
    const tray = new Tray();
    const bin = Object.assign(new Actor(), {pivot: [0.5, 0.5], redirect: 0, translation_x: 0, translation_y: 0,
        hover: false, mapped: true, track_hover: true, allocation: {x1: 300}});
    const notification = Object.assign(new Actor(), {urgency: normal});
    const reply = Object.assign(new Text(), {parent: new Entry()});
    const banner = Object.assign(new Actor(), {notification, contains: actor => actor === reply});
    Object.assign(tray, {_bannerBin: bin, _banner: banner, _notification: notification, _notificationQueue: [],
        _notificationState: State.SHOWN, _userActiveWhileNotificationShown: true, stockTimeouts: 0});
    const stockUpdate = tray._updateState.bind(tray);
    const behavior = new Banner(tray);
    const move = (x, y) => {
        pointer = {x, y};
        return bin.emit('captured-event', {type: () => EventType.MOTION, get_coords: () => [x, y]});
    };
    behavior.enable();
    const retainedTimeout = tray._notificationTimeout.bind(tray);
    bin.hover = true;
    bin.emit('notify::hover');
    check('a banner under a resting pointer keeps its timer running', behavior._timer._source > 0);
    tray._updateShowingNotification();
    bin.motion.onStopped();
    check('an on-screen update keeps the resting hover waiver', behavior._timer._source > 0);
    bin.mapped = false;
    bin.hover = false;
    bin.emit('notify::hover');
    check('unmapping under a resting pointer keeps the timer running', behavior._timer._source > 0);
    bin.mapped = true;
    bin.hover = true;
    bin.emit('notify::hover');
    check('remapping under the same pointer keeps the timer running', behavior._timer._source > 0);
    bin.mapped = false;
    bin.hover = false;
    pointer = {x: 403, y: 100};
    bin.emit('notify::hover');
    pointer = {x: 400, y: 100};
    bin.mapped = true;
    bin.hover = true;
    bin.emit('notify::hover');
    check('unmapped hover loss away from rest preserves the waiver on remap', behavior._timer._source > 0);
    check('motion at the resting position propagates and keeps the timer running',
        move(400, 100) === EVENT_PROPAGATE && behavior._timer._source > 0);
    check('motion half a pixel from rest propagates and keeps the timer running',
        move(399.5, 100) === EVENT_PROPAGATE && behavior._timer._source > 0);
    bin.hover = false;
    bin.emit('notify::hover');
    bin.hover = true;
    bin.emit('notify::hover');
    check('hover returning within half a pixel of rest keeps the timer running', behavior._timer._source > 0);
    const propagated = move(403, 100);
    stockUpdate();
    check('motion 3 pixels from rest propagates and pauses decay while the stock hover handler stays blocked',
        propagated === EVENT_PROPAGATE && hoverBlocked && !behavior._timer._source && !tray.expired);
    move(400, 100);
    bin.mapped = false;
    bin.hover = false;
    bin.emit('notify::hover');
    bin.mapped = true;
    bin.hover = true;
    bin.emit('notify::hover');
    check('remapping at the original pointer position after motion still pauses decay', !behavior._timer._source);
    bin.hover = false;
    bin.emit('notify::hover');
    check('leaving after motion resumes decay', behavior._timer._source > 0);
    bin.hover = true;
    bin.emit('notify::hover');
    check('re-entering at the original pointer position pauses decay', !behavior._timer._source);
    pointer = {x: 430, y: 110};
    cursorTracker.emit('position-invalidated');
    check('motion inside the banner keeps decay paused', !behavior._timer._source);
    // A grab on a banner child can keep the bin from receiving LEAVE.
    pointer = {x: 650, y: 110};
    cursorTracker.emit('position-invalidated');
    check('leaving during a grab resumes decay even when the bin misses LEAVE',
        !bin.hover && behavior._timer._source > 0);
    pointer = {x: 430, y: 110};
    bin.set_hover(true);
    stage.focus = reply;
    stage.emit('notify::key-focus');
    bin.hover = false;
    bin.emit('notify::hover');
    check('leaving hover with reply focus keeps the timer paused', !behavior._timer._source);
    stage.focus = null;
    stage.emit('notify::key-focus');
    check('leaving reply focus resumes the timer', behavior._timer._source > 0);
    bin.hover = true;
    bin.emit('notify::hover');
    behavior.swipeReleased();
    check('pointer motion keeps the swipe spring-back waiver',
        behavior._timer._source > 0 && move(403, 100) === EVENT_PROPAGATE && behavior._timer._source > 0);
    bin.hover = false;
    bin.emit('notify::hover');
    bin.hover = true;
    bin.emit('notify::hover');
    check('leaving clears the swipe spring-back waiver on re-entry', !behavior._timer._source);
    behavior.disable();
    check('disable mid-pause restores stock hover, bin geometry and a stock timer',
        !hoverBlocked && !bin.signals.has('captured-event') && !cursorTracker.signals.has('position-invalidated') &&
        !behavior._timer.running && tray._notificationTimeoutId === 4000 &&
        bin.redirect === 0 && bin.translation_x === 0 && bin.translation_y === 0 &&
        bin.scale.join() === '1,1' && bin.pivot.join() === '0.5,0.5');
    retainedTimeout();
    check('retained timeout delegates to stock after disable', tray.stockTimeouts === 1);

    const showing = new Banner(tray);
    bin.hover = false;
    tray._notificationState = State.HIDDEN;
    pointer = {x: 400.8, y: 100};
    showing.enable();
    tray._updateShowingNotification();
    check('scale-2 show moves 64 stage pixels in 400 ms and starts timing right away',
        bin.translation_y === -64 && bin.motion.translation_y === 0 && bin.motion.opacity === 255 &&
        bin.motion.duration === 400 && showing._timer._source > 0);
    bin.hover = true;
    bin.emit('notify::hover');
    check('motion from 400.8 to 399.7 pauses decay',
        showing._timer._source > 0 && move(399.7, 100) === EVENT_PROPAGATE && !showing._timer._source);
    showing.disable();
    check('disable while showing finishes stock bookkeeping and restores visible geometry',
        tray._notificationState === State.SHOWN && bin.translation_y === 0 && bin.opacity === 255);

    const hiding = new Banner(tray);
    bin.hover = false;
    hiding.enable();
    tray._hideNotification(true);
    check('hide cancels the decay source and moves 64 stage pixels in 400 ms',
        !hiding._timer.running && bin.motion.translation_y === -64 && bin.motion.opacity === 0 && bin.motion.duration === 400);
    hiding.disable();
    check('disable while hiding finishes stock bookkeeping and restores hidden geometry',
        tray._notificationState === State.HIDDEN && bin.translation_y === 0 && bin.opacity === 0);

    const idleBanner = ({adopt = false, urgency = normal} = {}) => {
        const notice = Object.assign(new Actor(), {urgency});
        Object.assign(tray, {_notification: notice, _banner: Object.assign(new Actor(), {notification: notice}),
            _notificationState: adopt ? State.SHOWN : State.HIDDEN, _notificationRemoved: false,
            _userActiveWhileNotificationShown: false});
        const feature = new Banner(tray);
        const active = tray._onIdleMonitorBecameActive.bind(tray);
        feature.enable();
        if (!adopt) {
            tray._updateShowingNotification();
            bin.motion.onStopped();
        }
        return {feature, timer: feature._timer, active};
    };
    for (const adopt of [false, true]) {
        const {feature, timer, active} = idleBanner({adopt});
        const label = adopt ? 'adopted' : 'new';
        check(`idle ${label} banner starts with a source and a 5000 ms budget`,
            tray._userActiveWhileNotificationShown && timer._source > 0 && timer._budget === 5000);
        const post = timer._post;
        time.advance(post + 1500);
        if (adopt)
            active(); // Stock bound the watch before enable.
        else
            tray._onIdleMonitorBecameActive();
        check(`activity preserves the ${label} banner post time and budget`,
            timer._post === post && timer._budget === 5000);
        feature.disable();
    }
    {
        const {feature} = idleBanner();
        tray._updateNotificationTimeout(0);
        tray._updateState();
        check('busy clears the idle banner timer and stock expires it', tray._notificationState === State.HIDING);
        feature.disable();
    }
    {
        const {feature} = idleBanner();
        const post = time.clock.now();
        time.advance(post + 4999);
        check('idle banner is still shown at 4999 ms', tray._notificationState === State.SHOWN);
        time.advance(post + 5000);
        check('idle banner starts hiding at 5000 ms without input', tray._notificationState === State.HIDING);
        feature.disable();
    }
    {
        const {feature, timer} = idleBanner({urgency: critical});
        time.advance(time.clock.now() + 10000);
        check('CRITICAL remains shown without a timer', !timer.running && tray._notificationState === State.SHOWN);
        feature.disable();
    }

    bin.disposed = true;
    retainedTimeout();
    bin.disposed = false;
    tray.disposed = true;
    retainedTimeout();
    check('retained timeout guards disposed tray and bin', tray.stockTimeouts === 1);
}

{
    const f = fixture();
    f.timer.restart({paused: false, budget: BANNER_DECAY});
    f.advance(2000);
    f.timer.sync(true, BANNER_DECAY);
    f.advance(12000);
    check('hover cancels the source and preserves its remaining time', f.pending === 0 && f.expired === null);
    f.timer.sync(false, BANNER_DECAY);
    f.advance(14999);
    check('paused wall time does not consume the remaining budget', f.expired === null);
    f.advance(15000);
    check('expires after the remaining 3000 ms', f.expired === 15000);
}

{
    const f = fixture();
    f.timer.restart({paused: false, budget: BANNER_DECAY});
    f.advance(4900);
    f.timer.sync(true, BANNER_DECAY);
    f.advance(9000);
    f.timer.sync(false, BANNER_DECAY);
    f.advance(9499);
    check('resume applies a 500 ms minimum when only 100 ms remained', f.expired === null);
    f.advance(9500);
    check('resume minimum expires after 500 ms', f.expired === 9500);
}

{
    const f = fixture();
    f.timer.restart({paused: false, budget: BANNER_DECAY});
    f.advance(1000);
    f.timer.restart({paused: false, budget: BANNER_DECAY, minimum: true});
    f.advance(5999);
    check('an on-screen update restarts the full 5000 ms', f.expired === null);
    f.advance(6000);
    check('updated banner expires 5000 ms after the update', f.expired === 6000);
}

const budget = waiting => notificationBannerBudget(normal, waiting, critical);
check('no queue or a lower-urgency queue leaves the full decay',
    budget(undefined) === BANNER_DECAY && budget(0) === BANNER_DECAY);
for (const [waiting, deadline] of [[normal, 1000], [high, 500], [critical, 150]]) {
    const f = fixture();
    f.timer.restart({paused: false, budget: BANNER_DECAY});
    f.advance(150);
    f.timer.sync(false, budget(waiting));
    f.advance(deadline);
    check(`queue urgency ${waiting} expires from post at ${deadline} ms`, f.expired === deadline);
}

{
    const f = fixture();
    f.timer.restart({paused: false, budget: BANNER_DECAY});
    f.advance(2000);
    f.timer.restart({paused: true, budget: BANNER_DECAY, minimum: true});
    f.timer.sync(true, budget(critical));
    f.advance(4000);
    check('critical queue pressure remains paused during hover or reply focus', f.expired === null && f.pending === 0);
    f.timer.sync(false, budget(critical));
    f.advance(4499);
    check('an updated and resumed banner keeps the 500 ms minimum under queue pressure', f.expired === null);
    f.advance(4500);
    check('critical queue pressure takes effect after the minimum', f.expired === 4500);
}

{
    const f = fixture();
    f.timer.restart({paused: false, budget: BANNER_DECAY, minimum: true});
    f.advance(100);
    f.timer.sync(false, budget(critical));
    f.advance(499);
    check('the update itself establishes a 500 ms minimum under queue pressure', f.expired === null);
    f.advance(500);
    check('critical replacement runs when the update minimum ends', f.expired === 500);
}

{
    const f = fixture();
    f.timer.restart({paused: true, budget: BANNER_DECAY});
    f.advance(3000);
    f.timer.stop();
    f.timer.sync(false, BANNER_DECAY);
    f.advance(20000);
    check('disable during pause leaves no source and ignores later hover or focus changes',
        f.pending === 0 && f.expired === null && !f.timer.running);
}

if (failures)
    throw new Error(`${failures} banner checks failed`);
