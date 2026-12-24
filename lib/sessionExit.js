import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from './st.js';
import {gettext as _} from 'gettext';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as ModalDialog from 'resource:///org/gnome/shell/ui/modalDialog.js';
import * as Signals from 'resource:///org/gnome/shell/misc/signals.js';

import {logoutSoundWait as soundWait, playLogoutSound} from './sessionExitSound.js';
import {isUserSession} from './sessionMode.js';
import {matchesExitType} from './osUpdates.js';

// The probe replaces these before confirming: never send signals to test processes.
export const sessionExitHooks = {
    launch: argv => Gio.Subprocess.new(argv, Gio.SubprocessFlags.NONE),
    promptMs: 500,
    blockedCapMs: 2000,
    forceTermMs: 1500,
    forceKillMs: 3000,
    closeTimeoutMs: 4000,
};

const FIRMWARE_OPEN_US = 10000000;

function callLogind(proxy, method, parameters) {
    return new Promise((resolve, reject) => {
        proxy.call(method, parameters, Gio.DBusCallFlags.NONE, -1, null, (_proxy, result) => {
            try {
                resolve(proxy.call_finish(result).deepUnpack());
            } catch (error) {
                reject(error);
            }
        });
    });
}

function _isOwnClient(window) {
    return [window.get_gtk_application_id(), window.get_wm_class()].some(id =>
        /^org\.gnome\.(Shell\.Extensions\.)?Andromeda(\.|$)/.test(id ?? ''));
}

