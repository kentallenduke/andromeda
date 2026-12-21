// Classic screenshot shelf restored from 4973cc2f; desktop actions use Gio.
import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Shell from 'gi://Shell';
import St from '../lib/st.js';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {adjustAnimationTime} from 'resource:///org/gnome/shell/misc/animationUtils.js';

import {isUserSession} from '../lib/sessionMode.js';
import {appIcon} from '../lib/appIconOverrides.js';
import {watchAppIdentity} from '../lib/appIdentity.js';
import {stableTree} from '../lib/a11y.js';
import {desktopStore, io} from '../lib/desktopStore.js';
import {cubicBezier} from '../lib/easing.js';
import {HoverTooltip} from '../lib/hoverTooltip.js';
import {AnimationClock, easeActor, motionTime} from '../lib/motion.js';
import {GRADIA_STORE_URI, launchInfo} from '../lib/gradia.js';
import {RoundedClip} from '../lib/roundedClip.js';
import {CaptureDragSurface} from '../lib/screenCaptureDrag.js';
import {addSoftShadow} from '../lib/softShadow.js';
import {captureWorkArea, clampPosition, preferredEditor, SHELF_MOTION, SHELF_TIMEOUT, shelfActionTranslation,
    shelfAdjustedVelocity, shelfDismissalDistance, shelfDismissalFrame, shelfDismissDirection, shelfDismisses,
    shelfPreviewFrame, shelfScrollTravel, shelfSwipeTranslation, viewerOnly} from '../lib/screenCapture.js';
import {widgetDefinition} from '../lib/widgetDefinitions.js';
import {DesktopSnackbar} from './desktopSnackbar.js';

const GRADIA_OFFERED = 'capture-gradia-offered';
const SCROLL_END_DELAY = 150;
const SCROLL_VELOCITY_WINDOW = 100;
const ICON_DIR = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent().get_child('icons');
const scale = () => St.ThemeContext.get_for_stage(global.stage).scale_factor;
const unlocked = () => isUserSession(Main.sessionMode) && !Main.sessionMode.isLocked;
const size = actor => ({width: actor.get_preferred_width(-1)[1], height: actor.get_preferred_height(-1)[1]});
// Measuring the chrome actor itself clears Clutter's request flags, allowing
// the next position or style change to queue another shallow relayout.
function chromeSize(actor) {
    const node = actor.get_theme_node();
    const layout = actor.layout_manager;
    const [, width] = node.adjust_preferred_width(...layout.get_preferred_width(actor, -1));
    const [, height] = node.adjust_preferred_height(...layout.get_preferred_height(actor, -1));
    return {width, height};
}

const animations = () => St.Settings.get().enable_animations && St.Settings.get().reducedMotion !== St.ReducedMotion.REDUCE;
const fastOutSlowIn = cubicBezier(0.4, 0, 0.2, 1);
const inert = actor => { actor.add_accessible_state(Atk.StateType.HORIZONTAL); return actor; };
// A light elevation-4 shadow with a continuous tail, including outside the scroller.
const shadow = (actor, radius) => addSoftShadow(actor, {radius, layers: [{x: 0, y: 4, blur: 16, alpha: 0.18}]});
const icon = glyph => new St.Icon({icon_size: 24, ...(typeof glyph === 'string' ? {icon_name: glyph} : {gicon: glyph})});
const action = (glyph, label, callback, style = 'andromeda-capture-action') => {
    const button = new St.Button({style_class: style, child: icon(glyph), accessible_name: label,
        can_focus: true, reactive: true, track_hover: true});
    button.connect('clicked', callback);
    return button;
};

class ShelfTooltip extends HoverTooltip {
    _measure() {
        const box = super._measure();
        if (box) {
            const {anchor, area, scale: s} = this._placement;
            box.y = Math.round(Math.max(area.y, anchor.y - box.height - 8 * s));
        }
        return box;
    }
}

// BinLayout clamps an aligned child to the container's box, so a tiny or
// sliver-thin screenshot would shrink the close badge along with its preview.
// Re-allocate the badge at its natural size in the aligned top corner.
const PreviewLayout = GObject.registerClass(
class PreviewLayout extends Clutter.BinLayout {
    vfunc_allocate(container, box) {
        super.vfunc_allocate(container, box);
        const badge = this.badge;
        if (!badge?.visible || badge.get_parent() !== container)
            return;
        const [, width] = badge.get_preferred_width(-1);
        const [, height] = badge.get_preferred_height(width);
        const x = Math.round(badge.x_align === Clutter.ActorAlign.START ? box.x1 : box.x2 - width);
        const y = Math.round(box.y1);
        badge.allocate(new Clutter.ActorBox({x1: x, y1: y, x2: x + width, y2: y + height}));
    }
});

