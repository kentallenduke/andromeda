import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import {QuickMenuToggle, SystemIndicator} from 'resource:///org/gnome/shell/ui/quickSettings.js';

import {isUserSession} from '../lib/sessionMode.js';
import {
    quickShareTile, quickSharePage, quickShareDeviceIcon, quickShareNotification,
    canOpenQuickShareLink, canOpenQuickShareFile,
    quickShareSelection, quickShareTextSelection, quickShareHasThumbnail, quickShareFileGlyph, quickShareTextGlyph,
    quickShareReceiveProgress,
} from '../lib/quickShare.js';
import {PhoneDevices} from '../lib/phoneDevices.js';
import {isDisposed} from '../lib/a11y.js';
import {QuickShareService} from '../lib/quickShareService.js';
import {cancelQuickShareRequest, setQuickShareEntry, shareQuickShareUris} from '../lib/quickShareEntry.js';
import {quickShareTileIcon} from '../lib/quickShareFileTile.js';
import {playQuickShareSound} from '../lib/quickShareSounds.js';
import {cancelQuickSettingsOpen, openQuickSettings} from '../lib/quickSettingsOpen.js';
import {publishToteDownloads, registerToteDownloadPublisher} from '../lib/toteDownloads.js';
import {syncQuickShare as syncQuickShareFiles} from '../lib/toteScripts.js';
import {markUsed} from '../lib/tipsUsage.js';
import {QuickShareNearbyChip} from './quickShareNearbyChip.js';
import {QuickSharePanel} from './quickSharePanel.js';
import {canAnimateChip, finishQuickShareChipLeaves, finishQuickSharePanelLeaves} from './quickSharePanelBase.js';
import {QuickSharePage} from './quickSharePage.js';
import {QuickShareReceivePanel} from './quickShareReceivePanel.js';

const QuickShareToggle = GObject.registerClass(
class QuickShareToggle extends QuickMenuToggle {});

const RESULT_TIMEOUT = 10000;
const THUMBNAILER = 'org.freedesktop.thumbnails.Thumbnailer1';
const THUMBNAILER_PATH = '/org/freedesktop/thumbnails/Thumbnailer1';
const THUMBNAIL_TIMEOUT = 5000;
const DBUS_PATH = '/org/gnome/Shell/Extensions/Andromeda/QuickShare';
const INTERFACE = `<node><interface name="org.gnome.Shell.Extensions.Andromeda.QuickShare">
    <method name="Share">
        <arg type="as" direction="in" name="uris"/>
        <arg type="b" direction="out" name="opened"/>
    </method>
    <method name="OpenSettings"/>
</interface></node>`;
let lastNearby = -Infinity;

export class QuickShareFeature {
    constructor(extension) {
        this._extension = extension;
    }

