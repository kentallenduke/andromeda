import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GdkPixbuf from 'gi://GdkPixbuf';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';
import {adjustAnimationTime} from 'resource:///org/gnome/shell/misc/animationUtils.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as AppFavorites from 'resource:///org/gnome/shell/ui/appFavorites.js';
import {AppMenu} from 'resource:///org/gnome/shell/ui/appMenu.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {ControlsState} from 'resource:///org/gnome/shell/ui/overviewControls.js';
import {tapKey} from '../interactionPerf.js';
import {
    actorDiagnostic,
    aimTaskbarPress,
    allocatedBounds,
    bouncerKeyboardDevice,
    countStyleChanges,
    deskCountFixture,
    disableFeatures,
    drawerAboveTaskbar,
    featureReady,
    iconPlateRim,
    log,
    mode,
    motionPreferenceSettled,
    motionTime,
    out,
    paintFrame,
    poll,
    probeScale,
    readShellLogSince,
    readyTaskbarPressTarget,
    shellErrorsMatching,
    shellErrorsSince,
    shellLogOffset,
    shot,
    taskbarHover,
    taskbarInputReady,
    taskbarMove,
    taskbarPressTarget,
    unblurredSurface,
    wait,
    windowMotionDone,
} from '../common.js';

function minimizeMotionTiming(frames, terminalFrame) {
    // The WM hides/resets the actor on the terminal tick, before after-paint.
    // Include that observed tick rather than guessing one frame after the last
    // visible sample (which can be far from the endpoint on a stalled renderer).
    const samples = terminalFrame ? [...frames, terminalFrame] : frames;
    const gaps = samples.slice(1).map((frame, i) => frame.ms - samples[i].ms);
    const paintedGaps = frames.slice(1).map((frame, i) => frame.ms - frames[i].ms).sort((a, b) => a - b);
    const frameMs = paintedGaps[Math.floor(paintedGaps.length / 2)] ?? 17;
    const firstFrame = frames[0]?.ms ?? 0;
    return {firstFrame, active: terminalFrame ? terminalFrame.ms - firstFrame : null,
        frameMs, maxGap: Math.max(0, ...gaps)};
}

async function iconPlateFixtures(ext, check) {
    const {classifyIcon, IconPlate} = await import(`file://${ext.path}/lib/iconPlate.js`);
    const fixtures = new Map();
    for (const shape of ['square', 'rounded square', 'transparent', 'circle', 'oval']) {
        const height = shape === 'oval' ? 24 : 48;
        const pixels = new Uint8Array(48 * height * 4);
        for (let y = 0; y < height; y++) {
            for (let x = 0; x < 48; x++) {
                const i = (y * 48 + x) * 4;
                pixels[i] = 66;
                pixels[i + 1] = 133;
                pixels[i + 2] = 171;
                pixels[i + 3] = shape === 'square' || (shape === 'rounded square'
                    ? (x + 0.5 - Math.clamp(x + 0.5, 10, 38)) ** 2 +
                        (y + 0.5 - Math.clamp(y + 0.5, 10, 38)) ** 2 <= 10 ** 2
                    : shape === 'circle' || shape === 'oval'
                        ? (x + 0.5 - 24) ** 2 + ((y + 0.5 - height / 2) * 48 / height) ** 2 <= 23 ** 2
                        : x >= 4 && x < 44 && y >= 18 && y < 30) ? 255 : 0;
            }
        }
        const pixbuf = GdkPixbuf.Pixbuf.new_from_bytes(new GLib.Bytes(pixels),
            GdkPixbuf.Colorspace.RGB, true, 8, 48, height, 48 * 4);
        fixtures.set(shape, pixbuf);
        check(`icon plates: ${shape} fixture classifies as ${shape === 'circle' ? 'full' : 'plate'}`,
            classifyIcon(pixbuf) === (shape === 'circle' ? 'full' : 'plate'));
    }
    // One request shared across sizes; no lookup during construction. Destroy a
    // subscriber before completion and make sure it never receives the result.
    const descriptor = Object.getOwnPropertyDescriptor(St.IconTheme.prototype, 'lookup_by_gicon');
    const original = St.IconTheme.prototype.lookup_by_gicon;
    let gicon = new Gio.ThemedIcon({name: 'andromeda-probe-shared-plate'});
    const app = {create_icon_texture: size => new St.Widget({width: size, height: size}),
        get_app_info: () => ({get_icon: () => gicon})};
    let lookups = 0, loads = 0, complete = null, cancelled = null, stale = 0;
    let decodeFails = true;
    const views = [];
    St.IconTheme.prototype.lookup_by_gicon = function (icon, ...args) {
        if (!icon.equal(gicon))
            return original.call(this, icon, ...args);
        lookups++;
        return {
            load_icon_async(cancellable, callback) {
                loads++;
                cancelled = cancellable;
                complete = () => callback(null, null);
            },
            load_icon_finish() {
                if (decodeFails)
                    throw new Error('probe decode failure');
                return fixtures.get('circle');
            },
        };
    };
    try {
        const first = new IconPlate(app, 40), second = new IconPlate(app, 44);
        views.push(first, second);
        check('icon plates: constructing taskbar and drawer views does no synchronous lookup/load',
            lookups === 0 && loads === 0);
        await poll(() => !!complete);
        check('icon plates: sizes share one asynchronous analysis', lookups === 1 && loads === 1);
        first.setKind = () => stale++;
        first.destroy();
        views.shift();
        complete();
        check('icon plates: decode failure gives plate and never touches destroyed subscriber',
            second.kind === 'plate' && second._plate.visible && stale === 0);
        const third = new IconPlate(app, 40);
        views.push(third);
        await wait(50);
        check('icon plates: failed analysis is cached by gicon across sizes',
            lookups === 1 && loads === 1 && third.kind === 'plate');
        const textureCache = St.TextureCache.get_default();
        decodeFails = false;
        complete = null;
        textureCache.emit('icon-theme-changed');
        check('icon plates: theme signal does no synchronous lookup/load', lookups === 1 && loads === 1);
        await poll(() => !!complete);
        complete();
        check('icon plates: theme change clears cached analysis and reclassifies every live view',
            lookups === 2 && loads === 2 && second.kind === 'full' && third.kind === 'full' &&
            !second._plate.visible && !third._plate.visible && stale === 0);
        complete = null;
        textureCache.emit('icon-theme-changed');
        check('icon plates: theme signal preserves live views while queuing analysis',
            second.kind === 'full' && third.kind === 'full' && !second._plate.visible && !third._plate.visible &&
            lookups === 2 && loads === 2);
        await poll(() => !!complete);
        const oldComplete = complete, oldCancelled = cancelled;
        complete = null;
        textureCache.emit('icon-theme-changed');
        await poll(() => !!complete);
        oldComplete();
        check('icon plates: another theme change cancels pending analysis and ignores its late result',
            oldCancelled.is_cancelled() && lookups === 4 && loads === 4 &&
            second.kind === 'full' && third.kind === 'full' && !second._plate.visible && !third._plate.visible && stale === 0);
        decodeFails = true;
        complete();
        check('icon plates: failed theme requeue leaves every live view on a plate',
            second.kind === 'plate' && third.kind === 'plate' && second._plate.visible && third._plate.visible);
        // A new key must cancel an outstanding load once its last view dies.
        gicon = new Gio.ThemedIcon({name: 'andromeda-probe-cancelled-plate'});
        complete = null;
        const last = new IconPlate(app, 44);
        views.push(last);
        await poll(() => !!complete);
        last.setKind = () => stale++;
        last.destroy();
        views.pop();
        complete();
        check('icon plates: last subscriber cancels load and ignores late completion',
            cancelled.is_cancelled() && stale === 0);
    } finally {
        for (const view of views)
            view.destroy();
        if (descriptor)
            Object.defineProperty(St.IconTheme.prototype, 'lookup_by_gicon', descriptor);
        else
            delete St.IconTheme.prototype.lookup_by_gicon;
    }
}

async function taskbarSquareTop(check, feature, scale, scheme) {
    const area = bar => {
        const {x, y, width, height} = Main.layoutManager.getWorkAreaForMonitor(bar.monitorIndex);
        return [x, y, width, height];
    };
    const areas = feature._bars.map(area);
    for (const bar of feature._bars) {
        const monitor = Main.layoutManager.monitors[bar.monitorIndex];
        const size = 16 * scale;
        const marker = new St.Widget({x: monitor.x, y: bar.y - size, width: monitor.width, height: size,
            reactive: true, style: 'background-color: #ff00ff;'});
        Main.uiGroup.insert_child_below(marker, bar);
        try {
            await paintFrame();
            const children = bar._background.get_children();
            check(`taskbar rev9: ${scheme} monitor ${bar.monitorIndex} no corner actors`,
                children.every(child => [bar._menuAnchor, bar._surface, bar._surface.get_parent()].includes(child)),
            {children: children.map(child => child.get_style_class_name?.() ?? child.constructor.name)});
            check(`taskbar rev9: ${scheme} monitor ${bar.monitorIndex} input stops at the bar`,
                [monitor.x + 2 * scale, monitor.x + monitor.width - 2 * scale].every(x =>
                    global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, x, bar.y - 2 * scale) === marker));
            const name = `taskbar-square-top-${scheme}-monitor-${bar.monitorIndex}`;
            const file = Gio.File.new_for_path(`${out}/${name}.png`);
            const stream = file.replace(null, false, Gio.FileCreateFlags.NONE, null);
            try {
                await new Shell.Screenshot().screenshot_area(monitor.x, monitor.y, monitor.width, monitor.height, stream);
            } finally {
                stream.close(null);
            }
            const image = GdkPixbuf.Pixbuf.new_from_file(file.get_path());
            const pixels = image.get_pixels();
            const pixelScale = image.width / monitor.width;
            const pixel = (x, y) => {
                const offset = Math.floor((y - monitor.y) * pixelScale) * image.rowstride +
                    Math.floor((x - monitor.x) * pixelScale) * image.n_channels;
                return [...pixels.slice(offset, offset + 3)];
            };
            const color = bar._surface.get_theme_node().get_background_color();
            const expected = [color.red, color.green, color.blue];
            const near = (a, b) => a.every((value, channel) => Math.abs(value - b[channel]) <= 3);
            for (const right of [false, true]) {
                const edge = monitor.x + (right ? monitor.width : 0);
                const sign = right ? -1 : 1;
                // Sample above the one logical pixel seam that still covers client rounding.
                check(`taskbar rev9: ${scheme} monitor ${bar.monitorIndex} ${right ? 'right' : 'left'} pixels above bar differ from surface`,
                    near(pixel(edge + sign * scale, bar.y - 2 * scale), [255, 0, 255]) &&
                    !near(pixel(edge + sign * scale, bar.y - 2 * scale), expected) &&
                    near(pixel(edge + sign * scale, bar.y + scale), expected));
            }
        } finally {
            marker.destroy();
        }
    }
    check(`taskbar rev9: ${scheme} square bar keeps 56px struts and input rectangle`, feature._bars.every((bar, i) =>
        // The one surface reaches a logical pixel above the bar to cover client rounding.
        bar.height === 56 * scale && bar._surface.height === 56 * scale + 1 && bar._surface.y === -1 &&
        JSON.stringify(area(bar)) === JSON.stringify(areas[i]) &&
        Main.layoutManager._trackedActors.some(data => data.actor === bar && data.affectsStruts)));
    if (mode === 'shots')
        await shot('taskbar-square-top', feature._bars[Main.layoutManager.primaryIndex], 16 * scale);
}

async function taskbarMaximizedSeam(ext, check, bar, window, scheme) {
    const monitor = Main.layoutManager.monitors[bar.monitorIndex];
    const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
    const area = Main.layoutManager.getWorkAreaForMonitor(bar.monitorIndex);
    // A real maximized client over a contrasting wallpaper exposes rounding gaps.
    const wallpaper = new St.Widget({x: monitor.x, y: monitor.y,
        width: monitor.width, height: monitor.height, style: 'background-color: #ff00ff;'});
    wallpaper.add_accessible_state(Atk.StateType.HORIZONTAL);
    Main.layoutManager._backgroundGroup.add_child(wallpaper);
    try {
        Main.activateWindow(window);
        check(`taskbar rev8: ${scheme} maximized fixture and always-show strut`, await poll(() =>
            window.is_maximized() && window.get_compositor_private()?.mapped &&
            global.display.focus_window === window && !bar._overlapId &&
            bar._alwaysShow && !bar._hidden && !bar.translation_y));
        await paintFrame();
        const picked = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE,
            monitor.x + monitor.width / 2, bar.y - 0.5);
        check(`taskbar rev8: ${scheme} one logical pixel cover follows surface and stays outside input`,
            bar._surface.y === -1 && bar._surface.height === 56 * scale + 1 &&
            bar._surface.width === monitor.width && !bar._surface.reactive && !bar._surface.can_focus &&
            !Main.layoutManager._trackedActors.some(data => data.actor === bar._surface) &&
            area.y + area.height === bar.y && bar.height === 56 * scale &&
            !!picked && !bar.contains(picked));
        const name = `taskbar-maximized-seam${scheme === 'prefer-dark' ? '' : '-light'}`;
        const file = Gio.File.new_for_path(`${out}/${name}.png`);
        const stream = file.replace(null, false, Gio.FileCreateFlags.NONE, null);
        try {
            await new Shell.Screenshot().screenshot_area(monitor.x, monitor.y, monitor.width, monitor.height, stream);
        } finally {
            stream.close(null);
        }
        const image = GdkPixbuf.Pixbuf.new_from_file(file.get_path());
        const bytes = image.get_pixels();
        const density = image.width / monitor.width;
        const edge = (bar.y - monitor.y) * density;
        const pixel = (x, y) => {
            const i = y * image.rowstride + x * image.n_channels;
            return [...bytes.slice(i, i + 3)];
        };
        const near = (a, b) => a.every((value, channel) => Math.abs(value - b[channel]) <= 4);
        const rows = [];
        for (let y = Math.floor(edge) - 3; y <= Math.ceil(edge) + 2; y++) {
            let unexpected = 0;
            for (let x = Math.ceil(16 * scale * density); x < image.width - 16 * scale * density; x++) {
                const rgb = pixel(x, y);
                const client = pixel(x, Math.floor(edge - 8 * scale * density));
                const surface = pixel(x, Math.ceil(edge + 2 * scale * density));
                if (!near(rgb, client) && !near(rgb, surface))
                    unexpected++;
            }
            rows.push({y, unexpected});
        }
        check(`taskbar rev8: ${scheme} top-edge rows contain only client or bar color`,
            rows.every(row => row.unexpected === 0), {density, edge, rows,
                monitorScale: global.display.get_monitor_scale(bar.monitorIndex)});
        const after = Main.layoutManager.getWorkAreaForMonitor(bar.monitorIndex);
        check(`taskbar rev8: ${scheme} seam leaves the work area unchanged`,
            ['x', 'y', 'width', 'height'].every(key => area[key] === after[key]));
    } finally {
        wallpaper.destroy();
    }
}

async function traceTaskbarIdlePaints(sample, passed) {
    const detailed = GLib.getenv('PROBE_TASKBAR_IDLE_TRACE') === '1';
    const stage = global.stage;
    const theme = detailed ? St.ThemeContext.get_for_stage(stage) : null;
    const observer = new GObject.Object();
    const actors = new Set();
    const frames = [];
    const samples = [];
    const changes = new Set();
    const properties = new Set(['allocation', 'content', 'mapped', 'visible', 'opacity', 'pseudo-class', 'text', 'width', 'height',
        'translation-x', 'translation-y', 'scale-x', 'scale-y']);
    const started = GLib.get_monotonic_time();
    const elapsed = () => (GLib.get_monotonic_time() - started) / 1000;
    const mark = (actor, event) => {
        if (changes.size >= 24)
            return;
        const name = item => item.name || item.style_class || item.constructor.name;
        const parent = actor.get_parent();
        changes.add(`${parent ? name(parent) + '/' : ''}${name(actor)} ${event}`);
    };
    const watch = actor => {
        if (actors.has(actor))
            return;
        actors.add(actor);
        actor.connectObject('destroy', () => actors.delete(actor),
            'queue-relayout', () => mark(actor, 'relayout'), observer);
        if (!detailed)
            return;
        actor.connectObject('child-added', (_actor, child) => watch(child),
            'resource-scale-changed', () => mark(actor, 'resource-scale'),
            'notify', (_actor, property) => {
                if (properties.has(property.name))
                    mark(actor, actor.get_transition(property.name) ? `${property.name} transition` : property.name);
                if (property.name === 'mapped' && actor.mapped)
                    actor.get_children().forEach(watch);
            }, observer);
        if (actor instanceof St.Widget)
            actor.connectObject('style-changed', () => mark(actor, 'style'), observer);
        if (actor.mapped)
            actor.get_children().forEach(watch);
    };
    let result;
    try {
        watch(stage);
        if (detailed) {
            theme.connectObject('changed', () => changes.add('St.ThemeContext changed'), observer);
        } else {
            // Include hidden top-level popups without watching every widget's properties.
            const group = Main.layoutManager.uiGroup;
            watch(group);
            group.get_children().forEach(watch);
            group.connectObject('child-added', (_group, child) => watch(child), observer);
        }
        stage.connectObject('paint-view', (_stage, _view, clip) => {
            const bounds = detailed ? clip?.get_extents() : null;
            frames.push({ms: elapsed(),
                clip: bounds ? [bounds.x, bounds.y, bounds.width, bounds.height] : null,
                changes: [...changes]});
            changes.clear();
            if (frames.length > 40)
                frames.shift();
        }, observer);
        result = await sample(() => samples.push(elapsed()));
        return result;
    } finally {
        for (const actor of actors)
            actor.disconnectObject(observer);
        theme?.disconnectObject(observer);
        if (detailed || !result || !passed(result))
            log(`taskbar: idle paint trace ${JSON.stringify({samples, frames})}`);
    }
}

async function taskbarIdleStageSample(clock) {
    const clockBefore = clock.text;
    const started = GLib.get_monotonic_time();
    const frameMs = [];
    let idleFrames = 0;
    let clockPainted = false;
    const id = global.stage.connect('after-paint', () => {
        idleFrames++;
        if (frameMs.length < 4)
            frameMs.push((GLib.get_monotonic_time() - started) / 1000);
        clockPainted ||= clock.text !== clockBefore;
    });
    try {
        await wait(2000);
        return {idleFrames, frameMs, clockPainted};
    } finally {
        global.stage.disconnect(id);
    }
}

async function taskbarDrag(ext, check, slide) {
    const name = slide ? 'taskbarDragSlide' : 'taskbarDragStill';
    if (GLib.getenv('GSETTINGS_BACKEND') !== 'keyfile')
        throw new Error(`${name}: requires the isolated settings backend`);
    const settings = ext.stateObj._settings;
    const keys = ['taskbar-always-show', 'taskbar-position'];
    const saved = keys.map(key => [key, settings.get_user_value(key)]);
    const favorites = global.settings.get_user_value('favorite-apps');
    const scale = Number(GLib.getenv('PROBE_SCALE') || 1);
    const restoreScale = Math.abs(global.display.get_monitor_scale(Main.layoutManager.primaryIndex) - scale) < 0.01
        ? null : await probeScale(check, scale);
    const seat = global.stage.context.get_backend().get_default_seat();
    const pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const keyboard = bouncerKeyboardDevice();
    const now = () => GLib.get_monotonic_time();
    const press = state => pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, state);
    const escape = () => {
        keyboard.notify_keyval(now(), Clutter.KEY_Escape, Clutter.KeyState.PRESSED);
        keyboard.notify_keyval(now(), Clutter.KEY_Escape, Clutter.KeyState.RELEASED);
    };
    const until = async (label, predicate) => {
        const ready = await poll(predicate, 6000, 20);
        check(label, ready);
        if (!ready)
            throw new Error(label);
    };
    const files = [];
    let feature, source, pressed = false;
    try {
        check(`${name}: requested monitor scale applied`,
            Math.abs(global.display.get_monitor_scale(Main.layoutManager.primaryIndex) - scale) < 0.01);
        const directory = Gio.File.new_for_path(`${GLib.get_user_data_dir()}/applications`);
        GLib.mkdir_with_parents(directory.get_path(), 0o755);
        const prefix = `andromeda-taskbar-drag-${GLib.uuid_string_random()}`;
        for (let i = 0; i < 3; i++) {
            const file = directory.get_child(`${prefix}-${i}.desktop`);
            GLib.file_set_contents(file.get_path(), `[Desktop Entry]\nType=Application\nName=Taskbar drag fixture ${i}\n` +
                'Exec=true\nIcon=utilities-terminal\n');
            files.push(file);
        }
        const ids = files.map(file => file.get_basename());
        await until(`${name}: fixture desktop entries installed`, () =>
            ids.every(id => Shell.AppSystem.get_default().lookup_app(id)));
        global.settings.set_strv('favorite-apps', ids);
        Main.overview.hide();
        ext.stateObj._features.get('app-drawer')?.close(false);
        Main.panel.statusArea.quickSettings.menu.close({animate: false});
        settings.set_boolean('taskbar-always-show', true);
        await featureReady(ext, 'taskbar');
        feature = ext.stateObj._features.get('taskbar');
        feature.closeMenus();
        await taskbarInputReady(check, name);
        await motionPreferenceSettled(ext);

        for (const edge of ['bottom', 'left']) {
            const label = `${name} ${edge}`;
            settings.set_string('taskbar-position', edge);
            let bar, pinned;
            await until(`${label}: pinned fixture slots settled`, () => {
                bar = feature._bars.find(item => item.monitorIndex === Main.layoutManager.primaryIndex);
                pinned = ids.map(id => bar?.buttons.get(id));
                return bar?._edgeName === edge && bar._alwaysShow && bar._canAnimateApps() &&
                    bar._overflowLater === 0 && bar.row.has_allocation() && pinned.every(button =>
                        button?.mapped && !button._overflowed && button._slot.has_allocation() &&
                        !button._slotAnimating && !button.get_transition(bar._side ? 'translation-y' : 'translation-x'));
            });
            const [button, target] = pinned;
            source = button;
            const [start, end] = bar._side ? ['y1', 'y2'] : ['x1', 'x2'];
            const axis = bar._side ? 1 : 0;
            const buttons = [...bar.buttons.values()].filter(app => app !== source && !app._overflowed);
            const sample = () => {
                const row = bar.row.allocation;
                return {length: row[end] - row[start], positions: buttons.map(app => row[start] + app._slot.allocation[start])};
            };
            const record = async action => {
                const frames = [sample()];
                const id = global.stage.connect('after-paint', () => frames.push(sample()));
                try {
                    await action();
                    await paintFrame();
                    return frames;
                } finally {
                    global.stage.disconnect(id);
                }
            };
            const center = actor => {
                const {x, y, width, height} = allocatedBounds(actor);
                return [Math.round(x + width / 2), Math.round(y + height / 2)];
            };
            const startPoint = center(source);
            await taskbarMove(pointer, ...startPoint);
            press(Clutter.ButtonState.PRESSED);
            pressed = true;
            await wait(240);
            const startFrames = await record(async () => {
                const point = [...startPoint];
                // Cross the drag threshold while staying at the original slot's index.
                const cross = (bar._side ? 1 : -1) * St.ThemeContext.get_for_stage(global.stage).scale_factor;
                point[1 - axis] += 12 * cross;
                await taskbarMove(pointer, ...point);
                await until(`${label}: drag recognized`, () => source._dragging);
                // Shell handles drop targets on motion after recognition.
                point[1 - axis] += 4 * cross;
                await taskbarMove(pointer, ...point);
                await until(`${label}: drag started in the original slot`, () =>
                    source._dragging && bar._dropPositionIndex === 0);
                if (!slide)
                    await wait(300);
            });
            const baseline = startFrames[0];
            const still = frame => Math.abs(frame.length - baseline.length) <= 1 &&
                frame.positions.every((value, i) => Math.abs(value - baseline.positions[i]) <= 1);
            if (slide) {
                const point = center(target);
                const direction = Math.sign(point[axis] - startPoint[axis]);
                const pitch = Math.round(64 * St.ThemeContext.get_for_stage(global.stage).scale_factor);
                point[axis] += direction * pitch / 4;
                const frames = await record(async () => {
                    await taskbarMove(pointer, ...point);
                    await until(`${label}: gap settled one slot over`, () =>
                        bar._dropPositionIndex === 1 && !bar._dropTimeline);
                });
                const index = buttons.indexOf(target);
                const distances = frames.map(frame => direction * (baseline.positions[index] - frame.positions[index]));
                check(`${label}: passed icon slides one pitch`,
                    distances.some(distance => distance > 1 && distance < pitch - 1) &&
                    distances.every((distance, i) => !i || distance >= distances[i - 1] - 1) &&
                    Math.abs(distances.at(-1) - pitch) <= 1, {distances, pitch});
                check(`${label}: row length and other icons hold still`, frames.every(frame =>
                    Math.abs(frame.length - baseline.length) <= 1 && frame.positions.every((value, i) =>
                        i === index || Math.abs(value - baseline.positions[i]) <= 1)), {baseline, frames});
            } else {
                check(`${label}: drag start holds the row still for 300 ms`, startFrames.every(still), startFrames);
            }
            const cancelFrames = await record(async () => {
                escape();
                await until(`${label}: Escape cancels the drag and clears the gaps`, () =>
                    !source._dragging && !source._draggable._dragActor && !bar._dropSlot && !bar._closingDropSlots.size);
                if (!slide)
                    await wait(300);
            });
            press(Clutter.ButtonState.RELEASED);
            pressed = false;
            await paintFrame();
            if (!slide)
                check(`${label}: Escape holds the row still`, cancelFrames.every(still), cancelFrames);
        }
    } finally {
        if (pressed) {
            escape();
            press(Clutter.ButtonState.RELEASED);
            await poll(() => !source?._dragging, 3000);
        }
        feature?._cancelDrags();
        pointer.run_dispose();
        for (const [key, value] of saved)
            value ? settings.set_value(key, value) : settings.reset(key);
        if (favorites)
            global.settings.set_value('favorite-apps', favorites);
        else
            global.settings.reset('favorite-apps');
        for (const file of files)
            file.delete(null);
        await featureReady(ext);
        await restoreScale?.();
    }
}

