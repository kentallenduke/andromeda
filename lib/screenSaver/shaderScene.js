import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {streamPixbufFallback} from '../widgets/imagePixbuf.js';
import {Betta} from './betta.js';
import {bettaMesh} from './bettaMesh.js';
import {BettaPass} from './bettaPass.js';
import {FILM_PLANES, FilmReader} from './film.js';
import {blow, mapDetail, pal, RADIANS, sunOver, WX} from './sceneData.js';
import {renderSize} from './pacer.js';
import {HEAD, MAIN, SCENE_SHADERS} from './shaders.js';

const PICTURES = {
    dunes: ['dunes.jpg', 'dunes-map.png', 'moon.jpg', 'dunes-shape.jpg'],
    tea: ['tea.jpg', 'tea-map.jpg'],
    mountains: ['mountains.jpg', 'mountains-map.png', 'moon.jpg', 'mountains-shape.jpg'],
    seashore: ['seashore.jpg', null, 'moon.jpg'],
    sky: [null, null, 'moon.jpg'],
    galaxy: ['galaxy.jpg', 'galaxy-stars.jpg'],
    earth: ['earth-day.jpg', 'earth-night.jpg', 'earth-maps.jpg'],
    jupiter: ['jupiter.jpg'],
};
const SAMPLERS = ['uD', 'uN', 'uC', 'uS'];

// Cogl finds an already built program by its snippet object, so every start of a scene shares one.
const snippets = {};
function sceneSnippet(id) {
    return snippets[id] ??= Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT,
        `${HEAD.replace('uniform float uT, uH;', 'uniform float uT; uniform float uH;')}\n${SCENE_SHADERS[id]}`, MAIN);
}

class Uniforms {
    constructor(pipeline, id) {
        this._pipeline = pipeline;
        this._locations = {};
        const names = [...SAMPLERS, 'uR', 'uT', 'uH', 'uW', 'uE', 'uM', 'uFilm'];
        if (id === 'prism')
            names.push('uP', 'uG', 'uF', 'uZ', 'uB', 'uL', 'uY');
        for (const name of names)
            this._locations[name] = pipeline.get_uniform_location(name);
    }

    int(name, value) {
        this._pipeline.set_uniform_1i(this._locations[name], value);
    }

    float(name, value) {
        this._pipeline.set_uniform_1f(this._locations[name], value);
    }

    vector(name, values, size = values.length, count = 1) {
        this._pipeline.set_uniform_float(this._locations[name], size, count, values);
    }
}

export class ShaderScene {
    static fps = {
        dunes: 30, tea: 20, mountains: 20, seashore: 25, sky: 20,
        galaxy: 20, earth: 20, jupiter: 30, prism: 30, clothesline: 30,
    };

    constructor({id, width, height, pixelWidth, pixelHeight, data, extension, scenePath, gust}) {
        this.actor = new Clutter.Actor({width, height, content_gravity: Clutter.ContentGravity.RESIZE_FILL});
        this._id = id;
        this._data = data;
        this._pixelWidth = pixelWidth;
        this._pixelHeight = pixelHeight;
        this._scenePath = scenePath;
        this._gust = gust;
        this._helper = `${extension.path}/screen-saver-film.js`;
        this._idle = 0;
        this._resume = null;
        this._destroyed = false;
        this._film = null;
        this._filmTextures = [];
        this._filmShown = false;
        this._fish = null;
        this._bettaPass = null;
        this._wind = [0, 0, 0, 0];
        this._earth = [0, 0, 0, 0];
        this._detail = [0, 0];
    }

