import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import St from 'gi://St';

import {adjustAnimationTime} from 'resource:///org/gnome/shell/misc/animationUtils.js';

import {setTimelineBezier} from './easing.js';
import {motionTime} from './motion.js';

const HEIGHT_TRANSITION = 'andromeda-popup-height';

export function popupHeightDuration(actor, open = true) {
    const settings = St.Settings.get();
    return actor?.mapped && open && settings.enable_animations &&
        settings.reducedMotion !== St.ReducedMotion.REDUCE ? adjustAnimationTime(motionTime(400)) : 0;
}

function popupResizeTransition(property, from, to, duration) {
    const transition = new Clutter.PropertyTransition({
        property_name: property, duration, remove_on_complete: true,
    });
    transition.set_from(from);
    transition.set_to(to);
    setTimelineBezier(transition, 0, 0, 0.2, 1);
    return transition;
}

// Pin inner content while it is rebuilt, leaving the popup's shadows unclipped.
// Let Clutter apply geometry, never allocation or frame signals.
export class PopupHeightMotion {
    constructor(actor, isOpen, measure, hasPendingLayout) {
        this._actor = actor;
        this._isOpen = isOpen;
        this._measure = measure;
        this._hasPendingLayout = hasPendingLayout;
        this._clip = actor.clip_to_allocation;
        this._laterId = 0;
        this._transition = null;
        this._target = null;
        this.running = false;
        actor.connectObject('destroy', () => this.destroy(true), this);
    }

    _duration() {
        return this._actor ? popupHeightDuration(this._actor, this._isOpen()) : 0;
    }

    // With no callback, the content has changed but has not been allocated yet.
    run(change = () => {}, removal = null) {
        const actor = this._actor;
        if (!actor)
            return;
        if (!this._duration()) {
            change();
            if (this.running)
                this.stop();
            return;
        }
        if (!this.running) {
            // The last allocation is what was on screen, even if stock has
            // already queued a relayout for the new rows.
            const from = actor.allocation.get_height();
            if (from <= 0) {
                change();
                this.stop();
                return;
            }
            actor.height = from;
            actor.clip_to_allocation = true;
            this.running = true;
        }
        try {
            change();
        } catch (error) {
            this.stop();
            throw error;
        }
        const duration = this._duration();
        if (!duration) {
            this.stop();
            return;
        }
        if (removal?.running) {
            const target = this._measureTarget();
            if (removal.pending || this._removal !== removal || target !== this._target) {
                const from = Math.round(actor.allocation.get_height());
                this._cancel();
                actor.height = from;
                this._target = target;
                this._removal = removal;
                removal.start(duration, actor, from, target, () => this.stop());
            }
            return;
        }
        if (this._removal)
            return;
        if (this._laterId)
            return;
        // Content rebuilds can be expensive. Measure with the scroll cap applied
        // and start the clock at BEFORE_REDRAW, outside that rebuild's stack.
        this._laterId = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._laterId = 0;
            const duration = this._duration();
            if (!duration) {
                this.stop();
                return GLib.SOURCE_REMOVE;
            }
            const from = actor.allocation.get_height();
            const pinned = actor.natural_height;
            const target = this._measureTarget();
            // Stock scale completions can request another measurement without
            // changing the final layout. Keep the current curve and its clock.
            if (this._transition && this._target !== null && Math.abs(target - this._target) < 1)
                return GLib.SOURCE_REMOVE;
            // A completion can queue this later before its final height has
            // been allocated. Keep that pinned endpoint when it still fits.
            const alreadyPinned = !this._transition && Math.abs(target - pinned) < 1;
            this._cancel();
            if (alreadyPinned || Math.abs(target - from) < 1) {
                // With equal endpoints, hold the viewport while stock row
                // transitions change its natural height underneath it.
                if (this._hasPendingLayout())
                    actor.height = target;
                else
                    this.stop();
                return GLib.SOURCE_REMOVE;
            }
            actor.height = from;
            const transition = popupResizeTransition('height', from, target, duration);
            this._transition = transition;
            this._target = target;
            transition.connectObject('stopped', (_transition, finished) => {
                transition.disconnectObject(this);
                this._transition = null;
                this._target = null;
                if (!finished || (!this._laterId && !this._hasPendingLayout()))
                    this.stop();
            }, this);
            actor.add_transition(HEIGHT_TRANSITION, transition);
            return GLib.SOURCE_REMOVE;
        });
    }

    _measureTarget() {
        const actor = this._actor;
        const pinned = actor.natural_height;
        try {
            actor.height = -1;
            try {
                return this._measure(actor);
            } finally {
                if (this._actor)
                    actor.height = pinned;
            }
        } catch (error) {
            this.stop();
            throw error;
        }
    }

    _cancel() {
        this._removal?.detachPopup();
        this._removal = null;
        if (this._laterId)
            global.compositor.get_laters().remove(this._laterId);
        this._laterId = 0;
        if (this._transition) {
            this._transition.disconnectObject(this);
            this._transition = null;
            this._actor?.remove_transition(HEIGHT_TRANSITION);
        }
    }

    stop() {
        this._cancel();
        this.running = false;
        this._target = null;
        if (this._actor) {
            this._actor.height = -1;
            this._actor.clip_to_allocation = this._clip;
        }
    }

    destroy(destroyed = false) {
        const actor = this._actor;
        if (destroyed)
            this._actor = null;
        this.stop();
        if (!destroyed)
            actor?.disconnectObject(this);
        this._actor = null;
        this._isOpen = null;
        this._measure = null;
        this._hasPendingLayout = null;
    }
}
