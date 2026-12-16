// Taskbar keyguard alpha follows AOSP Launcher3's TaskbarViewController.java
// (quickstep/src/com/android/launcher3/taskbar, 631b284836a85931d86a4c183f852d1c76698b8f, Apache-2.0).
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import St from './st.js';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {TimeLimitsState} from 'resource:///org/gnome/shell/misc/timeLimitsManager.js';
import {AuthPromptStatus} from 'resource:///org/gnome/shell/gdm/authPrompt.js';
import {adjustAnimationTime} from 'resource:///org/gnome/shell/misc/animationUtils.js';
import {State} from 'resource:///org/gnome/shell/ui/messageTray.js';

import {cubicBezier} from './easing.js';
import {AsyncProxy} from './asyncProxy.js';
import {isHiddenPlayerWindow} from './hiddenWindows.js';
import {motionTime, EMPHASIZED_ACCELERATE, EMPHASIZED_DECELERATE, STANDARD, TOUCH_RESPONSE} from './motion.js';

export const HOME_UNLOCK_TIME = 500;
export const TASKBAR_UNLOCK_TIME = 300;
export const taskbarUnlockAlpha = elapsed => {
    const t = Math.max(0, Math.min(1, elapsed / TASKBAR_UNLOCK_TIME));
    return Math.cos((t + 1) * Math.PI) / 2 + 0.5;
};
export const UNLOCK_CONTENT_TIME = 150;
// Clear the lock content before fading its blurred, dimmed backdrop.
const HOME_SHIELD_FADE_TIME = 250;
export const WINDOW_UNLOCK_TIME = 300;
// FromGoneTransitionInteractor: 500 ms driver; GoneToLockscreenTransitionViewModel:
// lockscreenAlpha is LINEAR over its first 250 ms. Rev 27 also adopts the delayed
// 500 ms clock/content entry found alongside the Rev 26 AOD transition values.
const LOCK_APPEAR_TIME = 250;
const LOCK_CLOCK_DELAY = 67;
const LOCK_CHIPS_DELAY = 167;
const LOCK_CONTENT_TIME = 500;

const clamp = value => Math.max(0, Math.min(1, value));
const emphasized = cubicBezier(...EMPHASIZED_DECELERATE);
const touchResponse = cubicBezier(...TOUCH_RESPONSE);
const accelerate = cubicBezier(...EMPHASIZED_ACCELERATE);
const standard = cubicBezier(...STANDARD);
const DisplayConfigProxy = Gio.DBusProxy.makeProxyWrapper(`
<node>
  <interface name="org.gnome.Mutter.DisplayConfig">
    <property name="PowerSaveMode" type="i" access="read"/>
  </interface>
</node>`);

export function unlockOrder(items, columns, rows) {
    const distances = new Map();
    const halfColumns = columns / 2, halfRows = rows / 2;
    let min = Infinity, max = -Infinity;
    for (const {actor, col, row, w = 1, h = 1} of items) {
        if (!actor || distances.has(actor))
            continue;
        const u = (col + w / 2 - halfColumns) / halfColumns;
        const v = (row + h / 2 - halfRows) / halfRows;
        const distance = Math.hypot(u, v);
        distances.set(actor, distance);
        min = Math.min(min, distance);
        max = Math.max(max, distance);
    }
    return Array.from(distances, ([actor, distance]) => ({
        actor, delay: max === min ? 0 : (distance - min) / (max - min),
    }));
}

// The desktop and taskbar sit in groups that unlock-dialog mode hides, so their items can
// still need allocation at the reveal and report a NaN transformed box. Fall back to the
// stored allocations up the parent chain (reading them forces no relayout).
export function stageBox(actor) {
    const [x, y] = actor.get_transformed_position();
    const [width, height] = actor.get_transformed_size();
    if ([x, y, width, height].every(Number.isFinite))
        return [x, y, width, height];
    let sx = 0, sy = 0;
    for (let a = actor; a && a !== global.stage; a = a.get_parent()) {
        sx += a.allocation.x1 + a.translation_x;
        sy += a.allocation.y1 + a.translation_y;
    }
    const box = actor.allocation;
    return [sx, sy, box.x2 - box.x1, box.y2 - box.y1];
}

