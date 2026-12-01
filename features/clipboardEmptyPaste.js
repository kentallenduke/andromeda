import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import IBus from 'gi://IBus';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {
    emptyPasteAnchor, emptyPasteMonitor, emptyPastePosition, hasOnlyTextMimetypes,
    isBlankClipboard, shouldArmEmptyPaste,
} from '../lib/emptyPaste.js';
import {isTerminal} from '../lib/insertText.js';
import {addSoftShadow, removeSoftShadow, ShadowedBoxLayout} from '../lib/softShadow.js';

const TITLE = 'Nothing to paste';
const BODY = 'Copy text or an image first, then press Ctrl+V here.';
const SHOW_MS = 4000;
const LEAVE_MS = 1000;
const CLIPBOARD = Meta.SelectionType.SELECTION_CLIPBOARD;
const INPUT_FIELDS = ['_currentFocus', '_purpose', '_cursorRect'];

function sameRect(a, b) {
    return a === b || (a && b && a.x === b.x && a.y === b.y &&
        a.width === b.width && a.height === b.height);
}

function animationsEnabled() {
    const settings = St.Settings.get();
    return settings.enable_animations && settings.reducedMotion !== St.ReducedMotion.REDUCE;
}

export class ClipboardEmptyPaste {
    constructor(openHistory) {
        this._openHistory = openHistory;
        this._action = Meta.KeyBindingAction.NONE;
        this._timeout = 0;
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
        this._createCard();

        this._selection.connectObject('owner-changed', (_selection, type) => {
            if (type === CLIPBOARD)
                this._readClipboard();
        }, this);
        global.stage.connectObject('notify::key-focus', () => this._syncGrab(), this);
        Main.sessionMode.connectObject('updated', () => {
            this._hide();
            this._syncGrab();
        }, this);
        global.display.connectObject(
            'notify::focus-window', () => this._syncFocusWindow(),
            'in-fullscreen-changed', () => {
                if (this._monitor?.inFullscreen)
                    this._hide();
            },
            'accelerator-activated', (_display, action) => {
                if (this._action && action === this._action && this._syncGrab())
                    this._show();
            }, this);
        Main.layoutManager.connectObject('monitors-changed', () => this._hide(), this);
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
                        if (field === '_currentFocus') {
                            this._freshCaret = false;
                            this._hide();
                        } else if (field === '_cursorRect') {
                            if (!this._freshCaret || !sameRect(previous, next))
                                this._hide();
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
        this._hide();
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
            sessionMode: Main.sessionMode.currentMode,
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
            this._hide();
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

    _createCard() {
        const start = Clutter.ActorAlign.START;
        const vertical = Clutter.Orientation.VERTICAL;
        this._card = new ShadowedBoxLayout({
            style_class: 'andromeda-empty-paste', orientation: vertical, reactive: true, track_hover: true,
            accessible_role: Atk.Role.NOTIFICATION, accessible_name: `${TITLE}. ${BODY}`,
            offscreen_redirect: Clutter.OffscreenRedirect.AUTOMATIC_FOR_OPACITY,
        });
        const row = new St.BoxLayout({style_class: 'andromeda-empty-paste-row'});
        const icon = new St.Bin({
            style_class: 'andromeda-empty-paste-icon', y_align: start,
            child: new St.Icon({icon_name: 'edit-paste-symbolic'}),
        });
        const text = new St.BoxLayout({
            style_class: 'andromeda-empty-paste-text', orientation: vertical, x_expand: true,
        });
        const body = new St.Label({style_class: 'andromeda-empty-paste-body', text: BODY});
        body.clutter_text.set({
            line_wrap: true, line_wrap_mode: Pango.WrapMode.WORD_CHAR, ellipsize: Pango.EllipsizeMode.NONE,
        });
        text.add_child(new St.Label({style_class: 'andromeda-empty-paste-title', text: TITLE}));
        text.add_child(body);
        row.add_child(icon);
        row.add_child(text);
        this._history = new St.Button({
            style_class: 'andromeda-empty-paste-history', label: 'Clipboard history',
            reactive: true, can_focus: false, x_align: Clutter.ActorAlign.END,
        });
        for (const actor of [this._card, row, icon, text, this._history])
            actor.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._history.hide();
        this._card.add_child(row);
        this._card.add_child(this._history);
        this._history.connectObject('clicked', () => {
            this._hide();
            this._openHistory();
        }, this);
        this._card.connectObject('notify::hover', () => this._hoverChanged(), this);
        addSoftShadow(this._card, {radius: 24});

        // GNOME owns the tracked actor's fullscreen visibility. Keep the
        // card inside it so leaving fullscreen can't make a dismissed card reappear.
        this._chrome = new Clutter.Actor({layout_manager: new Clutter.BinLayout()});
        this._card.hide();
        this._chrome.add_child(this._card);
        Main.layoutManager.addTopChrome(this._chrome, {trackFullscreen: true});
    }

    setHistoryAvailable(available) {
        if (!this._history || this._history.visible === available)
            return;
        this._history.visible = available;
        if (this._anchor)
            this._placeCard();
    }

    _placeCard() {
        const card = this._card;
        const area = Main.layoutManager.getWorkAreaForMonitor(this._monitor.index);
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const node = card.get_theme_node();
        const layout = card.layout_manager;
        const [, naturalWidth] = node.adjust_preferred_width(...layout.get_preferred_width(card, -1));
        const width = Math.round(Math.min(naturalWidth, Math.max(1, area.width - 16 * scale)));
        const [, naturalHeight] = node.adjust_preferred_height(
            ...layout.get_preferred_height(card, node.adjust_for_width(width)));
        const height = Math.ceil(naturalHeight);
        const {x, y, above} = emptyPastePosition(this._anchor, width, height, area, scale);
        this._chrome.show();
        card.set_size(width, height);
        this._chrome.set_position(x, y);
        card.set_pivot_point(Math.clamp((this._anchor.x - x) / width, 0, 1), above ? 1 : 0);
    }

    _show() {
        const card = this._card;
        if (this._anchor) {
            this._cancelFade();
            this._startTimer(SHOW_MS);
            return;
        }
        const window = global.display.focus_window;
        const caret = this._freshCaret ? this._inputMethod._cursorRect : null;
        const anchor = emptyPasteAnchor(caret, global.get_pointer(), window.get_frame_rect());
        const {monitors} = Main.layoutManager;
        const monitor = emptyPasteMonitor(monitors, anchor, monitors[window.get_monitor()]);
        if (!monitor || monitor.inFullscreen)
            return;

        this._anchor = anchor;
        this._monitor = monitor;
        this._remaining = SHOW_MS;
        global.compositor.disable_unredirect();
        const animate = animationsEnabled();
        card.opacity = animate ? 0 : 255;
        card.set_scale(animate ? 0.96 : 1, animate ? 0.96 : 1);
        card.show();
        this._placeCard();
        this._chrome.get_parent().set_child_above_sibling(this._chrome, null);
        if (animate) {
            card.ease({opacity: 255, scale_x: 1, scale_y: 1, duration: 200,
                mode: Clutter.AnimationMode.EASE_OUT_CUBIC});
        }
        this._startTimer(SHOW_MS);
    }

    _startTimer(ms) {
        this._stopTimer();
        this._remaining = ms;
        if (this._card.hover)
            return;
        this._deadline = GLib.get_monotonic_time() + ms * 1000;
        this._timeout = GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, ms, () => {
            this._timeout = 0;
            this._remaining = 0;
            if (!animationsEnabled()) {
                this._hide();
                return;
            }
            this._fading = true;
            this._card.ease({opacity: 0, duration: 150, mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                onComplete: () => this._hide()});
        });
    }

    _stopTimer() {
        if (this._timeout)
            GLib.source_remove(this._timeout);
        this._timeout = 0;
    }

    _cancelFade() {
        if (!this._fading)
            return;
        this._fading = false;
        this._card.remove_transition('opacity');
        this._card.opacity = 255;
    }

    _hoverChanged() {
        if (!this._anchor)
            return;
        if (this._card.hover) {
            this._cancelFade();
            if (this._timeout) {
                this._remaining = Math.ceil((this._deadline - GLib.get_monotonic_time()) / 1000);
                this._stopTimer();
            }
        } else {
            this._startTimer(Math.max(LEAVE_MS, this._remaining));
        }
    }

    _hide() {
        if (!this._anchor)
            return;
        this._anchor = null;
        this._monitor = null;
        this._fading = false;
        this._stopTimer();
        this._card.remove_all_transitions();
        this._card.hide();
        global.compositor.enable_unredirect();
    }

    disable() {
        const fields = this._inputFields;
        if (!fields)
            return;
        this._inputFields = null;
        this._ungrab();
        this._hide();
        this._window?.disconnectObject(this);
        this._selection.disconnectObject(this);
        global.stage.disconnectObject(this);
        global.display.disconnectObject(this);
        Main.sessionMode.disconnectObject(this);
        Main.layoutManager.disconnectObject(this);
        const errors = this._restoreInputFields(fields);
        if (errors.length)
            console.warn(`Andromeda clipboard: ${errors.join('. ')}`);
        this._history.disconnectObject(this);
        this._card.disconnectObject(this);
        removeSoftShadow(this._card);
        this._chrome.destroy();
        this._chrome = this._card = this._history = null;
        this._window = this._selection = this._inputMethod = null;
    }
}
