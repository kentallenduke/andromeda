import Adw from 'gi://Adw?version=1';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';
import Pango from 'gi://Pango';

import {io} from './appColors.js';
import {dnf5Activatable, dnf5IsAtomic, dnf5SystemBus} from './dnf5.js';
import {OS_UPDATES_ENABLED, OS_UPDATES_INTERFACE, OS_UPDATES_PATH, OS_UPDATES_SWITCH_SUBTITLE,
    OS_UPDATES_REMINDER, REMINDER_SUBTITLE, REMINDER_CHOICES, reminderTitle, osNames, osUpdatesSwitchTitle} from './osUpdates.js';
import {RUNNING_BUILD_INTERFACE, RUNNING_BUILD_PATH} from './updateSession.js';
import {readBuildCommit, runUpdateWorker, selectedUpdateSource, UpdateState, updateReceiveGate} from './updateState.js';
import {CHANNEL_CHOICE, CHECK_FAILED, updateAboutRows} from './updateView.js';

export const DEVELOPER_MODE_KEY = 'extension-guard-developer-mode';
const CHANNEL_KEY = 'update-channel';
const BRANCH_KEY = 'update-branch';
const AUTO_CHECK_KEY = 'update-auto-check';
const CHANNEL_HINTS = [
    'Public releases. Anyone can install these.',
    'Any branch of the Dev repository',
];

export function actionButton(label, activate, primary = false, pill = primary) {
    const button = new Gtk.Button({label, valign: Gtk.Align.CENTER});
    if (primary)
        button.add_css_class('suggested-action');
    if (pill)
        button.add_css_class('pill');
    button.connect('clicked', activate);
    return button;
}

export function actionRow(title = '', subtitle = '') {
    return new Adw.ActionRow({title, subtitle, use_markup: false});
}

export function rowAction(row, button) {
    row.add_suffix(button);
    row.activatable_widget = button;
}

export function addIcon(row, icon, style) {
    const image = new Gtk.Image({icon_name: icon});
    if (style)
        image.add_css_class(style);
    row.add_prefix(image);
}

export function copyText(widget, text) {
    widget.get_clipboard().set(text);
}

export function logLabel(text = '') {
    return new Gtk.Label({label: text, selectable: true, wrap: true, wrap_mode: Pango.WrapMode.WORD_CHAR,
        xalign: 0, margin_start: 12, margin_end: 12, margin_top: 8, margin_bottom: 8,
        css_classes: ['monospace']});
}

export function createStep(title, subtitle = '') {
    const row = actionRow(title, subtitle);
    const stack = new Gtk.Stack({valign: Gtk.Align.CENTER});
    const spinner = new Gtk.Spinner();
    const count = new Gtk.Label({css_classes: ['dim-label', 'numeric']});
    for (const [status, icon, css] of [
        ['pending', 'radio-symbolic', 'dim-label'],
        ['complete', 'object-select-symbolic', 'success'],
        ['failed', 'dialog-error-symbolic', 'error'],
    ]) {
        const image = new Gtk.Image({icon_name: icon});
        image.add_css_class(css);
        stack.add_named(image, status);
    }
    stack.add_named(spinner, 'active');
    row.add_prefix(stack);
    row.add_suffix(count);
    return {row, sync(status, value = '') {
        stack.visible_child_name = status;
        spinner.spinning = status === 'active';
        count.label = value;
    }};
}

export function addLines(expander, lines, more = '') {
    for (const line of lines) {
        const row = actionRow(line);
        row.add_prefix(new Gtk.Label({label: '•'}));
        expander.add_row(row);
    }
    if (more) {
        const row = actionRow(more);
        row.add_css_class('dim-label');
        expander.add_row(row);
    }
}

export function checkedBranch(branch, stdout, successful) {
    return successful && branch.length > 0 && stdout === `${branch}\n`;
}

