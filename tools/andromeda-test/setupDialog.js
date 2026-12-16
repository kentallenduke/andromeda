import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as ModalDialog from 'resource:///org/gnome/shell/ui/modalDialog.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {runChecks} from './compatibility.js';
import {cubicBezierEase, drawSquiggle} from './squiggle.js';

const LOOK = [
    ['dynamic-color-enabled', 'Wallpaper colors', 'The whole desktop follows your wallpaper', true],
    ['dynamic-color-style', 'Color strength', '', 'standard'],
    ['dynamic-color-shell-style', 'Shell color strength', '', 'standard'],
    ['dynamic-color-apps-style', 'App color strength', '', 'standard'],
    ['app-icon-circles', 'Circles behind app icons', '', true],
    ['bold-text-enabled', 'Bold text', '', false],
];
const TOOLS = [
    ['quick-share-enabled', 'Swoop Share',
        'Works with Quick Share on Android phones and Windows PCs, and with LocalSend on iPhone.', true],
    ['phone-enabled', 'Phone Link',
        'Battery and notifications from your Android phone. Needs the KDE Connect app on the phone', true, false],
    ['phone-files-enabled', "Show my phone's files in Files", "Your phone appears in Files while it's connected", true],
    ['magic-pointer-enabled', 'Glint', 'Wiggle the cursor to ask about anything on screen', true],
    ['quick-insert-enabled', 'Drop-in', 'Super+Q inserts emoji, symbols and files', true],
    ['clipboard-enabled', 'Clipboard history', 'Super+C opens recent copies', true],
    ['tote-enabled', 'Stash', 'Recent screenshots, downloads and pinned files', true],
    ['drawer-web-suggestions', 'Web suggestions in search',
        'Sends what you type in the app drawer to your search engine', false],
];
const SYSTEM = [
    ['lock-screen-enabled', 'Lock screen look', 'Your colors and clock when the screen is locked', true],
    ['loginScreen', 'Login screen look', 'Your colors and clock, for everyone on this computer', true],
    ['bootAnimation', 'Boot animation', 'A progress bar and fade to black while the computer starts', true],
];
const SETTINGS = [...LOOK, ...TOOLS];
const COLOR_STYLES = [['vivid', 'Vivid'], ['standard', 'Regular'], ['neutral', 'Muted']];
const OPTIONS = {
    'dynamic-color-style': [...COLOR_STYLES, ['custom', 'Custom']],
    'dynamic-color-shell-style': COLOR_STYLES,
    'dynamic-color-apps-style': COLOR_STYLES,
};

export function defaultChoices() {
    return {...Object.fromEntries([...SETTINGS, ...SYSTEM].map(([key, , , value, setupDefault]) =>
        [key, setupDefault ?? value])), custom: false};
}

export function normalizeChoices(saved) {
    const choices = defaultChoices();
    for (const key of Object.keys(choices)) {
        const options = OPTIONS[key];
        if (typeof saved?.[key] === typeof choices[key] &&
            (!options || options.some(([value]) => value === saved[key])))
            choices[key] = saved[key];
    }
    return choices;
}

function column(params = {}) {
    const actor = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, ...params});
    actor.add_accessible_state(Atk.StateType.HORIZONTAL);
    return actor;
}

function label(text, styleClass, wrap = true) {
    const actor = new St.Label({text, style_class: styleClass, x_expand: true});
    const textActor = actor.clutter_text;
    textActor.ellipsize = Pango.EllipsizeMode.NONE;
    textActor.line_wrap = wrap;
    textActor.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
    let lineHeight = 0;
    const syncLineHeight = () => {
        if (!lineHeight)
            return;
        // St resolves em against the scaled font. Clutter scales glyphs again
        // for its render buffer, so absolute Pango lengths need that scale too.
        const height = Math.round(lineHeight * textActor.get_resource_scale() * Pango.SCALE);
        const attrs = textActor.attributes?.copy() ?? new Pango.AttrList();
        attrs.change(Pango.attr_line_height_new_absolute(height));
        textActor.attributes = attrs;
    };
    actor.connect_after('style-changed', () => {
        const theme = St.ThemeContext.get_for_stage(global.stage);
        // St's style pass replaces the attributes. At default text scale keep
        // its natural line metrics, which the old dialog used after that pass.
        lineHeight = theme.get_resolution() === 96 * theme.scale_factor
            ? 0 : actor.get_theme_node().get_length('-andromeda-line-height');
        syncLineHeight();
    });
    textActor.connect_after('resource-scale-changed', syncLineHeight);
    actor.add_accessible_state(Atk.StateType.HORIZONTAL);
    return actor;
}

