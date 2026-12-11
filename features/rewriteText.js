import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';

import {Spinner} from 'resource:///org/gnome/shell/ui/animation.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {copyPrivateText} from './clipboard.js';
import {bindCardScrollbar} from '../lib/cardScrollbar.js';
import {io} from '../lib/desktopStore.js';
import {observeInputMethodFocus} from '../lib/inputMethodFocus.js';
import {insertText, isTerminal} from '../lib/insertText.js';
import {ask, findServer, listModels, pickModel} from '../lib/localModel.js';
import {hideSheet, positionSheet, sheetPlacement, showSheet} from '../lib/quickInsertSheet.js';
import {QuietFocusWidget} from '../lib/quietFocus.js';
import {cleanRewrite, REWRITE_CHOICES, rewriteMessages, selectionStatus} from '../lib/rewrite.js';
import {isUserSession} from '../lib/sessionMode.js';
import {addSoftShadow} from '../lib/softShadow.js';
import {wholeLineHeight} from '../lib/textLayout.js';

const WIDTH = 400;
const PRIMARY = Meta.SelectionType.SELECTION_PRIMARY;
const PRIMARY_BYTES = 64 * 1024;
const TEXT_TYPES = ['text/plain;charset=utf-8', 'UTF8_STRING', 'text/plain'];
const MESSAGES = {
    empty: 'Select some text first',
    'too-long': 'Select less text (up to 4,000 characters)',
    offline: "Your local model isn't running",
    failed: "Your local model couldn't rewrite this",
    pending: 'Rewriting…',
};

function container(actor) {
    actor.add_accessible_state(Atk.StateType.HORIZONTAL);
    return actor;
}

function label(text, styleClass) {
    const actor = new St.Label({text, style_class: styleClass, x_expand: true});
    actor.clutter_text.line_wrap = true;
    actor.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
    actor.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
    return actor;
}

async function readPrimary(selection, cancellable) {
    const clipboard = St.Clipboard.get_default();
    const types = clipboard.get_mimetypes(St.ClipboardType.PRIMARY) ?? [];
    const mime = TEXT_TYPES.find(type => types.includes(type));
    if (!mime)
        return {state: 'empty', text: ''};
    const stream = Gio.MemoryOutputStream.new_resizable();
    try {
        await io(selection, 'transfer_async', 'transfer_finish', PRIMARY, mime, PRIMARY_BYTES, stream, cancellable);
        stream.close(null);
        const bytes = stream.steal_as_bytes();
        if (bytes.get_size() === PRIMARY_BYTES)
            return {state: 'too-long', text: ''};
        const text = new TextDecoder().decode(bytes.get_data()).replaceAll('\0', '\ufffd').trim();
        const state = selectionStatus(text);
        return {state, text: state === 'choices' ? text : ''};
    } catch {
        return {state: 'empty', text: ''};
    }
}

function ensureStyles(actor) {
    if (actor instanceof St.Widget)
        actor.ensure_style();
    actor.get_children().forEach(ensureStyles);
}

export class RewriteTextFeature {
    constructor(extension, settings) {
        this._settings = settings;
    }

    enable() {
        this._card = null;
        this._closing = null;
        this._insertion = null;
        this._ownerWindowId = null;
        this._ownerChanges = 0;
        this._focusChanges = 0;
        if (!isUserSession(Main.sessionMode))
            return;
        this._selection = global.display.get_selection();
        this._selection.connectObject('owner-changed', (_selection, type, owner) => {
            if (type === PRIMARY) {
                this._ownerChanges++;
                this._ownerWindowId = owner ? global.display.focus_window?.get_id() ?? null : null;
            }
        }, this);
        this._theme = St.ThemeContext.get_for_stage(global.stage);
        this._theme.connectObject('changed', () => this._queueLayout(), this);
        Main.layoutManager.connectObject('monitors-changed', () => this.close(false), this);
        global.display.connectObject('workareas-changed', () => this.close(false),
            'in-fullscreen-changed', () => {
                if (this._card && Main.layoutManager.monitors[this._card.placement.monitor].inFullscreen)
                    this.close(false);
            }, 'notify::focus-window', () => {
                this._focusChanges++;
                const focus = global.display.focus_window;
                if (this._card?.window && focus !== this._card.window)
                    this._loseWindow(this._card);
            }, this);
        this._settings.connectObject('changed::rewrite-shortcut', () => this.close(false), this);
        Main.wm.addKeybinding('rewrite-shortcut', this._settings, Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
            Shell.ActionMode.NORMAL | Shell.ActionMode.POPUP, () => this._toggle());
    }

