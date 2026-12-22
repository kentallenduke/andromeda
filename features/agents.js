import Atk from 'gi://Atk';
import Cairo from 'cairo';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';

import {adjustAnimationTime, ensureActorVisibleInScrollView} from 'resource:///org/gnome/shell/misc/animationUtils.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';

import {AgentAccess} from './agentAccess.js';
import {plainName} from '../lib/agentAccess.js';
import {AGENT_NAMES, AGENTS_PATH, AGENTS_XML, AgentSessions, agentChip, claudeSettled, parseAgentReport, processStart,
    sessionPlace, sessionState, sessionStatus, sessionTime, sessionTitle} from '../lib/agentSessions.js';
import {refreshPlugin} from '../lib/agentPlugin.js';
import {addCompactButton} from '../lib/compactCircle.js';
import {deskName} from '../lib/desksSettings.js';
import {setTimelineBezier} from '../lib/easing.js';
import {easeActor, STANDARD, STANDARD_DECELERATE} from '../lib/motion.js';
import {notificationDismissButton, watchNotificationDismissButton} from '../lib/notificationCardContent.js';
import {notificationDuration} from '../lib/notificationMotion.js';
import {placeInStatusArea} from '../lib/panelOrder.js';
import {quietFocus} from '../lib/quietFocus.js';
import {configureShadeReveal} from '../lib/shadeReveal.js';
import {addSoftShadow} from '../lib/softShadow.js';
import {themeSound} from '../lib/soundTheme.js';
import {makeSwipeDismissable} from './swipeDismiss.js';

const PTYXIS = 'org.gnome.Ptyxis';
const TAB_FOCUS_MS = 100;
const CHILD_PRUNE_MS = 3000;
const VISIBLE_ROWS = 6;
const now = () => Math.floor(GLib.get_monotonic_time() / 1000);
const centered = {x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER};

function stable(actor) {
    actor.add_accessible_state(Atk.StateType.HORIZONTAL);
    return actor;
}

// Dismissed cards closing their slot; the six-row cap counts them last.
const leavingRows = new WeakSet();
const rowHeaders = new WeakMap();

const SessionScroll = GObject.registerClass(
class SessionScroll extends St.ScrollView {
    closedHeightCap(forWidth) {
        const children = this.child.get_children();
        // Cards closing their slot count after the ones staying, so the cap only shrinks while they go.
        const rows = [...children.filter(row => !leavingRows.has(row)), ...children.filter(row => leavingRows.has(row))]
            .slice(0, VISIBLE_ROWS);
        const node = this.child.get_theme_node();
        const width = node.adjust_for_width(forWidth);
        let cap = (VISIBLE_ROWS - 1) * node.get_length('spacing');
        let tallest = 0;
        for (const row of rows) {
            const [, header] = rowHeaders.get(row).get_preferred_height(width);
            tallest = Math.max(tallest, header);
            cap += leavingRows.has(row) ? row.get_preferred_height(width)[1] : header;
        }
        return cap + (VISIBLE_ROWS - rows.length) * tallest;
    }

    vfunc_get_preferred_height(forWidth) {
        const node = this.get_theme_node();
        // The overlay scrollbar leaves the list its full width.
        const width = node.adjust_for_width(forWidth);
        const [, height] = this.child.get_preferred_height(width);
        // Round up so fractional reveal heights fit without briefly showing the scrollbar.
        return node.adjust_preferred_height(0, Math.ceil(Math.min(height, this.closedHeightCap(width))));
    }
});

const RunLayout = GObject.registerClass(
class RunLayout extends Clutter.BinLayout {
    vfunc_get_preferred_height(container, forWidth) {
        // The scroll view uses the minimum height to determine the scroll range.
        const [, height] = super.vfunc_get_preferred_height(container, forWidth);
        return [height, height];
    }

    vfunc_allocate(container, box) {
        // The slot clips the rows during the reveal. Their layout stays at full height.
        const runs = container.get_first_child();
        const [, height] = runs.get_preferred_height(box.get_width());
        runs.allocate(new Clutter.ActorBox({x1: box.x1, y1: box.y1, x2: box.x2, y2: box.y1 + Math.round(height)}));
    }
});

// A faint full circle with the moving part on top. `thickness` is a share of the diameter.
export function progressRing(thickness) {
    const ring = stable(new St.DrawingArea({style_class: 'andromeda-agents-ring', ...centered}));
    ring.set_pivot_point(0.5, 0.5);
    ring.connect('repaint', () => {
        const cr = ring.get_context();
        const [width, height] = ring.get_surface_size();
        const diameter = Math.min(width, height);
        const stroke = diameter * thickness;
        const radius = (diameter - stroke) / 2;
        const node = ring.get_theme_node();
        const draw = ({red, green, blue, alpha}, end) => {
            cr.setSourceRGBA(red / 255, green / 255, blue / 255, alpha / 255);
            cr.arc(width / 2, height / 2, radius, -Math.PI / 2, end);
            cr.stroke();
        };
        cr.setLineWidth(stroke);
        draw(node.get_color('-andromeda-ring-track'), Math.PI * 1.5);
        cr.setLineCap(Cairo.LineCap.ROUND);
        draw(node.get_foreground_color(), Math.PI * 0.1);
        cr.$dispose();
    });
    return ring;
}

export function syncRing(ring, animate) {
    const spinning = !!ring.get_transition('rotation-angle-z');
    if (spinning === animate)
        return;
    ring.remove_transition('rotation-angle-z');
    ring.rotation_angle_z = 0;
    if (animate) {
        // Shell's actor.ease() holds unredirect for the entire transition.
        const turn = new Clutter.PropertyTransition({property_name: 'rotation-angle-z',
            duration: 1400, progress_mode: Clutter.AnimationMode.LINEAR, repeat_count: -1});
        turn.set_from(0);
        turn.set_to(360);
        ring.add_transition('rotation-angle-z', turn);
    }
}

function isPtyxis(app) {
    return app?.get_id() === `${PTYXIS}.desktop`;
}

function isTerminal(app) {
    return isPtyxis(app) || !!app?.get_app_info()?.get_categories()?.split(';').includes('TerminalEmulator');
}

function readProcessStart(pid) {
    try {
        const [, bytes] = GLib.file_get_contents(`/proc/${pid}/stat`);
        return processStart(new TextDecoder().decode(bytes));
    } catch {
        return null;
    }
}

export class AgentsFeature {
    constructor(extension, settings) {
        this._extension = extension;
        this._settings = settings;
    }

