import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import {InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';

import {progressRing, syncRing} from './agents.js';
import {RADIUS} from './screenCorners.js';
import {chooseCaller, plainName} from '../lib/agentAccess.js';
import {callerProcesses, processCgroup} from '../lib/callerProcess.js';
import {settleChildStyles} from '../lib/childStyles.js';
import {addCompactButton} from '../lib/compactCircle.js';
import {io} from '../lib/desktopStore.js';
import {placeInStatusArea} from '../lib/panelOrder.js';
import {ControlSessions, NAME_WAIT_MS, STOPPED_MS, X11_LIGHT_MS, acceleratorKeys, accessText, busName,
    controlTexts, identify, isCastType, isControlType, lightFor, ownedTokens, scopeApp, startedText} from '../lib/remoteControl.js';
import {configureShadeReveal} from '../lib/shadeReveal.js';
import {addSoftShadow} from '../lib/softShadow.js';

const PORTAL = 'org.freedesktop.portal.Desktop';
const SESSIONS_PATH = '/org/freedesktop/portal/desktop/session';
const SHORTCUT = 'agent-control-stop-shortcut';
const LIGHT_FADE_MS = 250;
const LIGHT_COLORS = {claude: '245, 194, 107', codex: '255, 255, 255', other: '255, 145, 60'};
const REMOTE_DESKTOP = 'org.gnome.desktop.remote-desktop';
const centered = {x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER};
const now = () => Math.floor(GLib.get_monotonic_time() / 1000);

function stable(actor) {
    actor.add_accessible_state(Atk.StateType.HORIZONTAL);
    return actor;
}

function row(styleClass, vertical = false) {
    return stable(new St.BoxLayout({style_class: styleClass,
        orientation: vertical ? Clutter.Orientation.VERTICAL : Clutter.Orientation.HORIZONTAL}));
}

function wrappingLabel(text, styleClass) {
    const label = new St.Label({text, style_class: styleClass, x_expand: true});
    label.clutter_text.set({line_wrap: true, line_wrap_mode: Pango.WrapMode.WORD_CHAR, ellipsize: Pango.EllipsizeMode.NONE});
    return label;
}

function timeout(ms, callback) {
    return GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
        callback();
        return GLib.SOURCE_REMOVE;
    });
}

function fade(actor, opacity, duration) {
    // The Shell convenience ease also holds unredirect. Keep that decision in _syncUnredirect().
    actor.save_easing_state();
    actor.set_easing_duration(duration);
    actor.opacity = opacity;
    actor.restore_easing_state();
}

function portalCall(bus, service, path, iface, method, args, type, cancellable) {
    return io(bus, 'call', 'call_finish', service, path, iface, method, args,
        new GLib.VariantType(type), Gio.DBusCallFlags.NO_AUTO_START, 2000, cancellable)
        .then(result => result.deepUnpack()[0]);
}

async function portalOwners(cancellable) {
    const bus = Gio.DBus.session;
    const children = async path => {
        const xml = await portalCall(bus, PORTAL, path, 'org.freedesktop.DBus.Introspectable',
            'Introspect', null, '(s)', cancellable);
        return Array.from(xml.matchAll(/<node\s+name="([\w]+)"\s*\/>/g), match => match[1]);
    };
    const nodes = (await children(SESSIONS_PATH)).filter(busName);
    return (await Promise.all(nodes.map(async node => {
        const tokens = ownedTokens(await children(`${SESSIONS_PATH}/${node}`));
        if (!tokens.length)
            return null;
        const owner = busName(node);
        const pid = await portalCall(bus, 'org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus',
            'GetConnectionUnixProcessID', new GLib.Variant('(s)', [owner]), '(u)', cancellable);
        const processes = callerProcesses(pid, '');
        const program = processes[0]?.name ?? '';
        const caller = chooseCaller(processes, '');
        const agent = caller?.key === 'claude' || caller?.key === 'codex' ? caller.key : null;
        const scope = scopeApp(processCgroup(pid));
        const wrapper = ['xdg-dbus-proxy', 'bwrap', 'flatpak'].includes(program);
        const shellApp = scope && program && (!wrapper || scope.flatpak)
            ? Shell.AppSystem.get_default().lookup_app(`${scope.id}.desktop`) : null;
        const app = shellApp && plainName(shellApp.get_name()) && {name: shellApp.get_name(),
            terminal: !!shellApp.get_app_info().get_categories()?.split(';').includes('TerminalEmulator')};
        return {keys: tokens.map(token => `${owner}/${token}`), program, agent, app, shellApp,
            runtime: caller?.persistent === false, process: processes.find(process => process.pid === caller?.pid)};
    }))).filter(Boolean);
}

