import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Background from 'resource:///org/gnome/shell/ui/background.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as WorkspaceSwitcherPopup from 'resource:///org/gnome/shell/ui/workspaceSwitcherPopup.js';
import {WindowClone, WorkspaceThumbnail} from 'resource:///org/gnome/shell/ui/workspaceThumbnail.js';

import {deskName, DESK_NAME_MAX_LENGTH, limitDeskName} from '../lib/desksSettings.js';
import {DeskIcon} from '../lib/deskIcon.js';
import {DeskNameContents, watchDeskName} from '../lib/deskNameContents.js';
import {DESK_NAME_PENCIL_SIZE} from '../lib/deskNameGeometry.js';
import {easeActor, easeAdjustment, EMPHASIZED_DECELERATE, motionTime} from '../lib/motion.js';
import {RevealBounds, RoundedBoxClip} from '../lib/roundedClip.js';
import {addSoftShadow} from '../lib/softShadow.js';
import {BAR_HEIGHT, subtractBar, taskbarEdge} from '../lib/taskbarGeometry.js';
import {isHiddenPlayerWindow, WindowParentWatch} from '../lib/hiddenWindows.js';

const PREFIX = 'andromeda-desk-switcher';
const SPACING = 12;
const PADDING = 16;
const RING_OUTSET = 2;
const MIN_WIDTH = 72;
const CARD_WIDTH = 136;
const NAME_HEIGHT = 22;
const NAME_GAP = RING_OUTSET + 8;
const NAME_OUTSET = 6;
const SCROLL_ARROW_WIDTH = 36;
const SCROLL_REPEAT = 1000;
const SCROLL_CURVE = [0.2, 0, 0.4, 1];
const unit = () => St.ThemeContext.get_for_stage(global.stage).scale_factor;
const accessible = actor => {
    actor.add_accessible_state(Atk.StateType.HORIZONTAL);
    return actor;
};

// All dimensions are known before allocation. The overview strip includes every
// workspace, including the trailing dynamic one, so this sheet does too.
function sheetGeometry(count, monitor, area, active, scale, nameHeight = NAME_HEIGHT * scale) {
    const available = Math.max(0, area.width - 48 * scale);
    const sidePadding = (PADDING + RING_OUTSET) * scale;
    const width = Math.max(MIN_WIDTH * scale, Math.floor(Math.min(CARD_WIDTH * scale,
        (available - 2 * sidePadding - (count - 1) * SPACING * scale) / Math.max(1, count))));
    const height = Math.round(width * monitor.height / monitor.width);
    const rowWidth = count * width + Math.max(0, count - 1) * SPACING * scale;
    const viewportWidth = Math.min(rowWidth, Math.max(0, available - 2 * sidePadding));
    const current = Math.max(0, Math.min(count - 1, active));
    const offset = Math.round(Math.max(0, Math.min(rowWidth - viewportWidth,
        current * (width + SPACING * scale) + width / 2 - viewportWidth / 2)));
    const nameY = height + NAME_GAP * scale;
    return {width, height, rowWidth, viewportWidth, offset, nameY, rowHeight: nameY + nameHeight};
}

function deskScrollArrows({value, lower, upper, page_size}, rtl) {
    const start = value > lower + 1;
    const end = value < upper - page_size - 1;
    return rtl ? {left: end, right: start} : {left: start, right: end};
}

function deskPageTarget({value, lower, upper, page_size}, {width, spacing, inset, count}, direction, rtl) {
    const step = rtl ? -direction : direction;
    const end = Math.max(lower, upper - page_size);
    const page = value + step * page_size;
    if (page <= lower || page >= end)
        return Math.max(lower, Math.min(end, page));

    // St's adjustment runs from the leading edge in both text directions.
    // Moving toward the end aligns a card's leading edge; moving back aligns its trailing edge.
    const stride = width + spacing;
    const first = lower + inset + (step > 0 ? 0 : width - page_size);
    const nearest = Math.round((page - first) / stride);
    let target = first + Math.max(0, Math.min(count - 1, nearest)) * stride;
    if ((target - value) * step <= 1)
        target += step * stride;
    if (target < first || target > first + (count - 1) * stride)
        return step > 0 ? end : lower;
    return Math.max(lower, Math.min(end, target));
}

const DeskWindowClone = GObject.registerClass(
class DeskWindowClone extends WindowClone {
    _doAddAttachedDialog(window, actor) {
        if (!isHiddenPlayerWindow(window) && !window.minimized && !window.skip_taskbar && !window.is_on_all_workspaces())
            super._doAddAttachedDialog(window, actor);
    }
});

// Reuse the overview's live clones, window tracking, positions and stacking. Only
// the porthole (whole monitor) and exclusion of sticky windows differ. A separate
// outer card clips at 16 dp, independent of overview's thumbnail clip overrides.
const DeskThumbnail = GObject.registerClass(
class DeskThumbnail extends WorkspaceThumbnail {
    _init(workspace, monitorIndex) {
        this._pending = new Map();
        super._init(workspace, monitorIndex);
        const monitor = Main.layoutManager.monitors[monitorIndex];
        this.setPorthole(monitor.x, monitor.y, monitor.width, monitor.height);
        this.set_size(monitor.width, monitor.height);
        this.set_pivot_point(0, 0);
        this.remove_style_class_name('workspace-thumbnail');
        accessible(this);
        this._wallpaper = accessible(new St.Widget({width: monitor.width, height: monitor.height,
            layout_manager: new Clutter.BinLayout()}));
        this._viewport.insert_child_at_index(this._wallpaper, 0);
        this._background = new Background.BackgroundManager({container: this._wallpaper,
            monitorIndex, controlPosition: false, useContentSize: false});
    }

    _isMyWindow(actor) {
        const window = actor.meta_window;
        return !isHiddenPlayerWindow(window) && !window.is_on_all_workspaces() && super._isMyWindow(actor);
    }

    _isOverviewWindow(actor) {
        return !actor.meta_window.minimized && super._isOverviewWindow(actor);
    }

    _addWindowClone(actor) {
        const clone = new DeskWindowClone(actor);
        clone.reactive = false;
        clone.connectObject('destroy', () => this._removeWindowClone(clone.metaWindow), this);
        this._contents.add_child(clone);
        if (this._windows.length)
            clone.setStackAbove(this._windows.at(-1));
        this._windows.push(clone);
        return clone;
    }

    _doAddWindow(window) {
        if (this._removed || isHiddenPlayerWindow(window) || window.skip_taskbar || window.is_on_all_workspaces())
            return;
        if (window.get_compositor_private()) {
            super._doAddWindow(window);
        } else if (!this._pending.has(window)) {
            // Stock's one-shot idle isn't owned. Keep ours cancellable, and only
            // enter stock once the compositor actor exists.
            this._pending.set(window, GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                this._pending.delete(window);
                if (!this._removed && window.get_compositor_private() &&
                    window.get_workspace() === this.metaWorkspace)
                    this._doAddWindow(window);
                return GLib.SOURCE_REMOVE;
            }));
        }
    }

    _onDestroy() {
        for (const id of this._pending.values())
            GLib.source_remove(id);
        this._pending.clear();
        this._background?.destroy();
        this._background = null;
        super._onDestroy();
    }
});

