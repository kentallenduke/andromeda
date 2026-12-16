import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

// PROBE_MODE=shots PROBE_STEPS=dictationHold,dictationEscape,dictationTap,dictationNoIm
// Repeat with MONITOR=2560x1600 PROBE_SCALE=1|1.6666667|2 and PROBE_TEXT_SCALE=1|1.5.
export async function dictationProbe(ext, check, kind, {featureReady, log, motionPreferenceSettled, out, paintFrame,
    poll, prepareTimedWindow, probeDesktop, probeScale, shot, wait}) {
    const settings = ext.stateObj._settings;
    const iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const saved = {enabled: settings.get_value('rambler-enabled'), shortcut: settings.get_value('rambler-shortcut'),
        readyNotified: settings.get_value('rambler-ready-notified'),
        dropInEnabled: settings.get_value('quick-insert-enabled'),
        scheme: iface.get_value('color-scheme'), window: global.display.focus_window};
    const scale = Number(GLib.getenv('PROBE_SCALE') || 1);
    const textScale = Number(GLib.getenv('PROBE_TEXT_SCALE') || 1);
    const mode = GLib.getenv('PROBE_MODE');
    const noIm = kind === 'no-im';
    const fromDropIn = kind.startsWith('drop-in');
    const transcript = GLib.getenv('ANDROMEDA_RAMBLER_FAKE');
    const keyboard = global.stage.context.get_backend().get_default_seat()
        .create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
    const pressed = new Set();
    const press = key => {
        const time = GLib.get_monotonic_time();
        keyboard.notify_keyval(time, key, Clutter.KeyState.PRESSED);
        pressed.add(key);
        return time;
    };
    const release = key => {
        if (!pressed.delete(key))
            return null;
        const time = GLib.get_monotonic_time();
        keyboard.notify_keyval(time, key, Clutter.KeyState.RELEASED);
        return time;
    };
    const until = async (name, predicate, ms = 4000) => {
        const ok = await poll(predicate, ms, 5);
        check(`dictation ${kind}: ${name}`, ok);
        if (!ok)
            throw new Error(`Dictation prerequisite failed: ${name}`);
    };
    const report = `${out}/dictation-${kind}-entry.json`;
    const entry = () => {
        try {
            const [, bytes] = GLib.file_get_contents(report);
            return JSON.parse(new TextDecoder().decode(bytes));
        } catch {
            return {};
        }
    };
    let feature, dropIn, mixer, process, restoreScale, restoreClipboard, restorePointer, committedAt, commits = 0;
    const input = Main.inputMethod;
    const ownCommit = Object.getOwnPropertyDescriptor(input, 'commit');
    const commit = input.commit;
    try {
        check('dictation: runner provides a nonempty fake response', !!transcript);
        await probeDesktop(ext, check, 'dictation');
        if (scale !== 1)
            restoreScale = await probeScale(check, scale, false, Number.isInteger(scale) ? 2 : null);
        check('dictation: requested display and text scale active',
            (scale === 1 || Math.abs(restoreScale?.scale - scale) < 0.01) &&
            Math.abs(iface.get_double('text-scaling-factor') - textScale) < 0.01);

        settings.set_boolean('rambler-ready-notified', true);
        settings.set_strv('rambler-shortcut', ['<Super>d']);
        settings.set_boolean('rambler-enabled', true);
        feature = await featureReady(ext, 'rambler');
        // The headless session has no real audio server. Keep the privacy check and use a
        // default unmuted source fixture so this remains independent of the host microphone.
        mixer = feature._mixer;
        feature._mixer = {get_default_source: () => ({is_muted: false})};
        await until('fake helper ready', () => feature._modelStatus[0] === 'ready');

        const wayland = global.context.get_wayland_compositor()?.get_wayland_display() ?? GLib.getenv('WAYLAND_DISPLAY');
        const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
        launcher.setenv('WAYLAND_DISPLAY', wayland, true);
        launcher.setenv('GDK_BACKEND', 'wayland', true);
        launcher.setenv('GTK_IM_MODULE', noIm ? 'gtk-im-context-simple' : 'wayland', true);
        launcher.unsetenv('DISPLAY');
        try {
            process = launcher.spawnv(['gjs', '-m', `${ext.path}/tools/probe/dictation-entry.js`, report]);
        } finally {
            launcher.close();
        }
        const pid = Number(process.get_identifier());
        const windowFor = () => global.display.list_all_windows().find(window => window.get_pid() === pid);
        await until('GTK4 entry mapped', () => windowFor()?.get_compositor_private()?.mapped);
        const window = windowFor();
        window.activate(global.get_current_time());
        const focused = () => {
            const {active, focused} = entry();
            return global.display.focus_window === window && active && focused && Main.modalCount === 0 &&
                (noIm ? input.currentFocus === null : !!input.currentFocus);
        };
        await until(noIm ? 'GTK4 entry is focused without IM focus' : 'GTK4 entry has real IM focus', focused);
        input.commit = function (text) {
            committedAt = GLib.get_monotonic_time();
            commits++;
            return commit.call(this, text);
        };

        const pill = feature._pill;
        const listening = () => pill.visible && pill.mapped && pill.has_style_pseudo_class('live') &&
            feature._unredirect && global.stage.get_grab_actor() === pill && Main.actionMode === Shell.ActionMode.NONE;
        const modalPopped = () => !feature._grab && Main.modalCount === 0 && Main.actionMode === Shell.ActionMode.NORMAL;
        const start = async () => {
            const started = GLib.get_monotonic_time();
            press(Clutter.KEY_Super_L);
            press(Clutter.KEY_d);
            await until('listening owns the modal and is live', listening);
            return started;
        };
        const finishChord = () => {
            const releasedAt = release(Clutter.KEY_d);
            release(Clutter.KEY_Super_L);
            return releasedAt;
        };
        if (kind === 'hold') {
            for (const scheme of ['light', 'dark']) {
                iface.set_string('color-scheme', `prefer-${scheme}`);
                await ext.stateObj._features.get('dynamic-color')?.whenIdle();
                await motionPreferenceSettled(ext);
                await prepareTimedWindow();
                await until('GTK4 entry settled before hold', focused);
                const count = commits;
                const started = await start();
                await until('listening pill finished its entrance', () => pill.opacity === 255 &&
                    pill.scale_x === 1 && pill.has_allocation());
                const monitor = Main.layoutManager.monitors[window.get_monitor()];
                const isCentered = ({x1, x2}) => Math.abs(monitor.x + monitor.width / 2 - (x1 + x2) / 2) <= 1;
                // The pill can recenter a frame after its text settles at fractional scale.
                await poll(() => isCentered(pill.allocation), 1000);
                const allocation = pill.allocation;
                const {x1, y1, x2, y2} = allocation;
                const uiScale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
                const [, titleHeight] = pill.titleLabel.get_preferred_height(-1);
                const [, subtitleHeight] = pill.subtitleLabel.get_preferred_height(-1);
                check('dictation hold: centered, unclipped and named',
                    isCentered(allocation) &&
                    y2 <= monitor.y + monitor.height - 48 * uiScale + 1 &&
                    y2 - y1 >= Math.max(48 * uiScale, titleHeight + subtitleHeight) &&
                    pill.bars.length === 12 && pill.accessible_name === 'Listening. Let go to type · Esc cancels',
                    {monitor: [monitor.x, monitor.y, monitor.width, monitor.height], pill: [x1, y1, x2, y2],
                        titleHeight, subtitleHeight, bars: pill.bars.length, name: pill.accessible_name});
                // Finish screenshot work before the timed release.
                if (mode === 'shots')
                    await shot(`dictation-listening-${scheme}-s${scale}-text${textScale}`, pill, 12 * uiScale);
                const remaining = Math.ceil(600 - (GLib.get_monotonic_time() - started) / 1000);
                if (remaining > 0)
                    await wait(remaining);
                const releasedAt = finishChord();
                await until('Writing returns the modal and pointer to the app', () =>
                    pill.titleLabel.text === 'Writing…' && !pill.reactive && !feature._grab &&
                    Main.modalCount === 0 && pill.get_parent() === Main.uiGroup);
                let matchedAt;
                await until('the entry receives the expected text', () => {
                    const report = entry();
                    matchedAt = report.matchedAt;
                    return report.matches && matchedAt >= releasedAt;
                });
                const elapsed = (matchedAt - releasedAt) / 1000;
                log(`dictation hold: release→text ${Math.round(elapsed)} ms`);
                check('dictation hold: release→text ≤ 500 ms', elapsed <= 500, {
                    scheme, elapsed, releaseToCommitMs: (committedAt - releasedAt) / 1000,
                    commitToTextMs: (matchedAt - committedAt) / 1000,
                });
                await until('one IM commit and the pill fades', () =>
                    commits === count + 1 && !pill.visible && !feature._unredirect);
                if (scheme === 'light') {
                    press(Clutter.KEY_Control_L);
                    press(Clutter.KEY_a);
                    release(Clutter.KEY_a);
                    release(Clutter.KEY_Control_L);
                    press(Clutter.KEY_BackSpace);
                    release(Clutter.KEY_BackSpace);
                    await until('GTK4 entry cleared before second hold', () => entry().empty);
                }
            }
        } else if (fromDropIn) {
            settings.set_boolean('quick-insert-enabled', true);
            dropIn = await featureReady(ext, 'quick-insert');
            await until('GTK4 entry has IM focus before opening Drop-in', focused);
            dropIn.open();
            const dictateRow = () => dropIn._navigation?.flat().find(row => row.accessible_name === 'Dictate, Hold Super+D');
            await until('Drop-in has the Dictate row', () => dictateRow()?.mapped && Main.modalCount === 1);
            dictateRow().grab_key_focus();
            await until('Dictate is selected', () => dropIn._selected === dictateRow());
            press(Clutter.KEY_Return);
            release(Clutter.KEY_Return);
            await until('Drop-in closed and listening owns the modal', () =>
                !dropIn._root && !dropIn._grab && Main.modalCount === 1 && listening());
            check(`dictation ${kind}: saved the GTK4 IM context and shows the toggle subtitle`,
                feature._session._context?.window === window && feature._session._context?.hadImFocus &&
                pill.accessible_name === 'Listening. Enter to type · Esc cancels');
            await wait(400);

            let finishedAt;
            if (kind === 'drop-in') {
                finishedAt = press(Clutter.KEY_Return);
                release(Clutter.KEY_Return);
            } else {
                const pointer = global.stage.context.get_backend().get_default_seat()
                    .create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
                const savedPointer = global.get_pointer().slice(0, 2);
                const move = (x, y) => pointer.notify_absolute_motion(GLib.get_monotonic_time(), Math.round(x), Math.round(y));
                restorePointer = () => move(...savedPointer);
                await until('listening pill finished its entrance', () => pill.opacity === 255 &&
                    pill.scale_x === 1 && pill.has_allocation());
                const {origin, size} = pill.get_transformed_extents();
                const monitor = Main.layoutManager.monitors[window.get_monitor()];
                const [x, y] = kind === 'drop-in-click'
                    ? [origin.x + size.width / 2, origin.y + size.height / 2]
                    : [monitor.x + monitor.width / 2, monitor.y + monitor.height / 2];
                move(x, y);
                await paintFrame();
                move(x, y);
                await paintFrame();
                finishedAt = GLib.get_monotonic_time();
                pointer.notify_button(finishedAt, Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
                pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
            }

            if (kind === 'drop-in-outside') {
                await until('outside click hides the pill and pops the modal', () =>
                    !pill.visible && !feature._unredirect && modalPopped());
                await wait(400);
                check('dictation drop-in-outside: no text change', entry().empty && entry().changes === 0 && commits === 0);
            } else {
                let matchedAt;
                await until('the entry receives the expected text with the modal popped', () => {
                    const report = entry();
                    matchedAt = report.matchedAt;
                    return report.matches && matchedAt >= finishedAt && modalPopped();
                });
                const elapsed = (matchedAt - finishedAt) / 1000;
                log(`dictation ${kind}: finish→text ${Math.round(elapsed)} ms`);
                check(`dictation ${kind}: finish→text ≤ 500 ms`, elapsed <= 500);
                await until('one IM commit and the pill fades', () =>
                    commits === 1 && !pill.visible && !feature._unredirect);
            }
        } else if (noIm) {
            const history = await featureReady(ext, 'clipboard');
            await history._pinsLoaded;
            const {clipboardHistoryEnabled, getClipboardEntries, ignoreNextCopy} =
                await import(`file://${ext.path}/features/clipboard.js`);
            check('dictation no-im: clipboard history is enabled', clipboardHistoryEnabled());
            const clipboard = St.Clipboard.get_default();
            const type = St.ClipboardType.CLIPBOARD;
            const clipboardText = () => new Promise(resolve => clipboard.get_text(type, (_clipboard, text) => resolve(text)));
            const savedText = await clipboardText();
            const savedHistory = JSON.stringify(getClipboardEntries());
            restoreClipboard = () => {
                ignoreNextCopy(savedText ?? '');
                clipboard.set_text(type, savedText ?? '');
            };
            check('dictation no-im: currentFocus is null before press', input.currentFocus === null);
            const started = await start();
            check('dictation no-im: press recorded no IM focus', feature._session._context?.hadImFocus === false);
            await wait(Math.max(0, Math.ceil(600 - (GLib.get_monotonic_time() - started) / 1000)));
            finishChord();
            await until('pill shows the manual paste hint', () => pill.visible &&
                pill.titleLabel.text === 'Copied. Press Ctrl+V to paste.');
            check('dictation no-im: clipboard holds the transcript', await clipboardText() === transcript);
            await until('copy hint expires', () => !pill.visible && !feature._unredirect);
            check('dictation no-im: entry text stays unchanged', entry().empty && entry().changes === 0 && commits === 0);
            check('dictation no-im: clipboard history stays unchanged', JSON.stringify(getClipboardEntries()) === savedHistory);
        } else if (kind === 'escape') {
            await start();
            await wait(320);
            press(Clutter.KEY_Escape);
            release(Clutter.KEY_Escape);
            await until('Escape hides immediately and releases modal and unredirect', () =>
                !pill.visible && !feature._grab && !feature._unredirect && Main.modalCount === 0);
            finishChord();
            await wait(400);
            check('dictation escape: no text change', entry().empty && entry().changes === 0 && commits === 0);
        } else {
            press(Clutter.KEY_Super_L);
            press(Clutter.KEY_d);
            await wait(75);
            finishChord();
            await until('tap shows the real accelerator hint with focus restored', () =>
                pill.visible && pill.titleLabel.text === 'Hold Super+D and speak' && !feature._grab && Main.modalCount === 0);
            if (mode === 'shots') {
                await paintFrame();
                await until('tap animation settled', () => pill.opacity === 255);
                await shot(`dictation-tap-s${scale}-text${textScale}`, pill, 12);
            }
            await until('tap hint expires', () => !pill.visible && !feature._unredirect);
            check('dictation tap: no text change', entry().empty && entry().changes === 0 && commits === 0);
        }
    } finally {
        for (const key of pressed)
            release(key);
        feature?._session?.cancel();
        dropIn?.close(false);
        if (feature)
            feature._mixer = mixer;
        if (ownCommit)
            Object.defineProperty(input, 'commit', ownCommit);
        else
            delete input.commit;
        restoreClipboard?.();
        restorePointer?.();
        process?.force_exit();
        settings.set_value('rambler-enabled', saved.enabled);
        settings.set_value('rambler-shortcut', saved.shortcut);
        settings.set_value('rambler-ready-notified', saved.readyNotified);
        settings.set_value('quick-insert-enabled', saved.dropInEnabled);
        iface.set_value('color-scheme', saved.scheme);
        saved.window?.activate(global.get_current_time());
        await restoreScale?.();
        await motionPreferenceSettled(ext);
    }
}