const SetupRowLayout = GObject.registerClass({GTypeName: 'AndromedaTestSetupRowLayout'},
class SetupRowLayout extends Clutter.BinLayout {
    vfunc_get_preferred_height(container, width) {
        const [minimum, natural] = super.vfunc_get_preferred_height(container, width);
        // St's min-height replaces the measured minimum. The scrolling body
        // needs the full height of the wrapped text in its minimum request.
        const floor = container.get_theme_node().get_length('-andromeda-row-min-height');
        return [Math.max(floor, minimum), Math.max(floor, natural)];
    }
});

const WAVE_SPEED = 0.5; // Wavelengths per second.

const SquiggleMeter = GObject.registerClass({
    Properties: {
        'progress': GObject.ParamSpec.double('progress', null, null,
            GObject.ParamFlags.READWRITE, 0, 1, 0),
    },
}, class SquiggleMeter extends St.DrawingArea {
    _init() {
        super._init({style_class: 'andromeda-test-meter', x_expand: true});
        this._progress = 0;
        this._phase = 0;
        this._amplitude = 0;
        this._amplitudeTarget = 0;
        this._amplitudeTransition = null;
        this._timeline = null;
        this.add_accessible_state(Atk.StateType.HORIZONTAL);
        this.connect('repaint', () => this._repaint());
        this.connect('notify::mapped', () => this._syncAnimation());
        this.connect('destroy', () => this._stopAnimation());
    }

    get progress() {
        return this._progress ?? 0;
    }

    set progress(value) {
        value = Math.max(0, Math.min(1, value));
        if (this._progress === value)
            return;
        this._progress = value;
        const target = value >= 0.1 && value <= 0.9 ? 1 : 0;
        if (target !== this._amplitudeTarget) {
            this._amplitudeTarget = target;
            this._amplitudeTransition = {from: this._amplitude, elapsed: 0};
        }
        this.notify('progress');
        this.queue_repaint();
        this._syncAnimation();
    }

    _syncAnimation() {
        const moving = this._amplitudeTransition !== null ||
            (WAVE_SPEED !== 0 && this._amplitude !== 0);
        if (!this.mapped || !moving) {
            this._stopAnimation();
        } else if (!this._timeline) {
            this._timeline = new Clutter.Timeline({actor: this, duration: 1000, repeat_count: -1});
            this._timeline.connectObject('new-frame', timeline => {
                this._advanceAnimation(timeline.get_delta());
            }, this);
            this._timeline.start();
        }
    }

    _advanceAnimation(delta) {
        const amplitude = this._amplitude;
        const phase = this._phase;
        const transition = this._amplitudeTransition;
        if (transition) {
            transition.elapsed = Math.min(500, transition.elapsed + delta);
            const t = transition.elapsed / 500;
            const eased = this._amplitudeTarget === 1
                ? cubicBezierEase(0.2, 0, 0, 1, t)
                : cubicBezierEase(0.3, 0, 0.8, 0.15, t);
            this._amplitude = transition.from + (this._amplitudeTarget - transition.from) * eased;
            if (t === 1)
                this._amplitudeTransition = null;
        }
        if (WAVE_SPEED !== 0 && this._amplitude !== 0)
            this._phase = (this._phase + 1 - WAVE_SPEED * delta / 1000) % 1;
        if (this._amplitude !== amplitude || this._phase !== phase)
            this.queue_repaint();
        this._syncAnimation();
    }

    _stopAnimation() {
        if (!this._timeline)
            return;
        this._timeline.stop();
        this._timeline.disconnectObject(this);
        this._timeline.set_actor(null);
        this._timeline = null;
    }

    _repaint() {
        const cr = this.get_context();
        try {
            const [width, height] = this.get_surface_size();
            const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
            const node = this.get_theme_node();
            const accent = node.get_foreground_color();
            drawSquiggle(cr, {width, height, scale, progress: this.progress, phase: this._phase,
                amplitude: this._amplitude,
                accent: {red: accent.red / 255, green: accent.green / 255, blue: accent.blue / 255}});
        } finally {
            cr.$dispose();
        }
    }
});

