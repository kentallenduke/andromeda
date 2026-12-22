import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {clipboardHistoryEnabled, copyClipboardEntry, getClipboardEntries, isClipboardSecret,
    unwatchClipboardEntries, watchClipboardEntries} from './clipboard.js';
import {deskName} from '../lib/desksSettings.js';
import {desktopStore, io} from '../lib/desktopStore.js';
import {appCommandLine, commandQuery, shellArgv, terminalPrefix} from '../lib/drawerCommands.js';
import {clipboardMatches, deskMatches, downloadMatches, downloadSubtitle, noteMatches, relativeTime,
    scopeQuery, shortcutMatches} from '../lib/drawerScopes.js';
import {ANDROMEDA, SHORTCUT_GROUPS} from '../lib/shortcutCatalog.js';
import {widgetDefinition} from '../lib/widgetDefinitions.js';
import {editNote} from '../lib/widgets/noteViews.js';
import {isSearchWindow} from '../lib/windowSearch.js';

const PERSONAL = 'drawer-search-personal';

// changed queues a results render. The drawer's usual button wiring closes it before activate runs.
class PersonalScope {
    constructor({settings, changed}) {
        this._settings = settings;
        this._changed = changed;
    }

    enable() {
        this._hasSwitch = this._settings.settings_schema.has_key(PERSONAL);
        if (this._hasSwitch)
            this._settings.connectObject(`changed::${PERSONAL}`, this._changed, this);
    }

    disable() {
        this._settings.disconnectObject(this);
    }

    _personalQuery(query) {
        if (Main.sessionMode.isLocked || Main.screenShield?.locked || this._hasSwitch && !this._settings.get_boolean(PERSONAL))
            return '';
        return scopeQuery(query, 3);
    }
}

export class ClipboardScope extends PersonalScope {
    enable() {
        super.enable();
        this._texts = new Map();
        this._keys = new Map();
        this._watch = watchClipboardEntries(() => {
            this._texts.clear();
            this._keys.clear();
            this._changed();
        });
    }

    disable() {
        unwatchClipboardEntries(this._watch);
        this._texts.clear();
        this._keys.clear();
        super.disable();
    }

    _key(hash) {
        // A text entry's hash contains the entire copy, which can be megabytes long.
        if (!this._keys.has(hash))
            this._keys.set(hash, GLib.compute_checksum_for_string(GLib.ChecksumType.SHA256, hash, -1));
        return `clipboard:${this._keys.get(hash)}`;
    }

    match(query) {
        const text = this._personalQuery(query);
        if (!text || !clipboardHistoryEnabled())
            return [];
        const now = Date.now();
        const matches = clipboardMatches(getClipboardEntries(), text, isClipboardSecret, this._texts);
        return matches.map(({entry, title, icon}) => ({
            key: this._key(entry.hash), title, icon,
            subtitle: `Copied ${relativeTime(entry.copiedAt ?? entry.pinnedAt, now)}`,
            activate: () => copyClipboardEntry(entry),
        }));
    }
}

export class NotesScope extends PersonalScope {
    async enable() {
        super.enable();
        this._settings.connectObject('changed::desktop-widgets-enabled', this._changed, this);
        // The first user of the shared store also supplies the desktop's layout lookups.
        this._store = desktopStore(undefined, {
            lookupApp: id => Shell.AppSystem.get_default().lookup_app(id), lookupWidget: widgetDefinition,
        });
        const unwatch = this._unwatch = this._store.watchNotes(this._changed);
        try {
            await this._store.load();
        } catch (error) {
            console.warn(`Andromeda drawer notes: ${error.message}`);
            return;
        }
        if (this._unwatch === unwatch)
            this._changed();
    }

    disable() {
        // enable() may have failed before the store existed; teardown must still reach the drawer's other parts.
        if (this._unwatch)
            this._unwatch();
        this._unwatch = this._store = null;
        super.disable();
    }

    match(query) {
        const text = this._personalQuery(query);
        if (!text || !this._settings.get_boolean('desktop-widgets-enabled'))
            return [];
        const now = Date.now();
        return noteMatches(this._store.notes.notes, text).map(({id, title, updated}) => ({
            key: `notes:${id}`, title, icon: 'andromeda-quick-note-symbolic',
            subtitle: `Edited ${relativeTime(updated, now)}`,
            activate: () => editNote(this._store, id),
        }));
    }
}

