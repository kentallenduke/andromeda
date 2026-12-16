// Exercise the real GTK page builder using widget/settings doubles, with no
// display, dconf, daemon activation or imports from the daemon.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {WIFI_DIRECT_PACKAGE_REQUIRED, wifiDirectAccessArgv} from '../lib/adminHelper.js';
import {FIREWALL_FEATURES} from '../lib/compatibility.js';
import {CONNECT_BUS_NAME, CONNECT_OBJECT_PATH, CONNECT_INTERFACE} from '../lib/phoneDevices.js';
import {quickShareWifiOnlyNotice} from '../lib/quickShare.js';

const assert = (value, message) => { if (!value) throw new Error(message); };
class Signals {
    constructor() { this.signals = new Map(); this.serial = 0; }
    connect(name, callback) { const id = ++this.serial; this.signals.set(id, {name, callback}); return id; }
    disconnect(id) { assert(this.signals.delete(id), 'disconnect owned signal'); }
    emit(name, ...args) { for (const item of this.signals.values()) if (item.name === name) item.callback(this, ...args); }
}
class Widget extends Signals {
    constructor(props) { super(); this.rows = []; Object.assign(this, props); }
    emit(name, ...args) {
        if (name === 'map' || name === 'unmap')
            this.mapped = name === 'map';
        super.emit(name, ...args);
    }
    get_mapped() { return this.mapped ?? false; }
    set active(value) { if (this._active !== value) { this._active = value; this.emit('notify::active'); this.emit('toggled'); } }
    get active() { return this._active; }
    add(widget) { this.rows.push(widget); }
    add_row(widget) { this.add(widget); }
    add_suffix(widget) { (this.suffixes ??= []).push(widget); }
    remove(widget) { this.rows = this.rows.filter(row => row !== widget); }
}
class Settings extends Signals {
    constructor() { super(); this.values = {'disabled-plugins': [], name: 'Computer',
        'send-content': false, 'receive-content': false, 'send-notifications': true, 'quick-share-enabled': true}; }
    bind(key, widget, property, flags) {
        widget.bindings = {...widget.bindings, [property]: key};
        widget.bindFlags = flags;
    }
    is_writable(key) { return key !== this.lockedKey; }
    get_string(key) { return this.values[key]; }
    set_string(key, value) { this.set(key, value); }
    get_strv(key) { return [...this.values[key]]; }
    set_strv(key, value) { this.set(key, [...value]); }
    get_boolean(key) { return this.values[key]; }
    set_boolean(key, value) { this.set(key, value); }
    set(key, value) {
        this.values[key] = value;
        this.emit(`changed::${key}`);
        this.emit('changed', key);
    }
}
class Devices extends Signals {
    constructor() {
        super(); this.computerName = 'Computer';
        this.list = [{id: 'pixel', name: 'Pixel', paired: true, quickShareTrusted: false},
            {id: 'stranger', name: 'Unpaired phone', paired: false}];
        this.trustWrites = [];
    }
    enable() { this.emit('changed'); return Promise.resolve(); }
    disable() { this.disabled = true; }
    unpair(id) { this.unpaired = id; }
    setQuickShareTrusted(id, trusted) { this.trustWrites.push([id, trusted]); }
}
const Adw = Object.fromEntries(['PreferencesPage', 'EntryRow', 'ExpanderRow', 'ActionRow', 'SwitchRow', 'PreferencesGroup']
    .map(key => [key, Widget]));
const Gtk = {Align: {CENTER: 0}, Button: Widget, LinkButton: Widget, CheckButton: Widget};
const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const source = new TextDecoder().decode(root.get_child('prefsPages.js').load_contents(null)[1])
    .replace(/^import\s[^;]+;\n/gm, '').replace('export class PreferencesPages', 'class PreferencesPages');
