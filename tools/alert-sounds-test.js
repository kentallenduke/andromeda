// No display, Shell, D-Bus or user settings writes: gjs -m tools/alert-sounds-test.js
import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import GLib from 'gi://GLib';

import {PHONE_APP_ID, alertSoundName, callNotificationDeviceId, dialogSound, notificationSound, powerBatteryNotification, systemNotificationSound} from '../lib/alertSounds.js';
import {DISABLED} from '../lib/soundTheme.js';
import {isUserSession} from '../lib/sessionMode.js';

let checks = 0;
function assert(value, message) {
    if (!value)
        throw new Error(message);
    checks++;
}

class AppSound {
    constructor(file = null, name = null) { this._soundFile = file; this._soundName = name; }
    play() { return 'stock sound'; }
}
const notification = (properties = {}) => ({source: {policy: {enableSound: true, showBanners: true}},
    sound: new AppSound(), urgency: 1, ...properties});
const options = {notificationSounds: true, eventSounds: true, showBanners: true, alreadySeen: false, now: 10000, lastSound: -Infinity};
const app = {get_id: () => 'mail.desktop', get_app_info: () => {
    throw new Error('notification sounds must not read desktop categories');
}};
assert(notificationSound(notification({source: {app, policy: {enableSound: true}}}), options) === 'message',
    'email apps use the generic notification sound');
for (const source of [{}, {_appId: 'gsd-housekeeping'}, {_appId: 'org.gnome.Settings'}, {app}]) {
    const item = notification({source: {...source, policy: {enableSound: true}}, urgency: 3});
    assert(notificationSound(item, options) === 'warning', 'system and app CRITICAL use the same warning');
}
for (const id of ['gnome-power-panel', 'org.gnome.SettingsDaemon.Power', 'gsd-power.desktop']) {
    for (const urgency of [1, 3]) {
        for (const icon of ['battery-low-symbolic', 'battery-caution-symbolic', 'battery-action-symbolic']) {
            const item = notification({source: {_appId: id, policy: {enableSound: true}}, urgency,
                gicon: {get_names: () => [icon]}});
            assert(powerBatteryNotification(item), `${id}/${icon}: identifies battery notification`);
            assert(notificationSound(item, options) === null, 'gsd-power owns battery playback');
        }
    }
    assert(notificationSound(notification({source: {_appId: id, policy: {enableSound: true}}, urgency: 3,
        gicon: {get_names: () => ['system-suspend-symbolic']}}), options) === 'warning', 'non-battery power alerts still sound');
}
for (const [urgency, kind] of [[0, null], [1, 'message'], [2, 'message'], [3, 'warning'], [4, null]]) {
    const item = notification({urgency});
    assert(notificationSound(item, options) === kind, `urgency ${urgency} maps to ${kind}`);
    assert(notificationSound(item, {...options, showBanners: false}) === (urgency === 3 ? 'warning' : null),
        `DND admits only CRITICAL (${urgency})`);
    assert(notificationSound(item, {...options, notificationSounds: false}) === null, 'notification switch silences every urgency');
    assert(notificationSound(item, {...options, eventSounds: false}) === null, 'event-sounds off silences every urgency');
    assert(notificationSound(item, {...options, alreadySeen: true}) === null, 'updates never sound, even CRITICAL');
}
for (const sound of [null, {}, new AppSound()]) {
    assert(notificationSound(notification({sound}), options) === 'message', 'missing or empty stock Sound gets the added sound');
}
for (const properties of [{acknowledged: true}, {sound: new AppSound('app.ogg')}, {sound: new AppSound(null, 'app-message')},
    {forFeedback: true}, {_andromedaClockRing: true},
    {_andromedaFocusPopup: true}, {source: {policy: {enableSound: false}}}]) {
    for (const urgency of [1, 3]) {
        assert(notificationSound(notification({...properties, urgency}), options) === null,
            `skip ${Object.keys(properties)[0]}, urgency ${urgency}`);
    }
}
for (const elapsed of [0, 1, 1499, 1499.999, 1500, 1501]) {
    assert(notificationSound(notification(), {...options, lastSound: options.now - elapsed}) ===
        (elapsed < 1500 ? null : 'message'), `rate limit boundary ${elapsed} ms`);
}
assert(notificationSound(notification({_andromedaPhoneDevice: 'phone'}), options) === 'message',
    'Phone Link notifications use the normal policy');
for (const phoneSource of [{_appId: 'org.gnome.Andromeda.Phone'}, {app: {get_id: () => 'org.gnome.Andromeda.Phone.desktop'}}]) {
    const source = {...phoneSource, policy: {enableSound: true}};
    for (const urgency of [1, 3]) {
        assert(notificationSound(notification({source, id: 'device|call', urgency}), options) === null,
            'only the ring loop sounds for incoming or ongoing calls');
    }
    for (const id of [undefined, 1, 'device|sms', 'device|call-history']) {
        assert(notificationSound(notification({source, id}), options) === 'message',
            'non-call phone notifications keep the normal sound');
    }
}
assert(notificationSound(notification({id: 'device|call'}), options) === 'message',
    'the call ID suffix is specific to the phone app');
for (const [style, kind] of [
    ['prompt-dialog', 'authentication'], ['andromeda-wifi-dialog', 'authentication'],
    ['mount-question-dialog', null], ['processes-dialog', null], ['end-session-dialog', null],
    ['error-dialog', null], ['dialog-error', null], ['run-dialog', null], ['andromeda-focus-popup', null],
    ['andromeda-note-dialog', null], ['extension-dialog', 'permission'], ['access-dialog', 'permission'],
]) {
    assert(dialogSound(name => name === style || name === 'andromeda-dialog') === kind,
        `${style} classification survives Andromeda decoration`);
}
const themed = available => (name, fallback) => available.includes(name) ? name : fallback;
for (const [kind, available, expected] of [
    ['message', [], 'message-new-instant'], ['message', ['message-new-instant'], 'message-new-instant'],
    ['window-attention', ['window-attention'], 'window-attention'], ['window-attention', [], 'message-new-instant'],
    ['system-information', ['dialog-information'], 'dialog-information'], ['system-information', [], 'message-new-instant'],
    ['system-error', ['dialog-error'], 'dialog-error'], ['system-error', [], 'dialog-warning'],
    ['authentication', ['dialog-warning-auth', 'dialog-warning'], 'dialog-warning-auth'],
    ['authentication', ['dialog-warning'], 'dialog-warning'], ['authentication', [], 'bell'],
    ['warning', ['dialog-error-critical', 'dialog-warning'], 'dialog-error-critical'],
    ['warning', ['dialog-warning'], 'dialog-warning'], ['warning', [], 'bell'],
    ['not-responding', ['dialog-error-serious', 'dialog-warning'], 'dialog-error-serious'],
    ['not-responding', ['dialog-warning'], 'dialog-warning'], ['not-responding', [], 'bell'],
    ['permission', ['window-question', 'dialog-question'], 'window-question'],
    ['permission', ['dialog-question', 'dialog-information'], 'dialog-question'], ['permission', [], 'dialog-information'],
    ['ring', ['phone-incoming-call'], 'phone-incoming-call'], ['ring', [], 'message-new-instant'],
    ['hangup', ['phone-hangup'], 'phone-hangup'], ['hangup', [], null],
    ['question', [], null], ['error', [], null], ['unknown', [], null],
]) {
    assert(alertSoundName(kind, themed(available)) === expected, `${kind}: themed name/fallback ${expected}`);
}

