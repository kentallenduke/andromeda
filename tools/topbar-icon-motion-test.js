import {ICON_MOTIONS} from '../lib/qsIconMotion.js';
import {STATUS_ARRIVAL_DURATION, STATUS_LEAVE_FADE_DURATION, STATUS_SLOT_DURATION,
    statusArrivalFrame} from '../lib/statusIconArrival.js';
import {arrivalIconOpacity, bellIconName, heldIconLeaveFrame, primaryNetworkCanContinue,
    primaryNetworkStart, topBarIconBindings} from '../lib/topBarIconMotion.js';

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
const actors = topBarIconBindings(panel, features);
const bindings = new Map(actors.map(binding => [binding.id, binding]));
const cases = [
    ['dnd', 'stay', notifications._icon, notifications._notificationSettings],
    ['focus', 'chip', focus._icon, focus._tile],
    ['night-light', 'status', panel._nightLight._indicator, panel._nightLight.quickSettingsItems[0]],
    ['keep-display-on', 'status', keep._icon, keep._tile],
    ['airplane', 'status', panel._rfkill._indicator, panel._rfkill._rfkillToggle],
    ['vpn', 'status', network._vpnIndicator, network._vpnToggle],
    ['bluetooth', 'status', panel._bluetooth._indicator, clients],
    ['network', 'stay', network._primaryIndicator, network._wirelessToggle],
];
assert(bindings.size === cases.length, 'only the supported primary top-bar bindings are installed');
for (const [id, kind, icon, source] of cases) {
    const binding = bindings.get(id);
    assert(binding.kind === kind && binding.icon === icon && binding.source === source &&
        (id === 'network' || ICON_MOTIONS[id]),
        `${id} watches the corresponding top-bar actor and state source`);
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

const primary = bindings.get('network');
const {binding, source: wifi} = primary;
const wired = network._wiredToggle;
const primaryState = name => primary.read(wifi, name);
assert(actors.filter(({icon}) => icon === network._primaryIndicator).length === 1 &&
    binding === network._primaryIndicatorBinding, 'one binding watches the shared indicator and its source');
const wifiOff = primaryState('network-wireless-disabled-symbolic');
assert(wifiOff.id === 'wifi' && wifiOff.variant === 'off', 'Wi-Fi off uses the offline fallback');
wifi.checked = true;
const wifiOffline = primaryState('network-wireless-offline-symbolic');
assert(wifiOffline.id === 'wifi' && wifiOffline.variant === 'none' &&
    primaryNetworkStart(wifiOff, wifiOffline)?.fromVariant === 'off' &&
    !primaryNetworkCanContinue(wifiOff, wifiOffline), 'Wi-Fi still plays on in the offline fallback');
const genericWired = primaryState('network-wired-symbolic');
assert(genericWired.id === null, 'a generic connected icon stays stock without a source');
const genericOffline = primaryState('network-offline-symbolic');
assert(genericOffline.id === null && genericOffline.offline && !genericWired.offline,
    'the generic offline icon is an off state, a generic connected icon is not');
binding.source = wifi;
const wifiGood = primaryState('network-wireless-signal-good-symbolic');
assert(wifiOffline.source === null && wifiGood.source === wifi && wifiOffline.variant !== wifiGood.variant &&
    primaryNetworkCanContinue(wifiOffline, wifiGood) && !primaryNetworkStart(wifiOffline, wifiGood),
    'binding the Wi-Fi source mid-play keeps the motion running and changes its target variant');
const wifiWeak = primaryState('network-wireless-signal-weak-symbolic');
assert(wifiGood.state === 'on' && wifiGood.variant === 'full' && wifiWeak.state === 'on' &&
    wifiWeak.variant === 'weak' && !primaryNetworkStart(wifiGood, wifiWeak), 'Wi-Fi strength only changes the variant');
const hotspot = primaryState('network-wireless-hotspot-symbolic');
assert(hotspot.variant === null && !primaryNetworkStart(wifiOff, hotspot) &&
    !primaryNetworkCanContinue(wifiGood, hotspot), 'Wi-Fi hotspot remains stock and stops any motion');

binding.source = wired;
const wiredUnchecked = primaryState('network-wired-symbolic');
assert(wiredUnchecked.id === 'wired' && wiredUnchecked.variant === 'on' &&
    !primaryNetworkStart(wifiGood, wiredUnchecked), 'unchecked Wired takes its on rest icon without motion');
wired.checked = true;
const wiredOn = primaryState('network-wired-symbolic');
for (const name of ['network-wired', 'network-wired-acquiring', 'network-wired-acquiring-symbolic']) {
    const {id, state, variant} = primaryState(name);
    assert(id === 'wired' && ICON_MOTIONS[id].icon(state, variant) === 'andromeda-wired-on-symbolic' &&
        variant === 'on', `${name} uses the wired on rest icon`);
}
const start = primaryNetworkStart(wifiGood, wiredOn);
assert(start?.from === 'off' && start.fromVariant === 'off' && wiredOn.state === 'on' &&
    ICON_MOTIONS.wired.duration(wiredOn.state, start.from) === 560, 'Wi-Fi to Wired plays 560 ms from the wired off rest');
assert(!primaryNetworkCanContinue(wifiGood, wiredOn), 'the wired definition stops Wi-Fi motion');
assert(primaryNetworkStart(wifiOff, wiredOn)?.fromVariant === 'off' &&
    primaryNetworkStart(wifiOffline, wiredOn)?.fromVariant === 'off', 'Wired plays on from the owned offline fallback');
assert(!primaryNetworkStart(genericWired, wiredOn), 'Wired cuts from a generic connected icon without a source');
assert(primaryNetworkStart(genericOffline, wiredOn)?.fromVariant === 'off',
    'Wired plays on from the generic offline icon of a machine without Wi-Fi');
assert(!primaryNetworkStart(wiredUnchecked, wiredOn) && !primaryNetworkStart(hotspot, wiredOn),
    'a checked change on the same source and a handoff from Wi-Fi hotspot both cut');
for (const name of ['network-wired-no-route-symbolic', 'network-wired-disconnected-symbolic', 'custom-symbolic']) {
    const stock = primaryState(name);
    assert(stock.variant === null && !primaryNetworkStart(wifiGood, stock) &&
        !primaryNetworkStart(stock, wiredOn), `${name} passes through without motion`);
}
binding.source = wifi;
wifi.checked = false;
const wifiBack = primaryState('network-wireless-disabled-symbolic');
assert(wifiBack.variant === 'off' && !primaryNetworkStart(wiredOn, wifiBack) &&
    primaryNetworkStart(wifiGood, wifiBack)?.fromVariant === 'full', 'Wired to Wi-Fi cuts and Wi-Fi still plays off');
binding.source = null;
assert(!primaryNetworkStart(wiredOn, primaryState('network-wireless-disabled-symbolic')) &&
    !primaryNetworkStart(wiredOn, primaryState('network-offline-symbolic')), 'Wired to no source always cuts');
binding.source = network._modemToggle;
assert(primaryState('network-wireless-disabled-symbolic').id === null &&
    primaryState('network-wired-symbolic').id === null, 'another primary source keeps its stock icon');
const cellular = primaryState('network-cellular-signal-good-symbolic');
assert(cellular.variant === null && !primaryNetworkStart(cellular, wiredOn), 'cellular to Wired cuts');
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
