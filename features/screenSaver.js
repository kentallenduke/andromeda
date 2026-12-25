import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import {InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';
import {AuthPromptStatus} from 'resource:///org/gnome/shell/gdm/authPrompt.js';
import {PresenceStatus} from 'resource:///org/gnome/shell/misc/gnomeSession.js';
import {TransientSignalHolder} from 'resource:///org/gnome/shell/misc/signalTracker.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {State} from 'resource:///org/gnome/shell/ui/messageTray.js';

import {isDisposed} from '../lib/a11y.js';
import {batteryModel} from '../lib/batteryModel.js';
import {isHelperWindow} from '../lib/hiddenWindows.js';
import {acquireLockBlank} from '../lib/lockBlank.js';
import {easeActor, easeAdjustment} from '../lib/motion.js';
import {SaverHost} from '../lib/screenSaver/host.js';
import {SaverInhibitors} from '../lib/screenSaver/inhibitors.js';
import {INTRO_EASE, introTiming} from '../lib/screenSaver/intro.js';
import {ScreenSaverPolicy, startsAlone} from '../lib/screenSaver/policy.js';
import {needsPictures, SceneDownload} from '../lib/screenSaver/sceneFiles.js';
import {animationsEnabled} from '../lib/titlePan.js';
import {temperatureText, weatherClient, weatherInfo} from '../lib/weather.js';

const KEY = 'screen-saver-';
const ENABLED = KEY + 'enabled';
const TIMING_KEYS = ['delay', 'lock-screen-delay', 'lock', 'plugged-in-time', 'battery-time'];
const MINUTE = 60000;
// The same grace period as Windows.
const LOCK_GRACE = 5000;
const PREVIEW = KEY + 'preview-requested';
const DOWNLOAD = KEY + 'download-requested';
const WEATHER = KEY + 'weather-now';
// Signing in is busy enough without checking 19 MB of pictures.
const DOWNLOAD_DELAY = 10000;
const BACKGROUND_WINDOWS = [Meta.WindowType.DESKTOP, Meta.WindowType.DOCK];
const LOCKED_STATE = 'screenShield.locked';
const now = () => GLib.get_monotonic_time() / 1000;
const wallTime = () => GLib.get_real_time() / 1000;
const E = Clutter.EventType;
const INPUT = new Set([E.KEY_PRESS, E.KEY_RELEASE, E.BUTTON_PRESS, E.BUTTON_RELEASE, E.SCROLL,
    E.TOUCH_BEGIN, E.TOUCH_UPDATE, E.TOUCH_END, E.TOUCH_CANCEL, E.TOUCHPAD_SWIPE, E.TOUCHPAD_PINCH,
    E.TOUCHPAD_HOLD, E.IM_COMMIT, E.IM_DELETE, E.IM_PREEDIT]);
const MEDIA_KEYS = new Set([Clutter.KEY_AudioMute, Clutter.KEY_AudioLowerVolume, Clutter.KEY_AudioRaiseVolume,
    Clutter.KEY_AudioMicMute, Clutter.KEY_MonBrightnessDown, Clutter.KEY_MonBrightnessUp,
    Clutter.KEY_KbdBrightnessDown, Clutter.KEY_KbdBrightnessUp, Clutter.KEY_KbdLightOnOff]);

let saverBridge = null;
// The last bridge's filter, which stays until the wake key is released.
let bridgeInput = null;

export function stopScreenSaverBridge() {
    saverBridge?.finish();
    bridgeInput?.finish(false);
    bridgeInput = null;
}

export class ScreenSaverFeature {
    constructor(extension, settings) {
        this._extension = extension;
        this._settings = settings;
        this._test = {};
        this._lockWaiting = false;
    }

    enable() {
        this._enabled = true;
        this._shield = Main.screenShield;
        this._monitor = this._shield.idleMonitor;
        this._lightboxes = [this._shield._longLightbox, this._shield._shortLightbox];
        this._policy = new ScreenSaverPolicy(this._test.now ?? wallTime);
        this._timers = new Map();
        this._idle = new Map();
        this._activeWatch = 0;
        this._raiseLater = 0;
        this._raising = false;
        this._osds = new Set();
        this._cover = null;
        this._coverSignals = null;
        this._exitDialog = null;
        this._failedPrompt = null;
        this._remainder = null;
        this._input = null;
        this._attempt = null;
        this._lockIntro = null;
        this._rebaseFade = false;
        this._swallowedIdle = false;
        this._deadline = 0;
        this._modalFailed = false;
        this._power = this._test.power ?? batteryModel;
        const {blank, release} = acquireLockBlank(this._shield, {
            injections: new InjectionManager(),
            idleStatus: PresenceStatus.IDLE,
            shownState: State.SHOWN,
            watchFlags: Meta.IdleMonitorWatchFlags.START_NOW | Meta.IdleMonitorWatchFlags.UNINHIBITABLE,
            now,
        });
        this._blank = blank;
        this._releaseBlank = release;
        blank.setSaver({
            blocksBlank: () => this._policy.showing || this._policy.phase === 'exiting',
            lockDelay: () => this._policy.pending && !this._modalFailed ? this._policy.lockDelay : null,
            start: () => {
                this._start('lock-idle');
                return this._policy.phase !== 'waiting';
            },
            statusChanged: status => this._statusChanged(status),
            sleep: preparing => {
                if (preparing)
                    this._swallowedIdle = false;
                this._event('sleep', {preparing});
            },
        });
        this._inhibitorCallbacks = {
            idleHeld: () => this._event('idle-held'),
            idleFailed: () => this._event('idle-failed'),
            idleChanged: inhibited => this._event('foreign-idle', {inhibited}),
        };
        this._inhibitors = new SaverInhibitors(this._inhibitorCallbacks);
        this._releasePower = this._power.ref(() => this._syncPower());
        this._session = new Gio.Settings({schema_id: 'org.gnome.desktop.session'});
        this._session.connectObject('changed::idle-delay', () => this._syncSettings(), this);
        this._powerSettings = new Gio.Settings({schema_id: 'org.gnome.settings-daemon.plugins.power'});
        this._powerSettings.connectObject('changed::sleep-inactive-battery-type', () => this._syncSettings(),
            'changed::sleep-inactive-battery-timeout', () => this._syncSettings(), this);
        this._settings.connectObject(`changed::${ENABLED}`, () => this._syncSettings(), ...TIMING_KEYS.flatMap(key =>
            [`changed::${KEY}${key}`, () => this._syncSettings()]), `changed::${PREVIEW}`, () => this._preview(),
            `changed::${DOWNLOAD}`, () => this._requestDownload(), `changed::${KEY}scene`, () => {
                if (!needsPictures(this._settings.get_string(`${KEY}scene`)))
                    this._download.cancel();
            }, this);
        this._shield._settings.connectObject('changed::lock-enabled', () => this._syncSettings(), this);
        this._shield._lockSettings.connectObject('changed::disable-lock-screen', () => this._syncSettings(), this);
        this._shield.connectObject('active-changed', () => this._syncShield(),
            'locked-changed', () => {
                this._rememberLock();
                this._syncShield();
            },
            'lock-screen-shown', () => this._finishRemainder(),
            'wake-up-screen', () => this._event('stock-wake'), this);
        for (const lightbox of this._lightboxes) {
            lightbox.connectObject('notify::active', () => this._syncShield(),
                'notify::visible', () => this._queueRaise(), this);
        }
        Main.sessionMode.connectObject('updated', () => this._syncMode(), this);
        Main.layoutManager.connectObject('monitors-changed', () => this._event('monitors'), this);
        this._syncSettings();
        this._syncShield();
        this._syncMode();
        this._syncPower();
        this._weather = weatherClient();
        this._weather?.connectObject('changed', () => this._syncWeather(), this);
        this._syncWeather();
        this._download = new (this._test.download ?? SceneDownload)({settings: this._settings});
        if (!this._requestDownload())
            this._timer('download', DOWNLOAD_DELAY, () => this._download.start());
        // An old request must not start the saver when it is turned on.
        this._settings.reset(PREVIEW);
    }

    // The preview in Settings runs in another process, which has no forecast.
    _syncWeather() {
        const info = weatherInfo(this._weather);
        const temperature = info && temperatureText(info);
        const text = temperature ? `${info.get_symbolic_icon_name()}|${temperature}` : '';
        if (this._settings.get_string(WEATHER) !== text)
            this._settings.set_string(WEATHER, text);
    }

    _requestDownload() {
        if (!this._settings.get_boolean(DOWNLOAD))
            return false;
        this._settings.reset(DOWNLOAD);
        this._cancelTimer('download');
        this._download.start({userAsked: true});
        return true;
    }

    _syncSettings() {
        const read = name => this._settings.get_int(KEY + name);
        const idleDelay = this._session.get_uint('idle-delay');
        this._event('settings', {settings: {
            enabled: true,
            startsAlone: startsAlone(idleDelay, this._settings.get_user_value(ENABLED)),
            delay: this._test.delay ?? read('delay') * MINUTE,
            lockDelay: this._test.lockDelay ?? read('lock-screen-delay') * 1000,
            idleDelay: idleDelay * 1000,
            batterySuspendType: this._powerSettings.get_string('sleep-inactive-battery-type'),
            batterySuspendTimeout: this._powerSettings.get_int('sleep-inactive-battery-timeout') * 1000,
            lock: this._settings.get_boolean(KEY + 'lock'),
            lockGrace: this._test.lockGrace ?? LOCK_GRACE,
            lockAllowed: this._shield._settings.get_boolean('lock-enabled') &&
                !this._shield._lockSettings.get_boolean('disable-lock-screen'),
            pluggedInTime: this._test.pluggedInTime ?? read('plugged-in-time') * MINUTE,
            batteryTime: this._test.batteryTime ?? read('battery-time') * MINUTE,
        }});
    }

    _syncPower() {
        const onBattery = this._power.upower?.OnBattery;
        // The runtime rebuilds its UPower proxy during a rebase. Keep the bridge
        // opaque until the new proxy has the current power source.
        if (saverBridge && typeof onBattery === 'boolean' && this._policy.allowed &&
            this._policy.locked && !this._policy.active && !this._policy.blanked) {
            this._policy.dispatch({type: 'power', onBattery});
            this._resumeBridge();
        } else {
            this._event('power', {onBattery: typeof onBattery === 'boolean' ? onBattery : null});
        }
    }

    _resumeBridge() {
        const bridge = saverBridge;
        this._inhibitors.destroy();
        this._inhibitors = bridge.inhibitors;
        this._cover = bridge.cover;
        this._input = bridge.input;
        this._input.dismiss = () => this._event('user-active');
        bridge.detach();
        bridge.releaseBlank({finish: false});
        this._trackCover();
        this._rebaseFade = true;
        this._event('resume', bridge.state);
        this._inhibitors.setCallbacks(this._inhibitorCallbacks);
    }

    _syncMode() {
        this._event('mode', {mode: Main.sessionMode.currentMode});
    }

    _syncShield() {
        this._event('shield', {locked: this._shield.locked, active: this._shield.active,
            black: this._lightboxes.some(box => box.active)});
    }

    _rememberLock() {
        // Stock clears this on unlock and reads it if Shell restarts.
        if (this._cover && this._shield.locked)
            global.set_runtime_state(LOCKED_STATE, new GLib.Variant('b', true));
    }

    _preview() {
        if (!this._settings.get_boolean(PREVIEW))
            return;
        this._settings.reset(PREVIEW);
        this._start('preview');
    }

    _start(type) {
        if (!saverBridge)
            this._event(type, {scene: this._settings.get_string(KEY + 'scene')});
    }

    _statusChanged(status) {
        if (status !== PresenceStatus.IDLE) {
            this._swallowedIdle = false;
            return false;
        }
        if (this._modalFailed)
            return false;
        const {pending, phase} = this._policy;
        this._swallowedIdle = pending || (phase !== 'waiting' && phase !== 'blanking');
        if (this._swallowedIdle)
            this._watchActivity();
        return this._swallowedIdle;
    }

    _event(type, detail = {}) {
        if (!this._enabled && type !== 'disable')
            return;
        if (this._remainder && ['shield', 'stock-wake', 'sleep', 'mode', 'monitors', 'disable'].includes(type))
            this._finishRemainder();
        for (const action of this._policy.dispatch({type, ...detail}))
            this._action(action);
        if (this._enabled)
            this._syncResources();
    }

    _action(action) {
        const shield = this._shield;
        switch (action) {
        case 'modal': {
            this._finishRemainder();
            let acquired = false;
            try {
                shield._becomeModal();
                acquired = Boolean(shield._grab) && global.stage.get_grab_actor() === Main.uiGroup;
            } catch (error) {
                console.warn(`Andromeda screen saver grab: ${error}`);
            }
            this._event('modal', {acquired, idleTime: this._monitor.get_idletime()});
            break;
        }
        case 'modal-failed':
            if (shield._grab)
                this._popShield();
            this._modalFailed = true;
            this._flushIdle();
            break;
        case 'intro':
            try {
                this._showCover();
            } catch (error) {
                console.warn(`Andromeda screen saver cover: ${error}`);
                this._event('intro-failed');
            }
            break;
        case 'lock':
            try {
                shield.lock(false);
            } catch (error) {
                console.warn(`Andromeda screen saver lock: ${error.message}`);
                this._event('idle-failed');
            } finally {
                this._event('lock-result', {locked: shield.locked});
            }
            break;
        case 'scene':
            this._loadScene();
            break;
        case 'exit':
            this._fadeOut();
            break;
        case 'blank-desktop':
        case 'blank-locked':
            this._swallowedIdle = false;
            this._cover.remove_all_transitions();
            this._cover.opacity = 255;
            this._stopLockIntro();
            this._stopScene();
            this._timer('blank', this._test.blankTimeout ?? 2000, () => this._event('blank-timeout'));
            if (action === 'blank-locked')
                this._blank.fade(300);
            else
                this._blank.stockIdle();
            this._raiseCover();
            break;
        case 'stock-idle':
            this._hideCover();
            shield._showPointer();
            this._blank.stockIdle();
            break;
        case 'force-blank':
            this._timer('blank', this._test.blankTimeout ?? 2000, () => this._event('blank-timeout'));
            this._blank.force();
            break;
        case 'sleep-blank':
            this._blank.fade(0);
            this._hideCover();
            break;
        case 'stock':
            this._hideCover();
            if (!shield.locked && !shield.active)
                shield._showPointer();
            break;
        case 'desktop':
            this._hideCover();
            this._popShield();
            break;
        case 'prompt': {
            const failedPrompt = this._failedPrompt;
            if (this._exitDialog) {
                const cover = this._remainder = this._cover;
                this._cover = null;
                cover.reactive = false;
                Shell.util_set_hidden_from_pick(cover, true);
                cover.queue_relayout();
                this._input.finish(true);
                this._raiseCover();
                if (!cover.get_transition('opacity'))
                    this._finishRemainder();
            } else {
                this._hideCover();
            }
            showPrompt(shield, failedPrompt);
            this._failedPrompt = null;
            break;
        }
        case 'locked':
            this._hideCover();
            restoreLockScreen(shield);
            break;
        }
    }

    _flushIdle() {
        if (!this._swallowedIdle)
            return;
        this._swallowedIdle = false;
        if (!this._shield.locked && !this._shield.active)
            this._blank.stockIdle();
    }

    _syncResources() {
        const p = this._policy;
        const desktop = !this._modalFailed && p.pending && !p.locked;
        this._idleWatch('desktop', desktop ? p.desktopDelay : 0, () => this._start('desktop-idle'));
        this._idleWatch('suspend', !this._modalFailed && p.waitingForSuspendHold ? this._test.suspendDelay ?? 2 * MINUTE : 0,
            () => this._event('suspend-idle'));
        if (p.suspend || this._modalFailed || this._swallowedIdle || this._cover)
            this._watchActivity();
        else
            this._unwatchActivity();
        this._inhibitors.sync(p.suspend, p.showing || p.phase === 'exiting');
        if (p.lockWaiting !== this._lockWaiting) {
            this._lockWaiting = p.lockWaiting;
            this._timer('lock', p.lockWaiting ? p.settings.lockGrace : 0, () => this._event('lock-due'));
        }
        const deadline = p.deadline;
        if (deadline !== this._deadline) {
            this._deadline = deadline;
            this._timer('limit', deadline ? p.remaining : 0, () => {
                this._deadline = 0;
                this._event('limit');
            });
        }
        this._blank.refresh();
        if (!p.pending && p.phase === 'waiting')
            this._flushIdle();
    }

    _idleWatch(name, ms, callback) {
        const watch = this._idle.get(name);
        if (watch?.ms === ms)
            return;
        if (watch)
            this._monitor.remove_watch(watch.id);
        this._idle.delete(name);
        if (ms)
            this._idle.set(name, {ms, id: this._monitor.add_idle_watch(ms, callback)});
    }

    _watchActivity() {
        if (this._activeWatch)
            return;
        this._activeWatch = this._monitor.add_user_active_watch(() => {
            this._activeWatch = 0;
            this._modalFailed = false;
            this._swallowedIdle = false;
            if (this._policy.phase === 'waiting')
                this._event('idle-reset');
        });
    }

    _unwatchActivity() {
        if (this._activeWatch)
            this._monitor.remove_watch(this._activeWatch);
        this._activeWatch = 0;
    }

    _timer(name, ms, callback) {
        this._cancelTimer(name);
        if (ms) {
            const id = GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, Math.ceil(ms), () => {
                this._timers.delete(name);
                callback();
            });
            this._timers.set(name, id);
        }
    }

    _cancelTimer(name) {
        const id = this._timers.get(name);
        if (id)
            GLib.source_remove(id);
        this._timers.delete(name);
    }

    _showCover() {
        this._blank.cancel();
        this._swallowedIdle = false;
        this._shield._hidePointer();
        Main.uiGroup.grab_key_focus();
        const cover = this._cover = new Clutter.Actor({
            name: 'andromeda-screen-saver-cover', background_color: new Cogl.Color({alpha: 255}),
            reactive: true, opacity: 0, clip_to_allocation: true,
            offscreen_redirect: Clutter.OffscreenRedirect.AUTOMATIC_FOR_OPACITY,
        });
        this._input?.finish(false);
        this._input = new SaverInput(() => this._event('user-active'));
        cover.add_constraint(new Clutter.BindConstraint({source: global.stage, coordinate: Clutter.BindCoordinate.SIZE}));
        Main.uiGroup.add_child(cover);
        this._trackCover();
        this._rememberLock();
        const duration = animationsEnabled() ? this._test.intro : 0;
        if (duration === undefined && (this._shield.locked ? this._animateLockClock() : this._animateDesktop()))
            return;
        this._startIntro(introTiming('windows', duration));
    }

    _trackCover() {
        this._coverSignals = new TransientSignalHolder();
        Main.uiGroup.connectObject('child-added', () => this._queueRaise(),
            'notify::last-child', () => this._queueRaise(), this._coverSignals);
        this._raiseCover();
    }

    _animateDesktop() {
        const workspace = global.workspace_manager.get_active_workspace();
        if (global.get_window_actors().some(actor => {
            const window = actor.meta_window;
            return actor.mapped && window && !window.minimized && !window.is_hidden() &&
                window.located_on_workspace(workspace) && !BACKGROUND_WINDOWS.includes(window.get_window_type()) &&
                !isHelperWindow(window);
        }))
            return false;
        const wallpapers = Main.layoutManager._backgroundGroup.get_children().filter(actor =>
            actor instanceof Meta.BackgroundActor && actor.visible && actor.allocation.is_initialized());
        if (!wallpapers.length)
            return false;

        const backdrop = this._lockIntro = new Clutter.Actor({
            offscreen_redirect: Clutter.OffscreenRedirect.AUTOMATIC_FOR_OPACITY,
        });
        backdrop.add_constraint(new Clutter.BindConstraint({source: this._cover, coordinate: Clutter.BindCoordinate.SIZE}));
        for (const source of wallpapers) {
            const {x1, y1, x2, y2} = source.allocation;
            backdrop.add_child(new Clutter.Clone({source, opacity: source.opacity,
                x: Math.round(x1), y: Math.round(y1), width: Math.round(x2 - x1), height: Math.round(y2 - y1)}));
        }
        this._cover.add_child(backdrop);
        this._startIntro(introTiming('desktop'), backdrop);
        return true;
    }

    _animateLockClock() {
        const dialog = this._shield._dialog;
        const monitor = Main.layoutManager.primaryMonitor;
        if (!dialog || !monitor || dialog._activePage !== dialog._clock)
            return false;
        const lock = this._extension._features.get('lock-screen')?._locks.get(dialog);
        const clock = lock?.large ?? dialog._clock._time;
        const wallpaper = dialog._backgroundGroup;
        if (!clock.mapped || !clock.allocation.is_initialized() || !wallpaper.allocation.is_initialized())
            return false;

        const [x, y] = clock.get_transformed_position();
        const [width, height] = clock.get_transformed_size();
        const backdrop = new Clutter.Actor({offscreen_redirect: Clutter.OffscreenRedirect.AUTOMATIC_FOR_OPACITY});
        // The scrim keeps the wallpaper as dim as it is on the lock screen.
        for (const source of lock ? [wallpaper, lock._scrim] : [wallpaper])
            backdrop.add_child(new Clutter.Clone({source, visible: source.visible, opacity: source.opacity}));
        backdrop.add_constraint(new Clutter.BindConstraint({source: this._cover, coordinate: Clutter.BindCoordinate.SIZE}));
        const digits = new Clutter.Clone({source: clock, x: Math.round(x), y: Math.round(y),
            width: Math.round(width), height: Math.round(height)});
        const intro = this._lockIntro = new Clutter.Actor();
        intro.add_constraint(new Clutter.BindConstraint({source: this._cover, coordinate: Clutter.BindCoordinate.SIZE}));
        this._cover.add_child(intro);
        intro.add_child(backdrop);
        intro.add_child(digits);
        easeActor(digits, {opacity: 0, scale_x: 0.36, scale_y: 0.36, delay: 150, duration: 1900,
            translation_x: Math.round(monitor.x + monitor.width * 0.04 - x),
            translation_y: Math.round(monitor.y + monitor.height * 0.94 - y - height * 0.36),
            onComplete: () => digits.destroy()}, INTRO_EASE);
        this._startIntro(introTiming('lock'), backdrop);
        return true;
    }

    _startIntro({coverDuration, wallpaperDuration, scene}, backdrop = null) {
        this._loadScene(scene);
        // The lock grace starts once the cover is opaque and the scene has settled.
        let waiting = scene ? 2 : 1;
        const done = () => {
            if (!--waiting)
                this._event('cover-opaque');
        };
        if (scene)
            this._timer('intro', scene.delay + scene.settle, done);
        easeActor(this._cover, {opacity: 255, duration: coverDuration,
            onComplete: backdrop ? undefined : done}, INTRO_EASE);
        if (backdrop) {
            easeActor(backdrop, {opacity: 0, delay: scene.delay, duration: wallpaperDuration,
                onComplete: () => {
                    this._stopLockIntro();
                    done();
                }}, INTRO_EASE);
        }
    }

    _stopLockIntro() {
        if (this._lockIntro) {
            this._lockIntro.destroy();
            this._lockIntro = null;
        }
    }

    _queueRaise() {
        if ((!this._cover && !this._remainder) || this._raising || this._raiseLater)
            return;
        this._raiseLater = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._raiseLater = 0;
            this._raiseCover();
            return GLib.SOURCE_REMOVE;
        });
    }

    _raiseCover() {
        const cover = this._cover ?? this._remainder;
        if (!cover)
            return;
        const group = Main.uiGroup;
        this._raising = true;
        try {
            if (placeBelowLightboxes(cover, this._lightboxes))
                return;
            const osd = this._extension._features.get('osd');
            const windows = osd ? osd._windows : Main.osdWindowManager._osdWindows;
            const visible = [];
            for (const window of windows) {
                const actor = osd ? window.actor : window;
                if (!this._osds.has(actor)) {
                    this._osds.add(actor);
                    actor.connectObject('notify::visible', () => this._queueRaise(),
                        'destroy', () => this._osds.delete(actor), this._coverSignals);
                    const source = osd ? actor : window._icon;
                    source.connectObject(osd ? 'notify::style-class' : 'notify::gicon',
                        () => this._queueRaise(), this._coverSignals);
                }
                const permitted = osd
                    ? ['volume', 'brightness', 'keyboard'].includes(window.kind) || allowedOsd(window._requestIcon)
                    : allowedOsd(window._icon.gicon);
                if (actor.visible && (permitted || this._exitDialog))
                    visible.push(actor);
            }
            group.set_child_above_sibling(cover, null);
            for (const actor of visible)
                group.set_child_above_sibling(actor, null);
        } finally {
            this._raising = false;
        }
    }

    _loadScene(intro = null) {
        this._stopScene();
        const sceneId = this._policy.scene;
        const monitor = Main.layoutManager.primaryMonitor;
        if (!sceneId || !monitor)
            return;
        // A slow scene fades in instead of popping up over black.
        const fade = this._rebaseFade || Boolean(intro);
        const layer = new Clutter.Actor({opacity: fade ? 0 : 255,
            offscreen_redirect: Clutter.OffscreenRedirect.AUTOMATIC_FOR_OPACITY});
        layer.add_constraint(new Clutter.BindConstraint({source: this._cover, coordinate: Clutter.BindCoordinate.SIZE}));
        this._cover.insert_child_at_index(layer, 0);
        const attempt = this._attempt = {layer, host: null, loaded: null, failed: null};
        attempt.failed = error => {
            if (this._attempt !== attempt)
                return;
            if (error)
                sceneError(error);
            this._event('scene-failed');
        };
        attempt.loaded = () => {
            if (this._attempt !== attempt)
                return;
            this._cancelTimer('scene');
            try {
                Promise.resolve(attempt.host.start()).catch(error => attempt.failed?.(error));
            } catch (error) {
                attempt.failed?.(error);
            }
            if (this._attempt === attempt && fade) {
                this._rebaseFade = false;
                layer.ease({opacity: 255, duration: animationsEnabled() ? 600 : 0,
                    mode: Clutter.AnimationMode.EASE_OUT_QUAD});
            }
        };
        this._timer('scene', this._test.firstFrame ?? 4000, () => attempt.failed());
        try {
            const Host = this._test.host ?? SaverHost;
            attempt.host = new Host({cover: layer, monitor, settings: this._settings, extension: this._extension,
                power: this._policy});
            if (intro)
                attempt.host.introduce(intro);
            const scenes = this._rebaseFade ? this._policy.resumeState.scenes.filter(Boolean) : undefined;
            Promise.resolve(attempt.host.load(sceneId, scenes)).then(() => attempt.loaded?.(),
                error => attempt.failed?.(error));
        } catch (error) {
            attempt.failed?.(error);
        }
    }

    _stopScene() {
        const attempt = this._attempt;
        this._attempt = null;
        this._cancelTimer('scene');
        if (!attempt)
            return;
        const host = attempt.host;
        attempt.loaded = attempt.failed = attempt.host = null;
        if (host) {
            for (const method of ['stop', 'destroy']) {
                try {
                    Promise.resolve(host[method]()).catch(sceneError);
                } catch (error) {
                    sceneError(error);
                }
            }
        }
        attempt.layer.destroy();
        attempt.layer = null;
    }

    _fadeOut() {
        const cover = this._cover;
        cover.remove_all_transitions();
        // Coming back during the start fades out what is on screen, wallpaper included.
        if (this._lockIntro) {
            for (const actor of [this._lockIntro, ...this._lockIntro.get_children()])
                actor.remove_all_transitions();
        }
        // Activation resets a failed verification before the input handoff.
        const prompt = this._shield._dialog?._authPrompt;
        this._failedPrompt = prompt?.verificationStatus === AuthPromptStatus.VERIFICATION_FAILED ? prompt : null;
        const dialog = this._shield.locked ? activatePrompt(this._shield) : null;
        if (dialog)
            Main.uiGroup.grab_key_focus();
        try {
            if (dialog && animationsEnabled() && dialog._activePage === dialog._promptBox) {
                this._fadeToPrompt(dialog);
                return;
            }
            this._attempt?.host?.cancelIntro?.();
            cover.ease({
                opacity: 0, duration: this._test.exit ?? 250, mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                onComplete: () => this._event('exit-finished'),
            });
        } catch (error) {
            console.warn(`Andromeda screen saver exit: ${error}`);
            this._event('exit-finished');
        }
    }

    _fadeToPrompt(dialog) {
        const cover = this._cover;
        const lock = this._extension._features.get('lock-screen')?._locks.get(dialog);
        lock?.cancelPromptPaint();
        const adjustment = dialog._adjustment;
        adjustment.remove_transition('value');
        const exit = this._exitDialog = {dialog, transition: null, holdStack: !lock};
        dialog.connectObject('destroy', () => this._finishRemainder(), this._coverSignals);
        // Stock interpolates the stack's preferred height on every tick. Hold the
        // prompt allocation steady, as the custom lock layout already does.
        if (!lock) {
            const stack = dialog._stack;
            stack.progress = 1;
            Object.defineProperty(stack, 'progress', {
                configurable: true,
                get: () => stack._progress,
                set: () => {},
            });
        }
        // Keep the prompt page visible while the clock is still fully visible.
        adjustment.value = 1 / 255;
        easeAdjustment(adjustment, 1, {delay: 100, duration: 500, onStopped: finished => {
            // Both a new page animation and swipe begin stop this transition
            // before they take their first sample of the stack.
            if (this._exitDialog === exit)
                this._finishDialog(finished);
        }}, INTRO_EASE);
        exit.transition = adjustment.get_transition('value');
        this._cancelTimer('scene');
        if (this._attempt) {
            this._attempt.loaded = this._attempt.failed = null;
            this._attempt.layer.remove_all_transitions();
            this._attempt.host.fadeOut();
        }
        this._raiseCover();
        this._timer('exit', this._test.exit ?? 250, () => this._event('exit-finished'));
        easeActor(cover, {opacity: 0, duration: 700, onStopped: () => {
            if (this._remainder === cover)
                this._finishRemainder();
        }}, INTRO_EASE);
    }

    _finishRemainder() {
        const cover = this._remainder;
        if (!cover)
            return;
        this._remainder = null;
        this._detachCover(cover);
        cover.destroy();
    }

    _finishDialog(finalize = true) {
        const exit = this._exitDialog;
        this._exitDialog = null;
        if (!exit || isDisposed(exit.dialog))
            return;
        const {dialog, transition, holdStack} = exit;
        const {_adjustment: adjustment, _stack: stack} = dialog;
        const running = adjustment.get_transition('value');
        if (finalize && (!running || running === transition)) {
            if (running)
                adjustment.remove_transition('value');
            adjustment.value = 1;
        }
        if (holdStack) {
            delete stack.progress;
            stack.progress = adjustment.value;
        }
    }

    _hideCover() {
        const cover = this._cover;
        if (!cover)
            return;
        this._detachCover();
        this._input.finish(true);
        cover.destroy();
    }

    _detachCover(cover = this._cover) {
        this._cancelTimer('exit');
        this._finishDialog();
        this._failedPrompt = null;
        this._cover = null;
        this._swallowedIdle = false;
        this._rebaseFade = false;
        if (this._raiseLater)
            global.compositor.get_laters().remove(this._raiseLater);
        this._raiseLater = 0;
        this._cancelTimer('blank');
        this._cancelTimer('intro');
        this._stopLockIntro();
        this._stopScene();
        this._coverSignals?.destroy();
        this._coverSignals = null;
        cover.remove_all_transitions();
        this._osds.clear();
    }

    _popShield() {
        if (!this._shield.locked && this._shield._grab) {
            this._shield._showPointer();
            this._shield.deactivate(false);
        }
    }

    disable() {
        if (!this._enabled)
            return;
        this._enabled = false;
        const carry = this._extension.disablingExtension === false && this._settings.get_boolean(ENABLED) &&
            this._shield.locked && !this._shield.active && this._cover &&
            ['locking', 'running'].includes(this._policy.phase);
        if (carry) {
            const cover = this._cover;
            const state = this._policy.resumeState;
            // The host may already be showing a fallback from this load.
            const scenes = this._attempt?.host?.resumeScenes;
            if (scenes)
                state.scenes = [...scenes, null];
            this._rememberLock();
            this._detachCover();
            cover.opacity = 255;
            saverBridge = new ScreenSaverBridge(cover, this._input, this._inhibitors, state,
                this._shield, this._lightboxes, this._settings, this._blank, this._releaseBlank);
            this._input = this._inhibitors = this._releaseBlank = null;
        } else {
            this._event('disable');
            this._input?.finish(false);
            this._input = null;
            this._inhibitors.destroy();
        }
        this._settings.disconnectObject(this);
        this._session.disconnectObject(this);
        this._powerSettings.disconnectObject(this);
        this._shield._settings.disconnectObject(this);
        this._shield._lockSettings.disconnectObject(this);
        this._shield.disconnectObject(this);
        for (const lightbox of this._lightboxes)
            lightbox.disconnectObject(this);
        Main.sessionMode.disconnectObject(this);
        Main.layoutManager.disconnectObject(this);
        this._releasePower();
        this._weather?.disconnectObject(this);
        this._download.destroy();

        this._unwatchActivity();
        for (const {id} of this._idle.values())
            this._monitor.remove_watch(id);
        this._idle.clear();
        for (const name of this._timers.keys())
            this._cancelTimer(name);
        this._deadline = 0;
        this._lockWaiting = false;
        this._blank.setSaver(null);
        if (!carry) {
            this._blank.refresh();
            this._flushIdle();
            this._releaseBlank({finish: false});
        }
    }
}