    enable() {
        this._sessions = new AgentSessions();
        this._childPrunes = new Map();
        this._locations = new Map();
        this._windows = new Map();
        this._focusedTab = null;
        this._pendingTab = null;
        this._removeNotification = null;
        this._panel = this._claudeMonitor = null;
        this._toolMessage = null;
        this._scrollGroup = null;
        this._working = false;
        this._syncId = this._messageId = this._pruneId = this._childPruneId = this._focusLater = 0;
        this._tracker = Shell.WindowTracker.get_default();
        this._notifications = new Gio.Settings({schema_id: 'org.gnome.desktop.notifications'});
        this._sound = new Gio.Settings({schema_id: 'org.gnome.desktop.sound'});
        this._soundCancellable = new Gio.Cancellable();
        this._access = new AgentAccess(this._extension, this._settings, (caller, window) =>
            [...this._locations].some(([session, location]) => location.window === window &&
                session.pid === caller.pid && session.start === caller.start), request => this._toolUsed(request));
        this._access.enable();
        void refreshPlugin(this._extension.path);
        this._watchTabs();
        global.display.connectObject('notify::focus-window', () => this._focusChanged(), this);
        Main.overview.connectObject('hidden', () => {
            this._syncFocused();
            this._queueSync();
        }, this);
        global.window_manager.connectObject('destroy', () => {
            this._prune();
            this._queueSync();
        }, this);
        this._settings.connectObject('changed::agents-chip', () => this._syncChipEnabled(), this);
        Main.sessionMode.connectObject('updated', () => this._syncLock(), this);
        Main.screenShield?.connectObject('locked-changed', () => this._syncLock(), this);
        this._syncLock();
        const dbus = Gio.DBusExportedObject.wrapJSObject(AGENTS_XML, {
            Report: json => this._report(json),
            CallAsync: ([tool, args], invocation) => this._access.call(tool, args, invocation),
            Access: () => this._access.access(),
            Recent: () => this._access.recent(),
        });
        dbus.export(Gio.DBus.session, AGENTS_PATH);
        this._dbus = dbus;
    }

    _syncLock() {
        const locked = Main.sessionMode.isLocked || !!Main.screenShield?.locked;
        this._access.sync();
        if (this._sessions.setLocked(locked, now())) {
            if (locked) {
                this._soundCancellable.cancel();
                this._soundCancellable = new Gio.Cancellable();
            } else {
                this._prune();
                // Unlocking onto the same window brings no focus change.
                this._syncFocused();
            }
        }
        this._syncChipEnabled();
    }

    _watchTabs() {
        const daemon = Main.notificationDaemon?._gtkNotificationDaemon;
        const original = daemon?.RemoveNotificationAsync;
        if (typeof original !== 'function')
            return;
        const descriptor = Object.getOwnPropertyDescriptor(daemon, 'RemoveNotificationAsync');
        const feature = this;
        const wrapped = function (params, invocation) {
            const result = original.call(this, params, invocation);
            if (feature._removeNotification === wrapped && params[0] === PTYXIS)
                feature._tabReported(params[1]);
            return result;
        };
        // stock: ui/notificationDaemon.js GtkNotificationDaemon
        daemon.RemoveNotificationAsync = wrapped;
        this._removeNotification = wrapped;
        this._restoreDaemon = () => {
            if (daemon.RemoveNotificationAsync !== wrapped)
                return;
            if (descriptor)
                Object.defineProperty(daemon, 'RemoveNotificationAsync', descriptor);
            else
                delete daemon.RemoveNotificationAsync;
        };
    }

    _windowApp(window) {
        return window ? this._tracker.get_window_app(window) : null;
    }

    _watchWindow(window, app) {
        if (this._windows.has(window))
            return this._windows.get(window);
        const entry = {app, tab: null};
        this._windows.set(window, entry);
        window.connectObject('notify::title', () => {
            if (window === global.display.focus_window) {
                this._syncFocused();
                this._queueSync();
            }
        }, 'workspace-changed', () => this._queueSync(), 'unmanaged', () => {
            this._windows.delete(window);
            window.disconnectObject(this);
            if (this._pendingTab?.window === window)
                this._pendingTab = null;
            for (const [session, location] of this._locations) {
                if (location.window === window)
                    this._locations.delete(session);
            }
            this._prune();
            this._queueSync();
        }, this);
        return entry;
    }

    _tabReported(tab) {
        if (typeof tab !== 'string' || !tab || tab.length > 200)
            return;
        const window = global.display.focus_window;
        const app = this._windowApp(window);
        const entry = isPtyxis(app) ? this._watchWindow(window, app) : null;
        this._pendingTab = {tab, at: now(), window: entry ? window : null, previous: entry?.tab};
        if (entry) {
            entry.tab = tab;
            this._focusedTab = tab;
        }
        this._syncFocused();
        this._queueSync();
    }

    _focusChanged() {
        const window = global.display.focus_window;
        const app = this._windowApp(window);
        this._focusedTab = this._windows.get(window)?.tab ?? null;
        const pending = this._pendingTab;
        // Ptyxis can send RemoveNotification before Mutter announces the new window.
        // Undo its provisional association with the window that was focused at delivery.
        if (pending && now() - pending.at <= TAB_FOCUS_MS && isPtyxis(app)) {
            const old = this._windows.get(pending.window);
            if (old && pending.window !== window)
                old.tab = pending.previous;
            this._watchWindow(window, app).tab = this._focusedTab = pending.tab;
            this._pendingTab = null;
        }
        this._syncFocused();
        this._queueSync();
    }

    _bindPrompt(session) {
        const window = global.display.focus_window;
        const app = this._windowApp(window);
        if (!window || (!session.ancestors.includes(window.get_pid()) && !isTerminal(app)))
            return;
        const entry = this._watchWindow(window, app);
        this._locations.set(session, {window, tab: this._focusedTab || entry.tab});
        session.tabTitle = '';
    }

    _onScreen(session) {
        const location = this._locations.get(session);
        return location && location.window === global.display.focus_window &&
            (!location.tab || location.tab === this._focusedTab) && !Main.overview.visible;
    }

    _syncFocused() {
        if (this._sessions.locked)
            return;
        const window = global.display.focus_window;
        for (const session of this._sessions.items) {
            if (!this._onScreen(session))
                continue;
            const {tab} = this._locations.get(session);
            if (tab || !isPtyxis(this._windows.get(window).app))
                session.tabTitle = window.get_title() || '';
        }
    }

