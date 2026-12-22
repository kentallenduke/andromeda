import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {isUserSession} from '../lib/sessionMode.js';
import {HoverTooltip} from '../lib/hoverTooltip.js';
import {addCompactButton} from '../lib/compactCircle.js';
import {PanelLeaveCopy} from '../lib/leaveCopy.js';
import {STANDARD} from '../lib/motion.js';
import {motionTimeline, stopMotionTimeline} from '../lib/motionTimeline.js';
import {arrivalDelay, dropTranslation, outerSlotNeighbors, panelSlotProgress, slotWidth, withClosingSlots,
    DROP_DELAY, DROP_DURATION, LEAVE_FADE_DURATION, SLOT_DURATION} from '../lib/panelArrival.js';
import {panelOverflow, pillPlacement} from '../lib/panelOverflow.js';
import {addSoftShadow, removeSoftShadow} from '../lib/softShadow.js';
import {canAnimateChip} from './quickSharePanelBase.js';

// Leave room for items allocated beyond either side of the right box.
const CLIP_EXTENT = 2 ** 24;

const PanelOverflowLayout = GObject.registerClass(
class PanelOverflowLayout extends Clutter.BoxLayout {
    constructor(feature, original) {
        super({orientation: original.orientation, spacing: original.spacing,
            homogeneous: original.homogeneous});
        this._feature = feature;
        this._slotOrder = [];
    }

    _items(container) {
        return container.get_children().filter(child =>
            child !== this._feature._dots.container && !child._andromedaControlPill && !child._andromedaPanelLeaveCopy &&
            !(child instanceof PanelLeaveCopy)).reverse();
    }

    _isVisible(child) {
        return child.visible && this._feature._arrivalItems?.get(child)?.visible !== false &&
            !this._feature._leaves?.has(child);
    }

    vfunc_get_preferred_width(container, forHeight) {
        if (!this._feature._enabled)
            return super.vfunc_get_preferred_width(container, forHeight);
        const items = this._items(container).filter(child => this._isVisible(child));
        const widths = items.map(child => child.get_preferred_width(forHeight)).filter(pair => pair[1] > 0);
        const gap = Math.max(0, widths.length - 1) * this.spacing;
        return widths.reduce(([min, nat], pair) => [min + pair[0], nat + pair[1]], [gap, gap]);
    }

    measure(container, box) {
        const feature = this._feature;
        const panel = Main.panel;
        const rtl = panel.get_text_direction() === Clutter.TextDirection.RTL;
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const left = panel._leftBox.allocation;
        const center = panel._centerBox.allocation;
        const hasCenter = panel._centerBox.get_children().some(child => child.visible);
        const boundary = rtl
            ? Math.min(left.x1, hasCenter ? center.x1 : left.x1) - 16 * scale
            : Math.max(left.x2, hasCenter ? center.x2 : left.x2) + 16 * scale;
        const origin = container.allocation.x1;
        const outer = rtl ? box.x1 : box.x2;
        const pill = container.get_children().find(child => child.visible && child._andromedaControlPill);
        const gap = 16 * scale;
        const reserve = pill ? pill._andromedaControlPill.short() + gap : 0;
        const available = Math.max(0, (rtl ? boundary - origin - outer : origin + outer - boundary) - reserve);
        const dots = feature._dots.container;
        const children = this._items(container);
        const items = children.filter(child => this._isVisible(child));
        const widths = items.map(child => child.get_preferred_width(-1)[1]);
        const dotsWidth = dots.get_preferred_width(-1)[1];
        const {statusArea} = panel;
        const neverHide = new Set();
        for (const item of [statusArea.quickSettings?.container, statusArea['andromeda-capture-recording']?.container,
            statusArea.screenRecording?.container, statusArea.screenSharing?.container]) {
            const index = items.indexOf(item);
            if (index >= 0)
                neverHide.add(index);
        }
        const closing = new Map(feature._leaves);
        for (const [item, record] of feature._arrivalItems) {
            if (!record.visible && record.departure && !closing.has(item))
                closing.set(item, record.departure);
        }
        // Arrivals reserve their full width. Departures reserve only what the
        // gaps still occupy, including before the later starts their animation.
        let reserved = 0;
        for (const leave of closing.values())
            reserved += slotWidth(leave.progress, leave.span, 0);
        const hidden = panelOverflow(widths, this.spacing, dotsWidth, available - reserved, neverHide);
        return {rtl, outer, dots, dotsWidth, children, items, widths, hidden, closing, pill, boundary, gap, origin};
    }

    vfunc_allocate(container, box) {
        const feature = this._feature;
        if (!feature._enabled) {
            super.vfunc_allocate(container, box);
            return;
        }
        const {rtl, outer, dots, dotsWidth, children, items, widths, hidden, closing, pill, boundary, gap, origin} =
            this.measure(container, box);
        const direction = rtl ? 1 : -1;
        let edge = outer;
        let inner = outer, finalInner = outer;
        const countSlot = (x, width) => {
            inner = rtl ? Math.max(inner, x + width) : Math.min(inner, x);
        };
        // Center in the content width, with spacing on the clock side.
        const position = (width, content, span) => {
            const inset = Math.round((content - width) / 2);
            const x1 = Math.round((rtl ? edge : edge - width) + direction * inset);
            edge += direction * span;
            return x1;
        };
        const indices = new Map(items.map((item, index) => [item, index]));
        const copyBoxes = new Map();
        const order = this._slotOrder = closing.size ? withClosingSlots(children, this._slotOrder, closing) : children;
        for (const child of order) {
            const leave = closing.get(child);
            if (leave) {
                const {progress, width, copy, copyBounds, sourceBox} = leave;
                const content = slotWidth(progress, leave.content, 0);
                const span = slotWidth(progress, leave.span, 0);
                leave.current = {content, span};
                const x = position(width, content, span);
                const attached = children.includes(child);
                if (attached && child.visible) {
                    child.allocate(new Clutter.ActorBox({x1: x, x2: x + width, y1: box.y1, y2: box.y2}));
                    if (child.opacity > 0)
                        countSlot(x, width);
                }
                if (copy) {
                    // The clone paints even a hidden source. Give it back its
                    // stored allocation when normal layout skipped it.
                    const source = sourceBox ? copy.source : null;
                    if (attached && source?.get_parent() && !source.has_allocation())
                        source.allocate(sourceBox);
                    const x1 = x + copyBounds.x;
                    const y1 = Math.round(box.y1 + copyBounds.y);
                    copyBoxes.set(copy, new Clutter.ActorBox({x1, x2: x1 + copyBounds.width,
                        y1, y2: y1 + copyBounds.height}));
                    countSlot(x1, copyBounds.width);
                }
                continue;
            }
            const index = indices.get(child);
            const width = widths[index];
            const record = feature._arrivalItems.get(child);
            if (!(width > 0) || hidden.has(index)) {
                if (record?.visible)
                    record.lastSlot = null;
                continue;
            }
            const {progress = 1, start} = record?.arrival ?? {};
            const content = slotWidth(progress, width, 0, start?.content);
            const span = slotWidth(progress, width, this.spacing, start?.span);
            // A claimed Focus icon paints at the final edge while its slot grows.
            const x1 = record?.arrival?.iconMotion ? Math.round(rtl ? edge : edge - width) : position(width, content, span);
            if (record?.arrival?.iconMotion)
                edge += direction * span;
            child.allocate(new Clutter.ActorBox({x1, x2: x1 + width, y1: box.y1, y2: box.y2}));
            countSlot(x1, width);
            finalInner += direction * (width + this.spacing);
            if (record?.visible) {
                const bounds = child.allocation;
                record.lastSlot = {order, span, content, width: Math.round(bounds.get_width()),
                    height: Math.round(bounds.get_height()), y: Math.round(bounds.y1 - box.y1)};
            }
        }
        const dotsX = hidden.size ? position(dotsWidth, dotsWidth, dotsWidth + this.spacing) : outer;
        if (hidden.size) {
            dots.allocate(new Clutter.ActorBox({x1: dotsX, x2: dotsX + dotsWidth, y1: box.y1, y2: box.y2}));
            countSlot(dotsX, dotsWidth);
            finalInner += direction * (dotsWidth + this.spacing);
        }
        // Overflow previews keep their natural width and leave copies follow
        // their closing slots. Even a copy added before it has a slot needs a box.
        for (const child of container.get_children()) {
            if (!child.visible || child === dots || child._andromedaControlPill)
                continue;
            const copyBox = copyBoxes.get(child);
            if (copyBox) {
                child.allocate(copyBox);
                continue;
            }
            const index = indices.get(child);
            const width = widths[index] ?? 0;
            if (closing.has(child) || (width > 0 && !hidden.has(index)))
                continue;
            const x1 = Math.round(dotsX + (dotsWidth - width) / 2);
            child.allocate(new Clutter.ActorBox({x1, x2: x1 + width, y1: box.y1, y2: box.y2}));
        }
        if (!hidden.size && dots.visible)
            dots.allocate(new Clutter.ActorBox({x1: outer, x2: outer, y1: box.y1, y2: box.y2}));
        let form = null;
        if (pill) {
            const control = pill._andromedaControlPill;
            const panelWidth = Main.panel.allocation.get_width();
            const coordinate = x => rtl ? panelWidth - x : x;
            const left = coordinate(boundary);
            const rightNow = coordinate(origin + inner) - gap;
            const right = coordinate(origin + (finalInner === outer ? outer : finalInner - direction * this.spacing)) - gap;
            const limits = {left, right, rightNow, center: panelWidth / 2};
            const long = control.long(), short = control.short();
            const target = pillPlacement({...limits, long, short});
            const current = pill._andromedaControlPillForm;
            const width = current === 'long' ? long : short;
            const room = Math.max(0, Math.floor(rightNow - left));
            const drawn = target.form === current ? target : pillPlacement({...limits,
                long: Math.min(width, room), short: Math.min(width, room)});
            const x1 = rtl ? panelWidth - drawn.x - drawn.width - origin : drawn.x - origin;
            pill.allocate(new Clutter.ActorBox({x1, x2: x1 + drawn.width, y1: box.y1, y2: box.y2}));
            if (target.form !== current)
                form = {pill, value: target.form};
        }
        feature._setHidden(items.filter((_child, index) => hidden.has(index)).reverse(), form);
    }
});

