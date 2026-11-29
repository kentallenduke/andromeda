import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {setTimelineBezier} from '../lib/easing.js';
import {easeActor, motionTime, STANDARD_ACCELERATE, STANDARD_DECELERATE} from '../lib/motion.js';
import {addSoftShadow} from '../lib/softShadow.js';

// The undo notification times out after six seconds.
const TIMEOUT = 6000;

export const DesktopSnackbar = GObject.registerClass(
class DesktopSnackbar extends St.BoxLayout {
    _init(text, action, onDismiss) {
        super._init({style_class: 'andromeda-desktop-snackbar', reactive: true,
            opacity: 0});
        this.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._action = action;
        this._onDismiss = onDismiss;
        this._timer = 0;
        this._filter = null;
        this._closed = false;
        this.add_child(new St.Label({text, style_class: 'andromeda-desktop-snackbar-label',
            y_align: Clutter.ActorAlign.CENTER, x_expand: true}));
        if (action) {
            this._button = new St.Button({label: 'Undo', can_focus: true,
                style_class: 'andromeda-desktop-snackbar-action', y_align: Clutter.ActorAlign.CENTER});
            this._button.connectObject('clicked', () => {
                if (this._closed)
                    return;
                const callback = this._action;
                // Capture the request before dismissal commits it. Never grab window focus.
                callback?.();
                this.dismiss();
            }, this);
            this.add_child(this._button);
        }
        this.connect('destroy', () => {
            this._closed = this._destroyed = true;
            this._stopWatching();
            this._commit();
            global.focus_manager.remove_group(this);
        });
    }

    open(area, scale) {
        Main.layoutManager.uiGroup.add_child(this);
        global.focus_manager.add_group(this);
        // Compose widthIn bounds the surface after its outer 8 dp window inset.
        // Here the surface lives directly in uiGroup; center it within the monitor margins.
        const maxWidth = Math.max(0, Math.min(504 * scale, area.width - 12 * scale));
        const minWidth = Math.max(0, Math.min(504 * scale, area.width - 144 * scale));
        const width = Math.min(maxWidth, Math.max(minWidth, this._naturalWidth()));
        const height = 48 * scale;
        const x = area.x + (area.width - width) / 2;
        const y = area.y + area.height - (30 * scale) - height;
        this.set_position(x, y);
        this.set_size(width, height);
        // Pivot/scale updates can force allocation. Set them only on stage.
        this.set_pivot_point(0.5, 1);
        this.set_scale(0.9, 0.9);
        // Compose: height/2 radius, 3 dp elevation.
        addSoftShadow(this, {radius: 24, layers: [{x: 0, y: 3, blur: 6, alpha: 0.25}]});
        // A null-stage filter also sees presses over Wayland clients. Never consume them
        // (nor a child St.Button's ClickGesture), and never read/force allocation here.
        this._filter = Clutter.Event.add_filter(null, event => {
            if (event.type() === Clutter.EventType.BUTTON_PRESS || event.type() === Clutter.EventType.TOUCH_BEGIN) {
                const [px, py] = event.get_coords();
                if (px < x || px >= x + width || py < y || py >= y + height)
                    this.dismiss();
            }
            return Clutter.EVENT_PROPAGATE;
        });
        this._animate(true);
        this._timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, TIMEOUT, () => {
            this._timer = 0;
            this.dismiss();
            return GLib.SOURCE_REMOVE;
        });
    }

    // The bar's natural width, read from its children. Reading the bar's own size request
    // and then fixing its size makes it a relayout root queued on the stage, which then
    // allocates it next frame even if it was destroyed meanwhile (Clutter "Spurious
    // clutter_actor_allocate"), as when a second removal replaces this snackbar at once.
    _naturalWidth() {
        const children = this.get_children().filter(child => child.visible);
        const spacing = this.layout_manager?.spacing ?? 0;
        const natural = children.reduce((sum, child) => sum + child.get_preferred_width(-1)[1], 0) +
            spacing * Math.max(0, children.length - 1);
        return this.get_theme_node().adjust_preferred_width(natural, natural)[1];
    }

    _animate(entering) {
        const base = St.Settings.get().enable_animations ? (entering ? 200 : 100) : 0;
        // Spec 33 keeps the source fade duration and uses an M3 curve.
        easeActor(this, {opacity: entering ? 255 : 0, duration: base},
            entering ? STANDARD_DECELERATE : STANDARD_ACCELERATE);
        this.ease({scale_x: entering ? 1 : 0.9, scale_y: entering ? 1 : 0.9,
            duration: motionTime(base), mode: Clutter.AnimationMode.LINEAR,
            onComplete: () => { if (!entering) this.destroy(); }});
        if (this._destroyed)
            return;
        // Scale uses the Material fast-out, slow-in curve (0.4, 0, 0.2, 1).
        for (const property of ['scale-x', 'scale-y']) {
            const transition = this.get_transition(property);
            if (transition)
                setTimelineBezier(transition, 0.4, 0, 0.2, 1);
        }
    }

    _stopWatching() {
        if (this._timer)
            GLib.source_remove(this._timer);
        this._timer = 0;
        if (this._filter !== null)
            Clutter.Event.remove_filter(this._filter);
        this._filter = null;
    }

    _commit() {
        const callback = this._onDismiss;
        this._onDismiss = this._action = null;
        callback?.();
    }

    dismiss() {
        if (this._closed)
            return;
        this._closed = true;
        this._stopWatching();
        this._commit();
        this.reactive = false;
        if (this._button)
            this._button.reactive = this._button.can_focus = false;
        this._animate(false);
    }
});
