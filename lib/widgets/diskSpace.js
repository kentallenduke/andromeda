import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {rounded} from './clock.js';
import {watchOnScreen} from './onScreen.js';
import {allocateMeter, meterBar, meterInk, meterRing, paintMeter, systemStyle, widgetScale} from './systemDrawing.js';
import {singleLineText} from './text.js';

export function diskData(total, free, used = total - free) {
    if (!(total > 0) || ![total, free, used].every(Number.isFinite))
        return null;
    free = Math.max(0, Math.min(total, free));
    return {total, free, fraction: Math.max(0, Math.min(1, used / total))};
}

export function diskText(data) {
    if (data?.connected === false) return 'Not connected';
    return data?.total > 0 ? `${diskSize(data.free)} free of ${diskSize(data.total)}` : '—';
}

export function diskSize(bytes) {
    if (!Number.isFinite(bytes) || bytes < 0) return '—';
    const gb = bytes / 1e9;
    return `${gb.toFixed(gb >= 100 ? 0 : 1)} GB`;
}

const unpack = value => value?.deepUnpack?.() ?? value;
const clean = value => String(unpack(value) ?? '').trim().replace(/\s+/g, ' ');
const devicePath = value => {
    value = unpack(value);
    return (typeof value === 'string' ? value : new TextDecoder().decode(new Uint8Array(value ?? [])))
        .replace(/\0.*$/, '').replace(/\[.*\]$/, '');
};

// Accept either the D-Bus reply or its unpacked object tree. Properties can still be variants.
export function udisksDrive(objects, device) {
    objects = unpack(objects);
    if (Array.isArray(objects)) [objects] = objects;
    objects ??= {};
    const iface = (path, name) => unpack(objects[path]?.[`org.freedesktop.UDisks2.${name}`]) ?? {};
    device = devicePath(device);
    if (!device) return null;
    const entry = Object.keys(objects).find(path => {
        const block = iface(path, 'Block');
        return [block.Device, block.PreferredDevice, ...(unpack(block.Symlinks) ?? [])]
            .some(alias => devicePath(alias) === device);
    });
    const seen = new Set();
    const follow = path => {
        if (!path || path === '/' || seen.has(path)) return null;
        seen.add(path);
        const drive = iface(path, 'Drive');
        if (Object.keys(drive).length)
            return Object.fromEntries(Object.entries(drive).map(([key, value]) => [key, unpack(value)]));
        const block = iface(path, 'Block');
        return follow(unpack(block.Drive)) ?? follow(unpack(block.CryptoBackingDevice)) ??
            follow(unpack(iface(path, 'Partition').Table));
    };
    return follow(entry);
}

export function diskHeader(row, objects) {
    const drive = udisksDrive(objects, row.device);
    const vendor = clean(drive?.Vendor), model = clean(drive?.Model);
    const fullModel = model.toLowerCase().startsWith(vendor.toLowerCase()) ? model : clean(`${vendor} ${model}`);
    const secondary = fullModel || clean(row.driveName);
    const media = clean(drive?.Media), bus = clean(drive?.ConnectionBus), icon = row.iconName ?? '';
    const sd = [media, ...(drive?.MediaCompatibility ?? [])].some(value => /^flash_(sd|mmc)/.test(value)) ||
        /media-(flash|sd)/.test(icon);
    const usbStick = /media-removable|drive-removable-media/.test(icon) || bus === 'usb' &&
        (media === 'flash' || drive?.MediaRemovable) && !drive?.RotationRate;
    const external = bus === 'usb' || bus === 'ieee1394' || drive?.Removable || /drive-harddisk-usb/.test(icon);
    const type = sd ? 'SD card' : usbStick ? 'USB drive' : external ? 'External drive' : 'Internal drive';
    const iconName = row.home ? 'drive-harddisk-system-symbolic' : sd ? 'media-flash-symbolic'
        : usbStick ? 'media-removable-symbolic' : external ? 'drive-harddisk-usb-symbolic' : 'drive-harddisk-symbolic';
    const name = row.home ? 'System' : row.name;
    return {name, secondary: secondary && secondary.toLowerCase() !== clean(name).toLowerCase()
        ? secondary : row.home ? '' : drive || row.driveName ? type : '', iconName};
}

