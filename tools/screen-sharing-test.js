import {getOffscreenRedirect, setOffscreenRedirect} from '../lib/offscreenRedirect.js';
import Gio from 'gi://Gio';

import {ScreenSharing} from '../lib/screenSharing.js';
import {isUserSession} from '../lib/sessionMode.js';

const State = {HIDDEN: 0, SHOWING: 1, SHOWN: 2, HIDING: 3};
const Urgency = {LOW: 0, NORMAL: 1, CRITICAL: 3};

function check(label, condition) {
    if (!condition)
        throw new Error(label);
    print(`PASS: ${label}`);
}

class Signals {
    constructor() {
        this.handlers = new Set();
    }

    connectObject(...args) {
        const owner = args.pop();
        for (let i = 0; i < args.length; i += 2)
            this.handlers.add({signal: args[i], callback: args[i + 1], owner});
    }

    disconnectObject(owner) {
        for (const handler of this.handlers) {
            if (handler.owner === owner)
                this.handlers.delete(handler);
        }
    }

    emit(signal, ...args) {
        for (const handler of this.handlers) {
            if (handler.signal === signal)
                handler.callback(this, ...args);
        }
    }
}

class Handle extends Signals {
    constructor(recording = false) {
        super();
        this.is_recording = recording;
    }

    stop() { this.emit('stopped'); }
}

class Notification extends Signals {
    constructor(params) {
        super();
        Object.assign(this, {acknowledged: false, urgency: Urgency.NORMAL, forFeedback: false}, params);
    }

    read() {
        this.acknowledged = true;
        this.emit('notify::acknowledged');
    }

    destroy() { this.emit('destroy'); }
}

class Bin extends Signals {
    get_pivot_point() { return [0.5, 0.5]; }
    get_offscreen_redirect() { return 0; }
    set_offscreen_redirect() {}
    set_scale() {}
    set_pivot_point() {}
    remove_transition() {}
    ease({duration, onStopped}) {
        this.lastDuration = duration;
        onStopped();
    }
}

class Injections {
    constructor() { this.originals = new Map(); }

    overrideMethod(prototype, name, wrap) {
        this.prototype = prototype;
        this.originals.set(name, prototype[name]);
        prototype[name] = wrap(prototype[name]);
    }

    clear() {
        for (const [name, original] of this.originals)
            this.prototype[name] = original;
    }
}

const file = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent()
    .resolve_relative_path('features/notificationBanner.js');
const js = new TextDecoder().decode(file.load_contents(null)[1]);
const loadBanner = new Function('Clutter', 'GObject', 'St', 'MessageTray', 'InjectionManager',
    'isDisposed', 'NotificationBannerTimer', 'global', 'Main', 'ScreenSharing', 'isUserSession', 'getOffscreenRedirect', 'setOffscreenRedirect',
    js.replace(/^import .*;\n/gm, '').replace('export class', 'return class'));

