// Run with: gjs -m tools/firmware-updates-test.js
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {FIRMWARE_CATALOG_INTERVAL, FIRMWARE_DBUS, FIRMWARE_PATH, firmwareAboutSubtitle, firmwareCatalogNeedsRefresh,
    firmwareCheckedText, firmwareCheckTime, firmwareConfirmText, firmwareDailyDue, firmwareDeviceIcon, firmwareDeviceProblemText, firmwareDeviceSubtitle,
    firmwareDeviceSupported, firmwareDeviceUpdateInProgress, firmwareFailureDetails, firmwareFailureText, firmwareInstalledText, firmwareNotificationDecision,
    firmwareNotificationText, firmwareOfflineText, firmwareProgress, firmwareReconnectText, firmwareReleaseNotes,
    firmwareReleaseTitle, firmwareReplyRows, firmwareSystemBatteryText, firmwareSystemPowerTooLow, firmwareUpdatingTitle, firstFirmwareUpgrade,
    gnomeSoftwareHasCriticalFirmwareNotice, isNoFirmwareUpgradesError, rememberFirmwareUpdates,
    sortFirmwareUpdates} from '../lib/firmwareUpdates.js';

let checks = 0;
function assert(ok, description) {
    if (!ok)
        throw new Error(description);
    checks++;
}

const device = {DeviceId: 'mouse', Name: 'Mouse <b>& Co', Vendor: 'Andromeda', Version: '1.0', Flags: 34};
assert(firmwareDeviceSupported(device), 'a named external, supported, updatable device counts');
for (const [patch, reason] of [
    [{DeviceId: undefined}, 'missing ID'], [{Name: ''}, 'missing name'], [{Name: '  '}, 'blank name'],
    [{Flags: 35}, 'internal'], [{Flags: 290, Name: 'SBAT'}, 'needs reboot (SBAT)'],
    [{Flags: 131106}, 'needs shutdown'], [{Flags: 2}, 'unsupported'], [{Flags: undefined}, 'missing flags'],
    [{Flags: 32, Problems: 0}, 'not updatable and no problem'],
    [{Flags: 0, Problems: 1}, 'unsupported even with a problem'],
    [{Flags: 4503599627370498}, 'unsupported webcam with a flag above bit 32'],
])
    assert(!firmwareDeviceSupported({...device, ...patch}), `excludes ${reason}`);
assert(firmwareDeviceSupported({...device, Flags: 32, Problems: 4}), 'a supported device with a problem counts');
assert(firmwareDeviceSupported({...device, Flags: 2 ** 52 + 34}), 'retains low flags above bit 32');
assert(firmwareDeviceSupported({...device, Flags: (1n << 63n) + 34n}), 'accepts exact 64-bit flags');
assert(!firmwareDeviceSupported({...device, Flags: String((1n << 63n) + 35n)}), 'accepts decimal 64-bit flags');
const uint64Reply = GLib.Variant.parse(new GLib.VariantType('(aa{sv})'),
    "([{'DeviceId': <'internal'>, 'Name': <'System Firmware'>, 'Flags': <uint64 197032573957375297>}, " +
    "{'Type': <uint32 1>, 'Flags': <uint64 0>, 'ModificationTime': <uint64 18446744073709551615>}],)", null, null);
const [firmware, disabledRemote] = firmwareReplyRows(uint64Reply, ['DeviceId', 'Name', 'Flags', 'Type', 'ModificationTime']);
assert(firmware.Flags === '197032573957375297' && !firmwareDeviceSupported(firmware),
    'preserve the exact flags of real internal firmware');
assert(disabledRemote.ModificationTime === '18446744073709551615' &&
    !firmwareCatalogNeedsRefresh([disabledRemote], 200000, {online: true, metered: false}),
    'preserve the exact modification time of a disabled remote');
assert(firmwareDailyDue(200000, 0) === 200000 && firmwareDailyDue(200000, 200001) === 200000 &&
    firmwareDailyDue(200000, 199000) === 199000 + FIRMWARE_CATALOG_INTERVAL, 'daily deadline and backwards clock');
assert(firmwareDeviceIcon({...device, Icon: ['missing', 'input-mouse-symbolic']}, name => name !== 'missing') ===
    'input-mouse-symbolic' && firmwareDeviceIcon(device) === 'media-removable-symbolic', 'first available icon and fallback');