export function sessionExitWindowAllowed(window) {
    const pid = window.get_pid();
    return !_isOwnClient(window) && !window.is_override_redirect() &&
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

// The login or lock screen's page, which paints its own wallpaper above the desktop's.
function shieldPage() {
    const {isGreeter, isLocked} = Main.sessionMode;
    return isGreeter || isLocked ? Main.screenShield._dialog : null;
}

// The lock screen keeps its wallpaper layers outside the box that holds its parts.
function lockPartsBox() {
    return Main.sessionMode.isGreeter ? null : shieldPage()?._stack.get_parent() ?? null;
}

// Desktop and overview covers stay below windows and previews. Never make the
// wallpaper translucent: the compositor may have nothing valid behind it.
class WallpaperCover {
    constructor() {
        this._covers = new Map();
        this._preserved = false;
        this._watching = false;
    }

    show(opacity, lockGroup) {
        const desktop = Main.layoutManager._backgroundGroup;
        const page = lockGroup ?? shieldPage();
        const backgrounds = [desktop];
        if (page?.get_parent())
            backgrounds.push(page);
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
            const stageSized = group === desktop || group === page;
            const cover = this._add(group, opacity, stageSized);
            // Overview wallpapers sit in parents that allocate every child to their own
            // box (WorkspaceBackground), so cover those from inside, as their top child.
            if (group === lockGroup) {
                // Unlock hides the screen shield and reveals the window groups, so cover them
                // from uiGroup. A shutdown dialog that GNOME opens again stays above.
                const {uiGroup, modalDialogGroup} = Main.layoutManager;
                uiGroup.insert_child_below(cover, modalDialogGroup);
            } else if (stageSized)
                group.get_parent().insert_child_above(cover, group);
            else
                group.add_child(cover);
        }
        // Mutter's stack sync lowers every window actor below the plain actors in the
        // window group, which would lift the desktop cover over the closing windows.
        if (this._covers.has(desktop) && !this._preserved && !this._watching) {
            this._watching = true;
            global.display.connectObject('restacked', () => this._restack(), this);
        }
    }

    // A rebase put the windows, the panel and the lock screen back in the middle of a
    // handed-off exit. One opaque cover below the dialogs hides them all at once.
    showAll() {
        const {uiGroup, modalDialogGroup} = Main.layoutManager;
        uiGroup.insert_child_below(this._add(uiGroup, 255, true), modalDialogGroup);
    }

    _add(group, opacity, stageSized) {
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
        this._covers.set(group, cover);
        cover.connectObject('destroy', () => this._covers.delete(group), this);
        return cover;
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

// One exit at a time. Its state lives on this module's object, which outlives every
// feature instance, so GNOME turning the extension off and on again can't lose it:
//   null          no exit
//   'closing'     windows close, the chime plays and stock prepares the reply
//   'handed-off'  gnome-session has the confirmation and is ending the session
// An exit ends as 'canceled' (the dialog or disable() took it back), 'refused' (apps
// kept their windows, or gnome-session called Close) or 'ended' (the Shell shuts down).
// Teardown after the hand-off is none of these: the session is still ending.
// Every transition is a cell of the table in spec 14, "Exit lifecycle".
class SessionExit extends Signals.EventEmitter {
    constructor() {
        super();
        this._state = this.outcome = null;
        this._owners = new Set();
        this._actors = new Map();
        this._promise = null;
        this._waitId = this._fadeId = this._closeId = 0;
        this._dialog = this._dialogHooks = null;
        this._openGeneration = 0;
        this._destroyedDialogs = new WeakSet();
        this._confirmation = null;
        this._restoreButtons = null;
        this._bootOptionsId = 0;
        this._continuation = null;
        this._replaying = null;
        this._bootMenu = null;
        this._update = this._firmware = this._firmwareProxy = null;
        this._inputShield = null;
        this._cursorWanted = this._cursorHidden = false;
        this._cover = null;
        this._lockPage = this._lockGroup = null;
        this._windows = new Set();
        this._pendingWindows = new Set();
        this._promptWindows = new Set();
        this._damagedWindows = new Set();
        this._damageActors = new Map();
        this._shuttingDown = false;
    }

    get ending() {
        return this._state !== null;
    }

    get handedOff() {
        return this._state === 'handed-off';
    }

    get _firstStockConfirmation() {
        return this._state === 'closing' && this._confirmation?.phase === 'stock';
    }

    holdsLockPage(dialog) {
        return this._lockPage === dialog;
    }

    enable(settings) {
        this._shuttingDown = false;
        this._settings = settings;
        // Before any feature reads `ending`, and with or without hooks to install.
        this._reconcile();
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
        // Only a rebase comes back to an exit whose confirmation belongs to stock.
        if (disablingExtension && (this.handedOff || this._firstStockConfirmation)) {
            const dialog = Main.endSessionDialog;
            if (dialog.state === ModalDialog.State.FADED_OUT && !dialog.visible)
                dialog._setState(ModalDialog.State.CLOSED);
            this._state = null;
            this._confirmation = null;
            this._bootMenu = null;
            this._firmwareProxy = null;
        }
    }

    acquire(owner) {
        this._owners.add(owner);
        this._syncHook();
        this._resume();
    }

    // gnome-session has the confirmation.
    // logind keeps the boot menu request for the next restart, whenever that is. The largest value takes it back.
    _forgetBootMenu() {
        if (this._bootMenu)
            this._clearBootMenu(this._bootMenu);
        this._bootMenu = null;
    }

    _clearBootMenu(proxy) {
        if (!this._shuttingDown)
            proxy.SetRebootToBootLoaderMenuAsync(2n ** 64n - 1n).catch(logError);
    }

    // An expiry covers a request that opens no dialog.
    armUpdate(choice) {
        this._firmware = null;
        this._update = {choice, at: GLib.get_monotonic_time(), shown: false};
        return this._update;
    }

    disarmRequest(request) {
        if (this._update === request && !request.shown)
            this._update = null;
    }

    get _activeChoice() {
        const choice = this._update || this._firmware;
        return choice && (choice.shown || choice.generation || GLib.get_monotonic_time() - choice.at < FIRMWARE_OPEN_US)
            ? choice : null;
    }

    get updateChoice() {
        return this._update && this._activeChoice ? this._update.choice : null;
    }

    armFirmware() {
        this._update = null;
        this._firmware = {at: GLib.get_monotonic_time(), shown: false};
    }

    disarmFirmware() {
        this._firmware = null;
    }

    disarmChoice() {
        this._update = this._firmware = null;
    }

    get firmware() {
        return !!this._firmware && !!this._activeChoice;
    }

    // Only where logind asks for no password, so the dialog's answer is final.
    async canRestartToFirmware() {
        const proxy = this._dialogHooks && this._dialog._loginManager._proxy;
        if (!proxy)
            return false;
        const [answer] = await callLogind(proxy, 'CanRebootToFirmwareSetup', null);
        return answer === 'yes';
    }

    // As the boot menu: logind keeps the request until it is taken back.
    _forgetFirmware() {
        if (!this._firmwareProxy)
            return;
        this._clearFirmware(this._firmwareProxy);
        this._firmwareProxy = null;
        this.disarmChoice();
    }

    _clearFirmware(proxy) {
        if (!this._shuttingDown)
            callLogind(proxy, 'SetRebootToFirmwareSetup', new GLib.Variant('(b)', [false])).catch(logError);
    }

    // A refusal cancels the exit: the user asked for firmware settings, not for a plain restart.
    async _requestFirmware(dialog, confirmation) {
        const proxy = dialog._loginManager._proxy;
        await callLogind(proxy, 'SetRebootToFirmwareSetup', new GLib.Variant('(b)', [true]));
        if (this._confirmation === confirmation)
            this._firmwareProxy = proxy;
        else if (!this._firmwareProxy)
            this._clearFirmware(proxy);
    }

    async _requestBootMenu(dialog, confirmation) {
        const manager = dialog._loginManager;
        const proxy = manager._proxy;
        try {
            if (!proxy) {
                manager.setRebootToBootLoaderMenu();
                return;
            }
            await proxy.SetRebootToBootLoaderMenuAsync(60000000);
            if (this._confirmation === confirmation)
                this._bootMenu = proxy;
            else if (!this._bootMenu)
                this._clearBootMenu(proxy);
        } catch (error) {
            logError(error);
        }
    }

    _handOff(dialog = this._dialog) {
        this._state = 'handed-off';
        // A Close while the windows were closing closed the dialog again.
        this._holdDialog(dialog);
        this._resume();
    }

    // The dialog of a confirmed exit stays faded out, never closed, until stock's Close
    // or Cancel closes it. Stock's own buttons close it before they confirm, and a closed
    // dialog is the only trace of a Close or Cancel that arrives while the hooks are off.
    _holdDialog(dialog = this._dialog) {
        const {State} = ModalDialog;
        this._finishClosingFade(dialog);
        if (dialog.state === State.CLOSED)
            dialog._setState(State.FADED_OUT);
    }

    _finishClosingFade(dialog) {
        if (dialog.state !== ModalDialog.State.CLOSING)
            return;
        // End stock's closing fade now. Whoever waits for 'closed' still hears it.
        dialog.remove_transition('opacity');
        dialog._closeComplete();
    }

    _settleCountdownFade(dialog) {
        const {State} = ModalDialog;
        if (dialog._hasModal)
            return;
        dialog._savedKeyFocus = null;
        if ([State.OPENING, State.OPENED].includes(dialog.state)) {
            if (dialog.state === State.OPENING) {
                dialog.remove_transition('opacity');
                dialog.opacity = 255;
            }
            dialog.dialogLayout.remove_transition('opacity');
            dialog.dialogLayout.opacity = 0;
            dialog._setState(State.FADED_OUT);
        }
    }

    // A Close or Cancel that arrived while the hooks were off: stock closed the held dialog.
    _reconcile() {
        const {State} = ModalDialog;
        if (this.handedOff && [State.CLOSED, State.CLOSING].includes(Main.endSessionDialog.state))
            this.restore(false, {keepDialog: true});
    }

    // An exit stock owns keeps the screen covered and the input shielded. A rebase takes
    // both down in the middle of it (see _teardown) while the session is still ending:
    // put them back at once, with no fade, as soon as the hooks and a feature are back.
    _resume() {
        if (!this._dialog || !(this.handedOff || this._firstStockConfirmation))
            return;
        if (this._owners.size && !this._cover) {
            this._cover = new WallpaperCover();
            this._cover.showAll();
        }
        // A dialog GNOME opened again meanwhile keeps its input and the pointer until it is confirmed.
        if (this._inputShield || this._dialog._hasModal)
            return;
        this._grabInput();
        this._cursorWanted = true;
        this._syncCursor();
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

    _bindButtons(dialog) {
        const replaceClick = (button, action) => {
            const clicked = GObject.signal_handler_find(button, {signalId: 'clicked'});
            GObject.signal_handler_block(button, clicked);
            const id = button.connect('clicked', action);
            return () => {
                button.disconnect(id);
                GObject.signal_handler_unblock(button, clicked);
            };
        };
        const restore = [];
        const binding = dialog.dialogLayout._buttonKeys[Clutter.KEY_Escape];
        if (binding) {
            // Escape reads buttonInfo.action. The click handler captured the original action.
            const action = binding.action;
            const cancel = binding.action = () => dialog.cancel();
            restore.push(replaceClick(binding.button, cancel), () => {
                if (binding.action === cancel)
                    binding.action = action;
            });
        }
        const bootButton = dialog._rebootButtonAlt;
        // Close can leave this field pointing to a button that stock has since rebuilt.
        if (bootButton && dialog.buttonLayout.get_children().includes(bootButton)) {
            restore.push(replaceClick(bootButton, () => {
                if (this._confirmation || !dialog._hasModal)
                    return;
                // Stock connects after close(true), which can emit 'closed' synchronously.
                const id = this._bootOptionsId = dialog.connect('closed', () => {
                    dialog.disconnect(id);
                    this._bootOptionsId = 0;
                    if (this._confirmation?.phase === 'dismissed')
                        return;
                    if (this._dialogHooks && this._confirmation) {
                        // The boot menu is asked for once nothing blocks the restart any more.
                        this._confirmation.bootOptions = true;
                        dialog._confirm('ConfirmedReboot').catch(logError);
                    } else {
                        dialog._confirmRebootToBootLoaderMenu();
                    }
                });
                dialog.close(true);
            }));
        }
        this._restoreButtons = () => {
            for (const undo of restore)
                undo();
            this._restoreButtons = null;
        };
    }

    _dismissButtonConfirmation(dialog) {
        if (this._confirmation?.phase !== 'button-fade')
            return;
        // Complete 'closed' with confirmation blocked so the button callback disconnects.
        this._confirmation.phase = 'dismissed';
        this._finishClosingFade(dialog);
        this._confirmation = null;
    }

    _unhookDialog(dialog) {
        const hooks = this._dialogHooks;
        this._dialogHooks = null;
        this.disarmChoice();
        dialog.disconnectObject(this);
        this._restoreButtons?.();
        for (const [name, {descriptor, wrapper}] of hooks) {
            if (Object.getOwnPropertyDescriptor(dialog, name)?.value !== wrapper)
                continue;
            if (descriptor)
                Object.defineProperty(dialog, name, descriptor);
            else
                delete dialog[name];
        }
    }

    _patch(dialog, name, wrapper) {
        const descriptor = Object.getOwnPropertyDescriptor(dialog, name);
        this._dialogHooks.set(name, {descriptor, wrapper});
        const override = {
            configurable: descriptor?.configurable ?? true,
            enumerable: descriptor?.enumerable ?? true,
            writable: descriptor?.writable ?? true,
            value: wrapper,
        };
        Object.defineProperty(dialog, name, override);
    }

    _syncHook() {
        const {State} = ModalDialog;
        if (!this._owners.size && !this._soundEnabled()) {
            const dialog = this._dialog;
            if (dialog) {
                this._unhookDialog(dialog);
                this._settleCountdownFade(dialog);
                if (this._confirmation?.phase === 'button-fade') {
                    this._confirmation = null;
                    // The button's callback now confirms through stock code.
                    if (this.handedOff)
                        this._holdDialog(dialog);
                    else
                        this._finishClosingFade(dialog);
                }
            }
            this._teardown();
            this._dialog = null;
            return;
        }
        if (this._dialog)
            return;
        const dialog = Main.endSessionDialog;
        if (this._destroyedDialogs.has(dialog))
            return;
        this._dialog = dialog;
        const hooks = this._dialogHooks = new Map();
        const original = dialog._confirm;
        const exit = this;
        // stock: ui/endSessionDialog.js EndSessionDialog
        this._patch(dialog, '_confirm', async function (...args) {
            // Stock callbacks may retain an override after the feature is disabled.
            if (exit._dialogHooks !== hooks)
                return original.apply(this, args);
            if (exit._confirmation && (exit._confirmation.phase !== 'button-fade' || dialog.state !== State.CLOSED))
                return;
            const confirmation = exit._confirmation ?? (exit._confirmation = {});
            confirmation.bootOptions ||= exit._replaying?.bootOptions;
            // Kept here: gnome-session can close the dialog while the exit plays.
            confirmation.update = exit.updateChoice || exit._replaying?.update;
            confirmation.firmware = args[0] === 'ConfirmedReboot' && (exit.firmware || !!exit._replaying?.firmware);
            Object.assign(confirmation, {phase: 'closing', args, confirmedAt: GLib.get_monotonic_time(), replayed: !!exit._replaying});
            exit._continuation = null;
            try {
                const force = this._andromedaBlocked === true;
                this._stopTimer();
                if (!await exit.play({force}) || exit._confirmation !== confirmation)
                    return;
                if (confirmation.bootOptions)
                    await exit._requestBootMenu(dialog, confirmation);
                else if (confirmation.firmware)
                    await exit._requestFirmware(dialog, confirmation);
                if (exit._confirmation !== confirmation)
                    return;
                confirmation.phase = 'stock';
                await original.apply(this, args);
                if (exit._confirmation === confirmation)
                    exit._handOff(dialog);
            } catch (error) {
                logError(error);
                if (exit._confirmation === confirmation)
                    exit.restore();
            } finally {
                if (exit._confirmation === confirmation)
                    exit._confirmation = null;
            }
        });
        const originalCancel = dialog.cancel;
        // stock: ui/endSessionDialog.js EndSessionDialog
        this._patch(dialog, 'cancel', function cancel(...args) {
            if (exit._dialogHooks !== hooks || dialog.cancel !== cancel)
                return originalCancel.apply(this, args);
            exit._openGeneration++;
            if (exit._firstStockConfirmation)
                return;
            exit._dismissButtonConfirmation(dialog);
            exit.disarmChoice();
            dialog._andromedaClearContinue?.();
            const result = originalCancel.apply(this, args);
            // Stock has sent Canceled and closed the dialog: a confirmed exit ends with it.
            // After hand-off a new OpenAsync can give the dialog another grab.
            if (dialog.cancel === cancel && exit.ending)
                exit.restore(false, {keepDialog: true});
            return result;
        });
        const originalUpdateButtons = Object.hasOwn(dialog, '_updateButtons') ? dialog._updateButtons : null;
        // stock: ui/endSessionDialog.js EndSessionDialog
        this._patch(dialog, '_updateButtons', function updateButtons(...args) {
            const current = exit._dialogHooks === hooks && dialog._updateButtons === updateButtons;
            if (current) {
                if (!dialog._hasModal)
                    dialog._savedKeyFocus = null;
                exit._restoreButtons?.();
            }
            const update = originalUpdateButtons ?? Object.getPrototypeOf(dialog)._updateButtons;
            const result = update.apply(this, args);
            if (current)
                exit._bindButtons(dialog);
            return result;
        });
        this._bindButtons(dialog);
        // gnome-session calls OpenAsync again if an inhibitor goes away before the confirm signal.
        const originalOpen = dialog.OpenAsync;
        const staleOpen = Symbol('stale end-session open');
        // stock: ui/endSessionDialog.js EndSessionDialog
        this._patch(dialog, 'OpenAsync', async function (parameters = [], invocation) {
            if (exit._dialogHooks !== hooks)
                return originalOpen.call(this, parameters, invocation);
            const generation = ++exit._openGeneration;
            // Stock waits for GNOME Software before open(). Only the request arriving
            // within the expiry window can claim the choice for that wait.
            const [type] = parameters;
            const choice = exit._activeChoice;
            if (choice) {
                // A repeated call for the same request takes the choice over.
                if (matchesExitType(choice.choice ?? 'firmware', type))
                    choice.generation = generation;
                else
                    exit.disarmChoice();
            }
            let running = true;
            const check = () => {
                // An inhibitor that loads after the call answers by itself whether it still counts.
                if (running && generation !== exit._openGeneration)
                    throw staleOpen;
            };
            // Stock resumes with property writes immediately after the GNOME Software reply.
            // Gate those writes while keeping stock's UI code and GObject method receivers.
            const receiver = new Proxy({}, {
                get(_target, name) {
                    check();
                    const value = dialog[name];
                    return typeof value === 'function' ? value.bind(dialog) : value;
                },
                set(_target, name, value) {
                    check();
                    return Reflect.set(dialog, name, value);
                },
            });
            try {
                const result = await originalOpen.call(receiver, parameters, invocation);
                if (choice?.generation === generation && choice.shown && result !== false)
                    delete choice.generation;
                return result;
            } catch (error) {
                if (error !== staleOpen)
                    throw error;
                return invocation.return_value(null);
            } finally {
                running = false;
                if (choice?.generation === generation && choice === exit._activeChoice)
                    exit.disarmChoice();
            }
        });
        for (const [name, pendingResult] of [['open', true], ['_startTimer', undefined]]) {
            // stock: ui/endSessionDialog.js EndSessionDialog
            this._patch(dialog, name, function (...args) {
                if (exit._dialogHooks === hooks) {
                    if (exit._confirmation)
                        return pendingResult;
                    // Stock open() skips the modal grab while a countdown fade is running.
                    if (name === 'open') {
                        exit._settleCountdownFade(dialog);
                        if (exit.updateChoice && dialog._type > 0) {
                            exit._update.shown = true;
                            dialog._checkBox.visible = dialog._checkBox.checked = false;
                            if (dialog._type === 3) {
                                dialog._type = 2;
                                dialog._updateButtons();
                            }
                        } else {
                            exit._update = null;
                        }
                        if (exit.firmware && dialog._type >= 2)
                            exit._firmware.shown = true;
                    } else if (dialog._timerId) {
                        dialog._stopTimer();
                    }
                }
                const result = Object.getPrototypeOf(dialog)[name].apply(this, args);
                if (name === 'open' && result === false && exit._dialogHooks === hooks)
                    exit.disarmChoice();
                return result;
            });
        }
        // stock: ui/endSessionDialog.js EndSessionDialog
        this._patch(dialog, 'Close', function (...args) {
            if (exit._dialogHooks === hooks) {
                exit._openGeneration++;
                dialog._stopTimer();
                exit._dismissButtonConfirmation(dialog);
                exit.disarmChoice();
            }
            const result = Object.getPrototypeOf(dialog).Close.apply(this, args);
            // gnome-session calls Close when a confirmed restart or shutdown fails. Stock has
            // closed the dialog: end the exit without Canceled, also in a second confirmation.
            if (exit._dialogHooks === hooks && exit.handedOff)
                exit.restore(false, {outcome: 'refused', keepDialog: true});
            return result;
        });
        // stock: ui/endSessionDialog.js EndSessionDialog
        this._patch(dialog, 'close', function (skipSignal, ...args) {
            if (exit._dialogHooks === hooks) {
                if (!skipSignal) {
                    exit._dismissButtonConfirmation(dialog);
                    exit._settleCountdownFade(dialog);
                } else if (!exit._confirmation && [State.OPENING, State.OPENED].includes(dialog.state)) {
                    exit._confirmation = {phase: 'button-fade'};
                    dialog._stopTimer();
                }
            }
            const result = Object.getPrototypeOf(dialog).close.call(this, skipSignal, ...args);
            if (skipSignal && exit._dialogHooks === hooks && exit.handedOff)
                exit._resume();
            return result;
        });
        dialog.connectObject('destroy', () => {
            this._openGeneration++;
            this._destroyedDialogs.add(dialog);
            if (this._bootOptionsId)
                dialog.disconnect(this._bootOptionsId);
            this._bootOptionsId = 0;
            this._unhookDialog(dialog);
            this._dialog = null;
            this.restore(false, {keepDialog: true});
        }, this);
        this._reconcile();
        this._resume();
    }

    replayConfirmation(dialog, continueUntil) {
        const continuation = this._continuation;
        if (this._dialog !== dialog || !continuation || continuation.continueUntil !== continueUntil ||
            dialog._andromedaBlocked || dialog._applications?.length ||
            ![ModalDialog.State.OPENED, ModalDialog.State.OPENING].includes(dialog.state) ||
            this.ending || this._confirmation || GLib.get_monotonic_time() >= continueUntil)
            return false;
        this._continuation = null;
        this._replaying = continuation;
        try {
            dialog._confirm(...continuation.args);
        } finally {
            this._replaying = null;
        }
        return true;
    }

    clearContinuation(dialog) {
        if (this._dialog === dialog)
            this._continuation = null;
    }

    release(owner) {
        this._owners.delete(owner);
        if (!this._owners.size && this._soundEnabled())
            this._teardown();
        this._syncHook();
    }

    // Feature release and disable() cancel the exit until stock owns the reply.
    // Once stock owns it, restore the screen and input while the exit continues.
    _teardown() {
        this.restore(false, {suspend: this.handedOff || this._firstStockConfirmation});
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
        if (this.handedOff && this._dialog) {
            // Confirmed again in a dialog GNOME opened after the hand-off. The countdown lets go
            // of its grab here, not when stock has finished, so the shield is back at once.
            this._dialog._fadeOutDialog();
            this._holdDialog();
            this._resume();
        }
        if (this._promise)
            return this._promise;
        // After a rebase a handed-off exit has no promise left to return.
        if (!this._dialog || this.handedOff)
            return Promise.resolve(true);
        this._promise = new Promise(resolve => { this._resolve = resolve; });
        this._state = 'closing';
        this.outcome = null;
        const promise = this._promise;
        // Snapshot listeners must freeze before _closeWindows sends its first delete.
        this.emit('session-exit', true);
        const confirmedAt = GLib.get_monotonic_time();
        const force = options.force === true;
        let termSent = false;
        let killSent = false;
        const animated = St.Settings.get().enable_animations;
        this._dialog._fadeOutDialog();
        this._holdDialog();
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
                // A dialog confirmation hands off once stock has sent it.
                if (!this._confirmation)
                    this._handOff();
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
                    if (!managed.has(window))
                        this._pendingWindows.delete(window);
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
                } else if (this._closeCancelled ||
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
                    this.restore(false, {keepDialog: !!reportBlocked, outcome: 'refused'});
                    if (reportBlocked) {
                        // "Restart anyway" starts a new confirmation, even after a Close dropped the request.
                        if (confirmation?.update)
                            this._update = {choice: confirmation.update, at: 0, shown: true};
                        if (confirmation?.firmware)
                            this._firmware = {at: 0, shown: true};
                        if (continueUntil)
                            this._continuation = {continueUntil, args: confirmation.args,
                                bootOptions: confirmation.bootOptions, update: confirmation.update, firmware: confirmation.firmware};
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
            actor.mapped && !Main.wm._destroying.has(actor)));
        const thumbnails = new Set();
        if (Main.overview.visible) {
            const controls = Main.overview._overview?.controls;
            if (controls?._thumbnailsBox?.mapped)
                thumbnails.add(controls._thumbnailsBox);
            for (const view of controls?._workspacesDisplay?._workspacesViews ?? []) {
                const workspaceView = view._workspacesView ?? view;
                for (const workspace of workspaceView._workspaces ?? [workspaceView._workspace]) {
                    for (const preview of workspace?._windows ?? [])
                        windows.add(preview);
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
        // Apps can take seconds to close. Keep anything the lock screen adds or refreshes
        // meanwhile out of sight. Stepping at the end leaves the card's blur intact until then.
        const lockBox = lockPartsBox();
        if (lockBox) {
            this._lockPage = shieldPage();
            this._lockGroup = this._lockPage.get_parent();
            this._lockGroup.connectObject('child-added', (_group, page) => {
                this._remember(page, 'opacity');
                page.opacity = 0;
            }, this);
            this._ease(lockBox, 'opacity', 0, 150, Clutter.AnimationMode.STEP_END);
        }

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
            if (_isOwnClient(window) || window.is_override_redirect() || window.get_transient_for() ||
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
        const lockBox = lockPartsBox();
        if (lockBox)
            return lockBox.get_children().filter(actor => actor.visible);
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
            this._cover.show(0, this._lockGroup);
            this._cover.fade(255, 250);
            return GLib.SOURCE_REMOVE;
        };
        if (animated)
            this._fadeId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 100, fade);
        else
            fade();
    }

    restore(shuttingDown = false, {keepDialog = false, outcome = 'canceled', suspend = false} = {}) {
        // Shutdown teardown re-enters through feature release() and disable().
        this._shuttingDown ||= shuttingDown;
        // The state changes first: stock's cancel below comes back through the cancel hook.
        const confirmation = this._confirmation;
        const ended = this.ending && !suspend;
        const cancel = ended && this._state === 'closing' && confirmation && confirmation.phase !== 'stock';
        if (!(suspend && this._firstStockConfirmation) &&
            !(confirmation?.phase === 'button-fade' && this._dialogHooks))
            this._confirmation = null;
        const resolve = this._resolve;
        this._resolve = this._promise = null;
        this._continuation = null;
        if (!suspend) {
            if (ended) {
                this.outcome = this._shuttingDown ? 'ended' : outcome;
                this._forgetBootMenu();
                this._forgetFirmware();
            }
            this._state = null;
        }
        this._releaseInput();
        for (const id of [this._waitId, this._fadeId, this._closeId]) {
            if (id)
                GLib.source_remove(id);
        }
        this._waitId = this._fadeId = this._closeId = 0;
        this._disconnectWindows();
        this._lockGroup?.disconnectObject(this);
        this._lockPage = this._lockGroup = null;
        // Shutdown keeps the pointer hidden over the final black frames.
        if (this._shuttingDown)
            this._cover?.preserve();
        else {
            this._cursorWanted = false;
            this._syncCursor();
            this._cover?.destroy();
            this._cover = null;
        }
        if (cancel && !this._shuttingDown && !keepDialog) {
            // The stock fade drops the grab but keeps its lightbox and input blocker.
            this._dialog.dialogLayout.remove_transition('opacity');
            if (!this._dialogHooks)
                this._openGeneration++;
            this._dialog.cancel();
        }
        resolve?.(false);
        const managed = new Set(global.display.list_all_windows());
        const lockBox = lockPartsBox();
        const lockPage = lockBox && this._actors.has(lockBox) ? shieldPage() : null;
        for (const [actor, saved] of this._actors) {
            const window = actor.meta_window ?? actor.metaWindow;
            if (window && !managed.has(window)) {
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
            // The lock screen may have changed pages since these values were saved.
            lockPage?._setTransitionProgress(lockPage._adjustment.value);
            if (ended) {
                this.emit('session-exit', false);
                this.emit('session-exit-motion', false);
            }
        }
    }
}

export const sessionExit = new SessionExit();

export function playSessionExit(options) {
    return sessionExit.play(options);
}
