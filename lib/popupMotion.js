import Clutter from 'gi://Clutter';
import St from 'gi://St';

import {POPUP_ANIMATION_TIME} from 'resource:///org/gnome/shell/ui/boxpointer.js';

const heldOpens = new WeakMap();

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
    return heldOpens.has(actor);
}

export function openAnchoredPopup(actor, edge, onOpened) {
    heldOpens.get(actor)?.();
    actor.remove_all_transitions();
    const scale = popupScale(actor, edge);
    actor.opacity = 0;
    actor.set_scale(scale, scale);
    actor.show();
    if (scale === 1 || !St.Settings.get().enable_animations) {
        easePopup(actor, 255, 1, onOpened);
        return;
    }

    // Opacity zero skips paint. Warm the layout, shadow and offscreen buffer
    // at the starting scale before either animation clock begins.
    const opacityOverride = actor.get_opacity_override();
    actor.set_opacity_override(1);
    const cancel = () => {
        heldOpens.delete(actor);
        global.stage.disconnect(paintId);
        actor.disconnect(hideId);
        actor.disconnect(destroyId);
        actor.set_opacity_override(opacityOverride);
    };
    const paintId = global.stage.connect('after-paint', (_stage, view) => {
        if (!actor.mapped || !actor.peek_stage_views().includes(view))
            return;
        cancel();
        easePopup(actor, 255, 1, onOpened);
    });
    const hideId = actor.connect('hide', cancel);
    const destroyId = actor.connect('destroy', cancel);
    heldOpens.set(actor, cancel);
    global.stage.queue_redraw();
}

export function closeAnchoredPopup(actor, edge, onClosed) {
    heldOpens.get(actor)?.();
    actor.remove_all_transitions();
    easePopup(actor, 0, popupScale(actor, edge), () => {
        actor.hide();
        onClosed?.();
    });
}