const shellCalls = [];
const reconciliations = [];
const shell = {
    call(...args) {
        if (args[0] === CONNECT_BUS_NAME) {
            assert(args[1] === CONNECT_OBJECT_PATH && args[2] === 'org.freedesktop.DBus.Peer' &&
                args[3] === 'Ping' && args[6] === Gio.DBusCallFlags.NONE && args.at(-2) === null,
                'Revoke can activate a stopped daemon and reconcile units after Preferences unmaps');
            reconciliations.push(args);
            args.at(-1)(this, null);
        } else {
            shellCalls.push(args);
        }
    },
    call_finish(error) { if (error) throw error; },
};
class QuickShareProxy extends Signals {
    get_name_owner() { return this.owner; }
    get_cached_property(key) {
        assert(key === 'BluetoothSupport', 'the preference reads only Bluetooth support');
        return this.support === undefined ? null : new GLib.Variant('s', this.support);
    }
}
const proxyRequests = [];
const fakeGio = Object.create(Gio, {DBus: {value: {session: shell}}, DBusProxy: {value: {
    new_for_bus(bus, flags, _info, name, path, iface, cancellable, callback) {
        assert(bus === Gio.BusType.SESSION && flags === Gio.DBusProxyFlags.DO_NOT_AUTO_START &&
            name === 'org.gnome.Andromeda.Connect' && path === '/org/gnome/Andromeda/Connect' &&
            iface === 'org.gnome.Andromeda.Connect1.QuickShare', 'watch Quick Share without starting the daemon');
        proxyRequests.push({cancellable, reply: result => callback(null, result)});
    },
    new_for_bus_finish(result) { if (result instanceof Error) throw result; return result; },
}}});
let grantPresent = false;
let stopWatching = null;
let cleanupPending = false;
let deferRevoke = null;
let permissionError = null;
let statusError = null;
let wifiStatus = {installed: true, dropIn: true, helperVersion: 7};
const permissionChanges = [];
const allowedCommands = [];
const settleWifi = () => new Promise(resolve => GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
    resolve();
    return GLib.SOURCE_REMOVE;
}));
const wifi = {
    WIFI_DIRECT_TITLE: 'Fast transfers without shared Wi-Fi',
    WIFI_DIRECT_MANUAL_INSTALL: 'Run sudo tools/install-wifi-direct.sh in the Andromeda folder',
    WIFI_DIRECT_PACKAGE_REQUIRED,
    wifiDirectAccessAvailable: () => true,
    wifiDirectAllowed: async () => false,
    wifiDirectGrantPresent: async () => {
        if (permissionError)
            throw permissionError;
        return grantPresent;
    },
    wifiDirectCleanupPending: () => cleanupPending,
    wifiDirectStatus: async () => {
        if (statusError)
            throw statusError;
        return wifiStatus;
    },
    watchWifiDirectAccess(refresh) {
        stopWatching = refresh;
        return () => { stopWatching = null; };
    },
    async changeWifiDirectAccess(grant, cancellable, path, status) {
        permissionChanges.push(grant);
        if (grant) {
            const argv = wifiDirectAccessArgv(path, grant, status, {available: true,
                admin: (extensionPath, action) => ['pkexec', '/usr/libexec/andromeda-admin', action, '--source', extensionPath]});
            allowedCommands.push([path, argv]);
        }
        if (deferRevoke) {
            await deferRevoke;
            assert(!cancellable?.is_cancelled(), 'Leaving Preferences preserves the helper output read');
        }
        grantPresent = grant;
        return {cleanupPending, message: cleanupPending ? 'Wi-Fi link removal could not be confirmed.' : ''};
    },
};
let firewallStatus = {active: false, allowed: new Set()};
const firewallCalls = [];
Object.defineProperty(fakeGio, 'Subprocess', {value: {
    new(argv) {
        let status;
        let stderr;
        return {
            communicate_utf8_async(_input, _cancellable, callback) {
                firewallCalls.push({argv, finish(code, message = '') {
                    status = code;
                    stderr = message;
                    callback();
                }});
            },
            communicate_utf8_finish: () => [true, '', stderr],
            get_successful: () => status === 0,
            get_if_exited: () => true,
            get_exit_status: () => status,
        };
    },
}});
const Pages = new Function('Adw', 'Gtk', 'Gio', 'GLib', 'PhoneDevices', 'CONNECT_BUS_NAME', 'CONNECT_OBJECT_PATH',
    'CONNECT_INTERFACE', 'quickShareWifiOnlyNotice', 'firewallStatus', 'FIREWALL_FEATURES', 'adminArgv', ...Object.keys(wifi),
    `${source}\nreturn PreferencesPages;`)(
    Adw, Gtk, fakeGio, GLib, Devices, CONNECT_BUS_NAME, CONNECT_OBJECT_PATH, CONNECT_INTERFACE, quickShareWifiOnlyNotice,
    () => firewallStatus, FIREWALL_FEATURES, (path, ...args) => ['pkexec', '/usr/libexec/andromeda-admin', ...args, '--source', path],
    ...Object.values(wifi));
