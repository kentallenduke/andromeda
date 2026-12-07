import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

import * as LoginManager from 'resource:///org/gnome/shell/misc/loginManager.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {loadWallpaper, resolveWallpaperBlend, wallpaperIdentity, wallpaperSize, wallpaperSlideTimeout} from './wallpaper.js';
import {watchStockSlideshow, unwatchStockSlideshow, STOCK_WALLPAPER_URI} from './wallpaperSlides.js';
import {greeterDirectory, readGreeterTheme} from './greeterTheme.js';
import {decodeImage} from './widgets/imageData.js';
import {pixbufFromImage} from './widgets/imagePixbuf.js';

export const LOCK_SIGMA = 30;
export const DESKS_SIGMA = 17.8205;
// Keep 1/4 until hardware screenshots establish parity at 1/8 for sigma 30.
const REDUCTION = 4;
const MAX_ENTRIES = 16;
const MAX_BYTES = 64 * 1024 * 1024;

// Only immutable wallpaper pixels enter these passes. No stage framebuffer is read.
const KAWASE_DECLARATIONS = `
uniform float chromeos_half_x;
uniform float chromeos_half_y;
uniform int chromeos_upsample;
`;
const KAWASE_SOURCE = `
vec2 hp = vec2(chromeos_half_x, chromeos_half_y);
vec2 uv = cogl_tex_coord.st;
if (chromeos_upsample == 0) {
    cogl_texel = texture2D(cogl_sampler, uv) * 4.0;
    cogl_texel += texture2D(cogl_sampler, uv - hp);
    cogl_texel += texture2D(cogl_sampler, uv + hp);
    cogl_texel += texture2D(cogl_sampler, uv + vec2(hp.x, -hp.y));
    cogl_texel += texture2D(cogl_sampler, uv - vec2(hp.x, -hp.y));
    cogl_texel /= 8.0;
} else {
    cogl_texel = texture2D(cogl_sampler, uv + vec2(-hp.x * 2.0, 0.0));
    cogl_texel += texture2D(cogl_sampler, uv + vec2(-hp.x, hp.y)) * 2.0;
    cogl_texel += texture2D(cogl_sampler, uv + vec2(0.0, hp.y * 2.0));
    cogl_texel += texture2D(cogl_sampler, uv + vec2(hp.x, hp.y)) * 2.0;
    cogl_texel += texture2D(cogl_sampler, uv + vec2(hp.x * 2.0, 0.0));
    cogl_texel += texture2D(cogl_sampler, uv + vec2(hp.x, -hp.y)) * 2.0;
    cogl_texel += texture2D(cogl_sampler, uv + vec2(0.0, -hp.y * 2.0));
    cogl_texel += texture2D(cogl_sampler, uv + vec2(-hp.x, -hp.y)) * 2.0;
    cogl_texel /= 12.0;
}
`;
const GAUSSIAN_DECLARATIONS = `
uniform vec2 wallpaper_step;
uniform float wallpaper_sigma;
uniform int wallpaper_taps;
`;
// 214 taps to each side covers 3σ at Mutter's maximum 4× monitor and 4× St scales.
// GLSL ES 2.0 uses a static loop bound with a uniform early exit for the actual kernel.
const GAUSSIAN_SOURCE = `
vec4 sum = vec4(0.0);
float total = 0.0;
for (int i = 0; i <= 428; i++) {
    if (i > 2 * wallpaper_taps)
        break;
    float d = float(i - wallpaper_taps);
    float weight = exp(-0.5 * d * d / (wallpaper_sigma * wallpaper_sigma));
    sum += texture2D(cogl_sampler, cogl_tex_coord.st + d * wallpaper_step) * weight;
    total += weight;
}
cogl_texel = sum / total;
`;

function cogl() {
    return global.stage.context.get_backend().get_cogl_context();
}

function offscreen(width, height) {
    const texture = Cogl.Texture2D.new_with_size(cogl(), width, height);
    const framebuffer = Cogl.Offscreen.new_with_texture(texture);
    framebuffer.allocate();
    framebuffer.orthographic(0, 0, width, height, -1, 1);
    framebuffer.clear4f(Cogl.BufferBit.COLOR, 0, 0, 0, 0);
    return {texture, framebuffer, width, height};
}

function texturePipeline(texture) {
    const pipeline = Cogl.Pipeline.new(cogl());
    pipeline.set_layer_texture(0, texture);
    pipeline.set_layer_filters(0, Cogl.PipelineFilter.LINEAR, Cogl.PipelineFilter.LINEAR);
    pipeline.set_layer_wrap_mode(0, Cogl.PipelineWrapMode.CLAMP_TO_EDGE);
    return pipeline;
}

// Cogl caches compiled programs by snippet identity, so every pipeline shares these and they
// live for the module's lifetime (also across session-mode disables): evicting or clearing
// them recompiled shaders and triggered Cogl's program-cache warning.
const snippets = new Map();
function sharedSnippet(key, create) {
    if (!snippets.has(key)) {
        snippets.set(key, create());
    }
    return snippets.get(key);
}