const ControlPillContent = GObject.registerClass(
class ControlPillContent extends St.Widget {
    constructor(pill, stopFace, stopButton) {
        super({clip_to_allocation: true, offscreen_redirect: Clutter.OffscreenRedirect.AUTOMATIC_FOR_OPACITY});
        this.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._pill = pill;
        this._stopFace = stopFace;
        this._stopButton = stopButton;
        this.add_child(pill);
        this.add_child(stopButton);
    }

    vfunc_get_preferred_width() {
        return this._pill.get_preferred_width(-1);
    }

    vfunc_get_preferred_height(forWidth) {
        return this._pill.get_preferred_height(forWidth);
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        const width = box.get_width(), height = box.get_height();
        const pillHeight = Math.min(height, Math.ceil(this._pill.get_preferred_height(width)[1]));
        const y = Math.round((height - pillHeight) / 2);
        this._pill.allocate(new Clutter.ActorBox({x1: 0, x2: width, y1: y, y2: y + pillHeight}));
        if (this._stopButton.visible) {
            const {x1, x2} = this._stopFace.allocation;
            this._stopButton.allocate(new Clutter.ActorBox({x1, x2, y1: 0, y2: height}));
        }
    }
});

export class AgentControlFeature {
    constructor(extension, settings, options = {}) {
        this._extension = extension;
        this._settings = settings;
        this._options = options;
    }

    enable() {
        const {headless = this._extension.probeOptions?.agentControlHeadless ?? global.backend.is_headless()} = this._options;
        if (headless)
            return;
        this._controller = global.backend.get_remote_access_controller();
        if (!this._controller)
            return;

        this._sessions = new ControlSessions();
        this._handles = new Set();
        this._windows = new Set();
        this._lights = new Map();
        this._floats = new Map();
        this._fullscreen = new Set();
        this._theme = St.ThemeContext.get_for_stage(global.stage);
        this._stock = Main.panel.statusArea.screenSharing;
        this._lightTint = null;
        this._iconName = 'desktop';
        this._endedText = this._stopAllText = '';
        this._showing = this._stockHidden = this._unredirectHeld = false;
        this._castIdle = this._nameTimer = this._endedTimer = this._x11Timer = this._x11Deadline = this._panelLater = 0;
        this._binding = null;
        this._keys = [];
        this._agentsWorking = this._agents()?.working === true;
        this._createPanel();
        this._settings.connectObject(`changed::${SHORTCUT}`, () => {
            if (!this.active)
                return;
            this._unbindShortcut();
            this._bindShortcut();
            this._syncFloats();
            if (this._panel.menu.isOpen)
                this._syncCard();
        }, this);
        this._controller.connectObject('new-handle', (_controller, handle) => this._onHandle(handle), this);
        this._stock?.connectObject('notify::visible', () => this._syncStock(), this);
        Main.layoutManager.connectObject('monitors-changed', () => this._monitorsChanged(), this);
        this._theme.connectObject('changed', () => this._queuePanelSync(), 'notify::scale-factor', () => {
            this._rebuildLight();
            for (const [monitor, {root}] of this._floats)
                root.y = monitor.y + 8 * this._theme.scale_factor;
        }, this);
        global.display.connectObject('in-fullscreen-changed', () => this._syncFullscreen(),
            'window-created', (_display, window) => this._watchWindow(window), this);
        Main.sessionMode.connectObject('updated', () => this._syncLock(), this);
        Main.screenShield?.connectObject('locked-changed', () => this._syncLock(), this);
        St.Settings.get().connectObject('notify::enable-animations', () => this._syncRing(),
            'notify::reduced-motion', () => this._syncRing(), this);
        this._extension.powerSaver.subscribe(this, () => this._syncRing());
        for (const actor of global.get_window_actors())
            this._watchWindow(actor.meta_window);
        this._syncLock();

        // An adjacent cast in stock's retained list is a hint for the card only.
        let previousType = '';
        for (const handle of this._stock?._handles ?? []) {
            const type = GObject.type_name_from_instance(handle);
            this._onHandle(handle, type, {existing: true, screen: isCastType(previousType)});
            previousType = type;
        }
    }

    get active() {
        return this._sessions?.sessions.length > 0;
    }

    _agents() {
        return this._extension._features.get('agents');
    }

    hidesWorking(agentSession) {
        return this._showing && this._sessions.sessions.some(session => session.kind === agentSession.agent &&
            session.callers.some(caller => caller.pid === agentSession.pid && caller.start === agentSession.start));
    }

    agentsWorkingChanged(working) {
        this._agentsWorking = working;
        if (this._showing)
            this._syncLight();
    }

    _icon(name, styleClass) {
        const file = Gio.File.new_for_path(`${this._extension.path}/icons/andromeda-${name}-symbolic.svg`);
        return new St.Icon({gicon: new Gio.FileIcon({file}), style_class: styleClass, ...centered});
    }