const pages = new Pages({path: root.get_path()});
pages._checks = {phone: {available: true}};
const settings = new Settings();
const page = pages._createPhonePage(settings);
assert(page.name === 'phone' && page.title === 'Devices', 'Devices keeps the phone page link');
const name = page.rows[0].rows[0];
const quickShare = page.rows[1].rows[0];
const [bluetooth] = quickShare.rows;
const bluetoothKey = 'quick-share-bluetooth-scan';
const defaultSubtitle = "Tells you when a nearby phone is sharing while you're hidden";
const supportedSubtitle = 'Lets nearby phones find this computer and tells you when one is sharing';
assert(quickShare.title === 'Swoop Share' &&
    quickShare.subtitle === 'Works with Quick Share on Android phones and Windows PCs, and with LocalSend on iPhone.' &&
    bluetooth.title === 'Find nearby sharing devices with Bluetooth' &&
    bluetooth.bindings.active === bluetoothKey && bluetooth.bindFlags === Gio.SettingsBindFlags.NO_SENSITIVITY,
    'Quick Share and Bluetooth settings');
assert(bluetooth.sensitive && bluetooth.subtitle === defaultSubtitle && !proxyRequests.length,
    'the unmapped page uses the existing subtitle without reading the bus');
page.emit('map');
await settleWifi();
const wifiDirect = page.rows[1].rows[1];
const wifiButton = wifiDirect.suffixes[0];
assert(wifiDirect.visible && wifiButton.label === 'Allow…', 'Quick Share offers the explicit grant');
const firewallRow = page.rows[1].rows[2];
const firewallButton = firewallRow.suffixes[0];
assert(firewallRow.title === 'Firewall' && firewallButton.label === 'Allow…' && !firewallRow.visible,
    'An inactive firewall stays hidden beside Swoop Share and Wi-Fi Direct');
firewallStatus = {active: true, allowed: new Set()};
settings.set_boolean('phone-enabled', true);
const firewallWarning = names => `May block ${names}. Allowing opens it on every network, including public Wi-Fi.`;
assert(firewallRow.visible && firewallRow.subtitle === firewallWarning('Phone Link and Swoop Share'),
    'Active ufw offers both blocked enabled features');
firewallButton.emit('clicked');
firewallButton.emit('clicked');
assert(!firewallRow.sensitive && firewallCalls.length === 1 && firewallCalls[0].argv.join('|') ===
    `pkexec|/usr/libexec/andromeda-admin|firewall-allow|phone|share|--source|${root.get_path()}`,
    'Allow disables the row and sends one authorized helper request with both feature arguments');
firewallCalls[0].finish(126, 'Authentication dismissed');
await settleWifi();
assert(firewallRow.sensitive && firewallRow.subtitle === firewallWarning('Phone Link and Swoop Share'),
    'Canceling the password dialog preserves the row and subtitle');
firewallButton.emit('clicked');
firewallCalls[1].finish(1, "ufw isn't turned on");
await settleWifi();
assert(firewallRow.visible && firewallRow.sensitive && firewallRow.subtitle === "ufw isn't turned on",
    'A failed allow shows the helper error and permits retry');