export const CaptureShelf = GObject.registerClass(
class CaptureShelf extends St.BoxLayout {
    _init(feature, file, area, origin, showFlash = false) {
        super._init({style_class: 'andromeda-capture-shelf', orientation: Clutter.Orientation.VERTICAL,
            reactive: true, track_hover: true, opacity: 0,
            offscreen_redirect: Clutter.OffscreenRedirect.AUTOMATIC_FOR_OPACITY});
        this.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._feature = feature;
        this.file = file;
        this._area = area;
        this._monitorIndex = Main.layoutManager.findMonitorForPoint(area.x + area.width / 2, area.y + area.height / 2)?.index ??
            Main.layoutManager.primaryIndex;
        this._origin = origin;
        this._showFlash = showFlash;
        this._live = true;
        this._sources = new Set();
        this._timelines = new Set();
        this._cancellable = new Gio.Cancellable();
        const rtl = this.get_text_direction() === Clutter.TextDirection.RTL;
        this._previewGroup = inert(new St.Widget({layout_manager: new PreviewLayout(),
            x_align: rtl ? Clutter.ActorAlign.END : Clutter.ActorAlign.START}));
        this._border = inert(new St.Widget({style_class: 'andromeda-capture-preview-border',
            x_expand: true, y_expand: true}));
        shadow(this._border, 16);
        this._previewGroup.add_child(this._border);
        this._thumbnail = action('camera-photo-symbolic', 'Edit screenshot', () => this._edit(), 'andromeda-capture-preview');
        this._previewGroup.add_child(this._thumbnail);
        this._close = action('window-close-symbolic', 'Dismiss screenshot', () => this.dismiss(), 'andromeda-capture-shelf-close');
        this._close.set({opacity: 0, x_expand: true, y_expand: true,
            x_align: rtl ? Clutter.ActorAlign.START : Clutter.ActorAlign.END, y_align: Clutter.ActorAlign.START});
        this._previewGroup.add_child(this._close);
        this._previewGroup.layout_manager.badge = this._close;
        this.add_child(this._previewGroup);
        this._actions = inert(new St.BoxLayout({style_class: 'andromeda-capture-actions'}));
        this._shareButton = action('document-send-symbolic', 'Share screenshot', () => this._share());
        this._actions.add_child(this._shareButton);
        this._actions.add_child(action('document-edit-symbolic', 'Edit screenshot', () => this._edit()));
        this._noteTooltip = null;
        if (unlocked()) {
            const noteIcon = new Gio.FileIcon({file: ICON_DIR.get_child('andromeda-quick-note-symbolic.svg')});
            const save = action(noteIcon, 'Save to note', () => this._saveToNote());
            this._actions.add_child(save);
            this._noteTooltip = new ShelfTooltip({allow: actor => actor.allocation.is_initialized(), warm: false});
            this._noteTooltip.enable();
            this._noteTooltip.add(save, save.accessible_name);
        }
        this._actions.add_child(action('user-trash-symbolic', 'Delete screenshot', () => this._delete()));
        this._scroll = inert(new St.ScrollView({style_class: 'andromeda-capture-action-scroll',
            hscrollbar_policy: St.PolicyType.EXTERNAL, vscrollbar_policy: St.PolicyType.NEVER,
            overlay_scrollbars: true}));
        this._scroll.set_child(this._actions);
        shadow(this._scroll, 'capsule');
        this.add_child(this._scroll);
        this._setInteractive(false);
        this._chooser = inert(new St.BoxLayout({style_class: 'andromeda-capture-share',
            orientation: Clutter.Orientation.VERTICAL, visible: false, reactive: true, track_hover: true}));
        shadow(this._chooser, 28);
        Main.layoutManager.addChrome(this._chooser); // GNOME 51: chrome always affects input
        this._chooser.connectObject('notify::hover', () => this._resetTimeout(), this);
        this.connect('notify::hover', () => {
            if (!this._live)
                return;
            this._updateClose();
            this._resetTimeout();
        });
        this._close.connect('key-focus-in', () => this._updateClose());
        this._close.connect('key-focus-out', () => this._updateClose());
        global.stage.connectObject('notify::key-focus', () => this._resetTimeout(), this);
        this.connect('captured-event', (_actor, event) => {
            this._resetTimeout();
            return event.type() === Clutter.EventType.SCROLL ? this._scrollEvent(event) : this._key(event);
        });
        this._chooser.connectObject('captured-event', (_actor, event) => this._key(event), this);
        // Only the thumbnail owns pointer pans. Trackpad swipes can start anywhere on the shelf.
        this._pan = new Clutter.PanGesture({required_button: Clutter.BUTTON_PRIMARY});
        this._pan.connect('may-recognize', () => this._canBeginSwipe());
        this._pan.connect('recognize', () => {
            if (!this._beginSwipe('shell-pan')) {
                this._pan.cancel();
                return;
            }
            this._dragX = this._pan.get_begin_centroid_abs().x;
        });
        this._pan.connect('pan-update', () => {
            if (this._swipe?.source === 'shell-pan')
                this._updateSwipe((this._pan.get_centroid_abs().x - this._dragX) / scale());
        });
        this._pan.connect('end', () => {
            if (this._swipe?.source === 'shell-pan')
                this._endSwipe(this._pan.get_velocity_abs().get_x() / scale());
        });
        this._pan.connect('cancel', () => {
            if (this._swipe?.source === 'shell-pan')
                this._endSwipe(0, true);
        });
        this._thumbnail.add_action(this._pan);
        Main.layoutManager.addChrome(this); // GNOME 51: chrome always affects input
        this._dragSurface = new CaptureDragSurface(this);
        this._dragSurface.enable();
        this.connect('destroy', () => {
            this._live = false;
            this._cancellable.cancel();
            this._noteTooltip?.disable();
            this._clearSwipe();
            this._dragSurface?.disable();
            this._dragSurface = null;
        });
        global.focus_manager.add_group(this);
        global.focus_manager.add_group(this._chooser);
        this._filter = Clutter.Event.add_filter(null, event => {
            if (!this._chooser.visible || ![Clutter.EventType.BUTTON_PRESS, Clutter.EventType.TOUCH_BEGIN].includes(event.type()))
                return Clutter.EVENT_PROPAGATE;
            const [x, y] = event.get_coords();
            const hit = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, x, y);
            if (!hit || !this._chooser.contains(hit) && !this._shareButton.contains(hit))
                this._closeShare();
            return Clutter.EVENT_PROPAGATE;
        });
        this._position();
        this._load();
        feature._themeActor(this);
        feature._themeActor(this._chooser);
        stableTree(this);
        stableTree(this._chooser);
    }

    _shelfCentres() {
        // The wall can move the shelf across the centre without changing its home edge.
        return [this._destination.x + this._destination.width / 2, this._area.x + this._area.width / 2];
    }

    _canSwipe() {
        return this._live && !this._entering && !this._dismissing && !this._chooser.visible;
    }

    get _paused() {
        return !!(this._busy || this._swipe?.started || this._dragSurface?.pressHeld);
    }

    _canBeginSwipe() {
        return this._canSwipe() && !this._swipe && !this._paused;
    }

    _beginSwipe(source) {
        if (!this._canBeginSwipe())
            return false;
        this._swipe = {source, dx: 0};
        this._startSwipe();
        return true;
    }

    _startSwipe() {
        this._swipe.started = true;
        this.remove_all_transitions();
        this._resetTimeout();
    }

    _updateSwipe(dx) {
        this._swipe.dx = dx;
        const dir = shelfDismissDirection(...this._shelfCentres());
        this.translation_x = Math.round(shelfSwipeTranslation(dx, dir) * scale());
    }

    _scrollEvent(event) {
        if (event.get_scroll_direction() !== Clutter.ScrollDirection.SMOOTH ||
            event.get_scroll_source() !== Clutter.ScrollSource.FINGER)
            return Clutter.EVENT_PROPAGATE;
        const [dx, dy] = event.get_scroll_delta();
        const flags = event.get_scroll_finish_flags();
        let consumed;
        if (flags & Clutter.ScrollFinishFlags.HORIZONTAL) {
            consumed = this._endScrollSwipe('shell-scroll');
        } else if (flags & Clutter.ScrollFinishFlags.VERTICAL && !dx) {
            if (this._swipe?.axis !== 'horizontal')
                this._endScrollSwipe('shell-scroll');
            return Clutter.EVENT_PROPAGATE;
        } else {
            const target = !this._swipe && global.stage.get_event_actor(event);
            consumed = this._scrollSwipe('shell-scroll', dx, dy, 'clutter',
                !!(event.get_scroll_flags() & Clutter.ScrollFlags.INVERTED), !!target && this._scroll.contains(target));
        }
        return consumed ? Clutter.EVENT_STOP : Clutter.EVENT_PROPAGATE;
    }

    _scrollSwipe(source, dx, dy, unit, inverted, overActions = false) {
        if (!this._canSwipe() || !Number.isFinite(dx) || !Number.isFinite(dy))
            return false;
        let swipe = this._swipe;
        if (swipe && swipe.source !== source || !swipe && this._paused)
            return false;
        if (!swipe) {
            if (!dx && !dy)
                return false;
            swipe = this._swipe = {source, dx: 0, dy: 0, axis: null, overActions, samples: [], timeout: 0};
        }
        this._removeScrollTimeout();
        swipe.timeout = this._after(SCROLL_END_DELAY, () => {
            swipe.timeout = 0;
            this._endScrollSwipe(source);
        });

        if (swipe.overActions && dx) {
            const {value, lower, upper, page_size} = this._scroll.hadjustment;
            const delta = this._scroll.get_text_direction() === Clutter.TextDirection.RTL ? -dx : dx;
            if (delta < 0 ? value > lower : value < upper - page_size)
                swipe.axis = 'ignored';
            swipe.overActions = false;
        }
        if (swipe.axis === 'ignored')
            return false;

        const s = scale();
        swipe.dx += shelfScrollTravel(dx, unit, inverted) / s;
        swipe.dy += shelfScrollTravel(dy, unit, inverted) / s;
        const now = GLib.get_monotonic_time() / 1000;
        swipe.samples.push({x: swipe.dx, time: now});
        while (swipe.samples[0].time < now - SCROLL_VELOCITY_WINDOW)
            swipe.samples.shift();
        if (!swipe.axis && Math.hypot(swipe.dx, swipe.dy) >= St.Settings.get().drag_threshold) {
            swipe.axis = Math.abs(swipe.dx) > Math.abs(swipe.dy) ? 'horizontal' : 'ignored';
            if (swipe.axis === 'horizontal') {
                this._startSwipe();
                this._dragSurface?._holdGesture();
                if (source === 'shell-scroll') {
                    // Keep receiving scrolls after the shelf moves out from under the pointer.
                    swipe.grab = global.stage.grab(this);
                }
            }
        }
        if (swipe.axis !== 'horizontal')
            return false;
        this._updateSwipe(swipe.dx);
        return true;
    }

    _endScrollSwipe(source) {
        const swipe = this._swipe;
        if (swipe?.source !== source)
            return false;
        const [first] = swipe.samples, last = swipe.samples.at(-1);
        const age = last ? GLib.get_monotonic_time() / 1000 - last.time : Infinity;
        const velocity = age <= SCROLL_END_DELAY && last.time > first.time
            ? (last.x - first.x) / (last.time - first.time) : 0;
        this._endSwipe(velocity);
        return swipe.axis === 'horizontal';
    }

    _removeScrollTimeout() {
        if (this._swipe?.timeout) {
            GLib.source_remove(this._swipe.timeout);
            this._sources.delete(this._swipe.timeout);
            this._swipe.timeout = 0;
        }
    }

    _clearSwipe() {
        this._removeScrollTimeout();
        const swipe = this._swipe;
        this._swipe = null;
        swipe?.grab?.dismiss();
        return swipe;
    }

    _endSwipe(velocity, cancelled = false) {
        const swipe = this._clearSwipe();
        if (!swipe || !this._live)
            return;
        if (swipe.source === 'helper-pan' || swipe.axis === 'horizontal')
            this._dragSurface?._finishGesture();
        if (this._dismissing || !swipe.started)
            return;
        const dir = shelfDismissDirection(...this._shelfCentres());
        if (!cancelled && shelfDismisses(swipe.dx, velocity, dir))
            this.dismiss(velocity);
        else
            this._springBack();
        this._resetTimeout();
    }

    _springBack() {
        easeActor(this, {translation_x: 0, duration: animations() ? 300 : 0}, [0.4, 0, 0.2, 1]);
    }

    _updateClose() {
        if (this._live)
            this._close.opacity = this.hover || this._dragSurface?.hovered || global.stage.key_focus === this._close ? 255 : 0;
    }

    _setInteractive(enabled) {
        this.reactive = enabled;
        for (const actor of [this._thumbnail, this._close, ...this._actions.get_children()])
            actor.reactive = actor.can_focus = enabled;
    }

    _key(event) {
        if (event.type() !== Clutter.EventType.KEY_PRESS || event.get_key_symbol() !== Clutter.KEY_Escape)
            return Clutter.EVENT_PROPAGATE;
        if (this._chooser.visible)
            this._closeShare(true);
        else
            this.dismiss();
        return Clutter.EVENT_STOP;
    }

    _after(ms, callback) {
        const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            this._sources.delete(id);
            if (this._live)
                callback();
            return GLib.SOURCE_REMOVE;
        });
        this._sources.add(id);
        return id;
    }

    _resetTimeout() {
        if (!this._live)
            return;
        if (this._timeout) {
            GLib.source_remove(this._timeout);
            this._sources.delete(this._timeout);
        }
        this._timeout = 0;
        const focus = global.stage.key_focus;
        if (this._dismissing || this._entering || this._paused || this.hover || this._dragSurface?.hovered ||
            this._chooser.visible || focus && this.contains(focus))
            return;
        this._timeout = this._after(SHELF_TIMEOUT, () => { this._timeout = 0; this.dismiss(); });
    }

    _queuePosition() {
        if (!this._live || this._dismissing || this._positionSource)
            return;
        // Visibility/allocation notifications can run inside layout or unmapping.
        this._positionSource = this._after(0, () => {
            this._positionSource = 0;
            this._position();
        });
    }

    _position() {
        if (!this._live || this._dismissing || !this.get_stage())
            return;
        // Capture closes asynchronously; struts may have changed since the save.
        this._area = captureWorkArea(Main.layoutManager, this._monitorIndex) ?? this._area;
        const monitorIndex = Main.layoutManager.monitors[this._monitorIndex]
            ? this._monitorIndex : Main.layoutManager.primaryIndex;
        const hasTaskbar = isUserSession(Main.sessionMode);
        const bar = hasTaskbar ? this._feature._extension._features.get('taskbar')?.getBarActor(monitorIndex) ?? null : null;
        if (bar !== this._taskbar) {
            this._taskbar?.disconnectObject(this);
            this._taskbar = bar;
            bar?.connectObject('notify::visible', () => this._queuePosition(),
                'notify::mapped', () => this._queuePosition(),
                'notify::translation-y', () => this._queuePosition(),
                'notify::translation-x', () => this._queuePosition(),
                'notify::allocation', () => this._queuePosition(),
                'destroy', () => {
                    bar.disconnectObject(this);
                    this._taskbar = null;
                    this._queuePosition();
                }, this);
        }
        const s = scale();
        this._scroll.set_style(`max-width: ${Math.max(1, this._area.width / s - 24)}px;`);
        const {width, height} = chromeSize(this);
        const rtl = this.get_text_direction() === Clutter.TextDirection.RTL;
        let bottom = this._area.y + this._area.height;
        if (bar?.visible && bar.mapped) {
            const box = bar.allocation;
            if ((!bar._edgeName || bar._edgeName === 'bottom') && box.y2 > box.y1)
                bottom = Math.min(bottom, box.y1 + bar.translation_y);
        }
        this._destination = {x: rtl ? this._area.x + this._area.width - width - 12 * s : this._area.x + 12 * s,
            y: Math.max(this._area.y, bottom - height - 12 * s), width};
        if (bar?.visible && bar.mapped) {
            const box = bar.allocation;
            if (box.x2 > box.x1) {
                if (bar._edgeName === 'left' && !rtl)
                    this._destination.x = Math.max(this._destination.x, box.x2 + bar.translation_x + 12 * s);
                else if (bar._edgeName === 'right' && rtl)
                    this._destination.x = Math.min(this._destination.x, box.x1 + bar.translation_x - width - 12 * s);
            }
        }
        this.set_position(this._destination.x, this._destination.y);
        if (this._chooser.visible && this._chooser.get_stage()) {
            const chooser = chromeSize(this._chooser);
            const p = clampPosition({x: this._destination.x, y: this._destination.y - chooser.height - 8 * s},
                chooser, this._area, 12 * s);
            this._chooser.set_position(p.x, p.y);
        }
    }

    _load() {
        const s = scale();
        const ratio = this._origin.height / Math.max(1, this._origin.width);
        const height = Math.min(80 * s * ratio, Math.max(s, this._area.height - size(this._scroll).height - 16 * s));
        const width = height / ratio;
        // St 51 returns an actor immediately and fills its content asynchronously.
        // Its cache loader avoids GdkPixbuf's glycin path on the Shell thread.
        this._image = St.TextureCache.get_default().load_file_async(this.file,
            Math.ceil(width / s), Math.ceil(height / s), s, this.get_resource_scale());
        this._image.set_size(width, height);
        this._clip = new RoundedClip(12 * s);
        this._image.add_effect_with_name('andromeda-screenshot-round', this._clip);
        this._thumbnail.child = inert(new St.Bin({child: this._image, width, height,
            style_class: 'andromeda-capture-preview-image'}));
        this._sizePreview(width, height);
        this._position();
        const deadline = GLib.get_monotonic_time() + 5000000;
        const ready = () => {
            const texture = this._image.content?.get_texture?.();
            if (texture || GLib.get_monotonic_time() >= deadline) {
                if (texture) {
                    const aspect = texture.get_height() / Math.max(1, texture.get_width());
                    const h = Math.min(80 * s * aspect, Math.max(s, this._area.height - size(this._scroll).height - 16 * s));
                    this._sizePreview(h / aspect, h);
                } else {
                    this._image.destroy();
                    this._clip = null;
                    this._thumbnail.child.child = icon('image-missing-symbolic');
                }
                this._enter();
            } else {
                this._after(30, ready);
            }
        };
        this._after(16, ready);
    }

    _sizePreview(width, height) {
        if (!this._live || !this.get_stage())
            return;
        this._image.set_size(width, height);
        this._thumbnail.child.set_size(width, height);
        // Keep the outer requests tied to the loaded image, independent of the
        // expanding border and close overlay's preferred sizes.
        const border = 8 * scale();
        this._thumbnail.set_size(width + border, height + border);
        this._previewGroup.set_size(width + border, height + border);
        const rtl = this.get_text_direction() === Clutter.TextDirection.RTL;
        this._close.translation_x = (rtl ? -12 : 12) * scale();
        this._close.translation_y = -12 * scale();
    }

    _timeline(ms, update, complete = null) {
        const duration = Math.max(1, Math.round(adjustAnimationTime(motionTime(ms))));
        const timeline = new Clutter.Timeline({actor: global.stage, duration});
        this._timelines.add(timeline);
        timeline.connectObject('new-frame', (_timeline, elapsed) => {
            if (!animations()) {
                this._finishEntrance();
                return;
            }
            update(Math.min(1, elapsed / duration));
        }, 'completed', () => {
            this._timelines.delete(timeline);
            timeline.disconnectObject(this);
            update(1);
            complete?.();
        }, this);
        update(0);
        timeline.start();
    }

    _holdFirstFrame(start) {
        // Warm the texture/clip at its initial rectangle, then leave the paint
        // stack before starting either clock. A slow first paint consumes no age.
        this._entryPaint = global.stage.connect('after-paint', () => {
            global.stage.disconnect(this._entryPaint);
            this._entryPaint = 0;
            const id = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                this._sources.delete(id);
                if (this._live)
                    start();
                return GLib.SOURCE_REMOVE;
            });
            this._sources.add(id);
        });
        global.stage.queue_redraw();
    }

    _finishEntrance() {
        for (const timeline of this._timelines) {
            timeline.disconnectObject(this);
            timeline.stop();
        }
        this._timelines.clear();
        this._flash?.destroy();
        this._flash = null;
        this._flying?.destroy();
        this._flying = null;
        this._thumbnail.opacity = this._border.opacity = this._scroll.opacity = 255;
        this._scroll.translation_y = 0;
        this.clip_to_allocation = false;
        this._entering = false;
        this._setInteractive(true);
        this._updateClose();
        this._dragSurface?._queuePointer();
        this._resetTimeout();
    }

    _enter() {
        this._position();
        // Android's shelf window clips the translated actions. The flying image
        // is a sibling, so this clips only the shelf and its pill/shadow.
        this.clip_to_allocation = true;
        this.opacity = 255;
        if (!this._clip || !animations()) {
            this._finishEntrance();
            return;
        }
        this._entering = true;
        this._thumbnail.opacity = this._border.opacity = this._close.opacity = 0;
        const frame = size(this._thumbnail), target = size(this._thumbnail.child), s = scale();
        const rtl = this.get_text_direction() === Clutter.TextDirection.RTL;
        const preview = {...target};
        // Only the cloned texture flies. Border/background and their soft shadow
        // stay at the final size, hidden until the move has finished.
        this._flying = inert(new St.Widget({content: this._image.content,
            content_gravity: Clutter.ContentGravity.RESIZE_FILL}));
        this._flying.set_size(target.width, target.height);
        this._flying.set_pivot_point(0.5, 0.5);
        const flyClip = new RoundedClip(0);
        this._flying.add_effect_with_name('andromeda-screenshot-flight-round', flyClip);
        Main.layoutManager.uiGroup.add_child(this._flying);
        let xAge = 0, yAge = 0;
        const render = () => {
            // Follow a deferred work-area update while the image is in flight.
            preview.x = this._destination.x + (rtl ? this._destination.width - frame.width : 0) + 4 * s;
            preview.y = this._destination.y + 16 * s; // shelf's top padding + preview border
            const f = shelfPreviewFrame(this._origin, preview, xAge, yAge);
            this._flying.set_position(f.x, f.y);
            this._flying.set_scale(f.scaleX, f.scaleY);
            // Andromeda's existing radius interpolation; Googlebook fixes the end clip.
            flyClip.set_uniform_float('clipRadius', 1, [12 * s * fastOutSlowIn(xAge / SHELF_MOTION.x)]);
        };
        render();
        const actionOffset = size(this._scroll).height;
        this._scroll.translation_y = actionOffset;
        const move = () => {
            this._flying.opacity = 255;
            this._timeline(SHELF_MOTION.x, t => { xAge = t * SHELF_MOTION.x; render(); });
            this._timeline(SHELF_MOTION.y, t => {
                yAge = t * SHELF_MOTION.y;
                render();
                this._scroll.translation_y = shelfActionTranslation(actionOffset, yAge);
            }, () => {
                // Preview doOnEnd snaps both coordinates/scales; staticUI contains
                // the border/badge only. The action background has already risen.
                this._thumbnail.opacity = 255;
                this._flying.destroy();
                this._flying = null;
                // The actions have landed; let their resting elevation and the
                // border's following fade paint outside the shelf again.
                this.clip_to_allocation = false;
                this._timeline(SHELF_MOTION.fade, t => {
                    this._border.opacity = Math.round(255 * fastOutSlowIn(t));
                }, () => this._finishEntrance());
            });
        };
        if (this._showFlash) {
            this._flying.opacity = 0;
            this._flash = inert(new St.Widget({style_class: 'andromeda-capture-flash', opacity: 0}));
            this._flash.set_position(this._origin.x, this._origin.y);
            this._flash.set_size(this._origin.width, this._origin.height);
            Main.layoutManager.uiGroup.add_child(this._flash);
        }
        this._holdFirstFrame(() => {
            if (!animations()) {
                this._finishEntrance();
                return;
            }
            if (!this._flash) {
                move();
                return;
            }
            this._timeline(SHELF_MOTION.flashIn, t => {
                this._flash.opacity = Math.round(255 * fastOutSlowIn(t));
            }, () => {
                this._timeline(SHELF_MOTION.flashOut, t => {
                    this._flash.opacity = Math.round(255 * (1 - fastOutSlowIn(t)));
                }, () => { this._flash.destroy(); this._flash = null; });
                move();
            });
        });
    }

    _error(error) {
        if (this._live && !this._cancellable.is_cancelled())
            Main.notifyError('Screen capture', error.message);
    }

    _run(callback) {
        if (this._live && !this._busy && !this._dismissing) {
            this._busy = true;
            this._resetTimeout();
            Promise.resolve().then(() => this._live && !this._dismissing ? callback() : undefined).catch(error => this._error(error)).finally(() => {
                this._busy = false;
                this._resetTimeout();
            });
        }
    }

    async _launch(app) {
        if (!app)
            throw new Error('No application is installed for PNG images');
        await io(launchInfo(app), 'launch_uris_async', 'launch_uris_finish', [this.file.get_uri()],
            global.create_app_launch_context(0, -1), this._cancellable);
        if (this._live)
            this.dismiss();
    }

    _edit() {
        this._run(() => {
            const app = preferredEditor(id => GioUnix.DesktopAppInfo.new(id),
                () => Gio.AppInfo.get_default_for_type('image/png', false),
                () => Gio.AppInfo.get_all_for_type('image/png'));
            const offered = viewerOnly(app) && offerGradia(this._feature, this._area);
            if (app)
                return this._launch(app);
            if (!offered)
                showCaptureSnackbar(this._feature, 'No image editor installed', this._area);
        });
    }

    _share() {
        if (!this._live || !this._chooser.get_stage())
            return;
        if (this._chooser.visible) {
            this._closeShare();
            return;
        }
        this._endSwipe(0, true);
        this._chooser.destroy_all_children();
        const header = new St.BoxLayout({style_class: 'andromeda-capture-share-header'});
        header.add_child(new St.Label({text: 'Share screenshot', x_expand: true, y_align: Clutter.ActorAlign.CENTER}));
        header.add_child(action('window-close-symbolic', 'Close share chooser', () => this._closeShare(true), 'andromeda-capture-share-close'));
        this._chooser.add_child(header);
        const grid = inert(new St.Widget({layout_manager: new Clutter.GridLayout(), style_class: 'andromeda-capture-share-grid'}));
        const columns = Math.max(1, Math.min(4, Math.floor((this._area.width / scale() - 48) / 88)));
        const entries = [
            ...Gio.AppInfo.get_all_for_type('image/png').filter(app => app.should_show()).map(app => ({
                app, name: app.get_name(), image: new St.Icon({gicon: appIcon(app), icon_size: 40}),
                run: () => this._run(() => this._launch(app)),
            })),
            {name: 'Copy', image: icon('edit-copy-symbolic'), run: () => this._copy()},
            {name: 'Show in Files', image: icon('folder-open-symbolic'), run: () => this._files()},
        ];
        entries.forEach((entry, i) => {
            const box = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, style_class: 'andromeda-capture-share-target-content'});
            box.add_child(entry.image);
            const label = new St.Label({text: entry.name, x_align: Clutter.ActorAlign.CENTER});
            box.add_child(label);
            const target = new St.Button({style_class: 'andromeda-capture-share-target', child: box,
                accessible_name: entry.name, can_focus: true, reactive: true});
            watchAppIdentity(target, entry.app, ({name, icon}) => {
                label.text = target.accessible_name = name;
                entry.image.gicon = icon;
            }, {initial: true});
            target.connect('clicked', entry.run);
            grid.layout_manager.attach(target, i % columns, Math.floor(i / columns), 1, 1);
        });
        const scroll = new St.ScrollView({hscrollbar_policy: St.PolicyType.NEVER, vscrollbar_policy: St.PolicyType.AUTOMATIC});
        scroll.set_style(`max-height: ${Math.max(48, this._area.height / scale() - 100)}px;`);
        const gridBox = inert(new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL}));
        gridBox.add_child(grid);
        scroll.set_child(gridBox);
        this._chooser.add_child(scroll);
        this._chooser.show();
        this._dragSurface?.disarm();
        this._position();
        stableTree(this._chooser);
        grid.get_first_child()?.grab_key_focus();
        this._resetTimeout();
    }

    _closeShare(focus = false) {
        if (!this._live)
            return;
        this._chooser.hide();
        this._dragSurface?._queuePointer();
        if (focus)
            this._shareButton.grab_key_focus();
        this._resetTimeout();
    }

    _copy() {
        this._run(async () => {
            const [, bytes] = await io(this.file, 'load_contents_async', 'load_contents_finish', this._cancellable);
            if (this._live) {
                St.Clipboard.get_default().set_content(St.ClipboardType.CLIPBOARD, 'image/png', new GLib.Bytes(bytes));
                this._closeShare(true);
            }
        });
    }

    _files() {
        this._run(async () => {
            await io(Gio.DBus.session, 'call', 'call_finish', 'org.freedesktop.FileManager1',
                '/org/freedesktop/FileManager1', 'org.freedesktop.FileManager1', 'ShowItems',
                new GLib.Variant('(ass)', [[this.file.get_uri()], '']), null, Gio.DBusCallFlags.NONE, -1, this._cancellable);
            if (this._live)
                this.dismiss();
        });
    }

    _delete() {
        this._run(async () => {
            await io(this.file, 'trash_async', 'trash_finish', GLib.PRIORITY_DEFAULT, this._cancellable);
            if (this._live) {
                this._feature._showScreenshotUndo(this.file, this._area);
                this.dismiss();
            }
        });
    }

    _saveToNote() {
        this._run(async () => {
            const active = () => this._live && !this._dismissing && unlocked();
            let store, copy = null, savedId = null;
            try {
                if (!active())
                    return;
                store = desktopStore(undefined, {
                    lookupApp: id => Shell.AppSystem.get_default().lookup_app(id), lookupWidget: widgetDefinition,
                });
                await store.load();
                if (!active())
                    return;
                if (store.loadFailed)
                    throw new Error('Could not read the desktop layout');
                const directory = store.noteDirectory;
                try {
                    directory.make_directory_with_parents(this._cancellable);
                } catch (error) {
                    if (!error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.EXISTS))
                        throw error;
                }
                copy = directory.get_child(`${GLib.uuid_string_random()}.png`);
                try {
                    await io(this.file, 'copy_async', 'copy_finish', copy, Gio.FileCopyFlags.NONE,
                        GLib.PRIORITY_DEFAULT, this._cancellable, null);
                } catch (error) {
                    if (error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.EXISTS))
                        copy = null;
                    throw error;
                }
                if (active()) {
                    const {id} = store.createNote(false, {title: 'Screenshot', text: '', image: copy.get_basename()});
                    if (store.flush())
                        savedId = id;
                }
            } catch { /* Report the failure after cleaning up the copy. */ }
            if (savedId) {
                this._feature._showNoteUndo(store, savedId, this._area);
                this.dismiss();
                return;
            }
            if (copy) {
                const name = copy.get_basename();
                const note = store.notes.notes.find(entry => entry.image === name);
                if (note) {
                    try {
                        await store.deleteNote(note.id);
                    } catch (error) {
                        logError(error);
                    }
                }
                await io(copy, 'delete_async', 'delete_finish', GLib.PRIORITY_DEFAULT, null).catch(() => {});
            }
            if (active())
                showCaptureSnackbar(this._feature, "Couldn't save to a note", this._area, null, {trackFullscreen: true});
        });
    }

    dismiss(velocity = null) {
        if (!this._live || this._dismissing)
            return;
        this._dismissing = true;
        this.remove_all_transitions();
        // Read the last chrome allocation even when a move is waiting for layout.
        const box = animations() && !this._entering ? this.allocation : null;
        const offset = this.translation_x;
        const adjusted = box ? shelfAdjustedVelocity(velocity, ...this._shelfCentres()) : 0;
        const dir = Math.sign(adjusted);
        const {monitors, primaryIndex} = Main.layoutManager;
        const monitor = monitors[this._monitorIndex] ?? monitors[primaryIndex] ?? this._area;
        const distance = box ? shelfDismissalDistance(box, offset, monitor, dir) : 0;
        if (this._clearSwipe()?.started)
            this._dragSurface?._finishGesture();
        this._dragSurface?.disable();
        this._dragSurface = null;
        this._resetTimeout();
        this._setInteractive(false);
        this._chooser.hide();
        if (distance * dir <= 0) {
            this.opacity = 0;
            this.dispose();
            return;
        }
        // Keep the next layout at the captured box while the shelf moves.
        this.set_position(box.x1, box.y1);
        this.set_size(box.x2 - box.x1, box.y2 - box.y1);
        const s = scale(), start = offset / s, end = (offset + distance) / s;
        const clock = new AnimationClock(GLib.get_monotonic_time() / 1000);
        const tick = () => {
            const elapsedMs = clock.advance(GLib.get_monotonic_time() / 1000);
            const f = shelfDismissalFrame(start, end, adjusted, elapsedMs);
            this.translation_x = f.translation * s;
            this.opacity = Math.round(255 * f.alpha);
            if (!animations() || f.alpha === 0)
                this.dispose();
            else
                this._after(16, tick);
        };
        tick();
    }

    dispose() {
        if (!this._live)
            return;
        this._live = false;
        this._clearSwipe();
        this._dragSurface?.disable();
        this._dragSurface = null;
        this._cancellable.cancel();
        this._noteTooltip?.disable();
        for (const timeline of this._timelines) {
            timeline.disconnectObject(this);
            timeline.stop();
        }
        this._timelines.clear();
        if (this._entryPaint)
            global.stage.disconnect(this._entryPaint);
        this._entryPaint = 0;
        Clutter.Event.remove_filter(this._filter);
        for (const id of this._sources)
            GLib.source_remove(id);
        this._sources.clear();
        this._taskbar?.disconnectObject(this);
        this._taskbar = null;
        global.stage.disconnectObject(this);
        this._chooser.disconnectObject(this);
        // Clear focus and unmap while still on stage. Destroying focused chooser
        // children after removeChrome() can make St key navigation allocate it
        // without a stage. LayoutManager untracks chrome on destroy itself.
        const focus = global.stage.key_focus;
        if (focus && (this._chooser.contains(focus) || this.contains(focus)))
            global.stage.set_key_focus(null);
        this._chooser.hide();
        this.hide();
        this.remove_all_transitions();
        this._thumbnail.remove_all_transitions();
        global.focus_manager.remove_group(this._chooser);
        global.focus_manager.remove_group(this);
        stableTree(this);
        // Showing either actor can queue a shallow relayout before the first
        // frame. Flush the stage's queue while both actors are still attached.
        this.queue_relayout();
        this.get_allocation_box();
        this._flash?.destroy();
        this._flying?.destroy();
        this._chooser.destroy();
        if (this._feature._shelf === this)
            this._feature._shelf = null;
        this.destroy();
    }
});

