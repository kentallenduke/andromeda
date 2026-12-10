import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {stableTree} from '../lib/a11y.js';
import {nearbySharingChip} from '../lib/quickShare.js';
import {QuickShareChip, canAnimateChip, easeChipWidth, leavingChips, releaseChipWidth} from './quickSharePanelBase.js';

const role = 'andromeda-quick-share-nearby';
const center = Clutter.ActorAlign.CENTER;

export class QuickShareNearbyChip {
    static timeout = 8000;

    constructor(service, gicon, onDestroy, onOpenSettings) {
        this._service = service;
        this._gicon = gicon;
        this._onDestroy = onDestroy;
        this._onOpenSettings = onOpenSettings;
        this._finishLeave = () => this._finish();
    }

    show() {
        const {label, accessibleName} = nearbySharingChip();
        const chip = this._chip = new QuickShareChip(0, '', true);
        chip._tooltipName = null;
        chip.container._andromedaOwnArrival = true;
        chip.accessible_role = Atk.Role.PUSH_BUTTON;
        chip.accessible_name = accessibleName;
        chip.add_style_class_name('andromeda-share-chip');
        const pill = new St.BoxLayout({style_class: 'andromeda-share-chip-pill',
            y_expand: true, y_align: Clutter.ActorAlign.FILL});
        pill.add_child(new St.Icon({gicon: this._gicon, icon_size: 14, y_align: center}));
        this._label = new St.Label({text: label, y_align: center, accessible_role: Atk.Role.REDUNDANT_OBJECT});
        this._label.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
        pill.add_child(this._label);
        chip.add_child(new St.Bin({child: pill}));
        stableTree(chip.container);

        chip.connectObject('button-press-event', (_actor, event) =>
            event.get_button() === Clutter.BUTTON_PRIMARY ? this._activate() : Clutter.EVENT_PROPAGATE,
        'touch-event', (_actor, event) =>
            event.type() === Clutter.EventType.TOUCH_BEGIN ? this._activate() : Clutter.EVENT_PROPAGATE,
        'key-press-event', (_actor, event) =>
            [Clutter.KEY_Return, Clutter.KEY_KP_Enter, Clutter.KEY_space].includes(event.get_key_symbol())
                ? this._activate() : Clutter.EVENT_PROPAGATE,
        'notify::hover', () => this._updateHold(),
        'destroy', () => this._detach(chip), this);
        global.stage.connectObject('notify::key-focus', () => this._updateHold(), this);
        const {statusArea, _rightBox} = Main.panel;
        const index = _rightBox.get_children().indexOf(statusArea.quickSettings.container);
        Main.panel.addToStatusArea(role, chip, Math.max(0, index), 'right');
        if (canAnimateChip())
            this._queueArrival();
        else
            this._startLifetime(chip);
    }

    _queueArrival() {
        const chip = this._chip;
        const {container} = chip;
        chip._unclippedWidth = Math.round(chip.get_preferred_width(-1)[1]);
        chip.setSensitive(false);
        container.clip_to_allocation = true;
        container.width = 0;
        chip.offscreen_redirect = Clutter.OffscreenRedirect.AUTOMATIC_FOR_OPACITY;
        chip.opacity = 0;
        this._arrivalPaint = global.stage.connect_after('after-paint', () => {
            this._cancelArrival();
            if (chip.mapped && canAnimateChip()) {
                this._grow(finished => {
                    if (finished) {
                        chip.ease({opacity: 255, duration: 100, mode: Clutter.AnimationMode.LINEAR,
                            onStopped: () => this._startLifetime(chip)});
                    } else {
                        this._startLifetime(chip);
                    }
                });
            } else {
                releaseChipWidth(chip);
                this._startLifetime(chip);
            }
        });
        global.stage.queue_redraw();
    }

    _cancelArrival() {
        if (this._arrivalPaint)
            global.stage.disconnect(this._arrivalPaint);
        this._arrivalPaint = 0;
    }

    _grow(onStopped = null) {
        const chip = this._chip;
        const width = Math.round(chip.get_preferred_width(-1)[1]);
        chip._unclippedWidth = width;
        easeChipWidth(chip.container, width, finished => {
            if (this._chip !== chip || this._leaving || chip._unclippedWidth !== width)
                return;
            releaseChipWidth(chip);
            onStopped?.(finished);
        });
    }

    _startLifetime(chip, input = null) {
        if (this._chip !== chip || this._leaving)
            return;
        chip.opacity = 255;
        this._enableInput(chip, input);
        this._armLifetime(QuickShareNearbyChip.timeout);
    }