settings.set_boolean('quick-share-enabled', false);
assert(firewallRow.subtitle === firewallWarning('Phone Link'), 'The row follows Swoop Share being turned off');
firewallButton.emit('clicked');
assert(firewallCalls[2].argv.slice(2, 5).join('|') === 'firewall-allow|phone|--source', 'Allow sends only the blocked enabled feature');
firewallStatus.allowed.add('phone');
firewallCalls[2].finish(0);
await settleWifi();
assert(!firewallRow.visible, 'Success hides the row when all enabled features are allowed');
const firewallPage = new Widget();
const firewall = pages._firewallRow(firewallPage, settings);
firewallPage.emit('map');
firewallPage.emit('unmap');
firewallStatus.allowed.delete('phone');
assert(!firewall.row.visible, 'Unmapped Firewall row does not poll for changes');
firewallPage.emit('map');
assert(firewall.row.visible && firewall.row.subtitle === firewallWarning('Phone Link'), 'Mapping Devices reads the latest profile');
firewall.destroy();
settings.set_boolean('phone-enabled', false);
settings.set_boolean('quick-share-enabled', true);
assert(firewallRow.visible && firewallRow.subtitle === firewallWarning('Swoop Share'), 'Phone Link off leaves only Swoop Share');
firewallStatus = {active: false, allowed: new Set()};
settings.set_boolean('quick-share-enabled', false);
assert(!wifiDirect.visible, 'Quick Share off hides Allow');
grantPresent = true;
await stopWatching();
assert(wifiDirect.visible && wifiButton.label === 'Revoke' && wifiButton.sensitive,
    'A different account’s grant is revocable with Quick Share off');
let finishRevoke;
deferRevoke = new Promise(resolve => { finishRevoke = resolve; });
wifiButton.emit('clicked');
page.emit('unmap');
cleanupPending = true;
finishRevoke();
deferRevoke = null;
await settleWifi();
assert(wifiButton.label === 'Revoke' && reconciliations.length === 1,
    'Revoke reconciles units without updating widgets while the page is unmapped');
const reopened = new Widget();
const reopenedWifi = pages._wifiDirectAccessRow(reopened, settings);
reopened.emit('map');
await settleWifi();
assert(reopenedWifi.row.visible && reopenedWifi.row.suffixes[0].label === 'Retry cleanup',
    'A reopened Preferences page discovers pending cleanup with Quick Share off');
reopenedWifi.destroy();
page.emit('map');
await settleWifi();
assert(permissionChanges.join() === 'false' && wifiDirect.visible && wifiButton.label === 'Retry cleanup',
    'The permission row offers a retry if the link survives revocation');
cleanupPending = false;
wifiButton.emit('clicked');
await settleWifi();
assert(permissionChanges.join() === 'false,false' && !wifiButton.visible && reconciliations.length === 2,
    'With permission revoked and cleanup complete no privileged action is shown');
settings.set_boolean('quick-share-enabled', true);
for (const status of [{installed: false}, {installed: true, dropIn: false, helperVersion: 7},
    {installed: true, dropIn: true, helperVersion: 5}]) {
    wifiStatus = {...status, manualInstall: true};
    permissionError = status.installed ? null : new Error('The grant action is unavailable');
    await stopWatching();
    assert(wifiDirect.subtitle === 'Update needed to finish faster\nRun sudo tools/install-wifi-direct.sh in the Andromeda folder' &&
        wifiDirect.subtitle_selectable && !wifiButton.visible && !wifiButton.sensitive && wifiDirect.suffixes.length === 1,
    'A missing or older bundle shows selectable instructions without offering a prompt');
    wifiButton.emit('clicked');
    assert(permissionChanges.join() === 'false,false', 'The manual instructions cannot start a grant');
}
permissionError = null;
wifiStatus = {installed: true, dropIn: true, packageReason: WIFI_DIRECT_PACKAGE_REQUIRED};
await stopWatching();
assert(wifiDirect.subtitle === WIFI_DIRECT_PACKAGE_REQUIRED && !wifiButton.sensitive,
    'A bundle needing the system package shows the reason and disables Allow');
