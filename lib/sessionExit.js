import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';
import {gettext as _} from 'gettext';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as ModalDialog from 'resource:///org/gnome/shell/ui/modalDialog.js';
import * as Signals from 'resource:///org/gnome/shell/misc/signals.js';

import {logoutSoundWait as soundWait, playLogoutSound} from './sessionExitSound.js';
import {isHiddenPlayerWindow} from './hiddenWindows.js';
import {isUserSession} from './sessionMode.js';

// The probe replaces these before confirming: never send signals to test processes.
export const sessionExitHooks = {
    launch: argv => Gio.Subprocess.new(argv, Gio.SubprocessFlags.NONE),
    promptMs: 500,
    blockedCapMs: 2000,
    forceTermMs: 1500,
    forceKillMs: 3000,
    closeTimeoutMs: 4000,
};

function _isOwnClient(window) {
    return [window.get_gtk_application_id(), window.get_wm_class()].some(id =>
        /^org\.gnome\.(Shell\.Extensions\.)?Andromeda(\.|$)/.test(id ?? ''));
}

export function sessionExitWindowAllowed(window) {
    const pid = window.get_pid();
    return !isHiddenPlayerWindow(window) && !_isOwnClient(window) && !window.is_override_redirect() &&
        !Main.wm._destroying.has(window.get_compositor_private()) &&
        Number.isInteger(pid) && pid > 1 && pid !== new Gio.Credentials().get_unix_pid();
}

export function isBrowser(window, app = null) {
    app ??= window ? Shell.WindowTracker.get_default().get_window_app(window) : null;
    const ids = [window?.get_wm_class(), window?.get_gtk_application_id(), app?.get_id()];
    return ids.some(id => id && (
        /(^|[.\s_/-])(chrom(?:e|ium)?|google-chrome|brave|microsoft-edge|vivaldi|opera)($|[.\s_/-])/i.test(id) ||
        /(^|[.\s_/-])(firefox|librewolf|zen|floorp|waterfox)($|[.\s_/-])/i.test(id)));
}

export function logoutSoundWait(animated = St.Settings.get().enable_animations) {
    return soundWait(animated);
}

// Siblings of the wallpaper stay below windows and overview window previews. Never
// make the wallpaper translucent: the compositor may have nothing valid behind it.
class WallpaperCover {
    constructor() {
        this._covers = new Map();
        this._preserved = false;
        this._watching = false;
    }

    show(opacity) {
        const desktop = Main.layoutManager._backgroundGroup;
        const greeter = Main.sessionMode.isGreeter ? Main.screenShield._dialog : null;
        const backgrounds = [desktop];
        if (greeter?.get_parent())
            backgrounds.push(greeter);
        const display = Main.overview._overview?.controls?._workspacesDisplay;
        for (const view of display?._workspacesViews ?? []) {
            const workspaceView = view._workspacesView ?? view;
            for (const workspace of workspaceView._workspaces ?? [workspaceView._workspace]) {
                const group = workspace?._background?._backgroundGroup;
                if (group)
                    backgrounds.push(group);
            }
        }
        // The desks overview draws its blurred wallpaper in its own backdrop actors.
        for (const actor of Main.layoutManager.overviewGroup.get_children()) {
            if (actor.name === 'andromeda-desks-backdrop')
                backgrounds.push(actor);
        }
        for (const group of backgrounds) {
            if (this._covers.has(group))
                continue;
            const stageSized = group === desktop || group === greeter;
            const cover = new St.Widget({name: 'andromeda-wallpaper-cover',
                style: 'background-color: black;', opacity,
                width: stageSized ? global.screen_width : group.width,
                height: stageSized ? global.screen_height : group.height,
                x_expand: true, y_expand: true, reactive: false, can_focus: false});
            cover.add_accessible_state(Atk.StateType.HORIZONTAL);
            cover.add_constraint(new Clutter.BindConstraint({
                source: stageSized ? global.stage : group,
                coordinate: Clutter.BindCoordinate.SIZE,
            }));
            // Overview wallpapers sit in parents that allocate every child to their own
            // box (WorkspaceBackground), so cover those from inside, as their top child.
            if (stageSized)
                group.get_parent().insert_child_above(cover, group);
            else
                group.add_child(cover);
            this._covers.set(group, cover);
            cover.connectObject('destroy', () => this._covers.delete(group), this);
        }
        // Mutter's stack sync lowers every window actor below the plain actors in the
        // window group, which would lift the desktop cover over the closing windows.
        if (this._covers.has(desktop) && !this._preserved && !this._watching) {
            this._watching = true;
            global.display.connectObject('restacked', () => this._restack(), this);
        }
    }

