// Spec 26 Rev 7: an accent bloom and ring centered on the hot corner.

import Clutter from 'gi://Clutter';
import St from 'gi://St';

import {stable} from './a11y.js';
import {setTimelineBezier} from './easing.js';

function rippleActor(styleClass) {
    const actor = new St.Widget({
        style_class: styleClass,
        visible: false,
        reactive: false,
        can_focus: false,
        opacity: 0,
    });
    actor.set_pivot_point(0.5, 0.5);
    actor.hide();
    return actor;
}

export class CornerRipple {
    constructor(monitor) {
        this._monitor = monitor;
        this._clip = stable(new St.Widget({
            layout_manager: new Clutter.FixedLayout(),
            reactive: false,
            can_focus: false,
            clip_to_allocation: true,
            visible: false,
        }));
        this._bloom = rippleActor('andromeda-hot-corner-bloom');
        this._ring = rippleActor('andromeda-hot-corner-ring');
        this._clip.add_child(this._bloom);
        this._clip.add_child(this._ring);
    }

    addTo(parent) {
        if (this._clip.get_parent())
            throw new Error('CornerRipple already added');

        this._clip.hide();
        parent.add_child(this._clip);
    }

    playAnimation(x, y) {
        const reducedMotion = St.Settings.get().reduced_motion === St.ReducedMotion.REDUCE;
        const size = Math.round(168 * St.ThemeContext.get_for_stage(global.stage).scale_factor);
        const {x: monitorX, y: monitorY, width, height} = this._monitor;
        const left = Math.round(x - monitorX - size / 2);
        const top = Math.round(y - monitorY - size / 2);
        const clip = this._clip;
        clip.show();
        clip.set_position(monitorX, monitorY);
        clip.set_size(width, height);
        clip.get_parent().set_child_above_sibling(clip, null);

        this._bloom.remove_all_transitions();
        this._ring.remove_all_transitions();
        // Set both visibilities before an ease can complete synchronously.
        this._bloom.show();
        this._ring.visible = !reducedMotion;
        for (const [actor, delay, duration, startScale, endScale, startOpacity] of [
            [this._bloom, 0, 650, reducedMotion ? 1 : 0.15, 1, 255],
            [this._ring, 60, 760, 0.2, 1.15, 242],
        ]) {
            if (!actor.visible)
                continue;
            actor.set_size(size, size);
            actor.set_position(left, top);
            actor.scale_x = actor.scale_y = startScale;
            actor.opacity = startOpacity;

            const hideWhenDone = isFinished => {
                if (!isFinished)
                    return;
                actor.hide();
                if (!this._bloom.visible && !this._ring.visible)
                    clip.hide();
            };
            actor.ease({
                opacity: 0,
                delay,
                duration,
                mode: Clutter.AnimationMode.EASE_IN_QUAD,
                onStopped: reducedMotion ? hideWhenDone : undefined,
            });
            if (reducedMotion)
                continue;

            actor.ease({
                scale_x: endScale,
                scale_y: endScale,
                delay,
                duration,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                onStopped: hideWhenDone,
            });
            for (const property of ['scale-x', 'scale-y']) {
                const transition = actor.get_transition(property);
                if (transition)
                    setTimelineBezier(transition, 0.05, 0.7, 0.1, 1);
            }
        }
    }

    destroy() {
        this._clip.destroy();
    }
}
