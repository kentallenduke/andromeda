// gjs -m tools/network-widgets-test.js — rates, real NM property names and shared lifecycles, no Shell.
import NM from 'gi://NM';

import {environment, read, settle, Signals} from './widget-test-utils.js';
import {isUserSession} from '../lib/sessionMode.js';

let checks = 0;
function assert(value, message) {
    if (!value) throw new Error(message);
    checks++;
}
const near = (actual, expected, message) => assert(Math.abs(actual - expected) < 1e-9, `${message}: ${actual}`);

class NetworkObject extends Signals {
    constructor(klass, properties) {
        super(properties);
        this._properties = new Set(klass.list_properties().map(property => property.name));
    }

    connectObject(...args) {
        for (let i = 0; i < args.length - 1; i += 2)
            assert(args[i].startsWith('notify::') && this._properties.has(args[i].slice(8)), `${args[i]} is a real NM property`);
        super.connectObject(...args);
    }
}

const accessPoint = (name = 'Home Wi-Fi', strength = 85) => {
    const ap = new NetworkObject(NM.AccessPoint, {name, strength});
    ap.get_ssid = () => ({get_data: () => new TextEncoder().encode(ap.name)});
    return ap;
};
const device = (iface = 'wlan0', wifi = true) => {
    const object = new NetworkObject(wifi ? NM.DeviceWifi : NM.Device, {iface, ipIface: iface});
    object.get_iface = () => object.iface;
    object.get_ip_iface = () => object.ipIface;
    if (wifi) {
        object.ap = accessPoint();
        object.get_active_access_point = () => object.ap;
    }
    return object;
};
const connection = (dev, type = '802-11-wireless', name = 'Profile name') => {
    const active = new NetworkObject(NM.ActiveConnection, {state: NM.ActiveConnectionState.ACTIVATED, type, name, dev});
    active.get_connection_type = () => active.type;
    active.get_devices = () => active.dev ? [active.dev] : [];
    active.get_id = () => active.name;
    active.get_vpn = () => active.type === 'vpn';
    return active;
};
function fixture({borrow = true, deferred = false, failure = false} = {}) {
    const e = environment(), wifi = device(), primary = connection(wifi);
    const client = new NetworkObject(NM.Client, {nm_running: true, primary_connection: primary,
        active: [primary], connectivity: NM.ConnectivityState.FULL});
    client.get_active_connections = () => client.active;
    const opens = [], pending = [];
    const fakeNM = {ActiveConnectionState: NM.ActiveConnectionState, ConnectivityState: NM.ConnectivityState,
        utils_ssid_to_utf8: NM.utils_ssid_to_utf8,
        Client: {new_async(cancellable) {
            opens.push(cancellable);
            return deferred ? new Promise(resolve => pending.push(resolve))
                : failure ? Promise.reject(new Error('no NetworkManager')) : Promise.resolve(client);
        }}};
    const gio = {...e.bindings.Gio, _promisify() {}};
    e.bindings.Main.panel = {statusArea: {quickSettings: {_network: {_client: borrow ? client : null}}}};
    const {readText} = e.load('lib/widgets/systemData.js', 'readText');
    const data = e.load('lib/widgets/networkData.js',
        'NetworkSampler, watchNetwork, networkConnection, networkRates, networkRate, parseCounter, readNetworkCounters, networkPanel',
        {NM: fakeNM, Gio: gio, readText});
    const counters = (iface, rx, tx) => {
        e.files.set(`/sys/class/net/${iface}/statistics/rx_bytes`, String(rx));
        e.files.set(`/sys/class/net/${iface}/statistics/tx_bytes`, String(tx));
    };
    counters('wlan0', 1000, 2000);
    return {...e, data, client, primary, wifi, opens, pending, counters};
}

