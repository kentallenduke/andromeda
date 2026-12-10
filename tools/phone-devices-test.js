// No display, session bus, daemon activation or real settings writes:
// gjs -m tools/phone-devices-test.js
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {PhoneDevices, PHONE_BUS_NAME, CONNECT_BUS_NAME, CONNECT_OBJECT_PATH, CONNECT_INTERFACE} from '../lib/phoneDevices.js';
import {PhoneService, PHONE_CONFLICT_NAMES, phoneConflict, installPhoneService, legacyType, legacyName} from '../lib/phoneService.js';
import {findConnectd, phoneLinkStatus, phoneFirewallHint, canInstallWithDnf, canInstallChromiumWithDnf} from '../lib/compatibility.js';
import {phoneShellTests} from './phone-shell-test.js';

let checks = 0;
function assert(condition, message) {
    if (!condition)
        throw new Error(message);
    checks++;
}
class Signals {
    constructor() { this.signals = new Map(); this.serial = 0; }
    connect(name, callback) { const id = ++this.serial; this.signals.set(id, {name, callback}); return id; }
    disconnect(id) { assert(this.signals.delete(id), 'disconnect an owned signal'); }
    emit(name, ...args) {
        for (const signal of [...this.signals.values()]) {
            if (signal.name === name)
                signal.callback(this, ...args);
        }
    }
}
const tick = () => new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, 10, () => {
    resolve(); return GLib.SOURCE_REMOVE;
}));
class Proxy extends Signals {
    constructor(properties) { super(); this.properties = properties; this.calls = []; }
    get_cached_property(key) { return this.properties[key] ?? null; }
    call(method, parameters, flags, _timeout, cancellable, done) {
        this.calls.push({method, parameters, flags, cancellable});
        if (['EnableFeature', 'DisableFeature'].includes(method)) {
            this.beforeFeature?.();
            const feature = parameters.deep_unpack()[0];
            const features = this.properties.Features.deep_unpack().filter(name => name !== feature);
            if (method === 'EnableFeature')
                features.push(feature);
            this.set('Features', 'as', features);
        }
        const reply = this.reply ?? (method === 'RequestPair' ? new GLib.Variant('(s)', ['AABBCCDD']) : null);
        if (this.defer === method)
            this.finish = (value = reply, error = null) => done(this, {reply: value, error});
        else
            done(this, {reply, error: this.error});
    }
    call_finish({reply, error}) { if (error) throw error; return reply; }
    set(key, signature, value) {
        this.properties[key] = new GLib.Variant(signature, value);
        this.emit('g-properties-changed', new GLib.Variant('a{sv}', {[key]: this.properties[key]}));
    }
}
const manager = new Signals();
manager.objects = [];
manager.owner = ':1.fake';
manager.get_objects = () => manager.objects;
manager.get_name_owner = () => manager.owner;
const root = new Proxy({DeviceName: new GLib.Variant('s', 'Computer')});
function device(id, name, type, paired = false) {
    const path = `${CONNECT_OBJECT_PATH}/device/${id}`;
    const proxy = new Proxy(Object.fromEntries(Object.entries({Id: id, Name: name, Type: type,
        Paired: paired, Connected: paired, Reachable: true, PairState: '', VerificationKey: ''})
        .map(([key, value]) => [key, new GLib.Variant(typeof value === 'boolean' ? 'b' : 's', value)])));
    proxy.g_name_owner = manager.owner;
    const object = {proxy, get_object_path: () => path,
        get_interface: iface => iface === `${CONNECT_INTERFACE}.Device` ? proxy : null};
    manager.objects.push(object);
    return object;
}
const unpaired = device('a', 'Aster', 'phone');
const paired = device('z', 'Zebra', 'phone', true);
const tablet = device('t', 'Atlas', 'tablet', true);
device('l', 'Laptop', 'laptop', true);
device('d', 'Desktop', 'desktop');
paired.proxy.set('Battery', '(bbi)', [true, true, 57]);
const adapter = new PhoneDevices();
let changes = 0;
adapter.connect('changed', () => changes++);
await adapter.enable({manager, root});
await tick();
assert(adapter.available && adapter.computerName === 'Computer', 'the ready model exposes its owner and computer name');
assert(adapter.list.map(item => item.id).join(',') === 't,z,a', 'phone/tablet only, paired first, then name');
let phone = adapter.list.find(item => item.id === 'z');
assert(!phone.quickShareTrusted, 'trust defaults off');
assert(!await adapter.setQuickShareTrusted('a', true), 'unpaired phones cannot be trusted');
assert(await adapter.setQuickShareTrusted('z', true), 'paired trust reports a successful write');
const trustCall = paired.proxy.calls.at(-1);
const [trustInterface, trustProperty, trustValue] = trustCall.parameters.deep_unpack();
assert(trustCall.method === 'org.freedesktop.DBus.Properties.Set' && trustInterface === `${CONNECT_INTERFACE}.Device` &&
    trustProperty === 'QuickShareTrusted' && trustValue.deep_unpack() &&
    trustCall.flags === Gio.DBusCallFlags.NO_AUTO_START, 'trust writes only the paired device property without activation');
