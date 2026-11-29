import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {easeActor, STANDARD} from '../lib/motion.js';
import {placeInStatusArea} from '../lib/panelOrder.js';
import {addSoftShadow, removeSoftShadow} from '../lib/softShadow.js';
import {StatusNotifierItem, StatusNotifierWatcher} from '../lib/statusNotifier.js';
import {TrayIcons} from '../lib/trayIcons.js';
import {TrayMenu} from '../lib/trayMenu.js';

const CATEGORIES = ['ApplicationStatus', 'Communications', 'SystemServices', 'Hardware'];
const category = item => {
    const rank = CATEGORIES.indexOf(item.properties.Category);
    return rank < 0 ? CATEGORIES.length : rank;
};
const title = item => item.properties.Title || item.properties.ToolTip?.[2] || item.properties.Id || item.key;

export class SystemTrayFeature {
    constructor(extension, settings) {
        this._extension = extension;
        this._settings = settings;
    }

    enable() {
        this._enabled = true;
        this._items = new Map();
        this._serial = 0;
        this._icons = new TrayIcons();
        this._panel = new PanelMenu.Button(0.5, 'System tray');
        this._panel.accessible_name = 'System tray';
        this._panel.add_style_class_name('chromeos-compact-button');
        this._panel.add_style_class_name('andromeda-system-tray-button');
        const stack = new St.Widget({layout_manager: new Clutter.BinLayout(),
            x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
        stack.add_accessible_state(Atk.StateType.HORIZONTAL);
        // Andromeda's own glyphs load from their files, as in desktopMenu.js; no icon theme has them.
        this._chevron = new St.Icon({gicon: new Gio.FileIcon({
            file: Gio.File.new_for_path(`${this._extension.path}/icons/andromeda-tray-chevron-symbolic.svg`)}),
            style_class: 'system-status-icon', x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER});
        this._chevron.set_pivot_point(0.5, 0.5);
        stack.add_child(this._chevron);
        // ButtonBox allocates its first child to the full bar height; keep the chevron centered.
        const centre = new St.Widget({layout_manager: new Clutter.BinLayout()});
        centre.add_accessible_state(Atk.StateType.HORIZONTAL);
        centre.add_child(stack);
        this._panel.add_child(centre);
        this._panel.menu.box.add_style_class_name('andromeda-system-tray');
        addSoftShadow(this._panel.menu.box, {radius: 24});
        this._gridRow = new PopupMenu.PopupBaseMenuItem({reactive: false, can_focus: false});
        this._gridRow.add_style_class_name('andromeda-tray-grid-row');
        this._gridRow.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._grid = new St.Widget({style_class: 'andromeda-tray-grid',
            layout_manager: new Clutter.GridLayout({column_spacing: 4, row_spacing: 4})});
        this._grid.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._gridRow.add_child(this._grid);
        this._panel.menu.addMenuItem(this._gridRow);
        this._back = new PopupMenu.PopupMenuItem('Back to tray');
        this._back.connect('activate', () => {
            this._showGrid();
            GObject.signal_stop_emission_by_name(this._back, 'activate');
        });
        this._panel.menu.addMenuItem(this._back);
        this._menuSection = new PopupMenu.PopupMenuSection();
        this._menuSection.actor.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._panel.menu.addMenuItem(this._menuSection);
        this._back.hide();
        this._menuSection.actor.hide();
        this._panel.menu.connectObject('open-state-changed', (_menu, open) => {
            // Apply the final ink and pill before the popup's first frame; the chevron
            // still turns over 150 ms both ways.
            this._panel.set_style(open ? 'transition-duration: 0ms;' : null);
            easeActor(this._chevron, {rotation_angle_z: open ? 180 : 0, duration: 150}, STANDARD);
            this._hideTooltip();
            if (open && this._resetPending) {
                this._showGrid(false);
            } else if (!open) {
                this._appMenu?.destroy();
                this._appMenu = null;
                this._resetPending = true;
            }
        }, 'menu-closed', () => {
            // Leave BoxPointer's unmap traversal before removing its contents.
            if (!this._resetId) {
                this._resetId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                    this._resetId = 0;
                    if (this._enabled && this._resetPending && !this._panel.menu.isOpen)
                        this._showGrid(false);
                    return GLib.SOURCE_REMOVE;
                });
            }
        }, this);
        this._tooltip = new St.Label({style_class: 'andromeda-tray-tooltip', visible: false});
        this._tooltip.add_accessible_state(Atk.StateType.HORIZONTAL);
        Main.layoutManager.addTopChrome(this._tooltip);
        Main.panel.addToStatusArea(`${this._extension.uuid}-system-tray`, this._panel);
        placeInStatusArea(this._panel, 'system-tray');
        this._panel.hide();
        this._themeContext = St.ThemeContext.get_for_stage(global.stage);
        this._themeContext.connectObject('notify::scale-factor', () => this._themeChanged(), this);
        St.Settings.get().connectObject('notify::gtk-icon-theme', () => this._themeChanged(), this);
        this._watcher = new StatusNotifierWatcher(address => this._add(address), key => this._remove(key));
        this._watcher.enable();
    }

