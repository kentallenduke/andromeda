import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {isDisposed} from './a11y.js';
import {marqueeMotion} from './labelMarqueeMath.js';
import {RevealBounds} from './roundedClip.js';
import {animationsEnabled} from './titlePan.js';

let fadeSnippet = null;
const LabelFadeEffect = GObject.registerClass(
class LabelFadeEffect extends Clutter.ShaderEffect {
    setGeometry(width, height, rtl, fadeWidth) {
        // OffscreenEffect pads even a bounded paint volume; keep the fade in slot pixels.
        const size = [width, height].map(value => Math.round(value) + 3);
        const offset = [width, height].map((value, i) => Math.ceil(value + 0.75) - size[i]);
        this.set_uniform_float('slotWidth', 1, [width]);
        this.set_uniform_float('fadeSize', 2, size);
        this.set_uniform_float('fadeOffset', 2, offset);
        this.set_uniform_float('fadeWidth', 1, [fadeWidth]);
        this.set_uniform_float('rtl', 1, [Number(rtl)]);
    }

    vfunc_get_static_snippet() {
        if (fadeSnippet)
            return fadeSnippet;
        const snippet = fadeSnippet = Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT,
            `uniform sampler2D tex; uniform float fadeWidth; uniform float rtl;
             uniform float slotWidth; uniform vec2 fadeSize; uniform vec2 fadeOffset;`, null);
        snippet.set_replace(`
            vec2 uv = cogl_tex_coord_in[0].xy;
            float x = uv.x * fadeSize.x + fadeOffset.x;
            float remaining = mix(slotWidth - x, x, rtl);
            float alpha = clamp(remaining / fadeWidth, 0.0, 1.0);
            cogl_color_out = cogl_color_in * texture2D(tex, uv) * alpha;
        `);
        return snippet;
    }
});

