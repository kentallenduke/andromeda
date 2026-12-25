import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GWeather from 'gi://GWeather';
import St from 'gi://St';

import {isDisposed} from '../a11y.js';
import {easeActor} from '../motion.js';
import {animationsEnabled} from '../titlePan.js';
import {temperatureText, weatherClient, weatherGicon, weatherInfo} from '../weather.js';
import {weatherCondition} from '../widgets/weather.js';
import {INTRO_EASE} from './intro.js';
import {SaverOverlay} from './overlay.js';
import {nextMinuteDelay, Pacer, sceneRate} from './pacer.js';
import {clockHour, fallbackScenes, skyForIcon, windForSpeed} from './sceneData.js';
import {ShaderScene} from './shaderScene.js';

const FIRST_FRAME_MS = 4000;
const PHOTO_SCENES = ['photos', 'drift', 'clothesline'];
const nowMs = () => GLib.get_monotonic_time() / 1000;

function monitorViews(monitor) {
    return (global.stage.peek_stage_views() ?? []).filter(view => {
        const box = view.layout;
        return box.x < monitor.x + monitor.width && box.x + box.width > monitor.x &&
            box.y < monitor.y + monitor.height && box.y + box.height > monitor.y;
    });
}

function sceneClass(id) {
    if (id === 'overlap')
        return import('./overlap.js').then(({OverlapScene}) => OverlapScene);
    if (PHOTO_SCENES.includes(id)) {
        return import('./photoScenes.js').then(({PhotosScene, DriftScene, ClotheslineScene}) =>
            ({photos: PhotosScene, drift: DriftScene, clothesline: ClotheslineScene})[id]);
    }
    return null;
}

export class SaverHost {
    constructor({cover, monitor, settings, extension, power}) {
        this._power = power;
        this._data = {weather: null, sky: 'Partly cloudy', wind: 'Breezy', place: null, dateText: '', now: new Date()};
        this._views = monitorViews(monitor);
        const scale = this._views[0]?.get_scale() ?? global.display.get_monitor_scale(monitor.index);
        const {x, y, width, height} = monitor;
        this._options = {width, height, settings, extension, data: this._data,
            pixelWidth: Math.round(width * scale), pixelHeight: Math.round(height * scale)};

        this._running = false;
        this._destroyed = false;
        this._generation = 0;
        this._pending = null;
        this._current = null;
        this._timer = 0;
        this._resizeIdle = 0;
        this._paintId = 0;
        this._reported = new Set();
        this._remaining = [];
        this._pacer = new Pacer(nowMs);
        this._period = 0;
        this._seconds = 0;
        this._lastTime = 0;
        this._sizeStep = 1;

        this._actor = new Clutter.Actor({x, y, width, height, clip_to_allocation: true});
        this._sceneActor = new Clutter.Actor({width, height});
        this._sceneActor.set_pivot_point(0.5, 0.5);
        this._actor.add_child(this._sceneActor);
        this._overlay = new SaverOverlay(this._options);
        this._overlay.actor.offscreen_redirect = Clutter.OffscreenRedirect.AUTOMATIC_FOR_OPACITY;
        this._actor.add_child(this._overlay.actor);
        cover.add_child(this._actor);

        this._weather = weatherClient();
        this._weather?.connectObject('changed', () => this._syncWeather(), this);
        this._syncWeather();
        this._motion = St.Settings.get();
        this._animate = animationsEnabled();
        this._motion.connectObject('notify::enable-animations', () => this._syncMotion(),
            'notify::reduced-motion', () => this._syncMotion(), this);
    }

    introduce({delay, settle, overlayDelay}) {
        this._sceneActor.set_scale(1.05, 1.05);
        this._overlay.actor.opacity = 0;
        easeActor(this._sceneActor, {scale_x: 1, scale_y: 1, delay, duration: settle}, INTRO_EASE);
        easeActor(this._overlay.actor, {opacity: 255, delay: delay + overlayDelay, duration: 1200}, INTRO_EASE);
    }

    cancelIntro() {
        this._sceneActor.remove_all_transitions();
        this._overlay.actor.remove_all_transitions();
    }

    fadeOut() {
        // Stop the pacer and the film, keeping the last frame attached until destroy().
        this.stop();
        this._weather?.disconnectObject(this);
        this._motion.disconnectObject(this);
        this._overlay.freeze();
        this.cancelIntro();
        easeActor(this._sceneActor, {scale_x: 1.04, scale_y: 1.04, duration: 700}, INTRO_EASE);
        easeActor(this._overlay.actor, {opacity: 0, duration: 200}, INTRO_EASE);
    }

    _finishIntro() {
        this.cancelIntro();
        this._sceneActor.set_scale(1, 1);
        this._overlay.actor.opacity = 255;
    }

