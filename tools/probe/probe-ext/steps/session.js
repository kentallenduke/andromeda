import Atk from 'gi://Atk';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as SystemActions from 'resource:///org/gnome/shell/misc/systemActions.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {State as ModalDialogState} from 'resource:///org/gnome/shell/ui/modalDialog.js';
import {
    disableFeatures,
    featureReady,
    gcPacingCounters,
    motionPreferenceSettled,
    poll,
    prepareTimedWindow,
    probeDesktop,
    wait,
    wallpaperGroups,
    windowMotionDone,
} from '../common.js';

async function sessionExit(ext, check) {
    // St.Settings.enable_animations is read-only; the probe's keyfile backend makes this safe.
    const interfaceSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const setAnimations = enabled => interfaceSettings.set_boolean('enable-animations', enabled);
    const motionSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.a11y.interface'});
    await motionPreferenceSettled(ext);
    const savedMotion = motionSettings.get_user_value('reduced-motion');
    const {sessionExit: exit, playSessionExit, logoutSoundWait, sessionExitHooks} = await import(`file://${ext.path}/lib/sessionExit.js`);
    const {isDisposed} = await import(`file://${ext.path}/lib/a11y.js`);
    const settings = ext.stateObj.getSettings();
    const keys = ['end-session-dialog-enabled', 'taskbar-always-show',
        'session-exit-sound', 'dialog-sounds-enabled'];
    const savedSettings = new Map(keys.map(key => [key, settings.get_user_value(key)]));
    const soundSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.sound'});
    const savedEventSounds = soundSettings.get_user_value('event-sounds');
    await featureReady(ext, 'alert-sounds');
    const dialog = Main.endSessionDialog;
    const fadeOpenDescriptor = Object.getOwnPropertyDescriptor(dialog, '_fadeOpen');
    const fadeOpen = dialog._fadeOpen;
    const saved = new Map(['_type', '_secondsLeft', '_totalSecondsToStayOpen',
        '_applications', '_sessions'].map(key => [key, dialog[key]]));
    const checkbox = {visible: dialog._checkBox.visible, checked: dialog._checkBox.checked};
    const emitDescriptor = Object.getOwnPropertyDescriptor(dialog._dbusImpl, 'emit_signal');
    const player = global.display.get_sound_player();
    const soundDescriptor = Object.getOwnPropertyDescriptor(player, 'play_from_theme');
    const fileSoundDescriptor = Object.getOwnPropertyDescriptor(player, 'play_from_file');
    const sounds = [];
    let restoreFeatures;
    let soundDeadlineId = 0, soundDeadline = null;
    const recordSound = (event, description, cancellable) => {
        sounds.push({event, description, cancellable, elapsed: (GLib.get_monotonic_time() - started) / 1000});
        if (event !== logoutSound)
            return;
        resetSoundDeadline();
        // Compare against an independent timer armed at the same sound event.
        // Main-loop work can delay both deadlines on any renderer.
        soundDeadlineId = GLib.timeout_add(GLib.PRIORITY_HIGH, soundWait, () => {
            soundDeadlineId = 0;
            soundDeadline = (GLib.get_monotonic_time() - started) / 1000;
            return GLib.SOURCE_REMOVE;
        });
    };
    player.play_from_theme = recordSound;
    player.play_from_file = (file, ...args) => recordSound(file.get_path(), ...args);
    const {logoutSoundFile} = await import(`file://${ext.path}/lib/sessionExitSound.js`);
    const logoutSound = logoutSoundFile()?.get_path() ?? 'service-logout';
    // Dialog alerts share the player, but must not count toward the exit's sound or wait.
    const exitSounds = () => sounds.filter(sound => [logoutSound, 'service-logout'].includes(sound.event));
    const soundWait = logoutSoundWait(true);
    const confirmationCeiling = soundWait + 1500;
    const frameMs = 1000 / (Main.layoutManager.primaryMonitor.refreshRate || 60);
    const resetSoundDeadline = () => {
        if (soundDeadlineId)
            GLib.source_remove(soundDeadlineId);
        soundDeadlineId = 0;
        soundDeadline = null;
    };
    const soundHandoffInTime = (signalAt, soundAt) =>
        signalAt - soundAt >= soundWait &&
        signalAt <= Math.max(soundAt + soundWait, soundDeadline ?? 0) + 2 * frameMs;
    const animations = St.Settings.get().enable_animations;
    const panelY = Main.panel.translation_y;
    // Refresh after session-mode changes; old wallpaper actors may have been destroyed.
    const backgrounds = () => wallpaperGroups().flatMap(group => [group, ...group.get_children()
        .filter(child => !['andromeda-wallpaper-cover', 'andromeda-desktop'].includes(child.name))]);
    const desktopLayer = () => Main.layoutManager._backgroundGroup.get_children()
        .find(actor => actor.name === 'andromeda-desktop');
    let opacities;
    const snapshot = () => { opacities = new Map(backgrounds().map(actor => [actor, actor.opacity])); };
    const unchanged = () => backgrounds().every(actor => actor.opacity === opacities.get(actor));
    const covers = () => [...exit._cover?._covers.values() ?? []];
    const covered = () => wallpaperGroups().every(group => {
        const cover = group === Main.layoutManager._backgroundGroup ? group.get_next_sibling() : group.get_last_child();
        if (cover?.name !== 'andromeda-wallpaper-cover' || cover.opacity !== 255 ||
            cover.reactive || cover.can_focus)
            return false;
        if (group !== Main.layoutManager._backgroundGroup)
            // Allocation rounds the cover to whole pixels; the group may be fractional.
            return cover.x === 0 && cover.y === 0 && Math.abs(cover.width - group.width) <= 1 &&
                Math.abs(cover.height - group.height) <= 1;
        return Main.layoutManager.monitors.every(monitor => cover.x <= monitor.x && cover.y <= monitor.y &&
            cover.x + cover.width >= monitor.x + monitor.width &&
            cover.y + cover.height >= monitor.y + monitor.height);
    });
    let signals = [];
    let started = 0;
    let exits = [];
    const fixtures = [];
    const browserRequests = [];
    const signalRequests = [];
    const savedHooks = {...sessionExitHooks};
    sessionExitHooks.launch = argv => {
        browserRequests.push(argv);
        signalRequests.push({argv, elapsed: (GLib.get_monotonic_time() - started) / 1000});
    };
    const windowSignals = [];
    const overrides = [];
    let stageCover = null;
    let coverParent = null;
    let coverAddedId = 0;
    let coverPaintId = 0;
    // session-exit now freezes snapshots before closing any client. These Rev 7
    // timing checks measure the later wallpaper/chrome phase instead.
    const exitSignalId = exit.connect('session-exit-motion', (_exit, ending) => {
        if (ending)
            exits.push((GLib.get_monotonic_time() - started) / 1000);
    });
    const measured = () => ({elapsed: (GLib.get_monotonic_time() - started) / 1000, signals, exits,
        panelY: Main.panel.translation_y, panelHeight: Main.panel.height,
        bars: ext.stateObj._features.get('taskbar')?._bars.map(bar =>
            ({visible: bar.visible, y: bar.translation_y, stash: bar._stashDistance})),
        backgrounds: backgrounds().map(a => a.opacity), covers: covers().map(cover =>
            ({opacity: cover.opacity, x: cover.x, y: cover.y, width: cover.width, height: cover.height})),
        sounds, exitSounds: exitSounds(), soundDeadline, ending: exit.ending, closeId: exit._closeId});
    const until = async (name, predicate, ceiling = 1500) =>
        check(`session-exit: ${name}`, await poll(predicate, ceiling), measured());
    const restored = () => Main.panel.translation_y === panelY && unchanged() && !exit._cover && !exit._cursorHidden;
    const prepare = async (type = 0, inhibitors = []) => {
        resetSoundDeadline();
        dialog._stopTimer();
        dialog.close();
        await until('dialog closed', () => !dialog.visible);
        dialog._type = type;
        dialog._secondsLeft = dialog._totalSecondsToStayOpen = 60;
        dialog._applications = inhibitors;
        dialog._sessions = [];
        dialog._applicationSection.list.destroy_all_children();
        for (const inhibitor of inhibitors)
            dialog._onInhibitorLoaded(inhibitor);
        dialog._checkBox.hide();
        dialog._checkBox.checked = false;
        dialog._updateButtons();
        check('session-exit: open dialog', dialog.open());
        dialog._sync();
        await until('dialog opened', () => dialog.dialogLayout.opacity === 255);
        const soundCount = sounds.length;
        const reopened = dialog.open();
        check('session-exit: repeated open stays silent',
            reopened && sounds.length === soundCount, {reopened, before: soundCount, sounds});
        // The feature toggles above restart the status bar: a secondary monitor's scrim joins the
        // background group one idle after the bar, and wallpaper sampling may fade a scrim later.
        // Snapshot only once the wallpaper actors are unchanged and still for 500 ms.
        await featureReady(ext);
        let signature = null;
        let since = 0;
        check('session-exit: wallpaper actors settled before the snapshot', await poll(() => {
            const actors = backgrounds();
            const now = actors.map(actor => `${actor}:${actor.opacity}`).join();
            const time = GLib.get_monotonic_time();
            if (now !== signature || ext.stateObj._features.get('status-bar')?._wallpaperId ||
                actors.some(actor => actor.get_transition?.('opacity'))) {
                signature = now;
                since = time;
                return false;
            }
            return time - since >= 500000;
        }, 4000));
        snapshot();
        await prepareTimedWindow();
        signals = [];
        exits = [];
        started = GLib.get_monotonic_time();
    };
    // This is the only confirmation sink: no signal ever reaches gnome-session.
    dialog._dbusImpl.emit_signal = signal => {
        const elapsed = (GLib.get_monotonic_time() - started) / 1000;
        if (signal.startsWith('Confirmed')) {
            // Spec 14 Rev 11 keeps precisely the exit shield through hand-off.
            const shield = exit._inputShield;
            const grab = global.stage.get_grab_actor();
            check('session-exit: hand-off retains only the input shield grab',
                Main.modalCount === 1 && grab === shield?.actor && !shield.grab.is_revoked() &&
                Main.actionMode === Shell.ActionMode.NONE,
                {modalCount: Main.modalCount, grab: grab?.toString(), actionMode: Main.actionMode});
            // Spec 14 Rev 12: the pointer went away when the chime started.
            check('session-exit: hand-off keeps the pointer hidden',
                exit._cursorHidden && !global.backend.get_cursor_tracker().get_pointer_visible());
        }
        signals.push({signal, elapsed, state: measuredState(),
        groups: wallpaperGroups().map(group => {
            const next = group === Main.layoutManager._backgroundGroup ? group.get_next_sibling() : group.get_last_child();
            return {group: `${group.constructor.name}:${group.name}`, size: [group.x, group.y, group.width, group.height],
                next: next?.name, cover: next ? [next.x, next.y, next.width, next.height, next.opacity] : null};
        })});
    };
    const measuredState = () => ({panel: Main.panel.translation_y === -Main.panel.height,
        bars: ext.stateObj._features.get('taskbar')?._bars.every(bar =>
            !bar.visible && bar.translation_y === bar._stashDistance) ?? true,
        covers: covered(), backgrounds: unchanged(), desktop: (desktopLayer()?.opacity ?? 0) === 0});
    try {
        soundSettings.set_boolean('event-sounds', true);
        // _fadeOpen runs once after each successful open, including a blocked-dialog reopen.
        // Observe the real alert hook without suppressing it or mixing it into exit counts.
        dialog._fadeOpen = function (...args) {
            const count = sounds.length;
            const result = fadeOpen.apply(this, args);
            const played = sounds.slice(count);
            check('session-exit: power questions stay silent', played.length === 0, {sounds: played});
            return result;
        };
        settings.set_boolean('dialog-sounds-enabled', false);
        settings.set_boolean('session-exit-sound', false);
        restoreFeatures = disableFeatures(ext, ['taskbar']);
        settings.set_boolean('end-session-dialog-enabled', false);
        const original = dialog._confirm;
        await restoreFeatures();
        restoreFeatures = null;
        await featureReady(ext, 'taskbar');
        settings.set_boolean('taskbar-always-show', true);
        settings.set_boolean('end-session-dialog-enabled', true);
        await featureReady(ext, 'end-session-dialog');
        const wrapper = dialog._confirm;
        // close() emits Closed through the stubbed signal sink, which compares to a snapshot.
        snapshot();
        await prepare();
        settings.set_boolean('dialog-sounds-enabled', true);
        await prepare();
        check('session-exit: default dialog has only the stock updates control',
            !dialog._andromedaBlocked &&
            dialog._messageDialogContent.get_children().filter(child => child instanceof St.Button)
                .every(child => child === dialog._checkBox));
        dialog.close();
        await until('default dialog closed', () => !dialog.visible);
        settings.set_boolean('session-exit-sound', true);
        setAnimations(true);
        await until('taskbar shown', () => ext.stateObj._features.get('taskbar')?._bars.every(bar =>
            bar.visible && bar.translation_y === 0));
        Main.sessionMode.pushMode('unlock-dialog');
        try {
            snapshot();
            const actions = SystemActions.getDefault();
            const items = ext.stateObj._features.get('quick-settings')._powerMenu._getMenuItems();
            for (const [label, id, method, type, args] of [
                ['Sign out', 'logout', 'LogoutAsync', 0, [0]],
                ['Restart', 'restart', 'RebootAsync', 2, []],
                ['Power off', 'power-off', 'ShutdownAsync', 1, [0]],
            ]) {
                const action = actions._actions.get(id);
                const available = action.available;
                const descriptor = Object.getOwnPropertyDescriptor(actions._session, method);
                let requested = null;
                try {
                    // Intercept the request before activation; never contact gnome-session.
                    actions._session[method] = async (...values) => { requested = values; };
                    action.available = false;
                    items.find(item => item.label.text === label).emit('activate', null);
                    check(`session-exit: locked ${id} requests confirmation without exiting`,
                        JSON.stringify(requested) === JSON.stringify(args) && !exit.ending && restored() && !exitSounds().length,
                        {...measured(), requested, expectedArgs: args, restored: restored()});
                    await prepare(type);
                    dialog.cancel();
                    await until(`locked ${id} dialog canceled`, () => !dialog.visible);
                    check(`session-exit: locked ${id} cancellation keeps shell visible`,
                        !exit.ending && restored() && !dialog._hasModal);
                } finally {
                    exit.restore();
                    if (descriptor)
                        Object.defineProperty(actions._session, method, descriptor);
                    else
                        delete actions._session[method];
                    action.available = available;
                }
            }
        } finally {
            Main.sessionMode.popMode('unlock-dialog');
            await featureReady(ext);
        }
        // Stub only the actual lock/suspend actions; the real menu callbacks must stay silent.
        const actions = SystemActions.getDefault();
        const items = ext.stateObj._features.get('quick-settings')._powerMenu._getMenuItems();
        for (const [label, method] of [['Lock', 'activateLockScreen'], ['Sleep', 'activateSuspend']]) {
            const descriptor = Object.getOwnPropertyDescriptor(actions, method);
            let called = false;
            try {
                actions[method] = () => { called = true; };
                items.find(item => item.label.text === label).emit('activate', null);
                check(`session-exit: ${label.toLowerCase()} has no sound or exit`,
                    called && !exitSounds().length && !exit.ending && !exit._cover, {...measured(), called});
            } finally {
                if (descriptor)
                    Object.defineProperty(actions, method, descriptor);
                else
                    delete actions[method];
            }
        }
        motionSettings.set_string('reduced-motion', 'no-preference');
        await until('desktop exit motion enabled', () => St.Settings.get().enable_animations &&
            St.Settings.get().reducedMotion !== St.ReducedMotion.REDUCE);
        await probeDesktop(ext, check, 'session-exit');
        const desktop = (await featureReady(ext, 'desktop'))._layer;
        await prepare();
        let coverAt = null;
        coverParent = Main.layoutManager._backgroundGroup.get_parent();
        coverAddedId = coverParent.connect('child-added', (_parent, child) => {
            if (child.name === 'andromeda-wallpaper-cover')
                coverAt ??= (GLib.get_monotonic_time() - started) / 1000;
        });
        let paintedCoverAt = null;
        // Sample every frame: a fixed wait can land after step two when the machine is busy.
        let fadedBeforeExit = null;
        coverPaintId = global.stage.connect('after-paint', () => {
            if (!fadedBeforeExit && !exit._cover && !exits.length && desktop.opacity > 0 && desktop.opacity < 255 &&
                desktop.scale_x < 1 && desktop.scale_y < 1)
                fadedBeforeExit = [desktop.opacity, desktop.scale_x, desktop.scale_y];
            const actors = covers();
            if (signals.length === 0 && actors.some(actor => actor.mapped) &&
                actors.every(actor => actor.opacity > 0) && unchanged())
                paintedCoverAt ??= (GLib.get_monotonic_time() - started) / 1000;
        });
        const confirmation = dialog._confirm('ConfirmedLogout');
        const promise = playSessionExit();
        check('session-exit: idempotent promise', promise === playSessionExit());
        await dialog._confirm('ConfirmedLogout');
        await until('desktop exit fade frame', () => fadedBeforeExit || exits.length, 1000);
        check('session-exit: desktop fades and shrinks before the cover appears', fadedBeforeExit !== null,
            {...measured(), desktop: fadedBeforeExit ?? [desktop.opacity, desktop.scale_x, desktop.scale_y]});
        await until('logout sound started', () => exitSounds().length > 0, 1000);
        const exitStart = exits[0] ?? 0;
        check('session-exit: logout sound once at step two', exitStart >= 150 && exitSounds().length === 1 &&
            exitSounds()[0].event === logoutSound && exitSounds()[0].description &&
            exitSounds()[0].cancellable === null && exitSounds()[0].elapsed - exitStart < 50, measured());
        await until('confirmation emitted', () => signals.length > 0, confirmationCeiling);
        await confirmation;
        global.stage.disconnect(coverPaintId);
        coverPaintId = 0;
        check('session-exit: black cover fading before confirmation', paintedCoverAt !== null,
            {...measured(), coverAt, paintedCoverAt});
        // Spec 14 keeps the fade delay from motion start. Observe the insertion
        // itself rather than dating the cover from a later sampling timeout.
        check('session-exit: cover waits for dialog fade', coverAt !== null && coverAt - exitStart >= 100,
            {coverAt, exitStart});
        coverParent.disconnect(coverAddedId);
        coverAddedId = 0;
        check('session-exit: sound wait and one signal', signals.length === 1 &&
            signals[0].signal === 'ConfirmedLogout' &&
            soundHandoffInTime(signals[0].elapsed, exitSounds()[0].elapsed), {...measured(), soundWait, frameMs, exitStart});
        check('session-exit: end states at emission', Object.values(signals[0].state).every(Boolean), measured());
        settings.set_boolean('end-session-dialog-enabled', false);
        check('session-exit: taskbar retains the shared hook', dialog._confirm === wrapper);
        restoreFeatures = disableFeatures(ext, ['taskbar']);
        check('session-exit: sound alone retains hook and restores actors', dialog._confirm === wrapper && restored(), measured());
        check('session-exit: restore returns the desktop to full opacity and scale',
            desktop.opacity === 255 && desktop.scale_x === 1 && desktop.scale_y === 1, measured());
        // The stubbed confirmation left the exit handed off, which has had its sound.
        exit.restore();
        await prepare(2);
        const soundOnlyConfirmation = dialog._confirm('ConfirmedReboot');
        await until('sound-only confirmation emitted', () => signals.length > 0, confirmationCeiling);
        await soundOnlyConfirmation;
        check('session-exit: sound works with both visual features off', exitSounds().length === 2 &&
            exitSounds()[1].event === logoutSound && !exit._cover && signals.length === 1, measured());
        const handoffElapsed = signals[0].elapsed - exitSounds()[1].elapsed;
        check('session-exit: stubbed logout sound finishes before hand-off',
            soundHandoffInTime(signals[0].elapsed, exitSounds()[1].elapsed),
            {...measured(), soundWait, handoffElapsed});
        exit.restore();
        settings.set_boolean('session-exit-sound', false);
        check('session-exit: disable restores hook and actors', dialog._confirm === original && restored(), measured());

        settings.set_boolean('end-session-dialog-enabled', true);
        await featureReady(ext, 'end-session-dialog');
        check('session-exit: dialog alone installs hook', dialog._confirm !== original);
        setAnimations(false);
        await prepare();
        const instant = dialog._confirm('ConfirmedLogout');
        check('session-exit: animations off applies end states immediately',
            Object.values(measuredState()).every(Boolean), measured());
        await until('animations off confirms within 100ms', () => signals.length === 1, 100);
        await instant;
        check('session-exit: animations off timing', signals[0].elapsed >= 50 && signals[0].elapsed < 100, measured());
        check('session-exit: sound setting off is silent', exitSounds().length === 2, measured());
        settings.set_boolean('end-session-dialog-enabled', false);
        check('session-exit: dialog-only disable restores actors', restored(), measured());
        exit.restore();

        settings.set_boolean('end-session-dialog-enabled', true);
        await featureReady(ext, 'end-session-dialog');
        settings.set_boolean('session-exit-sound', true);
        for (const [type, signal] of [[1, 'ConfirmedShutdown'], [2, 'ConfirmedReboot']]) {
            await prepare(type);
            const count = exitSounds().length;
            const confirmed = dialog._confirm(signal);
            await dialog._confirm(signal);
            check(`session-exit: type ${type} plays one logout sound`, exitSounds().length === count + 1 &&
                exitSounds().at(-1).event === logoutSound && signals.length === 0,
                {...measured(), expectedSounds: count + 1});
            await until(`type ${type} confirmation emitted`, () => signals.length > 0, confirmationCeiling);
            await confirmed;
            check(`session-exit: type ${type} confirms once`, signals.length === 1 && signals[0].signal === signal);
            exit.restore();
        }
        // Exit from the overview must cover its wallpapers below the window previews too.
        setAnimations(true);
        Main.overview.show();
        await until('overview opened', () => Main.overview.visible && !Main.overview.animationInProgress);
        await prepare();
        const overviewConfirmation = dialog._confirm('ConfirmedLogout');
        await until('overview confirmation emitted', () => signals.length > 0, confirmationCeiling);
        await overviewConfirmation;
        check('session-exit: overview wallpaper covers at emission',
            wallpaperGroups().length > 1 && signals[0].state.covers && signals[0].state.backgrounds,
            {...measured(), groups: signals[0].groups});
        exit.restore();
        Main.overview.hide();
        await until('overview closed', () => !Main.overview.visible);

        settings.set_boolean('session-exit-sound', false);
        await prepare();
        dialog._totalSecondsToStayOpen = 0;
        dialog._startTimer();
        await until('countdown starts exit', () => exit.ending, 2500);
        check('session-exit: countdown fade drops modal grab',
            !dialog._hasModal && !!dialog.dialogLayout.get_transition('opacity'));
        settings.set_boolean('end-session-dialog-enabled', false);
        check('session-exit: disable cancels pending confirmation',
            signals.map(s => s.signal).join(',') === 'Canceled,Closed' && !dialog._timerId &&
            !exit._waitId && !exit._fadeId && !exit._closeId && !exit._actors.size && !exit._cover && restored(), measured());
        check('session-exit: disable stops dialog fade', !dialog.dialogLayout.get_transition('opacity'));
        await wait(1100);
        check('session-exit: canceled dialog stays closed without blocking input',
            dialog.state === ModalDialogState.CLOSED && !dialog.visible && !dialog._hasModal &&
            signals.map(s => s.signal).join(',') === 'Canceled,Closed', measured());

        // Keep the fixture out of the earlier cases, whose timing assumes no windows.
        settings.set_boolean('end-session-dialog-enabled', true);
        await restoreFeatures();
        restoreFeatures = null;
        settings.set_boolean('session-exit-sound', true);
        await featureReady(ext);
        setAnimations(true);
        motionSettings.set_string('reduced-motion', 'no-preference');
        await until('window close animations enabled', () => St.Settings.get().enable_animations &&
            St.Settings.get().reducedMotion !== St.ReducedMotion.REDUCE);
        await probeDesktop(ext, check, 'session-exit');
        const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
        const display = global.context.get_wayland_compositor()?.get_wayland_display() ?? GLib.getenv('WAYLAND_DISPLAY');
        if (display)
            launcher.setenv('WAYLAND_DISPLAY', display, true);
        launcher.setenv('GDK_BACKEND', 'wayland', true);
        launcher.unsetenv('DISPLAY');
        const windowsFor = fixture => global.display.list_all_windows().filter(window =>
            window.get_pid() === fixture.pid);
        const openClient = async (mode, inhibitorApp = '') => {
            launcher.set_flags(Gio.SubprocessFlags.STDIN_PIPE);
            const process = launcher.spawnv(['gjs', '-m', `${ext.path}/tools/probe/session-exit-window.js`, mode, inhibitorApp]);
            const fixture = {process, pid: Number(process.get_identifier()), unmanaged: []};
            fixtures.push(fixture);
            await until(`${mode} client mapped`, () => windowsFor(fixture).length === (mode === 'browser' ? 2 : 1) &&
                windowsFor(fixture).every(window => window.get_compositor_private()?.mapped));
            await until(`${mode} map complete`, () => windowsFor(fixture).every(windowMotionDone));
            fixture.windows = windowsFor(fixture);
            for (const window of fixture.windows) {
                const id = window.connect('unmanaged', () => fixture.unmanaged.push(
                    (GLib.get_monotonic_time() - started) / 1000));
                windowSignals.push([window, id]);
            }
            return fixture;
        };
        const stopClient = async fixture => {
            fixture.process.get_stdin_pipe().close(null);
            await new Promise(resolve => fixture.process.wait_async(null, (process, result) => {
                process.wait_finish(result);
                resolve();
            }));
            await until('exit fixture removed', () => !windowsFor(fixture).length);
        };
        const confirmed = () => signals.filter(s => s.signal.startsWith('Confirmed'));
        const noWindowWait = () => !exit._closeId && !exit._windows.size && !exit._pendingWindows.size &&
            !exit._damagedWindows.size && !exit._damageActors.size;
        const actorState = actor => [actor.opacity, actor.scale_x, actor.scale_y,
            actor.pivot_point.x, actor.pivot_point.y];
        const rememberOverride = (object, key, value) => {
            overrides.push([object, key, Object.getOwnPropertyDescriptor(object, key)]);
            object[key] = value;
        };

        const blockingRows = () => [...ext.stateObj._features.get('end-session-dialog')
            ._dialogs.get(dialog).rows.values()];
        const blocked = () => dialog._andromedaBlocked && dialog.visible &&
            dialog.dialogLayout.opacity === 255 && dialog._hasModal && !dialog._timerId &&
            dialog._messageDialogContent.title === 'Apps are blocking sign out' &&
            dialog._messageDialogContent.description ===
                'Cancel to save your work in these apps, or sign out anyway. Unsaved work will be lost.' &&
            dialog.buttonLayout.get_children()[1].label === 'Sign out anyway';

        // One window really closes; the remaining client and its save prompt
        // return behind a blocked modal, with the session request still pending.
        const closing = await openClient('close');
        const prompting = await openClient('prompt');
        await prepare();
        let count = exitSounds().length;
        let windowConfirmation = dialog._confirm('ConfirmedLogout');
        await until('save prompt returns the blocked dialog', () => !exit.ending &&
            windowsFor(prompting).length === 2 && blocked());
        await windowConfirmation;
        await until('first client really unmanaged', () => closing.unmanaged.length === 1);
        await until('prompt and remaining client visible', () => windowsFor(prompting).every(window =>
            window.get_compositor_private()?.opacity === 255));
        const promptTitle = 'Session exit save changes';
        // Unmanaged/title signals defer blocker reconciliation to an idle.
        await until('blocking rows settle after unmanaged', () => {
            const rows = blockingRows();
            return rows.length === 1 && rows[0].item.description === promptTitle;
        });
        const rows = blockingRows();
        const managed = new Set(global.display.list_all_windows());
        check('session-exit: prompt blocks without canceling stock or confirming',
            restored() && blocked() && !signals.some(s => s.signal === 'Canceled') &&
            !confirmed().length && exitSounds().length === count && noWindowWait() && rows.length === 1 &&
            rows[0].item.description === promptTitle &&
            windowsFor(prompting).every(window => window.get_compositor_private().opacity === 255),
        {...measured(), restored: restored(), blocked: blocked(), noWindowWait: noWindowWait(), expectedSounds: count,
            rows: rows.map(row => ({description: row.item.description,
                windows: row.group.windows.map(window => ({title: window.get_title(), managed: managed.has(window)}))}))});
        rows.find(row => row.item.description === promptTitle)?.button.emit('clicked', 0);
        await until('blocking row activates the save prompt', () => !dialog.visible &&
            global.display.focus_window?.get_title() === promptTitle);
        check('session-exit: row activation cancels the request and focuses the prompt',
            signals.some(s => s.signal === 'Canceled') && !dialog._hasModal && !confirmed().length);
        await stopClient(closing);
        await stopClient(prompting);

        const inline = await openClient('inline');
        await prepare();
        // Time the blocked callback independently of the dialog's fade.
        let cancelledAt = null;
        let continueUntil = 0;
        const showBlocked = dialog._andromedaShowBlocked;
        rememberOverride(dialog, '_andromedaShowBlocked', function (...args) {
            cancelledAt = (GLib.get_monotonic_time() - started) / 1000;
            continueUntil = args[2]?.continueUntil ?? 0;
            return showBlocked.apply(this, args);
        });
        windowConfirmation = dialog._confirm('ConfirmedLogout');
        await until('inline prompt returns the blocked dialog', () => !exit.ending && blocked(),
            sessionExitHooks.promptMs + 500);
        await windowConfirmation;
        check('session-exit: inline prompt blocks at 500 ms with its window title',
            blocked() && windowsFor(inline).length === 1 && blockingRows().length === 1 &&
            blockingRows()[0].item.description === inline.windows[0].get_title() &&
            cancelledAt >= sessionExitHooks.promptMs && cancelledAt <= sessionExitHooks.promptMs + 250 &&
            !signals.some(s => s.signal === 'Canceled') && !confirmed().length, {...measured(), cancelledAt});
        dialog.cancel();
        await until('inline blocked dialog canceled', () => !dialog.visible);
        await stopClient(inline);

        const slow = await openClient('slow');
        await prepare();
        cancelledAt = null;
        let slowTimerStarted = !!dialog._timerId;
        const startTimer = dialog._startTimer;
        rememberOverride(dialog, '_startTimer', function (...args) {
            const result = startTimer.apply(this, args);
            slowTimerStarted ||= !!this._timerId;
            return result;
        });
        windowConfirmation = dialog._confirm('ConfirmedLogout');
        await until('redrawing client first shows the blocked dialog', () => !exit.ending && blocked(),
            sessionExitHooks.promptMs + 500);
        await windowConfirmation;
        await until('slow client removal automatically starts step 2', () => exits.length === 1);
        await until('slow client exit hands off the confirmation', () => confirmed().length === 1, confirmationCeiling);
        check('session-exit: slow client resumes once without a countdown or second click',
            cancelledAt >= sessionExitHooks.promptMs && slow.unmanaged.length === 1 &&
            slow.unmanaged[0] > cancelledAt && exits.length === 1 && exits[0] >= slow.unmanaged[0] &&
            confirmed().length === 1 && confirmed()[0].signal === 'ConfirmedLogout' && !slowTimerStarted &&
            !dialog._timerId && !signals.some(s => s.signal === 'Canceled'),
        {...measured(), cancelledAt, unmanaged: slow.unmanaged, slowTimerStarted});
        exit.restore();
        await stopClient(slow);

        // The static client might redraw on a focus change. It still exercises
        // manual cancellation during close motion and the cooperative cap.
        const refusing = await openClient('ignore');
        const actor = refusing.windows[0].get_compositor_private();
        const originalActor = actorState(actor);
        await prepare();
        count = exitSounds().length;
        windowConfirmation = dialog._confirm('ConfirmedLogout');
        await wait(60);
        check('session-exit: close motion precedes sound and bars', actor.opacity < 255 && actor.opacity > 0 &&
            actor.scale_x < 1 && actor.scale_x > 0.8 && exitSounds().length === count &&
            !exits.length && Main.panel.translation_y === panelY && !exit._cover, measured());
        exit.restore();
        await windowConfirmation;
        check('session-exit: cancel during close restores opacity scale and pivot',
            actorState(actor).every((value, i) => value === originalActor[i]) && restored() && noWindowWait());
        await prepare();
        cancelledAt = null;
        windowConfirmation = dialog._confirm('ConfirmedLogout');
        await until('refusing client reaches visual end', () => actor.opacity === 0, 350);
        check('session-exit: hidden refusing client still blocks step 2', exit.ending &&
            !exits.length && exitSounds().length === count && !exit._cover && Main.panel.translation_y === panelY,
            {...measured(), expectedSounds: count});
        await until('refusing client blocks by the cooperative cap', () => !exit.ending && blocked(),
            sessionExitHooks.blockedCapMs + 250);
        await windowConfirmation;
        const blockerPath = cancelledAt < sessionExitHooks.blockedCapMs ? 'damage' : 'cap';
        check(`session-exit: refusing client blocks with its window title (${blockerPath} path)`,
            blocked() && blockingRows().length === 1 &&
            blockingRows()[0].item.description === refusing.windows[0].get_title() &&
            !signals.some(s => s.signal === 'Canceled') && cancelledAt >= sessionExitHooks.promptMs &&
            cancelledAt <= sessionExitHooks.blockedCapMs + 2 * frameMs && noWindowWait() &&
            actorState(actor).every((value, i) => value === originalActor[i]) && restored() &&
            exitSounds().length === count && !confirmed().length, {...measured(), cancelledAt});
        dialog.cancel();
        await until('blocked dialog canceled before overview', () => !dialog.visible);
        Main.overview.show();
        await until('refusing client overview opened', () => Main.overview.visible && !Main.overview.animationInProgress);
        const controls = Main.overview._overview.controls;
        const views = controls._workspacesDisplay._workspacesViews;
        const previews = views.flatMap(view => {
            const workspaceView = view._workspacesView ?? view;
            return (workspaceView._workspaces ?? [workspaceView._workspace]).flatMap(workspace =>
                workspace?._windows ?? []);
        }).filter(preview => !isDisposed(preview) && refusing.windows.includes(preview.metaWindow));
        const thumbnails = [controls._thumbnailsBox, ...views.map(view => view._thumbnails)]
            .filter(actor => !isDisposed(actor));
        const previewStates = new Map([...previews, ...thumbnails].map(a => [a, actorState(a)]));
        await prepare();
        windowConfirmation = dialog._confirm('ConfirmedLogout');
        await wait(60);
        check('session-exit: overview preview fades while real close is pending',
            previews.some(preview => !isDisposed(preview) && preview.mapped && preview.opacity < 255) &&
            !exits.length && exitSounds().length === count && !!exit._closeId,
            {...measured(), expectedSounds: count, previews: previews.map(preview =>
                isDisposed(preview) ? {disposed: true} : {mapped: preview.mapped, opacity: preview.opacity})});
        exit.restore();
        await windowConfirmation;
        check('session-exit: overview cancel restores preview and thumbnail opacity scale and pivot',
            [...previewStates].every(([a, state]) => !isDisposed(a) &&
                actorState(a).every((value, i) => value === state[i])) &&
            restored() && noWindowWait() && !confirmed().length);
        Main.overview.hide();
        await until('refusing client overview closed', () => !Main.overview.visible && !Main.overview.animationInProgress);
        await stopClient(refusing);

        // An actual close is deliberately slower than the motion. Test the same
        // real-close gate behind overview previews and with animations disabled.
        for (const context of ['desktop', 'overview', 'animations-off']) {
            const fixture = await openClient('close');
            const instant = context === 'animations-off';
            setAnimations(!instant);
            await until(`${context} animation setting`, () => St.Settings.get().enable_animations === !instant);
            if (context === 'overview') {
                Main.overview.show();
                await until('fixture overview opened', () => Main.overview.visible && !Main.overview.animationInProgress);
            }
            const controls = Main.overview._overview.controls;
            const views = controls._workspacesDisplay._workspacesViews;
            const previews = context === 'overview' ? views.flatMap(view => {
                const workspaceView = view._workspacesView ?? view;
                return (workspaceView._workspaces ?? [workspaceView._workspace]).flatMap(workspace =>
                    workspace?._windows ?? []);
            }).filter(preview => !isDisposed(preview) && fixture.windows.includes(preview.metaWindow)) : [];
            const thumbnails = context === 'overview' ? [controls._thumbnailsBox,
                ...views.map(view => view._thumbnails)].filter(actor => !isDisposed(actor)) : [];
            const target = previews.find(preview => preview.mapped) ?? fixture.windows[0].get_compositor_private();
            await prepare();
            const desktopMotion = actorState(desktop);
            count = exitSounds().length;
            windowConfirmation = dialog._confirm('ConfirmedLogout');
            if (!instant)
                await wait(60);
            const opacity = isDisposed(target) ? null : target.opacity;
            if (instant)
                check('session-exit: animations off hides immediately but still waits for close',
                    opacity === 0 && !exits.length && exitSounds().length === count && !!exit._closeId,
                    {...measured(), expectedSounds: count, opacity});
            else {
                check(`session-exit: ${context} motion precedes sound`, opacity !== null && opacity < 255 &&
                    !fixture.unmanaged.length && !exits.length && exitSounds().length === count,
                    {...measured(), expectedSounds: count, opacity, unmanaged: fixture.unmanaged});
                await until(`${context} visuals finish while client remains`, () => !fixture.unmanaged.length &&
                    !isDisposed(target) && target.opacity === 0 &&
                    thumbnails.every(a => !isDisposed(a) && a.opacity === 0), 250);
            }
            await until(`${context} step 2 starts after unmanaged`, () => exits.length === 1, 1000);
            check(`session-exit: ${context} sound and bars wait for unmanaged and motion`,
                fixture.unmanaged.length === 1 && exitSounds().length === count + 1 &&
                exits[0] >= fixture.unmanaged[0] && (instant || exits[0] >= 150) &&
                exitSounds().at(-1).elapsed >= fixture.unmanaged[0] && !exit._closeId && !confirmed().length,
                {...measured(), unmanaged: fixture.unmanaged});
            if (context === 'desktop') {
                // Canceling step 2 restores chrome but cannot resurrect a client.
                exit.restore();
                await windowConfirmation;
                check('session-exit: cancel after real close restores chrome and keeps client closed',
                    restored() && noWindowWait() && !windowsFor(fixture).length && !confirmed().length);
            } else {
                await until(`${context} confirmation emitted`, () => confirmed().length === 1, confirmationCeiling);
                await windowConfirmation;
                const handoff = confirmed()[0];
                const expectedWait = logoutSoundWait(!instant);
                check(`session-exit: ${context} handoff waits soundWait after step 2`,
                    handoff.elapsed - exits[0] >= expectedWait &&
                    // GLib deadlines are lower bounds; allow the same dispatch budget with animations off.
                    handoff.elapsed - exits[0] <= expectedWait + 150 &&
                    Object.values(handoff.state).every(Boolean),
                    {...measured(), expectedWait, handoffElapsed: handoff.elapsed - exits[0], frameMs, state: handoff.state});
                if (context === 'animations-off') {
                    const wallpaperCover = exit._cover;
                    const wallpaperActors = covers();
                    const cleanup = ext.stateObj._sessionCleanup;
                    stageCover = cleanup.coverShutdown();
                    exit.restore(true);
                    check('session-exit: shutdown cover survives above uiGroup and preserves wallpaper cover',
                        stageCover?.name === 'andromeda-exit-cover' && stageCover.opacity === 255 &&
                        stageCover.get_parent() === global.stage && global.stage.get_last_child() === stageCover &&
                        stageCover.width === global.stage.width && stageCover.height === global.stage.height &&
                        !stageCover.reactive && !stageCover.can_focus &&
                        stageCover.get_accessible().ref_state_set().contains_state(Atk.StateType.HORIZONTAL) &&
                        exit._cover === wallpaperCover && wallpaperActors.every(cover => cover.get_parent()) &&
                        Main.panel.translation_y === -Main.panel.height && noWindowWait());
                    // Only the probe resumes after this shutdown simulation.
                    exit._shuttingDown = false;
                    Main.panel.translation_y = panelY;
                    [desktop.opacity, desktop.scale_x, desktop.scale_y] = desktopMotion;
                    desktop.set_pivot_point(desktopMotion[3], desktopMotion[4]);
                    stageCover.destroy();
                    stageCover = cleanup._shutdownCover = null;
                }
                exit.restore();
            }
            await stopClient(fixture);
            Main.overview.hide();
            await until('fixture overview closed', () => !Main.overview.visible && !Main.overview.animationInProgress);
        }

        setAnimations(true);
        await until('browser animations enabled', () => St.Settings.get().enable_animations);
        const browser = await openClient('browser');
        let deletes = 0;
        for (const window of browser.windows) {
            rememberOverride(window, 'get_wm_class', () => 'brave-probe-webapp');
            rememberOverride(window, 'delete', () => deletes++);
        }
        await prepare();
        const requestsBefore = browserRequests.length;
        windowConfirmation = dialog._confirm('ConfirmedLogout');
        check('session-exit: browser receives one argv SIGTERM per pid and no deletes',
            browserRequests.length === requestsBefore + 1 && deletes === 0 &&
            JSON.stringify(browserRequests.at(-1)) === JSON.stringify(['kill', '-TERM', '--', `${browser.pid}`]) &&
            exit._pendingWindows.size === 2);
        exit.restore();
        await windowConfirmation;
        await stopClient(browser);
        check('session-exit: canceled exit does not add a shutdown cover',
            !ext.stateObj._sessionCleanup.coverShutdown());

        // Rev 9: every launcher call remains stubbed. The refusing client's own
        // stdin protocol closes it only after both escalation requests are seen.
        const forced = await openClient('prompt');
        const ownClient = await openClient('ignore');
        const shellClient = await openClient('ignore');
        const shellPid = new Gio.Credentials().get_unix_pid();
        rememberOverride(ownClient.windows[0], 'get_gtk_application_id',
            () => 'org.gnome.Andromeda.Probe');
        rememberOverride(ownClient.windows[0], 'get_wm_class', () => 'brave-probe-webapp');
        rememberOverride(shellClient.windows[0], 'get_pid', () => shellPid);
        rememberOverride(shellClient.windows[0], 'get_wm_class', () => 'brave-probe-webapp');
        await prepare();
        check('session-exit: force escalation deadlines are 1.5/3/4 seconds',
            sessionExitHooks.forceTermMs === 1500 && sessionExitHooks.forceKillMs === 3000 &&
            sessionExitHooks.closeTimeoutMs === 4000);
        windowConfirmation = dialog._confirm('ConfirmedLogout');
        await until('prompt enters blocked state before forcing', () => blocked() && !exit.ending);
        await windowConfirmation;
        check('session-exit: protected clients never appear in blocker rows', blockingRows().length === 1);
        await prepareTimedWindow();
        signals = [];
        exits = [];
        started = GLib.get_monotonic_time();
        count = exitSounds().length;
        const forceRequestsBefore = signalRequests.length;
        const forceRequests = (fixture, signal) => signalRequests.slice(forceRequestsBefore).filter(request =>
            request.argv[1] === signal && request.argv[3] === `${fixture.pid}`);
        windowConfirmation = dialog._confirm('ConfirmedLogout');
        await until('force prompt joins tracked windows', () => windowsFor(forced).length === 2 &&
            windowsFor(forced).every(window => exit._pendingWindows.has(window)));
        check('session-exit: force prompt keeps exit pending without cancellation',
            exit.ending && !exit._closeCancelled && !exits.length && !confirmed().length &&
            exitSounds().length === count && Main.panel.translation_y === panelY && !exit._cover,
            {...measured(), expectedSounds: count});
        await until('force TERM requested', () => forceRequests(forced, '-TERM').length > 0,
            sessionExitHooks.forceTermMs + 2 * frameMs);
        await until('force KILL requested', () => forceRequests(forced, '-KILL').length > 0,
            sessionExitHooks.forceKillMs - sessionExitHooks.forceTermMs + 2 * frameMs);
        for (const [signal, deadline] of [['-TERM', sessionExitHooks.forceTermMs],
            ['-KILL', sessionExitHooks.forceKillMs]]) {
            const requests = forceRequests(forced, signal);
            check(`session-exit: force ${signal} once per pid at deadline`, requests.length === 1 &&
                JSON.stringify(requests[0].argv) === JSON.stringify(['kill', signal, '--', `${forced.pid}`]) &&
                requests[0].elapsed >= deadline && requests[0].elapsed <= deadline + 2 * frameMs,
            {requests, deadline, frameMs});
        }
        check('session-exit: force never signals shell or Andromeda clients',
            !browserRequests.some(argv => argv[3] === `${shellPid}` || argv[3] === `${ownClient.pid}`));
        await stopClient(forced);
        await stopClient(shellClient);
        await until('force step 2 starts after client removal', () => exits.length === 1);
        check('session-exit: force proceeds by four seconds after prompt',
            exit.ending && exits[0] >= forced.unmanaged[0] &&
            exits[0] <= sessionExitHooks.closeTimeoutMs + 2 * frameMs && exitSounds().length === count + 1 &&
            noWindowWait(), measured());
        await until('force confirmation emitted', () => confirmed().length === 1, confirmationCeiling);
        await windowConfirmation;
        exit.restore();
        await stopClient(ownClient);

        const inhibitorApp = Shell.AppSystem.get_default().get_installed()[0];
        const forceClosing = await openClient('close', inhibitorApp.get_id());
        const inhibitorXML = '<node><interface name="org.gnome.SessionManager.Inhibitor">' +
            '<method name="GetAppId"><arg type="s" direction="out"/></method>' +
            '<method name="GetReason"><arg type="s" direction="out"/></method>' +
            '<method name="GetFlags"><arg type="u" direction="out"/></method></interface></node>';
        const Inhibitor = Gio.DBusProxy.makeProxyWrapper(inhibitorXML);
        const inhibitor = await new Promise((resolve, reject) => {
            new Inhibitor(Gio.DBus.session, `org.gnome.AndromedaSessionExit.Inhibitor${forceClosing.pid}`,
                '/org/gnome/AndromedaSessionExit/Inhibitor', (proxy, error) => error ? reject(error) : resolve(proxy));
        });
        await prepare(0, [inhibitor]);
        dialog._startTimer();
        check('session-exit: private-bus inhibitor opens directly blocked with its reason',
            blocked() && blockingRows().length === 1 && blockingRows()[0].item.title === inhibitorApp.get_name() &&
            blockingRows()[0].item.description === 'Probe unsaved document');
        count = exitSounds().length;
        const closeRequestsBefore = browserRequests.length;
        windowConfirmation = dialog._confirm('ConfirmedLogout');
        await until('force cooperative client starts step 2 after unmanaged', () => exits.length === 1);
        check('session-exit: force cooperative client retains Rev 7 close timing',
            forceClosing.unmanaged.length === 1 && exits[0] >= forceClosing.unmanaged[0] &&
            exits[0] >= 150 && exits[0] <= forceClosing.unmanaged[0] + 2 * frameMs &&
            exitSounds().length === count + 1 && exitSounds().at(-1).elapsed >= forceClosing.unmanaged[0] &&
            noWindowWait(), measured());
        await until('force cooperative confirmation emitted', () => confirmed().length === 1, confirmationCeiling);
        await windowConfirmation;
        const forceHandoff = confirmed()[0].elapsed - exits[0];
        check('session-exit: force cooperative handoff retains sound wait without escalation',
            soundHandoffInTime(confirmed()[0].elapsed, exitSounds().at(-1).elapsed) &&
            !browserRequests.slice(closeRequestsBefore).some(argv => argv[3] === `${forceClosing.pid}`),
        {...measured(), forceHandoff});
        exit.restore();
        await stopClient(forceClosing);

        const quitting = await openClient('ignore');
        await prepare();
        continueUntil = 0;
        windowConfirmation = dialog._confirm('ConfirmedLogout');
        await until('self-closing fixture blocks', () => blocked() && !exit.ending,
            sessionExitHooks.blockedCapMs + 250);
        await windowConfirmation;
        await until('self-closing fixture outlasts the continuation', () => continueUntil &&
            GLib.get_monotonic_time() > continueUntil, sessionExitHooks.closeTimeoutMs);
        await stopClient(quitting);
        await until('last blocking app restores the default countdown', () => !dialog._andromedaBlocked &&
            !blockingRows().length && !!dialog._timerId);
        check('session-exit: empty blocker list restarts default countdown from full time',
            dialog._messageDialogContent.title === 'Sign out?' &&
            dialog._messageDialogContent.description.includes('60 seconds') &&
            dialog._secondsLeft > 59 && !confirmed().length);

        const forceRefusing = await openClient('ignore');
        await prepare();
        windowConfirmation = dialog._confirm('ConfirmedLogout');
        await until('ignoring client first blocks', () => blocked() && !exit.ending,
            sessionExitHooks.blockedCapMs + 250);
        await windowConfirmation;
        await prepareTimedWindow();
        signals = [];
        exits = [];
        started = GLib.get_monotonic_time();
        windowConfirmation = dialog._confirm('ConfirmedLogout');
        // The four-second wall-clock deadline is checked by a GLib source. Its
        // dispatch can miss frames under load, even when it uses the right deadline.
        const forceCapCeiling = sessionExitHooks.closeTimeoutMs + 500;
        await until('force cap starts step 2 despite remaining client', () => exits.length === 1, forceCapCeiling);
        check('session-exit: force cap proceeds at four seconds without restoring',
            exit.ending && !forceRefusing.unmanaged.length &&
            forceRefusing.windows[0].get_compositor_private().opacity === 0 &&
            exits[0] >= sessionExitHooks.closeTimeoutMs &&
            exits[0] <= forceCapCeiling && noWindowWait(), measured());
        await stopClient(forceRefusing);
        await until('force cap confirmation emitted', () => confirmed().length === 1, confirmationCeiling);
        await windowConfirmation;
        exit.restore();
    } finally {
        await restoreFeatures?.().catch(error => check('features come back after the step', false, [String(error)]));
        resetSoundDeadline();
        if (coverPaintId)
            global.stage.disconnect(coverPaintId);
        if (coverAddedId)
            coverParent.disconnect(coverAddedId);
        exit.disconnect(exitSignalId);
        exit.restore();
        dialog._stopTimer();
        dialog.close();
        await poll(() => !dialog.visible);
        Main.overview.hide();
        await poll(() => !Main.overview.visible && !Main.overview.animationInProgress);
        exit._shuttingDown = false;
        exit.restore();
        Main.panel.translation_y = panelY;
        stageCover?.destroy();
        if (ext.stateObj._sessionCleanup)
            ext.stateObj._sessionCleanup._shutdownCover = null;
        for (const [object, key, descriptor] of overrides.reverse()) {
            if (descriptor)
                Object.defineProperty(object, key, descriptor);
            else
                delete object[key];
        }
        for (const [window, id] of windowSignals)
            window.disconnect(id);
        for (const fixture of fixtures) {
            const pipe = fixture.process.get_stdin_pipe();
            if (!pipe.is_closed())
                pipe.close(null);
            await new Promise(resolve => fixture.process.wait_async(null, (process, result) => {
                process.wait_finish(result);
                resolve();
            }));
        }
        if (fadeOpenDescriptor)
            Object.defineProperty(dialog, '_fadeOpen', fadeOpenDescriptor);
        else
            delete dialog._fadeOpen;
        if (savedEventSounds === null)
            soundSettings.reset('event-sounds');
        else
            soundSettings.set_value('event-sounds', savedEventSounds);
        Object.assign(sessionExitHooks, savedHooks);
        if (emitDescriptor)
            Object.defineProperty(dialog._dbusImpl, 'emit_signal', emitDescriptor);
        else
            delete dialog._dbusImpl.emit_signal;
        if (soundDescriptor)
            Object.defineProperty(player, 'play_from_theme', soundDescriptor);
        else
            delete player.play_from_theme;
        if (fileSoundDescriptor)
            Object.defineProperty(player, 'play_from_file', fileSoundDescriptor);
        else
            delete player.play_from_file;
        for (const [key, value] of saved)
            dialog[key] = value;
        dialog._checkBox.visible = checkbox.visible;
        dialog._checkBox.checked = checkbox.checked;
        setAnimations(animations);
        await motionPreferenceSettled(ext);
        if (savedMotion === null)
            motionSettings.reset('reduced-motion');
        else
            motionSettings.set_value('reduced-motion', savedMotion);
        for (const [key, value] of savedSettings) {
            if (value === null)
                settings.reset(key);
            else
                settings.set_value(key, value);
        }
        await featureReady(ext);
    }
}

