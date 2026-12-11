#!/usr/bin/gjs -m
import Adw from 'gi://Adw?version=1';
import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';
import GLib from 'gi://GLib';
import Graphene from 'gi://Graphene';
import Gtk from 'gi://Gtk?version=4.0';
import Pango from 'gi://Pango';

import {WEB_ASSISTANTS} from './lib/assistants.js';
import {ask, checkLocalModels, pickModel} from './lib/localModel.js';
import {LOCAL_APPLICATION_ID, LOCAL_IMAGE_LIMIT, localModelSettings,
    removeSelections, selectionDirectory, selectionFile} from './lib/localModelHandoff.js';
import {parseMarkdown} from './lib/miniMarkdown.js';

const SYSTEM_PROMPT = 'You answer questions about what the user selected on their screen. Be brief and direct.';
const FAILURES = {
    'no-server': ["Your local model isn't running", 'Start Ollama, LM Studio or a llama.cpp server, then try again'],
    'no-model': ['No local model found', 'Download a model in your model server'],
    'no-vision': ['No model that can read images', 'Download a vision model in your model server'],
    interrupted: ['The answer stopped', 'Your model server closed the connection'],
};
const TAGS = {bold: 'b', italic: 'i', code: 'tt'};
const PROBING = GLib.getenv('PROBE_MODE') !== null;

GLib.set_application_name('Glint');

const app = new Adw.Application({application_id: LOCAL_APPLICATION_ID, flags: Gio.ApplicationFlags.NON_UNIQUE});
const input = new Gio.DataInputStream({base_stream: new GioUnix.InputStream({fd: 0, close_fd: false})});
const reading = new Gio.Cancellable();
let record = null;
let settings;
let webHandoff = 0;

function send(message) {
    print(JSON.stringify(message));
}

function label(text, selectable = false) {
    return new Gtk.Label({label: text, selectable, wrap: true, wrap_mode: Pango.WrapMode.WORD_CHAR,
        xalign: 0, max_width_chars: 42});
}

function clear(box) {
    while (box.get_first_child())
        box.remove(box.get_first_child());
}

function copy(text) {
    record.window.get_display().get_clipboard().set(text);
}

function renderAnswer(box, answer) {
    clear(box);
    for (const block of parseMarkdown(answer)) {
        if (block.type === 'code') {
            const code = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing: 4});
            code.add_css_class('card');
            const button = new Gtk.Button({label: 'Copy', halign: Gtk.Align.END});
            button.add_css_class('flat');
            button.connect('clicked', () => copy(block.text));
            code.append(button);
            const text = new Gtk.Label({label: block.text, selectable: true, xalign: 0,
                margin_start: 12, margin_end: 12, margin_bottom: 8});
            text.add_css_class('monospace');
            const scroll = new Gtk.ScrolledWindow({hscrollbar_policy: Gtk.PolicyType.AUTOMATIC,
                vscrollbar_policy: Gtk.PolicyType.NEVER});
            scroll.set_child(text);
            code.append(scroll);
            box.append(code);
        } else {
            const markup = block.tokens.map(token => {
                const literal = GLib.markup_escape_text(token.text, -1);
                const tag = TAGS[token.style];
                return tag ? `<${tag}>${literal}</${tag}>` : literal;
            }).join('');
            const text = label('', true);
            text.set_markup(block.type === 'heading' ? `<b>${markup}</b>` : markup);
            if (block.type === 'item') {
                const item = new Gtk.Box({spacing: 8, margin_start: 8});
                item.append(new Gtk.Label({label: block.marker, width_chars: 2, xalign: 1,
                    valign: Gtk.Align.BASELINE_FILL}));
                text.valign = Gtk.Align.BASELINE_FILL;
                item.append(text);
                box.append(item);
            } else {
                box.append(text);
            }
        }
    }
}

function setWebHandoff(record, handoff) {
    record.webHandoff = handoff;
    for (const turn of record.turns) {
        if (turn.askInstead)
            turn.askInstead.sensitive = !handoff;
    }
}

function askInstead(provider, turn) {
    if (record.webHandoff)
        return;
    const paths = [];
    const id = ++webHandoff;
    setWebHandoff(record, {id, turn});
    try {
        const directory = selectionDirectory();
        for (const bytes of record.images) {
            const file = directory.get_child(`magic-pointer-${GLib.uuid_string_random()}.png`);
            const output = file.create(Gio.FileCreateFlags.PRIVATE, null);
            paths.push(file.get_path());
            try {
                output.write_all(bytes.get_data(), null);
            } finally {
                output.close(null);
            }
        }
        send({stage: 'ask-instead', provider, text: turn.question, images: paths, id});
    } catch (error) {
        setWebHandoff(record, null);
        removeSelections(paths);
        console.warn(`Glint selection: ${error.message}`);
    }
}

