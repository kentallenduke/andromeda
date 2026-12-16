import {setOffscreenRedirect} from '../lib/offscreenRedirect.js';
import Gio from 'gi://Gio';

const DAY = 24 * 60 * 60 * 1000;
const TTL = 3 * DAY;
const {EXPIRED, DISMISSED, REPLACED, SOURCE_CLOSED} = {
    EXPIRED: 1, DISMISSED: 2, REPLACED: 3, SOURCE_CLOSED: 4,
};
const Urgency = {LOW: 0, NORMAL: 1, CRITICAL: 3};
const State = {HIDDEN: 0, SHOWING: 1, SHOWN: 2, HIDING: 3};
let checks = 0;
let failures = 0;
function check(label, passed) {
    if (!passed) {
        printerr(`FAIL: ${label}`);
        failures++;
        return;
    }
    checks++;
    print(`PASS: ${label}`);
}

function loadFeature(path, symbols) {
    const file = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent().resolve_relative_path(path);
    const js = new TextDecoder().decode(file.load_contents(null)[1]);
    return new Function(...Object.keys(symbols), js.replace(/^import .*;\n/gm, '').replace('export class', 'return class'))(
        ...Object.values(symbols));
}

class Signals {
    signals = new Map();
    connect(name, callback, owner) {
        const id = Symbol(name);
        this.signals.set(id, {name, callback, owner});
        return id;
    }

    connectObject(...args) {
        const owner = args.pop();
        for (let i = 0; i < args.length; i += 2)
            this.connect(args[i], args[i + 1], owner);
    }

    disconnectObject(owner) {
        for (const [id, handler] of this.signals) {
            if (handler.owner === owner)
                this.signals.delete(id);
        }
    }

    emit(name, ...args) {
        for (const [id, handler] of [...this.signals]) {
            if (handler.name === name && this.signals.has(id))
                handler.callback(this, ...args);
        }
    }
}

class Injections {
    originals = [];
    overrideMethod(object, name, wrap) {
        this.originals.push([object, name, object[name]]);
        object[name] = wrap(object[name]);
    }

    clear() {
        for (const [object, name, original] of this.originals)
            object[name] = original;
    }
}

const logic = await import('../lib/notificationRetention.js');

