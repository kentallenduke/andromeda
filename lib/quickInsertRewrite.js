import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {Spinner} from 'resource:///org/gnome/shell/ui/animation.js';

import {copyPrivateText} from '../features/clipboard.js';
import {bindCardScrollbar} from './cardScrollbar.js';
import {ask, findServer, listModels, pickModel} from './localModel.js';
import {cleanRewrite, quotedSelection, REWRITE_CHOICES, REWRITE_TITLE, rewriteMessages} from './rewrite.js';
import {wholeLineHeight} from './textLayout.js';

const RESPONSE_LIMIT = 64 * 1024;
const MESSAGES = {
    offline: "Your local model isn't running",
    failed: "Your local model couldn't rewrite this",
    pending: 'Rewriting…',
};
const OFFLINE_HINT = 'Start Ollama, LM Studio or a llama.cpp server, then try again';

function box(params = {}) {
    const actor = new St.BoxLayout(params);
    actor.add_accessible_state(Atk.StateType.HORIZONTAL);
    return actor;
}

function label(text, styleClass, wrap = false) {
    const actor = new St.Label({text, style_class: styleClass, x_expand: true});
    actor.clutter_text.line_wrap = wrap;
    actor.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
    actor.clutter_text.ellipsize = wrap ? Pango.EllipsizeMode.NONE : Pango.EllipsizeMode.END;
    return actor;
}

function ensureStyles(actor) {
    if (actor instanceof St.Widget)
        actor.ensure_style();
    actor.get_children().forEach(ensureStyles);
}

export class RewritePage {
    constructor(settings, selectedText, {sheet, placement, position, leave, close, reopen}) {
        this._settings = settings;
        this._selectedText = selectedText;
        this._sheet = sheet;
        this._placement = placement;
        this._position = position;
        this._leave = leave;
        this._close = close;
        this._reopen = reopen;
        this._job = null;
        this._layoutId = 0;
        this._stopWatching = null;
    }

    open(selection, {choice = null, result = '', fromChoices = choice === null, query = ''} = {}) {
        this._selection = selection;
        this._window = this._selectedText.canReplace(selection) ? selection.window : null;
        this._fromChoices = fromChoices;
        this._query = query;
        this._choice = choice;
        this._result = result;
        this._active = true;
        this._theme = St.ThemeContext.get_for_stage(global.stage);
        this.actor = box({style_class: 'quick-insert-snippet-editor', orientation: Clutter.Orientation.VERTICAL,
            can_focus: true});
        this._sheet.add_child(this.actor);
        this.actor.grab_key_focus();
        for (const child of this._sheet.get_children()) {
            if (child !== this.actor)
                child.hide();
        }
        const contrast = settings => {
            this.actor[settings.high_contrast ? 'add_style_class_name' : 'remove_style_class_name']('high-contrast');
        };
        contrast(St.Settings.get());
        St.Settings.get().connectObject('notify::high-contrast', contrast, this.actor);
        this._theme.connectObject('changed', () => this._queueLayout(), this.actor);
        if (this._window)
            this._stopWatching = this._selectedText.watchWindow(this._window, () => this._loseWindow(), this.actor);
        if (result)
            this._render('result');
        else if (choice === null)
            this._render('choices');
        else
            this._rewrite(choice);
    }

    _loseWindow() {
        this._selectedText.cancelReplace();
        this._stopWatching?.();
        this._stopWatching = null;
        this._window = null;
        if (this._state === 'result')
            this._render('result');
    }

    _button(parent, callback, params) {
        const button = new St.Button({can_focus: true, ...params});
        button.connect('clicked', () => {
            if (this._active)
                callback();
        });
        this._buttons.push(button);
        parent.add_child(button);
        return button;
    }

