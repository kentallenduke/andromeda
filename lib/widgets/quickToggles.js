import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as CheckBox from 'resource:///org/gnome/shell/ui/checkBox.js';
import * as ModalDialog from 'resource:///org/gnome/shell/ui/modalDialog.js';

import {TILE_IDS} from '../qsTiles.js';
import {activateTile, tileNames, watchTiles} from '../qsTileWatch.js';
import {cancelQuickSettingsOpen, openQuickSettings} from '../quickSettingsOpen.js';
import {accessible, button, column, label} from './localWidget.js';
import {allocateMeter, widgetScale} from './systemDrawing.js';
import {singleLineText} from './text.js';

export const DEFAULT_TILES = ['wifi', 'bluetooth', 'dnd', 'dark-mode', 'night-light', 'power-mode'];
const samples = [
    ['wifi', 'Wi-Fi', 'network-wireless-signal-excellent-symbolic'],
    ['bluetooth', 'Bluetooth', 'bluetooth-active-symbolic'],
    ['dnd', 'Do Not Disturb', 'notifications-disabled-symbolic'],
    ['dark-mode', 'Dark mode', 'weather-clear-night-symbolic'],
    ['night-light', 'Night Light', 'night-light-symbolic'],
    ['power-mode', 'Power mode', 'power-profile-balanced-symbolic'],
].map(([id, title, iconName], i) => ({id, title, iconName, checked: i < 2, visible: true}));

export function selectedTiles(config = {}) {
    const known = new Set(Object.values(TILE_IDS));
    return [...new Set(Array.isArray(config.tiles) ? config.tiles : DEFAULT_TILES)].filter(id => known.has(id));
}

export function chooserRows(rows, selected) {
    return Object.values(TILE_IDS).flatMap(id => {
        const row = rows.find(data => data.id === id);
        return row?.visible || selected.includes(id)
            ? [{id, title: tileNames[id], ...row, available: !!row?.visible}] : [];
    });
}

function toggleLayout(width, height, spans, scale) {
    const columns = Math.max(1, Math.floor(Math.max(0, width - 24 * scale) / (56 * scale)));
    const rows = spans.h >= 2 ? 2 : 1;
    return {columns, rows, capacity: columns * rows, titles: spans.h >= 2 && height / rows >= 72 * scale};
}

const ToggleCircle = GObject.registerClass(
class ToggleCircle extends St.Widget {
    _init(preview) {
        super._init();
        accessible(this);
        this._preview = preview;
        this._icon = new St.Icon({icon_size: 24});
        this._button = accessible(new St.Button({style_class: 'andromeda-widget-local-action andromeda-widget-toggle-circle',
            child: this._icon, reactive: !preview, can_focus: !preview}));
        this._button.connectObject('clicked', () => {
            if (!this._preview) this._activate?.();
        }, this);
        this._label = label('', 'andromeda-widget-toggle-title');
        this._label.clutter_text.line_alignment = Pango.Alignment.CENTER;
        this.add_child(this._button);
        this.add_child(this._label);
    }

    update(data, titles, activate) {
        this._activate = activate;
        this._button.checked = !!data.checked;
        this._button[data.checked ? 'add_style_class_name' : 'remove_style_class_name']('primary');
        this._label.text = singleLineText(data.title);
        this._button.accessible_name = data.id === 'more' ? 'More, Open Quick Settings' : `${this._label.text}, ${data.checked ? 'on' : 'off'}`;
        this._button.reactive = this._button.can_focus = !this._preview && data.actor?.reactive !== false;
        this._icon.gicon = data.gicon ?? null;
        if (!data.gicon) this._icon.icon_name = data.iconName || 'preferences-system-symbolic';
        this._label.visible = titles;
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        const w = box.get_width(), h = box.get_height(), s = widgetScale();
        const titleHeight = this._label.visible ? Math.ceil(this._label.get_preferred_height(w)[1]) : 0;
        const title = this._label.visible ? titleHeight + 4 * s : 0;
        const diameter = Math.min(48 * s, w, Math.max(0, h - title));
        const y = Math.max(0, (h - diameter - title) / 2);
        allocateMeter(this._button, (w - diameter) / 2, y, diameter, diameter);
        if (title) allocateMeter(this._label, 0, y + diameter + 4 * s, w, titleHeight);
    }
});

