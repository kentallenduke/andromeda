import Clutter from 'gi://Clutter';

export function appDragActive(button) {
    const draggable = button._draggable;
    return !!(button._dragging || draggable?._grab || draggable?._animationInProgress || draggable?._dragActor);
}

export function guardAppDrag(draggable, beforeDrop = null) {
    const original = draggable._onEvent;
    // Shell 51 still dispatches Escape, motion and release during snap-back. A
    // second cancellation replaces the ease; its onStopped destroys the visual
    // while the replacement ease is still accessing it. Keep one completion.
    draggable._onEvent = function (actor, event) {
        if (this._animationInProgress)
            return Clutter.EVENT_PROPAGATE;
        if (beforeDrop) {
            const type = event.type();
            if (type === Clutter.EventType.TOUCH_CANCEL || type === Clutter.EventType.BUTTON_RELEASE ||
                type === Clutter.EventType.TOUCH_END) {
                const sprite = actor.get_context().get_backend().get_sprite(global.stage, event);
                if (sprite === this._sprite) {
                    if (type === Clutter.EventType.TOUCH_CANCEL) {
                        this._cancelDrag(event.get_time());
                        return Clutter.EVENT_STOP;
                    }
                    beforeDrop(event);
                }
            }
        }
        return original.call(this, actor, event);
    };
    draggable.actor.connect('destroy', () => {
        draggable._onEvent = original;
    });
}