const OverflowPreview = GObject.registerClass(
class OverflowPreview extends St.Widget {
    constructor(source) {
        super({clip_to_allocation: true});
        this.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._clone = new Clutter.Clone({source});
        this.add_child(this._clone);
        let width = 0;
        let resizeId = 0;
        source.connectObject('notify::allocation', () => {
            const next = source.allocation.get_width();
            if (next === width)
                return;
            width = next;
            // A chip can change width while its clone is in the open overflow.
            if (this.mapped && !resizeId) {
                resizeId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                    resizeId = 0;
                    this.queue_relayout();
                    return GLib.SOURCE_REMOVE;
                });
            }
        }, this);
        this.connect('destroy', () => {
            if (resizeId)
                GLib.source_remove(resizeId);
        });
    }

    // As wide as the item in the bar (a media chip keeps its title), at most 280 dp.
    vfunc_get_preferred_width(forHeight) {
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const width = Math.min(this._clone.source?.get_preferred_width(-1)[1] ?? 0, 280 * scale);
        return [width, width];
    }

    vfunc_get_preferred_height() {
        const height = 40 * St.ThemeContext.get_for_stage(global.stage).scale_factor;
        return [height, height];
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        const source = this._clone.source;
        if (!source)
            return;
        const width = source.allocation.get_width(), height = source.allocation.get_height();
        const scale = Math.min(1, box.get_width() / Math.max(1, width), box.get_height() / Math.max(1, height));
        const w = width * scale, h = height * scale;
        this._clone.allocate(new Clutter.ActorBox({x1: (box.get_width() - w) / 2,
            x2: (box.get_width() + w) / 2, y1: (box.get_height() - h) / 2, y2: (box.get_height() + h) / 2}));
    }
});

