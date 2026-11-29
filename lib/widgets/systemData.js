import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GWeather from 'gi://GWeather';

const clampUsage = value => Math.max(0, Math.min(1, value));

export function parseCpu(text) {
    const match = text?.match(/^cpu\s+(.+)$/m);
    const values = match?.[1].trim().split(/\s+/).map(Number);
    if (!values || values.length < 4 || values.some(value => !Number.isFinite(value) || value < 0))
        return null;
    // guest and guest_nice are already included in user and nice.
    return {total: values.slice(0, 8).reduce((sum, value) => sum + value, 0), idle: values[3] + (values[4] ?? 0)};
}

export function cpuUsage(previous, current) {
    if (!previous || !current || current.total <= previous.total || current.idle < previous.idle)
        return null;
    return clampUsage(1 - (current.idle - previous.idle) / (current.total - previous.total));
}

export function parseMemory(text) {
    const fields = Object.fromEntries([...text?.matchAll(/^(MemTotal|MemAvailable):\s+(\d+)\s+kB$/gm) ?? []]
        .map(match => [match[1], Number(match[2]) * 1024]));
    if (!(fields.MemTotal > 0) || ![fields.MemTotal, fields.MemAvailable].every(Number.isFinite))
        return null;
    const used = Math.max(0, fields.MemTotal - fields.MemAvailable);
    return {used, total: fields.MemTotal, fraction: clampUsage(used / fields.MemTotal)};
}

export function parseNumber(text) {
    if (typeof text !== 'string' || !text.trim())
        return null;
    const number = Number(text.trim());
    return Number.isFinite(number) && number >= 0 ? number : null;
}

export function gpuUsage(kind, previous, current, elapsed) {
    if (kind === 'amdgpu')
        return current[0] === null || current[0] === undefined ? null : clampUsage(current[0] / 100);
    if (!previous || !(elapsed > 0))
        return null;
    const values = current.flatMap((value, i) => value === null || previous[i] === null ||
        previous[i] === undefined || value < previous[i] ? [] : [clampUsage(1 - (value - previous[i]) / elapsed)]);
    return values.length ? Math.max(...values) : null;
}

export function pickCpuTemperature(hwmons, zones = []) {
    for (const [name, label] of [['coretemp', 'Package id 0'], ['k10temp', 'Tctl'], ['zenpower', null]]) {
        for (const hwmon of hwmons.filter(entry => entry.name === name)) {
            const sensor = hwmon.sensors.find(entry => label === null || entry.label === label);
            if (sensor)
                return sensor.path;
        }
    }
    return zones.find(zone => zone.type === 'x86_pkg_temp')?.path ?? null;
}

export function temperatureValue(celsius, unit) {
    if (celsius === null)
        return null;
    return unit === GWeather.TemperatureUnit.FAHRENHEIT ? celsius * 9 / 5 + 32
        : unit === GWeather.TemperatureUnit.KELVIN ? celsius + 273.15 : celsius;
}

export const temperatureText = (celsius, unit) => celsius === null ? '—' : `${Math.round(temperatureValue(celsius, unit))}°`;
export function temperatureUnit(settings = new Gio.Settings({schema_id: 'org.gnome.GWeather4'})) {
    return GWeather.TemperatureUnit.to_real(settings.get_enum('temperature-unit'));
}
export const ringError = (value, temperature = false) => value !== null && value > (temperature ? 85 : 0.85);
export const temperatureFraction = celsius => celsius === null ? null : clampUsage((celsius - 30) / 70);

export function readText(path, cancellable) {
    if (!path)
        return Promise.resolve(null);
    return new Promise(resolve => Gio.File.new_for_path(path).load_contents_async(cancellable, (file, result) => {
        try {
            const [ok, bytes] = file.load_contents_finish(result);
            resolve(ok ? new TextDecoder().decode(bytes) : null);
        } catch { resolve(null); }
    }));
}

async function children(path, cancellable) {
    const file = Gio.File.new_for_path(path);
    let enumerator;
    try {
        enumerator = await new Promise((resolve, reject) => file.enumerate_children_async('standard::name',
            Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, cancellable, (object, result) => {
                try { resolve(object.enumerate_children_finish(result)); } catch (error) { reject(error); }
            }));
        const names = [];
        while (!cancellable.is_cancelled()) {
            const batch = await new Promise((resolve, reject) => enumerator.next_files_async(128,
                GLib.PRIORITY_DEFAULT, cancellable, (object, result) => {
                    try { resolve(object.next_files_finish(result)); } catch (error) { reject(error); }
                }));
            if (!batch.length)
                break;
            names.push(...batch.map(info => info.get_name()));
        }
        return names.sort();
    } catch { return []; } finally {
        enumerator?.close_async(GLib.PRIORITY_DEFAULT, null, (object, result) => {
            try { object.close_finish(result); } catch { /* Device disappeared. */ }
        });
    }
}

export async function globFiles(pattern, cancellable) {
    let paths = [''];
    for (const part of pattern.split('/').filter(Boolean)) {
        if (cancellable.is_cancelled())
            return [];
        if (part.includes('*')) {
            const match = new RegExp(`^${part.replaceAll('.', '\\.').replaceAll('*', '.*')}$`);
            paths = (await Promise.all(paths.map(async path =>
                (await children(path || '/', cancellable)).filter(name => match.test(name)).map(name => `${path}/${name}`)))).flat();
        } else {
            paths = paths.map(path => `${path}/${part}`);
        }
    }
    return paths;
}