function fixture({shares = [], recordings = []} = {}) {
    class Tray extends Signals {
        constructor() {
            super();
            this._notificationQueue = [];
            this._notificationState = State.HIDDEN;
            this._notification = null;
            this._bannerBin = new Bin();
            this.expired = [];
            this.shown = [];
        }

        get queueCount() { return this._notificationQueue.length; }
        _resetNotificationLeftTimeout() {}
        _updateNotificationTimeout() {}

        _onNotificationRequestBanner(_source, notification) {
            if (notification.acknowledged || notification.urgency === Urgency.LOW ||
                (!notification.source.policy.showBanners && notification.urgency !== Urgency.CRITICAL))
                return;
            const full = this.queueCount + (this._notification ? 1 : 0) >= 3;
            if (!this._notificationQueue.includes(notification) && (!full || notification.urgency === Urgency.CRITICAL)) {
                this._notificationQueue.push(notification);
                this.emit('queue-changed');
            }
            this._updateState();
        }

        _updateState() {
            if (this._updatingState)
                return;
            this._updatingState = true;
            if (this._notificationState === State.HIDDEN && this.queueCount) {
                const notification = this._notification = this._notificationQueue.shift();
                this.emit('queue-changed');
                this._notificationState = State.SHOWN;
                notification.read();
                this.shown.push(notification);
            } else if (this._notificationExpired && this._notificationState === State.SHOWN) {
                this._hideNotification(true);
            }
            this._updatingState = false;
            this._notificationExpired = false;
        }

        _expireNotification() {
            this.expired.push(this._notification);
            this._notificationExpired = true;
            this._updateState();
        }

        _hideNotification() {
            this._notificationState = State.HIDING;
            this._bannerBin.ease({onStopped: () => {
                const notification = this._notification;
                this._notification = null;
                this._notificationState = State.HIDDEN;
                if (notification.isTransient)
                    notification.destroy();
                this._updateState();
            }});
        }
    }

    const tray = new Tray();
    // Stock binds the request handler before the extension can patch the tray.
    const request = tray._onNotificationRequestBanner.bind(tray);
    const source = (showBanners = true) => ({
        policy: {showBanners},
        notifications: new Set(),
        addNotification(notification) {
            this.notifications.add(notification);
            notification.connectObject('destroy', () => this.notifications.delete(notification), this);
            request(this, notification);
        },
    });
    const system = source();
    const app = source();
    const controller = new Signals();
    const cursorTracker = new Signals();
    const global = {stage: new Signals(), backend: {
        get_cursor_tracker: () => cursorTracker,
        get_remote_access_controller: () => controller,
    }};
    const Main = {sessionMode: {currentMode: 'user'}, panel: {statusArea: {
        screenSharing: {_handles: new Set(shares)},
        quickSettings: {_remoteAccess: {_handles: new Set(recordings)}},
    }}};
    const Banner = loadBanner({OffscreenRedirect: {AUTOMATIC_FOR_OPACITY: 1}, AnimationMode: {LINEAR: 1}},
        {signal_handler_find: () => 0}, {Settings: {get: () => ({enable_animations: true})},
            ReducedMotion: {REDUCE: 1}, ThemeContext: {get_for_stage: () => ({scale_factor: 1})}},
        {State, Urgency, Notification, getSystemSource: () => system}, Injections, () => false,
        class { stop() {} }, global, Main, ScreenSharing, isUserSession, getOffscreenRedirect, setOffscreenRedirect);
    const banner = new Banner(tray);
    banner.enable();
    return {
        app, banner, controller, sessionMode: Main.sessionMode, system, tray,
        start(recording) {
            const handle = new Handle(recording);
            controller.emit('new-handle', handle);
            return handle;
        },
        post(params = {}) {
            const notification = new Notification({source: app, ...params});
            notification.source.addNotification(notification);
            return notification;
        },
    };
}

{
    const f = fixture();
    const first = f.post();
    const share = f.start();
    const held = f.post();
    check('sharing expires a visible banner immediately and keeps the original in the tray',
        f.tray.expired[0] === first && f.tray._notificationState === State.HIDDEN &&
        f.tray._bannerBin.lastDuration === 0 && f.app.notifications.has(first));
    check('a newly held notification is unread, out of the banner queue, and in the tray',
        !held.acknowledged && f.tray.queueCount === 0 && f.app.notifications.has(held));
    const critical = f.post({urgency: Urgency.CRITICAL});
    const feedback = f.post({forFeedback: true});
    f.tray._expireNotification();
    check('critical and feedback notifications still show while sharing',
        f.tray.shown[1] === critical && f.tray.shown[2] === feedback);
    f.tray._expireNotification();
    share.stop();
    const summary = f.tray.shown[3];
    check('release shows one normal transient summary, with no replay of held banners',
        f.tray.shown.length === 4 && summary.source === f.system && summary.isTransient &&
        summary.urgency === Urgency.NORMAL && summary.title === '1 notification arrived while you were sharing' &&
        !held.acknowledged && held.handlers.size === 1 && share.handlers.size === 0);
    f.banner.disable();
}

