import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import Gio from 'gi://Gio';
import GdkPixbuf from 'gi://GdkPixbuf';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {DARK_GLASS_CLASS} from './darkGlass.js';
import {wantsLightClass, connectShellStyle, disconnectShellStyle} from './shellStyle.js';
import {io} from './desktopStore.js';
import {cancelImage, decodeImage} from './widgets/imageData.js';
import {pixbufFromImage, streamPixbufFallback, withImageFallback} from './widgets/imagePixbuf.js';
import {appIcon} from './appIconOverrides.js';
import {currentApp, watchAppIdentity} from './appIdentity.js';
import {DeskIcon, deferIconScale} from './deskIcon.js';
import {generateIconShapeMask, iconShapeRadii} from './iconShapeGeometry.js';
import {generateThemedMask} from './themedGlyph.js';
import {bundledGlyph, findChromiumMonochrome, isDeveloperIcon, isWebApp, lawnicon, shippedThemedIcon, solidIcon, themedIconNames, tracesWell} from './themedIconLookup.js';
import {packIcon} from './themedIconPack.js';

// Shared by the desktop, drawer, taskbar, overflow and drag actors. Completed
// classifications and colour-independent glyph masks retain no pixbufs or textures.
const cache = new Map();
const symbolicKeys = new Set(); // Classified icons that St draws in the plate's dark ink.
const requests = new Map();
const views = new Set();
const surfaces = new Set();
let circlesEnabled = true;
let iconShape = 'circle';
let themedEnabled = false;
let themedDrawer = false;
const shapeMasks = new Map();
const shapeContents = new Map();
const MASK_STYLE = 'background-color: transparent;';
const glyphCache = new Map();
const maskCache = new Map();
const glyphRequests = new Map();
let iconTheme = null;
let themeChangedId = 0;
let themeIdle = 0;
let monitorsChangedId = 0;

function effectiveKind(kind) {
    if (!circlesEnabled)
        return 'full';
    return iconShape === 'circle' ? kind : 'plate';
}

function iconShare(kind) {
    if (!circlesEnabled)
        return 0.85;
    return effectiveKind(kind) === 'full' ? 1 : 0.7;
}

export function setIconCircles(enabled) {
    if (circlesEnabled === enabled)
        return;
    circlesEnabled = enabled;
    for (const surface of surfaces)
        surface._syncShape();
    for (const view of views)
        view._syncKind();
}

export function setIconShape(shape) {
    if (iconShape === shape)
        return;
    const wasCircle = iconShape === 'circle';
    iconShape = shape;
    for (const surface of surfaces)
        surface._syncShape();
    if (circlesEnabled && wasCircle !== (shape === 'circle')) {
        for (const view of views) {
            if (view.kind === 'full')
                view._syncKind();
        }
    }
}

export function setThemedIcons(enabled, drawer) {
    if (themedEnabled === enabled && themedDrawer === drawer)
        return;
    const enabledChanged = themedEnabled !== enabled;
    themedEnabled = enabled;
    themedDrawer = drawer;
    for (const view of views) {
        if (view._themable && (enabledChanged || view._drawer)) {
            view._syncKind();
            view._plate.queue_redraw();
        }
    }
}

function wantsGlyph(view) {
    return view._themable && themedEnabled && circlesEnabled && (themedDrawer || !view._drawer);
}

// The downloaded icon pack changed. Each view keeps its glyph until the new one is ready.
export function reloadThemedGlyphs() {
    glyphCache.clear();
    const themed = [...views].filter(wantsGlyph);
    themed.forEach(releaseGlyph);
    themed.forEach(queueGlyph);
}

function cancelGlyphRequest(request) {
    if (request.idle)
        GLib.source_remove(request.idle);
    cancelImage(request.cancellable);
    request.views.clear();
}

function releaseGlyph(view) {
    const request = glyphRequests.get(view._glyphKey);
    if (request) {
        request.views.delete(view);
        if (!request.views.size) {
            cancelGlyphRequest(request);
            glyphRequests.delete(view._glyphKey);
        }
    }
    view._glyphKey = null;
}

function physicalScale(deviceScale, themeContext) {
    // The monitor's device scale is already physical pixels per logical pixel;
    // use it in place of the integer St scale, just as the color raster does.
    // Desktop views have no device scale; use the largest monitor scale so the mask
    // is never upscaled on a fractional monitor.
    return deviceScale ?? Math.max(themeContext.scale_factor,
        ...Array.from({length: global.display.get_n_monitors()}, (_, i) => global.display.get_monitor_scale(i)));
}

function coloredMaskContent(mask, size, color) {
    const pixels = new Uint8Array(size * size * 4);
    for (let i = 0; i < mask.length; i++) {
        pixels[i * 4] = color.red;
        pixels[i * 4 + 1] = color.green;
        pixels[i * 4 + 2] = color.blue;
        pixels[i * 4 + 3] = Math.round(mask[i] * color.alpha / 255);
    }
    const content = St.ImageContent.new_with_preferred_size(size, size);
    return content.set_data(global.stage.context.get_backend().get_cogl_context(), pixels,
        Cogl.PixelFormat.RGBA_8888, size, size, size * 4) ? content : null;
}