    _themeChanged() {
        this._icons.clear();
        for (const record of this._items.values())
            this._update(record.item);
    }

    _add(address) {
        if (!this._enabled || this._items.has(address.key))
            return;
        const item = new StatusNotifierItem(address, changed => this._update(changed));
        const button = new St.Button({style_class: 'andromeda-tray-item', can_focus: true,
            button_mask: St.ButtonMask.PRIMARY | St.ButtonMask.MIDDLE | St.ButtonMask.SECONDARY});
        const record = {item, button, order: this._serial++};
        this._items.set(address.key, record);
        button.connect('clicked', (_button, mouseButton) => this._activate(item, mouseButton || 1));
        button.connect('scroll-event', (_button, event) => this._scroll(item, event));
        button.connect('key-press-event', (_button, event) => this._key(item, event));
        button.connect('notify::hover', () => {
            if (button.hover)
                this._showTooltip(item, button);
            else
                this._hideTooltip();
        });
        button.connect('key-focus-in', () => this._hideTooltip());
        item.enable();
    }

    _update(item) {
        const record = this._items.get(item.key);
        if (!this._enabled || !record || record.item !== item)
            return;
        const previous = record.button.get_child();
        record.button.set_child(null);
        previous?.destroy();
        record.button.set_child(this._icons.item(item.properties));
        record.button.accessible_name = title(item);
        this._sync();
        if (this._menuItem === item && this._appMenu && this._appMenu._path !== item.properties.Menu) {
            this._showGrid(false);
            if (item.properties.Menu && item.properties.Menu !== '/')
                this._showMenu(item);
        }
    }

    _sync() {
        const focused = this._visible?.find(({button}) => button === global.stage.key_focus);
        this._visible = [...this._items.values()].filter(({item}) =>
            item.properties.Status && item.properties.Status !== 'Passive')
            .sort((a, b) => category(a.item) - category(b.item) || a.order - b.order);
        for (const child of this._grid.get_children())
            this._grid.remove_child(child);
        this._visible.forEach(({button}, index) => this._grid.layout_manager.attach(button,
            index % 4, Math.floor(index / 4), 1, 1));
        if (focused && this._visible.includes(focused))
            focused.button.grab_key_focus();
        this._panel.visible = this._visible.length > 0;
        if (!this._panel.visible)
            this._panel.menu.close();
        if (this._menuItem && !this._visible.some(({item}) => item === this._menuItem))
            this._showGrid();
    }

    _remove(key) {
        const record = this._items.get(key);
        if (!record)
            return;
        this._hideTooltip();
        if (this._menuItem === record.item)
            this._showGrid(false);
        record.item.destroy();
        if (global.stage.key_focus && record.button.contains(global.stage.key_focus))
            this._panel.grab_key_focus();
        record.button.destroy();
        this._items.delete(key);
        if (this._enabled)
            this._sync();
    }

    _coordinates(item) {
        const button = this._items.get(item.key)?.button;
        if (!button)
            return [0, 0];
        const [x, y] = button.get_transformed_position();
        const [width, height] = button.get_transformed_size();
        return [Math.round(x + width / 2), Math.round(y + height / 2)];
    }

    async _activate(item, mouseButton = 1) {
        this._hideTooltip();
        if (mouseButton === 3 || (mouseButton === 1 && item.properties.ItemIsMenu)) {
            this._showMenu(item);
            return;
        }
        try {
            await item.call(mouseButton === 2 ? 'SecondaryActivate' : 'Activate',
                new GLib.Variant('(ii)', this._coordinates(item)));
        } catch (error) {
            if (!this._enabled || this._items.get(item.key)?.item !== item)
                return;
            if (mouseButton === 1 && /UnknownMethod|NotSupported|not supported/i.test(error.message))
                this._showMenu(item);
            else
                console.debug(`Andromeda tray activate: ${error.message}`);
        }
    }

    _showMenu(item) {
        if (!this._enabled || this._items.get(item.key)?.item !== item)
            return;
        const coordinates = this._coordinates(item);
        // An explicit request always opens, including during a previous close.
        // Reopen before changing contents so BoxPointer cancels its closing animation.
        this._panel.menu.open({animate: false});
        this._showGrid(false);
        this._hideTooltip();
        const path = item.properties.Menu;
        if (!path || path === '/') {
            item.call('ContextMenu', new GLib.Variant('(ii)', coordinates))
                .catch(error => console.debug(`Andromeda tray context menu: ${error.message}`));
            return;
        }
        this._menuItem = item;
        this._gridRow.hide();
        this._back.show();
        this._menuSection.actor.show();
        this._panel.menu.box.add_style_class_name('andromeda-tray-showing-menu');
        const menu = new TrayMenu(item, this._menuSection, this._icons, () => {
            if (this._appMenu === menu)
                this._panel.menu.close();
        });
        this._appMenu = menu;
        menu.enable();
        this._back.grab_key_focus();
    }