function fixture() {
    let now = 5 * DAY;
    let monotonic = 0;
    let nextId = 0;
    let expiryReads = 0;
    const watches = new Map();
    const timers = new Map();
    const bus = {
        watch_name(name, _flags, _appeared, vanished) {
            watches.set(++nextId, {name, vanished});
            return nextId;
        },
        unwatch_name(id) {
            if (!watches.delete(id))
                throw new Error('Unknown watch');
        },
    };
    const exit = name => {
        for (const [id, watch] of [...watches]) {
            if (watch.name === name && watches.has(id))
                watch.vanished(bus, name);
        }
    };
    const login = new Signals();
    const makeMenu = () => Object.assign(new Signals(), {
        isOpen: false,
        setOpen(open) {
            this.isOpen = open;
            this.emit('open-state-changed', open);
        },
    });
    const menu = makeMenu();
    const stockMenu = makeMenu();
    const app = {activations: 0, activate() { this.activations++; }, get_id: () => 'org.example.App.desktop',
        get_name: () => 'Fixture', get_icon: () => 'fixture-icon'};
    const apps = new Map([[app.get_id(), app]]);
    const appSystem = Object.assign(new Signals(), {lookup_app: id => apps.get(id) ?? null});
    const replaceApp = current => {
        if (current)
            apps.set(app.get_id(), current);
        else
            apps.delete(app.get_id());
        appSystem.emit('installed-changed');
    };

    class Notification extends Signals {
        constructor(source, props = {}) {
            super();
            Object.assign(this, {source, urgency: Urgency.NORMAL, resident: false, isTransient: false,
                acknowledged: false, actions: [], reason: null, defaultInvoked: 0}, props);
            this.touch(props.time ?? now);
        }

        touch(time = now) {
            this.datetime = {to_unix_usec: () => time * 1000};
            this.emit('notify::datetime');
        }

        clearActions() {
            for (const action of this.actions)
                this.emit('action-removed', action);
            this.actions = [];
        }

        activate() {
            this.emit('activated');
            if (!this.resident && !this.reason)
                this.destroy();
        }

        destroy(reason = DISMISSED) {
            if (this.reason)
                throw new Error('Double destroy');
            this.emit('destroy', reason);
            this.reason = reason;
            this.signals.clear();
        }
    }

    class Source extends Signals {
        notifications = [];
        countUpdated() { this.emit('notify::count'); }

        _onNotificationDestroy(notification) {
            const index = this.notifications.indexOf(notification);
            if (index < 0)
                throw new Error('Notification was already removed previously');
            this.notifications.splice(index, 1);
            this.emit('notification-removed', notification);
            this.countUpdated();
            if (!this._inDestruction && this.notifications.length === 0)
                this.destroy();
        }

        addNotification(notification) {
            if (this.notifications.includes(notification))
                return;
            while (this.notifications.length >= 10)
                this.notifications[0].destroy(EXPIRED);
            notification.connect('destroy', this._onNotificationDestroy.bind(this));
            notification.connect('notify::acknowledged', () => {
                this.countUpdated();
                if (!notification.acknowledged)
                    this.emit('notification-request-banner', notification);
            });
            this.notifications.push(notification);
            this.emit('notification-added', notification);
            this.emit('notification-request-banner', notification);
            this.countUpdated();
        }

        destroy(reason) {
            this._inDestruction = true;
            while (this.notifications.length)
                this.notifications[0].destroy(reason);
            this.emit('destroy');
        }
    }

    class GtkNotificationDaemonAppSource extends Source {
        _notifications = {};
        _notificationPending = false;
        addNotification(notification) {
            this._notificationPending = true;
            this._notifications[notification.id]?.destroy(REPLACED);
            notification.connect('destroy', () => { delete this._notifications[notification.id]; });
            this._notifications[notification.id] = notification;
            super.addNotification(notification);
            this._notificationPending = false;
        }

        destroy(reason) {
            if (!this._notificationPending)
                super.destroy(reason);
        }
    }

    class FdoNotificationDaemonSource extends Source {
        constructor(sender, app) {
            super();
            this.app = app;
            this._nameWatcherId = sender ? bus.watch_name(sender, 0, null, this._onNameVanished.bind(this)) : 0;
        }

        _onNameVanished() {
            if (this.app)
                this.destroy();
        }

        openApp() { this.app?.activate(); }

        get title() { return this.app.get_name(); }
        get icon() { return this.app.get_icon(); }
        notify(property) { this.emit(`notify::${property}`); }

        open() {
            this.openApp();
            for (const notification of [...this.notifications]) {
                if (!notification.resident)
                    notification.destroy();
            }
        }

        destroy(reason) {
            if (this._nameWatcherId) {
                bus.unwatch_name(this._nameWatcherId);
                this._nameWatcherId = 0;
            }
            super.destroy(reason);
        }
    }

    class Daemon {
        _notifications = new Map();
        _sourcesForApp = new Map();
        _sourceForPidAndName = new Map();
        _nextNotificationId = 1;

        NotifyAsync(params, invocation) {
            const [, replacesId, , title, , actions, hints] = params;
            for (const hint in hints)
                hints[hint] = hints[hint].deepUnpack();

            let id = replacesId;
            let notification = this._notifications.get(id);
            if (!notification) {
                const app = hints['desktop-entry'];
                const sources = app ? this._sourcesForApp : this._sourceForPidAndName;
                let source = sources.get(app);
                if (!source) {
                    source = new FdoNotificationDaemonSource(hints['x-shell-sender'], app);
                    sources.set(app, source);
                    source.connect('destroy', () => sources.delete(app));
                    tray.add(source);
                }
                id = this._nextNotificationId++;
                notification = new Notification(source, {id});
                this._notifications.set(id, notification);
                notification.connect('destroy', () => {
                    this._notifications.delete(id);
                    notification.disconnectObject(this);
                });
            }
            const {source} = notification;
            notification.title = title;
            notification.clearActions();
            notification.disconnectObject(this);
            notification.actions = actions.filter(action => action !== 'default');
            notification.connectObject('activated', () => {
                if (actions.includes('default'))
                    notification.defaultInvoked++;
                else
                    source.open();
            }, this);
            notification.resident = !!hints.resident;
            notification.isTransient = !!hints.transient;
            notification.touch();
            source.addNotification(notification);
            invocation.return_value(id);
        }

        CloseNotification(id) {
            this._notifications.get(id)?.destroy(SOURCE_CLOSED);
        }
    }

    class Tray extends Signals {
        sources = new Set();
        _notificationRemoved = false;
        add(source) {
            this.sources.add(source);
            source.connect('destroy', () => this.sources.delete(source));
        }

        getSources() { return [...this.sources]; }

        _hideNotificationCompleted() {
            const notification = this._notification;
            this._notification = null;
            if (!this._notificationRemoved && notification.isTransient)
                notification.destroy(EXPIRED);
            this._pointerInNotification = false;
            this._notificationRemoved = false;
            this._banner = null;
        }

        beginHide() {
            return () => {
                this._notificationState = State.HIDDEN;
                this._hideNotificationCompleted();
            };
        }
    }

    const tray = new Tray();
    const daemon = new Daemon();
    const gtk = {_sources: {}};
    const main = {messageTray: tray, notificationDaemon: {_fdoNotificationDaemon: daemon, _gtkNotificationDaemon: gtk},
        panel: {statusArea: {dateMenu: {menu: stockMenu}}}};
    const features = new Map([['notifications', {_panel: {menu}}]]);
    const GLib = {
        get_real_time: () => now * 1000, MAXUINT32: 2 ** 32 - 1, PRIORITY_DEFAULT: 0, SOURCE_REMOVE: false,
        timeout_add(_priority, delay, callback) {
            if (timers.size)
                throw new Error('Only one expiry source is allowed');
            timers.set(++nextId, {at: monotonic + delay, callback});
            return nextId;
        },
        source_remove(id) {
            if (!timers.delete(id))
                throw new Error('Unknown expiry source');
        },
    };
    const advance = delay => {
        const end = monotonic + delay;
        for (const [id, timer] of timers) {
            if (timer.at > end)
                break;
            now += timer.at - monotonic;
            monotonic = timer.at;
            timers.delete(id);
            if (timer.callback() !== GLib.SOURCE_REMOVE)
                throw new Error('Repeating expiry source');
        }
        now += end - monotonic;
        monotonic = end;
    };
    const Feature = loadFeature('features/notificationRetention.js', {
        ...logic, GLib, Gio: {DBus: {session: bus}, BusNameWatcherFlags: {NONE: 0}},
        notificationExpiry(...args) {
            expiryReads++;
            return logic.notificationExpiry(...args);
        },
        Main: main, MessageTray: {Source, Urgency, NotificationDestroyedReason: {EXPIRED, DISMISSED, REPLACED, SOURCE_CLOSED}},
        LoginManager: {getLoginManager: () => login}, FdoNotificationDaemonSource, GtkNotificationDaemonAppSource,
        InjectionManager: Injections, Shell: {AppSystem: {get_default: () => appSystem}},
    });
    const retention = new Feature({_features: features});
    const stock = [Source.prototype.addNotification, Tray.prototype._hideNotificationCompleted,
        Daemon.prototype.NotifyAsync, FdoNotificationDaemonSource.prototype._onNameVanished,
        FdoNotificationDaemonSource.prototype.open, GtkNotificationDaemonAppSource.prototype.addNotification];
    const post = (sender, {id = 0, resident = false, transient = false, owner = appSystem.lookup_app(app.get_id()),
        actions = ['default', 'Reply']} = {}) => {
        const variant = value => ({deepUnpack: () => value});
        let posted;
        daemon.NotifyAsync(['Fixture', id, '', 'Message', 'Body', actions,
            {'x-shell-sender': variant(sender), 'desktop-entry': variant(owner), resident: variant(resident),
                transient: variant(transient)}, -1], {return_value: value => { posted = value; }});
        return daemon._notifications.get(posted);
    };
    const add = (source, props) => {
        const note = new Notification(source, props);
        source.addNotification(note);
        return note;
    };
    const local = () => {
        const source = new Source();
        tray.add(source);
        return source;
    };
    return {retention, add, local, post, tray, menu, stockMenu, login, app, exit, daemon, features, gtk, GtkNotificationDaemonAppSource,
        replaceApp, appSystem, watches, timers, advance, sourcePrototype: Source.prototype, get now() { return now; },
        get expiryReads() { return expiryReads; },
        sleep: delay => { now += delay; },
        get nextExpiry() { return [...timers.values()][0]?.at - monotonic; },
        methodsRestored: () => [Source.prototype.addNotification, Tray.prototype._hideNotificationCompleted,
            Daemon.prototype.NotifyAsync, FdoNotificationDaemonSource.prototype._onNameVanished,
            FdoNotificationDaemonSource.prototype.open, GtkNotificationDaemonAppSource.prototype.addNotification]
            .every((method, i) => method === stock[i])};
}

