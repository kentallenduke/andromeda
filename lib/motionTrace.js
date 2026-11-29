import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as Config from 'resource:///org/gnome/shell/misc/config.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

let serial = 0;

export class MotionTrace {
    constructor({markers = [], path = '', monitor = () => Main.layoutManager.primaryMonitor} = {}) {
        this._markers = new Set(['start', 'stop', ...markers]);
        this._path = path;
        this._monitor = monitor;
        this._watches = new Map();
        this._visibilityWatches = new Map();
        this._hooks = [];
        this._signals = [];
        this._destroySignals = new Map();
        this._rows = null;
    }

    watch(name, actor, fn = () => ({})) {
        this._watches.set(name, {actor, fn});
    }

    // GJS logs a CRITICAL for every read of a disposed actor (try/catch can't stop it).
    // Remember each sampled actor's destruction and skip it from then on.
    _alive(actor) {
        this._dead ??= new WeakSet();
        if (this._dead.has(actor))
            return false;
        if (!this._destroySignals.has(actor) && typeof actor.connect === 'function') {
            const id = actor.connect('destroy', () => {
                this._dead.add(actor);
                this._destroySignals.delete(actor);
                actor.disconnect(id);
            });
            this._destroySignals.set(actor, id);
        }
        return true;
    }

    watchVisibility(name, rootGetter) {
        let watch = this._visibilityWatches.get(name);
        if (!watch) {
            watch = {rootGetter, root: null, actors: new Map()};
            this._visibilityWatches.set(name, watch);
        }
        watch.rootGetter = rootGetter;
        if (!this._rows)
            return;
        const root = rootGetter();
        if (root === watch.root)
            return;
        this._disconnectVisibility(watch);
        watch.root = root;
        const describe = actor => {
            const classes = actor.get_style_class_name?.()?.trim().split(/\s+/).join('.') ?? '';
            const text = actor.text ?? actor.label?.text;
            return `${actor.constructor.name}${classes ? `.${classes}` : ''}${text ? ` ${JSON.stringify(text)}` : ''}`;
        };
        const path = actor => {
            const parts = [];
            for (let current = actor; current; current = current.get_parent()) {
                parts.unshift(describe(current));
                if (current === root)
                    break;
            }
            return `${name}: ${parts.join(' > ')}`;
        };
        const attach = actor => {
            if (watch.actors.has(actor))
                return;
            const ids = [actor.connect('notify::visible', () => {
                const box = actor.allocation;
                this.mark('visible', {path: path(actor), visible: actor.visible,
                    height: box.y2 - box.y1,
                    stack: (new Error().stack ?? '').split('\n').slice(1, 9)
                        .map(line => this._path ? line.split(`${this._path}/`).join('') : line)});
            }), actor.connect('child-added', (_parent, child) => attach(child))];
            ids.push(actor.connect('destroy', () => {
                for (const id of ids)
                    actor.disconnect(id);
                watch.actors.delete(actor);
                if (watch.root === actor)
                    watch.root = null;
            }));
            watch.actors.set(actor, ids);
            for (const child of actor.get_children())
                attach(child);
        };
        if (root)
            attach(root);
    }

    _disconnectVisibility(watch) {
        for (const [actor, ids] of watch.actors) {
            for (const id of ids)
                actor.disconnect(id);
        }
        watch.actors.clear();
        watch.root = null;
    }

    hook(obj, method, label, before = null, after = null) {
        if (typeof obj?.[method] !== 'function' ||
            this._hooks.some(h => h.obj === obj && h.method === method))
            return;
        const original = obj[method];
        const owned = Object.hasOwn(obj, method);
        const trace = this;
        const wrapped = function (...args) {
            const data = before?.(...args) ?? {};
            trace.mark(label, {...data, args: args.map(arg => {
                if (arg === null || ['string', 'number', 'boolean'].includes(typeof arg))
                    return arg;
                if (arg?.constructor === Object && !arg.menu && !arg.actor)
                    return Object.fromEntries(Object.entries(arg).filter(([, value]) =>
                        value === null || ['string', 'number', 'boolean'].includes(typeof value)));
                return arg?.item?.title ?? arg?.constructor?.name ?? typeof arg;
            }), stack: (new Error().stack ?? '').split('\n').slice(1, 9)
                .map(line => trace._path ? line.split(`${trace._path}/`).join('') : line)});
            const result = original.apply(this, args);
            after?.(...args);
            return result;
        };
        obj[method] = wrapped;
        this._hooks.push({obj, method, original, wrapped, owned});
    }

    mark(ev, data = {}) {
        if (!this._rows)
            return;
        const t = GLib.get_monotonic_time();
        this._rows.push({type: 'event', t, ev, ...data});
        if (this._markers.has(ev))
            console.log(`andromeda-motion: ${this._id} ${ev} t=${t}`);
    }

