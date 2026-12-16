import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import St from '../lib/st.js';

import {adjustAnimationTime} from 'resource:///org/gnome/shell/misc/animationUtils.js';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {
    APPEAR_ANIMATION_DURATION, DISAPPEAR_ANIMATION_DURATION, CHIP_HEIGHT, CHIP_CORNER_RADIUS,
    CHIP_MIN_ANIMATION_WIDTH, MOVE_IN, MOVE_OUT, animationProgress, frames, roundRect,
} from './battery.js';
import {isDisposed} from '../lib/a11y.js';
import {DeskIcon} from '../lib/deskIcon.js';
import {cubicBezier} from '../lib/easing.js';
import {motionTime, STANDARD_DECELERATE, STANDARD_ACCELERATE} from '../lib/motion.js';

// A solid pill with a tinted copy of a top bar icon, grown over its button with the
// battery charging chip's timings and easing (StatusBarSystemEventAnimator.kt). The pill's
// color comes from the stylesheet, so dynamic color can theme it.
const ICON_SIZE = 16;
const HOLD_LENGTH = 1000;
const fadeIn = cubicBezier(...STANDARD_DECELERATE);
const fadeOut = cubicBezier(...STANDARD_ACCELERATE);
// When the chip's icon has faded in, for animations that should play on it.
const CONTENT_DELAY = motionTime(frames(10));

export class IconChip {
    constructor(button, sourceIcon) {
        this._button = button;
        this._buttonContainer = button.container;
        this._sourceIcon = sourceIcon;
        this._state = 'idle';
        this._replay = false;
        this._onShown = null;
        this._width = 0;
        this._height = 0;
        this._pillWidth = 0;
        this._iconSizeIdle = 0;
        this._actor = new St.Widget({
            reactive: false,
            opacity: 0,
            layout_manager: new Clutter.BinLayout(),
        });
        this._pill = new St.DrawingArea({
            style_class: 'chromeos-icon-chip',
            x_expand: true,
            y_expand: true,
        });
        this._pill.connectObject('repaint', pill => this._repaint(pill), this);
        // Mapped from the start, at zero opacity, so St has already loaded the tinted
        // texture when the chip first appears; recoloring on demand stutters.
        this.icon = new DeskIcon({
            style_class: 'chromeos-icon-chip-icon',
            icon_size: ICON_SIZE,
            opacity: 0,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            pivot_point: sourceIcon.pivot_point,
        });
        this._iconBinding = sourceIcon.bind_property('gicon', this.icon, 'gicon', GObject.BindingFlags.SYNC_CREATE);
        // Shell teardown can destroy either parent before the feature releases its chip.
        this._actor.connectObject('destroy', () => {
            this._actor = null;
            this._pill = null;
            this.icon = null;
            this._unbindIcon();
        }, this);
        sourceIcon.connectObject('notify::allocation', () => this._queueIconSizeSync(),
            'destroy', () => {
                this._sourceIcon = null;
                this._unbindIcon();
            }, this);
        this._actor.add_child(this._pill);
        this._actor.add_child(this.icon);
        Main.layoutManager.uiGroup.insert_child_above(this._actor, Main.layoutManager.panelBox);
        this._themeContext = St.ThemeContext.get_for_stage(global.stage);
        this._syncIconSize();
        Main.layoutManager.connectObject('monitors-changed', () => this._queueReset(), this);
        this._themeContext.connectObject('notify::scale-factor', () => this._queueReset(), this);
    }

    play(onShown = null) {
        if (!this._actor || !this._sourceIcon || !St.Settings.get().enable_animations || !this._button.mapped ||
            !Main.layoutManager.panelBox.visible || Main.panel.translation_y !== 0 || Main.panel.opacity !== 255)
            return;
        this._onShown = onShown;
        switch (this._state) {
        case 'idle':
            if (!this._place())
                return;
            const follow = () => this._followButton();
            this._button.connectObject('notify::allocation', follow, this);
            if (!isDisposed(this._buttonContainer))
                this._buttonContainer.connectObject('notify::allocation', follow, this);
            Main.panel._rightBox.connectObject('notify::allocation', follow, this);
            this._animate(true);
            break;
        case 'holding':
            this._hold();
            this._notifyShown();
            break;
        case 'animatingOut':
            this._replay = true;
            break;
        }
    }

    _notifyShown() {
        const onShown = this._onShown;
        this._onShown = null;
        onShown?.();
    }