export function diskSecondary(row, home = GLib.get_home_dir()) {
    let path = row.mountPath ?? '';
    if (path === home) path = '~';
    else if (path.startsWith(`${home}/`)) path = `~${path.slice(home.length)}`;
    return [row.secondary, path].filter(Boolean).join(' · ');
}

export function diskRows(rows, config = {}, expanded = false, previous = null) {
    if (expanded) return rows.slice(0, 3);
    const id = config.disk ?? 'system';
    const row = rows.find(disk => disk.id === id);
    if (row) return [row];
    return [{id, name: previous?.id === id ? previous.name : config.diskName || (id === 'system' ? 'System' : 'Drive'),
        icon: previous?.id === id ? previous.icon : null, secondary: '', connected: id === 'system', fraction: null}];
}

export const diskAccessible = rows => `Disk space, ${rows.map(row => `${row.name}, ${diskText(row)}`).join(', ')}`;

const systemDisk = () => ({id: 'system', home: true, name: 'System', secondary: '',
    icon: new Gio.ThemedIcon({name: 'drive-harddisk-system-symbolic'})});

function mountEntry(file) {
    try {
        const [entry] = GioUnix.MountEntry.for(file.get_path());
        return entry;
    } catch { return null; }
}

async function managedObjects(cancellable) {
    try {
        const bus = await new Promise((resolve, reject) => Gio.bus_get(Gio.BusType.SYSTEM, cancellable, (source, result) => {
            try { resolve(Gio.bus_get_finish(result)); } catch (error) { reject(error); }
        }));
        return await new Promise((resolve, reject) => bus.call('org.freedesktop.UDisks2', '/org/freedesktop/UDisks2',
            'org.freedesktop.DBus.ObjectManager', 'GetManagedObjects', null, null, Gio.DBusCallFlags.NONE, 5000,
            cancellable, (source, result) => {
                try { resolve(source.call_finish(result)); } catch (error) { reject(error); }
            }));
    } catch { return {}; }
}

export const diskError = fraction => fraction !== null && fraction > 0.9;

export function diskMount(path, type = '') {
    return !!path && !/^\/(proc|sys|dev|snap)(\/|$)/.test(path) &&
        !/(^|\/)(snapd|flatpak)(\/|$)/.test(path) &&
        !['proc', 'sysfs', 'devtmpfs', 'tmpfs', 'squashfs', 'overlay', 'cgroup', 'cgroup2', 'fuse.portal',
            'debugfs', 'tracefs', 'securityfs', 'pstore', 'efivarfs', 'bpf', 'autofs', 'mqueue', 'hugetlbfs',
            'ramfs', 'nsfs', 'fusectl', 'binfmt_misc'].includes(type);
}

export class DiskSampler {
    constructor() {
        this.users = new Set();
        this.rows = [];
        this._timer = 0;
        this._reading = null;
    }

    watch(callback) {
        const handle = {active: false, callback, setActive: active => {
            if (!this.users.has(handle) || handle.active === active) return;
            handle.active = active;
            this._sync();
            if (active) this.refresh();
        }, destroy: () => { this.users.delete(handle); this._sync(); }};
        this.users.add(handle);
        if (!this._volumes) {
            this._volumes = Gio.VolumeMonitor.get();
            this._volumes.connectObject('mount-added', () => this.refresh(), 'mount-removed', () => this.refresh(),
                'mount-changed', () => this.refresh(), this);
        }
        return handle;
    }