    _restack() {
        const desktop = Main.layoutManager._backgroundGroup;
        const cover = this._covers.get(desktop);
        const parent = desktop.get_parent();
        if (cover && cover.get_parent() === parent && desktop.get_next_sibling() !== cover)
            parent.set_child_above_sibling(cover, desktop);
    }

    // One timeline on the stage drives every cover. Easing a cover itself would jump
    // to the end while it is unmapped (the desktop wallpaper behind the startup overview),
    // and the cover would then be gone when the desktop appears.
    fade(opacity, duration, onStopped = null) {
        this._stopTimeline();
        const from = new Map([...this._covers.values()].map(cover => [cover, cover.opacity]));
        if (!St.Settings.get().enable_animations || duration <= 0) {
            for (const cover of from.keys())
                cover.opacity = opacity;
            onStopped?.();
            return;
        }
        const timeline = new Clutter.Timeline({actor: global.stage, duration});
        timeline.set_progress_mode(Clutter.AnimationMode.EASE_OUT_QUAD);
        const step = () => {
            const p = timeline.get_progress();
            for (const [cover, start] of from) {
                if (this._covers.get(this._groupOf(cover)) === cover)
                    cover.opacity = Math.round(start + (opacity - start) * p);
            }
        };
        timeline.connect('new-frame', step);
        timeline.connect('completed', () => {
            step();
            this._timeline = null;
            onStopped?.();
        });
        this._timeline = timeline;
        timeline.start();
    }

    _groupOf(cover) {
        for (const [group, candidate] of this._covers) {
            if (candidate === cover)
                return group;
        }
        return null;
    }

    _stopTimeline() {
        this._timeline?.stop();
        this._timeline = null;
    }

    preserve() {
        // Feature teardown may already have disposed the covers on a later call.
        if (this._preserved)
            return;
        this._preserved = true;
        this._stopTimeline();
        this._watching = false;
        global.display.disconnectObject(this);
        for (const cover of this._covers.values())
            cover.disconnectObject(this);
    }

    destroy() {
        this._stopTimeline();
        this._watching = false;
        global.display.disconnectObject(this);
        for (const cover of this._covers.values()) {
            cover.disconnectObject(this);
            cover.remove_all_transitions();
            cover.destroy();
        }
        this._covers.clear();
    }
}

class SessionExit extends Signals.EventEmitter {
    constructor() {
        super();
        this._owners = new Set();
        this._actors = new Map();
        this._promise = null;
        this._waitId = this._fadeId = this._closeId = 0;
        this._confirmation = null;
        this._continuation = null;
        this._replaying = false;
        this._inputShield = null;
        this._cursorWanted = this._cursorHidden = false;
        this._cover = null;
        this._windows = new Set();
        this._pendingWindows = new Set();
        this._promptWindows = new Set();
        this._damagedWindows = new Set();
        this._damageActors = new Map();
        this._shuttingDown = false;
    }

    get ending() {
        return this._promise !== null;
    }

    enable(settings) {
        this._shuttingDown = false;
        this._settings = settings;
        settings.connectObject('changed::session-exit-sound', () => {
            this._syncLoginSound();
            this._syncHook();
        }, this);
        Main.sessionMode.connectObject('updated', () => this._syncHook(), this);
        this._syncLoginSound();
        this._syncHook();
    }