wifiButton.emit('clicked');
assert(permissionChanges.join() === 'false,false', 'A bundle needing the system package cannot start a grant');
wifiStatus = {installed: false, dropIn: false, packageReason: WIFI_DIRECT_PACKAGE_REQUIRED,
    reason: 'Reinstall Andromeda to repair fast transfers'};
await stopWatching();
assert(wifiDirect.subtitle === wifiStatus.reason && !wifiButton.sensitive,
    'A damaged package shows the reinstall instruction and disables Allow');
wifiStatus = {installed: true, dropIn: true, helperVersion: 7};
await stopWatching();
assert(wifiButton.sensitive && wifiButton.label === 'Allow…', 'A complete bundle can grant access');
wifiButton.emit('clicked');
await settleWifi();
assert(allowedCommands[0][0] === root.get_path() && allowedCommands[0][1].join('|') ===
    '/usr/bin/pkexec|/usr/libexec/andromeda/andromeda-wifi-direct-access|grant', 'Allow checks installation before routing');
wifiStatus = {installed: true, dropIn: true, helperVersion: 5, packageReason: 'Update the Andromeda system package'};
permissionError = new Error('The grant action is unavailable');
await stopWatching();
assert(wifiDirect.subtitle === wifiStatus.packageReason && wifiButton.label === 'Revoke' &&
    wifiButton.sensitive, 'A package update keeps Revoke available');
delete wifiStatus.packageReason;
permissionError = null;
wifiStatus.dropIn = false;
wifiStatus.manualInstall = true;
await stopWatching();
assert(wifiDirect.subtitle.startsWith('Update needed to finish faster\n') && wifiButton.label === 'Revoke' &&
    wifiButton.sensitive && grantPresent && permissionChanges.join() === 'false,false,true',
    'A missing drop-in shows manual instructions and keeps Revoke available');
for (const message of [
    'Login screen helper is damaged. Run sudo ./gdm-install.sh in the extension folder to repair it.',
    'The Swoop Share Wi-Fi Direct helper returned an invalid version',
    'The Swoop Share Wi-Fi Direct status check timed out',
]) {
    statusError = new Error(message);
    await stopWatching();
    assert(wifiDirect.subtitle === message && wifiButton.label === 'Revoke' && wifiButton.sensitive,
        'A failed status check shows its reason and keeps Revoke available');
}
wifiButton.emit('clicked');
await settleWifi();
assert(!grantPresent && wifiButton.label === 'Allow…' && !wifiButton.sensitive && wifiDirect.subtitle === statusError.message,
    'After revoking, the failed status check blocks Allow and still shows the repair reason');
wifiButton.emit('clicked');
assert(permissionChanges.join() === 'false,false,true,false', 'A failed status check cannot start a grant');
statusError = null;
wifiStatus = {installed: true, dropIn: false, optionalSetupGrant: true, granted: false,
    dropInRestore: true, manualInstall: false, packageReason: null, reason: null};
await stopWatching();
assert(wifiButton.visible && wifiButton.sensitive && wifiButton.label === 'Allow…',
    'Allow is enabled when the packaged helper can restore the drop-in');
