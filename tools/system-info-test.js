// No display or settings: gjs -m tools/system-info-test.js
import GLib from 'gi://GLib';
import {deviceName, formatSystemInfo, mutterDisplays, parseCpuModel, parseMemTotalKb, pciName} from '../lib/systemInfo.js';

function assert(condition, message) {
    if (!condition)
        throw new Error(message);
}

const facts = {
    andromeda: '1.0 Beta 8.0.4', install: 'system install', shell: '51.1', session: 'wayland',
    os: 'Fedora Linux 45 (Workstation Edition)', kernel: '7.3.8-300.fc45.x86_64',
    device: 'Framework Laptop 13 (AMD Ryzen 7040Series)',
    cpu: 'AMD Ryzen 7 7840U w/ Radeon 780M Graphics', threads: 16,
    memoryKb: parseMemTotalKb('MemTotal: 32594484 kB\nMemFree: 4111924 kB'),
    gpus: [{vendorId: '1002', deviceId: '15bf', name: 'Advanced Micro Devices, Inc. [AMD/ATI] Phoenix1', driver: 'amdgpu'}],
    displays: [
        {width: 2560, height: 1600, scale: 1.6666667, refreshMhz: 60000, rotated: false, builtin: true, name: ''},
        {width: 3840, height: 2160, scale: 1.5, refreshMhz: 239999, rotated: false, builtin: false, name: 'Dell AW2725Q'},
    ],
    textScale: 1.25,
};
const expected = `Andromeda: 1.0 Beta 8.0.4 (system install)
GNOME Shell: 51.1 (Wayland)
OS: Fedora Linux 45 (Workstation Edition)
Kernel: 7.3.8-300.fc45.x86_64
Device: Framework Laptop 13 (AMD Ryzen 7040Series)
CPU: AMD Ryzen 7 7840U w/ Radeon 780M Graphics (16 threads)
Memory: 32 GB
Graphics: Advanced Micro Devices, Inc. [AMD/ATI] Phoenix1 (amdgpu)
Display 1: 2560x1600, scale 1.67, 60 Hz, built-in
Display 2: 3840x2160, scale 1.5, 240 Hz, Dell AW2725Q
Text size: 1.25x`;
assert(formatSystemInfo(facts) === expected, 'the complete report matches the spec example');
assert(formatSystemInfo({...facts, hostname: 'workstation-local', user: 'test-user'}) === expected,
    'the report excludes stray hostname and user fields');
assert(formatSystemInfo({shell: '51', textScale: 1}) === `Andromeda: unknown
GNOME Shell: 51
OS: unknown
Kernel: unknown
CPU: unknown
Memory: unknown
Graphics: unknown`, 'missing facts use unknown or omit the optional line or suffix');

const twoGpus = formatSystemInfo({...facts, gpus: [...facts.gpus, {vendorId: '8086', deviceId: '7d55'}]});
assert(twoGpus.includes('Graphics 1: Advanced Micro Devices, Inc. [AMD/ATI] Phoenix1 (amdgpu)\nGraphics 2: 8086:7d55\n'),
    'multiple graphics lines are numbered and missing PCI names fall back to IDs');
const scaleTwo = formatSystemInfo({displays: [{width: 1920, height: 1080, scale: 2, refreshMhz: 0}]});
assert(scaleTwo.endsWith('Display 1: 1920x1080, scale 2'), 'integer scale has no decimals and unknown refresh and name are omitted');

const panel = ['eDP-1', 'BOE', 'Panel', 'private-panel-serial'];
const portrait = ['DP-1', 'DEL', 'AW2725Q', 'private-portrait-serial'];
const mirror = ['HDMI-1', 'Acer', 'Monitor', 'private-mirror-serial'];
const mode = (id, width, height, refresh, preferredScale, current) =>
    [id, width, height, refresh, preferredScale, [1, preferredScale], {'is-current': new GLib.Variant('b', current)}];
