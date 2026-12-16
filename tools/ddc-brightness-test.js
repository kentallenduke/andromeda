import GLib from 'gi://GLib';

import {DdcBrightness, matchDisplays, monitorName, parseDetect, parseGetVcp, scaleBrightnesses,
    stepBrightnesses} from '../lib/ddcBrightness.js';

const dell = `Display 1
   I2C bus:          /dev/i2c-12
   DRM connector:    card1-DP-3
   drm_connector_id: 482
   Monitor:          DEL:AW2725Q:9BHD174`;
const benq = `Display 2
   I2C bus:          /dev/i2c-8
   Monitor:          BNQ:BenQ GW2480:0002`;
const invalid = `Invalid display
   I2C bus:          /dev/i2c-6
   DRM connector:    card0-HDMI-A-2
   Monitor:          DEL:Unresponsive:0003`;
const phantom = `Phantom display
   I2C bus:          /dev/i2c-13
   DRM connector:    card1-DP-4
   Monitor:          DEL:Phantom:0004`;
const monitors = [
    {connector: 'DP-3', displayName: 'Dell Inc. 27"', vendor: 'DEL', product: 'AW2725Q', serial: '0001'},
    {connector: 'HDMI-A-1', displayName: 'BenQ 24"', vendor: 'BNQ', product: 'BenQ GW2480', serial: '0002'},
    {connector: 'HDMI-A-2', displayName: 'Unresponsive', vendor: 'DEL', product: 'Unresponsive', serial: '0003'},
];

function check(condition, message) {
    if (!condition)
        throw new Error(message);
}

function equal(actual, expected, message) {
    check(JSON.stringify(actual) === JSON.stringify(expected), `${message}: ${JSON.stringify(actual)}`);
}

function idle() {
    return new Promise(resolve => GLib.idle_add_once(GLib.PRIORITY_DEFAULT_IDLE, resolve));
}

function fixture() {
    const commands = [];
    const backend = new DdcBrightness({getMonitors: () => monitors,
        spawn: (argv, cancellable) => new Promise((resolve, reject) => {
            commands.push({argv, cancellable, resolve, reject});
        })});
    return {backend, commands};
}

async function detected(fixture, output = dell) {
    const {backend, commands} = fixture;
    backend.start();
    check(commands.length === 0, 'Initial detect is deferred to an idle');
    await idle();
    equal(commands[0].argv, ['ddcutil', 'detect', '--terse'], 'Detect command');
    commands[0].resolve(output);
    await idle();
}

equal(parseDetect(dell), [{bus: 12, connector: 'DP-3', vendor: 'DEL', product: 'AW2725Q', serial: '9BHD174'}],
    'Parse the desktop sample');
equal(parseDetect(`${dell}\n\n${phantom}`), parseDetect(dell), 'Phantom fields cannot overwrite Display 1');
equal(parseDetect(`Display 1
   I2C bus: /dev/i2c-14
   DRM connector: card1-DP-3-1
   Monitor: DEL:AW2725Q:9BHD174
Other output
   I2C bus: /dev/i2c-16
   DRM connector: card1-DP-3
Display 2
   I2C bus: /dev/i2c-15
   DRM connector: card1-DP-3-2
   Monitor: DEL:AW2725Q:9BHD174`), [
    {bus: 14, connector: 'DP-3-1', vendor: 'DEL', product: 'AW2725Q', serial: '9BHD174'},
    {bus: 15, connector: 'DP-3-2', vendor: 'DEL', product: 'AW2725Q', serial: '9BHD174'},
], 'Parse both MST displays and ignore fields under other headings');
const parsed = parseDetect(`${dell}\n\n${invalid}\n\n${benq}`);
equal(parsed.map(display => display.bus), [12, 8], 'Parse both displays and skip the invalid block');
equal(matchDisplays([...parsed, {connector: 'DP-9', bus: 31}], monitors), [
    {connector: 'DP-3', bus: 12, name: 'Dell AW2725Q', value: 0, max: 0, available: false},
    {connector: 'HDMI-A-1', bus: 8, name: 'BenQ GW2480', value: 0, max: 0, available: false},
], 'Prefer connector, fall back to EDID, and drop unmatched results');
equal(monitorName(monitors[0]), 'Dell AW2725Q', 'Use the display brand and the EDID model');
equal(monitorName({displayName: 'LG Electronics 27"', vendor: 'GSM', product: 'LG ULTRAGEAR'}),
    'LG ULTRAGEAR', 'Keep the model alone when it includes the brand');
equal(monitorName({displayName: 'Lg Electronics 26.5"', product: 'LG ULTRAGEAR'}),
    'LG ULTRAGEAR', 'Strip a fractional size and compare brand words case-insensitively');
for (const suffix of ['Inc.', 'Corporation', 'Corp.', 'Co., Ltd.', 'Ltd.', 'Electronics', 'GmbH', 'AG'])
    equal(monitorName({displayName: `Brand, ${suffix} 27"`, product: 'Model'}), 'Brand Model', `Strip ${suffix}`);
