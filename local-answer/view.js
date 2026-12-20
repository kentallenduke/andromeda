import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Graphene from 'gi://Graphene';
import Gsk from 'gi://Gsk?version=4.0';
import Gtk from 'gi://Gtk?version=4.0';
import Pango from 'gi://Pango';

import {assistantIcon, WEB_ASSISTANTS} from '../lib/assistants.js';
import {ask, checkLocalModels, DOWNLOAD_MODEL_HINT, GLINT_PROMPT, pickModel} from '../lib/localModel.js';
import {LOCAL_IMAGE_LIMIT, localModelSettings, removeSelections, selectionDirectory, selectionFile} from '../lib/localModelHandoff.js';
import {parseMarkdown} from '../lib/miniMarkdown.js';
import {answerButton, createUserBubbleRow} from './answer.js';

const FAILURES = {
    'no-server': ["Your local model isn't running", DOWNLOAD_MODEL_HINT],
    'no-model': ['No local model found', DOWNLOAD_MODEL_HINT],
    'no-vision': ['No model that can read images', 'Download a vision model in your model server'],
    interrupted: ['The answer stopped', 'Your model server closed the connection'],
    repeating: ['The answer stopped', 'Your local model kept repeating itself'],
};
const TAGS = {bold: 'b', italic: 'i', code: 'tt'};
const SHELL_LANGUAGES = new Set(['sh', 'bash', 'shell', 'zsh', 'fish', 'console']);
const PROBING = GLib.getenv('PROBE_MODE') !== null;

function label(text, css = null, selectable = false) {
    const widget = new Gtk.Label({label: text, selectable, wrap: true, wrap_mode: Pango.WrapMode.WORD_CHAR,
        xalign: 0, max_width_chars: 42});
    if (css)
        widget.add_css_class(css);
    return widget;
}

function column(spacing) {
    return new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing});
}

function clear(box) {
    while (box.get_first_child())
        box.remove(box.get_first_child());
}

const extensionRoot = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();

function mark(path, pixelSize = 16) {
    return new Gtk.Image({gicon: new Gio.FileIcon({file: extensionRoot.resolve_relative_path(path)}), pixel_size: pixelSize});
}

function credit(icon, text) {
    const widget = new Gtk.Box({spacing: 6});
    widget.append(mark(icon));
    const caption = label(text, 'local-answer-caption');
    caption.add_css_class('dim-label');
    widget.append(caption);
    return widget;
}

// Action labels stay on one line; the row moves a whole button down instead.
function unwrapLabels(widget) {
    for (let child = widget.get_first_child(); child; child = child.get_next_sibling()) {
        if (child instanceof Gtk.Label)
            child.wrap = false;
        else
            unwrapLabels(child);
    }
    return widget;
}

// Hides a button in an action row, and the row too once nothing in it shows.
function hideAction(button) {
    const slot = button.get_parent();
    slot.visible = false;
    const row = slot.get_parent();
    for (let child = row.get_first_child(); child; child = child.get_next_sibling()) {
        if (child.visible)
            return;
    }
    row.visible = false;
}

function actionRow() {
    const flow = new Gtk.FlowBox({selection_mode: Gtk.SelectionMode.NONE, column_spacing: 8, row_spacing: 6,
        halign: Gtk.Align.START, max_children_per_line: 3, activate_on_single_click: false});
    flow.add_css_class('local-answer-actions');
    return flow;
}

function selectionThumbnail(image) {
    // The border leaves 94 × 58 logical px for the image. Render at 2× and
    // give the widget only that cropped texture.
    const width = 188, height = 116;
    const source = Gdk.Texture.new_from_bytes(image);
    const scale = Math.max(width / source.get_width(), height / source.get_height());
    const scaledWidth = Math.round(source.get_width() * scale), scaledHeight = Math.round(source.get_height() * scale);
    const crop = new Graphene.Rect().init(Math.round((width - scaledWidth) / 2), Math.round((height - scaledHeight) / 2),
        scaledWidth, scaledHeight);
    const cropped = new Gtk.Snapshot();
    cropped.append_texture(source, crop);
    const renderer = new Gsk.CairoRenderer();
    renderer.realize_for_display(Gdk.Display.get_default());
    let texture;
    try {
        texture = renderer.render_texture(cropped.to_node(), new Graphene.Rect().init(0, 0, width, height));
    } finally {
        renderer.unrealize();
    }
    const snapshot = new Gtk.Snapshot();
    snapshot.append_texture(texture, new Graphene.Rect().init(0, 0, 94, 58));
    const picture = new Gtk.Picture({paintable: snapshot.to_paintable(new Graphene.Size().init(94, 58)),
        width_request: 96, height_request: 60, content_fit: Gtk.ContentFit.COVER,
        overflow: Gtk.Overflow.HIDDEN, alternative_text: 'Selection'});
    picture.add_css_class('local-answer-thumb');
    return picture;
}

