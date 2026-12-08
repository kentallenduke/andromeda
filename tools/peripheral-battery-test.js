// Reports are constructed from the documented HID++ layouts, including the
// Bolt 0xb5 continuation format and the Linux 0x1001 voltage thresholds.
import GLib from 'gi://GLib';
import Gettext from 'gettext';

import {BoltReceiver, boltConnection, boltPairingInfo, boltPairingName, boltRegisterRequest,
    hasHidppReports, hidppBatteryReading, hidppFeatureRequest, hidppReply, hidppReport} from '../lib/hidppBattery.js';
import {gsdPowerWarning, mergePeripherals, peripheralAlert, peripheralAlertDecision, peripheralAlertKey,
    peripheralBatteryText, peripheralChipScrollValue, peripheralIcon, upowerPeripheral} from '../lib/peripheralBattery.js';
import {notificationSound, peripheralPowerBatteryKind} from '../lib/alertSounds.js';

let checks = 0;
function assert(ok, description) {
    if (!ok)
        throw new Error(description);
    checks++;
}

for (const scale of [1, 2]) {
    for (const rtl of [false, true]) {
        const adjustment = {lower: 0, value: 0, upper: 320 * scale, page_size: 92 * scale};
        const bounds = (start, end) => rtl
            ? {x1: adjustment.upper - end * scale, x2: adjustment.upper - start * scale}
            : {x1: start * scale, x2: end * scale};
        const focus = (start, end, value = 0, page = adjustment.page_size) =>
            peripheralChipScrollValue(bounds(start, end), {...adjustment, value, page_size: page}, 12 * scale, rtl);
        assert(focus(235, 320) === 228 * scale, 'focus reveals the full last charging chip');
        assert(focus(0, 78, 228 * scale) === 0, 'focus scrolls back to the first chip');
        assert(focus(90, 155) === 75 * scale, 'an interior chip clears the trailing fade');
        assert(focus(90, 155, 77 * scale) === 77 * scale, 'focus leaves a visible chip in place');
        assert(focus(155, 260, 155 * scale) === 155 * scale, 'a chip wider than the viewport shows its leading edge');
        assert(focus(240, 320, 0, adjustment.upper) === 0, 'a fitting strip needs no scroll');
    }
}

const upower = {IsPresent: true, PowerSupply: false, State: 2, Percentage: 53,
    IconName: 'battery-good-symbolic'};
for (const [type, kind, icon] of [
    [5, 'mouse', 'input-mouse'], [6, 'keyboard', 'input-keyboard'], [8, 'phone', 'phone'],
    [10, 'tablet', 'input-tablet'], [12, 'gamepad', 'input-gaming'], [13, 'pen', 'input-tablet'],
    [14, 'touchpad', 'input-touchpad'], [17, 'headset', 'audio-headset'], [18, 'speaker', 'audio-speakers'],
    [19, 'headphones', 'audio-headphones'], [21, 'speaker', 'audio-speakers'], [0, 'other', 'bluetooth'],
]) {
    const entry = upowerPeripheral('id', {...upower, Type: type});
    assert(entry.kind === kind && entry.source === 'upower' && entry.name, `UPower Type ${type}: kind and fallback label`);
    assert(peripheralIcon(kind, () => true) === `${icon}-symbolic`, `${kind}: icon follows kind, even if UPower gives a battery glyph`);
}
for (const patch of [{Type: 1}, {Type: 2}, {Type: 3}, {IsPresent: false}, {PowerSupply: true}, {Percentage: NaN}])
    assert(upowerPeripheral('id', {...upower, Type: 5, ...patch}) === null, 'non-peripheral or unknown charge excluded');