    _render(state) {
        this._state = state;
        this.actor.grab_key_focus();
        this.actor.destroy_all_children();
        this._buttons = [];
        this._resultLabel = null;
        this._scroll = null;
        const header = box({style_class: 'quick-insert-snippet-header'});
        this.actor.add_child(header);
        this._button(header, () => this._back(), {style_class: 'quick-insert-end', accessible_name: 'Back',
            y_align: Clutter.ActorAlign.CENTER, child: new St.Icon({icon_name: 'go-previous-symbolic', icon_size: 20})});
        const heading = state === 'choices' ? REWRITE_TITLE
            : typeof this._choice === 'string' ? `“${this._choice}”` : REWRITE_CHOICES[this._choice][0];
        this.actor.accessible_name = heading;
        const title = label(heading, 'quick-insert-snippet-heading');
        title.y_align = Clutter.ActorAlign.CENTER;
        header.add_child(title);
        let focus;
        if (state === 'choices') {
            this.actor.add_child(label(quotedSelection(this._selection.text), 'quick-insert-rewrite-preview'));
            const rows = box({orientation: Clutter.Orientation.VERTICAL});
            this.actor.add_child(rows);
            REWRITE_CHOICES.forEach(([text, , icon], choice) => {
                const content = box({style_class: 'quick-insert-row-content', x_expand: true});
                content.add_child(new St.Icon({icon_name: icon, icon_size: 20, y_align: Clutter.ActorAlign.CENTER}));
                const title = label(text, 'quick-insert-title');
                title.y_align = Clutter.ActorAlign.CENTER;
                content.add_child(title);
                const button = this._button(rows, () => this._rewrite(choice), {child: content, accessible_name: text,
                    style_class: 'quick-insert-row quick-insert-rewrite-choice', x_expand: true});
                button.connect('key-focus-in', () => button.add_style_class_name('selected'));
                button.connect('key-focus-out', () => button.remove_style_class_name('selected'));
            });
            focus = this._buttons[1];
        } else {
            if (state === 'result') {
                this._resultLabel = label(this._result, 'quick-insert-rewrite-text', true);
                const body = box({orientation: Clutter.Orientation.VERTICAL});
                body.add_child(this._resultLabel);
                this._scroll = new St.ScrollView({style_class: 'quick-insert-rewrite-field andromeda-card-scroll',
                    hscrollbar_policy: St.PolicyType.NEVER, vscrollbar_policy: St.PolicyType.AUTOMATIC,
                    overlay_scrollbars: true, x_expand: true, child: body});
                bindCardScrollbar(this._scroll);
                this.actor.add_child(this._scroll);
                this._resultLabel.clutter_text.connect_after('resource-scale-changed', () => this._queueLayout());
                this._resultLabel.connect_after('style-changed', () => this._queueLayout());
            } else {
                const status = box({style_class: 'quick-insert-rewrite-status', y_align: Clutter.ActorAlign.CENTER});
                this.actor.add_child(status);
                if (state === 'pending') {
                    const spinner = new Spinner(18);
                    status.add_child(spinner);
                    spinner.play();
                }
                const message = box({orientation: Clutter.Orientation.VERTICAL, x_expand: true,
                    y_align: Clutter.ActorAlign.CENTER});
                status.add_child(message);
                message.add_child(label(MESSAGES[state], 'quick-insert-title', true));
                if (state === 'offline')
                    message.add_child(label(OFFLINE_HINT, 'quick-insert-subtitle', true));
            }
            const actions = box({style_class: 'quick-insert-snippet-buttons'});
            this.actor.add_child(actions);
            const action = (text, activate, primary = false) => this._button(actions, activate, {label: text,
                style_class: `quick-insert-snippet-action${primary ? ' quick-insert-snippet-save' : ''}`});
            if (state === 'result')
                action('Try again', () => this._rewrite(this._choice));
            actions.add_child(new St.Widget({x_expand: true}));
            if (state === 'result') {
                const copy = action('Copy', () => {
                    copyPrivateText(this._result);
                    this._close();
                }, !this._window);
                focus = this._window ? action('Replace', () => this._replace(), true) : copy;
            } else if (state === 'pending') {
                focus = action('Cancel', () => this._back());
            } else {
                focus = action('Try again', () => this._rewrite(this._choice), true);
            }
        }
        this._layout();
        focus.grab_key_focus();
        if (MESSAGES[state])
            this.actor.get_accessible().emit('announcement', state === 'offline'
                ? `${MESSAGES.offline}. ${OFFLINE_HINT}` : MESSAGES[state]);
    }

    _layout() {
        const scale = this._theme.scale_factor;
        const width = this._placement.width;
        // Sheet and page each have 6 logical px of padding on either side.
        const inner = width - 24 * scale;
        // New rows get their CSS margins from a style pass, which the first measure would miss.
        ensureStyles(this.actor);
        this._sheet.height = -1;
        if (this._scroll) {
            const node = this._scroll.get_theme_node();
            const padding = node.get_vertical_padding();
            this._scroll.height = 0;
            const chrome = this._sheet.get_preferred_height(width)[1];
            const available = Math.max(0, this._placement.area.height - 32 * scale - chrome - padding);
            let lineWidth = Math.max(1, inner - node.get_horizontal_padding());
            let textHeight = wholeLineHeight(this._resultLabel, lineWidth, available, 10, Pango.WrapMode.WORD_CHAR);
            // The overlay scrollbar would sit on the text's end edge: keep a gutter clear for it when it shows.
            let gutter = 0;
            if (this._resultLabel.get_preferred_height(lineWidth)[1] > textHeight) {
                const bar = this._scroll.get_children().find(child => child instanceof St.ScrollBar &&
                    child.adjustment === this._scroll.vadjustment);
                gutter = Math.ceil(bar.get_preferred_width(-1)[1]);
                lineWidth = Math.max(1, lineWidth - gutter);
                textHeight = wholeLineHeight(this._resultLabel, lineWidth, available, 10, Pango.WrapMode.WORD_CHAR);
            }
            const rtl = this._scroll.get_text_direction() === Clutter.TextDirection.RTL;
            this._resultLabel.margin_left = rtl ? gutter : 0;
            this._resultLabel.margin_right = rtl ? 0 : gutter;
            this._scroll.height = Math.ceil(textHeight + padding);
            // A fixed height never clears the new view's own request flags, so it can't invalidate its parent's.
            this._scroll.get_parent().queue_relayout();
        }
        this._position(this._sheet.get_preferred_height(width)[1]);
    }

