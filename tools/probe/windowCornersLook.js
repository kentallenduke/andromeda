import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {HEIGHT, WIDTH, readback, rect, windowCornersFixture} from './windowCornersFixture.js';

const NAME = 'andromeda-window-corners';
const CORNERS = [[0, 0], [1, 0], [0, 1], [1, 1]];
const actorFor = window => window.get_compositor_private();
const effectFor = actor => actor.get_effect(NAME);
const enabled = actor => !!effectFor(actor)?.enabled;

function atCorner(frame, index, inset) {
    const [right, bottom] = CORNERS[index];
    return [frame.x + (right ? frame.width - inset : inset),
        frame.y + (bottom ? frame.height - inset : inset)];
}

function frameProjection(actor, buffer) {
    if (!actor?.mapped || !actor.has_allocation() || !actor.get_paint_opacity())
        return null;
    const box = actor.get_transformed_extents();
    const sx = box.get_width() / buffer.width, sy = box.get_height() / buffer.height;
    return (x, y) => [box.origin.x + (x - buffer.x) * sx, box.origin.y + (y - buffer.y) * sy];
}

function lampProjection(sheet) {
    return (x, y) => {
        const [across, rest] = sheet.side ? [y, x] : [x, y];
        const {along, start, end} = sheet.row(rest);
        const bent = start + (end - start) * (across - sheet.lo) / (sheet.hi - sheet.lo);
        return sheet.side ? [along, bent] : [bent, along];
    };
}

function viewPixels(view, readPixels) {
    const framebuffer = view.get_framebuffer(), layout = view.layout, scale = view.scale;
    const width = framebuffer.get_width(), height = framebuffer.get_height();
    // A read usually covers the whole corner. If points are further apart at a
    // larger scale, read the next block only when we need it.
    return points => {
        let x0 = 0, y0 = 0, pixels = null;
        return points.map(([stageX, stageY]) => {
            const x = Math.floor((stageX - layout.x) * scale);
            const y = Math.floor((stageY - layout.y) * scale);
            if (!Number.isFinite(x + y) || x < 0 || y < 0 || x >= width || y >= height)
                return null;
            if (!pixels || x < x0 || y < y0 || x >= x0 + WIDTH || y >= y0 + HEIGHT) {
                x0 = Math.max(0, Math.min(x - (WIDTH >> 1), width - WIDTH));
                y0 = Math.max(0, Math.min(y - (HEIGHT >> 1), height - HEIGHT));
                pixels = readPixels(framebuffer, x0, y0);
            }
            const offset = ((y - y0) * WIDTH + x - x0) * 4;
            return [...pixels.subarray(offset, offset + 4)];
        });
    };
}

const black = pixel => pixel[3] === 255 && pixel.slice(0, 3).every(value => value < 10);
const matches = (a, b, tolerance) => a.every((value, i) => Math.abs(value - b[i]) <= tolerance);
const fixtureColor = pixel => pixel[0] > 75 && pixel[0] > Math.max(pixel[1], pixel[2]) + 35;

function hasMappedClone(actor, source) {
    return actor.mapped && (actor instanceof Clutter.Clone && actor.source === source ||
        actor.get_children().some(child => hasMappedClone(child, source)));
}

function sampleCorners(view, readPixels, targets, record) {
    const read = viewPixels(view, readPixels);
    for (const {frame, project, kind, known} of targets) {
        if (!project)
            continue;
        for (let i = 0; i < CORNERS.length; i++) {
            const points = [2, 24, -5].map(inset => project(...atCorner(frame, i, inset)));
            const [tip, inside, outside] = read(points);
            if (tip)
                record({index: i, kind, known, tip, inside, outside, scale: view.scale});
        }
    }
}

// How dark it gets outside the arc, and how much a scan outward gets darker again. The fixture's green is far from the
// backdrop's, its red close: red shows the shadow alone.
function outsideArc(view, read, frame, index, radius, backdrop, channel = 1) {
    const [right, bottom] = CORNERS[index];
    const [cornerX, cornerY] = atCorner(frame, index, 0);
    const {scale, layout} = view;
    // Walk physical pixel centers from the arc center toward the outside of the frame.
    function axis(origin, sign, viewOrigin) {
        const center = (origin - sign * radius - viewOrigin) * scale;
        const end = (origin + sign * 14 - viewOrigin) * scale;
        const first = Math.ceil(Math.min(center, end) - 0.5);
        const last = Math.floor(Math.max(center, end) - 0.5);
        return Array.from({length: last - first + 1}, (_, i) => {
            const pixel = sign > 0 ? first + i : last - i;
            const stage = viewOrigin + (pixel + 0.5) / scale;
            return {stage, outward: (stage - origin) * sign};
        });
    }
    const xs = axis(cornerX, right ? 1 : -1, layout.x), ys = axis(cornerY, bottom ? 1 : -1, layout.y);
    const middle = xs[Math.floor(xs.length / 2)].stage;
    // Center each readback block horizontally so it spans the entire row at the tested scales.
    const pixels = read(ys.flatMap(y => [[middle, y.stage], ...xs.map(x => [x.stage, y.stage])]));
    if (pixels.some(pixel => !pixel))
        return null;
    const darkening = ys.map((y, row) => xs.map((x, col) =>
        Math.hypot(x.outward + radius, y.outward + radius) >= radius + 1.5 ?
            1 - pixels[row * (xs.length + 1) + col + 1][channel] / backdrop[channel] : null));
    let rise = 0, darkest = 0;
    function scan(line) {
        let minimum = Infinity;
        for (const value of line) {
            if (value === null)
                continue;
            minimum = Math.min(minimum, value);
            rise = Math.max(rise, value - minimum);
            darkest = Math.max(darkest, value);
        }
    }
    xs.forEach((x, col) => {
        if (x.outward <= 6)
            scan(darkening.map(row => row[col]));
    });
    ys.forEach((y, row) => {
        if (y.outward <= 6)
            scan(darkening[row]);
    });
    return {rise, darkest};
}

