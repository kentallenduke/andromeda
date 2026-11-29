import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {batteryModel, peripheralBatteryIcon} from '../batteryModel.js';
import {peripheralBatteryText} from '../peripheralBattery.js';
import {ink, rounded, text} from './clock.js';
import {allocateScaled, widgetContentScale} from './resizeLayout.js';

const icons = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent().get_parent().get_child('icons');
const ICON_SIZE = 22;
const DEVICE_ICON_INSET = 10;
const CHARGE_ICON_INSET = 14;
const level = device => Math.max(0, Math.min(100, device.Percentage));
const charging = device => [1, 5].includes(device.State);
const batteryText = device => peripheralBatteryText({percentage: level(device), coarse: device.coarse,
    batteryLevel: device.batteryLevel});

export function batteryRows(width, height, devices, spans = null) {
    const factor = widgetContentScale(width, height, 4, 2, spans);
    const count = Math.min(devices.length, Math.max(1, Math.floor((height / factor - 20) / 32)));
    const rowHeight = Math.max(0, Math.min(56 * factor,
        (height - 20 * factor - (count - 1) * 2 * factor) / Math.max(1, count)));
    const top = (height - count * rowHeight - (count - 1) * 2 * factor) / 2;
    return devices.slice(0, count).map((device, i) => ({x: 10 * factor, y: top + i * (rowHeight + 2 * factor),
        width: Math.max(0, width - 20 * factor), height: rowHeight, device, factor}));
}