export const LabelMarquee = GObject.registerClass(
class LabelMarquee extends St.Widget {
    _init(label, {fadeWidth, centered = false, maxWidth = Infinity, repeatOnHover = false, onReady, ...params}) {
        super._init({clip_to_allocation: true, min_width: 0, ...params});
        this.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._themeContext = St.ThemeContext.get_for_stage(global.stage);
        this._fadeWidth = fadeWidth;
        this._centered = centered;
        this._maxWidth = maxWidth;
        this._repeatOnHover = repeatOnHover;
        this._onReady = onReady;
        this._presented = true;
        this.label = label;
        this._copy = new St.Label({min_width: 0, opacity: 0,
            accessible_role: Atk.Role.REDUNDANT_OBJECT});
        for (const child of [label, this._copy]) {
            child.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
            if (!repeatOnHover) {
                child.clutter_text.line_wrap = false;
                child.clutter_text.single_line_mode = true;
            }
            this.add_child(child);
        }
        this._bindings = [label.bind_property('text', this._copy, 'text', GObject.BindingFlags.SYNC_CREATE)];
        label.connectObject('destroy', () => this._labelDestroyed(), this);
        this._fade = new LabelFadeEffect({enabled: false});
        this.add_effect(new RevealBounds());
        this.add_effect(this._fade);
        if (!repeatOnHover) {
            this._bindTileLabel();
            this._settings = St.Settings.get();
            this._settings.connectObject('notify::enable-animations', () => this._queueSync(true),
                'notify::reduced-motion', () => this._queueSync(true), this);
            this._themeContext.connectObject('notify::scale-factor', () => {
                this.queue_relayout();
                this._queueSync(true);
            }, this);
        }
        this.connect('notify::mapped', () => {
            if (repeatOnHover)
                this.syncMarquee();
            else
                this._queueSync(true);
        });
        this.connect('destroy', () => {
            this.label = null;
            this._cancelSync();
            this._stopMarquee(false);
            this._unbindLabel();
            if (this._removeLaterId)
                global.compositor.get_laters().remove(this._removeLaterId);
            this._removeLaterId = 0;
            this._settings?.disconnectObject(this);
            if (!repeatOnHover)
                this._themeContext.disconnectObject(this);
            this._finishLabelSetup();
        });
    }

    _bindTileLabel() {
        const {label, _copy: copy} = this;
        for (const [source, property, target] of [[label, 'visible', this],
            [label, 'style-class', copy], [label, 'style', copy],
            [label.clutter_text, 'attributes', copy.clutter_text], [label.clutter_text, 'color', copy.clutter_text]])
            this._bindings.push(source.bind_property(property, target, property, GObject.BindingFlags.SYNC_CREATE));
        // Keep direct ClutterText styling when St restyles the copy.
        copy.connect_after('style-changed', () => {
            const text = this.label?.clutter_text;
            if (text) {
                copy.clutter_text.attributes = text.attributes;
                copy.clutter_text.color = text.color;
            }
        });
        label.connectObject('notify::text', () => this._queueSync(true), this);
    }

    _labelDestroyed() {
        if (!this.label)
            return;
        this.label = null;
        this._cancelSync();
        this._stopMarquee(false);
        this._unbindLabel();
        // The label may be dying as part of a parent destroy traversal.
        this._removeLaterId = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._removeLaterId = 0;
            this.destroy();
            return GLib.SOURCE_REMOVE;
        });
    }

    _unbindLabel() {
        for (const binding of this._bindings)
            binding.unbind();
        this._bindings = [];
    }

    setText(text, rtl) {
        if (!this.label || this.label.text === text && this._textRtl === rtl)
            return;
        this._stopMarquee();
        this._textRtl = rtl;
        this.label.text = text;
        this._geometry = null;
        this.queue_relayout();
    }

    set hovered(hovered) {
        if (this._hovered === hovered)
            return;
        this._hovered = hovered;
        this.syncMarquee();
    }

    set presented(presented) {
        if (this._presented === presented)
            return;
        this._presented = presented;
        this._queueSync(true);
    }

    vfunc_get_preferred_width(forHeight) {
        if (!this.label)
            return [0, 0];
        const full = this.label.get_preferred_width(forHeight)[1];
        return [0, Math.min(full, this._maxWidth * this._themeContext.scale_factor)];
    }

    vfunc_get_preferred_height(_forWidth) {
        return this.label?.get_preferred_height(-1) ?? [0, 0];
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        if (!this.label)
            return;
        const width = box.get_width(), height = box.get_height();
        const full = this.label.get_preferred_width(-1)[1];
        const textHeight = Math.min(height, this.label.get_preferred_height(full)[1]);
        const rtl = this._textRtl ?? (this.get_text_direction() === Clutter.TextDirection.RTL);
        const start = rtl ? width - full : 0;
        let x = full <= width && this._centered ? (width - full) / 2 : start;
        let y = (height - textHeight) / 2;
        if (!this._repeatOnHover) {
            x = Math.round(x);
            y = Math.round(y);
        }
        for (const label of [this.label, this._copy])
            label.allocate(new Clutter.ActorBox({x1: x, y1: y, x2: x + full, y2: y + textHeight}));
        const previous = this._geometry;
        const restart = !previous || previous.width !== width || previous.full !== full || previous.rtl !== rtl;
        if (!restart && previous.height === height)
            return;
        this._geometry = {width, height, full, rtl};
        // Allocation only allocates children. Defer effects and the animation restart.
        this._queueSync(restart || this._repeatOnHover);
    }

    _queueSync(restart) {
        if (!this.label)
            return;
        this._restart ||= restart;
        if (this._syncLaterId)
            return;
        this._syncLaterId = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._syncLaterId = 0;
            const restart = this._restart;
            this._restart = false;
            this.syncMarquee(restart);
            return GLib.SOURCE_REMOVE;
        });
    }

    _cancelSync() {
        if (this._syncLaterId)
            global.compositor.get_laters().remove(this._syncLaterId);
        this._syncLaterId = 0;
    }

    syncMarquee(restart = true) {
        if (!this.label)
            return;
        if (restart)
            this._stopMarquee();
        if (!this._geometry)
            return;
        const {width, height, full, rtl} = this._geometry;
        const overflow = width > 0 && full > width;
        const scale = this._themeContext.scale_factor;
        if (overflow)
            this._fade.setGeometry(width, height, rtl, this._fadeWidth * scale);
        this._fade.enabled = overflow;
        if (width > 0 && height > 0)
            this._finishLabelSetup();
        if (!restart || !overflow || !this.mapped || !this._presented || !animationsEnabled())
            return;
        const motion = marqueeMotion(full, width, scale, rtl, this._repeatOnHover);
        if (this._repeatOnHover) {
            if (this._hovered)
                this._startMarquee(motion);
        } else {
            this._delayId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, motion.delay, () => {
                this._delayId = 0;
                if (!this._restart && this.mapped && this._presented && animationsEnabled())
                    this._startMarquee(motion);
                return GLib.SOURCE_REMOVE;
            });
        }
    }

    _startMarquee({distance, direction, duration, repeatCount}) {
        const place = offset => direction * (this._repeatOnHover ? offset : Math.round(offset));
        this._copy.translation_x = -place(distance);
        this._copy.opacity = 255;
        this._timeline = new Clutter.Timeline({actor: this, repeat_count: repeatCount, duration,
            progress_mode: Clutter.AnimationMode.LINEAR});
        this._timeline.connectObject('new-frame', timeline => {
            const offset = timeline.get_progress() * distance;
            const translation = place(offset);
            this.label.translation_x = translation;
            this._copy.translation_x = translation - place(distance);
        }, 'stopped', (_timeline, finished) => {
            if (finished)
                this._stopMarquee();
        }, this);
        this._timeline.start();
    }

    _stopMarquee(reset = true) {
        if (this._delayId)
            GLib.source_remove(this._delayId);
        this._delayId = 0;
        if (this._timeline) {
            this._timeline.disconnectObject(this);
            this._timeline.stop();
            this._timeline.set_actor(null);
            this._timeline = null;
        }
        if (reset) {
            this.label.translation_x = 0;
            this._copy.translation_x = 0;
            this._copy.opacity = 0;
        }
    }

    _finishLabelSetup() {
        const onReady = this._onReady;
        this._onReady = null;
        onReady?.();
    }

    releaseLabel() {
        const {label} = this;
        this._cancelSync();
        this._stopMarquee();
        label.disconnectObject(this);
        this._unbindLabel();
        this.label = null;
        this.remove_child(label);
        this._finishLabelSetup();
    }
});

