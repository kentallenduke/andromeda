import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {QuickSlider, SystemIndicator} from 'resource:///org/gnome/shell/ui/quickSettings.js';
import {Slider} from 'resource:///org/gnome/shell/ui/slider.js';

import {destroyFromStockParent, isDisposed, stableTree} from '../lib/a11y.js';
import {DdcBrightness, scaleBrightnesses, stepBrightnesses} from '../lib/ddcBrightness.js';
import {SliderFill, SliderOverlayLayout, SLIDER_THUMB_HEIGHT} from '../lib/slider.js';

// stock: misc/brightnessManager.js SCALE_VALUE_N_STEPS
const KEY_STEP = 1 / 20;
// Binding, stock BrightnessManager handler, step, and whether it changes only the current monitor.
const BRIGHTNESS_KEYS = [
    ['screen-brightness-up', '_screenBrightnessUp', KEY_STEP, false],
    ['screen-brightness-down', '_screenBrightnessDown', -KEY_STEP, false],
    ['screen-brightness-up-monitor', '_screenBrightnessUpCurrentMonitor', KEY_STEP, true],
    ['screen-brightness-down-monitor', '_screenBrightnessDownCurrentMonitor', -KEY_STEP, true],
];

function fraction(display) {
    return display.max > 0 ? display.value / display.max : 0;
}