assert(peripheralIcon('headset', () => false) === 'battery-symbolic', 'missing themed icon falls back');
for (const [level, percentage, label] of [[3, 15, 'Low'], [4, 5, 'Critical'], [6, 55, 'OK'], [7, 80, 'OK'], [8, 100, 'Full']]) {
    const entry = upowerPeripheral('id', {...upower, Percentage: 0, BatteryLevel: level});
    assert(entry.coarse && entry.percentage === percentage && peripheralBatteryText(entry) === label,
        `coarse UPower level ${level} gets a level label`);
}
const mouse = upowerPeripheral('mouse', {...upower, Type: 5, Model: ' Logitech Mouse ', Serial: 'A1', State: 5});
assert(mouse.name === 'Logitech Mouse' && mouse.charging && peripheralBatteryText(mouse) === '53%',
    'model name, pending charging, and precise charge');
const coarseMouse = upowerPeripheral('id', {...upower, Percentage: 20, BatteryLevel: 3, WarningLevel: 3});
const coarseLow = peripheralAlert(undefined, coarseMouse);
assert(coarseMouse.coarse && coarseMouse.percentage === 20 && coarseMouse.batteryLevel === 3 && coarseMouse.warning === 3 &&
    peripheralBatteryText(coarseMouse) === 'Low' && coarseLow.alert === 'low', 'UPower level 3 at 20% shows and alerts as low');
const coarseCritical = peripheralAlert(coarseLow, {...coarseMouse, batteryLevel: 4});
assert(coarseCritical.alert === 'critical', 'UPower level 4 at the same percentage alerts as critical');
const coarseRecovered = peripheralAlert(coarseCritical, {...coarseMouse, batteryLevel: 6});
assert(!coarseRecovered.low && !coarseRecovered.critical && peripheralAlert(coarseRecovered, coarseMouse).alert === 'low',
    'a normal UPower level rearms both coarse alerts');
for (const BatteryLevel of [0, 1, 2, 5, 9])
    assert(!upowerPeripheral('id', {...upower, BatteryLevel}).coarse, `UPower ${BatteryLevel} is not a coarse level`);
const bolt = {id: 'bolt', name: 'Keyboard', model: '', serial: 'B2'};
assert(mergePeripherals([mouse], [{...bolt, model: 'logitech mouse'}, {...bolt, serial: 'a1'}, bolt])
    .map(device => device.id).join() === 'mouse,bolt', 'UPower wins matching actual names or serials');
assert(mergePeripherals([upowerPeripheral('1', {...upower, Type: 6})], [bolt]).length === 2,
    'a fallback kind label is not a deduplication key');

const hex = text => Uint8Array.from(text.trim().split(/\s+/).map(byte => parseInt(byte, 16)));
const long = prefix => {
    const bytes = new Uint8Array(20);
    bytes.set(hex(prefix));
    return bytes;
};
const same = (a, b) => a.toString() === b.toString();
const root = hidppFeatureRequest(1, 0, 0, [0x10, 0x04]);
assert(same(root, long('11 01 00 09 10 04')), 'HID++ 2.0 root request: slot, software ID, and feature');
const battery = hidppFeatureRequest(1, 7, 1);
assert(same(battery, long('11 01 07 19')), 'Unified Battery status requests function 1');
const report = prefix => hidppReport(long(prefix));
assert(hidppReply(report('11 01 07 1b 0e 02 00 00'), battery) === null, 'ignores another software ID');
assert(hidppReply(report('11 02 07 19 0e 02 00 00'), battery) === null, 'ignores another slot');
assert(hidppReply(report('11 01 ff 07 19 09'), battery).error === 9, 'matches HID++ 2.0 errors to their request');
assert(hidppReport(hex('11 01 00 09 01')) === null, 'rejects truncated reports');
const unified = hidppReply(report('11 01 07 19 0e 02 00 00'), battery).params;
assert(hidppBatteryReading(0x1004, unified).percentage === 14, '0x1004 state of charge');
const event = report('11 01 07 00 00 01 00 00');
assert(hidppReply(event, battery) === null && event.address === 0 &&
    hidppBatteryReading(0x1004, event.params, {stateOfCharge: false}).percentage === 5,
'0x1004 software-ID-zero event carries a coarse critical level');
assert(hidppBatteryReading(0x1004, hex('00 02 02 01'), {stateOfCharge: false}).charging, '0x1004 slow charging');
assert(hidppBatteryReading(0x1004, hex('00 01 00 00')).percentage === 0, 'a precise zero stays zero');
assert(hidppBatteryReading(0x1004, hex('00 02 00 00'), {stateOfCharge: null}).percentage === 15,
    'if capabilities timed out, a coarse level takes precedence over a zero reading');
