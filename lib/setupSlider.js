import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

import {roundedRect, setupColors} from './setupIllustration.js';

export const SetupSlider = GObject.registerClass({
    Properties: {
        'level': GObject.ParamSpec.int('level', 'level', 'Cursor wiggling sensitivity',
            GObject.ParamFlags.READWRITE, 0, 3, 2),
    },
}, class SetupSlider extends St.DrawingArea {
    _init(level) {
        super._init({style_class: 'andromeda-magic-setup-slider', reactive: true, can_focus: true,
            x_expand: true, accessible_name: 'Cursor wiggling sensitivity', accessible_role: Atk.Role.SLIDER});
        this._level = level;
        // Like BarLevel, install the accessible that implements Atk.Value.
        this._accessible = St.GenericAccessible.new_for_actor(this);
        this.set_accessible(this._accessible);
        this.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._accessible.connectObject('get-current-value', () => this.level,
            'get-minimum-value', () => 0, 'get-maximum-value', () => 3,
            'get-minimum-increment', () => 1, 'set-current-value', (_actor, value) => {
                this.level = value;
            }, this);
        this.connect('style-changed', () => this._queueColors());
        this.connect('repaint', () => this._paint());
        this.connect('button-press-event', (_actor, event) => {
            if (event.get_button() !== Clutter.BUTTON_PRIMARY)
                return Clutter.EVENT_PROPAGATE;
            this.grab_key_focus();
            this._grab = global.stage.grab(this);
            this._move(event);
            return Clutter.EVENT_STOP;
        });
        this.connect('motion-event', (_actor, event) => {
            if (!this._grab)
                return Clutter.EVENT_PROPAGATE;
            this._move(event);
            return Clutter.EVENT_STOP;
        });
        this.connect('button-release-event', (_actor, event) => {
            if (!this._grab || event.get_button() !== Clutter.BUTTON_PRIMARY)
                return Clutter.EVENT_PROPAGATE;
            this._move(event);
            this._grab.dismiss();
            this._grab = null;
            return Clutter.EVENT_STOP;
        });
        this.connect('scroll-event', (_actor, event) => {
            // Mutter sends both smooth and discrete events for a wheel notch.
            if (event.is_pointer_emulated())
                return Clutter.EVENT_STOP;
            const direction = event.get_scroll_direction();
            let delta = [Clutter.ScrollDirection.UP, Clutter.ScrollDirection.RIGHT].includes(direction) ? 1 : -1;
            if (direction === Clutter.ScrollDirection.SMOOTH) {
                const [dx, dy] = event.get_scroll_delta();
                this._scroll = (this._scroll ?? 0) + (dx || -dy);
                if (Math.abs(this._scroll) < 1)
                    return Clutter.EVENT_STOP;
                delta = Math.sign(this._scroll);
                this._scroll = 0;
            }
            this.level += delta;
            return Clutter.EVENT_STOP;
        });
        this.connect('key-press-event', (_actor, event) => {
            const key = event.get_key_symbol();
            if ([Clutter.KEY_Left, Clutter.KEY_Down, Clutter.KEY_Right, Clutter.KEY_Up].includes(key)) {
                this.level += [Clutter.KEY_Left, Clutter.KEY_Down].includes(key) ? -1 : 1;
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });
        this.connect('destroy', () => {
            this._destroyed = true;
            this._grab?.dismiss();
            this._grab = null;
            if (this._styleIdle)
                GLib.source_remove(this._styleIdle);
            this._styleIdle = 0;
        });
        this._queueColors();
    }

    get level() {
        return this._level ?? 2;
    }

    set level(value) {
        if (!Number.isFinite(value))
            return;
        const level = Math.max(0, Math.min(3, Math.round(value)));
        if (level === this._level)
            return;
        this._level = level;
        this.notify('level');
        this._accessible?.notify('accessible-value');
        this.queue_repaint();
    }

    _move(event) {
        const [x, y] = event.get_coords();
        const [ok, localX] = this.transform_stage_point(x, y);
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        if (ok && this.width > 4 * scale)
            this.level = (localX - 2 * scale) / (this.width - 4 * scale) * 3;
    }

    _queueColors() {
        if (this._destroyed || this._styleIdle)
            return;
        this._styleIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._styleIdle = 0;
            this._colors = setupColors(this);
            this.queue_repaint();
            return GLib.SOURCE_REMOVE;
        });
    }

    _paint() {
        const cr = this.get_context();
        try {
            if (!this._colors)
                return;
            const [width, height] = this.get_surface_size();
            const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
            cr.scale(scale, scale);
            const w = width / scale, h = height / scale, c = this._colors;
            const thumb = 2 + (w - 4) * this.level / 3;
            const paint = (x, y, rw, rh, radii, rgb) => {
                if (rw <= 0)
                    return;
                roundedRect(cr, x, y, rw, rh, radii);
                cr.setSourceRGB(...rgb);
                cr.fill();
            };
            paint(0, (h - 16) / 2, thumb - 8, 16, [8, 2, 2, 8], c.primary);
            paint(thumb + 8, (h - 16) / 2, w - thumb - 8, 16, [2, 8, 8, 2], c.secondaryContainer);
            for (let stop = 0; stop <= 3; stop++) {
                if (stop === this.level)
                    continue;
                cr.arc(2 + (w - 4) * stop / 3, h / 2, 2, 0, Math.PI * 2);
                cr.setSourceRGB(...(stop < this.level ? c.onPrimary : c.onSecondaryContainer));
                cr.fill();
            }
            paint(thumb - 2, (h - 44) / 2, 4, 44, 2, c.primary);
        } finally {
            cr.$dispose();
        }
    }
});