for (const error of ['NothingToDo', 'NotSupported'])
    assert(isNoFirmwareUpgradesError(`${FIRMWARE_DBUS}.${error}`), `${error} means no upgrades`);
assert(!isNoFirmwareUpgradesError(`${FIRMWARE_DBUS}.NotFound`) && !isNoFirmwareUpgradesError('NothingToDo'),
    'unplugged devices and unrelated errors stay distinct');
const critical = {device, release: {AppstreamId: 'com.example.Mouse', Version: '1.2', Urgency: 4}};
const high = {device: {...device, Name: 'Desk Dock'}, release: {Version: '2.0', Urgency: 3}};
const other = {device: {Name: 'Headset', DeviceId: 'headset', Flags: 34}, release: {Version: '3.1', Urgency: 4}};
const normal = {device: {...device, Name: 'Adapter'}, release: {Version: '1.1'}};
assert(firstFirmwareUpgrade([high.release, critical.release]) === high.release && firstFirmwareUpgrade([]) === null,
    'the first release wins even when a later release is critical');
const mixed = [high, critical, normal, other];
assert(sortFirmwareUpdates(mixed).map(({device: {Name}}) => Name).join() === 'Headset,Mouse <b>& Co,Adapter,Desk Dock' &&
    mixed[0] === high, 'critical first, then name within each group, without mutating the list');

for (const [count, updates, state, expected] of [
    [0, [], 'checking', 'Checking…'], [0, [], 'failed', "Couldn't check for updates"],
    [0, [], 'ready', 'No supported devices'], [2, [], 'ready', 'Up to date'],
    [2, [high], 'ready', '1 update available'], [2, [high, normal], 'ready', '2 updates available'],
    [2, [critical], 'ready', '1 critical update for Mouse <b>& Co'],
    [2, [high, critical], 'ready', '1 critical update for Mouse <b>& Co'],
    [2, [critical, other], 'ready', '2 critical updates'],
])
    assert(firmwareAboutSubtitle(count, updates, state) === expected, `About subtitle: ${expected}`);

for (const [fields, release, expected] of [
    [device, critical.release, 'Andromeda · 1.0 → 1.2'], [device, null, 'Andromeda · 1.0'],
    [{Version: '1.0'}, critical.release, '1.0 → 1.2'], [{Vendor: 'Andromeda'}, critical.release, 'Andromeda · 1.2'],
    [device, {}, 'Andromeda · 1.0'], [{Vendor: 'Andromeda'}, null, 'Andromeda'],
    [{Version: '1.0'}, null, '1.0'], [{}, null, ''],
])
    assert(firmwareDeviceSubtitle(fields, release) === expected, `uses only present vendor and versions: ${expected}`);
assert(firmwareReleaseTitle(critical.release) === "What's new in 1.2", 'release heading');
assert(firmwareReleaseNotes({Description: '<p>Fast &amp; <b title="a > b">quiet</b>.</p><!-- hidden -->' +
    '<ul><li>Mouse &lt;b&gt;<ol><li>Fix &#49;</li><li>Fix &#x32;</li></ol></li><li>Headset &quot;A&quot;</li></ul>' +
    '<p>More &apos;details&apos; &amp;lt;.</p>'}) ===
    'Fast & quiet.\n\n• Mouse <b>\n  1. Fix 1\n  2. Fix 2\n• Headset "A"\n\nMore \'details\' &lt;.',
'release notes retain nested lists and decode entities once, with markup rendered as text');
assert(firmwareReleaseNotes({}) === '', 'missing notes are empty');
assert(firmwareCheckedText('today at 9:12 AM') === 'Checked today at 9:12 AM' && firmwareCheckedText('') === '',
    'only show a time after checking');
const localDate = GLib.DateTime.new_local(2026, 12, 13, 21, 12, 0);
const earlier = localDate.add_days(-2);
assert(firmwareCheckTime(localDate, localDate, '%H:%M') === 'today at 21:12' &&
    firmwareCheckTime(localDate.add_days(-1), localDate, '%-I:%M %p') === `yesterday at ${localDate.format('%-I:%M %p')}` &&
    firmwareCheckTime(earlier, localDate, '%H:%M') === `${earlier.format('%x')} at 21:12`,
'last check uses local dates and the selected clock format');
assert(firmwareOfflineText('yesterday at 6:40 PM') === "You're offline. This list is from yesterday at 6:40 PM.",
    'offline banner');