assert(!hidppBatteryReading(0x1004, hex('00 00 04 00')), 'a Unified Battery charging error is not a zero reading');
const status = report('11 02 05 00 35 23 00');
assert(hidppBatteryReading(0x1000, status.params).percentage === 53, '0x1000 discharging broadcast');
const recharging = hidppBatteryReading(0x1000, hex('00 00 04'), {lastPercentage: 53});
assert(recharging.charging && recharging.percentage === 53, '0x1000 retains the previous reading if charging percentage is unknown');
assert(hidppBatteryReading(0x1000, hex('00 00 03')).percentage === 100, '0x1000 charge complete');
for (const [percentage, label, alert] of [[10, 'Critical', 'critical'], [20, 'Low', 'low'], [30, 'OK', null], [81, 'Full', null]]) {
    const levelOnly = hidppBatteryReading(0x1000, [percentage, 0, 0], {stateOfCharge: false});
    assert(levelOnly.coarse && peripheralBatteryText(levelOnly) === label && peripheralAlert(undefined, levelOnly).alert === alert,
        `0x1000 level-only reading ${percentage} maps to ${label}`);
}
const voltage = hidppBatteryReading(0x1001, hex('0e 71 88'));
assert(voltage.percentage === 15 && voltage.charging, '0x1001 maps 3697 mV to 15% and recognizes fast charging');
assert(hidppBatteryReading(0x1001, hex('0d 00 00')).percentage === 0 &&
    hidppBatteryReading(0x1001, hex('10 5a 81')).percentage === 100, 'voltage thresholds at the ends of the curve');

const pairing = boltRegisterRequest(0x51);
assert(same(pairing, hex('10 ff 83 b5 51 00 00')), 'Bolt pairing register read uses a short receiver request');
const paired = hidppReply(report('11 ff 83 b5 51 01 37 b0 01 02 03 04'), pairing);
const info = boltPairingInfo(paired.params, 1);
assert(info.kind === 'keyboard' && info.wpid === 0xb037 && info.serial === '01020304', 'pairing kind, WPID and serial offsets');
assert(!hidppReply(report('11 ff 83 b5 52 01 37 b0 01 02 03 04'), pairing), 'rejects another subregister');
assert(hidppReply(hidppReport(hex('10 ff 8f 83 b5 02 00')), pairing).error === 2, 'HID++ 1.0 empty slot reply');
const nameRequest = boltRegisterRequest(0x61, 1);
assert(same(nameRequest, hex('10 ff 83 b5 61 01 00')), 'Bolt codename request has a chunk selector');
const first = hidppReply(report('11 ff 83 b5 61 01 0e 4d 58 20 41 6e 79 77 68 65 72 65 20 33'), nameRequest).params;
const second = report('11 ff 83 b5 61 02 53').params;
assert(!hidppReply(report('11 ff 83 b5 61 02 53'), nameRequest), 'ignore a different codename chunk');
assert(boltPairingName(first).remaining === 1 && boltPairingName(first, second).name === 'MX Anywhere 3S',
    'Bolt codename continues after byte 13');
assert(boltPairingName(first, hex('61 02 53 00 ff')).name === 'MX Anywhere 3S', 'Bolt name ends at the reported length');
assert(boltConnection(hidppReport(hex('10 01 41 10 01 37 b0'))).connected &&
    !boltConnection(hidppReport(hex('10 01 41 10 41 37 b0'))).connected, '0x41 link bit marks connect and disconnect');
