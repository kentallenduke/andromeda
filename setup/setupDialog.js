import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as Animation from 'resource:///org/gnome/shell/ui/animation.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as ModalDialog from 'resource:///org/gnome/shell/ui/modalDialog.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import * as Config from 'resource:///org/gnome/shell/misc/config.js';

import {glintAssistant} from '../lib/assistants.js';
import {findInstalledChromium, FIREWALL_FEATURES, firewallStatus, hardRequirementsMet, readSetupPower,
    runChecks} from '../lib/compatibility.js';
import {hasEnabledGSConnect, KDE_CONNECT_BUS_NAME, phoneConflict} from '../lib/phoneConflict.js';
import {playQuickShareSound} from '../lib/quickShareSounds.js';
import {setupAdminStatus, wifiDirectStatus, WIFI_DIRECT_PACKAGE_REQUIRED} from '../lib/adminHelper.js';
import {hasNautilusPython} from '../lib/toteScripts.js';
import {cubicBezierEase, drawSquiggle} from '../lib/squiggle.js';
import {animationElapsed, easeActor, EMPHASIZED_DECELERATE, motionTime} from '../lib/motion.js';
import {setLabelLayoutAttributes} from '../lib/textLayout.js';
import {DURATIONS, ILLUSTRATIONS, SIZE as ILLUSTRATION_SIZE} from './illustrations.js';

export const RELEASE_TAG = 'Beta';

const CHOICE_KEYS = {
    glint: 'magic-pointer-enabled',
    quickShare: 'quick-share-enabled',
    phone: 'phone-enabled',
    phoneFiles: 'phone-files-enabled',
    webSuggestions: 'drawer-web-suggestions',
    dictation: 'rambler-enabled',
};
const OPT_PAGES = {
    glint: {
        title: 'Glint', icon: 'magic-pointer-symbolic',
        body: 'Wiggle the pointer over anything on screen to ask an assistant about it, or act on text, links and images.',
        note: 'What you point at is sent to the assistant you pick, under your account there.',
    },
    quickShare: {
        title: 'Swoop Share', icon: 'send-to-symbolic',
        body: 'Works with Quick Share on Android phones and Windows PCs, and with LocalSend on iPhone.',
    },
    phone: {
        title: 'Phone Link', icon: 'phone-symbolic',
        body: "See your Android phone's battery, notifications and files from the taskbar.",
        note: "Scan the code to get the KDE Connect app while setup finishes. You'll pair at the end.",
    },
    webSuggestions: {
        title: 'Web suggestions in search', icon: 'system-search-symbolic',
        body: 'Get suggestions from your search engine as you type in the app drawer.',
        note: 'What you type is sent to your search engine. Apps and files are always searched on this computer.',
    },
    dictation: {
        title: 'Dictation', icon: 'andromeda-microphone-symbolic', releaseTag: 'Beta',
        body: "Talk instead of typing. Hold Super+D, or pick Dictate in Drop-in, and clean text is typed where you're typing.",
        note: 'Speech is turned into text on this computer and never sent anywhere. Turning it on downloads the speech engine and its English model, about 600 MB.',
    },
};
const LOOKS = {light: 'Light', dark: 'Dark', auto: 'Auto'};
const SURFACES = {solid: 'Solid', glass: 'Frosted glass'};
const VISIBILITIES = {hidden: 'Hidden', everyone: 'Everyone nearby'};

export function defaultChoices() {
    return {glint: true, quickShare: true, quickShareVisibility: 'hidden', phone: true, webSuggestions: false,
        dictation: false, look: 'auto', wifiDirect: true, installChromium: true, phoneFiles: true, toteScripts: true};
}

function parseChoices(saved) {
    if (typeof saved === 'string') {
        try {
            saved = JSON.parse(saved);
        } catch {
            return null;
        }
    }
    return typeof saved === 'object' ? saved : null;
}

export function normalizeChoices(saved) {
    saved = parseChoices(saved);
    const choices = defaultChoices();
    for (const key of Object.keys(OPT_PAGES)) {
        const value = saved?.[key] ?? saved?.[CHOICE_KEYS[key]];
        if (typeof value === 'boolean')
            choices[key] = value;
    }
    if (typeof saved?.quickShareVisibility === 'string' && Object.hasOwn(VISIBILITIES, saved.quickShareVisibility))
        choices.quickShareVisibility = saved.quickShareVisibility;
    if (typeof saved?.quickShareVisibilityPending === 'string' && Object.hasOwn(VISIBILITIES, saved.quickShareVisibilityPending))
        choices.quickShareVisibilityPending = saved.quickShareVisibilityPending;
    if (typeof saved?.look === 'string' && Object.hasOwn(LOOKS, saved.look))
        choices.look = saved.look;
    // Preserve saved Tool opt-outs for Wi-Fi Direct and Stash scripts.
    const hasNewShape = Object.keys(OPT_PAGES).some(key => typeof saved?.[key] === 'boolean');
    choices.wifiDirect = choices.quickShare && (!hasNewShape || saved.wifiDirect !== false);
    choices.installChromium = choices.glint;
    choices.phoneFiles = choices.phone;
    choices.toteScripts = !hasNewShape || saved.toteScripts !== false;
    return choices;
}

export function resumeSetupPage(saved, checks) {
    if (!hardRequirementsMet(checks))
        return 'check';
    if (checks.dictationAvailable && typeof saved?.dictation !== 'boolean')
        return 'dictation';
    return 'ready';
}

export function choiceSettings(choices) {
    return {...Object.fromEntries(Object.entries(CHOICE_KEYS).map(([choice, key]) => [key, choices[choice]])),
        'drawer-web-suggestions-asked': true};
}

function currentChoices(settings, colorScheme, saved, visibility) {
    const choices = {};
    for (const key of Object.keys(OPT_PAGES))
        choices[key] = settings.get_boolean(CHOICE_KEYS[key]);
    return normalizeChoices({...choices, quickShareVisibility: visibility ?? normalizeChoices(saved).quickShareVisibility,
        look: settings.get_string('dark-theme-schedule') === 'none'
            ? colorScheme === 'prefer-dark' ? 'dark' : 'light' : 'auto'});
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
    const isTitle = styleClass === 'andromeda-setup-title';
    setLabelLayoutAttributes(actor, (attrs, resourceScale) => {
        const theme = St.ThemeContext.get_for_stage(global.stage);
        // Other labels keep their natural metrics at text scale 1.
        if (!isTitle && theme.get_resolution() === 96 * theme.scale_factor)
            return;
        // St resolves em against the scaled font. Clutter scales it for the render buffer.
        const lineHeight = actor.get_theme_node().get_length('-andromeda-line-height');
        if (lineHeight)
            attrs.change(Pango.attr_line_height_new_absolute(Math.round(lineHeight * resourceScale * Pango.SCALE)));
    });
    actor.add_accessible_state(Atk.StateType.HORIZONTAL);
    return actor;
}

const SetupRowLayout = GObject.registerClass({GTypeName: 'AndromedaSetupRowLayout'},
class SetupRowLayout extends Clutter.BinLayout {
    vfunc_get_preferred_height(container, width) {
        const [minimum, natural] = super.vfunc_get_preferred_height(container, width);
        // St's min-height replaces the measured minimum. The scrolling body
        // needs the full height of the wrapped text in its minimum request.
        const floor = container.get_theme_node().get_length('-andromeda-row-min-height');
        return [Math.max(floor, minimum), Math.max(floor, natural)];
    }
});

const SetupCardLayout = GObject.registerClass({GTypeName: 'AndromedaSetupCardLayout'},
class SetupCardLayout extends Clutter.BinLayout {
    vfunc_get_preferred_height(container, width) {
        // Measure the page alone. The accessibility sheet overlays it.
        const [minimum, natural] = container.get_first_child().get_preferred_height(width);
        const floor = container.get_theme_node().get_length('-andromeda-card-min-height');
        return [minimum, Math.max(minimum, Math.min(this.heightLimit ?? Infinity, Math.max(floor, natural)))];
    }
});

const WAVE_SPEED = 0.5; // Wavelengths per second.

