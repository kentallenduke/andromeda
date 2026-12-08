import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

const scaleWatches = new WeakMap();

export const DeskIcon = GObject.registerClass(
class DeskIcon extends St.Icon {
    _init(params) {
        super._init(params);
        this.connect('destroy', () => {
            if (this._scaleIdle)
                GLib.source_remove(this._scaleIdle);
            this._scaleIdle = 0;
        });
    }

    vfunc_resource_scale_changed() {
        // St.Icon can synchronously replace a cached texture and queue relayout
        // during Clutter's stage-view traversal, after allocation has finished.
        // Let St read the latest scale on the next main-loop iteration.
        if (this._scaleIdle)
            return;
        this._scaleIdle = GLib.idle_add(GLib.PRIORITY_HIGH_IDLE, () => {
            this._scaleIdle = 0;
            super.vfunc_resource_scale_changed();
            return GLib.SOURCE_REMOVE;
        });
    }
});

// Existing Shell icons keep their identity and bindings. Their scale signal
// runs St.Icon's native handler last, so replay it outside stage-view traversal.
export function deferIconScale(icon) {
    if (icon instanceof DeskIcon)
        return () => {};
    return deferActorScale(icon);
}

function deferActorScale(actor) {
    let watch = scaleWatches.get(actor);
    if (!watch) {
        watch = {users: 0, release: watchActorScale(actor)};
        scaleWatches.set(actor, watch);
    }
    watch.users++;
    return (replay = true) => {
        if (--watch.users === 0) {
            scaleWatches.delete(actor);
            watch.release(replay);
        }
    };
}

function watchActorScale(actor) {
    const signal = 'resource-scale-changed';
    const owner = {};
    let idle = 0, pending = false, replaying = false, destroyed = false;
    const cancel = () => {
        if (idle)
            GLib.source_remove(idle);
        idle = 0;
    };
    const queue = () => {
        if (!pending || idle || !actor.mapped)
            return;
        idle = GLib.idle_add(GLib.PRIORITY_HIGH_IDLE, () => {
            idle = 0;
            pending = false;
            replaying = true;
            try {
                actor.emit(signal);
            } finally {
                replaying = false;
            }
            return GLib.SOURCE_REMOVE;
        });
    };
    actor.connectObject(signal, () => {
        if (!replaying) {
            GObject.signal_stop_emission_by_name(actor, signal);
            pending = true;
            queue();
        }
    }, 'notify::mapped', () => {
        if (actor.mapped)
            queue();
        else
            cancel();
    }, 'destroy', () => {
        destroyed = true;
        cancel();
    }, owner);
    return replay => {
        if (destroyed)
            return;
        cancel();
        actor.disconnectObject(owner);
        if (replay && pending && actor.get_stage())
            actor.emit(signal);
    };
}

// Clutter.Text queues an immediate relayout when it drops its scaled Pango
// layouts. The greeter opts in so that happens outside stage-view traversal too.
export function deferIconScales(container, {includeText = false} = {}) {
    const watched = new Map();
    const owner = {};
    const unwatch = actor => {
        const release = watched.get(actor);
        if (release === undefined)
            return;
        watched.delete(actor);
        actor.disconnectObject(owner);
        if (release)
            release();
        else
            actor.get_children().forEach(unwatch);
    };
    const watch = actor => {
        if (watched.has(actor) || actor instanceof DeskIcon || (!includeText && actor instanceof St.Label))
            return;
        const release = actor instanceof St.Icon || (includeText && actor instanceof Clutter.Text)
            ? deferActorScale(actor) : null;
        watched.set(actor, release);
        actor.connectObject('destroy', () => watched.delete(actor), owner);
        if (!release) {
            actor.connectObject('child-added', (_actor, child) => watch(child),
                'child-removed', (_actor, child) => unwatch(child), owner);
            actor.get_children().forEach(watch);
        }
    };
    watch(container);
    return (replay = true) => {
        for (const [actor, release] of watched) {
            actor.disconnectObject(owner);
            release?.(replay);
        }
        watched.clear();
    };
}
