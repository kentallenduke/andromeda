import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Graphene from 'gi://Graphene';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';
import {PopupAnimation} from 'resource:///org/gnome/shell/ui/boxpointer.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {DeskSheet} from './deskSwitcher.js';
import {isDisposed} from '../lib/a11y.js';
import {DeskSwipeFollower} from '../lib/deskSwipe.js';
import {effectiveDeskSwitcherPlacement} from '../lib/desksSettings.js';
import {PopupAnchor} from '../lib/popupAnchor.js';
import {cancelAnchoredPopupMotion, closeAnchoredPopup, openAnchoredPopup} from '../lib/popupMotion.js';
import {getShadeReveal} from '../lib/shadeReveal.js';
import {addSoftShadow} from '../lib/softShadow.js';
import {taskbarEdge} from '../lib/taskbarGeometry.js';
import {secondaryMonitors, topBarActor} from '../lib/topBars.js';

const unit = () => St.ThemeContext.get_for_stage(global.stage).scale_factor;
const TASKBAR_MENU_GAP = 8;

// Bounds come from our own allocate, never a synchronous allocation query during input.
function hitTarget(x, bounds) {
    return bounds.find(({start, end}) => x >= start && x < end)?.delta ?? 0;
}

function stageBounds(actor) {
    // Relative transforms use the stored allocation even while layout is pending.
    const {x1, y1, x2, y2} = actor.allocation;
    const width = x2 - x1;
    const project = (x, y) => actor.apply_relative_transform_to_point(global.stage, new Graphene.Point3D({x, y, z: 0}));
    const {x: left, y: top} = project(0, 0);
    const {x: right, y: bottom} = project(width, y2 - y1);
    return {left, top, right, bottom, width};
}

function taskbarPillCenter(actor, edge) {
    const {x1, y1, x2, y2} = actor.allocation;
    const x = (x2 - x1) / 2;
    const y = (y2 - y1) / 2;
    if (!Number.isFinite(x) || !Number.isFinite(y))
        return NaN;
    const center = actor.apply_relative_transform_to_point(global.stage, new Graphene.Point3D({x, y, z: 0}));
    return edge === 'bottom' ? center.x : center.y;
}

const DeskLabelButton = GObject.registerClass(
class DeskLabelButton extends PanelMenu.Button {
    _init(...args) {
        super._init(...args);
        this._tooltipName = null;
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        const child = this.get_first_child();
        if (!child)
            return;
        const inner = this.get_theme_node().get_content_box(new Clutter.ActorBox({
            x1: 0, y1: 0, x2: box.get_width(), y2: box.get_height(),
        }));
        // Fill the highlight area and use the transparent borders if the name needs more room.
        const height = Math.min(Math.floor(box.get_height()),
            Math.max(inner.get_height(), Math.ceil(child.get_preferred_height(-1)[1])));
        inner.y1 = Math.round((box.get_height() - height) / 2);
        inner.y2 = inner.y1 + height;
        child.allocate(inner);
    }
});

const LabelContent = GObject.registerClass(
class LabelContent extends St.Widget {
    _init() {
        super._init({style_class: 'andromeda-desk-label-content'});
        this.add_accessible_state(Atk.StateType.HORIZONTAL);
        this.bounds = [];
        this.label = new St.Label({style_class: 'andromeda-desk-label-name', clip_to_allocation: true});
        this.label.add_accessible_state(Atk.StateType.HORIZONTAL);
        this.label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        this.label.clutter_text.single_line_mode = true;
        this.label.clutter_text.y_align = Clutter.ActorAlign.CENTER;
        const arrow = (side, icon) => {
            const bin = new St.Bin({style_class: `andromeda-desk-label-arrow andromeda-desk-label-${side}`,
                visible: false, child: new St.Icon({style_class: 'andromeda-desk-label-chevron', icon_name: icon})});
            bin.add_accessible_state(Atk.StateType.HORIZONTAL);
            return bin;
        };
        this.previousArrow = arrow('previous', 'pan-start-symbolic');
        this.nextArrow = arrow('next', 'pan-end-symbolic');
        this.add_child(this.label);
        this.add_child(this.previousArrow);
        this.add_child(this.nextArrow);
    }

    _sizes() {
        const arrows = [this.previousArrow, this.nextArrow].filter(arrow => arrow.visible);
        const node = this.get_theme_node();
        const nameGap = node.get_length('-name-spacing');
        const gap = node.get_length('spacing');
        const arrowWidth = this.nextArrow.get_preferred_width(-1)[1];
        const arrowsWidth = arrows.length ? nameGap + arrows.length * arrowWidth + (arrows.length - 1) * gap : 0;
        return {arrows, nameGap, gap, arrowWidth, arrowsWidth};
    }

    vfunc_get_preferred_width() {
        const [, width] = this.label.get_preferred_width(-1);
        const total = Math.ceil(width + this._sizes().arrowsWidth);
        return this.get_theme_node().adjust_preferred_width(total, total);
    }

    vfunc_get_preferred_height() {
        const height = Math.max(this.label.get_preferred_height(-1)[1],
            this.nextArrow.get_preferred_height(-1)[1]);
        return this.get_theme_node().adjust_preferred_height(height, height);
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        const inner = this.get_theme_node().get_content_box(new Clutter.ActorBox({
            x1: 0, y1: 0, x2: box.get_width(), y2: box.get_height(),
        }));
        const width = inner.get_width();
        const height = Math.floor(inner.get_height());
        const rtl = this.get_text_direction() === Clutter.TextDirection.RTL;
        const {arrows, nameGap, gap, arrowWidth, arrowsWidth} = this._sizes();
        const allocate = (actor, start, end) => {
            const childHeight = Math.min(height, Math.ceil(actor.get_preferred_height(-1)[1]));
            const top = Math.round((inner.y1 + inner.y2 - childHeight) / 2);
            actor.allocate(new Clutter.ActorBox({x1: Math.round(inner.x1 + (rtl ? width - end : start)), y1: top,
                x2: Math.round(inner.x1 + (rtl ? width - start : end)), y2: Math.round(top + childHeight)}));
        };
        const nameWidth = Math.max(0, width - arrowsWidth);
        allocate(this.label, 0, nameWidth);
        this.bounds = arrows.map((arrow, i) => {
            const x = nameWidth + nameGap + i * (arrowWidth + gap);
            allocate(arrow, x, x + arrowWidth);
            const start = x - (i === 0 ? nameGap : gap) / 2;
            const end = x + arrowWidth + (i === arrows.length - 1 ? 0 : gap / 2);
            return {start: inner.x1 + (rtl ? width - end : start), end: inner.x1 + (rtl ? width - start : end),
                delta: arrow === this.previousArrow ? -1 : 1};
        });
    }
});

