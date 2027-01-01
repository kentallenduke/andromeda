import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {cogl, createChain, drawInto, glassStats, syncValidExtent} from './glass.js';
import {GLASS_SIGMA, kawaseParams, liquidKawase, liquidParams} from './glassMath.js';
import {GLASS_EFFECT} from './glassRegistration.js';
import {currentPaintView} from './softShadow.js';

// It is blurred anyway, so the picture has half the monitor's pixels.
const DETAIL = 0.5;

// Two desks can paint the same layer with different wallpaper offsets in one frame.
let currentShift = null;

export const WallpaperLayerClone = GObject.registerClass(
class WallpaperLayerClone extends Clutter.Clone {
    constructor({wallpaper = null, ...props}) {
        super(props);
        this._wallpaper = wallpaper;
    }

    vfunc_paint(paintContext) {
        const previous = currentShift;
        const wallpaper = this._wallpaper;
        currentShift = wallpaper ? {x: wallpaper.translation_x, y: wallpaper.translation_y} : null;
        try {
            super.vfunc_paint(paintContext);
        } finally {
            currentShift = previous;
        }
    }
});

// The blurred wallpaper of one monitor, for lenses that lie straight on it (lib/iconLens.js) or, with `surfaces`, for the
// glass of cards with text (lib/widgetGlass.js), which has a frosted look too. It paints the wallpaper into
// a picture of its own instead of copying the screen: Mutter leaves out the wallpaper under windows, so a copy would
// have pieces of them. It is made once, and again when the wallpaper, its size, strength or style changes.
const WallpaperGlassEffect = GObject.registerClass(
class WallpaperGlassEffect extends Clutter.Effect {
    constructor(renderer, surfaces) {
        super();
        this._surfaces = surfaces;
        this._renderer = renderer;
        this._state = null;
        this._dirty = true;
        this._failed = false;
    }

    // Each desk copy samples the wallpaper behind it, regardless of the view.
    lensBackdrop() {
        const {liquid} = this._renderer;
        return liquid && this._state ? {state: this.picture, amount: 1, strength: liquid} : null;
    }

    // For a GlassEffect's `backdrop`, or null while there is nothing to show.
    get picture() {
        if (!this._state || !currentShift || !(currentShift.x || currentShift.y))
            return this._state;
        const {layout} = this._state;
        return {...this._state, layout: {...layout, x: layout.x + currentShift.x, y: layout.y + currentShift.y}};
    }

    redraw() {
        this._dirty = true;
        this._failed = false;
        this.get_actor()?.queue_redraw();
    }

    applyFill() {}
    redrawView() {}

    clearClasses() {
        this._state = null;
    }

    vfunc_paint(node, paintContext, flags) {
        if (this._failed || !this._dirty && !(flags & Clutter.EffectPaintFlags.ACTOR_DIRTY))
            return;
        try {
            this._capture(paintContext, flags);
            this._dirty = false;
        } catch (error) {
            console.warn(`andromeda: the wallpaper behind the desktop icons could not be blurred: ${error.message}`);
            this._failed = true;
            this._state = null;
        }
    }

    _capture(paintContext, flags) {
        const actor = this.get_actor();
        const {liquid, theme} = this._renderer;
        const {width, height} = actor;
        const scale = actor.get_resource_scale() * DETAIL;
        if (!liquid && !this._surfaces || width < 1 || height < 1)
            return;
        // Like all glass, it stays solid where it can't blend in (native wide-gamut and HDR views).
        const tracked = currentPaintView();
        if (tracked && !this._renderer.colorsAllowed(tracked.target)) {
            this._state = null;
            return;
        }
        const params = liquid === null ? null : liquidParams(liquid, actor.dark);
        const sigma = (!params ? GLASS_SIGMA : params.sigma) *
            theme.scale_factor * scale;
        const {levels, offset} = params ? liquidKawase(sigma, actor.dark) : kawaseParams(sigma);
        const area = {x1: 0, y1: 0, x2: Math.ceil(width * scale), y2: Math.ceil(height * scale)};
        const key = `${area.x2},${area.y2},${levels},${offset}`;
        let chain = this._state?.key === key ? this._state.chain : null;
        if (!chain) {
            chain = createChain(area.x2, area.y2, levels, offset);
            chain.extent = [1, 1];
            for (const pipeline of [...chain.down, ...chain.up])
                syncValidExtent(pipeline, chain.extent);
            // The wallpaper is painted in the actor's own coordinates.
            chain.capture.framebuffer.orthographic(0, 0, area.x2 / scale, area.y2 / scale, -1, 1);
        }
        const layer = Clutter.LayerNode.new_to_framebuffer(chain.capture.framebuffer, Cogl.Pipeline.new(cogl()));
        super.vfunc_paint(layer, paintContext, flags);
        layer.paint(paintContext);
        chain.capture.framebuffer.flush();
        const {targets, down, up} = chain;
        for (let i = 1; i < targets.length; i++)
            drawInto(targets[i], down[i - 1]);
        for (let i = targets.length - 1; i > 1; i--)
            drawInto(targets[i - 1], up[i - 2]);
        glassStats.wallpapers++;
        this._state = {key, chain, area, scale, extent: chain.extent, valid: true,
            layout: {x: actor.x, y: actor.y, width, height}};
    }
});

