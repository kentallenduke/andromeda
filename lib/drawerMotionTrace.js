import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {DrawerSurface} from './drawerSurface.js';
import {MotionTrace} from './motionTrace.js';

const TracedDrawerSurface = GObject.registerClass(
class TracedDrawerSurface extends DrawerSurface {
    vfunc_paint(node, context, flags) {
        super.vfunc_paint(node, context, flags);
        this.stats.composites++;
        this.stats.dirtyPaints += Boolean(flags & Clutter.EffectPaintFlags.ACTOR_DIRTY);
        const [valid, width, height] = this.get_target_size();
        this.stats.fbo = valid ? {width, height} : null;
    }
});

function swapSurface(drawer, surface) {
    const panel = drawer._panel;
    const previous = drawer._surface;
    surface.setAlpha(previous._alpha);
    surface.enabled = previous.enabled;
    // Insert directly after bounds so it still determines the offscreen size.
    const bounds = panel.get_effect('andromeda-drawer-bounds');
    const effects = panel.get_effects();
    const tail = effects.slice(effects.indexOf(bounds) + 1);
    for (const effect of tail)
        panel.remove_effect(effect);
    panel.add_effect_with_name('andromeda-drawer-surface', surface);
    for (const effect of tail) {
        if (effect !== previous)
            panel.add_effect(effect);
    }
    drawer._surface = surface;
}

// Constraints observe native allocations too, without altering the box. These
// objects are only attached while tracing; normal widgets keep native vfuncs.
const DrawerAllocationTrace = GObject.registerClass(
class DrawerAllocationTrace extends Clutter.Constraint {
    vfunc_update_allocation(_actor, _box) {
        this.stats.allocations++;
    }
});

// Inside the cache's paint chain: called only when its source is really painted.
const DrawerSourceTrace = GObject.registerClass(
class DrawerSourceTrace extends Clutter.Effect {
    vfunc_paint(node, context, flags) {
        this.stats.sourcePaints++;
        super.vfunc_paint(node, context, flags);
    }
});

// Only constructed while debug-motion-trace is on. No stage/layout hooks exist
// in the normal path. Counters are read at after-paint without forcing layout.
export class DrawerMotionTrace {
    constructor(drawer) {
        this._drawer = drawer;
        this._stopId = 0;
        this._stats = {relayouts: 0, allocations: 0, allocationChanges: 0,
            styles: 0, sourcePaints: 0, composites: 0, dirtyPaints: 0, fbo: null};
        this._tickDeltaMs = null;
        this._previous = {};
        this._trace = new MotionTrace({path: drawer._extension.path,
            monitor: () => Main.layoutManager.monitors[drawer._monitorIndex] ?? Main.layoutManager.primaryMonitor,
            markers: ['drawer.animate', 'drawer.gesture', 'drawer.ready', 'drawer.sample']});
        const surface = new TracedDrawerSurface();
        surface.stats = this._stats;
        swapSurface(drawer, surface);
        this._allocation = new DrawerAllocationTrace();
        this._allocation.stats = this._stats;
        drawer._grid.add_constraint(this._allocation);
        this._source = new DrawerSourceTrace();
        this._source.stats = this._stats;
        // Surface calls continue_paint only on a source redraw. Keep the source
        // trace last so it also runs after any other effects on the panel.
        drawer._panel.add_effect_with_name('andromeda-drawer-source-trace', this._source);
        this._signals = [
            [drawer._grid, drawer._grid.connect('queue-relayout', () => this._stats.relayouts++)],
            [drawer._grid, drawer._grid.connect('notify::allocation', () => this._stats.allocationChanges++)],
            [drawer._panel, drawer._panel.connect('style-changed', () => this._stats.styles++)],
        ];
        this._trace.watch('sheet', drawer._panel, () => {
            const tickDeltaMs = this._tickDeltaMs;
            this._tickDeltaMs = null;
            return {
                translation_y: drawer._warmTranslation ?? drawer._sheetMotion.translation_y,
                painted_translation_y: drawer._sheetMotion.translation_y,
                progress: drawer._openProgress, warm: drawer._warmTranslation !== null,
                timelineProgress: drawer._timeline
                    ? drawer._timeline.get_elapsed_time() / drawer._timeline.duration : null,
                tickDeltaMs,
                duration_ms: drawer._timeline?.duration ?? null,
                timelineCount: drawer._timeline ? 1 : 0,
                pending: !!(drawer._paintId || drawer._animationLater),
                gesture: !!drawer._gesture, tracking: !!drawer._gesture?.tracking,
                travel: drawer._gesture?.travel ?? drawer._shiftRange,
                surface: drawer._surface.enabled,
                resourceScale: drawer._panel.get_resource_scale(),
            };
        });
        this._trace.watch('grid', drawer._grid, () => {
            const counters = {};
            for (const name of ['relayouts', 'allocations', 'allocationChanges', 'styles',
                'sourcePaints', 'composites', 'dirtyPaints']) {
                counters[name] = this._stats[name] - (this._previous[name] ?? 0);
                this._previous[name] = this._stats[name];
            }
            return {...counters, fbo: this._stats.fbo,
                cells: drawer._gridButtons.length,
                building: !!(drawer._refreshId || drawer._gridBuildId),
                // Rev 25 removed the entire backdrop, including its blur effect.
                blurRedraws: 0, blurFbo: null};
        });
        this._trace.watch('scrim', drawer._scrim);
        this._arm();
    }