export class DeskLabelFeature {
    constructor(extension, settings) {
        this._extension = extension;
        this._settings = settings;
        this._menuOpenCallbacks = new Set();
    }

    enable() {
        this._enabled = true;
        this._scrollGestures = new Map();
        this._seat = global.stage.context.get_backend().get_default_seat();
        this._seat.connectObject('device-removed', (_seat, device) => this._scrollGestures.delete(device), this);
        this._pointed = null;
        this._desks = this._extension._features.get('desks');
        this._secondaryLabels = new Map();
        this._taskbarAnchor = new PopupAnchor();
        this._mutterSettings = new Gio.Settings({schema_id: 'org.gnome.mutter'});
        this._mutterSettings.connectObject('changed::workspaces-only-on-primary', () => this.syncSecondaryLabels(), this);
        this._activities = Main.panel.statusArea.activities.container;
        this._activitiesVisible = this._activities.visible;
        this._index = this._activities.get_parent().get_children().indexOf(this._activities);
        this._panel = new DeskLabelButton(0.0, 'Desk');
        this._panel.container.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._panel.name = 'andromeda-desk-label';
        this._panel.add_style_class_name('andromeda-desk-label');
        this._panel.accessible_role = Atk.Role.MENU;
        // Stock's recognize-on-press gesture would toggle even on an arrow.
        this._panel._clickGesture.set_enabled(false);
        this._panel._andromedaPanelPress = (event, coords) => this._event(event, this._panel, coords);
        this._panel.menu._keyController.set_enabled(false);
        this._panel._keyController.set_enabled(false);
        this._content = new LabelContent();
        this._panel.add_child(this._content);
        this._panel.connectObject('event', (_actor, event) => this._event(event),
            'notify::hover', () => this._syncPointer(), this);
        for (const actor of [this._panel.container, this._content, this._content.label])
            actor.connectObject('notify::allocation', () => this._queuePointerUpdate(), this);
        const menu = this._panel.menu;
        this._installTaskbarPopup(menu._boxPointer);
        menu.setSourceAlignment(this._rtl() ? 1 : 0);
        menu.actor.add_style_class_name('andromeda-desk-label-popup');
        menu.box.add_style_class_name('andromeda-desk-label-menu');
        menu.box.add_style_class_name('andromeda-desk-label-menu-editable');
        addSoftShadow(menu.box, {radius: 28});
        // PopupMenu refuses to open an empty menu. Only this empty host survives
        // a close; all cards, clones and sheet subscriptions are made on open.
        this._row = new PopupMenu.PopupBaseMenuItem({reactive: false, can_focus: false,
            style_class: 'andromeda-desk-label-row'});
        this._row.add_accessible_state(Atk.StateType.HORIZONTAL);
        menu.addMenuItem(this._row);
        // Install before PopupMenuManager's CAPTURE controller, which consumes
        // Escape. Returning focus is part of this chip's keyboard contract.
        this._menuKeys = new Clutter.KeyController();
        this._menuKeys.connectObject('key-press', controller => {
            const [, pressed, latched] = controller.get_state();
            return this._menuKey(controller.get_key()[1], pressed | latched);
        }, this);
        menu.actor.add_action_full('andromeda-desk-label-keys', Clutter.EventPhase.CAPTURE, this._menuKeys);
        menu.connectObject('open-state-changed', (_menu, open) => {
            this._menuChanged(open);
            for (const callback of this._menuOpenCallbacks) {
                try {
                    callback(open);
                } catch (error) {
                    logError(error);
                }
            }
        }, 'menu-closed', () => this._destroyClosingSheet(), this);
        this._tooltip = new St.Label({style_class: 'andromeda-tray-tooltip', visible: false});
        this._tooltip.add_accessible_state(Atk.StateType.HORIZONTAL);
        Main.layoutManager.addTopChrome(this._tooltip);
        this._names = new Gio.Settings({schema_id: 'org.gnome.desktop.wm.preferences'});
        this._names.connectObject('changed::workspace-names', () => this._queueUpdate(), this);
        this._deskSwipe = new DeskSwipeFollower(() => this._queueUpdate());
        this._deskSwipe.enable();
        global.workspace_manager.connectObject(
            'active-workspace-changed', () => this._queueUpdate(),
            'workspace-added', () => this._queueUpdate(),
            'workspace-removed', () => this._queueUpdate(),
            'workspaces-reordered', () => this._queueUpdate(),
            'notify::n-workspaces', () => this._queueUpdate(), this);
        // Run after panel/clock placement. Reuse the one coalescing idle so no
        // stock actor is moved inside map/unmap or a popup's close stack.
        Main.sessionMode.connectObject('updated', () => this._queueUpdate(), this);
        this._settings.connectObject('changed::clock-left-enabled', () => this._queueUpdate(),
            'changed::desk-switcher-placement', () => this._queueUpdate(),
            'changed::desk-label-enabled', () => this._queueUpdate(),
            'changed::taskbar-enabled', () => this._queueUpdate(), this);
        Main.layoutManager.connectObject('monitors-changed', () => this._queueUpdate(), this);
        this._themeContext = St.ThemeContext.get_for_stage(global.stage);
        this._themeContext.connectObject('changed', () => this._queueUpdate(),
            'notify::scale-factor', () => this._queueUpdate(), this);
        Main.panel.addToStatusArea('andromeda-desk-label', this._panel, this._index, 'left');
        this._update();
    }