// Keep the shader state on a shared ancestor across blur jobs. Only the copies
// carry actual wallpaper textures.
const filterTemplates = new Map();
function filterPipeline(texture, declarations, source) {
    let template = filterTemplates.get(source);
    if (!template) {
        template = texturePipeline(Cogl.Texture2D.new_with_size(cogl(), 1, 1));
        const snippet = sharedSnippet(source, () => {
            const snippet = Cogl.Snippet.new(Cogl.SnippetHook.TEXTURE_LOOKUP, declarations, null);
            snippet.set_replace(source);
            return snippet;
        });
        template.add_layer_snippet(0, snippet);
        // Replace opaque wallpaper pixels so stale levels never show through.
        template.set_blend('RGBA = ADD(SRC_COLOR, 0)');
        filterTemplates.set(source, template);
    }
    const pipeline = template.copy();
    pipeline.set_layer_texture(0, texture);
    return pipeline;
}

// A pass that draws `source` into another level, sampling around its half pixel.
function kawasePipeline(source, offset, upsample) {
    const pipeline = filterPipeline(source.texture, KAWASE_DECLARATIONS, KAWASE_SOURCE);
    pipeline.set_uniform_1f(pipeline.get_uniform_location('chromeos_half_x'),
        offset * 0.5 / source.width);
    pipeline.set_uniform_1f(pipeline.get_uniform_location('chromeos_half_y'),
        offset * 0.5 / source.height);
    pipeline.set_uniform_1i(pipeline.get_uniform_location('chromeos_upsample'), Number(upsample));
    return pipeline;
}

// Each pass is flushed before the next reads it; the up passes write back into levels the down
// passes read, which Cogl's journals would otherwise see as a dependency cycle.
function drawInto(target, pipeline) {
    target.framebuffer.draw_textured_rectangle(pipeline, 0, 0, target.width, target.height,
        0, 0, 1, 1);
    target.framebuffer.flush();
}

const MASK_DECLARATIONS = `
uniform vec2 wallpaper_size;
uniform vec2 wallpaper_origin;
uniform vec2 wallpaper_extent;
uniform vec4 wallpaper_radii;
`;
const MASK_SOURCE = `
vec2 point = (cogl_tex_coord_in[0].st - wallpaper_origin) / wallpaper_extent * wallpaper_size;
vec2 half_size = wallpaper_size * 0.5;
point -= half_size;
float radius = point.y < 0.0
    ? (point.x < 0.0 ? wallpaper_radii.x : wallpaper_radii.y)
    : (point.x < 0.0 ? wallpaper_radii.w : wallpaper_radii.z);
vec2 q = abs(point) - half_size + vec2(radius);
float distance = length(max(q, vec2(0.0))) + min(max(q.x, q.y), 0.0) - radius;
cogl_color_out *= clamp(0.5 - distance, 0.0, 1.0);
`;

function color(value) {
    const [valid, parsed] = Cogl.Color.from_string(value);
    if (valid)
        return parsed;
    const black = new Cogl.Color();
    black.init_from_4f(0, 0, 0, 1);
    return black;
}

// Match Mutter's placement in stage coordinates, before reducing the monitor crop.
function placement(input, monitor, image) {
    const screen = input.screen;
    let width = monitor.width, height = monitor.height;
    const mode = input.options;
    if (mode === 'centered') {
        width = image.width / monitor.scale;
        height = image.height / monitor.scale;
    } else if (mode === 'wallpaper') {
        return {x: screen.x - monitor.x + Math.trunc((screen.width - image.width) / 2),
            y: screen.y - monitor.y + Math.trunc((screen.height - image.height) / 2),
            width: image.width, height: image.height, repeat: true};
    } else if (mode === 'spanned') {
        return {x: screen.x - monitor.x, y: screen.y - monitor.y,
            width: screen.width, height: screen.height};
    } else if (mode !== 'stretched') {
        const ratio = (mode === 'scaled' ? Math.min : Math.max)(
            monitor.width / image.width, monitor.height / image.height);
        width = image.width * ratio;
        height = image.height * ratio;
    }
    return {x: (monitor.width - width) / 2, y: (monitor.height - height) / 2, width, height};
}