export class DeskSheet {
    constructor(feature, popup, menu = null) {
        this.feature = feature;
        this.popup = popup;
        this.menu = menu;
        this.editable = Boolean(menu?.editable);
        this._exits = new Set();
        this._buttonReleases = new Set();
        this._touchReleases = new Map();
        this._keyReleases = new Set();
        this.items = [];
        this.active = -1;
        this._idle = 0;
        this._frozen = false;
        this._changedParents = new Set();
        this._windowParents = new WindowParentWatch(window => {
            this._changedParents.add(window);
            this._queueUpdate();
        });
        for (const window of global.display.list_all_windows())
            this._windowParents.watch(window);
        this._names = new Gio.Settings({schema_id: 'org.gnome.desktop.wm.preferences'});
        this._names.connectObject('changed::workspace-names', () => this._queueUpdate(), this);
        global.workspace_manager.connectObject('workspaces-reordered', () => this._queueUpdate(), this);
        global.display.connectObject('restacked', () => this._queueUpdate(),
            'workareas-changed', () => this._queueUpdate(),
            'window-created', (_display, window) => this._windowParents.watch(window), this);
        popup.connectObject('destroy', () => this.destroy(true), this);
        if (menu) {
            this.viewport = accessible(new St.ScrollView({
                hscrollbar_policy: St.PolicyType.EXTERNAL, vscrollbar_policy: St.PolicyType.NEVER,
                reactive: true, enable_mouse_scrolling: false}));
            this.actor = this.viewport;
            this.row = accessible(new St.Widget());
            const content = accessible(new St.BoxLayout({style: 'padding: 0;'}));
            // StViewport clips inside its padding. Put the inset in a plain
            // holder so the outside ring stays inside the viewport's content.
            this.holder = accessible(new St.Widget());
            this.holder.add_child(this.row);
            content.add_child(this.holder);
            this.viewport.set_child(content);
            this.ring = accessible(new St.Widget({style_class: `${PREFIX}-ring`}));
            this.pill = accessible(new St.Widget({style_class: `${PREFIX}-pill`}));
            this.row.add_child(this.pill);
            this.row.add_child(this.ring);
            if (this.editable)
                this._createScrollArrows();
            this.actor.connectObject('scroll-event', (_actor, event) => {
                if (event.get_flags() & Clutter.EventFlags.FLAG_POINTER_EMULATED)
                    return Clutter.EVENT_STOP;
                const direction = event.get_scroll_direction();
                const [dx, dy] = direction === Clutter.ScrollDirection.SMOOTH ? event.get_scroll_delta() : [0, 0];
                let delta = direction === Clutter.ScrollDirection.UP || direction === Clutter.ScrollDirection.LEFT ? -1
                    : direction === Clutter.ScrollDirection.DOWN || direction === Clutter.ScrollDirection.RIGHT ? 1 : dx || dy;
                const adjustment = this.viewport.hadjustment;
                if (this.editable) {
                    if (this.feature._rtl() && (dx || [Clutter.ScrollDirection.LEFT, Clutter.ScrollDirection.RIGHT].includes(direction)))
                        delta = -delta;
                    adjustment.remove_transition('value');
                }
                adjustment.value = Math.round(Math.max(adjustment.lower, Math.min(adjustment.upper - adjustment.page_size,
                    adjustment.value + delta * (CARD_WIDTH + SPACING) * unit())));
                return Clutter.EVENT_STOP;
            }, this);
            if (this.editable) {
                this._interfaceSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
                this._interfaceSettings.connectObject('changed::text-scaling-factor', () => {
                    for (const item of this.items)
                        item.nameSizeDirty = true;
                    this._queueUpdate();
                }, this);
                this.row.reactive = true;
                // Filters precede PopupMenuManager's CAPTURE actions, even while
                // the menu owns a modal grab. Never give its click gesture a
                // preview press or the matching release (including outside).
                this._filter = Clutter.Event.add_filter(null, event => this._editEvent(event));
                this.viewport.hadjustment.connectObject('notify::value', () => {
                    this._queueScrollArrows();
                    if (this._drag?.phase === 'drag')
                        this._moveDeskDrag(this._drag, ...this._drag.pointer);
                }, 'changed', () => this._queueScrollArrows(), this);
                global.workspace_manager.connectObject('active-workspace-changed', () => this._queueUpdate(),
                    'notify::n-workspaces', () => this._queueUpdate(), this);
            }
            return;
        }
        popup._list.destroy_all_children();
        popup._list.add_style_class_name(PREFIX);
        popup._list.add_style_class_name('chromeos-osd');
        popup._list.x_align = Clutter.ActorAlign.CENTER;
        popup._list.y_align = Clutter.ActorAlign.END;
        // Stock's monitor-sized ALWAYS redirect would flatten the sheet shadow.
        popup.offscreen_redirect = Clutter.OffscreenRedirect.AUTOMATIC_FOR_OPACITY;
        popup.layout_manager = new Clutter.BinLayout();
        addSoftShadow(popup._list, {radius: 28});
        this.viewport = accessible(new St.Widget());
        this.row = accessible(new St.Widget());
        this.viewport.add_child(this.row);
        popup._list.add_child(this.viewport);
        this.ring = accessible(new St.Widget({style_class: `${PREFIX}-ring`}));
        this.pill = accessible(new St.Widget({style_class: `${PREFIX}-pill`}));
        this.row.add_child(this.pill);
        this.row.add_child(this.ring);
    }

    _createScrollArrows() {
        this.viewport.add_style_class_name('andromeda-desk-label-scroll-view');
        this.actor = accessible(new St.Widget());
        this.actor.add_child(this.viewport);
        this._scrollArrows = [-1, 1].map(direction => {
            const side = direction < 0 ? 'left' : 'right';
            const circle = accessible(new St.Bin({style_class: 'andromeda-desk-label-scroll-circle',
                child: new St.Icon({icon_name: direction < 0 ? 'pan-start-symbolic' : 'pan-end-symbolic',
                    text_direction: Clutter.TextDirection.LTR, style_class: 'andromeda-desk-label-scroll-icon',
                    x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER})}));
            const face = accessible(new St.Widget());
            face.add_child(circle);
            const button = accessible(new St.Button({style_class: 'andromeda-desk-label-scroll-arrow',
                accessible_name: direction < 0 ? 'Scroll left' : 'Scroll right',
                reactive: true, track_hover: true, can_focus: false, visible: false, child: face}));
            const arrow = {direction, side, button, circle};
            button.connectObject('clicked', () => {
                if (!this._drag && button.visible)
                    this._pageScroll(arrow);
            }, 'notify::hover', () => {
                if (!button.hover && this._scrollPress?.arrow === arrow && !this._scrollPress.touch)
                    this._stopScrollPress();
            }, button);
            this.actor.add_child(button);
            return arrow;
        });
    }

    _layoutScrollArrows(width, height, inset, previewHeight, scale) {
        this.actor.set_size(width, height);
        const size = SCROLL_ARROW_WIDTH * scale;
        for (const {direction, button, circle} of this._scrollArrows) {
            button.set_position(direction < 0 ? 0 : width - size, 0);
            button.set_size(size, height);
            circle.set_position(0, inset + Math.round((previewHeight - size) / 2));
            circle.set_size(size, size);
        }
    }

