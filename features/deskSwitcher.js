import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Graphene from 'gi://Graphene';
import Pango from 'gi://Pango';
import St from '../lib/st.js';

import {InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Background from 'resource:///org/gnome/shell/ui/background.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as WorkspaceSwitcherPopup from 'resource:///org/gnome/shell/ui/workspaceSwitcherPopup.js';
import {WindowClone, WorkspaceThumbnail} from 'resource:///org/gnome/shell/ui/workspaceThumbnail.js';

import {isDisposed} from '../lib/a11y.js';
import {deskName, DESK_NAME_MAX_LENGTH, limitDeskName} from '../lib/desksSettings.js';
import {DeskIcon} from '../lib/deskIcon.js';
import {DeskNameContents, watchDeskName} from '../lib/deskNameContents.js';
import {DESK_NAME_PENCIL_SIZE} from '../lib/deskNameGeometry.js';
import {registerGlassProvider, unregisterGlassProvider} from '../lib/glassRegistration.js';
import {easeActor, easeAdjustment, EMPHASIZED_DECELERATE, motionTime} from '../lib/motion.js';
import {RevealBounds, RoundedBoxClip} from '../lib/roundedClip.js';
import {addSoftShadow} from '../lib/softShadow.js';
import {subtractBar, taskbarEdge, taskbarTable} from '../lib/taskbarGeometry.js';
import {isHiddenPlayerWindow, WindowParentWatch} from '../lib/hiddenWindows.js';

const PREFIX = 'andromeda-desk-switcher';
const SPACING = 12;
const PADDING = 16;
const RING_OUTSET = 2;
// At this floor, 14 desks fit a 1280 px work area.
const MIN_WIDTH = 70;
const CARD_WIDTH = 136;
const CARD_HEIGHT = 85;
const NAME_HEIGHT = 22;
const NAME_GAP = RING_OUTSET + 8;
const NAME_OUTSET = 6;
const SCROLL_ARROW_WIDTH = 36;
const SCROLL_REPEAT = 1000;
const SCROLL_CURVE = [0.2, 0, 0.4, 1];
const REFLOW_DURATION = 200;
const EXIT_DURATION = 160;
const unit = () => St.ThemeContext.get_for_stage(global.stage).scale_factor;
const accessible = actor => {
    actor.add_accessible_state(Atk.StateType.HORIZONTAL);
    return actor;
};

const DeskMenuRowLayout = GObject.registerClass(
class DeskMenuRowLayout extends Clutter.LayoutManager {
    _init() {
        super._init();
        this.contentWidth = 0;
        this.geometry = {rowWidth: 0, rowHeight: 0, inset: 0};
        this.rtl = false;
    }

    setGeometry(geometry, rtl) {
        const {rowWidth, rowHeight, viewportWidth, inset} = geometry;
        // When the row fits, use the animated page width for the scroll range.
        const contentWidth = rowWidth > viewportWidth ? rowWidth + 2 * inset : 0;
        if (this.geometry.rowWidth === rowWidth && this.geometry.rowHeight === rowHeight &&
            this.geometry.inset === inset && this.contentWidth === contentWidth && this.rtl === rtl)
            return;
        this.contentWidth = contentWidth;
        this.geometry = geometry;
        this.rtl = rtl;
        this.layout_changed();
    }

    vfunc_get_preferred_width() {
        return [this.contentWidth, this.contentWidth];
    }

    vfunc_get_preferred_height() {
        const {rowHeight, inset} = this.geometry;
        const height = rowHeight + 2 * inset;
        return [height, height];
    }

    vfunc_allocate(container, box) {
        const {rowWidth, rowHeight, inset} = this.geometry;
        // Keep the ring inside the inset and the row aligned to the leading edge.
        const x = this.rtl ? box.x2 - inset - rowWidth : box.x1 + inset;
        const y = box.y1 + inset;
        container.get_first_child().allocate(new Clutter.ActorBox({x1: x, y1: y, x2: x + rowWidth, y2: y + rowHeight}));
    }
});

// The arrow fills the drawn sheet, keeping the circle centered on the previews during reflow.
const DeskArrowLayout = GObject.registerClass(
class DeskArrowLayout extends Clutter.LayoutManager {
    _init() {
        super._init();
        this.size = this.inset = this.below = 0;
    }

    setGeometry(size, inset, below) {
        if (this.size === size && this.inset === inset && this.below === below)
            return;
        this.size = size;
        this.inset = inset;
        this.below = below;
        this.layout_changed();
    }

    vfunc_get_preferred_width() {
        return [this.size, this.size];
    }

    vfunc_get_preferred_height() {
        return [0, 0];
    }

    vfunc_allocate(container, box) {
        const {size, inset, below} = this;
        const y = box.y1 + inset + Math.round((box.get_height() - inset - below - size) / 2);
        container.get_first_child().allocate(new Clutter.ActorBox({x1: box.x1, y1: y, x2: box.x1 + size, y2: y + size}));
    }
});

const DeskArrowButton = GObject.registerClass(
class DeskArrowButton extends St.Button {
    _init(params) {
        super._init(params);
        this.scrollShown = false;
    }

    _circleGeometry() {
        const face = this.child.allocation;
        const {x1, y1, x2} = this.child.get_first_child().allocation;
        return [face.x1 + x1, face.y1 + y1, (x2 - x1) / 2];
    }

    _pickHalfWidth(radius, row) {
        const dy = Math.max(Math.abs(row - radius), Math.abs(row + 1 - radius));
        return Math.sqrt(Math.max(0, radius * radius - dy * dy));
    }

    vfunc_pick(context) {
        // The adjustment's flag is current even while St reactivity is pending.
        if (!this.scrollShown)
            return;
        const [left, top, radius] = this._circleGeometry();
        const center = left + radius;
        // Clutter picks rectangles. Inscribe one per row to leave the clear corners open.
        for (let row = 0; row < 2 * radius; row++) {
            const dx = this._pickHalfWidth(radius, row);
            if (dx > 0)
                this.pick_box(context, new Clutter.ActorBox({x1: center - dx, y1: top + row, x2: center + dx, y2: top + row + 1}));
        }
    }

    containsPoint(x, y) {
        if (!this.scrollShown)
            return false;
        const [left, top, radius] = this._circleGeometry();
        const dx = this._pickHalfWidth(radius, Math.floor(y - top));
        return x >= left + radius - dx && x < left + radius + dx;
    }
});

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

// StScrollViewFade enables its effect when the adjustment can move by more than 0.1 px.
export function deskScrollOverflows(range) {
    return range > 0.1;
}

function deskScrollArrows({value, lower, upper, page_size}, rtl) {
    const max = upper - page_size;
    const overflow = deskScrollOverflows(max - lower);
    // Once the effect is enabled, St fades each edge with any remaining travel.
    const start = overflow && value > lower;
    const end = overflow && value < max;
    return rtl ? {left: end, right: start} : {left: start, right: end};
}

function deskPhysicalScrollOffset({value, upper, page_size}, rtl) {
    // StViewport mirrors the adjustment before truncating its paint translation.
    return Math.trunc(rtl ? upper - page_size - value : value);
}

// Move only as far as needed to show the span from the leading edge.
export function deskScrollReveal(value, max, pageSize, span, edgeInset = 0, rowInset = 0, rtl = false) {
    const clamp = offset => Math.max(0, Math.min(max, offset));
    const round = offset => clamp(Math.round(offset));
    if (!span)
        return round(value);

    const [start, itemEnd, end = itemEnd] = span;
    const lead = start + rowInset;
    const trail = end - rowInset;
    if (!edgeInset) {
        const padded = Math.min(start, Math.max(end - pageSize, value));
        return round(Math.min(lead, Math.max(trail - pageSize, padded)));
    }
    const overlay = edgeInset + rowInset;
    value = clamp(value);
    const painted = rtl ? max - Math.trunc(max - value) : Math.trunc(value);
    const findTarget = clearEnd => {
        const bounds = offset => [
            Math.max(trail, clearEnd + (offset < max ? overlay : 0)) - pageSize,
            lead - (offset > 0 ? overlay : 0),
        ];
        const isClear = (offset, position = offset) => {
            const [first, last] = bounds(offset);
            return position >= first && position <= last;
        };
        const nearest = offset => {
            const [first, last] = bounds(offset);
            return round(Math.min(last, Math.max(first, painted)));
        };
        if (isClear(value, painted))
            return round(painted);
        // A move to or from an endpoint changes which overlay needs clearance.
        const target = nearest(value);
        const adjusted = nearest(target);
        if (isClear(adjusted))
            return adjusted;
        if (isClear(target))
            return target;
        if (isClear(0))
            return 0;
        return isClear(max) ? max : null;
    };
    const target = findTarget(trail);
    if (target !== null || end === itemEnd)
        return target ?? round(lead);
    // Keep New desk visible even when only the rename field can clear the overlays.
    return findTarget(itemEnd - rowInset) ?? round(Math.min(lead, Math.max(trail - pageSize, painted)));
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
        this._scrollIdle = 0;
        this._frozen = false;
        this._added = null;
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
            'workareas-changed', () => this._queueGeometryUpdate(),
            'window-created', (_display, window) => this._windowParents.watch(window), this);
        popup.connectObject('destroy', () => this.destroy(true), this);
        if (menu) {
            this.viewport = accessible(new St.ScrollView({
                hscrollbar_policy: St.PolicyType.EXTERNAL, vscrollbar_policy: St.PolicyType.NEVER,
                reactive: true, enable_mouse_scrolling: false, x_expand: this.editable, y_expand: this.editable}));
            this.actor = this.viewport;
            this.row = accessible(new St.Widget());
            this._rowLayout = new DeskMenuRowLayout();
            const content = accessible(new St.Viewport({layout_manager: this._rowLayout}));
            content.add_child(this.row);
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
                    adjustment.value + delta * (this.geometry.width + SPACING * unit()))));
                return Clutter.EVENT_STOP;
            }, this);
            if (this.editable) {
                this._sourceActors = [];
                const geometryMoved = () => {
                    if (this._drag)
                        this._queueGeometryUpdate();
                };
                for (let actor = menu.sourceActor; actor && actor !== global.stage; actor = actor.get_parent()) {
                    actor.connectObject('notify::allocation', geometryMoved,
                        'notify::translation-x', geometryMoved, 'notify::translation-y', geometryMoved, this);
                    this._sourceActors.push(actor);
                }
                this.viewport.connectObject('notify::allocation', geometryMoved, this);
                this._interfaceSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
                this._interfaceSettings.connectObject('changed::text-scaling-factor', () => {
                    for (const item of this.items)
                        item.nameSizeDirty = true;
                    let nameHeight;
                    if (this._drag) {
                        for (const {label} of this.items)
                            label.ensure_style();
                        nameHeight = this._menuNameHeight(this.items, unit());
                    }
                    this._queueGeometryUpdate(nameHeight);
                }, this);
                this._themeContext = St.ThemeContext.get_for_stage(global.stage);
                this._themeContext.connectObject('notify::scale-factor', () => this._queueGeometryUpdate(), this);
                Main.layoutManager.connectObject('monitors-changed', () => this._queueGeometryUpdate(), this);
                this.row.reactive = true;
                // Filters precede PopupMenuManager's CAPTURE actions, even while
                // the menu owns a modal grab. Never give its click gesture a
                // preview press or the matching release (including outside).
                this._filter = Clutter.Event.add_filter(null, event => this._editEvent(event));
                const syncArrows = () => this._syncScrollArrows();
                this.viewport.hadjustment.connectObject('notify::value', () => {
                    syncArrows();
                    if (this._drag?.phase === 'drag')
                        this._queueScrollSync();
                }, 'notify::upper', syncArrows, 'notify::page-size', syncArrows, 'notify::lower', syncArrows, this);
                global.workspace_manager.connectObject('active-workspace-changed', () => this._queueUpdate(),
                    'notify::n-workspaces', () => this._queueGeometryUpdate(), this);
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
        this.actor = accessible(new St.Widget({layout_manager: new Clutter.BinLayout(), x_expand: false, y_expand: false}));
        this.actor.add_child(this.viewport);
        // St looks up directional icon variants using the default direction.
        const mirroredIcons = Clutter.get_default_text_direction() === Clutter.TextDirection.RTL;
        this._scrollArrows = [-1, 1].map(direction => {
            const side = direction < 0 ? 'left' : 'right';
            const circle = accessible(new St.Bin({style_class: 'andromeda-desk-label-scroll-circle',
                child: new St.Icon({icon_name: (direction < 0) !== mirroredIcons ? 'pan-start-symbolic' : 'pan-end-symbolic',
                    style_class: 'andromeda-desk-label-scroll-icon',
                    x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER})}));
            const face = accessible(new St.Widget({
                layout_manager: new DeskArrowLayout(), x_expand: true, y_expand: true}));
            face.add_child(circle);
            const button = accessible(new DeskArrowButton({style_class: 'andromeda-desk-label-scroll-arrow',
                accessible_name: direction < 0 ? 'Scroll left' : 'Scroll right',
                x_expand: true, y_expand: true, reactive: false, track_hover: true, can_focus: false, opacity: 0, child: face}));
            const arrow = {direction, side, button, face, circle};
            // Clutter propagates text direction on parenting and mirrors START/END.
            const align = () => {
                const rtl = button.text_direction === Clutter.TextDirection.RTL;
                button.x_align = (direction < 0) !== rtl ? Clutter.ActorAlign.START : Clutter.ActorAlign.END;
            };
            button.connectObject('clicked', () => {
                if (!this._drag && button.scrollShown)
                    this._pageScroll(arrow);
            }, 'notify::hover', () => {
                if (!button.hover && this._scrollPress?.arrow === arrow && !this._scrollPress.touch)
                    this._stopScrollPress();
            }, 'notify::text-direction', align, button);
            this.actor.add_child(button);
            align();
            return arrow;
        });
    }

    _layoutScrollArrows(height, inset, below, scale) {
        const size = SCROLL_ARROW_WIDTH * scale;
        for (const {button, face} of this._scrollArrows) {
            button.set_size(size, height);
            face.layout_manager.setGeometry(size, inset, below);
        }
    }

    // Spans use the adjustment's leading edge and reserve the inset on both sides.
    // The optional third edge brings New desk with the last desk without
    // counting the pill toward the width of the item being revealed.
    _scrollSpan(item, index, count, {width, rowWidth, inset}, pageSize) {
        const lead = index * (width + SPACING * unit());
        const end = rowWidth + 2 * inset;
        if (index === count)
            return [lead, end];
        const cardEnd = lead + width + 2 * inset;
        const withNewDesk = index === count - 1 && rowWidth - lead <= pageSize &&
            (item === this._editing || item.workspace === this._added);
        return withNewDesk ? [lead, cardEnd, end] : [lead, cardEnd];
    }

    _focusedCardInView(rtl) {
        const focus = global.stage.get_key_focus();
        if (!focus || !this.geometry)
            return null;
        const item = [...this.items, this.newDesk].find(item => item.column.contains(focus));
        if (!item)
            return null;
        const {width, rowWidth, inset} = this.geometry;
        const slotWidth = item.workspace ? width : 40 * this._scale;
        // The preview and its column both scale around their horizontal center.
        const center = item.x + item.column.translation_x + slotWidth / 2;
        const drawnWidth = slotWidth * item.column.scale_x * (item.preview ? item.preview.scale_x : 1);
        const adjustment = this.viewport.hadjustment;
        const {upper, page_size: pageSize} = adjustment;
        const rowX = rtl ? upper - inset - rowWidth : inset;
        const start = rowX + center - drawnWidth / 2 - deskPhysicalScrollOffset(adjustment, rtl);
        return start >= 0 && start + drawnWidth <= pageSize ? item : null;
    }

    _reveal(item) {
        const adjustment = this.viewport.hadjustment;
        const count = this.items.length;
        const index = item === this.newDesk ? count : this.items.indexOf(item);
        const span = this._scrollSpan(item, index, count, this.geometry, adjustment.page_size);
        adjustment.remove_transition('value');
        adjustment.value = this._scrollReveal(adjustment.value, adjustment.upper,
            adjustment.page_size, span);
    }

    _scrollRevealInset(range) {
        if (!this.editable || !deskScrollOverflows(range))
            return 0;
        const fade = this.viewport.get_theme_node().get_length('-st-hfade-offset');
        // The span already reserves the row inset at both edges.
        return Math.max(0, Math.ceil(Math.max(SCROLL_ARROW_WIDTH * unit(), fade)) - this.geometry.inset);
    }

    _scrollReveal(value, upper, pageSize, span) {
        const range = upper - pageSize;
        const edgeInset = span ? this._scrollRevealInset(range) : 0;
        return deskScrollReveal(value, range, pageSize, span, edgeInset, this.geometry.inset, this.geometry.rtl);
    }

    _syncScrollArrows() {
        const shown = deskScrollArrows(this.viewport.hadjustment, this.feature._rtl());
        // StViewport writes the range in allocation. Paint and pick can follow it immediately.
        for (const {side, button} of this._scrollArrows) {
            if (button.scrollShown === shown[side])
                continue;
            button.scrollShown = shown[side];
            button.opacity = button.scrollShown ? 255 : 0;
            this._queueScrollSync();
        }
    }

    _queueScrollSync() {
        if (this._scrollIdle || this._frozen || this._destroyed)
            return;
        this._scrollIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            this._scrollIdle = 0;
            if (this._scrollPress && !this._scrollPress.arrow.button.scrollShown)
                this._stopScrollPress();
            let repick = false;
            for (const {button} of this._scrollArrows) {
                if (button.reactive === button.scrollShown)
                    continue;
                button.reactive = button.scrollShown;
                repick = true;
            }
            if (repick)
                this.actor.queue_relayout();
            if (this._drag?.phase === 'drag')
                this._moveDeskDrag(this._drag, ...this._drag.pointer);
            return GLib.SOURCE_REMOVE;
        });
    }

    _cancelScrollSync() {
        if (this._scrollIdle)
            GLib.source_remove(this._scrollIdle);
        this._scrollIdle = 0;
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
        // The point is relative to the viewport. The arrows are its siblings.
        const viewport = this.viewport.allocation;
        x += viewport.x1;
        y += viewport.y1;
        return this._scrollArrows.findLast(({button}) => {
            const {x1, y1} = button.allocation;
            return button.containsPoint(x - x1, y - y1);
        }) ?? null;
    }

    _startScrollPress(arrow, touch, token, device) {
        if (this._scrollPress || !this._pageScroll(arrow) || !arrow.button.scrollShown)
            return;
        arrow.button.add_style_pseudo_class('active');
        const press = {arrow, touch, token, device};
        this._scrollPress = press;
        press.repeat = GLib.timeout_add(GLib.PRIORITY_DEFAULT, SCROLL_REPEAT, () => {
            if (this._pageScroll(arrow) && this._scrollPress === press)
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

    _queueGeometryUpdate(nameHeight) {
        if (this._drag)
            this._checkDragGeometry(this._menuGeometryInputs(), nameHeight ?? this.geometry.nameHeight);
        this._queueUpdate();
    }

    _dragGeometry({index, bounds, scale, workAreaX, workAreaY, workAreaWidth, workAreaHeight,
        width, height, count, viewportLimit}, nameHeight) {
        const anchor = isDisposed(this.menu.sourceActor) ? [null, null] : this.menu.sourceAnchor();
        const {x1, x2, y1, y2} = this.viewport.allocation;
        return [...anchor, ...this.viewport.get_transformed_position(), x2 - x1, y2 - y1,
            index, bounds, scale, workAreaX, workAreaY, workAreaWidth, workAreaHeight, width, height,
            nameHeight, count, viewportLimit];
    }

    _viewportStageVertices() {
        // Project the stored allocation without forcing layout during the drop.
        const {x1, x2, y1, y2} = this.viewport.allocation;
        return [0, y2 - y1].flatMap(y => [0, x2 - x1].map(x =>
            this.viewport.apply_relative_transform_to_point(global.stage, new Graphene.Point3D({x, y, z: 0}))));
    }

    _checkDragGeometry(inputs, nameHeight) {
        const drag = this._drag;
        if (drag.geometryInvalidated)
            return;
        const current = inputs && this._dragGeometry(inputs, nameHeight);
        if (current && current.every((value, i) => Object.is(value, drag.geometry[i])))
            return;
        drag.geometryInvalidated = true;
        this._setDragEdge(drag, 0, null);
        this.viewport.hadjustment.remove_transition('value');
        if (drag.started) {
            for (const {column} of this.items)
                column.remove_all_transitions();
        }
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
        const bottomBar = edge === 'bottom';
        const bottom = Math.max(monitor.y + monitor.height - (workArea.y + workArea.height) + 12 * scale,
            bottomBar ? (taskbarTable(this.feature._settings, monitor).thickness + 12) * scale : 0);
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
        let target = column;
        if (this.editable)
            return this._editableItem({workspace, column, card, thumbnail, label});
        column.add_child(card);
        column.add_child(label);
        if (this.menu) {
            target = new St.Button({child: column, style_class: 'andromeda-desk-label-card', can_focus: true,
                accessible_name: this.feature._desks.getName(workspace.index())});
            target.connectObject('clicked', () => this.menu.activate(workspace), this);
        }
        this.row.add_child(target);
        // The moving pill stays behind all the labels; the ring stays on top.
        this.row.set_child_above_sibling(this.ring, null);
        return {workspace, column: target, card, thumbnail, label, preview: card, nameRow: label};
    }

    _menuGeometryInputs() {
        const index = this.menu.monitorIndex ?? Main.layoutManager.primaryIndex;
        const monitor = Main.layoutManager.monitors[index];
        if (!monitor)
            return null;
        const scale = unit();
        const bounds = `${monitor.x},${monitor.y},${monitor.width},${monitor.height}`;
        const {x: workAreaX, y: workAreaY, width: workAreaWidth, height: workAreaHeight} =
            Main.layoutManager.getWorkAreaForMonitor(index);
        const availableWidth = this.menu.maxWidth ?? workAreaWidth;
        // The painted surface adds 16 dp at each end, plus the lead card's ring outset.
        const viewportLimit = Math.max(0, Math.floor(availableWidth - (32 + 2 * PADDING + RING_OUTSET) * scale));
        const count = global.workspace_manager.n_workspaces;
        const spacing = SPACING * scale;
        const newDeskWidth = 40 * scale;
        const width = this.editable ? Math.max(MIN_WIDTH * scale, Math.floor(Math.min(CARD_WIDTH * scale,
            (viewportLimit - count * spacing - newDeskWidth) / count))) : CARD_WIDTH * scale;
        const height = Math.round(width * CARD_HEIGHT / CARD_WIDTH);
        return {index, monitor, bounds, scale, workAreaX, workAreaY, workAreaWidth, workAreaHeight,
            availableWidth, viewportLimit, width, height, count, spacing, newDeskWidth};
    }

    _menuNameHeight(items, scale) {
        let nameHeight = Math.round(NAME_HEIGHT * scale);
        for (const {label} of items) {
            nameHeight = Math.max(nameHeight,
                Math.ceil(label.clutter_text.get_preferred_height(-1)[1]) + (this.editable ? 4 * scale : 0));
        }
        return nameHeight;
    }

    _updateMenu(active) {
        const inputs = this._menuGeometryInputs();
        if (!inputs) {
            this._cancelDeskDrag(true);
            return;
        }
        const {index, monitor, bounds, scale, workAreaX, workAreaY, workAreaWidth, workAreaHeight,
            availableWidth, viewportLimit, width, height, count, spacing, newDeskWidth} = inputs;
        const manager = global.workspace_manager;
        const workspaces = Array.from({length: count}, (_, i) => manager.get_workspace_by_index(i));
        // Thumbnails take their size, porthole and wallpaper from the monitor's
        // geometry: rebuild them when it changes, even at the same index and scale.
        const reset = this.monitorIndex !== index || this._scale !== scale || this._bounds !== bounds;
        const rtl = this.feature._rtl();
        const ringOutset = RING_OUTSET * scale;
        const old = reset ? new Map() : new Map(this.items.map(item => [item.workspace, item]));
        const items = workspaces.map(workspace => old.get(workspace) ?? this._item(workspace, index));
        items.forEach((item, i) => {
            const name = this.feature._desks.getName(i);
            if (item.label.text !== name)
                item.label.text = name;
            if (this.editable)
                item.nameButton.accessible_name = `Rename ${name}`;
            item.column.accessible_name = `${name}, desk ${i + 1} of ${count}`;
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
        });
        const nameHeight = this._menuNameHeight(items, scale);
        const nameY = height + NAME_GAP * scale;
        const rowHeight = nameY + nameHeight;
        const inset = (this.editable ? 9 : RING_OUTSET) * scale;
        const rowWidth = count * (width + spacing) + newDeskWidth;
        const viewportWidth = Math.min(rowWidth, viewportLimit);
        const geometry = {width, height, rowWidth, viewportWidth, viewportLimit, rowHeight, inset, nameY, nameHeight,
            workAreaX, workAreaY, workAreaWidth, workAreaHeight, availableWidth, rtl};
        const previous = this.geometry ?? geometry;
        const geometryChanged = Object.keys(geometry).some(key => geometry[key] !== previous[key]);
        const membershipChanged = old.size !== count || items.some(item => !old.has(item.workspace));
        let dragGeometryChanged = false;
        if (this._drag) {
            this._checkDragGeometry(inputs, nameHeight);
            dragGeometryChanged = this._drag.geometryInvalidated;
            if (!dragGeometryChanged && !membershipChanged) {
                if (!this._dragValid(this._drag))
                    this._cancelDeskDrag();
                // Preserve the gap and its translations through a same-size refresh.
                return;
            }
        }

        const focused = reset ? null : this._focusedCardInView(rtl);
        if (this._drag)
            this._cancelDeskDrag(true);
        if (reset) {
            this._finishRename(false);
            for (const item of [...this.items, ...this._exits])
                item.column.destroy();
            this._exits.clear();
        }
        for (const item of old.values()) {
            if (workspaces.includes(item.workspace))
                continue;
            if (this._editing === item)
                this._finishRename(false);
            this._exits.add(item);
            item.preview.remove_all_transitions();
            item.nameRow.remove_all_transitions();
            item.column.reactive = false;
            if (this.editable)
                this._syncNameGrowth(item);
            this._syncHover(item);
            this._easeDrag(item.column, {scale_x: 0.75, scale_y: 0.75, opacity: 0}, EXIT_DURATION, () => {
                this._exits.delete(item);
                item.column.destroy();
            });
        }
        this.items = items;
        this._scale = scale;
        this._bounds = bounds;
        if (!this.newDesk) {
            const button = new St.Button({can_focus: true, track_hover: true, accessible_name: 'New desk',
                style_class: 'andromeda-desk-label-new', child: new St.Icon({
                    icon_name: 'list-add-symbolic', style_class: 'andromeda-desk-label-add-icon',
                    x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER})});
            button.connectObject('clicked', () => this.editable ? this._addDesk() : this.menu.add(), this);
            button.connectObject('notify::hover', () => this.menu.tooltip(button,
                this.feature._desks.canAddDesk ? 'New desk' : '14 desks is the limit'), this);
            this.row.add_child(button);
            this.newDesk = {column: button, card: button};
        }
        const canAdd = this.feature._desks.canAddDesk;
        // Keep the limit pill focusable for key navigation and its explanation.
        this.newDesk.column.accessible_name = canAdd ? 'New desk' : 'New desk, 14 desks is the limit';
        this.newDesk.column[canAdd ? 'add_accessible_state' : 'remove_accessible_state'](Atk.StateType.SENSITIVE);
        const all = [...items, this.newDesk];
        const position = i => {
            const x = i * (width + spacing);
            const w = i === count ? newDeskWidth : width;
            return rtl ? rowWidth - x - w : x;
        };
        const sheetWidth = viewportWidth + 2 * inset;
        const sheetHeight = rowHeight + 2 * inset;
        const workAreaChanged = previous.workAreaX !== workAreaX || previous.workAreaY !== workAreaY ||
            previous.workAreaWidth !== workAreaWidth || previous.workAreaHeight !== workAreaHeight ||
            previous.availableWidth !== availableWidth;
        const nameResized = previous.nameHeight !== nameHeight;
        const {x1, y1, x2, y2} = this.actor.allocation;
        const drawnWidth = x2 - x1;
        const drawnHeight = y2 - y1;
        // Reflow starts from the drawn page and reserves its name height. If
        // the work area changed, reveal against the new page immediately.
        const reflow = membershipChanged && !reset && !workAreaChanged && !nameResized && !dragGeometryChanged &&
            Number.isFinite(drawnWidth);
        // Before first allocation, even a same-size membership change needs
        // to lay out the incoming names and set the new scroll range.
        const snap = reset || !reflow && (geometryChanged || membershipChanged || dragGeometryChanged);
        const reordered = !reflow && !snap && this.items.some((item, i) =>
            item.x !== undefined && item.x !== Math.round(position(i)));
        const adjustment = this.viewport.hadjustment;
        // Prefer the rename field, then the added desk, then a key-focused card already in view.
        const anchor = this._editing ?? this.items.find(item => item.workspace === this._added) ??
            (all.includes(focused) ? focused : null);
        this.geometry = geometry;
        this.monitorIndex = index;
        if (reflow || snap) {
            this.actor.remove_transition('width');
            this.actor.remove_transition('height');
            if (reflow)
                this.actor.set_size(drawnWidth, drawnHeight);
            else
                this.actor.set_size(sheetWidth, sheetHeight);
        }
        if (snap && !reset) {
            for (const item of this._exits)
                item.column.destroy();
            this._exits.clear();
        }
        this._rowLayout.setGeometry(this.geometry, rtl);
        if (this.editable)
            this._layoutScrollArrows(sheetHeight, inset, rowHeight - height + inset, scale);
        let scrollShift = 0;
        // Let StViewport manage the range between layout changes so refreshes preserve the drawn offset.
        if (reflow || snap || reordered) {
            const previousOffset = adjustment.value;
            const previousPhysical = deskPhysicalScrollOffset(adjustment, rtl);
            const previousRange = adjustment.upper - adjustment.page_size;
            // Reveal against the drawn page during reflow. StViewport clamps as the page grows.
            const pageSize = reflow ? Math.ceil(drawnWidth) : snap ? sheetWidth : adjustment.page_size;
            const upper = reordered ? adjustment.upper : Math.max(this._rowLayout.contentWidth, pageSize);
            const origin = this.active < 0 ? active * (width + spacing) + width / 2 - viewportWidth / 2 : previousOffset;
            const span = anchor ? this._scrollSpan(anchor, all.indexOf(anchor), count, this.geometry, pageSize) : null;
            const offset = this._scrollReveal(origin, upper, pageSize, span);
            adjustment.remove_transition('value');
            if (reordered)
                adjustment.value = offset;
            else
                adjustment.set_values(offset, 0, upper, width + spacing, viewportWidth, pageSize);
            // Preserve the painted position relative to the menu's anchored edge.
            const offsetChange = deskPhysicalScrollOffset(adjustment, rtl) - previousPhysical;
            const rangeChange = adjustment.upper - adjustment.page_size - previousRange;
            scrollShift = rtl ? rowWidth - previous.rowWidth + offsetChange - rangeChange : offsetChange;
        }
        if (this.editable)
            this._syncScrollArrows();
        if (reflow) {
            for (const {column, x} of this._exits) {
                // Seed from the drawn position and keep exits inside the closing edge when the row fits.
                const drawn = x + column.translation_x + scrollShift;
                const target = viewportWidth === rowWidth
                    ? Math.max(-inset, Math.min(rowWidth + inset - column.width, drawn)) : drawn;
                column.remove_transition('translation-x');
                column.translation_x = drawn - x;
                this._easeDrag(column, {translation_x: target - x}, EXIT_DURATION);
            }
        }
        // An appended card opens its slot in the old gap before New desk.
        const addOrigin = reflow ? this.newDesk.x + this.newDesk.column.translation_x + scrollShift +
            (rtl ? newDeskWidth + spacing / 2 : -spacing / 2) : 0;
        all.forEach((item, i) => {
            const {column, preview, nameRow} = item;
            const x = Math.round(position(i));
            const drawn = item.x === undefined ? x : item.x + column.translation_x + scrollShift;
            const changed = item.x !== undefined && (item.x !== x || scrollShift !== 0);
            item.x = x;
            column.set_position(x, 0);
            if (!item.workspace) {
                if (snap) {
                    this._settle(column);
                    column.remove_transition('height');
                    column.set_size(newDeskWidth, height);
                } else if (reflow || changed) {
                    column.remove_transition('translation-x');
                    column.translation_x = reflow ? drawn - x : Math.round(drawn - x);
                    const target = {translation_x: 0};
                    if (reflow) {
                        const drawnHeight = column.allocation.get_height();
                        column.remove_transition('height');
                        column.height = Number.isFinite(drawnHeight) ? drawnHeight : previous.height;
                        target.height = height;
                    }
                    this._easeDrag(column, target, REFLOW_DURATION);
                }
                column.opacity = canAdd ? 255 : 97;
                return;
            }
            column.set_size(width, rowHeight);
            item.card.set_size(width, height);
            item.thumbnail.set_scale(width / monitor.width, height / monitor.height);
            if (this.editable)
                preview.set_size(width, height);
            nameRow.set_position(0, nameY);
            column.set_pivot_point(0.5, height / (2 * rowHeight));
            if (this.editable)
                this._layoutControls(item, i === active, width, height);
            const entering = !old.has(item.workspace) && !reset;
            if (snap) {
                this._settle(column);
                this._settle(preview);
                nameRow.remove_all_transitions();
                nameRow.translation_x = nameRow.translation_y = 0;
                nameRow.set_size(width, nameHeight);
            } else if (reflow) {
                const centerX = entering ? addOrigin : drawn + previous.width / 2;
                const drawnWidth = entering ? 0 : previous.width * preview.scale_x;
                const drawnHeight = entering ? 0 : previous.height * preview.scale_y;
                column.remove_transition('translation-x');
                column.translation_x = centerX - x - width / 2;
                this._easeDrag(column, {translation_x: 0}, REFLOW_DURATION);

                preview.remove_all_transitions();
                preview.set_pivot_point(0.5, 0.5);
                // Translate by half the height change to keep the top edge fixed.
                preview.translation_y = (drawnHeight - height) / 2;
                preview.set_scale(drawnWidth / width, drawnHeight / height);
                this._easeDrag(preview, {translation_y: 0, scale_x: 1, scale_y: 1}, REFLOW_DURATION);

                // Keep the name at its measured height and lay it out at the
                // drawn preview width. The shared progress keeps the gap fixed.
                nameRow.remove_all_transitions();
                nameRow.set_size(drawnWidth, nameHeight);
                nameRow.translation_x = (width - drawnWidth) / 2;
                nameRow.translation_y = drawnHeight - height;
                this._easeDrag(nameRow, {width, translation_x: 0, translation_y: 0}, REFLOW_DURATION);
            } else if (changed) {
                // FLIP from our stored slot plus the current translation. Cards,
                // thumbnails and focus all survive reorder/add/removal.
                column.remove_transition('translation-x');
                column.translation_x = Math.round(drawn - x);
                this._easeDrag(column, {translation_x: 0}, REFLOW_DURATION);
            }
            if (entering && !snap) {
                column.opacity = 0;
                this._easeDrag(column, {opacity: 255}, 150);
            }
        });
        if (reflow)
            this._easeDrag(this.actor, {width: sheetWidth, height: sheetHeight}, REFLOW_DURATION);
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

    _settle(column) {
        for (const property of ['translation-x', 'translation-y', 'scale-x', 'scale-y', 'opacity'])
            column.remove_transition(property);
        column.translation_x = column.translation_y = 0;
        column.set_scale(1, 1);
        column.opacity = 255;
    }

    _editableItem(item) {
        const {column, card, label, workspace} = item;
        column.style_class = 'andromeda-desk-label-card';
        // The live thumbnail and clones are display-only. Pick the preview
        // surface itself so the filter can distinguish it from the name/buttons.
        card.reactive = true;
        column.reactive = column.can_focus = column.track_hover = true;
        const preview = item.preview = accessible(new St.Widget());
        const nameRow = item.nameRow = accessible(new St.Widget({layout_manager: new Clutter.BinLayout()}));
        column.add_child(preview);
        column.add_child(nameRow);
        preview.add_child(card);
        item.ring = accessible(new St.Widget({style_class: `${PREFIX}-ring`}));
        item.pill = new St.Widget({style_class: 'andromeda-desk-label-name-pill', opacity: 0});
        item.pencil = new DeskIcon({icon_name: 'document-edit-symbolic', icon_size: DESK_NAME_PENCIL_SIZE, opacity: 0});
        preview.add_child(item.ring);
        item.nameContents = new DeskNameContents(label, item.pill, item.pencil, NAME_OUTSET);
        const nameButton = new St.Button({child: item.nameContents, x_expand: true, y_expand: true, can_focus: true, track_hover: true,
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
        nameRow.add_child(nameButton);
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
            preview.add_child(button);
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
            item.entry = new St.Entry({style_class: 'andromeda-desk-label-entry', x_expand: true, y_expand: true,
                can_focus: true, visible: false});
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
                text.editable = false;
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
            }, GObject.ConnectFlags.AFTER, 'activate', () => {
                this._finishRename();
                item.column.grab_key_focus();
            }, item.column);
            item.entry.connect('destroy', () => {
                if (text.has_key_focus())
                    global.stage.set_key_focus(null);
            });
            item.nameRow.add_child(item.entry);
        }
        this._editing = item;
        item.entry.text = empty ? '' : limitDeskName(this.feature._desks.getName(item.workspace.index()));
        item.initialName = item.entry.text;
        for (const record of this.items)
            this._syncNameGrowth(record);
        item.nameButton.hide();
        item.entry.show();
        item.entry.grab_key_focus();
        this._reveal(item);
    }

    _finishRename(commit = true) {
        if (this._renameIdle)
            GLib.source_remove(this._renameIdle);
        this._renameIdle = 0;
        const item = this._editing;
        if (!item)
            return;
        this._editing = null;
        const text = item.entry.clutter_text;
        if (text.has_key_focus())
            global.stage.set_key_focus(null);
        text.editable = false;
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
        this._added = workspace;
        this.update(global.workspace_manager.get_active_workspace_index());
        this._added = null;
        const item = this.items.find(record => record.workspace === workspace);
        if (item)
            this._startRename(item, true);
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
            const arrow = this._scrollArrows.find(({button}) => button.scrollShown && actor && button.contains(actor));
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
            const geometry = this._dragGeometry({...this.geometry, index: this.monitorIndex,
                bounds: this._bounds, scale: this._scale, count: this.items.length}, this.geometry.nameHeight);
            this._drag = {item, start: event.get_coords(), touchSlot: touch ? token : null, device, geometryInvalidated: false,
                touch, geometry, stageVertices: this._viewportStageVertices(),
                activeWorkspace: global.workspace_manager.get_active_workspace(), phase: 'press', edge: 0};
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
        return !drag.geometryInvalidated &&
            manager.get_active_workspace() === drag.activeWorkspace && manager.n_workspaces === this.items.length &&
            this.items.every((item, i) => manager.get_workspace_by_index(i) === item.workspace);
    }

    _startDeskDrag(drag) {
        if (!this._dragValid(drag) || this.actor.get_transition('width') || this.actor.get_transition('height') ||
            this.items.some(item => item.column.get_transition('translation-x') || item.column.get_transition('opacity'))) {
            this._cancelDeskDrag(true);
            return;
        }
        drag.grab = global.stage.grab(this.row);
        if (!drag.grab) {
            this._cancelDeskDrag(true);
            return;
        }
        drag.started = true;
        drag.from = drag.gap = this.items.indexOf(drag.item);
        drag.order = [...this.items];
        drag.slots = this.items.map(item => ({item, center: item.x + this.geometry.width / 2}));
        drag.slot = drag.slots[drag.from];
        drag.pointer = drag.start;
        const adjustment = this.viewport.hadjustment;
        adjustment.remove_transition('value');
        adjustment.value = Math.round(adjustment.value);
        drag.offset = adjustment.value;
        const [, x] = this.viewport.transform_stage_point(...drag.start);
        drag.pointerOffset = drag.slot.center - (x - this.geometry.inset + this._physicalScrollOffset());
        drag.phase = 'drag';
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
        return deskPhysicalScrollOffset(this.viewport.hadjustment, this.feature._rtl());
    }

    _moveDeskDrag(drag, pointerX, pointerY, scroll = true) {
        if (this._drag !== drag || drag.phase !== 'drag' || !this._dragValid(drag))
            return;
        drag.pointer = [pointerX, pointerY];
        const [ok, viewportX, viewportY] = this.viewport.transform_stage_point(pointerX, pointerY);
        if (!ok)
            return;
        const {width, viewportWidth, rowWidth} = this.geometry;
        const offset = this._physicalScrollOffset();
        // Use the fixed viewport and the adjustment's current paint offset.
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
        if (!scroll)
            return;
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
            if (this._drag !== drag || drag.edge !== id)
                return GLib.SOURCE_REMOVE;
            const scrolled = this._dragValid(drag) && step();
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
        this._setDragEdge(drag, 0, null);
        this.viewport.hadjustment.remove_transition('value');
        drag.grab?.dismiss();
        drag.grab = null;
    }

    _dropDeskDrag(drag) {
        if (!this._dragValid(drag)) {
            this._cancelDeskDrag(drag.geometryInvalidated);
            return;
        }
        this._releaseDeskDragInput(drag);
        const adjustment = this.viewport.hadjustment;
        const offset = this._physicalScrollOffset();
        adjustment.value = this.feature._rtl() ? adjustment.upper - adjustment.page_size - offset : offset;
        this._cancelScrollSync();
        this._moveDeskDrag(drag, ...drag.pointer, false);
        drag.phase = 'drop';
        if (this._scrollArrows.some(({button}) => button.reactive !== button.scrollShown))
            this._queueScrollSync();
        this._easeDrag(drag.item.column, {translation_x: Math.round(drag.slots[drag.gap].center - drag.slot.center),
            scale_x: 1, scale_y: 1}, 200, () => {
            if (this._drag !== drag)
                return;
            // The popup can transform without changing the viewport allocation.
            if (this._viewportStageVertices().some(({x, y}, i) =>
                Math.hypot(x - drag.stageVertices[i].x, y - drag.stageVertices[i].y) >= 1)) {
                this._cancelDeskDrag(true);
                return;
            }
            // A model or geometry change can beat its coalesced idle, even
            // at the last animation tick.
            if (!this._dragValid(drag) || drag.gap !== drag.from && !this.feature._desks.reorderDesk(drag.from, drag.gap)) {
                this._cancelDeskDrag(drag.geometryInvalidated);
                return;
            }
            this._drag = null;
            this.update(global.workspace_manager.get_active_workspace_index());
        });
    }

    _cancelDeskDrag(immediate = false) {
        const drag = this._drag;
        if (!drag || !immediate && drag.phase === 'cancel')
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
        const item = all[Math.max(0, Math.min(all.length - 1, index))];
        item.column.grab_key_focus();
        this._reveal(item);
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
        this._cancelScrollSync();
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
        this._cancelScrollSync();
        this._stopScrollPress(fromPopup);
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
            if (this.menu) {
                this.actor.remove_transition('width');
                this.actor.remove_transition('height');
            }
            this.actor?.disconnectObject(this);
            if (this.editable)
                this.viewport.disconnectObject(this);
            this.newDesk?.column.disconnectObject(this);
        }
        this._removeEditFilter();
        if (this._idle)
            GLib.source_remove(this._idle);
        this._idle = 0;
        this._names.disconnectObject(this);
        if (this.editable) {
            this._interfaceSettings.disconnectObject(this);
            this._themeContext.disconnectObject(this);
            Main.layoutManager.disconnectObject(this);
            for (const actor of this._sourceActors) {
                if (!isDisposed(actor))
                    actor.disconnectObject(this);
            }
        }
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
        this._glass = registerGlassProvider(update => {
            for (const {popup} of this._sheets)
                this._registerGlass(popup, update);
        });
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
                    if (feature._glass.update)
                        feature._registerGlass(this, feature._glass.update);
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

    // The pop-up fades as a whole, so the glass sits on it and not on its card.
    _registerGlass(popup, update) {
        update(popup, () => ({flatten: true, sources: [{actor: popup._list}]}));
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
        unregisterGlassProvider(this._glass);
        this._mutterSettings.disconnectObject(this);
        this._mutterSettings = null;
        global.display.disconnectObject(this);
        Main.layoutManager.disconnectObject(this);
        this._injections.clear();
        this._injections = null;
    }
}