    async load(cancellable) {
        const ctx = this._ctx = global.stage.context.get_backend().get_cogl_context();
        const pipeline = this._pipeline = Cogl.Pipeline.new(ctx);
        const files = PICTURES[this._id] ?? [];
        const layers = this._id === 'seashore' ? 4 : Math.max(1, files.length);
        const dummy = Cogl.Texture2D.new_with_size(ctx, 1, 1);
        // Cogl assigns texture units in layer order, including unused samplers.
        for (let layer = 0; layer < layers; layer++)
            pipeline.set_layer_texture(layer, dummy);
        for (const [layer, name] of files.entries()) {
            if (!name)
                continue;
            const file = Gio.File.new_for_path(this._scenePath(name));
            const pixbuf = await streamPixbufFallback(file, -1, -1, cancellable);
            await this._nextUpload(cancellable);
            const format = pixbuf.has_alpha ? Cogl.PixelFormat.RGBA_8888 : Cogl.PixelFormat.RGB_888;
            const texture = Cogl.Texture2D.new_from_data(ctx, pixbuf.width, pixbuf.height,
                format, pixbuf.rowstride, pixbuf.get_pixels());
            this._bind(layer, texture);
            if (this._id === 'seashore' && layer === 0)
                this._still = texture;
        }
        pipeline.add_snippet(sceneSnippet(this._id));
        this._uniforms = new Uniforms(pipeline, this._id);
        SAMPLERS.forEach((name, layer) => this._uniforms.int(name, layer));
        if (this._id === 'prism') {
            const mesh = bettaMesh();
            let piece;
            do {
                await this._nextUpload(cancellable);
                piece = mesh.next();
            } while (!piece.done);
            await this._nextUpload(cancellable);
            this._bettaPass = new BettaPass(ctx, piece.value);
            this._bind(0, this._bettaPass.texture);
            this._position = Array(4);
            this._bubbles = Array(20);
            this._back = Array(5);
        }
        if (this._id === 'seashore') {
            this._uniforms.int('uFilm', 0);
            try {
                for (const {width, height, size} of FILM_PLANES) {
                    await this._nextUpload(cancellable);
                    this._filmTextures.push(Cogl.Texture2D.new_from_data(ctx, width, height,
                        Cogl.PixelFormat.R_8, width, new Uint8Array(size)));
                }
                this._film = new FilmReader(this._helper, this._scenePath('seashore.webm'));
            } catch (error) {
                if (cancellable.is_cancelled() || this._destroyed)
                    throw error;
                this._filmTextures = [];
            }
        }
    }