assert(boltConnection(hidppReport(hex('10 01 40 02 00 00 00'))).unpaired, '0x40 unpaired removes the slot');
assert(!boltConnection(report('11 01 41 10 01 37 b0')), 'a long feature event does not look like a receiver connection');
assert(hasHidppReports(hex('06 00 ff 09 01 a1 01 85 10 95 06 75 08 81 00 91 00 c0 06 00 ff 85 11')) &&
    !hasHidppReports(hex('05 01 85 10 85 11')) && !hasHidppReports(hex('06 00 ff 85 10')),
'descriptor must advertise both short and long reports on the vendor page');

let readingReady;
const freshReading = new Promise(resolve => { readingReady = resolve; });
const receiver = new BoltReceiver('/dev/hidraw-test', readingReady, () => {});
const requests = [];
let batteryReads = 0;
receiver._request = async (bytes, active) => {
    assert(active(), 'a Bolt command is queued for an active receiver or slot');
    requests.push(bytes);
    if (same(bytes, hex('10 ff 81 00 00 00 00')))
        return {params: hex('12 0a 34')};
    if (same(bytes, pairing))
        return paired;
    if (same(bytes, root))
        return {params: hex('07')};
    if (same(bytes, hidppFeatureRequest(1, 7, 0)))
        return {params: hex('00 02')};
    if (same(bytes, battery) && ++batteryReads === 2)
        return {params: unified};
    return null;
};
await receiver._enableWirelessNotifications();
assert(requests.length === 2 && same(requests[1], hex('10 ff 80 00 12 0b 34')),
    'Bolt enables wireless notifications while preserving the other register bits');
const slot = {version: 0};
receiver._slots.set(1, slot);
await receiver._refresh(1, slot, () => true);
assert(batteryReads === 1 && !receiver.devices.length, 'an asleep Bolt device times out on its first battery request');
receiver._receive(hex('10 01 41 10 01 37 b0'));
let retryTimeout;
try {
    const timedOut = new Promise(resolve => {
        retryTimeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 3000, () => {
            retryTimeout = 0;
            resolve();
            return GLib.SOURCE_REMOVE;
        });
    });
    await Promise.race([freshReading, timedOut]);
    assert(batteryReads === 2 && receiver.devices[0]?.percentage === 14 && !receiver.devices[0].stale,
        'the next 0x41 connect event re-reads the battery and publishes a fresh value');
} finally {
    if (retryTimeout)
        GLib.source_remove(retryTimeout);
    receiver.stop();
}

const levelReceiver = new BoltReceiver('/dev/hidraw-test', () => {}, () => {});
let capabilityReads = 0;
levelReceiver._request = async bytes => {
    if (same(bytes, pairing))
        return paired;
    if (same(bytes, root))
        return {params: hex('00')};
    if (same(bytes, hidppFeatureRequest(1, 0, 0, [0x10, 0x00])))
        return {params: hex('05')};
    if (same(bytes, hidppFeatureRequest(1, 5, 1))) {
        capabilityReads++;
        return {params: hex('64 04')}; // Plenty of levels, but no mileage flag.
    }
    if (same(bytes, hidppFeatureRequest(1, 5, 0)))
        return {params: hex('14 00 00')};
    return null;
};
try {
    const levelSlot = {version: 0};
    levelReceiver._slots.set(1, levelSlot);
    await levelReceiver._refresh(1, levelSlot, () => true);
    await levelReceiver._refresh(1, levelSlot, () => true);
    const levelOnly = levelReceiver.devices[0];
    assert(capabilityReads === 1 && levelOnly?.coarse && peripheralBatteryText(levelOnly) === 'Low' &&
        peripheralAlert(undefined, levelOnly).alert === 'low', '0x1000 reads capabilities once and reports 20 as coarse low');
    levelReceiver._receive(long('11 01 05 00 0a 00 00'));
    assert(peripheralBatteryText(levelReceiver.devices[0]) === 'Critical', '0x1000 broadcasts also use cached capabilities');
} finally {
    levelReceiver.stop();
}

