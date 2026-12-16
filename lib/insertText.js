import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {copyPrivateText, ignoreNextCopy, setPrivateClipboardOwner} from '../features/clipboard.js';
import {IM_FOCUS_TIMEOUT, INPUT_TIMEOUT, waitForInputFocus} from './ramblerSession.js';

const CLIPBOARD = St.ClipboardType.CLIPBOARD;
const TERMINAL = /ptyxis|gnome-terminal|kgx|console|kitty|alacritty|foot|wezterm|konsole|xterm|tilix|terminator|blackbox/iu;
const M = Clutter.ModifierType;
const INPUT_MODIFIERS = M.SUPER_MASK | M.MOD4_MASK | M.MOD1_MASK | M.CONTROL_MASK | M.SHIFT_MASK;
const now = () => GLib.get_monotonic_time() / 1000;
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

const isInputSafe = window => global.display.focus_window === window && Main.modalCount === 0 &&
    !(global.get_pointer()[2] & INPUT_MODIFIERS);
// Shell keeps reporting its own closed entry until a client enables text input, and GTK's ibus module never does.
export const hasImFocus = () => {
    const focus = Main.inputMethod.currentFocus;
    const key = global.stage.key_focus;
    return !!focus && (focus.constructor.$gtype?.name !== 'ClutterTextInputFocus' || (!!key && key !== global.stage));
};

async function deliverSafely(window, cancellable, deadline, imDeadline, deliver) {
    let pollDeadline = deadline;
    while (!cancellable.is_cancelled()) {
        const time = now();
        if (time >= pollDeadline)
            break;
        const focused = hasImFocus();
        if (focused && isInputSafe(window))
            return deliver();
        pollDeadline = focused ? deadline : imDeadline;
        const remaining = pollDeadline - time;
        if (remaining <= 0 || !await delay(Math.min(16, Math.ceil(remaining)), cancellable))
            break;
    }
    return false;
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
    cancellable = new Gio.Cancellable(), waitForImFocus = false, pasteFallback = true,
    waitForSafeInput = false, preserveClipboard = false, inputDeadline, onInserted, canDeliver = () => true} = {}) {
    if (!window || cancellable.is_cancelled())
        return false;
    const start = GLib.get_monotonic_time();
    if (waitForSafeInput)
        inputDeadline ??= start / 1000 + INPUT_TIMEOUT;
    while (!waitForSafeInput && global.display.focus_window !== window) {
        if (global.display.focus_window || GLib.get_monotonic_time() - start >= 300000 ||
            !await delay(16, cancellable))
            return false;
    }
    if (!files && !bytes) {
        // A popup opened meanwhile has Shell's key focus while the window stays focused; deliverSafely checks it too.
        const canInsert = () => !cancellable.is_cancelled() &&
            (waitForSafeInput || (global.display.focus_window === window && !Main.modalCount));
        const imDeadline = waitForSafeInput
            ? Math.min(inputDeadline, start / 1000 + (waitForImFocus ? IM_FOCUS_TIMEOUT : 0)) : inputDeadline;
        const focused = waitForImFocus ? await waitForInputFocus({now, inputDeadline: imDeadline,
            delay: ms => delay(Math.ceil(ms), cancellable), canInsert, hasFocus: hasImFocus}) : hasImFocus();
        if (focused && canInsert()) {
            const commit = () => {
                if (!hasImFocus() || !canDeliver())
                    return false;
                Main.inputMethod.commit(text);
                onInserted?.();
                return true;
            };
            return waitForSafeInput ? deliverSafely(window, cancellable, inputDeadline, imDeadline, commit) : commit();
        }
        if (waitForImFocus && !canInsert())
            return false;
    }
    if (!pasteFallback)
        return false;
    // Take the next snapshot only after the previous temporary clipboard is restored.
    const paste = pasteOperation.then(() => preserveClipboard
        ? pastePreservingClipboard(text, window, cancellable, canDeliver)
        : pasteText(text, {window, files, mime, bytes, cancellable, canDeliver}));
    pasteOperation = paste.catch(() => {});
    return paste;
}

async function pastePreservingClipboard(text, window, cancellable, canDeliver) {
    if (cancellable.is_cancelled() || !isInputSafe(window))
        return false;
    const {snapshotClipboard, restoreClipboard} = await import('./clipboardPaste.js');
    const selection = global.display.get_selection();
    const snapshot = await snapshotClipboard(selection, cancellable);
    if (!snapshot.valid || cancellable.is_cancelled() || !isInputSafe(window))
        return false;
    const owner = copyPrivateText(text);
    try {
        if (!await delay(16, cancellable) || !isInputSafe(window) || !owner.is_active())
            return false;
        const keyboard = global.stage.context.get_backend().get_default_seat()
            .create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
        if (!canDeliver())
            return false;
        pressKey(keyboard, Clutter.KEY_v, {control: true});
        await delay(500, cancellable);
        return true;
    } finally {
        restoreClipboard(selection, owner, snapshot.owner, setPrivateClipboardOwner);
    }
}

async function pasteText(text, {window, files, mime, bytes, cancellable, canDeliver}) {
    // A popup opened meanwhile owns the keyboard while the window stays focused.
    const canPaste = () => !cancellable.is_cancelled() && global.display.focus_window === window && !Main.modalCount;
    if (!canPaste())
        return false;
    const clipboard = St.Clipboard.get_default();
    const saved = await new Promise(resolve => clipboard.get_text(CLIPBOARD, (_clipboard, value) => resolve(value)));
    let image = null;
    if (saved === null && !files && !bytes) {
        const {snapshotClipboard} = await import('./clipboardPaste.js');
        image = await snapshotClipboard(global.display.get_selection(), cancellable, 'image/png');
    }
    if (!canPaste())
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
        if (!await delay(16, cancellable) || !canPaste() || !canDeliver())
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
            } else if (current === text && image?.bytes) {
                ignoreNextCopy(image.mime, image.bytes);
                clipboard.set_content(CLIPBOARD, image.mime, image.bytes);
            }
        }
    }
}