paired.proxy.set('QuickShareTrusted', 'b', true);
assert(adapter.list.find(item => item.id === 'z').quickShareTrusted, 'trust reads daemon changes');
const paths = ['/tmp/one', '/tmp/two'];
const sendToken = new Gio.Cancellable();
paired.proxy.reply = new GLib.Variant('(s)', ['linked-id']);
assert(await adapter.prepareFiles('z', paths, manager.owner, sendToken) === 'linked-id', 'Device.PrepareFiles returns the transfer id');
const sendCall = paired.proxy.calls.at(-1);
assert(sendCall.method === 'PrepareFiles' && sendCall.parameters.get_type_string() === '(as)' &&
    JSON.stringify(sendCall.parameters.deep_unpack()) === JSON.stringify([paths]) &&
    sendCall.flags === Gio.DBusCallFlags.NO_AUTO_START && sendCall.cancellable === sendToken,
'Device.PrepareFiles sends the exact path array on the paired device proxy');
const beforeReplacement = paired.proxy.calls.length;
paired.proxy.g_name_owner = ':1.replacement';
assert(!await adapter.prepareFiles('z', paths, manager.owner, sendToken) && paired.proxy.calls.length === beforeReplacement,
    'the device proxy must still belong to the Quick Share owner before preparing');
paired.proxy.g_name_owner = manager.owner;
delete paired.proxy.reply;
paired.proxy.error = new Error('send failed');
assert(!await adapter.prepareFiles('z', paths, manager.owner, sendToken), 'a failed send reports no transfer id');
delete paired.proxy.error;
const beforeOffline = paired.proxy.calls.length;
paired.proxy.set('Connected', 'b', false);
assert(!await adapter.prepareFiles('z', paths, manager.owner, sendToken) && paired.proxy.calls.length === beforeOffline,
    'a reachable but disconnected device cannot send');
assert(!await adapter.prepareFiles('a', paths, manager.owner, sendToken) && !unpaired.proxy.calls.some(call => call.method === 'PrepareFiles'),
    'an unpaired device cannot send');
paired.proxy.set('Connected', 'b', true);
await tick();
phone = adapter.list.find(item => item.id === 'z');
assert(phone.path === `${CONNECT_OBJECT_PATH}/device/z` && phone.connected && phone.paired, 'list identity shape');
assert(phone.battery.level === 57 && phone.battery.charging && phone.battery.iconName === 'battery-good-charging-symbolic', 'Battery tuple');
assert(phone.mounted === false && phone.mountUri === null && phone.connectivityReport === null &&
    Object.keys(phone.actions).join() === 'ring,mount' && !phone.actions.mount, '1C-2 and unsupported capabilities remain absent');
assert(adapter.list.find(item => item.id === 'z') === phone, 'derived snapshots cached across repeated list reads');
const before = changes;
const pairStates = [];
const pairingSignal = adapter.connect('pairing-changed', () =>
    pairStates.push(adapter.list.find(item => item.id === 'a').pairing?.state ?? ''));
unpaired.proxy.set('PairState', 's', 'outgoing');
unpaired.proxy.set('PairState', 's', '');
assert(pairStates.join(',') === 'outgoing,' && changes === before,
    'pairing transitions are visible before the general change signal coalesces a quick refusal');
adapter.disconnect(pairingSignal);
for (let i = 0; i < 71; i++) paired.proxy.set('Name', 's', `Phone ${i}`);
unpaired.proxy.set('PairState', 's', 'incoming');
unpaired.proxy.set('VerificationKey', 's', 'AABBCCDD');
unpaired.proxy.emit('g-signal', ':1.fake', 'PairRequested', new GLib.Variant('(s)', ['AABBCCDD']));
paired.proxy.emit('g-signal', ':1.other', 'CallState', new GLib.Variant('(ss)', ['ringing', 'Other']));
paired.proxy.emit('g-signal', manager.owner, 'CallState', new GLib.Variant('(ss)', ['ringing', 'Fixture']));
assert(adapter.changeCounts['device:CallState'] === 1, 'only the Connect owner supplies CallState');
assert(changes === before, 'bus burst waits for idle');
await tick();
assert(changes === before + 1 && adapter.changeCounts['device:g-properties-changed'] >= 73, 'one changed per whole bus burst');
phone = adapter.list.find(item => item.id === 'a');
assert(!phone.connected && phone.reachable && phone.pairing.state === 'incoming' && phone.pairing.key === 'AABBCCDD', 'incoming PairState and key');
assert(adapter.acceptPair('a', 'DISPLAYED') && unpaired.proxy.calls.at(-1).method === 'AcceptPair' &&
    unpaired.proxy.calls.at(-1).parameters.deep_unpack()[0] === 'DISPLAYED', 'AcceptPair carries displayed key, never refreshed key');
adapter.cancelPair('a');
assert(unpaired.proxy.calls.at(-1).method === 'RejectPairKey' &&
    unpaired.proxy.calls.at(-1).parameters.deep_unpack()[0] === 'AABBCCDD', 'incoming cancel sends the cached key');
unpaired.proxy.set('PairState', 's', 'outgoing');
assert(adapter.list.find(item => item.id === 'a').pairing.state === 'outgoing', 'outgoing PairState');
const calls = unpaired.proxy.calls.length;
adapter.cancelPair('a');
assert(unpaired.proxy.calls.length === calls + 1 && unpaired.proxy.calls.at(-1).method === 'RejectPairKey' &&
    !adapter.list.find(item => item.id === 'a').pairing, 'outgoing cancellation reaches daemon and hides progress until properties change');