const ToggleChooser = GObject.registerClass(
class ToggleChooser extends ModalDialog.ModalDialog {
    _init(rows, selected, capacity, accept) {
        super._init({styleClass: 'andromeda-note-dialog', destroyOnClose: true});
        const s = widgetScale(), monitor = Main.layoutManager.primaryMonitor;
        // Reuse ContactChooser/PathDialog typography, rows and buttons, with one surface.
        this.contentLayout.add_style_class_name('andromeda-widget');
        this.contentLayout.width = Math.min(420 * s, monitor.width - 64 * s);
        for (const [value, style] of [['Choose toggles', 'andromeda-widget-local-title'],
            [`Up to ${capacity} fit at this size`, 'andromeda-widget-local-detail']]) {
            const heading = label(value, style);
            heading.set_style('padding: 0 16px;');
            this.contentLayout.add_child(heading);
        }
        const choices = column({x_expand: true});
        const maxHeight = Math.max(48 * s, monitor.height - 320 * s);
        const scroll = accessible(new St.ScrollView({x_expand: true,
            style: `max-height: ${maxHeight / s}px;`,
            hscrollbar_policy: St.PolicyType.NEVER, vscrollbar_policy: St.PolicyType.AUTOMATIC}));
        scroll.set_child(choices);
        this.contentLayout.add_child(scroll);
        this._selected = new Set(selected);
        this._updateRows = data => {
            const listed = chooserRows(data, [...this._selected]);
            const key = JSON.stringify(listed.map(row => [row.id, row.title, row.iconName, row.gicon?.to_string(), row.available]));
            if (key === this._rowsKey) return;
            this._rowsKey = key;
            choices.destroy_all_children();
            listed.forEach(addRow);
        };
        const addRow = data => {
            const row = accessible(new St.BoxLayout({style_class: 'andromeda-widget-file-row',
                style: 'padding: 0 16px; spacing: 12px; height: auto; min-height: 48px;', x_expand: true}));
            const icon = new St.Icon({...(data.gicon ? {gicon: data.gicon}
                : {icon_name: data.iconName || 'preferences-system-symbolic'}),
            icon_size: 20, y_align: Clutter.ActorAlign.CENTER});
            icon.opacity = data.available ? 255 : 128;
            row.add_child(icon);
            const names = column({x_expand: true, y_align: Clutter.ActorAlign.CENTER,
                opacity: data.available ? 255 : 128});
            names.add_child(label(data.title));
            if (!data.available) names.add_child(label('Not available right now', 'andromeda-widget-local-detail'));
            row.add_child(names);
            const check = new CheckBox.CheckBox('');
            // Dialog-wide checkbox rules paint a 48dp pill; keep only the stock check. Their min-height and the
            // empty label's spacing would lift the top-aligned check and pull it off the row's right padding.
            check.set_style('background-color: transparent; background-image: none; box-shadow: none; border-width: 0; padding: 0; height: 24px; min-height: 0;');
            check.getLabelActor().hide();
            check.checked = this._selected.has(data.id);
            check.reactive = check.can_focus = false;
            check.y_align = Clutter.ActorAlign.CENTER;
            row.add_child(check);
            const control = button(data.title, row, () => {
                check.checked = !check.checked;
                if (check.checked) this._selected.add(data.id);
                else this._selected.delete(data.id);
                control.accessible_name = name();
            });
            const name = () => `${data.title}, ${check.checked ? 'selected' : 'unselected'}${data.available ? '' : ', Not available right now'}`;
            control.accessible_name = name();
            control.x_align = Clutter.ActorAlign.FILL;
            choices.add_child(control);
        };
        this._updateRows(rows);
        this.setButtons([{label: 'Cancel', key: Clutter.KEY_Escape, action: () => this.close()},
            {label: 'Save', default: true, action: () => {
                const tiles = Object.values(TILE_IDS).filter(id => this._selected.has(id));
                this.close();
                accept(tiles);
            }}]);
        this.buttonLayout.x_align = Clutter.ActorAlign.END;
    }
});

