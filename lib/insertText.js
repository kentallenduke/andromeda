import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {ignoreNextCopy} from '../features/clipboard.js';

const CLIPBOARD = St.ClipboardType.CLIPBOARD;
const TERMINAL = /ptyxis|gnome-terminal|kgx|console|kitty|alacritty|foot|wezterm|konsole|xterm|tilix|terminator|blackbox/iu;
let pasteOperation = Promise.resolve();

export const isTerminal = window => TERMINAL.test(window?.get_wm_class() ?? '');

async function delay(ms, cancellable) {
    if (cancellable.is_cancelled())
        return false;
    let cancelled;
    const active = await new Promise(resolve => {
        let id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            id = 0;
            resolve(true);
            return GLib.SOURCE_REMOVE;
        });
        cancelled = cancellable.connect(() => {
            if (id)
                GLib.source_remove(id);
            id = 0;
            resolve(false);
        });
    });
    // Disconnect after emission, including when cancellation removed the source.
    if (cancelled)
        cancellable.disconnect(cancelled);
    return active;
}

export function pressKey(keyboard, key, {control = false, shift = false} = {}) {
    const time = GLib.get_monotonic_time();
    if (control)
        keyboard.notify_keyval(time, Clutter.KEY_Control_L, Clutter.KeyState.PRESSED);
    if (shift)
        keyboard.notify_keyval(time, Clutter.KEY_Shift_L, Clutter.KeyState.PRESSED);
    keyboard.notify_keyval(time, key, Clutter.KeyState.PRESSED);
    keyboard.notify_keyval(time, key, Clutter.KeyState.RELEASED);
    if (shift)
        keyboard.notify_keyval(time, Clutter.KEY_Shift_L, Clutter.KeyState.RELEASED);
    if (control)
        keyboard.notify_keyval(time, Clutter.KEY_Control_L, Clutter.KeyState.RELEASED);
}

export async function insertText(text, {window, files = null, mime = null, bytes = null,
    cancellable = new Gio.Cancellable()} = {}) {
    if (!window || cancellable.is_cancelled())
        return false;
    const start = GLib.get_monotonic_time();
    while (global.display.focus_window !== window) {
        if (global.display.focus_window || GLib.get_monotonic_time() - start >= 300000 ||
            !await delay(16, cancellable))
            return false;
    }
    if (!files && !bytes && Main.inputMethod.currentFocus) {
        Main.inputMethod.commit(text);
        return true;
    }
    // Take the next snapshot only after the previous temporary clipboard is restored.
    const paste = pasteOperation.then(() => pasteText(text, {window, files, mime, bytes, cancellable}));
    pasteOperation = paste.catch(() => {});
    return paste;
}

async function pasteText(text, {window, files, mime, bytes, cancellable}) {
    if (cancellable.is_cancelled() || global.display.focus_window !== window)
        return false;
    const clipboard = St.Clipboard.get_default();
    const saved = await new Promise(resolve => clipboard.get_text(CLIPBOARD, (_clipboard, value) => resolve(value)));
    if (cancellable.is_cancelled() || global.display.focus_window !== window)
        return false;
    if (files) {
        mime = 'text/uri-list';
        bytes = new GLib.Bytes(new TextEncoder().encode(`${files.join('\r\n')}\r\n`));
    }
    if (bytes) {
        ignoreNextCopy(mime, bytes);
        clipboard.set_content(CLIPBOARD, mime, bytes);
    } else {
        ignoreNextCopy(text);
        clipboard.set_text(CLIPBOARD, text);
    }
    const keyboard = global.stage.context.get_backend().get_default_seat()
        .create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
    try {
        // Let the selection owner change reach the client before the key event.
        if (!await delay(16, cancellable) || global.display.focus_window !== window)
            return false;
        pressKey(keyboard, Clutter.KEY_v, {control: true, shift: isTerminal(window)});
        if (!bytes)
            await delay(500, cancellable);
        return true;
    } finally {
        if (!bytes) {
            const current = await new Promise(resolve => clipboard.get_text(CLIPBOARD, (_clipboard, value) => resolve(value)));
            if (current === text && saved !== null) {
                ignoreNextCopy(saved);
                clipboard.set_text(CLIPBOARD, saved);
            }
        }
    }
}
