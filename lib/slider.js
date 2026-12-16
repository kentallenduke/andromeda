import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import St from './st.js';
import {easeActor, STANDARD_ACCELERATE, STANDARD_DECELERATE} from './motion.js';

// Android 17's Quick Settings slider at desktop sizing (SystemUI brightness/ui/compose/
// BrightnessSlider.kt, res/values-sw600dp/shade_dimens.xml): a 32dp track split by a thin
// thumb 40dp tall, with a 6dp gap on each side of it. Track corners are in stylesheet.css.
const SLIDER_TRACK_HEIGHT = 32;
const SLIDER_THUMB_WIDTH = 3;
export const SLIDER_THUMB_HEIGHT = 40;
const SLIDER_GAP = 6;

// A slider's fill, which eases its progress (0 to 1) instead of its width. Setting a size
// from the slider's notify::width/height ran inside allocation, so while the menu's height
// eased open, every frame queued a second relayout of the whole menu.
export const SliderFill = GObject.registerClass({
    GTypeName: 'AndromedaSliderFill',
    Properties: {
        'progress': GObject.ParamSpec.double('progress', null, null,
            GObject.ParamFlags.READWRITE, 0, 1, 0),
    },
}, class SliderFill extends St.Widget {
    get progress() {
        return this._progress ?? 0;
    }

    set progress(value) {
        if (this._progress === value)
            return;
        this._progress = value;
        this.notify('progress');
        this.queue_relayout();
    }
});

// Muted, the fill, the thumb and an icon on the fill turn gray at the volume they keep.
export function setSliderMuted(actors, muted) {
    for (const actor of actors) {
        if (muted)
            actor.add_style_pseudo_class('muted');
        else
            actor.remove_style_pseudo_class('muted');
    }
}

