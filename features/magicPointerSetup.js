import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {isLightShell, connectShellStyle, disconnectShellStyle} from '../lib/shellStyle.js';
import {stableTree} from '../lib/a11y.js';
import {glintAssistant, ASSISTANTS, WEB_ASSISTANTS, assistantIcon} from '../lib/assistants.js';
import {checkLocalModels, parseServerAddress} from '../lib/localModel.js';
import {isUserSession} from '../lib/sessionMode.js';
import {magicPointerEngine} from '../lib/chromiumBrowser.js';
import {chromiumInstallMethod, installChromium} from '../lib/chromiumInstall.js';
import {canInstallChromiumWithDnf} from '../lib/compatibility.js';
import {SetupIllustration} from '../lib/setupIllustration.js';
import {SetupSlider} from '../lib/setupSlider.js';
import {WiggleDetector} from '../lib/wiggleDetector.js';
import {easeActor, STANDARD_ACCELERATE, STANDARD_DECELERATE} from '../lib/motion.js';
import {setLabelLineHeight} from '../lib/textLayout.js';

const PREFIX = 'andromeda-magic-setup';

function extensionDir() {
    return Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
}

const SetupCard = GObject.registerClass(
class SetupCard extends St.BoxLayout {
    // The card holds focus until Tab reaches a control. St's default :focus
    // would restyle all of its children when focus moves off the card.
    vfunc_key_focus_in() {}
});

function box(properties = {}) {
    const actor = new St.BoxLayout(properties);
    actor.add_accessible_state(Atk.StateType.HORIZONTAL);
    return actor;
}

export class MagicPointerSetup {
    constructor(settings, monitor, scale, onClose, onOpenSettings, onSignIn) {
        this._settings = settings;
        this._monitor = monitor;
        this._scale = scale;
        this._onClose = onClose;
        this._onOpenSettings = onOpenSettings;
        this._onSignIn = onSignIn;
        this._installCancellable = null;
    }

    open(root, step = 0) {
        this.prepare(root);
        this.show(step);
    }

    prepare(root) {
        this._provider = glintAssistant(this._settings);
        const top = Main.panel.height + 8 * this._scale;
        // A plain parent keeps the card's style independent of sibling layers
        // appearing and disappearing, including the sparkle above the card.
        this._layer = new Clutter.Actor({width: this._monitor.width, height: this._monitor.height});
        root.add_child(this._layer);
        const shade = new St.Widget({width: this._monitor.width, height: this._monitor.height,
            style_class: `${PREFIX}-shade`});
        shade.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._layer.add_child(shade);
        const width = 396 * this._scale;
        this._contentWidth = width - 48 * this._scale;
        this.actor = new SetupCard({orientation: Clutter.Orientation.VERTICAL, reactive: true, can_focus: true,
            style_class: PREFIX, width, opacity: 0});
        this.actor.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._syncStyle();
        this._layer.add_child(this.actor);
        this.actor.grab_key_focus();
        this.actor.set_position(this._monitor.width - width - 24 * this._scale, top);
        const maxHeight = Math.min(this._monitor.height - 16 * this._scale, this._monitor.height - top - 8 * this._scale);
        const scroll = this._scroll = new St.ScrollView({style_class: `${PREFIX}-scroll`, overlay_scrollbars: true,
            style: `max-height: ${Math.max(0, maxHeight / this._scale - 48)}px;`,
            hscrollbar_policy: St.PolicyType.NEVER, vscrollbar_policy: St.PolicyType.AUTOMATIC});
        scroll.add_accessible_state(Atk.StateType.HORIZONTAL);
        this.actor.add_child(scroll);
        this._content = box({orientation: Clutter.Orientation.VERTICAL, x_expand: true});
        scroll.set_child(this._content);
        this._keyboard = false;
        this.actor.connect('captured-event', (_actor, event) => this._captureEvent(event));
        global.stage.connectObject('notify::key-focus', () => this._syncKeyboardFocus(), this);
        connectShellStyle(() => this._syncStyle(), this);
        const syncAssistant = () => {
            this._provider = glintAssistant(this._settings);
            this._banner?.setProvider(this._provider);
        };
        this._settings.connectObject('changed::magic-pointer-assistant', syncAssistant, this);
    }