// Exercise the actual hooks with stock-shaped doubles, including retained bound
// callbacks after disable. No double accepts arbitrary actor signal names.
let settingsCreated = 0, resolved = 0, disposed = 0, originalRequests = 0;
const played = [];
const stockSoundCounts = [];
const settingsDefaults = {
    andromeda: {'notification-sounds-enabled': true, 'dialog-sounds-enabled': true},
    'org.gnome.desktop.sound': {'event-sounds': true},
    'org.gnome.desktop.notifications': {'show-banners': true},
};
class Settings {
    constructor({schema_id: schema}) {
        this.schema = schema;
        assert(schema in settingsDefaults, `known settings schema ${schema}`);
        this.values = {...settingsDefaults[schema]};
        this.handlers = new Map();
        if (schema === 'org.gnome.desktop.notifications')
            Settings.notificationSettings = this;
        if (schema !== 'andromeda') settingsCreated++;
    }
    get_boolean(key) {
        assert(key in this.values, `known settings key ${key}`);
        return this.values[key];
    }
    connectObject(...args) {
        const owner = args.pop(), handlers = this.handlers.get(owner) ?? [];
        for (let i = 0; i < args.length; i += 2) {
            assert(args[i].startsWith('changed::') && args[i].slice(9) in this.values, 'known settings signal');
            handlers.push([args[i], args[i + 1]]);
        }
        this.handlers.set(owner, handlers);
    }
    disconnectObject(owner) { this.handlers.delete(owner); }
    change(key, value) {
        this.values[key] = value;
        for (const handlers of this.handlers.values()) {
            for (const [signal, callback] of handlers)
                if (signal === `changed::${key}`) callback();
        }
    }
}
class Cancellable {
    cancel() { this.cancelled = true; }
    is_cancelled() { return !!this.cancelled; }
}
class Injections {
    constructor() { this.saved = []; }
    overrideMethod(target, name, create) {
        assert(typeof target[name] === 'function', `hook exists: ${name}`);
        const original = target[name];
        this.saved.push([target, name, original]);
        target[name] = create(original);
    }
    clear() {
        for (const [target, name, original] of this.saved.reverse())
            target[name] = original;
        this.saved = [];
    }
}
class Modal {
    constructor(styles = ['prompt-dialog']) {
        this.dialogLayout = {_dialog: {has_style_class_name: name => styles.includes(name)}};
        this.opened = false;
    }
    _fadeOpen() { this.opened = true; }
    open(grab = true) {
        if (this.opened)
            return true;
        if (!grab)
            return false;
        this._fadeOpen();
        return true;
    }
    close() { this.opened = false; }
}
class EndSession extends Modal {
    constructor() { super(['end-session-dialog', 'andromeda-end-session']); }
    _sync() { this.syncs = (this.syncs ?? 0) + 1; }
    tick() { this._sync(); }
}
class InhibitShortcuts {
    constructor() { this._dialog = new Modal([]); }
    vfunc_show() {
        // Permission may be checked before Shell opens the inner modal.
        return grab => this._dialog.open(grab);
    }
}
class Close {
    constructor() { this._dialog = null; }
    vfunc_show() {
        if (!this._dialog)
            this._dialog = {};
    }
}
class Action {
    constructor(callback) { this.callback = callback; }
    activate() { return this.callback(); }
}
const destroyed = {EXPIRED: 1, DISMISSED: 2, SOURCE_CLOSED: 3, REPLACED: 4};
class CallNotification {
    constructor(source, properties = {}) {
        Object.assign(this, notification({source, urgency: 3, id: 'device|call', ...properties}));
        this.handlers = new Map();
        this.actions = [];
    }
    addAction(callback) {
        const action = new Action(() => {
            const result = callback();
            if (!this.resident)
                this.destroy();
            return result;
        });
        this.actions.push(action);
        return action;
    }
    connectObject(signal, callback, owner) {
        assert(signal === 'destroy', `known notification signal ${signal}`);
        this.handlers.set(owner, callback);
    }
    disconnectObject(owner) { this.handlers.delete(owner); }
    destroy(reason = destroyed.DISMISSED) {
        this.source.notifications.splice(this.source.notifications.indexOf(this), 1);
        this.source.emit('notification-removed', this);
        if (!this.source.notifications.length)
            this.source.onEmpty?.();
        for (const callback of this.handlers.values())
            callback(this, reason);
    }
}
class ApplicationPolicy {
    handlers = new Map();

    constructor(preferences = {enableSound: true, showBanners: true}) {
        this.preferences = preferences;
    }
    get enableSound() {
        assert(!this.destroyed, 'reads sound from a live application policy');
        return this.preferences.enableSound;
    }
    get showBanners() {
        assert(!this.destroyed, 'reads banners from a live application policy');
        return this.preferences.showBanners && (this.masterSettings?.get_boolean('show-banners') ?? true);
    }
    connectObject(signal, callback, owner) {
        assert(signal === 'notify::show-banners', `known application policy signal ${signal}`);
        this.handlers.set(owner, callback);
    }
    disconnectObject(owner) { this.handlers.delete(owner); }
    changeBanners(value) {
        this.preferences.showBanners = value;
        this.notifyBanners();
    }
    notifyBanners() {
        for (const callback of this.handlers.values())
            callback(this, {name: 'show-banners'});
    }
    destroy() {
        assert(!this.destroyed && !this.handlers.size, 'disposes the application policy after disconnecting its handlers');
        this.destroyed = true;
    }
}
const phonePreferences = {enableSound: true, showBanners: true};
class NotificationApplicationPolicy extends ApplicationPolicy {
    constructor(appId) {
        assert(appId === 'org.gnome.Andromeda.Phone', 'constructs the stock policy with Phone Link’s bare app id');
        super(phonePreferences);
        this.masterSettings = Settings.notificationSettings;
    }
}
class Source {
    constructor(policy = {enableSound: true, showBanners: true}) {
        this.policy = policy;
        this._appId = 'org.example.App';
        this.notifications = [];
        this.handlers = new Map();
    }
    connectObject(...args) {
        const owner = args.pop();
        const handlers = this.handlers.get(owner) ?? [];
        for (let i = 0; i < args.length; i += 2) {
            assert(['notification-request-banner', 'notification-added', 'notification-removed', 'destroy'].includes(args[i]),
                `known source signal ${args[i]}`);
            handlers.push([args[i], args[i + 1]]);
        }
        this.handlers.set(owner, handlers);
    }
    disconnectObject(owner) { this.handlers.delete(owner); }
    emit(signal, ...args) {
        for (const handlers of [...this.handlers.values()]) {
            for (const [name, callback] of handlers) {
                if (signal === name)
                    callback(this, ...args);
            }
        }
    }
    addNotification(item) {
        if (this.notifications.includes(item))
            return;
        this.notifications.push(item);
        this.emit('notification-added', item);
        this.emit('notification-request-banner', item);
    }
}
class Tray {
    constructor() {
        this._sources = new Set();
        this._notification = null;
        this._notificationQueue = [];
        this.handlers = new Map();
    }
    getSources() { return [...this._sources]; }
    connectObject(signal, callback, owner) {
        assert(signal === 'source-added', `known tray signal ${signal}`);
        this.handlers.set(owner, callback);
    }
    disconnectObject(owner) { this.handlers.delete(owner); }
    _addSource(item) {
        this._sources.add(item);
        item.connectObject(
            'notification-request-banner', this._onNotificationRequestBanner.bind(this),
            'notification-removed', this._onNotificationRemoved.bind(this),
            'destroy', () => this._removeSource(item), this);
        for (const callback of this.handlers.values())
            callback(this, item);
    }
    _removeSource(item) {
        this._sources.delete(item);
        item.disconnectObject(this);
    }
    _onNotificationRemoved(_source, item) {
        this._notificationQueue = this._notificationQueue.filter(queued => queued !== item);
    }
    _onNotificationRequestBanner(_source, item) {
        originalRequests++;
        stockSoundCounts.push(played.length);
        // Shell 51's admission and queue rules, including acknowledgement at
        // display time. A busy banner never advances this queue on its own.
        if (item.acknowledged || item.urgency === 0 || (!item.source.policy.showBanners && item.urgency !== 3))
            return;
        if (this._notification === item) {
            this._updateShowingNotification();
        } else if (!this._notificationQueue.includes(item)) {
            const full = this._notificationQueue.length + (this._notification ? 1 : 0) >= 3;
            if (!full || item.urgency === 3) {
                this._notificationQueue.push(item);
                this._notificationQueue.sort((a, b) => b.urgency - a.urgency);
            }
        }
        this._updateState();
        return 'stock request';
    }
    _updateState() {
        if (!this._notification && this._notificationQueue.length) {
            this._notification = this._notificationQueue.shift();
            this._updateShowingNotification();
        }
    }
    _updateShowingNotification() {
        this._notification.acknowledged = true;
    }
}
class ScreenshotUI {
    screencastInProgress = false;
    handlers = new Map();

    connectObject(signal, callback, owner) {
        assert(signal === 'notify::screencast-in-progress', `known screenshot signal ${signal}`);
        this.handlers.set(owner, callback);
    }
    disconnectObject(owner) { this.handlers.delete(owner); }
    change(inProgress) {
        this.screencastInProgress = inProgress;
        for (const callback of this.handlers.values())
            callback(this);
    }
}
const tray = new Tray();
const existingSource = new Source();
tray._addSource(existingSource);
const old = notification({source: existingSource, acknowledged: true});
const oldUnshown = notification({source: existingSource});
existingSource.notifications.push(old, oldUnshown);
const otherOwner = {};
let added = 0;
existingSource.connectObject('notification-added', () => added++, otherOwner);
const phonePolicy = new ApplicationPolicy(phonePreferences);
const phoneSource = new Source(phonePolicy);
phoneSource._appId = PHONE_APP_ID;
tray._addSource(phoneSource);
const existingCall = new CallNotification(phoneSource, {acknowledged: true});
phoneSource.notifications.push(existingCall);
const screenshotUI = new ScreenshotUI();
const main = {messageTray: tray, screenshotUI, sessionMode: {currentMode: 'user'}};
const origWarn = console.warn;
const origInhibit = InhibitShortcuts.prototype.vfunc_show;
const originals = [tray._onNotificationRequestBanner, Modal.prototype._fadeOpen, Close.prototype.vfunc_show, Action.prototype.activate];
const originalDisplay = tray._updateShowingNotification;
const file = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent()
    .resolve_relative_path('features/alertSounds.js');
