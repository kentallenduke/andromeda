import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import NM from 'gi://NM';
import Pango from 'gi://Pango';
import Polkit from 'gi://Polkit';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {addDialogShadow, removeDialogShadow} from '../lib/softShadow.js';
import * as ModalDialog from 'resource:///org/gnome/shell/ui/modalDialog.js';
import * as Dialog from 'resource:///org/gnome/shell/ui/dialog.js';
import * as ShellEntry from 'resource:///org/gnome/shell/ui/shellEntry.js';
import {Component as NetworkAgent} from 'resource:///org/gnome/shell/ui/components/networkAgent.js';
import {CheckBox} from 'resource:///org/gnome/shell/ui/checkBox.js';

import {setWifiDialogFeature} from '../lib/wifiDialogBridge.js';
import {setLabelLineHeight} from '../lib/textLayout.js';

const TYPES = NM.UtilsSecurityType;

export function validPassword(type, text) {
    if (type === TYPES.SAE)
        return text.length > 0;
    if (type === TYPES.STATIC_WEP)
        return [5, 13].includes(text.length) || /^(?:[\da-f]{10}|[\da-f]{26})$/i.test(text);
    return text.length >= 8 && text.length <= 63 || /^[\da-f]{64}$/i.test(text);
}

const WifiDialog = GObject.registerClass(
class WifiDialog extends ModalDialog.ModalDialog {
    _init(network, connect) {
        super._init({styleClass: 'andromeda-wifi-dialog'});
        addDialogShadow(this.dialogLayout._dialog);
        this._content = new Dialog.MessageDialogContent({title: network.name,
            description: network._securityType === TYPES.STATIC_WEP
                ? 'Enter the WEP key for this network.' : 'Enter the password for this network.'});
        this.contentLayout.add_child(this._content);
        decorateContent(this, this._content);
        this._entry = new St.PasswordEntry({style_class: 'prompt-dialog-password-entry',
            hint_text: 'Password', show_peek_icon: false, can_focus: true, x_expand: true});
        ShellEntry.addContextMenu(this._entry);
        this._content.add_child(this._entry);
        const show = new CheckBox('Show password');
        show._box.y_align = Clutter.ActorAlign.CENTER;
        show.connect('clicked', () => { this._entry.password_visible = show.checked; });
        this._content.add_child(show);
        this._content.add_child(new ShellEntry.CapsLockWarning());
        const submit = () => {
            if (!validPassword(network._securityType, this._entry.text))
                return;
            const password = this._entry.text;
            this._entry.text = '';
            this.close();
            connect(password);
        };
        this.setButtons([{label: 'Cancel', action: () => this.close(), key: Clutter.KEY_Escape},
            {label: 'Connect', action: submit, default: true}]);
        this._connectButton = this.buttonLayout.get_last_child();
        this._entry.clutter_text.connect('text-changed', () => {
            const valid = validPassword(network._securityType, this._entry.text);
            this._connectButton.reactive = valid;
            this._connectButton.can_focus = valid;
            this._connectButton.opacity = valid ? 255 : Math.round(255 * 0.38);
        });
        this._entry.clutter_text.connect('activate', submit);
        this._connectButton.reactive = false;
        this._connectButton.can_focus = false;
        this._connectButton.opacity = Math.round(255 * 0.38);
        this.buttonLayout.layout_manager.homogeneous = false;
        this.buttonLayout.layout_manager.spacing = 8;
        this.buttonLayout.x_align = Clutter.ActorAlign.END;
        for (const button of this.buttonLayout.get_children())
            button.x_expand = false;
        this.setInitialKeyFocus(this._entry);
    }
});