let state;
const reading = (percentage, expected, extra = {}) => {
    state = peripheralAlert(state, {percentage, ...extra});
    assert(state.alert === expected, `charge ${percentage}: expected ${expected}, got ${state.alert}`);
};
reading(14, 'low');
reading(15, null);
reading(20, null);
reading(14, null);
reading(5, 'critical');
reading(10, null);
reading(5, null);
reading(11, null);
reading(4, 'critical');
reading(21, null);
reading(14, 'low');
reading(13, null, {charging: true});
reading(12, 'low');
reading(3, null, {stale: true});
reading(3, 'critical');
reading(50, null, {stale: true});
reading(3, null);
state = undefined;
reading(5, 'critical', {coarse: true});
reading(15, null, {coarse: true});
state = undefined;
reading(15, 'low', {coarse: true});
reading(5, 'critical', {coarse: true});
state = undefined;
reading(4, null, {charging: true});
reading(4, 'critical');
state = undefined;
reading(4, null, {stale: true});
reading(4, 'critical');

const plugged = {id: 'hidpp_battery_0', kind: 'mouse', model: 'Logitech Mouse', serial: 'A1', percentage: 14};
const replugged = {...plugged, id: 'hidpp_battery_1'};
const alertStates = new Map([[peripheralAlertKey(plugged, [plugged]), peripheralAlert(undefined, plugged)]]);
assert(peripheralAlertKey(replugged, [replugged]) === 'mouse:A1' &&
    !peripheralAlert(alertStates.get(peripheralAlertKey(replugged, [replugged])), replugged).alert,
'replugging at the same charge keeps the discharge state across path changes');
assert(peripheralAlertKey({...plugged, serial: ''}, [plugged]) === 'mouse:Logitech Mouse' &&
    peripheralAlertKey({...plugged, serial: '', model: ''}, [plugged]) === plugged.id, 'alert keys fall back to model, then id');
const sameModel = [{...plugged, serial: ''}, {...replugged, serial: ''}];
for (const device of sameModel) {
    const key = peripheralAlertKey(device, sameModel);
    const firstAlert = peripheralAlert(alertStates.get(key), device);
    assert(key === device.id && firstAlert.alert === 'low', 'identical serial-less mice each get their first low alert');
    alertStates.set(key, firstAlert);
}

for (const [warnings, expected] of [
    [[1, 3, 4, 1, 3, 4], [null, 'low', 'critical', null, null, 'critical']],
    [[1, 4, 1, 4], [null, 'critical', null, null]],
    [[3, 3], ['low', null]],
]) {
    const notified = new Map();
    for (const [i, warning] of warnings.entries()) {
        assert(gsdPowerWarning(notified, {serial: 'A', warning}) === expected[i],
            `gsd warning sequence ${warnings}: step ${i + 1} sounds ${expected[i]}`);
    }
}

const notified = new Map();
for (const warning of [0, 1, undefined])
    assert(gsdPowerWarning(notified, {serial: 'A', warning}) === null && !notified.size,
        `gsd warning ${warning} is silent and leaves the table empty`);
assert(gsdPowerWarning(notified, {serial: 'A', warning: 5}) === null && notified.get('A') === 5,
    'gsd stores action level without playing a peripheral sound');
assert(gsdPowerWarning(notified, {serial: 'A', warning: 4}) === null && notified.get('A') === 4,
    'a critical warning after action is silent and replaces the stored level');
assert(gsdPowerWarning(notified, {serial: 'B', warning: 4}) === 'critical' && notified.get('B') === 4,
    'gsd debounces different serials independently');

const serialLess = new Map();
const deviceA = {id: 'a', serial: ''};
const deviceB = {id: 'b'};
for (const [device, warning, expected] of [
    [deviceA, 3, 'low'], [deviceB, 3, null], [deviceB, 4, 'critical'], [deviceA, 3, null], [deviceB, 4, 'critical'],
]) {
    assert(gsdPowerWarning(serialLess, {...device, warning}) === expected &&
        serialLess.size === 1 && serialLess.get('') === warning,
    `serial-less device ${device.id} shares the gsd debounce entry at warning ${warning}`);
}