function appendActions(turn, retry = false) {
    const actions = new Gtk.Box({spacing: 8, halign: Gtk.Align.START});
    if (retry) {
        const button = turn.retry = new Gtk.Button({label: 'Try again'});
        button.add_css_class('suggested-action');
        button.connect('clicked', () => {
            if (!record.pending && record.turns.at(-1) === turn)
                run(turn);
        });
        actions.append(button);
    }
    const menu = new Gio.Menu();
    const group = new Gio.SimpleActionGroup();
    for (const provider of WEB_ASSISTANTS) {
        menu.append(`Ask ${provider.name} instead`, `instead.${provider.id}`);
        const action = new Gio.SimpleAction({name: provider.id});
        action.connect('activate', () => askInstead(provider.id, turn));
        group.add_action(action);
    }
    actions.insert_action_group('instead', group);
    turn.askInstead = new Gtk.MenuButton({label: 'Ask instead', menu_model: menu, sensitive: !record.webHandoff});
    actions.append(turn.askInstead);
    turn.reply.append(actions);
}

function showFailure(turn, code) {
    const [title, description] = FAILURES[code] ?? FAILURES.interrupted;
    const heading = new Gtk.Box({spacing: 8});
    heading.append(new Gtk.Image({icon_name: 'dialog-warning-symbolic',
        accessible_role: Gtk.AccessibleRole.PRESENTATION}));
    const text = label(title);
    text.add_css_class('heading');
    heading.append(text);
    const detail = label(description);
    detail.add_css_class('dim-label');
    turn.reply.append(heading);
    turn.reply.append(detail);
    appendActions(turn, true);
}

function syncControls(record) {
    const running = Boolean(record.pending);
    record.entry.sensitive = !running;
    record.send.visible = !running;
    record.send.sensitive = Boolean(record.entry.text.trim());
    record.stop.visible = running;
    record.copy.enabled = Boolean(record.turns.some(turn => turn.answer));
}

function stop(record, user = false) {
    const pending = record.pending;
    if (!pending)
        return;
    record.pending = null;
    pending.cancellable.cancel();
    if (pending.paint)
        GLib.source_remove(pending.paint);
    if (user) {
        const {turn} = pending;
        renderAnswer(turn.reply, turn.answer);
        if (turn.answer)
            turn.complete = true;
        appendActions(turn, !turn.complete);
        syncControls(record);
        record.entry.grab_focus();
        if (PROBING)
            send({stage: 'answer-stopped'});
    }
}

async function run(turn) {
    const window = record;
    stop(window);
    window.follow = true;
    turn.answer = '';
    turn.complete = false;
    turn.retry = null;
    turn.askInstead = null;
    clear(turn.reply);
    const thinking = new Gtk.Box({spacing: 8, halign: Gtk.Align.START});
    thinking.append(new Gtk.Spinner({spinning: true}));
    thinking.append(label('Thinking…'));
    turn.reply.append(thinking);
    const live = label('', true);
    const pending = {turn, cancellable: new Gio.Cancellable(), paint: 0};
    const {cancellable} = pending;
    window.pending = pending;
    syncControls(window);
    let failure = '';
    try {
        const {server, models} = await checkLocalModels(settings, cancellable);
        const model = pickModel(models, {vision: window.images.length > 0, name: settings.get_string('local-model-name')});
        if (window.pending !== pending)
            return;
        window.title.subtitle = model.id;
        const messages = [{role: 'system', content: SYSTEM_PROMPT}];
        for (const previous of window.turns) {
            if (previous === turn || previous.complete || previous === window.turns[0])
                messages.push({role: 'user', content: previous.question});
            if (previous.complete)
                messages.push({role: 'assistant', content: previous.answer});
            if (previous === turn)
                break;
        }
        turn.answer = await ask({server, model, messages, images: window.images, cancellable, onDelta: text => {
            if (window.pending !== pending)
                return;
            turn.answer += text;
            if (!pending.paint) {
                pending.paint = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 40, () => {
                    pending.paint = 0;
                    if (thinking.get_parent()) {
                        turn.reply.remove(thinking);
                        turn.reply.append(live);
                    }
                    live.label = turn.answer;
                    return GLib.SOURCE_REMOVE;
                });
            }
        }});
        turn.complete = true;
    } catch (error) {
        failure = error.code ?? 'interrupted';
        if (!error.code)
            console.warn(`Glint local model: ${error.message}`);
    } finally {
        if (window.pending === pending) {
            window.pending = null;
            if (pending.paint)
                GLib.source_remove(pending.paint);
            renderAnswer(turn.reply, turn.answer);
            if (failure)
                showFailure(turn, failure);
            else
                appendActions(turn);
            syncControls(window);
            window.entry.grab_focus();
            if (PROBING)
                send({stage: 'answer', error: failure, text: turn.answer});
        }
    }
}

