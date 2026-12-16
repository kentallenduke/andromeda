import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const IDLE_MS = 1000;
const SLICE_US = 2000;
export const WarmupOrder = Object.freeze({
    QUICK_SETTINGS: 10,
    DRAWER: 20,
    SEARCH_ROWS: 30,
    CALENDAR: 40,
    OVERVIEW: 50,
    QUICK_SETTINGS_EDIT: 60,
});

const entries = [];
const holds = new Set();
let owner = null;

function armIdleWatch(active) {
    const monitor = active.idleMonitor;
    if (active.watch)
        monitor.remove_watch(active.watch);
    active.watch = monitor.add_idle_watch_full(IDLE_MS, scheduleWarmup, Meta.IdleMonitorWatchFlags.UNINHIBITABLE);
}

function canWarmStyles(active) {
    const {layoutManager, overview, sessionMode, modalCount} = Main;
    if (holds.size || layoutManager._startingUp || sessionMode.isLocked)
        return false;
    if (active.idleMonitor.get_idletime() < IDLE_MS) {
        // An inhibitor can reset idle time without rearming a fired watch.
        armIdleWatch(active);
        return false;
    }
    return !overview.visible && !overview.visibleTarget && !overview.animationInProgress && modalCount === 0 &&
        !layoutManager.monitors.some(monitor => monitor.inFullscreen);
}

function canWarmTree({path, root, canWarm}) {
    return path !== null && !root.mapped && root.get_stage() && canWarm();
}

function nextEntry() {
    for (const entry of entries) {
        if (canWarmTree(entry))
            return entry;
    }
    return null;
}

function nextActor(root, path) {
    // Rebuild the path from child indexes. A restyle can change the tree,
    // and a child that disappears can take its whole subtree with it.
    const parents = [root];
    for (let depth = 0; depth < path.length; depth++) {
        const parent = parents[depth];
        if (path[depth] >= parent.get_n_children()) {
            path.length = depth;
            while (path.length) {
                const last = path.length - 1;
                if (++path[last] < parents[last].get_n_children())
                    return parents[last].get_child_at_index(path[last]);
                path.pop();
            }
            return null;
        }
        parents.push(parent.get_child_at_index(path[depth]));
    }
    return parents.at(-1);
}

// Return true while the parent-first walk has more work.
export function warmStyleSlice(root, path, canContinue, {
    deadline = GLib.get_monotonic_time() + SLICE_US, skipHidden = null, skip = null,
} = {}) {
    do {
        const actor = nextActor(root, path);
        if (!actor)
            return false;
        if (actor !== root && (skip?.(actor) || skipHidden && !actor.visible && skipHidden(actor))) {
            path.push(Infinity);
            continue;
        }
        path.push(0);
        if (actor instanceof St.Widget) {
            actor.ensure_style();
            if (!canContinue())
                break;
        }
    } while (GLib.get_monotonic_time() < deadline);
    return true;
}

function warmSlice(active) {
    if (!canWarmStyles(active))
        return false;
    const deadline = GLib.get_monotonic_time() + SLICE_US;
    let entry = nextEntry();
    while (entry) {
        const {path, root} = entry;
        let warming = true;
        const canContinue = () => {
            warming = owner === active && canWarmStyles(active);
            return warming && entry.path === path && canWarmTree(entry);
        };
        if (entry.slice) {
            // Construction has its own unit of work. Give it one dispatch,
            // even when that unit takes less than the style walk's budget.
            if (!entry.slice(canContinue) && entry.path === path)
                entry.path = null;
            return warming && owner === active && nextEntry() !== null;
        }
        if (!warmStyleSlice(root, path, canContinue, {deadline}))
            entry.path = null;
        if (!warming)
            return false;
        entry = nextEntry();
        if (GLib.get_monotonic_time() >= deadline)
            break;
    }
    return entry !== null;
}

function scheduleWarmup() {
    const active = owner;
    if (!active || active.source || holds.size || !entries.some(entry => entry.path !== null))
        return;
    active.source = GLib.idle_add(GLib.PRIORITY_LOW, () => {
        let keepSource = false;
        try {
            keepSource = warmSlice(active);
            return keepSource ? GLib.SOURCE_CONTINUE : GLib.SOURCE_REMOVE;
        } finally {
            if (!keepSource)
                active.source = 0;
        }
    });
}

function queueAll() {
    for (const entry of entries) {
        if (!entry.slice)
            entry.path = [];
    }
    scheduleWarmup();
}

export function holdStyleWarmup(key) {
    holds.add(key);
}

export function releaseStyleWarmup(key) {
    if (holds.delete(key) && !holds.size)
        scheduleWarmup();
}

export function addStyleWarmup(root, canWarm = () => true, order = Infinity) {
    return addIdleWarmup(root, canWarm, null, order);
}

// A construction slice returns true while there is more to build. It can use
// the gate passed to it when it walks styles. Its owner queues it explicitly.
export function addIdleWarmup(root, canWarm, slice, order = Infinity) {
    const entry = {root, canWarm, slice, order, path: null};
    entries.push(entry);
    entries.sort((a, b) => a.order - b.order);
    if (!owner) {
        const themeContext = St.ThemeContext.get_for_stage(global.stage);
        owner = {themeContext, idleMonitor: global.backend.get_core_idle_monitor(), watch: 0, source: 0};
        themeContext.connectObject('changed', queueAll, 'notify::scale-factor', queueAll, owner);
        Main.overview.connectObject('hidden', scheduleWarmup, owner);
        global.display.connectObject('in-fullscreen-changed', scheduleWarmup, owner);
        Main.layoutManager.connectObject('startup-complete', scheduleWarmup, owner);
        Main.sessionMode.connectObject('updated', scheduleWarmup, owner);
        armIdleWatch(owner);
    }

    function remove() {
        const index = entries.indexOf(entry);
        if (index === -1)
            return;
        entries.splice(index, 1);
        entry.path = null;
        root.disconnectObject(entry);
        if (entries.length)
            return;
        const active = owner;
        owner = null;
        for (const emitter of [active.themeContext, Main.overview, global.display, Main.layoutManager, Main.sessionMode])
            emitter.disconnectObject(active);
        active.idleMonitor.remove_watch(active.watch);
        if (active.source)
            GLib.source_remove(active.source);
    }

    root.connectObject('destroy', remove, entry);
    return {
        get pending() { return entry.path !== null; },
        cancel() {
            entry.path = null;
        },
        resume: scheduleWarmup,
        queue() {
            if (!entries.includes(entry))
                return;
            entry.path = [];
            scheduleWarmup();
        },
        remove,
    };
}
