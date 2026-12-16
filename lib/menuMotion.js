import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from './st.js';

import {muteBoxPointer} from './boxPointerInput.js';
import {setTimelineBezier} from './easing.js';
import {motionTime} from './motion.js';
import {getOffscreenRedirect, setOffscreenRedirect} from './offscreenRedirect.js';

export function iconsReady(actor) {
    if (!actor.visible || actor.opacity === 0)
        return true;
    // St.Icon parents its initial async texture at opacity zero. Styles and
    // an allocated icon box alone don't mean its glyph has painted.
    if (actor instanceof St.Icon && (actor.gicon || actor.icon_name) &&
        !actor.get_children().some(child => child.content && child.opacity > 0))
        return false;
    return actor.get_children().every(iconsReady);
}

export function cancelFirstPaint(owner, gone = false) {
    const warm = owner.firstPaint;
    if (!warm)
        return;
    owner.firstPaint = null;
    if (warm.paintId)
        global.stage.disconnect(warm.paintId);
    if (warm.startId)
        GLib.source_remove(warm.startId);
    if (!gone)
        warm.actor.set_opacity_override(warm.opacityOverride);
}

export function holdFirstPaint(owner, actor, start, ready = () => true) {
    cancelFirstPaint(owner);
    const warm = owner.firstPaint = {actor, opacityOverride: actor.get_opacity_override(), paintId: 0, startId: 0};
    // Opacity zero bypasses paint entirely. Keep the animation's start
    // values, but let its first layout, shaders and textures paint once.
    if (actor.opacity === 0)
        actor.set_opacity_override(1);
    warm.paintId = global.stage.connect('after-paint', () => {
        if (!actor.mapped)
            return;
        // A texture's notify::content only queues an idle; it hasn't had
        // its cover allocation or RevealClip paint yet. Keep all that work
        // outside motion, bounded to 150 ms after the first held paint.
        const now = GLib.get_monotonic_time();
        warm.deadline ??= now + 150000;
        const prepared = ready();
        if (!prepared && now < warm.deadline) {
            actor.queue_redraw();
            global.stage.queue_redraw();
            return;
        }
        owner.traceWork?.(prepared ? 'warm-ready' : 'warm-cap');
        global.stage.disconnect(warm.paintId);
        warm.paintId = 0;
        // Leave the paint stack before changing sizes or starting clocks.
        warm.startId = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            warm.startId = 0;
            warm.started = true;
            // The first clock frame has elapsed time zero too. Keep it
            // paintable, or opacity=0 would discard that visible start.
            warm.paintId = global.stage.connect('after-paint', () => cancelFirstPaint(owner));
            actor.queue_redraw();
            start();
            return GLib.SOURCE_REMOVE;
        });
    });
    actor.queue_redraw();
    global.stage.queue_redraw();
}