export class PanelOverflowFeature {
    constructor(extension) {
        this._extension = extension;
    }

    enable() {
        this._enabled = true;
        this._hidden = [];
        this._pendingHidden = [];
        this._pendingPillForm = null;
        this._records = new Map();
        this._targets = [];
        this._menus = new Set();
        this._dots = new PanelMenu.Button(0.5, 'Hidden top bar items');
        this._dots.accessible_role = Atk.Role.PUSH_BUTTON;
        addCompactButton(this._dots, Main.panel, St.ThemeContext.get_for_stage(global.stage));
        const center = new St.Widget({layout_manager: new Clutter.BinLayout()});
        center.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._dotsIcon = new St.Icon({gicon: new Gio.FileIcon({file: Gio.File.new_for_path(
            `${this._extension.path}/icons/andromeda-more-horiz-symbolic.svg`)}),
        style_class: 'system-status-icon', x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
        center.add_child(this._dotsIcon);
        this._dots.add_child(center);
        this._dots.menu.box.add_style_class_name('andromeda-panel-overflow');
        addSoftShadow(this._dots.menu.box, {radius: 24});
        const row = new PopupMenu.PopupBaseMenuItem({reactive: false, can_focus: false});
        row.add_style_class_name('andromeda-tray-grid-row');
        row.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._row = new St.BoxLayout({style_class: 'andromeda-overflow-row'});
        this._row.add_accessible_state(Atk.StateType.HORIZONTAL);
        row.add_child(this._row);
        this._dots.menu.addMenuItem(row);
        this._tooltip = new HoverTooltip({allow: () => this._dots.menu.isOpen, warm: false});
        this._tooltip.enable();
        this._dots.menu.connectObject('open-state-changed', () => this._tooltip.hide(), this);
        Main.panel.addToStatusArea(`${this._extension.uuid}-panel-overflow`, this._dots);
        this._dots.container.hide();
        this._rightBox = Main.panel._rightBox;
        this._originalLayout = this._rightBox.layout_manager;
        this._layout = new PanelOverflowLayout(this, this._originalLayout);
        this._rightBox.layout_manager = this._layout;
        this._rightBox.queue_relayout();
        this._enableArrivals();
    }

    _enableArrivals() {
        const {layoutManager, panel, sessionMode} = Main;
        const settings = St.Settings.get();
        const theme = St.ThemeContext.get_for_stage(global.stage);
        const desktop = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        const sources = this._arrivalSources = [this._rightBox, panel, layoutManager.panelBox,
            layoutManager, sessionMode, settings, theme, desktop, global.display];
        this._arrivalItems = new Map();
        this._leaves = new Map();
        this._arrivalsReady = false;
        this._settleArrivals = false;
        for (const item of this._rightBox.get_children())
            this._watchArrivalItem(item);
        this._rightBox.connectObject('child-added', (_box, item) => this._watchArrivalItem(item, true),
            'child-removed', (_box, item) => {
                this._detachArrivalItem(item);
                if (this._records.has(item))
                    this._queueSync();
            }, this);

        const settle = () => {
            this._settleArrivals = true;
            this._queueArrivals();
        };
        const checkMotion = () => {
            if (!this._canAnimateArrivals())
                settle();
        };
        const checkFullscreenMotion = () => {
            for (const name of ['focus', 'agents']) {
                const item = this._extension._features?.get(name)?._panel?.container;
                const record = this._arrivalItems.get(item);
                if (record && !this._canAnimateItem(record)) {
                    record.settle = true;
                    this._queueArrivals();
                }
            }
        };
        global.display.connectObject('in-fullscreen-changed', checkFullscreenMotion, this);
        // Defer settlement out of map/unmap and coalesce visibility changes
        // on either side of the session's updated signal into the same batch.
        this._rightBox.connectObject('notify::mapped', checkMotion, this);
        layoutManager.panelBox.connectObject('notify::mapped', checkMotion, this);
        panel.connectObject('notify::mapped', checkMotion, 'notify::translation-y', checkMotion,
            'notify::opacity', checkMotion, 'notify::text-direction', settle, this);
        settings.connectObject('notify::enable-animations', checkMotion, 'notify::reduced-motion', checkMotion,
            'notify::slow-down-factor', checkMotion, this);
        layoutManager.connectObject('monitors-changed', settle, 'startup-complete', settle, this);
        theme.connectObject('notify::scale-factor', settle, this);
        desktop.connectObject('changed::text-scaling-factor', settle, this);
        sessionMode.connectObject('updated', settle, this);

        // Panel overflow enables before some of the indicator features, which
        // may still be importing even after the Shell has finished starting up.
        const ready = () => {
            if (this._arrivalSources === sources)
                this._arrivalsReady = true;
        };
        this._extension.featureReady().then(ready, ready);
    }

    _watchArrivalItem(item, added = false) {
        if (item === this._dots.container || item._andromedaOwnArrival || item._andromedaPanelLeaveCopy || item instanceof PanelLeaveCopy)
            return;
        let record = this._arrivalItems.get(item);
        if (record) {
            record.attached = true;
        } else {
            // PanelMenu.ButtonBox can hide the button while its St.Bin stays visible.
            const child = item.get_first_child();
            const button = child?.container === item ? child : null;
            const focus = this._extension._features?.get('focus');
            const isFocus = focus?._panel?.container === item;
            const focusIcon = isFocus ? focus._icon : null;
            record = {item, button, isFocus, focusIcon, attached: true, visible: item.visible && (!button || button.visible)};
            this._arrivalItems.set(item, record);
            const visibilityChanged = () => this._markArrival(record);
            item.connectObject('notify::visible', visibilityChanged, 'destroy', () => {
                record.destroyed = true;
                this._detachArrivalItem(item);
            }, record);
            button?.connectObject('notify::visible', visibilityChanged, 'destroy', () => {
                record.button = null;
                if (this._leaves.has(item))
                    this._queueArrivals();
            }, record);
            focusIcon?.connectObject('notify::mapped', () => this._queueArrivals(), 'destroy', () => {
                record.focusIcon = null;
                this._queueArrivals();
            }, record);
        }
        if (added)
            this._markArrival(record);
    }

    _markArrival(record) {
        const visible = record.attached && record.item.visible && (!record.button || record.button.visible);
        if (!visible && !record.visible)
            return;
        if (!visible)
            this._markDeparture(record);
        record.visible = visible;
        record.candidate = visible && !record.lastSlot && this._canStartPanelMotion() &&
            this._canAnimateItem(record);
        this._queueArrivals();
    }

    _markDeparture(record) {
        const {item, lastSlot} = record;
        if (record.visible && lastSlot?.span > 0 && this._canStartPanelMotion() && this._canAnimateItem(record) &&
            !this._hidden.includes(item) && !this._pendingHidden.includes(item)) {
            const {order, ...slot} = lastSlot;
            record.departure = {...slot, progress: 1, outerNeighbors: outerSlotNeighbors(order, item)};
        }
    }

    _canStartPanelMotion() {
        return this._arrivalsReady && !Main.layoutManager._startingUp && this._canAnimateArrivals();
    }

    _canAnimateArrivals() {
        return this._rightBox.mapped && canAnimateChip() && St.Settings.get().slow_down_factor > 0;
    }

    _canAnimateItem(record, requireMapped = false) {
        if (record.item._chromeosPanelRole === 'agents')
            return isUserSession(Main.sessionMode) && !Main.layoutManager.primaryMonitor?.inFullscreen;
        if (!record.isFocus)
            return true;
        return isUserSession(Main.sessionMode) && !Main.layoutManager.primaryMonitor?.inFullscreen &&
            (!requireMapped || record.focusIcon?.mapped === true);
    }

    _detachArrivalItem(item) {
        const record = this._arrivalItems.get(item);
        if (!record)
            return;
        this._markDeparture(record);
        record.attached = false;
        record.visible = false;
        record.candidate = false;
        this._queueArrivals();
    }

    _unwatchArrivalItem(record) {
        this._arrivalItems.delete(record.item);
        if (!record.destroyed)
            record.item.disconnectObject(record);
        record.button?.disconnectObject(record);
        record.focusIcon?.disconnectObject(record);
    }

    _queueArrivals() {
        if (!this._enabled || this._arrivalLater)
            return;
        this._arrivalLater = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._arrivalLater = 0;
            this._syncArrivals();
            return GLib.SOURCE_REMOVE;
        });
    }