export const SetupDialog = GObject.registerClass(
class SetupDialog extends ModalDialog.ModalDialog {
    _init(state, saveState, pretend) {
        super._init({styleClass: 'andromeda-test-dialog', destroyOnClose: true});
        this._choices = state.stage === 'ready' ? normalizeChoices(state.choices) : defaultChoices();
        this._path = this._choices.custom ? 'custom' : 'recommended';
        this._saveState = saveState;
        this._pretend = pretend;
        this._checks = runChecks(this._pretend);
        this._auth = 'new';
        this._cancellable = null;
        this._process = null;
        this._applyTimeline = null;
        this._applyTimeout = 0;
        this._destroyed = false;
        this.buttonLayout.hide();
        this.contentLayout.can_focus = true;
        this.contentLayout.add_accessible_state(Atk.StateType.HORIZONTAL);
        this.buttonLayout.add_accessible_state(Atk.StateType.HORIZONTAL);
        const card = this.dialogLayout._dialog;
        card.add_accessible_state(Atk.StateType.HORIZONTAL);
        if (St.Settings.get().color_scheme === St.SystemColorScheme.PREFER_DARK)
            card.add_style_class_name('andromeda-test-dark');
        this.connect('key-press-event', (_actor, event) => {
            if (event.get_key_symbol() !== Clutter.KEY_Escape)
                return Clutter.EVENT_PROPAGATE;
            if (this._page !== 'applying') {
                this._cancelAuthentication();
                this.close();
            }
            return Clutter.EVENT_STOP;
        });
        this.connect('destroy', () => this._cleanup());
        const resumePage = this._checks.blocked.gnome || this._checks.blocked.packages ? 'check' : 'restart';
        this._showPage(state.stage === 'ready' ? resumePage : 'welcome');
    }

    _cleanup() {
        this._destroyed = true;
        this._cancelAuthentication();
        if (this._applyTimeline) {
            this._applyTimeline.stop();
            this._applyTimeline.disconnectObject(this);
            this._applyTimeline.set_actor(null);
            this._applyTimeline = null;
        }
        if (this._applyTimeout)
            GLib.source_remove(this._applyTimeout);
        this._applyTimeout = 0;
        this._saveState = null;
        this._pretend = null;
    }

    _cancelAuthentication() {
        this._cancellable?.cancel();
        this._cancellable = null;
        // Canceling wait_check_async alone doesn't terminate the password prompt.
        this._process?.force_exit();
        this._process = null;
        if (this._auth === 'waiting')
            this._auth = 'failed';
    }

    _showPage(page) {
        if (page !== 'restart') {
            if (this._auth === 'waiting')
                this._cancelAuthentication();
            this._auth = 'new';
        }
        this._page = page;
        this.contentLayout.destroy_all_children();
        const counters = {look: '4 of 7', tools: '5 of 7',
            system: this._choices.custom ? '6 of 7' : '4 of 5',
            restart: this._choices.custom ? '7 of 7' : '5 of 5'};
        if (counters[page])
            this.contentLayout.add_child(label(counters[page], 'andromeda-test-count', false));
        const titles = {welcome: 'Welcome to Andromeda', check: 'Checking your computer',
            choose: 'How do you want to set up?',
            look: 'Look', tools: 'Tools', system: 'Lock and login screens',
            restart: 'Restart to finish', applying: 'Applying changes', finished: 'Test finished'};
        if (page === 'welcome') {
            const logo = new St.Bin({style_class: 'andromeda-test-logo', x_align: Clutter.ActorAlign.START,
                child: new St.Icon({icon_name: 'computer-symbolic', icon_size: 36})});
            logo.add_accessible_state(Atk.StateType.HORIZONTAL);
            this.contentLayout.add_child(logo);
        }
        this.contentLayout.add_child(label(titles[page], 'andromeda-test-title'));
        this.dialogLayout.accessible_name = titles[page];
        this._body = column({style_class: 'andromeda-test-body-box', x_expand: true});
        const scroll = new St.ScrollView({style_class: 'andromeda-test-scroll',
            x_expand: true, y_expand: true, overlay_scrollbars: false,
            hscrollbar_policy: St.PolicyType.NEVER, vscrollbar_policy: St.PolicyType.AUTOMATIC,
            child: this._body});
        scroll.add_accessible_state(Atk.StateType.HORIZONTAL);
        this.contentLayout.add_child(scroll);
        this._footer = null;
        if (page !== 'applying') {
            this._footer = new St.BoxLayout({style_class: 'andromeda-test-actions', x_expand: true});
            this._footer.add_accessible_state(Atk.StateType.HORIZONTAL);
            this.contentLayout.add_child(this._footer);
        }

        switch (page) {
        case 'welcome':
            this._body.add_child(label('An Android-style desktop for GNOME, with colors from your wallpaper. Setup takes about a minute. Nothing on your computer changes until the last step.', 'andromeda-test-body'));
            this._actions(['Not now', () => this.close()], ['Get started', () => this._showPage('check')]);
            break;
        case 'check':
            this._checkPage();
            break;
        case 'choose':
            this._choosePage();
            break;
        case 'look':
        case 'tools': {
            const pages = {look: [LOOK, 'choose', 'tools'],
                tools: [TOOLS, 'look', 'system']};
            const [rows, back, next] = pages[page];
            const syncVisibility = () => {
                for (const [key, row] of actors)
                    row.visible = this._rowVisible(key);
            };
            const actors = this._rows(rows, syncVisibility);
            syncVisibility();
            this._actions(['Back', () => this._showPage(back)], ['Next', () => this._showPage(next)]);
            break;
        }
        case 'system':
            this._systemPage();
            break;
        case 'restart':
            this._restartPage();
            break;
        case 'applying':
            this._applyingPage();
            break;
        case 'finished':
            this._finishedPage();
            break;
        }
    }

    _focus(actor) {
        this.setInitialKeyFocus(actor);
        if (this.mapped)
            actor.grab_key_focus();
    }

    _button(text, action, primary = false) {
        const button = new St.Button({label: text, can_focus: true, reactive: true,
            style_class: primary ? 'andromeda-test-button andromeda-test-primary' : 'andromeda-test-button'});
        button.connect('clicked', action);
        return button;
    }

    _actions(left, primary, secondary = null, primaryEnabled = true) {
        if (left)
            this._footer.add_child(this._button(...left));
        const spacer = new St.Widget({x_expand: true});
        spacer.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._footer.add_child(spacer);
        const secondaryButton = secondary ? this._button(...secondary) : null;
        if (secondaryButton)
            this._footer.add_child(secondaryButton);
        if (primary) {
            const button = this._button(...primary, true);
            button.reactive = primaryEnabled;
            button.can_focus = primaryEnabled;
            button.opacity = primaryEnabled ? 255 : 110;
            this._footer.add_child(button);
            this._focus(primaryEnabled ? button : secondaryButton);
            return button;
        }
        return null;
    }

    _checkPage() {
        this._checks = runChecks(this._pretend);
        const {rows, blocked} = this._checks;
        const icons = {ok: 'object-select-symbolic', warn: 'dialog-warning-symbolic',
            error: 'window-close-symbolic'};
        const group = column({style_class: 'andromeda-test-rows'});
        rows.forEach(({state, title, subtitle}, index) => {
            const row = new St.Bin({style_class: 'andromeda-test-row', layout_manager: new SetupRowLayout(),
                reactive: false, can_focus: false, x_expand: true});
            row.add_accessible_state(Atk.StateType.HORIZONTAL);
            if (index === 0)
                row.add_style_class_name('andromeda-test-first');
            if (index === rows.length - 1)
                row.add_style_class_name('andromeda-test-last');
            const box = new St.BoxLayout({style_class: 'andromeda-test-row-box', x_expand: true});
            box.add_accessible_state(Atk.StateType.HORIZONTAL);
            const status = new St.Bin({style_class: `andromeda-test-status andromeda-test-status-${state}`,
                y_align: Clutter.ActorAlign.CENTER,
                child: new St.Icon({icon_name: icons[state], icon_size: 16})});
            status.add_accessible_state(Atk.StateType.HORIZONTAL);
            box.add_child(status);
            const text = column({style_class: 'andromeda-test-row-text', x_expand: true,
                y_align: Clutter.ActorAlign.CENTER});
            text.add_child(label(title, 'andromeda-test-row-title'));
            text.add_child(label(subtitle, 'andromeda-test-row-sub'));
            box.add_child(text);
            row.set_child(box);
            group.add_child(row);
        });
        this._body.add_child(group);
        const cannotContinue = blocked.gnome || blocked.packages;
        const needsAttention = rows.some(({state}) => state !== 'ok');
        if (cannotContinue) {
            const note = blocked.gnome && blocked.packages
                ? "Setup can't continue unless GNOME 51 or later is running and the missing packages are installed."
                : blocked.gnome ? "Setup can't continue unless GNOME 51 or later is running."
                    : "Setup can't continue until the missing packages are installed.";
            this._body.add_child(label(note, 'andromeda-test-note andromeda-test-note-bad'));
        } else if (needsAttention) {
            this._body.add_child(label('You can continue, but anything with a caution may not work.',
                'andromeda-test-small'));
        }
        this._actions(['Back', () => this._showPage('welcome')], ['Next', () => this._showPage('choose')],
            needsAttention ? ['Check again', () => this._showPage('check')] : null, !cannotContinue);
    }

    _choosePage() {
        const included = ['lock screen'];
        if (this._checks.loginAvailable)
            included.push('login screen');
        if (this._checks.bootAvailable)
            included.push('boot animation');
        included.push('Andromeda sounds');
        const items = included.length > 1
            ? `${included.slice(0, -1).join(', ')} and ${included[included.length - 1]}` : included[0];
        const recommended = this._choice('Recommended',
            `Use the recommended settings, including the ${items}.`,
            'object-select-symbolic', true);
        const custom = this._choice('Custom', 'Choose your look and tools.',
            'preferences-system-symbolic', false);
        const select = path => {
            this._path = path;
            for (const [name, card] of [['recommended', recommended], ['custom', custom]]) {
                if (name === path) {
                    card.add_style_class_name('andromeda-test-selected');
                    card.add_accessible_state(Atk.StateType.CHECKED);
                } else {
                    card.remove_style_class_name('andromeda-test-selected');
                    card.remove_accessible_state(Atk.StateType.CHECKED);
                }
            }
        };
        recommended.connect('clicked', () => select('recommended'));
        custom.connect('clicked', () => select('custom'));
        select(this._path);
        this._actions(['Back', () => this._showPage('check')], ['Next', () => {
            if (this._path === 'recommended') {
                this._choices = defaultChoices();
                this._showPage('system');
            } else {
                this._choices.custom = true;
                this._showPage('look');
            }
        }]);
    }

    _choice(title, subtitle, iconName, recommended) {
        const button = new St.Button({can_focus: true, reactive: true, x_expand: true,
            accessible_name: title, accessible_role: Atk.Role.RADIO_BUTTON,
            style_class: 'andromeda-test-choice'});
        const box = new St.BoxLayout({style_class: 'andromeda-test-choice-box', x_expand: true});
        box.add_accessible_state(Atk.StateType.HORIZONTAL);
        const icon = new St.Bin({style_class: 'andromeda-test-choice-icon', y_align: Clutter.ActorAlign.CENTER,
            child: new St.Icon({icon_name: iconName, icon_size: 24})});
        icon.add_accessible_state(Atk.StateType.HORIZONTAL);
        box.add_child(icon);
        const text = column({style_class: 'andromeda-test-choice-text', x_expand: true});
        const heading = new St.BoxLayout({style_class: 'andromeda-test-choice-heading'});
        heading.add_accessible_state(Atk.StateType.HORIZONTAL);
        const titleLabel = label(title, 'andromeda-test-choice-title', false);
        titleLabel.x_expand = false;
        heading.add_child(titleLabel);
        if (recommended) {
            const badge = new St.BoxLayout({style_class: 'andromeda-test-badge', x_expand: false,
                y_align: Clutter.ActorAlign.CENTER, x_align: Clutter.ActorAlign.START});
            badge.add_accessible_state(Atk.StateType.HORIZONTAL);
            badge.add_child(new St.Icon({icon_name: 'starred-symbolic', icon_size: 12,
                y_align: Clutter.ActorAlign.CENTER}));
            const caption = label('Best for most people', '');
            caption.x_expand = false;
            badge.add_child(caption);
            heading.add_child(badge);
        }
        text.add_child(heading);
        text.add_child(label(subtitle, 'andromeda-test-choice-sub'));
        box.add_child(text);
        button.set_child(box);
        this._body.add_child(button);
        return button;
    }

    _rowVisible(key) {
        if (key === 'dynamic-color-style')
            return this._choices['dynamic-color-enabled'];
        if (key === 'dynamic-color-shell-style' || key === 'dynamic-color-apps-style')
            return this._choices['dynamic-color-enabled'] &&
                this._choices['dynamic-color-style'] === 'custom';
        if (key === 'phone-files-enabled')
            return this._choices['phone-enabled'];
        return true;
    }

    _phoneFilesPending() {
        return this._checks.packagesAvailable && this._choices['phone-enabled'] &&
            this._choices['phone-files-enabled'] && !GLib.find_program_in_path('sshfs');
    }

    _loginScreen() {
        return this._choices.loginScreen && this._checks.loginAvailable;
    }

    _bootAnimation() {
        return this._choices.bootAnimation && this._checks.bootAvailable;
    }

    _needsPassword() {
        return this._loginScreen() || this._bootAnimation() || this._phoneFilesPending();
    }

    _unavailableReason(key) {
        if (key === 'loginScreen' && !this._checks.loginAvailable)
            return this._checks.loginReason;
        if (key === 'bootAnimation' && !this._checks.bootAvailable)
            return this._checks.bootReason;
        if (key === 'magic-pointer-enabled' && !this._checks.magicAvailable)
            return this._checks.magicReason;
        return null;
    }

    _rows(rows, changed = null) {
        const group = column({style_class: 'andromeda-test-rows'});
        const actors = new Map();
        rows.forEach(([key, title, subtitle], index) => {
            const reason = this._unavailableReason(key);
            const available = !reason;
            if (!available)
                subtitle = reason;
            const row = new St.Button({style_class: 'andromeda-test-row', layout_manager: new SetupRowLayout(),
                reactive: available, can_focus: available, opacity: available ? 255 : 140,
                x_expand: true, accessible_name: title});
            row.add_accessible_state(Atk.StateType.HORIZONTAL);
            if (index === 0)
                row.add_style_class_name('andromeda-test-first');
            if (index === rows.length - 1)
                row.add_style_class_name('andromeda-test-last');
            const box = new St.BoxLayout({style_class: 'andromeda-test-row-box', x_expand: true});
            box.add_accessible_state(Atk.StateType.HORIZONTAL);
            const text = column({style_class: 'andromeda-test-row-text', x_expand: true,
                y_align: Clutter.ActorAlign.CENTER});
            text.add_child(label(title, 'andromeda-test-row-title'));
            if (subtitle)
                text.add_child(label(subtitle, 'andromeda-test-row-sub'));
            box.add_child(text);
            const options = OPTIONS[key];
            if (options) {
                const value = label(options.find(([name]) => name === this._choices[key])[1],
                    'andromeda-test-value', false);
                value.x_expand = false;
                value.y_align = Clutter.ActorAlign.CENTER;
                box.add_child(value);
                const chevron = new St.Icon({icon_name: 'pan-down-symbolic', icon_size: 16,
                    y_align: Clutter.ActorAlign.CENTER});
                box.add_child(chevron);
                row.accessible_role = Atk.Role.COMBO_BOX;
                const manager = new PopupMenu.PopupMenuManager(row);
                const menu = new PopupMenu.PopupMenu(chevron, 1.0, St.Side.TOP);
                Main.uiGroup.add_child(menu.actor);
                menu.actor.hide();
                manager.addMenu(menu);
                const items = [];
                const sync = () => {
                    for (const [name, item] of items)
                        item.setOrnament(name === this._choices[key]
                            ? PopupMenu.Ornament.CHECK : PopupMenu.Ornament.NO_DOT);
                };
                for (const [name, title] of options) {
                    const item = menu.addAction(title, () => {
                        this._choices[key] = name;
                        value.text = title;
                        sync();
                        changed?.();
                    });
                    items.push([name, item]);
                }
                sync();
                row.connect('clicked', () => menu.toggle());
                const focusId = menu.connect('open-state-changed', (_menu, open) => {
                    if (!open && row.mapped)
                        row.grab_key_focus();
                });
                row.connect('destroy', () => {
                    menu.disconnect(focusId);
                    manager.removeMenu(menu);
                    menu.destroy();
                });
            } else {
                const toggle = new PopupMenu.Switch(available && this._choices[key]);
                toggle.reactive = false;
                toggle.can_focus = false;
                toggle.add_accessible_state(Atk.StateType.HORIZONTAL);
                box.add_child(toggle);
                row.accessible_role = Atk.Role.CHECK_BOX;
                const sync = () => {
                    if (available && this._choices[key])
                        row.add_accessible_state(Atk.StateType.CHECKED);
                    else
                        row.remove_accessible_state(Atk.StateType.CHECKED);
                };
                sync();
                row.connect('clicked', () => {
                    if (!available)
                        return;
                    this._choices[key] = !this._choices[key];
                    toggle.state = this._choices[key];
                    sync();
                    changed?.();
                });
            }
            row.set_child(box);
            group.add_child(row);
            actors.set(key, row);
        });
        this._body.add_child(group);
        return actors;
    }

    _systemPage() {
        this._rows(SYSTEM, () => this._syncSystem());
        this._note = label('', 'andromeda-test-note');
        this._body.add_child(this._note);
        this._syncSystem();
        this._actions(['Back', () => this._showPage(this._choices.custom ? 'tools' : 'choose')],
            ['Next', () => this._showPage('restart')]);
    }

    _syncSystem() {
        const selected = this._loginScreen() || this._bootAnimation();
        this._note.text = selected
            ? "These change system files, so you'll be asked for your password when you press Restart now. Nothing changes before then."
            : this._phoneFilesPending()
                ? "You'll still be asked for your password at Restart now, to install apps Andromeda uses. You can turn the others on later in preferences."
                : "You won't need a password. You can turn the others on later in preferences.";
    }

    _authenticate() {
        if (this._auth === 'waiting')
            return;
        this._auth = 'waiting';
        this._syncRestart();
        const cancellable = new Gio.Cancellable();
        this._cancellable = cancellable;
        try {
            const process = Gio.Subprocess.new(['pkexec', '/usr/bin/true'], Gio.SubprocessFlags.NONE);
            this._process = process;
            process.wait_check_async(cancellable, (subprocess, result) => {
                let success = false;
                try {
                    success = subprocess.wait_check_finish(result);
                } catch (_error) {
                    // Cancellation, a wrong password and other failures share the red note.
                }
                if (this._destroyed || cancellable.is_cancelled())
                    return;
                this._process = null;
                this._cancellable = null;
                this._auth = success ? 'new' : 'failed';
                if (this._page === 'restart') {
                    if (success)
                        this._showPage('applying');
                    else
                        this._syncRestart();
                }
            });
        } catch (_error) {
            this._process = null;
            this._cancellable = null;
            this._auth = 'failed';
            this._syncRestart();
        }
    }

    _restartPage() {
        this._restartMessage = label('', 'andromeda-test-body');
        this._body.add_child(this._restartMessage);
        const desktop = this._choices['lock-screen-enabled'] ? 'Andromeda desktop and lock screen' : 'Andromeda desktop';
        const summaries = [`${desktop}, with ${this._choices.custom ? 'your settings' : 'the default settings'}`];
        if (this._loginScreen())
            summaries.push('Login screen look');
        if (this._bootAnimation())
            summaries.push('Boot animation');
        if (this._phoneFilesPending())
            summaries.push('Phone file browsing (sshfs)');
        const group = column({style_class: 'andromeda-test-rows'});
        summaries.forEach((text, index) => {
            const caption = label(text, 'andromeda-test-row-title');
            caption.x_align = Clutter.ActorAlign.START;
            const row = new St.Bin({style_class: 'andromeda-test-row andromeda-test-row-compact', x_expand: true,
                layout_manager: new SetupRowLayout(), child: caption});
            row.add_accessible_state(Atk.StateType.HORIZONTAL);
            if (index === 0)
                row.add_style_class_name('andromeda-test-first');
            if (index === summaries.length - 1)
                row.add_style_class_name('andromeda-test-last');
            group.add_child(row);
        });
        this._body.add_child(group);
        this._body.add_child(label(this._needsPassword()
            ? "You'll be asked for your password, then applying takes about a minute. Your open apps will close, so save your work first."
            : 'Your open apps will close, so save your work first.', 'andromeda-test-small'));
        this._syncRestart();
    }

    _syncRestart() {
        const needsPassword = this._needsPassword();
        const waiting = this._auth === 'waiting';
        const failed = this._auth === 'failed';
        this._restartMessage.text = failed
            ? "You didn't enter your password, so nothing changed and your computer hasn't restarted. Try again, or go back and turn these off."
            : 'Nothing has changed yet. Restarting turns on Andromeda and applies:';
        this._restartMessage.style_class = failed
            ? 'andromeda-test-note andromeda-test-note-bad' : 'andromeda-test-body';
        this._footer.destroy_all_children();
        const text = waiting ? 'Waiting…' : failed ? 'Try again' : 'Restart now';
        const button = this._actions(['Back', () => this._showPage('system')],
            [text, () => {
                if (needsPassword)
                    this._authenticate();
                else
                    this._showPage('applying');
            }], ['Later', () => {
                this._cancelAuthentication();
                this._saveState('ready', this._choices);
                this.close();
            }]);
        button.accessible_name = text;
        if (needsPassword) {
            const box = new St.BoxLayout({style_class: 'andromeda-test-restart-button'});
            box.add_accessible_state(Atk.StateType.HORIZONTAL);
            box.add_child(new St.Icon({icon_name: 'changes-prevent-symbolic', icon_size: 16,
                y_align: Clutter.ActorAlign.CENTER}));
            const caption = label(text, '', false);
            caption.x_expand = false;
            box.add_child(caption);
            button.set_child(box);
        }
        button.reactive = !waiting;
        button.can_focus = !waiting;
        if (waiting) {
            button.opacity = 100;
            this._focus(this._footer.get_first_child());
        }
    }

    _applyingPage() {
        this._body.add_child(label('Your computer will restart by itself when this is done. This takes about a minute.',
            'andromeda-test-body'));
        const meter = new SquiggleMeter();
        this._body.add_child(meter);
        const steps = [['Turning on Andromeda', 1500]];
        if (this._loginScreen())
            steps.push(['Setting up the login screen', 2500]);
        if (this._phoneFilesPending())
            steps.push(['Installing phone file browsing', 2000]);
        if (this._bootAnimation())
            steps.push(['Setting up the boot animation', 4000]);
        const stepRow = new St.BoxLayout({x_expand: true});
        stepRow.add_accessible_state(Atk.StateType.HORIZONTAL);
        const stepLabel = label(steps[0][0], 'andromeda-test-small', false);
        const stepCount = label(`1 of ${steps.length}`, 'andromeda-test-small', false);
        stepCount.x_expand = false;
        stepRow.add_child(stepLabel);
        stepRow.add_child(stepCount);
        this._body.add_child(stepRow);
        this._focus(this.contentLayout);
        const duration = steps.reduce((total, [, weight]) => total + weight, 0);
        let currentStep = 0;
        const timeline = new Clutter.Timeline({actor: meter, duration});
        this._applyTimeline = timeline;
        timeline.connectObject('new-frame', () => {
            if (this._destroyed || this._page !== 'applying' || this._applyTimeline !== timeline)
                return;
            meter.progress = timeline.get_progress();
            const elapsed = duration * meter.progress;
            let step = 0;
            let stepEnd = steps[0][1];
            while (elapsed >= stepEnd && step < steps.length - 1)
                stepEnd += steps[++step][1];
            if (step !== currentStep) {
                currentStep = step;
                stepLabel.text = steps[step][0];
                stepCount.text = `${step + 1} of ${steps.length}`;
            }
        }, 'completed', () => {
            if (this._destroyed || this._page !== 'applying' || this._applyTimeline !== timeline)
                return;
            meter.progress = 1;
            timeline.disconnectObject(this);
            timeline.set_actor(null);
            this._applyTimeline = null;
            this._applyTimeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 400, () => {
                this._applyTimeout = 0;
                if (!this._destroyed && this._page === 'applying') {
                    this._saveState('finished', this._choices);
                    this._showPage('finished');
                }
                return GLib.SOURCE_REMOVE;
            });
        }, this);
        timeline.start();
    }

    _finishedPage() {
        this._body.add_child(label("Nothing was changed and your computer won't restart. A real setup would have done this:",
            'andromeda-test-body'));
        const lines = SETTINGS.flatMap(([key, , , value]) => {
            const effective = this._unavailableReason(key) ? false : this._choices[key];
            const saved = key === 'phone-files-enabled' || this._rowVisible(key);
            return saved && effective !== value
                ? [`Set ${key} to ${effective}`] : [];
        });
        if (!this._choices['lock-screen-enabled'])
            lines.push('Set lock-screen-enabled to false');
        if (!lines.length)
            lines.push("Use all of Andromeda's defaults");
        lines.push('Turn on Andromeda');
        if (this._loginScreen())
            lines.push('andromeda-admin install');
        if (this._bootAnimation())
            lines.push('andromeda-admin plymouth-enable');
        if (this._phoneFilesPending())
            lines.push('Install sshfs');
        lines.push('systemctl reboot');
        const list = column({style_class: 'andromeda-test-dry-run'});
        for (const line of lines)
            list.add_child(label(line, 'andromeda-test-command'));
        this._body.add_child(list);
        this._actions(['Run again', () => {
            this._choices = defaultChoices();
            this._path = 'recommended';
            this._auth = 'new';
            this._showPage('welcome');
        }], ['Close', () => this.close()]);
    }
});