function renderCrop(target, input, monitor, pixbuf, image) {
    const primary = color(input.primary), secondary = color(input.secondary);
    const background = Cogl.Pipeline.new(cogl());
    // A layer supplies coordinates to the gradient snippet even for a solid fill.
    background.set_layer_texture(0, Cogl.Texture2D.new_with_size(cogl(), 1, 1));
    background.set_layer_combine(0, 'RGBA = REPLACE(PREVIOUS)');
    background.set_color(primary);
    if (input.shading !== 'solid') {
        const snippet = sharedSnippet('gradient', () => Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT,
            'uniform vec4 wallpaper_secondary; uniform float wallpaper_horizontal;', `
            float p = mix(cogl_tex_coord_in[0].t, cogl_tex_coord_in[0].s, wallpaper_horizontal);
            // Mutter stretches a two-texel gradient: flat ends, ramp between texel centers.
            p = clamp(2.0 * p - 0.5, 0.0, 1.0);
            cogl_color_out = mix(cogl_color_out, wallpaper_secondary, p);`));
        background.add_snippet(snippet);
        background.set_uniform_float(background.get_uniform_location('wallpaper_secondary'), 4, 1,
            [secondary.red / 255, secondary.green / 255, secondary.blue / 255, 1]);
        background.set_uniform_1f(background.get_uniform_location('wallpaper_horizontal'),
            input.shading === 'horizontal' ? 1 : 0);
    }
    drawInto(target, background);
    if (!pixbuf && !input.content)
        return;
    let content = input.content;
    if (content) {
        const texture = content.get_texture();
        image = {width: texture.get_width(), height: texture.get_height()};
    } else {
        // Native dimensions are before EXIF orientation; the shared decode is oriented.
        if ((image.width > image.height) !== (pixbuf.width > pixbuf.height))
            image = {width: image.height, height: image.width};
        content = St.ImageContent.new_with_preferred_size(pixbuf.width, pixbuf.height);
        if (!content.set_bytes(cogl(), pixbuf.read_pixel_bytes(),
            pixbuf.has_alpha ? Cogl.PixelFormat.RGBA_8888 : Cogl.PixelFormat.RGB_888,
            pixbuf.width, pixbuf.height, pixbuf.rowstride))
            return;
    }
    const pipeline = texturePipeline(content.get_texture());
    const p = placement(input, monitor, image);
    if (p.repeat)
        pipeline.set_layer_wrap_mode(0, Cogl.PipelineWrapMode.REPEAT);
    // Clip to the actual image for centered/scaled modes so the exposed colors remain.
    const x1 = p.repeat ? 0 : Math.max(0, p.x), y1 = p.repeat ? 0 : Math.max(0, p.y);
    const x2 = p.repeat ? monitor.width : Math.min(monitor.width, p.x + p.width);
    const y2 = p.repeat ? monitor.height : Math.min(monitor.height, p.y + p.height);
    if (x2 > x1 && y2 > y1) {
        target.framebuffer.draw_textured_rectangle(pipeline,
            x1 / monitor.width * target.width, y1 / monitor.height * target.height,
            x2 / monitor.width * target.width, y2 / monitor.height * target.height,
            (x1 - p.x) / p.width, (y1 - p.y) / p.height,
            (x2 - p.x) / p.width, (y2 - p.y) / p.height);
        target.framebuffer.flush();
    }
}

function prepare(entry, input, pixbuf, image) {
    const target = offscreen(entry.width, entry.height);
    renderCrop(target, input, entry.monitor, pixbuf, image);
    const sigma = entry.sigma * entry.monitor.scale / entry.reduction;
    if (entry.strength === DESKS_SIGMA) {
        const taps = Math.ceil(3 * sigma);
        const intermediate = offscreen(entry.width, entry.height);
        for (const [source, destination, step] of [[target, intermediate, [1 / entry.width, 0]],
            [intermediate, target, [0, 1 / entry.height]]]) {
            const pipeline = filterPipeline(source.texture, GAUSSIAN_DECLARATIONS, GAUSSIAN_SOURCE);
            pipeline.set_uniform_float(pipeline.get_uniform_location('wallpaper_step'), 2, 1, step);
            pipeline.set_uniform_1f(pipeline.get_uniform_location('wallpaper_sigma'), sigma);
            pipeline.set_uniform_1i(pipeline.get_uniform_location('wallpaper_taps'), taps);
            drawInto(destination, pipeline);
        }
        return target.texture;
    }
    // Same dual Kawase kernel as the former rounded blur, evaluated once at reduced size.
    const levels = Math.max(1, Math.min(6, Math.floor(Math.log2(Math.max(2, sigma / 1.5)))));
    // Preserve the old kernel's footprint as levels disappear at reduced resolution.
    // Downsample variance is offset²/8, upsample variance offset²/3, in source pixels.
    const variance = (count, last) => {
        let value = 0;
        for (let i = 0; i < count; i++)
            value += 4 ** i / 8;
        for (let i = count; i > last; i--)
            value += 4 ** i / 3;
        return value;
    };
    const fullSigma = entry.sigma * entry.monitor.scale;
    const fullLevels = Math.max(1, Math.min(6, Math.floor(Math.log2(Math.max(2, fullSigma / 1.5)))));
    const fullOffset = Math.max(1, fullSigma / 2 ** fullLevels);
    const offset = fullOffset * Math.sqrt(variance(fullLevels, 1) /
        (variance(levels, 0) * entry.reduction ** 2));
    const chain = [target];
    for (let i = 0; i < levels; i++) {
        const source = chain.at(-1);
        const next = offscreen(Math.max(1, Math.ceil(source.width / 2)),
            Math.max(1, Math.ceil(source.height / 2)));
        drawInto(next, kawasePipeline(source, offset, false));
        chain.push(next);
    }
    // Keep the prepared result at quarter resolution; all intermediates die here.
    for (let i = chain.length - 1; i > 0; i--)
        drawInto(chain[i - 1], kawasePipeline(chain[i], offset, true));
    return target.texture;
}

