import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Graphene from 'gi://Graphene';
import St from './st.js';

import {adjustAnimationTime} from 'resource:///org/gnome/shell/misc/animationUtils.js';
import {ANIMATION_TIME} from 'resource:///org/gnome/shell/ui/messageTray.js';

import {animationElapsed, easeActor, STANDARD_DECELERATE, STANDARD_ACCELERATE, motionTime} from './motion.js';
import {spring} from './spring.js';

export const NotificationActionLayout = GObject.registerClass(
class NotificationActionLayout extends Clutter.BinLayout {
    _container = null;

    vfunc_set_container(container) {
        if (this._container === container)
            return;
        this._container?.disconnectObject(this);
        this._container = container;
        if (container) {
            container.connectObject('notify::scale-x', () => this.layout_changed(),
                'notify::scale-y', () => this.layout_changed(), this);
        }
    }

    vfunc_get_preferred_width(container, forHeight) {
        return super.vfunc_get_preferred_width(container, forHeight).map(size => Math.floor(size * container.scale_x));
    }

    vfunc_get_preferred_height(container, forWidth) {
        return super.vfunc_get_preferred_height(container, forWidth).map(size => Math.floor(size * container.scale_y));
    }

    vfunc_allocate(container, box) {
        for (const child of container.get_children()) {
            if (!child.visible)
                continue;
            // The bin's top-left scale pivot shrinks the full-height row into its slot.
            // Laying out the pills at their full height keeps St from caching flat ends.
            const [, height] = child.get_preferred_height(box.get_width());
            child.allocate(new Clutter.ActorBox({x1: box.x1, y1: box.y1, x2: box.x2,
                y2: Math.max(box.y2, box.y1 + height)}));
        }
    }
});

// Wait for popup/banner completion without sampling their state every frame.
// Always enter the callback from an idle, after the stock unmap/destroy stack.
export class NotificationCompletion {
    constructor(ready, actors, complete) {
        this._ready = ready;
        this._complete = complete;
        this._actors = actors;
    }

    wait() {
        for (const [actor, signals] of this._actors) {
            for (const signal of signals)
                actor.connectObject(signal, () => this._wake(), this);
        }
        this._fallbackId = GLib.timeout_add(GLib.PRIORITY_DEFAULT,
            Math.max(motionTime(1000), adjustAnimationTime(motionTime(1000))), () => {
            this._fallbackId = 0;
            // Interrupted stock animations can omit their completion signal.
            this._wake();
            return GLib.SOURCE_REMOVE;
        });
        this._wake();
    }

    _wake() {
        if (this._idleId)
            return;
        this._idleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._idleId = 0;
            if (!this._ready())
                return GLib.SOURCE_REMOVE;
            const complete = this._complete;
            this.destroy();
            complete();
            return GLib.SOURCE_REMOVE;
        });
    }

    destroy() {
        if (this._idleId)
            GLib.source_remove(this._idleId);
        if (this._fallbackId)
            GLib.source_remove(this._fallbackId);
        this._idleId = this._fallbackId = 0;
        for (const [actor] of this._actors)
            actor.disconnectObject(this);
        this._actors = [];
        this._complete = null;
    }
}

// Keep stock's removal bookkeeping, replacing only its wrapper scale ease. The
// dismissed surface is already offscreen; an invisible, unscaled slot closes up.
export class NotificationRemovalMotion {
    constructor(onComplete = null) {
        this._onComplete = onComplete;
        this._items = new Map();
        this._groups = new Map();
        this._positions = new Map();
        this.pending = false;
    }

    has(item) {
        return this._items.has(item);
    }

    get running() {
        return this._items.size > 0;
    }