function decorateContent(dialog, content) {
    const icon = new St.Icon({icon_name: 'network-wireless-encrypted-symbolic',
        style_class: 'andromeda-wifi-icon', icon_size: 24, x_align: Clutter.ActorAlign.START});
    content.insert_child_at_index(icon, 0);
    const title = content._title.clutter_text;
    const ellipsize = title.ellipsize;
    title.ellipsize = Pango.EllipsizeMode.END;
    const clearTitle = setLabelLineHeight(content._title, 24, 32);
    const clearDescription = setLabelLineHeight(content._description, 14, 20);
    const lightbox = dialog._lightbox;
    lightbox._radialEffect = false;
    lightbox._fadeFactor = 0.38;
    lightbox.style = 'background-color: black;';
    const effect = lightbox.get_effect('radial');
    if (effect)
        effect.enabled = false;
    return () => {
        icon.destroy();
        clearTitle();
        clearDescription();
        title.ellipsize = ellipsize;
    };
}

export class WifiDialogFeature {
    constructor() {
        this._decorated = new Map();
        this._feedback = new Set();
        this._pending = 0;
        this._dialog = null;
    }

    enable() {
        setWifiDialogFeature(this);
        this._cancellable = new Gio.Cancellable();
        this._original = null;
        if (typeof NetworkAgent.prototype._handleRequest !== 'function')
            return;
        this._original = NetworkAgent.prototype._handleRequest;
        const feature = this;
        NetworkAgent.prototype._handleRequest = function (id, connection, settingName, hints, flags) {
            const result = feature._original.call(this, id, connection, settingName, hints, flags);
            if (settingName === '802-11-wireless-security' && !connection.get_setting_802_1x())
                feature._decorate(this._dialogs[id], connection, flags);
            return result;
        };
    }