function askQuestion(record, question, thumbnails = []) {
    const previous = record.turns.at(-1);
    if (previous?.retry)
        previous.retry.visible = false;
    record.follow = true;
    const group = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing: 8, halign: Gtk.Align.END});
    group.add_css_class('question');
    if (thumbnails.length) {
        const flow = new Gtk.FlowBox({selection_mode: Gtk.SelectionMode.NONE, row_spacing: 4, column_spacing: 4,
            max_children_per_line: 4, halign: Gtk.Align.END});
        for (const bytes of thumbnails) {
            try {
                const texture = Gdk.Texture.new_from_bytes(bytes);
                const width = texture.get_width(), height = texture.get_height();
                const scale = Math.min(64 / width, 58 / height);
                const bounds = new Graphene.Rect();
                bounds.init(0, 0, Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)));
                const snapshot = new Gtk.Snapshot();
                snapshot.append_texture(texture, bounds);
                const picture = new Gtk.Picture({paintable: snapshot.to_paintable(null), width_request: 64,
                    height_request: 58, content_fit: Gtk.ContentFit.CONTAIN, alternative_text: 'Selection'});
                flow.insert(picture, -1);
            } catch (error) {
                console.warn(`Glint selection thumbnail: ${error.message}`);
            }
        }
        group.append(flow);
    }
    group.append(label(question, true));
    record.thread.append(group);
    const reply = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing: 8, hexpand: true});
    record.thread.append(reply);
    const turn = {question, reply, answer: '', complete: false};
    record.turns.push(turn);
    run(turn);
}

function reset(record) {
    stop(record);
    record.images = [];
    record.turns = [];
    record.title.subtitle = '';
    record.follow = true;
    record.entry.text = '';
    clear(record.thread);
    syncControls(record);
    record.entry.grab_focus();
}