const source = new TextDecoder().decode(file.load_contents(null)[1])
    .replace(/^import[^;]+;\n/gmu, '').replace('export class AlertSoundsFeature', 'class AlertSoundsFeature');
let now = 10000;
let nextId = 0;
const timeouts = new Map(), subscriptions = new Map(), watches = new Map();
const bus = {
    signal_subscribe(sender, iface, member, path, arg, flags, callback) {
        assert(sender === 'org.gnome.Andromeda.Connect' && path === null && flags === Gio.DBusSignalFlags.NONE,
            'subscribes to signals on every Connect object path');
        const deviceInterface = 'org.gnome.Andromeda.Connect1.Device';
        assert((member === 'CallState' && iface === deviceInterface && arg === null) ||
            (member === 'PropertiesChanged' && iface === 'org.freedesktop.DBus.Properties' && arg === deviceInterface),
        'subscribes to CallState and PropertiesChanged on the Connect device interface');
        subscriptions.set(++nextId, {member, callback});
        return nextId;
    },
    signal_unsubscribe(id) {
        assert(subscriptions.delete(id), 'unsubscribes a Connect signal');
    },
};
const gio = {Settings, Cancellable, DBus: {session: bus}, DBusSignalFlags: Gio.DBusSignalFlags,
    BusType: Gio.BusType, BusNameWatcherFlags: Gio.BusNameWatcherFlags,
    bus_watch_name(type, name, flags, _appeared, vanished) {
        assert(type === Gio.BusType.SESSION && name === 'org.gnome.Andromeda.Connect' &&
            flags === Gio.BusNameWatcherFlags.NONE, 'watches the Connect name without activating it');
        watches.set(++nextId, vanished);
        return nextId;
    },
    bus_unwatch_name(id) {
        assert(watches.delete(id), 'unwatches the Connect name');
    },
};
const glib = {PRIORITY_DEFAULT: GLib.PRIORITY_DEFAULT, SOURCE_CONTINUE: GLib.SOURCE_CONTINUE, SOURCE_REMOVE: GLib.SOURCE_REMOVE,
    get_monotonic_time: () => now * 1000,
    timeout_add(priority, interval, callback) {
        assert(priority === GLib.PRIORITY_DEFAULT, 'call sounds use default timeout priority');
        timeouts.set(++nextId, {interval, due: now + interval, callback});
        return nextId;
    },
    source_remove(id) {
        assert(timeouts.delete(id), 'removes a pending timeout');
    },
};
function advanceTime(elapsed) {
    const end = now + elapsed;
    for (;;) {
        const [id, timer] = [...timeouts].sort(([, a], [, b]) => a.due - b.due)[0] ?? [];
        if (!timer || timer.due > end)
            break;
        now = timer.due;
        if (timer.callback() === GLib.SOURCE_REMOVE)
            timeouts.delete(id);
        else
            timer.due += timer.interval;
    }
    now = end;
}
function connectSignal(member) {
    return [...subscriptions.values()].find(signal => signal.member === member).callback;
}
function callState(state, device = 'device', callback = connectSignal('CallState')) {
    callback(bus, ':1.90', `/org/gnome/Andromeda/Connect/device/${device}`,
        'org.gnome.Andromeda.Connect1.Device', 'CallState', new GLib.Variant('(ss)', [state, 'Caller']));
}
function devicePropertiesChanged(changed, device = 'device', callback = connectSignal('PropertiesChanged')) {
    const properties = Object.fromEntries(Object.entries(changed).map(([key, value]) => [key, new GLib.Variant('b', value)]));
    callback(bus, ':1.90', `/org/gnome/Andromeda/Connect/device/${device}`,
        'org.freedesktop.DBus.Properties', 'PropertiesChanged',
        new GLib.Variant('(sa{sv}as)', ['org.gnome.Andromeda.Connect1.Device', properties, []]));
}
const disabledSounds = new Set();
const missingSounds = new Set();
const shellSystemSource = new Source();
shellSystemSource.icon = new Gio.ThemedIcon({name: 'cog-wheel-symbolic'});
let systemLookups = 0;
const getSystemSource = () => { systemLookups++; return shellSystemSource; };
tray._addSource(shellSystemSource);
const Feature = new Function('isUserSession', 'Gio', 'GLib', 'Main', 'MessageTray', 'ModalDialog', 'CloseDialog', 'InjectionManager',
    'notificationSound', 'dialogSound', 'alertSoundName', 'callNotificationDeviceId', 'themeSound', 'disposeSoundTheme', 'global',
    'themeSoundPath', 'DISABLED', 'InhibitShortcutsDialog', 'PHONE_APP_ID',
    `${source}; return AlertSoundsFeature;`)(
    isUserSession, gio, glib, main, {Sound: AppSound, Action, Source, getSystemSource, NotificationApplicationPolicy,
        NotificationDestroyedReason: destroyed}, {ModalDialog: Modal}, Close, Injections,
    notificationSound, dialogSound, alertSoundName, callNotificationDeviceId,
    (name, fallback) => { resolved++; return missingSounds.has(name) ? fallback : name; }, () => disposed++,
    {display: {get_sound_player: () => ({play_from_theme: (name, description, cancellable) =>
        played.push({name, cancellable}), play_from_file: (file, description, cancellable) =>
        played.push({file, cancellable})})}}, name => disabledSounds.has(name) ? DISABLED : null, DISABLED,
    InhibitShortcuts, PHONE_APP_ID);
const extensionSettings = new Settings({schema_id: 'andromeda'});
const feature = new Feature({}, extensionSettings);
assert(settingsCreated === 0 && resolved === 0 && !subscriptions.size && !watches.size && !screenshotUI.handlers.size,
    'constructor only stores state');
feature.enable();
assert(settingsCreated === 2 && subscriptions.size === 2 && watches.size === 1 && !timeouts.size &&
    !played.length && console.warn === origWarn, 'enable listens for calls without playing or altering console.warn');
assert(!screenshotUI.handlers.size, 'enable leaves recording transitions unconnected');
const arrive = (itemSource = existingSource, properties = {}) => {
    const item = notification({source: itemSource, ...properties});
    itemSource.addNotification(item);
    return item;
};
const update = item => {
    item.acknowledged = false;
    item.source.emit('notification-request-banner', item);
};
arrive();
assert(played.length === 1 && played.at(-1).name === 'message-new-instant' && stockSoundCounts.at(-1) === 1 && added === 1 &&
    systemLookups === 0,
    'existing bound sources sound before stock handles the arrival, preserving other signal owners');
assert(tray._updateShowingNotification === originalDisplay, 'displaying a banner is no longer hooked');
const first = tray._notification;
now += 1500;
const critical = arrive(existingSource, {urgency: 3});
assert(played.length === 2 && played.at(-1).name === 'dialog-error-critical' &&
    tray._notification === first && tray._notificationQueue.includes(critical) && !critical.acknowledged,
    'CRITICAL sounds at once while the NORMAL banner is still showing');
now += 1500;
update(first);
update(old);
update(oldUnshown);
update(critical);
assert(played.length === 2, 'updates in place stay silent for displayed, queued and pre-enable notifications');
existingSource.emit('notification-removed', old);
existingSource.emit('notification-removed', oldUnshown);
const burst = [arrive(), arrive(), arrive()];
assert(played.length === 3 && played.at(-1).name === 'message-new-instant', 'a burst of arrivals sounds exactly once');
assert(tray._notificationQueue.includes(burst[0]) && !tray._notificationQueue.includes(burst[1]),
    'the burst fills the stock queue and drops excess banners');
now += 1500;
update(burst[1]);
assert(played.length === 3, 'a rate-limited arrival stays silent when updated after the rate limit');
tray._notification = null;
tray._updateState();
assert(tray._notification === critical && played.length === 3, 'a queued CRITICAL becoming visible adds no sound');
arrive();
now += 1500;
const overflow = arrive();
assert(played.length === 5 && !tray._notificationQueue.includes(overflow) && tray._notification === critical,
    'a new arrival sounds even when the queue behind a CRITICAL banner is full');
existingSource.policy.showBanners = false;
now += 1500;
const dndNormal = arrive();
assert(played.length === 5 && !tray._notificationQueue.includes(dndNormal), 'DND with NORMAL is silent');
const dndCritical = arrive(existingSource, {urgency: 3});
assert(played.length === 6 && played.at(-1).name === 'dialog-error-critical' && tray._notificationQueue.includes(dndCritical),
    'DND with CRITICAL sounds on arrival, even behind another CRITICAL');
