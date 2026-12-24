import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Graphene from 'gi://Graphene';
import Mtk from 'gi://Mtk';

import {CORNERS, intersectRects, placeCorners, REACH} from './windowCornerGeometry.js';
import {addSoftShadow, BANNER_SHADOW, currentPaintView, paintColorKey, removeSoftShadow, viewColor} from './softShadow.js';

export {cornerCandidate, cornerClip, coversWindow, isPictureInPicture, mutterShadow, placeCorners,
    readCorner} from './windowCornerGeometry.js';

const EFFECT_NAME = 'andromeda-window-corners';
export const TILT_EFFECT = 'andromeda-picture-in-picture-tilt';
const hosts = new WeakMap();
const paintingHosts = new Set();
const captures = new WeakSet();
const effects = new WeakMap();
const coveredEffects = new Set();
const ERASE = 'RGBA = ADD(0, DST_COLOR*(1-SRC_COLOR[A]))';
const ADD = 'RGBA = ADD(SRC_COLOR, DST_COLOR)';
const templates = [];
// Focus switches between two saved looks, so each keeps its shade texture.
const shadeTextures = new WeakMap();
const previewCorner = {square: true, shade: new Uint8Array(1), size: 1, side: [0, 0, 0, 0], end: [0, 0, 0, 0]};
const previewLook = [previewCorner, previewCorner, previewCorner, previewCorner];
const previewBottomLook = [null, null, previewCorner, previewCorner];

export const stats = {paints: 0, plain: 0, copy: 0, transparent: 0, skipped: 0, foreign: 0, allocations: 0, microseconds: 0};

// Return a disposer for hosts that are replaced while still alive.
export function setCloneHost(sourceActor, host, mode) {
    let registered = hosts.get(sourceActor);
    if (!registered) {
        registered = new Map();
        hosts.set(sourceActor, registered);
    }
    if (!registered.has(host))
        registered.set(host, {mode, id: host.connect('destroy', () => clearCloneHost(sourceActor, host))});
    else
        registered.get(host).mode = mode;
    return () => clearCloneHost(sourceActor, host);
}

export function clearCloneHost(sourceActor, host) {
    const registered = hosts.get(sourceActor);
    const entry = registered?.get(host);
    if (entry) {
        host.disconnect(entry.id);
        registered.delete(host);
        if (!registered.size)
            hosts.delete(sourceActor);
    }
}

// The stock preview and thumbnail layouts add their own clones, including
// attached dialogs. Follow those children for as long as the rounded host lives.
export function watchCloneHosts(root, hostActors, mode, nested = false) {
    const signals = {};
    const groups = new Set();
    const sources = new Map();
    let watching = true;
    function sync() {
        const children = root.get_children();
        const nextGroups = nested ? children.filter(child => !(child instanceof Clutter.Clone)) : [];
        for (const group of groups) {
            if (!nextGroups.includes(group)) {
                group.disconnectObject(signals);
                groups.delete(group);
            }
        }
        for (const group of nextGroups) {
            if (!groups.has(group)) {
                group.connectObject('child-added', sync, 'child-removed', sync, signals);
                groups.add(group);
            }
        }
        const next = new Set([...children, ...nextGroups.flatMap(group => group.get_children())]
            .filter(child => child instanceof Clutter.Clone && child.source).map(child => child.source));
        for (const [source, release] of sources) {
            if (!next.has(source)) {
                release.forEach(clear => clear());
                sources.delete(source);
            }
        }
        for (const source of next) {
            if (!sources.has(source))
                sources.set(source, hostActors.map(host => setCloneHost(source, host, mode)));
        }
    }
    function stop() {
        if (!watching)
            return;
        watching = false;
        root.disconnectObject(signals);
        for (const group of groups)
            group.disconnectObject(signals);
        groups.clear();
        for (const release of sources.values())
            release.forEach(clear => clear());
        sources.clear();
    }
    root.connectObject('child-added', sync, 'child-removed', sync, 'destroy', stop, signals);
    sync();
    return stop;
}

export function withoutWindowCorners(actor, capture) {
    captures.add(actor);
    try {
        return capture();
    } finally {
        captures.delete(actor);
    }
}