async function dispatchTaskbarButton(type, send) {
    let dispatched = false;
    const id = global.stage.connect('captured-event', (_stage, event) => {
        if (event.type() === type && event.get_button() === Clutter.BUTTON_PRIMARY)
            dispatched = true;
        return Clutter.EVENT_PROPAGATE;
    });
    try {
        send();
        return await poll(() => dispatched, 6000, 20);
    } finally {
        global.stage.disconnect(id);
    }
}

async function taskbarPressSquish(ext, check) {
    const name = 'taskbarPressSquish';
    if (GLib.getenv('GSETTINGS_BACKEND') !== 'keyfile')
        throw new Error(`${name}: requires the isolated settings backend`);
    const {_settings: settings, _features: features} = ext.stateObj;
    const desktop = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const keys = ['taskbar-always-show', 'taskbar-position',
        'drawer-web-suggestions-asked', 'phone-enabled'];
    const saved = [...keys.map(key => [settings, key]), [desktop, 'enable-animations'], [global.settings, 'favorite-apps']]
        .map(([store, key]) => [store, key, store.get_user_value(key)]);
    const scale = Number(GLib.getenv('PROBE_SCALE') || 1);
    const monitorScale = () => global.display.get_monitor_scale(Main.layoutManager.primaryIndex);
    const uiScale = () => St.ThemeContext.get_for_stage(global.stage).scale_factor;
    const expectedUiScale = scale === 2 ? 2 : 1;
    const scaleApplied = () => Math.abs(monitorScale() - scale) < 0.01 && uiScale() === expectedUiScale;
    const seat = global.stage.context.get_backend().get_default_seat();
    const pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const keyboard = bouncerKeyboardDevice();
    let pressed = false, feature, restoreScale;
    const press = state => {
        pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, state);
        pressed = state === Clutter.ButtonState.PRESSED;
    };
    const release = () => dispatchTaskbarButton(Clutter.EventType.BUTTON_RELEASE,
        () => press(Clutter.ButtonState.RELEASED));
    const until = async (label, predicate, timeout = 6000) => {
        const ready = await poll(predicate, timeout);
        check(label, ready);
        if (!ready)
            throw new Error(label);
    };
    const hold = async (getTarget, label) => {
        const source = await aimTaskbarPress(pointer, getTarget, label);
        if (!await dispatchTaskbarButton(Clutter.EventType.BUTTON_PRESS, () => press(Clutter.ButtonState.PRESSED)))
            throw new Error(`${label}: primary press was not dispatched`);
        await wait(Math.max(200, Math.ceil(adjustAnimationTime(100)) + 30));
        return source;
    };
    const closePanels = () => {
        features.get('app-drawer')?.close(false);
        features.get('phone')?.close(false);
        feature?.closeMenus();
    };

    try {
        if (!scaleApplied())
            restoreScale = await probeScale(check, scale, false, scale === 2 ? 2 : null);
        const applied = await poll(scaleApplied, 6000, 20) &&
            desktop.get_double('text-scaling-factor') === Number(GLib.getenv('PROBE_TEXT_SCALE') || 1);
        check(`${name}: requested monitor and text scale applied`, applied,
            {monitor: monitorScale(), ui: uiScale(), text: desktop.get_double('text-scaling-factor')});
        if (!applied)
            throw new Error(`${name}: scale did not settle`);

        const id = 'org.probe.TaskbarPress.desktop';
        const installed = !!Shell.AppSystem.get_default().lookup_app(id);
        check(`${name}: pinned fixture installed`, installed, {id});
        if (!installed)
            throw new Error(`${name}: missing startup fixture ${id}`);
        global.settings.set_strv('favorite-apps', [id]);
        for (const key of keys.filter(key => key !== 'taskbar-position'))
            settings.set_boolean(key, true);
        desktop.set_boolean('enable-animations', true);
        Main.panel.statusArea.quickSettings.menu.close({animate: false});
        Main.overview.hide();
        feature = await featureReady(ext, 'taskbar');
        await featureReady(ext, 'app-drawer');
        await featureReady(ext, 'phone');
        closePanels();
        await motionPreferenceSettled(ext);
        await until(`${name}: animations enabled`, () => St.Settings.get().enable_animations);

        const controls = ['launcher', 'Phone Link', 'app icon'];
        for (const edge of ['bottom', 'left']) {
            const label = `${name} ${edge}`;
            if (settings.get_string('taskbar-position') !== edge)
                settings.set_string('taskbar-position', edge);
            await paintFrame();
            const getTarget = control => taskbarPressTarget(feature, edge, id, control);
            const getReady = control => readyTaskbarPressTarget(feature, edge, id, control);
            await until(`${label}: buttons ready`, () => controls.every(getReady));
            await taskbarInputReady(check, label);
            for (const description of controls) {
                const controlLabel = `${label} ${description}`;
                const source = await hold(() => getReady(description), controlLabel);
                const current = getTarget(description);
                const scales = current?.target.mapped ? [current.target.scale_x, current.target.scale_y] : null;
                const squished = !!scales && scales.every(value => value < 1);
                check(`${label}: ${description} is squished while held`, squished,
                    {scale: scales, replaced: !!current && current.target !== source.target});
                // The virtual release can open the drawer and take a stage grab.
                // Let it dispatch before measuring the spring or closing panels.
                if (!await release())
                    throw new Error(`${controlLabel}: primary release was not dispatched`);
                await paintFrame();
                await until(`${label}: ${description} springs back on release`, () => {
                    const live = getTarget(description);
                    return squished && live?.target === current.target &&
                        live.target.scale_x === 1 && live.target.scale_y === 1;
                }, adjustAnimationTime(300) + 60);
                closePanels();
                await taskbarInputReady(check, `${controlLabel} after release`);
            }

            const getApp = () => getTarget('app icon');
            const source = await hold(() => getReady('app icon'), `${label} drag`);
            const current = getApp();
            if (current?.target !== source.target)
                throw new Error(`${label}: app icon changed during the drag hold`);
            const {button: app, target: plate} = current;
            const [x, y] = source.point;
            const draggable = app._draggable;
            const appIsLive = () => getApp()?.target === plate;
            check(`${label}: plate still squished before drag`, plate.scale_x < 1, plate.scale_x);
            const width = plate.allocation.get_width();
            let sourceScale, sourceOpacity;
            let heldScale, spriteStartScale;
            const beginId = draggable.connect('drag-begin', () => {
                sourceScale = plate.scale_x;
                sourceOpacity = app.opacity;
                heldScale = app._dragStartScale;
            });
            // Shell adds the sprite right after getDragActor(); record the scale it starts at.
            const addedId = Main.uiGroup.connect('child-added', (_group, child) => {
                if (heldScale !== undefined && spriteStartScale === undefined)
                    spriteStartScale = child.scale_x;
            });
            try {
                const offset = 12 * uiScale();
                await taskbarMove(pointer, edge === 'left' ? x + offset : x, edge === 'bottom' ? y - offset : y);
                await until(`${label}: held icon starts dragging`, () => appIsLive() && app._dragging && draggable._dragActor);
                check(`${label}: drag starts with an unscaled, transparent source`, sourceScale === 1 &&
                    sourceOpacity === 0 && app.opacity === 0, {sourceScale, sourceOpacity, opacity: app.opacity});
                const sprite = draggable._dragActor;
                check(`${label}: drag sprite starts at the held scale`, heldScale < 1 &&
                    Math.abs(spriteStartScale - heldScale) < 0.001, {heldScale, spriteStartScale});
                await until(`${label}: drag sprite springs back to full scale`, () =>
                    appIsLive() && draggable._dragActor === sprite && sprite.scale_x === 1 && sprite.scale_y === 1,
                adjustAnimationTime(300) + 60);
                const [spriteWidth] = sprite.get_transformed_size();
                check(`${label}: settled drag sprite matches the source width`,
                    Math.abs(spriteWidth - width) <= 0.5, {spriteWidth, width});
            } finally {
                draggable.disconnect(beginId);
                Main.uiGroup.disconnect(addedId);
            }
            tapKey(keyboard, Clutter.KEY_Escape);
            await until(`${label}: drag cancels`, () =>
                appIsLive() && !app._dragging && !draggable._dragActor && !draggable._grab);
            press(Clutter.ButtonState.RELEASED);
            await paintFrame();
            const opacity = appIsLive() ? app.opacity : null;
            check(`${label}: cancelling restores source opacity`, opacity === 255, opacity);
        }
    } finally {
        if (pressed) {
            tapKey(keyboard, Clutter.KEY_Escape);
            await release();
        }
        feature?._cancelDrags();
        closePanels();
        pointer.run_dispose();
        for (const [store, key, value] of saved)
            value ? store.set_value(key, value) : store.reset(key);
        await featureReady(ext);
        await restoreScale?.();
    }
}

async function taskbarEdgeTargets(ext, check) {
    const name = 'taskbarEdgeTargets';
    if (GLib.getenv('GSETTINGS_BACKEND') !== 'keyfile')
        throw new Error(`${name}: requires the isolated settings backend`);
    const {_settings: settings} = ext.stateObj;
    const booleanKeys = ['taskbar-always-show', 'taskbar-centered',
        'drawer-web-suggestions-asked', 'phone-enabled'];
    const saved = [...booleanKeys, 'taskbar-position', 'taskbar-window-titles', 'taskbar-desk-pill-always-show']
        .map(key => [settings, key, settings.get_user_value(key)]);
    saved.push([global.settings, 'favorite-apps', global.settings.get_user_value('favorite-apps')]);
    const desks = deskCountFixture(1);
    const desktop = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const scale = Number(GLib.getenv('PROBE_SCALE') || 1);
    const monitorScale = () => global.display.get_monitor_scale(Main.layoutManager.primaryIndex);
    const uiScale = () => St.ThemeContext.get_for_stage(global.stage).scale_factor;
    const expectedUiScale = scale === 2 ? 2 : 1;
    const logOffset = shellLogOffset();
    const seat = global.stage.context.get_backend().get_default_seat();
    const pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const files = [];
    let feature, drawer, restoreScale;
    const allocated = actor => actor?.mapped && actor.has_allocation();
    const until = async (label, predicate, timeout = 6000) => {
        const ready = await poll(predicate, timeout, 10);
        check(label, ready);
        if (!ready)
            throw new Error(label);
    };
    const expectPick = async (label, point, actor, hover = false, descendant = false) => {
        const pick = () => global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, ...point);
        // taskbarMove rounds coordinates. Keep the half pixels inside the bar and monitor.
        pointer.notify_absolute_motion(GLib.get_monotonic_time(), ...point);
        const matches = await poll(() => {
            const [x, y] = global.get_pointer();
            const picked = pick();
            return Math.abs(x - point[0]) <= 1 && Math.abs(y - point[1]) <= 1 &&
                (picked === actor || (descendant && picked && actor.contains(picked))) && (!hover || actor.hover);
        }, 1000, 10);
        check(label, matches, {point, pointer: global.get_pointer().slice(0, 2),
            picked: String(pick()), expected: String(actor), hover: actor.hover});
    };
    const click = async (button = Clutter.BUTTON_PRIMARY) => {
        pointer.notify_button(GLib.get_monotonic_time(), button, Clutter.ButtonState.PRESSED);
        await wait(40);
        pointer.notify_button(GLib.get_monotonic_time(), button, Clutter.ButtonState.RELEASED);
    };
    const closeMenus = async (label, bar, menu) => {
        feature.closeMenus();
        await until(`${label}: menu closes`, () => !bar.menuOpen && !menu?.actor.visible && Main.modalCount === 0);
    };
    const allocation = button => {
        const {x1, y1, x2, y2} = button.allocation;
        return {x1, y1, x2, y2};
    };

    try {
        if (Math.abs(monitorScale() - scale) >= 0.01 || uiScale() !== expectedUiScale) {
            restoreScale = await probeScale(check, scale, false, scale === 2 ? 2 : null);
            await paintFrame();
        }
        const themeScale = uiScale();
        const textScale = desktop.get_double('text-scaling-factor');
        check(`${name}: requested monitor and text scale applied`, Math.abs(monitorScale() - scale) < 0.01 &&
            themeScale === expectedUiScale && textScale === Number(GLib.getenv('PROBE_TEXT_SCALE') || 1),
        {monitor: monitorScale(), ui: themeScale, text: textScale});

        const directory = `${GLib.get_user_data_dir()}/applications`;
        GLib.mkdir_with_parents(directory, 0o755);
        const ids = [];
        for (let i = 1; i <= 3; i++) {
            const id = `andromeda-taskbar-edge-${GLib.uuid_string_random()}.desktop`;
            const file = Gio.File.new_for_path(`${directory}/${id}`);
            files.push(file);
            ids.push(id);
            GLib.file_set_contents(file.get_path(), `[Desktop Entry]\nType=Application\nName=Taskbar edge fixture ${i}\n` +
                'Exec=true\nIcon=utilities-terminal\n');
        }
        const system = Shell.AppSystem.get_default();
        await until(`${name}: pinned fixtures installed`, () => ids.every(id => system.lookup_app(id)));
        global.settings.set_strv('favorite-apps', ids);
        for (const key of booleanKeys)
            settings.set_boolean(key, true);
        settings.set_boolean('taskbar-window-titles', false);
        // The midpoint test needs Phone Link and the first app on either side of the divider.
        settings.set_boolean('taskbar-desk-pill-always-show', false);
        await desks.apply();
        Main.panel.statusArea.quickSettings.menu.close({animate: false});
        Main.overview.hide();
        feature = await featureReady(ext, 'taskbar');
        drawer = await featureReady(ext, 'app-drawer');
        await featureReady(ext, 'phone');
        drawer.close(false);
        feature.closeMenus();
        const {x, y, width, height} = Main.layoutManager.primaryMonitor;
        await taskbarMove(pointer, x + width / 2, y + height / 2);
        Main.overview.hide();
        await taskbarInputReady(check, name);

        const primaryBar = () => feature._bars.find(item => item.monitorIndex === Main.layoutManager.primaryIndex);
        const rebuildPending = () => feature._rebuildLater || feature._rebuilding;
        const barsAt = async (label, edge, centered) => {
            if (settings.get_string('taskbar-position') !== edge)
                settings.set_string('taskbar-position', edge);
            if (settings.get_boolean('taskbar-centered') !== centered)
                settings.set_boolean('taskbar-centered', centered);
            // Flush queued setting changes and allocation before keeping actor references.
            await paintFrame();
            let bar, apps;
            await until(`${label}: buttons ready`, () => {
                if (rebuildPending() || feature._pending || feature._panelInsetId)
                    return false;
                bar = primaryBar();
                if (bar?._edgeName !== edge || bar._centered !== centered || !bar._alwaysShow || bar._hidden ||
                    bar._showTitles || !allocated(bar) || !allocated(bar.row) || !allocated(bar.phoneSlot) ||
                    bar.deskSlot.visible || feature._deskPillIdle ||
                    bar._alignmentFrom || bar._alignmentTimeline || bar._appsLater || bar._overflowLater ||
                    [bar._dividerA, bar._dividerB].some(slot => slot.get_transition(bar._length)))
                    return false;
                apps = ids.map(id => bar.buttons.get(id));
                return [bar.launcher, bar.phone, ...apps].every(button =>
                    allocated(button) && button.reactive && !button._slotAnimating) &&
                    apps.every(button => allocated(button._slot));
            });
            return {bar, apps};
        };
        const drawerSettled = open => !rebuildPending() &&
            primaryBar()?.launcher.checked === open && drawer.isOpen === open && !drawer.isAnimating;
        const toggleDrawer = async (label, open) => {
            await click();
            await until(`${label}: drawer ${open ? 'opens' : 'closes'}`, () => drawerSettled(open));
        };

        for (const edge of ['bottom', 'left', 'right']) {
            const label = `${name} ${edge}`;
            let {bar, apps} = await barsAt(label, edge, true);
            const monitor = Main.layoutManager.primaryMonitor;
            const before = apps.map(allocation);
            const side = edge !== 'bottom';
            const along = side ? 'y' : 'x', end = side ? 'bottom' : 'right';
            const point = (position, across) => side ? [across, position] : [position, across];
            const barBounds = allocatedBounds(bar);
            const screenEdge = side ? (edge === 'left' ? monitor.x + 0.5 : monitor.x + monitor.width - 0.5)
                : monitor.y + monitor.height - 0.5;
            const innerEdge = side ? (edge === 'left' ? barBounds.right - 0.5 : barBounds.x + 0.5)
                : barBounds.y + 0.5;
            const centerLine = side ? barBounds.x + barBounds.width / 2 : barBounds.y + barBounds.height / 2;
            const atButton = (button, across) => {
                const bounds = allocatedBounds(button);
                return point((bounds[along] + bounds[end]) / 2, across);
            };
            for (const [description, button] of [['launcher', bar.launcher], ['Phone Link', bar.phone],
                ...apps.map((app, index) => [`fixture ${index + 1}`, app])]) {
                await expectPick(`${label}: ${description} hovers at the screen edge`,
                    atButton(button, screenEdge), button, true);
                await expectPick(`${label}: ${description} hovers at the inner edge`,
                    atButton(button, innerEdge), button, true);
            }

            for (const [description, first, second] of [['app gap', apps[0], apps[1]],
                ['Phone Link divider gap', bar.phone, apps[0]]]) {
                const firstBounds = allocatedBounds(first), secondBounds = allocatedBounds(second);
                const firstBefore = firstBounds[along] < secondBounds[along];
                const midpoint = firstBefore ? (firstBounds[end] + secondBounds[along]) / 2
                    : (secondBounds[end] + firstBounds[along]) / 2;
                await expectPick(`${label}: ${description} before midpoint`, point(midpoint - 2, centerLine),
                    firstBefore ? first : second);
                await expectPick(`${label}: ${description} after midpoint`, point(midpoint + 2, centerLine),
                    firstBefore ? second : first);
            }

            await expectPick(`${label}: launcher takes edge clicks`, atButton(bar.launcher, screenEdge), bar.launcher, true);
            await toggleDrawer(`${label}: launcher's screen edge`, true);
            await toggleDrawer(`${label}: launcher's screen edge`, false);

            const app = apps[0];
            await expectPick(`${label}: fixture 1 takes edge clicks`, atButton(app, screenEdge), app, true);
            await click(Clutter.BUTTON_SECONDARY);
            await until(`${label}: edge right-click opens fixture 1 menu`, () =>
                bar.menuOpen && !bar._menu?.isOpen && app._menu?.isOpen && app._menu.sourceActor === app);
            await closeMenus(label, bar, app._menu);

            const lastSlot = Math.max(...bar.row.get_children().filter(allocated).map(slot => allocatedBounds(slot)[end]));
            const empty = point(lastSlot + 40, centerLine);
            check(`${label}: the point beyond the row is inside the bar`, lastSlot + 40 < barBounds[end], {empty, barBounds});
            await expectPick(`${label}: empty area picks the bar`, empty, bar);
            await click(Clutter.BUTTON_SECONDARY);
            await until(`${label}: empty area opens the bar menu`, () =>
                bar.menuOpen && bar._menu?.isOpen && bar.menuManager.activeMenu === bar._menu &&
                apps.every(button => !button._menu?.isOpen));
            await closeMenus(label, bar, bar._menu);

            if (edge === 'bottom') {
                ({bar, apps} = await barsAt(`${label} start-aligned`, edge, false));
                const corner = [monitor.x + 0.5, screenEdge];
                const start = [allocatedBounds(bar).x + 2, centerLine];
                for (const [description, location] of [['screen corner', corner], ['bar start', start]]) {
                    await expectPick(`${label}: ${description} picks the start-aligned launcher`, location, bar.launcher, true);
                    await toggleDrawer(`${label}: start-aligned ${description}`, true);
                    drawer.close(false);
                    await until(`${label}: drawer closes after ${description} click`, () => drawerSettled(false));
                }
                ({bar, apps} = await barsAt(`${label} centered`, edge, true));
                for (const [description, location] of [['screen corner', corner], ['bar start', start]])
                    await expectPick(`${label}: centered ${description} picks the bar`, location, bar);
            } else {
                const corner = [screenEdge, monitor.y + 0.5];
                const opposite = [edge === 'left' ? monitor.x + monitor.width - 0.5 : monitor.x + 0.5, corner[1]];
                for (const centered of [true, false]) {
                    const alignment = centered ? 'centered' : 'start-aligned';
                    ({bar, apps} = await barsAt(`${label} ${alignment}`, edge, centered));
                    const picked = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, ...opposite);
                    check(`${label}: ${alignment} opposite top corner picks the top bar`,
                        picked && Main.panel.contains(picked), {point: opposite, picked: String(picked)});
                    if (centered) {
                        const launcherEnd = allocatedBounds(bar.launcher).bottom;
                        const groupStart = allocatedBounds(bar.row).y;
                        if (groupStart - launcherEnd > 2)
                            await expectPick(`${label}: centered launcher-to-group gap picks the bar`,
                                [centerLine, (launcherEnd + groupStart) / 2], bar);
                    }
                    await expectPick(`${label}: ${alignment} top rail corner picks the launcher`, corner, bar.launcher, true, true);
                    await toggleDrawer(`${label}: ${alignment} top rail corner`, true);
                    drawer.close(false);
                    await until(`${label}: ${alignment} corner drawer closes`, () => drawerSettled(false));
                }
                ({bar, apps} = await barsAt(`${label} centered`, edge, true));
            }

            const after = apps.map(allocation);
            const size = 48 * themeScale;
            check(`${label}: fixture allocations stay ${size}×${size}`, apps.every((button, index) =>
                allocated(button) && after[index].x2 - after[index].x1 === size &&
                after[index].y2 - after[index].y1 === size &&
                Object.keys(before[index]).every(key => before[index][key] === after[index][key])), {before, after});
        }
    } finally {
        drawer?.close(false);
        feature?.closeMenus();
        feature?.hideTooltip();
        pointer.run_dispose();
        for (const [store, key, value] of saved)
            value ? store.set_value(key, value) : store.reset(key);
        for (const file of files) {
            if (file.query_exists(null))
                file.delete(null);
        }
        await desks.restore();
        await featureReady(ext);
        await restoreScale?.();
    }
    const errors = shellErrorsSince(logOffset, /JS ERROR|CRITICAL|-nan|Can't update stage views/);
    check(`${name}: no new runtime errors`, errors.length === 0, errors);
}

