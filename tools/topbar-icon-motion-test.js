import {ICON_MOTIONS} from '../lib/qsIconMotion.js';
import {STATUS_ARRIVAL_DURATION, STATUS_LEAVE_FADE_DURATION, STATUS_SLOT_DURATION,
    statusArrivalFrame} from '../lib/statusIconArrival.js';
import {arrivalIconOpacity, bellIconName, heldIconLeaveFrame, topBarIconBindings} from '../lib/topBarIconMotion.js';

function assert(condition, message) {
    if (!condition)
        throw new Error(message);
}

const indicator = () => ({_indicator: {}, quickSettingsItems: [{checked: false}]});
const mapped = () => ({_icon: {}, _panel: {}, _tile: {checked: false}});
const notifications = {...mapped(), _notificationSettings: {}, dnd: false, unseenDot: false};
const focus = {...mapped(), model: {state: 'inactive'}};
const keep = mapped();
const clients = {active: false, _client: {get_devices: () => [{connected: clients.connected}]}};
const network = {
    _primaryIndicator: {}, _primaryIndicatorBinding: {source: null},
    _vpnIndicator: {}, _vpnToggle: {checked: false}, _wirelessToggle: {checked: false},
    _wiredToggle: {checked: false}, _modemToggle: {checked: false},
};
const panel = {
    _nightLight: indicator(), _rfkill: {...indicator(), _rfkillToggle: {checked: false}},
    _bluetooth: {...indicator(), quickSettingsItems: [{_client: clients}]}, _network: network,
    _camera: indicator(), _volumeInput: indicator(), _location: indicator(),
};
const features = new Map([['notifications', notifications], ['focus', focus], ['keep-display-on', keep]]);
const bindings = new Map(topBarIconBindings(panel, features).map(binding => [binding.id, binding]));
const cases = [
    ['dnd', 'stay', notifications._icon, notifications._notificationSettings],
    ['focus', 'chip', focus._icon, focus._tile],
    ['night-light', 'status', panel._nightLight._indicator, panel._nightLight.quickSettingsItems[0]],
    ['keep-display-on', 'status', keep._icon, keep._tile],
    ['airplane', 'status', panel._rfkill._indicator, panel._rfkill._rfkillToggle],
    ['vpn', 'status', network._vpnIndicator, network._vpnToggle],
    ['bluetooth', 'status', panel._bluetooth._indicator, clients],
    ['wifi', 'stay', network._primaryIndicator, network._wirelessToggle],
];
assert(bindings.size === cases.length, 'only the supported primary top-bar bindings are installed');
for (const [id, kind, icon, source] of cases) {
    const binding = bindings.get(id);
    assert(binding.kind === kind && binding.icon === icon && binding.source === source && ICON_MOTIONS[id],
        `${id} watches the corresponding top-bar actor and reuses the tile motion`);
    if (kind === 'status' && id !== 'bluetooth') {
        assert(binding.read(source) === 'off', `${id} reads checked=false`);
        source.checked = true;
        assert(binding.read(source) === 'on', `${id} reads checked=true`);
    }
}
assert(!topBarIconBindings({}, new Map()).length, 'absent indicators are skipped safely');
const bell = bindings.get('dnd');
assert(bell.read() === 'off' && !bell.readUnseenDot(), 'bell reads DND and unseen notifications from its owner');
notifications.dnd = true;
notifications.unseenDot = true;
assert(bell.read() === 'on' && bell.readUnseenDot(), 'unseen notifications remain pending while DND is on');
focus.model.state = 'ending';
assert(bindings.get('focus').read() === 'on', 'ending Focus still reads on, like its tile');
focus.model.state = 'inactive';
assert(bindings.get('focus').read() === 'off', 'an inactive pinned Focus chip reads off');
const bluetooth = bindings.get('bluetooth');
assert(bluetooth.read(clients) === 0, 'unpowered Bluetooth is off');
clients.active = true;
assert(bluetooth.read(clients) === 1, 'powered Bluetooth without a connection has no dots');
clients.connected = true;
assert(bluetooth.read(clients) === 2, 'connected Bluetooth has dots');