    get menuOpen() {
        return this._panel?.menu.isOpen === true;
    }

    get taskbarAnchored() {
        return Boolean(this._taskbarAnchor?.anchor);
    }

    onMenuOpenChanged(callback) {
        this._menuOpenCallbacks.add(callback);
        return () => this._menuOpenCallbacks.delete(callback);
    }

    _installTaskbarPopup(pointer) {
        const injections = this._menuInjections = new InjectionManager();
        const taskbar = () => this._menuInjections === injections && this.taskbarAnchored;
        const {x, y} = pointer.pivot_point;
        const reset = () => {
            pointer.opacity = 255;
            pointer.set_scale(1, 1);
            pointer.set_pivot_point(x, y);
        };
        const edge = () => this._taskbarPlacement.edge;
        // Keep PopupMenu's grab, focus and state signals. Only replace the
        // BoxPointer's placement and motion while the pill owns the menu.
        injections.overrideMethod(pointer, '_reposition', original => box => {
            if (taskbar())
                this._positionTaskbarPopup(box);
            else
                original.call(pointer, box);
        });
        injections.overrideMethod(pointer, '_updateFlip', original => box => {
            if (!taskbar())
                original.call(pointer, box);
        });
        injections.overrideMethod(pointer, 'open', original => (animation, onComplete) => {
            // The anchor can be restored by open-state-changed before stock opens the pointer.
            const cancelled = this._menuInjections === injections && cancelAnchoredPopupMotion(pointer);
            if (!taskbar()) {
                if (cancelled)
                    reset();
                return original.call(pointer, animation, onComplete);
            }
            pointer.remove_all_transitions();
            reset();
            original.call(pointer, PopupAnimation.NONE);
            if (animation === PopupAnimation.NONE) {
                onComplete?.();
            } else {
                openAnchoredPopup(pointer, edge(), () => {
                    reset();
                    onComplete?.();
                }, () => !this._focusOnOpen && pointer.has_allocation() &&
                    this._sheet._scrollArrows.every(({button}) => button.has_allocation()));
            }
        });
        injections.overrideMethod(pointer, 'close', original => (animation, onComplete) => {
            if (!taskbar())
                return original.call(pointer, animation, onComplete);
            const finish = () => {
                reset();
                onComplete?.();
            };
            if (animation === PopupAnimation.NONE)
                return original.call(pointer, animation, finish);
            // Match BoxPointer's input gating while PopupMenu releases its grab.
            pointer._muteInput.enabled = true;
            pointer._muteKeys.enabled = true;
            closeAnchoredPopup(pointer, edge(), finish, true);
        });
    }

    _positionTaskbarPopup(box) {
        const {rect, monitor, edge, center} = this._taskbarPlacement;
        const area = Main.layoutManager.getWorkAreaForMonitor(monitor.index);
        const gap = TASKBAR_MENU_GAP * unit();
        const [width, height] = box.get_size();
        // The pointer is in uiGroup. Use its actual allocated size to keep the
        // facing edge fixed as the cards change size, including while it fades.
        const x = edge === 'bottom'
            ? Math.max(area.x, Math.min(center - width / 2, area.x + area.width - width))
            : edge === 'left' ? rect.x + rect.width + gap : rect.x - gap - width;
        const y = edge === 'bottom' ? rect.y - gap - height
            : Math.max(area.y, Math.min(center - height / 2, area.y + area.height - height));
        box.set_origin(Math.round(x), Math.round(y));
    }