unpaired.proxy.set('PairState', 's', '');
unpaired.proxy.set('VerificationKey', 's', 'EEFF0011');
unpaired.proxy.set('PairState', 's', 'incoming');
assert(adapter.list.find(item => item.id === 'a').pairing.key === 'EEFF0011', 'new incoming request survives prior cancellation');
assert(adapter.pair('a') && unpaired.proxy.calls.at(-1).method === 'RequestPair', 'RequestPair routing');
const pairError = new Error('pairing already pending');
unpaired.proxy.error = pairError;
let failedPair;
adapter.pair('a', error => { failedPair = error; });
assert(failedPair === pairError, 'RequestPair D-Bus errors reach the panel owner');
const dbusError = Gio.DBusError.new_for_dbus_error('org.freedesktop.DBus.Error.Failed', 'pairing failed');
unpaired.proxy.error = dbusError;
for (const [method, state, args, expected] of [
    ['acceptPair', 'incoming', ['EEFF0011'], 'AcceptPair'],
    ['cancelPair', 'incoming', [], 'RejectPairKey'],
    ['cancelPair', 'outgoing', [], 'RejectPairKey'],
]) {
    unpaired.proxy.set('PairState', 's', state);
    const failures = [];
    assert(adapter[method]('a', ...args, error => failures.push(error)) &&
        unpaired.proxy.calls.at(-1).method === expected && failures.length === 1 && failures[0] === dbusError,
    `${expected} D-Bus errors reach the caller once for ${state} requests`);
}
unpaired.proxy.error = null;
const {proxy} = unpaired;
const pairing = () => adapter.list.find(item => item.id === 'a')?.pairing;
const pairState = (state, key) => {
    proxy.set('PairState', 's', state);
    proxy.set('VerificationKey', 's', key);
};
const lastCall = () => proxy.calls.at(-1);
const pairKey = key => new GLib.Variant('(s)', [key]);
const stale = Gio.DBusError.new_for_dbus_error('org.freedesktop.DBus.Error.Failed', 'request changed');
const unknown = Gio.DBusError.new_for_dbus_error('org.freedesktop.DBus.Error.UnknownMethod', 'No RejectPairKey');

pairState('', '');
const beforeIdleCancel = proxy.calls.length;
const beforeCancelFailed = adapter.changeCounts['device:cancel-failed'];
let cancelError;
assert(adapter.cancelPair('a', error => { cancelError = error; }) && proxy.calls.length === beforeIdleCancel &&
    !cancelError && adapter.changeCounts['device:cancel-failed'] === beforeCancelFailed,
    'empty key: cancelling an idle device succeeds without a bus call or failure update');
for (const state of ['incoming', 'outgoing']) {
    pairState(state, '');
    const beforeCancel = proxy.calls.length;
    assert(adapter.cancelPair('a') && proxy.calls.length === beforeCancel + 1 &&
        lastCall().method === 'RejectPair' && lastCall().parameters === null,
    `empty key: cancelling a pending ${state} request uses legacy RejectPair`);
}

pairState('incoming', 'ABCD1234');
proxy.defer = 'RejectPairKey';
assert(adapter.cancelPair('a', error => { cancelError = error; }, '1234ABCD') && lastCall().method === 'RejectPairKey' &&
    lastCall().parameters.deep_unpack()[0] === '1234ABCD', 'explicit Reject uses the rendered key after the cache changes');
const beforeLegacyStale = proxy.calls.length;
proxy.finish(null, unknown);
assert(proxy.calls.length === beforeLegacyStale && cancelError === unknown && pairing().key === 'ABCD1234',
    'a stale displayed key never falls back to rejecting the cached replacement on an older daemon');

pairState('', '');
proxy.defer = 'RequestPair';
adapter.pair('a');
const beforeEarlyCancel = proxy.calls.length;
assert(adapter.cancelPair('a', error => { cancelError = error; }) && proxy.calls.length === beforeEarlyCancel,
    'cancel before RequestPair replies waits without calling the daemon');
const finishPair = proxy.finish;
proxy.defer = 'RejectPairKey';
finishPair(pairKey('1234ABCD'));
assert(lastCall().method === 'RejectPairKey' && lastCall().parameters.deep_unpack()[0] === '1234ABCD',
    'the reply completes the early cancel with its key before any property publishes');
pairState('outgoing', '1234ABCD');
assert(!pairing(), 'the early cancellation masks its outgoing progress as soon as the properties arrive');
const finishStale = proxy.finish;
pairState('incoming', 'ABCD1234');
const beforeStale = proxy.calls.length;
finishStale(null, stale);
assert(pairing().key === 'ABCD1234' && cancelError === stale && proxy.calls.length === beforeStale,
    'request changed preserves the replacement, reports failure and never falls back');

for (const reply of [pairKey('1234ABCD'), new GLib.Variant('()', [])]) {
    pairState('', '');
    proxy.defer = 'RequestPair';
    adapter.pair('a');
    cancelError = null;
    assert(adapter.cancelPair('a', error => { cancelError = error; }), 'queue a cancel for the outgoing request');
    const finishEnded = proxy.finish;
    pairState('outgoing', '1234ABCD');
    pairState('', '');
    pairState('incoming', 'ABCD1234');
    const beforeEnded = proxy.calls.length;
    finishEnded(reply);
    assert(proxy.calls.length === beforeEnded && !cancelError && pairing().key === 'ABCD1234',
        `ended request drops its deferred cancel after replacement arrives (${reply.get_type_string()} reply)`);
}
proxy.defer = null;
adapter.cancelPair('a');
assert(lastCall().method === 'RejectPairKey' && lastCall().parameters.deep_unpack()[0] === 'ABCD1234',
    'an incoming rejection uses its cached key after the outgoing request ends');

