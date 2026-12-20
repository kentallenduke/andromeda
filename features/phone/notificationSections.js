import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import Graphene from 'gi://Graphene';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageList from 'resource:///org/gnome/shell/ui/messageList.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import * as NotificationDaemon from 'resource:///org/gnome/shell/ui/notificationDaemon.js';

import {stable} from '../../lib/a11y.js';
import {PHONE_BUS_NAME} from '../../lib/phoneDevices.js';
import {phoneNotificationStack, splitPhoneNotifications} from '../../lib/phoneNotificationSections.js';
import {NotificationHeightMotion} from '../../lib/notificationMotion.js';

const PhoneNotificationPlatesLayout = GObject.registerClass(
class PhoneNotificationPlatesLayout extends Clutter.LayoutManager {
    vfunc_get_preferred_width() { return [0, 0]; }

    vfunc_get_preferred_height(container) {
        const height = container.get_children().filter(child => child.visible).length * 6 *
            St.ThemeContext.get_for_stage(global.stage).scale_factor;
        return [height, height];
    }

    vfunc_allocate(container, box) {
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const peek = Math.round(Math.min(6 * scale, box.get_height()));
        for (const plate of container.get_children().filter(child => child.visible)) {
            const second = plate === container.get_first_child();
            const inset = (second ? 24 : 12) * scale;
            const [, height] = plate.get_preferred_height(box.get_width() - 2 * inset);
            const bottom = Math.round(Math.min((second ? 12 : 6) * scale, box.get_height()));
            plate.allocate(new Clutter.ActorBox({x1: box.x1 + inset, x2: box.x2 - inset,
                y1: box.y1 + bottom - height, y2: box.y1 + bottom}));
            // Plate one reaches 6 px up behind the card's round corners. Plate two starts where plate
            // one ends: the fills are translucent, so an overlap would show.
            const top = second ? peek : -Math.round(6 * scale);
            plate.set_clip(0, top - bottom + height, box.get_width() - 2 * inset, bottom - top);
        }
    }
});

const PhoneNotificationStackLayout = GObject.registerClass(
class PhoneNotificationStackLayout extends Clutter.LayoutManager {
    vfunc_get_preferred_width(container, forHeight) {
        const [, cards] = container.get_children();
        return cards.get_preferred_width(forHeight);
    }

    vfunc_get_preferred_height(container, forWidth) {
        const [plates, cards] = container.get_children();
        const [min, nat] = cards.get_preferred_height(forWidth);
        const extra = plates.visible ? plates.get_preferred_height(forWidth)[1] : 0;
        return [min + extra, nat + extra];
    }

    vfunc_allocate(container, box) {
        const [plates, cards] = container.get_children();
        const [, height] = cards.get_preferred_height(box.get_width());
        cards.allocate(new Clutter.ActorBox({x1: box.x1, x2: box.x2, y1: box.y1, y2: box.y1 + height}));
        if (plates.visible) {
            const top = cards.get_first_child()?.get_preferred_height(box.get_width())[1] ?? 0;
            const [, extra] = plates.get_preferred_height(box.get_width());
            plates.allocate(new Clutter.ActorBox({x1: box.x1, x2: box.x2,
                y1: box.y1 + top, y2: box.y1 + top + extra}));
        }
    }
});

// The cards paint over the plates but come first in the Tab order.
const PhoneNotificationStack = GObject.registerClass(
class PhoneNotificationStack extends St.Widget {
    vfunc_get_focus_chain() {
        return this.get_children().filter(child => child.visible).reverse();
    }
});