export class ShortcutsScope {
    constructor({settings, changed, openSetting}) {
        this._settings = settings;
        this._changed = changed;
        this._openSetting = openSetting;
    }

    enable() {
        const source = Gio.SettingsSchemaSource.get_default();
        this._schemas = new Map([[ANDROMEDA, this._settings]]);
        this._bindings = [];
        this._settings.connectObject('changed::drawer-search-shortcuts', this._changed, this);
        for (const {rows} of SHORTCUT_GROUPS) {
            for (const row of rows) {
                if (!this._schemas.has(row.schema)) {
                    const schema = source.lookup(row.schema, true);
                    this._schemas.set(row.schema, schema ? new Gio.Settings({settings_schema: schema}) : null);
                }
                const settings = this._schemas.get(row.schema);
                if (!settings?.settings_schema.has_key(row.key))
                    continue;
                settings.connectObject(`changed::${row.key}`, this._changed, this);
                this._bindings.push(row);
            }
        }
    }

    disable() {
        for (const settings of this._schemas.values())
            settings?.disconnectObject(this);
        this._schemas.clear();
        this._bindings = [];
    }

    match(query) {
        if (!this._settings.get_boolean('drawer-search-shortcuts'))
            return [];
        const read = ({schema, key}) => this._schemas.get(schema).get_value(key).deep_unpack();
        return shortcutMatches(this._bindings, scopeQuery(query, 2), read).map(({row, keys}) => ({
            key: `shortcuts:${row.schema}:${row.key}`, title: row.title, subtitle: '',
            icon: 'andromeda-keyboard-symbolic', trailing: {kind: 'keycaps', keys},
            activate: () => this._openSetting({page: 'keyboard', id: 'keyboard-shortcuts'}),
        }));
    }
}

export class DownloadsScope extends PersonalScope {
    enable() {
        super.enable();
        this._actions = new Gio.Cancellable();
        this._pending = this._result = null;
        this._settings.connectObject('changed::tote-recent', () => {
            this.cancel();
            this._changed();
        }, this);
    }

    disable() {
        this.cancel();
        this._actions.cancel();
        super.disable();
    }

    // Also clear the last completed lookup when the drawer ends a search.
    cancel() {
        this._pending?.cancel();
        this._pending = this._result = null;
    }

    match(query) {
        const text = this._personalQuery(query);
        if (text && this._result?.query === query)
            return this._result.rows;
        this.cancel();
        if (!text)
            return [];
        const files = downloadMatches(this._settings.get_strv('tote-recent'), text, Date.now());
        if (files.length) {
            // Repeated renders of this exact query share the pending check.
            this._result = {query, rows: []};
            this._pending = new Gio.Cancellable();
            this._checkFiles(files, this._pending).catch(error =>
                console.warn(`Andromeda drawer downloads: ${error.message}`));
        }
        return [];
    }

    async _checkFiles(files, cancellable) {
        const rows = [];
        // Check newest first, continuing past stale Stash entries until three files survive.
        for (const item of files) {
            const file = Gio.File.new_for_uri(item.uri);
            const info = await io(file, 'query_info_async', 'query_info_finish', 'standard::icon,standard::size',
                Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, cancellable).catch(() => null);
            if (cancellable.is_cancelled())
                return;
            if (!info)
                continue;
            rows.push({
                key: `downloads:${item.uri}`, title: item.title, icon: info.get_icon(),
                subtitle: downloadSubtitle(item, info.get_size(), Date.now()),
                trailing: {kind: 'button', icon: 'folder-open-symbolic', accessibleName: 'Show in folder',
                    activate: () => this._show(item.uri)},
                activate: () => this._open(item.uri),
            });
            if (rows.length === 3)
                break;
        }
        this._pending = null;
        this._result.rows = rows;
        if (rows.length)
            this._changed();
    }

    _open(uri) {
        try {
            Gio.AppInfo.launch_default_for_uri(uri, global.create_app_launch_context(0, -1));
        } catch (error) {
            console.warn(`Andromeda drawer downloads: ${error.message}`);
        }
    }