    _sync() {
        const active = [...this.users].some(user => user.active);
        if (active && !this._timer) {
            this._cancellable = new Gio.Cancellable();
            this._timer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 300, () => {
                this.refresh();
                return GLib.SOURCE_CONTINUE;
            });
        } else if (!active && this._timer) {
            GLib.source_remove(this._timer);
            this._timer = 0;
            this._cancellable.cancel();
            this._reading = null;
            this._pending = false;
        }
        if (!this.users.size) {
            this._volumes?.disconnectObject(this);
            this._volumes = null;
            this.rows = [];
        }
    }

    async _query(row, cancellable) {
        try {
            const info = await new Promise((resolve, reject) => row.file.query_filesystem_info_async(
                'filesystem::size,filesystem::free,filesystem::used,filesystem::type', GLib.PRIORITY_DEFAULT,
                cancellable, (file, result) => {
                    try { resolve(file.query_filesystem_info_finish(result)); } catch (error) { reject(error); }
                }));
            if (!row.home && !diskMount(row.file.get_path(), info.get_attribute_string('filesystem::type')))
                return null;
            if (!info.has_attribute('filesystem::size') || !info.has_attribute('filesystem::free'))
                return {...row, connected: true};
            const total = info.get_attribute_uint64('filesystem::size'), free = info.get_attribute_uint64('filesystem::free');
            const data = diskData(total, free, info.has_attribute('filesystem::used')
                ? info.get_attribute_uint64('filesystem::used') : total - free);
            return {...row, ...data, connected: true};
        } catch { return {...row, connected: true}; }
    }

    async refresh() {
        const cancellable = this._cancellable;
        if (!this._timer) return;
        if (this._reading === cancellable) {
            this._pending = true;
            return;
        }
        this._reading = cancellable;
        this._pending = false;
        try {
            const objects = managedObjects(cancellable);
            const home = {...systemDisk(), file: Gio.File.new_for_path(GLib.get_home_dir())};
            const entry = mountEntry(home.file);
            home.device = entry?.get_device_path() ?? '';
            home.mountPath = entry?.get_mount_path() ?? '';
            const seen = new Set([home.file.get_uri()]);
            try {
                const mount = await new Promise((resolve, reject) => home.file.find_enclosing_mount_async(
                    GLib.PRIORITY_DEFAULT, cancellable, (file, result) => {
                        try { resolve(file.find_enclosing_mount_finish(result)); } catch (error) { reject(error); }
                    }));
                seen.add(mount.get_root().get_uri());
                home.mountPath ||= mount.get_root().get_path();
                home.driveName = mount.get_drive?.()?.get_name();
            } catch { /* Home can be on an unlisted native filesystem. */ }
            if (cancellable.is_cancelled()) return;
            const mounts = this._volumes.get_mounts().flatMap(mount => {
                const file = mount.get_root(), uri = file.get_uri();
                if (mount.is_shadowed() || !file.is_native() || !diskMount(file.get_path()) || seen.has(uri)) return [];
                const device = mountEntry(file)?.get_device_path() ?? '';
                if (home.device && devicePath(device) === devicePath(home.device)) return [];
                seen.add(uri);
                const drive = mount.get_drive?.();
                const icon = mount.get_symbolic_icon?.() ?? drive?.get_symbolic_icon?.();
                return [{id: mount.get_uuid?.() || mount.get_volume?.()?.get_uuid() || file.get_path(), file, device,
                    mountPath: file.get_path(),
                    name: mount.get_name(), driveName: drive?.get_name(), icon,
                    iconName: icon?.to_string?.()}];
            });
            const [tree, queried] = await Promise.all([objects,
                Promise.all([home, ...mounts].map(row => this._query(row, cancellable)))]);
            const rows = queried.filter(Boolean).map(row => {
                const header = diskHeader(row, tree);
                return {...row, ...header, icon: row.home || !row.icon ? new Gio.ThemedIcon({name: header.iconName}) : row.icon};
            });
            if (cancellable.is_cancelled()) return;
            this.rows = rows;
            for (const user of this.users)
                if (user.active) user.callback(this.rows);
        } finally {
            if (this._reading === cancellable) {
                this._reading = null;
                if (this._pending) this.refresh();
            }
        }
    }
}