function queueGlyph(view) {
    const gicon = view._plateGicon;
    const app = view._app;
    const glyphBox = view._diameter * 0.60 * physicalScale(view._deviceScale, view._themeContext);
    const key = JSON.stringify([gicon?.to_string(), glyphBox, app?.get_id?.(), app?.get_name?.()]);
    if (view._glyphKey === key)
        return;
    releaseGlyph(view);
    view._glyphKey = key;
    if (glyphCache.has(key)) {
        view._acceptGlyph(glyphCache.get(key));
        return;
    }
    if (glyphRequests.has(key)) {
        glyphRequests.get(key).views.add(view);
        return;
    }
    const request = {views: new Set([view]), cancellable: new Gio.Cancellable(), idle: 0};
    glyphRequests.set(key, request);
    const valid = () => !request.cancellable.is_cancelled() && glyphRequests.get(key) === request;
    const finish = result => {
        if (!valid())
            return;
        glyphCache.set(key, result);
        glyphRequests.delete(key);
        for (const target of request.views)
            target._acceptGlyph(result);
        request.views.clear();
    };
    const loadMask = async (source, monochrome = false, symbolicInfo = null, file = null, solid = false) => {
        const maskKey = JSON.stringify([15, source.to_string(), glyphBox, monochrome, solid]);
        if (maskCache.has(maskKey))
            return maskCache.get(maskKey);
        const cancellable = request.cancellable;
        let pixbuf;
        if (file) {
            pixbuf = await withImageFallback('icon plate decode', cancellable, async () => {
                const image = await decodeImage(file, 256, cancellable, {mode: 'box', orient: false});
                return pixbufFromImage(image);
            }, () => streamPixbufFallback(file, 256, 256, cancellable));
        } else {
            const info = symbolicInfo ?? iconTheme.lookup_by_gicon_for_scale(source, 256, 1, St.IconLookupFlags.FORCE_SIZE);
            if (!info)
                return null;
            // St's icon-theme loader runs the stock lookup and decode on its worker.
            pixbuf = await io(info, 'load_icon_async', 'load_icon_finish', cancellable);
        }
        if (!valid())
            return null;
        if (pixbuf.get_width() !== 256 || pixbuf.get_height() !== 256) {
            const width = pixbuf.get_width(), height = pixbuf.get_height();
            const canvas = GdkPixbuf.Pixbuf.new(GdkPixbuf.Colorspace.RGB, true, 8, 256, 256);
            canvas.fill(0x00000000);
            pixbuf.copy_area(0, 0, width, height, canvas,
                Math.floor((256 - width) / 2), Math.floor((256 - height) / 2));
            pixbuf = canvas;
        }
        const work = generateThemedMask({pixels: pixbuf.get_pixels(), width: 256, height: 256,
            channels: pixbuf.get_n_channels(), rowstride: pixbuf.get_rowstride()}, glyphBox, {monochrome, solid});
        return new Promise((resolve, reject) => {
            request.idle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                try {
                    const next = work.next();
                    if (!next.done)
                        return GLib.SOURCE_CONTINUE;
                    request.idle = 0;
                    if (!maskCache.has(maskKey))
                        maskCache.set(maskKey, next.value.mask.some(alpha => alpha > 0) ? next.value : null);
                    resolve(maskCache.get(maskKey));
                } catch (error) {
                    request.idle = 0;
                    reject(error);
                }
                return GLib.SOURCE_REMOVE;
            });
        });
    };
    // Returns whether resolving is over: a glyph was found or the request was canceled.
    const tryGlyph = async (name, load) => {
        try {
            const mask = await load();
            if (valid() && mask)
                finish(name ? {...mask, name} : mask);
            return !valid() || !!mask;
        } catch {
            // An empty or broken icon can still use another source.
            return !valid();
        }
    };
    const resolveGlyph = async () => {
        // Style custom artwork before looking for an app's shipped or themed glyph.
        if (gicon instanceof Gio.FileIcon && (!app || appIcon(app, {symbolic: true, fallback: false})?.equal(gicon))) {
            const file = !app && bundledGlyph(gicon.get_file());
            if (file && await tryGlyph(file.get_basename().slice(0, -4),
                () => loadMask(new Gio.FileIcon({file}), true, null, file)))
                return;
            finish(await loadMask(gicon, false, null, gicon.get_file()));
            return;
        }
        iconTheme ??= St.IconTheme.new();
        const override = appIcon(app, {symbolic: true, fallback: false});
        if (override) {
            const mask = await loadMask(override, true, null, override.get_file());
            if (valid())
                finish(mask && {...mask, name: override.get_file().get_basename()});
            return;
        }
        const appInfo = app?.get_app_info();
        const desktop = {
            id: app?.get_id?.() ?? appInfo?.get_id?.() ?? '',
            iconNames: gicon instanceof Gio.ThemedIcon ? gicon.get_names() : [],
            name: appInfo?.get_name?.() ?? '',
            startupWMClass: appInfo?.get_startup_wm_class?.() ?? '',
            exec: appInfo?.get_string?.('Exec') ?? '',
        };
        const web = isWebApp(desktop);
        const symbolics = themedIconNames(desktop).map(name => {
            // No GENERIC_FALLBACK flag: a dash-stripped parent is not an app glyph.
            const info = iconTheme.lookup_icon(name, 256, St.IconLookupFlags.FORCE_SIZE);
            return {name, info, developer: !web && isDeveloperIcon(info?.get_filename())};
        }).filter(({info}) => info?.is_symbolic());
        // The developer's own monochrome icon is drawn as designed, never outlined.
        for (const {name, info} of symbolics.filter(({developer}) => developer)) {
            if (await tryGlyph(name, () => loadMask(Gio.ThemedIcon.new(name), true, info, null, true)))
                return;
        }
        if (web) {
            const file = await findChromiumMonochrome(desktop.exec, GLib.get_user_config_dir(), request.cancellable);
            if (!valid())
                return;
            if (file && await tryGlyph(null, () => loadMask(new Gio.FileIcon({file}), true, null, null, true)))
                return;
        }
        const pack = packIcon(desktop);
        if (pack && await tryGlyph(pack.name,
            () => loadMask(new Gio.FileIcon({file: pack.file}), true, null, pack.file, pack.solid)))
            return;
        const solid = solidIcon(desktop);
        if (solid && await tryGlyph(solid.name,
            () => loadMask(new Gio.FileIcon({file: solid.file}), true, null, solid.file, true)))
            return;
        const shipped = shippedThemedIcon(desktop) ?? lawnicon(desktop);
        if (shipped && await tryGlyph(shipped.name,
            () => loadMask(new Gio.FileIcon({file: shipped.file}), true, null, shipped.file)))
            return;
        for (const {name, info} of symbolics) {
            if (await tryGlyph(name, () => loadMask(Gio.ThemedIcon.new(name), true, info)))
                return;
        }
        // Most generated outlines read worse than the color icon, so only reviewed apps get one.
        if (valid())
            finish(tracesWell(desktop) ? await loadMask(gicon) : null);
    };
    request.idle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
        request.idle = 0;
        if (gicon instanceof Gio.ThemedIcon || gicon instanceof Gio.FileIcon)
            resolveGlyph().catch(() => finish(null));
        else
            finish(null);
        return GLib.SOURCE_REMOVE;
    });
}