{
    const {data: d} = fixture();
    for (const [input, expected] of [['0\n', 0], [' 12345\n', 12345], ['', null], ['-1', null], ['1.5', null],
        ['NaN', null], ['1e4', null], ['9007199254740992', null], [null, null]])
        assert(d.parseCounter(input) === expected, `counter parser handles ${input}`);
    const previous = {rx: 1000, tx: 2000, time: 1e6}, current = {rx: 4801000, tx: 242000, time: 3e6};
    const rates = d.networkRates(previous, current);
    near(rates.rx, 2.4e6, 'download uses actual monotonic elapsed seconds');
    near(rates.tx, 120000, 'upload uses actual monotonic elapsed seconds');
    assert(d.networkRates(null, current).rx === null && d.networkRates(previous, previous).rx === null &&
        d.networkRates(current, previous).tx === null, 'first, zero and backwards elapsed times have no rate');
    assert(d.networkRates(previous, {...current, rx: 0}).rx === null &&
        d.networkRates(previous, {...current, rx: 0}).tx === 120000, 'counter resets invalidate only that direction');
    assert(d.networkRates({...previous, rx: null}, current).rx === null &&
        d.networkRates(previous, {...current, tx: null}).tx === null, 'failed reads never become zero counters');
    near(d.networkRates(previous, {...current, time: 5e6}).rx, 1.2e6, 'a delayed sample divides by four seconds');
    const formats = [[null, '—'], [-1, '—'], [Infinity, '—'], [0, '0.0 B/s'], [9, '9.0 B/s'], [10, '10 B/s'],
        [1000, '1.0 kB/s'], [120000, '120 kB/s'], [2.4e6, '2.4 MB/s'], [12e6, '12 MB/s'], [3.2e9, '3.2 GB/s'],
        [999999, '1.0 MB/s'], [9999, '10 kB/s']];
    for (const [value, expected] of formats) assert(d.networkRate(value) === expected, `decimal formatting: ${expected}`);
    assert(d.networkRate(2.4e6, true) === '2.4 megabytes per second' &&
        d.networkRate(120000, true) === '120 kilobytes per second' && d.networkRate(null, true) === 'unavailable',
    'accessible units are spoken in full');
}

{
    const f = fixture(), d = f.data;
    let state = d.networkConnection(f.client);
    assert(state.name === 'Home Wi-Fi' && state.type === 'wifi' && state.iface === 'wlan0' && state.status === 'Connected',
        'Wi-Fi uses the AP SSID rather than the profile name');
    assert(d.networkPanel(state) === 'gnome-wifi-panel.desktop', 'Wi-Fi opens the Wi-Fi panel');
    for (const [strength, bars] of [[0, 'none'], [19, 'none'], [20, 'weak'], [40, 'ok'], [50, 'good'], [80, 'excellent']]) {
        f.wifi.ap.strength = strength;
        assert(d.networkConnection(f.client).iconName === `network-wireless-signal-${bars}-symbolic`, 'bars follow stock Shell thresholds');
    }
    for (const connectivity of [NM.ConnectivityState.LIMITED, NM.ConnectivityState.PORTAL, NM.ConnectivityState.NONE]) {
        f.client.connectivity = connectivity;
        assert(d.networkConnection(f.client).status === 'No internet', 'limited, captive and local-only connections have no internet');
    }
    f.client.connectivity = NM.ConnectivityState.FULL;
    const vpn = connection(null, 'vpn', 'Work VPN');
    f.client.active.push(vpn);
    assert(d.networkConnection(f.client).vpn && d.networkConnection(f.client).name === 'Home Wi-Fi', 'VPN overlays the primary Wi-Fi connection');
    vpn.state = NM.ActiveConnectionState.DEACTIVATED;
    assert(!d.networkConnection(f.client).vpn, 'disconnected VPNs are absent');
    for (const [type, kind, icon] of [['802-3-ethernet', 'ethernet', 'network-wired-symbolic'],
        ['gsm', 'mobile', 'network-cellular-connected-symbolic'], ['cdma', 'mobile', 'network-cellular-connected-symbolic'],
        ['wireguard', 'network', 'network-vpn-symbolic']]) {
        const active = connection(device('eth0', false), type, 'Connection');
        f.client.primary_connection = active; f.client.active = [active];
        state = d.networkConnection(f.client);
        assert(state.type === kind && state.iconName === icon && state.name === 'Connection' &&
            d.networkPanel(state) === 'gnome-network-panel.desktop', `${type}: primary device and Network panel`);
    }
    f.client.primary_connection = f.primary;
    f.wifi.ipIface = 'ppp0';
    assert(d.networkConnection(f.client).iface === 'ppp0', 'IP interface wins when it differs from the hardware interface');
    f.wifi.ap = null;
    assert(d.networkConnection(f.client).name === 'Profile name', 'missing AP falls back to the connection name');
    f.primary.state = NM.ActiveConnectionState.ACTIVATING;
    assert(!d.networkConnection(f.client).connected, 'connecting is not an active sampling connection');
    f.primary.state = NM.ActiveConnectionState.ACTIVATED; f.client.nm_running = false;
    assert(!d.networkConnection(f.client).connected && d.networkConnection(null).iconName === 'network-offline-symbolic',
        'missing or stopped NetworkManager is offline');
}