    _captureEvent(event) {
        if (this._dismissing)
            return Clutter.EVENT_STOP;
        const type = event.type();
        if (type === Clutter.EventType.KEY_PRESS) {
            const key = event.get_key_symbol();
            const tab = key === Clutter.KEY_Tab || key === Clutter.KEY_ISO_Left_Tab;
            const switched = !this._keyboard;
            this._keyboard = true;
            if (tab) {
                const backward = key === Clutter.KEY_ISO_Left_Tab || !!(event.get_state() & Clutter.ModifierType.SHIFT_MASK);
                this._content.navigate_focus(global.stage.key_focus,
                    backward ? St.DirectionType.TAB_BACKWARD : St.DirectionType.TAB_FORWARD, true);
            }
            if (switched)
                this._syncKeyboardFocus();
            return tab ? Clutter.EVENT_STOP : Clutter.EVENT_PROPAGATE;
        }
        if (type === Clutter.EventType.BUTTON_PRESS && this._keyboard) {
            this._keyboard = false;
            this._syncKeyboardFocus();
        }
        return Clutter.EVENT_PROPAGATE;
    }

    _syncKeyboardFocus() {
        const focus = global.stage.key_focus;
        if (!focus || !this._content.contains(focus) || focus.has_style_class_name('keyboard') === this._keyboard)
            return;
        // Only :focus draws the ring, so unfocused controls can keep their class.
        if (this._keyboard)
            focus.add_style_class_name('keyboard');
        else
            focus.remove_style_class_name('keyboard');
    }

    show(step) {
        if (this._dismissing)
            return false;
        this._screen(step);
        easeActor(this.actor, {opacity: 255, duration: 150}, STANDARD_DECELERATE);
        return true;
    }

    _syncStyle() {
        if (!isLightShell())
            this.actor.add_style_class_name(`${PREFIX}-dark`);
        else
            this.actor.remove_style_class_name(`${PREFIX}-dark`);
    }

    _label(text, kind = 'body', underline = false) {
        const actor = new St.Label({text, style_class: `${PREFIX}-${kind}`, x_align: Clutter.ActorAlign.FILL});
        actor.add_accessible_state(Atk.StateType.HORIZONTAL);
        actor.clutter_text.line_wrap = true;
        actor.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
        actor.clutter_text.set_line_alignment(Pango.Alignment.LEFT);
        const [size, height] = {title: [22, 28], body: [14, 20], note: [12, 16], keycap: [12, 20]}[kind];
        setLabelLineHeight(actor, size, height, underline
            ? attrs => attrs.change(Pango.attr_underline_new(Pango.Underline.SINGLE)) : null);
        return actor;
    }

    _gap(height) {
        const actor = new St.Widget({height: height * this._scale});
        actor.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._content.add_child(actor);
    }

    _button(text, action) {
        const button = new St.Button({label: text, can_focus: true, style_class: `${PREFIX}-button`});
        button.add_accessible_state(Atk.StateType.HORIZONTAL);
        button.child.add_accessible_state(Atk.StateType.HORIZONTAL);
        button.connect('clicked', action);
        return button;
    }

    _actions(actions, wrap = false) {
        const row = box({x_align: Clutter.ActorAlign.END, style_class: `${PREFIX}-actions`});
        this._content.add_child(row);
        for (const [text, action] of actions) {
            const button = this._button(text, action);
            if (wrap) {
                button.set_style('text-align: center;');
                button.child.set({single_line_mode: false, line_wrap: true,
                    line_wrap_mode: Pango.WrapMode.WORD_CHAR, ellipsize: Pango.EllipsizeMode.NONE});
            }
            row.add_child(button);
        }
    }

    _illustration(scene) {
        this._banner = new SetupIllustration(scene, this._contentWidth, this._provider, this.actor);
        this._content.add_child(this._banner);
    }