class ScreenSaverBridge {
    constructor(cover, input, inhibitors, state, shield, lightboxes, settings, blank, releaseBlank) {
        Object.assign(this, {cover, input, inhibitors, state, shield, lightboxes, blank, releaseBlank});
        const signals = this._signals = new TransientSignalHolder();
        this._raiseLater = 0;
        this._timeout = GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, 4000, () => {
            this._timeout = 0;
            this.finish();
        });
        input.dismiss = () => this.finish('prompt');
        inhibitors.setCallbacks({
            idleHeld: () => {
                state.suspend = false;
                inhibitors.sync(false, true);
            },
            idleFailed: () => this.finish(),
        });
        inhibitors.sync(state.suspend, true);
        blank.setBridgedSaver({
            blocksBlank: () => true,
            statusChanged: status => status === PresenceStatus.IDLE,
            sleep: preparing => {
                if (preparing)
                    this.finish('sleep');
            },
        });
        const syncShield = () => {
            if (!shield.locked || shield.active)
                this.finish();
        };
        shield.connectObject('locked-changed', syncShield, 'active-changed', syncShield, signals);
        settings.connectObject(`changed::${ENABLED}`, () => {
            if (!settings.get_boolean(ENABLED))
                this.finish();
        }, signals);
        Main.uiGroup.connectObject('child-added', () => this._queueRaise(),
            'notify::last-child', () => this._queueRaise(), signals);
        for (const box of lightboxes)
            box.connectObject('notify::visible', () => this._queueRaise(), signals);
        this._raise();
    }

    _queueRaise() {
        if (!this._raiseLater) {
            this._raiseLater = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
                this._raise();
                this._raiseLater = 0;
                return GLib.SOURCE_REMOVE;
            });
        }
    }

    _raise() {
        if (!placeBelowLightboxes(this.cover, this.lightboxes) && Main.uiGroup.get_last_child() !== this.cover)
            Main.uiGroup.set_child_above_sibling(this.cover, null);
    }

    detach() {
        saverBridge = null;
        if (this._timeout)
            GLib.source_remove(this._timeout);
        if (this._raiseLater)
            global.compositor.get_laters().remove(this._raiseLater);
        this._signals.destroy();
        this.blank.setBridgedSaver(null);
    }

    finish(destination) {
        this.detach();
        if (destination === 'sleep')
            this.blank.fade(0);
        this.cover.destroy();
        bridgeInput?.finish(false);
        bridgeInput = this.input;
        bridgeInput.finish(destination === 'prompt');
        this.inhibitors.destroy();
        if (destination === 'prompt')
            showPrompt(this.shield);
        else if (this.shield.locked && !this.shield.active)
            restoreLockScreen(this.shield);
        else if (!this.shield.active)
            this.shield._showPointer();
        if (this.releaseBlank({finish: false}))
            this.blank.refresh();
    }
}