export function tileLabelsBox(contents) {
    for (const label of [contents._title, contents._subtitle]) {
        if (isDisposed(label))
            continue;
        const parent = label.get_parent();
        const box = parent instanceof LabelMarquee ? parent.get_parent() : parent;
        if (box)
            return box;
    }
    return null;
}

export function wrapTileLabel(label, onReady) {
    const parent = label.get_parent();
    if (!parent || parent instanceof LabelMarquee)
        return null;
    const index = parent.get_children().indexOf(label);
    const {line_wrap, line_wrap_mode, ellipsize, single_line_mode} = label.clutter_text;
    // Parenting shows an actor (show-on-set-parent); a stock tile's hidden
    // subtitle must stay hidden, or it keeps a second line and the title rides up.
    // Only here: a new, never-parented label (the media chip's) reads as hidden too.
    const visible = label.visible;
    parent.remove_child(label);
    const marquee = new LabelMarquee(label, {fadeWidth: 32, onReady,
        x_expand: label.x_expand, y_expand: label.y_expand, y_align: label.y_align});
    label.visible = visible;
    marquee._tileTextStyle = {line_wrap, line_wrap_mode, ellipsize, single_line_mode};
    parent.insert_child_at_index(marquee, index);
    // Insertion shows the wrapper too; it follows the label from here on.
    marquee.visible = label.visible;
    return marquee;
}

export function restoreTileLabel(marquee) {
    const {label} = marquee;
    if (label) {
        const parent = marquee.get_parent(), visible = label.visible;
        marquee.releaseLabel();
        Object.assign(label.clutter_text, marquee._tileTextStyle);
        // The wrapper occupies the stock label's slot.
        parent?.replace_child(marquee, label);
        label.visible = visible;
    }
    marquee.destroy();
}
