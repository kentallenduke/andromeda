import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const now = () => GLib.get_monotonic_time();
const GROUP_APP = 'org.probe.PerfGroup';
const GROUP_DESKTOP_ID = `${GROUP_APP}.desktop`;

export async function spawnPerfWindows(extensionPath, children, {desks, per, maximize, waitForWindow, grouped = false, spare = 1}) {
    const manager = global.workspace_manager;
    const windows = [];
    while (manager.n_workspaces < desks + spare)
        manager.append_new_workspace(false, global.get_current_time());
    const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
    const display = global.context.get_wayland_compositor()?.get_wayland_display() ?? GLib.getenv('WAYLAND_DISPLAY');
    launcher.setenv('WAYLAND_DISPLAY', display, true);
    launcher.setenv('GDK_BACKEND', 'wayland', true);
    launcher.unsetenv('DISPLAY');
    launcher.unsetenv('GJS_ENABLE_PROFILER');
    launcher.unsetenv('GJS_TRACE_FD');
    for (let d = 0; d < desks; d++) {
        for (let i = 0; i < per; i++) {
            const id = grouped && d === 0 ? GROUP_APP : `org.probe.Perf${d}x${i}`;
            const argv = ['gjs', '-m', `${extensionPath}/tools/probe/taskbar-window.js`, id];
            if (grouped && d === 0 && i === 0)
                argv.push('--gtk-headerbar');
            const child = launcher.spawnv(argv);
            children.push(child);
            const pid = Number(child.get_identifier());
            const find = () => global.display.list_all_windows().find(window => window.get_pid() === pid);
            await waitForWindow(d, i, () => !!find()?.get_compositor_private()?.mapped);
            const window = find();
            window.change_workspace_by_index(d, false);
            if (maximize)
                window.maximize();
            windows.push(window);
        }
    }
    manager.get_workspace_by_index(0).activate(global.get_current_time());
    return windows;
}

function setKey(keyboard, symbol, down, time = now()) {
    keyboard.notify_keyval(time, symbol, down ? Clutter.KeyState.PRESSED : Clutter.KeyState.RELEASED);
}

export function tapKey(keyboard, symbol, time = now()) {
    setKey(keyboard, symbol, true, time);
    setKey(keyboard, symbol, false);
}

export function titlebarDragStart(window) {
    const frame = window.get_frame_rect();
    const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
    return [Math.round(frame.x + frame.width * 0.4), Math.round(frame.y + 18 * scale)];
}

function positiveInt(name, fallback) {
    const value = Number(GLib.getenv(name) || fallback);
    if (!Number.isSafeInteger(value) || value < 1)
        throw new Error(`${name} must be a positive integer`);
    return value;
}

function actorCenter(actor) {
    if (!actor?.mapped || !actor.has_allocation())
        throw new Error('input target is unavailable');
    const [x, y] = actor.get_transformed_position();
    const [width, height] = actor.get_transformed_size();
    if (!(width > 0 && height > 0))
        throw new Error('input target has an empty allocation');
    return [Math.round(x + width / 2), Math.round(y + height / 2)];
}