const diskSampler = new DiskSampler();

const accessible = actor => { actor.add_accessible_state(Atk.StateType.HORIZONTAL); return actor; };
const column = () => accessible(new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL,
    min_width: 0, clip_to_allocation: true}));
const line = () => accessible(new St.BoxLayout({style: 'spacing: 10px;', min_width: 0, clip_to_allocation: true}));
const label = (expand = false) => {
    const actor = new St.Label({text: '', ...(expand ? {x_expand: true, min_width: 0} : {}), y_align: Clutter.ActorAlign.CENTER});
    actor.clutter_text.ellipsize = Pango.EllipsizeMode.END;
    actor.clutter_text.single_line_mode = true;
    return actor;
};
const TEXT_ROW_GAP = 4;
const BAR_GAP = 10;

const DiskSecondaryLine = GObject.registerClass(
class DiskSecondaryLine extends St.Widget {
    _init(model, path) {
        super._init({x_expand: true, x_align: Clutter.ActorAlign.START, clip_to_allocation: true});
        this.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._modelLabel = model;
        this._pathLabel = path;
        this.add_child(model);
        this.add_child(path);
    }

    vfunc_get_preferred_width() {
        const width = [this._modelLabel, this._pathLabel].reduce((sum, child) =>
            sum + (child.visible ? child.get_preferred_width(-1)[1] : 0), 0);
        return [0, width];
    }

    vfunc_get_preferred_height() {
        const height = Math.max(0, ...[this._modelLabel, this._pathLabel].filter(child => child.visible)
            .map(child => child.get_preferred_height(-1)[1]));
        return [height, height];
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        const w = box.get_width(), h = box.get_height();
        const pathWidth = this._pathLabel.visible ? Math.min(w, this._pathLabel.get_preferred_width(-1)[1]) : 0;
        // Keep the path intact until it needs the entire secondary line.
        const modelWidth = this._modelLabel.visible ? Math.min(w - pathWidth, this._modelLabel.get_preferred_width(-1)[1]) : 0;
        if (this._modelLabel.visible) {
            const [, height] = this._modelLabel.get_preferred_height(-1);
            allocateMeter(this._modelLabel, 0, (h - height) / 2, modelWidth, height);
        }
        if (this._pathLabel.visible) {
            const [, height] = this._pathLabel.get_preferred_height(-1);
            allocateMeter(this._pathLabel, modelWidth, (h - height) / 2, pathWidth, height);
        }
    }
});

const DiskTextRows = GObject.registerClass(
class DiskTextRows extends St.Widget {
    _init(header, details) {
        super._init({clip_to_allocation: true});
        this.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._header = header;
        this._details = details;
        this._lines = column();
        // St scales these CSS lengths with the theme context.
        this._lines.set_style(`spacing: ${TEXT_ROW_GAP}px;`);
        this._lines.add_child(header);
        this._lines.add_child(details);
        this.add_child(this._lines);
    }

    vfunc_get_preferred_width(height) {
        return this._lines.get_preferred_width(height);
    }

    vfunc_get_preferred_height(width) {
        const [head, details] = this.naturalHeights();
        return [head, head + (this._details.visible ? TEXT_ROW_GAP * widgetScale() + details : 0)];
    }

    naturalHeights() {
        // Measure single lines unconstrained, including row 2 while its parent is hidden.
        const [, head] = this._header.get_preferred_height(-1);
        const details = Math.max(0, ...this._details.get_children().map(child => child.get_preferred_height(-1)[1]));
        return [head, details];
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        const w = box.get_width();
        const [, full] = this.vfunc_get_preferred_height(w);
        // Short cards clip away row 2 while both rows keep their natural line heights.
        allocateMeter(this._lines, 0, 0, w, full);
    }
});

