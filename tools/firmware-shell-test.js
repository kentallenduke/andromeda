// Run with G_DEBUG=fatal-warnings gjs -m tools/firmware-shell-test.js.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {io} from '../lib/appColors.js';
import * as firmware from '../lib/firmwareUpdates.js';

const LAST = 'firmware-last-check';
const NOTIFIED = 'firmware-update-notified';
const PROPERTIES = 'org.freedesktop.DBus.Properties';
const DAY = firmware.FIRMWARE_CATALOG_INTERVAL;
const read = path => new TextDecoder().decode(Gio.File.new_for_uri(import.meta.url).get_parent()
    .resolve_relative_path(path).load_contents(null)[1]);
const code = read('../features/firmwareUpdates.js').replace(/^import[^;]+;\n/gm, '').replace('export class', 'return class');
const build = new Function('Gio', 'GLib', 'Main', 'MessageTray', 'io', 'console', ...Object.keys(firmware), code);
const variant = (signature, value) => new GLib.Variant(signature, value);
const parse = (signature, value) => GLib.Variant.parse(new GLib.VariantType(signature), value, null, null);
const drain = () => new Promise(resolve => GLib.idle_add_once(GLib.PRIORITY_DEFAULT_IDLE, resolve));
let assertions = 0;

function assert(ok, description) {
    if (!ok)
        throw new Error(description);
    assertions++;
}

class Signals {
    constructor() {
        this.handlers = [];
    }

    connectObject(...args) {
        const owner = args.pop();
        for (let i = 0; i < args.length; i += 2)
            this.handlers.push({signal: args[i], callback: args[i + 1], owner});
    }

    disconnectObject(owner) {
        this.handlers = this.handlers.filter(handler => handler.owner !== owner);
    }

    emit(signal, ...args) {
        for (const handler of this.handlers.filter(item => item.signal === signal))
            handler.callback(this, ...args);
    }
}

class Settings extends Signals {
    constructor(last) {
        super();
        this.values = {[LAST]: last, [NOTIFIED]: [], 'prefs-initial-page': ''};
        this.writes = [];
    }

    set(key, value) {
        this.writes.push([key, value]);
        if (this.values[key] !== value) {
            this.values[key] = value;
            this.emit(`changed::${key}`);
        }
    }

    get_int64(key) { return this.values[key]; }
    get_strv(key) { return this.values[key]; }
    set_int64(key, value) { this.set(key, value); }
    set_strv(key, value) { this.set(key, value); }
    set_string(key, value) { this.set(key, value); }
}

class Source extends Signals {
    constructor(fields) {
        super();
        Object.assign(this, fields);
        this.notifications = [];
    }

    addNotification(notification) {
        this.notifications.push(notification);
    }

    destroy() {
        this.destroying = true;
        for (const notification of [...this.notifications])
            notification.destroy();
        this.emit('destroy');
    }
}

class Notification extends Signals {
    constructor(fields) {
        super();
        Object.assign(this, fields);
        this.actions = [];
    }

    addAction(label, activate) {
        this.actions.push({label, activate});
    }

    destroy() {
        const {source} = this;
        source.notifications.splice(source.notifications.indexOf(this), 1);
        this.emit('destroy');
        if (!source.destroying && !source.notifications.length)
            source.destroy();
    }
}

const devices = parse('(aa{sv})', `([{'DeviceId': <'mouse'>, 'Name': <'Mouse'>,
    'Flags': <uint64 32>, 'Problems': <uint64 4>, 'Icon': <['input-mouse-symbolic']>},
    {'DeviceId': <'headset'>, 'Name': <'Headset'>, 'Flags': <uint64 34>},
    {'DeviceId': <'internal'>, 'Name': <'Internal'>, 'Flags': <uint64 197032573957375297>}],)`);
const remotes = stale => parse('(aa{sv})', `([{'Type': <uint32 1>, 'Flags': <uint64 0>,
    'ModificationTime': <uint64 18446744073709551615>}, {'Type': <uint32 1>,
    'Flags': <uint64 ${Number(stale)}>, 'ModificationTime': <uint64 1>}],)`);
const release = (version, urgency) => variant('(aa{sv})', [[{
    Version: variant('s', version), Urgency: variant('u', urgency), AppstreamId: variant('s', 'com.example.Mouse'),
}]]);
const dbusError = name => Gio.DBusError.new_for_dbus_error(name, 'Fixture D-Bus error');