export function syncLocalSend(button, stopping, sensitive) {
    const name = stopping ? 'Stop' : 'Send';
    button.icon_name = stopping ? 'media-playback-stop-symbolic' : 'magic-pointer-send-symbolic';
    button.tooltip_text = name;
    button.update_property([Gtk.AccessibleProperty.LABEL], [name]);
    button.sensitive = stopping || sensitive;
}

export function renderLocalText(box, answer) {
    clear(box);
    const fences = answer.matchAll(/^\s*(`{3,}|~{3,})([\w+-]*)[^\S\n]*\r?\n[\s\S]*?^[^\S\n]*\1[`~]*[^\S\n]*$/gm);
    for (const block of parseMarkdown(answer)) {
        if (block.type === 'code') {
            const language = fences.next().value?.[2] || '';
            const code = column(4);
            code.add_css_class('local-answer-code');
            const header = new Gtk.Box({spacing: 6});
            header.add_css_class('local-answer-code-header');
            const name = label(SHELL_LANGUAGES.has(language.toLowerCase()) || !language ? 'Shell' : language, 'dim-label');
            name.hexpand = true;
            header.append(name);
            const button = answerButton('Copy', false, () => box.get_display().get_clipboard().set(block.text), 'edit-copy-symbolic', 12);
            button.add_css_class('flat');
            header.append(button);
            code.append(header);
            const text = new Gtk.Label({label: block.text, selectable: true, xalign: 0});
            text.add_css_class('monospace');
            text.add_css_class('local-answer-code-text');
            code.append(new Gtk.ScrolledWindow({child: text, hscrollbar_policy: Gtk.PolicyType.AUTOMATIC,
                vscrollbar_policy: Gtk.PolicyType.NEVER}));
            box.append(code);
            continue;
        }
        const markup = block.tokens.map(token => {
            const literal = GLib.markup_escape_text(token.text, -1);
            const tag = TAGS[token.style];
            return tag ? `<${tag}>${literal}</${tag}>` : literal;
        }).join('');
        const text = label('', 'local-answer-text', true);
        text.set_markup(block.type === 'heading' ? `<b>${markup}</b>` : markup);
        if (block.type === 'item') {
            const item = new Gtk.Box({spacing: 8, margin_start: 8});
            item.append(new Gtk.Label({label: block.marker, xalign: 1, valign: Gtk.Align.BASELINE_FILL,
                css_classes: ['local-answer-text']}));
            text.valign = Gtk.Align.BASELINE_FILL;
            item.append(text);
            box.append(item);
        } else {
            box.append(text);
        }
    }
}