export function revealFrame(delay, fraction) {
    const progress = clamp((fraction - 0.4 * delay) / 0.6);
    const eased = emphasized(progress);
    return {alpha: eased, scale: 0.9 + 0.1 * eased, translation: 0.06 * (1 - eased)};
}

export function windowUnlockOpacity(elapsed) {
    return 1 - touchResponse((elapsed - UNLOCK_CONTENT_TIME) / WINDOW_UNLOCK_TIME);
}

export function homeUnlockOpacity(elapsed) {
    return 1 - standard((elapsed - UNLOCK_CONTENT_TIME) / HOME_SHIELD_FADE_TIME);
}

export function unlockContentFrame(elapsed) {
    const progress = accelerate(elapsed / UNLOCK_CONTENT_TIME);
    return {alpha: 1 - progress, scale: 1 - 0.08 * progress, translation: 0.08 * progress};
}

function shouldLockSession() {
    const limits = Main.timeLimitsManager;
    return limits.shouldLockSession ?? limits.state === TimeLimitsState.LIMIT_REACHED;
}

function animated() {
    const settings = St.Settings.get();
    return settings.enable_animations && settings.reducedMotion !== St.ReducedMotion.REDUCE;
}

function syncChromeVisibility() {
    // Preserve stock fullscreen chrome visibility when showing surfaces without
    // changing session mode. _updateVisibility itself would hide them again.
    Main.layoutManager._trackedActors?.forEach(data => Main.layoutManager._updateActorVisibility(data));
}

function showSurfaces() {
    const groups = [{actor: global.window_group, visible: global.window_group.visible}];
    for (const state of groups)
        state.actor.show();
    syncChromeVisibility();
    return groups;
}

function restoreSurfaces(groups) {
    for (const state of groups)
        state.actor.visible = state.visible;
    syncChromeVisibility();
}

// Owns only the visual interval. Stock finish() has already drained authentication
// (including the bounded fingerprint morph) before _continueDeactivate reaches us.
// Keep the shield's modal and session mode until the last frame: feature re-enables,
// wallpaper work and taskbar restyles then happen after, never inside, the reveal.
export class UnlockAnimation {
    constructor(extension, actorsForDialog, onStopped) {
        this._extension = extension;
        this._actorsForDialog = actorsForDialog;
        this._onStopped = onStopped;
    }