async function restoreScreenshot(file, cancellable) {
    const trash = Gio.File.new_for_uri('trash:///');
    const enumerator = await io(trash, 'enumerate_children_async', 'enumerate_children_finish',
        'standard::name,trash::orig-path,trash::deletion-date', Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, cancellable);
    const entries = [];
    try {
        let batch;
        while ((batch = await io(enumerator, 'next_files_async', 'next_files_finish', 50, GLib.PRIORITY_DEFAULT, cancellable)).length)
            entries.push(...batch);
    } finally {
        await io(enumerator, 'close_async', 'close_finish', GLib.PRIORITY_DEFAULT, null);
    }
    const matches = entries.filter(info => info.get_attribute_byte_string('trash::orig-path') === file.get_path())
        .sort((a, b) => (b.get_attribute_string('trash::deletion-date') ?? '').localeCompare(a.get_attribute_string('trash::deletion-date') ?? ''));
    if (!matches.length)
        throw new Error('Screenshot is no longer in Trash');
    await io(trash.get_child(matches[0].get_name()), 'move_async', 'move_finish', file,
        Gio.FileCopyFlags.NOFOLLOW_SYMLINKS, GLib.PRIORITY_DEFAULT, cancellable, null);
}

export function showCaptureSnackbar(feature, text, area, action = null, options = {}) {
    feature._snackbar?.destroy();
    const snackbar = new DesktopSnackbar(text, action, null, options);
    feature._snackbar = snackbar;
    snackbar.connect('destroy', () => { if (feature._snackbar === snackbar) feature._snackbar = null; });
    snackbar.open(area, scale());
}