existingSource.policy.showBanners = true;
now += 1500;
arrive(existingSource, {acknowledged: true});
arrive(existingSource, {urgency: 0});
assert(played.length === 6, 'stock acknowledgement and LOW checks suppress arrival sounds');
const newSource = new Source();
tray._addSource(newSource);
arrive(newSource);
assert(played.length === 7, 'sources added after enable bind the arrival hook');
existingSource.emit('notification-removed', burst[0]);
assert(!tray._notificationQueue.includes(burst[0]), 'reconnecting preserves stock notification removal');
newSource.emit('destroy');
assert(!tray.getSources().includes(newSource) && !newSource.handlers.has(tray), 'reconnecting preserves stock source teardown');
assert(tray._onNotificationRequestBanner(existingSource, overflow) === 'stock request', 'hook preserves the stock return value');
const count = played.length;
const auth = new Modal();
auth.open();
auth.open();
assert(played.length === count + 1 && played.at(-1).name === 'dialog-warning-auth', 'authentication sounds once per open');
assert(!new Modal().open(false) && played.length === count + 1, 'failed modal grab stays silent');
new Modal(['run-dialog']).open();
assert(played.length === count + 1, 'unrelated modals stay silent');
new Modal(['andromeda-wifi-dialog']).open();
new Modal(['error-dialog']).open();
new Modal(['mount-question-dialog']).open();
assert(played.length === count + 2 && played.at(-1).name === 'dialog-warning-auth',
    'Wi-Fi authentication sounds and error and mount questions stay silent');
const endSession = new EndSession();
assert(!endSession.open(false) && played.length === count + 2, 'a failed end-session open stays silent');
endSession.open();
endSession._sync();
endSession.tick();
endSession.open();
assert(endSession.syncs === 2 && played.length === count + 2,
    'end-session stays silent through opening, blocking-app sync and countdown');
const close = new Close();
close.vfunc_show();
close.vfunc_show();
assert(played.length === count + 3 && played.at(-1).name === 'dialog-error-serious',
    'not-responding sounds once when shown');
for (const [missing, closeName] of [
    [['dialog-question', 'dialog-error-serious'], 'dialog-warning'],
    [['dialog-information', 'dialog-warning'], 'bell'],
]) {
    for (const event of missing)
        missingSounds.add(event);
    const start = played.length;
    endSession.close();
    endSession.open();
    new Close().vfunc_show();
    assert(played.length === start + 1 && played.at(-1).name === closeName,
        `reopened end-session stays silent and newly shown not-responding falls back to ${closeName}`);
}
missingSounds.clear();
const soundSettings = feature._soundSettings;
const token = feature._cancellables.dialog;
soundSettings.change('event-sounds', false);
const quietCount = played.length, quietResolved = resolved;
new Modal().open();
now += 1500;
const silentFirst = arrive();
assert(token.cancelled && played.length === quietCount && resolved === quietResolved,
    'event-sounds off cancels playback and does no theme lookup');
soundSettings.change('event-sounds', true);
update(silentFirst);
assert(played.length === quietCount, 'silent first banner stays silent on updates after sound is enabled');
new Modal().open();
assert(played.length === quietCount + 1 && played.at(-1).cancellable !== token, 're-enabling sound uses a live cancellable');
for (const mode of ['unlock-dialog', 'gdm']) {
    main.sessionMode.currentMode = mode;
    const before = played.length;
    new Modal().open();
    new Close().vfunc_show();
    arrive(existingSource, {urgency: 3});
    assert(played.length === before, `${mode} cannot play sounds before feature teardown`);
}
main.sessionMode.currentMode = 'user';
for (const [sound, addedSound] of [[new AppSound(), true], [new AppSound('app.ogg'), false], [new AppSound(null, 'app-message'), false]]) {
    now += 1500;
    const before = played.length;
    arrive(existingSource, {sound});
    assert(played.length === before + (addedSound ? 1 : 0),
        `arrival adds sound only when stock Sound has no file or name: file=${sound._soundFile}, name=${sound._soundName}`);
}
// Use the real stock-shaped Notification.playSound policy path. The Sound hook
// handles both file/name hints and Phone Link without mutating notifications.
const attached = new AppSound('attached.ogg');
const playAttached = (sound = attached, enableSound = true) => {
    if (enableSound) return sound.play('App title');
};
const retainedSound = AppSound.prototype.play;
let base = played.length;
playAttached();
const appToken = played.at(-1).cancellable;
assert(played.length === base + 1 && played.at(-1).file === 'attached.ogg', 'app file plays through a cancellable');
new Modal().open();
const dialogToken = played.at(-1).cancellable;
extensionSettings.change('notification-sounds-enabled', false);
assert(appToken.cancelled && !dialogToken.cancelled, 'notification switch cancels its own stream, preserving dialogs');
base = played.length;
playAttached();
playAttached(new AppSound(null, 'phone-message'));
now += 1500;
arrive(existingSource, {_andromedaPhoneDevice: 'phone', urgency: 3});
assert(played.length === base, 'notification key off silences added and both app-attached sounds, including Phone Link');
extensionSettings.change('dialog-sounds-enabled', false);
assert(dialogToken.cancelled, 'dialog switch cancels its stream');
new Modal().open(); new Close().vfunc_show();
new EndSession().open();
assert(played.length === base, 'dialog key off silences modal and close dialogs');
extensionSettings.change('notification-sounds-enabled', true);
for (const mode of ['user', 'unlock-dialog']) {
    main.sessionMode.currentMode = mode;
    playAttached(new AppSound(null, 'phone-message'));
    assert(played.at(-1).name === 'phone-message' && !played.at(-1).cancellable.cancelled,
        `app themed sounds obey the live key on ${mode}`);
    base = played.length;
    playAttached(attached, false);
    assert(played.length === base, 'per-app Sound alerts policy still silences app playback');
    extensionSettings.change('notification-sounds-enabled', false);
    playAttached();
    assert(played.length === base, `live key silences app sound on ${mode}`);
    extensionSettings.change('notification-sounds-enabled', true);
    soundSettings.change('event-sounds', false);
    playAttached();
    assert(played.length === base, `event-sounds silences app sound on ${mode}`);
    soundSettings.change('event-sounds', true);
}
main.sessionMode.currentMode = 'user';
extensionSettings.change('dialog-sounds-enabled', true);
new Modal().open();
assert(played.at(-1).name === 'dialog-warning-auth', 'dialog key is read live without feature re-enable');
const mailSource = new Source();
mailSource.app = app;
tray._addSource(mailSource);
now += 1500;
const mail = arrive(mailSource);
assert(played.at(-1).name === 'message-new-instant', 'real arrival hook uses the generic sound for email apps');
let arrivalCount = played.length;
now += 1500;
update(mail);
assert(played.length === arrivalCount, 'email updates sound once');
const system = new Source();
system._appId = 'gsd-housekeeping';
tray._addSource(system);
now += 1500;
arrive(system, {urgency: 3});
assert(played.at(-1).name === 'dialog-error-critical', 'real hook maps CRITICAL to the critical sound');
disabledSounds.add('dialog-error-critical');
now += 1500;
arrivalCount = played.length;
arrive(system, {urgency: 3});
assert(played.length === arrivalCount, 'a disabled critical event is silent with no fallback');
disabledSounds.clear();
arrive(system, {urgency: 3});
assert(played.at(-1).name === 'dialog-error-critical', 'critical playback resumes after clearing disabled sound');
system._appId = 'gnome-power-panel';
now += 1500;
arrivalCount = played.length;
arrive(system, {urgency: 3, gicon: {get_names: () => ['battery-caution-symbolic']}});
assert(played.length === arrivalCount, 'real battery arrival adds no second sound');

class WindowAttentionSource extends Source {}
const attention = new WindowAttentionSource();
const windowReady = () => arrive(attention, {title: 'Window is ready', forFeedback: true});
tray._addSource(attention);
now += 1500;
const ready = windowReady();
assert(played.at(-1).name === 'window-attention' && played.length === arrivalCount + 1,
    'Shell window attention replaces the generic sound despite the feedback flag');
windowReady();
now += 1500;
update(ready);
attention.policy.showBanners = false;
windowReady();
attention.policy.showBanners = true;
attention.policy.enableSound = false;
windowReady();
attention.policy.enableSound = true;
assert(played.length === arrivalCount + 1, 'window attention honors spacing, updates, DND and app sound policy');
missingSounds.add('window-attention');
windowReady();
assert(played.at(-1).name === 'message-new-instant' && played.length === arrivalCount + 2,
    'window attention falls back to one generic sound');