function inkStyle(actor, role) {
    const node = actor.get_theme_node();
    const [found, value] = node.lookup_color(`-widget-${role}`, true);
    const color = found ? value : node.get_foreground_color();
    return `color: rgba(${color.red}, ${color.green}, ${color.blue}, ${color.alpha / 255});`;
}

const DiskRow = GObject.registerClass(
class DiskRow extends St.Widget {
    _init(compact) {
        super._init({clip_to_allocation: true});
        this.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._compact = compact;
        this._header = line();
        this._icon = accessible(new St.Icon({icon_size: 18, y_align: Clutter.ActorAlign.CENTER}));
        this._nameLabel = label(true);
        this._modelLabel = label();
        this._pathLabel = label();
        this._modelLabel.clip_to_allocation = true;
        this._pathLabel.clutter_text.ellipsize = Pango.EllipsizeMode.MIDDLE;
        this._secondary = new DiskSecondaryLine(this._modelLabel, this._pathLabel);
        this._amount = label();
        this._total = label();
        this._amount.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
        this._total.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
        this._header.add_child(this._icon);
        if (compact) {
            this._header.add_child(this._nameLabel);
            this._header.add_child(this._amount);
            this._details = line();
            this._details.add_child(this._secondary);
            this._details.add_child(accessible(new St.Widget({x_expand: true})));
            this._details.add_child(this._total);
            this._showDetails = true;
            this._detailsIdle = 0;
            this._textRows = new DiskTextRows(this._header, this._details);
            this._body = column();
            this._body.set_style(`spacing: ${BAR_GAP}px;`);
            this._body.add_child(this._textRows);
            this.add_child(this._body);
        } else {
            const titles = column();
            titles.x_expand = true;
            titles.add_child(this._nameLabel);
            titles.add_child(this._secondary);
            this._header.add_child(titles);
            this._center = column();
            this._center.x_align = Clutter.ActorAlign.CENTER;
            for (const text of [this._amount, this._total]) {
                text.x_align = Clutter.ActorAlign.CENTER;
                text.clutter_text.line_alignment = Pango.Alignment.CENTER;
                this._center.add_child(text);
            }
            this.add_child(this._center);
        }
        if (!compact) this.add_child(this._header);
        this._meter = accessible(new St.DrawingArea());
        this._meter.connectObject('repaint', () => this._paintMeter(),
            'style-changed', () => this._meter.queue_repaint(), this);
        if (compact) {
            this._meter.set_style('height: 6px;');
            this._body.add_child(this._meter);
        } else this.add_child(this._meter);
        this._styleIdle = 0;
        this._icon.connectObject('style-changed', () => this._queueStyle(), this);
        this.connectObject('notify::mapped', () => this._queueStyle(),
            'style-changed', () => this._queueStyle(), this);
        this.connect('destroy', () => {
            if (this._styleIdle) GLib.source_remove(this._styleIdle);
            if (this._detailsIdle) GLib.source_remove(this._detailsIdle);
            this._styleIdle = this._detailsIdle = 0;
        });
    }

    _queueStyle() {
        if (!this.mapped || this._styleIdle) return;
        // Wait until mapping or a palette restyle has propagated through the row.
        this._styleIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            if (this.mapped) this._style();
            this._styleIdle = 0;
            return GLib.SOURCE_REMOVE;
        });
    }

    _tintIcon() {
        const style = `${inkStyle(this._icon, 'primary')} -st-icon-style: symbolic;`;
        if (this._icon.get_style() !== style) this._icon.set_style(style);
    }

    _style() {
        this._tintIcon();
        for (const [actor, fontSize, weight, role] of [[this._nameLabel, '10.5pt', 500, 'onSurface'],
            [this._modelLabel, '9pt', 400, 'onSurfaceVariant'], [this._pathLabel, '9pt', 400, 'onSurfaceVariant'],
            [this._amount, this._compact ? '10.5pt' : '22px', 500, 'onSurface'],
            [this._total, this._compact ? '9pt' : '11px', 400, 'onSurfaceVariant']]) {
            const style = `font-size: ${fontSize}; font-weight: ${weight}; ${inkStyle(actor, role)}`;
            if (actor.get_style() !== style) actor.set_style(style);
        }
        this._meter.queue_repaint();
    }

    update(data) {
        this._data = data;
        this._icon.gicon = data.icon ?? new Gio.ThemedIcon({name: data.iconName ?? (data.id === 'system'
            ? 'drive-harddisk-system-symbolic' : 'drive-harddisk-symbolic')});
        this._nameLabel.text = singleLineText(data.name);
        this._modelLabel.text = singleLineText(data.secondary ?? '');
        this._modelLabel.visible = !!data.secondary;
        const path = diskSecondary({...data, secondary: ''});
        this._pathLabel.text = singleLineText(`${data.secondary && path ? ' · ' : ''}${path}`);
        this._pathLabel.visible = !!path;
        this.opacity = data.connected === false ? 128 : 255;
        const free = data.total > 0 ? diskSize(data.free) : '—', total = data.total > 0 ? diskSize(data.total) : '—';
        this._amount.text = data.connected === false ? 'Not connected' : this._compact ? `${free} free` : free;
        this._total.text = data.connected === false ? '' : `${this._compact ? 'of' : 'free of'} ${total}`;
        this._meter.visible = data.connected !== false;
        this._meter.queue_repaint();
    }

    _queueDetails(visible) {
        this._showDetails = visible;
        if (this._detailsIdle || this._details.visible === visible) return;
        // Visibility changes relayout St boxes, so apply only the latest decision after allocation.
        this._detailsIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._detailsIdle = 0;
            if (this._details.visible !== this._showDetails) this._details.visible = this._showDetails;
            return GLib.SOURCE_REMOVE;
        });
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        const w = box.get_width(), h = box.get_height(), s = widgetScale();
        if (this._compact) {
            const [head, details] = this._textRows.naturalHeights();
            const bar = this._meter.visible ? BAR_GAP * s + this._meter.get_preferred_height(-1)[1] : 0;
            const full = head + TEXT_ROW_GAP * s + details + bar;
            // The parent's allocation has already removed the card's vertical padding.
            const showDetails = h >= full;
            this._queueDetails(showDetails);
            const height = Math.min(h, showDetails ? full : head + bar);
            allocateMeter(this._body, 0, 0, w, height);
        } else {
            const [, naturalHeader] = this._header.get_preferred_height(w);
            const head = Math.min(h, naturalHeader);
            allocateMeter(this._header, 0, 0, w, head);
            const diameter = Math.max(0, Math.min(w, h - head) - 8 * s);
            const x = (w - diameter) / 2, y = head + (h - head - diameter) / 2;
            allocateMeter(this._meter, x, y, diameter, diameter);
            const inner = Math.max(0, diameter - 24 * s);
            const textWidth = Math.ceil(this._center.get_preferred_width(-1)[1]);
            const textHeight = Math.ceil(this._center.get_preferred_height(textWidth)[1]);
            const fit = Math.min(1, inner / Math.max(1, textWidth), inner / Math.max(1, textHeight));
            // Allocate complete lines and shrink the readouts together inside the ring.
            allocateMeter(this._center, x + (diameter - fit * textWidth) / 2,
                y + (diameter - fit * textHeight) / 2, textWidth, textHeight);
            this._center.set_scale(fit, fit);
        }
    }

    _paintMeter() {
        paintMeter(this._meter, (cr, w, h) => {
            const fraction = this._data?.fraction ?? null;
            if (this._compact) meterBar(cr, this._meter, 0, 0, w, h, fraction, diskError(fraction));
            else {
                const stroke = Math.min(8 * widgetScale(), w / 2);
                meterRing(cr, this._meter, w / 2, h / 2, Math.max(0, (w - stroke) / 2), stroke,
                    fraction, diskError(fraction), true);
            }
        });
    }
});