    _enableInput(chip, input) {
        this._expired = false;
        this._ready = true;
        // The top-bar overflow keeps an overflowed chip unreactive and forwards its presses.
        if (input)
            Object.assign(chip, input);
        else
            chip.setSensitive(true);
        chip.queue_relayout();
    }

    _armLifetime(ms) {
        this._setTimeout(ms, () => {
            if (this._held())
                this._expired = true;
            else
                this.destroy();
        });
    }

    _held() {
        const focus = global.stage.get_key_focus();
        return this._chip.hover || focus && this._chip.contains(focus);
    }

    _updateHold() {
        if (!this._expired || !this._ready || !this._chip || this._leaving)
            return;
        if (this._held())
            this._clearTimeout();
        else if (!this._timeout)
            this._setTimeout(1500, () => this.destroy());
    }

    _setTimeout(ms, callback) {
        const chip = this._chip;
        this._clearTimeout();
        this._timeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            this._timeout = 0;
            if (this._chip !== chip || this._leaving)
                return GLib.SOURCE_REMOVE;
            callback();
            return GLib.SOURCE_REMOVE;
        });
    }

    _clearTimeout() {
        if (this._timeout)
            GLib.source_remove(this._timeout);
        this._timeout = 0;
    }

    _activate() {
        const chip = this._chip;
        if (!chip || !this._ready || this._leaving)
            return Clutter.EVENT_PROPAGATE;
        this._ready = false;
        if (this._confirmed) {
            this.destroy();
            this._onOpenSettings();
            return Clutter.EVENT_STOP;
        }
        // The service can emit 'changed' before the request resolves.
        this.requestedTemporaryVisibility = true;
        this._clearTimeout();
        const input = {reactive: chip.reactive, can_focus: chip.can_focus, track_hover: chip.track_hover};
        chip.setSensitive(false);
        chip.queue_relayout();
        this._service.setVisibility('everyone-temporary').then(success => {
            if (this._chip !== chip || this._leaving)
                return;
            if (!success) {
                this.requestedTemporaryVisibility = false;
                // Another writer (Quick Settings) may have made the device visible meanwhile.
                if (this._service.state.visibility !== 'hidden')
                    this.destroy();
                else
                    this._startLifetime(chip, input);
                return;
            }
            const {container} = chip;
            const width = Math.round(container.allocation.get_width());
            const animate = width > 0 && canAnimateChip();
            if (animate) {
                container.clip_to_allocation = true;
                container.width = width;
            }
            const {confirm, confirmName} = nearbySharingChip();
            this._label.text = confirm;
            chip.accessible_name = confirmName;
            this._confirmed = true;
            this._enableInput(chip, input);
            const startLifetime = () => this._armLifetime(4000);
            if (animate)
                this._grow(startLifetime);
            else
                startLifetime();
        });
        return Clutter.EVENT_STOP;
    }

    _detach(chip) {
        this._chip = this._label = null;
        this._cancelArrival();
        this._clearTimeout();
        leavingChips.delete(this._finishLeave);
        global.stage.disconnectObject(this);
        chip.disconnectObject(this);
        this._onDestroy(this);
    }

    _finish() {
        const chip = this._chip;
        if (!chip)
            return;
        this._detach(chip);
        chip.container.remove_all_transitions();
        chip.remove_all_transitions();
        releaseChipWidth(chip);
        chip.destroy();
    }

    destroy(animate = true) {
        const chip = this._chip;
        if (!chip)
            return;
        if (!animate) {
            this._finish();
            return;
        }
        if (this._leaving)
            return;
        this._leaving = true;
        this._cancelArrival();
        this._clearTimeout();
        const {container} = chip;
        const width = Math.round(container.allocation.get_width());
        if (!(width > 0) || !chip.mapped || !canAnimateChip()) {
            this._finish();
            return;
        }
        leavingChips.add(this._finishLeave);
        container.remove_all_transitions();
        chip.remove_all_transitions();
        chip.setSensitive(false);
        container.clip_to_allocation = true;
        container.width = width;
        chip._unclippedWidth ??= Math.round(chip.get_preferred_width(-1)[1]);
        chip.offscreen_redirect = Clutter.OffscreenRedirect.AUTOMATIC_FOR_OPACITY;
        chip.ease({opacity: 0, duration: 100, mode: Clutter.AnimationMode.LINEAR});
        easeChipWidth(container, 0, finished => {
            if (finished)
                this._finish();
        });
    }
}