missingSounds.clear();
now += 1500;
const renamedWindowReady = eval(`(function _onWindowDemandsAttention() {
    return arrive(existingSource, {title: 'Window is ready', forFeedback: true});
})
//# sourceURL=resource:///org/gnome/shell/ui/windowAttentionHandler.js`);
renamedWindowReady();
assert(played.at(-1).name === 'message-new-instant' && played.length === arrivalCount + 3,
    'a renamed window-attention source plays one generic sound');

// The sourceURL gives these stock-shaped functions the same GJS stack frames
// as Shell's module, while warnings are recorded locally for the test.
const warnings = [];
const warn = (...args) => warnings.push(args);
const shell = eval(`(() => {
    function notify(msg, details = null) {
        return arrive(shellSystemSource, {title: msg, body: details, isTransient: true});
    }
    function notifyError(msg, details) {
        warn(details ? 'error: ' + msg + ': ' + details : 'error: ' + msg);
        return notify(msg, details);
    }
    return {notify, notifyError};
})()
//# sourceURL=resource:///org/gnome/shell/ui/main.js`);
for (const [missing, post, sound] of [
    [[], () => shell.notify('Mount complete'), 'dialog-information'],
    [[], () => shell.notifyError('Mount failed'), 'dialog-error'],
    [[], () => shell.notifyError('Launch failed: Editor', 'Invalid option: --test'), 'dialog-error'],
    [['dialog-error'], () => shell.notifyError('Error without theme event'), 'dialog-warning'],
    [['dialog-information'], () => shell.notify('Info without theme event'), 'message-new-instant'],
    [['dialog-error-critical'], () => arrive(shellSystemSource, {urgency: 3}), 'dialog-warning'],
    [['dialog-error-critical', 'dialog-warning'], () => arrive(shellSystemSource, {urgency: 3}), 'bell'],
]) {
    for (const event of missing)
        missingSounds.add(event);
    now += 1500;
    const start = played.length;
    const item = post();
    assert(played.length === start + 1 && played.at(-1).name === sound, `system notification plays one ${sound}`);
    now += 1500;
    update(item);
    assert(played.length === start + 1, 'system notification update stays silent');
    missingSounds.clear();
}
arrivalCount = played.length;
warn('error: Standalone warning');
assert(played.length === arrivalCount && !timeouts.size, 'a standalone warning produces no sound or pending work');
shell.notify('Standalone warning');
assert(played.length === arrivalCount + 1 && played.at(-1).name === 'dialog-information' &&
    warnings.some(args => args.length === 1 && args[0] === 'error: Launch failed: Editor: Invalid option: --test'),
    'plain warnings do not affect even a same-title notification and error log arguments are preserved');
const systemImpostor = new Source();
systemImpostor.icon = shellSystemSource.icon;
tray._addSource(systemImpostor);
now += 1500;
arrive(systemImpostor, {title: 'Launch failed: Editor', isTransient: true});
assert(played.at(-1).name === 'message-new-instant', 'only the stock system source uses the system sounds');
const addFrame = 'addNotification@resource:///org/gnome/shell/ui/messageTray.js:599:14';
const notifyFrame = 'notify@resource:///org/gnome/shell/ui/main.js:645:12';
const errorFrame = 'notifyError@resource:///org/gnome/shell/ui/main.js:661:11';
assert(systemNotificationSound([addFrame, addFrame, notifyFrame, errorFrame].join('\n')) === 'system-information',
    'a direct system-source arrival nested in an error notification does not inherit the error');
arrivalCount = played.length;
now += 1500;
shellSystemSource.policy.showBanners = false;
shell.notifyError('DND');
shellSystemSource.policy.showBanners = true;
shellSystemSource.policy.enableSound = false;
shell.notify('Muted source');
shellSystemSource.policy.enableSound = true;
extensionSettings.change('notification-sounds-enabled', false);
shell.notifyError('Notifications off');
windowReady();
extensionSettings.change('notification-sounds-enabled', true);
soundSettings.change('event-sounds', false);
shell.notifyError('Events off');
windowReady();
soundSettings.change('event-sounds', true);
main.sessionMode.currentMode = 'unlock-dialog';
shell.notifyError('Locked');
windowReady();
main.sessionMode.currentMode = 'user';
assert(played.length === arrivalCount, 'special notifications honor DND, app policy, both switches and session mode');

for (const styles of [['access-dialog'], ['extension-dialog']]) {
    for (const [missing, name] of [
        [[], 'window-question'], [['window-question'], 'dialog-question'],
        [['window-question', 'dialog-question'], 'dialog-information'],
    ]) {
        for (const event of missing)
            missingSounds.add(event);
        const start = played.length;
        const modal = new Modal(styles);
        modal.open();
        modal.open();
        assert(played.length === start + 1 && played.at(-1).name === name, `${styles[0]} plays ${name} once per open`);
        missingSounds.clear();
    }
}
const shortcuts = new InhibitShortcuts();
const startPermission = played.length;
const openShortcuts = shortcuts.vfunc_show();
assert(!openShortcuts(false) && played.length === startPermission, 'a shortcut permission check or failed grab stays silent');
openShortcuts(true);
openShortcuts(true);
assert(played.length === startPermission + 1 && played.at(-1).name === 'window-question',
    'an asynchronously opened shortcuts prompt sounds once');
for (const [missing, name] of [
    [['dialog-warning-auth'], 'dialog-warning'], [['dialog-warning-auth', 'dialog-warning'], 'bell'],
]) {
    for (const event of missing)
        missingSounds.add(event);
    new Modal(['prompt-dialog']).open();
    assert(played.at(-1).name === name, `authentication prompt falls back to ${name}`);
    missingSounds.clear();
}
extensionSettings.change('dialog-sounds-enabled', false);
const beforePrompts = played.length;
new Modal(['access-dialog']).open();
new Modal(['extension-dialog']).open();
new InhibitShortcuts().vfunc_show()(true);
new Modal(['processes-dialog']).open();
assert(played.length === beforePrompts, 'permission prompts honor the dialog switch and mount processes stay silent');
const beforeRecording = played.length;
for (const [andromedaEnabled, eventSoundsEnabled] of [[true, true], [false, true], [false, false]]) {
    extensionSettings.change('notification-sounds-enabled', andromedaEnabled);
    extensionSettings.change('dialog-sounds-enabled', andromedaEnabled);
    soundSettings.change('event-sounds', eventSoundsEnabled);
    screenshotUI.change(true);
    screenshotUI.change(false);
}
assert(played.length === beforeRecording, 'recording start and stop stay silent with sound switches on and off');
soundSettings.change('event-sounds', true);
extensionSettings.change('notification-sounds-enabled', true);
extensionSettings.change('dialog-sounds-enabled', true);

const bannerSettings = feature._notificationSettings;
phonePolicy.masterSettings = bannerSettings;
let ringStart = played.length;
callState('idle');
callState('talking');
assert(played.length === ringStart && !timeouts.size, 'non-ringing signals create no playback or timers');
callState('ringing');
const firstRingToken = played.at(-1).cancellable;
assert(played.length === ringStart + 1 && played.at(-1).name === 'phone-incoming-call' &&
    firstRingToken instanceof Cancellable && !firstRingToken.cancelled, 'ringing plays immediately with a live cancellable');
const ringTimers = [...timeouts.keys()];
assert([...timeouts.values()].map(timer => timer.interval).join(',') === '4500,60000',
    'starts one 4.5-second repeat and one 60-second cap');
callState('ringing');
callState('ringing', 'other');
assert(played.length === ringStart + 1 && [...timeouts.keys()].every((id, i) => id === ringTimers[i]) &&
    timeouts.size === 2, 'duplicate signals and a second phone keep the original loop');
advanceTime(4499);
assert(played.length === ringStart + 1, 'repeat waits a full 4.5 seconds');
advanceTime(1);
const secondRingToken = played.at(-1).cancellable;
assert(played.length === ringStart + 2 && played.at(-1).name === 'phone-incoming-call' &&
    secondRingToken !== firstRingToken && firstRingToken.cancelled && !secondRingToken.cancelled,
    'repeat uses a fresh cancellable and retires the previous one');
callState('talking');
assert(!secondRingToken.cancelled && timeouts.size === 2, 'answering one phone keeps the other ringing');
callState('idle', 'other');
assert(secondRingToken.cancelled && !timeouts.size, 'last ringing device going idle cancels audio and both sources');
callState('ringing');
const answeredToken = played.at(-1).cancellable;
callState('talking');
assert(answeredToken.cancelled && !timeouts.size, 'answering the only ringing device stops the loop');
callState('ringing');
callState('ringing', 'other');
const vanishedToken = played.at(-1).cancellable;
const nameVanished = watches.values().next().value;
nameVanished(bus, 'org.gnome.Andromeda.Connect');
assert(vanishedToken.cancelled && !timeouts.size, 'Connect vanishing stops the shared ring');
callState('ringing');
callState('idle');
assert(!timeouts.size, 'a new Connect owner starts with no ringing devices from the previous owner');