    _queueTaskbarPopupPosition() {
        if (this._taskbarPositionIdle || !this._enabled)
            return;
        this._taskbarPositionIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            this._taskbarPositionIdle = 0;
            const anchor = this._taskbarAnchor?.anchor;
            if (this.menuOpen && !isDisposed(anchor) && anchor.mapped) {
                const placement = this._taskbarPlacement;
                const center = taskbarPillCenter(anchor, placement.edge);
                if (Number.isFinite(center) && center !== placement.center) {
                    placement.center = center;
                    this._panel.menu._boxPointer.queue_relayout();
                }
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    _menuSourceAnchor(panel, placement) {
        if (placement) {
            const {edge, rect} = placement;
            const center = taskbarPillCenter(panel, edge);
            return edge === 'bottom' ? [center, rect.y] : [edge === 'left' ? rect.x + rect.width : rect.x, center];
        }
        // Match BoxPointer's pointing axis and the source edge it opens from.
        const pointer = this._panel.menu._boxPointer;
        const box = panel.get_theme_node().get_content_box(panel.allocation);
        const extents = panel.get_transformed_extents();
        const {x, y} = extents.get_top_left();
        return [x + box.x1 + box.get_width() * pointer._sourceAlignment,
            pointer._arrowSide === St.Side.BOTTOM ? y : extents.get_bottom_right().y];
    }

    getTopBarLabelRect(monitorIndex) {
        if (!this._enabled || this._placement !== 'top-bar')
            return null;
        const content = monitorIndex === Main.layoutManager.primaryIndex ? this._content :
            [...this._secondaryLabels.values()].find(({monitor}) => monitor.index === monitorIndex)?.content;
        const label = content?.label;
        if (!label?.mapped || !label.has_allocation())
            return null;
        const [x, y] = label.get_transformed_position();
        const [width, height] = label.get_transformed_size();
        return {x, y, width, height};
    }

    openForTips() {
        if (!this._enabled)
            return false;
        if (this._placement === 'top-bar') {
            if (!this.menuOpen && this._panel.mapped)
                this._panel.menu.open();
            return this.menuOpen;
        }
        if (this._placement === 'taskbar') {
            if (this.menuOpen)
                return true;
            const monitor = global.display.get_current_monitor();
            const bar = this._extension._features.get('taskbar')?.getBarActor(monitor);
            return bar?.deskPill?.openForTips() ?? false;
        }
        return false;
    }

    openMenuFrom(anchorActor, monitorIndex) {
        if (!this._enabled || this._placement !== 'taskbar')
            return;
        if (this.menuOpen) {
            this._panel.menu.close();
            return;
        }
        const monitor = Main.layoutManager.monitors[monitorIndex];
        const rect = this._extension._features.get('taskbar')?.getBarRect(monitorIndex);
        if (!monitor || !rect || !anchorActor.mapped)
            return;
        const edge = taskbarEdge(this._settings);
        // Only the along-bar coordinate comes from the pill. Autohide moves
        // the bar across that axis, away from its resting allocation.
        const center = taskbarPillCenter(anchorActor, edge);
        if (!Number.isFinite(center))
            return;
        getShadeReveal(this._panel.menu)?.destroy();
        this._taskbarPlacement = {rect, monitor, edge, center};
        // Escape gives focus back to the pill only when the menu was opened from the keyboard.
        this._taskbarKeyOpened = anchorActor.has_key_focus?.() ?? false;
        // The menu opens away from the screen edge the taskbar sits on.
        const arrowSide = {bottom: St.Side.BOTTOM, left: St.Side.LEFT, right: St.Side.RIGHT}[edge];
        this._taskbarAnchor.openOn(this._panel, anchorActor, monitorIndex, {arrowSide});
    }

    // Close the menu held by this pill, optionally animating while the anchor is still mapped.
    closeMenuFrom(anchorActor, {animate = false} = {}) {
        if (this._taskbarAnchor?.anchor !== anchorActor)
            return;
        if (animate && this.menuOpen)
            this._panel.menu.close();
        else
            this._taskbarAnchor.reset();
    }

    syncSecondaryLabels() {
        if (!this._enabled || this._mutterSettings.get_boolean('workspaces-only-on-primary') ||
            this._placement !== 'top-bar') {
            this.clearSecondaryLabels();
            return;
        }
        for (const monitor of secondaryMonitors()) {
            const bar = topBarActor(monitor.index);
            if (bar && ![...this._secondaryLabels.values()].some(label => label.monitor === monitor))
                this._addSecondaryLabel(bar, monitor);
        }
    }

    _addSecondaryLabel(bar, monitor) {
        this._secondaryAnchor ??= new PopupAnchor();
        const panel = new DeskLabelButton(0, 'Desk', true);
        panel.container.add_accessible_state(Atk.StateType.HORIZONTAL);
        panel._keyController.set_enabled(false);
        const content = new LabelContent();
        panel.add_child(content);
        const bindings = [];
        this._secondaryLabels.set(panel, {monitor, content, bindings});
        for (const [source, target, properties] of [
            [this._panel, panel, ['style-class', 'accessible-name']],
            [this._content, content, ['style-class']],
            [this._content.label, content.label, ['style-class', 'text']],
            [this._content.previousArrow, content.previousArrow, ['style-class', 'visible', 'opacity']],
            [this._content.nextArrow, content.nextArrow, ['style-class', 'visible', 'opacity']],
        ]) {
            for (const property of properties)
                bindings.push(source.bind_property(property, target, property, GObject.BindingFlags.SYNC_CREATE));
        }
        panel.connectObject('event', (_actor, event) => this._event(event, panel),
            'notify::hover', () => this._syncPointer(false, panel),
            'notify::mapped', () => {
                if (!panel.mapped && this._secondaryAnchor.anchor === panel)
                    this._queueUpdate();
            }, this);
        for (const actor of [panel.container, content, content.label])
            actor.connectObject('notify::allocation', () => this._queuePointerUpdate(panel), this);
        bar.leftBox.add_child(panel.container);
    }

    clearSecondaryLabels() {
        this._secondaryAnchor?.reset();
        for (const [panel, {content, bindings}] of this._secondaryLabels ?? []) {
            this._setPointed(null, false, panel);
            if (this._tooltipOwner === panel)
                this._hideTooltip();
            for (const actor of [panel, panel.container, content, content.label])
                actor.disconnectObject(this);
            for (const binding of bindings)
                binding.unbind();
            panel.destroy();
        }
        this._secondaryLabels?.clear();
    }

    _contentFor(panel) {
        return this._secondaryLabels?.get(panel)?.content ?? this._content;
    }

    _rtl() {
        return this._panel.get_text_direction() === Clutter.TextDirection.RTL;
    }

    _place() {
        const placement = effectiveDeskSwitcherPlacement(this._settings);
        if (this._placement !== placement) {
            this._taskbarAnchor.reset();
            this._secondaryAnchor?.reset();
            this._panel.menu.close({animate: false});
            this._setPointed(null);
            this._hideTooltip();
            this._scrollGestures.clear();
            if (placement === 'top-bar') {
                this._eventFilter = Clutter.Event.add_filter(null, event => this._onGrabEvent(event));
            } else if (this._eventFilter !== undefined) {
                Clutter.Event.remove_filter(this._eventFilter);
                this._eventFilter = undefined;
            }
            if (placement === 'gnome' && this._placement)
                this._restoreActivities();
            this._placement = placement;
            this.syncSecondaryLabels();
        }

        if (placement !== 'gnome' && this._activities.visible) {
            Main.panel.statusArea.activities.menu.close({animate: false});
            this._activities.hide();
        }
        const container = this._panel.container;
        if (placement !== 'top-bar') {
            container.get_parent()?.remove_child(container);
            container.hide();
            return;
        }

        const box = Main.panel._leftBox;
        // Activities stays in stock's ownership and position, hidden. Inserting
        // immediately before it also follows a live clock-left toggle.
        const siblings = box.get_children().filter(actor => actor !== container);
        const index = siblings.indexOf(this._activities);
        const target = index < 0 ? this._index : index;
        if (container.get_parent() === box && box.get_children().indexOf(container) === target)
            return;
        container.get_parent()?.remove_child(container);
        container.show();
        box.insert_child_at_index(container, target);
    }

    _restoreActivities() {
        // Stock retains ownership and the original sibling position throughout.
        this._activities.visible = this._activitiesVisible && Main.sessionMode.panel.left.includes('activities');
    }

    _queueUpdate() {
        if (this._idle || !this._enabled)
            return;
        this._idle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._idle = 0;
            this._update();
            return GLib.SOURCE_REMOVE;
        });
    }

