import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as Animation from 'resource:///org/gnome/shell/ui/animation.js';

import {stable} from '../lib/a11y.js';
import {quickShareDialogState, quickShareSummary, quickShareTimeLeft,
    QUICK_SHARE_HINT, QUICK_SHARE_COMPUTER_HINT} from '../lib/quickShare.js';
import {NotificationCardProgress} from '../lib/notificationCardContent.js';
import {QuickSharePanelBase, box, label, scroll} from './quickSharePanelBase.js';

const vertical = Clutter.Orientation.VERTICAL;
const center = Clutter.ActorAlign.CENTER;

export class QuickSharePanel extends QuickSharePanelBase {
    constructor(service, selection, gicon, tile, onEnd, phones = null, onShow = null, onTargetsChanged = null, monitor = null) {
        super(gicon, 'Sending', onShow, monitor);
        this.actor.add_style_class_name('andromeda-share-send-panel');
        this._service = service;
        this._phones = phones;
        this._selection = selection;
        this._onEnd = onEnd;
        this._onTargetsChanged = onTargetsChanged;
        this._deviceRows = new Map();
        this._sendState = 'discovering';
        this._info = {};
        this._deviceName = null;
        this._closeButton = stable(new St.Button({accessible_name: 'Close', can_focus: true,
            style_class: 'andromeda-share-close', child: new St.Icon({icon_name: 'window-close-symbolic', icon_size: 20})}));
        this._closeButton.connectObject('clicked', () => {
            if (this.isOpen)
                this.hide();
        }, this.actor);
        const {header, tileBin} = this._header(quickShareSummary(selection), this._closeButton);
        this._tileBin = tileBin;
        this._content.add_child(header);

        const status = box({style_class: 'andromeda-share-status andromeda-share-secondary'});
        this._spinner = stable(new Animation.Spinner(18));
        this._spinner.y_align = center;
        this._resultIcon = new St.Icon({icon_name: 'object-select-symbolic', icon_size: 18, y_align: center});
        this._message = label('');
        status.add_child(this._spinner);
        status.add_child(this._resultIcon);
        status.add_child(this._message);
        this._content.add_child(status);
        this._pinLabel = label('', 'andromeda-share-pin', {wrapToFit: true});
        this._content.add_child(this._pinLabel);

        this._deviceList = box({orientation: vertical, style_class: 'andromeda-share-devices'});
        this._scroll = scroll(this._deviceList);
        this._content.add_child(this._scroll);

        const title = label('A phone nearby is hidden', 'andromeda-share-device-name');
        const body = label('It only accepts files from its contacts. On the phone, open Quick Share and choose Everyone.',
            'andromeda-share-secondary', {wrapToFit: true});
        const glyph = new St.Icon({icon_name: 'phone-symbolic', icon_size: 22});
        const circle = stable(new St.Bin({child: glyph, y_align: center, style_class: 'andromeda-share-device-icon'}));
        const labels = box({orientation: vertical, x_expand: true, y_align: center});
        labels.add_child(title);
        labels.add_child(body);
        for (const actor of [circle, glyph, labels, title, body])
            actor.accessible_role = Atk.Role.REDUNDANT_OBJECT;
        this._hiddenPhoneCard = box({style_class: 'andromeda-share-hidden-phone', visible: false,
            accessible_role: Atk.Role.GROUPING, accessible_name: `${title.text}. ${body.text}`});
        this._hiddenPhoneCard.add_child(circle);
        this._hiddenPhoneCard.add_child(labels);
        this._content.add_child(this._hiddenPhoneCard);

        this._progress = new NotificationCardProgress('Send progress');
        this._content.add_child(this._progress);
        this._timeLeft = label('', 'andromeda-share-secondary');
        this._content.add_child(this._timeLeft);
        this._hint = label(QUICK_SHARE_HINT, 'andromeda-share-hint andromeda-share-secondary', {wrapToFit: true});
        this._content.add_child(this._hint);
        this._computerHint = label(QUICK_SHARE_COMPUTER_HINT, 'andromeda-share-secondary', {wrapToFit: true});
        this._computerHint.hide();
        this._content.add_child(this._computerHint);
        const actions = box({style_class: 'andromeda-share-actions', x_align: Clutter.ActorAlign.END});
        this._endButton = new St.Button({can_focus: true, style_class: 'notification-button andromeda-share-end'});
        this._doneButton = new St.Button({can_focus: true, style_class: 'andromeda-share-done'});
        const end = () => {
            if (this.isOpen)
                this.destroy(null);
        };
        for (const button of [this._endButton, this._doneButton]) {
            button.connectObject('clicked', end, this.actor);
            actions.add_child(button);
        }
        this._content.add_child(actions);

        this.setTile(tile);
        this.actor.connectObject('resource-scale-changed', () => this._queuePosition(), this.actor);
    }