ringStart = played.length;
callState('ringing');
advanceTime(59000);
callState('ringing', 'other');
advanceTime(999);
const cappedToken = played.at(-1).cancellable;
assert(!cappedToken.cancelled && played.length === ringStart + 14 && timeouts.size === 2,
    'the ring repeats through 58.5 seconds and a second phone leaves the cap intact');
advanceTime(1);
assert(cappedToken.cancelled && !timeouts.size, 'the 60-second cap cancels playback and removes both sources');
advanceTime(4500);
assert(played.length === ringStart + 14, 'there is no retry after the cap');

const otherCall = new CallNotification(phoneSource, {id: 'other|call'});
phoneSource.addNotification(otherCall);
callState('ringing');
callState('ringing', 'other');
const dismissedToken = played.at(-1).cancellable;
existingCall.destroy();
assert(!dismissedToken.cancelled && timeouts.size === 2 && !existingCall.handlers.size,
    'dismissing a pre-existing call keeps the other phone ringing and disconnects its own handler');
advanceTime(4500);
const survivingRing = played.at(-1).cancellable;
assert(played.at(-1).name === 'phone-incoming-call' && survivingRing !== dismissedToken && !survivingRing.cancelled,
    'the other phone’s ring still plays on the next repeat');
callState('ringing');
callState('idle', 'other');
assert(survivingRing.cancelled && !timeouts.size, 'a dismissed phone cannot rejoin the other phone’s ring');
otherCall.destroy(destroyed.SOURCE_CLOSED);
callState('idle');
callState('ringing');
assert(timeouts.size === 2, 'idle clears the dismissed phone’s silence mark');
callState('idle');

const earlyCall = new CallNotification(phoneSource);
phoneSource.addNotification(earlyCall);
earlyCall.destroy();
ringStart = played.length;
callState('ringing');
assert(played.length === ringStart && !timeouts.size, 'dismissing a call before its ringing signal prevents playback and timers');
callState('ringing', 'other');
assert(played.length === ringStart + 1 && timeouts.size === 2, 'the dismissed call does not block another phone from ringing');
callState('idle', 'other');
callState('ringing');
assert(played.length === ringStart + 1 && !timeouts.size, 'another phone going idle keeps the dismissed phone silenced');
ringStart = played.length;

const restoredPolicy = new ApplicationPolicy();
const restoredPhoneSource = new Source(restoredPolicy);
restoredPhoneSource._appId = phoneSource._appId;
restoredPhoneSource.onEmpty = () => {
    restoredPhoneSource.emit('destroy');
    assert(!restoredPolicy.handlers.size, 'source destruction disconnects the watcher before Shell disposes the policy');
};
const restoredCall = new CallNotification(restoredPhoneSource);
restoredPhoneSource.addNotification(restoredCall);
tray._addSource(restoredPhoneSource);
callState('ringing');
assert(played.length === ringStart + 1 && restoredPolicy.handlers.has(feature),
    'a new call card from a newly visible source clears that phone’s silence mark');
const restoredRingToken = played.at(-1).cancellable;
restoredCall.destroy();
assert(restoredRingToken.cancelled && !timeouts.size, 'dismissing a call from a newly visible source stops the ring');

ringStart = played.length;
const ringingCall = new CallNotification(phoneSource);
phoneSource.addNotification(ringingCall);
callState('ringing');
callState('ringing', 'other');
const actionToken = played.at(-1).cancellable;
ringingCall.destroy(destroyed.REPLACED);
const updatedCall = new CallNotification(phoneSource, {resident: true});
const mute = updatedCall.addAction(() => {
    assert(!actionToken.cancelled && timeouts.size === 2, 'Mute keeps the other phone ringing before the stock action runs');
    return 'stock action';
});
phoneSource.addNotification(updatedCall);
assert(played.length === ringStart + 1 && !actionToken.cancelled && timeouts.size === 2,
    'incoming notification and GTK replacement add no generic sound and keep the ring active');
assert(new Action(() => 'unrelated action').activate() === 'unrelated action' && !actionToken.cancelled,
    'other notification actions preserve ringing and their return value');
assert(mute.activate() === 'stock action' && phoneSource.notifications.includes(updatedCall),
    'a resident Mute action keeps the notification and preserves the stock return value');
update(updatedCall);
callState('ringing');
callState('idle', 'other');
assert(actionToken.cancelled && !timeouts.size, 'a muted phone cannot rejoin the ring after a banner update');
callState('talking');
callState('ringing');
assert(timeouts.size === 2, 'talking clears the muted phone’s silence mark');
callState('idle');

const earlyMuteCall = new CallNotification(phoneSource, {resident: true});
const earlyMute = earlyMuteCall.addAction(() => 'stock early Mute');
updatedCall.destroy(destroyed.REPLACED);
phoneSource.addNotification(earlyMuteCall);
assert(earlyMute.activate() === 'stock early Mute', 'Mute works before the ringing signal');
ringStart = played.length;
callState('ringing');
assert(played.length === ringStart && !timeouts.size, 'Mute before the ringing signal silences the call');
const ongoingCall = new CallNotification(phoneSource, {urgency: 1});
earlyMuteCall.destroy(destroyed.REPLACED);
phoneSource.addNotification(ongoingCall);
assert(played.length === ringStart, 'ongoing call notification also stays silent');
ongoingCall.destroy(destroyed.SOURCE_CLOSED);
now += 1500;
arrive(phoneSource, {id: 'device|battery-low'});
assert(played.length === ringStart + 1 && played.at(-1).name === 'message-new-instant',
    'non-call notifications from the GTK phone source still sound');

phonePolicy.changeBanners(false);
callState('ringing');
const fallbackRing = played.at(-1).cancellable;
assert(!fallbackRing.cancelled && timeouts.size === 2, 'a ringing signal without a call card uses the global banner setting');
const policyCall = new CallNotification(phoneSource);
phoneSource.addNotification(policyCall);
assert(fallbackRing.cancelled && !timeouts.size, 'a newly tracked call card applies its app policy to an active ring');
ringStart = played.length;
callState('ringing');
assert(played.length === ringStart && !timeouts.size, 'app banners off blocks the ring while global banners are on');
phonePolicy.changeBanners(true);
assert(played.length === ringStart && !timeouts.size, 'turning app banners back on waits for a ringing signal');
callState('ringing');
const policyToken = played.at(-1).cancellable;
assert(!policyToken.cancelled && phonePolicy.handlers.has(feature), 'an active ring watches the call’s policy');
phonePolicy.changeBanners(false);
assert(policyToken.cancelled && !timeouts.size && !phonePolicy.handlers.size,
    'turning app banners off cancels playback, removes timers and disconnects the policy watcher');
phonePolicy.changeBanners(true);
callState('ringing');
const globalPolicyToken = played.at(-1).cancellable;
bannerSettings.change('show-banners', false);
phonePolicy.notifyBanners();
assert(globalPolicyToken.cancelled && !timeouts.size && !phonePolicy.handlers.size,
    'the policy also stops ringing when global banners turn off');
bannerSettings.change('show-banners', true);
policyCall.destroy(destroyed.SOURCE_CLOSED);

for (const [settings, key] of [[extensionSettings, 'notification-sounds-enabled'],
    [soundSettings, 'event-sounds'], [bannerSettings, 'show-banners']]) {
    callState('ringing');
    const liveRing = played.at(-1).cancellable;
    settings.change(key, false);
    assert(liveRing.cancelled && !timeouts.size, `${key} off immediately removes timers and cancels the ring`);
    const silent = played.length;
    callState('ringing', 'other');
    advanceTime(4500);
    assert(played.length === silent && !timeouts.size, `${key} off blocks a new ring and timers`);
    settings.change(key, true);
    assert(played.length === silent && !timeouts.size, `${key} on waits for a new ringing signal`);
}
extensionSettings.change('dialog-sounds-enabled', false);
missingSounds.add('phone-incoming-call');
main.sessionMode.currentMode = 'unlock-dialog';
ringStart = played.length;
callState('ringing');
advanceTime(4500);
assert(played.slice(ringStart).map(sound => sound.name).join(',') === 'message-new-instant,message-new-instant',
    'the fallback rings and repeats on the lock screen independently of the dialog switch');