{
    const f = fixture();
    f.retention.enable();
    const clicked = f.post(':1.1', {actions: []});
    const other = f.post(':1.1');
    clicked.activate();
    check('clicking a live card without actions opens its app and clears only that card',
        f.app.activations === 1 && clicked.reason === DISMISSED && clicked.source === other.source &&
        !other.reason && f.daemon._notifications.has(other.id));
    f.retention.disable();
}

{
    const f = fixture();
    f.retention.enable();
    const appCard = f.post(':1.1');
    const appLessCard = f.post(':1.2', {owner: null, actions: []});
    f.exit(':1.1');
    f.exit(':1.2');
    f.retention.disable();
    check('disable clears a kept app card and preserves a kept notify-send card',
        appCard.reason === DISMISSED && !appLessCard.reason && f.daemon._notifications.has(appLessCard.id));
}

{
    const f = fixture();
    f.retention.enable();
    const source = f.local();
    const critical = f.add(source, {urgency: Urgency.CRITICAL});
    const resident = f.add(source, {resident: true});
    const ordinary = Array.from({length: 48}, () => f.add(source));
    source.addNotification(ordinary[0]);
    check('re-adding a listed notification at the limit leaves all 50 in place', source.notifications.length === 50 &&
        !ordinary[0].reason);
    const newest = f.add(source);
    check('number 51 expires the oldest ordinary card and leaves CRITICAL and resident cards',
        source.notifications.length === 50 && source.notifications.at(-1) === newest && ordinary[0].reason === EXPIRED &&
        !ordinary[1].reason && !critical.reason && !resident.reason);
    const protectedSource = f.local();
    for (let i = 0; i < 51; i++)
        f.add(protectedSource, {resident: i % 2 === 0, urgency: Urgency.CRITICAL});
    check('a source can exceed 50 when it has no evictable card', protectedSource.notifications.length === 51);
    const phone = f.local();
    phone._appId = 'org.gnome.Andromeda.Phone';
    for (let i = 0; i < 51; i++)
        f.add(phone);
    check('Phone Link has no per-source cap', phone.notifications.length === 51);
    const gtk = new f.GtkNotificationDaemonAppSource();
    f.tray.add(gtk);
    for (let id = 0; id < 51; id++)
        f.add(gtk, {id, resident: true});
    const extra = f.add(gtk, {id: 51});
    const replaced = gtk.notifications[0];
    f.add(gtk, {id: 0, resident: true});
    check('a GTK same-ID replacement above the limit removes only its previous card',
        replaced.reason === REPLACED && !extra.reason && gtk.notifications.length === 52);
    f.retention.disable();
}

