import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import St from '../lib/st.js';

import {adjustAnimationTime} from 'resource:///org/gnome/shell/misc/animationUtils.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {WINDOW_ANIMATION_TIME} from 'resource:///org/gnome/shell/ui/windowManager.js';

import {isUserSession} from '../lib/sessionMode.js';
import {sessionExit} from '../lib/sessionExit.js';
import {topBarActor, topBarSurface} from '../lib/topBars.js';

const BARS = ['panel', 'taskbar'];

function snapshot(source, monitor) {
    // Stock can hide its chrome before we run. Clutter keeps the allocation used
    // by get_transformed_extents(), even though has_allocation() returns false.
    const allocation = source.allocation;
    if (!(allocation.get_width() > 0 && allocation.get_height() > 0))
        return null;
    const opacity = source.get_paint_opacity();
    const extents = source.get_transformed_extents();
    const [x, y, width, height] = [extents.get_x(), extents.get_y(),
        extents.get_width(), extents.get_height()].map(Math.round);
    return opacity && width > 0 && height > 0 &&
        x < monitor.x + monitor.width && x + width > monitor.x &&
        y < monitor.y + monitor.height && y + height > monitor.y
        ? {source, x, y, width, height, opacity} : null;
}

export class FullscreenBarsFeature {
    constructor(extension) {
        this._extension = extension;
        this._monitors = new Map();
    }

    enable() {
        this._syncMonitors();
        global.display.connectObject('in-fullscreen-changed', () => this._syncFullscreen(), this);
        Main.layoutManager.connectObject('monitors-changed', () => this._syncMonitors(), this);
        const cancelIfHidden = () => {
            if (!this._canSlide())
                this._cancelSlides();
        };
        global.window_group.connectObject('notify::visible', cancelIfHidden, this);
        St.Settings.get().connectObject('notify::enable-animations', cancelIfHidden,
            'notify::reduced-motion', cancelIfHidden, 'notify::slow-down-factor', cancelIfHidden, this);
        sessionExit.connectObject('session-exit', (_exit, ending) => {
            if (ending)
                this._cancelSlides();
        }, this);
    }

    disable() {
        for (const emitter of [global.display, global.window_group, Main.layoutManager,
            St.Settings.get(), sessionExit])
            emitter.disconnectObject(this);
        this._cancelSlides();
        this._monitors.clear();
    }

    isSliding(monitorIndex) {
        return Boolean(this._monitors.get(monitorIndex)?.slides.size);
    }

    isTaskbarSlidingIn(bar) {
        const slide = this._monitors.get(bar.monitorIndex)?.slides.get('taskbar');
        return slide?.source === bar && !slide.clone;
    }

    finishTaskbarSlideIn(bar) {
        const state = this._monitors.get(bar.monitorIndex);
        const slide = state?.slides.get('taskbar');
        if (slide?.source === bar && !slide.clone)
            this._stopSlide(state, 'taskbar');
    }

    _canSlide() {
        const settings = St.Settings.get();
        return isUserSession(Main.sessionMode) && global.window_group.visible && !sessionExit.ending &&
            settings.enable_animations && settings.reducedMotion !== St.ReducedMotion.REDUCE &&
            settings.slow_down_factor > 0;
    }

    _syncMonitors() {
        this._cancelSlides();
        this._monitors = new Map(Main.layoutManager.monitors.map(monitor => [monitor.index,
            {monitor, fullscreen: monitor.inFullscreen, slides: new Map(), overlay: null,
                shellwm: null, resizeTimeoutId: 0}]));
    }

    _sources(monitor) {
        const taskbar = this._extension._features.get('taskbar');
        return {panel: topBarActor(monitor.index),
            taskbar: taskbar?.getBarActor(monitor.index)};
    }