async function captureCorners(window, stats, capture = paint => paint()) {
    const actor = actorFor(window);
    const frame = window.get_frame_rect(), buffer = window.get_buffer_rect();
    const before = {copy: stats.copy, transparent: stats.transparent};
    const content = capture(() => actor.paint_to_content(null));
    const after = {copy: stats.copy, transparent: stats.transparent};
    if (!content)
        throw new Error('Window corners capture returned no content');
    const stream = Gio.MemoryOutputStream.new_resizable();
    try {
        const pixbuf = await Shell.Screenshot.composite_to_stream(content.get_texture(), 0, 0, -1, -1,
            1, null, 0, 0, 1, stream);
        const bytes = pixbuf.get_pixels();
        const alpha = (index, inset) => {
            const [x, y] = atCorner(frame, index, inset);
            const col = Math.floor((x - buffer.x) * pixbuf.width / buffer.width);
            const row = Math.floor((y - buffer.y) * pixbuf.height / buffer.height);
            if (col < 0 || row < 0 || col >= pixbuf.width || row >= pixbuf.height)
                throw new Error('Window corner is outside its capture');
            return pixbuf.n_channels === 4 ? bytes[row * pixbuf.rowstride + col * 4 + 3] : 255;
        };
        return {before, after, tip: CORNERS.map((_, i) => alpha(i, 2)),
            slope: CORNERS.map((_, i) => alpha(i, 3.5)), inside: CORNERS.map((_, i) => alpha(i, 24))};
    } finally {
        stream.close(null);
    }
}

