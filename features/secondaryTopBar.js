import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {SortGroup} from 'resource:///org/gnome/shell/ui/ctrlAltTab.js';
import {InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';

import {isDisposed, stable} from '../lib/a11y.js';
import {barSizeFor, effectiveBarSetting} from '../lib/barSize.js';
import {createClockView, fullDateText} from '../lib/clockFormat.js';
import {PopupAnchor, resetPopupAnchor} from '../lib/popupAnchor.js';
import {StatusMirror} from '../lib/statusMirror.js';
import {roundTopBarHeight} from '../lib/topBarHeight.js';
import {addTopBarTooltip, quickSettingsTooltipText, removeTopBarTooltip} from '../lib/topBarTooltips.js';
import {clearSecondaryBars, secondaryMonitors, setSecondaryBar} from '../lib/topBars.js';

const StatusPill = GObject.registerClass(
class StatusPill extends St.Button {
    _init(child) {
        super._init({
            style_class: 'panel-button andromeda-secondary-status',
            accessible_name: 'System status',
            accessible_role: Atk.Role.MENU,
            can_focus: true,
            reactive: true,
            track_hover: true,
            child,
        });
    }
});

const SecondaryBarSurface = GObject.registerClass(
class SecondaryBarSurface extends St.BoxLayout {
    vfunc_pick(context) {
        for (const child of this.get_children())
            child.pick(context);

        // Log the gaps in surface coordinates so they follow the fullscreen
        // slide and reach outside the buttons' paint volumes.
        const {clockButton, statusPill, leftBox} = this.get_parent();
        const rtl = this.get_text_direction() === Clutter.TextDirection.RTL;
        const width = this.allocation.get_width();
        const height = this.allocation.get_height();
        for (const [button, offset, left] of [
            [clockButton, leftBox.allocation.x1, !rtl], [statusPill, 0, rtl],
        ]) {
            if (!button.mapped || !button.has_allocation() || !button.should_pick(context))
                continue;
            const edge = Math.round(offset + button.allocation[left ? 'x1' : 'x2']);
            if (edge <= 0 || edge >= width || !Number.isFinite(edge))
                continue;
            button.pick_box(context, new Clutter.ActorBox({
                x1: left ? 0 : edge, x2: left ? edge : width, y1: 0, y2: height,
            }));
        }
    }
});

const SecondaryBar = GObject.registerClass(
class SecondaryBar extends St.Widget {
    _init(monitor, clockView, indicators, size, height) {
        this._restingRect = {x: Math.round(monitor.x), y: Math.round(monitor.y),
            width: Math.round(monitor.width), height};
        super._init({
            style_class: size === 'compact' ? 'andromeda-secondary-bar andromeda-compact' : 'andromeda-secondary-bar',
            layout_manager: new Clutter.BinLayout(),
            x: this._restingRect.x,
            y: this._restingRect.y,
            width: this._restingRect.width,
        });
        // Children are disposed with the bar; drop the references so nothing calls into them.
        this.connect('destroy', () => {
            this.clockButton = this.statusPill = this.leftBox = this.surface = null;
        });
        stable(this);
        // Move this surface for the fullscreen slide; the strut stays in place.
        this.surface = stable(new SecondaryBarSurface({
            style_class: 'andromeda-secondary-bar-surface',
            // BinLayout ignores x_align and centers a child at natural size unless it expands.
            x_expand: true,
            y_expand: true,
        }));
        this.leftBox = stable(new St.BoxLayout({x_expand: true}));
        this.surface.add_child(this.leftBox);
        this.clockButton = new St.Button({
            style_class: 'panel-button clock-display',
            accessible_name: 'Date and time',
            accessible_role: Atk.Role.MENU,
            can_focus: true,
            reactive: true,
            track_hover: true,
            child: stable(clockView.box),
        });
        // St.Button centers its child at natural height. The pill paints inside the clock's
        // margins, so it fills the bar as in the panel's clock.
        clockView.box.y_expand = true;
        this.leftBox.add_child(this.clockButton);
        this.statusPill = new StatusPill(new StatusMirror(indicators).actor);
        this.surface.add_child(this.statusPill);
        this.add_child(this.surface);
    }

    // Shell reads these bounds to find the monitor and strut even while the bar is hidden.
    // Don't measure the bar here: that clears its size request flags outside layout.
    get_transformed_position() {
        if (!this.has_allocation())
            return [this._restingRect.x, this._restingRect.y];
        return super.get_transformed_position();
    }

    get_transformed_size() {
        if (!this.has_allocation())
            return [this._restingRect.width, this._restingRect.height];
        return super.get_transformed_size();
    }

    vfunc_get_preferred_height(forWidth) {
        const [minimum, natural] = super.vfunc_get_preferred_height(forWidth);
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        return [roundTopBarHeight(minimum, scale), roundTopBarHeight(natural, scale)];
    }
});

export class SecondaryTopBarFeature {
    constructor(extension, settings) {
        this._extension = extension;
        this._settings = settings;
        this._bars = new Map();
        this._barHeights = new Map();
        this._calendarAnchor = new PopupAnchor();
        this._quickSettingsAnchor = new PopupAnchor();
        this._rebuildLater = 0;
        this._closeLater = 0;
    }

    enable() {
        this._dateMenu = Main.panel.statusArea.dateMenu;
        this._quickSettings = Main.panel.statusArea.quickSettings;
        const feature = this;
        const injections = this._injections = new InjectionManager();
        // Shell's bound shortcut callbacks look up Panel._toggleMenu on each use.
        injections.overrideMethod(Main.panel, '_toggleMenu', original => function (button) {
            if (feature._injections === injections && button?.mapped && button.reactive)
                resetPopupAnchor(button.menu);
            return original.call(this, button);
        });
        Main.layoutManager.connectObject('monitors-changed', () => this._queueRebuild(), this);
        const syncBarSizes = () => this._syncBarSizes();
        St.ThemeContext.get_for_stage(global.stage).connectObject('notify::scale-factor', syncBarSizes, this);
        this._settings.connectObject('changed::bar-size', syncBarSizes,
            'changed::pressed-pill-enabled', () => this._syncPressedPill(), this);
        this._eventFilter = Clutter.Event.add_filter(null, event => this._switchPopupAnchor(event));
        this._rebuild();
    }

    _syncBarSizes() {
        const setting = effectiveBarSetting(this._settings, Main.sessionMode.currentMode);
        for (const [monitor, bar] of this._bars) {
            if ((barSizeFor(setting, monitor) === 'compact') !== bar.has_style_class_name('andromeda-compact')) {
                this._queueRebuild();
                break;
            }
        }
    }

    _queueRebuild() {
        // LayoutManager replaces the monitor objects before emitting monitors-changed.
        clearSecondaryBars();
        if (this._rebuildLater)
            return;
        this._rebuildLater = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._rebuildLater = 0;
            this._rebuild();
            return GLib.SOURCE_REMOVE;
        });
    }

    _rebuild() {
        const hadBars = this._bars.size > 0;
        this._destroyBars();
        const setting = effectiveBarSetting(this._settings, Main.sessionMode.currentMode);
        for (const monitor of secondaryMonitors()) {
            const size = barSizeFor(setting, monitor);
            const bar = new SecondaryBar(monitor, createClockView(this._settings, this._dateMenu),
                this._quickSettings._indicators, size, this._barHeights.get(size) ?? Main.layoutManager.panelBox.height);
            this._bars.set(monitor, bar);
            this._connectButton(bar.clockButton, this._dateMenu, this._calendarAnchor, monitor);
            this._connectButton(bar.statusPill, this._quickSettings, this._quickSettingsAnchor, monitor);
            addTopBarTooltip(bar.clockButton, fullDateText, {wrap: true});
            addTopBarTooltip(bar.statusPill, () => quickSettingsTooltipText(this._extension));
            bar.connectObject('notify::height', () => {
                if (bar.has_allocation()) {
                    bar._restingRect.height = bar.height;
                    this._barHeights.set(size, bar.height);
                }
                this._geometryChanged();
            },
                'notify::visible', () => this._extension._features.get('taskbar')?.queuePanelInset(), this);
            const layout = Main.layoutManager;
            layout.addChrome(bar, {affectsStruts: true, trackFullscreen: true});
            // Match panelBox's layer, below the side taskbars and menu actors.
            layout.uiGroup.set_child_above_sibling(bar, layout.panelBox);
            setSecondaryBar(monitor, bar);
            Main.ctrlAltTabManager.addGroup(bar, `Top Bar (${monitor.index + 1})`,
                'shell-focus-top-bar-symbolic', {sortGroup: SortGroup.TOP});
        }
        if (!hadBars && !this._bars.size)
            return;
        this._extension._features.get('app-drawer')?.syncStacking();
        this._syncPressedPill();
        const taskbar = this._extension._features.get('taskbar');
        this.syncTaskbarInsets(taskbar?._bars.filter(bar => bar._side) ?? []);
        this._geometryChanged();
    }

    _connectButton(button, menuButton, popup, monitor) {
        button.connectObject('clicked', () => {
            if (button.mapped && Main.layoutManager.monitors[monitor.index] === monitor)
                popup.openOn(menuButton, button, monitor.index);
        }, 'notify::mapped', () => {
            if (!button.mapped && popup.anchor === button)
                this._queueClose();
        }, this);
    }

    _syncPressedPill() {
        const pressed = this._settings.get_boolean('pressed-pill-enabled');
        for (const bar of this._bars.values()) {
            if (pressed)
                bar.surface.add_style_class_name('chromeos-pressed-pill');
            else
                bar.surface.remove_style_class_name('chromeos-pressed-pill');
        }
    }

    syncTaskbarInsets(sideBars) {
        if (!this._bars.size)
            return;
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        for (const [monitor, bar] of this._bars) {
            const sideBar = sideBars.find(item => item.monitorIndex === monitor.index);
            // Match the surface CSS: the status pill's side border completes the visual inset.
            const statusEdge = bar.surface.get_text_direction() === Clutter.TextDirection.RTL ? 'left' : 'right';
            const compact = bar.has_style_class_name('andromeda-compact');
            const visualInset = 24;
            const border = sideBar?._edgeName === statusEdge ? (compact ? 4 : 6) : 0;
            const inset = visualInset - border;
            const style = sideBar ? `padding-${sideBar._edgeName}: ${sideBar._restingRect.width / scale + inset}px;` : null;
            if (bar.surface.get_style() === style)
                continue;
            bar.surface.set_style(style);
            this._extension._features.get('status-bar')?.refreshBars(false);
        }
    }

    _geometryChanged() {
        this._extension._features.get('taskbar')?.queuePanelInset();
        this._extension._features.get('status-bar')?.refreshBars();
    }

    _switchPopupAnchor(event) {
        const activeMenu = Main.panel.menuManager.activeMenu;
        if (!activeMenu?.isOpen)
            return Clutter.EVENT_PROPAGATE;
        const grab = global.stage.get_grab_actor();
        const grabSource = grab?._delegate?.sourceActor;
        if (grab !== activeMenu.actor && (!grabSource || !activeMenu.actor.contains(grabSource)))
            return Clutter.EVENT_PROPAGATE;
        const press = event.type() === Clutter.EventType.TOUCH_BEGIN ||
            event.type() === Clutter.EventType.BUTTON_PRESS && event.get_button() === Clutter.BUTTON_PRIMARY;
        if (!press)
            return Clutter.EVENT_PROPAGATE;
        const hit = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, ...event.get_coords());
        if (!hit)
            return Clutter.EVENT_PROPAGATE;
        for (const [menuButton, popup, key] of [
            [this._dateMenu, this._calendarAnchor, 'clockButton'],
            [this._quickSettings, this._quickSettingsAnchor, 'statusPill'],
        ]) {
            if (popup.anchor && menuButton.mapped && menuButton.reactive && menuButton.contains(hit)) {
                popup.reset();
                menuButton.menu.open({triggerEvent: event});
                return Clutter.EVENT_STOP;
            }
            for (const [monitor, bar] of this._bars) {
                const button = bar[key];
                if (button.mapped && button.contains(hit) && Main.layoutManager.monitors[monitor.index] === monitor) {
                    popup.openOn(menuButton, button, monitor.index);
                    return Clutter.EVENT_STOP;
                }
            }
        }
        return Clutter.EVENT_PROPAGATE;
    }

    _queueClose() {
        if (this._closeLater)
            return;
        this._closeLater = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._closeLater = 0;
            for (const popup of [this._calendarAnchor, this._quickSettingsAnchor]) {
                if (popup.anchor && (isDisposed(popup.anchor) || !popup.anchor.mapped))
                    popup.reset();
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    _destroyBars() {
        if (this._closeLater)
            global.compositor.get_laters().remove(this._closeLater);
        this._closeLater = 0;
        clearSecondaryBars();
        const bars = [...this._bars.values()];
        this._bars.clear();
        this._calendarAnchor.reset();
        this._quickSettingsAnchor.reset();
        for (const bar of bars) {
            if (isDisposed(bar))
                continue;
            removeTopBarTooltip(bar.clockButton);
            removeTopBarTooltip(bar.statusPill);
            bar.clockButton.disconnectObject(this);
            bar.statusPill.disconnectObject(this);
            bar.disconnectObject(this);
            Main.layoutManager.untrackChrome(bar);
            if (bar.get_stage()) {
                bar.hide();
                // uiGroup uses shallow relayouts. Mutter only drops one queued entry on
                // detach, so drain pending layout while the bar still belongs to the stage.
                bar.queue_relayout();
                bar.get_allocation_box();
            }
            // Destroy releases the focus group and any fullscreen slide while still parented.
            bar.destroy();
        }
    }

    disable() {
        this._injections?.clear();
        this._injections = null;
        Main.layoutManager.disconnectObject(this);
        this._settings.disconnectObject(this);
        St.ThemeContext.get_for_stage(global.stage).disconnectObject(this);
        if (this._eventFilter)
            Clutter.Event.remove_filter(this._eventFilter);
        this._eventFilter = null;
        if (this._rebuildLater)
            global.compositor.get_laters().remove(this._rebuildLater);
        this._rebuildLater = 0;
        const hadBars = this._bars.size > 0;
        this._destroyBars();
        if (hadBars)
            this._geometryChanged();
        this._dateMenu = null;
        this._quickSettings = null;
    }
}