// Shown once ever, only where a software store can open the page and never over a fullscreen window.
export function offerGradia(feature, area) {
    const monitor = Main.layoutManager.findMonitorForPoint(area.x + area.width / 2, area.y + area.height / 2);
    if (!monitor || monitor.inFullscreen || feature._settings.get_boolean(GRADIA_OFFERED) ||
        !Gio.AppInfo.get_default_for_uri_scheme('appstream'))
        return false;
    feature._settings.set_boolean(GRADIA_OFFERED, true);
    showCaptureSnackbar(feature, 'Install Gradia to draw on screenshots', area, () => {
        io(Gio.AppInfo, 'launch_default_for_uri_async', 'launch_default_for_uri_finish', GRADIA_STORE_URI,
            global.create_app_launch_context(0, -1), feature._resultCancellable).catch(error => {
            if (feature._enabled)
                Main.notifyError('Could not open the store page', error.message);
        });
    }, {actionLabel: 'Open store', trackFullscreen: true, wrap: true});
    return true;
}

export function showScreenshotUndo(feature, file, area) {
    showCaptureSnackbar(feature, 'Screenshot deleted', area, () => {
        restoreScreenshot(file, feature._resultCancellable).catch(error => {
            if (feature._enabled)
                Main.notifyError('Could not restore screenshot', error.message);
        });
    });
}