    _showGrid(focus = true) {
        if (this._resetId)
            GLib.Source.remove(this._resetId);
        this._resetId = 0;
        this._resetPending = false;
        const item = this._menuItem;
        this._appMenu?.destroy();
        this._appMenu = null;
        this._menuItem = null;
        this._menuSection.removeAll();
        this._menuSection.actor.hide();
        this._back.hide();
        this._gridRow.show();
        this._panel.menu.box.remove_style_class_name('andromeda-tray-showing-menu');
        if (focus && item)
            this._items.get(item.key)?.button.grab_key_focus();
    }

    _key(item, event) {
        const key = event.get_key_symbol();
        if (key === Clutter.KEY_Menu || (key === Clutter.KEY_F10 &&
            (event.get_state() & Clutter.ModifierType.SHIFT_MASK))) {
            this._showMenu(item);
        } else if ([Clutter.KEY_Return, Clutter.KEY_KP_Enter, Clutter.KEY_space].includes(key)) {
            this._activate(item);
        } else if ([Clutter.KEY_Left, Clutter.KEY_Right, Clutter.KEY_Up, Clutter.KEY_Down].includes(key)) {
            const index = this._visible.findIndex(record => record.item === item);
            const rtl = this._grid.get_text_direction() === Clutter.TextDirection.RTL;
            const delta = key === Clutter.KEY_Up ? -4 : key === Clutter.KEY_Down ? 4 :
                (key === Clutter.KEY_Left ? -1 : 1) * (rtl ? -1 : 1);
            this._visible[Math.max(0, Math.min(this._visible.length - 1, index + delta))]?.button.grab_key_focus();
        } else if (key === Clutter.KEY_Escape) {
            this._panel.menu.close();
        } else {
            return Clutter.EVENT_PROPAGATE;
        }
        return Clutter.EVENT_STOP;
    }

    _scroll(item, event) {
        const direction = event.get_scroll_direction();
        let delta, orientation;
        if (direction === Clutter.ScrollDirection.SMOOTH) {
            const [dx, dy] = event.get_scroll_delta();
            orientation = Math.abs(dx) > Math.abs(dy) ? 'horizontal' : 'vertical';
            delta = Math.round((orientation === 'horizontal' ? dx : -dy) * 120);
        } else {
            orientation = [Clutter.ScrollDirection.LEFT, Clutter.ScrollDirection.RIGHT].includes(direction)
                ? 'horizontal' : 'vertical';
            delta = [Clutter.ScrollDirection.UP, Clutter.ScrollDirection.RIGHT].includes(direction) ? 120 : -120;
        }
        if (delta)
            item.call('Scroll', new GLib.Variant('(is)', [delta, orientation]))
                .catch(error => console.debug(`Andromeda tray scroll: ${error.message}`));
        return Clutter.EVENT_STOP;
    }

    _showTooltip(item, button) {
        this._hideTooltip();
        this._tooltipId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 500, () => {
            this._tooltipId = 0;
            if (!this._enabled || !this._panel.menu.isOpen || !button.hover)
                return GLib.SOURCE_REMOVE;
            this._tooltip.text = title(item);
            const [x, y] = button.get_transformed_position();
            const [w, h] = button.get_transformed_size();
            const [, width] = this._tooltip.get_preferred_width(-1);
            const scale = this._themeContext.scale_factor;
            this._tooltip.set_position(Math.max(0, Math.min(global.stage.width - width,
                x + (w - width) / 2)), y + h + 8 * scale);
            this._tooltip.show();
            return GLib.SOURCE_REMOVE;
        });
    }

    _hideTooltip() {
        if (this._tooltipId)
            GLib.Source.remove(this._tooltipId);
        this._tooltipId = 0;
        this._tooltip?.hide();
    }

    disable() {
        this._enabled = false;
        this._hideTooltip();
        this._themeContext.disconnectObject(this);
        St.Settings.get().disconnectObject(this);
        this._panel.menu.disconnectObject(this);
        this._panel.menu.close({animate: false});
        if (this._resetId)
            GLib.Source.remove(this._resetId);
        this._resetId = 0;
        this._watcher.destroy();
        this._watcher = null;
        this._showGrid(false);
        for (const key of this._items.keys())
            this._remove(key);
        this._icons.clear();
        this._tooltip.destroy();
        this._tooltip = null;
        this._chevron.remove_all_transitions();
        removeSoftShadow(this._panel.menu.box);
        this._panel.destroy();
        this._panel = null;
        this._visible = [];
    }
}
