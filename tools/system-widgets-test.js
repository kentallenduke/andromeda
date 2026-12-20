// gjs -m tools/system-widgets-test.js
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import GWeather from 'gi://GWeather';
import {cpuUsage, globFiles, gpuUsage, parseCpu, parseMemory, parseNumber, pickCpuTemperature, readText,
    ringError, temperatureFraction, temperatureText} from '../lib/widgets/systemData.js';

let checks = 0;
function assert(value, message) {
    if (!value) throw new Error(message);
    checks++;
}
const near = (actual, expected, message, tolerance = 1e-9) => assert(Math.abs(actual - expected) <= tolerance, `${message}: ${actual}`);

const a = parseCpu('cpu  100 20 30 400 50 6 7 8 90 10\ncpu0 10 20 30 40\n');
assert(a.total === 621 && a.idle === 450, 'CPU excludes guest counters and includes iowait in idle');
near(cpuUsage(a, parseCpu('cpu  130 20 40 440 70 6 7 8 100 20')), 0.4, 'CPU busy delta');
for (const invalid of ['', 'cpu0 1 2 3 4', 'cpu 1 2 3', 'cpu 1 NaN 3 4', 'cpu -1 2 3 4'])
    assert(parseCpu(invalid) === null, 'malformed CPU is unavailable');
assert(cpuUsage(null, a) === null && cpuUsage(a, a) === null && cpuUsage(a, {total: 700, idle: 1}) === null,
    'CPU first, zero and reset deltas are unavailable');
const memory = parseMemory('MemTotal:       16000000 kB\nMemFree: 4000000 kB\nMemAvailable:    9000000 kB\n');
assert(memory.used === 7000000 * 1024 && memory.total === 16000000 * 1024 && memory.fraction === 7 / 16,
    'RAM uses MemAvailable and converts kB to bytes');
assert(parseMemory('MemTotal: 0 kB\nMemAvailable: 1 kB\n') === null && parseMemory('MemTotal: 40 kB') === null,
    'incomplete RAM has no invented estimate');
assert(parseNumber(' 0\n') === 0 && parseNumber('') === null && parseNumber('NaN') === null, 'sysfs numeric parsing');
for (const driver of ['xe', 'i915']) {
    assert(gpuUsage(driver, null, [5], 2000) === null, `${driver}: first residency has no delta`);
    near(gpuUsage(driver, [10, 20], [1010, 520], 2000), 0.75, `${driver}: highest GT wins`);
    assert(gpuUsage(driver, [100], [20], 2000) === null, `${driver}: counter reset is unavailable`);
    assert(gpuUsage(driver, [0], [5000], 2000) === 0 && gpuUsage(driver, [0], [0], 2000) === 1,
        `${driver}: residency results clamp to 0..1`);
    assert(gpuUsage(driver, [0], [100], 0) === null, `${driver}: no zero wall interval`);
}
near(gpuUsage('amdgpu', null, [37], 0), 0.37, 'amdgpu reads a direct percent');
assert(gpuUsage('amdgpu', null, [120], 1) === 1 && gpuUsage(null, null, [], 0) === null, 'GPU direct clamp and absent fallback');
const hwmon = (name, label, path = name) => ({name, sensors: [{label, path}]});
const hwmons = [hwmon('zenpower', 'Tdie'), hwmon('k10temp', 'Tctl'), hwmon('coretemp', 'Package id 0')];
assert(pickCpuTemperature(hwmons) === 'coretemp', 'CPU package wins regardless of hwmon enumeration order');
assert(pickCpuTemperature(hwmons.slice(0, 2)) === 'k10temp', 'Tctl fallback');
assert(pickCpuTemperature([hwmons[0]]) === 'zenpower', 'zenpower fallback');
assert(pickCpuTemperature([hwmon('coretemp', 'Core 0')], [{type: 'x86_pkg_temp', path: '/thermal'}]) === '/thermal',
    'individual core readings do not replace the package');
assert(pickCpuTemperature([], []) === null, 'missing temperature remains absent');
assert(temperatureText(20, GWeather.TemperatureUnit.FAHRENHEIT) === '68°' &&
    temperatureText(20, GWeather.TemperatureUnit.CENTIGRADE) === '20°', 'GWeather temperature units');
assert(temperatureText(null) === '—' && temperatureFraction(30) === 0 && temperatureFraction(100) === 1 &&
    temperatureFraction(61) === 31 / 70, 'temperature unavailable and 30–100 scale');
assert(!ringError(0.85) && ringError(0.85001) && !ringError(85, true) && ringError(85.01, true), 'strict ring thresholds');

{
    const folder = GLib.dir_make_tmp('andromeda-system-XXXXXX');
    const directories = ['card0', 'card0/device', 'card0/device/tile0', 'card0/device/tile0/gt0', 'card0/device/tile0/gt0/gtidle'];
    const path = `${folder}/${directories.at(-1)}/idle_residency_ms`;
    try {
        GLib.mkdir_with_parents(`${folder}/${directories.at(-1)}`, 0o700);
        GLib.file_set_contents(path, '1234\n');
        const cancellable = new Gio.Cancellable();
        const matches = await globFiles(`${folder}/card*/device/tile*/gt*/gtidle/idle_residency_ms`, cancellable);
        assert(matches.length === 1 && matches[0] === path && await readText(path, cancellable) === '1234\n',
            'real Gio async directory enumeration and load_contents work together');
        cancellable.cancel();
        assert(await readText(path, cancellable) === null && !(await globFiles(`${folder}/card*`, cancellable)).length,
            'real cancelled Gio reads and enumeration stop cleanly');
    } finally {
        Gio.File.new_for_path(path).delete(null);
        for (const directory of directories.reverse()) Gio.File.new_for_path(`${folder}/${directory}`).delete(null);
        Gio.File.new_for_path(folder).delete(null);
    }
}

print(`system-widgets: ${checks} checks passed`);