class WallpaperBlurCache {
    constructor() {
        this._enabled = false;
        this._clients = new Set();
        this._entries = new Map();
        this._files = new Map();
        this._description = null;
        this._idle = this._slideSource = this._stepSource = 0;
        this._preparations = this._invalidations = 0;
    }

    enable() {
        this._enabled = true;
        this._lockReduction = GLib.getenv('PROBE_OUT') && GLib.getenv('PROBE_BLUR_REDUCTION') === '8' ? 8 : REDUCTION;
        this._settings = new Gio.Settings({schema_id: 'org.gnome.desktop.background'});
        this._interface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        this._theme = St.ThemeContext.get_for_stage(global.stage);
        this._settings.connectObject('changed', () => this.invalidate(), this);
        this._interface.connectObject('changed::color-scheme', () => this.invalidate(), this);
        watchStockSlideshow(this, () => {
            const dark = this._interface.get_string('color-scheme') === 'prefer-dark';
            if (this._settings.get_string(dark ? 'picture-uri-dark' : 'picture-uri') === STOCK_WALLPAPER_URI)
                this.invalidate();
        });
        this._theme.connectObject('notify::scale-factor', () => this.invalidate(), this);
        Main.layoutManager.connectObject('monitors-changed', () => this.invalidate(), this);
        // GLib timeouts use monotonic time, which stops during suspend: a slideshow
        // that moved while asleep must be sampled again on resume.
        this._loginManager = LoginManager.getLoginManager();
        this._loginManager.connectObject('prepare-for-sleep', (_manager, aboutToSuspend) => {
            if (!aboutToSuspend && (this._slideSource || this._stepSource))
                this.invalidate();
        }, this);
        this._cancellable = new Gio.Cancellable();
    }

    _watch(file, directory = false) {
        const uri = file.get_uri();
        if (this._files.has(uri))
            return;
        try {
            const monitor = directory
                ? file.monitor_directory(Gio.FileMonitorFlags.NONE, this._cancellable)
                : file.monitor_file(Gio.FileMonitorFlags.NONE, this._cancellable);
            monitor.connectObject('changed', () => this.invalidate(), this);
            this._files.set(uri, monitor);
        } catch {
            // A missing greeter export uses a solid color; its parent is watched below.
        }
    }