pairState('', '');
proxy.defer = 'RequestPair';
adapter.pair('a');
assert(adapter.cancelPair('a', error => { cancelError = error; }), 'queue another outgoing cancel');
const finishSuperseded = proxy.finish;
adapter.pair('a');
const finishCurrent = proxy.finish;
const beforeSuperseded = proxy.calls.length;
finishSuperseded(new GLib.Variant('()', []));
assert(proxy.calls.length === beforeSuperseded && !cancelError,
    'a newer pair call drops the superseded request’s deferred cancel before legacy RejectPair can run');
proxy.defer = null;
finishCurrent(pairKey('ABCD1234'));
adapter.cancelPair('a');
assert(lastCall().method === 'RejectPairKey' && lastCall().parameters.deep_unpack()[0] === 'ABCD1234',
    'the superseded reply leaves the newer pair call’s own key available');

for (const reply of [pairKey('ABCD1234'), new GLib.Variant('()', [])]) {
    const legacy = reply.get_type_string() === '()';
    pairState('', '');
    proxy.reply = legacy ? reply : pairKey('1234ABCD');
    adapter.pair('a');
    delete proxy.reply;
    pairState('outgoing', '1234ABCD');
    adapter.cancelPair('a');

    proxy.defer = 'RequestPair';
    adapter.pair('a');
    const beforeCancel = proxy.calls.length;
    assert(adapter.cancelPair('a') && proxy.calls.length === beforeCancel, 'queue a cancel for the next request');
    pairState('', ''); // The previous cancellation publishes idle before this request is announced.
    proxy.finish(reply);
    assert(proxy.calls.length === beforeCancel + 1 && (legacy
        ? lastCall().method === 'RejectPair' && lastCall().parameters === null
        : lastCall().method === 'RejectPairKey' && lastCall().parameters.deep_unpack()[0] === 'ABCD1234'),
    `a stale idle update leaves the next request’s cancel queued (${reply.get_type_string()} reply)`);
    proxy.defer = null;
}

pairState('', '');
proxy.defer = null;
proxy.reply = pairKey('5678ABCD');
adapter.pair('a');
delete proxy.reply;
proxy.defer = 'RejectPairKey';
adapter.cancelPair('a');
assert(lastCall().method === 'RejectPairKey' && lastCall().parameters.deep_unpack()[0] === '5678ABCD',
    'a cancel after the reply uses the returned key while the property cache is still empty');
pairState('outgoing', '5678ABCD');
assert(!pairing(), 'outgoing progress is masked while the reject is pending');
assert(adapter.hasOutgoingPair('a', '5678ABCD') && !adapter.hasOutgoingPair('a', 'AABBCCDD'),
    'retry can identify only the matching outgoing request even while it is masked');
await tick();
const beforeUnmask = changes;
proxy.finish(null, stale);
assert(pairing().key === '5678ABCD', 'a failed reject immediately invalidates the masked snapshot');
await tick();
assert(changes === beforeUnmask + 1, 'a failed reject republishes the restored outgoing progress');

pairState('', '');
assert(!adapter.hasOutgoingPair('a', '5678ABCD'), 'retry sees when the masked request clears');
pairState('outgoing', 'AABBCCDD');
proxy.error = null;
adapter.cancelPair('a');
const finishKeyed = proxy.finish;
proxy.error = dbusError;
cancelError = null;
// Use a second cancellation to cover late failures without disturbing its mask.
adapter.cancelPair('a', error => { cancelError = error; });
const finishFallback = proxy.finish;
finishKeyed(null, dbusError);
assert(!pairing(), 'an older reject failure leaves a newer cancellation mask intact');
finishFallback(null, unknown);
assert(lastCall().method === 'RejectPair' && lastCall().parameters === null && cancelError === dbusError &&
    pairing().key === 'AABBCCDD', 'UnknownMethod falls back once and a legacy reject failure clears the mask and reports failure');
proxy.error = null;

pairState('', '');
proxy.defer = 'RequestPair';
adapter.pair('a');
adapter.cancelPair('a');
proxy.finish(new GLib.Variant('()', []));
assert(lastCall().method === 'RejectPair' && lastCall().parameters === null,
    'a legacy empty reply completes a deferred cancel directly with RejectPair');
proxy.defer = null;
pairState('', '');

assert(adapter.unpair('z') && paired.proxy.calls.at(-1).method === 'Unpair', 'Unpair routing');
assert(adapter.ring('z') && paired.proxy.calls.at(-1).method === 'Ring', 'Locate routing');
assert(!adapter.ring('a') && !adapter.ring('missing'), 'offline and absent Locate refused');
assert(adapter.refresh() && root.calls.at(-1).method === 'Refresh', 'root Refresh');
assert(adapter.computerName === 'Computer', 'computer name from DeviceName');
adapter.computerName = 'New name';
assert(root.calls.at(-1).method === 'org.freedesktop.DBus.Properties.Set' &&
    root.calls.at(-1).parameters.deep_unpack()[2].deep_unpack() === 'New name', 'preferences rename Connect DeviceName');