wifiButton.emit('clicked');
await settleWifi();
assert(allowedCommands.at(-1)[1].join('|') ===
    `pkexec|/usr/libexec/andromeda-admin|wifi-direct-install|--source|${root.get_path()}`,
'Allow runs wifi-direct-install to restore the packaged drop-in');
const request = proxyRequests.at(-1);
const proxy = new QuickShareProxy();
request.reply(proxy);
assert(bluetooth.sensitive && bluetooth.subtitle === defaultSubtitle, 'no daemon leaves the existing subtitle');
proxy.owner = ':1.quickshare';
proxy.emit('notify::g-name-owner');
assert(bluetooth.sensitive && bluetooth.subtitle === defaultSubtitle, 'an older daemon can omit BluetoothSupport');
for (const [support, subtitle, sensitive] of [
    ['no-le', "This computer's Bluetooth doesn't support Bluetooth Low Energy. Swoop Share works over Wi-Fi only.", false],
    ['no-extended', "This computer's Bluetooth is too old for Swoop Share. Swoop Share works over Wi-Fi only.", false],
    ['none', 'This computer has no Bluetooth. Swoop Share works over Wi-Fi only.', false],
    ['off', defaultSubtitle, true], ['ok', supportedSubtitle, true], ['', defaultSubtitle, true],
    ['unknown', defaultSubtitle, true],
]) {
    proxy.support = support;
    proxy.emit('g-properties-changed');
    assert(bluetooth.subtitle === subtitle && bluetooth.sensitive === sensitive, `Bluetooth preferences for ${support}`);
}
settings.lockedKey = bluetoothKey;
settings.emit(`writable-changed::${bluetoothKey}`);
proxy.support = 'ok';
proxy.emit('g-properties-changed');
assert(!bluetooth.sensitive && bluetooth.subtitle === supportedSubtitle, 'the supported setting still respects a settings lock');
settings.lockedKey = null;
settings.emit(`writable-changed::${bluetoothKey}`);
assert(bluetooth.sensitive, 'unlocking the setting restores sensitivity');
proxy.owner = null;
proxy.emit('notify::g-name-owner');
assert(bluetooth.sensitive && bluetooth.subtitle === defaultSubtitle, 'owner loss drops the old Bluetooth subtitle');
page.emit('unmap');
assert(request.cancellable.is_cancelled() && !proxy.signals.size, 'unmap releases the Bluetooth proxy');
page.emit('map');
const pendingBluetooth = proxyRequests.at(-1);
page.emit('unmap');
page.emit('map');
const closingBluetooth = proxyRequests.at(-1);
pendingBluetooth.reply(proxy);
assert(pendingBluetooth.cancellable.is_cancelled() && !proxy.signals.size && pendingBluetooth !== closingBluetooth,
    'a stale proxy reply cannot replace the new watch after remap');
const expander = page.rows[2].rows[0];
const [files, paired] = expander.rows;
assert(expander.subtitle === 'Battery and notifications from your Android phone' &&
    files.title === "Show my phone's files in Files" && files.bindings.active === 'phone-files-enabled',
    'Phone Link exposes the phone files switch');
assert(expander.rows.length === 2 && paired.rows.length === 1, 'only paired phones have a trust row');
const trusted = paired.rows[0];
const manage = trusted.suffixes[0];
assert(trusted.title === 'Trusted device' && trusted.visible &&
    trusted.subtitle === 'Ask before receiving Swoop Share files', 'trust initially follows the device');
manage.emit('clicked');
assert(shellCalls.length === 1 && shellCalls[0][0] === 'org.gnome.Shell' &&
    shellCalls[0][1] === '/org/gnome/Shell/Extensions/Andromeda/QuickShare' &&
    shellCalls[0][2] === 'org.gnome.Shell.Extensions.Andromeda.QuickShare' &&
    shellCalls[0][3] === 'OpenSettings' && shellCalls[0][4] === null,
    'the preferences button opens Shell settings without passing a trust value');
assert(!manage.sensitive, 'the settings button waits for the reply');
assert(shellCalls[0].at(-2) instanceof Gio.Cancellable && !shellCalls[0].at(-2).is_cancelled(),
    'OpenSettings receives a live cancellable');
shellCalls[0].at(-1)(shell, new Error('UnknownMethod'));
const unavailable = 'Swoop Share settings are available when Andromeda is on.';
assert(trusted.subtitle === unavailable && manage.sensitive, 'a failed call shows an inline message and allows retry');
pages._phoneDevices.list[0].quickShareTrusted = true;
pages._phoneDevices.emit('changed');
assert(trusted.subtitle === unavailable, 'device updates preserve the inline error');
manage.emit('clicked');
shellCalls[1].at(-1)(shell, null);
assert(trusted.subtitle === 'Files arrive without asking' && manage.sensitive,
    'a successful retry restores the current trust subtitle');