export function withCoveredCorners(capture) {
    const disabled = [...coveredEffects].filter(effect => !effect.enabled);
    try {
        for (const effect of disabled) {
            effect.resetForeign();
            effect.enabled = true;
        }
        return capture();
    } finally {
        for (const effect of disabled) {
            if (coveredEffects.has(effect))
                effect.enabled = false;
        }
    }
}

// Our shadow stays right outside the corners, so an effect that bends or redirects the window (the lamp) holds both.
export function keepCornersInnermost(actor) {
    const effect = effects.get(actor);
    if (!effect)
        return;
    const own = effect.shadow ? [effect.shadow, effect] : [effect];
    const last = actor.get_effects().slice(-own.length);
    if (own.some((item, i) => item !== last[i])) {
        const covered = coveredEffects.has(effect);
        const names = own.map(item => item.get_name());
        own.forEach(item => actor.remove_effect(item));
        own.forEach((item, i) => actor.add_effect_with_name(names[i], item));
        effect.setCovered(covered);
        actor.invalidate_paint_volume();
    }
}

export function attachWindowCorners(actor, effect) {
    effects.set(actor, effect);
    actor.add_effect_with_name(EFFECT_NAME, effect);
}

export function detachWindowCorners(actor, effect, destroying) {
    effects.delete(actor);
    if (!destroying) {
        effect.setShadow(false);
        actor.remove_effect(effect);
    }
    effect.release();
}

const DECLARATIONS = `
    uniform vec4 centers[4];
    uniform vec4 atlas;
    uniform vec4 curve;
`;
const ADD_DECLARATIONS = `
    uniform vec2 shadeMap;
    uniform vec4 sides[4];
    uniform vec4 ends[4];
    uniform float hasCopy;
    uniform float framed;
`;
const COVERAGE = `
    vec2 uv = cogl_tex_coord_in[0].st * atlas.yz;
    int i = int(floor(uv.x / atlas.x));
    vec4 c = i == 0 ? centers[0] : i == 1 ? centers[1] : i == 2 ? centers[2] : centers[3];
    vec2 d = (vec2(uv.x - float(i) * atlas.x, uv.y) - c.xy) * c.zw;
    d.y *= curve.z;
    float distance = length(max(d, vec2(0.0))) - curve.x;
    // The 8 logical px reach is four times the 2 logical px feather.
    float coverage = clamp(distance + 0.5, 0.0, 1.0) *
        clamp(min(d.x, d.y) / (2.0 * curve.y), 0.0, 1.0) *
        clamp(4.0 - (max(d.x, d.y) - curve.x) / (2.0 * curve.y), 0.0, 1.0);
`;
const ERASE_FRAGMENT = `cogl_color_out = vec4(0.0, 0.0, 0.0, coverage);`;
const ADD_FRAGMENT = `
    float angle = atan(max(d.y, 0.0), max(d.x, 0.0001)) / 1.57079633;
    vec2 texel = clamp(d * shadeMap.x, vec2(0.5), vec2(shadeMap.y - 0.5));
    float shade = texture2D(cogl_sampler1, vec2((float(i) * shadeMap.y + texel.x) / (4.0 * shadeMap.y), texel.y / shadeMap.y)).r * curve.w;
    vec4 under = hasCopy * cogl_color_out;
    vec4 backedShadow = vec4(under.rgb * (1.0 - shade), shade + under.a * (1.0 - shade));
    vec4 side = i == 0 ? sides[0] : i == 1 ? sides[1] : i == 2 ? sides[2] : sides[3];
    vec4 end = i == 0 ? ends[0] : i == 1 ? ends[1] : i == 2 ? ends[2] : ends[3];
    side.rgb *= side.a;
    end.rgb *= end.a;
    // The sampled edge line already has the window's shadow in it, so it replaces ours instead of covering it.
    vec4 line = mix(side, end, angle) * curve.w;
    line += under * (1.0 - line.a);
    // A Mutter-shadowed X11 window's border lies inside its frame, so its ring is gone at the frame line, feathered inside it.
    float ring = clamp(curve.y - distance + 0.5, 0.0, 1.0) * (1.0 - framed * clamp(max(d.x, d.y) - curve.x + 1.0, 0.0, 1.0));
    cogl_color_out = mix(backedShadow, line, ring) * coverage;
`;