const lockRing = played.at(-1).cancellable;
const lockCall = new CallNotification(phoneSource);
phoneSource.addNotification(lockCall);
lockCall.destroy();
assert(lockRing.cancelled && !timeouts.size, 'lock-screen call dismissal silences the ring');
callState('idle');
main.sessionMode.currentMode = 'gdm';
callState('ringing');
assert(!timeouts.size, 'gdm never starts the ring');
main.sessionMode.currentMode = 'user';
missingSounds.clear();
extensionSettings.change('dialog-sounds-enabled', true);

const hangupPolicy = feature._phonePolicy;
for (const [enableSound, showBanners, expectedSound] of [
    [false, true, ''],
    [true, false, ''],
    [true, true, 'phone-hangup'],
]) {
    Object.assign(phonePreferences, {enableSound, showBanners});
    const callSource = new Source(new ApplicationPolicy(phonePreferences));
    callSource._appId = PHONE_APP_ID;
    callSource.onEmpty = () => {
        callSource.emit('destroy');
        callSource.policy.destroy();
    };
    tray._addSource(callSource);
    const call = new CallNotification(callSource, {urgency: 1});
    const start = played.length;
    callSource.addNotification(call);
    callState('talking');
    call.destroy(destroyed.SOURCE_CLOSED);
    assert(callSource.policy.destroyed && !feature._callNotifications.has('device'),
        'Connect withdraws the call card and Shell disposes its source policy before idle');
    callState('idle');
    const [timer] = timeouts.keys();
    callState('idle');
    assert(timeouts.size === 1 && timeouts.get(timer)?.interval === 600,
        'talking to idle schedules one 600 ms timer, even with duplicate idle');
    advanceTime(599);
    assert(played.length === start, 'hangup waits the full 600 ms after idle');
    advanceTime(1);
    assert(played.slice(start).map(sound => sound.name).join(',') === expectedSound &&
        !timeouts.size && !feature._hangupTimers.size,
    `hangup uses Phone Link’s policy with the card gone (sound=${enableSound}, banners=${showBanners})`);
}

let startHangup = played.length;
callState('talking');
callState('idle');
phonePreferences.enableSound = false;
advanceTime(600);
phonePreferences.enableSound = true;
assert(played.length === startHangup, 'hangup reads changes to Phone Link’s policy during the wait');

callState('talking', 'other');
callState('idle');
callState('talking', 'other');
assert(played.length === startHangup && !timeouts.size, 'only the device that was talking can trigger a hangup');
callState('idle', 'other');
callState('talking');
callState('idle');
assert(timeouts.size === 2, 'two devices can each have a pending hangup');
advanceTime(300);
devicePropertiesChanged({Reachable: false});
assert(timeouts.size === 1, 'Reachable false cancels only that device’s pending hangup');
devicePropertiesChanged({Reachable: true, Connected: true, Paired: false}, 'other');
advanceTime(300);
assert(played.slice(startHangup).map(sound => sound.name).join(',') === 'phone-hangup' && !timeouts.size,
    'the reachable device plays its hangup and the dropped link stays silent');

startHangup = played.length;
callState('talking');
callState('idle');
advanceTime(599);
devicePropertiesChanged({Connected: false});
advanceTime(1);
assert(played.length === startHangup && !timeouts.size, 'Connected false also cancels a pending hangup');

callState('talking');
callState('idle');
advanceTime(300);
callState('talking');
advanceTime(600);
assert(played.length === startHangup && !timeouts.size, 'a new talking state cancels the device’s pending hangup');
callState('idle');
callState('ringing');
callState('idle');
advanceTime(600);
assert(played.slice(startHangup).map(sound => sound.name).join(',') === 'phone-incoming-call' && !timeouts.size,
    'a new ringing state cancels the pending hangup and ringing to idle stays silent');

startHangup = played.length;
callState('talking');
callState('idle');
callState('talking', 'other');
advanceTime(300);
nameVanished(bus, 'org.gnome.Andromeda.Connect');
callState('idle', 'other');
advanceTime(300);
assert(played.length === startHangup && !timeouts.size, 'Connect vanishing cancels pending hangups and clears talking state');
for (const [settings, key] of [[extensionSettings, 'notification-sounds-enabled'],
    [soundSettings, 'event-sounds'], [bannerSettings, 'show-banners']]) {
    callState('talking');
    settings.change(key, false);
    callState('idle');
    advanceTime(600);
    settings.change(key, true);
    callState('idle');
    assert(played.length === startHangup && !timeouts.size, `hangup honors ${key} and consumes a muted transition`);
}
missingSounds.add('phone-hangup');
callState('talking');
callState('idle');
advanceTime(600);
missingSounds.clear();
assert(played.length === startHangup, 'a missing hangup event has no fallback');
main.sessionMode.currentMode = 'unlock-dialog';
extensionSettings.change('dialog-sounds-enabled', false);
callState('talking');
callState('idle');
advanceTime(600);
assert(played.length === startHangup + 1 && played.at(-1).name === 'phone-hangup',
    'hangup plays in unlock-dialog regardless of the dialog switch');
main.sessionMode.currentMode = 'gdm';
callState('talking');
callState('idle');
advanceTime(600);
assert(played.length === startHangup + 1, 'hangup stays silent in gdm');
main.sessionMode.currentMode = 'user';
extensionSettings.change('dialog-sounds-enabled', true);
callState('talking', 'other');
callState('talking', 'pending');
callState('idle', 'pending');
new Modal().open();
callState('ringing');
const lastRingToken = played.at(-1).cancellable;
const liveCall = new CallNotification(phoneSource, {resident: true});
const liveAction = liveCall.addAction(() => 'stock action after disable');
phoneSource.addNotification(liveCall);
const mutedBeforeDisable = new CallNotification(phoneSource, {id: 'other|call'});
phoneSource.addNotification(mutedBeforeDisable);
mutedBeforeDisable.destroy();
assert(phonePolicy.handlers.has(feature) && feature._silencedDevices.has('other') && feature._hangupTimers.size === 1,
    'a live policy watcher, silenced device and pending hangup are present before disable');
const retainedCallSignal = connectSignal('CallState');
const retainedPropertiesSignal = connectSignal('PropertiesChanged');
const retainedAction = Action.prototype.activate;
const retained = [tray._onNotificationRequestBanner.bind(tray), Modal.prototype._fadeOpen, Close.prototype.vfunc_show];
const lastToken = feature._cancellables.dialog;
feature.disable();
assert(tray._onNotificationRequestBanner === originals[0] && Modal.prototype._fadeOpen === originals[1] &&
    Close.prototype.vfunc_show === originals[2] && Action.prototype.activate === originals[3] &&
    InhibitShortcuts.prototype.vfunc_show === origInhibit && console.warn === origWarn, 'disable restores every hook');
assert(!soundSettings.handlers.size && !extensionSettings.handlers.size && !bannerSettings.handlers.size &&
    lastToken.cancelled && disposed === 1, 'disable disconnects and cancels playback');
assert(lastRingToken.cancelled && !timeouts.size && !subscriptions.size && !watches.size &&
    !liveCall.handlers.size && !tray.handlers.has(feature) && !phonePolicy.handlers.size &&
    !phoneSource.handlers.has(feature) && !feature._silencedDevices.size && !feature._talkingDevices.size &&
    !feature._hangupTimers.size && hangupPolicy.destroyed,
    'disable releases playback, timers, D-Bus subscriptions and phone policies, and clears the call state');
ringStart = played.length;
callState('ringing', 'device', retainedCallSignal);
devicePropertiesChanged({Reachable: false}, 'pending', retainedPropertiesSignal);
nameVanished(bus, 'org.gnome.Andromeda.Connect');
advanceTime(600);
new InhibitShortcuts().vfunc_show()(true);
assert(retainedAction.call(liveAction) === 'stock action after disable' && played.length === ringStart && !timeouts.size,
    'retained ring hooks are safe after disable');
assert(attached.play() === 'stock sound' && retainedSound.call(attached) === 'stock sound',
    'restored and retained app sound methods fall back after disable');
const before = played.length, requests = originalRequests;
retained[0](existingSource, notification({source: existingSource}));
arrive();
const afterDisable = new Modal();
retained[1].call(afterDisable);
const closeAfterDisable = new Close();
retained[2].call(closeAfterDisable);
assert(played.length === before && originalRequests === requests + 2 && afterDisable.opened && closeAfterDisable._dialog,
    'retained overrides fall back to stock after disable');
assert(existingSource.handlers.get(tray).length === 3 && existingSource.handlers.has(otherOwner),
    'disable restores exactly the stock source connections and preserves other owners');

