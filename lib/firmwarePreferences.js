import Adw from 'gi://Adw?version=1';
import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';
import Pango from 'gi://Pango';

import {io} from './appColors.js';
import {FIRMWARE_TEXT as text, firstFirmwareUpgrade, firmwareAboutSubtitle, firmwareCatalogNeedsRefresh,
    firmwareCheckedText, firmwareCheckTime, firmwareConfirmText, firmwareDeviceIcon, firmwareDeviceProblemReason, firmwareDeviceProblemText,
    firmwareDeviceSubtitle, firmwareDeviceSupported, firmwareDeviceUpdateInProgress, firmwareDownloadRemoteEnabled, firmwareExactFlags, firmwareFailureDetails,
    firmwareFailureText, firmwareInstalledText, firmwareOfflineText, firmwareProgress, firmwareProgressText, firmwareReconnectRequest, firmwareReconnectText,
    firmwareReleaseNotes, firmwareReleaseTitle, firmwareSystemBatteryText, firmwareSystemPowerTooLow,
    firmwareUpdatingTitle, isCriticalFirmwareUpdate, sortFirmwareUpdates} from './firmwareUpdates.js';
import {actionButton, actionRow, addIcon, copyText, rowAction} from './updatePreferences.js';

const ICON = 'application-x-firmware-symbolic';
const LAST_CHECK = 'firmware-last-check';

let pageStyle;
function ensureStyle(display) {
    if (pageStyle)
        return;
    pageStyle = new Gtk.CssProvider();
    pageStyle.load_from_string(`
        .andromeda-firmware-dialog-icon {
            min-width: 64px; min-height: 64px; border-radius: 50%;
            background: var(--accent-bg-color); color: var(--accent-fg-color);
        }
        .andromeda-firmware-dialog-icon.success {
            background: var(--success-bg-color); color: var(--success-fg-color);
        }
        .andromeda-firmware-dialog-icon.error {
            background: var(--error-bg-color); color: var(--error-fg-color);
        }
        .andromeda-firmware-update list.nested { background: none; }
    `);
    Gtk.StyleContext.add_provider_for_display(display, pageStyle, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION);
}

function deviceData(device) {
    return {DeviceId: device.get_id(), Name: device.get_name(), Vendor: device.get_vendor(),
        Version: device.get_version(), Flags: firmwareExactFlags(flag => device.has_flag(flag)), Problems: device.get_problems(),
        Icon: device.get_icons(), BatteryThreshold: device.get_battery_threshold(), Status: device.get_status(),
        Percentage: device.get_percentage(), Guids: device.get_guids()};
}

function releaseData(release) {
    return {Version: release.get_version(), Urgency: release.get_urgency(),
        Description: release.get_description() || ''};
}

function label(props, style) {
    const widget = new Gtk.Label({wrap: true, wrap_mode: Pango.WrapMode.WORD_CHAR, ...props});
    if (style)
        widget.add_css_class(style);
    return widget;
}

function column(spacing, margin = 0) {
    return new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing,
        margin_top: margin, margin_bottom: margin, margin_start: margin, margin_end: margin});
}

function notice(icon, style) {
    const box = new Gtk.Box({spacing: 12, margin_top: 12, margin_bottom: 12,
        margin_start: 12, margin_end: 12});
    const image = new Gtk.Image({icon_name: icon});
    image.add_css_class(style);
    box.append(image);
    const message = label({xalign: 0, hexpand: true});
    box.append(message);
    const card = new Adw.Bin({child: box});
    card.add_css_class('card');
    return {card, message};
}

export class FirmwarePreferences {
    constructor(settings, tag) {
        this._settings = settings;
        this._tag = tag;
        this._network = Gio.NetworkMonitor.get_default();
        this._lifetime = new Gio.Cancellable();
        this._signals = [];
        this._client = null;
        this._fwupd = null;
        this._state = 'checking';
        this._devices = [];
        this._updates = [];
        this._current = [];
        this._systemPowerLow = false;
        this._listTime = settings.get_int64(LAST_CHECK);
        this._clock = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        this._check = null;
        this._checkMode = null;
        this._reloadPending = false;
        this._debounce = 0;
        this._opening = null;
        this._page = null;
        this._dialog = null;
        this._install = null;
        this._legacyApplication = null;
        this._retry = null;
        this._pulse = 0;
        this._progressIdle = 0;

        this.group = new Adw.PreferencesGroup({visible: false});
        this.ready = this._connect();
    }

