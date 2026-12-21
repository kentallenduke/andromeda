import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {paintBattery, batteryIconSize, phoneBatteryState} from '../battery.js';
import {canInstallWithDnf, phoneFirewallHint} from '../../lib/compatibility.js';
import {openAnchoredPopup, closeAnchoredPopup} from '../../lib/popupMotion.js';
import {registerGlassProvider, unregisterGlassProvider} from '../../lib/glassRegistration.js';
import {addSoftShadow, ShadowedBoxLayout} from '../../lib/softShadow.js';
import {animationsEnabled} from '../../lib/titlePan.js';
import {setLabelLayoutAttributes, setLabelLineHeight, TextRow} from '../../lib/textLayout.js';
import {setReactiveQuiet} from '../../lib/quietReactive.js';

const vertical = Clutter.Orientation.VERTICAL;
function box(properties = {}) {
    const actor = new St.BoxLayout(properties);
    actor.add_accessible_state(Atk.StateType.HORIZONTAL);
    return actor;
}
function label(text, style = 'body') {
    const actor = new St.Label({text, style_class: `andromeda-phone-${style}`, x_expand: true,
        y_align: Clutter.ActorAlign.CENTER});
    actor.clutter_text.line_wrap = true;
    actor.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
    const singleLine = ['name', 'device-name'].includes(style);
    actor.clutter_text.ellipsize = singleLine ? Pango.EllipsizeMode.END : Pango.EllipsizeMode.NONE;
    if (singleLine)
        actor.clutter_text.line_wrap = false;
    if (style === 'tile-label')
        actor.clutter_text.ellipsize = Pango.EllipsizeMode.END;
    if (['body', 'note', 'step-copy'].includes(style)) {
        const size = style === 'note' ? 12 : 14;
        setLabelLineHeight(actor, size, size * (style === 'step-copy' ? 1.35 : 1.45));
    }
    if (style === 'key') {
        setLabelLayoutAttributes(actor, (attrs, resourceScale) => {
            const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
            attrs.change(Pango.attr_letter_spacing_new(Math.round(3 * scale * resourceScale * Pango.SCALE)));
            attrs.change(Pango.attr_font_features_new('tnum=1'));
        });
    }
    return actor;
}
const iconDirectory = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent().get_parent().get_child('icons');
const icon = (name, size = 22) => new St.Icon({...(['phone-symbolic', 'mobile-off-symbolic', 'phone-locate-symbolic'].includes(name)
    ? {gicon: new Gio.FileIcon({file: iconDirectory.get_child(`${name}.svg`)})} : {icon_name: name}), icon_size: size,
    y_align: Clutter.ActorAlign.CENTER});

const WaitingArc = GObject.registerClass(class WaitingArc extends St.DrawingArea {
    _init() {
        super._init({style_class: 'andromeda-phone-spinner'});
        this.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._angle = 0;
        this._timeline = new Clutter.Timeline({duration: 1200, repeat_count: -1, actor: this});
        this._timeline.connectObject('new-frame', () => {
            this._angle = this._timeline.get_progress() * Math.PI * 2;
            this.queue_repaint();
        }, this);
        const sync = () => {
            this._timeline.stop();
            if (this.mapped && this.get_stage() && animationsEnabled())
                this._timeline.start();
            this.queue_repaint();
        };
        this.connect('notify::mapped', sync);
        St.Settings.get().connectObject('notify::enable-animations', sync,
            'notify::reduced-motion', sync, this);
        this.connect('repaint', () => {
            const cr = this.get_context();
            const [w, h] = this.get_surface_size();
            const color = this.get_theme_node().get_foreground_color();
            cr.setSourceRGBA(color.red / 255, color.green / 255, color.blue / 255, color.alpha / 255);
            cr.setLineWidth(2 * St.ThemeContext.get_for_stage(global.stage).scale_factor);
            cr.arc(w / 2, h / 2, Math.min(w, h) * 0.35, this._angle, this._angle + Math.PI * 1.5);
            cr.stroke();
            cr.$dispose();
        });
        this.connect('destroy', () => {
            this._timeline.stop();
            this._timeline.disconnectObject(this);
            St.Settings.get().disconnectObject(this);
        });
    }
});