function pipelineTemplate(pass) {
    if (!templates[pass]) {
        const context = global.stage.context.get_backend().get_cogl_context();
        const template = Cogl.Pipeline.new(context);
        template.set_layer_filters(0, Cogl.PipelineFilter.NEAREST, Cogl.PipelineFilter.NEAREST);
        template.set_layer_wrap_mode(0, Cogl.PipelineWrapMode.CLAMP_TO_EDGE);
        template.set_blend(pass ? ADD : ERASE);
        if (pass) {
            template.set_layer_filters(1, Cogl.PipelineFilter.LINEAR, Cogl.PipelineFilter.LINEAR);
            template.set_layer_wrap_mode(1, Cogl.PipelineWrapMode.CLAMP_TO_EDGE);
            template.set_layer_combine(1, 'RGBA = REPLACE(PREVIOUS)');
        }
        template.add_snippet(Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT,
            DECLARATIONS + (pass ? ADD_DECLARATIONS : ''), COVERAGE + (pass ? ADD_FRAGMENT : ERASE_FRAGMENT)));
        templates[pass] = template;
    }
    return templates[pass];
}

function projectCorners(matrix, viewport, frame) {
    const [x, y, width, height] = viewport;
    let firstW;
    return CORNERS.map(([right, bottom]) => {
        const point = matrix.transform_vec4(new Graphene.Vec4().init(
            frame.x + right * frame.width, frame.y + bottom * frame.height, 0, 1));
        const w = point.get_w();
        if (firstW === undefined)
            firstW = w;
        if (w <= 0 || Math.abs(w - firstW) > 0.0001)
            return [NaN, NaN];
        return [x + (1 + point.get_x() / w) * width / 2, y + (1 - point.get_y() / w) * height / 2];
    });
}

function stageTile({view}, box) {
    const layout = view.layout, scale = view.scale;
    const x = Math.floor(layout.x + box.x / scale) - 1;
    const y = Math.floor(layout.y + box.y / scale) - 1;
    return new Mtk.Rectangle({x, y, width: Math.ceil(layout.x + (box.x + box.width) / scale) + 1 - x,
        height: Math.ceil(layout.y + (box.y + box.height) / scale) + 1 - y});
}

let srgb;

function viewAllowed(view, color, output) {
    if (!srgb)
        srgb = paintColorKey(Clutter.ColorStateParams.new(global.stage.context,
            Clutter.Colorspace.SRGB, Clutter.TransferFunction.GAMMA22));
    return view.get_transform() === Mtk.MonitorTransform.NORMAL && paintColorKey(color) === srgb &&
        !/bt\.?2020|pq|hlg|cicp (16|18)/i.test(paintColorKey(output));
}

export function windowCornerViews() {
    const views = new WeakMap();
    return tracked => {
        const {view, target, output} = tracked;
        let state = views.get(view);
        if (state?.target !== target || state.output !== output) {
            state = {target, output, allowed: viewAllowed(view, target.color, output)};
            views.set(view, state);
        }
        return state.allowed;
    };
}

