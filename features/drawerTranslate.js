import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {Spinner} from 'resource:///org/gnome/shell/ui/animation.js';

import {stableTree} from '../lib/a11y.js';
import {complete, findServer, listModels, loopbackModelReady, pickModel} from '../lib/localModel.js';
import {wholeLineHeight} from '../lib/textLayout.js';
import {voiceDownloadMessage, voicePack, voiceProgressMessage, VOICE_ERRORS} from '../lib/translationVoice.js';
import {cleanTranslation, dictatedTranslation, googleTranslateUrl, parseTranslateQuery, translateRequest,
    uiTranslateTarget} from '../lib/translateQuery.js';
import {previewText} from '../lib/widgets/localWidget.js';

const HEADLINE_LINES = 6;

const TranslateButton = GObject.registerClass(
class TranslateButton extends St.Button {
    vfunc_get_preferred_height(width) {
        // StViewport needs the full wrapped height as the minimum, too.
        const node = this.get_theme_node();
        const [, contentHeight] = this.get_child().get_preferred_height(node.adjust_for_width(width));
        const [, height] = node.adjust_preferred_height(contentHeight, contentHeight);
        return [height, height];
    }
});

export class DrawerTranslate {
    constructor(settings, path, voice) {
        this._settings = settings;
        this._path = path;
        this.voice = voice;
        this._timeoutId = 0;
        this._cancellable = null;
        this.answer = null;
        this.copyWhenReady = false;
    }

    search(query, heard, canRunModel, render) {
        this.heard = heard;
        const dictated = heard && dictatedTranslation(heard.text, heard.language);
        const parsed = dictated || parseTranslateQuery(query, {fallbackTarget: uiTranslateTarget()});
        if (!parsed)
            return false;
        this.query = parsed;
        this.card = loopbackModelReady(this._settings);
        this.needsSetup = !this.card && canRunModel && !this._settings.get_string('local-model-name').trim() &&
            !this._settings.get_string('local-model-server').trim();
        if (this.card) {
            this._timeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 300, () => {
                this._timeoutId = 0;
                this._search(render).catch(logError);
                return GLib.SOURCE_REMOVE;
            });
        }
        return true;
    }

    async _search(render) {
        const cancellable = this._cancellable = new Gio.Cancellable();
        let answer = null;
        try {
            answer = cleanTranslation(await this._translate(cancellable));
        } catch {
            // A failed or timed-out request leaves the browser action available.
        }
        if (cancellable.is_cancelled())
            return;
        this._cancellable = null;
        this.answer = answer;
        this.card = Boolean(answer);
        render();
    }

    async _translate(cancellable) {
        const server = await findServer(this._settings, cancellable, {loopbackOnly: true});
        const models = await listModels(server, cancellable);
        const model = pickModel(models, {name: this._settings.get_string('local-model-name')});
        const {text, target} = this.query;
        return complete({server, model, ...translateRequest(text, target),
            seconds: 60, cancellable, onlineAllowed: () => false});
    }

    cancel() {
        if (this._timeoutId)
            GLib.source_remove(this._timeoutId);
        this._timeoutId = 0;
        this._cancellable?.cancel();
        this._cancellable = null;
        this.voice.cancelSearch();
    }

    icon(name = 'andromeda-translate-symbolic') {
        return new St.Bin({
            style_class: 'andromeda-drawer-result-icon andromeda-drawer-symbolic-icon',
            y_align: Clutter.ActorAlign.CENTER, clip_to_allocation: true,
            child: new St.Icon({gicon: Gio.icon_new_for_string(`${this._path}/icons/${name}.svg`),
                icon_size: 24}),
        });
    }

    open() {
        const {text, target, source} = this.query;
        Gio.AppInfo.launch_default_for_uri(googleTranslateUrl(text, target.code, source?.code),
            global.create_app_launch_context(global.get_current_time(), -1));
    }

    row(wireButton) {
        const {text, target} = this.query;
        const chars = [...text];
        const short = chars.length > 40 ? `${chars.slice(0, 40).join('')}…` : text;
        return this._row(wireButton, `Translate “${short}” to ${target.name}`,
            'Opens Google Translate in your browser', this.icon(), () => this.open(), true);
    }

    setupRow(wireButton, openSettings) {
        return this._row(wireButton, 'Translate without the browser',
            'Set up a local model in Settings. What you translate stays on this computer',
            this.icon('andromeda-settings-symbolic'), openSettings);
    }

    _row(wireButton, title, subtitle, icon, activate, opensBrowser = false) {
        const box = new St.BoxLayout({style_class: 'andromeda-drawer-result-content', x_expand: true});
        box.add_child(icon);
        const labels = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, x_expand: true,
            y_align: Clutter.ActorAlign.CENTER});
        labels.add_child(wrapped(title, ''));
        labels.add_child(wrapped(subtitle, 'andromeda-drawer-subtitle'));
        box.add_child(labels);
        if (opensBrowser) {
            box.add_child(new St.Icon({gicon: Gio.icon_new_for_string(`${this._path}/icons/andromeda-open-symbolic.svg`),
                icon_size: 20, y_align: Clutter.ActorAlign.CENTER, style_class: 'andromeda-drawer-section-next'}));
        }
        const row = new TranslateButton({style_class: 'andromeda-drawer-result andromeda-drawer-translate-row',
            reactive: true, can_focus: true, track_hover: true, x_expand: true,
            request_mode: Clutter.RequestMode.HEIGHT_FOR_WIDTH, child: stableTree(box),
            accessible_name: `${title}, ${subtitle}`});
        wireButton(row, activate);
        return row;
    }
}