    run(item, remove, duration, group = null) {
        // A card that arrived in this frame has an infinite box until it is allocated.
        const placed = row => Number.isFinite(row.allocation.y1);
        const box = item.allocation;
        const from = placed(item) ? box.y2 - box.y1 : 0;
        const state = {opacity: item.opacity, scaling: item.layout_manager.scalingEnabled,
            scale: [item.scale_x, item.scale_y], to: 0, complete: null};
        // A second dismissal can target a survivor of the preceding one. Keep
        // its allocated slot, but drop any earlier height/position offsets.
        this._restorePosition(item);
        if (duration && group && !this._groups.has(group)) {
            const wrapper = group.get_parent();
            const allocation = wrapper.allocation;
            this._groups.set(group, {item, height: allocation.y2 - allocation.y1,
                positions: new Map(group.layout_manager._rows(group).filter(placed).map(row => {
                    const box = row.allocation;
                    return [row, {y: box.y1 + row.translation_y, height: box.y2 - box.y1}];
                }))});
            group.connectObject('destroy', () => this._groups.delete(group), this);
        }
        // Both stock removal methods issue exactly one ease. Preserve their
        // callbacks (focus, counts, urgency, map removal) without duplicating them.
        const owned = Object.hasOwn(item, 'ease');
        const ease = item.ease;
        // stock: gi://Clutter Actor
        item.ease = params => { state.complete = params.onComplete; };
        try {
            remove();
        } finally {
            if (owned)
                item.ease = ease;
            else
                delete item.ease;
        }
        item.remove_transition('scale-x');
        item.remove_transition('scale-y');
        item.set_scale(1, 1);
        item.layout_manager.scalingEnabled = false;
        item.opacity = 0;
        this._hold(item, from, duration, state);
    }

    // Phone sections supply empty slots and resize the promoted card and plates.
    resize(item, from, to, duration, complete = null) {
        if (this.has(item))
            item.disconnectObject(this);
        this._hold(item, from, duration, {phone: true, to, complete});
    }

    extendSlot(item, height) {
        if (this.has(item))
            item.height = item.natural_height + height;
    }

    _hold(item, from, duration, state) {
        this._items.set(item, state);
        item.connectObject('destroy', () => this._forget(item), this);
        item.height = Math.round(from);
        if (!duration || from === state.to) {
            this.finish(item);
            return;
        }
        this.pending = true;
    }

    start(duration, actor, from, to, complete) {
        this._stopTimeline();
        this.pending = false;
        this._popup = {actor, from, to, complete};
        if (!duration || !adjustAnimationTime(1)) {
            actor.height = to;
            this.destroy();
            return;
        }
        const slots = new Map([...this._items.keys()].map(slot => [slot, slot.natural_height]));
        const rows = new Map([...this._positions.keys()].map(row => [row, [row.translation_y, row.natural_height]]));
        const frameMs = 1000 / (global.stage.peek_stage_views()[0]?.get_refresh_rate() || 60);
        let age = 0;
        let previous = 0;
        // Use one frame clock for all geometry. Advance at most one display
        // interval per frame so a late frame cannot skip part of the slide.
        const timeline = this._timeline = new Clutter.Timeline({actor: global.stage,
            duration: 1000, repeat_count: -1});
        timeline.connectObject('new-frame', () => {
            const now = GLib.get_monotonic_time();
            age += animationElapsed(previous ? Math.min(frameMs, (now - previous) / 1000) : frameMs);
            previous = now;
            const [position] = spring(380, 0.68, age / 1000);
            const progress = Math.min(1, position);
            // Keep fractional heights out of St's allocation, where a pixel of
            // rounding at the popup edge can exceed a late step of the ease.
            const interpolate = (start, end) => Math.round(start + (end - start) * progress);
            for (const [slot, start] of slots) {
                const state = this._items.get(slot);
                if (state)
                    slot.height = interpolate(start, state.to);
            }
            for (const [row, [startY, startHeight]] of rows) {
                const state = this._positions.get(row);
                if (!state)
                    continue;
                row.translation_y = interpolate(startY, state.translation);
                if (state.height !== null)
                    row.height = interpolate(startHeight, state.height);
            }
            if (this._popup)
                this._popup.actor.height = interpolate(this._popup.from, this._popup.to);
            if (position >= 1)
                this.destroy();
        }, this);
        timeline.start();
    }

    detachPopup() {
        this._popup = null;
        if (!this._items.size && !this._positions.size)
            this._stopTimeline();
    }

    _stopTimeline() {
        this._timeline?.disconnectObject(this);
        this._timeline?.stop();
        this._timeline = null;
    }

