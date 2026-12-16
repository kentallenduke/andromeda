import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

import {adjustAnimationTime} from 'resource:///org/gnome/shell/misc/animationUtils.js';
import {stable} from './a11y.js';
import {motionTime} from './motion.js';
import {motionTimeline, stopMotionTimeline} from './motionTimeline.js';
import {ICON_POP, ICON_SHAKE, osdIconMotion, paintOsdIcon} from './osdIconMotion.js';
import {SliderGlyphLayout} from './sliderGlyph.js';

export function osdMotionTime(ms) {
    const settings = St.Settings.get();
    return settings.enable_animations && settings.reducedMotion !== St.ReducedMotion.REDUCE
        ? Math.round(adjustAnimationTime(motionTime(ms))) : 0;
}

export const OsdGlyph = GObject.registerClass({GTypeName: 'AndromedaOsdGlyph'},
class OsdGlyph extends St.Widget {
    _init({icon_size = 20, stockIcon = null, ...params} = {}) {
        super._init({layout_manager: new SliderGlyphLayout(icon_size), ...params});
        stable(this);
        this._iconSize = icon_size;
        this._gicon = null;
        this._motion = null;
        this._elapsed = 0;
        this._duration = 0;
        this._leadId = 0;
        this._timeline = null;
        this._stock = !!stockIcon;
        this._textures = new Map();
        this._icon = stockIcon || new St.Icon({icon_size});
        if (!stockIcon)
            this._icon.set_pivot_point(0.5, 0.5);
        this._area = new St.DrawingArea({x_expand: true, y_expand: true,
            style: stockIcon ? null : `width: ${icon_size}px; height: ${icon_size}px;`});
        this.add_child(this._icon);
        this.add_child(this._area);

        this._area.connectObject('repaint', () => this._paint(),
            'style-changed', () => this._area.queue_repaint(), this);
        if (stockIcon) {
            stockIcon.connectObject('child-added', (_icon, child) => {
                if (this._leadId || this._timeline)
                    this._hideTexture(child);
            }, 'style-changed', () => this._area.queue_repaint(), this);
        }
        const settings = St.Settings.get();
        const settle = () => {
            if (!osdMotionTime(1000))
                this.settle();
        };
        settings.connectObject('notify::enable-animations', settle, 'notify::reduced-motion', settle, this);
        this.connect('destroy', () => {
            settings.disconnectObject(this);
            this.freeze();
        });
    }

    get gicon() {
        return this._gicon;
    }

    setGicon(gicon, {motion, play = true, lead = 0} = {}) {
        const name = gicon instanceof Gio.ThemedIcon ? gicon.get_names()[0] : null;
        motion ||= osdIconMotion(name) || ICON_POP;
        const previous = this._motion;
        const same = (gicon === this._gicon || this._gicon?.equal(gicon)) &&
            (motion === previous || (motion.definition && motion.definition === previous?.definition &&
                motion.to === previous.to));
        if (same && play && !lead &&
            (!(motion.event || motion === ICON_SHAKE) || this._leadId || this._timeline))
            return;

        this.freeze();
        this._gicon = gicon;
        this._motion = motion;
        const {definition, from, to} = motion;
        this._duration = definition ? definition.duration(to, from) : motion.duration;
        if (!this._stock)
            this._icon.gicon = definition ? null : gicon;

        if (!play || !osdMotionTime(this._duration)) {
            this.settle();
            return;
        }
        if (this._stock) {
            this._area.opacity = 255;
            this._icon.get_children().forEach(child => this._hideTexture(child));
        }
        this._setFrame(0);
        const delay = osdMotionTime(lead);
        if (delay) {
            this._leadId = GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, delay, () => {
                this._leadId = 0;
                this._play();
            });
        } else {
            this._play();
        }
    }

    _play() {
        if (!osdMotionTime(this._duration)) {
            this.settle();
            return;
        }
        this._timeline = motionTimeline(this._area, {duration: this._duration, to: this._duration,
            update: elapsed => this._setFrame(elapsed), complete: () => this.settle()}, this);
        this._timeline.start();
    }

    _hideTexture(child) {
        if (this._textures.has(child))
            return;
        this._textures.set(child, child.opacity);
        child.connectObject('destroy', () => this._textures.delete(child),
            // St raises a texture's opacity once it has loaded, also while the motion covers it.
            'notify::opacity', () => {
                if (child.opacity) {
                    this._textures.set(child, child.opacity);
                    child.opacity = 0;
                }
            }, this);
        child.opacity = 0;
    }

    freeze() {
        if (this._leadId)
            GLib.Source.remove(this._leadId);
        this._leadId = 0;
        stopMotionTimeline(this._timeline, this);
        this._timeline = null;
    }

    settle() {
        this.freeze();
        if (this._stock) {
            this._area.opacity = 0;
            for (const [child, opacity] of this._textures) {
                child.disconnectObject(this);
                child.opacity = opacity;
            }
            this._textures.clear();
        } else if (this._motion) {
            this._setFrame(this._duration);
        }
    }

    _setFrame(elapsed) {
        this._elapsed = elapsed;
        if (this._motion.definition) {
            if (!this._stock)
                this._icon.opacity = 0;
            this._area.queue_repaint();
        } else {
            const {x, scale, opacity} = this._motion.at(elapsed);
            const sf = St.ThemeContext.get_for_stage(global.stage).scale_factor;
            this._icon.translation_x = x * this._iconSize * sf / 16;
            this._icon.scale_x = this._icon.scale_y = scale;
            this._icon.opacity = Math.round(opacity * 255);
            this._area.queue_repaint();
        }
    }

    _paint() {
        const cr = this._area.get_context();
        try {
            if (!this._motion?.definition || (this._stock && !this._area.opacity))
                return;
            const sf = St.ThemeContext.get_for_stage(global.stage).scale_factor;
            const node = (this._stock ? this._icon : this).get_theme_node();
            const size = this._stock ? (node.get_length('icon-size') || this._iconSize * sf) : this._iconSize * sf;
            const [width, height] = this._area.get_surface_size();
            const {red, green, blue, alpha} = node.get_foreground_color();
            cr.translate(Math.round((width - size) / 2), Math.round((height - size) / 2));
            cr.scale(size / 16, size / 16);
            cr.setSourceRGBA(red / 255, green / 255, blue / 255, alpha / 255);
            paintOsdIcon(cr, this._motion, this._elapsed);
        } finally {
            cr.$dispose();
        }
    }
});
