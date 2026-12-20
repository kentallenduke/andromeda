import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {
    EmptyPasteProbeSelection,
    allocatedBounds,
    featureReady,
    paintFrame,
    poll,
    probeDesktop,
    probeScale,
    shellErrorsSince,
    shellLogOffset,
    stageViewWarningsSince,
    windowMotionDone,
} from '../common.js';

async function clipboardEmptyPaste(ext, check) {
    let feature = await featureReady(ext, 'clipboard');
    check('empty paste: clipboard feature enabled', !!feature);
    if (!feature)
        return;
    await probeDesktop(ext, check, 'empty paste');
    await feature._pinsLoaded;
    const logStart = shellLogOffset();
    const {insertText, pressKey} = await import(`file://${ext.path}/lib/insertText.js`);
    const {ignoreNextCopy} = await import(`file://${ext.path}/features/clipboard.js`);
    const selection = global.display.get_selection();
    const type = Meta.SelectionType.SELECTION_CLIPBOARD;
    const clipboard = St.Clipboard.get_default();
    const saved = await new Promise(resolve =>
        clipboard.get_text(St.ClipboardType.CLIPBOARD, (_clipboard, text) => resolve(text)));
    const recent = [...feature._items];
    const pins = [...feature._pins];
    const newestHash = feature._newestHash;
    const emptyOwner = new EmptyPasteProbeSelection();
    const clear = () => selection.set_owner(type, emptyOwner);
    const setText = text => {
        ignoreNextCopy(text);
        clipboard.set_text(St.ClipboardType.CLIPBOARD, text);
    };
    const keyboard = global.stage.context.get_backend().get_default_seat()
        .create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
    const paste = () => pressKey(keyboard, Clutter.KEY_v, {control: true});
    const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.STDOUT_PIPE});
    launcher.set_environ(global.create_app_launch_context(0, -1).get_environment());
    launcher.setenv('GDK_BACKEND', 'wayland', true);
    const display = global.context.get_wayland_compositor()?.get_wayland_display();
    if (display)
        launcher.setenv('WAYLAND_DISPLAY', display, true);
    const Feature = feature.constructor;
    let restoreScale, child, result, watchId = 0;
    const ready = async (name, predicate) => {
        const passed = !!await poll(predicate, 5000, 20);
        check(`empty paste: ${name}`, passed);
        return passed;
    };
    const startEntry = async () => {
        result = null;
        child = launcher.spawnv(['zenity', '--entry', '--title=Andromeda empty-paste probe',
            '--text=Press Ctrl+V']);
        child.communicate_utf8_async(null, null, (process, response) => {
            try {
                const [, stdout] = process.communicate_utf8_finish(response);
                result = {text: stdout, success: process.get_successful()};
            } catch (error) {
                result = {error: error.message};
            }
        });
        const windowForEntry = () => global.display.list_all_windows()
            .find(window => window.get_pid() === Number(child.get_identifier()));
        if (!await ready('zenity window mapped', () => {
            const window = windowForEntry();
            return window && windowMotionDone(window);
        }))
            return false;
        const window = windowForEntry();
        Main.activateWindow(window);
        return ready('Wayland entry focused with a fresh caret and Ctrl+V grabbed', () =>
            global.display.focus_window === window && feature._emptyPaste._freshCaret && feature._emptyPaste._action);
    };
    const acceptEntry = async (name, expected) => {
        pressKey(keyboard, Clutter.KEY_Return);
        await ready('zenity reported the entry text', () => result);
        if (result)
            child = null;
        check(`empty paste: ${name}`, result?.success && result.text === `${expected}\n`, result);
        return !!result;
    };

    try {
        const requested = Number(GLib.getenv('PROBE_SCALE') || 1);
        const uiScale = Number.isInteger(requested) ? requested : 1;
        if (requested !== 1)
            restoreScale = await probeScale(check, requested, false, uiScale > 1 ? 2 : null);
        await paintFrame();
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const monitorScale = global.display.get_monitor_scale(Main.layoutManager.primaryIndex);
        check('empty paste: requested display scale active', scale === uiScale &&
            Math.abs(monitorScale - requested) < 0.01, {requested, scale, monitorScale});

        clear();
        check('empty paste: selection has no MIME types', selection.get_mimetypes(type).length === 0);
        feature._items.length = 0;
        feature._pins.length = 0;
        feature._refresh();
        if (!await startEntry())
            return;
        const {actor: card, button: history} = feature._emptyPaste._nudge;
        const focus = Main.inputMethod._currentFocus;
        const caret = Main.inputMethod._cursorRect;
        paste();
        if (!await ready('Ctrl+V shows the nudge', () => card.mapped && card.opacity === 255 && card.has_allocation()))
            return;
        const bounds = allocatedBounds(card);
        check('empty paste: 360px card sits 8px below the caret',
            bounds.y === Math.round(caret.y + caret.height + 8 * scale) && bounds.width === 360 * scale,
            {caret, bounds, scale});
        check('empty paste: history button hidden and client retains text focus', !history.visible &&
            Main.inputMethod._currentFocus === focus && (!global.stage.key_focus || global.stage.key_focus === global.stage));
        if (!await acceptEntry('empty entry stayed empty', ''))
            return;

        if (!await startEntry())
            return;
        let grabAtCopy = null;
        watchId = selection.connect_after('owner-changed', (_selection, changedType) => {
            if (changedType === type && selection.get_mimetypes(type).length)
                grabAtCopy = feature._emptyPaste._action;
        });
        // A MIME payload exercises the virtual-key branch even with IM focus.
        const integratedText = 'insert-text-';
        const firstX = Main.inputMethod._cursorRect.x;
        const inserted = await insertText(integratedText, {
            window: global.display.focus_window, mime: 'text/plain;charset=utf-8',
            bytes: new GLib.Bytes(new TextEncoder().encode(integratedText)),
        });
        selection.disconnect(watchId);
        watchId = 0;
        check('empty paste: selection owner change synchronously released the grab', inserted && grabAtCopy === 0);
        await ready('insertText moved the GTK caret', () => Main.inputMethod._cursorRect.x > firstX);
        const secondX = Main.inputMethod._cursorRect.x;
        setText('normal-');
        paste();
        await ready('ordinary Ctrl+V moved the GTK caret', () => Main.inputMethod._cursorRect.x > secondX);
        check('empty paste: populated clipboard does not show the nudge', !card.visible && !feature._emptyPaste._action);

        clear();
        check('empty paste: armed immediately before disable', !!feature._emptyPaste._action);
        const inputFields = ['_currentFocus', '_purpose', '_cursorRect'];
        const inputValues = inputFields.map(field => Main.inputMethod[field]);
        feature.disable();
        const restoredProperties = inputFields.every((field, i) => {
            const descriptor = Object.getOwnPropertyDescriptor(Main.inputMethod, field);
            return descriptor && Object.hasOwn(descriptor, 'value') && descriptor.value === inputValues[i];
        });
        const action = global.display.grab_accelerator('<Control>v', Meta.KeyBindingFlags.NONE);
        if (action)
            global.display.ungrab_accelerator(action);

        setText('reenabled');
        feature = new Feature(ext.stateObj, ext.stateObj.getSettings());
        ext.stateObj._features.set('clipboard', feature);
        feature.enable();
        check('empty paste: disable restored plain input method properties with their current values', restoredProperties);
        check('empty paste: no leftover Ctrl+V accelerator after disable', action !== Meta.KeyBindingAction.NONE);
        await feature._pinsLoaded;
        const thirdX = Main.inputMethod._cursorRect.x;
        paste();
        await ready('Ctrl+V moved the GTK caret after re-enable', () => Main.inputMethod._cursorRect.x > thirdX);
        check('empty paste: re-enabled with a full clipboard leaves Ctrl+V alone',
            !feature._emptyPaste._action && !feature._emptyPaste._nudge.actor.visible);

        const window = global.display.focus_window;
        feature._remember(feature._text('reenabled'));
        feature._togglePopup();
        const popup = feature._popup;
        const clearButton = feature._scrollViews.get(popup).clear;
        const clearAvailable = popup.isOpen && clearButton.visible && clearButton.reactive;
        check('empty paste: clipboard popup has an enabled Clear recent items button', clearAvailable);
        if (clearAvailable) {
            clearButton.emit('clicked', Clutter.BUTTON_PRIMARY);
            check('empty paste: Clear recent items hides itself', !clearButton.visible);
        }
        popup.close({animate: false});
        if (!clearAvailable)
            return;
        check('empty paste: Clear recent items keeps a clipboard offer and clears Recent',
            selection.get_mimetypes(type).length > 0 && feature._items.length === 0);
        if (!await ready('Clear recent items re-arms Ctrl+V in the GTK entry', () =>
            global.display.focus_window === window && feature._emptyPaste._action))
            return;
        paste();
        await ready('Ctrl+V after clearing Recent shows the nudge', () =>
            feature._emptyPaste._nudge.actor.mapped && feature._emptyPaste._nudge.actor.opacity === 255);
        await acceptEntry('all three paste requests reached GTK', 'insert-text-normal-reenabled');
    } finally {
        if (watchId)
            selection.disconnect(watchId);
        child?.force_exit();
        if (saved === null)
            clear();
        else
            setText(saved);
        feature._items.splice(0, feature._items.length, ...recent);
        feature._pins.splice(0, feature._pins.length, ...pins);
        feature._newestHash = newestHash;
        feature._refresh();
        await restoreScale?.();
        await paintFrame();
        const errors = [...shellErrorsSince(logStart, /JS ERROR|CRITICAL/), ...stageViewWarningsSince(logStart)];
        check('empty paste: clean Shell log', errors.length === 0, errors);
    }
}

export {clipboardEmptyPaste};