    _alive(session) {
        return readProcessStart(session.pid) === session.start;
    }

    _prune() {
        // A stopped run gets its grace period even if another report arrives first.
        const finished = this._sessions.prune(session => this._childPrunes.has(session) || this._alive(session), now());
        this._pruneLocations();
        for (const session of finished)
            this._playReportSound({session, needsSound: false, doneSound: true});
        this._pruneWorktrees();
        this._settleClaude();
    }

    _pruneWorktrees() {
        this._sessions.pruneWorktrees(path => GLib.file_test(`${path}/.git`, GLib.FileTest.EXISTS), now());
    }

    _scheduleChildPrune() {
        if (this._childPruneId || !this._childPrunes.size)
            return;
        const deadline = Math.min(...this._childPrunes.values());
        this._childPruneId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, Math.max(1, deadline - now()), () => {
            this._childPruneId = 0;
            const time = now();
            for (const [session, due] of this._childPrunes) {
                if (due <= time)
                    this._childPrunes.delete(session);
            }
            this._prune();
            this._queueSync();
            this._scheduleChildPrune();
            return GLib.SOURCE_REMOVE;
        });
    }

    _readClaudeStatus(pid) {
        try {
            const [, bytes] = GLib.file_get_contents(`${GLib.get_home_dir()}/.claude/sessions/${pid}.json`);
            return new TextDecoder().decode(bytes);
        } catch {
            return '';
        }
    }

    _settleClaude() {
        for (const session of this._sessions.items) {
            if (session.agent !== 'claude' || !['waiting', 'working'].includes(session.state))
                continue;
            const settled = claudeSettled(this._readClaudeStatus(session.pid), session, now(), Date.now());
            if (settled) {
                this._sessions.settle(session, settled, now());
                this._queueSync();
            }
        }
    }

    _watchClaude() {
        this._claudeMonitor = Gio.File.new_for_path(`${GLib.get_home_dir()}/.claude/sessions`)
            .monitor_directory(Gio.FileMonitorFlags.NONE, null);
        this._claudeMonitor.connectObject('changed', () => this._settleClaude(), this);
    }

    _pruneLocations() {
        for (const session of this._locations.keys()) {
            if (!this._sessions.has(session))
                this._locations.delete(session);
        }
        for (const session of this._childPrunes.keys()) {
            if (!this._sessions.has(session))
                this._childPrunes.delete(session);
        }
    }

    _report(json) {
        const report = parseAgentReport(json);
        if (!report)
            return;
        if (report.parent && ['Stop', 'StopFailure', 'Interrupt'].includes(report.event)) {
            const child = this._sessions.items.find(session => session.key === `${report.agent}:${report.session}` &&
                session.pid === report.pid && session.start === report.start);
            if (child) {
                this._childPrunes.set(child, now() + CHILD_PRUNE_MS);
                this._scheduleChildPrune();
            }
        }
        this._prune();
        const result = this._alive(report) || report.event === 'SessionEnd' ? this._sessions.apply(report, now()) : null;
        this._pruneLocations();
        if (result) {
            const {session} = result;
            if (report.worktrees.length)
                this._pruneWorktrees();
            if (!session.parent && report.event === 'UserPromptSubmit')
                this._bindPrompt(session);
            if (session.agent === 'claude' && !this._claudeMonitor)
                this._watchClaude();
            this._syncFocused();
            this._playReportSound(result);
        }
        this._queueSync();
    }

    _playReportSound({session, needsSound, doneSound}) {
        // A question has its own sound (Rev 12); a theme without it plays the notification sound.
        // A finish plays agent-done (Rev 14); a theme without it stays silent.
        const sound = !needsSound ? doneSound && themeSound('agent-done', null)
            : session.detail === 'question' ? themeSound('agent-question', 'message-new-instant') : 'message-new-instant';
        if (sound && !this._sessions.locked && !this._onScreen(session) && this._settings.get_boolean('agents-sound') &&
            this._notifications.get_boolean('show-banners') && this._sound.get_boolean('event-sounds')) {
            global.display.get_sound_player().play_from_theme(sound,
                needsSound ? 'An agent needs you' : 'An agent finished', this._soundCancellable);
        }
    }

    _target(session) {
        let location = this._locations.get(session);
        if (!location && session.parent)
            location = [...this._locations].findLast(([candidate]) =>
                candidate.agent === 'claude' && candidate.pid === session.parent)?.[1];
        if (location) {
            const {window, tab} = location;
            return {window, tab, app: this._windows.get(window).app};
        }
        for (const pid of session.ancestors) {
            const app = this._tracker.get_app_from_pid(pid);
            if (isTerminal(app))
                return {app};
        }
        return null;
    }

    controlTarget(agent, callers) {
        return this._sessions.items.find(session => session.agent === agent &&
            callers.some(caller => caller.pid === session.pid && caller.start === session.start) && this._target(session));
    }

    get working() {
        return this._working;
    }

    showControlTarget(session) {
        this._show(session);
    }

    controlChanged() {
        this._access.controlChanged();
        this._queueSync();
    }

    _show(session) {
        if (!this._sessions.has(session) || !this._alive(session)) {
            this._prune();
            this._queueSync();
            return;
        }
        const target = this._target(session);
        if (!target) {
            this._queueSync();
            return;
        }
        this._panel?.menu.close({animate: false});
        if (target.window) {
            Main.activateWindow(target.window);
            if (target.tab && isPtyxis(target.app)) {
                const params = new GLib.Variant('av', [new GLib.Variant('s', target.tab)]);
                target.app.activate_action('focus-tab-by-uuid', params, 0, -1, null).catch(error => {
                    logError(error, 'Andromeda Agents: opening the terminal tab');
                });
            }
        } else {
            target.app.activate();
        }
    }

    _syncChipEnabled() {
        if (!this._sessions.locked && this._settings.get_boolean('agents-chip')) {
            if (!this._panel)
                this._createChip();
            this._queueSync();
        } else if (this._panel) {
            this._destroyChip();
        }
    }

    _icon(name, styleClass) {
        const file = Gio.File.new_for_path(`${this._extension.path}/icons/andromeda-${name}-symbolic.svg`);
        return new St.Icon({gicon: new Gio.FileIcon({file}), style_class: styleClass, ...centered});
    }

    _createChip() {
        this._panel = new PanelMenu.Button(0.5, 'Agents');
        this._panel.add_style_class_name('andromeda-agents-button');
        // A click on the check clears it; a right click still opens the list.
        this._panel._clickGesture.connect('may-recognize', gesture => {
            if (this._chipState !== 'finished' || this._panel.menu.isOpen || gesture.get_button() === Clutter.BUTTON_SECONDARY)
                return true;
            this._sessions.seeFinished();
            this._queueSync();
            return false;
        });
        addCompactButton(this._panel, Main.panel, St.ThemeContext.get_for_stage(global.stage));
        const center = stable(new St.Widget({layout_manager: new Clutter.BinLayout()}));
        this._pill = stable(new St.Widget({style_class: 'andromeda-agents-pill', layout_manager: new Clutter.BinLayout(),
            clip_to_allocation: true, x_expand: false, y_expand: false, ...centered}));
        this._chipContent = stable(new St.BoxLayout({style_class: 'andromeda-agents-chip-content', ...centered}));
        const emblem = stable(new St.Widget({style_class: 'andromeda-agents-emblem',
            layout_manager: new Clutter.BinLayout(), ...centered}));
        this._chipRing = progressRing(0.1);
        emblem.add_child(this._chipRing);
        this._chipIcons = Object.fromEntries([...Object.keys(AGENT_NAMES), 'check', 'agents'].map(name => {
            const icon = this._icon(name === 'check' || name === 'agents' ? name : `agent-${name}`,
                'andromeda-agents-chip-icon');
            emblem.add_child(icon);
            return [name, icon];
        }));
        this._chipBubble = this._icon('chat-bubble', 'andromeda-agents-chip-bubble');
        this._chipBubble.hide();
        // Hidden until it has text: an empty label still takes its spacing and margin, which pushes the emblem aside.
        this._chipLabel = new St.Label({style_class: 'andromeda-agents-chip-label', visible: false,
            y_align: Clutter.ActorAlign.CENTER});
        // The pill uncovers the text as it grows, instead of showing it cut off with dots.
        this._chipLabel.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
        this._chipContent.add_child(emblem);
        this._chipContent.add_child(this._chipBubble);
        this._chipContent.add_child(this._chipLabel);
        this._pill.add_child(this._chipContent);
        center.add_child(this._pill);
        this._panel.add_child(center);
        this._panel.hide();
        this._chipState = this._chipTint = null;
        this._chipDeadline = 0;
        this._createPopup();
        Main.panel.addToStatusArea(`${this._extension.uuid}-agents`, this._panel);
        placeInStatusArea(this._panel, 'agents');
        const queue = () => this._queueSync();
        this._panel.connectObject('notify::mapped', queue, this);
        global.display.connectObject('in-fullscreen-changed', queue, this._panel);
        Main.layoutManager.connectObject('monitors-changed', queue, this._panel);
        this._desktop = new Gio.Settings({schema_id: 'org.gnome.desktop.wm.preferences'});
        this._desktop.connectObject('changed::workspace-names', queue, this._panel);
        St.Settings.get().connectObject('notify::enable-animations', queue, 'notify::reduced-motion', queue, this._panel);
        this._extension.powerSaver.subscribe(this._panel, queue);
    }

    _createPopup() {
        const {menu} = this._panel;
        menu.box.add_style_class_name('andromeda-agents-menu');
        addSoftShadow(menu.box, {radius: 32});
        quietFocus(menu.actor, this);
        this._reveal = configureShadeReveal(menu, {fillBackground: true});
        this._menuKeys = new Clutter.KeyController();
        this._menuKeys.connectObject('key-press', controller => this._moveFocus(controller.get_key()[1]), this);
        menu.actor.add_action_full('andromeda-agents-keys', Clutter.EventPhase.CAPTURE, this._menuKeys);

        const header = stable(new St.BoxLayout({style_class: 'andromeda-agents-header'}));
        header.add_child(new St.Label({text: 'Agents', x_expand: true, y_align: Clutter.ActorAlign.CENTER}));
        this._gear = new St.Button({style_class: 'andromeda-agents-action andromeda-agents-gear', can_focus: true,
            accessible_name: 'Agents settings', child: this._icon('settings', 'andromeda-agents-gear-icon')});
        this._gear.connect('clicked', () => {
            menu.close({animate: false});
            this._settings.set_string('prefs-initial-page', '');
            this._settings.set_string('prefs-initial-page', 'agents/agents');
            this._extension.openPreferences();
        });
        header.add_child(this._gear);
        menu.box.add_child(header);
        this._list = stable(new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL,
            style_class: 'andromeda-agents-list'}));
        this._rows = new Map();
        this._scroll = stable(new SessionScroll({child: this._list, overlay_scrollbars: true,
            style_class: 'andromeda-card-scroll andromeda-panel-card-scroll',
            hscrollbar_policy: St.PolicyType.NEVER, vscrollbar_policy: St.PolicyType.AUTOMATIC}));
        // The work area can make the scrollbar show below the six-card cap. Restyle after allocation.
        this._scroll.connectObject('notify::vscrollbar-visible', () => this._queueSync(), this);
        menu.box.add_child(this._scroll);
        this._clear = new St.Button({label: 'Clear finished', can_focus: true,
            style_class: 'andromeda-agents-action andromeda-agents-clear', x_align: Clutter.ActorAlign.END});
        this._clear.connect('clicked', () => {
            this._sessions.clearFinished(now());
            this._pruneLocations();
            this._sync();
        });
        menu.box.add_child(this._clear);
        menu.connectObject('open-state-changed', (_menu, open) => {
            if (open) {
                this._extension._features.get('panel-overflow')?.landArrivals(this._panel.container);
                this._prune();
                this._syncPopup(now());
            }
            // The list shows what has finished, also while it was open.
            if (!this._sessions.locked)
                this._sessions.seeFinished();
            this._queueSync();
        }, this);
    }

    _queueSync() {
        const working = this._sessions.items.some(session =>
            session.state === 'working' && (session.agent === 'claude' || session.agent === 'codex'));
        if (working !== this._working) {
            this._working = working;
            this._extension._features.get('agent-control')?.agentsWorkingChanged(working);
        }
        if (!this._panel || this._syncId)
            return;
        this._syncId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._syncId = 0;
            this._sync();
            return GLib.SOURCE_REMOVE;
        });
    }

    _toolUsed({tool, caller, appName}) {
        const agent = caller.key === 'claude' ? 'Claude' :
            Object.hasOwn(AGENT_NAMES, caller.key) ? AGENT_NAMES[caller.key] : plainName(caller.key);
        let label;
        switch (tool) {
        case 'open_app':
            label = `${agent} opened ${plainName(appName)}`;
            break;
        case 'open_file':
            label = `${agent} opened a file`;
            break;
        case 'switch_desk':
            label = `${agent} switched desks`;
            break;
        case 'switch_window':
            label = `${agent} switched windows`;
            break;
        case 'close_window':
            label = `${agent} closed a window`;
            break;
        case 'set_dark_style':
        case 'set_do_not_disturb':
        case 'set_volume':
            label = `${agent} changed a setting`;
            break;
        default:
            return;
        }
        this._toolMessage = {state: 'tool', agent: caller.key, label, deadline: now() + 4000, accessibleName: label};
        this._queueSync();
    }

    _animate() {
        const settings = St.Settings.get();
        return settings.enable_animations && settings.reducedMotion !== St.ReducedMotion.REDUCE;
    }

    _sync() {
        for (const [session, row] of this._rows) {
            if (row.committed) {
                row.actor.destroy();
                this._rows.delete(session);
            }
        }
        const time = now();
        const control = this._extension._features.get('agent-control');
        const sessions = this._sessions.ordered().filter(session => sessionState(session) !== 'working' || !control?.hidesWorking(session));
        let model = agentChip(sessions, time);
        if (this._toolMessage && time >= this._toolMessage.deadline)
            this._toolMessage = null;
        if (this._toolMessage && model?.state !== 'waiting')
            model = this._toolMessage;
        const {menu} = this._panel;
        const fullscreen = Main.layoutManager.primaryMonitor?.inFullscreen;
        if (fullscreen && menu.isOpen)
            menu.close({animate: false});
        // A list already open remains available after its last status has been seen or cleared.
        const visible = !fullscreen && (!!model || menu.isOpen);
        if (visible && model)
            this._updateChip(model);
        else if (menu.isOpen)
            this._updateChip({state: 'idle', agent: 'claude', label: '', deadline: 0, accessibleName: 'Agents'});
        if (fullscreen) {
            this._pill.remove_transition('width');
            this._pill.width = -1;
        }
        this._panel.visible = visible;
        this._scheduleMessage(visible && model ? model.deadline : 0);
        this._syncPruneTimer(visible && this._panel.mapped);
        const spin = this._animate() && !this._extension.powerSaver.active;
        syncRing(this._chipRing, spin && this._panel.mapped && model?.state === 'working');
        if (menu.isOpen) {
            this._syncPopup(time);
        } else {
            for (const row of this._rows.values()) {
                if (row.runClip.natural_height_set)
                    this._setGroup(row, row.arrow.visible && row.session.expanded);
                syncRing(row.ring, false);
                for (const run of row.runRows.values())
                    syncRing(run.ring, false);
            }
        }
    }

    _updateChip(model) {
        const {state, agent, label, accessibleName} = model;
        const animate = this._animate() && this._panel.mapped && this._pill.has_allocation();
        const width = animate ? Math.round(this._pill.allocation.get_width()) : 0;
        const previous = this._chipState;
        this._chipState = state;
        for (const name of ['working', 'waiting']) {
            if ((state === name) !== (previous === name))
                this._pill[state === name ? 'add_style_class_name' : 'remove_style_class_name'](`andromeda-agents-${name}`);
        }
        // Idle only shows under an open list, as the plain button.
        const tint = state === 'idle' || !Object.hasOwn(AGENT_NAMES, agent) ? null : `andromeda-agents-tint-${agent}`;
        if (tint !== this._chipTint) {
            if (this._chipTint)
                this._pill.remove_style_class_name(this._chipTint);
            if (tint)
                this._pill.add_style_class_name(tint);
            this._chipTint = tint;
        }
        this._panel.accessible_name = accessibleName;
        const glyph = state === 'finished' ? 'check' : state === 'idle' || !this._chipIcons[agent] ? 'agents' : agent;
        for (const [name, icon] of Object.entries(this._chipIcons))
            icon.visible = name === glyph;
        this._chipRing.visible = state === 'working';

        const waiting = state === 'waiting';
        if (this._chipLabel.text !== label || this._chipBubble.visible !== waiting) {
            this._pill.remove_transition('width');
            this._chipBubble.visible = waiting;
            this._chipLabel.text = label;
            this._chipLabel.visible = !!label;
            if (animate) {
                this._chipBubble.ensure_style();
                this._chipLabel.ensure_style();
                this._chipContent.ensure_style();
                this._pill.width = -1;
                const target = Math.round(this._pill.get_preferred_width(-1)[1]);
                this._pill.width = width;
                easeActor(this._pill, {width: target, duration: 250, onComplete: () => { this._pill.width = -1; }},
                    STANDARD_DECELERATE);
            } else {
                this._pill.width = -1;
            }
        } else if (!animate && this._pill.get_transition('width')) {
            this._pill.remove_transition('width');
            this._pill.width = -1;
        }
    }

    _scheduleMessage(deadline) {
        if (deadline === this._chipDeadline)
            return;
        this._chipDeadline = deadline;
        if (this._messageId)
            GLib.source_remove(this._messageId);
        this._messageId = deadline ? GLib.timeout_add(GLib.PRIORITY_DEFAULT,
            Math.max(1, deadline - now()), () => {
                this._messageId = this._chipDeadline = 0;
                this._sync();
                return GLib.SOURCE_REMOVE;
            }) : 0;
    }

    _syncPruneTimer(visible) {
        if (visible && !this._pruneId) {
            this._pruneId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 60, () => {
                this._prune();
                this._queueSync();
                return GLib.SOURCE_CONTINUE;
            });
        } else if (!visible && this._pruneId) {
            GLib.source_remove(this._pruneId);
            this._pruneId = 0;
        }
    }

    _makeRow(session, actionable) {
        const actor = actionable ? new St.Button({can_focus: true}) : new St.Bin({can_focus: true, reactive: true, track_hover: true});
        actor.add_style_class_name('andromeda-agents-row');
        stable(actor);
        // Its own y_expand keeps the dismiss button's from reaching the list when the button appears.
        const layers = stable(new St.Widget({layout_manager: new Clutter.BinLayout(), x_expand: true, y_expand: false}));
        const content = stable(new St.BoxLayout({style_class: 'andromeda-agents-row-content', x_expand: true,
            y_expand: true}));
        rowHeaders.set(actor, content);
        const plate = stable(new St.Widget({style_class: 'andromeda-agents-plate',
            layout_manager: new Clutter.BinLayout(), ...centered}));
        const ring = progressRing(0.05);
        ring.hide();
        plate.add_child(ring);
        const iconColor = session.agent === 'agy' ? 'andromeda-agents-secondary' : `andromeda-agents-${session.agent}`;
        plate.add_child(this._icon(`agent-${session.agent}`, `andromeda-agents-row-icon ${iconColor}`));
        const text = stable(new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL,
            style_class: 'andromeda-agents-text', x_expand: true, y_align: Clutter.ActorAlign.CENTER}));
        const title = new St.Label({style_class: 'andromeda-agents-title'});
        const status = new St.Label();
        const place = new St.Label({style_class: 'andromeda-agents-secondary'});
        for (const label of [title, status, place]) {
            label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            text.add_child(label);
        }
        const timeLabel = new St.Label({style_class: 'andromeda-agents-secondary', y_align: Clutter.ActorAlign.CENTER});
        const show = stable(new St.Bin({style_class: 'andromeda-agents-show', ...centered,
            child: new St.Label({text: 'Show', ...centered})}));
        const arrowIcon = this._icon('expand-more', 'andromeda-agents-arrow-icon');
        arrowIcon.set_pivot_point(0.5, 0.5);
        const arrow = new St.Button({style_class: 'andromeda-agents-arrow', can_focus: true, ...centered, child: arrowIcon});
        arrow.add_accessible_state(Atk.StateType.EXPANDABLE);
        arrow.hide();
        content.add_child(plate);
        content.add_child(text);
        content.add_child(timeLabel);
        content.add_child(show);
        content.add_child(arrow);
        const runs = stable(new St.BoxLayout({style_class: 'andromeda-agents-runs', orientation: Clutter.Orientation.VERTICAL}));
        const runClip = stable(new St.Widget({layout_manager: new RunLayout(), clip_to_allocation: true}));
        runClip.hide();
        runClip.add_child(runs);
        const body = stable(new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, x_expand: true}));
        body.add_child(content);
        body.add_child(runClip);
        const dismiss = notificationDismissButton('Dismiss', false);
        dismiss.add_style_class_name('andromeda-agents-dismiss');
        // The notification tray's fly-out, then the card's slot closes.
        const flyOut = makeSwipeDismissable(actor, {gestures: false, onDismiss: () => this._closeSlot(session, row)});
        let leaving = false;
        const canDismiss = () => !session.children.length && sessionState(session) !== 'working';
        dismiss.connect('clicked', () => {
            if (leaving || !canDismiss())
                return;
            leaving = true;
            // Closing the popup, a lock or a rebuilt row during the motion still dismisses the card.
            actor.connect('notify::mapped', () => {
                if (!actor.mapped)
                    this._commitDismiss(session, row);
            });
            actor.connect('destroy', () => this._commitDismiss(session, row));
            if (!flyOut.dismiss())
                this._closeSlot(session, row);
        });
        layers.add_child(body);
        layers.add_child(dismiss);
        actor.set_child(layers);
        // A tap on a card with a terminal opens it.
        const syncDismiss = watchNotificationDismissButton(actor, dismiss, !actionable, canDismiss);
        actor.connect('key-focus-in', () => this._queueScrollToFocus());
        arrow.connect('key-focus-in', () => this._queueScrollToFocus());
        arrow.connect('clicked', () => {
            if (!leaving && session.children.length) {
                session.expanded = !session.expanded;
                this._setGroup(row, session.expanded, true);
            }
        });
        if (actionable) {
            actor.add_style_class_name('andromeda-agents-clickable');
            actor.connect('clicked', () => {
                if (!leaving)
                    this._show(session);
            });
        }
        this._watchRing(ring);
        const row = {session, actor, actionable, ring, title, status, place, timeLabel, show, dismiss, syncDismiss,
            arrow, arrowIcon, runClip, runs, runRows: new Map(), committed: false};
        return row;
    }

    _watchRing(ring) {
        ring.connect('notify::mapped', () => syncRing(ring, ring.mapped && this._panel.menu.isOpen &&
            this._animate() && !this._extension.powerSaver.active));
    }

    _makeRun(session) {
        const actor = stable(new St.BoxLayout({style_class: 'andromeda-agents-run'}));
        const plate = stable(new St.Widget({style_class: 'andromeda-agents-plate andromeda-agents-run-plate',
            layout_manager: new Clutter.BinLayout(), ...centered}));
        const ring = progressRing(0.05);
        plate.add_child(ring);
        plate.add_child(this._icon(`agent-${session.agent}`, 'andromeda-agents-secondary andromeda-agents-run-icon'));
        const text = stable(new St.BoxLayout({style_class: 'andromeda-agents-run-text', x_expand: true,
            y_align: Clutter.ActorAlign.CENTER}));
        const name = new St.Label({style_class: 'andromeda-agents-run-name', text: AGENT_NAMES[session.agent],
            y_align: Clutter.ActorAlign.END});
        const folder = new St.Label({style_class: 'andromeda-agents-secondary', x_expand: true, y_align: Clutter.ActorAlign.END});
        folder.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        const timeLabel = new St.Label({style_class: 'andromeda-agents-secondary', y_align: Clutter.ActorAlign.CENTER});
        text.add_child(name);
        text.add_child(folder);
        actor.add_child(plate);
        actor.add_child(text);
        actor.add_child(timeLabel);
        this._watchRing(ring);
        return {actor, plate, ring, name, folder, timeLabel};
    }

    _setGroup(row, expanded, toggled = false) {
        const {arrow, arrowIcon, runClip, runs} = row;
        const animate = toggled && arrow.mapped && this._animate();
        const from = animate && runClip.visible ? Math.round(runClip.height) : 0;
        runClip.remove_transition('height');
        arrowIcon.remove_transition('rotation-angle-z');
        arrow[expanded ? 'add_accessible_state' : 'remove_accessible_state'](Atk.StateType.EXPANDED);
        arrow.accessible_name = expanded ? `Hide agents started by ${row.title.text}` : `Show agents started by ${row.title.text}`;
        const rotation_angle_z = expanded ? 180 : 0;
        const finish = () => {
            runClip.visible = expanded;
            runClip.height = -1;
            if (toggled) {
                this._syncScroll();
                if (expanded)
                    this._queueScrollToFocus(row);
            }
        };
        if (!animate) {
            arrowIcon.rotation_angle_z = rotation_angle_z;
            finish();
            return;
        }
        runClip.height = from;
        runClip.show();
        runs.ensure_style();
        for (const {actor, plate, name, folder, timeLabel} of row.runRows.values()) {
            for (const widget of [actor, plate, name, folder, timeLabel])
                widget.ensure_style();
        }
        this._syncScroll();
        const height = expanded ? Math.round(runs.get_preferred_height(-1)[1]) : 0;
        easeActor(arrowIcon, {rotation_angle_z, duration: 200}, STANDARD);
        easeActor(runClip, {height, duration: 200, onComplete: finish}, STANDARD);
    }

    _syncRuns(row, time, spin) {
        const {children, expanded} = row.session;
        for (const [session, run] of row.runRows) {
            if (!children.includes(session)) {
                run.actor.destroy();
                row.runRows.delete(session);
            }
        }
        for (const [index, child] of children.entries()) {
            let run = row.runRows.get(child);
            if (!run) {
                run = this._makeRun(child);
                row.runRows.set(child, run);
                row.runs.insert_child_at_index(run.actor, index);
            }
            const last = index === children.length - 1;
            if (last !== run.actor.has_style_class_name('andromeda-agents-run-last'))
                run.actor[last ? 'add_style_class_name' : 'remove_style_class_name']('andromeda-agents-run-last');
            run.folder.text = sessionTitle(child);
            run.timeLabel.text = sessionTime(child, time);
            syncRing(run.ring, spin && run.ring.mapped);
        }
        const grouped = children.length > 0;
        if (grouped !== row.arrow.visible) {
            if (!grouped && global.stage.key_focus === row.arrow)
                row.actor.grab_key_focus();
            row.arrow.visible = grouped;
            row.actor[grouped ? 'add_style_class_name' : 'remove_style_class_name']('andromeda-agents-grouped');
            this._setGroup(row, grouped && expanded);
        } else if (grouped) {
            if (row.runClip.natural_height_set && !row.runClip.get_transition('height'))
                this._setGroup(row, expanded);
            else if (!this._animate() && row.runClip.natural_height_set)
                this._setGroup(row, expanded, true);
            row.arrow.accessible_name = expanded ? `Hide agents started by ${row.title.text}` : `Show agents started by ${row.title.text}`;
        }
    }

    // _sync takes a committed card away, also with the popup closed.
    _commitDismiss(session, row) {
        if (row.committed)
            return;
        row.committed = true;
        session.dismissed = !session.children.length;
        if (this._panel)
            this._queueSync();
    }

    // The slot closes, then the list's spacing goes with the card.
    _closeSlot(session, row) {
        const {actor} = row;
        actor.reactive = false;
        const focus = global.stage.key_focus;
        if (focus && actor.contains(focus)) {
            const rows = this._focusableRows();
            const index = rows.indexOf(actor);
            (rows[index + 1] || rows[index - 1] || this._gear).grab_key_focus();
        }
        actor.can_focus = false;
        leavingRows.add(actor);
        const from = Math.round(actor.height);
        const duration = adjustAnimationTime(notificationDuration(actor));
        let timeline = null;
        const stop = () => {
            actor.disconnectObject(timeline);
            timeline.stop();
            timeline = null;
        };
        const finish = () => {
            if (timeline)
                stop();
            row.committed = true;
            session.dismissed = !session.children.length;
            this._sync();
        };
        if (!duration || from <= 0) {
            finish();
            return;
        }
        timeline = new Clutter.Timeline({actor, duration});
        setTimelineBezier(timeline, ...STANDARD);
        timeline.connect('new-frame', () => {
            actor.height = Math.round(from * (1 - timeline.get_progress()));
        });
        timeline.connect('completed', () => {
            if (timeline)
                finish();
        });
        // Closing the popup ends the motion; the click's handlers dismiss the card.
        actor.connectObject('notify::mapped', () => {
            if (!actor.mapped)
                stop();
        }, 'destroy', stop, timeline);
        timeline.start();
    }

    _syncPopup(time) {
        const sessions = this._sessions.ordered();
        const focus = global.stage.key_focus;
        const focusedSession = [...this._rows].find(([, row]) => focus && row.actor.contains(focus))?.[0];
        const focusedIndex = focusedSession ? this._focusableRows().indexOf(this._rows.get(focusedSession).actor) : 0;
        let rowsChanged = false;
        for (const [session, row] of this._rows) {
            if (!sessions.includes(session)) {
                row.actor.destroy();
                this._rows.delete(session);
                rowsChanged = true;
            }
        }
        const spin = this._animate() && !this._extension.powerSaver.active;
        for (const [index, session] of sessions.entries()) {
            const target = this._target(session);
            const actionable = !!target;
            let row = this._rows.get(session);
            if (!row || row.actionable !== actionable) {
                row?.actor.destroy();
                row = this._makeRow(session, actionable);
                this._rows.set(session, row);
                this._list.insert_child_at_index(row.actor, index);
                rowsChanged = true;
            } else if (this._list.get_child_at_index(index) !== row.actor) {
                this._list.set_child_at_index(row.actor, index);
                rowsChanged = true;
            }
            const state = sessionState(session);
            const waiting = state === 'waiting';
            if (waiting !== row.actor.has_style_class_name('andromeda-agents-waiting-row'))
                row.actor[waiting ? 'add_style_class_name' : 'remove_style_class_name']('andromeda-agents-waiting-row');
            const workspace = target?.window?.get_workspace();
            row.title.text = sessionTitle(session);
            row.status.text = sessionStatus(session);
            row.status.style_class = {waiting: 'andromeda-agents-needs-you', finished: 'andromeda-agents-done'}[state] ||
                'andromeda-agents-secondary';
            row.place.text = sessionPlace(session, workspace ? deskName(this._desktop, workspace.index()) : '');
            row.timeLabel.text = sessionTime(session, time);
            row.show.visible = waiting && actionable;
            row.timeLabel.visible = !waiting;
            row.ring.visible = state === 'working';
            syncRing(row.ring, spin && row.ring.mapped);
            row.actor.accessible_name = actionable
                ? `Show ${row.title.text}, ${row.status.text}, ${row.place.text}`
                : `${row.title.text}, ${row.status.text}, ${row.place.text}`;
            row.dismiss.accessible_name = `Dismiss ${row.title.text}`;
            row.syncDismiss();
            this._syncRuns(row, time, spin);
        }
        this._scroll.visible = sessions.length > 0;
        this._syncScroll();
        this._clear.visible = sessions.some(session => sessionState(session) === 'finished');
        const focusedRow = this._rows.get(focusedSession);
        const current = global.stage.key_focus;
        const kept = current && focusedRow?.actor.contains(current);
        if (focusedSession && !kept || focus === this._clear && !this._clear.visible) {
            // After a dismissed card comes the one that took its place.
            const rows = this._focusableRows();
            (focusedRow?.actor || rows[Math.min(focusedIndex, rows.length - 1)] || this._gear).grab_key_focus();
        } else if (focusedRow && rowsChanged) {
            this._queueScrollToFocus();
        }
    }

    _syncScroll() {
        // The rows are single-line. Reserve the gutter for their full height during a reveal.
        let [, height] = this._list.get_preferred_height(-1);
        for (const {runClip, runs} of this._rows.values()) {
            if (runClip.visible && runClip.natural_height_set)
                height += runs.get_preferred_height(-1)[1] - runClip.get_preferred_height(-1)[1];
        }
        const scrolls = this._scroll.visible && (height > this._scroll.closedHeightCap(-1) || this._scroll.vscrollbar_visible);
        if (scrolls !== this._list.has_style_class_name('andromeda-agents-scrolls'))
            this._list[scrolls ? 'add_style_class_name' : 'remove_style_class_name']('andromeda-agents-scrolls');
    }

    _queueScrollToFocus(group = null) {
        if (!this._panel?.menu.isOpen)
            return;
        if (group)
            this._scrollGroup = group;
        if (this._focusLater)
            return;
        this._focusLater = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            const group = this._scrollGroup;
            const focus = global.stage.key_focus;
            const row = [...this._rows.values()].find(row => focus === row.actor || focus === row.arrow);
            const actor = group && this._rows.get(group.session) === group && group.runClip.mapped ? group.runClip : row?.actor;
            if (this._panel.menu.isOpen && actor?.mapped) {
                for (let parent = actor; parent !== this._scroll; parent = parent.get_parent()) {
                    if (!parent.has_allocation())
                        return GLib.SOURCE_CONTINUE;
                }
                if (!this._scroll.has_allocation())
                    return GLib.SOURCE_CONTINUE;
                ensureActorVisibleInScrollView(this._scroll, actor);
            }
            this._scrollGroup = null;
            this._focusLater = 0;
            return GLib.SOURCE_REMOVE;
        });
    }

    _focusableRows() {
        return this._list.get_children().filter(actor => actor.can_focus);
    }

    _moveFocus(key) {
        // St doesn't look for focusable actors inside a focusable card.
        const focused = global.stage.key_focus;
        const row = [...this._rows.values()].find(({actor, dismiss, arrow}) =>
            focused === actor || focused === dismiss || focused === arrow);
        // A working card has no dismiss button.
        const dismissable = row?.dismiss.visible;
        if (dismissable && key === Clutter.KEY_Delete) {
            row.dismiss.emit('clicked', 0);
            return Clutter.EVENT_STOP;
        }
        const action = row?.arrow.visible ? row.arrow : dismissable ? row.dismiss : null;
        if (action && (key === Clutter.KEY_Tab && focused === row.actor ||
            key === Clutter.KEY_ISO_Left_Tab && focused === action)) {
            (key === Clutter.KEY_Tab ? action : row.actor).grab_key_focus();
            return Clutter.EVENT_STOP;
        }
        if (key === Clutter.KEY_ISO_Left_Tab && (focused === row?.actor || focused === this._clear)) {
            const actors = this._focusableRows();
            const previous = actors[(focused === this._clear ? actors.length : actors.indexOf(focused)) - 1];
            const previousRow = [...this._rows.values()].find(({actor}) => actor === previous);
            if (previousRow?.arrow.visible) {
                previousRow.arrow.grab_key_focus();
                return Clutter.EVENT_STOP;
            }
        }
        if (key !== Clutter.KEY_Up && key !== Clutter.KEY_Down)
            return Clutter.EVENT_PROPAGATE;
        const actors = [this._gear, ...this._focusableRows()];
        if (this._clear.visible)
            actors.push(this._clear);
        const index = actors.findIndex(actor => focused && actor.contains(focused));
        const next = index < 0 ? 0 : Math.max(0, Math.min(actors.length - 1, index + (key === Clutter.KEY_Up ? -1 : 1)));
        actors[next].grab_key_focus();
        return Clutter.EVENT_STOP;
    }

    _destroyChip() {
        const panel = this._panel;
        this._panel = null;
        for (const id of [this._syncId, this._messageId, this._pruneId]) {
            if (id)
                GLib.source_remove(id);
        }
        this._syncId = this._messageId = this._pruneId = 0;
        if (this._focusLater)
            global.compositor.get_laters().remove(this._focusLater);
        this._focusLater = 0;
        this._scrollGroup = null;
        this._extension.powerSaver.unsubscribe(panel);
        global.display.disconnectObject(panel);
        Main.layoutManager.disconnectObject(panel);
        St.Settings.get().disconnectObject(panel);
        this._desktop?.disconnectObject(panel);
        panel.disconnectObject(this);
        panel.menu.disconnectObject(this);
        panel.menu.actor.disconnectObject(this);
        this._scroll.disconnectObject(this);
        this._menuKeys?.disconnectObject(this);
        panel.menu.close({animate: false, deferForUnmap: false});
        this._reveal?.destroy();
        panel.destroy();
        this._pill = this._chipTint = this._chipContent = this._chipRing = this._chipIcons = this._chipBubble =
            this._chipLabel = this._menuKeys = this._gear = this._list = this._scroll = this._clear =
            this._desktop = this._rows = this._reveal = null;
    }

    disable() {
        if (this._childPruneId)
            GLib.source_remove(this._childPruneId);
        this._childPruneId = 0;
        this._childPrunes.clear();
        if (this._working)
            this._extension._features.get('agent-control')?.agentsWorkingChanged(false);
        this._removeNotification = null;
        this._restoreDaemon?.();
        this._restoreDaemon = null;
        this._settings.disconnectObject(this);
        global.display.disconnectObject(this);
        global.window_manager.disconnectObject(this);
        Main.overview.disconnectObject(this);
        Main.sessionMode.disconnectObject(this);
        Main.screenShield?.disconnectObject(this);
        for (const window of this._windows.keys())
            window.disconnectObject(this);
        if (this._panel)
            this._destroyChip();
        this._access.disable();
        this._access = null;
        this._dbus?.unexport();
        this._dbus = null;
        this._claudeMonitor?.disconnectObject(this);
        this._claudeMonitor?.cancel();
        this._soundCancellable?.cancel();
        this._claudeMonitor = this._windows = this._sessions = this._locations = this._pendingTab = this._focusedTab = this._tracker =
            this._notifications = this._sound = this._soundCancellable = null;
    }
}
