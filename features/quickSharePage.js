import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {Switch} from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {stableTree} from '../lib/a11y.js';
import {SHARE_VISIBILITIES} from '../lib/quickShare.js';

const VERTICAL = Clutter.Orientation.VERTICAL;
const CENTER = Clutter.ActorAlign.CENTER;

// Containers that hide children or are never focused keep a persistent accessible state.
function box(properties) {
    const actor = new St.BoxLayout(properties);
    actor.add_accessible_state(Atk.StateType.HORIZONTAL);
    return actor;
}

function label(text, styleClass, properties = {}) {
    const actor = new St.Label({text, style_class: styleClass, y_align: CENTER, ...properties});
    actor.clutter_text.ellipsize = Pango.EllipsizeMode.END;
    return actor;
}

function helperLabel(properties = {}) {
    const actor = new St.Label({style_class: 'andromeda-quick-share-helper', x_align: CENTER, ...properties});
    actor.clutter_text.set({line_wrap: true,
        line_wrap_mode: Pango.WrapMode.WORD_CHAR, ellipsize: Pango.EllipsizeMode.NONE});
    return actor;
}

// Device card with visibility segments, trusted devices, then Send and Received tiles.
export class QuickSharePage {
    constructor(gicon, actions) {
        this.actor = box({orientation: VERTICAL, style_class: 'andromeda-quick-share-page', x_expand: true});
        const card = box({orientation: VERTICAL, style_class: 'andromeda-quick-share-card'});
        const device = box({style_class: 'andromeda-quick-share-device'});
        this._avatarIcon = new St.Icon({gicon, icon_size: 24});
        const avatar = new St.Bin({style_class: 'andromeda-quick-share-avatar', y_align: CENTER,
            child: this._avatarIcon});
        avatar.add_accessible_state(Atk.StateType.HORIZONTAL);
        device.add_child(avatar);
        const labels = box({orientation: VERTICAL, style_class: 'andromeda-quick-share-labels',
            x_expand: true, y_align: CENTER});
        this.nameLabel = label('', 'andromeda-quick-share-name');
        this.statusLabel = label('', 'andromeda-quick-share-status');
        labels.add_child(this.nameLabel);
        labels.add_child(this.statusLabel);
        device.add_child(labels);
        this.renameButton = new St.Button({style_class: 'andromeda-quick-share-rename', can_focus: true,
            y_align: CENTER, accessible_name: 'Rename this computer',
            child: new St.Icon({icon_name: 'document-edit-symbolic', icon_size: 20})});
        this.renameButton.connect('clicked', () => actions.rename());
        device.add_child(this.renameButton);
        card.add_child(device);

        const choice = box({orientation: VERTICAL, style_class: 'andromeda-quick-share-choice'});
        const segments = box({style_class: 'andromeda-quick-share-segments', x_expand: true});
        segments.layout_manager.homogeneous = true;
        this.segments = new Map();
        this._checks = new Map();
        for (const [index, [id]] of SHARE_VISIBILITIES.entries()) {
            const content = box({style_class: 'andromeda-quick-share-segment-content', x_align: CENTER});
            const check = new St.Icon({icon_name: 'object-select-symbolic', icon_size: 16, visible: false,
                y_align: CENTER});
            content.add_child(check);
            content.add_child(label('', 'andromeda-quick-share-segment-label'));
            const segment = new St.Button({can_focus: true, x_expand: true, child: content,
                accessible_role: Atk.Role.RADIO_BUTTON,
                style_class: `andromeda-quick-share-segment${index === 0 ? ' andromeda-quick-share-segment-first'
                    : index === SHARE_VISIBILITIES.length - 1 ? ' andromeda-quick-share-segment-last' : ''}`});
            segment.connect('clicked', () => actions.visibility(id));
            segments.add_child(segment);
            this.segments.set(id, segment);
            this._checks.set(id, check);
        }
        choice.add_child(segments);
        const help = box({orientation: VERTICAL, style_class: 'andromeda-quick-share-help'});
        this.helperLabel = helperLabel();
        this.noticeLabel = helperLabel({visible: false});
        help.add_child(this.helperLabel);
        help.add_child(this.noticeLabel);
        help.add_child(helperLabel({
            text: 'iPhone and other devices can share with this computer using the LocalSend app on the same Wi-Fi.',
        }));
        choice.add_child(help);
        card.add_child(choice);
        this.actor.add_child(card);

        this._trustedDevices = box({orientation: VERTICAL, style_class: 'andromeda-quick-share-trusted-devices',
            visible: false});
        this._trustedDevices.add_child(label('Trusted devices', 'andromeda-quick-share-tile-label'));
        this._trustedRows = new Map();
        this._trustPhone = actions.trustPhone;
        this._linkPhoneButton = this._tile('phone-symbolic', 'Link a phone to trust it', actions.linkPhone);
        this._linkPhoneButton.add_style_class_name('andromeda-quick-share-trust-row');
        this._trustedDevices.add_child(this._linkPhoneButton);
        this.actor.add_child(this._trustedDevices);

        const tiles = box({orientation: VERTICAL, style_class: 'andromeda-quick-share-actions', x_expand: true});
        const sendRow = box({style_class: 'andromeda-quick-share-actions'});
        sendRow.layout_manager.homogeneous = true;
        this.sendButton = this._tile('document-send-symbolic', 'Send files', actions.send, true);
        this.sendTextButton = this._tile('edit-paste-symbolic', 'Send copied text', actions.sendText, true);
        this.receivedButton = this._tile('folder-download-symbolic', 'Received', actions.received, true);
        this.receivedButton.accessible_name = 'Received files';
        sendRow.add_child(this.sendButton);
        sendRow.add_child(this.sendTextButton);
        tiles.add_child(sendRow);
        tiles.add_child(this.receivedButton);
        this.actor.add_child(tiles);
    }

