import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const DEVICE_PLACEHOLDERS = new Set([
    'to be filled by o.e.m.', 'default string', 'system product name', 'none', 'not applicable', '0', '1.0',
]);

export function formatSystemInfo({andromeda, install, shell, session, os, kernel, device, cpu, threads,
    memoryKb, gpus = [], displays = [], textScale}) {
    const sessionName = session && `${session[0].toUpperCase()}${session.slice(1).toLowerCase()}`;
    const lines = [
        install ? `Andromeda: ${andromeda || 'unknown'} (${install})` : `Andromeda: ${andromeda || 'unknown'}`,
        sessionName ? `GNOME Shell: ${shell || 'unknown'} (${sessionName})` : `GNOME Shell: ${shell || 'unknown'}`,
        `OS: ${os || 'unknown'}`,
        `Kernel: ${kernel || 'unknown'}`,
    ];
    if (device)
        lines.push(`Device: ${device}`);
    lines.push(cpu && threads ? `CPU: ${cpu} (${threads} threads)` : `CPU: ${cpu || 'unknown'}`);
    lines.push(memoryKb > 0 ? `Memory: ${Math.max(1, Math.ceil(memoryKb / 1024 / 1024))} GB` : 'Memory: unknown');

    if (!gpus.length)
        lines.push('Graphics: unknown');
    gpus.forEach(({vendorId, deviceId, name, driver}, i) => {
        const label = gpus.length === 1 ? 'Graphics' : `Graphics ${i + 1}`;
        const gpuName = name || (vendorId && deviceId ? `${vendorId}:${deviceId}` : 'unknown');
        lines.push(driver ? `${label}: ${gpuName} (${driver})` : `${label}: ${gpuName}`);
    });
    displays.forEach(({width, height, scale, refreshMhz, rotated, builtin, name}, i) => {
        const size = width > 0 && height > 0 ? `${width}x${height}` : 'unknown';
        const parts = [size, `scale ${scale > 0 ? formatScale(scale) : 'unknown'}`];
        if (refreshMhz > 0)
            parts.push(`${Math.round(refreshMhz / 1000)} Hz`);
        if (rotated)
            parts.push('rotated');
        if (builtin)
            parts.push('built-in');
        else if (name)
            parts.push(name);
        lines.push(`Display ${i + 1}: ${parts.join(', ')}`);
    });
    if (textScale > 0 && textScale !== 1)
        lines.push(`Text size: ${formatScale(textScale)}x`);
    return lines.map(line => line.replace(/\s*[\r\n\u2028\u2029]+\s*/gu, ' ')).join('\n');
}

function formatScale(scale) {
    return Number(scale.toFixed(2));
}

export function parseCpuModel(cpuinfoText) {
    return cpuinfoText?.match(/^model name[ \t]*:[ \t]*(\S[^\r\n]*)/m)?.[1].trim() ||
        cpuinfoText?.match(/^Model[ \t]*:[ \t]*(\S[^\r\n]*)/m)?.[1].trim() ||
        cpuinfoText?.match(/^Hardware[ \t]*:[ \t]*(\S[^\r\n]*)/m)?.[1].trim() || null;
}

export function parseMemTotalKb(meminfoText) {
    const match = meminfoText?.match(/^MemTotal:[ \t]*(\d+)[ \t]+kB[ \t]*\r?$/m);
    return match ? Number(match[1]) : null;
}

function pciId(value) {
    const id = value?.toLowerCase().replace(/^0x/, '');
    return /^[0-9a-f]{4}$/.test(id) ? id : null;
}

export function pciName(pciIdsText, vendorId, deviceId) {
    vendorId = pciId(vendorId);
    deviceId = pciId(deviceId);
    if (!pciIdsText || !vendorId || !deviceId)
        return null;
    const vendor = new RegExp(`^${vendorId}[ \\t]+(\\S[^\\r\\n]*)`, 'im').exec(pciIdsText);
    if (!vendor)
        return null;
    // A new vendor or class header ends the search for this vendor's device.
    const device = new RegExp(`^(?:\\t${deviceId}[ \\t]+(\\S[^\\r\\n]*)|[0-9a-f]{4}[ \\t]|C [0-9a-f]{2}[ \\t])`, 'gim');
    device.lastIndex = vendor.index + vendor[0].length;
    const match = device.exec(pciIdsText);
    return match?.[1] ? `${vendor[1].trim()} ${match[1].trim()}` : null;
}

function deviceField(value) {
    const field = value?.trim();
    return field && !DEVICE_PLACEHOLDERS.has(field.toLowerCase()) ? field : null;
}

export function deviceName(vendor, product, version) {
    product = deviceField(product);
    if (!product)
        return null;
    vendor = deviceField(vendor);
    version = deviceField(version);
    const name = vendor && !product.toLowerCase().startsWith(vendor.toLowerCase()) ? `${vendor} ${product}` : product;
    return version ? `${name} (${version})` : name;
}

function readText(path) {
    try {
        const [, bytes] = GLib.file_get_contents(path);
        return new TextDecoder().decode(bytes).trim() || null;
    } catch {
        return null;
    }
}

