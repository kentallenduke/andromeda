import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {acquireOutputIcons, outputHeadphoneKind} from '../lib/audioIcons.js';
import {AXB35_POWER_UUID, placeInStatusArea} from '../lib/panelOrder.js';
import {addSoftShadow} from '../lib/softShadow.js';
import {statusBoxGap, visibleStatusLeaves} from '../lib/statusIconGaps.js';
import {loadStatusIconRenderer, measureStatusSvg, NO_ICON_INK_INSETS} from '../lib/statusIconInk.js';

export class StatusIconsFeature {
    constructor(extension, settings) {
        this._extension = extension;
        this._settings = settings;
    }

    enable() {
        this._actors = new Set();
        this._deadActors = new WeakSet();
        this._actorOwner = {};
        this._signal = this._settings.connect('changed::status-icons-hide-volume', () => {
            this._refreshVolumeIndicator();
            this._syncVolumeIcon();
        });
        this._companionSession = Main.sessionMode;
        this._companionSession.connectObject('updated', () => this._watchCompanion(), this);
        this._watchCompanion();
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
            this._startGaps();
        }
        if (qs?._network && !this._network)
            this._patchNetwork(qs._network);
        if (qs?._bluetooth?._indicator && !this._bluetoothIndicator)
            this._patchBluetooth(qs._bluetooth._indicator);
        if (qs?._powerProfiles && !this._powerIndicator)
            this._patchPowerProfiles(qs._powerProfiles);
        if (!qs?._volumeOutput?.get_parent())
            return false;
        this._patchVolume(qs._volumeOutput);
        return true;
    }

    _patchVolume(volume) {
        this._volumeOutput = volume;
        const {_output: output, _indicator: indicator} = volume;
        this._watchActors(volume, output, indicator);
        this._releaseOutputIcons = acquireOutputIcons(output);
        const sync = () => this._syncVolumeIcon();
        output.connectObject('stream-updated', sync, GObject.ConnectFlags.AFTER, this);
        sync();
    }

    _refreshVolumeIndicator() {
        const {_output: output, _indicator: indicator} = this._volumeOutput ?? {};
        if (!this._alive(output) || !this._alive(indicator))
            return;
        const icon = output.getIcon();
        if (icon)
            indicator.icon_name = icon;
        indicator.visible = icon !== null;
    }

    _syncVolumeIcon() {
        const {_output: output, _indicator: indicator} = this._volumeOutput ?? {};
        if (!this._alive(output) || !this._alive(indicator))
            return;
        const hide = this._settings.get_boolean('status-icons-hide-volume');
        const headphone = hide ? outputHeadphoneKind(output) : null;
        if (headphone) {
            indicator.icon_name = headphone;
            indicator.visible = true;
        }
        this._hideVolume = hide && !headphone;
        if (this._volumeLater || this._hideVolume === !!this._hidden)
            return;
        this._volumeLater = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._volumeLater = 0;
            this._syncVolumePosition();
            return GLib.SOURCE_REMOVE;
        });
    }

    _syncVolumePosition() {
        if (!this._hideVolume) {
            this._restore();
            return;
        }
        const actor = this._volumeOutput;
        const parent = this._indicators;
        if (this._hidden || !this._alive(actor) || !this._alive(parent) || actor.get_parent() !== parent)
            return;
        const children = parent.get_children();
        const index = children.indexOf(actor);
        this._hidden = {actor, parent, index, following: children.slice(index + 1)};
        this._watchActors(...this._hidden.following);
        parent.remove_child(actor);
    }

    _startGaps() {
        this._gapActors = new Map();
        this._gapOwner = {};
        const cache = this._gapInk = new Map();
        this._gapTheme = St.IconTheme.new();
        this._gapTheme.add_resource_path('/org/gnome/shell/icons');
        this._gapContext = St.ThemeContext.get_for_stage(global.stage);
        this._gapContext.connectObject('notify::scale-factor', () => this._queueGaps(), this._gapOwner);
        // Follow the Shell's theme invalidation. Icon lookup and rendering use our own path.
        St.TextureCache.get_default().connectObject('icon-theme-changed', () => {
            this._gapInk.clear();
            this._gapTheme.rescan_if_needed();
            this._queueGaps();
        }, this._gapOwner);
        loadStatusIconRenderer().then(Rsvg => {
            if (this._gapInk === cache) {
                this._rsvg = Rsvg;
                this._queueGaps();
            }
        });
        this._queueGaps();
    }

    _queueGaps() {
        if (!this._gapActors || this._gapLater)
            return;
        this._gapLater = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._gapLater = 0;
            this._syncGaps();
            return GLib.SOURCE_REMOVE;
        });
    }

    _gapTree(actor, seen) {
        seen.add(actor);
        const icon = actor instanceof St.Icon;
        const isLabel = actor instanceof St.Label;
        if (!this._gapActors.has(actor)) {
            const actors = this._gapActors;
            const queue = () => this._queueGaps();
            const signals = ['notify::visible', queue, 'notify::mapped', queue, 'destroy', () => {
                actors.delete(actor);
                queue();
            }];
            if (actor instanceof St.Widget)
                signals.push('style-changed', queue, 'notify::style', queue);
            if (icon) {
                signals.push('notify::gicon', queue, 'notify::fallback-gicon', queue, 'notify::icon-size', queue,
                    'resource-scale-changed', queue);
            } else if (!isLabel) {
                signals.push('child-added', queue, 'child-removed', queue, 'notify::text-direction', queue);
            }
            actor.connectObject(...signals, this._gapOwner);
            this._gapActors.set(actor, {});
        }

        const node = {actor, visible: actor.visible, isLabel};
        if (!icon && !isLabel) {
            const children = actor.get_children();
            if (children.length || actor instanceof St.BoxLayout || !(actor instanceof St.Widget)) {
                node.isPowerGroup = actor.has_style_class_name?.('power-status');
                if (actor.get_text_direction() === Clutter.TextDirection.RTL)
                    children.reverse();
                node.children = children.map(child => this._gapTree(child, seen));
            }
        }
        return node;
    }

    _measureGapLeaf(actor) {
        if (!(actor instanceof St.Icon) || !this._rsvg || !actor.get_stage())
            return {size: 0, ...NO_ICON_INK_INSETS};
        const node = actor.get_theme_node();
        const scale = this._gapContext.scale_factor;
        // St rounds the theme size in stage pixels before converting to logical pixels.
        const themedSize = Math.round(node.get_length('icon-size'));
        const size = actor.icon_size > 0 ? actor.icon_size : Math.trunc(themedSize / scale) || 48;
        const renderScale = Math.ceil(scale * actor.get_resource_scale());
        const style = node.get_icon_style();
        let flags = Clutter.get_default_text_direction() === Clutter.TextDirection.RTL
            ? St.IconLookupFlags.DIR_RTL : St.IconLookupFlags.DIR_LTR;
        if (style === St.IconStyle.SYMBOLIC)
            flags |= St.IconLookupFlags.FORCE_SYMBOLIC;
        else if (style === St.IconStyle.REGULAR)
            flags |= St.IconLookupFlags.FORCE_REGULAR;

        let file = null;
        for (const gicon of [actor.gicon, actor.fallback_gicon]) {
            if (gicon instanceof St.ImageContent || gicon instanceof Gio.EmblemedIcon)
                break;
            const info = gicon && this._gapTheme.lookup_by_gicon_for_scale(gicon, size, renderScale, flags);
            if (!info)
                continue;
            const name = info.get_filename();
            if (gicon instanceof Gio.FileIcon)
                file = gicon.get_file();
            else if (name?.startsWith('/org/gnome/shell/icons/') || name?.startsWith('/org/gtk/libgtk/icons/'))
                file = Gio.File.new_for_uri(`resource://${name}`);
            else if (name)
                file = Gio.File.new_for_path(name);
            break;
        }
        return {size, ...measureStatusSvg(this._rsvg, file, size, this._gapInk)};
    }

    _syncGaps() {
        const seen = new Set();
        const gaps = new Map();
        if (this._alive(this._indicators)) {
            let previous = null;
            for (const leaf of visibleStatusLeaves(this._gapTree(this._indicators, seen))) {
                const current = {...leaf, ...this._measureGapLeaf(leaf.actor)};
                gaps.set(leaf.actor, statusBoxGap(previous, current));
                previous = current;
            }
        }

        for (const [actor, state] of this._gapActors) {
            if (gaps.has(actor)) {
                const current = actor.get_style();
                if (current !== state.applied)
                    state.original = this._originalGapStyle(current, state);
                const original = state.original ?? '';
                // Ignore CSS comments when checking for a final semicolon.
                const base = original.replace(/\/\*[\s\S]*?\*\/|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'/gu,
                    token => token[0] === '/' ? '' : token).trimEnd();
                const separator = base && !base.endsWith(';') ? ';' : '';
                state.declaration = `margin-left: ${gaps.get(actor)}px !important;`;
                state.applied = original ? `${original}${separator} ${state.declaration}` : state.declaration;
                if (current !== state.applied)
                    actor.set_style(state.applied);
            } else {
                this._restoreGapStyle(actor, state);
            }
            if (!seen.has(actor) && this._gapActors.delete(actor))
                actor.disconnectObject(this._gapOwner);
        }
    }

    _originalGapStyle(current, {applied, original, declaration}) {
        if (current === applied)
            return original;
        if (!declaration || !current || current === original)
            return current;
        // Prefer the known insertion point if another extension appended to our style.
        const index = current.startsWith(applied) ? applied.length - declaration.length : current.lastIndexOf(declaration);
        if (index < 0)
            return current;
        const start = current[index - 1] === ' ' ? index - 1 : index;
        return current.slice(0, start) + current.slice(index + declaration.length);
    }

    _restoreGapStyle(actor, state) {
        if (state.applied === undefined)
            return;
        const current = actor.get_style();
        const original = this._originalGapStyle(current, state);
        state.applied = undefined;
        state.declaration = undefined;
        if (current !== original)
            actor.set_style(original);
    }

    _stopGaps() {
        const actors = this._gapActors;
        if (!actors)
            return;
        this._gapActors = null;
        if (this._gapLater)
            global.compositor.get_laters().remove(this._gapLater);
        this._gapLater = 0;
        this._gapContext.disconnectObject(this._gapOwner);
        St.TextureCache.get_default().disconnectObject(this._gapOwner);
        for (const [actor, state] of actors) {
            this._restoreGapStyle(actor, state);
            if (actors.delete(actor))
                actor.disconnectObject(this._gapOwner);
        }
        this._gapContext = null;
        this._gapOwner = null;
        this._gapTheme = null;
        this._gapInk = null;
        this._rsvg = null;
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

    _patchBluetooth(indicator) {
        this._bluetoothIndicator = indicator;
        this._watchActors(indicator);
        this._bluetoothIcon = new Gio.FileIcon({file: Gio.File.new_for_path(
            `${this._extension.path}/icons/andromeda-bluetooth-connected-symbolic.svg`)});
        indicator.gicon = this._bluetoothIcon;
    }

    _unpatchBluetooth() {
        const indicator = this._bluetoothIndicator;
        if (this._alive(indicator) && indicator.gicon?.equal(this._bluetoothIcon))
            indicator.icon_name = 'bluetooth-active-symbolic';
        this._bluetoothIndicator = null;
        this._bluetoothIcon = null;
    }

    _watchCompanion() {
        if (this._companionSession.currentMode !== 'user') {
            this._unwatchCompanion();
            this._syncPowerProfiles();
            return;
        }
        if (this._companionBox)
            return;
        this._companionBox = Main.panel._rightBox;
        const changed = (_box, child) => {
            if (child === Main.panel.statusArea[AXB35_POWER_UUID]?.container || child === this._companion?.container)
                this._queueCompanionSync();
        };
        this._companionBox.connectObject('child-added', changed, 'child-removed', changed, this);
        this._queueCompanionSync();
    }

    _queueCompanionSync() {
        if (this._companionLater)
            return;
        // Leave the panel's child signal before moving its container.
        this._companionLater = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._companionLater = 0;
            this._syncCompanion();
            return GLib.SOURCE_REMOVE;
        });
    }

    _syncCompanion() {
        const button = Main.panel.statusArea[AXB35_POWER_UUID];
        const companion = button?.container.get_parent() === this._companionBox ? button : null;
        if (companion !== this._companion) {
            this._clearCompanion();
            if (companion) {
                this._companion = companion;
                const {container} = companion;
                this._companionNext = container.get_next_sibling();
                placeInStatusArea(companion, 'axb35-power');
                companion.add_style_class_name('chromeos-compact-button');
                const menuBox = companion.menu?.box;
                // The first reveal reads the menu radius before calling PopupMenu.open().
                if (menuBox?.has_style_class_name('axb35-power-menu'))
                    this._extension._unifiedMenus?.watch(companion.menu);
                if (menuBox && !menuBox.get_effect('andromeda-soft-shadow')) {
                    addSoftShadow(menuBox, {radius: 24});
                    this._companionShadow = {box: menuBox, effect: menuBox.get_effect('andromeda-soft-shadow')};
                    // PanelMenu.Button destroys its menu before our button destroy handler runs.
                    menuBox.connectObject('destroy', () => { this._companionShadow = null; }, this);
                }
                const queue = () => this._queueCompanionSync();
                container.connectObject('notify::opacity', queue, this);
                companion.connectObject('notify::visible', queue, 'notify::style-class', queue, 'destroy', () => {
                    this._removeCompanionShadow();
                    delete container._chromeosPanelRole;
                    this._companion = this._companionNext = null;
                    queue();
                }, this);
            }
        }
        this._syncPowerProfiles();
    }

    _removeCompanionShadow() {
        const shadow = this._companionShadow;
        this._companionShadow = null;
        if (shadow) {
            const {box, effect} = shadow;
            box.disconnectObject(this);
            if (box.get_effect('andromeda-soft-shadow') === effect)
                box.remove_effect(effect);
        }
    }

    _clearCompanion() {
        const companion = this._companion;
        const next = this._companionNext;
        this._companion = this._companionNext = null;
        this._removeCompanionShadow();
        if (companion) {
            const {container} = companion;
            const box = this._companionBox;
            companion.disconnectObject(this);
            container.disconnectObject(this);
            companion.remove_style_class_name('chromeos-compact-button');
            delete container._chromeosPanelRole;
            if (next && container.get_parent() === box && box.get_children().includes(next))
                box.set_child_below_sibling(container, next);
        }
    }

    _unwatchCompanion() {
        this._companionBox?.disconnectObject(this);
        if (this._companionLater)
            global.compositor.get_laters().remove(this._companionLater);
        this._companionLater = 0;
        this._clearCompanion();
        this._companionBox = null;
    }

    // GNOME shows the profile's icon in the top bar whenever it isn't Balanced. The battery
    // already marks power saver with a plus, like Android, so the leaf stays out.
    _patchPowerProfiles(indicator) {
        this._powerIndicator = indicator._indicator;
        this._powerToggle = indicator._powerProfilesToggle;
        this._watchActors(this._powerIndicator, this._powerToggle);
        const sync = () => this._syncPowerProfiles();
        this._powerIndicator.connectObject('notify::visible', sync, 'notify::icon-name', sync, this);
        sync();
    }

    _syncPowerProfiles() {
        if (!this._alive(this._powerToggle) || !this._alive(this._powerIndicator))
            return;
        const companion = this._companion;
        // Panel overflow hides the container by setting its opacity to zero.
        const companionLinked = companion?.visible && companion.container.opacity > 0 &&
            companion.has_style_class_name('axb35-power-linked');
        const visible = this._powerToggle.checked &&
            this._powerIndicator.icon_name !== 'power-profile-power-saver-symbolic' && !companionLinked;
        if (this._powerIndicator.visible !== visible)
            this._powerIndicator.visible = visible;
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

    _unpatchVolume() {
        if (this._volumeLater)
            global.compositor.get_laters().remove(this._volumeLater);
        this._volumeLater = 0;
        const output = this._volumeOutput?._output;
        if (this._alive(output))
            output.disconnectObject(this);
        this._restore();
        this._releaseOutputIcons?.();
        this._releaseOutputIcons = null;
        this._refreshVolumeIndicator();
        this._volumeOutput = null;
    }

    disable() {
        if (this._retryId)
            GLib.source_remove(this._retryId);
        this._retryId = 0;
        this._settings.disconnect(this._signal);
        this._companionSession?.disconnectObject(this);
        this._companionSession = null;
        this._unwatchCompanion();
        this._stopGaps();
        this._unpatchVolume();
        if (this._alive(this._indicators))
            this._indicators.remove_style_class_name('andromeda-status-indicators');
        this._indicators = null;
        this._unpatchNetwork();
        this._unpatchBluetooth();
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
