import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from '../lib/st.js';

import {adjustAnimationTime} from 'resource:///org/gnome/shell/misc/animationUtils.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {liveAppIcon} from '../lib/appIdentity.js';
import {settleChildStyles} from '../lib/childStyles.js';
import {isLightShell, wantsLightClass, connectShellStyle, disconnectShellStyle} from '../lib/shellStyle.js';
import {cubicBezier} from '../lib/easing.js';
import {registerGlassProvider, unregisterGlassProvider} from '../lib/glassRegistration.js';
import {RoundedBoxClip} from '../lib/roundedClip.js';
import {subtractBar, taskbarEdge, taskbarTable} from '../lib/taskbarGeometry.js';
import {ShadowPreparation} from '../lib/shadowPreparation.js';
import {addSoftShadow, removeSoftShadow} from '../lib/softShadow.js';
import {motionTime} from '../lib/motion.js';
import {setReactiveQuiet} from '../lib/quietReactive.js';
import {QuietFocusWidget} from '../lib/quietFocus.js';
import {previewCorners, setCloneHost} from '../lib/windowCorners.js';

const BINDINGS = ['switch-applications', 'switch-applications-backward',
    'switch-windows', 'switch-windows-backward'];
const PREFIX = 'andromeda-quick-switch';
const POPUP_DELAY_TIMEOUT = 150;
const SHADOW_BLUR = 40;
const SHADOW_RADIUS = 28;
const CARD_WIDTH = 168;
const CARD_HEIGHT = 276;
const SPACING = 16;
const INSET = 17; // 16 padding inside the 1px stroke.
const RING = 8; // 3px stroke with its inner edge 5px outside the card.
const BUTTON_WIDTH = 36;
const clamp = value => Math.max(0, Math.min(1, value));
const accelerate = cubicBezier(0.3, 0, 0.8, 0.15);
const decelerate = cubicBezier(0.05, 0.7, 0.1, 1);
// Android's emphasized path joins these two cubics at (1/6, 0.4).
const emphasized = value => value < 1 / 6
    ? 0.4 * accelerate(value * 6) : 0.4 + 0.6 * decelerate((value - 1 / 6) * 6 / 5);

function container(actor) {
    actor.add_accessible_state(Atk.StateType.HORIZONTAL);
    return actor;
}

function styleStop() {
    return new Clutter.Actor({width: 0, height: 0, reactive: false});
}

function primaryModifier(mask) {
    let primary = 0;
    for (; mask; mask >>>= 1)
        primary = primary ? primary * 2 : 1;
    return primary;
}

const SwitchSurface = GObject.registerClass(
class SwitchSurface extends St.Widget {
    _init() {
        super._init({style_class: PREFIX, visible: false, reactive: true});
        container(this);
        this.inner = container(new St.Widget());
        this.add_child(this.inner);
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        // Positions already include the stroke and padding. Keep the fixed-size
        // cards independent of St's CSS content-box and minimum-size adjustments.
        this.inner.allocate(new Clutter.ActorBox({x1: 0, y1: 0,
            x2: box.get_width(), y2: box.get_height()}));
    }
});

const WindowThumbnail = GObject.registerClass(
class WindowThumbnail extends St.Widget {
    _init(window, scale, glass) {
        super._init({style_class: `${PREFIX}-thumbnail`, clip_to_allocation: true});
        container(this);
        const source = window.get_compositor_private();
        if (source) {
            this._clone = new Clutter.Clone({source});
            this.add_child(this._clone);
            setCloneHost(source, this, 'plain');
        }
        const radius = 16 * scale;
        const offscreen = () => new RoundedBoxClip(radius, {local: true});
        // Glass flattens the panel. Copying from that buffer would wrap it in JS, which can keep it alive until the next collection.
        const clip = glass ? offscreen() : previewCorners(Main.layoutManager.primaryIndex, {radius}, offscreen);
        this.add_effect_with_name(`${PREFIX}-clip`, clip);
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        if (!this._clone?.source)
            return;
        const width = box.get_width(), height = box.get_height();
        const source = this._clone.source;
        const scale = Math.max(width / Math.max(1, source.width), height / Math.max(1, source.height));
        const w = source.width * scale, h = source.height * scale;
        this._clone.allocate(new Clutter.ActorBox({x1: (width - w) / 2, y1: (height - h) / 2,
            x2: (width + w) / 2, y2: (height + h) / 2}));
    }
});

