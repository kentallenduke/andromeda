import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Mtk from 'gi://Mtk';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {CursorShake} from '../lib/cursorShake.js';
import {WiggleDetector} from '../lib/wiggleDetector.js';

const {BUTTON1_MASK, BUTTON2_MASK, BUTTON3_MASK, BUTTON4_MASK, BUTTON5_MASK} = Clutter.ModifierType;
const BUTTON_MASK = BUTTON1_MASK | BUTTON2_MASK | BUTTON3_MASK | BUTTON4_MASK | BUTTON5_MASK;

const CursorSpriteContent = GObject.registerClass({Implements: [Clutter.Content]},
class CursorSpriteContent extends GObject.Object {
    setTexture(texture) {
        if (this._texture === texture)
            return;
        this._texture = texture;
        this.invalidate();
    }

    vfunc_paint_content(actor, node) {
        if (!this._texture)
            return;
        const [minFilter, magFilter] = actor.get_content_scaling_filters();
        const textureNode = new Clutter.TextureNode(this._texture, null, minFilter, magFilter);
        textureNode.add_rectangle(actor.get_content_box());
        node.add_child(textureNode);
    }
});

function now() {
    return GLib.get_monotonic_time() / 1000;
}

export class CursorShakeFeature {
    constructor(extension) {
        this._extension = extension;
        this._later = this._hold = this._eventFilter = this._magnifierId = 0;
        this._visibilityInhibited = this._unfocusInhibited = this._unredirectHeld = false;
    }

    enable() {
        this._tracker = global.backend.get_cursor_tracker();
        this._seat = global.stage.get_context().get_backend().get_default_seat();
        this._theme = St.ThemeContext.get_for_stage(global.stage);
        this._magnifier = Main.magnifier;
        this._deviceAllowed = this._buttonPressed = false;
        this._grabActive = global.display.is_grabbed();
        this._state = new CursorShake();
        this._detector = new WiggleDetector(2, {cooldownMs: 0});
        this._detector.connect('triggered', () => this._start());
        this._detector.connect('reversal', () => this._reverse());

        this._actor = new Clutter.Actor({name: 'andromeda-cursor-shake', reactive: false,
            content: new CursorSpriteContent()});
        Shell.util_set_hidden_from_pick(this._actor, true);
        this._actor.set_content_scaling_filters(Clutter.ScalingFilter.TRILINEAR, Clutter.ScalingFilter.LINEAR);
        this._actor.hide();
        Main.layoutManager.uiGroup.add_child(this._actor);

        this._deviceChanged(global.backend.get_last_input_device());
        global.backend.connectObject('last-device-changed', (_backend, device) => this._deviceChanged(device),
            'keymap-layout-group-changed', () => this._detector.reset(), this);
        this._tracker.connectObject('position-invalidated', () => {
            this._motionPending = true;
            this._queueUpdate();
        }, this);
        this._eventFilter = Clutter.Event.add_filter(null, event => {
            const type = event.type();
            if (type === Clutter.EventType.BUTTON_PRESS || type === Clutter.EventType.BUTTON_RELEASE) {
                this._buttonPressed = type === Clutter.EventType.BUTTON_PRESS;
                this._detector.ignore(now(), this._buttonPressed || this._grabActive);
            } else if (type === Clutter.EventType.TOUCH_BEGIN) {
                this._deviceAllowed = false;
                this.stop();
            }
            return Clutter.EVENT_PROPAGATE;
        });
        global.display.connectObject('grab-op-begin', () => {
            this._grabActive = true;
            this._detector.ignore(now(), true);
        }, 'grab-op-end', () => {
            this._grabActive = false;
            this._detector.ignore(now(), this._buttonPressed);
        }, 'in-fullscreen-changed', () => {
            const [x, y] = global.get_pointer();
            if (Main.layoutManager.findMonitorForPoint(x, y)?.inFullscreen)
                this.stop();
            else if (this._state?.active)
                this._clipSprite();
        }, this);
        Main.layoutManager.connectObject('monitors-changed', () => {
            this._monitor = null;
            this.stop();
        }, this);
        this._magnifierId = this._magnifier?.connect('active-changed', (_magnifier, active) => {
            if (active)
                this.stop();
        }) ?? 0;
    }

    _deviceChanged(device) {
        const type = device?.get_device_type();
        if (type === Clutter.InputDeviceType.KEYBOARD_DEVICE)
            return;
        this._touchpad = type === Clutter.InputDeviceType.TOUCHPAD_DEVICE;
        this._deviceAllowed = type === Clutter.InputDeviceType.POINTER_DEVICE || this._touchpad;
        this._detector.reset();
        if (!this._deviceAllowed)
            this.stop();
    }