const state = new GLib.Variant('(ua((ssss)a(siiddada{sv})a{sv})a(iiduba(ssss)a{sv})a{sv})', [42, [
    [portrait, [mode('portrait', 1920, 1080, 59.94, 1, true)],
        {'is-builtin': new GLib.Variant('b', false), 'display-name': new GLib.Variant('s', 'Dell AW2725Q')}],
    [mirror, [mode('mirror', 1920, 1080, 60, 1, true)], {}],
    [panel, [mode('low', 1920, 1200, 60, 1, false), mode('panel', 2560, 1600, 120, 2, true)],
        {'is-builtin': new GLib.Variant('b', true), 'display-name': new GLib.Variant('s', 'Built-in panel')}],
], [
    [1536, 0, 1, 1, false, [portrait, mirror], {}],
    [0, 0, 1.6666666, 0, true, [panel], {}],
], {}]).deepUnpack();
const displays = mutterDisplays(state);
const report = formatSystemInfo({displays});
assert(report.endsWith(`Display 1: 2560x1600, scale 1.67, 120 Hz, built-in
Display 2: 1920x1080, scale 1, 60 Hz, rotated, Dell AW2725Q
Display 3: 1920x1080, scale 1, 60 Hz, rotated, Acer Monitor`),
'Mutter uses the current mode and logical scale, lists the primary first, and includes each mirrored monitor');
assert(state[2][0][5][0][0] === portrait[0], 'parsing preserves the logical monitor order in the input');
assert(!JSON.stringify(displays).includes('private-') && !report.includes('private-'),
    'Mutter monitor serials are excluded from the facts and report');
assert(mutterDisplays([42, state[1], [], {}]).length === 0, 'Mutter omits monitors outside the active layout');
for (const transform of [0, 1, 2, 3, 4, 5, 6, 7]) {
    const logical = [0, 0, 1, transform, true, [portrait], {}];
    const [display] = mutterDisplays([42, state[1], [logical], {}]);
    assert(display.rotated === (transform % 2 === 1), `Mutter reports a quarter turn for the applicable transform ${transform}`);
}

assert(formatSystemInfo({memoryKb: parseMemTotalKb('MemTotal: 33554432 kB')}).includes('Memory: 32 GB'),
    'memory in kB is rounded up to whole GB');
assert(formatSystemInfo({memoryKb: parseMemTotalKb('MemTotal: 512 kB')}).includes('Memory: 1 GB'),
    'known memory displays at least 1 GB');
assert(parseMemTotalKb('MemFree: 4111924 kB') === null, 'memory parsing requires MemTotal');

const pciIds = `# PCI IDs
1002  Advanced Micro Devices, Inc. [AMD/ATI]
\t15bf  Phoenix1
\t\t8086 7d55  Subsystem
8086  Intel Corporation
\t7d55  Graphics controller
C 03  Display controller`;
assert(pciName(pciIds, '0x1002', '0x15BF') === 'Advanced Micro Devices, Inc. [AMD/ATI] Phoenix1',
    'PCI names come from the vendor and its device');
assert(pciName(pciIds, '1002', '7d55') === null, 'PCI lookup stays within the requested vendor and skips subsystems');
assert(pciName(pciIds, '8086', 'ffff') === null && pciName(pciIds, 'ffff', '7d55') === null &&
    pciName(null, '8086', '7d55') === null, 'missing PCI devices, vendors and databases return null');

assert(parseCpuModel('processor\t: 0\nmodel name\t: AMD Ryzen 7\nmodel name\t: Second CPU') === 'AMD Ryzen 7',
    'x86 CPU parsing uses the first model name');
assert(parseCpuModel('model\t: 12\nModel\t: Raspberry Pi 5 Model B') === 'Raspberry Pi 5 Model B',
    'ARM CPU parsing uses Model without matching the x86 model number');
assert(parseCpuModel('Hardware\t: BCM2835') === 'BCM2835', 'ARM CPU parsing can fall back to Hardware');

for (const placeholder of ['To be filled by O.E.M.', 'Default string', 'System Product Name', 'None', 'Not Applicable', '0', '1.0']) {
    assert(deviceName('LENOVO', placeholder, 'ThinkPad') === null, `device skips placeholder product ${placeholder}`);
    assert(deviceName('LENOVO', '21K5', placeholder) === 'LENOVO 21K5', `device skips placeholder version ${placeholder}`);
}
assert(deviceName('LENOVO', 'Lenovo 21K5', 'ThinkPad') === 'Lenovo 21K5 (ThinkPad)', 'device does not repeat the vendor');
assert(deviceName('LENOVO', null, 'ThinkPad') === null, 'device requires a product name');

print('PASS: system info formatting, privacy, Mutter displays and hardware parsers');