{
    const f = fixture(), samples = [], other = [];
    const first = f.data.watchNetwork((connection, rates, history) => samples.push({connection, rates, history: [...history]}));
    const second = f.data.watchNetwork((connection, rates) => other.push({connection, rates}));
    assert(!f.opens.length && !f.timers.size && !f.fileReads.length && f.client.signals.length === 4,
        'two hidden widgets borrow the stock client and share connection listeners without reading counters');
    first.setActive(true); second.setActive(true); await settle();
    assert(f.timers.size === 1 && [...f.timers.values()][0].delay === 2000 && f.fileReads.length === 2,
        'two visible widgets share one two-second source and one immediate async read pair');
    assert(samples.at(-1).rates.rx === null && other.at(-1).rates.tx === null, 'rates are unavailable until the second sample');
    f.counters('wlan0', 4801000, 242000); f.tick(2000); await settle();
    near(samples.at(-1).rates.rx, 2.4e6, 'shared live download');
    near(other.at(-1).rates.tx, 120000, 'shared live upload');
    const count = f.fileReads.length;
    f.client.connectivity = NM.ConnectivityState.LIMITED; f.client.emit('notify::connectivity');
    f.wifi.ap.strength = 30; f.wifi.ap.emit('notify::strength');
    assert(samples.at(-1).connection.status === 'No internet' && samples.at(-1).connection.iconName.includes('weak') &&
        f.fileReads.length === count && f.timers.size === 1, 'connectivity and strength update by signals without rate reads or extra timers');
    const oldAp = f.wifi.ap;
    f.wifi.ap = accessPoint('Café', 60); f.wifi.emit('notify::active-access-point');
    assert(!oldAp.signals.length && f.wifi.ap.signals.length === 2 && samples.at(-1).connection.name === 'Café',
        'roaming disconnects the old access point and binds its replacement');
    f.wifi.ap.name = 'Renamed'; f.wifi.ap.emit('notify::ssid');
    assert(samples.at(-1).connection.name === 'Renamed', 'SSID changes are event-driven');
    const vpn = connection(null, 'vpn'); vpn.state = NM.ActiveConnectionState.ACTIVATING;
    f.client.active.push(vpn); f.client.emit('notify::active-connections');
    vpn.state = NM.ActiveConnectionState.ACTIVATED; vpn.emit('notify::state');
    assert(samples.at(-1).connection.vpn, 'VPN activation updates without changing the primary device');
    f.client.active.pop(); f.client.emit('notify::active-connections');
    assert(!vpn.signals.length && !samples.at(-1).connection.vpn, 'VPN removal disconnects its listeners');
    f.counters('wlan0', 1, 482000); f.tick(2000); await settle();
    assert(samples.at(-1).rates.rx === null && samples.at(-1).rates.tx === 120000, 'live counter reset preserves the other direction');
    f.counters('wlan0', 2001, 484000); f.tick(2000); await settle();
    assert(samples.at(-1).rates.rx === 1000, 'reset establishes a new baseline');
    for (let i = 0; i < 35; i++) { f.tick(2000); await settle(); }
    assert(samples.at(-1).history.length === 30, 'history retains exactly thirty two-second samples');
    first.setActive(false);
    assert(f.timers.size === 1, 'another visible widget keeps sampling');
    second.setActive(false);
    assert(!f.timers.size, 'last hidden widget stops the source');
    const before = f.fileReads.length;
    f.tick(100000); await settle();
    assert(f.fileReads.length === before, 'hidden samplers never poll');
    first.setActive(true); first.setActive(false); await settle();
    assert(!f.timers.size && f.fileReads.length === before + 2 && samples.at(-1).rates.rx === null,
        'hiding during an immediate read cancels its result');
    first.setActive(true); await settle();
    assert(samples.at(-1).rates.rx === null && samples.at(-1).history.length === 1, 'returning to the screen resets baseline and history');
    f.client.primary_connection = null; f.client.active = []; f.client.emit('notify::primary-connection');
    assert(!f.timers.size && samples.at(-1).connection.name === 'Offline' && samples.at(-1).rates.rx === null &&
        !f.primary.signals.length && !f.wifi.signals.length && !f.wifi.ap.signals.length, 'going offline cancels sampling and drops old connection listeners');
    f.client.primary_connection = f.primary; f.client.active = [f.primary]; f.client.emit('notify::primary-connection'); await settle();
    assert(f.timers.size === 1 && samples.at(-1).rates.rx === null, 'reconnecting while visible samples immediately with a new baseline');
    const wired = device('eth0', false), ethernet = connection(wired, '802-3-ethernet', 'Wired');
    f.counters('eth0', 5000, 6000);
    f.tick(2000);
    f.client.primary_connection = ethernet; f.client.active = [ethernet]; f.client.emit('notify::primary-connection');
    await settle();
    assert(samples.at(-1).connection.name === 'Wired' && samples.at(-1).rates.rx === null &&
        !f.primary.signals.length && !f.wifi.signals.length && f.timers.size === 1, 'interface switch rejects old in-flight reads and resets counters');
    f.counters('eth1', 99, 101); wired.ipIface = 'eth1'; wired.emit('notify::ip-interface'); await settle();
    assert(samples.at(-1).connection.iface === 'eth1' && samples.at(-1).rates.rx === null, 'IP interface changes reset the sampling path');
    const replacement = connection(wired, '802-3-ethernet', 'Replacement profile');
    f.client.primary_connection = replacement; f.client.active = [replacement]; f.client.emit('notify::primary-connection'); await settle();
    assert(!ethernet.signals.length && samples.at(-1).rates.rx === null, 'new connection on the same interface starts a fresh baseline');
    first.destroy();
    assert(f.client.signals.length > 0 && !f.timers.size, 'last active removal stops sampling while hidden subscriber keeps event listeners');
    second.destroy(); second.destroy();
    assert([f.client, replacement, wired].every(object => !object.signals.length) && !f.timers.size,
        'last removal releases every listener without disposing the stock client');
    const again = f.data.watchNetwork(() => {});
    assert(f.client.signals.length === 4, 'a later widget creates a fresh shared source');
    again.destroy();
}