    _canShow() {
        return this._monitor && !this._monitor.inFullscreen && !this._magnifier?.isActive() &&
            !this._extension._features.get('magic-pointer')?.active;
    }

    _queueUpdate() {
        if (this._later)
            return;
        this._later = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._later = 0;
            this._updatePointer();
            return GLib.SOURCE_REMOVE;
        });
    }

    _updatePointer() {
        const motion = this._motionPending;
        this._motionPending = false;
        const [x, y, modifiers] = global.get_pointer();
        this._x = x;
        this._y = y;
        // Presses over Wayland clients can bypass the Clutter event filter.
        const buttonPressed = (modifiers & BUTTON_MASK) !== 0;
        if (buttonPressed !== this._buttonPressed) {
            this._buttonPressed = buttonPressed;
            this._detector.ignore(now(), buttonPressed);
        }
        const monitor = Main.layoutManager.findMonitorForPoint(x, y);
        if (monitor !== this._monitor) {
            this._monitor = monitor;
            this._viewScale = 1;
            if (monitor) {
                const layout = new Mtk.Rectangle();
                const view = global.stage.peek_stage_views().find(candidate => {
                    candidate.get_layout(layout);
                    return layout.x === monitor.x && layout.y === monitor.y &&
                        layout.width === monitor.width && layout.height === monitor.height;
                });
                this._viewScale = view?.get_scale() ?? 1;
            }
            this._spriteDirty = true;
        }
        if (!this._canShow() || (!this._state.active && !this._tracker.get_pointer_visible())) {
            this.stop();
            return;
        }
        if (this._state.active) {
            if (this._spriteDirty && !this._updateSprite()) {
                this.stop();
                return;
            }
            this._placeSprite();
            // Chrome added while the copy shows (a modal's Lightbox, a popup) would cover it.
            const uiGroup = Main.layoutManager.uiGroup;
            if (uiGroup.get_last_child() !== this._actor)
                uiGroup.set_child_above_sibling(this._actor, null);
        }
        if (motion && this._deviceAllowed && !buttonPressed && !this._grabActive) {
            const scale = this._theme.scale_factor;
            this._detector.feed(x / scale, y / scale, now(), this._touchpad);
        }
    }

    _readSprite() {
        const texture = this._tracker.get_sprite();
        if (!texture)
            return null;
        const width = texture.get_width();
        const height = texture.get_height();
        // Wayland clients can hide the cursor with a transparent 1×1 sprite.
        return width <= 2 || height <= 2 ? null : {texture, width, height};
    }

    _updateSprite(sprite = this._readSprite()) {
        this._spriteDirty = false;
        if (!sprite)
            return false;
        const {texture, width, height} = sprite;
        let scale = this._tracker.get_scale();
        // Mutter's Xcursor viewport uses the logical cursor size, which the tracker omits.
        const cursorSize = Meta.prefs_get_cursor_size();
        const themeCursor = scale === 1 && width === height && width > cursorSize;
        if (themeCursor)
            scale = cursorSize / width;
        const [hotX, hotY] = this._tracker.get_hot();
        this._hotX = Math.round(hotX * scale);
        this._hotY = Math.round(hotY * scale);
        const stageWidth = themeCursor ? cursorSize : width * scale;
        const stageHeight = themeCursor ? cursorSize : height * scale;
        this._actor.set_size(stageWidth, stageHeight);
        this._actor.set_pivot_point(this._hotX / stageWidth, this._hotY / stageHeight);
        this._actor.content.setTexture(texture);
        return true;
    }

    _placeSprite() {
        const {x, y} = this._monitor;
        const scale = this._viewScale;
        this._actor.set_translation(
            x + Math.round((this._x - x - this._hotX) * scale) / scale,
            y + Math.round((this._y - y - this._hotY) * scale) / scale, 0);
        this._clipSprite();
    }

    _setScale(scale) {
        this._actor.set_scale(scale, scale);
        this._clipSprite();
    }

    // Keep an enlarged copy off a fullscreen window on a neighboring monitor (fullscreen guard).
    _clipSprite() {
        const actor = this._actor;
        const scale = actor.scale_x;
        if (!this._monitor || scale <= 1 ||
            !Main.layoutManager.monitors.some(monitor => monitor !== this._monitor && monitor.inFullscreen)) {
            if (actor.has_clip)
                actor.remove_clip();
            return;
        }
        // The copy is placed by translation only and scaled around the hotspot.
        const {x, y, width, height} = this._monitor;
        actor.set_clip(this._hotX + (x - actor.translation_x - this._hotX) / scale,
            this._hotY + (y - actor.translation_y - this._hotY) / scale, width / scale, height / scale);
    }

    _start() {
        if (this._state.active || !this._canShow() || !this._tracker.get_pointer_visible())
            return;
        const sprite = this._readSprite();
        if (!sprite)
            return;
        const grow = this._state.trigger(now(), St.Settings.get().enable_animations);
        try {
            this._actor.show();
            this._updateSprite(sprite);
            this._setScale(1);
            this._placeSprite();
            Main.layoutManager.uiGroup.set_child_above_sibling(this._actor, null);
            global.compositor.disable_unredirect();
            this._unredirectHeld = true;
            this._seat.inhibit_unfocus();
            this._unfocusInhibited = true;
            this._tracker.inhibit_cursor_visibility();
            this._visibilityInhibited = true;
            // Our own hide emits visibility-changed synchronously. Listen after the handoff.
            this._spriteSignal = this._tracker.connect('cursor-changed', () => {
                this._spriteDirty = true;
                this._queueUpdate();
            });
            // Chrome added or raised over the copy: restack from the later, never inside the notify
            // (it can fire during another actor's map).
            this._childSignal = Main.layoutManager.uiGroup.connect('notify::last-child', uiGroup => {
                if (uiGroup.get_last_child() !== this._actor)
                    this._queueUpdate();
            });
            this._visibilitySignal = this._tracker.connect('visibility-changed', () => {
                if (!this._tracker.get_pointer_visible())
                    this.stop();
            });
            this._ease(grow, Clutter.AnimationMode.EASE_OUT_QUAD);
            this._queueHold();
        } catch (error) {
            this.stop();
            throw error;
        }
    }

    _reverse() {
        if (!this._state.active)
            return;
        const grow = this._state.reverse(now());
        if (grow)
            this._ease(grow, Clutter.AnimationMode.EASE_OUT_QUAD);
        this._queueHold();
    }

    _queueHold() {
        if (this._hold)
            GLib.source_remove(this._hold);
        const delay = Math.max(0, Math.ceil(this._state.holdUntil - now()));
        this._hold = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delay, () => {
            this._hold = 0;
            const shrink = this._state.shrink(now());
            if (shrink)
                this._ease(shrink, Clutter.AnimationMode.EASE_IN_OUT_QUAD, () => this.stop());
            else
                this._queueHold();
            return GLib.SOURCE_REMOVE;
        });
    }

    _ease({scale, duration}, mode, done) {
        this._cancelEase();
        if (!duration) {
            this._setScale(scale);
            done?.();
            return;
        }
        const from = this._actor.scale_x;
        const timeline = this._timeline = Clutter.Timeline.new_for_actor(this._actor, duration);
        timeline.set_progress_mode(mode);
        timeline.connectObject('new-frame', () => {
            const size = from + (scale - from) * timeline.get_progress();
            this._setScale(size);
        }, 'completed', () => {
            this._cancelEase();
            this._setScale(scale);
            done?.();
        }, this);
        timeline.start();
    }

    _cancelEase() {
        if (!this._timeline)
            return;
        this._timeline.disconnectObject(this);
        this._timeline.stop();
        this._timeline = null;
    }

    stop() {
        this._detector?.reset();
        if (!this._state?.active)
            return;
        this._state.reset();
        if (this._hold)
            GLib.source_remove(this._hold);
        this._hold = 0;
        this._cancelEase();
        if (this._spriteSignal)
            this._tracker.disconnect(this._spriteSignal);
        if (this._visibilitySignal)
            this._tracker.disconnect(this._visibilitySignal);
        if (this._childSignal)
            Main.layoutManager.uiGroup.disconnect(this._childSignal);
        this._spriteSignal = this._visibilitySignal = this._childSignal = 0;
        this._actor.hide();
        this._actor.remove_clip();
        this._actor.content.setTexture(null);
        if (this._visibilityInhibited) {
            this._visibilityInhibited = false;
            this._tracker.uninhibit_cursor_visibility();
        }
        if (this._unfocusInhibited) {
            this._unfocusInhibited = false;
            this._seat.uninhibit_unfocus();
        }
        if (this._unredirectHeld) {
            this._unredirectHeld = false;
            global.compositor.enable_unredirect();
        }
    }

    disable() {
        if (this._later)
            global.compositor.get_laters().remove(this._later);
        this._later = 0;
        this._motionPending = false;
        this.stop();
        if (this._eventFilter)
            Clutter.Event.remove_filter(this._eventFilter);
        if (this._magnifierId)
            this._magnifier.disconnect(this._magnifierId);
        this._eventFilter = this._magnifierId = 0;
        this._tracker?.disconnectObject(this);
        global.backend.disconnectObject(this);
        global.display.disconnectObject(this);
        Main.layoutManager.disconnectObject(this);
        this._detector?.disconnectAll();
        this._actor?.destroy();
        this._actor = this._detector = this._state = null;
        this._tracker = this._seat = this._theme = this._magnifier = this._monitor = null;
    }
}