    openNetwork(network) {
        if (this._pending)
            GLib.source_remove(this._pending);
        this._dialog?.destroy();
        const menu = Main.panel.statusArea.quickSettings.menu;
        const layout = Main.layoutManager;
        const monitor = menu.sourceActor && layout.findMonitorForActor(menu.sourceActor);
        menu.close();
        // Wait through the stock close animation before touching modal actors.
        this._pending = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 50, () => {
            if (menu.actor.visible)
                return GLib.SOURCE_CONTINUE;
            this._pending = 0;
            const dialog = new WifiDialog(network, password => this._connect(network, password));
            this._dialog = dialog;
            dialog.connect('destroy', () => {
                if (this._dialog === dialog)
                    this._dialog = null;
            });
            if (!dialog.open())
                dialog.destroy();
            else if (layout.monitors.includes(monitor))
                dialog._monitorConstraint.index = monitor.index;
            return GLib.SOURCE_REMOVE;
        });
        return true;
    }

    async _connect(network, password) {
        const cancellable = this._cancellable;
        try {
            const permission = await Polkit.Permission.new(
                'org.freedesktop.NetworkManager.settings.modify.system', null, cancellable);
            if (cancellable.is_cancelled())
                return;
            const connection = new NM.SimpleConnection();
            const userOnly = !permission?.get_allowed();
            if (userOnly) {
                const setting = new NM.SettingConnection();
                setting.add_permission('user', GLib.get_user_name(), null);
                connection.add_setting(setting);
            }
            const security = new NM.SettingWirelessSecurity();
            const wep = network._securityType === TYPES.STATIC_WEP;
            security.key_mgmt = wep ? 'none' : network._securityType === TYPES.SAE ? 'sae' : 'wpa-psk';
            if (wep) {
                security.wep_key0 = password;
                security.wep_key_type = NM.WepKeyType.KEY;
            } else {
                security.psk = password;
            }
            security.set_secret_flags(wep ? 'wep-key0' : 'psk',
                userOnly ? NM.SettingSecretFlags.AGENT_OWNED : NM.SettingSecretFlags.NONE);
            connection.add_setting(security);
            // GNOME 51 stores APs in a Set, rather than an indexed array.
            const [ap] = [...network._accessPoints].sort((a, b) => b.strength - a.strength);
            if (!ap)
                return;
            network._device.client.add_and_activate_connection_async(connection,
                network._device, ap.get_path(), cancellable, (client, result) => {
                    try {
                        client.add_and_activate_connection_finish(result);
                    } catch {
                        // NM's secret agent owns authentication retries; never log secrets.
                    }
                });
        } catch {
            if (!cancellable.is_cancelled())
                Main.notify('Wi-Fi', 'Unable to start the connection. Try again.');
        } finally {
            password = null;
        }
    }

    _decorate(dialog, connection, flags) {
        if (!dialog || this._decorated.has(dialog))
            return;
        const content = dialog.contentLayout.get_first_child();
        const saved = {title: content.title, description: content.description,
            radial: dialog._lightbox._radialEffect, fade: dialog._lightbox._fadeFactor,
            style: dialog._lightbox.style, effect: dialog._lightbox.get_effect('radial')?.enabled};
        saved.properties = [];
        const set = (actor, property, value) => {
            saved.properties.push([actor, property, actor[property]]);
            actor[property] = value;
        };
        set(dialog.buttonLayout.layout_manager, 'homogeneous', false);
        set(dialog.buttonLayout.layout_manager, 'spacing', 8);
        set(dialog.buttonLayout, 'x_align', Clutter.ActorAlign.END);
        for (const button of dialog.buttonLayout.get_children())
            set(button, 'x_expand', false);
        saved.checks = [];
        for (const secret of dialog._content.secrets) {
            if (!secret.password)
                continue;
            set(secret.entry, 'show_peek_icon', false);
            set(secret.entry, 'x_align', Clutter.ActorAlign.FILL);
            set(secret.entry, 'x_expand', true);
            set(secret.entry, 'password_visible', false);
            const check = new CheckBox('Show password');
            check._box.y_align = Clutter.ActorAlign.CENTER;
            check.connect('clicked', () => { secret.entry.password_visible = check.checked; });
            content.insert_child_at_index(check, content.get_children().indexOf(secret.entry) + 1);
            saved.checks.push(check);
        }
        const button = dialog._okButton.button;
        set(button, 'opacity', button.reactive ? 255 : Math.round(255 * 0.38));
        button.connectObject('notify::reactive', () => {
            button.opacity = button.reactive ? 255 : Math.round(255 * 0.38);
        }, this);
        saved.button = button;
        saved.clearContent = decorateContent(dialog, content);
        saved.content = content;
        content.title = NM.utils_ssid_to_utf8(connection.get_setting_wireless().get_ssid().get_data());
        content.description = flags & NM.SecretAgentGetSecretsFlags.REQUEST_NEW
            ? 'Wrong password. Try again.' : connection.get_setting_wireless_security()?.key_mgmt === 'none'
                ? 'Enter the WEP key for this network.' : 'Enter the password for this network.';
        dialog.dialogLayout._dialog.add_style_class_name('andromeda-wifi-dialog');
        addDialogShadow(dialog.dialogLayout._dialog);
        if (dialog._lightbox.visible)
            dialog._lightbox.lightOn();
        this._decorated.set(dialog, saved);
        dialog.connectObject('destroy', () => this._decorated.delete(dialog), this);
    }

    disable() {
        setWifiDialogFeature(null);
        for (const clear of this._feedback)
            clear();
        this._feedback.clear();
        this._cancellable.cancel();
        if (this._pending)
            GLib.source_remove(this._pending);
        this._pending = 0;
        this._dialog?.destroy();
        this._dialog = null;
        if (this._original)
            NetworkAgent.prototype._handleRequest = this._original;
        for (const [dialog, saved] of this._decorated) {
            dialog.disconnectObject(this);
            removeDialogShadow(dialog.dialogLayout._dialog);
            dialog.dialogLayout._dialog.remove_style_class_name('andromeda-wifi-dialog');
            saved.button.disconnectObject(this);
            for (const check of saved.checks)
                check.destroy();
            for (const [actor, property, value] of saved.properties)
                actor[property] = value;
            saved.clearContent();
            saved.content.title = saved.title;
            saved.content.description = saved.description;
            dialog._lightbox._radialEffect = saved.radial;
            dialog._lightbox._fadeFactor = saved.fade;
            dialog._lightbox.style = saved.style;
            const effect = dialog._lightbox.get_effect('radial');
            if (effect)
                effect.enabled = saved.effect;
            if (dialog._lightbox.visible)
                dialog._lightbox.lightOn();
        }
        this._decorated.clear();
    }
}