{
    const f = fixture();
    const beforeEnable = f.post(':1.0', {owner: {get_id: () => 'org.example.Old.desktop'}});
    f.retention.enable();
    f.exit(':1.0');
    check('a source constructed before enable still calls its bound stock watcher', beforeEnable.reason === DISMISSED);

    const old = f.post(':1.1', {transient: true});
    const resident = f.post(':1.1', {resident: true});
    const updating = f.post(':1.1');
    const other = f.post(':1.2', {actions: []});
    f.advance(1);
    check('two senders in one group have one watch each', f.watches.size === 2 && old.source === other.source);
    const datetime = old.datetime;
    check('same-ID FDO update moves its watch and keeps the same card', f.post(':1.2', {id: updating.id}) === updating &&
        f.watches.size === 2);
    f.exit(':1.1');
    check('only the exiting sender loses its buttons and resident card', !old.reason && !old.actions.length &&
        old.datetime === datetime && resident.reason && updating.actions.length === 1 && !other.reason && f.watches.size === 1);
    old.activate();
    check('kept card raises its app, drops its old default action and clears only itself',
        f.app.activations === 1 && old.reason === DISMISSED && old.isTransient && !old.defaultInvoked && !other.reason);
    f.daemon.CloseNotification(updating.id);
    check('an app can still withdraw its own card', updating.reason === SOURCE_CLOSED && f.watches.size === 1);
    f.daemon.CloseNotification(other.id);
    check('clearing the last notification releases its watch', !f.watches.size);

    const kept = f.post(':1.3');
    f.exit(':1.3');
    const next = f.post(':1.4');
    check('an app that starts again joins its retained group', kept.source === next.source);
    f.post(':1.4', {id: kept.id});
    check('updating a kept ID restores buttons and shares the new sender watch', kept.actions.length === 1 &&
        f.watches.size === 1);
    kept.activate();
    check('a restored default action fires without opening the app', kept.reason === DISMISSED &&
        kept.defaultInvoked === 1 && f.app.activations === 1);
    next.destroy();
    const noApp = f.post(':1.5', {owner: null});
    f.exit(':1.5');
    noApp.activate();
    check('a kept notify-send card with no app simply clears', noApp.reason === DISMISSED && f.app.activations === 1);

    const moved = f.post(':1.6');
    f.post(':1.7', {id: moved.id});
    check('updating the last card from one sender immediately un-watches that sender',
        f.watches.size === 1 && [...f.watches.values()][0].name === ':1.7');
    f.exit(':1.6');
    check('a replaced sender exiting cannot change the updated card', moved.actions.length === 1 && !moved.reason);
    f.retention.disable();
    f.exit(':1.7');
    check('a live app source regains a stock watch on disable', moved.reason === DISMISSED && !f.watches.size);
}