    _update() {
        this._place();
        const anchor = this._secondaryAnchor?.anchor;
        if (anchor && !anchor.mapped)
            this._secondaryAnchor.reset();
        const taskbarAnchor = this._taskbarAnchor?.anchor;
        // Let a closing menu fade at its stored position until PopupAnchor releases the anchor.
        if (this.menuOpen && taskbarAnchor && (isDisposed(taskbarAnchor) || !taskbarAnchor.mapped ||
            Main.layoutManager.monitors[this._taskbarPlacement.monitor.index] !== this._taskbarPlacement.monitor))
            this._taskbarAnchor.reset();
        const active = global.workspace_manager.get_active_workspace_index();
        const shown = this._deskSwipe.index;
        const {count} = this._desks;
        const {label, previousArrow, nextArrow} = this._content;
        label.text = this._desks.getName(shown);
        this._panel.accessible_name = `${label.text}, desk ${shown + 1} of ${count}`;
        previousArrow.visible = shown > 0;
        nextArrow.visible = count > 1;
        if (count <= 1)
            this._content.add_style_class_name('andromeda-desk-label-single');
        else
            this._content.remove_style_class_name('andromeda-desk-label-single');
        nextArrow.opacity = shown < count - 1 ? 255 : Math.round(255 * 0.38);
        this._syncPointer(true, this._pointedPanel ?? this._panel);
        this._sheet?.update(active);
        if (this._focusOnOpen && this._sheet) {
            this._focusOnOpen = false;
            // The sheet can receive input before this idle runs. Move focus
            // off the menu itself only, so a New desk rename keeps its entry.
            if (global.stage.get_key_focus() === this._panel.menu.actor)
                this._sheet.focusCard(active);
        }
    }

    _delta(target) {
        return (target === 'left' ? -1 : 1) * (this._rtl() ? -1 : 1);
    }

    _canSwitch(delta) {
        const index = global.workspace_manager.get_active_workspace_index() + delta;
        return index >= 0 && index < this._desks.count;
    }

    _switch(delta) {
        if (delta && this._canSwitch(delta))
            this._desks.switchDesk(delta);
    }

    _target(x, y, panel = this._panel) {
        if (!panel.mapped)
            return null;
        const {left, top, right, bottom, width} = stageBounds(panel);
        if (x < left || x >= right || y < top || y >= bottom)
            return null;
        const content = this._contentFor(panel);
        const localX = (x - left) * width / (right - left) - content.allocation.x1;
        return hitTarget(localX, content.bounds);
    }