export class QuickSwitchFeature {
    constructor(extension, settings) {
        this._extension = extension;
        this._settings = settings;
    }

    enable() {
        this._enabled = true;
        this.isOpen = false;
        this._root = this._row = null;
        this._delayId = this._modifierLater = 0;
        this._timeline = null;
        this._cards = [];
        this._shadowPreparation = new ShadowPreparation(SHADOW_BLUR, SHADOW_RADIUS);
        this._glass = registerGlassProvider(update => {
            if (this._row)
                this._registerGlass(update);
        });
        this._stockHandler = Main.wm._startSwitcher.bind(Main.wm);
        // Retained callbacks must still work after the feature has been disabled.
        this._handler = (...args) => this._enabled ? this._startSwitcher(...args) : this._stockHandler(...args);
        for (const name of BINDINGS)
            Main.wm.setCustomKeybindingHandler(name, Shell.ActionMode.NORMAL, this._handler);
        Main.layoutManager.connectObject('monitors-changed', () => this.close(false),
            'system-modal-opened', () => this.close(false), this);
        // A strut change (e.g. the shelf leaving always-show) moves the popup instead of closing it.
        global.display.connectObject('workareas-changed', () => {
            if (this._panel)
                this._place();
        }, this);
        global.workspace_manager.connectObject('active-workspace-changed', () => this.close(false), this);
        this._themeContext = St.ThemeContext.get_for_stage(global.stage);
        this._themeContext.connectObject('notify::scale-factor', () => this.close(false), this);
        this._settings.connectObject('changed::taskbar-always-show', () => this.close(false),
            'changed::taskbar-position', () => this.close(false), this);
        connectShellStyle(() => this._syncStyle(), this);
    }

