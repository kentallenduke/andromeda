import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {nudgePosition} from './nudgePosition.js';
import {addSoftShadow, removeSoftShadow, ShadowedBoxLayout} from './softShadow.js';

const LEAVE_MS = 1000;

function animationsEnabled() {
    const settings = St.Settings.get();
    return settings.enable_animations && settings.reducedMotion !== St.ReducedMotion.REDUCE;
}

export class NudgeCard {
    constructor({gicon, iconName, title, body, buttonLabel, onButton, hideMs}) {
        this._hideMs = hideMs;
        this._timeout = 0;
        const vertical = Clutter.Orientation.VERTICAL;
        this.actor = new ShadowedBoxLayout({
            style_class: 'andromeda-nudge-card', orientation: vertical, reactive: true, track_hover: true,
            accessible_role: Atk.Role.NOTIFICATION, accessible_name: `${title}. ${body}`,
            offscreen_redirect: Clutter.OffscreenRedirect.AUTOMATIC_FOR_OPACITY,
        });
        const row = new St.BoxLayout({style_class: 'andromeda-nudge-card-row'});
        const plate = new St.Bin({
            style_class: 'andromeda-nudge-card-icon', y_align: Clutter.ActorAlign.START,
            child: new St.Icon(gicon ? {gicon} : {icon_name: iconName}),
        });
        const text = new St.BoxLayout({
            style_class: 'andromeda-nudge-card-text', orientation: vertical, x_expand: true,
        });
        for (const [role, value] of [['title', title], ['body', body]]) {
            const label = new St.Label({style_class: `andromeda-nudge-card-${role}`, text: value});
            label.clutter_text.set({
                line_wrap: true, line_wrap_mode: Pango.WrapMode.WORD_CHAR, ellipsize: Pango.EllipsizeMode.NONE,
            });
            text.add_child(label);
        }
        row.add_child(plate);
        row.add_child(text);
        for (const actor of [this.actor, row, plate, text])
            actor.add_accessible_state(Atk.StateType.HORIZONTAL);
        this.actor.add_child(row);
        if (buttonLabel) {
            this.button = new St.Button({
                style_class: 'andromeda-nudge-card-button', label: buttonLabel,
                reactive: true, can_focus: false, x_align: Clutter.ActorAlign.END,
            });
            this.button.add_accessible_state(Atk.StateType.HORIZONTAL);
            this.actor.add_child(this.button);
            this.button.connectObject('clicked', () => {
                this.hide();
                onButton();
            }, this);
        }
        this.actor.connectObject('notify::hover', () => this._hoverChanged(), this);
        addSoftShadow(this.actor, {radius: 24});

        // GNOME owns the tracked actor's fullscreen visibility. Keep the
        // card inside it so leaving fullscreen can't make a dismissed card reappear.
        this._chrome = new Clutter.Actor({layout_manager: new Clutter.BinLayout()});
        this.actor.hide();
        this._chrome.add_child(this.actor);
        Main.layoutManager.addTopChrome(this._chrome, {trackFullscreen: true});
        global.display.connectObject('in-fullscreen-changed', () => {
            if (this._anchor?.monitor.inFullscreen)
                this.hide();
        }, this);
        Main.layoutManager.connectObject('monitors-changed', () => this.hide(), this);
    }

    get visible() {
        return !!this._anchor;
    }

    setButtonVisible(visible) {
        if (!this.button || this.button.visible === visible)
            return;
        this.button.visible = visible;
        if (this.visible)
            this._place();
    }

    _place() {
        const card = this.actor;
        const {rect, monitor, workArea, inset = 8} = this._anchor;
        const area = workArea ? Main.layoutManager.getWorkAreaForMonitor(monitor.index) : monitor;
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const node = card.get_theme_node();
        const layout = card.layout_manager;
        const [, naturalWidth] = node.adjust_preferred_width(...layout.get_preferred_width(card, -1));
        const width = Math.round(Math.min(naturalWidth, Math.max(1, area.width - 2 * inset * scale)));
        const [, naturalHeight] = node.adjust_preferred_height(
            ...layout.get_preferred_height(card, node.adjust_for_width(width)));
        const height = Math.ceil(naturalHeight);
        const {x, y, pivotX, pivotY} = nudgePosition(rect, {width, height}, area, scale, this._anchor);
        this._chrome.show();
        card.set_size(width, height);
        this._chrome.set_position(x, y);
        card.set_pivot_point(pivotX, pivotY);
    }

    // The rect and monitor are in stage coordinates. Gap, offset and inset are in CSS pixels.
    show(anchor) {
        if (this.visible) {
            this.restartTimeout();
            return true;
        }
        if (!anchor.monitor || anchor.monitor.inFullscreen)
            return false;

        this._anchor = anchor;
        this._remaining = this._hideMs;
        global.compositor.disable_unredirect();
        const card = this.actor;
        const animate = animationsEnabled();
        card.opacity = animate ? 0 : 255;
        card.set_scale(animate ? 0.96 : 1, animate ? 0.96 : 1);
        card.show();
        this._place();
        this._chrome.get_parent().set_child_above_sibling(this._chrome, null);
        if (animate) {
            card.ease({opacity: 255, scale_x: 1, scale_y: 1, duration: 200,
                mode: Clutter.AnimationMode.EASE_OUT_CUBIC});
        }
        this._startTimer(this._hideMs);
        return true;
    }

    restartTimeout() {
        this._cancelFade();
        this._startTimer(this._hideMs);
    }

    _startTimer(ms) {
        this._stopTimer();
        this._remaining = ms;
        if (this.actor.hover)
            return;
        this._deadline = GLib.get_monotonic_time() + ms * 1000;
        this._timeout = GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, ms, () => {
            this._timeout = 0;
            this._remaining = 0;
            if (!animationsEnabled()) {
                this.hide();
                return;
            }
            this._fading = true;
            this.actor.ease({opacity: 0, duration: 150, mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                onComplete: () => this.hide()});
        });
    }

    _stopTimer() {
        if (this._timeout)
            GLib.source_remove(this._timeout);
        this._timeout = 0;
    }

    _cancelFade() {
        if (!this._fading)
            return;
        this._fading = false;
        this.actor.remove_transition('opacity');
        this.actor.opacity = 255;
    }

    _hoverChanged() {
        if (!this._anchor)
            return;
        if (this.actor.hover) {
            this._cancelFade();
            if (this._timeout) {
                this._remaining = Math.ceil((this._deadline - GLib.get_monotonic_time()) / 1000);
                this._stopTimer();
            }
        } else {
            this._startTimer(Math.max(LEAVE_MS, this._remaining));
        }
    }

    hide() {
        if (!this._anchor)
            return;
        this._anchor = null;
        this._fading = false;
        this._stopTimer();
        this.actor.remove_all_transitions();
        this.actor.hide();
        global.compositor.enable_unredirect();
    }

    destroy() {
        this.hide();
        Main.layoutManager.disconnectObject(this);
        global.display.disconnectObject(this);
        this.button?.disconnectObject(this);
        this.actor.disconnectObject(this);
        removeSoftShadow(this.actor);
        this._chrome.destroy();
        this._chrome = this.actor = this.button = null;
    }
}