    enable() {
        this._enabled = true;
        this._wasInUserSession = this._inUserSession();
        this._settings = this._extension.getSettings();
        this._transfers = new Map();
        this._unregisterToteDownloadPublisher = registerToteDownloadPublisher(() => this._publishDownloads());
        this._restoreReceive = false;
        this._receiveAnchorBox = null;
        // Shell 51 destroys the right box only at teardown, and this runs before the box's children (the chips) go.
        this._rightBoxGone = false;
        this._rightBoxDestroyId = Main.panel._rightBox.connect('destroy', () => {
            this._rightBoxGone = true;
            this._rightBoxDestroyId = 0;
            this._cancelPendingSend();
            this._cancelReceiveRestore(true);
            this._clearReceiveResults();
        });
        this._receiveResultOrder = 0;
        this._targets = new Map();
        this._lastFoundSound = -Infinity;
        this._cancellable = new Gio.Cancellable();
        this._clipboardRequest = null;
        this._soundSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.sound'});
        this._notificationSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.notifications'});
        const queueReceive = () => this._queueReceive();
        this._notificationSettings.connectObject('changed::show-banners', queueReceive, this);
        this._phones = new PhoneDevices();
        this._service = new QuickShareService(this._extension.path);
        this._service.connectObject('changed', () => this._sync(),
            'incoming', (_service, id, info) => this._incoming(id, info),
            'transfer', (_service, id, state, info) => this._transfer(id, state, info),
            'transfer-medium', (_service, id, medium) => this._transferMedium(id, medium),
            'send-outcome', (_service, state, error) => this._playTransferSound(state, true, error),
            'nearby', () => this._nearbySharing(), this);
        this._service.enable(this._settings);
        this._gicon = new Gio.FileIcon({file: Gio.File.new_for_path(
            `${this._extension.path}/icons/andromeda-quick-share-symbolic.svg`)});
        const indicator = this._indicator = new SystemIndicator();
        indicator.connect('destroy', () => (this._indicator = null));
        const items = indicator.quickSettingsItems;
        const tile = this._tile = new QuickShareToggle({title: 'Swoop Share', gicon: this._gicon, toggle_mode: true});
        const tileMenu = this._tileMenu = tile.menu;
        // Stock QS owns the indicator, grid tile and overlay menu in separate actor trees.
        tile.connect('destroy', () => {
            this._tile = this._page = null;
            items.length = 0;
            cancelQuickSettingsOpen(this);
        });
        tileMenu.actor.connect('destroy', () => (this._tileMenu = null));
        tileMenu.setHeader(this._gicon, 'Swoop Share', 'Share files with nearby devices');
        tile.connect('clicked', () => this._service.toggle());
        const quickSettings = Main.panel.statusArea.quickSettings;
        const menu = quickSettings.menu;
        const page = this._page = new QuickSharePage(this._gicon, {
            rename: () => {
                menu.close();
                this._service.start().then(() => {
                    if (!this._enabled)
                        return;
                    this._settings.set_string('prefs-initial-page', 'phone/computer-name');
                    this._extension.openPreferences();
                });
            },
            visibility: id => this._service.setVisibility(id),
            linkPhone: () => {
                menu.close();
                this._settings.set_string('prefs-initial-page', 'phone');
                this._extension.openPreferences();
            },
            trustPhone: (id, trusted) => this._phones.setQuickShareTrusted(id, trusted),
            send: () => this._chooseFiles(),
            sendText: () => this._sendCopiedText(),
            received: () => {
                menu.close();
                this._service.receivedFiles().then(uri => {
                    if (this._enabled && uri)
                        this._openUri(uri);
                });
            },
        });
        page.actor.connect('destroy', () => (this._page = null));
        tileMenu.box.add_child(page.actor);
        this._phones.connectObject('changed', () => this._syncTrustedDevices(), this);
        this._settings.connectObject('changed::phone-enabled', () => this._syncPhones(), this);
        this._syncPhones();
        this._readChassis();
        items.push(tile);
        this._sync();
        quickSettings.addExternalIndicator(indicator);
        Main.overview.connectObject('showing', () => {
            cancelQuickShareRequest();
            this._endPanels({hideSend: true});
        }, 'hidden', queueReceive, this);
        Main.layoutManager.connectObject('monitors-changed', () => {
            this._nearbyChip?.destroy(false);
            this._endPanels({hideSend: true, keepPendingSend: true});
            queueReceive();
        }, this);
        global.display.connectObject('in-fullscreen-changed', () => {
            if (Main.layoutManager.monitors.some(monitor => monitor.inFullscreen))
                this._nearbyChip?.destroy(false);
            if (this._receivePanel?.monitor?.inFullscreen) {
                if (this._receivePanel?._unfocused) {
                    for (const record of this._transfers.values()) {
                        if (record.state === 'offer')
                            record.askShown = false;
                    }
                }
                this._receivePanel?.hide(false);
            } else if (!this._receivePanel && this._restoreReceive && Main.layoutManager.primaryMonitor?.inFullscreen) {
                this._endReceive(false);
            }
            if (this._sendPanel?.monitor?.inFullscreen)
                this._sendPanel?.hide(false);
            finishQuickSharePanelLeaves(true);
            queueReceive();
        }, this);
        // Let Shell finish pushModal()/popModal() before checking the grab and focus.
        global.stage.connectObject('notify::is-grabbed', queueReceive, this);
        Main.sessionMode.connectObject('updated', () => {
            const inUserSession = this._inUserSession();
            const wasInUserSession = this._wasInUserSession;
            this._wasInUserSession = inUserSession;
            if (this._tile)
                this._tile.visible = inUserSession;
            if (!inUserSession) {
                this._nearbyChip?.destroy(false);
                cancelQuickShareRequest();
                this._endPanels();
                this._disconnectChooserWindow();
                this._chooser?.force_exit();
                this._chooser = null;
            } else {
                if (!wasInUserSession) {
                    for (const record of this._transfers.values()) {
                        if (record.result && !record.resultPosted)
                            this._postResult(record);
                    }
                }
                this._queueReceive(!wasInUserSession);
            }
        }, this);
        setQuickShareEntry({busy: () => this._sendBusy(), share: (selection, keyboard) => this._showSendPanel(selection, keyboard)});
        this._dbus = Gio.DBusExportedObject.wrapJSObject(INTERFACE, {
            ShareAsync: async ([uris], invocation) => {
                const opened = this._enabled && await shareQuickShareUris(uris);
                invocation.return_value(new GLib.Variant('(b)', [opened]));
            },
            OpenSettings: () => this._openSettings(),
        });
        this._dbus.export(Gio.DBus.session, DBUS_PATH);
        this._syncFiles(true);
        this._hideWifiStation(quickSettings);
    }

    _openSettings() {
        if (this._enabled && this._tile && this._tileMenu && this._inUserSession())
            openQuickSettings(this, this._extension, () => {
                if (this._tile)
                    this._tileMenu?.open();
            });
    }

