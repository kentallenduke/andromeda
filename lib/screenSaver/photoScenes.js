import Cairo from 'cairo';
import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

import {rounded} from '../analogDial.js';
import {cubicBezier} from '../easing.js';
import {animationsEnabled} from '../titlePan.js';
import {ClotheslineMotion, PHOTO_FADE, PRINTS, SceneFade, choosePhotoLayer, clamp, clotheslineIsDay,
    driftAngle, driftCanRecycle, driftX, driftY, isDay, photoHoldDone, photoZoom, sag} from './photoMotion.js';
import {PhotoSource, clearPhotoContent, photoContent, rotatingPhotoContent, solidContent} from './photoSource.js';

const cssEase = cubicBezier(0.25, 0.1, 0.25, 1);
const RADIANS = Math.PI / 180;
const DRIFT_PHOTOS = [
    [30, 6, 8, 0.62], [17, 52, 5, 0.45], [34, 46, 30, 0.82], [20, 8, 46, 0.5],
    [37, 58, 62, 1], [22, 2, 84, 0.6], [27, 34, 104, 0.74], [19, 70, 96, 0.45],
];
const DRIFT_TRIANGLES = [
    [13, 4, 38, 0.4, -14], [20, 62, 20, 0.68, 24], [11, 30, 58, 0.55, 160],
    [24, -6, 70, 0.92, 12], [15, 76, 86, 0.6, -30], [10, 44, 112, 0.42, 40],
];
const TRIANGLE_COLORS = [[0x7d6bff, 0x4128d8], [0xffb48c, 0xff7d55], [0xb89dff, 0x7a48f0]];

function add(parent, actor) {
    parent.add_child(actor);
    return actor;
}

function color(rgb) {
    return new Cogl.Color({red: rgb >> 16, green: (rgb >> 8) & 255, blue: rgb & 255, alpha: 255});
}

function stop(gradient, offset, rgb, alpha = 1) {
    gradient.addColorStopRGBA(offset, (rgb >> 16) / 255, ((rgb >> 8) & 255) / 255, (rgb & 255) / 255, alpha);
}

function drawing(parent, properties, paint) {
    const area = add(parent, new St.DrawingArea(properties));
    area.connect('repaint', () => {
        const cr = area.get_context();
        try {
            const [width, height] = area.get_surface_size();
            paint(cr, width, height);
        } finally {
            cr.$dispose();
        }
    });
    return area;
}

class PhotoScene {
    static fps = 30;

    constructor({width, height, pixelWidth = 0, settings, data, cancellable}) {
        this._width = width;
        this._height = height;
        this._cqw = width / 100;
        this._settings = settings;
        this._data = data;
        this._pixelWidth = pixelWidth;
        this._parentCancel = cancellable;
        this._cancel = new Gio.Cancellable();
        this._cancelId = 0;
        this._uploadId = 0;
        this._finishUpload = null;
        this.actor = null;
    }

    async _open(cancellable) {
        this._parentCancel = cancellable;
        this._cancelId = cancellable.connect(() => this._cancel.cancel());
        this._cancel.set_error_if_cancelled();
        const display = global.display;
        this._scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        this._deviceScale = this._pixelWidth ? this._pixelWidth / this._width
            : Math.max(this._scale, display.get_monitor_scale(display.get_primary_monitor()));
        this.actor = new Clutter.Actor({width: this._width, height: this._height, clip_to_allocation: true});
        this._source = new PhotoSource(this._settings, this._cancel);
        await this._source.load();
    }

    _takePhoto(width, height, cover, wrap) {
        return this._source.next(Math.ceil(width * this._deviceScale), Math.ceil(height * this._deviceScale), cover, wrap);
    }