    _startSwitcher(_display, _window, _event, binding) {
        const backward = binding.is_reversed();
        if (this.isOpen) {
            this._move(backward ? -1 : 1, true);
            return;
        }
        this.close(false);
        this._scale = this._themeContext.scale_factor;
        // NORMAL puts minimized windows after every visible one; keep strict MRU order.
        // NORMAL_ALL also lists skip-taskbar windows (Stash/desktop drag surfaces): drop
        // them like stock's window switcher does.
        const workspace = global.workspace_manager.get_active_workspace();
        this._windows = global.display.get_tab_list(Meta.TabList.NORMAL_ALL_MRU, null)
            .filter(window => window.located_on_workspace(workspace) && !window.is_skip_taskbar());
        this._selectedIndex = this._windows.length ? (backward ? this._windows.length - 1
            : Math.min(1, this._windows.length - 1)) : -1;
        this._modifierMask = primaryModifier(binding.get_mask());
        this._mouseActive = false;
        this._scrollOffset = 0;
        this._root = container(new QuietFocusWidget({reactive: true, can_focus: true, accessible_name: 'Recent windows'}));
        this._root.add_constraint(new Clutter.BindConstraint({source: global.stage,
            coordinate: Clutter.BindCoordinate.ALL}));
        this._panel = new SwitchSurface();
        // Plain actors keep the root's first and last visible children stable.
        this._root.add_child(styleStop());
        this._root.add_child(this._panel);
        this._root.add_child(styleStop());
        this._content = this._panel.inner;
        Main.uiGroup.add_child(this._root);
        this._place();
        this._select(this._selectedIndex);
        const onUnmanaged = () => this.close(false);
        for (const window of this._windows)
            window.connectObject('unmanaged', onUnmanaged, this);
        this._keyController = new Clutter.KeyController();
        this._keyController.connectObject('key-press', controller => this._keyPress(controller),
            'modifier-change', () => {
                // The event's state is its own device's: another keyboard (or a
                // virtual one going away) reports no Alt while Alt is still held.
                // Read the seat's state, as stock's switcher does on key release.
                if (this.isOpen && this._modifierReleased())
                    this._finish();
                return Clutter.EVENT_STOP;
            }, this);
        this._root.add_action(this._keyController);
        this._root.connectObject('captured-event', (_actor, event) => {
            if (!this.isOpen)
                return Clutter.EVENT_PROPAGATE;
            const actor = global.stage.get_event_actor(event);
            if (event.type() === Clutter.EventType.MOTION && this._panel.visible) {
                this._mouseActive = true;
                const index = actor ? this._cards.findIndex(card => card.button.contains(actor)) : -1;
                if (index >= 0)
                    this._select(index, true);
            } else if (event.type() === Clutter.EventType.BUTTON_PRESS && (!actor || !this._panel.contains(actor))) {
                this.close();
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        }, this);
        this.isOpen = true;
        this._grab = Main.pushModal(this._root, {actionMode: Shell.ActionMode.POPUP});
        if (this._grab.is_revoked()) {
            this.close(false);
            return;
        }
        this._grab.connectObject('notify::revoked', () => this.close(false), this);
        this._root.grab_key_focus();
        // Alt may already have been released before we took the grab.
        if (this._modifierReleased()) {
            this._finish();
            return;
        }
        this._modifierLater = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._modifierLater = 0;
            if (this._modifierReleased())
                this._finish();
            return GLib.SOURCE_REMOVE;
        });
        this._delayId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, POPUP_DELAY_TIMEOUT, () => {
            this._delayId = 0;
            if (this._modifierReleased()) {
                this._finish();
            } else {
                this._scale = this._themeContext.scale_factor;
                this._buildCards();
                this._place();
                settleChildStyles(this._panel);
                this._syncStyle();
                this._select(this._selectedIndex);
                Main.osdWindowManager.hideAll();
                if (this._glass.update)
                    this._registerGlass(this._glass.update);
                this._panel.show();
                this._animate(true);
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    // The panel fades as a whole, so it is both the glass host and its source (spec 136 Rev 8).
    _registerGlass(update) {
        update(this._panel, () => ({flatten: true, sources: [{actor: this._panel}]}));
    }

    _modifierReleased() {
        return this._modifierMask !== 0 && !(global.get_pointer()[2] & this._modifierMask);
    }

    _buildCards() {
        const scale = this._scale;
        this._viewport = container(new St.Widget({clip_to_allocation: true}));
        // The scroll buttons show and hide with overflow; stops keep the ends still.
        this._content.add_child(styleStop());
        this._content.add_child(this._viewport);
        this._row = container(new St.Widget());
        this._viewport.add_child(this._row);
        // Keep the same child pseudo-classes on every card slot.
        const rowEnd = styleStop();
        this._row.add_child(styleStop());
        this._row.add_child(rowEnd);
        const tracker = Shell.WindowTracker.get_default();
        for (const [index, window] of this._windows.entries()) {
            const slot = container(new St.Widget({x: (RING + index * (CARD_WIDTH + SPACING)) * scale,
                y: RING * scale, width: CARD_WIDTH * scale, height: CARD_HEIGHT * scale}));
            this._row.insert_child_below(slot, rowEnd);
            const ring = container(new St.Widget({style_class: `${PREFIX}-ring`,
                x: -RING * scale, y: -RING * scale,
                width: (CARD_WIDTH + 2 * RING) * scale, height: (CARD_HEIGHT + 2 * RING) * scale}));
            slot.add_child(ring);
            const button = new St.Button({style_class: `${PREFIX}-card`, track_hover: true,
                can_focus: true, width: CARD_WIDTH * scale, height: CARD_HEIGHT * scale,
                accessible_name: window.get_title() ?? 'Window'});
            slot.add_child(button);
            const overlay = container(new St.Widget());
            button.set_child(overlay);
            const preview = new WindowThumbnail(window, scale, !!this._glass.update);
            preview.set_size(CARD_WIDTH * scale, CARD_HEIGHT * scale);
            overlay.add_child(preview);
            const icon = liveAppIcon(tracker.get_window_app(window), 52, 'application-x-executable');
            icon.set_position((CARD_WIDTH - 52) / 2 * scale, (CARD_HEIGHT - 52) / 2 * scale);
            overlay.add_child(icon);
            const title = new St.Label({style_class: `${PREFIX}-title`, text: window.get_title() ?? 'Window',
                x: 8 * scale, width: (CARD_WIDTH - 16) * scale});
            title.add_constraint(new Clutter.AlignConstraint({source: overlay,
                align_axis: Clutter.AlignAxis.Y_AXIS, factor: 1}));
            title.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            title.clutter_text.single_line_mode = true;
            overlay.add_child(title);
            button.connectObject('clicked', () => {
                this._select(index, true);
                this._finish();
            }, 'notify::hover', () => {
                if (button.hover && this._mouseActive)
                    this._select(index, true);
                else if (!button.hover && index === this._selectedIndex) {
                    ring.remove_style_pseudo_class('hover');
                    ring.add_style_pseudo_class('focus');
                }
            }, this);
            window.connectObject('notify::title', () => {
                title.text = window.get_title() ?? 'Window';
                button.accessible_name = title.text;
            }, 'size-changed', () => preview.queue_relayout(), this);
            this._cards.push({window, button, ring, preview});
        }
        if (!this._windows.length) {
            const empty = container(new St.BoxLayout({style_class: `${PREFIX}-empty`,
                orientation: Clutter.Orientation.VERTICAL, x: RING * scale, y: RING * scale,
                width: CARD_WIDTH * scale, height: CARD_HEIGHT * scale,
                x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER}));
            empty.add_child(new St.Icon({icon_name: 'view-restore-symbolic', icon_size: 32,
                x_align: Clutter.ActorAlign.CENTER, y_expand: true, y_align: Clutter.ActorAlign.END}));
            empty.add_child(new St.Label({text: 'No recent items', x_align: Clutter.ActorAlign.CENTER,
                y_expand: true, y_align: Clutter.ActorAlign.START}));
            this._row.insert_child_below(empty, rowEnd);
        }
        this._back = this._scrollButton(-1, 'go-previous-symbolic', 'Scroll left');
        this._forward = this._scrollButton(1, 'go-next-symbolic', 'Scroll right');
        this._content.add_child(styleStop());
    }

    _scrollButton(direction, icon, name) {
        const button = container(new St.Button({style_class: `${PREFIX}-scroll`, accessible_name: name,
            can_focus: true, width: BUTTON_WIDTH * this._scale, height: 64 * this._scale,
            child: new St.Icon({icon_name: icon, icon_size: 20})}));
        button.connectObject('clicked', () => this._scrollBy(direction), this);
        this._content.add_child(button);
        return button;
    }

    _place() {
        const monitor = Main.layoutManager.primaryMonitor;
        const area = Main.layoutManager.getWorkAreaForMonitor(Main.layoutManager.primaryIndex);
        const scale = this._scale;
        const edge = taskbarEdge(this._settings);
        const bar = this._extension._features.get('taskbar')?.getBarRect(Main.layoutManager.primaryIndex);
        const side = bar && edge !== 'bottom';
        const available = side ? subtractBar(area, bar, edge) : area;
        this._totalWidth = Math.max(1, this._windows.length) * (CARD_WIDTH + SPACING) - SPACING;
        const width = Math.min(this._totalWidth + 2 * INSET, (side ? available.width : monitor.width) / scale - 32);
        const overflow = width < this._totalWidth + 2 * INSET;
        const buttons = overflow ? 2 * (BUTTON_WIDTH + SPACING) : 0;
        // Keep the scroll position up to date through key repeats before the row exists.
        this._viewWidth = width - 2 * INSET - buttons;
        if (!this._row)
            return;
        const height = CARD_HEIGHT + 2 * INSET;
        this._panel.set_size(width * scale, height * scale);
        // The auto-hidden shelf reserves no work area. Use its shown height.
        const barTop = side ? available.y + available.height
            : Math.min(area.y + area.height,
                monitor.y + monitor.height - taskbarTable(this._settings, monitor).thickness * scale);
        this._panel.set_position(Math.round(monitor.x + (monitor.width - width * scale) / 2),
            Math.max(monitor.y + 16 * scale, barTop - (24 + height) * scale));
        if (side) {
            this._panel.set_position(Math.round(available.x + (available.width - width * scale) / 2),
                Math.max(available.y + 16 * scale, barTop - (24 + height) * scale));
        }
        this._content.set_size(width * scale, height * scale);
        this._viewport.set_position((INSET + buttons / 2 - RING) * scale, (INSET - RING) * scale);
        this._viewport.set_size((this._viewWidth + 2 * RING) * scale, (CARD_HEIGHT + 2 * RING) * scale);
        this._row.set_size((this._totalWidth + 2 * RING) * scale, (CARD_HEIGHT + 2 * RING) * scale);
        this._back.set_position(INSET * scale, (height - 64) / 2 * scale);
        this._forward.set_position((width - INSET - BUTTON_WIDTH) * scale, (height - 64) / 2 * scale);
        this._back.visible = this._forward.visible = overflow;
    }

    _syncStyle() {
        if (!this._row)
            return;
        if (wantsLightClass())
            this._panel.add_style_class_name(`${PREFIX}-light`);
        else
            this._panel.remove_style_class_name(`${PREFIX}-light`);
        removeSoftShadow(this._panel);
        addSoftShadow(this._panel, {radius: SHADOW_RADIUS,
            layers: [{x: 0, y: 10, blur: SHADOW_BLUR, alpha: isLightShell() ? 0.1 : 0.2}]});
    }

    _select(index, hover = false) {
        this._selectedIndex = index;
        for (const [i, card] of this._cards.entries()) {
            card.ring.remove_style_pseudo_class('focus');
            card.ring.remove_style_pseudo_class('hover');
            if (i === index)
                card.ring.add_style_pseudo_class(hover ? 'hover' : 'focus');
        }
        if (index >= 0) {
            const left = index * (CARD_WIDTH + SPACING);
            this._scrollOffset = Math.max(left + CARD_WIDTH - this._viewWidth, Math.min(left, this._scrollOffset));
        }
        this._syncScroll();
    }

    _move(direction, wrap = false) {
        this._mouseActive = false;
        const count = this._windows.length;
        if (!count)
            return;
        const next = this._selectedIndex + direction;
        this._select(wrap ? (next + count) % count : Math.max(0, Math.min(count - 1, next)));
    }

    _scrollBy(direction) {
        this._scrollOffset += direction * Math.max(CARD_WIDTH + SPACING,
            Math.floor(this._viewWidth / (CARD_WIDTH + SPACING)) * (CARD_WIDTH + SPACING));
        this._syncScroll();
    }

    _syncScroll() {
        const max = Math.max(0, this._totalWidth - this._viewWidth);
        this._scrollOffset = Math.max(0, Math.min(max, this._scrollOffset));
        if (!this._row)
            return;
        this._row.x = -this._scrollOffset * this._scale;
        this._back.reactive = this._back.can_focus = this._scrollOffset > 0;
        this._forward.reactive = this._forward.can_focus = this._scrollOffset < max;
        this._back.opacity = this._back.reactive ? 255 : 80;
        this._forward.opacity = this._forward.reactive ? 255 : 80;
    }

    _keyPress(controller) {
        if (!this.isOpen)
            return Clutter.EVENT_PROPAGATE;
        const [, symbol, keycode] = controller.get_key();
        const [, pressed, latched, locked] = controller.get_state();
        const state = pressed | latched | locked;
        const action = global.display.get_keybinding_action(keycode, state);
        if (symbol === Clutter.KEY_Escape) {
            this.close();
        } else if (symbol === Clutter.KEY_Tab || symbol === Clutter.KEY_ISO_Left_Tab) {
            this._move(state & Clutter.ModifierType.SHIFT_MASK || symbol === Clutter.KEY_ISO_Left_Tab ? -1 : 1, true);
        } else if ([Meta.KeyBindingAction.SWITCH_APPLICATIONS, Meta.KeyBindingAction.SWITCH_WINDOWS].includes(action)) {
            this._move(1, true);
        } else if ([Meta.KeyBindingAction.SWITCH_APPLICATIONS_BACKWARD, Meta.KeyBindingAction.SWITCH_WINDOWS_BACKWARD].includes(action)) {
            this._move(-1, true);
        } else if ([Clutter.KEY_Left, Clutter.KEY_Up].includes(symbol)) {
            this._move(-1);
        } else if ([Clutter.KEY_Right, Clutter.KEY_Down].includes(symbol)) {
            this._move(1);
        } else if ([Clutter.KEY_Return, Clutter.KEY_KP_Enter, Clutter.KEY_space].includes(symbol)) {
            this._finish();
        }
        return Clutter.EVENT_STOP;
    }

    _finish() {
        const window = this._windows[this._selectedIndex];
        this.close();
        if (window)
            Main.activateWindow(window);
    }

    _animate(opening) {
        this._stopAnimation();
        const settings = St.Settings.get();
        const length = motionTime(opening ? 500 : 333);
        const duration = settings.reduced_motion === St.ReducedMotion.REDUCE ? 0 : adjustAnimationTime(length);
        if (!duration) {
            if (opening) {
                this._panel.opacity = this._content.opacity = 255;
                this._content.translation_x = this._content.translation_y = 0;
            } else {
                this._destroyPopup();
            }
            return;
        }
        const fromY = this._content.translation_y;
        const fromAlpha = this._panel.opacity;
        const frame = elapsed => {
            this._panel.opacity = Math.round(255 * (opening ? clamp(elapsed / motionTime(83)) : fromAlpha / 255 * (1 - clamp(elapsed / motionTime(83)))));
            if (opening) {
                this._content.translation_x = -32 * this._scale * (1 - emphasized(elapsed / motionTime(500)));
                this._content.translation_y = -40 * this._scale * (1 - decelerate(elapsed / motionTime(333)));
                this._content.opacity = Math.round(255 * clamp((elapsed - motionTime(83)) / motionTime(83)));
            } else {
                this._content.translation_y = fromY + (-40 * this._scale - fromY) * accelerate(elapsed / motionTime(333));
            }
        };
        frame(0);
        this._timeline = new Clutter.Timeline({actor: this._panel, duration});
        this._timeline.connectObject('new-frame', timeline => frame(timeline.get_elapsed_time() / duration * length),
            'completed', () => {
                this._stopAnimation();
                frame(length);
                if (!opening)
                    this._destroyPopup();
            }, this);
        this._timeline.start();
    }

    _stopAnimation() {
        if (!this._timeline)
            return;
        this._timeline.disconnectObject(this);
        this._timeline.stop();
        this._timeline.set_actor(null);
        this._timeline = null;
    }

    close(animate = true) {
        if (!this._root)
            return;
        const wasOpen = this.isOpen;
        this.isOpen = false;
        if (this._delayId)
            GLib.source_remove(this._delayId);
        this._delayId = 0;
        if (this._modifierLater)
            global.compositor.get_laters().remove(this._modifierLater);
        this._modifierLater = 0;
        if (this._grab) {
            this._grab.disconnectObject(this);
            Main.popModal(this._grab);
            this._grab = null;
        }
        setReactiveQuiet(this._root, false);
        if (this._panel)
            setReactiveQuiet(this._panel, false);
        for (const card of this._cards)
            card.button.reactive = false;
        if (this._back)
            this._back.reactive = false;
        if (this._forward)
            this._forward.reactive = false;
        if (animate && wasOpen && this._panel?.visible)
            this._animate(false);
        else
            this._destroyPopup();
    }

    _destroyPopup() {
        this._stopAnimation();
        for (const window of this._windows)
            window.disconnectObject(this);
        for (const {button} of this._cards)
            button.disconnectObject(this);
        this._cards = [];
        this._keyController?.disconnectObject(this);
        this._root?.disconnectObject(this);
        this._back?.disconnectObject(this);
        this._forward?.disconnectObject(this);
        this._root?.destroy();
        this._root = this._panel = this._content = this._row = this._viewport = null;
        this._back = this._forward = this._keyController = null;
        this._windows = [];
    }

    disable() {
        this._enabled = false;
        this.close(false);
        unregisterGlassProvider(this._glass);
        this._shadowPreparation.destroy();
        for (const name of BINDINGS)
            Main.wm.setCustomKeybindingHandler(name, Shell.ActionMode.NORMAL, this._stockHandler);
        Main.layoutManager.disconnectObject(this);
        global.display.disconnectObject(this);
        global.workspace_manager.disconnectObject(this);
        this._themeContext?.disconnectObject(this);
        this._settings.disconnectObject(this);
        disconnectShellStyle(this);
        this._themeContext = null;
    }
}