export const BatteryWidget = GObject.registerClass(
class BatteryWidget extends St.Widget {
    _init(context = {}) {
        super._init({style_class: 'andromeda-widget andromeda-widget-battery',
            x_expand: true, y_expand: true, clip_to_allocation: true});
        this.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._model = context.batteryModel ?? batteryModel;
        this._spans = context.noteItem;
        this._devices = [];
        this._alive = true;
        this._drawing = new St.DrawingArea();
        this._drawing.add_accessible_state(Atk.StateType.HORIZONTAL);
        this.add_child(this._drawing);
        this._drawing.connectObject('repaint', () => this._paint(), 'style-changed', () => this._drawing.queue_repaint(), this);
        this._icons = [];
        this._charges = [];
        this._iconRows = [];
        this._iconStyleIdle = 0;
        this.connect('notify::mapped', () => this._sync());
        this.connect('notify::visible', () => this._sync());
        this.connect('style-changed', () => this._queueIconStyle());
        this.connect('destroy', () => {
            this._alive = false;
            if (this._iconStyleIdle)
                GLib.source_remove(this._iconStyleIdle);
            this._iconStyleIdle = 0;
            this._release?.();
            this._release = null;
        });
    }

    _sync() {
        if (!this._alive)
            return;
        if (this.mapped && this.visible) {
            this._release ??= this._model.ref(() => this._update());
            this._update();
            this._queueIconStyle();
        } else {
            this._release?.();
            this._release = null;
        }
    }

    _update() {
        if (!this._alive || !this.mapped || !this.visible)
            return;
        const devices = this._model.devices;
        const key = JSON.stringify(devices.map(device => [device.Type, device.Model, device.kind,
            device.Percentage, device.State, device.coarse, device.batteryLevel]));
        if (key === this._deviceKey)
            return;
        this._deviceKey = key;
        this._devices = devices.map(device => ({Type: device.Type, Model: device.Model, kind: device.kind,
            Percentage: device.Percentage, State: device.State, coarse: device.coarse, batteryLevel: device.batteryLevel}));
        this._iconRows = [];
        for (const icon of [...this._icons, ...this._charges])
            icon.destroy();
        this._icons = this._devices.map(device => {
            const icon = new St.Icon({icon_name: device.Type === 2 ? 'computer-symbolic' : peripheralBatteryIcon(device.kind),
                icon_size: ICON_SIZE});
            icon.add_accessible_state(Atk.StateType.HORIZONTAL);
            this.add_child(icon);
            return icon;
        });
        this._charges = this._devices.map(() => {
            const icon = new St.Icon({gicon: new Gio.FileIcon({file: icons.get_child('andromeda-battery-category-symbolic.svg')}), icon_size: ICON_SIZE});
            icon.add_accessible_state(Atk.StateType.HORIZONTAL);
            this.add_child(icon);
            return icon;
        });
        this.accessible_name = this._devices.map(device => `${device.Type === 2 ? 'This device' : device.Model || 'Battery'}: ` +
            `${batteryText(device)}${charging(device) ? ', charging' : ''}`).join(', ') || 'No battery devices';
        this._drawing.queue_repaint();
        this.queue_relayout();
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        const width = box.get_width(), height = box.get_height();
        const s = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        this._drawing.allocate(new Clutter.ActorBox({x1: 0, y1: 0, x2: width, y2: height}));
        const rows = this._iconRows = batteryRows(width / s, height / s, this._devices, this._spans);
        this._icons.forEach((icon, i) => {
            const row = rows[i];
            const f = row?.factor ?? 1;
            allocateScaled(icon, row ? {x: row.x + DEVICE_ICON_INSET * f, y: row.y + (row.height - ICON_SIZE * f) / 2,
                width: ICON_SIZE * f, height: ICON_SIZE * f} : {x: 0, y: 0, width: 0, height: 0}, s, f);
        });
        this._charges.forEach((icon, i) => {
            const row = rows[i];
            const f = row?.factor ?? 1;
            allocateScaled(icon, row && charging(row.device) ? {x: row.x + row.width - (CHARGE_ICON_INSET + ICON_SIZE) * f,
                y: row.y + (row.height - ICON_SIZE * f) / 2, width: ICON_SIZE * f, height: ICON_SIZE * f} :
                {x: 0, y: 0, width: 0, height: 0}, s, f);
        });
        this._queueIconStyle();
    }

    _queueIconStyle() {
        if (!this._alive || !this.mapped || !this.visible || this._iconStyleIdle || !this._iconRows.length)
            return;
        // Apply ink after layout and after a palette restyle has reached the widget.
        this._iconStyleIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._iconStyleIdle = 0;
            if (this.mapped && this.visible)
                this._styleIcons();
            return GLib.SOURCE_REMOVE;
        });
    }

    _styleIcons() {
        const node = this.get_theme_node();
        const tint = (icon, role) => {
            const [found, value] = node.lookup_color(`-widget-${role}`, true);
            const color = found ? value : node.get_foreground_color();
            const style = `color: rgba(${color.red}, ${color.green}, ${color.blue}, ${color.alpha / 255});`;
            if (icon.get_style() !== style)
                icon.set_style(style);
        };
        this._iconRows.forEach(({width, factor, device}, i) => {
            const fillWidth = width * level(device) / 100;
            const fillInk = device.Type === 2 ? 'onPrimaryContainer' : 'onTertiaryContainer';
            const inkAt = center => center >= 0 && center < fillWidth ? fillInk : 'onSurface';
            tint(this._icons[i], inkAt((DEVICE_ICON_INSET + ICON_SIZE / 2) * factor));
            if (charging(device))
                tint(this._charges[i], inkAt(width - (CHARGE_ICON_INSET + ICON_SIZE / 2) * factor));
        });
    }

    _paint() {
        const cr = this._drawing.get_context();
        try {
            const s = St.ThemeContext.get_for_stage(global.stage).scale_factor;
            const [width, height] = this._drawing.get_surface_size();
            const w = width / s, h = height / s;
            cr.scale(s, s);
            rounded(cr, w, h, 28); ink(cr, this, 'surfaceContainer'); cr.fill();
            this._inkBounds = [];
            const rows = batteryRows(w, h, this._devices, this._spans);
            this._rows = rows;
            if (!rows.length) {
                this._inkBounds.push(text(cr, this, 'No battery devices', w / 2, h / 2, 14,
                    'onSurface', Pango.Weight.NORMAL, {maxWidth: w - 32}));
                return;
            }
            for (const row of rows) {
                const {device, x, y, width: rw, height: rh, factor: f} = row;
                const percent = level(device);
                const fillWidth = rw * percent / 100;
                const host = device.Type === 2;
                cr.save(); cr.translate(x, y);
                rounded(cr, rw, rh, rh / 2); cr.clip();
                ink(cr, this, 'surfaceVariant'); cr.paint();
                ink(cr, this, host ? 'primaryContainer' : 'tertiaryContainer');
                cr.rectangle(0, 0, fillWidth, rh); cr.fill();
                cr.restore();
                const drawText = (value, tx, size, fit) => {
                    cr.save();
                    cr.rectangle(x, y, fillWidth, rh); cr.clip();
                    this._inkBounds.push(text(cr, this, value, tx, y + rh / 2, size,
                        host ? 'onPrimaryContainer' : 'onTertiaryContainer', Pango.Weight.MEDIUM, fit));
                    cr.restore();
                    cr.save();
                    cr.rectangle(x + fillWidth, y, rw - fillWidth, rh); cr.clip();
                    text(cr, this, value, tx, y + rh / 2, size, 'onSurface', Pango.Weight.MEDIUM, fit);
                    cr.restore();
                };
                const isCharging = charging(device);
                const label = batteryText(device);
                const endWidth = (isCharging ? 82 : 52) * f;
                const name = host ? 'This device' : device.Model || 'Battery';
                const nameWidth = rw - 54 * f - endWidth;
                // Compact host rows retain the device icon, percentage and bolt;
                // the full name remains in the widget's accessible description.
                if (nameWidth >= 80 * f)
                    drawText(name, x + 40 * f, 14 * f,
                        {maxWidth: nameWidth, align: 'start', ellipsize: true});
                drawText(label, x + rw - (14 + (isCharging ? 30 : 0) + 26) * f, 16 * f, {maxWidth: 52 * f});
            }
        } finally {
            cr.$dispose();
        }
    }
});
