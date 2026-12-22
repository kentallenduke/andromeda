import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {glassFor, registerGlassProvider, unregisterGlassProvider} from '../lib/glassRegistration.js';
import {RevealBounds, RoundedClip} from '../lib/roundedClip.js';
import {ShadowPreparation} from '../lib/shadowPreparation.js';
import {addSoftShadow, POPUP_SHADOW} from '../lib/softShadow.js';
import {animationsEnabled, panLabel} from '../lib/titlePan.js';
import {largeTextEnabled} from '../lib/textLayout.js';
import {easeActor, EMPHASIZED_ACCELERATE, EMPHASIZED_DECELERATE, STANDARD_ACCELERATE, STANDARD_DECELERATE} from '../lib/motion.js';
import {isHiddenPlayerWindow} from '../lib/hiddenWindows.js';
import {trackPointerInside} from '../lib/quietHover.js';
import {setCloneHost} from '../lib/windowCorners.js';

const HIDE_DELAY = 200;
const OPEN_DURATION = 200;
const OPEN_FADE_DURATION = 120;
const HIDE_DURATION = 120;
const SWITCH_DURATION = 200;
const CONTENT_FADE_DURATION = 150;
const CLOSE_FADE_DURATION = 100;
const PINNED_FADE_DURATION = 100;
const PREVIEW_HEIGHT = 120;
const SHADOW_RADIUS = 20;
const SPACING = 8;
const PADDING = 12;
const STYLE_SIDES = [St.Side.TOP, St.Side.RIGHT, St.Side.BOTTOM, St.Side.LEFT];

function container(actor) {
    actor.add_accessible_state(Atk.StateType.HORIZONTAL);
    return actor;
}

function ensureChildStyles(actor) {
    for (const child of actor.get_children()) {
        if (child instanceof St.Widget)
            child.ensure_style();
        ensureChildStyles(child);
    }
}