export function classifyIcon(pixbuf) {
    if (!pixbuf.get_has_alpha())
        return 'plate';
    if (pixbuf.get_width() !== 48 || pixbuf.get_height() !== 48) {
        const scale = 48 / Math.max(pixbuf.get_width(), pixbuf.get_height());
        const width = Math.max(1, Math.round(pixbuf.get_width() * scale));
        const height = Math.max(1, Math.round(pixbuf.get_height() * scale));
        const scaled = pixbuf.scale_simple(width, height, GdkPixbuf.InterpType.BILINEAR);
        pixbuf = GdkPixbuf.Pixbuf.new(GdkPixbuf.Colorspace.RGB, true, 8, 48, 48);
        pixbuf.fill(0x00000000);
        scaled.copy_area(0, 0, width, height, pixbuf,
            Math.floor((48 - width) / 2), Math.floor((48 - height) / 2));
    }
    const pixels = pixbuf.get_pixels();
    const channels = pixbuf.get_n_channels(), stride = pixbuf.get_rowstride();
    const alpha = (x, y) => pixels[y * stride + x * channels + channels - 1];
    if ([[0, 0], [47, 0], [0, 47], [47, 47]].some(([x, y]) => alpha(x, y) >= 30))
        return 'plate';
    // Sample outside a circle at radius 27, inside rounded-square corners.
    const diagonal = 27 / Math.SQRT2;
    if ([-1, 1].some(dx => [-1, 1].some(dy =>
        alpha(Math.round(24 + dx * diagonal), Math.round(24 + dy * diagonal)) >= 30)))
        return 'plate';
    let covered = 0, total = 0;
    for (let y = 0; y < 48; y++) {
        for (let x = 0; x < 48; x++) {
            if ((x + 0.5 - 24) ** 2 + (y + 0.5 - 24) ** 2 > 22 ** 2)
                continue;
            total++;
            if (alpha(x, y) >= 200)
                covered++;
        }
    }
    return covered >= total * 0.9 ? 'full' : 'plate';
}

