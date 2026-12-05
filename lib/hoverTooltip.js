import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {stable} from './a11y.js';

const HOVER_MS = 500;
const WARM_US = 300 * GLib.TIME_SPAN_MILLISECOND;
const FADE_MS = 100;
const MAX_WIDTH = 300;

export function tooltipPosition(anchor, size, area, scale) {
    const gap = 8 * scale;
    const left = Math.ceil(area.x + gap);
    const right = Math.floor(area.x + area.width - gap - size.width);
    return {
        x: Math.max(left, Math.min(right, Math.round(anchor.x + (anchor.width - size.width) / 2))),
        y: Math.round(anchor.y + anchor.height + gap),
    };
}

export class HoverTooltip {
    constructor({allow = () => true, warm = true} = {}) {
        this._allow = allow;
        this._warm = warm;
        this._targets = new Map();
        this._sourceId = 0;
        this._target = null;
        this._placement = null;
        this._lastHidden = -Infinity;
    }

    enable() {
        this._theme = St.ThemeContext.get_for_stage(global.stage);
        this._container = stable(new St.Widget({
            name: 'andromeda-hover-tooltip',
            layout_manager: new Clutter.BinLayout(),
            offscreen_redirect: Clutter.OffscreenRedirect.AUTOMATIC_FOR_OPACITY,
            visible: false,
            reactive: false,
            can_focus: false,
        }));
        this._label = new St.Label({
            style_class: 'andromeda-tray-tooltip',
            accessible_role: Atk.Role.TOOL_TIP,
            x_expand: true,
            y_expand: true,
        });
        this._label.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
        // A hidden text measures at the resource scale it last painted with.
        // Clutter corrects that in the first layout after show() and lays the
        // text out again before the paint; the box follows the new measure.
        // AFTER: the text's own handler drops its stale layouts first.
        this._label.clutter_text.connectObject('resource-scale-changed',
            () => this._remeasure(), GObject.ConnectFlags.AFTER, this);
        this._container.add_child(this._label);
        Main.layoutManager.addTopChrome(this._container);

        const hide = () => {
            this.hide();
            this._lastHidden = -Infinity;
        };
        // The theme context also emits changed when font resolution changes.
        this._theme.connectObject('changed', hide, 'notify::scale-factor', hide, this);
        Main.layoutManager.connectObject('monitors-changed', hide, this);
        global.display.connectObject('in-fullscreen-changed', hide, this);
        Main.sessionMode.connectObject('updated', hide, this);
        Main.overview.connectObject('showing', hide, 'hiding', hide, this);
    }

    add(actor, text, {wrap = false} = {}) {
        if (!this._container)
            return;
        const existing = this._targets.get(actor);
        if (existing) {
            existing.text = text;
            existing.wrap = wrap;
            return;
        }
        const target = {actor, text, wrap, pressed: false};
        this._targets.set(actor, target);
        const hide = () => {
            if (this._target === target)
                this.hide();
        };
        actor.connectObject(
            'notify::hover', () => {
                if (actor.hover)
                    this._enter(target);
                else
                    hide();
            },
            'key-focus-in', hide,
            'captured-event', (_actor, event) => {
                switch (event.type()) {
                case Clutter.EventType.BUTTON_PRESS:
                case Clutter.EventType.TOUCH_BEGIN:
                    target.pressed = actor.hover;
                    hide();
                    break;
                case Clutter.EventType.SCROLL:
                case Clutter.EventType.KEY_PRESS:
                    hide();
                    break;
                case Clutter.EventType.ENTER:
                case Clutter.EventType.LEAVE: {
                    // A menu grab can change hover while the pointer stays
                    // on the same button. Wait for a real crossing.
                    if (target.pressed && !(event.get_flags() & Clutter.EventFlags.FLAG_GRAB_NOTIFY)) {
                        const related = event.get_related();
                        if (!related || !actor.contains(related))
                            target.pressed = false;
                    }
                    break;
                }
                }
                return Clutter.EVENT_PROPAGATE;
            },
            'notify::pseudo-class', () => {
                if (this._isActive(actor))
                    hide();
            },
            'notify::mapped', () => {
                if (!actor.mapped) {
                    target.pressed = false;
                    hide();
                }
            },
            'notify::reactive', () => {
                if (!actor.reactive)
                    hide();
            },
            'destroy', () => this.remove(actor), this);
        if (actor.hover)
            this._enter(target);
    }