    _queuePointerUpdate(panel = this._panel) {
        if (this._pointerIdle || !this._enabled)
            return;
        if (this._pointedPanel !== panel && !panel.hover && !this._panel.menu.isOpen)
            return;
        // A desk change can move the arrows under a stationary pointer.
        this._pointerIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._pointerIdle = 0;
            if (panel === this._panel || this._secondaryLabels?.has(panel))
                this._syncPointer(true, this._pointedPanel ?? panel);
            return GLib.SOURCE_REMOVE;
        });
    }

    _syncPointer(refresh, panel = this._panel) {
        if (!this._enabled)
            return;
        const [x, y] = global.get_pointer();
        this._setPointed(this._panel.menu.isOpen || panel.hover ? this._target(x, y, panel) : null, refresh, panel);
    }

    _setPointed(target, refresh = false, panel = this._panel) {
        if (this._pointedPanel && this._pointedPanel !== panel) {
            if (target === null)
                return;
            this._setPointed(null, false, this._pointedPanel);
        }
        if (this._pointed === target && !refresh)
            return;
        this._pointed = target;
        this._pointedPanel = target === null ? null : panel;
        const {label, previousArrow, nextArrow} = this._contentFor(panel);
        for (const [delta, arrow] of [[-1, previousArrow], [1, nextArrow]])
            arrow[delta === target && arrow.visible && this._canSwitch(delta)
                ? 'add_style_pseudo_class' : 'remove_style_pseudo_class']('hover');
        label[target === 0 ? 'add_style_pseudo_class' : 'remove_style_pseudo_class']('hover');
        let text = '';
        if (target === 0) {
            if (label.clutter_text.get_layout().is_ellipsized())
                text = label.text;
        } else if (target && this._canSwitch(target)) {
            text = `Switch to ${this._desks.getName(global.workspace_manager.get_active_workspace_index() + target)}`;
        }
        // Pointer and layout refreshes can run while a sheet control owns the tooltip.
        if (this._tooltipOwner && this._tooltipOwner !== panel && (refresh || !text))
            return;
        this._showTooltip(panel, text, target === 0);
    }

    _onGrabEvent(event) {
        const type = event.type();
        const menu = this._panel.menu;
        const grab = global.stage.get_grab_actor();
        const menuGrab = menu.isOpen && grab === menu.actor;
        if (type === Clutter.EventType.SCROLL) {
            const panel = this._chipForEvent(event, menuGrab);
            if (panel && !grab)
                return Clutter.EVENT_PROPAGATE; // The button receives this scroll normally.
            // A gesture can end over the sheet or under another grab.
            return this._scroll(event, Boolean(panel && menuGrab));
        }
        if (!menuGrab)
            return Clutter.EVENT_PROPAGATE;
        const press = type === Clutter.EventType.TOUCH_BEGIN || type === Clutter.EventType.BUTTON_PRESS;
        // A second press belongs to the sheet while it owns a card gesture.
        if (press && this._sheet?._drag)
            return Clutter.EVENT_PROPAGATE;
        if (!press && type !== Clutter.EventType.MOTION)
            return Clutter.EVENT_PROPAGATE;
        const panel = this._chipForEvent(event, menuGrab);
        if (type === Clutter.EventType.MOTION) {
            if (panel)
                this._setPointed(this._target(...event.get_coords(), panel), false, panel);
            else
                this._setPointed(null, false, this._pointedPanel ?? this._panel);
        } else if (panel) {
            return this._event(event, panel);
        }
        return Clutter.EVENT_PROPAGATE;
    }

    _chipForEvent(event, menuGrab) {
        if (menuGrab && this._secondaryLabels?.size) {
            // A modal grab can keep the event target on its own display.
            const coords = event.get_coords();
            return [this._panel, ...this._secondaryLabels.keys()]
                .find(chip => this._target(...coords, chip) !== null) ?? null;
        }
        const actor = global.stage.get_event_actor(event);
        if (!actor)
            return null;
        if (this._panel.contains(actor))
            return this._panel;
        return [...(this._secondaryLabels?.keys() ?? [])].find(chip => chip.contains(actor)) ?? null;
    }

    _scroll(event, onChip) {
        const handled = onChip ? Clutter.EVENT_STOP : Clutter.EVENT_PROPAGATE;
        // Mutter can deliver smooth and discrete versions of the same motion.
        if (event.get_flags() & Clutter.EventFlags.FLAG_POINTER_EMULATED)
            return handled;
        const direction = event.get_scroll_direction();
        if (direction !== Clutter.ScrollDirection.SMOOTH) {
            if (onChip) {
                const horizontal = direction === Clutter.ScrollDirection.LEFT || direction === Clutter.ScrollDirection.RIGHT;
                const delta = direction === Clutter.ScrollDirection.UP || direction === Clutter.ScrollDirection.LEFT ? -1 : 1;
                this._switch(delta * (horizontal && this._rtl() ? -1 : 1));
            }
            return handled;
        }

        const {NONE, HORIZONTAL, VERTICAL} = Clutter.ScrollFinishFlags;
        const finish = event.get_scroll_finish_flags();
        if (!onChip && !finish)
            return handled;
        const device = event.get_source_device();
        let {x, y, axis} = this._scrollGestures.get(device) ?? {x: 0, y: 0, axis: NONE};
        if (onChip) {
            const tolerance = 1e-4;
            const [dx, dy] = event.get_scroll_delta();
            if (axis !== VERTICAL)
                x += this._rtl() ? -dx : dx;
            if (axis !== HORIZONTAL)
                y += dy;
            if (axis === NONE) {
                const horizontal = Math.abs(x);
                const vertical = Math.abs(y);
                if (Math.max(horizontal, vertical) >= 1 - tolerance)
                    axis = horizontal > vertical ? HORIZONTAL : VERTICAL;
            }
            if (axis !== NONE) {
                const total = axis === HORIZONTAL ? x : y;
                const nearest = Math.round(total);
                const snapped = nearest !== 0 && total >= nearest - tolerance && total <= nearest + tolerance ? nearest : total;
                const steps = Math.trunc(snapped);
                const remainder = snapped - steps;
                x = axis === HORIZONTAL ? remainder : 0;
                y = axis === VERTICAL ? remainder : 0;
                const delta = Math.sign(steps);
                const count = Math.min(Math.abs(steps), this._desks.count - 1);
                for (let i = 0; i < count; i++)
                    this._switch(delta);
            }
        }
        if (finish & HORIZONTAL)
            x = 0;
        if (finish & VERTICAL)
            y = 0;
        if (finish & axis)
            axis = NONE;
        if (axis || x || y)
            this._scrollGestures.set(device, {x, y, axis});
        else
            this._scrollGestures.delete(device);
        return handled;
    }

    _toggleMenu(panel) {
        const monitor = this._secondaryLabels?.get(panel)?.monitor;
        if (monitor) {
            if (Main.layoutManager.monitors[monitor.index] === monitor)
                this._secondaryAnchor.openOn(this._panel, panel, monitor.index);
        } else if (this._secondaryAnchor?.anchor) {
            this._secondaryAnchor.reset();
            this._panel.menu.open();
        } else {
            this._panel.menu.toggle();
        }
    }

    _event(event, panel = this._panel, coords = null) {
        switch (event.type()) {
        case Clutter.EventType.BUTTON_PRESS:
        case Clutter.EventType.TOUCH_BEGIN: {
            if (event.type() === Clutter.EventType.BUTTON_PRESS && event.get_button() !== Clutter.BUTTON_PRIMARY)
                return Clutter.EVENT_PROPAGATE;
            const actor = global.stage.get_event_actor(event);
            const edgeHit = actor?.name === 'andromeda-panel-edge-hit-area' && actor.get_parent() === panel;
            const target = edgeHit ? 0 : this._target(...(coords ?? event.get_coords()), panel);
            if (target === null)
                return Clutter.EVENT_PROPAGATE;
            this._hideTooltip();
            if (target)
                this._switch(target);
            else
                this._toggleMenu(panel);
            return Clutter.EVENT_STOP;
        }
        case Clutter.EventType.MOTION:
            this._setPointed(this._target(...event.get_coords(), panel), false, panel);
            break;
        case Clutter.EventType.SCROLL:
            return this._scroll(event, true);
        case Clutter.EventType.KEY_PRESS: {
            const key = event.get_key_symbol();
            if (!this._panel.menu.isOpen && [Clutter.KEY_Left, Clutter.KEY_Right].includes(key)) {
                this._switch(this._delta(key === Clutter.KEY_Left ? 'left' : 'right'));
                return Clutter.EVENT_STOP;
            }
            if ([Clutter.KEY_Return, Clutter.KEY_KP_Enter, Clutter.KEY_space, Clutter.KEY_Down].includes(key)) {
                this._toggleMenu(panel);
                return Clutter.EVENT_STOP;
            }
            break;
        }
        }
        return Clutter.EVENT_PROPAGATE;
    }

    _menuChanged(open) {
        const panel = (open ? this._panel.menu.sourceActor : this._menuPanel) ?? this._panel;
        this._menuPanel = open ? panel : null;
        // Recorded at open: by the close, _place() or disable() may have reset the anchor.
        const taskbar = open ? panel === this._taskbarAnchor?.anchor : this._menuFromTaskbar === true;
        this._menuFromTaskbar = open && taskbar;
        if (!taskbar)
            this._contentFor(panel).label[open ? 'add_style_pseudo_class' : 'remove_style_pseudo_class']('checked');
        this._hideTooltip();
        if (!open) {
            if (taskbar) {
                if (this._taskbarPositionIdle)
                    GLib.source_remove(this._taskbarPositionIdle);
                this._taskbarPositionIdle = 0;
                for (const actor of this._taskbarPositionActors) {
                    if (!isDisposed(actor))
                        actor.disconnectObject(this);
                }
                this._taskbarPositionActors = null;
            }
            // Closing by a click outside or the chip is focus loss: keep the typed
            // name. Escape has already cancelled it; disable() cancels (not enabled).
            if (this._enabled && this._sheet?._editing)
                this._sheet._finishRename(true);
            const sheet = this._sheet;
            this._sheet = null;
            if (taskbar && sheet && this._panel.menu._boxPointer.visible) {
                // Stock releases the grab before the fade finishes. Keep the cards
                // painted through that fade with their editing input turned off.
                this._closingSheet = sheet;
                sheet.stopMenuInput();
            } else {
                sheet?.destroy();
            }
            this._focusOnOpen = false;
            if (this._focusChipOnClose && !this._focusIdle) {
                this._focusIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
                    this._focusIdle = 0;
                    if (this._enabled && !isDisposed(panel) && panel.mapped)
                        panel.grab_key_focus();
                    return GLib.SOURCE_REMOVE;
                });
            }
            this._focusChipOnClose = false;
            return;
        }
        this._destroyClosingSheet();
        let monitorIndex = this._secondaryLabels?.get(panel)?.monitor.index;
        const placement = taskbar ? this._taskbarPlacement : null;
        if (taskbar) {
            const {monitor, edge} = placement;
            monitorIndex = monitor.index;
            panel.connectObject('notify::mapped', () => this._queueUpdate(),
                'destroy', () => this._queueUpdate(), this);
            // The slot and row can move while the pill's own box stays put.
            this._taskbarPositionActors = [];
            const translation = edge === 'bottom' ? 'notify::translation-x' : 'notify::translation-y';
            const queuePosition = () => this._queueTaskbarPopupPosition();
            for (let actor = panel; actor && actor !== global.stage; actor = actor.get_parent()) {
                actor.connectObject('notify::allocation', queuePosition, translation, queuePosition, this);
                this._taskbarPositionActors.push(actor);
            }
        }
        this._sheet = new DeskSheet(this, this._row, {
            editable: true,
            monitorIndex,
            sourceActor: panel,
            sourceAnchor: () => this._menuSourceAnchor(panel, placement),
            get maxWidth() {
                if (!placement || placement.edge === 'bottom')
                    return undefined;
                const {edge, rect} = placement;
                const {x, width} = Main.layoutManager.getWorkAreaForMonitor(monitorIndex);
                const available = edge === 'left' ? x + width - rect.x - rect.width : rect.x - x;
                return Math.max(0, Math.min(width, available - TASKBAR_MENU_GAP * unit()));
            },
            activate: workspace => {
                workspace.activate(global.get_current_time());
                this._panel.menu.close();
            },
            tooltip: (button, text) => this._showTooltip(button, text && button.hover ? text : ''),
        });
        this._row.add_child(this._sheet.actor);
        this._sheet.update(global.workspace_manager.get_active_workspace_index());
        this._focusOnOpen = true;
        this._queueUpdate();
    }

    _destroyClosingSheet() {
        this._closingSheet?.destroy();
        this._closingSheet = null;
    }

    _menuKey(key, state = 0) {
        if (!this._sheet)
            return Clutter.EVENT_PROPAGATE;
        if (this._sheet.editKey(key, state) === Clutter.EVENT_STOP)
            return Clutter.EVENT_STOP;
        if (this._sheet._editing)
            return Clutter.EVENT_PROPAGATE;
        if (key === Clutter.KEY_Escape) {
            // PopupMenuManager's grab release restores the focus saved at open,
            // after open-state-changed; focus the chip once that has happened.
            this._focusChipOnClose = !this._menuFromTaskbar || this._taskbarKeyOpened;
            this._panel.menu.close();
            return Clutter.EVENT_STOP;
        }
        const cards = [...this._sheet.items, this._sheet.newDesk];
        const focus = global.stage.get_key_focus();
        const current = focus ? cards.findIndex(item => item.column.contains(focus)) : -1;
        if ([Clutter.KEY_Left, Clutter.KEY_Right, Clutter.KEY_Down].includes(key)) {
            const delta = key === Clutter.KEY_Down ? 0 : this._delta(key === Clutter.KEY_Left ? 'left' : 'right');
            this._sheet.focusCard(current < 0 ? this._sheet.active : current + delta);
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    }

    _showTooltip(actor, text, wrap = false) {
        this._hideTooltip();
        if (!text)
            return;
        this._tooltipOwner = actor;
        this._tooltipDestroyId = actor.connect('destroy', () => this._hideTooltip());
        this._tooltipId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 500, () => {
            this._tooltipId = 0;
            const chip = actor === this._panel || this._secondaryLabels?.has(actor);
            if (!this._enabled || !(chip ? this._pointed !== null : actor.hover)) {
                this._hideTooltip();
                return GLib.SOURCE_REMOVE;
            }
            this._tooltip.clutter_text.set({line_wrap: wrap, line_wrap_mode: Pango.WrapMode.WORD_CHAR,
                ellipsize: wrap ? Pango.EllipsizeMode.NONE : Pango.EllipsizeMode.END});
            this._tooltip.text = text;
            const {left, right, bottom} = stageBounds(actor);
            const tooltipWidth = this._tooltip.get_preferred_width(-1)[1];
            this._tooltip.set_position(Math.round(Math.max(0, Math.min(global.stage.width - tooltipWidth,
                (left + right - tooltipWidth) / 2))), Math.round(bottom + 8 * unit()));
            Main.layoutManager.uiGroup.set_child_above_sibling(this._tooltip, null);
            this._tooltip.show();
            return GLib.SOURCE_REMOVE;
        });
    }

    _hideTooltip() {
        if (this._tooltipId)
            GLib.source_remove(this._tooltipId);
        this._tooltipId = 0;
        if (this._tooltipOwner)
            this._tooltipOwner.disconnect(this._tooltipDestroyId);
        this._tooltipDestroyId = 0;
        this._tooltipOwner = null;
        this._tooltip?.hide();
    }

    disable() {
        this._enabled = false;
        this._deskSwipe.disable();
        this._deskSwipe = null;
        this._taskbarAnchor?.reset();
        this._taskbarAnchor = null;
        this._taskbarPlacement = null;
        this._mutterSettings?.disconnectObject(this);
        this._mutterSettings = null;
        this.clearSecondaryLabels();
        this._secondaryAnchor = null;
        if (this._eventFilter !== undefined)
            Clutter.Event.remove_filter(this._eventFilter);
        this._eventFilter = undefined;
        this._seat?.disconnectObject(this);
        this._seat = null;
        this._scrollGestures = null;
        this._panel?.menu.close({animate: false});
        getShadeReveal(this._panel?.menu)?.destroy();
        this._menuInjections?.clear();
        this._menuInjections = null;
        if (this._panel)
            this._setPointed(null);
        this._sheet?.destroy();
        this._sheet = null;
        this._destroyClosingSheet();
        if (this._idle)
            GLib.source_remove(this._idle);
        this._idle = 0;
        if (this._focusIdle)
            GLib.source_remove(this._focusIdle);
        this._focusIdle = 0;
        if (this._pointerIdle)
            GLib.source_remove(this._pointerIdle);
        this._pointerIdle = 0;
        if (this._taskbarPositionIdle)
            GLib.source_remove(this._taskbarPositionIdle);
        this._taskbarPositionIdle = 0;
        for (const actor of this._taskbarPositionActors ?? []) {
            if (!isDisposed(actor))
                actor.disconnectObject(this);
        }
        this._taskbarPositionActors = null;
        this._hideTooltip();
        this._tooltip?.destroy();
        this._tooltip = null;
        this._names?.disconnectObject(this);
        global.workspace_manager.disconnectObject(this);
        Main.sessionMode.disconnectObject(this);
        Main.layoutManager.disconnectObject(this);
        this._themeContext?.disconnectObject(this);
        this._settings.disconnectObject(this);
        this._menuKeys?.disconnectObject(this);
        this._menuKeys = null;
        this._panel?.container.disconnectObject(this);
        this._content?.disconnectObject(this);
        this._content?.label.disconnectObject(this);
        this._panel?.disconnectObject(this);
        this._panel?.menu.disconnectObject(this);
        this._menuOpenCallbacks.clear();
        this._panel?.destroy();
        this._panel = null;
        if (this._activities && this._placement && this._placement !== 'gnome')
            this._restoreActivities();
        this._placement = null;
    }
}
