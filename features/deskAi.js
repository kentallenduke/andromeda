import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Animation from 'resource:///org/gnome/shell/ui/animation.js';
import * as Dialog from 'resource:///org/gnome/shell/ui/dialog.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as ModalDialog from 'resource:///org/gnome/shell/ui/modalDialog.js';

import {deskModelMessages, parseDeskNames, parseTidyGroups} from '../lib/deskModel.js';
import {isDefaultDeskName} from '../lib/desksSettings.js';
import {isHiddenPlayerWindow} from '../lib/hiddenWindows.js';
import {ask, findServer, listModels, pickModel} from '../lib/localModel.js';
import {isUserSession} from '../lib/sessionMode.js';
import {addDialogShadow} from '../lib/softShadow.js';
import {planTidyDesks, planTidyUndo} from '../lib/tidyDesks.js';
import {DesktopSnackbar} from './desktopSnackbar.js';

const READY = 'local-model-ready';
const SUGGEST_TIMEOUT = 20000;
const TIDY_TIMEOUT = 60000;
const NO_GROUPS = "Your local model couldn't group these windows";

function box(styleClass, orientation = Clutter.Orientation.VERTICAL) {
    const actor = new St.BoxLayout({style_class: styleClass, orientation});
    actor.add_accessible_state(orientation === Clutter.Orientation.VERTICAL ? Atk.StateType.VERTICAL : Atk.StateType.HORIZONTAL);
    return actor;
}

function label(text, styleClass) {
    const actor = new St.Label({text, style_class: styleClass, x_expand: true, y_align: Clutter.ActorAlign.CENTER});
    actor.clutter_text.set({line_wrap: true, line_wrap_mode: Pango.WrapMode.WORD_CHAR, ellipsize: Pango.EllipsizeMode.NONE});
    return actor;
}

function scrollPreview(scroll, event) {
    const {vadjustment: adjustment} = scroll;
    const {lower, upper, page_size: page, step_increment: step} = adjustment;
    const end = Math.max(lower, upper - page);
    let {value} = adjustment;
    switch (event.get_key_symbol()) {
    case Clutter.KEY_Up: value -= step; break;
    case Clutter.KEY_Down: value += step; break;
    case Clutter.KEY_Page_Up: value -= page; break;
    case Clutter.KEY_Page_Down: value += page; break;
    case Clutter.KEY_Home: value = lower; break;
    case Clutter.KEY_End: value = end; break;
    default: return Clutter.EVENT_PROPAGATE;
    }
    adjustment.value = Math.clamp(value, lower, end);
    return Clutter.EVENT_STOP;
}

function titleInfo(window) {
    const app = Shell.WindowTracker.get_default().get_window_app(window);
    return {app: app?.get_name() ?? '', title: window.get_title() ?? '', icon: app?.get_icon() ?? null};
}

function deskWindows(workspace) {
    return workspace.list_windows().filter(window => !window.is_on_all_workspaces() &&
        !window.skip_taskbar && !isHiddenPlayerWindow(window) &&
        [Meta.WindowType.NORMAL, Meta.WindowType.DIALOG, Meta.WindowType.MODAL_DIALOG].includes(window.get_window_type()));
}

function isNormalDeskWindow(window) {
    return window.get_window_type() === Meta.WindowType.NORMAL &&
        !window.skip_taskbar && !window.is_on_all_workspaces() && !isHiddenPlayerWindow(window);
}

async function request(settings, windows, tidy, cancellable) {
    let timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, tidy ? TIDY_TIMEOUT : SUGGEST_TIMEOUT, () => {
        timer = 0;
        cancellable.cancel();
        return GLib.SOURCE_REMOVE;
    });
    const clearTimer = () => {
        if (timer)
            GLib.source_remove(timer);
        timer = 0;
    };
    const cancelId = cancellable.connect(clearTimer);
    try {
        const server = await findServer(settings, cancellable);
        const models = await listModels(server, cancellable);
        const model = pickModel(models, {name: settings.get_string('local-model-name')});
        let length = 0;
        return await ask({server, model, messages: deskModelMessages(windows, tidy), cancellable, onDelta: text => {
            length += text.length;
            if (length > 16384)
                throw new Error('Desk model reply exceeded 16384 characters');
        }});
    } finally {
        clearTimer();
        cancellable.disconnect(cancelId);
    }
}