function fixture(last = 0) {
    const timers = new Map(), subscriptions = new Map();
    const calls = [], sources = [], opened = [], messages = [];
    const settings = new Settings(last);
    const sessionMode = new Signals(), screenShield = new Signals();
    const main = {sessionMode, screenShield, messageTray: {
        admit: true,
        add(source) {
            if (this.admit) {
                sources.push(source);
                source.connectObject('destroy', () => sources.splice(sources.indexOf(source), 1), this);
            }
        },
        getSources: () => sources,
        contains: source => sources.includes(source),
    }};
    const state = {now: 200000, mono: 0, stale: false, offer: release('2.0', 4), headsetOffer: null,
        status: 1, featureFlags: 0, hold: '', blocked: null, errors: {}, busError: null, refreshError: null, killed: 0};
    let timerId = 0, subscriptionId = 0;
    const time = Object.assign(Object.create(GLib), {
        get_real_time: () => state.now * GLib.USEC_PER_SEC,
        get_monotonic_time: () => state.mono * GLib.USEC_PER_SEC,
        dgettext: (domain, text) => domain === 'gnome-software' ? `Translated ${text}` : text,
        timeout_add(_priority, ms, callback) {
            timers.set(++timerId, {due: state.mono + ms / 1000, callback});
            return timerId;
        },
        source_remove: id => assert(timers.delete(id), 'removes a live timer'),
    });
    function reply(name, token, deliver) {
        assert(token instanceof Gio.Cancellable && !token.is_cancelled(), `${name} uses a live cancellable`);
        calls.push(name);
        if (state.hold === `${name}:${calls.filter(call => call === name).length}`)
            state.blocked = {token, deliver};
        else
            deliver();
    }
    const finish = result => {
        if (result instanceof Error || result instanceof GLib.Error)
            throw result;
        return result;
    };
    const bus = {
        signal_subscribe(name, iface, signal, _path, _arg, _flags, callback) {
            subscriptions.set(++subscriptionId, {name, iface, signal, callback});
            return subscriptionId;
        },
        signal_unsubscribe(id) {
            assert(subscriptions.delete(id), 'unsubscribes a live handler');
        },
        call(name, path, _iface, method, params, _type, flags, timeout, token, callback) {
            assert(name === firmware.FIRMWARE_DBUS && path === '/' && flags === Gio.DBusCallFlags.NONE &&
                timeout === 60000 && method !== 'Install', 'timed D-Bus checks never install firmware');
            let result;
            switch (method) {
            case 'Get':
                result = variant('(v)', [variant('u', state.status)]);
                break;
            case 'SetFeatureFlags':
                assert(params.get_type_string() === '(t)' && params.get_child_value(0).get_uint64() === 656,
                    'Shell sets the three fwupd feature flags as a uint64');
                state.featureFlags = params.get_child_value(0).get_uint64();
                result = variant('()', []);
                break;
            case 'GetRemotes':
                result = remotes(state.stale);
                break;
            case 'GetDevices':
                result = devices;
                break;
            case 'GetUpgrades': {
                const [id] = params.deepUnpack();
                assert(id === 'mouse' || id === 'headset', 'internal firmware is excluded before GetUpgrades');
                result = id === 'mouse' ? (state.featureFlags & 512 ? state.offer : dbusError(`${name}.NothingToDo`))
                    : state.headsetOffer || dbusError(`${name}.NotSupported`);
                break;
            }
            }
            reply(method, token, () => callback(bus, state.errors[`${method}:${count(method)}`] || result));
        },
        call_finish: finish,
    };
    const gio = Object.assign(Object.create(Gio), {
        bus_get(_type, token, callback) {
            reply('connect', token, () => callback(null, state.busError || bus));
        },
        bus_get_finish: finish,
        Subprocess: {new(argv) {
            assert(argv.join(' ') === 'fwupdmgr refresh --no-remote-check --json', 'uses the read-only refresh command');
            const process = {
                wait_check_async(token, callback) {
                    reply('refresh', token, () => callback(process, state.refreshError || true));
                },
                wait_check_finish: finish,
                force_exit() { state.killed++; },
            };
            return process;
        }},
    });
    const Feature = build(gio, time, main, {Source, Notification, Urgency: {NORMAL: 1}, PrivacyScope: {SYSTEM: 2}},
        io, {debug: message => messages.push(message)}, ...Object.values(firmware));
    const feature = new Feature({openPreferences() { opened.push(settings.values['prefs-initial-page']); }}, settings);
    feature._networkState = () => ({online: true, metered: false});
    const signal = (event, args = null, iface = firmware.FIRMWARE_DBUS, name = firmware.FIRMWARE_DBUS) => {
        for (const sub of subscriptions.values()) {
            if (sub.name === name && (!sub.iface || sub.iface === iface) && (!sub.signal || sub.signal === event))
                sub.callback(bus, name, '/', iface, event, args);
        }
    };
    const lock = locked => {
        screenShield.locked = locked;
        screenShield.emit('locked-changed');
        sessionMode.isLocked = locked;
        sessionMode.emit('updated');
    };
    const advance = async (seconds, wall = seconds) => {
        state.mono += seconds;
        state.now += wall;
        for (const [id, timer] of timers) {
            if (timer.due <= state.mono) {
                timers.delete(id);
                timer.callback();
                await drain();
            }
        }
    };
    const count = name => calls.filter(call => call === name).length;
    return {feature, main, settings, state, sources, subscriptions, opened, timers, calls, count, signal, lock, advance, messages};
}