{
    const f = fixture();
    f.retention.enable();
    const kept = f.post(':1.1');
    f.exit(':1.1');
    const {source} = kept;
    const sources = f.daemon._sourcesForApp;
    f.replaceApp(null);
    check('an uninstalled app keeps its original source and card',
        sources.size === 1 && sources.get(f.app) === source && source.app === f.app && !kept.reason);

    const replacement = {...f.app, get_name: () => 'Updated fixture', get_icon: () => 'updated-fixture-icon'};
    let title, icon;
    source.connect('notify::title', () => { title = source.title; });
    source.connect('notify::icon', () => { icon = source.icon; });
    f.replaceApp(replacement);
    const next = f.post(':1.2');
    check('the next notification joins the kept source after its Shell.App is replaced',
        next.source === source && sources.size === 1 && sources.get(replacement) === source);
    check('a replacement refreshes the source title and icon',
        title === replacement.get_name() && icon === replacement.get_icon());
    kept.activate();
    check('clicking a kept card activates the replacement Shell.App',
        replacement.activations === 1 && f.app.activations === 0 && kept.reason === DISMISSED && !next.reason);
    source.destroy();
    check('destroying the migrated source empties the app source map', sources.size === 0);
    f.retention.disable();
}

{
    const f = fixture();
    const live = f.post(':1.1');
    const {source} = live;
    const sources = f.daemon._sourcesForApp;
    const replacement = {...f.app};
    f.replaceApp(replacement);
    f.retention.enable();
    check('enable migrates an existing source to the current Shell.App',
        source.app === replacement && sources.size === 1 && sources.get(replacement) === source);
    f.retention.disable();
    check('disable disconnects installed-changed and leaves the migrated live source in the map',
        !f.appSystem.signals.size && sources.get(replacement) === source && !live.reason);
    source.destroy();
    check('destroying a migrated source after disable removes the replacement key',
        sources.size === 0 && live.reason === DISMISSED);
}