    _upload(upload) {
        return new Promise((resolve, reject) => {
            this._finishUpload = () => {
                this._uploadId = 0;
                this._finishUpload = null;
                try {
                    this._cancel.set_error_if_cancelled();
                    resolve(upload());
                } catch (error) {
                    reject(error);
                }
                return GLib.SOURCE_REMOVE;
            };
            this._uploadId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, this._finishUpload);
        });
    }

    _putCard(card, {file, image}) {
        const {picture, width, height, radius = 0, actor} = card;
        const {content, xInset, yInset} = rotatingPhotoContent(image, width, height, this._deviceScale, radius, picture.content);
        picture.set_size(width + 2 * xInset, height + 2 * yInset);
        picture.translation_x = -xInset;
        picture.translation_y = -yInset;
        picture.content = content;
        actor.opacity = 255;
        card.file = file;
    }

    async _fillCard(card) {
        const photo = await this._takePhoto(card.width, card.height, true, false);
        this._cancel.set_error_if_cancelled();
        if (!photo)
            return false;
        await this._upload(() => this._putCard(card, photo));
        return true;
    }

    async _fillCards(cards, onFilled) {
        if (!await this._fillCard(cards[0]))
            throw new Error('No photos to show');
        this._cancel.set_error_if_cancelled();
        this._fillRemainingCards(cards).then(onFilled).catch(() => {});
    }

    async _fillRemainingCards(cards) {
        for (let i = 1; i < cards.length; i++) {
            this._cancel.set_error_if_cancelled();
            if (!await this._fillCard(cards[i]))
                break;
        }
    }

    destroy() {
        this._cancel.cancel();
        if (this._uploadId) {
            GLib.source_remove(this._uploadId);
            this._finishUpload();
        }
        if (this._cancelId) {
            this._parentCancel.disconnect(this._cancelId);
            this._cancelId = 0;
        }
        if (this.actor) {
            this.actor.destroy();
            this.actor = null;
        }
        this._source = null;
    }
}

function photoPanel(parent, x, width, height, fit) {
    const clip = add(parent, new Clutter.Actor({x, width, height, clip_to_allocation: true}));
    const picture = add(clip, new Clutter.Actor({width, height, content_gravity: fit
        ? Clutter.ContentGravity.RESIZE_ASPECT : Clutter.ContentGravity.RESIZE_FILL}));
    picture.set_pivot_point(0.5, 0.5);
    return {picture, width, height, content: null};
}

export class PhotosScene extends PhotoScene {
    async load(cancellable = this._parentCancel) {
        await this._open(cancellable);
        this._cancel.set_error_if_cancelled();
        const width = this._width;
        const height = this._height;
        const gap = Math.round(0.55 * this._cqw);
        const half = Math.round((width - gap) / 2);
        const black = color(0);
        const makeLayer = () => {
            const actor = add(this.actor, new Clutter.Actor({width, height, opacity: 0, background_color: black,
                offscreen_redirect: Clutter.OffscreenRedirect.AUTOMATIC_FOR_OPACITY}));
            return {actor,
                single: photoPanel(actor, 0, width, height, true),
                left: photoPanel(actor, 0, half, height, false),
                right: photoPanel(actor, half + gap, width - half - gap, height, false),
                panels: [], files: [], started: 0};
        };
        const current = makeLayer();
        const next = makeLayer();
        const shadeHeight = Math.min(height, 256);
        const shade = drawing(this.actor, {width: 1, height: shadeHeight}, (cr, _w, h) => {
            const gradient = new Cairo.LinearGradient(0, 0, 0, h);
            stop(gradient, 0, 0x141218, 0.18);
            stop(gradient, 0.22, 0x141218, 0);
            stop(gradient, 0.62, 0x141218, 0);
            stop(gradient, 1, 0x141218, 0.46);
            cr.setSource(gradient);
            cr.paint();
        });
        shade.set_scale(width, height / shadeHeight);
        this._current = null;
        this._previous = null;
        this._next = null;
        this._pendingPortrait = null;
        if (!await this._nextLayer(current))
            throw new Error('No photos to show');
        this._cancel.set_error_if_cancelled();
        this._current = current;
        current.actor.opacity = 255;
        this._prepareLayer(next).catch(() => {});
    }