{
    const f = fixture({borrow: false, deferred: true});
    const first = f.data.watchNetwork(() => {}), second = f.data.watchNetwork(() => {});
    first.setActive(true); second.setActive(true);
    assert(f.opens.length === 1 && !f.timers.size, 'fallback initialization is shared and asynchronous with no rates until a connection is known');
    f.pending.shift()(f.client); await settle();
    assert(f.timers.size === 1 && f.fileReads.length === 2, 'async client arrival starts visible sampling immediately');
    first.destroy(); second.destroy();
    assert(f.opens[0].is_cancelled() && !f.client.signals.length && !f.timers.size, 'owned client and reads are released with the last widget');
}

{
    const f = fixture({borrow: false, deferred: true});
    let updates = 0;
    const handle = f.data.watchNetwork(() => updates++);
    handle.setActive(true); handle.destroy();
    const before = updates;
    f.pending.shift()(f.client); await settle();
    assert(updates === before && !f.client.signals.length && !f.timers.size && !f.fileReads.length,
        'late initialization after destroy cannot subscribe, sample or publish');
}

{
    const f = fixture({borrow: false, failure: true}), updates = [];
    const handle = f.data.watchNetwork(connection => updates.push(connection));
    handle.setActive(true); await settle();
    assert(updates.at(-1).status === 'Offline' && !f.timers.size, 'missing service remains offline without retry polling');
    handle.destroy();
    const cancellable = new f.bindings.Gio.Cancellable();
    for (const iface of ['../wlan0', '', '..', 'bad iface']) {
        const result = await f.data.readNetworkCounters(iface, cancellable);
        assert(result.rx === null && !f.fileReads.length, 'invalid interface paths never reach Gio');
    }
    f.counters('wlan0', 'bad', 2000);
    const result = await f.data.readNetworkCounters('wlan0', cancellable);
    assert(result.rx === null && result.tx === 2000, 'unreadable or malformed directions stay independently unavailable');
    cancellable.cancel();
    assert((await f.data.readNetworkCounters('wlan0', cancellable)).tx === null, 'Gio cancellation yields unavailable counters');
}