    setTile(tile) {
        this._tile = tile;
        const scale = this._theme.scale_factor;
        const resourceScale = this.actor.get_resource_scale();
        this._tileScale = {scale, resourceScale};
        this._setTile(this._tileBin, tile, scale, resourceScale);
    }

    start(keyboard = false) {
        this._phones?.connectObject('changed', () => this._renderDevices(), this.actor);
        this._service.connectObject('devices-changed', () => this._renderDevices(),
            'transfer', (_service, id, state, info) => {
                if (id === this._transferId)
                    this._transfer(state, info);
            },
            'changed', () => this._syncService(), this.actor);
        this._renderDevices();
        this.show(false, keyboard);
        this._service.startDiscovery().then(ok => {
            if (this._closed)
                return;
            if (ok) {
                this._discoveryReady = true;
                this._syncService();
            } else if (this._sendState === 'discovering') {
                if (this._linkedDevice()) {
                    this._info.discovering = false;
                    this._render();
                } else {
                    this._fail();
                }
            }
        });
    }

    _syncService() {
        const state = this._service.state;
        if (this._sendState !== 'discovering') {
            if (!state.connected)
                this._fail();
            return;
        }
        // StartDiscovery clears the last browser's failure before replying.
        if (this._discoveryReady) {
            if (state.discoveryFailed || !state.connected) {
                // The linked phone doesn't need Quick Share discovery.
                if (state.connected && this._linkedDevice()) {
                    this._info.discovering = false;
                    this._render();
                    return;
                }
                this._fail();
                return;
            }
            this._info.discovering = state.discovering;
        }
        this._render();
    }

    _open() {
        super._open();
        this._render();
    }

    _focusOnShow() {
        return this._closeButton;
    }

    _linkedDevice() {
        return this._phones?.list.find(device => device.paired && device.connected);
    }