    invalidate() {
        if (!this._enabled || this._idle)
            return;
        this._clearSlideSources();
        // File/monitor signals can arrive during actor mapping or allocation.
        this._idle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._idle = 0;
            this._invalidations++;
            this._cancellable.cancel();
            this._cancellable = new Gio.Cancellable();
            for (const monitor of this._files.values()) {
                monitor.disconnectObject(this);
                monitor.cancel();
            }
            this._files.clear();
            this._description = null;
            for (const client of this._clients)
                client.refresh();
            return GLib.SOURCE_REMOVE;
        });
    }

    monitors(index) {
        return Main.layoutManager.monitors.flatMap((m, i) => index === null || index === i
            ? [{x: m.x, y: m.y, width: m.width, height: m.height,
                scale: global.display.get_monitor_scale(i), index: i}] : []);
    }

    describe() {
        this._description ??= this._describe(this._cancellable);
        return this._description;
    }

    removeClient(client) {
        if (!this._clients.delete(client) || this._clients.size || !this._enabled)
            return;
        this.invalidate();
    }

    _clearSlideSources() {
        for (const id of [this._slideSource, this._stepSource]) {
            if (id)
                GLib.source_remove(id);
        }
        this._slideSource = this._stepSource = 0;
    }

    _startTransition(input) {
        const {transitionEnd, transitionDuration} = input;
        const sampleProgress = () => {
            const remaining = transitionEnd - GLib.get_real_time() / 1000000;
            if (remaining <= 0 || remaining > transitionDuration)
                return false;
            input.progress = 1 - remaining / transitionDuration;
            return true;
        };
        if (!sampleProgress()) {
            this.invalidate();
            return;
        }
        // Match background.js's 255 / 4 opacity steps.
        const delay = Math.ceil(Math.max(1, transitionDuration / 63.75) * 1000);
        this._stepSource = GLib.timeout_add(GLib.PRIORITY_DEFAULT, Math.min(GLib.MAXUINT32, delay), () => {
            if (!sampleProgress()) {
                this._stepSource = 0;
                this.invalidate();
                return GLib.SOURCE_REMOVE;
            }
            for (const client of this._clients)
                client.get_actor()?.queue_redraw();
            return GLib.SOURCE_CONTINUE;
        });
    }

    async _describe(cancellable) {
        const settings = this._settings;
        const greeter = Main.sessionMode.currentMode === 'gdm';
        const dark = this._interface.get_string('color-scheme') === 'prefer-dark';
        const input = {options: greeter ? 'zoom' : settings.get_string('picture-options'),
            primary: greeter ? '#2e3436' : settings.get_string('primary-color'),
            secondary: settings.get_string('secondary-color'),
            shading: greeter ? 'solid' : settings.get_string('color-shading-type'),
            from: null, progress: 1, transitionEnd: null};
        const monitors = this.monitors(null);
        const x = Math.min(...monitors.map(m => m.x)), y = Math.min(...monitors.map(m => m.y));
        input.screen = {x, y, width: Math.max(...monitors.map(m => m.x + m.width)) - x,
            height: Math.max(...monitors.map(m => m.y + m.height)) - y};
        let file;
        if (greeter) {
            const directory = greeterDirectory();
            this._watch(Gio.File.new_for_path(directory), true);
            this._watch(Gio.File.new_for_path(`${directory}/palette.json`));
            file = readGreeterTheme(directory).wallpaper;
        } else {
            const uri = settings.get_string(dark ? 'picture-uri-dark' : 'picture-uri');
            if (uri)
                file = Gio.File.new_for_uri(uri);
        }
        input.greeter = greeter;
        input.identity = [file?.get_uri() ?? '', null];
        if (!file || input.options === 'none')
            return input;
        this._watch(file);
        try {
            const blend = await resolveWallpaperBlend(file, cancellable, boundary => {
                if (this._clients.size && !this._idle && !this._slideSource)
                    this._slideSource = wallpaperSlideTimeout(boundary, () => {
                        this._slideSource = 0;
                        this.invalidate();
                    });
            });
            if (!blend || cancellable.is_cancelled())
                return input;
            if (!blend.file.equal(file))
                this._watch(blend.file);
            if (blend.from)
                this._watch(blend.from);
            const fileIdentity = await wallpaperIdentity(blend.file, cancellable);
            input.file = blend.file;
            input.identity = fileIdentity;
            if (blend.from) {
                const fromIdentity = await wallpaperIdentity(blend.from, cancellable);
                Object.assign(input, blend, {identity: [fileIdentity, fromIdentity], fileIdentity, fromIdentity});
                if (this._clients.size && !this._idle && !cancellable.is_cancelled())
                    this._startTransition(input);
            }
        } catch (e) {
            if (!cancellable.is_cancelled() && !e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
                console.warn(`andromeda wallpaper blur: ${e.message}`);
        }
        return input;
    }

    key(input, monitor, strength) {
        const sigma = strength * (strength === DESKS_SIGMA ? this._theme.scale_factor : 1);
        const reduction = strength === LOCK_SIGMA ? this._lockReduction : REDUCTION;
        return JSON.stringify([input.identity, input.options, input.primary, input.secondary,
            input.shading, input.screen, monitor, this._theme.scale_factor, sigma, reduction,
            input.sourceUri]);
    }

    acquire(input, monitor, strength, client) {
        const key = this.key(input, monitor, strength);
        let entry = this._entries.get(key);
        if (entry) {
            entry.clients.add(client);
            return entry;
        }
        const sigma = strength * (strength === DESKS_SIGMA ? this._theme.scale_factor : 1);
        const reduction = strength === LOCK_SIGMA ? this._lockReduction : REDUCTION;
        const width = Math.max(1, Math.ceil(monitor.width * monitor.scale / reduction));
        const height = Math.max(1, Math.ceil(monitor.height * monitor.scale / reduction));
        // Reserve the entire pass chain before starting, including integer rounding.
        const bytes = Math.ceil(width * height * 4 * (strength === DESKS_SIGMA ? 2 : 1.5)) + 4096;
        if (this._entries.size >= MAX_ENTRIES || this.stats.bytes + bytes > MAX_BYTES)
            return null;
        entry = {key, monitor, strength, sigma, reduction, width, height, bytes, clients: new Set([client]),
            texture: null, source: 0, cancellable: new Gio.Cancellable()};
        entry.ready = new Promise(resolve => (entry.resolve = resolve));
        this._entries.set(key, entry);
        this._prepare(entry, input);
        return entry;
    }

    async _prepare(entry, input) {
        const {file} = input;
        const {cancellable} = entry;
        let pixbuf = null, image = null;
        if (file && !input.content) {
            try {
                if (input.greeter) {
                    pixbuf = pixbufFromImage(await decodeImage(file, 1024, cancellable, {mode: 'greeter-shrink'}));
                } else {
                    [pixbuf, image] = await Promise.all([
                        loadWallpaper(file.get_uri(), cancellable),
                        ['centered', 'wallpaper'].includes(input.options)
                            ? wallpaperSize(file, cancellable) : Promise.resolve(null),
                    ]);
                }
            } catch (e) {
                if (!cancellable.is_cancelled())
                    console.warn(`andromeda wallpaper blur decode: ${e.message}`);
            }
        }
        if (cancellable.is_cancelled())
            return;
        entry.source = GLib.idle_add(GLib.PRIORITY_LOW, () => {
            entry.source = 0;
            try {
                this._prepareTexture(entry, input, pixbuf, image ?? pixbuf);
            } catch (e) {
                console.warn(`andromeda wallpaper blur preparation: ${e.message}`);
            }
            entry.resolve(!!entry.texture);
            return GLib.SOURCE_REMOVE;
        });
    }

    _prepareTexture(entry, input, pixbuf, image) {
        entry.texture = prepare(entry, input, pixbuf, image);
        this._preparations++;
        entry.bytes = entry.width * entry.height * 4;
        for (const client of entry.clients)
            client.get_actor()?.queue_redraw();
    }

    release(entry, client) {
        entry.clients.delete(client);
        if (entry.clients.size)
            return;
        entry.cancellable.cancel();
        if (entry.source)
            GLib.source_remove(entry.source);
        entry.source = 0;
        entry.resolve(false);
        entry.texture = null;
        this._entries.delete(entry.key);
    }

    get stats() {
        const entries = [...this._entries.values()];
        return {preparations: this._preparations, captures: 0, invalidations: this._invalidations,
            lockReduction: this._lockReduction,
            entries: entries.length, consumers: this._clients.size,
            references: entries.reduce((sum, e) => sum + e.clients.size, 0),
            bytes: entries.reduce((sum, e) => sum + e.bytes, 0),
            pending: entries.filter(e => !e.texture).length,
            sources: [this._idle, this._slideSource, this._stepSource].filter(Boolean).length +
                entries.filter(e => e.source).length,
            watches: this._files.size, maxEntries: MAX_ENTRIES, maxBytes: MAX_BYTES,
            textures: entries.map(e => ({key: e.key, sigma: e.sigma, width: e.width, height: e.height,
                reduction: e.reduction, monitorIndex: e.monitor.index,
                ready: !!e.texture, references: e.clients.size}))};
    }

    disable() {
        this._enabled = false;
        this._cancellable?.cancel();
        if (this._idle)
            GLib.source_remove(this._idle);
        this._idle = 0;
        this._clearSlideSources();
        for (const client of this._clients) {
            if (client._signalActor)
                removeWallpaperBlur(client._signalActor);
            else
                client.release();
        }
        this._clients.clear();
        filterTemplates.clear();
        for (const monitor of this._files.values()) {
            monitor.disconnectObject(this);
            monitor.cancel();
        }
        this._files.clear();
        this._description = null;
        this._settings?.disconnectObject(this);
        this._interface?.disconnectObject(this);
        this._theme?.disconnectObject(this);
        this._loginManager?.disconnectObject(this);
        unwatchStockSlideshow(this);
        this._loginManager = null;
        Main.layoutManager.disconnectObject(this);
        this._settings = this._interface = this._theme = this._cancellable = null;
    }
}