    async _show(uri) {
        const cancellable = this._actions;
        try {
            await io(Gio.DBus.session, 'call', 'call_finish', 'org.freedesktop.FileManager1',
                '/org/freedesktop/FileManager1', 'org.freedesktop.FileManager1', 'ShowItems',
                new GLib.Variant('(ass)', [[uri], '']), null, Gio.DBusCallFlags.NONE, -1, cancellable);
        } catch {
            const parent = Gio.File.new_for_uri(uri).get_parent();
            if (parent && !cancellable.is_cancelled())
                this._open(parent.get_uri());
        }
    }
}

export class CommandScope {
    constructor({settings, changed}) {
        this._settings = settings;
        this._changed = changed;
    }

    enable() {
        this._lockdown = new Gio.Settings({schema_id: 'org.gnome.desktop.lockdown'});
        this._terminal = new Gio.Settings({schema_id: 'org.gnome.desktop.default-applications.terminal'});
        this._settings.connectObject('changed::drawer-commands', this._changed, this);
        this._lockdown.connectObject('changed::disable-command-line', this._changed, this);
    }

    disable() {
        this._settings.disconnectObject(this);
        this._lockdown.disconnectObject(this);
    }

    match(query) {
        if (!Main.sessionMode.hasRunDialog || !this._settings.get_boolean('drawer-commands') ||
            this._lockdown.get_boolean('disable-command-line'))
            return [];
        const match = commandQuery(query);
        const terminal = match && terminalPrefix(this._terminal.get_string('exec'), this._terminal.get_string('exec-arg'));
        if (!terminal)
            return [];
        return [{key: 'command', title: `Run ${match.command}`, subtitle: 'Opens in a terminal',
            icon: 'utilities-terminal-symbolic', activate: () => this._run(terminal, match.command)}];
    }

    _run(terminal, command) {
        const argv = [...terminal, ...shellArgv(command, GLib.getenv('SHELL') || '/bin/sh')];
        const app = Gio.AppInfo.create_from_commandline(appCommandLine(argv), null,
            Gio.AppInfoCreateFlags.SUPPORTS_STARTUP_NOTIFICATION);
        app.launch([], global.create_app_launch_context(global.get_current_time(), -1));
    }
}

export class DesksScope {
    constructor({settings, changed}) {
        this._settings = settings;
        this._changed = changed;
    }

    enable() {
        this._wm = new Gio.Settings({schema_id: 'org.gnome.desktop.wm.preferences'});
        this._settings.connectObject('changed::drawer-search-desks', this._changed, this);
        this._wm.connectObject('changed::workspace-names', this._changed, this);
        global.workspace_manager.connectObject('notify::n-workspaces', this._changed,
            'workspaces-reordered', this._changed, 'active-workspace-changed', this._changed, this);
    }

    disable() {
        global.workspace_manager.disconnectObject(this);
        this._settings.disconnectObject(this);
        this._wm.disconnectObject(this);
        this._wm = null;
    }

    match(query) {
        const text = scopeQuery(query, 2);
        if (!text || !this._settings.get_boolean('drawer-search-desks'))
            return [];
        const manager = global.workspace_manager;
        const tracker = Shell.WindowTracker.get_default();
        const desks = Array.from({length: manager.n_workspaces}, (_, index) =>
            ({index, name: deskName(this._wm, index), apps: [], windowCount: 0}));
        for (const window of global.display.get_tab_list(Meta.TabList.NORMAL_ALL_MRU, null)) {
            const workspace = window.get_workspace();
            if (!workspace || !isSearchWindow(window, Meta.WindowType.NORMAL))
                continue;
            const name = tracker.get_window_app(window)?.get_name();
            for (const desk of window.is_on_all_workspaces() ? desks : [desks[workspace.index()]]) {
                desk.windowCount++;
                if (name)
                    desk.apps.push(name);
            }
        }
        const current = manager.get_active_workspace_index();
        return deskMatches(desks, text).map(({index, title, subtitle}) => {
            const row = {
                key: `desks:${index}`, title, subtitle, icon: 'andromeda-desks-symbolic',
                activate: () => {
                    if (index < manager.n_workspaces && index !== manager.get_active_workspace_index())
                        manager.get_workspace_by_index(index).activate(global.get_current_time());
                },
            };
            if (index === current)
                row.trailing = {kind: 'check', icon: 'object-select-symbolic', accessibleName: `${title}, current desk`};
            return row;
        });
    }
}