    _toggle() {
        if (!isUserSession(Main.sessionMode) || Main.sessionMode.isLocked)
            return;
        if (this._card) {
            this.close();
            return;
        }
        if (Main.modalCount || this._insertion)
            return;
        const window = global.display.focus_window;
        const owner = window && this._ownerWindowId === window.get_id() && !isTerminal(window) ? window : null;
        const card = {window: owner, state: 'reading', job: new Gio.Cancellable(), text: '', result: '', layout: 0};
        this._open(card, window);
    }

    async _readSelection(card) {
        const {state, text} = await readPrimary(this._selection, card.job);
        if (this._card !== card)
            return;
        card.job = null;
        card.text = text;
        card.ownerChanges = this._ownerChanges;
        this._render(card, state);
    }

    _open(card, anchorWindow) {
        const scale = this._theme.scale_factor;
        card.placement = sheetPlacement(WIDTH * scale, scale, anchorWindow?.get_monitor());
        card.width = card.placement.width;
        if (Main.layoutManager.monitors[card.placement.monitor].inFullscreen)
            return;
        const closing = this._closing;
        this._closing = null;
        closing?.destroy();
        this._card = card;
        const root = container(new QuietFocusWidget({reactive: true, can_focus: true,
            accessible_name: 'Rewrite selected text'}));
        root.add_constraint(new Clutter.BindConstraint({source: global.stage, coordinate: Clutter.BindCoordinate.ALL}));
        card.root = root;
        card.surfaces = container(new St.Widget({width: card.width,
            offscreen_redirect: Clutter.OffscreenRedirect.AUTOMATIC_FOR_OPACITY}));
        card.sheet = container(new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL,
            width: card.width, style_class: 'quick-insert-sheet rewrite-sheet', reactive: true}));
        addSoftShadow(card.sheet, {radius: 28});
        card.surfaces.add_child(card.sheet);
        root.add_child(card.surfaces);
        Main.layoutManager.uiGroup.add_child(root);
        root.connectObject('captured-event', (_actor, event) => {
            if (event.type() === Clutter.EventType.KEY_PRESS)
                return this._keyPress(card, event);
            if ((event.type() === Clutter.EventType.BUTTON_PRESS || event.type() === Clutter.EventType.TOUCH_BEGIN) &&
                !card.sheet.contains(global.stage.get_event_actor(event))) {
                this.close();
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        }, this);
        card.window?.connectObject('unmanaged', () => this._loseWindow(card), root);
        if (card.state === 'reading')
            this._readSelection(card);
        card.grab = Main.pushModal(root, {actionMode: Shell.ActionMode.POPUP});
        if (card.grab.is_revoked()) {
            this.close(false);
            return;
        }
        card.grab.connectObject('notify::revoked', grab => {
            if (grab.is_revoked())
                this.close(false);
        }, root);
        this._render(card, card.state);
        showSheet(card.surfaces);
    }

    _loseWindow(card) {
        card.window.disconnectObject(card.root);
        card.window = null;
        if (card.state === 'result')
            this._render(card, 'result');
    }

    _button(card, parent, text, styleClass, activate) {
        const button = new St.Button({style_class: styleClass, can_focus: true, x_expand: true,
            child: label(text, 'quick-insert-title')});
        button.connect('clicked', () => {
            if (this._card === card)
                activate();
        });
        parent.add_child(button);
        card.buttons.push(button);
    }

    _render(card, state) {
        card.state = state;
        card.root.grab_key_focus();
        card.sheet.destroy_all_children();
        card.buttons = [];
        card.preview = null;
        card.resultLabel = null;
        card.scroll = null;
        const content = container(new St.BoxLayout({style_class: 'rewrite-content',
            orientation: Clutter.Orientation.VERTICAL}));
        card.sheet.add_child(content);
        if (state === 'choices') {
            card.preview = label(card.text, 'quick-insert-subtitle rewrite-preview');
            card.preview.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            content.add_child(card.preview);
            REWRITE_CHOICES.forEach(([title], choice) =>
                this._button(card, content, title, 'quick-insert-row rewrite-choice', () => this._rewrite(card, choice)));
        } else if (state === 'result') {
            card.resultLabel = label(card.result, 'rewrite-result');
            const body = container(new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL}));
            body.add_child(card.resultLabel);
            card.scroll = new St.ScrollView({style_class: 'quick-insert-viewport rewrite-viewport andromeda-card-scroll',
                hscrollbar_policy: St.PolicyType.NEVER, vscrollbar_policy: St.PolicyType.AUTOMATIC,
                overlay_scrollbars: true, x_expand: true, child: body});
            bindCardScrollbar(card.scroll);
            content.add_child(card.scroll);
        } else {
            const status = container(new St.BoxLayout({style_class: 'rewrite-status', y_align: Clutter.ActorAlign.CENTER}));
            content.add_child(status);
            if (state === 'reading' || state === 'pending') {
                const spinner = new Spinner(18);
                status.add_child(spinner);
                spinner.play();
            }
            if (state !== 'reading')
                status.add_child(label(MESSAGES[state], 'quick-insert-title'));
            if (state === 'offline')
                content.add_child(label('Start Ollama, LM Studio or a llama.cpp server, then try again', 'quick-insert-subtitle'));
        }
        if (['pending', 'result', 'offline', 'failed'].includes(state)) {
            const actions = container(new St.BoxLayout({style_class: 'rewrite-actions'}));
            content.add_child(actions);
            const action = (title, activate, primary = false) => this._button(card, actions, title,
                `quick-insert-row rewrite-action${primary ? ' selected' : ''}`, activate);
            if (state === 'result') {
                if (card.window)
                    action('Replace', () => this._replace(card), true);
                action('Copy', () => {
                    copyPrivateText(card.result);
                    this.close();
                }, !card.window);
            }
            if (state !== 'pending')
                action('Try again', () => this._rewrite(card, card.choice), state !== 'result');
            action('Back', () => {
                card.job?.cancel();
                card.job = null;
                card.result = '';
                this._render(card, 'choices');
            });
        }
        const text = card.preview ?? card.resultLabel;
        text?.clutter_text.connect_after('resource-scale-changed', () => this._queueLayout());
        this._layout(card);
        (card.buttons[0] ?? card.root).grab_key_focus();
    }

    _layout(card) {
        const scale = this._theme.scale_factor;
        // Sheet and content each have 6 logical px of padding on either side.
        const inner = card.width - 24 * scale;
        // New rows get their CSS margins from a style pass, which the first measure would miss.
        ensureStyles(card.sheet);
        card.sheet.height = -1;
        if (card.preview) {
            card.preview.height = wholeLineHeight(card.preview, inner, Infinity, 3,
                Pango.WrapMode.WORD_CHAR, Pango.EllipsizeMode.END);
        }
        if (card.scroll) {
            card.scroll.height = 0;
            const chrome = card.sheet.get_preferred_height(card.width)[1];
            const available = Math.max(1, card.placement.area.height - 32 * scale - chrome);
            card.scroll.height = wholeLineHeight(card.resultLabel, inner, available, 10, Pango.WrapMode.WORD_CHAR) || available;
            // A fixed height never clears the new view's own request flags, so it can't invalidate its parent's.
            card.scroll.get_parent().queue_relayout();
        }
        positionSheet(card.surfaces, card.sheet, card.placement, card.width, scale,
            card.sheet.get_preferred_height(card.width)[1]);
    }

    _queueLayout() {
        const card = this._card;
        if (!card || card.layout)
            return;
        card.layout = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            card.layout = 0;
            this._layout(card);
            return GLib.SOURCE_REMOVE;
        });
    }

    _keyPress(card, event) {
        const key = event.get_key_symbol();
        if (key === Clutter.KEY_Escape) {
            this.close();
            return Clutter.EVENT_STOP;
        }
        if (card.state === 'choices') {
            const number = [Clutter.KEY_1, Clutter.KEY_2, Clutter.KEY_3, Clutter.KEY_4].indexOf(key);
            if (number >= 0) {
                this._rewrite(card, number);
                return Clutter.EVENT_STOP;
            }
        }
        const {buttons} = card;
        if (!buttons.length)
            return Clutter.EVENT_PROPAGATE;
        const at = Math.max(0, buttons.indexOf(global.stage.get_key_focus()));
        if (key === Clutter.KEY_Return || key === Clutter.KEY_KP_Enter) {
            buttons[at].emit('clicked', 1);
        } else if ([Clutter.KEY_Up, Clutter.KEY_Down, Clutter.KEY_Tab, Clutter.KEY_ISO_Left_Tab].includes(key)) {
            const step = key === Clutter.KEY_Up || key === Clutter.KEY_ISO_Left_Tab ||
                (key === Clutter.KEY_Tab && event.get_state() & Clutter.ModifierType.SHIFT_MASK) ? -1 : 1;
            buttons[(at + step + buttons.length) % buttons.length].grab_key_focus();
        } else {
            return Clutter.EVENT_PROPAGATE;
        }
        return Clutter.EVENT_STOP;
    }

    async _rewrite(card, choice) {
        card.job?.cancel();
        const job = new Gio.Cancellable();
        card.job = job;
        card.choice = choice;
        card.result = '';
        this._render(card, 'pending');
        let state = 'failed';
        try {
            const server = await findServer(this._settings, job, {loopbackOnly: true});
            const models = await listModels(server, job);
            const model = pickModel(models, {name: this._settings.get_string('local-model-name')});
            const messages = rewriteMessages(card.text, choice);
            let received = 0;
            const answer = await ask({server, model, messages, cancellable: job, logErrors: false, onDelta: chunk => {
                received += chunk.length;
                if (received > PRIMARY_BYTES)
                    throw new Error('Rewrite response exceeds its size limit');
            }});
            if (card.job === job) {
                card.result = cleanRewrite(card.text, answer);
                if (card.result)
                    state = 'result';
            }
        } catch (error) {
            if (error.code === 'no-server' || error.code === 'no-model')
                state = 'offline';
        }
        if (card.job !== job)
            return;
        card.job = null;
        if (card.window && (this._ownerChanges !== card.ownerChanges || this._ownerWindowId !== card.window.get_id()))
            this._loseWindow(card);
        this._render(card, state);
    }

    async _replace(card) {
        const {window, result, choice, text: original, ownerChanges} = card;
        if (card.job || !window)
            return;
        if (this._ownerChanges !== ownerChanges) {
            this._loseWindow(card);
            return;
        }
        const focusChanges = this._focusChanges;
        let inputFocus = Main.inputMethod.currentFocus;
        let changed = false;
        let stopWatching;
        try {
            stopWatching = observeInputMethodFocus(Main.inputMethod, next => {
                if (next) {
                    changed ||= !!inputFocus && next !== inputFocus;
                    inputFocus = next;
                }
            });
        } catch {
            this._loseWindow(card);
            return;
        }
        const filter = Clutter.Event.add_filter(null, event => {
            // Releases belong to the press that chose Replace.
            changed ||= [Clutter.EventType.KEY_PRESS, Clutter.EventType.BUTTON_PRESS,
                Clutter.EventType.TOUCH_BEGIN].includes(event.type());
            return Clutter.EVENT_PROPAGATE;
        });
        const job = new Gio.Cancellable();
        card.job = job;
        const stop = () => {
            Clutter.Event.remove_filter(filter);
            stopWatching();
        };
        const cancelled = job.connect(stop);
        const canDeliver = () => !changed && this._ownerChanges === ownerChanges &&
            this._focusChanges === focusChanges && global.display.focus_window === window;
        let inserted;
        try {
            const {text} = await readPrimary(this._selection, job);
            if (card.job !== job)
                return;
            card.job = null;
            if (!card.window)
                return;
            if (text !== original || this._ownerWindowId !== window.get_id() || !canDeliver()) {
                this._loseWindow(card);
                return;
            }
            this._insertion = job;
            this.close();
            window.activate(global.get_current_time());
            inserted = await insertText(result, {window, cancellable: job, waitForImFocus: true,
                waitForSafeInput: true, preserveClipboard: true, canDeliver}).catch(() => false);
        } finally {
            job.disconnect(cancelled);
            if (!job.is_cancelled())
                stop();
        }
        if (this._insertion !== job)
            return;
        this._insertion = null;
        if (!inserted && !Main.modalCount && isUserSession(Main.sessionMode)) {
            this._open({window: null, state: 'result', text: original, result, choice,
                job: null, layout: 0}, global.display.focus_window);
        }
    }

    close(animate = true) {
        const card = this._card;
        if (!card) {
            if (!animate) {
                const closing = this._closing;
                this._closing = null;
                closing?.destroy();
            }
            return;
        }
        this._card = null;
        card.job?.cancel();
        card.job = null;
        card.text = '';
        card.result = '';
        if (card.layout)
            GLib.source_remove(card.layout);
        card.window?.disconnectObject(card.root);
        const {root, surfaces, grab} = card;
        root.disconnectObject(this);
        grab.disconnectObject(root);
        Main.popModal(grab);
        this._closing = root;
        hideSheet(surfaces, animate, () => {
            if (this._closing === root) {
                this._closing = null;
                root.destroy();
            }
        });
    }

    disable() {
        if (!this._selection)
            return;
        Main.wm.removeKeybinding('rewrite-shortcut');
        this.close(false);
        this._insertion?.cancel();
        this._insertion = null;
        this._selection.disconnectObject(this);
        this._selection = null;
        this._ownerWindowId = null;
        this._theme.disconnectObject(this);
        Main.layoutManager.disconnectObject(this);
        global.display.disconnectObject(this);
        this._settings.disconnectObject(this);
    }
}