{
    const {feature, settings, state, count, signal, lock, advance, timers, calls} = fixture(199995);
    feature.enable();
    await drain();
    assert(!count('Get') && timers.size === 1, 'subscribing leaves fwupd alone and arms one timer');
    await advance(59);
    assert(!count('Get'), 'no check in the first 59 seconds');
    await advance(1);
    assert(count('GetDevices') === 1 && settings.values[LAST] === 200060, 'startup check finishes at 60 seconds');
    assert(feature._notification && calls.slice(1, 5).join() === 'Get,SetFeatureFlags,GetRemotes,GetDevices',
        'registers features before reading the catalog and sees the critical offer for a device with problems');
    state.featureFlags = 0; // The daemon lost the sender's flags on restart.
    settings.set(LAST, state.now - DAY + 30);
    await advance(29);
    assert(count('Get') === 1, 'page timestamp re-arms to its 24 hour mark');
    await advance(1);
    assert(count('Get') === 2 && count('SetFeatureFlags') === 2 && feature._notification,
        'the daily check registers its features again after a daemon restart');
    settings.set(LAST, state.now + 300);
    await advance(0.01, 0);
    assert(count('Get') === 3, 'a timestamp in the future is due now');
    lock(true);
    assert(!timers.size, 'locking removes the daily timer');
    await advance(0, DAY + 15);
    signal('PrepareForSleep', variant('(b)', [false]), 'org.freedesktop.login1.Manager', 'org.freedesktop.login1');
    await advance(0.01, 0);
    assert(count('Get') === 3, 'resume never checks while locked');
    lock(false);
    await advance(59);
    assert(count('Get') === 3, 'unlock first gives the network 60 seconds');
    await advance(1);
    assert(count('Get') === 4, 'then runs the overdue check');
    await advance(0, DAY);
    signal('PrepareForSleep', variant('(b)', [true]), 'org.freedesktop.login1.Manager', 'org.freedesktop.login1');
    await advance(0.01, 0);
    assert(count('Get') === 4, 'the sleep signal leaves the daily timer alone');
    signal('PrepareForSleep', variant('(b)', [false]), 'org.freedesktop.login1.Manager', 'org.freedesktop.login1');
    await advance(59);
    assert(count('Get') === 4, 'resume first gives the network 60 seconds');
    await advance(1);
    assert(count('Get') === 5, 'resume resets the monotonic timer using wall time');
    feature.disable();
}

{
    const {feature, settings, state, count, advance} = fixture();
    settings.set(LAST, state.now + DAY);
    feature.enable();
    await drain();
    await advance(59);
    assert(!count('Get'), 'a wrong clock at sign-in keeps the startup wait');
    await advance(1);
    assert(count('GetDevices') === 1, 'then the startup check runs');
    feature.disable();
}

{
    const {feature, settings, state, count, advance} = fixture();
    feature.enable();
    await drain();
    await advance(30);
    settings.set(LAST, state.now);
    await advance(29);
    assert(!count('Get'), 'a page check at sign-in keeps the startup wait');
    await advance(1);
    assert(count('GetDevices') === 1 && feature._notification && settings.values[LAST] === state.now,
        'the Shell still checks and posts at 60 seconds after sign-in');
    await advance(DAY - 1);
    assert(count('GetDevices') === 1, 'the Shell check schedules the next daily check');
    await advance(1);
    assert(count('GetDevices') === 2, 'the next daily check runs at 24 hours');
    feature.disable();
}

