import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GdkPixbuf from 'gi://GdkPixbuf';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';
import {adjustAnimationTime} from 'resource:///org/gnome/shell/misc/animationUtils.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {tapKey} from '../interactionPerf.js';
import {
    expectedTopBarHeights,
    featureReady,
    magicPointerDesktop,
    magicPointerElapsed,
    magicPointerOpen,
    magicPointerProbeStamp,
    magicPointerUntil,
    magicPointerUsesSystemCursor,
    mode,
    motionTime,
    out,
    paintFrame,
    poll,
    prepareTimedWindow,
    probeScale,
    samplePercentile,
    shellErrorsMatching,
    shellLogOffset,
    shot,
    softwareRenderer,
    wait,
} from '../common.js';

function magicPointerCircleFits(width, height, {compact, scale, highlight}) {
    const glyph = magicPointerStatusIconSize() ?? 16 * scale;
    // expectedTopBarHeights() already rounds the highlight to whole logical px.
    const pill = compact ? 28 * scale : Math.round(highlight * 4 / 3 / scale) * scale;
    const expectedWidth = Math.max(pill, highlight, Math.round(glyph + 8 * scale));
    return Math.abs(height - highlight) <= 0.1 && Math.abs(width - expectedWidth) <= 0.1;
}

function magicPointerStatusIconSize() {
    const walk = actor => [actor, ...actor.get_children().flatMap(walk)];
    const icon = walk(Main.panel.statusArea.quickSettings).find(actor => actor instanceof St.Icon &&
        actor.mapped && actor.has_style_class_name('system-status-icon'));
    return icon?.get_theme_node().get_length('icon-size');
}

async function magicPointerWindowHighlight(overlay, check) {
    overlay._cancelHoverDelay();
    const fallbackRect = {...overlay._monitor};
    overlay._hoverItem = {frame: fallbackRect};
    overlay._elementRect = overlay._visionRect = null;
    overlay._point = {x: fallbackRect.x + 60, y: fallbackRect.y + 80};
    const show = overlay._showHover;
    const descriptor = Object.getOwnPropertyDescriptor(overlay, '_showHover');
    let shownAt = null;
    overlay._showHover = function (rect, ...args) {
        if (rect === fallbackRect && shownAt === null)
            shownAt = GLib.get_monotonic_time();
        return show.call(this, rect, ...args);
    };
    try {
        const started = GLib.get_monotonic_time();
        overlay._updateHover();
        // The previous AOI fades out on the overlay clock while the window waits.
        const waiting = !overlay._hoverRect && overlay._hoverAlphaTo === 0 &&
            overlay._hoverDelayRect === fallbackRect && !!overlay._hoverDelay;
        // Measure the timer's callback. A busy frame can delay an
        // observation scheduled before the deadline until after the highlight.
        const visible = await poll(() => shownAt !== null && overlay._hover.visible &&
            overlay._hoverRect?.width === fallbackRect.width && overlay._hoverRect?.height === fallbackRect.height,
        6000, 30);
        const delayMs = shownAt === null ? null : (shownAt - started) / 1000;
        check('magic-pointer: window highlight waits 300ms', waiting);
        check('magic-pointer: delayed window highlight appears', visible && delayMs >= 300, {delayMs});
    } finally {
        if (descriptor)
            Object.defineProperty(overlay, '_showHover', descriptor);
        else
            delete overlay._showHover;
    }
}

async function magicPointerResponsive(check, name, exercise) {
    // Keep diagnostic output and opening fixture collection outside the gap sampler.
    softwareRenderer();
    await prepareTimedWindow();
    const reports = [];
    const started = magicPointerProbeStamp();
    let lastTick = started;
    let lastPaint = started;
    let ticks = 0;
    let frames = 0;
    let loopGap = 0;
    let paintGap = 0;
    let wallLoopGap = 0, wallPaintGap = 0;
    const sampleLoop = stamp => {
        loopGap = Math.max(loopGap, magicPointerElapsed(lastTick, stamp));
        wallLoopGap = Math.max(wallLoopGap, stamp.wall - lastTick.wall);
    };
    const samplePaint = stamp => {
        paintGap = Math.max(paintGap, magicPointerElapsed(lastPaint, stamp));
        wallPaintGap = Math.max(wallPaintGap, stamp.wall - lastPaint.wall);
    };
    const tickId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 10, () => {
        const stamp = magicPointerProbeStamp();
        sampleLoop(stamp);
        lastTick = stamp;
        ticks++;
        // Keep painting through the idle tail, so a quiet stage cannot hide a stall.
        global.stage.queue_redraw();
        return GLib.SOURCE_CONTINUE;
    });
    const paintId = global.stage.connect('after-paint', () => {
        const stamp = magicPointerProbeStamp();
        frames++;
        if (frames > 2)
            samplePaint(stamp);
        lastPaint = stamp;
    });
    try {
        await exercise((...args) => reports.push(args));
    } finally {
        // Include a pending gap even if the exercise resumes before the overdue tick.
        const stamp = magicPointerProbeStamp();
        sampleLoop(stamp);
        if (frames >= 2)
            samplePaint(stamp);
        GLib.source_remove(tickId);
        global.stage.disconnect(paintId);
    }
    const measured = {ms: (GLib.get_monotonic_time() - started.wall) / 1000,
        ticks, frames, loopGapMs: loopGap / 1000, paintGapMs: paintGap / 1000,
        wallLoopGapMs: wallLoopGap / 1000, wallPaintGapMs: wallPaintGap / 1000};
    for (const args of reports)
        check(...args);
    check(`magic-pointer: ${name} main-loop gaps <= 250ms`, ticks > 0 && loopGap <= 250000, measured);
    check(`magic-pointer: ${name} after-paint gaps <= 250ms after two frames`,
        frames >= 3 && paintGap <= 250000, measured);
}