    _syncArrivals() {
        const box = this._rightBox;
        const settleAll = this._settleArrivals || !this._canAnimateArrivals();
        this._settleArrivals = false;
        // Hidden dots keep the icon size and padding of the last display scale until they are mapped, one frame
        // after the layout already placed them by it.
        if (settleAll) {
            this._dots.ensure_style();
            this._dotsIcon.ensure_style();
        }
        const candidates = new Map();
        for (const record of this._arrivalItems.values()) {
            const {item} = record;
            const settle = settleAll || record.settle || !this._canAnimateItem(record, record.visible);
            record.settle = false;
            const leave = this._leaves.get(item);
            // Let a departure copy the painted Focus frame before releasing the arrival.
            const copyFocusFrame = !settle && !record.visible && !leave && record.departure && record.arrival?.iconMotion;
            if ((settle || !record.visible) && !copyFocusFrame)
                this._finishArrival(record);
            if (!settle && record.candidate && !record.arrival) {
                const gap = leave?.current ?? leave;
                candidates.set(item, gap?.span > 0 ? {span: gap.span, content: gap.content} : undefined);
            }
            if (settle || record.visible || leave?.done) {
                this._finishLeave(item);
                if (!leave && record.departure?.current)
                    box.queue_relayout();
            } else if (leave) {
                if (leave.copy && (!record.attached || (leave.sourceBox && !leave.copy.source)))
                    leave.copy.destroy();
                if (leave.motion && !leave.slot && !leave.motion.holding)
                    this._closeLeave(leave);
            } else if (record.departure) {
                this._startLeave(record);
                if (copyFocusFrame)
                    this._finishArrival(record);
            }
            if (!record.attached && !this._leaves.has(item))
                this._unwatchArrivalItem(record);
            record.candidate = false;
            record.departure = null;
            if (!record.visible)
                record.lastSlot = null;
        }
        if (!candidates.size)
            return;

        const allocation = box.allocation;
        const height = allocation.get_height();
        if (height <= 0)
            return;
        // This later may run before layout sees the new children. Use the same
        // full-width fit calculation against the stored bar geometry.
        const content = box.get_theme_node().get_content_box(new Clutter.ActorBox({
            x1: 0, x2: allocation.get_width(), y1: 0, y2: height,
        }));
        const {items, widths, hidden} = this._layout.measure(box, content);
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const batch = items.filter((item, i) => candidates.has(item) && widths[i] > 0 && !hidden.has(i));
        if (!batch.length)
            return;
        batch.forEach((item, i) => this._startArrival(this._arrivalItems.get(item), height, 6 * scale, arrivalDelay(i),
            candidates.get(item)));
        box.queue_relayout();
        global.stage.queue_redraw();
    }