    async _nextLayer(layer) {
        const maxZoom = photoZoom(9);
        const shown = this._current ? this._current.files : [];
        while (this._source.photoCount > shown.length || this._pendingPortrait) {
            const photo = await this._takePhoto(this._width * maxZoom, this._height * maxZoom, false, !this._pendingPortrait);
            this._cancel.set_error_if_cancelled();
            const {portrait, photos} = choosePhotoLayer(this._pendingPortrait, photo);
            this._pendingPortrait = portrait;
            if (!photo && !photos.length)
                return false;
            if (!photos.length || (photos.length === shown.length && photos.every(({file}, i) => file === shown[i])))
                continue;
            layer.panels = photos.length === 2 ? [layer.left, layer.right] : [layer.single];
            layer.files = photos.map(({file}) => file);
            for (const [i, {image}] of photos.entries()) {
                this._cancel.set_error_if_cancelled();
                const panel = layer.panels[i];
                const crop = photos.length === 2 || image.width >= image.height;
                await this._upload(() => {
                    panel.content = photoContent(image, panel.width, panel.height, crop, panel.content);
                    panel.picture.content = panel.content;
                });
            }
            return true;
        }
        return false;
    }

    async _prepareLayer(layer) {
        for (const {picture, content} of layer.panels) {
            this._cancel.set_error_if_cancelled();
            await this._upload(() => {
                picture.content = null;
                clearPhotoContent(content);
            });
        }
        layer.panels = [];
        this._cancel.set_error_if_cancelled();
        if (await this._nextLayer(layer) && !this._cancel.is_cancelled()) {
            // Restacking queues a relayout, so do it before the fade.
            this.actor.set_child_above_sibling(layer.actor, this._current.actor);
            this._next = layer;
        }
    }

    _zoom(layer, seconds, animate) {
        const zoom = animate ? photoZoom(Math.max(0, seconds - layer.started)) : 1;
        for (const {picture} of layer.panels)
            picture.set_scale(zoom, zoom);
    }

    tick(seconds, _hour) {
        const animate = animationsEnabled();
        let current = this._current;
        if (photoHoldDone(seconds, current.started, this._next !== null)) {
            this._previous = current;
            current = this._current = this._next;
            this._next = null;
            current.started = seconds;
        }
        this._zoom(current, seconds, animate);
        const previous = this._previous;
        if (!previous)
            return;
        const fade = animate ? clamp((seconds - current.started) / PHOTO_FADE, 0, 1) : 1;
        // Fade in the upper layer over the still-opaque previous one.
        current.actor.opacity = Math.round(255 * fade);
        if (fade === 1) {
            previous.actor.opacity = 0;
            this._previous = null;
            this._prepareLayer(previous).catch(() => {});
        } else {
            this._zoom(previous, seconds, animate);
        }
    }

    destroy() {
        super.destroy();
        this._current = this._previous = this._next = null;
        this._pendingPortrait = null;
    }
}

function paintTriangle(cr, width, height, colors) {
    cr.scale(width / 100, height / 100);
    cr.moveTo(50, 6);
    cr.curveTo(56, 6, 60, 9, 63, 14);
    cr.lineTo(95, 72);
    cr.curveTo(101, 83, 95, 92, 84, 92);
    cr.lineTo(16, 92);
    cr.curveTo(5, 92, -1, 83, 5, 72);
    cr.lineTo(37, 14);
    cr.curveTo(40, 9, 44, 6, 50, 6);
    cr.closePath();
    const gradient = new Cairo.LinearGradient(3, 6, 68.8, 92);
    stop(gradient, 0, colors[0], 0.92);
    stop(gradient, 1, colors[1], 0.78);
    cr.setSource(gradient);
    cr.fillPreserve();
    cr.setSourceRGBA(1, 1, 1, 0.55);
    cr.setLineWidth(0.7);
    cr.stroke();
}

function driftBackground(parent, width, height, top, bottom) {
    const shrink = Math.min(1, 256 / Math.max(width, height));
    const rasterWidth = Math.max(1, Math.round(width * shrink));
    const rasterHeight = Math.max(1, Math.round(height * shrink));
    const actor = drawing(parent, {width: rasterWidth, height: rasterHeight}, (cr, w, h) => {
        cr.scale(w / width, h / height);
        const dx = Math.sin(160 * RADIANS), dy = -Math.cos(160 * RADIANS);
        const distance = (Math.abs(dx) * width + Math.abs(dy) * height) / 2;
        const gradient = new Cairo.LinearGradient(width / 2 - dx * distance, height / 2 - dy * distance,
            width / 2 + dx * distance, height / 2 + dy * distance);
        stop(gradient, 0, top);
        stop(gradient, 1, bottom);
        cr.setSource(gradient);
        cr.paint();
    });
    actor.set_scale(width / rasterWidth, height / rasterHeight);
    return actor;
}

