import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import St from 'gi://St';

import {POPUP_ANIMATION_TIME} from 'resource:///org/gnome/shell/ui/boxpointer.js';

const CLOSE_PAINT_TIMEOUT = 500;
const heldMotions = new WeakMap();

function popupScale(actor, edge) {
    const x = edge === 'left' ? 0 : edge === 'right' ? 1 : 0.5;
    const y = edge === 'top' ? 0 : edge === 'bottom' ? 1 : 0.5;
    actor.set_pivot_point(x, y);
    return St.Settings.get().reducedMotion === St.ReducedMotion.REDUCE ? 1 : 0.96;
}

function easePopup(actor, opacity, scale, onComplete) {
    const duration = St.Settings.get().enable_animations ? POPUP_ANIMATION_TIME : 0;
    actor.ease({opacity, scale_x: scale, scale_y: scale, duration,
        mode: Clutter.AnimationMode.EASE_OUT_QUAD, onComplete});
}

export function isAnchoredPopupOpenHeld(actor) {
    return heldMotions.get(actor)?.opening === true;
}

export function cancelAnchoredPopupMotion(actor) {
    const motion = heldMotions.get(actor);
    if (!motion)
        return false;
    motion.cancel();
    return true;
}

function holdPopupMotion(actor, opening, ready, ease, finish = null) {
    const opacityOverride = opening ? actor.get_opacity_override() : -1;
    if (opening) {
        // Opacity zero skips paint. Warm the layout, shadow and offscreen buffer.
        actor.set_opacity_override(1);
    }
    let laterId = 0, timeoutId = 0;
    const cancel = () => {
        heldMotions.delete(actor);
        global.stage.disconnect(paintId);
        actor.disconnect(hideId);
        actor.disconnect(destroyId);
        if (laterId)
            global.compositor.get_laters().remove(laterId);
        if (timeoutId)
            GLib.source_remove(timeoutId);
        if (opening)
            actor.set_opacity_override(opacityOverride);
    };
    const start = () => {
        cancel();
        ease();
    };
    const paintId = global.stage.connect('after-paint', (_stage, view) => {
        if (laterId || !actor.mapped || !actor.peek_stage_views().includes(view))
            return;
        if (opening && !ready) {
            start();
            return;
        }
        // A sheet can queue focus or another layout during its warm paint.
        // Finish that work and leave the paint stack before starting the ease.
        if (!ready || ready()) {
            laterId = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
                laterId = 0;
                if (!ready || ready())
                    start();
                else
                    global.stage.queue_redraw();
                return GLib.SOURCE_REMOVE;
            });
        }
        global.stage.queue_redraw();
    });
    const hideId = actor.connect('hide', cancel);
    const destroyId = actor.connect('destroy', cancel);
    heldMotions.set(actor, {opening, cancel});
    // A closing sheet must finish even if its view stops painting.
    if (finish) {
        timeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, CLOSE_PAINT_TIMEOUT, () => {
            timeoutId = 0;
            cancel();
            finish();
            return GLib.SOURCE_REMOVE;
        });
    }
    global.stage.queue_redraw();
}

export function openAnchoredPopup(actor, edge, onOpened, ready = null) {
    cancelAnchoredPopupMotion(actor);
    actor.remove_all_transitions();
    const scale = popupScale(actor, edge);
    actor.opacity = 0;
    actor.set_scale(scale, scale);
    actor.show();
    const ease = () => easePopup(actor, 255, 1, onOpened);
    if ((scale === 1 && !ready) || !St.Settings.get().enable_animations)
        ease();
    else
        holdPopupMotion(actor, true, ready, ease);
}

export function closeAnchoredPopup(actor, edge, onClosed, waitForPaint = false) {
    cancelAnchoredPopupMotion(actor);
    actor.remove_all_transitions();
    const scale = popupScale(actor, edge);
    const finish = () => {
        actor.hide();
        onClosed?.();
    };
    const ease = () => easePopup(actor, 0, scale, finish);
    // Let the menu release its grab and paint the resulting focus and style
    // changes before starting the close clock.
    if (waitForPaint && actor.mapped && actor.opacity === 255 && St.Settings.get().enable_animations)
        holdPopupMotion(actor, false, null, ease, finish);
    else
        ease();
}
