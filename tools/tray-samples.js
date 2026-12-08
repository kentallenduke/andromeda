#!/usr/bin/gjs -m
// Run on a test session bus: gjs -m tools/tray-samples.js [--only Telegram] [--log FILE]
// No Gtk, real app processes, or writes to desktop settings.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GLibUnix from 'gi://GLibUnix';

import {dbusCall, ITEM_XML, MENU_XML, WATCHER_NAME, WATCHER_PATH} from '../lib/statusNotifier.js';

const themePath = Gio.File.new_for_uri(import.meta.url).get_parent()
    .resolve_relative_path('tray-theme').get_path();
const onlyIndex = ARGV.indexOf('--only');
const only = onlyIndex < 0 ? null : ARGV[onlyIndex + 1];
const logIndex = ARGV.indexOf('--log');
const logPath = logIndex < 0 ? null : ARGV[logIndex + 1];
const calls = [];
const validate = ARGV.includes('--validate');
const samples = [];
const loop = new GLib.MainLoop(null, false);
const controlXml = `<node><interface name="org.gnome.Andromeda.TraySample">
  <method name="SetStatus"><arg type="s" direction="in"/></method>
  <method name="Changed"/>
</interface></node>`;

function record(app, method, args) {
    const call = {app, method, args};
    calls.push(call);
    print(JSON.stringify(call));
    if (logPath)
        GLib.file_set_contents(logPath, JSON.stringify(calls));
}

// Small original fixture art: paper plane on blue, with an unread badge, 4x4 supersampled.
function telegramPixmap(size) {
    const data = new Uint8Array(size * size * 4);
    const inTriangle = (u, v, [ax, ay], [bx, by], [cx, cy]) => {
        const d1 = (u - bx) * (ay - by) - (ax - bx) * (v - by);
        const d2 = (u - cx) * (by - cy) - (bx - cx) * (v - cy);
        const d3 = (u - ax) * (cy - ay) - (cx - ax) * (v - ay);
        return !((d1 < 0 || d2 < 0 || d3 < 0) && (d1 > 0 || d2 > 0 || d3 > 0));
    };
    const shade = (u, v) => {
        if ((u - 0.8) ** 2 + (v - 0.2) ** 2 < 0.018)
            return [235, 76, 90];
        if ((u - 0.5) ** 2 + (v - 0.5) ** 2 >= 0.22)
            return null;
        const plane = inTriangle(u, v, [0.24, 0.5], [0.76, 0.3], [0.44, 0.58]) ||
            inTriangle(u, v, [0.44, 0.58], [0.76, 0.3], [0.62, 0.74]);
        return plane ? [255, 255, 255] : [40, 158, 215];
    };
    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            const sum = [0, 0, 0, 0];
            for (let sy = 0; sy < 4; sy++) {
                for (let sx = 0; sx < 4; sx++) {
                    const rgb = shade((x + (sx + 0.5) / 4) / size, (y + (sy + 0.5) / 4) / size);
                    if (rgb)
                        rgb.forEach((c, k) => (sum[k] += c)), sum[3]++;
                }
            }
            const n = sum[3];
            // SNI order is A,R,G,B; colors are straight alpha.
            data.set(n ? [Math.round(n * 255 / 16), ...sum.slice(0, 3).map(c => Math.round(c / n))]
                : [0, 0, 0, 0], (y * size + x) * 4);
        }
    }
    return [size, size, data];
}

function node(id, properties, children = []) {
    const props = Object.fromEntries(Object.entries(properties).map(([key, value]) =>
        [key, new GLib.Variant(typeof value === 'boolean' ? 'b' : typeof value === 'number' ? 'i' : 's', value)]));
    return [id, props, children.map(child => new GLib.Variant('(ia{sv}av)', child))];
}