const PhoneNotificationSection = GObject.registerClass(
class PhoneNotificationSection extends St.BoxLayout {
    _init(owner, id) {
        super._init({orientation: Clutter.Orientation.VERTICAL,
            style_class: 'andromeda-phone-notification-section', x_expand: true});
        stable(this);
        this._owner = owner;
        this.deviceId = id;
        this.phoneSectionOrder = 0;
        this.header = stable(new St.BoxLayout({style_class: 'andromeda-phone-notification-header'}));
        this.header.add_child(new St.Bin({style_class: 'andromeda-phone-notification-circle',
            y_align: Clutter.ActorAlign.CENTER, child: owner.icon(16)}));
        this.nameButton = new St.Button({style_class: 'andromeda-phone-notification-name', can_focus: true,
            y_align: Clutter.ActorAlign.CENTER});
        this.battery = new St.Label({style_class: 'andromeda-phone-notification-battery',
            y_align: Clutter.ActorAlign.CENTER});
        this.clear = new St.Button({label: 'Clear', style_class: 'andromeda-phone-notification-clear',
            can_focus: true, y_align: Clutter.ActorAlign.CENTER});
        // Turn about the center, like the cards' expand pill (lib/notificationMotion.js).
        this.chevron = new St.Icon({icon_name: 'pan-down-symbolic', icon_size: 16,
            pivot_point: new Graphene.Point({x: 0.5, y: 0.5})});
        this.collapse = new St.Button({style_class: 'andromeda-phone-notification-collapse',
            child: this.chevron, can_focus: true, y_align: Clutter.ActorAlign.CENTER});
        this.collapse.add_accessible_state(Atk.StateType.EXPANDABLE);
        for (const actor of [this.nameButton, this.battery, stable(new St.Widget({x_expand: true})), this.clear, this.collapse])
            this.header.add_child(actor);
        this.cards = stable(new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL,
            style_class: 'andromeda-phone-notification-cards', x_expand: true}));
        this.platesButton = new St.Button({style_class: 'andromeda-phone-notification-plates',
            can_focus: true, accessible_role: Atk.Role.PUSH_BUTTON});
        // St.Button centers a child that doesn't expand, and this layout has no width of its own.
        const plates = stable(new St.Widget({layout_manager: new PhoneNotificationPlatesLayout(),
            x_expand: true, y_expand: true}));
        this.plateOne = stable(new St.Widget({style_class: 'andromeda-phone-notification-plate-one'}));
        this.plateTwo = stable(new St.Widget({style_class: 'andromeda-phone-notification-plate-two'}));
        plates.add_child(this.plateTwo);
        plates.add_child(this.plateOne);
        this.platesButton.child = plates;
        this.stack = stable(new PhoneNotificationStack({layout_manager: new PhoneNotificationStackLayout(), x_expand: true}));
        this.stack.add_child(this.platesButton);
        this.stack.add_child(this.cards);
        this.motion = new NotificationHeightMotion(this.stack);
        this.add_child(this.header);
        this.add_child(this.stack);
        this.nameButton.connectObject('clicked', () => owner.open(id), this);
        this.clear.connectObject('clicked', () => this.close(), this);
        this.collapse.connectObject('clicked', () => this.setExpanded(owner.collapsed.has(id)), this);
        this.platesButton.connectObject('clicked', () => this.setExpanded(true), this);
        this.connectObject('destroy', () => this.motion.destroy(true), this);
        this.syncExpanded(false);
    }

    setExpanded(expanded) {
        if (!this._owner.phone?._enabled)
            return;
        const removals = this._owner.tray._removalMotion;
        for (const actor of [...this.cards.get_children(), this.platesButton])
            removals.finish(actor);
        if (expanded)
            this._owner.collapsed.delete(this.deviceId);
        else
            this._owner.collapsed.add(this.deviceId);
        this._owner.tray._popupMotion.stop();
        this.syncExpanded(true);
    }

    getCards() {
        return this.cards.get_children().filter(card => card instanceof MessageList.NotificationMessage);
    }

    _syncLayout(expanded) {
        const cards = this.getCards();
        const {visible, plates} = phoneNotificationStack(cards, expanded);
        for (const [i, card] of cards.entries()) {
            card.visible = visible.includes(card);
            card[i === 0 ? 'remove_style_class_name' : 'add_style_class_name']('andromeda-notification-spaced');
            this._owner.tray._corners.setBase(card, !this._expanded ? [28, 28, 28, 28] :
                [i === 0 ? 28 : 4, i === 0 ? 28 : 4, i === cards.length - 1 ? 28 : 4, i === cards.length - 1 ? 28 : 4]);
        }
        this.platesButton.visible = plates > 0 || this._owner.tray._removalMotion.has(this.platesButton);
        // Collapsed, the newest card's pill counts the whole stack, as a computer group's does.
        const state = cards[0] && this._owner.tray._messages.get(cards[0]);
        if (state)
            this._owner.tray._syncMessage(cards[0], state, false, this._owner.stackCount(this.deviceId, cards.length));
    }

    syncExpanded(animate) {
        const expanded = !this._owner.collapsed.has(this.deviceId);
        const cards = this.getCards();
        const changed = this._expanded !== expanded;
        const {plates} = phoneNotificationStack(cards);
        if (global.stage.key_focus && ((!expanded && cards.slice(1).some(card => card.contains(global.stage.key_focus))) ||
            (expanded && this.platesButton.contains(global.stage.key_focus))))
            this.collapse.grab_key_focus();
        if (!expanded && changed)
            cards[0]?.unexpand(false);
        if (!this._owner.tray._removalMotion.has(this.platesButton)) {
            this.plateOne.visible = plates > 0;
            this.plateTwo.visible = plates > 1;
        }
        const more = Math.max(0, cards.length - 1);
        this.platesButton.accessible_name = `Show ${more} more notification${more === 1 ? '' : 's'} from ${this.nameButton.label}`;
        if (expanded)
            this.collapse.add_accessible_state(Atk.StateType.EXPANDED);
        else
            this.collapse.remove_accessible_state(Atk.StateType.EXPANDED);
        this.collapse.accessible_name = `${expanded ? 'Collapse' : 'Expand'} ${this.nameButton.label} notifications`;
        this._expanded = expanded;
        if (changed && animate) {
            this.motion.run(expanded, value => this._syncLayout(value), () => cards.slice(1),
                () => [this.chevron], !this._owner.tray._shadeReveal.running,
                () => plates ? [this.platesButton] : []);
        } else if (!this.motion.running) {
            this._syncLayout(expanded);
            this.chevron.rotation_angle_z = expanded ? 180 : 0;
        }
    }

    canClose() { return true; }
    close() { this._owner.clear(this.deviceId); }
});