    _startArrival(record, height, overshoot, delay, start) {
        const {item} = record;
        const base = Math.fround(item.translation_y);
        const arrival = record.arrival = {progress: 0, start, base, translation: base};
        const iconMotion = this._extension._features?.get('qs-icon-motion')?.claimFocusIconArrival(item);
        if (iconMotion) {
            arrival.iconMotion = iconMotion;
        } else if (!this._arrivalClip && !this._rightBox.has_clip && !this._rightBox.clip_to_allocation) {
            this._arrivalClip = [-CLIP_EXTENT, 0, 2 * CLIP_EXTENT, height];
            this._rightBox.set_clip(...this._arrivalClip);
        }
        const translate = elapsed => {
            if (!record.visible || Math.fround(item.translation_y) !== arrival.translation)
                return;
            arrival.translation = Math.fround(base + Math.round(dropTranslation(elapsed, height, overshoot)));
            item.translation_y = arrival.translation;
        };
        // Paint the collapsed slot before the timelines start counting time.
        arrival.paintId = global.stage.connect_after('after-paint', () => {
            global.stage.disconnect(arrival.paintId);
            arrival.paintId = 0;
            if (!record.visible || !item.mapped || this._pendingHidden.includes(item) ||
                this._settleArrivals || record.settle || !this._canAnimateArrivals() || !this._canAnimateItem(record, true)) {
                this._finishArrival(record);
                return;
            }
            if (iconMotion) {
                arrival.slot = motionTimeline(this._rightBox, {duration: SLOT_DURATION, delay,
                    from: 0, to: SLOT_DURATION, update: elapsed => {
                        iconMotion.fade(elapsed);
                        arrival.progress = panelSlotProgress(elapsed);
                        this._rightBox.queue_relayout();
                    }, complete: () => this._finishArrival(record, false)}, arrival);
                arrival.slot.connectObject('started', iconMotion.start, arrival);
                arrival.slot.start();
                return;
            }
            arrival.slot = motionTimeline(this._rightBox, {duration: SLOT_DURATION, delay, curve: STANDARD,
                update: progress => {
                    arrival.progress = progress;
                    this._rightBox.queue_relayout();
                }}, arrival);
            arrival.drop = motionTimeline(this._rightBox, {duration: DROP_DURATION - DROP_DELAY, delay: delay + DROP_DELAY,
                from: DROP_DELAY, to: DROP_DURATION, update: translate,
                complete: () => this._finishArrival(record)}, arrival);
            arrival.slot.start();
            arrival.drop.start();
        });
        if (!iconMotion)
            translate(0);
    }

    _finishArrival(record, cancelIconMotion = true) {
        const arrival = record?.arrival;
        if (!arrival)
            return;
        record.arrival = null;
        if (arrival.paintId)
            global.stage.disconnect(arrival.paintId);
        stopMotionTimeline(arrival.slot, arrival);
        stopMotionTimeline(arrival.drop, arrival);
        if (cancelIconMotion)
            arrival.iconMotion?.cancel();
        if (!record.destroyed && Math.fround(record.item.translation_y) === arrival.translation)
            record.item.translation_y = arrival.base;
        if (this._arrivalClip && ![...this._arrivalItems.values()].some(item => item.arrival && !item.arrival.iconMotion)) {
            if (this._rightBox.has_clip && this._rightBox.get_clip().every((value, i) => value === this._arrivalClip[i]))
                this._rightBox.remove_clip();
            this._arrivalClip = null;
        }
        this._rightBox.queue_relayout();
    }