{
    const {feature, state, count, signal, advance, settings} = fixture();
    state.stale = true;
    state.refreshError = new Error('Fixture refresh failed');
    state.hold = 'refresh:1';
    feature.enable();
    await drain();
    await advance(60);
    assert(state.blocked && !settings.values[LAST], 'waiting for refresh does not save a completed check');
    for (const event of ['DeviceAdded', 'DeviceRemoved', 'DeviceChanged', 'Changed'])
        signal(event);
    state.blocked.deliver();
    await drain();
    assert(count('GetDevices') === 1 && settings.values[LAST] && feature._notification,
        'refresh failure still checks devices and posts');
    state.stale = false;
    await advance(305);
    assert(count('GetDevices') === 1 && count('refresh') === 1, 'ignores device and catalog signals during its own refresh');
    signal('DeviceRequest');
    await advance(11);
    assert(count('GetDevices') === 1, 'ignores unrelated fwupd signals');
    signal('DeviceAdded');
    await advance(5);
    signal('Changed');
    await advance(9);
    assert(count('GetDevices') === 1, 'catalog changes reset the 10 second debounce');
    await advance(1);
    assert(count('GetDevices') === 2, 'checks after 10 quiet seconds');
    signal('DeviceRemoved');
    await advance(299);
    assert(count('GetDevices') === 2, 'device changes wait out the 5 minute limit');
    await advance(1);
    assert(count('GetDevices') === 3, 'one delayed check runs at the end of the limit');
    feature.disable();
}

{
    const {feature, state, count, signal, advance, settings} = fixture();
    state.status = 5;
    feature.enable();
    await drain();
    await advance(60);
    assert(!count('GetRemotes') && !settings.values[LAST], 'a busy daemon skips the check and timestamp');
    state.status = 1;
    state.hold = 'GetRemotes:1';
    signal('DeviceChanged');
    await advance(300);
    signal('PropertiesChanged', variant('(sa{sv}as)', [firmware.FIRMWARE_DBUS, {Status: variant('u', 5)}, []]), PROPERTIES);
    state.blocked.deliver();
    await drain();
    assert(!count('GetDevices') && !settings.values[LAST], 'an install starting mid-check skips remaining reads');
    signal('DeviceChanged');
    await advance(300);
    assert(count('GetDevices') === 1 && settings.values[LAST], 'next device change retries once the daemon is idle');
    feature.disable();
}

{
    const {feature, settings, state, count, advance} = fixture();
    state.status = 5;
    feature.enable();
    await drain();
    await advance(60);
    await advance(59);
    assert(count('Get') === 1 && !settings.values[LAST], 'a busy daemon is left alone for a minute');
    state.status = 1;
    await advance(1);
    assert(count('GetDevices') === 1 && settings.values[LAST], 'the sign-in check then runs without waiting for a device or the next day');
    await advance(600);
    assert(count('GetDevices') === 1, 'and goes back to the daily schedule');
    feature.disable();
}

{
    const {feature, main, settings, state, sources, opened, signal, advance, subscriptions, timers} = fixture();
    const software = {_appId: 'org.gnome.Software', notifications: [{
        id: 'updates-available', title: 'Translated Critical Updates Ready to Install',
    }]};
    sources.push(software);
    feature.enable();
    await drain();
    await advance(60);
    assert(!feature._notification && !settings.values[NOTIFIED].length && sources.includes(software),
        'a translated critical Software notice suppresses posting and remembering');
    software.notifications[0]._andromedaOsUpdateSilenced = true;
    software.notifications[0].acknowledged = true;
    signal('Changed');
    await advance(300);
    const notification = feature._notification;
    assert(notification?.title === 'Critical firmware update' && notification.gicon.get_names()[0] === 'input-mouse-symbolic' &&
        notification.urgency === 1 && notification.privacyScope === 2 && !notification.isTransient &&
        settings.values[NOTIFIED].join() === 'com.example.Mouse:2.0', 'a silenced critical Software notice allows posting and remembering');
    notification.actions[0].activate();
    notification.emit('activated');
    assert(opened.join() === 'about/firmware-updates,about/firmware-updates', 'action and card open the firmware page');
    signal('DeviceChanged');
    await advance(300);
    assert(feature._notification === notification, 'the same offer does not post twice');
    state.offer = release('3.0', 3);
    signal('DeviceChanged');
    await advance(300);
    assert(!feature._notification && sources.length === 1 && sources[0] === software, 'no critical update withdraws only our notice');
    state.offer = release('3.0', 4);
    main.messageTray.admit = false;
    signal('Changed');
    await advance(300);
    assert(settings.values[NOTIFIED].join() === 'com.example.Mouse:2.0', 'does not remember a notice that could not enter the tray');
    feature.disable();
    assert(!feature._notification && sources.length === 1 && !subscriptions.size && !timers.size,
        'disable removes the notice, source, subscriptions and timer');
}