// Stock groups still own the source and its notifications (including Clear all).
// Only their mirrored rows are hidden. The sections use stock NotificationMessage
// views too, so actions, reply fields and DISMISSED keep the same implementation.
export class PhoneNotificationSections {
    constructor(tray) {
        this.tray = tray;
        this.phone = null;
        this.sections = new Map();
        this.messages = new Map();
        this.collapsed = new Set();
        this._clearing = new Set();
        this._devices = new Map();
        this._phones = [];
        this._live = new Set();
    }

    setPhone(phone) {
        this.phone?.disconnectObject(this);
        this.phone = phone;
        phone?.connectObject('changed', () => this.tray._queueSync(), this);
        this.tray._queueSync();
    }

    icon(size) {
        return new St.Icon({gicon: new Gio.FileIcon({file: Gio.File.new_for_path(
            `${this.tray._extension.path}/icons/phone-symbolic.svg`)}), icon_size: size});
    }

    refresh() {
        const descriptions = Main.messageTray.getSources().flatMap(source => source.notifications.map(notification => ({
            notification, deviceId: notification.deviceId, remoteId: notification.remoteId,
            isPhoneSource: source instanceof NotificationDaemon.GtkNotificationDaemonAppSource && source._appId === PHONE_BUS_NAME,
            timestamp: notification.datetime.to_unix() * 1000000 + notification.datetime.get_microsecond(),
        })));
        const split = this.split(descriptions);
        this._phones = split.phones;
        this._live = new Set(descriptions.map(({notification}) => notification));
        this._devices = new Map(split.phones.flatMap(({device, notifications}) =>
            notifications.map(({notification}) => [notification, device])));
    }

    split(descriptions) {
        return splitPhoneNotifications(descriptions, this.phone?._enabled ? this.phone.devices?.list ?? [] : []);
    }

    device(notification) { return this.phone?._enabled ? this._devices.get(notification) : null; }