assert(firmwareOfflineText('') === "You're offline.", 'offline banner with no earlier check');
assert(firmwareSystemPowerTooLow([{Problems: 5}]) && !firmwareSystemPowerTooLow([device]), 'system battery problem bit');
assert(firmwareDeviceUpdateInProgress({Problems: 512 + 4}) && !firmwareDeviceUpdateInProgress({Problems: 4}),
    'an update in progress identifies the device to follow');
assert(firmwareSystemBatteryText(10) === 'Plug in your computer to install updates. The battery needs to be above 10%.',
    'system battery banner');
for (const [Problems, BatteryThreshold, expected] of [
    [4, 22, 'Charge this device to 22% or more first.'], [16, 0, 'Plug in your computer to install this update.'],
    [2, 0, "Can't be updated right now."], [4, undefined, "Can't be updated right now."], [0, 0, ''], [1, 0, ''],
])
    assert(firmwareDeviceProblemText({Problems, BatteryThreshold}) === expected, `device problem ${Problems}`);

const now = 200000;
const due = {Type: 1, Flags: 1, ModificationTime: now - FIRMWARE_CATALOG_INTERVAL};
const stale = {...due, ModificationTime: due.ModificationTime - 1};
const network = {online: true, metered: false};
assert(!firmwareCatalogNeedsRefresh([due], now, network), 'catalog must be older than a day');
assert(firmwareCatalogNeedsRefresh([due, stale], now, network), 'an enabled stale download remote qualifies');
assert(firmwareCatalogNeedsRefresh([{Type: 1, Enabled: true}], now, network), 'an enabled remote without metadata needs refresh');
for (const ModificationTime of [now + 1, '18446744073709551615', Number('18446744073709551615')])
    assert(firmwareCatalogNeedsRefresh([{...due, ModificationTime}], now, network), 'future or missing catalog time needs refresh');
for (const remote of [{...stale, Flags: 2}, {...stale, Type: 2}, {...stale, Type: 3}, {...due, ModificationTime: now}])
    assert(!firmwareCatalogNeedsRefresh([remote], now, network), 'ignore disabled, non-download or fresh remotes');
assert(!firmwareCatalogNeedsRefresh([stale], now, {...network, metered: true}) &&
    !firmwareCatalogNeedsRefresh([stale], now, {...network, online: false}), 'skip automatic refresh on metered or offline connections');

const warning = firmwareConfirmText(device);
assert(warning.title === 'Update Mouse <b>& Co?' &&
    warning.body === 'It stops working until the update finishes. Keep it plugged in and your computer on.', 'confirm warning');
assert(firmwareConfirmText({...device, Flags: 2 ** 52 + 2 ** 29 + 34}).body ===
    'You can keep using it during the update. Keep it plugged in and your computer on.', 'usable-during-update warning');
assert(firmwareUpdatingTitle(device) === 'Updating Mouse <b>& Co', 'install title preserves the plain device name');
for (const [status, label] of [[8, 'Downloading'], [5, 'Installing'], [10, 'Installing'],
    [6, 'Checking'], [4, 'Restarting the device'], [11, 'Waiting for permission']])
    assert(firmwareProgress(status, 0).label === label && firmwareProgress(status, 0).percentage === null,
        `${label} pulses without a percentage`);
const writing = firmwareProgress(5, 62);
const pulsing = firmwareProgress(5, 0, writing);
assert(pulsing.percentage === null && firmwareProgress(10, 11, pulsing).percentage === 62 &&
    firmwareProgress(6, 11, writing).percentage === 11, 'keep the maximum within a label, even across a pulse');

