// gjs -m tools/system-widgets-test.js — parsers and the real shared lifecycles.
import Cairo from 'cairo';
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import GWeather from 'gi://GWeather';
import Pango from 'gi://Pango';
import PangoCairo from 'gi://PangoCairo';

import {DESKTOP_PITCH, gridSize, legacyGridSize} from '../lib/desktopStore.js';
import {subtractBar} from '../lib/taskbarGeometry.js';
import {cpuUsage, globFiles, gpuUsage, parseCpu, parseMemory, parseNumber, pickCpuTemperature, readText,
    ringError, temperatureFraction, temperatureText} from '../lib/widgets/systemData.js';
import {environment, read, settle} from './widget-test-utils.js';
import {pngPixels} from './probe/probe-ext/lottiePixels.js';
import {isUserSession} from '../lib/sessionMode.js';

let checks = 0;
function assert(value, message) {
    if (!value) throw new Error(message);
    checks++;
}
const near = (actual, expected, message, tolerance = 1e-9) => assert(Math.abs(actual - expected) <= tolerance, `${message}: ${actual}`);

{
    const registry = read('lib/desktopWidgets.js');
    const definitions = ['system-monitor', 'disk-space'].map(kind => ({kind,
        opens: new Function(`return ${registry.slice(registry.indexOf(`{kind: '${kind}'`))
            .match(/opens: (\[[\s\S]*?\])/)[1]};`)()}));
    const ids = ['io.missioncenter.MissionCenter.desktop', 'net.nokyan.Resources.desktop',
        'org.gnome.SystemMonitor.desktop', 'gnome-system-monitor.desktop'];
    assert(definitions[0].opens.join() === ids.join(), 'monitor opens Mission Center, Resources, modern then legacy System Monitor');
    const source = read('features/desktop.js');
    const methods = source.slice(source.indexOf('    widgetApp(item)'), source.indexOf('    _popup(source)'));
    const requests = [], installed = new Map(), lookups = [], launchContext = {}, cancellable = {};
    let selects = 0, failed = false;
    const Desktop = new Function('isUserSession', 'WIDGETS', 'widgetDefinition', 'Gio', 'global', 'io', `return class {${methods}};`)(isUserSession, definitions,
        kind => definitions.find(definition => definition.kind === kind) ?? null, Gio,
        {create_app_launch_context: () => launchContext}, (target, ...args) => {
            requests.push({target, args});
            return failed ? Promise.reject(new Error('No software handler')) : Promise.resolve();
        });
    const host = new Desktop();
    Object.assign(host, {_actors: new Map(), _cancellable: cancellable, _closeFolder() {}, select() { selects++; },
        run() { throw new Error('missing apps must never go through the error logger'); },
        _appSystem: {lookup_app: id => { lookups.push(id); return installed.get(id); }}});
    const item = {type: 'widget', kind: 'system-monitor'}, launched = [];
    host._enabled = true; host._store = {items: [item]};
    const menuSource = source.slice(source.indexOf("            const widgetApp = item.type === 'widget'"),
        source.indexOf("            if (item.type === 'file')", source.indexOf('    itemMenu(')));
    const openMenu = () => {
        const rows = [];
        new Function('item', 'add', 'io', 'Gio', 'global', menuSource).call(host, item,
            (label, icon, callback) => rows.push({label, callback}), (target, ...args) => {
                requests.push({target, args});
                return failed ? Promise.reject(new Error('No software handler')) : Promise.resolve();
            }, Gio, {create_app_launch_context: () => launchContext});
        return rows;
    };
    for (const id of ids) installed.set(id, {get_name: () => id, activate: () => launched.push(id)});
    for (const id of ids) {
        host.open(item);
        assert(!launched.length || launched.at(-1) !== id, 'monitor plain activation only selects even with installed apps');
        const rows = openMenu();
        assert(rows.length === 1 && rows[0].label === `Open ${id}`, 'menu resolves the first installed monitor display name');
        rows[0].callback();
        assert(launched.at(-1) === id && requests.length === 0, 'Open menu launches the first installed monitor without appstream');
        installed.delete(id);
    }
    host.open(item); await settle();
    assert(requests.length === 0 && selects === 5, 'missing monitor plain activation selects without an appstream launch');
    const missing = openMenu();
    assert(missing.length === 1 && missing[0].label === 'Get Mission Center', 'missing monitor menu offers Get Mission Center');
    await missing[0].callback();
    assert(requests.length === 1 && requests[0].target === Gio.AppInfo &&
        requests[0].args[0] === 'launch_default_for_uri_async' && requests[0].args[1] === 'launch_default_for_uri_finish' &&
        requests[0].args[2] === 'appstream://io.missioncenter.MissionCenter' && requests[0].args[3] === launchContext &&
        requests[0].args[4] === cancellable, 'Get Mission Center launches appstream asynchronously with the shell context');
    const before = lookups.length;
    installed.set(ids[0], {get_name: () => 'Mission Center', activate: () => launched.push('new Flatpak export')});
    const installedRows = openMenu(); installedRows[0].callback();
    assert(lookups.length > before && installedRows[0].label === 'Open Mission Center' && launched.at(-1) === 'new Flatpak export',
        'menu looks up apps each time, including a Flatpak installed while Shell runs');
    installed.clear(); failed = true;
    await openMenu()[0].callback();
    assert(requests.length === 2, 'failed appstream handler is quietly ignored');
    item.kind = 'disk-space';
    assert(!openMenu().length, 'Disk space hides Open when no app resolves');
    installed.set(definitions[1].opens[0], {get_name: () => 'Disk Usage Analyzer', activate: () => launched.push('disk')});
    host.open(item);
    const diskMenu = openMenu(); diskMenu[0].callback();
    assert(diskMenu[0].label === 'Open Disk Usage Analyzer' && launched.at(-1) === 'disk' && requests.length === 2 && selects === 6,
        'Disk space selects on activation and launches its app only from the menu');
    item.kind = 'eyes'; host.open(item);
    assert(requests.length === 2 && selects === 7, 'other missing widget apps do not launch the monitor fallback');

}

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

{
    const e = environment();
    const {watchOnScreen, coveredRect} = e.load('lib/widgets/onScreen.js', 'watchOnScreen, coveredRect');
    const rect = {x: 100, y: 200, width: 200, height: 150};
    assert(coveredRect(rect, [{x: 0, y: 0, width: 300, height: 350}]), 'a single containing window covers a widget');
    assert(!coveredRect(rect, [{x: 0, y: 0, width: 150, height: 400}, {x: 150, y: 0, width: 150, height: 400}]),
        'two partial windows are not treated as one covering window');
    const parent = new e.Actor();
    const actor = new e.Actor({x: 100, y: 200, width: 200, height: 150, mapped: true});
    parent.add_child(actor);
    const other = new e.Actor({x: 400, y: 200, width: 100, height: 100, mapped: true});
    const changes = [], otherChanges = [];
    const handle = watchOnScreen(actor, active => changes.push(active));
    const second = watchOnScreen(other, active => otherChanges.push(active));
    await settle(); e.flushIdle();
    assert(handle.onScreen && second.onScreen && changes.join() === 'true', 'gate opens after async power property load');
    const window = new e.Signals({minimized: false, rect: {x: 0, y: 0, width: 350, height: 500}});
    window.get_frame_rect = () => window.rect;
    window.get_window_type = () => 0;
    window.showing_on_its_workspace = () => window.showing !== false;
    e.workspace.windows = [window];
    for (const event of ['restacked', 'window-created', 'restacked']) e.display.emit(event);
    assert(e.idles.size === 1 && !e.laters.size, 'display events coalesce into one idle for all widgets');
    e.flushIdle();
    assert(!handle.onScreen && second.onScreen && window.signals.length === 5, 'only the covered card closes and window signals are shared');
    window.minimized = true; window.emit('notify::minimized'); e.flushIdle();
    assert(handle.onScreen, 'minimized window cannot cover a widget');
    window.minimized = false; window.showing = false; window.emit('size-changed'); e.flushIdle();
    assert(handle.onScreen, 'non-showing window cannot cover a widget');
    window.showing = true; window.rect.width = 150; window.emit('position-changed'); e.flushIdle();
    assert(handle.onScreen && changes.join() === 'true,false,true', 'partial coverage and repeated updates do not fire callbacks');
    window.rect.width = 250;
    actor.x = 0; parent.emit('notify::allocation'); e.flushIdle();
    assert(!handle.onScreen, 'ancestor allocation catches a card moved under a window');
    actor.x = 100; parent.emit('notify::allocation'); e.flushIdle();
    assert(handle.onScreen, 'moving a card out from under a window reopens gate');
    for (const mode of ['unlock-dialog', 'gdm', 'user']) {
        e.sessionMode.currentMode = mode; e.sessionMode.emit('updated'); e.flushIdle();
        assert(handle.onScreen === (mode === 'user'), `gate handles ${mode}`);
    }
    e.overview.emit('showing');
    assert(!handle.onScreen, 'overview closes the gate immediately without dispatching an idle');
    e.flushIdle();
    e.overview.emit('hidden');
    assert(!handle.onScreen && e.idles.size === 1 && !e.laters.size, 'overview hide schedules one idle without requesting a redraw');
    e.flushIdle();
    assert(handle.onScreen && second.onScreen && !e.idles.size && !e.laters.size,
        'gate reopens after overview hide when only the idle runs, with no redraw');
    for (const mode of [1, 2, 3, 0]) {
        e.proxy.mode = mode; e.proxy.emit('g-properties-changed'); e.flushIdle();
        assert(handle.onScreen === (mode === 0), `monitor power mode ${mode}`);
    }
    actor.visible = false; actor.emit('notify::visible'); e.flushIdle(); assert(!handle.onScreen, 'invisible card closes');
    actor.visible = true; e.mapped(actor, false); e.flushIdle(); assert(!handle.onScreen, 'unmapped card closes');
    e.mapped(actor, true); e.flushIdle(); assert(handle.onScreen, 'remapped card reopens');
    e.workspace.windows = []; e.workspaceManager.emit('active-workspace-changed'); e.flushIdle();
    assert(!window.signals.length, 'old workspace window listeners disconnect');
    e.display.emit('restacked');
    assert(e.idles.size === 1, 'a pending gate idle exists before teardown');
    handle.destroy(); second.destroy(); handle.destroy();
    assert(!e.idles.size && !e.laters.size && [actor, parent, other, e.proxy, e.overview, e.sessionMode, e.display, e.workspaceManager, e.layoutManager]
        .every(object => !object.signals.length), 'last gate removes every signal and pending idle');
}

function systemFixture(e, driver = 'xe') {
    e.files.set('/proc/stat', 'cpu 100 0 100 800 0 0 0 0');
    e.files.set('/proc/meminfo', 'MemTotal: 16000000 kB\nMemAvailable: 9000000 kB\n');
    const cpuPath = '/sys/class/hwmon/hwmon0';
    e.files.set(`${cpuPath}/name`, 'coretemp\n');
    e.files.set(`${cpuPath}/temp1_label`, 'Package id 0\n');
    e.files.set(`${cpuPath}/temp1_input`, '61000\n');
    const paths = driver === 'xe' ? [0, 1].map(gt => `/sys/class/drm/card0/device/tile0/gt${gt}/gtidle/idle_residency_ms`)
        : driver === 'i915' ? ['/sys/class/drm/card0/gt/gt0/rc6_residency_ms'] : ['/sys/class/drm/card0/device/gpu_busy_percent'];
    for (const path of paths) e.files.set(path, driver === 'amdgpu' ? '37' : '1000');
    return paths;
}

for (const driver of ['xe', 'i915', 'amdgpu']) {
    const e = environment(), paths = systemFixture(e, driver);
    const {SystemSampler} = e.load('lib/widgets/systemData.js', 'SystemSampler');
    const sampler = new SystemSampler(), samples = [], secondSamples = [];
    const first = sampler.watch((data, history, unit) => samples.push({data, history, unit}));
    const second = sampler.watch(data => secondSamples.push(data));
    assert(!e.timers.size, `${driver}: hidden samplers have no timer`);
    first.setActive(true); second.setActive(true); await settle();
    assert(e.timers.size === 1 && [...e.timers.values()][0].delay === 2000, `${driver}: visible widgets share exactly one 2 s source`);
    assert(samples.length === 1 && secondSamples.length === 1 && sampler.data.cpu === null &&
        sampler.data.gpu === (driver === 'amdgpu' ? 0.37 : null), `${driver}: immediate sample with deltas unavailable`);
    assert(sampler.data.cpuTemp === 61 && sampler.data.gpuTemp === null, `${driver}: integrated GPU has no invented temperature`);
    e.files.set('/proc/stat', 'cpu 140 0 100 860 0 0 0 0');
    for (const [i, path] of paths.entries()) e.files.set(path, driver === 'amdgpu' ? '58' : `${i ? 1500 : 2000}`);
    e.tick(2000); await settle();
    near(sampler.data.cpu, 0.4, `${driver}: second CPU sample`);
    near(sampler.data.gpu, driver === 'amdgpu' ? 0.58 : paths.length > 1 ? 0.75 : 0.5, `${driver}: second GPU sample`);
    const count = samples.length;
    e.temperatureSettings.unit = GWeather.TemperatureUnit.FAHRENHEIT;
    e.temperatureSettings.emit('changed::temperature-unit');
    assert(samples.length === count + 1 && samples.at(-1).unit === GWeather.TemperatureUnit.FAHRENHEIT,
        `${driver}: preference change republishes without polling`);
    for (let i = 0; i < 35; i++) { e.tick(2000); await settle(); }
    assert(Object.values(sampler.history).every(history => history.length === 30), `${driver}: all histories bound to 30 samples`);
    first.setActive(false);
    assert(e.timers.size === 1, `${driver}: another visible subscriber keeps timer`);
    second.setActive(false);
    assert(!e.timers.size && !e.temperatureSettings.signals.length, `${driver}: last hidden monitor stops sampling and unit listener`);
    const before = samples.length;
    first.setActive(true); first.setActive(false); await settle();
    assert(samples.length === before && !e.timers.size, `${driver}: cancelled async completion cannot publish`);
    first.setActive(true); await settle();
    assert(sampler.data.cpu === null && sampler.data.gpu === (driver === 'amdgpu' ? 0.58 : null), `${driver}: resume resets delta baselines`);
    first.destroy(); second.destroy();
    assert(!sampler.users.size && !e.timers.size && !e.temperatureSettings.signals.length, `${driver}: destroy releases all resources`);
}

{
    const e = environment();
    const paths = systemFixture(e, 'xe');
    for (const path of paths) e.files.set(path, 'unreadable');
    const fallback = '/sys/class/drm/card0/gt/gt0/rc6_residency_ms';
    e.files.set(fallback, '1000');
    e.files.set('/sys/class/drm/card0/device/gpu_busy_percent', '99');
    e.files.set('/sys/class/drm/card0/device/hwmon/hwmon4/temp1_input', '45000');
    const {SystemSampler} = e.load('lib/widgets/systemData.js', 'SystemSampler');
    const sampler = new SystemSampler(), handle = sampler.watch(() => {});
    handle.setActive(true); await settle();
    assert(sampler._hardware.gpu.kind === 'i915' && sampler.data.gpuTemp === 45,
        'unreadable xe falls through to i915 before amdgpu; own-device GPU temperature is read');
    handle.destroy();
}

{
    const e = environment();
    const scale = () => e.bindings.St.ThemeContext.get_for_stage().scale_factor;
    let textScale = 1;
    e.clutter.ActorAlign = {FILL: 0, START: 1, CENTER: 2};
    e.clutter.Orientation = {VERTICAL: 1};
    e.Actor.prototype.get_style = function () { return this.style ?? null; };
    e.Actor.prototype.get_preferred_width = function (height) { return this.vfunc_get_preferred_width(height); };
    e.Actor.prototype.get_preferred_height = function (width) { return this.vfunc_get_preferred_height(width); };
    e.Actor.prototype.vfunc_get_preferred_width = () => [0, 0];
    e.Actor.prototype.vfunc_get_preferred_height = () => [0, 0];
    const desktopSource = read('features/desktop.js');
    const geometry = new Function('gridSize', 'legacyGridSize', 'DESKTOP_PITCH', 'subtractBar', 'unit', 'Main',
        `return function ${desktopSource.match(/    _geometry\(\) \{[\s\S]*?\n    \}/)[0].trim()};`);
    const frameLayout = new Function(`${desktopSource.match(/function widgetFrameLayout\([\s\S]*?\n\}/)[0]}; return widgetFrameLayout;`)();
    const desktopCard = (w, h, s, monitorScale) => {
        const monitor = {index: 0, x: 0, y: 0, width: 1366 * s, height: 768 * s};
        const g = geometry(gridSize, legacyGridSize, DESKTOP_PITCH, subtractBar, () => s, {layoutManager: {primaryMonitor: monitor,
            getWorkAreaForMonitor: () => ({...monitor, height: 688 * s})}}).call({_stageViewScale: () => monitorScale});
        // Desktop items span a cell plus each extra grid pitch; the card has 8 dp margins.
        return frameLayout(g.cell + (w - 1) * g.dx, g.cell + (h - 1) * g.dy, s).card;
    };
    let allocating = false;
    const allocateActor = e.Actor.prototype.allocate;
    e.Actor.prototype.set_scale = function (x, y) { this.scale_x = x; this.scale_y = y; };
    e.Actor.prototype.allocate = function (box) {
        const previous = allocating;
        allocating = true;
        try { return allocateActor.call(this, box); } finally { allocating = previous; }
    };
    Object.defineProperty(e.Actor.prototype, 'visible', {
        get() { return this._visible; },
        set(value) {
            if (allocating) throw new Error('visibility change during allocation');
            this.alive();
            this._visible = value;
            this.visibilityChanges = (this.visibilityChanges ?? 0) + 1;
        },
    });
    class Label extends e.Actor {
        _init(properties) { super._init(properties); this.clutter_text = {}; }
        measure() {
            const layout = Pango.Layout.new(PangoCairo.FontMap.get_default().create_context());
            const font = Pango.FontDescription.from_string('Montserrat');
            const [, size, unit] = this.style?.match(/font-size: ([\d.]+)(pt|px)/) ?? [null, 10.5, 'pt'];
            font.set_absolute_size(Number(size) * (unit === 'px' ? 1 : 4 / 3 * textScale) * scale() * Pango.SCALE);
            font.set_weight(Number(this.style?.match(/font-weight: (\d+)/)?.[1] ?? 400));
            layout.set_font_description(font);
            layout.set_text(this.text || ' ', -1);
            return layout.get_pixel_size();
        }
        get_preferred_width() {
            const width = this.measure()[0];
            return [this.clutter_text.ellipsize === Pango.EllipsizeMode.NONE ? width : 0, width];
        }
        get_preferred_height() { const h = this.measure()[1]; return [h, h]; }
    }
    class Icon extends e.Actor {
        get_preferred_width() { return [this.icon_size * scale(), this.icon_size * scale()]; }
        get_preferred_height() { return this.get_preferred_width(); }
    }
    class BoxLayout extends e.Actor {
        get_children() { return this.children; }
        get spacing() { return Number(this.style?.match(/spacing: ([\d.]+)/)?.[1] ?? 0) * scale(); }
        get_preferred_width() {
            const widths = this.children.filter(child => child.visible).map(child => child.get_preferred_width(-1)[1]);
            const w = this.orientation === e.clutter.Orientation.VERTICAL ? Math.max(0, ...widths)
                : widths.reduce((a, b) => a + b, 0) + this.spacing * Math.max(0, widths.length - 1);
            return [0, w];
        }
        get_preferred_height(width) {
            const heights = this.children.filter(child => child.visible).map(child => child.get_preferred_height(width));
            return [0, 1].map(index => this.orientation === e.clutter.Orientation.VERTICAL
                ? heights.reduce((sum, height) => sum + height[index], 0) + this.spacing * Math.max(0, heights.length - 1)
                : Math.max(0, ...heights.map(height => height[index])));
        }
        vfunc_allocate(box) {
            this.set_allocation(box);
            const vertical = this.orientation === e.clutter.Orientation.VERTICAL;
            const children = this.children.filter(child => child.visible);
            const sizes = children.map(child => vertical ? child.get_preferred_height(this.width)[1]
                : child.get_preferred_width(this.height)[1]);
            const available = Math.max(0, (vertical ? this.height : this.width) - this.spacing * Math.max(0, sizes.length - 1));
            const total = sizes.reduce((a, b) => a + b, 0);
            const expanders = children.filter(child => vertical ? child.y_expand : child.x_expand);
            if (available < total) {
                let excess = total - available;
                for (let i = 0; i < sizes.length; i++) {
                    const minimum = vertical ? children[i].get_preferred_height(this.width)[0]
                        : children[i].get_preferred_width(this.height)[0];
                    const shrink = Math.min(excess, sizes[i] - minimum);
                    sizes[i] -= shrink; excess -= shrink;
                }
            } else if (expanders.length) {
                sizes.forEach((size, i) => {
                    if (expanders.includes(children[i])) sizes[i] += (available - total) / expanders.length;
                });
            }
            let offset = 0;
            children.forEach((child, i) => {
                const height = vertical ? sizes[i] : Math.min(this.height, child.get_preferred_height(sizes[i])[1]);
                const slot = vertical ? this.width : sizes[i];
                const width = child.x_align === e.clutter.ActorAlign.CENTER || child.x_align === e.clutter.ActorAlign.START
                    ? Math.min(slot, child.get_preferred_width(height)[1]) : slot;
                const x = (vertical ? 0 : offset) + (child.x_align === e.clutter.ActorAlign.CENTER ? (slot - width) / 2 : 0);
                const y = vertical ? offset : (this.height - height) / 2;
                child.allocate(new e.clutter.ActorBox({x1: x, y1: y, x2: x + width, y2: y + height}));
                offset += sizes[i] + this.spacing;
            });
        }
    }
    Object.assign(e.bindings.St, {Label, Icon, BoxLayout, DrawingArea: class extends e.Actor {
        get_preferred_width() { return [0, 0]; }
        get_preferred_height() {
            const height = Number(this.style?.match(/height: ([\d.]+)/)?.[1] ?? 0) * scale();
            return [height, height];
        }
    }});
    const {rounded} = e.load('lib/analogDial.js', 'rounded');
    const drawing = e.load('lib/widgets/systemDrawing.js', 'allocateMeter, meterBar, meterInk, meterRing, paintMeter, systemStyle, widgetScale', {rounded, Cairo});
    for (const fraction of [null, 0.6]) {
        const area = new e.Actor(), ops = [];
        const cr = new Cairo.Context(new Cairo.ImageSurface(Cairo.Format.ARGB32, 192, 192));
        for (const name of ['newPath', 'arc', 'moveTo', 'stroke', 'fill']) {
            const original = cr[name].bind(cr);
            cr[name] = (...args) => { ops.push(name); return original(...args); };
        }
        for (const kind of ['ring', 'bar']) {
            cr.moveTo(44, 20); ops.length = 0;
            if (kind === 'ring') drawing.meterRing(cr, area, 96, 110, 45, 10, fraction);
            else drawing.meterBar(cr, area, 16, 70, 160, 8, fraction);
            assert(ops[0] === 'newPath' && ops.filter(op => op === 'newPath').length === (fraction ? 2 : 1),
                `${kind}: both track and used paths discard the header current point`);
            if (kind === 'ring')
                assert(ops.every((op, i) => op !== 'arc' || ops[i - 1] === 'newPath'), 'every ring arc starts fresh before Cairo can add a diagonal');
        }
        cr.$dispose();
    }
    const gate = e.load('lib/widgets/onScreen.js', 'watchOnScreen');
    const iface = name => `org.freedesktop.UDisks2.${name}`;
    const block = (device, properties = {}) => ({[iface('Block')]: {Device: new TextEncoder().encode(`${device}\0`), ...properties}});
    const drivePath = '/org/freedesktop/UDisks2/drives/EG6_KIOXIA_512GB_4GLCT3Y7Z466';
    const tree = {
        [drivePath]: {[iface('Drive')]: {Vendor: ' KIOXIA ', Model: 'KIOXIA  512GB ', ConnectionBus: 'nvme'}},
        '/disk': block('/dev/nvme0n1', {Drive: drivePath}),
        '/partition': {...block('/dev/nvme0n1p3'), [iface('Partition')]: {Table: '/disk'}},
        '/clear': block('/dev/dm-0', {Drive: '/', CryptoBackingDevice: '/partition',
            Symlinks: [new TextEncoder().encode('/dev/mapper/luks-system\0')]}),
        '/usbDrive': {[iface('Drive')]: {Vendor: 'SanDisk', Model: 'Ultra', ConnectionBus: 'usb',
            Removable: true, MediaRemovable: true, RotationRate: 0}},
        '/usb': block('/dev/sda1', {Drive: '/usbDrive'}),
        '/sdDrive': {[iface('Drive')]: {Vendor: '', Model: 'SD  Card', ConnectionBus: 'usb', Media: 'flash_sd'}},
        '/sd': block('/dev/mmcblk0p1', {Drive: '/sdDrive'}),
        '/externalDrive': {[iface('Drive')]: {Vendor: 'WD', Model: 'Passport', ConnectionBus: 'usb', RotationRate: 7200}},
        '/external': block('/dev/sdb1', {Drive: '/externalDrive'}),
        '/ssdDrive': {[iface('Drive')]: {Model: 'Portable SSD', ConnectionBus: 'usb', Removable: true,
            MediaRemovable: false, RotationRate: 0}},
        '/ssd': block('/dev/sdc1', {Drive: '/ssdDrive'}),
        '/loop': block('/dev/loop0', {CryptoBackingDevice: '/loop'}),
    };
    const devices = new Map([['/home/test', '/dev/mapper/luks-system'], ['/', '/dev/dm-0'],
        ['/media/A', '/dev/sda1'], ['/media/B', '/dev/mmcblk0p1'], ['/media/C', '/dev/sdb1']]);
    const calls = [];
    let udisksMissing = false;
    Object.assign(e.bindings.Gio, {BusType: {...e.bindings.Gio.BusType, SYSTEM: 1}, DBusCallFlags: {NONE: 0},
        bus_get(type, cancellable, callback) {
            assert(type === 1, 'UDisks uses the system bus');
            Promise.resolve().then(() => callback(null, bus));
        }, bus_get_finish: result => result});
    const bus = {call(...args) {
        calls.push(args);
        const callback = args.at(-1);
        Promise.resolve().then(() => callback(bus, udisksMissing ? null : {deepUnpack: () => [tree]}));
    }, call_finish(result) { if (!result) throw new Error('UDisks unavailable'); return result; }};
    let homeMountPath = '/';
    const GioUnix = {MountEntry: {for: path => [{get_device_path: () => devices.get(path) ?? '',
        get_mount_path: () => path === '/home/test' ? homeMountPath : path}]}};
    const disk = e.load('lib/widgets/diskSpace.js',
        'DiskSampler, DiskSpaceWidget, diskData, diskSize, diskText, diskError, diskMount, udisksDrive, diskHeader, diskRows, diskAccessible, diskSecondary',
        {...drawing, ...gate, rounded, GioUnix, Pango});
    const {diskData, diskSize, diskText, diskError, diskMount, DiskSampler, DiskSpaceWidget, udisksDrive, diskHeader, diskRows, diskAccessible, diskSecondary} = disk;
    const labels = actor => [actor, ...actor.children.flatMap(child => labels(child))].filter(child => child instanceof Label);
    const texts = actor => labels(actor).map(label => label.text);
    const secondaryText = row => row._secondary.children.filter(child => child.visible).map(label => label.text).join('');
    const fullBarHeight = (row, s) => row._header.get_preferred_height(-1)[1] +
        Math.max(...[row._modelLabel, row._pathLabel, row._total].map(label => label.measure()[1])) + (4 + 10 + 6) * s;
    const labelBox = (label, row) => {
        if (!label.visible || !label.box) return null;
        const box = {...label.box};
        for (let parent = label.parent; parent !== row; parent = parent.parent) {
            if (!parent.visible) return null;
            if (parent.clip_to_allocation) {
                box.x1 = Math.max(0, box.x1); box.y1 = Math.max(0, box.y1);
                box.x2 = Math.min(parent.width, box.x2); box.y2 = Math.min(parent.height, box.y2);
                if (box.x2 <= box.x1 || box.y2 <= box.y1) return null;
            }
            box.x1 = box.x1 * (parent.scale_x ?? 1) + parent.box.x1;
            box.x2 = box.x2 * (parent.scale_x ?? 1) + parent.box.x1;
            box.y1 = box.y1 * (parent.scale_y ?? 1) + parent.box.y1;
            box.y2 = box.y2 * (parent.scale_y ?? 1) + parent.box.y1;
        }
        return box;
    };
    assert(udisksDrive(tree, '/dev/mapper/luks-system').Model === 'KIOXIA  512GB ' &&
        udisksDrive(tree, '/dev/nvme0n1p3').Vendor === ' KIOXIA ', 'LUKS alias and partition table lead to the physical drive');
    assert(udisksDrive(tree, '/dev/dm-0[/@home]').Model === udisksDrive(tree, '/dev/dm-0[/@root]').Model,
        'btrfs subvolumes and Home on the same device resolve to the same drive');
    assert(udisksDrive({}, '/dev/dm-0') === null && udisksDrive(null, '/dev/dm-0') === null &&
        udisksDrive(tree, '/dev/missing') === null && udisksDrive(tree, '/dev/loop0') === null,
    'missing UDisks, missing devices and backing-device cycles terminate without a model');
    const variants = new GLib.Variant('(a{oa{sa{sv}}})', [{
        '/block': {[iface('Block')]: {Device: new GLib.Variant('ay', new TextEncoder().encode('/dev/test\0')),
            Drive: new GLib.Variant('o', '/drive')}},
        '/drive': {[iface('Drive')]: {Vendor: new GLib.Variant('s', ' KIOXIA '), Model: new GLib.Variant('s', ' 512GB ')}},
    }]);
    assert(diskHeader({home: true, device: '/dev/test'}, variants).secondary === 'KIOXIA 512GB',
        'real GetManagedObjects variant reply unpacks device bytes and property variants');
    for (const [row, name, secondary, iconName] of [
        [{home: true, device: '/dev/dm-0'}, 'System', 'KIOXIA 512GB', 'drive-harddisk-system-symbolic'],
        [{name: 'SANDISK 64GB', device: '/dev/sda1'}, 'SANDISK 64GB', 'SanDisk Ultra', 'media-removable-symbolic'],
        [{name: 'SanDisk Ultra', device: '/dev/sda1'}, 'SanDisk Ultra', 'USB drive', 'media-removable-symbolic'],
        [{name: 'SD Card', device: '/dev/mmcblk0p1'}, 'SD Card', 'SD card', 'media-flash-symbolic'],
        [{name: 'WD Passport', device: '/dev/sdb1'}, 'WD Passport', 'External drive', 'drive-harddisk-usb-symbolic'],
        [{name: 'Portable SSD', device: '/dev/sdc1'}, 'Portable SSD', 'External drive', 'drive-harddisk-usb-symbolic'],
        [{name: 'KIOXIA 512GB', device: '/dev/nvme0n1'}, 'KIOXIA 512GB', 'Internal drive', 'drive-harddisk-symbolic'],
        [{home: true, device: '/dev/missing', driveName: ' GDrive   model '}, 'System', 'GDrive model', 'drive-harddisk-system-symbolic'],
        [{home: true, device: '/dev/missing'}, 'System', '', 'drive-harddisk-system-symbolic'],
    ]) {
        const header = diskHeader(row, tree);
        assert(header.name === name && header.secondary === secondary && header.iconName === iconName,
            `disk header: ${name}, ${secondary}, ${iconName}`);
    }
    for (const [path, expected] of [['/', '/'], ['/home', '/home'], ['/home/test', '~'],
        ['/home/test/Drives/Long disk name', '~/Drives/Long disk name'], ['/home/test-other/Disk', '/home/test-other/Disk']]) {
        assert(diskSecondary({secondary: 'KIOXIA 512GB', mountPath: path}) === `KIOXIA 512GB · ${expected}`,
            'mount line appends root, separate Home or a Home-relative path with directory boundaries');
        assert(diskSecondary({mountPath: path}) === expected, 'missing model still shows its mount path');
    }
    const entry = GioUnix.MountEntry.for('/home/test')[0];
    assert(entry.get_mount_path() === '/', 'system mount path comes from the enclosing filesystem rather than the Home directory');
    const values = diskData(512e9, 212e9);
    for (const [bytes, expected] of [[0, '0.0 GB'], [7.44e9, '7.4 GB'], [99.94e9, '99.9 GB'],
        [100e9, '100 GB'], [405.6e9, '406 GB'], [509.3e9, '509 GB'], [NaN, '—'], [-1, '—']])
        assert(diskSize(bytes) === expected, `one size formatter: ${bytes} → ${expected}`);
    assert(diskText(values) === '212 GB free of 512 GB' &&
        diskAccessible([{name: 'System', ...diskData(509.3e9, 7.44e9)}]) === 'Disk space, System, 7.4 GB free of 509 GB',
    'visible and accessible disk text use the same size formatter');
    assert(diskData(0, 0) === null && diskData(10, 20).free === 10 && diskData(10, -1).free === 0, 'disk invalid and clamped data');
    assert(!diskError(0.9) && diskError(0.9001), 'disk turns error only above 90%');
    for (const path of ['/proc', '/sys/fs', '/dev/shm', '/snap/foo', '/var/lib/flatpak/runtime', '/var/lib/snapd/snaps'])
        assert(!diskMount(path), `skip ${path}`);
    assert(!diskMount('/mnt/loop', 'squashfs') && diskMount('/media/Drive', 'ext4'), 'pseudo filesystems skipped, real mounts allowed');
    e.files.set('/home/test', {size: 512e9, free: 212e9, type: 'ext4'});
    for (const [i, path] of ['/media/A', '/media/B', '/media/C', '/snap/example'].entries()) {
        e.files.set(path, {size: 100e9, free: (20 + i) * 1e9, type: 'ext4'});
        e.volumeMonitor.mounts.push({get_root: () => e.fileFor(path), is_shadowed: () => false,
            get_name: () => `Drive ${i}`, get_uuid: () => i === 0 ? 'usb-uuid' : '',
            get_drive: () => ({get_name: () => 'Fallback drive'}),
            get_symbolic_icon: () => i === 1 ? {name: 'custom-sd-symbolic'} : null});
    }
    e.files.set('/', {size: 512e9, free: 212e9, type: 'ext4'});
    e.volumeMonitor.mounts.unshift({get_root: () => e.fileFor('/'), is_shadowed: () => false,
        get_name: () => 'Duplicate Home filesystem', get_icon: () => ({name: 'drive-harddisk-symbolic'})});
    const sampler = new DiskSampler(), samples = [];
    const first = sampler.watch(rows => samples.push(rows)), second = sampler.watch(() => {});
    assert(!e.timers.size, 'hidden disks have no timer');
    first.setActive(true); await settle();
    assert(sampler.rows.length === 4 && samples.length === 1 && sampler.rows[0].name === 'System' &&
        sampler.rows[0].secondary === 'KIOXIA 512GB' && sampler.rows[0].mountPath === '/' && sampler.rows[1].mountPath === '/media/A', 'small disk discovers System plus all mounted disks on visibility');
    assert(calls.length === 1 && calls[0][0] === 'org.freedesktop.UDisks2' && calls[0][1] === '/org/freedesktop/UDisks2' &&
        calls[0][2] === 'org.freedesktop.DBus.ObjectManager' && calls[0][3] === 'GetManagedObjects',
    'one asynchronous ObjectManager request supplies every disk in a refresh');
    assert(sampler.rows[1].id === 'usb-uuid' && sampler.rows[2].id === '/media/B' &&
        sampler.rows[2].icon.name === 'custom-sd-symbolic', 'stable id uses UUID then root path, preserving the symbolic mount icon');
    assert(diskRows(sampler.rows)[0].name === 'System' && diskRows(sampler.rows, {disk: 'usb-uuid'})[0].name === 'Drive 0' &&
        diskRows(sampler.rows, {disk: '/media/B'})[0].name === 'Drive 1', 'small cards select System, UUID or root path');
    const wideRows = diskRows(sampler.rows, {disk: 'usb-uuid'}, true);
    assert(wideRows.length === 3 && wideRows.map(row => row.name).join() === 'System,Drive 0,Drive 1',
        'wide cards show System first then mount order, capped at three');
    assert(diskAccessible([sampler.rows[0]]) === `Disk space, System, ${diskText(values)}` &&
        diskAccessible(wideRows).includes('Drive 1'), 'accessible names include every displayed disk name and capacity');
    homeMountPath = '/home'; sampler.refresh(); await settle();
    assert(sampler.rows[0].mountPath === '/home' && diskSecondary(sampler.rows[0]) === 'KIOXIA 512GB · /home',
        'Home on its own filesystem shows /home instead of the Home folder or enclosing mount root');
    homeMountPath = '/';
    second.setActive(true); await settle();
    assert(sampler.rows.length === 4 && sampler.rows.every(row => row.icon) && e.timers.size === 1 &&
        [...e.timers.values()][0].delay === 300000, 'disks share one 5 min source with all named, icon-bearing volumes available');
    assert(!sampler.rows.some(row => row.name === 'Duplicate Home filesystem'), 'Home filesystem is listed only once');
    const before = samples.length;
    e.volumeMonitor.emit('mount-added'); e.volumeMonitor.emit('mount-removed'); e.volumeMonitor.emit('mount-changed'); await settle();
    assert(samples.length > before && sampler.rows.length === 4, 'mount bursts refresh without overlapping queries');
    const count = samples.length;
    e.tick(300000); await settle();
    assert(samples.length === count + 1, 'visible disk refreshes on its five-minute deadline');
    udisksMissing = true;
    sampler.refresh(); await settle();
    assert(sampler.rows[1].secondary === 'Fallback drive', 'unavailable UDisks falls back to GDrive.get_name without logging');
    udisksMissing = false;
    first.setActive(false); second.setActive(false);
    const reads = e.fileReads.length, busReads = calls.length;
    e.volumeMonitor.emit('mount-changed'); await settle(); e.tick(300000); await settle();
    assert(!e.timers.size && e.fileReads.length === reads && calls.length === busReads,
        'hidden disk does no filesystem or UDisks IO on mount events or elapsed time');
    const countBeforeCancel = samples.length;
    first.setActive(true); first.setActive(false); await settle();
    assert(!e.timers.size && samples.length === countBeforeCancel, 'cancelled disk refresh cannot publish after hiding');
    first.destroy(); second.destroy();
    assert(!e.volumeMonitor.signals.length, 'last disk releases VolumeMonitor signals');
    for (const [monitorScale, s] of [[1, 1], [1.6666667, 1], [2, 2]]) {
        e.setScale(s);
        for (const [w, h, diskCount] of [[2, 1, 1], [2, 2, 1], [3, 2, 1], [4, 2, 1], [4, 2, 2], [4, 2, 3]]) {
            const {width, height} = desktopCard(w, h, s, monitorScale);
            if (h === 1)
                near(height, 80 * s, `the desktop's 96 dp one-row cell minus its card margins is 80 dp at St scale ${s}`);
            const widget = new DiskSpaceWidget({preview: true, noteItem: {w, h}});
            if (w === 4) {
                widget._allRows = wideRows.slice(0, diskCount);
                widget._syncRows();
            }
            assert(widget._cards.length === diskCount, `the ${w}x${h} card allocates all ${diskCount} disk rows`);
            for (const row of widget._cards) {
                assert(!row._styleIdle && !row._icon.style && !row._nameLabel.style,
                    'constructing a detached row neither reads ink nor schedules styling');
                row.emit('style-changed');
                assert(!row._styleIdle, 'style changes on an unmapped row do not queue theme reads');
                e.mapped(row, true);
            }
            e.allocate(widget, width, height);
            e.tick(0);
            e.allocate(widget, width, height);
            assert(widget._drawing.box.get_width() === width, 'disk background is allocated by its plain parent');
            widget._drawing.emit('repaint');
            assert(texts(widget).includes('System') && secondaryText(widget._cards[0]) === 'KIOXIA 512GB · /' &&
                widget.accessible_name.includes('System'), 'every disk size has real name and mount labels');
            for (const [i, row] of widget._cards.entries()) {
                const {box: head} = row._header, {box: meter} = row._meter;
                const {x1, y1, x2, y2} = row.box;
                const py = (row._compact ? 12 : 16) * s;
                assert(Math.abs(x1 - 16 * s) < 1e-9 && y1 >= py - 1e-9 &&
                    Math.abs(x2 - widget.width + 16 * s) < 1e-9 && y2 <= widget.height - py + 1e-9 &&
                    (i || Math.abs(y1 - py) < 1e-9),
                    `disk content stays within the card padding: ${s} ${w}x${h} ${x1},${y1},${x2},${y2} in ${widget.width},${widget.height}`);
                assert(!i || y1 - widget._cards[i - 1].box.y2 >= 12 * s - 1e-9, 'stacked disks have a 12 dp gap');
                assert(row._icon.icon_size === 18 && row._icon.style.includes('color: rgba(80, 120, 60, 1)') &&
                    row._icon.style.includes('-st-icon-style: symbolic'), '18 dp disk icon explicitly uses symbolic primary ink');
                row._icon.get_theme_node = () => ({lookup_color: () => [true, {red: 140, green: 100, blue: 220, alpha: 255}]});
                row._icon.emit('style-changed');
                assert(!row._icon.style.includes('color: rgba(140, 100, 220, 1)'), 'palette restyling waits for idle');
                e.tick(0);
                assert(row._icon.style.includes('color: rgba(140, 100, 220, 1)'), 'icon tint follows style-changed');
                assert(row._nameLabel.clutter_text.ellipsize === Pango.EllipsizeMode.END &&
                    row._secondary.get_preferred_width(-1)[0] === 0 && row._secondary.x_expand &&
                    row._secondary.x_align === e.clutter.ActorAlign.START && !row._modelLabel.x_expand &&
                    row._modelLabel.clutter_text.ellipsize === Pango.EllipsizeMode.END &&
                    row._pathLabel.clutter_text.ellipsize === Pango.EllipsizeMode.MIDDLE,
                'headers can shrink the model and middle-ellipsize the separate mount path');
                assert(labels(row).every(label => !(label.parent instanceof e.bindings.St.DrawingArea)),
                    'labels belong to layout containers, never a DrawingArea');
                assert(head.y2 <= meter.y1 && meter.y2 <= row.height + 1e-9, 'header and meter boxes never overlap or leave the row');
                if (row._compact) {
                    assert(row._header instanceof BoxLayout && row._details instanceof BoxLayout &&
                        row._header.children[2] === row._amount && row._details.children[1].x_expand &&
                        row._details.children[2] === row._total,
                    'bar cards use separate St containers for both aligned text rows');
                    assert(row._amount.min_width !== 0 && row._amount.clutter_text.ellipsize === Pango.EllipsizeMode.NONE &&
                        row._amount.width >= row._amount.measure()[0] && row._total.width >= row._total.measure()[0],
                    'bar cards preserve complete capacity values while the header labels ellipsize');
                    assert(row._textRows._lines instanceof BoxLayout && row._body instanceof BoxLayout &&
                        row._textRows._lines.orientation === e.clutter.Orientation.VERTICAL &&
                        row._body.orientation === e.clutter.Orientation.VERTICAL &&
                        (!row._details.visible || Math.abs(row._details.box.y1 - head.y2 - 4 * s) < 1e-9) &&
                        Math.abs(meter.y1 - row._textRows.box.y2 - 10 * s) < 1e-9 &&
                        Math.abs(meter.get_height() - 6 * s) < 1e-9,
                    `vertical St boxes keep 4 dp between text rows and 10 dp before the 6 dp bar at scale ${s}`);
                    assert(labels(row).filter(label => labelBox(label, row)).every(label => Math.abs(label.height - label.measure()[1]) < 1e-9),
                        `every label keeps its font's natural line height at scale ${s}`);
                    assert(Math.abs(row._icon.box.y1 + row._icon.height / 2 - head.get_height() / 2) < 1e-9,
                        'the header icon is vertically centered only on row 1');
                    const boxes = labels(row).map(label => labelBox(label, row)).filter(Boolean);
                    if (diskCount === 3) {
                        assert(boxes.length === 2 && !row._details.visible &&
                            [row._modelLabel, row._pathLabel, row._total].every(label => !labelBox(label, row)),
                        `three stacked disks drop row 2 to fit the desktop's ${w}x${h} card at scale ${monitorScale}`);
                    } else {
                        assert(boxes.length === 5 && row._details.visible && labelBox(row._modelLabel, row) &&
                            labelBox(row._pathLabel, row) && labelBox(row._total, row),
                        `the desktop's ${w}x${h} card shows row 2 for each of ${diskCount} disks at scale ${monitorScale}`);
                        near(labelBox(row._total, row).x2, row.width, 'row 2 capacity stays at the far right');
                        near(labelBox(row._modelLabel, row).x2, labelBox(row._pathLabel, row).x1,
                            'the mount path directly follows the model');
                    }
                    assert(boxes.every(box => box.y1 >= 0 && box.y2 <= meter.y1 - 10 * s + 1e-9 &&
                        box.x1 >= 0 && box.x2 <= row.width + 1e-9 &&
                        y1 + box.y2 <= widget.height - py + 1e-9),
                    `all visible label boxes fit inside the card and above the bar at scale ${s}`);
                    assert(boxes.every((box, index) => boxes.slice(index + 1).every(other =>
                        box.x2 <= other.x1 + 1e-9 || other.x2 <= box.x1 + 1e-9 ||
                        box.y2 <= other.y1 + 1e-9 || other.y2 <= box.y1 + 1e-9)),
                    `disk label boxes do not overlap at scale ${s}`);
                    assert(row._amount.style.includes('font-size: 10.5pt') && row._total.style.includes('font-size: 9pt'),
                        'bar card amount and total keep their own text styles');
                } else {
                    const diameter = Math.min(row.width, row.height - head.get_height()) - 8 * s;
                    assert(Math.abs(meter.get_width() - diameter) < 1e-9 && Math.abs(meter.get_width() - meter.get_height()) < 1e-9,
                        'ring diameter uses only the space remaining under the header');
                    const center = row._center;
                    const textWidth = center.width * center.scale_x, textHeight = center.height * center.scale_y;
                    assert(center.box.y1 >= meter.y1 - 1e-9 && center.box.y1 + textHeight <= meter.y2 + 1e-9 &&
                        row._center.children.length === 2 && row._total.text === 'free of 512 GB' && labels(row).length === 5,
                    'both centered labels are inside the ring, with no footer below it');
                    near(center.box.x1 + textWidth / 2, meter.x1 + meter.get_width() / 2,
                        'text container is horizontally centered over the ring to a whole pixel', 0.5);
                    near(center.box.y1 + textHeight / 2, meter.y1 + meter.get_height() / 2,
                        'the two-line pair is vertically centered in the ring to a whole pixel', 0.5);
                    assert(row._center.x_align === e.clutter.ActorAlign.CENTER, 'ring text box requests centered alignment');
                    for (const label of [row._amount, row._total]) {
                        const bounds = labelBox(label, row);
                        assert(label.x_align === e.clutter.ActorAlign.CENTER &&
                            label.clutter_text.line_alignment === Pango.Alignment.CENTER,
                        'both ring labels request centered actor and Pango alignment');
                        near((bounds.x1 + bounds.x2) / 2, meter.x1 + meter.get_width() / 2,
                            `each ring label is horizontally centered at scale ${s}`, 0.5);
                    }
                }
                row._meter.emit('repaint');
            }
            widget.destroy();
        }
        const {width: cardWidth, height: cardHeight} = desktopCard(2, 1, s, monitorScale);
        const realistic = new DiskSpaceWidget({preview: true, noteItem: {w: 2, h: 1}});
        const row = realistic._cards[0];
        e.mapped(row, true);
        e.tick(0);
        const shortHeight = fullBarHeight(row, s) + 24 * s - 1;
        e.allocate(realistic, cardWidth, cardHeight);
        const visibleChanges = row._details.visibilityChanges;
        e.allocate(realistic, cardWidth, shortHeight);
        const hideIdle = row._detailsIdle;
        assert(row._details.visible && hideIdle && !labelBox(row._modelLabel, row),
            'a short allocation clips row 2 entirely while hiding it is deferred');
        e.allocate(realistic, cardWidth, shortHeight);
        assert(row._detailsIdle === hideIdle, 'repeated short allocations share one pending visibility change');
        e.tick(0);
        e.allocate(realistic, cardWidth, shortHeight);
        assert(!row._details.visible && !row._detailsIdle && row._details.visibilityChanges === visibleChanges + 1 &&
            !labelBox(row._modelLabel, row) && !labelBox(row._pathLabel, row) && !labelBox(row._total, row) &&
            row._textRows.height === row._header.height && row._textRows.clip_to_allocation &&
            [row._nameLabel, row._amount].every(label => label.height === label.measure()[1]) &&
            Math.abs(row._meter.height - 6 * s) < 1e-9 && row._meter.box.y2 <= row.height + 1e-9,
        `a short card drops row 2 first, keeping natural header labels and its bar inside the padding at scale ${s}`);
        e.allocate(realistic, cardWidth, cardHeight);
        assert(!row._details.visible && row._detailsIdle, 'growing a short card defers showing row 2');
        e.tick(0);
        e.allocate(realistic, cardWidth, cardHeight);
        assert(row._details.visible && row._details.visibilityChanges === visibleChanges + 2 &&
            [row._modelLabel, row._pathLabel, row._total].every(label => labelBox(label, row)) &&
            row._meter.box.y2 <= row.height && !e.timers.size,
        `row 2 returns at the desktop card height after being hidden at scale ${s}`);
        e.allocate(realistic, cardWidth, shortHeight);
        e.allocate(realistic, cardWidth, cardHeight);
        e.tick(0);
        assert(row._details.visible && row._details.visibilityChanges === visibleChanges + 2 && !e.timers.size,
            'resize reversals before the idle do not flicker row 2 or leave a source');
        textScale = 1.25;
        e.allocate(realistic, cardWidth, cardHeight);
        assert(row._detailsIdle && !labelBox(row._modelLabel, row) &&
            [row._nameLabel, row._amount].every(label => label.height === label.measure()[1]) &&
            row._meter.height === 6 * s, 'larger text drops row 2 first and keeps the full header and bar');
        const styleIdle = row._styleIdle;
        row._icon.emit('style-changed');
        const pendingStyle = row._styleIdle;
        row._icon.emit('style-changed');
        assert(!styleIdle && pendingStyle && row._styleIdle === pendingStyle,
            'visibility and one coalesced styling idle are pending before teardown');
        realistic.destroy();
        e.tick(0);
        assert(!e.timers.size, 'destroy removes both pending idles without touching disposed children');
        textScale = 1;

        const ring = new DiskSpaceWidget({preview: true, noteItem: {w: 2, h: 2}});
        const ringRow = ring._cards[0];
        ringRow.update({...ring._rows[0], ...diskData(9999999e9, 8765432e9)});
        e.mapped(ringRow, true);
        e.tick(0);
        const readouts = [ringRow._amount, ringRow._total];
        const text1 = readouts.map(label => label.measure());
        textScale = 1.5;
        const ringCard = desktopCard(2, 2, s, monitorScale);
        e.allocate(ring, ringCard.width, ringCard.height);
        const {scale_x: fit, width: textWidth, height: textHeight} = ringRow._center;
        const inner = ringRow._meter.width - 24 * s;
        assert(fit > 0 && fit < 1 && Math.max(textWidth, textHeight) * fit <= inner + 1e-9 &&
            readouts.every((label, i) => label.width >= text1[i][0] && label.height >= text1[i][1] &&
                label.measure().every((size, axis) => size === text1[i][axis]) &&
                label.clutter_text.ellipsize === Pango.EllipsizeMode.NONE),
        'Disk space keeps the text-1 ring fonts and fits the complete readouts together at Large Text');
        ring.destroy();
        textScale = 1;

        for (const [w, h, width, height] of [[2, 1, 360, 96], [2, 2, 280, 280], [4, 2, 560, 264]]) {
            const widget = new DiskSpaceWidget({preview: true, noteItem: {w, h}});
            widget._allRows = (w === 4 ? wideRows : [widget._rows[0]]).map(row => ({...row,
                secondary: 'EG6 KIOXIA 512GB', mountPath: '/home'}));
            widget._syncRows();
            e.allocate(widget, width * s, height * s);
            for (const row of widget._cards) {
                const model = labelBox(row._modelLabel, row), path = labelBox(row._pathLabel, row);
                assert(model && path && row._modelLabel.width === row._modelLabel.measure()[0] &&
                    Math.abs(model.x2 - path.x1) < 1e-9 && row._pathLabel.text === ' · /home',
                `the ${w}x${h} path immediately follows the natural-width model when space remains at scale ${s}`);
                if (row._compact)
                    near(labelBox(row._total, row).x2, row.width, 'the spacer keeps capacity right-aligned with a short model');
                row.update({...row._data, secondary: 'EG6 KIOXIA 512GB very long drive model '.repeat(3).trim()});
            }
            e.allocate(widget, width * s, height * s);
            for (const row of widget._cards) {
                const model = labelBox(row._modelLabel, row), path = labelBox(row._pathLabel, row);
                assert(model && path && row._modelLabel.width < row._modelLabel.measure()[0] &&
                    Math.abs(path.x2 - path.x1 - row._pathLabel.measure()[0]) < 1e-9 &&
                    row._pathLabel.text === ' · /home' && Math.abs(model.x2 - path.x1) < 1e-9,
                `the ${w}x${h} model shrinks first while the full mount path stays visible at scale ${s}`);
                row.update({...row._data, mountPath: `/media/${'very-long-directory/'.repeat(12)}Volume`});
            }
            e.allocate(widget, width * s, height * s);
            for (const row of widget._cards) {
                const path = labelBox(row._pathLabel, row);
                assert(row._modelLabel.width === 0 && path && row._pathLabel.width > 0 &&
                    row._pathLabel.width < row._pathLabel.measure()[0] && path.x2 <= row.width &&
                    row._pathLabel.clutter_text.ellipsize === Pango.EllipsizeMode.MIDDLE,
                `the ${w}x${h} path gets a narrower allocation and middle ellipsizes at scale ${s}`);
                row.update({...row._data, secondary: '', mountPath: '/home'});
            }
            e.allocate(widget, width * s, height * s);
            for (const row of widget._cards) {
                assert(!row._modelLabel.visible && row._pathLabel.visible && row._pathLabel.text === '/home' &&
                    secondaryText(row) === '/home' && labelBox(row._pathLabel, row),
                `the ${w}x${h} secondary line shows only the path when there is no model`);
            }
            widget.destroy();
        }
    }
    e.setScale(1);
    const writes = [], spans = {w: 2, h: 2};
    const chosen = new DiskSpaceWidget({config: {extra: 'keep'}, noteItem: spans, saveConfig: config => writes.push(config)});
    e.allocate(chosen); e.mapped(chosen, true); await settle(); e.flushIdle(); await settle();
    assert(chosen.driveChoices().map(row => row.name).join() === 'System,Drive 0,Drive 1,Drive 2',
        'Drive menu choices include all mounted disks even beyond the wide-card limit');
    chosen.setConfig({extra: 'keep', disk: 'usb-uuid'});
    assert(writes.length === 1 && writes[0].disk === 'usb-uuid' && writes[0].diskName === 'Drive 0' &&
        writes[0].extra === 'keep' && chosen._rows[0].name === 'Drive 0' &&
        chosen.accessible_name === `Disk space, Drive 0, ${diskText(chosen._rows[0])}`,
    'choosing a drive saves config and its last known name, preserves other fields and applies live');
    const usb = e.volumeMonitor.mounts.find(mount => mount.get_uuid?.() === 'usb-uuid');
    e.volumeMonitor.mounts = e.volumeMonitor.mounts.filter(mount => mount !== usb);
    e.volumeMonitor.emit('mount-removed'); await settle();
    const disconnected = chosen._cards[0];
    assert(chosen._config.disk === 'usb-uuid' && writes.length === 1 && chosen._rows[0].name === 'Drive 0' &&
        disconnected.opacity === 128 && texts(chosen).includes('Not connected') && !disconnected._meter.visible &&
        chosen.accessible_name === 'Disk space, Drive 0, Not connected',
    'unplug keeps the choice, dims its header, replaces numbers and updates accessibility');
    const offline = new DiskSpaceWidget({config: writes[0]});
    assert(offline._rows[0].name === 'Drive 0' && offline._rows[0].connected === false,
        'an unplugged saved choice retains its name after recreating the widget');
    offline.destroy();
    e.volumeMonitor.mounts.splice(1, 0, usb); e.volumeMonitor.emit('mount-added'); await settle();
    assert(chosen._rows[0].connected && chosen._rows[0].id === 'usb-uuid' && chosen._cards[0].opacity === 255 &&
        chosen.accessible_name.includes('free of') && writes.length === 1, 'mount-added restores the selected UUID without saving or resetting it');
    chosen.setConfig({...writes[0], disk: '/media/B'});
    assert(chosen._rows[0].name === 'Drive 1', 'root-path fallback choice applies live too');
    spans.h = 1; e.allocate(chosen, 192, 96); e.tick(0); e.allocate(chosen, 192, 96);
    assert(chosen._rows[0].name === 'Drive 1', '2x1 bar retains the configured drive');
    spans.w = 4; spans.h = 2; e.allocate(chosen, 384, 192); e.tick(0);
    e.allocate(chosen, 384, 192);
    assert(chosen._rows.map(row => row.name).join() === 'System,Drive 0,Drive 1' &&
        chosen._cards.length === 3 && secondaryText(chosen._cards[0]) === 'KIOXIA 512GB · /' &&
        secondaryText(chosen._cards[1]) === 'SanDisk Ultra · /media/A' &&
        chosen.accessible_name.includes('System') && chosen.accessible_name.includes('Drive 1'),
    'resizing wide switches live to three complete headers and accessible capacities, System first');
    spans.w = 2; e.allocate(chosen); e.tick(0);
    assert(chosen._rows.length === 1 && chosen._rows[0].id === '/media/B', 'resizing small restores the saved choice');
    chosen.destroy();
    assert(!e.timers.size && !e.volumeMonitor.signals.length, 'selected disk removal releases refresh and volume signals');
    const system = e.load('lib/widgets/systemData.js', 'systemSampler, ringError, temperatureFraction, temperatureText, temperatureUnit, temperatureValue');
    const monitor = e.load('lib/widgets/systemMonitor.js', 'SystemMonitorWidget, monitorMetrics, monitorAccessible, sparkline', {...drawing, ...gate, ...system, rounded});
    const sparkOps = [];
    const sparkContext = new Proxy({}, {get: (_target, key) => () => sparkOps.push(key)});
    monitor.sparkline(sparkContext, new e.Actor(), [0.2, 0.4, null, 0.5, 0.6], 0, 0, 100, 20, 1);
    assert(sparkOps[0] === 'newPath' && sparkOps.filter(op => op === 'newPath').length === 4,
        'System monitor starts fresh paths for every sparkline fill and stroke, including gaps');
    const data = {cpu: 0.37, gpu: 0.12, memory: {used: 6.7e9, total: 15.2e9, fraction: 0.44}, cpuTemp: 61, gpuTemp: null};
    const metrics = monitor.monitorMetrics(data, GWeather.TemperatureUnit.CENTIGRADE);
    assert(metrics[0].detail === '37% · 61°' && metrics[1].detail === '12%' && metrics[2].detail === '6.7 / 15.2 GB',
        'expanded values include CPU temperature and decimal RAM; absent GPU temperature is omitted');
    assert(monitor.monitorAccessible(data, GWeather.TemperatureUnit.CENTIGRADE) ===
        'System monitor, CPU 37 percent, GPU 12 percent, memory 44 percent, 61 degrees', 'accessible metrics');
    for (const [_monitorScale, s] of [[1, 1], [1.6666667, 1], [2, 2]]) {
        e.setScale(s);
        for (const [w, h] of [[2, 2], [4, 2], [3, 3], [4, 4]]) {
            const widget = new monitor.SystemMonitorWidget({preview: true, noteItem: {w, h}});
            e.allocate(widget, w * 96 * s, h * 96 * s);
            assert(widget.children[0] === widget._background && widget._background.box.x1 === 0 && widget._background.box.y1 === 0 &&
                widget._background.box.get_width() === widget.width && widget._background.box.get_height() === widget.height,
            'one full-card background is allocated below every ring/sparkline');
            widget._background.emit('repaint');
            for (const row of widget._rows) {
                assert(row.box.get_width() > 0 && row.box.get_height() > 0, 'each ring/sparkline DrawingArea has an allocation');
                row.emit('repaint');
            }
            widget.destroy();
        }
    }
    const [image, stream] = Gio.File.new_tmp('andromeda-system-card-XXXXXX.png');
    stream.close(null);
    const render = area => {
        const surface = new Cairo.ImageSurface(Cairo.Format.ARGB32, Math.ceil(area.width), Math.ceil(area.height));
        area.get_context = () => new Cairo.Context(surface);
        area.emit('repaint');
        surface.writeToPNG(image.get_path());
        return pngPixels(image.load_contents(null)[1]);
    };
    const pixel = (image, x, y) => image.pixel(Math.floor(x), Math.floor(y));
    try {
        for (const light of [false, true]) {
            const surface = light ? [243, 237, 247] : [33, 31, 38];
            const error = light ? [186, 26, 26] : [255, 180, 171];
            const colors = {'-widget-surfaceContainer': surface, '-widget-error': error,
                '-widget-primary': [103, 80, 164], '-widget-onSurface': light ? [29, 27, 32] : [230, 224, 233]};
            const node = {lookup_color: name => {
                const rgb = colors[name];
                return [!!rgb, rgb ? {red: rgb[0], green: rgb[1], blue: rgb[2], alpha: 255} : null];
            }, get_foreground_color: () => ({red: 1, green: 2, blue: 3, alpha: 255})};
            let rgba;
            drawing.meterInk({setSourceRGBA: (...value) => { rgba = value; }}, {get_theme_node: () => node}, 'error');
            assert(rgba.slice(0, 3).every((value, i) => Math.abs(value * 255 - error[i]) < 1e-9) && rgba[3] === 1,
                'meter error ink comes from -widget-error rather than foreground color');
            for (const [_monitorScale, s] of [[1, 1], [1.6666667, 1], [2, 2]]) {
                e.setScale(s);
                for (const [w, h] of [[2, 2], [4, 2], [4, 4]]) {
                    const widget = new monitor.SystemMonitorWidget({preview: true, noteItem: {w, h}});
                    assert(widget.style_class === 'andromeda-widget andromeda-widget-system-monitor' && !widget.style &&
                        widget.children.every(child => !child.style_class), 'monitor has only widget classes and no dialog overrides');
                    for (const actor of widget.children) actor.get_theme_node = () => node;
                    e.allocate(widget, w * 96 * s, h * 96 * s);
                    const card = render(widget._background);
                    const middle = [Math.floor(widget.width / 2), Math.floor(widget.height / 2)];
                    for (const [dx, dy] of [[-1, -1], [0, -1], [-1, 0], [0, 0]])
                        assert(pixel(card, middle[0] + dx, middle[1] + dy).join() === [...surface, 255].join(),
                            'card surface is continuous across the four-ring intersection and row gaps');
                    assert(pixel(card, 0, 0)[3] === 0 && pixel(card, 8 * s, 8 * s)[3] === 0 &&
                        pixel(card, 32 * s, 1)[3] === 255, 'single card has transparent 32 dp corners');
                    for (const row of widget._rows) {
                        const rowImage = render(row);
                        assert(pixel(rowImage, 0, 0)[3] === 0 && pixel(rowImage, row.width / 2, 0)[3] === 0,
                            'ring and sparkline DrawingAreas leave their own backgrounds transparent');
                    }
                    const repaints = widget._background.repaints;
                    widget.emit('style-changed');
                    assert(widget._background.repaints > repaints, 'theme changes repaint the single card');
                    widget.destroy();
                }
                const widget = new DiskSpaceWidget({preview: true});
                assert(widget.style_class === 'andromeda-widget andromeda-widget-disk-space' && !widget.style &&
                    widget.children.every(child => !child.style_class), 'disk has only widget classes and no dialog overrides');
                widget._drawing.get_theme_node = () => node;
                e.allocate(widget, 192 * s, 192 * s);
                const card = render(widget._drawing);
                assert(pixel(card, 1, widget.height / 2).join() === [...surface, 255].join() && pixel(card, 8 * s, 8 * s)[3] === 0,
                    'disk retains the shared surfaceContainer card fill and 32 dp corners');
                widget.destroy();
            }
        }
    } finally {
        image.delete(null);
    }
    e.setScale(1); systemFixture(e);
    const a = new monitor.SystemMonitorWidget(), b = new monitor.SystemMonitorWidget();
    const d = new DiskSpaceWidget();
    for (const widget of [a, b, d]) { e.allocate(widget); e.mapped(widget, true); }
    await settle(); e.flushIdle(); await settle();
    assert(e.timers.size === 2 && system.systemSampler.users.size === 2, 'real widgets share one timer per sampler');
    const cover = new e.Signals({minimized: false});
    cover.get_frame_rect = () => ({x: 0, y: 0, width: 2000, height: 1200});
    cover.get_window_type = () => 0; cover.showing_on_its_workspace = () => true;
    e.workspace.windows = [cover]; e.display.emit('restacked'); e.flushIdle();
    assert(!e.timers.size, 'fully covered system widgets leave no sampler timer');
    cover.minimized = true; cover.emit('notify::minimized'); e.flushIdle(); await settle();
    assert(e.timers.size === 2, 'uncovering widgets immediately resumes both samplers');
    e.proxy.mode = 3; e.proxy.emit('g-properties-changed');
    assert(!e.timers.size, 'monitor blanking stops sampling without waiting for another redraw');
    e.proxy.mode = 0; e.proxy.emit('g-properties-changed'); e.flushIdle(); await settle();
    e.files.set('/proc/stat', 'cpu 150 0 100 850 0 0 0 0');
    e.files.set('/proc/meminfo', 'MemTotal: 16000000 kB\nMemAvailable: 8000000 kB\n');
    e.tick(2000); await settle();
    assert(e.timelines.filter(timeline => timeline.running).length === 2, 'ring changes get one short ease per visible widget');
    assert(e.timelines.filter(timeline => timeline.running).every(timeline => timeline.duration === 250), 'ring ease lasts 250 ms');
    e.overview.emit('showing'); e.flushIdle();
    assert(!e.timers.size && e.timelines.every(timeline => !timeline.running), 'overview stops samplers and ring animations');
    e.overview.emit('hidden'); e.flushIdle(); await settle();
    assert(a._source.active && b._source.active && d._source.active && e.timers.size === 2 && !e.laters.size,
        'overview hide resumes both shared samplers through idle alone');
    e.files.set('/proc/stat', 'cpu 190 0 100 910 0 0 0 0');
    e.tick(2000); await settle();
    near(system.systemSampler.data.cpu, 0.4, 'CPU samples keep advancing after the overview hides without a redraw');
    assert(system.systemSampler.history.cpu.length === 2, 'resumed monitor records its immediate and next timed samples');
    e.mapped(a, false); e.mapped(b, false); e.mapped(d, false); e.flushIdle();
    assert(!e.timers.size, 'unmapping last widgets stops all sampling');
    a.destroy(); b.destroy(); d.destroy();
    assert(!e.timers.size && !e.idles.size && !e.laters.size && !e.settings.signals.length && !e.volumeMonitor.signals.length &&
        !e.temperatureSettings.signals.length, 'widget teardown releases sources and preferences');
}

print(`system-widgets: ${checks} checks passed`);