// Match NotificationsFeature's per-source override: Focus temporarily admits
// allow-listed sources during addNotification without changing global DND.
for (const focusFirst of [true, false]) {
    const focusTray = new Tray();
    main.messageTray = focusTray;
    const policy = Object.create({enableSound: true, get showBanners() { return false; }});
    if (!focusFirst)
        Object.defineProperty(policy, 'showBanners', {configurable: true, get: () => false});
    const savedPolicy = Object.getOwnPropertyDescriptor(policy, 'showBanners');
    const focusSource = new Source(policy);
    focusTray._addSource(focusSource);
    const focus = new Injections();
    const alerts = new Feature({}, extensionSettings);
    let allowed = false;
    const installFocus = () => focus.overrideMethod(focusSource, 'addNotification', original => function (...args) {
        if (!allowed)
            return original.apply(this, args);
        const saved = Object.getOwnPropertyDescriptor(policy, 'showBanners');
        Object.defineProperty(policy, 'showBanners', {configurable: true, get: () => true});
        try {
            return original.apply(this, args);
        } finally {
            if (saved)
                Object.defineProperty(policy, 'showBanners', saved);
            else
                delete policy.showBanners;
        }
    });
    if (focusFirst)
        installFocus();
    alerts.enable();
    if (!focusFirst)
        installFocus();
    const focusWrapper = focusSource.addNotification;
    const start = played.length;
    now += 1500;
    arrive(focusSource);
    assert(played.length === start, `Focus DND silences non-allowed NORMAL, Focus first=${focusFirst}`);
    arrive(focusSource, {urgency: 3});
    assert(played.length === start + 1 && played.at(-1).name === 'dialog-error-critical',
        `CRITICAL bypasses Focus DND, Focus first=${focusFirst}`);
    now += 1500;
    allowed = true;
    arrive(focusSource);
    assert(played.length === start + 2 && played.at(-1).name === 'message-new-instant',
        `Focus's temporary allow-list getter admits NORMAL sound, Focus first=${focusFirst}`);
    const restored = Object.getOwnPropertyDescriptor(policy, 'showBanners');
    assert(!policy.showBanners && restored?.get === savedPolicy?.get &&
        focusSource.addNotification === focusWrapper,
    `alert hook preserves the policy descriptor and per-source override, Focus first=${focusFirst}`);
    now += 1500;
    arrive(focusSource, {urgency: 0});
    arrive(focusSource, {acknowledged: true});
    assert(played.length === start + 2, 'Focus allow-list still respects LOW and acknowledged checks');
    if (focusFirst) {
        alerts.disable();
        assert(focusSource.addNotification === focusWrapper, 'disabling alerts leaves Focus installed');
        const afterAlerts = arrive(focusSource);
        assert(played.length === start + 2 && focusTray._notificationQueue.includes(afterAlerts),
            'Focus still admits banners after alerts are disabled');
        focus.clear();
    } else {
        focus.clear();
        arrive(focusSource);
        assert(played.length === start + 2, 'disabling Focus restores DND policy while alerts remain enabled');
        arrive(focusSource, {urgency: 3});
        assert(played.length === start + 3 && played.at(-1).name === 'dialog-error-critical',
            'alerts still sound CRITICAL after the Focus override is removed');
        alerts.disable();
    }
    assert(focusSource.addNotification === Source.prototype.addNotification &&
        focusTray._onNotificationRequestBanner === Tray.prototype._onNotificationRequestBanner,
    'both teardown orders restore stock methods');
}

// Headless preferences check: real Gio bindings and schema, memory backend,
// lightweight GObject switch rows (no GTK display needed).
GLib.setenv('GSETTINGS_BACKEND', 'memory', true);
const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const read = name => new TextDecoder().decode(root.resolve_relative_path(name).load_contents(null)[1]);
const plain = text => text.replace(/^import[^;]+;\n/gmu, '').replaceAll('export ', '');
const temporary = Gio.File.new_for_path(GLib.dir_make_tmp('andromeda-sound-prefs-XXXXXX'));
try {
    const schemaName = 'org.gnome.shell.extensions.andromeda';
    root.resolve_relative_path(`schemas/${schemaName}.gschema.xml`).copy(
        temporary.get_child(`${schemaName}.gschema.xml`), Gio.FileCopyFlags.NONE, null, null);
    const compile = Gio.Subprocess.new(['glib-compile-schemas', '--strict', temporary.get_path()], Gio.SubprocessFlags.NONE);
    compile.wait_check(null);
    const schema = Gio.SettingsSchemaSource.new_from_directory(temporary.get_path(), Gio.SettingsSchemaSource.get_default(), false).lookup(schemaName, false);
    const settings = new Gio.Settings({settings_schema: schema});
    const extension = read('extension.js');
    const features = new Function(`return ${extension.match(/const FEATURES = (\[[\s\S]*?\n\]);/)[1]};`)();
    const keyFor = new Function(`return {${extension.match(/    _featureKey\(name\) \{[\s\S]*?\n    \}/)[0]}}._featureKey;`)();
    for (const [name] of features) {
        const key = keyFor(name);
        assert(key === null || schema.has_key(key), `${name}: registered feature key exists in the schema`);
    }
    const Row = GObject.registerClass({Signals: {destroy: {}}, Properties: {
        active: GObject.ParamSpec.boolean('active', null, null, GObject.ParamFlags.READWRITE, false),
        sensitive: GObject.ParamSpec.boolean('sensitive', null, null, GObject.ParamFlags.READWRITE, true),
        selected: GObject.ParamSpec.uint('selected', null, null, GObject.ParamFlags.READWRITE, 0, 2, 0),
    }}, class SoundTestRow extends GObject.Object {
        _init({title, subtitle, model}) { super._init(); this.title = title; this.subtitle = subtitle; this.model = model; }
    });
    class Group {
        constructor(props) { Object.assign(this, props); this.rows = []; }
        add(row) { this.rows.push(row); }
        connect() {}
    }
    const Pages = new Function('Adw', 'Gio', 'Gtk', `${plain(read('lib/desksSettings.js'))}
        ${plain(read('prefsPages.js'))}; return PreferencesPages;`)(
        {SwitchRow: Row, ComboRow: Row, PreferencesGroup: Group, PreferencesPage: Group, Banner: Group}, Gio,
        {StringList: {new: choices => choices}});
    const pages = new Pages({});
    pages._createMenuGroup = () => new Group({}); pages._expander = () => new Group({});
    pages._createDictationGroup = () => new Group({});
    const rows = pages._createTopBarPage(settings).rows;
    const switcher = rows.find(item => item.title === 'Bar').rows.find(row => row.title === 'Desk switcher');
    assert(switcher.model.join('|') === 'Taskbar|Top bar|GNOME desk dots' && switcher.selected === 0);
    assert(settings.get_user_value('desk-switcher-placement') === null, 'initial selection leaves the key unset');
    settings.set_boolean('taskbar-enabled', false);
    assert(switcher.selected === 0, 'preferences show the raw taskbar selection');
    settings.set_boolean('desk-label-enabled', false);
    assert(switcher.selected === 2, 'the legacy false user value chooses GNOME desk dots');
    switcher.selected = 1;
    assert(settings.get_string('desk-switcher-placement') === 'top-bar', 'the row writes the explicit placement');
    settings.set_boolean('desks-enabled', false);
    assert(!switcher.sensitive, 'the row is disabled with desks off');
    switcher.emit('destroy');
    assert(!rows.some(item => item.title === 'Sounds'), 'Sounds moved off Top Bar');
    const soundsPage = pages._createSoundsPage(settings);
    assert(soundsPage.name === 'sounds' && soundsPage.title === 'Sounds' &&
        soundsPage.icon_name === 'audio-volume-high-symbolic' && soundsPage.rows.length === 1 &&
        soundsPage.rows[0].title === '', 'Sounds is its own page with one untitled group');
    const group = soundsPage.rows[0];
    const expected = [
        ['notification-sounds-enabled', 'Notification sounds', 'Including sounds apps choose'],
        ['dialog-sounds-enabled', 'Alert sounds', 'Prompts, permission requests and apps not responding'],
        ['session-exit-sound', 'Sound when signing in and out', 'Play a sound when you sign in, sign out, restart or power off'],
    ];
    assert(group.rows.length === 3, 'Sounds has three plain switches');
    for (const [i, [key, title, subtitle]] of expected.entries()) {
        const row = group.rows[i];
        assert(row instanceof Row && row.title === title && row.subtitle === subtitle && row.active,
            `${i + 1}: exact row, order and preserved defaults`);
        if (key !== 'session-exit-sound') {
            assert(schema.get_key(key).get_summary() === subtitle, `${key}: schema summary matches subtitle`);
            settings.set_boolean(key, false);
            assert(!row.active, `${key}: memory setting binds live to plain switch`);
            row.active = true;
            assert(settings.get_boolean(key), `${key}: plain switch binds back to memory settings`);
        }
    }
} finally {
    for (const info of temporary.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null))
        temporary.get_child(info.get_name()).delete(null);
    temporary.delete(null);
}

print(`alert-sounds-test: ${checks} checks passed`);