const wifi = bindings.get('wifi');
const wifiState = name => wifi.read(wifi.source, name);
assert(wifiState('network-wireless-disabled-symbolic') === 'off', 'Wi-Fi off uses the offline fallback');
wifi.source.checked = true;
assert(wifiState('network-wireless-offline-symbolic') === 'on', 'Wi-Fi enabled uses its unconnected fallback');
assert(wifiState('network-wired-symbolic') === null, 'a generic connected icon is not attributed to Wi-Fi');
network._primaryIndicatorBinding.source = wifi.source;
assert(wifiState('network-wireless-signal-good-symbolic') === 'on' &&
    wifiState('network-wireless-signal-weak-symbolic') === 'on', 'Wi-Fi strength does not change state');
assert(ICON_MOTIONS.wifi.variant('on', 'network-wireless-hotspot-symbolic') === null,
    'hotspot passes through like the tile');
for (const source of [network._wiredToggle, network._modemToggle]) {
    network._primaryIndicatorBinding.source = source;
    assert(wifiState('network-wireless-disabled-symbolic') === null, 'another primary source cuts the Wi-Fi motion');
}
print('PASS: top-bar actors, tile state sources and primary network ownership');

assert(bellIconName(false, false) === 'bell' && bellIconName(false, true) === 'bell-dot' &&
    bellIconName(true, true) === 'bell-off' && bellIconName(true, false) === 'bell-off',
'bell handoff restores the unseen dot only when DND is off');
const dnd = ICON_MOTIONS.dnd;
assert(dnd.variant('off') === 'off' && dnd.variant('off', null, true) === 'off-dot' &&
    dnd.variant('on', null, true) === 'on', 'only the top-bar bell with DND off uses the dot variant');
assert(dnd.icon('off', 'off') === 'bell-symbolic' && dnd.icon('off', 'off-dot') === 'bell-dot-symbolic' &&
    dnd.icon('on', 'on') === 'bell-off-symbolic', 'DND has a static icon for each variant');
for (const [to, fromVariant, toVariant, samples] of [
    ['on', 'off-dot', 'on', [[0, 1], [100, 0.84600181], [200, 0], [300, 0]]],
    ['off', 'on', 'off-dot', [[219, 0], [220, 0], [340, 0.95024748], [460, 1], [640, 1]]],
    ['on', 'off', 'on', [[0, 0], [100, 0]]],
    ['off', 'on', 'off', [[340, 0], [640, 0]]],
]) {
    for (const [t, expected] of samples) {
        const scale = dnd.dotScale({to, fromVariant, toVariant, t});
        assert(Math.abs(scale - expected) < 1e-6, `DND ${fromVariant} → ${toVariant} dot scale at ${t} ms`);
    }
}
print('PASS: DND variants, bell-dot shrink and grow timing, and static handoff icons');

const size = 24;
assert(arrivalIconOpacity(0) === 0 && arrivalIconOpacity(50) === 0,
    'the drawing starts behind the spec 98 fade delay');
assert(arrivalIconOpacity(120) > 0 && arrivalIconOpacity(120) < arrivalIconOpacity(200) &&
    statusArrivalFrame(200, size, 255).deficit === 0 && arrivalIconOpacity(200) < 255,
    'the slot opens while the drawing fades, reaching full width first');
assert(arrivalIconOpacity(STATUS_ARRIVAL_DURATION) === 255 && arrivalIconOpacity(600) === 255,
    'the rest of the tile timeline draws at full opacity');
for (const id of ['night-light', 'keep-display-on']) {
    const duration = ICON_MOTIONS[id].duration('off', 'on');
    for (const elapsed of [0, 200, duration - 1]) {
        const held = heldIconLeaveFrame(elapsed, size, 255, true);
        assert(held.surplus === size && held.opacity === 255, `${id} holds the whole slot for its off motion`);
    }
    const frame = elapsed => heldIconLeaveFrame(elapsed, size, 255, false);
    assert(frame(0).surplus === size && frame(0).opacity === 255 && frame(75).surplus < size &&
        frame(75).opacity > 0 && frame(STATUS_LEAVE_FADE_DURATION).opacity === 0 &&
        frame(STATUS_SLOT_DURATION).surplus === 0, `${id} starts the normal leave at the end of its off motion`);
}
print('PASS: synchronized arrival fade, held departure, and normal spec 98 closing');