    _hideWifiStation(quickSettings) {
        const toggle = quickSettings._network?._wirelessToggle;
        if (!toggle) {
            // Shell loads its network indicator asynchronously.
            const indicators = quickSettings._indicators;
            if (quickSettings._network === undefined && indicators) {
                indicators.connectObject('child-added', (_indicators, child) => {
                    if (child !== quickSettings._network)
                        return;
                    this._restoreWifiFilter();
                    this._hideWifiStation(quickSettings);
                }, 'destroy', () => {
                    this._restoreWifiFilter = null;
                }, this);
                this._restoreWifiFilter = () => {
                    indicators.disconnectObject(this);
                    this._restoreWifiFilter = null;
                };
            }
            return;
        }

        const original = toggle._shouldShowDevice;
        const descriptor = Object.getOwnPropertyDescriptor(toggle, '_shouldShowDevice');
        const isStation = device => device.get_iface() === 'aqsd0';
        let active = true;
        // stock: ui/status/network.js NMWirelessToggle
        toggle._shouldShowDevice = function (device) {
            if (active && isStation(device))
                return false;
            return original.call(this, device);
        };
        const syncStation = () => {
            for (const device of toggle._nmDevices) {
                if (isStation(device)) {
                    toggle._syncDeviceItem(device);
                    // The primary item can stay the same when the active count changes.
                    toggle._itemActiveChanged();
                    break;
                }
            }
        };
        toggle.connectObject('destroy', () => {
            active = false;
            this._restoreWifiFilter = null;
        }, this);
        this._restoreWifiFilter = () => {
            active = false;
            toggle.disconnectObject(this);
            if (descriptor)
                Object.defineProperty(toggle, '_shouldShowDevice', descriptor);
            else
                delete toggle._shouldShowDevice;
            this._restoreWifiFilter = null;
            syncStation();
        };
        syncStation();
    }

    _syncFiles(enabled) {
        try {
            if (!syncQuickShareFiles(this._extension.path, enabled))
                console.warn('Unable to install Quick Share in Files: a file with the same name already exists');
        } catch {
            console.warn('Unable to update Quick Share in Files');
        }
    }

    _sync() {
        if (!this._enabled)
            return;
        const state = this._service.state;
        const ownVisibility = this._nearbyChip?.requestedTemporaryVisibility && state.visibility === 'everyone-temporary';
        if (state.visibility !== 'hidden' && !ownVisibility)
            this._nearbyChip?.destroy();
        if (!state.connected) {
            this._endReceive();
            for (const [id, record] of this._transfers) {
                if (!record.finished)
                    this._transfers.delete(id);
            }
        }
        if (this._tile)
            Object.assign(this._tile, quickShareTile(state));
        this._page?.sync(quickSharePage(state));
    }

    _syncPhones() {
        if (this._settings.get_boolean('phone-enabled'))
            this._phones.enable().catch(() => {});
        else
            this._phones.disable();
        this._syncTrustedDevices();
    }

    _syncTrustedDevices() {
        if (!this._page)
            return;
        const devices = this._settings.get_boolean('phone-enabled') ? this._phones.list.filter(device => device.paired) : null;
        this._page.syncTrustedDevices(devices);
    }

    _readChassis() {
        const token = this._cancellable;
        Gio.DBus.system.call('org.freedesktop.hostname1', '/org/freedesktop/hostname1',
            'org.freedesktop.DBus.Properties', 'Get', new GLib.Variant('(ss)', ['org.freedesktop.hostname1', 'Chassis']),
            new GLib.VariantType('(v)'), Gio.DBusCallFlags.NONE, -1, token, (bus, result) => {
                let chassis;
                try {
                    chassis = bus.call_finish(result).deep_unpack()[0].deep_unpack();
                } catch {
                    return; // No hostnamed: keep the Quick Share icon.
                }
                const name = quickShareDeviceIcon(chassis);
                if (name && this._page && this._enabled && this._cancellable === token) {
                    this._page.setDeviceIcon(new Gio.FileIcon({file: Gio.File.new_for_path(
                        `${this._extension.path}/icons/${name}.svg`)}));
                }
            });
    }

    _source() {
        if (!this._notificationSource) {
            const source = new MessageTray.Source({title: 'Swoop Share', icon: this._gicon});
            // stock: ui/messageTray.js NotificationPolicy
            Object.defineProperty(source.policy, 'enableSound', {get: () => false});
            source.connectObject('destroy', () => {
                if (this._notificationSource === source)
                    this._notificationSource = null;
            }, this);
            this._notificationSource = source;
            Main.messageTray.add(source);
        }
        return this._notificationSource;
    }

    openForTips() {
        return this._chooseFiles();
    }

    get canSendToPhone() {
        return Boolean(this._enabled && this._tile);
    }

    // source is the actor the user started from; the chooser and panel open on its monitor.
    sendToPhone(phoneId, source) {
        return this._chooseFiles(phoneId, source);
    }

    _sendOrigin(source = null) {
        const event = Clutter.get_current_event();
        const keyboard = [Clutter.EventType.KEY_PRESS, Clutter.EventType.KEY_RELEASE].includes(event?.type());
        const menu = Main.panel.statusArea.quickSettings.menu;
        const layout = Main.layoutManager;
        const origin = source ?? menu.sourceActor;
        const monitor = (origin && layout.findMonitorForActor(origin)) || layout.primaryMonitor;
        // Shell rebuilds its monitor objects and can renumber them on hotplug.
        const connectors = global.backend.get_monitor_manager().get_logical_monitors()
            ?.find(output => output.get_number() === monitor?.index)
            ?.get_monitors().map(output => output.get_connector());
        return {menu, keyboard, connectors};
    }

    _sendCopiedText() {
        if (!this._enabled)
            return;
        const {menu, keyboard, connectors} = this._sendOrigin();
        menu.close();
        const request = this._clipboardRequest = {};
        St.Clipboard.get_default().get_text(St.ClipboardType.CLIPBOARD, (_clipboard, text) => {
            if (this._clipboardRequest !== request)
                return;
            this._clipboardRequest = null;
            if (!this._inUserSession())
                return;
            const selection = quickShareTextSelection(text);
            if (selection) {
                this._showSendPanel(selection, keyboard, connectors);
            } else {
                this._notify({}, {title: 'Nothing to send', body: 'Copy some text first, then try again.', actions: []});
            }
        });
    }

