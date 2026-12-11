import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {NudgeCard} from '../lib/nudgeCard.js';
import {deskNudgeTriggered, localNudgeDay, nudgeBlocker, nudgeContent, NudgeTriggers,
    parseNudgeState, serializeNudgeShown} from '../lib/nudges.js';
import {normalizeSessionMode} from '../lib/sessionMode.js';
import {ANDROMEDA, MUTTER_KEYS, QUARTER_TILING_KEY, WM_KEYS} from '../lib/shortcutCatalog.js';
import {taskbarEdge} from '../lib/taskbarGeometry.js';
import {launchTips} from '../lib/tipsLauncher.js';
import {topBarRect} from '../lib/topBars.js';

const SHOW_MS = 8000;
const STATE = 'tips-nudge-state';
const BAR_SIDE = {bottom: 'above', left: 'right', right: 'left'};
const FEATURE_KEYS = new Map([
    ['clipboard', 'clipboard-enabled'],
    ['desks', 'desks-enabled'],
    ['keyboard-quarters', QUARTER_TILING_KEY],
]);

export class NudgesFeature {
    constructor(extension, settings) {
        this._features = extension._features;
        this._path = extension.path;
        this._settings = settings;
    }

    enable() {
        this._triggers = new NudgeTriggers();
        this._pending = new Map();
        this._windowIdle = this._blockerIdle = 0;
        this._notificationSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.notifications'});
        this._shortcutSettings = new Map([
            [ANDROMEDA, this._settings],
            [MUTTER_KEYS, new Gio.Settings({schema_id: MUTTER_KEYS})],
            [WM_KEYS, new Gio.Settings({schema_id: WM_KEYS})],
        ]);

        global.display.connectObject('window-created', (_display, window) => this._windowCreated(window),
            'notify::focus-window', () => {
                if (this._modal)
                    this._card?.hide();
                else
                    this._queueBlockerSync();
            }, this);
        Main.overview.connectObject('showing', () => this._card?.hide(), 'hidden', () => {
            for (const pending of this._pending.values()) {
                if (pending.blocker === 'overview')
                    pending.blocker = null;
            }
            this._queueBlockerSync();
        }, this);
        this._notificationSettings.connectObject('changed::show-banners', () => {
            if (this._dnd)
                this._card?.hide();
        }, this);
        this._settings.connectObject('changed::tips-nudges', () => {
            if (!this._settings.get_boolean('tips-nudges'))
                this._card?.hide();
        }, 'changed::tips-used', () => {
            if (this._settings.get_strv('tips-used').includes(this._cardId))
                this._card?.hide();
        }, 'changed::taskbar-position', () => this._card?.hide(),
        'changed::taskbar-enabled', () => this._card?.hide(),
        'changed::desk-switcher-placement', () => this._card?.hide(), this);
        for (const [id, key] of FEATURE_KEYS) {
            this._settings.connectObject(`changed::${key}`, () => {
                if (this._cardId === id && !this._settings.get_boolean(key))
                    this._card?.hide();
            }, this);
        }
        global.stage.connectObject('notify::is-grabbed', () => this._queueBlockerSync(), this);
    }

    get _dnd() {
        return !this._notificationSettings.get_boolean('show-banners');
    }

    get _modal() {
        return Main.modalCount > 0 || global.display.focus_window?.get_window_type() === Meta.WindowType.MODAL_DIALOG;
    }