const request = {DeviceId: device.DeviceId, RequestKind: 2, UpdateMessage: '<b>Do this & that</b>'};
for (const AppstreamId of ['org.freedesktop.fwupd.request.remove-replug', 'org.freedesktop.fwupd.replug-install',
    'org.freedesktop.fwupd.replug-power']) {
    const reconnect = firmwareReconnectText(device, {...request, AppstreamId});
    assert(reconnect.title === 'Reconnect your device' &&
        reconnect.body === 'Unplug Mouse <b>& Co, then plug it back in to finish the update.', 'known reconnect request');
}
const generic = firmwareReconnectText(device, request);
assert(generic.title === 'Your device needs you' && generic.body === request.UpdateMessage, 'other request uses raw text');
assert(!firmwareReconnectText(device, {...request, DeviceId: 'other'}), 'ignore a request for another device');
const post = {...request, RequestKind: 1};
assert(!firmwareReconnectText(device, post) && firmwareInstalledText(device, critical.release, post).body === request.UpdateMessage,
    'a post-install request replaces only the completion message');
const installed = firmwareInstalledText(device, critical.release, {...post, DeviceId: 'other'});
assert(installed.title === 'Update installed' && installed.body === 'Mouse <b>& Co now has version 1.2.', 'completion text');
assert(firmwareFailureText('offline') === 'Check your connection and try again.' &&
    firmwareFailureText('system-power-too-low', device, 10) === firmwareSystemBatteryText(10) &&
    firmwareFailureText('power-too-low', {BatteryThreshold: 22}) === 'Charge this device to 22% or more first.' &&
    firmwareFailureText('require-ac-power') === 'Plug in your computer to install this update.' &&
    firmwareFailureText('other') === 'Unplug the device, plug it back in and try again.', 'failure text for each cause');
assert(firmwareFailureDetails(device, critical.release, 'Write failed') === 'Mouse <b>& Co\n1.0 → 1.2\nWrite failed',
    'copied details include device, versions and fwupd error');

const prior = rememberFirmwareUpdates([], [critical, other]);
assert(prior.join() === 'com.example.Mouse:1.2,headset:3.1', 'use AppStream IDs with device ID fallback');
assert(firmwareNotificationDecision([critical, other, high], prior, false).pending.length === 0 &&
    !firmwareNotificationDecision([critical, other, high], prior, false).withdraw, 'do not re-notify or withdraw remaining critical updates');
assert(firmwareNotificationDecision([high], [], false).withdraw, 'high urgency alone withdraws the notice');
const newer = {...critical, release: {...critical.release, Version: '1.3'}};
assert(firmwareNotificationDecision([newer], prior, false).pending[0] === newer, 'notify again for a newer version');
const history = Array.from({length: 50}, (_, i) => `old:${i}`);
const capped = rememberFirmwareUpdates([...history, prior[0]], [critical, other]);
assert(capped.length === 50 && capped[0] === 'old:2' && capped.slice(-2).join() === prior.join(),
    'keep only the newest fifty distinct entries');

const software = {appId: 'org.gnome.Software', id: 'updates-available'};
assert(!gnomeSoftwareHasCriticalFirmwareNotice([{...software, title: 'Updates Available'}]), 'ordinary Software notice is allowed');
for (const title of ['Critical Updates Ready to Install', 'Critical Updates Available to Download']) {
    const blocked = gnomeSoftwareHasCriticalFirmwareNotice([{...software, title: `Translated ${title}`}],
        (domain, text) => domain === 'gnome-software' ? `Translated ${text}` : text);
    assert(blocked && !firmwareNotificationDecision([newer], prior, blocked).pending.length &&
        !firmwareNotificationDecision([newer], prior, blocked).withdraw, 'matching translated Software notice suppresses posting');
    assert(!gnomeSoftwareHasCriticalFirmwareNotice([{...software, title, id: 'other'}]) &&
        !gnomeSoftwareHasCriticalFirmwareNotice([{...software, title, appId: 'other'}]), 'require both Software identifiers');
}
const one = firmwareNotificationText([critical]);
const two = firmwareNotificationText([critical, other]);
assert(one.title === 'Critical firmware update' && one.body === 'Version 1.2 is available for your Mouse <b>& Co.',
    'single notification uses the unmodified name');
assert(two.title === 'Critical firmware updates' && two.body === 'Updates are available for 2 of your devices.',
    'plural notification');

const fake = Gio.File.new_for_uri(import.meta.url).get_parent().get_child('fake-fwupd.py').get_path();
const control = 'org.andromeda.FakeFwupd';
const properties = 'org.freedesktop.DBus.Properties';
const variant = (signature, value) => new GLib.Variant(signature, value);

