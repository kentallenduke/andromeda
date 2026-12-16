import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

function hasNewFrame(object) {
    const signal = GObject.signal_lookup('new-frame', Clutter.Timeline.$gtype);
    return GObject.signal_has_handler_pending(object, signal, null, true);
}

async function idleFrames(collected, wait) {
    const timelines = new Set([...collected.values()].map(({timeline}) => timeline));
    const zooms = new Set([...collected.values()].map(({zoom}) => zoom).filter(Boolean));
    const frames = {afterPaint: 0, timeline: 0, zoom: 0};
    const signals = [[global.stage, global.stage.connect('after-paint', () => frames.afterPaint++)]];
    try {
        for (const [kind, clocks] of [['timeline', timelines], ['zoom', zooms]]) {
            for (const clock of clocks)
                signals.push([clock, clock.connect('new-frame', () => frames[kind]++)]);
        }
        await wait(1000);
        return frames;
    } finally {
        for (const [object, id] of signals)
            object.disconnect(id);
    }
}

export async function fullscreenSlideEnds(ext, check, {featureReady, motionPreferenceSettled, poll, wait, paintFrame,
    spawnTaskbarWindow, probeDesktop, probeScale, windowMotionDone, paintsActor, traceUnredirect}) {
    const {_features: features, _settings: settings} = ext.stateObj;
    const {layoutManager: layout} = Main;
    const animation = St.Settings.get();
    const desktop = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const motion = new Gio.Settings({schema_id: 'org.gnome.desktop.a11y.interface'});
    const fixtureSettings = {'fullscreen-front-window-enabled': true, 'fullscreen-bar-slide-enabled': true,
        'taskbar-enabled': true, 'taskbar-always-show': true, 'taskbar-position': 'bottom',
        'secondary-top-bar-enabled': true};
    await motionPreferenceSettled(ext);
    const saved = [...Object.keys(fixtureSettings).map(key => [settings, key]), [desktop, 'enable-animations'],
        [motion, 'reduced-motion']].map(([store, key]) => [store, key, store.get_user_value(key)]);
    const savedSlowdown = animation.slow_down_factor;
    const {topBarActor, topBarSurface} = await import(`file://${ext.path}/lib/topBars.js`);
    const monitors = () => features.get('fullscreen-bar-slide')._monitors;
    const taskbar = index => features.get('taskbar').getBarActor(index);
    const barDetails = () => layout.monitors.map(({index, inFullscreen}) => {
        const bar = taskbar(index);
        const describe = actor => actor ? {visible: paintsActor(actor),
            translation: [actor.translation_x, actor.translation_y]} : null;
        return {index, inFullscreen, actors: {panel: describe(topBarActor(index)), surface: describe(topBarSurface(index)),
            taskbar: describe(bar), background: describe(bar?._background), row: describe(bar?.row)}};
    });
    // Every bar exists: hidden on a fullscreen monitor, visible and in place on the others.
    const barsAtRest = bars => bars.every(({inFullscreen, actors}) => Object.values(actors).every(actor =>
        actor && actor.visible === !inFullscreen && actor.translation.every(offset => offset === 0)));
    const until = async (description, predicate, timeout = 2000) => {
        const passed = await poll(predicate, timeout);
        check(`fullscreen slide ends: ${description}`, passed);
        if (!passed)
            throw new Error(description);
    };

    let client, window, pid, trace, restoreScale;
    const liveWindow = () => global.display.list_all_windows().find(candidate => candidate.get_pid() === pid);
    const stopClient = () => {
        client?.force_exit();
        client = null;
    };
    const openWindow = async () => {
        client = spawnTaskbarWindow(ext, 'org.probe.FullscreenSlideEnds');
        pid = Number(client.get_identifier());
        await until('Wayland fixture maps', () => {
            window = liveWindow();
            return window && windowMotionDone(window);
        }, 6000);
        window.move_to_monitor(layout.primaryIndex);
        window.activate(global.get_current_time());
        await until('fixture is focused on the primary monitor', () => window.get_monitor() === layout.primaryIndex &&
            global.display.focus_window === window && windowMotionDone(window));
        await paintFrame();
        await until('fixture and shelf animations settle', () => trace.report().openEases.length === 0);
    };
    const setFullscreen = fullscreen => {
        if (fullscreen)
            window.make_fullscreen();
        else
            window.unmake_fullscreen();
    };

    const run = async (entering, ending = 'normal', context = '') => {
        const name = `fullscreen slide ends: ${ending} on ${entering ? 'entry' : 'exit'}${context}`;
        const closes = ending === 'window closes';
        const reverses = ending === 'interrupted';
        const fullscreen = !closes && (reverses ? !entering : entering);
        const actor = window.get_compositor_private();
        const holdsBefore = trace.holdCount();
        const collected = new Map();
        const states = new Set();
        const collect = () => {
            const current = monitors();
            for (const state of current.values())
                states.add(state);
            const slides = current.get(layout.primaryIndex)?.slides;
            for (const [kind, slide] of slides ?? []) {
                if (!collected.has(slide))
                    collected.set(slide, {kind, timeline: slide.timeline});
                const record = collected.get(slide);
                if (slide.zoom)
                    record.zoom = slide.zoom;
                if (slide.paintId)
                    record.paintId = slide.paintId;
            }
            return slides;
        };
        const inspect = () => {
            collect();
            const windowSettled = layout.primaryMonitor.inFullscreen === fullscreen && (closes
                ? !liveWindow() && !global.get_window_actors().includes(actor)
                : window.fullscreen === fullscreen && window.get_monitor() === layout.primaryIndex && windowMotionDone(window));
            // A monitor change replaces the map, so also inspect the retired state.
            const monitorStates = [...states].map(state => ({index: state.monitor.index, slides: state.slides.size,
                overlay: state.overlay !== null, shellwm: state.shellwm !== null, resizeTimeoutId: state.resizeTimeoutId}));
            const overlays = layout.uiGroup.get_children().filter(child => child.name === 'andromeda-fullscreen-bar-slide').length;
            const slides = [...collected.values()].map(({kind, timeline, zoom, paintId}) => ({kind,
                playing: timeline.is_playing(), timelineHandler: hasNewFrame(timeline), hadZoom: Boolean(zoom),
                zoomHandler: Boolean(zoom && hasNewFrame(zoom)),
                paintHandler: Boolean(paintId && GObject.signal_handler_is_connected(global.stage, paintId))}));
            const bars = barDetails();
            const holdsAfter = trace.holdCount();
            const clean = windowSettled && !overlays && holdsAfter === holdsBefore && barsAtRest(bars) &&
                monitorStates.every(state => !state.slides && !state.overlay && !state.shellwm && state.resizeTimeoutId === 0) &&
                slides.every(slide => !slide.playing && !slide.timelineHandler && !slide.zoomHandler && !slide.paintHandler);
            return {clean, windowSettled, monitorStates, overlays, slides, bars, holdsBefore, holdsAfter};
        };

        let detail;
        const fullscreenId = global.display.connect('in-fullscreen-changed', collect);
        const paintId = global.stage.connect('after-paint', collect);
        try {
            collect();
            setFullscreen(entering);
            let runningSlides;
            const started = await poll(() => {
                const slides = collect();
                runningSlides = [...(slides?.values() ?? [])].filter(slide => slide.timeline.is_playing());
                return runningSlides.length > 0 && (closes || runningSlides.some(slide => slide.zoom));
            }, 2000);
            const zooms = [...collected.values()].map(({zoom}) => zoom).filter(Boolean);
            // Stock ease() uses stopped for completion. The other scale transition is a stock control.
            const stock = started && ['scale-x', 'scale-y'].map(prop => actor.get_transition(prop))
                .find(zoom => zoom?.is_playing() && !zooms.includes(zoom));
            check(`${name} starts a slide`, started, {runningSlides: runningSlides.length, collected: collected.size,
                slidesWithZoom: zooms.length, stockZoomHandler: stock ? hasNewFrame(stock) : null}, true);
            if (!started)
                throw new Error(`${name} did not reach the required slide state`);

            if (reverses)
                setFullscreen(fullscreen);
            else if (closes)
                stopClient();
            else if (ending === 'monitors changed')
                layout.emit('monitors-changed');

            await poll(() => (detail = inspect()).clean, 2000);
        } finally {
            global.stage.disconnect(paintId);
            global.display.disconnect(fullscreenId);
        }

        await wait(1500);
        const frames = await idleFrames(collected, wait);
        const settled = detail.clean;
        detail = inspect();
        check(`${name} releases the slide`, settled && detail.clean && !frames.timeline && !frames.zoom,
            {...detail, settled, frames}, true);
    };

    try {
        for (const [key, value] of Object.entries(fixtureSettings)) {
            if (typeof value === 'boolean')
                settings.set_boolean(key, value);
            else
                settings.set_string(key, value);
        }
        desktop.set_boolean('enable-animations', true);
        motion.set_string('reduced-motion', 'no-preference');
        animation.slow_down_factor = 1;
        const scale = Number(GLib.getenv('PROBE_SCALE') || 1);
        if (scale !== 1)
            restoreScale = await probeScale(check, scale, layout.monitors.length > 1, Number.isInteger(scale) ? 2 : null);
        await featureReady(ext);
        await featureReady(ext, 'fullscreen-bar-slide');
        await probeDesktop(ext, check, 'fullscreen slide ends');
        await motionPreferenceSettled(ext);
        await until('animations are on and reduced motion is off', () =>
            animation.enable_animations && animation.reducedMotion !== St.ReducedMotion.REDUCE);
        await paintFrame();
        trace = traceUnredirect();
        await openWindow();
        await until('bars are visible and at rest with an always-shown bottom taskbar', () => {
            const bar = taskbar(layout.primaryIndex);
            return !layout.primaryMonitor.inFullscreen && bar?._alwaysShow && bar._edgeName === 'bottom' && barsAtRest(barDetails());
        });
        await run(true);
        await run(false);
        await run(true, 'interrupted');
        await run(true, 'normal', ' before reversing exit');
        await run(false, 'interrupted');
        await run(false, 'normal', ' after reversing exit');
        await run(true, 'window closes');
        await openWindow();
        await run(true, 'normal', ' before closing during exit');
        await run(false, 'window closes');
        await openWindow();
        await run(true, 'monitors changed');
        await run(false, 'monitors changed');
    } finally {
        stopClient();
        try {
            if (pid)
                await poll(() => !liveWindow(), 2000);
            await motionPreferenceSettled(ext);
        } finally {
            try {
                for (const [store, key, value] of saved) {
                    if (value)
                        store.set_value(key, value);
                    else
                        store.reset(key);
                }
                animation.slow_down_factor = savedSlowdown;
                await restoreScale?.();
            } finally {
                trace?.restore();
            }
        }
    }
}