    _syncWeather() {
        const client = this._weather;
        const info = weatherInfo(client);
        this._data.weather = null;
        const icon = info ? weatherGicon(info) : null;
        this._data.sky = skyForIcon(icon instanceof Gio.FileIcon
            ? icon.get_file().get_basename().replace(/\.svg$/u, '') : info?.get_icon_name());
        this._data.wind = 'Breezy';
        this._data.place = null;
        if (info) {
            const [windOk, mph] = info.get_value_wind(GWeather.SpeedUnit.MPH);
            this._data.wind = windForSpeed(windOk ? mph : NaN);
            const location = info.get_location();
            if (location?.has_coords())
                this._data.place = location.get_coords();
            const temperature = temperatureText(info);
            if (temperature)
                this._data.weather = {text: weatherCondition(info), temperature, icon};
        }
        this._overlay.syncWeather();
    }

    get resumeScenes() {
        const candidate = this._current ?? this._pending;
        return candidate ? [candidate.id, ...this._remaining] : [...this._remaining];
    }

    async load(sceneId, scenes = fallbackScenes(sceneId)) {
        if (this._destroyed)
            return null;
        const generation = ++this._generation;
        try {
            this._clearTimers();
            this._cancelPending();
            this._dropCurrent();
            this._remaining = [...scenes];
            this._pacer = new Pacer(nowMs);
            this._reported.clear();
            return await this._nextScene(generation);
        } catch (error) {
            this._report(sceneId, error);
            return null;
        }
    }

    async _nextScene(generation) {
        while (generation === this._generation && this._remaining.length) {
            const id = this._remaining.shift();
            const candidate = {id, cancel: new Gio.Cancellable(), scene: null, shader: null, fps: 0};
            this._pending = candidate;
            try {
                if (!await this._firstFrame(candidate))
                    continue;
                if (generation !== this._generation)
                    return null;
                this._attach(candidate);
                this._overlay.setScene(id, clockHour(this._data.now));
                this._current = candidate;
                this._pending = null;
                this._pacer.reset();
                this._sizeStep = this._pacer.sizeStep;
                this._lastTime = nowMs();
                if (this._running)
                    this._resume();
                return id;
            } catch (error) {
                if (generation === this._generation) {
                    this._report(id, error);
                    if (this._current === candidate) {
                        this._clearTimers();
                        this._current = null;
                    }
                    this._overlay.setScene(null);
                }
            } finally {
                if (this._current !== candidate) {
                    if (this._pending === candidate)
                        this._pending = null;
                    this._dispose(candidate);
                }
            }
        }
        return null;
    }

