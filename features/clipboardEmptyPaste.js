import IBus from 'gi://IBus';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {
    EMPTY_PASTE_PLACEMENT, emptyPasteAnchor, emptyPasteMonitor, hasOnlyTextMimetypes,
    isBlankClipboard, shouldArmEmptyPaste,
} from '../lib/emptyPaste.js';
import {observeInputMethodFocus} from '../lib/inputMethodFocus.js';
import {isTerminal} from '../lib/insertText.js';
import {NudgeCard} from '../lib/nudgeCard.js';
import {normalizeSessionMode} from '../lib/sessionMode.js';

const TITLE = 'Nothing to paste';
const BODY = 'Copy text or an image first, then press Ctrl+V here.';
const SHOW_MS = 4000;
const CLIPBOARD = Meta.SelectionType.SELECTION_CLIPBOARD;
const INPUT_FIELDS = ['_purpose', '_cursorRect'];

function sameRect(a, b) {
    return a === b || (a && b && a.x === b.x && a.y === b.y &&
        a.width === b.width && a.height === b.height);
}

export class ClipboardEmptyPaste {
    constructor(openHistory) {
        this._openHistory = openHistory;
        this._action = Meta.KeyBindingAction.NONE;
        this._clipboardSerial = 0;
        this._inputFields = null;
    }

    enable() {
        this._grabFailed = false;
        this._freshCaret = false;
        this._clipboardBlank = false;
        this._inputMethod = Main.inputMethod;
        this._inputFields = this._observeInputFields();
        if (!this._inputFields) {
            this._inputMethod = null;
            return;
        }
        this._selection = global.display.get_selection();
        this._nudge = new NudgeCard({
            iconName: 'edit-paste-symbolic', title: TITLE, body: BODY, buttonLabel: 'Clipboard history',
            onButton: this._openHistory, hideMs: SHOW_MS,
        });
        this._nudge.setButtonVisible(false);

        this._selection.connectObject('owner-changed', (_selection, type) => {
            if (type === CLIPBOARD)
                this._readClipboard();
        }, this);
        global.stage.connectObject('notify::key-focus', () => this._syncGrab(), this);
        Main.sessionMode.connectObject('updated', () => {
            this._nudge?.hide();
            this._syncGrab();
        }, this);
        global.display.connectObject(
            'notify::focus-window', () => this._syncFocusWindow(),
            'accelerator-activated', (_display, action) => {
                if (this._action && action === this._action && this._syncGrab())
                    this._show();
            }, this);
        this._syncFocusWindow();
        this._readClipboard();
    }

    _observeInputFields() {
        const fields = [];
        try {
            for (const field of INPUT_FIELDS) {
                const current = Object.getOwnPropertyDescriptor(this._inputMethod, field);
                if (current && (!current.configurable || 'get' in current || 'set' in current))
                    throw new Error(`${field} already has an accessor or is non-configurable`);
            }
            this._stopInputFocus = observeInputMethodFocus(this._inputMethod, () => {
                if (this._inputFields === fields) {
                    this._freshCaret = false;
                    this._nudge?.hide();
                    this._syncGrab();
                }
            });
            // GJS binds the input method vfuncs at class registration. Observe
            // the instance fields they write, keeping the most recent stock value.
            for (const field of INPUT_FIELDS) {
                let value = this._inputMethod[field];
                const descriptor = {
                    configurable: true,
                    enumerable: true,
                    get: () => value,
                    set: next => {
                        if (this._inputFields !== fields) {
                            value = next;
                            return;
                        }
                        const previous = value;
                        value = next;
                        if (field === '_cursorRect') {
                            if (!this._freshCaret || !sameRect(previous, next))
                                this._nudge?.hide();
                            this._freshCaret = !!this._inputMethod._currentFocus && !!next;
                        }
                        this._syncGrab();
                    },
                };
                Object.defineProperty(this._inputMethod, field, descriptor);
                fields.push({field, descriptor});
            }
        } catch (error) {
            const message = `could not observe input method fields: ${error.message}`;
            this._stopInputFocus?.();
            const errors = this._restoreInputFields(fields);
            console.warn(`Andromeda clipboard: ${[message, ...errors].join('. ')}`);
            return null;
        }
        return fields;
    }