export const wallpaperBlur = new WallpaperBlurCache();

const WallpaperBlurEffect = GObject.registerClass(
class WallpaperBlurEffect extends Clutter.Effect {
    constructor({sigma = LOCK_SIGMA, monitorIndex = null, opacity = 1, brightness = 1} = {}) {
        super();
        this._strength = sigma;
        this._monitorIndex = monitorIndex;
        this._opacity = opacity;
        this._brightness = brightness;
        this._serial = 0;
        this._samples = [];
        this._device = null;
        this._source = null;
        this._mix = 0;
    }

    get sigma() {
        return this._strength * (this._strength === DESKS_SIGMA
            ? St.ThemeContext.get_for_stage(global.stage).scale_factor : 1);
    }

    get opacity() { return this._opacity; }
    set opacity(value) {
        if (this._opacity === value)
            return;
        this._opacity = value;
        this.get_actor()?.queue_redraw();
    }

    get brightness() { return this._brightness; }
    set brightness(value) {
        if (this._brightness === value)
            return;
        this._brightness = value;
        this.get_actor()?.queue_redraw();
    }

    vfunc_set_actor(actor) {
        this._signalActor?.disconnectObject(this);
        this._signalActor = null;
        this.release();
        wallpaperBlur.removeClient(this);
        super.vfunc_set_actor(actor);
        if (actor && wallpaperBlur._enabled) {
            wallpaperBlur._clients.add(this);
            this._signalActor = actor;
            actor.connectObject('destroy', () => {
                this._signalActor = null;
                this.release();
                wallpaperBlur.removeClient(this);
            }, this);
            this.refresh();
        }
    }

    release() {
        this._serial++;
        this._refreshing = false;
        for (const entry of new Set([...this._samples, ...this._sharedFallback ?? []].map(sample => sample.entry)))
            wallpaperBlur.release(entry, this);
        this._samples = [];
        this._sharedFallback = [];
        this._device = null;
    }

    // A null source uses the device wallpaper. Undefined means no second source.
    setSources(source, incoming = undefined, prepared = []) {
        const previous = this._prepared ?? [];
        if (source !== this._source || incoming !== this._incoming ||
            prepared.length !== previous.length || prepared.some((item, i) => item !== previous[i])) {
            if (source !== this._source || incoming !== this._incoming)
                this.mix = 0;
            this._source = source;
            this._incoming = incoming;
            this._prepared = prepared;
            this.refresh();
        }
        return this.whenSourceReady(incoming === undefined ? source : incoming);
    }

    sourceReady(source) {
        const samples = this._paintSamples(source);
        return samples.length > 0 && samples.length === this._sampleCount(source) &&
            samples.every(({entry}) => !!entry.texture);
    }

    _sampleCount(source) {
        return this._monitorCount * (source === null && this._device?.from ? 2 : 1);
    }

    _paintSamples(source) {
        const samples = this._samples.filter(sample => sample.source === source);
        if (source !== null || !this._sharedFallback?.length)
            return samples;
        const ready = samples.filter(({entry}) => entry.texture);
        return [...this._sharedFallback.filter(({monitor}) =>
            !ready.some(({entry, overlay}) => !overlay && entry.monitor.index === monitor.index)), ...ready];
    }

    async whenSourceReady(source) {
        let refreshed;
        do {
            refreshed = this._ready;
            await refreshed;
        } while (refreshed !== this._ready);
        const samples = this._samples.filter(sample => sample.source === source);
        return samples.length > 0 && samples.length === this._sampleCount(source) &&
            (await Promise.all(samples.map(({entry}) => entry.ready))).every(Boolean);
    }

    set mix(value) {
        if (this._mix === value)
            return;
        this._mix = value;
        this.get_actor()?.queue_redraw();
    }

    refresh() {
        const serial = ++this._serial;
        this._refreshing = true;
        const monitors = wallpaperBlur.monitors(this._monitorIndex);
        this._monitorCount = monitors.length;
        if (!monitors.length) {
            this.release();
            this._ready = Promise.resolve(false);
            return;
        }
        this._ready = wallpaperBlur.describe()
            .then(device => {
                if (serial !== this._serial || !wallpaperBlur._enabled)
                    return false;
                const sources = [...new Set([this._source, this._incoming, ...this._prepared ?? []])]
                    .filter(source => source !== undefined);
                const deviceInputs = device.from
                    ? [{...device, file: device.from, identity: device.fromIdentity}, {...device, identity: device.fileIdentity}]
                    : [device];
                const wanted = sources.flatMap(source => {
                    const inputs = source ? [{...device, file: source.file, identity: source.identity,
                        sourceUri: source.file.get_uri(), content: source.content}] : deviceInputs;
                    return inputs.flatMap((input, i) => monitors.map(monitor =>
                        ({source, input, monitor, overlay: i === 1, key: wallpaperBlur.key(input, monitor, this._strength)})));
                });
                const keys = new Set(wanted.map(({key}) => key));
                const previous = [...this._sharedFallback ?? [], ...this._samples];
                // Keep the startup blur usable while a resize prepares a new device sample.
                const shared = previous.filter(({source, entry}) => source === null && entry.texture);
                const replacements = wanted.filter(({source, overlay}) => source === null && !overlay);
                this._sharedFallback = this._prepared?.includes(null) && shared.length
                    ? replacements.flatMap(({monitor, key}) => {
                        if (shared.some(({entry}) => entry.key === key))
                            return [];
                        const sample = shared.findLast(item => (item.monitor ?? item.entry.monitor).index === monitor.index) ??
                            shared.at(-1);
                        return [{...sample, monitor, overlay: false}];
                    }) : [];
                const retainedKeys = new Set([...keys, ...this._sharedFallback.map(({entry}) => entry.key)]);
                // Keep the existing reference/pipeline when an event didn't change identity.
                // This also avoids a second preparation for changes-done-hint after changed.
                for (const entry of new Set(previous.map(sample => sample.entry))) {
                    if (!retainedKeys.has(entry.key))
                        wallpaperBlur.release(entry, this);
                }
                this._samples = wanted.flatMap(({source, input, monitor, key, overlay}) => {
                    const retained = previous.find(({entry}) => entry.key === key);
                    const entry = retained?.entry ?? wallpaperBlur.acquire(input, monitor, this._strength, this);
                    return entry ? [{source, entry, overlay, pipeline: retained?.pipeline ?? null}] : [];
                });
                this._device = device;
                if (this._sharedFallback.length) {
                    const entries = this._samples.filter(({source}) => source === null).map(({entry}) => entry);
                    void Promise.all(entries.map(entry => entry.ready)).then(results => {
                        if (serial !== this._serial || results.length !== this._sampleCount(null) || !results.every(Boolean))
                            return;
                        for (const entry of new Set(this._sharedFallback.map(sample => sample.entry))) {
                            if (!this._samples.some(sample => sample.entry === entry))
                                wallpaperBlur.release(entry, this);
                        }
                        this._sharedFallback = [];
                    });
                }
                this._refreshing = false;
                this.get_actor()?.queue_redraw();
                return true;
            }).catch(e => {
                if (serial === this._serial && wallpaperBlur._enabled) {
                    this._refreshing = false;
                    console.warn(`andromeda wallpaper blur: ${e.message}`);
                }
                return false;
            });
    }

    vfunc_paint_node(node) {
        const actor = this.get_actor();
        const [width, height] = actor.get_size();
        const [x, y] = actor.get_transformed_position();
        const [tw, th] = actor.get_transformed_size();
        if (this._opacity > 0 && width > 0 && height > 0 && tw > 0 && th > 0) {
            const sources = this._incoming === undefined || this._incoming === this._source
                ? [this._source] : [this._source, this._incoming];
            const samples = this._incoming === undefined && !this._prepared?.length
                ? this._samples : sources.flatMap(source => this._paintSamples(source));
            for (const sample of samples) {
                const roleMix = sample.source === this._source ? 1 : sample.source === this._incoming ? this._mix : 0;
                let alpha = actor.get_paint_opacity() / 255 * this._opacity * roleMix;
                if (sample.overlay) {
                    alpha *= this._device.progress;
                } else if (sample.source === null && this._device.from) {
                    const progress = this._device.progress;
                    const toAlpha = alpha * progress;
                    if (toAlpha >= 1)
                        continue;
                    // Premultiplied over: fromAlpha * (1 - toAlpha) = alpha * (1 - progress).
                    alpha = alpha * (1 - progress) / (1 - toAlpha);
                }
                if (alpha <= 0)
                    continue;
                const {entry} = sample;
                const m = sample.monitor ?? entry.monitor;
                const left = Math.max(x, m.x), top = Math.max(y, m.y);
                const right = Math.min(x + tw, m.x + m.width), bottom = Math.min(y + th, m.y + m.height);
                if (!entry.texture || right <= left || bottom <= top)
                    continue;
                if (!sample.pipeline) {
                    sample.pipeline = texturePipeline(entry.texture);
                    sample.pipeline.add_snippet(sharedSnippet(MASK_SOURCE, () =>
                        Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT, MASK_DECLARATIONS, MASK_SOURCE)));
                }
                const pipeline = sample.pipeline;
                const uniform = (name, values) => pipeline.set_uniform_float(
                    pipeline.get_uniform_location(name), values.length, 1, values);
                uniform('wallpaper_size', [width, height]);
                uniform('wallpaper_origin', [(x - m.x) / m.width, (y - m.y) / m.height]);
                uniform('wallpaper_extent', [tw / m.width, th / m.height]);
                const theme = actor.get_theme_node?.();
                uniform('wallpaper_radii', [St.Corner.TOPLEFT, St.Corner.TOPRIGHT,
                    St.Corner.BOTTOMRIGHT, St.Corner.BOTTOMLEFT].map(corner =>
                    Math.min(theme?.get_border_radius(corner) ?? 0, width / 2, height / 2)));
                const tint = new Cogl.Color();
                tint.init_from_4f(alpha * this._brightness, alpha * this._brightness,
                    alpha * this._brightness, alpha);
                pipeline.set_color(tint);
                const draw = Clutter.PipelineNode.new(pipeline);
                node.add_child(draw);
                draw.add_texture_rectangle(new Clutter.ActorBox({x1: (left - x) / tw * width,
                    y1: (top - y) / th * height, x2: (right - x) / tw * width, y2: (bottom - y) / th * height}),
                (left - m.x) / m.width, (top - m.y) / m.height,
                (right - m.x) / m.width, (bottom - m.y) / m.height);
            }
        }
        node.add_child(new Clutter.ActorNode(actor, -1));
    }
});

export function addWallpaperBlur(actor, params = {}) {
    let effect = actor.get_effect('chromeos-blur');
    if (!effect) {
        effect = new WallpaperBlurEffect(params);
        actor.add_effect_with_name('chromeos-blur', effect);
        actor.add_style_class_name('chromeos-blur');
    }
    return effect;
}

export function removeWallpaperBlur(actor) {
    const effect = actor.get_effect('chromeos-blur');
    if (effect) {
        actor.disconnectObject(effect);
        actor.remove_effect(effect);
    }
    actor.remove_style_class_name('chromeos-blur');
}

