import Clutter from 'gi://Clutter';

export function appDragActive(button) {
    const draggable = button._draggable;
    return !!(button._dragging || draggable?._grab || draggable?._animationInProgress || draggable?._dragActor);
}

export function guardAppDrag(draggable, beforeDrop = null, {untilRelease = false} = {}) {
    const original = draggable._onEvent;
    const ungrab = draggable._ungrabEvents;
    const actor = draggable.actor;
    const eventDescriptor = Object.getOwnPropertyDescriptor(draggable, '_onEvent');
    const ungrabDescriptor = Object.getOwnPropertyDescriptor(draggable, '_ungrabEvents');
    let active = true;
    // Shell 51 still dispatches Escape, motion and release during snap-back. A
    // second cancellation replaces the ease; its onStopped destroys the visual
    // while the replacement ease is still accessing it. Keep one completion.
    const onEvent = function (actor, event) {
        if (!active)
            return original.call(this, actor, event);
        if (untilRelease || this._animationInProgress)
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
    // stock: ui/dnd.js _Draggable
    draggable._onEvent = onEvent;
    const release = function (...args) {
        try {
            return ungrab.apply(this, args);
        } finally {
            restore();
        }
    };
    if (untilRelease) {
        // stock: ui/dnd.js _Draggable
        draggable._ungrabEvents = release;
    }
    const destroyId = actor.connect('destroy', () => restore());
    function restoreMethod(name, wrapper, descriptor) {
        if (Object.getOwnPropertyDescriptor(draggable, name)?.value !== wrapper)
            return;
        if (descriptor)
            Object.defineProperty(draggable, name, descriptor);
        else
            delete draggable[name];
    }
    function restore() {
        if (!active)
            return;
        active = false;
        if (destroyId)
            actor.disconnect(destroyId);
        restoreMethod('_onEvent', onEvent, eventDescriptor);
        restoreMethod('_ungrabEvents', release, ungrabDescriptor);
    }
    return restore;
}