    _queueLayout() {
        if (!this._active || this._layoutId)
            return;
        this._layoutId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._layoutId = 0;
            this._layout();
            return GLib.SOURCE_REMOVE;
        });
    }

    keyPress(key, modifiers) {
        if (key === Clutter.KEY_Escape) {
            this._back();
            return Clutter.EVENT_STOP;
        }
        const buttons = this._buttons;
        const at = Math.max(0, buttons.indexOf(global.stage.get_key_focus()));
        if ([Clutter.KEY_Return, Clutter.KEY_KP_Enter, Clutter.KEY_ISO_Enter, Clutter.KEY_space].includes(key)) {
            buttons[at].emit('clicked', 1);
        } else if ([Clutter.KEY_Up, Clutter.KEY_Down, Clutter.KEY_Tab, Clutter.KEY_ISO_Left_Tab].includes(key)) {
            const step = key === Clutter.KEY_Up || key === Clutter.KEY_ISO_Left_Tab ||
                (key === Clutter.KEY_Tab && modifiers & Clutter.ModifierType.SHIFT_MASK) ? -1 : 1;
            buttons[(at + step + buttons.length) % buttons.length].grab_key_focus();
        } else if (this._scroll && [Clutter.KEY_Page_Up, Clutter.KEY_Page_Down].includes(key)) {
            // Focus stays on the buttons, so the result scrolls from here.
            const adjustment = this._scroll.vadjustment;
            adjustment.value += (key === Clutter.KEY_Page_Up ? -1 : 1) * adjustment.page_increment;
        } else {
            return Clutter.EVENT_PROPAGATE;
        }
        return Clutter.EVENT_STOP;
    }

    _back() {
        this._job?.cancel();
        this._job = null;
        this._selectedText.cancelReplace();
        if (this._state === 'choices' || !this._fromChoices) {
            this._leave();
        } else {
            this._result = '';
            this._render('choices');
        }
    }

    async _rewrite(choice) {
        this._selectedText.cancelReplace();
        this._job?.cancel();
        const job = this._job = new Gio.Cancellable();
        this._choice = choice;
        this._result = '';
        this._render('pending');
        let state = 'failed';
        try {
            const server = await findServer(this._settings, job, {loopbackOnly: true});
            const models = await listModels(server, job);
            const model = pickModel(models, {name: this._settings.get_string('local-model-name')});
            const messages = rewriteMessages(this._selection.text, choice);
            let received = 0;
            const answer = await ask({server, model, messages, cancellable: job, logErrors: false, onDelta: chunk => {
                received += chunk.length;
                if (received > RESPONSE_LIMIT)
                    throw new Error('Rewrite response exceeds its size limit');
            }});
            if (this._job === job) {
                this._result = cleanRewrite(this._selection.text, answer, choice);
                if (this._result)
                    state = 'result';
            }
        } catch (error) {
            if (error.code === 'no-server' || error.code === 'no-model')
                state = 'offline';
        }
        if (this._job !== job)
            return;
        this._job = null;
        if (this._window && !this._selectedText.canReplace(this._selection))
            this._loseWindow();
        this._render(state);
    }

    async _replace() {
        const {_choice: choice, _result: result, _fromChoices: fromChoices, _query: query, _selection: selection} = this;
        const status = await this._selectedText.replace(selection, result, after => this._close(true, after));
        if (status === 'copy' && this._active && this._state === 'result')
            this._loseWindow();
        else if (status === 'reopen')
            this._reopen({choice, result, fromChoices, query, selection: {...selection, window: null, replaceable: false}});
    }

    cancel() {
        if (!this._active)
            return;
        this._active = false;
        this._job?.cancel();
        this._job = null;
        this._stopWatching?.();
        this._stopWatching = null;
        this._theme.disconnectObject(this.actor);
        St.Settings.get().disconnectObject(this.actor);
        if (this._layoutId) {
            GLib.source_remove(this._layoutId);
            this._layoutId = 0;
        }
    }

    destroy() {
        this.cancel();
        this._selection = null;
        this._result = '';
        this.actor.destroy();
        this._resultLabel = null;
    }
}
