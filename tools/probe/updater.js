import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {io} from '../../lib/appColors.js';
import {RUNNING_BUILD_INTERFACE, RUNNING_BUILD_PATH} from '../../lib/updateSession.js';
import {checkPillFillsBar} from './quickShare.js';

const target = 'b'.repeat(40);
const installed = 'a'.repeat(40);
const failedAt = '2026-11-29T10:40:00Z';

function screenshotBounds(...actors) {
    const boxes = actors.map(actor => actor.get_transformed_extents());
    const x = Math.min(...boxes.map(box => box.get_x()));
    const y = Math.min(...boxes.map(box => box.get_y()));
    const right = Math.max(...boxes.map(box => box.get_x() + box.get_width()));
    const bottom = Math.max(...boxes.map(box => box.get_y() + box.get_height()));
    return {get_transformed_position: () => [x, y], get_transformed_size: () => [right - x, bottom - y]};
}

export async function updateChip(ext, check, {paintFrame, poll, shot}) {
    const feature = ext.stateObj._features.get('updater');
    const settings = ext.stateObj._settings;
    const directory = GLib.getenv('ANDROMEDA_UPDATE_STATE_DIR');
    const safeFixture = directory && GLib.getenv('ANDROMEDA_UPDATE_TESTING') === '1' &&
        GLib.getenv('ANDROMEDA_UPDATE_FORCE_RECEIVE') === '1' && GLib.getenv('ANDROMEDA_UPDATE_WORKER') === '/usr/bin/true';
    check('updater: isolated worker and state monitor are ready', safeFixture && await poll(() => feature?._state, 5000));
    if (!safeFixture || !feature?._state)
        return;
    check('updater: requested Large Text factor is active',
        new Gio.Settings({schema_id: 'org.gnome.desktop.interface'}).get_double('text-scaling-factor') ===
        Number(GLib.getenv('PROBE_TEXT_SCALE') || 1));

    const name = `${directory}/state.json`;
    const temporary = Gio.File.new_for_path(`${name}.fixture`);
    const destination = Gio.File.new_for_path(name);
    const savedState = destination.query_exists(null) ? destination.load_contents(null)[1] : null;
    const savedLater = settings.get_string('update-later');
    const savedChannel = settings.get_string('update-channel');
    const put = (phase, percent = 0, extra = {}) => {
        const snapshot = {schema: 1, phase, percent, installed, target, channel: 'branch', branch: 'master',
            changes: ['Smooth wheel scrolling in the app drawer'], moreChanges: 6,
            ...extra};
        GLib.file_set_contents(temporary.get_path(), JSON.stringify(snapshot));
        temporary.move(destination, Gio.FileCopyFlags.OVERWRITE, null, null);
    };
    const {statusArea, _rightBox} = Main.panel;
    const chip = () => statusArea['andromeda-updater'];
    const ready = text => chip()?.mapped && chip().reactive && chip().has_allocation() && feature._chipLabel?.text === text;
    const shown = () => feature._cardOpen && feature._card.actor.mapped && feature._card.actor.opacity === 255;
    const closed = () => !feature._cardOpen && !feature._card?.actor.mapped;

    const seat = global.stage.context.get_backend().get_default_seat();
    const pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const keyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
    const previousPointer = global.get_pointer().slice(0, 2);
    const moveTo = (x, y) => pointer.notify_absolute_motion(GLib.get_monotonic_time(), Math.round(x), Math.round(y));
    const click = async (x, y) => {
        moveTo(x, y);
        await paintFrame();
        pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
        pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
    };
    const clickActor = async actor => {
        const rect = actor.get_transformed_extents();
        await click(rect.get_x() + rect.get_width() / 2, rect.get_y() + rect.get_height() / 2);
    };
    const escape = () => {
        keyboard.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_Escape, Clutter.KeyState.PRESSED);
        keyboard.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_Escape, Clutter.KeyState.RELEASED);
    };

    let child;
    let window;
    let arrivalId;
    try {
        settings.reset('update-later');
        // The fixture is a Dev offer; the chip hides offers from the channel that isn't chosen.
        settings.set_string('update-channel', 'branch');
        put('idle');
        check('updater: idle has no chip or card', await poll(() => feature._snapshot.phase === 'idle' && !chip() && closed()));

        const widths = [];
        const motion = St.Settings.get();
        const animate = motion.enable_animations && motion.reducedMotion !== St.ReducedMotion.REDUCE;
        arrivalId = global.stage.connect('after-paint', () => {
            const current = chip();
            if (current?.container.has_allocation())
                widths.push(current.container.allocation.get_width());
        });
        put('available');
        const arrived = await poll(() => ready('Update Andromeda'), 3000);
        global.stage.disconnect(arrivalId);
        arrivalId = 0;
        check('updater: available chip arrives', arrived);
        if (arrived)
            checkPillFillsBar(check, 'updater: pill fills the bar', chip(), settings);
        if (!arrived)
            return;
        const finalWidth = chip().container.allocation.get_width();
        check('updater: arriving chip grows and fades before accepting input', chip().opacity === 255 &&
            (!animate || widths.some(width => width < finalWidth)), widths);
        const slots = _rightBox.get_children();
        check('updater: chip sits immediately to the left of Quick Settings',
            slots.indexOf(chip().container) + 1 === slots.indexOf(statusArea.quickSettings.container) &&
            slots.includes(chip().container));

        const phases = [
            ['available', 0, 'Update Andromeda', 'Update available', "What's New|Later|Update",
                '7 changes: Smooth wheel scrolling in the app drawer, and 6 more.', 'available'],
            ['downloading', 4, 'Updating 4%', 'Updating Andromeda', 'Details|Cancel', 'Downloading'],
            ['building', 62, 'Updating 62%', 'Updating Andromeda', 'Details|Cancel',
                'Building · about 2 minutes left', 'updating', {buildDuration: 300}],
            ['installing', 95, 'Updating 95%', 'Installing', 'Details', ''],
            ['ready-to-install', 90, 'Install', 'Ready to install', 'Later|Install',
                'Enter your password to finish the update.'],
            ['installed', 100, 'Log out to finish', 'Update installed', 'Later|Log Out',
                'Log out and back in to start the new version. Save your work first.', 'installed'],
            ['failed', 62, 'Update failed', 'Update failed', 'Details|Try Again',
                "The build failed. Your installed version wasn't changed.", 'failed', {step: 'build', error: 'build-failed', failedAt}],
        ];

        let progressWidth;
        for (const [phase, percent, text, title, buttons, body, capture, extra] of phases) {
            put(phase, percent, extra);
            const isReady = await poll(() => ready(text), 2000);
            check(`updater: ${phase} chip label`, isReady);
            if (!isReady)
                continue;
            await paintFrame();
            check(`updater: ${phase} does not open the card on arrival`, closed());
            if (text.startsWith('Updating')) {
                const width = chip().container.allocation.get_width();
                progressWidth ??= width;
                check(`updater: ${phase} reserves the same width for Updating 100%`,
                    width === progressWidth && feature._chipWidthLabel.visible && feature._chipWidthLabel.text === 'Updating 100%');
            }
            const rect = chip().get_transformed_extents();
            moveTo(rect.get_x() + rect.get_width() / 2, rect.get_y() + rect.get_height() / 2);
            await paintFrame();
            check(`updater: ${phase} does not open the card on hover`, closed());
            await clickActor(chip());
            const open = await poll(shown, 2000);
            check(`updater: clicking the ${phase} chip opens the card`, open);
            if (!open)
                continue;
            const card = feature._card;
            await paintFrame();
            check(`updater: ${phase} card copy and actions`, card.title.text === title && card.body.text === body &&
                card.actions.get_children().map(button => button.label).join('|') === buttons &&
                Boolean(card.dismiss?.mapped) === (phase === 'failed') &&
                Boolean(card.content.progressBar?.mapped) === ['downloading', 'building'].includes(phase));
            if (capture)
                await shot(`updater-${capture}`, screenshotBounds(chip(), card.actor), 14);
            if (phase === 'installed') {
                await clickActor(card.actions.get_first_child());
                check('updater: Later closes the installed card and keeps the logout chip',
                    await poll(() => closed() && ready(text)));
            } else if (phase === 'failed') {
                await clickActor(card.dismiss);
                check('updater: dismiss closes the failed card and hides the chip', await poll(() => closed() && !chip()));
            } else {
                escape();
                check(`updater: Escape closes the ${phase} card`, await poll(closed));
            }
        }

        put('failed', 62, {step: 'build', error: 'build-failed', failedAt, checkError: 'github-auth'});
        check('updater: a GitHub sign-in check leaves the same failure dismissed',
            await poll(() => feature._snapshot.checkError === 'github-auth' && !chip()) && closed());
        put('failed', 62, {step: 'build', error: 'build-failed', failedAt: '2026-11-29T10:45:00Z'});
        check('updater: a new failed attempt restores the failure chip',
            await poll(() => ready('Update failed'), 3000) && closed());
        put('available');
        if (!await poll(() => ready('Update Andromeda')))
            throw new Error('Update chip missing before outside click and Later checks');
        await clickActor(chip());
        if (!await poll(shown))
            throw new Error('Update card missing before outside click');
        const monitor = Main.layoutManager.primaryMonitor;
        await click(monitor.x + monitor.width / 2, monitor.y + monitor.height / 2);
        check('updater: outside click closes the card', await poll(closed));

        await clickActor(chip());
        if (!await poll(shown))
            throw new Error('Update card missing before Later');
        await clickActor(feature._card.actions.get_children().find(button => button.label === 'Later'));
        check('updater: Later saves the target and hides the chip',
            await poll(() => !chip() && closed()) && settings.get_string('update-later') === target);

        put('available', 0, {target: 'c'.repeat(40)});
        if (!await poll(() => ready('Update Andromeda'), 3000))
            throw new Error('New target did not restore the Update chip');
        child = Gio.Subprocess.new(['gjs', '-m', `${ext.path}/tools/probe/taskbar-window.js`,
            'org.gnome.AndromedaUpdaterProbe'], Gio.SubprocessFlags.NONE);
        const pid = Number(child.get_identifier());
        const windowReady = await poll(() => {
            window = global.get_window_actors().find(actor => actor.mapped && actor.meta_window.get_pid() === pid)?.meta_window;
            return window;
        }, 5000);
        check('updater: fullscreen fixture window is mapped', windowReady);
        if (!windowReady)
            return;
        window.move_to_monitor(Main.layoutManager.primaryIndex);
        Main.activateWindow(window);
        await clickActor(chip());
        if (!await poll(shown))
            throw new Error('Update card missing before fullscreen');
        window.make_fullscreen();
        check('updater: fullscreen hides both the chip and open card',
            await poll(() => Main.layoutManager.primaryMonitor.inFullscreen && !chip() && closed(), 3000));
        window.unmake_fullscreen();
        check('updater: exiting fullscreen restores only the chip',
            await poll(() => !Main.layoutManager.primaryMonitor.inFullscreen && ready('Update Andromeda'), 3000) && closed());
    } finally {
        if (arrivalId)
            global.stage.disconnect(arrivalId);
        if (window?.is_fullscreen())
            window.unmake_fullscreen();
        child?.force_exit();
        if (savedState === null) {
            if (destination.query_exists(null))
                destination.delete(null);
        } else {
            GLib.file_set_contents(name, savedState);
        }
        settings.set_string('update-later', savedLater);
        settings.set_string('update-channel', savedChannel);
        moveTo(...previousPointer);
        await poll(() => !Main.layoutManager.primaryMonitor.inFullscreen);
    }
}