export class DriftScene extends PhotoScene {
    async load(cancellable = this._parentCancel) {
        await this._open(cancellable);
        this._cancel.set_error_if_cancelled();
        driftBackground(this.actor, this._width, this._height, 0x1b1436, 0x0c081c);
        this._day = driftBackground(this.actor, this._width, this._height, 0xf7f3ff, 0xe6defb);
        this._fade = new SceneFade(1.5, cssEase);
        const cqw = this._cqw;
        const unit = cqw / this._scale;
        const cards = DRIFT_PHOTOS.map(([w, y, x, depth]) => {
            const width = Math.round(w * cqw);
            const height = Math.round(w * 0.64 * cqw);
            const actor = new Clutter.Actor({width, height, opacity: 0});
            add(actor, new St.Widget({width, height, style: `border-radius: ${1.5 * unit}px;
                box-shadow: 0 ${depth * unit}px ${depth * 2.4 * unit}px rgba(20,10,50,${0.12 + depth * 0.2});`}));
            const picture = add(actor, new Clutter.Actor({width, height, content_gravity: Clutter.ContentGravity.RESIZE_FILL}));
            return {actor, picture, width, height, radius: 1.5 * cqw, w, x, y, depth, rotation: 0,
                file: null, lastX: Infinity, recycling: false};
        });
        const triangles = DRIFT_TRIANGLES.map(([w, y, x, depth, rotation], i) => ({
            w, x, y, depth, rotation, i,
        }));
        this._items = [...cards, ...triangles].sort((a, b) => a.depth - b.depth);
        for (const item of this._items) {
            if (item.actor) {
                this.actor.add_child(item.actor);
            } else {
                const size = Math.round(item.w * cqw);
                item.actor = drawing(this.actor, {width: size, height: size},
                    (cr, w, h) => paintTriangle(cr, w, h, TRIANGLE_COLORS[item.i % 3]));
            }
            item.actor.set_pivot_point(0.5, 0.5);
        }
        this._largestCard = cards.reduce((largest, card) => card.width > largest.width ? card : largest);
        this._spare = null;
        await this._fillCards(cards, () => this._loadSpare());
    }

    async _loadSpare() {
        this._cancel.set_error_if_cancelled();
        // Never show one photo on two cards at once.
        const cards = this._items.filter(item => item.file);
        if (this._source.photoCount <= cards.length)
            return;
        const {width, height} = this._largestCard;
        let photo;
        do {
            photo = await this._takePhoto(width, height, true, true);
            this._cancel.set_error_if_cancelled();
        } while (photo && this._source.photoCount > cards.length && cards.some(card => card.file === photo.file));
        this._spare = this._source.photoCount > cards.length ? photo : null;
    }

    async _recycle(card) {
        const replaced = await this._upload(() => {
            if (!card.recycling)
                return false;
            const photo = this._spare;
            this._spare = null;
            this._putCard(card, photo);
            card.recycling = false;
            return true;
        });
        if (replaced)
            await this._loadSpare();
    }

    tick(seconds, hour) {
        this._day.opacity = Math.round(255 * this._fade.value(seconds, Number(isDay(hour)), animationsEnabled()));
        for (const item of this._items) {
            const {actor, x, y, depth, w, rotation} = item;
            const left = Math.round(driftX(seconds, x, depth, w) * this._cqw);
            const angle = driftAngle(seconds, x, depth, rotation);
            actor.translation_x = left;
            actor.translation_y = Math.round(driftY(seconds, x, y) * this._cqw);
            actor.rotation_angle_z = angle;
            if (item.file) {
                item.recycling = driftCanRecycle(item.recycling, item.lastX, left,
                    item.width, item.height, angle, this._width + depth * 2.4 * this._cqw + 1);
                item.lastX = left;
                if (item.recycling && this._spare && this._spare.file !== item.file && !this._uploadId)
                    this._recycle(item).catch(() => {});
            }
        }
    }