    _call(method, ...args) {
        return io(this._client, `${method}_async`, `${method}_finish`, ...args);
    }

    async _getDevices(operation) {
        const deadline = new Gio.Cancellable();
        const cancel = operation.connect(() => deadline.cancel());
        let timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 10000, () => {
            timer = 0;
            deadline.cancel();
            return GLib.SOURCE_REMOVE;
        });
        try {
            return (await this._call('get_devices', deadline)).map(source => ({source, device: deviceData(source)}));
        } catch (error) {
            if (this._errorMatches(error, this._fwupd.Error.NOTHING_TO_DO))
                return [];
            throw error;
        } finally {
            if (timer)
                GLib.Source.remove(timer);
            if (cancel)
                operation.disconnect(cancel);
        }
    }

    async _connect() {
        try {
            const {default: fwupd} = await import('gi://Fwupd?version=2.0');
            if (this._lifetime.is_cancelled())
                return false;
            this._fwupd = fwupd;
            this._client = new fwupd.Client();
            await this._call('connect', this._lifetime);
            const flags = fwupd.FeatureFlags;
            await this._call('set_feature_flags',
                flags.REQUESTS | flags.REQUESTS_NON_GENERIC | flags.SHOW_PROBLEMS, this._lifetime);
            const devices = await this._getDevices(this._lifetime);
            if (this._lifetime.is_cancelled())
                return false;
            this._createAboutRow();
            this._watch();
            void this._load('list', devices);
            return true;
        } catch (error) {
            if (!this._lifetime.is_cancelled())
                console.debug(`Firmware updates unavailable: ${error.message}`);
            this._client = null;
            return false;
        }
    }

    _createAboutRow() {
        this._row = actionRow(text.title, text.checking);
        this._row.name = 'firmware-updates';
        this._row.activatable = true;
        addIcon(this._row, ICON);
        this._badge = this._tag('');
        this._badge.visible = false;
        this._row.add_suffix(this._badge);
        this._row.add_suffix(new Gtk.Image({icon_name: 'go-next-symbolic'}));
        this._listen(this._row, 'activated', () => this.open());
        this.group.add(this._row);
        this.group.visible = true;
    }

    _listen(object, signal, callback) {
        this._signals.push([object, object.connect(signal, callback)]);
    }

    _watch() {
        for (const signal of ['changed', 'device-added', 'device-removed', 'device-changed'])
            this._listen(this._client, signal, () => this._scheduleReload());
        this._listen(this._client, 'device-request', (_client, request) => this._deviceRequest(request));
        this._listen(this._client, 'notify::status', () => this._statusChanged());
        this._listen(this._client, 'notify::percentage', () => {
            if (this._install) {
                this._install.initialPercentage = 0;
                this._queueProgress();
            }
        });
        this._listen(this._network, 'network-changed', () => this._syncPage());
        this._listen(this._clock, 'changed::clock-format', () => this._syncPage());
    }

    _scheduleReload() {
        if (this._install)
            return;
        this._clearDebounce();
        this._debounce = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 500, () => {
            this._debounce = 0;
            if (this._check)
                this._reloadPending = true;
            else
                void this._load('list');
            return GLib.SOURCE_REMOVE;
        });
    }

    _clearDebounce() {
        if (this._debounce)
            GLib.Source.remove(this._debounce);
        this._debounce = 0;
    }

    _cancelCheck() {
        this._check?.cancel();
        this._check = null;
        this._checkMode = null;
        this._reloadPending = false;
        this._clearDebounce();
    }

    _errorMatches(error, code) {
        return error instanceof GLib.Error && error.matches(this._fwupd.error_quark(), code);
    }

    async _getUpgrade(entry, operation) {
        let releases;
        try {
            releases = await this._call('get_upgrades', entry.device.DeviceId, operation);
        } catch (error) {
            const codes = this._fwupd.Error;
            if (this._errorMatches(error, codes.NOTHING_TO_DO) || this._errorMatches(error, codes.NOT_SUPPORTED))
                return null;
            throw error;
        }
        const sourceRelease = firstFirmwareUpgrade(releases);
        return sourceRelease ? {...entry, sourceRelease, release: releaseData(sourceRelease)} : null;
    }

    async _list(devices, operation) {
        if (operation.is_cancelled())
            return false;
        const supported = devices.filter(({device}) => firmwareDeviceSupported(device));
        if (this._observeInstall(supported))
            return false;
        const updates = [];
        const current = [];
        let failed = false;
        for (const entry of supported) {
            if (operation.is_cancelled())
                return false;
            try {
                const update = await this._getUpgrade(entry, operation);
                if (update)
                    updates.push(update);
                else
                    current.push(entry);
            } catch (error) {
                if (operation.is_cancelled())
                    return false;
                failed = true;
                console.debug(`Firmware upgrades unavailable: ${error.message}`);
            }
        }
        if (operation.is_cancelled())
            return false;
        this._devices = supported;
        this._systemPowerLow = firmwareSystemPowerTooLow(devices.map(({device}) => device));
        this._updates = sortFirmwareUpdates(updates);
        this._current = current.sort((a, b) => a.device.Name.localeCompare(b.device.Name));
        this._renderDevices();
        return !failed;
    }

    async _refreshCatalog(mode, operation) {
        const result = {refreshed: false, failed: false};
        if (!this._network.network_available || (mode === 'open' && this._network.network_metered))
            return result;
        let remotes;
        try {
            remotes = await this._call('get_remotes', operation);
        } catch (error) {
            if (!operation.is_cancelled())
                console.debug(`Firmware remotes unavailable: ${error.message}`);
            result.failed = true;
            return result;
        }
        const now = GLib.DateTime.new_now_utc().to_unix();
        for (const remote of remotes) {
            if (operation.is_cancelled() || !this._network.network_available)
                break;
            const data = {Type: remote.get_kind(), Flags: remote.get_flags()};
            if (!firmwareDownloadRemoteEnabled(data))
                continue;
            // fwupd uses UINT64_MAX for catalogs it has never downloaded.
            data.ModificationTime = remote.get_mtime();
            const refresh = mode === 'manual' ||
                firmwareCatalogNeedsRefresh([data], now, {online: true, metered: this._network.network_metered});
            if (!refresh)
                continue;
            try {
                await this._call('refresh_remote', remote, this._fwupd.ClientDownloadFlags.NONE, operation);
                result.refreshed = true;
            } catch (error) {
                if (!operation.is_cancelled())
                    console.debug(`Firmware catalog refresh failed: ${error.message}`);
                result.failed = true;
            }
        }
        return result;
    }

    async _load(mode, initialDevices = null) {
        if (this._install)
            return;
        this._cancelCheck();
        const operation = new Gio.Cancellable();
        this._check = operation;
        this._checkMode = mode;
        this._state = 'checking';
        this._syncAbout();
        this._syncPage();
        let finished = false;
        try {
            // Opening shows the existing catalog first. Check Now refreshes even over a metered connection.
            let catalog = mode === 'manual' ? await this._refreshCatalog(mode, operation) : null;
            if (operation.is_cancelled())
                return;
            finished = await this._list(initialDevices ?? await this._getDevices(operation), operation);
            if (mode === 'open' && !operation.is_cancelled()) {
                catalog = await this._refreshCatalog(mode, operation);
                if (catalog.refreshed && !operation.is_cancelled())
                    finished = await this._list(await this._getDevices(operation), operation);
            }
            finished = finished && !catalog?.failed;
            if (finished && mode !== 'list' && this._network.network_available && !operation.is_cancelled()) {
                this._listTime = GLib.DateTime.new_now_local().to_unix();
                this._settings.set_int64(LAST_CHECK, this._listTime);
            }
        } catch (error) {
            finished = false;
            if (!operation.is_cancelled())
                console.debug(`Couldn't check for firmware updates: ${error.message}`);
        } finally {
            if (this._check === operation) {
                this._check = null;
                this._checkMode = null;
                this._state = finished ? 'ready' : 'failed';
                this._syncAbout();
                this._syncPage();
                if (this._reloadPending)
                    void this._load('list');
            }
        }
    }

    _syncAbout() {
        this._row.subtitle = firmwareAboutSubtitle(this._devices.length, this._updates, this._state);
        this._badge.label = String(this._updates.length);
        this._badge.visible = this._updates.length > 0;
    }

    async open() {
        if (this._page)
            return;
        const opening = Symbol();
        this._opening = opening;
        if (!await this.ready || this._lifetime.is_cancelled() || this._opening !== opening)
            return;
        this._opening = null;
        const navigation = this.group.get_ancestor(Adw.NavigationView.$gtype);
        this._page = this._createPage();
        const {page} = this._page;
        this._page.navigation = navigation;
        this._page.popped = navigation.connect('popped', (_view, popped) => {
            if (popped === page)
                this._closePage();
        });
        this._renderDevices();
        this._syncPage();
        navigation.push(page);
        if (!this._observeInstall())
            void this._load('open');
    }

    closePage() {
        this._opening = null;
        if (this._page && !this._install)
            this._page.navigation.pop();
    }

    _closePage() {
        const {navigation, popped} = this._page;
        navigation.disconnect(popped);
        this._page = null;
        this._dialog?.dialog.force_close();
        if (this._checkMode && this._checkMode !== 'list')
            void this._load('list');
    }

    _createPage() {
        ensureStyle(this.group.get_display());
        const lead = new Gtk.Box({spacing: 12});
        const introduction = column(4);
        introduction.hexpand = true;
        introduction.append(label({label: text.introduction, xalign: 0}, 'dim-label'));
        const checked = label({xalign: 0}, 'dim-label');
        introduction.append(checked);
        lead.append(introduction);
        const check = actionButton(text.checkNow, () => this._load('manual'));
        lead.append(check);

        const battery = notice('battery-caution-symbolic', 'warning');
        const offline = notice('network-offline-symbolic', 'dim-label');
        const available = new Adw.PreferencesGroup({title: text.updatesAvailable});
        const current = new Adw.PreferencesGroup({title: text.upToDate});
        const hasSoftware = Boolean(GioUnix.DesktopAppInfo.new('org.gnome.Software.desktop'));
        const system = new Adw.PreferencesGroup({title: text.thisComputer});
        const systemRow = actionRow(text.systemFirmware, text.systemFirmwareDescription);
        addIcon(systemRow, 'computer-symbolic');
        rowAction(systemRow, actionButton(text.openSoftware, () => {
            try {
                Gio.Subprocess.new(['gnome-software', '--mode=updates'], Gio.SubprocessFlags.NONE);
            } catch (error) {
                console.debug(`Couldn't open Software: ${error.message}`);
            }
        }));
        system.add(systemRow);

        const emptyCheck = actionButton(text.checkNow, () => this._load('manual'));
        emptyCheck.halign = Gtk.Align.CENTER;
        const empty = new Adw.StatusPage({icon_name: 'media-removable-symbolic', title: text.noSupportedDevices,
            description: text.connectDevice, child: emptyCheck, vexpand: true});
        empty.add_css_class('compact');
        const status = label({xalign: 0}, 'dim-label');
        const content = column(24, 18);
        for (const child of [battery.card, offline.card, lead, status, empty, available, current, system])
            content.append(child);
        const scroller = new Gtk.ScrolledWindow({hscrollbar_policy: Gtk.PolicyType.NEVER,
            child: new Adw.Clamp({maximum_size: 720, child: content})});
        const view = new Adw.ToolbarView({content: scroller});
        view.add_top_bar(new Adw.HeaderBar());
        const page = new Adw.NavigationPage({title: text.title, tag: 'firmware-updates', child: view});
        return {page, lead, checked, check, emptyCheck, empty, battery, offline, status, available, current, system, hasSoftware,
            rows: [], buttons: []};
    }

    _deviceIcon(device) {
        const icons = Gtk.IconTheme.get_for_display(this.group.get_display());
        return firmwareDeviceIcon(device, name => icons.has_icon(name));
    }

    _renderDevices() {
        if (!this._page)
            return;
        const {available, current, rows, buttons} = this._page;
        const expanded = new Map(rows.filter(({id}) => id).map(({id, row}) => [id, row.expanded]));
        for (const {group, row} of rows)
            group.remove(row);
        rows.length = 0;
        buttons.length = 0;
        for (const [index, update] of this._updates.entries()) {
            const {device, release} = update;
            const critical = isCriticalFirmwareUpdate(update);
            const firstCritical = critical && index === 0;
            const problem = firmwareDeviceProblemText(device);
            const releaseTitle = firmwareReleaseTitle(release);
            const releaseNotes = firmwareReleaseNotes(release);
            const row = new Adw.ExpanderRow({use_markup: false, icon_name: this._deviceIcon(device),
                expanded: expanded.get(device.DeviceId) ?? firstCritical});
            row.add_css_class('andromeda-firmware-update');
            row.title = device.Name;
            row.subtitle = problem || firmwareDeviceSubtitle(device, release, true);
            const button = actionButton(text.update, () => this._confirm(update), firstCritical, false);
            if (critical) {
                // Let the tag and button stack when the row runs out of room.
                const actions = new Adw.WrapBox({child_spacing: 6, line_spacing: 6, align: 1, valign: Gtk.Align.CENTER});
                actions.append(this._tag(text.critical, 'error'));
                actions.append(button);
                row.add_suffix(actions);
            } else {
                row.add_suffix(button);
            }
            if (releaseTitle || releaseNotes) {
                const notes = column(6, 12);
                notes.margin_start = 40; // Under the name, past the icon.
                if (releaseTitle)
                    notes.append(label({label: releaseTitle, xalign: 0}, 'heading'));
                if (releaseNotes)
                    notes.append(label({label: releaseNotes, xalign: 0, selectable: true}));
                row.add_row(notes);
            } else {
                row.enable_expansion = false;
            }
            available.add(row);
            rows.push({group: available, row, id: device.DeviceId});
            buttons.push({button, device, problem});
        }
        for (const {device} of this._current) {
            const row = actionRow();
            row.title = device.Name;
            row.subtitle = firmwareDeviceProblemText(device) || firmwareDeviceSubtitle(device, null, true);
            addIcon(row, this._deviceIcon(device));
            current.add(row);
            rows.push({group: current, row});
        }
        available.visible = buttons.length > 0;
        current.visible = this._current.length > 0;
        this._syncPage();
    }

    _formattedCheckTime() {
        if (!this._listTime)
            return '';
        const date = GLib.DateTime.new_from_unix_local(this._listTime);
        const time = this._clock.get_string('clock-format') === '12h' ? '%-I:%M %p' : '%H:%M';
        return firmwareCheckTime(date, GLib.DateTime.new_now_local(), time);
    }

    _syncPage() {
        if (!this._page)
            return;
        const {lead, checked, check, emptyCheck, empty, battery, offline, status, buttons, system, hasSoftware} = this._page;
        const online = this._network.network_available;
        const time = this._formattedCheckTime();
        battery.message.label = this._systemPowerLow ? firmwareSystemBatteryText(this._client.get_battery_threshold()) : '';
        battery.card.visible = this._systemPowerLow;
        offline.message.label = firmwareOfflineText(time);
        offline.card.visible = !online;
        checked.label = firmwareCheckedText(time);
        checked.visible = Boolean(time);
        empty.visible = !this._devices.length && this._state === 'ready';
        lead.visible = !empty.visible;
        system.visible = hasSoftware && !empty.visible;
        status.label = this._state === 'checking' ? text.checking : text.checkFailed;
        status.visible = this._state !== 'ready';
        check.sensitive = emptyCheck.sensitive = online && !this._check && !this._install;
        for (const {button, problem} of buttons)
            button.sensitive = online && !this._systemPowerLow && !problem && !this._install;
    }

    _createDialog() {
        ensureStyle(this.group.get_display());
        const overlay = new Adw.ToastOverlay();
        // The steps differ in height, so the dialog resizes with them. Their width request keeps it 340 px wide.
        const dialog = new Adw.Dialog({follows_content_size: true, child: overlay});
        this._dialog = {dialog, overlay, step: '', progress: null, bar: null, progressLabel: null, percentageLabel: null};
        dialog.connect('close-attempt', () => this.refuseClose());
        dialog.connect('closed', () => {
            this._stopProgress();
            this._retry?.cancel();
            this._retry = null;
            this._dialog = null;
        });
        return dialog;
    }

    _showStep(step, {title, body}, icon, style = '') {
        this._stopProgress();
        const view = this._dialog;
        view.step = step;
        view.bar = null;
        view.dialog.default_widget = null;
        const content = column(14, 24);
        content.halign = Gtk.Align.FILL;
        const image = new Gtk.Image({icon_name: icon, pixel_size: 32, halign: Gtk.Align.CENTER, valign: Gtk.Align.CENTER});
        const circle = new Adw.Bin({child: image, halign: Gtk.Align.CENTER});
        circle.add_css_class('andromeda-firmware-dialog-icon');
        if (style)
            circle.add_css_class(style);
        content.append(circle);
        content.append(label({label: title, justify: Gtk.Justification.CENTER}, 'title-2'));
        if (body)
            content.append(label({label: body, justify: Gtk.Justification.CENTER}));
        view.dialog.title = title;
        const scroller = new Gtk.ScrolledWindow({hscrollbar_policy: Gtk.PolicyType.NEVER,
            propagate_natural_height: true, width_request: 340, child: content});
        view.overlay.child = scroller;
        return content;
    }

    _dialogButtons(content, ...buttons) {
        const box = new Gtk.Box({homogeneous: true, spacing: 8});
        for (const button of buttons) {
            // Wrap the button's own label: a new child would leave screen readers without a name.
            Object.assign(button.get_child(), {wrap: true, wrap_mode: Pango.WrapMode.WORD_CHAR, justify: Gtk.Justification.CENTER});
            box.append(button);
        }
        content.append(box);
        this._dialog.dialog.default_widget = buttons.at(-1);
    }

    _confirm(update) {
        const present = !this._dialog;
        const dialog = present ? this._createDialog() : this._dialog.dialog;
        const content = this._showStep('confirm', firmwareConfirmText(update.device), this._deviceIcon(update.device));
        this._dialogButtons(content, actionButton(text.cancel, () => dialog.close()),
            actionButton(text.update, () => this._startInstall(update), true, false));
        if (present)
            dialog.present(this.group.get_root());
    }

    _beginInstall(update, observing) {
        const window = this.group.get_root();
        const application = this._inhibitApplication(window);
        const present = !this._dialog;
        const dialog = present ? this._createDialog() : this._dialog.dialog;
        const cookie = application?.inhibit(window, Gtk.ApplicationInhibitFlags.LOGOUT |
            Gtk.ApplicationInhibitFlags.SUSPEND, text.updatingFirmware);
        this._install = {update, observing, application, cookie, post: null,
            initialPercentage: observing ? update.device.Percentage : 0};
        this._cancelCheck();
        this._state = 'ready';
        this._page.page.can_pop = false;
        dialog.can_close = false;
        this._dialog.progress = null;
        this._showUpdating();
        this._syncAbout();
        this._syncPage();
        if (present)
            dialog.present(window);
    }

    _inhibitApplication(window) {
        const application = window.get_application();
        if (application)
            return application;
        // The Shell's legacy preferences service uses a main loop without a Gtk.Application.
        if (!this._legacyApplication) {
            const legacy = new Gtk.Application({application_id: 'org.gnome.Andromeda.Settings.Legacy',
                flags: Gio.ApplicationFlags.NON_UNIQUE});
            try {
                legacy.register(null);
                this._legacyApplication = legacy;
            } catch (error) {
                console.debug(`Could not register the firmware session inhibitor: ${error.message}`);
            }
        }
        return this._legacyApplication;
    }

    _finishInstall() {
        const {application, cookie} = this._install;
        this._install = null;
        if (cookie)
            application.uninhibit(cookie);
        this._page.page.can_pop = true;
        this._dialog.dialog.can_close = true;
        this._stopProgress();
        this._syncPage();
    }

    async _startInstall(update) {
        if (this._install)
            return;
        const reason = this._blockedReason(update.device);
        if (reason) {
            this._failed(update, '', reason);
            return;
        }
        this._beginInstall(update, false);
        const {device, release, source, sourceRelease} = update;
        let error = null;
        try {
            await this._call('install_release', source, sourceRelease, this._fwupd.InstallFlags.NONE,
                this._fwupd.ClientDownloadFlags.NONE, null);
        } catch (failure) {
            error = failure;
        } finally {
            const {post} = this._install;
            this._finishInstall();
            if (!error) {
                const content = this._showStep('done', firmwareInstalledText(device, release, post),
                    'object-select-symbolic', 'success');
                this._dialogButtons(content, actionButton(text.done, () => this._dialog.dialog.close(), true, false));
            } else if (this._errorMatches(error, this._fwupd.Error.AUTH_FAILED)) {
                this._confirm(update);
            } else {
                this._failed(update, error.message, this._failureReason(error, device));
            }
            void this._load('list');
        }
    }

    _blockedReason(device) {
        if (!this._network.network_available)
            return 'offline';
        if (this._systemPowerLow)
            return 'system-power-too-low';
        return firmwareDeviceProblemReason(device);
    }

    _failureReason(error, device) {
        const {Error: codes} = this._fwupd;
        if (!this._network.network_available || this._errorMatches(error, codes.NOT_REACHABLE))
            return 'offline';
        if (this._errorMatches(error, codes.AC_POWER_REQUIRED))
            return 'require-ac-power';
        if (this._errorMatches(error, codes.BATTERY_LEVEL_TOO_LOW)) {
            if (this._systemPowerLow || this._client.get_battery_level() < this._client.get_battery_threshold())
                return 'system-power-too-low';
            return 'power-too-low';
        }
        return this._blockedReason(device);
    }

    _failed(update, error, reason = '') {
        const {device, release} = update;
        const body = firmwareFailureText(reason, device, this._client.get_battery_threshold());
        const content = this._showStep('failed', {title: text.installFailed, body}, 'dialog-warning-symbolic', 'error');
        const copy = actionButton(text.copyDetails, () => copyText(content, firmwareFailureDetails(device, release, error)));
        copy.halign = Gtk.Align.CENTER;
        copy.add_css_class('link');
        content.append(copy);
        this._dialogButtons(content, actionButton(text.close, () => this._dialog.dialog.close()),
            actionButton(text.tryAgain, button => this._retryInstall(update, button), true, false));
    }

    async _retryInstall(update, button) {
        const operation = new Gio.Cancellable();
        this._retry = operation;
        button.sensitive = false;
        try {
            const before = update.device;
            const devices = (await this._getDevices(operation)).filter(({device}) => firmwareDeviceSupported(device));
            const matches = devices.filter(({device}) => device.Guids.some(guid => before.Guids.includes(guid)));
            const entry = devices.find(({device}) => device.DeviceId === before.DeviceId) ||
                (matches.length === 1 ? matches[0] : null);
            if (!entry)
                throw new Error(text.deviceUnavailable);
            const retry = await this._getUpgrade(entry, operation);
            if (!retry)
                throw new Error(text.updateUnavailable);
            if (operation.is_cancelled())
                return;
            if (entry.device.DeviceId === before.DeviceId && retry.release.Version === update.release.Version)
                void this._startInstall(retry);
            else
                this._confirm(retry);
        } catch (error) {
            if (!operation.is_cancelled())
                this._failed(update, error.message, this._failureReason(error, update.device));
        } finally {
            if (this._retry === operation)
                this._retry = null;
        }
    }

    _observeInstall(devices = this._devices) {
        if (!this._page || this._install)
            return false;
        const {IDLE, SHUTDOWN} = this._fwupd.Status;
        const status = this._client.get_status();
        if (status <= IDLE || status === SHUTDOWN)
            return false;
        const active = devices.find(({device}) =>
            (device.Status > IDLE && device.Status !== SHUTDOWN) || firmwareDeviceUpdateInProgress(device));
        if (!active)
            return false;
        this._beginInstall(active, true);
        return true;
    }

    _statusChanged() {
        if (!this._install)
            return;
        const status = this._client.get_status();
        this._install.initialPercentage = 0;
        if (status === this._fwupd.Status.IDLE || status === this._fwupd.Status.SHUTDOWN) {
            if (this._install.observing) {
                this._finishInstall();
                this._dialog.dialog.force_close();
                void this._load('list');
            }
            return;
        }
        if (this._dialog.step === 'request')
            this._showUpdating();
        else
            this._queueProgress();
    }

    _deviceRequest(source) {
        if (!this._install)
            return;
        const {device} = this._install.update;
        const request = {DeviceId: source.get_device_id(), AppstreamId: source.get_id(),
            RequestKind: source.get_kind(), UpdateMessage: source.get_message()};
        if (request.DeviceId !== device.DeviceId)
            return;
        if (request.RequestKind === this._fwupd.RequestKind.POST) {
            this._install.post = request;
            return;
        }
        const icon = this._deviceIcon(device);
        const content = this._showStep('request', firmwareReconnectText(device, request), icon);
        if (firmwareReconnectRequest(request)) {
            const icons = new Gtk.Box({spacing: 18, halign: Gtk.Align.CENTER, margin_top: 16, margin_bottom: 16});
            for (const name of [icon, 'view-refresh-symbolic', 'computer-symbolic'])
                icons.append(new Gtk.Image({icon_name: name, pixel_size: 24}));
            const card = new Adw.Bin({child: icons});
            card.add_css_class('card');
            content.append(card);
        }
        const waiting = new Gtk.Box({spacing: 8, halign: Gtk.Align.CENTER});
        waiting.append(new Adw.Spinner({width_request: 16, height_request: 16}));
        waiting.append(label({label: text.waitingForDevice, xalign: 0}, 'dim-label'));
        content.append(waiting);
    }

    _showUpdating() {
        const {device} = this._install.update;
        const title = firmwareUpdatingTitle(device);
        const content = this._showStep('updating', {title, body: text.updating}, this._deviceIcon(device));
        const status = new Gtk.Box({spacing: 8});
        this._dialog.bar = new Gtk.ProgressBar({hexpand: true});
        this._dialog.progressLabel = label({xalign: 0, hexpand: true}, 'dim-label');
        this._dialog.percentageLabel = label({xalign: 1}, 'numeric');
        status.append(this._dialog.progressLabel);
        status.append(this._dialog.percentageLabel);
        const progress = column(8);
        progress.append(this._dialog.bar);
        progress.append(status);
        content.append(progress);
        this._queueProgress();
    }

    _queueProgress() {
        if (this._progressIdle)
            return;
        this._progressIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._progressIdle = 0;
            this._syncProgress();
            return GLib.SOURCE_REMOVE;
        });
    }

    _syncProgress() {
        if (!this._install || this._dialog.step !== 'updating')
            return;
        const {bar, progressLabel, percentageLabel, progress} = this._dialog;
        const percentage = this._client.get_percentage() || this._install.initialPercentage;
        const next = firmwareProgress(this._client.get_status(), percentage, progress);
        this._dialog.progress = next;
        progressLabel.label = next.label;
        percentageLabel.label = firmwareProgressText(next.percentage);
        if (next.percentage !== null) {
            this._stopPulse();
            bar.fraction = next.percentage / 100;
        } else if (!this._pulse) {
            bar.pulse();
            this._pulse = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 100, () => {
                bar.pulse();
                return GLib.SOURCE_CONTINUE;
            });
        }
    }

    _stopPulse() {
        if (this._pulse)
            GLib.Source.remove(this._pulse);
        this._pulse = 0;
    }

    _stopProgress() {
        if (this._progressIdle)
            GLib.Source.remove(this._progressIdle);
        this._progressIdle = 0;
        this._stopPulse();
    }

    refuseClose() {
        if (!this._install)
            return false;
        this._dialog.overlay.add_toast(new Adw.Toast({title: text.waitForUpdate}));
        return true;
    }

    destroy() {
        this._lifetime.cancel();
        this._cancelCheck();
        if (this._page)
            this._closePage();
        for (const [object, signal] of this._signals)
            object.disconnect(signal);
        this._signals = [];
        this._client = null;
        this._legacyApplication = null;
    }
}