export async function qsStyleChain(ext, check, {wait, poll, log, featureReady}) {
    await featureReady(ext);
    const feature = await featureReady(ext, 'quick-settings');
    await ext.stateObj._features.get('dynamic-color')?.whenIdle();
    const {menu} = Main.panel.statusArea.quickSettings;
    const {actor, _boxPointer: boxPointer, sourceActor} = menu;
    const closed = () => !menu.isOpen && !actor.mapped && !boxPointer.mapped;
    // A paused warmup (input not idle) has no idle source but still has queued work:
    // wait for the queue and the editor prebuild to finish, not just for the source.
    const warmed = () => !feature._styleWarmId && feature._styleWarmStack === null && !feature._edit?._needsPrebuild;
    check('QS styles: startup warmup settled with the menu closed',
        await poll(() => closed() && warmed(), 15000, 25),
        {stack: feature._styleWarmStack?.length ?? null, prebuild: !!feature._edit?._needsPrebuild,
            canWarm: feature._canWarmStyle(), idleMs: feature._styleIdleMonitor?.get_idletime(),
            startingUp: Main.layoutManager._startingUp, modalCount: Main.modalCount,
            overview: Main.overview.visible || Main.overview.visibleTarget || Main.overview.animationInProgress,
            open: menu.isOpen, mapped: actor.mapped || boxPointer.mapped, source: !!feature._styleWarmId});
    let cold = 0;
    const descendants = new Set();
    const visit = child => {
        if (child instanceof St.Widget) {
            if (!child.peek_theme_node())
                cold++;
            if (child !== boxPointer)
                descendants.add(child);
        }
        child.get_children().forEach(visit);
    };
    visit(boxPointer);
    check('QS styles: every BoxPointer widget has a theme node before first open', cold === 0, {cold});

    const seat = global.stage.context.get_backend().get_default_seat();
    const keyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
    const pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const {x, y, width, height} = Main.layoutManager.primaryMonitor;
    const outside = [Math.round(x + width / 2), Math.round(y + height / 2)];
    const [savedX, savedY] = global.get_pointer();
    const savedFocus = global.stage.get_key_focus();
    const click = async ([px, py]) => {
        pointer.notify_absolute_motion(now(), px, py);
        await wait(70);
        pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
        await wait(45);
        pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
    };
    const opened = () => menu.isOpen && actor.mapped && boxPointer.mapped && !feature._shadeReveal.running;
    const owner = {};
    const changes = [];
    const menuPseudos = () => (actor.get_style_pseudo_class() ?? '').trim().split(/\s+/)
        .filter(pseudo => pseudo !== 'focus').join(' ');
    let previousPseudos = menuPseudos();
    let firstOpen = true;
    let styleChanged = 0;
    try {
        actor.connectObject('notify::pseudo-class', () => {
            const pseudos = menuPseudos();
            if (pseudos !== previousPseudos)
                changes.push('menu pseudo-class');
            previousPseudos = pseudos;
        }, 'notify::style', () => changes.push('menu inline style'), owner);
        boxPointer.connectObject('notify::pseudo-class', () => changes.push('BoxPointer pseudo-class'),
            'notify::style', () => changes.push('BoxPointer inline style'), owner);
        for (const child of descendants) {
            child.connectObject('style-changed', () => {
                if (firstOpen)
                    styleChanged++;
            }, 'destroy', () => descendants.delete(child), owner);
        }
        for (let i = 1; i <= 2; i++) {
            const sourceReady = await poll(() => sourceActor?.mapped && sourceActor.has_allocation(), 3000, 25);
            check(`QS styles: source actor is mapped and allocated before click ${i}`, sourceReady);
            if (!sourceReady)
                return;
            await click(actorCenter(sourceActor));
            const didOpen = await poll(opened, 2500, 25);
            if (firstOpen) {
                firstOpen = false;
                log(`QS styles: first open BoxPointer descendant style-changed count=${styleChanged}`);
            }
            check(`QS styles: click opens ${i}`, didOpen);
            await click(outside);
            check(`QS styles: click closes ${i}`, await poll(closed, 2500, 25));
        }
        sourceActor.grab_key_focus();
        tapKey(keyboard, Clutter.KEY_Return);
        check('QS styles: Enter opens', await poll(opened, 2500, 25));
        actor.grab_key_focus();
        tapKey(keyboard, Clutter.KEY_Down);
        check('QS styles: Down moves focus into the menu', await poll(() => {
            const focus = global.stage.get_key_focus();
            return focus && focus !== actor && actor.contains(focus);
        }, 2500, 25));
        tapKey(keyboard, Clutter.KEY_Escape);
        check('QS styles: Escape closes', await poll(closed, 2500, 25));
        await wait(300);
        check('QS styles: menu and BoxPointer emit zero style notifications (excluding menu :focus)',
            changes.length === 0, {changes});
    } finally {
        actor.disconnectObject(owner);
        boxPointer.disconnectObject(owner);
        for (const child of descendants)
            child.disconnectObject(owner);
        if (menu.isOpen)
            menu.close({animate: false});
        global.stage.set_key_focus(savedFocus);
        pointer.notify_absolute_motion(now(), savedX, savedY);
    }
}