    _queueScrollArrows() {
        if (this._scrollArrowsIdle || this._destroyed)
            return;
        // StViewport can emit changed while allocating. Coalesce visibility
        // changes outside layout, including those from an animation tick.
        this._scrollArrowsIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._scrollArrowsIdle = 0;
            const shown = deskScrollArrows(this.viewport.hadjustment, this.feature._rtl());
            for (const arrow of this._scrollArrows) {
                if (!shown[arrow.side] && this._scrollPress?.arrow === arrow)
                    this._stopScrollPress();
                arrow.button.visible = shown[arrow.side];
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    _pageScroll({direction, side}) {
        const adjustment = this.viewport.hadjustment;
        const rtl = this.feature._rtl();
        if (!deskScrollArrows(adjustment, rtl)[side])
            return false;
        const target = deskPageTarget(adjustment, {...this.geometry, spacing: SPACING * unit(),
            count: this.items.length}, direction, rtl);
        easeAdjustment(adjustment, target, {duration: this._dragDuration(250)}, SCROLL_CURVE);
        return true;
    }

    _scrollArrowAt(x, y) {
        const {viewportWidth, rowHeight, inset} = this.geometry;
        const width = viewportWidth + 2 * inset;
        const size = SCROLL_ARROW_WIDTH * unit();
        if (x < 0 || x >= width || y < 0 || y >= rowHeight + 2 * inset)
            return null;
        const arrow = x < size ? this._scrollArrows[0] : x >= width - size ? this._scrollArrows[1] : null;
        return arrow?.button.visible && deskScrollArrows(this.viewport.hadjustment, this.feature._rtl())[arrow.side]
            ? arrow : null;
    }

    _startScrollPress(arrow, touch, token, device) {
        if (this._scrollPress || !this._pageScroll(arrow))
            return;
        arrow.button.add_style_pseudo_class('active');
        const press = {arrow, touch, token, device};
        this._scrollPress = press;
        press.repeat = GLib.timeout_add(GLib.PRIORITY_DEFAULT, SCROLL_REPEAT, () => {
            if (this._pageScroll(arrow))
                return GLib.SOURCE_CONTINUE;
            press.repeat = 0;
            return GLib.SOURCE_REMOVE;
        });
    }

    _stopScrollPress(fromPopup = false) {
        const press = this._scrollPress;
        if (!press)
            return;
        this._scrollPress = null;
        if (press.repeat)
            GLib.source_remove(press.repeat);
        if (!fromPopup)
            press.arrow.button.remove_style_pseudo_class('active');
    }

    _queueUpdate() {
        if (this._idle || this._destroyed || this._frozen)
            return;
        this._idle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._idle = 0;
            for (const window of this._changedParents) {
                if (!this._windowParents.has(window))
                    continue;
                for (const {thumbnail, workspace} of this.items) {
                    if (isHiddenPlayerWindow(window))
                        thumbnail._windowRemoved(workspace, window);
                    else if (window.located_on_workspace(workspace))
                        thumbnail._doAddWindow(window);
                }
            }
            this._changedParents.clear();
            this.update(this.menu ? global.workspace_manager.get_active_workspace_index() : this.active);
            return GLib.SOURCE_REMOVE;
        });
    }

    update(active) {
        if (this.menu)
            return this._updateMenu(active);
        const constraint = this.popup.get_constraints()[0];
        const index = constraint.primary ? Main.layoutManager.primaryIndex : constraint.index;
        const monitor = Main.layoutManager.monitors[index];
        if (!monitor)
            return;
        const scale = unit();
        const manager = global.workspace_manager;
        const workspaces = Array.from({length: manager.n_workspaces}, (_, i) => manager.get_workspace_by_index(i));
        const area = Main.layoutManager.getWorkAreaForMonitor(index);
        const bar = this.feature._extension._features.get('taskbar')?._bars?.find(b => b.monitorIndex === index);
        const edge = taskbarEdge(this.feature._settings);
        const workArea = bar ? subtractBar(area, bar._restingRect, edge) : area;
        const previous = this.active;
        const same = this.items.length === workspaces.length &&
            this.items.every((item, i) => item.workspace === workspaces[i]);
        if (!same) {
            for (const item of this.items)
                item.column.destroy();
            this.items = workspaces.map(workspace => this._item(workspace, index));
        }
        const labelHeights = this.items.map((item, i) => {
            item.label.text = deskName(this._names, i);
            item.label[i === active ? 'add_style_pseudo_class' : 'remove_style_pseudo_class']('active');
            item.label.ensure_style();
            // A previous update fixed the label's height with set_size(); clear it so the
            // request follows the current text (Large Text changes while the sheet exists).
            item.label.min_height_set = false;
            item.label.natural_height_set = false;
            return Math.ceil(item.label.get_preferred_height(-1)[1]);
        });
        const nameHeight = Math.max(NAME_HEIGHT * scale, ...labelHeights);
        const geometry = sheetGeometry(workspaces.length, monitor, workArea, active, scale, nameHeight);
        this.geometry = geometry;
        this.monitorIndex = index;
        const {width, height, rowWidth, viewportWidth, rowHeight, offset, nameY} = geometry;
        const ringOutset = RING_OUTSET * scale;
        this.viewport.set_size(viewportWidth, rowHeight);
        // Leave room for the outside ring, while clipping overflowing desks.
        this.viewport.set_clip(-ringOutset, -ringOutset, viewportWidth + 2 * ringOutset, rowHeight + 2 * ringOutset);
        this.row.set_size(rowWidth, rowHeight);
        const bottomBar = this.feature._settings.get_boolean('taskbar-enabled') && edge === 'bottom';
        const bottom = Math.max(monitor.y + monitor.height - (workArea.y + workArea.height) + 12 * scale,
            bottomBar ? (BAR_HEIGHT + 12) * scale : 0);
        this.popup._list.set_style(`margin-bottom: ${bottom / scale}px;`);
        this.popup._list.translation_x = Math.round(workArea.x + workArea.width / 2 - (monitor.x + monitor.width / 2));
        this.items.forEach((item, i) => {
            item.column.set_position(i * (width + SPACING * scale), 0);
            item.column.set_size(width, rowHeight);
            item.card.set_size(width, height);
            item.thumbnail.set_scale(width / monitor.width, height / monitor.height);
            const labelHeight = labelHeights[i];
            item.label.set_position(0, nameY + Math.round((nameHeight - labelHeight) / 2));
            item.label.set_size(width, labelHeight);
        });
        this._stack();
        this.ring.set_position(-ringOutset, -ringOutset);
        this.ring.set_size(width + 2 * ringOutset, height + 2 * ringOutset);
        this.pill.set_position(0, nameY);
        const current = Math.max(0, Math.min(this.items.length - 1, active));
        const label = this.items[current].label;
        label.ensure_style();
        const [, textWidth] = label.clutter_text.get_preferred_width(-1);
        const pillWidth = Math.min(width, Math.ceil(textWidth + 20 * scale));
        this.pill.set_size(pillWidth, nameHeight);
        const x = current * (width + SPACING * scale);
        const animate = same && previous !== active && previous >= 0 && this.popup.get_parent()?.visible;
        for (const [actor, target] of [[this.ring, x], [this.pill, Math.round(x + (width - pillWidth) / 2)], [this.row, -offset]]) {
            if (same && actor._deskTarget === target)
                continue;
            actor._deskTarget = target;
            if (animate)
                easeActor(actor, {translation_x: target, duration: 200}, EMPHASIZED_DECELERATE);
            else {
                actor.remove_all_transitions();
                actor.translation_x = target;
            }
        }
        this.active = active;
    }

    _item(workspace, monitorIndex) {
        const scale = unit();
        const column = accessible(new St.Widget());
        const card = accessible(new St.Widget({style_class: `${PREFIX}-card`, clip_to_allocation: true}));
        // Bound the input before the offscreen clip, including overflow windows.
        card.add_effect_with_name(`${PREFIX}-bounds`, new RevealBounds());
        card.add_effect_with_name(`${PREFIX}-clip`, new RoundedBoxClip(16 * scale, {local: true}));
        const thumbnail = new DeskThumbnail(workspace, monitorIndex);
        card.add_child(thumbnail);
        const label = new St.Label({style_class: `${PREFIX}-name`, y_align: Clutter.ActorAlign.CENTER});
        accessible(label);
        label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        column.add_child(card);
        column.add_child(label);
        let target = column;
        if (this.editable)
            return this._editableItem({workspace, column, card, thumbnail, label});
        if (this.menu) {
            target = new St.Button({child: column, style_class: 'andromeda-desk-label-card', can_focus: true,
                accessible_name: this.feature._desks.getName(workspace.index())});
            target.connectObject('clicked', () => this.menu.activate(workspace), this);
        }
        this.row.add_child(target);
        // The moving pill stays behind all the labels; the ring stays on top.
        this.row.set_child_above_sibling(this.ring, null);
        return {workspace, column: target, card, thumbnail, label};
    }