export class DeskAi {
    constructor(feature, extension, settings) {
        this._feature = feature;
        this._extension = extension;
        this._settings = settings;
        this._rename = null;
        this._tidy = null;
        this._snackbar = null;
    }

    enable() {
        const syncAvailability = () => {
            if (!this.available) {
                this.closeTidy();
                this._snackbar?.destroy();
            }
        };
        Main.sessionMode.connectObject('updated', syncAvailability, this);
        this._settings.connectObject(`changed::${READY}`, syncAvailability, this);
        Main.layoutManager.connectObject('monitors-changed', () => this.closeTidy(), this);
        global.display.connectObject('in-fullscreen-changed', () => {
            const tidy = this._tidy;
            if (tidy && Main.layoutManager.monitors[tidy.monitor]?.inFullscreen)
                this.closeTidy();
        }, this);
    }

    get available() {
        return isUserSession(Main.sessionMode) && !Main.sessionMode.isLocked && this._settings.get_boolean(READY);
    }

    canSuggest(workspace) {
        return this.available && deskWindows(workspace).length > 0;
    }

    canTidy() {
        return this.available && global.display.list_all_windows().filter(isNormalDeskWindow).length >= 4;
    }

    beginRename(workspace, entry) {
        if (!this.canSuggest(workspace))
            return null;
        const chip = new St.Button({label: 'Suggest', style_class: 'andromeda-desks-suggest'});
        const state = {workspace, entry, chip, names: [], filled: false, pending: null, statusSource: 0};
        this._rename = state;
        chip.connect('clicked', () => this.suggestName());
        return chip;
    }

    _clearSuggestionStatus(state) {
        if (state.statusSource)
            GLib.source_remove(state.statusSource);
        state.statusSource = 0;
        state.chip.label = 'Suggest';
    }

    _useSuggestion(state) {
        const text = state.entry.clutter_text;
        if (!text.has_key_focus())
            return;
        state.filled = true;
        text.text = state.names.shift();
        text.set_selection(0, -1);
    }