function queueThemeChange() {
    if (themeIdle)
        return;
    themeIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
        themeIdle = 0;
        cache.clear();
        symbolicKeys.clear();
        glyphCache.clear();
        maskCache.clear();
        shapeMasks.clear();
        shapeContents.clear();
        for (const surface of surfaces) {
            surface._shapeContentKey = null;
            surface._queueShapeColor();
        }
        for (const request of glyphRequests.values())
            cancelGlyphRequest(request);
        glyphRequests.clear();
        for (const request of requests.values()) {
            if (request.idle)
                GLib.source_remove(request.idle);
            request.cancellable.cancel();
            request.views.clear();
        }
        requests.clear();
        iconTheme = null;
        for (const view of views) {
            view._glyphKey = null;
            view._cancelRasterRequest();
            queue(view, view._icon.gicon ?? view._plateGicon, true);
            if (wantsGlyph(view))
                queueGlyph(view);
        }
        return GLib.SOURCE_REMOVE;
    });
}

function releaseClassification(view) {
    const request = requests.get(view._plateKey);
    if (request) {
        request.views.delete(view);
        if (!request.views.size) {
            if (request.idle)
                GLib.source_remove(request.idle);
            request.cancellable.cancel();
            requests.delete(view._plateKey);
        }
    }
    view._plateKey = null;
}

function release(view) {
    releaseGlyph(view);
    releaseClassification(view);
    views.delete(view);
    if (!views.size) {
        cache.clear();
        symbolicKeys.clear();
        glyphCache.clear();
        maskCache.clear();
        iconTheme = null;
    }
    disconnectThemeWatch();
}

function disconnectThemeWatch() {
    if (views.size || surfaces.size)
        return;
    St.TextureCache.get_default().disconnect(themeChangedId);
    themeChangedId = 0;
    if (themeIdle)
        GLib.source_remove(themeIdle);
    themeIdle = 0;
}

function queue(view, gicon, reloadRaster = false) {
    const key = gicon?.to_string();
    view._plateKey = key;
    if (!key)
        return; // Failures retain the default plate.
    if (cache.has(key)) {
        view.setKind(cache.get(key), reloadRaster);
        return;
    }
    if (requests.has(key)) {
        requests.get(key).views.set(view, reloadRaster);
        return;
    }
    const request = {views: new Map([[view, reloadRaster]]), cancellable: new Gio.Cancellable(), idle: 0};
    requests.set(key, request);
    const finish = kind => {
        if (request.cancellable.is_cancelled())
            return;
        cache.set(key, kind);
        requests.delete(key);
        for (const [target, reload] of request.views) {
            target.setKind(kind, reload);
            if (symbolicKeys.has(key))
                target._plate.queue_redraw();
        }
        request.views.clear();
    };
    // Never look up or decode an icon on the caller's construction/open path.
    request.idle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
        request.idle = 0;
        try {
            iconTheme ??= St.IconTheme.new();
            const info = iconTheme.lookup_by_gicon(gicon, 48, 0);
            // A missing icon shows a symbolic fallback.
            if (!info || info.is_symbolic())
                symbolicKeys.add(key);
            if (!info) {
                finish('plate');
            } else {
                info.load_icon_async(request.cancellable, (_info, result) => {
                    try {
                        finish(classifyIcon(info.load_icon_finish(result)));
                    } catch {
                        finish('plate');
                    }
                });
            }
        } catch {
            finish('plate');
        }
        return GLib.SOURCE_REMOVE;
    });
}