function wrapped(text, styleClass) {
    const label = new St.Label({text, style_class: styleClass});
    label.clutter_text.set({line_wrap: true, line_wrap_mode: Pango.WrapMode.WORD_CHAR, ellipsize: Pango.EllipsizeMode.NONE});
    return label;
}

const TranslationHeadline = GObject.registerClass(
class TranslationHeadline extends St.Label {
    _init(text, styleClass = 'andromeda-drawer-dictionary-word') {
        super._init({text, style_class: styleClass});
        const label = this.clutter_text;
        label.set({line_wrap: true, line_wrap_mode: Pango.WrapMode.WORD_CHAR, ellipsize: Pango.EllipsizeMode.END});
        if (!/[\r\n\u2028\u2029]/u.test(text))
            return;

        // Pango can drop whole paragraphs without an ellipsis. Measure the original text after
        // allocation so wrapped lines count toward the limit, even after a width or font change.
        let idle = 0;
        const queue = () => {
            idle ||= GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                idle = 0;
                const width = label.allocation.get_width();
                if (width > 0 && this.get_stage()) {
                    const preview = previewText(this, width, text, () => null, HEADLINE_LINES);
                    if (this.text !== preview)
                        this.text = preview;
                }
                return GLib.SOURCE_REMOVE;
            });
        };
        this.connect_after('style-changed', queue);
        label.connectObject('notify::width', queue, 'resource-scale-changed', queue, this);
        this.connect('destroy', () => {
            if (idle)
                GLib.source_remove(idle);
        });
    }

    vfunc_get_preferred_height(width) {
        const node = this.get_theme_node();
        const height = wholeLineHeight(this, node.adjust_for_width(width), Infinity, HEADLINE_LINES,
            Pango.WrapMode.WORD_CHAR, Pango.EllipsizeMode.END);
        return node.adjust_preferred_height(height, height);
    }
});