pages._phoneDevices.list[0].quickShareTrusted = false;
pages._phoneDevices.emit('changed');
assert(trusted.subtitle === 'Ask before receiving Swoop Share files' &&
    pages._phoneDevices.trustWrites.length === 0, 'preferences never write back trust');
settings.set_boolean('quick-share-enabled', false);
assert(!trusted.visible, 'trust is hidden when Quick Share is off');
settings.set_boolean('quick-share-enabled', true);
assert(trusted.visible, 'trust returns when Quick Share is on');
assert(name.text === 'Computer', 'initial daemon name is displayed');
name.text = 'Unapplied edit';
pages._phoneDevices.emit('changed');
assert(name.text === 'Unapplied edit', 'unrelated adapter events preserve unapplied edits');
pages._phoneDevices.computerName = 'Remote rename';
pages._phoneDevices.emit('changed');
assert(name.text === 'Unapplied edit', 'daemon renames also preserve an unapplied edit');
name.text = 'Remote rename';
pages._phoneDevices.computerName = 'Another rename';
pages._phoneDevices.emit('changed');
assert(name.text === 'Another rename', 'daemon name changes update an entry without edits');
name.text = 'Another rename';
let nameWrites = 0;
let entryText = name.text;
Object.defineProperty(name, 'text', {get() { return entryText; }, set(value) { nameWrites++; entryText = value; }});
pages._phoneDevices.emit('changed');
assert(!nameWrites, 'unchanged DeviceName never rewrites the entry');
name.text = ' My laptop ';
name.emit('apply');
assert(pages._phoneDevices.computerName === 'My laptop' && name.text === 'My laptop', 'applied computer name trims entry and writes daemon name key');
pages._phoneDevices.emit('changed');
assert(name.text === 'My laptop', 'applied rename survives its property update');
name.text = 'invalid\nname';
name.emit('apply');
assert(name.text === 'My laptop', 'invalid protocol names are rejected');
paired.suffixes[0].emit('clicked');
assert(pages._phoneDevices.unpaired === 'pixel', 'Unpair uses D-Bus adapter');
manage.emit('clicked');
const removedCall = shellCalls.at(-1);
pages._phoneDevices.list[0].paired = false;
pages._phoneDevices.emit('changed');
assert(expander.rows.length === 1 && removedCall.at(-2).is_cancelled(),
    'removing the phone row cancels its pending call');
removedCall.at(-1)(shell, new Error('Cancelled'));
assert(!manage.sensitive && trusted.subtitle === 'Ask before receiving Swoop Share files',
    'completion after removal leaves the old row alone');
pages._phoneDevices.list[0].paired = true;
pages._phoneDevices.emit('changed');
const reopenedTrust = expander.rows[1].rows[0];
const reopenedManage = reopenedTrust.suffixes[0];
reopenedManage.emit('clicked');
const closeCall = shellCalls.at(-1);
pages.destroy();
assert(closeCall.at(-2).is_cancelled(), 'window close cancels pending OpenSettings');
assert(closingBluetooth.cancellable.is_cancelled() && !page.signals.size, 'window close removes the Bluetooth watch');
assert(!stopWatching, 'window close removes the polkit watch');
closingBluetooth.reply(new Error('Cancelled'));
closeCall.at(-1)(shell, new Error('Cancelled'));
assert(!reopenedManage.sensitive && reopenedTrust.subtitle === 'Ask before receiving Swoop Share files',
    'completion after window close leaves the row alone');
assert(pages._phoneDevices.disabled && !pages._phoneDevices.signals.size && !settings.signals.size,
    'window close releases adapter and all settings listeners');
print('Phone preferences: Devices, shared name, Quick Share, trust, Unpair and cleanup PASS');