    async _firstFrame(candidate) {
        const {cancel} = candidate;
        const started = nowMs();
        let timeout;
        let cancelled;
        const limit = new Promise((resolve, reject) => {
            cancelled = cancel.connect(() => resolve(false));
            timeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, FIRST_FRAME_MS, () => {
                timeout = 0;
                reject(new Error('No first frame within four seconds'));
                return GLib.SOURCE_REMOVE;
            });
        });
        try {
            const ready = await Promise.race([this._build(candidate), limit]);
            if (ready && nowMs() - started > FIRST_FRAME_MS)
                throw new Error('No first frame within four seconds');
            return ready;
        } finally {
            cancel.disconnect(cancelled);
            if (timeout)
                GLib.source_remove(timeout);
        }
    }

    async _build(candidate) {
        const {id, cancel} = candidate;
        const actorScene = sceneClass(id);
        const hasShader = Object.hasOwn(ShaderScene.fps, id);
        if (!actorScene && !hasShader)
            return false;
        const needsPictures = hasShader && id !== 'prism' && id !== 'clothesline';
        let scenePath;
        if (needsPictures) {
            const files = await import('./sceneFiles.js');
            if (cancel.is_cancelled() || !files.sceneReady(id))
                return false;
            scenePath = files.scenePath;
        }
        const options = {...this._options, cancellable: cancel, scenePath};
        if (actorScene) {
            const Scene = await actorScene;
            if (cancel.is_cancelled())
                return false;
            const scene = candidate.scene = new Scene(options);
            candidate.fps = Scene.fps;
            await scene.load(cancel);
            if (cancel.is_cancelled())
                return false;
        }
        const backdrop = candidate.scene?.constructor.backdrop;
        if (hasShader && (!actorScene || backdrop)) {
            const shader = candidate.shader = new ShaderScene({...options, id: backdrop ?? id,
                gust: backdrop ? () => candidate.scene.gust() : null});
            candidate.fps ||= ShaderScene.fps[id];
            await shader.load(cancel);
            if (cancel.is_cancelled())
                return false;
        }
        if (!Number.isFinite(candidate.fps) || candidate.fps <= 0)
            throw new Error('Scene frame rate is invalid');
        this._seconds = id === 'photos' ? 0 : 40;
        this._data.now = new Date();
        const hour = clockHour(this._data.now);
        candidate.scene?.tick(this._seconds, hour);
        candidate.shader?.resize(this._pacer.sizeStep, this._seconds, hour, true);
        return true;
    }

    _attach({scene, shader}) {
        if (shader)
            this._sceneActor.add_child(shader.actor);
        if (scene)
            this._sceneActor.add_child(scene.actor);
    }

    start() {
        if (this._running || this._destroyed)
            return;
        this._running = true;
        this._paintId = global.stage.connect('after-paint', (_stage, view) => {
            if (!this._views.length || this._views.includes(view))
                this._pacer.painted();
        });
        this._resume();
    }

    _resume() {
        if (!this._current)
            return;
        this._current.shader?.setFilmRunning(this._animate);
        this._lastTime = nowMs();
        this._schedule();
    }

    _interval() {
        if (!this._animate)
            return nextMinuteDelay(Date.now());
        const {id, fps} = this._current;
        const fpsNow = sceneRate(id, fps, this._power.onBattery);
        return Math.ceil(1000 / (fpsNow * this._pacer.rateFactor));
    }

    _schedule(interval = this._interval()) {
        this._period = interval;
        this._timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, interval, () => this._tick());
    }

    _tick() {
        try {
            const {scene, shader} = this._current;
            const actor = scene ? scene.actor : shader.actor;
            if (actor.mapped) {
                const now = nowMs();
                if (this._animate || this._current.id === 'photos')
                    this._seconds += (now - this._lastTime) / 1000;
                this._lastTime = now;
                if (this._animate)
                    this._pacer.adapt();
                if (this._pacer.tick()) {
                    if (shader && this._sizeStep !== this._pacer.sizeStep) {
                        this._timer = 0;
                        this._queueResize();
                        return GLib.SOURCE_REMOVE;
                    }
                    this._data.now = new Date();
                    const hour = clockHour(this._data.now);
                    scene?.tick(this._seconds, hour);
                    shader?.tick(this._seconds, hour);
                    this._overlay.setHour(hour);
                    if (scene && !shader)
                        actor.queue_redraw();
                }
            } else {
                this._pacer.reset();
                this._lastTime = nowMs();
            }
            const interval = this._interval();
            if (!this._animate || interval !== this._period) {
                this._timer = 0;
                this._schedule(interval);
                return GLib.SOURCE_REMOVE;
            }
            return GLib.SOURCE_CONTINUE;
        } catch (error) {
            this._timer = 0;
            this._failCurrent(error);
            return GLib.SOURCE_REMOVE;
        }
    }

    _queueResize() {
        this._resizeIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._resizeIdle = 0;
            try {
                this._data.now = new Date();
                const hour = clockHour(this._data.now);
                this._sizeStep = this._pacer.sizeStep;
                this._current.shader.resize(this._sizeStep, this._seconds, hour);
                this._overlay.setHour(hour);
                this._schedule();
            } catch (error) {
                this._failCurrent(error);
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    _failCurrent(error) {
        this._report(this._current.id, error);
        this._dropCurrent();
        this._nextScene(this._generation).catch(error => this._report('fallback', error));
    }

    _report(id, error) {
        if (this._reported.has(id))
            return;
        this._reported.add(id);
        logError(error, `Andromeda screen saver: ${id}`);
    }

    _syncMotion() {
        this._animate = animationsEnabled();
        if (!this._animate)
            this._finishIntro();
        if (!this._running || !this._current)
            return;
        this._clearTimers();
        this._pacer.reset();
        this._current.shader?.setFilmRunning(this._animate);
        // Refresh the still as soon as motion is turned off.
        this._period = 0;
        this._timer = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => this._tick());
    }

    _clearTimers() {
        if (this._timer)
            GLib.source_remove(this._timer);
        if (this._resizeIdle)
            GLib.source_remove(this._resizeIdle);
        this._timer = this._resizeIdle = 0;
    }

    _dispose(candidate) {
        candidate.cancel.cancel();
        const {scene, shader} = candidate;
        candidate.scene = candidate.shader = null;
        for (const part of [scene, shader]) {
            try {
                part?.destroy();
            } catch (error) {
                this._report(candidate.id, error);
                if (!isDisposed(part.actor))
                    part.actor.destroy();
            }
        }
    }

    _cancelPending() {
        if (!this._pending)
            return;
        const candidate = this._pending;
        this._pending = null;
        this._dispose(candidate);
    }

    _dropCurrent() {
        if (!this._current)
            return;
        const candidate = this._current;
        this._current = null;
        this._finishIntro();
        this._overlay.setScene(null);
        this._dispose(candidate);
    }

    stop() {
        this._running = false;
        this._generation++;
        this._clearTimers();
        if (this._paintId) {
            global.stage.disconnect(this._paintId);
            this._paintId = 0;
        }
        this._current?.shader?.setFilmRunning(false);
        this._cancelPending();
    }

    destroy() {
        if (this._destroyed)
            return;
        this._destroyed = true;
        this.stop();
        this._weather?.disconnectObject(this);
        this._motion.disconnectObject(this);
        this._dropCurrent();
        this._overlay.destroy();
        this._actor.destroy();
    }
}