    _updateMenu(active) {
        const index = this.menu.monitorIndex ?? Main.layoutManager.primaryIndex;
        const monitor = Main.layoutManager.monitors[index];
        if (!monitor)
            return;
        const scale = unit();
        const manager = global.workspace_manager;
        const workspaces = Array.from({length: manager.n_workspaces}, (_, i) => manager.get_workspace_by_index(i));
        // Thumbnails take their size, porthole and wallpaper from the monitor's
        // geometry: rebuild them when it changes, even at the same index and scale.
        const bounds = `${monitor.x},${monitor.y},${monitor.width},${monitor.height}`;
        const reset = this.monitorIndex !== index || this._scale !== scale || this._bounds !== bounds;
        const activeWorkspace = workspaces[active];
        if (this._drag) {
            if (reset || this._drag.activeWorkspace !== activeWorkspace ||
                this.items.length !== workspaces.length || this.items.some((item, i) => item.workspace !== workspaces[i]))
                this._cancelDeskDrag();
            // Preserve the preview until its drop/cancel completes. A restack or
            // name notification must not reset the gap's translations.
            return;
        }
        const old = new Map(this.items.map(item => [item.workspace, item]));
        if (reset) {
            this._finishRename(false);
            for (const item of [...this.items, ...this._exits])
                item.column.destroy();
            this._exits.clear();
            this.newDesk?.column.remove_all_transitions();
            if (this.newDesk)
                this.newDesk.column.translation_x = 0;
            old.clear();
        }
        for (const item of old.values()) {
            if (workspaces.includes(item.workspace))
                continue;
            if (this._editing === item)
                this._finishRename(false);
            this._exits.add(item);
            item.column.reactive = false;
            if (this.editable)
                this._syncNameGrowth(item);
            this._syncHover(item);
            this._easeDrag(item.column, {scale_x: 0.75, scale_y: 0.75, opacity: 0}, 160, () => {
                this._exits.delete(item);
                item.column.destroy();
            });
        }
        this.items = workspaces.map(workspace => old.get(workspace) ?? this._item(workspace, index));
        this._scale = scale;
        this._bounds = bounds;
        if (!this.newDesk) {
            const button = new St.Button({can_focus: true, track_hover: true, accessible_name: 'New desk',
                style_class: 'andromeda-desk-label-new', child: new St.Icon({
                    icon_name: 'list-add-symbolic', style_class: 'andromeda-desk-label-add-icon'})});
            button.connectObject('clicked', () => this.editable ? this._addDesk() : this.menu.add(), this);
            button.connectObject('notify::hover', () => this.menu.tooltip(button,
                this.feature._desks.canAddDesk ? 'New desk' : '16 desks is the limit'), this);
            this.row.add_child(button);
            this.newDesk = {column: button, card: button};
        }
        const canAdd = this.feature._desks.canAddDesk;
        // Keep the limit pill focusable for key navigation and its explanation.
        this.newDesk.column.opacity = canAdd ? 255 : Math.round(255 * 0.38);
        this.newDesk.column.accessible_name = canAdd ? 'New desk' : 'New desk, 16 desks is the limit';
        this.newDesk.column[canAdd ? 'add_accessible_state' : 'remove_accessible_state'](Atk.StateType.SENSITIVE);
        const width = Math.round(CARD_WIDTH * scale);
        const height = Math.round(85 * scale);
        const all = [...this.items, this.newDesk];
        let nameHeight = Math.round(NAME_HEIGHT * scale);
        this.items.forEach((item, i) => {
            const name = this.feature._desks.getName(i);
            if (item.label.text !== name)
                item.label.text = name;
            if (this.editable)
                item.nameButton.accessible_name = `Rename ${name}`;
            item.column.accessible_name = `${name}, desk ${i + 1} of ${this.items.length}`;
            const current = i === active;
            item.label[current ? 'add_style_pseudo_class' : 'remove_style_pseudo_class']('active');
            if (this.editable && item.current !== current) {
                item.current = current;
                item.nameButton[current ? 'add_style_class_name' : 'remove_style_class_name']('andromeda-desk-label-name-current');
                item.nameSizeDirty = true;
            }
            item.label.ensure_style();
            if (this.editable && item.nameSizeDirty) {
                item.nameSizeDirty = false;
                const width = item.label.clutter_text.get_preferred_width(-1)[1];
                if (width !== item.nameContents.textWidth) {
                    item.nameContents.textWidth = width;
                    item.nameContents.queue_relayout();
                }
            }
            nameHeight = Math.max(nameHeight,
                Math.ceil(item.label.clutter_text.get_preferred_height(-1)[1]) + (this.editable ? 4 * scale : 0));
        });
        const nameY = height + NAME_GAP * scale;
        const rowHeight = nameY + nameHeight;
        const ringOutset = RING_OUTSET * scale;
        const inset = (this.editable ? 9 : RING_OUTSET) * scale;
        const rowWidth = this.items.length * (width + SPACING * scale) + 40 * scale;
        const workAreaWidth = this.menu.maxWidth ?? Main.layoutManager.getWorkAreaForMonitor(index).width;
        // The painted surface adds 16 dp at each end, plus the lead card's ring outset.
        const viewportWidth = Math.min(rowWidth, Math.max(0, workAreaWidth - (32 + 2 * PADDING) * scale - ringOutset));
        const rtl = this.feature._rtl();
        const position = i => {
            const x = i * (width + SPACING * scale);
            const w = i === this.items.length ? 40 * scale : width;
            return rtl ? rowWidth - x - w : x;
        };
        const previousWidth = this.geometry?.rowWidth ?? rowWidth;
        this.geometry = {width, height, rowWidth, viewportWidth, rowHeight, inset, nameY};
        this.monitorIndex = index;
        this.row.set_size(rowWidth, rowHeight);
        this.row.set_position(inset, inset);
        this.holder.set_size(rowWidth + 2 * inset, rowHeight + 2 * inset);
        this.viewport.set_size(viewportWidth + 2 * inset, rowHeight + 2 * inset);
        if (this.editable)
            this._layoutScrollArrows(viewportWidth + 2 * inset, rowHeight + 2 * inset, inset, height, scale);
        const adjustment = this.viewport.hadjustment;
        const previousOffset = adjustment.value;
        const offset = this.active < 0 ? Math.max(0, Math.min(rowWidth - viewportWidth,
            active * (width + SPACING * scale) + width / 2 - viewportWidth / 2)) : previousOffset;
        adjustment.set_values(Math.round(offset), 0, rowWidth + 2 * inset, (width + SPACING * scale),
            viewportWidth, viewportWidth + 2 * inset);
        if (this.editable)
            this._queueScrollArrows();
        // Card positions are physical x coordinates. St's offset in RTL is
        // measured from the right, which is also the menu's anchored side.
        const offsetChange = adjustment.value - previousOffset;
        const scrollShift = rtl ? rowWidth - previousWidth - offsetChange : offsetChange;
        all.forEach((item, i) => {
            const x = Math.round(position(i));
            const drawn = item.x === undefined ? x : item.x + item.column.translation_x + scrollShift;
            const changed = item.x !== undefined && (item.x !== x || scrollShift !== 0);
            item.x = x;
            const w = item.workspace ? width : Math.round(40 * scale);
            item.column.set_position(x, 0);
            item.column.set_size(w, item.workspace ? rowHeight : height);
            if (!item.workspace) {
                if (changed && !reset) {
                    item.column.remove_transition('translation-x');
                    item.column.translation_x = Math.round(drawn - x);
                    this._easeDrag(item.column, {translation_x: 0}, 200);
                }
                return;
            }
            item.card.set_size(width, height);
            item.thumbnail.set_scale(width / monitor.width, height / monitor.height);
            (item.nameButton ?? item.label).set_position(0, nameY);
            (item.nameButton ?? item.label).set_size(width, nameHeight);
            if (item.entry) {
                item.entry.set_position(0, nameY);
                item.entry.set_size(width, nameHeight);
            }
            item.column.set_pivot_point(0.5, height / (2 * rowHeight));
            if (this.editable)
                this._layoutControls(item, i === active, width, height);
            if (changed && !reset) {
                // FLIP from our stored slot plus the current translation. Cards,
                // thumbnails and focus all survive reorder/add/removal.
                item.column.remove_transition('translation-x');
                item.column.translation_x = Math.round(drawn - x);
                this._easeDrag(item.column, {translation_x: 0}, 200);
            } else if (!old.has(item.workspace) && !reset) {
                item.column.opacity = 0;
                this._easeDrag(item.column, {opacity: 255}, 150);
            }
        });
        const current = Math.max(0, Math.min(this.items.length - 1, active));
        const x = position(current);
        this.ring.set_position(x - ringOutset, -ringOutset);
        this.ring.set_size(width + 2 * ringOutset, height + 2 * ringOutset);
        if (!this.editable) {
            const textWidth = this.items[current].label.clutter_text.get_preferred_width(-1)[1];
            const pillWidth = Math.min(width, Math.ceil(textWidth + 20 * scale));
            this.pill.set_position(Math.round(x + (width - pillWidth) / 2), nameY);
            this.pill.set_size(pillWidth, nameHeight);
        }
        this.ring.visible = this.pill.visible = !this.editable;
        this.row.set_child_above_sibling(this.ring, null);
        this._stack();
        this.active = active;
    }