const SquiggleMeter = GObject.registerClass({
    GTypeName: 'AndromedaSetupSquiggleMeter',
    Properties: {
        'progress': GObject.ParamSpec.double('progress', null, null,
            GObject.ParamFlags.READWRITE, 0, 1, 0),
    },
}, class SquiggleMeter extends St.DrawingArea {
    _init() {
        super._init({style_class: 'andromeda-setup-meter', x_expand: true});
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
        delta = animationElapsed(delta);
        const amplitude = this._amplitude;
        const phase = this._phase;
        const transition = this._amplitudeTransition;
        if (transition) {
            transition.elapsed = Math.min(motionTime(500), transition.elapsed + delta);
            const t = transition.elapsed / motionTime(500);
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

const SetupIllustration = GObject.registerClass({GTypeName: 'AndromedaSetupIllustration'},
class SetupIllustration extends St.DrawingArea {
    _init(page, animationsEnabled) {
        const interactive = page === 'glint';
        super._init({style_class: 'andromeda-setup-illustration', reactive: interactive,
            track_hover: interactive, x_align: Clutter.ActorAlign.CENTER});
        this._page = page;
        this._animationsEnabled = animationsEnabled;
        this._time = null;
        this._clock = 0;
        this._reversals = [];
        this._resetWiggle();
        this.connect('repaint', () => this._repaint());
        this.connect('notify::mapped', () => this._syncAnimation());
        this.connect('destroy', () => this.stop());
        if (interactive) {
            this.connect('motion-event', (_actor, event) => this._onMotion(event));
            this.connect('notify::hover', () => {
                if (!this.hover)
                    this._resetWiggle();
            });
        } else if (page === 'phone') {
            this.connect('stage-views-changed', () => this.queue_repaint());
        }
    }

    setAnimationsEnabled(enabled) {
        this._animationsEnabled = enabled;
        this._syncAnimation();
    }

    _syncAnimation() {
        const duration = DURATIONS[this._page];
        if (!this.mapped) {
            this.stop();
        } else if (!this._animationsEnabled) {
            this._stopTimeline();
            this.queue_repaint();
        } else if (duration && !this._timeline) {
            this._clockBase = this._clock;
            this._time = this._clock;
            this._timeline = new Clutter.Timeline({actor: this, duration, repeat_count: -1});
            this._timeline.connectObject('new-frame', (timeline, elapsed) => {
                this._time = this._clockBase + (timeline.get_current_repeat() * duration + elapsed) / 1000;
                this._clock = this._time;
                if (!this._tryPoint)
                    this.queue_repaint();
            }, this);
            this._timeline.start();
        }
    }

    _stopTimeline() {
        if (this._timeline) {
            this._timeline.stop();
            this._timeline.disconnectObject(this);
            this._timeline.set_actor(null);
            this._timeline = null;
        }
        this._time = null;
    }

    stop() {
        this._stopTimeline();
        if (this._tryTimeout)
            GLib.source_remove(this._tryTimeout);
        this._tryTimeout = 0;
        this._tryPoint = null;
        this._resetWiggle();
    }

    _resetWiggle() {
        this._lastX = null;
        this._direction = 0;
        this._reversals.length = 0;
    }

    _onMotion(event) {
        const [inside, x, y] = this.transform_stage_point(...event.get_coords());
        const box = this.allocation;
        const width = box.x2 - box.x1, height = box.y2 - box.y1;
        if (!this.hover || !inside || x < 0 || x >= width || y < 0 || y >= height)
            return Clutter.EVENT_PROPAGATE;
        const scale = Math.min(width, height) / ILLUSTRATION_SIZE;
        const point = [Math.round((x - (width - ILLUSTRATION_SIZE * scale) / 2) / scale),
            Math.round((y - (height - ILLUSTRATION_SIZE * scale) / 2) / scale)];
        if (this._tryPoint) {
            if (this._followPointer) {
                this._tryPoint = point;
                this.queue_repaint();
            }
            return Clutter.EVENT_PROPAGATE;
        }
        const direction = this._lastX === null ? 0 : Math.sign(x - this._lastX);
        this._lastX = x;
        if (direction) {
            if (this._direction && direction !== this._direction) {
                const now = GLib.get_monotonic_time();
                this._reversals = this._reversals.filter(time => now - time <= 700_000);
                this._reversals.push(now);
                if (this._reversals.length === 5)
                    this.showDemo(point);
            }
            this._direction = direction;
        }
        return Clutter.EVENT_PROPAGATE;
    }

    showDemo(point = null) {
        this._resetWiggle();
        this._followPointer = point !== null;
        this._tryPoint = point ?? [ILLUSTRATION_SIZE / 2, ILLUSTRATION_SIZE / 2];
        if (this._tryTimeout)
            GLib.source_remove(this._tryTimeout);
        this._tryTimeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 3500, () => {
            this._tryTimeout = 0;
            this._tryPoint = null;
            this._resetWiggle();
            this.queue_repaint();
            return GLib.SOURCE_REMOVE;
        });
        this.queue_repaint();
    }

    _repaint() {
        const cr = this.get_context();
        try {
            const [width, height] = this.get_surface_size();
            const node = this.get_theme_node();
            const ink = property => {
                const [found, color] = node.lookup_color(property, false);
                return found ? [color.red / 255, color.green / 255, color.blue / 255] : undefined;
            };
            const state = {
                dark: St.Settings.get().color_scheme === St.SystemColorScheme.PREFER_DARK,
                accent: ink('-andromeda-illustration-accent'),
                point: this._tryPoint,
            };
            if (this._page === 'phone') {
                const monitor = Main.layoutManager.primaryMonitor;
                state.rasterScale = this.get_resource_scale();
                state.pixelScale = this.peek_stage_views()[0]?.get_scale() ??
                    (monitor ? global.display.get_monitor_scale(monitor.index) : state.rasterScale);
            }
            ILLUSTRATIONS[this._page](cr, width, height, this._time, state);
        } finally {
            cr.$dispose();
        }
    }
});

export const SetupDialog = GObject.registerClass({GTypeName: 'AndromedaSetupDialog'},
class SetupDialog extends ModalDialog.ModalDialog {
    _init(state, gate, pretend) {
        super._init({styleClass: 'andromeda-setup-dialog', destroyOnClose: true});
        this._gate = gate;
        this._settings = gate.settings;
        this._desktopSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        this._originalScheme = this._desktopSettings.get_string('color-scheme');
        this._rerun = state.rerun === true;
        const saved = parseChoices(state.choices);
        this._choices = this._rerun
            ? currentChoices(this._settings, this._originalScheme, saved, gate.quickShareVisibility)
            : normalizeChoices(saved);
        this._firewallAllowed = '';
        this._saveState = (stage, choices) => {
            try {
                gate.saveState(stage, choices);
                return true;
            } catch (error) {
                this._failure = {what: 'Andromeda', message: error.message};
                this._showPage('failed');
                return false;
            }
        };
        this._pretend = pretend;
        this._runChecks();
        this._wifiDirectReason = this._checks.atomic ? WIFI_DIRECT_PACKAGE_REQUIRED : null;
        this._auth = 'new';
        this._destroyed = false;
        this._phoneOwners = {};
        this._shellSettings = new Gio.Settings({schema_id: 'org.gnome.shell'});
        this._packaged = GLib.file_test(GLib.build_filenamev([gate.path, 'paths.json']), GLib.FileTest.IS_REGULAR);
        this._surfacePreviews = new Map();
        this._card = this.dialogLayout._dialog;
        this._stack = setupCardStack(this);
        this._theme = St.ThemeContext.get_for_stage(global.stage);
        this._shellStyle = St.Settings.get();
        const syncMotion = () => this._illustration?.setAnimationsEnabled(this._animationsEnabled());
        this._shellStyle.connectObject('notify::color-scheme', () => this._queueStyle(),
            'notify::enable-animations', syncMotion, this);
        this._desktopSettings.connectObject('changed::enable-animations', syncMotion, this);
        this._theme.connectObject('notify::scale-factor', () => this._queueStyle(), this);
        global.display.connectObject('workareas-changed', () => this._queueStyle(), this);
        Main.layoutManager.connectObject('monitors-changed', () => this._queueStyle(), this);
        this._settings.connectObject('changed::bold-text-enabled', () => this._syncBoldText(), this);
        this._syncBoldText();
        this._syncStyle();
        this.connect('captured-event', (_actor, event) => this._onKey(event));
        this.connect('destroy', () => this._cleanup());
        this._resuming = !this._rerun && state.stage === 'ready';
        const page = this._resuming
            ? resumeSetupPage(saved, this._checks) : 'welcome';
        this._checkShown = page === 'check';
        this._refreshChecks();
        this._showPage(page);
    }

    _fadeOpen() {
        super._fadeOpen();
        this._monitorConstraint.primary = true;
    }

    _queueStyle() {
        if (this._styleIdle)
            return;
        this._styleIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._styleIdle = 0;
            this._syncStyle();
            return GLib.SOURCE_REMOVE;
        });
    }

    _syncStyle() {
        if (this._shellStyle.color_scheme === St.SystemColorScheme.PREFER_DARK)
            this._card.add_style_class_name('andromeda-setup-dark');
        else
            this._card.remove_style_class_name('andromeda-setup-dark');
        this._syncSurfacePreviews();
        const area = Main.layoutManager.primaryMonitor
            ? Main.layoutManager.getWorkAreaForMonitor(Main.layoutManager.primaryIndex) : global.stage;
        this._showIllustration = sizeSetupCard(this._card, this._stack, area, this._theme.scale_factor);
        if (this._illustrationColumn) {
            this._illustrationColumn.visible = this._showIllustration;
            if (this._illustration.mapped)
                this._illustration.queue_repaint();
        }
    }

    _syncBoldText() {
        if (this._settings.get_boolean('bold-text-enabled'))
            this._card.add_style_class_name('andromeda-setup-bold');
        else
            this._card.remove_style_class_name('andromeda-setup-bold');
    }

    _onKey(event) {
        if (event.type() !== Clutter.EventType.KEY_PRESS)
            return Clutter.EVENT_PROPAGATE;
        const key = event.get_key_symbol();
        if (key === Clutter.KEY_Escape) {
            if (this._sheet) {
                this._closeAccessibility();
            } else if (this._page !== 'applying' && !this._restarting) {
                this._cancelAuthentication();
                this.close();
            }
            return Clutter.EVENT_STOP;
        }
        if (this._sheet && [Clutter.KEY_Tab, Clutter.KEY_ISO_Left_Tab].includes(key)) {
            const backwards = key === Clutter.KEY_ISO_Left_Tab || event.get_state() & Clutter.ModifierType.SHIFT_MASK;
            this._sheet.navigate_focus(global.stage.key_focus,
                backwards ? St.DirectionType.TAB_BACKWARD : St.DirectionType.TAB_FORWARD, true);
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    }

    close(timestamp) {
        // Nothing may ask for a password while the dialog fades out.
        if (this._auth === 'waiting')
            this._cancelAuthentication();
        this._clearPhonePairing();
        super.close(timestamp);
    }

    _cleanup() {
        this._destroyed = true;
        this._clearPhonePairing();
        this._checkCancellable?.cancel();
        if (this._styleIdle)
            GLib.source_remove(this._styleIdle);
        this._styleIdle = 0;
        this._shellStyle.disconnectObject(this);
        this._desktopSettings.disconnectObject(this);
        this._theme.disconnectObject(this);
        global.display.disconnectObject(this);
        Main.layoutManager.disconnectObject(this);
        this._settings.disconnectObject(this);
        this._cancelAuthentication();
        this._saveState = null;
        this._gate = null;
        this._settings = this._desktopSettings = this._shellSettings = null;
        this._illustration = this._illustrationColumn = null;
    }

    _cancelAuthentication() {
        this._gate.cancel();
        this._auth = 'new';
    }

    _choiceAvailable(page) {
        if (page === 'glint')
            return this._checks.magicAvailable || this._checks.chromiumAvailable || this._checks.flatpakChromiumAvailable ||
                glintAssistant(this._settings).id === 'local';
        if (page === 'quickShare' || page === 'phone')
            return this._checks.phone.available;
        if (page === 'dictation')
            return this._checks.dictationAvailable;
        return true;
    }

    _flow() {
        const [welcome, ...pages] = this._dotPages;
        return [welcome, ...(this._checkShown ? ['check'] : []), ...pages, 'ready'];
    }

    _goNext() {
        const flow = this._flow();
        this._showPage(flow[flow.indexOf(this._page) + 1], 1);
    }

    _goBack() {
        const flow = this._flow();
        this._showPage(flow[flow.indexOf(this._page) - 1], -1);
    }

    _showPage(page, direction = 0, devices = null) {
        this._clearPhonePairing();
        this._restarting = false;
        if (page !== 'ready' && page !== 'applying') {
            if (this._auth === 'waiting')
                this._cancelAuthentication();
            this._auth = 'new';
        }
        this._page = page;
        this._illustration?.stop();
        this._illustration = this._illustrationColumn = null;
        this._surfacePreviews.clear();
        this.contentLayout.destroy_all_children();
        const step = this._dotPages.indexOf(page);
        if (step !== -1)
            this.contentLayout.add_child(this._dots(step));
        this._body = column({style_class: 'andromeda-setup-body-box', x_expand: true});
        const scroll = this._scroll(this._body);
        this.contentLayout.add_child(scroll);
        this._footer = null;
        if (page !== 'applying') {
            this._footer = new St.BoxLayout({style_class: 'andromeda-setup-actions', x_expand: true});
            this._footer.add_accessible_state(Atk.StateType.HORIZONTAL);
            this.contentLayout.add_child(this._footer);
        }
        if (Object.hasOwn(OPT_PAGES, page)) {
            this._optPage(page);
        } else {
            const titles = {check: 'Checking your computer', look: 'Choose a look',
                ready: this._rerun ? 'Ready to save your changes' : 'Ready to turn on',
                applying: 'Setting up Andromeda', failed: "Couldn't finish setup"};
            if (titles[page])
                this._heading(this._body, titles[page]);
            switch (page) {
            case 'welcome':
                this._welcomePage();
                break;
            case 'check':
                this._checkPage();
                break;
            case 'look':
                this._lookPage();
                break;
            case 'ready':
                this._readyPage();
                break;
            case 'applying':
                this._applyingPage();
                break;
            case 'connectPhone':
                this._connectPhonePage(devices);
                break;
            case 'done':
                this._donePage();
                break;
            case 'failed':
                this._failedPage();
                break;
            }
        }
        if (direction && this._animationsEnabled()) {
            this._body.translation_x = direction * 24 * this._theme.scale_factor;
            this._body.opacity = 0;
            easeActor(this._body, {translation_x: 0, opacity: 255, duration: 200}, EMPHASIZED_DECELERATE);
        }
    }

    _animationsEnabled() {
        return this._desktopSettings.get_boolean('enable-animations') && this._shellStyle.enable_animations;
    }

    _scroll(child) {
        const scroll = new St.ScrollView({style_class: 'andromeda-setup-scroll',
            x_expand: true, y_expand: true, overlay_scrollbars: false,
            hscrollbar_policy: St.PolicyType.NEVER, vscrollbar_policy: St.PolicyType.AUTOMATIC, child});
        scroll.add_accessible_state(Atk.StateType.HORIZONTAL);
        return scroll;
    }

    _dots(step) {
        const n = this._dotPages.length;
        const dots = new St.BoxLayout({style_class: 'andromeda-setup-dots', x_align: Clutter.ActorAlign.END,
            accessible_name: `Step ${step + 1} of ${n}`});
        dots.add_accessible_state(Atk.StateType.HORIZONTAL);
        for (let i = 0; i < n; i++) {
            dots.add_child(new St.Widget({style_class: i === step
                ? 'andromeda-setup-dot andromeda-setup-dot-current' : 'andromeda-setup-dot'}));
        }
        return dots;
    }

    _heading(parent, title) {
        parent.add_child(label(title, 'andromeda-setup-title'));
        this.dialogLayout.accessible_name = title;
    }

    _featurePage(page, title, body, iconName, {releaseTag = null} = {}) {
        const row = new St.BoxLayout({style_class: 'andromeda-setup-feature', x_expand: true});
        row.add_accessible_state(Atk.StateType.HORIZONTAL);
        const text = column({style_class: 'andromeda-setup-body-box', x_expand: true,
            y_align: Clutter.ActorAlign.CENTER});
        const iconProps = /^(andromeda|magic-pointer)-/.test(iconName)
            ? {gicon: new Gio.FileIcon({file: Gio.File.new_for_path(`${this._gate.path}/icons/${iconName}.svg`)})}
            : {icon_name: iconName};
        const icon = new St.Bin({style_class: 'andromeda-setup-feature-icon', x_align: Clutter.ActorAlign.START,
            child: new St.Icon({...iconProps, icon_size: 24})});
        icon.add_accessible_state(Atk.StateType.HORIZONTAL);
        if (releaseTag) {
            const iconRow = new St.BoxLayout({style_class: 'andromeda-setup-feature-icon-row',
                x_align: Clutter.ActorAlign.START});
            iconRow.add_accessible_state(Atk.StateType.HORIZONTAL);
            icon.y_align = Clutter.ActorAlign.CENTER;
            iconRow.add_child(icon);
            iconRow.add_child(new St.Label({text: releaseTag, style_class: 'andromeda-setup-beta',
                y_align: Clutter.ActorAlign.CENTER}));
            text.add_child(iconRow);
        } else {
            text.add_child(icon);
        }
        this._heading(text, title);
        text.add_child(label(body, 'andromeda-setup-body'));
        row.add_child(text);
        this._illustrationColumn = column({style_class: 'andromeda-setup-art-column',
            visible: this._showIllustration, y_align: Clutter.ActorAlign.CENTER});
        const art = this._illustration = new SetupIllustration(page, this._animationsEnabled());
        this._illustrationColumn.add_child(art);
        if (page === 'glint') {
            const hint = this._button('', () => art.showDemo(),
                'andromeda-setup-text-button andromeda-setup-try-it');
            hint.set_child(label('Wiggle your pointer here to try it', 'andromeda-setup-note'));
            hint.accessible_name = 'Show me';
            this._illustrationColumn.add_child(hint);
        }
        row.add_child(this._illustrationColumn);
        this._body.add_child(row);
        return text;
    }

    _welcomePage() {
        this._featurePage('welcome', 'Welcome to Andromeda',
            "A Googlebook-style desktop for GNOME. Setup takes a couple of minutes, and you can keep working when it's done.",
            'computer-symbolic', {releaseTag: RELEASE_TAG});
        this._actions(['Accessibility', button => this._openAccessibility(button), 'preferences-desktop-accessibility-symbolic'],
            ['Get started', () => this._start()], ['Not now', () => this.close()]);
    }

    async _start() {
        await this._checksPending;
        if (this._destroyed || this.state === ModalDialog.State.CLOSING || this._page !== 'welcome' || this._sheet)
            return;
        this._checkShown = !hardRequirementsMet(this._checks) || this._checkRows().some(row => row.state !== 'ok');
        this._goNext();
    }

    _focus(actor) {
        this.setInitialKeyFocus(actor);
        if (this.mapped)
            actor.grab_key_focus();
    }

    _button(text, action, style = '', iconName = null) {
        const button = new St.Button({label: text, can_focus: true, reactive: true,
            style_class: `andromeda-setup-button ${style}`});
        if (iconName) {
            const box = new St.BoxLayout({style_class: 'andromeda-setup-button-content'});
            box.add_accessible_state(Atk.StateType.HORIZONTAL);
            box.add_child(new St.Icon({icon_name: iconName, icon_size: 16,
                y_align: Clutter.ActorAlign.CENTER}));
            box.add_child(label(text, '', false));
            button.set_child(box);
            button.accessible_name = text;
        }
        button.connect('clicked', () => action(button));
        return button;
    }

    _actions(left, primary, secondary = null, primaryEnabled = true, focusSecondary = false, focusActor = null) {
        if (left) {
            const [text, action, icon] = left;
            this._footer.add_child(this._button(text, action, 'andromeda-setup-text-button', icon));
        }
        this._footer.add_child(new St.Widget({x_expand: true}));
        const secondaryButton = secondary ? this._button(...secondary) : null;
        if (secondaryButton)
            this._footer.add_child(secondaryButton);
        const [text, action, icon] = primary;
        const button = this._button(text, action, 'andromeda-setup-primary', icon);
        this._setActionEnabled(button, primaryEnabled);
        this._footer.add_child(button);
        this._focus(focusActor ?? (!primaryEnabled || focusSecondary ? secondaryButton : button));
        return button;
    }

    _setActionEnabled(button, enabled) {
        button.reactive = button.can_focus = enabled;
        button.opacity = enabled ? 255 : 110;
    }

    _openAccessibility(button) {
        if (this._sheet)
            return;
        this._accessibilityButton = button;
        this._sheetShade = new St.Widget({style_class: 'andromeda-setup-sheet-shade', reactive: true,
            x_expand: true, y_expand: true});
        this._stack.add_child(this._sheetShade);
        this._sheet = column({style_class: 'andromeda-setup-sheet', x_expand: true, y_align: Clutter.ActorAlign.END,
            accessible_name: 'Accessibility', accessible_role: Atk.Role.PANEL,
            offscreen_redirect: Clutter.OffscreenRedirect.AUTOMATIC_FOR_OPACITY});
        this._sheet.add_child(label('Accessibility', 'andromeda-setup-title'));
        const group = column({style_class: 'andromeda-setup-rows'});
        const desktop = this._desktopSettings;
        const entries = [
            ['Large Text', 'Bigger text everywhere, starting now',
                () => desktop.get_double('text-scaling-factor') !== 1, enabled => {
                    if (enabled)
                        desktop.set_double('text-scaling-factor', 1.25);
                    else
                        desktop.reset('text-scaling-factor');
                }],
            ['Bold text', 'Heavier text, easier to read',
                () => this._settings.get_boolean('bold-text-enabled'),
                enabled => this._settings.set_boolean('bold-text-enabled', enabled)],
            ['Reduce motion', 'Fewer animations',
                () => !desktop.get_boolean('enable-animations'),
                enabled => desktop.set_boolean('enable-animations', !enabled)],
        ];
        entries.forEach(([title, subtitle, checked, set], index) => {
            const row = this._row(group, entries.length, index, title, subtitle, true);
            row.accessible_role = Atk.Role.CHECK_BOX;
            const toggle = new PopupMenu.Switch(checked());
            toggle.reactive = toggle.can_focus = false;
            toggle.add_accessible_state(Atk.StateType.HORIZONTAL);
            row.child.add_child(toggle);
            const sync = () => {
                toggle.state = checked();
                this._setChecked(row, toggle.state);
            };
            row.connect('clicked', () => {
                set(!checked());
                sync();
            });
            sync();
        });
        this._sheet.add_child(this._scroll(group));
        const done = this._button('Done', () => this._closeAccessibility(), 'andromeda-setup-primary');
        done.x_align = Clutter.ActorAlign.END;
        this._sheet.add_child(done);
        if (this._animationsEnabled())
            this._sheet.translation_y = Math.round(this._stack.allocation.y2 - this._stack.allocation.y1);
        this._stack.add_child(this._sheet);
        if (this._sheet.translation_y)
            easeActor(this._sheet, {translation_y: 0, duration: 300}, EMPHASIZED_DECELERATE);
        this._focus(done);
    }

    _closeAccessibility() {
        this._sheet.destroy();
        this._sheetShade.destroy();
        this._sheet = this._sheetShade = null;
        this._focus(this._accessibilityButton);
        this._accessibilityButton = null;
    }

    _runChecks() {
        this._checks = runChecks({shellVersion: Config.PACKAGE_VERSION, pretend: this._pretend,
            sessionMode: Main.sessionMode.currentMode});
        this._dotPages = ['welcome', ...Object.keys(OPT_PAGES).filter(page => this._choiceAvailable(page)), 'look'];
    }

    async _checkPhone(cancellable) {
        try {
            // One snapshot; do not activate a competing phone service.
            const owners = await new Promise((resolve, reject) => {
                Gio.DBus.session.call('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus',
                    'ListNames', null, new GLib.VariantType('(as)'), Gio.DBusCallFlags.NONE, 2000,
                    cancellable, (bus, result) => {
                        try {
                            const [names] = bus.call_finish(result).deep_unpack();
                            resolve(Object.fromEntries(names.map(name => [name, true])));
                        } catch (error) {
                            reject(error);
                        }
                    });
            });
            if (!cancellable.is_cancelled())
                this._phoneOwners = owners;
        } catch (error) {
            if (!cancellable.is_cancelled())
                console.warn(`Andromeda setup: checking phone services: ${error.message}`);
        }
    }

    _replacesGSConnect() {
        return this._settings.get_boolean('extension-guard-enabled') &&
            !this._settings.get_boolean('extension-guard-developer-mode') && !this._phoneOwners[KDE_CONNECT_BUS_NAME] &&
            hasEnabledGSConnect(this._shellSettings.get_strv('enabled-extensions'));
    }

    _phoneSubtitle(replacesGSConnect = this._replacesGSConnect()) {
        if (replacesGSConnect)
            return 'Setup turns off GSConnect. Phone Link replaces it';
        const conflict = phoneConflict(this._phoneOwners, this._shellSettings.get_strv('enabled-extensions'));
        return conflict ? `${conflict.name} is running. Turn it off to use Phone Link` : null;
    }

    _refreshChecks() {
        this._checkCancellable?.cancel();
        const cancellable = this._checkCancellable = new Gio.Cancellable();
        const refreshPage = pages => {
            if (!cancellable.is_cancelled() && this.state !== ModalDialog.State.CLOSING && pages.includes(this._page))
                this._showPage(this._page);
        };
        const power = readSetupPower(cancellable).then(level => {
            if (!cancellable.is_cancelled())
                this._batteryLevel = level;
        });
        this._checksPending = Promise.all([this._checkPhone(cancellable), power]).then(() =>
            refreshPage(['check', 'phone', 'ready']));
        const checks = [];
        if (!this._gate.dryRun && this._choiceAvailable('quickShare'))
            checks.push(this._checkWifiDirect(cancellable));
        if (!this._gate.dryRun && this._rerun) {
            checks.push(setupAdminStatus(this._gate.path, cancellable).then(status => {
                if (!cancellable.is_cancelled())
                    this._adminStatus = status;
            }).catch(() => {}));
        }
        this._adminPending = checks.length > 0;
        Promise.all(checks).then(() => {
            if (cancellable.is_cancelled())
                return;
            this._adminPending = false;
            refreshPage(['ready']);
        });
    }

    async _checkWifiDirect(cancellable) {
        let status;
        try {
            status = await wifiDirectStatus(this._gate.path, cancellable);
        } catch (error) {
            status = {reason: error.message};
        }
        if (!cancellable.is_cancelled())
            this._wifiDirectReason = status.reason;
    }

    _checkAgain() {
        this._runChecks();
        this._refreshChecks();
        this._showPage('check');
    }

    _powerNote() {
        return this._batteryLevel == null ? null : 'Plug in your computer. Setup takes about a minute.';
    }

    _checkRows() {
        const {blocked, firewall} = this._checks;
        const replacesGSConnect = this._replacesGSConnect();
        const conflict = this._phoneSubtitle(replacesGSConnect);
        const rows = this._checks.rows.filter(row => row.title !== 'Required packages' ||
            !this._packaged || blocked.packages).map(row => {
            if (row.title !== 'Phone Link')
                return row;
            if (conflict && !replacesGSConnect)
                return {...row, state: 'warn', subtitle: conflict};
            if (row.state === 'ok' && firewall.active && !firewall.allowed.has('phone'))
                return {...row, state: 'warn', subtitle: 'Your firewall may block phones. Setup can allow them'};
            if (conflict)
                return {...row, subtitle: conflict};
            return row;
        });
        if (this._powerNote()) {
            rows.push({title: `Running on battery, ${this._batteryLevel}%`, state: 'warn', subtitle: this._powerNote()});
        }
        return rows;
    }

    _checkPage() {
        const {blocked} = this._checks;
        const rows = this._checkRows();
        const group = column({style_class: 'andromeda-setup-rows'});
        rows.forEach(({state, title, subtitle}, index) => this._row(group, rows.length, index, title, subtitle, false, state));
        this._body.add_child(group);
        const cannotContinue = !hardRequirementsMet(this._checks);
        const caution = rows.some(row => row.state === 'warn');
        if (cannotContinue) {
            const conditions = [blocked.gnome && 'GNOME 51 or later is running',
                blocked.packages && 'the missing packages are installed',
                blocked.displayManager && 'GDM is the login manager'].filter(Boolean);
            const note = conditions.length > 1
                ? `Setup can't continue unless ${conditions.slice(0, -1).join(', ')} and ${conditions.at(-1)}.`
                : `Setup can't continue ${blocked.packages ? 'until' : 'unless'} ${conditions[0]}.`;
            this._body.add_child(label(note, 'andromeda-setup-note andromeda-setup-note-bad'));
        } else if (caution) {
            this._body.add_child(label('You can continue, but anything with a caution may not work.',
                'andromeda-setup-small'));
        }
        this._actions(['Back', () => this._showPage('welcome', -1)],
            [caution && !cannotContinue ? 'Continue anyway' : 'Next', () => {
                if (this._resuming)
                    this._showPage('ready', 1);
                else
                    this._goNext();
            }], ['Check again', () => this._checkAgain()], !cannotContinue);
    }

    _row(group, count, index, title, subtitle, interactive, state = null) {
        const Actor = interactive ? St.Button : St.Bin;
        const row = new Actor({style_class: 'andromeda-setup-row', layout_manager: new SetupRowLayout(),
            reactive: interactive, can_focus: interactive, x_expand: true});
        row.add_accessible_state(Atk.StateType.HORIZONTAL);
        if (index === 0)
            row.add_style_class_name('andromeda-setup-first');
        if (index === count - 1)
            row.add_style_class_name('andromeda-setup-last');
        const box = new St.BoxLayout({style_class: 'andromeda-setup-row-box', x_expand: true});
        box.add_accessible_state(Atk.StateType.HORIZONTAL);
        if (state)
            box.add_child(this._rowStatus(state));
        const text = column({style_class: 'andromeda-setup-row-text', x_expand: true, y_align: Clutter.ActorAlign.CENTER});
        text.add_child(label(title, 'andromeda-setup-row-title'));
        if (subtitle)
            text.add_child(label(subtitle, 'andromeda-setup-row-sub'));
        box.add_child(text);
        row.set_child(box);
        if (interactive)
            row.accessible_name = subtitle ? `${title}. ${subtitle}` : title;
        group.add_child(row);
        return row;
    }

    _rowStatus(state) {
        const icons = {ok: 'object-select-symbolic', warn: 'dialog-warning-symbolic', error: 'window-close-symbolic'};
        const status = new St.Bin({style_class: `andromeda-setup-status andromeda-setup-status-${state}`,
            y_align: Clutter.ActorAlign.CENTER, child: new St.Icon({icon_name: icons[state], icon_size: 16})});
        status.add_accessible_state(Atk.StateType.HORIZONTAL);
        return status;
    }

    _setChecked(actor, checked) {
        if (checked)
            actor.add_accessible_state(Atk.StateType.CHECKED);
        else
            actor.remove_accessible_state(Atk.StateType.CHECKED);
    }

    _radioGroup(choices, current, changed) {
        const select = id => {
            for (const [value, actor] of choices) {
                if (id === value)
                    actor.add_style_class_name('andromeda-setup-selected');
                else
                    actor.remove_style_class_name('andromeda-setup-selected');
                this._setChecked(actor, id === value);
            }
        };
        for (const [value, actor] of choices) {
            actor.accessible_role = Atk.Role.RADIO_BUTTON;
            actor.connect('clicked', () => {
                changed(value);
                select(value);
            });
        }
        select(current);
    }

    _optPage(page) {
        const {title, body, icon, note, releaseTag} = OPT_PAGES[page];
        const text = this._featurePage(page, title, body, icon, {releaseTag});
        if (page === 'quickShare') {
            text.add_child(label('WHO CAN SEE THIS COMPUTER', 'andromeda-setup-caption'));
            const group = column({style_class: 'andromeda-setup-rows'});
            const rows = Object.entries(VISIBILITIES).map(([id, caption], index) => {
                const subtitle = id === 'hidden' ? 'Asks you when someone nearby shares' : '';
                return [id, this._row(group, 2, index, caption, subtitle, true)];
            });
            this._radioGroup(rows, this._choices.quickShareVisibility, value => this._choices.quickShareVisibility = value);
            text.add_child(group);
        } else {
            const installable = page === 'glint' && glintAssistant(this._settings).webUrl && this._chromiumInstallable();
            const detail = installable ? `${note} Setup installs Chromium if you need it.`
                : page === 'phone' ? this._phoneSubtitle() ?? note : note;
            text.add_child(label(detail, 'andromeda-setup-note'));
        }
        const choose = value => {
            this._choices[page] = value;
            this._goNext();
        };
        this._actions(['Back', () => this._goBack()], ['Turn on', () => choose(true)], ['No thanks', () => choose(false)],
            true, !defaultChoices()[page]);
    }

    _lookPage() {
        this._body.add_child(label('Auto switches to dark at sunset and back at sunrise.', 'andromeda-setup-body'));
        this._tiles(LOOKS, this._choices.look, value => this._previewLook(value), id => {
            const preview = new St.Bin({style_class: `andromeda-setup-preview andromeda-setup-preview-${id}`, x_expand: true,
                child: new St.Widget({style_class: 'andromeda-setup-preview-dock', x_align: Clutter.ActorAlign.CENTER,
                    y_align: Clutter.ActorAlign.END})});
            preview.add_accessible_state(Atk.StateType.HORIZONTAL);
            return preview;
        });
        const surfaces = column({style_class: 'andromeda-setup-surfaces', x_expand: true});
        surfaces.add_child(label('Menus and panels', 'andromeda-setup-subtitle'));
        this._body.add_child(surfaces);
        this._tiles(SURFACES, this._settings.get_boolean('frosted-glass-enabled') ? 'glass' : 'solid',
            value => this._settings.set_boolean('frosted-glass-enabled', value === 'glass'),
            id => {
                const preview = new St.Widget({style_class: 'andromeda-setup-surface', x_expand: true});
                this._surfacePreviews.set(id, preview);
                return preview;
            }, surfaces);
        this._syncSurfacePreviews();
        this._actions(['Back', () => this._goBack()], ['Next', () => this._goNext()]);
    }

    // Dynamic Color loads a copy of stylesheet.css from its own folder, so the pictures need absolute paths.
    _syncSurfacePreviews() {
        const theme = this._card.has_style_class_name('andromeda-setup-dark') ? 'dark' : 'light';
        for (const [id, preview] of this._surfacePreviews) {
            const file = Gio.File.new_for_path(`${this._gate.path}/data/previews/setup-${theme}-${id}.jpg`);
            preview.set_style(`background-image: url("${file.get_uri()}");`);
        }
    }

    _tiles(titles, current, changed, createPreview, parent = this._body) {
        const tiles = new St.BoxLayout({style_class: 'andromeda-setup-tiles', x_expand: true});
        tiles.add_accessible_state(Atk.StateType.HORIZONTAL);
        // Equal widths, whatever the labels measure.
        tiles.layout_manager.homogeneous = true;
        const rows = Object.entries(titles).map(([id, title]) => {
            const tile = new St.Button({style_class: 'andromeda-setup-tile', can_focus: true, reactive: true,
                accessible_name: title, x_expand: true});
            const box = column({style_class: 'andromeda-setup-tile-box', x_expand: true});
            box.add_child(createPreview(id));
            box.add_child(label(title, 'andromeda-setup-tile-label'));
            tile.set_child(box);
            tiles.add_child(tile);
            return [id, tile];
        });
        this._radioGroup(rows, current, changed);
        parent.add_child(tiles);
    }

    _previewLook(value) {
        this._choices.look = value;
        const auto = value === 'auto';
        this._settings.set_string('dark-theme-schedule', auto ? 'sunset' : 'none');
        this._desktopSettings.set_string('color-scheme', auto ? this._originalScheme : `prefer-${value}`);
        const saved = normalizeChoices(this._settings.get_string('setup-choices'));
        this._settings.set_string('setup-choices', JSON.stringify({...saved, look: value}));
    }

    _effectiveChoices() {
        const choices = normalizeChoices({...this._choices,
            ...Object.fromEntries(Object.keys(OPT_PAGES).map(page => [page,
                this._choices[page] && this._choiceAvailable(page)])),
            wifiDirect: this._wifiDirect(),
            toteScripts: this._settings.get_boolean('tote-enabled') && Boolean(GLib.find_program_in_path('nautilus'))});
        choices.installChromium = this._chromiumChosen();
        return choices;
    }

    _chromiumInstallable() {
        return (this._checks.chromiumAvailable || this._checks.flatpakChromiumAvailable) &&
            !findInstalledChromium(this._pretend);
    }

    _chromiumChosen() {
        return this._choices.glint && this._choiceAvailable('glint') &&
            Boolean(glintAssistant(this._settings).webUrl) && this._chromiumInstallable();
    }

    _flatpakChromiumPending() {
        return this._checks.flatpakChromiumAvailable && this._chromiumChosen();
    }

    _pendingPackages() {
        if (!this._checks.packagesAvailable)
            return [];
        const pending = [];
        if (!GLib.find_program_in_path('tesseract'))
            pending.push('tesseract');
        if (!hasNautilusPython())
            pending.push('nautilus-python');
        if (this._choices.phone && this._choiceAvailable('phone') && !GLib.find_program_in_path('sshfs'))
            pending.push('sshfs');
        if (this._checks.chromiumAvailable && this._chromiumChosen())
            pending.push('chromium');
        return pending;
    }

    _loginScreen() {
        return this._checks.loginAvailable && !(this._adminStatus?.installed && this._adminStatus.gdmConfigured);
    }

    _bootAnimation() {
        return this._checks.bootAvailable && !this._adminStatus?.plymouth?.active;
    }

    _wifiDirect() {
        return this._choices.quickShare && this._choiceAvailable('quickShare') &&
            (this._adminStatus?.wifiDirect?.granted || !this._wifiDirectReason);
    }

    _wifiDirectStep() {
        return this._wifiDirect() && !this._adminStatus?.wifiDirect?.granted;
    }

    _firewallChoices() {
        const {firewall, atomic} = this._checks;
        if (atomic || !firewall.active)
            return [];
        return Object.entries({phone: 'phone', share: 'quickShare'})
            .filter(([key, page]) => this._choices[page] && this._choiceAvailable(page) && !firewall.allowed.has(key))
            .map(([key]) => key);
    }

    _firewallStep() {
        // Changing the features after allowing them asks again.
        const features = this._firewallChoices();
        return features.join() === this._firewallAllowed ? features : [];
    }

    _needsPassword() {
        return this._loginScreen() || this._bootAnimation() || this._wifiDirectStep() ||
            this._pendingPackages().length > 0 || this._firewallStep().length > 0;
    }

    _readyPage() {
        this._body.add_child(label("Change anything later in Andromeda's settings.", 'andromeda-setup-body'));
        const columns = new St.BoxLayout({style_class: 'andromeda-setup-ready-columns', x_expand: true});
        columns.add_accessible_state(Atk.StateType.HORIZONTAL);
        const always = column({style_class: 'andromeda-setup-rows', x_expand: true, y_align: Clutter.ActorAlign.START});
        const choices = column({style_class: 'andromeda-setup-rows', x_expand: true, y_align: Clutter.ActorAlign.START});
        always.add_child(label('ALWAYS INSTALLED', 'andromeda-setup-caption'));
        choices.add_child(label('YOUR CHOICES · TAP TO CHANGE', 'andromeda-setup-caption'));
        const core = ['Andromeda desktop', this._checks.loginAvailable ? 'Lock and login screens' : 'Lock screen'];
        if (this._checks.bootAvailable)
            core.push('Boot animation');
        core.push('Sounds and cursors');
        core.forEach((title, index) => this._row(always, core.length, index, title, '', false, 'ok')
            .add_style_class_name('andromeda-setup-row-compact'));
        const pending = this._pendingPackages();
        if (this._flatpakChromiumPending())
            pending.push('chromium');
        const shown = this._dotPages.slice(1);
        const surface = SURFACES[this._settings.get_boolean('frosted-glass-enabled') ? 'glass' : 'solid'];
        const firewall = this._firewallChoices();
        const firewallNames = firewall.map(key => FIREWALL_FEATURES[key]).join(' and ');
        const count = shown.length + Number(firewall.length > 0);
        shown.forEach((page, index) => {
            const title = page === 'look' ? 'Look' : page === 'webSuggestions' ? 'Web suggestions' : OPT_PAGES[page].title;
            const value = page === 'look' ? `${LOOKS[this._choices.look]} · ${surface}` : !this._choices[page] ? 'Off'
                : page === 'quickShare' ? `On · ${this._choices.quickShareVisibility === 'hidden' ? 'Hidden' : 'Everyone'}` : 'On';
            const row = this._row(choices, count, index, title, value, true);
            row.add_style_class_name('andromeda-setup-row-compact');
            row.connect('clicked', () => {
                this._resuming = false;
                this._showPage(page, -1);
            });
        });
        const passwordNote = label('', 'andromeda-setup-note');
        const syncPasswordNote = () => {
            let note = 'Setup does not restart your computer.';
            if (this._wifiDirectStep())
                note = "You'll enter your password once to set up Andromeda and grant Swoop Share Wi-Fi Direct access. Setup does not restart your computer.";
            else if (this._checks.layered && this._loginScreen())
                note = "You'll enter your password once to set up the login screen. Setup does not restart your computer.";
            else if (this._needsPassword())
                note = this._firewallStep().length && !this._loginScreen() && !this._bootAnimation() && !pending.length
                    ? "You'll enter your password once to open the firewall. Setup does not restart your computer."
                    : this._checks.bootAvailable
                        ? "You'll enter your password once, to set up the login screen, boot animation and the apps Andromeda needs. Setup does not restart your computer."
                        : "You'll enter your password once to set up the login screen and the apps Andromeda needs. Setup does not restart your computer.";
            passwordNote.text = note;
        };
        if (firewall.length) {
            const allowed = () => this._firewallStep().length > 0;
            const value = () => allowed() ? `Allow ${firewallNames}` : 'May block other devices · Tap to allow';
            const row = this._row(choices, count, shown.length, 'Firewall', value(), true);
            row.add_style_class_name('andromeda-setup-row-compact');
            row.accessible_role = Atk.Role.CHECK_BOX;
            this._setChecked(row, allowed());
            const subtitle = row.get_child().get_last_child().get_last_child();
            row.connect('clicked', () => {
                if (this._auth === 'waiting')
                    return;
                this._firewallAllowed = allowed() ? '' : firewall.join();
                subtitle.text = value();
                row.accessible_name = `Firewall. ${subtitle.text}`;
                this._setChecked(row, allowed());
                syncPasswordNote();
                this._syncReady(row);
            });
        }
        columns.add_child(always);
        columns.add_child(choices);
        this._body.add_child(columns);
        const skipped = [
            !this._checks.loginAvailable && `Login screen (${this._checks.loginReason})`,
            !this._checks.bootAvailable && `Boot animation (${this._checks.bootReason})`,
            !this._checks.packagesAvailable && `Packages (${this._checks.packagesReason})`,
            !this._choiceAvailable('glint') && `Glint (${this._checks.magicReason})`,
            !this._choiceAvailable('phone') && `Swoop Share and Phone Link (${this._checks.phone.reason})`,
        ].filter(Boolean);
        if (skipped.length)
            this._body.add_child(label(`Not available on this computer: ${skipped.join(', ')}.`, 'andromeda-setup-note'));
        if (firewall.length)
            this._body.add_child(label(`Your firewall may block other devices. Allowing opens it for ${firewallNames} on every network, including public Wi-Fi.`,
                'andromeda-setup-note'));
        syncPasswordNote();
        this._body.add_child(passwordNote);
        if (pending.length && Gio.NetworkMonitor.get_default().get_connectivity() !== Gio.NetworkConnectivity.FULL)
            this._body.add_child(label(`Connect to the internet to install ${pending.join(', ')}.`, 'andromeda-setup-note'));
        if (this._powerNote())
            this._body.add_child(label(`Running on battery, ${this._batteryLevel}%. ${this._powerNote()}`, 'andromeda-setup-note'));
        this._syncReady();
    }

    _syncReady(focusActor = null) {
        const waiting = this._auth === 'waiting' || this._adminPending;
        this._footer.destroy_all_children();
        const apply = this._rerun ? 'Save changes' : 'Turn on Andromeda';
        const text = this._auth === 'waiting' ? 'Waiting…' : this._adminPending ? 'Checking…' : apply;
        this._actions(['Back', () => this._goBack()],
            [text, () => this._gate.restart(this), this._needsPassword() ? 'changes-prevent-symbolic' : null],
            ['Later', () => this._later()], !waiting, false, focusActor);
    }

    _later() {
        this._cancelAuthentication();
        if (this._rerun || this._saveState('ready', this._effectiveChoices()))
            this.close();
    }

    _applyingPage() {
        this._body.add_child(label(this._rerun || this._result
            ? 'This takes about a minute.'
            : "This takes about a minute. Andromeda turns on by itself when it's done.", 'andromeda-setup-body'));
        this._meter = new SquiggleMeter();
        this._body.add_child(this._meter);
        const stepRow = new St.BoxLayout({x_expand: true});
        stepRow.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._stepLabel = label('', 'andromeda-setup-small');
        this._stepCount = label('', 'andromeda-setup-small', false);
        this._stepCount.x_expand = false;
        stepRow.add_child(this._stepLabel);
        stepRow.add_child(this._stepCount);
        this._body.add_child(stepRow);
        this._focus(this.contentLayout);
    }

    _connectPhonePage(devices) {
        this._heading(this._body, 'Connect your phone');
        const body = label('', 'andromeda-setup-body');
        const list = column({style_class: 'andromeda-setup-rows'});
        const {active, allowed} = firewallStatus();
        const firewallHint = active && !allowed.has('phone');
        const hint = label(firewallHint
            ? 'Your firewall may block phone connections. You can allow them in Andromeda Settings, under Devices.'
            : "Make sure KDE Connect is open on your phone and it's on the same Wi-Fi.", 'andromeda-setup-note');
        this._body.add_child(body);
        this._body.add_child(list);
        this._body.add_child(hint);
        const page = this._phonePairing = {devices, body, list, hint, firewallHint, rows: new Map(), showHint: false};
        const done = () => {
            if (this._phonePairing === page)
                this._showPage('done', 1);
        };
        page.next = this._actions(null, ['Next', done], ['Skip', done], devices.list.some(device => device.paired));
        const sync = () => {
            if (this._phonePairing === page)
                this._syncPhonePairing();
        };
        devices.connectObject('changed', sync, 'pairing-changed', sync, this);
        if (!firewallHint) {
            page.hintTimeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 20000, () => {
                page.hintTimeout = 0;
                page.showHint = true;
                sync();
                return GLib.SOURCE_REMOVE;
            });
        }
        sync();
    }

    _syncPhonePairing() {
        const page = this._phonePairing;
        if (!page)
            return;
        const devices = page.devices.list;
        const byId = new Map(devices.map(device => [device.id, device]));
        const computer = page.devices.computerName || GLib.get_host_name();
        page.body.text = `Open KDE Connect on your phone and tap ${computer}. Your phone and computer need to be on the same Wi-Fi.`;
        for (const [id, view] of page.rows) {
            const device = byId.get(id);
            if (!device?.reachable) {
                if (view.attempt)
                    this._finishPhonePair(view, !device?.paired);
                view.row.destroy();
                page.rows.delete(id);
                continue;
            }
            const attempt = view.attempt;
            if (!attempt)
                continue;
            const {pairing} = device;
            const changed = pairing ? pairing.state !== attempt.direction ||
                (attempt.key && pairing.key !== attempt.key) : attempt.observed;
            if (device.paired || changed) {
                this._finishPhonePair(view, !device.paired);
            } else if (pairing) {
                // PairState can arrive before VerificationKey.
                attempt.observed = true;
                attempt.key ||= pairing.key ?? '';
            }
        }
        for (const device of devices) {
            if (device.reachable && !device.paired && !page.rows.has(device.id))
                page.rows.set(device.id, this._phoneRow(page.list, device));
        }
        const rows = [...page.rows];
        rows.forEach(([id, view], index) => {
            this._syncPhoneRow(view, byId.get(id));
            const first = index === 0 ? ' andromeda-setup-first' : '';
            const last = index === rows.length - 1 ? ' andromeda-setup-last' : '';
            view.row.set_style_class_name(`andromeda-setup-row${first}${last}`);
        });
        const paired = devices.some(device => device.paired);
        page.list.visible = rows.length > 0;
        page.hint.visible = page.firewallHint || (page.showHint && !rows.length && !paired);
        this._setActionEnabled(page.next, paired);
    }

    _phoneRow(list, device) {
        const {id} = device;
        const row = this._row(list, 0, -1, device.name, null, true);
        const box = row.get_child();
        const text = box.get_last_child();
        const title = text.get_first_child();
        const status = label('', 'andromeda-setup-row-sub');
        text.add_child(status);
        const verification = label('', 'andromeda-setup-row-sub');
        text.add_child(verification);
        const retry = label('Try again', 'andromeda-setup-row-title');
        retry.x_expand = false;
        retry.y_align = Clutter.ActorAlign.CENTER;
        box.add_child(retry);
        const check = this._rowStatus('ok');
        box.add_child(check);
        const actions = new St.BoxLayout({style_class: 'andromeda-setup-actions', y_align: Clutter.ActorAlign.CENTER});
        actions.add_accessible_state(Atk.StateType.HORIZONTAL);
        const reject = this._button('Reject', () => this._rejectPhone(id), 'andromeda-setup-text-button');
        reject.accessible_name = 'Reject';
        actions.add_child(reject);
        const accept = this._button('Accept', () => this._pairPhone(id, true), 'andromeda-setup-primary');
        accept.accessible_name = 'Accept';
        actions.add_child(accept);
        box.add_child(actions);
        row.connect('clicked', () => this._pairPhone(id));
        return {row, box, title, status, verification, retry, check, actions, reject, accept, failed: false,
            attempt: null, spinner: null, incomingKey: null, dismissedKey: null, acceptFailedKey: null};
    }

    _incomingPhoneKey(device) {
        return device?.pairing?.state === 'incoming' ? device.pairing.key ?? '' : null;
    }

    _syncPhoneRow(view, device) {
        view.title.text = device.name;
        const pending = Boolean(view.attempt);
        const {paired} = device;
        const key = this._incomingPhoneKey(device);
        if (key !== view.dismissedKey)
            view.dismissedKey = null;
        if (key !== view.acceptFailedKey)
            view.acceptFailedKey = null;
        const incoming = !pending && !paired && key !== null && key !== view.dismissedKey;
        view.incomingKey = incoming ? key : null;
        const acceptFailed = incoming && view.failed && view.acceptFailedKey !== null;
        if (paired || (incoming && !acceptFailed))
            view.failed = false;
        let status = paired ? 'Connected' : pending ? 'Tap Pair on your phone' : view.failed ? "Couldn't pair" : '';
        let prompt = '';
        if (incoming) {
            const digits = key.match(/\b([0-9a-f]{8})$/i)?.[1];
            const verification = digits ? `${digits.slice(0, 4)} ${digits.slice(4)}` : key;
            prompt = verification ? `Wants to pair · Key ${verification}` : 'Wants to pair';
            if (!acceptFailed)
                status = prompt;
        }
        view.status.text = status;
        view.status.visible = Boolean(status);
        view.verification.visible = acceptFailed;
        if (acceptFailed)
            view.verification.text = prompt;
        const canPair = !pending && !paired && !device.pairing;
        const retry = view.failed && canPair;
        view.retry.visible = retry;
        view.check.visible = paired;
        view.actions.visible = incoming;
        this._setActionEnabled(view.reject, incoming && Boolean(key));
        this._setActionEnabled(view.accept, incoming && Boolean(key));
        view.row.reactive = view.row.can_focus = canPair;
        view.row.accessible_name = [view.title.text, status, acceptFailed ? prompt : '', retry ? 'Try again' : '']
            .filter(Boolean).join('. ');
    }

    _rejectPhone(id) {
        const page = this._phonePairing;
        const view = page?.rows.get(id);
        if (!view?.incomingKey)
            return;
        const device = page.devices.list.find(item => item.id === id);
        const key = view.incomingKey;
        if (!device?.reachable || device.paired || this._incomingPhoneKey(device) !== key)
            return;
        // The daemon clears the request asynchronously.
        view.dismissedKey = key;
        view.acceptFailedKey = null;
        view.failed = false;
        this._syncPhoneRow(view, device);
        const restore = () => {
            if (this._phonePairing !== page || page.rows.get(id) !== view || view.dismissedKey !== key)
                return;
            const current = page.devices.list.find(item => item.id === id);
            if (current?.reachable && !current.paired && this._incomingPhoneKey(current) === key) {
                view.dismissedKey = null;
                this._syncPhonePairing();
            }
        };
        if (!page.devices.cancelPair(id, restore, key))
            restore();
    }

    _pairPhone(id, accept = false) {
        const page = this._phonePairing;
        const view = page?.rows.get(id);
        if (!view || view.attempt)
            return;
        const device = page.devices.list.find(item => item.id === id);
        if (!device?.reachable || device.paired)
            return;
        const key = this._incomingPhoneKey(device);
        if (accept ? !key || key !== view.incomingKey : device.pairing)
            return;
        const attempt = view.attempt = {direction: accept ? 'incoming' : 'outgoing', key: key ?? '',
            observed: accept, timeout: 0};
        if (accept)
            view.dismissedKey = key;
        view.acceptFailedKey = null;
        view.failed = false;
        const finish = (restoreIncoming = false) => {
            if (this._phonePairing !== page || view.attempt !== attempt)
                return;
            const current = page.devices.list.find(item => item.id === id);
            if (restoreIncoming && accept && !current?.paired && this._incomingPhoneKey(current) === key) {
                view.dismissedKey = null;
                view.acceptFailedKey = key;
            }
            this._finishPhonePair(view, !current?.paired);
            this._syncPhonePairing();
        };
        attempt.timeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 30000, () => {
            attempt.timeout = 0;
            if (this._phonePairing === page && view.attempt === attempt)
                this._cancelPhoneAttempt(page.devices, id, attempt);
            finish();
            return GLib.SOURCE_REMOVE;
        });
        const spinner = view.spinner = new Animation.Spinner(18);
        spinner.y_align = Clutter.ActorAlign.CENTER;
        view.box.add_child(spinner);
        spinner.play();
        this._syncPhoneRow(view, device);
        const fail = () => finish(true);
        if (!(accept ? page.devices.acceptPair(id, key, fail) : page.devices.pair(id, fail)))
            fail();
    }

    _cancelPhoneAttempt(devices, id, attempt) {
        const device = devices.list.find(item => item.id === id);
        if (!device || device.paired)
            return;
        const {pairing} = device;
        // PhoneDevices can cancel our outgoing request before its key is published.
        const matches = attempt.key ? pairing?.state === attempt.direction && pairing.key === attempt.key
            : attempt.direction === 'outgoing' && pairing?.state !== 'incoming';
        if (matches)
            devices.cancelPair(id);
    }

    _finishPhonePair(view, failed) {
        if (view.attempt.timeout)
            GLib.source_remove(view.attempt.timeout);
        view.attempt = null;
        view.failed = failed;
        view.spinner.stop();
        view.spinner.destroy();
        view.spinner = null;
        if (failed)
            playQuickShareSound(this._settings, 'quick-share-failed', 'dialog-warning');
    }

    _clearPhonePairing() {
        const page = this._phonePairing;
        if (!page)
            return;
        this._phonePairing = null;
        page.devices.disconnectObject(this);
        if (page.hintTimeout)
            GLib.source_remove(page.hintTimeout);
        for (const [id, view] of page.rows) {
            if (view.attempt?.timeout)
                GLib.source_remove(view.attempt.timeout);
            view.spinner?.stop();
            if (view.attempt?.direction === 'outgoing')
                this._cancelPhoneAttempt(page.devices, id, view.attempt);
        }
    }

    _donePage() {
        const {startFailed, installed, items, filesNote} = this._result;
        this._heading(this._body, startFailed ? "Andromeda couldn't turn on" : 'Andromeda is on');
        let body = 'Your changes are saved.';
        if (!this._rerun) {
            const login = installed.has('login');
            const boot = installed.has('plymouth');
            if (startFailed)
                body = 'Restart to finish setting up.';
            else if (login && boot)
                body = 'Restart your computer to finish, so the login screen, boot animation and open apps all use Andromeda.';
            else if (login)
                body = 'Restart your computer to finish, so the login screen and open apps use Andromeda.';
            else if (boot)
                body = 'Restart your computer to finish, so the boot animation and open apps use Andromeda.';
            else
                body = 'Restart your computer to finish, so open apps use Andromeda.';
        }
        this._body.add_child(label(this._rerun ? body : `${body} Save your work in open apps first.`,
            'andromeda-setup-body'));
        if (items.length) {
            const group = column({style_class: 'andromeda-setup-rows'});
            const flatpakRetry = items.find(item => item.steps?.includes('flatpak-chromium'));
            items.forEach((item, index) => {
                const row = this._row(group, items.length, index, item.title, item.detail, false, 'warn');
                if (item === flatpakRetry) {
                    const button = this._button('Try again', () => this._gate.restart(this, [item]),
                        'andromeda-setup-text-button');
                    button.y_align = Clutter.ActorAlign.CENTER;
                    row.child.add_child(button);
                }
            });
            this._body.add_child(group);
            const retry = items.filter(item => item !== flatpakRetry && item.steps?.length);
            if (retry.length) {
                const button = this._button('Try again', () => this._gate.restart(this, retry),
                    'andromeda-setup-text-button');
                button.x_align = Clutter.ActorAlign.END;
                this._body.add_child(button);
            }
        }
        if (filesNote)
            this._body.add_child(label(filesNote, 'andromeda-setup-note'));
        if (this._rerun) {
            this._actions(null, ['Done', () => this.close()]);
        } else {
            this._actions(null, ['Restart now', button => {
                button.reactive = button.can_focus = false;
                this._gate.reboot(this);
            }], ['Later', () => {
                this._cancelAuthentication();
                this.close();
            }]);
        }
    }

    // Hold Later and Escape while the gate waits for logind and closes the card.
    _lockRestart() {
        this._restarting = true;
        for (const button of this._footer.get_children())
            button.reactive = button.can_focus = false;
    }

    _failedPage() {
        this._body.add_child(label(`${this._failure.what} couldn't be set up. Check your settings and try again.`,
            'andromeda-setup-body'));
        this._body.add_child(label(this._failure.message, 'andromeda-setup-error-detail'));
        this._actions(['Later', () => this._later()], ['Try again', () => this._showPage('ready')]);
    }
});