export const WindowCornersEffect = GObject.registerClass(
class WindowCornersEffect extends Clutter.Effect {
    _init(viewAllowed) {
        super._init();
        this._viewAllowed = viewAllowed;
        this._frame = this._buffer = this._look = null;
        this._actorNode = null;
        this._texture = this._atlas = this._shade = null;
        this._slots = new Map();
        this._size = this._serial = this._radius = 0;
        this._foreign = 0;
        this._warnedForeign = this._failed = false;
        this.shadow = null;
    }

    vfunc_set_actor(actor) {
        this._actorNode = null;
        if (!actor)
            coveredEffects.delete(this);
        super.vfunc_set_actor(actor);
    }

    setCovered(covered) {
        if (covered)
            coveredEffects.add(this);
        else
            coveredEffects.delete(this);
    }

    setGeometry(frame, buffer, radius) {
        this._frame = frame;
        this._buffer = buffer;
        this._radius = radius;
        this._serial++;
        if (this.shadow)
            this._syncShadow();
    }

    setLook(look) {
        if (look === this._look)
            return;
        let texture = look && shadeTextures.get(look) || null;
        const n = look?.find(corner => corner)?.size;
        if (n && !texture) {
            const stride = 4 * n * 4;
            const pixels = new Uint8Array(stride * n);
            for (let i = 0; i < look.length; i++) {
                const corner = look[i];
                for (let y = 0; y < n; y++) {
                    for (let x = 0; x < n; x++) {
                        const offset = y * stride + (i * n + x) * 4;
                        pixels[offset] = corner ? corner.shade[y * n + x] : 0;
                        pixels[offset + 3] = 255;
                    }
                }
            }
            const context = global.stage.context.get_backend().get_cogl_context();
            texture = Cogl.Texture2D.new_from_data(context, 4 * n, n, Cogl.PixelFormat.RGBA_8888, stride, pixels);
            shadeTextures.set(look, texture);
        }
        this._look = look;
        this._shade = texture;
        this.clearSlots();
        this._serial++;
        if (this.get_actor())
            this.queue_repaint();
    }

    clearSlots() {
        this._slots.clear();
    }

    release() {
        coveredEffects.delete(this);
        this.clearSlots();
        this._actorNode = this._look = this._texture = this._atlas = this._shade = null;
    }

    // The shadow is the outer effect: it paints first, so the corners copy a backdrop that already holds it.
    // Only copy mode puts that backdrop back, including in the upright buffer during a tilt.
    setShadow(on) {
        const actor = this.get_actor();
        if (on !== !!this.shadow) {
            if (on) {
                this.shadow = addSoftShadow(actor, {layers: BANNER_SHADOW, radius: this._radius,
                    paints: paintContext => this._paintsShadow(actor, paintContext)});
                keepCornersInnermost(actor);
            } else {
                this.shadow = null;
                removeSoftShadow(actor);
            }
            this._syncShadow();
        }
        // An enabled effect keeps Mutter from culling a covered window.
        if (this.shadow && this.shadow.enabled !== this.enabled)
            this.shadow.enabled = this.enabled;
    }

    _paintsShadow(actor, paintContext) {
        const tracked = currentPaintView();
        return this._mode(actor, actor.is_in_clone_paint(), tracked, paintContext) === 'copy' &&
            (!tracked || this._viewAllowed(tracked));
    }

    _syncShadow() {
        if (this.shadow) {
            this.shadow.setRadius(this._radius);
            this.shadow.setReveal(this._frame);
        }
        this.get_actor()?.invalidate_paint_volume();
    }

    resetForeign() {
        this._foreign = 0;
    }

    _mode(actor, clone, tracked, paintContext) {
        if (captures.has(actor) || !this._look || this._failed)
            return 'plain';
        if (clone) {
            const registered = hosts.get(actor);
            if (registered) {
                for (const [host, {mode}] of registered) {
                    if ((mode === 'plain' && paintingHosts.has(host)) || host.get_opacity_override() >= 0)
                        return mode;
                }
            }
        } else {
            if (actor.get_opacity_override() >= 0)
                return actor.get_effect(TILT_EFFECT) ? 'copy' : 'transparent';
            for (let parent = actor.get_parent(); parent; parent = parent.get_parent()) {
                if (parent.get_opacity_override() >= 0)
                    return 'plain';
            }
        }
        // Only a clone can land in an unknown effect's buffer. Other untracked targets are casts, with one buffer per stream.
        if (tracked)
            return clone && this._foreign >= 3 ? 'plain' : 'copy';
        return paintContext.get_redraw_clip() === null ? 'transparent' : 'copy';
    }

    vfunc_paint(_node, paintContext) {
        const start = GLib.get_monotonic_time();
        const actor = this.get_actor();
        const clone = actor.is_in_clone_paint();
        const tracked = currentPaintView();
        if (!this._actorNode)
            this._actorNode = new Clutter.ActorNode(actor, -1);
        let mode = 'plain';
        let slot = null;
        try {
            mode = this._mode(actor, clone, tracked, paintContext);
            if (mode !== 'plain' && (!tracked || this._viewAllowed(tracked)))
                slot = this._prepare(actor, mode, clone, tracked, paintContext);
        } catch (error) {
            this._paintFailed(error);
        }
        const actorStart = GLib.get_monotonic_time();
        this._actorNode.paint(paintContext);
        const actorEnd = GLib.get_monotonic_time();
        if (slot) {
            try {
                slot.node.paint(paintContext);
            } catch (error) {
                this._paintFailed(error);
                slot = null;
            }
        }
        stats.paints++;
        stats[slot ? mode : 'plain']++;
        stats.microseconds += actorStart - start + GLib.get_monotonic_time() - actorEnd;
    }

    _paintFailed(error) {
        if (!this._failed)
            console.warn(`Andromeda window corners could not paint: ${error.message}`);
        this._failed = true;
        this.clearSlots();
    }

    _prepare(actor, mode, clone, tracked, paintContext) {
        let framebuffer = null, matrix = null, viewport = null, direct = null;
        let scale = 0, width, height;
        if (mode === 'copy') {
            // Unknown redirects are deliberately bounded. Never pass their framebuffer
            // to a retained node or save it in a slot.
            framebuffer = paintContext.get_framebuffer();
            if (tracked && framebuffer !== tracked.framebuffer) {
                if (clone) {
                    this._foreign++;
                    stats.foreign++;
                    if (!this._warnedForeign)
                        console.warn('Andromeda window corners painted into an untracked framebuffer');
                    this._warnedForeign = true;
                }
            } else {
                direct = tracked;
            }
            width = framebuffer.get_width();
            height = framebuffer.get_height();
            matrix = framebuffer.get_modelview_matrix();
            viewport = [framebuffer.get_viewport_x(), framebuffer.get_viewport_y(),
                framebuffer.get_viewport_width(), framebuffer.get_viewport_height()];
        } else {
            scale = actor.get_resource_scale();
            width = this._buffer.width * scale;
            height = this._buffer.height * scale;
        }
        const opacity = actor.get_paint_opacity();
        const key = `${mode}:${width}:${height}:${clone}:${direct ? direct.id : 0}`;
        let slot = this._slots.get(key);
        if (!slot || slot.serial !== this._serial || slot.scale !== scale || slot.opacity !== opacity ||
            matrix && (!matrix.equal_fast(slot.matrix) ||
                !viewport.every((value, i) => value === slot.viewport[i]))) {
            const frame = this._frame;
            const points = matrix ? projectCorners(matrix.multiply(framebuffer.get_projection_matrix()), viewport, frame) :
                CORNERS.map(([right, bottom]) => [(frame.x + right * frame.width) * scale,
                    (frame.y + bottom * frame.height) * scale]);
            // Mutter paints an X11 window's own shadow past its buffer, so its tiles may reach that far too.
            const buffer = this._look.some(corner => corner?.reach) ? {x: -REACH, y: -REACH,
                width: this._buffer.width + 2 * REACH, height: this._buffer.height + 2 * REACH} : this._buffer;
            const placement = placeCorners(frame, buffer, points, this._radius, !!matrix,
                matrix ? {x: 0, y: 0, width, height} : null);
            const tiles = placement ? placement.tiles.flatMap((tile, i) => this._look[i]?.square && tile.box ?
                [{...tile, index: i, stage: direct ? stageTile(direct, tile.box) : null}] : []) : [];
            slot = {serial: this._serial, matrix, viewport, scale, opacity, placement, tiles,
                pipelines: slot?.pipelines ?? null, node: null};
            this._slots.delete(key);
            this._slots.set(key, slot);
            if (this._slots.size > 4)
                this._slots.delete(this._slots.keys().next().value);
        }
        if (!slot.tiles.length)
            return null;
        let tiles = slot.tiles;
        if (direct) {
            const clip = direct.redrawClip(paintContext);
            if (clip)
                tiles = tiles.filter(tile => clip.contains_rectangle(tile.stage) !== Mtk.RegionOverlap.OUT);
        }
        if (!tiles.length) {
            stats.skipped++;
            return null;
        }
        if (!slot.node) {
            if (framebuffer)
                this._ensureAtlas(slot.placement.size);
            slot.node = this._cornerNode(slot, !!framebuffer);
        }
        if (framebuffer) {
            const n = this._size;
            for (const {x, y, blit, index} of tiles) {
                if (!framebuffer.blit(this._atlas, blit.x, blit.y, index * n + blit.x - x,
                    blit.y - y, blit.width, blit.height))
                    throw new Error('Corner framebuffer blit failed');
            }
        }
        return slot;
    }

    _ensureAtlas(size) {
        if (size <= this._size)
            return;
        const context = global.stage.context.get_backend().get_cogl_context();
        const texture = Cogl.Texture2D.new_with_size(context, 4 * size, size);
        texture.set_auto_mipmap(false);
        const atlas = Cogl.Offscreen.new_with_texture(texture);
        atlas.allocate();
        this._texture = texture;
        this._atlas = atlas;
        this._size = size;
        for (const slot of this._slots.values())
            slot.node = slot.pipelines = null;
        stats.allocations++;
    }

    _cornerNode(slot, copy) {
        const {placement, tiles, opacity} = slot;
        const n = copy ? this._size : placement.size;
        const centers = Array(16).fill(0);
        const sides = [], ends = [];
        for (const item of this._look) {
            sides.push(...(item ? item.side : [0, 0, 0, 0]));
            ends.push(...(item ? item.end : [0, 0, 0, 0]));
        }
        for (const {index, center} of tiles)
            centers.splice(index * 4, 4, ...center);
        if (!slot.pipelines) {
            slot.pipelines = [pipelineTemplate(0).copy(), pipelineTemplate(1).copy()];
            slot.pipelines[1].set_layer_texture(1, this._shade);
            if (copy)
                slot.pipelines[1].set_layer_texture(0, this._texture);
        }
        const nodes = slot.pipelines.map((pipeline, pass) => {
            const set = (name, components, values) =>
                pipeline.set_uniform_float(pipeline.get_uniform_location(name), components, values.length / components, values);
            set('centers', 4, centers);
            set('atlas', 4, [n, 4 * n, n, 0]);
            set('curve', 4, [placement.radius, placement.line, placement.aspect, opacity / 255]);
            if (pass) {
                pipeline.set_uniform_1f(pipeline.get_uniform_location('hasCopy'), copy ? 1 : 0);
                pipeline.set_uniform_1f(pipeline.get_uniform_location('framed'),
                    this._look.some(corner => corner?.reach) ? 1 : 0);
                set('shadeMap', 2, [2 / placement.line, this._shade.get_height()]);
                set('sides', 4, sides);
                set('ends', 4, ends);
            }
            const node = Clutter.PipelineNode.new(pipeline);
            for (const {x, y, box, local, index} of tiles) {
                const s = index * n + box.x - x, t = box.y - y;
                node.add_texture_rectangle(new Clutter.ActorBox({x1: local[0], y1: local[1], x2: local[2], y2: local[3]}),
                    s / (4 * n), t / n, (s + box.width) / (4 * n), (t + box.height) / n);
            }
            return node;
        });
        nodes[0].add_child(nodes[1]);
        return nodes[0];
    }
});