export const IconPlateBackground = GObject.registerClass(
class IconPlateBackground extends St.Widget {
    _init(diameter, params, {grow = false, pixelAligned = grow} = {}) {
        super._init({content_gravity: Clutter.ContentGravity.RESIZE_FILL, ...params});
        this.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._diameter = diameter;
        this._grow = grow;
        this._pixelAligned = pixelAligned;
        this._themeContext = St.ThemeContext.get_for_stage(global.stage);
        this._deviceScale = null;
        this._shape = null;
        this._masked = false;
        this._alignmentX = 0;
        this._alignmentY = 0;
        this._shapeColorIdle = 0;
        this._shapeContentKey = null;
        surfaces.add(this);
        if (!themeChangedId)
            themeChangedId = St.TextureCache.get_default().connect('icon-theme-changed', queueThemeChange);
        if (!monitorsChangedId) {
            monitorsChangedId = Main.layoutManager.connect('monitors-changed', () => {
                for (const surface of surfaces)
                    surface._syncShapeScale();
            });
        }
        this._themeContext.connectObject('notify::scale-factor', () => this._syncShapeScale(), this);
        this.connect('style-changed', () => this._queueShapeColor());
        this.connect('notify::mapped', () => this._queueShapeColor());
        this.connect('resource-scale-changed', () => this._queueShapeColor());
        this.connect('destroy', () => {
            this._masked = false;
            this._cancelShapeColor();
            this._themeContext.disconnectObject(this);
            surfaces.delete(this);
            if (!surfaces.size) {
                shapeMasks.clear();
                shapeContents.clear();
                Main.layoutManager.disconnect(monitorsChangedId);
                monitorsChangedId = 0;
            }
            disconnectThemeWatch();
        });
        this._syncShape();
    }

    get shape() {
        return this._shape;
    }

    setDeviceScale(scale) {
        if (this._deviceScale === scale)
            return;
        this._deviceScale = scale;
        this._syncShapeScale();
    }

    setAlignmentOffset(x, y) {
        this._alignmentX = x;
        this._alignmentY = y;
        this.set_position(this._centeredOffset + x, this._centeredOffset + y);
    }

    _syncShapeScale(shapeChanged = false) {
        const stScale = this._themeContext.scale_factor;
        const scale = physicalScale(this._deviceScale, this._themeContext);
        const size = Math.round(this._diameter * scale);
        const grow = this._pixelAligned && this._grow ? Math.max(1, Math.round(scale)) : 0;
        if (shapeChanged || size !== this._physicalSize || grow !== this._ringWidth) {
            this._physicalSize = size;
            this._ringWidth = grow;
            this._shapeContentKey = null;
            this.content = null;
            const radii = this._grow ? null : iconShapeRadii(this._shape, this._diameter);
            this.set_style(radii ? `border-radius: ${radii.map(radius => `${radius}px`).join(' ')};` : MASK_STYLE);
        }
        if (this._pixelAligned) {
            const extent = (size + 2 * grow) / scale * stScale;
            this._centeredOffset = (this._diameter * stScale - extent) / 2;
            this.setAlignmentOffset(this._alignmentX, this._alignmentY);
            this.set_size(extent, extent);
            if (this._grow)
                this.visible = this._edgeVisible;
        }
        this._queueShapeColor();
    }

    _syncShape() {
        const shape = circlesEnabled ? iconShape : 'circle';
        if (this._shape === shape)
            return;
        this._shape = shape;
        this._masked = true;
        this._edgeVisible = shape === 'arch' || shape === 'cookie4' || shape === 'cookie7';
        this._cancelShapeColor();
        this._syncShapeScale(true);
    }

    _cancelShapeColor() {
        if (this._shapeColorIdle)
            GLib.source_remove(this._shapeColorIdle);
        this._shapeColorIdle = 0;
    }

    _queueShapeColor() {
        if (!this._masked || this._shapeColorIdle || !(this.mapped || this.has_mapped_clones()))
            return;
        this._shapeColorIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._shapeColorIdle = 0;
            if (!(this.mapped || this.has_mapped_clones()))
                return GLib.SOURCE_REMOVE;
            const [found, color] = this.get_theme_node().lookup_color('-andromeda-plate-color', false);
            if (!found)
                return GLib.SOURCE_REMOVE;
            const size = this._physicalSize;
            const grow = this._ringWidth;
            const maskKey = `${this._shape}:${size}:${grow}`;
            const contentKey = `${maskKey}:${color.red},${color.green},${color.blue},${color.alpha}`;
            if (contentKey === this._shapeContentKey)
                return GLib.SOURCE_REMOVE;
            let content = shapeContents.get(contentKey);
            if (!content) {
                let mask = shapeMasks.get(maskKey);
                if (!mask) {
                    mask = generateIconShapeMask(this._shape, size, grow);
                    shapeMasks.set(maskKey, mask);
                }
                content = coloredMaskContent(mask, size + 2 * grow, color);
                if (!content)
                    return GLib.SOURCE_REMOVE;
                shapeContents.set(contentKey, content);
            }
            this.content = content;
            this._shapeContentKey = contentKey;
            // Keep the CSS fallback visible until a mask is ready to paint.
            if (this.style !== MASK_STYLE)
                this.set_style(MASK_STYLE);
            return GLib.SOURCE_REMOVE;
        });
    }
});

