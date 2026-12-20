#!/usr/bin/gjs -m
import Adw from 'gi://Adw?version=1';
import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';

import {checkLocalModels, DOWNLOAD_MODEL_HINT} from './lib/localModel.js';
import {LOCAL_APPLICATION_ID, localModelSettings} from './lib/localModelHandoff.js';
import {InputPrivacy} from './local-answer/inputPrivacy.js';
import {answerButton, createAnswerField, followAnswerScroll, trackAnswerKey} from './local-answer/answer.js';
import {LocalAnswer, syncLocalSend} from './local-answer/view.js';
import {installAnswerStyle} from './local-answer/style.js';

GLib.set_application_name('On this computer');

const root = Gio.File.new_for_uri(import.meta.url).get_parent();
const app = new Adw.Application({application_id: LOCAL_APPLICATION_ID, flags: Gio.ApplicationFlags.NON_UNIQUE});
const input = new Gio.DataInputStream({base_stream: new GioUnix.InputStream({fd: 0, close_fd: false})});
const reading = new Gio.Cancellable();
const send = message => print(JSON.stringify(message));
const PROBING = GLib.getenv('PROBE_MODE') !== null;
let host = null;

function createWindow(openHandoff) {
    const window = new Adw.ApplicationWindow({application: app, title: 'On this computer', default_width: 420, default_height: 520});
    const header = new Adw.HeaderBar();
    const menu = new Gio.Menu();
    menu.append('Glint settings', 'win.settings');
    header.pack_end(new Gtk.MenuButton({icon_name: 'open-menu-symbolic', tooltip_text: 'Menu', menu_model: menu}));
    const settings = new Gio.SimpleAction({name: 'settings'});
    settings.connect('activate', () => send({stage: 'glint-settings'}));
    window.add_action(settings);

    const entry = new Gtk.Entry({placeholder_text: 'Ask a question', hexpand: true});
    entry.add_css_class('answer-entry');
    entry.update_property([Gtk.AccessibleProperty.LABEL], ['Ask a question']);
    const button = new Gtk.Button({css_classes: ['circular', 'suggested-action', 'local-answer-send']});
    const sync = () => {
        entry.editable = !view.busy;
        syncLocalSend(button, view.busy, Boolean(entry.text.trim()));
    };
    const privacy = new InputPrivacy();
    const keys = new Gtk.EventControllerKey({propagation_phase: Gtk.PropagationPhase.CAPTURE});
    keys.connect('key-pressed', (_keys, key, _code, state) => {
        if (key === Gdk.KEY_Escape) {
            if (view.busy) {
                view.stop();
                return true;
            }
            window.close();
            return true;
        }
        trackAnswerKey(privacy, key, state);
        return false;
    });
    window.add_controller(keys);
    entry.get_delegate().connect('paste-clipboard', () => privacy.key(null));

    const view = new LocalAnswer(send, {changed: sync, onWebStarted: () => window.close()});
    view.margin_start = view.margin_end = view.margin_top = view.margin_bottom = 16;
    const scroll = new Gtk.ScrolledWindow({child: view, vexpand: true, hscrollbar_policy: Gtk.PolicyType.NEVER});
    const readiness = openHandoff === null ? null : new Gio.Cancellable();
    let status = null;
    const showStatus = title => {
        if (readiness.is_cancelled())
            return;
        status = view._card('dialog-warning-symbolic', title, DOWNLOAD_MODEL_HINT);
        const button = answerButton('Open Settings', false, () => send({stage: 'settings'}));
        button.halign = Gtk.Align.START;
        status.append(button);
        view.append(status);
    };
    if (readiness) {
        checkLocalModels(localModelSettings(root), readiness).then(({models}) => {
            if (!models.length)
                showStatus('No local model found');
        }, () => showStatus("Your local model isn't running"));
    }
    const clearStatus = () => {
        readiness?.cancel();
        if (status)
            view.remove(status);
        status = null;
    };
    let follow = true;
    let closed = false;
    const unfollow = followAnswerScroll(scroll, () => follow && !closed, next => follow = next);

    const submit = () => {
        const question = entry.text.trim();
        if (!question || view.busy)
            return;
        const isPrivate = privacy.private;
        entry.text = '';
        follow = true;
        if (openHandoff === null) {
            view.submit(question, isPrivate);
        } else {
            ask({provider: 'local', text: question, images: [], private: isPrivate, handoff: openHandoff});
        }
    };
    const ask = request => {
        clearStatus();
        openHandoff = null;
        view.handle(request);
    };
    entry.connect('activate', submit);
    entry.connect('changed', () => {
        privacy.changed(entry.text);
        sync();
    });
    button.connect('clicked', () => view.busy ? view.stop() : submit());
    const toolbar = new Adw.ToolbarView({content: scroll});
    toolbar.add_top_bar(header);
    toolbar.add_bottom_bar(createAnswerField(entry, button));
    window.content = toolbar;

    const cleanup = () => {
        closed = true;
        clearStatus();
        unfollow();
        view.deactivate();
        privacy.destroy();
    };
    window.connect('close-request', () => {
        cleanup();
        host = null;
        app.quit();
        return false;
    });
    sync();
    return {window, view, entry, button, ask, cleanup};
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
            if (PROBING && host && request.probeAction === 'follow-up') {
                host.entry.text = request.text;
                host.entry.emit('activate');
            } else if (PROBING && host && request.probeAction === 'stop') {
                host.button.emit('clicked');
            } else if (request.stage) {
                if (host)
                    host.view.handle({...request, handoff: request.handoff ?? host.view.handoff});
            } else if (request.provider === 'local') {
                host ??= createWindow(request.openOnly ? request.handoff : null);
                host.window.present();
                if (request.openOnly)
                    send({stage: 'opened', handoff: request.handoff, provider: 'local'});
                else
                    host.ask(request);
                host.entry.grab_focus();
            }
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
    const display = Gdk.Display.get_default();
    Gtk.IconTheme.get_for_display(display).add_search_path(root.get_child('icons').get_path());
    installAnswerStyle(display);
    send({engine: 'local', pid: new Gio.Credentials().get_unix_pid()});
    read();
});
app.connect('shutdown', () => {
    reading.cancel();
    if (host) {
        host.cleanup();
        host.window.destroy();
        host = null;
    }
});
if (typeof app.runAsync === 'function')
    await app.runAsync([]);
else
    app.run([]);