class Sample {
    constructor(id, category, icon, status = 'Active') {
        this.Id = id;
        this.Title = id;
        this.Category = category;
        this.Status = status;
        this.IconName = icon;
        this.IconThemePath = id === 'Signal' ? themePath : '';
        this.IconPixmap = id === 'Telegram' ? [telegramPixmap(16), telegramPixmap(32), telegramPixmap(64)] : [];
        this.AttentionIconName = id === 'Syncthing' ? 'dialog-warning' : '';
        this.AttentionIconPixmap = [];
        this.OverlayIconName = '';
        this.OverlayIconPixmap = [];
        this.ToolTip = ['', [], `${id} — sample tray app`, 'A test item for Andromeda'];
        this.ItemIsMenu = id === 'Steam';
        this.Menu = '/Menu';
        this._revision = 1;
        this._checked = true;
        this._radio = 4;
        this._path = id === 'Telegram' ? '/Sample/Telegram' : '/StatusNotifierItem';
        this._name = `org.kde.StatusNotifierItem.AndromedaSample.${id}`;
    }

    enable() {
        const address = Gio.dbus_address_get_for_bus_sync(Gio.BusType.SESSION, null);
        this._bus = Gio.DBusConnection.new_for_address_sync(address,
            Gio.DBusConnectionFlags.AUTHENTICATION_CLIENT | Gio.DBusConnectionFlags.MESSAGE_BUS_CONNECTION,
            null, null);
        this._item = Gio.DBusExportedObject.wrapJSObject(ITEM_XML, this);
        this._item.export(this._bus, this._path);
        this._menu = Gio.DBusExportedObject.wrapJSObject(MENU_XML, this);
        this._menu.export(this._bus, '/Menu');
        this._control = Gio.DBusExportedObject.wrapJSObject(controlXml, this);
        this._control.export(this._bus, '/AndromedaSample');
        this._ownerId = Gio.bus_own_name_on_connection(this._bus, this._name,
            Gio.BusNameOwnerFlags.NONE, () => {
                this._watch = Gio.bus_watch_name_on_connection(this._bus, WATCHER_NAME,
                    Gio.BusNameWatcherFlags.NONE, () => this._register(), () => {});
            }, () => {});
        if (this.Id === 'Discord') {
            this._timer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 10, () => {
                this._timer = 0;
                this.SetStatus('Active');
                return GLib.SOURCE_REMOVE;
            });
        }
    }

    async _register() {
        try {
            await dbusCall(this._bus, WATCHER_NAME, WATCHER_PATH, WATCHER_NAME,
                'RegisterStatusNotifierItem', new GLib.Variant('(s)',
                    [this.Id === 'Telegram' ? this._path : this._name]), null);
            record(this.Id, 'Registered', []);
        } catch (error) {
            if (!this._destroyed && !this._retry) {
                this._retry = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 500, () => {
                    this._retry = 0;
                    this._register();
                    return GLib.SOURCE_REMOVE;
                });
            }
        }
    }

    Activate(x, y) { record(this.Id, 'Activate', [x, y]); }
    SecondaryActivate(x, y) { record(this.Id, 'SecondaryActivate', [x, y]); }
    ContextMenu(x, y) { record(this.Id, 'ContextMenu', [x, y]); }
    Scroll(delta, orientation) { record(this.Id, 'Scroll', [delta, orientation]); }

    SetStatus(status) {
        this.Status = status;
        this._item.emit_property_changed('Status', new GLib.Variant('s', status));
        this._item.emit_signal('NewStatus', new GLib.Variant('(s)', [status]));
    }

    Changed() {
        this._revision++;
        this._menu.emit_signal('LayoutUpdated', new GLib.Variant('(ui)', [this._revision, 0]));
    }

    GetLayout(parent, depth, properties) {
        record(this.Id, 'GetLayout', [parent, depth, properties]);
        const submenuRows = [node(8, {label: 'Preferences', 'icon-name': 'preferences-system'})];
        if (this.Id === 'Telegram')
            submenuRows.push(node(11, {label: 'Help'}));
        const submenu = node(7, {label: '_More', 'children-display': 'submenu'}, submenuRows);
        return [this._revision, node(0, {}, [
            node(1, {label: `_Open ${this.Id}`, 'icon-name': this.IconName || 'mail-unread'}),
            node(2, {type: 'separator'}),
            node(3, {label: 'Show notifications', 'toggle-type': 'checkmark', 'toggle-state': this._checked ? 1 : 0}),
            node(4, {label: 'Available', 'toggle-type': 'radio', 'toggle-state': this._radio === 4 ? 1 : 0}),
            node(5, {label: 'Away', 'toggle-type': 'radio', 'toggle-state': this._radio === 5 ? 1 : 0}),
            node(6, {label: 'No updates available', enabled: false}), submenu,
            node(9, {label: '_Quit'}), node(10, {label: 'Hidden action', visible: false}),
        ])];
    }

    AboutToShow(id) {
        record(this.Id, 'AboutToShow', [id]);
        return false;
    }

    Event(id, event, data, timestamp) {
        record(this.Id, 'Event', [id, event, data.deep_unpack(), timestamp]);
        if (event !== 'clicked')
            return;
        if (id === 9) {
            GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                this.destroy();
                if (samples.every(sample => sample._destroyed))
                    loop.quit();
                return GLib.SOURCE_REMOVE;
            });
            return;
        }
        if (id === 3)
            this._checked = !this._checked;
        if (id === 4 || id === 5)
            this._radio = id;
        this._menu.emit_signal('ItemsPropertiesUpdated', new GLib.Variant('(a(ia{sv})a(ias))', [
            [[3, {'toggle-state': new GLib.Variant('i', this._checked ? 1 : 0)}],
                [4, {'toggle-state': new GLib.Variant('i', this._radio === 4 ? 1 : 0)}],
                [5, {'toggle-state': new GLib.Variant('i', this._radio === 5 ? 1 : 0)}]], []]));
    }

    destroy() {
        if (this._destroyed)
            return;
        this._destroyed = true;
        for (const id of [this._timer, this._retry]) {
            if (id)
                GLib.Source.remove(id);
        }
        if (this._watch)
            Gio.bus_unwatch_name(this._watch);
        Gio.bus_unown_name(this._ownerId);
        this._item.unexport();
        this._menu.unexport();
        this._control.unexport();
        this._bus.close_sync(null);
    }
}