class SaverInput {
    constructor(dismiss) {
        this.dismiss = dismiss;
        this._pointer = global.get_pointer().slice(0, 2);
        this._blockedKeys = new Set();
        // The shield's grab dispatches inside uiGroup, bypassing captured-event.
        this._filter = Clutter.Event.add_filter(null, event => this._capture(event));
    }

    finish(drain) {
        this.dismiss = null;
        if (this._filter && (!drain || !this._blockedKeys.size)) {
            Clutter.Event.remove_filter(this._filter);
            this._filter = 0;
        }
    }

    _capture(event) {
        const type = event.type();
        if (type === E.KEY_PRESS || type === E.KEY_RELEASE) {
            if (MEDIA_KEYS.has(event.get_key_symbol()))
                return Clutter.EVENT_PROPAGATE;
            const key = event.get_key_code();
            if (type === E.KEY_RELEASE) {
                if (this._blockedKeys.delete(key) && !this.dismiss) {
                    this.finish(true);
                    return Clutter.EVENT_STOP;
                }
            } else if (this.dismiss) {
                this._blockedKeys.add(key);
            } else if (this._blockedKeys.has(key)) {
                if (event.get_flags() & Clutter.EventFlags.FLAG_REPEATED)
                    return Clutter.EVENT_STOP;
                this._blockedKeys.delete(key);
                this.finish(true);
            }
        }
        if (!this.dismiss)
            return Clutter.EVENT_PROPAGATE;
        if (type === E.MOTION) {
            const [x, y] = event.get_coords();
            if (Math.hypot(x - this._pointer[0], y - this._pointer[1]) > 3)
                this.dismiss();
            return Clutter.EVENT_STOP;
        }
        if (!INPUT.has(type))
            return Clutter.EVENT_PROPAGATE;
        this.dismiss();
        return Clutter.EVENT_STOP;
    }
}

