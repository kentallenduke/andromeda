import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import St from 'gi://St';

import {ensureActorVisibleInScrollView} from 'resource:///org/gnome/shell/misc/animationUtils.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as ModalDialog from 'resource:///org/gnome/shell/ui/modalDialog.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {stable, stableTree} from '../lib/a11y.js';
import {DICTATION_LANGUAGE_CHOICES} from '../lib/ramblerHelper.js';
import {column, DICTATION_PAGE, label, setupCardStack, SetupIllustration, SetupRowLayout,
    sizeSetupCard, SquiggleMeter} from '../setup/setupDialog.js';
import {dictationShortcutLabel} from './rambler.js';

// Match the status row in Settings (lib/speechStatusRow.js is GTK-only).
const ERRORS = {
    'engine-install-failed': "Couldn't install the speech engine.",
    'engine-start-failed': "Couldn't start the speech engine.",
    'download-failed': "Couldn't download the speech model.",
    'no-network': 'No internet connection.',
};

export const DictationIntro = GObject.registerClass(
class DictationIntro extends ModalDialog.ModalDialog {
    _init(extension, settings, monitor) {
        super._init({styleClass: 'andromeda-setup-dialog'});
        this._extension = extension;
        this._settings = settings;
        this._monitor = monitor;
        this.done = false;
        this._closed = false;
        this._theme = St.ThemeContext.get_for_stage(global.stage);
        this._shellStyle = St.Settings.get();
        this._card = this.dialogLayout._dialog;
        this._card.reactive = true;
        this._stack = setupCardStack(this);
        this._buildPage();
        this._syncStyle();
        this._shellStyle.connectObject('notify::color-scheme', () => this._syncStyle(),
            'notify::enable-animations', () => this._illustration.setAnimationsEnabled(this._shellStyle.enable_animations), this);
        this._theme.connectObject('notify::scale-factor', () => this._syncStyle(), this);
        global.display.connectObject('workareas-changed', () => this._syncStyle(), this);
        Main.layoutManager.connectObject('monitors-changed', () => this.close(), this);
        settings.connectObject('changed::bold-text-enabled', () => this._syncStyle(),
            'changed::rambler-enabled', () => {
                if (this._step !== 1 && !settings.get_boolean('rambler-enabled'))
                    this.close();
            }, this);
        this.connect('captured-event', (_actor, event) => this._capture(event));
        this.connect('destroy', () => {
            this._stopWatching();
            this._menu.destroy();
            this._shellStyle.disconnectObject(this);
            this._theme.disconnectObject(this);
            global.display.disconnectObject(this);
            Main.layoutManager.disconnectObject(this);
            settings.disconnectObject(this);
        });
    }

    _fadeOpen() {
        super._fadeOpen();
        this._monitorConstraint.index = this._monitor.index;
    }

    _capture(event) {
        const type = event.type();
        if (type === Clutter.EventType.KEY_PRESS && event.get_key_symbol() === Clutter.KEY_Escape ||
            (type === Clutter.EventType.BUTTON_PRESS || type === Clutter.EventType.TOUCH_BEGIN) &&
            !this._card.contains(global.stage.get_event_actor(event))) {
            this.close();
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    }

    _syncStyle() {
        if (this._closed || !Main.layoutManager.monitors.includes(this._monitor))
            return;
        const dark = this._shellStyle.color_scheme === St.SystemColorScheme.PREFER_DARK;
        this._card[dark ? 'add_style_class_name' : 'remove_style_class_name']('andromeda-setup-dark');
        const bold = this._settings.get_boolean('bold-text-enabled');
        this._card[bold ? 'add_style_class_name' : 'remove_style_class_name']('andromeda-setup-bold');
        const area = Main.layoutManager.getWorkAreaForMonitor(this._monitor.index);
        const scale = this._theme.scale_factor;
        this._art.visible = sizeSetupCard(this._card, this._stack, area, scale);
        this._menuScroll.set_style(`max-height: ${Math.floor(area.height / scale / 3)}px;`);
        this._illustration.queue_repaint();
    }

    _buildPage() {
        const center = Clutter.ActorAlign.CENTER;
        this._dots = stable(new St.BoxLayout({style_class: 'andromeda-setup-dots', x_align: Clutter.ActorAlign.END}));
        for (let i = 0; i < 3; i++)
            this._dots.add_child(new St.Widget({style_class: 'andromeda-setup-dot'}));
        this.contentLayout.add_child(this._dots);

        const body = column({style_class: 'andromeda-setup-body-box', x_expand: true});
        this._scroll = stable(new St.ScrollView({style_class: 'andromeda-setup-scroll',
            x_expand: true, y_expand: true, overlay_scrollbars: false, child: body,
            hscrollbar_policy: St.PolicyType.NEVER, vscrollbar_policy: St.PolicyType.AUTOMATIC}));
        this.contentLayout.add_child(this._scroll);
        const row = stable(new St.BoxLayout({style_class: 'andromeda-setup-feature', x_expand: true}));
        body.add_child(row);
        const text = column({style_class: 'andromeda-setup-body-box', x_expand: true, y_align: center});
        row.add_child(text);
        this._art = column({style_class: 'andromeda-setup-art-column', y_align: center});
        this._illustration = new SetupIllustration('dictation', this._shellStyle.enable_animations);
        this._art.add_child(this._illustration);
        row.add_child(this._art);

        const icons = stable(new St.BoxLayout({style_class: 'andromeda-setup-feature-icon-row',
            x_align: Clutter.ActorAlign.START}));
        const gicon = Gio.icon_new_for_string(`${this._extension.path}/icons/${DICTATION_PAGE.icon}.svg`);
        icons.add_child(stable(new St.Bin({style_class: 'andromeda-setup-feature-icon', y_align: center,
            child: new St.Icon({gicon, icon_size: 24})})));
        this._tag = new St.Label({text: DICTATION_PAGE.releaseTag, style_class: 'andromeda-setup-beta', y_align: center});
        icons.add_child(this._tag);
        text.add_child(icons);
        this._title = label('', 'andromeda-setup-title');
        this._body = label('', 'andromeda-setup-body');
        text.add_child(this._title);
        text.add_child(this._body);
        this._languageRow = this._buildLanguageRow();
        text.add_child(this._languageRow);
        this._detectRow = this._buildDetectRow();
        text.add_child(this._detectRow);
        this._meter = new SquiggleMeter();
        this._progress = label('', 'andromeda-setup-small');
        this._note = label('', 'andromeda-setup-note');
        text.add_child(this._meter);
        text.add_child(this._progress);
        text.add_child(this._note);

        const actions = stable(new St.BoxLayout({style_class: 'andromeda-setup-actions', x_expand: true}));
        this.contentLayout.add_child(actions);
        actions.add_child(new St.Widget({x_expand: true}));
        this._secondary = new St.Button({style_class: 'andromeda-setup-button andromeda-dictation-outline',
            can_focus: true, reactive: true});
        this._primary = new St.Button({style_class: 'andromeda-setup-button andromeda-setup-primary'});
        actions.add_child(this._secondary);
        actions.add_child(this._primary);
        this._secondary.connectObject('clicked', () => this.close(), this);
        this._primary.connectObject('clicked', () => this._advance(), this);
        const shortcut = dictationShortcutLabel(this._settings);
        this._showStep(1, DICTATION_PAGE.title, shortcut
            ? `Talk instead of typing. Tap the mic in search, or hold ${shortcut} in any text field, and clean text is typed for you.`
            : 'Talk instead of typing. Tap the mic in search and clean text is typed for you.', {
            note: 'Speech is turned into text on this computer and never sent anywhere. Turning it on downloads the speech engine, about 320 MB (about 830 MB for other languages).',
        });
        this.setInitialKeyFocus(this._primary);
    }

    _buildLanguageRow() {
        const row = stable(new St.Button({reactive: true, can_focus: true, x_expand: true,
            layout_manager: new SetupRowLayout(),
            style_class: 'andromeda-setup-row andromeda-setup-first andromeda-setup-last'}));
        const box = stable(new St.BoxLayout({style_class: 'andromeda-setup-row-box', x_expand: true}));
        row.set_child(box);
        const title = label('Language you speak', 'andromeda-setup-row-title');
        title.y_align = Clutter.ActorAlign.CENTER;
        box.add_child(title);
        const value = label('', 'andromeda-setup-row-title', false);
        value.x_expand = false;
        value.y_align = Clutter.ActorAlign.CENTER;
        box.add_child(value);
        box.add_child(new St.Icon({icon_name: 'pan-down-symbolic', icon_size: 16, y_align: Clutter.ActorAlign.CENTER}));

        const menu = this._menu = new PopupMenu.PopupMenu(row, 0.5, St.Side.TOP);
        stable(menu.actor.bin).set_child(null);
        const scroll = this._menuScroll = stable(new St.ScrollView({child: menu.box, overlay_scrollbars: true,
            hscrollbar_policy: St.PolicyType.NEVER, vscrollbar_policy: St.PolicyType.AUTOMATIC}));
        menu.actor.bin.set_child(scroll);
        Main.uiGroup.add_child(menu.actor);
        menu.actor.hide();
        this._menuManager = new PopupMenu.PopupMenuManager(row);
        this._menuManager.addMenu(menu);
        const items = new Map();
        const select = code => {
            this._language = code;
            value.text = items.get(code).label.text;
            row.accessible_name = `Language you speak. ${value.text}`;
            for (const [id, item] of items)
                item.setOrnament(id === code ? PopupMenu.Ornament.CHECK : PopupMenu.Ornament.NONE);
        };
        for (const [code, name] of DICTATION_LANGUAGE_CHOICES) {
            const item = new PopupMenu.PopupMenuItem(name);
            item.connectObject('activate', () => select(code),
                'key-focus-in', () => {
                    if (!item.hover && item.has_allocation())
                        ensureActorVisibleInScrollView(scroll, item);
                }, row);
            menu.addMenuItem(item);
            items.set(code, item);
        }
        stableTree(menu.actor);
        select(this._settings.get_string('rambler-language'));
        row.connectObject('clicked', () => menu.toggle(),
            'key-focus-in', () => ensureActorVisibleInScrollView(this._scroll, row), this);
        return row;
    }

    _buildDetectRow() {
        const key = 'rambler-detect-language';
        const title = 'Recognize other languages in search';
        const subtitle = 'For translating: any Dictation language. Downloads a larger model (about 830 MB)';
        const row = new St.Button({reactive: true, can_focus: true, x_expand: true,
            accessible_role: Atk.Role.CHECK_BOX, accessible_name: `${title}. ${subtitle}`,
            layout_manager: new SetupRowLayout(),
            style_class: 'andromeda-setup-row andromeda-setup-first andromeda-setup-last'});
        const box = new St.BoxLayout({style_class: 'andromeda-setup-row-box', x_expand: true});
        const text = column({style_class: 'andromeda-setup-row-text', x_expand: true, y_align: Clutter.ActorAlign.CENTER});
        text.add_child(label(title, 'andromeda-setup-row-title'));
        text.add_child(label(subtitle, 'andromeda-setup-row-sub'));
        box.add_child(text);
        const toggle = new PopupMenu.Switch(this._settings.get_boolean(key));
        toggle.reactive = toggle.can_focus = false;
        box.add_child(toggle);
        row.set_child(box);
        const sync = () => {
            toggle.state = this._settings.get_boolean(key);
            if (toggle.state)
                row.add_accessible_state(Atk.StateType.CHECKED);
            else
                row.remove_accessible_state(Atk.StateType.CHECKED);
        };
        this._settings.connectObject(`changed::${key}`, sync, this);
        row.connectObject('clicked', () => this._settings.set_boolean(key, !toggle.state),
            'key-focus-in', () => ensureActorVisibleInScrollView(this._scroll, row), this);
        sync();
        return stableTree(row);
    }

    _showStep(step, title, body, {note = '', downloading = false} = {}) {
        this._step = step;
        this._dots.accessible_name = `Step ${step} of 3`;
        this._dots.get_children().forEach((dot, i) => {
            dot.style_class = i === step - 1 ? 'andromeda-setup-dot andromeda-setup-dot-current' : 'andromeda-setup-dot';
        });
        this._scroll.vadjustment.value = 0;
        this._title.text = this.dialogLayout.accessible_name = title;
        this._body.text = body;
        this._tag.visible = this._languageRow.visible = step === 1;
        this._detectRow.visible = step === 3;
        this._note.text = note;
        this._note.visible = !!note;
        this._meter.visible = this._progress.visible = downloading;
        this._secondary.visible = step !== 3;
        this._secondary.label = step === 1 ? 'No thanks' : 'Close';
        this._primary.label = step === 1 ? 'Turn on' : step === 3 ? 'Done' : downloading ? 'Next' : 'Try again';
        this._primary.reactive = this._primary.can_focus = !downloading;
        this._primary.opacity = downloading ? 110 : 255;
        if (this.mapped)
            (downloading ? this._secondary : this._primary).grab_key_focus();
    }

    _advance() {
        if (this._step === 3) {
            this.done = true;
            this.close();
        } else if (this._step === 1) {
            if (this._settings.get_string('rambler-language') !== this._language)
                this._settings.set_string('rambler-language', this._language);
            this._settings.set_boolean('rambler-enabled', true);
            this._watchStatus();
        } else if (this._rambler) {
            this._rambler._prepare();
        } else {
            this._watchStatus();
        }
    }

    async _watchStatus() {
        this._primary.reactive = false;
        let rambler;
        try {
            rambler = await this._extension.featureReady('rambler');
        } catch {
            if (!this._closed)
                this._status(['engine-start-failed']);
            return;
        }
        if (this._closed)
            return;
        this._rambler = rambler;
        this._unwatch = rambler.watchModelStatus((status, sizes) => this._status(status, sizes));
    }

    _status([state, percent], {bytes, total} = {}) {
        // Opting in on Try it can start a second download. Settings tracks it in the background.
        if (this._step === 3)
            return;
        if (state === 'ready') {
            this._showStep(3, 'Try it', 'Tap the mic in the search box and talk. Press Enter to type it, or Esc to cancel.');
        } else if (ERRORS[state]) {
            this._showStep(2, "Couldn't get Dictation ready", ERRORS[state]);
        } else {
            if (!this._meter.visible) {
                this._showStep(2, 'Getting Dictation ready', 'Downloading the speech engine.', {
                    downloading: true,
                    note: "You can close this. Dictation finishes in the background and tells you when it's ready.",
                });
            }
            this._meter.progress = percent / 100;
            this._progress.text = Number.isFinite(bytes) && bytes >= 0 && Number.isFinite(total) && total > 0
                ? `${Math.round(bytes / 1_000_000)} of ${Math.round(total / 1_000_000)} MB` : `${percent}%`;
        }
    }

    _stopWatching() {
        this._closed = true;
        this._unwatch?.();
        this._unwatch = null;
    }

    close() {
        this._stopWatching();
        this._menu.close({animate: false});
        super.close();
    }
});