{
    const f = fixture();
    f.retention.enable();
    const cards = Array.from({length: 50}, () => f.post(':1.1'));
    const [first, second] = cards;
    f.post(':1.2', {id: second.id});
    check('a freedesktop same-ID update at 50 keeps the oldest and the full group',
        first.source.notifications.length === 50 && !first.reason && !second.reason);
    const newCard = f.post(':1.2');
    check('adding a freedesktop card after an update expires only the oldest',
        first.reason === EXPIRED && !second.reason && newCard.source.notifications.length === 50);
    f.retention.disable();
    f.exit(':1.1');
}

{
    const f = fixture();
    const gtk = new f.GtkNotificationDaemonAppSource();
    gtk._appId = 'org.example.Saved';
    f.gtk._sources[gtk._appId] = gtk;
    const saved = f.add(gtk, {id: 'saved', time: f.now - TTL + 10, actions: ['dbus']});
    f.retention.enable();
    const source = f.local();
    const first = f.add(source, {time: f.now - TTL + 20});
    const second = f.add(source, {time: f.now - TTL + 30});
    check('existing GTK datetime and actions are adopted, with one timer at the earliest expiry',
        saved.actions.length === 1 && f.nextExpiry === 10);
    f.advance(9);
    check('no expiry before the wall-clock deadline', !saved.reason && !first.reason);
    f.advance(1);
    check('expiry uses EXPIRED and re-arms for the next card', saved.reason === EXPIRED && f.nextExpiry === 10);
    first.touch();
    check('a later content update keeps the armed deadline', f.nextExpiry === 10);
    second.destroy();
    check('destroying a card keeps the armed deadline', f.nextExpiry === 10);
    f.advance(10);
    check('an early timer re-arms for the remaining updated card', !first.reason && f.nextExpiry === TTL - 10);
    f.menu.setOpen(true);
    f.sleep(TTL + DAY);
    f.login.emit('prepare-for-sleep', true);
    check('suspend does not change the timer', f.nextExpiry === TTL - 10);
    f.login.emit('prepare-for-sleep', false);
    check('resume with the list open defers expiry without polling', !first.reason && !f.timers.size);
    f.menu.setOpen(false);
    f.advance(1);
    check('closing the notification list expires an overdue card immediately', first.reason === EXPIRED && !f.timers.size);
    const due = f.add(f.local(), {time: f.now - TTL + 3});
    f.menu.setOpen(true);
    f.advance(3);
    check('a timer firing while the list is open defers expiry', !due.reason && !f.timers.size);
    f.features.delete('notifications');
    f.menu.setOpen(false);
    f.advance(1);
    check('a missing list is treated as closed after locking or turning it off', due.reason === EXPIRED);
    const phone = f.local();
    phone._appId = 'org.gnome.Andromeda.Phone';
    const phoneCard = f.add(phone, {time: f.now - TTL + 3});
    f.sleep(5);
    f.login.emit('prepare-for-sleep', false);
    f.advance(1);
    check('resume counts time asleep and expires Phone Link with EXPIRED', phoneCard.reason === EXPIRED && !f.timers.size);
    const edited = f.add(f.local(), {time: f.now - TTL + 1});
    edited._updateDatetimeId = 1;
    f.advance(1);
    check('a due timer waits for a content update to settle its timestamp', !edited.reason && !f.timers.size);
    delete edited._updateDatetimeId;
    edited.touch();
    check('the new timestamp re-arms the timer for another three days', f.nextExpiry === TTL);
    edited.destroy();
    const undated = f.add(f.local());
    undated.datetime = null;
    undated.emit('notify::datetime');
    check('a saved card without a datetime gets three days from when it was found', f.nextExpiry === TTL);
    f.retention.disable();
}