    _renderDevices() {
        if (this._sendState !== 'discovering')
            return;
        const linked = this._linkedDevice();
        const devices = linked
            ? [{...linked, linked: true, icon: 'phone-symbolic', typeLabel: 'Phone · Linked'},
                ...this._service.devices.filter(device => device.protocol === 'localsend' || device.name !== linked.name)]
            : this._service.devices;
        for (const [path, row] of this._deviceRows) {
            if (devices.some(device => device.path === path))
                continue;
            const focus = global.stage.get_key_focus();
            if (focus && row.contains(focus))
                this._closeButton.grab_key_focus();
            row.destroy();
            this._deviceRows.delete(path);
        }
        for (const [index, device] of devices.entries()) {
            let row = this._deviceRows.get(device.path);
            if (!row) {
                const content = box({style_class: 'andromeda-share-device-content', x_expand: true});
                const icon = new St.Icon({icon_size: 22});
                content.add_child(stable(new St.Bin({child: icon, y_align: center, style_class: 'andromeda-share-device-icon'})));
                const names = box({orientation: vertical, x_expand: true, y_align: center});
                const title = label('', 'andromeda-share-device-name', {ellipsize: Pango.EllipsizeMode.END});
                const typeLabel = label('', 'andromeda-share-device-type andromeda-share-secondary');
                names.add_child(title);
                names.add_child(typeLabel);
                content.add_child(names);
                row = stable(new St.Button({child: content, can_focus: true, x_expand: true}));
                row.connectObject('clicked', () => this._send(row._device), 'key-focus-in', () => {
                    const adjustment = this._scroll.vadjustment;
                    const {y1, y2} = row.allocation;
                    const offset = this._deviceList.allocation.y1;
                    const value = Math.min(y1 + offset, Math.max(adjustment.value, y2 + offset - adjustment.page_size));
                    adjustment.value = Math.max(adjustment.lower, Math.min(value, adjustment.upper - adjustment.page_size));
                }, this.actor);
                row._titleLabel = title;
                row._typeLabel = typeLabel;
                row._typeIcon = icon;
                this._deviceList.add_child(row);
                this._deviceRows.set(device.path, row);
            }
            if (this._deviceList.get_child_at_index(index) !== row)
                this._deviceList.set_child_at_index(row, index);
            const shape = devices.length === 1 ? 'only' : index === 0 ? 'first' :
                index === devices.length - 1 ? 'last' : 'middle';
            row.style_class = `andromeda-share-device andromeda-share-device-${shape}`;
            row._device = device;
            row._titleLabel.text = device.name;
            const subtitle = device.protocol === 'localsend' ? 'LocalSend' : device.typeLabel;
            row._typeLabel.text = subtitle;
            row._typeIcon.icon_name = device.icon;
            row.accessible_name = `${device.name}, ${subtitle}`;
        }
        this._render();
    }

    _send(device) {
        if (!this.isOpen || this._closed || this._sendState !== 'discovering')
            return;
        this._deviceName = device.name;
        this._info.linked = Boolean(device.linked);
        this._info.protocol = device.protocol;
        this._sendState = 'connecting';
        this._closeButton.grab_key_focus();
        this._render();
        const service = this._service;
        const paths = this._selection.paths;
        const send = device.linked ? service.sendLinkedFiles(this._phones, device.id, paths) :
            service.sendFiles(device.id, paths);
        send.then(id => {
            if (this._closed || quickShareDialogState(this._sendState).terminal) {
                if (id)
                    service.cancelTransfer(id);
                return;
            }
            if (!id) {
                this._transfer('failed', {});
                return;
            }
            this._transferId = id;
            // The first signal can precede the SendFiles reply on the bus.
            const latest = service.transferState(id);
            if (latest)
                this._transfer(latest.state, latest.info);
        });
    }