async function windowInteractions(window, tiling, {run, requireState, requireSoon, view, monitor, monitorIndex,
    center, move, button, tap, chord, overviewClosed, windowMotionDone}) {
    const owner = {};
    const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
    const area = Main.layoutManager.getWorkAreaForMonitor(monitorIndex);
    let grab = Meta.GrabOp.NONE;
    let leftPreview = false;
    let afterMotionPaint;
    let floating;

    const isFloating = () => !window.get_maximize_flags() && !tiling?.getTile(window);
    const sameFrame = rect => {
        const actual = window.get_frame_rect();
        return ['x', 'y', 'width', 'height'].every(key => Math.abs(actual[key] - rect[key]) <= 1);
    };
    // Andromeda's snap assist keeps the drop pending, with the window in the overview, until it is dismissed.
    const assistOpen = () => Main.overview.visible || Main.overview.visibleTarget;
    const grabSettled = () => grab === Meta.GrabOp.NONE && (assistOpen()
        ? !Main.overview.animationInProgress
        : !tiling?._pendingDrop && windowMotionDone(window));
    const clearTile = async () => {
        if (window.get_maximize_flags())
            window.unmaximize();
        else if (tiling?.getTile(window))
            await tiling.untile(window);
    };
    const prepare = async () => {
        requireState(window?.get_window_type() === Meta.WindowType.NORMAL, 'no normal fixture window');
        requireState(window.get_compositor_private(), 'fixture window was unmanaged');
        await clearTile();
        window.activate(global.get_current_time());
        await requireSoon(() => isFloating() && grabSettled() && global.display.focus_window === window,
            'floating fixture did not focus and settle');
        if (!floating) {
            const {width, height} = window.get_frame_rect();
            floating = {x: area.x + Math.round(area.width * 0.08), y: area.y + Math.round(area.height * 0.2), width, height};
        }
        if (!sameFrame(floating))
            window.move_resize_frame(true, floating.x, floating.y, floating.width, floating.height);
        await requireSoon(() => sameFrame(floating) && grabSettled(), 'fixture did not return to its floating frame');
    };
    const recover = async () => {
        Main.overview.hide();
        if (floating && window.get_compositor_private())
            await clearTile();
    };
    const gesture = async (measure, prefix, start, op, travel, releaseTail = 350) => {
        const [x, y] = start;
        const moving = op === Meta.GrabOp.MOVING;
        move(start);
        await requireSoon(() => {
            const actor = window.get_compositor_private();
            requireState(actor, 'fixture window was unmanaged while waiting for pointer focus');
            const picked = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, x, y);
            return picked?.has_pointer && actor.contains(picked);
        }, 'fixture did not receive pointer focus');
        try {
            await measure(`${prefix}press`, time => button(true, time), 60);
            await measure(`${prefix}motion`, async (time, recordInput) => {
                if (moving) {
                    move([x + 24 * scale, y + 12 * scale], time);
                    recordInput(time);
                }
                await requireSoon(() => grab === op, moving ? 'GTK titlebar move grab did not start' :
                    'GTK bottom-right resize grab did not start');
                await travel(recordInput);
            });
        } finally {
            await measure(`${prefix}release`, time => button(false, time), releaseTail, grabSettled);
        }
    };
    const paintTimeout = Math.ceil(3000 / view.get_refresh_rate());
    const pacedMotion = async (start, dx, dy, recordInput) => {
        for (let i = 1; i <= 60; i++) {
            await new Promise(resolve => {
                // On an idle or throttled client, continue without forcing a paint.
                const timer = GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, paintTimeout, () => {
                    afterMotionPaint = null;
                    resolve();
                });
                afterMotionPaint = () => {
                    afterMotionPaint = null;
                    GLib.Source.remove(timer);
                    resolve();
                };
                const time = now();
                move([Math.round(start[0] + dx * i / 60), Math.round(start[1] + dy * i / 60)], time);
                recordInput(time);
            });
        }
    };
    const room = (start, size, end) => end - start - size - Math.round(64 * scale);
    const superArrow = symbol => time => chord(symbol, [Clutter.KEY_Super_L], time);

    global.display.connectObject('grab-op-begin', (_display, grabbed, op) => {
        if (grabbed === window)
            grab = op;
    }, 'grab-op-end', (_display, grabbed) => {
        if (grabbed === window)
            grab = Meta.GrabOp.NONE;
    }, owner);
    global.window_manager.connectObject('show-tile-preview', (_wm, target, rect, index) => {
        leftPreview = target === window && index === monitorIndex && rect.x === area.x && rect.width < area.width;
    }, 'hide-tile-preview', () => { leftPreview = false; }, owner);
    global.stage.connectObject('after-paint', (_stage, paintedView) => {
        if (paintedView === view)
            afterMotionPaint?.();
    }, owner);
    try {
        await run('window-drag', async measure => {
            await prepare();
            const start = titlebarDragStart(window);
            const dx = Math.min(600, room(floating.x, floating.width, area.x + area.width));
            await gesture(measure, '', start, Meta.GrabOp.MOVING,
                recordInput => pacedMotion([start[0] + 24 * scale, start[1] + 12 * scale],
                    dx - 24 * scale, -12 * scale, recordInput));
            requireState(isFloating() && window.get_frame_rect().x >= floating.x + dx - 48 * scale,
                'fixture did not move across the desktop and stay floating');
        }, recover);
        await run('window-resize', async measure => {
            await prepare();
            // GTK's client-side resize band extends beyond the frame into its shadow.
            const frame = window.get_frame_rect();
            const start = [frame.x + frame.width + 2 * scale, frame.y + frame.height + 2 * scale];
            const delta = Math.min(Math.round(300 / Math.SQRT2), room(start[0], 0, area.x + area.width),
                room(start[1], 0, area.y + area.height));
            await gesture(measure, '', start, Meta.GrabOp.RESIZING_SE, recordInput => pacedMotion(start, delta, delta, recordInput));
            const {width, height} = window.get_frame_rect();
            requireState(isFloating() && width >= floating.width + delta - 4 && height >= floating.height + delta - 4,
                'fixture did not grow from its bottom-right corner and stay floating');
        }, recover);
        await run('window-maximize', async measure => {
            await prepare();
            await measure('maximize', superArrow(Clutter.KEY_Up), 400, () => window.is_maximized() && grabSettled());
            await measure('unmaximize', superArrow(Clutter.KEY_Down), 400,
                () => isFloating() && sameFrame(floating) && grabSettled());
        }, recover);
        await run('window-snap', async measure => {
            await prepare();
            leftPreview = false;
            const moveTo = (point, recordInput) => {
                const time = now();
                move(point, time);
                recordInput(time);
            };
            await gesture(measure, '', titlebarDragStart(window), Meta.GrabOp.MOVING, async recordInput => {
                moveTo([monitor.x, center[1]], recordInput);
                await requireSoon(() => leftPreview, 'Mutter did not arm the left-edge tile preview');
                if (tiling?.handlesHalfTiles)
                    await requireSoon(() => tiling._drag?.zone?.side === 'left', "Andromeda did not adopt Mutter's left-edge preview");
            }, 600);
            const snappedLeft = () => {
                if (tiling?.handlesHalfTiles)
                    return tiling.getTile(window) === 'left' && tiling._windows.get(window)?.tile?.side === 'left';
                const frame = window.get_frame_rect();
                return window.get_maximize_flags() === Meta.MaximizeFlags.VERTICAL && frame.x === area.x &&
                    Math.abs(frame.width - area.width / 2) <= 1;
            };
            await requireSoon(snappedLeft, 'left-edge preview armed but the window did not snap on release');
            if (Main.overview.visible || Main.overview.visibleTarget)
                await measure('dismiss-assist', time => tap(Clutter.KEY_Escape, time), 500, overviewClosed);
            await gesture(measure, 'restore-', titlebarDragStart(window), Meta.GrabOp.MOVING,
                recordInput => moveTo(center, recordInput), 600);
            await requireSoon(isFloating, 'window did not float again after dragging out of its tile');
        }, recover);
    } finally {
        global.stage.disconnectObject(owner);
        global.window_manager.disconnectObject(owner);
        global.display.disconnectObject(owner);
    }
}