    destroy() {
        super.destroy();
        this._day = null;
        this._items = [];
        this._largestCard = this._spare = null;
    }
}

function lampContent() {
    const size = 128;
    const pixels = new Uint8Array(size * size * 4);
    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            const r = Math.hypot((x + 0.5) * 2 / size - 1, (y + 0.5) * 2 / size - 1);
            const i = (y * size + x) * 4;
            const core = clamp((0.1 - r) * size / 2 + 0.5, 0, 1);
            const ramp = Math.min(1, r / 0.3);
            const glow = r < 0.3 ? 0.62 - 0.42 * ramp : 0.2 * Math.max(0, (1 - r) / 0.7);
            pixels[i] = 255;
            pixels[i + 1] = Math.round(202 - 31 * ramp + (38 + 31 * ramp) * core);
            pixels[i + 2] = Math.round(125 - 33 * ramp + (82 + 33 * ramp) * core);
            pixels[i + 3] = Math.round(255 * (core + glow * (1 - core)));
        }
    }
    const content = St.ImageContent.new_with_preferred_size(size, size);
    if (!content.set_data(global.stage.context.get_backend().get_cogl_context(), pixels,
        Cogl.PixelFormat.RGBA_8888, size, size, size * 4))
        throw new Error('Could not upload clothesline lights');
    return content;
}

export class ClotheslineScene extends PhotoScene {
    static backdrop = 'clothesline';

    async load(cancellable = this._parentCancel) {
        await this._open(cancellable);
        this._cancel.set_error_if_cancelled();
        this._motion = new ClotheslineMotion();
        this._fade = new SceneFade(1, cssEase);
        this._yUnit = this._height / 62.5;
        this._rasterScale = Math.ceil(this._deviceScale);
        this._ropes = this._makeRopes();
        this._prints = PRINTS.map(([row, x, w, aspect]) => this._makePrint(row, x, w, aspect));
        this._lights = add(this.actor, new Clutter.Actor({width: this._width, height: this._height, opacity: 0}));
        const content = lampContent();
        const lampWidth = Math.round(8.4 * this._cqw);
        const lampHeight = Math.round(8.4 * this._yUnit);
        this._bulbs = [];
        for (let row = 0; row < 2; row++) {
            for (let x = 3; x < 100; x += 6.4) {
                const actor = add(this._lights, new Clutter.Actor({content,
                    content_gravity: Clutter.ContentGravity.RESIZE_FILL,
                    x: Math.round(x * this._cqw - lampWidth / 2),
                    y: Math.round((sag(row, x) + 0.9) * this._yUnit - lampHeight / 2),
                    width: lampWidth, height: lampHeight}));
                this._bulbs.push({actor, row, x});
            }
        }
        await this._fillCards(this._prints);
    }

    _makeRopes() {
        // Short overlapping segments share one texture, with transparent rows for filtering as they turn.
        const width = Math.round(2 * this._cqw) + 2;
        const height = Math.max(1, Math.round(0.17 * Math.sqrt(this._cqw * this._yUnit)));
        const content = solidContent(1, height * this._rasterScale, 0x4b4048ff, 0, this._rasterScale);
        return [0, 1].map(row => {
            const points = [];
            const segments = [];
            for (let x = -2; x <= 102; x += 2) {
                points.push(sag(row, x) * this._yUnit);
                if (x === 102)
                    break;
                const actor = add(this.actor, new Clutter.Actor({content, width, height: height + 2,
                    x: Math.round((x + 1) * this._cqw - width / 2), y: -height / 2 - 1}));
                actor.set_pivot_point(0.5, 0.5);
                segments.push(actor);
            }
            return {points, segments, width};
        });
    }