// Lays out the slider's overlay like BinLayout, then splits the track at the slider's value
// like Android's: the active track (the fill) up to a gap, the thumb, another gap and the
// inactive track. An optional icon sits inside the end of the inactive track while it fits there,
// else inside the end of the active one, as Android draws it. The fill, thumb and inactive
// track take no part in the overlay's preferred size. OSDs inset the icon at the active
// track's start while it fits, otherwise just after the thumb in the inactive track.
export const SliderOverlayLayout = GObject.registerClass({
    GTypeName: 'AndromedaSliderOverlayLayout',
}, class SliderOverlayLayout extends Clutter.BinLayout {
    constructor({fill, thumb, rest, icon, iconAtStart = false}, onIconPlaced) {
        super();
        this._fill = fill;
        this._thumb = thumb;
        this._rest = rest;
        this._icon = icon;
        this._iconAtStart = iconAtStart;
        this._onIconPlaced = onIconPlaced;
        // The first placement can run a frame after allocation, so hide the icon until
        // its side and color are set.
        if (icon)
            icon.opacity = 0;
    }

    updateIcon(container) {
        const icon = this._icon;
        icon.remove_all_transitions();
        const update = this._iconUpdate = {};
        this._fadeInAfterAllocate = null;
        const duration = St.Settings.get().reducedMotion === St.ReducedMotion.REDUCE ? 0 : 75;
        const fadeIn = () => {
            if (this._iconUpdate === update)
                easeActor(icon, {opacity: this._drawSide ? 255 : 0, duration}, this._drawSide ? STANDARD_DECELERATE : STANDARD_ACCELERATE);
        };
        const place = () => {
            this._drawSide = this._requestedSide;
            if (this._drawSide === 'rest')
                icon.add_style_class_name('chromeos-qs-slider-icon-rest');
            else
                icon.remove_style_class_name('chromeos-qs-slider-icon-rest');
            // Keep the OSD icon invisible until allocation has moved it. Starting the
            // fade here can paint a frame at its previous position after a side change.
            if (this._iconAtStart)
                this._fadeInAfterAllocate = fadeIn;
            container.queue_relayout();
            if (!this._iconAtStart)
                fadeIn();
        };
        if (this._drawSide === undefined) {
            icon.opacity = 0;
            place();
        } else {
            easeActor(icon, {opacity: 0, duration, onComplete: place}, STANDARD_ACCELERATE);
        }
    }

    _preferred(container, measure) {
        let [min, nat] = [0, 0];
        for (const child of container.get_children()) {
            if ([this._fill, this._thumb, this._rest].includes(child) || !child.visible)
                continue;
            const [childMin, childNat] = measure(child);
            min = Math.max(min, childMin);
            nat = Math.max(nat, childNat);
        }
        return [min, nat];
    }

    vfunc_get_preferred_width(container, forHeight) {
        return this._preferred(container, child => child.get_preferred_width(forHeight));
    }

    vfunc_get_preferred_height(container, forWidth) {
        return this._preferred(container, child => child.get_preferred_height(forWidth));
    }

    vfunc_allocate(container, box) {
        super.vfunc_allocate(container, box);
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const [trackHeight, thumbWidth, thumbHeight, gap] = [SLIDER_TRACK_HEIGHT, SLIDER_THUMB_WIDTH,
            SLIDER_THUMB_HEIGHT, SLIDER_GAP].map(size => size * scale);
        const [width, height] = box.get_size();
        const rtl = container.get_text_direction() === Clutter.TextDirection.RTL;
        // Places an actor between x1 and x2 from the slider's start, centered vertically.
        const place = (actor, x1, x2, actorHeight) => {
            const childBox = new Clutter.ActorBox();
            const inset = (height - actorHeight) / 2;
            if (rtl) {
                const left = Math.round(box.x2 - x2);
                childBox.set_origin(left, Math.round(box.y1 + inset));
                childBox.set_size(Math.max(Math.round(box.x2 - x1) - left, 0), actorHeight);
            } else {
                childBox.set_origin(box.x1 + x1, box.y1 + Math.round(inset));
                childBox.set_size(Math.max(x2 - x1, 0), actorHeight);
            }
            actor.allocate(childBox);
        };
        const thumbStart = Math.round((width - thumbWidth) * this._fill.progress);
        const activeEnd = Math.max(thumbStart - gap, 0);
        const restStart = Math.min(thumbStart + thumbWidth + gap, width);
        place(this._fill, 0, activeEnd, trackHeight);
        place(this._thumb, thumbStart, thumbStart + thumbWidth, thumbHeight);
        place(this._rest, restStart, width, trackHeight);

        if (!this._icon)
            return;
        const [, iconWidth] = this._icon.get_preferred_width(-1);
        const [, iconHeight] = this._icon.get_preferred_height(iconWidth);
        const padding = 6 * scale;
        if (this._iconAtStart) {
            const fits = iconWidth + 2 * padding;
            const side = activeEnd >= fits ? 'active'
                : width - restStart >= fits ? 'rest' : 'active';
            const iconStart = this._drawSide === 'rest' ? restStart + padding : padding;
            place(this._icon, iconStart, iconStart + iconWidth, iconHeight);
            if (this._fadeInAfterAllocate) {
                const fadeIn = this._fadeInAfterAllocate;
                this._fadeInAfterAllocate = null;
                this._onIconPlaced(fadeIn);
            }
            if (side !== this._requestedSide) {
                this._requestedSide = side;
                this._onIconPlaced(() => this.updateIcon(container));
            }
            return;
        }
        const glyph = 20 * scale;
        const side = glyph < width - restStart - 2 * padding ? 'rest'
            : glyph < activeEnd - 2 * padding ? 'active' : null;
        const iconEnd = this._drawSide === 'rest' ? width : activeEnd;
        place(this._icon, iconEnd - glyph - 2 * padding, iconEnd, iconHeight);
        if (side !== this._requestedSide) {
            this._requestedSide = side;
            this._onIconPlaced(() => this.updateIcon(container));
        }
    }
});