    _chooseFiles(phoneId = null, source = null) {
        if (!this._enabled || !this._tile)
            return false;
        const {menu, keyboard, connectors} = this._sendOrigin(source);
        if (this._sendBusy(keyboard, connectors))
            return this._chooserOpened ?? false;
        menu.close();
        const token = this._cancellable;
        try {
            const chooser = this._chooser = Gio.Subprocess.new(['gjs', '-m',
                `${this._extension.path}/quick-share-chooser.js`],
            Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE);
            this._chooserOpened = new Promise(resolve => {
                this._resolveChooserOpened = resolve;
            });
            const pid = Number(chooser.get_identifier());
            this._chooserWindowId = global.display.connect('window-created', (_display, window) => {
                if (!this._enabled || this._chooser !== chooser || window.get_pid() !== pid)
                    return;
                this._chooserWindow?.disconnectObject(this);
                this._chooserWindow = window;
                window.connectObject('shown', () => {
                    window.disconnectObject(this);
                    if (this._chooserWindow === window)
                        this._chooserWindow = null;
                    if (this._enabled && this._chooser === chooser) {
                        const output = this._sendMonitor(connectors);
                        if (output && output.index !== window.get_monitor())
                            window.move_to_monitor(output.index);
                        this._resolveChooserOpened?.(true);
                        this._resolveChooserOpened = null;
                        Main.activateWindow(window);
                    }
                }, this);
            });
            chooser.communicate_utf8_async(null, token, (child, result) => {
                if (this._chooser === child) {
                    this._chooser = null;
                    this._disconnectChooserWindow();
                }
                try {
                    const [, stdout] = child.communicate_utf8_finish(result);
                    if (!this._enabled || this._cancellable !== token || !child.get_successful())
                        return;
                    const selection = quickShareSelection(stdout);
                    if (selection)
                        this._showSendPanel(selection, keyboard, connectors, phoneId);
                } catch {
                    // Chooser errors can contain private file names.
                }
            });
        } catch {
            this._disconnectChooserWindow();
            this._chooser?.force_exit();
            this._chooser = null;
        }
        return this._chooserOpened ?? false;
    }

    _disconnectChooserWindow() {
        this._resolveChooserOpened?.(false);
        this._resolveChooserOpened = null;
        this._chooserOpened = null;
        this._chooserWindow?.disconnectObject(this);
        this._chooserWindow = null;
        if (this._chooserWindowId)
            global.display.disconnect(this._chooserWindowId);
        this._chooserWindowId = 0;
    }

    _sendMonitor(connectors) {
        const layout = Main.layoutManager;
        const output = connectors && global.backend.get_monitor_manager().get_logical_monitors()
            ?.find(monitor => monitor.get_monitors().some(item => connectors.includes(item.get_connector())));
        return layout.monitors[output?.get_number()] ?? layout.primaryMonitor;
    }

    _sendBusy(keyboard = false, connectors) {
        if (!this._tile || !this._inUserSession() || (this._sendPanel?.monitor ?? this._sendMonitor(connectors))?.inFullscreen ||
            Main.overview.visible || Main.overview.visibleTarget)
            return true;
        if (this._sendPanel) {
            Main.panel.menuManager?.activeMenu?.close({animate: false});
            this._sendPanel.show(false, keyboard);
            return true;
        }
        return Boolean(this._chooser || this._sendSource);
    }