    _syncFullscreen() {
        const animate = this._canSlide();
        const wm = Main.wm;
        for (const state of this._monitors.values()) {
            const {monitor} = state;
            const fullscreen = monitor.inFullscreen;
            if (fullscreen === state.fullscreen)
                continue;
            state.fullscreen = fullscreen;
            this._disarmSlides(state);

            const sources = this._sources(monitor);
            for (const kind of BARS) {
                const source = sources[kind];
                const previous = state.slides.get(kind);
                const offset = previous && previous.source === source ? previous.offset : undefined;
                this._stopSlide(state, kind);
                if (!animate || !source)
                    continue;
                if (fullscreen) {
                    if (kind === 'taskbar' && (source._hidden || !source._alwaysShow && !source.mapped))
                        continue;
                    const rect = snapshot(source, monitor);
                    if (rect)
                        this._slideOut(state, kind, rect, offset);
                } else if (source.mapped && source.get_paint_opacity() &&
                    (kind === 'panel' || source._alwaysShow && !source._hidden)) {
                    // An autohide bar decides whether to return in syncVisibility().
                    // _setShown() already brings it in from its stash position.
                    this._slideIn(state, kind, source, offset);
                }
            }
            if (!state.slides.size)
                continue;
            const windows = global.get_window_actors().filter(actor =>
                actor.meta_window?.get_monitor() === monitor.index);
            if (wm?._shellwm && wm._resizing && windows.some(actor => wm._resizePending?.has(actor))) {
                this._armSlides(state, wm._shellwm);
                continue;
            }
            const zoom = this._runningZoom(windows);
            for (const slide of state.slides.values())
                this._startSlide(state, slide, {zoom, waitForPaint: slide.clone && !zoom});
        }
    }

    _runningZoom(windows) {
        for (const actor of windows) {
            if (!Main.wm?._resizing?.has(actor))
                continue;
            const transition = actor.get_transition('scale-x') ?? actor.get_transition('scale-y');
            if (transition?.is_playing())
                return transition;
        }
        return null;
    }

    _slideOut(state, kind, rect, offset) {
        const {monitor} = state;
        if (!state.overlay) {
            const {x, y, width, height} = monitor;
            const actor = new Clutter.Actor({x, y, width, height, reactive: false, clip_to_allocation: true,
                name: 'andromeda-fullscreen-bar-slide'});
            Shell.util_set_hidden_from_pick(actor, true);
            Main.layoutManager.addTopChrome(actor);
            Main.layoutManager.untrackChrome(actor);
            const overlay = {actor, held: true};
            state.overlay = overlay;
            actor.connect('destroy', () => {
                if (state.overlay === overlay) {
                    state.overlay = null;
                    for (const [kind, slide] of state.slides) {
                        if (slide.clone)
                            this._stopSlide(state, kind);
                    }
                }
                this._releaseOverlay(overlay);
            });
            global.compositor.disable_unredirect();
        }
        const {source, x, y, width, height, opacity} = rect;
        const clone = new Clutter.Clone({source, x: x - monitor.x, y: y - monitor.y, width, height, opacity,
            reactive: false, name: `andromeda-fullscreen-${kind}-clone`});
        state.overlay.actor.add_child(clone);
        this._createSlide(state, kind, source, [clone], offset ?? 0,
            kind === 'panel' ? -height : source._stashDistance, clone);
        state.overlay.actor.queue_redraw();
    }

    _slideIn(state, kind, source, offset) {
        const panel = kind === 'panel';
        // Move the painted parts inside their chrome. The tracked actors keep
        // their struts and monitor assignment even next to another monitor.
        const surface = panel ? topBarSurface(state.monitor.index) : null;
        const actors = panel ? [surface] : [source._background, source.row];
        const distance = panel ? -surface.height : source._stashDistance;
        this._createSlide(state, kind, source, actors, offset ?? distance, 0);
    }

    _createSlide(state, kind, source, actors, from, to, clone = null) {
        const panel = kind === 'panel';
        const property = panel ? 'translation_y' : source._stashTranslation;
        // Shell's actor.ease() acquires an unredirect hold per actor. Use the
        // window zoom's timing with one explicit hold per clone group.
        // Keep the clock on the monitor even as the painted actors slide off it.
        const timeline = new Clutter.Timeline({actor: clone ? state.overlay.actor : source});
        timeline.set_progress_mode(Clutter.AnimationMode.EASE_OUT_QUAD);
        const slide = {source, actors, property, clone, timeline,
            clip: source.clip_to_allocation, offset: from};
        if (!clone)
            source.clip_to_allocation = true;
        slide.update = (progress = timeline.get_progress()) => {
            slide.offset = from + (to - from) * progress;
            for (const actor of actors)
                actor[property] = slide.offset;
        };
        slide.update(0);
        slide.destroyId = source.connect('destroy', () => this._stopSlide(state, kind, true));
        state.slides.set(kind, slide);
        timeline.connectObject('new-frame', () => {
            slide.syncZoom?.();
            slide.update();
        }, 'completed', () => this._stopSlide(state, kind), this);
    }