function placeBelowLightboxes(cover, lightboxes) {
    const group = Main.uiGroup;
    const children = group.get_children();
    const index = children.findIndex(actor => actor.visible && lightboxes.includes(actor));
    if (index < 0)
        return false;
    if (children[index - 1] !== cover)
        group.set_child_below_sibling(cover, children[index]);
    return true;
}

function activatePrompt(shield) {
    const dialog = shield._dialog;
    try {
        dialog?.activate();
    } catch (error) {
        console.warn(`Andromeda screen saver prompt: ${error}`);
    }
    return dialog;
}

function showPrompt(shield, failedPrompt = null) {
    shield._showPointer();
    const previous = shield._dialog?._authPrompt;
    if (previous?.verificationStatus === AuthPromptStatus.VERIFICATION_FAILED)
        failedPrompt = previous;
    const dialog = activatePrompt(shield);
    if (dialog) {
        const prompt = dialog._authPrompt;
        const entry = prompt?._entry;
        if (prompt && prompt._mainContent !== prompt._inputWell)
            return;
        if (entry?.mapped && entry.reactive)
            entry.grab_key_focus();
        else if (entry && !entry.mapped && prompt._queryingService === null) {
            // A fresh verification can already have disabled the hidden entry.
            if (entry.reactive || (prompt !== failedPrompt && prompt.verificationStatus === AuthPromptStatus.VERIFYING))
                prompt.startPreemptiveInput();
        } else {
            dialog.navigate_focus(null, St.DirectionType.TAB_FORWARD, false);
        }
    }
}

function restoreLockScreen(shield) {
    const dialog = shield._dialog;
    if (dialog && dialog._activePage === dialog._promptBox) {
        showPrompt(shield);
    } else {
        dialog?.grab_key_focus();
        shield._hidePointerUntilMotion();
    }
}

function sceneError(error) {
    console.warn(`Andromeda screen saver scene: ${error}`);
}

function allowedOsd(icon) {
    return icon instanceof Gio.ThemedIcon && icon.get_names().some(name =>
        /^(audio-volume-|audio-output-|audio-headphones|microphone-sensitivity-|display-brightness-|keyboard-brightness-)/.test(name));
}