    disable(disablingExtension = false) {
        // Autostart is read before Shell starts; keep the override across rebases.
        if (disablingExtension)
            this._syncLoginSound(true);
        this._settings.disconnectObject(this);
        Main.sessionMode.disconnectObject(this);
        this._settings = null;
        this._owners.clear();
        this._syncHook();
    }

    acquire(owner) {
        this._owners.add(owner);
        this._syncHook();
    }

    _soundEnabled() {
        return (isUserSession(Main.sessionMode) || Main.sessionMode.currentMode === 'unlock-dialog') &&
            this._settings?.get_boolean('session-exit-sound');
    }

    _syncLoginSound(remove = false) {
        try {
            if (!isUserSession(Main.sessionMode) && Main.sessionMode.currentMode !== 'unlock-dialog')
                return;
            const file = Gio.File.new_for_path(GLib.build_filenamev([
                GLib.get_user_config_dir(), 'autostart', 'libcanberra-login-sound.desktop',
            ]));
            let contents = null;
            try {
                [, contents] = file.load_contents(null);
            } catch (error) {
                if (!error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
                    throw error;
            }
            if (contents !== null &&
                !new TextDecoder().decode(contents).includes('X-Andromeda-Managed=true'))
                return;
            if (remove || this._settings.get_boolean('session-exit-sound')) {
                if (contents !== null)
                    file.delete(null);
                return;
            }
            if (contents !== null)
                return;
            try {
                file.get_parent().make_directory_with_parents(null);
            } catch (error) {
                if (!error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.EXISTS))
                    throw error;
            }
            // Exclusive creation also leaves a user override made during the read alone.
            const output = file.create(Gio.FileCreateFlags.PRIVATE, null);
            try {
                output.write_all(new TextEncoder().encode('[Desktop Entry]\nType=Application\n' +
                    'Name=GNOME Login Sound\nHidden=true\nX-Andromeda-Managed=true\n'), null);
            } finally {
                output.close(null);
            }
        } catch (error) {
            logError(error);
        }
    }

    _syncHook() {
        if (!this._owners.size && !this._soundEnabled()) {
            if (this._dialog) {
                for (const [name, descriptor] of Object.entries(this._descriptors)) {
                    if (descriptor)
                        Object.defineProperty(this._dialog, name, descriptor);
                    else
                        delete this._dialog[name];
                }
            }
            this.restore();
            this._dialog = this._descriptors = null;
            return;
        }
        if (this._dialog)
            return;
        const dialog = Main.endSessionDialog;
        this._dialog = dialog;
        this._descriptors = {
            _confirm: Object.getOwnPropertyDescriptor(dialog, '_confirm'),
            cancel: Object.getOwnPropertyDescriptor(dialog, 'cancel'),
        };
        const original = dialog._confirm;
        const exit = this;
        dialog._confirm = async function (...args) {
            // Stock callbacks may retain an override after the feature is disabled.
            if (exit._dialog !== dialog)
                return original.apply(this, args);
            if (exit._confirmation)
                return;
            const confirmation = {args, confirmedAt: GLib.get_monotonic_time(), replayed: exit._replaying};
            exit._confirmation = confirmation;
            exit._continuation = null;
            try {
                const force = this._andromedaBlocked === true;
                this._stopTimer();
                if (await exit.play({force}) && exit._confirmation === confirmation)
                    await original.apply(this, args);
            } catch (error) {
                logError(error);
                exit.restore();
            } finally {
                if (exit._confirmation === confirmation)
                    exit._confirmation = null;
            }
        };
        const originalCancel = dialog.cancel;
        dialog.cancel = function cancel(...args) {
            if (dialog.cancel === cancel)
                dialog._andromedaClearContinue?.();
            const result = originalCancel.apply(this, args);
            // After hand-off a new OpenAsync can give the dialog another grab.
            // Our own stock cancel still has a pending confirmation.
            if (dialog.cancel === cancel && exit.ending && !exit._confirmation && !exit._resolve)
                exit.restore();
            return result;
        };
        // gnome-session calls OpenAsync again if an inhibitor goes away before the confirm signal.
        for (const [name, pendingResult] of [['open', true], ['_startTimer', undefined]]) {
            const descriptor = Object.getOwnPropertyDescriptor(dialog, name);
            this._descriptors[name] = descriptor;
            Object.defineProperty(dialog, name, {
                configurable: descriptor?.configurable ?? true,
                enumerable: descriptor?.enumerable ?? true,
                writable: descriptor?.writable ?? true,
                value(...args) {
                    if (exit._dialog === dialog) {
                        if (exit._confirmation)
                            return pendingResult;
                        // Stock open() skips the modal grab while the fade still reports OPENED.
                        if (name === 'open' && exit.ending &&
                            dialog.state === ModalDialog.State.OPENED && !dialog._hasModal) {
                            dialog.dialogLayout.remove_transition('opacity');
                            dialog._setState(ModalDialog.State.FADED_OUT);
                        }
                    }
                    return Object.getPrototypeOf(dialog)[name].apply(this, args);
                },
            });
        }
        const closeDescriptor = Object.getOwnPropertyDescriptor(dialog, 'Close');
        this._descriptors.Close = closeDescriptor;
        Object.defineProperty(dialog, 'Close', {
            configurable: closeDescriptor?.configurable ?? true,
            enumerable: closeDescriptor?.enumerable ?? true,
            writable: closeDescriptor?.writable ?? true,
            value(...args) {
                const result = Object.getPrototypeOf(dialog).Close.apply(this, args);
                // gnome-session calls Close when a confirmed restart or shutdown fails.
                if (exit._dialog === dialog && exit.ending && !exit._confirmation && !exit._resolve)
                    exit.restore();
                return result;
            },
        });
    }