{
    const f = fixture();
    const overdue = f.add(f.local(), {time: f.now - TTL - 1});
    const first = f.add(f.local(), {time: f.now - TTL + 40});
    f.retention.enable();
    check('enable expires overdue cards and finds the next deadline in one pass',
        overdue.reason === EXPIRED && f.nextExpiry === 40 && f.expiryReads === 2);
    const [armed] = f.timers.keys();
    const later = f.add(f.local(), {time: f.now - TTL + 50});
    check('a later add reads one expiry and keeps the armed timer', f.timers.has(armed) && f.expiryReads === 3);
    later.touch(f.now - TTL + 30);
    check('an earlier datetime reads one expiry and re-arms', f.nextExpiry === 30 && f.expiryReads === 4);
    f.add(f.local(), {time: f.now - TTL + 20});
    check('an earlier add reads one expiry and re-arms', f.nextExpiry === 20 && f.expiryReads === 5);
    f.advance(20);
    check('the timer reads each expiry once and arms for the earliest survivor', !first.reason &&
        f.nextExpiry === 10 && f.expiryReads === 8);
    f.sleep(15);
    f.login.emit('prepare-for-sleep', false);
    check('resume expires overdue cards and reads each expiry once', later.reason === EXPIRED &&
        f.nextExpiry === 5 && f.expiryReads === 10);
    f.retention.disable();
}

{
    const f = fixture();
    f.retention.enable();
    const source = f.local();
    source._appId = 'org.gnome.Andromeda.Phone';
    const cards = Array.from({length: 500}, () => f.add(source));
    check(`adding 500 cards reads ${f.expiryReads} expiries (expected 500)`, f.expiryReads === 500);
    const reads = f.expiryReads;
    for (const card of cards)
        card.destroy();
    check(`clearing 500 cards reads ${f.expiryReads - reads} expiries (expected 0)`, f.expiryReads === reads);
    f.advance(TTL);
    check('an early timer after Clear all leaves no timer', !f.timers.size);
    f.retention.disable();
}

{
    const f = fixture();
    f.features.delete('notifications');
    f.retention.enable();
    const due = f.add(f.local(), {time: f.now - TTL + 1});
    const later = f.add(f.local(), {time: f.now - TTL + 10});
    f.stockMenu.setOpen(true);
    f.advance(1);
    check('the stock date menu defers expiry while open', !due.reason && !f.timers.size);
    f.features.set('notifications', {_panel: {menu: f.menu}});
    const reads = f.expiryReads;
    f.stockMenu.setOpen(false);
    check('closing the stock list after switching lists runs one pass', due.reason === EXPIRED &&
        f.nextExpiry === 9 && !later.reason && f.expiryReads - reads === 2);
    f.retention.disable();
}

{
    const f = fixture();
    f.retention.enable();
    const own = f.post(':1.1');
    const other = f.post(':1.2', {owner: {get_id: () => 'org.example.Other.desktop'}});
    const gtk = new f.GtkNotificationDaemonAppSource();
    gtk._appId = 'org.example.App';
    const gtkCard = f.add(gtk, {id: 'test'});
    f.retention.removeApp(f.app.get_id());
    check('uninstall removes both GTK and freedesktop notifications for that app only',
        own.reason === SOURCE_CLOSED && gtkCard.reason === SOURCE_CLOSED && !other.reason);
    other.destroy();
    const dead = f.post(':1.3');
    const live = f.post(':1.4');
    const lateWatch = [...f.watches.values()].find(watch => watch.name === ':1.4').vanished;
    const retainedCallback = dead.source._onNameVanished.bind(dead.source);
    f.exit(':1.3');
    check('stock watch of the first sender no longer owns the mixed source', dead.source === live.source && !dead.reason);
    f.menu.setOpen(true);
    const overdue = f.add(f.local(), {time: f.now - TTL});
    f.advance(1);
    f.retention.disable();
    check('disable with an open list clears dead senders, preserves live cards and restores the stock methods',
        dead.reason === DISMISSED && !live.reason && !overdue.reason && f.methodsRestored());
    check('disable releases all owned signals, timer and watches',
        !f.menu.signals.size && !f.login.signals.size && !f.timers.size &&
        overdue.signals.size === 2 && [...live.signals.values()].every(handler => !handler.owner ||
            handler.owner === f.daemon) &&
        f.watches.size === 1 && [...f.watches.values()][0].name === ':1.4');
    lateWatch();
    check('a late sender callback has no effect once its watch is removed', !live.reason && live.actions.length === 1);
    retainedCallback();
    check('a retained callback falls back to stock after disable', live.reason === DISMISSED && !f.watches.size);
}