export const PreviewCornersEffect = GObject.registerClass(
class PreviewCornersEffect extends WindowCornersEffect {
    _init({radius, bottomOnly = false, applies}) {
        super._init(windowCornerViews());
        this._previewRadius = radius;
        this._applies = applies;
        this.setLook(bottomOnly ? previewBottomLook : previewLook);
    }

    setRadius(radius) {
        if (radius === this._previewRadius)
            return;
        this._previewRadius = radius;
        if (this.get_actor())
            this.queue_repaint();
    }

    _mode() {
        // Ask on every paint: a window can gain or lose its margin without a new preview size.
        return !this._failed && this._frame.width > 0 && this._frame.height > 0 && (!this._applies || this._applies())
            ? 'copy' : 'plain';
    }

    vfunc_paint(node, paintContext) {
        const actor = this.get_actor();
        const {x1, y1, x2, y2} = actor.allocation;
        const width = x2 - x1, height = y2 - y1;
        if (!this._frame || width !== this._frame.width || height !== this._frame.height ||
            this._previewRadius !== this._radius) {
            const box = {x: 0, y: 0, width, height};
            this.setGeometry(box, box, this._previewRadius);
        }
        // A direct paint has no opacity override to identify the host to its clones.
        const alreadyPainting = paintingHosts.has(actor);
        paintingHosts.add(actor);
        try {
            super.vfunc_paint(node, paintContext);
        } finally {
            if (!alreadyPainting)
                paintingHosts.delete(actor);
        }
    }
});

export function previewCorners(monitorIndex, options, fallback) {
    const monitor = global.display.get_monitor_geometry(monitorIndex);
    const views = global.stage.peek_stage_views().filter(view => intersectRects(view.layout, monitor));
    return views.length && views.every(view => viewAllowed(view, viewColor(view), view.output_color_state))
        ? new PreviewCornersEffect(options) : fallback();
}