function createWindow() {
    const window = new Adw.ApplicationWindow({application: app, title: 'Glint',
        default_width: 420, default_height: 560, resizable: true});
    const title = new Adw.WindowTitle({title: 'Glint'});
    const header = new Adw.HeaderBar({title_widget: title});
    const menu = new Gio.Menu();
    menu.append('Copy answer', 'win.copy-answer');
    menu.append('New question', 'win.new-question');
    menu.append('Glint settings', 'win.settings');
    header.pack_end(new Gtk.MenuButton({icon_name: 'open-menu-symbolic', tooltip_text: 'Menu', menu_model: menu}));

    const thread = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing: 16, margin_start: 16,
        margin_end: 16, margin_top: 16, margin_bottom: 16});
    const scroll = new Gtk.ScrolledWindow({vexpand: true, hscrollbar_policy: Gtk.PolicyType.NEVER});
    scroll.set_child(thread);
    const entry = new Gtk.Entry({placeholder_text: 'Ask a follow-up', hexpand: true});
    entry.update_property([Gtk.AccessibleProperty.LABEL], ['Ask a follow-up']);
    const sendButton = new Gtk.Button({label: 'Send'});
    const stopButton = new Gtk.Button({label: 'Stop', visible: false});
    sendButton.add_css_class('suggested-action');
    const controls = new Gtk.Box({spacing: 8, margin_start: 12, margin_end: 12, margin_top: 8, margin_bottom: 12});
    controls.append(entry);
    controls.append(sendButton);
    controls.append(stopButton);
    const content = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL});
    content.append(header);
    content.append(scroll);
    content.append(controls);
    window.content = content;
    const copyAction = new Gio.SimpleAction({name: 'copy-answer', enabled: false});
    const current = {window, title, thread, entry, send: sendButton, stop: stopButton, copy: copyAction,
        follow: true, images: [], turns: [], pending: null, webHandoff: null};
    const actionGroup = new Gio.SimpleActionGroup();
    copyAction.connect('activate', () => copy(current.turns.findLast(turn => turn.answer).answer));
    actionGroup.add_action(copyAction);
    for (const [name, callback] of [['new-question', () => reset(current)], ['settings', () => send({stage: 'settings'})]]) {
        const action = new Gio.SimpleAction({name});
        action.connect('activate', callback);
        actionGroup.add_action(action);
    }
    window.insert_action_group('win', actionGroup);
    const keys = new Gtk.EventControllerKey();
    keys.connect('key-pressed', (_controller, keyval) => {
        if (keyval !== Gdk.KEY_Escape)
            return false;
        window.close();
        return true;
    });
    window.add_controller(keys);
    const submit = () => {
        const question = entry.text.trim();
        if (question && !current.pending) {
            entry.text = '';
            askQuestion(current, question);
        }
    };
    entry.connect('changed', () => syncControls(current));
    entry.connect('activate', submit);
    sendButton.connect('clicked', submit);
    stopButton.connect('clicked', () => stop(current, true));
    window.connect('close-request', () => {
        stop(current);
        current.turns = [];
        current.images = [];
        record = null;
        app.quit();
        return false;
    });

    const adjustment = scroll.vadjustment;
    const bottom = () => Math.max(adjustment.lower, adjustment.upper - adjustment.page_size);
    adjustment.connect('changed', () => {
        if (!current.follow)
            return;
        // The viewport is allocating, and would paint the old position. Scroll on the next frame.
        scroll.add_tick_callback(() => {
            if (current.follow)
                adjustment.value = bottom();
            return GLib.SOURCE_REMOVE;
        });
    });
    adjustment.connect('value-changed', () => current.follow = adjustment.value >= bottom() - 2);
    return current;
}

function handOff(request) {
    if (request.stage === 'web-started' || request.stage === 'web-failed') {
        if (record?.webHandoff && request.id === record.webHandoff.id) {
            const {turn} = record.webHandoff;
            setWebHandoff(record, null);
            if (request.stage === 'web-started' && record.turns.includes(turn))
                record.window.close();
        }
        return;
    }
    if (PROBING && record && request.probeAction) {
        if (request.probeAction === 'follow-up') {
            record.entry.text = request.text;
            record.entry.emit('activate');
        } else if (request.probeAction === 'stop') {
            record.stop.emit('clicked');
        }
        return;
    }
    if (request.provider !== 'local' || typeof request.text !== 'string' || !Array.isArray(request.images))
        return;
    let images;
    try {
        images = request.images.slice(0, LOCAL_IMAGE_LIMIT).map(path => selectionFile(path).load_bytes(null)[0]);
    } finally {
        removeSelections(request.images);
    }
    record ??= createWindow();
    reset(record);
    record.images = images;
    record.window.present();
    send({stage: 'opened', provider: 'local', handoff: request.handoff});
    askQuestion(record, request.text, record.images);
}

function read() {
    input.read_line_async(GLib.PRIORITY_DEFAULT, reading, (stream, result) => {
        let line;
        try {
            [line] = stream.read_line_finish_utf8(result);
        } catch {
            app.quit();
            return;
        }
        if (line === null) {
            app.quit();
            return;
        }
        let request;
        try {
            request = JSON.parse(line);
            handOff(request);
        } catch (error) {
            console.warn(`Glint local window: ${error.message}`);
            if (request?.handoff)
                send({stage: 'failed', handoff: request.handoff, provider: 'local'});
        }
        read();
    });
}

app.connect('activate', () => {});
app.connect('startup', () => {
    app.hold();
    settings = localModelSettings(Gio.File.new_for_uri(import.meta.url).get_parent());
    const css = new Gtk.CssProvider();
    css.load_from_string('.question { padding: 10px 12px; border-radius: 14px; background: var(--accent-bg-color); color: var(--accent-fg-color); }');
    Gtk.StyleContext.add_provider_for_display(Gdk.Display.get_default(), css, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION);
    send({engine: 'local'});
    read();
});
app.connect('shutdown', () => {
    reading.cancel();
    if (record) {
        stop(record);
        record.window.destroy();
        record = null;
    }
});
if (typeof app.runAsync === 'function')
    await app.runAsync([]);
else
    app.run([]);