export const DiskSpaceWidget = GObject.registerClass(
class DiskSpaceWidget extends St.Widget {
    _init(context = {}) {
        super._init({style_class: `${systemStyle} andromeda-widget-disk-space`,
            x_expand: true, y_expand: true, accessible_name: 'Disk space'});
        this.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._spans = context.noteItem ?? {w: 2, h: 2};
        this._config = {...context.config};
        this._saveConfig = context.saveConfig;
        this._allRows = context.preview ? [{...systemDisk(), secondary: 'KIOXIA 512GB', mountPath: '/', ...diskData(512e9, 212e9)}]
            : diskSampler.rows;
        this._drawing = accessible(new St.DrawingArea());
        this.add_child(this._drawing);
        this._cards = [];
        this._drawing.connectObject('repaint', () => this._paint(),
            'style-changed', () => this._drawing.queue_repaint(), this);
        this.connectObject('style-changed', () => this._drawing.queue_repaint(), this);
        this._syncRows();
        if (!context.preview) {
            this._source = diskSampler.watch(rows => {
                this._allRows = rows;
                this._syncRows();
            });
            this._gate = watchOnScreen(this, active => this._source.setActive(active));
        }
        this.connect('destroy', () => {
            if (this._refreshIdle) GLib.source_remove(this._refreshIdle);
            this._refreshIdle = 0;
            this._gate?.destroy();
            this._source?.destroy();
            this.disconnectObject(this);
        });
    }

    driveChoices() {
        return this._allRows.length ? this._allRows : [systemDisk()];
    }

    setConfig(config) {
        const selected = this._allRows.find(row => row.id === (config.disk ?? 'system'));
        this._config = {...config, ...(selected ? {diskName: selected.name} : {})};
        this._saveConfig?.(this._config);
        this._syncRows();
    }

    _layoutKind() {
        return this._spans.w >= 4 && this._spans.h >= 2 ? 'stack' : this._spans.h === 1 ? 'bar' : 'ring';
    }

    _syncRows() {
        this._kind = this._layoutKind();
        const selected = this._allRows.find(row => row.id === (this._config.disk ?? 'system'));
        if (selected) this._lastDisk = selected;
        this._rows = diskRows(this._allRows, this._config, this._kind === 'stack', this._lastDisk);
        this.accessible_name = diskAccessible(this._rows);
        const compact = this._kind !== 'ring';
        if (this._cards.length !== this._rows.length || this._cards[0]?._compact !== compact) {
            for (const card of this._cards) card.destroy();
            this._cards = this._rows.map(() => {
                const card = new DiskRow(compact);
                this.add_child(card);
                return card;
            });
        }
        this._cards.forEach((card, i) => card.update(this._rows[i]));
        this.queue_relayout();
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        const w = box.get_width(), h = box.get_height(), s = widgetScale();
        allocateMeter(this._drawing, 0, 0, w, h);
        const px = Math.min(16 * s, w / 2), py = Math.min((this._kind === 'ring' ? 16 : 12) * s, h / 2);
        const gap = this._kind === 'stack' ? 12 * s : 0;
        const rowHeight = Math.max(0, (h - py * 2 - gap * (this._cards.length - 1)) / Math.max(1, this._cards.length));
        this._cards.forEach((card, i) => allocateMeter(card, px, py + i * (rowHeight + gap), w - px * 2, rowHeight));
        if (this._kind !== this._layoutKind() && !this._refreshIdle) {
            // Changing containers after a span resize must wait until allocation finishes.
            this._refreshIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                this._refreshIdle = 0;
                this._syncRows();
                return GLib.SOURCE_REMOVE;
            });
        }
    }

    _paint() {
        paintMeter(this._drawing, (cr, w, h) => {
            rounded(cr, w, h, 32 * widgetScale());
            meterInk(cr, this._drawing, 'surfaceContainer'); cr.fill();
        });
    }
});