export const TaskbarPreviews = GObject.registerClass(
class TaskbarPreviews extends St.BoxLayout {
    _init(onVisibilityChanged) {
        super._init({style_class: 'andromeda-taskbar-previews',
            orientation: Clutter.Orientation.VERTICAL, visible: false,
            reactive: true, can_focus: false});
        container(this);
        this.set_pivot_point(0.5, 1);
        this._onVisibilityChanged = onVisibilityChanged;
        this._button = null;
        this._app = null;
        this._windows = [];
        this._nameLabel = null;
        this._getWindows = null;
        this._hideId = 0;
        this._syncId = 0;
        this._pendingSync = new Set();
        this._paintId = 0;
        this._hiding = false;
        this._closing = false;
        this._geometry = null;
        this._measuredStyle = null;
        this._dismissing = false;
        this._destroyed = false;
        this._pinned = false;
        this._grab = null;
        this._cards = [];
        this._themeContext = St.ThemeContext.get_for_stage(global.stage);
        trackPointerInside(this, global.stage, inside => {
            if (inside)
                this.cancelHide();
            else
                this.queueHide();
        });
        this.connectObject('captured-event', (_actor, event) => this._capturedEvent(event), this);
        this.connectObject('style-changed', () => {
            if (!this._measuredStyle)
                return;
            const {padding, border, font, scale} = this._measuredStyle;
            const node = this.get_theme_node();
            if (this._themeContext.scale_factor !== scale || node.get_font().to_string() !== font ||
                STYLE_SIDES.some((side, i) =>
                    node.get_padding(side) !== padding[i] || node.get_border_width(side) !== border[i]))
                this._queueSync();
        }, this);
        this._themeContext.connectObject('changed', () => {
            if (this.visible)
                this._queueSync();
        }, this);
        global.workspace_manager.connectObject('active-workspace-changed', () => this._queueSync(), this);
        this._shadowPreparation = new ShadowPreparation(POPUP_SHADOW[0].blur, SHADOW_RADIUS);
        addSoftShadow(this, {radius: SHADOW_RADIUS});
        Main.layoutManager.addTopChrome(this);
        // Moving to another button shifts the card along the bar. Capturing that whole strip keeps the glass.
        this._glass = registerGlassProvider(update => update(this, () => ({sources: [{actor: this}],
            captureBounds: rect => {
                const bar = this._button?._bar;
                if (!bar)
                    return rect;
                const {x, y, width, height} = Main.layoutManager.monitors[bar.monitorIndex];
                return bar._side ? {...rect, y, height} : {...rect, x, width};
            }})));
    }

    // The modal grab can focus the preview list before a card takes focus.
    vfunc_key_focus_in() {}

    get button() {
        return this._button;
    }

    get pinned() {
        return this._pinned;
    }

    showFor(button, windows, getWindows, {pinned = false, keyboard = false} = {}) {
        if (this._destroyed || (this._pinned && !pinned) || !Main.layoutManager.monitors[button._bar.monitorIndex])
            return;
        if (pinned || keyboard)
            button._bar._finishAlignmentSlide();
        const side = button._bar._side;
        const flow = side ? 'translation_y' : 'translation_x';
        // Glass can't follow a slide between two displays, so on another monitor it opens afresh.
        const glass = glassFor(this);
        const opensAfresh = glass && this._button && this._button._bar.monitorIndex !== button._bar.monitorIndex;
        if (opensAfresh)
            glass.invalidate();
        const wasVisible = this.visible && !opensAfresh;
        const switchedBars = this.visible && this._button._bar !== button._bar;
        const previous = wasVisible && this._button !== button ? {
            center: this._geometry.center + this[flow],
            width: this._geometry.width * this.scale_x,
            height: this._geometry.height * this.scale_y,
        } : null;
        this.cancelHide();
        this._cancelSync();
        this._app?.disconnectObject(this);
        this._button = button;
        this._app = button.app;
        this._getWindows = getWindows;
        this._pinned = pinned;
        this._app.connectObject('windows-changed', () => this._queueSync(), this);
        if (!this._rebuild(windows))
            return;
        if (!wasVisible) {
            const scale = this._themeContext.scale_factor;
            this.remove_all_transitions();
            this.set({opacity: 1, scale_x: 0.94, scale_y: 0.94,
                translation_x: side ? (button._bar._edgeName === 'left' ? -8 : 8) * scale : 0,
                translation_y: side ? 0 : 8 * scale});
            this.show();
            this._startAfterPaint(() => {
                easeActor(this, {scale_x: 1, scale_y: 1, translation_x: 0, translation_y: 0,
                    duration: OPEN_DURATION}, EMPHASIZED_DECELERATE);
                easeActor(this, {opacity: 255, duration: pinned ? PINNED_FADE_DURATION : OPEN_FADE_DURATION}, STANDARD_DECELERATE);
            });
        } else if (previous) {
            this.remove_all_transitions();
            this.set({opacity: 255, [flow]: previous.center - this._geometry.center,
                [side ? 'translation_x' : 'translation_y']: 0, scale_x: previous.width / this._geometry.width,
                scale_y: previous.height / this._geometry.height});
            for (const child of this.get_children())
                child.opacity = 1;
            this._startAfterPaint(() => {
                easeActor(this, {translation_x: 0, translation_y: 0, scale_x: 1, scale_y: 1,
                    duration: SWITCH_DURATION});
                for (const child of this.get_children()) {
                    easeActor(child, {opacity: 255, duration: CONTENT_FADE_DURATION}, STANDARD_DECELERATE);
                }
            });
        }
        if (pinned && !this._grab) {
            this._grab = Main.pushModal(this, {actionMode: Shell.ActionMode.POPUP});
            if (this._grab.is_revoked()) {
                this.dismiss();
                return;
            }
            this._grab.connectObject('notify::revoked', () => this.close(), this);
        }
        if (pinned && keyboard) {
            const [first, second] = this._cards;
            const card = second && first._previewWindow === global.display.focus_window ? second : first;
            card?.grab_key_focus();
        }
        this._onVisibilityChanged(switchedBars);
    }

    _capturedEvent(event) {
        if (!this._pinned)
            return Clutter.EVENT_PROPAGATE;
        if (event.type() === Clutter.EventType.BUTTON_PRESS || event.type() === Clutter.EventType.TOUCH_BEGIN) {
            const actor = global.stage.get_event_actor(event);
            if (!actor || !this.contains(actor)) {
                this.close();
                return Clutter.EVENT_STOP;
            }
        } else if (event.type() === Clutter.EventType.KEY_PRESS) {
            return this._keyPress(event);
        }
        return Clutter.EVENT_PROPAGATE;
    }

    _keyPress(event) {
        const key = event.get_key_symbol();
        if (key === Clutter.KEY_Escape) {
            this.close();
            return Clutter.EVENT_STOP;
        }
        const focus = global.stage.get_key_focus();
        const index = this._cards.indexOf(focus);
        const backward = key === Clutter.KEY_Left || key === Clutter.KEY_Up ||
            key === Clutter.KEY_ISO_Left_Tab ||
            (key === Clutter.KEY_Tab && (event.get_state() & Clutter.ModifierType.SHIFT_MASK));
        if (backward || [Clutter.KEY_Right, Clutter.KEY_Down, Clutter.KEY_Tab].includes(key)) {
            const next = index < 0 ? (backward ? this._cards.length - 1 : 0)
                : (index + (backward ? -1 : 1) + this._cards.length) % this._cards.length;
            this._cards[next]?.grab_key_focus();
            return Clutter.EVENT_STOP;
        }
        if ([Clutter.KEY_Return, Clutter.KEY_KP_Enter, Clutter.KEY_space].includes(key)) {
            this._cards[Math.max(index, 0)]?.emit('clicked', Clutter.BUTTON_PRIMARY);
            return Clutter.EVENT_STOP;
        }
        if (key === Clutter.KEY_Delete && index >= 0) {
            const window = this._cards[index]._previewWindow;
            if (!isHiddenPlayerWindow(window))
                window.delete(global.get_current_time());
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    }

    cancelHide() {
        if (this._hideId)
            GLib.source_remove(this._hideId);
        this._hideId = 0;
        if (this._hiding) {
            this._hiding = false;
            this.remove_all_transitions();
            this._setClosing(false);
            easeActor(this, {opacity: 255, scale_x: 1, scale_y: 1, translation_x: 0, translation_y: 0,
                duration: HIDE_DURATION});
            this._startSync();
        }
    }

    queueHide(button = null) {
        if (this._pinned || !this.visible || this._hiding || (button && this._button !== button))
            return;
        if (this._paintId && !this._pointerInside && !this._button?.hover) {
            this.dismiss();
            return;
        }
        this.cancelHide();
        this._hideId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, HIDE_DELAY, () => {
            this._hideId = 0;
            if (!this._pointerInside && !this._button?.hover)
                this._easeOut();
            return GLib.SOURCE_REMOVE;
        });
    }

    _easeOut() {
        const scale = this._themeContext.scale_factor;
        this._hiding = true;
        if (this._syncId)
            GLib.source_remove(this._syncId);
        this._syncId = 0;
        this.remove_all_transitions();
        const bar = this._button._bar;
        easeActor(this, {opacity: 0, scale_x: 0.97, scale_y: 0.97,
            translation_x: bar._side ? (bar._edgeName === 'left' ? -4 : 4) * scale : 0,
            translation_y: bar._side ? 0 : 4 * scale,
            duration: HIDE_DURATION,
            onComplete: () => this.dismiss()}, EMPHASIZED_ACCELERATE);
    }

    _cancelPaint() {
        if (this._paintId)
            global.stage.disconnect(this._paintId);
        this._paintId = 0;
    }

    _startAfterPaint(callback) {
        this._cancelPaint();
        // Hold the start state for a frame before starting the animation's clock.
        this._paintId = global.stage.connect('after-paint', () => {
            this._cancelPaint();
            callback();
        });
    }

    _cancelSync() {
        if (this._syncId)
            GLib.source_remove(this._syncId);
        this._syncId = 0;
        this._pendingSync.clear();
    }

    _queueSync(window = null) {
        if (this._destroyed || !this._button)
            return;
        this._pendingSync.add(window);
        this._startSync();
    }

    _startSync() {
        // A fading popover keeps its cards; cancelHide() applies what is pending if it comes back.
        if (this._syncId || this._hiding || !this._pendingSync.size)
            return;
        this._syncId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._syncId = 0;
            const pending = this._pendingSync;
            this._pendingSync = new Set();
            this._rebuild(this._getWindows(), pending.has(null) ? null : pending);
            return GLib.SOURCE_REMOVE;
        });
    }

    _clearRows() {
        this._measuredStyle = null;
        this._rowLengths = [];
        this._widestRow = 0;
        this._nameLabel?.remove_all_transitions();
        this._nameLabel?.disconnectObject(this._nameLabel);
        this._nameLabel = null;
        for (const window of this._windows)
            window.disconnectObject(this);
        this._windows = [];
        this._cards = [];
        for (const child of this.get_children())
            child.destroy();
    }

    _rebuild(windows, resized = null) {
        const monitor = Main.layoutManager.monitors[this._button._bar.monitorIndex];
        if (windows.length < (this._pinned ? 2 : 1) || !monitor || !this._button.mapped) {
            this.dismiss();
            return false;
        }
        const scale = this._themeContext.scale_factor;
        const spacing = SPACING * scale;
        // Include the surface padding in the monitor/1000px width budget.
        const bar = this._button._bar;
        const padding = 2 * bar._sizes.popupGap * scale;
        const maxWidth = Math.min(monitor.width - (bar._side ? bar.width + padding : 2 * padding),
            1000 * scale) - 2 * PADDING * scale;
        const rows = [];
        let row = [];
        let rowWidth = 0;
        let widest = 0;
        for (const window of windows) {
            const frame = window.get_frame_rect();
            const aspect = frame.width > 0 && frame.height > 0 ? frame.width / frame.height : 1;
            const cardWidth = Math.round(Math.min(Math.clamp(PREVIEW_HEIGHT * scale * aspect,
                168 * scale, 240 * scale), maxWidth));
            if (!row.length || rowWidth + spacing + cardWidth > maxWidth) {
                if (rows.length === 3)
                    break;
                row = [];
                rows.push(row);
                rowWidth = 0;
            }
            row.push({window, frame, width: cardWidth});
            rowWidth += (rowWidth ? spacing : 0) + cardWidth;
            widest = Math.max(widest, rowWidth);
        }
        if (resized && !this._closing && this._measuredStyle?.scale === scale &&
            windows.length === this._windows.length && windows.every((window, i) => window === this._windows[i]) &&
            rows.length === this._rowLengths.length && rows.every((cells, i) => cells.length === this._rowLengths[i])) {
            let i = 0;
            let changedWidth = false;
            for (const cells of rows) {
                for (const {window, frame, width} of cells) {
                    const focus = this._cards[i++];
                    if (resized.has(window) || width !== focus._previewWidth)
                        changedWidth = focus._resizePreview(frame, width) || changedWidth;
                }
            }
            if (widest !== this._widestRow)
                this._layoutName(widest);
            this._place(monitor, scale, changedWidth);
            return true;
        }
        const focus = global.stage.get_key_focus();
        const appName = this._button.appName ?? this._button.accessible_name;
        this.accessible_name = this._pinned ? `Manage Windows, ${appName}` : appName;
        const focusedIndex = this._cards.indexOf(focus);
        const focusedWindow = focusedIndex >= 0 ? this._cards[focusedIndex]._previewWindow : null;
        this._clearRows();
        this._windows = windows;
        for (const window of windows)
            window.connectObject('size-changed', () => this._queueSync(window),
                'workspace-changed', () => this._queueSync(),
                'notify::skip-taskbar', () => this._queueSync(), this);
        this._rowLengths = rows.map(cells => cells.length);
        for (const cells of rows) {
            const rowActor = container(new St.BoxLayout({style_class: 'andromeda-taskbar-previews-row',
                x_align: Clutter.ActorAlign.CENTER}));
            this.add_child(rowActor);
            for (const {window, frame, width} of cells)
                rowActor.add_child(this._createCard(window, frame, width, scale));
        }
        const name = container(new St.Widget({clip_to_allocation: true, min_width: 0,
            width: widest, x_align: Clutter.ActorAlign.CENTER,
            layout_manager: new Clutter.FixedLayout()}));
        const label = new St.Label({style_class: 'andromeda-taskbar-previews-name',
            text: appName, min_width: 0});
        label.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
        name.add_child(label);
        this.add_child(name);
        this._nameLabel = label;
        // Apply spacing and inherited fonts before measuring the hidden preview.
        ensureChildStyles(this);
        this._nameWidth = label.get_preferred_width(-1)[1];
        this._layoutName(widest);
        label.connectObject('notify::mapped', () => this._panName(), label);
        const node = this.get_theme_node();
        this._measuredStyle = {
            padding: STYLE_SIDES.map(side => node.get_padding(side)),
            border: STYLE_SIDES.map(side => node.get_border_width(side)),
            font: node.get_font().to_string(),
            scale,
        };
        this._place(monitor, scale, true);
        if (this._pinned && focusedWindow) {
            const target = this._cards.find(card => card._previewWindow === focusedWindow) ??
                this._cards[Math.min(focusedIndex, this._cards.length - 1)];
            target?.grab_key_focus();
        }
        return true;
    }

    _layoutName(widest) {
        this._widestRow = widest;
        const label = this._nameLabel;
        const name = label.get_parent();
        const full = this._nameWidth;
        const centered = full <= widest;
        this._namePans = !centered && !largeTextEnabled() && animationsEnabled();
        if (centered && !(name.layout_manager instanceof Clutter.BinLayout))
            name.layout_manager = new Clutter.BinLayout();
        else if (!centered && !(name.layout_manager instanceof Clutter.FixedLayout))
            name.layout_manager = new Clutter.FixedLayout();
        name.width = widest;
        label.x_align = centered ? Clutter.ActorAlign.CENTER : Clutter.ActorAlign.FILL;
        label.x_expand = centered;
        label.width = centered || this._namePans ? -1 : widest;
        if (centered || this._namePans)
            label.min_width = 0;
        if (this._namePans)
            label.natural_width = full;
        label.clutter_text.ellipsize = centered || this._namePans ? Pango.EllipsizeMode.NONE : Pango.EllipsizeMode.END;
        // A fixed-height clip must request the same single text row as the old label.
        name.height = label.get_preferred_height(widest)[1];
        this._panName();
    }

    _panName() {
        const label = this._nameLabel;
        label.remove_all_transitions();
        label.translation_x = 0;
        if (this._namePans && label.mapped)
            panLabel(label, this._nameWidth - this._widestRow, label.text_direction === Clutter.TextDirection.RTL);
    }

    _place(monitor, scale, measure) {
        let width, height;
        if (measure) {
            // Before first show the box itself requests only its padding.
            const children = this.get_children();
            const contentWidth = Math.max(...children.map(child => child.get_preferred_width(-1)[1]));
            const contentHeight = children.reduce((sum, child) => sum + child.get_preferred_height(contentWidth)[1],
                SPACING * scale * (children.length - 1));
            const node = this.get_theme_node();
            width = contentWidth + node.get_horizontal_padding() +
                node.get_border_width(St.Side.LEFT) + node.get_border_width(St.Side.RIGHT);
            height = contentHeight + node.get_vertical_padding() +
                node.get_border_width(St.Side.TOP) + node.get_border_width(St.Side.BOTTOM);
            this.set_size(width, height);
        } else {
            ({width, height} = this._geometry);
        }
        const bar = this._button._bar;
        const [x, y] = bar._restingButtonPosition(this._button);
        const inset = bar._sizes.popupGap * scale;
        let left = Math.round(Math.clamp(x + this._button.width / 2 - width / 2,
            monitor.x + inset, monitor.x + monitor.width - width - inset));
        let top = Math.round(Math.clamp(this._button._bar.y - height - inset,
            monitor.y + inset, monitor.y + monitor.height - height - inset));
        if (bar._side) {
            left = bar._edgeName === 'left' ? bar.x + bar.width + inset : bar.x - inset - width;
            top = Math.round(Math.clamp(y + this._button.height / 2 - height / 2,
                monitor.y + inset, monitor.y + monitor.height - height - inset));
        }
        if (!this._geometry || this._geometry.left !== left || this._geometry.top !== top)
            this.set_position(left, top);
        this._geometry = {center: bar._side ? top + height / 2 : left + width / 2, left, top, width, height};
    }

    _createCard(window, frame, width, scale) {
        const height = PREVIEW_HEIGHT * scale;
        const card = container(new St.Widget({layout_manager: new Clutter.BinLayout(),
            width, reactive: true, track_hover: true, can_focus: false}));
        const focus = new St.Button({style_class: 'andromeda-taskbar-window-card',
            reactive: true, can_focus: this._pinned, width,
            accessible_name: window.title || (this._button.appName ?? this._button.accessible_name)});
        focus._previewWindow = window;
        focus._previewWidth = width;
        this._cards.push(focus);
        const stack = container(new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL,
            style: 'spacing: 6px;'}));
        const title = new St.Label({style_class: 'andromeda-taskbar-window-title',
            text: focus.accessible_name, width, min_width: 0,
            x_align: Clutter.ActorAlign.START});
        focus._titleLabel = title;
        title.clutter_text.single_line_mode = true;
        title.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        // The fixed layout requests the label's one-row height, so the clip needs no measured height.
        const titleClip = container(new St.Widget({clip_to_allocation: true, min_width: 0,
            layout_manager: new Clutter.FixedLayout(), width}));
        titleClip.add_child(title);
        stack.add_child(titleClip);
        const content = container(new St.Widget({style_class: 'andromeda-taskbar-window-preview',
            layout_manager: new Clutter.BinLayout(), width, height}));
        stack.add_child(content);
        focus.set_child(stack);
        content.add_child(container(new St.Widget({style_class: 'andromeda-taskbar-window-focus',
            x_expand: true, y_expand: true})));
        const ringOutset = Math.round(4 * scale);
        const ringLayer = container(new Clutter.Actor({layout_manager: new Clutter.FixedLayout(), width: 0, height: 0,
            x_expand: true, y_expand: true}));
        const ring = focus._attentionRing = new St.Widget({style_class: 'andromeda-taskbar-attention-preview-ring',
            x: -ringOutset, y: -ringOutset, width: width + 2 * ringOutset, height: height + 2 * ringOutset,
            visible: false});
        Shell.util_set_hidden_from_pick(ringLayer, true);
        Shell.util_set_hidden_from_pick(ring, true);
        ringLayer.add_child(ring);
        content.add_child(ringLayer);
        this._syncCardAttention(focus);
        let holder = null;
        let clone = null;
        let releaseCornerHost = null;
        const syncClone = rect => {
            const source = window.get_compositor_private();
            if (!source || source.width <= 0 || source.height <= 0 || rect.width <= 0 || rect.height <= 0) {
                holder?.destroy();
                holder = clone = null;
                releaseCornerHost = null;
                return;
            }
            if (!holder) {
                holder = container(new St.Widget({clip_to_allocation: true,
                    x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER}));
                clone = new Clutter.Clone({source});
                releaseCornerHost = setCloneHost(source, holder, 'plain');
                holder.add_child(clone);
                // Bound the input before RoundedClip sizes its offscreen buffer.
                holder.add_effect_with_name('andromeda-taskbar-window-bounds', new RevealBounds());
                holder.add_effect_with_name('andromeda-taskbar-window-clip', new RoundedClip(12 * scale));
                content.insert_child_below(holder, content.get_first_child());
            } else if (clone.source !== source) {
                releaseCornerHost();
                clone.source = source;
                releaseCornerHost = setCloneHost(source, holder, 'plain');
            }
            const buffer = window.get_buffer_rect();
            const ratio = Math.min(width / rect.width, height / rect.height);
            holder.set_size(Math.round(rect.width * ratio), Math.round(rect.height * ratio));
            clone.set_size(source.width * ratio, source.height * ratio);
            clone.set_position(-(rect.x - buffer.x) * ratio, -(rect.y - buffer.y) * ratio);
        };
        syncClone(frame);
        let panning = false;
        const stopPan = () => {
            title.remove_all_transitions();
            title.translation_x = 0;
            title.width = width;
            title.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            panning = false;
        };
        const syncPan = () => {
            if (!card.hover && !focus.has_key_focus()) {
                stopPan();
                return;
            }
            if (panning || !animationsEnabled())
                return;
            // Clear the fixed width to measure the full title.
            title.width = -1;
            title.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
            const full = title.get_preferred_width(-1)[1];
            if (full <= width) {
                stopPan();
                return;
            }
            title.width = full;
            panning = true;
            panLabel(title, full - width, title.text_direction === Clutter.TextDirection.RTL);
        };
        focus.connectObject('key-focus-in', syncPan, 'key-focus-out', syncPan, card);
        focus.connectObject('clicked', () => {
            if (!isHiddenPlayerWindow(window))
                Main.activateWindow(window);
            this.close();
        }, card);
        if (window !== this._button._window) {
            window.connectObject('notify::title', () => {
                title.text = window.title || (this._button.appName ?? this._button.accessible_name);
                focus.accessible_name = title.text;
                if (panning) {
                    stopPan();
                    syncPan();
                }
            }, card);
        }
        card.add_child(focus);
        // Anchor the close overlay to the plate without nesting buttons.
        const overlay = container(new St.Widget({layout_manager: new Clutter.BinLayout(),
            width, height, x_expand: true, y_expand: true, y_align: Clutter.ActorAlign.END}));
        card.add_child(overlay);
        focus._resizePreview = (rect, nextWidth) => {
            const changed = width !== nextWidth;
            if (changed) {
                width = focus._previewWidth = nextWidth;
                card.width = focus.width = titleClip.width = content.width = overlay.width = width;
                ring.width = width + 2 * ringOutset;
                stopPan();
                if (card.hover || focus.has_key_focus())
                    syncPan();
            }
            syncClone(rect);
            return changed;
        };
        const close = new St.Button({style_class: 'andromeda-taskbar-window-close',
            reactive: true, can_focus: false, accessible_name: 'Close window', opacity: 0,
            x_expand: true, y_expand: true,
            x_align: Clutter.ActorAlign.END, y_align: Clutter.ActorAlign.START,
            child: new St.Icon({icon_name: 'window-close-symbolic', icon_size: 16})});
        close.connectObject('clicked', () => {
            if (!isHiddenPlayerWindow(window))
                window.delete(global.get_current_time());
        }, card);
        card.connectObject('notify::hover', () => {
            syncPan();
            easeActor(close, {opacity: card.hover ? 255 : 0, duration: CLOSE_FADE_DURATION}, card.hover ? STANDARD_DECELERATE : STANDARD_ACCELERATE);
        }, card);
        overlay.add_child(close);
        return card;
    }

    syncAttention() {
        for (const card of this._cards)
            this._syncCardAttention(card);
    }

    _syncCardAttention(card) {
        const bar = this._button._bar;
        const needed = !bar._monitor.inFullscreen && bar.feature._attentionWindows.has(card._previewWindow);
        if (card._attentionRing.visible === needed)
            return;
        card._attentionRing.visible = needed;
        card[needed ? 'add_style_class_name' : 'remove_style_class_name']('andromeda-taskbar-needs-attention');
    }

    close() {
        if (!this.visible || !this._button || this._paintId) {
            this.dismiss();
            return;
        }
        if (this._hiding)
            return;
        this._releaseGrab();
        // Coming back from a Manage Windows fade rebuilds the cards as hover cards.
        if (this._pinned)
            this._pendingSync.add(null);
        this._pinned = false;
        this.cancelHide();
        this._setClosing(true);
        this._easeOut();
    }

    _releaseGrab() {
        if (!this._grab)
            return;
        const grab = this._grab;
        this._grab = null;
        grab.disconnectObject(this);
        // Revocation leaves a Shell modal entry for this grab.
        Main.popModal(grab);
    }

    _setClosing(closing) {
        if (this._closing === closing)
            return;
        this._closing = closing;
        Shell.util_set_hidden_from_pick(this, closing);
        if (this.visible)
            this.queue_relayout();
    }

    dismiss() {
        // hide() repicks the pointer while this actor unmaps, and a taskbar
        // button's hover change calls back in here; destroying rows or hiding
        // again inside that unmap aborts Clutter.
        if (this._dismissing)
            return;
        this._dismissing = true;
        try {
            this._dismiss();
        } finally {
            this._dismissing = false;
        }
    }

    _dismiss() {
        const wasVisible = this.visible;
        this._pinned = false;
        this._releaseGrab();
        this._hiding = false;
        this.cancelHide();
        this._cancelPaint();
        this._cancelSync();
        this._app?.disconnectObject(this);
        this._app = null;
        this._button = null;
        this._getWindows = null;
        this.remove_all_transitions();
        this.hide();
        this._setClosing(false);
        this.set({opacity: 255, scale_x: 1, scale_y: 1, translation_x: 0, translation_y: 0});
        this._geometry = null;
        this._clearRows();
        this._onVisibilityChanged?.(wasVisible);
    }

    destroy() {
        this._destroyed = true;
        this.dismiss();
        unregisterGlassProvider(this._glass);
        this.disconnectObject(this);
        global.workspace_manager.disconnectObject(this);
        this._themeContext.disconnectObject(this);
        this._onVisibilityChanged = null;
        this._shadowPreparation.destroy();
        super.destroy();
    }
});
