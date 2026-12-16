import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';

export function parseDetect(output) {
    const displays = [];
    let display = null;
    for (const raw of (output ?? '').split('\n')) {
        const indented = /^\s/.test(raw);
        const line = raw.trim();
        if (!line)
            continue;
        if (!indented) {
            display = /^Display\s+\d+$/.test(line) ? {} : null;
            if (display)
                displays.push(display);
        } else if (display) {
            const bus = line.match(/^I2C bus:\s*\/dev\/i2c-(\d+)$/);
            const connector = line.match(/^DRM connector:\s*card\d+-(\S+)$/);
            const monitor = line.match(/^Monitor:\s*([^:]+):([^:]+):(.*)$/);
            if (bus)
                display.bus = Number(bus[1]);
            else if (connector)
                display.connector = connector[1];
            else if (monitor)
                [display.vendor, display.product, display.serial] = monitor.slice(1).map(part => part.trim());
        }
    }
    return displays.filter(display => Number.isSafeInteger(display.bus));
}

export function parseGetVcp(output) {
    const match = output?.trim().match(/^VCP\s+10\s+C\s+(\d+)\s+(\d+)$/);
    if (!match)
        return null;
    const value = Number(match[1]);
    const max = Number(match[2]);
    return Number.isSafeInteger(max) && max > 0 && value <= max ? {value, max} : null;
}