{
    const f = fixture(), drawn = [];
    const drawing = f.load('lib/widgets/systemDrawing.js', 'allocateMeter, meterInk, paintMeter, systemStyle, widgetScale');
    const gate = f.load('lib/widgets/onScreen.js', 'watchOnScreen');
    const widget = f.load('lib/widgets/networkMonitor.js', 'NetworkMonitorWidget, networkAccessible, networkSparkline',
        {...f.data, ...drawing, ...gate, localCardLayout: new Function(read('lib/widgets/localWidget.js').match(/export function localCardLayout[\s\S]*?\n\}/u)[0].replace('export ', '') + '; return localCardLayout;')(), text: (cr, actor, value, x, y, size, role, weight, fit) => {
            assert([x, y, size, fit.maxWidth].every(Number.isFinite) && fit.maxWidth > 0, 'paint text has finite scaled geometry');
            drawn.push({value, size, role, x, y});
        }});
    for (const [_monitorScale, scale] of [[1, 1], [1.6666667, 1], [2, 2]]) {
        f.setScale(scale);
        const spans = {w: 2, h: 1};
        const card = new widget.NetworkMonitorWidget({preview: true, noteItem: spans});
        for (const [w, h] of [[2, 1], [2, 2], [4, 2], [2, 1]]) {
            spans.w = w; spans.h = h;
            drawn.length = 0;
            f.allocate(card, (w * 96 - 16) * scale, (h * 96 - 16) * scale);
            card._drawing.emit('repaint');
            assert(drawn.some(text => text.value === 'Home Wi-Fi') &&
                drawn.some(text => text.value === (h === 1 ? '↓ 2.4 MB/s ↑ 120 kB/s' : '↓ 2.4 MB/s')) &&
                drawn.some(text => text.value === 'Connected') === (h === 2) &&
                drawn.some(text => text.value === '60 s') === (w === 4 && h === 2), 'each span paints its required content after live resizing');
            assert(drawn.some(text => text.size === (h === 1 ? 12 : 22) * scale), 'rate text follows widgetScale');
            assert(card._icon.box.x1 === 12 * scale && drawn.find(text => text.value === 'Home Wi-Fi').y === 28 * scale,
                'network name and icon share the exact Files/Notes header inset and center');
            assert(card._icon.box.x2 <= card.width && card._icon.box.y1 >= 0 && card._icon.box.y2 <= card.height,
                'connection icon fits the real desktop card at every scale');
        }
        assert(card.settingsPanel() === 'gnome-wifi-panel.desktop' && card.accessible_name ===
            'Network, Home Wi-Fi, download 2.4 megabytes per second, upload 120 kilobytes per second', 'preview accessibility and Settings target');
        const repaints = card._drawing.repaints;
        card.emit('style-changed');
        assert(card._drawing.repaints > repaints, 'palette changes repaint the card');
        card.destroy();
    }
    assert(!f.opens.length && !f.client.signals.length && !f.fileReads.length && !f.timers.size && !f.idles.size,
        'all previews avoid live NetworkManager, sysfs, gates and timers');
    const inks = [], widths = [], context = new Proxy({}, {get: (_target, key) => (...args) => {
        if (key === 'setSourceRGBA') inks.push(args);
        if (key === 'setLineWidth') widths.push(args[0]);
        if (key === 'lineTo' || key === 'moveTo') assert(args.every(Number.isFinite), 'sparkline geometry is finite across gaps');
    }});
    widget.networkSparkline(context, new f.Actor(), [{rx: null, tx: 0}, {rx: 5e6, tx: 1e6}, {rx: 4e6, tx: 2e6}], 0, 0, 100, 40, 2);
    assert(inks.some(color => color[3] === 0.2) && widths.every(width => width === 3) && widths.length === 2,
        'sparkline uses a twenty-percent download fill and two scaled 1.5 dp lines');
    f.setScale(1);
    const a = new widget.NetworkMonitorWidget(), b = new widget.NetworkMonitorWidget();
    for (const card of [a, b]) { f.allocate(card); f.mapped(card, true); }
    await settle(); f.flushIdle(); await settle();
    assert(f.timers.size === 1, 'real widgets share one sampler through watchOnScreen');
    const cover = new Signals({minimized: false});
    cover.get_frame_rect = () => ({x: 0, y: 0, width: 2000, height: 1200});
    cover.get_window_type = () => 0; cover.showing_on_its_workspace = () => true;
    f.workspace.windows = [cover]; f.display.emit('restacked'); f.flushIdle();
    assert(!f.timers.size, 'covered Network widgets stop sampling');
    cover.minimized = true; cover.emit('notify::minimized'); f.flushIdle(); await settle();
    assert(f.timers.size === 1, 'uncovered widgets sample immediately');
    f.overview.emit('showing');
    assert(!f.timers.size, 'overview stops sampling immediately');
    f.overview.emit('hidden'); f.flushIdle(); await settle();
    assert(f.timers.size === 1, 'overview hide resumes sampling through idle alone');
    f.proxy.mode = 3; f.proxy.emit('g-properties-changed');
    assert(!f.timers.size, 'blanked screen stops sampling');
    f.proxy.mode = 0; f.proxy.emit('g-properties-changed'); f.flushIdle(); await settle();
    f.client.primary_connection = null; f.client.emit('notify::primary-connection');
    assert(a.accessible_name === 'Network, Offline' && a._icon.icon_name === 'network-offline-symbolic' && !f.timers.size,
        'offline clears the displayed rates and accessible connection name');
    a.destroy(); b.destroy();
    assert(!f.timers.size && !f.idles.size && !f.laters.size &&
        [f.client, f.primary, f.wifi, f.wifi.ap, f.overview, f.display, f.proxy, cover].every(object => !object.signals.length),
    'widget teardown disconnects the source and every gate listener');
}