    enable(injections, lockBlank) {
        this._enabled = true;
        this._consumed = new WeakSet();
        this._lockWork = new Map();
        this._displayConfig = new AsyncProxy(DisplayConfigProxy, Gio.DBus.session,
            'org.gnome.Mutter.DisplayConfig', '/org/gnome/Mutter/DisplayConfig');
        const motionChanged = () => {
            if (!animated()) {
                this._finishAppear();
                this._stop(true);
            }
        };
        St.Settings.get().connectObject('notify::enable-animations', motionChanged,
            'notify::reduced-motion', motionChanged, this);
        const animation = this;
        const shield = Main.screenShield;
        // activate() pushes the mode before _resetLockScreen(). Keep expensive
        // feature teardown and shelf restyles out of the lock fade's frames.
        for (const [target, name] of [[this._extension, '_syncFeatures'],
            [this._extension._features.get('taskbar'), '_syncStyle']]) {
            if (!target)
                continue;
            injections.overrideMethod(target, name, original => function (...args) {
                if (animation._enabled && animation.locking) {
                    animation._lockWork.set(name, () => {
                        if (target === animation._extension || target._enabled)
                            original.apply(this, args);
                    });
                    return;
                }
                return original.apply(this, args);
            });
        }
        // stock: ui/screenShield.js ScreenShield
        injections.overrideMethod(shield, 'activate', original => function (animate) {
            if (!animation._enabled)
                return original.call(this, animate);
            animation._lockPending = animate && animated() && !this._isGreeter &&
                this._lockScreenState === State.HIDDEN;
            try {
                return original.call(this, animate);
            } finally {
                animation._lockPending = false;
                if (!animation.locking)
                    animation._flushLockWork();
            }
        });
        // stock: ui/screenShield.js ScreenShield
        injections.overrideMethod(shield, '_continueDeactivate', original => function (animate) {
            if (!animation._enabled)
                return original.call(this, animate);
            animation._finishAppear();
            // Finishing the lock appearance can arm the blanking watch.
            lockBlank?.cancel();
            if (animation.running)
                return;
            const prompt = this._dialog?._authPrompt;
            if (animate || this._isGreeter || !this.locked || !prompt ||
                prompt.verificationStatus !== AuthPromptStatus.VERIFICATION_SUCCEEDED ||
                animation._consumed.has(prompt) || shouldLockSession() || !animated())
                return original.call(this, animate);
            animation._consumed.add(prompt);
            try {
                animation._start(this, () => original.call(this, false));
            } catch (error) {
                console.warn(`Andromeda unlock animation: ${error.message}`);
                if (animation.running)
                    animation._stop(true);
                else
                    original.call(this, false);
            }
        });
        // stock: ui/screenShield.js ScreenShield
        injections.overrideMethod(shield, '_resetLockScreen', original => function (params) {
            if (!animation._enabled)
                return original.call(this, params);
            // A new lock cancels a verified reveal without completing its unlock.
            if (animation.running) {
                animation._stop(false);
                animation._resetLockDialog(this);
            }
            if (this._isGreeter || !params.animateLockScreen || this._lockScreenState !== State.HIDDEN)
                return original.call(this, params);
            if (!animated())
                return original.call(this, {...params, animateLockScreen: false});
            this._lockScreenGroup.show();
            this._lockScreenState = State.SHOWING;
            try {
                animation._startAppear(this, params);
            } catch (error) {
                console.warn(`Andromeda lock animation: ${error.message}`);
                animation._finishAppear();
            }
            this._dialog.grab_key_focus();
        });
    }

    get running() {
        return !!this._run;
    }

    get locking() {
        return !!(this._lockPending || this._appearing);
    }

    _resetLockDialog(shield) {
        // cancel() refuses a successful prompt. Reset starts fresh verification;
        // the clock transition then retires the prompt through UnlockDialog.
        shield._dialog?._authPrompt?.reset();
        shield._dialog?._showClock();
    }

