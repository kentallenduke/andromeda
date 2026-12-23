// Shell ports exercised against stock-method/signal doubles, without loading St
// or connecting to a real session bus. Called by phone-devices-test.js.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import {findCode} from '../lib/copyCode.js';
import {findPhoneNotificationLink, HIDDEN_PHONE_CODE_BODY, isHiddenPhoneNotification, phoneNotificationApp} from '../lib/phoneNotificationSections.js';
import {PhonePairing} from '../lib/phoneState.js';
import {notificationSound} from '../lib/alertSounds.js';
import {canOpenQuickShareLink} from '../lib/quickShare.js';
import {isUserSession} from '../lib/sessionMode.js';

function load(root, path, names, values, className) {
    const file = root.resolve_relative_path(path);
    const text = new TextDecoder().decode(file.load_contents(null)[1])
        .replaceAll('import.meta.url', JSON.stringify(file.get_uri()));
    return new Function('isUserSession', ...names, text.replace(/^import .*;\n/gm, '')
        .replace(/^export /gm, '') + `\nreturn ${className};`)(isUserSession, ...values);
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
            for (let i = 0; i < args.length;) {
                const id = this.connect(args[i++], args[i++]);
                const signal = this.signals.get(id);
                signal.owner = owner;
                if (typeof args[i] === 'number')
                    signal.flags = args[i++];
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
            list = [{id: 'one', type: 'phone', paired: true, connected: true}];
            async enable() {}
            disable() {}
            setFilesEnabled(enabled) { this.filesEnabled = enabled; }
        }
        const exports = [], glancePhones = [];
        class PhoneDrives {
            enable() { exports.push('enable'); }
            disable() { exports.push('disable'); }
        }
        const Feature = load(root, 'features/phone.js',
            ['GObject', 'GLib', 'Main', 'PhonePairing', 'PhonePanel', 'PhoneNotifications', 'PhoneService', 'PhoneDevices',
                'PhoneDrives', 'setGlancePhones'],
            [{registerClass: (_meta, klass) => klass, Object: class extends ObjectSignals { _init() {} }}, GLib, {sessionMode},
                PhonePairing, class { close() {} destroy() {} }, class { enable() {} disable() {} }, Service, Devices, PhoneDrives,
                phones => glancePhones.push(phones)], 'PhoneFeature');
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
        assert(glancePhones[0]?.[0]?.id === 'one' && glancePhones.at(-1)?.length === 0 && !phone.signals.size,
            'Phone Link publishes Glance phones and clears them and their signal on disable');
        assert(!settings.signals.size, 'Phone Link disconnects the phone files settings signal on disable');
    }
    class Widget extends ObjectSignals {
        constructor(params = {}) {
            super();
            Object.assign(this, params);
            this.children = [];
        }
        add_child(child) { this.insert_child_at_index(child, this.children.length); }
        insert_child_at_index(child, index) { this.children.splice(index, 0, child); child.parent = this; }
        insert_child_below(child, sibling) { this.insert_child_at_index(child, this.children.indexOf(sibling)); }
        set_child_at_index(child, index) { this.remove_child(child); this.insert_child_at_index(child, index); }
        remove_child(child) { this.children.splice(this.children.indexOf(child), 1); child.parent = null; }
        get_first_child() { return this.children[0]; }
        get_n_children() { return this.children.length; }
        get_parent() { return this.parent; }
        set_child(child) {
            for (const previous of [...this.children])
                this.remove_child(previous);
            if (child)
                this.add_child(child);
        }
        hide() { this.visible = false; }
        show() { this.visible = true; }
        destroy() {
            this.parent?.remove_child(this);
            for (const child of [...this.children])
                child.destroy();
            this.emit('destroy');
            this.destroyed = true;
        }
    }
    let keyFocus = null;
    function setKeyFocus(actor) {
        const previous = keyFocus;
        keyFocus = actor;
        previous?.emit('key-focus-out');
        actor?.emit('key-focus-in');
    }
    class Entry extends Widget {
        constructor(params) {
            super(params);
            this.clutter_text = new ObjectSignals();
            this.clutter_text.has_key_focus = () => keyFocus === this.clutter_text;
            this.text = '';
        }
        grab_key_focus() { setKeyFocus(this.clutter_text); }
    }
    const NotificationDestroyedReason = {DISMISSED: 2, SOURCE_CLOSED: 3, REPLACED: 4};
    const Urgency = {LOW: 0, NORMAL: 1, CRITICAL: 3};
    class BaseNotification extends ObjectSignals {
        constructor(id, source) { super(); this.id = id; this.source = source; this.actions = []; }
        addAction(label, callback) {
            const action = {label, activate: callback};
            this.actions.push(action);
            this.emit('action-added', action);
            return action;
        }
        removeAction(action) {
            assert(this.actions.includes(action), 'removes an owned action once');
            this.actions.splice(this.actions.indexOf(action), 1);
            this.emit('action-removed', action);
        }
        clearActions() {
            for (const action of this.actions)
                this.emit('action-removed', action);
            this.actions = [];
        }
        activate() { this.emit('activated'); this.destroy(); }
        destroy(reason = NotificationDestroyedReason.DISMISSED) { this.destroyed = reason; this.emit('destroy', reason); }
    }
    class Notification extends BaseNotification {
        activate() { this.source.open(); super.activate(); }
    }
    class Source extends ObjectSignals {
        constructor(appId) { super(); this._appId = appId; this.notifications = []; this.policy = {enableSound: true}; }
        addNotification(notification) {
            this.notifications.push(notification);
            this.emit('notification-added', notification);
            this.emit('notification-request-banner', notification);
        }
        open() { stockOpens++; }
    }
    let stockActions = 0, stockOpens = 0;
    class Message {
        constructor(notification) {
            this.notification = notification;
            this._actions = new Map();
            this._actionBin = new Widget();
            notification.connect('action-added', (_notification, action) => this._addAction(action));
            notification.connect('action-removed', (_notification, action) => {
                this._actions.get(action)?.destroy();
                this._actions.delete(action);
            });
            for (const action of notification.actions)
                this._addAction(action);
        }
        _addAction(action) {
            stockActions++;
            if (!this._buttonBox) {
                this._buttonBox = new Widget();
                this.setActionArea(this._buttonBox);
            }
            if (this._buttonBox.get_n_children() >= 3)
                return;
            const button = new Widget({label: action.label});
            button.connect('clicked', () => action.activate());
            this._actions.set(action, button);
            this._buttonBox.add_child(button);
        }
        setActionArea(area) { this.area = area; this._actionBin.set_child(area); }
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
    const launches = [];
    const warnings = [];
    const launchContext = {};
    const sessionMode = {currentMode: 'user'};
    let showBanners = true, now = 0, buzzes = 0;
    const fakeGio = {DBus: {session: {
        call(...args) { sent.push(args); args.at(-1)({call_finish() {}}, {}); },
    }}, AppInfo: {
        launch_default_for_uri_async(uri, context, cancellable, callback) { launches.push({uri, context, cancellable, callback}); },
        launch_default_for_uri_finish(ok) { if (!ok) throw new Error('Handler failure'); },
    }, DBusCallFlags: Gio.DBusCallFlags, File: Gio.File, FileIcon: Gio.FileIcon, ThemedIcon: Gio.ThemedIcon,
        BytesIcon: Gio.BytesIcon, Cancellable: Gio.Cancellable, Settings: class {
            constructor({schema_id}) { assert(schema_id === 'org.gnome.desktop.notifications', 'checks the banner schema'); }
            get_boolean(key) { return key === 'show-banners' && showBanners; }
        }};
    const idles = new Map();
    let nextIdle = 0;
    const glib = Object.create(GLib, {
        get_monotonic_time: {value: () => now},
        idle_add: {value: (_priority, callback) => { idles.set(++nextIdle, callback); return nextIdle; }},
        source_remove: {value: id => { if (!idles.delete(id)) GLib.source_remove(id); }},
    });
    const flushIdles = () => {
        for (const [id, flush] of idles) {
            idles.delete(id);
            assert(flush() === GLib.SOURCE_REMOVE, 'a notification rescan is a one-shot idle');
        }
    };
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
    const st = {BoxLayout: Widget, Button: Widget, Entry, ClipboardType: {CLIPBOARD: 1}};
    const main = {messageTray: tray, sessionMode};
    const focusGroups = new Set();
    const shellGlobal = {
        get_current_time: () => 10,
        stage: {set_key_focus: setKeyFocus},
        focus_manager: {
            add_group: row => focusGroups.add(row),
            remove_group: row => focusGroups.delete(row),
        },
        create_app_launch_context(timestamp, workspace) {
            assert(timestamp === 0 && workspace === -1, 'link activation uses the current desk launch context');
            return launchContext;
        },
    };
    const holdStable = () => () => {};
    const styleNotificationCardAction = (button, primary, accessibleName) => Object.assign(button, {primary, accessibleName});
    const {wrapNotificationAddAction, addOverflowButton, removeEmptyNotificationButtonRow} = load(root,
        'lib/notificationOverflow.js', ['NotificationMessage', 'Clutter', 'St', 'global', 'holdStable', 'stable'],
        [Message, {Orientation: {VERTICAL: 1}, ActorAlign: {END: 1}}, st, shellGlobal, holdStable, actor => actor],
        '({wrapNotificationAddAction, addOverflowButton, removeEmptyNotificationButtonRow})');
    const featureClass = load(root, 'features/phone/notifications.js',
        ['Gio', 'GLib', 'Gly', 'GObject', 'St', 'Main', 'MessageTray', 'NotificationDaemon', 'global',
            'wrapNotificationAddAction', 'HIDDEN_PHONE_CODE_BODY', 'isHiddenPhoneNotification', 'phoneNotificationApp',
            'findPhoneNotificationLink', 'canOpenQuickShareLink', 'styleNotificationCardAction',
            'addOverflowButton', 'removeEmptyNotificationButtonRow', 'holdStable', 'console'],
        [fakeGio, glib, {Loader: {new_for_bytes: () => loader}}, GObject, st, main,
            {Notification: BaseNotification, NotificationDestroyedReason, Urgency}, {GtkNotificationDaemonAppSource: Source}, shellGlobal,
            wrapNotificationAddAction, HIDDEN_PHONE_CODE_BODY, isHiddenPhoneNotification, phoneNotificationApp,
            findPhoneNotificationLink, canOpenQuickShareLink,
            styleNotificationCardAction, addOverflowButton, removeEmptyNotificationButtonRow, holdStable,
            {warn: message => warnings.push(message)}], 'PhoneNotifications');
    // This is Andromeda's existing per-instance tray wrapper, capturing stock.
    const stockAdd = own.addNotification;
    let resized = 0;
    own.addNotification = function (...args) { resized++; return stockAdd.apply(this, args); };
    const trayWrapper = own.addNotification;
    const settings = new ObjectSignals();
    let silent = false;
    settings.get_boolean = key => {
        assert(key === 'phone-silent', 'PhoneNotifications reads the Silent setting');
        return silent;
    };
    const feature = new featureClass(settings);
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
    assert([...entry.clutter_text.signals.values()].some(signal =>
        signal.name === 'key-focus-out' && signal.flags === GObject.ConnectFlags.AFTER),
    'reply releases input-method focus before becoming noneditable');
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
    setKeyFocus(null);
    assert(!entry.clutter_text.editable && !feature._editing.size, 'reply releases input focus and banner timer');
    entry.grab_key_focus();
    notification.removeAction(notification.actions[0]);
    assert(replyBox.destroyed && !keyFocus && !feature._editing.size,
        'removing a focused reply drops IM focus and releases the banner timer');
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

    const postSilent = (source, id, urgency = Urgency.NORMAL) => {
        const item = Object.assign(new Notification(id, source), {urgency, acknowledged: false});
        item.addAction('Open', () => {});
        let bannerUrgency;
        const signal = source.connect('notification-request-banner', (_source, notification) => {
            if (notification === item)
                bannerUrgency = notification.urgency;
        });
        source.addNotification(item);
        source.disconnect(signal);
        assert(bannerUrgency === item.urgency, 'the urgency is set before the source requests a banner');
        return item;
    };
    now += 1500 * 1000;
    silent = true;
    settings.emit('changed::phone-silent');
    const quiet = postSilent(own, 'device|silent-message|12345678-1234-4123-8123-123456789abc');
    const update = postSilent(own, 'device|silent-message|12345678-1234-4123-8123-123456789abd');
    assert(quiet.urgency === Urgency.LOW && update.urgency === Urgency.LOW && !update.acknowledged && buzzes === 4 &&
        update.actions.map(action => action.label).join(',') === 'Open,Reply',
    'Silent applies to arrivals and updates before banner and buzz processing, preserving unread and actions');
    assert(notificationSound(update, {notificationSounds: true, eventSounds: true, showBanners: true,
        alreadySeen: false, now: 10000, lastSound: -Infinity}) === null, 'Silent urgency suppresses the sound');
    assert(postSilent(own, 'device|call', Urgency.CRITICAL).urgency === Urgency.CRITICAL && buzzes === 5 &&
        postSilent(own, 'device|pair-request').urgency === Urgency.NORMAL &&
        postSilent(own, 'phone-status').urgency === Urgency.NORMAL &&
        postSilent(other, 'device|other-app').urgency === Urgency.NORMAL && buzzes === 5,
    'Silent leaves calls, pairing, local phone status and other apps alone');
    now += 1500 * 1000;
    silent = false;
    settings.emit('changed::phone-silent');
    assert(update.urgency === Urgency.LOW && !update.acknowledged && buzzes === 5 &&
        postSilent(own, 'device|after-silent').urgency === Urgency.NORMAL && buzzes === 6,
    'turning Silent off only restores urgency and buzz for the next arrival');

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
        !own.signals.size && !other.signals.size && !tray.signals.size && !settings.signals.size,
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

    own.notifications.length = other.notifications.length = 0;
    class LinkNotification extends Notification {
        addAction(label, callback) {
            const action = super.addAction(label, () => {
                callback();
                this.destroy();
            });
            action.callback = callback;
            return action;
        }
    }
    const uri = 'https://www.example.com/a';
    const openAction = item => item.actions.find(action => action.label.startsWith('Open '));
    const makeLink = (id, body = uri) => Object.assign(new LinkNotification(id, own), {body});
    const post = (id, body) => {
        const item = makeLink(id, body);
        own.addNotification(item);
        return item;
    };
    const stockLabels = view => view._buttonBox.children.map(button => button.label);
    const viewRows = view => view.area.children.map(row => row.children.map(button => button.label).join(','));
    const copyClass = load(root, 'features/copyCode.js',
        ['St', 'Main', 'GLib', 'FdoNotificationDaemonSource', 'GtkNotificationDaemonAppSource', 'findCode',
            'wrapNotificationAddAction', 'addOverflowButton', 'removeEmptyNotificationButtonRow', 'holdStable',
            'styleNotificationCardAction', 'HIDDEN_PHONE_CODE_BODY', 'isHiddenPhoneNotification'],
        [st, main, glib, class {}, Source, findCode, wrapNotificationAddAction, addOverflowButton,
            removeEmptyNotificationButtonRow, holdStable, styleNotificationCardAction, HIDDEN_PHONE_CODE_BODY,
            isHiddenPhoneNotification], 'CopyCodeFeature');
    const copy = new copyClass();

    copy.enable();
    const copyFirst = post('device|copy-first', `Your sign-in code is 482913. See ${uri}`);
    copyFirst.addAction('Phone action', () => {});
    const copyView = new Message(copyFirst);
    flushIdles();
    feature.enable();
    flushIdles();
    const copyFirstOpen = openAction(copyFirst);
    const openButton = copyView._actions.get(copyFirstOpen);
    assert(stockLabels(copyView).join(',') === 'Copy 482913,Open example.com,Phone action' &&
        openButton.accessibleName === 'Open link to example.com' && !openButton.primary && openButton.can_focus,
    'Open is focusable and secondary between the existing Copy and phone actions');
    const latePhoneAction = copyFirst.addAction('Late phone action', () => {});
    flushIdles();
    assert(viewRows(copyView).join('|') === 'Copy 482913|Open example.com|Phone action,Late phone action',
        'a late fourth action moves Open and Copy to overflow in the right order');
    const copyNewView = new Message(copyFirst);
    assert(viewRows(copyNewView).join('|') === viewRows(copyView).join('|'), 'new views preserve overflow order');
    copyFirst.removeAction(latePhoneAction);
    flushIdles();
    assert(stockLabels(copyView).join(',') === 'Copy 482913,Open example.com,Phone action' &&
        copyView.area === copyView._buttonBox, 'dropping below overflow capacity restores the stock row');
    copyFirst.removeAction(copyFirst.actions.find(action => action.label === 'Phone action'));
    copyFirst.body = 'Your sign-in code is 482913.';
    copyFirst.emit('notify::body');
    flushIdles();
    assert(stockLabels(copyView).join() === 'Copy 482913', 'removing Open preserves the Copy chip');

    copy.disable();
    assert(!copyView.area && !copyNewView.area, 'Copy still removes its empty stock rows after Open is removed');
    const openFirst = post('device|open-first', `Your sign-in code is 482913. See ${uri}`);
    openFirst.addAction('Phone action', () => {});
    const openView = new Message(openFirst);
    copy.enable();
    flushIdles();
    assert(stockLabels(openView).join(',') === 'Copy 482913,Open example.com,Phone action',
        'a late Copy button moves in front of Open');
    copy.disable();
    flushIdles();
    const overflow = makeLink('device|overflow');
    for (let i = 1; i <= 3; i++)
        overflow.addAction(`Phone action ${i}`, () => {});
    const overflowView = new Message(overflow);
    own.addNotification(overflow);
    assert(viewRows(overflowView).join('|') === 'Open example.com|Phone action 1,Phone action 2,Phone action 3',
        'Open gets the leading overflow row when stock already has three buttons');
    const replyWithLink = post('device|with-reply|12345678-1234-4123-8123-123456789abc');
    const replyView = new Message(replyWithLink);
    assert(replyView._buttonBox.children[0] === replyView._actions.get(openAction(replyWithLink)) &&
        replyView._buttonBox.children[1] === replyView._actions.get(replyWithLink.actions[0]), 'Open precedes Reply');
    const clearedOpen = openAction(replyWithLink);
    replyWithLink.clearActions();
    flushIdles();
    assert(replyWithLink.actions.length === 1 && openAction(replyWithLink) !== clearedOpen && openAction(replyWithLink),
        'stock action clearing alone restores exactly one Open action');

    for (const item of [makeLink('device|pair-request'), makeLink('device|call'),
        Object.assign(makeLink('device|hidden', HIDDEN_PHONE_CODE_BODY), {title: uri}),
        Object.assign(new LinkNotification('device|local', other), {body: uri}), makeLink('phone-link-local')]) {
        item.source.addNotification(item);
        assert(!openAction(item) && !Object.hasOwn(item, 'activate'), 'excluded and computer cards have no link affordance');
    }

    const updated = post('device|updated');
    const updateView = new Message(updated);
    const oldAction = openAction(updated);
    updated.title = 'Updated title';
    updated.emit('notify::title');
    updated.clearActions();
    updated.addAction('Phone action', () => {});
    updated.body = `https://${'a'.repeat(31)}.example/a`;
    updated.emit('notify::body');
    assert(idles.size === 1, 'title, body and stock action clearing share a single rescan');
    flushIdles();
    const updatedAction = openAction(updated);
    assert(updated.actions.length === 2 && updatedAction !== oldAction && updatedAction.label === 'Open link' &&
        updateView._actions.get(updatedAction).accessibleName === `Open link to ${'a'.repeat(31)}.example`,
    'the repost replaces the old button and retains the long host in its accessible name');
    const removedActivate = updated.activate.bind(updated);
    updated.body = 'Plain notification';
    updated.emit('notify::body');
    flushIdles();
    assert(!openAction(updated) && !Object.hasOwn(updated, 'activate') && stockLabels(updateView).join() === 'Phone action',
        'removing a link removes its action and instance override');
    oldAction.callback();
    assert(!launches.length && !updated.destroyed, 'the old callback does nothing after its link is removed');
    removedActivate();
    assert(stockOpens === 1 && !launches.length && updated.destroyed === NotificationDestroyedReason.DISMISSED,
        'a retained activation invokes stock after link removal');
    const plain = post('device|plain', 'A plain notification');
    plain.activate();
    assert(stockOpens === 2 && !launches.length, 'a plain card keeps stock activation');

    const locked = post('device|locked');
    const lockedButton = post('device|locked-button');
    sessionMode.currentMode = 'unlock-dialog';
    openAction(locked).callback();
    assert(!launches.length && !locked.destroyed, 'the Open callback does nothing while locked');
    openAction(lockedButton).activate();
    assert(!launches.length && lockedButton.destroyed === NotificationDestroyedReason.DISMISSED,
        'the Open action uses stock dismissal while locked without launching');
    locked.activate();
    assert(stockOpens === 3 && !launches.length && locked.destroyed === NotificationDestroyedReason.DISMISSED,
        'the card uses stock activation while locked');
    sessionMode.currentMode = 'user';

    const byCard = post('device|by-card');
    let activated = 0;
    byCard.connect('activated', () => activated++);
    const beforeCard = sent.length;
    const expanded = [];
    let stackCollapsed = true;
    feature.expandPhoneStack = notification => {
        expanded.push(notification);
        return notification === byCard && stackCollapsed;
    };
    byCard.activate();
    assert(expanded.length === 1 && expanded[0] === byCard && !launches.length && !byCard.destroyed,
        'activating the face of a collapsed stack expands it');
    tray._banner = {mapped: true, notification: byCard};
    byCard.activate();
    assert(expanded.length === 2 && expanded[1] === byCard && !launches.length && !byCard.destroyed,
        'a collapsed tray stack expands even when its notification has a mapped banner');
    stackCollapsed = false;
    byCard.activate();
    tray._banner = null;
    assert(expanded.length === 3 && expanded[2] === byCard &&
        launches.length === 1 && launches[0].uri === uri && launches[0].context === launchContext &&
        launches[0].cancellable === null && stockOpens === 3 && activated === 1 &&
        byCard.destroyed === NotificationDestroyedReason.DISMISSED && sent.length === beforeCard + 1 &&
        sent.at(-1)[4].deep_unpack()[1][0].deep_unpack()[1] === 'closeNotification',
    'a linked card launches once, skips the application, and dismisses the phone notification');
    launches[0].callback(null, true);
    const byButton = post('device|by-button');
    const buttonView = new Message(byButton);
    buttonView._actions.get(openAction(byButton)).emit('clicked');
    assert(launches.length === 2 && launches[1].uri === uri && byButton.destroyed === NotificationDestroyedReason.DISMISSED &&
        sent.length === beforeCard + 2, 'the Open button shares the launch and stock dismissal');
    launches[1].callback(null, false);
    assert(warnings.join() === 'andromeda: Phone Link could not open a link', 'launch failures log only the fixed message');

    const pendingDestroy = post('device|pending-destroy');
    pendingDestroy.emit('notify::body');
    pendingDestroy.destroy(NotificationDestroyedReason.REPLACED);
    assert(!idles.size && !Object.hasOwn(pendingDestroy, 'activate'), 'destroy cancels idle and clears the override');
    const pendingDisable = post('device|pending-disable|12345678-1234-4123-8123-123456789abc');
    const disableView = new Message(pendingDisable);
    const disableRow = disableView._buttonBox;
    assert(disableRow.get_n_children() === 2 && focusGroups.has(disableRow),
        'the Open and Reply card has a registered button row before disable');
    const retainedActivate = pendingDisable.activate.bind(pendingDisable);
    pendingDisable.emit('notify::body');
    feature.disable();
    assert(!disableView._buttonBox && !disableView.area && !focusGroups.has(disableRow),
        'disable removes the Open and Reply row and its focus group');
    assert(!idles.size && feature.expandPhoneStack === null && !openAction(pendingDisable) && !Object.hasOwn(pendingDisable, 'activate') &&
        overflowView.area === overflowView._buttonBox && !openAction(openFirst),
    'disable clears pending rescans, the stack hook, actions and card overrides');
    retainedActivate();
    assert(stockOpens === 4 && launches.length === 2, 'a retained activation falls back to stock after disable');
    print('Phone links: placement with Copy and Reply, overflow, updates, stack expansion, launch, dismissal and cleanup PASS');
}
