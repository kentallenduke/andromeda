import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {io} from './desktopStore.js';
import {observeInputMethodFocus} from './inputMethodFocus.js';
import {insertText, isTerminal} from './insertText.js';
import {selectionStatus} from './rewrite.js';
import {isUserSession} from './sessionMode.js';

const PRIMARY = Meta.SelectionType.SELECTION_PRIMARY;
const PRIMARY_BYTES = 64 * 1024;
const TEXT_TYPES = ['text/plain;charset=utf-8', 'UTF8_STRING', 'text/plain'];
const MAX_AGE = 60 * GLib.USEC_PER_SEC;
const READ_TIMEOUT = 300;

async function readPrimary(selection, cancellable, maxChars = 0) {
    try {
        const types = St.Clipboard.get_default().get_mimetypes(St.ClipboardType.PRIMARY) ?? [];
        const mime = TEXT_TYPES.find(type => types.includes(type));
        if (!mime)
            return {state: 'empty', text: ''};
        const stream = Gio.MemoryOutputStream.new_resizable();
        const limit = maxChars ? maxChars * 4 + 4 : PRIMARY_BYTES;
        try {
            await io(selection, 'transfer_async', 'transfer_finish', PRIMARY, mime, limit, stream, cancellable);
        } finally {
            stream.close(null);
        }
        const bytes = stream.steal_as_bytes();
        const text = new TextDecoder().decode(bytes.get_data()).replaceAll('\0', '\ufffd');
        if (maxChars)
            return {state: text.trim() ? 'choices' : 'empty', text, truncated: bytes.get_size() === limit};
        const trimmed = text.trim();
        let state = selectionStatus(trimmed);
        if (state !== 'empty' && bytes.get_size() === PRIMARY_BYTES)
            state = 'too-long';
        return {state, text: state === 'choices' ? trimmed : ''};
    } catch {
        return {state: 'empty', text: ''};
    }
}

// The search entry can keep its Shell IM focus even as the client gets focus again.
function clientFocus(focus) {
    return focus && focus.constructor.$gtype?.name !== 'ClutterTextInputFocus' ? focus : null;
}

export class SelectedText {
    constructor() {
        this._selection = null;
        this._reading = null;
        this._replacement = null;
        this._ownerWindowId = null;
        this._ownerChanges = 0;
        this._ownerChangedAt = 0;
        this._focusChanges = 0;
    }

    enable() {
        this._selection = global.display.get_selection();
        this._selection.connectObject('owner-changed', (_selection, type, owner) => {
            if (type === PRIMARY) {
                this._ownerChanges++;
                this._ownerChangedAt = GLib.get_monotonic_time();
                this._ownerWindowId = owner ? global.display.focus_window?.get_id() ?? null : null;
            }
        }, this);
        global.display.connectObject('notify::focus-window', () => this._focusChanges++, this);
    }