// Install on the instance so the stock/prototype open (including WindowMenuAnchor)
// still runs for its positioning and input bookkeeping.
export class MenuMotion {
    constructor(menu, {owner = {}, enabled = () => true, ready = () => iconsReady(menu.box),
        getPivot = null,
        beforeOpen = () => {}, afterOpen = () => {}, beforeClose = () => {}, afterClose = () => {}} = {}) {
        const pointer = menu._boxPointer;
        this._pointer = pointer;
        this._owner = owner;
        this._destroyed = false;
        this.closing = false;
        this._methods = Object.fromEntries(['open', 'close'].map(name => [name,
            {original: pointer[name], own: Object.hasOwn(pointer, name)}]));
        this._redirect = getOffscreenRedirect(pointer);
        setOffscreenRedirect(pointer, Clutter.OffscreenRedirect.AUTOMATIC_FOR_OPACITY);
        this._destroyId = pointer.connect('destroy', () => {
            this._destroyId = 0;
            this.destroy(true);
        });
        const motion = this;
        const active = () => !motion._destroyed && enabled();
        this.updatePivot = () => {
            if (!active())
                return;
            const pivot = getPivot?.();
            if (pivot) {
                pointer.set_pivot_point(...pivot);
                return;
            }
            const alignment = menu._arrowAlignment ?? 0;
            switch (pointer.arrowSide) {
            case St.Side.LEFT:
                pointer.set_pivot_point(0, alignment);
                break;
            case St.Side.RIGHT:
                pointer.set_pivot_point(1, alignment);
                break;
            default:
                pointer.set_pivot_point(alignment, pointer.arrowSide === St.Side.BOTTOM ? 1 : 0);
            }
        };
        const animate = flags => {
            const settings = St.Settings.get();
            return flags && settings.enable_animations && settings.reducedMotion !== St.ReducedMotion.REDUCE;
        };
        const scaleTo = (scale, duration, curve, onComplete) => {
            pointer.ease({scale_x: scale, scale_y: scale, duration: motionTime(duration), mode: Clutter.AnimationMode.LINEAR, onComplete});
            for (const property of ['scale-x', 'scale-y']) {
                const transition = pointer.get_transition(property);
                if (transition)
                    setTimelineBezier(transition, ...curve);
            }
        };
        const {open, close} = this._methods;
        // stock: ui/boxpointer.js BoxPointer
        pointer.open = function (flags, onComplete) {
            if (!active())
                return open.original.call(this, flags, onComplete);
            cancelFirstPaint(owner);
            beforeOpen();
            motion.closing = false;
            const done = () => {
                if (!active())
                    return;
                owner.opening = false;
                afterOpen();
                onComplete?.();
            };
            if (!animate(flags))
                return open.original.call(this, flags, done);
            owner.opening = true;
            this.remove_all_transitions();
            open.original.call(this, 0);
            motion.updatePivot();
            this.opacity = 0;
            this.scale_x = this.scale_y = flags & 1 ? 0.5 : 1;
            holdFirstPaint(owner, this, () => {
                if (!active() || !menu.isOpen)
                    return;
                // Allocation may have flipped or shifted the popup during the held paint.
                motion.updatePivot();
                // ArrowPopup: 200 ms emphasized entry, then 200 ms overshoot settle.
                if (flags & 1) {
                    scaleTo(1.02, 200, [0.05, 0.7, 0.1, 1], () => {
                        if (active())
                            scaleTo(1, 200, [0.3, 0, 0.33, 1], done);
                    });
                }
                this.ease({opacity: 255, duration: motionTime(flags & 2 ? 83 : 0), mode: Clutter.AnimationMode.LINEAR,
                    onComplete: flags & 1 ? undefined : done});
            }, ready);
        };
        // stock: ui/boxpointer.js BoxPointer
        pointer.close = function (flags, onComplete) {
            if (!active())
                return close.original.call(this, flags, onComplete);
            cancelFirstPaint(owner);
            owner.opening = false;
            beforeClose();
            const done = () => {
                if (!active())
                    return;
                motion.closing = false;
                onComplete?.();
                if (active())
                    afterClose();
            };
            if (!animate(flags) || !this.visible)
                return close.original.call(this, flags, done);
            motion.closing = true;
            this.remove_all_transitions();
            muteBoxPointer(this);
            if (flags & 1)
                scaleTo(0.5, 233, [0.3, 0, 0.8, 0.15]);
            this.ease({opacity: flags & 2 ? 0 : this.opacity, delay: motionTime(150), duration: motionTime(83), mode: Clutter.AnimationMode.LINEAR,
                onComplete: () => {
                    if (active())
                        close.original.call(this, 0, done);
                }});
        };
    }

    destroy(gone = false) {
        if (this._destroyed)
            return;
        this._destroyed = true;
        this.closing = this._owner.opening = false;
        cancelFirstPaint(this._owner, gone);
        if (gone)
            return;
        const pointer = this._pointer;
        if (this._destroyId)
            pointer.disconnect(this._destroyId);
        this._destroyId = 0;
        pointer.remove_all_transitions();
        pointer.scale_x = pointer.scale_y = 1;
        pointer.opacity = 255;
        setOffscreenRedirect(pointer, this._redirect);
        for (const [name, saved] of Object.entries(this._methods)) {
            if (saved.own)
                pointer[name] = saved.original;
            else
                delete pointer[name];
        }
    }
}