    async _nextUpload(cancellable) {
        if (this._destroyed || cancellable.is_cancelled())
            throw new Error('Scene load cancelled');
        await new Promise(resolve => {
            this._resume = resolve;
            this._idle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                this._idle = 0;
                this._resume = null;
                resolve();
                return GLib.SOURCE_REMOVE;
            });
        });
        if (this._destroyed || cancellable.is_cancelled())
            throw new Error('Scene load cancelled');
    }

    _bind(layer, texture) {
        const pipeline = this._pipeline;
        pipeline.set_layer_texture(layer, texture);
        pipeline.set_layer_filters(layer, Cogl.PipelineFilter.LINEAR_MIPMAP_LINEAR, Cogl.PipelineFilter.LINEAR);
        pipeline.set_layer_wrap_mode(layer, Cogl.PipelineWrapMode.CLAMP_TO_EDGE);
        if (this._id === 'earth' || this._id === 'jupiter')
            pipeline.set_layer_wrap_mode_s(layer, Cogl.PipelineWrapMode.REPEAT);
    }

    setFilmRunning(running) {
        if (running)
            this._film?.start();
        else
            this._film?.stop();
    }

    _updateFilm() {
        const film = this._film;
        if (!film)
            return;
        try {
            const frame = film.takeFrame();
            if (frame) {
                for (let i = 0; i < FILM_PLANES.length; i++) {
                    if (!this._filmTextures[i].set_data(Cogl.PixelFormat.R_8, FILM_PLANES[i].width, frame[i], 0))
                        throw new Error('Film plane upload failed');
                }
                this._showFilm(true);
                return;
            }
        } catch {
            film.stop();
            this._film = null;
        }
        if (!film.live)
            this._showFilm(false);
    }

    _showFilm(shown) {
        if (this._filmShown === shown)
            return;
        if (shown) {
            for (let i = 0; i < FILM_PLANES.length; i++)
                this._bind(FILM_PLANES[i].layer, this._filmTextures[i]);
        } else {
            this._pipeline.set_layer_texture(0, this._still);
        }
        this._uniforms.int('uFilm', Number(shown));
        this._filmShown = shown;
    }

    resize(sizeStep, seconds, hour, first = false) {
        const [width, height] = renderSize(this._pixelWidth, this._pixelHeight, sizeStep);
        if (width === this._width && height === this._height)
            return;
        const texture = Cogl.Texture2D.new_with_size(this._ctx, width, height);
        const framebuffer = Cogl.Offscreen.new_with_texture(texture);
        framebuffer.allocate();
        framebuffer.orthographic(0, 0, width, height, -1, 1);
        this._framebuffer = framebuffer;
        this._width = width;
        this._height = height;
        this._uniforms.vector('uR', [width, height]);
        this._detail[1] = mapDetail(this._id, height);
        this._uniforms.vector('uM', this._detail);
        this._draw(seconds, hour);
        if (first)
            framebuffer.finish();
        this.actor.set_content(Clutter.TextureContent.new_from_texture(texture, null));
    }

    tick(seconds, hour) {
        this._updateFilm();
        this._draw(seconds, hour);
        this.actor.queue_redraw();
    }

    _drawPrism(seconds, hour) {
        if (!this._fish) {
            this._fish = new Betta(GLib.random_int(), seconds);
            this._lastSeconds = seconds;
            this._palette = pal(hour);
        } else {
            pal(hour, this._palette);
        }
        const fish = this._fish;
        fish.advance(seconds - this._lastSeconds);
        this._lastSeconds = seconds;
        const frame = this._bettaPass.draw(fish, this._palette);
        this._position[0] = fish.x;
        this._position[1] = fish.y;
        this._position[2] = fish.size;
        this._position[3] = fish.z;
        this._bubbles.fill(0);
        this._back.fill(0);
        for (let i = 0; i < fish.bubbles.length; i++) {
            const b = fish.bubbles[i];
            this._bubbles[i * 4] = b.x;
            this._bubbles[i * 4 + 1] = b.y;
            this._bubbles[i * 4 + 2] = b.r;
            this._bubbles[i * 4 + 3] = Math.min(1, b.age * 5) * Math.min(1, (7 - b.age) * .7);
            this._back[i] = b.back;
        }
        const uniforms = this._uniforms;
        uniforms.vector('uP', this._palette.c, 3, 8);
        uniforms.vector('uG', this._palette.g);
        uniforms.vector('uW', this._palette.w);
        uniforms.vector('uF', this._position);
        uniforms.vector('uZ', frame);
        uniforms.vector('uB', this._bubbles, 4, 5);
        uniforms.vector('uY', fish.through, 1, 5);
        uniforms.vector('uL', this._back, 1, 5);
    }

    _draw(seconds, hour) {
        const uniforms = this._uniforms;
        uniforms.float('uH', hour);
        switch (this._id) {
        case 'dunes':
            uniforms.vector('uW', blow(seconds, this._data.wind, this._wind));
            break;
        case 'clothesline':
            this._wind[1] = this._gust();
            uniforms.vector('uW', this._wind);
            break;
        case 'sky':
            uniforms.vector('uW', WX[this._data.sky]);
            break;
        case 'earth': {
            const {now, place} = this._data;
            this._earth[0] = (place ? place[0] : 35) * RADIANS;
            this._earth[1] = (place ? place[1] : -now.getTimezoneOffset() / 4) * RADIANS;
            uniforms.vector('uE', sunOver(hour, now, this._earth, 2));
            break;
        }
        case 'prism':
            this._drawPrism(seconds, hour);
            seconds = this._fish.time;
            break;
        }
        uniforms.float('uT', seconds);
        this._framebuffer.draw_rectangle(this._pipeline, 0, 0, this._width, this._height);
    }

    destroy() {
        if (this._destroyed)
            return;
        this._destroyed = true;
        if (this._idle) {
            GLib.source_remove(this._idle);
            this._idle = 0;
            this._resume();
            this._resume = null;
        }
        this._film?.stop();
        this._film = null;
        this._fish = this._bettaPass = null;
        this.actor.destroy();
        this._framebuffer = this._pipeline = this._uniforms = this._still = null;
        this._filmTextures = [];
    }
}