export async function updatePreferences(ext, check) {
    const reply = await io(Gio.DBus.session, 'call', 'call_finish', 'org.gnome.Shell', RUNNING_BUILD_PATH,
        RUNNING_BUILD_INTERFACE, 'GetRunningBuild', null, null, Gio.DBusCallFlags.NO_AUTO_START, 5000, null);
    const [running, version] = reply.deep_unpack();
    check('updater preferences: running version is available over the session bus',
        version === String(ext.metadata['version-name'] ?? ext.metadata.version));
    const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE});
    launcher.set_environ(GLib.get_environ());
    const display = global.context.get_wayland_compositor()?.get_wayland_display() ?? GLib.getenv('WAYLAND_DISPLAY');
    if (display)
        launcher.setenv('WAYLAND_DISPLAY', display, true);
    launcher.setenv('GDK_BACKEND', 'wayland', true);
    launcher.unsetenv('DISPLAY');
    const state = GLib.dir_make_tmp('andromeda-prefs-state-XXXXXX');
    for (const [name, value] of Object.entries({
        GSETTINGS_BACKEND: 'memory', GIT_ALLOW_PROTOCOL: 'file', GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'Probe', GIT_AUTHOR_EMAIL: 'probe@example.invalid',
        GIT_COMMITTER_NAME: 'Probe', GIT_COMMITTER_EMAIL: 'probe@example.invalid',
        PUBLISH_DEV_TESTING: '1',
        ANDROMEDA_UPDATE_STATE_DIR: state,
    }))
        launcher.setenv(name, value, true);
    const child = launcher.spawnv(['gjs', '-m', `${ext.path}/tools/probe/update-prefs.js`, ext.path, running]);
    const [, stdout, stderr] = await io(child, 'communicate_utf8_async', 'communicate_utf8_finish', null, null);
    check('updater preferences: About rows, FileMonitor, Dev access and publish review', child.get_successful() &&
        stdout.includes('Dev channel and publish review passed') && !/CRITICAL|JS ERROR/.test(stderr), stdout + stderr);
}