export const DrawerTranslateCard = GObject.registerClass(
class DrawerTranslateCard extends TranslateButton {
    _init(search, wireButton, current, changed) {
        const {text, target} = search.query;
        const {answer} = search;
        const headline = answer ? answer.translation : 'Translating…';
        const source = search.query.source ?? answer?.source;
        const languages = source ? `${source.name} → ${target.name}` : answer ? 'Translation' : target.name;
        super._init({
            style_class: 'andromeda-drawer-result andromeda-drawer-dictionary andromeda-drawer-translate',
            reactive: true, can_focus: true, track_hover: true, x_expand: true,
            request_mode: Clutter.RequestMode.HEIGHT_FOR_WIDTH,
            offscreen_redirect: Clutter.OffscreenRedirect.AUTOMATIC_FOR_OPACITY,
            accessible_name: answer?.reading ? `${headline}, ${answer.reading}, ${languages}` : `${headline}, ${languages}`,
        });
        this._copyTimeoutId = 0;
        const content = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL,
            x_expand: true, x_align: Clutter.ActorAlign.FILL});
        const header = new St.BoxLayout({style_class: 'andromeda-drawer-result-content'});
        header.add_child(search.icon());
        const title = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, x_expand: true,
            y_align: Clutter.ActorAlign.CENTER});
        title.add_child(new TranslationHeadline(headline));
        if (answer?.reading)
            title.add_child(new TranslationHeadline(answer.reading, 'andromeda-drawer-translate-reading'));
        title.add_child(wrapped(languages, 'andromeda-drawer-dictionary-ipa'));
        header.add_child(title);
        if (!answer) {
            const spinner = new Spinner(24);
            spinner.y_align = Clutter.ActorAlign.CENTER;
            header.add_child(spinner);
            spinner.play();
        }
        content.add_child(header);

        const body = new St.BoxLayout({style_class: 'andromeda-drawer-dictionary-part', orientation: Clutter.Orientation.VERTICAL});
        if (search.query.source) {
            body.add_child(new St.Label({text: `Heard ${source.name}`, x_align: Clutter.ActorAlign.START,
                style_class: 'andromeda-drawer-window-desk andromeda-drawer-heard'}));
        }
        body.add_child(wrapped(text, 'andromeda-drawer-dictionary-pos'));
        content.add_child(body);
        const buttons = new St.BoxLayout({style_class: 'andromeda-drawer-translate-actions'});
        const copyContent = new St.BoxLayout({style_class: 'andromeda-drawer-dictionary-copy-content'});
        copyContent.add_child(new St.Icon({icon_name: 'edit-copy-symbolic', icon_size: 18,
            y_align: Clutter.ActorAlign.CENTER}));
        const copyLabel = new St.Label({text: 'Copy', y_align: Clutter.ActorAlign.CENTER});
        copyContent.add_child(copyLabel);
        // Copy keeps its place while waiting, so the browser button doesn't move when the answer arrives.
        const ready = Boolean(answer);
        const copyButton = new St.Button({style_class: 'andromeda-drawer-dictionary-copy',
            reactive: ready, can_focus: ready, track_hover: ready, opacity: ready ? 255 : 97,
            accessible_name: 'Copy translation', child: copyContent});
        const open = new St.Button({style_class: 'andromeda-drawer-translate-open', reactive: true,
            can_focus: true, track_hover: true, label: 'Open in Google Translate'});
        buttons.add_child(copyButton);
        buttons.add_child(open);
        content.add_child(buttons);
        this._drawerActionName = 'copy-default';
        copyButton._drawerActionName = 'copy';
        open._drawerActionName = 'open';
        this._drawerButtons = ready ? [this, copyButton, open] : [this, open];
        const pack = answer && voicePack(target.code);
        if (pack)
            this._addVoice({voice: search.voice, pack, search, current, changed, wireButton, header, content, buttons});
        wireButton(open, () => search.open());
        if (answer) {
            const copy = () => {
                if (!current())
                    return;
                St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, answer.translation);
                copyLabel.text = 'Copied';
                this._cancelCopyTimeout();
                this._copyTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1500, () => {
                    this._copyTimeoutId = 0;
                    copyLabel.text = 'Copy';
                    return GLib.SOURCE_REMOVE;
                });
            };
            wireButton(this, copy, false);
            wireButton(copyButton, copy, false);
            this.connect('destroy', () => this._cancelCopyTimeout());
        } else {
            // Enter while waiting asks for a copy; clicks on the card or the dimmed Copy do nothing.
            this._drawerEnterOnly = true;
            wireButton(this, () => { search.copyWhenReady = true; }, false);
        }
        content.add_child(wrapped('Your local model · on this computer', 'andromeda-drawer-dictionary-footer'));
        this.set_child(stableTree(content));
    }

    _addVoice({voice, pack, search, current, changed, wireButton, header, content, buttons}) {
        const {translation} = search.answer;
        const {target} = search.query;
        const icon = new St.Icon({icon_name: 'audio-volume-high-symbolic', icon_size: 20});
        const spinner = new Spinner(18, {hideOnStop: true});
        spinner.hide();
        const slot = new St.Widget({layout_manager: new Clutter.BinLayout()});
        for (const actor of [icon, spinner]) {
            actor.x_align = actor.y_align = Clutter.ActorAlign.CENTER;
            slot.add_child(actor);
        }
        const listen = new St.Button({style_class: 'andromeda-drawer-translate-listen',
            reactive: true, can_focus: true, track_hover: true, y_align: Clutter.ActorAlign.CENTER,
            accessible_name: 'Listen', child: slot});
        listen._drawerActionName = 'listen';
        header.add_child(listen);
        this._drawerButtons.splice(1, 0, listen);

        const panel = new St.BoxLayout({style_class: 'andromeda-drawer-translate-voice-panel'});
        panel.hide();
        const message = wrapped('', 'andromeda-drawer-translate-voice-message');
        message.x_expand = true;
        message.y_align = Clutter.ActorAlign.CENTER;
        panel.add_child(message);
        const button = new St.Button({style_class: 'andromeda-drawer-translate-voice-action',
            reactive: true, can_focus: true, track_hover: true, y_align: Clutter.ActorAlign.CENTER});
        button._drawerActionName = 'voice-action';
        panel.add_child(button);
        content.insert_child_below(panel, buttons);

        let state = null;
        let missing = null;
        let action = null;
        const showPanel = (text, label, callback, focus = false) => {
            const appeared = !panel.visible;
            action = callback;
            message.text = text;
            if (callback)
                button.label = label;
            if (!callback && button.has_key_focus())
                listen.grab_key_focus();
            button.visible = Boolean(callback);
            panel.show();
            const index = this._drawerButtons.indexOf(button);
            if (callback && index < 0) {
                this._drawerButtons.splice(2, 0, button);
            } else if (!callback && index >= 0) {
                this._drawerButtons.splice(index, 1);
            }
            if (focus)
                button.grab_key_focus();
            if (appeared || Boolean(callback) !== (index >= 0))
                changed(focus ? button : null);
        };
        const closePanel = () => {
            if (!panel.visible)
                return;
            if (button.has_key_focus())
                listen.grab_key_focus();
            panel.hide();
            const index = this._drawerButtons.indexOf(button);
            if (index >= 0)
                this._drawerButtons.splice(index, 1);
            changed();
        };
        const setState = next => {
            if (state === 'loading')
                spinner.stop();
            state = next;
            icon.visible = state !== 'loading';
            if (state === 'loading')
                spinner.play();
            listen.checked = state === 'playing';
            listen.accessible_name = state ? 'Stop' : 'Listen';
        };
        const progress = value => showPanel(voiceProgressMessage(value), 'Cancel', () => {
            voice.cancelDownload(pack);
            closePanel();
        });
        const error = code => showPanel(VOICE_ERRORS[code] ?? VOICE_ERRORS['download-failed'], 'Try again', download);
        const download = () => {
            if (current() && voice.prepare(pack, search))
                progress(0);
            else
                error('busy');
        };
        const offer = () => showPanel(voiceDownloadMessage(target, voice.downloadSize(pack, missing)), 'Download', download, true);
        const play = () => {
            closePanel();
            setState('loading');
            voice.speak(pack, translation, target.code, event => {
                if (!current())
                    return;
                if (event.event === 'playing') {
                    setState('playing');
                    return;
                }
                setState(null);
                if (event.code === 'not-installed') {
                    missing = event.component;
                    offer();
                } else if (event.event === 'error') {
                    showPanel(VOICE_ERRORS['voice-failed'], null, null);
                }
            });
        };
        wireButton(listen, () => {
            if (!current())
                return;
            if (state) {
                voice.stopSpeaking();
                setState(null);
            } else if (panel.visible) {
                closePanel();
            } else if (voice.progress(pack) !== null) {
                progress(voice.progress(pack));
            } else if (!missing && voice.installed(pack)) {
                play();
            } else {
                offer();
            }
        }, false);
        wireButton(button, () => action(), false);
        const unwatch = voice.watch((downloaded, owner, event) => {
            if (downloaded !== pack || !current())
                return;
            if (event.event === 'ready') {
                missing = null;
                if (owner === search)
                    play();
                else
                    closePanel();
            } else if (panel.visible) {
                if (event.event === 'progress')
                    progress(event.value);
                else
                    error(event.code);
            }
        });
        this.connect('destroy', unwatch);
    }

    _cancelCopyTimeout() {
        if (this._copyTimeoutId)
            GLib.source_remove(this._copyTimeoutId);
        this._copyTimeoutId = 0;
    }
});