{
    const f = fixture();
    const {tray} = f;
    f.retention.enable();
    const appCard = f.post(':1.1', {transient: true});
    const shellCard = f.add(f.local(), {isTransient: true});
    const pendingHide = note => {
        Object.assign(tray, {_notification: note, _notificationState: State.HIDING, _banner: {}});
        return tray.beginHide();
    };
    pendingHide(appCard)();
    check('an app transient survives an ordinary banner hide and keeps its hint', !appCard.reason && appCard.isTransient);
    const complete = pendingHide(appCard);
    const Banner = loadFeature('features/notificationBanner.js', {MessageTray: {State, Urgency}, isDisposed: () => false, setOffscreenRedirect,
        global: {stage: new Signals()}});
    const bin = Object.assign(new Signals(), {set_offscreen_redirect() {}, set_scale() {}, set_pivot_point() {}});
    const banner = Object.assign(Object.create(Banner.prototype), {
        _tray: tray, _bin: bin, _cursorTracker: new Signals(), _translation: [0, 0], _pivot: [0, 0],
        _screenSharing: {disable() {}}, _clearHeldBanners() {}, _stopTimer() {}, _stopMotion() {},
        _motion: {opacity: 0, complete},
    });
    banner._injections = new Injections();
    banner._injections.overrideMethod(Object.getPrototypeOf(tray), '_hideNotification', () => () => {});
    banner.disable();
    check('banner disable finishes the pending hide through retention on the prototype',
        !appCard.reason && appCard.isTransient && !tray._notificationRemoved && tray._notificationState === State.HIDDEN);
    tray._notification = appCard;
    tray._notificationState = State.SHOWN;
    f.features.delete('notifications');
    pendingHide(appCard)();
    check('locking with a transient app banner up keeps its card even without the notifications feature', !appCard.reason);
    pendingHide(shellCard)();
    check('Shell transient notices still expire when their banner hides', shellCard.reason === EXPIRED);
    tray._notificationRemoved = true;
    Object.defineProperty(appCard, 'source', {get() { throw new Error('Read removed notification source'); }});
    pendingHide(appCard)();
    check('a removed notification is left alone and the removal flag resets', !tray._notificationRemoved);
    Object.defineProperty(appCard, 'source', {value: f.daemon._sourcesForApp.get(f.app)});
    f.retention.disable();
}

{
    const f = fixture();
    f.retention.enable();
    const prototype = f.sourcePrototype;
    const oldWrapper = prototype.addNotification;
    const traySource = f.local();
    const gtkSource = new f.GtkNotificationDaemonAppSource();
    f.gtk._sources.saved = gtkSource;
    const notificationsInjections = new Injections();
    for (const source of [traySource, gtkSource])
        notificationsInjections.overrideMethod(source, 'addNotification', original => original.bind(source));
    notificationsInjections.clear();
    prototype.addNotification = function (...args) { return oldWrapper.apply(this, args); };
    f.retention.disable();
    prototype.addNotification = oldWrapper;

    const fill = source => Array.from({length: 11}, (_, id) => f.add(source, {id}));
    const disabledSource = f.local();
    const [firstDisabled] = fill(disabledSource);
    check('a late-restored wrapper uses the stock limit while retention is disabled',
        firstDisabled.reason === EXPIRED && disabledSource.notifications.length === 10 && !f.timers.size);

    f.retention.enable();
    const activeSource = f.local();
    const [firstActive] = fill(activeSource);
    check('re-enabling installs a working wrapper over the late-restored one',
        !firstActive.reason && activeSource.notifications.length === 11);
    for (const [source, name] of [[traySource, 'tray'], [gtkSource, 'GTK daemon']]) {
        const [first] = fill(source);
        check(`re-enabling restores the retention limit on an existing ${name} source`,
            !Object.hasOwn(source, 'addNotification') && !first.reason && source.notifications.length === 11);
    }
    const staleSource = f.local();
    staleSource.addNotification = oldWrapper;
    const [firstStale] = fill(staleSource);
    check('the old wrapper still uses the stock limit after retention is re-enabled',
        firstStale.reason === EXPIRED && staleSource.notifications.length === 10);
    f.retention.disable();
}

if (failures)
    throw new Error(`${failures} notification retention checks failed`);
print(`${checks} notification retention checks passed`);
