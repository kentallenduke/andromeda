// No real bus, display, dconf or activation: gjs -m tools/quick-share-test.js
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import System from 'system';

import {
    quickShareTile, quickSharePage, quickShareDeviceIcon, quickShareNotification, nearbySharingChip,
    canOpenQuickShareLink, canOpenQuickShareFile, SHARE_VISIBILITIES,
    quickShareSelection, quickShareTextSelection, quickShareSummary, quickShareDialogState, updateQuickShareDevices,
    quickShareHasThumbnail, quickShareFileGlyph, quickShareTextGlyph,
    quickShareTimeLeft, quickSharePercent, quickShareReceiveSummary, quickShareReceiveProgress, quickShareReceiveLink,
    QUICK_SHARE_HINT, QUICK_SHARE_COMPUTER_HINT,
} from '../lib/quickShare.js';
import {notificationSound, notificationSoundsAllowed} from '../lib/alertSounds.js';
import {PhoneDevices} from '../lib/phoneDevices.js';
import {DISABLED, findThemeSound, readThemeIndex, themeSound} from '../lib/soundTheme.js';
import {cancelQuickShareRequest, MAX_QUICK_SHARE_FILES, prepareQuickShareSelection, quickShareAvailable,
    QuickShareSelectionError, setQuickShareEntry, shareQuickShareUris, shareWithQuickShare} from '../lib/quickShareEntry.js';
import {publishToteDownloads, registerToteDownloadPublisher, setToteDownloadSink} from '../lib/toteDownloads.js';
import {markUsed} from '../lib/tipsUsage.js';
import {isUserSession} from '../lib/sessionMode.js';

let checks = 0;
const assert = (value, message) => { if (!value) throw new Error(message); checks++; };
const json = value => JSON.stringify(value, (_key, item) => item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b))) : item);
const same = (actual, expected, message) => assert(json(actual) === json(expected), message);
same(nearbySharingChip(), {label: 'Device nearby', confirm: 'Visible for 10 min',
    accessibleName: 'Swoop Share: a nearby device is sharing. Activate to become visible for 10 minutes',
    confirmName: 'Swoop Share: visible for 10 minutes. Activate to open Swoop Share settings'}, 'nearby chip copy');
const flush = async () => { for (let i = 0; i < 80; i++) await Promise.resolve(); };
const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const read = path => new TextDecoder().decode(root.resolve_relative_path(path).load_contents(null)[1]);
const strip = source => source.replace(/^import[^;]+;\n/gmu, '').replace(/export (const|class|function) /g, '$1 ');
class Signals {
    constructor() { this.signals = new Map(); this.serial = 0; }
    connect(name, callback) {
        assert(!['map', 'unmap', 'notify::style-pseudo-class'].includes(name), 'valid Shell 51 signal');
        const id = ++this.serial;
        this.signals.set(id, {name, callback});
        return id;
    }
    connect_after(name, callback) {
        const id = this.connect(name, callback);
        this.signals.get(id).after = true;
        return id;
    }
    disconnect(id) { assert(this.signals.delete(id), 'disconnect an owned signal'); }
    connectObject(...args) {
        const owner = args.pop();
        for (let i = 0; i < args.length; i += 2) {
            const id = this.connect(args[i], args[i + 1]);
            this.signals.get(id).owner = owner;
        }
    }
    disconnectObject(owner) { for (const [id, item] of this.signals) if (item.owner === owner) this.disconnect(id); }
    emit(name, ...args) {
        const handlers = [...this.signals].filter(([, item]) => item.name === name);
        for (const after of [false, true]) {
            for (const [id, item] of handlers) {
                if (!!item.after === after && this.signals.has(id))
                    item.callback(this, ...args);
            }
        }
    }
}
class Settings extends Signals {
    constructor() {
        super(); this.values = {'quick-share-enabled': true, 'quick-share-bluetooth-scan': true, 'show-banners': true};
    }
    get_boolean(key) { return this.values[key]; }
    set_boolean(key, value) { this.values[key] = value; this.emit(`changed::${key}`); }
    set_string(key, value) { this.values[key] = value; }
    get_strv(key) { return this.values[key] ?? []; }
    set_strv(key, value) { this.values[key] = value; }
}

for (const [visibility, subtitle, checked] of [['hidden', 'Off', false], ['everyone', 'Everyone', true],
    ['everyone-temporary', 'Everyone · 10 min', true], ['invalid', 'Off', false]]) {
    same(quickShareTile({visibility}), {title: 'Swoop Share', subtitle, checked}, `tile: ${visibility}`);
    assert(quickShareTile({visibility, error: true}).subtitle === 'Unavailable', `error: ${visibility}`);
    assert(quickShareTile({visibility, error: true}).checked === checked, 'error never invents visibility');
}
assert(quickShareTile().subtitle === 'Off', 'no owner is off');
same(quickSharePage({visibility: 'everyone-temporary', deviceName: '<Laptop>'}).segments.map(item => [item.id, item.label, item.checked]),
    [['everyone', 'Everyone', false], ['everyone-temporary', '10 min', true], ['hidden', 'Hidden', false]],
    'detail segments follow the daemon');
same(Object.values(quickSharePage({visibility: 'everyone', deviceName: '<Laptop>'})).slice(0, 3),
    ['<Laptop>', 'Visible to everyone nearby', 'Anyone nearby can send you files'], 'device card text stays plain text');
for (const visibility of ['invalid', 'toString', undefined])
    assert(quickSharePage({visibility}).segments.find(item => item.checked).id === 'hidden', `unknown visibility shows hidden: ${visibility}`);
same(['laptop', 'convertible', 'desktop', 'tablet', 'server', 'vm', '', undefined].map(quickShareDeviceIcon),
    ['andromeda-laptop-symbolic', 'andromeda-laptop-symbolic', 'andromeda-desktop-symbolic', 'andromeda-tablet-symbolic',
        null, null, null, null], 'laptops, desktops and tablets get their own icon; every other chassis keeps the Quick Share icon');
assert(quickSharePage().name === 'This computer' && quickSharePage({error: true}).status === 'Swoop Share is unavailable',
    'page names an unnamed computer and reports errors');
const bluetoothNotices = [
    ['no-le', "This computer's Bluetooth doesn't support Bluetooth Low Energy. Swoop Share works over Wi-Fi only."],
    ['no-extended', "This computer's Bluetooth is too old for Swoop Share. Swoop Share works over Wi-Fi only."],
    ['none', 'This computer has no Bluetooth. Swoop Share works over Wi-Fi only.'],
    ['off', 'Bluetooth is off. Swoop Share works over Wi-Fi only.'],
    ['ok', ''], ['', ''], [undefined, ''], ['toString', ''],
];
const selection = {paths: ['/tmp/<one>.txt', '/tmp/two.txt'], size: 1200};
same(quickShareSelection(JSON.stringify(selection)), selection, 'chooser accepts absolute local paths');
for (const value of [null, [], {}, {paths: [], size: 0}, {paths: ['relative'], size: 0},
    {paths: ['file:///tmp/file'], size: 0}, {paths: [2], size: 0}, {paths: ['/tmp/a\0b'], size: 0},
    {paths: Array(1001).fill('/tmp/file'), size: 0}, {paths: ['/tmp/file'], size: -1},
    {paths: ['/tmp/file'], size: '10'}, {paths: ['/tmp/file'], size: 0.5},
    {paths: ['/tmp/file'], size: Number.MAX_SAFE_INTEGER + 1}])
    assert(quickShareSelection(JSON.stringify(value)) === null, 'reject invalid chooser output');
assert(!quickShareSelection('broken JSON'), 'bad JSON never opens a dialog');
assert(quickShareSelection(JSON.stringify({paths: Array(1000).fill('/tmp/file'), size: 0})), '1000 file limit is inclusive');
same(quickShareSummary(selection), {text: '2 files', suffix: ' · 1.2 KB'}, 'summary includes count and a separate size');
same(quickShareSummary({paths: ['/tmp/<long file>.txt'], size: 0}),
    {text: '<long file>.txt', suffix: ' · 0 B'}, 'single file summary supplies a literal basename');
const folderSelection = {paths: ['/tmp/Photos'], size: 1200, files: ['/tmp/Photos/a.jpg', '/tmp/Photos/2026/b.jpg']};
same(quickShareSelection(JSON.stringify(folderSelection)), folderSelection, 'chooser keeps folder roots and expanded files');
assert(!quickShareSelection(JSON.stringify({...folderSelection, files: ['relative']})), 'reject malformed folder chooser output');
same(quickShareSummary(folderSelection), {text: 'Sending 2 files', suffix: ' · 1.2 KB'}, 'folder summary counts expanded files');
const copiedText = '  Copy 🪐\n';
const textSelection = quickShareTextSelection(copiedText);
same(textSelection, {text: copiedText, isUrl: false, size: 12}, 'clipboard selection preserves the text and counts UTF-8 bytes');
same(quickShareSummary(textSelection), {text: 'Copied text', suffix: ' · 12 B'}, 'text summary shows kind and size');
same(quickShareSummary(quickShareTextSelection('https://example.org')), {text: 'Copied link', suffix: ' · 19 B'},
    'link summary shows kind and size');
same([quickShareTextGlyph(false), quickShareTextGlyph(true)], ['insert-text-symbolic', 'insert-link-symbolic'],
    'clipboard selection uses the received text and link glyphs');
for (const [value, isUrl] of [['http://example.org', true], [' \nhttps://example.org\t', true],
    ['See https://example.org', false], ['https://example.org/a b', false], ['https://[', false],
    ['https://', false], ['ftp://example.org', false]]) {
    const result = quickShareTextSelection(value);
    assert(result.isUrl === isUrl && result.text === value, 'only a single valid HTTP(S) URL is flagged and the payload stays intact');
}
for (const value of ['', ' \n\t', null])
    assert(quickShareTextSelection(value) === null, 'an empty or missing clipboard has no selection');
assert(!quickShareTimeLeft(2.999, 50, 100) && quickShareTimeLeft(3, 50, 100) === 'About 3 seconds left' &&
    !quickShareTimeLeft(30, 0, 100) && !quickShareTimeLeft(30, 100, 100), 'estimate starts after three seconds of measurable progress');
for (const [state, message] of [
    ['discovering', 'Looking for nearby devices…'], ['connecting', 'Connecting to <Phone>…'],
    ['waiting', 'Confirm the code appears on <Phone>'], ['transferring', 'Sending… 45%'],
    ['done', 'Sent to <Phone>'], ['declined', '<Phone> declined'], ['timed-out', "<Phone> didn't answer"],
    ['no-space', "<Phone> doesn't have enough space"], ['canceled', "Couldn't send. Try again."],
    ['failed', "Couldn't send. Try again."],
]) {
    const view = quickShareDialogState(state, '<Phone>', {pin: '1234', done: 450, total: 1000});
    assert(view.message === message, `send state text: ${state}`);
    assert(view.terminal === !['discovering', 'connecting', 'waiting', 'transferring'].includes(state), `terminal: ${state}`);
    assert(view.button === (view.terminal ? 'Done' : 'End Swoop Share'), `send button: ${state}`);
    assert(view.pin === (state === 'waiting' ? '1234' : '') && view.success === (state === 'done'), `send code and result: ${state}`);
}
assert(quickShareDialogState('waiting', 'Phone').detail === 'Waiting for Phone to accept…', 'acceptance hint');
assert(quickShareDialogState('failed', 'Phone', {error: 'text-too-long'}).message === 'This text is too long to send',
    'oversize text has a specific failure message');
assert(!quickShareDialogState('discovering', '', {discovering: false}).spinner &&
    quickShareDialogState('discovering', '', {discovering: false}).message === 'No nearby devices found', 'discovery expiry stops searching');
assert(quickShareDialogState('transferring', 'Phone', {done: 99, total: 0}).progress === 1 &&
    quickShareDialogState('transferring', 'Phone', {done: -1, total: 1}).progress === 0, 'progress clamps');
for (const medium of ['wifi-lan', 'wifi-hotspot', 'wifi-direct'])
    assert(quickShareReceiveLink(1, 10, 100, medium) === 'Wi-Fi', `${medium} has the Wi-Fi label even before an estimate`);
assert(quickShareReceiveLink(4, 50, 100, '') === 'About 4 seconds left', 'no separator or guessed label for missing Medium');
same(quickShareReceiveSummary({kind: 'url', totalSize: 12}, ''), {
    text: 'Link', suffix: ' · 12 B', glyph: 'insert-link-symbolic', count: 0,
}, 'link receives use the same category and glyph as the card');
const nearbyPath = id => `/org/gnome/Andromeda/Connect/nearby/${id}`;
let devices = [];
for (const [type, name] of [['unknown', 'A'], ['laptop', 'Z'], ['phone', '<literal>'],
    ['desktop', 'B'], ['__proto__', 'A'], ['tablet', 'Y']])
    devices = updateQuickShareDevices(devices, nearbyPath(type), {id: type, name, type});
same(devices.map(device => [device.id, device.typeLabel, device.icon]), [
    ['phone', 'Phone', 'phone-symbolic'], ['tablet', 'Tablet', 'tablet-symbolic'],
    ['desktop', 'Computer', 'computer-symbolic'], ['laptop', 'Computer', 'computer-symbolic'],
    ['unknown', 'Device', 'computer-symbolic'], ['__proto__', 'Device', 'computer-symbolic'],
], 'devices sort by type and then name, preserving equal names');
let mixedProtocols = [];
for (const [id, name, type, protocol] of [
    ['tablet', 'Tablet', 'tablet', 'quick-share'], ['local-z', 'Z Phone', 'phone', 'localsend'],
    ['unknown', 'B Phone', 'phone', 'other'], ['local-a', 'A Phone', 'phone', 'localsend'],
    ['legacy', 'C Phone', 'phone'],
])
    mixedProtocols = updateQuickShareDevices(mixedProtocols, nearbyPath(id), {id, name, type, protocol});
same(mixedProtocols.map(({id, protocol}) => [id, protocol]), [
    ['unknown', 'quick-share'], ['legacy', 'quick-share'], ['local-a', 'localsend'], ['local-z', 'localsend'],
    ['tablet', 'quick-share'],
], 'devices sort by kind, then put LocalSend after Quick Share, then sort by name');
assert(devices[0].name === '<literal>' && devices[0].icon === 'phone-symbolic', 'plain device name and type icon');
devices = updateQuickShareDevices(devices, nearbyPath('phone'), {id: 'phone', name: 'Updated', type: 'tablet'});
assert(devices.length === 6 && devices[0].name === 'Updated' && devices[0].typeLabel === 'Tablet', 'device replacement sorts again');
devices = updateQuickShareDevices(devices, nearbyPath('tablet'));
assert(devices.length === 5 && !devices.some(device => device.id === 'tablet'), 'remove device');
for (let i = 0; i < 40; i++)
    devices = updateQuickShareDevices(devices, nearbyPath(i), {id: String(i), name: 'Device', type: 'phone'});
assert(devices.length === 32, 'device list cap');
same(updateQuickShareDevices(devices, '/org/gnome/Andromeda/Connect/devices/phone', {id: 'bad', name: 'Bad'}), devices,
    'Phone Link objects cannot enter the nearby list');
same(updateQuickShareDevices(devices, nearbyPath('bad'), {id: null, name: 'Bad'}), devices, 'invalid nearby identity is ignored');
const offer = {deviceName: '<Phone>', pin: '1234', kind: 'files', files: [{name: '<file>.txt', size: 1200}], totalSize: 1200};
const photoOffer = {...offer, files: [{name: 'trip.jpg', size: 4200000}], totalSize: 4200000};
same(quickShareNotification(photoOffer, 'offer', 'image/jpeg'), {
    title: '<Phone> wants to share', body: 'trip.jpg · 4.2 MB', actions: [['decline', 'Decline'], ['accept', 'Accept', true]],
    content: {chip: {label: 'Code', value: '1234', hint: 'Matches your phone?'}, progress: null,
        tile: {gicon: 'image-x-generic-symbolic', thumbnail: false, count: 1}, badge: null,
        bodyParts: {text: 'trip.jpg', suffix: ' · 4.2 MB'}},
}, 'single-file panel consent text, content, and actions');
const longPhotoName = 'PXL_20261118_024148978 · exported.jpg';
const longAsk = quickShareNotification({...photoOffer, files: [{name: longPhotoName}], totalSize: 1700000},
    'offer', 'image/jpeg');
same(longAsk.content.bodyParts, {text: longPhotoName, suffix: ' · 1.7 MB'}, 'size stays separate even when the name contains a divider');
assert(longAsk.body === `${longPhotoName} · 1.7 MB`, 'card content retains the full file name and size');
const multiOffer = {...offer, files: [offer.files[0], offer.files[0]]};
const multi = quickShareNotification(multiOffer, 'offer');
assert(multi.title === '<Phone> wants to share' && multi.body === '2 files · 1.2 KB' &&
    multi.content.bodyParts.suffix === ' · 1.2 KB' && !multi.content.chip.hint && multi.content.tile.count === 2, 'multiple-file consent');
for (const [kind, contentType, received, failed, icon] of [
    ['files', 'image/jpeg', 'Photo', 'the photo', 'image-x-generic-symbolic'],
    ['files', 'video/mp4', 'Video', 'the video', 'video-x-generic-symbolic'],
    ['files', 'audio/mpeg', 'File', 'the file', 'audio-x-generic-symbolic'],
    ['files', 'application/pdf', 'File', 'the file', 'application-pdf-symbolic'],
    ['files', 'text/plain', 'File', 'the file', 'x-office-document-symbolic'],
    ['files', '', 'File', 'the file', 'text-x-generic-symbolic'],
    ['url', '', 'Link', 'the link', 'insert-link-symbolic'],
    ['text', '', 'Text', 'the text', 'insert-text-symbolic'],
]) {
    const transfer = {...offer, kind, paths: ['/tmp/example']};
    const ask = quickShareNotification(transfer, 'offer', contentType);
    const name = {files: '<file>.txt', url: 'Link', text: 'Text'}[kind];
    assert(ask.title === '<Phone> wants to share' && ask.content.tile.gicon === icon &&
        ask.body === `${name} · 1.2 KB`, `consent: ${kind}/${contentType}`);
    const progress = quickShareNotification({...transfer, done: 450, total: 1000}, 'transferring', contentType);
    assert(progress.title === 'Receiving from <Phone>' && progress.body === ask.body &&
        progress.content.progress === 0.45 && progress.content.chip === null && progress.content.bodyParts.suffix === ' · 1.2 KB',
    `progress: ${kind}/${contentType}`);
    same(progress.actions, [['cancel', 'Cancel']], 'receiving Cancel is tonal');
    const done = quickShareNotification(transfer, 'done', contentType);
    assert(done.title === `${received} received` && done.body === `From <Phone>${kind === 'files' ? ' · in Swoop Share' : ''}` &&
        done.content.tile.gicon === icon && !done.content.tile.thumbnail && !done.content.bodyParts, `completion: ${kind}/${contentType}`);
    const failure = quickShareNotification(transfer, 'failed', contentType);
    assert(failure.title === `Couldn't receive ${failed}` && failure.content.badge === 'error' &&
        !failure.actions.length && !failure.urgent, `failure: ${kind}/${contentType}`);
}
const trusted = quickShareNotification({...offer, trusted: true, deviceName: 'Paired name'}, 'offer');
assert(trusted.title === 'Receiving from Paired name' && trusted.actions[0][0] === 'cancel' &&
    trusted.content.progress === 0, 'trusted goes straight to receiving');
assert(quickShareNotification({...multiOffer, done: 600}, 'transferring').body === '2 files · 1.2 KB',
    'multi-file progress keeps the offered count and size');
same(quickShareNotification({...multiOffer, paths: ['/tmp/a', '/tmp/b']}, 'done').actions,
    [['show', 'Show in Files', true]], 'multi-file Show in Files is primary');
assert(quickShareNotification(multiOffer, 'done').title === '2 files received' &&
    quickShareNotification(multiOffer, 'failed').title === "Couldn't receive the files", 'plural titles');
for (const [state, info, context, body] of [
    ['failed', {error: '<private error>'}, {}, 'The connection to <Phone> was lost.'],
    ['failed', {error: 'unsupported'}, {}, "<Phone> sent something that can't be received on a computer."],
    ['timed-out', {}, {}, 'No answer within a minute.'],
    ['timed-out', {}, {accepted: true}, 'The transfer from <Phone> stalled.'],
    ['no-space', {}, {}, 'Not enough space for Swoop Share files.'],
    ['canceled', {}, {}, '<Phone> canceled.'],
]) {
    const failure = quickShareNotification({...offer, ...info}, state, '', context);
    assert(failure.body === body && !failure.content.tile && !failure.actions.length, `failure cause: ${state}/${body}`);
}
assert(!quickShareNotification(offer, 'declined') &&
    !quickShareNotification(offer, 'canceled', '', {userCanceled: true}), 'local cancel and decline are silent');
same(quickShareNotification({...offer, kind: 'text'}, 'done').actions, [['copy', 'Copy', true]], 'text has a primary Copy');

const linkCases = [
    ['http://example.test/path', true], ['HTTPS://example.test/a?b=1&c=2', true],
    ['hTtPs://example.test/', true], ['javascript:alert(1)', false], ['JaVaScRiPt:alert(1)', false],
    ['file:///tmp/private.txt', false], ['custom-app:run', false], ['mailto:hello@example.test', false],
    ['not a URL', false], ['https://[invalid', false], ['https://example.test/%zz', false],
    ['', false], [undefined, false], [null, false],
];
for (const [text, allowed] of linkCases) {
    assert(canOpenQuickShareLink(text) === allowed, `link scheme and parsing: ${text}`);
    same(quickShareNotification({...offer, kind: 'url', text}, 'done').actions,
        allowed ? [['copy', 'Copy'], ['link', 'Open link', true]] : [['copy', 'Copy', true]], `link actions: ${text}`);
}
for (const [contentType, allowed] of [
    ['image/png', true], ['image/svg+xml', true], ['video/mp4', true], ['audio/mpeg', true],
    ['application/pdf', true], ['text/plain', true], ['application/x-desktop', false],
    ['application/x-shellscript', false], ['text/x-shellscript', false], ['application/x-executable', false],
    ['application/vnd.appimage', false], ['application/x-rpm', false], ['application/vnd.debian.binary-package', false],
    ['text/html', false], ['application/octet-stream', false], ['unknown', false], ['', false],
]) {
    assert(canOpenQuickShareFile(contentType) === allowed, `file content type: ${contentType}`);
    same(quickShareNotification({...offer, paths: ['/tmp/received']}, 'done', contentType).actions,
        [['show', 'Show in Files'], ...(allowed ? [['open', 'Open', true]] : [])], `file actions: ${contentType}`);
    for (const paths of [undefined, [], ['/tmp/one', '/tmp/two']])
        same(quickShareNotification({...offer, paths}, 'done', contentType).actions,
            paths?.length > 1 ? [['show', 'Show in Files', true]] : [['show', 'Show in Files']],
            `Open requires exactly one received file: ${contentType}`);
}
same(quickShareNotification({...offer, paths: ['/tmp/received']}, 'done').actions, [['show', 'Show in Files']],
    'missing content type cannot offer Open');
assert(!read('lib/quickShare.js').includes('gi://Gio'), 'notification mapping stays free of Gio');

const BUS = 'org.gnome.Andromeda.Connect';
const ROOT = 'org.gnome.Andromeda.Connect1';
const SHARE = `${ROOT}.QuickShare`;
const MANAGER = 'org.freedesktop.DBus.ObjectManager';
const NEARBY = `${ROOT}.Nearby`;
let fixtureId = 0;
function serviceFixture({enable = true, glib = GLib, callError = () => null} = {}) {
    const settings = new Settings(), proxies = [], calls = [], watches = new Map(), tokens = [];
    const transferMedia = new Map();
    const logs = [];
    let serial = 0, busCalls = 0, activations = 0, installations = 0, owner = null, fail = null, activationReply = null;
    let deferActivation = false, deferEnable = false, enableReply = null, deferProxies = false;
    let deferDisable = false, disableReply = null;
    let deferDiscovery = false, discoveryReply = null, deferSend = false, sendReply = null;
    let deferStart = false, startReply = null, cancelFailures = 0, deferCancel = false;
    const cancelReplies = [];
    let deferObjects = false, objectsReply = null;
    let objects = {};
    const proxyReplies = [];
    class Proxy extends Signals {
        constructor(iface, target) {
            super(); this.iface = iface; this.target = this.g_name = target;
            this.properties = iface === ROOT ? {Features: new GLib.Variant('as', ['phone']),
                DeviceName: new GLib.Variant('s', 'Computer'), Errors: new GLib.Variant('a{ss}', {})}
                : {Visibility: new GLib.Variant('s', 'hidden'), BluetoothScan: new GLib.Variant('b', false),
                    DownloadDir: new GLib.Variant('s', '/tmp/received files'), Discovering: new GLib.Variant('b', false)};
        }
        get_cached_property(key) { return this.properties[key] ?? null; }
        set(key, value) { this.properties[key] = value; this.emit('g-properties-changed'); }
        call(method, parameters, flags, _timeout, token, callback) {
            assert(flags === Gio.DBusCallFlags.NO_AUTO_START, 'every adapter call forbids implicit activation');
            const call = {proxy: this, method, parameters, flags, token, stale: this.target !== owner};
            calls.push(call);
            const reply = error => {
                if (method === 'CancelTransfer' && cancelFailures > 0) {
                    cancelFailures--;
                    error = Gio.DBusError.new_for_dbus_error('org.freedesktop.DBus.Error.Failed', 'temporary cancel failure');
                }
                error ??= callError(call);
                if (error || fail) {
                    call.error = error ?? new Error('private bus failure');
                    callback(this, {error: call.error});
                    return;
                }
                const args = parameters?.deep_unpack();
                if (method === 'EnableFeature' || method === 'DisableFeature') {
                    const features = this.properties.Features.deep_unpack().filter(feature => feature !== args[0]);
                    if (method === 'EnableFeature') features.push(args[0]);
                    this.set('Features', new GLib.Variant('as', features));
                } else if (method === 'org.freedesktop.DBus.Properties.Set') {
                    assert(args[0] === SHARE, 'share properties use the QuickShare interface');
                    this.set(args[1], args[2]);
                } else if (method === 'GetManagedObjects') {
                    callback(this, {variant: new GLib.Variant('(a{oa{sa{sv}}})', [objects])});
                    return;
                } else if (method === 'StartDiscovery' || method === 'StopDiscovery') {
                    if (method === 'StartDiscovery')
                        this.set('DiscoveryFailed', new GLib.Variant('b', false));
                    this.set('Discovering', new GLib.Variant('b', method === 'StartDiscovery'));
                } else if (method === 'PrepareFiles' || method === 'SendText') {
                    callback(this, {variant: new GLib.Variant('(s)', ['outgoing-id'])});
                    return;
                }
                callback(this, {});
            };
            if (method === 'EnableFeature' && deferEnable) enableReply = reply;
            else if (method === 'DisableFeature' && deferDisable) disableReply = reply;
            else if (method === 'StartDiscovery' && deferDiscovery) discoveryReply = reply;
            else if (['PrepareFiles', 'SendText'].includes(method) && deferSend) sendReply = reply;
            else if (method === 'StartTransfer' && deferStart) startReply = reply;
            else if (method === 'CancelTransfer' && deferCancel) cancelReplies.push(reply);
            else if (method === 'GetManagedObjects' && deferObjects) objectsReply = reply;
            else reply();
        }
        call_finish(result) { if (result.error) throw result.error; return result.variant ?? null; }
    }
    const bus = {
        call(destination, path, iface, method, args, _replyType, flags, _timeout, _token, callback) {
            busCalls++;
            if (destination === BUS) {
                assert(iface === ROOT && method === 'DisableFeature' && flags === Gio.DBusCallFlags.NO_AUTO_START,
                    'off addresses current owner without activation');
                const target = proxies.filter(proxy => proxy.iface === ROOT && proxy.target === owner).at(-1);
                if (target) target.call(method, args, flags, _timeout, _token, callback);
                else callback(bus, {});
                return;
            }
            assert(destination === 'org.freedesktop.DBus' && flags === Gio.DBusCallFlags.NO_AUTO_START,
                'explicit activation goes only through the bus');
            if (method === 'StartServiceByName') {
                same(args.deep_unpack(), [BUS, 0], 'activate the Connect name');
                activations++;
                const reply = () => {
                    if (fail) { callback(bus, {error: new Error('activation failed')}); return; }
                    owner = ':1.quick-share';
                    for (const watcher of watches.values()) watcher.appeared(bus, BUS, owner);
                    callback(bus, {});
                };
                if (deferActivation) activationReply = reply;
                else reply();
            } else {
                assert(method === 'GetNameOwner', 'only get owner after explicit activation');
                callback(bus, {variant: new GLib.Variant('(s)', [owner])});
            }
        },
        call_finish(result) { if (result.error) throw result.error; return result.variant ?? null; },
    };
    const fakeGio = {DBus: {session: bus}, DBusProxyFlags: Gio.DBusProxyFlags, DBusCallFlags: Gio.DBusCallFlags, DBusError: Gio.DBusError,
        BusNameWatcherFlags: Gio.BusNameWatcherFlags, Cancellable: Gio.Cancellable, File: Gio.File, IOErrorEnum: Gio.IOErrorEnum,
        bus_watch_name_on_connection(connection, name, flags, appeared, vanished) {
            assert(connection === bus && name === BUS && flags === Gio.BusNameWatcherFlags.NONE,
                'watcher must never auto-start');
            watches.set(++serial, {appeared, vanished});
            return serial;
        },
        bus_unwatch_name(id) { assert(watches.delete(id), 'release name watcher'); },
        DBusProxy: {
            new(connection, flags, _info, target, path, iface, token, callback) {
                assert(connection === bus && flags === Gio.DBusProxyFlags.DO_NOT_AUTO_START &&
                    (iface === `${ROOT}.Transfer` ? /^\/org\/gnome\/Andromeda\/Connect\/transfer\/\w+$/.test(path)
                        : path === '/org/gnome/Andromeda/Connect'), 'proxies use the correct path without activating the daemon');
                tokens.push(token);
                const object = new Proxy(iface, target);
                object.path = path;
                const medium = transferMedia.get(path.split('/').at(-1));
                if (iface === `${ROOT}.Transfer` && medium)
                    object.properties.Medium = new GLib.Variant('s', medium);
                proxies.push(object);
                if (deferProxies) proxyReplies.push(() => callback(null, object));
                else callback(null, object);
            },
            new_finish(result) { return result; },
        },
    };
    const log = message => logs.push(message);
    const Service = new Function('Gio', 'GLib', 'GObject', 'installPhoneService', 'updateQuickShareDevices', 'console',
        `${strip(read('lib/quickShareService.js'))}\nreturn QuickShareService;`)(fakeGio, glib,
        {Object: GObject.Object, TYPE_STRING: GObject.TYPE_STRING, TYPE_JSOBJECT: GObject.TYPE_JSOBJECT, TYPE_BOOLEAN: GObject.TYPE_BOOLEAN,
            registerClass: (metadata, klass) => GObject.registerClass({...metadata, GTypeName: `QuickShareTest${++fixtureId}`}, klass)},
        () => installations++, updateQuickShareDevices, {warn: log, error: log});
    const service = new Service('/extension');
    const connections = new Map();
    service.connectObject = (...args) => {
        const owner = args.pop();
        const ids = connections.get(owner) ?? [];
        for (let i = 0; i < args.length; i += 2)
            ids.push(service.connect(args[i], args[i + 1]));
        connections.set(owner, ids);
    };
    service.disconnectObject = owner => {
        for (const id of connections.get(owner) ?? [])
            service.disconnect(id);
        connections.delete(owner);
    };
    if (enable)
        service.enable(settings);
    return {service, settings, proxies, calls, watches, tokens, transferMedia, logs,
        get busCalls() { return busCalls; },
        get activations() { return activations; }, get installations() { return installations; },
        get root() { return proxies.filter(proxy => proxy.iface === ROOT).at(-1); },
        get share() { return proxies.filter(proxy => proxy.iface === SHARE).at(-1); },
        get manager() { return proxies.filter(proxy => proxy.iface === MANAGER).at(-1); },
        set fail(value) { fail = value; }, set deferActivation(value) { deferActivation = value; },
        set deferEnable(value) { deferEnable = value; }, set deferProxies(value) { deferProxies = value; },
        set deferDisable(value) { deferDisable = value; },
        set deferDiscovery(value) { deferDiscovery = value; }, set deferSend(value) { deferSend = value; },
        set deferStart(value) { deferStart = value; }, set cancelFailures(value) { cancelFailures = value; },
        set deferCancel(value) { deferCancel = value; },
        replyCancel(error) { for (const reply of cancelReplies.splice(0)) reply(error); },
        set deferObjects(value) { deferObjects = value; }, set objects(value) { objects = value; },
        replyDiscovery(error) { discoveryReply(error); }, replySend(error) { sendReply(error); }, replyObjects(error) { objectsReply(error); },
        replyStart(error) { startReply(error); },
        replyActivation() { activationReply(); }, replyEnable(error) { enableReply(error); },
        replyDisable() { disableReply(); },
        createService: () => new Service('/extension'),
        replyProxies() { for (const reply of proxyReplies.splice(0)) reply(); },
        appear(value = ':1.existing') { owner = value; for (const watcher of watches.values()) watcher.appeared(bus, BUS, owner); },
        vanish() { owner = null; for (const watcher of watches.values()) watcher.vanished(); },
    };
}
{
    const f = serviceFixture();
    await flush();
    assert(!f.activations && !f.installations && !f.proxies.length && !f.calls.length, 'no work or activation at rest');
    assert(f.service.state.hiddenNearby === 0, 'hidden nearby defaults to zero before attachment');
    assert(f.service.state.bluetoothSupport === '', 'Bluetooth support is unknown before attachment');
    f.settings.set_boolean('quick-share-bluetooth-scan', false);
    assert(!f.activations, 'Bluetooth settings do not wake the daemon');
    f.appear();
    await flush();
    assert(!f.activations && f.proxies.length === 3, 'an existing service is observed without activation');
    assert(f.service.state.hiddenNearby === 0, 'a daemon without HiddenNearby defaults to zero');
    assert(f.service.state.bluetoothSupport === '', 'an older daemon can omit BluetoothSupport');
    assert(f.share.get_cached_property('BluetoothScan').deep_unpack() === false, 'Bluetooth mirrors on owner arrival');
    assert(!f.calls.some(call => call.method === 'EnableFeature'), 'owner arrival does not enable the feature');
    f.settings.set_boolean('quick-share-bluetooth-scan', true);
    await flush();
    assert(f.share.get_cached_property('BluetoothScan').deep_unpack(), 'Bluetooth mirrors settings changes');
    await f.service.toggle();
    assert(f.service.state.visibility === 'everyone' && !f.activations, 'tile enables and writes everyone on existing daemon');
    same(f.root.get_cached_property('Features').deep_unpack(), ['phone', 'quick-share'], 'first use preserves Phone Link');
    await f.service.toggle();
    assert(f.service.state.visibility === 'hidden', 'second click writes hidden');
    await f.service.setVisibility('everyone-temporary');
    assert(f.service.state.visibility === 'everyone-temporary', 'temporary visibility is a daemon property');
    f.root.set('Errors', new GLib.Variant('a{ss}', {'quick-share': 'private error'}));
    assert(f.service.state.error, 'daemon errors mark unavailable');
    f.root.set('Errors', new GLib.Variant('a{ss}', {phone: 'unrelated'}));
    assert(!f.service.state.error, 'Phone Link errors do not affect Quick Share');
    f.root.set('Errors', new GLib.Variant('a{ss}', {'quick-share': 'mdns-unavailable'}));
    assert(!f.service.state.discoveryFailed, 'a publish error does not become a browse error');
    f.share.set('DiscoveryFailed', new GLib.Variant('b', true));
    assert(f.service.state.connected && f.service.state.discoveryFailed, 'the adapter exposes the daemon browse failure');
    assert(await f.service.startDiscovery() && !f.service.state.discoveryFailed,
        'StartDiscovery clears the preceding browse failure');
    await f.service.stopDiscovery();
    assert(await f.service.receivedFiles() === 'file:///tmp/received%20files', 'DownloadDir becomes a file URI');
    await f.service.answer('offer', true);
    await f.service.answer('other', false);
    same(f.calls.filter(call => call.method === 'AnswerTransfer').map(call => call.parameters.deep_unpack()),
        [['offer', true], ['other', false]], 'accept and decline map to actual AnswerTransfer API');
    let incoming, changed, nearby = 0;
    const signalIds = [f.service.connect('incoming', (_service, id, info) => { incoming = {id, info}; }),
        f.service.connect('transfer', (_service, id, state, info) => { changed = {id, state, info}; }),
        f.service.connect('nearby', () => nearby++)];
    f.share.emit('g-signal', ':1.other', 'IncomingTransfer', new GLib.Variant('(sa{sv})', ['other', {}]));
    assert(!incoming, 'only the Connect owner supplies directed offers');
    f.share.emit('g-signal', f.share.target, 'IncomingTransfer', new GLib.Variant('(sa{sv})', ['receive', {
        'device-name': new GLib.Variant('s', '<Paired phone>'), pin: new GLib.Variant('s', '4321'),
        'total-size': new GLib.Variant('t', 1200), trusted: new GLib.Variant('b', false),
        'device-id': new GLib.Variant('s', 'paired-id'), linked: new GLib.Variant('b', true),
        kind: new GLib.Variant('s', 'files'), files: new GLib.Variant('a(st)', [['<file>', 1200]]),
    }]));
    same(incoming, {id: 'receive', info: {deviceName: '<Paired phone>', deviceId: 'paired-id', linked: true,
        totalSize: 1200, pin: '4321', kind: 'files', trusted: false, files: [{name: '<file>', size: 1200}]}},
    'normalize linked offer identity and trust on the D-Bus boundary');
    f.share.emit('g-signal', f.share.target, 'TransferChanged', new GLib.Variant('(ssa{sv})', ['receive', 'done', {
        paths: new GLib.Variant('as', ['/tmp/<file>']), text: new GLib.Variant('s', '<text>'),
    }]));
    same(changed, {id: 'receive', state: 'done', info: {paths: ['/tmp/<file>'], text: '<text>'}}, 'completion fields');
    f.share.emit('g-signal', f.share.target, 'TransferChanged', new GLib.Variant('(ssa{sv})', ['receive', 'failed', {
        error: new GLib.Variant('s', 'unsupported'),
    }]));
    assert(changed.state === 'failed' && changed.info.error === 'unsupported', 'failure reason survives the D-Bus adapter');
    f.share.emit('g-signal', f.share.target, 'IncomingTransfer', new GLib.Variant('(sa{sv})', ['local-receive', {
        protocol: new GLib.Variant('s', 'localsend'),
    }]));
    same(incoming, {id: 'local-receive', info: {protocol: 'localsend'}}, 'the adapter preserves the incoming offer protocol');
    f.share.emit('g-signal', f.share.target, 'NearbySharing', new GLib.Variant('()', []));
    assert(nearby === 1, 'NearbySharing has no payload');
    for (const id of signalIds) f.service.disconnect(id);
    const oldProxies = [...f.proxies];
    const supportChanges = [];
    const supportSignal = f.service.connect('changed', () => supportChanges.push(f.service.state.bluetoothSupport));
    const supports = ['', 'ok', 'no-extended', 'no-le', 'off', 'none'];
    for (const support of supports)
        f.share.set('BluetoothSupport', new GLib.Variant('s', support));
    same(supportChanges, supports, 'Bluetooth support updates are published through changed');
    f.service.disconnect(supportSignal);
    const counts = [];
    const countSignal = f.service.connect('changed', () => counts.push(f.service.state.hiddenNearby));
    for (const count of [1, 0, 2])
        f.share.set('HiddenNearby', new GLib.Variant('u', count));
    f.vanish();
    same(counts, [1, 0, 2, 0], 'hidden nearby changes are published through changed and cleared on owner loss');
    assert(f.service.state.bluetoothSupport === '', 'Bluetooth support resets when the daemon exits');
    f.service.disconnect(countSignal);
    assert(f.service.state.error && !f.service.state.connected && oldProxies.every(proxy => !proxy.signals.size),
        'owner loss drops every old signal');
    f.appear(':1.replacement');
    await flush();
    assert(!f.service.state.error && f.share.get_cached_property('BluetoothScan').deep_unpack(), 'reconnect mirrors Bluetooth again');
    await f.service.disable(true);
    same(f.root.get_cached_property('Features').deep_unpack(), ['phone'], 'off removes only Quick Share');
    assert(!f.watches.size && !f.settings.signals.size && f.tokens.every(token => token.is_cancelled()) &&
        f.proxies.every(proxy => !proxy.signals.size), 'disable releases watcher, settings, proxies and cancellables');
    await f.service.disable(true);
}
{
    const f = serviceFixture();
    f.fail = true;
    assert(!await f.service.toggle() && f.service.state.error, 'activation failure is unavailable');
    f.fail = false;
    assert(await f.service.toggle() && f.activations === 2 && f.service.state.visibility === 'everyone', 'click retries activation');
    f.fail = true;
    assert(!await f.service.setVisibility('hidden') && f.service.state.visibility === 'everyone' && f.service.state.error,
        'failed property write retains real visibility');
    f.fail = false;
    assert(await f.service.setVisibility('hidden') && !f.service.state.error, 'property failure can retry');
    await f.service.disable();
    assert(!f.calls.some(call => call.method === 'DisableFeature'), 'lock/teardown preserves configured feature');
}
{
    const {service, logs, settings} = serviceFixture();
    const failure = new Error('Quick Share call failed');
    const cancelled = new Gio.IOErrorEnum({code: Gio.IOErrorEnum.CANCELLED, message: 'Call canceled'});
    assert(!await service._queue(() => { throw failure; }) && service.state.error &&
        logs.length === 1 && logs[0].startsWith('Andromeda Quick Share: Quick Share call failed\n'),
    'a current queued call logs its error once and marks the service unavailable');
    assert(!await service._queue(() => { throw cancelled; }) && logs.length === 1,
        'a canceled call does not log an error');
    for (const reenable of [false, true]) {
        if (reenable)
            service.enable(settings);
        let reject;
        const work = service._queue(() => new Promise((_resolve, fail) => { reject = fail; }));
        await flush();
        const disabled = service.disable();
        if (reenable)
            service.enable(settings);
        reject(failure);
        assert(!await work && logs.length === 1, 'a disabled or stale call does not log an error');
        await disabled;
    }
    await service.disable();
}
for (const outcome of ['failed', 'cancelled', 'stale']) {
    const f = serviceFixture();
    const failure = outcome === 'cancelled'
        ? new Gio.IOErrorEnum({code: Gio.IOErrorEnum.CANCELLED, message: 'Call canceled'})
        : new Error('GetManagedObjects failed');
    f.deferObjects = true;
    f.appear();
    await flush();
    const generation = f.service.ownerGeneration;
    if (outcome === 'stale') {
        f.deferObjects = false;
        f.appear(':1.replacement');
        await flush();
    }
    f.replyObjects(failure);
    await flush();
    if (outcome === 'failed')
        assert(f.logs.length === 1 && f.logs[0].startsWith('Andromeda Quick Share: GetManagedObjects failed\n'),
            'a current attach failure logs once');
    else
        assert(!f.logs.length, `a ${outcome} attachment failure does not log`);
    assert(f.service.attached && f.service.ownerGeneration === generation + Number(outcome === 'stale'),
        'only replacement changes the owner generation, and a failed snapshot leaves the proxies attached');
    await f.service.disable();
}
for (const queued of [true, false]) {
    const f = serviceFixture();
    f.deferEnable = true;
    const cancellable = new Gio.Cancellable();
    const blocker = queued ? f.service.start() : null;
    const write = f.service.setVisibility('everyone', cancellable);
    await flush();
    assert(f.calls.some(call => call.method === 'EnableFeature'), 'the test blocks Quick Share startup');
    cancellable.cancel();
    f.replyEnable();
    await blocker;
    assert(!await write && !f.calls.some(call => call.parameters?.deep_unpack()?.[1] === 'Visibility'),
        `canceling visibility ${queued ? 'in the queue' : 'during startup'} skips the property write`);
    const retry = new Gio.Cancellable();
    assert(await f.service.setVisibility('hidden', retry) && f.calls.at(-1).token === retry,
        'the visibility property uses the caller’s cancellable and can still be written after cancellation');
    await f.service.disable();
}
for (const failed of [false, true]) {
    const f = serviceFixture();
    f.appear();
    await flush();
    f.deferEnable = true;
    const write = f.service.setVisibility('everyone');
    await flush();
    assert(f.calls.at(-1).method === 'EnableFeature', 'the old owner is still enabling Quick Share');
    f.appear(':1.replacement');
    await flush();
    f.replyEnable(failed ? new Error('old owner enable failed') : null);
    assert(!await write && f.service.state.connected && !f.service.state.error && !f.logs.length &&
        !f.calls.some(call => call.parameters?.deep_unpack()?.[1] === 'Visibility'),
    'a replaced owner’s enable reply never writes visibility or marks the replacement unavailable');
    await f.service.disable();
}
{
    const f = serviceFixture();
    f.deferActivation = true;
    const work = f.service.toggle();
    await flush();
    const done = f.service.disable(true);
    f.replyActivation();
    await work; await done;
    assert(!f.calls.some(call => call.method === 'EnableFeature') && !f.watches.size && !f.settings.signals.size,
        'off during activation never enables or attaches a late proxy');
}
{
    const f = serviceFixture();
    f.deferEnable = true;
    const work = f.service.toggle();
    await flush();
    const done = f.service.disable(true);
    f.replyEnable();
    await work; await done;
    same(f.calls.filter(call => ['EnableFeature', 'DisableFeature'].includes(call.method)).map(call => call.method),
        ['EnableFeature', 'DisableFeature'], 'off waits for a pending enable before removing it');
    assert(!f.calls.some(call => call.parameters?.deep_unpack()?.[1] === 'Visibility'), 'late enable never writes visibility');
}
{
    const f = serviceFixture();
    f.deferProxies = true;
    f.appear();
    f.root.properties.Features = new GLib.Variant('as', ['phone', 'quick-share']);
    await f.service.disable(true);
    f.replyProxies();
    await flush();
    assert(f.proxies.every(proxy => !proxy.signals.size) && !f.settings.signals.size &&
        !f.root.get_cached_property('Features').deep_unpack().includes('quick-share'),
        'off during proxy construction removes the feature without connecting late signals');
}
{
    const f = serviceFixture();
    f.appear(); await flush();
    await f.service.toggle();
    f.deferDisable = true;
    const done = f.service.disable(true);
    await flush();
    const replacement = f.createService();
    replacement.enable(f.settings);
    f.appear(); await flush();
    const work = replacement.toggle();
    await flush();
    assert(f.calls.filter(call => call.method === 'EnableFeature').length === 1,
        'rapid re-enable waits for previous removal');
    f.replyDisable(); await done; await work; await flush();
    same(f.calls.filter(call => ['EnableFeature', 'DisableFeature'].includes(call.method)).map(call => call.method),
        ['EnableFeature', 'DisableFeature', 'EnableFeature'], 'off/on feature mutations stay ordered across instances');
    await replacement.disable();
}

const nearbyProperties = (id, name = '<Phone>', type = 'phone') => ({[NEARBY]: {
    Id: new GLib.Variant('s', id), Name: new GLib.Variant('s', name), Type: new GLib.Variant('s', type)}});
function nearbyServiceFixture(options) {
    const f = serviceFixture(options);
    f.objects = {[nearbyPath('nearby_id')]: nearbyProperties('nearby-id')};
    return f;
}
{
    const f = serviceFixture();
    f.objects = {[nearbyPath('one')]: nearbyProperties('one'),
        '/org/gnome/Andromeda/Connect/device/phone': {[`${ROOT}.Device`]: {}}};
    f.deferObjects = true;
    f.appear(); await flush();
    f.manager.emit('g-signal', ':1.peer', 'InterfacesRemoved', new GLib.Variant('(oas)', [nearbyPath('one'), [NEARBY]]));
    const tablet = nearbyProperties('two', 'Tablet', 'tablet');
    tablet[NEARBY].EndpointKey = new GLib.Variant('s', 'tablet-endpoint');
    tablet[NEARBY].Protocol = new GLib.Variant('s', 'localsend');
    f.manager.emit('g-signal', ':1.peer', 'InterfacesAdded', new GLib.Variant('(oa{sa{sv}})',
        [nearbyPath('two'), tablet]));
    f.replyObjects(); await flush();
    same(f.service.devices.map(device => [device.id, device.typeLabel, device.endpointKey, device.protocol]),
        [['two', 'Tablet', 'tablet-endpoint', 'localsend']], 'ObjectManager replays changes and retains the Nearby protocol');
    f.manager.emit('g-signal', ':1.peer', 'InterfacesRemoved', new GLib.Variant('(oas)',
        [nearbyPath('two'), [`${ROOT}.Device`]]));
    assert(f.service.devices.length === 1, 'only removing Nearby removes a device');
    for (let i = 0; i < 40; i++)
        f.manager.emit('g-signal', ':1.peer', 'InterfacesAdded', new GLib.Variant('(oa{sa{sv}})',
            [nearbyPath(i), nearbyProperties(String(i))]));
    assert(f.service.devices.length === 32, 'adapter enforces the nearby cap');
    f.vanish();
    assert(!f.service.devices.length && !f.manager.signals.size, 'owner loss clears nearby objects and subscriptions');
    await f.service.disable();
}
{
    const f = nearbyServiceFixture();
    assert(await f.service.startDiscovery(), 'dialog discovery activates and enables Quick Share');
    assert(f.activations === 1 && f.installations === 1 && f.service.state.discovering, 'Discovering reflects daemon property');
    await f.service.startDiscovery();
    assert(f.calls.filter(call => call.method === 'StartDiscovery').length === 1, 'one start per dialog');
    const id = await f.service.sendFiles('nearby-id', selection.paths);
    assert(id === 'outgoing-id', 'SendFiles returns the transfer id');
    same(f.calls.find(call => call.method === 'PrepareFiles').parameters.deep_unpack(),
        ['nearby-id', selection.paths], 'PrepareFiles exact wire shape');
    same(f.calls.find(call => call.method === 'StartTransfer').parameters.deep_unpack(), [id],
        'Shell confirms the prepared transfer id before sending');
    await f.service.cancelTransfer(id);
    same(f.calls.find(call => call.method === 'CancelTransfer').parameters.deep_unpack(), [id], 'CancelTransfer exact wire shape');
    await f.service.stopDiscovery();
    await f.service.stopDiscovery();
    await f.service.disable();
    same(f.calls.filter(call => ['StartDiscovery', 'StopDiscovery'].includes(call.method)).map(call => call.method),
        ['StartDiscovery', 'StopDiscovery'], 'normal close and destroy/disable pair discovery once');
}
{
    const f = nearbyServiceFixture();
    await f.service.startDiscovery();
    const text = '  https://example.org\n';
    const id = await f.service.sendText('nearby-id', text, true);
    const {parameters} = f.calls.find(call => call.method === 'SendText');
    assert(id === 'outgoing-id' && parameters.get_type_string() === '(ssb)', 'SendText returns the id and uses (ssb)');
    same(parameters.deep_unpack(), ['nearby-id', text, true], 'SendText preserves the exact clipboard contents and URL flag');
    assert(!f.calls.some(call => ['PrepareFiles', 'StartTransfer'].includes(call.method)), 'SendText starts in the daemon');
    await f.service.disable();
}
for (const [disable, lostReply] of [[false, false], [true, false], [false, true], [true, true]]) {
    const f = serviceFixture();
    f.deferDiscovery = true;
    const started = f.service.startDiscovery();
    await flush();
    const share = f.share;
    if (lostReply)
        share.set('Discovering', new GLib.Variant('b', true));
    const closed = disable ? f.service.disable(true) : f.service.stopDiscovery();
    assert(!f.calls.some(call => call.method === 'StopDiscovery'), 'stop waits for in-flight StartDiscovery');
    f.replyDiscovery(lostReply ? new Error('Discovery reply lost') : null);
    assert(await started === (!disable && !lostReply), 'the discovery result reflects its reply and the service lifetime');
    await closed;
    const discoveryCalls = f.calls.filter(call => ['StartDiscovery', 'StopDiscovery'].includes(call.method));
    same(discoveryCalls.map(call => call.method), ['StartDiscovery', 'StopDiscovery'],
        `close/disable during discovery start: ${disable}, lost reply: ${lostReply}`);
    assert(discoveryCalls.every(call => call.proxy === share) && !share.get_cached_property('Discovering').deep_unpack(),
        'a dispatched start is stopped on the same owner');
    if (!disable) await f.service.disable();
}
{
    const f = serviceFixture();
    f.deferActivation = true;
    const started = f.service.startDiscovery();
    await flush();
    const closed = f.service.stopDiscovery();
    f.replyActivation(); await started; await closed;
    assert(!f.calls.some(call => ['StartDiscovery', 'StopDiscovery'].includes(call.method)),
        'close before activation completes never starts discovery');
    await f.service.disable();
}
for (const pending of [false, true]) {
    const f = nearbyServiceFixture();
    await f.service.startDiscovery();
    f.deferSend = pending;
    const sent = f.service.sendFiles('nearby-id', selection.paths);
    await flush();
    const done = f.service.disable(true);
    if (pending) f.replySend();
    await sent; await done;
    const methods = f.calls.map(call => call.method);
    assert(methods.includes('StartTransfer') === !pending, 'disable lets only confirmed sends start');
    assert(methods.filter(method => method === 'StopDiscovery').length === 1 &&
        methods.filter(method => method === 'CancelTransfer').length === 1 &&
        methods.indexOf('CancelTransfer') < methods.indexOf('DisableFeature'), `disable cancels an active/pending send before feature off: ${pending}`);
    assert(f.tokens.every(token => token.is_cancelled()), 'cleanup finishes before canceling tokens');
}
for (const terminal of [false, true]) {
    const f = serviceFixture();
    f.appear();
    await flush();
    let reply;
    const phones = {prepareFiles(id, paths, expectedOwner, token) {
        same([id, paths], ['paired-id', selection.paths], 'linked send passes the paired id and paths to Phone Link');
        assert(expectedOwner === f.share.target, 'linked send pins Phone Link to the Quick Share owner');
        assert(!token.is_cancelled(), 'linked send uses the transfer tracker lifetime');
        return new Promise(resolve => { reply = resolve; });
    }};
    const sent = f.service.sendLinkedFiles(phones, 'paired-id', selection.paths);
    await flush();
    f.share.emit('g-signal', f.share.target, 'TransferChanged', new GLib.Variant('(ssa{sv})', ['linked-id', 'connecting', {
        linked: new GLib.Variant('b', true), 'device-name': new GLib.Variant('s', 'Paired phone'),
    }]));
    if (terminal)
        f.share.emit('g-signal', f.share.target, 'TransferChanged', new GLib.Variant('(ssa{sv})', ['linked-id', 'done', {}]));
    const disabled = terminal ? null : f.service.disable();
    assert(!f.calls.some(call => call.method === 'CancelTransfer'), 'a pending Device.SendFiles must return its id before cancellation');
    reply('linked-id');
    assert(await sent === (terminal ? 'linked-id' : null), 'the tracker returns the Phone Link transfer id while enabled');
    if (terminal)
        same(f.service.transferState('linked-id'), {state: 'done', info: {linked: true, deviceName: 'Paired phone'}},
            'early linked signals use the shared state cache');
    await (disabled ?? f.service.disable());
    assert(!f.calls.some(call => ['PrepareFiles', 'EnableFeature'].includes(call.method)), 'linked send needs neither nearby send nor Quick Share activation');
    same(f.calls.filter(call => call.method === 'CancelTransfer').map(call => call.parameters.deep_unpack()),
        terminal ? [] : [['linked-id']], 'disable cancels only an unfinished linked transfer through Quick Share');
}
{
    const f = nearbyServiceFixture();
    await f.service.startDiscovery();
    f.deferSend = true;
    const sent = f.service.sendFiles('nearby-id', folderSelection.paths);
    await flush();
    const closed = f.service.stopDiscovery();
    f.replySend();
    assert(!await sent, 'a prepared folder never starts after the panel closes');
    await closed;
    assert(!f.calls.some(call => call.method === 'StartTransfer'), 'no confirmation after panel close');
    same(f.calls.find(call => call.method === 'CancelTransfer').parameters.deep_unpack(), ['outgoing-id'],
        'closing discards the prepared transfer');
    await f.service.disable();
}
for (const [cancelFailures, startError] of [[0, null], [1, null], [2, null], [1, new Error('confirmation timed out')]]) {
    const f = nearbyServiceFixture();
    await f.service.startDiscovery();
    let outcomes = 0;
    const signal = f.service.connect('send-outcome', () => outcomes++);
    f.deferStart = true;
    f.cancelFailures = cancelFailures;
    const sent = f.service.sendFiles('nearby-id', selection.paths);
    await flush();
    const closed = f.service.stopDiscovery();
    const methods = () => f.calls.map(call => call.method)
        .filter(method => ['StartTransfer', 'CancelTransfer', 'StopDiscovery'].includes(method));
    same(methods(), ['StartTransfer', 'CancelTransfer'], 'close attempts cancellation during confirmation');
    f.replyStart(startError);
    assert(await sent === null && outcomes === 0, 'a closed panel receives no pending transfer ID or outcome');
    await closed;
    const expected = ['StartTransfer', 'CancelTransfer', 'StopDiscovery'];
    same(methods(), expected, 'settling confirmation asks no second cancel, accepted or rejected');
    assert(!f.service._sends.size, 'the cancel reply ends the send record either way');
    f.service.disconnect(signal);
    await f.service.disable();
    same(methods(), expected, 'disable asks nothing more for a send whose cancel was answered');
}
for (const close of [false, true]) {
    const f = nearbyServiceFixture();
    await f.service.startDiscovery();
    f.deferSend = true;
    const sent = f.service.sendFiles('nearby-id', selection.paths);
    await flush();
    const closed = close ? f.service.stopDiscovery() : null;
    f.replySend(new Error('preparation timed out'));
    assert(await sent === null, 'failed preparation returns no transfer ID');
    await closed;
    assert(f.service.state.connected && !f.service.state.error &&
        !f.calls.some(call => ['StartTransfer', 'CancelTransfer'].includes(call.method)),
    `failed preparation keeps the daemon available and starts no transfer (panel closed: ${close})`);
    await f.service.disable();
}
{
    const f = nearbyServiceFixture();
    await f.service.startDiscovery();
    const sent = f.service.sendFiles('nearby-id', selection.paths);
    const closed = f.service.stopDiscovery();
    await sent; await closed;
    assert(!f.calls.some(call => call.method === 'PrepareFiles'), 'closing before a queued send starts never opens or sends files');
    await f.service.disable();
}
{
    const f = nearbyServiceFixture();
    await f.service.startDiscovery();
    f.deferSend = true;
    const sent = f.service.sendFiles('nearby-id', selection.paths);
    await flush();
    for (const [state, info] of [['waiting', {pin: new GLib.Variant('s', '9876')}],
        ['transferring', {done: new GLib.Variant('t', 3), total: new GLib.Variant('t', 10)}], ['done', {}]])
        f.share.emit('g-signal', f.share.target, 'TransferChanged', new GLib.Variant('(ssa{sv})', ['outgoing-id', state, info]));
    f.replySend(); await sent;
    same(f.service.transferState('outgoing-id'), {state: 'done', info: {pin: '9876', done: 3, total: 10}},
        'signals preceding the method reply retain latest state and code');
    await f.service.disable();
    assert(!f.calls.some(call => call.method === 'CancelTransfer'), 'a completed send is never canceled on disable');
}

{
    const f = serviceFixture();
    f.appear();
    await flush();
    const media = [];
    f.service.connect('transfer-medium', (_service, id, medium) => media.push([id, medium]));
    const incoming = id => f.share.emit('g-signal', f.share.target, 'IncomingTransfer', new GLib.Variant('(sa{sv})', [id, {}]));
    const transfer = (id, state) => f.share.emit('g-signal', f.share.target, 'TransferChanged',
        new GLib.Variant('(ssa{sv})', [id, state, {}]));
    f.transferMedia.set('one', 'bluetooth');
    incoming('one');
    await flush();
    const bluetooth = f.proxies.at(-1);
    assert(bluetooth.iface === `${ROOT}.Transfer` && bluetooth.path.endsWith('/transfer/one'), 'open this incoming transfer object');
    incoming('one');
    bluetooth.set('Unrelated', new GLib.Variant('s', 'test'));
    transfer('one', 'transferring');
    bluetooth.set('Medium', new GLib.Variant('s', 'wifi-hotspot'));
    bluetooth.set('Medium', new GLib.Variant('s', 'wifi-direct'));
    same(media, [['one', 'bluetooth'], ['one', 'wifi-hotspot'], ['one', 'wifi-direct']],
        'read the initial medium and follow property changes without duplicating them');
    transfer('one', 'done');
    assert(!bluetooth.signals.size && f.tokens.at(-1).is_cancelled(), 'terminal state detaches the medium proxy');
    f.deferProxies = true;
    f.transferMedia.set('late', 'wifi-lan');
    incoming('late');
    transfer('late', 'failed');
    const late = f.proxies.at(-1);
    assert(f.tokens.at(-1).is_cancelled(), 'terminal state cancels a pending medium lookup');
    f.replyProxies();
    await flush();
    assert(!late.signals.size && media.length === 3, 'a late reply cannot attach or announce a medium');
    f.deferProxies = false;
    f.transferMedia.set('ongoing', 'wifi-lan');
    incoming('ongoing');
    await flush();
    const ongoing = f.proxies.at(-1);
    await f.service.disable();
    assert(!ongoing.signals.size && f.tokens.at(-1).is_cancelled() &&
        !f.calls.some(call => call.method === 'CancelTransfer'), 'disable releases the receive proxy without issuing CancelTransfer');
}

let keyFocus = null;
const stageView = {};
class Actor extends Signals {
    pseudoClasses = new Set();

    constructor({child, ...props} = {}) {
        super(); this.children = []; this.classes = new Set(); this.visible = true; this.opacity = 255;
        this.transitions = new Map(); Object.assign(this, props);
        if (child) this.child = child;
    }
    add_accessible_state(state) { (this.accessibleStates ??= new Set()).add(state); }
    remove_accessible_state(state) { this.accessibleStates?.delete(state); }
    add_effect(effect) { this.effect = effect; }
    set_style(style) { this.style = style; }
    set_position(x, y) { this.x = x; this.y = y; }
    set_pivot_point(x, y) { this.pivot = [x, y]; }
    set_scale(x, y) { this.scale_x = x; this.scale_y = y; }
    get_opacity_override() { return this.opacityOverride ?? -1; }
    set_opacity_override(value) { this.opacityOverride = value; }
    peek_stage_views() { return [stageView]; }
    get_transformed_position() { return [this.x, this.y]; }
    get_resource_scale() { return 1.667; }
    has_allocation() { return Boolean(this.allocation); }
    get_theme_node() {
        const send = this.has_style_class_name('andromeda-share-send-panel');
        return {
            get_length: key => ({'-andromeda-share-panel-width': send ? 344 : 376,
                '-andromeda-share-panel-gap': 8})[key] * theme.scale_factor,
            lookup_length: key => send && key === '-andromeda-share-panel-min-width' ? [true, 288 * theme.scale_factor] : [false, 0],
            get_horizontal_padding: () => (send ? 40 : 32) * theme.scale_factor,
            get_vertical_padding: () => (send ? 40 : 32) * theme.scale_factor,
        };
    }
    get_preferred_height() { return [24, this.naturalHeight ?? 24]; }
    get_preferred_width() {
        if (this.width >= 0)
            return [this.width, this.width];
        if (this.naturalWidth !== undefined)
            return [this.naturalWidth, this.naturalWidth];
        return this.child?.get_preferred_width() ?? [140, 140];
    }
    get mapped() { return this.visible && !this.dead && (!this.parent || this.parent.mapped); }
    ease({duration, mode, onComplete, onStopped, ...properties}) {
        if (!duration) {
            Object.assign(this, properties);
            onStopped?.(true);
            onComplete?.();
            return;
        }
        for (const [name, target] of Object.entries(properties)) {
            this.remove_transition(name);
            if (this[name] === target)
                continue;
            const id = fakeGLib.timeout_add(GLib.PRIORITY_DEFAULT, duration, () => {
                this.transitions.delete(name);
                Object.assign(this, properties);
                onStopped?.(true);
                onComplete?.();
                return GLib.SOURCE_REMOVE;
            });
            this.transitions.set(name, {target, duration, mode, id, onStopped});
            return;
        }
        onStopped?.(true);
        onComplete?.();
    }
    get_transition(name) { return this.transitions.get(name) ?? null; }
    remove_transition(name) {
        const transition = this.get_transition(name);
        this.transitions.delete(name);
        if (transition) {
            fakeGLib.source_remove(transition.id);
            transition.onStopped?.(false);
        }
    }
    remove_all_transitions() {
        for (const name of this.transitions.keys())
            this.remove_transition(name);
    }
    queue_relayout() { assert(!this.dead, 'relayout is queued on a live actor'); }
    show() { this.visible = true; }
    hide() { if (this.visible) { this.visible = false; this.emit('hide'); } }
    set child(child) { this.children.forEach(item => this.remove_child(item)); if (child) this.add_child(child); }
    get child() { return this.children[0]; }
    set_child(child) { this.child = child; }
    get_first_child() { return this.children[0]; }
    get_parent() { return this.parent; }
    get_last_child() { return this.children.at(-1); }
    get_child_at_index(index) { return this.children[index] ?? null; }
    set_child_at_index(child, index) {
        this.children.splice(this.children.indexOf(child), 1);
        this.children.splice(index < 0 ? this.children.length : index, 0, child);
    }
    get_n_children() { return this.children.length; }
    get_children() { return [...this.children]; }
    contains(actor) { return actor === this || this.children.some(child => child.contains(actor)); }
    grab_key_focus() { shellGlobal.stage.set_key_focus(this); }
    insert_child_at_index(child, index) { this.add_child(child); this.set_child_at_index(child, index); }
    destroy_all_children() { for (const child of [...this.children]) child.destroy(); }
    add_child(child) {
        child.parent?.remove_child(child);
        this.children.push(child);
        child.parent = this;
        this.emit('child-added', child);
    }
    add_style_class_name(name) { this.classes.add(name); }
    has_style_class_name(name) { return this.classes.has(name) || this.style_class?.split(' ').includes(name); }
    remove_style_class_name(name) { this.classes.delete(name); }
    add_style_pseudo_class(name) { this.pseudoClasses.add(name); }
    has_style_pseudo_class(name) { return this.pseudoClasses.has(name); }
    remove_style_pseudo_class(name) { this.pseudoClasses.delete(name); }
    remove_child(child) { this.children = this.children.filter(item => item !== child); child.parent = null; }
    destroy() {
        assert(!this.dead, 'actors and notifications are destroyed once');
        assert(!this.transitions.size, 'destroy releases transitions first');
        // As Clutter's dispose: an actor still on the stage gives up key focus before 'destroy' is emitted.
        if (keyFocus === this)
            shellGlobal.stage.set_key_focus(null);
        this.disposing = true;
        this.parent?.remove_child(this);
        this.emit('destroy');
        shellGlobal.stage.disconnectObject(this);
        for (const child of this.children) child.destroy();
        this.children = [];
        this.signals.clear();
        this.dead = true;
    }
}
class Button extends Actor {
    pressed = false;

    press() { this.pressed = true; }
    fake_release() { this.pressed = false; }
    release() {
        if (this.pressed) {
            this.pressed = false;
            this.emit('clicked');
        }
    }
}
class Label extends Actor {
    constructor(props) { super(props); this.clutter_text = {set: properties => Object.assign(this.clutter_text, properties)}; }
    vfunc_get_preferred_width() { return [12, 140]; }
}
class Row extends Actor {
    constructor(title) { super(); this.label = new Label({text: title}); this.add_child(this.label); }
    setOrnament(value) { this.ornament = value; }
}
class Menu extends Actor {
    constructor() { super(); this.box = new Actor(); this.add_child(this.box); this.actor = this; this.visible = false; }
    setHeader(...args) { this.header = args; }
    addMenuItem(row) { this.add_child(row); }
    open() { this.closed = false; this.visible = true; }
    close() { this.closed = true; this.visible = false; }
}
class Toggle extends Actor { constructor(props) { super(props); this.menu = new Menu(); } }
class Indicator extends Actor { constructor() { super(); this.quickSettingsItems = []; } }
class WifiToggle extends Toggle {
    _shouldShowDevice(device) { return this._nmDevices.has(device) && device.managed; }
    _syncDeviceItem(device) {
        if (this._shouldShowDevice(device))
            this._items.add(device);
        else
            this._items.delete(device);
    }
    _itemActiveChanged() { this.activeCount = this._items.size; }
}
const notificationEvents = [];
class Source extends Actor {
    constructor(props) { super(props); this.policy = {showBanners: true}; this.notifications = []; }
    addNotification(notification) {
        this.notifications.push(notification);
        notificationEvents.push(['post', notification]);
        notification.postedAcknowledged = notification.acknowledged;
        notification.postedUrgency = notification.urgency;
        notification.postedActions = notification.actions.map(action => action.title);
    }
    destroy() { for (const notification of [...this.notifications]) notification.destroy(); super.destroy(); }
}
class Notification extends Actor {
    constructor(props) { super(props); this.actions = []; this.bodies = []; }
    set body(value) { this._body = value; this.bodies?.push(value); }
    get body() { return this._body; }
    clearActions() { this.actions = []; }
    addAction(title, callback) { const action = {title, callback}; this.actions.push(action); return action; }
    notify(name) { this.emit(`notify::${name}`); }
    destroy() {
        notificationEvents.push(['withdraw', this]);
        this.source.notifications = this.source.notifications.filter(item => item !== this);
        super.destroy();
    }
}
class FeatureService extends Signals {
    constructor() {
        super(); this.state = {visibility: 'hidden', deviceName: '<Computer>', hiddenNearby: 0, connected: true};
        this.attached = true;
        this.calls = [];
        this.devices = []; this.states = new Map();
    }
    emit(name, ...args) {
        if (name === 'transfer') this.states.set(args[0], {state: args[1], info: {...this.states.get(args[0])?.info, ...args[2]}});
        super.emit(name, ...args);
    }
    enable(settings) { this.settings = settings; }
    start() { this.calls.push(['start']); return Promise.resolve(true); }
    toggle() { this.calls.push(['toggle']); }
    setVisibility(value) {
        this.calls.push(['visibility', value]);
        return this.visibilityWork ?? Promise.resolve(true);
    }
    receivedFiles() { this.calls.push(['received']); return Promise.resolve('file:///tmp/received'); }
    answer(id, accept) { this.calls.push(['answer', id, accept]); return Promise.resolve(!this.failAnswer); }
    startDiscovery() {
        this.calls.push(['startDiscovery']);
        if (!this.discoveryWork && !this.failDiscovery)
            this.state.discovering = true;
        return this.discoveryWork ?? Promise.resolve(!this.failDiscovery);
    }
    stopDiscovery() { this.calls.push(['stopDiscovery']); return Promise.resolve(); }
    sendFiles(id, paths) { this.calls.push(['sendFiles', id, paths]); return this.sendWork ?? Promise.resolve('outgoing-id'); }
    sendLinkedFiles(phones, id, paths) { return phones.sendFiles(id, paths); }
    sendText(id, text, isUrl) { this.calls.push(['sendText', id, text, isUrl]); return this.sendWork ?? Promise.resolve('outgoing-id'); }
    transferState(id) { return this.states.get(id); }
    cancelTransfer(id) { this.calls.push(['cancelTransfer', id]); return Promise.resolve(true); }
    disable(remove) { this.calls.push(['disable', remove]); }
}
class FeaturePhones extends Signals {
    constructor() { super(); this.list = []; this.calls = []; }
    async enable() { this.enabled = true; }
    disable() { this.enabled = false; this.update([]); }
    update(devices) { this.list = devices; this.emit('changed'); }
    setQuickShareTrusted(id, trusted) {
        this.calls.push(['trust', id, trusted]);
        return this.trustWork ?? Promise.resolve(true);
    }
    sendFiles(id, paths) { this.calls.push(['send', id, paths]); return this.sendWork ?? Promise.resolve('linked-id'); }
}
let now = 0, sourceId = 0;
const timers = new Map(), sources = [], launched = [], shown = [], copied = [], clipboardReads = [];
const fakeGLib = {PRIORITY_DEFAULT: GLib.PRIORITY_DEFAULT, PRIORITY_DEFAULT_IDLE: GLib.PRIORITY_DEFAULT_IDLE, SOURCE_REMOVE: GLib.SOURCE_REMOVE,
    SOURCE_CONTINUE: GLib.SOURCE_CONTINUE, Variant: GLib.Variant, VariantType: GLib.VariantType,
    path_get_basename: GLib.path_get_basename, get_user_cache_dir: GLib.get_user_cache_dir,
    build_filenamev: GLib.build_filenamev, compute_checksum_for_string: GLib.compute_checksum_for_string,
    ChecksumType: GLib.ChecksumType,
    get_monotonic_time: () => now * 1000,
    timeout_add(_priority, ms, callback) { timers.set(++sourceId, {at: now + ms, ms, callback}); return sourceId; },
    idle_add(priority, callback) { return this.timeout_add(priority, 0, callback); },
    source_remove(id) { assert(timers.delete(id), 'cancel only a live progress source'); },
};
function advance(ms, fire = true) {
    now += ms;
    if (!fire) return;
    for (const [id, timer] of [...timers]) {
        if (timer.at <= now) {
            if (!timers.delete(id)) continue;
            if (timer.callback() === GLib.SOURCE_CONTINUE)
                timers.set(id, {...timer, at: now + timer.ms});
        }
    }
}
const display = new Signals(), activated = [], children = [];
const soundCalls = [];
display.get_sound_player = () => ({play_from_theme: (...args) => soundCalls.push(args)});
const layoutManager = new Signals();
const area = {x: 100, y: 46, width: 1200, height: 700};
const secondaryArea = {x: area.x + area.width, y: 246, width: 800, height: 500};
Object.assign(layoutManager, {primaryIndex: 0, primaryMonitor: {index: 0, inFullscreen: false, ...area}, uiGroup: new Actor(), panelBox: new Actor({x: 100, y: 10, height: 36}),
    getWorkAreaForMonitor(index) {
        return this.monitors[index].connector === 'DP-1' ? secondaryArea : area;
    },
    addTopChrome(actor) { this.uiGroup.add_child(actor); }});
layoutManager.primaryMonitor.connector = 'eDP-1';
const secondaryMonitor = {index: 1, inFullscreen: false, connector: 'DP-1', ...secondaryArea};
layoutManager.monitors = [layoutManager.primaryMonitor, secondaryMonitor];
const rightBox = new Actor();
const station = {get_iface: () => 'aqsd0', managed: true};
const wifi = {get_iface: () => 'wlan0', managed: true};
const similarWifi = {get_iface: () => 'aqsd01', managed: true};
const unmanagedWifi = {get_iface: () => 'wlan1', managed: false};
const wifiToggle = new WifiToggle({_nmDevices: new Set([wifi, similarWifi, unmanagedWifi, station]), _items: new Set()});
const stockWifiFilter = wifiToggle._shouldShowDevice;
for (const device of wifiToggle._nmDevices)
    wifiToggle._syncDeviceItem(device);
const networkIndicator = {_wirelessToggle: wifiToggle};
const quickSettings = {menu: new Menu(), mapped: true, reactive: true, container: new Actor(), _network: networkIndicator,
    _indicators: new Actor(), addExternalIndicator() {}};
rightBox.add_child(quickSettings.container);
let grabActor = null;
const main = {layoutManager, overview: new Signals(), modalCount: 0,
    sessionMode: Object.assign(new Signals(), {isLocked: false, currentMode: 'user'}),
    pushModal(actor) {
        main.modalCount++;
        const grab = {actor, prevFocus: keyFocus};
        grab.destroyId = actor.connect('destroy', () => main.popModal(grab));
        // As stock: a saved focus actor is forgotten from its own destroy handler, connected here.
        grab.prevFocusDestroyId = keyFocus?.connect('destroy', () => (grab.prevFocus = null));
        setGrab(actor);
        actor.grab_key_focus();
        return grab;
    },
    popModal(grab) {
        assert(grab.actor === grabActor && main.modalCount === 1, 'incorrect pop');
        grab.actor.disconnect(grab.destroyId);
        main.modalCount--;
        setGrab(null);
        grab.prevFocus?.disconnect(grab.prevFocusDestroyId);
        shellGlobal.stage.set_key_focus(grab.prevFocus);
    },
    messageTray: {add: source => sources.push(source)},
    panel: {_rightBox: rightBox, statusArea: {quickSettings}, mapped: true, translation_y: 0, opacity: 255,
        addToStatusArea(role, chip, index, side) {
            assert(side === 'right' && !this.statusArea[role], 'chip has one right status area entry');
            if (role === 'andromeda-quick-share-receive' || role === 'andromeda-quick-share-send') {
                const [icon, labels] = chip.get_first_child().get_first_child().get_children();
                assert(!chip.container.get_parent() && icon.has_style_pseudo_class('first-child') &&
                    labels.has_style_pseudo_class('last-child'), 'transfer chip styles are seeded before status area insertion');
            }
            this._rightBox.children.splice(index, 0, chip.container);
            chip.container.parent = this._rightBox;
            this.statusArea[role] = chip;
            const destroyId = chip.connect('destroy', () => {
                delete this.statusArea[role];
                chip.disconnect(destroyId);
            });
        }},
};
class ChipContainer extends Actor {
    destroy() {
        // PanelMenu.Button destroys its bin even when the bin is already destroying the button.
        if (this.destroying)
            return;
        this.destroying = true;
        super.destroy();
        this.destroying = false;
    }
}
class Chip extends Actor {
    static built = 0;
    constructor() {
        super();
        Chip.built++;
        this.setSensitive(true);
        this.container = new ChipContainer({child: this, width: -1});
        this.container.allocation = {get_width: () => this.container.get_preferred_width()[1]};
        this.connect('destroy', () => {
            this.container.child = null;
            this.container.destroy();
        });
    }
    setSensitive(sensitive) {
        this.reactive = this.can_focus = this.track_hover = sensitive;
    }

    get_text_direction() { return this.textDirection; }
    vfunc_allocate(box) { this.allocation = box; }
}
class Spinner extends Actor {
    play() { this.playing = true; }
    stop() { this.playing = false; }
}
const eventFilters = new Map();
let filterId = 0, pickedActor = null;
const clutter = {
    Orientation: {VERTICAL: 1, HORIZONTAL: 0}, ActorAlign: {START: 0, CENTER: 1, END: 2, FILL: 3},
    TextDirection: {LTR: 0, RTL: 1},
    PickMode: {REACTIVE: 1}, EventType: {BUTTON_PRESS: 1, TOUCH_BEGIN: 2, KEY_PRESS: 3, KEY_RELEASE: 4}, BUTTON_PRIMARY: 1,
    EVENT_PROPAGATE: 0, EVENT_STOP: 1, KEY_Escape: 65307, KEY_Return: 65293, KEY_KP_Enter: 65421, KEY_space: 32,
    KEY_Left: 65361, KEY_Right: 65363, KEY_Up: 65362, KEY_Down: 65364, KEY_Tab: 65289, KEY_ISO_Left_Tab: 65056,
    BinLayout: class {},
    AnimationMode: {CUBIC_BEZIER: 1, LINEAR: 2, EASE_OUT_QUAD: 3},
    OffscreenRedirect: {AUTOMATIC_FOR_OPACITY: 1},
    get_current_event: () => null,
    Event: {
        add_filter(stage, callback) {
            assert(stage === null, 'filter observes presses over app windows');
            eventFilters.set(++filterId, callback);
            return filterId;
        },
        remove_filter(id) { assert(eventFilters.delete(id), 'remove a live event filter'); },
    },
};
const press = (target, result = clutter.EVENT_PROPAGATE) => {
    pickedActor = target;
    const values = [...eventFilters.values()].map(callback => callback({
        type: () => clutter.EventType.BUTTON_PRESS, get_coords: () => [1, 2], get_button: () => clutter.BUTTON_PRIMARY,
    }));
    assert(values.every(value => value === result), 'press returns the expected filter response');
};
const key = symbol => ({type: () => clutter.EventType.KEY_PRESS, get_key_symbol: () => symbol});
const monitorManager = {
    get_logical_monitors: () => layoutManager.monitors.map(monitor => ({
        get_number: () => monitor.index,
        get_monitors: () => [{get_connector: () => monitor.connector}],
    })),
};
const shellGlobal = {display, backend: {get_monitor_manager: () => monitorManager},
    create_app_launch_context: () => null, stage: Object.assign(new Signals(), {
    get_key_focus: () => keyFocus,
    set_key_focus(actor) {
        // Clutter stores the pointer unchecked and never clears it for an actor that has left the stage.
        assert(!actor?.disposing && !actor?.dead, 'key focus only moves to a live actor');
        if (keyFocus !== actor) {
            keyFocus = actor;
            this.emit('notify::key-focus');
        }
    },
    get_actor_at_pos: () => pickedActor, get_grab_actor: () => grabActor,
    paint(view = stageView) { this.emit('after-paint', view); },
    queue_redraw() {},
})};
function setGrab(actor) {
    grabActor = actor;
    shellGlobal.stage.emit('notify::is-grabbed');
}
const theme = Object.assign(new Signals(), {scale_factor: 1});
const stable = actor => actor;
const textures = [];
const tileSt = {Widget: Actor, Bin: Actor, Icon: Actor, Label,
    TextureCache: {get_default: () => ({load_file_async(...args) { textures.push(args); return new Actor(); }})}};
const {createQuickShareFileTile, quickShareTileIcon} = new Function('Clutter', 'Gio', 'GObject', 'St', 'stable', 'RoundedBoxClip',
    `${strip(read('lib/quickShareFileTile.js'))}\nreturn {createQuickShareFileTile, quickShareTileIcon};`)(
    clutter, Gio, {registerClass: klass => klass}, tileSt, stable,
    class { constructor(radius) { this.radius = radius; } });
const accessibleStates = {EXPANDABLE: 1, EXPANDED: 2};
const panelRoles = {PROGRESS_BAR: 1, PANEL: 2, PUSH_BUTTON: 3, GROUPING: 4, REDUNDANT_OBJECT: 5};
const animationSettings = Object.assign(new Signals(), {enable_animations: false, reducedMotion: 0});
const reducedMotion = {REDUCE: 1};
const standardCurve = [0.2, 0, 0, 1];

{
    let activeBindings = 0;
    class ChipActor extends Actor {
        constructor(props) {
            super(props);
            return new Proxy(this, {set(actor, property, value) {
                if (actor.dead)
                    throw new Error(`IconChip wrote ${String(property)} on a destroyed actor`);
                return Reflect.set(actor, property, value);
            }});
        }
        insert_child_above(child) { this.add_child(child); }
        set_size(width, height) { this.width = width; this.height = height; }
        set_translation(x, y, z) {
            Object.assign(this, {translation_x: x, translation_y: y, translation_z: z});
        }
        get allocation() { return {x1: this.allocatedX ?? 0, y1: 0, get_width: () => 36}; }
        get_transformed_extents() {
            assert(!this.dead, 'IconChip reads extents from a live actor');
            return {get_x: () => 10 + (this.parent?.offsetX ?? 0), get_y: () => 10,
                get_width: () => 36, get_height: () => 36};
        }
        queue_repaint() { assert(!this.dead, 'IconChip queues repaint on a live drawing area'); }
        disconnectObject(owner) {
            assert(!this.dead, 'IconChip disconnects from a live actor');
            super.disconnectObject(owner);
        }
        bind_property(source, target, property) {
            const sync = () => { target[property] = this[source]; };
            const id = this.connect(`notify::${source}`, sync);
            sync();
            activeBindings++;
            return {unbind: () => {
                assert(!this.dead && !target.dead, 'IconChip unbinds before an endpoint is destroyed');
                this.disconnect(id);
                activeBindings--;
            }};
        }
    }
    class Timeline extends Signals {
        constructor({duration}) {
            super();
            assert(duration >= 1, 'Clutter timelines need a positive duration');
        }
        start() { this.running = true; }
        stop() { this.running = false; }
    }

    const loadIconChip = new Function('Clutter', 'GLib', 'GObject', 'Meta', 'St', 'adjustAnimationTime', 'Main',
        'APPEAR_ANIMATION_DURATION', 'DISAPPEAR_ANIMATION_DURATION', 'CHIP_HEIGHT', 'CHIP_CORNER_RADIUS',
        'CHIP_MIN_ANIMATION_WIDTH', 'MOVE_IN', 'MOVE_OUT', 'animationProgress', 'frames', 'cubicBezier',
        'motionTime', 'STANDARD_DECELERATE', 'STANDARD_ACCELERATE', 'global', 'isDisposed', 'DeskIcon',
        `${strip(read('features/iconChip.js'))}\nreturn IconChip;`);
    for (const [first, runPending] of [['uiGroup', false], ['uiGroup', true], ['panel', true], ['owner', false], ['animations-off', false]]) {
        const uiGroup = new ChipActor();
        const panelBox = new ChipActor();
        const rightBox = new ChipActor();
        const panel = new ChipActor({_rightBox: rightBox, translation_y: 0});
        uiGroup.add_child(panelBox);
        panelBox.add_child(panel);
        panel.add_child(rightBox);
        const button = new ChipActor({allocatedX: 10});
        const container = button.container = new ChipActor({child: button});
        const chipTheme = Object.assign(new Signals(), {scaleFactor: 1});
        const source = new ChipActor({
            gicon: 'bell',
            get_theme_node: () => ({
                get_content_box(box) {
                    const size = 16 * chipTheme.scaleFactor;
                    return {...box, get_width: () => size, get_height: () => size};
                },
            }),
        });
        for (const actor of [panelBox, panel, rightBox, container, button])
            actor.set_translation(0, 0, 0);
        rightBox.add_child(container);
        button.add_child(source);
        const layout = Object.assign(new Signals(), {uiGroup, panelBox});
        const laters = new Map();
        let nextLater = 0;
        const fakeLaters = {
            add(_type, callback) { laters.set(++nextLater, callback); return nextLater; },
            remove(id) { assert(laters.delete(id), 'IconChip cancels a live later'); },
        };
        const runLaters = () => {
            for (const [id, callback] of laters) {
                laters.delete(id);
                callback();
            }
        };
        const linear = value => value;
        const progress = (elapsed, delay, duration, easing = linear) =>
            easing(Math.max(0, Math.min(1, (elapsed - delay) / duration)));
        const settings = {enable_animations: true, reducedMotion: 0};
        const IconChip = loadIconChip(
            {...clutter, Timeline}, fakeGLib, GObject, {LaterType: {BEFORE_REDRAW: 0}},
            {Widget: ChipActor, DrawingArea: ChipActor, Icon: ChipActor, ThemeContext: {get_for_stage: () => chipTheme},
                Settings: {get: () => settings}, ReducedMotion: reducedMotion},
            ms => settings.enable_animations ? ms : 0, {layoutManager: layout, panel}, 500, 500, 24, 28, 10, linear, linear, progress,
            n => Math.round(n * 1000 / 60), () => linear, linear, standardCurve, standardCurve,
            {...shellGlobal, compositor: {get_laters: () => fakeLaters}}, actor => !actor || actor.dead, ChipActor);
        const chip = new IconChip(button, source);
        const icon = chip.icon;
        const actor = uiGroup.get_children().at(-1);
        let shown = false;
        chip.play(() => { shown = true; });
        chip.swing([0, 15], [300]);
        const {_timeline: animation, _swingTimeline: swing} = chip;
        animation.emit('new-frame', 150);
        if (first === 'animations-off') {
            animation.emit('completed');
            assert(chip._state === 'holding' && timers.has(chip._holdId), 'the chip is waiting to disappear');
            settings.enable_animations = false;
            advance(1000);
            assert(chip._state === 'idle' && !chip._timeline && source.opacity === 255 && actor.opacity === 0 &&
                Number.isFinite(chip._pillWidth) && !timers.size, 'the pending hold restores the icon without starting a zero-length exit');
            chip.destroy();
            continue;
        }
        for (const x of [3, 9, 12.5]) {
            container.allocatedX = x;
            container.emit('notify::allocation');
            assert(actor.x === 10 && actor.translation_x === Math.round(x) && !laters.size,
                'each container allocation moves the IconChip in the same frame, without relayout');
        }
        rightBox.allocatedX = 4;
        rightBox.emit('notify::allocation');
        assert(actor.translation_x === 17, 'the IconChip also follows a moving right box');
        chipTheme.emit('notify::scale-factor');
        assert(source.opacity === 0 && icon.gicon === 'bell' && laters.size === 1 && swing.running,
            'IconChip is animating with a bound icon and a queued follow');

        if (first === 'uiGroup')
            uiGroup.destroy();
        else if (first === 'panel')
            panel.destroy();
        if (runPending) {
            runLaters();
            animation.emit('new-frame', 200);
            swing.emit('new-frame', 200);
        }
        chip.destroy();
        assert(actor.dead && icon.dead && (source.dead || source.opacity === 255),
            `${first}: IconChip destroys its overlay and restores a surviving source`);
        assert(!activeBindings && !source.signals.size && !button.signals.size && !container.signals.size && !rightBox.signals.size &&
            !layout.signals.size && !chipTheme.signals.size && !laters.size && !timers.size && !shown &&
            !animation.signals.size && !swing.signals.size && !animation.running && !swing.running,
            `${first}: IconChip releases its binding and callbacks`);
    }
}

const pango = {WrapMode: {WORD_CHAR: 1}, EllipsizeMode: {NONE: 0, END: 1, MIDDLE: 2}};
const panelSt = {...tileSt, Button, BoxLayout: Actor, ScrollView: Actor,
    DrawingArea: class extends Actor {
        constructor(...args) { super(); this._init(...args); }
        _init(properties) { Object.assign(this, properties); }
        set_accessible(accessible) { this.accessible = accessible; }
        queue_repaint() {}
    },
    GenericAccessible: {new_for_actor: () => Object.assign(new Signals(), {notify(property) { this.emit(`notify::${property}`); }})},
    DirectionType: {LEFT: 1, RIGHT: 2, UP: 3, DOWN: 4, TAB_FORWARD: 5, TAB_BACKWARD: 6},
    PolicyType: {NEVER: 0, AUTOMATIC: 1}, ThemeContext: {get_for_stage: () => theme},
    Settings: {get: () => animationSettings}, ReducedMotion: reducedMotion};
const atk = {Role: panelRoles, StateType: accessibleStates};
const panelClutter = {...clutter, LayoutManager: class {}, Timeline: class extends Signals {
    start() {}
    stop() {}
    set_actor() {}
}};
const {NotificationCardContent, NotificationIconLayout, notificationIconCircle, NotificationCardProgress,
    styleNotificationCardAction, notificationDismissButton, watchNotificationDismissButton} = new Function(
    'Atk', 'Clutter', 'GObject', 'Pango', 'St', 'holdStable', 'stable', 'createQuickShareFileTile',
    'quickShareTileIcon', 'global',
    `${strip(read('lib/notificationCardContent.js'))}
return {NotificationCardContent, NotificationIconLayout, notificationIconCircle, NotificationCardProgress,
    styleNotificationCardAction, notificationDismissButton, watchNotificationDismissButton};`)(
    atk, panelClutter, {registerClass: klass => klass}, pango, panelSt, () => () => {}, stable, createQuickShareFileTile,
    quickShareTileIcon, shellGlobal);
const popupLaters = new Map();
let popupLaterId = 0;
const popupCompositor = {get_laters: () => ({
    add(_type, callback) { popupLaters.set(++popupLaterId, callback); return popupLaterId; },
    remove(id) { assert(popupLaters.delete(id), 'cancel a live popup later'); },
})};
const {openAnchoredPopup, closeAnchoredPopup, isAnchoredPopupOpenHeld} = new Function(
    'Clutter', 'GLib', 'Meta', 'St', 'POPUP_ANIMATION_TIME', 'global',
    `${strip(read('lib/popupMotion.js'))}\nreturn {openAnchoredPopup, closeAnchoredPopup, isAnchoredPopupOpenHeld};`)(
    panelClutter, fakeGLib, {LaterType: {BEFORE_REDRAW: 0}}, panelSt, 150, {...shellGlobal, compositor: popupCompositor});
const settleChildStyles = new Function('St', `${strip(read('lib/childStyles.js'))}\nreturn settleChildStyles;`)(panelSt);
const {QuickSharePanelBase, QuickShareChip, canAnimateChip, easeChipWidth, leavingChips, releaseChipWidth,
    box, label, scroll, finishQuickShareChipLeaves, finishQuickSharePanelLeaves} = new Function(
    'Atk', 'Clutter', 'GLib', 'GObject', 'Pango', 'Shell', 'St', 'Main', 'PanelMenu',
    'isDisposed', 'stable', 'stableTree', 'setTimelineBezier', 'STANDARD', 'createQuickShareFileTile', 'addSoftShadow', 'global',
    'openAnchoredPopup', 'closeAnchoredPopup', 'isAnchoredPopupOpenHeld', 'ShadowedBoxLayout', 'topBarActor', 'topBarRect',
    'settleChildStyles',
    `${strip(read('features/quickSharePanelBase.js'))}
return {QuickSharePanelBase, QuickShareChip, canAnimateChip, easeChipWidth, leavingChips, releaseChipWidth,
    box, label, scroll, finishQuickShareChipLeaves, finishQuickSharePanelLeaves};`)(
    atk, panelClutter, fakeGLib, {registerClass: klass => klass}, pango,
    {ActionMode: {POPUP: 1}, util_set_hidden_from_pick: (actor, hidden) => { actor.hiddenFromPick = hidden; }},
    panelSt, main, {Button: Chip},
    actor => !actor || actor.dead, stable, stable, (transition, ...curve) => { transition.curve = curve; },
    standardCurve, createQuickShareFileTile, () => {}, shellGlobal, openAnchoredPopup, closeAnchoredPopup,
    isAnchoredPopupOpenHeld, panelSt.BoxLayout, () => layoutManager.panelBox,
    index => ({y: layoutManager.getWorkAreaForMonitor(index).y - 36, height: 36}), settleChildStyles);
const QuickShareNearbyChip = new Function('Atk', 'Clutter', 'GLib', 'Pango', 'St', 'Main', 'global', 'stableTree',
    'nearbySharingChip', 'QuickShareChip', 'canAnimateChip', 'easeChipWidth', 'leavingChips', 'releaseChipWidth',
    `${strip(read('features/quickShareNearbyChip.js'))}\nreturn QuickShareNearbyChip;`)(
    atk, clutter, fakeGLib, pango, panelSt, main, shellGlobal, stable,
    nearbySharingChip, QuickShareChip, canAnimateChip, easeChipWidth, leavingChips, releaseChipWidth);
const SharePanel = new Function('Atk', 'Clutter', 'GLib', 'Pango', 'St', 'Animation', 'stable',
    'quickShareDialogState', 'quickShareSummary', 'quickShareTimeLeft', 'QUICK_SHARE_HINT', 'QUICK_SHARE_COMPUTER_HINT',
    'QuickSharePanelBase', 'box', 'label', 'scroll', 'NotificationCardProgress', 'global',
    `${strip(read('features/quickSharePanel.js'))}
return QuickSharePanel;`)(
    atk, clutter, fakeGLib, pango, panelSt,
    {Spinner}, stable, quickShareDialogState, quickShareSummary, quickShareTimeLeft, QUICK_SHARE_HINT,
    QUICK_SHARE_COMPUTER_HINT, QuickSharePanelBase, box, label, scroll, NotificationCardProgress, shellGlobal);
const ReceivePanel = new Function('Clutter', 'GLib', 'St', 'quickShareNotification', 'quickSharePercent',
    'quickShareReceiveProgress', 'quickShareReceiveLink', 'isDisposed', 'stable', 'NotificationCardContent',
    'NotificationIconLayout', 'notificationIconCircle', 'styleNotificationCardAction', 'notificationDismissButton',
    'watchNotificationDismissButton', 'QuickSharePanelBase', 'box', 'label', 'global',
    `${strip(read('features/quickShareReceivePanel.js'))}
return QuickShareReceivePanel;`)(
    panelClutter, fakeGLib, panelSt, quickShareNotification, quickSharePercent, quickShareReceiveProgress,
    quickShareReceiveLink, actor => !actor || actor.dead, stable, NotificationCardContent, NotificationIconLayout, notificationIconCircle,
    styleNotificationCardAction, notificationDismissButton, watchNotificationDismissButton,
    QuickSharePanelBase, box, label, shellGlobal);
main.activateWindow = window => activated.push(window);
const notificationSettings = new Settings();
const soundSettings = new Settings();
let soundTheme = 'andromeda-os';
const soundDirs = [root.get_path()];
const soundPath = name => findThemeSound(soundDirs, soundTheme, name,
    path => Gio.File.new_for_path(path).query_exists(null), theme => readThemeIndex(soundDirs, theme));
const resolveSound = new Function('themeSoundPath', `return (${themeSound});`)(soundPath);
const thumbnailFiles = new Map(), thumbnailRequests = [], thumbnailSignals = new Map();
let thumbnailSignalId = 0;
const chassisRequests = [];
const featureGio = {File: {new_for_path(path) {
    const file = Gio.File.new_for_path(path);
    if (!/\.(?:png|mp4|jpg)$/.test(path) || path.includes('/thumbnails/'))
        return file;
    return {get_uri: () => file.get_uri(), query_info_async(attributes, _flags, _priority, token, callback) {
        assert(attributes === 'thumbnail::path,thumbnail::is-valid', 'only thumbnail metadata is queried');
        const metadata = thumbnailFiles.get(path);
        if (metadata)
            metadata.query = () => callback(this, metadata);
        else
            callback(this, {failure: true});
    }, query_info_finish(result) {
        return {get_attribute_boolean: () => result.valid, get_attribute_byte_string: () => result.path};
    }};
}}, FileIcon: Gio.FileIcon, ThemedIcon: Gio.ThemedIcon, Cancellable: Gio.Cancellable,
    FileQueryInfoFlags: Gio.FileQueryInfoFlags, DBusSignalFlags: Gio.DBusSignalFlags,
    content_type_get_mime_type: Gio.content_type_get_mime_type,
    content_type_get_symbolic_icon: Gio.content_type_get_symbolic_icon,
    Settings: class {
        constructor({schema_id}) { return schema_id === 'org.gnome.desktop.sound' ? soundSettings : notificationSettings; }
    },
    SubprocessFlags: Gio.SubprocessFlags,
    Subprocess: {new(argv, flags) {
        same(argv.slice(0, 2), ['gjs', '-m'], 'chooser is a separate GJS process');
        assert(argv[2].endsWith('/quick-share-chooser.js') && flags === (Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE),
            'helper path and asynchronous output pipes');
        const child = {get_identifier: () => '420', get_successful: () => true,
            communicate_utf8_async(_input, token, callback) { this.token = token; this.callback = callback; },
            communicate_utf8_finish(result) { return [true, result, '']; },
            reply(value) { this.callback(this, value); }, force_exit() { this.killed = true; }};
        children.push(child); return child;
    }},
    content_type_guess(name, data) {
        assert(!name.includes('/') && data === null, 'guess only the received file name without sniffing');
        return Gio.content_type_guess(name, data);
    },
    DBusCallFlags: Gio.DBusCallFlags, AppInfo: {launch_default_for_uri: uri => launched.push(uri)},
    DBusExportedObject: {wrapJSObject(xml, methods) {
        const {name, methods: [share, openSettings]} = Gio.DBusNodeInfo.new_for_xml(xml).interfaces[0];
        assert(name === 'org.gnome.Shell.Extensions.Andromeda.QuickShare' && share.name === 'Share' &&
            share.in_args[0].signature === 'as' && share.out_args[0].signature === 'b', 'Files Share D-Bus contract');
        assert(openSettings.name === 'OpenSettings' && !openSettings.in_args.length &&
            !openSettings.out_args.length, 'OpenSettings carries no choice or settings values');
        return {methods, export(bus, path) {
            assert(bus === featureGio.DBus.session && path === '/org/gnome/Shell/Extensions/Andromeda/QuickShare',
                'export Share on the Shell session bus');
            this.exported = true;
        }, unexport() {
            assert(this.exported, 'unexport a live Quick Share object');
            this.exported = false;
        }};
    }},
    DBus: {system: {
        call(name, path, iface, method, parameters, type, _flags, _timeout, token, callback) {
            assert(name === 'org.freedesktop.hostname1' && path === '/org/freedesktop/hostname1' &&
                iface === 'org.freedesktop.DBus.Properties' && method === 'Get' && type.dup_string() === '(v)' &&
                parameters.deep_unpack().join() === 'org.freedesktop.hostname1,Chassis', 'read Chassis from hostnamed');
            chassisRequests.push({token, reply: chassis => callback(this, chassis === null ? null
                : new GLib.Variant('(v)', [new GLib.Variant('s', chassis)]))});
        }, call_finish(result) { if (!result) throw new Error('no hostnamed'); return result; },
    }, session: {
        signal_subscribe(sender, iface, signal, path, _arg, _flags, callback) {
            assert(sender === 'org.freedesktop.thumbnails.Thumbnailer1' && iface === sender &&
                signal === 'Ready' && path === '/org/freedesktop/thumbnails/Thumbnailer1', 'subscribe to Thumbnailer1 Ready');
            thumbnailSignals.set(++thumbnailSignalId, callback);
            return thumbnailSignalId;
        },
        signal_unsubscribe(id) { assert(thumbnailSignals.delete(id), 'unsubscribe a live thumbnail listener'); },
        call(_name, _path, iface, method, parameters, _type, _flags, timeout, token, callback) {
            if (iface === 'org.freedesktop.thumbnails.Thumbnailer1') {
                assert(method === 'Queue' && timeout === 5000 && thumbnailSignals.size, 'one capped queue call subscribes first');
                const args = parameters.deep_unpack();
                if (thumbnailFiles.has(Gio.File.new_for_uri(args[0][0]).get_path()))
                    thumbnailRequests.push({args, token, reply: handle => callback(this, new GLib.Variant('(u)', [handle]))});
                else
                    callback(this, null);
                return;
            }
            assert(iface === 'org.freedesktop.FileManager1' && method === 'ShowItems', 'Show in Files selects received items');
            shown.push(parameters.deep_unpack()); callback(this, {});
        }, call_finish(result) { if (!result) throw new Error('no thumbnailer'); return result; },
    }},
};
class Box extends Actor { constructor(props) { super(props); this.layout_manager = {}; } }
class PageButton extends Actor {
    constructor(props) {
        if ('accessible_description' in props)
            throw new Error('No property accessible_description on StButton');
        super(props);
        this._accessible = {
            set_description(description) { this.description = description; },
            get_description() { return this.description; },
        };
    }

    get_accessible() { return this._accessible; }
}
const QuickSharePage = new Function('Atk', 'Clutter', 'Pango', 'St', 'Switch', 'stableTree', 'SHARE_VISIBILITIES',
    `${strip(read('features/quickSharePage.js'))}\nreturn QuickSharePage;`)(
    {StateType: {HORIZONTAL: 1, CHECKED: 2}, Role: {RADIO_BUTTON: 2, SWITCH: 3, REDUNDANT_OBJECT: 4}},
    {Orientation: {VERTICAL: 1}, ActorAlign: {CENTER: 1}, RequestMode: {HEIGHT_FOR_WIDTH: 1}},
    {EllipsizeMode: {END: 3, NONE: 0}, WrapMode: {WORD_CHAR: 1}},
    {BoxLayout: Box, Label, Bin: Actor, Icon: Actor, Button: PageButton},
    class extends Actor { constructor(state) { super({state}); } }, stable, SHARE_VISIBILITIES);
let filesInstalled = false;
const playQuickShareSound = new Function('isUserSession', 'Gio', 'Main', 'global', 'notificationSoundsAllowed', 'DISABLED',
    'themeSound', 'themeSoundPath', `${strip(read('lib/quickShareSounds.js'))}\nreturn playQuickShareSound;`)(
    isUserSession, featureGio, main, shellGlobal, notificationSoundsAllowed, DISABLED, resolveSound, soundPath);
const {openQuickSettings, cancelQuickSettingsOpen} = new Function('isUserSession', 'Main', 'GLib', 'Meta', 'global',
    `${strip(read('lib/quickSettingsOpen.js'))}\nreturn {openQuickSettings, cancelQuickSettingsOpen};`)(
    isUserSession, main, fakeGLib, {LaterType: {BEFORE_REDRAW: 0}}, shellGlobal);
const loadFeature = (Service, trackUsage = markUsed) => new Function('isUserSession', 'Atk', 'Clutter', 'Gio', 'GLib', 'GObject', 'St', 'Main', 'MessageTray', 'PopupMenu',
    'QuickMenuToggle', 'SystemIndicator', 'quickShareTile', 'quickSharePage', 'quickShareDeviceIcon', 'quickShareNotification',
    'QuickShareNearbyChip', 'canAnimateChip', 'canOpenQuickShareLink', 'canOpenQuickShareFile', 'QuickShareService', 'global',
    'quickShareSelection', 'quickShareTextSelection', 'quickShareHasThumbnail', 'quickShareFileGlyph', 'quickShareTextGlyph',
    'QuickSharePanel', 'quickShareTileIcon',
    'cancelQuickShareRequest', 'setQuickShareEntry', 'QuickSharePage', 'shareQuickShareUris', 'syncQuickShareFiles',
    'PhoneDevices', 'QuickShareReceivePanel', 'finishQuickShareChipLeaves', 'finishQuickSharePanelLeaves',
    'playQuickShareSound', 'publishToteDownloads', 'registerToteDownloadPublisher', 'quickShareReceiveProgress',
    'openQuickSettings', 'cancelQuickSettingsOpen', 'markUsed', 'isDisposed',
    `${strip(read('features/quickShare.js'))}\nreturn QuickShareFeature;`)(
    isUserSession, {Role: {RADIO_MENU_ITEM: 1}}, clutter,
    featureGio, fakeGLib, {registerClass: klass => klass},
    {BoxLayout: Actor, Label, Clipboard: {get_default: () => ({set_text: (_type, value) => copied.push(value),
        get_text(type, callback) {
            assert(type === 1, 'reads the copied clipboard selection');
            clipboardReads.push(value => callback(this, value));
        }})},
        ClipboardType: {CLIPBOARD: 1}}, main, {Source, Notification, Urgency: {CRITICAL: 3, HIGH: 2, NORMAL: 1},
        State: {SHOWING: 1, SHOWN: 2, HIDING: 3, HIDDEN: 0}},
    {PopupMenuItem: Row, Ornament: {DOT: 1, NO_DOT: 0}}, Toggle, Indicator,
    quickShareTile, quickSharePage, quickShareDeviceIcon, quickShareNotification, QuickShareNearbyChip, canAnimateChip,
    canOpenQuickShareLink, canOpenQuickShareFile, Service,
    shellGlobal, quickShareSelection, quickShareTextSelection, quickShareHasThumbnail, quickShareFileGlyph, quickShareTextGlyph,
    SharePanel, quickShareTileIcon,
    cancelQuickShareRequest, setQuickShareEntry, QuickSharePage, shareQuickShareUris,
    (_path, enabled) => { filesInstalled = enabled; return true; }, FeaturePhones, ReceivePanel,
    finishQuickShareChipLeaves, finishQuickSharePanelLeaves, playQuickShareSound, publishToteDownloads,
    registerToteDownloadPublisher, quickShareReceiveProgress, openQuickSettings, cancelQuickSettingsOpen, trackUsage,
    actor => !actor || actor.dead);
const Feature = loadFeature(FeatureService);
const settings = new Settings();
let preferences = 0;
const feature = new Feature({path: root.get_path(), getSettings: () => settings, openPreferences: () => preferences++});
assert(!sources.length && !timers.size, 'feature constructor only stores state');
assert(!quickShareAvailable() && !await shareWithQuickShare(['/tmp/file']), 'entry is unavailable before enable');
feature.enable();
const enabledWifiFilter = wifiToggle._shouldShowDevice.bind(wifiToggle);
assert(Object.hasOwn(wifiToggle, '_shouldShowDevice') && WifiToggle.prototype._shouldShowDevice === stockWifiFilter,
    'Quick Share overrides only the stock Wi-Fi toggle instance');
assert(!wifiToggle._items.has(station) && wifiToggle.activeCount === 2,
    'enable removes the present station from Wi-Fi items and refreshes the count');
wifiToggle._syncDeviceItem(station);
assert(!wifiToggle._items.has(station), 'stock device updates keep the station hidden');
assert(wifiToggle._shouldShowDevice(wifi) && wifiToggle._shouldShowDevice(similarWifi) &&
    !wifiToggle._shouldShowDevice(unmanagedWifi), 'all other interfaces keep the stock visibility rules');
assert(quickShareAvailable(), 'enable registers the share entry even with visibility off');
assert(filesInstalled && feature._dbus.exported, 'enable installs Files integration and exports Share');
const service = feature._service, tile = feature._tile, page = feature._page, indicator = feature._indicator;
const phones = feature._phones;
const pairedPhone = {id: 'pixel', path: '/org/gnome/Andromeda/Connect/device/pixel', name: '<Pixel>',
    type: 'phone', paired: true, connected: true, quickShareTrusted: false};
assert(tile.title === 'Swoop Share' && tile.subtitle === 'Off' && !service.calls.length, 'tile at rest never activates');
same(tile.menu.header.slice(1), ['Swoop Share', 'Share files with nearby devices'], 'detail header');
assert(tile.menu.box.children.includes(page.actor) && page.nameLabel.text === '<Computer>' &&
    page.statusLabel.text === 'Hidden from nearby devices' && page.sendButton.accessible_name === 'Send files' &&
    page.receivedButton.accessible_name === 'Received files', 'detail page holds the device card and existing actions');
const sendActions = page.sendButton.parent;
assert(sendActions.layout_manager.homogeneous && sendActions.get_last_child() === page.sendTextButton &&
    sendActions.parent.get_last_child() === page.receivedButton && page.receivedButton.x_expand &&
    page.sendTextButton.accessible_name === 'Send copied text' && page.sendTextButton.child.get_first_child().icon_name === 'edit-paste-symbolic',
    'the two send buttons share the first row and Received fills the second');
for (const button of [page.sendButton, page.sendTextButton, page.receivedButton]) {
    const text = button.child.get_last_child().clutter_text;
    assert(text.line_wrap && text.line_wrap_mode === 1 && text.ellipsize === 0, 'action labels wrap for Large Text');
}
assert(!clipboardReads.length, 'enabling Quick Share does not read the clipboard');
const {helperLabel, noticeLabel} = page;
const help = helperLabel.parent;
assert(!noticeLabel.visible && help.children.indexOf(noticeLabel) === help.children.indexOf(helperLabel) + 1 &&
    page.actor.get_first_child().contains(help), 'the hidden notice follows the helper inside the device card');
assert(noticeLabel.style_class === helperLabel.style_class && noticeLabel.x_align === helperLabel.x_align &&
    noticeLabel.clutter_text.line_wrap && noticeLabel.clutter_text.ellipsize === 0,
    'the notice uses centered, wrapping helper text without ellipsizing');
const localSendHelp = help.get_last_child();
assert(localSendHelp.text === 'iPhone and other devices can share with this computer using the LocalSend app on the same Wi-Fi.' &&
    localSendHelp.style_class === helperLabel.style_class && localSendHelp.clutter_text.line_wrap &&
    localSendHelp.clutter_text.ellipsize === 0, 'LocalSend help wraps below the visibility rows');
for (const [bluetoothSupport, expected] of bluetoothNotices) {
    service.state.bluetoothSupport = bluetoothSupport;
    service.emit('changed');
    assert(noticeLabel.text === expected && noticeLabel.visible === Boolean(expected) && tile.subtitle === 'Off' &&
        helperLabel.text === 'You can still send files to nearby devices', `only the detail notice changes: ${bluetoothSupport}`);
}
assert([...page.segments.values()].every(segment => segment.accessible_role === 2 && segment.can_focus) &&
    page.segments.get('everyone-temporary').accessible_name === 'Everyone for 10 minutes', 'segments are focusable radio buttons');
const quickShareIcon = page._avatarIcon.gicon;
assert(chassisRequests.length === 1 && quickShareIcon.get_file().get_basename() === 'andromeda-quick-share-symbolic.svg',
    'enable asks hostnamed once and starts with the Quick Share icon');
chassisRequests.shift().reply('laptop');
assert(page._avatarIcon.gicon.get_file().get_basename() === 'andromeda-laptop-symbolic.svg', 'a laptop shows the laptop icon');
tile.emit('clicked');
same(service.calls.pop(), ['toggle'], 'tile toggles through adapter');
for (const segment of page.segments.values()) segment.emit('clicked');
same(service.calls.splice(0), [['visibility', 'everyone'], ['visibility', 'everyone-temporary'], ['visibility', 'hidden']],
    'every segment writes the selected Visibility');
assert(!main.panel.statusArea.quickSettings.menu.closed, 'choosing a visibility keeps Quick Settings open');
service.state.visibility = 'everyone-temporary'; service.emit('changed');
assert(tile.checked && tile.subtitle === 'Everyone · 10 min' && page.segments.get('everyone-temporary').checked &&
    !page.segments.get('everyone').checked && page.statusLabel.text === 'Visible to everyone for 10 minutes',
'live daemon state drives tile and page');
page.renameButton.emit('clicked'); await flush();
assert(preferences === 1 && settings.values['prefs-initial-page'] === 'phone/computer-name' && main.panel.statusArea.quickSettings.menu.closed,
    'rename starts the daemon on demand and opens the shared name setting');
main.panel.statusArea.quickSettings.menu.closed = false;
page.receivedButton.emit('clicked'); await flush();
assert(launched.pop() === 'file:///tmp/received' && main.panel.statusArea.quickSettings.menu.closed,
    'Received closes Quick Settings and opens the daemon download URI');
{
    const group = page._trustedDevices;
    assert(!group.visible && !phones.enabled, 'trust group starts hidden with Phone Link off');
    settings.set_boolean('phone-enabled', true);
    assert(group.visible && phones.enabled && group.get_first_child().text === 'Trusted devices' &&
        page.actor.children.indexOf(group) === 1 && page._linkPhoneButton.visible, 'Phone Link shows the group after visibility');
    main.panel.statusArea.quickSettings.menu.closed = false;
    page._linkPhoneButton.emit('clicked');
    assert(preferences === 2 && settings.values['prefs-initial-page'] === 'phone' &&
        main.panel.statusArea.quickSettings.menu.closed, 'the empty row closes Quick Settings and opens Phone Link preferences');
    const offline = {...pairedPhone, id: 'offline', name: 'Offline phone', connected: false, quickShareTrusted: true};
    phones.update([pairedPhone, offline, {...pairedPhone, id: 'unpaired', paired: false}]);
    same([...page._trustedRows.keys()], ['pixel', 'offline'], 'one trust switch per paired device, including offline phones');
    assert(!page._linkPhoneButton.visible, 'paired phones replace the link action');
    const pixel = page._trustedRows.get('pixel');
    assert(pixel.button.accessible_role === 3 && pixel.button.can_focus && pixel.button.accessible_name === '<Pixel>' &&
        pixel.button.get_accessible().get_description() === 'Files arrive without asking' && !pixel.toggle.state &&
        page._trustedRows.get('offline').toggle.state, 'switch rows show the paired name, subtitle, and current trust');
    pixel.button.emit('clicked');
    same(phones.calls.splice(0), [['trust', 'pixel', true]], 'clicking an untrusted switch writes true');
    phones.update([offline, {...pairedPhone, name: 'Renamed Pixel', quickShareTrusted: true}]);
    assert(page._trustedRows.get('pixel') === pixel && pixel.title.text === 'Renamed Pixel' && pixel.toggle.state &&
        group.children.at(-1) === pixel.button && phones.calls.length === 0, 'daemon updates reorder and synchronize rows without writing');
    pixel.button.emit('clicked');
    same(phones.calls.splice(0), [['trust', 'pixel', false]], 'clicking a trusted switch writes false');
    phones.update([]);
    assert(pixel.button.dead && !page._trustedRows.size && page._linkPhoneButton.visible, 'unpairing restores the link row');
    settings.set_boolean('phone-enabled', false);
    assert(!group.visible && !phones.enabled, 'turning Phone Link off hides the trust group and stops watching devices');
    settings.set_boolean('phone-enabled', true);
    phones.update([pairedPhone]);
}
const emitOffer = (id, extra = {}) => service.emit('incoming', id, {...offer, ...extra});
const emitTransfer = (id, state, info = {}) => service.emit('transfer', id, state, info);
const action = (notification, title) => {
    const entry = notification.actions.find(item => item.title === title);
    assert(entry, `action exists: ${title}`);
    entry.callback();
};
const receiveRole = 'andromeda-quick-share-receive';
const panelAction = (id, action) => feature._receivePanel._blocks.get(id).buttons.get(action).emit('clicked');
const postCount = () => notificationEvents.filter(([event]) => event === 'post').length;
const initialPosts = postCount();
const appFocus = new Actor();
keyFocus = appFocus;
for (const [id, block, clear] of [
    ['dnd', () => notificationSettings.set_boolean('show-banners', false),
        () => notificationSettings.set_boolean('show-banners', true)],
    ['fullscreen', () => { layoutManager.primaryMonitor.inFullscreen = true; },
        () => { layoutManager.primaryMonitor.inFullscreen = false; display.emit('in-fullscreen-changed'); }],
    ['grab', () => setGrab(new Actor()), () => setGrab(null)],
    ['overview', () => { main.overview.visible = true; main.overview.emit('showing'); },
        () => { main.overview.visible = false; main.overview.emit('hidden'); }],
]) {
    block();
    emitOffer(id);
    const panel = feature._receivePanel;
    assert(panel && !panel.actor.visible && main.panel.statusArea[receiveRole] === panel._chip &&
        panel._chipLabel.text === 'Swoop Share' && keyFocus === appFocus && postCount() === initialPosts,
    `${id} leaves the ask in the chip without a notification`);
    if (id === 'fullscreen') {
        panel.show();
        assert(!panel.actor.visible && panel._chip.container.get_parent() === rightBox,
            'fullscreen keeps the chip in the top bar and blocks manual opening');
    }
    clear();
    advance(0);
    assert(panel._chip.container.get_parent() === rightBox, 'the chip uses its normal status area slot on the desktop');
    assert(panel.actor.visible && panel._unfocused && keyFocus === appFocus && !main.modalCount && !eventFilters.size &&
        panel._chip.accessibleStates.has(accessibleStates.EXPANDED), `${id} clearing opens an unfocused ask`);
    if (id === 'fullscreen') {
        layoutManager.primaryMonitor.inFullscreen = true;
        display.emit('in-fullscreen-changed');
        assert(!panel.actor.visible && panel._chip.container.get_parent() === rightBox && keyFocus === appFocus,
            'entering fullscreen hides an already open unfocused ask');
        clear();
        advance(0);
        assert(panel.actor.visible && panel._unfocused && keyFocus === appFocus,
            'leaving fullscreen resumes the pending ask without focus');
    }
    panelAction(id, 'decline');
    same(service.calls.at(-1), ['answer', id, false], 'Decline uses the existing answer path');
    emitTransfer(id, 'canceled');
    assert(!feature._receivePanel && postCount() === initialPosts, 'local decline leaves no result');
}
const setLocked = isLocked => {
    main.sessionMode.isLocked = isLocked;
    main.sessionMode.currentMode = isLocked ? 'unlock-dialog' : 'user';
    main.sessionMode.emit('updated');
};
const lock = isLocked => {
    setLocked(isLocked);
    advance(0);
};
lock(true);
emitOffer('locked');
assert(!feature._receivePanel && postCount() === initialPosts, 'the lock screen has no receive UI');
lock(false);
assert(feature._receivePanel?._unfocused && keyFocus === appFocus, 'unlock replays a pending ask without taking focus');
panelAction('locked', 'decline'); emitTransfer('locked', 'declined');
same(settings.get_strv('tips-used'), [], 'a declined transfer does not record the tip');
emitOffer('finish-locked', {trusted: true});
lock(true);
emitTransfer('finish-locked', 'done', {paths: ['/tmp/locked.txt']});
same(settings.get_strv('tips-used'), ['swoop-share'], 'a finished transfer records the tip even while locked');
assert(!feature._receivePanel && postCount() === initialPosts, 'finishing while locked defers the list entry');
lock(false);
const lockedResult = feature._transfers.get('finish-locked').notification;
assert(lockedResult.postedAcknowledged && lockedResult.postedUrgency === 1 && postCount() === initialPosts + 1 &&
    !feature._receivePanel && !main.panel.statusArea[receiveRole] && !feature._receiveTimeout,
    'unlock posts an acknowledged list entry only for a result that finished while locked');
lockedResult.destroy();
for (const ending of ['withdraw', 'destroy']) {
    const resultId = `locked-result-before-${ending}`;
    const askId = `offer-before-${ending}`;
    emitOffer(resultId, {trusted: true});
    lock(true);
    emitTransfer(resultId, 'done', {paths: ['/tmp/locked.txt']});
    const posts = postCount();
    setLocked(false);
    const sync = feature._receiveSyncSource;
    const result = feature._transfers.get(resultId).notification;
    assert(timers.has(sync) && result?.postedAcknowledged && postCount() === posts + 1,
        'unlock posts the locked result before the receive refresh runs');
    emitOffer(askId);
    const panel = feature._receivePanel;
    if (ending === 'withdraw')
        emitTransfer(askId, 'canceled');
    else
        panel.actor.destroy();
    assert(!feature._receivePanel && timers.has(sync), `panel ${ending} leaves the unlock refresh queued`);
    advance(0);
    if (ending === 'destroy') {
        const fresh = feature._receivePanel;
        assert(fresh && fresh !== panel && !fresh.isOpen && fresh._blocks.has(askId),
            'Shell destruction before the unlock refresh still restores the pending offer');
        emitTransfer(askId, 'canceled');
    }
    assert(!feature._receivePanel && postCount() === posts + 1 && feature._transfers.get(resultId)?.notification === result,
        `panel ${ending} leaves the locked result delivered exactly once`);
    result.destroy();
}
for (const alreadyReceiving of [false, true]) {
    if (alreadyReceiving)
        emitOffer('receiving-locked', {trusted: true});
    lock(true);
    if (!alreadyReceiving)
        emitOffer('receiving-locked', {trusted: true});
    emitTransfer('receiving-locked', 'transferring', {done: 450, total: 1000});
    assert(!feature._receivePanel, 'receiving while locked has no chip');
    lock(false);
    const panel = feature._receivePanel;
    assert(panel?._chipLabel.text === 'Receiving 45%' && !panel.actor.visible && keyFocus === appFocus &&
        panel._blocks.get('receiving-locked').content.progressBar._progress === 0.45,
        'unlock restores an in-flight transfer with a closed panel');
    emitTransfer('receiving-locked', 'declined');
}
const postsAfterUnlock = postCount();
{
    const linked = {linked: true, deviceId: pairedPhone.id, deviceName: pairedPhone.name};
    emitOffer('unlinked', {...linked, linked: false});
    const unlinked = feature._receivePanel._blocks.get('unlinked');
    same([...unlinked.buttons.keys()], ['decline', 'accept'], 'a matching paired name alone adds no Always accept action');
    panelAction('unlinked', 'decline'); emitTransfer('unlinked', 'declined');

    emitOffer('linked', linked);
    const {buttons} = feature._receivePanel._blocks.get('linked');
    same([...buttons.keys()], ['decline', 'always-accept', 'accept'], 'Always accept is in the linked ask action row');
    assert(buttons.get('always-accept').accessible_name === 'Always accept files from <Pixel>' &&
        !buttons.get('always-accept').classes.has('andromeda-notification-primary') &&
        buttons.get('accept').classes.has('andromeda-notification-primary'), 'Always accept names the phone and Accept stays primary');
    let resolveTrust;
    phones.trustWork = new Promise(resolve => { resolveTrust = resolve; });
    const calls = service.calls.length;
    panelAction('linked', 'always-accept');
    panelAction('linked', 'always-accept');
    same(phones.calls.splice(0), [['trust', 'pixel', true]], 'Always accept sets trust on the paired device once');
    assert(service.calls.length === calls && feature._transfers.get('linked').state === 'offer',
        'answer waits for the trust write to finish');
    resolveTrust(true);
    await flush();
    same(service.calls.slice(calls), [['answer', 'linked', true]], 'Always accept then accepts the same offer');
    feature._receivePanel.show();
    panelAction('linked', 'cancel'); emitTransfer('linked', 'canceled');

    emitOffer('lost-link', linked);
    phones.trustWork = Promise.resolve(false);
    const beforeFailure = service.calls.length;
    panelAction('lost-link', 'always-accept');
    await flush();
    assert(service.calls.length === beforeFailure && feature._transfers.get('lost-link').state === 'offer',
        'failed trust leaves the offer available for an ordinary answer');
    panelAction('lost-link', 'decline'); emitTransfer('lost-link', 'declined');
    phones.trustWork = null;
}
emitOffer('dismissed');
const dismissedAsk = feature._receivePanel;
dismissedAsk._chip.emit('key-press-event', key(clutter.KEY_Return));
const pendingAccept = dismissedAsk._blocks.get('dismissed').buttons.get('accept');
const callsBeforeEscape = service.calls.length;
animationSettings.enable_animations = true;
pendingAccept.press();
dismissedAsk.actor.emit('captured-event', key(clutter.KEY_Escape));
assert(!dismissedAsk.isOpen && pendingAccept.mapped, 'Escape closes the panel while Accept is still mapped');
const pressCanceled = !pendingAccept.pressed;
pendingAccept.release();
assert(service.calls.length === callsBeforeEscape, 'releasing Accept after Escape does not answer the offer');
assert(pressCanceled, 'Escape cancels the Accept press before release');
pendingAccept.emit('clicked');
assert(service.calls.length === callsBeforeEscape, 'a stale click after Escape does not answer the offer');
advance(150);
animationSettings.enable_animations = false;
notificationSettings.set_boolean('show-banners', false);
notificationSettings.set_boolean('show-banners', true);
advance(0);
assert(!dismissedAsk.actor.visible && main.panel.statusArea[receiveRole] === dismissedAsk._chip,
    'a dismissed ask stays answerable from the chip after a blocker clears');
dismissedAsk._chip.emit('key-press-event', key(clutter.KEY_Return));
panelAction('dismissed', 'decline'); emitTransfer('dismissed', 'declined');
emitOffer('one');
const receiving = feature._receivePanel;
const firstBlock = receiving._blocks.get('one');
assert(receiving._unfocused && receiving._chip.accessible_name === 'Swoop Share, <Phone> wants to share' &&
    firstBlock.title.text === '<Phone> wants to share' && firstBlock.content.chipValue.text === '1234' &&
    keyFocus === appFocus && !grabActor && !eventFilters.size && postCount() === postsAfterUnlock,
    'untrusted offer opens the card without focus, grab, filter, or notification');
assert(!firstBlock.buttons.get('decline').classes.has('andromeda-notification-primary') &&
    firstBlock.buttons.get('accept').classes.has('andromeda-notification-primary'), 'Decline is tonal and Accept is filled');
receiving.actor.emit('captured-event', {type: () => clutter.EventType.BUTTON_PRESS});
assert(!receiving._unfocused && grabActor === receiving.actor && keyFocus === receiving.actor,
    'pressing inside promotes the existing panel without focusing its actions');
const pointerAccept = firstBlock.buttons.get('accept');
receiving.actor.emit('captured-event', key(clutter.KEY_Return));
receiving.actor.emit('captured-event', {type: () => clutter.EventType.BUTTON_PRESS});
pointerAccept.grab_key_focus();
panelAction('one', 'accept');
same(service.calls.at(-1), ['answer', 'one', true], 'Accept invokes the existing answer');
emitTransfer('one', 'transferring', {done: 450, total: 1000});
assert(firstBlock.title.text === 'Receiving from <Phone>' && firstBlock.content.progressBar._progress === 0.45 &&
    firstBlock.content.progressLabel.text === '45%' && !firstBlock.content.chipRow &&
    pointerAccept.dead && keyFocus === receiving.actor && postCount() === postsAfterUnlock,
    'progress replaces the pointer-focused Accept and returns focus to the panel');
{
    const scroll = receiving._bodyScroll;
    const cancel = firstBlock.buttons.get('cancel');
    scroll.vadjustment = {lower: 0, upper: 240, page_size: 100, value: 0};
    scroll.allocation = {y1: 0};
    cancel.allocation = {y1: 0, y2: 40};
    firstBlock.row.allocation = {y1: 140};
    for (let parent = firstBlock.row.get_parent(); parent !== scroll; parent = parent.get_parent())
        parent.allocation = {y1: 0};
    cancel.grab_key_focus();
    cancel.emit('key-focus-in');
    advance(0);
    assert(scroll.vadjustment.value === 0, 'focus waits for the replacement button to be painted');
    shellGlobal.stage.paint();
    advance(0);
    assert(scroll.vadjustment.value === 80, 'focus scrolls using the stored allocations after paint');
}
for (const [state, extra, body] of [
    ['done', {paths: ['/tmp/a.txt']}, 'From <Phone> · in Swoop Share'],
    ['failed', {}, 'The connection to <Phone> was lost.'],
    ['failed', {error: 'unsupported'}, "<Phone> sent something that can't be received on a computer."],
    ['timed-out', {}, 'The transfer from <Phone> stalled.'],
    ['no-space', {}, 'Not enough space for Swoop Share files.'],
    ['canceled', {}, '<Phone> canceled.'],
]) {
    const id = `accepted-${state}-${body}`;
    emitOffer(id);
    panelAction(id, 'accept');
    const count = postCount();
    emitTransfer(id, state, extra);
    const result = feature._transfers.get(id).notification;
    assert(result.postedAcknowledged && result.postedUrgency === 1 && !result.resident &&
        result.body === body && postCount() === count + 1,
    `${state} posts one acknowledged result at normal urgency`);
    assert(state === 'done' || result.andromedaContent.badge === 'error' && !result.actions.length,
        'failure has an error badge and no actions');
}
emitOffer('stall'); panelAction('stall', 'accept'); emitTransfer('stall', 'timed-out');
assert(feature._transfers.get('stall').notification.body === 'The transfer from <Phone> stalled.',
    'a timeout after Accept reports a stall');
emitOffer('cancel-local', {trusted: true});
const beforeCancel = postCount();
panelAction('cancel-local', 'cancel'); panelAction('cancel-local', 'cancel');
same(service.calls.at(-1), ['cancelTransfer', 'cancel-local'], 'Cancel invokes the existing daemon method');
emitTransfer('cancel-local', 'canceled');
assert(!feature._transfers.has('cancel-local') && postCount() === beforeCancel, 'local cancellation stays silent');

const keyboardCancel = firstBlock.buttons.get('cancel');
keyboardCancel.grab_key_focus();
receiving.actor.emit('captured-event', key(clutter.KEY_Return));
emitTransfer('one', 'done', {paths: ['/tmp/a file.txt']});
assert(keyboardCancel.dead && keyFocus === receiving._focusOnShow() && keyFocus !== receiving.actor,
    'replacing an action after keyboard input focuses the first available control');
const received = feature._transfers.get('one').notification;
assert(receiving.actor.visible && receiving._blocks.size === 8 && receiving._chipLabel.text === 'Received' &&
    firstBlock.title.text === received.title && received.postedAcknowledged && received.postedUrgency === 1 &&
    notificationSound(received, {notificationSounds: true, eventSounds: true, showBanners: true,
        alreadySeen: false, now: 2000, lastSound: 0}) === null && !feature._receiveTimeout,
    'results stack in the open panel and are posted without a banner or sound');
action(received, 'Open');
assert(launched.pop() === 'file:///tmp/a%20file.txt' && !feature._receivePanel && !feature._receiveTimeout &&
    received.source.notifications.includes(received), 'Open launches a file URI and removes the result chip immediately');
action(received, 'Show in Files'); same(shown.pop(), [['file:///tmp/a%20file.txt'], ''], 'ShowItems selects received file');
emitTransfer('one', 'failed');
assert(feature._transfers.get('one').notification === received && !received.dead,
    'duplicate terminal updates cannot replace completion');
emitOffer('many', {files: [{name: 'a'}, {name: 'b'}]}); emitTransfer('many', 'done', {paths: ['/tmp/a', '/tmp/b']});
const many = feature._transfers.get('many').notification;
same(many.actions.map(item => item.title), ['Show in Files'], 'many files have no Open action');
action(many, 'Show in Files'); same(shown.pop()[0], ['file:///tmp/a', 'file:///tmp/b'], 'show all received files');
feature._action(feature._transfers.get('many'), 'open');
assert(!launched.length, 'direct Open cannot launch multiple files');
const fileCases = [
    ['photo.png', true], ['movie.mp4', true], ['song.mp3', true], ['document.pdf', true], ['notes.txt', true],
    ['launcher.desktop', false], ['script.sh', false], ['script.py', false], ['program.exe', false],
    ['program.AppImage', false], ['package.rpm', false], ['package.deb', false], ['unknown.andromeda-unknown', false],
];
for (const [name, allowed] of fileCases) {
    const id = `file-${name}`, path = `/tmp/${name}`;
    emitOffer(id, {files: [{name: 'misleading.txt'}]}); emitTransfer(id, 'done', {paths: [path]});
    const record = feature._transfers.get(id);
    same(record.notification.actions.map(item => item.title), ['Show in Files', ...(allowed ? ['Open'] : [])],
        `received name determines Open eligibility: ${name}`);
    if (allowed) {
        action(record.notification, 'Open');
        assert(launched.pop() === Gio.File.new_for_path(path).get_uri(), `safe file launches: ${name}`);
    } else {
        feature._action(record, 'open');
        assert(!launched.length, `direct Open rejects unsafe file: ${name}`);
    }
    action(record.notification, 'Show in Files');
    same(shown.pop(), [[Gio.File.new_for_path(path).get_uri()], ''], `received file remains selectable: ${name}`);
}
const oneRecord = feature._transfers.get('one');
for (const [name, allowed] of fileCases) {
    if (allowed) continue;
    oneRecord.info.paths = [`/tmp/${name}`];
    action(received, 'Open');
    assert(!launched.length, `stale Open rechecks the received file name: ${name}`);
}
oneRecord.info.paths = ['/tmp/a.txt', '/tmp/b.txt'];
action(received, 'Open'); assert(!launched.length, 'stale Open rechecks the file count');
oneRecord.info.paths = ['/tmp/a file.txt'];
emitOffer('text', {kind: 'text'}); emitTransfer('text', 'done', {text: '<b>private text</b>'});
const text = feature._transfers.get('text').notification;
same(text.actions.map(item => item.title), ['Copy'], 'received text only offers Copy');
action(text, 'Copy'); assert(copied.pop() === '<b>private text</b>', 'Copy preserves literal text');
emitOffer('url', {kind: 'url'}); emitTransfer('url', 'done', {text: 'https://example.test/a?b=1&c=2'});
const url = feature._transfers.get('url').notification;
action(url, 'Open link'); assert(launched.pop() === 'https://example.test/a?b=1&c=2', 'Open link launches the full URL');
action(url, 'Copy'); assert(copied.pop() === 'https://example.test/a?b=1&c=2', 'URL Copy');
for (const [text, allowed] of linkCases) {
    const id = `url-${text}`;
    emitOffer(id, {kind: 'url'}); emitTransfer(id, 'done', {text});
    const record = feature._transfers.get(id);
    same(record.notification.actions.map(item => item.title), ['Copy', ...(allowed ? ['Open link'] : [])],
        `received URL actions: ${text}`);
    if (allowed) {
        action(record.notification, 'Open link');
        assert(launched.pop() === text, `safe URL launches without rewriting: ${text}`);
    } else {
        feature._action(record, 'link');
        assert(!launched.length, `direct Open link rejects unsafe URL: ${text}`);
    }
    action(record.notification, 'Copy'); assert(copied.pop() === (text ?? ''), `URL Copy remains available: ${text}`);
}
const urlRecord = feature._transfers.get('url');
for (const [text, allowed] of linkCases) {
    if (allowed) continue;
    urlRecord.info.text = text;
    action(url, 'Open link');
    assert(!launched.length, `stale Open link rechecks URL parsing and scheme: ${text}`);
}
urlRecord.info.text = 'https://example.test/a?b=1&c=2';
emitOffer('trusted', {trusted: true, deviceName: 'Paired phone'});
const auto = feature._receivePanel;
assert(!auto.actor.visible && auto._chipLabel.text === 'Receiving 0%' &&
    !feature._transfers.get('trusted').notification, 'trusted receive starts without opening the panel or posting');
emitTransfer('trusted', 'transferring', {done: 100, total: 1000});
assert(auto._chipLabel.text === 'Receiving 10%', 'trusted progress updates the chip');
emitTransfer('trusted', 'done', {paths: ['/tmp/trusted.txt']});
assert(feature._transfers.get('trusted').notification.actions.length === 2, 'trusted completion has normal file actions');
advance(9999);
assert(feature._receivePanel === auto, 'the hidden result stays for just under 10 s');
advance(1);
assert(!feature._receivePanel && auto.actor.dead, 'the hidden result leaves after 10 s');
{
    const ids = ['dismiss-failure', 'dismiss-success'];
    const history = ids.map(id => {
        emitOffer(id, {trusted: true});
        emitTransfer(id, id === 'dismiss-failure' ? 'failed' : 'done', {paths: ['/tmp/dismiss.txt']});
        return feature._transfers.get(id).notification;
    });
    const panel = feature._receivePanel;
    assert(!!feature._receiveTimeout, 'results in a closed panel arm the timer');
    panel.show(false, false);
    const [failure, success] = ids.map(id => panel._blocks.get(id).dismiss);
    assert(!feature._receiveTimeout && [failure, success].every(button => !button.visible && button.can_focus &&
        button.accessible_name === 'Dismiss' && button.child.icon_name === 'window-close-symbolic'),
    'both result cards have an accessible dismiss control that starts hidden');
    panel._blocks.get(ids[1]).buttons.get('show').grab_key_focus();
    assert(success.visible && !failure.visible, 'focus in the result shows only its dismiss button');
    success.grab_key_focus();
    panel.actor.emit('captured-event', key(clutter.KEY_Return));
    success.emit('clicked');
    assert(!panel._blocks.has(ids[1]) && feature._receivePanel === panel && keyFocus === failure,
        'dismissing one result keeps the other and moves focus to it');
    failure.emit('clicked');
    assert(!feature._receivePanel && !feature._receiveTimeout && !main.panel.statusArea[receiveRole] &&
        history.every(item => item.acknowledged && item.source.notifications.includes(item)),
    'dismissing the last result immediately releases the chip and leaves both quiet history entries');
}
emitTransfer('outgoing', 'connecting'); emitTransfer('outgoing', 'transferring'); emitTransfer('outgoing', 'done');
emitTransfer('outgoing', 'failed');
assert(!feature._transfers.has('outgoing'), 'outgoing signals do not create receive notifications');
const beforeUnknown = sources.reduce((count, source) => count + source.notifications.length, 0);
for (const state of ['transferring', 'done', 'no-space', 'failed', 'timed-out', 'canceled', 'declined']) {
    for (let i = 0; i < 20; i++) emitTransfer(`preflight-${state}-${i}`, state, {error: '<secret>'});
}
assert(sources.reduce((count, source) => count + source.notifications.length, 0) === beforeUnknown &&
    ![...feature._transfers.keys()].some(id => id.startsWith('preflight-')),
    'pre-offer failures and unknown progress/completions never create notifications or tracking records');
emitOffer('post-offer-error');
const beforeOfferError = postCount();
emitTransfer('post-offer-error', 'failed');
assert(!feature._transfers.has('post-offer-error') && postCount() === beforeOfferError,
    'a failed unanswered offer leaves no result');
emitOffer('answer-error');
service.failAnswer = true;
panelAction('answer-error', 'accept'); await flush();
const answerFailure = feature._transfers.get('answer-error').notification;
assert(answerFailure.postedAcknowledged && answerFailure.title === "Couldn't receive the file" && !answerFailure.actions.length,
    'failed consent method replaces the prompt with a fresh error');
service.failAnswer = false;
const nearbyRole = 'andromeda-quick-share-nearby';
const nearbyActor = () => main.panel.statusArea[nearbyRole];
const beforeNearby = postCount();
service.state.visibility = 'hidden';
service.emit('nearby');
assert(!nearbyActor(), 'an existing receive chip blocks a nearby sighting');
feature._endReceive(false);
service.state.visibility = 'everyone';
service.emit('nearby');
assert(!nearbyActor(), 'visible devices ignore NearbySharing');
service.state.visibility = 'hidden';
notificationSettings.set_boolean('show-banners', false);
service.emit('nearby');
assert(!nearbyActor(), 'Do Not Disturb blocks a nearby sighting');
notificationSettings.set_boolean('show-banners', true);
layoutManager.panelBox.hide();
service.emit('nearby');
assert(!nearbyActor(), 'a hidden top bar blocks a nearby sighting');
layoutManager.panelBox.show();
secondaryMonitor.inFullscreen = true;
service.emit('nearby');
assert(!nearbyActor(), 'a fullscreen secondary monitor blocks a nearby sighting');
secondaryMonitor.inFullscreen = false;
service.emit('nearby');
const nearbyShownAt = now;
const nearby = nearbyActor();
assert(nearby?.reactive && feature._nearbyChip._label.text === 'Device nearby' && postCount() === beforeNearby &&
    rightBox.children.indexOf(nearby.container) === rightBox.children.indexOf(quickSettings.container) - 1,
    'blocked sightings leave the window free for a nearby chip with no notification');
const beforeVisibility = service.calls.length;
let replyVisibility;
service.visibilityWork = new Promise(resolve => { replyVisibility = resolve; });
nearby.emit('key-press-event', key(clutter.KEY_Return));
nearby.emit('key-press-event', key(clutter.KEY_Return));
same(service.calls.slice(beforeVisibility), [['visibility', 'everyone-temporary']], 'nearby confirmation calls visibility once');
advance(8000);
assert(nearbyActor() === nearby && !nearby.reactive && feature._nearbyChip._label.text === 'Device nearby' &&
    nearby.accessible_name === nearbySharingChip().accessibleName,
    'nearby stays insensitive with its original copy while visibility is pending');
replyVisibility(false);
await flush();
assert(nearby.reactive && nearby.can_focus && feature._nearbyChip._label.text === 'Device nearby' &&
    nearby.accessible_name === nearbySharingChip().accessibleName && timers.get(feature._nearbyChip._timeout)?.ms === 8000,
    'a failed visibility request restores nearby input and restarts its eight-second lifetime');
advance(7999);
assert(nearbyActor() === nearby, 'the restored chip stays through its new lifetime');
delete service.visibilityWork;
nearby.reactive = nearby.can_focus = false;
nearby.emit('key-press-event', key(clutter.KEY_Return));
same(service.calls.slice(beforeVisibility + 1), [['visibility', 'everyone-temporary']],
    'a forwarded overflow key retries visibility with the chip nonreactive');
service.state.visibility = 'everyone-temporary';
service.emit('changed');
assert(nearbyActor() === nearby && feature._nearbyChip._label.text === 'Device nearby',
    'the property change can precede the successful visibility reply');
await flush();
assert(nearbyActor() === nearby && !nearby.reactive && !nearby.can_focus && nearby.track_hover &&
    feature._nearbyChip._label.text === 'Visible for 10 min' && nearby.accessible_name === nearbySharingChip().confirmName &&
    !quickSettings.menu.visible && !tile.menu.visible && timers.get(feature._nearbyChip._timeout)?.ms === 4000,
    'confirmation restores overflow input and starts its four-second lifetime immediately without motion');
advance(3999);
assert(nearbyActor() === nearby, 'the unheld confirmation stays for just under four seconds');
advance(1);
assert(nearby.dead && !nearbyActor(), 'the unheld confirmation expires after four seconds');
service.state.visibility = 'hidden';
advance(nearbyShownAt + 599999 - now);
service.emit('nearby');
assert(!nearbyActor(), 'nearby limit lasts ten minutes');
advance(1);
service.emit('nearby');
const heldNearby = nearbyActor();
assert(heldNearby, 'a sighting is allowed again after ten minutes');
heldNearby.hover = true;
heldNearby.grab_key_focus();
advance(8000);
heldNearby.hover = false;
heldNearby.emit('notify::hover');
advance(1500);
assert(nearbyActor() === heldNearby, 'nearby chip waits for focus to leave after hover ends');
shellGlobal.stage.set_key_focus(null);
advance(1499);
assert(nearbyActor() === heldNearby, 'nearby chip stays through its grace period');
advance(1);
assert(heldNearby.dead && !nearbyActor(), 'nearby chip expires after hover and focus end');

animationSettings.enable_animations = true;
advance(600000);
service.emit('nearby');
const animatedNearby = nearbyActor();
const nearbyBin = animatedNearby.container;
assert(nearbyBin.width === 0 && !nearbyBin.get_transition('width') && !animatedNearby.reactive,
    'the collapsed nearby chip waits for its first paint');
const beforeArrival = service.calls.length;
animatedNearby.emit('key-press-event', key(clutter.KEY_Return));
assert(service.calls.length === beforeArrival, 'a forwarded key cannot confirm before nearby arrival');
shellGlobal.stage.paint();
same(nearbyBin.get_transition('width').curve, standardCurve, 'nearby grows on the shared width curve');
advance(250);
assert(!animatedNearby.reactive && animatedNearby.get_transition('opacity')?.duration === 100,
    'nearby fades in after growing and stays insensitive');
advance(100);
assert(animatedNearby.reactive && timers.get(feature._nearbyChip._timeout)?.ms === 8000,
    'nearby starts its eight-second lifetime after the fade');
service.state.visibility = 'everyone';
service.emit('changed');
assert(nearbyBin.get_transition('width')?.target === 0 && animatedNearby.get_transition('opacity')?.target === 0,
    'visibility changed elsewhere starts the animated leave');
finishQuickShareChipLeaves();
assert(animatedNearby.dead && !nearbyActor() && !leavingChips.size, 'the shared finish destroys a departing nearby chip');
service.state.visibility = 'hidden';
service.emit('changed');
advance(600000);
service.emit('nearby');
const actionableNearby = nearbyActor();
const actionableBin = actionableNearby.container;
shellGlobal.stage.paint();
advance(250);
advance(100);
// Keep the last allocation while the chip's preferred width changes.
const initialWidth = actionableBin.allocation.get_width();
actionableBin.allocation = {get_width: () => initialWidth};
actionableNearby.naturalWidth = initialWidth + 32;
const beforeActionable = service.calls.length;
actionableNearby.emit('key-press-event', key(clutter.KEY_Return));
await flush();
assert(actionableNearby.reactive && actionableNearby.can_focus && actionableNearby.track_hover &&
    actionableBin.get_transition('width')?.target === actionableNearby.naturalWidth && !feature._nearbyChip._timeout,
    'the confirmation accepts input during its grow and waits to start its lifetime');
advance(249);
assert(!feature._nearbyChip._timeout, 'the confirmation has no timeout before its grow finishes');
advance(1);
assert(timers.get(feature._nearbyChip._timeout)?.ms === 4000, 'the confirmation starts its four-second lifetime after growing');
actionableNearby.hover = true;
advance(4000);
advance(1500);
assert(nearbyActor() === actionableNearby, 'hover alone keeps the confirmed chip past four seconds');
actionableNearby.grab_key_focus();
actionableNearby.hover = false;
actionableNearby.emit('notify::hover');
advance(1500);
assert(nearbyActor() === actionableNearby, 'the confirmed chip waits for focus to leave after hover ends');
shellGlobal.stage.set_key_focus(null);
assert(timers.get(feature._nearbyChip._timeout)?.ms === 1500, 'the confirmation gets the shared grace period');
advance(1499);
actionableNearby.emit('button-press-event', {get_button: () => clutter.BUTTON_PRIMARY});
assert(quickSettings.menu.visible && tile.menu.visible && actionableBin.get_transition('width')?.target === 0 &&
    !feature._nearbyChip._timeout && !actionableNearby.reactive, 'activation opens the Swoop Share menu and starts the leave');
quickSettings.menu.close();
tile.menu.close();
actionableNearby.emit('key-press-event', key(clutter.KEY_Return));
assert(!quickSettings.menu.visible && !tile.menu.visible, 'a forwarded Enter during the leave cannot reopen settings');
same(service.calls.slice(beforeActionable), [['visibility', 'everyone-temporary']], 'only the first activation sets visibility');
advance(250);
assert(actionableNearby.dead && !nearbyActor(), 'the confirmed chip clears its role after the leave');

advance(600000);
service.emit('nearby');
const fullscreenNearby = nearbyActor();
const pendingNearby = feature._nearbyChip;
shellGlobal.stage.paint();
advance(250);
advance(100);
service.visibilityWork = new Promise(resolve => { replyVisibility = resolve; });
fullscreenNearby.emit('key-press-event', key(clutter.KEY_Return));
secondaryMonitor.inFullscreen = true;
display.emit('in-fullscreen-changed');
assert(fullscreenNearby.dead && !nearbyActor() && !leavingChips.size,
    'entering fullscreen on the secondary monitor immediately destroys the nearby chip');
replyVisibility(true);
await flush();
assert(!nearbyActor() && !pendingNearby._timeout, 'a visibility reply after destruction leaves the chip gone');
delete service.visibilityWork;
secondaryMonitor.inFullscreen = false;
display.emit('in-fullscreen-changed');
animationSettings.enable_animations = false;

const emitThumbnail = (handle, ...uris) => {
    for (const callback of [...thumbnailSignals.values()])
        callback(null, null, null, null, 'Ready', new GLib.Variant('(uas)', [handle, uris]));
};
function receiveThumbnail(id, path, metadata) {
    thumbnailFiles.set(path, metadata);
    emitOffer(id, {files: [{name: GLib.path_get_basename(path)}]});
    emitTransfer(id, 'done', {paths: [path]});
    const notification = feature._transfers.get(id).notification;
    assert(!notification.andromedaContent.tile.thumbnail, 'initial result shows a glyph');
    return notification;
}
const cached = {valid: true, path: '/tmp/thumbnails/cached.png'};
const cachedCard = receiveThumbnail('cached-image', '/tmp/cached-image.jpg', cached);
cached.query();
assert(cachedCard.andromedaContent.tile.thumbnail &&
    cachedCard.andromedaContent.tile.gicon.get_file().get_path() === cached.path &&
    !thumbnailRequests.length && feature._receivePanel._blocks.get('cached-image').content.tileInfo.thumbnail,
    'valid cached PNG updates the quiet history and receive panel without a D-Bus request');
const missing = {valid: false};
const queued = receiveThumbnail('queued-image', '/tmp/queued-image.png', missing);
missing.query();
const request = thumbnailRequests.at(-1);
const uri = 'file:///tmp/queued-image.png';
same(request.args, [[uri], ['image/png'], 'large', 'default', 0], 'request one large PNG');
emitThumbnail(611, 'file:///tmp/other.png');
emitThumbnail(612, uri);
request.reply(612);
assert(queued.andromedaContent.tile.thumbnail &&
    /thumbnails\/large\/[a-f0-9]{32}\.png$/.test(queued.andromedaContent.tile.gicon.get_file().get_path()) &&
    !thumbnailSignals.size, 'early Ready uses the matching cache entry');
const absent = {valid: false};
const absentCard = receiveThumbnail('absent-video', '/tmp/absent-video.mp4', absent);
absent.query();
const absentRequest = thumbnailRequests.at(-1);
absentRequest.reply(613);
advance(4999);
assert(thumbnailSignals.size === 1 && !absentCard.andromedaContent.tile.thumbnail, 'thumbnail wait stays capped');
advance(1);
emitThumbnail(613, 'file:///tmp/absent-video.mp4');
assert(absentRequest.token.is_cancelled() && !thumbnailSignals.size && !absentCard.andromedaContent.tile.thumbnail,
    'deadline keeps glyph and removes the listener');
const dismissed = {valid: false};
const dismissedCard = receiveThumbnail('dismissed-image', '/tmp/dismissed-image.png', dismissed);
dismissed.query();
const dismissedRequest = thumbnailRequests.at(-1);
dismissedCard.destroy();
assert(!dismissedRequest.token.is_cancelled(), 'the receive panel can still use the thumbnail after history is dismissed');
feature._endReceive();
dismissedRequest.reply(614);
assert(dismissedRequest.token.is_cancelled() && !thumbnailSignals.size && !timers.size &&
    !dismissedCard.andromedaContent.tile.thumbnail, 'dismissal cancels all thumbnail work');
const disabling = {valid: false};
receiveThumbnail('disabling-image', '/tmp/disabling-image.png', disabling);
disabling.query();
const pendingReceive = feature._receivePanel;
assert(feature._receiveTimeout && thumbnailSignals.size === 1, 'disable fixture has a result timeout and pending thumbnail');
const pendingReceiveChip = pendingReceive._chip;
pendingReceiveChip.destroy();
const pendingChipIdle = pendingReceive._chipDestroySource;
assert(!feature._receivePanel && !pendingReceive.actor.dead && timers.has(pendingChipIdle),
    'disable can run after the receive chip is gone and before its teardown idle');
const token = feature._cancellable;
settings.set_boolean('quick-share-enabled', false);
feature.disable();
assert(!Object.hasOwn(wifiToggle, '_shouldShowDevice') && wifiToggle._shouldShowDevice === stockWifiFilter &&
    wifiToggle._items.has(station) && wifiToggle.activeCount === 3 && enabledWifiFilter(station),
    'disable restores the stock Wi-Fi filter and count, including for a retained callback');
assert(!quickShareAvailable() && !await shareWithQuickShare(selection.paths), 'disable withdraws the entry');
same(service.calls.at(-1), ['disable', true], 'off removes daemon feature');
feature.disable();
assert(!service.signals.size && !notificationSettings.signals.size && token.is_cancelled() && !timers.size && !thumbnailSignals.size && sources.every(source => source.dead) &&
    !settings.signals.size && !phones.signals.size && !phones.enabled &&
    indicator.dead && tile.dead && tile.menu.dead && page.actor.dead && !feature._transfers.size,
    'disable releases all signals, notification sources, actors, requests and GLib sources');
assert(pendingReceive.actor.dead && pendingReceiveChip.dead && !pendingReceive._chipDestroySource && !timers.has(pendingChipIdle) &&
    !main.panel.statusArea[receiveRole] && !theme.signals.size &&
    !service.calls.some(([method, id]) => method === 'cancelTransfer' && id === 'pending'), 'teardown removes the receive UI without requesting Cancel');
const callCount = service.calls.length;
service.emit('incoming', 'late', offer); action(url, 'Copy');
assert(service.calls.length === callCount && !copied.length, 'late events and stale actions cannot outlive disable');
settings.set_boolean('quick-share-enabled', true);
feature.enable();
assert(!wifiToggle._shouldShowDevice(station) && enabledWifiFilter(station),
    're-enable installs a new filter and leaves the old callback using stock behavior');
assert(quickShareAvailable(), 're-enable restores the share entry');
assert(feature._tile && feature._tile !== tile && !feature._service.calls.length, 're-enable restores an idle tile');
const secondService = feature._service;
secondService.emit('nearby');
assert(!nearbyActor(), 'nearby rate limit survives lock or feature re-enable');

// Exercise the actual panel against actor doubles, including focus and cleanup.
const device = updateQuickShareDevices([], nearbyPath('test'), {id: 'test', name: '<Test phone>', type: 'phone'})[0];
const localSendDevice = updateQuickShareDevices([], nearbyPath('local'), {
    id: 'local', name: '<iPhone>', type: 'phone', protocol: 'localsend',
})[0];
{
    const adapter = new FeatureService();
    const panel = new SharePanel(adapter, folderSelection, feature._gicon,
        {gicon: quickShareTileIcon('text-x-generic-symbolic'), count: 2}, () => {});
    panel.attach();
    panel.start();
    await flush();
    assert(panel._hint.visible && panel._hint.text === QUICK_SHARE_HINT && !panel._computerHint.visible,
        'the network and visibility hint shows immediately');
    advance(19999);
    assert(!panel._computerHint.visible, 'the second hint waits for twenty seconds');
    advance(1);
    assert(panel._computerHint.visible && panel._computerHint.text === QUICK_SHARE_COMPUTER_HINT,
        'the second hint names computer clients');
    adapter.state.hiddenNearby = 1;
    adapter.emit('changed');
    assert(!panel._computerHint.visible && panel._hiddenPhoneCard.visible, 'hidden phones take precedence over the second hint');
    adapter.state.hiddenNearby = 0;
    adapter.emit('changed');
    adapter.devices = [device];
    adapter.emit('devices-changed');
    advance(20000);
    assert(!panel._computerHint.visible, 'a device row cancels the second hint');
    panel._deviceRows.get(device.path).emit('clicked');
    await flush();
    same(adapter.calls.find(call => call[0] === 'sendFiles'), ['sendFiles', device.id, folderSelection.paths],
        'nearby folder sends supply the original folder paths');
    assert(!panel._hint.visible && !panel._computerHint.visible, 'picking hides the discovery hints');
    adapter.emit('transfer', 'outgoing-id', 'transferring', {done: 50, total: 100});
    advance(2999);
    assert(!panel._timeLeft.visible, 'send panel waits for a useful estimate');
    advance(1);
    assert(panel._timeLeft.visible && panel._timeLeft.text === 'About 3 seconds left', 'estimate appears even between progress signals');
    adapter.emit('transfer', 'outgoing-id', 'done', {});
    assert(!panel._timeLeft.visible, 'terminal result clears the estimate');
    panel.destroy();
}
for (const terminal of ['done', 'declined', 'timed-out', 'no-space', 'failed', 'canceled']) {
    const adapter = new FeatureService();
    adapter.devices = [device];
    adapter.state.hiddenNearby = 1;
    const panel = new SharePanel(adapter, selection,
        feature._gicon, {gicon: quickShareTileIcon('text-x-generic-symbolic'), count: selection.paths.length}, () => {});
    assert(!adapter.calls.length && !panel.actor.visible, 'constructing the panel does not start discovery');
    panel.attach();
    panel.start(true);
    await flush();
    assert(adapter.calls.filter(call => call[0] === 'startDiscovery').length === 1 &&
        panel._deviceRows.size === 1 && keyFocus === panel._closeButton, 'open starts discovery and supplies keyboard focus');
    assert(panel._hiddenPhoneCard.visible && panel._endButton.visible && panel._endButton.label === 'End Swoop Share' &&
        !panel._doneButton.visible, 'started discovery shows the hidden phone card and End Quick Share while looking');
    const row = panel._deviceRows.get(device.path);
    assert(row.accessible_name === '<Test phone>, Phone' && row._titleLabel.text === '<Test phone>', 'accessible device name is literal');
    row.grab_key_focus();
    adapter.devices = []; adapter.emit('devices-changed');
    assert(row.dead && keyFocus === panel._closeButton && !panel._deviceRows.size, 'removing a focused device preserves focus');
    adapter.devices = [device]; adapter.emit('devices-changed');
    const pick = panel._deviceRows.get(device.path);
    pick.emit('clicked'); pick.emit('clicked');
    assert(!panel._hiddenPhoneCard.visible, 'picking a device immediately hides the hidden phone card');
    await flush();
    assert(adapter.calls.filter(call => call[0] === 'sendFiles').length === 1 && panel._transferId === 'outgoing-id', 'one click starts one send with returned id');
    same(adapter.calls.find(call => call[0] === 'sendFiles'), ['sendFiles', 'test', selection.paths], 'panel submits chosen device id and files');
    assert(!panel._scroll.visible && keyFocus === panel._closeButton && panel._spinner.playing && panel._endButton.visible,
        'pick hides list, retains Close focus, and keeps End Quick Share');
    adapter.emit('transfer', 'other-id', 'failed', {});
    assert(panel._sendState === 'connecting', 'unrelated transfer cannot change the panel');
    adapter.emit('transfer', 'outgoing-id', 'waiting', {pin: '4321'});
    assert(panel._pinLabel.text === '4321' && panel._pinLabel.visible && panel._endButton.visible &&
        panel._message.text === 'Confirm the code appears on <Test phone>', 'PIN and consent state');
    adapter.emit('transfer', 'outgoing-id', 'transferring', {done: 42, total: 100});
    assert(panel._progress.visible && panel._progress._progress === 0.42 && panel._message.text === 'Sending… 42%' &&
        !panel._pinLabel.visible && !panel._spinner.playing && panel._endButton.visible, 'progress replaces code and spinner');
    adapter.emit('transfer', 'outgoing-id', terminal, {});
    const finalText = quickShareDialogState(terminal, device.name).message;
    assert(panel._message.text === finalText && panel._doneButton.visible && panel._doneButton.label === 'Done' &&
        !panel._endButton.visible && !panel._progress.visible && panel._resultIcon.visible &&
        panel.actor.height === -1 && !panel._spinner.playing, `terminal layout: ${terminal}`);
    adapter.state.hiddenNearby = 2; adapter.emit('changed');
    assert(!panel._hiddenPhoneCard.visible, `hidden phone updates leave the card hidden in terminal state ${terminal}`);
    adapter.emit('transfer', 'outgoing-id', 'failed', {});
    assert(panel._message.text === finalText, 'terminal result survives late signals');
    panel._doneButton.emit('clicked');
    assert(panel.actor.dead && !adapter.signals.size && adapter.calls.filter(call => call[0] === 'stopDiscovery').length === 1 &&
        !adapter.calls.some(call => call[0] === 'cancelTransfer'), 'Done stops discovery without canceling a finished transfer');
}
for (const [error, message] of [
    ['pin-required', 'Turn off the PIN in LocalSend on <iPhone>'],
    ['busy', '<iPhone> is busy with another transfer'],
]) {
    const adapter = new FeatureService();
    adapter.devices = [device, localSendDevice];
    const panel = new SharePanel(adapter, selection, feature._gicon,
        {gicon: quickShareTileIcon('text-x-generic-symbolic'), count: selection.paths.length}, () => {});
    panel.attach();
    panel.start();
    await flush();
    const row = panel._deviceRows.get(localSendDevice.path);
    assert(row._titleLabel.text === '<iPhone>' && row._typeLabel.text === 'LocalSend' &&
        row._typeLabel.style_class === panel._deviceRows.get(device.path)._typeLabel.style_class &&
        row.accessible_name === '<iPhone>, LocalSend', 'the LocalSend row uses the same subtitle style as Quick Share');
    row.emit('clicked');
    await flush();
    adapter.emit('transfer', 'outgoing-id', 'waiting', {});
    assert(panel._message.text === 'Waiting for <iPhone> to accept…' && !panel._pinLabel.visible, 'LocalSend waits without a code');
    adapter.emit('transfer', 'outgoing-id', 'failed', {error});
    assert(panel._message.text === message && panel._doneButton.visible, `LocalSend failure text: ${error}`);
    panel.destroy();
}
for (const pending of [false, true]) {
    const adapter = new FeatureService();
    let reply;
    if (pending) adapter.sendWork = new Promise(resolve => { reply = resolve; });
    const panel = new SharePanel(adapter, selection,
        feature._gicon, {gicon: quickShareTileIcon('text-x-generic-symbolic'), count: selection.paths.length}, () => {});
    panel.attach();
    panel.start(); panel._send(device); await flush();
    if (!pending)
        adapter.emit('transfer', 'outgoing-id', 'transferring', {done: 25, total: 100});
    panel._endButton.emit('clicked');
    if (pending) reply('late-id');
    await flush();
    same(adapter.calls.filter(call => call[0] === 'cancelTransfer'), [['cancelTransfer', pending ? 'late-id' : 'outgoing-id']],
        `End Quick Share cancels an active or not-yet-replied send exactly once: ${pending}`);
    assert(adapter.calls.filter(call => call[0] === 'stopDiscovery').length === 1 && !adapter.signals.size,
        'End Quick Share tears down discovery and signals');
}
{
    const adapter = new FeatureService();
    adapter.devices = [device];
    const targets = [];
    const panel = new SharePanel(adapter, selection, feature._gicon,
        {gicon: quickShareTileIcon('text-x-generic-symbolic'), count: selection.paths.length}, () => {},
        null, null, keys => targets.push(keys));
    panel.attach();
    panel.start();
    await flush();
    same(targets.at(-1), [device.endpointKey ?? device.path], 'the live send announces its visible discovery target');
    panel.actor.destroy();
    same(targets.at(-1), [], 'Shell destroying the send panel retires its visible discovery targets');
    assert(!adapter.signals.size, 'Shell destroying the send panel releases its service subscriptions');
}
{
    const adapter = new FeatureService();
    let reply;
    adapter.sendWork = new Promise(resolve => { reply = resolve; });
    const panel = new SharePanel(adapter, selection,
        feature._gicon, {gicon: quickShareTileIcon('text-x-generic-symbolic'), count: selection.paths.length}, () => {});
    panel.attach();
    panel.start(); panel._send(device);
    adapter.emit('transfer', 'outgoing-id', 'waiting', {pin: '9876'});
    reply('outgoing-id'); await flush();
    assert(panel._sendState === 'waiting' && panel._pinLabel.text === '9876', 'panel recovers its own signal sent before the method reply');
    panel.destroy();
    assert(!adapter.signals.size && adapter.calls.some(call => call[0] === 'cancelTransfer'), 'external destroy also cancels and releases subscriptions');
}
for (const failBeforeReply of [false, true]) {
    const adapter = new FeatureService();
    let reply;
    adapter.discoveryWork = new Promise(resolve => { reply = resolve; });
    Object.assign(adapter.state, {error: true, discoveryFailed: true});
    const panel = new SharePanel(adapter, selection,
        feature._gicon, {gicon: quickShareTileIcon('text-x-generic-symbolic'), count: selection.paths.length}, () => {});
    panel.attach();
    panel.start();
    adapter.emit('changed');
    assert(panel._spinner.playing && !panel._doneButton.visible, 'a stale Avahi failure cannot fail a pending discovery retry');
    Object.assign(adapter.state, {discoveryFailed: false, discovering: true});
    adapter.emit('changed');
    if (failBeforeReply) {
        adapter.state.discoveryFailed = true;
        adapter.emit('changed');
    }
    reply(true);
    await flush();
    if (!failBeforeReply) {
        assert(panel._spinner.playing && !panel._doneButton.visible, 'a healthy retry keeps looking despite a root error');
        adapter.state.discoveryFailed = true;
        adapter.emit('changed');
    }
    assert(panel._sendState === 'failed' && panel._doneButton.visible, 'a failure from the current browse ends the search');
    panel.destroy();
}
{
    const adapter = new FeatureService();
    adapter.failDiscovery = true;
    adapter.state.hiddenNearby = 1;
    const panel = new SharePanel(adapter, selection,
        feature._gicon, {gicon: quickShareTileIcon('text-x-generic-symbolic'), count: selection.paths.length}, () => {});
    panel.attach();
    panel.start();
    assert(!panel._hiddenPhoneCard.visible, 'a cached count stays hidden while discovery starts');
    await flush();
    assert(panel._message.text === "Couldn't send. Try again." && panel._doneButton.visible && panel._doneButton.label === 'Done', 'discovery failure uses plain terminal state');
    assert(!panel._hiddenPhoneCard.visible, 'failed discovery keeps the cached count hidden');
    panel.destroy();
}
{
    const adapter = new FeatureService();
    const panel = new SharePanel(adapter, selection,
        feature._gicon, {gicon: quickShareTileIcon('text-x-generic-symbolic'), count: selection.paths.length}, () => {});
    panel.attach();
    panel.start();
    await flush();
    const card = panel._hiddenPhoneCard;
    adapter.state.discovering = true; adapter.emit('changed');
    assert(!card.visible, 'zero hidden phones leaves the card hidden while looking');
    adapter.state.hiddenNearby = 1; adapter.emit('changed');
    assert(card.visible && !panel._scroll.visible, 'one hidden phone shows the card without an empty device list');
    const [circle, labels] = card.get_children();
    const [title, body] = labels.get_children();
    assert(title.text === 'A phone nearby is hidden' &&
        body.text === 'It only accepts files from its contacts. On the phone, open Quick Share and choose Everyone.' &&
        circle.child.icon_name === 'phone-symbolic', 'hidden phone card shows the specified copy and phone icon');
    assert(!card.can_focus && !card.reactive && card.accessible_role === panelRoles.GROUPING &&
        card.accessible_name === `${title.text}. ${body.text}`, 'hidden phone card exposes the text as a named group');
    assert([title, body].every(actor => actor.clutter_text.line_wrap && actor.clutter_text.ellipsize === 0),
        'hidden phone text wraps without ellipsizing');
    for (const wrapped of [body, panel._hint, panel._computerHint, panel._pinLabel])
        same(wrapped.vfunc_get_preferred_width(-1), [12, 12], 'wrapping text uses its minimum as its natural width');
    adapter.devices = [device]; adapter.emit('devices-changed');
    const content = panel._content.get_children();
    assert(card.visible && panel._scroll.visible && content[content.indexOf(panel._scroll) + 1] === card,
        'the card is directly below the device list when a device appears');
    adapter.state.hiddenNearby = 0; adapter.emit('changed');
    assert(!card.visible && panel._scroll.visible, 'a live reset to zero hides the card and keeps the device list');
    adapter.state.hiddenNearby = 2; adapter.emit('changed');
    assert(card.visible, 'a positive count shows the card again while looking');
    adapter.state.discovering = false; adapter.emit('changed');
    assert(!panel._spinner.playing && panel._message.text === 'No nearby devices found' && !panel._doneButton.visible,
        'daemon discovery expiry stops the spinner without restarting discovery');
    assert(!card.visible, 'discovery expiry hides the card even if a count is still cached');
    panel.destroy();
}
for (const pending of [false, true]) {
    const adapter = new FeatureService();
    let reply;
    if (pending) adapter.sendWork = new Promise(resolve => { reply = resolve; });
    const panel = new SharePanel(adapter, selection,
        feature._gicon, {gicon: quickShareTileIcon('text-x-generic-symbolic'), count: selection.paths.length}, () => {});
    panel.attach();
    panel.start(); panel._send(device); await flush();
    Object.assign(adapter.state, {error: true, discoveryFailed: true});
    adapter.emit('changed');
    assert(panel._sendState === 'connecting' && !adapter.calls.some(call => call[0] === 'cancelTransfer'),
        'a discovery failure after a device pick leaves the send active');
    adapter.state.connected = false;
    adapter.emit('changed');
    if (pending) reply('outgoing-id');
    await flush();
    assert(panel._doneButton.visible && panel._doneButton.label === 'Done' && adapter.calls.filter(call => call[0] === 'cancelTransfer').length === 1,
        `service failure cancels an active/pending send before showing Done: ${pending}`);
    panel.destroy();
    assert(adapter.calls.filter(call => call[0] === 'cancelTransfer').length === 1, 'closing a local failure does not cancel twice');
}

// Exercise panel visibility through the feature, including the shared notification source.
const chipRole = 'andromeda-quick-share-send';
const openSend = async (files = selection) => {
    secondService.states.clear();
    assert(feature._showSendPanel(files), 'one share is queued');
    advance(50);
    await flush();
    return feature._sendPanel;
};
const pickDevice = async (panel, target = device) => {
    panel._deviceRows.get(target.path).emit('clicked');
    await flush();
};
const posts = () => notificationEvents.filter(([kind]) => kind === 'post').map(([, notification]) => notification);
const previousFocus = new Actor();
secondService.devices = [device];
{
    const linkedPhones = feature._phones;
    const sameName = {...device, path: nearbyPath('same-name'), name: pairedPhone.name};
    const caseDiffers = {...device, path: nearbyPath('different-case'), name: pairedPhone.name.toLowerCase()};
    const localSameName = {...localSendDevice, name: pairedPhone.name};
    secondService.devices = [device, sameName, caseDiffers, localSameName];
    linkedPhones.update([pairedPhone]);
    const panel = await openSend(folderSelection);
    const rows = () => panel._deviceList.get_children().map(row => row._device.path);
    const nearbyRows = [device.path, sameName.path, caseDiffers.path, localSameName.path];
    const linkedRows = [pairedPhone.path, device.path, caseDiffers.path, localSameName.path];
    same(rows(), linkedRows, 'the linked row only replaces the exact-name Quick Share row');
    const linkedRow = panel._deviceRows.get(pairedPhone.path);
    assert(linkedRow._titleLabel.text === pairedPhone.name && linkedRow._typeLabel.text === 'Phone · Linked' &&
        linkedRow._typeIcon.icon_name === 'phone-symbolic' && linkedRow.style_class.endsWith('-first') &&
        secondService.calls.at(-1)[0] === 'startDiscovery', 'the linked row shows paired identity and keeps discovery running');
    linkedPhones.update([{...pairedPhone, connected: false, reachable: true}]);
    same(rows(), nearbyRows, 'reachability alone restores the nearby row');
    linkedPhones.update([{...pairedPhone, paired: false}]);
    same(rows(), nearbyRows, 'an unpaired connection never shows the linked row');
    linkedPhones.update([pairedPhone]);
    same(rows(), linkedRows, 'reconnecting inserts the linked row ahead of existing rows');
    settings.set_boolean('phone-enabled', false);
    same(rows(), nearbyRows, 'turning Phone Link off restores the full nearby list');
    settings.set_boolean('phone-enabled', true);
    linkedPhones.update([pairedPhone]);
    let reply;
    linkedPhones.sendWork = new Promise(resolve => { reply = resolve; });
    panel._deviceRows.get(pairedPhone.path).emit('clicked');
    assert(panel._message.text === 'Sending to <Pixel>…' && !panel._pinLabel.visible, 'linked pick starts with the send status and no PIN');
    same(linkedPhones.calls, [['send', 'pixel', folderSelection.paths]], 'linked pick sends the original folder selection');
    assert(secondService.calls.at(-1)[0] === 'startDiscovery', 'linked pick never invokes nearby SendFiles');
    secondService.emit('transfer', 'linked-id', 'connecting', {linked: true, deviceName: pairedPhone.name});
    secondService.state.error = true; secondService.emit('changed');
    assert(panel._sendState === 'connecting', 'discovery error leaves the linked transfer running');
    secondService.state.error = false;
    secondService.emit('transfer', 'linked-id', 'transferring', {linked: true, done: 45, total: 100});
    reply('linked-id'); await flush();
    assert(panel._transferId === 'linked-id' && panel._message.text === 'Sending… 45%' &&
        panel._progress.visible && !panel._pinLabel.visible, 'linked send uses shared progress even when signals beat the method reply');
    const before = posts().length;
    panel.hide();
    secondService.emit('transfer', 'linked-id', 'done', {linked: true});
    assert(panel.actor.dead && posts().length === before + 1 && posts().at(-1).title === 'Sent to <Pixel>',
        'hidden linked send uses the existing terminal notification');
    assert(linkedPhones.signals.size === 1, 'closing the panel disconnects its Phone Link watcher');
    linkedPhones.update([]);
    secondService.devices = [device];
}
{
    const linkedPhones = feature._phones;
    const otherPhone = {...pairedPhone, id: 'other', name: 'Other phone', path: '/device/other'};
    const openForPhone = async id => {
        secondService.states.clear();
        assert(feature._showSendPanel(selection, false, undefined, id), 'a phone card share is queued');
        advance(50);
        await flush();
        return feature._sendPanel;
    };
    linkedPhones.update([otherPhone, pairedPhone]);
    linkedPhones.calls.length = 0;
    soundCalls.length = 0;
    let panel = await openForPhone(pairedPhone.id);
    same(linkedPhones.calls.splice(0), [['send', pairedPhone.id, selection.paths]], 'a phone card share goes to that phone, not the first one');
    assert(panel.isOpen && panel._sendState === 'connecting' && !panel._scroll.visible && !panel._deviceRows.size &&
        panel._message.text === 'Sending to <Pixel>…' && !soundCalls.length, 'the device list and its sound are skipped');
    secondService.emit('transfer', 'linked-id', 'done', {linked: true});
    panel._doneButton.emit('clicked');
    linkedPhones.update([otherPhone, {...pairedPhone, connected: false}]);
    panel = await openForPhone(pairedPhone.id);
    assert(!linkedPhones.calls.length && panel._sendState === 'discovering' && panel._deviceRows.has(otherPhone.path),
        'a phone that left while choosing falls back to the device list');
    panel.destroy();
    linkedPhones.update([]);
}
for (const hide of [
    () => press(null),
    panel => assert(panel._keyPress(key(clutter.KEY_Escape)) === clutter.EVENT_STOP, 'Escape is consumed'),
    panel => panel._chip.emit('key-press-event', key(clutter.KEY_space)),
    panel => panel._closeButton.emit('clicked'),
]) {
    previousFocus.grab_key_focus();
    const panel = await openSend();
    assert(panel.actor.parent === layoutManager.uiGroup &&
        main.panel.statusArea[chipRole] === panel._chip && rightBox.children[0] === panel._chip.container &&
        rightBox.children[1] === quickSettings.container, 'panel is ordinary chrome and chip precedes Quick Settings');
    assert(panel._chip.accessible_name === 'Swoop Share, looking for devices' && panel._closeButton.accessible_name === 'Close',
        'chip announces discovery and the X is named Close');
    press(panel._closeButton);
    press(panel._chip);
    assert(panel.actor.visible && eventFilters.size === 1, 'presses inside the panel or chip leave the outside filter armed');
    const calls = secondService.calls.length;
    const count = posts().length;
    const row = panel._deviceRows.get(device.path);
    hide(panel);
    assert(secondService.calls.length === calls && feature._sendPanel === panel && main.panel.statusArea[chipRole] === panel._chip &&
        !panel.actor.visible && !eventFilters.size && !panel._spinner.playing && keyFocus === previousFocus,
    'hiding while looking keeps discovery and the chip, stops the spinner, and restores focus');
    panel._chip.emit('key-press-event', key(clutter.KEY_Return));
    assert(panel.actor.visible && panel._deviceRows.get(device.path) === row && !row.dead && panel._spinner.playing &&
        keyFocus === panel._closeButton && secondService.calls.length === calls,
    'reopening keeps the device rows, resumes the spinner, and focuses the first control');
    panel._endButton.emit('clicked');
    same(secondService.calls.slice(calls), [['stopDiscovery']], 'End Quick Share while looking stops discovery once');
    assert(!feature._sendPanel && !main.panel.statusArea[chipRole] && !eventFilters.size &&
        panel.actor.dead && panel._chip.dead && posts().length === count, 'End Quick Share removes the panel and chip silently');
}
{
    const panel = await openSend();
    panel.hide();
    const calls = secondService.calls.length;
    secondService.state.discovering = false;
    secondService.emit('changed');
    assert(feature._sendPanel === panel && main.panel.statusArea[chipRole] === panel._chip &&
        !panel.actor.visible && secondService.calls.length === calls, 'discovery expiry while hidden keeps the share and chip');
    panel.show();
    assert(panel._message.text === 'No nearby devices found' && !panel._spinner.playing && panel._endButton.visible,
        'reopening after expiry shows the current state with End Quick Share');
    panel._endButton.emit('clicked');
}
{
    const panel = await openSend();
    secondService.devices = [device, ...devices.slice(0, 2)];
    secondService.emit('devices-changed');
    const shapes = () => [...panel._deviceRows.values()].map(row => row.style_class.split('-').at(-1));
    same(shapes(), ['first', 'middle', 'last'], 'device list uses joined row corners');
    const lastRow = [...panel._deviceRows.values()].at(-1);
    panel._deviceList.allocation = {y1: 0};
    panel._scroll.vadjustment = {lower: 0, upper: 196, page_size: 120, value: 0};
    lastRow.allocation = {y1: 132, y2: 196};
    lastRow.emit('key-focus-in');
    assert(panel._scroll.vadjustment.value === 76, 'keyboard focus scrolls the row into the viewport');
    secondService.devices = [device];
    secondService.emit('devices-changed');
    same(shapes(), ['only'], 'removing devices restores the single-row corners');
    panel._content.naturalHeight = 1000;
    panel._scroll.naturalHeight = 900;
    for (const scale of [1, 2]) {
        theme.scale_factor = scale;
        for (const [natural, width] of [[140, 288], [260, 300], [400, 344]]) {
            panel._content.naturalWidth = natural * scale;
            panel._position();
            assert(panel.actor.width === width * scale && panel.actor.x === area.x + area.width - (width + 8) * scale &&
                panel.actor.y === 46 + 8 * scale && panel.actor.height === area.height - 16 * scale,
            `panel follows content within its width range and is right-aligned at scale ${scale}: ${natural}`);
        }
        assert(panel._scroll.style === `max-height: ${(area.height - 56 * scale - 100) / scale}px;`,
            'device list gets the space left by the other rows');
        const savedWidth = area.width;
        area.width = 280 * scale;
        panel._position();
        assert(panel.actor.width === 264 * scale, `the work area can cap the panel below its normal minimum at scale ${scale}`);
        area.width = savedWidth;
    }
    theme.scale_factor = 1;
    const calls = secondService.calls.length;
    await pickDevice(panel);
    const chip = panel._chip;
    assert(chip.accessible_name === 'Swoop Share, sending', 'chip announces the send after selection');
    panel._keyPress(key(clutter.KEY_Escape));
    assert(!panel.actor.visible && !eventFilters.size && feature._sendPanel === panel &&
        main.panel.statusArea[chipRole] === chip && !panel._spinner.playing && keyFocus === previousFocus,
    'Escape after a pick hides the panel, releases focus, and keeps the transfer and chip');
    same(secondService.calls.slice(calls), [['sendFiles', device.id, selection.paths]], 'hiding leaves the adapter alone');
    secondService.emit('transfer', 'outgoing-id', 'transferring', {done: 61, total: 100});
    assert(chip.accessible_name === 'Swoop Share, sending, 61 percent' && panel._chipLabel.text === 'Sending 61%' &&
        panel._chipWidthLabel.text === 'Sending 100%' && panel._chipWidthLabel.opacity === 0 && panel._chipWidthLabel.visible,
    'the hidden send panel updates the chip and the twin reserves room for all percentages');
    chip.grab_key_focus();
    chip.emit('key-press-event', key(clutter.KEY_Return));
    assert(panel.actor.visible && panel._progress._progress === 0.61 && keyFocus === panel._closeButton && eventFilters.size === 1,
        'Enter on the chip opens the latest progress and brings focus inside');
    panel._keyPress(key(clutter.KEY_Escape));
    assert(!panel.actor.visible && keyFocus === chip, 'Escape returns keyboard focus to the chip that reopened the panel');
    chip.emit('key-press-event', key(clutter.KEY_Return));
    chip.emit('button-press-event', {get_button: () => clutter.BUTTON_PRIMARY});
    assert(!panel.actor.visible && !eventFilters.size, 'chip click hides an active send');
    assert(!await shareWithQuickShare(['/tmp/another-file']) && feature._sendPanel === panel && panel.actor.visible,
        'a second entry opens the busy panel without replacing the selection');
    const count = posts().length;
    secondService.emit('transfer', 'outgoing-id', 'done', {});
    assert(posts().length === count && panel._doneButton.visible && keyFocus === panel._doneButton &&
        main.panel.statusArea[chipRole] === chip, 'a shown terminal result keeps the chip and shows Done without a notification');
    assert(panel._chipLabel.text === 'Swoop Share' && !panel._chipWidthLabel.visible, 'terminal send restores the ordinary chip');
    const callsAtResult = secondService.calls.length;
    panel.hide();
    same(secondService.calls.slice(callsAtResult), [['stopDiscovery']], 'terminal hide ends without canceling');
    assert(!feature._sendPanel && !main.panel.statusArea[chipRole] && !eventFilters.size &&
        keyFocus === previousFocus && posts().length === count, 'terminal hide removes the chip and restores focus silently');
}
for (const [state, title, error] of [
    ['done', 'Sent to <Test phone>'], ['declined', '<Test phone> declined'],
    ['timed-out', "<Test phone> didn't answer"], ['failed', "Couldn't send. Try again."],
    ['no-space', "Couldn't send. Try again."],
    ['failed', 'Turn off the PIN in LocalSend on <iPhone>', 'pin-required'],
    ['failed', '<iPhone> is busy with another transfer', 'busy'],
    ['failed', 'This text is too long to send', 'text-too-long'],
]) {
    const target = error ? localSendDevice : device;
    secondService.devices = [target];
    const panel = await openSend();
    let reply;
    secondService.sendWork = new Promise(resolve => { reply = resolve; });
    await pickDevice(panel, target);
    press(new Actor()); // A picked actor outside the panel still receives the press.
    assert(!panel.actor.visible && main.panel.statusArea[chipRole] === panel._chip,
        'an outside press while SendFiles is pending keeps the share alive');
    const count = posts().length;
    const calls = secondService.calls.length;
    const info = error ? {error} : {};
    secondService.emit('transfer', 'outgoing-id', state, info);
    reply('outgoing-id');
    await flush();
    secondService.emit('transfer', 'outgoing-id', state, info);
    secondService.sendWork = null;
    const notification = posts().at(-1);
    assert(posts().length === count + 1 && notification.title === title && notification.body === '' &&
        notification.source === feature._notificationSource && notification.source.title === 'Swoop Share' &&
        notification.urgency === 1 && !notification.actions.length && !notification.andromedaContent,
    `a hidden ${error ?? state} result posts exactly one plain notification from Quick Share`);
    same(secondService.calls.slice(calls), [['stopDiscovery']], 'hidden completion only stops discovery');
    assert(!feature._sendPanel && !main.panel.statusArea[chipRole] && panel.actor.dead, 'hidden completion removes the chip');
}
secondService.devices = [device];
const receiveOffer = (id, info = {}) => secondService.emit('incoming', id, {...offer, ...info});
const receiveTransfer = (id, state, info = {}) => secondService.emit('transfer', id, state, info);
{
    const send = await openSend();
    await pickDevice(send);
    receiveOffer('incoming-one', {trusted: true, deviceName: 'Pixel', totalSize: 1000,
        files: [{name: 'A very long photo name that should be cut in the middle.jpg', size: 1000}]});
    const panel = feature._receivePanel;
    const chip = panel._chip;
    assert(!feature._transfers.get('incoming-one').notification && !panel.actor.visible &&
        panel._chipLabel.text === 'Receiving 0%', 'trusted receive starts with the chip alone');
    same(rightBox.children.map(child => child === panel._chip.container ? 'receive'
        : child === send._chip.container ? 'send' : 'settings'),
    ['receive', 'send', 'settings'], 'the receive chip sits before the existing send chip');
    secondService.emit('transfer-medium', 'incoming-one', 'bluetooth');
    receiveTransfer('incoming-one', 'transferring', {done: 501, total: 1000});
    const first = panel._blocks.get('incoming-one');
    const firstCancel = first.buttons.get('cancel');
    assert(panel._chipLabel.text === 'Receiving 50%' && first.title.text === 'Receiving from Pixel' &&
        first.content.progressBar._progress === 0.501 && first.content.progressBar.accessible_name === 'Receive progress from Pixel' &&
        firstCancel.accessible_name === 'Cancel receiving from Pixel' && first.content.progressLabel.text === '50% · Bluetooth' &&
        chip.accessible_name === 'Swoop Share, receiving, 50 percent' && panel._chipWidthLabel.text === 'Receiving 100%' &&
        panel._chipWidthLabel.visible && panel._chipWidthLabel.opacity === 0, 'one active receive has labeled chip, bar, link and Cancel');
    const summary = first.content.bodyParts;
    assert(summary.get_first_child().clutter_text.ellipsize === 2 && summary.get_last_child().text === ' · 1 KB',
        'the file name uses middle ellipsis and has a separately sized suffix');
    chip.grab_key_focus();
    chip.emit('key-press-event', key(clutter.KEY_Return));
    assert(!send.actor.visible && panel.actor.visible && keyFocus === firstCancel && eventFilters.size === 1,
        'opening receive with the keyboard hides send and focuses Cancel');
    const calls = secondService.calls.length;
    panel._keyPress(key(clutter.KEY_Escape));
    assert(!panel.actor.visible && keyFocus === chip && !eventFilters.size, 'Escape hides receive and restores chip focus');
    chip.emit('key-press-event', key(clutter.KEY_space));
    press(null);
    assert(!panel.actor.visible && feature._receivePanel === panel && secondService.calls.length === calls &&
        !feature._transfers.get('incoming-one').notification, 'outside press hides and leaves the transfer alone');
    advance(4000);
    secondService.emit('transfer-medium', 'incoming-one', 'wifi-direct');
    assert(first.content.progressLabel.text === '50% · About 4 seconds left · Wi-Fi', 'a medium change updates the ETA link line without waiting for more bytes');
    receiveOffer('incoming-two', {deviceName: 'Tablet', protocol: 'localsend', pin: '', totalSize: 3000,
        files: [{name: 'one.pdf', size: 1000}, {name: 'two.pdf', size: 2000}]});
    const second = panel._blocks.get('incoming-two');
    assert(panel._blocks.size === 2 && panel._chipLabel.text === 'Receiving 50%' && panel._unfocused &&
        panel._content.get_first_child() === second.actor && !second.content.chipRow,
        'the LocalSend offer leads without a code and leaves the byte aggregate alone');
    chip.emit('button-press-event', {get_button: () => clutter.BUTTON_PRIMARY});
    assert(!panel._unfocused && grabActor === panel.actor && panel.actor.visible,
        'pressing the chip promotes, rather than closes, the passive ask');
    press(chip, clutter.EVENT_STOP);
    assert(!panel.actor.visible && !grabActor, 'the next chip press hides the focused panel');
    secondService.emit('transfer-medium', 'incoming-two', 'localsend');
    receiveTransfer('incoming-two', 'transferring', {done: 200, total: 3000});
    assert(second.title.text === 'Receiving from Tablet' && second.content.progressLabel.text === '6% · LocalSend' &&
        panel._chipLabel.text === 'Receiving 17%' &&
        panel._blocks.size === 2, 'two transfers have individual blocks and a byte-weighted whole percent');
    const stackedTile = second.content.tileActor;
    assert(stackedTile.get_last_child().text === '2', 'several files use the shared stacked tile');
    panel.show();
    send.show();
    assert(!panel.actor.visible && send.actor.visible && eventFilters.size === 1, 'reopening send also hides receive');
    panel.show();
    const postCount = posts().length;
    receiveTransfer('incoming-one', 'done', {paths: ['/tmp/received.txt']});
    const secondCancel = second.buttons.get('cancel');
    assert(first.title.text === 'File received' && panel.actor.visible && keyFocus === secondCancel &&
        panel._chipLabel.text === 'Receiving 6%' && posts().length === postCount + 1 && posts().at(-1).postedAcknowledged,
    'completion updates its block without interrupting the other transfer and posts quiet history');
    secondCancel.emit('clicked');
    secondCancel.emit('clicked');
    same(secondService.calls.slice(calls), [['cancelTransfer', 'incoming-two']], 'only explicit Cancel sends one request for that transfer');
    assert(panel.actor.visible && panel._blocks.has('incoming-two'), 'the canceled block waits for the daemon result');
    receiveTransfer('incoming-two', 'canceled');
    assert(panel.actor.visible && panel._blocks.size === 1 && panel._chipLabel.text === 'Received' &&
        !panel._chipWidthLabel.visible && posts().length === postCount + 1 && !feature._receiveTimeout,
    'local cancel leaves only the existing result and releases the percentage reserve');
    advance(10000);
    assert(panel.actor.visible, 'the result timeout waits for the focused panel to close');
    panel.hide();
    advance(9000);
    panel.show();
    panel.hide();
    advance(9999);
    assert(!chip.dead, 'reopening and closing resets the result timeout');
    advance(1);
    assert(chip.dead && !feature._receivePanel && !eventFilters.size, 'result leaves 10 s after the last close');
    send.destroy();
    await flush();
}
{
    receiveOffer('hidden', {trusted: true});
    const panel = feature._receivePanel;
    const postCount = posts().length;
    receiveTransfer('hidden', 'canceled');
    assert(!panel.actor.visible && panel._chipLabel.text === "Didn't receive" && !panel._chipWidthLabel.visible &&
        posts().length === postCount + 1 &&
        posts().at(-1).body === '<Phone> canceled.', 'a hidden phone cancellation leaves a result chip and a quiet card');
    advance(10000);
}
for (const [emitter, signal] of [[main.overview, 'showing'], [main.layoutManager, 'monitors-changed']]) {
    receiveOffer('interrupted', {trusted: true});
    const panel = feature._receivePanel;
    panel.show();
    const calls = secondService.calls.length;
    emitter.emit(signal);
    receiveTransfer('interrupted', 'transferring', {done: 500, total: 1200});
    assert(panel.actor.dead && !feature._receivePanel && !main.panel.statusArea[receiveRole] &&
        !feature._transfers.get('interrupted').notification && calls === secondService.calls.length,
    `${signal} dismisses receive chrome without canceling and subsequent progress does not reopen it`);
    receiveTransfer('interrupted', 'failed');
    feature._transfers.get('interrupted').notification.destroy();
    advance(10000);
}
for (const [emitter, signal] of [[main.overview, 'showing'], [main.layoutManager, 'monitors-changed']]) {
    for (const sending of [false, true]) {
        const panel = await openSend();
        if (sending) {
            await pickDevice(panel);
            secondService.emit('transfer', 'outgoing-id', 'transferring', {done: 25, total: 100});
        }
        const calls = secondService.calls.length;
        const count = posts().length;
        emitter.emit(signal);
        assert(feature._sendPanel === panel && main.panel.statusArea[chipRole] === panel._chip && !panel.actor.visible &&
            !eventFilters.size && secondService.calls.length === calls && posts().length === count,
        `${signal} hides immediately and keeps the share and chip: sending=${sending}`);
        panel.show();
        panel._endButton.emit('clicked');
        assert(!feature._sendPanel && !main.panel.statusArea[chipRole] && posts().length === count,
            'End Quick Share removes the chip silently after reopening');
    }
}
{
    const path = '/tmp/to-send.jpg';
    const metadata = {valid: true, path: '/tmp/thumbnails/send.png'};
    thumbnailFiles.set(path, metadata);
    const panel = await openSend({paths: [path], size: 100});
    const glyph = panel._tileBin.child.child.child;
    assert(glyph.gicon.get_names()[0] === 'image-x-generic-symbolic', 'single image starts with a file-type glyph');
    metadata.query();
    same(textures.at(-1).slice(1), [40, 40, 1, 1.667], 'send header requests a thumbnail at the tile and resource scales');
    assert(textures.at(-1)[0].get_path() === metadata.path && panel._tileBin.child.child.effect.radius === 12,
        'cached image replaces the glyph tile with the shared rounded thumbnail');
    layoutManager.emit('monitors-changed');
    theme.scale_factor = 2;
    panel.actor.get_resource_scale = () => 2;
    panel.show();
    same(textures.at(-1).slice(1), [40, 40, 2, 2], 'reopening after a monitor change refreshes the thumbnail for the new scale');
    assert(panel._tileBin.child.child.effect.radius === 24, 'the reopened thumbnail uses the new scaled radius');
    theme.scale_factor = 1;
    panel._endButton.emit('clicked');
    const pendingPath = '/tmp/pending-send.mp4';
    const missingMetadata = {valid: false};
    thumbnailFiles.set(pendingPath, missingMetadata);
    const pending = await openSend({paths: [pendingPath], size: 100});
    missingMetadata.query();
    const request = thumbnailRequests.at(-1);
    const priorTextures = textures.length;
    pending._endButton.emit('clicked');
    emitThumbnail(615, 'file:///tmp/pending-send.mp4');
    request.reply(615);
    assert(request.token.is_cancelled() && !thumbnailSignals.size && !timers.size && textures.length === priorTextures,
        'ending the send cancels thumbnail work before it can update the destroyed header');
}

const sendRow = feature._page.sendButton;
sendRow.emit('clicked');
const chooser = children.at(-1);
let tipsOpened;
const tryChooser = feature.openForTips().then(opened => {
    tipsOpened = opened;
});
await flush();
assert(tipsOpened === undefined, 'Tips waits for the chooser window to be shown');
sendRow.emit('clicked');
assert(children.at(-1) === chooser && main.panel.statusArea.quickSettings.menu.closed, 'send closes Quick Settings and allows only one chooser');
const unrelated = new Signals(); unrelated.get_pid = () => 7;
display.emit('window-created', unrelated);
assert(!unrelated.signals.size, 'other process windows are ignored');
const chooserWindow = new Signals(); chooserWindow.get_pid = () => 420; chooserWindow.get_monitor = () => 0;
display.emit('window-created', chooserWindow);
assert(!activated.length, 'chooser is not raised before shown');
chooserWindow.emit('shown');
assert(activated.pop() === chooserWindow && !chooserWindow.signals.size, 'pid-matched chooser is raised once when shown');
await tryChooser;
assert(tipsOpened === true && await feature.openForTips() === true && children.at(-1) === chooser,
    'Tips reports a shown chooser and reuses it on a second call');
chooser.reply('null');
assert(!feature._chooser && !feature._chooserWindowId && !feature._sendPanel && !timers.size, 'chooser cancellation disconnects its window watch');
const tryUnshownChooser = feature.openForTips();
children.at(-1).reply('null');
assert(await tryUnshownChooser === false, 'Tips reports false when the chooser exits before being shown');
for (const output of ['bad JSON', '{"paths":["relative"],"size":0}', '{"paths":[3],"size":0}']) {
    sendRow.emit('clicked'); children.at(-1).reply(output);
    assert(!feature._sendSource && !feature._sendPanel && !feature._chooserWindowId, 'invalid chooser output cannot open a panel');
}
const secondaryPill = quickSettings.menu.sourceActor = new Actor();
layoutManager.findMonitorForActor = actor => actor === secondaryPill
    ? layoutManager.monitors.find(monitor => monitor.connector === secondaryMonitor.connector)
    : layoutManager.primaryMonitor;
sendRow.emit('clicked');
const fullscreenOutput = {...secondaryMonitor, inFullscreen: true};
layoutManager.monitors = [layoutManager.primaryMonitor, fullscreenOutput];
layoutManager.emit('monitors-changed');
children.at(-1).reply(JSON.stringify(selection));
assert(!feature._sendSource && !feature._sendPanel, 'the chooser result checks fullscreen on the replacement monitor');
layoutManager.monitors = [layoutManager.primaryMonitor, secondaryMonitor];
sendRow.emit('clicked');
const movedOutput = {...secondaryMonitor, index: 2};
const otherOutput = {...secondaryMonitor, connector: 'DP-2'};
layoutManager.monitors = [layoutManager.primaryMonitor, otherOutput, movedOutput];
layoutManager.emit('monitors-changed');
let chooserIndex = 0;
const movedChooser = Object.assign(new Signals(), {get_pid: () => 420, get_monitor: () => chooserIndex,
    move_to_monitor: index => (chooserIndex = index)});
display.emit('window-created', movedChooser);
movedChooser.emit('shown');
assert(chooserIndex === 2 && activated.pop() === movedChooser,
    'the chooser moves to the current index of its original connector');
quickSettings.menu.sourceActor = null;
assert(!await shareWithQuickShare(selection.paths), 'the chooser prevents an entry dialog');
main.panel.statusArea.quickSettings.menu.visible = true;
children.at(-1).reply(JSON.stringify(selection));
// close() starts an unmap animation in Shell; keep the actor visible for its last tick.
main.panel.statusArea.quickSettings.menu.visible = true;
assert(feature._sendSource && !feature._sendPanel, 'panel waits until Quick Settings is unmapped');
advance(50);
assert(feature._sendSource && !feature._sendPanel && timers.size === 1, 'visible Quick Settings keeps the panel deferred');
const currentOutput = {...movedOutput, index: 1};
layoutManager.monitors = [layoutManager.primaryMonitor, currentOutput];
layoutManager.emit('monitors-changed');
assert(feature._sendSource && feature._sendMonitor(['DP-2']) === layoutManager.primaryMonitor,
    'an unrelated monitor change preserves the queued share and a removed connector falls back to the primary');
main.panel.statusArea.quickSettings.menu.visible = false;
advance(50); await flush();
const sendPanel = feature._sendPanel;
assert(sendPanel && secondService.calls.some(call => call[0] === 'startDiscovery'), 'valid chooser output opens the send panel');
assert(sendPanel.monitor === currentOutput && sendPanel.actor.x >= secondaryArea.x &&
    sendPanel.actor.y > secondaryArea.y, 'the send panel follows the QS display through the asynchronous chooser');
layoutManager.primaryMonitor.inFullscreen = true;
display.emit('in-fullscreen-changed');
assert(sendPanel.isOpen, 'fullscreen on the primary leaves a secondary send panel open');
layoutManager.primaryMonitor.inFullscreen = false;
sendRow.emit('clicked'); assert(children.at(-1) !== undefined && !feature._chooser, 'an open send panel prevents a second chooser');
secondService.devices = [device]; secondService.emit('devices-changed');
sendPanel._deviceRows.get(device.path).emit('clicked'); await flush();
secondService.emit('transfer', 'outgoing-id', 'connecting', {});
assert(!feature._transfers.has('outgoing-id'), 'outgoing send remains absent from receive notifications');
feature.disable();
same(secondService.calls.at(-1), ['disable', false], 'user-mode teardown preserves daemon visibility');
assert(sendPanel.actor.dead && !main.panel.statusArea[chipRole] && !secondService.signals.size &&
    !eventFilters.size && !theme.signals.size && !main.overview.signals.size && !layoutManager.signals.size &&
    secondService.calls.slice(-3).map(([method]) => method).join() === 'cancelTransfer,stopDiscovery,disable',
'feature disable mid-send cancels, stops discovery, and releases the panel, chip and their signals');
feature.enable(); feature._page.sendButton.emit('clicked');
const abandonedChooser = children.at(-1);
const abandonedWindow = new Signals(); abandonedWindow.get_pid = () => 420;
display.emit('window-created', abandonedWindow);
feature.disable();
assert(abandonedChooser.killed && abandonedChooser.token.is_cancelled() && !display.signals.size && !abandonedWindow.signals.size,
    'disable kills the chooser and disconnects both window signals');
feature.enable(); abandonedChooser.reply(JSON.stringify(selection));
assert(!feature._sendPanel && !feature._sendSource, 'old chooser callback cannot reopen the panel after re-enable');
feature._page.sendButton.emit('clicked'); children.at(-1).reply(JSON.stringify(selection));
assert(timers.size === 1, 'queued panel fixture');
feature.disable();
assert(!timers.size && !feature._sendPanel, 'disable removes queued panel opening');
feature.enable();
const noHostnamed = feature._page;
chassisRequests.at(-1).reply(null);
assert(noHostnamed._avatarIcon.gicon.get_file().get_basename() === 'andromeda-quick-share-symbolic.svg',
    'without hostnamed the card keeps the Quick Share icon');
feature.disable(); feature.enable();
const lateChassis = chassisRequests.at(-1), latePage = feature._page;
feature.disable();
lateChassis.reply('desktop');
assert(lateChassis.token.is_cancelled() &&
    latePage._avatarIcon.gicon.get_file().get_basename() === 'andromeda-quick-share-symbolic.svg',
'a hostnamed reply after disable is ignored');

// Real Gio queries, without a bus or dialog display.
const entryDirectory = Gio.File.new_for_path(GLib.dir_make_tmp('andromeda-share-entry-XXXXXX'));
const entryFiles = ['one #?.txt', 'two.txt', 'empty'].map(name => entryDirectory.get_child(name));
const entryFolder = entryDirectory.get_child('folder'), entryLink = entryDirectory.get_child('link');
const folderFiles = ['visible.txt', '.hidden.txt', 'symlink'].map(name => entryFolder.get_child(name));
const oversizedFolder = entryDirectory.get_child('oversized');
const oversizedFiles = [];
try {
    for (const [index, file] of entryFiles.entries()) {
        const stream = file.create(Gio.FileCreateFlags.NONE, null);
        if (index < 2) stream.write_all(new Uint8Array([3, 7][index]), null);
        stream.close(null);
    }
    entryFolder.make_directory(null);
    entryLink.make_symbolic_link(entryFiles[0].get_path(), null);
    same(await prepareQuickShareSelection([entryLink.get_path()], null, {allowSelectedFileLinks: true}),
        {paths: [entryLink.get_path()], size: 3}, 'the chooser still accepts directly selected regular file links');
    feature.enable();
    const filesObject = feature._dbus;
    quickSettings.menu.close();
    quickSettings.mapped = false;
    filesObject.methods.OpenSettings();
    assert(!quickSettings.menu.visible && !feature._tile.menu.visible, 'OpenSettings waits for a usable panel anchor');
    quickSettings.mapped = true;
    filesObject.methods.OpenSettings();
    assert(quickSettings.menu.visible && feature._tile.menu.visible, 'OpenSettings opens the Shell Quick Share page');
    const callShare = async uris => {
        let result;
        await filesObject.methods.ShareAsync([uris], {return_value: value => result = value});
        assert(result.get_type_string() === '(b)', 'Share replies with an opened boolean');
        return result.deep_unpack()[0];
    };
    const uri = entryFiles[0].get_uri();
    for (const uris of [[], ['sftp://server/file'], ['file:/tmp/file'], [uri.replace('file://', 'file://server')],
        [`${uri}?query`], [`${uri}#fragment`], [`${uri}%00`], [`${uri}%ZZ`], [`${uri}\0`], Array(1001).fill(uri),
        [entryLink.get_uri()], [entryFolder.get_uri()], [entryDirectory.get_child('missing').get_uri()]]) {
        assert(!await callShare(uris) && !feature._sendSource && !feature._sendPanel,
            'Share rejects invalid URIs, oversized batches and non-regular files');
    }
    assert(await callShare([uri.replace('file://', 'file://localhost'), entryFiles[1].get_uri()]),
        'Share accepts local file URIs and opens the existing send panel');
    advance(50); await flush();
    same(feature._sendPanel._selection, {paths: entryFiles.slice(0, 2).map(file => file.get_path()), size: 10},
        'Share decodes escaped paths and delegates size queries');
    feature._sendPanel.destroy();
    for (const file of folderFiles.slice(0, 2))
        file.replace_contents(new Uint8Array([42]), null, false, Gio.FileCreateFlags.NONE, null);
    folderFiles[2].make_symbolic_link(entryFiles[0].get_path(), null);
    assert(await callShare([entryFolder.get_uri(), uri]), 'Files entry accepts a mixed folder and file selection');
    advance(50); await flush();
    const mixed = feature._sendPanel._selection;
    same({paths: mixed.paths, files: mixed.files.slice().sort(), size: mixed.size}, {
        paths: [entryFolder.get_path(), entryFiles[0].get_path()],
        files: [...folderFiles.slice(0, 2), entryFiles[0]].map(file => file.get_path()).sort(),
        size: 5,
    }, 'Files entry counts hidden files and skips links inside folders');
    feature._sendPanel.destroy();

    const pickerApp = Object.assign(new Signals(), {run() { this.emit('activate'); }, hold() {}, quit() {}});
    const pickerWindow = Object.assign(new Signals(), {set_titlebar() {}, set_child() {}, present() {}, destroy() {}});
    const pickerMode = Object.assign(new Signals(), {selected: 0, update_property() {}});
    const chooserActions = {OPEN: 0, SELECT_FOLDER: 1};
    const pickerButtons = [];
    const pickerOutput = [];
    let chooserWidget, pickerMessage;
    let pickerSelection = [entryFolder];
    const pickerGtk = {
        Application: function () { return pickerApp; },
        ApplicationWindow: function () { return pickerWindow; },
        HeaderBar: class { pack_start() {} pack_end() {} },
        Box: class { append() {} },
        Orientation: {VERTICAL: 1},
        Label: function (properties) {
            pickerMessage = {...properties, add_css_class() {}};
            return pickerMessage;
        },
        AccessibleProperty: {LABEL: 0},
        DropDown: {new_from_strings: () => pickerMode},
        Button: function ({label}) {
            const button = Object.assign(new Signals(), {label, sensitive: true, add_css_class() {}});
            pickerButtons.push(button);
            return button;
        },
        FileChooserAction: chooserActions,
        FileChooserWidget: function (properties) {
            chooserWidget = {...properties, get_files: () => ({
                get_n_items: () => pickerSelection.length, get_item: index => pickerSelection[index],
            })};
            return chooserWidget;
        },
    };
    new Function('Gio', 'GLib', 'Gtk', 'MAX_QUICK_SHARE_FILES', 'prepareQuickShareSelection', 'QuickShareSelectionError',
        'print', strip(read('quick-share-chooser.js')))(
        Gio, {set_prgname() {}, set_application_name() {}}, pickerGtk, MAX_QUICK_SHARE_FILES,
        prepareQuickShareSelection, QuickShareSelectionError,
        value => pickerOutput.push(quickShareSelection(value)));
    assert(chooserWidget.action === chooserActions.OPEN, 'picker opens in regular-file mode');
    const shareButton = pickerButtons.find(button => button.label === 'Share');
    const submitPicker = [...shareButton.signals.values()].find(signal => signal.name === 'clicked').callback;
    await submitPicker();
    assert(!pickerOutput.length && shareButton.sensitive, 'Files mode rejects a directory and keeps the chooser open');
    pickerSelection = Array(MAX_QUICK_SHARE_FILES + 1).fill(entryFiles[0]);
    await submitPicker();
    assert(!pickerOutput.length && shareButton.sensitive && pickerMessage.visible && pickerMessage.label === 'Too many files',
        'an oversized top-level selection shows a validation error');
    pickerMode.selected = 1;
    pickerMode.emit('notify::selected');
    assert(chooserWidget.action === chooserActions.SELECT_FOLDER && chooserWidget.select_multiple && !pickerMessage.visible,
        'the Folders mode selects one or more folders and clears the old validation error');
    oversizedFolder.make_directory(null);
    for (let i = 0; i <= MAX_QUICK_SHARE_FILES; i++) {
        const file = oversizedFolder.get_child(`file-${i}`);
        oversizedFiles.push(file);
        file.create(Gio.FileCreateFlags.NONE, null).close(null);
    }
    pickerSelection = [oversizedFolder];
    await submitPicker();
    assert(!pickerOutput.length && shareButton.sensitive && pickerMode.sensitive && chooserWidget.sensitive &&
        pickerMessage.visible && pickerMessage.label === 'Too many files',
    'an oversized folder shows a path-free validation error and keeps the picker usable');
    pickerSelection = [entryDirectory.get_child('missing')];
    await submitPicker();
    assert(!pickerOutput.length && pickerMessage.visible && pickerMessage.label === 'Could not prepare these files',
        'a filesystem error shows a generic message without its path');
    pickerSelection = [entryFolder];
    await submitPicker();
    same(pickerOutput.map(({paths, size, files}) => ({paths, size, files: files.slice().sort()})), [{
        paths: [entryFolder.get_path()], size: 2, files: folderFiles.slice(0, 2).map(file => file.get_path()).sort(),
    }], 'the GTK picker submits the selected folder and its file count');
    for (const file of folderFiles)
        file.delete(null);
    const paths = entryFiles.map(file => file.get_path());
    for (const beginShare of [() => shareWithQuickShare(paths), () => callShare(entryFiles.map(file => file.get_uri()))]) {
        const pending = beginShare();
        main.overview.visible = true;
        main.overview.emit('showing');
        assert(!await beginShare(), 'new shares are blocked while the overview is visible');
        main.overview.visible = false;
        assert(!await pending && !feature._sendSource && !feature._sendPanel,
            'overview showing cancels pending Stash and Files metadata queries even after it closes');
    }
    assert(await shareWithQuickShare(paths) && feature._sendSource, 'sharing resumes when the overview closes');
    main.overview.visibleTarget = true;
    advance(50); await flush();
    assert(!feature._sendSource && !feature._sendPanel, 'the delayed panel open checks the overview target');
    main.overview.visibleTarget = false;
    const entryPaths = entryFiles.map(file => file.get_path());
    const pending = shareWithQuickShare(entryPaths);
    entryPaths.length = 0;
    assert(!await shareWithQuickShare([entryFiles[0].get_path()]), 'only one size query can be pending');
    assert(await pending && feature._sendSource, 'valid files queue one panel after async size queries');
    assert(!await shareWithQuickShare([entryFiles[0].get_path()]), 'a queued panel prevents another entry');
    advance(50); await flush();
    same(feature._sendPanel._selection, {paths: entryFiles.map(file => file.get_path()), size: 10},
        'entry copies its paths and sums file sizes, including empty files');
    assert(!await shareWithQuickShare([entryFiles[0].get_path()]), 'an open panel keeps the same selection');
    feature._sendPanel.destroy();
    for (const paths of [null, [], ['relative'], ['file:///tmp/file'], ['sftp://host/file'], [null],
        ['/tmp/a\0b'], Array(1001).fill(entryFiles[0].get_path()), [entryFolder.get_path()],
        [entryLink.get_path()], ['/dev/null'], [entryDirectory.get_child('missing').get_path()]]) {
        assert(!await shareWithQuickShare(paths) && !feature._sendSource && !feature._sendPanel,
            'invalid, non-local, missing or non-regular selections never open a dialog');
    }
    const panelMenu = {close(options) { this.options = options; }};
    main.panel.menuManager = {activeMenu: panelMenu};
    assert(await shareWithQuickShare([entryFiles[2].get_path()]) && panelMenu.options.animate === false &&
        main.panel.statusArea.quickSettings.menu.closed, 'entry closes open panel menus before scheduling a panel');
    advance(50); await flush();
    same(feature._sendPanel._selection, {paths: [entryFiles[2].get_path()], size: 0}, 'empty regular files can be shared');
    feature._sendPanel.destroy();
    delete main.panel.menuManager;

    const abandoned = shareWithQuickShare([entryFiles[0].get_path()]);
    feature.disable();
    assert(!quickShareAvailable(), 'disable withdraws a pending size query immediately');
    assert(!filesInstalled && !filesObject.exported && !await callShare([uri]), 'disable removes Files integration and unexports Share');
    feature.enable();
    const replacement = shareWithQuickShare([entryFiles[1].get_path()]);
    assert(!await abandoned && await replacement, 'a canceled old query cannot open a dialog or clear its replacement');
    advance(50); await flush();
    same(feature._sendPanel._selection, {paths: [entryFiles[1].get_path()], size: 7}, 'only the re-enabled entry opens');
    feature.disable();

    setQuickShareEntry({busy: () => false, share() { throw new Error('private path'); }});
    assert(!await shareWithQuickShare([entryFiles[0].get_path()]), 'dialog failures never throw into callers');
    setQuickShareEntry({busy() { throw new Error('private path'); }});
    assert(!await shareWithQuickShare([entryFiles[0].get_path()]), 'availability checks never throw into callers');
} finally {
    feature.disable();
    setQuickShareEntry(null);
    for (const file of [...oversizedFiles, oversizedFolder, ...folderFiles, ...entryFiles, entryLink, entryFolder, entryDirectory]) {
        if (file.query_file_type(Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null) !== Gio.FileType.UNKNOWN)
            file.delete(null);
    }
}
assert(!quickShareAvailable() && !feature._sendPanel && !timers.size, 'registry and send panels are clear after teardown');

{
    feature.enable();
    const service = feature._service;
    const startReceive = id => {
        service.emit('incoming', id, {trusted: true, kind: 'files', deviceName: 'Pixel',
            totalSize: 100, files: [{name: 'Photo.jpg', size: 100}]});
        return feature._receivePanel;
    };
    const cancelReceive = id => {
        feature._action(feature._transfers.get(id), 'cancel');
        service.emit('transfer', id, 'canceled', {});
    };

    animationSettings.enable_animations = true;
    {
        const popup = new Actor({visible: false});
        const handlers = shellGlobal.stage.signals.size;
        const open = () => openAnchoredPopup(popup, 'bottom');
        popup.set_opacity_override(17);
        open();
        assert(isAnchoredPopupOpenHeld(popup) && popup.get_opacity_override() === 1 &&
            popup.opacity === 0 && popup.scale_y === 0.96 && !timers.size, 'the popup holds its opening values for the warm paint');
        closeAnchoredPopup(popup, 'bottom');
        assert(!popup.visible && !isAnchoredPopupOpenHeld(popup) && popup.get_opacity_override() === 17 &&
            shellGlobal.stage.signals.size === handlers && !popup.signals.size, 'closing during the hold restores the override and disconnects');
        open();
        open();
        assert(shellGlobal.stage.signals.size === handlers + 1 && popup.get_opacity_override() === 1,
            'reopening replaces the held paint handler');
        popup.hide();
        assert(!isAnchoredPopupOpenHeld(popup) && popup.get_opacity_override() === 17 &&
            shellGlobal.stage.signals.size === handlers && !popup.signals.size, 'hiding directly cancels the held open');
        open();
        popup.destroy();
        shellGlobal.stage.paint();
        assert(!isAnchoredPopupOpenHeld(popup) && popup.get_opacity_override() === 17 &&
            shellGlobal.stage.signals.size === handlers && !timers.size, 'destroy cancels the held open and its stage callback');
    }
    {
        const popup = new Actor({visible: false});
        const handlers = shellGlobal.stage.signals.size;
        let ready = false;
        const open = () => openAnchoredPopup(popup, 'left', null, () => ready);
        const redraw = () => {
            assert(popupLaters.size === 1, 'one handoff after a ready paint');
            const [[id, callback]] = popupLaters;
            popupLaters.delete(id);
            assert(callback() === GLib.SOURCE_REMOVE);
        };
        open();
        shellGlobal.stage.paint();
        assert(isAnchoredPopupOpenHeld(popup) && !popupLaters.size, 'pending sheet layout holds the popup');
        ready = true;
        shellGlobal.stage.paint({});
        assert(!popupLaters.size, 'only the popup view can release the hold');
        shellGlobal.stage.paint();
        assert(!popup.get_transition('opacity'), 'the clock stays stopped during the warm paint');
        ready = false;
        redraw();
        assert(isAnchoredPopupOpenHeld(popup), 'layout queued after paint requires another warm frame');
        ready = true;
        shellGlobal.stage.paint();
        redraw();
        assert(popup.get_transition('opacity')?.target === 255 && popup.get_opacity_override() === -1 &&
            !isAnchoredPopupOpenHeld(popup), 'the clock starts before the next redraw after layout settles');
        advance(150);
        let closes = 0;
        const close = () => closeAnchoredPopup(popup, 'left', () => { closes++; }, true);
        close();
        shellGlobal.stage.paint({});
        assert(!popupLaters.size, 'only a paint on the popup view can start its close');
        shellGlobal.stage.paint();
        assert(popup.mapped && popup.opacity === 255 && !popup.get_transition('opacity') && !closes,
            'the close paints its starting pose before starting the fade');
        redraw();
        assert(popup.get_transition('opacity')?.target === 0 && !isAnchoredPopupOpenHeld(popup),
            'the close starts its own fade after the open has completed');
        advance(150);
        assert(!popup.mapped && closes === 1 && !timers.size && shellGlobal.stage.signals.size === handlers,
            'the fade hides the popup and delivers its close callback once');

        open();
        shellGlobal.stage.paint();
        redraw();
        advance(150);
        close();
        shellGlobal.stage.paint();
        open();
        assert(!popupLaters.size && !timers.size && isAnchoredPopupOpenHeld(popup),
            'reopening cancels the pending close and its fallback');
        shellGlobal.stage.paint();
        redraw();
        advance(150);
        assert(popup.mapped && popup.opacity === 255 && closes === 1);
        close();
        advance(150);
        assert(popup.mapped && !popup.get_transition('opacity'), 'the close clock stays stopped through a slow setup frame');
        advance(350);
        assert(!popup.mapped && closes === 2 && !timers.size && !popupLaters.size,
            'the close finishes even without another paint');

        open();
        shellGlobal.stage.paint();
        popup.hide();
        assert(!popupLaters.size && !isAnchoredPopupOpenHeld(popup) && shellGlobal.stage.signals.size === handlers,
            'hiding cancels a queued handoff');

        const previousMotion = animationSettings.reducedMotion;
        animationSettings.reducedMotion = reducedMotion.REDUCE;
        open();
        assert(isAnchoredPopupOpenHeld(popup) && popup.scale_x === 1 && popup.scale_y === 1,
            'reduced motion waits for the sheet but opens at unit scale');
        popup.hide();
        animationSettings.reducedMotion = previousMotion;
        popup.destroy();
    }
    for (const method of ['showUnfocused', 'show']) {
        const panel = new QuickSharePanelBase(null, 'Receiving');
        const leaf = new Label();
        panel._content.add_child(leaf);
        panel.attach();
        const popup = panel.actor;
        let seeded = false;
        popup.show = function () {
            seeded = !this.mapped && leaf.has_style_pseudo_class('first-child') && leaf.has_style_pseudo_class('last-child');
            Actor.prototype.show.call(this);
        };
        const open = () => panel[method](false, false);
        open();
        assert(seeded && popup.mapped, `${method} seeds nested panel styles before showing the actor`);
        shellGlobal.stage.paint();
        advance(150);
        panel.hide();
        assert(!panel.isOpen && popup.mapped && popup.get_transition('opacity')?.target === 0,
            `${method} can reopen while the panel is still mapped during its close fade`);
        leaf.remove_style_pseudo_class('last-child');
        open();
        assert(panel.isOpen && popup.mapped && !leaf.has_style_pseudo_class('last-child'),
            `${method} keeps the mapped panel open without reseeding`);
        panel.destroy(false);
    }
    for (const [name, object, key, value] of [
        ['animations off', animationSettings, 'enable_animations', false],
        ['reduced motion', animationSettings, 'reducedMotion', reducedMotion.REDUCE],
        ['hidden panel', main.panel, 'opacity', 0],
        ['partly transparent panel', main.panel, 'opacity', 254],
        ['offscreen startup panel', main.panel, 'translation_y', -36],
        ['unmapped panel', main.panel, 'mapped', false],
    ]) {
        const previous = object[key];
        object[key] = value;
        const panel = startReceive(name);
        const chip = panel._chip;
        assert(chip.opacity === 255 && chip.container.width === -1 && chip.reactive && chip.can_focus && !timers.size,
            `${name}: chip arrives at once`);
        cancelReceive(name);
        assert(panel.actor.dead && chip.dead && chip.container.dead && !main.panel.statusArea[receiveRole] &&
            !timers.size, `${name}: chip leaves at once`);
        object[key] = previous;
    }

    for (const [direction, result] of [['Receiving', 'Received'], ['Sending', 'Swoop Share']]) {
        const panel = new QuickSharePanelBase(null, direction);
        panel.attach();
        const {_chip: chip, _chipLabel: label, _chipWidthLabel: twin} = panel;
        const {container} = chip;
        const labels = label.get_parent();
        assert(labels.get_n_children() === 2 && twin.get_parent() === labels && !twin.visible && twin.opacity === 0 &&
            label.x_expand && labels.x_expand === false && label.x_align === clutter.ActorAlign.START,
        `${direction}: the label aligns beside the icon and shares its bin with one hidden twin`);
        const widths = {'Swoop Share': 100.3, 'Received': 86.4, "Didn't receive": 119};
        Object.defineProperty(chip, 'naturalWidth', {get: () => twin.visible ? 149.6 : widths[label.text]});
        const setLabel = (percent, text) => panel._setChipLabel(percent, 'Swoop Share', text);
        const released = () => container.width === -1 && !container.clip_to_allocation && !container.get_transition('width');
        const checkEase = (from, to, sensitive = true) => {
            const ease = container.get_transition('width');
            assert(ease?.target === to && ease.duration === 250 && container.width === from && container.clip_to_allocation &&
                chip.opacity === 255 && !chip.get_transition('opacity') && chip.reactive === sensitive &&
                chip.can_focus === sensitive && chip.track_hover === sensitive,
            `${direction}: settled chip eases from ${from} to ${to} with its opacity and input preserved`);
            same(ease.curve, standardCurve, 'settled width uses the STANDARD curve');
        };

        setLabel(null);
        shellGlobal.stage.paint();
        advance(250);
        advance(100);
        assert(label.text === 'Swoop Share' && !twin.visible && released(), `${direction}: the ordinary chip sizes to its label`);
        setLabel(9);
        assert(twin.text === `${direction} 100%` && twin.visible, `${direction}: progress shows the width twin`);
        checkEase(100, 150);
        for (const [textDirection, x1, x2] of [['LTR', 60, 210], ['RTL', 10, 160]]) {
            chip.textDirection = clutter.TextDirection[textDirection];
            chip.vfunc_allocate({x1: 60, x2: 160, y1: 0, y2: 36});
            same(chip.allocation, {x1, x2, y1: 0, y2: 36}, `${direction}: the growing ${textDirection} chip keeps its icon edge`);
        }
        advance(250);
        assert(released(), `${direction}: growing releases the fixed width and clip`);
        for (const percent of [10, 100]) {
            setLabel(percent);
            assert(label.text === `${direction} ${percent}%` && twin.visible && released(),
                `${direction}: an equal-width percentage step needs no width ease`);
        }
        setLabel(null, result);
        assert(label.text === result && !twin.visible, `${direction}: the result hides the width twin`);
        checkEase(150, Math.round(widths[result]));
        advance(250);
        assert(released(), `${direction}: shrinking releases the fixed width and clip`);

        for (const [setting, value] of [['enable_animations', false], ['reducedMotion', reducedMotion.REDUCE]]) {
            const previous = animationSettings[setting];
            animationSettings[setting] = value;
            setLabel(45);
            assert(twin.visible && released(), `${direction}: ${setting} applies the wider label immediately`);
            setLabel(null, result);
            assert(!twin.visible && released(), `${direction}: ${setting} applies the narrower label immediately`);
            animationSettings[setting] = previous;
        }

        chip.setSensitive(false);
        setLabel(45);
        checkEase(Math.round(widths[result]), 150, false);
        container.width = 129; // A partial allocation during the ease.
        setLabel(null, result);
        checkEase(129, Math.round(widths[result]), false);
        container.remove_transition('width');
        assert(released() && chip.opacity === 255 && !chip.reactive && !chip.can_focus && !chip.track_hover,
            `${direction}: interruption releases the width and preserves the overflow input state`);

        setLabel(45);
        const ease = container.get_transition('width');
        container.width = 131;
        panel.destroy();
        ease.onStopped(false);
        assert(!chip.dead && container.width === 131 && container.clip_to_allocation &&
            container.get_transition('width')?.target === 0, `${direction}: removal starts the leave from the current width`);
        advance(250);
        assert(chip.dead && container.dead && released() && !timers.size,
            `${direction}: removal releases the width, clip and timers`);
    }

    service.emit('incoming', 'auto-open-slide', {kind: 'files', deviceName: 'Pixel', totalSize: 100,
        files: [{name: 'Photo.jpg', size: 100}]});
    const autoOpen = feature._receivePanel;
    const autoBin = autoOpen._chip.container;
    assert(autoOpen._unfocused && isAnchoredPopupOpenHeld(autoOpen.actor) && autoBin.width === 0 &&
        !autoBin.get_transition('width'), 'the receive ask holds its popup and chip at the opening values');
    shellGlobal.stage.paint({});
    assert(isAnchoredPopupOpenHeld(autoOpen.actor) && !autoBin.get_transition('width'),
        'a paint on another view starts neither the popup nor the chip');
    shellGlobal.stage.paint();
    assert(!isAnchoredPopupOpenHeld(autoOpen.actor) && autoOpen.actor.get_opacity_override() === -1 &&
        autoOpen.actor.get_transition('opacity')?.target === 255 && autoBin.get_transition('width')?.target === 140,
    'the receive popup and chip start easing after the warm paint');
    service.emit('transfer', 'auto-open-slide', 'declined', {});
    layoutManager.emit('monitors-changed');

    const oldPanel = startReceive('slide-old');
    const oldChip = oldPanel._chip;
    const oldBin = oldChip.container;
    assert(oldBin.width === 0 && !oldBin.get_transition('width'), 'the bin is collapsed before its first paint');
    shellGlobal.stage.paint();
    const firstGrow = oldBin.get_transition('width');
    assert(oldBin.width === 0 && oldBin.clip_to_allocation && oldChip.opacity === 0 &&
        firstGrow.duration === 250 && firstGrow.target === 140, 'arrival grows the clipped container from zero');
    assert(!oldChip.reactive && !oldChip.can_focus && !oldChip.track_hover, 'arrival disables input during the grow');
    same(firstGrow.curve, standardCurve, 'arrival uses the STANDARD curve');
    service.emit('transfer', 'slide-old', 'transferring', {done: 5, total: 100});
    assert(oldBin.get_transition('width') === firstGrow, 'a percentage at the same preferred width keeps the running ease');
    oldBin.width = 30; // Advance part-way through the first ease in the actor double.
    oldChip.naturalWidth = 156;
    service.emit('transfer', 'slide-old', 'transferring', {done: 10, total: 100});
    const retarget = oldBin.get_transition('width');
    assert(retarget !== firstGrow && retarget.target === 156 && oldBin.width === 30, 'a new preferred width retargets from the current width');
    assert(oldChip.opacity === 0 && !oldChip.reactive && !oldChip.can_focus && !oldChip.track_hover,
        'retargeting the grow keeps the chip hidden and insensitive');
    advance(250);
    const fadeIn = oldChip.get_transition('opacity');
    assert(oldBin.width === -1 && !oldBin.clip_to_allocation && oldChip.opacity === 0 &&
        fadeIn.target === 255 && fadeIn.duration === 100 && fadeIn.mode === clutter.AnimationMode.LINEAR,
    'arrival releases fixed width at the end of the grow, then fades in linearly');
    assert(!oldChip.reactive && !oldChip.can_focus && !oldChip.track_hover, 'arrival keeps input disabled during the fade');
    // Keep the previous allocation until the label change queues the next one.
    const oldAllocation = oldBin.allocation;
    oldBin.allocation = {get_width: () => 156};
    oldChip.naturalWidth = 164;
    service.emit('transfer', 'slide-old', 'transferring', {done: 15, total: 100});
    oldBin.allocation = oldAllocation;
    const fadeResize = oldBin.get_transition('width');
    assert(fadeResize?.target === 164 && oldBin.width === 156 && oldChip.get_transition('opacity') === fadeIn &&
        !oldChip.reactive && !oldChip.can_focus && !oldChip.track_hover,
    'a label width change during the fade leaves the fade and input state alone');
    advance(100);
    assert(oldChip.opacity === 255 && oldChip.reactive && oldChip.can_focus && oldChip.track_hover &&
        oldBin.get_transition('width') === fadeResize, 'arrival restores input after the fade while the width ease continues');
    advance(150);

    cancelReceive('slide-old');
    const fadeOut = oldChip.get_transition('opacity');
    const shrink = oldBin.get_transition('width');
    assert(oldPanel.actor.dead && !oldChip.dead && oldBin.parent === rightBox &&
        !oldChip.reactive && !oldChip.can_focus && !main.panel.statusArea[receiveRole] &&
        oldBin.width === 164 && oldBin.clip_to_allocation && shrink.target === 0 && shrink.duration === 250 &&
        fadeOut.target === 0 && fadeOut.duration === 100 && fadeOut.mode === clutter.AnimationMode.LINEAR,
    'cancel releases the role and input immediately while the container shrinks and the chip fades');
    same(shrink.curve, standardCurve, 'departure uses the STANDARD curve');
    const newChip = startReceive('slide-new')._chip;
    assert(main.panel.statusArea[receiveRole] === newChip, 'a new receive takes the role during the old leave');
    advance(100);
    assert(oldChip.opacity === 0 && !oldChip.dead, 'the fade finishes while the container is still shrinking');
    advance(150);
    assert(oldChip.dead && oldBin.dead && oldBin.width === -1 && main.panel.statusArea[receiveRole] === newChip,
        'stock destroy of the old chip preserves the replacement role');
    shrink.onStopped(true);
    assert(main.panel.statusArea[receiveRole] === newChip, 'a repeated leave completion leaves the replacement alone');
    cancelReceive('slide-new');
    layoutManager.emit('monitors-changed');
    assert(newChip.dead && !main.panel.statusArea[receiveRole] && !timers.size,
        'a monitor change finishes an already-departing chip immediately');

    for (const phase of ['width', 'opacity']) {
        const id = `interrupt-arrival-${phase}`;
        const chip = startReceive(id)._chip;
        shellGlobal.stage.paint();
        if (phase === 'opacity')
            advance(250);
        (phase === 'width' ? chip.container : chip).remove_transition(phase);
        assert(chip.container.width === -1 && !chip.container.clip_to_allocation && chip.opacity === 255 &&
            chip.reactive && chip.can_focus && chip.track_hover && !timers.size,
        `interrupting the arrival ${phase} settles the chip and restores input`);
        cancelReceive(id);
        layoutManager.emit('monitors-changed');
    }

    for (const [destroyed, withReplacement] of [
        ['chip', true], ['container', true], ['chip', false], ['container', false],
    ]) {
        const id = `destroy-departing-${destroyed}-${withReplacement}`;
        const chip = startReceive(id)._chip;
        shellGlobal.stage.paint();
        advance(250);
        cancelReceive(id); // Leave interrupts the arrival fade.
        const {container} = chip;
        const leave = container.get_transition('width');
        assert(leave && !chip.reactive && !chip.can_focus && !chip.track_hover,
            'interrupting the fade with a leave keeps the chip insensitive');
        const replacementId = `${id}-replacement`;
        const replacement = withReplacement ? startReceive(replacementId)._chip : undefined;
        chip.remove_all_transitions();
        container.remove_all_transitions();
        const actor = destroyed === 'chip' ? chip : container;
        actor.connect('destroy', () => finishQuickShareChipLeaves());
        actor.destroy();
        leave.onStopped(true);
        assert(main.panel.statusArea[receiveRole] === replacement,
            `Shell destroying a departing ${destroyed} preserves the current status-area role`);
        if (withReplacement)
            cancelReceive(replacementId);
        layoutManager.emit('monitors-changed');
        assert(chip.dead && container.dead && !leavingChips.size && !timers.size && !main.panel.statusArea[receiveRole],
            `${destroyed} destruction during a leave clears the pending finalizer`);
    }

    {
        const id = 'destroy-departing-panel';
        const panel = startReceive(id);
        const {actor, _chip: chip} = panel;
        panel.show();
        shellGlobal.stage.paint();
        advance(250);
        cancelReceive(id);
        assert(!feature._receivePanel && actor.get_transition('opacity')?.target === 0,
            'explicit teardown releases the receive before its departure fade ends');
        actor.remove_all_transitions();
        actor.destroy();
        finishQuickSharePanelLeaves();
        finishQuickShareChipLeaves();
        advance(0);
        assert(actor.dead && chip.dead && !timers.size && !feature._receivePanel && !main.panel.statusArea[receiveRole],
            'Shell destroying a departing panel clears its finalizer without recovering the receive');
    }

    assert(feature._showSendPanel(selection), 'send panel opens with animations enabled');
    advance(50);
    await flush();
    const send = feature._sendPanel;
    const departing = send._chip;
    assert(isAnchoredPopupOpenHeld(send.actor) && !departing.container.get_transition('width'),
        'send also holds its chip before the popup paints');
    shellGlobal.stage.paint();
    assert(send.actor.get_opacity_override() === -1 && send.actor.get_transition('opacity') &&
        departing.container.get_transition('width') && departing.opacity === 0, 'send uses the shared arrival after the warm paint');
    advance(250);
    advance(100);
    send._closeButton.emit('clicked');
    feature._service.emit('changed');
    assert(feature._sendPanel === send && main.panel.statusArea[chipRole] === departing &&
        send.actor.get_transition('opacity')?.target === 0 && !send._spinner.playing,
    'Close animates the panel out and service changes during the animation leave the spinner stopped');
    send.show();
    send._endButton.emit('clicked');
    assert(!feature._sendPanel && !main.panel.statusArea[chipRole] &&
        departing.get_transition('opacity')?.target === 0, 'End Quick Share uses the shared chip departure');
    const arriving = startReceive('disable-arriving')._chip;
    shellGlobal.stage.paint();
    assert(!departing.dead && departing.container.get_transition('width') && arriving.container.get_transition('width'),
        'disable fixture has chips sliding in and out');
    settings.set_boolean('quick-share-enabled', false);
    feature.disable();
    settings.set_boolean('quick-share-enabled', true);
    assert(departing.dead && arriving.dead && !feature._receivePanel && !main.panel.statusArea[receiveRole] &&
        rightBox.children.length === 1 && !timers.size && !theme.signals.size &&
        !display.signals.size && !eventFilters.size, 'disable destroys both chips and releases actors, transitions and signals');
}
delete quickSettings._network;
feature.enable();
assert(quickSettings._indicators.signals.size > 0, 'enable watches for a late stock network indicator');
feature.disable();
assert(!quickSettings._indicators.signals.size, 'disable disconnects the pending indicator watch');
feature.enable();
quickSettings._network = networkIndicator;
quickSettings._indicators.emit('child-added', new Actor());
assert(wifiToggle._items.has(station), 'an unrelated indicator leaves the stock Wi-Fi filter alone');
quickSettings._indicators.emit('child-added', networkIndicator);
assert(!wifiToggle._items.has(station) && !quickSettings._indicators.signals.size,
    'a late stock network indicator gets the filter and releases the watch');
feature.disable();
assert(wifiToggle._items.has(station) && !wifiToggle.signals.size, 'disable restores the late stock Wi-Fi toggle');

{
    settings.set_boolean('notification-sounds-enabled', true);
    soundSettings.set_boolean('event-sounds', true);
    feature.enable();
    const service = feature._service;
    const sounds = (message, ...names) =>
        same(soundCalls.splice(0), names.map(name => [name, 'Swoop Share', null]), message);
    const found = 'quick-share-found', sent = 'quick-share-sent';
    const received = 'quick-share-received', failed = 'quick-share-failed';
    const endpointKeys = new Map([['one', 'same-endpoint'], ['one-new-path', 'same-endpoint'], ['one-later-path', 'same-endpoint']]);
    const list = (...ids) => {
        service.devices = ids.map(id => ({...device, id, path: nearbyPath(id), name: id, endpointKey: endpointKeys.get(id)}));
        service.emit('devices-changed');
    };
    const finishSend = (id, state = 'done', info = {}) => {
        service.emit('transfer', id, 'connecting', {});
        service.emit('transfer', id, state, info);
        service.emit('send-outcome', state, info.error ?? '');
    };
    const finishReceive = (id, state = 'done', info = {paths: ['/tmp/received.txt']}) => {
        service.emit('incoming', id, {...offer, trusted: true});
        service.emit('transfer', id, state, info);
    };
    const withdrawOffers = (...arrivals) => {
        for (const protocol of ['quick-share', 'localsend']) {
            for (const state of ['canceled', 'failed', 'timed-out']) {
                const id = `${main.sessionMode.currentMode}-${protocol}-${state}`;
                const count = postCount();
                service.emit('incoming', id, {...offer, protocol});
                assert(feature._transfers.has(id), 'unanswered offer is tracked');
                service.emit('transfer', id, state, {});
                assert(!feature._transfers.has(id) && postCount() === count,
                    `${protocol} ${state} before consent leaves no result`);
            }
        }
        sounds('an untrusted offer sounds once as its ask appears; its withdrawal is silent', ...arrivals);
    };
    withdrawOffers(...Array(6).fill(found));
    assert(!feature._receivePanel && !main.panel.statusArea[receiveRole],
        'the withdrawn offers leave no receive chip');
    list('one');
    sounds('updates outside the send panel are silent');
    assert(feature._showSendPanel(selection), 'sound fixture opens the send panel');
    advance(50);
    await flush();
    const panel = feature._sendPanel;
    sounds('the first listed device sounds', found);
    advance(1500);
    service.devices[0] = {...service.devices[0], name: 'Renamed'};
    service.emit('devices-changed');
    sounds('renaming a device is silent');
    list('one', 'two');
    sounds('a second listed device sounds', found);
    advance(1499);
    list('one', 'two', 'three');
    sounds('a new device inside 1.5 seconds is silent');
    advance(1);
    list('one', 'two', 'three', 'four');
    sounds('a new device at 1.5 seconds sounds', found);
    list('two', 'three', 'four');
    advance(4999);
    list('one-new-path', 'two', 'three', 'four');
    sounds('a device that reappears inside five seconds is silent even with a new object path');
    list('two', 'three', 'four');
    advance(5000);
    list('one-later-path', 'two', 'three', 'four');
    sounds('a device that reappears after five seconds sounds', found);
    panel.hide();
    advance(1500);
    list('one-later-path', 'two', 'three', 'four', 'five');
    sounds('a hidden send list is silent');
    panel.show();
    sounds('the newly visible device sounds', found);
    panel._deviceRows.get(nearbyPath('five')).emit('clicked');
    await flush();
    const sendId = panel._transferId;
    service.emit('transfer', sendId, 'connecting', {});
    panel._endButton.emit('clicked');
    same(service.calls.at(-2), ['cancelTransfer', sendId], 'End Quick Share requests cancellation before stopping discovery');
    sounds('ending a connecting send immediately plays the failure sound', failed);
    service.emit('transfer', sendId, 'canceled', {});
    service.emit('transfer', sendId, 'failed', {});
    sounds('the daemon outcome is silent for the ended send');

    const openPanel = async () => {
        assert(feature._showSendPanel(selection), 'opens the send panel for the End sound');
        advance(50);
        await flush();
        sounds('reopening with the same devices has no sound');
        return feature._sendPanel;
    };
    for (const state of ['waiting', 'transferring']) {
        const running = await openPanel();
        const id = `end-${state}`;
        service.sendWork = Promise.resolve(id);
        running._deviceRows.values().next().value.emit('clicked');
        await flush();
        service.emit('transfer', id, 'connecting', {});
        service.emit('transfer', id, state, {});
        assert(running._sendState === state, `panel reaches ${state} before End`);
        notificationSettings.set_boolean('show-banners', false);
        running._endButton.emit('clicked');
        sounds(`ending while ${state} plays feedback even with banners off`, failed);
        notificationSettings.set_boolean('show-banners', true);
        service.emit('transfer', id, 'failed', {});
        sounds(`late failure is silent after End while ${state}`);
    }
    (await openPanel())._endButton.emit('clicked');
    sounds('ending before choosing a device is silent');
    const completing = await openPanel();
    service.sendWork = Promise.resolve('done-button');
    completing._deviceRows.values().next().value.emit('clicked');
    await flush();
    finishSend('done-button');
    sounds('the finished send plays its success sound', sent);
    completing._doneButton.emit('clicked');
    sounds('Done is silent');

    finishSend('files');
    finishSend('text', 'done', {kind: 'text'});
    sounds('file and text send outcomes sound once each', sent, sent);
    finishReceive('receive');
    service.emit('transfer', 'receive', 'done', {});
    sounds('a trusted offer skips the ask silently and completion sounds once', received);
    finishSend('peer-declined', 'declined');
    finishSend('peer-canceled-send', 'failed', {error: 'peer-canceled'});
    finishReceive('peer-canceled-receive', 'canceled', {});
    finishSend('connect-failed', 'failed', {error: 'connect-failed'});
    finishReceive('timeout', 'timed-out', {});
    service.emit('transfer', 'timeout', 'failed', {});
    sounds('peer decline, peer cancellation, connection failure and timeout each sound once',
        failed, failed, failed, failed, failed);
    for (const protocol of ['quick-share', 'localsend']) {
        const id = `accepted-${protocol}`;
        service.emit('incoming', id, {...offer, protocol});
        feature._action(feature._transfers.get(id), 'accept');
        service.emit('transfer', id, 'canceled', {});
        assert(feature._transfers.get(id)?.notification?.body === '<Phone> canceled.',
            `${protocol} cancellation after acceptance posts a result`);
    }
    sounds('accepted Quick Share and LocalSend receives sound the ask, then the failure', found, failed, found, failed);
    finishSend('local-canceled-send', 'canceled', {error: 'local-canceled'});
    finishReceive('local-declined-receive', 'declined', {error: 'local-declined'});
    service.emit('incoming', 'decline-button', offer);
    feature._action(feature._transfers.get('decline-button'), 'decline');
    service.emit('transfer', 'decline-button', 'declined', {});
    service.emit('incoming', 'cancel-button', {...offer, trusted: true});
    feature._action(feature._transfers.get('cancel-button'), 'cancel');
    service.emit('transfer', 'cancel-button', 'canceled', {});
    sounds('explicit local decline and cancellation are silent in both directions after the ask', found);

    assert(feature._showSendPanel(selection), 'reopen send panel for sound rules');
    advance(50);
    await flush();
    for (const [key, target] of [['notification-sounds-enabled', settings], ['event-sounds', soundSettings]]) {
        target.set_boolean(key, false);
        advance(1500);
        list(key);
        finishSend(key);
        finishReceive(key + '-receive');
        finishSend(key + '-failure', 'failed');
        target.set_boolean(key, true);
        service.emit('transfer', key, 'done', {});
        sounds(`${key} silences every event and a muted outcome stays handled`);
    }
    notificationSettings.set_boolean('show-banners', false);
    advance(1500);
    list('dnd');
    finishSend('dnd-send');
    finishReceive('dnd-receive');
    service.emit('incoming', 'dnd-offer', offer);
    finishSend('dnd-failed', 'failed');
    sounds('Do Not Disturb allows discovery and sent only, not the incoming ask', found, sent);
    notificationSettings.set_boolean('show-banners', true);
    layoutManager.primaryMonitor.inFullscreen = true;
    finishReceive('fullscreen-receive');
    service.emit('incoming', 'fullscreen-offer', offer);
    finishSend('fullscreen-failed', 'failed');
    finishSend('fullscreen-sent');
    sounds('fullscreen silences the incoming ask, received and failed only', sent);
    layoutManager.primaryMonitor.inFullscreen = false;
    main.sessionMode.currentMode = 'unlock-dialog';
    advance(1500);
    list('locked');
    finishSend('locked-send');
    finishSend('locked-failed', 'failed');
    withdrawOffers();
    finishReceive('locked-receive');
    finishReceive('locked-receive-failed', 'failed');
    sounds('on unlock-dialog only receive outcomes can sound', received, failed);
    main.sessionMode.currentMode = 'gdm';
    finishReceive('greeter-receive');
    finishSend('greeter-send');
    sounds('Quick Share is silent on the greeter');
    main.sessionMode.currentMode = 'user';
    soundTheme = 'theme-without-quick-share';
    advance(1500);
    list('no-themed-found');
    finishSend('fallback-sent');
    finishReceive('fallback-received');
    finishReceive('fallback-failed', 'failed');
    sounds('a theme without the events omits found and uses the specified outcome fallbacks',
        'complete', 'complete', 'dialog-warning');
    const active = feature._sendPanel;
    active._deviceRows.values().next().value.emit('clicked');
    await flush();
    feature.disable();
    sounds('destroying a running send on disable is silent');
    soundTheme = 'andromeda-os';
}

{
    feature.enable();
    const {menu} = quickSettings;
    const sendText = feature._page.sendTextButton;
    const click = () => sendText.emit('clicked');
    const reply = value => clipboardReads.shift()(value);
    menu.open();
    feature._tileMenu.open();
    await flush();
    assert(!clipboardReads.length, 'opening the Swoop Share page leaves the clipboard unread');
    for (const value of ['', ' \t\n', null]) {
        const count = postCount();
        menu.open();
        click();
        assert(menu.closed, 'clicking Send copied text closes Quick Settings before the clipboard reply');
        reply(value);
        const [, notice] = notificationEvents.at(-1);
        assert(postCount() === count + 1 && notice.title === 'Nothing to send' &&
            notice.body === 'Copy some text first, then try again.' && !notice.useBodyMarkup &&
            !feature._sendSource && !feature._sendPanel, 'an empty clipboard posts the Swoop Share notice');
    }
    feature._phones.update([pairedPhone]);
    feature._service.devices = [device, localSendDevice];
    const count = postCount();
    click(); click();
    assert(clipboardReads.length === 2, 'each click requests one clipboard read');
    const stale = clipboardReads.shift();
    reply(copiedText);
    stale(null);
    advance(50);
    await flush();
    const panel = feature._sendPanel;
    same([...panel._deviceRows.keys()], [device.path, localSendDevice.path], 'text lists Quick Share and LocalSend but no linked phone');
    const summary = panel._content.get_first_child().get_child_at_index(1).get_last_child();
    same(summary.get_children().map(label => label.text), ['Copied text', ' · 12 B'], 'the panel header keeps copied content private');
    assert(postCount() === count && panel._tile.gicon.to_string() === 'insert-text-symbolic' &&
        !feature._stopSendThumbnail, 'the older reply is ignored and the text panel uses a glyph without a thumbnail');
    panel._deviceRows.get(localSendDevice.path).emit('clicked');
    await flush();
    const service = feature._service;
    same(service.calls.find(([method]) => method === 'sendText'), ['sendText', localSendDevice.id, copiedText, false],
        'picking a LocalSend device sends the original text');
    panel.hide(false);
    service.emit('transfer', 'outgoing-id', 'done', {});
    service.emit('send-outcome', 'done', '');
    assert(settings.get_strv('tips-used').includes('swoop-share') &&
        notificationEvents.at(-1)[1].title === 'Sent to <iPhone>' && !feature._sendPanel,
        'hidden text sends use the normal success notification and usage tracking');
    same(soundCalls.splice(0).map(([event]) => event), ['quick-share-found', 'quick-share-sent'],
        'text sends use the normal discovery and success sounds');

    click();
    feature.disable();
    feature.enable();
    const posts = postCount();
    reply('https://example.org');
    advance(50);
    assert(postCount() === posts && !feature._sendSource && !feature._sendPanel, 'a reply from before disable is ignored after re-enable');
    feature.disable();
}

for (const [payload, outcome] of [[textSelection, 'early'], [textSelection, 'late'], [selection, 'late'], [textSelection, 'text-too-long']]) {
    const f = serviceFixture({enable: false});
    const RealServiceFeature = loadFeature(class { constructor() { return f.service; } });
    const sender = new RealServiceFeature({path: root.get_path(), getSettings: () => settings});
    f.objects = {[device.path]: nearbyProperties(device.id, device.name)};
    sender.enable();
    assert(sender._showSendPanel(payload), 'open a panel using the real service send queue');
    advance(50);
    await flush();
    const panel = sender._sendPanel;
    f.deferSend = true;
    panel._deviceRows.get(device.path).emit('clicked');
    await flush();
    const method = 'text' in payload ? 'SendText' : 'PrepareFiles';
    assert(f.calls.some(call => call.method === method) && panel._sendState === 'connecting' && !panel._transferId,
        'End can run while the D-Bus send call is pending');
    soundCalls.length = 0;
    if (outcome === 'text-too-long') {
        panel.hide(false);
        f.replySend(Gio.DBusError.new_for_dbus_error('org.freedesktop.DBus.Error.InvalidArgs', 'text-too-long'));
        await flush();
        assert(notificationEvents.at(-1)[1].title === 'This text is too long to send' && !f.logs.length,
            'LocalSend text rejected before a transfer id uses the same failure message in the notification');
    } else {
        const transfer = (id, state) => f.share.emit('g-signal', f.share.target, 'TransferChanged',
            new GLib.Variant('(ssa{sv})', [id, state, {}]));
        transfer('outgoing-id', 'connecting');
        panel._endButton.emit('clicked');
        same(soundCalls.splice(0).map(([event]) => event), ['quick-share-failed'], 'End while connecting sounds before the method replies');
        assert(!f.calls.some(call => call.method === 'CancelTransfer'), 'a send without an id cannot be canceled yet');
        if (outcome === 'early') {
            transfer('outgoing-id', 'failed');
            transfer('another-send', 'connecting');
            transfer('another-send', 'failed');
            assert(!soundCalls.length, 'terminal signals without a known send record are silent');
        }
        f.replySend();
        await flush();
        assert(!soundCalls.length, 'the reply keeps the ended send and unrelated terminal signals silent');
        same(f.calls.filter(call => call.method === 'CancelTransfer').map(call => call.parameters.deep_unpack()),
            outcome === 'early' ? [] : [['outgoing-id']], 'End cancels a pending send once unless the daemon already finished it');
        assert(!f.calls.some(call => call.method === 'StartTransfer'), 'ending a pending send never starts or confirms it again');
        transfer('outgoing-id', 'canceled');
        transfer('outgoing-id', 'failed');
        assert(!soundCalls.length, 'terminal signals for the ended id stay silent after the reply');
    }
    sender.disable();
    await flush();
}

async function checkSendOutcome(payload, teardown, replyTiming, outcome, extra = null) {
    const f = serviceFixture({enable: false});
    const used = [];
    const RealServiceFeature = loadFeature(class { constructor() { return f.service; } }, (settings, id) => {
        used.push(id);
        markUsed(settings, id);
    });
    const sender = new RealServiceFeature({path: root.get_path(), getSettings: () => f.settings});
    const method = 'text' in payload ? 'SendText' : 'PrepareFiles';
    const context = `${method} ${teardown ?? 'without teardown'}, ${replyTiming} id, ${outcome}${extra ? `, ${extra}` : ''}`;
    const pending = replyTiming !== 'known';
    const id = 'outgoing-id';
    const usage = outcome === 'done' ? ['swoop-share'] : [];
    const transfer = (state, transferId = id) => f.share.emit('g-signal', f.share.target, 'TransferChanged',
        new GLib.Variant('(ssa{sv})', [transferId, state, {}]));
    const finish = () => {
        transfer(outcome);
        same(f.settings.get_strv('tips-used'), usage, `${context} records usage at the terminal signal`);
    };
    const sounds = () => soundCalls.splice(0).map(([event]) => event);
    f.settings.set_boolean('notification-sounds-enabled', true);
    f.objects = {[device.path]: nearbyProperties(device.id, device.name)};
    f.deferSend = pending;
    sender.enable();
    assert(sender._showSendPanel(payload), `${context} opens a send panel`);
    advance(50);
    await flush();
    const panel = sender._sendPanel;
    panel._deviceRows.get(device.path).emit('clicked');
    await flush();
    assert(f.calls.some(call => call.method === method) && (pending ? !panel._transferId : panel._transferId === id),
        `${context} starts with the expected reply state`);
    if (!pending)
        transfer('waiting');
    soundCalls.length = 0;

    if (teardown === 'lock') {
        lock(true);
        lock(false);
    } else if (teardown === 'actor') {
        panel.actor.destroy();
    } else if (teardown === 'end') {
        panel._endButton.emit('clicked');
    }
    if (teardown)
        assert(!sender._sendPanel && panel._closed, `${context} closes the send panel`);
    same(sounds(), teardown === 'end' ? ['quick-share-failed'] : [], `${context} immediate sounds`);

    if (replyTiming === 'after-outcome') {
        if (extra !== 'no-connecting')
            transfer('connecting');
        finish();
        assert(!soundCalls.length, `${context} holds the sound until the send reply`);
    }
    if (extra === 'cache-flood') {
        for (let i = 0; i < 40; i++)
            transfer('transferring', `unrelated-${i}`);
    }
    if (extra === 'disable-in-gap')
        sender.disable();
    if (pending) {
        f.replySend();
        await flush();
    }
    if (extra === 'cache-flood') {
        assert(panel._message.text === `Sent to ${device.name}` && panel._doneButton.visible && !panel._endButton.visible,
            'the text send shows Sent even after 40 unrelated transfer updates');
        assert(f.service._transferStates.size === 32, 'the cache cap resumes once the send has an id');
    }
    if (extra === 'cancel-accepted') {
        await flush();
        same(f.calls.filter(call => call.method === 'CancelTransfer').map(call => call.parameters.deep_unpack()),
            [[id]], `${context} cancels the known id once`);
        assert(f.service._sends.size === 0, `${context} drops the send record when the daemon accepts cancellation`);
    }
    if (replyTiming !== 'after-outcome')
        finish();
    same(sounds(), teardown || extra === 'disable-in-gap' ? [] : [outcome === 'done' ? 'quick-share-sent' : 'quick-share-failed'],
        `${context} terminal sounds`);
    same(used, usage, `${context} records usage once on success`);
    assert(f.service._sends.size === 0, `${context} leaves no send record`);
    sender.disable();
    await flush();
    if (replyTiming === 'after-outcome')
        assert(!f.calls.some(call => call.method === 'CancelTransfer'), `${context} never cancels a transfer that already finished`);
}

for (const payload of [selection, textSelection]) {
    for (const teardown of ['lock', 'actor', 'end', null]) {
        for (const replyTiming of ['known', 'pending', 'after-outcome']) {
            await checkSendOutcome(payload, teardown, replyTiming, 'failed');
            await checkSendOutcome(payload, teardown, replyTiming, 'done');
        }
        await checkSendOutcome(payload, teardown, 'after-outcome', 'done', 'disable-in-gap');
        await checkSendOutcome(payload, teardown, 'after-outcome', 'done', 'no-connecting');
        await checkSendOutcome(payload, teardown, 'after-outcome', 'failed', 'no-connecting');
    }
    await checkSendOutcome(payload, 'end', 'known', 'done', 'cancel-accepted');
}
await checkSendOutcome(textSelection, null, 'after-outcome', 'done', 'cache-flood');

assert(!/timeout_add|idle_add|source_remove|CANCEL_RETRY|cancelAttempts/.test(read('lib/quickShareService.js')),
    'the service owns no GLib source: a cancel is asked once and never retried');

// GJS reports unhandled rejections at shutdown. Make those warnings fail the test.
GLib.log_set_fatal_mask('Gjs', GLib.LogLevelFlags.LEVEL_WARNING);
for (const ownerLeft of [false, true]) {
    const scenario = ownerLeft ? 'owner left after disable' : 'transfer finished after disable';
    const owner = ':1.59', id = 'outgoing-id';
    const unknownId = Gio.DBusError.new_for_dbus_error('org.freedesktop.DBus.Error.UnknownObject', 'unknown transfer');
    const noOwner = Gio.DBusError.new_for_dbus_error('org.freedesktop.DBus.Error.NameHasNoOwner', 'Connect owner left');
    let retiredId = null;
    const f = serviceFixture({enable: false, glib: fakeGLib, callError(call) {
        if (call.stale)
            return noOwner;
        if (call.method === 'CancelTransfer' && call.parameters.deep_unpack()[0] === retiredId)
            return unknownId;
        return null;
    }});
    const used = [];
    const RealServiceFeature = loadFeature(class { constructor() { return f.service; } }, (_settings, tip) => used.push(tip));
    const sender = new RealServiceFeature({path: root.get_path(), getSettings: () => f.settings});
    f.settings.set_boolean('notification-sounds-enabled', true);
    f.objects = {[device.path]: nearbyProperties(device.id, device.name)};
    f.deferSend = true;
    sender.enable();
    f.appear(owner);
    await flush();
    assert(sender._showSendPanel(textSelection), `${scenario}: open a text send`);
    advance(50);
    await flush();
    sender._sendPanel._deviceRows.get(device.path).emit('clicked');
    await flush();
    const sent = f.calls.find(call => call.method === 'SendText');
    const [send] = f.service._sends;
    assert(sent && send?.id === null, `${scenario}: disable with SendText waiting for its id`);
    assert(sent.proxy === f.share && sent.proxy.target === owner, `${scenario}: SendText addresses the original owner`);

    soundCalls.length = 0;
    const callsBeforeDisable = f.calls.length;
    const busCallsBeforeDisable = f.busCalls;
    sender.disable();
    assert(!f.watches.size && !sent.proxy.signals.size, `${scenario}: disable stops listening to Connect`);
    if (ownerLeft) {
        f.vanish();
        f.appear(':1.60');
    } else {
        retiredId = id;
        sent.proxy.emit('g-signal', owner, 'TransferChanged', new GLib.Variant('(ssa{sv})', [id, 'done', {}]));
    }
    await flush();
    assert(f.calls.length === callsBeforeDisable, `${scenario}: cleanup waits for the SendText reply`);
    f.replySend();
    await flush();

    const cleanup = f.calls.slice(callsBeforeDisable);
    same(cleanup.map(call => call.method), ['CancelTransfer', 'StopDiscovery'], `${scenario}: cleanup calls each method once`);
    const [cancel, stop] = cleanup;
    same(cancel.parameters.deep_unpack(), [id], `${scenario}: cleanup cancels the id from the late reply`);
    assert(f.busCalls === busCallsBeforeDisable &&
        cleanup.every(call => call.flags === Gio.DBusCallFlags.NO_AUTO_START && call.proxy === sent.proxy &&
            call.proxy.target === owner && call.stale === ownerLeft),
    `${scenario}: cleanup only addresses the original owner without auto-start`);
    assert(cancel.error === (ownerLeft ? noOwner : unknownId) && stop.error === (ownerLeft ? noOwner : undefined) && send.over,
        `${scenario}: cleanup handles the expected D-Bus errors`);
    assert(!soundCalls.length && !used.length && !f.logs.length, `${scenario}: no sound, usage or console output after disable`);
    assert(!f.service._sends.size && !timers.size && sent.token.is_cancelled() && f.tokens.every(token => token.is_cancelled()),
        `${scenario}: no send record, GLib source or active cancellable remains`);
}

// One CancelTransfer per send record, shared by every request. Its reply ends the record, accepted or rejected.
for (const outcome of ['accepted', 'rejected', 'terminal-first', 'disabled', 'owner-lost']) {
    const f = serviceFixture({enable: false, glib: fakeGLib});
    const RealServiceFeature = loadFeature(class { constructor() { return f.service; } });
    const sender = new RealServiceFeature({path: root.get_path(), getSettings: () => f.settings});
    f.settings.set_boolean('notification-sounds-enabled', true);
    f.objects = {[device.path]: nearbyProperties(device.id, device.name)};
    sender.enable();
    assert(sender._showSendPanel(textSelection), 'open a text send to test cancellation');
    advance(50);
    await flush();
    const panel = sender._sendPanel;
    panel._deviceRows.get(device.path).emit('clicked');
    await flush();
    const [send] = f.service._sends;
    const id = panel._transferId;
    assert(id === 'outgoing-id' && send.id === id, 'the panel knows the transfer id before End');
    const cancelCalls = () => f.calls.filter(call => call.method === 'CancelTransfer').map(call => call.parameters.deep_unpack());
    const oldShare = f.share;
    const transfer = state => oldShare.emit('g-signal', oldShare.target, 'TransferChanged',
        new GLib.Variant('(ssa{sv})', [id, state, {}]));
    soundCalls.length = 0;
    f.deferCancel = true;
    f.cancelFailures = outcome === 'rejected' ? 1 : 0;
    const sources = timers.size;
    panel._endButton.emit('clicked');
    assert(send.canceling && f.service.cancelTransfer(id) === send.canceling, `${outcome}: requests share the one cancellation`);
    same(soundCalls.splice(0).map(([event]) => event), ['quick-share-failed'], 'End plays its sound once');
    same(cancelCalls(), [[id]], 'End asks for cancellation at once');
    assert(f.service._sends.has(send), 'the record waits for the cancel reply');
    if (outcome === 'terminal-first')
        transfer('canceled');
    if (outcome === 'disabled')
        sender.disable();
    if (outcome === 'owner-lost')
        f.vanish();
    assert(!f.service._sends.size === ['terminal-first', 'disabled', 'owner-lost'].includes(outcome),
        `${outcome}: a terminal state, disable or the owner leaving drops the record before the reply`);
    f.replyCancel();
    f.deferCancel = false;
    await flush();
    assert(send.over && !f.service._sends.size, `${outcome}: the cancel reply ends the send record`);
    if (outcome === 'owner-lost') {
        f.appear(':1.restarted');
        await flush();
    }
    // A rejected cancel can leave the transfer running in Connect: the Shell stays silent and asks nothing more.
    transfer('transferring');
    transfer(outcome === 'rejected' ? 'done' : 'canceled');
    advance(5000);
    await flush();
    same(cancelCalls(), [[id]], `${outcome}: later signs of life from the transfer ask nothing more`);
    assert(!f.calls.some(call => call.stale), `${outcome}: nothing is sent to an owner that left`);
    assert(!soundCalls.length, `${outcome}: the ended send stays silent`);
    assert(timers.size <= sources, `${outcome}: cancellation adds no GLib source`);
    sender.disable();
    await flush();
}

// A close during StartTransfer asks its cancel at once; settling the start and disable ask nothing more.
for (const [failures, startError] of [[0, null], [1, null], [1, new Error('confirmation timed out')]]) {
    const f = nearbyServiceFixture({glib: fakeGLib});
    await f.service.startDiscovery();
    f.deferStart = true;
    f.cancelFailures = failures;
    const sent = f.service.sendFiles('nearby-id', selection.paths);
    await flush();
    const closed = f.service.stopDiscovery(true);
    await flush();
    const cancelCalls = () => f.calls.filter(call => call.method === 'CancelTransfer').map(call => call.parameters.deep_unpack());
    same(cancelCalls(), [['outgoing-id']], 'the close cancels while StartTransfer is pending');
    assert(!f.service._sends.size && !timers.size, 'the answered cancel leaves no record and no source');
    const disabled = f.service.disable();
    await flush();
    f.replyStart(startError);
    assert(await sent === null, 'the pending send returns no id after disable');
    await closed;
    await disabled;
    same(cancelCalls(), [['outgoing-id']], 'neither the settled StartTransfer nor disable cancels a second time');
    assert(!timers.size, 'disable leaves no source');
}

// A send belongs to the Connect process that made it (review 11.2).
for (const ended of [false, true]) {
    const f = serviceFixture({enable: false, glib: fakeGLib});
    const RealServiceFeature = loadFeature(class { constructor() { return f.service; } });
    const sender = new RealServiceFeature({path: root.get_path(), getSettings: () => f.settings});
    f.settings.set_boolean('notification-sounds-enabled', true);
    f.objects = {[device.path]: nearbyProperties(device.id, device.name)};
    sender.enable();
    assert(sender._showSendPanel(selection), 'open a file send before Connect exits');
    advance(50);
    await flush();
    const panel = sender._sendPanel;
    panel._deviceRows.get(device.path).emit('clicked');
    await flush();
    const oldShare = f.share;
    oldShare.emit('g-signal', oldShare.target, 'TransferChanged', new GLib.Variant('(ssa{sv})', ['outgoing-id', 'transferring', {}]));
    const [send] = f.service._sends;
    const cancels = () => f.calls.filter(call => call.method === 'CancelTransfer').length;
    if (ended) {
        f.cancelFailures = 1;
        panel._endButton.emit('clicked');
        await flush();
    }
    soundCalls.length = 0;
    f.vanish();
    await flush();
    assert(!f.service._sends.size && await f.service._cancelSend(send) === false, 'the owner leaving drops its send records');
    assert(ended || panel._sendState === 'failed', 'an open panel shows the lost send as failed');
    f.appear(':1.restarted');
    await flush();
    advance(5000);
    await flush();
    assert(cancels() === (ended ? 1 : 0) && !f.calls.some(call => call.stale),
        'no call goes to the owner that left, and the new owner is not asked about the old id');
    assert(!soundCalls.length && !f.service._sends.size, 'a send lost with its owner makes no outcome sound');
    sender.disable();
    await flush();
    assert(!timers.size, 'owner loss leaves no source behind');
}

{
    const f = serviceFixture({enable: false});
    const RealServiceFeature = loadFeature(class { constructor() { return f.service; } });
    const sender = new RealServiceFeature({path: root.get_path(), getSettings: () => f.settings});
    f.settings.set_boolean('notification-sounds-enabled', true);
    f.objects = {[device.path]: nearbyProperties(device.id, device.name)};
    f.deferStart = true;
    sender.enable();
    assert(sender._showSendPanel(selection), 'open a file send panel for pending confirmation');
    advance(50);
    await flush();
    const panel = sender._sendPanel;
    panel._deviceRows.get(device.path).emit('clicked');
    await flush();
    assert(f.calls.some(call => call.method === 'StartTransfer') && panel._transferId === 'outgoing-id' && panel._endButton.visible,
        'the panel knows the file transfer id while StartTransfer is pending');
    soundCalls.length = 0;
    f.share.emit('g-signal', f.share.target, 'TransferChanged',
        new GLib.Variant('(ssa{sv})', ['outgoing-id', 'failed', {}]));
    assert(panel._sendState === 'failed' && panel._doneButton.visible && panel._doneButton.label === 'Done' && !panel._endButton.visible,
        'a failure during StartTransfer shows Done and hides End');
    same(soundCalls.splice(0).map(([event]) => event), ['quick-share-failed'], 'the pending file send sounds once on failure');
    panel._doneButton.emit('clicked');
    f.replyStart(new Error('confirmation failed'));
    await flush();
    assert(panel.actor.dead && !sender._sendPanel && !soundCalls.length && !f.service._sends.size &&
        !f.calls.some(call => call.method === 'CancelTransfer'), 'Done and the late confirmation reply leave the failed send silent');
    sender.disable();
    await flush();
}

for (const [payload, phase, failBeforeReply = false, chipPart = null] of [
    [selection, 'discovering'], [selection, 'PrepareFiles'], [selection, 'PrepareFiles', true],
    [selection, 'StartTransfer'], [selection, 'transferring'],
    [textSelection, 'SendText'], [textSelection, 'SendText', true], [textSelection, 'transferring'],
    [selection, 'transferring', false, 'chip'], [selection, 'transferring', false, 'container'],
    [selection, 'PrepareFiles', false, 'chip'], [selection, 'PrepareFiles', true, 'chip'],
    [textSelection, 'SendText', false, 'chip'], [textSelection, 'SendText', true, 'chip'],
]) {
    const f = serviceFixture({enable: false});
    const RealServiceFeature = loadFeature(class { constructor() { return f.service; } });
    const sender = new RealServiceFeature({path: root.get_path(), getSettings: () => f.settings});
    f.settings.set_boolean('notification-sounds-enabled', true);
    const discovering = phase === 'discovering';
    const transferring = phase === 'transferring';
    const method = 'text' in payload ? 'SendText' : 'PrepareFiles';
    const pendingReply = phase === method;
    const pendingStart = phase === 'StartTransfer';
    f.deferSend = pendingReply;
    f.deferStart = pendingStart;
    const image = '/tmp/teardown-send.jpg';
    const metadata = {valid: true, path: '/tmp/thumbnails/teardown-send.png'};
    if (discovering)
        thumbnailFiles.set(image, metadata);
    else
        f.objects = {[device.path]: nearbyProperties(device.id, device.name)};
    sender.enable();
    assert(sender._showSendPanel(discovering ? {paths: [image], size: 100} : payload), 'open a send panel for actor teardown');
    advance(50);
    await flush();
    const panel = sender._sendPanel;
    const transfer = (state, info = {}) => f.share.emit('g-signal', f.share.target, 'TransferChanged',
        new GLib.Variant('(ssa{sv})', ['outgoing-id', state, info]));
    if (discovering) {
        assert(panel._spinner.playing && timers.has(panel._hintSource), 'discovery has a spinner and a pending hint');
    } else {
        panel._deviceRows.get(device.path).emit('clicked');
        await flush();
        if (transferring) {
            transfer('transferring', {done: new GLib.Variant('t', 3), total: new GLib.Variant('t', 10)});
            assert(panel._sendState === phase && timers.has(panel._estimateSource), `${method} has a pending estimate`);
        } else {
            assert(f.calls.some(call => call.method === phase) && panel._sendState === 'connecting' &&
                (pendingStart ? panel._transferId === 'outgoing-id' : !panel._transferId),
                `${phase} is pending when the actor is destroyed`);
            transfer('connecting');
        }
    }

    const {_sendState: sendState, _transferId: transferId} = panel;
    const posts = postCount();
    soundCalls.length = 0;
    const {_chip: chip, _chipLabel: chipLabel, _chipWidthLabel: widthLabel} = panel;
    if (chipPart) {
        const discovery = f.service._discovery;
        (chipPart === 'chip' ? chip : chip.container).destroy();
        const idle = panel._chipDestroySource;
        assert(chip.dead && !panel._chip && !panel._chipLabel && !panel._chipWidthLabel &&
            !panel.isOpen && panel._closed && !sender._sendPanel && discovery.silent &&
            !panel.actor.dead && !eventFilters.size && timers.has(idle) && timers.size === 1,
            `${method} ${phase} releases the send synchronously when its ${chipPart} is destroyed`);
        chip.contains = () => { throw new Error('the filter touched a destroyed chip'); };
        Object.freeze(chipLabel);
        Object.freeze(widthLabel);
        panel.show();
        press(quickSettings.container);
        transfer('transferring', {done: new GLib.Variant('t', 5)});
        if (pendingReply) {
            assert(!f.calls.some(call => call.method === 'CancelTransfer'), `${method} cannot cancel before it knows the id`);
            if (failBeforeReply)
                transfer('failed');
            f.replySend();
            await flush();
            same(f.calls.filter(call => call.method === 'CancelTransfer').map(call => call.parameters.deep_unpack()),
                failBeforeReply ? [] : [['outgoing-id']], `${method} handles the late id before the idle`);
            assert(!f.calls.some(call => call.method === 'StartTransfer'), `${method} never starts after the chip is gone`);
        }
        if (!failBeforeReply)
            transfer('failed');
        assert(!panel.actor.dead && !panel.actor.visible && !panel.isOpen && timers.has(idle) &&
            !soundCalls.length && postCount() === posts, `${method} ${phase} stays closed and silent before the idle`);
        const animations = animationSettings.enable_animations;
        animationSettings.enable_animations = true;
        if (chipPart === 'container')
            panel.destroy();
        else
            advance(0);
        animationSettings.enable_animations = animations;
        assert(panel.actor.dead && !panel._chipDestroySource && !timers.has(idle),
            `${chipPart} teardown destroys the actor without animation and leaves no idle`);
    } else {
        panel.actor.destroy();
    }
    assert(panel._closed && !sender._sendPanel && chip.dead && !main.panel.statusArea[chipRole] &&
        !eventFilters.size && !timers.size && !panel._spinner.playing, `${method} ${phase} releases the send UI`);
    assert(![...sender._phones.signals.values()].some(signal => signal.owner === panel.actor), 'send releases its phone subscription');
    Object.freeze(panel._message);
    panel._render();
    if (discovering) {
        const priorTextures = textures.length;
        metadata.query();
        thumbnailFiles.delete(image);
        assert(!sender._stopSendThumbnail && textures.length === priorTextures, 'send teardown discards a late thumbnail');
        Object.freeze(panel._info);
        panel._syncService();
        panel._renderDevices();
    } else {
        // A cached state or a late signal must never render into the destroyed panel.
        transfer('transferring');
    }
    if (pendingReply && !chipPart) {
        assert(!f.calls.some(call => call.method === 'CancelTransfer'), `${method} cannot cancel before the reply supplies the id`);
        if (failBeforeReply)
            transfer('failed');
        f.replySend();
    }
    if (pendingStart)
        f.replyStart();
    await flush();
    if (!discovering && !failBeforeReply)
        transfer('failed');
    assert(panel._sendState === sendState && panel._transferId === transferId, `${method} ${phase} ignores late transfer updates`);
    panel.destroy();
    await flush();
    const methods = f.calls.map(call => call.method);
    const sendMethods = discovering ? [] : [method];
    if (pendingStart || transferring && method === 'PrepareFiles')
        sendMethods.push('StartTransfer');
    same(methods.filter(name => ['SendText', 'PrepareFiles', 'StartTransfer'].includes(name)), sendMethods,
        `${method} ${phase} sends only the expected D-Bus calls`);
    same(f.calls.filter(call => call.method === 'CancelTransfer').map(call => call.parameters.deep_unpack()),
        discovering || failBeforeReply ? [] : [['outgoing-id']], `${method} ${phase} cancels once unless the transfer already failed`);
    assert(methods.filter(name => name === 'StopDiscovery').length === 1 && !timers.size &&
        postCount() === posts, `${method} ${phase} stops discovery once and posts no notification`);
    same(soundCalls.map(([event]) => event), [],
        failBeforeReply ? `${method} failure before the reply stays silent` : `${method} ${phase} stays silent after actor teardown`);
    sender.disable();
    await flush();
}

{
    const snapshots = [];
    const collect = (source, items, actions) => {
        same(source, 'swoop-share', 'received downloads have one Stash source');
        snapshots.push({items, actions});
    };
    setToteDownloadSink(collect);
    try {
        feature.enable();
        const service = feature._service;
        const offer = {kind: 'files', deviceName: 'Pixel 9', files: [{name: 'Plan.pdf', size: 5000}], totalSize: 5000};
        const single = {id: 'single', name: 'Plan.pdf', received: 0, total: 5000, state: 'active',
            canCancel: true, origin: 'From Pixel 9', mime: 'application/pdf'};
        service.emit('incoming', 'single', offer);
        assert(!snapshots.length, 'unaccepted offers do not enter Stash');
        feature._action(feature._transfers.get('single'), 'accept');
        same(snapshots.at(-1).items, [single], 'accepting a file publishes its initial Stash row');
        service.emit('transfer', 'single', 'transferring', {done: 2000});
        single.received = 2000;
        same(snapshots.at(-1).items, [single], 'progress republishes the snapshot with updated byte counts');

        setToteDownloadSink(null);
        const beforeUnlock = snapshots.length;
        service.emit('transfer', 'single', 'transferring', {done: 3000});
        same(snapshots.length, beforeUnlock, 'progress has no Stash sink while locked');
        single.received = 3000;
        setToteDownloadSink(collect);
        same(snapshots.slice(beforeUnlock).map(({items}) => items), [[single]],
            'the replacement Stash sink immediately receives the current transfer');
        assert(typeof snapshots.at(-1).actions === 'function', 'the replay includes the download action handler');

        service.emit('incoming', 'multiple', {...offer, trusted: true, files: [...offer.files, ...offer.files], totalSize: 10000});
        const multiple = {...single, id: 'multiple', name: '2 files', received: 0, total: 10000, mime: ''};
        same(snapshots.at(-1).items, [single, multiple], 'trusted receives and multiple-file labels appear alongside existing transfers');
        const {actions} = snapshots.at(-1);
        actions('single', 'pause');
        assert(!feature._transfers.get('single').userCanceled, 'Stash can only cancel a Swoop Share receive');
        actions('single', 'cancel');
        actions('single', 'cancel');
        assert(feature._transfers.get('single').userCanceled, 'cancel from Stash marks the receive as user-canceled');
        same(service.calls.filter(call => call[0] === 'cancelTransfer'), [['cancelTransfer', 'single']],
            'cancel from Stash calls the shared action once');
        service.emit('transfer', 'single', 'canceled', {});
        same(snapshots.at(-1).items, [multiple], 'cancellation removes only the canceled transfer');
        assert(!feature._transfers.get('single')?.result, 'local cancellation from Stash stays silent');
        service.emit('transfer', 'multiple', 'done', {paths: []});
        same(snapshots.at(-1).items, [], 'completion removes the transfer from the snapshot');

        const before = snapshots.length;
        service.emit('transfer', 'send', 'transferring', {done: 100, total: 1000});
        for (const kind of ['text', 'link'])
            service.emit('incoming', kind, {kind, trusted: true, deviceName: 'Pixel 9', text: 'https://example.com'});
        same(snapshots.length, before, 'outgoing, text and link transfers leave Stash alone');
        for (const state of ['failed', 'timed-out']) {
            service.emit('incoming', state, {...offer, trusted: true});
            service.emit('transfer', state, state, {});
            same(snapshots.at(-1).items, [], `${state} removes the receive from Stash`);
        }
        service.emit('incoming', 'disable', {...offer, trusted: true});
        feature.disable();
        same(snapshots.at(-1).items, [], 'disabling Quick Share clears the Stash source');
        const afterDisable = snapshots.length;
        setToteDownloadSink(null);
        setToteDownloadSink(collect);
        same(snapshots.length, afterDisable, 'disabling Quick Share unregisters its snapshot replay');
        await flush();
    } finally {
        feature.disable();
        setToteDownloadSink(null);
    }
}

for (const disable of [false, true]) {
    feature.enable();
    const service = feature._service;
    const id = 'receive-at-teardown';
    service.emit('incoming', id, {...offer, trusted: true});
    const receive = feature._receivePanel;
    const chip = receive._chip;
    const teardown = disable ? 'disable' : '_endReceive';
    receive.actor.connect_after('destroy', () => {
        assert(!feature._receivePanel, `${teardown} drops the panel before destroying its actor`);
        assert(feature._enabled === !disable, `${teardown} has the expected enabled state during destruction`);
        if (disable)
            feature._queueReceive(true);
    });
    if (disable)
        feature.disable();
    else
        feature._endReceive(false);
    assert(receive.actor.dead && chip.dead && !feature._receiveSyncSource && !feature._restoreReceive && !timers.size,
        `${teardown} destroys the receive UI without queuing recovery`);
    advance(0);
    assert(!feature._receivePanel && !main.panel.statusArea[receiveRole], `${teardown} leaves no replacement receive UI`);
    feature.disable();
}

{
    const {service, calls, watches, appear, vanish} = serviceFixture({enable: false});
    // Shell adds connectObject to GObject. Use the host signal double so handler errors propagate.
    const signals = new Signals();
    for (const method of ['connectObject', 'disconnectObject', 'emit'])
        service[method] = signals[method].bind(signals);
    const Feature = loadFeature(function () { return service; });
    const feature = new Feature({path: root.get_path(), getSettings: () => settings});
    feature.enable();
    appear();
    await flush();
    assert(service.attached, 'the watcher attaches while Quick Settings is live');
    const animations = animationSettings.enable_animations;
    animationSettings.enable_animations = false;
    const anchorHandlers = (box = rightBox) => [...box.signals.values()].filter(signal => signal.owner === feature);
    for (const hadPanel of [false, true]) {
        const id = 'offer-while-detached';
        if (hadPanel)
            service.emit('incoming', 'before-detach', {...offer, trusted: true});
        const oldPanel = feature._receivePanel;
        rightBox.remove_child(quickSettings.container);
        delete main.panel.statusArea.quickSettings;
        service.emit('incoming', id, offer);
        oldPanel?.actor.destroy();
        assert(!feature._receivePanel && !main.panel.statusArea[receiveRole], 'a detached anchor keeps the offer queued');
        const unrelated = new Actor();
        rightBox.add_child(unrelated);
        advance(0);
        assert(!feature._receivePanel && !timers.size, 'a different status item leaves the offer waiting without an idle');
        unrelated.destroy();
        rightBox.add_child(quickSettings.container);
        main.panel.statusArea.quickSettings = quickSettings;
        advance(0);
        const panel = feature._receivePanel;
        assert(panel?._unfocused && panel._blocks.get(id).buttons.has('accept') && panel._blocks.get(id).buttons.has('decline'),
            'reattaching Quick Settings shows Accept and Decline before the offer times out');
        assert(!anchorHandlers().length, 'receive stops watching the right box after Quick Settings returns');
        service.emit('transfer', id, 'timed-out', {});
        if (hadPanel)
            service.emit('transfer', 'before-detach', 'declined', {});
    }
    for (const [phase, anchored] of [['after-paint', true], ['idle', true], ['idle', false]]) {
        service.emit('incoming', phase, offer);
        const receive = feature._receivePanel;
        const chip = receive._chip;
        receive.show();
        const accept = receive._blocks.get(phase).buttons.get('accept');
        accept.grab_key_focus();
        accept.emit('key-focus-in');
        const paintId = receive._focusPaintId;
        assert(shellGlobal.stage.signals.has(paintId), 'focus queues a scroll after paint');
        if (phase === 'idle') {
            shellGlobal.stage.paint();
            assert(timers.has(receive._focusScrollSource), 'paint queues a scroll idle');
        }
        theme.emit('changed');
        assert(grabActor === receive.actor && eventFilters.size && receive._positionSource && feature._receiveSyncSource,
            'the focused receive panel has a grab, filter and queued work');
        if (!anchored)
            rightBox.remove_child(quickSettings.container);
        const staleSync = feature._receiveSyncSource;
        // Shell can restore focus after the panel's destroy handler while its children still exist.
        receive.actor.connect_after('destroy', () => {
            const stageSerial = shellGlobal.stage.serial;
            const timerCount = timers.size;
            accept.grab_key_focus();
            accept.emit('key-focus-in');
            assert(shellGlobal.stage.serial === stageSerial && timers.size === timerCount,
                'focus restored during actor destruction queues no stage handler or idle');
        });
        receive.actor.destroy();
        assert(!grabActor && !main.modalCount, 'Shell releases the receive grab with the actor');
        assert(!feature._receivePanel && chip.dead && !main.panel.statusArea[receiveRole] && !eventFilters.size &&
            !receive._positionSource && !receive._focusScrollSource && !shellGlobal.stage.signals.has(paintId),
            `external receive destruction cancels the panel's queued work including the scroll ${phase}`);
        receive.destroy(false);
        assert(timers.size === 1 && feature._receiveSyncSource === staleSync && timers.has(staleSync) && feature._restoreReceive,
            'receive actor destruction reuses the queued sync as its one recovery idle');
        advance(0);
        if (!anchored) {
            assert(!feature._receivePanel && !main.panel.statusArea[receiveRole] && !timers.size && anchorHandlers().length === 1,
                'actor loss installs the anchor watcher while Quick Settings is detached');
            rightBox.add_child(quickSettings.container);
            advance(0);
        }
        const fresh = feature._receivePanel;
        assert(fresh && fresh !== receive && !fresh.isOpen && fresh._chip !== chip &&
            main.panel.statusArea[receiveRole] === fresh._chip &&
            feature._transfers.get(phase).state === 'offer' && !anchorHandlers().length && !timers.size,
            `actor loss restores the chip with its panel closed ${anchored ? 'after the idle' : 'when Quick Settings returns'}`);
        fresh._chip.emit('key-press-event', key(clutter.KEY_Return));
        const buttons = fresh._blocks.get(phase).buttons;
        assert(fresh.isOpen && buttons.has('accept') && buttons.has('decline'),
            'the replacement chip opens Accept and Decline before the offer times out');
        service.emit('transfer', phase, 'canceled', {});
        advance(0);
        assert(!feature._receivePanel && !timers.size, 'withdrawing the restored offer leaves no receive work');
    }
    for (const anchored of [true, false]) {
        service.emit('incoming', 'before-chip-loss', offer);
        const receive = feature._receivePanel;
        receive.show();
        const accept = receive._blocks.get('before-chip-loss').buttons.get('accept');
        accept.emit('key-focus-in');
        shellGlobal.stage.paint();
        const scroll = receive._focusScrollSource;
        theme.emit('changed');
        assert(timers.has(scroll) && timers.has(receive._positionSource) && grabActor === receive.actor,
            'receive chip loss begins with a grab and queued work');
        if (!anchored)
            rightBox.remove_child(quickSettings.container);
        receive._chip.destroy();
        const idle = receive._chipDestroySource;
        assert(!feature._receivePanel && !receive.isOpen && !receive.actor.dead && !receive.actor.visible &&
            !grabActor && !eventFilters.size && !timers.has(scroll) && !receive._positionSource &&
            timers.has(feature._receiveSyncSource) && timers.has(idle),
            'receive chip loss releases the old panel and queues a sync before destroying the actor');
        service.emit('incoming', 'after-chip-loss', offer);
        const record = feature._transfers.get('after-chip-loss');
        receive.show();
        receive.showUnfocused();
        receive.sync(new Map([[record.id, record]]));
        assert(!receive._blocks.has(record.id) && !receive.isOpen && !receive.actor.dead && timers.has(idle),
            'an offer cannot render in the closing receive panel');
        advance(0);
        assert(receive.actor.dead && !receive._chipDestroySource && !timers.has(idle) && !timers.size,
            'receive teardown destroys the old actor and drains its idle');
        if (!anchored) {
            assert(record.state === 'offer' && !record.askShown && !feature._receivePanel && !main.panel.statusArea[receiveRole],
                'without the anchor the offer stays queued and unshown');
            rightBox.add_child(quickSettings.container);
            advance(0);
        }
        const fresh = feature._receivePanel;
        assert(fresh && fresh !== receive && fresh.isOpen && fresh._blocks.has(record.id) && record.askShown &&
            main.panel.statusArea[receiveRole] === fresh._chip,
            'a fresh panel and chip show the offer when the anchor is available');
        for (const id of ['before-chip-loss', 'after-chip-loss'])
            service.emit('transfer', id, 'canceled', {});
        assert(!feature._receivePanel && !timers.size, 'withdrawing both offers leaves no receive work');
    }
    for (const [lost, anchored] of [['chip', true], ['chip', false], ['panel', true], ['panel', false]]) {
        const id = 'active-receive-loss';
        service.emit('incoming', id, {...offer, trusted: true});
        service.emit('transfer', id, 'transferring', {done: 450, total: 1000});
        const receive = feature._receivePanel;
        const chip = receive._chip;
        receive.show();
        if (!anchored)
            rightBox.remove_child(quickSettings.container);
        const actor = lost === 'chip' ? chip : receive.actor;
        actor.destroy();
        advance(0);
        assert(receive.actor.dead && chip.dead && !timers.size, 'the previous receive panel and chip finish tearing down');
        if (!anchored) {
            assert(!feature._receivePanel && !main.panel.statusArea[receiveRole] && anchorHandlers().length === 1,
                'restoring an active receive waits for its anchor');
            rightBox.add_child(quickSettings.container);
            advance(0);
        }
        const fresh = feature._receivePanel;
        assert(fresh && fresh !== receive && fresh._chip !== chip && main.panel.statusArea[receiveRole] === fresh._chip &&
            fresh._chipLabel.text === 'Receiving 45%' && !anchorHandlers().length,
            `${lost} loss restores the active receive at 45% ${anchored ? 'after the idle' : 'when Quick Settings returns'}`);
        fresh._chip.emit('key-press-event', key(clutter.KEY_Return));
        const block = fresh._blocks.get(id);
        assert(fresh.isOpen && block.content.progressBar._progress === 0.45 && block.buttons.get('cancel').label === 'Cancel',
            'the replacement chip opens the progress and Cancel panel');
        service.emit('transfer', id, 'declined', {});
        advance(0);
        assert(!feature._receivePanel && !timers.size, 'ending the restored transfer leaves no receive work');
    }
    for (const trigger of ['anchor', 'new offer']) {
        const activeId = `active-before-${trigger}`;
        const askId = `unanswered-before-${trigger}`;
        service.emit('incoming', activeId, {...offer, trusted: true});
        service.emit('transfer', activeId, 'transferring', {done: 300, total: 1000});
        service.emit('incoming', askId, offer);
        const old = feature._receivePanel;
        assert(old._unfocused, `${trigger}: the original offer has been shown`);
        if (trigger === 'anchor')
            rightBox.remove_child(quickSettings.container);
        old.actor.destroy();
        if (trigger === 'anchor') {
            service.emit('transfer', activeId, 'transferring', {done: 600});
            advance(0);
            assert(!feature._receivePanel, 'ongoing progress waits for the missing anchor');
            rightBox.add_child(quickSettings.container);
            advance(0);
        } else {
            service.emit('incoming', 'new-offer-during-recovery', offer);
        }
        const fresh = feature._receivePanel;
        assert(fresh && fresh !== old && main.panel.statusArea[receiveRole] === fresh._chip &&
            fresh.isOpen === (trigger === 'new offer'), `${trigger}: recovery restores the active receive and pending offer together`);
        fresh.show();
        const active = fresh._blocks.get(activeId);
        assert(active.content.progressBar._progress === (trigger === 'anchor' ? 0.6 : 0.3),
            `${trigger}: the rebuilt panel shows the latest progress`);
        active.buttons.get('cancel').emit('clicked');
        const answer = trigger === 'new offer' ? 'accept' : 'decline';
        const {buttons} = fresh._blocks.get(askId);
        same([...buttons.keys()], ['decline', 'accept'], `${trigger}: the restored unanswered offer has both actions`);
        buttons.get(answer).emit('clicked');
        await flush();
        same(calls.slice(-2).map(call => [call.method, ...call.parameters.deep_unpack()]),
            [['CancelTransfer', activeId], ['AnswerTransfer', askId, answer === 'accept']], `${trigger}: restored actions reach Connect`);
        for (const id of [activeId, askId, 'new-offer-during-recovery'])
            service.emit('transfer', id, 'declined', {});
        advance(0);
        assert(!feature._receivePanel && !timers.size, `${trigger}: the recovered records leave no receive work`);
    }
    // Review 8.1: Shell saves the focused chip at pushModal() and restores it at popModal().
    for (const [first, saved] of [['chip', 'chip'], ['container', 'chip'], ['chip', 'other']]) {
        const id = `focus-${saved}-${first}`;
        const other = new Actor();
        service.emit('incoming', id, offer);
        const receive = feature._receivePanel;
        const chip = receive._chip;
        (saved === 'chip' ? chip : other).grab_key_focus();
        receive.show(true, true);
        assert(grabActor === receive.actor && receive.actor.contains(keyFocus), 'the receive panel holds the grab and the focus');
        (first === 'chip' ? chip : chip.container).destroy();
        assert(chip.dead && !grabActor && !main.modalCount && !receive.isOpen && !feature._receivePanel &&
            keyFocus === (saved === 'chip' ? null : other),
            `${first}-first chip loss releases the grab and leaves focus on ${saved === 'chip' ? 'nothing' : 'the live saved actor'}`);
        advance(0);
        assert(feature._receivePanel && feature._receivePanel !== receive && receive.actor.dead, 'the offer gets a fresh chip');
        service.emit('transfer', id, 'canceled', {});
        advance(0);
        shellGlobal.stage.set_key_focus(null);
        other.destroy();
        assert(!feature._receivePanel && !timers.size, 'the focus cases leave no receive work');
    }
    // Review 8.2: a finished transfer's panel result survives the loss, also while the anchor is away.
    for (const [lost, anchored] of [['chip', true], ['chip', false], ['panel', true], ['panel', false]]) {
        const id = `result-${lost}-${anchored}`;
        service.emit('incoming', id, {...offer, trusted: true});
        service.emit('transfer', id, 'transferring', {done: 450, total: 1000});
        const receive = feature._receivePanel;
        if (!anchored)
            rightBox.remove_child(quickSettings.container);
        service.emit('transfer', id, 'done', {paths: ['/tmp/received.txt']});
        const record = feature._transfers.get(id);
        assert(record.inPanel && record.resultPosted, 'the finished transfer queues its panel result');
        (lost === 'chip' ? receive._chip : receive.actor).destroy();
        assert(record.inPanel && feature._transfers.get(id) === record && !feature._receiveTimeout,
            `${lost} loss keeps the queued result and stops its timeout`);
        advance(0);
        if (!anchored) {
            assert(!feature._receivePanel && anchorHandlers().length === 1, 'the result waits for the anchor');
            rightBox.add_child(quickSettings.container);
            advance(0);
        }
        const fresh = feature._receivePanel;
        assert(fresh && fresh !== receive && fresh._chipLabel.text === 'Received' && fresh._blocks.get(id).buttons.size > 0 &&
            !anchorHandlers().length && timers.size === 1 && timers.has(feature._receiveTimeout),
            `${lost} loss shows Received and its file actions on the rebuilt chip ${anchored ? 'after the idle' : 'when Quick Settings returns'}`);
        advance(10000);
        assert(!feature._receivePanel && !record.inPanel && !timers.size, 'the rebuilt result still times out');
        record.notification?.destroy();
    }
    // Review 8.3: an intentional teardown cancels a pending recovery and its anchor watcher.
    const teardowns = [
        ['overview', () => { main.overview.visible = true; main.overview.emit('showing'); },
            () => { main.overview.visible = false; main.overview.emit('hidden'); }],
        ['monitor change', () => layoutManager.emit('monitors-changed'), () => {}],
        ['fullscreen', () => { layoutManager.primaryMonitor.inFullscreen = true; display.emit('in-fullscreen-changed'); },
            () => { layoutManager.primaryMonitor.inFullscreen = false; display.emit('in-fullscreen-changed'); }],
        ['lock', () => { main.sessionMode.isLocked = true; main.sessionMode.currentMode = 'unlock-dialog'; main.sessionMode.emit('updated'); },
            () => {}],
    ];
    for (const [name, teardown, restore] of teardowns) {
        for (const [lost, anchored] of [['chip', true], ['chip', false], ['panel', true], ['panel', false]]) {
            const id = `pending-${name}-${lost}-${anchored}`;
            service.emit('incoming', id, {...offer, trusted: true});
            service.emit('transfer', id, 'transferring', {done: 450, total: 1000});
            const receive = feature._receivePanel;
            if (!anchored)
                rightBox.remove_child(quickSettings.container);
            (lost === 'chip' ? receive._chip : receive.actor).destroy();
            if (!anchored)
                advance(0);
            assert(feature._restoreReceive && (anchored ? timers.has(feature._receiveSyncSource) : anchorHandlers().length === 1),
                `${lost} loss owes a recovery before the ${name}`);
            teardown();
            assert(!feature._restoreReceive && !anchorHandlers().length, `the ${name} cancels the owed recovery and its watcher`);
            if (!anchored)
                rightBox.add_child(quickSettings.container);
            advance(0);
            assert(!feature._receivePanel && !main.panel.statusArea[receiveRole] && receive.actor.dead && !timers.size,
                `no receive chip is rebuilt into the ${name}`);
            if (name === 'lock') {
                main.sessionMode.isLocked = false;
                main.sessionMode.currentMode = 'user';
                main.sessionMode.emit('updated');
                advance(0);
                assert(feature._receivePanel?._chipLabel.text === 'Receiving 45%', 'unlock restores the active receive as before');
            } else {
                restore();
                service.emit('transfer', id, 'transferring', {done: 600});
                advance(0);
                assert(!feature._receivePanel, `progress after the ${name} does not revive the canceled recovery`);
            }
            service.emit('transfer', id, 'done', {paths: ['/tmp/received.txt']});
            assert(feature._receivePanel?._chipLabel.text === 'Received', 'the result brings the chip back');
            advance(10000);
            feature._transfers.get(id)?.notification?.destroy();
            assert(!feature._receivePanel && !timers.size, `the ${name} case leaves no receive work`);
        }
    }
    {
        const id = 'result-lost-in-overview';
        const offerId = 'offer-lost-in-overview';
        const finishingId = 'fresh-result-in-overview';
        const laterId = 'fresh-result-without-restore';
        main.overview.visible = true;
        main.overview.emit('showing');
        service.emit('incoming', id, {...offer, trusted: true});
        service.emit('transfer', id, 'done', {paths: ['/tmp/received.txt']});
        const record = feature._transfers.get(id);
        assert(record.inPanel && record.notification && feature._receivePanel?._chipLabel.text === 'Received',
            'a completed receive in the overview has a chip and a notification');
        service.emit('incoming', offerId, offer);
        service.emit('incoming', finishingId, {...offer, trusted: true});
        service.emit('incoming', laterId, {...offer, trusted: true});
        const receive = feature._receivePanel;
        const all = [finishingId, id, laterId, offerId].sort();
        same([...receive._blocks.keys()].sort(), all, 'the overview panel carries all current receives');
        assert(!receive.isOpen, 'the panel stays closed in the overview');
        receive._chip.destroy();
        assert(feature._restoreReceive && timers.has(feature._receiveSyncSource) && !feature._receivePanel,
            'a chip lost in the overview owes a rebuild before its idle');
        service.emit('transfer', finishingId, 'done', {paths: ['/tmp/fresh.txt']});
        const rebuilt = feature._receivePanel;
        const fresh = feature._transfers.get(finishingId);
        assert(rebuilt && rebuilt !== receive && !rebuilt.isOpen && !feature._restoreReceive && fresh.inPanel && fresh.notification,
            'a fresh result rebuilds the chip in the overview even while a restore is owed');
        same([...rebuilt._blocks.keys()].sort(), all, 'the fresh result carries every current record into the rebuild');
        rebuilt._chip.destroy();
        advance(0);
        assert(!feature._receivePanel && !main.panel.statusArea[receiveRole] && !feature._restoreReceive && !timers.size,
            'a chip lost in the overview is not rebuilt there');
        assert(!record.inPanel && record.notification && feature._transfers.has(id), 'a lost result stays in its notification only');
        record.notification.destroy();
        assert(!feature._transfers.has(id), 'dismissing the notification frees the lost result');
        fresh.notification.destroy();
        service.emit('transfer', laterId, 'done', {paths: ['/tmp/later.txt']});
        const later = feature._transfers.get(laterId);
        assert(later.inPanel && later.notification && !feature._receivePanel.isOpen,
            'a fresh result builds the same closed panel in the overview with no rebuild owed');
        same([...feature._receivePanel._blocks.keys()].sort(), [laterId, offerId].sort(), 'the panel still carries all current records');
        feature._receivePanel._chip.destroy();
        advance(0);
        later.notification.destroy();
        main.overview.visible = false;
        main.overview.emit('hidden');
        advance(0);
        assert(feature._receivePanel?._blocks.get(offerId)?.buttons.has('accept'), 'the ask returns after the overview');
        service.emit('transfer', offerId, 'canceled', {});
        advance(0);
        assert(!feature._receivePanel && !timers.size, 'the overview loss leaves no receive work');
    }
    animationSettings.enable_animations = animations;

    const {_tile: tile, _page: page, _indicator: indicator, _phones: phones} = feature;
    const menu = tile.menu;
    const stockMenu = quickSettings.menu;
    const chassis = chassisRequests.at(-1);
    stockMenu.open();
    page.sendTextButton.emit('clicked');
    const reply = clipboardReads.shift();
    assert(feature._showSendPanel(selection), 'a send can be waiting for Quick Settings to release focus');
    rightBox.remove_child(quickSettings.container);
    delete main.panel.statusArea.quickSettings;
    const chromeCount = layoutManager.uiGroup.get_n_children();
    service.emit('incoming', 'late-receive', offer);
    assert(feature._transfers.get('late-receive')?.state === 'offer' && !feature._receivePanel &&
        !main.panel.statusArea[receiveRole], 'an offer stays queued after the Quick Settings anchor is gone');
    assert(layoutManager.uiGroup.get_n_children() === chromeCount, 'a late offer leaves no receive chrome');
    tile.destroy();
    menu.destroy();
    stockMenu.destroy();
    indicator.destroy();
    for (const actor of [tile, menu, page.nameLabel, page._trustedDevices, page._avatarIcon])
        Object.freeze(actor);
    Object.defineProperties(stockMenu, {
        visible: {get() { throw new Error('stock menu is disposed'); }},
        close: {get() { throw new Error('stock menu is disposed'); }},
    });

    const posts = postCount();
    reply('');
    assert(postCount() === posts + 1 && notificationEvents.at(-1)[1].title === 'Nothing to send',
        'an empty clipboard reply posts the Swoop Share notice after Quick Settings is destroyed');

    vanish();
    assert(!service.attached, 'the name-vanished callback runs after Quick Settings is destroyed');
    appear(':1.replacement');
    await flush();
    assert(service.attached, 'the name-appeared callback can reattach after Quick Settings is destroyed');
    phones.update([pairedPhone]);
    chassis.reply('laptop');
    main.sessionMode.emit('updated');
    feature._dbus.methods.OpenSettings();
    advance(50);
    assert(!menu.visible && !feature._tile && !feature._page && !feature._sendPanel && !feature._sendSource,
        'late callbacks never reopen or update destroyed Quick Settings actors');

    service.emit('transfer', 'late-receive', 'canceled', {});
    rightBox.add_child(quickSettings.container);
    main.panel.statusArea.quickSettings = quickSettings;
    const id = 'active-after-tile-loss';
    service.emit('incoming', id, {...offer, trusted: true});
    service.emit('transfer', id, 'transferring', {done: 450, total: 1000});
    const receive = feature._receivePanel;
    assert(!feature._tile && receive?._chipLabel.text === 'Receiving 45%', 'a receive is active after the tile was destroyed');
    lock(true);
    assert(!feature._receivePanel && receive.actor.dead, 'locking removes the active receive panel');
    lock(false);
    const restored = feature._receivePanel;
    assert(restored && restored !== receive && main.panel.statusArea[receiveRole] === restored._chip &&
        restored._chipLabel.text === 'Receiving 45%' && restored._blocks.has(id), 'unlock restores the chip and panel without the tile');
    service.emit('transfer', id, 'declined', {});
    rightBox.remove_child(quickSettings.container);
    delete main.panel.statusArea.quickSettings;

    service.emit('incoming', 'detached-at-disable', offer);
    same(anchorHandlers().map(({name}) => name), ['child-added'], 'an offer watches the box for the detached anchor');
    feature.disable();
    assert(!watches.size && !signals.signals.size && !anchorHandlers().length && !feature._restoreReceive &&
        !feature._dbus && !filesInstalled,
        'disable still releases the watcher, signals and integrations while Quick Settings is detached');
}

// Lifecycle invariants (spec 59 Rev 2026-12-09 b). Each run has its own Connect double, right box and feature. It puts
// a send (and a receive) into a phase, applies teardown events, lets every late reply and signal arrive, and must end in
// the same state checks. A review finding about this lifecycle is first reproduced as a run here.
// QUICK_SHARE_LIFECYCLE=full runs the whole product and every restart boundary; =report lists every failing run
// instead of stopping at the first (both: full,report).
const lifecycle = {service: null, connect: null, used: null, runs: 0, mode: GLib.getenv('QUICK_SHARE_LIFECYCLE') ?? ''};
const LifecycleFeature = loadFeature(class { constructor() { return lifecycle.service; } }, (target, id) => {
    lifecycle.used.push(id);
    markUsed(target, id);
});
// One service class for every run: the service's operations seam stands in for the bus, so a run registers no GType
// and everything it built can be collected.
const LifecycleService = new Function('Gio', 'GLib', 'GObject', 'installPhoneService', 'updateQuickShareDevices', 'console',
    `${strip(read('lib/quickShareService.js'))}\nreturn QuickShareService;`)(Gio, {...fakeGLib, Error: GLib.Error},
    {Object: GObject.Object, TYPE_STRING: GObject.TYPE_STRING, TYPE_JSOBJECT: GObject.TYPE_JSOBJECT,
        registerClass: (metadata, klass) => GObject.registerClass({...metadata, GTypeName: 'QuickShareLifecycleService'}, klass)},
    () => {}, updateQuickShareDevices, {warn: message => lifecycle.connect.logs.push(message)});
class LifecycleProxy extends Signals {
    constructor(target, iface) {
        super();
        this.target = this.g_name = this.g_name_owner = target;
        this.iface = iface;
        this.properties = iface === ROOT ? {Features: new GLib.Variant('as', ['quick-share']),
            DeviceName: new GLib.Variant('s', 'Computer'), Errors: new GLib.Variant('a{ss}', {})}
            : {Visibility: new GLib.Variant('s', 'hidden'), DownloadDir: new GLib.Variant('s', '/tmp/received files')};
        if (iface === `${ROOT}.Device`)
            this.properties = {Paired: new GLib.Variant('b', true), Connected: new GLib.Variant('b', true)};
    }
    get_cached_property(key) { return this.properties[key] ?? null; }
}
// Connect as the Shell sees it: a name owner, its proxies, and replies the run can hold back, fail or never send.
function lifecycleConnect(rejectEnable) {
    const connect = {owner: null, calls: [], logs: [], watchers: new Set(), proxies: [], objects: {},
        browsing: new Set(), deferStop: false, rejectStop: false, stopReply: null,
        deferEnable: false, enableReply: null, deferObjects: false, objectsReply: null,
        deferDiscovery: false, deferSend: false, deferStart: false, deferCancel: false, rejectCancel: false,
        discoveryReply: null, sendReply: null, startReply: null, answerReply: null, cancelReply: null,
        get share() { return this.proxies.filter(proxy => proxy.iface === SHARE).at(-1); },
        appear(owner) {
            if (this.owner !== owner)
                this.browsing.delete(this.owner);
            this.owner = owner;
            for (const watcher of this.watchers)
                watcher.appeared(owner);
        },
        vanish() {
            this.browsing.delete(this.owner);
            this.owner = null;
            for (const watcher of this.watchers)
                watcher.vanished();
        },
        reply(key, error) {
            const reply = this[key];
            this[key] = null;
            reply(error);
        },
    };
    connect.operations = {
        bus: {call(...args) { args.at(-1)(this, {}); }, call_finish: () => null},
        watch(appeared, vanished) {
            const watcher = {appeared, vanished};
            connect.watchers.add(watcher);
            return watcher;
        },
        unwatch(watcher) { assert(connect.watchers.delete(watcher), 'release a live name watcher'); },
        install() {},
        owner: () => Promise.resolve(connect.owner),
        proxy(_bus, target, iface) {
            const proxy = new LifecycleProxy(target, iface);
            if (rejectEnable && iface === ROOT)
                proxy.properties.Features = new GLib.Variant('as', ['phone']);
            connect.proxies.push(proxy);
            return Promise.resolve(proxy);
        },
        call(proxy, method, parameters, cancellable) {
            const stale = proxy.target !== connect.owner;
            connect.calls.push({proxy, method, parameters, stale, cancellable});
            // Connect can apply a request even when its reply is lost.
            if (!stale && (method === 'StartDiscovery' || method === 'StopDiscovery' && !connect.rejectStop)) {
                const browsing = method === 'StartDiscovery';
                if (browsing)
                    connect.browsing.add(proxy.target);
                else
                    connect.browsing.delete(proxy.target);
                proxy.properties.Discovering = new GLib.Variant('b', browsing);
            }
            return new Promise((resolve, reject) => {
                const reply = error => {
                    if (error)
                        reject(error);
                    else if (method === 'GetManagedObjects')
                        resolve(new GLib.Variant('(a{oa{sa{sv}}})', [connect.objects]));
                    else if (method === 'PrepareFiles' || method === 'SendText')
                        resolve(new GLib.Variant('(s)', ['outgoing-id']));
                    else
                        resolve(null);
                };
                if (method === 'GetManagedObjects' && connect.deferObjects)
                    connect.objectsReply = reply;
                else if (method === 'EnableFeature' && rejectEnable)
                    reply(new Error('Quick Share activation failed'));
                else if (method === 'EnableFeature' && connect.deferEnable)
                    connect.enableReply = reply;
                else if (method === 'StartDiscovery' && connect.deferDiscovery)
                    connect.discoveryReply = reply;
                else if (method === 'StopDiscovery' && connect.deferStop)
                    connect.stopReply = reply;
                else if (method === 'StopDiscovery' && connect.rejectStop)
                    reply(new Error('Connect could not stop browsing'));
                else if (['PrepareFiles', 'SendText'].includes(method) && connect.deferSend)
                    connect.sendReply = reply;
                else if (method === 'StartTransfer' && connect.deferStart)
                    connect.startReply = reply;
                else if (method === 'AnswerTransfer')
                    connect.answerReply = reply;
                else if (method === 'CancelTransfer' && connect.deferCancel)
                    connect.cancelReply = reply;
                else if (method === 'CancelTransfer' && connect.rejectCancel)
                    reply(Gio.DBusError.new_for_dbus_error('org.freedesktop.DBus.Error.Failed', 'Quick Share unavailable'));
                else
                    reply();
            });
        },
    };
    return connect;
}
const SEND_ENDING = ['end', 'chip', 'actor', 'box', 'lock', 'finish-receive-locked', 'disable'];
const RESTART_CALLS = {
    answerReply: ['AnswerTransfer'],
    cancelReply: ['CancelTransfer', 'deferCancel'],
    sendReply: [['PrepareFiles', 'SendText'], 'deferSend'],
    startReply: ['StartTransfer', 'deferStart'],
    discoveryReply: ['StartDiscovery', 'deferDiscovery'],
    stopReply: ['StopDiscovery', 'deferStop'],
    enableReply: ['EnableFeature', 'deferEnable'],
};
const RESTART_OPS = {
    Accept: ['answerReply', 'answer'],
    decline: ['answerReply', 'answer'],
    'receive cancel': ['cancelReply', 'cancelTransfer'],
    'send cancel': ['cancelReply', 'cancelTransfer'],
    'file prepare + StartTransfer': ['sendReply', 'sendFiles', 'startReply'],
    SendText: ['sendReply', 'sendText'],
    'linked-phone prepare + start': ['sendReply', 'sendLinkedFiles', 'startReply'],
    StartDiscovery: ['discoveryReply', 'startDiscovery', 'enableReply'],
    StopDiscovery: ['stopReply', 'stopDiscovery'],
    'receive chip rebuild': [],
};

async function lifecycleRestart({op, point, key, error}, {feature, service, f, share, anchor, box, appFocus, used, check, equal, drain, settle}) {
    const [firstReply, entry] = RESTART_OPS[op];
    const rebuild = !entry;
    const receiveAction = entry === 'answer' || op === 'receive cancel';
    const sendCancel = op === 'send cancel';
    const send = ['sendFiles', 'sendLinkedFiles', 'sendText'].includes(entry);
    const starts = op === 'StartDiscovery', stops = op === 'StopDiscovery';
    const text = entry === 'sendText' || sendCancel;
    const id = 'receiveRestart';
    const replacement = ':1.restarted';
    const protocolCalls = () => f.calls.filter(call => !['GetManagedObjects', 'org.freedesktop.DBus.Properties.Set'].includes(call.method));
    const defer = replyKey => {
        const setting = RESTART_CALLS[replyKey][1];
        if (setting)
            f[setting] = true;
    };
    const report = (proxy, trusted, receiveId = id) => proxy.emit('g-signal', proxy.target, 'IncomingTransfer', new GLib.Variant('(sa{sv})', [receiveId, {
        'device-name': new GLib.Variant('s', proxy.target), kind: new GLib.Variant('s', 'files'),
        files: new GLib.Variant('a(st)', [['restart.txt', 1000]]), trusted: new GLib.Variant('b', trusted),
    }]));
    const chip = () => main.panel.statusArea[receiveRole];
    let panel, switched = false, replacementAttached = false, atSwitch, textErrors = 0;
    const switchOwner = () => {
        check(!switched, 'the boundary is reached once');
        switched = true;
        atSwitch = protocolCalls().length;
        f.vanish();
        f.appear(replacement);
        f.share.properties.Visibility = new GLib.Variant('s', 'everyone');
        f.phone = new LifecycleProxy(replacement, `${ROOT}.Device`);
    };
    const checkReplacement = hasReceive => {
        check(f.share.target === replacement && service.attached && !service.state.error, 'the live owner is healthy');
        equal([feature._tile.checked, feature._tile.subtitle], [true, 'Everyone'], 'the tile shows the live owner visibility');
        equal([Boolean(chip()), Boolean(feature._receivePanel)], [hasReceive, hasReceive], 'the receive chip follows the live owner');
        if (hasReceive) {
            equal([...feature._receivePanel._blocks.keys()], [id], 'the chip shows only the live owner receive');
            check(chip() === feature._receivePanel._chip && feature._transfers.get(id).info.deviceName === replacement,
                'the new owner can report a receive with the same id');
        } else {
            check(!feature._transfers.has(id), 'the old receive record is gone');
        }
        check(!f.browsing.size && !service.state.discovering, 'no reachable owner is browsing');
    };
    const attachReplacement = async () => {
        await settle(true);
        checkReplacement(false);
        check(!feature._restoreReceive && !feature._receiveAnchorBox && !feature._receiveSyncSource,
            'the old receive leaves no restore owed, watched or queued');
        report(f.share, op !== 'Accept' && op !== 'decline');
        await settle();
        checkReplacement(true);
        replacementAttached = true;
    };
    const openPanel = async () => {
        check(feature._showSendPanel(text ? textSelection : selection), 'the send panel is queued');
        advance(50);
        await drain();
        panel = feature._sendPanel;
        check(panel && main.panel.statusArea[chipRole] === panel._chip, 'the send has its chip and panel');
    };
    const clickDevice = () => panel._deviceRows.get(entry === 'sendLinkedFiles' ? pairedPhone.path : device.path).emit('clicked');
    const snapshot = () => ({state: service.state, sounds: soundCalls.length, used: used.length, logs: f.logs.length,
        notifications: notificationEvents.length, send: panel?._sendState, transfer: panel?._transferId, textErrors,
        discoveryReady: service.isDiscoveryStarted(panel?._discoveryRequest), receive: feature._transfers.get(id)?.state});

    // Once the service has resolved, its consumer still has a separate continuation to run.
    let releaseConsumer = null;
    if (entry && (point === 'before consumer' || send && point === 'before follow-up' || text && !sendCancel)) {
        const invoke = service[entry].bind(service);
        service[entry] = (...args) => {
            if (text && !sendCancel) {
                const original = args[3];
                args[3] = reason => { textErrors++; original(reason); };
            } else if (point === 'before follow-up') {
                const prepared = args.at(-1);
                args[args.length - 1] = transferId => {
                    prepared(transferId);
                    switchOwner();
                };
            }
            const work = invoke(...args);
            if (point !== 'before consumer')
                return work;
            return new Promise(resolve => {
                work.then(result => { releaseConsumer = () => resolve(result); });
            });
        };
    }

    report(share, op !== 'Accept' && op !== 'decline');
    if (rebuild) {
        report(share, true, 'finishedReceive');
        share.emit('g-signal', share.target, 'TransferChanged', new GLib.Variant('(ssa{sv})', ['finishedReceive', 'done',
            {paths: new GLib.Variant('as', ['/tmp/received.txt'])}]));
        check(feature._transfers.get('finishedReceive').inPanel, 'the old chip includes a receive result');
    }
    await settle();
    const usedBefore = [...used];
    const outcomesBefore = soundCalls.filter(([name]) => ['quick-share-failed', 'quick-share-sent', 'quick-share-received'].includes(name));
    check(chip(), 'the original owner has a receive chip');
    const afterRestart = point === 'before enqueue' && !sendCancel && !stops;
    if (afterRestart) {
        switchOwner();
        await attachReplacement();
    }
    if (starts && key === 'enableReply')
        service._root.properties.Features = new GLib.Variant('as', ['phone']);

    // Stop waits behind the Start it is undoing. Send cancellation is immediate once the id is known.
    const queued = point === 'queued' || point === 'blocker reply delivered';
    const blocker = stops ? 'discoveryReply' : starts ? 'enableReply' : 'sendReply';
    if (stops && queued)
        defer('discoveryReply');
    if (sendCancel && queued)
        defer('sendReply');
    if (send || sendCancel || stops) {
        await openPanel();
        check(f.browsing.has(f.owner), 'the live owner has started browsing');
        if (sendCancel) {
            clickDevice();
            await drain();
            check(queued ? f.sendReply : panel._transferId === 'outgoing-id',
                'the cancel waits for the pending id or has its send record');
        }
    }
    if (point === 'before enqueue' && !afterRestart) {
        switchOwner();
        await attachReplacement();
    }
    const parked = rebuild && point === 'waiting for anchor';
    if (queued && !rebuild && !stops && !sendCancel) {
        defer(blocker);
        if (starts) {
            service._root.properties.Features = new GLib.Variant('as', ['phone']);
            service.start();
        } else {
            service.sendText(device.id, 'Queue blocker', false);
        }
        await drain();
        check(f[blocker], 'an earlier call is holding the service queue');
    }
    if (key)
        defer(key);
    const first = protocolCalls().length;
    const ownerAtEnqueue = f.owner;
    if (receiveAction) {
        const action = op === 'receive cancel' ? 'cancel' : op === 'Accept' ? 'accept' : 'decline';
        const receivePanel = feature._receivePanel;
        if (!receivePanel.isOpen)
            receivePanel.show();
        receivePanel._blocks.get(id).buttons.get(action).emit('clicked');
        if (receivePanel.isOpen)
            receivePanel.hide(false);
    } else if (send) {
        clickDevice();
    } else if (starts) {
        await openPanel();
    } else if (stops || sendCancel) {
        panel.destroy();
        check(panel._closed && !feature._sendPanel && !panel._hintSource && !panel._estimateSource,
            'closing the send panel releases its sources');
    } else {
        const original = feature._receivePanel;
        if (parked)
            box.remove_child(anchor.container);
        chip().destroy();
        check(!chip() && feature._restoreReceive && timers.has(feature._receiveSyncSource), 'chip loss queues a rebuild');
        if (!queued) {
            await settle();
            if (parked)
                check(!chip() && feature._receiveAnchorBox === box, 'the rebuild is waiting for its anchor');
            else
                check(chip() && feature._receivePanel !== original, 'the rebuild idle built a new chip');
        }
    }
    await drain();

    const late = key && point === 'awaiting reply';
    let lateSnapshot;
    if (queued) {
        equal(protocolCalls().length, first, 'the blocked operation has issued no call');
        if (point === 'blocker reply delivered')
            f.reply(blocker, null);
        switchOwner();
        await attachReplacement();
        lateSnapshot = snapshot();
        if (!rebuild && point !== 'blocker reply delivered')
            f.reply(blocker, error ? new Error('old queue blocker failed') : null);
    } else if (key) {
        check(f[key], 'the selected reply is held after dispatch');
        const method = RESTART_CALLS[key][0];
        const call = protocolCalls().slice(first).find(item => [method].flat().includes(item.method));
        check(call?.proxy.target === ownerAtEnqueue,
            'the selected method was dispatched to the owner captured at enqueue');
        const failure = error && (op === 'SendText'
            ? Gio.DBusError.new_for_dbus_error('org.freedesktop.DBus.Error.InvalidArgs', 'text-too-long')
            : new Error('old owner reply failed'));
        if (late) {
            switchOwner();
            await attachReplacement();
            lateSnapshot = snapshot();
        }
        f.reply(key, failure);
        if (point === 'reply delivered')
            switchOwner();
        await drain();
    }

    if (point === 'settled' && (stops || sendCancel))
        check(!f.browsing.size, 'closing the panel stops discovery while its owner is still reachable');
    if (!switched)
        switchOwner();
    if (parked)
        box.add_child(anchor.container);
    if (!replacementAttached)
        await attachReplacement();
    if (point === 'before consumer') {
        check(releaseConsumer, 'the service result is ready for the consumer');
        lateSnapshot = snapshot();
        releaseConsumer();
    }
    if (afterRestart && op === 'decline') {
        f.share.emit('g-signal', replacement, 'TransferChanged', new GLib.Variant('(ssa{sv})', [id, 'canceled', {}]));
        report(f.share, false);
        await settle();
    }
    // Even a final signal and a new offer from the old proxy are now stale.
    const beforeSignals = snapshot();
    share.emit('g-signal', share.target, 'TransferChanged', new GLib.Variant('(ssa{sv})', [id, 'done', {}]));
    report(share, true);
    await settle(true);
    equal(snapshot(), lateSnapshot ?? beforeSignals, 'old replies and signals leave service and feature state unchanged');
    check(!f.logs.some(message => message.includes('old ')), 'a stale error is never reported');
    check(textErrors === 0, 'stale SendText errors do not reach its feature callback');
    check(!keyFocus?.dead && !keyFocus?.disposing && !grabActor?.dead, 'focus and the grab stay on live actors');

    if (afterRestart && entry) {
        check(protocolCalls().slice(first).some(call => [RESTART_CALLS[firstReply][0]].flat().includes(call.method)),
            'a new request dispatches on the replacement');
        if (starts || send)
            check([...f.browsing].includes(replacement), 'fresh discovery is live before closing the panel');
    }
    if (panel && !panel._closed)
        panel.destroy();
    await settle(true);
    checkReplacement(true);
    check(!feature._sendPanel && !main.panel.statusArea[chipRole] && (!panel || panel.actor.dead),
        'closing the panel also removes its send chip');
    const calls = protocolCalls();
    check(!f.calls.some(call => call.stale), 'no method goes to an owner that left');
    check(calls.slice(first).every(call => call.proxy.target === ownerAtEnqueue),
        'every method in the operation uses its owner at enqueue');
    if (!afterRestart)
        equal(calls.slice(atSwitch).map(call => call.method), [], 'no old operation dispatches after replacement');
    check(calls.filter(call => call.method === 'CancelTransfer' && call.parameters.deep_unpack()[0] === 'outgoing-id').length <= 1,
        'a send is cancelled at most once');
    check(!service._sends.size && !timers.size && !grabActor && !main.modalCount && keyFocus === appFocus,
        'the closed panel leaves no send, source, grab or modal and restores app focus');
    equal(used, usedBefore, 'no stale outcome records usage');
    equal(soundCalls.filter(([name]) => ['quick-share-failed', 'quick-share-sent', 'quick-share-received'].includes(name)),
        outcomesBefore, 'no stale outcome plays a sound');
}

async function lifecycleRun({payload, phase, reply = null, outcome = 'never', events = [], cancel = 'accepted',
    receive = 'none', recoverAsk = null, answerFailure = null, answerRace = null, snapshotFails = false,
    pendingSend = null, rejectEnable = false, restart = null}) {
    const discoveryQueued = phase === 'discovery-queued';
    const sendQueued = phase === 'queued' || discoveryQueued;
    const preparing = phase === 'prepare' || phase === 'reopen';
    const name = restart ? `Connect restarts at any point, ${restart.op}, ${restart.point}${restart.key ? ` ${restart.key}` : ''}${restart.error ? ', failed reply' : ''}`
        : `${payload} ${phase}${reply ? `, reply ${reply}` : ''}, outcome ${outcome}, ${events.join(' then ') || 'no event'}, cancel ${cancel}, receive ${receive}${recoverAsk ? `, recover ask ${recoverAsk}` : ''}${answerFailure ? `, failed ${answerFailure}` : ''}${answerRace ? `, answer race ${answerRace}` : ''}${snapshotFails ? ', snapshot failed' : ''}${pendingSend ? `, pending send ${pendingSend}` : ''}${rejectEnable ? ', activation rejected' : ''}`;
    const check = (value, message) => {
        if (!value)
            throw new Error(`${message} [${name}]`);
        checks++;
    };
    const equal = (actual, expected, message) => check(json(actual) === json(expected),
        `${message}: ${json(actual)}, expected ${json(expected)}`);
    // Collect what earlier runs built; this suite often runs next to others on a full machine.
    if (++lifecycle.runs % 200 === 0)
        System.gc();

    // A private right box and Quick Settings anchor, so a run can destroy them.
    const box = new Actor();
    const anchor = {...quickSettings, menu: new Menu(), container: new Actor()};
    box.add_child(anchor.container);
    const saved = {box: main.panel._rightBox, anchor: main.panel.statusArea.quickSettings,
        animations: animationSettings.enable_animations, fullscreen: layoutManager.primaryMonitor.inFullscreen};
    main.panel._rightBox = box;
    main.panel.statusArea.quickSettings = anchor;
    animationSettings.enable_animations = false;
    const appFocus = new Actor();
    shellGlobal.stage.set_key_focus(appFocus);
    soundCalls.length = 0;
    const shared = [main.overview, layoutManager, main.sessionMode, display, shellGlobal.stage, theme, notificationSettings];
    // Host logs that would keep every feature they saw alive.
    const journals = [chassisRequests, sources, notificationEvents, textures, thumbnailRequests, soundCalls];
    const baseline = {signals: shared.map(object => object.signals.size), serials: shared.map(object => object.serial),
        chrome: layoutManager.uiGroup.get_children(), filters: eventFilters.size, journals: journals.map(journal => journal.length)};
    check(!timers.size && !grabActor && !main.modalCount, 'the run starts with no source, grab or modal');

    const f = lifecycle.connect = lifecycleConnect(rejectEnable);
    const runSettings = new Settings();
    const service = lifecycle.service = new LifecycleService('/extension', f.operations);
    // Shell adds connectObject to GObject. Use the host signal double so handler errors propagate.
    const signals = new Signals();
    for (const method of ['connectObject', 'disconnectObject', 'emit'])
        service[method] = signals[method].bind(signals);
    const used = lifecycle.used = [];
    const feature = new LifecycleFeature({path: root.get_path(), getSettings: () => runSettings});
    let asked = 0;
    let modal = null;

    // Microtasks run in rounds until two rounds in a row change nothing a run can observe. The checks that close a
    // run wait for a full flush() instead.
    const pulse = () => `${f.calls.length} ${sourceId} ${timers.size} ${soundCalls.length} ${Chip.built} ${service._sends?.size} ` +
        `${signals.serial} ${signals.signals.size} ${used.length} ${notificationEvents.length} ${Boolean(f.sendReply)} ${Boolean(f.startReply)}`;
    const drain = async () => {
        for (let quiet = 0, seen = pulse(); quiet < 2;) {
            for (let hop = 0; hop < 16; hop++)
                await Promise.resolve();
            const next = pulse();
            quiet = next === seen ? quiet + 1 : 0;
            seen = next;
        }
    };
    // Replies and signals run to completion, then idles, until nothing is due.
    const settle = async (full = false) => {
        for (;;) {
            await (full ? flush() : drain());
            if (![...timers.values()].some(timer => timer.at <= now))
                break;
            advance(0);
        }
    };
    const checkDisabled = () => {
        check(!service._sends.size && !timers.size && !f.watchers.size && !signals.signals.size &&
            f.proxies.every(proxy => !proxy.signals.size), 'disable leaves no record, source, watcher or signal');
        check(!feature._sendPanel && !feature._receivePanel && !main.panel.statusArea[chipRole] &&
            !main.panel.statusArea[receiveRole], 'disable leaves no panel or chip');
        check(!grabActor && !main.modalCount && eventFilters.size === baseline.filters &&
            layoutManager.uiGroup.get_n_children() === baseline.chrome.length, 'disable leaves no grab, filter or chrome');
        equal(shared.map(object => object.signals.size), baseline.signals, 'disable disconnects every shared object');
    };

    try {
        runSettings.set_boolean('notification-sounds-enabled', true);
        runSettings.set_boolean('phone-enabled', payload === 'linked');
        if (phase !== 'hidden-nearby')
            f.objects = {[device.path]: nearbyProperties(device.id, device.name)};
        f.rejectCancel = cancel === 'rejected';
        f.deferDiscovery = phase === 'queued';
        f.deferObjects = snapshotFails;
        feature.enable();
        f.appear(':1.connect');
        await drain();
        const share = f.share;
        check(service.attached && share.target === ':1.connect', 'the service attaches to Connect');
        const blockQueue = () => {
            f.deferEnable = true;
            service._root.properties.Features = new GLib.Variant('as', ['phone']);
            return service.start();
        };
        const phone = payload === 'linked' ? new LifecycleProxy(share.target, `${ROOT}.Device`) : null;
        let phoneProxy = phone, prepares = 0;
        if (phone) {
            feature._phones.update([pairedPhone]);
            feature._phones.prepareFiles = PhoneDevices.prototype.prepareFiles.bind({
                _record(deviceId) {
                    check(deviceId === pairedPhone.id, 'Phone Link prepares for the selected phone');
                    prepares++;
                    const proxy = restart && f.owner !== phone.target ? f.phone : phoneProxy;
                    return {proxy};
                },
                _quickShareCall: f.operations.call,
            });
        }
        if (restart) {
            await lifecycleRestart(restart, {feature, service, f, share, anchor, box, appFocus, used, check, equal, drain, settle});
            feature.disable();
            await settle(true);
            checkDisabled();
            check(!box.signals.size && !f.browsing.size && keyFocus === appFocus,
                'disable releases the right box and preserves restored focus with discovery off');
            return 0;
        }
        if (pendingSend) {
            const built = Chip.built;
            check(feature._showSendPanel(selection) && timers.has(feature._sendSource), 'the send waits for Quick Settings to close');
            if (pendingSend === 'box') {
                box.destroy();
                check(!feature._sendSource && !timers.size, 'destroying the right box removes the queued send immediately');
            } else if (!['constructor', 'attach'].includes(pendingSend)) {
                if (pendingSend === 'disposed') {
                    anchor.container.destroy();
                    anchor.container.get_parent = () => { throw new Error('disposed anchor'); };
                } else {
                    box.remove_child(anchor.container);
                    if (pendingSend === 'missing')
                        delete main.panel.statusArea.quickSettings;
                }
                Object.defineProperty(anchor.menu, 'actor', {get() { throw new Error('lost Quick Settings menu'); }});
            }
            if (['constructor', 'attach'].includes(pendingSend)) {
                const attach = pendingSend === 'attach';
                const [object, method] = attach ? [layoutManager, 'addTopChrome'] : [SharePanel.prototype, 'setTile'];
                const original = object[method];
                const failure = new Error(`cannot finish send panel ${pendingSend}`);
                let caught, actor, child, chip;
                object[method] = function (arg) {
                    actor = attach ? arg : this.actor;
                    child = actor.get_first_child();
                    if (attach) {
                        chip = main.panel.statusArea[chipRole];
                        original.call(this, actor);
                    }
                    throw failure;
                };
                try {
                    advance(50);
                } catch (error) {
                    caught = error;
                } finally {
                    object[method] = original;
                }
                check(caught === failure, 'the original panel construction error propagates');
                check(actor.dead && child.dead && !actor.signals.size, 'failed construction destroys the panel actor tree and its signals');
                if (attach)
                    check(chip.dead && chip.container.dead, 'failed attach destroys the registered chip and its container');
            } else {
                advance(50);
            }
            check(!feature._sendSource && !timers.size && !feature._sendPanel && !main.panel.statusArea[chipRole] &&
                Chip.built === built + Number(pendingSend === 'attach') && layoutManager.uiGroup.get_n_children() === baseline.chrome.length,
                'an abandoned queued send leaves no panel, chip, source or chrome');
            check(!f.calls.some(call => call.method === 'StartDiscovery'), 'an abandoned send never starts discovery');
            feature.disable();
            await settle(true);
            checkDisabled();
            return 0;
        }

        // What the Shell has been told, as Connect and the user would know it.
        const state = {terminal: -1, dones: 0, boxGone: false, disabled: false, built: 0};
        const id = 'outgoing-id', activeId = 'incomingActive', askId = 'incomingAsk';
        const receiving = receive === 'active' || receive === 'both', asking = receive === 'ask' || receive === 'both';
        let receiveResult = null;
        let heldReceiveCancel = null;
        const listening = () => [...share.signals.values()].some(signal => signal.name === 'g-signal');
        const emit = (signalName, signature, values) => share.emit('g-signal', share.target, signalName,
            new GLib.Variant(signature, values));
        const transfer = (transferState, transferId = id, info = {}) => {
            if (listening()) {
                if (transferId === id && !['connecting', 'waiting', 'transferring'].includes(transferState))
                    state.terminal = f.calls.length;
                if (transferState === 'done')
                    state.dones++;
            }
            emit('TransferChanged', '(ssa{sv})', [transferId, transferState, info]);
        };
        const finishReceive = () => {
            transfer('done', activeId, {paths: new GLib.Variant('as', ['/tmp/received.txt'])});
            receiveResult = feature._transfers.get(activeId);
            check(receiveResult?.result, 'a finished receive keeps its result');
            equal(receiveResult.inPanel, !state.boxGone && !main.sessionMode.isLocked,
                'a finished receive gets a panel result only with a live box in the user session');
            equal(Boolean(receiveResult.resultPosted), !main.sessionMode.isLocked,
                'a finished receive posts immediately in the user session and waits on the lock screen');
        };
        const progress = (transferId, done) => transfer('transferring', transferId,
            {done: new GLib.Variant('t', done), total: new GLib.Variant('t', 1000)});
        const outcomeSounds = () => soundCalls.filter(([event]) => ['quick-share-sent', 'quick-share-failed'].includes(event)).length;
        const cancels = () => f.calls.filter(call => call.method === 'CancelTransfer' && call !== heldReceiveCancel);
        const sendCalls = () => f.calls.filter(call => ['PrepareFiles', 'SendText', 'StartTransfer', 'CancelTransfer'].includes(call.method));
        const receiveChip = () => main.panel.statusArea[receiveRole];
        const sendChip = () => main.panel.statusArea[chipRole];
        // Invariants that hold at every step of every run.
        const alive = () => {
            check(!keyFocus?.dead && !keyFocus?.disposing && !grabActor?.dead, 'key focus and the grab stay on live actors');
            check(!f.calls.some(call => call.stale), 'no D-Bus call goes to an owner that left');
            check(cancels().length <= 1 && cancels().every(call => call.parameters.deep_unpack()[0] === id),
                'a send is asked to cancel at most once');
            check(state.terminal < 0 || !f.calls.slice(state.terminal).some(call => call.method === 'CancelTransfer' && call !== heldReceiveCancel),
                'a transfer that already finished is never cancelled');
            check(outcomeSounds() <= 1, 'a send makes at most one outcome sound');
            const openSend = feature._sendPanel;
            if (openSend?._sendState === 'discovering') {
                const started = service.isDiscoveryStarted(openSend._discoveryRequest);
                check([...openSend._deviceRows.values()].every(({_device: target}) =>
                    target.linked || started && service.devices.includes(target)), 'nearby rows belong to the panel’s started discovery');
            }
            if (state.boxGone) {
                check(!feature._receivePanel && !feature._sendPanel && !receiveChip() && !sendChip() && Chip.built === state.built,
                    'nothing is built after the right box is destroyed');
                check(!feature._restoreReceive && !feature._receiveAnchorBox && !feature._receiveSyncSource,
                    'box teardown leaves no receive restore owed, watched or queued');
                if (receiveResult) {
                    check(!receiveResult.inPanel, 'box teardown retires the panel result');
                    if (receiveResult.resultPosted)
                        equal(feature._transfers.has(activeId), Boolean(receiveResult.notification),
                            'only a posted notification retains a result after box teardown');
                }
            }
        };

        if (recoverAsk === 'modal')
            modal = main.pushModal(new Actor());
        for (const [receiveId, trusted] of [[activeId, true], [askId, false]]) {
            if (trusted ? !receiving : !asking)
                continue;
            emit('IncomingTransfer', '(sa{sv})', [receiveId, {
                'device-name': new GLib.Variant('s', '<Phone>'), kind: new GLib.Variant('s', 'files'),
                files: new GLib.Variant('a(st)', [['<file>.txt', 1200]]), 'total-size': new GLib.Variant('t', 1200),
                pin: new GLib.Variant('s', '1234'), trusted: new GLib.Variant('b', trusted)}]);
            if (trusted)
                progress(receiveId, 450);
            await settle();
            check(feature._receivePanel?._blocks.has(receiveId) && receiveChip() === feature._receivePanel._chip,
                'the receive has its chip and panel');
        }
        if (answerFailure) {
            const accept = answerFailure === 'accept';
            const record = feature._transfers.get(askId);
            const generation = service.ownerGeneration;
            if (phase === 'prepare') {
                await service.startDiscovery();
                f.deferSend = true;
                if (payload === 'text')
                    service.sendText(device.id, textSelection.text, false);
                else
                    service.sendFiles(device.id, selection.paths);
                await drain();
                check(f.sendReply, 'the outgoing send is still waiting for its reply');
                feature._receivePanel._blocks.get(activeId).buttons.get('cancel').emit('clicked');
                await drain();
                const cancelsWhileSending = cancels();
                equal(cancelsWhileSending.map(call => call.parameters.deep_unpack()), [[activeId]],
                    'the receive Cancel dispatches while the outgoing reply is pending');
                heldReceiveCancel = cancelsWhileSending[0];
                check(heldReceiveCancel.proxy === share && f.sendReply, 'Cancel uses the original proxy without releasing the send');
            }
            f.deferCancel = true;
            feature._receivePanel._blocks.get(askId).buttons.get(answerFailure).emit('clicked');
            await drain();
            check(f.answerReply, 'the answer is in flight');
            const answer = f.calls.find(call => call.method === 'AnswerTransfer');
            equal(answer.parameters.deep_unpack(), [askId, accept], 'the answer goes to Connect for this offer');
            if (answerRace === 'disable' || answerRace === 'late-after-disable') {
                feature.disable();
                const canceled = answerRace === 'disable';
                if (canceled)
                    await settle();
                equal(answer.cancellable.is_cancelled(), canceled, 'the failure arrives with the expected cancellable state');
                f.reply('answerReply', canceled
                    ? new Gio.IOErrorEnum({code: Gio.IOErrorEnum.CANCELLED, message: 'Call canceled'})
                    : new Error('Answer reply failed'));
                await settle(true);
                equal(cancels().length, 0, 'disabling with a pending Accept never cancels the receive');
                check(!service.state.error && !f.logs.length && !outcomeSounds(), 'the disabled Accept leaves no error or sound');
                checkDisabled();
                return 0;
            }
            if (answerRace) {
                const notices = notificationEvents.length, sounds = soundCalls.length, subtitle = feature._tile.subtitle;
                const receivePanel = feature._receivePanel;
                if (!receivePanel.isOpen)
                    receivePanel.show();
                receivePanel._blocks.get(askId).buttons.get('cancel').emit('clicked');
                await drain();
                check(record.userCanceled && f.cancelReply, 'the user cancels while Accept is pending');
                equal(cancels().map(call => call.parameters.deep_unpack()), [[askId]], 'the user sends one CancelTransfer');
                const unknown = answerRace === 'unknown';
                f.reply('answerReply', Gio.DBusError.new_for_dbus_error(
                    unknown ? 'org.freedesktop.DBus.Error.UnknownObject' : 'org.freedesktop.DBus.Error.Failed',
                    unknown ? 'unknown transfer' : 'transfer is not waiting'));
                await settle();
                equal(cancels().length, 1, 'a rejected Accept adds no fallback CancelTransfer after the user cancels');
                check(!service.state.error && !f.logs.length && feature._tile.subtitle === subtitle,
                    'the rejected Accept leaves the service and tile healthy');
                check(!record.finished && record.state === 'transferring', 'the receive still awaits the cancel outcome');
                f.reply('cancelReply', null);
                transfer('canceled', askId, {error: new GLib.Variant('s', 'local-canceled')});
                await settle();
                check(record.finished && record.state === 'canceled' && !feature._transfers.has(askId),
                    'the cancellation is the only terminal outcome');
                equal([notificationEvents.length, soundCalls.length, cancels().length], [notices, sounds, 1],
                    'cancel posts no notification, plays no sound and makes no additional call');
                feature.disable();
                await settle(true);
                checkDisabled();
                return 0;
            }
            if (snapshotFails) {
                check(f.objectsReply, 'the device snapshot is pending during Accept');
                f.reply('objectsReply', new Error('GetManagedObjects failed'));
                await settle();
            }
            f.reply('answerReply', new Gio.IOErrorEnum({code: Gio.IOErrorEnum.TIMED_OUT, message: 'Answer timed out'}));
            await settle();
            equal(cancels().map(call => call.parameters.deep_unpack()), accept ? [[askId]] : [], 'only a failed Accept sends one cancel');
            check(cancels().every(call => call.proxy === answer.proxy), 'the cancel uses the original answer proxy');
            if (snapshotFails)
                check(service.attached && service.ownerGeneration === generation, 'a failed snapshot keeps the owner generation');
            if (phase === 'prepare')
                check(f.sendReply, 'the answer and any fallback cancel dispatch before the outgoing reply');
            check(record.finished && record.state === 'failed' &&
                (accept ? record.notification?.postedAcknowledged && record.notification.title === "Couldn't receive the file"
                    : !feature._transfers.has(askId)), 'the answer failure finishes the receive while any cancel reply is still pending');
            equal(outcomeSounds(), accept ? 1 : 0, 'only a failed Accept plays a failure sound');
            if (f.cancelReply)
                f.reply('cancelReply', new Error('cancel rejected'));
            transfer('canceled', askId, {error: new GLib.Variant('s', 'local-canceled')});
            await settle();
            equal(cancels().length, accept ? 1 : 0, 'late cancellation does not request another cancel');
            equal(outcomeSounds(), accept ? 1 : 0, 'late cancellation does not play a second failure sound');
            equal(f.logs.map(log => log.split('\n', 1)[0]), [
                ...(snapshotFails ? ['Andromeda Quick Share: GetManagedObjects failed'] : []),
                'Andromeda Quick Share: Answer timed out',
            ], 'the snapshot and answer errors are reported once each when present');
            return 0;
        }
        if (recoverAsk) {
            const original = feature._receivePanel;
            const record = feature._transfers.get(askId);
            equal(Boolean(record.askShown), !modal, 'a modal suppresses the original ask');
            equal(original.isOpen, !modal, 'the original panel only opens with no modal');
            original._chip.destroy();
            check(!feature._receivePanel && !receiveChip() && feature._restoreReceive && timers.has(feature._receiveSyncSource),
                'losing the ask chip queues recovery');

            if (recoverAsk === 'fullscreen') {
                layoutManager.primaryMonitor.inFullscreen = true;
                box.hide(); // Shell hides the top bar in fullscreen.
                display.emit('in-fullscreen-changed');
            }
            await settle();
            const rebuilt = feature._receivePanel;
            const chip = receiveChip();
            check(rebuilt && rebuilt !== original && chip === rebuilt._chip && chip.container.get_parent() === box &&
                rebuilt._blocks.has(askId), 'recovery rebuilds the pending offer in the top bar');
            check(!rebuilt.isOpen && !rebuilt.actor.visible, 'the rebuilt ask starts closed');

            if (recoverAsk === 'fullscreen') {
                check(!chip.container.mapped && !feature._canOpenAsk(), 'fullscreen hides the chip and blocks the automatic ask');
                rebuilt.show();
                check(!rebuilt.isOpen && !rebuilt.actor.visible, 'fullscreen blocks a focused opening');
                rebuilt.showUnfocused();
                check(!rebuilt.isOpen && !rebuilt.actor.visible, 'fullscreen blocks an unfocused opening');
                layoutManager.primaryMonitor.inFullscreen = false;
                box.show();
                display.emit('in-fullscreen-changed');
                await settle();
                check(receiveChip() === chip && chip.container.mapped && feature._canOpenAsk(),
                    'leaving fullscreen makes the pending offer reachable from its chip');
                chip.emit('key-press-event', key(clutter.KEY_Return));
                check(rebuilt.isOpen, 'the rebuilt chip opens the ask after fullscreen');
                rebuilt.hide(false);
            } else if (modal) {
                check(!record.askShown && !feature._canOpenAsk(), 'the replacement remains unshown while the modal is up');
                main.popModal(modal);
                modal = null;
                await settle();
                check(feature._canOpenAsk() && record.askShown && rebuilt.isOpen && rebuilt.actor.visible && rebuilt._unfocused &&
                    keyFocus === appFocus && !grabActor, 'the rebuilt ask opens unfocused when the modal ends');
            } else {
                check(feature._canOpenAsk() && record.askShown, 'an already shown ask keeps only its chip even when it could open');
            }
        }
        if (discoveryQueued)
            blockQueue();
        check(feature._showSendPanel(payload === 'text' ? textSelection : selection), 'the send panel opens');
        advance(50);
        await drain();
        const panel = feature._sendPanel;
        check(panel && sendChip() === panel._chip, 'the send has its chip and panel');
        if (rejectEnable)
            check(service.state.error && f.calls.some(call => call.method === 'EnableFeature') &&
                !f.calls.some(call => call.method === 'StartDiscovery'), 'Quick Share activation failed before discovery started');
        alive();
        if (phase === 'hidden-nearby') {
            const hiddenNearby = count => {
                share.properties.HiddenNearby = new GLib.Variant('u', count);
                share.emit('g-properties-changed');
            };
            hiddenNearby(1);
            check(panel._hiddenPhoneCard.visible, 'a hidden phone from the first scan shows its card');
            f.deferStop = f.deferDiscovery = true;
            panel.destroy();
            check(feature._showSendPanel(selection), 'a second send opens while the old discovery stops');
            advance(50);
            await drain();
            const reopened = feature._sendPanel;
            check(f.stopReply && !f.discoveryReply && !service.isDiscoveryStarted(reopened._discoveryRequest) &&
                service.state.hiddenNearby === 1, 'the second panel starts with a cached count while StopDiscovery is pending');
            check(!reopened._hiddenPhoneCard.visible && timers.has(reopened._hintSource),
                'the stale count neither shows a card nor suppresses the hint timer');
            advance(20000);
            check(reopened._computerHint.visible, 'the computer hint appears while discovery is queued');
            f.deferStop = false;
            f.reply('stopReply', null);
            await settle();
            check(f.discoveryReply && !reopened._hiddenPhoneCard.visible && reopened._computerHint.visible,
                'the card still waits for the new StartDiscovery reply');
            hiddenNearby(0);
            hiddenNearby(1);
            check(!reopened._hiddenPhoneCard.visible && reopened._computerHint.visible,
                'a count update while StartDiscovery is pending also waits for the reply');
            f.reply('discoveryReply', null);
            await settle();
            check(service.isDiscoveryStarted(reopened._discoveryRequest) && reopened._hiddenPhoneCard.visible && !reopened._computerHint.visible,
                'the current count shows its card and suppresses the hint after discovery starts');
            feature.disable();
            await settle(true);
            checkDisabled();
            return 0;
        }
        if (phase === 'stop-rejected') {
            const discoveryCalls = () => f.calls.filter(call => ['StartDiscovery', 'StopDiscovery'].includes(call.method));
            const methods = () => discoveryCalls().map(call => call.method);
            const denied = new Error('Connect could not stop browsing');
            f.deferStop = f.rejectStop = true;
            panel.destroy();
            await drain();
            f.reply('stopReply', denied);
            await settle();
            check(f.browsing.has(share.target) && service.devices.length === 1, 'the rejected stop leaves the scan and target live');
            check(feature._showSendPanel(payload === 'text' ? textSelection : selection), 'a new send can open after the rejected stop');
            f.rejectStop = reply === 'error';
            f.deferDiscovery = true;
            advance(50);
            await drain();
            const reopened = feature._sendPanel;
            const rows = () => [...reopened._deviceRows.keys()];
            const searching = () => reopened._spinner.playing && reopened._message.text === 'Looking for nearby devices…';
            const expectedRows = phone ? [pairedPhone.path] : [];
            equal(methods(), ['StartDiscovery', 'StopDiscovery', 'StopDiscovery'], 'reopening retries the stop before sending another start');
            check(f.stopReply && !f.discoveryReply && discoveryCalls().every(call => call.proxy === share),
                'the retry uses the original owner and waits for its reply');
            equal(rows(), expectedRows, 'only a linked phone is offered while the stop is pending');
            const manager = f.proxies.find(proxy => proxy.iface === MANAGER);
            if (!f.rejectStop)
                manager.emit('g-signal', share.target, 'InterfacesRemoved', new GLib.Variant('(oas)', [device.path, [NEARBY]]));
            f.deferStop = false;
            f.reply('stopReply', reply === 'error' ? denied : null);
            await settle();
            check(searching() && !service.isDiscoveryStarted(reopened._discoveryRequest), 'the panel searches until both calls succeed');
            equal(rows(), expectedRows, 'cached targets stay hidden without a started discovery');
            if (reply === 'error') {
                equal(methods(), ['StartDiscovery', 'StopDiscovery', 'StopDiscovery'], 'a second rejection starts neither a scan nor a retry');
            } else {
                equal(methods(), ['StartDiscovery', 'StopDiscovery', 'StopDiscovery', 'StartDiscovery'], 'a successful stop allows the new start');
                manager.emit('g-signal', share.target, 'InterfacesAdded', new GLib.Variant('(oa{sa{sv}})',
                    [device.path, nearbyProperties(device.id, device.name)]));
                equal(rows(), expectedRows, 'targets from the new scan wait for the start reply');
                f.reply('discoveryReply', null);
                await settle();
                check(service.isDiscoveryStarted(reopened._discoveryRequest) && rows().includes(device.path),
                    'nearby targets appear after the new start reply');
            }
            feature.disable();
            await settle(true);
            checkDisabled();
            return 0;
        }
        if (sendQueued) {
            if (payload === 'linked')
                panel._deviceRows.get(pairedPhone.path).emit('clicked');
            else
                panel._send(device);
            await drain();
            check(panel._sendState === 'connecting' && !sendCalls().length, 'the selected send is queued behind discovery');
            if (discoveryQueued)
                check(f.enableReply && !f.calls.some(call => call.method === 'StartDiscovery'),
                    'discovery is queued behind the earlier service call');
            else
                check(f.discoveryReply, 'the discovery call is in flight');
        } else if (phase !== 'discovering') {
            f.deferSend = preparing;
            f.deferStart = phase === 'start';
            panel._deviceRows.get(payload === 'linked' ? pairedPhone.path : device.path).emit('clicked');
            await drain();
            const prepare = f.calls.find(call => call.method === (payload === 'text' ? 'SendText' : 'PrepareFiles'));
            check(prepare?.proxy === (phone || share), 'the selected send prepares through its Connect proxy');
            if (phone)
                equal(prepare.parameters.deep_unpack(), [selection.paths], 'Phone Link prepares the selected files');
            if (rejectEnable)
                check(f.calls.some(call => call.method === 'StartTransfer' && call.proxy === share),
                    'the linked send starts through the original Quick Share proxy');
            check(Boolean(f.sendReply) === preparing && Boolean(f.startReply) === (phase === 'start') &&
                Boolean(panel._transferId) === !preparing, 'the send is in its phase');
            if (reply === 'unknown-target') {
                const manager = f.proxies.find(proxy => proxy.iface === MANAGER);
                manager.emit('g-signal', share.target, 'InterfacesRemoved', new GLib.Variant('(oas)', [device.path, [NEARBY]]));
                if (events.includes('actor'))
                    panel.actor.destroy();
                f.reply('sendReply', Gio.DBusError.new_for_dbus_error('org.freedesktop.DBus.Error.UnknownObject', 'unknown target'));
                await settle();
                if (panel._closed) {
                    check(!outcomeSounds() && !feature._sendPanel && panel.actor.dead, 'a vanished target stays silent after teardown');
                } else {
                    check(panel._doneButton.visible && panel._message.text === "Couldn't send. Try again.", 'a vanished target shows the normal failure');
                    equal(soundCalls.filter(([event]) => event === 'quick-share-failed').length, 1, 'a vanished target plays one failure sound');
                }
                check(!service._sends.size && !service.state.error && sendCalls().length === 1,
                    'a vanished target leaves no transfer, follow-up call or service error');
                feature.disable();
                await settle(true);
                checkDisabled();
                return 0;
            }
            transfer('connecting');
            if (phase === 'running')
                progress(id, 300);
            if (outcome === 'before')
                transfer(phase === 'start' ? 'failed' : 'done');
            await drain();
        }
        const soundsBefore = outcomeSounds();
        alive();

        if (phase === 'reopen') {
            const stale = panel._deviceRows.get(device.path)._device;
            sendChip().destroy();
            check(panel._closed && !feature._sendPanel && f.sendReply, 'the chip disappears while SendText is pending');
            check(feature._showSendPanel(textSelection), 'a new send panel can open immediately');
            f.deferStop = true;
            f.deferDiscovery = true;
            advance(50);
            await drain();
            const reopened = feature._sendPanel;
            check(reopened?.isOpen && f.sendReply && service.devices.includes(stale),
                'the new panel opens while the old discovery still has a cached target');
            reopened._deviceRows.get(stale.path)?.emit('clicked');
            check(!reopened._deviceRows.size && reopened._spinner.playing &&
                reopened._message.text === 'Looking for nearby devices…', 'the new panel searches without offering the stale row');
            const manager = f.proxies.find(proxy => proxy.iface === MANAGER);
            manager.emit('g-signal', share.target, 'InterfacesAdded', new GLib.Variant('(oa{sa{sv}})',
                [stale.path, nearbyProperties(stale.id, stale.name)]));
            alive();

            // Simulate a selection already queued with the stale target.
            reopened._send(stale);
            f.reply('sendReply', null);
            await settle();
            check(f.stopReply && !f.discoveryReply, 'the new StartDiscovery waits for the old StopDiscovery');
            manager.emit('g-signal', share.target, 'InterfacesRemoved', new GLib.Variant('(oas)', [stale.path, [NEARBY]]));
            f.deferStop = false;
            f.reply('stopReply', null);
            await drain();
            check(f.discoveryReply && !service.devices.length && !service.isDiscoveryStarted(reopened._discoveryRequest),
                'the new discovery has no old target and is still waiting for its reply');
            f.reply('discoveryReply', null);
            await settle();
            check(service.isDiscoveryStarted(reopened._discoveryRequest) && !service.isDiscoveryStarted(panel._discoveryRequest),
                'only the reopened panel owns the started discovery');
            equal(sendCalls().map(call => call.method), ['SendText', 'CancelTransfer'], 'only the original text send reaches Connect');
            check(reopened._doneButton.visible && reopened._message.text === "Couldn't send. Try again." &&
                !reopened._transferId && !service.state.error && !f.logs.length, 'the stale selection fails without a transfer or service error');
            check(outcomeSounds() === 1 && soundCalls.some(([event]) => event === 'quick-share-failed'),
                'the stale selection plays one failure sound');
            alive();
            feature.disable();
            await settle(true);
            checkDisabled();
            return 0;
        }

        // Background traffic that must never rebuild or reopen anything on its own.
        const poke = async () => {
            if (receiving && !receiveResult)
                progress(activeId, 600);
            if (phase === 'running' && state.terminal < 0)
                progress(id, 600);
            await settle();
        };
        let wanted = -1, lost = -1, endSounds = 0;
        for (const [index, event] of events.entries()) {
            const sendLive = !panel._closed && ['connecting', 'waiting', 'transferring'].includes(panel._sendState);
            const soundsAt = outcomeSounds();
            if (SEND_ENDING.includes(event) && sendLive && wanted < 0)
                wanted = index;
            if (event === 'end' && !panel._closed) {
                if (!panel.isOpen)
                    panel.show(false, false);
                (panel._endButton.visible ? panel._endButton : panel._doneButton).emit('clicked');
                endSounds += sendLive ? 1 : 0;
            } else if (event === 'hide' && !panel._closed) {
                panel.hide(false);
            } else if (event === 'chip') {
                sendChip()?.destroy();
                receiveChip()?.destroy();
            } else if (event === 'actor') {
                if (!panel.actor.dead)
                    panel.actor.destroy();
                if (feature._receivePanel && !feature._receivePanel.actor.dead)
                    feature._receivePanel.actor.destroy();
            } else if (event === 'box' && !state.boxGone) {
                // Shell teardown: the box's own handlers run first, then its children (the chips) go.
                box.destroy();
                delete main.panel.statusArea.quickSettings;
                state.boxGone = true;
                state.built = Chip.built;
                alive();
            } else if (event === 'anchor' && !state.boxGone) {
                box.remove_child(anchor.container);
                delete main.panel.statusArea.quickSettings;
                const built = Chip.built;
                receiveChip()?.destroy();
                await poke();
                check(Chip.built === built && (!feature._restoreReceive || feature._receiveAnchorBox === box),
                    'a detached anchor builds nothing and keeps an owed restore waiting on the box');
                box.add_child(anchor.container);
                main.panel.statusArea.quickSettings = anchor;
            } else if (event === 'overview') {
                main.overview.visible = true;
                main.overview.emit('showing');
                const built = Chip.built, chrome = layoutManager.uiGroup.get_n_children();
                await poke();
                check(Chip.built === built && layoutManager.uiGroup.get_n_children() <= chrome && !feature._restoreReceive,
                    'the overview rebuilds no chip or panel and owes no restore');
                main.overview.visible = false;
                main.overview.emit('hidden');
            } else if (event === 'finish-receive') {
                finishReceive();
            } else if (event === 'dismiss-receive') {
                check(receiveResult?.notification?.postedAcknowledged, 'a finished receive has an acknowledged notification to dismiss');
                receiveResult.notification.destroy();
                equal(feature._transfers.has(activeId), !state.boxGone, 'dismissing a receive retains only its live panel result');
            } else if (event === 'lock' || event === 'finish-receive-locked') {
                lock(true);
                const built = Chip.built;
                await poke();
                check(Chip.built === built && !feature._receivePanel && !feature._sendPanel, 'the lock screen has no Swoop Share UI');
                if (event === 'finish-receive-locked')
                    finishReceive();
                lock(false);
            } else if (event === 'disable') {
                feature.disable();
                state.disabled = true;
            } else if (event === 'replace-owner-during-answer' || event === 'replace-owner-during-receive-cancel') {
                const answering = event === 'replace-owner-during-answer';
                const enabling = blockQueue();
                await drain();
                check(f.enableReply && f.calls.at(-1).proxy === service._root, 'the original owner is holding the queue');
                f.deferCancel = !answering;
                const held = answering ? service.answer(askId, true) : service.cancelTransfer(activeId);
                await drain();
                const replyKey = answering ? 'answerReply' : 'cancelReply';
                check(f[replyKey] && f.calls.at(-1).proxy === share, 'the receive action dispatches directly to the original owner');
                if (!answering)
                    heldReceiveCancel = f.calls.at(-1);
                const queuedAt = f.calls.length;
                const queued = [service.start(), service.setVisibility('everyone'), service.receivedFiles()];
                runSettings.set_boolean('quick-share-bluetooth-scan', false);
                await drain();
                equal(f.calls.length, queuedAt, 'the other service calls wait in the queue');

                lost = index;
                if (answering)
                    f.vanish();
                f.appear(':1.restarted');
                await drain();
                const replacement = f.share;
                const replacementState = service.state;
                check(replacement.target === ':1.restarted' && replacementState.connected && !replacementState.error,
                    'a healthy replacement attaches while the old call is pending');
                f.deferCancel = false;
                f.reply(replyKey, new Error('old owner call failed'));
                f.reply('enableReply', new Error('old owner activation failed'));
                await settle();
                equal(f.calls.slice(queuedAt).map(call => [call.proxy.target, call.method]),
                    [[replacement.target, 'GetManagedObjects'], [replacement.target, 'org.freedesktop.DBus.Properties.Set']],
                    'only the replacement’s own snapshot and Bluetooth mirror run after the owner switch');
                equal(await Promise.all([held, enabling, ...queued]), Array(5).fill(false), 'the old operations settle unsuccessfully');
                equal(service.state, replacementState, 'the stale error leaves the replacement service state unchanged');
            } else if (event === 'phone-owner-before-prepare') {
                phoneProxy = new LifecycleProxy(':1.restarted', phone.iface);
                f.reply('discoveryReply', null);
                await settle();
                check(prepares === 1 && f.share === share && service.attached && !service.state.error && !sendCalls().length,
                    'Phone Link refuses to prepare from a replacement device proxy while Quick Share still has the original owner');
            } else if ((event === 'owner' || event === 'replace-owner') && lost < 0) {
                lost = index;
                if (event === 'owner') {
                    f.vanish();
                    // The bus answers a call to a name that left with an error.
                    if (f.sendReply)
                        f.reply('sendReply', new Error('owner left'));
                    await drain();
                    if (f.startReply)
                        f.reply('startReply', new Error('owner left'));
                    await drain();
                }
                f.appear(':1.restarted');
                check(!service._sends.size, 'losing the owner drops its send records');
                if (discoveryQueued) {
                    await drain();
                    check(service.attached && f.share.target === ':1.restarted' && f.enableReply,
                        'the replacement attaches while the earlier service call still holds discovery');
                    f.reply('enableReply', null);
                } else if (f.discoveryReply) {
                    await drain();
                    check(service.attached && f.share.target === ':1.restarted' && panel._sendState === 'failed',
                        'the replacement attaches after the panel reports failure and before the discovery reply');
                    f.reply('discoveryReply', new Error('discovery reply lost'));
                    await drain();
                    check(!service.state.error && !f.calls.some(call => call.method === 'StopDiscovery'),
                        'a lost discovery reply from a departed owner leaves the replacement alone');
                }
            }
            await settle();
            if (SEND_ENDING.includes(event)) {
                check(panel._closed && !feature._sendPanel && !panel._hintSource && !panel._estimateSource,
                    'a closed send panel keeps no source');
                equal(outcomeSounds() - soundsAt, event === 'end' && sendLive ? 1 : 0, 'only End on a running send sounds, once');
            }
            await poke();
            alive();
        }

        // Late replies, then whatever Connect still reports.
        const ended = lost >= 0 || events.some(event => SEND_ENDING.includes(event));
        const soundsAtEnd = outcomeSounds();
        if (discoveryQueued)
            equal(f.calls.filter(call => call.proxy.target === ':1.restarted').map(call => call.method),
                ['GetManagedObjects', 'org.freedesktop.DBus.Properties.Set'],
                'the replacement receives only its device snapshot and Bluetooth setting calls');
        if (sendQueued)
            check(!sendCalls().length && panel._sendState === 'failed' && !panel._transferId,
                'the queued send fails without calling either Connect owner or preparing through Phone Link');
        if (f.sendReply && reply !== 'after-disable')
            f.reply('sendReply', reply === 'error' ? new Error('timed out') : null);
        await drain();
        if (f.startReply && reply !== 'after-disable')
            f.reply('startReply', reply === 'error' ? new Error('timed out') : null);
        await settle(true);
        asked = cancels().length;
        if (outcome === 'after' && phase !== 'discovering') {
            if (asked && cancel === 'accepted') {
                transfer('canceled', id, {error: new GLib.Variant('s', 'local-canceled')});
            } else {
                // A rejected cancel, or none: Connect goes on and finishes the transfer.
                progress(id, 900);
                transfer('done');
            }
        }
        await settle(true);
        alive();

        // The id reaches the service unless its reply fails, comes after disable, or the owner left first.
        const idKnown = phase === 'start' || phase === 'running' || phase === 'prepare' && reply === 'ok' && lost < 0;
        const failedStart = phase === 'start' && reply === 'error' && lost < 0;
        const ownerFirst = lost >= 0 && (wanted < 0 || lost < wanted);
        equal(asked, phase !== 'discovering' && outcome !== 'before' && idKnown && !ownerFirst && (wanted >= 0 || failedStart) ? 1 : 0,
            'a send the Shell wants ended is asked to cancel exactly once, and no other send is');
        if (wanted >= 0 && phase === 'prepare')
            check(!f.calls.some(call => call.method === 'StartTransfer'), 'an ended send is never started');
        if (ended)
            equal(outcomeSounds(), soundsBefore + endSounds, 'no outcome sound follows a teardown or the loss of Connect');
        else if (phase !== 'discovering' && idKnown && state.terminal >= 0 && !(failedStart && outcome === 'after'))
            equal(outcomeSounds(), 1, 'a send left alone makes its one outcome sound');
        else
            equal(outcomeSounds(), soundsAtEnd, 'a send without an outcome is silent');
        equal(used.length, state.dones, 'usage is recorded once per done the Shell was told about');
        const waiting = phase === 'prepare' && reply === 'after-disable' || idKnown && state.terminal < 0 && !asked;
        equal(service._sends.size, phase !== 'discovering' && !state.disabled && lost < 0 && waiting ? 1 : 0,
            'only a send that still runs or still waits for its reply keeps a record');
        if (!state.boxGone && !state.disabled) {
            check(!feature._restoreReceive && !feature._receiveAnchorBox && !feature._receiveSyncSource,
                'an owed receive restore was rebuilt or cancelled');
            if (events.length <= 1 && receive !== 'none') {
                // Connect leaving ends its receives. After the overview only an ask comes back on its own.
                const present = lost < 0 && !(receive === 'active' && events[0] === 'overview');
                check(Boolean(feature._receivePanel) === present && (!present || receiveChip() === feature._receivePanel._chip),
                    `the receive chip is ${present ? 'there' : 'gone'} after the event`);
            }
        }
        const owned = [feature._receiveTimeout, feature._sendSource, feature._sendPanel?._hintSource,
            feature._sendPanel?._estimateSource].filter(Boolean);
        check(timers.size === owned.length && owned.every(source => timers.has(source)), 'every pending source belongs to a live owner');

        feature.disable();
        await settle(true);
        alive();
        checkDisabled();
        check(panel._closed && panel.actor.dead, 'disable destroys the original send panel');
        check(state.boxGone || !box.signals.size, 'disable stops watching the right box');
        equal(f.logs.map(log => log.split('\n', 1)[0]), rejectEnable ? ['Andromeda Quick Share: Quick Share activation failed'] : [],
            'the run logs only the expected activation failure');

        // A reply that only arrives now still gets its send ended; nothing else moves a disabled feature.
        const soundsAtDisable = outcomeSounds();
        if (f.sendReply)
            f.reply('sendReply', null);
        await drain();
        if (f.startReply)
            f.reply('startReply', null);
        await settle(true);
        const running = phase !== 'discovering' && !sendQueued && state.terminal < 0 && lost < 0 && reply !== 'error';
        equal(cancels().length, asked || running ? 1 : 0,
            'disable ends every send Connect still runs with one cancel, whenever its id arrives');
        if (phase === 'prepare' && reply === 'after-disable')
            check(!f.calls.some(call => call.method === 'StartTransfer'), 'a send whose id arrives after disable is never started');
        const callsAtDisable = f.calls.length;
        progress(id, 950);
        transfer('done');
        advance(60000);
        await settle(true);
        alive();
        check(f.calls.length === callsAtDisable && outcomeSounds() === soundsAtDisable && !timers.size &&
            used.length === state.dones && !service._sends.size, 'a disabled feature reacts to nothing');
    } finally {
        // A failed run must not leak into the next one (report mode): the service queues each enable behind the
        // previous disable, so every held reply is answered.
        if (modal)
            main.popModal(modal);
        f.deferStop = false;
        try { feature.disable(); } catch { /* the run already failed */ }
        for (const key of ['discoveryReply', 'sendReply', 'startReply', 'answerReply', 'cancelReply', 'stopReply', 'enableReply', 'objectsReply']) {
            if (f[key])
                f.reply(key, new Error('the run is over'));
        }
        await flush();
        timers.clear();
        eventFilters.clear();
        setGrab(null);
        main.modalCount = 0;
        for (const [index, object] of shared.entries()) {
            for (const signalId of [...object.signals.keys()].filter(key => key > baseline.serials[index]))
                object.signals.delete(signalId);
        }
        for (const actor of layoutManager.uiGroup.get_children().filter(child => !baseline.chrome.includes(child)))
            layoutManager.uiGroup.remove_child(actor);
        delete main.panel.statusArea[chipRole];
        delete main.panel.statusArea[receiveRole];
        for (const [index, journal] of journals.entries())
            journal.length = baseline.journals[index];
        lifecycle.service = lifecycle.connect = lifecycle.used = null;
        main.panel._rightBox = saved.box;
        if (saved.anchor)
            main.panel.statusArea.quickSettings = saved.anchor;
        else
            delete main.panel.statusArea.quickSettings;
        animationSettings.enable_animations = saved.animations;
        layoutManager.primaryMonitor.inFullscreen = saved.fullscreen;
        main.overview.visible = false;
        main.sessionMode.isLocked = false;
        main.sessionMode.currentMode = 'user';
        keyFocus = null;
    }
    return asked;
}

{
    const sends = [];
    for (const payload of ['files', 'text']) {
        sends.push({payload, phase: 'discovering'});
        for (const outcome of ['before', 'after', 'never'])
            sends.push({payload, phase: 'running', outcome}, {payload, phase: 'prepare', reply: 'ok', outcome});
        sends.push({payload, phase: 'prepare', reply: 'error'}, {payload, phase: 'prepare', reply: 'after-disable'},
            {payload, phase: 'prepare', reply: 'after-disable', outcome: 'before'});
    }
    for (const reply of ['ok', 'error', 'after-disable']) {
        for (const outcome of ['before', 'after', 'never'])
            sends.push({payload: 'files', phase: 'start', reply, outcome});
    }
    // A Phone Link send differs only in who prepares the files.
    sends.push({payload: 'linked', phase: 'discovering'}, {payload: 'linked', phase: 'running', outcome: 'after'},
        {payload: 'linked', phase: 'start', reply: 'error', outcome: 'after'});
    for (const [reply, outcome] of [['ok', 'before'], ['ok', 'after'], ['ok', 'never'], ['error', 'never'],
        ['after-disable', 'never'], ['after-disable', 'before']])
        sends.push({payload: 'linked', phase: 'prepare', reply, outcome});
    const single = ['end', 'hide', 'chip', 'actor', 'box', 'anchor', 'overview', 'lock', 'disable', 'owner'];
    // Orders that earlier reviews found edges in: a teardown racing another teardown, Connect leaving, or the box going.
    const pairs = [['end', 'owner'], ['owner', 'end'], ['hide', 'owner'], ['owner', 'disable'], ['end', 'disable'],
        ['anchor', 'box'], ['box', 'disable'], ['chip', 'box'], ['box', 'owner'], ['overview', 'lock'], ['lock', 'overview'],
        ['overview', 'chip'], ['anchor', 'owner'], ['hide', 'box'], ['actor', 'end'], ['lock', 'owner'], ['overview', 'end']];
    const started = GLib.get_monotonic_time();
    const failures = new Map();
    const run = async scenario => {
        if (!lifecycle.mode.includes('report'))
            return lifecycleRun(scenario);
        try {
            return await lifecycleRun(scenario);
        } catch (error) {
            const [, message, where] = error.message.match(/^(.*) \[(.*)\]$/s) ??
                [null, error.message, scenario.restart ? JSON.stringify(scenario.restart) : error.stack];
            failures.set(message, [...failures.get(message) ?? [], where]);
            return 0;
        }
    };
    // A rejected cancel only differs from an accepted one in a run that asks for one.
    const both = async scenario => {
        if (await run({...scenario, cancel: 'accepted'}) || lifecycle.mode.includes('full'))
            await run({...scenario, cancel: 'rejected'});
    };
    const sequences = [[], ...single.map(event => [event]), ...pairs];
    const full = lifecycle.mode.includes('full');
    await run({payload: 'text', phase: 'reopen'});
    await run({payload: 'files', phase: 'hidden-nearby'});
    for (const payload of ['linked', 'text']) {
        for (const reply of ['ok', 'error'])
            await run({payload, phase: 'stop-rejected', reply});
    }
    for (const payload of ['files', 'text']) {
        for (const events of [[], ['actor']])
            await run({payload, phase: 'prepare', reply: 'unknown-target', events});
    }
    const beforeRestarts = lifecycle.runs;
    for (const [op, [first, entry, followUp]] of Object.entries(RESTART_OPS)) {
        const payload = entry === 'sendLinkedFiles' ? 'linked' : entry === 'sendText' || op === 'send cancel' ? 'text' : 'files';
        const restart = (point, key, error) => run({payload, restart: {op, point, key, error}});
        const receives = entry === 'answer' || op === 'receive cancel';
        if (receives)
            await restart('reply delivered', first, true);
        else
            await restart('queued', null, true);
        if (first)
            await restart('awaiting reply', first, true);
        if (!full)
            continue;
        await restart('before enqueue', op === 'send cancel' || op === 'StopDiscovery' ? null : first);
        if (op === 'send cancel' || op === 'StopDiscovery') {
            await restart('queued');
            await restart('blocker reply delivered');
        }
        if (!first) {
            await restart('waiting for anchor');
            await restart('after rebuild');
            continue;
        }
        for (const key of followUp ? [first, followUp] : [first]) {
            await restart('awaiting reply', key);
            if (key !== first)
                await restart('awaiting reply', key, true);
            await restart('reply delivered', key);
            if (!receives)
                await restart('reply delivered', key, true);
        }
        await restart('settled', first);
        if (['answer', 'cancelTransfer', 'startDiscovery', 'sendFiles', 'sendText', 'sendLinkedFiles'].includes(entry) && op !== 'send cancel')
            await restart('before consumer', first);
        if (entry === 'sendFiles' || entry === 'sendLinkedFiles')
            await restart('before follow-up');
    }
    const restartRuns = lifecycle.runs - beforeRestarts;
    for (const payload of ['files', 'text', 'linked']) {
        await run({payload, phase: 'queued', events: ['owner']});
        for (const event of ['owner', 'replace-owner'])
            await run({payload, phase: 'discovery-queued', events: [event]});
        for (const receive of ['none', 'active', 'ask', 'both']) {
            for (const event of ['replace-owner-during-answer', 'replace-owner-during-receive-cancel'])
                await run({payload, phase: 'running', events: [event], receive});
        }
    }
    for (const receive of ['none', 'active', 'ask', 'both'])
        await run({payload: 'linked', phase: 'queued', events: ['phone-owner-before-prepare'], receive});
    await run({payload: 'linked', phase: 'running', outcome: 'after', rejectEnable: true});
    for (const pendingSend of ['missing', 'detached', 'disposed', 'box', 'constructor', 'attach'])
        await run({payload: 'files', phase: 'discovering', pendingSend});
    for (const answerFailure of ['accept', 'decline'])
        await run({payload: 'files', phase: 'discovering', receive: 'ask', answerFailure});
    for (const answerRace of ['disable', 'late-after-disable', 'not-waiting', 'unknown'])
        await run({payload: 'files', phase: 'discovering', receive: 'ask', answerFailure: 'accept', answerRace});
    for (const payload of ['text', 'files']) {
        for (const answerFailure of ['accept', 'decline'])
            await run({payload, phase: 'prepare', receive: 'both', answerFailure});
    }
    await run({payload: 'files', phase: 'discovering', receive: 'ask', answerFailure: 'accept', snapshotFails: true});
    for (const recoverAsk of ['fullscreen', 'modal', 'shown'])
        await run({payload: 'files', phase: 'discovering', receive: 'ask', recoverAsk});
    for (const events of [['finish-receive', 'box', 'dismiss-receive'], ['finish-receive', 'dismiss-receive', 'box'],
        ['box', 'finish-receive', 'dismiss-receive'], ['box', 'finish-receive-locked', 'dismiss-receive']])
        await run({payload: 'files', phase: 'discovering', events, receive: 'active'});
    if (lifecycle.mode.includes('full')) {
        for (const send of sends) {
            for (const receive of ['none', 'active', 'ask', 'both']) {
                for (const events of sequences)
                    await both({...send, events, receive});
            }
        }
    } else {
        // The send side depends on the send's phase, the events and the cancel reply; every such run also carries
        // both kinds of receive. The receive side depends on the events and the kind of receive, not on the send's phase.
        for (const send of sends) {
            for (const events of sequences)
                await both({...send, events, receive: 'both'});
        }
        for (const send of [sends.find(item => item.phase === 'discovering'), sends.find(item => item.phase === 'running' && item.outcome === 'never'),
            sends.find(item => item.payload === 'text' && item.reply === 'ok' && item.outcome === 'after')]) {
            for (const receive of ['none', 'active', 'ask']) {
                for (const events of sequences)
                    await both({...send, events, receive});
            }
        }
    }
    print(`Quick Share lifecycle: ${lifecycle.runs} runs in ${Math.round((GLib.get_monotonic_time() - started) / 1000)} ms (${restartRuns} restart cases)`);
    for (const [message, runs] of failures)
        print(`LIFECYCLE FAIL (${runs.length} runs): ${message}\n    first: ${runs[0]}\n    last:  ${runs.at(-1)}`);
    assert(!failures.size, 'every lifecycle run holds its invariants');
}

print(`Quick Share: ${checks} checks PASS`);