async function discover(cancellable) {
    const hwmons = await Promise.all((await globFiles('/sys/class/hwmon/hwmon*', cancellable)).map(async path => ({
        name: (await readText(`${path}/name`, cancellable))?.trim(),
        sensors: await Promise.all((await globFiles(`${path}/temp*_input`, cancellable)).map(async input => ({
            path: input, label: (await readText(input.replace('_input', '_label'), cancellable))?.trim(),
        }))),
    })));
    const zones = await Promise.all((await globFiles('/sys/class/thermal/thermal_zone*', cancellable)).map(async path => ({
        type: (await readText(`${path}/type`, cancellable))?.trim(), path: `${path}/temp`,
    })));
    let gpu = {kind: null, paths: []};
    for (const [kind, pattern] of [
        ['xe', '/sys/class/drm/card*/device/tile*/gt*/gtidle/idle_residency_ms'],
        ['i915', '/sys/class/drm/card*/gt/gt*/rc6_residency_ms'],
        ['amdgpu', '/sys/class/drm/card*/device/gpu_busy_percent'],
    ]) {
        const paths = (await globFiles(pattern, cancellable)).filter(path => /\/card\d+\//.test(path));
        const readable = (await Promise.all(paths.map(async path =>
            parseNumber(await readText(path, cancellable)) === null ? null : path))).filter(Boolean);
        if (readable.length) {
            const card = readable[0].match(/\/card\d+/)[0];
            gpu = {kind, paths: readable.filter(path => path.includes(`${card}/`)), card};
            break;
        }
    }
    const gpuPattern = `/sys/class/drm${gpu.card ?? '/card*'}/device/hwmon/hwmon*/temp*_input`;
    const gpuSensors = await globFiles(gpuPattern, cancellable);
    // Some drivers expose hwmonN directly under device instead of hwmon/.
    gpuSensors.push(...await globFiles(gpuPattern.replace('/hwmon/hwmon*', '/hwmon*'), cancellable));
    return {cpuTemp: pickCpuTemperature(hwmons, zones), gpuTemp: gpuSensors[0] ?? null, gpu};
}

export class SystemSampler {
    constructor() {
        this.users = new Set();
        this._timer = 0;
        this._cancellable = null;
        this._reading = null;
        this.data = null;
        this.history = {cpu: [], gpu: [], memory: [], temperature: []};
    }

    watch(callback) {
        const handle = {active: false, callback, setActive: active => {
            if (!this.users.has(handle) || handle.active === active)
                return;
            handle.active = active;
            this._sync();
            if (active)
                this.sample();
        }, destroy: () => {
            this.users.delete(handle);
            this._sync();
        }};
        this.users.add(handle);
        return handle;
    }

    _sync() {
        const active = [...this.users].some(user => user.active);
        if (active && !this._timer) {
            this._cancellable = new Gio.Cancellable();
            this._previous = null;
            this._hardware = null;
            for (const history of Object.values(this.history)) history.length = 0;
            this._settings = new Gio.Settings({schema_id: 'org.gnome.GWeather4'});
            this._settings.connectObject('changed::temperature-unit', () => this._publish(), this);
            this._timer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 2, () => {
                this.sample();
                return GLib.SOURCE_CONTINUE;
            });
        } else if (!active && this._timer) {
            GLib.source_remove(this._timer);
            this._timer = 0;
            this._cancellable.cancel();
            this._settings.disconnectObject(this);
            this._settings = null;
            this._reading = null;
        }
    }

    async sample() {
        const cancellable = this._cancellable;
        if (!this._timer || this._reading === cancellable)
            return;
        this._reading = cancellable;
        try {
            const hardware = this._hardware ?? await discover(cancellable);
            if (cancellable.is_cancelled()) return;
            this._hardware = hardware;
            const [cpuText, memoryText, cpuTemp, gpuTemp, ...gpu] = await Promise.all([
                readText('/proc/stat', cancellable), readText('/proc/meminfo', cancellable),
                readText(hardware.cpuTemp, cancellable), readText(hardware.gpuTemp, cancellable),
                ...hardware.gpu.paths.map(path => readText(path, cancellable)),
            ]);
            if (cancellable.is_cancelled()) return;
            const current = {cpu: parseCpu(cpuText), gpu: gpu.map(parseNumber), time: GLib.get_monotonic_time() / 1000};
            this.data = {cpu: cpuUsage(this._previous?.cpu, current.cpu),
                gpu: gpuUsage(hardware.gpu.kind, this._previous?.gpu, current.gpu, current.time - this._previous?.time),
                memory: parseMemory(memoryText), cpuTemp: parseNumber(cpuTemp), gpuTemp: parseNumber(gpuTemp)};
            for (const key of ['cpuTemp', 'gpuTemp'])
                if (this.data[key] !== null) this.data[key] /= 1000;
            this._previous = current;
            for (const [key, value] of Object.entries({cpu: this.data.cpu, gpu: this.data.gpu,
                memory: this.data.memory?.fraction ?? null, temperature: temperatureFraction(this.data.cpuTemp)})) {
                this.history[key].push(value);
                if (this.history[key].length > 30) this.history[key].shift();
            }
            this._publish();
        } finally {
            if (this._reading === cancellable) this._reading = null;
        }
    }

    _publish() {
        if (!this._settings || !this.data)
            return;
        const unit = temperatureUnit(this._settings);
        for (const user of this.users)
            if (user.active) user.callback(this.data, this.history, unit);
    }
}

export const systemSampler = new SystemSampler();