    sync(computerVisible, duration) {
        if (this.syncing)
            return;
        const view = this.tray._view;
        const wasEmpty = view.empty;
        const couldClear = view.canClear;
        const collapsed = new Map();
        this.syncing = true;
        try {
            for (const [id, section] of this.sections) {
                const notifications = this._phones.find(({device}) => device.id === id)?.notifications ?? [];
                const cards = section.getCards();
                if (cards.length !== notifications.length || cards.some((card, i) => card.notification !== notifications[i]?.notification))
                    section.motion.finish();
                const leaving = cards.filter(card => !this.device(card.notification));
                const card = leaving[0];
                const wrapper = section.get_parent();
                // Reclassifying live notifications (unpairing or switching Phone Link off)
                // removes their phone views immediately.
                const animate = duration && this.phone?._enabled && wrapper.mapped &&
                    !this._clearing.has(id) && !this.tray._clearingItems.has(wrapper) &&
                    leaving.length === 1 && !this._live.has(card.notification);
                if (!notifications.length) {
                    if (animate) {
                        const rows = view.layout_manager._rows(view)
                            .filter(item => item.phoneSectionSlot !== undefined || item.child?.phoneSectionOrder !== undefined);
                        const slot = new Clutter.Actor();
                        slot.phoneSectionSlot = rows.indexOf(wrapper);
                        const first = this.sections.get(this._phones[0]?.device.id);
                        // If the next section becomes the first, its old top margin
                        // belongs to the slot so its header starts at the same y.
                        const margin = !computerVisible && !section.margin_top ? first?.margin_top ?? 0 : 0;
                        this._closeSlot(view, slot, wrapper.allocation.get_height() + margin, duration);
                    }
                    section.motion.destroy();
                    wrapper.destroy();
                    continue;
                }
                if (animate && this.collapsed.has(id)) {
                    collapsed.set(section, card === cards[0] ? card.allocation.get_height() : null);
                } else if (animate && card.visible) {
                    const slot = new Clutter.Actor();
                    const index = section.cards.get_children().indexOf(card);
                    const margin = card.margin_top || cards[1]?.margin_top || 0;
                    this._closeSlot(section.cards, slot, card.allocation.get_height() + margin, duration, index);
                }
                for (const message of leaving)
                    message.destroy();
            }
            this._phones.forEach(({device, notifications}, index) => {
                let section = this.sections.get(device.id);
                if (!section) {
                    section = new PhoneNotificationSection(this, device.id);
                    this.sections.set(device.id, section);
                    section.connectObject('destroy', () => this.sections.delete(device.id), this);
                    this.tray._view._addMessageAtIndex(section, this.tray._view.messages.length);
                    this.tray._watchItem(section.get_parent());
                }
                section.phoneSectionOrder = index;
                const style = `margin-top: ${computerVisible || index > 0 ? 12 : 0}px;`;
                if (section.style !== style)
                    section.set_style(style);
                if (section.nameButton.label !== (device.name || 'Phone'))
                    section.nameButton.label = device.name || 'Phone';
                section.nameButton.accessible_name = `Open Phone Link for ${device.name || 'Phone'}`;
                const level = device.battery?.level;
                section.battery.visible = Number.isFinite(level) && level >= 0;
                section.battery.text = section.battery.visible ? `${level}%` : '';
                section.clear.accessible_name = `Clear ${device.name || 'Phone'} notifications`;
                // Keep shrinking slots in place while the live cards are sorted.
                const slots = section.cards.get_children().map((child, i) => [child, i])
                    .filter(([child]) => !(child instanceof MessageList.NotificationMessage));
                notifications.forEach(({notification}, i) => {
                    let message = this.messages.get(notification);
                    if (!message) {
                        message = new MessageList.NotificationMessage(notification);
                        this.messages.set(notification, message);
                        // A standalone card acknowledges on map, as stock groups do.
                        // Actors have no 'map' signal; watch the mapped property.
                        // The card can outlive its notification for a frame while a menu
                        // opens; a destroyed notification must not be touched.
                        let destroyed = false;
                        notification.connectObject('destroy', () => {
                            destroyed = true;
                        }, message);
                        message.connectObject('notify::mapped', () => {
                            if (message.mapped && !destroyed)
                                notification.acknowledged = true;
                        }, 'notify::translation-x', () => {
                            if (message.translation_x !== 0)
                                section.motion.finish();
                        }, 'destroy', () => this.messages.delete(notification), this);
                        section.cards.add_child(message);
                        this.tray._styleMessage(message);
                        this.tray._extension._features.get('notification-swipe')?._watchMessage(message, null, false, true);
                    }
                    if (section.cards.get_child_at_index(i) !== message)
                        section.cards.set_child_at_index(message, i);
                    const state = this.tray._messages.get(message);
                    this.tray._syncMessage(message, state, false, i === 0 ? this.stackCount(device.id, notifications.length) : 0);
                });
                for (const [slot, i] of slots) {
                    if (section.cards.get_child_at_index(i) !== slot)
                        section.cards.set_child_at_index(slot, i);
                }
                if (collapsed.has(section)) {
                    this._promoteCard(section, collapsed.get(section), notifications.length, duration);
                } else {
                    section.syncExpanded(false);
                }
            });
            const ordered = [...view.messages.filter(message => message.phoneSectionOrder === undefined),
                ...view.messages.filter(message => message.phoneSectionOrder !== undefined)
                    .sort((a, b) => a.phoneSectionOrder - b.phoneSectionOrder)];
            if (ordered.some((message, i) => view.messages[i] !== message)) {
                view.messages.splice(0, view.messages.length, ...ordered);
                view.layout_manager.layout_changed();
            }
            // Destroying a stock wrapper updates messages; keep the list's placeholder
            // and footer bindings current even if the last section was the only row.
            if (wasEmpty !== view.empty)
                view.notify('empty');
            if (couldClear !== view.canClear)
                view.notify('can-clear');
        } finally {
            this.syncing = false;
        }
    }