export const IconPlate = GObject.registerClass(
class IconPlate extends St.Widget {
    _init(appOrIcon, diameter, {themable = false, drawer = false, allowThemedGicon = false, edgeStyleClass = null, bar = null} = {}) {
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        super._init({layout_manager: new Clutter.BinLayout(), width: diameter * scale,
            height: diameter * scale, x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
        this.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._diameter = diameter;
        this._deviceScale = null;
        this._rasterRequest = null;
        this._raster = null;
        this._rasterWrapper = null;
        this._rasterBinding = null;
        this._destroyed = false;
        this._glyph = null;
        this._glyphBinding = null;
        this._glyphResult = null;
        this._glyphKey = null;
        this._glyphColorIdle = 0;
        this._glyphColor = null;
        this._themeContext = St.ThemeContext.get_for_stage(global.stage);
        this._plate = new IconPlateBackground(diameter, {
            style_class: 'andromeda-icon-plate', width: diameter * scale, height: diameter * scale,
            x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER,
        }, {pixelAligned: Boolean(edgeStyleClass)});
        this._plateLayer = this._plate;
        this._plateEdge = null;
        if (edgeStyleClass) {
            // FixedLayout keeps the plate and edge centered with fractional bounds.
            this._plateLayer = new Clutter.Actor({layout_manager: new Clutter.FixedLayout(),
                x_expand: true, y_expand: true});
            this._plateEdge = new IconPlateBackground(diameter, {style_class: edgeStyleClass, visible: false}, {grow: true});
            this._plateLayer.add_child(this._plateEdge);
            this._plateLayer.add_child(this._plate);
        }
        const app = appOrIcon instanceof Gio.Icon ? null : currentApp(appOrIcon);
        const override = appIcon(app, {fallback: false});
        const gicon = app ? override ?? appIcon(app) : appOrIcon;
        this._bar = bar;
        this._themable = themable && (!!app || allowThemedGicon);
        this._drawer = drawer; // Themed only while themed-icons-drawer is on too.
        this._app = app;
        const kind = cache.get(gicon?.to_string()) ?? 'plate';
        const size = Math.round(diameter * iconShare(kind));
        if (!override && app instanceof GObject.Object && app.constructor.find_property('icon')) {
            // Preserve Shell.App.create_icon_texture()'s live icon and window fallback.
            this._icon = new DeskIcon({gicon, icon_size: size, fallback_icon_name: 'application-x-executable'});
            this._iconBinding = app.bind_property('icon', this._icon, 'gicon', GObject.BindingFlags.SYNC_CREATE);
            if (app.is_window_backed?.())
                this._icon.add_style_class_name('fallback-app-icon');
        } else if (!override && typeof app?.create_icon_texture === 'function') {
            this._icon = app.create_icon_texture(size);
            if (this._icon instanceof St.Icon)
                deferIconScale(this._icon);
        } else {
            this._icon = new DeskIcon({gicon, icon_size: size, fallback_icon_name: 'application-x-executable-symbolic'});
        }
        this._icon.set({x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
        this._icon.set_pivot_point(0.5, 0.5);
        this.add_child(this._plateLayer);
        this.add_child(this._icon);
        this._plateGicon = gicon;
        views.add(this);
        this._themeContext.connectObject('notify::scale-factor', () => this._syncKind(), this);
        if (this._themable) {
            connectShellStyle(() => this._syncGlyphScheme(), this);
            bar?.connectObject('notify::style-class', () => this._syncGlyphScheme(), this);
            this._syncGlyphScheme();
        }
        this.connect('destroy', () => {
            this._destroyed = true;
            this._cancelRasterRequest();
            // Children and their binding may already be disposed.
            this._raster = null;
            this._rasterWrapper = null;
            this._rasterBinding = null;
            if (this._glyphColorIdle)
                GLib.source_remove(this._glyphColorIdle);
            this._glyphColorIdle = 0;
            this._glyph = this._glyphBinding = this._glyphResult = null;
            if (this._themable) {
                bar?.disconnectObject(this);
                disconnectShellStyle(this);
            }
            this._themeContext.disconnectObject(this);
            release(this);
        });
        this.setKind(kind);
        queue(this, this._icon.gicon ?? gicon);
        watchAppIdentity(this, app, identity => this._syncAppIdentity(identity));
    }

    // Detached search rows need neither icon loads nor reclassification on app changes.
    setParked(parked) {
        this._parked = parked;
        if (parked) {
            this._rebindIcon = Boolean(this._iconBinding);
            this._iconBinding?.unbind();
            this._iconBinding = null;
            return;
        }
        if (this._pendingIdentity) {
            this._syncAppIdentity(this._pendingIdentity);
            this._pendingIdentity = null;
        }
        if (this._rebindIcon && !appIcon(this._app, {fallback: false}))
            this._iconBinding = this._app.bind_property('icon', this._icon, 'gicon', GObject.BindingFlags.SYNC_CREATE);
    }

    _syncAppIdentity({app, icon}) {
        if (this._parked) {
            this._pendingIdentity = {app, icon};
            return;
        }
        this._app = app;
        glyphCache.delete(this._glyphKey);
        if (this._glyphKey)
            this._resetGlyph();
        if (icon === this._plateGicon || (icon && this._plateGicon && icon.equal(this._plateGicon))) {
            this._syncThemed();
            return;
        }
        releaseClassification(this);
        this._plateGicon = this._icon.gicon = icon;
        this._syncKind(cache.get(icon?.to_string()) ?? 'plate');
        queue(this, icon);
    }

    setKind(kind, reloadRaster = false) {
        if (this.kind !== kind)
            this._syncKind(kind);
        else if (reloadRaster)
            this._queueRaster(true);
    }

    _syncKind(kind = this.kind) {
        this.kind = kind;
        const full = effectiveKind(kind) === 'full';
        const scale = this._themeContext.scale_factor;
        this.set_size(this._diameter * scale, this._diameter * scale);
        if (!this._plateEdge)
            this._plate.set_size(this._diameter * scale, this._diameter * scale);
        this._plate.visible = !full;
        this._plate._queueShapeColor();
        // St.Icon sizes are integers; non-Shell textures take physical pixels.
        const size = this._diameter * iconShare(kind);
        if (this._icon instanceof St.Icon) {
            if (full)
                this._icon.remove_style_class_name('andromeda-icon-plate-glyph');
            else
                this._icon.add_style_class_name('andromeda-icon-plate-glyph');
            this._icon.icon_size = Math.round(size);
            this._icon.set_scale(size / Math.round(size), size / Math.round(size));
        } else {
            this._icon.set_size(size * scale, size * scale);
        }
        this._syncThemed();
        this._queueRaster();
    }

    setDeviceScale(scale) {
        // Kind and theme changes requeue separately; geometry syncs are frequent.
        if (this._deviceScale === scale)
            return;
        this._deviceScale = scale;
        this.setPlateDeviceScale(scale);
        this._queueRaster();
        if (wantsGlyph(this)) {
            // Keep the current glyph visible until the new physical-size mask is ready.
            queueGlyph(this);
        }
    }

    setPlateDeviceScale(scale) {
        this._plate.setDeviceScale(scale);
        this._plateEdge?.setDeviceScale(scale);
    }

    setPlateAlignmentOffset(x, y) {
        if (!this._plateEdge)
            return;
        this._plate.setAlignmentOffset(x, y);
        this._plateEdge.setAlignmentOffset(x, y);
    }

    _syncGlyphScheme() {
        const light = wantsLightClass() && !this._bar?.has_style_class_name(DARK_GLASS_CLASS);
        this[light ? 'add_style_class_name' : 'remove_style_class_name'](
            'andromeda-themed-icons-light');
    }

    // An app without a glyph shows its color icon on the themed disc.
    get hasGlyph() {
        return !!this._glyph?.content;
    }

    get wantsThemed() {
        return wantsGlyph(this);
    }

    // A dark symbolic icon straight on the plate, without a themed glyph over it.
    get isSymbolic() {
        return !this.hasGlyph && symbolicKeys.has(this._plateKey);
    }

    _resetGlyph() {
        releaseGlyph(this);
        this._glyphResult = null;
        this._clearGlyph();
    }

    _clearGlyph() {
        if (this._glyphColorIdle)
            GLib.source_remove(this._glyphColorIdle);
        this._glyphColorIdle = 0;
        this._glyphBinding?.unbind();
        this._glyphBinding = null;
        this._glyph?.destroy();
        this._glyph = null;
        this._glyphColor = null;
        this._plate.remove_style_class_name('andromeda-themed-icon');
        this._plate.visible = effectiveKind(this.kind) !== 'full';
        this._icon.opacity = this._raster ? 0 : 255;
    }

    _syncThemed() {
        if (!wantsGlyph(this)) {
            if (this._glyphKey || this._glyph)
                this._resetGlyph();
            return;
        }
        queueGlyph(this);
        if (this._glyph)
            this._showGlyph();
    }

    _acceptGlyph(result) {
        if (this._destroyed || !wantsGlyph(this))
            return;
        if (!result) {
            // No glyph: the color icon on the themed disc.
            this._glyphResult = null;
            this._clearGlyph();
            this._plate.add_style_class_name('andromeda-themed-icon');
            this._queueRaster();
            return;
        }
        const previous = this._glyphResult;
        if (previous === result || (previous && previous.size === result.size &&
            previous.mask.length === result.mask.length && result.mask.every((alpha, i) => alpha === previous.mask[i]))) {
            this._glyphResult = result;
            return;
        }
        this._glyphResult = result;
        if (!this._glyph) {
            this._glyph = new St.Widget({style_class: 'andromeda-themed-icon-glyph',
                content_gravity: Clutter.ContentGravity.RESIZE_FILL});
            this._glyph.set({x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
            this._glyph.set_pivot_point(0.5, 0.5);
            this.add_child(this._glyph);
            this._glyphBinding = this._icon.bind_property('translation-y', this._glyph,
                'translation-y', GObject.BindingFlags.SYNC_CREATE);
            this._glyph.add_accessible_state(Atk.StateType.HORIZONTAL);
            this._glyph.connect('style-changed', () => this._queueGlyphColor());
            // Before the first frame, so an opening drawer doesn't show the color icon first.
            this._glyph.connect('notify::mapped', () => {
                if (this._glyph?.mapped)
                    this._syncGlyphColor();
            });
        }
        // Keep the displayed content until the new mask has been uploaded.
        this._glyphColor = null;
        this._queueGlyphColor();
    }

    _showGlyph() {
        if (!this._glyph.content)
            return;
        this._cancelRasterRequest();
        this._clearRaster();
        const size = this._diameter * 0.60;
        this._glyph.set_size(size * this._themeContext.scale_factor, size * this._themeContext.scale_factor);
        this._plate.visible = true;
        this._plate.add_style_class_name('andromeda-themed-icon');
        this._icon.opacity = 0;
    }

    _queueGlyphColor() {
        if (this._glyphColorIdle || this._destroyed)
            return;
        this._glyphColorIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._glyphColorIdle = 0;
            this._syncGlyphColor();
            return GLib.SOURCE_REMOVE;
        });
    }

    _syncGlyphColor() {
        // A closed drawer's icons are off the stage and have no theme node; mapping them comes back here.
        if (!this._glyph?.get_stage() || !this._glyphResult?.mask)
            return;
        const color = this._glyph.get_theme_node().get_foreground_color();
        const key = `${color.red},${color.green},${color.blue},${color.alpha}`;
        if (this._glyphColor === key)
            return;
        const {mask, size} = this._glyphResult;
        const content = coloredMaskContent(mask, size, color);
        if (!content)
            return;
        this._glyph.content = content;
        this._glyphColor = key;
        this._showGlyph();
    }

    _cancelRasterRequest() {
        if (!this._rasterRequest)
            return;
        const request = this._rasterRequest;
        this._rasterRequest = null;
        if (request.idle)
            GLib.source_remove(request.idle);
        request.cancellable.cancel();
    }

    _clearRaster() {
        if (this._destroyed || !this._rasterWrapper)
            return;
        this._rasterBinding?.unbind();
        this._rasterBinding = null;
        this._rasterWrapper.destroy();
        this._rasterWrapper = null;
        this._raster = null;
    }

    _queueRaster(keepRaster = false) {
        // Drawer, overflow and drag views never opt into device-scale artwork.
        if (this._deviceScale === null || this._destroyed)
            return;
        this._cancelRasterRequest();
        const hasGlyph = !!this._glyph?.content;
        const scale = this._deviceScale;
        const gicon = this._icon instanceof St.Icon ? this._icon.gicon : null;
        const share = iconShare(this.kind);
        const useRaster = !hasGlyph && !Number.isInteger(scale) && share < 1 && gicon;
        if (!keepRaster || (!useRaster && this._raster)) {
            this._clearRaster();
            this._icon.opacity = hasGlyph ? 0 : 255;
        }
        if (!useRaster)
            return;
        const size = Math.round(this._diameter * share * scale);
        const request = {cancellable: new Gio.Cancellable(), idle: 0};
        this._rasterRequest = request;
        const valid = () => !request.cancellable.is_cancelled() && this._rasterRequest === request;
        const fallback = () => {
            if (!valid())
                return;
            this._rasterRequest = null;
            this._clearRaster();
            this._icon.opacity = this._glyph?.content ? 0 : 255;
        };
        request.idle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            request.idle = 0;
            try {
                iconTheme ??= St.IconTheme.new();
                const info = iconTheme.lookup_by_gicon_for_scale(gicon, size, 1, St.IconLookupFlags.FORCE_SIZE);
                if (!info || info.is_symbolic()) {
                    // Use St.Icon's fallback or symbolic recoloring.
                    fallback();
                    return GLib.SOURCE_REMOVE;
                }
                info.load_icon_async(request.cancellable, (_info, result) => {
                    if (!valid())
                        return;
                    let wrapper;
                    let raster;
                    let binding;
                    try {
                        const pixbuf = info.load_icon_finish(result);
                        const width = pixbuf.get_width(), height = pixbuf.get_height();
                        const content = St.ImageContent.new_with_preferred_size(width, height);
                        const uploaded = content.set_data(global.stage.context.get_backend().get_cogl_context(),
                            pixbuf.get_pixels(), pixbuf.get_has_alpha()
                                ? Cogl.PixelFormat.RGBA_8888 : Cogl.PixelFormat.RGB_888,
                            width, height, pixbuf.get_rowstride());
                        if (!uploaded) {
                            fallback();
                            return;
                        }
                        const logicalSize = size / scale;
                        const stageScale = this._themeContext.scale_factor;
                        const offset = (this._diameter - logicalSize) / 2 * stageScale;
                        // FixedLayout keeps fractional bounds that BinLayout would round.
                        wrapper = new Clutter.Actor({x_expand: true, y_expand: true, reactive: false});
                        raster = new Clutter.Actor({reactive: false, content,
                            content_gravity: Clutter.ContentGravity.RESIZE_ASPECT,
                            x: offset, y: offset, width: logicalSize * stageScale, height: logicalSize * stageScale});
                        wrapper.add_child(raster);
                        binding = this._icon.bind_property('translation-y', raster,
                            'translation-y', GObject.BindingFlags.SYNC_CREATE);
                        this.add_child(wrapper);
                    } catch {
                        binding?.unbind();
                        wrapper?.destroy();
                        fallback();
                        return;
                    }
                    // Swap only after upload, with the St.Icon still hidden.
                    this._rasterRequest = null;
                    this._clearRaster();
                    this._rasterWrapper = wrapper;
                    this._raster = raster;
                    this._rasterBinding = binding;
                    this._icon.opacity = 0;
                });
            } catch {
                fallback();
            }
            return GLib.SOURCE_REMOVE;
        });
    }
});