    // Styling can remove a group's header or change its first row's border.
    // Fold that height difference into the leaving slot, and ease surviving rows
    // from their old positions. Their parent and the cards below keep moving too.
    sync() {
        for (const [group, {item, height, positions}] of this._groups) {
            group.disconnectObject(this);
            if (!this.has(item))
                continue;
            const rows = group.layout_manager._rows(group);
            const width = group.allocation.get_width();
            for (const row of rows) {
                if (this.has(row) || !positions.has(row))
                    continue;
                const previous = this._positions.get(row);
                const translation = previous?.translation ?? row.translation_y;
                const clip = previous?.clip ?? row.clip_to_allocation;
                this._restorePosition(row);
                const [, natural] = row.get_preferred_height(width);
                const height = Math.abs(natural - positions.get(row).height) > 0.01 ? natural : null;
                this._positions.set(row, {translation, clip, height});
                row.connectObject('destroy', () => this._positions.delete(row), this);
                if (height !== null) {
                    row.height = positions.get(row).height;
                    row.clip_to_allocation = true;
                }
            }
            const wrapper = group.get_parent();
            const [, natural] = wrapper.get_preferred_height(width);
            item.height = Math.max(0, Math.round(item.natural_height + height - natural));
            let y = 0;
            for (const row of rows) {
                if (!this.has(row) && positions.has(row)) {
                    const pending = this._positions.get(row);
                    row.translation_y = positions.get(row).y - y;
                    if (Math.abs(row.translation_y - pending.translation) < 0.01 && pending.height === null)
                        this._restorePosition(row);
                }
                y += Math.round(row.get_preferred_height(width)[1]);
            }
        }
        this._groups.clear();
    }

    _restorePosition(row) {
        const state = this._positions.get(row);
        if (!state)
            return;
        this._positions.delete(row);
        row.disconnectObject(this);
        row.translation_y = state.translation;
        if (state.height !== null) {
            row.height = -1;
            row.clip_to_allocation = state.clip;
        }
    }

    measure(measure) {
        const heights = [...this._positions].filter(([, state]) => state.height !== null)
            .map(([row]) => [row, row.natural_height, -1]);
        for (const [item, state] of this._items)
            heights.push([item, item.natural_height, state.to]);
        try {
            for (const [row, , target] of heights)
                row.height = target;
            return measure();
        } finally {
            for (const [row, height] of heights)
                row.height = height;
        }
    }

    _forget(item) {
        if (this._items.delete(item))
            this._onComplete?.();
    }

    finish(item) {
        const state = this._items.get(item);
        if (!state)
            return;
        this._restorePosition(item);
        this._forget(item);
        item.disconnectObject(this);
        item.height = -1;
        if (!state.phone) {
            item.opacity = state.opacity;
            item.layout_manager.scalingEnabled = state.scaling;
            item.set_scale(...state.scale);
        }
        state.complete?.();
    }

    destroy() {
        this._stopTimeline();
        this.pending = false;
        // Completing stock removals also removes notifications that have already
        // left their source, instead of resurrecting them when the feature stops.
        for (const item of [...this._items.keys()])
            this.finish(item);
        for (const row of [...this._positions.keys()])
            this._restorePosition(row);
        for (const group of this._groups.keys())
            group.disconnectObject(this);
        this._groups.clear();
        const popup = this._popup;
        this.detachPopup();
        popup?.complete();
    }
}

export function notificationDuration(actor, animate = true) {
    const settings = St.Settings.get();
    return animate && actor.mapped && settings.enable_animations &&
        settings.reducedMotion !== St.ReducedMotion.REDUCE ? ANIMATION_TIME : 0;
}

export function notificationPill() {
    const box = new St.BoxLayout({style_class: 'andromeda-notification-pill-content',
        y_align: Clutter.ActorAlign.CENTER, x_align: Clutter.ActorAlign.CENTER});
    const count = new St.Label({style_class: 'andromeda-notification-count',
        y_align: Clutter.ActorAlign.CENTER, visible: false});
    const chevron = new St.Icon({icon_name: 'pan-down-symbolic', icon_size: 16,
        pivot_point: new Graphene.Point({x: 0.5, y: 0.5})});
    box.add_child(count);
    box.add_child(chevron);
    return {box, count, chevron};
}

export function syncNotificationPill(pill, button, count) {
    pill.count.text = count > 1 ? count > 99 ? '99+' : `${count}` : '';
    pill.count.visible = count > 1;
    button[count > 1 ? 'add_style_class_name' : 'remove_style_class_name']('andromeda-notification-counted');
}