    _makePrint(row, x, w, aspect) {
        const cqw = this._cqw;
        const unit = cqw / this._scale;
        const frameWidth = Math.round(w * cqw);
        const frameHeight = Math.round(w * aspect * cqw);
        const edge = Math.round(0.75 * cqw);
        const width = frameWidth - 2 * edge;
        const height = frameHeight - edge - Math.round(2.7 * cqw);
        const actor = add(this.actor, new Clutter.Actor({opacity: 0, width: frameWidth, height: frameHeight,
            x: Math.round((x - w / 2) * cqw), y: Math.round(sag(row, x) * this._yUnit + 0.5 * cqw)}));
        actor.set_pivot_point(0.5, -0.6 * cqw / frameHeight);
        const raster = this._rasterScale;
        add(actor, new St.Widget({x: 1, y: 1, width: frameWidth - 2, height: frameHeight - 2,
            style: `background-color: #fbf8f3; box-shadow: ${0.5 * unit}px ${1.1 * unit}px ${1.9 * unit}px rgba(30,20,40,0.30);`}));
        add(actor, new Clutter.Actor({x: -1, y: -1, width: frameWidth + 2, height: frameHeight + 2,
            content: solidContent(frameWidth * raster, frameHeight * raster, 0xfbf8f3ff, raster, raster)}));
        drawing(actor, {x: Math.round(frameWidth / 2 - 0.42 * cqw), y: Math.round(-1.7 * cqw),
            width: Math.round(0.85 * cqw), height: Math.round(3.5 * cqw),
            style: `border-radius: ${0.2 * unit}px; box-shadow: ${0.12 * unit}px ${0.2 * unit}px ${0.4 * unit}px rgba(0,0,0,0.3);`},
        (cr, w, h) => {
            const wood = new Cairo.LinearGradient(0, 0, w, 0);
            stop(wood, 0, 0xd9ac78);
            stop(wood, 0.45, 0xefcfa2);
            stop(wood, 1, 0xc08f5c);
            rounded(cr, w, h, w * 0.2 / 0.85);
            cr.setSource(wood);
            cr.fill();
        });
        const picture = add(actor, new Clutter.Actor({x: edge, y: edge, width, height,
            content_gravity: Clutter.ContentGravity.RESIZE_FILL}));
        // Inset the tint's colored pixels so the pale frame's filtered edge stays exposed.
        const tint = add(actor, new Clutter.Actor({width: frameWidth, height: frameHeight,
            content: solidContent((frameWidth - 2) * raster, (frameHeight - 2) * raster, 0x0b0820ff, raster, raster),
            opacity: 0}));
        return {actor, picture, tint, width, height, row, x};
    }

    gust() {
        return this._motion.gust;
    }

    tick(seconds, hour) {
        const motion = this._motion;
        motion.step(seconds, this._data.wind);
        const night = this._fade.value(seconds, Number(!clotheslineIsDay(hour)), animationsEnabled());
        this._lights.opacity = Math.round(255 * night);
        const dx = 2 * this._cqw;
        for (let row = 0; row < this._ropes.length; row++) {
            const {points, segments, width} = this._ropes[row];
            let y = points[0] + motion.offset(row, -2) * this._yUnit;
            for (let i = 0; i < segments.length; i++) {
                const next = points[i + 1] + motion.offset(row, 2 * i) * this._yUnit;
                const dy = next - y;
                const segment = segments[i];
                segment.translation_y = (next + y) / 2;
                segment.rotation_angle_z = Math.atan2(dy, dx) / RADIANS;
                segment.scale_x = (Math.hypot(dx, dy) + 2) / width;
                y = next;
            }
        }
        for (const {actor, row, x} of this._bulbs)
            actor.translation_y = Math.round(motion.offset(row, x) * this._yUnit);
        for (let i = 0; i < this._prints.length; i++) {
            const {actor, tint, row, x} = this._prints[i];
            actor.translation_y = Math.round(motion.offset(row, x) * this._yUnit);
            actor.rotation_angle_x = motion.tilt(i);
            actor.rotation_angle_z = motion.swing(i);
            tint.opacity = Math.round(255 * 0.22 * night);
        }
    }

    destroy() {
        super.destroy();
        this._ropes = [];
        this._prints = [];
        this._bulbs = [];
        this._lights = null;
    }
}
