import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

import {BoxPointer} from 'resource:///org/gnome/shell/ui/boxpointer.js';
import * as LoginManager from 'resource:///org/gnome/shell/misc/loginManager.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {PopupDummyMenu} from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {parseEdid, readConnectorEdid} from '../lib/oledDetect.js';
import {nextPixelShiftChange, pixelShiftOffset} from '../lib/pixelShiftSchedule.js';

const DISPLAY_CONFIG = 'org.gnome.Mutter.DisplayConfig';
const DISPLAY_CONFIG_PATH = '/org/gnome/Mutter/DisplayConfig';

export class PixelShiftFeature {
    constructor(extension) {
        this._extension = extension;
    }

    enable() {
        this._actors = new Set();
        this._cache = new Map();
        this._layout = null;
        this._oled = new Map();
        this._active = new Set();
        this._offset = [0, 0];
        this._panelPress = null;
        this._timer = 0;
        this._syncIdle = 0;
        this._detectIdle = 0;
        this._powerOn = false;
        this._sleeping = false;
        this._theme = St.ThemeContext.get_for_stage(global.stage);
        this._monitorManager = global.backend.get_monitor_manager();
        this._login = LoginManager.getLoginManager();
        this._theme.connectObject('notify::scale-factor', () => this._sync(), this);
        global.display.connectObject('in-fullscreen-changed', () => this._sync(), this);
        global.stage.connectObject('notify::mapped', () => this._queueSync(), this);
        Main.layoutManager.connectObject('monitors-changed', () => this.monitorLayoutChanged(), this);
        Main.screenShield?.connectObject('locked-changed', () => this._sync(), this);
        this._login.connectObject('prepare-for-sleep', (_manager, sleeping) => {
            this._sleeping = sleeping;
            this._sync();
        }, this);
        this._watchPower();
        this._queueDetection();
    }

    _watchPower() {
        // Mutter exposes the monitor objects, but PowerSaveMode is a D-Bus property.
        const cancellable = this._powerCancel = new Gio.Cancellable();
        Gio.DBusProxy.new_for_bus(Gio.BusType.SESSION, Gio.DBusProxyFlags.DO_NOT_AUTO_START,
            null, DISPLAY_CONFIG, DISPLAY_CONFIG_PATH, DISPLAY_CONFIG, cancellable, (_source, result) => {
                try {
                    const proxy = Gio.DBusProxy.new_for_bus_finish(result);
                    if (cancellable.is_cancelled())
                        return;
                    this._powerProxy = proxy;
                    proxy.connectObject('g-properties-changed', (_proxy, changed, invalidated) => {
                        const value = changed.lookup_value('PowerSaveMode', null);
                        if (value) {
                            this._powerRead?.cancel();
                            this._setPowerMode(value.unpack());
                        } else if (invalidated.includes('PowerSaveMode')) {
                            this._readPowerMode();
                        }
                    }, this);
                    // The GI signal supplies the reason for the change, rather than the mode.
                    this._monitorManager.connectObject('power-save-mode-changed', () => this._readPowerMode(), this);
                    this._setPowerMode(proxy.get_cached_property('PowerSaveMode')?.unpack());
                } catch {
                    if (!cancellable.is_cancelled())
                        this._setPowerMode(null);
                }
            });
    }

    _setPowerMode(mode) {
        const on = !(mode > 0); // -1 is unsupported; 1 through 3 are blanked.
        if (this._powerOn === on)
            return;
        this._powerOn = on;
        this._sync();
    }

    _readPowerMode() {
        this._powerRead?.cancel();
        const cancellable = this._powerRead = new Gio.Cancellable();
        this._powerProxy.call('org.freedesktop.DBus.Properties.Get',
            new GLib.Variant('(ss)', [DISPLAY_CONFIG, 'PowerSaveMode']),
            Gio.DBusCallFlags.NONE, -1, cancellable, (proxy, result) => {
                try {
                    const [value] = proxy.call_finish(result).unpack();
                    if (!cancellable.is_cancelled())
                        this._setPowerMode(value.recursiveUnpack());
                } catch {
                    // Keep the last mode if the property could not be read.
                } finally {
                    if (this._powerRead === cancellable)
                        this._powerRead = null;
                }
            });
    }

    monitorLayoutChanged() {
        // Shell creates a new monitor array before emitting monitors-changed.
        if (this._layout !== Main.layoutManager.monitors)
            this._queueDetection();
    }