for (const [level, charging, icon] of [[0, false, 'battery-empty-symbolic'], [5, true, 'battery-caution-charging-symbolic'],
    [20, false, 'battery-low-symbolic'], [90, false, 'battery-full-symbolic'], [100, true, 'battery-full-charged-symbolic']]) {
    paired.proxy.set('Battery', '(bbi)', [true, charging, level]);
    assert(adapter.list.find(item => item.id === 'z').battery.iconName === icon, 'battery icon thresholds');
}
paired.proxy.set('Battery', '(bbi)', [false, false, -1]);
assert(adapter.list.find(item => item.id === 'z').battery === null, 'unknown battery absent');
manager.objects = manager.objects.filter(object => object !== paired);
manager.emit('object-removed', paired);
assert(!paired.proxy.signals.size && !adapter.list.some(item => item.id === 'z'), 'removal disconnects proxy');
manager.owner = null; manager.emit('notify::name-owner');
assert(!adapter.list.length && !tablet.proxy.signals.size && !unpaired.proxy.signals.size, 'name loss clears device caches/signals');
const pendingChanges = changes;
adapter.disable();
await tick();
assert(changes === pendingChanges + 1 && !manager.signals.size && !root.signals.size && !adapter.refresh(), 'disable cancels idle and disconnects every signal');
assert(!adapter._idle && manager.objects.every(object => !object.proxy.signals.size), 'complete adapter teardown');

manager.owner = ':1.fake';
await adapter.enable({manager, root});
proxy.defer = 'RequestPair';
adapter.pair('a');
adapter.cancelPair('a');
const finishAfterDisable = proxy.finish;
const pendingCall = lastCall();
adapter.disable();
await adapter.enable({manager, root});
const beforeLateReply = proxy.calls.length;
finishAfterDisable(pairKey('ABCD1234'));
assert(pendingCall.cancellable.is_cancelled() && proxy.calls.length === beforeLateReply && !pairing(),
    'a late RequestPair reply cannot send a deferred cancel after teardown or re-enable');
adapter.disable();

assert(!findConnectd(() => false, '/missing', '/fixture'), 'missing binary');
assert(findConnectd(path => path.includes('/usr/libexec/'), '/stale', '/fixture') === '/usr/libexec/andromeda-connectd', 'stale override ignored and system preferred');
assert(findConnectd(path => path.startsWith('/fixture/'), null, '/fixture') === '/fixture/.local/libexec/andromeda-connectd', 'developer fallback');
assert(findConnectd(() => true, '/nested/connectd') === '/nested/connectd', 'nested binary override');
assert(!phoneLinkStatus(() => null).available && phoneLinkStatus(() => '/binary').available, 'compatibility checks binary only');
assert(canInstallWithDnf() === canInstallChromiumWithDnf(), 'DNF compatibility wrapper');
assert(!phoneFirewallHint({ID: 'fedora'}) && phoneFirewallHint({ID: 'fedora', VARIANT_ID: 'server'}), 'firewall hint');
assert(!phoneConflict({}, []) && phoneConflict({[PHONE_CONFLICT_NAMES[0]]: ':1.other'}, []).name === 'GSConnect', 'intentional competitor checks retained');

function controller({missing = false, imported = null, name = 'Default', legacyName = 'Legacy laptop', runState = {}, fail = false, features = ['quick-share'], proxyWait = null, operations = {}} = {}) {
    const settings = new Signals(); settings.get_strv = () => [];
    const watchers = new Map();
    const proxy = new Proxy({Features: new GLib.Variant('as', features),
        Errors: new GLib.Variant('a{ss}', {}), DeviceName: new GLib.Variant('s', name)});
    const writes = [], imports = [], quits = [], reads = [];
    const service = new PhoneService('/test/extension', {
        bus: {}, shellSettings: settings, runState, install() {}, findBinary: () => missing ? null : '/connectd',
        proxy: async () => { if (proxyWait) await proxyWait; if (fail) throw new Error('activation failed'); return proxy; },
        get: async (_proxy, key) => { reads.push(key); return proxy.get_cached_property(key).deep_unpack(); },
        set: async (_proxy, key, value) => { writes.push([key, value.deep_unpack()]); proxy.properties[key] = value; proxy.emit('g-properties-changed'); },
        defaultName: async () => 'Default',
        settings: (_path, id) => id ? {get_boolean: () => id !== 'unpaired',
            get_string: key => ({name: id === 'paired' ? '' : 'Phone', type: id === 'paired' ? 'smartphone' : 'phone', 'certificate-pem': id === 'nocert' ? '' : 'PEM'})[key]} :
            {get_string: () => legacyName, get_strv: () => ['paired', 'unpaired', 'nocert']},
        importPairings: async (_proxy, entries) => { imports.push(entries); if (imported) throw imported; },
        quit: async owner => { quits.push(owner); },
        watch(id, appeared, vanished) { watchers.set(id, {appeared, vanished}); return id; },
        unwatch(id) { watchers.delete(id); },
        ...operations,
    });
    service.enable();
    return {service, proxy, settings, watchers, writes, imports, quits, reads, runState,
        initial(owners = {}) {
            for (const [id, watch] of watchers)
                owners[id] ? watch.appeared(null, id, owners[id]) : watch.vanished();
        }};
}
assert(legacyType('smartphone') === 'phone' && legacyType('tablet') === 'tablet' && legacyType('') === 'phone' &&
    legacyName('  Pixel\n11 Pro ') === 'Pixel11 Pro' && legacyName('') === 'Phone' && [...legacyName('🪐'.repeat(40))].length === 32,
'legacy type and name normalized to what connectd accepts');
let test = controller();
test.initial({[CONNECT_BUS_NAME]: ':1.connect', [PHONE_BUS_NAME]: ':1.old'});
await tick();
assert(test.service.status.state === 'running' && test.quits.join() === ':1.old', 'old owner quit once and Features enabled');
assert(test.proxy.calls[0].method === 'EnableFeature' && test.proxy.calls[0].parameters.deep_unpack().join() === 'phone' &&
    test.proxy.get_cached_property('Features').deep_unpack().join() === 'quick-share,phone', 'atomic phone enable retains quick-share');