    // A popup points at its button. Land that button, and the ones that still push it from the screen edge.
    landArrivals(item) {
        const items = this._rightBox.get_children();
        const index = items.indexOf(item);
        const moving = this._leaves.size || [...this._arrivalItems.values()].some(record =>
            record.arrival || record.candidate || record.departure);
        if (index < 0 || !moving)
            return;
        for (const leaving of [...this._leaves.keys()])
            this._finishLeave(leaving);
        for (const record of this._arrivalItems.values())
            record.departure = null;
        this._queueArrivals();
        const land = children => {
            for (const child of children) {
                const record = this._arrivalItems.get(child);
                if (!record)
                    continue;
                record.candidate = false;
                this._finishArrival(record);
            }
            // The popup may be laid out before the bar, so don't leave the bar for the next layout.
            this._rightBox.queue_relayout();
            this._rightBox.get_allocation_box();
        };
        land(items.slice(index));
        // That layout decided the overflow. A hidden item's popup points at the dots, which every slot can move.
        if (index > 0 && this._pendingHidden.includes(item))
            land(items.slice(0, index));
    }

    _startLeave({item, button, attached, departure}) {
        const leave = departure;
        this._leaves.set(item, leave);
        const box = this._rightBox;
        const motion = attached && button && this._extension._features?.get('qs-icon-motion')?.claimFocusIconLeave(item,
            () => this._queueArrivals());
        if (motion) {
            leave.motion = motion;
            this._setLeaveCopy(leave, motion.area, button, true);
            if (motion.holding)
                box.queue_relayout();
            else
                this._closeLeave(leave);
            return;
        }
        // Clutter maps the clone source for painting, but skips any child
        // that is itself hidden. PanelMenu buttons often hide just that child.
        const source = attached ? (button && !button.visible ? button : item) : null;
        const paintOpacity = source?.get_paint_opacity();
        if (paintOpacity && leave.width > 0 && leave.height > 0) {
            const bounds = source.allocation;
            // allocate() subtracts the margins from its input box.
            leave.sourceBox = new Clutter.ActorBox({x1: bounds.x1 - source.margin_left,
                x2: bounds.x2 + source.margin_right, y1: bounds.y1 - source.margin_top,
                y2: bounds.y2 + source.margin_bottom});
            // The copy inherits the box's opacity, just as the source did.
            const opacity = Math.ceil(paintOpacity * 255 / box.get_paint_opacity());
            const copy = new PanelLeaveCopy({source, opacity, reactive: false, accessible_role: Atk.Role.REDUNDANT_OBJECT,
                offscreen_redirect: Clutter.OffscreenRedirect.AUTOMATIC_FOR_OPACITY});
            copy.add_accessible_state(Atk.StateType.HORIZONTAL);
            copy.remove_accessible_state(Atk.StateType.FOCUSABLE);
            this._setLeaveCopy(leave, copy, source, source === button);
            box.add_child(copy);
        }
        this._closeLeave(leave);
    }

    _setLeaveCopy(leave, copy, source, isButton) {
        const bounds = source.allocation;
        leave.copyBounds = {x: isButton ? Math.round(bounds.x1) : 0,
            y: leave.y + (isButton ? Math.round(bounds.y1) : 0),
            width: isButton ? Math.round(bounds.get_width()) : leave.width,
            height: isButton ? Math.round(bounds.get_height()) : leave.height};
        leave.copy = copy;
        copy.connectObject('destroy', () => {
            leave.copy = null;
            stopMotionTimeline(leave.fade, leave);
            leave.fade = null;
        }, leave);
    }

    _closeLeave(leave) {
        const box = this._rightBox;
        const {copy} = leave;
        if (copy) {
            leave.fade = motionTimeline(box, {duration: LEAVE_FADE_DURATION, mode: Clutter.AnimationMode.LINEAR,
                from: copy.opacity, to: 0, update: value => { copy.opacity = Math.round(value); }}, leave);
            leave.fade.start();
        }
        leave.slot = motionTimeline(box, {duration: SLOT_DURATION, curve: STANDARD, from: 1, to: 0,
            update: progress => {
                leave.progress = progress;
                box.queue_relayout();
            }, complete: () => {
                leave.done = true;
                this._queueArrivals();
            }}, leave);
        box.queue_relayout();
        leave.slot.start();
    }

    hasFocusDeparture(item) {
        return !!this._arrivalItems?.get(item)?.departure;
    }

    cancelFocusIconMotion() {
        for (const record of this._arrivalItems?.values() ?? []) {
            if (record.arrival?.iconMotion)
                this._finishArrival(record);
        }
        for (const [item, leave] of this._leaves ?? []) {
            if (leave.motion)
                this._finishLeave(item);
        }
    }

    _finishLeave(item) {
        const leave = this._leaves.get(item);
        if (!leave)
            return;
        this._leaves.delete(item);
        stopMotionTimeline(leave.slot, leave);
        leave.copy?.destroy();
        this._rightBox.queue_relayout();
    }