    remove(actor) {
        const target = this._targets.get(actor);
        if (!target)
            return;
        if (this._target === target)
            this.hide();
        this._targets.delete(actor);
        actor.disconnectObject(this);
    }

    _isActive(actor) {
        return actor.has_style_pseudo_class('active') || actor.has_style_pseudo_class('checked');
    }

    _canShow({actor, pressed}) {
        return actor.mapped && actor.reactive && actor.hover && !pressed &&
            !this._isActive(actor) && this._allow(actor);
    }

    _enter(target) {
        this.hide();
        if (!this._canShow(target))
            return;
        this._target = target;
        const show = () => {
            this._sourceId = 0;
            this._show(target);
            return GLib.SOURCE_REMOVE;
        };
        this._sourceId = this._warm && GLib.get_monotonic_time() - this._lastHidden < WARM_US
            ? GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, show)
            : GLib.timeout_add(GLib.PRIORITY_DEFAULT, HOVER_MS, show);
    }

    _show(target) {
        if (!this._canShow(target))
            return;
        const {actor, text} = target;
        const title = typeof text === 'function' ? text() : text;
        if (!title)
            return;
        const extents = actor.get_transformed_extents();
        const anchor = {x: extents.get_x(), y: extents.get_y(),
            width: extents.get_width(), height: extents.get_height()};
        if (!Object.values(anchor).every(Number.isFinite) || anchor.width <= 0 || anchor.height <= 0)
            return;
        const layout = Main.layoutManager;
        const monitor = layout.findMonitorForPoint(anchor.x + anchor.width / 2, anchor.y + anchor.height / 2);
        if (!monitor || monitor.inFullscreen)
            return;
        const area = layout.getWorkAreaForMonitor(monitor.index);
        const scale = this._theme.scale_factor;
        const labelText = this._label.clutter_text;
        labelText.ellipsize = target.wrap ? Pango.EllipsizeMode.NONE : Pango.EllipsizeMode.END;
        labelText.line_wrap = target.wrap;
        // A hidden label can still have the font from the last time it mapped.
        this._label.ensure_style();
        this._label.text = title;
        this._placement = {anchor, area, scale};
        const box = this._measure();
        if (!box) {
            this._placement = null;
            return;
        }
        const settings = St.Settings.get();
        const animate = settings.enable_animations && settings.reducedMotion !== St.ReducedMotion.REDUCE;
        const container = this._container;
        container.opacity = animate ? 0 : 255;
        container.show();
        container.set_position(box.x, box.y);
        container.set_size(box.width, box.height);
        if (animate) {
            // Shell's ease() takes an unredirect hold. This fade only needs
            // Clutter's opacity transition.
            container.save_easing_state();
            container.set_easing_duration(FADE_MS);
            container.set_easing_mode(Clutter.AnimationMode.EASE_OUT_QUAD);
            container.opacity = 255;
            container.restore_easing_state();
        }
    }

    _measure() {
        const {anchor, area, scale} = this._placement;
        // Only the inner label can be measured outside layout. The uiGroup
        // would queue another shallow relayout for a measured chrome actor.
        const [, naturalWidth] = this._label.get_preferred_width(-1);
        const width = Math.min(Math.ceil(naturalWidth), MAX_WIDTH * scale, Math.floor(area.width - 16 * scale));
        if (width <= 0)
            return null;
        // St.Label subtracts its padding when measuring text at this outer width.
        const [, naturalHeight] = this._label.get_preferred_height(width);
        const height = Math.ceil(naturalHeight);
        return {...tooltipPosition(anchor, {width, height}, area, scale), width, height};
    }

    _remeasure() {
        if (!this._placement || !this._container?.visible)
            return;
        const box = this._measure();
        if (!box)
            return;
        this._container.set_position(box.x, box.y);
        this._container.set_size(box.width, box.height);
    }

    hide() {
        if (this._sourceId)
            GLib.source_remove(this._sourceId);
        this._sourceId = 0;
        this._target = null;
        this._placement = null;
        if (this._container?.visible) {
            this._container.remove_transition('opacity');
            this._container.hide();
            this._lastHidden = GLib.get_monotonic_time();
        }
    }

    disable() {
        if (!this._container)
            return;
        this.hide();
        for (const actor of this._targets.keys())
            this.remove(actor);
        for (const emitter of [this._theme, Main.layoutManager, global.display, Main.sessionMode, Main.overview])
            emitter.disconnectObject(this);
        this._label.clutter_text.disconnectObject(this);
        this._container.destroy();
        this._container = this._label = this._theme = null;
        this._lastHidden = -Infinity;
    }
}