export async function windowCornersLookProbe(ext, check, helpers) {
    const {featureReady, paintFrame, poll, wait, log, shellLogOffset, shellErrorsSince, keyboard, pointer,
        motionPreferenceSettled} = helpers;
    if (!['keyfile', 'memory'].includes(GLib.getenv('GSETTINGS_BACKEND')))
        throw new Error('windowCornersLook requires isolated settings');
    const {stats, withCoveredCorners} = await import(`file://${ext.path}/lib/windowCorners.js`);
    const state = ext.stateObj, settings = state._settings;
    const features = state._features;
    const layout = Main.layoutManager, wm = Main.wm, manager = global.workspace_manager;
    const monitor = layout.primaryMonitor;
    // Read after setup, once the always-shown taskbar holds its space: a step before this one can leave
    // the taskbar rebuilding, and a work area read then still covers it.
    let area, floating;
    const originalDesk = manager.get_active_workspace();
    const [pointerX, pointerY] = global.get_pointer();
    const wallpaper = new Gio.Settings({schema_id: 'org.gnome.desktop.background'});
    const desktop = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const motion = new Gio.Settings({schema_id: 'org.gnome.desktop.a11y.interface'});
    const saved = [[wallpaper, 'primary-color'], [wallpaper, 'color-shading-type'], [wallpaper, 'picture-options'],
        [desktop, 'enable-animations'], [motion, 'reduced-motion'], [settings, 'minimize-effect'],
        [settings, 'taskbar-always-show']].map(([object, key]) => [object, key, object.get_user_value(key)]);
    const {dir, command, until, activate, geometry, cornerFeature, toggle, overview, launch, cleanup} =
        windowCornersFixture(ext, helpers);
    const checked = (name, ok, numbers) => check(`windowCornersLook: ${name}`, ok, numbers, true, {fatal: false});
    const byTitle = title => global.get_window_actors().find(actor => actor.meta_window.title === title);
    const windowTitle = id => `Window corners probe ${id}`;
    const time = () => global.get_current_time();
    const switchData = () => wm._workspaceAnimation._switchData;
    const switchesSettled = () => !switchData() && !wm._switchInProgress;
    const wmSettled = actor => ![wm._mapping, wm._minimizing, wm._unminimizing, wm._resizing, wm._resizePending, wm._destroying]
        .some(actors => actors.has(actor));
    const diagnostics = offset => shellErrorsSince(offset, /WARNING|CRITICAL|JS ERROR/);
    const effectCount = () => global.get_window_actors().reduce((sum, actor) =>
        sum + (actor.get_effects() ?? []).filter(effect => effect.get_name() === NAME).length, 0);
    const movePointer = (x, y) => pointer.notify_absolute_motion(GLib.get_monotonic_time(), Math.round(x), Math.round(y));
    const mouse = state => pointer.notify_button(GLib.get_monotonic_time(), 1, state);
    const alt = state => keyboard.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_Alt_L, state);
    let extraDesk = null, taskbar, quickSwitch, tiling, desks, readPixels, subject;

    function known(window) {
        return !!cornerFeature()?._windows.get(window)?.look?.some(corner => corner?.square);
    }

    function previewOf(window) {
        return [...desks._windows._previews.keys()].find(preview => preview.metaWindow === window && preview.mapped);
    }

    function windowTargets(window, actor, {desk = false, previews = false, lamp = false, closing = null} = {}) {
        if (desk && switchData()) {
            const frame = window.get_frame_rect(), buffer = window.get_buffer_rect();
            const learned = known(window);
            return switchData().monitors.flatMap(group =>
                group._workspaceGroups.flatMap(workspace =>
                    workspace._windowRecords.filter(record => record.windowActor === actor).map(({clone}) => ({
                        frame, kind: 'desk clone', known: learned,
                        project: frameProjection(clone, buffer), monitor: group.index,
                    }))));
        }
        const frame = closing ? closing.frame : window.get_frame_rect();
        const buffer = closing ? closing.buffer : window.get_buffer_rect();
        const sheet = lamp ? taskbar._minimizeTransitions.get(actor)?.sheet : null;
        const targets = [];
        const preview = previews ? previewOf(window) : null;
        const clone = preview?.window_container.get_children().find(child => child.source === actor);
        if (clone?.mapped) {
            targets.push({frame, project: frameProjection(clone, buffer), kind: 'overview clone', known: false});
        }
        if (!previews || !layout.overviewGroup.visible || Main.overview.animationInProgress) {
            targets.push({frame, project: sheet ? lampProjection(sheet) : frameProjection(actor, buffer),
                kind: sheet ? 'lamp' : 'window', known: known(window)});
        }
        const snapshot = actor?.__animationInfo;
        if (snapshot?.clone.mapped) {
            // A snapshot of the maximized size is square by design.
            const area = layout.getWorkAreaForMonitor(window.get_monitor());
            const filled = snapshot.oldRect.width >= area.width - 2 && snapshot.oldRect.height >= area.height - 2;
            targets.push({frame: snapshot.oldRect, project: frameProjection(snapshot.clone, snapshot.oldRect),
                kind: 'resize snapshot', known: known(window) && !filled});
        }
        return targets;
    }

    // paintFrame returns after the first view; with two monitors each one paints on its own frame clock.
    async function paintViews() {
        const views = global.stage.peek_stage_views(), seen = new Set();
        const id = global.stage.connect('after-paint', (_stage, view) => seen.add(view));
        try {
            global.stage.queue_redraw();
            if (!await poll(() => views.every(view => seen.has(view)), 5000))
                throw new Error('Window corners probe timed out waiting for every view to paint');
        } finally {
            global.stage.disconnect(id);
        }
    }

    async function recordFrames(sample, run = paintViews) {
        let error = null;
        const id = global.stage.connect('after-paint', (_stage, view) => {
            if (error)
                return;
            try {
                sample(view);
            } catch (caught) {
                error = caught;
            }
        });
        try {
            await run();
            if (error)
                throw error;
        } finally {
            global.stage.disconnect(id);
        }
    }

    async function steadyCorners(name, window, on, monitors = [layout.monitors[window.get_monitor()]]) {
        const pixels = new Map();
        const actor = actorFor(window);
        await recordFrames(view => {
            const output = monitors.find(m => m.x === view.layout.x && m.y === view.layout.y);
            if (output) {
                sampleCorners(view, readPixels, windowTargets(window, actor),
                    sample => pixels.set(`${output.index}/${sample.index}`, {...sample, monitor: output.index}));
            }
        });
        const found = [...pixels.values()];
        const pass = monitors.every(output => found.filter(sample => sample.monitor === output.index).length ===
            4 / monitors.length) && found.every(({tip, inside, outside}) =>
            inside && fixtureColor(inside) && !black(tip) &&
            (on ? outside && !black(outside) && matches(tip, outside, 20) : matches(tip, inside, 8)));
        checked(name, pass, {expected: on ? 'round' : 'square', corners: found});
    }

    async function transitions(window, on) {
        const actor = actorFor(window);
        const mode = on ? 'on' : 'off';
        const ready = () => wmSettled(actor) && !tiling._resize.animations.has(window);
        async function transition(name, run, moving, targets, {strict = false, lamp = false, required} = {}) {
            const numbers = {name, paints: 0, moving: 0, corners: 0, motionCorners: 0, motionBackdrop: 0, square: 0,
                known: 0, knownMotion: 0, squareMotion: 0, roundMotion: 0, black: 0, worst: [], motionKinds: {}};
            const before = stats.transparent;
            await recordFrames(view => {
                const inMotion = moving();
                numbers.paints++;
                numbers.moving += Number(inMotion);
                const here = targets().filter(target => target.monitor === undefined ||
                    layout.monitors[target.monitor].x === view.layout.x &&
                    layout.monitors[target.monitor].y === view.layout.y);
                sampleCorners(view, readPixels, here, sample => {
                    const {tip, inside, outside, kind} = sample;
                    numbers.corners++;
                    numbers.motionCorners += Number(inMotion);
                    if (inMotion)
                        numbers.motionKinds[kind] = (numbers.motionKinds[kind] ?? 0) + 1;
                    const backdrop = outside && !black(outside);
                    // Our passes never reach the inside sample; a black one is the window's own snapshot content.
                    const bad = on && backdrop && black(tip) && inside && !black(inside);
                    numbers.black += Number(!!bad);
                    numbers.motionBackdrop += Number(!!backdrop && inMotion);
                    const comparable = inside && fixtureColor(inside) && backdrop && !fixtureColor(outside);
                    const testSquare = strict && on && sample.known && comparable;
                    numbers.known += Number(!!testSquare);
                    numbers.knownMotion += Number(!!testSquare && inMotion);
                    const square = comparable && matches(tip, inside, 12);
                    numbers.square += Number(!!square && !!testSquare);
                    numbers.squareMotion += Number(!!square && inMotion);
                    numbers.roundMotion += Number(!!comparable && inMotion && matches(tip, outside, 20));
                    if ((bad || square && testSquare) && numbers.worst.length < 4)
                        numbers.worst.push({paint: numbers.paints, ...sample});
                });
            }, async () => {
                await run();
                await paintFrame();
            });
            numbers.transparent = stats.transparent - before;
            const appearance = !strict || (on ? numbers.roundMotion > 0 && numbers.knownMotion > 0 :
                numbers.squareMotion > 0);
            checked(`transitions ${mode} ${name}`, numbers.moving > 0 && numbers.motionCorners > 0 &&
                numbers.motionBackdrop > 0 && !numbers.black && !numbers.square && appearance &&
                (!required || numbers.motionKinds[required] > 0) &&
                (!lamp || (numbers.motionKinds.lamp > 0 && (on ? numbers.transparent > 0 : numbers.transparent === 0))),
            numbers);
        }

        const live = () => windowTargets(window, actor);
        const sizeMotion = () => !ready();
        const size = (label, action, finished, options) => transition(label, async () => {
            await action();
            await paintFrame();
            await until(label, () => finished() && ready());
        }, sizeMotion, live, options);
        const resizeFrom = rect(window.get_frame_rect());
        const resizeTo = {...resizeFrom, width: resizeFrom.width + (on ? -40 : 40)};
        await size('animated resize', () => tiling._resize.move(window, resizeTo, resizeFrom), () =>
            Math.abs(window.get_frame_rect().width - resizeTo.width) <= 2, {required: 'resize snapshot'});
        await size('maximize', () => window.maximize(), () => window.is_maximized());
        checkExcluded(`maximized ${mode}`, window, window.is_maximized());
        await size('unmaximize', () => window.unmaximize(), () => !window.get_maximize_flags(), {strict: true});
        await size('half tile', () => tiling.tile(window, 'left'), () => tiling.getTile(window) === 'left');
        // Andromeda's tiles keep the floating corners (spec 145 Rev 4), next to the taskbar fillets of spec 12.
        await poll(() => enabled(actor) === on, 3000);
        checked(`candidates half tiled ${mode}`, tiling.getTile(window) === 'left' && enabled(actor) === on,
            {tile: tiling.getTile(window), enabled: enabled(actor)});
        await size('untile', () => tiling.untile(window), () => !tiling.getTile(window));
        await toggle(on, [window]);

        for (const effect of ['magic-lamp', 'shrink']) {
            settings.set_string('minimize-effect', effect);
            await until(`${effect} minimize handler`, () => taskbar._lampSelected === (effect === 'magic-lamp'));
            await until('fixture taskbar icon geometry', () => window.get_icon_geometry()[0]);
            const lamp = effect === 'magic-lamp';
            const targets = () => windowTargets(window, actor, {lamp});
            const moving = () => lamp ? !!taskbar._minimizeTransitions.get(actor)?.lamp : !wmSettled(actor);
            await transition(`${effect} minimize`, async () => {
                window.minimize();
                await until('minimized fixture', () => window.minimized && !actor.mapped && ready());
            }, moving, targets, {lamp});
            await transition(`${effect} restore`, async () => {
                window.unminimize();
                activate(window);
                await until('restored fixture', () => !window.minimized && actor.mapped && ready());
            }, moving, targets, {lamp, strict: !lamp});
        }

        let opening = null;
        const openActor = () => opening ??= byTitle(windowTitle('opening'));
        await transition('open', async () => {
            command('open opening square');
            await until('open fixture mapping', () => openActor()?.mapped && wmSettled(openActor()));
        }, () => wm._mapping.has(openActor()), () => {
            const actor = openActor();
            return actor ? windowTargets(actor.meta_window, actor) : [];
        });
        const openWindow = opening.meta_window;
        const closing = {frame: openWindow.get_frame_rect(), buffer: openWindow.get_buffer_rect()};
        await toggle(on, [openWindow]);
        await transition('close', async () => {
            command('close opening');
            await until('close fixture removed', () => !global.get_window_actors().includes(opening));
        }, () => wm._destroying.has(opening), () => wm._destroying.has(opening)
            ? windowTargets(openWindow, opening, {closing}) : []);
        activate(window);
        await toggle(on, [window]);

        const next = manager.get_workspace_by_index(originalDesk.index() + 1);
        for (const desk of [next, originalDesk]) {
            await transition(desk === next ? 'desk switch away' : 'desk switch back', async () => {
                desk.activate(time());
                await until('desk switch to settle', () => manager.get_active_workspace() === desk && switchesSettled());
            }, () => !!switchData(), () => windowTargets(window, actor, {desk: true}), {strict: true});
        }

        await size('fullscreen', () => window.make_fullscreen(), () => window.is_fullscreen());
        checkExcluded(`fullscreen ${mode}`, window, window.is_fullscreen());
        await size('leave fullscreen', () => window.unmake_fullscreen(), () => !window.is_fullscreen());
        await toggle(on, [window]);
        for (const visible of [true, false]) {
            await transition(visible ? 'overview open' : 'overview close', () => overview(visible),
                () => Main.overview.animationInProgress, () => windowTargets(window, actor, {previews: true}),
                {required: 'overview clone'});
        }
        await steadyCorners(`transitions ${mode} settled desktop`, window, on);
    }

    function checkExcluded(name, window, stateReached, fresh = false) {
        const effect = effectFor(actorFor(window));
        checked(`candidates ${name}`, stateReached && (!effect || !fresh && !effect.enabled),
            {stateReached, type: window.get_window_type(), attached: !!effect, enabled: !!effect?.enabled});
    }

    async function openFixture(id, kind) {
        const title = kind === 'pip' ? 'Picture in picture' : windowTitle(id);
        command(`open ${id} ${kind}`);
        await until(`${id} fixture`, () => {
            const actor = byTitle(title);
            return actor?.mapped && wmSettled(actor);
        });
        return byTitle(title).meta_window;
    }

    async function closeFixture(id, title = windowTitle(id)) {
        command(`close ${id}`);
        await until(`${id} fixture to close`, () => !byTitle(title));
    }

    async function shadowProfiles() {
        const {appWindowRadius} = await import(`file://${ext.path}/lib/appWindowShape.js`);
        const radius = appWindowRadius(settings);
        const onMonitor = view => view.layout.x === monitor.x && view.layout.y === monitor.y;
        let backdrop;
        await recordFrames(view => {
            if (onMonitor(view)) {
                [backdrop] = viewPixels(view, readPixels)([[area.x + area.width * 0.15, area.y + area.height * 0.8]]);
            }
        });
        if (!backdrop || backdrop[0] < 180 || !matches(backdrop.slice(0, 3), Array(3).fill(backdrop[0]), 2))
            throw new Error(`Window corners shadow probe needs a light, uniform backdrop, got ${backdrop}`);
        // 1.5 has a recorded 0.0625 on the focused wide shadow, 1.667 0.03125 on the focused tight one (spec 145, Known limits).
        const riseLimit = {'1.5': 0.07, '1.6666667': 0.035}[GLib.getenv('PROBE_SCALE')] ?? 0.03;
        for (const kind of ['tight-shadow', 'wide-shadow']) {
            await toggle(false);
            const window = await openFixture(kind, kind);
            const frame = rect(window.get_frame_rect());
            frame.x = area.x + Math.round((area.width - frame.width) / 2);
            frame.y = area.y + area.height - frame.height - 48;
            geometry(window, frame);
            await until(`${kind} fixture in position`, () => {
                const actual = window.get_frame_rect();
                return actual.x === frame.x && actual.y === frame.y && wmSettled(actorFor(window));
            });
            for (const on of [false, true]) {
                await toggle(on, [window]);
                for (const focused of [true, false]) {
                    activate(focused ? window : subject);
                    await until(`${kind} ${focused ? 'focused' : 'unfocused'}`, () => window.appears_focused === focused);
                    if (on) {
                        await until(`${kind} shadow read`, () => {
                            const entry = cornerFeature()._windows.get(window);
                            return entry.looks.has(focused) && entry.look === entry.looks.get(focused) && enabled(entry.actor);
                        });
                    }
                    await wait(300);
                    let numbers;
                    await recordFrames(view => {
                        if (!onMonitor(view))
                            return;
                        const read = viewPixels(view, readPixels);
                        const frame = window.get_frame_rect();
                        const corners = [2, 3].map(index => outsideArc(view, read, frame, index, radius, backdrop, 0)?.rise ?? null);
                        const edge = read([2, 5, 30].map(offset =>
                            [frame.x + frame.width / 2, frame.y + frame.height + offset]));
                        numbers = {rise: corners.includes(null) ? null : Math.max(...corners), corners,
                            darkening: edge.map(pixel => pixel ? 1 - pixel[0] / backdrop[0] : null), backdrop};
                    });
                    const label = `${kind} ${focused ? 'focused' : 'unfocused'} ${on ? 'on' : 'off'}`;
                    if (on) {
                        const [near, at5, at30] = numbers.darkening;
                        const extent = kind === 'tight-shadow' ? at5 !== null && Math.abs(at5) <= 0.01 : at30 > 0.01;
                        checked(`shadow rise ${label}`, numbers.rise !== null && numbers.rise <= riseLimit &&
                            near > 0.03 && extent, numbers);
                    } else {
                        log(`windowCornersLook: shadow rise ${label} ${JSON.stringify(numbers)}`);
                    }
                }
            }
            await closeFixture(kind);
        }
        activate(subject);
    }

    // A shadowless window whose edge falls inside a physical px must not keep that px as a square outline.
    // Picture-in-Picture gets a shadow of ours, which has to run smoothly around the curve (spec 145 Rev 8).
    async function shadowlessEdges(id, title, shadowed) {
        const {appWindowRadius} = await import(`file://${ext.path}/lib/appWindowShape.js`);
        const radius = appWindowRadius(settings);
        await toggle(true, [subject]);
        // Clear of the fixture's scans at every scale: its corners must land on the bare backdrop.
        const aside = {...floating, x: floating.x + 200};
        geometry(subject, aside);
        await until('look fixture aside', () => subject.get_frame_rect().x === aside.x && wmSettled(actorFor(subject)));
        const [cursorX, cursorY] = global.get_pointer();
        log(`windowCornersLook: ${id} pointer was at ${cursorX},${cursorY}`);
        movePointer(monitor.x + monitor.width * 0.9, monitor.y + monitor.height * 0.15);
        // A widget under the fixture would pass for the backdrop on a small desktop.
        const widgets = features.get('desktop')._layer;
        widgets.opacity = 0;
        const window = await openFixture(id, shadowed ? 'pip' : 'square');
        activate(window);
        const base = {x: area.x + Math.round(area.width * 0.1), y: area.y + area.height - 300};
        const results = [];
        for (const grow of [0, 1]) {
            for (const shift of [0, 1, 2]) {
                const frame = {x: base.x + shift, y: base.y + shift, width: 360 + grow, height: 240 + grow};
                geometry(window, frame);
                await until('shadowless fixture in position', () => {
                    const actual = window.get_frame_rect();
                    return Object.keys(frame).every(key => actual[key] === frame[key]) && wmSettled(actorFor(window));
                });
                await until('shadowless fixture rounded', () => {
                    const entry = cornerFeature()._windows.get(window);
                    return !entry.requested && !cornerFeature()._activeCheck && enabled(entry.actor);
                });
                await wait(100);
                await recordFrames(view => {
                    if (view.layout.x !== monitor.x || view.layout.y !== monitor.y)
                        return;
                    const read = viewPixels(view, readPixels);
                    const middle = [frame.x + frame.width / 2, frame.y + frame.height / 2];
                    const [backdrop, ...near] = read([[frame.x - 60, frame.y + 100],
                        [middle[0], frame.y - 3], [middle[0], frame.y + frame.height + 3],
                        [frame.x - 3, middle[1]], [frame.x + frame.width + 3, middle[1]]]);
                    results.push({grow, shift, backdrop: backdrop[1],
                        sides: near.map(pixel => 1 - pixel[1] / backdrop[1]), corners: CORNERS.map((_, index) =>
                            outsideArc(view, read, frame, index, radius, backdrop))});
                });
            }
        }
        checked(shadowed ? 'Picture in picture shadow' : 'shadowless edges leave no outline', results.length >= 6 &&
            results.every(({backdrop, corners, sides}) => backdrop >= 180 &&
                corners.every(corner => corner && corner.rise <= 0.03 && corner.darkest <= (shadowed ? 0.5 : 0.03)) &&
                sides.every(dark => shadowed ? dark > 0.05 && dark < 0.5 : Math.abs(dark) <= 0.01)), results);
        const actor = actorFor(window), attached = !!actor.get_effect('andromeda-soft-shadow');
        if (shadowed) {
            // The lamp redirects the window: both our effects have to be inside it, or the shadow stays behind.
            settings.set_string('minimize-effect', 'magic-lamp');
            await until('lamp minimize handler', () => taskbar._lampSelected);
            await until('PiP taskbar icon geometry', () => window.get_icon_geometry()[0]);
            const orders = [];
            await recordFrames(() => {
                if (taskbar._minimizeTransitions.get(actor)?.lamp)
                    orders.push(actor.get_effects().map(effect => effect.get_name()).slice(-2).join());
            }, async () => {
                window.minimize();
                await until('PiP minimized', () => window.minimized && !actor.mapped && wmSettled(actor));
            });
            window.unminimize();
            activate(window);
            await until('PiP restored', () => actor.mapped && wmSettled(actor) && !taskbar._minimizeTransitions.get(actor));
            checked('Picture in picture shadow follows the lamp', orders.length > 1 &&
                orders.slice(1).every(order => order === `andromeda-soft-shadow,${NAME}`),
            {frames: orders.length, orders: [...new Set(orders)]});
        }
        await toggle(false);
        if (shadowed)
            checked('Picture in picture shadow removed', attached && !actor.get_effect('andromeda-soft-shadow'), {attached});
        const square = [];
        await recordFrames(view => {
            if (view.layout.x === monitor.x && view.layout.y === monitor.y) {
                const read = viewPixels(view, readPixels), frame = window.get_frame_rect();
                const [backdrop] = read([[frame.x - 60, frame.y + 100]]);
                square.splice(0, 4, ...CORNERS.map((_, index) => outsideArc(view, read, frame, index, radius, backdrop)));
            }
        });
        checked(`the outline check sees square corners ${id}`, square.length === 4 &&
            square.every(corner => corner?.darkest > 0.5), square);
        await toggle(true, [subject]);
        await closeFixture(id, title);
        widgets.opacity = 255;
        geometry(subject, floating);
        activate(subject);
        await until('look fixture back', () => subject.get_frame_rect().x === floating.x && wmSettled(actorFor(subject)));
    }

    async function coveredRule(window) {
        const below = actorFor(window);
        for (const kind of ['translucent', 'square']) {
            const opaque = kind === 'square';
            const cover = await openFixture('cover', kind), actor = actorFor(cover);
            await until('lower fixture effect before maximize', () => enabled(below));
            const numbers = {motionFrames: 0, disabledDuringMotion: 0};
            await recordFrames(() => {
                if (wm._resizing.has(actor)) {
                    numbers.motionFrames++;
                    numbers.disabledDuringMotion += Number(!enabled(below));
                }
            }, async () => {
                cover.maximize();
                await paintFrame();
                await until('cover maximized', () => cover.is_maximized() && wmSettled(actor));
            });
            numbers.opacityCheck = await poll(() => {
                const entry = cornerFeature()._windows.get(cover);
                return entry && !entry.requested && !cornerFeature()._activeCheck;
            }, 3000, 20);
            // The opacity result queues the coverage update for the next frame.
            await paintFrame();
            numbers.enabled = enabled(below);
            numbers.opaque = cornerFeature()._windows.get(cover).opaque;
            numbers.alpha = (await captureCorners(cover, stats)).inside;
            checked(`covered ${kind}`, numbers.opacityCheck && numbers.motionFrames > 0 && !numbers.disabledDuringMotion &&
                numbers.enabled === !opaque && numbers.opaque === opaque &&
                numbers.alpha.every(value => opaque ? value === 255 : Math.abs(value - 153) <= 1), numbers);
            if (opaque) {
                const capture = captureCorners(window, stats, withCoveredCorners);
                const restored = !enabled(below);
                const [rounded, plain] = await Promise.all([capture, captureCorners(window, stats)]);
                checked('covered window capture', restored && rounded.tip.every(value => value === 0) &&
                    plain.tip.every(value => value === 255) && [rounded, plain].every(result =>
                        result.inside.every(value => value === 255)), {restored, rounded, plain});
            }
            await closeFixture('cover');
            activate(window);
            await toggle(true, [window]);
        }
    }

    async function candidates() {
        command('popover show');
        const popup = () => global.get_window_actors().find(actor => actor.mapped &&
            actor.meta_window.get_transient_for() === subject);
        await until('menu popover', () => !!popup());
        const menu = popup().meta_window;
        checkExcluded('menu popover', menu, menu.get_window_type() === Meta.WindowType.DROPDOWN_MENU, true);
        command('popover hide');
        await until('menu popover closed', () => !popup());
        const pip = await openFixture('pip', 'pip');
        const own16 = await openFixture('own16', '16');
        const own8 = await openFixture('own8', '8');
        const rounded8 = await poll(() => enabled(actorFor(own8)), 3000, 20);
        const roundedPip = await poll(() => enabled(actorFor(pip)), 3000, 20);
        const on8 = await captureCorners(own8, stats), on16 = await captureCorners(own16, stats);
        const onPip = await captureCorners(pip, stats);
        checkExcluded('16 px client radius', own16, on16.tip.every(value => value === 0) &&
            on16.inside.every(value => value === 255), true);
        await toggle(false);
        const off8 = await captureCorners(own8, stats), off16 = await captureCorners(own16, stats);
        const offPip = await captureCorners(pip, stats);
        checked('candidates Picture in picture rounded', pip.title === 'Picture in picture' && roundedPip &&
            offPip.slope.every(value => value >= 230) && onPip.slope.every(value => value <= 8) &&
            onPip.inside.every(value => value === 255), {effect: roundedPip, off: offPip, on: onPip});
        checked('candidates 8 px client radius', rounded8 && off8.slope.every(value => value >= 230) &&
            on8.slope.every(value => value <= 8) && on8.inside.every(value => value === 255),
        {effect: rounded8, off: off8, on: on8});
        checked('candidates 16 px unchanged', matches(off16.tip, on16.tip, 0) &&
            matches(off16.slope, on16.slope, 0), {off: off16, on: on16});
        await closeFixture('own8');
        await closeFixture('own16');
        await closeFixture('pip', 'Picture in picture');
        activate(subject);
    }

    async function openQuickSwitch(window) {
        alt(Clutter.KeyState.PRESSED);
        try {
            await until('Alt depressed', () => !!(global.get_pointer()[2] & Clutter.ModifierType.MOD1_MASK));
            quickSwitch._handler(global.display, global.display.focus_window, null, {
                is_reversed: () => false, get_mask: () => Clutter.ModifierType.MOD1_MASK,
            });
            const shown = await poll(() => quickSwitch._panel?.mapped && !quickSwitch._timeline &&
                quickSwitch._cards.some(card => card.window === window && hasMappedClone(card.preview, actorFor(window))),
            3000);
            await paintFrame();
            return shown;
        } finally {
            quickSwitch.close(false);
            alt(Clutter.KeyState.RELEASED);
        }
    }

    async function offSwitch(window) {
        const actor = actorFor(window);
        const start = shellLogOffset();
        await toggle(false);
        const off = effectCount();
        settings.set_string('minimize-effect', 'magic-lamp');
        window.minimize();
        const lamp = await poll(() => !!taskbar._minimizeTransitions.get(actor)?.lamp, 3000);
        await until('lamp to minimize with corners off', () => window.minimized && !actor.mapped && wmSettled(actor));
        window.unminimize();
        activate(window);
        await until('fixture to restore with corners off', () => !window.minimized && actor.mapped && wmSettled(actor));
        await overview(true);
        const opened = !!previewOf(window);
        await overview(false);
        const quick = await openQuickSwitch(window);
        const warnings = diagnostics(start);
        checked('off switch and other surfaces', off === 0 && !features.has('window-corners') &&
            lamp && opened && quick && warnings.length === 0, {off, feature: features.has('window-corners'), lamp,
            overview: opened, quickSwitch: quick, warnings});

        const cycles = [], toggleStart = shellLogOffset();
        for (let i = 0; i < 20; i++) {
            await toggle(true, [window]);
            const on = effectCount();
            await toggle(false);
            cycles.push([on, effectCount(), features.has('window-corners')]);
        }
        const errors = diagnostics(toggleStart);
        checked('off switch cycling', cycles.every(([on, off, feature]) =>
            on > 0 && on <= cycles[0][0] && off === 0 && !feature) && !errors.length, {cycles, errors});
    }

    async function cloneSurfaces(window) {
        const app = Shell.WindowTracker.get_default().get_window_app(window);
        const before = stats.paints;
        let button;
        await until('taskbar fixture button', () => {
            const bar = taskbar._bars.find(bar => bar.monitorIndex === monitor.index);
            button = bar && [...bar._allButtons()].find(item => item.app === app && item.mapped);
            return !!button;
        });
        const previews = taskbar._previews;
        const windows = () => [window];
        try {
            previews.showFor(button, windows(), windows);
            await until('taskbar preview shown', () => previews.opacity === 255 && hasMappedClone(previews, actorFor(window)));
            await paintFrame();
            checked('foreign taskbar preview', stats.foreign === 0,
                {paints: stats.paints - before, foreign: stats.foreign});
        } finally {
            previews.dismiss();
        }
        const switched = await openQuickSwitch(window);
        checked('foreign Quick Switch', switched && stats.foreign === 0, {shown: switched, foreign: stats.foreign});

        await overview(true);
        let pressed = false;
        try {
            await until('overview fixture preview', () => previewOf(window)?.has_allocation());
            const preview = previewOf(window);
            const box = preview.window_container.get_transformed_extents();
            const x = box.origin.x + box.get_width() * 0.37, y = box.origin.y + box.get_height() * 0.68;
            movePointer(x, y);
            await paintFrame();
            mouse(Clutter.ButtonState.PRESSED);
            pressed = true;
            await wait(40);
            const lift = x + St.Settings.get().drag_threshold * St.ThemeContext.get_for_stage(global.stage).scale_factor + 8;
            movePointer(lift, y);
            await paintFrame();
            movePointer(lift + 1, y);
            const dragged = await poll(() => preview.inDrag && !!preview._draggable._dragActor, 3000);
            await paintFrame();
            checked('foreign overview window drag', dragged && stats.foreign === 0,
                {dragged, foreign: stats.foreign, paints: stats.paints - before});
        } finally {
            if (pressed) {
                mouse(Clutter.ButtonState.RELEASED);
                await poll(() => !Main.overview._inWindowDrag, 3000);
            }
            await overview(false);
        }
    }

    async function acrossMonitors(window) {
        const ordered = [...layout.monitors].sort((a, b) => a.x - b.x);
        if (ordered.length < 2) {
            log('windowCornersLook: skipped: one monitor');
            return;
        }
        // runprobe lays out the outputs side by side with aligned tops.
        const [left, right] = ordered;
        const first = layout.getWorkAreaForMonitor(left.index), second = layout.getWorkAreaForMonitor(right.index);
        const top = Math.max(first.y, second.y), bottom = Math.min(first.y + first.height, second.y + second.height);
        const half = Math.round(Math.min(first.width, second.width) * 0.28);
        const box = {x: right.x - half, y: top + Math.round((bottom - top) * 0.2),
            width: half * 2, height: Math.round((bottom - top) * 0.55)};
        geometry(window, box);
        await until('fixture crosses the monitor seam', () => {
            const frame = window.get_frame_rect();
            return Object.keys(box).every(key => Math.abs(frame[key] - box[key]) <= 2);
        });
        // runprobe gives the second output scale 1, so mixed scales only exist when the primary isn't at 1.
        const scales = [left, right].map(output => output.geometry_scale);
        if (Number(GLib.getenv('PROBE_SCALE') ?? 1) !== 1)
            checked('across monitors mixed scales', scales[0] !== scales[1], {scales});
        for (const on of [false, true]) {
            await toggle(on, [window]);
            await steadyCorners(`across monitors ${on ? 'on' : 'off'}`, window, on, [left, right]);
        }
    }

    const originalForeign = stats.foreign;
    try {
        await overview(false);
        for (const name of ['window-tiling', 'desks', 'taskbar', 'quick-switch'])
            await featureReady(ext, name);
        tiling = features.get('window-tiling');
        desks = features.get('desks');
        taskbar = features.get('taskbar');
        quickSwitch = features.get('quick-switch');
        if (originalDesk.index() + 1 === manager.n_workspaces)
            extraDesk = manager.append_new_workspace(false, time());
        wallpaper.set_string('primary-color', '#e0e0e0');
        wallpaper.set_string('color-shading-type', 'solid');
        wallpaper.set_string('picture-options', 'none');
        desktop.set_boolean('enable-animations', true);
        motion.set_string('reduced-motion', 'no-preference');
        settings.set_boolean('taskbar-always-show', true);
        await motionPreferenceSettled(ext);
        const {taskbarEdge} = await import(`file://${ext.path}/lib/taskbarGeometry.js`);
        await until('taskbar space reserved', () => {
            // Shell queues its work area update after the bar moves; wait for that too.
            if (taskbar._rebuildLater || taskbar._rebuilding || taskbar._pending || layout._updateRegionIdle)
                return false;
            const work = layout.getWorkAreaForMonitor(monitor.index), edge = taskbarEdge(settings);
            return taskbar._bars.some(bar => {
                if (bar.monitorIndex !== monitor.index || bar._edgeName !== edge || !bar._alwaysShow || bar._hidden ||
                    !bar.has_allocation())
                    return false;
                // The allocation is the resting place, without a slide-in translation (bars are uiGroup chrome).
                const {x1, y1, x2, y2} = bar.allocation;
                return x1 >= work.x + work.width || x2 <= work.x || y1 >= work.y + work.height || y2 <= work.y;
            });
        });
        area = layout.getWorkAreaForMonitor(monitor.index);
        floating = {x: area.x + Math.round(area.width * 0.25), y: area.y + Math.round(area.height * 0.23),
            width: Math.round(area.width * 0.48), height: Math.round(area.height * 0.49)};
        readPixels = await readback(ext, dir);
        launch('look');
        await until('look fixture', () => byTitle(windowTitle('look'))?.mapped);
        subject = byTitle(windowTitle('look')).meta_window;
        geometry(subject, floating);
        activate(subject);
        movePointer(monitor.x + monitor.width * 0.8, monitor.y + monitor.height * 0.2);
        await until('look fixture settled', () => wmSettled(actorFor(subject)) &&
            Math.abs(subject.get_frame_rect().width - floating.width) <= 2);
        await wait(400);

        for (const on of [false, true]) {
            await toggle(on, [subject]);
            await steadyCorners(`desktop ${on ? 'on' : 'off'}`, subject, on);
            const capture = await captureCorners(subject, stats);
            checked(`paint_to_content ${on ? 'on' : 'off'}`, capture.before.copy === capture.after.copy &&
                capture.tip.every(value => value === (on ? 0 : 255)) &&
                capture.inside.every(value => value === 255), capture);
            await transitions(subject, on);
        }
        await coveredRule(subject);
        await candidates();
        await offSwitch(subject);
        await toggle(true, [subject]);
        await cloneSurfaces(subject);
        await shadowProfiles();
        await shadowlessEdges('bare', windowTitle('bare'), false);
        await shadowlessEdges('pip', 'Picture in picture', true);
        await acrossMonitors(subject);
    } finally {
        try {
            movePointer(pointerX, pointerY);
            if (manager.get_active_workspace() !== originalDesk) {
                originalDesk.activate(time());
                await poll(switchesSettled, 3000);
            }
            if (extraDesk && manager.get_workspace_by_index(extraDesk.index()) === extraDesk)
                manager.remove_workspace(extraDesk, time());
        } finally {
            try {
                await cleanup();
            } finally {
                for (const [object, key, value] of saved) {
                    if (value)
                        object.set_value(key, value);
                    else
                        object.reset(key);
                }
            }
        }
    }
    checked('foreign total', stats.foreign === 0, {before: originalForeign, after: stats.foreign});
}