    _editableItem(item) {
        const {column, label, workspace} = item;
        column.style_class = 'andromeda-desk-label-card';
        // The live thumbnail and clones are display-only. Pick the preview
        // surface itself so the filter can distinguish it from the name/buttons.
        item.card.reactive = true;
        column.reactive = column.can_focus = column.track_hover = true;
        item.ring = accessible(new St.Widget({style_class: `${PREFIX}-ring`}));
        item.pill = new St.Widget({style_class: 'andromeda-desk-label-name-pill', opacity: 0});
        item.pencil = new DeskIcon({icon_name: 'document-edit-symbolic', icon_size: DESK_NAME_PENCIL_SIZE, opacity: 0});
        column.add_child(item.ring);
        column.remove_child(label);
        item.nameContents = new DeskNameContents(label, item.pill, item.pencil, NAME_OUTSET);
        const nameButton = new St.Button({child: item.nameContents, can_focus: true, track_hover: true,
            style_class: 'andromeda-desk-label-name-button'});
        item.nameButton = nameButton;
        item.nameSizeDirty = true;
        item.current = false;
        const growth = new St.Adjustment({actor: nameButton, lower: 0, upper: 1, value: 0});
        item.growth = growth;
        item.growthTarget = 0;
        const growthId = growth.connect('notify::value', () => {
            item.nameContents.syncGrowth(growth.value, item.current, this._editing === item);
            if (nameButton.mapped)
                item.nameContents.queue_relayout();
        });
        nameButton.connect('destroy', () => {
            growth.disconnect(growthId);
            growth.remove_transition('value');
        });
        watchDeskName(label, nameButton, () => {
            item.nameSizeDirty = true;
            this._queueUpdate();
        });
        nameButton.set_cursor_type(Clutter.CursorType.TEXT);
        column.add_child(item.nameButton);
        nameButton.connectObject('clicked', () => this._startRename(item),
            'notify::hover', () => {
                this._syncNameGrowth(item);
                this.menu.tooltip(nameButton, this._editing || this._drag ? '' : nameButton.accessible_name);
            }, 'key-focus-in', () => this._syncNameGrowth(item, true),
            'key-focus-out', () => this._syncNameGrowth(item, false),
            'notify::mapped', () => this._syncNameGrowth(item), column);
        for (const kind of ['merge', 'close']) {
            const button = accessible(new St.Button({style_class: `andromeda-desk-label-${kind}`,
                opacity: 0, reactive: false, can_focus: false, track_hover: true, child: new St.Icon(kind === 'close'
                    ? {icon_name: 'window-close-symbolic', icon_size: 12}
                    : {gicon: Gio.icon_new_for_string(`${this.feature._extension.path}/icons/desk-merge-symbolic.svg`), icon_size: 12})}));
            item[kind] = button;
            column.add_child(button);
            button.connectObject('clicked', () => {
                if (this._drag || this.items.length <= 1 || !this.items.includes(item))
                    return;
                this._finishRename();
                this.menu.tooltip(button, '');
                if (kind === 'close')
                    this.feature._desks.removeDesk(workspace.index());
                else
                    this.feature._desks.combineDesk(workspace.index());
            }, 'notify::hover', () => this.menu.tooltip(button, button.accessible_name), column);
        }
        column.connectObject('notify::hover', () => this._syncHover(item), column);
        workspace.connectObject('window-added', () => this._queueUpdate(),
            'window-removed', () => this._queueUpdate(), column);
        this.row.add_child(column);
        return item;
    }

    _layoutControls(item, active, width, height) {
        const scale = unit();
        const ringOutset = RING_OUTSET * scale;
        item.ring.visible = active;
        item.ring.set_position(-ringOutset, -ringOutset);
        item.ring.set_size(width + 2 * ringOutset, height + 2 * ringOutset);
        this._syncNameGrowth(item);
        for (const [kind, offset] of [['close', 24], ['merge', 48]]) {
            item[kind].set_position(Math.round(this.feature._rtl() ? (offset - 20) * scale : width - offset * scale), 4 * scale);
            item[kind].set_size(20 * scale, 20 * scale);
        }
        item.close.accessible_name = 'Close desk and windows';
        const index = item.workspace.index();
        item.merge.accessible_name = `Combine with ${this.feature._desks.getName(index > 0 ? index - 1 : 1)}`;
        this._syncHover(item);
    }

    _syncNameGrowth(item, focused = item.nameButton.has_key_focus()) {
        const editing = this._editing === item;
        const blocked = this._editing || this._drag || this._exits.has(item) || this._frozen;
        const target = Number(!blocked && (item.nameButton.hover || focused));
        if (blocked || !item.nameButton.mapped) {
            item.growth.remove_transition('value');
            item.growth.value = target;
        } else if (target !== item.growthTarget) {
            easeAdjustment(item.growth, target, {duration: this._dragDuration(target ? 150 : 100)}, EMPHASIZED_DECELERATE);
        }
        item.growthTarget = target;
        item.nameContents.syncGrowth(item.growth.value, item.current, editing);
    }

    _syncHover(item) {
        if (!this.editable)
            return;
        const shown = item.column.hover && this.items.length > 1 && !this._drag?.started &&
            !this._exits.has(item) && !this._destroyed;
        for (const kind of ['close', 'merge']) {
            const visible = Boolean(shown && (kind === 'close' || item.workspace.list_windows().some(window =>
                !isHiddenPlayerWindow(window) && !window.is_on_all_workspaces())));
            const button = item[kind];
            button.reactive = visible;
            if (item[`${kind}Shown`] === visible)
                continue;
            item[`${kind}Shown`] = visible;
            this._easeDrag(button, {opacity: visible ? 255 : 0}, visible ? 300 : 133);
            // Changing pickability needs a repick even for a still pointer.
            button.queue_relayout();
        }
    }

