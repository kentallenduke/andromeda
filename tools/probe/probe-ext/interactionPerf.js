import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import {TransientSignalHolder} from 'resource:///org/gnome/shell/misc/signalTracker.js';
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

export async function qsStyleChain(ext, check, {wait, poll, log, featureReady, checkKeyboardMenuFocus}) {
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
    const widgets = [...styleWidgets(boxPointer)];
    const cold = countColdWidgets(widgets);
    const descendants = new Set(widgets.filter(child => child !== boxPointer));
    check('QS styles: every BoxPointer widget has a theme node before first open', cold === 0, {cold});

    const seat = global.stage.context.get_backend().get_default_seat();
    const keyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
    const pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const {x, y, width, height} = Main.layoutManager.primaryMonitor;
    const outside = [Math.round(x + width / 2), Math.round(y + height / 2)];
    const [savedX, savedY] = global.get_pointer();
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
    let firstOpen = true;
    let styleChanged = 0;
    try {
        actor.connectObject('notify::pseudo-class', () => changes.push('menu pseudo-class'),
            'notify::style', () => changes.push('menu inline style'), owner);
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
        await checkKeyboardMenuFocus(check, 'QS styles', menu, keyboard);
        await wait(300);
        check('QS styles: menu and BoxPointer emit zero style notifications',
            changes.length === 0, {changes});
    } finally {
        actor.disconnectObject(owner);
        boxPointer.disconnectObject(owner);
        for (const child of descendants)
            child.disconnectObject(owner);
        if (menu.isOpen)
            menu.close({animate: false});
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
            try {
                await measure('unmaximize', superArrow(Clutter.KEY_Down), 400,
                    () => isFloating() && sameFrame(floating) && grabSettled());
            } catch (error) {
                const {x, y, width, height} = window.get_frame_rect();
                throw new Error(`${error.message} ${JSON.stringify({floating, frame: {x, y, width, height},
                    isFloating: isFloating(), settled: grabSettled(), focused: global.display.focus_window === window})}`);
            }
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

// The top bar's fade waits for its own monitor's first paint. Flip the target during that wait, and paint the other
// monitor meanwhile. Run with PERF_SCENARIOS=bar-fade-flip and MONITOR2.
async function barFadeFlip(ext, check, {window, wait, poll, log, requireSoon}) {
    ext.stateObj._settings.set_boolean('secondary-top-bar-enabled', true);
    const bar = ext.stateObj._features.get('status-bar');
    const layout = Main.layoutManager;
    await requireSoon(() => bar._states.size === layout.monitors.length, 'not every monitor has a top bar');
    const states = [...bar._states.values()];
    const settled = (state, alpha) => state.fill.alpha === alpha && !state.fillTimeline && !state.fillHold;
    const flip = (name, ok, details) => check(`bar-fade-flip: ${name}`, ok, details, false, {fatal: false});
    const owner = {};
    let painting = null, onHold = null, releases = [], othersPainted = 0, alphas = [], current = null;
    const {_syncFill: syncFill, _releaseFillHold: releaseHold} = bar;
    bar._syncFill = function (state, ...args) {
        const held = state.fillHold;
        syncFill.call(this, state, ...args);
        if (!state.fillHold || state.fillHold === held)
            return;
        states.find(other => other !== state)?.surface.queue_redraw();
        const action = onHold;
        onHold = null;
        action?.();
    };
    bar._releaseFillHold = function (state) {
        if (state.fillHold)
            releases.push({bar: state.monitorIndex, paint: painting?.monitorIndex ?? null});
        releaseHold.call(this, state);
    };
    // Connected before any hold, so this runs ahead of the hold's own handler.
    global.stage.connectObject('after-paint', (_stage, view) => {
        painting = states.find(state => state.surface.peek_stage_views().includes(view)) ?? null;
        if (painting === current)
            alphas.push(painting.fill.alpha);
        else if (current?.fillHold)
            othersPainted++;
    }, 'after-update', () => { painting = null; }, owner);
    const step = async (name, action, alpha, hold = null) => {
        releases = [];
        alphas = [];
        othersPainted = 0;
        onHold = hold;
        action();
        await wait(150);
        const done = await poll(() => settled(current, alpha), 2500, 25);
        await wait(300);
        const result = {releases, othersPainted, frames: alphas.length, alpha: current.fill.alpha,
            range: [Math.min(...alphas), Math.max(...alphas)]};
        log(`bar-fade-flip: ${name} ${JSON.stringify(result)}`);
        flip(`${name} settles`, done && settled(current, alpha), result);
        flip(`${name} leaves the other bars alone`, states.every(state => state === current || settled(state, 0)));
        flip(`${name} never starts on another monitor's paint`,
            releases.every(release => release.paint === null || release.paint === release.bar), releases);
        return {...result, flipped: hold !== null && onHold === null};
    };
    try {
        for (const state of states) {
            current = state;
            const monitor = layout.monitors[state.monitorIndex];
            const at = `monitor ${monitor.index} at ${global.display.get_monitor_scale(monitor.index).toFixed(3)}`;
            window.unmaximize();
            window.move_to_monitor(monitor.index);
            window.move_resize_frame(true, monitor.x + 200, monitor.y + 200, 800, 500);
            await requireSoon(() => window.get_monitor() === monitor.index && window.get_frame_rect().y > monitor.y + 100,
                `the fixture did not move to ${at}`);
            await wait(600);
            let started = 0, painted = 0;
            const count = result => {
                started += result.releases.filter(release => release.paint === release.bar).length;
                painted += result.othersPainted;
            };
            count(await step(`${at}: maximize`, () => window.maximize(), 1));
            count(await step(`${at}: restore`, () => window.unmaximize(), 0));
            flip(`${at}: the bar's own paint starts both fades`, started === 2, {started});
            for (const delay of [0, 16, 50, 120]) {
                await step(`${at}: maximize, restore after ${delay} ms`, () => {
                    window.maximize();
                    GLib.timeout_add(GLib.PRIORITY_DEFAULT, delay, () => {
                        window.unmaximize();
                        return GLib.SOURCE_REMOVE;
                    });
                }, 0);
            }
            // Minimizing changes the target at once, without waiting for the client to resize.
            const up = await step(`${at}: flip back before black`, () => window.maximize(), 0, () => window.minimize());
            flip(`${at}: a fade to black dropped while it waits never shows`, up.flipped && up.range[1] === 0, up);
            await step(`${at}: unminimize`, () => window.unminimize(), 1);
            const down = await step(`${at}: flip back before clear`, () => window.minimize(), 1, () => window.unminimize());
            flip(`${at}: a fade to clear dropped while it waits never shows`, down.flipped && down.range[0] === 1, down);
            count(await step(`${at}: last restore`, () => window.unmaximize(), 0));
            log(`bar-fade-flip: ${at} other monitor painted ${painted} times while a fade waited`);
        }
    } finally {
        global.stage.disconnectObject(owner);
        delete bar._syncFill;
        delete bar._releaseFillHold;
    }
}

function* styleWidgets(root) {
    if (root instanceof St.Widget)
        yield root;
    for (const child of root.get_children())
        yield* styleWidgets(child);
}

function needsThemeNode(widget) {
    return !widget.peek_theme_node();
}

function countColdWidgets(widgets) {
    return widgets.filter(needsThemeNode).length;
}

function tapChord(keyboard, symbol, modifiers, time) {
    for (const modifier of modifiers) {
        setKey(keyboard, modifier, true, time);
        time = now();
    }
    tapKey(keyboard, symbol, time);
    for (const modifier of modifiers.toReversed())
        setKey(keyboard, modifier, false);
}

async function clickPrimary(button, wait, time) {
    button(true, time);
    try {
        await wait(45);
    } finally {
        button(false);
    }
}

function watchFrames(view, frames, owner, annotate) {
    let updateAt, painted;
    global.stage.connectObject('before-update', (_stage, updatedView) => {
        if (updatedView !== view)
            return;
        updateAt = now();
        painted = null;
    }, 'after-paint', (_stage, paintedView) => {
        if (paintedView === view) {
            painted = {t_us: now(), stage_update_us: null};
            annotate(painted, updateAt);
            frames.push(painted);
        }
    }, 'after-update', (_stage, updatedView) => {
        if (updatedView === view && painted && updateAt !== undefined)
            painted.stage_update_us = now() - updateAt;
    }, owner);
}

async function withDrawerSample(drawer, run) {
    const root = drawer._actor;
    const sample = {
        destroyed: false,
        checkAlive() {
            if (this.destroyed)
                throw new Error('Drawer was destroyed during the sample');
        },
    };
    root.connectObject('destroy', () => { sample.destroyed = true; }, sample);
    try {
        await run(sample);
        sample.checkAlive();
    } finally {
        if (!sample.destroyed)
            root.disconnectObject(sample);
    }
}

async function typeDrawerQuery(drawer, keyboard, letters, measure) {
    const entry = drawer._entry;
    const text = entry.clutter_text;
    let query = '';
    for (const [i, letter] of [...letters].entries()) {
        const symbol = Clutter.unicode_to_keysym(letter.codePointAt(0));
        query += letter;
        await measure(query, `key:${i + 1}`, time => tapKey(keyboard, symbol, time), 170,
            () => entry.get_text() === query, text, entry);
    }
}

function scenarioRunner({ext, only, reps, settleMs, wait, requireSoon, log, check,
    move, center, frames, interactions, pseudoCounts}) {
    // Fixed tails keep animation and deferred work in the attribution window.
    // Setup input (such as opening the drawer before typing) stays outside it.
    return async (scenario, exercise, recover, needsAndromeda = false) => {
        if (only && !only.includes(scenario))
            return;
        if (needsAndromeda && !ext) {
            log(`SKIP ${scenario} needs Andromeda`);
            return;
        }
        log(`interaction-perf: ${scenario} START`);
        const stopPseudoCount = pseudoCounts ? startPseudoCount() : null;
        try {
            for (let rep = 0; rep < reps; rep++) {
                const events = [];
                const measure = async (sub, input, tail = 250, settled = null, text = null, entry = null,
                    sample = null, timeoutMs = 0, textReady = settled) => {
                    const input_us = [];
                    let firstFrame = null;
                    let entryDestroyed = false;
                    sample?.checkAlive();
                    const textSignals = entry && new TransientSignalHolder(entry);
                    // IBus can return the key after the first paint following input.
                    const onTextChanged = () => {
                        if (!sample?.destroyed && textReady())
                            firstFrame ??= frames.length;
                    };
                    let textId;
                    if (textSignals) {
                        textSignals.connect('destroy', () => { entryDestroyed = true; });
                        text.connectObject('text-changed', onTextChanged, textSignals);
                    } else {
                        textId = text?.connect('text-changed', onTextChanged);
                    }
                    try {
                        const t0_us = now();
                        await input(t0_us, time => input_us.push(time));
                        await wait(tail);
                        sample?.checkAlive();
                        if (settled) {
                            const complete = () => {
                                sample?.checkAlive();
                                if (entryDestroyed)
                                    throw new Error('Search entry was destroyed during the sample');
                                return settled() && (!text || (firstFrame !== null && frames.length > firstFrame));
                            };
                            const message = timeoutMs
                                ? `${sub} did not settle within ${timeoutMs} ms` : `${sub} did not settle`;
                            await requireSoon(complete, message, timeoutMs ? t0_us + timeoutMs * 1000 : undefined);
                        }
                        sample?.checkAlive();
                        const event = {scenario, rep, sub, t0_us, t1_us: now()};
                        if (input_us.length)
                            event.input_us = input_us;
                        if (text)
                            event.text_paint_us = frames[firstFrame].t_us;
                        events.push(event);
                        return event;
                    } finally {
                        if (textId)
                            text.disconnect(textId);
                        if (!entryDestroyed)
                            textSignals?.destroy();
                    }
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
    const only = GLib.getenv('PERF_SCENARIOS')?.split(',');
    // Mutter restores a fixture that was never dragged or resized to 0,0.
    if (only?.includes('window-maximize'))
        only.push('window-drag', 'window-resize');
    let recordBar = !!only;
    // The top bar's black fill and a tiled window's top corners, as painted in each frame.
    const barState = () => {
        const state = features.get('status-bar')?._states?.get(Main.panel);
        if (!state)
            return null;
        const corners = [];
        for (const layer of features.get('window-tiling')?._fillets?.values() ?? []) {
            for (const [corner, {actor}] of layer._corners) {
                if (corner.startsWith('top'))
                    corners.push(actor.opacity / 255);
            }
        }
        return {alpha: state.fill.alpha, opaque: state.opaque, fading: !!state.fillTimeline, corners,
            light: Main.panel.has_style_class_name('chromeos-status-bar-light')};
    };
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
    const chord = (symbol, modifiers, time) => tapChord(keyboard, symbol, modifiers, time);
    const requireState = (value, message) => {
        if (!value)
            throw new Error(message);
    };
    const requireSoon = async (predicate, message) => requireState(await poll(predicate, 2500, 25), message);
    const idleClock = async () => {
        const start = now();
        await requireSoon(() => now() - (frames.at(-1)?.t_us ?? start) >= 150_000,
            'measured view did not go 150 ms without painting');
    };
    const overviewClosed = () => !Main.overview.visible && !Main.overview.animationInProgress;
    const click = time => clickPrimary(button, wait, time);

    const run = scenarioRunner({ext, only, reps, settleMs, wait, requireSoon, log, check,
        move, center, frames, interactions, pseudoCounts});

    try {
        if (ext) {
            const settings = ext.stateObj._settings;
            settings.set_boolean('taskbar-always-show', true);
            settings.set_boolean('app-drawer-enabled', true);
            if (GLib.getenv('PERF_LIGHT_OVERVIEW') === '1')
                settings.set_boolean('dynamic-color-light-overview', true);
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
        watchFrames(view, frames, owner, painted => {
            if (recordBar) {
                painted.bar = barState();
                painted.window_animating = !!windows[0]?.get_compositor_private() && !windowMotionDone(windows[0]);
            }
        });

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
        await run('drawer-type-text-paint', async measure => {
            await prepareDrawer();
            await withDrawerSample(drawer, async sample => {
                await typeDrawerQuery(drawer, keyboard, 'settings', (_query, ...args) => measure(...args, sample));
                // Keep the clear outside the measured search window.
                sample.checkAlive();
                chord(Clutter.KEY_a, [Clutter.KEY_Control_L]);
                tap(Clutter.KEY_BackSpace);
                await requireSoon(() => {
                    sample.checkAlive();
                    return !drawer._entry.get_text();
                }, 'drawer search did not clear');
                await closeDrawer();
                sample.checkAlive();
            });
        }, recoverDrawer, true);

        const runOverview = (scenario, closeOnly = false) => run(scenario, async measure => {
            const toggle = ext ? time => chord(Clutter.KEY_o, [Clutter.KEY_Super_L], time) : drawerKey;
            const opened = () => Main.overview.visible && !Main.overview.animationInProgress;
            const openTail = 600;
            if (closeOnly) {
                toggle();
                await wait(openTail);
                await requireSoon(opened, 'overview did not open');
                await idleClock();
            } else {
                await measure('open', toggle, openTail, opened);
            }
            await measure('close', toggle, 500, overviewClosed);
        }, () => Main.overview.hide());
        await runOverview('overview-open');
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
        // The popup's shadow must come from idle preparation, not from its first paint.
        const {shadowStats} = ext ? await import(`file://${extensionPath}/lib/softShadow.js`) : {};
        const measurePrepared = async (scenario, open) => {
            const before = shadowStats?.preparations;
            await open();
            check(`interaction-perf: ${scenario} built no shadow while opening`, shadowStats?.preparations === before,
                {before, after: shadowStats?.preparations}, false, {fatal: false});
        };
        const runSwitcher = (scenario, mode) => run(scenario, async measure => {
            requireState(windows.length > 1 && (!ext || switcher), 'window switcher or fixture windows unavailable');
            firstWorkspace();
            const initial = windows[0];
            initial.activate(global.get_current_time());
            await requireSoon(() => global.display.focus_window === initial, 'switcher fixture did not focus');
            const workspace = manager.get_active_workspace();
            setKey(keyboard, Clutter.KEY_Alt_L, true);
            await wait(55);
            try {
                if (mode === 'tap') {
                    await idleClock();
                    // Release before the 150 ms popup delay. The press need not paint.
                    await measure('press', time => tap(Clutter.KEY_Tab, time), 40);
                } else {
                    await measurePrepared(scenario, () =>
                        measure('press', time => tap(Clutter.KEY_Tab, time), 300, switcherOpened));
                    if (mode === 'hold') {
                        await requireSoon(() => !ext || !switcher._timeline, 'switcher open animation did not end');
                        await idleClock();
                    }
                }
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
        await runSwitcher('alt-tab');
        firstWorkspace();

        const taskbar = features.get('taskbar');
        await run('taskbar-hover', async measure => {
            const bar = taskbar?._bars.find(item => item.monitorIndex === monitorIndex);
            const icon = bar?.buttons.get(GROUP_DESKTOP_ID);
            requireState(icon && icon.app.get_windows().length > 1, 'no taskbar icon with multiple fixture windows');
            move(center);
            await requireSoon(() => !icon.hover && !taskbar._previews.visible && !icon._slotAnimating, 'taskbar icon did not settle');
            const target = actorCenter(icon);
            await measurePrepared('taskbar-hover', () => measure('hover', time => move(target, time), 800,
                () => taskbar._previews.visible && taskbar._previews.button === icon));
            await measure('leave', time => move(center, time), 450, () => !taskbar._previews.visible);
        }, () => taskbar?._previews?.close(), true);

        await runSwitcher('alt-tab-hold', 'hold');
        await runSwitcher('alt-tab-tap', 'tap');
        await runOverview('overview-close-idle', true);

        // A touchpad swipe from the overview back to a maximized window: the top bar turns black on the way.
        const swipeWindow = windows[0];
        const stills = GLib.getenv('PERF_STILLS');
        if (stills) {
            const background = new Gio.Settings({schema_id: 'org.gnome.desktop.background'});
            for (const key of ['picture-uri', 'picture-uri-dark'])
                background.set_string(key, Gio.File.new_for_path(stills).get_uri());
            await wait(3000);
            await features.get('dynamic-color')?.whenIdle();
        }
        // Slowed down, so a screenshot shows the frame it was asked for.
        const slowdown = 20;
        let stillSet = 0;
        const saveStills = async release => {
            const settings = St.Settings.get();
            const factor = settings.slow_down_factor;
            settings.slow_down_factor = slowdown;
            stillSet++;
            try {
                const start = now();
                release();
                for (const time of [0, 40, 80, 120, 160, 220, 300]) {
                    await wait(Math.max(0, time * slowdown - (now() - start) / 1000));
                    const taken = Math.round((now() - start) / 1000 / slowdown);
                    const stream = Gio.File.new_for_path(`${out}/swipe-${stillSet}-${String(time).padStart(3, '0')}.png`)
                        .replace(null, false, Gio.FileCreateFlags.NONE, null);
                    await new Shell.Screenshot().screenshot_area(monitor.x, monitor.y, monitor.width,
                        Math.round(monitor.height / 3), stream);
                    stream.close(null);
                    log(`interaction-perf: still ${time} taken=${taken} ${JSON.stringify(barState())}`);
                }
                await poll(overviewClosed, 15000, 50);
            } finally {
                settings.slow_down_factor = factor;
            }
        };
        const restyled = {};
        let restyles = 0;
        const watchStyles = actor => {
            if (actor instanceof St.Widget)
                actor.connectObject('style-changed', () => restyles++, restyled);
            actor.get_children().forEach(watchStyles);
        };
        const unwatchStyles = actor => {
            if (actor instanceof St.Widget)
                actor.disconnectObject(restyled);
            actor.get_children().forEach(unwatchStyles);
        };
        await run('overview-swipe-close', async measure => {
            requireState(swipeWindow?.get_compositor_private(), 'no fixture window to maximize');
            firstWorkspace();
            swipeWindow.activate(global.get_current_time());
            swipeWindow.maximize();
            await requireSoon(() => swipeWindow.is_maximized() && windowMotionDone(swipeWindow), 'fixture did not maximize');
            Main.overview.show();
            await requireSoon(() => Main.overview.visible && !Main.overview.animationInProgress, 'overview did not open');
            await idleClock();
            const tracker = {confirmSwipe() {}};
            const phases = {};
            restyles = 0;
            recordBar = true;
            watchStyles(Main.panel);
            Main.overview.connectObject('hiding', () => { phases.hiding_us = now(); },
                'hidden', () => { phases.hidden_us = now(); }, restyled);
            try {
                await measure('swipe', async () => {
                    Main.overview._gestureBegin(tracker);
                    for (let i = 1; i <= 12; i++) {
                        Main.overview._gestureUpdate(tracker, 1 - i * 0.05);
                        await wait(8);
                    }
                }, 0);
                if (stills) {
                    await saveStills(() => Main.overview._gestureEnd(tracker, 250, 0));
                    return;
                }
                await measure('release', () => Main.overview._gestureEnd(tracker, 250, 0), 800, overviewClosed);
            } finally {
                Main.overview.disconnectObject(restyled);
                unwatchStyles(Main.panel);
                recordBar = !!only;
                swipeWindow.unmaximize();
            }
            log(`interaction-perf: overview-swipe-close ${JSON.stringify({...phases, restyles})}`);
        }, () => Main.overview.hide());
        if (only?.includes('bar-fade-flip'))
            await barFadeFlip(ext, check, {window: windows[0], wait, poll, log, requireSoon});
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

function watchWarmups(extension, startupUs, log) {
    const queues = new Map([
        ['quick-settings-edit', features => features.get('quick-settings')?._edit?._needsPrebuild],
        ['quick-settings-styles', features => {
            const feature = features.get('quick-settings');
            return feature?._styleOwner ? feature._styleWarmStack !== null : undefined;
        }],
        ['quick-settings-static-icons', features => {
            const feature = features.get('quick-settings');
            return feature ? !!feature._staticIconsIdle : undefined;
        }],
        ['drawer-styles', features => features.get('app-drawer')?._styleWarmup?.pending],
        ['search-rows', features => features.get('app-drawer')?._rowWarmup?.pending],
        ['date-menu', features => features.get('calendar')?._styleWarmup?.pending],
        ['overview-prebuild', features => {
            const overview = features.get('desks')?._overview;
            if (overview?._prebuildWarmup?.pending)
                return true;
            // Opening overview cancels the queue and synchronously takes any partial build.
            return overview?._prebuilt ? false : undefined;
        }],
    ]);
    const previous = new Map();
    const completed = new Set();
    let inputStarted = false;
    const sample = () => {
        const features = extension()?.stateObj?._features;
        if (!features)
            return GLib.SOURCE_CONTINUE;
        for (const [name, pending] of queues) {
            const state = pending(features);
            if (previous.get(name) === true && state === false) {
                // The first input cancels pending work, which also clears `pending`.
                log(inputStarted ? `warmup: ${name} ended after input`
                    : `warmup: ${name} done ${((now() - startupUs) / 1000).toFixed(2)}`);
                completed.add(name);
            }
            previous.set(name, state);
        }
        return GLib.SOURCE_CONTINUE;
    };
    sample();
    const source = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 25, sample);
    const stop = () => {
        GLib.source_remove(source);
        sample();
        for (const name of queues.keys()) {
            if (!completed.has(name)) {
                const status = previous.get(name) ? 'pending' : 'completion not observed';
                log(`warmup: ${name} ${status}`);
            }
        }
        log('warmup: drawer-search-provider completion is not observable');
    };
    return {sample, stop, inputStarting: () => {
        sample();
        inputStarted = true;
    }};
}

function watchFirstStyles(roots) {
    const owner = {};
    const watched = new Set();
    const unstyled = new Set();
    let styleChanged = 0;
    const watch = (actor, beforeInput) => {
        if (watched.has(actor))
            return;
        watched.add(actor);
        actor.connectObject('child-added', (_parent, child) => watch(child, false),
            'destroy', () => watched.delete(actor), owner);
        if (actor instanceof St.Widget) {
            if (beforeInput && needsThemeNode(actor)) {
                if (actor.mapped)
                    unstyled.add(actor);
                actor.connectObject('notify::mapped', () => {
                    if (actor.mapped)
                        unstyled.add(actor);
                }, owner);
            }
            actor.connectObject('style-changed', () => styleChanged++, owner);
        }
        for (const child of actor.get_children())
            watch(child, beforeInput);
    };
    roots.forEach(root => watch(root, true));
    const stop = () => {
        for (const actor of watched)
            actor.disconnectObject(owner);
        return {unstyled: unstyled.size, style_changed: styleChanged};
    };
    return {watch, stop};
}

function freshNode(log) {
    const sheet = St.ThemeContext.get_for_stage(global.stage).get_theme().default_stylesheet;
    const size = sheet.query_info('standard::size', Gio.FileQueryInfoFlags.NONE, null).get_size();
    log(`interaction-perf: freshNode stylesheet=${sheet.get_path() ?? sheet.get_uri()} size_bytes=${size}`);
    const count = 300;
    const group = new Clutter.Actor();
    group.hide();
    Main.layoutManager.uiGroup.add_child(group);
    const times = [];
    try {
        for (let i = 0; i < count; i++) {
            const widget = new St.Widget({style_class: `probe-fresh-node-${i}`});
            group.add_child(widget);
            if (!needsThemeNode(widget))
                throw new Error('Fresh node widget already has a theme node');
            const start = now();
            // St matches the selectors at the first property lookup, not when it creates the node.
            widget.get_theme_node().lookup_double('probe-missing', false);
            times.push(now() - start);
        }
    } finally {
        group.destroy();
    }
    times.sort((a, b) => a - b);
    const median = (times[count / 2 - 1] + times[count / 2]) / 2;
    const p90 = times[Math.ceil(count * 0.9) - 1];
    log(`interaction-perf: freshNode count=${count} median=${median} µs p90=${p90} µs`);
}

const FIRST_SCENARIOS = new Set(['search', 'drawer', 'quick-settings', 'date-menu', 'overview']);

function checkFirstDeadline(startUs, deadlineUs) {
    const lateUs = startUs - deadlineUs;
    if (lateUs > 250_000)
        throw new Error(`First action started ${(lateUs / 1000).toFixed(3)} ms after its deadline`);
}

function drawerSurfaceVisible(drawer) {
    const {_panel: panel, _surface: surface, _sheetRect: rect, _sheetMotion: motion} = drawer;
    if (!panel.mapped || !panel.get_paint_opacity() || (surface.enabled && surface._alpha <= 0))
        return false;
    // The reveal can set the alpha before the translated sheet enters its clip.
    const clip = drawer._side ? drawer._sideGeometry.clip : rect;
    const x = rect.x + motion.translation_x;
    const y = rect.y + motion.translation_y;
    return x < clip.x + clip.width && x + rect.width > clip.x &&
        y < clip.y + clip.height && y + rect.height > clip.y;
}

function menuSurfaceVisible(menu, reveal) {
    if (!menu.isOpen || !menu.box.mapped || menu.box.get_paint_opacity() <= 0)
        return false;
    if (!reveal?.running)
        return true;
    const outline = reveal.visible;
    return outline && outline.width > 0 && outline.height > 0 && outline.opacity > 0;
}

function drawerResultsVisible(drawer, query) {
    if (drawer._renderedQuery !== query || drawer._renderedGeneration !== drawer._generation ||
        !drawer._results.mapped || drawer._results.get_paint_opacity() <= 0)
        return false;
    // Sections can still be fully transparent after the results container fades in.
    for (const row of drawer._resultRows.values()) {
        if (row.mapped && row.get_paint_opacity() > 0)
            return true;
    }
    return false;
}

async function firstUse(scenario, delayMs, startupUs, ext, {out, wait, log, inputDevices, warmups}) {
    const layout = Main.layoutManager;
    const scale = global.display.get_monitor_scale(layout.primaryIndex);
    const requestedScale = Number(GLib.getenv('PROBE_SCALE') || 1);
    log(`interaction-perf: scale=${scale} requested_scale=${requestedScale} stage=${global.stage.width}x${global.stage.height}`);
    if (!(Math.abs(scale - requestedScale) <= 0.01))
        throw new Error(`Mutter monitor scale ${scale} differs from PROBE_SCALE ${requestedScale}`);
    const features = ext?.stateObj._features ?? new Map();
    const view = global.stage.peek_stage_views()[layout.primaryIndex];
    const owner = {};
    const interactions = [], frames = [];
    let observePaint = null;
    const pseudoCounts = GLib.getenv('PERF_PSEUDO_COUNT') === '1' ? {} : null;
    const seat = global.stage.context.get_backend().get_default_seat();
    const keyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
    inputDevices.push(keyboard);
    const requireSoon = async (test, message, deadline = now() + 2_500_000) => {
        while (!test()) {
            const remaining = deadline - now();
            if (remaining <= 0)
                throw new Error(message);
            await wait(Math.min(25, Math.ceil(remaining / 1000)));
        }
    };
    const actionDeadline = startupUs + delayMs * 1000;
    const waitUntil = async offset => {
        const remaining = Math.ceil((actionDeadline - now()) / 1000 - offset);
        if (remaining > 0)
            await wait(remaining);
    };
    const withCounts = record => async (sub, input, tail, settled, text, entry,
        {roots, signal = null, drawer = null, sample = null, prepared = null, visible = null}) => {
        warmups?.inputStarting();
        const stopPseudoCount = pseudoCounts ? startPseudoCount() : null;
        const styles = watchFirstStyles(roots);
        let changedAt = null;
        const signalId = signal && signal[0].connect(signal[1], () => {
            changedAt ??= frames.length;
        });
        const timeoutMs = entry ? 3000 : 0;
        let paintDeadline = Infinity;
        let prepUs, visibleUs;
        if (visible) {
            observePaint = frame => {
                if (sample?.destroyed || frame.t_us > paintDeadline)
                    return;
                if (prepared?.())
                    prepUs ??= frame.t_us;
                if (visible()) {
                    visibleUs = frame.t_us;
                    observePaint = null;
                }
            };
        }
        const buildRow = entry ? drawer._buildResultRow : null;
        const rowDescriptor = buildRow && Object.getOwnPropertyDescriptor(drawer, '_buildResultRow');
        let rowsBuilt = 0;
        if (buildRow) {
            drawer._buildResultRow = function (...args) {
                const row = buildRow.apply(this, args);
                // Insertion into a mapped section restyles the row before child-added.
                styles.watch(row, false);
                rowsBuilt++;
                return row;
            };
        }
        let event;
        try {
            const complete = () => settled() && (!visible || visibleUs !== undefined) &&
                (!signal || (changedAt !== null && frames.length > changedAt));
            const startInput = time => {
                if (sub === 'open')
                    checkFirstDeadline(time, actionDeadline);
                if (timeoutMs)
                    paintDeadline = time + timeoutMs * 1000;
                return input(time);
            };
            event = await record(sub, startInput, tail, complete, text, entry, sample, timeoutMs, settled);
            event.paint_us = visible ? visibleUs : frames[changedAt].t_us;
            if (visible && sub === 'open')
                event.prep_ms = ((prepUs ?? visibleUs) - event.t0_us) / 1000;
            if (drawer && sub === 'open')
                event.opened_ms = (visibleUs - startupUs) / 1000;
            if (entry)
                event.echo_ms = (event.text_paint_us - event.t0_us) / 1000;
        } finally {
            observePaint = null;
            if (rowDescriptor)
                Object.defineProperty(drawer, '_buildResultRow', rowDescriptor);
            else if (buildRow)
                delete drawer._buildResultRow;
            const counts = styles.stop();
            if (stopPseudoCount)
                pseudoCounts[sub] = stopPseudoCount();
            if (signalId)
                signal[0].disconnect(signalId);
            if (event)
                Object.assign(event, counts);
        }
        event.delay_ms = (event.t0_us - startupUs) / 1000;
        event.requested_delay_ms = delayMs;
        if (buildRow)
            event.rows_built = rowsBuilt;
        log(`first-use: ${scenario} ${sub} ${JSON.stringify(event)}`);
    };

    const check = (name, _passed, detail) => { throw new Error(`${name}: ${detail.error}`); };
    const run = scenarioRunner({reps: 1, settleMs: 0, wait, requireSoon, log, check, frames, interactions});
    watchFrames(view, frames, owner, (frame, updateAt) => {
        frame.frame_start_us = updateAt;
        observePaint?.(frame);
    });
    try {
        await run(scenario, async record => {
            const measure = withCounts(record);
            if (scenario === 'drawer' || scenario === 'search') {
                await waitUntil(0);
                const drawer = features.get('app-drawer');
                if (!drawer)
                    throw new Error('First-use drawer and search require the app drawer');
                await withDrawerSample(drawer, async sample => {
                    await measure('open', time => tapKey(keyboard, Clutter.KEY_Super_L, time), 550,
                        () => drawer.isOpen && !drawer.isAnimating,
                        null, null, {roots: [drawer._actor], drawer, sample,
                            prepared: () => drawer._actor.mapped,
                            visible: () => drawer._monitorIndex === layout.primaryIndex && drawerSurfaceVisible(drawer)});
                    if (scenario === 'search') {
                        await wait(150);
                        sample.checkAlive();
                        await typeDrawerQuery(drawer, keyboard, 'se', (query, ...args) => {
                            sample.checkAlive();
                            return measure(...args, {roots: [drawer._results, ...drawer._parkedRows.values()], drawer, sample,
                                visible: () => drawerResultsVisible(drawer, query)});
                        });
                    }
                });
            } else if (scenario === 'overview') {
                const toggle = ext ? time => tapChord(keyboard, Clutter.KEY_o, [Clutter.KEY_Super_L], time)
                    : time => tapKey(keyboard, Clutter.KEY_Super_L, time);
                await waitUntil(0);
                await measure('open', toggle, 600, () => Main.overview.visible && !Main.overview.animationInProgress,
                    null, null, {roots: [layout.overviewGroup, Main.panel], signal: [Main.overview, 'showing']});
            } else {
                const quickSettings = scenario === 'quick-settings';
                const pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
                inputDevices.push(pointer);
                const button = (down, time = now()) => pointer.notify_button(time, Clutter.BUTTON_PRIMARY,
                    down ? Clutter.ButtonState.PRESSED : Clutter.ButtonState.RELEASED);
                // A new pointer starts in the hot corner; give the motion time to reach the panel.
                await waitUntil(500);
                const item = Main.panel.statusArea[quickSettings ? 'quickSettings' : 'dateMenu'];
                const {menu} = item;
                const reveal = () => features.get('panel-menu-reveal')?._reveals.get(menu);
                pointer.notify_absolute_motion(now(), ...actorCenter(menu.sourceActor ?? item));
                await waitUntil(0);
                await measure('open', time => clickPrimary(button, wait, time), 400,
                    () => menu.isOpen && menu.actor.mapped && !reveal()?.running,
                    null, null, {roots: [menu.actor],
                        prepared: () => menu.isOpen && menu.actor.mapped && reveal()?.running,
                        visible: () => menuSurfaceVisible(menu, reveal())});
            }
        });
    } finally {
        global.stage.disconnectObject(owner);
        if (pseudoCounts) {
            log(`interaction-perf: pseudo-count ${scenario} ${JSON.stringify(pseudoCounts)}`);
            GLib.file_set_contents(`${out}/pseudo-count.json`, JSON.stringify({[scenario]: pseudoCounts}));
        }
        GLib.file_set_contents(`${out}/interactions.json`, JSON.stringify(interactions));
        GLib.file_set_contents(`${out}/frames.json`, JSON.stringify(frames));
    }
}

// The runner selects this entry point only for first-use and fresh-node recordings.
export default class FirstUseProbe extends Extension {
    enable() {
        this._waits = new Map();
        this._inputDevices = [];
        this._restoreOverview = null;
        this._log = null;
        const layout = Main.layoutManager;
        const scenario = GLib.getenv('PERF_FIRST');
        const stock = GLib.getenv('PROBE_NO_ANDROMEDA') === '1';
        if (!layout._startingUp) {
            this._writeLog('ERROR first-use probe missed startup-complete');
            return;
        }
        if (scenario) {
            // Stock can enter its startup animation while extensions load. _run() closes the overview then.
            this._writeLog(`interaction-perf: startup overview open when the probe loads: ${Main.overview.visible}`);
            const original = Object.getOwnPropertyDescriptor(Main.overview, 'runStartupAnimation');
            Main.overview.runStartupAnimation = async () => {};
            this._restoreOverview = () => {
                if (original)
                    Object.defineProperty(Main.overview, 'runStartupAnimation', original);
                else
                    delete Main.overview.runStartupAnimation;
            };
        }
        layout.connectObject('startup-complete', () => {
            const startupUs = now();
            layout.disconnectObject(this);
            this._restoreStartupOverview();
            this._run(scenario, stock, startupUs).catch(error => {
                if (this._waits)
                    this._writeLog(`ERROR ${error}\n${error.stack}`);
            });
        }, this);
    }

    disable() {
        Main.layoutManager.disconnectObject(this);
        this._restoreStartupOverview();
        for (const [source, reject] of this._waits) {
            GLib.source_remove(source);
            reject(new Error('First-use probe disabled'));
        }
        this._waits = null;
        this._log?.close(null);
        this._log = null;
        // Keep the virtual devices until Shell teardown.
    }

    _restoreStartupOverview() {
        this._restoreOverview?.();
        this._restoreOverview = null;
    }

    _writeLog(line) {
        this._log ??= Gio.File.new_for_path(`${GLib.getenv('PROBE_OUT')}/log.txt`).append_to(Gio.FileCreateFlags.NONE, null);
        this._log.write_all(new TextEncoder().encode(`${line}\n`), null);
        console.warn(`probe: ${line}`);
    }

    async _run(scenario, stock, startupUs) {
        const waits = this._waits;
        const log = line => {
            if (this._waits === waits)
                this._writeLog(line);
        };
        const out = GLib.getenv('PROBE_OUT');
        const runtime = GLib.get_user_runtime_dir();
        const extension = () => Main.extensionManager.lookup('andromeda@kent');
        const wait = ms => new Promise((resolve, reject) => {
            const source = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
                waits.delete(source);
                resolve();
                return GLib.SOURCE_REMOVE;
            });
            waits.set(source, reject);
        });
        const delayMs = Number(GLib.getenv('PERF_FIRST_DELAY_MS') || 30000);
        if (GLib.getenv('GSETTINGS_BACKEND') !== 'keyfile')
            throw new Error('First-use probe requires an isolated settings backend');
        if (scenario && !FIRST_SCENARIOS.has(scenario))
            throw new Error(`Unknown PERF_FIRST scenario ${scenario}`);
        if (scenario && (!Number.isInteger(delayMs) || delayMs < 0 || delayMs > 0xffffffff))
            throw new Error('PERF_FIRST_DELAY_MS must be a nonnegative integer in the GLib timeout range');
        const nativeProfile = GLib.getenv('PROBE_NATIVE_PROFILE') === '1';
        const warmups = scenario && !stock ? watchWarmups(extension, startupUs, log) : null;
        try {
            if (nativeProfile)
                GLib.file_set_contents(`${runtime}/native-profile-start`, '');
            const deadline = now() + 10_000_000;
            while (!stock && extension()?.state !== 1) {
                if (now() >= deadline)
                    throw new Error('Andromeda did not enable');
                await wait(25);
            }
            const ext = stock ? null : extension();
            if (stock && extension()?.state === 1)
                throw new Error('Stock first-use probe started with Andromeda enabled');
            log(stock ? 'extension: stock GNOME (Andromeda disabled)' :
                `extension: state=${ext.state} error= mode=${Main.sessionMode.currentMode}`);
            if (scenario) {
                if (Main.overview.visible) {
                    log('interaction-perf: closing the startup overview');
                    Main.overview.hide();
                    while (Main.overview.visible)
                        await wait(25);
                }
                await firstUse(scenario, delayMs, startupUs, ext, {out, wait, log, inputDevices: this._inputDevices, warmups});
            } else {
                if (ext) {
                    await ext.stateObj.featureReady();
                    await ext.stateObj._features.get('dynamic-color')?.whenIdle();
                }
                if (this._waits === waits)
                    freshNode(log);
            }
        } finally {
            warmups?.stop();
            if (nativeProfile)
                GLib.file_set_contents(`${runtime}/native-profile-stop`, '');
        }
        log('DONE');
    }
}