function lineFrom(process) {
    const stream = new Gio.DataInputStream({base_stream: process.get_stdout_pipe(), close_base_stream: false});
    return stream.read_line_utf8(null)[0];
}

async function expectDbusError(promise, name) {
    let remoteError;
    try {
        await promise;
    } catch (error) {
        remoteError = Gio.DBusError.get_remote_error(error);
    }
    assert(remoteError === `${FIRMWARE_DBUS}.${name}`, `expected D-Bus error ${name}, got ${remoteError}`);
}

function testFakeWithoutSocket() {
    const script = String.raw`
import json
import runpy
import sys
from pathlib import Path

fixture = runpy.run_path(sys.argv[1])
GLib = fixture['GLib']
node = fixture['Gio'].DBusNodeInfo.new_for_xml(fixture['XML'])
assert node.lookup_interface(fixture['NAME']).lookup_method('Install').in_args[1].signature == 'h'
signals = []

class Connection:
    def emit_signal(self, _destination, path, interface, name, args):
        signals.append((interface, name, args.unpack() if args is not None else ()))

class Invocation:
    result = None
    error = None

    def return_value(self, result):
        self.result = result.unpack() if result is not None else ()

    def return_dbus_error(self, name, message):
        self.error = name, message

fake = fixture['FakeFwupd'](Connection(), Path('/fixture/empty.cab'))
upgrade = {'Version': '2.0', 'Urgency': 4}
scenario = {'devices': [{'DeviceId': 'dock', 'Name': 'Dock', 'Version': '1.0', 'Flags': 2**52 + 34}],
            'releases': {'dock': [upgrade]}, 'battery': {'BatteryThreshold': 22}, 'install': {'stepMs': 1},
            'request': {'AppstreamId': 'org.freedesktop.fwupd.replug-power', 'UpdateMessage': 'Reconnect'}}

def call(method, args=None, signature='()', sender=':1.1'):
    reply = Invocation()
    fake.method_call(None, sender, '/', fixture['NAME'], method, GLib.Variant(signature, args or ()), reply)
    return reply

def install(error=None):
    current = scenario | {'install': {'stepMs': 1} | ({'error': error} if error else {})}
    assert call('SetScenario', (json.dumps(current),), '(s)').result == ()
    reply = call('Install', ('dock', 0, {}), '(sha{sv})')
    assert call('GetDevices').result[0][0]['Status'] == 11
    while fake.install_source:
        GLib.MainContext.default().iteration(True)
    return reply

fake.set_scenario(scenario)
assert call('GetDevices').result[0][0]['Flags'] == 2**52 + 34
assert call('GetUpgrades', ('dock',), '(s)').result[0][0]['Locations'] == ['file:///fixture/empty.cab']
assert call('GetRemotes').result[0][0]['Type'] == 3
assert fake.get_property(None, None, '/', fixture['NAME'], 'BatteryThreshold').unpack() == 22
assert install().result == () and call('GetDevices').result[0][0]['Version'] == '2.0'
assert call('GetUpgrades', ('dock',), '(s)').error[0].endswith('.NothingToDo')
assert any(name == 'DeviceRequest' and args[0]['DeviceId'] == 'dock' for _, name, args in signals)
assert any(name == 'PropertiesChanged' and args[1].get('Percentage') == 62 for _, name, args in signals)
for error in ('Write', 'AuthFailed'):
    assert install(error).error[0].endswith('.' + error)
    assert call('GetDevices').result[0][0]['Version'] == '1.0'
assert call('SetScenario', ('{}',), '(s)').result == () and any(name == 'DeviceRemoved' for _, name, _ in signals)
assert call('GetDevices').error[0].endswith('.NothingToDo')
fake.set_scenario(scenario | {'devices': [dict(scenario['devices'][0], Problems=4)]})
assert call('GetUpgrades', ('dock',), '(s)').error[0].endswith('.NothingToDo')
assert call('SetFeatureFlags', (656,), '(t)').result == ()
assert call('GetUpgrades', ('dock',), '(s)').result[0][0]['Version'] == '2.0'
assert call('GetUpgrades', ('dock',), '(s)', sender=':1.2').error[0].endswith('.NothingToDo')
`;
    Gio.Subprocess.new(['python3', '-I', '-c', script, fake], Gio.SubprocessFlags.NONE).wait_check(null);
    print('Fake fwupd scenario and install checks passed without a bus socket');
}