    _closeSlot(parent, slot, height, duration, index = null) {
        if (index === null)
            parent.add_child(slot);
        else
            parent.insert_child_at_index(slot, index);
        this.tray._removalMotion.resize(slot, Math.round(height), 0, duration, () => slot.destroy());
    }

    _promoteCard(section, from, count, duration) {
        const removals = this.tray._removalMotion;
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const plateHeight = section.platesButton.allocation.get_height();
        const target = Math.min(2, count - 1) * 6 * scale;
        const resizePlates = section.platesButton.visible && plateHeight > target;
        if (resizePlates) {
            removals.resize(section.platesButton, Math.round(plateHeight), target, duration,
                () => section.syncExpanded(false));
        }
        section.syncExpanded(false);
        if (from === null)
            return;
        const front = section.getCards()[0];
        const [, height] = front.get_preferred_height(section.cards.allocation.get_width());
        if (Math.round(from) === Math.round(height))
            return;
        const clip = front.clip_to_allocation;
        front.clip_to_allocation = true;
        removals.resize(front, Math.round(from), Math.round(height), duration, () => { front.clip_to_allocation = clip; });
    }

    syncBanner(message, state) {
        const device = this.device(message.notification);
        if (!device) {
            state.phoneLabel?.destroy();
            state.phoneLabel = null;
            return;
        }
        if (!state.phoneLabel) {
            state.phoneLabel = stable(new St.BoxLayout({style_class: 'andromeda-phone-notification-banner'}));
            state.phoneLabel.add_child(this.icon(14));
            state.phoneName = new St.Label({x_expand: true, y_align: Clutter.ActorAlign.CENTER});
            state.phoneName.clutter_text.set({ellipsize: Pango.EllipsizeMode.END, single_line_mode: true});
            state.phoneLabel.add_child(state.phoneName);
            state.vbox.insert_child_at_index(state.phoneLabel, 0);
        }
        state.phoneName.text = device.name || 'Phone';
    }

    clear(id) {
        if (!this.phone?._enabled)
            return;
        this._clearing.add(id);
        // Snapshot: a destroy signal can remove a source and update the device list.
        try {
            for (const [notification, device] of [...this._devices]) {
                if (device.id === id && notification.source.notifications.includes(notification))
                    notification.destroy(MessageTray.NotificationDestroyedReason.DISMISSED);
            }
        } finally {
            this._clearing.delete(id);
        }
    }

    stackCount(id, count) {
        return this.collapsed.has(id) && count > 1 ? count : 0;
    }

    // The counted pill on a collapsed stack's newest card expands the section.
    expandStack(message) {
        const section = [...this.sections.values()].find(item => item.getCards()[0] === message);
        if (!this.phone?._enabled || !section || !this.stackCount(section.deviceId, section.getCards().length))
            return false;
        section.setExpanded(true);
        return true;
    }

    open(id) {
        if (!this.phone?._enabled)
            return;
        this.tray._panel.menu.close({animate: false});
        this.phone.selectedId = id;
        this.phone.open();
    }

    destroy() {
        this.phone?.disconnectObject(this);
        this.phone = null;
        for (const section of this.sections.values()) {
            section.disconnectObject(this);
            section.motion.destroy();
        }
        for (const message of this.messages.values()) {
            message.disconnectObject(this);
            message.destroy();
        }
        this.messages.clear();
        for (const section of this.sections.values())
            section.get_parent().destroy();
        this.sections.clear();
        this._live.clear();
        this._clearing.clear();
        this._devices.clear();
        this._phones = [];
        this.collapsed.clear();
    }
}