for (const product of ['', 'Unknown', null])
    equal(monitorName({...monitors[0], product}), monitors[0].displayName, 'Keep the full name without a known model');
equal(monitorName({vendor: 'DEL', product: 'AW2725Q'}), 'DEL AW2725Q', 'Use the EDID vendor without a display name');
equal(monitorName({connector: 'DP-3'}), 'DP-3', 'Use the connector when all names are missing');
equal(matchDisplays([...parsed, {connector: 'DP-4', bus: 13}], [...monitors, {...monitors[0], connector: 'DP-4'}])
    .map(display => display.name), ['Dell AW2725Q (DP-3)', 'BenQ GW2480', 'Dell AW2725Q (DP-4)'],
    'Add connectors to both duplicate names');
equal(parseGetVcp('VCP 10 C 40 100\n'), {value: 40, max: 100}, 'Parse the desktop brightness sample');
equal(parseGetVcp('VCP 10 C 0 255'), {value: 0, max: 255}, 'Support zero and non-100 maxima');
for (const output of ['garbage', 'VCP 10 ERR', 'VCP 12 C 40 100', 'VCP 10 C 40 0', 'VCP 10 C 101 100', null])
    equal(parseGetVcp(output), null, 'Reject invalid brightness responses');
equal(scaleBrightnesses([0.4, 0.8, 0], 0.5), [0.25, 0.5, 0], 'Scale displays relative to the brightest');
equal(scaleBrightnesses([0, 0], 0.5), [0.5, 0.5], 'Increase every display when all are at zero');
equal(scaleBrightnesses([0.4, 0.8], 0), [0, 0], 'The main slider can dim every display to zero');
equal(stepBrightnesses([0.5], 0.25), [0.75], 'A key step moves one display');
equal(stepBrightnesses([0.25, 0.5], 0.25), [0.375, 0.75], 'A key step keeps the ratio between displays');
equal(stepBrightnesses([0.5, 1], 0.05), [0.5, 1], 'A step up stops at full brightness');
equal(stepBrightnesses([0.02], -0.05), [0], 'A step down stops at zero');
equal(stepBrightnesses([0, 0], 0.05), [0.05, 0.05], 'A step up leaves zero');
{
    let levels = [0.25, 0.5];
    for (let i = 0; i < 10; i++)
        levels = stepBrightnesses(levels, -0.05);
    equal(levels, [0, 0], 'Repeated steps land on exactly zero');
    equal(stepBrightnesses(levels, 0.05), [0.05, 0.05], 'Both displays rise together from zero');
}

{
    const {backend, commands} = fixture();
    backend.start();
    backend.rescan();
    check(!commands.length, 'Rescan waits for the detect that start() queued');
    await idle();
    backend.rescan();
    check(commands.length === 1, 'Rescan leaves a running detect alone');
    commands[0].resolve(dell);
    await idle();
    check(backend.displays.length === 1, 'The first detect keeps its result');
    backend.destroy();
}

{
    const f = fixture();
    const {backend, commands} = f;
    await detected(f, invalid);
    check(!backend.displays.length && commands.length === 1, 'An unresponsive monitor leaves no display');
    const rescan = backend.rescan();
    backend.rescan();
    equal(commands.slice(1).map(command => command.argv), [['ddcutil', 'detect', '--terse']],
        'Rescan looks for displays once while a scan runs');
    commands[1].resolve(dell);
    await idle();
    commands[2].resolve('VCP 10 C 24 100');
    await rescan;
    check(backend.displays[0].available && backend.displays[0].value === 24, 'Rescan finds a monitor that answers again');
    const reread = backend.rescan();
    backend.rescan();
    equal(commands.slice(3).map(command => command.argv), [['ddcutil', 'getvcp', '10', '--bus', '12', '--brief']],
        'Rescan only reads known displays, once at a time');
    commands[3].resolve('VCP 10 C 30 100');
    await reread;
    backend.destroy();
    await backend.rescan();
    check(commands.length === 4, 'Rescan does nothing after destroy');
}

