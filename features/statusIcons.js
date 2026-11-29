import GLib from 'gi://GLib';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {acquireOutputIcons} from '../lib/audioIcons.js';

export class StatusIconsFeature {
    constructor(extension, settings) {
        this._extension = extension;
        this._settings = settings;
    }

    enable() {
        this._actors = new Set();
        this._deadActors = new WeakSet();
        this._actorOwner = {};
        this._signal = this._settings.connect('changed::status-icons-hide-volume', () => this._sync());
        let tries = 0;
        if (!this._sync()) {
            this._retryId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 500, () => {
                if (this._sync() || ++tries >= 20) {
                    this._retryId = 0;
                    return GLib.SOURCE_REMOVE;
                }
                return GLib.SOURCE_CONTINUE;
            });
        }
    }

    _watchActors(...actors) {
        for (const actor of actors) {
            if (!actor || this._actors.has(actor) || this._deadActors.has(actor))
                continue;
            this._actors.add(actor);
            actor.connectObject('destroy', () => {
                this._deadActors.add(actor);
                this._actors.delete(actor);
            }, this._actorOwner);
        }
    }

    _alive(actor) {
        return !!actor && !this._deadActors.has(actor);
    }

    _sync() {
        const qs = Main.panel.statusArea.quickSettings;
        if (qs?._indicators && this._deadActors.has(qs._indicators))
            return true;
        if (qs?._indicators && !this._indicators) {
            this._indicators = qs._indicators;
            this._watchActors(this._indicators);
            this._indicators.add_style_class_name('andromeda-status-indicators');
        }
        if (qs?._network && !this._network)
            this._patchNetwork(qs._network);
        if (qs?._powerProfiles && !this._powerIndicator)
            this._patchPowerProfiles(qs._powerProfiles);
        if (!qs?._volumeOutput || !qs._volumeOutput.get_parent() && !this._hidden)
            return false;
        if (!this._releaseOutputIcons)
            this._releaseOutputIcons = acquireOutputIcons(qs._volumeOutput._output);
        if (this._settings.get_boolean('status-icons-hide-volume')) {
            if (!this._hidden && qs._volumeOutput.get_parent() === qs._indicators) {
                const children = qs._indicators.get_children();
                const index = children.indexOf(qs._volumeOutput);
                this._hidden = {actor: qs._volumeOutput, parent: qs._indicators,
                    index, following: children.slice(index + 1)};
                this._watchActors(qs._volumeOutput, ...this._hidden.following);
                qs._indicators.remove_child(qs._volumeOutput);
            }
        } else {
            this._restore();
        }
        return true;
    }

    // GNOME hides the network icon while nothing is connected; show a "no network" icon instead.
    _patchNetwork(network) {
        this._network = network;
        this._watchActors(network, network._wirelessToggle, network._primaryIndicator);
        const feature = this;
        network._updateIcon = function () {
            Object.getPrototypeOf(this)._updateIcon.call(this);
            feature._syncNetwork();
        };
        network._wirelessToggle.connectObject('notify::visible', () => this._syncNetwork(), this);
        this._syncNetwork();
    }

    _syncNetwork() {
        const network = this._network;
        if (!this._alive(network) || !this._alive(network._wirelessToggle) || !this._alive(network._primaryIndicator))
            return;
        const client = network._client;
        if (!client)
            return;
        if (!this._client) {
            this._client = client;
            client.connectObject('notify::wireless-enabled', () => this._syncNetwork(), this);
        }
        const indicator = network._primaryIndicator;
        if (network._primaryIndicatorBinding.source || indicator.visible && this._offlineIcon !== indicator.icon_name)
            return;
        if (!network._wirelessToggle.visible)
            this._offlineIcon = 'network-offline-symbolic';
        else if (!client.wireless_enabled)
            this._offlineIcon = 'network-wireless-disabled-symbolic';
        else
            this._offlineIcon = 'network-wireless-offline-symbolic';
        indicator.icon_name = this._offlineIcon;
        indicator.visible = true;
    }

    // GNOME shows the profile's icon in the top bar whenever it isn't Balanced. The battery
    // already marks power saver with a plus, like Android, so the leaf stays out.
    _patchPowerProfiles(indicator) {
        this._powerIndicator = indicator._indicator;
        this._powerToggle = indicator._powerProfilesToggle;
        this._watchActors(this._powerIndicator, this._powerToggle);
        // Performance still shows, so switching to it from power saver brings the icon back.
        const sync = () => {
            if (!this._alive(this._powerToggle) || !this._alive(this._powerIndicator))
                return;
            const visible = this._powerToggle.checked &&
                this._powerIndicator.icon_name !== 'power-profile-power-saver-symbolic';
            if (this._powerIndicator.visible !== visible)
                this._powerIndicator.visible = visible;
        };
        this._powerIndicator.connectObject('notify::visible', sync, 'notify::icon-name', sync, this);
        sync();
    }

    _unpatchPowerProfiles() {
        if (this._alive(this._powerIndicator)) {
            this._powerIndicator.disconnectObject(this);
            // GNOME binds the icon's visibility to the toggle being checked.
            if (this._alive(this._powerToggle))
                this._powerIndicator.visible = this._powerToggle.checked;
        }
        this._powerIndicator = null;
        this._powerToggle = null;
    }

    _unpatchNetwork() {
        const network = this._network;
        if (!network)
            return;
        if (this._alive(network)) {
            delete network._updateIcon;
            if (this._alive(network._wirelessToggle))
                network._wirelessToggle.disconnectObject(this);
        }
        this._client?.disconnectObject(this);
        if (this._alive(network) && this._alive(network._wirelessToggle) &&
            this._alive(network._primaryIndicator) && network._client)
            network._updateIcon();
        this._network = null;
        this._client = null;
        this._offlineIcon = null;
    }

    _restore() {
        if (!this._hidden)
            return;
        const {actor, parent, index, following} = this._hidden;
        if (this._alive(actor) && this._alive(parent) && !actor.get_parent()) {
            // Another feature may also have removed an earlier indicator.
            const children = parent.get_children();
            const next = following.find(child => this._alive(child) && child.get_parent() === parent);
            parent.insert_child_at_index(actor, next ? children.indexOf(next) : Math.min(index, children.length));
        }
        this._hidden = null;
    }

    disable() {
        if (this._retryId)
            GLib.source_remove(this._retryId);
        this._retryId = 0;
        this._settings.disconnect(this._signal);
        this._releaseOutputIcons?.();
        this._releaseOutputIcons = null;
        this._restore();
        if (this._alive(this._indicators))
            this._indicators.remove_style_class_name('andromeda-status-indicators');
        this._indicators = null;
        this._unpatchNetwork();
        this._unpatchPowerProfiles();
        for (const actor of this._actors) {
            actor.disconnectObject(this);
            actor.disconnectObject(this._actorOwner);
        }
        this._actors.clear();
        this._signal = 0;
        this._settings = null;
        this._extension = null;
    }
}