{
    const f = fixture();
    const share = f.start();
    let held;
    const observer = {};
    f.tray.connectObject('queue-changed', () => {
        if (f.tray._updatingState) {
            f.tray.disconnectObject(observer);
            held = f.post();
        }
    }, observer);
    const critical = Array.from({length: 3}, () => f.post({urgency: Urgency.CRITICAL}));
    check('an arrival during a stock update is held without interrupting the critical banner',
        !!held && !held.acknowledged && !f.tray._notificationQueue.includes(held) && f.tray.shown[0] === critical[0]);
    share.stop();
    check('the summary waits when critical banners fill the queue', f.system.notifications.size === 0);
    for (const notification of critical) {
        if (f.tray._notification !== notification)
            throw new Error('Critical banners were reordered');
        f.tray._expireNotification();
    }
    check('the summary shows after the queued critical banners',
        f.tray.shown.length === 4 && f.tray.shown[3].title === '1 notification arrived while you were sharing');
    f.banner.disable();
}

{
    const share = new Handle();
    const recording = new Handle(true);
    const f = fixture({shares: [share], recordings: [recording]});
    f.controller.emit('new-handle', recording);
    const dismissed = f.post();
    const read = f.post();
    const held = [f.post(), f.post()];
    dismissed.destroy();
    read.read();
    share.stop();
    check('existing handles overlap, and ending the share leaves the recording holding banners',
        f.tray.shown.length === 0 && f.banner._screenSharing.active && recording.handlers.size === 1);
    recording.stop();
    recording.stop();
    check('the last handle releases once, excluding dismissed and read notifications',
        f.tray.shown.length === 1 && f.tray.shown[0].title === '2 notifications arrived while you were sharing' &&
        dismissed.handlers.size === 1 && read.handlers.size === 1 && held.every(n => n.handlers.size === 1));
    f.banner.disable();
}

for (const [count, title] of [[1, '1 notification arrived while you were recording'],
    [2, '2 notifications arrived while you were recording']]) {
    const recording = new Handle(true);
    const f = fixture({recordings: [recording]});
    for (let i = 0; i < count; i++)
        f.post();
    recording.stop();
    check(`recording-only summary uses the expected wording for ${count}`, f.tray.shown[0].title === title);
    f.banner.disable();
}

{
    const f = fixture();
    let queueChanges = 0;
    f.tray.connectObject('queue-changed', () => queueChanges++, f);
    const share = f.start();
    f.app.policy.showBanners = false;
    f.post();
    f.app.policy.showBanners = true;
    f.post({urgency: Urgency.LOW});
    f.post();
    share.stop();
    check('stock-silenced arrivals are excluded and removing a held banner updates the queue',
        f.tray.shown[0].title === '1 notification arrived while you were sharing' && queueChanges === 4);
    f.banner.disable();
}

for (const blocked of ['Do Not Disturb', 'the lock screen']) {
    const f = fixture();
    const share = f.start();
    f.post();
    if (blocked === 'Do Not Disturb')
        f.system.policy.showBanners = false;
    else
        f.sessionMode.currentMode = 'unlock-dialog';
    share.stop();
    check(`${blocked} suppresses the summary`, f.tray.shown.length === 0 && f.system.notifications.size === 0);
    f.banner.disable();
}

{
    const f = fixture();
    const share = f.start();
    const held = f.post();
    f.banner.disable();
    share.stop();
    const after = f.post();
    check('disabling while holding disconnects all handlers and restores stock without a summary or replay',
        share.handlers.size === 0 && f.controller.handlers.size === 0 && held.handlers.size === 1 &&
        !held.acknowledged && f.tray.shown.length === 1 && f.tray.shown[0] === after);
}