{
    const registry = read('lib/desktopWidgets.js'), source = read('features/desktop.js');
    assert(registry.indexOf("{kind: 'network-monitor'") > registry.indexOf("{kind: 'system-monitor'") &&
        registry.slice(registry.indexOf("{kind: 'network-monitor'")).startsWith("{kind: 'network-monitor', app: 'System'"),
    'Network is registered next to System monitor in the existing System picker group');
    const methods = source.slice(source.indexOf('    widgetApp(item)'), source.indexOf('    _popup(source)'));
    const opened = [], item = {type: 'widget', kind: 'network-monitor'};
    let panel = 'gnome-wifi-panel.desktop';
    const Desktop = new Function('isUserSession', 'widgetDefinition', `return class {${methods}};`)(isUserSession, () =>
        ({opens: ['gnome-wifi-panel.desktop', 'gnome-network-panel.desktop']}));
    const desktop = new Desktop();
    desktop._actors = new Map([[item, {_content: {settingsPanel: () => panel}}]]);
    desktop._appSystem = {lookup_app: id => ({activate: () => opened.push(id)})};
    desktop._closeFolder = () => {};
    desktop.open(item);
    panel = 'gnome-network-panel.desktop'; desktop.open(item);
    assert(opened.join() === 'gnome-wifi-panel.desktop,gnome-network-panel.desktop', 'card clicks resolve the current connection-specific Settings panel');
}

print(`network-widgets: ${checks} checks passed`);