    replayConfirmation(dialog, continueUntil) {
        const continuation = this._continuation;
        if (this._dialog !== dialog || !continuation || continuation.continueUntil !== continueUntil ||
            dialog._andromedaBlocked || dialog._applications?.length ||
            ![ModalDialog.State.OPENED, ModalDialog.State.OPENING].includes(dialog.state) ||
            this.ending || this._confirmation || GLib.get_monotonic_time() >= continueUntil)
            return false;
        this._continuation = null;
        this._replaying = true;
        try {
            dialog._confirm(...continuation.args);
        } finally {
            this._replaying = false;
        }
        return true;
    }

    clearContinuation(dialog) {
        if (this._dialog === dialog)
            this._continuation = null;
    }

    release(owner) {
        this._owners.delete(owner);
        if (!this._owners.size)
            this.restore();
        this._syncHook();
    }

    _remember(actor, property) {
        if (!this._actors.has(actor)) {
            this._actors.set(actor, {});
            actor.connectObject('destroy', () => this._actors.delete(actor), this);
        }
        const saved = this._actors.get(actor);
        if (!(property in saved))
            saved[property] = actor[property];
    }

    _ease(actor, property, value, duration, mode) {
        this._remember(actor, property);
        actor.remove_transition(property.replaceAll('_', '-'));
        if (St.Settings.get().enable_animations)
            actor.ease({[property]: value, duration, mode});
        else
            actor[property] = value;
    }

    _grabInput() {
        const actor = new St.Widget({name: 'andromeda-exit-input-shield', reactive: true});
        actor.add_accessible_state(Atk.StateType.HORIZONTAL);
        actor.add_constraint(new Clutter.BindConstraint({
            source: global.stage, coordinate: Clutter.BindCoordinate.SIZE,
        }));
        Main.layoutManager.addTopChrome(actor);
        const shield = this._inputShield = {actor, grab: null};
        actor.connectObject('destroy', () => {
            // Shell pops this grab if uiGroup destroys the shield first.
            shield.grab?.disconnectObject(this);
            this._inputShield = null;
        }, this);
        shield.grab = Main.pushModal(actor, {actionMode: Shell.ActionMode.NONE});
        shield.grab.connectObject('notify::revoked', grab => {
            // A newer dialog grab needs its buttons to be pickable through the shield.
            actor.reactive = !grab.is_revoked();
            actor.queue_relayout();
            this._syncCursor();
        }, this);
    }