    _startRename(item, empty = false) {
        if (!this.editable || this._drag || !this.items.includes(item) ||
            this._workspaceIndex(item.workspace) < 0 || this._editing === item)
            return;
        this._finishRename();
        this.menu.tooltip(item.nameButton, '');
        if (!item.entry) {
            item.entry = new St.Entry({style_class: 'andromeda-desk-label-entry', can_focus: true, visible: false});
            const text = item.entry.clutter_text;
            text.single_line_mode = true;
            text.max_length = DESK_NAME_MAX_LENGTH;
            text.editable = false;
            text.connectObject('key-focus-in', () => {
                if (this._editing === item) {
                    text.editable = true;
                    text.set_cursor_position(-1);
                }
            }, 'key-focus-out', () => {
                // A popup unmap drops key focus while Clutter is still walking
                // its children. Finish the rename after that traversal.
                if (this._editing === item && !this._renameIdle) {
                    this._renameIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
                        this._renameIdle = 0;
                        if (this._editing === item && !text.has_key_focus())
                            this._finishRename();
                        return GLib.SOURCE_REMOVE;
                    });
                }
            }, 'activate', () => {
                this._finishRename();
                item.column.grab_key_focus();
            }, item.column);
            item.column.add_child(item.entry);
        }
        this._editing = item;
        item.entry.text = empty ? '' : limitDeskName(this.feature._desks.getName(item.workspace.index()));
        item.initialName = item.entry.text;
        const {width, nameY, rowHeight} = this.geometry;
        item.entry.set_position(0, nameY);
        item.entry.set_size(width, rowHeight - nameY);
        for (const record of this.items)
            this._syncNameGrowth(record);
        item.nameButton.hide();
        item.entry.show();
        item.entry.grab_key_focus();
    }

    _finishRename(commit = true) {
        if (this._renameIdle)
            GLib.source_remove(this._renameIdle);
        this._renameIdle = 0;
        const item = this._editing;
        if (!item)
            return;
        this._editing = null;
        item.entry.clutter_text.editable = false;
        const index = this._workspaceIndex(item.workspace);
        if (commit && !this._destroyed && index >= 0 && item.entry.text !== item.initialName)
            this.feature._desks.renameDesk(index, item.entry.text);
        item.entry.hide();
        item.nameButton.show();
        this._queueUpdate();
    }

    _addDesk() {
        if (this._drag || !this.feature._desks.canAddDesk)
            return;
        this._finishRename();
        const workspace = this.feature._desks.addDesk();
        if (!workspace)
            return;
        this.update(global.workspace_manager.get_active_workspace_index());
        const item = this.items.find(record => record.workspace === workspace);
        if (item) {
            const adjustment = this.viewport.hadjustment;
            easeAdjustment(adjustment, adjustment.upper - adjustment.page_size, {duration: this._dragDuration(200)});
            this._startRename(item, true);
        }
    }

    // Called before the menu's keyboard controller too, so cursor keys stay in
    // the entry. Printable keys propagate to ClutterText, never to card keynav.
    editKey(key, state = 0) {
        if (!this.editable)
            return Clutter.EVENT_PROPAGATE;
        if (this._editing) {
            if ([Clutter.KEY_Escape, Clutter.KEY_Return, Clutter.KEY_KP_Enter].includes(key)) {
                const item = this._editing;
                this._finishRename(key !== Clutter.KEY_Escape);
                item.column.grab_key_focus();
                this._keyReleases.add(key);
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        }
        if (this._drag) {
            if (key === Clutter.KEY_Escape)
                this._cancelDeskDrag();
            this._keyReleases.add(key);
            return Clutter.EVENT_STOP;
        }
        const focus = global.stage.get_key_focus();
        const item = focus ? this.items.find(record => record.column.contains(focus)) : null;
        if (!item)
            return Clutter.EVENT_PROPAGATE;
        if (key === Clutter.KEY_F2) {
            this._startRename(item);
        } else if ([Clutter.KEY_Left, Clutter.KEY_Right].includes(key) && state & Clutter.ModifierType.CONTROL_MASK) {
            if (this._exits.size)
                return Clutter.EVENT_STOP;
            this._finishRename();
            const index = this._workspaceIndex(item.workspace);
            const target = index + (key === Clutter.KEY_Left ? -1 : 1) * (this.feature._rtl() ? -1 : 1);
            if (index >= 0 && target >= 0 && target < global.workspace_manager.n_workspaces) {
                this.feature._desks.reorderDesk(index, target);
                this.update(global.workspace_manager.get_active_workspace_index());
                item.column.grab_key_focus();
            }
        } else if ([Clutter.KEY_Return, Clutter.KEY_KP_Enter, Clutter.KEY_space].includes(key)) {
            if (focus === item.nameButton)
                this._startRename(item);
            else
                this.menu.activate(item.workspace);
        } else {
            return Clutter.EVENT_PROPAGATE;
        }
        this._keyReleases.add(key);
        return Clutter.EVENT_STOP;
    }

    _editEvent(event) {
        if (this._destroyed)
            return Clutter.EVENT_PROPAGATE;
        const type = event.type();
        if (type === Clutter.EventType.KEY_RELEASE && this._keyReleases.delete(event.get_key_symbol()))
            return Clutter.EVENT_STOP;
        if (type === Clutter.EventType.KEY_PRESS)
            return this.editKey(event.get_key_symbol(), event.get_state());
        const press = type === Clutter.EventType.BUTTON_PRESS || type === Clutter.EventType.TOUCH_BEGIN;
        const release = type === Clutter.EventType.BUTTON_RELEASE || type === Clutter.EventType.TOUCH_END ||
            type === Clutter.EventType.TOUCH_CANCEL;
        const touch = [Clutter.EventType.TOUCH_BEGIN, Clutter.EventType.TOUCH_UPDATE,
            Clutter.EventType.TOUCH_END, Clutter.EventType.TOUCH_CANCEL].includes(type);
        const token = touch ? event.get_event_sequence().get_slot() : press || release ? event.get_button() : null;
        const device = touch ? event.get_source_device() : null;
        const releases = touch ? this._touchReleases.get(device) : this._buttonReleases;
        const ownedRelease = release && releases?.delete(token);
        if (touch && ownedRelease && !releases.size)
            this._touchReleases.delete(device);
        const rememberRelease = () => {
            if (releases)
                releases.add(token);
            else
                this._touchReleases.set(device, new Set([token]));
        };
        const motion = type === Clutter.EventType.MOTION || type === Clutter.EventType.TOUCH_UPDATE;
        const scrollPress = this._scrollPress;
        if (scrollPress && touch === scrollPress.touch && device === scrollPress.device) {
            if (release && token === scrollPress.token)
                this._stopScrollPress();
            if (motion && (!touch || token === scrollPress.token)) {
                const [ok, x, y] = this.viewport.transform_stage_point(...event.get_coords());
                if (!ok || this._scrollArrowAt(x, y) !== scrollPress.arrow)
                    this._stopScrollPress();
            }
        }
        const drag = this._drag;
        if (press && drag) {
            rememberRelease();
            this._cancelDeskDrag();
            return Clutter.EVENT_STOP;
        }
        if (!drag && press && (touch || token === Clutter.BUTTON_PRIMARY)) {
            const actor = global.stage.get_event_actor(event);
            const arrow = this._scrollArrows.find(({button}) => button.visible && actor && button.contains(actor));
            if (arrow) {
                rememberRelease();
                this._startScrollPress(arrow, touch, token, device);
                return Clutter.EVENT_STOP;
            }
            const item = this.items.find(record => actor && record.card.contains(actor));
            if (!item || this._exits.size)
                return Clutter.EVENT_PROPAGATE;
            this._stopScrollPress();
            this._finishRename();
            item.column.grab_key_focus();
            rememberRelease();
            this._drag = {item, start: event.get_coords(), touchSlot: touch ? token : null, device,
                touch, activeWorkspace: global.workspace_manager.get_active_workspace(), phase: 'press', edge: 0};
            for (const record of this.items)
                this._syncNameGrowth(record);
            return Clutter.EVENT_STOP;
        }
        if (!drag || touch !== drag.touch || touch && (token !== drag.touchSlot || device !== drag.device))
            return ownedRelease ? Clutter.EVENT_STOP : Clutter.EVENT_PROPAGATE;
        if (type === Clutter.EventType.TOUCH_CANCEL) {
            this._cancelDeskDrag();
        } else if (motion) {
            const [x, y] = event.get_coords();
            if (drag.phase === 'press' && this.items.length > 1 &&
                Math.hypot(x - drag.start[0], y - drag.start[1]) >= St.Settings.get().drag_threshold * unit())
                this._startDeskDrag(drag);
            if (drag.phase === 'drag')
                this._moveDeskDrag(drag, x, y);
        } else if (release) {
            if (drag.phase === 'drag')
                this._dropDeskDrag(drag);
            else if (drag.phase === 'press') {
                const valid = this._dragValid(drag);
                this._drag = null;
                if (valid)
                    this.menu.activate(drag.item.workspace);
                else
                    this._queueUpdate();
            }
        }
        return Clutter.EVENT_STOP;
    }

    _workspaceIndex(workspace) {
        const manager = global.workspace_manager;
        for (let i = 0; i < manager.n_workspaces; i++) {
            if (manager.get_workspace_by_index(i) === workspace)
                return i;
        }
        return -1;
    }

    _dragValid(drag) {
        const manager = global.workspace_manager;
        return manager.get_active_workspace() === drag.activeWorkspace && manager.n_workspaces === this.items.length &&
            this.items.every((item, i) => manager.get_workspace_by_index(i) === item.workspace);
    }

    _startDeskDrag(drag) {
        if (!this._dragValid(drag) || this.items.some(item => item.column.get_transition('translation-x') || item.column.get_transition('opacity'))) {
            this._cancelDeskDrag(true);
            return;
        }
        drag.grab = global.stage.grab(this.row);
        if (!drag.grab) {
            this._cancelDeskDrag(true);
            return;
        }
        drag.started = true;
        drag.phase = 'drag';
        drag.from = drag.gap = this.items.indexOf(drag.item);
        drag.order = [...this.items];
        drag.slots = this.items.map(item => ({item, center: item.x + this.geometry.width / 2}));
        drag.slot = drag.slots[drag.from];
        drag.pointer = drag.start;
        drag.offset = this.viewport.hadjustment.value;
        this.viewport.hadjustment.remove_transition('value');
        const [, x] = this.viewport.transform_stage_point(...drag.start);
        drag.pointerOffset = drag.slot.center - (x - this.geometry.inset + this._physicalScrollOffset());
        this.row.set_child_above_sibling(drag.item.column, null);
        for (const item of this.items) {
            item.column.remove_transition('translation-x');
            item.column.translation_x = 0;
            this._syncHover(item);
        }
        this.menu.tooltip(drag.item.column, '');
        this._easeDrag(drag.item.column, {scale_x: 1.08, scale_y: 1.08}, 150);
    }

    _dragDuration(duration) {
        const settings = St.Settings.get();
        return !this._destroyed && settings.enable_animations &&
            settings.reducedMotion !== St.ReducedMotion.REDUCE ? duration : 0;
    }

    _easeDrag(actor, values, duration, onComplete = null) {
        easeActor(actor, {...values, duration: this._dragDuration(duration), ...(onComplete ? {onComplete} : {})});
    }

    _physicalScrollOffset() {
        const adjustment = this.viewport.hadjustment;
        return this.feature._rtl() ? adjustment.upper - adjustment.page_size - adjustment.value : adjustment.value;
    }

    _moveDeskDrag(drag, pointerX, pointerY) {
        if (this._drag !== drag || drag.phase !== 'drag')
            return;
        drag.pointer = [pointerX, pointerY];
        const [ok, viewportX, viewportY] = this.viewport.transform_stage_point(pointerX, pointerY);
        if (!ok)
            return;
        const {width, viewportWidth, rowWidth} = this.geometry;
        const offset = this._physicalScrollOffset();
        // The adjustment is authoritative during its notify, before ScrollView
        // has necessarily moved its child. Use the fixed viewport's coordinates.
        const x = viewportX - this.geometry.inset + offset;
        const max = Math.max(0, rowWidth - viewportWidth);
        const left = offset + width / 2;
        const right = offset + viewportWidth - width / 2;
        const clamp = (n, a, b) => Math.max(a, Math.min(b, n));
        const travel = clamp(x + drag.pointerOffset, offset > 0.5 ? left : -Infinity,
            offset < max - 0.5 ? right : Infinity);
        const center = clamp(clamp(x + drag.pointerOffset, left, right),
            Math.min(...drag.slots.map(slot => slot.center)), Math.max(...drag.slots.map(slot => slot.center)));
        drag.item.column.translation_x = Math.round(center - drag.slot.center);
        const sign = this.feature._rtl() ? -1 : 1;
        for (const direction of [1, -1]) {
            while (drag.gap + direction >= 0 && drag.gap + direction < drag.order.length) {
                const next = drag.gap + direction;
                if ((travel - drag.slots[next].center) * direction * sign <= 0)
                    break;
                const neighbor = drag.order[next];
                drag.order[drag.gap] = neighbor;
                drag.order[next] = drag.item;
                this._easeDrag(neighbor.column, {translation_x: Math.round(drag.slots[drag.gap].center -
                    drag.slots.find(slot => slot.item === neighbor).center)}, 200);
                drag.gap = next;
            }
        }
        const edge = center - width * 1.08 / 2 <= offset && offset > 0.5 ? -1 :
            center + width * 1.08 / 2 >= offset + viewportWidth && offset < max - 0.5 ? 1 : 0;
        const arrow = this._scrollArrowAt(viewportX, viewportY);
        this._setDragEdge(drag, arrow?.direction ?? edge, arrow);
    }

    _setDragEdge(drag, direction, arrow) {
        if (drag.edgeDirection === direction && drag.edgeArrow === arrow)
            return;
        if (drag.edge)
            GLib.source_remove(drag.edge);
        drag.edge = 0;
        drag.edgeDirection = direction;
        drag.edgeArrow = arrow;
        if (!direction)
            return;
        const step = () => {
            if (arrow)
                return this._pageScroll(arrow);
            const adjustment = this.viewport.hadjustment;
            const delta = direction * (this.feature._rtl() ? -1 : 1) * (this.geometry.width + SPACING * unit());
            const value = Math.round(Math.max(adjustment.lower, Math.min(adjustment.upper - adjustment.page_size,
                adjustment.value + delta)));
            easeAdjustment(adjustment, value, {duration: this._dragDuration(200)});
            return true;
        };
        if (!arrow)
            step();
        if (drag.edgeDirection !== direction || drag.edgeArrow !== arrow)
            return;
        const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, arrow ? SCROLL_REPEAT : 300, () => {
            const scrolled = step();
            if (drag.edge !== id)
                return GLib.SOURCE_REMOVE;
            if (!scrolled) {
                drag.edge = 0;
                drag.edgeDirection = 0;
                drag.edgeArrow = null;
                return GLib.SOURCE_REMOVE;
            }
            return GLib.SOURCE_CONTINUE;
        });
        drag.edge = id;
    }

    _releaseDeskDragInput(drag) {
        if (drag.edge)
            GLib.source_remove(drag.edge);
        drag.edge = 0;
        drag.edgeDirection = 0;
        drag.edgeArrow = null;
        this.viewport.hadjustment.remove_transition('value');
        drag.grab?.dismiss();
        drag.grab = null;
    }

    _dropDeskDrag(drag) {
        if (!this._dragValid(drag)) {
            this._cancelDeskDrag();
            return;
        }
        this._releaseDeskDragInput(drag);
        drag.phase = 'drop';
        this._easeDrag(drag.item.column, {translation_x: Math.round(drag.slots[drag.gap].center - drag.slot.center),
            scale_x: 1, scale_y: 1}, 200, () => {
            if (this._drag !== drag)
                return;
            // A model change can beat its coalesced idle, even at the last
            // animation tick. Never commit indices from an obsolete preview.
            if (!this._dragValid(drag) || drag.gap !== drag.from && !this.feature._desks.reorderDesk(drag.from, drag.gap)) {
                this._cancelDeskDrag();
                return;
            }
            this._drag = null;
            this.update(global.workspace_manager.get_active_workspace_index());
        });
    }

    _cancelDeskDrag(immediate = false) {
        const drag = this._drag;
        if (!drag)
            return;
        this._releaseDeskDragInput(drag);
        if (!drag.started) {
            this._drag = null;
            this._queueUpdate();
            return;
        }
        if (immediate) {
            this._drag = null;
            for (const item of this.items) {
                item.column.remove_all_transitions();
                item.column.translation_x = 0;
                item.column.set_scale(1, 1);
            }
            this._queueUpdate();
            return;
        }
        if (drag.phase === 'cancel')
            return;
        drag.phase = 'cancel';
        easeAdjustment(this.viewport.hadjustment, drag.offset, {duration: this._dragDuration(200)});
        for (const item of this.items) {
            if (item !== drag.item)
                this._easeDrag(item.column, {translation_x: 0}, 200);
        }
        this._easeDrag(drag.item.column, {translation_x: 0, scale_x: 1, scale_y: 1}, 200, () => {
            if (this._drag !== drag)
                return;
            this._drag = null;
            this.update(global.workspace_manager.get_active_workspace_index());
        });
    }

    focusCard(index) {
        const all = [...this.items, this.newDesk];
        const current = Math.max(0, Math.min(all.length - 1, index));
        all[current].column.grab_key_focus();
        const {rowWidth, viewportWidth} = this.geometry;
        const cardWidth = all[current].column.width;
        const x = this.feature._rtl() ? rowWidth - all[current].x - cardWidth : all[current].x;
        const adjustment = this.viewport.hadjustment;
        const value = Math.round(Math.max(0, Math.min(rowWidth - viewportWidth,
            Math.max(x + cardWidth - viewportWidth, Math.min(x, adjustment.value)))));
        adjustment.remove_transition('value');
        adjustment.value = value;
    }

    _stack() {
        const indices = {};
        global.get_window_actors().forEach((actor, i) => {
            if (!isHiddenPlayerWindow(actor.meta_window))
                indices[actor.meta_window.get_stable_sequence()] = i;
        });
        for (const item of this.items)
            item.thumbnail.syncStacking(indices);
    }

    stopMenuInput() {
        this._frozen = true;
        if (this._idle)
            GLib.source_remove(this._idle);
        this._idle = 0;
        this.actor.disconnectObject(this);
        this._stopScrollPress();
        this._cancelDeskDrag(true);
        this.viewport.hadjustment.remove_transition('value');
        this._removeEditFilter();
    }

    _removeEditFilter() {
        if (this._filter !== undefined)
            Clutter.Event.remove_filter(this._filter);
        this._filter = undefined;
    }

    destroy(fromPopup = false) {
        if (this._destroyed)
            return;
        this.menu?.tooltip(this.viewport, '');
        this._destroyed = true;
        this._stopScrollPress(fromPopup);
        if (this._scrollArrowsIdle)
            GLib.source_remove(this._scrollArrowsIdle);
        this._scrollArrowsIdle = 0;
        // The popup's children (including ScrollView adjustments) are already
        // disposed in its destroy signal. Only release external resources then.
        if (fromPopup) {
            if (this._renameIdle)
                GLib.source_remove(this._renameIdle);
            this._renameIdle = 0;
            this._editing = null;
            if (this._drag?.edge)
                GLib.source_remove(this._drag.edge);
            this._drag?.grab?.dismiss();
            this._drag = null;
        } else {
            this._finishRename(false);
            this._cancelDeskDrag(true);
            const adjustment = this.viewport.hadjustment;
            adjustment?.disconnectObject(this);
            adjustment?.remove_transition('value');
            this.actor?.disconnectObject(this);
            this.newDesk?.column.disconnectObject(this);
        }
        this._removeEditFilter();
        if (this._idle)
            GLib.source_remove(this._idle);
        this._idle = 0;
        this._names.disconnectObject(this);
        if (this.editable)
            this._interfaceSettings.disconnectObject(this);
        this._windowParents.destroy();
        this._changedParents.clear();
        global.workspace_manager.disconnectObject(this);
        global.display.disconnectObject(this);
        this.popup.disconnectObject(this);
        if (this.menu && !fromPopup)
            this.actor.destroy();
        if (!this.menu)
            this.feature._sheets.delete(this);
        this.items = [];
        this._exits.clear();
        this._buttonReleases.clear();
        this._touchReleases.clear();
        this._keyReleases.clear();
        this.popup._andromedaDeskSwitcher = null;
    }
}