    async read({maxChars = 0, anyAge = false} = {}) {
        this.cancelRead();
        const openedAt = GLib.get_monotonic_time();
        const {focus_window: window} = global.display;
        const ownerChanges = this._ownerChanges, focusChanges = this._focusChanges;
        const owns = window && this._ownerWindowId === window.get_id();
        const fresh = anyAge || !!owns && openedAt - this._ownerChangedAt <= MAX_AGE;
        const replaceable = !!owns && !isTerminal(window);
        const job = new Gio.Cancellable();
        const reading = this._reading = {job, timeout: 0, finish: null};
        const cancelled = new Promise(resolve => {
            reading.finish = resolve;
            reading.timeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, READ_TIMEOUT, () => {
                reading.timeout = 0;
                this.cancelRead();
                return GLib.SOURCE_REMOVE;
            });
        });
        const result = await Promise.race([readPrimary(this._selection, job, maxChars), cancelled]);
        if (this._reading !== reading)
            return null;
        this._reading = null;
        GLib.source_remove(reading.timeout);
        if (result.state === 'empty' || this._ownerChanges !== ownerChanges ||
            GLib.get_monotonic_time() - openedAt > READ_TIMEOUT * 1000)
            return null;
        return {...result, fresh, replaceable, window: replaceable ? window : null, ownerChanges, focusChanges};
    }

    cancelRead() {
        const reading = this._reading;
        if (!reading)
            return;
        this._reading = null;
        if (reading.timeout)
            GLib.source_remove(reading.timeout);
        reading.finish(null);
        reading.job.cancel();
    }

    canReplace({window, ownerChanges, focusChanges}) {
        return !!window && this._ownerChanges === ownerChanges && this._ownerWindowId === window.get_id() &&
            this._focusChanges === focusChanges && global.display.focus_window === window;
    }

    watchWindow(window, lost, owner) {
        window.connectObject('unmanaged', lost, owner);
        global.display.connectObject('notify::focus-window', () => {
            if (global.display.focus_window !== window)
                lost();
        }, owner);
        return () => {
            window.disconnectObject(owner);
            global.display.disconnectObject(owner);
        };
    }

    get isDelivering() {
        return !!this._replacement?.delivering;
    }

    async replace(selection, result, close) {
        if (this._replacement)
            return null;
        if (!this.canReplace(selection))
            return 'copy';
        const {window, text: original} = selection;
        let inputFocus = clientFocus(Main.inputMethod.currentFocus);
        let changed = false;
        let stopWatching;
        try {
            stopWatching = observeInputMethodFocus(Main.inputMethod, focus => {
                const next = clientFocus(focus);
                if (next) {
                    changed ||= !!inputFocus && next !== inputFocus;
                    inputFocus = next;
                }
            });
        } catch {
            return 'copy';
        }
        const filter = Clutter.Event.add_filter(null, event => {
            // Releases belong to the press that chose Replace.
            changed ||= [Clutter.EventType.KEY_PRESS, Clutter.EventType.BUTTON_PRESS,
                Clutter.EventType.TOUCH_BEGIN].includes(event.type());
            return Clutter.EVENT_PROPAGATE;
        });
        const job = new Gio.Cancellable();
        const replacement = this._replacement = {job, delivering: false};
        const stop = () => {
            Clutter.Event.remove_filter(filter);
            stopWatching();
        };
        let finishDelivery;
        const cancelled = job.connect(() => {
            stop();
            finishDelivery?.(false);
        });
        const canDeliver = () => !changed && !job.is_cancelled() && this.canReplace(selection) &&
            isUserSession(Main.sessionMode) && !Main.sessionMode.isLocked;
        try {
            const {text} = await readPrimary(this._selection, job);
            if (job.is_cancelled())
                return null;
            if (text !== original || !canDeliver())
                return 'copy';
            replacement.delivering = true;
            const inserted = await new Promise(resolve => {
                finishDelivery = resolve;
                close(async () => {
                    if (!canDeliver() || Main.modalCount) {
                        resolve(false);
                        return;
                    }
                    try {
                        window.activate(global.get_current_time());
                        resolve(await insertText(result, {window, cancellable: job, waitForImFocus: true,
                            waitForSafeInput: true, preserveClipboard: true, canDeliver}));
                    } catch {
                        resolve(false);
                    }
                });
            });
            return !inserted && !job.is_cancelled() ? 'reopen' : null;
        } finally {
            this._replacement = null;
            job.disconnect(cancelled);
            if (!job.is_cancelled())
                stop();
        }
    }

    cancelReplace(keepDelivery = false) {
        const replacement = this._replacement;
        if (replacement && (!keepDelivery || !replacement.delivering))
            replacement.job.cancel();
    }

    disable() {
        this.cancelRead();
        this.cancelReplace();
        this._selection.disconnectObject(this);
        global.display.disconnectObject(this);
        this._selection = null;
        this._ownerWindowId = null;
    }
}