    swing(angles, durations) {
        const settings = St.Settings.get();
        if (!this.icon || !this._sourceIcon || this._swingTimeline || !settings.enable_animations ||
            settings.reducedMotion === St.ReducedMotion.REDUCE)
            return;
        durations = durations.map(ms => adjustAnimationTime(motionTime(ms)));
        const duration = durations.reduce((sum, length) => sum + length, 0);
        if (duration < 1)
            return;
        this._swingTimeline = new Clutter.Timeline({actor: this.icon, duration});
        this._swingTimeline.connectObject('new-frame', (_timeline, elapsed) => {
            if (!this.icon || !this._sourceIcon)
                return;
            let start = 0;
            for (let i = 0; i < durations.length; i++) {
                const end = start + durations[i];
                if (elapsed <= end || i === durations.length - 1) {
                    const p = Math.min(1, (elapsed - start) / durations[i]);
                    this.icon.rotation_angle_z = angles[i] + (angles[i + 1] - angles[i]) *
                        (1 - Math.cos(Math.PI * p)) / 2;
                    break;
                }
                start = end;
            }
        }, 'completed', () => this._stopSwing(), this);
        this._swingTimeline.start();
    }

    _stopSwing() {
        if (this._swingTimeline) {
            this._swingTimeline.disconnectObject(this);
            this._swingTimeline.stop();
            this._swingTimeline = null;
        }
        if (this.icon)
            this.icon.rotation_angle_z = 0;
    }

    _buttonBounds() {
        const {uiGroup} = Main.layoutManager;
        const width = this._button.allocation.get_width();
        let x = 0, y = 0;
        for (let actor = this._button; actor !== uiGroup; actor = actor.get_parent()) {
            if (!actor)
                return null;
            x += actor.allocation.x1 + actor.translation_x;
            y += actor.allocation.y1 + actor.translation_y;
        }
        return width > 0 && [x, y, width].every(Number.isFinite) ? {x, y, width} : null;
    }

    _sourceIconSize() {
        const source = this._sourceIcon;
        if (!source.has_allocation())
            return 0;
        const box = source.get_theme_node().get_content_box(source.allocation);
        const size = Math.round(Math.min(box.get_width(), box.get_height()));
        return Number.isFinite(size) && size > 0 ? size : 0;
    }

    _queueIconSizeSync() {
        if (!this.icon || this._iconSizeIdle)
            return;
        // Resize outside allocation so the mapped copy loads its texture before play.
        this._iconSizeIdle = GLib.idle_add(GLib.PRIORITY_HIGH_IDLE, () => {
            this._iconSizeIdle = 0;
            this._syncIconSize();
            return GLib.SOURCE_REMOVE;
        });
    }

    _syncIconSize() {
        const size = Math.round(this._sourceIconSize() / this._themeContext.scaleFactor);
        if (size > 0 && this.icon.icon_size !== size)
            this.icon.icon_size = size;
    }

    _place() {
        const button = this._buttonBounds();
        const panel = Main.panel.get_transformed_extents();
        const panelHeight = panel.get_height();
        if (!button || ![panel.get_y(), panelHeight].every(Number.isFinite))
            return false;
        const {scaleFactor} = this._themeContext;
        const baseHeight = CHIP_HEIGHT * scaleFactor;
        // Match the resting icon, which grows with the text scale.
        const iconSize = this._sourceIconSize();
        this._height = iconSize
            ? Math.min(panelHeight, Math.max(baseHeight, Math.round(iconSize * CHIP_HEIGHT / ICON_SIZE)))
            : baseHeight;
        const heightRatio = Math.max(1, this._height / baseHeight);
        this._width = Math.max(this._height, Math.round(button.width));
        this._minWidth = Math.round(CHIP_MIN_ANIMATION_WIDTH * scaleFactor * heightRatio);
        this._radius = Math.round(CHIP_CORNER_RADIUS * scaleFactor * heightRatio);
        this._buttonOffsetY = panel.get_y() - button.y + (panelHeight - this._height) / 2;
        this._originX = Math.round(button.x + (button.width - this._width) / 2);
        this._originY = Math.round(button.y + this._buttonOffsetY);
        this._actor.set_size(this._width, this._height);
        this._actor.set_position(this._originX, this._originY);
        this._actor.set_translation(0, 0, 0);
        return true;
    }

    _followButton() {
        if (!this._actor || !this._sourceIcon || !this._button.mapped)
            return;
        const button = this._buttonBounds();
        if (!button)
            return;
        // Change only the paint transform. Changing position during panel
        // allocation would queue another layout and show the previous frame's x.
        const x = Math.round(button.x + (button.width - this._width) / 2) - this._originX;
        const y = Math.round(button.y + this._buttonOffsetY) - this._originY;
        this._actor.set_translation(x, y, 0);
    }

    _repaint(pill) {
        const cr = pill.get_context();
        try {
            // Unlike the battery chip, which sits at the screen edge, grow from the center.
            cr.translate((this._width - this._pillWidth) / 2, 0);
            roundRect(cr, this._pillWidth, this._height,
                Math.min(this._radius, this._height / 2, this._pillWidth / 2));
            const color = pill.get_theme_node().get_foreground_color();
            cr.setSourceRGBA(color.red / 255, color.green / 255, color.blue / 255, color.alpha / 255);
            cr.fill();
        } finally {
            cr.$dispose();
        }
    }