async function validateBranch(branch, cancellable) {
    const child = Gio.Subprocess.new(['git', 'check-ref-format', '--branch', branch],
        Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
    const [, stdout] = await io(child, 'communicate_utf8_async', 'communicate_utf8_finish', null, cancellable);
    return checkedBranch(branch, stdout, child.get_successful());
}

function sessionBus(cancellable) {
    return new Promise((resolve, reject) => Gio.bus_get(Gio.BusType.SESSION, cancellable, (_source, result) => {
        try {
            resolve(Gio.bus_get_finish(result));
        } catch (error) {
            reject(error);
        }
    }));
}

async function sessionCall(name, path, iface, method, args, cancellable) {
    const bus = await sessionBus(cancellable);
    return io(bus, 'call', 'call_finish', name, path, iface, method, args, null,
        Gio.DBusCallFlags.NO_AUTO_START, 5000, cancellable);
}

export function contentRow(child) {
    return new Adw.PreferencesRow({child, activatable: false, selectable: false, focusable: false});
}

const durationText = seconds => {
    const time = Math.round(seconds);
    return time < 60 ? `${time} s` : `${Math.floor(time / 60)}:${String(time % 60).padStart(2, '0')}`;
};

export class OsUpdatesPreferences {
    constructor(group, settings, cancel, onSupported) {
        Object.assign(this, {group, settings, cancel});
        this.serial = 0;
        this.buttons = [];
        this.row = actionRow();
        this.row.name = 'os-update-status';
        this.row.visible = false;
        this.spinner = new Gtk.Spinner({valign: Gtk.Align.CENTER, visible: false});
        this.row.add_suffix(this.spinner);
        const {short} = osNames(GLib.get_os_info('NAME'));
        this.toggle = new Adw.SwitchRow({name: OS_UPDATES_ENABLED,
            title: osUpdatesSwitchTitle(short), subtitle: OS_UPDATES_SWITCH_SUBTITLE});
        this.settings.bind(OS_UPDATES_ENABLED, this.toggle, 'active', Gio.SettingsBindFlags.DEFAULT);
        const choices = Object.keys(REMINDER_CHOICES);
        this.reminder = new Adw.ComboRow({name: OS_UPDATES_REMINDER, title: reminderTitle(short),
            subtitle: REMINDER_SUBTITLE, model: Gtk.StringList.new(Object.values(REMINDER_CHOICES))});
        settings.bind(OS_UPDATES_ENABLED, this.reminder, 'sensitive', Gio.SettingsBindFlags.GET);
        const sync = () => this.reminder.selected = choices.indexOf(settings.get_string(OS_UPDATES_REMINDER));
        sync();
        this.reminderSignal = settings.connect(`changed::${OS_UPDATES_REMINDER}`, sync);
        this.reminder.connect('notify::selected', () => settings.set_string(OS_UPDATES_REMINDER, choices[this.reminder.selected]));
        this.signal = settings.connect(`changed::${OS_UPDATES_ENABLED}`, () => this._load());
        this.ready = this._watch(onSupported).catch(() => {});
    }

    append() {
        if (this.supported && !this.toggle.get_parent()) {
            this.group.add(this.row);
            this.group.add(this.toggle);
            this.group.add(this.reminder);
        }
    }

    remove() {
        if (this.toggle.get_parent()) {
            this.group.remove(this.row);
            this.group.remove(this.toggle);
            this.group.remove(this.reminder);
        }
    }

    async _watch(onSupported) {
        if (dnf5IsAtomic() || !await dnf5Activatable(await dnf5SystemBus(this.cancel), this.cancel) ||
            this.cancel.is_cancelled())
            return;
        this.supported = true;
        this.append();
        onSupported();
        const bus = await sessionBus(this.cancel);
        if (this.cancel.is_cancelled())
            return;
        this.bus = bus;
        this.subscription = bus.signal_subscribe('org.gnome.Shell', OS_UPDATES_INTERFACE, 'Changed',
            OS_UPDATES_PATH, null, Gio.DBusSignalFlags.NONE, () => this._load());
        await this._load();
    }

    _call(method, args = null) {
        return io(this.bus, 'call', 'call_finish', 'org.gnome.Shell', OS_UPDATES_PATH, OS_UPDATES_INTERFACE,
            method, args, null, Gio.DBusCallFlags.NO_AUTO_START, 5000, this.cancel);
    }

    async _load() {
        const serial = ++this.serial;
        if (!this.settings.get_boolean(OS_UPDATES_ENABLED)) {
            this.row.visible = false;
            return;
        }
        if (!this.bus || this.cancel.is_cancelled())
            return;
        let state = null;
        try {
            const reply = await this._call('GetState');
            state = JSON.parse(reply.get_child_value(0).get_string()[0]);
        } catch {
            // The Shell only exports the row on eligible systems while enabled.
        }
        if (serial === this.serial && !this.cancel.is_cancelled())
            this._render(state);
    }

    _render(state) {
        this.row.visible = Boolean(state);
        if (!state)
            return;
        this.row.title = state.title;
        this.row.subtitle = state.subtitle;
        this.row.sensitive = state.sensitive;
        this.spinner.visible = this.spinner.spinning = state.busy;
        const actions = JSON.stringify(state.actions);
        if (this.actions === actions)
            return;
        this.actions = actions;
        this.row.activatable_widget = null;
        for (const button of this.buttons)
            this.row.remove(button);
        this.buttons = state.actions.map(({id, label, primary}) => {
            const button = actionButton(label, () => {
                this._call('Activate', new GLib.Variant('(s)', [id])).catch(() => {});
            }, primary);
            this.row.add_suffix(button);
            if (primary || !this.row.activatable_widget)
                this.row.activatable_widget = button;
            return button;
        });
    }

    destroy() {
        if (this.subscription)
            this.bus.signal_unsubscribe(this.subscription);
        this.settings.disconnect(this.signal);
        this.settings.disconnect(this.reminderSignal);
        Gio.Settings.unbind(this.reminder, 'sensitive');
        Gio.Settings.unbind(this.toggle, 'active');
        this.remove();
    }
}

export class UpdatesPreferences {
    constructor(path, settings, metadata) {
        Object.assign(this, {path, settings, metadata});
        this.group = new Adw.PreferencesGroup({visible: false});
        this.cancel = new Gio.Cancellable();
        this.rows = [];
        this.signals = [];
        this.suspended = false;
        this.devAccess = false;
        this.channelChoice = CHANNEL_CHOICE;
        this.access = runUpdateWorker('dev-access', {cancellable: this.cancel}).catch(() => false).then(allowed => {
            this.devAccess = allowed;
            if (this.group.visible)
                this._render();
            return allowed;
        });
        const opened = this._open().catch(error => {
            if (!this.cancel.is_cancelled()) {
                this.reason = 'installer';
                this._render();
                console.warn(`Andromeda updates: ${error.message}`);
            }
        });
        this.os = new OsUpdatesPreferences(this.group, settings, this.cancel, () => { this.group.title = 'Updates'; });
        this.ready = Promise.all([opened, this.access, this.os.ready]);
    }

    async _open() {
        const {enabled, reason} = await updateReceiveGate(this.path, this.cancel);
        if (this.cancel.is_cancelled())
            return;
        this.reason = reason;
        if (!enabled) {
            this._render();
            return;
        }

        this.buildCommit = readBuildCommit(this.path);
        const directory = Gio.File.new_for_path(this.path);
        this.metadataFile = directory.get_child('metadata.json');
        this.buildRefreshSerial = 0;
        this.versionName = this.installedVersion = String(this.metadata['version-name'] ?? this.metadata.version ?? '');
        this.runningCommit = this.buildCommit;
        const installedVersion = await this._readInstalledVersion();
        if (this.cancel.is_cancelled())
            return;
        this.installedVersion = installedVersion;
        try {
            const reply = await sessionCall('org.gnome.Shell', RUNNING_BUILD_PATH, RUNNING_BUILD_INTERFACE,
                'GetRunningBuild', null, this.cancel);
            const [commit, version] = reply.deep_unpack();
            this.runningCommit = commit || this.buildCommit;
            this.versionName = version || this.versionName;
        } catch {
            // Keep the in-memory version if Shell has no running-build reply.
        }
        if (this.cancel.is_cancelled())
            return;

        this.state = new UpdateState(snapshot => this._render(snapshot));
        const installedFiles = [directory.get_child('build-info.json'), this.metadataFile];
        this.buildMonitor = directory.monitor_directory(Gio.FileMonitorFlags.WATCH_MOVES, this.cancel);
        this.buildSignal = this.buildMonitor.connect('changed', (_monitor, file, other) => {
            if (!installedFiles.some(watched => file.equal(watched) || other?.equal(watched)))
                return;
            this.buildRefreshSerial++;
            if (this.buildRefreshId)
                GLib.source_remove(this.buildRefreshId);
            this.buildRefreshId = GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, 100, () => {
                this.buildRefreshId = 0;
                this._refreshBuild();
            });
        });
        if (!this.suspended)
            this._watchSource();
        // Catch either file changing before the monitor was connected.
        await this._refreshBuild();
        if (this.cancel.is_cancelled())
            return;
        try {
            await runUpdateWorker('reconcile', {cancellable: this.cancel});
        } catch (error) {
            this._error(error.message);
        }
    }

    _watchSource() {
        this.signals.push(this.settings.connect(`changed::${CHANNEL_KEY}`, () => this._check(true)),
            this.settings.connect(`changed::${BRANCH_KEY}`, () => {
                if (selectedUpdateSource(this.settings).channel === 'branch')
                    this._check(true);
            }));
    }

    async _refreshBuild() {
        if (this.cancel.is_cancelled())
            return;
        const serial = this.buildRefreshSerial;
        const commit = readBuildCommit(this.path);
        const version = await this._readInstalledVersion();
        if (this.cancel.is_cancelled() || serial !== this.buildRefreshSerial)
            return;
        this.buildCommit = commit ?? this.buildCommit;
        this.installedVersion = version;
        this._render();
    }

    async _readInstalledVersion() {
        try {
            const [, bytes] = await io(this.metadataFile, 'load_contents_async', 'load_contents_finish', this.cancel);
            const metadata = JSON.parse(new TextDecoder().decode(bytes));
            return String(metadata['version-name'] ?? metadata.version ?? this.installedVersion);
        } catch {
            // Keep the last known version if metadata is unavailable.
            return this.installedVersion;
        }
    }

    _render(state = this.state?.read()) {
        if (this.cancel.is_cancelled())
            return;
        this.snapshot = state;
        const rows = updateAboutRows(state, this.runningCommit, this.buildCommit, {
            ...selectedUpdateSource(this.settings), reason: this.reason, devAccess: this.devAccess,
            channelChoice: this.channelChoice,
            versionName: this.versionName, installedVersionName: this.installedVersion,
            logPath: this.state && GLib.build_filenamev([this.state.directory, 'update.log']),
            now: Date.now(), checking: Boolean(this.checking),
        });
        const warningIndex = rows.findIndex(row => row.kind === 'warning');
        if (warningIndex >= 0)
            rows.push(...rows.splice(warningIndex, 1));
        const signature = JSON.stringify(rows.map(row =>
            [row.id, row.icon, row.actions, row.options]));
        if (signature !== this.signature) {
            const expanded = this.rows.filter(({widget}) => widget.expanded).map(({id}) => id);
            this.os?.remove();
            this._clearRows();
            this.signature = signature;
            for (const row of rows) {
                const built = this._build(row);
                if (!this.rows.length)
                    built.widget.name = 'update-status';
                this.rows.push({...built, id: row.id});
                this.group.add(built.widget);
                if (expanded.includes(row.id))
                    built.widget.expanded = true;
            }
            this.os?.append();
        }
        for (let i = 0; i < rows.length; i++)
            this.rows[i].sync?.(rows[i]);
        this.group.title = !this.reason || this.os?.supported ? 'Updates' : '';
        this.group.visible = true;
    }

    _build(row) {
        switch (row.kind) {
        case 'choice': return this._channelRow(row);
        case 'entry': return this._branchRow(row);
        case 'switch': {
            const widget = new Adw.SwitchRow({title: row.title, subtitle: row.subtitle});
            this.settings.bind(AUTO_CHECK_KEY, widget, 'active', Gio.SettingsBindFlags.DEFAULT);
            return {widget, cleanup: () => Gio.Settings.unbind(widget, 'active')};
        }
        case 'progress': {
            const bar = new Gtk.ProgressBar({margin_top: 8, margin_bottom: 8, margin_start: 12, margin_end: 12});
            return {widget: contentRow(bar), sync: data => bar.fraction = data.value};
        }
        case 'steps': {
            const widget = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL});
            const steps = row.steps.map(step => createStep(step.title, step.subtitle));
            for (const step of steps)
                widget.append(step.row);
            const timer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 1, () => {
                this._render(this.snapshot);
                return GLib.SOURCE_CONTINUE;
            });
            return {widget: contentRow(widget), cleanup: () => GLib.source_remove(timer),
                sync: data => data.steps.forEach((step, i) =>
                    steps[i].sync(step.status, step.duration === null ? '' : durationText(step.duration)))};
        }
        case 'expander': {
            const widget = new Adw.ExpanderRow({title: row.title, use_markup: false});
            if (row.id === 'details') {
                const label = logLabel();
                widget.add_row(label);
                return {widget, sync: data => label.label = data.lines.join('\n')};
            }
            const children = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL});
            widget.add_row(children);
            let previous = '';
            return {widget, sync: data => {
                const signature = JSON.stringify([data.lines, data.more, data.monospace]);
                if (signature === previous)
                    return;
                previous = signature;
                while (children.get_first_child())
                    children.remove(children.get_first_child());
                addLines({add_row: item => children.append(item)}, data.lines, data.more);
                const label = logLabel(data.monospace);
                label.add_css_class('dim-label');
                children.append(label);
            }};
        }
        case 'log': {
            const label = logLabel();
            return {widget: contentRow(label), sync: data => label.label = data.lines.join('\n')};
        }
        default: return this._statusRow(row);
        }
    }

    _statusRow(row) {
        const widget = actionRow();
        const icon = ['Andromeda is up to date', 'Update installed'].includes(row.title) ? 'object-select-symbolic'
            : row.kind === 'warning' ? 'dialog-warning-symbolic' : row.icon;
        if (icon)
            addIcon(widget, icon, icon === 'dialog-warning-symbolic' ? 'warning'
                : icon === 'dialog-error-symbolic' ? 'error' : icon === 'folder-download-symbolic' ? 'accent' : 'success');
        const buttons = (row.actions ?? []).map(({id, label, primary, target}) => {
            const pill = ['Update', 'Switch', 'Install', 'Log Out'].includes(label);
            const button = actionButton(label, () => this._activate(id, widget, row.value, target), primary, pill);
            widget.add_suffix(button);
            if (primary || !widget.activatable_widget)
                widget.activatable_widget = button;
            let spinner = null;
            if (id === 'check') {
                spinner = new Gtk.Spinner({valign: Gtk.Align.CENTER, tooltip_text: 'Checking for updates'});
                widget.add_suffix(spinner);
            }
            return {id, button, spinner};
        });
        return {widget, sync: data => {
            widget.title = data.title;
            if (['running', 'installed', 'full-log'].includes(data.id)) {
                widget.use_markup = true;
                widget.subtitle = `<tt>${GLib.markup_escape_text(data.subtitle, -1)}</tt>`;
            } else {
                widget.subtitle = data.subtitle ?? '';
            }
            widget.subtitle_selectable = data.kind === 'copy';
            widget.focusable = true;
            for (const {id, button, spinner} of buttons) {
                button.sensitive = !(this.pending || this.checking) || id === 'copy' || id === 'copy-log';
                if (spinner) {
                    button.visible = !data.busy;
                    spinner.visible = spinner.spinning = Boolean(data.busy);
                }
            }
        }};
    }

    _channelRow(data) {
        const widget = new Adw.ComboRow({title: data.title,
            model: Gtk.StringList.new(data.options.map(({label}) => label))});
        const factory = new Gtk.SignalListItemFactory();
        factory.connect('setup', (_factory, item) => {
            const box = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing: 2});
            box.append(new Gtk.Label({xalign: 0}));
            box.append(new Gtk.Label({xalign: 0, wrap: true, css_classes: ['dim-label', 'caption']}));
            item.child = box;
        });
        factory.connect('bind', (_factory, item) => {
            item.child.get_first_child().label = item.item.string;
            item.child.get_last_child().label = CHANNEL_HINTS[item.position];
        });
        widget.list_factory = factory;

        let syncing = false;
        widget.connect('notify::selected', () => {
            const channel = data.options[widget.selected]?.id;
            if (syncing || !channel)
                return;
            this.settings.set_string(CHANNEL_KEY, channel);
        });
        return {widget, sync: row => {
            syncing = true;
            const index = data.options.findIndex(({id}) => id === row.value);
            widget.selected = index < 0 ? Gtk.INVALID_LIST_POSITION : index;
            widget.sensitive = row.sensitive && this.settings.is_writable(CHANNEL_KEY);
            syncing = false;
        }};
    }

    _branchRow(data) {
        const widget = new Adw.EntryRow({title: data.title, text: data.value});
        widget.connect('changed', () => widget.remove_css_class('error'));
        const apply = async () => {
            const branch = widget.text;
            try {
                const valid = await validateBranch(branch, this.cancel);
                if (this.cancel.is_cancelled() || this.suspended || !widget.get_parent() ||
                    !widget.sensitive || widget.text !== branch)
                    return;
                if (!valid) {
                    widget.add_css_class('error');
                    this._error('Enter a valid Git branch name.');
                    return;
                }
                if (this.devAccess && branch !== (this.settings.get_string(BRANCH_KEY) || 'master'))
                    this.settings.set_string(BRANCH_KEY, branch);
            } catch (error) {
                this._error(error.message);
            }
        };
        widget.add_suffix(actionButton('Apply', apply));
        widget.connect('entry-activated', apply);
        let previous = data.value;
        return {widget, sync: row => {
            if (widget.text === previous && previous !== row.value)
                widget.text = row.value;
            previous = row.value;
            widget.sensitive = row.sensitive && !this.pending && !this.checking && this.settings.is_writable(BRANCH_KEY) &&
                this.settings.is_writable(CHANNEL_KEY);
        }};
    }

    _error(message) {
        if (!this.cancel.is_cancelled())
            this.group.get_root()?.add_toast(new Adw.Toast({title: message, use_markup: false}));
    }

    async _check(selectionChanged = false) {
        // A settings change must reach the worker even if About closes while it waits for check.lock.
        if (selectionChanged)
            Gio.Settings.sync();
        const checking = runUpdateWorker('check', {cancellable: selectionChanged ? null : this.cancel});
        this.checking = checking;
        this._render();
        try {
            if (!await checking && this.checking === checking && !this.cancel.is_cancelled()) {
                const state = this.state.read();
                if ((state.checkError ?? state.error) !== 'github-auth')
                    this._error(CHECK_FAILED);
            }
        } catch (error) {
            if (this.checking === checking)
                this._error(error.message);
        } finally {
            if (this.checking === checking) {
                this.checking = null;
                this._render();
            }
        }
    }

    async _activate(id, widget, value, target) {
        if (id === 'copy') {
            copyText(widget, value);
            return;
        }
        if (this.pending || this.checking || this.cancel.is_cancelled())
            return;
        if (id === 'check')
            return this._check();
        this.pending = id;
        this._render();
        try {
            if (id === 'copy-log') {
                const file = Gio.File.new_for_path(value);
                const [, bytes] = await io(file, 'load_contents_async', 'load_contents_finish', this.cancel);
                if (!this.cancel.is_cancelled())
                    copyText(widget, new TextDecoder().decode(bytes));
            } else if (id === 'logout') {
                await sessionCall('org.gnome.SessionManager', '/org/gnome/SessionManager', 'org.gnome.SessionManager',
                    'Logout', new GLib.Variant('(u)', [0]), this.cancel);
            } else {
                if (!await runUpdateWorker(id, {cancellable: this.cancel, target}))
                    this._error('Could not run the update action.');
            }
        } catch (error) {
            this._error(error.message);
        } finally {
            this.pending = null;
            this._render();
        }
    }

    _clearRows() {
        for (const {widget, cleanup} of this.rows) {
            cleanup?.();
            this.group.remove(widget);
        }
        this.rows = [];
    }

    suspend() {
        this.suspended = true;
        for (const signal of this.signals)
            this.settings.disconnect(signal);
        this.signals = [];
        this.group.sensitive = false;
    }

    resume() {
        if (!this.suspended || this.cancel.is_cancelled())
            return;
        this.suspended = false;
        this.group.sensitive = true;
        if (this.state) {
            this._watchSource();
            this._render();
        }
    }

    destroy() {
        this.cancel.cancel();
        this.suspend();
        if (this.buildRefreshId)
            GLib.source_remove(this.buildRefreshId);
        this.buildRefreshId = 0;
        if (this.buildMonitor) {
            this.buildMonitor.disconnect(this.buildSignal);
            this.buildMonitor.cancel();
            this.buildMonitor = null;
        }
        this.state?.destroy();
        this.state = null;
        this.os?.destroy();
        this.os = null;
        this._clearRows();
    }
}