    _queueBlockerSync() {
        if (this._blockerIdle || !(this._card?.visible || this._pending.size))
            return;
        // pushModal updates modalCount after grabbing, and the overview releases its grab after hidden.
        this._blockerIdle = GLib.idle_add_once(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._blockerIdle = 0;
            const modal = this._modal;
            if (modal)
                this._card?.hide();
            for (const [id, {monitorIndex, blocker}] of this._pending) {
                if (blocker === 'overview' || (blocker === 'modal' && modal))
                    continue;
                this._pending.delete(id);
                if (id !== 'desks' || this._desksTriggered())
                    this._show(id, monitorIndex);
            }
        });
    }

    recordClipboardCopy() {
        if (this._triggers.clipboardCopy(GLib.get_monotonic_time() / 1000))
            this._show('clipboard', global.display.get_current_monitor(), {defer: true});
    }

    recordDragTile(monitorIndex) {
        if (this._triggers.dragTile())
            this._show('keyboard-quarters', monitorIndex, {defer: true});
    }

    _desksTriggered() {
        const desks = this._features.get('desks');
        const workspace = global.workspace_manager.get_active_workspace();
        return desks && deskNudgeTriggered(desks.count, desks.windowCount(workspace));
    }

    _windowCreated(window) {
        if (this._windowIdle || !this._features.has('desks'))
            return;
        this._windowIdle = GLib.idle_add_once(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._windowIdle = 0;
            if (this._desksTriggered()) {
                const monitorIndex = window.get_monitor();
                this._show('desks', monitorIndex >= 0 ? monitorIndex : global.display.get_current_monitor(), {defer: true});
            }
        });
    }

    _anchor(id, monitor) {
        const index = monitor.index;
        if (id === 'desks') {
            const label = this._features.get('desk-label')?.getTopBarLabelRect(index);
            const bar = label && topBarRect(index);
            if (bar) {
                const rtl = Clutter.get_default_text_direction() === Clutter.TextDirection.RTL;
                const rect = {x: label.x, y: bar.y, width: label.width, height: bar.height};
                return {rect, monitor, side: 'below', gap: 10, align: rtl ? 'end' : 'start',
                    offset: rtl ? 130 : -130, inset: 0};
            }
        }
        const rect = this._features.get('taskbar')?.getBarRect(index);
        return rect && {rect, monitor, side: BAR_SIDE[taskbarEdge(this._settings)], gap: 12, inset: 0};
    }

    // The probe can exercise real eligibility, placement and buttons without waiting for triggers.
    debugShow(id, monitorIndex, launcher = launchTips) {
        return this._show(id, monitorIndex, {launcher});
    }

    _show(id, monitorIndex, {defer = false, launcher = launchTips} = {}) {
        if (!this._triggers || this._card?.visible)
            return false;
        const monitor = Main.layoutManager.monitors[monitorIndex];
        const key = FEATURE_KEYS.get(id);
        if (!monitor || !key || !this._settings.get_boolean(key) ||
            ((id === 'clipboard' || id === 'desks') && !this._features.has(id)))
            return false;

        const state = parseNudgeState(this._settings.get_string(STATE));
        const day = localNudgeDay();
        const content = nudgeContent(id, (schema, key) => this._shortcutSettings.get(schema).get_strv(key));
        const blocker = nudgeBlocker(id, state, day, {
            enabled: this._settings.get_boolean('tips-nudges'), used: this._settings.get_strv('tips-used'),
            sessionMode: normalizeSessionMode(Main.sessionMode), fullscreen: monitor.inFullscreen, dnd: this._dnd,
            modal: this._modal, overview: Main.overview.visible || Main.overview.visibleTarget,
            shortcutSet: !!content,
        });
        if (blocker === 'ineligible')
            return false;
        const anchor = this._anchor(id, monitor);
        if (!anchor)
            return false;
        if (blocker) {
            if (defer)
                this._pending.set(id, {monitorIndex, blocker});
            return false;
        }

        const {icon, ...text} = content;
        const gicon = new Gio.FileIcon({file: Gio.File.new_for_path(`${this._path}/icons/${icon}.svg`)});
        this._card?.destroy();
        this._card = new NudgeCard({...text, gicon, hideMs: SHOW_MS, onButton: () => {
            if (id === 'clipboard') {
                this._features.get(id)?.openForTips();
            } else if (id === 'desks') {
                this._features.get(id)?.addDesk();
            } else {
                try {
                    launcher(this._path, '--tip', id);
                } catch (error) {
                    logError(error, 'Andromeda Explore could not launch');
                }
            }
        }});
        this._cardId = id;
        if (!this._card.show(anchor))
            return false;
        this._settings.set_string(STATE, serializeNudgeShown(state, id, day));
        this._triggers.shown(id);
        return true;
    }

    disable() {
        global.display.disconnectObject(this);
        global.stage.disconnectObject(this);
        Main.overview.disconnectObject(this);
        this._notificationSettings?.disconnectObject(this);
        this._settings.disconnectObject(this);
        for (const source of [this._windowIdle, this._blockerIdle]) {
            if (source)
                GLib.source_remove(source);
        }
        this._windowIdle = this._blockerIdle = 0;
        this._pending?.clear();
        this._card?.destroy();
        this._card = this._cardId = this._triggers = this._notificationSettings = this._shortcutSettings = null;
    }
}