    start(reason) {
        if (this._rows)
            return;
        this._id = `${GLib.get_monotonic_time()}-${++serial}`;
        this._frame = 0;
        this._previous = null;
        this._update = null;
        this._paint = null;
        this._rows = [];
        const signals = [];
        for (const [signal, callback] of [
            ['before-update', () => { this._update = GLib.get_monotonic_time(); }],
            ['before-paint', () => { this._paint = GLib.get_monotonic_time(); }],
            ['after-paint', () => this._sample()],
        ]) {
            try {
                this._signals.push(global.stage.connect(signal, callback));
                signals.push(signal);
            } catch {
                // Mutter versions expose different stage timing signals.
            }
        }
        const monitor = this._monitor();
        this._header = {type: 'header', version: 1, session: this._id,
            shell: Config.PACKAGE_VERSION,
            scale: St.ThemeContext.get_for_stage(global.stage).scale_factor,
            monitor: monitor ? {index: monitor.index, x: monitor.x, y: monitor.y,
                width: monitor.width, height: monitor.height} : null,
            refresh_hz: null,
            slow_down_factor: St.Settings.get().slow_down_factor, signals};
        // These brackets measure CPU submission, not GPU completion or scanout.
        this._header.timing = {paint_us: 'stage before-paint to after-paint (CPU)',
            gpu_us: null, presentation_us: null};
        const header = this._header;
        this._refreshCancel = new Gio.Cancellable();
        Gio.DBus.session.call('org.gnome.Mutter.DisplayConfig',
            '/org/gnome/Mutter/DisplayConfig', 'org.gnome.Mutter.DisplayConfig',
            'GetCurrentState', null, null, Gio.DBusCallFlags.NONE, 1000, this._refreshCancel,
            (bus, result) => {
                try {
                    const [, monitors, logical] = bus.call_finish(result).deepUnpack();
                    const selected = logical.find(m => m[0] === monitor?.x && m[1] === monitor?.y);
                    const connector = selected?.[5]?.[0]?.[0];
                    const modes = monitors.find(m => m[0][0] === connector)?.[1] ?? [];
                    const current = modes.find(mode => mode[6]['is-current']?.deepUnpack());
                    header.refresh_hz = current?.[3] ?? null;
                } catch { /* Keep an unknown refresh rate explicit in the header. */ }
            });
        this.mark('start', {reason});
        for (const [name, watch] of this._visibilityWatches)
            this.watchVisibility(name, watch.rootGetter);
    }

    _sample() {
        const t = GLib.get_monotonic_time();
        if (this._frame < 20000) {
            const actors = {};
            for (const [name, {actor: source, fn}] of this._watches) {
                try {
                    const actor = typeof source === 'function' ? source() : source;
                    if (!actor || !this._alive(actor))
                        continue;
                    const box = actor.allocation;
                    actors[name] = {width: box.x2 - box.x1, height: box.y2 - box.y1,
                        opacity: actor.opacity, visible: actor.visible, mapped: actor.mapped,
                        transitions: ['andromeda-height', 'opacity', 'height']
                            .filter(n => actor.get_transition(n)), ...fn()};
                } catch { /* A watched actor may have been destroyed between frames. */ }
            }
            this._rows.push({type: 'frame', t, frame: this._frame,
                layout_us: this._paint !== null && this._update !== null
                    ? this._paint - this._update : null,
                paint_us: this._paint !== null ? t - this._paint : null,
                gap_us: this._previous === null ? null : t - this._previous, actors});
        }
        this._frame++;
        this._previous = t;
        this._update = this._paint = null;
    }

    stop() {
        for (const watch of this._visibilityWatches.values())
            this._disconnectVisibility(watch);
        this._refreshCancel?.cancel();
        this._refreshCancel = null;
        for (const id of this._signals)
            global.stage.disconnect(id);
        this._signals = [];
        for (const [actor, id] of this._destroySignals)
            actor.disconnect(id);
        this._destroySignals.clear();
        for (const {obj, method, original, wrapped, owned} of this._hooks.reverse()) {
            if (obj[method] === wrapped) {
                if (owned)
                    obj[method] = original;
                else
                    delete obj[method];
            }
        }
        this._hooks = [];
        if (!this._rows)
            return;
        this.mark('stop', {frames: this._frame, dropped: Math.max(0, this._frame - 20000)});
        const content = [this._header, ...this._rows].map(row => JSON.stringify(row)).join('\n') + '\n';
        this._rows = null;
        const directory = `${GLib.get_user_cache_dir()}/andromeda/motion`;
        GLib.mkdir_with_parents(directory, 0o700);
        const stamp = GLib.DateTime.new_now_local().format('%Y%m%d-%H%M%S');
        const file = Gio.File.new_for_path(`${directory}/${stamp}-${this._id}.jsonl`);
        file.replace_contents_bytes_async(new GLib.Bytes(new TextEncoder().encode(content)),
            null, false, Gio.FileCreateFlags.PRIVATE, null, (source, result) => {
                try {
                    source.replace_contents_finish(result);
                    const dir = Gio.File.new_for_path(directory);
                    const entries = dir.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
                    const names = [];
                    let info;
                    while ((info = entries.next_file(null))) {
                        if (info.get_name().endsWith('.jsonl'))
                            names.push(info.get_name());
                    }
                    entries.close(null);
                    for (const name of names.sort().slice(0, -30))
                        dir.get_child(name).delete(null);
                } catch (error) {
                    console.warn(`andromeda-motion: write failed: ${error}`);
                }
            });
    }
}