    _transfer(state, info) {
        if (this._closed || quickShareDialogState(this._sendState).terminal)
            return;
        if (state === 'transferring' && this._sendState !== state) {
            this._transferStarted = GLib.get_monotonic_time();
            this._estimateSource = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 3000, () => {
                this._estimateSource = 0;
                this._render();
                return GLib.SOURCE_REMOVE;
            });
        }
        if (state !== 'transferring')
            this._clearEstimate();
        this._sendState = state;
        Object.assign(this._info, info);
        const view = quickShareDialogState(state, this._deviceName, this._info);
        if (view.terminal && !this.isOpen) {
            this.destroy(view.notification);
            return;
        }
        this._render(view);
        const focus = global.stage.get_key_focus();
        if (view.terminal && focus && this.actor.contains(focus))
            this._doneButton.grab_key_focus();
    }

    _fail() {
        if (this._closed || quickShareDialogState(this._sendState).terminal)
            return;
        if (this._transferId)
            this._service.cancelTransfer(this._transferId);
        this._transfer('failed', {});
    }


    _syncHints(looking) {
        const empty = looking && !this._deviceRows.size && !(this._service.state.hiddenNearby > 0);
        if (!empty) {
            if (this._hintSource)
                GLib.source_remove(this._hintSource);
            this._hintSource = 0;
            this._computerHint.visible = false;
        } else if (!this._hintSource && !this._computerHint.visible) {
            this._hintSource = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 20000, () => {
                this._hintSource = 0;
                this._computerHint.show();
                this._queuePosition();
                return GLib.SOURCE_REMOVE;
            });
        }
        this._hint.visible = looking;
    }

    _clearEstimate() {
        if (this._estimateSource)
            GLib.source_remove(this._estimateSource);
        this._estimateSource = 0;
    }

    _render(view = quickShareDialogState(this._sendState, this._deviceName, this._info)) {
        this._setChipLabel(view.progress === null ? null : view.percent,
            this._deviceName !== null ? 'Swoop Share, sending' : 'Swoop Share, looking for devices');
        this._message.text = view.message;
        this._pinLabel.text = view.pin;
        this._pinLabel.visible = Boolean(view.pin);
        if (view.spinner && this.isOpen)
            this._spinner.play();
        else
            this._spinner.stop();
        this._spinner.visible = view.spinner;
        if (view.terminal)
            this._resultIcon.icon_name = view.success ? 'object-select-symbolic' : 'dialog-warning-symbolic';
        this._resultIcon.visible = view.terminal;
        this._progress.visible = view.progress !== null;
        this._progress.setProgress(view.progress ?? 0);
        this._timeLeft.text = this._progress.visible ?
            quickShareTimeLeft((GLib.get_monotonic_time() - this._transferStarted) / 1e6, this._info.done, this._info.total) : '';
        this._timeLeft.visible = Boolean(this._timeLeft.text);
        this._scroll.visible = view.devices && this._deviceRows.size > 0;
        // Drop the device-list height in the same frame as the content changes.
        if (!this._scroll.visible)
            this.actor.height = -1;
        this._hiddenPhoneCard.visible = view.devices && view.spinner && this._service.state.hiddenNearby > 0;
        this._syncHints(view.devices);
        this._endButton.visible = !view.terminal;
        this._doneButton.visible = view.terminal;
        (view.terminal ? this._doneButton : this._endButton).label = view.button;
        this._queuePosition();
        this._onTargetsChanged?.(this.isOpen && view.devices
            ? Array.from(this._deviceRows.values(), ({_device: device}) => device.endpointKey ?? device.path) : []);
    }

    _position() {
        const {scale, resourceScale} = this._tileScale;
        if (this._tile.thumbnail && (scale !== this._theme.scale_factor || resourceScale !== this.actor.get_resource_scale()))
            this.setTile(this._tile);
        super._position();
    }

    _sizeContent({innerWidth, innerHeight, maxHeight, padding, scale}) {
        if (!this._scroll.visible)
            return;
        const [, currentHeight] = this._content.get_preferred_height(innerWidth);
        const [, listHeight] = this._scroll.get_preferred_height(innerWidth);
        const available = Math.max(1, innerHeight - (currentHeight - listHeight));
        this._scroll.set_style(`max-height: ${Math.floor(available) / scale}px;`);
        const [, contentHeight] = this._content.get_preferred_height(innerWidth);
        this.actor.height = Math.round(Math.min(maxHeight, Math.ceil(contentHeight) + padding));
    }

    hide(animate = true) {
        const view = quickShareDialogState(this._sendState);
        if (view.terminal) {
            this.destroy(null, true, animate);
            return;
        }
        this._spinner.stop();
        super.hide(animate);
        this._onTargetsChanged?.([]);
    }

    destroy(result = null, animate = true, animatePanel = animate) {
        if (this._closed)
            return;
        this._closed = true;
        this._syncHints(false);
        this._clearEstimate();
        this._spinner.stop();
        this._phones?.disconnectObject(this.actor);
        this._service.disconnectObject(this.actor);
        if (this._transferId && !quickShareDialogState(this._sendState).terminal)
            this._service.cancelTransfer(this._transferId);
        this._service.stopDiscovery();
        super.destroy(animate, animatePanel);
        this._onTargetsChanged?.([]);
        this._onEnd(result);
    }
}