    _restoreInputFields(fields) {
        const errors = [];
        for (const {field, descriptor} of fields) {
            try {
                const current = Object.getOwnPropertyDescriptor(this._inputMethod, field);
                if (current?.get !== descriptor.get || current.set !== descriptor.set ||
                    current.configurable !== descriptor.configurable || current.enumerable !== descriptor.enumerable)
                    continue;
                const value = descriptor.get();
                delete this._inputMethod[field];
                this._inputMethod[field] = value;
            } catch (error) {
                errors.push(`could not restore input method ${field}: ${error.message}`);
            }
        }
        return errors;
    }

    _syncFocusWindow() {
        this._nudge?.hide();
        this._window?.disconnectObject(this);
        this._window = global.display.focus_window;
        this._window?.connectObject('notify::fullscreen', () => this._syncGrab(), this);
        this._syncGrab();
    }

    _readClipboard() {
        const serial = ++this._clipboardSerial;
        // Release the grab before an async read so a copy followed by Ctrl+V can paste.
        this._clipboardBlank = false;
        this._syncGrab();
        const mimetypes = this._selection.get_mimetypes(CLIPBOARD) ?? [];
        if (isBlankClipboard(mimetypes)) {
            this._clipboardBlank = true;
            this._syncGrab();
        } else if (hasOnlyTextMimetypes(mimetypes)) {
            St.Clipboard.get_default().get_text(St.ClipboardType.CLIPBOARD, (_clipboard, text) => {
                if (!this._inputFields || serial !== this._clipboardSerial || !isBlankClipboard(mimetypes, text))
                    return;
                this._clipboardBlank = true;
                this._syncGrab();
            });
        }
    }

    _syncGrab() {
        const focus = global.stage.key_focus;
        const window = global.display.focus_window;
        const armed = shouldArmEmptyPaste({
            enabled: !!this._inputFields,
            sessionMode: normalizeSessionMode(Main.sessionMode),
            clipboardEmpty: this._clipboardBlank,
            windowFocused: !!window,
            fullscreen: window?.is_fullscreen(),
            shellFocused: !!focus && focus !== global.stage,
            textFocused: !!this._inputMethod._currentFocus,
            terminalPurpose: this._inputMethod._purpose === IBus.InputPurpose.TERMINAL,
            terminalWindow: isTerminal(window),
            wmClass: window?.get_wm_class(),
        });
        if (!armed) {
            this._ungrab();
            this._nudge?.hide();
            return false;
        }
        if (!this._action && !this._grabFailed) {
            this._action = global.display.grab_accelerator('<Control>v', Meta.KeyBindingFlags.NONE);
            if (this._action) {
                Main.wm.allowKeybinding(Meta.external_binding_name_for_action(this._action),
                    Shell.ActionMode.NORMAL);
            } else {
                this._grabFailed = true;
                console.warn('Andromeda clipboard: could not grab Ctrl+V for an empty clipboard');
            }
        }
        return !!this._action;
    }

    _ungrab() {
        if (!this._action)
            return;
        const action = this._action;
        this._action = Meta.KeyBindingAction.NONE;
        global.display.ungrab_accelerator(action);
        // allowKeybinding stores modes by action name. Mutter assigns a new name
        // on each grab, so remove the obsolete entry when the grab is released.
        delete Main.wm._allowedKeybindings[Meta.external_binding_name_for_action(action)];
    }

    setHistoryAvailable(available) {
        this._nudge?.setButtonVisible(available);
    }

    _show() {
        if (this._nudge.visible) {
            this._nudge.restartTimeout();
            return;
        }
        const window = global.display.focus_window;
        const caret = this._freshCaret ? this._inputMethod._cursorRect : null;
        const anchor = emptyPasteAnchor(caret, global.get_pointer(), window.get_frame_rect());
        const {monitors} = Main.layoutManager;
        const monitor = emptyPasteMonitor(monitors, anchor, monitors[window.get_monitor()]);
        if (monitor) {
            const {x, y, height} = anchor;
            this._nudge.show({...EMPTY_PASTE_PLACEMENT, rect: {x, y, width: 0, height}, monitor, workArea: true});
        }
    }

    disable() {
        const fields = this._inputFields;
        if (!fields)
            return;
        this._inputFields = null;
        this._ungrab();
        this._window?.disconnectObject(this);
        this._selection.disconnectObject(this);
        global.stage.disconnectObject(this);
        global.display.disconnectObject(this);
        Main.sessionMode.disconnectObject(this);
        this._stopInputFocus();
        const errors = this._restoreInputFields(fields);
        if (errors.length)
            console.warn(`Andromeda clipboard: ${errors.join('. ')}`);
        this._nudge?.destroy();
        this._nudge = null;
        this._window = this._selection = this._inputMethod = null;
    }
}