function installType(path) {
    if (GLib.file_test(path, GLib.FileTest.IS_SYMLINK) || GLib.file_test(`${path}/.git`, GLib.FileTest.EXISTS))
        return 'git checkout';
    if (path.startsWith('/usr/'))
        return 'system install';
    if (path.startsWith(`${GLib.get_user_data_dir()}/`))
        return 'user install';
    return null;
}

function drmDevicePaths() {
    const cards = [];
    let dir;
    try {
        dir = GLib.Dir.open('/sys/class/drm', 0);
        let entry;
        while ((entry = dir.read_name()) !== null) {
            if (/^card\d+$/.test(entry))
                cards.push(entry);
        }
    } catch {
        // DRM might not be available.
    } finally {
        if (dir)
            dir.close();
    }
    return cards.sort((a, b) => Number(a.slice(4)) - Number(b.slice(4)))
        .map(card => `/sys/class/drm/${card}/device`);
}

function graphics() {
    const devices = drmDevicePaths();
    if (!devices.length)
        return [];
    const pciIds = readText('/usr/share/hwdata/pci.ids') || readText('/usr/share/misc/pci.ids');
    return devices.map(path => {
        const vendorId = pciId(readText(`${path}/vendor`));
        const deviceId = pciId(readText(`${path}/device`));
        let driver = null;
        try {
            driver = GLib.path_get_basename(GLib.file_read_link(`${path}/driver`));
        } catch {
            // A device may have no driver link.
        }
        return {vendorId, deviceId, name: pciName(pciIds, vendorId, deviceId), driver};
    });
}

const unpack = value => value?.deepUnpack?.() ?? value;

export function mutterDisplays(state) {
    const [, monitors, logicalMonitors] = state;
    const monitorsByConnector = new Map(monitors.map(monitor => [monitor[0][0], monitor]));
    const ordered = [...logicalMonitors].sort((a, b) => Number(b[4]) - Number(a[4]));
    const displays = [];
    for (const [, , scale, transform, , specs] of ordered) {
        for (const [connector] of specs) {
            const monitor = monitorsByConnector.get(connector);
            if (!monitor)
                continue;
            const [[, vendor, product], modes, props] = monitor;
            const mode = modes.find(candidate => unpack(candidate[6]['is-current']));
            if (!mode)
                continue;
            const [, width, height, refresh] = mode;
            const builtin = Boolean(unpack(props['is-builtin']));
            const name = builtin ? '' : unpack(props['display-name']) || [vendor, product].filter(Boolean).join(' ');
            displays.push({width, height, scale, refreshMhz: refresh * 1000,
                rotated: [1, 3, 5, 7].includes(transform), builtin, name});
        }
    }
    return displays;
}

function displayFacts(display) {
    try {
        const reply = Gio.DBus.session.call_sync('org.gnome.Mutter.DisplayConfig',
            '/org/gnome/Mutter/DisplayConfig', 'org.gnome.Mutter.DisplayConfig',
            'GetCurrentState', null, null, Gio.DBusCallFlags.NONE, 1000, null);
        const displays = mutterDisplays(reply.deepUnpack());
        if (displays.length)
            return displays;
    } catch {
        // Mutter may be unavailable on this session bus.
    }
    if (!display)
        return [];
    const monitors = display.get_monitors();
    const displays = [];
    for (let i = 0; i < monitors.get_n_items(); i++) {
        const monitor = monitors.get_item(i);
        const {width, height} = monitor.get_geometry();
        const scale = typeof monitor.get_scale === 'function' ? monitor.get_scale() : monitor.get_scale_factor();
        const builtin = /^(?:eDP|LVDS|DSI)/.test(monitor.get_connector());
        displays.push({
            width: Math.round(width * scale), height: Math.round(height * scale), scale,
            refreshMhz: monitor.get_refresh_rate(),
            rotated: false, builtin,
            name: builtin ? '' : [monitor.get_manufacturer(), monitor.get_model()].filter(Boolean).join(' '),
        });
    }
    return displays;
}

export function collectSystemInfo({metadata, path, shellVersion, display, interfaceSettings}) {
    const dmi = '/sys/class/dmi/id';
    return {
        andromeda: metadata['version-name'] ?? String(metadata.version),
        install: installType(path),
        shell: shellVersion,
        session: GLib.getenv('XDG_SESSION_TYPE'),
        os: GLib.get_os_info('PRETTY_NAME') || [GLib.get_os_info('NAME'), GLib.get_os_info('VERSION_ID')].filter(Boolean).join(' '),
        kernel: readText('/proc/sys/kernel/osrelease'),
        device: deviceName(readText(`${dmi}/sys_vendor`), readText(`${dmi}/product_name`), readText(`${dmi}/product_version`)),
        cpu: parseCpuModel(readText('/proc/cpuinfo')),
        threads: GLib.get_num_processors(),
        memoryKb: parseMemTotalKb(readText('/proc/meminfo')),
        gpus: graphics(),
        displays: displayFacts(display),
        textScale: interfaceSettings.get_double('text-scaling-factor'),
    };
}