function startPseudoCount() {
    const owner = {};
    const hooked = new WeakSet();
    const watched = [];
    const destroyed = new WeakSet();
    const states = new WeakMap();
    const parents = new Map();

    const countActors = actor => {
        let count = 1;
        for (const child of actor.get_children())
            count += countActors(child);
        return count;
    };
    const pseudoChanged = widget => {
        if (destroyed.has(widget))
            return;
        const state = states.get(widget);
        const first = widget.has_style_pseudo_class('first-child');
        const last = widget.has_style_pseudo_class('last-child');
        const moves = Number(first !== state.first) + Number(last !== state.last);
        if (!moves)
            return;
        state.first = first;
        state.last = last;

        // A removed child can lose its pseudo-classes after it is detached.
        const parent = widget.get_parent() || state.parent;
        if (!parent || destroyed.has(parent))
            return;
        const names = [];
        for (let actor = parent; actor && names.length < 4; actor = actor.get_parent()) {
            const styleClass = actor instanceof St.Widget && actor.get_style_class_name();
            names.push(styleClass || actor.name || actor.constructor.name);
        }
        const path = names.join(' < ');
        let tally = parents.get(path);
        if (!tally) {
            tally = {path, moves: 0, actors: 0, mappedActors: 0};
            parents.set(path, tally);
        }
        const actors = moves * countActors(widget);
        tally.moves += moves;
        tally.actors += actors;
        if (widget.is_mapped())
            tally.mappedActors += actors;
    };
    const markDestroyed = actor => destroyed.add(actor);
    const hook = (actor, parent) => {
        if (hooked.has(actor)) {
            const state = states.get(actor);
            if (state)
                state.parent = parent;
            return;
        }
        hooked.add(actor);
        watched.push(actor);
        try {
            actor.connectObject('destroy', markDestroyed, 'child-added', hookChild, owner);
            if (actor instanceof St.Widget) {
                states.set(actor, {parent, first: actor.has_style_pseudo_class('first-child'),
                    last: actor.has_style_pseudo_class('last-child')});
                actor.connectObject('notify::pseudo-class', pseudoChanged, owner);
            }
            for (const child of actor.get_children())
                hook(child, actor);
        } catch {
            // An earlier child-added handler may have destroyed this actor.
        }
    };
    const hookChild = (parent, child) => hook(child, parent);
    hook(global.stage, null);

    return () => {
        for (const actor of watched) {
            if (destroyed.has(actor))
                continue;
            try {
                actor.disconnectObject(owner);
            } catch {
                // The actor may already have been disposing when it was hooked.
            }
        }
        const tallies = [...parents.values()];
        let moves = 0, actors = 0, mappedActors = 0;
        for (const tally of tallies) {
            moves += tally.moves;
            actors += tally.actors;
            mappedActors += tally.mappedActors;
        }
        const top = tallies.sort((a, b) => b.mappedActors - a.mappedActors || b.actors - a.actors).slice(0, 20);
        return {moves, actors, mappedActors, top};
    };
}

