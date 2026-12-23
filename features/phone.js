import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';

import {setGlancePhones} from '../lib/glanceShell.js';
import {isUserSession} from '../lib/sessionMode.js';
import {PhoneDevices} from '../lib/phoneDevices.js';
import {PhoneDrives} from '../lib/phoneDrives.js';
import {PhonePairing, phoneView, pairingNotification} from '../lib/phoneState.js';
import {PhonePanel} from './phone/panel.js';
import {PhoneService} from '../lib/phoneService.js';
import {PhoneNotifications} from './phone/notifications.js';
import {markUsed} from '../lib/tipsUsage.js';

// Consumers use devices.list, status, pairing and changed. No
// daemon modules or D-Bus details need to enter the pill, panel or preferences.
// status.state: off, checking, missing, conflict, starting, running, failed.
// status.checks is phoneLinkStatus(); conflict is {name, busName} or null;
// error is the last activation/crash/installation error text or null.
export const PhoneFeature = GObject.registerClass({
    Signals: {changed: {}},
}, class PhoneFeature extends GObject.Object {
    _init(extension) {
        super._init();
        this._extension = extension;
        this.devices = null;
        this._service = null;
    }

    get status() {
        return this._service?.status ?? {state: 'off', checks: null, conflict: null, error: null};
    }

    enable() {
        this._enabled = true;
        this._pairing = new PhonePairing();
        this._settings = this._extension._settings;
        this._panel = new PhonePanel(this);
        Main.sessionMode.connectObject('updated', () => this._sessionChanged(), this);
        this._notifications = new PhoneNotifications(this._settings);
        this._notifications.panelShowsPairing = () => this.panelOpen;
        this._notifications.buzzPhonePills = () => this._buzzPills();
        this._notifications.expandPhoneStack = notification => this._extension._features.get('notifications')?.expandPhoneStack(notification);
        this._notifications.enable();
        this.devices = new PhoneDevices();
        const glanceSignal = this.connect('changed', () => {
            const phones = this._settings.get_boolean('phone-enabled') ? this.devices.list
                .map(({id, type, paired, connected, battery}) => ({id, type, paired, connected, battery})) : [];
            setGlancePhones(phones);
        });
        this._stopGlancePhones = () => {
            this.disconnect(glanceSignal);
            setGlancePhones([]);
        };
        this._drives = new PhoneDrives(this.devices, this._settings);
        this._service = new PhoneService(this._extension.path);
        let paired = false;
        this._deviceSignal = this.devices.connect('changed', () => {
            if (!paired && this.devices.list.some(device => device.paired)) {
                markUsed(this._settings, 'phone-link');
                paired = true;
            }
            this._changed();
        });
        this._serviceSignal = this._service.connect('changed', () => this._changed());
        this._settings.connectObject('changed::phone-files-enabled', () => this._changed(), this);
        const devices = this.devices;
        devices.enable().catch(error => {
            if (this.devices === devices)
                console.warn(`andromeda: Phone Link devices: ${error.message}`);
        });
        this._service.enable();
        this._extension._features.get('notifications')?.setPhoneFeature(this);
        this._sessionChanged();
    }

    get pairing() {
        const pending = this._pairing?.pending;
        const device = this.devices?.list.find(item => item.pairing && (!pending || item.id === pending.id));
        // A property update can arrive before the queued UI update.
        return device ? {id: device.id, name: device.name, key: device.pairing.key,
            incoming: device.pairing.state === 'incoming'} : pending ?? null;
    }
    get computerName() { return this.devices?.computerName || GLib.get_host_name(); }
    get view() {
        return phoneView({status: this.status, devices: this.devices?.list ?? [],
            pairing: this.pairing, selectedId: this.selectedId});
    }
    get panelOpen() { return this._panel?.isOpen ?? false; }

    _changed() {
        if (!this._enabled)
            return;
        this.devices?.setFilesEnabled?.(this.status.state === 'running' && this._settings.get_boolean('phone-files-enabled'),
            isUserSession(Main.sessionMode));
        // Only protocol work needs every intermediate snapshot. Discovery-only
        // bursts read their full UI state once when the idle drains.
        const devices = this._pairing.pending ? this.devices?.list ?? [] : [];
        const completed = this._pairing.sync(devices);
        if (completed)
            this._pairingFinished(completed);
        if (!isUserSession(Main.sessionMode) || this._uiIdle)
            return;
        const source = this._uiIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            if (this._uiIdle !== source)
                return GLib.SOURCE_REMOVE;
            this._uiIdle = 0;
            if (this._enabled && isUserSession(Main.sessionMode)) {
                this._panel?.render();
                this._syncPills();
                this.emit('changed');
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    _cancelUi() {
        if (this._uiIdle)
            GLib.source_remove(this._uiIdle);
        this._uiIdle = 0;
    }

    _sessionChanged() {
        if (!this._enabled)
            return;
        if (!isUserSession(Main.sessionMode)) {
            this._drives?.disable();
            this._cancelUi();
            this.close(false);
            // Visibility and notification consumers must observe locking immediately.
            this.emit('changed');
        }
        this._changed();
        if (isUserSession(Main.sessionMode))
            this._drives?.enable();
    }

    _syncPills() {
        const taskbar = this._extension._features.get('taskbar');
        for (const bar of taskbar?._bars ?? [])
            bar.syncPhone();
        taskbar?.syncVisibility();
    }

    _buzzPills() {
        const taskbar = this._extension._features.get('taskbar');
        let played = false;
        for (const bar of taskbar?._bars ?? [])
            played = bar.buzzPhone() || played;
        return played;
    }

    toggle(button) {
        if (this.panelOpen && this._panel.button === button)
            this.close();
        else
            this.open(button);
    }

    open(button = null) {
        if (!this._enabled || !isUserSession(Main.sessionMode))
            return;
        button ??= this._extension._features.get('taskbar')?._bars.find(bar => bar.visible)?.phone;
        if (!button?.mapped)
            return;
        this._extension._features.get('taskbar')?.closeMenus();
        this._service.recheck();
        if (this.status.state === 'running' && !this.view.paired.length)
            this.devices.refresh();
        this._extension._features.get('app-drawer')?.close(false);
        this._extension._features.get('taskbar')?.hideTooltip();
        this._panel.open(button);
        this._notifications?.hidePairRequests();
        this._syncPills();
    }

    openForTips() {
        if (!this.panelOpen)
            this.open();
        return this.panelOpen;
    }

    close(animate = true) {
        this._panel?.close(animate);
        this._syncPills();
    }

    pair(id) {
        const device = this.devices.list.find(item => item.id === id);
        if (!device || device.paired || this.pairing)
            return;
        this._pairing.start(device);
        const pending = this._pairing.pending;
        if (!this.devices.pair(id, () => {
            if (!this._enabled || this._pairing.pending !== pending)
                return;
            this._pairing.cancel();
            this._changed();
        }))
            this._pairing.cancel();
        this._changed();
    }

    cancelPair(id = this._pairing?.pending?.id, key) {
        if (!id || !this.devices)
            return;
        if (this._pairing?.pending?.id === id)
            this._pairing.cancel();
        if (key)
            this.devices.cancelPair(id, null, key);
        else if (this.devices.list.find(item => item.id === id)?.pairing?.state !== 'incoming')
            this.devices.cancelPair(id);
        this._changed();
    }

    _source() {
        if (!this._notificationSource) {
            const source = new MessageTray.Source({title: 'Phone Link',
                icon: new Gio.FileIcon({file: Gio.File.new_for_path(`${this._extension.path}/icons/phone-symbolic.svg`)})});
            source.connectObject('destroy', () => {
                if (this._notificationSource === source)
                    this._notificationSource = null;
            }, this);
            Main.messageTray.add(source);
            this._notificationSource = source;
        }
        return this._notificationSource;
    }

    _pairingFinished({id, name, result}) {
        const decision = pairingNotification(result, this.panelOpen);
        if (!decision)
            return;
        const source = this._source();
        const notification = new MessageTray.Notification({source, title: decision.title,
            body: decision.body ?? `${name} is connected`});
        notification.addAction(decision.action, () => {
            if (!this._enabled || this._notificationSource !== source)
                return;
            this.open();
            if (result !== 'accepted')
                this.pair(id);
        });
        source.addNotification(notification);
    }

    openPreferences() {
        this._settings.set_string('prefs-initial-page', 'phone');
        this.close();
        this._extension.openPreferences();
    }

    get canSendFiles() {
        return this._extension._features.get('quick-share')?.canSendToPhone ?? false;
    }

    sendFiles(id) {
        const source = this._panel.button;
        this.close();
        this._extension._features.get('quick-share')?.sendToPhone(id, source);
    }

    async browseFiles(id) {
        const devices = this.devices;
        if (devices?.list.find(device => device.id === id)?.mounting)
            return;
        const uri = await devices?.mount(id);
        const device = devices?.list.find(item => item.id === id);
        if (uri && device?.connected && device.paired && device.mountUri === uri &&
            this._enabled && this.devices === devices && isUserSession(Main.sessionMode))
            this._openUri(uri);
    }

    _openUri(uri) {
        Gio.AppInfo.launch_default_for_uri_async(uri, global.create_app_launch_context(0, -1), null,
            (_source, result) => {
                try { Gio.AppInfo.launch_default_for_uri_finish(result); } catch {
                    console.warn('andromeda: Phone Link could not open Files');
                }
            });
    }

    restart() {
        this._service?.restart();
    }

    quitKdeConnect() {
        return this._service?.quitKdeConnect();
    }

    disable() {
        this._enabled = false;
        this._stopGlancePhones?.();
        this._stopGlancePhones = null;
        this._cancelUi();
        this._drives?.disable();
        this._drives = null;
        this._extension._features.get('notifications')?.setPhoneFeature(null);
        Main.sessionMode.disconnectObject(this);
        this._settings.disconnectObject(this);
        this._panel?.destroy();
        this._panel = null;
        this._notificationSource?.destroy();
        this._notificationSource = null;
        this._pairing?.cancel();
        this._syncPills();
        this._service?.disconnect(this._serviceSignal);
        this._service?.disable(this._extension.disablingExtension ||
            !this._extension._settings.get_boolean('phone-enabled'));
        this._service = null;
        this.devices?.disconnect(this._deviceSignal);
        this.devices?.disable();
        this.devices = null;
        this._notifications?.disable();
        this._notifications = null;
    }
});