assert(!test.reads.includes('Features') && test.writes.every(([key]) => key !== 'Features'), 'no Features read-modify-write');
assert(test.imports.length === 1 && test.imports[0].get_type_string() === '(a(ssss))' &&
    JSON.stringify(test.imports[0].deep_unpack()) === JSON.stringify([[['paired', 'Phone', 'phone', 'PEM']]]), 'migration exact call shape, paired with certificate only; GSConnect smartphone type and empty name normalized');
assert(test.proxy.get_cached_property('DeviceName').deep_unpack() === 'Legacy laptop', 'default computer name copied');
test.service.recheck(); await tick();
assert(test.imports.length === 1 && test.quits.length === 1, 'one migration/name/quit per Shell session');
test.service.disable(false); await tick();
assert(test.proxy.get_cached_property('Features').deep_unpack().includes('phone') && !test.watchers.size &&
    !test.proxy.signals.size && !test.settings.signals.size, 'rebase leaves phone running and disconnects all signals');
test = controller({name: 'Custom', runState: test.runState});
test.initial({[CONNECT_BUS_NAME]: ':1.connect', [PHONE_BUS_NAME]: ':1.connect'}); await tick();
assert(!test.imports.length && !test.quits.length && test.proxy.get_cached_property('DeviceName').deep_unpack() === 'Custom', 'rebases never reimport or overwrite custom name; same owner never quit');
test.service.disable(true); await tick();
assert(test.proxy.get_cached_property('Features').deep_unpack().join() === 'quick-share', 'real disable removes phone, keeps quick-share');
assert(test.proxy.calls.at(-1).method === 'DisableFeature', 'real disable uses atomic method');
test = controller({features: []});
test.proxy.beforeFeature = () => { test.proxy.properties.Features = new GLib.Variant('as', ['quick-share']); };
test.initial({[CONNECT_BUS_NAME]: ':1.connect'}); await tick();
assert(test.proxy.get_cached_property('Features').deep_unpack().join() === 'quick-share,phone', 'enable preserves a feature added after the cached snapshot');
test.proxy.beforeFeature = () => { test.proxy.properties.Features = new GLib.Variant('as', ['phone', 'quick-share']); };
test.service.disable(true); await tick();
assert(test.proxy.get_cached_property('Features').deep_unpack().join() === 'quick-share' &&
    !test.reads.includes('Features'), 'disable preserves concurrent feature additions without a Get');
test = controller({name: 'User name'});
test.initial({[CONNECT_BUS_NAME]: ':1.connect', [PHONE_BUS_NAME]: ':1.connect'}); await tick();
assert(test.proxy.get_cached_property('DeviceName').deep_unpack() === 'User name' && !test.quits.length, 'user name never overwritten');
test.proxy.set('Errors', 'a{ss}', {'phone-app': 'name taken'});
assert(test.service.status.state === 'failed' && test.service.status.error === 'name taken', 'Errors surfaced with text');
test.service.disable(true); await tick();
test = controller({imported: new GLib.Error(Gio.DBusError, Gio.DBusError.ACCESS_DENIED, 'already migrated')});
test.initial({[CONNECT_BUS_NAME]: ':1.connect'}); await tick();
assert(test.service.status.state === 'running' && !test.service.status.error, 'AccessDenied migration is silent');
test.service.disable(true); await tick();
test = controller({imported: new Error('migration transport failed')});
test.initial({[CONNECT_BUS_NAME]: ':1.connect'}); await tick();
assert(test.service.status.state === 'failed' && test.service.status.error === 'migration transport failed',
    'unexpected migration failures preserve their error text');
test.service.disable(true); await tick();
test = controller({missing: true}); test.initial(); await tick();
assert(test.service.status.state === 'missing' && !test.writes.length, 'missing service has explicit status and never activates');
test.service.disable();
test = controller({fail: true}); test.initial(); await tick();
assert(test.service.status.state === 'failed' && test.service.status.error === 'activation failed', 'activation failure visible');
test.service.disable();
test = controller(); test.initial({[PHONE_CONFLICT_NAMES[1]]: ':1.competitor'}); await tick();
assert(test.service.status.state === 'conflict' && !test.writes.length, 'competing phone service prevents activation');
test.watchers.get(PHONE_CONFLICT_NAMES[1]).vanished(); await tick();
assert(test.proxy.get_cached_property('Features').deep_unpack().includes('phone'), 'conflict resolution enables phone');
test.service.disable(true); await tick();
test = controller({features: ['quick-share', 'phone']});
test.initial({[CONNECT_BUS_NAME]: ':1.connect', [PHONE_BUS_NAME]: ':1.connect', [PHONE_CONFLICT_NAMES[1]]: ':1.other'});
await tick();
assert(test.service.status.state === 'conflict' && test.proxy.get_cached_property('Features').deep_unpack().join() === 'quick-share' &&
    !test.imports.length, 'conflict detaches phone from an already-running Connect without migration or stopping quick-share');
test.service.disable(true); await tick();
let releaseProxy;
const proxyWait = new Promise(resolve => { releaseProxy = resolve; });
test = controller({features: ['quick-share', 'phone'], proxyWait});
test.initial({[CONNECT_BUS_NAME]: ':1.connect', [PHONE_BUS_NAME]: ':1.connect'});
test.service.disable(true);
releaseProxy(); await tick();
assert(test.proxy.get_cached_property('Features').deep_unpack().join() === 'quick-share' && !test.proxy.signals.size,
    'disable during pending activation still removes persisted phone and never attaches late signals');
