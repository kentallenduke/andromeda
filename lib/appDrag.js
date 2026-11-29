import Clutter from 'gi://Clutter';

export function appDragActive(button) {
    const draggable = button._draggable;
    return !!(button._dragging || draggable?._grab || draggable?._animationInProgress || draggable?._dragActor);
}

export function guardAppDrag(draggable) {
    const original = draggable._onEvent;
    // Shell 51 still dispatches Escape, motion and release during snap-back. A
    // second cancellation replaces the ease; its onStopped destroys the visual
    // while the replacement ease is still accessing it. Keep one completion.
    draggable._onEvent = function (...args) {
        if (this._animationInProgress)
            return Clutter.EVENT_PROPAGATE;
        return original.apply(this, args);
    };
    draggable.actor.connect('destroy', () => {
        draggable._onEvent = original;
    });
}