    _tile(iconName, text, callback, wrap = false) {
        const content = box({style_class: 'andromeda-quick-share-tile-content', x_expand: true});
        content.add_child(new St.Icon({icon_name: iconName, icon_size: 22, y_align: CENTER}));
        const title = label(text, 'andromeda-quick-share-tile-label');
        if (wrap) {
            content.request_mode = Clutter.RequestMode.HEIGHT_FOR_WIDTH;
            title.clutter_text.set({line_wrap: true, line_wrap_mode: Pango.WrapMode.WORD_CHAR,
                ellipsize: Pango.EllipsizeMode.NONE});
        }
        content.add_child(title);
        const button = new St.Button({style_class: 'andromeda-quick-share-tile', can_focus: true, x_expand: true,
            accessible_name: text, child: content});
        button.connect('clicked', () => callback());
        return button;
    }

    setDeviceIcon(gicon) {
        this._avatarIcon.gicon = gicon;
    }

    _trustRow(id) {
        const content = box({style_class: 'andromeda-quick-share-tile-content', x_expand: true,
            request_mode: Clutter.RequestMode.HEIGHT_FOR_WIDTH});
        const labels = box({orientation: VERTICAL, style_class: 'andromeda-quick-share-labels', x_expand: true,
            y_align: CENTER});
        const title = label('', 'andromeda-quick-share-tile-label');
        const subtitle = label('Files arrive without asking', 'andromeda-quick-share-status');
        for (const actor of [title, subtitle])
            actor.clutter_text.set({line_wrap: true, line_wrap_mode: Pango.WrapMode.WORD_CHAR,
                ellipsize: Pango.EllipsizeMode.NONE});
        labels.add_child(title);
        labels.add_child(subtitle);
        content.add_child(labels);
        const toggle = new Switch(false);
        toggle.reactive = toggle.can_focus = false;
        toggle.accessible_role = Atk.Role.REDUNDANT_OBJECT;
        stableTree(toggle);
        content.add_child(toggle);
        const button = new St.Button({style_class: 'andromeda-quick-share-tile andromeda-quick-share-trust-row',
            child: content, can_focus: true, x_expand: true, accessible_role: Atk.Role.SWITCH});
        try {
            button.get_accessible()?.set_description(subtitle.text);
        } catch {
            // Keep the trust switch usable if the accessible object is unavailable.
        }
        button.connect('clicked', () => this._trustPhone(id, !toggle.state));
        this._trustedDevices.add_child(button);
        const row = {button, title, toggle};
        this._trustedRows.set(id, row);
        return row;
    }

    syncTrustedDevices(devices) {
        this._trustedDevices.visible = devices !== null;
        this._linkPhoneButton.visible = devices?.length === 0;
        const rows = devices ?? [];
        for (const [id, {button}] of this._trustedRows) {
            if (!rows.some(device => device.id === id)) {
                button.destroy();
                this._trustedRows.delete(id);
            }
        }
        for (const [index, device] of rows.entries()) {
            const {button, title, toggle} = this._trustedRows.get(device.id) ?? this._trustRow(device.id);
            // The heading and the empty-state row precede the switch rows.
            if (this._trustedDevices.get_child_at_index(index + 2) !== button)
                this._trustedDevices.set_child_at_index(button, index + 2);
            title.text = button.accessible_name = device.name;
            toggle.state = device.quickShareTrusted;
            if (toggle.state)
                button.add_accessible_state(Atk.StateType.CHECKED);
            else
                button.remove_accessible_state(Atk.StateType.CHECKED);
        }
    }

    sync({name, status, helper, notice, segments}) {
        this.nameLabel.text = name;
        this.statusLabel.text = status;
        this.helperLabel.text = helper;
        this.noticeLabel.text = notice;
        this.noticeLabel.visible = Boolean(notice);
        for (const {id, title, label: text, checked} of segments) {
            const segment = this.segments.get(id);
            if (!segment)
                continue;
            segment.child.get_last_child().text = text;
            segment.accessible_name = title;
            segment.checked = checked;
            this._checks.get(id).visible = checked;
        }
    }
}
