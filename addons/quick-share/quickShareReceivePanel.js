import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';

import {quickShareNotification, quickSharePercent, quickShareReceiveProgress, quickShareReceiveLink} from '../../lib/quickShare.js';
import {isDisposed, stable} from '../../lib/a11y.js';
import {NotificationCardContent, NotificationIconLayout, notificationDismissButton, notificationIconCircle,
    styleNotificationCardAction, watchNotificationDismissButton} from '../../lib/notificationCardContent.js';
import {QuickSharePanelBase, box, label} from '../../features/quickSharePanelBase.js';

export class QuickShareReceivePanel extends QuickSharePanelBase {
    constructor(gicon, onShow, onHide, onAction, onChipLost) {
        super(gicon, 'Receiving', onShow);
        this._buildOrDestroy(() => {
            this.actor.add_style_class_name('andromeda-share-receive-panel');
            this._gicon = gicon;
            this._onHide = onHide;
            this._onAction = onAction;
            this._onChipLost = onChipLost;
            this._blocks = new Map();
        });
    }

    _focusOnShow() {
        const first = this._content.get_first_child();
        const block = [...this._blocks.values()].find(item => item.actor === first);
        if (block?.dismiss && !block.buttons.size && !block.dismiss.visible) {
            block.dismiss.show();
            block.actor.queue_relayout();
        }
        return block?.buttons.get('accept') ?? block?.buttons.values().next().value ?? block?.dismiss ?? this.actor;
    }

    hide(animate = true) {
        const wasOpen = this.isOpen;
        super.hide(animate);
        if (wasOpen)
            this._onHide();
    }

    sync(records) {
        if (!this._chip)
            return;

        let refocus = false;
        for (const [id, block] of this._blocks) {
            if (records.has(id))
                continue;
            refocus = this._moveFocusFrom(block.actor) || refocus;
            block.actor.destroy();
            this._blocks.delete(id);
        }

        const now = GLib.get_monotonic_time();
        let ask = null;
        let result = null;
        let receiving = false;
        let doneBytes = 0;
        let totalBytes = 0;
        let index = 0;
        for (const [id, record] of records) {
            let block = this._blocks.get(id);
            if (!block) {
                block = this._createBlock(record);
                this._blocks.set(id, block);
                this._content.insert_child_at_index(block.actor, index);
            }
            index++;
            const {deviceName = 'Unknown device', medium, protocol} = record.info;
            const description = record.result ?? quickShareNotification(record.info, record.state, record.contentType);
            if (record.state === 'transferring') {
                receiving = true;
                const {done, total} = quickShareReceiveProgress(record.info);
                const link = quickShareReceiveLink((now - record.receiveStarted) / 1e6, done, total, medium);
                description.content.progressText = [`${quickSharePercent(done, total)}%`, link].filter(Boolean).join(' · ');
                doneBytes += done;
                totalBytes += total;
            } else if (record.state === 'offer') {
                ask ??= deviceName;
                if (protocol === 'localsend')
                    description.content.chip = null;
            } else if (!result || record.resultOrder > result.resultOrder) {
                result = record;
            }
            if (block.title.text !== description.title)
                block.title.text = description.title;
            if (block.body.text !== description.body)
                block.body.text = description.body;
            block.content.sync(description.content);
            if (block.state !== record.state)
                refocus = this._syncActions(block, record, description.actions) || refocus;
        }

        if (refocus && this._focusFromKeyboard)
            this._focusOnShow().grab_key_focus();
        const resultText = result?.state === 'done' ? 'Received' : "Didn't receive";
        const chipText = ask !== null ? 'Swoop Share' : resultText;
        const failed = !receiving && ask === null && result && result.state !== 'done';
        this._chip[failed ? 'add_style_class_name' : 'remove_style_class_name']('andromeda-share-chip-error');
        this._setChipLabel(receiving ? quickSharePercent(doneBytes, totalBytes) : null,
            `Swoop Share, ${ask !== null ? `${ask} wants to share` : resultText.toLowerCase()}`, chipText);
    }