async function checkQuietTaskbarHover(button, move, check) {
    const bar = button._bar;
    const monitor = bar._monitor;
    const away = [monitor.x + monitor.width / 2, monitor.y + monitor.height / 2];
    await move(...away);
    const [x, y] = button.get_transformed_position();
    let rootHover = bar.has_style_pseudo_class('hover');
    const id = bar.connect('notify::pseudo-class', () => { rootHover ||= bar.has_style_pseudo_class('hover'); });
    let entered, left;
    try {
        const styles = await countStyleChanges(bar, async () => {
            await move(x + button.width / 2, y + button.height / 2);
            entered = bar._pointerInside && button.has_style_pseudo_class('hover');
            await move(...away);
            left = !bar._pointerInside && !button.has_style_pseudo_class('hover');
        }, button);
        check('taskbar: pointer crosses the bar without root :hover', !rootHover && entered && left,
            {rootHover, entered, left});
        check('taskbar: entering and leaving restyles no widgets outside the hovered button',
            styles.watched > 0 && styles.count === 0, styles);
    } finally {
        bar.disconnect(id);
    }
}

async function taskbar(ext, check) {
    let restoreFeatures;
    const settings = ext.stateObj._settings;
    const savedAlwaysShowDesks = settings.get_user_value('taskbar-desk-pill-always-show');
    const singleDesk = deskCountFixture(1);
    // Favorite changes and fixture desktop files belong only to the throwaway probe home.
    check('taskbar: isolated settings backend', GLib.getenv('GSETTINGS_BACKEND') === 'keyfile');
    // The restored GNOME dash has its own constraint-bound background sizer.
    // Name it during that subtest so its warning can be identified directly.
    const errors = offset => shellErrorsMatching(offset,
        /JS ERROR|CRITICAL|Can't update stage views actor (?!probe-taskbar-stock-dash-sizer \[ClutterActor\])|Over 50 separate programs/);
    const errorOffset = shellLogOffset();
    const requestedScale = Number(GLib.getenv('PROBE_SCALE') || 1);
    const restoreScale = requestedScale !== 1 ? await probeScale(check) : null;
    if (requestedScale !== 1) {
        if (!restoreScale && Main.layoutManager.monitors.length > 1)
            log('taskbar: SKIP requested real monitor scale applied; scale configuration unsupported');
        else
            check('taskbar: requested real monitor scale applied',
                Math.abs(global.display.get_monitor_scale(Main.layoutManager.primaryIndex) - requestedScale) < 0.01,
                {requested: requestedScale, actual: global.display.get_monitor_scale(Main.layoutManager.primaryIndex)});
        await paintFrame();
    }
    // Relayout-in-allocation (AGENTS.md) from taskbar actors: every "Can't update
    // stage views" whose diagnostic lists an unallocated actor under the bar, its
    // tooltip or previews, counted from here (scale applied) to before the restore.
    const stageWarningOffset = shellLogOffset();
    const taskbarStageWarnings = () => {
        let taskbarActors = false, total = 0, taskbar = 0;
        for (const line of readShellLogSince(stageWarningOffset).split('\n')) {
            const diagnostic = line.match(/probe: allocation diagnostic: (\[.*\])$/);
            if (diagnostic) {
                taskbarActors = JSON.parse(diagnostic[1]).some(path => /\/uiGroup\/(Taskbar|TaskbarPreviews)(\/|$)/.test(path));
            } else if (line.includes("Can't update stage views")) {
                total++;
                if (taskbarActors)
                    taskbar++;
                taskbarActors = false;
            }
        }
        return {total, taskbar};
    };
    const feature = ext.stateObj._features.get('taskbar');
    check('taskbar: enabled', !!feature);
    const savedAlwaysShow = settings.get_user_value('taskbar-always-show');
    const savedPhone = settings.get_user_value('phone-enabled');
    const savedMinimizeEffect = settings.get_user_value('minimize-effect');
    const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
    const monitors = Main.layoutManager.monitors;
    const area = i => Main.layoutManager.getWorkAreaForMonitor(i);
    const areas = () => monitors.map((_, i) => {
        const {x, y, width, height} = area(i);
        return {x, y, width, height};
    });
    const sameAreas = expected => JSON.stringify(areas()) === JSON.stringify(expected);
    const opaqueSurface = bar => unblurredSurface(bar) &&
        bar._surface.get_theme_node().get_background_color().alpha === 255;
    const surfaceDetails = () => ({bars: feature._bars.map(bar => ({monitor: bar.monitorIndex,
        alwaysShow: bar._alwaysShow, sharp: unblurredSurface(bar),
        alpha: bar._surface.get_theme_node().get_background_color().alpha}))});
    const expectedSurface = opaqueSurface;
    const geometry = bar => {
        const monitor = monitors[bar.monitorIndex];
        const [x, y] = bar.get_transformed_position();
        const [rowX] = bar.row.get_transformed_position();
        return x === monitor.x && bar.width === monitor.width &&
            y === monitor.y + monitor.height - 56 * scale && bar.height === 56 * scale &&
            Math.abs(rowX + bar.row.width / 2 - monitor.x - monitor.width / 2) <= 0.5;
    };
    const dividerState = (bar, recent) => {
        const a = bar._dividerA;
        const b = bar._dividerB;
        const count = bar._orderedApps.filter(app => app !== bar._dropApp).length + (bar._dropSlot ? 1 : 0);
        return a.width === (!recent && count ? 32 * scale : 0) &&
            b.width === (recent ? 32 * scale : 0) &&
            a.opacity === (!recent && count ? 255 : 0) && b.opacity === (recent ? 255 : 0) &&
            !a.get_transition('width') && !b.get_transition('width');
    };
    const dividerSpacing = bar => {
        const slots = bar.row.get_children();
        const b = slots.indexOf(bar._dividerB);
        const before = slots.slice(0, b).filter(slot => slot.visible && slot.child?.app).at(-1)?.child;
        const after = slots.slice(b + 1).find(slot => slot.visible && slot.child?.app)?.child;
        const [lineX] = bar._dividerB.child.get_transformed_position();
        const center = lineX + bar._dividerB.child.width / 2;
        return !!after && [before, after].filter(Boolean).every(button => {
            const footprint = button._plate.visible ? button._plate : button._icon;
            const [x] = footprint.get_transformed_position();
            return Math.abs(Math.abs(x + footprint.width / 2 - center) - 48 * scale) <= 1;
        });
    };
    const until = async (name, predicate, details = null) => {
        for (let i = 0; i < 120; i++) {
            if (predicate()) {
                check(`taskbar: ${name}`, true, details?.() ?? {});
                return;
            }
            await wait(50);
        }
        check(`taskbar: ${name}`, false, details?.() ?? {});
    };
    const system = Shell.AppSystem.get_default();
    const tracker = Shell.WindowTracker.get_default();
    const favorites = AppFavorites.getAppFavorites();
    const savedFavorites = global.settings.get_user_value('favorite-apps');
    const completedMinimizeDescriptor = Object.getOwnPropertyDescriptor(global.window_manager, 'completed_minimize');
    const completedMinimize = global.window_manager.completed_minimize;
    const minimizeCompletions = new Map();
    const fixtureIds = ['org.gnome.AndromedaTaskbarPinnedOne',
        'org.gnome.AndromedaTaskbarPinnedTwo', 'org.gnome.AndromedaTaskbarRunning',
        'org.gnome.AndromedaTaskbarRunningLater'];
    const desktopIds = fixtureIds.map(id => `${id}.desktop`);
    const directory = `${GLib.get_user_data_dir()}/applications`;
    const script = `${ext.path}/tools/probe/taskbar-window.js`;
    const files = [];
    const children = [];
    let pointer = null;
    let keyboard = null;
    let appearancePaintId = 0;
    let locked = false;
    const windowFor = process => global.display.list_all_windows().find(window =>
        window.get_pid() === Number(process.get_identifier()));
    const spawn = id => {
        const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
        const display = global.context.get_wayland_compositor()?.get_wayland_display() ??
            GLib.getenv('WAYLAND_DISPLAY');
        if (display)
            launcher.setenv('WAYLAND_DISPLAY', display, true);
        launcher.setenv('GDK_BACKEND', 'wayland', true);
        launcher.unsetenv('DISPLAY');
        const process = launcher.spawnv(['gjs', '-m', script, id]);
        children.push(process);
        return process;
    };
    const buttonFor = id => feature._bars[Main.layoutManager.primaryIndex].buttons.get(id);
    const now = () => GLib.get_monotonic_time();
    const ready = (window, name) => until(`${name} window motion completes`, () => windowMotionDone(window), () => {
        const actor = window.get_compositor_private();
        return {minimized: window.minimized, mapped: actor?.mapped, scaleX: actor?.scale_x,
            scaleY: actor?.scale_y, opacity: actor?.opacity, overview: Main.overview.visible};
    });
    const minimizeWindow = async (window, observe = () => {}) => {
        const actor = window.get_compositor_private();
        let signalId = 0;
        let timeoutId = 0;
        try {
            // Start sampling after our minimize handler has registered the animation,
            // rather than including Mutter's signal dispatch delay in the sample.
            await new Promise((resolve, reject) => {
                timeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 6000, () => {
                    timeoutId = 0;
                    reject(new Error('taskbar: minimize signal timed out'));
                    return GLib.SOURCE_REMOVE;
                });
                signalId = global.window_manager.connect('minimize', (_shellwm, candidate) => {
                    if (candidate === actor) {
                        try {
                            observe();
                            resolve();
                        } catch (error) {
                            reject(error);
                        }
                    }
                });
                window.minimize();
            });
        } finally {
            if (signalId)
                global.window_manager.disconnect(signalId);
            if (timeoutId)
                GLib.source_remove(timeoutId);
        }
        return actor;
    };
    const minimizeToIcon = async (window, name) => {
        const actor = window.get_compositor_private();
        const before = minimizeCompletions.get(actor) ?? 0;
        const frame = window.get_frame_rect();
        const buffer = window.get_buffer_rect();
        const dx = frame.x - buffer.x, dy = frame.y - buffer.y;
        // Exercise the race: even an existing button may have no geometry when
        // Mutter emits minimize, before the coalesced geometry pass.
        window.set_icon_geometry(null);
        let transition = null, icon = null, end = null;
        let startId = 0, stopId = 0, endFrameId = 0;
        const expectedDuration = adjustAnimationTime(motionTime(250));
        const bezier = (t, scaling = false) => {
            const at = (u, a, b) => 3 * a * u * (1 - u) ** 2 + 3 * b * u * u * (1 - u) + u ** 3;
            let lo = 0, hi = 1;
            for (let i = 0; i < 30; i++) {
                const u = (lo + hi) / 2;
                if (at(u, 0.3, scaling ? 1 : 0.8) < t)
                    lo = u;
                else
                    hi = u;
            }
            return at((lo + hi) / 2, 0, scaling ? 1 : 0.15);
        };
        const frames = [];
        let started = 0, stopped = null, completed = false, capturing = true, terminalFrame = null;
        const observe = () => {
            const animation = feature._minimizeTransitions.get(actor);
            transition = animation?.transition;
            if (!transition)
                return;
            [, icon] = window.get_icon_geometry();
            end = {x: icon.x + icon.width / 2 - 0.2 * frame.width / 2,
                y: icon.y - 0.2 * frame.height - 10};
            startId = transition.connect('started', () => { started = now(); });
            stopId = transition.connect('stopped', (_transition, finished) => {
                stopped = now();
                completed = finished;
            });
            endFrameId = transition.connect('new-frame', clock => {
                if (clock.get_elapsed_time() >= clock.duration)
                    terminalFrame = {ms: (now() - started) / 1000, t: 1};
            });
            // Our WM observer is installed before minimize. The product handler
            // can start the timeline on the same dispatch before this observer.
            if (transition.is_playing())
                started = now() - transition.get_elapsed_time() * 1000;
        };
        const paintId = global.stage.connect('after-paint', () => {
            if (!transition?.is_playing())
                return;
            const t = transition.get_elapsed_time() / transition.duration;
            const scale = 1 - 0.8 * bezier(t, true);
            const progress = bezier(t);
            const visible = {x: actor.x + dx * actor.scale_x, y: actor.y + dy * actor.scale_y};
            frames.push({ms: (now() - started) / 1000, t, scale: actor.scale_x,
                opacity: actor.opacity, x: visible.x, y: visible.y,
                bottomCenter: [visible.x + frame.width * actor.scale_x / 2,
                    visible.y + frame.height * actor.scale_y],
                pathError: Math.hypot(visible.x - frame.x - (end.x - frame.x) * progress,
                    visible.y - frame.y - (end.y - frame.y) * progress),
                scaleError: Math.max(Math.abs(actor.scale_x - scale), Math.abs(actor.scale_y - scale))});
        });
        let film = null;
        try {
            await minimizeWindow(window, observe);
            const animation = feature._minimizeTransitions.get(actor);
            check(`taskbar: ${name} refreshes missing geometry and takes icon branch`,
                animation?.hasIcon && window.get_icon_geometry()[0],
                {hasIcon: animation?.hasIcon, geometry: window.get_icon_geometry(), transition: !!transition});
            if (!transition)
                return;
            check(`taskbar: ${name} applies the time scale once`, transition.duration === expectedDuration,
                {duration: transition.duration, expectedDuration});
            if (mode === 'motion') {
                film = (async () => {
                    let index = 0;
                    while (capturing) {
                        await shot(`film-minimize-${name.replaceAll(' ', '-')}-${String(index++).padStart(3, '0')}`,
                            global.stage, 0);
                        await wait(1);
                    }
                })();
            }
            // The clock starts after the first paint, not at the minimize signal.
            await until(`${name} transition started`, () => started > 0, () => ({started, stopped,
                playing: transition.is_playing(), elapsed: transition.get_elapsed_time(), frames: frames.length}));
            const sampled = await poll(() => transition.get_elapsed_time() >= expectedDuration * 0.45,
                expectedDuration + 100);
            const elapsed = transition.get_elapsed_time(), t = elapsed / expectedDuration;
            check(`taskbar: ${name} halfway scale follows M3 acceleration and opacity stays full`,
                // The poll can wake late under load (t 0.76-0.88 seen, each exactly on the
                // curve), so accept any sample well inside the motion; every painted
                // frame is checked against the same curve below.
                sampled && transition.is_playing() && t >= 0.3 && t <= 0.9 &&
                Math.abs(actor.scale_x - (1 - 0.8 * bezier(t, true))) < 0.002 && actor.opacity === 255,
                {elapsed, duration: transition.duration, t, scale: actor.scale_x, opacity: actor.opacity});
            // Completion is a liveness prerequisite, independent of the rendered
            // duration assertion below. A loaded renderer can miss this short
            // timeline's last tick beyond duration + 100 ms.
            const finished = await poll(() => stopped !== null, 6000, 10) && completed;
            check(`taskbar: ${name} every painted frame follows frame bounds with M3 scale`,
                finished && frames.length >= 3 &&
                frames.every(f => f.pathError < 1 && f.scaleError < 0.002 && f.opacity === 255),
                {finished, stopped, completed, playing: transition.is_playing(),
                    elapsed: transition.get_elapsed_time(), owned: feature._minimizeTransitions.has(actor), frames});
            // Keep the same frame tolerance, including the actual terminal gap.
            // 'stopped' also includes stock WM reset work, so record the final
            // new-frame dispatch before that work instead of timing its return.
            const {firstFrame, active, frameMs, maxGap} = minimizeMotionTiming(frames, terminalFrame);
            check(`taskbar: ${name} lasts its duration within rendered frame tolerance`,
                finished && terminalFrame !== null && stopped > started && Math.abs(active - expectedDuration) <=
                    Math.max(3 * Math.max(17, frameMs), maxGap + frameMs),
                {measured: stopped === null ? null : (stopped - started) / 1000, firstFrame, active, expectedDuration,
                    maxGap, terminalFrame, frames: frames.length});
            check(`taskbar: ${name} frame bottom-center target is icon top minus 10`,
                Math.abs(end.x + 0.2 * frame.width / 2 - icon.x - icon.width / 2) < 0.01 &&
                Math.abs(end.y + 0.2 * frame.height - icon.y + 10) < 0.01);
            check(`taskbar: ${name} completes once and resets actor`,
                minimizeCompletions.get(actor) === before + 1 && !Main.wm._minimizing.has(actor) &&
                !feature._minimizeTransitions.has(actor) && actor.scale_x === 1 &&
                actor.scale_y === 1 && actor.opacity === 255);
        } finally {
            capturing = false;
            global.stage.disconnect(paintId);
            if (startId) transition.disconnect(startId);
            if (stopId) transition.disconnect(stopId);
            if (endFrameId) transition.disconnect(endFrameId);
            if (film)
                await film;
            const bounds = rect => rect && Object.fromEntries(['x', 'y', 'width', 'height'].map(k => [k, rect[k]]));
            GLib.file_set_contents(`${out}/minimize-${name.replaceAll(' ', '-')}.json`,
                JSON.stringify({frame: bounds(frame), buffer: bounds(buffer), icon: bounds(icon), frames,
                    terminalFrame, stoppedMs: stopped === null ? null : (stopped - started) / 1000, expectedDuration}));
        }
    };
    const iconGeometryMatches = window => {
        const app = tracker.get_window_app(window);
        const bar = feature._bars.find(candidate => candidate.monitorIndex === window.get_monitor()) ??
            feature._bars[Main.layoutManager.primaryIndex];
        const button = bar?.buttons.get(app?.get_id());
        if (!button)
            return false;
        const [success, rect] = window.get_icon_geometry();
        const [x, y] = button.get_transformed_position();
        const [width, height] = button.get_transformed_size();
        return success && rect.x === Math.round(x) && rect.y === Math.round(y - bar.translation_y) &&
            rect.width === Math.round(width) && rect.height === Math.round(height) &&
            width === 48 * scale && height === 48 * scale;
    };
    const bounce = async (button, name, direction, endWidth, action) => {
        const started = now();
        let moved = false;
        let lineMoved = false;
        let widened = false;
        let hoverStill = true;
        action();
        while (now() - started < 1100 * 1000) {
            const translation = button._icon.translation_y;
            moved ||= translation * direction > 0.5 * scale;
            lineMoved ||= Math.abs(translation) > 0.5 * scale &&
                Math.abs(button._indicator.translation_y - 2 * scale - translation) < 0.01;
            widened ||= button._indicator.width > 19 * scale;
            hoverStill &&= button.translation_y === 0 && button.width === 48 * scale && button.height === 48 * scale;
            if (moved && !button._bounceTimeline && translation === 0 && button._indicator.width === endWidth * scale)
                break;
            await wait(16);
        }
        check(`taskbar: ${name} moves icon and line ${direction > 0 ? 'down' : 'up'}`, moved && lineMoved);
        check(`taskbar: ${name} keeps 48px hover fill still`, hoverStill);
        if (direction > 0)
            check(`taskbar: ${name} widens line to 20`, widened);
        check(`taskbar: ${name} settles within about 1s at ${endWidth}px`,
            !button._bounceTimeline && button._icon.translation_y === 0 &&
            button._indicator.translation_y === 2 * scale && button._indicator.width === endWidth * scale);
    };
    const move = (x, y) => taskbarMove(pointer, x, y);
    const click = async button => {
        await until('clicked app slot settled', () => button.mapped && button.has_allocation() && !button._slotAnimating &&
            !button.get_transition('translation-x') && !button.get_transition('translation-y'));
        const [x, y] = button.get_transformed_position();
        await move(x + button.width / 2, y + button.height / 2);
        const arrived = await poll(() => button.hover, 2000, 20);
        check('taskbar: click pointer reaches app', arrived,
            {pointer: global.get_pointer().slice(0, 2), button: String(button),
                picked: String(global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, x + button.width / 2, y + button.height / 2)),
                grab: String(global.stage.get_grab_actor())});
        if (!arrived)
            throw new Error('taskbar: abort after failed click prerequisite');
        pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
        await wait(60);
        pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
        await wait(120);
    };
    const hover = async button => {
        const workspace = global.workspace_manager.get_active_workspace();
        const previews = button.app.get_windows().some(window => !window.skip_taskbar && window.located_on_workspace(workspace));
        await taskbarHover(feature, button, move, check,
            `taskbar: hover ${previews ? 'previews' : 'tooltip'} have appeared`, previews);
    };
    const dragBefore = async (source, target, beforeRelease = null) => {
        const [sx, sy] = source.get_transformed_position();
        const [tx, ty] = target.get_transformed_position();
        const startX = sx + source.width / 2;
        const startY = sy + source.height / 2;
        const endX = tx + target.width / 4;
        const endY = ty + target.height / 2;
        await move(startX, startY);
        pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
        await wait(240);
        for (let i = 1; i <= 12; i++) {
            pointer.notify_absolute_motion(now(), startX + (endX - startX) * i / 12,
                startY + (endY - startY) * i / 12);
            await wait(40);
        }
        // The new gap re-centers the row. Follow the target after that motion,
        // rather than dropping at a coordinate captured before DND began.
        for (let i = 0; i < 3; i++) {
            if (!await poll(() => !target._slotAnimating && !target.get_transition('translation-x'), 2000, 20))
                throw new Error('taskbar: drag target did not settle');
            const [x, y] = target.get_transformed_position();
            await move(x + target.width / 4, y + target.height / 2);
            await paintFrame();
        }
        await beforeRelease?.();
        pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
        await until('drop releases drag actor and grab', () => !source._dragging &&
            !source._draggable._grab && !source._draggable._dragActor);
    };
    try {
        // Share one device between the bar-edge click and all later click/drag helpers.
        pointer = global.stage.context.get_backend().get_default_seat()
            .create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);

        // Specs 39 C and 108: Phone Link follows the launcher, then the desk slot
        // when visible. Divider A sits 24 dp after the last slot.
        const findPhoneBar = () => feature._bars.find(bar => bar.phoneSlot?.visible && bar._dividerA.width);
        let phoneBar = findPhoneBar();
        let settled = false;
        // A rebuild during the settle wait replaces the bar: settle the new one, at most twice.
        for (let attempt = 0; phoneBar && attempt < 2; attempt++) {
            settled = await poll(() => !feature._bars.includes(phoneBar) ||
                (!feature._deskPillIdle && !phoneBar.deskPill.sliding), 3000, 20);
            await paintFrame();
            const currentBar = findPhoneBar();
            if (currentBar === phoneBar)
                break;
            phoneBar = currentBar;
            settled = false;
        }
        if (phoneBar) {
            check('taskbar: desk pill settled for the Phone Link geometry check', settled);
            const slot = phoneBar.phoneSlot;
            const deskSlot = phoneBar.deskSlot;
            const line = phoneBar._dividerA.child;
            const [slotX] = slot.get_transformed_position();
            const [lineX] = line.get_transformed_position();
            const [pillX] = phoneBar.launcher.child.get_transformed_position();
            const phoneEnd = slotX + slot.width;
            const deskX = deskSlot?.visible ? deskSlot.get_transformed_position()[0] : null;
            const lastSlotEnd = deskX === null ? phoneEnd : deskX + deskSlot.width;
            check('taskbar: Phone Link pill follows the launcher, divider A 24 dp after the last slot',
                phoneBar.phone.width === 48 * scale && phoneBar.phone.child.height === 40 * scale &&
                Math.abs(slotX - pillX - phoneBar.launcher.child.width) <= 1 &&
                (deskX === null || Math.abs(deskX - phoneEnd) <= 1) &&
                Math.abs(lineX + line.width / 2 - lastSlotEnd - 24 * scale) <= 1,
                {slot: [slotX, slot.width], deskSlot: deskX === null ? null : [deskX, deskSlot.width],
                    line: lineX + line.width / 2, pill: [pillX, phoneBar.launcher.child.width]});
        }
        settings.set_boolean('phone-enabled', false);
        // This step measures Shrink; the magicLamp step covers the default.
        settings.set_string('minimize-effect', 'shrink');
        settings.set_boolean('taskbar-desk-pill-always-show', false);
        await singleDesk.apply();
        check('taskbar: Phone Link pill hidden for the launcher geometry checks',
            await poll(() => feature._bars.every(bar => !bar.phoneSlot?.visible), 3000, 20));
        check('taskbar: desk slots cleared for the launcher geometry checks',
            await poll(() => !feature._deskPillIdle &&
                feature._bars.every(bar => !bar.deskSlot?.visible || bar.deskSlot.width === 0), 3000, 20));

        global.window_manager.completed_minimize = function (actor) {
            minimizeCompletions.set(actor, (minimizeCompletions.get(actor) ?? 0) + 1);
            return completedMinimize.call(this, actor);
        };
        check('taskbar: minimize animation settings enabled', St.Settings.get().enable_animations &&
            St.Settings.get().reducedMotion !== St.ReducedMotion.REDUCE,
        {enable: St.Settings.get().enable_animations, reduced: St.Settings.get().reducedMotion,
            key: new Gio.Settings({schema_id: 'org.gnome.desktop.interface'}).get_boolean('enable-animations'),
            motion: new Gio.Settings({schema_id: 'org.gnome.desktop.a11y.interface'}).get_string('reduced-motion')});
        await iconPlateFixtures(ext, check);
        check('taskbar: stock minimize handler found', feature._stockMinimizeId > 0);
        settings.set_boolean('taskbar-always-show', true);
        Main.overview.hide();
        ext.stateObj._features.get('app-drawer')?.close(false);
        feature.closeMenus();
        Main.panel.statusArea.quickSettings.menu.close({animate: false});
        global.stage.set_key_focus(null);
        await until('desktop settled before taskbar checks', () => !Main.overview.visible &&
            global.window_group.visible && Main.modalCount === 0 && feature._bars.every(geometry));
        await taskbarInputReady(check, 'taskbar');
        const colors = ext.stateObj._features.get('dynamic-color');
        if (colors) {
            await colors.whenIdle();
            const [, bytes] = colors._installedSet.extension.load_contents(null);
            const css = new TextDecoder().decode(bytes);
            check('taskbar: generated dynamic CSS has opaque tinted surface',
                /\.andromeda-taskbar \.andromeda-taskbar-surface[^{}]*\{\s*background-color:\s*#[0-9a-f]{6}/i.test(css));
            const palette = JSON.parse(colors._greeterExport);
            // Spec 24 Rev 29: surfaceContainerHighest with the bar's 8% primary layer, channel by channel.
            const light = colors._isLight();
            const [base, accent] = light ? [palette.lightSurfaceContainerHighest, palette.lightPrimary]
                : [palette.surfaceContainerHighest, palette.primary];
            const channel = (hex, shift) => (parseInt(hex.slice(1), 16) >> shift) & 0xff;
            const launcherPill = `#${[16, 8, 0].map(shift => Math.round(channel(base, shift) * 0.92 +
                channel(accent, shift) * 0.08).toString(16).padStart(2, '0')).join('')}`;
            const pillRule = css.match(/\.andromeda-taskbar \.andromeda-taskbar-launcher-pill[^{}]*\{([^}]+)\}/i)?.[1];
            check('taskbar: launcher pill uses surfaceContainerHighest with 8% primary on the current scheme',
                pillRule?.includes(`background-color: ${launcherPill}`), {launcherPill, pillRule});
        } else {
            log('taskbar: generated CSS check SKIP dynamic color disabled in probe settings');
        }
        check('taskbar: one bar per monitor', feature._bars.length === monitors.length);
        for (const [i, monitor] of monitors.entries()) {
            const bar = feature._bars[i];
            check(`taskbar: monitor ${i} full-width bar geometry`, geometry(bar));
            check(`taskbar: monitor ${i} work area`, area(i).height ===
                monitor.height - (area(i).y - monitor.y) - 56 * scale);
            check(`taskbar: monitor ${i} bar owns strut and fullscreen tracking`,
                Main.layoutManager._trackedActors.some(data => data.actor === bar &&
                    data.affectsStruts && data.trackFullscreen));
            const base = bar._surface.get_parent();
            const surface = bar._surface;
            check(`taskbar: monitor ${i} 56px bar, continuous surface and slide distance`,
                base === bar._background && !base.clip_to_allocation && base.y === 0 &&
                base.height === 56 * scale && base.width === monitor.width &&
                surface.x === 0 && surface.y === -1 && surface.width === monitor.width &&
                surface.height === 56 * scale + 1 && bar._stashDistance === 56 * scale,
            {background: [base.x, base.y, base.width, base.height], clip: base.clip_to_allocation,
                surface: [surface.x, surface.y, surface.width, surface.height],
                slide: bar._stashDistance, expectedHeight: 56 * scale, expectedWidth: monitor.width});
            check(`taskbar: monitor ${i} always-show needs no overlap tracking`,
                bar._windows.size === 0 && !bar._overlapId);
            check(`taskbar: monitor ${i} always unblurred and opaque`, opaqueSurface(bar), surfaceDetails());
            const pill = bar.launcher.child;
            const divider = bar._dividerA.child;
            const [pillX] = pill.get_transformed_position();
            const [dividerX] = divider.get_transformed_position();
            const hasRecent = bar._orderedApps.some(app => app !== bar._dropApp && !bar._pinnedIds.has(app.get_id()));
            check(`taskbar: monitor ${i} launcher slot and pill`,
                bar.launcher.width === 68 * scale && bar.launcher.height === 48 * scale &&
                pill.width === 68 * scale && pill.height === 40 * scale &&
                bar._launcherGlyph.width === 24 * scale && bar._launcherGlyph.height === 24 * scale,
            {launcher: [bar.launcher.width, bar.launcher.height], pill: [pill.width, pill.height],
                glyph: [bar._launcherGlyph.width, bar._launcherGlyph.height], scale});
            check(`taskbar: monitor ${i} divider size and launcher spacing`,
                dividerState(bar, hasRecent) &&
                [bar._dividerA, bar._dividerB].filter(slot => slot.width).every(slot =>
                    slot.child.width === 3 * scale && slot.child.height === 21 * scale) &&
                (!bar._dividerA.width ||
                    Math.abs(dividerX + divider.width / 2 - pillX - pill.width - 24 * scale) <= 1));
        }
        const backgroundGroup = Main.layoutManager._backgroundGroup;
        const desktopActors = monitors.flatMap(monitor => [0.1, 0.5, 0.9].flatMap(x =>
            [0.25, 0.5, 0.75].map(y => global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE,
                monitor.x + monitor.width * x, monitor.y + monitor.height * y))));
        const desktopActor = desktopActors.find(actor => actor?._backgroundMenu && backgroundGroup.contains(actor));
        log(`taskbar: desktop input actor = ${desktopActor?.constructor.name}, parent = _backgroundGroup`);
        check('taskbar: bare desktop picks a reactive wallpaper actor inside backgroundGroup',
            !!desktopActor && desktopActor.reactive);
        const sampleIdle = async markSample => {
            // Let the wallpaper load and its initial paint settle before counting damage.
            await wait(1500);
            const layout = Main.layoutManager;
            await until('wallpaper settled before counting idle frames', () =>
                !layout._updateBackgroundsResolvers && !layout.screenTransition.visible &&
                layout._bgManagers.every(manager => !manager._newBackgroundActor) &&
                !backgroundGroup.get_children().some(actor => actor instanceof Meta.BackgroundActor &&
                    actor.get_transition('opacity')));
            const seconds = GLib.DateTime.new_now_local().get_second();
            if (seconds >= 57)
                await wait((61 - seconds) * 1000); // Keep a minute-clock tick out of this sample.
            const clock = Main.panel.statusArea.dateMenu.label_actor;
            markSample?.();
            const sample = await taskbarIdleStageSample(clock);
            if (sample.clockPainted && sample.idleFrames === 1) {
                log(`taskbar: repeating idle sample after clock text changed ${JSON.stringify(sample)}`);
                markSample?.();
                return taskbarIdleStageSample(clock);
            }
            return sample;
        };
        // Shots mode has just closed many surfaces; one trailing repaint there isn't idle damage.
        const idlePassed = ({idleFrames}) =>
            feature._bars.every(bar => bar.visible) && idleFrames <= (mode === 'shots' ? 1 : 0);
        const sample = await traceTaskbarIdlePaints(sampleIdle, idlePassed);
        const {idleFrames} = sample;
        log(`taskbar: idle stage frames over 2 s = ${idleFrames}`);
        check('taskbar: visible bar has zero idle stage frames over 2 s', idlePassed(sample), sample);
        if (mode === 'shots')
            await shot('taskbar-bar', feature._bars[Main.layoutManager.primaryIndex], 16 * scale);
        GLib.mkdir_with_parents(directory, 0o755);
        const testIcons = ['wide', 'square', 'circle'].map(shape => Gio.File.new_for_path(`${directory}/andromeda-probe-${shape}.svg`));
        for (const [i, file] of testIcons.entries()) {
            check(`taskbar: plate icon fixture ${i} unused`, !file.query_exists(null));
            files.push(file);
            GLib.file_set_contents(file.get_path(), '<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48">' +
                (i === 0 ? '<rect x="4" y="18" width="40" height="12" fill="#4285ab"/>' :
                    i === 1 ? '<rect width="48" height="48" fill="#4285ab"/>' :
                        '<circle cx="24" cy="24" r="23" fill="#4285ab"/>') + '</svg>');
        }
        for (const [i, id] of fixtureIds.entries()) {
            const file = Gio.File.new_for_path(`${directory}/${desktopIds[i]}`);
            check(`taskbar: fixture ${i} unused`, !file.query_exists(null));
            files.push(file);
            const escapedScript = script.replaceAll('\\', '\\\\').replaceAll('"', '\\"');
            GLib.file_set_contents(file.get_path(), `[Desktop Entry]\nType=Application\n` +
                `Name=Taskbar probe ${i + 1}\nIcon=${testIcons[i]?.get_path() ?? 'utilities-terminal'}\n` +
                `Exec=gjs -m "${escapedScript}" ${id}\n` + (i === 3 ? '' : 'Actions=new-window;new-incognito-window;\n' +
                `[Desktop Action new-window]\nName=New Window\nExec=gjs -m "${escapedScript}" ${id}\n` +
                `[Desktop Action new-incognito-window]\nName=New Incognito Window\n` +
                `Exec=gjs -m "${escapedScript}" ${id}\n`));
        }
        await until('fixture apps installed', () => desktopIds.every(id => system.lookup_app(id)));
        global.settings.set_strv('favorite-apps', desktopIds.slice(0, 2));
        await until('favorites refreshed', () => favorites.getFavorites().map(app => app.get_id()).join() ===
            desktopIds.slice(0, 2).join());
        await until('favorites row centered', () => feature._bars.every(bar =>
            bar.buttons.has(desktopIds[0]) && bar.buttons.has(desktopIds[1]) &&
            [...bar.buttons.values()].every(item => !item._slotAnimating) && geometry(bar)));
        await until('pinned only shows A and collapses B', () => feature._bars.every(bar => dividerState(bar, false)));
        for (const bar of feature._bars) {
            const line = bar._dividerA.child;
            const [lineX] = line.get_transformed_position();
            const [pillX] = bar.launcher.child.get_transformed_position();
            const first = bar.buttons.get(desktopIds[0]);
            const [iconX] = (first._plate.visible ? first._plate : first._icon).get_transformed_position();
            check(`taskbar: pinned A measured spacing on monitor ${bar.monitorIndex}`,
                line.width === 3 * scale && line.height === 21 * scale &&
                Math.abs(lineX + line.width / 2 - pillX - bar.launcher.child.width - 24 * scale) <= 1 &&
                Math.abs(iconX - lineX - line.width / 2 - 28 * scale) <= 1);
        }
        if (mode === 'shots')
            await shot('taskbar-divider-pinned', feature._bars[Main.layoutManager.primaryIndex], 16 * scale);
        // No app is running yet: test the truly empty row, then restore the pins.
        global.settings.set_strv('favorite-apps', []);
        feature._syncApps();
        check('taskbar: last pins remove A with the app removal timing', feature._bars.every(bar =>
            bar._dividerA.get_transition('width')?.duration === adjustAnimationTime(motionTime(200)) &&
            bar._dividerA.get_transition('width')?.progress_mode === Clutter.AnimationMode.CUBIC_BEZIER));
        await until('no apps shows neither divider', () => feature._bars.every(bar =>
            !bar.buttons.size && !bar._removingButtons.size && dividerState(bar, false) && bar.row.width === 76 * scale));
        for (const bar of feature._bars)
            bar._showDrop({app: system.lookup_app(desktopIds[0])}, 0);
        await until('reserved drop alone shows A', () => feature._bars.every(bar =>
            dividerState(bar, false) && bar._dropSlot.width === 64 * scale && bar.row.width === (76 + 32 + 64) * scale));
        feature.clearDropTargets(true);
        global.settings.set_strv('favorite-apps', desktopIds.slice(0, 2));
        feature._syncApps();
        await until('pinned row restored after empty case', () => feature._bars.every(bar =>
            bar.buttons.size === 2 && [...bar.buttons.values()].every(item => !item._slotAnimating) && dividerState(bar, false)));
        const animation = St.Settings.get();
        const animatedId = desktopIds[1];
        const fullWidth = 64 * scale;
        const changePin = pinned => {
            if (pinned)
                favorites.addFavoriteAtPos(animatedId, 1);
            else
                favorites.removeFavorite(animatedId);
            // Flush the normal coalesced sync so we can inspect its exact initial state.
            feature._syncApps();
        };
        changePin(false);
        await until('pin fixture removed before addition sample', () => feature._bars.every(bar =>
            !bar.buttons.has(animatedId) && !bar._removingButtons.has(animatedId)));
        changePin(true);
        const added = feature._bars.map(bar => bar.buttons.get(animatedId));
        check('taskbar: pin starts mapped slot at zero width, scale 0.6 and opacity zero',
            added.every(item => item._slot.mapped && item.mapped &&
                item._slot.get_preferred_width(-1)[1] === 0 && item.scale_x === 0.6 &&
                item.scale_y === 0.6 && item.opacity === 0 &&
                item._slot.get_transition('width')?.duration === adjustAnimationTime(motionTime(250)) &&
                item._slot.get_transition('width').progress_mode === Clutter.AnimationMode.CUBIC_BEZIER));
        const addTransition = added[0]._slot.get_transition('width');
        await poll(() => addTransition?.get_elapsed_time() >= adjustAnimationTime(motionTime(100)), adjustAnimationTime(motionTime(250)) + 100);
        check('taskbar: pin width, scale and opacity ease through an intermediate frame',
            added.every(item => item._slot.width > 0 && item._slot.width < fullWidth &&
                item.scale_x > 0.6 && item.scale_x < 1 && item.opacity > 0 && item.opacity < 255));
        await until('pin reaches full slot width, scale and opacity', () => added.every(item =>
            !item._slotAnimating && item._slot.width === fullWidth && item.scale_x === 1 &&
            item.scale_y === 1 && item.opacity === 255 && !item._slot.get_transition('width')));
        const removedWidths = [];
        const removedSlots = added.map(item => item._slot);
        for (const slot of removedSlots)
            slot.connect('destroy', () => removedWidths.push(slot.get_preferred_width(-1)[1]));
        changePin(false);
        check('taskbar: unpin retains exiting actors with 200ms M3 width transitions',
            feature._bars.every((bar, i) => !bar.buttons.has(animatedId) &&
                bar._removingButtons.get(animatedId) === added[i] &&
                removedSlots[i].get_transition('width')?.duration === adjustAnimationTime(motionTime(200)) &&
                removedSlots[i].get_transition('width').progress_mode === Clutter.AnimationMode.CUBIC_BEZIER));
        const removeTransition = feature._bars[0]._removingButtons.get(animatedId) === added[0]
            ? removedSlots[0].get_transition('width') : null;
        await poll(() => removeTransition?.get_elapsed_time() >= adjustAnimationTime(motionTime(100)), adjustAnimationTime(motionTime(200)) + 100);
        check('taskbar: unpin width, scale and opacity shrink through an intermediate frame',
            removedWidths.length === 0 && added.every(item => item._slot.width > 0 && item._slot.width < fullWidth &&
                item.scale_x > 0.6 && item.scale_x < 1 && item.opacity > 0 && item.opacity < 255));
        await until('unpin reaches zero and destroys each slot', () =>
            removedWidths.length === feature._bars.length && removedWidths.every(width => width === 0) &&
            feature._bars.every((bar, i) => !bar._removingButtons.has(animatedId) &&
                !bar.row.get_children().includes(removedSlots[i])));
        changePin(true);
        await until('repin fixture settled before interruption', () => feature._bars.every(bar =>
            !bar.buttons.get(animatedId)._slotAnimating));
        const restored = feature._bars.map(bar => bar.buttons.get(animatedId));
        changePin(false);
        await wait(adjustAnimationTime(motionTime(60)));
        changePin(true);
        check('taskbar: re-pin during exit reuses the same buttons without duplicate slots',
            feature._bars.every((bar, i) => bar.buttons.get(animatedId) === restored[i] &&
                !bar._removingButtons.has(animatedId) &&
                bar.row.get_children().filter(slot => slot.child?.app?.get_id() === animatedId).length === 1));
        await until('re-pinned actors finish restored', () => feature._bars.every(bar => {
            const item = bar.buttons.get(animatedId);
            return item && !item._slotAnimating &&
                item._slot.width === fullWidth && item.scale_x === 1 && item.opacity === 255;
        }));
        animation.inhibit_animations();
        try {
            check('taskbar: animations are disabled for immediate slot checks', !animation.enable_animations);
            const instantRemoved = [];
            for (const bar of feature._bars)
                bar.buttons.get(animatedId)?._slot.connect('destroy', () => instantRemoved.push(true));
            changePin(false);
            check('taskbar: animations off unpin destroys slots immediately',
                instantRemoved.length === feature._bars.length && feature._bars.every(bar =>
                    !bar.buttons.has(animatedId) && !bar._removingButtons.has(animatedId)));
            changePin(true);
            check('taskbar: animations off pin immediately applies full width, scale and opacity',
                feature._bars.every(bar => {
                    const item = bar.buttons.get(animatedId);
                    return item._slot.get_preferred_width(-1)[1] === fullWidth &&
                        item.scale_x === 1 && item.scale_y === 1 && item.opacity === 255 &&
                        !item._slot.get_transition('width') && !item.get_transition('scale-x') &&
                        !item.get_transition('opacity');
                }));
        } finally {
            animation.uninhibit_animations();
        }
        await until('slot samples settle before running app checks', () => feature._bars.every(geometry));
        // Spec 102 Rev 3: the 40px slot holds a plate snapped to whole physical px (67 px = 40.2 at 1.667).
        const snappedPlate = (bar, button) => {
            const monitorScale = global.display.get_monitor_scale(bar.monitorIndex);
            return button._iconPlate.width === 40 * scale &&
                Math.abs(button._plate.width - Math.round(40 * monitorScale) / monitorScale * scale) < 0.001;
        };
        await until('transparent and square icons get 40px plates and 28px artwork', () =>
            feature._bars.every(bar => bar.buttons.get(desktopIds[0])._plate.visible &&
                snappedPlate(bar, bar.buttons.get(desktopIds[0])) &&
                bar.buttons.get(desktopIds[0])._icon.width === 28 * scale &&
                bar.buttons.get(desktopIds[1])._plate.visible &&
                bar.buttons.get(desktopIds[1])._icon.width === 28 * scale));
        const plateDrag = feature._bars[Main.layoutManager.primaryIndex].buttons.get(desktopIds[0]).getDragActor();
        try {
            check('taskbar: drag actor shares cached 40px plate and 28px artwork',
                plateDrag.kind === 'plate' && plateDrag._plate.visible && plateDrag._icon.icon_size === 28);
        } finally {
            plateDrag.destroy();
        }
        let integrationBar = feature._bars[Main.layoutManager.primaryIndex];
        const originalMonitor = integrationBar._monitor;
        const integrationFavorites = global.settings.get_strv('favorite-apps');
        const integrationLogOffset = shellLogOffset();
        const overflowTeardown = [];
        try {
            // Exercise the real fit calculation with a synthetic narrow monitor budget.
            integrationBar._monitor = {...originalMonitor, width: (76 + 32 + 2 * 64) * scale};
            global.settings.set_strv('favorite-apps', desktopIds);
            feature._syncApps();
            integrationBar._openOverflow();
            check('taskbar: opening overflow immediately after insertion waits for allocation',
                !integrationBar._overflow._hasValidAllocation && !integrationBar._overflowMenu?.isOpen);
            await until('narrow row replaces last apps with overflow without shrinking slots', () =>
                integrationBar._hiddenApps.length === 3 && integrationBar._overflowSlot.get_parent() === integrationBar.row &&
                integrationBar.row.width === (76 + 32 + 2 * 64) * scale &&
                integrationBar.buttons.get(desktopIds[0])._slot.width === 64 * scale);
            integrationBar._overflowSlot.width = 0;
            await until('overflow slot allocated at zero width', () =>
                integrationBar._overflowSlot.has_allocation() && integrationBar._overflowSlot.width === 0);
            integrationBar._openOverflow();
            check('taskbar: zero-width overflow stays closed with finite mini icon allocations',
                !integrationBar._overflowMenu?.isOpen && integrationBar._overflowStack.get_children().every(icon =>
                    icon.has_allocation() && [...icon.get_transformed_position(), icon.width, icon.height].every(Number.isFinite) &&
                    icon.width >= 0 && icon.height >= 0));
            integrationBar._overflowSlot.ease({width: 64 * scale, duration: 250,
                mode: Clutter.AnimationMode.EASE_OUT_CUBIC});
            await poll(() => integrationBar._overflowSlot.width > 0 && integrationBar._overflowSlot.width < 64 * scale, 250);
            integrationBar._openOverflow();
            check('taskbar: expanding overflow slot stays closed until animation completes',
                !!integrationBar._overflowSlot.get_transition('width') && !integrationBar._overflowMenu?.isOpen);
            await until('overflow expansion completes', () => !integrationBar._overflowSlot.get_transition('width'));
            integrationBar._overflowSlot.width = -1;
            await until('overflow anchor has a valid full-width allocation', () =>
                integrationBar._overflow.has_allocation() && integrationBar._overflow._hasValidAllocation &&
                integrationBar._overflowSlot.has_allocation() && integrationBar._overflowSlot.width === 64 * scale);
            integrationBar._openOverflow();
            await until('overflow popup grid lists exactly the hidden apps', () => integrationBar._overflowMenu.isOpen &&
                [...integrationBar._overflowButtons.keys()].join() === desktopIds.slice(1).join() &&
                [...integrationBar._overflowButtons.values()].every(item => item.mapped && item.app && item._draggable));
            if (mode === 'shots') {
                await wait(400);
                await shot('taskbar-overflow', Main.layoutManager.uiGroup, 0);
            }
            check('taskbar: overflow square icon shares plate and 28px artwork',
                integrationBar._overflowButtons.get(desktopIds[1])._iconPlate.kind === 'plate' &&
                integrationBar._overflowButtons.get(desktopIds[1])._icon.icon_size === 28);
            check('taskbar: full-circle fixture stays bare at 40px in overflow',
                await poll(() => integrationBar._overflowButtons.get(desktopIds[2])._iconPlate.kind === 'full') &&
                !integrationBar._overflowButtons.get(desktopIds[2])._plate.visible &&
                integrationBar._overflowButtons.get(desktopIds[2])._icon.icon_size === 40);
            const overflowApp = integrationBar._overflowButtons.get(desktopIds[1]);
            overflowApp.popupMenu();
            await until('overflow app has the same stock context menu anchored to overflow', () =>
                overflowApp._menu instanceof AppMenu && overflowApp._menu.isOpen && !integrationBar._overflowMenu.isOpen &&
                overflowApp._menu.sourceActor === integrationBar._overflow);
            const overflowAppMenu = overflowApp._menu;
            const cell = overflowApp.get_parent();
            // The menu is closed and unmanaged before its cell goes, and destroyed after
            // the next paint (a same-frame destroy relayouts the disposed BoxPointer).
            overflowAppMenu.connect('destroy', () => overflowTeardown.push('menu'));
            cell.connect('destroy', () => {
                check('taskbar: overflow app menu closes and leaves manager before cell destruction',
                    !overflowAppMenu.isOpen && !integrationBar.menuManager._menus.includes(overflowAppMenu) &&
                    !overflowAppMenu.actor.visible);
                overflowTeardown.push('cell');
            });
            overflowAppMenu.actor.queue_relayout();
            feature.closeMenus();
        } finally {
            integrationBar._overflowSlot.remove_all_transitions();
            integrationBar._overflowSlot.width = -1;
            integrationBar._monitor = originalMonitor;
            global.settings.set_strv('favorite-apps', integrationFavorites);
            feature._syncApps();
        }
        await until('overflow leaves the row after restoring monitor and pins', () =>
            !integrationBar._overflowSlot.get_parent() && !integrationBar._hiddenApps.length &&
            !integrationBar._removingButtons.size && [...integrationBar.buttons.values()].every(item => !item._slotAnimating));
        await wait(200);
        check('taskbar: overflow menu is destroyed before its cell without delayed relayout errors',
            overflowTeardown.join() === 'cell,menu' && errors(integrationLogOffset).length === 0 &&
            !integrationBar._overflowButtons.size);
        const externalSource = {app: system.lookup_app(desktopIds[3])};
        const dropX = () => {
            const favorite = favorites.getFavorites().filter(app => app !== externalSource.app)[1];
            const slot = integrationBar.buttons.get(favorite.get_id())._slot;
            const [x] = slot.get_transformed_position();
            const rtl = integrationBar.get_text_direction() === Clutter.TextDirection.RTL;
            return x - integrationBar.x + (rtl ? slot.width - 16 * scale : 16 * scale);
        };
        integrationBar.handleDragOver(externalSource, null, dropX());
        await until('simulated drawer drag opens an animated dashed gap at index 1', () =>
            integrationBar._dropPositionIndex === 1 && integrationBar._dropSlot?.width === 64 * scale &&
            integrationBar._dropSlot.child instanceof St.DrawingArea);
        feature._dragMonitor.dragMotion({targetActor: global.window_group});
        await until('leaving the bar closes and destroys the placeholder', () =>
            integrationBar._dropPositionIndex === null && !integrationBar._dropSlot &&
            !integrationBar._closingDropSlots.size);
        integrationBar.handleDragOver(externalSource, null, dropX());
        await until('placeholder reopens for drop', () => integrationBar._dropSlot?.width === 64 * scale);
        if (mode === 'shots') {
            await wait(400);
            await shot('taskbar-drop-placeholder', integrationBar, 16 * scale);
        }
        const ghostIndex = integrationBar.row.get_children().indexOf(integrationBar._dropSlot);
        check('taskbar: drop accepted at the placeholder', integrationBar.acceptDrop(externalSource, null, dropX()));
        await until('drop pins external app at index 1 and replaces its gap', () =>
            global.settings.get_strv('favorite-apps')[1] === desktopIds[3] && !integrationBar._dropSlot &&
            integrationBar.row.get_children().indexOf(integrationBar.buttons.get(desktopIds[3])._slot) === ghostIndex);
        const regularDropButton = integrationBar.buttons.get(desktopIds[3]);
        await until('regular pin settles before menu teardown check', () =>
            regularDropButton.has_allocation() && !regularDropButton._slotAnimating);
        regularDropButton.popupMenu();
        await until('regular app menu opens before removing its button', () => regularDropButton._menu?.isOpen);
        const regularMenu = regularDropButton._menu;
        const regularTeardown = [];
        regularMenu.connect('destroy', () => regularTeardown.push('menu'));
        regularDropButton.connect('destroy', () => {
            check('taskbar: regular app menu closes and leaves manager before button destruction',
                !regularMenu.isOpen && !integrationBar.menuManager._menus.includes(regularMenu) &&
                !regularMenu.actor.visible);
            regularTeardown.push('button');
        });
        regularMenu.actor.queue_relayout();
        feature.closeMenus();
        global.settings.set_strv('favorite-apps', integrationFavorites);
        feature._syncApps();
        await until('drop probe restores favorites and settles slots', () =>
            !integrationBar.buttons.has(desktopIds[3]) && !integrationBar._removingButtons.size &&
            [...integrationBar.buttons.values()].every(item => !item._slotAnimating));
        await wait(200);
        check('taskbar: regular menu destruction precedes its button without delayed relayout errors',
            regularTeardown.join() === 'button,menu' && errors(integrationLogOffset).length === 0);
        const beforeRunning = feature._bars.map(bar => bar.row.width);
        let appearedWithBounce = false;
        appearancePaintId = global.stage.connect('after-paint', () => {
            appearedWithBounce ||= (buttonFor(desktopIds[2])?._icon.translation_y ?? 0) < -0.5 * scale;
        });
        const runningProcess = spawn(fixtureIds[2]);
        await until('running window mapped', () => windowFor(runningProcess)?.get_compositor_private()?.mapped);
        const runningWindow = windowFor(runningProcess);
        await until('running app appended', () => !!buttonFor(desktopIds[2]));
        await until('row grows and re-centers for running app', () => feature._bars.every((bar, i) =>
            bar.row.width === beforeRunning[i] + 64 * scale && geometry(bar)));
        let button = buttonFor(desktopIds[2]);
        await until('new non-pinned running icon bounces upward', () => appearedWithBounce);
        global.stage.disconnect(appearancePaintId);
        appearancePaintId = 0;
        check('taskbar: application has desktop identity', !button.app.is_window_backed());
        await until('visible unpinned app shows only B, 28px from both footprints', () =>
            feature._bars.every(bar => dividerState(bar, true) && dividerSpacing(bar) && geometry(bar)));
        for (const bar of feature._bars) {
            const first = bar.buttons.get(desktopIds[0]);
            const footprint = first._plate.visible ? first._plate : first._icon;
            const [iconX] = footprint.get_transformed_position();
            const [pillX] = bar.launcher.child.get_transformed_position();
            check(`taskbar: hidden A leaves 20px from launcher to first icon on monitor ${bar.monitorIndex}`,
                Math.abs(iconX - pillX - bar.launcher.child.width - 20 * scale) <= 1);
        }
        if (mode === 'shots')
            await shot('taskbar-divider-unpinned', integrationBar, 16 * scale);
        const dividerRowWidths = feature._bars.map(bar => bar.row.width);
        favorites.addFavorite(desktopIds[2]);
        feature._syncApps();
        check('taskbar: pinning a recent eases A in and B out with app timing', feature._bars.every(bar =>
            bar._dividerA.get_transition('width')?.duration === adjustAnimationTime(motionTime(250)) &&
            bar._dividerB.get_transition('width')?.duration === adjustAnimationTime(motionTime(250)) &&
            bar._dividerA.get_transition('width')?.progress_mode === Clutter.AnimationMode.CUBIC_BEZIER &&
            bar._dividerB.get_transition('width')?.progress_mode === Clutter.AnimationMode.CUBIC_BEZIER &&
            !!bar._dividerA.get_transition('opacity') && !!bar._dividerB.get_transition('opacity')));
        await wait(adjustAnimationTime(motionTime(100)));
        check('taskbar: divider crossfade keeps a combined 32px slot and constant row width', feature._bars.every((bar, i) =>
            Math.abs(bar._dividerA.width + bar._dividerB.width - 32 * scale) <= 1 &&
            Math.abs(bar.row.width - dividerRowWidths[i]) <= 1));
        await until('pinning the running app returns to A', () => feature._bars.every(bar =>
            dividerState(bar, false) && geometry(bar)));
        favorites.removeFavorite(desktopIds[2]);
        feature._syncApps();
        await until('unpinning a pinned running app restores B', () => feature._bars.every(bar =>
            dividerState(bar, true) && dividerSpacing(bar) && geometry(bar)));
        global.settings.set_strv('favorite-apps', []);
        feature._syncApps();
        await until('no pins with one recent still shows B before the app', () => feature._bars.every(bar =>
            dividerState(bar, true) && !bar._removingButtons.size &&
            bar.row.get_children().indexOf(bar._dividerB) <
                bar.row.get_children().indexOf(bar.buttons.get(desktopIds[2])._slot)));
        global.settings.set_strv('favorite-apps', integrationFavorites);
        feature._syncApps();
        await until('pins restored before overflowed-recents test', () => feature._bars.every(bar =>
            dividerState(bar, true) && [...bar.buttons.values()].every(item => !item._slotAnimating)));
        try {
            integrationBar._monitor = {...originalMonitor, width: (76 + 32 + 2 * 64) * scale};
            feature._syncApps();
            await until('only overflowed recents keeps B between the last pin and overflow', () =>
                dividerState(integrationBar, true) && integrationBar._hiddenApps.includes(button.app) &&
                integrationBar.row.get_last_child() === integrationBar._overflowSlot &&
                integrationBar.row.get_children().indexOf(integrationBar._dividerB) <
                    integrationBar.row.get_children().indexOf(integrationBar._overflowSlot) &&
                integrationBar.row.get_children().indexOf(integrationBar._dividerB) >
                    integrationBar.row.get_children().indexOf(integrationBar.buttons.get(desktopIds[0])._slot) &&
                integrationBar.row.width <= integrationBar._monitor.width);
        } finally {
            integrationBar._monitor = originalMonitor;
            feature._syncApps();
        }
        await until('B restored before mirrored row checks', () => dividerState(integrationBar, true));
        const directions = feature._bars.map(bar => [bar.get_text_direction(), bar.row.get_text_direction()]);
        try {
            for (const bar of feature._bars) {
                bar.set_text_direction(Clutter.TextDirection.RTL);
                bar.row.set_text_direction(Clutter.TextDirection.RTL);
            }
            feature._syncApps();
            await wait(adjustAnimationTime(motionTime(300)));
            await paintFrame();
            check('taskbar: RTL mirrors launcher, pins, B and recents with measured spacing', feature._bars.every(bar =>
                dividerState(bar, true) && dividerSpacing(bar) && geometry(bar) &&
                bar.launcher.get_transformed_position()[0] > bar.buttons.get(desktopIds[0]).get_transformed_position()[0] &&
                bar.buttons.get(desktopIds[0]).get_transformed_position()[0] >
                    bar.buttons.get(desktopIds[2]).get_transformed_position()[0]));
            const [lineX] = integrationBar._dividerB.child.get_transformed_position();
            check('taskbar: RTL drop positions on both sides of B land at the pinned boundary',
                [-20, 20].every(dx => integrationBar._dropPosition(externalSource,
                    lineX - integrationBar.x + dx * scale) === 2) &&
                integrationBar._dropPosition(externalSource, dropX()) === 1);
        } finally {
            feature._bars.forEach((bar, i) => {
                bar.set_text_direction(directions[i][0]);
                bar.row.set_text_direction(directions[i][1]);
            });
            feature._syncApps();
        }
        await wait(adjustAnimationTime(motionTime(300)));
        await paintFrame();
        const [boundaryX] = integrationBar._dividerB.child.get_transformed_position();
        check('taskbar: LTR drop positions on both sides of B land at the pinned boundary',
            [-20, 20].every(dx => integrationBar._dropPosition(externalSource,
                boundaryX - integrationBar.x + dx * scale) === 2));
        integrationBar._showDrop({app: button.app}, 2);
        await until('dragging the sole recent into pins moves the divider to A', () =>
            dividerState(integrationBar, false) && integrationBar._dropSlot?.width === 64 * scale);
        feature.clearDropTargets(true);
        await until('canceled recent drag returns the divider to B', () => dividerState(integrationBar, true));
        animation.inhibit_animations();
        try {
            favorites.addFavorite(desktopIds[2]);
            feature._syncApps();
            check('taskbar: reduced motion switches immediately to A', feature._bars.every(bar => dividerState(bar, false)));
            favorites.removeFavorite(desktopIds[2]);
            feature._syncApps();
            check('taskbar: reduced motion switches immediately to B', feature._bars.every(bar => dividerState(bar, true)));
        } finally {
            animation.uninhibit_animations();
        }
        const order = () => feature._bars.map(bar =>
            bar.row.get_children().filter(item => item.child?.app).map(item => item.child.app.get_id()).join()).join('|');
        check('taskbar: favorites precede first running fixture', feature._bars.every(bar =>
            bar.row.get_children().filter(item => item.child?.app).slice(0, 2).map(item => item.child.app.get_id()).join() === desktopIds.slice(0, 2).join()));
        const laterProcess = spawn(fixtureIds[3]);
        await until('second non-pinned app appended in start order', () =>
            windowFor(laterProcess)?.get_compositor_private()?.mapped && feature._bars.every(bar =>
                bar.row.get_last_child().child.app.get_id() === desktopIds[3]));
        const runningOrder = order();
        Main.activateWindow(runningWindow);
        await until('running line 12 by 2', () => tracker.focus_app === button.app &&
            button._indicator.width === 12 * scale && button._indicator.height === 2 * scale && button._indicator.visible);
        const pinnedProcess = spawn(fixtureIds[0]);
        await until('pinned app window mapped', () => windowFor(pinnedProcess)?.get_compositor_private()?.mapped);
        Main.activateWindow(windowFor(pinnedProcess));
        await until('unfocused app keeps 12 by 2 running line', () => tracker.focus_app !== button.app &&
            button._indicator.width === 12 * scale && button._indicator.height === 2 * scale && button._indicator.visible);
        await until('running slots settle before measuring footprints', () =>
            [...button._bar.buttons.values()].every(item => !item._slotAnimating && !item._bounceTimeline));
        const appButtons = button._bar.row.get_children().filter(slot => slot.child?.app).map(slot => slot.child);
        check('taskbar: 48px buttons, 40px footprints, 64px centers and 96px across B', appButtons.every((item, i) =>
            item.width === 48 * scale && item.height === 48 * scale &&
            item._icon.width === (item._plate.visible ? 28 : 40) * scale &&
            item._icon.height === (item._plate.visible ? 28 : 40) * scale &&
            (!i || Math.abs(item.get_transformed_position()[0] -
                appButtons[i - 1].get_transformed_position()[0]) ===
                (button._bar._pinnedIds.has(item.app.get_id()) ===
                    button._bar._pinnedIds.has(appButtons[i - 1].app.get_id()) ? 64 : 96) * scale)),
        appButtons.map(item => [item.app.get_id(), item.width, item._icon.width, item._plate.visible, item.get_transformed_position()[0], button._bar._pinnedIds.has(item.app.get_id())]));
        const [, iconY] = (button._plate.visible ? button._plate : button._icon).get_transformed_position();
        const [, lineY] = button._indicator.get_transformed_position();
        // Spec 24: at fractional scales the plate's translation lands it on a whole
        // device pixel, by under one; the running line doesn't follow it.
        check('taskbar: running line 4px below icon',
            Math.abs(lineY - (iconY - button._iconPlate.translation_y) - 44 * scale) < 0.01 &&
            Math.abs(button._iconPlate.translation_y) * global.display.get_monitor_scale(button._bar.monitorIndex) <= 0.5 + 1e-6,
            {lineY, iconY, scale, plate: button._plate.visible, translationY: button._iconPlate.translation_y, height: (button._plate.visible ? button._plate : button._icon).height,
                monitorScale: global.display.get_monitor_scale(button._bar.monitorIndex)});
        const secondProcess = spawn(fixtureIds[2]);
        await until('second app window mapped', () => windowFor(secondProcess)?.get_compositor_private()?.mapped);
        const secondWindow = windowFor(secondProcess);
        await until('each running test window targets its transformed 48px app button after sync', () =>
            [runningWindow, secondWindow, windowFor(pinnedProcess)].every(iconGeometryMatches));
        if (monitors.length > 1) {
            const originalMonitor = runningWindow.get_monitor();
            const otherMonitor = (originalMonitor + 1) % monitors.length;
            runningWindow.move_to_monitor(otherMonitor);
            await until('window monitor change updates minimize target', () =>
                runningWindow.get_monitor() === otherMonitor && iconGeometryMatches(runningWindow));
            await minimizeToIcon(runningWindow, 'other monitor');
            runningWindow.unminimize();
            await ready(runningWindow, 'other monitor restore');
            runningWindow.move_to_monitor(originalMonitor);
            await until('window monitor restore updates minimize target', () =>
                runningWindow.get_monitor() === originalMonitor && iconGeometryMatches(runningWindow));
        }
        await ready(runningWindow, 'running fixture map');
        await ready(secondWindow, 'second fixture map');
        const pinnedWindow = windowFor(pinnedProcess);
        await ready(pinnedWindow, 'pinned fixture map');
        await minimizeToIcon(pinnedWindow, 'pinned floating');
        pinnedWindow.unminimize();
        await ready(pinnedWindow, 'pinned floating restore');
        const timeScale = St.Settings.get().slow_down_factor;
        try {
            St.Settings.get().slow_down_factor = 2;
            await minimizeToIcon(pinnedWindow, 'pinned time scale two');
        } finally {
            St.Settings.get().slow_down_factor = timeScale;
        }
        pinnedWindow.unminimize();
        await ready(pinnedWindow, 'pinned time scale restore');
        pinnedWindow.maximize();
        await until('pinned window maximized for minimize film', () => pinnedWindow.is_maximized());
        await ready(pinnedWindow, 'pinned maximize');
        const surfaceMonitor = pinnedWindow.get_monitor();
        const surfaceBar = feature._bars[surfaceMonitor];
        const surfaceActor = surfaceBar._surface;
        const interfaceSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        const savedScheme = interfaceSettings.get_value('color-scheme');
        try {
            for (const scheme of ['default', 'prefer-dark']) {
                interfaceSettings.set_string('color-scheme', scheme);
                await colors?.whenIdle();
                for (const maximized of [false, true]) {
                    if (maximized)
                        pinnedWindow.maximize();
                    else
                        pinnedWindow.unmaximize();
                    await ready(pinnedWindow, `${scheme} opaque surface`);
                    await paintFrame();
                    check(`taskbar: ${scheme} surface opaque only under a maximized window, maximized=${maximized}`,
                        pinnedWindow.is_maximized() === maximized && feature._bars.every(bar =>
                            expectedSurface(bar)),
                    surfaceDetails());
                }
                await iconPlateRim(`taskbar-icon-rim-${scheme}`,
                    surfaceBar.buttons.get(desktopIds[0])._iconPlate, check);
                if (mode === 'shots' && scheme === 'prefer-dark')
                    await shot('taskbar-dark', surfaceBar, 16 * scale);
                await taskbarSquareTop(check, feature, scale, scheme);
                await taskbarMaximizedSeam(ext, check, surfaceBar, pinnedWindow, scheme);
            }
        } finally {
            interfaceSettings.set_value('color-scheme', savedScheme);
            await colors?.whenIdle();
        }
        Main.activateWindow(runningWindow);
        await until('another window focused before bar-edge click', () => global.display.focus_window === runningWindow);
        let overviewOpener = null;
        const overviewShow = Main.overview.show;
        Main.overview.show = function (...args) {
            overviewOpener ??= new Error().stack.split('\n').slice(1, 8).join(' <- ');
            return overviewShow.apply(this, args);
        };
        try {
            await move(global.stage.width / 2, global.stage.height / 2);
            await move(surfaceBar.x + 2 * scale, surfaceBar.y - 2 * scale);
            check('taskbar: bar-edge pointer leaves the overview closed', !Main.overview.visibleTarget,
                {opener: overviewOpener, pointer: global.get_pointer().slice(0, 2)});
            pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
            pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
            await until('click above the bar reaches the maximized window behind it', () =>
                global.display.focus_window === pinnedWindow);
        } finally {
            Main.overview.show = overviewShow;
        }
        await until('maximized window keeps every bar opaque', () =>
            feature._bars.every(expectedSurface), surfaceDetails);
        pinnedWindow.unmaximize();
        await until('unmaximize keeps the surface opaque', () =>
            !pinnedWindow.is_maximized() && expectedSurface(surfaceBar), surfaceDetails);
        await ready(pinnedWindow, 'opaque unmaximize');
        pinnedWindow.maximize();
        await until('maximize makes the always-shown surface opaque before minimize', () =>
            pinnedWindow.is_maximized() && expectedSurface(surfaceBar), surfaceDetails);
        await ready(pinnedWindow, 'opaque maximize');
        await minimizeToIcon(pinnedWindow, 'pinned maximized');
        await until('minimizing keeps the surface opaque', () =>
            pinnedWindow.minimized && pinnedWindow.is_maximized() && expectedSurface(surfaceBar), surfaceDetails);
        pinnedWindow.unminimize();
        await ready(pinnedWindow, 'pinned maximized restore');
        await until('unminimize restores the opaque maximized surface', () =>
            !pinnedWindow.minimized && expectedSurface(surfaceBar), surfaceDetails);
        pinnedWindow.unmaximize();
        log('taskbar: X11/SSD minimize SKIP probe shell uses --no-x11; verify in a real session');
        await ready(pinnedWindow, 'pinned unmaximize');
        await until('unmaximize keeps the same opaque surface', () =>
            feature._bars[surfaceMonitor] === surfaceBar && surfaceBar._surface === surfaceActor && !pinnedWindow.is_maximized() &&
            expectedSurface(surfaceBar), surfaceDetails);
        St.Settings.get().inhibit_animations();
        try {
            pinnedWindow.maximize();
            await until('reduced motion applies maximized state before redraw', () =>
                pinnedWindow.is_maximized() && expectedSurface(surfaceBar), surfaceDetails);
            check('taskbar: reduced motion keeps maximized surface opaque without blur',
                opaqueSurface(surfaceBar), surfaceDetails());
            pinnedWindow.unmaximize();
            await until('reduced motion applies unmaximized state before redraw', () =>
                !pinnedWindow.is_maximized() && expectedSurface(surfaceBar), surfaceDetails);
            check('taskbar: reduced motion keeps unmaximized surface opaque',
                expectedSurface(surfaceBar), surfaceDetails());
        } finally {
            St.Settings.get().uninhibit_animations();
        }
        await minimizeToIcon(secondWindow, 'second window of unpinned app');
        secondWindow.unminimize();
        await ready(secondWindow, 'second fixture restore');
        await minimizeToIcon(runningWindow, 'unpinned floating');
        // Earlier pin and drag steps rebuild the button.
        button = buttonFor(desktopIds[2]);
        await until('partly minimized app keeps running line', () => button._windows.size === 2 &&
            runningWindow.minimized && !secondWindow.minimized && Math.abs(button._indicator.width - 12 * scale) <= 1);
        // Exclude this fixture from the running registry to exercise a window
        // without a button. Clearing geometry alone now exercises the icon path.
        const noIconProcess = spawn(`${fixtureIds[2]}NoIcon`);
        await until('no-icon window mapped', () => windowFor(noIconProcess)?.get_compositor_private()?.mapped);
        const noIconWindow = windowFor(noIconProcess);
        await ready(noIconWindow, 'no-icon fixture map');
        const noIconApp = tracker.get_window_app(noIconWindow);
        feature._runningApps.delete(noIconApp.get_id());
        feature._syncApps();
        noIconWindow.set_icon_geometry(null);
        check('taskbar: no-icon fixture is normal, minimizable and has no geometry',
            noIconWindow.get_window_type() === Meta.WindowType.NORMAL && noIconWindow.can_minimize() &&
            !noIconWindow.get_icon_geometry()[0]);
        const noIconActor = await minimizeWindow(noIconWindow);
        check('taskbar: unmatched app takes no-icon branch',
            feature._minimizeTransitions.get(noIconActor)?.hasIcon === false);
        const noIconTransition = feature._minimizeTransitions.get(noIconActor).transition;
        const faded = await poll(() => noIconTransition.get_elapsed_time() >= adjustAnimationTime(motionTime(110)),
            adjustAnimationTime(motionTime(200)) + 100);
        check('taskbar: no-icon minimize fades in 100ms while 200ms bounds still animate',
            faded && noIconTransition.duration === adjustAnimationTime(motionTime(200)) && noIconTransition.is_playing() &&
            noIconActor.opacity === 0 && noIconActor.scale_x > 0.97 && noIconActor.scale_x < 1 &&
            Main.wm._minimizing.has(noIconActor) && !minimizeCompletions.has(noIconActor),
            {elapsed: noIconTransition.get_elapsed_time(), duration: noIconTransition.duration,
                opacity: noIconActor.opacity, scale: noIconActor.scale_x});
        const noIconDone = await poll(() => !feature._minimizeTransitions.has(noIconActor),
            noIconTransition.duration - noIconTransition.get_elapsed_time() + 70);
        check('taskbar: no-icon minimize completes once after bounds and resets actor',
            noIconDone && minimizeCompletions.get(noIconActor) === 1 && !Main.wm._minimizing.has(noIconActor) &&
            noIconActor.scale_x === 1 && noIconActor.scale_y === 1 && noIconActor.opacity === 255,
            {elapsed: noIconTransition.get_elapsed_time(), active: feature._minimizeTransitions.has(noIconActor),
                completions: minimizeCompletions.get(noIconActor), scale: noIconActor.scale_x, opacity: noIconActor.opacity});
        // Keep the intentionally unmatched fixture out of the registry while it
        // exits. Re-adding it queues a transient button between the bounce/order checks.
        noIconProcess.force_exit();
        await new Promise((resolve, reject) => noIconProcess.wait_async(null, (process, result) => {
            try {
                process.wait_finish(result);
                resolve();
            } catch (error) {
                reject(error);
            }
        }));
        await paintFrame();
        // Fixture teardown may update the bar; observe its current button.
        button = buttonFor(desktopIds[2]);
        await bounce(button, 'minimize bounce', 1, 6, () => secondWindow.minimize());
        await until('all minimized gives 6 by 2 line', () => button._indicator.width === 6 * scale &&
            button._indicator.height === 2 * scale && button._indicator.has_style_class_name('andromeda-taskbar-minimized'));
        check('taskbar: two non-pinned running apps keep order after minimize', order() === runningOrder);
        await bounce(button, 'unminimize bounce', -1, 12, () => runningWindow.unminimize());
        await until('unminimize restores running line', () => button._indicator.width === 12 * scale &&
            !button._indicator.has_style_class_name('andromeda-taskbar-minimized'));
        check('taskbar: unminimize and focus keep running app order', order() === runningOrder);
        runningWindow.minimize();
        await until('minimize bounce active before reversal', () => button._icon.translation_y > 0.5 * scale);
        const interrupted = button._bounceTimeline;
        await bounce(button, 'reversed bounce', -1, 12, () => runningWindow.unminimize());
        check('taskbar: new state stops previous bounce timeline', !interrupted.is_playing());
        secondProcess.force_exit();
        await until('closed window removed from minimized tracking', () => !button._windows.has(secondWindow));
        Main.activateWindow(windowFor(pinnedProcess));
        await until('other app focused before click tests', () => tracker.focus_app !== button.app);
        // Real clicks: a synthetic emit('clicked', 1) has no event time, so
        // Shell.App.activate() hits focus-stealing prevention.
        keyboard = bouncerKeyboardDevice();
        // The first motion can land at y=0 and hit the hot corner.
        await move(global.stage.width / 2, global.stage.height / 2);
        await move(global.stage.width / 2 + 1, global.stage.height / 2);
        Main.overview.hide();
        await until('overview hidden after pointer warm-up', () => !Main.overview.visible && global.window_group.visible);
        await click(button);
        await until('click activates running app', () => tracker.focus_app === button.app, () => ({
            interactive: feature.interactive, dragging: button._dragging, state: button.app.state,
            focusApp: tracker.focus_app?.get_id(), focusWindow: global.display.focus_window?.get_title(),
            windows: button.app.get_windows().map(w => ({title: w.get_title(), minimized: w.minimized,
                demands: w.demands_attention, skip: w.skip_taskbar})),
            overview: Main.overview.visible, time: global.get_current_time()}));
        await click(button);
        await until('click focused app minimizes windows and line', () => runningWindow.minimized &&
            button._indicator.width === 6 * scale);
        await click(button);
        await until('click restores minimized app and line', () => !runningWindow.minimized &&
            tracker.focus_app === button.app && button._indicator.width === 12 * scale);
        Main.activateWindow(windowFor(pinnedProcess));
        await until('running line unchanged by focus change', () => tracker.focus_app !== button.app &&
            button._indicator.width === 12 * scale);
        check('taskbar: stopped window-backed apps excluded', feature._bars.every(bar =>
            [...bar.buttons.values()].every(item => !item.app.is_window_backed() ||
                (item.app.state === Shell.AppState.RUNNING &&
                item.app.get_windows().some(window => !window.skip_taskbar)))));

        // Spec 24 "Window previews on hover": the name tooltip is for apps
        // without windows; an app with one shows the preview popover instead.
        const stoppedButton = buttonFor(desktopIds[1]);
        await checkQuietTaskbarHover(stoppedButton, move, check);
        await hover(stoppedButton);
        const [arrowX, arrowY] = feature._tooltipArrow.get_transformed_position();
        const [iconX] = stoppedButton._icon.get_transformed_position();
        check('taskbar: hover tooltip and downward arrow on an app without windows',
            feature._tooltip.visible && !feature._previews.visible &&
            feature._tooltip.opacity === 255 && feature._tooltip.scale_x === 1 && feature._tooltip.scale_y === 1 &&
            feature._tooltip.translation_y === 0 &&
            feature._tooltipLabel.text === stoppedButton.app.get_name() &&
            feature._tooltipArrow.width === 10 * scale && feature._tooltipArrow.height === 10 * scale &&
            Math.abs(arrowX + 5 * scale - iconX - stoppedButton._icon.width / 2) <= 1 &&
            arrowY + 10 * scale === stoppedButton._bar.y - 4 * scale,
        {visible: feature._tooltip.visible, opacity: feature._tooltip.opacity,
            scale: [feature._tooltip.scale_x, feature._tooltip.scale_y], translationY: feature._tooltip.translation_y,
            label: feature._tooltipLabel.text, expectedLabel: stoppedButton.app.get_name(),
            previews: feature._previews.visible, arrow: [arrowX, arrowY,
                feature._tooltipArrow.width, feature._tooltipArrow.height],
            expectedCenterX: iconX + stoppedButton._icon.width / 2,
            expectedTipY: stoppedButton._bar.y - 4 * scale});
        if (mode === 'shots')
            await shot('taskbar-tooltip', stoppedButton._bar, 80 * scale);
        const previews = feature._previews;
        const previewCards = () => previews.get_children().slice(0, -1).flatMap(row => row.get_children());
        const thumbnailClones = actor => (actor instanceof Clutter.Clone ? [actor] : [])
            .concat(actor.get_children().flatMap(thumbnailClones));
        await hover(button);
        {
            const [px, py] = previews.get_transformed_position();
            const [bx] = button.get_transformed_position();
            const cards = previewCards();
            const label = previews._nameLabel.text;
            const expectedLabel = button.app.get_name();
            const previewsVisible = previews.visible;
            const tooltipHidden = !feature._tooltip.visible;
            const oneCard = cards.length === 1;
            const labelMatches = label === expectedLabel;
            const cardsContained = cards.every(card => {
                const [cx, cy] = card.get_transformed_position();
                return cx >= px && cy >= py && cx + card.width <= px + previews.width + 0.5 &&
                    cy + card.height <= py + previews.height + 0.5;
            });
            const aboveBar = Math.abs(py + previews.height - (button._bar.y - 8 * scale)) <= 1;
            const centred = Math.abs(px + previews.width / 2 - (bx + button.width / 2)) <= 1;
            check('taskbar: hover previews sit 8px above the bar, centered, with the app name underneath',
                previewsVisible && tooltipHidden && oneCard && labelMatches && cardsContained && aboveBar && centred,
            {previewsVisible, tooltipHidden, oneCard, labelMatches, cardsContained, aboveBar, centred,
                previews: [px, py, previews.width, previews.height], bar: button._bar.y,
                button: bx, buttonWidth: button.width, cards: cards.length,
                cardBoxes: cards.map(card => [...card.get_transformed_position(), ...card.get_transformed_size()]),
                label, expectedLabel, scale, tooltipVisible: feature._tooltip.visible});
        }
        if (mode === 'shots')
            await shot('taskbar-previews-one', previews, 24 * scale);
        pointer.notify_button(now(), Clutter.BUTTON_SECONDARY, Clutter.ButtonState.PRESSED);
        await wait(80);
        pointer.notify_button(now(), Clutter.BUTTON_SECONDARY, Clutter.ButtonState.RELEASED);
        await until('right-click menu opened', () => button._menu?.isOpen, () => {
            const [px, py] = global.get_pointer();
            const target = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, px, py);
            return {menu: !!button._menu, interactive: feature.interactive, hover: button.hover,
                pointer: [px, py], target: `${target}`, targetIsButton: button.contains(target),
                previews: previews.visible, grab: `${global.stage.get_grab_actor?.()}`,
                previewsBox: [...previews.get_transformed_position(), ...previews.get_transformed_size(),
                    previews.translation_y, previews.scale_y],
                card: target ? [...target.get_transformed_position(), ...target.get_transformed_size()] : null,
                buttonBox: [...button.get_transformed_position(), button.width, button.height],
                bar: [button._bar.y, button._bar.height, button._bar.translation_y],
                stage: [global.stage.width, global.stage.height],
                actions: button.get_actions().map(action => `${action}:${action.state ?? ''}`)};
        });
        check('taskbar: menu hides tooltip and previews', !feature._tooltip.visible && !previews.visible);
        const menu = button._menu;
        const menuItems = section => section._getMenuItems().filter(item => item.actor.visible &&
            !item.actor.has_style_class_name('andromeda-taskbar-windows'))
            .flatMap(item => item instanceof PopupMenu.PopupMenuSection ? menuItems(item) : [item]);
        const sides = [St.Side.TOP, St.Side.RIGHT, St.Side.BOTTOM, St.Side.LEFT];
        const corners = [St.Corner.TOPLEFT, St.Corner.TOPRIGHT, St.Corner.BOTTOMRIGHT, St.Corner.BOTTOMLEFT];
        const menuStyle = actor => {
            const node = actor.get_theme_node();
            const content = node.get_content_box(new Clutter.ActorBox({x1: 0, y1: 0,
                x2: actor.width, y2: actor.height}));
            return {width: actor.width / scale, height: actor.height / scale,
                contentHeight: content.get_height() / scale,
                padding: sides.map(side => node.get_padding(side) / scale),
                margin: sides.map(side => node.get_margin(side) / scale),
                radius: corners.map(corner => node.get_border_radius(corner) / scale),
                alpha: node.get_background_color().alpha};
        };
        const menuGroups = target => target._groups.surface._groupRows;
        const menuDetails = (target = menu) => ({open: target.isOpen, pending: !!target._groups?._later,
            cards: target._groups?.surface?._backings.map(card => ({...menuStyle(card), visible: card.visible,
                box: ['x1', 'y1', 'x2', 'y2'].map(key => card.allocation[key])})),
            shadows: target._groups?.surface?._shadows.actors.map(actor => ({opacity: actor.opacity,
                effect: !!actor.get_effect('andromeda-soft-shadow'),
                box: ['x1', 'y1', 'x2', 'y2'].map(key => actor.allocation[key])})),
            container: menuStyle(target.box), spacing: target.box.get_theme_node().get_length('spacing') / scale,
            noIcons: target.actor.has_style_class_name('andromeda-taskbar-menu-no-icons'),
            groups: menuGroups(target).map(group => group.map(item => ({label: item.label?.text,
                ...menuStyle(item), classes: item.style_class,
                y: item.get_transformed_position()[1] / scale}))),
            hairlines: [...target._groups?._separators ?? []].map(([item, separator]) => ({before: item.label?.text,
                ...menuStyle(separator), adjacent: separator.get_next_sibling() === item})),
            stockSeparators: menuItems(target).filter(item => item instanceof PopupMenu.PopupSeparatorMenuItem)
                .map(item => ({...menuStyle(item), classes: item.style_class}))});
        const unifiedContainer = (target, contentWidth = 248) => {
            const style = menuStyle(target.box);
            if (target.actor.has_style_class_name('andromeda-taskbar-app-menu')) {
                // 36 Rev 3 fixes: the bar menu is at least 264 wide; spec 108 Rev 2: wider when its longest
                // label needs it (Large Text). Phone menus stay 216, and so do app icon menus unless their
                // New Window row needs more for its label and New desk button (36 Rev 14).
                const bar = target.actor.has_style_class_name('andromeda-taskbar-bar-menu');
                const row = target._newDeskButton?.visible ? target._newWindowItem.get_preferred_width(-1)[1] / scale : 0;
                const width = bar ? 264 : Math.max(216, Math.ceil(row));
                return (bar ? style.width >= width - 1 : Math.abs(style.width - width) <= 1) && style.alpha === 0 &&
                    style.padding.every(value => value === 0) && style.radius.every(value => value === 24) &&
                    target.box.get_theme_node().get_length('spacing') === 0;
            }
            return Math.abs(style.width - contentWidth - 12) <= 1 && style.alpha > 0 &&
                style.padding.every(value => value === 6) && style.radius.every(value => value === 28) &&
                target.box.get_theme_node().get_length('spacing') === 0;
        };
        const grouped = (target = menu) => {
            if (target._groups?._later || !unifiedContainer(target))
                return false;
            const groups = menuGroups(target);
            const rows = groups.flat();
            const hairs = target._groups._separators;
            const surface = target._groups.surface;
            const cards = surface._backings;
            const shadows = surface._shadows.actors;
            if (cards.length !== groups.length || shadows.length !== cards.length ||
                cards.some(card => !card.visible || card.get_theme_node().get_background_color().alpha === 0) ||
                shadows.some(shadow => !shadow.opacity || !shadow.get_effect('andromeda-soft-shadow') ||
                    shadow.get_parent() !== surface ||
                    surface.get_children().indexOf(shadow) >= surface.get_children().indexOf(cards[0])) ||
                cards.some((card, i) => ['x1', 'y1', 'x2', 'y2'].some(key =>
                    Math.abs(card.allocation[key] - shadows[i].allocation[key]) > 1)))
                return false;
            return menuItems(target).filter(item => item instanceof PopupMenu.PopupSeparatorMenuItem &&
                item !== target._openWindowsHeader).every(item =>
                item.has_style_class_name('andromeda-desktop-menu-separator') && item.height === 0) &&
                hairs.size === groups.length - 1 && groups.every((group, i) =>
                group.every((item, j) => {
                    const style = menuStyle(item);
                    const previous = rows[rows.indexOf(item) - 1];
                    const gap = previous ? (item.get_transformed_position()[1] -
                        previous.get_transformed_position()[1] - previous.get_transformed_size()[1]) / scale : 0;
                    const indented = item.has_style_class_name('andromeda-desktop-menu-no-icon');
                    const start = item.get_text_direction() === Clutter.TextDirection.RTL ? 1 : 3;
                    const radius = group.length === 1 ? [24, 24, 24, 24] : j === 0 ? [24, 24, 4, 4]
                        : j === group.length - 1 ? [4, 4, 24, 24] : [4, 4, 4, 4];
                    const separator = hairs.get(item);
                    const hair = separator && menuStyle(separator);
                    return style.height === 52 &&
                        style.margin.every(value => value === 0) &&
                        // Rows are clear on their group card; only hover/press paint them.
                        style.radius.every((value, corner) => value === radius[corner]) &&
                        (style.alpha === 0 || item.has_style_pseudo_class('hover')) &&
                        item.has_style_class_name('andromeda-desktop-menu-card') &&
                        style.padding.every((value, side) =>
                            value === (side % 2 === 0 ? 0 : indented && side === start ? 44 : 12)) &&
                        Math.abs(gap - (i > 0 && j === 0 ? 8 : 0)) <= 1 &&
                        item.has_style_class_name('andromeda-desktop-menu-first') === (j === 0) &&
                        item.has_style_class_name('andromeda-desktop-menu-last') === (j === group.length - 1) &&
                        item.has_style_class_name('andromeda-desktop-menu-group-gap') === (i > 0 && j === 0) &&
                        (i === 0 || j > 0 || (separator?.get_next_sibling() === item &&
                            hair.contentHeight === 0 && hair.alpha === 0 &&
                            hair.margin.every((value, side) => value === (side === 0 ? 8 : 0))));
                }));
        };
        await until('stock app menu and unified groups settle', () => menu instanceof AppMenu && grouped(),
            () => menuDetails());
        const hoverItem = menu._toggleFavoriteItem;
        const hadHover = hoverItem.has_style_pseudo_class('hover');
        try {
            hoverItem.add_style_pseudo_class('hover');
            const style = menuStyle(hoverItem);
            const radius = menu._desktopItem.visible ? '24,24,4,4' : '24,24,24,24';
            check('taskbar: menu hover retains the 24px group corners on a 52px row',
                style.height === 52 && style.radius.join() === radius &&
                style.margin.every(value => value === 0) && style.alpha > 0 &&
                unifiedContainer(menu), {row: style, container: menuStyle(menu.box)});
        } finally {
            if (!hadHover)
                hoverItem.remove_style_pseudo_class('hover');
        }
        const windowsHidden = target => target._windowSection.numMenuItems === 0 &&
            !target._openWindowsHeader.visible && !target._windowSection.actor.visible;
        const detailsAvailable = !!system.lookup_app('org.gnome.Software.desktop');
        check('taskbar: desktop actions and stock visibility',
            menu._actionSection._getMenuItems().filter(item => item.visible).map(item => item.label.text).join() ===
                'New Incognito Window' && menu._shortcutsItem.visible && menu._newWindowItem.visible &&
            button.app.get_windows().length === 1 && windowsHidden(menu) &&
            [menu._uninstallItem, menu._onGpuMenuItem]
                .every(item => !item.visible) &&
            menu._detailsItem.label.text === 'App info' && menu._detailsItem.visible === detailsAvailable &&
            menu._quitItem.label.text === 'Close' &&
            menu._toggleFavoriteItem.label.text === 'Add to Taskbar' && menu._quitItem.visible);
        check('taskbar: menu shadow on each group card, none on the clear box',
            !menu.box.get_effect('andromeda-soft-shadow') && menu._groups.surface._backings
                .every((backing, i) => !backing.visible ||
                    !!menu._groups.surface._shadows.actors[i]?.get_effect('andromeda-soft-shadow')));
        check('taskbar: right-click menu has no window previews',
            menu._previewItem === undefined && menu._previewScroll === undefined);
        if (mode === 'shots') {
            await until('app menu finished fading in', () => menu.actor.opacity === 255);
            await shot('taskbar-menu', menu.actor);
        }
        const extraProcess = spawn(fixtureIds[2]);
        await until('extra menu window mapped', () => windowFor(extraProcess)?.get_compositor_private()?.mapped);
        await until('open menu stays grouped after deferred window update', () => menu.isOpen &&
            button.app.get_windows().length === 2 && !menu._updateWindowsLaterId &&
            windowsHidden(menu) && grouped(), () => menuDetails());
        feature.closeMenus();
        await move(global.stage.width / 2, global.stage.height / 2);
        feature.hideTooltip();
        Main.activateWindow(pinnedWindow);
        await until('other app focused before two-window click', () => global.display.focus_window === pinnedWindow);
        await click(button);
        await until('unfocused two-window icon click activates its app without opening previews', () =>
            tracker.focus_app === button.app && !previews.visible);
        Main.activateWindow(runningWindow);
        await until('two-window app focused before opening Manage Windows', () => global.display.focus_window === runningWindow);
        await click(button);
        await until('focused two-window icon click opens Manage Windows with a modal grab', () =>
            previews.visible && previews.pinned && !!previews._grab && previewCards().length === 2 &&
            previews.accessible_name === `Manage Windows, ${button.app.get_name()}` &&
            previews.opacity === 255 && previews.scale_x === 1 && previews.scale_y === 1);
        const previewGrab = previews._grab;
        let fadedAfterRelease = false;
        const fadeId = previews.connect('notify::opacity', () => {
            fadedAfterRelease ||= previews.visible && previews._hiding && previews.opacity < 255 &&
                !previews.pinned && !previews._grab &&
                !Main.modalActorFocusStack.some(({grab}) => grab === previewGrab);
        });
        try {
            keyboard.notify_keyval(now(), Clutter.KEY_Escape, Clutter.KeyState.PRESSED);
            keyboard.notify_keyval(now(), Clutter.KEY_Escape, Clutter.KeyState.RELEASED);
            await until('Esc closes Manage Windows and releases its modal', () =>
                !previews.visible && !previews.pinned && !previews._grab);
            check('taskbar: Manage Windows fades after releasing its modal', fadedAfterRelease);
        } finally {
            previews.disconnect(fadeId);
        }

        await until('focused window is first before keyboard open', () =>
            global.display.focus_window === runningWindow && button.app.get_windows()[0] === runningWindow);
        button.grab_key_focus();
        keyboard.notify_keyval(now(), Clutter.KEY_Return, Clutter.KeyState.PRESSED);
        keyboard.notify_keyval(now(), Clutter.KEY_Return, Clutter.KeyState.RELEASED);
        await until('keyboard open skips the focused window and focuses the second card', () =>
            previews.pinned && previews._cards[0]?._previewWindow === runningWindow && previews._cards[1]?.has_key_focus());
        feature.hideTooltip();

        await hover(button);
        await until('two windows show two live rounded previews', () =>
            previews.visible && previewCards().length === 2 && thumbnailClones(previews).length === 2 &&
            thumbnailClones(previews).every(clone => clone.get_parent().get_effect('andromeda-taskbar-window-clip')));
        if (mode === 'shots') {
            await paintFrame();
            await shot('taskbar-previews-two', previews, 24 * scale);
        }
        let destroyedClones = 0;
        for (const clone of thumbnailClones(previews))
            clone.connect('destroy', () => destroyedClones++);
        const extraClone = thumbnailClones(previews).find(clone =>
            clone.source === windowFor(extraProcess).get_compositor_private());
        // Rev 13 added a title/thumbnail stack inside the focus button. The
        // close button stays in the card's sibling overlay, above the plate.
        const closeThumbnail = previewCards().find(card => card.contains(extraClone)).get_last_child().get_first_child();
        check('taskbar: preview close button is 24px', closeThumbnail.width === 24 * scale && closeThumbnail.height === 24 * scale);
        closeThumbnail.emit('clicked', Clutter.BUTTON_PRIMARY);
        await until('closing a window from its preview leaves one card', () =>
            previews.visible && previewCards().length === 1 && thumbnailClones(previews).length === 1 &&
            button.app.get_windows().length === 1);
        feature.hideTooltip();
        check('taskbar: hiding the previews destroys every clone',
            !previews.visible && destroyedClones === 2 && previews.get_n_children() === 0);
        button.popupMenu();
        await until('open menu regroups after window closes', () => menu.isOpen &&
            button.app.get_windows().length === 1 && !menu._updateWindowsLaterId &&
            windowsHidden(menu) && grouped(), () => menuDetails());
        menu._toggleFavoriteItem.emit('activate', null);
        await until('Add to Taskbar writes keyfile favorites', () => global.settings.get_strv('favorite-apps').includes(desktopIds[2]));
        await until('Add to Taskbar menu has finished closing', () => !menu.isOpen && !menu.actor.visible);
        button.popupMenu();
        check('taskbar: Remove from Taskbar row', menu._toggleFavoriteItem.label.text === 'Remove from Taskbar');
        menu._toggleFavoriteItem.emit('activate', null);
        await until('Remove from Taskbar writes keyfile favorites', () => !global.settings.get_strv('favorite-apps').includes(desktopIds[2]));
        await until('Remove from Taskbar menu has finished closing', () => !menu.isOpen && !menu.actor.visible);
        feature.closeMenus();

        const noActionsButton = buttonFor(desktopIds[3]);
        noActionsButton.popupMenu();
        const noActionsMenu = noActionsButton._menu;
        const desktop = ext.stateObj._features.get('desktop');
        const homeAvailable = desktop?._ready && desktop._settings.get_boolean('desktop-icons-enabled') &&
            !desktop.hasApp(desktopIds[3]);
        const newWindowAvailable = noActionsButton.app.state === Shell.AppState.RUNNING &&
            noActionsButton.app.can_open_new_window();
        const systemLabels = [...(newWindowAvailable ? ['New Window'] : []),
            'Add to Taskbar', ...(homeAvailable ? ['Add to home screen'] : []),
            ...(detailsAvailable ? ['App info'] : []), 'Close'];
        await until('no desktop actions hides Shortcuts and preserves shared menu order', () =>
            windowsHidden(noActionsMenu) && !noActionsMenu._uninstallItem.visible &&
            noActionsMenu._actionSection.numMenuItems === 0 &&
            menuGroups(noActionsMenu).flat().map(item => item.label.text).join() === systemLabels.join() &&
            grouped(noActionsMenu), () => menuDetails(noActionsMenu));
        check('taskbar: system rows retain 24px glyphs without desktop actions',
            [noActionsMenu._toggleFavoriteItem, noActionsMenu._detailsItem,
                noActionsMenu._newWindowItem, noActionsMenu._quitItem].filter(item => item.visible).every(item =>
                item._andromedaIcon?.width === 24 * scale), menuDetails(noActionsMenu));
        const extraItem = new PopupMenu.PopupImageMenuItem('Probe extra action', 'utilities-terminal-symbolic');
        noActionsMenu.addMenuItem(extraItem);
        await until('extension tail item preserves the system glyph column', () => grouped(noActionsMenu) &&
            !noActionsMenu._toggleFavoriteItem.has_style_class_name('andromeda-desktop-menu-no-icon') &&
            noActionsMenu._toggleFavoriteItem.get_theme_node().get_padding(St.Side.LEFT) === 12 * scale &&
            extraItem.has_style_class_name('andromeda-desktop-menu-last'), () => menuDetails(noActionsMenu));
        extraItem.destroy();
        await until('removing extension item retains the system glyph column', () => grouped(noActionsMenu) &&
            noActionsMenu._toggleFavoriteItem._andromedaIcon?.width === 24 * scale, () => menuDetails(noActionsMenu));
        feature.closeMenus();

        const otherButton = buttonFor(desktopIds[0]);
        await hover(otherButton);
        otherButton.popupMenu();
        await until('other app menu opened', () => otherButton._menu?.isOpen);
        const [bx, by] = button.get_transformed_position();
        await move(bx + button.width / 2, by + button.height / 2);
        await wait(300);
        check('taskbar: an open app menu stays while the pointer is over an app with a cached menu',
            otherButton._menu.isOpen && !menu.isOpen && button._bar.menuManager.activeMenu === otherButton._menu &&
            button._bar.menuManager._menus.includes(menu));
        pointer.notify_button(now(), Clutter.BUTTON_SECONDARY, Clutter.ButtonState.PRESSED);
        await wait(60);
        pointer.notify_button(now(), Clutter.BUTTON_SECONDARY, Clutter.ButtonState.RELEASED);
        await until('one right-click on the next app closes the first menu and opens its own', () =>
            menu.isOpen && !otherButton._menu.isOpen && button._bar.menuManager.activeMenu === menu);
        await wait(300);
        check('taskbar: the switched app menu stays open after the button is released', menu.isOpen && Main.modalCount === 1);
        check('taskbar: reopened menu refreshes Add to Taskbar label', menu._toggleFavoriteItem.label.text === 'Add to Taskbar');
        favorites.addFavorite(desktopIds[2]);
        await until('open menu follows favorite added', () => menu.isOpen && menu._toggleFavoriteItem.label.text === 'Remove from Taskbar');
        favorites.removeFavorite(desktopIds[2]);
        await until('open menu follows favorite removed', () => menu.isOpen &&
            menu._toggleFavoriteItem.label.text === 'Add to Taskbar' && grouped(), () => menuDetails());
        feature.closeMenus();

        const barMenu = button._bar;
        const barBounds = allocatedBounds(barMenu);
        const emptyX = Math.round(barBounds.x + 24 * scale);
        await move(emptyX, Math.round(barBounds.y + barBounds.height / 2));
        pointer.notify_button(now(), Clutter.BUTTON_SECONDARY, Clutter.ButtonState.PRESSED);
        await wait(60);
        pointer.notify_button(now(), Clutter.BUTTON_SECONDARY, Clutter.ButtonState.RELEASED);
        await until('empty-area right-click opens bar menu', () => barMenu._menu?.isOpen);
        // Spec 108 Rev 1: the desk switches form their own group while the desk pill can show on this bar.
        const deskItems = [barMenu._deskAlwaysShowItem, barMenu._deskShowNameItem].filter(item => item?.visible);
        const items = barMenu._menu._getMenuItems().filter(item => !deskItems.includes(item) && item.visible);
        const switchRows = barMenu._side ? 2 : 3;
        const switches = items.slice(0, switchRows);
        const barCards = barMenu._menu._boxPointer.bin.get_child()?._shadows.actors ?? [];
        check('taskbar: bar menu has bound grouped taskbar switches',
            items.length === switchRows + 3 && switches.every(item => item instanceof PopupMenu.PopupSwitchMenuItem) &&
            items.slice(switchRows).map(item => item.label.text).join() === 'Left,Bottom,Right' &&
            switches[0].label.text === 'Always show Taskbar' && switches[0].state &&
            (barMenu._side ? !barMenu._windowTitlesItem : switches[1] === barMenu._windowTitlesItem &&
                switches[1].label.text === 'Show window titles' &&
                switches[1].state === barMenu.feature._settings.get_boolean('taskbar-window-titles')) &&
            switches.at(-1).label.text === 'Center taskbar items' &&
            switches.at(-1).state === barMenu.feature._settings.get_boolean('taskbar-centered') &&
            switches[0].has_style_class_name('andromeda-desktop-menu-first') &&
            switches.at(-1).has_style_class_name('andromeda-desktop-menu-last') &&
            barMenu._menu.actor.has_style_class_name('andromeda-desktop-menu') &&
            barMenu._menu.actor.has_style_class_name('andromeda-taskbar-menu') &&
            barCards.length === (deskItems.length ? 3 : 2) &&
            barCards.every(card => !!card.get_effect('andromeda-soft-shadow')) &&
            barMenu.menuManager.activeMenu === barMenu._menu);
        const barPopup = barMenu._menu.actor;
        await until('bar menu mapped and faded in', () => barPopup.mapped && barPopup.opacity === 255 &&
            barPopup.scale_x === 1 && !barPopup.get_transition('scale-x') && barPopup.has_allocation());
        check(`taskbar: bar menu is at least 264px with a 52px ${switchRows === 3 ? 'three' : 'two'}-row switch card`,
            unifiedContainer(barMenu._menu) && switches.every(item => item.height === 52 * scale &&
                Math.abs(item.width - barMenu._menu.box.width) <= 1 &&
                menuStyle(item).margin.every(value => value === 0)) &&
            menuStyle(switches[0]).radius.join() === '24,24,4,4' &&
            (barMenu._side || menuStyle(switches[1]).radius.join() === '4,4,4,4') &&
            menuStyle(switches.at(-1)).radius.join() === '4,4,24,24',
        {container: menuStyle(barMenu._menu.box), rows: switches.map(menuStyle), minWidth: 264});
        const popupBounds = allocatedBounds(barPopup);
        check('taskbar: bar menu anchors upward at pointer x',
            barPopup.arrowSide === St.Side.BOTTOM && popupBounds.bottom <= barBounds.y &&
            popupBounds.x <= emptyX && popupBounds.right >= emptyX && !menu.isOpen,
        {popupBounds, barBounds, anchor: allocatedBounds(barMenu._menuAnchor), emptyX});
        button.popupMenu();
        check('taskbar: app menu closes bar menu', menu.isOpen && !barMenu._menu.isOpen);
        feature.closeMenus();
        await until('menus release modal before launcher focus', () => Main.modalCount === 0 &&
            !menu.actor.visible && !barMenu._menu.actor.visible);
        const divider = allocatedBounds(barMenu._dividerB);
        const rowSlots = barMenu.row.get_children();
        const recent = rowSlots.slice(rowSlots.indexOf(barMenu._dividerB) + 1)
            .find(slot => slot.mapped && slot.child?.app)?.child;
        await move(divider.right - 2, divider.y + divider.height / 2);
        await until('divider B near the recent apps hovers the first recent app', () => recent?.hover);
        pointer.notify_button(now(), Clutter.BUTTON_SECONDARY, Clutter.ButtonState.PRESSED);
        pointer.notify_button(now(), Clutter.BUTTON_SECONDARY, Clutter.ButtonState.RELEASED);
        await until('right-click on the recent-app side of divider B opens that app menu', () =>
            recent?._menu?.isOpen && recent._menu.sourceActor === recent && !barMenu._menu.isOpen);
        feature.closeMenus();
        await until('divider menu releases modal before keyboard menu check', () =>
            Main.modalCount === 0 && !recent?._menu?.actor.visible);
        barMenu.launcher.grab_key_focus();
        keyboard.notify_keyval(now(), Clutter.KEY_Menu, Clutter.KeyState.PRESSED);
        keyboard.notify_keyval(now(), Clutter.KEY_Menu, Clutter.KeyState.RELEASED);
        await until('Menu key on launcher opens bar menu', () => barMenu._menu.isOpen);
        feature.closeMenus();
        global.stage.set_key_focus(null);

        const dragFavorites = global.settings.get_strv('favorite-apps');
        try {
            await featureReady(ext, 'app-drawer');
            const drawer = ext.stateObj._features.get('app-drawer');
            // Toggling Always show above rebuilt the bars.
            integrationBar = feature._bars[Main.layoutManager.primaryIndex];
            check('taskbar: drawer gesture starts at the configured monitor scale',
                drawer.beginGesture(integrationBar.monitorIndex));
            drawer.updateGesture(0.3);
            check('taskbar: drawer gesture stacks above the bar before its first frame',
                drawerAboveTaskbar(drawer, integrationBar));
            await paintFrame();
            const [clipX, clipY, clipWidth, clipHeight] = drawer._actor.get_clip();
            check('taskbar: drawer gesture clip ends at the 56px bar',
                drawer._actor.has_clip && clipX === integrationBar.x && clipWidth === integrationBar.width &&
                clipY === monitors[integrationBar.monitorIndex].y && clipY + clipHeight === integrationBar.y);
            drawer.endGesture(false);
            await until('clip gesture settles closed before drawer drag', () =>
                !drawer._actor.visible && !drawer._gesture);
            const openDragSource = async () => {
                drawer.open(integrationBar.launcher);
                await until('drawer app drag source is mapped', () => drawer.isOpen &&
                    drawer._appButtons.get(desktopIds[3])?.mapped);
                await until('drawer open animation settled before drag', () => !drawer.isAnimating);
                const source = drawer._appButtons.get(desktopIds[3]);
                source.grab_key_focus();
                await wait(200);
                check('taskbar: drawer source exposes its app, draggable and icon plate',
                    source._delegate === source && source.app === system.lookup_app(desktopIds[3]) &&
                    !!source._draggable && source.getDragActorSource() === source._iconPlate);
                return source;
            };
            const drawerSource = await openDragSource();
            await dragBefore(drawerSource, buttonFor(desktopIds[1]), async () => {
                await until('real drawer drag closes drawer and opens taskbar gap', () =>
                    !drawer.isOpen && !drawer._grab && drawerSource._dragging && feature._dragging &&
                    !!drawerSource._draggable._grab && integrationBar._dropSource === drawerSource &&
                    integrationBar._dropPositionIndex === 1 && integrationBar._dropSlot?.width === 64 * scale);
                check('taskbar: drawer drag uses a separate icon sprite',
                    drawerSource._draggable._dragActor !== drawerSource.getDragActorSource() &&
                    drawerSource._draggable._dragActor.get_parent() === Main.uiGroup);
                keyboard.notify_keyval(now(), Clutter.KEY_Escape, Clutter.KeyState.PRESSED);
                keyboard.notify_keyval(now(), Clutter.KEY_Escape, Clutter.KeyState.RELEASED);
                await until('canceled drawer drag releases state, grab and placeholder', () =>
                    !drawerSource._dragging && !feature._dragging && !drawerSource._draggable._grab &&
                    !integrationBar._dropSlot && !integrationBar._closingDropSlots.size);
            });
            check('taskbar: canceling drawer drag keeps favorites',
                global.settings.get_strv('favorite-apps').join() === dragFavorites.join());
            const secondSource = await openDragSource();
            const atPress = {same: secondSource === drawerSource, animating: drawer.isAnimating,
                panelY: drawer._sheetMotion.translation_y, source: [...drawerSource.get_transformed_position(),
                    drawerSource.width, drawerSource.height, drawerSource.mapped]};
            const dragDetails = () => ({...atPress, open: drawer.isOpen, dragging: drawerSource._dragging,
                grab: !!drawerSource._draggable._grab, dropSource: `${integrationBar._dropSource}`,
                dropIndex: integrationBar._dropPositionIndex, dropWidth: integrationBar._dropSlot?.width,
                pointer: global.get_pointer().slice(0, 2), feature: feature._dragging});
            await dragBefore(drawerSource, buttonFor(desktopIds[1]), async () => {
                await until('second real drawer drag has a pin placeholder', () =>
                    !drawer.isOpen && integrationBar._dropSource === drawerSource &&
                    integrationBar._dropPositionIndex === 1 && integrationBar._dropSlot?.width === 64 * scale,
                dragDetails);
            });
            await until('real drawer drop pins its app and cleans up drag state', () =>
                global.settings.get_strv('favorite-apps')[1] === desktopIds[3] &&
                !drawerSource._dragging && !feature._dragging && !drawerSource._draggable._grab &&
                !drawerSource._draggable._dragActor && !integrationBar._dropSlot,
            () => ({...dragDetails(), favorites: global.settings.get_strv('favorite-apps')}));
        } finally {
            const drawer = ext.stateObj._features.get('app-drawer');
            drawer?._appButtons.get(desktopIds[3])?.cancelDrag();
            drawer?.close(false);
            global.settings.set_strv('favorite-apps', dragFavorites);
            feature._syncApps();
            await featureReady(ext, 'app-drawer');
        }
        await until('drawer drag fixtures restore the row', () => !integrationBar._dropSlot &&
            !integrationBar._removingButtons.size && [...integrationBar.buttons.values()].every(item => !item._slotAnimating));

        Main.overview.show();
        await until('overview settled for window preview drop', () =>
            Main.overview.visible && !Main.overview.animationInProgress);
        try {
            const dragWindow = windowFor(laterProcess);
            const findPreview = actor => {
                if (actor.metaWindow === dragWindow && actor._delegate === actor && actor._draggable)
                    return actor;
                for (const child of actor.get_children()) {
                    const preview = findPreview(child);
                    if (preview)
                        return preview;
                }
                return null;
            };
            const windowSource = findPreview(Main.overview._overview);
            check('taskbar: real overview window source exposes metaWindow without app',
                !!windowSource?.metaWindow && !windowSource.app);
            integrationBar.handleDragOver(windowSource, null, dropX());
            await until('window preview resolves its app and opens the pin gap', () =>
                integrationBar._dropApp === tracker.get_window_app(windowSource.metaWindow) &&
                integrationBar._dropPositionIndex === 1 && integrationBar._dropSlot?.width === 64 * scale &&
                integrationBar.buttons.get(desktopIds[3])._dropCollapsed);
            check('taskbar: window preview drop is accepted', integrationBar.acceptDrop(windowSource, null, dropX()));
            await until('window preview pins its resolved app at the placeholder', () =>
                global.settings.get_strv('favorite-apps')[1] === desktopIds[3] &&
                !integrationBar._dropSlot && !integrationBar.buttons.get(desktopIds[3])._dropCollapsed);
            integrationBar.handleDragOver(windowSource, null, dropX());
            check('taskbar: pinned window preview excludes its app from the other favorites',
                integrationBar._dropPositionIndex === 1 && integrationBar._dropApp === system.lookup_app(desktopIds[3]));
        } finally {
            feature.clearDropTargets(true);
            global.settings.set_strv('favorite-apps', dragFavorites);
            feature._syncApps();
            Main.overview.hide();
        }
        await until('window preview drop restores favorites and overview', () =>
            !Main.overview.visible && !Main.overview.animationInProgress && !integrationBar._dropSlot &&
            [...integrationBar.buttons.values()].every(item => !item._slotAnimating));

        await dragBefore(buttonFor(desktopIds[1]), buttonFor(desktopIds[0]));
        await until('pinned reorder', () => global.settings.get_strv('favorite-apps')[0] === desktopIds[1]);
        // Let the reordered icons finish moving before reading drop positions again.
        await wait(400);
        await dragBefore(button, buttonFor(desktopIds[0]));
        await until('running app drop pins at position', () => global.settings.get_strv('favorite-apps')[1] === desktopIds[2]);
        await wait(400);

        const dragSource = buttonFor(desktopIds[2]);
        const draggable = dragSource._draggable;
        const [sx, sy] = dragSource.get_transformed_position();
        await move(sx + dragSource.width / 2, sy + dragSource.height / 2);
        pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
        await wait(240);
        await move(sx + dragSource.width / 2, sy - 64 * scale);
        await until('app DND active before monitor rebuild', () => feature._dragging &&
            dragSource._dragging && !!draggable._grab && !!draggable._dragActor);
        const dragActor = draggable._dragActor;
        check('taskbar: app drag actor in uiGroup', Main.uiGroup.get_children().includes(dragActor));
        Main.layoutManager.emit('monitors-changed');
        check('taskbar: monitor rebuild applies final icon states without slot transitions or blur',
            feature._bars.every(bar => unblurredSurface(bar) && [...bar.buttons.values()].every(item =>
                !item._slotAnimating && !item._slot.get_transition('width') &&
                item._slot.get_preferred_width(-1)[1] === fullWidth &&
                item.scale_x === 1 && item.scale_y === 1 && item.opacity === 255)));
        check('taskbar: rebuild clears old icon geometries before deferred sync',
            [runningWindow, windowFor(pinnedProcess)].every(window => !window.get_icon_geometry()[0]));
        check('taskbar: monitor rebuild clears drag state', feature._dragging === false && dragSource._dragging === false);
        await until('rebuild destroys app menu, app binding and deferred grouping after paint', () =>
            menu._app === null && !menu._groups._later && menu._groups._actors.size === 0 &&
            !menu._previewLater && !menu._previewScroll);
        check('taskbar: monitor rebuild removes drag actor and grab', !draggable._grab &&
            !draggable._dragActor && !Main.uiGroup.get_children().includes(dragActor));
        pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
        await until('monitor rebuild restores app buttons', () => feature._bars.length === monitors.length &&
            feature._bars.every(bar => desktopIds.every(id => bar.buttons.has(id))));
        favorites.removeFavorite(desktopIds[1]);
        await until('apps update after monitor rebuild cancels drag', () =>
            feature._bars.every(bar => !bar.buttons.has(desktopIds[1]) && geometry(bar)));
        favorites.addFavoriteAtPos(desktopIds[1], 0);
        await until('favorites restored after monitor rebuild', () =>
            feature._bars.every(bar => bar.buttons.has(desktopIds[1]) && geometry(bar)));
        await until('rebuild and row re-centering refresh icon geometries', () =>
            [runningWindow, windowFor(pinnedProcess)].every(iconGeometryMatches));

        runningWindow.unminimize();
        runningWindow.maximize();
        await ready(runningWindow, 'maximized before lock');
        await until('opaque bar ready before lock', () => opaqueSurface(feature._bars[runningWindow.get_monitor()]));
        const originalBars = [...feature._bars];
        const originalGeometry = originalBars.map(bar => [bar.x, bar.y, bar.width, bar.height]);
        const originalAreas = areas();
        Main.sessionMode.pushMode('unlock-dialog');
        locked = true;
        await until('lock turns off bar input', () => feature._bars.every(bar => !bar.reactive));
        check('taskbar: lock preserves feature and bar actors', ext.stateObj._features.get('taskbar') === feature &&
            feature._bars.every((bar, i) => bar === originalBars[i]));
        check('taskbar: lock keeps work areas', sameAreas(originalAreas));
        check('taskbar: lock keeps bar geometry and strut registration', feature._bars.every((bar, i) =>
            Main.layoutManager._trackedActors.some(data => data.actor === bar && data.affectsStruts) &&
            JSON.stringify([bar.x, bar.y, bar.width, bar.height]) === JSON.stringify(originalGeometry[i])));
        check('taskbar: lock disables input', feature._bars.every(bar => !bar.reactive &&
            !bar.launcher.reactive && !bar.launcher.can_focus &&
            [...bar.buttons.values()].every(item => !item.reactive && !item.can_focus)));
        await until('lock keeps every taskbar surface opaque', () =>
            feature._bars.every(expectedSurface), surfaceDetails);
        Main.sessionMode.popMode('unlock-dialog');
        await featureReady(ext);
        locked = false;
        await until('unlock restores bar input', () => feature._bars.every(bar => bar.reactive));
        check('taskbar: unlock keeps work areas and actors', sameAreas(originalAreas) &&
            feature._bars.every((bar, i) => bar === originalBars[i] && bar.reactive));
        await until('unlock restores opaque maximized monitor', () =>
            opaqueSurface(feature._bars[runningWindow.get_monitor()]));

        const primaryBar = feature._bars[Main.layoutManager.primaryIndex];
        const liveDrawer = await featureReady(ext, 'app-drawer');
        primaryBar.launcher.emit('clicked', 1);
        await until('launcher opens the drawer from the desktop', () => liveDrawer.isOpen && !liveDrawer.isAnimating &&
            !Main.overview.visible && feature._controls._stateAdjustment.value === ControlsState.HIDDEN &&
            feature._launcherExpanded && primaryBar.launcher.checked);
        primaryBar.launcher.emit('clicked', 1);
        await until('launcher closes the drawer', () => !liveDrawer.isOpen && !liveDrawer.isAnimating &&
            !Main.overview.visible && !feature._launcherExpanded && !primaryBar.launcher.checked);
        Main.overview.show();
        await until('window picker settled before launcher click', () => Main.overview.visible &&
            !Main.overview.animationInProgress && feature._controls._stateAdjustment.value === ControlsState.WINDOW_PICKER);
        await until('overview keeps every bar opaque', () =>
            Main.overview.visible && feature._bars.every(expectedSurface), surfaceDetails);
        check('taskbar: dash hidden with no preferred height', !feature._dash.visible &&
            feature._dash.get_preferred_height(monitors[Main.layoutManager.primaryIndex].width)[1] === 0);
        check('taskbar: bars visible above overview below shield', feature._bars.every(bar => bar.visible && bar.mapped &&
            Main.uiGroup.get_children().indexOf(bar) > Main.uiGroup.get_children().indexOf(Main.layoutManager.overviewGroup) &&
            Main.uiGroup.get_children().indexOf(bar) < Main.uiGroup.get_children().indexOf(Main.layoutManager.screenShieldGroup)));
        primaryBar.launcher.emit('clicked', 1);
        await until('launcher switches the window picker to the drawer', () => liveDrawer.isOpen && !liveDrawer.isAnimating &&
            feature._launcherExpanded && primaryBar.launcher.checked && !Main.overview.visible &&
            !Main.overview.animationInProgress && feature._controls._stateAdjustment.value === ControlsState.HIDDEN);
        liveDrawer.close();
        await until('drawer and overview hidden before fullscreen', () => !liveDrawer.isOpen && !liveDrawer.isAnimating &&
            !Main.overview.visible && global.window_group.visible);
        await until('leaving overview restores opaque maximized monitor', () =>
            opaqueSurface(feature._bars[runningWindow.get_monitor()]));
        Main.activateWindow(runningWindow);
        // Record every work area the transition publishes: a strut that drops for one frame
        // resizes maximized windows behind the fullscreen one, and a single read can miss it.
        const fullscreenAreas = [];
        const workAreasId = global.display.connect('workareas-changed', () => fullscreenAreas.push(areas()));
        runningWindow.make_fullscreen();
        await until('fullscreen hides bar', () => runningWindow.fullscreen && !feature._bars[runningWindow.get_monitor()].visible);
        await paintFrame();
        await paintFrame();
        global.display.disconnect(workAreasId);
        check('taskbar: fullscreen keeps strut', sameAreas(originalAreas) &&
            fullscreenAreas.every(seen => JSON.stringify(seen) === JSON.stringify(originalAreas)),
        {now: areas(), seen: fullscreenAreas, before: originalAreas});
        const rebuildState = () => ({windowGroupVisible: global.window_group.visible,
            startupPending: feature._startupPending, held: feature.held, bars: feature._bars.map(bar => ({
                monitor: bar.monitorIndex, fullscreen: Main.layoutManager.monitors[bar.monitorIndex]?.inFullscreen,
                hidden: bar._hidden, ...actorDiagnostic(bar),
                chrome: Main.layoutManager._trackedActors.filter(data => data.actor === bar).map(data => ({
                    monitor: data.monitorIndex ?? data.monitor?.index ?? null,
                    allocationMonitor: Main.layoutManager.monitors.find(monitor => {
                        const box = data.actor.allocation;
                        const x = (box.x1 + box.x2) / 2, y = (box.y1 + box.y2) / 2;
                        return x >= monitor.x && x < monitor.x + monitor.width &&
                            y >= monitor.y && y < monitor.y + monitor.height;
                    })?.index ?? null,
                    affectsStruts: data.affectsStruts, trackFullscreen: data.trackFullscreen}))}))});
        const {topBarActor} = await import(`file://${ext.path}/lib/topBars.js`);
        const barStates = () => monitors.map(({index, inFullscreen}) => ({monitor: index, inFullscreen,
            taskbar: feature._bars[index]?.visible ?? null, topBar: topBarActor(index)?.visible ?? null}));
        const checkRebuild = async which => {
            // The top bar is rebuilt later in the same frame, so read both bars just before each paint.
            const painted = [];
            const barPaintId = global.stage.connect('before-paint', () => painted.push(barStates()));
            try {
                Main.layoutManager.emit('monitors-changed');
                const bars = barStates();
                check(`taskbar: rebuilt taskbars follow fullscreen immediately (${which})`,
                    bars.every(({inFullscreen, taskbar: bar}) => bar === !inFullscreen), {bars});
                await paintFrame();
                await paintFrame();
                // Shell looks every bar's monitor up again here.
                Main.layoutManager._updateVisibility();
                await paintFrame();
            } finally {
                global.stage.disconnect(barPaintId);
            }
            check(`taskbar: rebuilt bars follow fullscreen in every painted frame (${which})`, painted.length > 0 &&
                painted.every(bars => bars.every(({inFullscreen, taskbar: bar, topBar}) =>
                    bar === !inFullscreen && topBar === !inFullscreen)), {painted});
        };
        log(`taskbar: before fullscreen rebuild ${JSON.stringify(rebuildState())}`);
        Main.layoutManager.emit('monitors-changed');
        check('taskbar: rebuild on fullscreen monitor hides bar immediately', feature._bars.every(bar =>
            bar.visible === !monitors[bar.monitorIndex].inFullscreen), rebuildState());
        await paintFrame();
        log(`taskbar: first paint after fullscreen rebuild ${JSON.stringify(rebuildState())}`);
        await checkRebuild('first monitor');
        await until('fullscreen rebuild keeps work areas', () => sameAreas(originalAreas));
        runningWindow.unmake_fullscreen();
        await until('fullscreen exit restores bar', () => feature._bars[runningWindow.get_monitor()].visible);
        if (monitors.length > 1) {
            const originalMonitor = runningWindow.get_monitor();
            const otherMonitor = (originalMonitor + 1) % monitors.length;
            runningWindow.move_to_monitor(otherMonitor);
            await until('window moves to other monitor before fullscreen', () => runningWindow.get_monitor() === otherMonitor);
            runningWindow.make_fullscreen();
            await until('fullscreen hides both bars on other monitor', () =>
                runningWindow.fullscreen && monitors[otherMonitor].inFullscreen &&
                feature._bars[otherMonitor]?.visible === false && topBarActor(otherMonitor)?.visible === false);
            await checkRebuild('second monitor');
            runningWindow.unmake_fullscreen();
            await until('window exits fullscreen on other monitor', () => !runningWindow.fullscreen);
            runningWindow.move_to_monitor(originalMonitor);
            await until('window returns maximized to original monitor', () =>
                runningWindow.get_monitor() === originalMonitor && runningWindow.is_maximized() &&
                !monitors[otherMonitor].inFullscreen);
        }

        await move(global.stage.width / 2, global.stage.height / 2);
        global.stage.set_key_focus(null);
        const settingsBar = feature._bars[Main.layoutManager.primaryIndex];
        settingsBar.popupMenu(settingsBar.x + 24 * scale);
        await until('settings menu settled before switching struts', () => settingsBar._menu?.isOpen &&
            settingsBar._menu.actor.mapped && settingsBar._menu.actor.opacity === 255);
        settingsBar._alwaysShowItem.toggle();
        check('taskbar: bar switch writes isolated settings', !settings.get_boolean('taskbar-always-show'));
        await until('autohide rebuild removes bottom struts', () => feature._bars.every((bar, i) =>
            !bar._alwaysShow && bar._edge && area(i).y + area(i).height === monitors[i].y + monitors[i].height &&
            Main.layoutManager._trackedActors.some(data => data.actor === bar &&
                !data.affectsStruts && !data.trackFullscreen)));
        const autoBars = [...feature._bars];
        let autoBar = autoBars[runningWindow.get_monitor()];
        const autoMonitor = monitors[autoBar.monitorIndex];
        runningWindow.maximize();
        await until('maximized window reaches monitor bottom', () => {
            const rect = runningWindow.get_frame_rect();
            return rect.y + rect.height === autoMonitor.y + autoMonitor.height;
        });
        const overlapAt = now();
        const overlapHidden = await poll(() => !autoBar.visible &&
            autoBar.translation_y === 56 * scale && autoBar._edge.visible && autoBar._edge.height === 1 &&
            autoBar._edge.width === autoMonitor.width, 100 + adjustAnimationTime(motionTime(300)) + 100);
        check('taskbar: overlap hides bar after 100ms check and 300ms slide', overlapHidden,
            {waited: (now() - overlapAt) / 1000, visible: autoBar.visible,
                translation: autoBar.translation_y, edge: autoBar._edge.visible,
                overlapPending: !!autoBar._overlapId, hidePending: !!autoBar._hideId});
        const resting = feature.getBarRect(autoBar.monitorIndex);
        check('taskbar: hidden bar exposes resting geometry', resting.x === autoMonitor.x &&
            resting.y === autoMonitor.y + autoMonitor.height - 56 * scale &&
            resting.width === autoMonitor.width && resting.height === 56 * scale);
        feature.queueIconGeometry();
        await until('hidden autohide bar keeps minimize target at resting position', () =>
            !feature._iconGeometryLater && iconGeometryMatches(runningWindow));
        await minimizeToIcon(runningWindow, 'maximized icon minimize with hidden bar');
        runningWindow.unminimize();
        await ready(runningWindow, 'autohide unminimize');
        await until('unminimize restores maximized overlap', () => !runningWindow.minimized && !autoBar.visible);
        await move(autoMonitor.x + 24 * scale, autoMonitor.y + autoMonitor.height - 1);
        await until('bottom edge reveals bar', () => autoBar.visible && autoBar.translation_y === 0 &&
            !autoBar._edge.visible);
        await move(autoMonitor.x + autoMonitor.width / 2, autoMonitor.y + autoMonitor.height / 2);
        await wait(150);
        check('taskbar: pointer leave waits 400ms before hiding', autoBar.visible && autoBar.translation_y === 0);
        await until('pointer leave hides after delay and slide', () => !autoBar.visible && autoBar._edge.visible);
        Main.overview.show();
        await until('overview forces autohide bar shown', () => autoBar.visible && autoBar.translation_y === 0);
        Main.overview.hide();
        await until('overview close restores overlap hiding', () => !autoBar.visible);
        feature.setLauncherExpanded(true);
        await until('drawer expanded state forces overlapping bar shown', () => autoBar.visible && autoBar.translation_y === 0);
        feature.setLauncherExpanded(false);
        await until('drawer close restores overlap hiding', () => !autoBar.visible);
        runningWindow.make_fullscreen();
        await until('autohide fullscreen hides bar and edge', () => {
            // Fullscreen can hide the panel and rebuild every bar. Resolve the live
            // bar on each poll; the retired actor has already lost its edge.
            autoBar = feature._bars[runningWindow.get_monitor()];
            return runningWindow.fullscreen && autoBar?._edge && !autoBar.visible && !autoBar._edge.visible;
        });
        runningWindow.unmake_fullscreen();
        await until('fullscreen exit restores hidden-bar edge', () => {
            autoBar = feature._bars[runningWindow.get_monitor()];
            return !runningWindow.fullscreen && autoBar?._edge && !autoBar.visible && autoBar._edge.visible;
        });
        const retiredBars = [...new Set([...autoBars, ...feature._bars])];
        const oldEdges = retiredBars.map(bar => bar._edge).filter(Boolean);
        await until('autohide keeps every surface opaque with a maximized window', () =>
            runningWindow.is_maximized() && feature._bars.every(bar => !bar._alwaysShow && expectedSurface(bar)),
        surfaceDetails);
        settings.set_boolean('taskbar-always-show', true);
        await until('Always show restores 56px bottom struts and removes edges', () => sameAreas(originalAreas) &&
            feature._bars.every(bar => bar._alwaysShow && bar.visible && !bar._edge) &&
            !Main.layoutManager._trackedActors.some(data => retiredBars.includes(data.actor) || oldEdges.includes(data.actor)));
        check('taskbar: autohide rebuild releases window handlers and timeouts', retiredBars.every(bar =>
            bar._destroying && bar._windows.size === 0 && !bar._overlapId && !bar._hideId));
        await until('Always show restores opaque maximized monitor', () =>
            opaqueSurface(feature._bars[runningWindow.get_monitor()]));
        runningWindow.unmaximize();
        pinnedWindow.maximize();
        await until('maximized pinned fixture stays opaque before disable', () =>
            pinnedWindow.is_maximized() && opaqueSurface(feature._bars[pinnedWindow.get_monitor()]));

        // Exercise the confirmed-session state without confirming a real logout.
        feature._endingSession = true;
        feature.syncVisibility();
        await until('confirmed session stashes every bar without releasing struts', () =>
            sameAreas(originalAreas) && feature._bars.every(bar => !bar.visible && !bar.reactive &&
                !bar.launcher.reactive && bar.translation_y === 56 * scale && !bar._edge?.visible && !!bar._strut));
        feature.syncVisibility();
        check('taskbar: autohide cannot reveal after session confirmation', feature._bars.every(bar => !bar.visible));
        const disabledBars = [...feature._bars];
        const disabledStruts = disabledBars.map(bar => bar._strut);
        const sharedConfirm = Main.endSessionDialog._confirm;
        const dash = feature._dash;
        const patchedHeight = dash.get_preferred_height;
        const disablingActor = runningWindow.get_compositor_private();
        const disablingBefore = minimizeCompletions.get(disablingActor) ?? 0;
        await minimizeWindow(runningWindow);
        await until('custom minimize active before disable', () =>
            feature._minimizeTransitions.get(disablingActor)?.transition.is_playing());
        restoreFeatures = disableFeatures(ext, ['taskbar']);
        await until('disabled removes bars and struts', () => !ext.stateObj._features.has('taskbar') &&
            !Main.layoutManager._trackedActors.some(data =>
                disabledBars.includes(data.actor) || disabledStruts.includes(data.actor)) &&
            monitors.every((_, i) => area(i).height === originalAreas[i].height + 56 * scale));
        check('taskbar: disabled dash has no redisplay override', !Object.hasOwn(dash, '_queueRedisplay'));
        check('taskbar: disabling clears window handlers', disabledBars.every(bar => bar._windows.size === 0));
        check('taskbar: dialog feature retains shared end-session confirmation',
            Main.endSessionDialog._confirm === sharedConfirm);
        check('taskbar: disabling clears touched windows icon geometries',
            [runningWindow, windowFor(pinnedProcess)].every(window => !window.get_icon_geometry()[0]));
        check('taskbar: disabling cancels deferred icon geometry',
            !feature._iconGeometryLater && feature._iconWindows.size === 0);
        check('taskbar: disabling removes drag monitor, placeholder and overflow menus',
            !feature._dragMonitor &&
            disabledBars.every(bar => !bar._dropSlot && !bar._overflowMenu && !bar._overflowButtons.size));
        check('taskbar: disabling releases minimize hook and transitions',
            feature._stockMinimizeId === 0 && feature._minimizeTransitions.size === 0);
        check('taskbar: disabling completes an active minimize exactly once',
            minimizeCompletions.get(disablingActor) === disablingBefore + 1 &&
            !Main.wm._minimizing.has(disablingActor) && disablingActor.scale_x === 1 &&
            disablingActor.scale_y === 1 && disablingActor.opacity === 255);
        runningWindow.unminimize();
        await ready(runningWindow, 'disabled taskbar unminimize');
        const stockActor = runningWindow.get_compositor_private();
        const stockBefore = minimizeCompletions.get(stockActor) ?? 0;
        await minimizeWindow(runningWindow);
        const stockTransition = stockActor.get_transition('opacity');
        const stockSampled = await poll(() => stockTransition?.get_elapsed_time() >= adjustAnimationTime(125),
            adjustAnimationTime(400) + 100);
        check('taskbar: disabled taskbar restores stock 400ms fade',
            stockSampled && stockTransition.duration === adjustAnimationTime(400) && stockActor.opacity < 255 &&
            Main.wm._minimizing.has(stockActor),
            {duration: stockTransition?.duration, elapsed: stockTransition?.get_elapsed_time(), opacity: stockActor.opacity});
        await poll(() => stockTransition.get_elapsed_time() >= adjustAnimationTime(300), adjustAnimationTime(400) + 100);
        check('taskbar: stock minimize still runs at 300ms after disable',
            stockTransition.get_elapsed_time() < stockTransition.duration &&
            Main.wm._minimizing.has(stockActor) && minimizeCompletions.get(stockActor) === stockBefore,
            {duration: stockTransition.duration, elapsed: stockTransition.get_elapsed_time(),
                minimizing: Main.wm._minimizing.has(stockActor), completions: minimizeCompletions.get(stockActor)});
        const stockDone = await poll(() => !Main.wm._minimizing.has(stockActor),
            Math.max(1000, stockTransition.duration - stockTransition.get_elapsed_time() + 70));
        check('taskbar: restored stock minimize completes once and resets actor',
            stockDone && minimizeCompletions.get(stockActor) === stockBefore + 1 && !Main.wm._minimizing.has(stockActor) &&
            stockActor.scale_x === 1 && stockActor.scale_y === 1 && stockActor.opacity === 255,
            {elapsed: stockTransition.get_elapsed_time(), minimizing: Main.wm._minimizing.has(stockActor),
                completions: minimizeCompletions.get(stockActor), scale: stockActor.scale_x, opacity: stockActor.opacity});
        const width = monitors[Main.layoutManager.primaryIndex].width;
        check('taskbar: teardown removes its dash override and desks keeps the dash collapsed',
            !Object.hasOwn(dash, 'get_preferred_height') && dash.get_preferred_height !== patchedHeight &&
            !dash.visible && dash.get_preferred_height(width).every(height => height === 0));
        const desksEnabled = settings.get_user_value('desks-enabled');
        try {
            settings.set_boolean('desks-enabled', false);
            Main.overview.show();
            await until('overview settled before checking restored dash', () => Main.overview.visible && !Main.overview.animationInProgress);
            const dashHeight = dash.get_preferred_height(width)[1];
            check('taskbar: stock dash restored after both overrides are removed',
                dash.visible && dash.get_preferred_height !== patchedHeight && dashHeight > 0, {dashHeight, visible: dash.visible});
        } finally {
            Main.overview.hide();
            if (desksEnabled)
                settings.set_value('desks-enabled', desksEnabled);
            else
                settings.reset('desks-enabled');
        }
    } finally {
        await restoreFeatures?.().catch(error => check('features come back after the step', false, [String(error)]));
        const taskbar = ext.stateObj._features.get('taskbar');
        ext.stateObj._features.get('app-drawer')?.close(false);
        taskbar?.closeMenus();
        taskbar?.hideTooltip();
        if (completedMinimizeDescriptor)
            Object.defineProperty(global.window_manager, 'completed_minimize', completedMinimizeDescriptor);
        else
            delete global.window_manager.completed_minimize;
        if (appearancePaintId)
            global.stage.disconnect(appearancePaintId);
        if (locked) {
            Main.sessionMode.popMode('unlock-dialog');
            await featureReady(ext);
        }
        pointer?.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
        pointer?.notify_button(now(), Clutter.BUTTON_SECONDARY, Clutter.ButtonState.RELEASED);
        // Mutter queues virtual events to its input thread; disposing the device
        // before they dispatch segfaults in notify_button_in_impl.
        await wait(200);
        pointer?.run_dispose();
        Main.overview.hide();
        for (const child of children) {
            try {
                child.force_exit();
            } catch (error) {
                log(`taskbar: fixture cleanup ${error.message}`);
            }
        }
        if (savedFavorites)
            global.settings.set_value('favorite-apps', savedFavorites);
        else
            global.settings.reset('favorite-apps');
        const deleteErrors = [];
        for (const file of files) {
            try {
                file.delete(null);
            } catch (error) {
                if (!error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
                    deleteErrors.push(`${file.get_path()}: ${error.message}`);
            }
        }
        await featureReady(ext, 'taskbar');
        if (savedAlwaysShow)
            settings.set_value('taskbar-always-show', savedAlwaysShow);
        else
            settings.reset('taskbar-always-show');
        if (savedPhone)
            settings.set_value('phone-enabled', savedPhone);
        else
            settings.reset('phone-enabled');
        if (savedMinimizeEffect)
            settings.set_value('minimize-effect', savedMinimizeEffect);
        else
            settings.reset('minimize-effect');
        if (savedAlwaysShowDesks)
            settings.set_value('taskbar-desk-pill-always-show', savedAlwaysShowDesks);
        else
            settings.reset('taskbar-desk-pill-always-show');
        await singleDesk.restore();
        await until('fixtures and overview cleared after taskbar checks', () =>
            children.every(child => !windowFor(child)) && !Main.overview.visible &&
            global.window_group.visible && Main.modalCount === 0);
        const stageWarnings = taskbarStageWarnings();
        log(`taskbar: stage-view warnings during the step at scale ${requestedScale}: ` +
            `${stageWarnings.total} in all, ` +
            `${stageWarnings.taskbar} with taskbar actors unallocated`);
        check('taskbar: no stage-view relayout warnings with taskbar actors unallocated',
            stageWarnings.taskbar === 0,
            {total: stageWarnings.total, scale: requestedScale});
        await restoreScale?.();
        check('taskbar: fixture files removed', deleteErrors.length === 0, deleteErrors);
    }
    const newErrors = errors(errorOffset);
    check('taskbar: no new Shell errors, allocation or shader cache warnings', newErrors.length === 0, newErrors);
}

export {taskbar, taskbarDrag, taskbarEdgeTargets, taskbarPressSquish};