    _flushLockWork() {
        if (this._lockWorkIdle || !this._lockWork.size)
            return;
        this._lockWorkIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._lockWorkIdle = 0;
            if (this.locking || this.running)
                return GLib.SOURCE_REMOVE;
            const work = [...this._lockWork.values()];
            this._lockWork.clear();
            for (const callback of work)
                callback();
            return GLib.SOURCE_REMOVE;
        });
    }

    _canPaint(shield) {
        return global.stage.mapped && Main.layoutManager.monitors.length > 0 &&
            !shield._shortLightbox.active && !shield._longLightbox.active &&
            !(this._displayConfig.proxy.PowerSaveMode > 0);
    }

    _watchdog(owner, duration, finish) {
        // Clutter clocks stop with DPMS/stage painting. Authentication and the
        // stock lock-screen-shown bookkeeping must still finish in wall time.
        owner.watchdog = GLib.timeout_add(GLib.PRIORITY_DEFAULT, duration + 500, () => {
            owner.watchdog = 0;
            finish();
            return GLib.SOURCE_REMOVE;
        });
    }

    _cancelFirstPaint(owner) {
        const warm = owner.firstPaint;
        if (!warm)
            return;
        owner.firstPaint = null;
        if (warm.paintId)
            global.stage.disconnect(warm.paintId);
        if (warm.startId)
            GLib.source_remove(warm.startId);
        for (const {actor, opacityOverride} of warm.actors)
            actor.set_opacity_override(opacityOverride);
    }

    _holdFirstPaint(owner, actors, start) {
        const warm = owner.firstPaint = {paintId: 0, startId: 0,
            actors: actors.map(actor => ({actor, opacityOverride: actor.get_opacity_override()}))};
        for (const actor of actors) {
            if (actor.opacity === 0)
                actor.set_opacity_override(1);
        }
        warm.paintId = global.stage.connect('after-paint', () => {
            if (!global.stage.mapped)
                return;
            global.stage.disconnect(warm.paintId);
            warm.paintId = 0;
            // Layout, shaders and textures have painted at their start values.
            // Leave the paint stack before starting either animation clock.
            warm.startId = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
                warm.startId = 0;
                warm.paintId = global.stage.connect('after-paint', () => this._cancelFirstPaint(owner));
                start();
                global.stage.queue_redraw();
                return GLib.SOURCE_REMOVE;
            });
        });
        for (const actor of actors)
            actor.queue_redraw();
        global.stage.queue_redraw();
    }

    _clearWait(owner) {
        this._cancelFirstPaint(owner);
        if (owner.watchdog)
            GLib.source_remove(owner.watchdog);
        owner.watchdog = 0;
    }

    _playStage(owner, actors, time, paint, complete) {
        const duration = adjustAnimationTime(motionTime(time));
        const stage = {timeline: new Clutter.Timeline({actor: global.stage, duration})};
        owner.stages.add(stage);
        stage.timeline.connectObject('new-frame', (_timeline, elapsed) => {
            // adjustAnimationTime() is 0 with animations off: never paint 0/0.
            if (owner.stages.has(stage))
                paint(duration > 0 ? elapsed * time / duration : time);
        }, 'completed', () => {
            if (!owner.stages.delete(stage))
                return;
            this._clearStage(stage);
            paint(time);
            complete(true);
        }, this);
        this._watchdog(stage, duration, () => complete(false));
        paint(0);
        this._holdFirstPaint(stage, actors, () => stage.timeline.start());
        return stage;
    }

    _clearStage(stage) {
        this._clearWait(stage);
        stage.timeline.disconnectObject(this);
        stage.timeline.stop();
        stage.timeline.set_actor(null);
    }

    _clearStages(owner) {
        for (const stage of owner.stages)
            this._clearStage(stage);
        owner.stages.clear();
    }

    _rememberActors(owner, actors, pivot = null) {
        return [...new Set(actors)].filter(Boolean).map(actor => {
            if (owner.records.has(actor))
                return owner.records.get(actor);
            const [x, y, width, height] = pivot ? stageBox(actor) : [0, 0, 0, 0];
            // Never ease towards the pivot from a NaN box (Clutter rejects NaN translations).
            const dx = pivot ? pivot[0] - x - width / 2 : 0, dy = pivot ? pivot[1] - y - height / 2 : 0;
            const record = {actor, dx: Number.isFinite(dx) ? dx : 0, dy: Number.isFinite(dy) ? dy : 0,
                opacity: actor.opacity, scale_x: actor.scale_x, scale_y: actor.scale_y,
                translation_x: actor.translation_x, translation_y: actor.translation_y,
                pivot: actor.get_pivot_point()};
            owner.records.set(actor, record);
            actor.connectObject('destroy', () => {
                owner.records.delete(actor);
                for (const stage of owner.stages) {
                    if (stage.firstPaint)
                        stage.firstPaint.actors = stage.firstPaint.actors.filter(state => state.actor !== actor);
                }
            }, this);
            actor.set_pivot_point(0.5, 0.5);
            return record;
        });
    }

    _paintActors(owner, records, {alpha, scale = 1, translation = 0}) {
        for (const record of records) {
            if (!owner.records.has(record.actor))
                continue;
            record.actor.set({opacity: Math.round(record.opacity * alpha),
                scale_x: record.scale_x * scale, scale_y: record.scale_y * scale,
                translation_x: record.translation_x + record.dx * translation,
                translation_y: record.translation_y + record.dy * translation});
        }
    }

    _restoreActors(owner) {
        for (const record of owner.records.values()) {
            const {actor, opacity, scale_x, scale_y, translation_x, translation_y, pivot} = record;
            actor.disconnectObject(this);
            actor.set({opacity, scale_x, scale_y, translation_x, translation_y});
            actor.set_pivot_point(...pivot);
        }
        owner.records.clear();
    }

    _startAppear(shield, params) {
        const appear = this._appearing = {shield, params, records: new Map(), stages: new Set(), pending: 3};
        const group = shield._lockDialogGroup;
        group.remove_all_transitions();
        group.set({translation_y: 0, opacity: 255});
        appear.groups = showSurfaces();
        if (!this._canPaint(shield)) {
            this._finishAppear();
            return;
        }
        const actors = this._actorsForDialog(shield._dialog);
        const backdrop = this._rememberActors(appear, actors.backdrop);
        const clock = this._rememberActors(appear, actors.clock);
        const chips = this._rememberActors(appear, actors.chips);
        const complete = normal => {
            if (this._appearing === appear && (!normal || --appear.pending === 0))
                this._finishAppear(normal);
        };
        Main.layoutManager.connectObject('monitors-changed', () => this._finishAppear(), this);
        shield._dialog.connectObject('destroy', () => this._finishAppear(), this);
        appear.backdropStage = this._playStage(appear, backdrop.map(record => record.actor), LOCK_APPEAR_TIME,
            elapsed => this._paintActors(appear, backdrop, {alpha: clamp(elapsed / LOCK_APPEAR_TIME)}), complete);
        appear.clockStage = this._playStage(appear, clock.map(record => record.actor), LOCK_CLOCK_DELAY + LOCK_CONTENT_TIME,
            elapsed => {
                const progress = emphasized((elapsed - LOCK_CLOCK_DELAY) / LOCK_CONTENT_TIME);
                this._paintActors(appear, clock, {alpha: progress, scale: 1.08 - 0.08 * progress});
            }, complete);
        appear.chipsStage = this._playStage(appear, chips.map(record => record.actor), LOCK_CHIPS_DELAY + LOCK_CONTENT_TIME,
            elapsed => this._paintActors(appear, chips,
                {alpha: clamp((elapsed - LOCK_CHIPS_DELAY) / LOCK_CONTENT_TIME)}), complete);
    }

    _hasWindows() {
        const workspace = global.workspace_manager.get_active_workspace();
        return global.get_window_actors().some(actor => {
            const window = actor.meta_window;
            return !isHiddenPlayerWindow(window) && window.get_window_type() === Meta.WindowType.NORMAL && !window.minimized &&
                window.located_on_workspace(workspace) && window.showing_on_its_workspace();
        });
    }

    _start(shield, complete) {
        this._finishAppear();
        const desktop = this._extension._features.get('desktop');
        const home = !this._hasWindows();
        const run = this._run = {shield, complete, home, records: new Map(), stages: new Set(), desktop, reveal: []};
        if (!this._canPaint(shield)) {
            this._stop(true);
            return;
        }
        const group = shield._lockDialogGroup;
        group.remove_all_transitions();
        group.set({translation_y: 0, opacity: 255});
        // LayoutManager hides the entire window group in unlock-dialog mode,
        // including the desktop background. Reveal it under the still-opaque
        // shield; the modal continues to block all client and desktop input.
        run.groups = showSurfaces();
        shield._longLightbox.lightOff();
        shield._shortLightbox.lightOff();
        shield._showPointer();
        const monitor = Main.layoutManager.primaryMonitor ?? global.stage;
        const content = this._rememberActors(run, this._actorsForDialog(shield._dialog).content,
            [(monitor.x ?? 0) + monitor.width / 2, (monitor.y ?? 0) + monitor.height / 2]);
        const area0 = Main.layoutManager.getWorkAreaForMonitor(Main.layoutManager.primaryIndex);
        const taskbar = this._rememberActors(run,
            this._extension._features.get('taskbar')?.unlockItems() ?? [],
            [area0.x + area0.width / 2, area0.y + area0.height / 2]);
        this._paintActors(run, taskbar, {alpha: 0});
        const paintReveal = elapsed => {
            for (const {record, delay} of run.reveal)
                this._paintActors(run, [record], revealFrame(delay, elapsed / HOME_UNLOCK_TIME));
        };
        if (home) {
            const grid = desktop?.unlockGrid();
            const order = unlockOrder(grid?.items ?? [], grid?.columns ?? 1, grid?.rows ?? 1);
            const area = grid?.area ?? area0;
            const center = [area.x + area.width / 2, area.y + area.height / 2];
            const records = this._rememberActors(run, order.map(({actor}) => actor), center);
            run.reveal = order.map(({delay}, i) => ({record: records[i], delay}));
            paintReveal(0);
        }
        Main.layoutManager.connectObject('monitors-changed', () => this._stop(true), this);
        shield._dialog.connectObject('destroy', () => this._stop(false), this);
        run.contentStage = this._playStage(run, content.map(record => record.actor), UNLOCK_CONTENT_TIME,
            elapsed => this._paintActors(run, content, unlockContentFrame(elapsed)), normal => {
                if (!normal || !this._canPaint(shield)) {
                    this._stop(true);
                    return;
                }
                // The outgoing page stays transparent throughout this stage's
                // own warm paint; only the backdrop can dissolve over the desktop.
                const records = [...run.reveal.map(({record}) => record), ...taskbar].filter(record => run.records.has(record.actor));
                // Apply opacity once to the composed wallpaper/scrim/veil/card,
                // so their translucent layers cannot fade through one another.
                run.offscreenRedirect = group.offscreen_redirect;
                group.set_offscreen_redirect(Clutter.OffscreenRedirect.ALWAYS);
                run.backdropStage = this._playStage(run, [group, ...records.map(record => record.actor)],
                    Math.max(home ? HOME_UNLOCK_TIME : WINDOW_UNLOCK_TIME, TASKBAR_UNLOCK_TIME), elapsed => {
                        group.opacity = Math.round(255 * (home ? homeUnlockOpacity : windowUnlockOpacity)(
                            UNLOCK_CONTENT_TIME + elapsed));
                        paintReveal(elapsed);
                        this._paintActors(run, taskbar, {alpha: taskbarUnlockAlpha(elapsed)});
                    }, () => this._stop(true));
            });
    }

    _finishAppear(animateFade = false) {
        if (!this._appearing)
            return;
        const appear = this._appearing;
        const {shield, groups, params} = appear;
        this._appearing = null;
        this._clearStages(appear);
        this._restoreActors(appear);
        Main.layoutManager.disconnectObject(this);
        shield._dialog?.disconnectObject(this);
        shield._lockDialogGroup.opacity = 255;
        if (groups)
            restoreSurfaces(groups);
        shield._lockScreenShown({fadeToBlack: params.fadeToBlack, animateFade});
        this._extension._features.get('desktop')?.finishUnlock();
        this._flushLockWork();
    }

    _stop(complete) {
        const run = this._run;
        if (!run)
            return;
        const dialog = run.shield._dialog;
        this._run = null;
        this._clearStages(run);
        if (run.offscreenRedirect !== undefined)
            run.shield._lockDialogGroup.set_offscreen_redirect(run.offscreenRedirect);
        Main.layoutManager.disconnectObject(this);
        dialog?.disconnectObject(this);
        this._restoreActors(run);
        if (run.groups)
            restoreSurfaces(run.groups);
        const parentalLock = shouldLockSession();
        run.shield._lockDialogGroup.opacity = complete && !parentalLock ? 0 : 255;
        run.desktop?.finishUnlock();
        this._flushLockWork();
        if (complete && parentalLock) {
            this._resetLockDialog(run.shield);
            run.shield.lock(false);
        } else if (complete) {
            run.complete();
            // Stock queues a second, now invisible slide after its modal/session
            // cleanup. End that tail immediately; an animations-off continuation
            // may already have completed inline and destroyed the dialog.
            if (dialog && run.shield._dialog === dialog) {
                run.shield._lockDialogGroup.remove_all_transitions();
                run.shield._completeDeactivate();
            }
        }
        this._onStopped?.(dialog);
    }

    disable() {
        this._enabled = false;
        St.Settings.get().disconnectObject(this);
        this._finishAppear();
        this._stop(true);
        if (this._lockWorkIdle)
            GLib.source_remove(this._lockWorkIdle);
        this._lockWorkIdle = 0;
        this._lockWork.clear();
        this._displayConfig.destroy();
    }
}