{
    const f = fixture();
    const {backend, commands} = f;
    await detected(f, `${dell}\n${benq}`);
    commands[1].resolve('VCP 10 C 40 100');
    commands[2].resolve('VCP 10 C 80 200');
    await idle();
    const [aw2725q, gw2480] = backend.displays;
    let changes = 0;
    backend.connect('displays-changed', () => changes++);
    backend.monitorsChanged();
    backend.monitorsChanged();
    check(commands.length === 3 && backend.displays[0] === aw2725q && backend.displays[1] === gw2480 && !changes,
        'Keep both displays during the debounce');
    await new Promise(resolve => GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, 1050, resolve));
    equal(commands.slice(3).map(command => command.argv), [['ddcutil', 'detect', '--terse']],
        'Debounced monitor changes run one detect');
    check(backend.displays[0] === aw2725q && backend.displays[1] === gw2480 && !changes,
        'Keep both displays until detect returns');
    commands[3].resolve(`${benq}\n${dell}`);
    await idle();
    check(backend.displays[0] === aw2725q && backend.displays[1] === gw2480 && !changes &&
        aw2725q.available && aw2725q.value === 40 && aw2725q.max === 100 &&
        gw2480.available && gw2480.value === 80 && gw2480.max === 200,
        'Unchanged connector/bus pairs keep their object, order and brightness state');
    commands[4].resolve('VCP 10 C 40 100');
    commands[5].resolve('VCP 10 C 80 200');
    await idle();
    check(!changes, 'Refreshing unchanged displays emits no signal');

    backend.setBrightness(aw2725q, 0.5);
    backend.setBrightness(aw2725q, 0.6);
    backend.setBrightness(gw2480, 0.5);
    backend.setBrightness(gw2480, 0.6);
    changes = 0;
    const rescan = backend._detect();
    commands[8].resolve(dell.replace('/dev/i2c-12', '/dev/i2c-8'));
    await rescan;
    const [replacement] = backend.displays;
    check(changes === 1 && backend.displays.length === 1 && replacement !== aw2725q &&
        replacement.connector === aw2725q.connector && replacement.bus === 8 && !replacement.available &&
        commands.length === 9, 'Replace the moved display, drop the missing one and defer the read on the busy bus');
    commands[6].resolve('');
    commands[7].resolve('');
    await idle();
    equal(commands.slice(9).map(command => command.argv), [['ddcutil', 'getvcp', '10', '--bus', '8', '--brief']],
        'Discard both obsolete writes and read the replacement after its bus drains');
    commands[9].resolve('VCP 10 C 30 100');
    await idle();
    check(replacement.available && replacement.value === 30 && replacement.max === 100,
        'The replacement becomes available without reopening Quick Settings');
    backend.destroy();
}

{
    const f = fixture();
    const {backend, commands} = f;
    await detected(f, `${dell}\n${benq}`);
    equal(commands.slice(1).map(command => command.argv), [
        ['ddcutil', 'getvcp', '10', '--bus', '12', '--brief'],
        ['ddcutil', 'getvcp', '10', '--bus', '8', '--brief'],
    ], 'Read each display after detecting it');
    commands[1].resolve('VCP 10 C 40 100');
    commands[2].resolve('VCP 10 C 80 200');
    await idle();
    check(backend.displays.every(display => display.available), 'Good reads enable both displays');
    const refresh = backend.refresh();
    commands[3].resolve('garbage');
    commands[4].reject(new Error('i2c read failed'));
    await refresh;
    check(backend.displays.every(display => !display.available), 'Garbage and a failed read disable their displays');
    backend.destroy();
}

{
    const f = fixture();
    const {backend, commands} = f;
    await detected(f);
    commands[1].resolve('VCP 10 C 40 200');
    await idle();
    const [display] = backend.displays;
    const oldRead = backend.refresh();
    backend.setBrightness(display, 0.25);
    for (let i = 1; i <= 10; i++)
        backend.setBrightness(display, 0.25 + i / 100);
    equal(commands.slice(3).map(command => command.argv), [
        ['ddcutil', 'setvcp', '10', '50', '--bus', '12', '--noverify'],
    ], 'Ten changes during a write send no additional command until it finishes');

    commands[3].resolve('');
    await idle();
    equal(commands[4].argv, ['ddcutil', 'setvcp', '10', '70', '--bus', '12', '--noverify'],
        'The second write sends the final requested value');
    check(commands.length === 5, 'Wait for the pending write before retrying the read');
    commands[4].resolve('');
    await idle();
    equal(commands.slice(5).map(command => command.argv), [['ddcutil', 'getvcp', '10', '--bus', '12', '--brief']],
        'Retry the read once after both writes finish');
    commands[2].resolve('VCP 10 C 40 200');
    await oldRead;
    equal(display.value, 70, 'Ignore a read that predates a write even when the write has finished');
    commands[5].resolve('VCP 10 C 70 200');
    await idle();

    let changes = 0;
    backend.connect('displays-changed', () => changes++);
    const lateRead = backend.refresh();
    backend.setBrightness(display, 0.4);
    backend.setBrightness(display, 0.5);
    const savedChanges = changes;
    backend.destroy();
    check(commands[6].cancellable.is_cancelled() && !backend.displays.length, 'Destroy cancels the active request');
    commands[6].resolve('VCP 10 C 90 200');
    commands[7].resolve('');
    await lateRead;
    await idle();
    check(commands.length === 8 && changes === savedChanges && display.value === 100,
        'Late results cannot change state, emit signals, or start the pending write');
}

{
    const {backend, commands} = fixture();
    backend.start();
    backend.setDisplaysForTest([{connector: 'DP-3', bus: 12, name: 'Fixture', value: 40, max: 100, available: true}]);
    await idle();
    await backend.refresh();
    backend.setBrightness(backend.displays[0], 0.505);
    check(commands.length === 0 && backend.displays[0].value === 50.5, 'Injected displays use no subprocesses');
    backend.destroy();
}

{
    const {backend, commands} = fixture();
    backend.start();
    backend.destroy();
    await idle();
    check(commands.length === 0, 'Destroy removes the initial detect idle before it runs');
}

print('DDC brightness checks passed');