    _startSlide(state, slide, {waitForPaint = false, zoom} = {}) {
        const {timeline} = slide;
        const start = () => {
            const duration = Math.max(1, Math.round(adjustAnimationTime(WINDOW_ANIMATION_TIME)));
            timeline.set_duration(duration);
            timeline.start();
            if (zoom) {
                slide.syncZoom = () => {
                    if (zoom.is_playing())
                        timeline.advance(Math.min(zoom.get_elapsed_time(), duration));
                };
                const follow = () => {
                    slide.syncZoom();
                    // advance() moves the clock without emitting new-frame.
                    slide.update();
                };
                // A window that spans two monitors can zoom on the other monitor's clock, or tick after the bars.
                slide.zoom = zoom;
                zoom.connectObject('new-frame', follow, slide);
                follow();
            }
        };
        if (waitForPaint) {
            const overlay = state.overlay.actor;
            // Paint the clone at its starting offset before starting its clock.
            slide.paintId = global.stage.connect('after-paint', (_stage, view) => {
                if (!overlay.mapped || !overlay.peek_stage_views().includes(view))
                    return;
                global.stage.disconnect(slide.paintId);
                slide.paintId = 0;
                start();
            });
        } else {
            start();
        }
    }

    _armSlides(state, shellwm) {
        state.shellwm = shellwm;
        const start = (zoom = null) => {
            this._disarmSlides(state);
            for (const slide of state.slides.values())
                this._startSlide(state, slide, {zoom});
        };
        // Stock's handler has already started the window zoom on this signal.
        shellwm.connectObject('size-changed', (_wm, actor) => {
            if (actor.meta_window?.get_monitor() === state.monitor.index && Main.wm?._resizing?.has(actor))
                start(this._runningZoom([actor]));
        }, state);
        state.resizeTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 400, () => {
            state.resizeTimeoutId = 0;
            start();
            return GLib.SOURCE_REMOVE;
        });
    }

    _disarmSlides(state) {
        state.shellwm?.disconnectObject(state);
        state.shellwm = null;
        if (state.resizeTimeoutId) {
            GLib.source_remove(state.resizeTimeoutId);
            state.resizeTimeoutId = 0;
        }
    }

    _stopSlide(state, kind, sourceDestroyed = false) {
        const slide = state.slides.get(kind);
        if (!slide)
            return;
        state.slides.delete(kind);
        const {timeline, source, actors, property, clone, clip} = slide;
        if (slide.paintId)
            global.stage.disconnect(slide.paintId);
        timeline.disconnectObject(this);
        slide.zoom?.disconnectObject(slide);
        timeline.stop();
        timeline.set_actor(null);
        source.disconnect(slide.destroyId);
        const overlay = state.overlay;
        if (clone && overlay) {
            clone.destroy();
            if (state.overlay === overlay && !overlay.actor.get_n_children()) {
                state.overlay = null;
                overlay.actor.destroy();
                this._releaseOverlay(overlay);
            }
        } else if (!clone && !sourceDestroyed) {
            for (const actor of actors)
                actor[property] = 0;
            source.clip_to_allocation = clip;
            // Hops held while the bar slid back in play now, unclipped (also when canceled).
            if (kind === 'taskbar')
                source._syncAttention();
        }
        if (!state.slides.size) {
            this._disarmSlides(state);
            if (topBarActor(state.monitor.index))
                this._extension._features.get('taskbar')?.queuePanelInset();
        }
    }

    _releaseOverlay(overlay) {
        if (!overlay.held)
            return;
        overlay.held = false;
        global.compositor.enable_unredirect();
    }

    _cancelSlides() {
        for (const state of this._monitors.values()) {
            for (const kind of state.slides.keys())
                this._stopSlide(state, kind);
        }
    }
}
