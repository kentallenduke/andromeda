// Track crossings without adding :hover to the container's theme node.
export function trackPointerInside(actor, stage, onChanged) {
    actor._pointerInside = false;
    const setInside = inside => {
        if (actor._pointerInside === inside)
            return;
        actor._pointerInside = inside;
        onChanged(inside);
    };
    const reset = () => setInside(false);
    actor.connectObject('enter-event', (_actor, event) => {
        const target = stage.get_event_actor(event);
        // As St does: an enter for an actor outside (seen while holding a grab) counts as a leave.
        if (!target || !actor.contains(target))
            reset();
        else if (actor.reactive && actor.visible && actor.mapped)
            setInside(true);
        return false; // Propagate to the rest of the event path.
    }, 'leave-event', (_actor, event) => {
        const related = event.get_related();
        if (!related || !actor.contains(related))
            reset();
        return false;
    }, 'notify::visible', () => {
        if (!actor.visible)
            reset();
    }, 'notify::mapped', () => {
        if (!actor.mapped)
            reset();
    }, actor);
    return reset;
}