// Disable while activation is pending must not leave phone enabled.
test = controller(); test.initial({[CONNECT_BUS_NAME]: ':1.connect'});
await Promise.resolve(); test.service.disable(true); await tick();
assert(!test.proxy.get_cached_property('Features').deep_unpack().includes('phone'), 'disable during enable cannot leak phone feature');

function conflictController({pid = 4242, comm = 'kdeconnectd\n', failure = null, operations = {}} = {}) {
    const lookups = [], reads = [], signals = [], warnings = [];
    const bus = {
        call(destination, path, iface, method, parameters, _reply, flags, _timeout, cancellable, done) {
            lookups.push({destination, path, iface, method, parameters, flags, cancellable});
            done(this, {});
        },
        call_finish() {
            if (failure === 'pid') throw new Error('No owner');
            return new GLib.Variant('(u)', [pid]);
        },
    };
    const test = controller({operations: {bus,
        readComm: async (id, cancellable) => {
            reads.push({pid: id, cancellable});
            if (failure === 'comm') throw new Error('Process disappeared');
            return comm;
        },
        signal: async (id, signal, cancellable) => {
            signals.push({pid: id, signal, cancellable});
            if (failure === 'signal') throw new Error('Signal failed');
        },
        warn: message => warnings.push(message), ...operations}});
    test.initial({[PHONE_CONFLICT_NAMES[1]]: ':1.kdeconnect'});
    return {...test, lookups, reads, signals, warnings};
}
for (const comm of ['kdeconnectd', 'kdeconnectd\n', 'gnome-shell\n', 'kdeconnectd-helper\n', ' kdeconnectd\n', 'kdeconnectd \n', 'kdeconnectd\n\n']) {
    const test = conflictController({comm});
    const matching = ['kdeconnectd', 'kdeconnectd\n'].includes(comm);
    assert(await test.service.quitKdeConnect() === matching, 'only an exact kdeconnectd comm can be quit');
    const lookup = test.lookups[0];
    assert(test.lookups.length === 1 && lookup.destination === 'org.freedesktop.DBus' &&
        lookup.path === '/org/freedesktop/DBus' && lookup.iface === 'org.freedesktop.DBus' &&
        lookup.method === 'GetConnectionUnixProcessID' && lookup.parameters.get_type_string() === '(s)' &&
        lookup.parameters.deep_unpack()[0] === PHONE_CONFLICT_NAMES[1], 'PID is requested from the session bus for KDE Connect only');
    assert(test.reads.length === 1 && test.reads[0].pid === 4242 && test.reads[0].cancellable === lookup.cancellable,
        'comm check uses the bus PID and the service cancellable');
    assert(test.signals.length === Number(matching) && test.warnings.length === Number(!matching),
        'mismatch logs once without signaling; a match has no warning');
    if (matching)
        assert(test.signals[0].pid === 4242 && test.signals[0].signal === 15, 'matching owner receives SIGTERM only');
    assert(test.service.status.state === 'conflict' && !test.writes.length && !test.proxy.calls.length,
        'quit never starts Phone Link or changes another app setting');
    test.service.disable();
}
for (const failure of ['pid', 'comm', 'signal']) {
    const test = conflictController({failure});
    assert(!await test.service.quitKdeConnect() && test.warnings.length === 1, 'lookup, read and signal errors each log once without escaping');
    assert(test.reads.length === Number(failure !== 'pid') && test.signals.length === Number(failure === 'signal'),
        'failed lookup or comm read never attempts a signal');
    test.service.disable();
}
test = conflictController({pid: 0});
assert(!await test.service.quitKdeConnect() && !test.reads.length && !test.signals.length && test.warnings.length === 1,
    'invalid PID never becomes a process-group signal');
test.service.disable();
test = conflictController();
test.watchers.get(PHONE_CONFLICT_NAMES[0]).appeared(null, PHONE_CONFLICT_NAMES[0], ':1.gsconnect');
assert(!await test.service.quitKdeConnect() && !test.lookups.length, 'service also refuses the GSConnect conflict');
test.service.disable();
assert(!await test.service.quitKdeConnect() && !test.lookups.length, 'disabled service cannot quit a conflict');

for (const change of ['disable', 'owner']) {
    let releaseComm;
    const commWait = new Promise(resolve => { releaseComm = resolve; });
    test = conflictController({operations: {readComm: () => commWait}});
    const quitting = test.service.quitKdeConnect();
    await tick();
    assert(!await test.service.quitKdeConnect() && test.lookups.length === 1, 'repeated press cannot duplicate an in-flight quit');
    if (change === 'disable')
        test.service.disable();
    else
        test.watchers.get(PHONE_CONFLICT_NAMES[1]).appeared(null, PHONE_CONFLICT_NAMES[1], ':1.replacement');
    releaseComm('kdeconnectd\n');
    assert(!await quitting && !test.signals.length && !test.warnings.length && !test.service._conflictQuit,
        'disable or owner replacement during comm read prevents a stale signal and cleans up');
    test.service.disable();
}
test = conflictController();
assert(await test.service.quitKdeConnect() && test.service.status.state === 'conflict', 'successful quit waits for the name watch');
test.watchers.get(PHONE_CONFLICT_NAMES[1]).vanished(); await tick();
assert(test.proxy.get_cached_property('Features').deep_unpack().includes('phone'), 'existing name watch starts Phone Link after quit');
test.service.disable(true); await tick();