export {column, label, SetupIllustration, SetupRowLayout, SquiggleMeter};
export const DICTATION_PAGE = OPT_PAGES.dictation;

export function setupCardStack(dialog) {
    dialog.buttonLayout.hide();
    dialog.contentLayout.can_focus = true;
    dialog.contentLayout.add_accessible_state(Atk.StateType.HORIZONTAL);
    dialog.buttonLayout.add_accessible_state(Atk.StateType.HORIZONTAL);
    const card = dialog.dialogLayout._dialog;
    card.add_accessible_state(Atk.StateType.HORIZONTAL);
    card.set_offscreen_redirect(Clutter.OffscreenRedirect.AUTOMATIC_FOR_OPACITY);
    const stack = new St.Widget({style_class: 'andromeda-setup-stack', clip_to_allocation: true,
        y_expand: true, layout_manager: new SetupCardLayout()});
    stack.add_accessible_state(Atk.StateType.HORIZONTAL);
    card.remove_child(dialog.contentLayout);
    stack.add_child(dialog.contentLayout);
    card.add_child(stack);
    dialog._monitorConstraint.workArea = true;
    return stack;
}

export function sizeSetupCard(card, stack, area, scale) {
    const node = card.get_theme_node();
    const width = Math.max(1, Math.min(720, Math.floor((area.width - node.get_horizontal_padding()) / scale) - 96));
    card.set_style(`width: ${width}px; min-width: ${width}px; max-width: ${width}px;`);
    stack.layout_manager.heightLimit = Math.max(0, Math.floor(area.height - 96 * scale - node.get_vertical_padding()));
    stack.queue_relayout();
    return area.width >= 816 * scale;
}