{
    const {feature, state, count, advance, settings, messages} = fixture();
    state.errors['GetRemotes:1'] = dbusError(`${firmware.FIRMWARE_DBUS}.Internal`);
    state.errors['GetUpgrades:1'] = dbusError(`${firmware.FIRMWARE_DBUS}.NotFound`);
    state.headsetOffer = release('2.0', 4);
    feature.enable();
    await drain();
    await advance(60);
    assert(!count('refresh') && messages.some(message => message.startsWith('Firmware remotes unavailable:')),
        'a failed remote read logs at debug level and uses the current catalog');
    assert(count('GetUpgrades') === 2 && settings.values[LAST] === state.now && feature._notification?.body.includes('Headset'),
        'skips the vanished mouse and posts the remaining critical update');
    feature.disable();
}

{
    for (const phase of ['SetFeatureFlags:1', 'Get:2', 'GetDevices:1', 'GetUpgrades:1']) {
        const {feature, state, count, signal, advance, settings} = fixture();
        state.stale = phase === 'Get:2';
        state.errors[phase] = dbusError('org.freedesktop.DBus.Error.NoReply');
        feature.enable();
        await drain();
        await advance(60);
        assert(!settings.values[LAST] && !feature._notification, `a failure at ${phase} leaves the check unfinished`);
        state.stale = false;
        signal('DeviceChanged');
        await advance(300);
        assert(settings.values[LAST] === state.now && feature._notification && count('SetFeatureFlags') === 2,
            `a device signal retries after a failure at ${phase}`);
        feature.disable();
    }
}

{
    const {feature, state, count, signal, advance, settings} = fixture();
    feature.enable();
    await drain();
    await advance(60);
    assert(feature._notification, 'a critical offer is posted while the device is connected');
    state.errors['GetDevices:2'] = dbusError(`${firmware.FIRMWARE_DBUS}.NothingToDo`);
    signal('DeviceRemoved');
    await advance(300);
    assert(!feature._notification && settings.values[LAST] === state.now && count('GetUpgrades') === 2,
        'an empty device list withdraws the notice and records the check');
    feature.disable();
}

{
    for (const error of ['ServiceUnknown', 'Spawn.UnitMasked', 'NoReply']) {
        const {feature, state, count, signal, advance, settings, messages} = fixture();
        state.errors['Get:1'] = dbusError(`org.freedesktop.DBus.Error.${error}`);
        feature.enable();
        await drain();
        await advance(60);
        signal('Changed');
        await advance(DAY - 1);
        assert(count('Get') === 1 && !settings.values[LAST] && !feature._notification,
            `${error} is silent and defers retries to the next daily check`);
        await advance(1);
        assert(count('Get') === 2 && settings.values[LAST], `${error} retries at the daily deadline`);
        assert(messages.length === 1 && messages[0].startsWith("Couldn't check for firmware updates:"),
            'unavailable fwupd logs at debug level');
        feature.disable();
    }

    for (const phase of ['connect:1', 'connect:2', 'Get:1', 'SetFeatureFlags:1', 'GetRemotes:1', 'refresh:1', 'Get:2',
        'GetDevices:1', 'GetUpgrades:1', 'GetUpgrades:2']) {
        const {feature, main, state, calls, settings, advance, sources, subscriptions, timers} = fixture();
        state.hold = phase;
        state.stale = true;
        if (phase === 'connect:2')
            state.busError = new Error('The fixture bus is unavailable');
        feature.enable();
        await drain();
        state.busError = null;
        await advance(60);
        assert(state.blocked && !settings.values[LAST], `paused at ${phase}`);
        feature.disable();
        const callCount = calls.length;
        assert(state.blocked.token.is_cancelled(), `disable cancels ${phase}`);
        state.blocked.deliver();
        await drain();
        assert(calls.length === callCount && !settings.writes.length && !sources.length && !subscriptions.size &&
            !timers.size && [main.sessionMode, main.screenShield, settings].every(object => !object.handlers.length),
        `late completion at ${phase} leaves no work or state behind`);
        assert(state.killed === Number(phase === 'refresh:1'), 'only a refresh CLI started by our check can be terminated');
    }
}

{
    const {feature, state, count, settings, advance, lock} = fixture();
    state.hold = 'GetDevices:1';
    feature.enable();
    await drain();
    await advance(60);
    lock(true);
    assert(state.blocked.token.is_cancelled(), 'locking cancels a check in flight');
    state.blocked.deliver();
    await drain();
    assert(!settings.values[LAST] && !count('GetUpgrades'), 'lock blocks the rest of the check');
    lock(false);
    await advance(60);
    assert(settings.values[LAST] && count('GetDevices') === 2, 'unlock retries the cancelled overdue check');
    feature.disable();
}

print(`Firmware Shell tests passed (${assertions} checks)`);