async function testFake() {
    const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE});
    for (const address of [null, 'unix:path=/run/dbus/system_bus_socket', 'unix:path=/var/run/dbus/system_bus_socket']) {
        if (address)
            launcher.setenv('DBUS_SYSTEM_BUS_ADDRESS', address, true);
        else
            launcher.unsetenv('DBUS_SYSTEM_BUS_ADDRESS');
        const refused = launcher.spawnv([fake]);
        const [, , errors] = refused.communicate_utf8(null, null);
        assert(!refused.get_successful() && errors.includes('private D-Bus socket'), 'fake refuses a missing or real bus');
    }

    const directory = Gio.File.new_for_path(GLib.dir_make_tmp('andromeda-fwupd-bus-XXXXXX'));
    const socket = directory.get_child('bus');
    let daemon, service, bus;
    try {
        daemon = Gio.Subprocess.new(['dbus-daemon', '--session', '--nofork', '--print-address=1',
            `--address=unix:path=${socket.get_path()}`], Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE);
        const address = lineFrom(daemon);
        if (!address) {
            const [, , errors] = daemon.communicate_utf8(null, null);
            if (errors.includes('Failed to bind socket') && /Operation not permitted|Permission denied/.test(errors)) {
                print('Private D-Bus transport skipped because the sandbox denied binding the test socket');
                testFakeWithoutSocket();
                return;
            }
            throw new Error(errors.trim() || 'Private D-Bus daemon did not start');
        }
        assert(address?.startsWith(`unix:path=${socket.get_path()},`), 'started a private D-Bus daemon');
        launcher.setenv('DBUS_SYSTEM_BUS_ADDRESS', address, true);
        service = launcher.spawnv([fake]);
        assert(lineFrom(service) === 'Ready', 'the fake daemon owns its name on the private bus');
        bus = Gio.DBusConnection.new_for_address_sync(address, Gio.DBusConnectionFlags.AUTHENTICATION_CLIENT |
            Gio.DBusConnectionFlags.MESSAGE_BUS_CONNECTION, null, null);
        Gio._promisify(Gio.DBusConnection.prototype, 'call');
        Gio._promisify(Gio.DBusConnection.prototype, 'call_with_unix_fd_list');
        const call = async (method, params = null, interfaceName = FIRMWARE_DBUS, connection = bus) => {
            const reply = await connection.call(FIRMWARE_DBUS, FIRMWARE_PATH, interfaceName, method, params, null,
                Gio.DBusCallFlags.NO_AUTO_START, 3000, null);
            return reply.recursiveUnpack()[0];
        };
        const setScenario = scenario => call('SetScenario', variant('(s)', [JSON.stringify(scenario)]), control);
        const upgrades = id => call('GetUpgrades', variant('(s)', [id]));
        await call('SetScenario', variant('(s)', [`{"devices":[{"DeviceId":"internal","Name":"Firmware",
            "Flags":197032573957375297}],"remotes":[{"RemoteId":"disabled","Type":1,"Flags":0,
            "ModificationTime":18446744073709551615}]}`]), control);
        const readRows = async (method, fields) => firmwareReplyRows(await bus.call(FIRMWARE_DBUS, FIRMWARE_PATH,
            FIRMWARE_DBUS, method, null, null, Gio.DBusCallFlags.NO_AUTO_START, 3000, null), fields);
        const [wideDevice] = await readRows('GetDevices', ['Flags']);
        const [wideRemote] = await readRows('GetRemotes', ['ModificationTime']);
        assert(wideDevice.Flags === '197032573957375297' && wideRemote.ModificationTime === '18446744073709551615',
            'private-bus replies retain both large unsigned values');
        await setScenario({});

        const signals = [];
        const subscribe = interfaceName => bus.signal_subscribe(FIRMWARE_DBUS, interfaceName, null,
            FIRMWARE_PATH, null, Gio.DBusSignalFlags.NONE,
            (_bus, _sender, _path, _iface, signal, args) => signals.push([signal, ...args.recursiveUnpack()]));
        subscribe(FIRMWARE_DBUS);
        subscribe(properties);

        await expectDbusError(call('GetDevices'), 'NothingToDo');
        const scenario = {devices: [{...device, Flags: 2 ** 52 + 34, Problems: 4, Icon: ['input-mouse-symbolic']}, other.device],
            releases: {mouse: [critical.release, high.release], headset: 'NotSupported'},
            battery: {BatteryLevel: 85, BatteryThreshold: 11}, install: {stepMs: 25},
            request: {...request, AppstreamId: 'org.freedesktop.fwupd.request.remove-replug'}};
        await setScenario(scenario);
        await expectDbusError(upgrades('mouse'), 'NothingToDo');
        await call('SetFeatureFlags', variant('(t)', [16 + 128 + 512]));
        const otherClient = Gio.DBusConnection.new_for_address_sync(address, Gio.DBusConnectionFlags.AUTHENTICATION_CLIENT |
            Gio.DBusConnectionFlags.MESSAGE_BUS_CONNECTION, null, null);
        try {
            await expectDbusError(call('GetUpgrades', variant('(s)', ['mouse']), FIRMWARE_DBUS, otherClient), 'NothingToDo');
        } finally {
            otherClient.close_sync(null);
        }
        const [mouse, headset] = await call('GetDevices');
        assert(firmwareDeviceSupported(mouse) && mouse.Flags === scenario.devices[0].Flags &&
            mouse.Icon[0] === 'input-mouse-symbolic' && headset.Vendor === undefined, 'device signatures preserve flags and missing fields');
        const props = await call('GetAll', variant('(s)', [FIRMWARE_DBUS]), properties);
        assert(props.OnlyTrusted && props.DaemonVersion && props.Status === 1 && props.Percentage === 0 &&
            props.BatteryLevel === 85 && props.BatteryThreshold === 11, 'daemon properties reflect the scenario');
        const [offer, second] = await upgrades('mouse');
        const remotes = await call('GetRemotes');
        assert(offer.Version === critical.release.Version && offer.Urgency === 4 && second.Version === high.release.Version &&
            remotes.some(remote => remote.RemoteId === offer.RemoteId && remote.Type === 3) &&
            offer.Locations[0].startsWith('file://'), 'releases keep their order and use the directory remote');
        await expectDbusError(upgrades('headset'), 'NotSupported');

        const stream = Gio.File.new_for_uri(offer.Locations[0]).read(null);
        const fds = new Gio.UnixFDList();
        const handle = fds.append(stream.get_fd());
        stream.close(null);
        const install = () => bus.call_with_unix_fd_list(FIRMWARE_DBUS, FIRMWARE_PATH, FIRMWARE_DBUS, 'Install',
            variant('(sha{sv})', ['mouse', handle, {}]), null, Gio.DBusCallFlags.NO_AUTO_START, 3000, fds, null);
        await install();
        const installedDevices = await call('GetDevices');
        assert(installedDevices[0].Version === offer.Version && installedDevices[0].Status === 1, 'install updates the version and returns to idle');
        await expectDbusError(upgrades('mouse'), 'NothingToDo');
        assert(signals.filter(([signal]) => signal === 'DeviceAdded').length === 2 &&
            signals.some(([signal, , values]) => signal === 'PropertiesChanged' && values.Percentage === 62) &&
            signals.some(([signal, data]) => signal === 'DeviceRequest' && data.AppstreamId === scenario.request.AppstreamId) &&
            signals.some(([signal, data]) => signal === 'DeviceChanged' && data.Status === 5) &&
            signals.some(([signal]) => signal === 'Changed'), 'emits device, request and daemon progress signals');

        for (const error of ['Write', 'AuthFailed']) {
            await setScenario({...scenario, devices: [scenario.devices[0]], install: {error, stepMs: 5}});
            await expectDbusError(install(), error);
            assert((await call('GetDevices'))[0].Version === device.Version, `${error} keeps the old version`);
        }
        assert(signals.some(([signal, data]) => signal === 'DeviceRemoved' && data.DeviceId === 'headset'),
            'scenario replacement emits removal');
    } finally {
        try {
            bus?.close_sync(null);
            if (service) {
                service.send_signal(15);
                service.wait(null);
            }
        } finally {
            if (daemon) {
                daemon.force_exit();
                daemon.wait(null);
            }
            if (socket.query_exists(null))
                socket.delete(null);
            directory.delete(null);
        }
    }
}

await testFake();
print(`Firmware updates tests passed (${checks} checks)`);
