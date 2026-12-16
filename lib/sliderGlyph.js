import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import St from './st.js';

import {adjustAnimationTime} from 'resource:///org/gnome/shell/misc/animationUtils.js';

import {stable} from './a11y.js';
import {motionTime} from './motion.js';
import {HeadphoneMotion, KeyboardMotion, MicMotion, SunMotion, VolumeMotion,
    isHeadphoneIcon, microphoneState, volumeState} from './sliderIconMotion.js';

export const SliderGlyphLayout = GObject.registerClass({GTypeName: 'AndromedaSliderGlyphLayout'},
class SliderGlyphLayout extends Clutter.BinLayout {
    _init(iconSize) {
        super._init();
        this._overflow = Math.ceil(iconSize / 4);
    }

    vfunc_allocate(container, box) {
        const [icon, area] = container.get_children();
        icon.allocate(box);
        // Give the flex room to paint without increasing the glyph's preferred size.
        const overflow = this._overflow * St.ThemeContext.get_for_stage(global.stage).scale_factor;
        area.allocate(new Clutter.ActorBox({
            x1: box.x1 - overflow, y1: box.y1 - overflow,
            x2: box.x2 + overflow, y2: box.y2 + overflow,
        }));
    }
});

export const SliderGlyph = GObject.registerClass({GTypeName: 'AndromedaSliderGlyph'},
class SliderGlyph extends St.Widget {
    _init({kind, icon_size, ...params}) {
        super._init({layout_manager: new SliderGlyphLayout(icon_size), ...params});
        stable(this);
        this._iconSize = icon_size;
        this._kind = kind;
        this._target = null;
        this._heldMotion = null;
        this._headphoneName = null;
        this._level = 0;
        this._muted = false;
        this._motion = kind === 'brightness' ? new SunMotion()
            : kind === 'keyboard' ? new KeyboardMotion()
            : kind === 'microphone' ? new MicMotion()
            : new VolumeMotion();
        this._icon = stable(new St.Icon({icon_size, opacity: 0,
            x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER}));
        // Keep the same natural size even when the fallback icon has no texture.
        this._area = new St.DrawingArea({reactive: false, x_expand: true, y_expand: true,
            style: `width: ${icon_size}px; height: ${icon_size}px;`});
        this.add_child(this._icon);
        this.add_child(this._area);

        const repaint = () => this._area.queue_repaint();
        this._area.connectObject('repaint', () => this._paint(), 'style-changed', repaint,
            'notify::text-direction', repaint, this);
        this._settings = St.Settings.get();
        const settle = () => {
            if (this._timeline && !this._canAnimate())
                this._snap();
        };
        this._settings.connectObject('notify::enable-animations', settle, 'notify::reduced-motion', settle, this);
        this.connect('notify::mapped', settle);
        this.connect('destroy', () => {
            this._stop();
            this._settings.disconnectObject(this);
        });
    }

    setLevel(level, muted = this._muted) {
        level = Math.min(1, Math.max(0, level));
        if (this._kind === 'brightness' || this._kind === 'keyboard') {
            this._setTarget(level);
        } else if (level !== this._level || muted !== this._muted) {
            this._level = level;
            this._muted = muted;
            if (this._headphoneName && this._target !== null)
                this._setTarget({level, muted});
        }
    }

    setMuted(muted) {
        this.setLevel(this._level, !!muted);
    }

    get icon_name() {
        return this._iconName;
    }

    get target() {
        return this._target;
    }

    hold(from) {
        this.freeze();
        this._heldMotion = this._motion;
        this._heldMotion.snap(from);
        this._area.queue_repaint();
    }

    release() {
        const held = this._heldMotion;
        this._heldMotion = null;
        if (held === this._motion && this._target !== null && this._canAnimate())
            this._moveToTarget();
        else
            this.settle();
    }

    freeze() {
        this._stop();
    }

    settle() {
        this._heldMotion = null;
        if (this._target !== null)
            this._snap();
    }

    setIconName(name) {
        if (this._showIcon(name))
            this._icon.icon_name = name;
    }

    setGicon(gicon) {
        const names = gicon instanceof Gio.ThemedIcon ? gicon.get_names() : [];
        const name = this._kind === 'microphone'
            ? names.find(n => microphoneState(n) >= 0) ?? names[0]
            : names[0];
        if (this._showIcon(name ?? null))
            this._icon.gicon = gicon;
    }

    _showIcon(name) {
        this._iconName = name;
        const headphone = this._kind === 'volume' && isHeadphoneIcon(name) ? name : null;
        const state = this._kind === 'microphone' ? microphoneState(name) : volumeState(name);
        if (headphone || state >= 0) {
            if (headphone !== this._headphoneName) {
                this._headphoneName = headphone;
                this._motion = headphone ? new HeadphoneMotion(headphone) : new VolumeMotion();
                this._target = null;
            }
            if (this._target === null) {
                this._icon.opacity = 0;
                this._icon.gicon = null;
            }
            if (!headphone)
                this._setTarget(state);
            else if (this._target === null)
                this._setTarget({level: this._level, muted: this._muted});
            return false;
        }

        if (this._target !== null) {
            this._target = null;
            this._stop();
            this._area.queue_repaint();
        }
        this._icon.opacity = 255;
        return true;
    }

    _canAnimate() {
        return this.mapped && this._settings.reducedMotion !== St.ReducedMotion.REDUCE &&
            adjustAnimationTime(1000) > 0;
    }

    _setTarget(target) {
        if (target === this._target)
            return;
        const hadTarget = this._target !== null;
        this._target = target;
        if (this._heldMotion)
            return;
        if (!hadTarget || !this._canAnimate()) {
            this._snap();
            return;
        }

        this._moveToTarget();
    }

    _moveToTarget() {
        this._motion.setTarget(this._target, ms => adjustAnimationTime(motionTime(ms)));
        if (!this._motion.advance(0)) {
            this._stop();
            this._area.queue_repaint();
            return;
        }
        if (this._timeline)
            return;
        const timeline = this._timeline = new Clutter.Timeline({actor: this._area, duration: 1000, repeat_count: -1});
        timeline.connectObject('new-frame', () => {
            const moving = this._motion.advance(timeline.get_delta());
            this._area.queue_repaint();
            if (!moving)
                this._stop();
        }, this);
        timeline.start();
    }

    _snap() {
        this._stop();
        this._motion.snap(this._target);
        this._area.queue_repaint();
    }

    _stop() {
        if (!this._timeline)
            return;
        this._timeline.disconnectObject(this);
        this._timeline.stop();
        this._timeline = null;
    }

    _paint() {
        const cr = this._area.get_context();
        try {
            if (this._target === null)
                return;
            const [width, height] = this._area.get_surface_size();
            const size = this._iconSize * St.ThemeContext.get_for_stage(global.stage).scale_factor;
            const {red, green, blue, alpha} = this.get_theme_node().get_foreground_color();
            const rtl = this._area.get_text_direction() === Clutter.TextDirection.RTL;
            cr.translate(Math.round((width - size) / 2), Math.round((height - size) / 2));
            cr.setSourceRGBA(red / 255, green / 255, blue / 255, alpha / 255);
            (this._heldMotion || this._motion).draw(cr, {size, rtl});
        } finally {
            cr.$dispose();
        }
    }
});