export class DeskSwitcherFeature {
    constructor(extension, settings) {
        this._extension = extension;
        this._settings = settings;
    }

    enable() {
        this._enabled = true;
        this._popups = new Set();
        this._sheets = new Set();
        this._mutterSettings = new Gio.Settings({schema_id: 'org.gnome.mutter'});
        const syncWorkspaces = () => {
            this._workspacesOnlyOnPrimary = this._mutterSettings.get_boolean('workspaces-only-on-primary');
        };
        syncWorkspaces();
        this._mutterSettings.connectObject('changed::workspaces-only-on-primary', () => {
            syncWorkspaces();
            this._destroyPopups();
        }, this);
        global.display.connectObject('in-fullscreen-changed', () => {
            if (!this._workspacesOnlyOnPrimary &&
                [...this._popups].some(popup => Main.layoutManager.monitors[popup._andromedaMonitorIndex]?.inFullscreen))
                this._destroyPopups();
        }, this);
        this._injections = new InjectionManager();
        const feature = this;
        this._injections.overrideMethod(WorkspaceSwitcherPopup.MonitorWorkspaceSwitcherPopup.prototype, 'redisplay',
            original => function (active) {
                if (!feature._enabled)
                    return original.call(this, active);
                if (!feature._workspacesOnlyOnPrimary) {
                    const index = this.get_constraints()[0].index;
                    this.visible = index === this.get_parent()._andromedaMonitorIndex;
                    if (!this.visible)
                        return;
                }
                if (!this._andromedaDeskSwitcher) {
                    this._andromedaDeskSwitcher = new DeskSheet(feature, this);
                    feature._sheets.add(this._andromedaDeskSwitcher);
                }
                this._andromedaDeskSwitcher.update(active);
            });
        this._injections.overrideMethod(WorkspaceSwitcherPopup.WorkspaceSwitcherPopup.prototype, 'display',
            original => function (active) {
                if (!feature._enabled)
                    return original.call(this, active);
                if (!feature._workspacesOnlyOnPrimary) {
                    const layout = Main.layoutManager;
                    const index = global.display.get_current_monitor();
                    this._andromedaMonitorIndex = layout.monitors[index] ? index : layout.primaryIndex;
                    if (layout.monitors[this._andromedaMonitorIndex]?.inFullscreen) {
                        this.destroy();
                        return;
                    }
                }
                if (!feature._popups.has(this)) {
                    feature._popups.add(this);
                    this.connectObject('destroy', () => feature._popups.delete(this), feature);
                }
                this._activeWorkspaceIndex = active;
                if (this._timeoutId)
                    GLib.source_remove(this._timeoutId);
                this._timeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 600, () => {
                    this._onTimeout();
                    return GLib.SOURCE_REMOVE;
                });
                this._redisplayAllPopups();
                const visible = this.visible;
                this.remove_all_transitions();
                if (!visible)
                    this.opacity = 0;
                this.show();
                this.ease({opacity: 255, duration: motionTime(visible ? 0 : 100),
                    mode: Clutter.AnimationMode.EASE_OUT_QUAD});
            });
        this._injections.overrideMethod(WorkspaceSwitcherPopup.WorkspaceSwitcherPopup.prototype, '_onTimeout',
            original => function () {
                if (!feature._enabled)
                    return original.call(this);
                this._timeoutId = 0;
                this.ease({opacity: 0, duration: motionTime(100),
                    mode: Clutter.AnimationMode.EASE_OUT_QUAD, onComplete: () => this.destroy()});
            });
        Main.layoutManager.connectObject('monitors-changed', () => this._destroyPopups(), this);
    }

    _destroyPopups() {
        const popups = new Set(this._popups);
        if (Main.wm._workspaceSwitcherPopup)
            popups.add(Main.wm._workspaceSwitcherPopup);
        for (const popup of popups)
            popup.destroy();
        for (const sheet of this._sheets)
            sheet.popup.destroy();
    }

    disable() {
        this._enabled = false;
        this._destroyPopups();
        this._mutterSettings.disconnectObject(this);
        this._mutterSettings = null;
        global.display.disconnectObject(this);
        Main.layoutManager.disconnectObject(this);
        this._injections.clear();
        this._injections = null;
    }
}