const PhoneScrollView = GObject.registerClass(class PhoneScrollView extends St.ScrollView {
    vfunc_get_preferred_height(forWidth) {
        const node = this.get_theme_node();
        const child = this.get_child();
        // St subtracts a scrollbar gutter in this size request. With overlay
        // scrollbars, allocation gives the child the full content width.
        const height = child ? child.get_preferred_height(node.adjust_for_width(forWidth))[1] : 0;
        return node.adjust_preferred_height(0, height);
    }
});

// Places the panel in its own allocation, from the height it is actually given, so a
// re-render (battery, status, Files) never paints a frame at the previous height's
// position, which ran the panel down over the taskbar.
const PanelAnchor = GObject.registerClass(class PanelAnchor extends Clutter.Constraint {
    _init() {
        super._init();
        this.anchor = null;
    }

    vfunc_update_allocation(_actor, box) {
        const anchor = this.anchor;
        if (!anchor)
            return;
        const width = box.get_width(), height = box.get_height();
        const {edge, x, y, gap, margin, area} = anchor;
        let left, top;
        if (edge === 'bottom') {
            left = Math.max(area.x + margin, Math.min(x - width / 2, area.x + area.width - width - margin));
            top = y - gap - height;
        } else {
            left = edge === 'left' ? x + gap : x - gap - width;
            top = Math.max(area.y + margin, Math.min(y - height / 2, area.y + area.height - height - margin));
        }
        box.init_rect(Math.round(left), Math.round(top), width, height);
    }
});

const PhoneSurface = GObject.registerClass(
class PhoneSurface extends ShadowedBoxLayout {
    // The panel holds key focus on open. St's :focus would restyle every control.
    vfunc_key_focus_in() {}
});

// Ordinary popup: no modal dialog or stage grab. A null-stage filter observes
// outside presses (including client windows) without blocking where the user acts.
export class PhonePanel {
    constructor(feature) {
        this._feature = feature;
        this.isOpen = false;
        this._refreshTimeout = 0;
        this._refreshDeviceId = null;
        this._refreshTimedOut = false;
        this._pairingDeadline = null;
        this._pairingFailure = null;
        this.actor = new PhoneSurface({orientation: vertical, style_class: 'andromeda-phone-panel',
            visible: false, reactive: true, can_focus: true, accessible_name: 'Phone Link',
            accessible_role: Atk.Role.PANEL});
        this.actor.add_accessible_state(Atk.StateType.HORIZONTAL);
        addSoftShadow(this.actor, {radius: 36});
        // Fade the panel and cards together. The actor's volume includes the shadow
        // so Clutter's flatten effect can size its framebuffer before the shadow effect runs.
        this.actor.set_offscreen_redirect(Clutter.OffscreenRedirect.AUTOMATIC_FOR_OPACITY);
        this._anchor = new PanelAnchor();
        this.actor.add_constraint(this._anchor);
        this._scroll = new PhoneScrollView({overlay_scrollbars: true,
            hscrollbar_policy: St.PolicyType.NEVER, vscrollbar_policy: St.PolicyType.AUTOMATIC});
        this._scroll.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._content = box({orientation: vertical, style_class: 'andromeda-phone-content'});
        this._scroll.set_child(this._content);
        this.actor.add_child(this._scroll);
        this.actor.connect('captured-event', (_actor, event) => this._keyPress(event));
        Main.layoutManager.connectObject('monitors-changed', () => this.close(false), this);
        Main.overview.connectObject('showing', () => this.close(false), this);
        Main.layoutManager.addTopChrome(this.actor);
        // The height follows the phone's state. Capturing the whole column keeps the glass while the panel grows.
        this._glass = registerGlassProvider(update => update(this.actor, () => ({flatten: true, sources: [{actor: this.actor}],
            captureBounds: rect => {
                const area = this._anchor.anchor?.area;
                return area ? {...rect, y: area.y, height: area.height} : rect;
            }})));
    }