    _animate(appearing) {
        if (!this._actor || !this._sourceIcon)
            return;
        const duration = adjustAnimationTime(motionTime(appearing ? APPEAR_ANIMATION_DURATION : DISAPPEAR_ANIMATION_DURATION));
        // Animations can be turned off while the hold timer is pending.
        if (duration < 1) {
            this.reset();
            return;
        }
        this._state = appearing ? 'animatingIn' : 'animatingOut';
        const update = elapsed => {
            if (!this._actor || !this._sourceIcon)
                return false;
            const progress = (delay, length, easing) => {
                const start = adjustAnimationTime(motionTime(frames(delay)));
                const span = adjustAnimationTime(motionTime(frames(length)));
                return span === 0 ? Number(elapsed >= start) : animationProgress(elapsed, start, span, easing);
            };
            const range = this._width - this._minWidth;
            if (appearing) {
                this._sourceIcon.opacity = Math.round(255 * (1 - progress(0, 8, fadeOut)));
                this._actor.opacity = Math.round(255 * progress(7, 5));
                this.icon.opacity = Math.round(255 * progress(10, 10, fadeIn));
                this._pillWidth = this._minWidth + range * progress(7, 23, MOVE_IN);
            } else {
                this._sourceIcon.opacity = Math.round(255 * progress(11, 5));
                this._actor.opacity = Math.round(255 * (1 - progress(6, 6, fadeOut)));
                this.icon.opacity = Math.round(255 * (1 - progress(0, 5)));
                this._pillWidth = this._width - range * progress(0, 23, MOVE_OUT);
            }
            this._pill.queue_repaint();
            return true;
        };
        this._timeline = new Clutter.Timeline({actor: this._actor, duration});
        this._timeline.connectObject('new-frame', (_timeline, elapsed) => {
            if (update(elapsed) && appearing && elapsed >= adjustAnimationTime(CONTENT_DELAY))
                this._notifyShown();
        },
            'completed', () => {
                const updated = update(duration);
                this._timeline.disconnectObject(this);
                this._timeline = null;
                if (!updated)
                    return;
                if (appearing) {
                    this._state = 'holding';
                    this._hold();
                } else {
                    this._state = 'idle';
                    this._stopFollowing();
                    if (this._replay) {
                        this._replay = false;
                        const onShown = this._onShown;
                        this._onShown = null;
                        this.play(onShown);
                    }
                }
            }, this);
        update(0);
        this._timeline.start();
    }

    _hold() {
        if (this._holdId)
            GLib.source_remove(this._holdId);
        this._holdId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, HOLD_LENGTH, () => {
            this._holdId = 0;
            this._animate(false);
            return GLib.SOURCE_REMOVE;
        });
    }

    _queueReset() {
        if (!this._actor || this._laterId)
            return;
        // Allocation and scale notifications can run while the panel is laying out or mapping.
        this._laterId = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._laterId = 0;
            this.reset();
            return GLib.SOURCE_REMOVE;
        });
    }

    _stopFollowing() {
        if (!isDisposed(this._button))
            this._button.disconnectObject(this);
        if (!isDisposed(this._buttonContainer))
            this._buttonContainer.disconnectObject(this);
        const rightBox = Main.panel?._rightBox;
        if (!isDisposed(rightBox))
            rightBox.disconnectObject(this);
    }

    reset() {
        this._stopFollowing();
        if (this._laterId) {
            global.compositor.get_laters().remove(this._laterId);
            this._laterId = 0;
        }
        this._onShown = null;
        this._replay = false;
        this._state = 'idle';
        if (this._holdId)
            GLib.source_remove(this._holdId);
        this._holdId = 0;
        if (this._timeline) {
            this._timeline.disconnectObject(this);
            this._timeline.stop();
            this._timeline = null;
        }
        this._stopSwing();
        if (this._sourceIcon)
            this._sourceIcon.opacity = 255;
        if (this._actor) {
            this._actor.opacity = 0;
            this._actor.set_translation(0, 0, 0);
        }
        if (this.icon)
            this.icon.opacity = 0;
    }

    _unbindIcon() {
        if (this._iconSizeIdle) {
            GLib.source_remove(this._iconSizeIdle);
            this._iconSizeIdle = 0;
        }
        this._iconBinding?.unbind();
        this._iconBinding = null;
    }

    destroy() {
        Main.layoutManager.disconnectObject(this);
        if (!isDisposed(this._themeContext))
            this._themeContext.disconnectObject(this);
        this.reset();
        this._unbindIcon();
        this._sourceIcon?.disconnectObject(this);
        this._pill?.disconnectObject(this);
        this._actor?.disconnectObject(this);
        this._actor?.destroy();
        this._actor = null;
        this._pill = null;
        this.icon = null;
        this._sourceIcon = null;
        this._button = null;
        this._themeContext = null;
    }
}