    _queueDetection() {
        this._layout = Main.layoutManager.monitors;
        this._detectCancel?.cancel();
        this._oled.clear();
        this._active.clear();
        this._clearTimer();
        this.syncActors();
        if (this._detectIdle)
            return;
        this._detectIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._detectIdle = 0;
            const layout = this._layout;
            const cancellable = this._detectCancel = new Gio.Cancellable();
            this._detectOledMonitors(cancellable).then(oled => {
                if (!cancellable.is_cancelled() && layout === Main.layoutManager.monitors) {
                    this._oled = oled;
                    this._sync();
                }
            }).catch(error => {
                if (!cancellable.is_cancelled())
                    logError(error, 'Detecting OLED displays');
            }).finally(() => {
                if (this._detectCancel === cancellable)
                    this._detectCancel = null;
            });
            return GLib.SOURCE_REMOVE;
        });
    }

    async _detectOledMonitors(cancellable) {
        const logical = this._monitorManager.get_logical_monitors() ?? [];
        const detected = await Promise.all(logical.map(async monitor => {
            // Shell's layout uses the display's logical monitor numbers as indices.
            const index = monitor.get_number();
            const panels = monitor.get_monitors() ?? [];
            const connectors = panels.map(panel => panel.get_connector());
            const oled = await Promise.all(panels.map((panel, i) => this._detectPanel(panel, connectors[i], cancellable)));
            // Mirrored connectors share one render surface, including any LCD in the group.
            // The index distinguishes identically named connectors on different GPUs in this layout.
            return oled.length && oled.every(Boolean) ? [index, JSON.stringify([index, ...connectors.sort()])] : null;
        }));
        return new Map(detected.filter(Boolean));
    }

    async _detectPanel(panel, connector, cancellable) {
        const key = JSON.stringify([connector, panel.get_vendor(), panel.get_product(), panel.get_serial()]);
        if (this._cache.has(key))
            return this._cache.get(key);
        const bytes = await readConnectorEdid(connector, cancellable);
        if (!bytes || cancellable.is_cancelled())
            return false;
        const {oled} = parseEdid(bytes);
        this._cache.set(key, oled);
        return oled;
    }

    _now() {
        return GLib.get_real_time();
    }

    _clearTimer() {
        if (this._timer)
            GLib.source_remove(this._timer);
        this._timer = 0;
    }

    _queueSync() {
        // Leave the stage's map/unmap traversal before moving any of its children.
        this._clearTimer();
        if (this._syncIdle)
            return;
        this._syncIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._syncIdle = 0;
            this._sync();
            return GLib.SOURCE_REMOVE;
        });
    }

    _sync() {
        this._clearTimer();
        this._active.clear();
        const {monitors} = Main.layoutManager;
        if (this._layout === monitors && this._powerOn && !this._sleeping &&
            global.stage.mapped && !Main.screenShield?.locked) {
            for (const {index} of monitors) {
                const connectorKey = this._oled.get(index);
                if (connectorKey && !global.display.get_monitor_in_fullscreen(index))
                    this._active.add(connectorKey);
            }
        }

        const now = this._now();
        const scale = this._theme.scale_factor;
        this._offset = pixelShiftOffset(now).map(offset => Math.round(offset * scale));
        this.syncActors();
        if (this._active.size) {
            const delay = Math.ceil((nextPixelShiftChange(now) - now) / 1000);
            this._timer = GLib.timeout_add(GLib.PRIORITY_LOW, delay, () => {
                this._timer = 0;
                this._sync();
                return GLib.SOURCE_REMOVE;
            });
        }
    }

    syncActors() {
        const {panel} = Main;
        const {primaryIndex, primaryMonitor, monitors} = Main.layoutManager;
        const isActive = index => this._layout === monitors && this._active.has(this._oled.get(index));
        const desktop = this._extension._features.get('desktop');
        const taskbar = this._extension._features.get('taskbar');
        const actors = new Set();
        if (isActive(primaryIndex)) {
            const {_leftBox, _centerBox, _rightBox} = panel;
            for (const actor of [_leftBox, _centerBox, _rightBox, desktop?._layer, desktop?._pinnedLayer]) {
                if (actor)
                    actors.add(actor);
            }
        }
        for (const bar of taskbar?._bars ?? []) {
            if (isActive(bar.monitorIndex))
                actors.add(bar._content);
        }

        const changed = [];
        for (const actor of this._actors) {
            if (actors.has(actor))
                continue;
            this._setOffset(actor, 0, 0, changed);
            actor.disconnectObject(this);
        }
        for (const actor of actors) {
            if (!this._actors.has(actor))
                actor.connectObject('destroy', () => this._actors.delete(actor), this);
            this._setOffset(actor, ...this._offset, changed);
        }
        this._actors = actors;
        const [tx, ty] = this._offset;
        const panelShifted = !!primaryMonitor && (tx !== 0 || ty !== 0) &&
            actors.has(panel._leftBox) && actors.has(panel._rightBox);
        if (panelShifted !== !!this._panelPress) {
            const drag = panel.get_action('window-drag');
            if (panelShifted) {
                this._panelPress = this._onPanelPress.bind(this);
                panel.connectObject('button-press-event', this._panelPress, this);
                // The stock drag gesture can claim the press before the panel signal runs.
                drag?.connectObject('should-handle-sequence', (_drag, event) =>
                    !this._edgeTargetForPress(event), this);
            } else {
                panel.disconnectObject(this);
                drag?.disconnectObject(this);
                this._panelPress = null;
            }
        }
        if (!changed.length)
            return;
        taskbar?.queueIconGeometry();
        // BoxPointer positions itself from its source's transformed extents on allocation.
        // Reposition open menus too, since translation alone leaves allocations intact.
        for (const popup of Main.uiGroup.get_children()) {
            if (popup instanceof BoxPointer && popup.mapped && popup._sourceActor &&
                changed.some(actor => actor.contains(popup._sourceActor)))
                popup.queue_relayout();
        }
    }

    edgeTargetAt(x, y) {
        const {panel} = Main;
        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor || !this._panelPress)
            return null;

        const {x: left, y: top, width, height} = monitor;
        const right = left + width;
        const bottom = top + height;
        if (x < left || x >= right || y < top || y >= bottom)
            return null;

        const {translation_x: tx, translation_y: ty} = panel._leftBox;
        const uncovered = (ty > 0 && y < top + ty) || (tx > 0 && x < left + tx) || (tx < 0 && x >= right + tx);
        if (!uncovered)
            return null;

        const mappedX = Math.min(right - 1, Math.max(left, x + tx));
        const mappedY = Math.min(bottom - 1, Math.max(top, y + ty));
        const actor = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, mappedX, mappedY);
        const boxes = [panel._leftBox, panel._centerBox, panel._rightBox];
        if (!actor || !boxes.some(box => this._actors.has(box) && box.contains(actor)))
            return null;
        return {actor, x: mappedX, y: mappedY};
    }

    _edgeTargetForPress(event) {
        const {panel} = Main;
        if (event.type() !== Clutter.EventType.BUTTON_PRESS || event.get_button() !== Clutter.BUTTON_PRIMARY ||
            global.stage.get_event_actor(event) !== panel)
            return null;
        const target = this.edgeTargetAt(...event.get_coords());
        if (!target)
            return null;
        const menu = panel.menuManager._findMenuForSource(target.actor);
        if (!menu?.sourceActor?.reactive || !menu.sourceActor.mapped)
            return null;
        return {target, menu};
    }

    findInnerButton(actor, source) {
        for (; actor && actor !== source; actor = actor.get_parent()) {
            if (actor instanceof St.Button && actor.reactive && actor.visible)
                return actor;
        }
        return null;
    }

    _onPanelPress(_panel, event) {
        const press = this._edgeTargetForPress(event);
        if (!press)
            return Clutter.EVENT_PROPAGATE;

        const {target, menu} = press;
        const source = menu.sourceActor;
        if (source._andromedaPanelPress)
            return source._andromedaPanelPress(event, [target.x, target.y]);

        const button = this.findInnerButton(target.actor, source);
        if (button) {
            button.emit('clicked', Clutter.BUTTON_PRIMARY);
            return Clutter.EVENT_STOP;
        }

        if (menu instanceof PopupDummyMenu) {
            if (menu !== Main.panel.statusArea.activities?.menu)
                return source.emit('button-press-event', event);
            if (Main.overview.shouldToggleByCornerOrButton())
                Main.overview.toggle();
        } else {
            menu.toggle();
        }
        return Clutter.EVENT_STOP;
    }

    _setOffset(actor, x, y, changed) {
        if (actor.translation_x === x && actor.translation_y === y)
            return;
        actor.set({translation_x: x, translation_y: y});
        changed.push(actor);
    }

    disable() {
        this._clearTimer();
        if (this._syncIdle)
            GLib.source_remove(this._syncIdle);
        if (this._detectIdle)
            GLib.source_remove(this._detectIdle);
        this._syncIdle = this._detectIdle = 0;
        this._detectCancel?.cancel();
        this._powerCancel?.cancel();
        this._powerRead?.cancel();
        for (const object of [this._theme, global.display, global.stage, Main.layoutManager, Main.screenShield,
            this._login, this._monitorManager, this._powerProxy])
            object?.disconnectObject(this);
        this._active.clear();
        this.syncActors();
        this._cache.clear();
    }
}
