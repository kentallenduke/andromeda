// Shell ports exercised against stock-method/signal doubles, without loading St
// or connecting to a real session bus. Called by phone-devices-test.js.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {HIDDEN_PHONE_CODE_BODY, isHiddenPhoneNotification, phoneNotificationApp} from '../lib/phoneNotificationSections.js';
import {PhonePairing} from '../lib/phoneState.js';
import {notificationSound} from '../lib/alertSounds.js';

function load(root, path, names, values, className) {
    const file = root.resolve_relative_path(path);
    const text = new TextDecoder().decode(file.load_contents(null)[1])
        .replaceAll('import.meta.url', JSON.stringify(file.get_uri()));
    return new Function(...names, text.replace(/^import .*;\n/gm, '')
        .replace(/^export /gm, '') + `\nreturn ${className};`)(...values);
}

export async function phoneShellTests(root, assert, Signals) {
    {
        const idles = new Map();
        let nextId = 0, renders = 0, pills = 0, visibility = 0, notifications = 0;
        const glib = {PRIORITY_DEFAULT_IDLE: 200, SOURCE_REMOVE: false,
            idle_add(_priority, callback) { idles.set(++nextId, callback); return nextId; },
            source_remove(id) { assert(idles.delete(id), 'phone removes an owned source'); }};
        const sessionMode = {currentMode: 'user', disconnectObject() {}};
        const Feature = load(root, 'features/phone.js', ['GObject', 'GLib', 'Main'],
            [{registerClass: (_meta, klass) => klass, Object: class {}}, glib, {sessionMode}], 'PhoneFeature');
        const phone = Object.create(Feature.prototype);
        const devices = [{id: 'one', name: 'Phone', connected: true, paired: false,
            pairing: {state: 'outgoing', key: 'key'}}];
        const completed = [];
        Object.assign(phone, {_enabled: true, devices: {get list() { return devices; }, disconnect() {}, disable() {}},
            _settings: {disconnectObject() {}},
            _pairing: new PhonePairing(),
            _extension: {_features: new Map([['taskbar', {_bars: [{syncPhone() { pills++; }}], syncVisibility() { visibility++; }}]]),
                _settings: {get_boolean: () => true}},
            _panel: {render() { renders++; }, close() {}, destroy() {}},
            emit() { notifications++; }, _pairingFinished(result) { completed.push(result); }});
        phone._pairing.start(devices[0]);
        for (let i = 0; i < 71; i++) phone._changed();
        assert(idles.size === 1 && !renders && !pills && !notifications && phone._pairing.pending.key === 'key',
            '71 discovery changes coalesce UI while pairing keys update immediately');
        devices[0].paired = true; devices[0].pairing = null; phone._changed();
        devices[0].paired = false; phone._changed();
        assert(completed.length === 1 && completed[0].result === 'accepted', 'terminal pairing results cannot be erased by the next signal');
        const [id, flush] = [...idles][0]; idles.delete(id);
        devices[0].name = 'Latest phone';
        phone._panel.render = () => { renders++; assert(phone.devices.list[0].name === 'Latest phone', 'render reads latest state'); };
        assert(flush() === false && renders === 1 && pills === 1 && visibility === 1 && notifications === 1 && !idles.size,
            'one idle burst produces one panel, taskbar and notification update');
        phone._changed(); const stale = [...idles.values()][0];
        sessionMode.currentMode = 'unlock-dialog'; phone._sessionChanged();
        assert(!idles.size && pills === 2 && notifications === 2, 'lock cancels queued work and synchronizes visibility immediately');
        phone._changed(); assert(!idles.size, 'device changes while locked do not queue Shell UI');
        sessionMode.currentMode = 'user'; phone._sessionChanged();
        stale(); assert(renders === 1 && idles.size === 1, 'a stale pre-lock idle cannot consume the unlock update');
        phone.disable();
        assert(!idles.size && !phone._uiIdle && !phone._enabled, 'disable removes pending phone UI');
        stale(); assert(renders === 1, 'disabled phone cannot render from a stale callback');
    }
    class ObjectSignals extends Signals {
        connectObject(...args) {
            const owner = args.pop();
            for (let i = 0; i < args.length; i += 2) {
                const id = this.connect(args[i], args[i + 1]);
                this.signals.get(id).owner = owner;
            }
        }
        disconnectObject(owner) {
            for (const [id, signal] of this.signals) {
                if (signal.owner === owner)
                    this.disconnect(id);
            }
        }
    }
    {
        const settings = new ObjectSignals();
        let filesEnabled = true;
        settings.get_boolean = key => key === 'phone-enabled' || (key === 'phone-files-enabled' && filesEnabled);
        const sessionMode = Object.assign(new ObjectSignals(), {currentMode: 'user'});
        class Service extends ObjectSignals {
            status = {state: 'running'};
            enable() {}
            disable() {}
        }
        class Devices extends ObjectSignals {
            async enable() {}
            disable() {}
            setFilesEnabled(enabled) { this.filesEnabled = enabled; }
        }
        const exports = [];
        class PhoneDrives {
            enable() { exports.push('enable'); }
            disable() { exports.push('disable'); }
        }
        const Feature = load(root, 'features/phone.js',
            ['GObject', 'GLib', 'Main', 'PhonePairing', 'PhonePanel', 'PhoneNotifications', 'PhoneService', 'PhoneDevices',
                'PhoneDrives'],
            [{registerClass: (_meta, klass) => klass, Object: class { _init() {} emit() {} }}, GLib, {sessionMode}, PhonePairing,
                class { close() {} destroy() {} }, class { enable() {} disable() {} }, Service, Devices, PhoneDrives], 'PhoneFeature');
        const phone = new Feature();
        phone._init({_settings: settings, _features: new Map()});
        phone.enable();
        assert(phone.devices.filesEnabled, 'running Phone Link applies the initial phone files setting');
        filesEnabled = false;
        settings.emit('changed::phone-files-enabled');
        assert(!phone.devices.filesEnabled, 'settings changes disable files without stopping Phone Link');
        filesEnabled = true;
        settings.emit('changed::phone-files-enabled');
        assert(phone.devices.filesEnabled, 'settings changes re-enable files without restarting Phone Link');
        sessionMode.currentMode = 'unlock-dialog';
        sessionMode.emit('updated');
        sessionMode.currentMode = 'user';
        sessionMode.emit('updated');
        phone.disable();
        assert(exports.join(',') === 'enable,disable,enable,disable', 'the Files export follows user mode and feature lifetime');
        assert(!settings.signals.size, 'Phone Link disconnects the phone files settings signal on disable');
    }
    class Widget extends ObjectSignals {
        constructor(params = {}) {
            super();
            Object.assign(this, params);
            this.children = [];
        }
        add_child(child) { this.children.push(child); }
        hide() { this.visible = false; }
        show() { this.visible = true; }
        destroy() { this.destroyed = true; }
    }
    class Entry extends Widget {
        constructor(params) { super(params); this.clutter_text = new ObjectSignals(); this.text = ''; }
        grab_key_focus() { this.clutter_text.emit('key-focus-in'); }
    }
    class Notification extends ObjectSignals {
        constructor(id, source) { super(); this.id = id; this.source = source; this.actions = []; }
        addAction(label, callback) {
            const action = {label, activate: callback};
            this.actions.push(action);
            this.emit('action-added', action);
            return action;
        }
        removeAction(action) { this.actions.splice(this.actions.indexOf(action), 1); this.emit('action-removed', action); }
        destroy(reason) { this.emit('destroy', reason); }
    }
    class Source extends ObjectSignals {
        constructor(appId) { super(); this._appId = appId; this.notifications = []; this.policy = {enableSound: true}; }
        addNotification(notification) { this.notifications.push(notification); this.emit('notification-added', notification); }
    }
    let stockActions = 0;
    class Message {
        constructor(notification) {
            this.notification = notification;
            this._actions = new Map();
            notification.connect('action-added', (_notification, action) => this._addAction(action));
            notification.connect('action-removed', (_notification, action) => this._actions.get(action)?.destroy());
        }
        _addAction() { stockActions++; }
        setActionArea(area) { this.area = area; }
        close() { this.closed = true; }
        emit() {}
    }
    const original = Message.prototype._addAction;
    const tray = new ObjectSignals();
    let focusGrabs = 0;
    tray._ensureBannerFocused = () => focusGrabs++;
    tray._updateNotificationTimeout = () => {};
    const own = new Source('org.gnome.Andromeda.Phone');
    const other = new Source('org.example.App');
    tray.getSources = () => [own, other];
    const sent = [];
    let showBanners = true, now = 0, buzzes = 0;
    const fakeGio = {DBus: {session: {
        call(...args) { sent.push(args); args.at(-1)({call_finish() {}}, {}); },
    }}, DBusCallFlags: Gio.DBusCallFlags, File: Gio.File, FileIcon: Gio.FileIcon, ThemedIcon: Gio.ThemedIcon,
        BytesIcon: Gio.BytesIcon, Cancellable: Gio.Cancellable, Settings: class {
            constructor({schema_id}) { assert(schema_id === 'org.gnome.desktop.notifications', 'checks the banner schema'); }
            get_boolean(key) { return key === 'show-banners' && showBanners; }
        }};
    const glib = Object.create(GLib, {get_monotonic_time: {value: () => now}});
    const loads = [], frames = [];
    const image = {
        next_frame_async(cancellable, callback) { frames.push({cancellable, finish: ok => callback(image, ok)}); },
        next_frame_finish(ok) {
            if (!ok)
                throw new Error('Frame decode failed');
            return {};
        },
    };
    const loader = {
        load_async(cancellable, callback) { loads.push({cancellable, finish: ok => callback(loader, ok)}); },
        load_finish(ok) {
            if (!ok)
                throw new Error('Image load failed');
            return image;
        },
    };
    const NotificationDestroyedReason = {DISMISSED: 2, SOURCE_CLOSED: 3, REPLACED: 4};
    const wrapNotificationAddAction = load(root, 'lib/notificationOverflow.js',
        ['NotificationMessage'], [Message], 'wrapNotificationAddAction');
    const featureClass = load(root, 'features/phone/notifications.js',
        ['Gio', 'GLib', 'Gly', 'St', 'Main', 'MessageTray', 'NotificationDaemon', 'global',
            'wrapNotificationAddAction', 'HIDDEN_PHONE_CODE_BODY', 'isHiddenPhoneNotification', 'phoneNotificationApp'],
        [fakeGio, glib, {Loader: {new_for_bytes: () => loader}}, {BoxLayout: Widget, Button: Widget, Entry},
            {messageTray: tray}, {NotificationDestroyedReason},
            {GtkNotificationDaemonAppSource: Source},
            {get_current_time: () => 10, focus_manager: {add_group() {}}},
            wrapNotificationAddAction, HIDDEN_PHONE_CODE_BODY, isHiddenPhoneNotification, phoneNotificationApp], 'PhoneNotifications');
    // This is Andromeda's existing per-instance tray wrapper, capturing stock.
    const stockAdd = own.addNotification;
    let resized = 0;
    own.addNotification = function (...args) { resized++; return stockAdd.apply(this, args); };
    const trayWrapper = own.addNotification;
    const feature = new featureClass();
    feature.buzzPhonePills = () => { buzzes++; return true; };
    const transfer = (id, status, source = own) => {
        const item = new Notification(`device|${id}`, source);
        item._serialized = new GLib.Variant('a{sv}', {category: new GLib.Variant('s', `x-andromeda-transfer:${status}`)});
        source.addNotification(item);
        return item;
    };
    transfer('old', 'received');
    feature.enable();
    transfer('pair-request', 'received');
    transfer('from-other-source', 'received', other);
    assert(!buzzes, 'existing notifications, pairing requests and other apps stay silent');
    const firstBuzz = transfer('first-buzz', 'received');
    assert(buzzes === 1, 'a new mirrored phone card buzzes');
    now += 1499 * 1000;
    transfer('rate-limited', 'received');
    assert(buzzes === 1, 'a second card within 1500 ms is dropped');
    now += 1000;
    firstBuzz.destroy(NotificationDestroyedReason.REPLACED); // Stock removes the old card before notification-added.
    transfer('first-buzz', 'received');
    assert(buzzes === 1, 'same-ID replacement stays silent after the rate limit expires');
    showBanners = false;
    transfer('dnd-silent', 'received');
    assert(buzzes === 1, 'global Do Not Disturb suppresses the buzz');
    showBanners = true;
    transfer('second-buzz', 'received');
    assert(buzzes === 2, 'a new card can buzz after 1500 ms');
    const hidden = Object.assign(new Notification('device|hidden', own),
        {title: 'Example sender', body: '  sEnSiTiVe notification content hidden \n'});
    own.addNotification(hidden);
    assert(hidden.title === 'Example sender' && hidden.body === 'Code hidden by your phone. Open it on your phone.' &&
        !hidden.actions.length, 'the exact phone placeholder explains redaction and preserves the sender');
    const otherBody = 'Sensitive notification content hidden.';
    const eligible = Object.assign(new Notification(hidden.id, own), {body: otherBody});
    own.addNotification(eligible);
    assert(!feature._notifications.has(hidden) && eligible.body === otherBody,
        'a re-post with a different body keeps the text sent by the phone');
    const desktop = Object.assign(new Notification('desktop', other), {body: 'Sensitive notification content hidden'});
    other.addNotification(desktop);
    assert(desktop.body === 'Sensitive notification content hidden', 'desktop notifications keep their original body');
    for (const status of ['progress', 'received', 'sent', 'failed']) {
        const item = transfer(`transfer-${status}`, status);
        assert(feature._notifications.has(item) && item.sound === undefined && item.forFeedback === undefined &&
            item.acknowledged === undefined && own.policy.enableSound,
        `${status}: transfer notifications keep ordinary notification policy`);
        assert(notificationSound({...item, urgency: 1}, {notificationSounds: true, eventSounds: true,
            showBanners: true, alreadySeen: false, now: 10000, lastSound: -Infinity}) === 'message',
        `${status}: transfers receive the generic notification sound`);
    }
    resized = 0;
    const id = 'device|remote|12345678-1234-4123-8123-123456789abc';
    const notification = new Notification(id, own);
    notification._serialized = new GLib.Variant('a{sv}', {'category': new GLib.Variant('s', 'x-andromeda-phone-app:Messages')});
    const message = new Message(notification);
    own.addNotification(notification);
    assert(notification.phoneApp === 'Messages', 'own mirrored app comes from the serialized GNotification category');
    assert(resized === 1 && own.addNotification === trayWrapper && notification.actions.length === 1,
        'phone hooks preserve Andromeda instance wrapper and add a reply');
    const replyBox = message._actions.get(notification.actions[0]);
    const [, entry] = replyBox.children;
    assert(!entry.clutter_text.editable, 'reply stays uneditable until input focus');
    tray._banner = message;
    notification.actions[0].activate();
    assert(!sent.length, 'bare Reply opens an entry without sending empty text');
    assert(entry.clutter_text.editable && focusGrabs === 1 && feature._editing.size === 1, 'reply takes input-method focus and holds banner');
    assert(feature._editing.get(replyBox).source > 0, 'stock reply refreshes its timer');
    feature.setBannerTimerOwned(true);
    assert(feature._editing.get(replyBox).source === 0, 'Andromeda owns the timer while reply has focus');
    feature.setBannerTimerOwned(false);
    assert(feature._editing.get(replyBox).source > 0, 'switching to stock restores its reply timer');
    entry.text = 'Hello from Andromeda';
    entry.clutter_text.emit('activate');
    const target = sent.at(-1)[4].deep_unpack()[1][0].deep_unpack();
    assert(target[0] === 'device' && target[1] === 'replyNotification' &&
        target[3].deep_unpack()[1] === 'Hello from Andromeda' && message.closed, 'inline reply reaches service');
    entry.clutter_text.emit('key-focus-out');
    assert(!entry.clutter_text.editable && !feature._editing.size, 'reply releases input focus and banner timer');
    notification.destroy(2);
    assert(sent.at(-1)[4].deep_unpack()[1][0].deep_unpack()[1] === 'closeNotification', 'dismissal closes remote notification');
    const local = new Notification('id', other);
    local._serialized = notification._serialized;
    other.addNotification(local);
    assert(local.phoneApp === undefined, 'other sources cannot supply a phone app');
    local.destroy(2);
    assert(sent.at(-1)[4].deep_unpack()[1][0].deep_unpack()[1] === 'closeNotification',
        'local dismissal never sends desktop notifications to the phone');
    const pending = new Notification(id, own);
    own.addNotification(pending);
    const replacement = new Notification(id.replace('123456789abc', '123456789abd'), own);
    replacement.phoneApp = 'Previous';
    replacement._serialized = notification._serialized;
    own.addNotification(replacement);
    assert(!feature._notifications.has(pending), 'updated reply IDs replace previous remote notification');

    const postReply = token => {
        const item = new Notification(`device|buzz-update|12345678-1234-4123-8123-123456789ab${token}`, own);
        own.addNotification(item);
        return item;
    };
    const originalReply = postReply('c');
    now += 1500 * 1000;
    originalReply.destroy(NotificationDestroyedReason.SOURCE_CLOSED);
    now += 999 * 1000;
    const updatedReply = postReply('d');
    assert(buzzes === 2, 'a withdrawn card re-posted with a new reply token within 1000 ms stays silent');
    updatedReply.destroy(NotificationDestroyedReason.SOURCE_CLOSED);
    now += 1001 * 1000;
    const freshReply = postReply('e');
    assert(buzzes === 3, 'a re-post after the 1000 ms window buzzes');
    now += 1500 * 1000;
    freshReply.destroy(NotificationDestroyedReason.DISMISSED);
    const afterDismissal = postReply('f');
    assert(buzzes === 4, 'an immediate re-post after dismissal buzzes');
    afterDismissal.destroy(NotificationDestroyedReason.SOURCE_CLOSED);
    assert(feature._recentlyWithdrawn.has('device|buzz-update'), 'a withdrawal is pending before disable');

    const before = sent.length;
    const retained = Message.prototype._addAction;
    let otherHookCalls = 0;
    const unhook = wrapNotificationAddAction(add => function (action) {
        otherHookCalls++;
        return add.call(this, action);
    });
    feature.disable();
    assert(!feature.buzzPhonePills && feature._lastBuzz === -Infinity && !feature._recentlyWithdrawn.size,
        'disable clears buzz callback, time and withdrawal state');
    assert(Message.prototype._addAction === retained, 'disabling Phone Link keeps the other notification action hook');
    Message.prototype._addAction.call(new Message(new Notification('ordinary', other)), {label: 'Open'});
    assert(otherHookCalls === 1, 'the other hook still handles stock actions');
    unhook();
    const lateTransfer = transfer('after-disable', 'received');
    feature._watch(own, lateTransfer);
    assert(!feature._notifications.size, 'retained callbacks after disable cannot watch notifications');
    assert(Message.prototype._addAction === original && own.addNotification === trayWrapper &&
        !replacement.actions.length && replacement.phoneApp === 'Previous' &&
        !own.signals.size && !other.signals.size && !tray.signals.size,
    'disable restores patches, reply actions and all signal owners');
    retained.call(new Message(new Notification('ordinary', other)), {label: 'Open'});
    replacement.destroy(2);
    assert(stockActions === 2 && otherHookCalls === 1 && sent.length === before,
        'retained override falls back and disabled handlers cannot send');

    print('Phone shell ports: coalesced UI, inline reply, remote dismissal, buzz deduplication and restoration PASS');

    own.notifications.length = other.notifications.length = 0;
    feature.enable();
    const addIcon = (id, icon, source = own) => {
        const item = Object.assign(new Notification(`device|${id}`, source), {gicon: icon});
        source.addNotification(item);
        return item;
    };
    const addBytes = (id, byte, source) => addIcon(id, new Gio.BytesIcon({bytes: new GLib.Bytes([byte])}), source);
    const themed = addIcon('themed', new Gio.ThemedIcon({name: 'smartphone'})).gicon;
    const foreign = addBytes('foreign', 0, other);
    assert(themed instanceof Gio.FileIcon && themed.get_file().get_basename() === 'phone-symbolic.svg' &&
        foreign.gicon instanceof Gio.BytesIcon && !loads.length, 'themed fallback and foreign icons skip decode checks');

    const alive = addBytes('alive', 0);
    const removed = addBytes('removed', 0);
    assert(loads.length === 1 && alive.gicon instanceof Gio.BytesIcon && removed.gicon !== alive.gicon,
        'identical bytes share one async load across notification icons');
    loads[0].finish(true);
    assert(frames.length === 1 && frames[0].cancellable === loads[0].cancellable,
        'header success still checks that the first frame can decode');
    removed.destroy(4);
    frames[0].finish(false);
    const failedAgain = addBytes('cached-failure', 0);
    assert(alive.gicon === themed && removed.gicon instanceof Gio.BytesIcon && failedAgain.gicon === themed &&
        loads.length === 1, 'frame failure swaps surviving icons to the phone glyph and caches the result');

    const valid = addBytes('valid', 1);
    loads.at(-1).finish(true);
    frames.at(-1).finish(true);
    assert(valid.gicon instanceof Gio.BytesIcon && addBytes('cached-success', 1).gicon instanceof Gio.BytesIcon &&
        loads.length === 2, 'a successful check preserves the app icon and is reused');
    for (let byte = 2; byte <= 64; byte++) {
        const item = addBytes(`cache-${byte}`, byte);
        loads.at(-1).finish(false);
        assert(item.gicon === themed && feature._iconResults.size <= 64, 'load failure falls back within the cache bound');
    }
    const pendingLoad = addBytes('evicted', 0);
    const lastLoad = loads.at(-1);
    assert(pendingLoad.gicon instanceof Gio.BytesIcon && loads.length === 66, 'the oldest result is evicted at 64 entries');
    const pendingFrame = addBytes('pending-frame', 65);
    loads.at(-1).finish(true);
    const lastFrame = frames.at(-1);
    feature.disable();
    assert(lastLoad.cancellable.is_cancelled() && lastFrame.cancellable.is_cancelled() &&
        !feature._iconResults.size && !feature._iconChecks.size, 'disable cancels pending loads and frames and clears the cache');
    lastLoad.finish(true);
    lastFrame.finish(false);
    assert(frames.at(-1) === lastFrame && pendingLoad.gicon instanceof Gio.BytesIcon &&
        pendingFrame.gicon instanceof Gio.BytesIcon && !feature._iconResults.size,
    'cancelled callbacks cannot decode another frame, cache a result or change a notification');
    print('Phone notification icons: async frame failure, deduplication, destruction, cache bound and cancellation PASS');
}