export function monitorName({displayName, vendor, product, connector}) {
    const fullName = displayName?.trim();
    const edidVendor = vendor?.trim();
    const model = product?.trim();
    if (!model || /^unknown$/i.test(model))
        return fullName || edidVendor || connector;

    const brand = fullName?.replace(/\s+\d+(\.\d+)?"$/, '')
        .replace(/(?:(?:\s*,\s*|\s+)(?:Inc\.|Corporation|Corp\.|Co\.,\s*Ltd\.|Ltd\.|Electronics|GmbH|AG))+$/i, '')
        .trim() || edidVendor;
    const firstWord = name => name.split(/\s+/, 1)[0].toLowerCase();
    return !brand || firstWord(model) === firstWord(brand) ? model : `${brand} ${model}`;
}

export function matchDisplays(displays, monitors) {
    const matched = [];
    const buses = new Set();
    const matchedMonitors = new Set();
    const nameCounts = new Map();
    for (const display of displays) {
        const byConnector = monitors.filter(m => display.connector && m.connector === display.connector);
        const candidates = byConnector.length === 1 ? byConnector : monitors.filter(m =>
            display.vendor && display.product && m.vendor === display.vendor &&
            m.product === display.product && m.serial === display.serial);
        if (candidates.length !== 1)
            continue;
        const [monitor] = candidates;
        if (buses.has(display.bus) || matchedMonitors.has(monitor))
            continue;
        buses.add(display.bus);
        matchedMonitors.add(monitor);
        const {connector} = monitor;
        const name = monitorName(monitor);
        nameCounts.set(name, (nameCounts.get(name) ?? 0) + 1);
        matched.push({connector, bus: display.bus, name, value: 0, max: 0, available: false});
    }
    for (const display of matched) {
        if (nameCounts.get(display.name) > 1)
            display.name = `${display.name} (${display.connector})`;
    }
    return matched;
}

export function scaleBrightnesses(fractions, value) {
    const max = Math.max(0, ...fractions);
    return fractions.map(fraction => max > 0 ? fraction / max * value : value);
}

/** Moves the brightest display by `step` and keeps the others' ratio to it. */
export function stepBrightnesses(fractions, step) {
    const value = Math.max(...fractions) + step;
    // Repeated steps leave a rounding bit at the ends, and a nearly zero level would keep the old ratio.
    const end = Math.round(value);
    return scaleBrightnesses(fractions, Math.abs(value - end) < 1e-6 ? end : Math.min(Math.max(value, 0), 1));
}

function spawnDdcutil(argv, cancellable) {
    const process = Gio.Subprocess.new(argv, Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
    return new Promise((resolve, reject) => process.communicate_utf8_async(null, cancellable, (child, result) => {
        try {
            const [, output] = child.communicate_utf8_finish(result);
            resolve(child.get_successful() ? output : null);
        } catch (error) {
            if (cancellable.is_cancelled())
                child.force_exit();
            reject(error);
        }
    }));
}

export const DdcBrightness = GObject.registerClass({
    Signals: {'displays-changed': {}},
}, class DdcBrightness extends GObject.Object {
    constructor({getMonitors, spawn = null}) {
        super();
        this._getMonitors = getMonitors;
        this._program = spawn ? 'ddcutil' : GLib.find_program_in_path('ddcutil');
        this._spawn = spawn ?? spawnDdcutil;
        this._cancellable = new Gio.Cancellable();
        this._displays = new Map();
        this._writes = new Map();
        this._detectSource = 0;
        this._detection = 0;
        this._detecting = 0;
        this._rescanning = false;
        this._destroyed = false;
    }

    get displays() {
        return [...this._displays.keys()];
    }

    get _canRun() {
        return !!this._program && !this._cancellable.is_cancelled();
    }

    start() {
        if (this._canRun && !this._detectSource) {
            this._detectSource = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                this._detectSource = 0;
                this._detect();
                return GLib.SOURCE_REMOVE;
            });
        }
    }

    monitorsChanged() {
        if (!this._canRun)
            return;
        this._detection++;
        this._removeDetectSource();
        this._detectSource = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1000, () => {
            this._detectSource = 0;
            this._detect();
            return GLib.SOURCE_REMOVE;
        });
    }

    _removeDetectSource() {
        if (this._detectSource)
            GLib.source_remove(this._detectSource);
        this._detectSource = 0;
    }

    async _run(args) {
        try {
            return await this._spawn([this._program, ...args], this._cancellable);
        } catch {
            return null;
        }
    }

    async _detect() {
        const detection = ++this._detection;
        this._detecting++;
        const output = await this._run(['detect', '--terse']);
        this._detecting--;
        if (!this._canRun || detection !== this._detection)
            return;
        this._replaceDisplays(matchDisplays(parseDetect(output), this._getMonitors()));
        await this.refresh();
    }

    _replaceDisplays(displays, {reuse = true} = {}) {
        const previous = this.displays;
        const next = new Map();
        let changed = displays.length !== previous.length;
        let renamed = false;
        for (const display of displays) {
            const existing = reuse && previous.find(old =>
                old.connector === display.connector && old.bus === display.bus);
            if (existing) {
                if (existing.name !== display.name) {
                    existing.name = display.name;
                    renamed = true;
                }
                next.set(existing, this._displays.get(existing));
            } else {
                next.set(display, {read: null});
                changed = true;
            }
        }
        if (changed)
            this._displays = next;
        if (changed || renamed)
            this.emit('displays-changed');
    }

    async refresh() {
        if (!this._canRun)
            return;
        await Promise.all(this.displays.map(display => this._read(display, this._displays.get(display))));
    }

    /** Reads the displays again, or looks for them when none answered before. One run at a time. */
    async rescan() {
        if (!this._canRun || this._rescanning)
            return;
        // The sign-in or hotplug detect is already on its way. A second one would discard its result.
        if (!this.displays.length && (this._detectSource || this._detecting))
            return;
        this._rescanning = true;
        await (this.displays.length ? this.refresh() : this._detect());
        this._rescanning = false;
    }

    async _read(display, state) {
        const write = this._writes.get(display.bus);
        if (write) {
            write.refreshDisplay = display;
            return;
        }
        const read = state.read = {};
        const output = await this._run(['getvcp', '10', '--bus', String(display.bus), '--brief']);
        if (!this._canRun || !this._displays.has(display) || state.read !== read)
            return;
        state.read = null;
        const brightness = parseGetVcp(output);
        const available = !!brightness;
        if (display.available === available && (!available ||
            (display.value === brightness.value && display.max === brightness.max)))
            return;
        display.available = available;
        if (brightness)
            Object.assign(display, brightness);
        this.emit('displays-changed');
    }

    setBrightness(display, fraction) {
        const state = this._displays.get(display);
        if (!state || !display.available || !Number.isFinite(fraction))
            return;
        // Keep the requested precision for the main slider's ratios. Round at the hardware boundary.
        display.value = Math.min(Math.max(fraction, 0), 1) * display.max;
        if (this._canRun) {
            const running = this._writes.get(display.bus);
            const write = running ?? {};
            write.pending = {display, value: Math.round(display.value)};
            // This read predates the write, even if its reply arrives after the queue drains.
            if (state.read) {
                state.read = null;
                write.refreshDisplay = display;
            }
            if (!running) {
                this._writes.set(display.bus, write);
                this._write(display.bus, write);
            }
        }
        this.emit('displays-changed');
    }

    async _write(bus, write) {
        while (write.pending) {
            const {display, value} = write.pending;
            write.pending = null;
            if (!this._displays.has(display))
                continue;
            const output = await this._run(['setvcp', '10', String(value), '--bus', String(bus), '--noverify']);
            if (!this._canRun)
                return;
            if (output === null && !write.pending && this._displays.has(display)) {
                display.available = false;
                this.emit('displays-changed');
            }
        }
        this._writes.delete(bus);
        const display = write.refreshDisplay;
        const state = this._displays.get(display);
        if (state)
            this._read(display, state);
    }

    _stop() {
        this._removeDetectSource();
        this._cancellable.cancel();
        this._writes.clear();
    }

    setDisplaysForTest(displays) {
        if (this._destroyed)
            return;
        this._stop();
        this._replaceDisplays(displays.map(display => ({...display})), {reuse: false});
    }

    destroy() {
        this._destroyed = true;
        this._stop();
        this._displays.clear();
    }
});
