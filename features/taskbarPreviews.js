import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {RevealBounds, RoundedClip} from '../lib/roundedClip.js';
import {addSoftShadow} from '../lib/softShadow.js';
import {animationsEnabled, panLabel} from '../lib/titlePan.js';
import {largeTextEnabled} from '../lib/textLayout.js';
import {easeActor, EMPHASIZED_ACCELERATE, EMPHASIZED_DECELERATE, STANDARD_ACCELERATE, STANDARD_DECELERATE} from '../lib/motion.js';
import {isHiddenPlayerWindow} from '../lib/hiddenWindows.js';

const HIDE_DELAY = 200;
const OPEN_DURATION = 200;
const OPEN_FADE_DURATION = 120;
const HIDE_DURATION = 120;
const SWITCH_DURATION = 200;
const CONTENT_FADE_DURATION = 150;
const CLOSE_FADE_DURATION = 100;
const PINNED_FADE_DURATION = 100;
const PREVIEW_HEIGHT = 120;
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
            reactive: true, track_hover: true, can_focus: false});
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
        this.connectObject('notify::hover', () => {
            if (this.hover)
                this.cancelHide();
            else
                this.queueHide();
        }, this);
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
        addSoftShadow(this, {radius: 20});
        Main.layoutManager.addTopChrome(this);
    }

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
        const wasVisible = this.visible;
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
        this._onVisibilityChanged();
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
        }
    }

    queueHide(button = null) {
        if (this._pinned || !this.visible || this._hiding || (button && this._button !== button))
            return;
        if (this._paintId && !this.hover && !this._button?.hover) {
            this.dismiss();
            return;
        }
        this.cancelHide();
        this._hideId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, HIDE_DELAY, () => {
            this._hideId = 0;
            if (!this.hover && !this._button?.hover)
                this._easeOut();
            return GLib.SOURCE_REMOVE;
        });
    }

    _easeOut() {
        const scale = this._themeContext.scale_factor;
        this._hiding = true;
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
    }

    _queueSync() {
        if (this._destroyed || !this._button || this._syncId)
            return;
        this._syncId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._syncId = 0;
            this._rebuild(this._getWindows());
            return GLib.SOURCE_REMOVE;
        });
    }

    _clearRows() {
        this._measuredStyle = null;
        this._nameLabel?.remove_all_transitions();
        this._nameLabel = null;
        for (const window of this._windows)
            window.disconnectObject(this);
        this._windows = [];
        this._cards = [];
        for (const child of this.get_children())
            child.destroy();
    }

    _rebuild(windows) {
        const monitor = Main.layoutManager.monitors[this._button._bar.monitorIndex];
        if (windows.length < (this._pinned ? 2 : 1) || !monitor || !this._button.mapped) {
            this.dismiss();
            return false;
        }
        const focus = global.stage.get_key_focus();
        const appName = this._button.appName ?? this._button.accessible_name;
        this.accessible_name = this._pinned ? `Manage Windows, ${appName}` : appName;
        const focusedIndex = this._cards.indexOf(focus);
        const focusedWindow = focusedIndex >= 0 ? this._cards[focusedIndex]._previewWindow : null;
        this._clearRows();
        this._windows = windows;
        for (const window of windows)
            window.connectObject('size-changed', () => this._queueSync(),
                'workspace-changed', () => this._queueSync(),
                'notify::skip-taskbar', () => this._queueSync(), this);
        const scale = this._themeContext.scale_factor;
        const spacing = SPACING * scale;
        // Include the surface padding in the monitor/1000px width budget.
        const bar = this._button._bar;
        const maxWidth = Math.min(monitor.width - (bar._side ? bar.width + 16 * scale : 32 * scale),
            1000 * scale) - 2 * PADDING * scale;
        let row = null;
        let rowWidth = 0;
        let rowCount = 0;
        let widest = 0;
        for (const window of windows) {
            const frame = window.get_frame_rect();
            const aspect = frame.width > 0 && frame.height > 0 ? frame.width / frame.height : 1;
            const cardWidth = Math.round(Math.min(Math.clamp(PREVIEW_HEIGHT * scale * aspect,
                168 * scale, 240 * scale), maxWidth));
            if (!row || rowWidth + spacing + cardWidth > maxWidth) {
                if (rowCount === 3)
                    break;
                row = container(new St.BoxLayout({style_class: 'andromeda-taskbar-previews-row',
                    x_align: Clutter.ActorAlign.CENTER}));
                this.add_child(row);
                rowCount++;
                rowWidth = 0;
            }
            row.add_child(this._createCard(window, frame, cardWidth, scale));
            rowWidth += (rowWidth ? spacing : 0) + cardWidth;
            widest = Math.max(widest, rowWidth);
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
        const full = label.get_preferred_width(-1)[1];
        if (full <= widest) {
            name.layout_manager = new Clutter.BinLayout();
            label.x_align = Clutter.ActorAlign.CENTER;
            label.x_expand = true;
        } else if (!largeTextEnabled() && animationsEnabled()) {
            label.natural_width = full;
            const syncPan = () => {
                label.remove_all_transitions();
                label.translation_x = 0;
                if (label.mapped)
                    panLabel(label, full - widest, label.text_direction === Clutter.TextDirection.RTL);
            };
            label.connectObject('notify::mapped', syncPan, label);
            syncPan();
        } else {
            label.width = widest;
            label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        }
        // A fixed-height clip must request the same single text row as the old label.
        name.height = label.get_preferred_height(widest)[1];
        // Before its first show the box requests only its padding, though each
        // child measures right; the 24 px box left its cards over the button.
        const node = this.get_theme_node();
        this._measuredStyle = {
            padding: STYLE_SIDES.map(side => node.get_padding(side)),
            border: STYLE_SIDES.map(side => node.get_border_width(side)),
            font: node.get_font().to_string(),
            scale,
        };
        const children = this.get_children();
        const contentWidth = Math.max(...children.map(child => child.get_preferred_width(-1)[1]));
        const contentHeight = children.reduce((sum, child) => sum + child.get_preferred_height(contentWidth)[1],
            spacing * (children.length - 1));
        const width = contentWidth + node.get_horizontal_padding() +
            node.get_border_width(St.Side.LEFT) + node.get_border_width(St.Side.RIGHT);
        const height = contentHeight + node.get_vertical_padding() +
            node.get_border_width(St.Side.TOP) + node.get_border_width(St.Side.BOTTOM);
        const [x, y] = bar._restingButtonPosition(this._button);
        const inset = 8 * scale;
        let left = Math.round(Math.clamp(x + this._button.width / 2 - width / 2,
            monitor.x + inset, monitor.x + monitor.width - width - inset));
        let top = Math.round(Math.clamp(this._button._bar.y - height - inset,
            monitor.y + inset, monitor.y + monitor.height - height - inset));
        if (bar._side) {
            left = bar._edgeName === 'left' ? bar.x + bar.width + inset : bar.x - inset - width;
            top = Math.round(Math.clamp(y + this._button.height / 2 - height / 2,
                monitor.y + inset, monitor.y + monitor.height - height - inset));
        }
        this.set_size(width, height);
        this.set_position(left, top);
        this._geometry = {center: bar._side ? top + height / 2 : left + width / 2, top, width, height};
        if (this._pinned && focusedWindow) {
            const target = this._cards.find(card => card._previewWindow === focusedWindow) ??
                this._cards[Math.min(focusedIndex, this._cards.length - 1)];
            target?.grab_key_focus();
        }
        return true;
    }

    _createCard(window, frame, width, scale) {
        const height = PREVIEW_HEIGHT * scale;
        const card = container(new St.Widget({layout_manager: new Clutter.BinLayout(),
            width, reactive: true, track_hover: true, can_focus: false}));
        const focus = new St.Button({style_class: 'andromeda-taskbar-window-card',
            reactive: true, can_focus: this._pinned, width,
            accessible_name: window.title || (this._button.appName ?? this._button.accessible_name)});
        focus._previewWindow = window;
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
        const source = window.get_compositor_private();
        if (source && source.width > 0 && source.height > 0 && frame.width > 0 && frame.height > 0) {
            const buffer = window.get_buffer_rect();
            const ratio = Math.min(width / frame.width, height / frame.height);
            const holder = container(new St.Widget({clip_to_allocation: true,
                width: Math.round(frame.width * ratio), height: Math.round(frame.height * ratio),
                x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER}));
            holder.add_child(new Clutter.Clone({source,
                width: source.width * ratio, height: source.height * ratio,
                x: -(frame.x - buffer.x) * ratio, y: -(frame.y - buffer.y) * ratio}));
            // Bound the input before RoundedClip's offscreen pre-paint sizes its FBO.
            holder.add_effect_with_name('andromeda-taskbar-window-bounds', new RevealBounds());
            holder.add_effect_with_name('andromeda-taskbar-window-clip', new RoundedClip(12 * scale));
            content.add_child(holder);
        }
        content.add_child(container(new St.Widget({style_class: 'andromeda-taskbar-window-focus',
            x_expand: true, y_expand: true})));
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
            if (this._pinned)
                this.close();
            else
                this.dismiss();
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

    close() {
        if (!this.visible || !this._button || this._paintId) {
            this.dismiss();
            return;
        }
        if (this._hiding)
            return;
        this._releaseGrab();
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
        this._onVisibilityChanged?.();
    }

    destroy() {
        this._destroyed = true;
        this.dismiss();
        this.disconnectObject(this);
        global.workspace_manager.disconnectObject(this);
        this._themeContext.disconnectObject(this);
        this._onVisibilityChanged = null;
        super.destroy();
    }
});