    async suggestName() {
        const state = this._rename;
        if (!state || !this.available || !Main.overview.visibleTarget)
            return;
        this._clearSuggestionStatus(state);
        if (state.pending) {
            const pending = state.pending;
            state.pending = null;
            pending.cancel();
            return;
        }
        if (state.names.length) {
            this._useSuggestion(state);
            return;
        }
        const windows = deskWindows(state.workspace).map(titleInfo);
        if (!windows.length)
            return;
        const operation = state.pending = new Gio.Cancellable();
        state.chip.label = 'Thinking…';
        let names;
        try {
            names = parseDeskNames(await request(this._settings, windows, false, operation));
        } catch {
            names = null;
        }
        if (this._rename !== state || state.pending !== operation)
            return;
        state.pending = null;
        if (names) {
            state.names = names;
            state.chip.label = 'Suggest';
            this._useSuggestion(state);
        } else {
            state.chip.label = 'No suggestion';
            state.statusSource = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 2000, () => {
                state.statusSource = 0;
                state.chip.label = 'Suggest';
                return GLib.SOURCE_REMOVE;
            });
        }
    }

    endRename() {
        const state = this._rename;
        if (!state)
            return false;
        this._rename = null;
        state.pending?.cancel();
        if (state.statusSource)
            GLib.source_remove(state.statusSource);
        state.chip.destroy();
        return state.filled;
    }

    _workspaces() {
        const manager = global.workspace_manager;
        return Array.from({length: manager.n_workspaces}, (_, index) => manager.get_workspace_by_index(index));
    }

    _pairs(windows, workspaces) {
        const tiling = this._extension._features.get('window-tiling');
        const pairs = tiling ? tiling.splitPairs(windows, workspaces) : [];
        for (const window of windows) {
            const match = window.get_tile_match();
            if (match && window.get_stable_sequence() < match.get_stable_sequence())
                pairs.push([window, match]);
        }
        return pairs;
    }

    _snapshot() {
        const workspaces = this._workspaces();
        const saved = this._feature._rawNames();
        const desks = workspaces.map((_, index) => ({name: this._feature.getName(index), custom: !isDefaultDeskName(saved[index])}));
        const all = global.display.list_all_windows().sort((a, b) => a.get_stable_sequence() - b.get_stable_sequence());
        const positions = new Map(all.map(window => [window,
            window.is_on_all_workspaces() ? -1 : workspaces.indexOf(window.get_workspace())]));
        const roots = all.filter(window => isNormalDeskWindow(window) && !window.get_transient_for() && positions.get(window) >= 0);
        const ids = new Map(roots.map((window, index) => [window, index + 1]));
        const pinned = new Set();
        const followers = new Map();
        const followerInfo = [];
        for (const window of all) {
            if (!window.get_transient_for())
                continue;
            const root = window.find_root_ancestor();
            if (!ids.has(root))
                continue;
            const dialog = [Meta.WindowType.DIALOG, Meta.WindowType.MODAL_DIALOG].includes(window.get_window_type());
            // Mutter moves transient children when their parent moves, including sticky ones.
            if (window.is_on_all_workspaces() || positions.get(window) !== positions.get(root) ||
                window.skip_taskbar && !dialog)
                pinned.add(root);
            followers.set(window, root);
            if (positions.get(window) >= 0 && !window.skip_taskbar)
                followerInfo.push({window, root, desk: positions.get(window), ...titleInfo(window)});
        }
        const pairs = this._pairs(all, workspaces).map(pair => pair.map(window => followers.get(window) ?? window));
        for (const [left, right] of pairs) {
            if (!ids.has(left) || !ids.has(right) || positions.get(left) !== positions.get(right)) {
                pinned.add(left);
                pinned.add(right);
            }
        }
        const windows = roots.map(window => ({window, id: ids.get(window), desk: positions.get(window),
            pinned: pinned.has(window), ...titleInfo(window)}));
        const links = pairs.filter(pair => pair.every(window => ids.has(window))).map(pair => pair.map(window => ids.get(window)));
        return {workspaces, desks, saved, windows, links, positions, followers, followerInfo, pairs};
    }

    openTidy() {
        const monitor = Main.layoutManager.currentMonitor;
        if (!this.canTidy() || this._tidy || !Main.overview.visibleTarget || !monitor || monitor.inFullscreen)
            return;
        const dialog = new ModalDialog.ModalDialog({styleClass: 'andromeda-dialog'});
        dialog.accessible_name = 'Tidy desks';
        dialog.dialogLayout._dialog.add_style_class_name('andromeda-tidy-desks');
        addDialogShadow(dialog.dialogLayout._dialog);
        dialog._lightbox._radialEffect = false;
        dialog._lightbox._fadeFactor = 0.38;
        dialog._lightbox.style = 'background-color: black;';
        const radial = dialog._lightbox.get_effect('radial');
        if (radial)
            radial.enabled = false;
        const heading = new Dialog.MessageDialogContent({title: 'Tidy desks'});
        heading.add_accessible_state(Atk.StateType.VERTICAL);
        dialog.contentLayout.add_child(heading);
        const body = box('andromeda-tidy-body');
        dialog.contentLayout.add_child(body);
        const active = global.workspace_manager.get_active_workspace();
        const focus = global.display.focus_window ?? global.display.get_tab_list(Meta.TabList.NORMAL, active)[0];
        const tidy = this._tidy = {dialog, body, monitor: monitor.index, focus, pending: null};
        dialog.connect('destroy', () => {
            const pending = tidy.pending;
            tidy.pending = null;
            pending?.cancel();
            this._tidy = null;
        });
        const scale = St.ThemeContext.get_for_stage(global.stage);
        const layout = dialog.buttonLayout;
        layout.layout_manager.homogeneous = false;
        layout.x_align = Clutter.ActorAlign.END;
        const space = () => { layout.layout_manager.spacing = 8 * scale.scale_factor; };
        scale.connectObject('notify::scale-factor', space, dialog);
        space();
        this._tidyButtons(tidy, 'Cancel');
        if (dialog.open())
            this._groupWindows(tidy);
        else
            dialog.destroy();
    }

    _tidyButtons(tidy, labelText, retry = false, apply = null) {
        const {dialog} = tidy;
        const buttons = [{label: labelText, key: Clutter.KEY_Escape, action: () => this.closeTidy()}];
        if (retry)
            buttons.push({label: 'Try again', action: () => this._groupWindows(tidy), default: !apply});
        if (apply)
            buttons.push({label: 'Tidy up', action: apply, default: true});
        dialog.setButtons(buttons);
        for (const button of dialog.buttonLayout.get_children())
            button.x_expand = button.y_expand = false;
        if (dialog.state !== ModalDialog.State.CLOSED)
            dialog.dialogLayout.initialKeyFocus.grab_key_focus();
    }

    _tidyMessage(tidy, message, waiting = false) {
        tidy.body.destroy_all_children();
        const status = box('andromeda-tidy-status', Clutter.Orientation.HORIZONTAL);
        tidy.body.add_child(status);
        if (waiting) {
            const spinner = new Animation.Spinner(18);
            spinner.y_align = Clutter.ActorAlign.CENTER;
            status.add_child(spinner);
            spinner.play();
        }
        status.add_child(label(message, 'message-dialog-description'));
    }

    async _groupWindows(tidy) {
        if (tidy !== this._tidy || tidy.dialog.state === ModalDialog.State.CLOSING || !this.available || tidy.pending)
            return;
        const snapshot = this._snapshot();
        if (!snapshot.windows.length) {
            this._tidyMessage(tidy, 'Your desks are already tidy');
            this._tidyButtons(tidy, 'Close');
            return;
        }
        this._tidyMessage(tidy, 'Grouping your windows…', true);
        this._tidyButtons(tidy, 'Cancel');
        const operation = tidy.pending = new Gio.Cancellable();
        let groups;
        try {
            groups = parseTidyGroups(await request(this._settings, snapshot.windows, true, operation));
        } catch {
            groups = null;
        }
        if (tidy.pending !== operation)
            return;
        tidy.pending = null;
        if (!groups) {
            this._tidyMessage(tidy, NO_GROUPS);
            this._tidyButtons(tidy, 'Cancel', true);
            return;
        }
        const plan = planTidyDesks(snapshot.desks, snapshot.windows, snapshot.links, groups);
        if (plan.changed) {
            this._showPreview(tidy, snapshot, plan);
            this._tidyButtons(tidy, 'Cancel', true, () => this._applyTidy(tidy, snapshot, plan));
        } else {
            this._tidyMessage(tidy, 'Your desks are already tidy');
            this._tidyButtons(tidy, 'Close');
        }
    }

    _showPreview(tidy, snapshot, plan) {
        tidy.body.destroy_all_children();
        const scroll = new St.ScrollView({style_class: 'andromeda-tidy-scroll', accessible_name: 'Desk preview',
            reactive: true, can_focus: true, overlay_scrollbars: true,
            hscrollbar_policy: St.PolicyType.NEVER, vscrollbar_policy: St.PolicyType.AUTOMATIC});
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const area = Main.layoutManager.getWorkAreaForMonitor(tidy.monitor);
        // Leave room for the title and buttons as text/UI scale increases.
        scroll.set_style(`max-height: ${Math.min(360, Math.floor(area.height * 0.56 / scale))}px;`);
        scroll.connect('key-press-event', scrollPreview);
        const list = box('andromeda-tidy-list');
        scroll.set_child(list);
        const windowsByDesk = plan.rows.map(({windows}) => windows.map(id => snapshot.windows[id - 1]));
        const destinations = new Map(plan.moves.map(({id, to}) => [snapshot.windows[id - 1].window, to]));
        for (const info of snapshot.followerInfo) {
            const desk = destinations.get(info.root) ?? info.desk;
            windowsByDesk[desk].push(info);
        }
        for (const [desk, {name}] of plan.rows.entries()) {
            const group = box('andromeda-tidy-group');
            group.add_child(label(name, 'andromeda-tidy-name'));
            for (const info of windowsByDesk[desk]) {
                const row = box('andromeda-tidy-window', Clutter.Orientation.HORIZONTAL);
                const icon = info.icon ? {gicon: info.icon} : {icon_name: 'application-x-executable-symbolic'};
                row.add_child(new St.Icon({...icon, style_class: 'andromeda-tidy-icon', y_align: Clutter.ActorAlign.CENTER}));
                const details = box('andromeda-tidy-window-details');
                details.x_expand = true;
                details.add_child(label(info.title || info.app || 'Untitled window', 'andromeda-tidy-title'));
                if (info.desk !== desk)
                    details.add_child(label(`from ${snapshot.desks[info.desk].name}`, 'andromeda-tidy-origin'));
                row.add_child(details);
                group.add_child(row);
            }
            list.add_child(group);
        }
        tidy.body.add_child(scroll);
    }

    _applyTidy(tidy, snapshot, plan) {
        if (tidy !== this._tidy || tidy.dialog.state === ModalDialog.State.CLOSING || !this.available)
            return;
        const live = this._snapshot();
        const stale = this._feature._removals.size || live.workspaces.length !== snapshot.workspaces.length ||
            live.workspaces.some((desk, index) => desk !== snapshot.workspaces[index] || live.saved[index] !== snapshot.saved[index]) ||
            live.windows.length !== snapshot.windows.length || live.windows.some(({window, desk, pinned}, index) => {
                const previous = snapshot.windows[index];
                return window !== previous.window || desk !== previous.desk || pinned !== previous.pinned;
            }) || live.followerInfo.length !== snapshot.followerInfo.length || live.followerInfo.some(({window, root, desk}, index) => {
                const previous = snapshot.followerInfo[index];
                return window !== previous.window || root !== previous.root || desk !== previous.desk;
            }) || JSON.stringify(live.links) !== JSON.stringify(snapshot.links);
        if (stale) {
            this._tidyMessage(tidy, 'Your open windows or desks changed');
            this._tidyButtons(tidy, 'Cancel', true);
            return;
        }
        const {workspaces} = live;
        const created = [];
        while (workspaces.length < plan.rows.length) {
            const desk = this._feature.addDesk();
            if (!desk) {
                for (const added of created.reverse())
                    this._feature._removeWorkspace(added);
                this._tidyMessage(tidy, 'The new desks could not be created');
                this._tidyButtons(tidy, 'Cancel', true);
                return;
            }
            created.push(desk);
            workspaces.push(desk);
        }
        const moves = plan.moves.map(({id, from, to}) => ({id: live.windows[id - 1].window,
            from: workspaces[from], to: workspaces[to]}));
        for (const {id, to} of moves)
            id.change_workspace(to);
        const names = [];
        plan.rows.forEach(({name, rename}, index) => {
            if (!rename)
                return;
            if (index < snapshot.workspaces.length)
                names.push({desk: workspaces[index], before: live.saved[index]});
            this._feature.renameDesk(index, name);
        });
        const focus = live.positions.get(tidy.focus) >= 0 ? tidy.focus.get_workspace() : null;
        if (focus)
            focus.activate(global.get_current_time());
        this.closeTidy();
        this._snackbar?.destroy();
        const notice = this._snackbar = new DesktopSnackbar('Desks tidied',
            () => this._undo({moves, names, created, pairs: live.pairs, focus: tidy.focus}),
            null, {timeout: 8000, dismissOutside: false, trackFullscreen: true});
        notice.connect('destroy', () => { this._snackbar = null; });
        const monitor = Main.layoutManager.monitors[tidy.monitor] ?? Main.layoutManager.primaryMonitor;
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        notice.open(Main.layoutManager.getWorkAreaForMonitor(monitor.index), scale);
        notice.get_accessible().emit('announcement', 'Desks tidied');
    }

    _undo(record) {
        if (!isUserSession(Main.sessionMode) || Main.sessionMode.isLocked)
            return;
        const live = this._snapshot();
        const positions = new Map([...live.positions].map(([window, index]) => [window, live.workspaces[index]]));
        const pairs = [...live.pairs, ...record.pairs.filter(([left, right]) => positions.has(left) &&
            positions.has(right) && positions.get(left) === positions.get(right))];
        const movable = new Set(live.windows.filter(window => !window.pinned).map(({window}) => window));
        const moves = record.moves.filter(({id}) => movable.has(id));
        const undo = planTidyUndo({...record, moves}, positions, new Set(live.workspaces), pairs, live.followers);
        const focus = global.display.focus_window ?? record.focus;
        for (const [window, desk] of undo.moves)
            window.change_workspace(desk);
        if (undo.names.length) {
            for (const {desk, before} of undo.names)
                live.saved[desk.index()] = before;
            this._feature._wmSettings.set_strv('workspace-names', live.saved);
        }
        if (positions.get(focus))
            focus.get_workspace().activate(global.get_current_time());
        for (const desk of undo.remove) {
            if (!desk.list_windows().some(window => !window.is_on_all_workspaces()))
                this._feature._removeWorkspace(desk);
        }
    }

    closeTidy(immediate = false) {
        const tidy = this._tidy;
        if (!tidy)
            return;
        const pending = tidy.pending;
        tidy.pending = null;
        pending?.cancel();
        if (immediate) {
            tidy.dialog.popModal();
            tidy.dialog.destroy();
        } else {
            tidy.dialog.close();
        }
    }

    disable() {
        Main.sessionMode.disconnectObject(this);
        Main.layoutManager.disconnectObject(this);
        this._settings.disconnectObject(this);
        global.display.disconnectObject(this);
        this.endRename();
        this.closeTidy(true);
        this._snackbar?.destroy();
    }
}