// Measure outside allocation and width notifications.
// Preferred width includes the button's 16px end margin. Keep the existing 18px
// text gap, or 8px on each side of a thumbnail, as the counter grows.
export function reserveNotificationPill(text, button, thumbnail = null) {
    const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
    const [, width] = button.get_preferred_width(-1);
    const margin = Math.max(50, width / scale + 8);
    const clearance = thumbnail ? margin + 48 + 8 : Math.max(60, width / scale + 18);
    const rtl = text.get_text_direction() === Clutter.TextDirection.RTL;
    const style = `padding-${rtl ? 'left' : 'right'}: ${clearance}px;`;
    if (text.style !== style)
        text.style = style;
    if (thumbnail) {
        const imageStyle = `margin: 12px ${rtl ? 0 : margin}px 0 ${rtl ? margin : 0}px;`;
        if (thumbnail.style !== imageStyle)
            thumbnail.style = imageStyle;
    }
}

export function rotateNotificationChevron(chevron, expanded, duration) {
    chevron.remove_transition('rotation-angle-z');
    easeActor(chevron, {rotation_angle_z: expanded ? 180 : 0, duration});
}

// Measure both layouts outside allocation. Keep the expanded children allocated at
// their natural heights behind a clip until a collapse finishes.
export class NotificationHeightMotion {
    constructor(actor) {
        this._actor = actor;
        this._clip = actor.clip_to_allocation;
        this._fades = new Set();
        this._chevrons = new Set();
        this.running = false;
    }

    _track(set, actor) {
        if (set.has(actor))
            return;
        set.add(actor);
        actor.connectObject('destroy', () => set.delete(actor), this);
    }

    run(expanded, layout, fades, chevrons, animate = true, reverseFades = () => []) {
        const actor = this._actor;
        const from = actor.height;
        const retarget = this.running;
        const angles = new Map(chevrons().map(chevron => [chevron, chevron.rotation_angle_z]));
        const opacities = new Map([...fades(), ...reverseFades()].map(child => [child, child.opacity]));
        actor.remove_transition('height');
        actor.height = -1;
        layout(expanded);
        const [, target] = actor.get_preferred_height(actor.width);
        if (!expanded)
            layout(true);
        this.running = true;
        this._complete = () => layout(expanded);
        const duration = notificationDuration(actor, animate);
        for (const child of reverseFades())
            child.show();
        for (const [children, showing] of [[fades(), expanded], [reverseFades(), !expanded]]) {
            for (const child of children) {
                this._track(this._fades, child);
                child.remove_transition('opacity');
                child.opacity = retarget ? opacities.get(child) ?? (showing ? 0 : 255) : showing ? 0 : 255;
                easeActor(child, {opacity: showing ? 255 : 0, duration}, showing ? STANDARD_DECELERATE : STANDARD_ACCELERATE);
            }
        }
        for (const chevron of chevrons()) {
            this._track(this._chevrons, chevron);
            chevron.remove_transition('rotation-angle-z');
            chevron.rotation_angle_z = angles.get(chevron) ?? (expanded ? 0 : 180);
            rotateNotificationChevron(chevron, expanded, duration);
        }
        this._expanded = expanded;
        actor.clip_to_allocation = true;
        actor.height = from;
        easeActor(actor, {height: target, duration,
            onComplete: () => this.finish()});
    }

    finish() {
        if (!this.running)
            return;
        const complete = this._complete;
        this.stop();
        complete();
    }

    // A stock rebuild may already have destroyed the children. Tracked destroy
    // signals drop those references before we restore the remaining live actors.
    stop() {
        this.running = false;
        this._complete = null;
        this._actor.remove_transition('height');
        this._actor.height = -1;
        this._actor.clip_to_allocation = this._clip;
        for (const child of this._fades) {
            child.remove_transition('opacity');
            child.opacity = 255;
        }
        for (const chevron of this._chevrons) {
            chevron.remove_transition('rotation-angle-z');
            chevron.rotation_angle_z = this._expanded ? 180 : 0;
        }
    }

    destroy(destroyed = false) {
        if (!this._actor)
            return;
        if (!destroyed) {
            this.stop();
            for (const chevron of this._chevrons)
                chevron.rotation_angle_z = 0;
        }
        for (const actor of [...this._fades, ...this._chevrons])
            actor.disconnectObject(this);
        this._fades.clear();
        this._chevrons.clear();
        this.running = false;
        this._complete = null;
        this._actor = null;
    }
}