    // From the chime on the pointer is hidden, except over a dialog that took input back.
    _syncCursor() {
        const hide = this._cursorWanted && !this._inputShield?.grab?.is_revoked();
        if (hide === this._cursorHidden)
            return;
        try {
            const tracker = global.backend.get_cursor_tracker();
            if (hide)
                tracker.inhibit_cursor_visibility();
            else
                tracker.uninhibit_cursor_visibility();
            this._cursorHidden = hide;
        } catch (error) {
            // A pointer that can't be hidden must not interrupt the exit.
            logError(error);
        }
    }

    _releaseInput() {
        if (!this._inputShield)
            return;
        const {actor, grab} = this._inputShield;
        this._inputShield = null;
        actor.disconnectObject(this);
        grab?.disconnectObject(this);
        if (grab)
            Main.popModal(grab);
        actor.destroy();
    }

    play(options = {}) {
        if (this._promise)
            return this._promise;
        if (!this._dialog)
            return Promise.resolve(true);
        this._promise = new Promise(resolve => { this._resolve = resolve; });
        const promise = this._promise;
        // Snapshot listeners must freeze before _closeWindows sends its first delete.
        this.emit('session-exit', true);
        const confirmedAt = GLib.get_monotonic_time();
        const force = options.force === true;
        let termSent = false;
        let killSent = false;
        const animated = St.Settings.get().enable_animations;
        this._dialog._fadeOutDialog();
        this._grabInput();
        const start = () => {
            this._closeId = 0;
            this._cursorWanted = true;
            this._syncCursor();
            let wait = animated ? 500 : 50;
            if (this._soundEnabled()) {
                try {
                    const player = global.display.get_sound_player();
                    const duration = playLogoutSound(player, _('Logging out'));
                    if (duration !== null)
                        wait = Math.max(wait, Math.min(duration + 100, 4000));
                } catch (error) {
                    // A missing sound theme or device must not interrupt confirmation.
                    logError(error);
                }
            }
            // Start the sound deadline before synchronous exit setup, which can
            // upload wallpaper covers and consume several frames on its own.
            this._waitId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, Math.ceil(wait), () => {
                this._waitId = 0;
                this._resolve(true);
                this._resolve = null;
                return GLib.SOURCE_REMOVE;
            });
            if (this._owners.size)
                this._animateExit(animated);
            return GLib.SOURCE_REMOVE;
        };
        const showBlocked = this._dialog._andromedaShowBlocked;
        const watchDamage = !force && !!showBlocked;
        const closeTimeoutMs = watchDamage ? sessionExitHooks.blockedCapMs : sessionExitHooks.closeTimeoutMs;
        const motion = this._owners.size && this._closeWindows(force, watchDamage);
        const motionMs = motion && animated ? 150 : 0;
        if (motionMs || this._pendingWindows.size || this._closeCancelled) {
            // Signals only record state. Defer restores out of map/unmanaged, and use
            // wall time rather than a window frame clock, which may have stopped.
            this._closeId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 10, () => {
                const managed = new Set(global.display.list_all_windows());
                for (const window of this._pendingWindows) {
                    if (!managed.has(window) || isHiddenPlayerWindow(window))
                        this._pendingWindows.delete(window);
                }
                for (const window of this._promptWindows) {
                    if (managed.has(window) && isHiddenPlayerWindow(window))
                        this._promptWindows.delete(window);
                }
                const elapsed = (GLib.get_monotonic_time() - confirmedAt) / 1000;
                if (force) {
                    if (!termSent && elapsed >= sessionExitHooks.forceTermMs) {
                        termSent = true;
                        this._signalWindows('-TERM');
                    }
                    if (!killSent && elapsed >= sessionExitHooks.forceKillMs) {
                        killSent = true;
                        this._signalWindows('-KILL');
                    }
                    if (elapsed >= closeTimeoutMs) {
                        this._closeId = 0;
                        this._disconnectWindows();
                        return start();
                    }
                } else if ((this._closeCancelled && this._promptWindows.size) ||
                    (this._pendingWindows.size && elapsed >= closeTimeoutMs) ||
                    (watchDamage && elapsed >= sessionExitHooks.promptMs && [...this._damagedWindows].some(window =>
                        this._pendingWindows.has(window) && sessionExitWindowAllowed(window)))) {
                    this._closeId = 0;
                    // Another exit owner can keep this poll running after the dialog feature is disabled.
                    const reportBlocked = showBlocked && showBlocked === this._dialog._andromedaShowBlocked;
                    const windows = [...this._pendingWindows].filter(window =>
                        managed.has(window) && sessionExitWindowAllowed(window));
                    const prompts = new Set(this._promptWindows);
                    const confirmation = this._confirmation;
                    const continueUntil = confirmation && !confirmation.replayed
                        ? confirmation.confirmedAt + sessionExitHooks.closeTimeoutMs * 1000 : 0;
                    this.restore(false, {keepDialog: !!reportBlocked});
                    if (reportBlocked) {
                        if (continueUntil)
                            this._continuation = {continueUntil, args: confirmation.args};
                        showBlocked(windows, prompts, {continueUntil});
                    }
                    return GLib.SOURCE_REMOVE;
                }
                if (this._pendingWindows.size || elapsed < motionMs)
                    return GLib.SOURCE_CONTINUE;
                this._closeId = 0;
                this._disconnectWindows();
                return start();
            });
        } else {
            this._disconnectWindows();
            start();
        }
        return promise;
    }

    _closeWindows(force, watchDamage) {
        const windows = new Set(global.get_window_actors().filter(actor =>
            actor.mapped && !isHiddenPlayerWindow(actor.meta_window) && !Main.wm._destroying.has(actor)));
        const thumbnails = new Set();
        if (Main.overview.visible) {
            const controls = Main.overview._overview?.controls;
            if (controls?._thumbnailsBox?.mapped)
                thumbnails.add(controls._thumbnailsBox);
            for (const view of controls?._workspacesDisplay?._workspacesViews ?? []) {
                const workspaceView = view._workspacesView ?? view;
                for (const workspace of workspaceView._workspaces ?? [workspaceView._workspace]) {
                    for (const preview of workspace?._windows ?? []) {
                        if (!isHiddenPlayerWindow(preview.metaWindow))
                            windows.add(preview);
                    }
                }
                if (view._thumbnails?.mapped)
                    thumbnails.add(view._thumbnails);
            }
        }
        const parts = this._exitParts();
        const reduced = St.Settings.get().reducedMotion === St.ReducedMotion.REDUCE;
        for (const actor of windows) {
            actor.remove_all_transitions();
            this._closeActor(actor, reduced ? 1 : 0.8);
        }
        for (const actor of thumbnails)
            this._ease(actor, 'opacity', 0, 150, Clutter.AnimationMode.EASE_OUT_QUAD);
        for (const actor of parts)
            this._closeActor(actor, reduced ? 1 : 0.96);

        // Overview real windows are unmapped, so enumerate MetaWindows independently
        // of the actors and previews receiving the visual close above.
        const initial = new Set(global.display.list_all_windows());
        this._closeCancelled = false;
        global.window_manager.connectObject('map', (_wm, actor) => {
            const window = actor.meta_window;
            if (!initial.has(window) && sessionExitWindowAllowed(window) && [Meta.WindowType.NORMAL, Meta.WindowType.DIALOG,
                Meta.WindowType.MODAL_DIALOG].includes(window.get_window_type())) {
                this._promptWindows.add(window);
                if (!this._windows.has(window)) {
                    this._windows.add(window);
                    this._pendingWindows.add(window);
                    window.connectObject('unmanaged', () => this._pendingWindows.delete(window), this);
                }
                if (!force)
                    this._closeCancelled = true;
            }
        }, this);
        const browsers = new Set();
        const nonBlocking = new Set();
        // Prompts reported by an earlier cooperative attempt can already be open
        // when "anyway" is clicked. Track those transients for force escalation too.
        const prompts = force ? [...initial].filter(window => window.get_transient_for() &&
            sessionExitWindowAllowed(window) && [Meta.WindowType.NORMAL, Meta.WindowType.DIALOG,
                Meta.WindowType.MODAL_DIALOG].includes(window.get_window_type())) : [];
        const closable = [...initial].filter(window => {
            const type = window.get_window_type();
            if (isHiddenPlayerWindow(window) || _isOwnClient(window) || window.is_override_redirect() || window.get_transient_for() ||
                ![Meta.WindowType.NORMAL, Meta.WindowType.DIALOG, Meta.WindowType.MODAL_DIALOG,
                    Meta.WindowType.UTILITY].includes(type) ||
                Main.wm._destroying.has(window.get_compositor_private()))
                return false;
            // Background helpers get a close request, but cannot hold up the exit.
            if (window.is_skip_taskbar() && [Meta.WindowType.NORMAL, Meta.WindowType.UTILITY].includes(type)) {
                nonBlocking.add(window);
                return window.can_close();
            }
            if (isBrowser(window)) {
                browsers.add(window);
                return true;
            }
            return window.can_close();
        });
        // Main.wm's force-quit dialogs are Shell actors, not client MetaWindows.
        // Install every listener before any request: several browser windows may
        // disappear together in response to one process signal.
        for (const window of [...closable, ...prompts]) {
            if (nonBlocking.has(window))
                continue;
            this._windows.add(window);
            this._pendingWindows.add(window);
            window.connectObject('unmanaged', () => {
                this._pendingWindows.delete(window);
                this._damagedWindows.delete(window);
                this._disconnectDamage(window);
            }, this);
        }
        const pids = new Set();
        for (const window of closable) {
            try {
                if (isHiddenPlayerWindow(window))
                    continue;
                if (browsers.has(window)) {
                    const pid = window.get_pid();
                    if (Number.isInteger(pid) && pid > 1 &&
                        pid !== new Gio.Credentials().get_unix_pid() && !pids.has(pid)) {
                        pids.add(pid);
                        sessionExitHooks.launch(['kill', '-TERM', '--', `${pid}`]);
                    }
                } else {
                    if (watchDamage && this._pendingWindows.has(window)) {
                        const actor = window.get_compositor_private();
                        if (actor) {
                            // Keep the one-shot watch separate from the motion's destroy handler.
                            this._damageActors.set(window, actor);
                            actor.connectObject('damaged', () => {
                                this._damagedWindows.add(window);
                                this._disconnectDamage(window);
                            }, 'destroy', () => this._disconnectDamage(window), this._damageActors);
                        }
                    }
                    window.delete(global.get_current_time());
                }
            } catch (error) {
                // Keep tracking a failed request; the cap restores the remaining UI.
                logError(error);
            }
        }
        return windows.size > 0 || thumbnails.size > 0 || parts.length > 0;
    }

    _exitParts() {
        if (Main.sessionMode.isGreeter) {
            const dialog = Main.screenShield._dialog;
            return dialog ? dialog.get_children().filter(actor =>
                actor.visible && actor.name !== 'andromeda-login-backdrop') : [];
        }
        const desktop = Main.layoutManager._backgroundGroup.get_children().find(actor => actor.name === 'andromeda-desktop');
        const pinned = Main.layoutManager.uiGroup.get_children().find(actor =>
            actor.visible && actor.name === 'andromeda-pinned-notes');
        const parts = desktop ? [desktop] : [];
        if (pinned)
            parts.push(pinned);
        return parts;
    }

    _closeActor(actor, scale) {
        this._remember(actor, 'pivot_point');
        actor.set_pivot_point(0.5, 0.5);
        for (const [property, value] of Object.entries({opacity: 0, scale_x: scale, scale_y: scale}))
            this._ease(actor, property, value, 150, Clutter.AnimationMode.EASE_OUT_QUAD);
    }

    _signalWindows(signal) {
        const pids = new Set();
        const shellPid = new Gio.Credentials().get_unix_pid();
        const managed = new Set(global.display.list_all_windows());
        for (const window of this._pendingWindows) {
            if (!managed.has(window) || !sessionExitWindowAllowed(window))
                continue;
            const pid = window.get_pid();
            if (!Number.isInteger(pid) || pid <= 1 || pid === shellPid || pids.has(pid))
                continue;
            pids.add(pid);
            try {
                sessionExitHooks.launch(['kill', signal, '--', `${pid}`]);
            } catch (error) {
                // A failed signal must not interrupt the force-close deadlines.
                logError(error);
            }
        }
    }

    _disconnectDamage(window) {
        const actor = this._damageActors.get(window);
        if (this._damageActors.delete(window))
            actor.disconnectObject(this._damageActors);
    }

    _disconnectWindows() {
        global.window_manager.disconnectObject(this);
        for (const window of this._damageActors.keys())
            this._disconnectDamage(window);
        for (const window of this._windows)
            window.disconnectObject(this);
        this._windows.clear();
        this._pendingWindows.clear();
        this._promptWindows.clear();
        this._damagedWindows.clear();
        this._closeCancelled = false;
    }

    _animateExit(animated) {
        this.emit('session-exit-motion', true);
        for (const indicator of Object.values(Main.panel.statusArea))
            indicator.menu?.close();
        this._ease(Main.panel, 'translation_y', -Main.panel.height, 300,
            Clutter.AnimationMode.EASE_OUT_CUBIC);
        const fade = () => {
            this._fadeId = 0;
            this._cover = new WallpaperCover();
            this._cover.show(0);
            this._cover.fade(255, 250);
            return GLib.SOURCE_REMOVE;
        };
        if (animated)
            this._fadeId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 100, fade);
        else
            fade();
    }

    restore(shuttingDown = false, {keepDialog = false} = {}) {
        this._releaseInput();
        // Shutdown teardown re-enters through feature release() and disable().
        this._shuttingDown ||= shuttingDown;
        for (const id of [this._waitId, this._fadeId, this._closeId]) {
            if (id)
                GLib.source_remove(id);
        }
        this._waitId = this._fadeId = this._closeId = 0;
        this._disconnectWindows();
        // Shutdown keeps the pointer hidden over the final black frames.
        if (this._shuttingDown)
            this._cover?.preserve();
        else {
            this._cursorWanted = false;
            this._syncCursor();
            this._cover?.destroy();
            this._cover = null;
        }
        if (this._confirmation && !this._shuttingDown && !keepDialog) {
            // The stock fade drops the grab but keeps its lightbox and input blocker.
            this._dialog.dialogLayout.remove_transition('opacity');
            this._dialog.cancel();
        }
        this._resolve?.(false);
        this._resolve = this._promise = this._confirmation = null;
        this._continuation = null;
        const managed = new Set(global.display.list_all_windows());
        for (const [actor, saved] of this._actors) {
            const window = actor.meta_window ?? actor.metaWindow;
            if (window && (!managed.has(window) || isHiddenPlayerWindow(window))) {
                actor.disconnectObject(this);
                continue;
            }
            for (const [property, value] of Object.entries(saved)) {
                if (property !== 'pivot_point')
                    actor.remove_transition(property.replaceAll('_', '-'));
                if (!this._actors.has(actor))
                    break;
                if (!this._shuttingDown)
                    actor[property] = value;
            }
            if (this._actors.has(actor))
                actor.disconnectObject(this);
        }
        this._actors.clear();
        if (!this._shuttingDown) {
            this.emit('session-exit', false);
            this.emit('session-exit-motion', false);
        }
    }
}

export const sessionExit = new SessionExit();

export function playSessionExit(options) {
    return sessionExit.play(options);
}
