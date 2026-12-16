import Atk from 'gi://Atk';
import GObject from 'gi://GObject';
import St from 'gi://St';

// GJS keeps the JS wrapper after native disposal; its own toString is safe in that state. Shell replaces an
// actor's toString with St.describe_actor(), which logs CRITICALs for a disposed actor and doesn't say so.
export function isDisposed(object) {
    const describe = object instanceof GObject.Object ? GObject.Object.prototype.toString : object?.toString;
    return !object || describe.call(object).includes('(DISPOSED)');
}

// Keep a state even while hidden; opacity/input changes must not empty a container's set.
export function stable(actor) {
    actor.add_accessible_state(Atk.StateType.HORIZONTAL);
    return actor;
}

export function stableTree(actor) {
    if (actor instanceof St.Widget)
        stable(actor);
    actor.get_children().forEach(stableTree);
    return actor;
}

// Stock containers survive feature disable. Retain any state another owner supplied.
const stableHolds = new WeakMap();
export function holdStable(actor) {
    let held = stableHolds.get(actor);
    if (!held) {
        held = {count: 0, hadState: actor.get_accessible().ref_state_set()?.contains_state(Atk.StateType.HORIZONTAL)};
        stableHolds.set(actor, held);
        stable(actor);
    }
    held.count++;
    let released = false;
    return () => {
        if (released)
            return;
        released = true;
        if (--held.count === 0) {
            stableHolds.delete(actor);
            if (!held.hadState && !isDisposed(actor))
                actor.remove_accessible_state(Atk.StateType.HORIZONTAL);
        }
    };
}

// A hidden, non-reactive, unfocusable St parent has an empty accessible state set, and
// AT-SPI logs Atk/GObject CRITICALs when it loses a child (AGENTS.md). Stock parents we
// add children to (Workspace, WindowPreview) are often in that state when a feature is
// disabled, so give them a state for the duration of the removal only.
export function destroyFromStockParent(actor) {
    if (isDisposed(actor))
        return;
    const parent = actor.get_parent();
    const restore = parent instanceof St.Widget ? holdStable(parent) : null;
    actor.destroy();
    restore?.();
}