// Spec 14 Rev 16: power off from the real lock screen, with the confirmation signal stubbed.
async function sessionExitLocked(ext, check) {
    const {sessionExit: exit} = await import(`file://${ext.path}/lib/sessionExit.js`);
    const settings = ext.stateObj.getSettings();
    const sound = settings.get_user_value('session-exit-sound');
    const shield = Main.screenShield;
    const endDialog = Main.endSessionDialog;
    const impl = endDialog._dbusImpl;
    const descriptor = Object.getOwnPropertyDescriptor(impl, 'emit_signal');
    const saved = new Map(['_type', '_secondsLeft', '_totalSecondsToStayOpen',
        '_applications', '_sessions'].map(key => [key, endDialog[key]]));
    const checkboxVisible = endDialog._checkBox.visible;
    const state = actor => [actor.opacity, actor.scale_x, actor.scale_y, actor.pivot_point.x, actor.pivot_point.y];
    try {
        settings.set_boolean('session-exit-sound', false);
        shield.lock(false);
        if (!await poll(() => shield.locked && !!shield._dialog && Main.sessionMode.currentMode === 'unlock-dialog', 6000))
            throw new Error('session-exit-locked: the session did not lock');
        await featureReady(ext, 'end-session-dialog');
        shield._longLightbox.lightOff();
        shield._shortLightbox.lightOff();
        let clockOpacities;
        for (const page of ['clock', 'prompt']) {
            const name = text => `session-exit-locked: ${page}: ${text}`;
            const lockPage = shield._dialog;
            const lockGroup = lockPage.get_parent();
            if (page === 'prompt')
                lockPage._showPrompt();
            else
                lockPage._showClock();
            check(name('page settled'), await poll(() => lockPage._adjustment.value === (page === 'prompt' ? 1 : 0) &&
                !lockPage._adjustment.get_transition('value'), 4000), {value: lockPage._adjustment.value});
            endDialog._type = 1;
            endDialog._secondsLeft = endDialog._totalSecondsToStayOpen = 60;
            endDialog._applications = endDialog._sessions = [];
            endDialog._updateButtons();
            endDialog._checkBox.hide();
            if (page === 'clock')
                await wait(Number(GLib.getenv('PROBE_EXIT_SETTLE') || 0));
            check(name('power off dialog opens'), endDialog.open());
            endDialog._sync();
            check(name('dialog ready'), await poll(() => endDialog.dialogLayout.opacity === 255));
            await prepareTimedWindow();
            const parts = lockPage._stack.get_parent().get_children().filter(actor => actor.visible);
            const shown = parts.filter(actor => actor.opacity > 0);
            const layers = lockPage.get_children().filter(actor => actor !== lockPage._stack.get_parent());
            const before = new Map([...parts, ...layers, lockPage._stack.get_parent()].map(actor => [actor, state(actor)]));
            const unchanged = actor => state(actor).every((value, i) => value === before.get(actor)[i]);
            const next = lockPage.get_next_sibling();
            let confirmed = false;
            impl.emit_signal = signal => {
                if (signal !== 'ConfirmedShutdown')
                    return;
                confirmed = true;
                const cover = exit._cover?._covers.get(lockGroup);
                check(name('hand-off has faded parts and an opaque cover above the lock screen'),
                    parts.every(actor => actor.opacity === 0) && lockPage._stack.get_parent().opacity === 0 &&
                    layers.every(unchanged) && cover?.name === 'andromeda-wallpaper-cover' &&
                    cover.get_next_sibling() === Main.layoutManager.modalDialogGroup && cover.mapped &&
                    // Without a sound the deadline is 500 ms from the start, so slow frames can leave the last few percent of the fade.
                    cover.opacity >= 240 &&
                    cover.width === global.stage.width && cover.height === global.stage.height,
                    {parts: parts.map(state), cover: cover && [cover.name, cover.mapped, cover.opacity, cover.width, cover.height]});
            };
            const started = GLib.get_monotonic_time();
            const painted = [], stages = [], presented = [];
            const collected = gcPacingCounters(ext);
            const at = () => Math.round((GLib.get_monotonic_time() - started) / 100) / 10;
            const paintId = global.stage.connect('after-paint', () => painted.push([at(), shown[0]?.opacity, !!exit._cover]));
            const updateId = global.stage.connect('before-update', () => stages.push(at()));
            const presentedId = global.stage.connect('presented', () => presented.push(at()));
            const confirmation = endDialog._confirm('ConfirmedShutdown');
            const callMs = Math.round((GLib.get_monotonic_time() - started) / 1000);
            const fading = () => shown.every(actor => actor.opacity > 0 && actor.opacity < before.get(actor)[0]);
            const beats = [];
            await poll(() => {
                beats.push(at());
                return fading();
            }, 400, 5);
            const stalls = beats.slice(1).map((time, i) => [beats[i], Math.round(time - beats[i])]).filter(([, gap]) => gap > 20);
            const faded = shown.length > 0 && fading() &&
                lockPage._stack.get_parent().opacity === 255 && layers.every(unchanged) && !exit._cover;
            global.stage.disconnect(paintId);
            global.stage.disconnect(updateId);
            global.stage.disconnect(presentedId);
            check(name('parts fade first and the wallpaper stays'), faded, {parts: shown.map(state), cover: !!exit._cover,
                before: shown.map(actor => before.get(actor)[0]), callMs, painted: painted.slice(0, 30), stages: stages.slice(0, 5), presented: presented.slice(0, 5), stalls,
                gc: [collected, gcPacingCounters(ext)]}, true);
            const half = await poll(() => {
                const opacity = exit._cover?._covers.get(lockGroup)?.opacity ?? 0;
                return opacity > 0 && opacity < 255;
            }, 1500, 5);
            check(name('the wallpaper fades to black instead of cutting'), half);
            await confirmation;
            check(name('confirms after the wallpaper fade'), confirmed);
            if (page === 'clock')
                clockOpacities = new Map(parts.map(actor => [actor, before.get(actor)[0]]));
            else
                lockPage._adjustment.value = 0; // Authentication can go back to the clock during the exit.
            exit.restore();
            endDialog.close();
            await poll(() => !endDialog.visible);
            check(name('restore brings the lock screen back on its current page'), lockPage.get_next_sibling() === next &&
                !exit._cover && (page === 'clock' ? [...before.keys()].every(unchanged)
                : [...clockOpacities].every(([actor, opacity]) => actor.opacity === opacity)),
            {opacities: [...clockOpacities].map(([actor, opacity]) => [actor.toString(), actor.opacity, opacity])});
        }
    } finally {
        exit.restore();
        endDialog.close();
        await poll(() => !endDialog.visible);
        endDialog._checkBox.visible = checkboxVisible;
        for (const [key, value] of saved)
            endDialog[key] = value;
        if (descriptor)
            Object.defineProperty(impl, 'emit_signal', descriptor);
        else
            delete impl.emit_signal;
        if (shield.locked) {
            shield.deactivate(false);
            await poll(() => !shield.locked && !shield._dialog && Main.sessionMode.currentMode === 'user', 6000);
        }
        if (sound === null)
            settings.reset('session-exit-sound');
        else
            settings.set_value('session-exit-sound', sound);
        await featureReady(ext);
    }
}

export {sessionExit, sessionExitLocked};