    _createBlock(record) {
        const {deviceName = 'Unknown device'} = record.info;
        const actor = stable(new St.Widget({style_class: 'andromeda-share-receive-card andromeda-notification-content-card',
            layout_manager: new Clutter.BinLayout(), x_expand: true}));
        const icons = stable(new St.Widget({layout_manager: new NotificationIconLayout(),
            x_expand: true, y_expand: true}));
        icons.add_child(new St.Icon({gicon: this._gicon, style_class: 'andromeda-notification-app-icon'}));
        const circle = notificationIconCircle(icons);
        const meta = label('Swoop Share · now', 'andromeda-notification-meta');
        const title = label('', 'message-title');
        const body = label('', 'message-body');
        // Card content saves the bin's visibility before parenting it and restores it for the result.
        const bodyBin = stable(new St.Bin({child: body, visible: true, x_expand: true, clip_to_allocation: true}));
        const content = new NotificationCardContent(meta, title, bodyBin, icons,
            {progressName: `Receive progress from ${deviceName}`});
        const layout = box({orientation: Clutter.Orientation.VERTICAL, style_class: 'andromeda-share-receive-content',
            x_expand: true, y_expand: true, y_align: Clutter.ActorAlign.START});
        const row = box({style_class: 'andromeda-share-receive-actions', x_align: Clutter.ActorAlign.END});
        layout.add_child(content.box);
        layout.add_child(row);
        actor.add_child(layout);
        actor.add_child(circle);
        return {actor, circle, meta, content, title, body, row, buttons: new Map()};
    }

    _moveFocusFrom(actor) {
        const focus = global.stage.get_key_focus();
        if (!this._grab || !focus || !actor.contains(focus))
            return false;
        this.actor.grab_key_focus();
        return true;
    }

    _syncActions(block, record, actions) {
        block.state = record.state;
        const refocus = this._moveFocusFrom(block.row);
        block.row.destroy_all_children();
        block.buttons.clear();
        const activate = action => {
            if (this.isOpen)
                this._onAction(record, action);
        };
        for (const [action, title, primary, accessibleName] of actions) {
            const button = new St.Button({label: title, style_class: 'notification-button', can_focus: true,
                y_align: Clutter.ActorAlign.CENTER});
            styleNotificationCardAction(button, primary, action === 'cancel'
                ? `Cancel receiving from ${record.info.deviceName ?? 'Unknown device'}` : accessibleName);
            button.connect('clicked', () => activate(action));
            button.connect('key-focus-in', () => this._queueScrollToFocus(button));
            block.row.add_child(button);
            block.buttons.set(action, button);
        }
        block.row.visible = actions.length > 0;
        if (record.result) {
            block.dismiss = notificationDismissButton('Dismiss', false);
            block.dismiss.connect('clicked', () => activate('dismiss'));
            block.dismiss.connect('key-focus-in', () => this._queueScrollToFocus(block.dismiss));
            // As on banners, the button is flush with the actor's box and
            // overhangs the rounded paint. Its allocation stays in the scroll view.
            block.actor.reactive = true;
            block.actor.track_hover = true;
            block.actor.add_child(block.dismiss);
            watchNotificationDismissButton(block.actor, block.dismiss, true);
        }
        if (actions.length === 3)
            block.row.add_style_class_name('andromeda-notification-three-actions');
        else
            block.row.remove_style_class_name('andromeda-notification-three-actions');
        return refocus;
    }

    _queueScrollToFocus(button) {
        if (!this.isOpen || isDisposed(this.actor))
            return;
        this._cancelScrollToFocus();
        // Focus can move to a replacement button before the new block is allocated.
        this._focusPaintId = global.stage.connect('after-paint', () => {
            global.stage.disconnect(this._focusPaintId);
            this._focusPaintId = 0;
            this._focusScrollSource = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                this._focusScrollSource = 0;
                if (global.stage.get_key_focus() === button && button.mapped)
                    this._scrollToButton(button);
                return GLib.SOURCE_REMOVE;
            });
        });
        global.stage.queue_redraw();
    }

    _scrollToButton(button) {
        const scroll = this._bodyScroll;
        if (!button.has_allocation() || !scroll.has_allocation())
            return;
        let {y1, y2} = button.allocation;
        for (let parent = button.get_parent(); parent !== scroll; parent = parent.get_parent()) {
            if (!parent?.has_allocation())
                return;
            y1 += parent.allocation.y1;
            y2 += parent.allocation.y1;
        }
        const adjustment = scroll.vadjustment;
        const value = Math.min(y1, Math.max(adjustment.value, y2 - adjustment.page_size));
        adjustment.value = Math.max(adjustment.lower, Math.min(value, adjustment.upper - adjustment.page_size));
    }

    _cancelScrollToFocus() {
        if (this._focusPaintId)
            global.stage.disconnect(this._focusPaintId);
        if (this._focusScrollSource)
            GLib.source_remove(this._focusScrollSource);
        this._focusPaintId = this._focusScrollSource = 0;
    }

    _actorDestroyed() {
        this._cancelScrollToFocus();
    }

    _chipLost() {
        super._chipLost();
        this._onChipLost(this);
    }

    _hide(ending = false) {
        this._cancelScrollToFocus();
        super._hide(ending);
    }
}