// Rev C: real GPU pixels, fractional-size geometry, frame cost and all exit paths.
async function magicPointerEnergy(ext, check) {
    check('mp-energy: isolated settings', GLib.getenv('GSETTINGS_BACKEND') === 'keyfile');
    await magicPointerDesktop(ext, check, 'mp-energy');
    const restoreScale = await probeScale(check);
    // Let the scale change's dynamic color apply and greeter export finish before measuring.
    await ext.stateObj._features.get('dynamic-color')?.whenIdle();
    await paintFrame();
    const settings = ext.stateObj._settings;
    const desktop = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const saved = new Map(['magic-pointer-enabled', 'magic-pointer-setup-done', 'magic-pointer-assistant',
        'magic-pointer-vision-device', 'magic-pointer-wiggle'].map(key => [key, settings.get_value(key)]));
    const animations = desktop.get_value('enable-animations');
    const {ASSISTANTS} = await import(`file://${ext.path}/lib/assistants.js`);
    const {ENERGY_EXIT_MS} = await import(`file://${ext.path}/lib/energyState.js`);
    const {stable, destroyFromStockParent} = await import(`file://${ext.path}/lib/a11y.js`);
    const seat = global.stage.context.get_backend().get_default_seat();
    const pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const keyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
    const startLog = shellLogOffset();
    const walk = actor => [actor, ...actor.get_children().flatMap(walk)];
    const capture = async rect => {
        const output = Gio.MemoryOutputStream.new_resizable();
        try {
            await new Shell.Screenshot().screenshot_area(Math.floor(rect.x), Math.floor(rect.y),
                Math.ceil(rect.width), Math.ceil(rect.height), output);
            output.close(null);
            const input = Gio.MemoryInputStream.new_from_bytes(output.steal_as_bytes());
            try {
                return GdkPixbuf.Pixbuf.new_from_stream(input, null);
            } finally {
                input.close(null);
            }
        } finally {
            if (!output.is_closed())
                output.close(null);
        }
    };
    const saveSelectionShots = mode === 'shots' || mode === 'magic-pointer-energy';
    const hueCounts = (pixbuf, region, minBrightness = 90) => {
        const bytes = pixbuf.get_pixels();
        const counts = {bright: 0, white: 0, orange: 0, blue: 0, green: 0, yellow: 0, red: 0};
        for (let y = 0; y < pixbuf.height; y++) {
            for (let x = 0; x < pixbuf.width; x++) {
                if (!region(x / pixbuf.width, y / pixbuf.height))
                    continue;
                const i = y * pixbuf.rowstride + x * pixbuf.n_channels;
                const r = bytes[i], g = bytes[i + 1], b = bytes[i + 2];
                if (Math.max(r, g, b) < minBrightness)
                    continue;
                counts.bright++;
                if (Math.max(r, g, b) - Math.min(r, g, b) < 24)
                    counts.white++;
                if (r > g * 1.12 && g > b * 1.1)
                    counts.orange++;
                if (b > r * 1.2 && b > g * 1.1)
                    counts.blue++;
                if (g > r * 1.15 && g > b * 1.1)
                    counts.green++;
                if (r > b * 1.3 && g > b * 1.3 && r > g * 0.85 && r < g * 1.65)
                    counts.yellow++;
                if (r > g * 1.4 && r > b * 1.4)
                    counts.red++;
            }
        }
        return counts;
    };
    const providerPixels = (name, provider, pixbuf, region = () => true) => {
        const counts = hueCounts(pixbuf, region);
        const hue = provider.id === 'local' ? 'green' : 'blue';
        const passed = counts.bright > 10 && (provider.id === 'chatgpt'
            ? counts.white / counts.bright > 0.95 : provider.id === 'claude'
                ? counts.orange / counts.bright > 0.5 && (counts.orange + counts.white) / counts.bright > 0.9
                : counts[hue] / counts.bright > 0.5 && (counts[hue] + counts.white) / counts.bright > 0.9);
        check(`mp-energy ${provider.id}: ${name} provider pixels`, passed, counts);
    };
    const frameCost = async () => {
        const frames = [];
        let begin = 0;
        const before = global.stage.connect('before-update', () => begin = GLib.get_monotonic_time());
        const after = global.stage.connect('after-paint', () => {
            if (begin) {
                frames.push((GLib.get_monotonic_time() - begin) / 1000);
                begin = 0;
            }
        });
        const tick = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 16, () => {
            global.stage.queue_redraw();
            return GLib.SOURCE_CONTINUE;
        });
        try {
            await wait(1200);
        } finally {
            GLib.source_remove(tick);
            global.stage.disconnect(before);
            global.stage.disconnect(after);
        }
        const median = samplePercentile(frames, 0.5);
        return {count: frames.length, median, p95: samplePercentile(frames, 0.95),
            medianDeviation: samplePercentile(frames.map(frame => Math.abs(frame - median)), 0.5)};
    };
    let feature, backdrop;
    try {
        desktop.set_boolean('enable-animations', true);
        await magicPointerUntil(check, 'mp-energy: animations on', () => St.Settings.get().enable_animations);
        settings.set_boolean('magic-pointer-setup-done', true);
        settings.set_boolean('magic-pointer-wiggle', false);
        settings.set_string('magic-pointer-vision-device', 'off');
        settings.set_boolean('magic-pointer-enabled', true);
        await featureReady(ext, 'magic-pointer');
        feature = ext.stateObj._features.get('magic-pointer');
        const overlay = feature._overlay;
        const [mx, my] = global.get_pointer();
        const monitor = Main.layoutManager.monitors.find(m => mx >= m.x && my >= m.y &&
            mx < m.x + m.width && my < m.y + m.height);
        const saveSelectionShot = async (provider, suffix = '') => {
            const name = `energy-${provider}-selected${suffix}.png`;
            const image = await capture(monitor);
            check(`mp-energy: saves ${name}`, image.savev(`${out}/${name}`, 'png', [], []));
        };
        backdrop = stable(new St.Widget({x: monitor.x, y: monitor.y, width: monitor.width,
            height: monitor.height, reactive: true, style: 'background-color: #101010;'}));
        backdrop.set_cursor_type(Clutter.CursorType.DEFAULT);
        let exitMotions = 0;
        let exitPassed = false;
        let exitPoint = null;
        backdrop.connect('motion-event', (_actor, event) => {
            if (overlay._exitRoot?.get_cursor_type() === Clutter.CursorType.INHERIT) {
                exitMotions++;
                const [x, y] = event.get_coords();
                if (exitPoint && Math.abs(x - exitPoint.x) <= 1 && Math.abs(y - exitPoint.y) <= 1 &&
                    backdrop.get_cursor_type() === Clutter.CursorType.DEFAULT)
                    exitPassed = true;
            }
            return Clutter.EVENT_PROPAGATE;
        });
        Main.layoutManager.uiGroup.add_child(backdrop);
        const measured = [
            ['#1A73E8', '#4C8DF6', '#7CB4FF', '#3367D6'],
            ['#FFFFFF', '#E6E6E6', '#F7F7F7', '#CFCFCF'],
            ['#D97757', '#E8966F', '#C8613F', '#F0A67F'],
            ['#2EBD85', '#58D6A1', '#8AE8BF', '#1F9D6B'],
        ];
        for (const [index, provider] of ASSISTANTS.entries()) {
            check(`mp-energy ${provider.id}: measured palette`, JSON.stringify(provider.palette) === JSON.stringify(measured[index]));
            settings.set_string('magic-pointer-assistant', provider.id);
            check(`mp-energy ${provider.id}: inactive key updates palette without starting animation`,
                !feature._active && feature._buttonEnergy.provider.id === provider.id &&
                feature._buttonEnergy.intensity === 0 && !overlay._energyTimeline);
            const rect = {x: monitor.x + Math.round(monitor.width * 0.28), y: monitor.y + Math.round(monitor.height * 0.35),
                width: Math.round(monitor.width * 0.44), height: Math.round(monitor.height * 0.30)};
            let entryIntensities, entryBorders, edgeAge, ambientBorders, bg;
            const edgeStates = () => overlay._edges.map(actor => actor.get_effect('andromeda-energy').state);
            await magicPointerResponsive(check, `${provider.id} energy and hover`, async report => {
                await magicPointerOpen(feature, report, `mp-energy ${provider.id}`);
                overlay._stopHelper();
                overlay._windows = [];
                // Point at the empty desktop so the work-area border shows (and paints) whatever the
                // real pointer was over when the overlay opened.
                const desk = overlay._desktopRect;
                overlay._hoverAt(desk.x + desk.width / 2, desk.y + desk.height / 2);
                entryIntensities = [...overlay._energy].map(effect => effect.intensity);
                entryBorders = edgeStates().map(state => state.level);
                bg = overlay._background.content;
                await wait(900);
                const states = edgeStates();
                edgeAge = Math.min(...states.map(state => overlay._energyElapsed() - state.start - state.delay));
                ambientBorders = states.map(state => state.level);
                overlay._showHover(rect, false);
                await wait(60);
            });
            // Readback, PNG decoding and saved screenshots are probe work, outside the timing window.
            // Intensity stays 1; the rim waits for its entry delay, then ramps up.
            check(`mp-energy ${provider.id}: AOI entry waits, then ramps up`,
                entryIntensities.every(intensity => intensity === 1) && entryBorders.every(alpha => alpha < 1) &&
                (edgeAge < motionTime(520) || ambientBorders.every(alpha => alpha === 1)),
            {entryBorders, ambientBorders, edgeAge: Math.round(edgeAge)});
            const scale = overlay._scale;
            const circle = feature._circle;
            const [cw, ch] = circle.get_transformed_size();
            const glyph = feature._icon.get_theme_node().get_foreground_color();
            const expected = expectedTopBarHeights();
            const {radius} = feature._buttonEnergy.geometry;
            const iconSize = magicPointerStatusIconSize();
            check(`mp-energy ${provider.id}: centered circle follows the highlight height and has a dark status-size glyph`,
                magicPointerCircleFits(cw, ch, expected) && Math.abs(2 * radius * expected.scale - ch) <= 0.1 &&
                !circle.y_expand && circle.x_align === Clutter.ActorAlign.CENTER &&
                circle.y_align === Clutter.ActorAlign.CENTER && Math.abs(feature._icon.get_theme_node().get_length('icon-size') - iconSize) <= 0.1 &&
                glyph.red === 31 && glyph.green === 31 && glyph.blue === 31,
            {cw, ch, expected, radius, iconSize: feature._icon.icon_size});
            // Rev G: the desktop AOI sits between the status bar and the taskbar, 6px in, radius 12.
            const area = overlay._desktopRect;
            const depth = Math.min(64 * scale, area.width / 2, area.height / 2);
            const near = (a, b) => Math.abs(a - b) < 0.1;
            check(`mp-energy ${provider.id}: four disjoint 64px strips stay in the work area, between the bars`,
                overlay._edges.length === 4 && (monitor.index !== Main.layoutManager.primaryIndex ||
                    area.y >= Main.layoutManager.panelBox.y + Main.panel.height - 0.1) &&
                overlay._edges.every((actor, i) => {
                    const g = actor.get_effect('andromeda-energy').geometry;
                    const ax = monitor.x + actor.x, ay = monitor.y + actor.y;
                    return g.radius === 12 && near(i < 2 ? actor.height : actor.width, depth) &&
                        ax >= area.x - 0.1 && ay >= area.y - 0.1 && ax + actor.width <= area.x + area.width + 0.1 &&
                        ay + actor.height <= area.y + area.height + 0.1 &&
                        near(ax + g.x, area.x + 6 * scale) && near(ay + g.y, area.y + 6 * scale) &&
                        near(g.width, area.width - 12 * scale) && near(g.height, area.height - 12 * scale);
                }), {area, depth, edges: overlay._edges.map(actor => [actor.x, actor.y, actor.width, actor.height])});
            check(`mp-energy ${provider.id}: shared shader validated and paints`,
                overlay._edges.every(actor => !!actor.get_effect('andromeda-energy')._pipeline));
            const entryTimeline = overlay._energyTimeline;
            check(`mp-energy ${provider.id}: one running overlay timeline`, entryTimeline.is_playing() && entryTimeline.get_duration() === 6000 &&
                [...overlay._energy].every(effect => effect.time > 0 && effect.provider.id === provider.id));
            check(`mp-energy ${provider.id}: hovered AOI shows the cut-out and hover light`,
                overlay._hover.visible && overlay._hoverLight.visible && overlay._hoverEnergy.state.kind === 'hover');
            // A drag's rectangle grows from the press point; an identical, opaque AOI is a no-op.
            const dragRect = {...rect, width: rect.width + 2 * scale};
            overlay._drag = {x: dragRect.x, y: dragRect.y, add: false, moved: true};
            overlay._showHover(dragRect, false);
            check(`mp-energy ${provider.id}: drag AOI lights at once and hides the desktop border`,
                overlay._hoverLight.visible && overlay._hoverEnergy.state.loop &&
                overlay._hoverEnergy.state.level === 1 && overlay._edges.every(actor => !actor.visible));
            await wait(60);
            const hoverBounds = {x: rect.x - 14 * scale, y: rect.y - 14 * scale,
                width: rect.width + 28 * scale, height: rect.height + 28 * scale};
            const hover = await capture(hoverBounds);
            // Exclude the hint's text wherever the pointer has positioned the pill.
            const [hintX, hintY] = overlay._hint.get_transformed_position();
            const [hintW, hintH] = overlay._hint.get_transformed_size();
            providerPixels('hover', provider, hover, (x, y) => {
                const px = hoverBounds.x + x * hoverBounds.width;
                const py = hoverBounds.y + y * hoverBounds.height;
                return px < hintX - 1 || px > hintX + hintW + 1 || py < hintY - 1 || py > hintY + hintH + 1;
            });
            const interior = hover.get_pixels();
            const centre = Math.floor(hover.height / 2) * hover.rowstride + Math.floor(hover.width / 2) * hover.n_channels;
            check(`mp-energy ${provider.id}: highlight interior stays clear`,
                [0, 1, 2].every(i => interior[centre + i] <= 16));
            // Back to the empty desktop: the AOI fades out and the work-area border enters again.
            overlay._drag = null;
            overlay._hoverItem = null;
            overlay._point = {x: area.x + area.width / 2, y: area.y + area.height / 2};
            overlay._showHover(null);
            overlay._syncDesktopEnergy();
            await magicPointerUntil(check, `mp-energy ${provider.id}: desktop border lit again`, () =>
                !overlay._hover.visible && overlay._edges.every(actor => actor.visible &&
                    actor.get_effect('andromeda-energy').state.level === 1),
            () => ({borders: edgeStates().map(state => state.level)}));
            await wait(60);
            const [edgeHintX, edgeHintY] = overlay._hint.get_transformed_position();
            const pixels = await capture(monitor);
            providerPixels('screen edge', provider, pixels, (x, y) => {
                const px = monitor.x + x * monitor.width, py = monitor.y + y * monitor.height;
                if (px >= edgeHintX - 1 && px <= edgeHintX + hintW + 1 && py >= edgeHintY - 1 && py <= edgeHintY + hintH + 1)
                    return false;
                const inside = px >= area.x && py >= area.y && px < area.x + area.width && py < area.y + area.height;
                return inside && (px - area.x < depth || area.x + area.width - px < depth ||
                    py - area.y < depth || area.y + area.height - py < depth);
            });
            // The real panel sits under the animated screen-edge light. Clone the same pill
            // over a known background to measure its coverage without sampling that light.
            const pad = 2 * scale;
            const circleTest = stable(new St.Widget({x: Math.floor(monitor.width / 2), y: Math.floor(monitor.height / 2),
                width: cw + 2 * pad, height: ch + 2 * pad, style: 'background-color: #101010;'}));
            circleTest.add_child(new Clutter.Clone({source: circle, x: pad, y: pad, width: cw, height: ch}));
            overlay._root.add_child(circleTest);
            try {
                // Wait for painted frames, not a fixed delay: under load 30 ms can pass before the test
                // widget reaches the screen, and the capture then reads the panel under it.
                await paintFrame();
                await paintFrame();
                const [tx, ty] = circleTest.get_transformed_position();
                const button = await capture({x: tx + pad, y: ty + pad, width: cw, height: ch});
                providerPixels('panel pill', provider, button);
                const b = button.get_pixels();
                const point = (x, y) => {
                    const i = Math.min(button.height - 1, Math.floor(y * button.height)) * button.rowstride +
                        Math.min(button.width - 1, Math.floor(x * button.width)) * button.n_channels;
                    return [...b.slice(i, i + 3)];
                };
                const corners = [[0.02, 0.02], [0.98, 0.02], [0.02, 0.98], [0.98, 0.98]]
                    .map(([x, y]) => point(x, y));
                check(`mp-energy ${provider.id}: pill has crisp round corners at current scale`,
                    corners.every(rgb => rgb.every(v => Math.abs(v - 16) <= 3)) &&
                    Math.max(...point(0.1, 0.5)) > 90,
                {size: [button.width, button.height], scale: global.display.get_monitor_scale(monitor.index), corners});
                const padded = await capture({x: tx, y: ty, width: cw + 2 * pad, height: ch + 2 * pad});
                const bytes = padded.get_pixels();
                let edgePixels = 0, dark = 0, outside = 0;
                const densityX = padded.width / (cw + 2 * pad);
                const densityY = padded.height / (ch + 2 * pad);
                const pixel = 1 / Math.min(densityX, densityY);
                for (let y = 0; y < padded.height; y++) {
                    for (let x = 0; x < padded.width; x++) {
                        const d = Math.hypot(Math.max(0,
                            Math.abs((x + 0.5) / densityX - pad - cw / 2) - (cw - ch) / 2),
                            (y + 0.5) / densityY - pad - ch / 2) - ch / 2;
                        if (Math.abs(d) > 2 * pixel)
                            continue;
                        edgePixels++;
                        const i = y * padded.rowstride + x * padded.n_channels;
                        const rgb = [...bytes.slice(i, i + 3)];
                        if (rgb.some(v => v < 13))
                            dark++;
                        if (d > 1.5 * pixel && rgb.some(v => Math.abs(v - 16) > 3))
                            outside++;
                    }
                }
                check(`mp-energy ${provider.id}: antialiased pill edge has no dark or outer halo`,
                    edgePixels > 10 && dark === 0 && outside === 0, {edgePixels, dark, outside});
            } finally {
                circleTest.destroy();
            }
            // Rev G: the hint's chip light paints on its fill surface, under the text.
            const hint = overlay._hintEnergy;
            check(`mp-energy ${provider.id}: hint uses the chip light over its fill`, hint.state.kind === 'chip' &&
                hint.geometry.radius === 18 && !hint.geometry.fill && hint.get_actor()?.get_parent() === overlay._hint &&
                overlay._hint.get_last_child() !== hint.get_actor());
            check(`mp-energy ${provider.id}: capture content is reused by clipped clone`, overlay._background.content === bg &&
                overlay._cutout.source === overlay._background);
            overlay._movePointer(monitor.x + 80, monitor.y + 90);
            overlay._movePointer(monitor.x + 120, monitor.y + 130);
            await wait(120);
            check(`mp-energy ${provider.id}: pointer motion keeps system cursor without a drawn cursor`,
                magicPointerUsesSystemCursor(overlay));
            if (mode === 'shots') {
                await shot(`mp-active-${provider.id}`, overlay._root, 0);
                await shot(`mp-button-${provider.id}`, circle, 2 * scale);
                await shot(`mp-hover-${provider.id}`, overlay._hoverLight, 0);
            }
            await overlay._select(rect, false, {x: rect.x + rect.width, y: rect.y + rect.height});
            const ring = overlay._selectionRings[0];
            const cutouts = overlay._selectionCutouts;
            const cutout = cutouts.get_first_child();
            const light = ring.get_first_child();
            const selected = light.get_effect('andromeda-energy');
            const outset = 80 * scale;
            check(`mp-energy ${provider.id}: selection keeps the cut-out and adds its own light`,
                cutouts.get_n_children() === 1 && cutout.source === overlay._background &&
                selected.state.kind === 'selected' && overlay._energy.has(selected) &&
                selected.geometry.radius === 12 && selected.geometry.x === outset && selected.geometry.y === outset &&
                selected.geometry.width === rect.width + 16 * scale && selected.geometry.height === rect.height + 16 * scale &&
                light.width === selected.geometry.width + 2 * outset && light.height === selected.geometry.height + 2 * outset);
            await magicPointerUntil(check, `mp-energy ${provider.id}: selection reaches full reveal`, () =>
                selected.state.motion[0] === 1 && selected.paintCount > 0 && light.has_allocation());
            await paintFrame();
            if (saveSelectionShots)
                await saveSelectionShot(provider.id);
            const selectedPixels = await capture(hoverBounds);
            // Sample the middle of the left edge, away from the prompt and rounded corners.
            providerPixels('selected', provider, selectedPixels, (x, y) =>
                x * hoverBounds.width < 32 * scale && y > 0.25 && y < 0.75);
            // Live changes also reach confirmed selections.
            const next = ASSISTANTS[(index + 1) % ASSISTANTS.length];
            settings.set_string('magic-pointer-assistant', next.id);
            check(`mp-energy ${provider.id}: live active palette change`,
                [...overlay._energy].every(effect => effect.provider.id === next.id));
            settings.set_string('magic-pointer-assistant', provider.id);
            if (mode === 'shots') {
                await shot(`mp-prompt-${provider.id}`, overlay._root, 0);
                await shot(`mp-chips-${provider.id}`, overlay._prompt, 0);
                overlay._startAdding();
                await wait(160);
                await shot(`mp-fan-${provider.id}`, overlay._root, 0);
            }
            await paintFrame();
            // Aim inside the fading prompt to catch reactive descendants too.
            const [entryX, entryY] = overlay._entry.get_transformed_position();
            const exitX = overlay._prompt.visible ? entryX + overlay._entry.width / 2 : monitor.x + 80;
            const exitY = overlay._prompt.visible ? entryY + overlay._entry.height / 2 : monitor.y + 90;
            const {_background: background, _energy: activeEnergy, _energyTimeline: timeline} = overlay;
            exitMotions = 0;
            exitPassed = false;
            exitPoint = {x: exitX, y: exitY};
            feature.toggle();
            // The lights' own exit fade runs on the same timeline, which stops after it.
            const exiting =
                timeline.is_playing() && overlay._energyTimeline === timeline && !overlay._root && !overlay._tracker &&
                !!overlay._exitRoot && !overlay._exitRoot.get_transition('opacity') &&
                [...overlay._exitEffects].every(effect => effect.state.exitStart !== null) &&
                overlay._exitRoot.get_cursor_type() === Clutter.CursorType.INHERIT &&
                walk(overlay._exitRoot).every(actor => !actor.reactive &&
                    (!(actor instanceof St.Widget) || !actor.can_focus));
            check(`mp-energy ${provider.id}: selection exit keeps the light and hides the frozen capture`,
                exiting && ring.get_parent() === overlay._exitRoot && ring.visible && light.visible &&
                overlay._exitEffects.has(selected) && !cutouts.visible && !background.visible);
            pointer.notify_absolute_motion(GLib.get_monotonic_time(), exitX, exitY);
            const dimmed = await poll(() => overlay._exitRoot && selected.state.level > 0 && selected.state.level < 1,
                ENERGY_EXIT_MS);
            await poll(() => exitPassed || !overlay._exitRoot, 1000);
            pointer.notify_absolute_motion(GLib.get_monotonic_time(), exitX + 1, exitY);
            await poll(() => exitPassed || !overlay._exitRoot, 1000);
            check(`mp-energy ${provider.id}: close starts the lights' exit on the same timeline`, exiting);
            check(`mp-energy ${provider.id}: selection light dims during exit`, dimmed);
            check(`mp-energy ${provider.id}: virtual-pointer MOTION passes through exit fade with normal cursor`,
                exitPassed && exitMotions > 0,
            {exitMotions, fading: !!overlay._exitRoot});
            await wait(480);
            const count = feature._buttonEnergy.paintCount;
            await wait(150);
            check(`mp-energy ${provider.id}: zero idle light paints after close`,
                feature._buttonEnergy.paintCount === count && !overlay._exitRoot && !timeline.is_playing() &&
                !overlay._energyTimeline && activeEnergy.size === 0);
            if (index === 0) {
                feature.toggle();
                await magicPointerUntil(check, `mp-energy ${provider.id}: hover exit overlay mapped`,
                    () => !!overlay._root?.mapped);
                overlay._stopHelper();
                overlay._cancelHoverDelay();
                overlay._hoverItem = {frame: rect};
                overlay._showHover(rect, false);
                const {_hover: hoverActor, _hoverLight: hoverLight, _cutout: cutout,
                    _energyTimeline: hoverTimeline} = overlay;
                const {state} = overlay._hoverEnergy;
                await magicPointerUntil(check, `mp-energy ${provider.id}: unselected AOI lit before Escape`, () =>
                    overlay._selections.length === 0 && hoverActor.visible && hoverLight.visible && cutout.visible &&
                    overlay._edges.every(actor => !actor.visible) && state.level === 1);
                const {level} = state;
                tapKey(keyboard, Clutter.KEY_Escape);
                await poll(() => !overlay._root);
                check(`mp-energy ${provider.id}: Escape keeps the hover light and hides the cut-out during exit`,
                    !!overlay._exitRoot && hoverActor.get_parent() === overlay._exitRoot && hoverActor.visible &&
                    hoverLight.visible && !cutout.visible && state.exitStart !== null);
                check(`mp-energy ${provider.id}: hover light dims during exit`, await poll(() =>
                    overlay._exitRoot && state.level > 0 && state.level < level, ENERGY_EXIT_MS));
                await wait(ENERGY_EXIT_MS + 150);
                check(`mp-energy ${provider.id}: hover exit removes the root and stops the timeline`,
                    !overlay._exitRoot && !overlay._energyTimeline && !hoverTimeline.is_playing());
            }
            if (mode === 'magic-pointer-energy') {
                // Screenshot readback stays outside the responsiveness and frame-cost measurements.
                feature.toggle();
                await magicPointerUntil(check, `mp-energy ${provider.id}: screenshot overlay mapped`,
                    () => !!overlay._root?.mapped);
                overlay._stopHelper();
                overlay._windows = [];
                const desk = overlay._desktopRect;
                overlay._hoverAt(desk.x + desk.width / 2, desk.y + desk.height / 2);
                for (const ms of [150, 400, 800, 2000]) {
                    await wait(Math.max(0, ms - overlay._energyElapsed()));
                    const image = await capture(monitor);
                    image.savev(`${out}/energy-${provider.id}-${ms}.png`, 'png', [], []);
                }
                overlay._hoverItem = {frame: rect};
                overlay._showHover(rect, false);
                await wait(600);
                const image = await capture(monitor);
                image.savev(`${out}/energy-${provider.id}-hover.png`, 'png', [], []);
                feature.toggle();
                await magicPointerUntil(check, `mp-energy ${provider.id}: screenshot overlay closed`,
                    () => !overlay._exitRoot && !overlay._energyTimeline);
            }
            if (provider.id === 'chatgpt') {
                backdrop.set_style('background-color: #fff;');
                await paintFrame();
                feature.toggle();
                await magicPointerUntil(check, 'mp-energy chatgpt: light backdrop overlay mapped', () => !!overlay._root?.mapped);
                overlay._stopHelper();
                await overlay._select(rect, false, {x: rect.x + rect.width, y: rect.y + rect.height});
                const effect = overlay._selectionRings[0].get_last_child().get_effect('andromeda-energy');
                await magicPointerUntil(check, 'mp-energy chatgpt: light backdrop selection ready', () =>
                    effect.state.motion[0] === 1 && effect.paintCount > 0 && effect.get_actor().has_allocation());
                await paintFrame();
                if (saveSelectionShots)
                    await saveSelectionShot(provider.id, '-light');
                overlay._prompt.hide();
                await paintFrame();
                const strip = {x: rect.x - 12 * scale, y: rect.y + Math.round(rect.height / 3),
                    width: 8 * scale, height: Math.round(rect.height / 3)};
                const image = await capture(strip);
                const pixels = image.get_pixels();
                let outlinedRows = 0;
                for (let y = 0; y < image.height; y++) {
                    const row = y * image.rowstride;
                    if (!pixels.subarray(row, row + 3).every(channel => channel >= 250))
                        continue;
                    for (let x = 0; x < image.width; x++) {
                        // The padded left edge is 4 logical pixels into the strip.
                        const distance = 4 - (x + 0.5) * 8 / image.width;
                        if (distance < 0 || distance > 1)
                            continue;
                        const i = row + x * image.n_channels;
                        if (pixels.subarray(i, i + 3).every(channel => channel <= 235)) {
                            outlinedRows++;
                            break;
                        }
                    }
                }
                check('mp-energy chatgpt: outer hairline is visible on white', outlinedRows > image.height * 0.8,
                    {outlinedRows, height: image.height});
                // The newer glow lands over the earlier top edge. Keep both sides white
                // so the scrim cannot supply the contrast measured along the hairline.
                await overlay._select({...rect, x: rect.x + Math.round(rect.width / 6), y: rect.y + 2 * scale}, true);
                overlay._prompt.hide();
                overlay._scrim.remove_all_transitions();
                overlay._scrim.opacity = 0;
                const newer = overlay._selectionRings[1].get_last_child().get_effect('andromeda-energy');
                await magicPointerUntil(check, 'mp-energy chatgpt: overlapping selection fully revealed', () =>
                    newer.state.motion[0] === 1 && newer.paintCount > 0);
                await paintFrame();
                const top = await capture({x: rect.x + Math.round(rect.width / 3), y: rect.y - 12 * scale,
                    width: Math.round(rect.width / 3), height: 8 * scale});
                const topPixels = top.get_pixels();
                let outlinedColumns = 0;
                for (let x = 0; x < top.width; x++) {
                    const col = x * top.n_channels;
                    if (!topPixels.subarray(col, col + 3).every(channel => channel >= 250))
                        continue;
                    for (let y = 0; y < top.height; y++) {
                        const distance = 4 - (y + 0.5) * 8 / top.height;
                        if (distance < 0 || distance > 1)
                            continue;
                        const i = y * top.rowstride + col;
                        if (topPixels.subarray(i, i + 3).every(channel => channel <= 235)) {
                            outlinedColumns++;
                            break;
                        }
                    }
                }
                check('mp-energy chatgpt: earlier top hairline stays visible across the newer glow on white',
                    outlinedColumns > top.width * 0.8, {outlinedColumns, width: top.width});
                if (saveSelectionShots)
                    await saveSelectionShot(provider.id, '-overlap-light');
                feature.toggle();
                await magicPointerUntil(check, 'mp-energy chatgpt: light backdrop overlay closed', () => !overlay._exitRoot);
                backdrop.set_style('background-color: #101010;');
            }
        }
        // Drive the live monitor getter and signal at each point in the modal lifecycle.
        const fullscreenProperty = Object.getOwnPropertyDescriptor(monitor, 'inFullscreen');
        let fullscreen = false;
        Object.defineProperty(monitor, 'inFullscreen', {configurable: true, get: () => fullscreen});
        try {
            const modalCount = Main.modalCount;
            const stageGrab = global.stage.get_grab_actor();
            const closed = () => !feature._active && !overlay._root && !overlay._exitRoot && !overlay._grab &&
                !overlay._energyTimeline && Main.modalCount === modalCount && global.stage.get_grab_actor() === stageGrab;
            fullscreen = true;
            check('mp-energy: fullscreen monitor blocks opening', await feature.openForTips() === false && closed());
            if (feature._active)
                feature._setActive(false);

            fullscreen = false;
            const opening = feature.openForTips();
            const capturing = !!overlay._cancellable && !overlay._root;
            fullscreen = true;
            check('mp-energy: fullscreen during capture blocks mapping', await opening === false && capturing && closed());
            if (feature._active)
                feature._setActive(false);

            fullscreen = false;
            await feature.openForTips();
            await overlay._select({x: monitor.x + 100, y: monitor.y + 100, width: 160, height: 120});
            const activeRoot = overlay._root;
            const grabbed = !!overlay._grab && Main.modalCount === modalCount + 1;
            let activeDestroyed = false;
            activeRoot.connect('destroy', () => { activeDestroyed = true; });
            fullscreen = true;
            global.display.emit('in-fullscreen-changed');
            check('mp-energy: fullscreen while selecting immediately destroys the overlay and releases its modal grab',
                grabbed && activeDestroyed && closed());
            if (feature._active)
                feature._setActive(false);

            for (const duringFade of [false, true]) {
                fullscreen = false;
                feature.toggle();
                await magicPointerUntil(check, 'mp-energy: fullscreen test overlay grabbed', () => !!overlay._grab);
                await overlay._select({x: monitor.x + 100, y: monitor.y + 100, width: 160, height: 120});
                const {_root: root, _energyTimeline: timeline} = overlay;
                let destroyed = false;
                root.connect('destroy', () => { destroyed = true; });
                fullscreen = !duringFade;
                feature.toggle();
                const startedFade = overlay._exitRoot === root;
                if (duringFade) {
                    fullscreen = true;
                    global.display.emit('in-fullscreen-changed');
                }
                check(`mp-energy: fullscreen ${duringFade ? 'during fade' : 'at close'} removes the exit root immediately`,
                    startedFade === duringFade && destroyed && !overlay._exitRoot && !overlay._grab && !timeline.is_playing());
            }
            // A monitor change during the exit fade ends it at once (a removed monitor's index can't be trusted).
            fullscreen = false;
            feature.toggle();
            await magicPointerUntil(check, 'mp-energy: monitor-change test overlay grabbed', () => !!overlay._grab);
            await overlay._select({x: monitor.x + 100, y: monitor.y + 100, width: 160, height: 120});
            const {_root: changedRoot, _energyTimeline: changedTimeline} = overlay;
            let changedDestroyed = false;
            changedRoot.connect('destroy', () => { changedDestroyed = true; });
            feature.toggle();
            const fading = overlay._exitRoot === changedRoot && !changedDestroyed;
            Main.layoutManager.emit('monitors-changed');
            check('mp-energy: a monitor change during the exit fade destroys the exit root immediately',
                fading && changedDestroyed && !overlay._exitRoot && !overlay._grab && !changedTimeline?.is_playing());
        } finally {
            if (fullscreenProperty)
                Object.defineProperty(monitor, 'inFullscreen', fullscreenProperty);
            else
                delete monitor.inFullscreen;
            global.display.emit('in-fullscreen-changed');
        }
        // Same frozen overlay and forced frame cadence, with/without the lights.
        feature.toggle();
        await magicPointerUntil(check, 'mp-energy: cost overlay mapped', () => !!overlay._root?.mapped);
        await overlay._capturePromise;
        await wait(2100);
        // Rev G: after 2.1s the AOI border and the hint chip have both reached their LOOP configs.
        check('mp-energy: AOI and chip lights reach their loop configs',
            overlay._edges.every(actor => actor.get_effect('andromeda-energy').state.level === 1) &&
            overlay._hintEnergy.state.level === 1,
        {borders: overlay._edges.map(actor => actor.get_effect('andromeda-energy').state.level),
            chip: overlay._hintEnergy.state.level});
        const animated = await frameCost();
        overlay._energyTimeline.stop();
        for (const effect of overlay._energy)
            effect.intensity = 0;
        feature._buttonEnergy.intensity = 0;
        const baseline = await frameCost();
        // Rev G keeps overlay intensities at 1 itself; undo the baseline's zeroing.
        for (const effect of overlay._energy)
            effect.intensity = 1;
        // Cap the allowance from the independent software baseline at 2 ms.
        const noise = softwareRenderer() ? Math.min(2, baseline.medianDeviation) : 0;
        check('mp-energy: shell frame cost grows <=2ms', animated.count > 10 && baseline.count > 10 &&
            animated.median - baseline.median <= 2 + noise,
        {animated, baseline, noise});
        desktop.set_boolean('enable-animations', false);
        await magicPointerUntil(check, 'mp-energy: animations off', () => !St.Settings.get().enable_animations);
        const time = [...overlay._energy].map(effect => effect.time);
        await wait(100);
        check('mp-energy: static at full intensity without timeline', !overlay._energyTimeline &&
            [...overlay._energy].every((effect, i) => effect.intensity === 1 && effect.time === 0 && time[i] === 0 &&
                effect.state.level === 1 && effect.state.motion[0] === 1 && effect.state.motion[1] === 0 &&
                effect.state.motion[2] === 0));
        feature.toggle();
        check('mp-energy: animations off exits immediately', !overlay._root && !overlay._exitRoot && !overlay._energyTimeline);
        feature.toggle();
        await magicPointerUntil(check, 'mp-energy: opens static', () => !!overlay._root?.mapped);
        check('mp-energy: no animation on static activation', !overlay._energyTimeline &&
            [...overlay._energy].every(effect => effect.intensity === 1 && effect.time === 0));
        // Include dynamically-created prompt internals, then destroy everything while hidden.
        await overlay._capturePromise;
        const firstRect = {x: monitor.x + 100, y: monitor.y + 100, width: 160, height: 120};
        await overlay._select(firstRect);
        const firstRing = overlay._selectionRings[0];
        const firstLight = firstRing.get_last_child().get_effect('andromeda-energy');
        await overlay._select({x: monitor.x + 180, y: monitor.y + 60, width: 180, height: 200}, true);
        const secondLight = overlay._selectionRings[1].get_last_child().get_effect('andromeda-energy');
        check('mp-energy: both selections use static light with animations off',
            overlay._selectionRings[0] === firstRing && [firstLight, secondLight].every(effect =>
                overlay._energy.has(effect) && effect.state.kind === 'selected' && effect.time === 0 &&
                effect.state.level === 1 && effect.state.motion[0] === 1 && effect.state.motion[2] === 0));
        // Sample the first selection's right edge deep inside the newer cutout.
        overlay._prompt.hide();
        await paintFrame();
        const scale = overlay._scale, width = 24 * scale;
        const overlap = await capture({x: firstRect.x + firstRect.width + 4 * scale, y: firstRect.y + 45, width, height: 30});
        const ringPixels = hueCounts(overlap, x => x * width < 4 * scale);
        check('mp-energy: the earlier ring paints across a newer cutout',
            ringPixels.green > 10, {ringPixels});
        overlay._prompt.show();
        overlay._thumbnails.get_child_at_index(1).get_last_child().emit('clicked', 1);
        check('mp-energy: removing one selection drops its light', overlay._selectionRings.length === 1 &&
            overlay._selectionRings[0] === firstRing && overlay._selectionCutouts.get_n_children() === 1 &&
            overlay._energy.has(firstLight) && !overlay._energy.has(secondLight));
        desktop.set_boolean('enable-animations', true);
        await magicPointerUntil(check, 'mp-energy: timeline resumes before active disable', () => !!overlay._energyTimeline?.is_playing());
        const stopped = overlay._energyTimeline;
        overlay._root.hide();
        feature._panel.container.hide();
        check('mp-energy: hidden panel wrapper and children retain accessible states', walk(feature._panel.container)
            .filter(actor => actor instanceof St.Widget).every(actor =>
                actor.get_accessible().ref_state_set().contains_state(Atk.StateType.HORIZONTAL)));
        check('mp-energy: hidden overlay tree has persistent accessible states', walk(overlay._root)
            .filter(actor => actor instanceof St.Widget && !(actor instanceof St.Entry)).every(actor =>
                actor.get_accessible().ref_state_set().contains_state(Atk.StateType.HORIZONTAL)));
        const buttonEnergy = feature._buttonEnergy;
        feature._circle.remove_effect(buttonEnergy);
        const hoverEnergy = overlay._hoverEnergy;
        overlay._hoverLight.remove_effect(hoverEnergy);
        overlay._energyFrame();
        const hintEnergy = overlay._hintEnergy;
        hintEnergy.get_actor().remove_effect(hintEnergy);
        overlay._syncAssistant();
        check('mp-energy: frame and provider updates drop detached effects',
            !overlay._energy.has(hoverEnergy) && !overlay._energy.has(hintEnergy));
        settings.set_boolean('magic-pointer-enabled', false);
        await featureReady(ext);
        check('mp-energy: disable while active removes all actors and stops clock',
            !overlay._tracker && !stopped.is_playing() && !overlay._root && !overlay._exitRoot && !feature._panel &&
            buttonEnergy.intensity === 0);
        await wait(80);
    } finally {
        if (feature?._enabled)
            feature._setActive(false);
        if (backdrop)
            destroyFromStockParent(backdrop);
        pointer.run_dispose();
        keyboard.run_dispose();
        desktop.set_value('enable-animations', animations);
        for (const [key, value] of saved)
            settings.set_value(key, value);
        await featureReady(ext);
        await restoreScale?.();
    }
    const errors = shellErrorsMatching(startLog, /JS ERROR|CRITICAL|Can't update stage views|(?:shader|GLSL).*(?:warn|fail|error)|energy shader:/i)
        .filter(line => !/Clutter-WARNING.*Can't update stage views actor unnamed \[ClutterActor\] is on because it needs an allocation\.\s*$/.test(line));
    check('mp-energy: no shader warnings, JS ERROR or CRITICAL', errors.length === 0, {errors});
}

async function magicPointerPanelBackdrop(background, light) {
    // An inline panel fill queues a wallpaper resample that can reset a forced light class.
    // Use a solid wallpaper so the status bar owns both the light and dark states.
    background.set_string('primary-color', light ? '#ffffff' : '#101010');
    background.apply();
    if (!await poll(() => Main.panel.has_style_class_name('chromeos-status-bar-light') === light, 3000))
        throw new Error(`mp-panel: ${light ? 'light' : 'dark'} wallpaper did not set the panel ink`);
    await wait(300);
}

async function magicPointerPanel(ext, check, feature) {
    const settings = ext.stateObj._settings;
    const saved = new Map(['magic-pointer-setup-done', 'magic-pointer-vision-device', 'magic-pointer-wiggle']
        .map(key => [key, settings.get_value(key)]));
    const background = new Gio.Settings({schema_id: 'org.gnome.desktop.background'});
    const backdrop = ['picture-options', 'color-shading-type', 'primary-color']
        .map(key => [key, background.get_user_value(key)]);
    const overlay = feature._overlay;
    const icons = Gio.File.new_for_path(`${ext.path}/icons`);
    const entries = icons.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
    try {
        for (let info; (info = entries.next_file(null));) {
            if (!info.get_name().endsWith('.svg'))
                continue;
            const [, bytes] = icons.get_child(info.get_name()).load_contents(null);
            check(`mp-panel: ${info.get_name()} has no currentColor stroke`,
                !/stroke\s*[=:]\s*["']?currentColor/i.test(new TextDecoder().decode(bytes)));
        }
    } finally {
        entries.close(null);
    }
    const glyphPixels = async (name, dark) => {
        await paintFrame();
        const [px, py] = feature._panel.get_transformed_position();
        const [pw, ph] = feature._panel.get_transformed_size();
        await shot(name, feature._panel, 0);
        const image = GdkPixbuf.Pixbuf.new_from_file(`${out}/${name}.png`);
        const densityX = image.width / Math.ceil(pw), densityY = image.height / Math.ceil(ph);
        const [ix, iy] = feature._icon.get_transformed_position();
        const [iw, ih] = feature._icon.get_transformed_size();
        const mask = GdkPixbuf.Pixbuf.new_from_file_at_scale(`${ext.path}/icons/magic-pointer-cursor-symbolic.svg`,
            Math.round(iw * densityX), Math.round(ih * densityY), false);
        const alpha = mask.get_pixels(), pixels = image.get_pixels();
        const luminances = [];
        for (let y = 1; y < mask.height - 1; y++) {
            for (let x = 1; x < mask.width - 1; x++) {
                // Erode the mask one physical pixel to exclude antialiased edges.
                if (![-1, 0, 1].every(dy => [-1, 0, 1].every(dx =>
                    alpha[(y + dy) * mask.rowstride + (x + dx) * mask.n_channels + 3] >= 250)))
                    continue;
                const sx = Math.floor((ix - Math.floor(px)) * densityX + x + 0.5);
                const sy = Math.floor((iy - Math.floor(py)) * densityY + y + 0.5);
                const i = sy * image.rowstride + sx * image.n_channels;
                luminances.push(0.2126 * pixels[i] + 0.7152 * pixels[i + 1] + 0.0722 * pixels[i + 2]);
            }
        }
        // Edge samples at low density land on the bar; the glyph's median carries the color.
        const median = [...luminances].sort((a, b) => a - b)[luminances.length >> 1];
        check(`mp-panel: ${name} glyph ${dark ? 'dark' : 'light'} against its fill`,
            luminances.length >= 4 && (dark ? median < 130 : Math.max(...luminances) > 180),
        {samples: luminances.length, min: Math.min(...luminances), max: Math.max(...luminances),
            monitorScale: global.display.get_monitor_scale(Main.layoutManager.primaryIndex)});
    };
    try {
        settings.set_boolean('magic-pointer-setup-done', true);
        settings.set_string('magic-pointer-vision-device', 'off');
        settings.set_boolean('magic-pointer-wiggle', false);
        background.delay();
        background.set_string('picture-options', 'none');
        background.set_string('color-shading-type', 'solid');
        for (const light of [false, true]) {
            await magicPointerPanelBackdrop(background, light);
            const expected = expectedTopBarHeights();
            const {width, height} = feature._circle;
            // 56ccf50d (2026-11-15): stock's 1.091em grows with Large Text;
            // St rounds the CSS length when allocating the icon's pixel size.
            const size = feature._icon.get_theme_node().get_length('icon-size');
            const stockSize = magicPointerStatusIconSize();
            check(`mp-panel: ${light ? 'light' : 'dark'} glyph follows status icon size in the highlight`,
                Math.abs(size - stockSize) < 0.1 &&
                feature._icon.width === Math.round(size) && feature._icon.height === Math.round(size) &&
                feature._icon.get_theme_node().get_padding(St.Side.LEFT) === 0 &&
                magicPointerCircleFits(width, height, expected),
            {icon: [feature._icon.width, feature._icon.height, feature._icon.icon_size],
                circle: [width, height], expected});
            const suffix = light ? '-light' : '';
            await glyphPixels(`magic-pointer-panel-idle${suffix}`, light);
            feature.toggle();
            check('mp-panel: active glyph follows _setActive immediately', feature._active &&
                feature._icon.has_style_pseudo_class('active'));
            await magicPointerUntil(check, 'mp-panel: active energy fill ready', () =>
                !!overlay._grab && feature._buttonEnergy.intensity > 0.95);
            await glyphPixels(`magic-pointer-panel-active${suffix}`, true);
            const color = feature._icon.get_theme_node().get_foreground_color();
            check('mp-panel: active foreground is #1F1F1F on the energy pill',
                [color.red, color.green, color.blue].every(value => value === 31));
            check('mp-panel: the glyph is the symbolic Andromeda cursor (13 Rev AR)',
                feature._icon.gicon?.get_file?.()?.get_basename() === 'magic-pointer-cursor-symbolic.svg');
            feature._setActive(false);
            check('mp-panel: close restores idle glyph', !feature._icon.has_style_pseudo_class('active'));
            await magicPointerUntil(check, 'mp-panel: exit finished', () => !overlay._exitRoot);
        }
        const open = overlay.open;
        overlay.open = async () => false;
        try {
            feature._setActive(true);
            await magicPointerUntil(check, 'mp-panel: failed activation restores idle', () =>
                !feature._active && !feature._icon.has_style_pseudo_class('active'));
        } finally {
            overlay.open = open;
        }
    } finally {
        try {
            feature._setActive(false);
            await magicPointerUntil(check, 'mp-panel: cleanup finished', () => !overlay._exitRoot);
        } finally {
            for (const [key, value] of backdrop)
                value ? background.set_value(key, value) : background.reset(key);
            background.apply();
            for (const [key, value] of saved)
                settings.set_value(key, value);
        }
    }
}

function magicPointerInput(pointer) {
    const now = () => GLib.get_monotonic_time();
    let buttonDown = false;
    const move = async (x, y) => {
        pointer.notify_absolute_motion(now(), x, y);
        await wait(40);
        pointer.notify_absolute_motion(now(), x, y);
        await wait(80);
    };
    const button = async pressed => {
        buttonDown = pressed;
        pointer.notify_button(now(), Clutter.BUTTON_PRIMARY,
            pressed ? Clutter.ButtonState.PRESSED : Clutter.ButtonState.RELEASED);
        await wait(60);
    };
    const release = async () => {
        if (buttonDown)
            await button(false);
    };
    return {move, button, release};
}

async function magicPointerActivation(ext, check) {
    const isolated = GLib.getenv('GSETTINGS_BACKEND') === 'keyfile';
    check('magic-pointer: isolated settings', isolated);
    if (!isolated)
        return;
    const syntax = Gio.Subprocess.new(['node', '--check', `${ext.path}/magic-pointer-web.js`],
        Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE);
    const [parsed, , parseError] = await new Promise(resolve => syntax.communicate_utf8_async(null, null, (source, result) =>
        resolve(source.communicate_utf8_finish(result))));
    check('magic-pointer: web helper parses', parsed && syntax.get_successful(), {parseError});
    const helperSource = new TextDecoder().decode(GLib.file_get_contents(`${ext.path}/magic-pointer-web.js`)[1]);
    const handoffSource = new TextDecoder().decode(GLib.file_get_contents(`${ext.path}/lib/handoffScript.js`)[1]);
    check('magic-pointer: native PNG paste and verification protocol', helperSource.includes("new_for_bytes('image/png'") &&
        helperSource.includes('execute_editing_command(WebKit.EDITING_COMMAND_PASTE)') &&
        handoffSource.includes("report('attached'") && handoffSource.includes("report('sent'") &&
        !helperSource.includes('ClipboardEvent') && !helperSource.includes('inserted: true'));
    check('magic-pointer: banner starts hidden and URL override has dedicated gate',
        helperSource.includes("GLib.getenv('ANDROMEDA_MAGIC_POINTER_WEB_TEST') === 'local-fixtures'") &&
        helperSource.includes("button_label: 'Dismiss', revealed: false") &&
        helperSource.includes('record.banner.revealed = false'));
    const restoreScale = await probeScale(check);
    await magicPointerDesktop(ext, check, 'magic-pointer');
    const {WiggleDetector} = await import(`file://${ext.path}/lib/wiggleDetector.js`);
    const zigzag = (detector, start, legs = 7, length = 40, step = 60, touchpad = false) => {
        for (let i = 0; i <= legs; i++)
            detector.feed(i % 2 * length, 0, start + i * step, touchpad);
    };
    for (const touchpad of [false, true]) {
        const detector = new WiggleDetector(2);
        let triggers = 0;
        detector.connect('triggered', () => triggers++);
        for (let i = 0; i < 50; i++)
            detector.feed(i * 40, 0, i * 60, touchpad);
        check(`wiggle: straight ${touchpad}`, triggers === 0);
        detector.reset();
        zigzag(detector, 4000, 7, 40, 60, touchpad);
        check(`wiggle: six turns level 2 ${touchpad}`, triggers === 1);
        zigzag(detector, 4500, 7, 40, 60, touchpad);
        check(`wiggle: cooldown ${touchpad}`, triggers === 1);
        zigzag(detector, 6000, 7, 40, 60, touchpad);
        check(`wiggle: cooldown expires ${touchpad}`, triggers === 2);
        detector.setSensitivity(0);
        zigzag(detector, 8000, 7, 40, 60, touchpad);
        check(`wiggle: six turns level 0 ${touchpad}`, triggers === 2);
        detector.setSensitivity(2);
        detector.ignore(10000, true);
        zigzag(detector, 10010, 20, 40, 20, touchpad);
        check(`wiggle: held click ${touchpad}`, triggers === 2);
        detector.ignore(10500);
        zigzag(detector, 10510, 10, 40, 20, touchpad);
        check(`wiggle: post-click ignore ${touchpad}`, triggers === 2);
        zigzag(detector, 11000, 7, 40, 60, touchpad);
        check(`wiggle: post-click expires ${touchpad}`, triggers === 3);
        detector.reset();
        zigzag(detector, 13000, 7, 40, 260, touchpad);
        check(`wiggle: waypoint gap resets ${touchpad}`, triggers === 3);
        detector.feed(0, 0, 46000, touchpad);
        zigzag(detector, 46010, 7, 40, 60, touchpad);
        check(`wiggle: post-idle ignore ${touchpad}`, triggers === 3);
        zigzag(detector, 48100, 7, 40, 60, touchpad);
        check(`wiggle: post-idle expires ${touchpad}`, triggers === 4);
        detector.disconnectAll();
    }
    const settings = ext.stateObj._settings;
    const saved = settings.get_boolean('magic-pointer-enabled');
    const savedSetup = settings.get_boolean('magic-pointer-setup-done');
    const savedIcon = settings.get_user_value('magic-pointer-show-icon');
    try {
        check('magic-pointer: default assistant is Gemini', settings.get_default_value('magic-pointer-assistant').deep_unpack() === 'gemini');
        settings.set_boolean('magic-pointer-show-icon', true);
        settings.set_boolean('magic-pointer-setup-done', false);
        settings.set_boolean('magic-pointer-enabled', true);
        await featureReady(ext, 'magic-pointer');
        const feature = ext.stateObj._features.get('magic-pointer');
        check('magic-pointer: enabled in user mode', !!feature);
        check('magic-pointer: panel ordered', feature._panel.container._chromeosPanelRole === 'magic-pointer');
        await magicPointerPanel(ext, check, feature);
        const overlay = feature._overlay;
        const modalCount = Main.modalCount;
        const walk = actor => [actor, ...actor.get_children().flatMap(walk)];
        const checkShadows = (name, report = check) => {
            const actors = walk(overlay._root).filter(actor => actor instanceof St.Widget);
            const blurred = actors.flatMap(actor => {
                const shadow = actor.get_theme_node().get_box_shadow();
                return shadow?.blur > 0 && actor.width * actor.height > 200 * 200
                    ? [{style: actor.get_style_class_name(), width: actor.width, height: actor.height, blur: shadow.blur}] : [];
            });
            report(`magic-pointer: ${name} has no large blurred theme shadows`, actors.length > 0 && blurred.length === 0,
                {scanned: actors.length, blurred});
        };
        for (const method of ['_build', '_showSetup']) {
            const original = overlay[method];
            let destroyed = false;
            overlay[method] = function (...args) {
                if (method === '_build')
                    original.apply(this, args);
                overlay._root.connect('destroy', () => destroyed = true);
                throw new Error(`Probe ${method} build failure`);
            };
            try {
                const opened = await overlay.open();
                check(`magic-pointer: partial build at ${method} cleaned up`, !opened && destroyed &&
                    !overlay._root && !overlay._capture && !overlay._cancellable && !overlay._tracker && Main.modalCount === modalCount);
            } finally {
                overlay[method] = original;
                overlay.close(false);
            }
        }
        settings.set_boolean('magic-pointer-setup-done', true);
        await overlay.open();
        const unpainted = overlay._capturePromise;
        check('magic-pointer: capture waits for first paint', !!overlay._capturePaint && !overlay._capture &&
            !overlay._visionBytes && !overlay._prompt);
        overlay.close(false);
        check('magic-pointer: close before paint cancels pixel work', await unpainted === null &&
            !overlay._capturePromise && !overlay._capturePaint && !overlay._captureIdle && !overlay._background);
        settings.set_boolean('magic-pointer-setup-done', false);
        await magicPointerResponsive(check, 'setup opening and 1.5s tail', async report => {
            await magicPointerOpen(feature, report, 'magic-pointer setup', {setup: true, afterOpen: async openReport => {
                await magicPointerUntil(openReport, 'magic-pointer: overlay ready', () => !!overlay._grab,
                    () => ({active: feature._active, root: !!overlay._root, modals: Main.modalCount}));
                await wait(1500);
                checkShadows('setup', openReport);
            }});
        });
        const expected = expectedTopBarHeights();
        const {width, height, y_expand: expand} = feature._circle;
        check('magic-pointer: active circle matches the top bar highlight height',
            feature._active && feature._icon.has_style_pseudo_class('active') &&
            magicPointerCircleFits(width, height, expected) && !expand && !!overlay._grab, {width, height, expected});
        check('magic-pointer: first activation starts setup before selection', overlay._setupFlow?._step === 0 &&
            overlay._selections.length === 0 && !overlay._hint.visible &&
            magicPointerUsesSystemCursor(overlay));
        overlay._select({x: overlay._monitor.x + 40, y: overlay._monitor.y + 40, width: 40, height: 40});
        check('magic-pointer: setup blocks selection', overlay._selections.length === 0);
        walk(overlay._setup).find(actor => actor.label === 'No thanks').emit('clicked', 1);
        // The card fades for 150 ms before the overlay closes; wait for the close, not a fixed time.
        for (let i = 0; i < 50 && (feature._active || overlay._root); i++)
            await wait(20);
        check('magic-pointer: No thanks closes and leaves setup incomplete', !feature._active &&
            !overlay._root && !settings.get_boolean('magic-pointer-setup-done') && Main.modalCount === modalCount);
        feature.toggle();
        await magicPointerUntil(check, 'magic-pointer: setup asks again', () => !!overlay._setupFlow && overlay._root.opacity > 0,
            () => ({active: feature._active, setup: !!overlay._setup}));
        let destroyed = false;
        overlay._root.connect('destroy', () => destroyed = true);
        overlay._buildPrompt();
        overlay._card.remove_effect_by_name = () => {
            throw new Error('Probe shadow cleanup failure');
        };
        feature.toggle();
        check('magic-pointer: shadow failure still destroys root', !feature._active && destroyed &&
            !overlay._root && !overlay._tracker && Main.modalCount === modalCount && feature._buttonEnergy.intensity === 0);
        settings.set_boolean('magic-pointer-setup-done', true);
        const panel = feature._panel;
        const {container} = panel;
        const rightBox = Main.panel._rightBox;
        const overflow = ext.stateObj._features.get('panel-overflow');
        await magicPointerUntil(check, 'magic-pointer: button ready before hiding', () =>
            panel.mapped && panel.has_allocation() && panel.width > 0);
        const index = rightBox.get_children().indexOf(container);
        const [px, py] = panel.get_transformed_position();
        const [pw, ph] = panel.get_transformed_size();
        const hasCircleClone = () => overlay._root.get_children().some(child =>
            child instanceof Clutter.Clone && child.source === feature._circle);
        settings.set_boolean('magic-pointer-show-icon', false);
        // The layout skips hidden buttons but keeps their last allocation.
        await magicPointerUntil(check, 'magic-pointer: hidden button takes no top bar width', () =>
            !panel.visible && !overflow._layout._isVisible(container) && !overflow._leaves.has(container));
        const seat = global.stage.context.get_backend().get_default_seat();
        const pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
        const {move, button, release} = magicPointerInput(pointer);
        try {
            feature.toggle();
            await magicPointerUntil(check, 'magic-pointer: toggle opens with button hidden', () =>
                feature._active && !!overlay._grab);
            check('magic-pointer: hidden button has no circle clone', !hasCircleClone());
            await move(Math.round(px + pw / 2), Math.round(py + ph / 2));
            await button(true);
            check('magic-pointer: pressing the old button position leaves Glint open',
                feature._active && !!overlay._grab && !!overlay._drag);
            await button(false);
            feature.toggle();
            await magicPointerUntil(check, 'magic-pointer: toggle closes with button hidden', () =>
                !feature._active && !overlay._root && !overlay._exitRoot && Main.modalCount === modalCount);
        } finally {
            await release();
            pointer.run_dispose();
        }
        settings.set_boolean('magic-pointer-show-icon', true);
        await magicPointerUntil(check, 'magic-pointer: button returns in the same position', () =>
            panel.visible && panel.mapped && overflow._layout._isVisible(container) &&
            index >= 0 && rightBox.get_children()[index] === container);
        await magicPointerResponsive(check, 'three hover sizes', async report => {
            await magicPointerOpen(feature, report, 'magic-pointer selection');
            await magicPointerUntil(report, 'magic-pointer: selection ready for hover timing', () => !!overlay._grab,
                () => ({active: feature._active, root: !!overlay._root, modals: Main.modalCount}));
            report('magic-pointer: visible button has a circle clone', hasCircleClone());
            const {x, y, width, height} = overlay._monitor;
            const scale = overlay._scale;
            const sizes = [[64 * scale, 48 * scale], [width / 2, height / 2],
                [width - 32 * scale, height - 32 * scale]];
            for (const [i, [w, h]] of sizes.entries()) {
                // Use the same hover path as the selection fade checks, with fresh sizes.
                overlay._showHover({x: x + (width - w) / 2, y: y + (height - h) / 2, width: w, height: h});
                await wait(500);
                report(`magic-pointer: hover target ${i + 1} resized`, overlay._hover.visible &&
                    Math.abs(overlay._hover.width - w - 16 * scale) <= 1 && Math.abs(overlay._hover.height - h - 16 * scale) <= 1,
                {width: overlay._hover.width, height: overlay._hover.height, expectedWidth: w + 16 * scale, expectedHeight: h + 16 * scale});
                checkShadows(`hover target ${i + 1}`, report);
            }
        });
        await magicPointerWindowHighlight(overlay, check);
        feature.toggle();
        const close = overlay.close;
        const removeKeybinding = Main.wm.removeKeybinding;
        let shortcutRemoved = false;
        overlay.close = function (...args) {
            close.apply(this, args);
            throw new Error('Probe overlay cleanup failure');
        };
        Main.wm.removeKeybinding = function (name) {
            if (name === 'magic-pointer-shortcut')
                shortcutRemoved = true;
            return removeKeybinding.call(this, name);
        };
        try {
            settings.set_boolean('magic-pointer-enabled', false);
        } finally {
            overlay.close = close;
            Main.wm.removeKeybinding = removeKeybinding;
        }
        check('magic-pointer: teardown', !ext.stateObj._features.has('magic-pointer') &&
            feature._wiggleSampleId === 0 && feature._panel === null && feature._overlay === null &&
            feature._detector === null && shortcutRemoved);
        settings.set_boolean('magic-pointer-enabled', true);
        await featureReady(ext, 'magic-pointer');
        check('magic-pointer: reenables', !!ext.stateObj._features.get('magic-pointer'));
        Main.sessionMode.pushMode('unlock-dialog');
        try {
            check('magic-pointer: absent on lock', !ext.stateObj._features.has('magic-pointer'));
        } finally {
            Main.sessionMode.popMode('unlock-dialog');
            await featureReady(ext);
        }
        check('magic-pointer: restored after lock', !!ext.stateObj._features.get('magic-pointer'));
    } finally {
        if (savedIcon)
            settings.set_value('magic-pointer-show-icon', savedIcon);
        else
            settings.reset('magic-pointer-show-icon');
        settings.set_boolean('magic-pointer-setup-done', savedSetup);
        settings.set_boolean('magic-pointer-enabled', saved);
        await featureReady(ext);
        await restoreScale?.();
    }
}

function magicPointerPlacementReservations(windows, check, WebWindowPlacement, isHiddenPlayerWindow) {
    // Run the real methods with synchronous signals and deferred laters. Two map
    // handlers must never claim one window before either later has recorded it.
    let serial = 0;
    const emitters = [];
    const emitter = () => {
        const signals = new Map();
        const object = {signals,
            connect(name, callback) { const id = ++serial; signals.set(id, {name, callback}); return id; },
            disconnect(id) { signals.delete(id); },
            emit(name, ...args) {
                for (const [id, signal] of [...signals])
                    if (signals.has(id) && signal.name === name)
                        signal.callback(object, ...args);
            }};
        emitters.push(object);
        return object;
    };
    const laters = new Map(), sources = new Map();
    const timeout = (_priority, _delay, callback) => {
        const id = ++serial;
        sources.set(id, callback);
        return id;
    };
    const later = {add(_type, callback) { const id = ++serial; laters.set(id, callback); return id; },
        remove(id) { laters.delete(id); }};
    const globals = {display: Object.assign(emitter(), {get_n_monitors: () => 1}), window_manager: emitter(),
        compositor: {get_laters: () => later}, workspace_manager: {get_active_workspace: () => ({get_work_area_for_monitor: () =>
            ({x: 0, y: 0, width: 1920, height: 1080})})}};
    const methods = ['_watchWebWindow', '_webWindowRect', '_stopWebPlacement', '_stopWebHelper'].map(name => windows[name].toString());
    const meta = {LaterType: {BEFORE_REDRAW: 0}, WindowType: {NORMAL: 0}};
    const EarlyPlacement = new Function('Gio', 'GLib', 'Meta', 'global', 'isHiddenPlayerWindow',
        `return ${WebWindowPlacement};`)(Gio, GLib, meta, globals, isHiddenPlayerWindow);
    const st = {ThemeContext: {get_for_stage: () => ({scale_factor: 1})}};
    const Placement = new Function('GLib', 'Meta', 'Main', 'St', 'global', 'WebWindowPlacement', 'isHiddenPlayerWindow', 'closeHelperStreams',
        `return class {${methods.join('\n')}};`)(
        {PRIORITY_DEFAULT: 0, SOURCE_REMOVE: false, timeout_add: timeout, timeout_add_seconds: timeout,
            source_remove: id => sources.delete(id)}, meta, {activateWindow() {}, layoutManager: {currentMonitor: {index: 0}}},
        st, globals, EarlyPlacement, isHiddenPlayerWindow, () => {});
    const placement = new Placement();
    placement._helpers = new Map();
    placement._webPlacements = new Map();
    placement._chromiumWindows = new Map();
    placement._webReservations = new Set();
    const pid = 42;
    const providers = [{id: 'gemini'}, {id: 'chatgpt'}];
    const watch = provider => {
        let helper = placement._helpers.get('chromium');
        if (!helper) {
            helper = {engine: 'chromium', pid, exited: true, requests: new Map(), retries: [],
                placementWindows: new WeakMap(), cancellable: new Gio.Cancellable()};
            placement._helpers.set('chromium', helper);
        }
        placement._watchWebWindow(provider, helper);
        const entry = placement._webPlacements.get(provider.id);
        entry.page('Sign in fixture');
        return entry;
    };
    const window = (delayed = false) => Object.assign(emitter(), {moves: 0, frame: {}, monitor: 0,
        get_title: () => 'Sign in fixture - Probe Chromium', get_pid: () => pid,
        get_transient_for: () => null, get_window_type: () => 0,
        get_monitor() { return this.monitor; }, get_frame_rect() { return this.frame; },
        move_to_monitor(index) { this.monitor = index; },
        move_resize_frame(_user, x, y, width, height) {
            this.moves++;
            this.requested = {x, y, width, height};
            if (!delayed) this.ack();
        },
        ack() { this.frame = this.requested; this.emit('size-changed'); }});
    const map = window => {
        globals.display.emit('window-created', window);
        const actor = Object.assign(emitter(), {meta_window: window, remove_transition() {}, get_transition: () => null});
        Object.defineProperty(actor, 'opacity', {
            get() { return this._opacity ?? 255; },
            set(value) { this._opacity = value; this.emit('notify::opacity'); },
        });
        globals.window_manager.emit('map', actor);
        return actor;
    };
    const flush = () => {
        for (const [id, callback] of [...laters]) {
            laters.delete(id);
            callback();
        }
    };
    try {
        const firstWatch = watch(providers[0]), secondWatch = watch(providers[1]);
        const first = window(), second = window();
        map(first);
        check('magic-pointer-selection: shared title reserves first window before placement later',
            firstWatch.selected === first && !secondWatch.selected && laters.size === 1 &&
            placement._webReservations.has(first) && placement._chromiumWindows.size === 0);
        map(second);
        check('magic-pointer-selection: shared title reserves a different window for second provider',
            firstWatch.selected === first && secondWatch.selected === second && laters.size === 2);
        flush();
        check('magic-pointer-selection: shared title remembers two distinct provider windows once',
            placement._chromiumWindows.get('gemini')?.window === first &&
            placement._chromiumWindows.get('chatgpt')?.window === second && first.moves === 1 && second.moves === 1 &&
            placement._webPlacements.size === 0 && placement._webReservations.size === 2);
        // Check the provider-map exclusion independently of the reservation.
        placement._webReservations.delete(first);
        const thirdWatch = watch({id: 'claude'});
        map(first);
        check('magic-pointer-selection: provider map excludes an already placed window', !thirdWatch.selected && laters.size === 0);
        placement._stopWebPlacement('claude');
        placement._webReservations.add(first);
        first.emit('unmanaged');
        check('magic-pointer-selection: unmanaged releases a placed reservation',
            !placement._webReservations.has(first) && !placement._chromiumWindows.has('gemini'));
        placement._stopWebHelper(placement._helpers.get('chromium'));

        const stoppedWatch = watch(providers[0]), remainingWatch = watch(providers[1]);
        const transferred = window();
        map(transferred);
        const stale = [...laters.values()][0];
        placement._stopWebPlacement('gemini');
        check('magic-pointer-selection: stopping an unplaced watch releases its reservation',
            stoppedWatch.selected === transferred && !placement._webReservations.has(transferred) && laters.size === 0);
        remainingWatch.title('Sign in fixture');
        stale();
        check('magic-pointer-selection: stopped later cannot use another watch reservation',
            remainingWatch.selected === transferred && transferred.moves === 1);
        flush();
        check('magic-pointer-selection: remaining watch places the released window once',
            placement._chromiumWindows.get('chatgpt')?.window === transferred && transferred.moves === 1);
        placement._stopWebHelper(placement._helpers.get('chromium'));

        const unmanagedWatch = watch(providers[0]);
        const vanished = window();
        map(vanished);
        vanished.emit('unmanaged');
        flush();
        check('magic-pointer-selection: unmanaged before provider later releases reservation after early geometry',
            !placement._webReservations.has(vanished) && !unmanagedWatch.selected && vanished.moves === 1);
        placement._stopWebHelper(placement._helpers.get('chromium'));

        watch(providers[0]);
        watch(providers[1]);
        const pending = window(true), pendingActor = map(pending);
        placement._stopWebPlacement('gemini');
        check('magic-pointer-selection: remaining watch owns pending geometry without revealing or moving again',
            pendingActor.opacity === 0 && pending.moves === 1 && laters.size === 1 &&
            placement._webPlacements.get('chatgpt').candidates.get(pending).ownsEarly);
        pending.ack();
        flush();
        flush();
        check('magic-pointer-selection: transferred geometry reveals once and selects the remaining provider',
            pendingActor.opacity === 255 && pending.moves === 1 &&
            placement._chromiumWindows.get('chatgpt')?.window === pending);
        placement._stopWebHelper(placement._helpers.get('chromium'));

        watch(providers[0]);
        const held = window(true), heldActor = map(held);
        placement._stopWebHelper(placement._helpers.get('chromium'));
        check('magic-pointer-selection: stop during Wayland configure restores held opacity and removes laters',
            heldActor.opacity === 255 && held.moves === 1 && !laters.size &&
            !heldActor.signals.size && !held.signals.size);
        watch(providers[0]);
        map(window());
        placement._disposed = true;
    } finally {
        placement._stopWebHelper(placement._helpers.get('chromium'));
    }
    check('magic-pointer-selection: reservation teardown removes all mocked signals, sources and laters',
        placement._webReservations.size === 0 && placement._chromiumWindows.size === 0 &&
        placement._webPlacements.size === 0 && sources.size === 0 && laters.size === 0 &&
        emitters.every(object => object.signals.size === 0));
}

function magicPointerPlacementFrames(helper) {
    const frames = new Map();
    const map = global.window_manager.connect_after('map', (_wm, actor) => {
        const window = actor.meta_window;
        if (window.get_pid() !== helper.processPid || window.get_window_type() !== Meta.WindowType.NORMAL ||
            window.get_transient_for())
            return;
        const entry = {actor, mapRect: window.get_frame_rect(), mapOpacity: actor.opacity, visibleMoves: 0};
        entry.unmanaged = window.connect('unmanaged', () => {
            window.disconnect(entry.unmanaged);
            entry.unmanaged = 0;
            entry.actor = null;
        });
        frames.set(window, entry);
    });
    const paint = global.stage.connect('after-paint', () => {
        for (const [window, entry] of frames) {
            if (!entry.actor?.visible || entry.actor.opacity === 0)
                continue;
            const rect = window.get_frame_rect();
            if (!entry.firstFrame)
                entry.firstFrame = rect;
            else if (['x', 'y', 'width', 'height'].some(key => rect[key] !== entry.firstFrame[key]))
                entry.visibleMoves++;
        }
    });
    return {frames, stop() {
        global.window_manager.disconnect(map);
        global.stage.disconnect(paint);
        for (const [window, entry] of frames)
            if (entry.unmanaged)
                window.disconnect(entry.unmanaged);
    }};
}

async function magicPointerSelection(ext, check) {
    check('magic-pointer-selection: isolated settings', GLib.getenv('GSETTINGS_BACKEND') === 'keyfile');
    const restoreScale = await probeScale(check);
    await magicPointerDesktop(ext, check, 'magic-pointer-selection');
    const settings = ext.stateObj._settings;
    const savedActions = settings.get_user_value('glint-actions');
    const saved = settings.get_boolean('magic-pointer-enabled');
    const savedSetup = settings.get_boolean('magic-pointer-setup-done');
    const report = `${out}/magic-pointer-fixture.json`;
    const seat = global.stage.context.get_backend().get_default_seat();
    let pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    let keyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
    let child = null;
    let placementChild = null;
    let feature = null;
    let overlay = null;
    let placementFrames = null;
    const modalCount = Main.modalCount;
    const heldKeys = new Set();
    const {move, button, release} = magicPointerInput(pointer);
    const cursorReleased = () => !overlay._exitRoot || overlay._exitRoot.get_cursor_type() === Clutter.CursorType.INHERIT;
    const now = () => GLib.get_monotonic_time();
    const walk = actor => [actor, ...actor.get_children().flatMap(walk)];
    const until = (name, predicate, measured) => magicPointerUntil(check,
        `magic-pointer-selection: ${name}`, predicate, measured ?? (() => ({active: feature?._active,
            root: !!overlay?._root, grab: !!overlay?._grab, modals: Main.modalCount,
            focus: global.stage.key_focus?.accessible_name, selections: overlay?._selections?.length})));
    const key = (symbol, pressed) => {
        if (pressed)
            heldKeys.add(symbol);
        else
            heldKeys.delete(symbol);
        keyboard.notify_keyval(now(), symbol, pressed ? Clutter.KeyState.PRESSED : Clutter.KeyState.RELEASED);
    };
    const clickNamed = name => walk(overlay._root).find(actor => actor.accessible_name === name).emit('clicked', 1);
    try {
        settings.set_boolean('glint-actions', false);
        settings.set_boolean('magic-pointer-setup-done', true);
        await move(global.stage.width / 2, global.stage.height / 2);
        await magicPointerDesktop(ext, check, 'magic-pointer-selection after pointer warm-up');
        settings.set_boolean('magic-pointer-enabled', true);
        await featureReady(ext, 'magic-pointer');
        await until('feature enabled', () => !!ext.stateObj._features.get('magic-pointer'));
        feature = ext.stateObj._features.get('magic-pointer');
        overlay = feature._overlay;
        const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
        try {
            const display = global.context.get_wayland_compositor()?.get_wayland_display() ??
                GLib.getenv('WAYLAND_DISPLAY');
            if (display)
                launcher.setenv('WAYLAND_DISPLAY', display, true);
            launcher.setenv('GDK_BACKEND', 'wayland', true);
            launcher.setenv('GTK_A11Y', 'atspi', true);
            launcher.unsetenv('DISPLAY');
            child = launcher.spawnv(['gjs', '-m', `${ext.path}/tools/probe/magic-pointer-window.js`, report]);
        } finally {
            launcher.close();
        }
        const windowFor = () => global.display.list_all_windows().find(window =>
            window.get_pid() === Number(child.get_identifier()));
        await until('fixture mapped', () => windowFor()?.get_compositor_private()?.mapped &&
            Gio.File.new_for_path(report).query_exists(null));
        const window = windowFor();
        window.activate(global.get_current_time());
        await until('fixture focused and painted before capture', () => global.display.focus_window === window &&
            window.get_compositor_private()?.opacity === 255 &&
            !window.get_compositor_private()?.get_transition('opacity'));
        const [, json] = GLib.file_get_contents(report);
        const fixture = JSON.parse(new TextDecoder().decode(json));
        const frame = window.get_frame_rect();
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const tx = frame.x + (fixture.target.x + fixture.target.width / 2) * scale;
        const ty = frame.y + (fixture.target.y + fixture.target.height / 2) * scale;
        await move(tx, ty);
        // Compare the new capture's pixel dimensions with the old monitor path.
        const monitor = Main.layoutManager.monitors.find(m => tx >= m.x && ty >= m.y &&
            tx < m.x + m.width && ty < m.y + m.height);
        const referenceOutput = Gio.MemoryOutputStream.new_resizable();
        let reference;
        try {
            await new Shell.Screenshot().screenshot_area(monitor.x, monitor.y, monitor.width, monitor.height, referenceOutput);
            referenceOutput.close(null);
            const input = Gio.MemoryInputStream.new_from_bytes(referenceOutput.steal_as_bytes());
            try {
                reference = GdkPixbuf.Pixbuf.new_from_stream(input, null);
            } finally {
                input.close(null);
            }
        } finally {
            if (!referenceOutput.is_closed())
                referenceOutput.close(null);
        }
        // Exercise the real registered shortcut, including the modal action mode.
        const openForShortcut = overlay.open;
        let dimFade = null;
        let openedAt = 0;
        let openingBurst = null;
        overlay.open = async function (...args) {
            const opened = await openForShortcut.apply(this, args);
            if (opened) {
                dimFade = this._scrim.get_transition('opacity');
                openedAt = now();
                openingBurst = this._sparkleBurst;
            }
            return opened;
        };
        try {
            key(Clutter.KEY_Super_L, true);
            key(Clutter.KEY_g, true);
            key(Clutter.KEY_g, false);
            key(Clutter.KEY_Super_L, false);
            await until('shortcut captured before modal overlay', () => !!overlay._root && !!overlay._grab);
        } finally {
            overlay.open = openForShortcut;
        }
        check('magic-pointer-selection: uiGroup parent', overlay._root.get_parent() === Main.layoutManager.uiGroup);
        await overlay._capturePromise;
        check('magic-pointer-selection: monitor capture', overlay._capture.width > 0 && overlay._capture.height > 0);
        const captureScale = overlay._background.content.get_texture().get_width() / overlay._background.width;
        const monitorScale = global.display.get_monitor_scale(monitor.index);
        check('magic-pointer-selection: physical pixels match screenshot_area',
            Math.abs(captureScale - monitorScale) < 0.001
                ? overlay._capture.width === reference.width && overlay._capture.height === reference.height
                : overlay._capture.width >= reference.width && overlay._capture.height >= reference.height,
        {actual: [overlay._capture.width, overlay._capture.height], expected: [reference.width, reference.height]});
        check('magic-pointer-selection: dim fade is 100ms', dimFade?.get_duration() === adjustAnimationTime(motionTime(100)),
            {duration: dimFade?.get_duration(), expected: adjustAnimationTime(motionTime(100))});
        await until('dim fade completes', () => overlay._scrim.opacity === 255 &&
            !overlay._scrim.get_transition('opacity'), () => ({opacity: overlay._scrim.opacity,
            elapsed: dimFade?.get_elapsed_time(), progress: dimFade?.get_progress()}));
        const sampleX = frame.x + (fixture.button.x + 8) * scale;
        const sampleY = frame.y + (fixture.button.y + 8) * scale;
        const pixel = overlay._cropRect({x: sampleX, y: sampleY, width: 1, height: 1});
        const offset = pixel.y * overlay._capture.rowstride + pixel.x * overlay._capture.n_channels;
        const data = overlay._capture.get_pixels();
        check('magic-pointer-selection: capture excludes dim and glow',
            Math.abs(data[offset] - 230) < 10 && Math.abs(data[offset + 1] - 50) < 10 &&
            Math.abs(data[offset + 2] - 60) < 10);
        check('magic-pointer-selection: root uses system cursor without a drawn cursor',
            magicPointerUsesSystemCursor(overlay));
        const capturedEvent = overlay._event;
        let motionCount = 0;
        overlay._event = function (event) {
            if (event.type() === Clutter.EventType.MOTION) {
                const [x, y] = event.get_coords();
                if (Math.abs(x - tx - 1) <= 1 && Math.abs(y - ty) <= 1 &&
                    magicPointerUsesSystemCursor(this))
                    motionCount++;
            }
            return capturedEvent.call(this, event);
        };
        try {
            await move(tx + 1, ty);
            await until('virtual-pointer MOTION reaches overlay with system cursor', () => motionCount > 0,
                () => ({motionCount, cursorType: overlay._root.get_cursor_type()}));
        } finally {
            overlay._event = capturedEvent;
        }
        await until('AT-SPI deepest element hover', () => overlay._hoverRect &&
            overlay._hoverRect.width <= (fixture.target.width + 16) * scale &&
            overlay._hoverRect.height <= (fixture.target.height + 16) * scale,
        () => ({hover: overlay._hoverRect, target: fixture.target, scale}));
        const hoverRect = overlay._hoverRect;
        overlay._showHover(null);
        // The AOI fade is sampled by the overlay's energy timeline (a
        // 300ms linear alpha), not a Clutter transition, so no fade can start before allocation.
        const fadeStart = overlay._energyElapsed();
        overlay._showHover(hoverRect);
        const animated = St.Settings.get().enable_animations;
        check('magic-pointer-selection: hover fade starts clear on the overlay clock', overlay._hover.visible &&
            overlay._hover.opacity === (animated ? 0 : 255) && overlay._hoverAlphaFrom === 0 && overlay._hoverAlphaTo === 1 &&
            overlay._hoverAlphaDelay === 0 && overlay._hoverAlphaStarted >= fadeStart &&
            !overlay._hover.get_transition('opacity') && !!overlay._energyTimeline?.is_playing() === animated,
        {opacity: overlay._hover.opacity, from: overlay._hoverAlphaFrom, to: overlay._hoverAlphaTo,
            delay: overlay._hoverAlphaDelay, playing: overlay._energyTimeline?.is_playing()});
        const fadeSteps = new Set();
        await until('hover fade completes', () => {
            fadeSteps.add(overlay._hover.opacity);
            return overlay._hover.opacity === 255;
        }, () => ({opacity: overlay._hover.opacity}));
        const fadeMs = overlay._energyElapsed() - fadeStart;
        // Polled every 30ms: a 300ms ramp shows intermediate values. Allow one frame early: the
        // energy timeline's first tick can jump (steps [0, 113, 141, ...]), measuring 282-284 ms.
        check('magic-pointer-selection: hover fade is 300ms', !animated ||
            fadeMs >= 280 && fadeMs < 700 && [...fadeSteps].some(opacity => opacity > 0 && opacity < 255),
        {expected: 300, fadeMs: Math.round(fadeMs), steps: [...fadeSteps]});
        const hintX = Math.max(16 * scale, Math.min(tx + 1 - monitor.x + 10 * scale,
            monitor.width - overlay._hint.width - 16 * scale));
        const hintY = Math.max(16 * scale, Math.min(ty - monitor.y + 16 * scale,
            monitor.height - overlay._hint.height - 16 * scale));
        check('magic-pointer-selection: hint follows pointer with measured offsets',
            Math.abs(overlay._hint.x - hintX) <= 2 && Math.abs(overlay._hint.y - hintY) <= 2);
        const glow = overlay._sparkleGlow;
        const sparkle = overlay._sparkle;
        const center = actor => {
            const {x1, y1, x2, y2} = actor.allocation;
            return [(x1 + x2) / 2, (y1 + y2) / 2];
        };
        check('magic-pointer-selection: glow centers on the sparkle', glow?.visible &&
            glow.has_allocation() && sparkle?.has_allocation() &&
            center(glow).every((value, i) => Math.abs(value - center(sparkle)[i]) <= 1));
        const pointingLayers = overlay._root.get_children();
        const glowLayer = pointingLayers.indexOf(glow);
        check('magic-pointer-selection: glow layers between scrim and hint',
            glowLayer > pointingLayers.indexOf(overlay._scrim) && glowLayer < pointingLayers.indexOf(overlay._hint));
        check('magic-pointer-selection: cutout has padding and shares frozen texture',
            overlay._cutout.source === overlay._background && overlay._hover.width === overlay._hoverRect.width + 16 * scale &&
            overlay._hover.height === overlay._hoverRect.height + 16 * scale);
        check('magic-pointer-selection: helper running', !!overlay._helper);
        const item = overlay._windowAt(tx, ty);
        check('magic-pointer-selection: zero Qt extents rejected',
            overlay._mapElement(item, {x: 0, y: 0, width: 0, height: 0}) === null);
        check('magic-pointer-selection: oversized extents rejected',
            overlay._mapElement(item, {x: 0, y: 0, width: frame.width * 2, height: frame.height * 2}) === null);
        check('magic-pointer-selection: fallback is window frame', item.frame.width === frame.width &&
            item.frame.height === frame.height);
        const elementRect = overlay._elementRect;
        const elementItem = overlay._elementItem;
        const visionRect = overlay._visionRect;
        const hoverItem = overlay._hoverItem;
        try {
            const larger = {x: tx - 20 * scale, y: ty - 20 * scale, width: 40 * scale, height: 40 * scale};
            overlay._elementItem = item;
            for (const [width, height] of [[8, 32], [32, 8]]) {
                const small = {x: tx - width * scale / 2, y: ty - height * scale / 2,
                    width: width * scale, height: height * scale};
                overlay._elementRect = small;
                overlay._visionRect = larger;
                overlay._updateHover();
                check(`magic-pointer-selection: small AT-SPI ${width}x${height} falls back to larger vision box`,
                    overlay._hoverRect?.width === larger.width && overlay._hoverRect?.height === larger.height);
                overlay._elementRect = larger;
                overlay._visionRect = small;
                overlay._updateHover();
                check(`magic-pointer-selection: small vision ${width}x${height} falls back to larger AT-SPI box`,
                    overlay._hoverRect?.width === larger.width && overlay._hoverRect?.height === larger.height);
                overlay._elementRect = small;
                overlay._updateHover();
                check(`magic-pointer-selection: small candidates ${width}x${height} fall back to delayed window`,
                    overlay._hoverDelayRect === item.frame && !overlay._hoverRect);
            }
            overlay._elementRect = larger;
            overlay._visionRect = null;
            overlay._updateHover();
            const highlighted = overlay._hover.visible && !!overlay._hoverRect && !overlay._hoverDelayRect;
            overlay._hoverItem = null;
            overlay._updateHover();
            // Rev G fades the cleared AOI out over 300ms, then hides it.
            const cleared = !overlay._hoverRect && !overlay._hoverDelayRect && overlay._hoverAlphaTo === 0;
            await until('empty desktop hover fades out', () => !overlay._hover.visible,
                () => ({opacity: overlay._hover.opacity, rect: overlay._hoverRect}));
            check('magic-pointer-selection: empty desktop clears highlighted target and selection rect',
                highlighted && cleared && !overlay._hover.visible && !overlay._hoverRect && !overlay._hoverDelayRect,
            {highlighted, cleared});
        } finally {
            overlay._elementRect = elementRect;
            overlay._elementItem = elementItem;
            overlay._visionRect = visionRect;
            overlay._hoverItem = hoverItem;
            overlay._updateHover();
        }
        const burstDeadline = adjustAnimationTime(motionTime(33)) + adjustAnimationTime(motionTime(667)) + 300;
        const untilBurstDeadline = Math.ceil(burstDeadline - (now() - openedAt) / 1000);
        if (untilBurstDeadline > 0)
            await wait(untilBurstDeadline);
        check('magic-pointer-selection: opening burst is removed by its animation deadline',
            (!animated || !!openingBurst) && !overlay._sparkleBurst && !overlay._sparkleBurstTimeline &&
            !overlay._root.get_children().includes(openingBurst));
        await overlay._select({x: tx, y: ty, width: 32 * scale, height: 8 * scale}, false, {x: tx, y: ty}, true);
        check('magic-pointer-selection: too-small drag is ignored', overlay._selections.length === 0);
        await button(true);
        await button(false);
        await until('click selects and encodes PNG', () => overlay._selections.length === 1 &&
            !!overlay._selections[0].bytes);
        await until('prompt and thumbnails allocated', () => overlay._prompt?.has_allocation() &&
            overlay._thumbnails.get_children().every(actor => actor.has_allocation()));
        await wait(320);
        check('magic-pointer-selection: first click prompt lifts scrim and hides hint',
            overlay._scrim.opacity === 0 && !overlay._hint.visible);
        check('magic-pointer-selection: opening the prompt hides the glow',
            overlay._prompt.visible && glow?.visible === false);
        check('magic-pointer-selection: prompt keeps system cursor', magicPointerUsesSystemCursor(overlay));
        const expectedX = Math.max(16 * scale, Math.min(tx - overlay._monitor.x + 20 * scale,
            overlay._monitor.width - overlay._prompt.width - 16 * scale));
        check('magic-pointer-selection: prompt anchors to click x', Math.abs(overlay._prompt.x - expectedX) <= 2,
            {actual: overlay._prompt.x, expectedX});
        check('magic-pointer-selection: chips stay below card and fit monitor',
            overlay._chips.y >= overlay._card.height && overlay._prompt.y + overlay._prompt.height <= overlay._monitor.height - 16 * scale + 1);
        check('magic-pointer-selection: local single-selection chips', overlay._chips.get_children()
            .map(actor => actor.accessible_name).join('|') === 'What is this?|Explain this|Find similar');
        if (mode === 'shots') {
            await shot(`mp-prompt-${overlay._provider.id}`, overlay._root, 0);
            await shot(`mp-chips-${overlay._provider.id}`, overlay._prompt, 0);
        }
        const selection = overlay._selections[0];
        const stream = Gio.MemoryInputStream.new_from_bytes(selection.bytes);
        const decoded = GdkPixbuf.Pixbuf.new_from_stream(stream, null);
        stream.close(null);
        check('magic-pointer-selection: PNG crop dimensions', decoded.width === selection.pixbuf.width &&
            decoded.height === selection.pixbuf.height && decoded.width < overlay._capture.width);
        check('magic-pointer-selection: prompt within 16px edges', overlay._prompt.x >= 16 * scale &&
            overlay._prompt.y >= 16 * scale && overlay._prompt.x + overlay._prompt.width <= overlay._monitor.width - 16 * scale + 1);
        check('magic-pointer-selection: content width 320 to 560', overlay._prompt.width >= 320 * scale &&
            overlay._prompt.width <= 560 * scale);
        check('magic-pointer-selection: 80px thumbnails', overlay._thumbnails.get_children().every(actor =>
            actor.width === 80 * scale && actor.height === 80 * scale));
        const sample = GdkPixbuf.Pixbuf.new(GdkPixbuf.Colorspace.RGB, false, 8, 80, 80);
        sample.fill(0x557733ff);
        const setData = St.ImageContent.prototype.set_data;
        let uploaded = null;
        let thumbnail = null;
        St.ImageContent.prototype.set_data = function (context, pixels, format, width, height, stride) {
            uploaded = {pixels, width, height, stride};
            return setData.call(this, context, pixels, format, width, height, stride);
        };
        try {
            thumbnail = overlay._image(sample, 80, 80, 16);
        } finally {
            St.ImageContent.prototype.set_data = setData;
            thumbnail?.destroy();
        }
        check('magic-pointer-selection: uploaded thumbnail corners transparent', uploaded &&
            uploaded.width === 80 && uploaded.height === 80 &&
            [[0, 0], [79, 0], [0, 79], [79, 79]].every(([x, y]) =>
                uploaded.pixels[y * uploaded.stride + x * 4 + 3] === 0));
        check('magic-pointer-selection: uploaded thumbnail center opaque',
            uploaded.pixels[40 * uploaded.stride + 40 * 4 + 3] === 255);
        await move(tx + 2, ty);
        await button(true);
        check('magic-pointer-selection: outside press hides prompt and keeps system cursor',
            !overlay._prompt.visible && !!overlay._drag && !overlay._adding &&
            magicPointerUsesSystemCursor(overlay));
        await button(false);
        await until('outside click replaces selection and reopens prompt', () => overlay._selections.length === 1 &&
            !!overlay._selections[0].bytes && overlay._prompt.visible);
        check('magic-pointer-selection: prompt after outside click keeps system cursor', magicPointerUsesSystemCursor(overlay));
        key(Clutter.KEY_Control_L, true);
        await move(tx + 2, ty);
        await button(true);
        await button(false);
        key(Clutter.KEY_Control_L, false);
        await until('Ctrl-click adds', () => overlay._selections.length === 2);
        await wait(160);
        check('magic-pointer-selection: multi selection stays dim', overlay._scrim.opacity === 255);
        check('magic-pointer-selection: comparison chips', overlay._chips.get_children()
            .map(actor => actor.accessible_name).join('|') === 'Compare these|What are the differences?|Help me choose');
        clickNamed('Add selection');
        check('magic-pointer-selection: adding keeps system cursor during prompt fade',
            overlay._adding && magicPointerUsesSystemCursor(overlay));
        await until('add fades prompt and shows fan', () => overlay._adding && !overlay._prompt.visible && overlay._fan.visible);
        await wait(120);
        check('magic-pointer-selection: add restores scrim', overlay._scrim.opacity === 255);
        check('magic-pointer-selection: measured fan with two cached thumbnails', overlay._fan.width === 72 * scale &&
            overlay._fan.height === 60 * scale && overlay._fan.get_n_children() === 2 && !overlay._hint.visible,
        {width: overlay._fan.width, height: overlay._fan.height, thumbnails: overlay._fan.get_n_children(),
            hintVisible: overlay._hint.visible});
        const layers = overlay._root.get_children();
        const fanLayer = layers.indexOf(overlay._fan);
        check('magic-pointer-selection: fan stays above prompt and highlight',
            [overlay._prompt, overlay._hover, ...overlay._selectionRings].every(actor =>
                layers.includes(actor) && layers.indexOf(actor) < fanLayer) &&
            (!overlay._sparkle || layers.indexOf(overlay._sparkle) > fanLayer));
        if (mode === 'shots')
            await shot(`mp-fan-${overlay._provider.id}`, overlay._root, 0);
        const start = {x: frame.x + 20 * scale, y: frame.y + 60 * scale};
        await move(start.x, start.y);
        check('magic-pointer-selection: fan follows pointer with measured offsets',
            Math.abs(overlay._fan.x - (start.x - monitor.x + 16 * scale)) <= 1 &&
            Math.abs(overlay._fan.y - (start.y - monitor.y + 26 * scale)) <= 1);
        await button(true);
        await move(start.x + 120 * scale, start.y + 80 * scale);
        check('magic-pointer-selection: live drag keeps system cursor and immediate cutout',
            magicPointerUsesSystemCursor(overlay) && overlay._hover.opacity === 255,
        {cursorType: overlay._root.get_cursor_type(),
            cutoutOpacity: overlay._hover.opacity, scrimOpacity: overlay._scrim.opacity});
        await magicPointerUntil(check, 'magic-pointer-selection: live drag restores scrim', () => overlay._scrim.opacity === 255,
            () => ({opacity: overlay._scrim.opacity, elapsed: overlay._scrim.get_transition('opacity')?.get_elapsed_time()}), 300);
        await wait(400);
        const dragRect = {x: start.x, y: start.y, width: 120 * scale, height: 80 * scale};
        check('magic-pointer-selection: holding drag for 400ms keeps opaque drag rectangle',
            overlay._drag?.moved && overlay._hover.visible && overlay._hover.opacity === 255 &&
            ['x', 'y', 'width', 'height'].every(key => Math.abs((overlay._hoverRect?.[key] ?? NaN) - dragRect[key]) <= 1),
        {rect: overlay._hoverRect, expected: dragRect, cutoutOpacity: overlay._hover.opacity});
        await button(false);
        await until('drag adds rectangle', () => overlay._selections.length === 3 &&
            !!overlay._selections[2].bytes);
        check('magic-pointer-selection: drag prompt stays dim', overlay._scrim.opacity === 255);
        check('magic-pointer-selection: drag completion keeps system cursor for prompt', magicPointerUsesSystemCursor(overlay));
        check('magic-pointer-selection: exact drag rectangle',
            Math.abs(overlay._selections[2].rect.width - 120 * scale) <= 1 &&
            Math.abs(overlay._selections[2].rect.height - 80 * scale) <= 1,
            {rect: overlay._selections[2].rect, scale});
        if (mode === 'shots')
            await shot('magic-pointer-selection', overlay._root, 0);
        await until('entry focused before collapse', () => overlay._entry.clutter_text.has_key_focus());
        overlay._entry.set_text('Keep this draft');
        clickNamed('Collapse and save');
        check('magic-pointer-selection: collapse resets cursor type and retains draft', !overlay._root &&
            cursorReleased() &&
            overlay._draft.selections.length === 3 && overlay._draft.text === 'Keep this draft');
        feature.toggle();
        await until('draft prompt reopens', () => !!overlay._prompt?.visible && overlay._selections.length === 3);
        check('magic-pointer-selection: collapsed text restored', overlay._entry.get_text() === 'Keep this draft');
        check('magic-pointer-selection: reopened prompt uses real cursor',
            magicPointerUsesSystemCursor(overlay));
        for (let i = 0; i < 11; i++)
            await overlay._select({x: tx, y: ty, width: 20 * scale, height: 20 * scale}, true);
        await until('ten selections encoded', () => overlay._selections.length === 10 &&
            overlay._selections.every(entry => !!entry.bytes));
        check('magic-pointer-selection: thumbnail limit', overlay._thumbnails.get_n_children() === 11);
        key(Clutter.KEY_Escape, true);
        key(Clutter.KEY_Escape, false);
        await until('Escape releases modal and bytes', () => !feature._active && !overlay._root &&
            !overlay._capture && !overlay._helper && cursorReleased() && !overlay._draft && Main.modalCount === modalCount);
        const {WebWindowPlacement} = await import(`file://${ext.path}/lib/webWindowPlacement.js`);
        const {isHiddenPlayerWindow} = await import(`file://${ext.path}/lib/hiddenWindows.js`);
        const windows = overlay._assistantWindows;
        magicPointerPlacementReservations(windows, check, WebWindowPlacement, isHiddenPlayerWindow);
        // A GTK fixture exercises Chromium's PID placement without starting a browser.
        const placementHelper = {engine: 'chromium', placementWindows: new WeakMap()};
        const placementProvider = {id: 'probe-assistant', name: 'Unrelated title'};
        const expectedPlacement = {monitor: monitor.index, ...windows._webWindowRect(monitor)};
        windows._watchWebWindow(placementProvider, placementHelper, undefined, expectedPlacement);
        placementFrames = magicPointerPlacementFrames(placementHelper);
        GLib.unlink(`${out}/mp-window-placement.json.title`);
        placementChild = Gio.Subprocess.new(['gjs', '-m', `${ext.path}/tools/probe/magic-pointer-window.js`,
            `${out}/mp-window-placement.json`, 'web-window-delayed'], Gio.SubprocessFlags.NONE);
        // The CDP browser pid deliberately arrives only after the first visible frame.
        placementHelper.processPid = Number(placementChild.get_identifier());
        let assistantWindow;
        await until('new assistant window mapped before page report', () => {
            assistantWindow = global.get_window_actors().map(actor => actor.meta_window)
                .find(candidate => candidate.get_pid() === placementHelper.processPid && !candidate.get_transient_for());
            return assistantWindow && windows._webPlacements.get(placementProvider.id).candidates.get(assistantWindow)?.mapped;
        });
        check('magic-pointer-selection: Chromium window waits for provider page report',
            !windows._chromiumWindows.has(placementProvider.id) && !windows._webPlacements.get(placementProvider.id).selected);
        const nearPlacement = rect => rect && ['x', 'y', 'width', 'height'].every(key =>
            Math.abs(rect[key] - expectedPlacement[key]) <= 1);
        await until('assistant first visible frame before CDP', () => placementFrames.frames.get(assistantWindow)?.firstFrame);
        const firstFrame = placementFrames.frames.get(assistantWindow);
        check('magic-pointer-selection: first visible frame already has placement rect without CDP or title',
            nearPlacement(firstFrame.firstFrame) && (nearPlacement(firstFrame.mapRect) || firstFrame.mapOpacity === 0) &&
            !placementHelper.pid && assistantWindow.get_title() === 'Probe loading', {map: firstFrame.mapRect, opacity: firstFrame.mapOpacity,
                first: firstFrame.firstFrame, expected: expectedPlacement});
        placementHelper.pid = placementHelper.processPid;
        windows._webPlacements.get(placementProvider.id).page('Probe assistant — Glint');
        GLib.file_set_contents(`${out}/mp-window-placement.json.title`, 'title');
        await until('new assistant window placed after page report', () => !windows._webPlacements.has(placementProvider.id));
        await until('assistant window activated', () => global.display.focus_window === assistantWindow);
        const work = global.workspace_manager.get_active_workspace().get_work_area_for_monitor(monitor.index);
        await until('assistant resize acknowledged', () => {
            const rect = assistantWindow.get_frame_rect();
            return Math.abs(rect.x + rect.width - (work.x + work.width - 16 * scale)) <= 2 &&
                Math.abs(rect.y + rect.height - (work.y + work.height - 16 * scale)) <= 2 &&
                rect.height <= work.height * 0.9 + 2;
        });
        const placed = assistantWindow.get_frame_rect();
        check('magic-pointer-selection: assistant at right above taskbar, at most 90 percent tall',
            Math.abs(placed.x + placed.width - (work.x + work.width - 16 * scale)) <= 2 &&
            Math.abs(placed.y + placed.height - (work.y + work.height - 16 * scale)) <= 2 &&
            placed.height <= work.height * 0.9 + 2);
        await wait(200);
        check('magic-pointer-selection: title/CDP selection never moves an already visible window', firstFrame.visibleMoves === 0);
        placementFrames.stop();
        placementFrames = null;
        assistantWindow.move_frame(true, work.x + 40, work.y + 40);
        await wait(160);
        windows._watchWebWindow(placementProvider, placementHelper, undefined, expectedPlacement);
        const moved = assistantWindow.get_frame_rect();
        check('magic-pointer-selection: PID window is reused without title matching or another watch',
            windows._chromiumWindows.get(placementProvider.id)?.window === assistantWindow &&
            !windows._webPlacements.has(placementProvider.id) && global.display.focus_window === assistantWindow &&
            moved.x === work.x + 40 && moved.y === work.y + 40);
        placementChild.force_exit();
        await new Promise(resolve => placementChild.wait_async(null, (source, result) => {
            source.wait_finish(result);
            resolve();
        }));
        await until('assistant fixture unmanaged', () => !global.get_window_actors().some(actor => actor.meta_window === assistantWindow));
        check('magic-pointer-selection: unmanaged clears the provider window', !windows._chromiumWindows.has(placementProvider.id));
        placementChild = null;
        delete placementHelper.pid;
        windows._watchWebWindow(placementProvider, placementHelper, undefined, expectedPlacement);
        placementFrames = magicPointerPlacementFrames(placementHelper);
        const startupReport = `${out}/mp-window-startup.json`;
        GLib.unlink(`${startupReport}.page`);
        placementChild = Gio.Subprocess.new(['gjs', '-m', `${ext.path}/tools/probe/magic-pointer-window.js`,
            startupReport, 'web-window-startup'], Gio.SubprocessFlags.NONE);
        placementHelper.pid = Number(placementChild.get_identifier());
        placementHelper.processPid = placementHelper.pid;
        let startupWindow;
        await until('startup fixture maps before provider page report', () => {
            startupWindow = global.get_window_actors().map(actor => actor.meta_window)
                .find(candidate => candidate.get_title() === 'Probe browser startup');
            return startupWindow && windows._webPlacements.get(placementProvider.id).candidates.get(startupWindow)?.mapped;
        });
        await wait(160);
        const startupRect = startupWindow.get_frame_rect();
        windows._webPlacements.get(placementProvider.id).startup('Probe browser startup');
        windows._webPlacements.get(placementProvider.id).page('Probe assistant — Glint');
        check('magic-pointer-selection: mapped startup is not selected by page report',
            !windows._webPlacements.get(placementProvider.id).selected && !windows._chromiumWindows.has(placementProvider.id));
        GLib.file_set_contents(`${startupReport}.page`, 'open');
        await until('later provider window placed and remembered while startup stays mapped', () => {
            assistantWindow = windows._chromiumWindows.get(placementProvider.id)?.window;
            return assistantWindow?.get_title() === 'Probe assistant — Glint' &&
                !windows._webPlacements.has(placementProvider.id) && global.display.focus_window === assistantWindow;
        });
        const startupAfter = startupWindow.get_frame_rect();
        check('magic-pointer-selection: startup stays mapped at its early placement rect',
            startupWindow.get_compositor_private()?.mapped &&
            ['x', 'y', 'width', 'height'].every(key => startupAfter[key] === startupRect[key]));
        await until('later provider resize acknowledged', () => {
            const rect = assistantWindow.get_frame_rect();
            return Math.abs(rect.x + rect.width - (work.x + work.width - 16 * scale)) <= 2 &&
                Math.abs(rect.y + rect.height - (work.y + work.height - 16 * scale)) <= 2;
        });
        await until('startup and later provider have first visible frames', () =>
            placementFrames.frames.get(startupWindow)?.firstFrame && placementFrames.frames.get(assistantWindow)?.firstFrame);
        check('magic-pointer-selection: startup and later provider start at placement without a visible jump',
            [startupWindow, assistantWindow].every(window => {
                const entry = placementFrames.frames.get(window);
                return nearPlacement(entry.firstFrame) && entry.visibleMoves === 0;
            }));
        placementFrames.stop();
        placementFrames = null;
        placementChild.force_exit();
        await new Promise(resolve => placementChild.wait_async(null, (source, result) => {
            source.wait_finish(result);
            resolve();
        }));
        await until('startup and provider fixtures unmanaged', () => !global.get_window_actors().some(actor =>
            actor.meta_window === startupWindow || actor.meta_window === assistantWindow));
        placementChild = null;
        const open = overlay.open;
        let captureFinished = false;
        overlay.open = async function (...args) {
            try {
                return await open.apply(this, args);
            } finally {
                captureFinished = true;
            }
        };
        try {
            feature.toggle();
            feature.toggle();
            await until('canceled capture completes', () => captureFinished);
            check('magic-pointer-selection: canceled capture stays closed', !overlay._root && !feature._active,
                {root: !!overlay._root, active: feature._active, captureFinished});
        } finally {
            overlay.open = open;
        }
        const composite = Shell.Screenshot.composite_to_stream;
        let releasePixels = null;
        Shell.Screenshot.composite_to_stream = async function (...args) {
            const pixbuf = await composite.apply(this, args);
            await new Promise(resolve => releasePixels = resolve);
            return pixbuf;
        };
        try {
            feature.toggle();
            await until('deferred capture in flight', () => !!releasePixels);
            const cancelledPixels = overlay._capturePromise;
            const waitingSelection = overlay._select({x: tx, y: ty, width: 20 * scale, height: 20 * scale});
            feature.toggle();
            await waitingSelection;
            check('magic-pointer-selection: close releases pixel waiters', await cancelledPixels === null &&
                !overlay._capturePromise && !overlay._capturePaint && !overlay._captureIdle && !overlay._background &&
                overlay._selections.length === 0);
            Shell.Screenshot.composite_to_stream = composite;
            feature.toggle();
            await until('new overlay has its own pixels', () => !!overlay._capture && !!overlay._visionBytes);
            const freshCapture = overlay._capture;
            const freshBytes = overlay._visionBytes;
            releasePixels();
            releasePixels = null;
            await wait(40);
            check('magic-pointer-selection: late pixels cannot overwrite reopened overlay',
                overlay._capture === freshCapture && overlay._visionBytes === freshBytes && feature._active);
            feature.toggle();
        } finally {
            Shell.Screenshot.composite_to_stream = composite;
            releasePixels?.();
            feature._setActive(false);
        }
        const desktop = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        const savedAnimations = desktop.get_value('enable-animations');
        const startBurst = overlay._startSparkleBurst;
        let burstStarts = 0;
        overlay._startSparkleBurst = function (...args) {
            burstStarts++;
            return startBurst.apply(this, args);
        };
        try {
            desktop.set_boolean('enable-animations', false);
            await until('animations disabled for static glow', () => !St.Settings.get().enable_animations);
            await move(tx, ty);
            feature.toggle();
            await until('static glow opens', () => overlay._sparkleGlow?.mapped);
            check('magic-pointer-selection: static glow has opacity 217 and creates no burst',
                Math.abs(overlay._sparkleGlow?.opacity - 217) <= 2 && burstStarts === 0 &&
                !overlay._sparkleBurst && !overlay._sparkleBurstTimeline);
        } finally {
            overlay._startSparkleBurst = startBurst;
            feature._setActive(false);
            desktop.set_value('enable-animations', savedAnimations);
        }
        await until('animation preference restored', () =>
            St.Settings.get().enable_animations === savedAnimations.get_boolean());
        feature.toggle();
        await until('reopens before disable', () => !!overlay._root);
        settings.set_boolean('magic-pointer-enabled', false);
        await until('disable destroys overlay and helper', () => !overlay._root && !overlay._helper &&
            !overlay._query && cursorReleased() && Main.modalCount === modalCount);
        settings.set_boolean('magic-pointer-enabled', true);
        await featureReady(ext, 'magic-pointer');
        feature = ext.stateObj._features.get('magic-pointer');
        overlay = feature._overlay;
        feature.toggle();
        await until('reopens before locking', () => !!overlay._root);
        Main.sessionMode.pushMode('unlock-dialog');
        try {
            check('magic-pointer-selection: lock tears down capture and grab', !overlay._root &&
                !overlay._capture && !overlay._helper && cursorReleased() && Main.modalCount === modalCount);
        } finally {
            Main.sessionMode.popMode('unlock-dialog');
            await featureReady(ext);
        }
    } finally {
        placementFrames?.stop();
        placementChild?.force_exit();
        overlay?._windows?._stopWebPlacement('probe-assistant');
        overlay?.close(false);
        ext.stateObj._features.get('magic-pointer')?._setActive(false);
        for (const symbol of heldKeys)
            key(symbol, false);
        await release();
        settings.set_boolean('magic-pointer-setup-done', savedSetup);
        settings.set_boolean('magic-pointer-enabled', saved);
        if (savedActions)
            settings.set_value('glint-actions', savedActions);
        else
            settings.reset('glint-actions');
        await featureReady(ext);
        if (child) {
            const pid = Number(child.get_identifier());
            child.force_exit();
            await new Promise(resolve => child.wait_async(null, (source, result) => {
                source.wait_finish(result);
                resolve();
            }));
            await until('fixture unmanaged after cleanup', () =>
                !global.display.list_all_windows().some(window => window.get_pid() === pid));
        }
        pointer.run_dispose();
        keyboard.run_dispose();
        pointer = keyboard = null;
        await restoreScale?.();
    }
}

export {magicPointerActivation, magicPointerEnergy, magicPointerSelection};