export const DdcBrightnessItem = GObject.registerClass(
class DdcBrightnessItem extends QuickSlider {
    _init(backend) {
        super._init({
            iconName: 'display-brightness-symbolic',
            menuButtonAccessibleName: _('Open brightness menu'),
            visible: false,
        });

        const title = _('Brightness');
        this.slider.accessible_name = title;
        this.menu.setHeader('display-brightness-symbolic', title);
        this.menu.box.add_style_class_name('andromeda-ddc-menu');
        this._section = new PopupMenu.PopupMenuSection();
        this.menu.addMenuItem(this._section);
        stableTree(this);
        stableTree(this.menu.actor);

        this._backend = backend;
        this._rows = new Map();
        this._stockVisible = false;
        this._blockBrightnessAdjust = false;
        this.slider.connectObject('notify::value', () => this._adjustAll(), this);
        backend.connectObject('displays-changed', () => this._sync(), this);
        this._sync();
    }

    setStockVisible(visible) {
        if (this._stockVisible === visible)
            return;
        this._stockVisible = visible;
        this._sync();
    }

    _addSlider(display) {
        const label = new PopupMenu.PopupMenuItem(display.name, {reactive: false, can_focus: false});
        stableTree(label);
        this._section.addMenuItem(label);

        const slider = new Slider(0);
        slider.accessible_name = display.name;
        slider.set_style(`-barlevel-height: ${SLIDER_THUMB_HEIGHT}px;`);
        const fill = new SliderFill({style_class: 'chromeos-qs-slider-fill'});
        const thumb = new St.Widget({style_class: 'chromeos-qs-slider-thumb'});
        const rest = new St.Widget({style_class: 'chromeos-qs-slider-rest'});
        const overlay = new St.Widget({
            layout_manager: new SliderOverlayLayout({fill, thumb, rest}),
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        for (const child of [rest, fill, thumb, slider])
            overlay.add_child(child);
        const row = new PopupMenu.PopupBaseMenuItem({reactive: false, can_focus: false});
        row.add_child(overlay);
        stableTree(row);
        this._section.addMenuItem(row);
        slider.connectObject('notify::value', () => {
            fill.progress = slider.value;
            if (!this._blockBrightnessAdjust)
                this._backend.setBrightness(display, slider.value);
        }, row);
        this._rows.set(display, {slider, label: label.label});
    }

    _sync() {
        if (this._blockBrightnessAdjust)
            return;
        const displays = this._backend.displays;
        const available = displays.filter(display => display.available);
        this.menuEnabled = displays.length > 1;
        const visible = !this._stockVisible && available.length > 0;
        if ((!visible || !this.menuEnabled) && this.menu.isOpen)
            this.menu.close({animate: false});

        // Preserve focused rows and pointer grabs when only brightness values change.
        if (displays.length !== this._rows.size || displays.some(display => !this._rows.has(display))) {
            this._section.removeAll();
            this._rows.clear();
            for (const display of displays)
                this._addSlider(display);
        }
        this._blockBrightnessAdjust = true;
        for (const [display, {slider, label}] of this._rows) {
            if (label.text !== display.name) {
                label.text = display.name;
                slider.accessible_name = display.name;
            }
            slider.reactive = slider.can_focus = display.available;
            this._syncSlider(slider, fraction(display));
        }
        this._syncSlider(this.slider, Math.max(0, ...available.map(fraction)));
        this._blockBrightnessAdjust = false;
        this.visible = visible;
    }

    _syncSlider(slider, value) {
        // The conversion through VCP units can shift the value by a rounding bit.
        if (Math.abs(slider.value - value) > Number.EPSILON)
            slider.value = value;
    }

    _adjustAll() {
        if (this._blockBrightnessAdjust)
            return;
        const displays = this._backend.displays.filter(display => display.available);
        const targets = scaleBrightnesses(displays.map(fraction), this.slider.value);
        this._blockBrightnessAdjust = true;
        displays.forEach((display, i) => this._backend.setBrightness(display, targets[i]));
        this._blockBrightnessAdjust = false;
        this._sync();
    }
});

export class DdcBrightnessFeature {
    enable() {
        const quickSettings = Main.panel.statusArea.quickSettings;
        this._menu = quickSettings.menu;
        this._grid = this._menu._grid;
        this._manager = global.backend.get_monitor_manager();
        this._backend = new DdcBrightness({getMonitors: () => (this._manager.get_monitors() ?? []).map(monitor => ({
            connector: monitor.get_connector(),
            vendor: monitor.get_vendor(),
            product: monitor.get_product(),
            serial: monitor.get_serial(),
            displayName: monitor.get_display_name(),
        }))});
        // The headless probe can still see the host's I2C buses. Give it an empty fixture at startup.
        if (GLib.getenv('PROBE_OUT'))
            this._backend.setDisplaysForTest([]);

        this._indicator = new SystemIndicator();
        this._item = new DdcBrightnessItem(this._backend);
        this._indicator.quickSettingsItems.push(this._item);
        const syncStock = () => this._syncStockItem(quickSettings._brightness?.quickSettingsItems[0]);
        // Stock indicators can arrive after the Network and Bluetooth imports finish.
        this._grid.connectObject('child-added', syncStock, this);
        syncStock();
        quickSettings.addExternalIndicator(this._indicator, 2);

        this._menu.connectObject('open-state-changed', (_menu, open) => {
            if (!open)
                return;
            // A monitor can start answering long after sign-in. Skip the bus scan when stock has a backlight.
            if (Main.brightnessManager.globalScale)
                this._backend.refresh();
            else
                this._backend.rescan();
        }, this);
        this._manager.connectObject('monitors-changed', () => this._backend.monitorsChanged(), this);
        this._backend.start();

        for (const [name, stockHandler, step, currentOnly] of BRIGHTNESS_KEYS) {
            Main.wm.setCustomKeybindingHandler(name, Shell.ActionMode.ALL, () => {
                if (Main.brightnessManager.globalScale)
                    Main.brightnessManager[stockHandler]();
                else
                    this._stepBrightness(step, currentOnly);
            });
        }
        this._keysBound = true;
    }

    _stepBrightness(step, currentOnly) {
        const logicalMonitors = new Map(this._manager.get_logical_monitors().flatMap(logicalMonitor =>
            logicalMonitor.get_monitors().map(monitor => [monitor.get_connector(), logicalMonitor])));
        const current = global.backend.get_current_logical_monitor();
        // An unplugged monitor stays in the list until the hotplug detect finishes.
        const displays = this._backend.displays.filter(display => display.available &&
            logicalMonitors.has(display.connector) &&
            (!currentOnly || logicalMonitors.get(display.connector) === current));
        if (!displays.length) {
            this._backend.rescan();
            return;
        }
        const targets = stepBrightnesses(displays.map(fraction), step);
        const levels = {};
        displays.forEach((display, i) => {
            this._backend.setBrightness(display, targets[i]);
            levels[logicalMonitors.get(display.connector).get_number()] = {level: targets[i]};
        });
        Main.osdWindowManager.show(Gio.Icon.new_for_string('display-brightness-symbolic'), null, levels);
    }

    _syncStockItem(item) {
        if (item === this._stockItem)
            return;
        if (!isDisposed(this._stockItem))
            this._stockItem.disconnectObject(this);
        this._stockItem = item;
        if (isDisposed(item) || isDisposed(this._item))
            return;
        const sync = () => {
            if (!isDisposed(this._item))
                this._item.setStockVisible(item.visible);
        };
        item.connectObject('notify::visible', sync, this);
        sync();
    }

    disable() {
        // Mutter frees the stock JS handlers when they are replaced, so bind them again instead of clearing ours.
        if (this._keysBound) {
            for (const [name, stockHandler] of BRIGHTNESS_KEYS) {
                Main.wm.setCustomKeybindingHandler(name, Shell.ActionMode.ALL,
                    () => Main.brightnessManager[stockHandler]());
            }
        }
        this._keysBound = false;
        for (const object of [this._menu, this._grid, this._manager, this._stockItem]) {
            if (!isDisposed(object))
                object.disconnectObject(this);
        }
        this._backend?.destroy();
        if (!isDisposed(this._item?.menu?.actor))
            this._item.menu.destroy();
        destroyFromStockParent(this._item);
        if (this._indicator)
            this._indicator.quickSettingsItems.length = 0;
        destroyFromStockParent(this._indicator);
        this._menu = this._grid = this._manager = this._stockItem = null;
        this._item = this._indicator = this._backend = null;
    }
}