    _disableArrivals() {
        if (!this._arrivalSources)
            return;
        for (const source of this._arrivalSources)
            source.disconnectObject(this);
        this._arrivalSources = null;
        for (const record of this._arrivalItems.values()) {
            this._finishArrival(record);
            this._finishLeave(record.item);
            this._unwatchArrivalItem(record);
        }
    }

    _setHidden(items, form = this._pendingPillForm) {
        const previous = this._pendingPillForm;
        if (form?.pill === previous?.pill && form?.value === previous?.value &&
            items.length === this._pendingHidden.length && items.every((item, i) => item === this._pendingHidden[i]))
            return;
        this._pendingHidden = items;
        this._pendingPillForm = form;
        this._queueSync();
    }

    _queueSync() {
        if (!this._enabled || this._syncLater)
            return;
        this._syncLater = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._syncLater = 0;
            this._syncHidden();
            return GLib.SOURCE_REMOVE;
        });
    }

    _syncHidden() {
        // An item can be removed after the layout that hid it, also by a handler that runs in the loops below.
        const isPresent = item => this._rightBox.get_children().includes(item);
        const form = this._pendingPillForm;
        this._pendingPillForm = null;
        if (form && isPresent(form.pill) && form.pill.visible)
            form.pill._andromedaControlPill.setForm(form.value);
        let items = this._pendingHidden.filter(isPresent);
        const focus = global.stage.key_focus;
        const hiddenFocus = focus && items.some(item => item === focus || item.contains(focus));
        for (const [item, record] of this._records) {
            if (!items.includes(item)) {
                this._restore(item, record);
                this._records.delete(item);
            }
        }
        for (const item of items) {
            if (!isPresent(item))
                continue;
            this._finishArrival(this._arrivalItems.get(item));
            if (!this._records.has(item))
                this._records.set(item, {nodes: new Map()});
            this._suppress(item, this._records.get(item));
        }
        items = items.filter(isPresent);
        const changed = items.length !== this._hidden.length || items.some((item, i) => item !== this._hidden[i]);
        this._hidden = items;
        this._dots.accessible_name = `${items.length} hidden top bar items`;
        this._dots.container.visible = items.length > 0;
        if (items.length)
            this._rightBox.set_child_above_sibling(this._dots.container, null);
        else
            this._dots.menu.close({animate: false});
        if (hiddenFocus)
            this._dots.grab_key_focus();
        if (changed)
            this._syncTargets();
    }

    _suppress(item, record) {
        const nodes = [];
        const walk = actor => {
            nodes.push(actor);
            for (const child of actor.get_children())
                walk(child);
        };
        walk(item);
        for (const [actor, values] of record.nodes) {
            if (!nodes.includes(actor)) {
                this._restoreNode(actor, values);
                record.nodes.delete(actor);
            }
        }
        for (const actor of nodes) {
            if (record.nodes.has(actor))
                continue;
            const values = new Map();
            for (const [key, value] of [['reactive', false], ['can_focus', false],
                ...(actor === item ? [['opacity', 0]] : [])]) {
                if (key in actor && actor[key] !== value) {
                    values.set(key, {original: actor[key], value});
                    actor[key] = value;
                }
            }
            record.nodes.set(actor, values);
            // Keep owner sensitivity changes suppressed until the actor returns to the bar.
            const suppressInput = key => () => {
                if (actor[key]) {
                    values.set(key, {original: true, value: false});
                    actor[key] = false;
                }
            };
            actor.connectObject('child-added', () => this._queueSync(), 'child-removed', () => this._queueSync(),
                'notify::reactive', suppressInput('reactive'), 'notify::can-focus', suppressInput('can_focus'),
                'destroy', () => {
                    record.nodes.delete(actor);
                    if (actor === item)
                        this._setHidden(this._pendingHidden.filter(child => child !== item));
                }, this);
        }
        // Last: the new color can replace an icon's texture actor, which has to be watched by then.
        if (item instanceof St.Widget)
            item.add_style_class_name('andromeda-overflow-source');
    }

    _restoreNode(actor, values) {
        actor.disconnectObject(this);
        for (const [key, {original, value}] of values) {
            if (actor[key] === value)
                actor[key] = original;
        }
    }

    _restore(item, record) {
        if (record.nodes.has(item) && item instanceof St.Widget)
            item.remove_style_class_name('andromeda-overflow-source');
        for (const [actor, values] of record.nodes)
            this._restoreNode(actor, values);
        record.nodes.clear();
    }

    _indicator(item) {
        return Object.values(Main.panel.statusArea).find(indicator => indicator.container === item || indicator === item) ??
            item.get_first_child()?._delegate ?? item._delegate ?? item.get_first_child() ?? item;
    }

    _syncTargets() {
        this._tooltip.hide();
        const focused = this._targets.find(({button}) => button === global.stage.key_focus)?.item;
        for (const {button} of this._targets)
            button.destroy();
        this._targets = this._hidden.map(item => {
            const indicator = this._indicator(item);
            const button = new St.Button({style_class: 'andromeda-overflow-item', can_focus: true,
                accessible_role: Atk.Role.PUSH_BUTTON,
                accessible_name: indicator.accessible_name || item.accessible_name || ''});
            if (indicator instanceof St.Widget) {
                indicator.connectObject('notify::accessible-name', () => {
                    button.accessible_name = indicator.accessible_name || item.accessible_name || '';
                }, button);
            }
            button.set_child(new OverflowPreview(item));
            let pressEvent = null;
            button.connectObject('button-press-event', (_button, event) => {
                pressEvent = event.copy();
                return Clutter.EVENT_PROPAGATE;
            }, 'clicked', () => {
                this._activate(item, false, pressEvent);
                pressEvent = null;
            }, 'key-press-event', (_button, event) => this._key(item, event), this);
            this._tooltip.add(button, () => button.accessible_name);
            this._row.add_child(button);
            return {item, button};
        });
        if (focused && this._dots.menu.isOpen)
            (this._targets.find(target => target.item === focused)?.button ?? this._targets[0]?.button)?.grab_key_focus();
    }

    _key(item, event) {
        const key = event.get_key_symbol();
        if ([Clutter.KEY_Return, Clutter.KEY_KP_Enter, Clutter.KEY_space].includes(key)) {
            this._activate(item, true, event);
        } else if ([Clutter.KEY_Left, Clutter.KEY_Right, Clutter.KEY_Up, Clutter.KEY_Down].includes(key)) {
            const index = this._hidden.indexOf(item);
            const rtl = Main.panel.get_text_direction() === Clutter.TextDirection.RTL;
            const delta = key === Clutter.KEY_Up ? -1 : key === Clutter.KEY_Down ? 1 :
                (key === Clutter.KEY_Left ? -1 : 1) * (rtl ? -1 : 1);
            this._targets[Math.max(0, Math.min(this._targets.length - 1, index + delta))]?.button.grab_key_focus();
        } else if (key === Clutter.KEY_Escape) {
            this._dots.menu.close();
        } else {
            return Clutter.EVENT_PROPAGATE;
        }
        return Clutter.EVENT_STOP;
    }

    _activate(item, keyboard, pressEvent = null) {
        const event = (pressEvent ?? Clutter.get_current_event())?.copy?.();
        const release = Clutter.get_current_event()?.copy();
        this._tooltip.hide();
        this._dots.menu.close({animate: false});
        if (this._activateLater)
            global.compositor.get_laters().remove(this._activateLater);
        this._activateLater = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._activateLater = 0;
            if (!this._hidden.includes(item) || !this._pendingHidden.includes(item) ||
                !this._rightBox.get_children().includes(item))
                return GLib.SOURCE_REMOVE;
            const indicator = this._indicator(item);
            const menu = indicator.menu;
            this._dots.grab_key_focus();
            if (menu?.open && !(menu instanceof PopupMenu.PopupDummyMenu)) {
                if (!this._menus.has(menu)) {
                    this._menus.add(menu);
                    menu.connectObject('menu-closed', () => {
                        if (this._openedMenu === menu) {
                            this._openedMenu = null;
                            this._returnFocus();
                        }
                    }, 'destroy', () => {
                        this._menus.delete(menu);
                        if (this._openedMenu === menu)
                            this._openedMenu = null;
                    }, this);
                }
                this._openedMenu = menu;
                menu.open({triggerEvent: event});
                if (keyboard)
                    menu.actor.navigate_focus(null, St.DirectionType.TAB_FORWARD, false);
            } else if (indicator instanceof St.Button) {
                indicator.emit('clicked', 1);
            } else if (event) {
                if (keyboard) {
                    indicator.emit('key-press-event', event);
                } else {
                    indicator.emit('button-press-event', event);
                    if (release && this._records.get(item)?.nodes.has(indicator))
                        indicator.emit('button-release-event', release);
                }
            } else {
                indicator.get_accessible()?.do_action?.(0);
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    _returnFocus() {
        if (!this._enabled || this._focusLater)
            return;
        this._focusLater = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._focusLater = 0;
            if (this._dots.container.visible && !Main.panel.menuManager.activeMenu)
                this._dots.grab_key_focus();
            return GLib.SOURCE_REMOVE;
        });
    }

    disable() {
        this._enabled = false;
        this._disableArrivals();
        this._tooltip?.disable();
        this._openedMenu?.close({animate: false});
        this._openedMenu = null;
        for (const menu of this._menus)
            menu.disconnectObject(this);
        this._menus.clear();
        for (const key of ['_syncLater', '_activateLater', '_focusLater', '_arrivalLater']) {
            if (this[key])
                global.compositor.get_laters().remove(this[key]);
            this[key] = 0;
        }
        if (this._rightBox.layout_manager === this._layout)
            this._rightBox.layout_manager = this._originalLayout;
        Main.panel.statusArea[`${this._extension.uuid}-agent-control`]?.container._andromedaControlPill.setForm('long');
        this._layout = this._originalLayout = null;
        for (const [item, record] of this._records)
            this._restore(item, record);
        this._records.clear();
        this._dots.menu.disconnectObject(this);
        this._dots.menu.close({animate: false});
        removeSoftShadow(this._dots.menu.box);
        this._dots.destroy();
        this._dots = null;
        this._dotsIcon = null;
        this._tooltip = null;
        this._row = null;
        this._hidden = this._pendingHidden = this._targets = [];
        this._pendingPillForm = null;
        this._rightBox.queue_relayout();
        this._rightBox = null;
    }
}