export const LocalAnswer = GObject.registerClass(
class LocalAnswer extends Gtk.Box {
    _init(send, {changed, onWebStarted}) {
        super._init({orientation: Gtk.Orientation.VERTICAL, spacing: 12});
        this._send = send;
        this._changed = changed;
        this._onWebStarted = onWebStarted;
        this._settings = localModelSettings(extensionRoot);
        this._turns = [];
        this._imageTurn = null;
        this._pending = this._webHandoff = null;
        this._handoff = null;
        this._webId = 0;
        this._active = false;
    }

    get busy() {
        return this._pending !== null;
    }

    get handoff() {
        return this._handoff;
    }

    handle(message) {
        if (message.stage) {
            if (this._webHandoff && message.handoff === this._handoff && message.id === this._webHandoff.id &&
                ['web-started', 'web-failed'].includes(message.stage)) {
                this._setWebHandoff(null);
                if (message.stage === 'web-started')
                    this._onWebStarted();
            }
            return;
        }
        if (message.provider !== 'local' || typeof message.text !== 'string' || !Array.isArray(message.images))
            return;
        let images;
        try {
            images = message.images.slice(0, LOCAL_IMAGE_LIMIT).map(path => selectionFile(path).load_bytes(null)[0]);
        } finally {
            removeSelections(message.images);
        }
        this.deactivate();
        clear(this);
        this._turns = [];
        this._active = true;
        this._handoff = message.handoff;
        this._stage('opened', {provider: 'local'});
        this._askQuestion(message.text, message.private !== false, images);
    }

    submit(text, isPrivate) {
        if (this._active && text && !this.busy)
            this._askQuestion(text, isPrivate);
    }

    stop() {
        this._stop(true);
    }

    deactivate() {
        this._active = false;
        this._stop(false);
        this._setWebHandoff(null);
        for (const turn of this._turns) {
            if (turn.retry)
                turn.retry.sensitive = false;
        }
        if (this._imageTurn)
            delete this._imageTurn.images;
        this._imageTurn = null;
    }

    _stage(stage, fields = {}) {
        this._send({stage, handoff: this._handoff, ...fields});
    }

    _copy(text) {
        this.get_display().get_clipboard().set(text);
    }

    _setWebHandoff(handoff) {
        this._webHandoff = handoff;
        for (const turn of this._turns) {
            if (turn.askInstead)
                turn.askInstead.sensitive = this._active && !handoff;
        }
    }

    _askInstead(provider, turn) {
        if (!this._active || this._webHandoff)
            return;
        const images = [];
        const id = ++this._webId;
        const source = this._imageTurn ? this._imageTurn.images : [];
        this._setWebHandoff({id});
        try {
            if (source.length) {
                const directory = selectionDirectory();
                for (const bytes of source) {
                    const file = directory.get_child(`magic-pointer-${GLib.uuid_string_random()}.png`);
                    const output = file.create(Gio.FileCreateFlags.PRIVATE, null);
                    images.push(file.get_path());
                    try {
                        output.write_all(bytes.get_data(), null);
                    } finally {
                        output.close(null);
                    }
                }
            }
            this._stage('ask-instead', {provider, text: turn.question, images, id, private: turn.private});
        } catch (error) {
            this._setWebHandoff(null);
            removeSelections(images);
            console.warn(`Glint selection: ${error.message}`);
        }
    }

    _retry(turn, primary) {
        const button = answerButton('Try again', primary, () => {
            if (this._active && !this.busy && this._turns.at(-1) === turn)
                void this._run(turn);
        }, primary ? null : 'view-refresh-symbolic');
        button.sensitive = this._active && this._turns.at(-1) === turn;
        turn.retry = button;
        return button;
    }

    _copyButton(text) {
        return answerButton('Copy', false, () => this._copy(text), 'edit-copy-symbolic');
    }

    _appendActions(turn) {
        const actions = actionRow();
        if (turn.answer)
            actions.insert(unwrapLabels(this._copyButton(turn.answer)), -1);
        actions.insert(unwrapLabels(this._retry(turn, false)), -1);

        const askInstead = new Gtk.MenuButton({sensitive: this._active && !this._webHandoff});
        const trigger = new Gtk.Box({spacing: 4});
        trigger.append(new Gtk.Label({label: 'Ask instead'}));
        trigger.append(new Gtk.Image({icon_name: 'pan-down-symbolic', pixel_size: 12}));
        askInstead.child = trigger;
        askInstead.update_property([Gtk.AccessibleProperty.LABEL], ['Ask instead']);
        const menu = column(2);
        const popover = new Gtk.Popover({child: menu, has_arrow: false});
        for (const provider of WEB_ASSISTANTS) {
            const content = new Gtk.Box({spacing: 8});
            content.append(mark(assistantIcon(provider), 18));
            content.append(label(`Ask ${provider.name} instead`));
            const button = new Gtk.Button({child: content, css_classes: ['flat']});
            button.connect('clicked', () => {
                popover.popdown();
                this._askInstead(provider.id, turn);
            });
            menu.append(button);
        }
        askInstead.popover = popover;
        turn.askInstead = askInstead;
        actions.insert(askInstead, -1);
        turn.reply.append(actions);
    }

    _card(icon, title, subtitle) {
        const card = column(10);
        card.add_css_class('answer-card');
        const header = new Gtk.Box({spacing: 12});
        const badge = new Gtk.Image({icon_name: icon, pixel_size: 18, valign: Gtk.Align.START});
        badge.add_css_class('local-answer-badge');
        header.append(badge);
        const text = column(2);
        text.hexpand = true;
        text.append(label(title, 'local-answer-card-title'));
        if (subtitle) {
            const detail = label(subtitle, 'local-answer-caption');
            detail.add_css_class('dim-label');
            text.append(detail);
        }
        header.append(text);
        card.append(header);
        return card;
    }

    _showFailure(turn, code) {
        const [title, description] = FAILURES[code] ?? FAILURES.interrupted;
        const card = this._card('dialog-warning-symbolic', title, description);
        const actions = actionRow();
        actions.insert(this._retry(turn, true), -1);
        if (['no-server', 'no-model', 'no-vision', 'unsupported'].includes(code)) {
            const settings = answerButton('Open Settings', false,
                () => this._stage('settings'));
            actions.insert(settings, -1);
        }
        card.append(actions);
        turn.reply.append(card);
    }

    _stop(user) {
        const pending = this._pending;
        if (pending) {
            this._pending = null;
            pending.cancellable.cancel();
            if (pending.paint)
                GLib.source_remove(pending.paint);
            this._finishTurn(pending, '', true);
            if (user && PROBING)
                this._stage('answer-stopped');
        }
        this._changed();
    }

    _finishTurn(pending, failure, stopped = false) {
        const {turn} = pending;
        renderLocalText(turn.reply, turn.answer);
        if (failure) {
            this._showFailure(turn, failure);
        } else if (turn.answer) {
            turn.complete = true;
            const location = turn.server.loopback ? 'this computer' : turn.server.host;
            turn.reply.append(credit('icons/assistants/local.svg', `${turn.modelName} · on ${location}`));
            this._appendActions(turn);
        } else if (stopped) {
            const actions = actionRow();
            actions.insert(this._retry(turn, true), -1);
            turn.reply.append(actions);
        }
    }

    async _run(turn) {
        turn.answer = '';
        turn.complete = false;
        turn.retry = turn.askInstead = null;
        clear(turn.reply);
        const thinking = new Gtk.Box({spacing: 8, halign: Gtk.Align.START});
        thinking.append(new Gtk.Spinner({spinning: true}));
        thinking.append(label('Your local model is answering', 'local-answer-caption'));
        thinking.add_css_class('dim-label');
        turn.reply.append(thinking);
        const live = label('', 'local-answer-text', true);
        const pending = {turn, cancellable: new Gio.Cancellable(), paint: 0};
        const {cancellable} = pending;
        this._pending = pending;
        this._changed();
        let failure = '';
        try {
            const {server, models} = await checkLocalModels(this._settings, cancellable);
            if (this._pending !== pending)
                return;
            const messages = [{role: 'system', content: GLINT_PROMPT}];
            for (const previous of this._turns) {
                if (previous === turn || previous.complete || previous === this._turns[0] || previous === this._imageTurn) {
                    messages.push({role: 'user', content: previous.question,
                        ...(previous.images ? {images: previous.images} : {})});
                }
                if (previous === turn)
                    break;
                if (previous.complete)
                    messages.push({role: 'assistant', content: previous.answer});
            }
            turn.server = server;
            const selectModel = ({vision}) => {
                const model = pickModel(models, {vision,
                    name: this._settings.get_string('local-model-name')});
                turn.modelName = model.title ?? model.id;
                return model;
            };
            const onDelta = text => {
                if (this._pending !== pending)
                    return;
                turn.answer += text;
                if (!pending.paint) {
                    pending.paint = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 40, () => {
                        pending.paint = 0;
                        if (!live.get_parent()) {
                            turn.reply.remove(thinking);
                            turn.reply.append(live);
                        }
                        live.label = turn.answer;
                        return GLib.SOURCE_REMOVE;
                    });
                }
            };
            const answer = await ask({server, messages, selectModel, cancellable, onDelta});
            if (this._pending === pending)
                turn.answer = answer;
        } catch (error) {
            failure = error.code ?? 'interrupted';
            if (!error.code)
                console.warn(`Glint local model: ${error.message}`);
        } finally {
            if (this._pending === pending) {
                this._pending = null;
                if (pending.paint)
                    GLib.source_remove(pending.paint);
                this._finishTurn(pending, failure);
                this._changed();
                if (PROBING)
                    this._stage('answer', {error: failure, text: turn.answer});
            }
        }
    }

    _askQuestion(question, isPrivate, images = []) {
        const previous = this._turns.at(-1);
        if (previous?.retry)
            hideAction(previous.retry);
        const group = column(8);
        group.add_css_class('local-answer-question');
        if (images.length) {
            const flow = new Gtk.FlowBox({selection_mode: Gtk.SelectionMode.NONE, row_spacing: 4, column_spacing: 4,
                max_children_per_line: 3, halign: Gtk.Align.END});
            for (const image of images) {
                try {
                    flow.insert(selectionThumbnail(image), -1);
                } catch (error) {
                    console.warn(`Glint selection thumbnail: ${error.message}`);
                }
            }
            group.append(flow);
        }
        group.append(createUserBubbleRow(question));
        const reply = column(8);
        this.append(group);
        this.append(reply);
        const pictured = images.length > 0 || this._imageTurn !== null;
        const turn = {question, reply, private: isPrivate || pictured, answer: '', complete: false};
        if (images.length) {
            turn.images = images;
            this._imageTurn = turn;
        }
        this._turns.push(turn);
        void this._run(turn);
    }
});