    _showSendPanel(selection, keyboard = false, connectors, phoneId = null) {
        if (!this._enabled || this._rightBoxGone || this._sendBusy(keyboard, connectors))
            return false;
        const quickSettings = Main.panel.statusArea.quickSettings;
        const anchor = quickSettings?.container;
        const hasAnchor = () => Main.panel.statusArea.quickSettings === quickSettings &&
            !isDisposed(anchor) && anchor.get_parent() === Main.panel._rightBox;
        if (!hasAnchor())
            return false;
        Main.panel.menuManager?.activeMenu?.close({animate: false});
        const menu = quickSettings.menu;
        menu.close();
        // Wait for Quick Settings to release focus before opening the panel.
        this._sendSource = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 50, () => {
            const output = this._sendMonitor(connectors);
            if (!this._tile || this._rightBoxGone || !hasAnchor() || !output || output.inFullscreen ||
                Main.overview.visible || Main.overview.visibleTarget) {
                this._sendSource = 0;
                return GLib.SOURCE_REMOVE;
            }
            if (menu.actor.visible)
                return GLib.SOURCE_CONTINUE;
            this._sendSource = 0;
            this._nearbyChip?.destroy();
            const files = selection.files ?? selection.paths;
            const count = files ? files.length : 0;
            const contentType = count === 1 ? this._contentType(files[0]) : '';
            const glyph = 'text' in selection ? quickShareTextGlyph(selection.isUrl) : quickShareFileGlyph(count, contentType);
            const tile = {gicon: quickShareTileIcon(glyph), count};
            const panel = new QuickSharePanel(this._service, selection, this._gicon, tile, result => {
                this._sendPanel = null;
                this._stopSendThumbnail?.();
                this._stopSendThumbnail = null;
                this._queueReceive();
                if (result)
                    this._notify({}, {title: result, body: '', actions: []});
            }, this._phones, () => this._receivePanel?.hide(false), keys => this._syncTargets(keys), output,
            () => this._playSound('quick-share-failed', 'dialog-warning', {feedback: true}), phoneId);
            panel.attach();
            this._sendPanel = panel;
            panel.actor.connectObject('notify::visible', () => this._queueReceive(), panel.actor);
            panel.start(keyboard);
            if (quickShareHasThumbnail(contentType)) {
                this._stopSendThumbnail = this._requestThumbnail(files[0], contentType, gicon => {
                    this._stopSendThumbnail = null;
                    if (gicon)
                        panel.setTile({...tile, gicon, thumbnail: true, fallbackGicon: tile.gicon});
                });
            }
            return GLib.SOURCE_REMOVE;
        });
        return true;
    }

    _cancelPendingSend() {
        if (this._sendSource) {
            GLib.source_remove(this._sendSource);
            this._sendSource = 0;
        }
    }

    _endPanels({hideSend = false, keepPendingSend = false} = {}) {
        if (!keepPendingSend)
            this._cancelPendingSend();
        if (hideSend)
            this._sendPanel?.hide(false);
        else
            this._sendPanel?.destroy(null, false);
        if (this._receivePanel?.isOpen) {
            for (const record of this._transfers.values()) {
                if (record.state === 'offer')
                    record.askShown = false;
            }
        }
        this._endReceive(false);
        finishQuickSharePanelLeaves();
        finishQuickShareChipLeaves();
    }

    _inUserSession() {
        return isUserSession(Main.sessionMode) && !Main.sessionMode.isLocked;
    }

    _playSound(event, fallback, options) {
        return this._enabled && playQuickShareSound(this._settings, event, fallback, {
            ...options, soundSettings: this._soundSettings, notificationSettings: this._notificationSettings,
        });
    }

    _syncTargets(keys) {
        const targets = new Set(keys);
        const now = GLib.get_monotonic_time() / 1000;
        for (const [key, removed] of this._targets) {
            if (now - removed >= 5000)
                this._targets.delete(key);
            else if (removed === Infinity && !targets.has(key))
                this._targets.set(key, now);
        }
        let found = false;
        for (const key of targets) {
            found ||= !this._targets.has(key);
            this._targets.set(key, Infinity);
        }
        if (found && now - this._lastFoundSound >= 1500 &&
            this._playSound('quick-share-found', null, {feedback: true}))
            this._lastFoundSound = now;
    }

    _playTransferSound(state, outgoing, error, userCanceled = false) {
        if (state === 'done') {
            if (outgoing)
                this._playSound('quick-share-sent', 'complete', {feedback: true});
            else
                this._playSound('quick-share-received', 'complete', {allowLocked: true});
        } else if (!userCanceled && error !== 'local-canceled' && error !== 'local-declined') {
            this._playSound('quick-share-failed', 'dialog-warning', {allowLocked: !outgoing});
        }
    }

    _queueReceive(restoreTransfers = false) {
        if (!this._enabled || this._rightBoxGone)
            return;
        this._restoreReceive ||= restoreTransfers;
        if (this._receiveSyncSource || !this._restoreReceive && !this._receiveAnchorBox &&
            ![...this._transfers.values()].some(record => record.state === 'offer' && !record.userCanceled))
            return;
        this._receiveSyncSource = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._receiveSyncSource = 0;
            this._syncReceive();
            return GLib.SOURCE_REMOVE;
        });
    }

    _syncReceive(allowCreate = false) {
        if (!this._inUserSession() || this._rightBoxGone)
            return;
        const records = new Map();
        const asks = [];
        let active = false;
        for (const [id, record] of [...this._transfers].reverse()) {
            if (record.inPanel || (!record.finished && (record.state === 'transferring' && record.receiveStarted !== undefined ||
                record.state === 'offer' && !record.userCanceled))) {
                records.set(id, record);
                if (!record.finished)
                    active = true;
                if (record.state === 'offer')
                    asks.push(record);
            }
        }
        if (!records.size) {
            this._endReceive();
            return;
        }
        const overview = Main.overview.visible || Main.overview.visibleTarget;
        // An owed restore (unlock, a lost chip or panel) builds like a new transfer, but never into the overview.
        allowCreate ||= this._restoreReceive && !overview;
        // After an overview or monitor change, only an ask or a new transfer/result restores the chip.
        if (!this._receivePanel && !allowCreate && (!asks.length || overview)) {
            this._endReceive(false);
            return;
        }
        const {statusArea, _rightBox} = Main.panel;
        const anchor = statusArea.quickSettings?.container;
        if (!anchor || !_rightBox.get_children().includes(anchor)) {
            this._restoreReceive ||= allowCreate;
            if (!this._receiveAnchorBox) {
                this._receiveAnchorBox = _rightBox;
                // Check on idle, after Shell has updated the status area entry.
                _rightBox.connectObject('child-added', () => this._queueReceive(), this);
            }
            return;
        }
        this._cancelReceiveRestore();
        const markAsksShown = () => {
            for (const record of this._transfers.values()) {
                if (record.state === 'offer')
                    record.askShown = true;
            }
        };
        if (!this._receivePanel) {
            const recoverPanel = panel => {
                if (this._receivePanel !== panel)
                    return;
                this._receivePanel = null;
                this._clearReceiveTimeout();
                this._queueReceive(true);
            };
            const panel = new QuickShareReceivePanel(this._gicon, () => {
                this._sendPanel?.hide(false);
                this._clearReceiveTimeout();
                markAsksShown();
            }, () => this._syncReceive(), (record, action) => this._action(record, action), recoverPanel);
            panel.attach();
            this._receivePanel = panel;
            // Shell can destroy the actor without destroy(); its handlers run before this one.
            panel.actor.connect_after('destroy', () => recoverPanel(panel));
        }
        const panel = this._receivePanel;
        panel.sync(records);
        if (panel._unfocused && !asks.length) {
            panel.hide();
            return;
        }
        if (panel.isOpen)
            markAsksShown();
        else if (asks.some(record => !record.askShown) && this._canOpenAsk())
            panel.showUnfocused();
        if (active || panel.isOpen)
            this._clearReceiveTimeout();
        else if (!this._receiveTimeout) {
            this._receiveTimeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, RESULT_TIMEOUT, () => {
                this._receiveTimeout = 0;
                this._endReceive();
                return GLib.SOURCE_REMOVE;
            });
        }
    }

    _canOpenAsk() {
        return this._notificationSettings.get_boolean('show-banners') &&
            !Main.layoutManager.primaryMonitor?.inFullscreen &&
            !Main.overview.visible && !Main.overview.visibleTarget &&
            !Main.modalCount && !global.stage.get_grab_actor() &&
            !this._sendPanel?.actor.visible;
    }

    _clearReceiveTimeout() {
        if (this._receiveTimeout)
            GLib.source_remove(this._receiveTimeout);
        this._receiveTimeout = 0;
    }

    _cancelReceiveRestore(cancelSync = false) {
        this._restoreReceive = false;
        this._receiveAnchorBox?.disconnectObject(this);
        this._receiveAnchorBox = null;
        if (cancelSync && this._receiveSyncSource) {
            GLib.source_remove(this._receiveSyncSource);
            this._receiveSyncSource = 0;
        }
    }

    _clearReceiveResults() {
        for (const record of this._transfers.values()) {
            if (record.inPanel)
                this._clearReceiveResult(record);
        }
    }

    _clearReceiveResult(record) {
        record.inPanel = false;
        this._forgetResult(record);
    }

    _forgetResult(record) {
        if (record.finished && record.resultPosted && !record.notification && !record.inPanel) {
            record.stopThumbnail?.();
            this._transfers.delete(record.id);
        }
    }

    _endReceive(animate = true) {
        this._cancelReceiveRestore();
        this._clearReceiveTimeout();
        this._clearReceiveResults();
        const panel = this._receivePanel;
        this._receivePanel = null;
        panel?.destroy(animate);
    }

    _notify(record, description, acknowledged = false) {
        const notification = new MessageTray.Notification({source: this._source(), gicon: this._gicon,
            title: description.title, body: description.body, useBodyMarkup: false, acknowledged,
            urgency: MessageTray.Urgency.NORMAL});
        record.notification = notification;
        notification.andromedaContent = description.content ?? null;
        notification.connectObject('destroy', () => {
            notification.disconnectObject(this);
            record.notification = null;
            this._forgetResult(record);
        }, this);
        for (const [action, title, primary] of description.actions) {
            const item = notification.addAction(title, () => {
                if (this._enabled && record.notification === notification)
                    this._action(record, action);
            });
            item.andromedaPrimary = Boolean(primary);
        }
        notification.source.addNotification(notification);
    }

    _incoming(id, info) {
        if (this._transfers.has(id))
            return;
        this._nearbyChip?.destroy();
        const contentType = this._contentType(info.files?.length === 1 ? info.files[0].name : '');
        const record = {id, info: {...info}, contentType, state: 'offer'};
        this._transfers.set(id, record);
        if (info.trusted) {
            this._transfer(id, 'transferring', {});
        } else {
            // The Accept/Decline ask with its pairing code (spec 60 3C-10).
            this._playSound('quick-share-found', null);
            this._syncReceive(true);
        }
    }

    _transferMedium(id, medium) {
        const record = this._transfers.get(id);
        if (!record || record.finished)
            return;
        record.info.medium = medium;
        if (record.state === 'transferring')
            this._syncReceive();
    }

    _transfer(id, state, info) {
        const record = this._transfers.get(id);
        if (state === 'done' && !record?.finished)
            markUsed(this._settings, 'swoop-share');
        if (!record || record.finished)
            return;
        const started = state === 'transferring' && record.state !== state && !record.userCanceled;
        record.state = state;
        Object.assign(record.info, info);
        if (started)
            record.receiveStarted = GLib.get_monotonic_time();
        if (state === 'transferring') {
            record.accepted = true;
            if (record.info.kind === 'files')
                this._publishDownloads();
            this._syncReceive(started);
            return;
        }
        record.finished = true;
        if (record.info.kind === 'files' && record.accepted)
            this._publishDownloads();
        if (state !== 'done' && !record.accepted) {
            this._transfers.delete(id);
            this._syncReceive();
            return;
        }
        this._playTransferSound(state, false, info.error, record.userCanceled);
        const contentType = state === 'done' ? this._receivedContentType(record.info) : record.contentType;
        const description = quickShareNotification(record.info, state, contentType, record);
        if (description) {
            const tile = description.content.tile;
            if (tile)
                tile.gicon = quickShareTileIcon(tile.gicon);
            record.result = description;
            const inUserSession = this._inUserSession();
            record.inPanel = inUserSession && !this._rightBoxGone;
            record.resultOrder = ++this._receiveResultOrder;
            if (inUserSession)
                this._postResult(record);
        } else {
            this._transfers.delete(id);
        }
        this._syncReceive(Boolean(description));
    }

    _publishDownloads() {
        const items = [];
        for (const {id, info, contentType, state, accepted} of this._transfers.values()) {
            if (!accepted || state !== 'transferring' || info.kind !== 'files')
                continue;
            const files = info.files ?? [];
            const {done, total} = quickShareReceiveProgress(info);
            items.push({id, name: files.length === 1 ? files[0].name : `${files.length} files`,
                received: done, total, state: 'active', canCancel: true,
                origin: `From ${info.deviceName || 'Unknown device'}`, mime: contentType});
        }
        publishToteDownloads('swoop-share', items, (id, action) => {
            if (action === 'cancel')
                this._cancelReceive(this._transfers.get(id));
        });
    }

    _postResult(record) {
        record.resultPosted = true;
        this._notify(record, record.result, true);
        if (record.state === 'done') {
            const contentType = this._receivedContentType(record.info);
            if (quickShareHasThumbnail(contentType))
                this._loadThumbnail(record, contentType);
        }
    }

    _nearbySharing(now = GLib.get_monotonic_time() / 1000000) {
        const {statusArea} = Main.panel;
        if (!this._enabled || !this._tile || this._nearbyChip || !this._inUserSession() ||
            this._service.state.visibility !== 'hidden' || now - lastNearby < 600 ||
            !this._notificationSettings.get_boolean('show-banners') ||
            Main.layoutManager.monitors.some(monitor => monitor.inFullscreen) || !canAnimateChip({requireMotion: false}) ||
            statusArea['andromeda-quick-share-send'] || statusArea['andromeda-quick-share-receive'])
            return;
        const chip = this._nearbyChip = new QuickShareNearbyChip(this._service, this._gicon, () => {
            this._nearbyChip = null;
        }, () => this._openSettings());
        chip.show();
        lastNearby = now;
    }

    _receivedContentType(info) {
        if (info.paths?.length !== 1)
            return '';
        return this._contentType(info.paths[0]);
    }

    _contentType(path) {
        return path ? Gio.content_type_guess(GLib.path_get_basename(path), null)[0] : '';
    }

    _loadThumbnail(record, contentType) {
        record.stopThumbnail = this._requestThumbnail(record.info.paths[0], contentType, gicon => {
            record.stopThumbnail = null;
            if (!gicon || !this._enabled)
                return;
            const {tile} = record.result.content;
            record.result.content.tile = {...tile, gicon, thumbnail: true, fallbackGicon: tile.gicon};
            record.notification?.notify('body');
            if (record.inPanel)
                this._syncReceive();
        });
    }

    _requestThumbnail(filename, contentType, onDone) {
        const file = Gio.File.new_for_path(filename);
        const token = new Gio.Cancellable();
        let bus, subscription = 0;
        const timeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, THUMBNAIL_TIMEOUT, () => {
            finish(null, true);
            return GLib.SOURCE_REMOVE;
        });
        const finish = (path = null, timedOut = false) => {
            if (token.is_cancelled())
                return;
            token.cancel();
            if (!timedOut)
                GLib.source_remove(timeout);
            if (subscription)
                bus.signal_unsubscribe(subscription);
            onDone(path ? new Gio.FileIcon({file: Gio.File.new_for_path(path)}) : null);
        };

        file.query_info_async('thumbnail::path,thumbnail::is-valid', Gio.FileQueryInfoFlags.NONE,
            GLib.PRIORITY_DEFAULT, token, (_file, result) => {
                let path;
                try {
                    const info = file.query_info_finish(result);
                    if (info.get_attribute_boolean('thumbnail::is-valid'))
                        path = info.get_attribute_byte_string('thumbnail::path');
                } catch {
                    // Thumbnail metadata is optional.
                }
                if (token.is_cancelled())
                    return;
                if (path) {
                    finish(path);
                    return;
                }
                const uri = file.get_uri();
                const ready = () => {
                    const hash = GLib.compute_checksum_for_string(GLib.ChecksumType.MD5, uri, -1);
                    finish(GLib.build_filenamev([GLib.get_user_cache_dir(), 'thumbnails', 'large', `${hash}.png`]));
                };
                let handle;
                const early = new Set();
                bus = Gio.DBus.session;
                subscription = bus.signal_subscribe(THUMBNAILER, THUMBNAILER, 'Ready', THUMBNAILER_PATH,
                    null, Gio.DBusSignalFlags.NONE, (_bus, _sender, _path, _iface, _signal, parameters) => {
                        const [id, uris] = parameters.deep_unpack();
                        if (!uris.includes(uri))
                            return;
                        if (handle === id)
                            ready();
                        else if (handle === undefined)
                            early.add(id);
                    });
                bus.call(THUMBNAILER, THUMBNAILER_PATH, THUMBNAILER, 'Queue',
                    new GLib.Variant('(asasssu)', [[uri], [Gio.content_type_get_mime_type(contentType)], 'large', 'default', 0]),
                    new GLib.VariantType('(u)'), Gio.DBusCallFlags.NONE, THUMBNAIL_TIMEOUT, token, (connection, reply) => {
                        try {
                            [handle] = connection.call_finish(reply).deep_unpack();
                            if (early.has(handle))
                                ready();
                            early.clear();
                        } catch {
                            finish();
                        }
                    });
            });
        return () => finish();
    }

    _action(record, action) {
        if (action === 'always-accept') {
            if (record.state !== 'offer' || record.userCanceled || !record.info.linked || !record.info.deviceId || record.trusting)
                return;
            record.trusting = true;
            this._phones.setQuickShareTrusted(record.info.deviceId, true).then(ok => {
                record.trusting = false;
                if (ok && !record.finished && this._transfers.get(record.id) === record)
                    this._action(record, 'accept');
            });
        } else if (action === 'accept' || action === 'decline') {
            if (record.state !== 'offer' || record.userCanceled)
                return;
            const accept = action === 'accept';
            if (accept)
                this._transfer(record.id, 'transferring', {});
            else {
                record.userCanceled = true;
                this._syncReceive();
            }
            this._service.answer(record.id, accept).then(ok => {
                if (this._transfers.get(record.id) === record && !ok && !record.finished && (!accept || !record.userCanceled))
                    this._transfer(record.id, 'failed', {});
            });
        } else if (action === 'cancel') {
            this._cancelReceive(record);
        } else if (action === 'dismiss' && record.inPanel) {
            this._clearReceiveResult(record);
            this._clearReceiveTimeout();
            this._syncReceive();
        } else if (action === 'copy') {
            St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, record.info.text ?? '');
        } else if (action === 'show') {
            const paths = record.info.paths ?? [];
            if (paths.length) {
                if (record.inPanel) {
                    this._clearReceiveResults();
                    this._syncReceive();
                }
                const uris = paths.map(path => Gio.File.new_for_path(path).get_uri());
                const token = this._cancellable;
                Gio.DBus.session.call('org.freedesktop.FileManager1', '/org/freedesktop/FileManager1',
                    'org.freedesktop.FileManager1', 'ShowItems', new GLib.Variant('(ass)', [uris, '']),
                    null, Gio.DBusCallFlags.NONE, -1, token, (bus, result) => {
                        try { bus.call_finish(result); } catch {
                            if (this._enabled && !token.is_cancelled())
                                this._openUri(Gio.File.new_for_path(paths[0]).get_parent().get_uri());
                        }
                    });
            }
        } else if (action === 'open' && record.info.paths?.length === 1 &&
            canOpenQuickShareFile(this._receivedContentType(record.info))) {
            if (record.inPanel) {
                this._clearReceiveResults();
                this._syncReceive();
            }
            this._openUri(Gio.File.new_for_path(record.info.paths[0]).get_uri());
        } else if (action === 'link' && canOpenQuickShareLink(record.info.text)) {
            this._openUri(record.info.text);
        }
    }

    _cancelReceive(record) {
        if (record?.state !== 'transferring' || record.userCanceled)
            return;
        record.userCanceled = true;
        this._service.cancelTransfer(record.id).then(ok => {
            if (this._transfers.get(record.id) === record && !ok && !record.finished)
                this._transfer(record.id, 'canceled', {});
        });
    }

    _openUri(uri) {
        try { Gio.AppInfo.launch_default_for_uri(uri, global.create_app_launch_context(0, -1)); } catch {
            // Launch errors can contain received paths or text; keep them private.
        }
    }

    disable() {
        if (!this._enabled)
            return;
        this._enabled = false;
        this._clipboardRequest = null;
        try {
            cancelQuickSettingsOpen(this);
            this._unregisterToteDownloadPublisher();
            this._unregisterToteDownloadPublisher = null;
            publishToteDownloads('swoop-share', []);
            this._nearbyChip?.destroy(false);
            this._restoreWifiFilter?.();
            setQuickShareEntry(null);
            this._dbus?.unexport();
            this._dbus = null;
            this._syncFiles(false);
            Main.overview.disconnectObject(this);
            Main.layoutManager.disconnectObject(this);
            Main.sessionMode.disconnectObject(this);
            global.display.disconnectObject(this);
            global.stage.disconnectObject(this);
            if (this._rightBoxDestroyId)
                Main.panel._rightBox.disconnect(this._rightBoxDestroyId);
            this._rightBoxDestroyId = 0;
            this._cancelReceiveRestore(true);
            this._endPanels();
            this._disconnectChooserWindow();
            this._chooser?.force_exit();
            this._chooser = null;
            this._cancellable?.cancel();
            this._notificationSettings?.disconnectObject(this);
            this._settings?.disconnectObject(this);
            this._phones?.disconnectObject(this);
        } finally {
            this._service?.disconnectObject(this);
            this._service?.disable(!this._settings.get_boolean('quick-share-enabled'));
        }
        this._phones?.disable();
        this._phones = null;
        for (const record of this._transfers.values())
            record.stopThumbnail?.();
        this._notificationSource?.destroy();
        this._notificationSource = null;
        this._transfers.clear();
        this._targets.clear();
        this._tileMenu?.destroy();
        this._tile?.destroy();
        this._indicator?.destroy();
        this._service = this._settings = this._gicon = this._cancellable = null;
        this._notificationSettings = this._soundSettings = null;
    }
}