    _createPanel() {
        const panel = this._panel = new PanelMenu.Button(0.5, 'Desktop control');
        panel.add_style_class_name('andromeda-control-button');
        addCompactButton(panel, Main.panel, this._theme);
        const pill = this._pill = row('andromeda-control-pill');
        const emblem = stable(new St.Widget({layout_manager: new Clutter.BinLayout(), ...centered}));
        const ring = this._ring = progressRing(0.1);
        emblem.add_child(ring);
        ring.hide();
        const icon = this._mark = this._icon('desktop', 'andromeda-control-mark');
        emblem.add_child(icon);
        pill.add_child(emblem);
        this._labels = Object.fromEntries(['long', 'short'].map(form => [form, new St.Label({
            y_align: Clutter.ActorAlign.CENTER, x_expand: true,
        })]));
        for (const label of Object.values(this._labels))
            pill.add_child(label);
        for (const label of Object.values(this._labels)) {
            label.clutter_text.connectObject('resource-scale-changed', () => this._queuePanelSync(),
                GObject.ConnectFlags.AFTER, this);
        }

        const stopFace = row('andromeda-control-stop');
        stopFace.add_child(new St.Widget({style_class: 'andromeda-control-stop-icon', ...centered}));
        stopFace.add_child(new St.Label({text: 'Stop', y_align: Clutter.ActorAlign.CENTER}));
        pill.add_child(stopFace);
        const stop = this._pillStop = new St.Button({accessible_name: 'Stop', can_focus: true, track_hover: true});
        stop.connect('clicked', () => this._stop());
        stop.connect('notify::pseudo-class', () => stopFace.set_style_pseudo_class(stop.get_style_pseudo_class()));
        this._content = new ControlPillContent(pill, stopFace, stop);
        panel.add_child(this._content);
        panel._clickGesture.connect('may-recognize', gesture => {
            const {x, y} = gesture.get_coords_abs();
            return global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, x, y) !== stop;
        });
        panel._andromedaPanelPress = (event, coords) => {
            if (global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, ...(coords ?? event.get_coords())) === stop)
                this._stop();
            else
                panel.menu.toggle();
            return Clutter.EVENT_STOP;
        };
        this._watchPanelPress();
        panel.connect('key-press-event', (_actor, event) => {
            const direction = panel.get_text_direction() === Clutter.TextDirection.RTL ? Clutter.KEY_Left : Clutter.KEY_Right;
            if (global.stage.key_focus === panel && stop.visible && event.get_key_symbol() === direction) {
                stop.grab_key_focus();
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });
        panel.connectObject('notify::mapped', () => {
            this._syncRing();
            this._queuePanelSync();
        }, this);
        panel.menu.box.add_style_class_name('andromeda-control-card');
        this._cardBody = row('andromeda-control-card-body', true);
        this._cardBody.hide();
        panel.menu.box.add_child(this._cardBody);
        addSoftShadow(panel.menu.box, {radius: 32});
        this._reveal = configureShadeReveal(panel.menu, {fillBackground: true});
        panel.menu.connectObject('open-state-changed', (_menu, open) => {
            if (open)
                this._syncCard();
        }, this);

        const {container} = panel;
        container._andromedaOwnArrival = true;
        container._andromedaControlPill = {
            long: () => this._pillWidth('long'),
            short: () => this._pillWidth('short'),
            setForm: form => {
                container._andromedaControlPillForm = form;
                this._labels.long.visible = form === 'long';
                this._labels.short.visible = form === 'short';
            },
        };
        container._andromedaControlPill.setForm('long');
        panel.hide();
        Main.panel.addToStatusArea(`${this._extension.uuid}-agent-control`, panel);
        container.hide();
    }

    _watchPanelPress() {
        const panel = Main.panel;
        const manager = panel.menuManager;
        const pressedPill = () => panel.has_style_class_name('chromeos-pressed-pill');
        const stop = this._pillStop;
        const feature = this;
        this._menuInjections = new InjectionManager();
        // Stock hover switching must leave the Stop target outside the menu source.
        // stock: ui/popupMenu.js PopupMenuManager
        this._menuInjections.overrideMethod(manager, '_findMenuForSource', original => function (actor) {
            if (feature._controller && actor === stop && this.activeMenu?.isOpen && !pressedPill())
                return null;
            return original.call(this, actor);
        });
        this._stopFilter = Clutter.Event.add_filter(null, event => {
            const {activeMenu} = manager;
            if (Main.actionMode !== Shell.ActionMode.POPUP || !stop.mapped ||
                (pressedPill() && activeMenu !== this._panel.menu && this._panel.reactive))
                return Clutter.EVENT_PROPAGATE;
            if (event.type() !== Clutter.EventType.TOUCH_BEGIN &&
                (event.type() !== Clutter.EventType.BUTTON_PRESS || event.get_button() !== Clutter.BUTTON_PRIMARY))
                return Clutter.EVENT_PROPAGATE;
            const [x, y] = event.get_coords();
            const picked = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, x, y);
            const shifted = picked === panel && this._extension._features.get('burn-in-shift')?.edgeTargetAt(x, y);
            if ((shifted?.actor ?? picked) !== stop)
                return Clutter.EVENT_PROPAGATE;
            activeMenu?.close({animate: false});
            this._stop();
            return Clutter.EVENT_STOP;
        });
    }

    _queuePanelSync() {
        if (this._panelLater)
            return;
        this._panelLater = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._panelLater = 0;
            if (this._panel.container.visible)
                this._refreshPillStyle();
            this._syncStock();
            return GLib.SOURCE_REMOVE;
        });
    }

    _refreshPillStyle() {
        this._panel.ensure_style();
        this._labels.long.ensure_style();
        this._labels.short.ensure_style();
        this._mark.ensure_style();
    }

    _pillWidth(form) {
        const {container} = this._panel;
        const current = container._andromedaControlPillForm;
        const width = container.get_preferred_width(-1)[1];
        if (form === current)
            return Math.ceil(width);
        return Math.ceil(width - this._labels[current].get_preferred_width(-1)[1] +
            this._labels[form].get_preferred_width(-1)[1]);
    }

    _syncLock() {
        this._locked = Main.sessionMode.isLocked || !!Main.screenShield?.locked;
        this._cardBody.visible = this._showing && !this._locked;
        placeInStatusArea(this._panel, 'agent-control');
        if (this._locked) {
            this._panel.menu.close({animate: false, deferForUnmap: false});
            this._panel.container._andromedaControlPill.setForm('long');
            this._clearFloats();
            this._destroyLight();
        }
        this._panel.setSensitive(this._showing && !this._locked);
        this._panel._clickGesture.set_enabled(this._showing && !this._locked);
        this._syncStock();
        this._syncLight();
        this._syncFullscreen();
        this._panel.container.queue_relayout();
    }

    _clearCast() {
        if (this._castIdle)
            GLib.source_remove(this._castIdle);
        this._castIdle = 0;
        this._sessions.endTurn();
    }

    _onHandle(handle, type = GObject.type_name_from_instance(handle), {existing = false, screen = false} = {}) {
        if (this._handles.has(handle))
            return;
        this._handles.add(handle);
        handle.connectObject('stopped', () => this._onStopped(handle), this);
        if (isCastType(type)) {
            this._clearCast();
            if (!existing) {
                this._sessions.cast(handle);
                this._castIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                    this._castIdle = 0;
                    this._sessions.endTurn();
                    return GLib.SOURCE_REMOVE;
                });
            }
            this._syncStock();
            return;
        }
        if (!isControlType(type)) {
            this._clearCast();
            this._syncStock();
            return;
        }

        const first = !this.active;
        const replacing = !!this._endedText;
        this._clearTimer('_endedTimer');
        this._endedText = '';
        const session = this._sessions.control(handle, screen);
        this._clearCast();
        Object.assign(session, {started: now(), callers: [], app: null,
            cancellable: new Gio.Cancellable(), resolved: null});
        this._syncStock();
        if (first) {
            this._agents()?.controlChanged();
            this._bindShortcut();
        }
        if (replacing || this._showing) {
            this._showControl();
        } else if (!this._nameTimer) {
            this._nameTimer = timeout(NAME_WAIT_MS, () => {
                this._nameTimer = 0;
                this._showControl();
            });
        }
        this._identify(session);
    }

    _identify(session) {
        const {cancellable} = session;
        portalOwners(cancellable).catch(() => []).then(owners => {
            if (cancellable.is_cancelled())
                return;
            session.resolved = owners;
            this._applyOwners();
        });
    }

    _applyOwners() {
        let named = false;
        for (const session of this._sessions.sessions) {
            if (!session.resolved)
                break;
            if (!session.cancellable)
                continue;
            const claimed = this._sessions.claimed(session);
            const owners = session.resolved.map(owner => ({...owner, keys: owner.keys.filter(key => !claimed.has(key))}))
                .filter(owner => owner.keys.length);
            const identity = identify(owners);
            Object.assign(session, identity);
            const relevant = identity.kind === 'claude' || identity.kind === 'codex'
                ? owners.filter(owner => owner.agent === identity.kind) : owners.length === 1 ? owners : [];
            this._sessions.claim(session, relevant.flatMap(owner => owner.keys));
            session.callers = relevant.flatMap(owner => owner.process ? [owner.process] : []);
            session.app = identity.kind === 'app' ? owners[0].shellApp : null;
            session.cancellable = null;
            named ||= identity.kind !== 'unnamed';
        }
        if (named)
            this._showControl();
    }

    _onStopped(handle) {
        handle.disconnectObject(this);
        this._handles.delete(handle);
        const sessions = this._sessions.sessions;
        const session = this._sessions.remove(handle);
        if (!session) {
            this._syncStock();
            if (this._panel.menu.isOpen)
                this._syncCard();
            return;
        }
        session.cancellable?.cancel();
        if (this.active) {
            this._syncStock();
            this._applyOwners();
            if (this._showing)
                this._showControl();
            return;
        }
        const ended = this._stopAllText || controlTexts(sessions).ended;
        this._clearControl();
        this._showEnded(ended);
    }

    _clearTimer(key) {
        if (this[key])
            GLib.source_remove(this[key]);
        this[key] = 0;
    }

    _showControl() {
        this._clearTimer('_nameTimer');
        const first = !this._showing;
        this._showing = true;
        const sessions = this._sessions.sessions;
        const {title, short, tint} = controlTexts(sessions);
        this._renderPill(title, short, tint, true, first);
        this._syncLight();
        if (first)
            this._syncFullscreen(true);
        this._syncStock();
        this._agents()?.controlChanged();
        if (this._panel.menu.isOpen)
            this._syncCard();
    }

    _renderPill(title, short, tint, live, animateIn) {
        const agent = tint === 'claude' || tint === 'codex';
        this._pill.set_style_class_name(`andromeda-control-pill andromeda-control-${tint}${agent ? ' andromeda-control-agent' : ''}`);
        this._labels.long.text = title;
        this._labels.short.text = short;
        this._panel.accessible_name = title;
        this._mark.set_style_class_name(agent ? 'andromeda-control-mark andromeda-control-agent-mark' : 'andromeda-control-mark');
        const icon = agent ? `agent-${tint}` : live ? 'desktop' : 'check';
        if (icon !== this._iconName) {
            this._iconName = icon;
            this._mark.gicon = new Gio.FileIcon({file: Gio.File.new_for_path(
                `${this._extension.path}/icons/andromeda-${icon}-symbolic.svg`)});
        }
        this._ring.visible = agent;
        this._pillStop.visible = this._content._stopFace.visible = live;
        this._cardBody.visible = live && !this._locked;
        this._panel.setSensitive(this._cardBody.visible);
        this._panel._clickGesture.set_enabled(this._cardBody.visible);
        this._content.remove_transition('opacity');
        this._content.opacity = animateIn && this._animate() ? 0 : 255;
        this._panel.show();
        this._panel.container.show();
        this._refreshPillStyle();
        if (this._content.opacity === 0)
            fade(this._content, 255, 150);
        this._syncRing();
    }

    _showEnded(text) {
        this._endedText = text;
        this._renderPill(text, text, 'ended', false, false);
        this._endedTimer = timeout(STOPPED_MS, () => {
            this._endedTimer = 0;
            if (!this._animate() || !this._panel.mapped) {
                this._endedText = '';
                this._hidePanel();
                return;
            }
            this._content.connectObject('transition-stopped::opacity', (_actor, _name, finished) => {
                this._content.disconnectObject(this);
                if (finished && !this._showing) {
                    this._endedText = '';
                    this._hidePanel();
                }
            }, this);
            fade(this._content, 0, 150);
        });
    }

    _hidePanel() {
        this._panel.hide();
        this._panel.container.hide();
        this._ring.hide();
        this._syncRing();
    }

    _animate() {
        const settings = St.Settings.get();
        return settings.enable_animations && settings.reducedMotion !== St.ReducedMotion.REDUCE &&
            !this._extension.powerSaver.active;
    }

    _syncRing() {
        syncRing(this._ring, this._ring.visible && this._panel.mapped && this._animate());
    }

    _syncStock() {
        if (!this._stock)
            return;
        // The button's own visible property implements stock's five-second minimum.
        const {panel} = Main.sessionMode;
        const onBar = [panel.left, panel.center, panel.right].some(box => box.includes('screenSharing'));
        // Stock keeps its icon for five seconds from the start, even when control has already ended.
        const ended = this._stockHidden && !this._stock._handles.size && this._stock.visible;
        const hide = onBar && (ended || this._sessions.ownsAll(this._stock._handles));
        if (hide || this._stockHidden)
            this._stock.container.visible = onBar && !hide;
        this._stockHidden = hide;
    }

    _bindShortcut() {
        try {
            const settings = new Gio.Settings({settings_schema: this._settings.settings_schema,
                backend: Gio.memory_settings_backend_new(), path: this._settings.path});
            const accelerators = values => values.flatMap(value => {
                const keys = acceleratorKeys(value, key => !!Clutter[`KEY_${key}`] ||
                    !!Clutter[`KEY_${key.replace(/^XF86/, '')}`]);
                return keys ? [{value, keys}] : [];
            });
            let usable = accelerators(this._settings.get_strv(SHORTCUT));
            if (usable.length)
                settings.set_strv(SHORTCUT, usable.map(({value}) => value));
            else
                usable = accelerators(settings.get_strv(SHORTCUT));
            if (!usable.length)
                return;
            const action = Main.wm.addKeybinding(SHORTCUT, settings,
                Meta.KeyBindingFlags.NON_MASKABLE | Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
                Shell.ActionMode.ALL, () => this._stop());
            if (action === Meta.KeyBindingAction.NONE)
                return;
            this._binding = settings;
            this._keys = usable[0].keys;
        } catch (error) {
            console.warn(`Andromeda: couldn't bind the desktop control shortcut: ${error.message}`);
        }
    }

    _unbindShortcut() {
        if (this._binding)
            Main.wm.removeKeybinding(SHORTCUT);
        this._binding = null;
        this._keys = [];
    }

    _stop(selected = this._sessions.sessions) {
        const handles = [...selected.map(session => session.handle), ...selected.map(session => session.cast).filter(Boolean)];
        // Mutter may report each stop later, so the text lasts until the last session has gone.
        this._stopAllText = selected.length > 1 ? controlTexts(selected).ended : '';
        for (const handle of handles) {
            if (!this._handles.has(handle))
                continue;
            try {
                handle.stop();
            } catch (error) {
                console.warn(`Andromeda: couldn't stop desktop control: ${error.message}`);
            }
        }
    }

    _clearControl() {
        this._showing = false;
        this._stopAllText = '';
        this._endedText = '';
        for (const key of ['_nameTimer', '_endedTimer', '_x11Timer'])
            this._clearTimer(key);
        this._x11Deadline = 0;
        this._unbindShortcut();
        this._cardBody.hide();
        this._panel.menu.close({animate: false, deferForUnmap: false});
        this._cardBody.destroy_all_children();
        this._content.disconnectObject(this);
        this._content.remove_transition('opacity');
        this._hidePanel();
        this._clearFloats();
        this._syncLight();
        this._syncStock();
        this._agents()?.controlChanged();
    }

    _cardButton(text, callback, tint = '') {
        const label = wrappingLabel(text, null);
        label.x_align = Clutter.ActorAlign.CENTER;
        const button = new St.Button({child: label, label_actor: label, style_class: tint
            ? `andromeda-control-card-button andromeda-control-${tint}` : 'andromeda-control-card-button',
        can_focus: true, x_expand: true});
        button.connect('clicked', callback);
        return button;
    }

    _syncCard() {
        if (this._locked || !this.active)
            return;
        const {menu} = this._panel;
        const box = this._cardBody;
        const focus = global.stage.key_focus;
        const restoreFocus = focus && box.contains(focus);
        box.destroy_all_children();
        const sessions = this._sessions.sessions;
        const several = sessions.length > 1;
        const [first] = sessions;
        const {title, short, tint} = controlTexts(sessions);
        const header = row(null);
        header.set_style('spacing: 12px;');
        const plate = stable(new St.Widget({style_class: `andromeda-control-plate andromeda-control-${tint}`,
            layout_manager: new Clutter.BinLayout(), ...centered}));
        const mark = tint === 'other' ? 'desktop' : `agent-${tint}`;
        plate.add_child(this._icon(mark, 'andromeda-control-plate-mark'));
        header.add_child(plate);
        const heading = row(null, true);
        heading.add_child(wrappingLabel(title, 'andromeda-control-card-title'));
        heading.add_child(new St.Label({text: startedText(now() - first.started), style_class: 'andromeda-control-card-time'}));
        header.add_child(heading);
        box.add_child(header);

        const list = row('andromeda-control-session-list', true);
        for (const session of sessions) {
            const {kind, screen} = session;
            const content = row(null, true);
            content.set_style('spacing: 6px;');
            if (several) {
                const label = controlTexts([session]).short;
                content.add_child(wrappingLabel(label, 'andromeda-control-card-title'));
            }
            content.add_child(wrappingLabel(accessText({kind, screen}), 'andromeda-control-card-text'));
            if (kind === 'x11')
                content.add_child(wrappingLabel(accessText({kind: 'unnamed', screen}), 'andromeda-control-card-text'));
            if (kind === 'unnamed' && this._desktopSharing())
                content.add_child(wrappingLabel('Desktop Sharing is on in Settings, so this may be your own remote connection.',
                    'andromeda-control-card-text'));
            if (several)
                content.add_child(this._cardButton('Stop', () => this._stop([session]), controlTexts([session]).tint));
            list.add_child(content);
        }
        if (several) {
            box.add_child(stable(new St.ScrollView({child: list, style_class: 'andromeda-control-session-scroll',
                overlay_scrollbars: true, hscrollbar_policy: St.PolicyType.NEVER, vscrollbar_policy: St.PolicyType.AUTOMATIC})));
        } else {
            box.add_child(list);
        }

        const buttons = row('andromeda-control-card-buttons');
        buttons.layout_manager.homogeneous = true;
        const agents = this._agents();
        const target = several ? null : agents?.controlTarget(first.kind, first.callers);
        const appWindow = several ? null : this._appWindow(first);
        if (target || appWindow) {
            buttons.add_child(this._cardButton(`Show ${short}`, () => {
                menu.close({animate: false});
                if (target)
                    agents.showControlTarget(target);
                else {
                    const window = this._appWindow(first);
                    if (window)
                        Main.activateWindow(window);
                }
            }));
        }
        const stop = this._cardButton(several ? 'Stop all' : 'Stop', () => this._stop(), tint);
        buttons.add_child(stop);
        box.add_child(buttons);
        if (this._keys.length) {
            const keys = row('andromeda-control-card-buttons');
            keys.add_child(new St.Label({text: 'Or press', style_class: 'andromeda-control-card-text'}));
            for (const key of this._keys)
                keys.add_child(new St.Label({text: key, style_class: 'andromeda-control-key'}));
            box.add_child(keys);
        }
        settleChildStyles(box);
        if (restoreFocus)
            stop.grab_key_focus();
    }

    _appWindow(session) {
        return session.app?.get_windows()[0];
    }

    _desktopSharing() {
        const source = Gio.SettingsSchemaSource.get_default();
        return ['rdp', 'vnc'].some(protocol => {
            const schema = source.lookup(`${REMOTE_DESKTOP}.${protocol}`, true);
            return schema && new Gio.Settings({settings_schema: schema}).get_boolean('enable');
        });
    }

    _syncLight() {
        const time = now();
        const sessions = this._sessions.sessions.map(session => ({kind: session.kind, ageMs: time - session.started}));
        const show = this._showing && !this._locked && lightFor(sessions, {agentWorking: this._agentsWorking}) === 'on';
        const tint = show ? controlTexts(this._sessions.sessions).tint : null;
        if (tint !== this._lightTint) {
            this._lightTint = tint;
            if (tint) {
                const current = this._lights.values().next().value;
                this._rebuildLight(this._animate() ? current?.frame.opacity ?? 0 : 255);
            } else if (this._animate()) {
                for (const [monitor, {strips, frame}] of this._lights) {
                    if (frame.opacity > 0 && frame.mapped) {
                        fade(strips, 0, LIGHT_FADE_MS);
                        fade(frame, 0, LIGHT_FADE_MS);
                        if (frame.get_transition('opacity')) {
                            frame.connect('transition-stopped::opacity', (_actor, _name, finished) => {
                                if (finished && this._lights.get(monitor)?.frame === frame) {
                                    this._removeLight(monitor);
                                    this._syncUnredirect();
                                }
                            });
                            continue;
                        }
                    }
                    this._removeLight(monitor);
                }
            } else {
                this._destroyLight();
            }
        }

        // One deadline even if there are several X11 sessions.
        const next = Math.min(...sessions.filter(session => session.kind === 'x11' && session.ageMs < X11_LIGHT_MS)
            .map(session => time - session.ageMs + X11_LIGHT_MS));
        const deadline = this._showing && Number.isFinite(next) ? next : 0;
        if (deadline !== this._x11Deadline) {
            this._clearTimer('_x11Timer');
            this._x11Deadline = deadline;
            if (deadline)
                this._x11Timer = timeout(Math.max(1, deadline - time), () => {
                    this._x11Timer = this._x11Deadline = 0;
                    this._syncLight();
                });
        }
        this._syncFloats();
        this._syncUnredirect();
    }

    _destroyLight() {
        for (const monitor of this._lights.keys())
            this._removeLight(monitor);
        this._lightTint = null;
    }

    _removeLight(monitor) {
        const {strips, frame} = this._lights.get(monitor);
        this._lights.delete(monitor);
        frame.destroy();
        strips.destroy();
    }

    _rebuildLight(opacity = 255) {
        const tint = this._lightTint;
        this._destroyLight();
        if (tint) {
            this._lightTint = tint;
            for (const monitor of Main.layoutManager.monitors) {
                const light = this._createLight(monitor, LIGHT_COLORS[tint], opacity);
                this._lights.set(monitor, light);
            }
            for (const {root} of this._floats.values())
                Main.uiGroup.set_child_above_sibling(root, null);
        }
        this._syncUnredirect();
    }

    _createLight(monitor, color, opacity) {
        const {scale_factor: scale} = this._theme;
        const {width, height} = monitor;
        const depth = Math.min(34 * scale, Math.floor(Math.min(width, height) / 2));
        const strips = stable(new St.Widget({name: 'andromeda-control-glow', width, height, opacity,
            offscreen_redirect: Clutter.OffscreenRedirect.AUTOMATIC_FOR_OPACITY}));
        strips.set_position(monitor.x, monitor.y);
        const rgba = `rgba(${color}, 0.45)`;
        const clear = `rgba(${color}, 0)`;
        for (const [x, y, w, h, direction, start, end] of [
            [0, 0, width, depth, 'vertical', rgba, clear],
            [0, height - depth, width, depth, 'vertical', clear, rgba],
            [0, 0, depth, height, 'horizontal', rgba, clear],
            [width - depth, 0, depth, height, 'horizontal', clear, rgba],
        ]) {
            strips.add_child(new St.Widget({x, y, width: w, height: h,
                style: `background-gradient-direction: ${direction}; background-gradient-start: ${start}; background-gradient-end: ${end};`}));
        }
        const frame = new St.Widget({name: 'andromeda-control-light', width, height, opacity,
            style: `border: 2px solid rgb(${color}); border-radius: ${RADIUS}px;`});
        frame.set_position(monitor.x, monitor.y);
        this._addVisual(strips);
        Main.uiGroup.set_child_below_sibling(strips, Main.layoutManager.panelBox);
        this._addVisual(frame);
        if (opacity < 255) {
            fade(strips, 255, LIGHT_FADE_MS);
            fade(frame, 255, LIGHT_FADE_MS);
        }
        return {strips, frame};
    }

    _addVisual(actor) {
        Shell.util_set_hidden_from_pick(actor, true);
        // In GNOME 51 top chrome registers struts only when asked, with input handled by picking.
        Main.layoutManager.addTopChrome(actor, {trackFullscreen: false});
    }

    _watchWindow(window) {
        this._windows.add(window);
        window.connectObject('notify::fullscreen', () => {
            if (window.is_fullscreen() && this._showing && !this._locked) {
                const monitor = Main.layoutManager.monitors[window.get_monitor()];
                if (monitor?.inFullscreen)
                    this._showFloat(monitor);
            }
        }, 'unmanaged', () => {
            window.disconnectObject(this);
            this._windows.delete(window);
        }, this);
    }

    _monitorsChanged() {
        this._clearFloats();
        this._rebuildLight();
        this._syncFullscreen();
    }

    _syncFullscreen(force = false) {
        const previous = this._fullscreen;
        this._fullscreen = new Set(Main.layoutManager.monitors.filter(monitor => monitor.inFullscreen));
        for (const monitor of this._floats.keys()) {
            if (!this._fullscreen.has(monitor))
                this._removeFloat(monitor);
        }
        if (this._showing && !this._locked) {
            for (const monitor of this._fullscreen) {
                if (force || !previous.has(monitor))
                    this._showFloat(monitor);
            }
        }
        this._syncUnredirect();
    }

    _mayFloat() {
        return this._sessions.sessions.some(session => session.kind !== 'x11') || !!this._lightTint;
    }

    _showFloat(monitor) {
        if (!this._mayFloat())
            return;
        this._removeFloat(monitor);
        const root = stable(new St.Widget({name: 'andromeda-control-float', width: monitor.width,
            layout_manager: new Clutter.BinLayout()}));
        root.set_position(monitor.x, monitor.y + 8 * this._theme.scale_factor);
        const pill = row('andromeda-control-floating');
        pill.x_align = Clutter.ActorAlign.CENTER;
        const mark = this._icon('desktop', 'andromeda-control-mark');
        const label = new St.Label({y_align: Clutter.ActorAlign.CENTER});
        pill.add_child(mark);
        pill.add_child(label);
        root.add_child(pill);
        const timer = timeout(STOPPED_MS, () => {
            this._floats.get(monitor).timer = 0;
            this._removeFloat(monitor);
            this._syncUnredirect();
        });
        this._floats.set(monitor, {root, pill, mark, label, timer});
        this._syncFloats();
        this._addVisual(root);
        this._syncUnredirect();
    }

    _syncFloats() {
        if (!this._floats.size)
            return;
        if (!this._mayFloat()) {
            this._clearFloats();
            return;
        }
        const {title, tint} = controlTexts(this._sessions.sessions);
        const text = this._keys.length ? `${title}. ${this._keys.join('+')} to stop` : title;
        for (const {pill, mark, label} of this._floats.values()) {
            const icon = tint === 'other' ? 'desktop' : `agent-${tint}`;
            mark.gicon = new Gio.FileIcon({file: Gio.File.new_for_path(
                `${this._extension.path}/icons/andromeda-${icon}-symbolic.svg`)});
            pill.set_style_class_name(`andromeda-control-floating andromeda-control-${tint}`);
            label.text = text;
        }
    }

    _removeFloat(monitor) {
        const float = this._floats.get(monitor);
        if (float) {
            if (float.timer)
                GLib.source_remove(float.timer);
            float.root.destroy();
            this._floats.delete(monitor);
        }
    }

    _clearFloats() {
        for (const monitor of this._floats.keys())
            this._removeFloat(monitor);
    }

    _syncUnredirect() {
        const hold = this._floats.size > 0 || [...this._lights.keys()].some(monitor => monitor.inFullscreen);
        if (hold === this._unredirectHeld)
            return;
        this._unredirectHeld = hold;
        if (hold)
            global.compositor.disable_unredirect();
        else
            global.compositor.enable_unredirect();
    }

    disable() {
        if (!this._controller)
            return;
        this._controller.disconnectObject(this);
        this._clearCast();
        for (const handle of this._handles)
            handle.disconnectObject(this);
        this._handles.clear();
        for (const session of this._sessions.sessions)
            session.cancellable?.cancel();
        this._sessions = new ControlSessions();
        this._destroyLight();
        this._stock?.disconnectObject(this);
        this._clearControl();
        if (this._stockHidden)
            this._stock.container.show();
        Clutter.Event.remove_filter(this._stopFilter);
        this._menuInjections.clear();
        this._settings.disconnectObject(this);
        for (const window of this._windows)
            window.disconnectObject(this);
        this._windows.clear();
        Main.layoutManager.disconnectObject(this);
        this._theme.disconnectObject(this);
        global.display.disconnectObject(this);
        Main.sessionMode.disconnectObject(this);
        Main.screenShield?.disconnectObject(this);
        St.Settings.get().disconnectObject(this);
        this._extension.powerSaver.unsubscribe(this);
        this._panel.disconnectObject(this);
        for (const label of Object.values(this._labels))
            label.clutter_text.disconnectObject(this);
        if (this._panelLater)
            global.compositor.get_laters().remove(this._panelLater);
        this._panel.menu.disconnectObject(this);
        this._reveal.destroy();
        this._panel.destroy();
        this._panel = this._controller = null;
    }
}