    open(button) {
        this.button?.disconnectObject(this);
        this.button = button;
        button.connectObject('destroy', () => this._feature.close(false), this);
        this.isOpen = true;
        setReactiveQuiet(this.actor, true);
        this.actor.can_focus = true;
        this.actor.remove_style_class_name('keyboard');
        this._signature = null;
        this.render();
        // render() has placed it before the first frame: right after login the main loop is
        // busy, and an idle ran late enough to paint the fade-in at the old (0, 0).
        openAnchoredPopup(this.actor, this._anchor.anchor?.edge ?? 'bottom');
        this.actor.grab_key_focus();
        if (!this._filter) {
            this._filter = Clutter.Event.add_filter(null, event => {
                if (!this.isOpen)
                    return Clutter.EVENT_PROPAGATE;
                if ([Clutter.EventType.BUTTON_PRESS, Clutter.EventType.TOUCH_BEGIN].includes(event.type())) {
                    this.actor.remove_style_class_name('keyboard');
                    // Filters run before picking, and the stage gets no motion over
                    // Wayland windows, so the event actor can still be the panel: pick here.
                    const target = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, ...event.get_coords());
                    if (!target || (!this.actor.contains(target) && !this.button?.contains(target)))
                        this._feature.close();
                }
                return Clutter.EVENT_PROPAGATE;
            });
        }
    }

    _keyPress(event) {
        if (!this.isOpen)
            return Clutter.EVENT_STOP;
        if (event.type() !== Clutter.EventType.KEY_PRESS)
            return Clutter.EVENT_PROPAGATE;
        this.actor.add_style_class_name('keyboard');
        const key = event.get_key_symbol();
        if (key === Clutter.KEY_Escape) {
            this._feature.close();
            return Clutter.EVENT_STOP;
        }
        if ([Clutter.KEY_Tab, Clutter.KEY_ISO_Left_Tab].includes(key)) {
            const backward = key === Clutter.KEY_ISO_Left_Tab ||
                !!(event.get_state() & Clutter.ModifierType.SHIFT_MASK);
            // The panel itself can take focus, and St never navigates into a focusable
            // widget's children, so move through the scrolled content instead.
            const focus = global.stage.key_focus;
            this._scroll.navigate_focus(focus === this.actor ? null : focus,
                backward ? St.DirectionType.TAB_BACKWARD : St.DirectionType.TAB_FORWARD, true);
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    }

    render() {
        if (!this.isOpen)
            return;
        const feature = this._feature;
        const view = feature.view;
        if (this._refreshDeviceId !== null && (view.state !== 'disconnected' || view.device.id !== this._refreshDeviceId))
            this._clearRefresh();
        const pairing = view.state === 'pairing' ? feature.pairing : null;
        const failure = this._pairingFailure;
        if (failure && pairing && (pairing.incoming || pairing.id !== failure.id || pairing.key !== failure.key))
            this._pairingFailure = null;
        const failedPhone = this._pairingFailure && view.discovered.find(phone => phone.id === this._pairingFailure.id);
        if (!failedPhone && !pairing)
            this._pairingFailure = null;
        if (failedPhone && failure.retry && !pairing && ['discover', 'connected', 'disconnected'].includes(view.state) &&
            !feature.devices.hasOutgoingPair(failure.id, failure.key)) {
            this._pairingFailure = null;
            feature.pair(failure.id);
            return;
        }
        this._syncPairingDeadline(this._pairingFailure || pairing?.incoming ? null : pairing);
        const facts = {view, status: feature.status, pairing: this._pairingFailure ? null : pairing, failedPhone,
            computerName: feature.computerName, chooser: this._chooserOpen, canSend: feature.canSendFiles,
            searching: !!this._refreshTimeout, refreshTimedOut: this._refreshTimedOut};
        const signature = JSON.stringify(facts);
        if (signature === this._signature)
            return;
        this._signature = signature;
        const focus = global.stage.key_focus;
        const focusKey = focus?._phoneFocusKey;
        const hadFocus = focus && this.actor.contains(focus);
        if (hadFocus)
            this.actor.grab_key_focus();
        this._content.destroy_all_children();
        this._focusTargets = new Map();
        this._render(facts);
        if (hadFocus && focusKey)
            this._focusTargets.get(focusKey)?.grab_key_focus();
        // The pill can move while the panel is open (apps opening on the bar).
        this._position();
    }

    _syncPairingDeadline(pairing) {
        if (pairing && pairing.id === this._pairingDeadline?.id && pairing.key === this._pairingDeadline.key)
            return;
        this._clearPairingDeadline();
        if (!pairing)
            return;
        const {id, key} = pairing;
        const deadline = this._pairingDeadline = {id, key, source: 0};
        // Give the daemon's 30 s expiry time to reach the panel first.
        deadline.source = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 35000, () => {
            if (this._pairingDeadline !== deadline)
                return GLib.SOURCE_REMOVE;
            this._pairingDeadline = null;
            const feature = this._feature;
            const current = feature.pairing;
            if (this.isOpen && feature.view.state === 'pairing' && current && !current.incoming &&
                current.id === id && current.key === key) {
                this._pairingFailure = {id, key};
                feature.cancelPair(id, key);
                feature.devices.refresh();
                this.render();
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    _clearPairingDeadline() {
        if (this._pairingDeadline)
            GLib.source_remove(this._pairingDeadline.source);
        this._pairingDeadline = null;
    }

    _retryPair(id) {
        const failure = this._pairingFailure;
        const feature = this._feature;
        if (failure?.id === id && feature.devices.hasOutgoingPair(id, failure.key)) {
            failure.retry = true;
            feature.cancelPair(id, failure.key);
            return;
        }
        this._pairingFailure = null;
        feature.pair(id);
    }

    _tryAgain(id) {
        if (!this.isOpen || this._refreshTimeout || !this._feature.devices.refresh())
            return;
        this._refreshDeviceId = id;
        this._refreshTimeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 5000, () => {
            this._refreshTimeout = 0;
            this._refreshTimedOut = true;
            if (this.isOpen)
                this.render();
            return GLib.SOURCE_REMOVE;
        });
        // Rebuilding destroys this button; let its key or button release finish first.
        this._feature._changed();
    }

    _clearRefresh() {
        if (this._refreshTimeout)
            GLib.source_remove(this._refreshTimeout);
        this._refreshTimeout = 0;
        this._refreshDeviceId = null;
        this._refreshTimedOut = false;
    }

    _button(text, action, key, primary = false, enabled = true) {
        const button = new St.Button({label: text, can_focus: enabled, reactive: enabled,
            opacity: enabled ? 255 : 110, y_align: Clutter.ActorAlign.CENTER,
            style_class: `andromeda-phone-button${primary ? ' andromeda-phone-primary' : ''}`});
        button._phoneFocusKey = key;
        if (enabled)
            this._focusTargets.set(key, button);
        button.connect('clicked', action);
        return button;
    }

    _iconButton(name, text, action, key) {
        const button = this._button('', action, key);
        button.style_class = 'andromeda-phone-icon-button';
        button.accessible_name = text;
        button.set_child(icon(name, 20));
        return button;
    }

    _settingsButton() {
        const button = this._iconButton('emblem-system-symbolic', 'Phone Link settings',
            () => this._feature.openPreferences(), 'settings');
        button.style_class = 'andromeda-phone-settings';
        return button;
    }

    _title(text) {
        const row = new TextRow({style_class: 'andromeda-phone-title-row'});
        row.add_accessible_state(Atk.StateType.HORIZONTAL);
        row.add_child(label(text, 'title'));
        row.add_child(this._settingsButton());
        this._content.add_child(row);
    }

    _header(text, glyph, paired = [], status = null) {
        const row = new TextRow({style_class: 'andromeda-phone-header'});
        row.add_accessible_state(Atk.StateType.HORIZONTAL);
        const avatar = new St.Bin({style_class: 'andromeda-phone-avatar', child: icon(glyph, 24),
            y_align: Clutter.ActorAlign.CENTER});
        avatar.add_accessible_state(Atk.StateType.HORIZONTAL);
        row.add_child(avatar);
        const details = box({orientation: vertical, style_class: 'andromeda-phone-details',
            x_expand: true, y_align: Clutter.ActorAlign.CENTER});
        if (paired.length > 1) {
            const chooser = this._button('', () => { this._chooserOpen = !this._chooserOpen; this.render(); }, 'chooser');
            chooser.style_class = 'andromeda-phone-chooser';
            chooser.x_align = Clutter.ActorAlign.START;
            chooser.accessible_name = `Choose phone, ${text}`;
            const name = box({style_class: 'andromeda-phone-name-row'});
            name.add_child(label(text, 'name'));
            name.add_child(icon('pan-down-symbolic', 18));
            chooser.set_child(name);
            details.add_child(chooser);
        } else {
            details.add_child(label(text, glyph === 'package-x-generic-symbolic' ? 'header-title' : 'name'));
        }
        if (status)
            details.add_child(status);
        row.add_child(details);
        row.add_child(this._settingsButton());
        this._content.add_child(row);
    }

    _card(text) {
        const card = box({style_class: 'andromeda-phone-card', orientation: vertical});
        card.add_child(label(text));
        this._content.add_child(card);
        return card;
    }

    _actions(...buttons) {
        const row = box({style_class: 'andromeda-phone-actions', x_expand: true,
            x_align: Clutter.ActorAlign.END});
        for (const button of buttons)
            row.add_child(button);
        this._content.add_child(row);
    }

    _body(text) {
        const body = label(text);
        body.add_style_class_name('andromeda-phone-instructions');
        this._content.add_child(body);
    }

    _note(text, command = null) {
        const card = box({style_class: 'andromeda-phone-card andromeda-phone-info'});
        const glyph = icon('dialog-information-symbolic', 18);
        glyph.y_align = Clutter.ActorAlign.START;
        glyph.set_style('margin-top: 1px;');
        card.add_child(glyph);
        const copy = label(text, 'note');
        if (command)
            copy.clutter_text.set_markup(`${GLib.markup_escape_text(text, -1)} <span weight="600">${GLib.markup_escape_text(command, -1)}</span>`);
        card.add_child(copy);
        this._content.add_child(card);
    }

    _group(rows) {
        const group = box({orientation: vertical, style_class: 'andromeda-phone-group'});
        rows.forEach((row, index) => {
            row.add_style_class_name('andromeda-phone-group-row');
            if (index === 0)
                row.add_style_class_name('andromeda-phone-group-first');
            if (index === rows.length - 1)
                row.add_style_class_name('andromeda-phone-group-last');
            group.add_child(row);
        });
        this._content.add_child(group);
    }

    _render({view, status, pairing, computerName, searching, refreshTimedOut, failedPhone, canSend}) {
        const feature = this._feature;
        const {device} = view;
        const state = view.state === 'pairing' && !pairing ? 'discover' : view.state;
        this._content.style_class = `andromeda-phone-content${state === 'discover' ? ' andromeda-phone-discover' : ''}`;
        this.actor.accessible_name = state === 'connected' ? device.name : 'Phone Link';
        if (state === 'connected') {
            const settings = feature._settings;
            this._connected({...view, localTiles: [
                ...canSend ? [['send', 'Send', 'Send files to phone', 'document-send-symbolic',
                    () => feature.sendFiles(device.id)]] : [],
                ['silent', 'Silent', 'Silence phone notifications', 'notifications-disabled-symbolic',
                    () => settings.set_boolean('phone-silent', !settings.get_boolean('phone-silent'))],
            ]});
        } else if (state === 'conflict') {
            this._header('Phone Link is off', 'mobile-off-symbolic');
            const name = status.conflict.name;
            this._card(`${name} is already linking this computer to your phone. Quit ${name} and Phone Link starts on its own.`);
            if (status.conflict.busName === 'org.kde.kdeconnect') {
                if (['/usr/share/nautilus-python/extensions/kdeconnect-share.py',
                    `${GLib.get_home_dir()}/.local/share/nautilus-python/extensions/kdeconnect-share.py`]
                    .some(path => GLib.file_test(path, GLib.FileTest.IS_REGULAR))) {
                    const dnf = canInstallWithDnf();
                    this._note("Files starts KDE Connect again each time it opens. To stop this, remove KDE Connect's Files plugin." +
                        (dnf ? ' On Fedora, run:' : ''), dnf ? 'sudo dnf remove kde-connect-nautilus' : null);
                }
                this._actions(this._button('Quit KDE Connect', () => feature.quitKdeConnect(), 'quit-kdeconnect', true));
            }
        } else if (state === 'missing') {
            this._header('Phone Link needs the Andromeda Connect service', 'package-x-generic-symbolic');
            this._actions(this._button('Close', () => feature.close(), 'close', true));
        } else if (state === 'failed') {
            this._header('Phone Link', 'mobile-off-symbolic');
            this._card(status.error || 'Phone Link stopped unexpectedly.');
            this._actions(this._button('Restart', () => feature.restart(), 'restart', true));
        } else if (state === 'disconnected') {
            this._header(device.name, 'mobile-off-symbolic', view.paired,
                label(refreshTimedOut ? 'Still not connected' : 'Not connected', 'subline'));
            this._chooserRows(view);
            const card = this._card('Open KDE Connect on your phone and connect it to the same Wi-Fi network as this computer.');
            card.add_child(label('Guest, hotel and office Wi-Fi often block this.', 'note'));
            const retry = this._button(searching ? '' : 'Try again', () => this._tryAgain(device.id), 'refresh', true);
            retry.add_style_class_name('andromeda-phone-refresh');
            if (searching) {
                const content = box({style_class: 'andromeda-phone-refresh-content', y_align: Clutter.ActorAlign.CENTER});
                const arc = new WaitingArc();
                arc.y_align = Clutter.ActorAlign.CENTER;
                content.add_child(arc);
                content.add_child(new St.Label({text: 'Searching…', y_align: Clutter.ActorAlign.CENTER}));
                retry.set_child(content);
                retry.accessible_name = `Searching for ${device.name}`;
            }
            this._actions(retry);
        } else if (state === 'pairing') {
            this._title(`Pair with ${pairing.name}`);
            this._body(pairing.incoming
                ? `${pairing.name} wants to pair with this computer. Check that your phone shows the same key:`
                : 'Accept the request on your phone. Check that it shows the same key:');
            const {id, key} = pairing;
            const digits = key?.match(/\b([0-9a-f]{8})$/i)?.[1];
            const verification = label(digits ? `${digits.slice(0, 4)} ${digits.slice(4)}` : key || '', 'key');
            verification.accessible_name = 'Verification key';
            this._content.add_child(verification);
            // A request from the phone waits on this computer's answer, not the phone's.
            if (!pairing.incoming) {
                const waiting = box({style_class: 'andromeda-phone-waiting'});
                waiting.add_child(new WaitingArc());
                waiting.add_child(label('Waiting for your phone', 'subline'));
                this._content.add_child(waiting);
            }
            if (pairing.incoming) {
                const enabled = Boolean(key);
                this._actions(this._button('Reject', () => feature.devices.cancelPair(id, null, key), 'reject', false, enabled),
                    this._button('Accept', () => feature.devices.acceptPair(id, key), 'accept', true, enabled));
            } else {
                this._actions(this._button('Cancel', () => feature.cancelPair(id, key), 'cancel'));
            }
        } else if (state === 'discover') {
            this._title('Connect your phone');
            this._group(['Install KDE Connect from the Play Store or F-Droid',
                'Connect both to the same Wi-Fi network', 'On your phone, this computer shows as '].map((text, i) => {
                const row = new TextRow({style_class: 'andromeda-phone-step'});
                row.add_accessible_state(Atk.StateType.HORIZONTAL);
                const number = new St.Bin({style_class: 'andromeda-phone-number',
                    y_align: Clutter.ActorAlign.CENTER, child: new St.Label({text: `${i + 1}`,
                        x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER})});
                number.add_accessible_state(Atk.StateType.HORIZONTAL);
                row.add_child(number);
                const copy = label(text, 'step-copy');
                // The label's own line-height attribute merges with the markup. A
                // markup line_height came out shorter than the font, so the name wrapped
                // onto the first line.
                if (i === 2)
                    copy.clutter_text.set_markup(`${text}<span weight="600">${GLib.markup_escape_text(computerName, -1)}</span>`);
                row.add_child(copy);
                return row;
            }));
            const nearby = box({style_class: 'andromeda-phone-section-row'});
            const title = label('Phones nearby', 'section-title');
            title.x_expand = false;
            nearby.add_child(title);
            nearby.add_child(new WaitingArc());
            this._content.add_child(nearby);
            if (view.discovered.length)
                this._group(view.discovered.map(phone => this._nearbyPhone(phone, phone === failedPhone, view.state !== 'pairing')));
            this._content.add_child(label('Looking for phones on this network', 'searching'));
            if (phoneFirewallHint())
                this._note('Your firewall must allow ports 1714-1764');
        } else {
            this._header('Phone Link', 'phone-symbolic');
            const row = box({style_class: 'andromeda-phone-waiting'});
            row.add_child(new WaitingArc());
            row.add_child(label('Starting Phone Link…', 'subline'));
            this._content.add_child(row);
        }
        if (failedPhone && ['connected', 'disconnected'].includes(state))
            this._group([this._nearbyPhone(failedPhone, true)]);
    }

    _nearbyPhone(phone, failed, canPair = true) {
        const row = new TextRow({style_class: 'andromeda-phone-device'});
        row.add_accessible_state(Atk.StateType.HORIZONTAL);
        row.add_child(icon(phone.type === 'tablet' ? 'tablet-symbolic' : 'phone-symbolic'));
        const name = label(phone.name, 'device-name');
        if (failed) {
            const text = box({orientation: vertical, x_expand: true, y_align: Clutter.ActorAlign.CENTER});
            text.add_child(name);
            text.add_child(label("Couldn't pair", 'subline'));
            row.add_child(text);
        } else {
            row.add_child(name);
        }
        row.add_child(this._button(failed ? 'Try again' : 'Pair',
            () => failed ? this._retryPair(phone.id) : this._feature.pair(phone.id),
            `pair:${phone.id}`, false, failed || canPair));
        return row;
    }

    _bindSilentTile(tile) {
        const settings = this._feature._settings;
        tile.toggle_mode = false;
        tile.accessible_role = Atk.Role.TOGGLE_BUTTON;
        const sync = () => {
            tile.checked = settings.get_boolean('phone-silent');
            if (tile.checked)
                tile.add_accessible_state(Atk.StateType.CHECKED);
            else
                tile.remove_accessible_state(Atk.StateType.CHECKED);
        };
        settings.connectObject('changed::phone-silent', sync, this);
        tile.connect('destroy', () => settings.disconnectObject(this));
        sync();
    }

    _connected(view) {
        const {device, paired, localTiles = []} = view;
        const feature = this._feature;
        const status = box({style_class: 'andromeda-phone-status'});
        if (device.battery) {
            const {level, charging} = device.battery;
            const state = phoneBatteryState(level, charging);
            const batteryStatus = box({style_class: 'andromeda-phone-status-item'});
            const batteryIcon = new St.DrawingArea({y_align: Clutter.ActorAlign.CENTER});
            const themeContext = St.ThemeContext.get_for_stage(global.stage);
            const repaint = () => batteryIcon.queue_repaint();
            const syncBattery = () => {
                batteryIcon.set_size(...batteryIconSize(state).map(size => size * themeContext.scale_factor));
                repaint();
            };
            batteryIcon.connect('repaint', () => {
                const cr = batteryIcon.get_context();
                const [, height] = batteryIcon.get_surface_size();
                paintBattery(cr, state, batteryIcon.get_theme_node().get_foreground_color(), height);
                cr.$dispose();
            });
            batteryIcon.connect('style-changed', repaint);
            themeContext.connectObject('notify::scale-factor', syncBattery, batteryIcon);
            batteryIcon.connect('destroy', () => themeContext.disconnectObject(batteryIcon));
            syncBattery();
            batteryStatus.add_child(batteryIcon);
            const battery = label(`${level}%`, 'subline');
            battery.x_expand = false;
            batteryStatus.add_child(battery);
            status.add_child(batteryStatus);
            const separator = label('·', 'subline');
            separator.x_expand = false;
            status.add_child(separator);
        }
        const link = label('Connected', 'subline');
        link.x_expand = false;
        status.add_child(link);
        this._header(device.name, 'phone-symbolic', paired, status);
        this._chooserRows(view);
        // [action, visible label, accessible name, glyph, callback]
        // The visible labels fit a quarter-width tile.
        const [filesText, filesName] = device.mountError ? ['Can’t open', 'Files unavailable']
            : device.mounting ? ['Opening…', 'Opening Files…'] : ['Files', 'Files'];
        const tiles = [
            ['ring', 'Locate', 'Locate phone', 'phone-locate-symbolic', () => feature.devices.ring(device.id)],
            ['mount', filesText, filesName, 'folder-remote-symbolic', () => feature.browseFiles(device.id)],
        ].filter(([action]) => device.actions[action]);
        tiles.push(...localTiles);
        const grid = tiles.length ? box({orientation: vertical, style_class: 'andromeda-phone-grid'}) : null;
        // Compact icon-over-label tiles, up to four to a row; a lone tile keeps half the row.
        const perRow = Math.max(2, Math.min(4, tiles.length));
        const tileWidth = Math.floor((344 - 8 * (perRow - 1)) / perRow) *
            St.ThemeContext.get_for_stage(global.stage).scale_factor;
        for (let i = 0; i < tiles.length; i += perRow) {
            const row = box({style_class: 'andromeda-phone-tiles', x_expand: true});
            for (const [action, text, name, glyph, callback] of tiles.slice(i, i + perRow)) {
                const button = this._button('', callback, action);
                if (action === 'mount' && device.mounting) {
                    button.reactive = false;
                    button.can_focus = false;
                }
                button.style_class = 'andromeda-phone-tile';
                button.accessible_name = name;
                if (action === 'silent')
                    this._bindSilentTile(button);
                button.width = tileWidth;
                const content = box({orientation: vertical, style_class: 'andromeda-phone-tile-content',
                    x_expand: true, x_align: Clutter.ActorAlign.FILL, y_align: Clutter.ActorAlign.CENTER});
                const glyphActor = icon(glyph);
                glyphActor.x_align = Clutter.ActorAlign.CENTER;
                content.add_child(glyphActor);
                const caption = label(text, 'tile-label');
                caption.x_expand = false;
                caption.x_align = Clutter.ActorAlign.CENTER;
                content.add_child(caption);
                button.set_child(content);
                row.add_child(button);
            }
            if (tiles.slice(i, i + perRow).length < perRow) {
                const spacer = new St.Widget({x_expand: true});
                spacer.add_accessible_state(Atk.StateType.HORIZONTAL);
                row.add_child(spacer);
            }
            grid.add_child(row);
        }
        if (grid)
            this._content.add_child(grid);
    }

    _chooserRows({paired}) {
        if (this._chooserOpen && paired.length > 1) {
            for (const phone of paired) {
                this._content.add_child(this._button(phone.name, () => {
                    this._feature.selectedId = phone.id;
                    this._chooserOpen = false;
                    this._feature._changed();
                }, `select:${phone.id}`));
            }
        }
    }

    // Stores where the panel hangs from; PanelAnchor applies it to whatever height the
    // content has in each layout pass. The bar's allocation is its resting box, unlike
    // its x/y (0 while it needs allocation) or a transform (mid-reveal translation).
    _position() {
        if (!this.isOpen || !this.button?.mapped)
            return;
        const bar = this.button._bar;
        const {x, y, width, height} = Main.layoutManager.getWorkAreaForMonitor(bar.monitorIndex);
        const area = {x, y, width, height};
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const gap = 8 * scale;
        const margin = 8 * scale;
        const {x1, y1, x2} = bar.allocation;
        const edge = bar._side ? bar._edgeName : 'bottom';
        const maxWidth = edge === 'bottom' ? width - 2 * margin
            : Math.min(width, edge === 'left' ? x + width - x2 - gap : x1 - gap - x) - margin;
        const maxHeight = edge === 'bottom' ? Math.min(height, y1 - gap - y) - margin : height - 2 * margin;
        this.actor.width = Math.max(1, Math.min(376 * scale, maxWidth));
        this._scroll.set_style(`max-height: ${Math.max(1, Math.floor(maxHeight / scale) - 32)}px;`);
        const [bx, by] = this.button.get_transformed_position();
        const anchor = {edge, gap, margin, area,
            x: edge === 'bottom' ? bx + this.button.width / 2 : edge === 'left' ? x2 : x1,
            y: edge === 'bottom' ? y1 : by + this.button.height / 2};
        if (JSON.stringify(anchor) !== JSON.stringify(this._anchor.anchor)) {
            this._anchor.anchor = anchor;
            this.actor.queue_relayout();
        }
    }

    close(animate = true) {
        if (this._filter)
            Clutter.Event.remove_filter(this._filter);
        this._filter = 0;
        if (global.stage.key_focus && this.actor.contains(global.stage.key_focus) && this.button?.mapped)
            this.button.grab_key_focus();
        this.button?.disconnectObject(this);
        this.button = null;
        this.isOpen = false;
        this._clearRefresh();
        this._clearPairingDeadline();
        this._pairingFailure = null;
        setReactiveQuiet(this.actor, false);
        this.actor.can_focus = false;
        if (animate && this.actor.visible) {
            closeAnchoredPopup(this.actor, this._anchor.anchor?.edge ?? 'bottom');
        } else {
            this.actor.remove_all_transitions();
            this.actor.hide();
        }
    }

    destroy() {
        this.close(false);
        Main.layoutManager.disconnectObject(this);
        Main.overview.disconnectObject(this);
        unregisterGlassProvider(this._glass);
        this.actor.destroy();
    }
}