export async function interactionPerf(ext, check, {out, wait, poll, log, featureReady, probeScale, windowMotionDone}) {
    check('interaction-perf: isolated settings backend', GLib.getenv('GSETTINGS_BACKEND') === 'keyfile');
    const desks = positiveInt('PERF_DESKS', 3);
    const per = positiveInt('PERF_WINDOWS', 4);
    const reps = positiveInt('PERF_REPS', 5);
    const settleMs = Number(GLib.getenv('PERF_SETTLE_MS') || 600);
    if (!Number.isInteger(settleMs) || settleMs < 0 || settleMs > 0xffffffff)
        throw new Error('PERF_SETTLE_MS must be a nonnegative integer in the GLib timeout range');
    const scale = Number(GLib.getenv('PROBE_SCALE') || 1);
    if (scale !== 1)
        await probeScale(check, scale);
    const features = ext?.stateObj._features ?? new Map();
    const extensionPath = ext?.path ?? GLib.getenv('PROBE_EXTENSION_DIR');
    const children = [], interactions = [], frames = [];
    const pseudoCounts = GLib.getenv('PERF_PSEUDO_COUNT') === '1' ? {} : null;
    const manager = global.workspace_manager;
    const seat = global.stage.context.get_backend().get_default_seat();
    const keyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
    const pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const monitor = Main.layoutManager.primaryMonitor;
    const center = [Math.round(monitor.x + monitor.width / 2), Math.round(monitor.y + monitor.height / 2)];
    const view = global.stage.peek_stage_views()[Main.layoutManager.primaryIndex];
    const owner = {};
    const button = (down, time = now()) => pointer.notify_button(time, Clutter.BUTTON_PRIMARY,
        down ? Clutter.ButtonState.PRESSED : Clutter.ButtonState.RELEASED);
    const move = ([x, y], time = now()) => pointer.notify_absolute_motion(time, x, y);
    const point = async actor => {
        move(actorCenter(actor));
        await wait(70);
    };
    const tap = (symbol, time) => tapKey(keyboard, symbol, time);
    const chord = (symbol, modifiers, time) => {
        for (const modifier of modifiers) {
            setKey(keyboard, modifier, true, time);
            time = now();
        }
        tap(symbol, time);
        for (const modifier of modifiers.toReversed())
            setKey(keyboard, modifier, false);
    };
    const requireState = (value, message) => {
        if (!value)
            throw new Error(message);
    };
    const requireSoon = async (predicate, message) => requireState(await poll(predicate, 2500, 25), message);
    const overviewClosed = () => !Main.overview.visible && !Main.overview.animationInProgress;
    const click = async time => {
        button(true, time);
        await wait(45);
        button(false);
    };

    // Fixed tails keep animation and deferred work in the attribution window.
    // Setup input (such as opening the drawer before typing) stays outside it.
    const run = async (scenario, exercise, recover, needsAndromeda = false) => {
        if (needsAndromeda && !ext) {
            log(`SKIP ${scenario} needs Andromeda`);
            return;
        }
        log(`interaction-perf: ${scenario} START`);
        const stopPseudoCount = pseudoCounts ? startPseudoCount() : null;
        try {
            for (let rep = 0; rep < reps; rep++) {
                const events = [];
                const measure = async (sub, input, tail = 250, settled = null) => {
                    const t0_us = now();
                    const input_us = [];
                    await input(t0_us, time => input_us.push(time));
                    await wait(tail);
                    if (settled)
                        await requireSoon(settled, `${sub} did not settle`);
                    const event = {scenario, rep, sub, t0_us, t1_us: now()};
                    if (input_us.length)
                        event.input_us = input_us;
                    events.push(event);
                };
                try {
                    await exercise(measure);
                    interactions.push({scenario, rep, sub: null, t0_us: events[0].t0_us, t1_us: events.at(-1).t1_us},
                        ...events);
                } catch (error) {
                    check(`interaction-perf: ${scenario} ran all reps`, false,
                        {rep, error: String(error)}, false, {fatal: false});
                    try {
                        await recover?.();
                    } catch (recoveryError) {
                        check(`interaction-perf: ${scenario} recovered`, false,
                            {rep, error: String(recoveryError)}, false, {fatal: false});
                    }
                    move(center);
                    await wait(settleMs);
                    return;
                }
                await wait(settleMs);
            }
            log(`interaction-perf: ${scenario} END reps=${reps}`);
        } finally {
            if (stopPseudoCount) {
                const summary = stopPseudoCount();
                pseudoCounts[scenario] = summary;
                log(`interaction-perf: pseudo-count ${scenario} ${JSON.stringify(summary)}`);
            }
        }
    };

    try {
        if (ext) {
            const settings = ext.stateObj._settings;
            settings.set_boolean('taskbar-always-show', true);
            settings.set_boolean('app-drawer-enabled', true);
            await featureReady(ext, 'app-drawer').catch(error => log(`interaction-perf: drawer setup ${error.message}`));
        }
        move(center);
        Main.overview.hide();
        await requireSoon(overviewClosed, 'desktop overview did not close');
        let windows = [];
        try {
            const wm = new Gio.Settings({schema_id: 'org.gnome.desktop.wm.preferences'});
            const count = new GLib.Variant('i', desks);
            if (wm.settings_schema.get_key('num-workspaces').range_check(count)) {
                wm.set_value('num-workspaces', count);
                await requireSoon(() => manager.n_workspaces === desks, 'fixture desk count did not settle');
            }
            windows = await spawnPerfWindows(extensionPath, children, {desks, per, grouped: true, spare: 0,
                waitForWindow: (d, i, predicate) => requireSoon(predicate, `fixture window ${d}-${i} did not map`)});
        } catch (error) {
            log(`interaction-perf: window fixture setup ${error.message}`);
        }
        await features.get('dynamic-color')?.whenIdle();
        await wait(1500);
        log(`interaction-perf: desks=${manager.n_workspaces} windows=${windows.length}/${desks * per} ` +
            `scale=${global.display.get_monitor_scale(Main.layoutManager.primaryIndex)} ` +
            `stage=${global.stage.width}x${global.stage.height} refresh=${view?.get_refresh_rate()} reps=${reps}`);

        // GJS can observe the stage update span. Mutter's mark covers the full
        // dispatch, including work before before-update.
        let updateAt, painted;
        global.stage.connectObject('before-update', (_stage, updatedView) => {
            if (updatedView !== view)
                return;
            updateAt = now();
            painted = null;
        }, 'after-paint', (_stage, paintedView) => {
            if (paintedView === view) {
                painted = {t_us: now(), stage_update_us: null};
                frames.push(painted);
            }
        }, 'after-update', (_stage, updatedView) => {
            if (updatedView === view && painted && updateAt !== undefined)
                painted.stage_update_us = now() - updateAt;
        }, owner);

        const qs = Main.panel.statusArea.quickSettings;
        const date = Main.panel.statusArea.dateMenu;
        const monitorIndex = Main.layoutManager.primaryIndex;
        const closePanel = (menu, measure) => measure('close', time => tap(Clutter.KEY_Escape, time), 350,
            () => !menu.isOpen && !menu.actor.mapped);
        const openPanel = async (item, measure) => {
            await point(item.menu.sourceActor ?? item);
            await measure('open', click, 400, () => item.menu.isOpen && item.menu.actor.mapped);
        };
        const recoverPanel = item => item?.menu?.close({animate: false});
        await run('qs-open', async measure => {
            requireState(qs?.menu, 'Quick Settings is unavailable');
            await openPanel(qs, measure);
            await closePanel(qs.menu, measure);
        }, () => recoverPanel(qs));
        await run('qs-wifi', async measure => {
            const details = features.get('quick-settings')?._details;
            const wifi = [...(details?._pages.values() ?? [])].find(page => page.item.constructor.name === 'NMWirelessToggle');
            requireState(qs?.menu && wifi?.item.visible && wifi.item.menuEnabled, 'no Wi-Fi details tile');
            await openPanel(qs, measure);
            const item = wifi.item;
            await point(item._menuButton.mapped ? item._menuButton : item._box.get_first_child()._title);
            await measure('details', click, 400, () => wifi.menu.isOpen && wifi.menu.actor.mapped && !details.transitioning);
            await point(wifi.menu.box.get_first_child().get_first_child());
            await measure('back', click, 400, () => !wifi.menu.isOpen && !details.transitioning);
            await closePanel(qs.menu, measure);
        }, () => recoverPanel(qs), true);
        await run('datemenu-open', async measure => {
            requireState(date?.menu, 'date menu is unavailable');
            await openPanel(date, measure);
            await closePanel(date.menu, measure);
        }, () => recoverPanel(date));

        const drawer = features.get('app-drawer');
        const drawerState = opening => () => drawer.isOpen === opening && !drawer.isAnimating;
        const drawerKey = time => tap(Clutter.KEY_Super_L, time);
        const prepareDrawer = async () => {
            requireState(drawer, 'app drawer is unavailable');
            move(center);
            drawerKey();
            await requireSoon(drawerState(true), 'drawer did not open');
            await wait(150);
        };
        const closeDrawer = async () => {
            drawerKey();
            await requireSoon(drawerState(false), 'drawer did not close');
        };
        const recoverDrawer = () => drawer?.close(false);
        await run('drawer-open', async measure => {
            requireState(drawer, 'app drawer is unavailable');
            move(center);
            await wait(70);
            await measure('open', drawerKey, 550, drawerState(true));
            await measure('close', drawerKey, 450, drawerState(false));
        }, recoverDrawer, true);
        await run('drawer-scroll', async measure => {
            await prepareDrawer();
            const adjustment = drawer._scroll.vadjustment;
            requireState(adjustment.upper > adjustment.page_size + adjustment.lower, 'drawer grid has no scroll range');
            await point(drawer._scroll);
            const scroll = direction => async time => {
                for (let i = 0; i < 5; i++) {
                    pointer.notify_discrete_scroll(time, direction, Clutter.ScrollSource.WHEEL);
                    await wait(30);
                    time = now();
                }
            };
            await measure('down', scroll(Clutter.ScrollDirection.DOWN));
            const down = adjustment.value;
            requireState(down > adjustment.lower, 'grid did not scroll down');
            await measure('up', scroll(Clutter.ScrollDirection.UP));
            requireState(adjustment.value < down, 'grid did not scroll up');
            await closeDrawer();
        }, recoverDrawer, true);
        await run('drawer-type', async measure => {
            await prepareDrawer();
            let query = '';
            for (const [i, letter] of [...'settings'].entries()) {
                const symbol = Clutter.unicode_to_keysym(letter.codePointAt(0));
                query += letter;
                await measure(`key:${i + 1}`, time => tap(symbol, time), 170, () => drawer._entry.get_text() === query);
            }
            // Keep the clear outside the measured search window.
            chord(Clutter.KEY_a, [Clutter.KEY_Control_L]);
            tap(Clutter.KEY_BackSpace);
            await requireSoon(() => !drawer._entry.get_text(), 'drawer search did not clear');
            await closeDrawer();
        }, recoverDrawer, true);

        await run('overview-open', async measure => {
            const toggle = ext ? time => chord(Clutter.KEY_o, [Clutter.KEY_Super_L], time) : drawerKey;
            await measure('open', toggle, 600, () => Main.overview.visible && !Main.overview.animationInProgress);
            await measure('close', toggle, 500, overviewClosed);
        }, () => Main.overview.hide());
        const firstWorkspace = () => manager.get_workspace_by_index(0).activate(global.get_current_time());
        await run('desk-switch', async measure => {
            requireState(desks > 1 && windows.length >= 2 * per && manager.n_workspaces > 1,
                'two populated fixture desks are required');
            const modifiers = ext ? [Clutter.KEY_Super_L, Clutter.KEY_Control_L] : [Clutter.KEY_Super_L];
            const right = ext ? Clutter.KEY_bracketright : Clutter.KEY_Page_Down;
            const left = ext ? Clutter.KEY_bracketleft : Clutter.KEY_Page_Up;
            for (const [sub, symbol, index] of [['right', right, 1], ['left', left, 0]]) {
                await measure(sub, time => chord(symbol, modifiers, time), 750,
                    () => manager.get_active_workspace_index() === index);
            }
        }, firstWorkspace);

        await windowInteractions(windows[0], features.get('window-tiling'), {run, requireState, requireSoon,
            view, monitor, monitorIndex, center, move, button, tap, chord, overviewClosed, windowMotionDone});

        const switcher = features.get('quick-switch');
        const stockSwitcher = () => Main.uiGroup.get_children().find(actor =>
            actor instanceof St.Widget && actor.has_style_class_name('switcher-popup'));
        const switcherOpened = () => {
            if (ext)
                return switcher?._panel?.mapped;
            const popup = stockSwitcher();
            return popup?.mapped && popup.opacity === 255;
        };
        const switcherClosed = () => ext ? !switcher?._root : !stockSwitcher();
        await run('alt-tab', async measure => {
            requireState(windows.length > 1 && (!ext || switcher), 'window switcher or fixture windows unavailable');
            firstWorkspace();
            const initial = windows[0];
            initial.activate(global.get_current_time());
            await requireSoon(() => global.display.focus_window === initial, 'switcher fixture did not focus');
            const workspace = manager.get_active_workspace();
            setKey(keyboard, Clutter.KEY_Alt_L, true);
            await wait(55);
            try {
                await measure('press', time => tap(Clutter.KEY_Tab, time), 300, switcherOpened);
            } finally {
                await measure('release', time => setKey(keyboard, Clutter.KEY_Alt_L, false, time), 350, switcherClosed);
            }
            await requireSoon(() => {
                const focused = global.display.focus_window;
                return focused && focused !== initial && focused.get_workspace() === workspace &&
                    manager.get_active_workspace() === workspace;
            }, 'Alt+Tab did not focus another window on the same workspace');
        }, () => {
            switcher?.close(false);
            if (!ext)
                stockSwitcher()?.destroy();
        });
        firstWorkspace();

        const taskbar = features.get('taskbar');
        await run('taskbar-hover', async measure => {
            const bar = taskbar?._bars.find(item => item.monitorIndex === monitorIndex);
            const icon = bar?.buttons.get(GROUP_DESKTOP_ID);
            requireState(icon && icon.app.get_windows().length > 1, 'no taskbar icon with multiple fixture windows');
            move(center);
            await requireSoon(() => !icon.hover && !taskbar._previews.visible && !icon._slotAnimating, 'taskbar icon did not settle');
            const target = actorCenter(icon);
            await measure('hover', time => move(target, time), 800,
                () => taskbar._previews.visible && taskbar._previews.button === icon);
            await measure('leave', time => move(center, time), 450, () => !taskbar._previews.visible);
        }, () => taskbar?._previews?.close(), true);
    } finally {
        global.stage.disconnectObject(owner);
        const pacer = features.get('gc-pacing')?.pacer;
        log(`interaction-perf: gc-pacing ${JSON.stringify({enabled: !!pacer, ...pacer?.counters})}`);
        GLib.file_set_contents(`${out}/interactions.json`, JSON.stringify(interactions));
        GLib.file_set_contents(`${out}/frames.json`, JSON.stringify(frames));
        children.forEach(child => child.force_exit());
        if (pseudoCounts)
            GLib.file_set_contents(`${out}/pseudo-count.json`, JSON.stringify(pseudoCounts));
    }
}