// An actor that paints nothing on the screen and keeps the blurred wallpaper of `monitor`. It belongs in the group that
// holds the wallpapers, and is a glass host like any other: glassFor(actor) has the picture while Liquid glass is on.
export const WallpaperGlass = GObject.registerClass(
class WallpaperGlass extends Clutter.Actor {
    constructor({surfaces = false, dark = true} = {}) {
        super({name: 'andromeda-wallpaper-glass', reactive: false});
        this._dark = dark;
        this._surfaces = surfaces;
        this._index = null;
        this._manager = null;
        this._wallpaper = null;
        this._active = false;
        this.connect('destroy', () => {
            this._manager?.disconnectObject(this);
            this._manager = null;
        });
    }

    get dark() {
        return this._dark;
    }

    set dark(dark) {
        if (this._dark === dark)
            return;
        this._dark = dark;
        this.get_effect(GLASS_EFFECT)?.redraw();
    }

    setMonitor({index, x, y, width, height}) {
        const moved = this._index !== index || this.x !== x || this.y !== y || this.width !== width || this.height !== height;
        this.set_position(x, y);
        this.set_size(width, height);
        this._index = index;
        this._sync(moved);
    }

    // For the glass registry: `changed` is called when the lenses should appear or go.
    config(changed) {
        return {liquidOnly: !this._surfaces, lifetime: this,
            createEffect: renderer => new WallpaperGlassEffect(renderer, this._surfaces),
            onAttach: () => {
                this._active = true;
                this._sync();
                changed(true);
            }, onDetach: () => {
                this._active = false;
                this._sync();
                changed(false);
            }};
    }

    _sync(moved = false) {
        const manager = this._active ? Main.layoutManager._bgManagers[this._index] ?? null : null;
        if (this._manager !== manager) {
            this._manager?.disconnectObject(this);
            this._manager = manager;
            manager?.connectObject('changed', () => this._sync(), this);
        }
        const background = manager?.backgroundActor?.content?.background ?? null;
        if (!background || this._wallpaper?.monitor !== this._index) {
            this._wallpaper?.destroy();
            this._wallpaper = null;
        }
        if (!background)
            return;
        const fresh = !this._wallpaper;
        if (fresh) {
            this._wallpaper = new Meta.BackgroundActor({meta_display: global.display, monitor: this._index});
            this.add_child(this._wallpaper);
        }
        this._wallpaper.set_size(this.width, this.height);
        const changed = this._wallpaper.content.background !== background;
        if (changed)
            this._wallpaper.content.background = background;
        if (moved || fresh || changed)
            this.queue_redraw();
    }
});