export const QuickTogglesWidget = GObject.registerClass(
class QuickTogglesWidget extends St.Widget {
    _init(context = {}) {
        super._init({style_class: 'andromeda-widget andromeda-widget-local', accessible_name: 'Quick toggles',
            clip_to_allocation: true, x_expand: true, y_expand: true});
        accessible(this);
        this._alive = true;
        this._context = context;
        this._preview = !!context.preview;
        this._config = {...context.config};
        this._spans = context.noteItem ?? {w: 4, h: 1};
        this._circles = [];
        if (!this._preview) this._watch = watchTiles(() => this._sync());
        this.connectObject('destroy', () => {
            this._alive = false;
            cancelQuickSettingsOpen(this);
            if (this._layoutIdle) GLib.source_remove(this._layoutIdle);
            this._layoutIdle = 0;
            this._chooser?.destroy();
            this._watch?.destroy();
        }, this);
        this._sync();
    }

    containsInput(actor) {
        return this._circles.some(circle => circle.contains(actor));
    }

    chooseToggles() {
        if (this._preview || !this._alive || this._chooser) return;
        const dialog = this._chooser = new ToggleChooser(this._watch.source.rows(), selectedTiles(this._config), this._layout.capacity, tiles => {
            if (!this._alive) return;
            this._config = {...this._config, tiles};
            this._context.saveConfig?.(this._config);
            this._sync();
        });
        dialog.connect('destroy', () => { if (this._chooser === dialog) this._chooser = null; });
        dialog.open();
    }

    _sync() {
        if (!this._alive) return;
        const all = this._preview ? samples : this._watch.source.rows();
        this._chooser?._updateRows(all);
        const ids = this._preview ? DEFAULT_TILES : selectedTiles(this._config);
        const rows = ids.map(id => all.find(row => row.id === id)).filter(row => row?.visible);
        const s = widgetScale(), width = this._width ?? (this._spans.w * 96 - 16) * s;
        const height = this._height ?? (this._spans.h * 96 - 16) * s;
        this._layout = toggleLayout(width, height, this._spans, s);
        const {capacity} = this._layout;
        const shown = rows.slice(0, rows.length > capacity ? capacity - 1 : capacity);
        if (rows.length > capacity) shown.push({id: 'more', title: 'More', iconName: 'view-more-symbolic'});
        while (this._circles.length > shown.length) this._circles.pop().destroy();
        while (this._circles.length < shown.length) {
            const circle = new ToggleCircle(this._preview);
            this._circles.push(circle);
            this.add_child(circle);
        }
        this._titles = this._layout.titles;
        this._circles.forEach((circle, i) => circle.update(shown[i], this._titles, () => {
            if (shown[i].id === 'more') openQuickSettings(this, this._context.extension);
            else activateTile(shown[i].actor);
        }));
        this.accessible_name = `Quick toggles${rows.length ? `, ${rows.map(row => `${row.title}, ${row.checked ? 'on' : 'off'}`).join(', ')}` : ''}`;
        this.queue_relayout();
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        const w = box.get_width(), h = box.get_height(), s = widgetScale();
        const layout = toggleLayout(w, h, this._spans, s);
        const rows = layout.rows === 2 && this._circles.length >= 2 ? 2 : 1;
        const columns = Math.max(1, Math.ceil(this._circles.length / rows));
        const inset = Math.min(12 * s, w / 2), rowHeight = h / rows;
        const slot = Math.max(0, w - 2 * inset) / columns;
        this._circles.forEach((circle, i) => {
            const row = Math.floor(i / columns), col = i % columns;
            const count = Math.min(columns, this._circles.length - row * columns);
            allocateMeter(circle, inset + (columns - count) * slot / 2 + col * slot, row * rowHeight, slot, rowHeight);
        });
        const changed = this._width !== w || this._height !== h || this._layout.rows !== layout.rows || this._titles !== layout.titles;
        this._width = w;
        this._height = h;
        if (changed && !this._layoutIdle) {
            // Fitting changes child visibility and count; wait until allocation finishes.
            this._layoutIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                this._layoutIdle = 0;
                this._sync();
                return GLib.SOURCE_REMOVE;
            });
        }
    }
});