    get rows() {
        return this._trace._rows ?? [];
    }

    get header() {
        return this._trace._header;
    }

    mark(label, data = {}) {
        this._trace.mark(label, data);
    }

    recordTick(timeline) {
        // A tick can run without a paint. Preserve the largest dispatch delta
        // until the next sample, including the terminal tick after _timeline clears.
        this._tickDeltaMs = Math.max(this._tickDeltaMs ?? 0, timeline.get_delta());
    }

    start(reason) {
        this._begin(reason);
    }

    _begin(reason) {
        if (this._stopId)
            GLib.source_remove(this._stopId);
        this._stopId = 0;
        if (!this._trace._rows) {
            this._previous = {...this._stats};
            this._tickDeltaMs = null;
        }
        this._trace.start(reason);
    }

    _scheduleStop() {
        if (this._stopId)
            GLib.source_remove(this._stopId);
        this._stopId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1000, () => {
            if (this._drawer.isOpen || this._drawer._gesture || this._drawer.isAnimating)
                return GLib.SOURCE_CONTINUE;
            this._stopId = 0;
            this._trace.stop();
            this._arm();
            return GLib.SOURCE_REMOVE;
        });
    }

    _arm() {
        const d = this._drawer, trace = this._trace;
        trace.hook(d, 'open', 'drawer.open', () => this._begin('drawer-open'));
        trace.hook(d, 'close', 'drawer.close', null, () => this._scheduleStop());
        trace.hook(d, '_animate', 'drawer.animate', opening => {
            this._begin(opening ? 'drawer-open' : 'drawer-close');
            return {opening, from: d._openProgress};
        });
        trace.hook(d, '_beginGesture', 'drawer.gesture', progress => {
            this._begin('drawer-gesture');
            return {opening: progress === 0, from: progress};
        }, () => this._scheduleStop());
        trace.hook(d, 'endGesture', 'drawer.settle', open => ({opening: open, from: d._openProgress}));
        trace.hook(d, '_finishSurfaceWarm', 'drawer.ready', () => ({
            warmed: d._warmTranslation !== null, translation_y: d._warmTranslation ?? d._sheetMotion.translation_y,
        }));
        // Frame brackets cannot attribute time spent outside layout/paint. Keep
        // synchronous work spans in memory (no console I/O during motion).
        for (const [method, name] of [['_prepareOpen', 'prepare-open'], ['_position', 'position'],
            ['_queryChanged', 'query'], ['_syncStyle', 'style'], ['_releaseSurface', 'release-surface']]) {
            const starts = [];
            trace.hook(d, method, `drawer.work.${name}`, () => {
                starts.push(GLib.get_monotonic_time());
                return {surface: d._surface.enabled};
            }, () => trace.mark(`drawer.work.${name}.done`, {
                elapsed_us: GLib.get_monotonic_time() - starts.pop(), surface: d._surface.enabled,
                refreshPending: !!d._refreshPending,
            }));
        }
        if (d._actor.visible)
            this._begin('armed-while-visible');
    }

    destroy() {
        if (this._stopId)
            GLib.source_remove(this._stopId);
        this._stopId = 0;
        this._trace.stop();
        for (const [actor, id] of this._signals)
            actor.disconnect(id);
        const d = this._drawer;
        d._grid.remove_constraint(this._allocation);
        d._panel.remove_effect(this._source);
        swapSurface(d, new DrawerSurface());
    }
}