for (const args of [
    ['Telegram', 'Communications', ''],
    ['Signal', 'Communications', 'andromeda-sample-signal'],
    ['Steam', 'ApplicationStatus', 'applications-games'],
    ['Syncthing', 'SystemServices', 'folder-remote', 'NeedsAttention'],
    ['Discord', 'Communications', 'face-smile', 'Passive'],
]) {
    if (only && args[0] !== only)
        continue;
    const sample = new Sample(...args);
    samples.push(sample);
    if (validate) {
        Gio.DBusNodeInfo.new_for_xml(ITEM_XML);
        Gio.DBusNodeInfo.new_for_xml(MENU_XML);
        new GLib.Variant('(u(ia{sv}av))', sample.GetLayout(0, -1, []));
        new GLib.Variant('a(iiay)', sample.IconPixmap);
        new GLib.Variant('(sa(iiay)ss)', sample.ToolTip);
        print(`${sample.Id}: protocol variants valid`);
    } else {
        sample.enable();
    }
}
if (!samples.length)
    throw new Error(`Unknown tray sample: ${only}`);
if (!validate) {
    const signals = [2, 15].map(signal => GLibUnix.signal_add(GLib.PRIORITY_DEFAULT, signal, () => {
        loop.quit();
        return GLib.SOURCE_CONTINUE;
    }));
    try {
        loop.run();
    } finally {
        signals.forEach(id => GLib.Source.remove(id));
        samples.forEach(sample => sample.destroy());
    }
}
