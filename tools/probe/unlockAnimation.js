import GLib from 'gi://GLib';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

// Observe the real stage drivers, including their zero-time paints and final restoration.
// Never seek a clock or replace the animation's paint/complete work.
export function traceUnlock(animation, shield, taskbarActors, api, motionTime, onRestored) {
    const originalPlay = animation._playStage;
    const originalRemember = animation._rememberActors;
    const originalRestore = animation._restoreActors;
    const hadPlay = Object.hasOwn(animation, '_playStage');
    const hadRemember = Object.hasOwn(animation, '_rememberActors');
    const hadRestore = Object.hasOwn(animation, '_restoreActors');
    const stages = [];
    const measurements = new Map();
    const observer = {};
    let records, reveal, content, taskbar, restored = false, surfacesRestored = false;
    let restoreDetail = [], surfaceDetail = [];
    let initial, run;
    const topWindowGroupVisible = global.top_window_group.visible;
    const now = () => GLib.get_monotonic_time() / 1000;
    const state = record => {
        const actor = record.actor;
        if (measurements.get(actor)?.destroyed)
            return {};
        return {opacity: actor.opacity, scale_x: actor.scale_x, scale_y: actor.scale_y,
            translation_x: actor.translation_x, translation_y: actor.translation_y};
    };
    // An actor that was never allocated keeps NaN on both sides (JSON prints it as null).
    const near = (a, b) => (!Number.isFinite(a) && !Number.isFinite(b)) || Math.abs(a - b) <= 0.001;
    const matches = (record, actual, frame) => Math.abs(actual.opacity - Math.round(record.opacity * frame.alpha)) <= 1 &&
        near(actual.scale_x, record.scale_x * (frame.scale ?? 1)) &&
        near(actual.scale_y, record.scale_y * (frame.scale ?? 1)) &&
        near(actual.translation_x, record.translation_x + record.dx * (frame.translation ?? 0)) &&
        near(actual.translation_y, record.translation_y + record.dy * (frame.translation ?? 0));
    animation._rememberActors = function (owner, actors, pivot = null) {
        // _start shows the hidden surface groups before measuring the desktop items. Capture
        // boxes here, before their transforms change, rather than before _start.
        for (const actor of new Set(actors.filter(Boolean))) {
            if (owner.records.has(actor))
                continue;
            const measurement = {actor: actor.name || `${actor.constructor.name}[${measurements.size}]`,
                box: pivot ? api.stageBox(actor) : null, pivot: pivot ? [...pivot] : null,
                allocation: actor.allocation.copy(), destroyed: false};
            measurements.set(actor, measurement);
            actor.connectObject('destroy', () => { measurement.destroyed = true; }, observer);
        }
        return originalRemember.call(this, owner, actors, pivot);
    };
    animation._playStage = function (owner, actors, time, paint, complete) {
        if (!run) {
            run = owner;
            records = [...run.records.values()];
            reveal = run.reveal;
            taskbar = taskbarActors.map(actor => run.records.get(actor)).filter(Boolean);
            const desktopActors = new Set(reveal.map(({record}) => record.actor));
            content = records.filter(record => !desktopActors.has(record.actor) && !taskbarActors.includes(record.actor));
            initial = records.map(state);
            const originalComplete = run.complete;
            run.complete = () => {
                surfaceDetail = run.groups.filter(group => group.actor.visible !== group.visible).map(group =>
                    ({actor: group.actor.name || String(group.actor), property: 'visible',
                        actual: group.actor.visible, expected: group.visible}));
                surfacesRestored = surfaceDetail.length === 0;
                return originalComplete();
            };
        }
        const entry = {frames: [], before: stages.at(-1)?.completed ?? stages.length === 0};
        stages.push(entry);
        let stage;
        const sample = () => entry.frames.push({elapsed: stage?.timeline.get_elapsed_time() ?? 0, wall: now(),
            actors: records.map(state), shield: shield._lockDialogGroup.opacity,
            translation: shield._lockDialogGroup.translation_y,
            held: Main.sessionMode.currentMode === 'unlock-dialog' && shield.locked && Main.modalCount > 0 &&
                global.window_group.visible && global.top_window_group.visible === topWindowGroupVisible});
        stage = originalPlay.call(this, owner, actors, time, elapsed => {
            paint(elapsed);
            // Completion forces an exact last paint after stopping/rewinding the
            // timeline. Keep only real clock samples for cadence/timing checks.
            if (!stage || owner.stages.has(stage))
                sample();
        }, normal => {
            entry.completed = normal;
            if (normal)
                entry.final = records.map(state);
            return complete(normal);
        });
        entry.stage = stage;
        entry.duration = stage.timeline.get_duration();
        return stage;
    };
    animation._restoreActors = function (owner) {
        originalRestore.call(this, owner);
        if (owner !== run)
            return;
        restoreDetail = records.flatMap(record => {
            const actor = record.actor, measurement = measurements.get(actor);
            if (measurement.destroyed)
                return [{actor: measurement.actor, property: 'destroyed', actual: true, expected: false}];
            const differences = [];
            const compare = (property, actual, expected) => {
                if (!near(actual, expected))
                    differences.push({actor: measurement.actor, property, actual, expected});
            };
            const actual = state(record), pivot = actor.get_pivot_point();
            for (const key of Object.keys(actual))
                compare(key, actual[key], record[key]);
            pivot.forEach((value, axis) => compare(`pivot.${axis ? 'y' : 'x'}`, value, record.pivot[axis]));
            const box = actor.allocation;
            // The charging label waits for an idle, so on a busy machine it is first laid out
            // during the reveal and has no earlier box to return to.
            for (const key of ['x1', 'y1', 'x2', 'y2'].filter(key => Number.isFinite(measurement.allocation[key])))
                compare(`allocation.${key}`, box[key], measurement.allocation[key]);
            return differences;
        });
        restored = restoreDetail.length === 0 && owner.records.size === 0;
        // The desktop render queued by finishUnlock may retire fixture actors on the
        // very next frame; inspect and remove them before stock releases the mode.
        onRestored?.();
    };
    return {
        get run() { return run; },
        get measurements() { return measurements; },
        verify(check, name) {
            const prefix = `unlock-animation: ${name}`;
            // _playStage normalizes against the unrounded adjusted time, while
            // Clutter stores an integer duration. Keep the fractional factor here.
            const scaled = time => motionTime(time) * St.Settings.get().slow_down_factor;
            const contentTime = scaled(api.UNLOCK_CONTENT_TIME);
            const backdropRaw = Math.max(run.home ? api.HOME_UNLOCK_TIME : api.WINDOW_UNLOCK_TIME, api.TASKBAR_UNLOCK_TIME);
            const backdropTime = scaled(backdropRaw);
            const summary = stages.map(entry => ({duration: entry.duration, frames: entry.frames.length,
                elapsed: entry.frames.at(-1)?.elapsed, completed: entry.completed, ordered: entry.before,
                maxFrameGap: Math.max(0, ...entry.frames.slice(1).map((frame, i) => frame.wall - entry.frames[i].wall))}));
            check(`${prefix} content precedes backdrop, desktop reveal and taskbar`, stages.length === 2 &&
                stages.every(entry => entry.completed && entry.before && entry.frames.length > 2), summary);
            check(`${prefix} stage durations follow motionTime and slowdown`, stages.length === 2 &&
                Math.abs(stages[0].duration - contentTime) <= 1 && Math.abs(stages[1].duration - backdropTime) <= 1 &&
                stages.every(entry => Math.abs(entry.frames.at(-1).elapsed - entry.duration) <= 34), summary);
            check(`${prefix} content and taskbar actors are sampled`, content.some(record => record.opacity > 0) &&
                taskbar.length === taskbarActors.length && taskbar.some(record => record.opacity > 0),
            {content: content.length, taskbar: taskbar.length, expectedTaskbar: taskbarActors.length});
            check(`${prefix} mode, modal and surfaces held throughout reveal`, stages.every(entry => entry.frames.every(frame =>
                frame.held && frame.translation === 0)));
            const values = (frame, record) => frame.actors[records.indexOf(record)];
            const contentFrames = stages[0]?.frames ?? [], backdropFrames = stages[1]?.frames ?? [];
            check(`${prefix} UI exits with unlockContentFrame while backdrop stays opaque`, contentFrames.length > 2 &&
                contentFrames.every(frame => frame.shield === 255 && content.every(record =>
                    matches(record, values(frame, record), api.unlockContentFrame(frame.elapsed * api.UNLOCK_CONTENT_TIME / contentTime))) &&
                    reveal.every(({record, delay}) => matches(record, values(frame, record), api.revealFrame(delay, 0))) &&
                    taskbar.every(record => matches(record, values(frame, record), {alpha: 0}))));
            check(`${prefix} desktop items start hidden, scaled to 0.9 and tucked toward the center`,
                reveal.every(({record}) =>
                    matches(record, initial[records.indexOf(record)], {alpha: 0, scale: 0.9, translation: 0.06})) &&
                (run.home ? reveal.length > 1 : reveal.length === 0));
            const opacity = run.home ? api.homeUnlockOpacity : api.windowUnlockOpacity;
            check(`${prefix} shield fade follows the backdrop clock`, backdropFrames.length > 2 && backdropFrames.every(frame =>
                Math.abs(frame.shield - Math.round(255 * opacity(api.UNLOCK_CONTENT_TIME + frame.elapsed * backdropRaw / backdropTime))) <= 1) &&
                backdropFrames.some(frame => frame.shield > 0 && frame.shield < 255));
            check(`${prefix} outgoing UI stays invisible under the fading backdrop`, backdropFrames.length > 2 &&
                backdropFrames.every(frame => content.every(record => matches(record, values(frame, record), api.unlockContentFrame(api.UNLOCK_CONTENT_TIME)))));
            check(`${prefix} per-item alpha, scale and page-pivot translation`, backdropFrames.length > 2 &&
                reveal.every(({record, delay}) => backdropFrames.every(frame =>
                    matches(record, values(frame, record), api.revealFrame(delay, frame.elapsed / backdropTime)))));
            check(`${prefix} desktop items reach their resting state by 500 ms`, !!stages[1]?.final &&
                (!run.home || backdropRaw === 500) && reveal.every(({record}) =>
                    matches(record, stages[1].final[records.indexOf(record)], {alpha: 1, scale: 1, translation: 0})));
            check(`${prefix} taskbar has its own accelerate-decelerate alpha stage`, backdropFrames.length > 2 &&
                backdropFrames.every(frame => taskbar.every(record => matches(record, values(frame, record),
                    {alpha: api.taskbarUnlockAlpha(frame.elapsed * backdropRaw / backdropTime)}))) &&
                backdropFrames.some(frame => taskbar.some(record => {
                    const alpha = values(frame, record).opacity;
                    return alpha > 0 && alpha < record.opacity;
                })));
            // Check observed threshold crossings against the nearest previous frame,
            // allowing two 60 Hz frames for integer alpha rounding and frame cadence.
            const crosses = (record, predicate, expected) => {
                const i = backdropFrames.findIndex(frame => predicate(values(frame, record).opacity, record.opacity));
                return i >= 0 && backdropFrames[i].elapsed >= expected - 34 &&
                    (i === 0 || backdropFrames[i - 1].elapsed <= expected + 34);
            };
            check(`${prefix} desktop items appear in the 200 ms stagger`,
                reveal.filter(({record}) => record.opacity > 0).every(({record, delay}) =>
                    crosses(record, alpha => alpha > 0, delay * scaled(200))));
            check(`${prefix} taskbar completes at its exported duration`, taskbar.filter(record => record.opacity > 0).every(record =>
                crosses(record, (alpha, full) => alpha >= full, scaled(api.TASKBAR_UNLOCK_TIME))));
            check(`${prefix} all actors, pivots, allocations and surfaces restored`, restored && surfacesRestored &&
                run.records.size === 0 && run.stages.size === 0 && stages.every(entry => !entry.stage.timeline.is_playing() &&
                    !entry.stage.firstPaint && !entry.stage.watchdog),
            {restored, surfacesRestored, actors: restoreDetail, surfaces: surfaceDetail,
                records: run.records.size, stages: run.stages.size,
                clocks: stages.map(entry => ({playing: entry.stage.timeline.is_playing(),
                    firstPaint: !!entry.stage.firstPaint, watchdog: entry.stage.watchdog}))});
            return summary;
        },
        stop() {
            if (hadPlay)
                animation._playStage = originalPlay;
            else
                delete animation._playStage;
            if (hadRemember)
                animation._rememberActors = originalRemember;
            else
                delete animation._rememberActors;
            if (hadRestore)
                animation._restoreActors = originalRestore;
            else
                delete animation._restoreActors;
            for (const [actor, measurement] of measurements) {
                if (!measurement.destroyed)
                    actor.disconnectObject(observer);
            }
        },
    };
}