const previousLow = {low: true, critical: false};
const previousCritical = {low: true, critical: true};
for (const [previous, device, gsdLevel, alert, sound] of [
    [undefined, {percentage: 14}, null, 'low', true],
    [previousLow, {percentage: 10}, 'low', 'low', false],
    [previousLow, {percentage: 5}, 'critical', 'critical', false],
    [previousLow, {percentage: 5}, null, 'critical', true],
    [undefined, {percentage: 9}, 'low', 'low', false],
    [previousCritical, {percentage: 10}, 'low', 'critical', false],
    [previousLow, {percentage: 5, charging: true}, 'critical', null, false],
    [undefined, {percentage: 5, stale: true}, 'critical', null, false],
]) {
    const decision = peripheralAlertDecision(previous, device, gsdLevel);
    assert(decision.alert === alert && decision.sound === sound &&
        decision.low === !!alert && decision.critical === (alert === 'critical'),
    `at ${device.percentage}% with gsd ${gsdLevel}, expect ${alert} and sound ${sound}`);
}

const dischargeWarnings = new Map();
let dischargeState;
let previousWarning;
for (const [percentage, warning, charging, alert] of [
    [30, 1, false, null], [14, 3, false, 'low'], [9, 3, false, null], [5, 4, false, 'critical'],
    [50, 1, true, null], [14, 3, false, 'low'], [5, 4, false, 'critical'],
]) {
    const device = {serial: 'A', percentage, warning, charging};
    const gsdLevel = previousWarning === warning ? null : gsdPowerWarning(dischargeWarnings, device);
    previousWarning = warning;
    dischargeState = peripheralAlertDecision(dischargeState, device, gsdLevel);
    const soundSources = Number(dischargeState.sound) + Number(!!gsdLevel);
    assert(dischargeState.alert === alert && soundSources === Number(!!alert),
        `discharge at ${percentage}% expects ${alert} with ${alert ? 'one sound' : 'silence'}`);
}

const gsd = (title, app = 'gnome-power-panel.desktop', icon = 'battery-low-symbolic') =>
    ({title, source: {_appId: app}, gicon: {get_names: () => [icon]}});
for (const [title, kind] of [['Mouse battery low', 'mouse'], ['Keyboard battery low', 'keyboard'],
    ['Touchpad battery low', 'touchpad'], ['Headset is low on power', 'other'], ['Headset battery low', 'other'],
    ['Bluetooth device battery low', 'other'], ['A connected device is low on power', 'other'],
    ['Connected device battery is low', 'other']])
    assert(peripheralPowerBatteryKind(gsd(title)) === kind, `classify gsd-power duplicate: ${title}`);
for (const title of ['Battery low', 'Battery is low', 'Battery is critically low', 'Laptop battery low',
    'UPS low', 'UPS Discharging', 'UPS is Empty', 'Battery is Empty'])
    assert(!peripheralPowerBatteryKind(gsd(title)), `preserve host or UPS warning: ${title}`);
assert(peripheralPowerBatteryKind(gsd('Mouse battery low', 'gsd-power', 'battery-caution')) &&
    peripheralPowerBatteryKind(gsd('Mouse battery low', 'org.gnome.SettingsDaemon.Power', 'battery-action-symbolic')) &&
    !peripheralPowerBatteryKind(gsd('Mouse battery low', 'some-app')) &&
    !peripheralPowerBatteryKind(gsd('Mouse battery low', 'gsd-power', 'system-suspend-symbolic')),
'suppression requires both the power source and a warning icon');
const translated = Gettext.dgettext('gnome-settings-daemon', 'Mouse battery low');
assert(peripheralPowerBatteryKind(gsd(translated)) === 'mouse' &&
    !peripheralPowerBatteryKind(gsd(translated, 'some-app')), 'translated gsd titles resolve to the original device kind');
assert(notificationSound({_andromedaSilent: true, urgency: 1, source: {policy: {enableSound: true}}},
    {notificationSounds: true, eventSounds: true, showBanners: true}) === null,
'the generic notification sound stays silent for replacement banners');

print(`peripheral battery: ${checks} checks passed`);