    _iconRow(icon) {
        const row = box({style_class: `${PREFIX}-icon-row`});
        this._content.add_child(row);
        icon.add_accessible_state(Atk.StateType.HORIZONTAL);
        icon.add_style_class_name(`${PREFIX}-icon`);
        icon.y_align = Clutter.ActorAlign.START;
        row.add_child(icon);
        return row;
    }

    _shortcut(parent) {
        const row = box({style_class: `${PREFIX}-shortcut`, x_expand: true, y_align: Clutter.ActorAlign.CENTER});
        parent.add_child(row);
        row.add_child(this._label('Press'));
        for (const text of ['Super', '+', 'G']) {
            const key = this._label(text, text === '+' ? 'body' : 'keycap');
            key.y_align = Clutter.ActorAlign.CENTER;
            row.add_child(key);
        }
        row.add_child(this._label('to use Glint'));
    }

    _providers(onSelected) {
        const list = box({orientation: Clutter.Orientation.VERTICAL, style_class: `${PREFIX}-providers`});
        this._content.add_child(list);
        const radios = [];
        const add = provider => {
            const index = radios.length;
            const row = box({style_class: `${PREFIX}-provider-content`, x_expand: true});
            const radio = new St.Widget({style_class: `${PREFIX}-radio`, y_align: Clutter.ActorAlign.CENTER,
                layout_manager: new Clutter.BinLayout()});
            radio.add_accessible_state(Atk.StateType.HORIZONTAL);
            const dot = new St.Widget({style_class: `${PREFIX}-radio-dot`,
                x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
            dot.add_accessible_state(Atk.StateType.HORIZONTAL);
            radio.add_child(dot);
            row.add_child(radio);
            const icon = new St.Icon({gicon: Gio.FileIcon.new(extensionDir().resolve_relative_path(assistantIcon(provider))), icon_size: 20,
                style: `-st-icon-style: ${provider.id === 'chatgpt' ? 'symbolic' : 'regular'};`,
                y_align: Clutter.ActorAlign.CENTER});
            icon.add_accessible_state(Atk.StateType.HORIZONTAL);
            row.add_child(icon);
            const label = new St.Label({text: provider.name, y_align: Clutter.ActorAlign.CENTER});
            label.add_accessible_state(Atk.StateType.HORIZONTAL);
            row.add_child(label);
            const button = new St.Button({child: row, can_focus: true, accessible_name: provider.name,
                accessible_role: Atk.Role.RADIO_BUTTON, style_class: `${PREFIX}-provider`});
            button.add_accessible_state(Atk.StateType.HORIZONTAL);
            if (index === 0)
                button.add_style_class_name('first');
            if (index > 0)
                radios[index - 1].button.remove_style_class_name('last');
            button.add_style_class_name('last');
            radios.push({provider, button, dot});
            button.connect('clicked', () => {
                this._provider = provider;
                sync();
                onSelected();
            });
            list.add_child(button);
        };
        const sync = () => {
            for (const {provider, button, dot} of radios) {
                const checked = provider.id === this._provider.id;
                dot.opacity = checked ? 255 : 0;
                if (checked) {
                    button.add_accessible_state(Atk.StateType.CHECKED);
                    button.add_style_pseudo_class('checked');
                } else {
                    button.remove_accessible_state(Atk.StateType.CHECKED);
                    button.remove_style_pseudo_class('checked');
                }
            }
        };
        for (const provider of WEB_ASSISTANTS)
            add(provider);
        const local = ASSISTANTS.at(-1);
        if (this._provider === local)
            add(local);
        if (isUserSession(Main.sessionMode) && !Main.sessionMode.isLocked) {
            const pending = this._localCheck = new Gio.Cancellable();
            checkLocalModels(this._settings, pending).then(({models}) => {
                if (this._localCheck === pending && models.length && !radios.some(row => row.provider === local)) {
                    add(local);
                    sync();
                }
            }).catch(() => {});
        }
        sync();
    }

    _localPrivacy() {
        const address = parseServerAddress(this._settings.get_string('local-model-server'));
        return address && !address.loopback ? `Your selections are sent to ${address.host}`
            : 'Your selections stay on this computer';
    }

    _settingsText() {
        const flow = new St.Widget({width: this._contentWidth,
            layout_manager: new Clutter.FlowLayout({orientation: Clutter.Orientation.HORIZONTAL, snap_to_grid: false}),
            accessible_name: 'You can go to Settings at any time to turn off wiggling your cursor'});
        flow.add_accessible_state(Atk.StateType.HORIZONTAL);
        for (const word of 'You can go to Settings at any time to turn off wiggling your cursor'.split(' ')) {
            const isLink = word === 'Settings';
            const label = this._label(isLink ? word : `${word} `, 'body', isLink);
            // An inline label can have an empty paint volume during reflow.
            // Paint the plain text directly instead of allocating an offscreen buffer.
            label.offscreen_redirect = 0;
            if (isLink) {
                const link = new St.Button({can_focus: true, accessible_name: 'Settings',
                    style_class: `${PREFIX}-settings`, child: label});
                link.add_accessible_state(Atk.StateType.HORIZONTAL);
                link.connect('clicked', () => this.dismiss(false, true));
                flow.add_child(link);
            } else {
                flow.add_child(label);
            }
        }
        this._content.add_child(flow);
    }

    _sensitivity() {
        this._detector = new WiggleDetector(this._settings.get_int('magic-pointer-sensitivity'));
        this._banner.setDetector(this._detector);
        this._detector.connect('triggered', () => this._banner.showDetected());
        const row = box({style_class: `${PREFIX}-slider-row`});
        this._slider = new SetupSlider(this._settings.get_int('magic-pointer-sensitivity'));
        this._slider.connectObject('notify::level', () => {
            this._settings.set_int('magic-pointer-sensitivity', this._slider.level);
            this._detector.setSensitivity(this._slider.level);
            this._banner.setDetector(this._detector);
        }, this);
        for (const [name, icon, delta] of [['Decrease sensitivity', 'list-remove-symbolic', -1],
            ['Increase sensitivity', 'list-add-symbolic', 1]]) {
            const button = new St.Button({accessible_name: name, can_focus: true,
                style_class: `${PREFIX}-adjust`, y_align: Clutter.ActorAlign.CENTER,
                child: new St.Icon({icon_name: icon, icon_size: 24})});
            button.add_accessible_state(Atk.StateType.HORIZONTAL);
            button.child.add_accessible_state(Atk.StateType.HORIZONTAL);
            button.connect('clicked', () => this._slider.level += delta);
            row.add_child(button);
            if (delta === -1)
                row.add_child(this._slider);
        }
        this._content.add_child(row);
        // Observe releases even while the slider owns a stage grab.
        this._eventFilter = Clutter.Event.add_filter(null, event => {
            const type = event.type();
            if (type === Clutter.EventType.BUTTON_PRESS || type === Clutter.EventType.BUTTON_RELEASE)
                this._detector.ignore(GLib.get_monotonic_time() / 1000, type === Clutter.EventType.BUTTON_PRESS);
            return Clutter.EVENT_PROPAGATE;
        });
        global.backend.get_cursor_tracker().connectObject('position-invalidated', () => {
            const [x, y] = global.get_pointer();
            const device = global.backend.get_last_input_device();
            this._detector.feed(x / this._scale, y / this._scale, GLib.get_monotonic_time() / 1000,
                device?.get_device_type() === Clutter.InputDeviceType.TOUCHPAD_DEVICE);
        }, this);
    }

    async _installChromium(step, method, button) {
        const cancellable = this._installCancellable = new Gio.Cancellable();
        this.actor.grab_key_focus();
        for (const action of button.get_parent().get_children())
            action.reactive = action.can_focus = false;
        button.label = 'Installing Chromium…';

        const {ok, cancelled, detail} = await installChromium(method, extensionDir().get_path(), cancellable);
        if (this._installCancellable !== cancellable)
            return;
        this._installCancellable = null;
        if (this._dismissing)
            return;
        if (ok) {
            const engine = magicPointerEngine(this._settings.get_string('magic-pointer-web-engine'));
            if (engine?.engine === 'chromium') {
                this._engine = engine;
                if (step === 'chromium')
                    this._screen(1);
                else
                    this._saveProviderAndContinue();
                return;
            }
        }
        this._screen(step, cancelled ? '' : detail ? `Chromium wasn't installed: ${detail}` : "Chromium wasn't installed");
    }

    _saveProviderAndContinue() {
        const provider = this._provider;
        if (provider.id !== this._settings.get_string('magic-pointer-assistant'))
            this._settings.set_string('magic-pointer-assistant', provider.id);
        this._screen(provider.id === 'local' ? 3 : 2);
    }

    _screen(step, installError = '') {
        if (this._dismissing)
            return;
        this._stopWatching();
        this._step = step;
        // Move focus off the old screen before disposing its children.
        this.actor.grab_key_focus();
        stableTree(this._content);
        this._content.destroy_all_children();
        this._scroll.vadjustment.value = 0;
        this._banner = this._slider = this._status = null;
        const local = this._provider.id === 'local';
        if (local && step === 2)
            step = this._step = 3;
        const titles = [`Point to ask ${this._provider.ask ?? this._provider.name}`, 'Choose your assistant',
            `Sign in to ${this._provider.name}`, 'Allow wiggling your cursor to start Glint?',
            'Try wiggling your cursor'];
        const title = step === 'browser' ? 'Glint needs a web browser'
            : step === 'chromium' ? 'Glint works best with a Chromium browser' : titles[step];
        this._content.add_child(this._label(title, 'title'));
        this._gap(step === 1 ? 8 : 20);
        if (step === 'browser' || step === 'chromium') {
            // A forced WebKit engine would ignore an installed Chromium, so the install couldn't move setup on.
            const method = this._settings.get_string('magic-pointer-web-engine') === 'webkit' ? null : chromiumInstallMethod();
            this._content.add_child(this._label(step === 'browser'
                ? "Install Google Chrome, Chromium, Brave, Microsoft Edge or Vivaldi, then press Super + G to set up Glint. Firefox can't be used. GNOME Web's engine, WebKitGTK, works too."
                : "Install Google Chrome, Chromium, Brave, Microsoft Edge or Vivaldi, then press Super + G to set up Glint. Firefox can't be used."));
            this._gap(16);
            if (!method && canInstallChromiumWithDnf()) {
                this._content.add_child(this._label('On Fedora, run: sudo dnf install chromium', 'note'));
                this._gap(8);
            }
            this._content.add_child(this._label(step === 'browser'
                ? "Snap versions can't be used."
                : "Snap versions can't be used. Without a Chromium browser, Glint uses a basic WebKit window, and Gemini may hang in it.", 'note'));
            if (installError) {
                this._gap(16);
                this._content.add_child(this._label(installError, 'note'));
            }
            this._gap(24);
            const actions = [];
            if (step === 'browser' || !method)
                actions.push(['Close', () => this.dismiss()]);
            if (step === 'chromium')
                actions.push(['Continue anyway', () => this._screen(1)]);
            if (method)
                actions.push(['Install Chromium', button => this._installChromium(step, method, button)]);
            this._actions(actions, Boolean(method));
        } else if (step === 0) {
            this._illustration('pointer');
            this._gap(24);
            const description = this._label(`With Glint, point at or drag to select objects on your screen and get help from ${this._provider.ask ?? this._provider.name}`);
            description.x_expand = true;
            this._iconRow(new St.Icon({gicon: Gio.FileIcon.new(extensionDir().resolve_relative_path('icons/magic-pointer-symbolic.svg')), icon_size: 24}))
                .add_child(description);
            this._gap(16);
            this._shortcut(this._iconRow(new St.Icon({icon_name: 'input-keyboard-symbolic', icon_size: 24})));
            this._gap(24);
            this._content.add_child(this._label(local ? this._localPrivacy()
                : `You can turn off Glint at any time in Settings. Your selections are sent to ${this._provider.name} under its terms and privacy policy.`, 'note'));
            this._gap(24);
            this._actions([['No thanks', () => this.dismiss(false, false, true)], ['Turn on', () => {
                const choice = this._settings.get_string('magic-pointer-web-engine');
                this._engine = magicPointerEngine(choice);
                this._screen(!local && this._engine?.engine === 'webkit' && choice === 'auto' ? 'chromium' : 1);
            }]]);
        } else if (step === 1) {
            const description = this._label('');
            const syncDescription = () => {
                description.text = this._provider.id === 'local' ? this._localPrivacy()
                    : 'Glint opens your assistant in its own window and adds what you selected to the message. Sign in there the first time.';
            };
            syncDescription();
            this._content.add_child(description);
            this._gap(20);
            this._providers(syncDescription);
            this._gap(24);
            this._actions([['Back', () => this._screen(0)], ['Next', () => {
                const provider = this._provider;
                if (provider.webUrl && !magicPointerEngine(this._settings.get_string('magic-pointer-web-engine'))) {
                    this._screen('browser');
                    return;
                }
                this._saveProviderAndContinue();
            }]]);
        } else if (step === 2) {
            // Setup can come back to this screen without passing "Turn on" (after signing in).
            this._engine ??= magicPointerEngine(this._settings.get_string('magic-pointer-web-engine'));
            this._content.add_child(this._label(this._engine?.engine === 'chromium'
                ? `Glint opens ${this._provider.name} in its own ${this._engine.name} window, separate from your everyday browsing. Sign in there once, then come back to finish setting up.`
                : `Glint opens ${this._provider.name} in its own window. Sign in there once, then come back to finish setting up.`));
            this._gap(16);
            this._content.add_child(this._label('Already signed in? Skip this step.', 'note'));
            this._gap(24);
            this._actions([['Skip', () => this._screen(3)], ['Sign in', () => this.dismiss(false, false, false, true)]]);
        } else if (step === 3) {
            this._illustration('wiggle');
            this._gap(24);
            this._settingsText();
            this._gap(24);
            this._actions([["Don't allow", () => {
                this._settings.set_boolean('cursor-shake-enabled', true);
                this._settings.set_boolean('magic-pointer-wiggle', false);
                this._screen(4);
            }], ['Allow', () => {
                this._settings.set_boolean('cursor-shake-enabled', false);
                this._settings.set_boolean('magic-pointer-wiggle', true);
                this._screen(4);
            }]]);
        } else {
            this._illustration('try');
            this._gap(24);
            this._status = this._label('Quickly move your cursor several times on your screen to test and adjust wiggling sensitivities');
            this._content.add_child(this._status);
            this._gap(16);
            this._sensitivity();
            this._gap(24);
            this._actions([['Back', () => this._screen(3)], ['Done', () => {
                this._settings.set_boolean('magic-pointer-setup-done', true);
                this.dismiss(true);
            }]]);
        }
    }

    _stopWatching() {
        this._localCheck?.cancel();
        this._localCheck = null;
        if (this._eventFilter)
            Clutter.Event.remove_filter(this._eventFilter);
        this._eventFilter = 0;
        this._banner?.stop();
        this._slider?.disconnectObject(this);
        global.backend.get_cursor_tracker().disconnectObject(this);
        this._detector?.disconnectAll();
        this._detector = null;
    }

    dismiss(done = false, settings = false, reset = false, signIn = false) {
        if (this._dismissing)
            return;
        this._dismissing = true;
        this._stopWatching();
        this.actor.reactive = false;
        const onOpenSettings = this._onOpenSettings;
        const onSignIn = this._onSignIn, provider = this._provider;
        easeActor(this.actor, {opacity: 0, duration: 150, onComplete: () => {
            this.close(done, reset);
            if (settings)
                onOpenSettings?.();
            // The card is gone and the overlay closed, so the browser window can take input.
            if (signIn)
                onSignIn?.(provider);
        }}, STANDARD_ACCELERATE);
    }

    close(done = false, reset = false) {
        if (!this._layer)
            return;
        if (this._installCancellable) {
            this._installCancellable.cancel();
            this._installCancellable = null;
        }
        this._stopWatching();
        disconnectShellStyle(this);
        this._settings.disconnectObject(this);
        global.stage.disconnectObject(this);
        this.actor?.remove_all_transitions();
        stableTree(this._layer);
        this._layer.destroy();
        this._layer = this.actor = this._scroll = this._content = this._status = this._banner = this._slider = null;
        this._onClose(done, reset);
    }
}