const directory = GLib.dir_make_tmp('andromeda-connect-install-XXXXXX');
const read = path => new TextDecoder().decode(GLib.file_get_contents(path)[1]);
try {
    const binary = '/tmp/connect path%"quote';
    installPhoneService('/extension', directory, binary);
    for (const id of [PHONE_BUS_NAME, CONNECT_BUS_NAME]) {
        const text = read(`${directory}/dbus-1/services/${id}.service`);
        assert(GLib.shell_parse_argv(text.match(/^Exec=(.*)$/m)[1])[1][0] === binary, 'activation absolute binary quoted');
    }
    const desktop = read(`${directory}/applications/${PHONE_BUS_NAME}.desktop`);
    assert(desktop.includes('DBusActivatable=true') && desktop.includes('NoDisplay=true') && desktop.includes('Name=Phone Link'), 'notification desktop identity retained');
    installPhoneService('/extension', directory, binary);
    assert(read(`${directory}/applications/${PHONE_BUS_NAME}.desktop`) === desktop, 'idempotent activation content');

    // Inject every file operation and HOME; all actual I/O stays in this fixture.
    const touched = [];
    const operations = {
        home: `${directory}/home with spaces`,
        read(path) { assert(path.startsWith(`${directory}/`), 'read stays in fixture');
            return new TextDecoder().decode(Gio.File.new_for_path(path).load_contents(null)[1]); },
        write(path, contents) { assert(path.startsWith(`${directory}/`), 'write stays in fixture');
            touched.push(path); GLib.mkdir_with_parents(GLib.path_get_dirname(path), 0o755);
            Gio.File.new_for_path(path).replace_contents(contents, null, false, Gio.FileCreateFlags.REPLACE_DESTINATION, null); },
        remove(path) { assert(path.startsWith(`${directory}/`), 'delete stays in fixture');
            touched.push(path); Gio.File.new_for_path(path).delete(null); },
    };
    const developer = `${operations.home}/.local/libexec/andromeda-connectd`;
    const packaged = '/usr/libexec/andromeda-connectd';
    const service = `${directory}/dbus-1/services/${CONNECT_BUS_NAME}.service`;
    const phoneService = `${directory}/dbus-1/services/${PHONE_BUS_NAME}.service`;
    const phoneDesktop = `${directory}/applications/${PHONE_BUS_NAME}.desktop`;
    const unrelated = `${directory}/dbus-1/services/org.example.Other.service`;
    operations.write(unrelated, 'unrelated service');
    operations.write(service, `[D-BUS Service]\nName=${CONNECT_BUS_NAME}\nExec=/stale/connectd\n`);
    installPhoneService('/extension', directory, developer, operations);
    for (const file of [service, phoneService])
        assert(GLib.shell_parse_argv(read(file).match(/^Exec=(.*)$/m)[1])[1][0] === developer, 'developer reconciles both service Exec paths');
    assert(read(phoneDesktop).includes(developer), 'developer desktop uses selected binary');
    touched.length = 0;
    installPhoneService('/extension', directory, packaged, operations);
    assert(!GLib.file_test(service, GLib.FileTest.EXISTS), 'packaged install removes developer activation override');
    assert(touched.includes(service) && touched.every(file => [service, phoneService, phoneDesktop].includes(file)), 'only owned activation files touched');
    assert(read(phoneService).includes(packaged) && read(phoneDesktop).includes(packaged), 'Phone service and desktop switch to packaged binary');
    installPhoneService('/extension', directory, packaged, operations);
    assert(!GLib.file_test(service, GLib.FileTest.EXISTS), 'missing override stays absent');
    for (const contents of [
        `[D-BUS Service]\nExec=${GLib.shell_quote(developer)} --option\n`,
        `[D-BUS Service]\nExec="${developer}"\n`,
    ]) {
        operations.write(service, contents);
        installPhoneService('/extension', directory, packaged, operations);
        assert(!GLib.file_test(service, GLib.FileTest.EXISTS), 'quoted developer Exec with optional arguments is removed');
    }
    for (const contents of [
        `[D-BUS Service]\nExec=${packaged}\n`,
        '[D-BUS Service]\nExec=/custom/andromeda-connectd\n',
        `[D-BUS Service]\nExec=/wrapper ${GLib.shell_quote(developer)}\n`,
        '[D-BUS Service]\nExec=/other/.local/libexec/andromeda-connectd\n',
        '[D-BUS Service]\nExec="unterminated\n',
        '[D-BUS Service]\nName=missing-exec\n',
        'malformed service file',
    ]) {
        operations.write(service, contents);
        touched.length = 0;
        installPhoneService('/extension', directory, packaged, operations);
        assert(read(service) === contents && !touched.includes(service), 'unrelated or unrecognized Connect override preserved exactly');
    }
    assert(read(unrelated) === 'unrelated service', 'other service files untouched');
    touched.length = 0;
    installPhoneService('/extension', directory, null, operations);
    assert(!touched.length, 'no binary leaves activation files alone');
} finally {
    Gio.Subprocess.new(['rm', '-rf', '--', directory], Gio.SubprocessFlags.NONE).wait_check(null);
}
await phoneShellTests(Gio.File.new_for_uri(import.meta.url).get_parent().get_parent(), assert, Signals);
print(`Phone Connect1: ${checks} checks PASS`);
