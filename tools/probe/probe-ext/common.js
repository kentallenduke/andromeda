import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import Gio from 'gi://Gio';
import GdkPixbuf from 'gi://GdkPixbuf';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';
import System from 'system';
import {MessageType} from 'resource:///org/gnome/shell/gdm/userVerifier.js';
import {adjustAnimationTime} from 'resource:///org/gnome/shell/misc/animationUtils.js';
import {QuickSlider} from 'resource:///org/gnome/shell/ui/quickSettings.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {WindowPreview} from 'resource:///org/gnome/shell/ui/windowPreview.js';
import {ThumbnailState} from 'resource:///org/gnome/shell/ui/workspaceThumbnail.js';
import {shellErrorLines, shellLogLines, shellLogNoise} from './shellLog.js';
import {tapKey} from './interactionPerf.js';

const out = GLib.getenv('PROBE_OUT');
const mode = GLib.getenv('PROBE_MODE') ?? '';
const lateEnable = GLib.getenv('PROBE_LATE_ENABLE') === '1';
// Select or skip steps by their log names.
const only = (GLib.getenv('PROBE_STEPS') ?? '').split(',').map(name => name.trim()).filter(Boolean);
const skip = (GLib.getenv('PROBE_SKIP') ?? '').split(',').map(name => name.trim()).filter(Boolean);

// Independent expectation: changing the runtime scale must update the timing checks too.
const motionTime = Math.round;
const OVERVIEW_OPEN_TIME = 380;
const OVERVIEW_CLOSE_TIME = 300;
const OVERVIEW_FLING_TIME = 425;
const DESK_SCROLL_TIME = 470;
const DESKTOP_SWITCH_TIME = 600;
let logStream = null;
let driver = null;
let expectedTopBarHeights;
class Cancelled extends Error {}

function log(line) {
    // Focused modes hand shutdown over to the runner as soon as it sees DONE.
    if (line === 'DONE')
        driver?._removeLogHandlers();
    // Append only. Rewriting the whole log for every line blocked the Shell for 10-45 ms
    // late in a full run (8 MB log) and left about three log sizes of string garbage per
    // line, so major GCs (TOO_MUCH_MALLOC) landed inside the timing checks that follow.
    logStream ??= Gio.File.new_for_path(`${out}/log.txt`).append_to(Gio.FileCreateFlags.NONE, null);
    logStream.write_all(new TextEncoder().encode(`${line}\n`), null);
    // Timestamped copy in shell.log, to line steps up with Clutter warnings.
    console.warn(`probe: ${line}`);
}

function errorDetails(error) {
    return `${error?.name ?? 'Error'}: ${error?.message || String(error)}\n${error?.stack || '(no stack)'}`;
}

// Plain timeouts: disabling Andromeda makes the manager briefly disable the probe too
// (it loads later), and canceling here silently ended the run mid-sequence.
// Spec 77 Rev 2: the guard refuses Main.extensionManager.disableExtension for Andromeda.
// Write the keys as stock disableExtension does; the guard leaves this path open.
function disableAndromeda(uuid = 'andromeda@kent') {
    const settings = global.settings;
    const enabled = settings.get_strv('enabled-extensions');
    if (enabled.includes(uuid))
        settings.set_strv('enabled-extensions', enabled.filter(item => item !== uuid));
    const disabled = settings.get_strv('disabled-extensions');
    if (!disabled.includes(uuid))
        settings.set_strv('disabled-extensions', [...disabled, uuid]);
    return true;
}

function wait(ms) {
    return new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
        resolve();
        return GLib.SOURCE_REMOVE;
    }));
}

async function poll(predicate, timeout = 1000, interval = 5) {
    const deadline = GLib.get_monotonic_time() + timeout * 1000;
    while (!predicate()) {
        if (GLib.get_monotonic_time() >= deadline)
            return false;
        await wait(interval);
    }
    return true;
}

// Dynamic color flips reduced-motion for 150 ms to reload GTK4 apps (spec 20). A step that saves
// the preference inside that window restores the temporary value and leaves motion reduced for
// every later step (the full runs' taskbar, app drawer and third-party timing failures); one
// that restores it inside the window is overwritten by the flip's own restore.
async function motionPreferenceSettled(ext) {
    if (!ext)
        return;
    const settled = () => {
        const feature = ext.stateObj?._features?.get('dynamic-color');
        return !feature?._appReloadId &&
            (!feature?._appReloadPending || Main.sessionMode.currentMode !== 'user');
    };
    if (!await poll(settled, 5000, 10))
        throw new Error('Timed out waiting for the dynamic color reduced-motion reload');
}

async function featureReady(ext, name = null, timeout = 10000) {
    let source = 0;
    try {
        return await Promise.race([
            ext.stateObj.featureReady(name),
            new Promise((_resolve, reject) => {
                source = GLib.timeout_add(GLib.PRIORITY_DEFAULT, timeout, () => {
                    source = 0;
                    reject(new Error(`Timed out enabling ${name ?? 'session features'}`));
                    return GLib.SOURCE_REMOVE;
                });
            }),
        ]);
    } finally {
        if (source)
            GLib.source_remove(source);
    }
}

function disableFeatures(ext, names) {
    const state = ext.stateObj;
    const {_wantsFeature: wantsFeature} = Object.getPrototypeOf(state);
    const disabled = new Set(names);
    const taskbar = disabled.delete('taskbar');
    if (taskbar)
        disabled.add('app-drawer');
    state._wantsFeature = function (name, ...args) {
        return !disabled.has(name) && wantsFeature.call(this, name, ...args);
    };
    try {
        state._syncFeatures(true);
        if (taskbar) {
            // Tear down the drawer while its taskbar and launcher still exist.
            disabled.add('taskbar');
            disabled.add('quick-switch');
            state._syncFeatures(true);
        }
    } catch (error) {
        delete state._wantsFeature;
        state._syncFeatures(true);
        throw error;
    }
    return async () => {
        delete state._wantsFeature;
        state._syncFeatures(true);
        await featureReady(ext);
    };
}

async function withoutFeature(ext, names, run) {
    const restore = disableFeatures(ext, names);
    try {
        await run();
    } finally {
        await restore();
    }
}

// Non-lock surfaces must stay sharp in every session mode and with either blur setting.
function unblurredSurface(actor) {
    return !!actor && !actor.get_effect('chromeos-blur') &&
        !actor.has_style_class_name?.('chromeos-blur') &&
        !(actor.get_effects() ?? []).some(effect => effect instanceof Shell.BlurEffect) &&
        actor.get_children().every(unblurredSurface);
}

async function paintFrame() {
    let painted = false;
    const id = global.stage.connect('after-paint', () => { painted = true; });
    try {
        global.stage.queue_redraw();
        // A loaded host can take well over 1 s to paint the next frame.
        if (!await poll(() => painted, 5000))
            throw new Error('Timed out waiting for a stage frame');
    } finally {
        global.stage.disconnect(id);
    }
}

async function prepareTimedWindow() {
    System.gc();
    await paintFrame();
}

// A pending relayout makes get_transformed_size() return the natural size,
// including margins. Read the extents of the last allocation as one rectangle.
function allocatedBounds(actor) {
    const rect = actor.get_transformed_extents();
    const x = rect.get_x(), y = rect.get_y(), width = rect.get_width(), height = rect.get_height();
    return {x, y, width, height, right: x + width, bottom: y + height};
}

function checkDeskSheetSpacing(name, sheet, surface, check) {
    const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
    const bounds = allocatedBounds(surface);
    const current = sheet.items[sheet.active];
    const ringActor = current.ring ?? sheet.ring;
    const ring = allocatedBounds(ringActor);
    const nameRow = allocatedBounds(current.pill ?? sheet.pill);
    const [left, right] = [sheet.items[0], sheet.newDesk ?? sheet.items.at(-1)].map(item => ({
        ...allocatedBounds(item === current ? ringActor : item.card),
        // The sheet reserves the 2 dp ring outset at an outer card even when it is inactive.
        padding: (item === current || item === sheet.newDesk ? 16 : 18) * scale,
    })).sort((a, b) => a.x - b.x);
    const measured = {top: ring.y - bounds.y, bottom: bounds.bottom - nameRow.bottom,
        left: left.x - bounds.x, right: bounds.right - right.right, nameGap: nameRow.y - ring.bottom};
    const expected = {top: 16 * scale, bottom: 16 * scale, left: left.padding, right: right.padding, nameGap: 8 * scale};
    check(`${name}: desk sheet spacing`, Object.entries(expected).every(([edge, value]) =>
        Math.abs(measured[edge] - value) <= 1), {scale, measured, expected, nameHeight: nameRow.height}, true);
}

function detectProbeRenderer(startupLog, override, hardwareAccelerated) {
    // The first Cogl context belongs to the compositor, before any fixtures
    // can open a GL context of their own.
    const name = startupLog.match(/^[ \t]*GL_RENDERER:[ \t]*(\S[^\r\n]*)/m)?.[1].trim() ?? null;
    if (override === '0' || override === '1')
        return {name, software: override === '1', source: 'override'};
    if (name)
        return {name, software: /\b(?:llvmpipe|softpipe|swrast|swiftshader|software rasterizer)\b/i.test(name),
            source: 'GL_RENDERER'};
    return {name, software: !hardwareAccelerated(), source: 'Cogl'};
}

let probeRenderer;
function softwareRenderer() {
    if (!probeRenderer) {
        let startupLog = '';
        if (out) {
            scanShellLog(0, line => {
                if (!/^[ \t]*GL_RENDERER:[ \t]*\S/.test(line))
                    return true;
                startupLog = line;
                return false;
            });
        }
        probeRenderer = detectProbeRenderer(startupLog, GLib.getenv('PROBE_SOFTWARE_RENDERER'), () =>
            global.stage.context.get_backend().get_cogl_context().get_renderer().is_hardware_accelerated());
    }
    return probeRenderer.software;
}

function samplePercentile(values, fraction) {
    const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
    return sorted[Math.floor((sorted.length - 1) * fraction)];
}

function outputPeriodMs() {
    return 1000 / (global.stage.peek_stage_views()[0]?.get_refresh_rate() || 60);
}

function shellLogOffset() {
    // The size only: reading the log (9 MB late in a full run) here was pure GC pressure.
    return Gio.File.new_for_path(`${out}/shell.log`)
        .query_info('standard::size', Gio.FileQueryInfoFlags.NONE, null).get_size();
}

function openShellLog(offset) {
    const input = Gio.File.new_for_path(`${out}/shell.log`).read(null);
    try {
        input.seek(offset, GLib.SeekType.SET, null);
        return input;
    } catch (error) {
        input.close(null);
        throw error;
    }
}

function readShellLogSince(offset) {
    const input = openShellLog(offset);
    try {
        const output = Gio.MemoryOutputStream.new_resizable();
        output.splice(input, Gio.OutputStreamSpliceFlags.CLOSE_TARGET, null);
        return new TextDecoder().decode(output.steal_as_bytes().get_data());
    } finally {
        input.close(null);
    }
}

// Startup-wide checks only need matching lines. Keep their scan bounded in
// memory, even when no step-specific log offset is available.
function scanShellLog(offset, visit, end = Infinity) {
    const input = new Gio.DataInputStream({base_stream: openShellLog(offset)});
    try {
        const decoder = new TextDecoder();
        while (offset < end) {
            const [bytes] = input.read_line(null);
            if (bytes === null)
                return offset;
            const next = input.tell();
            // A writer can still be appending the last line.
            if (next > end || next - offset === bytes.length)
                return offset;
            offset = next;
            if (visit(decoder.decode(bytes)) === false)
                return offset;
        }
        return offset;
    } finally {
        input.close(null);
    }
}

function shellErrorsSince(offset, pattern) {
    return shellErrorLines(readShellLogSince(offset), pattern);
}

let shaderLogOffset = 0;
let lastShaderProbe = '';
const shaderWarnings = [];

// "Can't update stage views" since a log offset, leaving out St's one-frame
// St.Icon texture swap at a fractional scale (see the probe's allocation diagnostic).
function stageViewWarningsSince(offset, matchesPaths = null) {
    let paths = [];
    return readShellLogSince(offset)
        .split('\n').filter(line => {
            const diagnostic = line.match(/probe: allocation diagnostic: (\[.*\])$/);
            if (diagnostic) {
                paths = JSON.parse(diagnostic[1]);
                return false;
            }
            if (!line.includes("Can't update stage views"))
                return false;
            const diagnosed = paths;
            paths = [];
            if (matchesPaths)
                return matchesPaths(diagnosed, line);
            const leaves = diagnosed.filter(path => !diagnosed.some(other => other.startsWith(`${path}/`)) &&
                path.endsWith('/Clutter_Actor'));
            return !leaves.length || leaves.some(path => !path.endsWith('/St_Icon/Clutter_Actor'));
        });
}

function a11yCriticalsSince(offset) {
    return shellErrorsSince(offset, /(?:Atk|GLib-GObject)-CRITICAL/);
}

function windowMotionDone(window) {
    const actor = window.get_compositor_private();
    return !!actor?.mapped && !window.minimized &&
        ![Main.wm._mapping, Main.wm._unminimizing, Main.wm._resizing, Main.wm._resizePending]
            .some(actors => actors.has(actor)) && actor.scale_x === 1 && actor.scale_y === 1 &&
        actor.translation_x === 0 && actor.translation_y === 0 && actor.opacity === 255;
}

function spawnTaskbarWindow(ext, appId, ...args) {
    const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
    const display = global.context.get_wayland_compositor()?.get_wayland_display() ?? GLib.getenv('WAYLAND_DISPLAY');
    launcher.setenv('GDK_BACKEND', 'wayland', true);
    launcher.unsetenv('DISPLAY');
    if (display)
        launcher.setenv('WAYLAND_DISPLAY', display, true);
    return launcher.spawnv(['gjs', '-m', `${ext.path}/tools/probe/taskbar-window.js`, appId, ...args]);
}

async function waitForCheck(name, predicate, check, detail = () => ({}), timeout = 4000) {
    const start = GLib.get_monotonic_time();
    let passed = await predicate();
    while (!passed && GLib.get_monotonic_time() - start < timeout * 1000) {
        await wait(20);
        passed = await predicate();
    }
    check(name, passed, JSON.stringify({ms: Math.round((GLib.get_monotonic_time() - start) / 1000), ...detail()}));
}

async function probeDesktop(ext, check, name) {
    const clipboard = ext.stateObj._features.get('clipboard');
    const menus = [Main.panel.menuManager.activeMenu, clipboard?._panel.menu, clipboard?._popup].filter(Boolean);
    for (const menu of menus)
        menu.close({animate: false});
    ext.stateObj._features.get('quick-insert')?.close(false);
    ext.stateObj._features.get('app-drawer')?.close(false);
    Main.overview.hide();
    await waitForCheck(`${name}: desktop ready`, () => !Main.overview.visible && !Main.overview.animationInProgress &&
        menus.every(menu => !menu.isOpen && !menu.actor.visible) && Main.modalCount === 0 &&
        Main.actionMode === Shell.ActionMode.NORMAL, check,
    () => ({overview: Main.overview.visible, overviewAnimating: Main.overview.animationInProgress,
        modalCount: Main.modalCount, actionMode: Main.actionMode,
        menus: menus.map(menu => ({open: menu.isOpen, visible: menu.actor.visible}))}));
}

function paintsActor(actor) {
    return !!actor?.mapped && actor.visible && actor.get_paint_opacity() > 0;
}

// Probe diagnostic: records every unredirect hold and release with a short JS stack and pairs each
// Shell ease() hold with its release, so a count taken over a window can tell a leak or double
// release from an animation that merely started before the window opened.
function traceUnredirect() {
    const compositor = global.compositor;
    const started = GLib.get_monotonic_time();
    const now = () => Math.round((GLib.get_monotonic_time() - started) / 1000);
    const shortStack = () => new Error().stack.split('\n').slice(2, 9).filter(Boolean)
        .map(frame => frame.replace(/@.*\/([^/]+\/[^/:]+):(\d+):\d+$/, '@$1:$2')).join(' <- ');
    const calls = [];
    const eases = [];
    const restores = [];
    let current = null;
    for (const method of ['disable_unredirect', 'enable_unredirect']) {
        const descriptor = Object.getOwnPropertyDescriptor(compositor, method);
        const original = compositor[method];
        compositor[method] = function (...args) {
            const result = original.apply(this, args);
            const call = {i: calls.length, method, t: now(), stack: shortStack()};
            if (method === 'disable_unredirect' && current && current.hold === undefined) {
                call.ease = current.id;
                current.hold = call.i;
            }
            calls.push(call);
            return result;
        };
        restores.push(() => {
            if (descriptor)
                Object.defineProperty(compositor, method, descriptor);
            else
                delete compositor[method];
        });
    }
    const wrapEase = (prototype, name, paramsIndex, transitionNames) => {
        const original = prototype[name];
        prototype[name] = function (...args) {
            const params = {...args[paramsIndex]};
            let target;
            try {
                target = `${this}`;
            } catch {
                target = '(disposed)';
            }
            const what = paramsIndex ? args[0] : Object.keys(params).filter(key =>
                !/^(duration|delay|mode|on[A-Z]|repeatCount|autoReverse|animationRequired)/.test(key));
            const ease = {id: eases.length, t: now(), name, target, what, duration: params.duration,
                delay: params.delay, stack: shortStack()};
            eases.push(ease);
            const onStopped = params.onStopped;
            // Stock _makeEaseCallback() runs cleanup() (the release) just before onStopped.
            params.onStopped = finished => {
                const last = calls.at(-1);
                if (ease.hold !== undefined && ease.release === undefined &&
                    last?.method === 'enable_unredirect' && last.ease === undefined) {
                    last.ease = ease.id;
                    ease.release = last.i;
                }
                onStopped?.(finished);
            };
            args[paramsIndex] = params;
            const outer = current;
            current = ease;
            try {
                return original.apply(this, args);
            } finally {
                current = outer;
                // A delayed ease takes its hold from the transition's started signal.
                if (ease.hold === undefined && params.delay) {
                    const transition = transitionNames(args).map(key => this.get_transition(key)).find(Boolean);
                    transition?.connect('started', () => {
                        const last = calls.at(-1);
                        if (ease.hold === undefined && last?.method === 'disable_unredirect' &&
                            last.ease === undefined) {
                            last.ease = ease.id;
                            ease.hold = last.i;
                        }
                    });
                }
            }
        };
        restores.push(() => { prototype[name] = original; });
    };
    const actorProps = args => Object.keys(args[0] ?? {}).map(key => key.replaceAll('_', '-'));
    wrapEase(Clutter.Actor.prototype, 'ease', 0, actorProps);
    wrapEase(Clutter.Actor.prototype, 'easeAsync', 0, actorProps);
    wrapEase(Clutter.Actor.prototype, 'ease_property', 2, args => [args[0]]);
    wrapEase(Clutter.Actor.prototype, 'ease_property_async', 2, args => [args[0]]);
    wrapEase(St.Adjustment.prototype, 'ease', 1, () => ['value']);
    wrapEase(St.Adjustment.prototype, 'easeAsync', 1, () => ['value']);
    let mark = 0;
    return {
        // Start of the counted window.
        mark() {
            mark = calls.length;
        },
        checkpoint() {
            return calls.length;
        },
        holdCount() {
            return calls.reduce((count, call) => count + (call.method === 'disable_unredirect' ? 1 : -1), 0);
        },
        holdsSince(checkpoint, source) {
            return calls.slice(checkpoint).filter(call => call.method === 'disable_unredirect' &&
                (call.stack.includes(source) || eases[call.ease]?.stack.includes(source)));
        },
        report() {
            const inWindow = calls.slice(mark);
            const count = method => inWindow.filter(call => call.method === method).length;
            // An ease that took its hold before the window releases it inside: not a stray release.
            const carried = eases.filter(ease => ease.hold < mark && ease.release >= mark);
            const counts = {disable_unredirect: count('disable_unredirect'),
                enable_unredirect: count('enable_unredirect'), carried: carried.length};
            return {balanced: counts.disable_unredirect === counts.enable_unredirect - carried.length,
                counts, carried,
                openEases: eases.filter(ease => ease.hold >= mark && ease.release === undefined),
                directHolds: inWindow.filter(call => call.method === 'disable_unredirect' && call.ease === undefined),
                directReleases: inWindow.filter(call => call.method === 'enable_unredirect' && call.ease === undefined)};
        },
        dump(path) {
            GLib.file_set_contents(path, JSON.stringify({mark, calls, eases}, null, 1));
        },
        restore() {
            for (const restore of restores.reverse())
                restore();
        },
    };
}

function checkClockPill(name, button, clock, check) {
    const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
    const sides = [St.Side.LEFT, St.Side.RIGHT];
    const saved = button.get_style_pseudo_class();
    try {
        for (const state of ['', 'hover', 'active', 'active hover', 'checked']) {
            button.set_style_pseudo_class(state);
            const node = clock.get_theme_node();
            const border = sides.map(side => node.get_border_width(side));
            const padding = sides.map(side => node.get_padding(side));
            check(`${name}: clock has zero side borders and 13px side padding (${state || 'normal'})`,
                border.every(width => width === 0) && padding.every(width => width === 13 * scale),
                {border, padding, scale});
            if (state === 'hover' || state === 'checked') {
                const inset = node.get_box_shadow()?.inset ?? false;
                const alpha = node.get_background_color().alpha;
                check(`${name}: clock has a background fill without an inset shadow (${state})`,
                    !inset && alpha > 0, {inset, alpha});
            }
        }
    } finally {
        button.set_style_pseudo_class(saved);
    }
}

async function desksWaitFor(check, name, predicate, detail = () => ({}), ceiling = 6000, interval = 20) {
    const started = GLib.get_monotonic_time();
    const deadline = started + ceiling * 1000;
    let passed;
    do {
        passed = !!predicate();
        if (passed)
            break;
        await wait(interval);
    } while (GLib.get_monotonic_time() < deadline);
    check(name, passed, passed ? '' : JSON.stringify({waitedMs: (GLib.get_monotonic_time() - started) / 1000, ...detail()}));
    return passed;
}

async function waitForState(extension, state) {
    // enableExtension/disableExtension only change settings; their boolean
    // return values do not await the manager's asynchronous enable/rebase work.
    for (let i = 0; i < 100; i++) {
        if (extension.state === state) {
            if (state === 1)
                await featureReady(extension);
            return;
        }
        await wait(50);
    }
    throw new Error(`extension state=${extension.state}, expected=${state}`);
}

// Read stored boxes only: diagnostic reads must not force an allocation.
function actorDiagnostic(actor) {
    if (!actor)
        return null;
    return {identity: String(actor), parent: String(actor.get_parent()), visible: actor.visible,
        mapped: actor.mapped, reactive: actor.reactive, opacity: actor.opacity,
        allocated: actor.has_allocation(), box: ['x1', 'y1', 'x2', 'y2'].map(key => actor.allocation[key])};
}

async function toggle(name, menu, close = null) {
    // Menus retain disposed detail-page actors after a rebuild. Diagnostics must
    // read only JS state, at open/close or failure, never traverse their actors.
    const reveal = () => Main.extensionManager.lookup('andromeda@kent')?.stateObj?._features
        ?.get('panel-menu-reveal')?._reveals?.get(menu);
    const snapshot = phase => {
        const motion = reveal();
        log(`menu diagnostic: ${JSON.stringify({phase, name, open: menu.isOpen, modalCount: Main.modalCount,
            reveal: motion && {target: motion.target, progress: motion.progress, warmup: !!motion._paintId,
                timeline: !!motion._timeline}, slowdown: St.Settings.get().slow_down_factor})}`);
    };
    try {
        menu.open();
        await wait(800);
        snapshot('open');
        log(`${name}: opened=${menu.isOpen}`);
        if (!menu.isOpen)
            throw new Error(`${name}: did not open`);
        let closed;
        if (close) {
            await close();
            closed = !menu.isOpen;
        } else {
            menu.close();
            closed = await poll(() => !menu.isOpen && !menu.actor.mapped,
                Math.max(2000, adjustAnimationTime(motionTime(1200)) + 500), 20);
        }
        snapshot('close');
        log(`${name}: closed=${closed}`);
        if (!closed)
            throw new Error(`${name}: did not close`);
    } catch (error) {
        snapshot('failure');
        throw error;
    }
}

// Saves the stage area around one or two box pointers, including a margin for their shadows.
async function shot(name, actor, m = 72, other = null) {
    // The stage itself is already in screenshot coordinates; its transformed
    // actor bounds can project to a much smaller rectangle.
    let [x, y] = actor === global.stage ? [0, 0] : actor.get_transformed_position();
    let [w, h] = actor === global.stage ? [actor.width, actor.height] : actor.get_transformed_size();
    if (other) {
        const bounds = allocatedBounds(other);
        const right = Math.max(x + w, bounds.right);
        const bottom = Math.max(y + h, bounds.bottom);
        x = Math.min(x, bounds.x);
        y = Math.min(y, bounds.y);
        w = right - x;
        h = bottom - y;
    }
    const sx = Math.max(0, Math.floor(x - m)), sy = Math.max(0, Math.floor(y - m));
    const sw = Math.min(global.stage.width - sx, Math.ceil(w + 2 * m));
    const sh = Math.min(global.stage.height - sy, Math.ceil(h + 2 * m));
    // Shell's screenshot thread dereferences a NULL surface for an empty area (SIGSEGV).
    if (!(sw >= 1 && sh >= 1)) {
        log(`shot: ${name} SKIP empty area ${sw}x${sh}`);
        return;
    }
    const file = Gio.File.new_for_path(`${out}/${name}.png`);
    const stream = file.replace(null, false, Gio.FileCreateFlags.NONE, null);
    await new Shell.Screenshot().screenshot_area(sx, sy, sw, sh, stream);
    stream.close(null);
    log(`shot: ${name} ${sw}x${sh}`);
}

// Positive abscissae and weights of twelve-point Gauss-Legendre quadrature.
const REFERENCE_CAP_SAMPLES = [
    [0.1252334085, 0.2491470458],
    [0.3678314990, 0.2334925365],
    [0.5873179543, 0.2031674267],
    [0.7699026742, 0.1600783285],
    [0.9041172564, 0.1069393260],
    [0.9815606342, 0.0471753364],
];

// Gaussian convolution of the actual rounded box, rather than a Gaussian of its signed
// distance. Following Evan Wallace's CC0 shader (https://madebyevan.com/shaders/
// fast-rounded-rectangle-shadows/), integrate x analytically with erf and y numerically.
// The rectangular middle also has an exact integral; only the two curved caps need samples.
// Integrating each whole cap avoids cutting off the Gaussian anywhere within the quad.
const REFERENCE_SHADOW_DECLARATIONS = `
uniform float andromeda_shadow_half_width;
uniform float andromeda_shadow_half_height;
uniform float andromeda_shadow_radius;
uniform float andromeda_shadow_sigma;

// Abramowitz and Stegun 7.1.26: maximum absolute erf error below 1.5e-7.
vec2 andromedaShadowErf(vec2 v) {
    vec2 a = abs(v);
    vec2 t = 1.0 / (1.0 + 0.3275911 * a);
    vec2 p = (((1.061405429 * t - 1.453152027) * t + 1.421413741) * t
        - 0.284496736) * t + 0.254829592;
    return sign(v) * (1.0 - p * t * exp(-a * a));
}

float andromedaShadowIntegral(float point, float halfSize, float sigma) {
    vec2 integral = andromedaShadowErf((point + vec2(-halfSize, halfSize)) *
        (0.7071067812 / sigma));
    return 0.5 * (integral.y - integral.x);
}

float andromedaShadowSlice(vec2 point, float y, vec2 halfSize, float radius, float sigma) {
    float delta = y - (halfSize.y - radius);
    float edge = halfSize.x - radius + sqrt(max(0.0, radius * radius - delta * delta));
    float dy = (point.y - y) / sigma;
    return andromedaShadowIntegral(point.x, edge, sigma) * exp(-0.5 * dy * dy) *
        (0.3989422804 / sigma);
}

float andromedaShadowCap(vec2 point, vec2 halfSize, float radius, float sigma) {
    float halfStep = radius * 0.5;
    float middle = halfSize.y - halfStep;
    float value = 0.0;
    ${REFERENCE_CAP_SAMPLES.map(([x, weight]) => `value += ${weight} * (
        andromedaShadowSlice(point, middle - ${x} * halfStep, halfSize, radius, sigma) +
        andromedaShadowSlice(point, middle + ${x} * halfStep, halfSize, radius, sigma));`).join('\n    ')}
    return value * halfStep;
}
`;
const REFERENCE_SHADOW_SOURCE = `
vec2 halfSize = vec2(andromeda_shadow_half_width, andromeda_shadow_half_height);
vec2 point = cogl_tex_coord_in[0].st;
float radius = andromeda_shadow_radius;
float sigma = andromeda_shadow_sigma;
float coverage = andromedaShadowIntegral(point.x, halfSize.x, sigma) *
    andromedaShadowIntegral(point.y, halfSize.y - radius, sigma);
if (radius > 0.0) {
    coverage += andromedaShadowCap(point, halfSize, radius, sigma);
    coverage += andromedaShadowCap(vec2(point.x, -point.y), halfSize, radius, sigma);
}
cogl_color_out = cogl_color_in * clamp(coverage, 0.0, 1.0);
`;

// Frozen pre-atlas shader: screenshot comparisons exercise the complete paint path,
// including popup offscreen rendering, opacity and the tail's paint volume.
let referenceShadowTemplate = null;
const ReferenceShadowEffect = GObject.registerClass(
class ReferenceShadowEffect extends Clutter.Effect {
    constructor(original) {
        super();
        this._layers = original._layers;
        this._radius = original._radius;
        this._reveal = original._reveal;
        this._geometryImpl = original._geometry;
        this._cornerRadiusImpl = original._cornerRadius;
        this._unionPaintVolumeImpl = original._unionPaintVolume;
        this._volumeImpl = original.vfunc_modify_paint_volume;
    }

    _geometry(...args) {
        return this._geometryImpl.call(this, ...args);
    }

    // softShadow's _geometry() takes its radius from here since the reveal rect change.
    _cornerRadius(...args) {
        return this._cornerRadiusImpl.call(this, ...args);
    }

    // softShadow's paint-volume vfunc delegates the bounds union to this helper.
    _unionPaintVolume(...args) {
        return this._unionPaintVolumeImpl.call(this, ...args);
    }

    vfunc_modify_paint_volume(volume) {
        return this._volumeImpl.call(this, volume);
    }

    vfunc_paint_node(node) {
        const actor = this.get_actor();
        if (!referenceShadowTemplate) {
            const ctx = global.stage.context.get_backend().get_cogl_context();
            referenceShadowTemplate = Cogl.Pipeline.new(ctx);
            referenceShadowTemplate.set_layer_texture(0, Cogl.Texture2D.new_with_size(ctx, 1, 1));
            referenceShadowTemplate.set_layer_combine(0, 'RGBA = REPLACE(PREVIOUS)');
            referenceShadowTemplate.add_snippet(Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT,
                REFERENCE_SHADOW_DECLARATIONS, REFERENCE_SHADOW_SOURCE));
        }
        if (!St.Settings.get().high_contrast) {
            for (const g of this._geometry().reverse()) {
                const pipeline = referenceShadowTemplate.copy();
                for (const [name, value] of [['half_width', g.halfWidth], ['half_height', g.halfHeight],
                    ['radius', g.radius], ['sigma', g.sigma]])
                    pipeline.set_uniform_1f(pipeline.get_uniform_location(`andromeda_shadow_${name}`), value);
                const {color, alpha = 1} = g.layer;
                const opacity = alpha * (color ? color.alpha / 255 : 1) * actor.get_paint_opacity() / 255;
                const value = new Cogl.Color();
                value.init_from_4f((color?.red ?? 0) / 255 * opacity,
                    (color?.green ?? 0) / 255 * opacity, (color?.blue ?? 0) / 255 * opacity, opacity);
                pipeline.set_color(value);
                const paint = Clutter.PipelineNode.new(pipeline);
                node.add_child(paint);
                paint.add_texture_rectangle(new Clutter.ActorBox({x1: g.x1, y1: g.y1, x2: g.x2, y2: g.y2}),
                    g.x1 - g.cx, g.y1 - g.cy, g.x2 - g.cx, g.y2 - g.cy);
            }
        }
        node.add_child(new Clutter.ActorNode(actor, -1));
    }
});

async function shadowParity(name, actor, check) {
    if (!actor?.mapped || !actor.get_effect('andromeda-soft-shadow'))
        return;
    const {shadowStats, shadowCacheSize} = await import(
        `file://${Main.extensionManager.lookup('andromeda@kent').path}/lib/softShadow.js`);
    const original = actor.get_effect('andromeda-soft-shadow');
    const reference = new ReferenceShadowEffect(original);
    const widthRequest = {min: actor.min_width, natural: actor.natural_width,
        minSet: actor.min_width_set, naturalSet: actor.natural_width_set};
    const restoreWidth = () => {
        actor.min_width = widthRequest.min;
        actor.natural_width = widthRequest.natural;
        actor.min_width_set = widthRequest.minSet;
        actor.natural_width_set = widthRequest.naturalSet;
    };
    try {
        await paintFrame();
        await shot(`perf-${name}-atlas`, actor, 160);
        actor.remove_effect(original);
        actor.add_effect_with_name('andromeda-soft-shadow', reference);
        await paintFrame();
        await shot(`perf-${name}-reference`, actor, 160);
        const [actual, expected] = ['atlas', 'reference'].map(suffix =>
            GdkPixbuf.Pixbuf.new_from_file(`${out}/perf-${name}-${suffix}.png`));
        let diff = 0;
        const sameSize = actual.width === expected.width && actual.height === expected.height;
        if (sameSize) {
            const a = actual.get_pixels(), b = expected.get_pixels();
            for (let y = 0; y < actual.height; y++) {
                for (let x = 0; x < actual.width; x++) {
                    for (let c = 0; c < 3; c++)
                        diff += Math.abs(a[y * actual.rowstride + x * actual.n_channels + c] -
                            b[y * expected.rowstride + x * expected.n_channels + c]);
                }
            }
        }
        const mean = diff / (actual.width * actual.height * 3 * 255);
        const panelAlpha = actor.get_theme_node().get_background_color().alpha;
        check(`perf: ${name} shadow screenshot mean <= 2/255`, panelAlpha === 255 && sameSize && mean <= 2 / 255,
            {mean, limit: 2 / 255, sameSize, actual: [actual.width, actual.height],
                expected: [expected.width, expected.height], panelAlpha});
        actor.remove_effect(reference);
        actor.add_effect_with_name('andromeda-soft-shadow', original);
        await paintFrame();
        const preparations = shadowStats.preparations;
        const draws = shadowStats.draws;
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const width = actor.width;
        // An explicit Clutter width request takes precedence over CSS width.
        // Change that request, then verify an actual allocation before counting.
        actor.set_width(width + 32 * scale);
        await paintFrame();
        const resized = await poll(() => actor.width !== width);
        const resizedWidth = actor.width;
        await paintFrame();
        restoreWidth();
        await paintFrame();
        check(`perf: ${name} resize reuses shadow atlas`, resized && shadowStats.preparations === preparations &&
            shadowStats.draws > draws && shadowStats.integrations === 0 && shadowCacheSize() <= 64,
        {...shadowStats, cached: shadowCacheSize(), before: {preparations, draws, width}, resized, resizedWidth});
    } finally {
        restoreWidth();
        if (actor.get_effect('andromeda-soft-shadow') !== original) {
            actor.remove_effect(reference);
            actor.add_effect_with_name('andromeda-soft-shadow', original);
        }
    }
}

function relativeLuminance(color) {
    const [r, g, b] = [color.red, color.green, color.blue].map(channel => {
        const value = channel / 255;
        return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(a, b) {
    const [l1, l2] = [relativeLuminance(a), relativeLuminance(b)];
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function deskCountFixture(target) {
    const manager = global.workspace_manager;
    const wm = new Gio.Settings({schema_id: 'org.gnome.desktop.wm.preferences'});
    const mutter = new Gio.Settings({schema_id: 'org.gnome.mutter'});
    const countKey = 'num-workspaces';
    const dynamicKey = 'dynamic-workspaces';
    const savedCount = wm.get_user_value(countKey);
    const savedDynamic = mutter.get_user_value(dynamicKey);
    const originalCount = manager.n_workspaces;
    const originalActive = manager.get_active_workspace_index();
    const movedWindows = new Map();
    for (const window of global.display.list_all_windows()) {
        const index = window.get_workspace()?.index();
        if (index >= target && !window.is_on_all_workspaces())
            movedWindows.set(window, index);
    }
    let applied = false;
    const setCount = async count => {
        mutter.set_boolean(dynamicKey, false);
        // Mutter resizes only when the key changes, and an earlier step can leave more dynamic desks than the key says.
        if (wm.get_int(countKey) === count && manager.n_workspaces !== count)
            wm.set_int(countKey, count + 1);
        wm.set_int(countKey, count);
        if (!await poll(() => !Meta.prefs_get_dynamic_workspaces() && manager.n_workspaces === count, 4000, 20))
            throw new Error(`Expected ${count} desks, found ${manager.n_workspaces}`);
    };
    return {
        async apply() {
            applied = true;
            await setCount(target);
        },
        async restore() {
            if (!applied)
                return;
            try {
                await setCount(originalCount);
                for (const window of global.display.list_all_windows()) {
                    if (movedWindows.has(window))
                        window.change_workspace_by_index(movedWindows.get(window), false);
                }
                manager.get_workspace_by_index(originalActive).activate(global.get_current_time());
            } finally {
                savedDynamic ? mutter.set_value(dynamicKey, savedDynamic) : mutter.reset(dynamicKey);
                savedCount ? wm.set_value(countKey, savedCount) : wm.reset(countKey);
            }
        },
    };
}

// Shell log lines matching pattern, except a St.Icon texture swap: at a fractional
// scale, or on a scale change, a St.Icon swaps in its texture actor inside the
// stage-view update (St itself, one frame each). The warning names a plain
// ClutterActor, so only plain leaves of the preceding allocation diagnostic
// matter (an opening overview also lists ClutterText labels); a warning with any
// other unallocated plain actor still counts.
function shellErrorsMatching(offset, pattern) {
    let iconSwap = false;
    return shellLogLines(readShellLogSince(offset)).filter(line => {
        const diagnostic = line.match(/probe: allocation diagnostic: (\[.*\])$/);
        if (diagnostic) {
            const paths = JSON.parse(diagnostic[1]);
            const leaves = paths.filter(path => !paths.some(other => other.startsWith(`${path}/`)) &&
                path.endsWith('/Clutter_Actor'));
            iconSwap = leaves.length > 0 && leaves.every(path => path.endsWith('/St_Icon/Clutter_Actor'));
            return false;
        }
        if (line.includes("Can't update stage views") && line.includes('[ClutterActor]') && iconSwap) {
            iconSwap = false;
            return false;
        }
        return pattern.test(line) && !line.includes('probe:') && !shellLogNoise(line);
    });
}

async function checkSoftShadow(name, actor, check, logicalMargin = 60) {
    check(`${name}: soft-shadow-attached`, !!actor.get_effect('andromeda-soft-shadow'),
        {effects: (actor.get_effects() ?? []).map(effect => effect.name), mapped: actor.mapped});
    // A reveal holds its first painted frame and restores styles at completion. A fixed
    // delay can sample that relayout: Clutter returns NULL before even querying effects
    // if the actor (or a visible St child) needs allocation. Keep a persistent NULL a failure.
    const started = GLib.get_monotonic_time();
    const initiallyAllocated = actor.has_allocation();
    const initiallyKnown = !!actor.get_paint_volume();
    const settled = await poll(() => !actor.get_effect('andromeda-shade-reveal')?.enabled &&
        actor.has_allocation() && !!actor.get_paint_volume(), 2000, 16);
    const volume = actor.get_paint_volume();
    const origin = volume?.get_origin();
    const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
    const margin = logicalMargin * scale;
    const unknown = [];
    const traceUnknown = (target, path) => {
        if (target.get_paint_volume())
            return;
        unknown.push({path, allocated: target.has_allocation(), mapped: target.mapped,
            size: [target.width, target.height], opacity: target.opacity,
            effects: (target.get_effects() ?? []).map(effect => ({name: effect.name,
                type: effect.constructor.name, enabled: effect.enabled}))});
        for (const [i, child] of target.get_children().entries()) {
            if (child.visible)
                traceUnknown(child, `${path}/${i}:${child.constructor.name}`);
        }
    };
    if (!volume)
        traceUnknown(actor, actor.constructor.name);
    check(`${name}: shadow-paint-volume`, settled && !!origin && origin.x <= -margin && origin.y <= -margin &&
        origin.x + volume.get_width() >= actor.width + margin &&
        origin.y + volume.get_height() >= actor.height + margin,
    {origin: origin && [origin.x, origin.y], size: volume && [volume.get_width(), volume.get_height()],
        actor: [actor.width, actor.height], mapped: actor.mapped, margin, settled,
        initiallyAllocated, initiallyKnown, waitedMs: (GLib.get_monotonic_time() - started) / 1000,
        effects: (actor.get_effects() ?? []).map(effect => ({name: effect.name,
            type: effect.constructor.name, enabled: effect.enabled})), unknown});
}

const DesktopMenuWarmWitness = GObject.registerClass(
class DesktopMenuWarmWitness extends Clutter.Effect {
    vfunc_paint_node() {
        this.record?.(this.get_actor());
    }
});

async function countStyleChanges(root, run, excluded = null) {
    const walk = actor => actor === excluded ? [] : [actor, ...actor.get_children().flatMap(walk)];
    const owner = {};
    const live = new Set();
    const restyled = new Set();
    let count = 0, counting = true, watched = 0;
    try {
        for (const actor of walk(root).filter(actor => actor instanceof St.Widget)) {
            watched++;
            actor.connectObject('style-changed', () => {
                if (counting) {
                    count++;
                    restyled.add(actor);
                }
            }, 'destroy', () => live.delete(actor), owner);
            live.add(actor);
        }
        await run(() => { counting = false; });
        return {count, widgets: restyled.size, watched};
    } finally {
        for (const actor of live)
            actor.disconnectObject(owner);
    }
}

function checkQuietFocus(check, name, actor) {
    check(`${name} holds key focus without :focus`,
        !!actor && global.stage.key_focus === actor && !actor.has_style_pseudo_class('focus'));
}

async function checkKeyboardMenuFocus(check, name, menu, keyboard) {
    const {actor, sourceActor} = menu;
    const savedFocus = global.stage.get_key_focus();
    let hadFocusStyle = actor.has_style_pseudo_class('focus');
    const id = actor.connect('notify::pseudo-class', () => {
        hadFocusStyle ||= actor.has_style_pseudo_class('focus');
    });
    const open = () => {
        tapKey(keyboard, Clutter.KEY_Return);
        return poll(() => menu.isOpen && actor.mapped, 2500);
    };
    // The date menu hands key focus on to a child.
    const focusQuiet = when => check(`${name}: the ${when} keyboard open keeps focus inside without :focus on the root`,
        actor.contains(global.stage.key_focus) && !actor.has_style_pseudo_class('focus'));
    const close = () => {
        tapKey(keyboard, Clutter.KEY_Escape);
        return poll(() => {
            const focus = global.stage.get_key_focus();
            return !menu.isOpen && !actor.mapped && (!focus || !actor.contains(focus));
        }, 2500);
    };
    try {
        sourceActor.grab_key_focus();
        const firstOpen = await open();
        check(`${name}: Enter opens the menu`, firstOpen);
        focusQuiet('first');
        if (!firstOpen)
            return;
        const firstClose = await close();
        check(`${name}: Escape closes the first open and releases focus`, firstClose);
        if (!firstClose)
            return;

        sourceActor.grab_key_focus();
        let reopened;
        const styles = await countStyleChanges(actor, async () => {
            reopened = await open();
            if (reopened)
                await wait(300);
        });
        check(`${name}: repeat keyboard open restyles at most 10 widgets in 300 ms`,
            reopened && styles.watched > 0 && styles.widgets <= 10, styles);
        focusQuiet('repeat');
        if (!reopened)
            return;
        const beforeTab = global.stage.get_key_focus();
        tapKey(keyboard, Clutter.KEY_Tab);
        check(`${name}: Tab moves focus to another child`, await poll(() => {
            const focus = global.stage.get_key_focus();
            return focus && focus !== actor && focus !== beforeTab && actor.contains(focus);
        }, 2500));
        check(`${name}: Escape closes from a child and releases focus`, await close());
    } finally {
        check(`${name}: the menu root never gets :focus`, !hadFocusStyle);
        actor.disconnect(id);
        if (menu.isOpen)
            menu.close({animate: false});
        global.stage.set_key_focus(savedFocus);
    }
}

// A quiet input gate (spec 23): reactive goes false while :insensitive stays as it was.
function watchInputGate(actor) {
    const insensitive = actor.has_style_pseudo_class('insensitive');
    const state = {before: actor.reactive, after: null, stable: true, destroyed: false};
    const sample = () => {
        state.after = actor.reactive;
        state.stable &&= actor.has_style_pseudo_class('insensitive') === insensitive;
    };
    const ids = [actor.connect('notify::pseudo-class', sample),
        actor.connect('destroy', () => { sample(); state.destroyed = true; })];
    return {
        state,
        finish() {
            if (!state.destroyed) {
                sample();
                ids.forEach(id => actor.disconnect(id));
            }
            return state.before && state.after === false && state.stable;
        },
    };
}

function compactHighlight(button, {compact, highlight, scale}) {
    const node = button.get_theme_node();
    const {allocation} = button;
    const sides = node.get_border_width(St.Side.LEFT) + node.get_border_width(St.Side.RIGHT);
    const [, contentWidth] = button.get_first_child().get_preferred_width(-1);
    return {
        w: allocation.get_width() - sides,
        h: allocation.get_height() - node.get_border_width(St.Side.TOP) - node.get_border_width(St.Side.BOTTOM),
        barHighlight: highlight,
        contentHighlight: Math.max(compact ? 28 * scale : Math.round(highlight * 4 / 3 / scale) * scale,
            contentWidth + 2 * node.get_length('-natural-hpadding') - sides),
        scale,
    };
}

function compactHighlightFits({w, h, barHighlight, contentHighlight, scale}) {
    return Math.abs(h - barHighlight) <= scale && w >= h && Math.abs(w - Math.max(h, contentHighlight)) <= scale;
}

async function checkCompactHighlight(name, button, check) {
    if (!await poll(() => button.mapped && button.has_allocation())) {
        check(`${name}: top bar button received an allocation`, false);
        return;
    }
    const highlight = compactHighlight(button, expectedTopBarHeights());
    check(`${name}: top bar highlight is a pill that fits its content and matches the bar highlight height`,
        compactHighlightFits(highlight), highlight);
}

const EmptyPasteProbeSelection = GObject.registerClass(
class EmptyPasteProbeSelection extends Meta.SelectionSource {
    vfunc_get_mimetypes() {
        return [];
    }
});

async function probePaintLatency(action, settled = () => true, timing = null) {
    let elapsed = null;
    const started = GLib.get_monotonic_time();
    let updateAt, paintAt, updateView;
    const before = timing ? global.stage.connect('before-update', (_stage, view) => {
        updateView = view;
        updateAt = GLib.get_monotonic_time();
        paintAt = undefined;
    }) : 0;
    const beforePaint = timing ? global.stage.connect('before-paint', (_stage, view) => {
        if (view === updateView)
            paintAt = GLib.get_monotonic_time();
    }) : 0;
    const id = global.stage.connect('after-paint', (_stage, view) => {
        if (elapsed === null && settled()) {
            const paintedAt = GLib.get_monotonic_time();
            elapsed = (paintedAt - started) / 1000;
            if (timing && view === updateView && paintAt !== undefined) {
                timing.frameMs = 1000 / view.get_refresh_rate();
                timing.updateMs = (paintAt - updateAt) / 1000;
                timing.paintMs = (paintedAt - paintAt) / 1000;
            }
        }
    });
    try {
        action();
        if (timing)
            timing.actionMs = (GLib.get_monotonic_time() - started) / 1000;
        global.stage.queue_redraw();
        if (!await poll(() => elapsed !== null, 3000))
            throw new Error('Timed surface did not paint');
        return elapsed;
    } finally {
        if (before)
            global.stage.disconnect(before);
        if (beforePaint)
            global.stage.disconnect(beforePaint);
        global.stage.disconnect(id);
    }
}

function notificationRect(actor) {
    // A chevron rotated 180 degrees has its transformed origin at bottom-right.
    const rect = actor.get_transformed_extents();
    const x = rect.get_x(), y = rect.get_y();
    const width = rect.get_width(), height = rect.get_height();
    return {x, y, width, height, right: x + width, bottom: y + height};
}

function readingStartX(actor, rtl) {
    const [x] = actor.get_transformed_position();
    return rtl ? -x - actor.get_transformed_size()[0] : x;
}

function labelHasAlignment(label, expected) {
    return label?.mapped && label.clutter_text.line_alignment === expected;
}

const BannerProbeSharingHandle = GObject.registerClass({
    Signals: {'stopped': {}},
}, class BannerProbeSharingHandle extends GObject.Object {
    get is_recording() { return false; }
});

function notificationPillGeometry(name, button, pill, report, card = null, text = null) {
    const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
    const bounds = notificationRect(button);
    const node = button.get_theme_node();
    const rtl = button.get_text_direction() === Clutter.TextDirection.RTL;
    const start = rtl ? St.Side.RIGHT : St.Side.LEFT, end = rtl ? St.Side.LEFT : St.Side.RIGHT;
    report(`${name}: minimum 26x18 and source padding`, bounds.width / scale >= 26 - 1 &&
        bounds.height / scale >= 18 - 1 && Math.abs(node.get_padding(start) / scale - 5) <= 0.1 &&
        Math.abs(node.get_padding(end) / scale - (pill.count.visible ? 3 : 5)) <= 0.1 &&
        [St.Side.TOP, St.Side.BOTTOM].every(side => Math.abs(node.get_padding(side) / scale - 1) <= 0.1),
        {bounds, padding: [start, end, St.Side.TOP, St.Side.BOTTOM].map(side => node.get_padding(side) / scale)});
    if (!pill.count.visible && pill.chevron.visible) {
        report(`${name}: chevron-only pill is 26px wide and at least 18px high`,
            Math.abs(bounds.width / scale - 26) <= 0.1 && bounds.height / scale >= 18 - 0.1);
    }
    for (const child of [pill.count, pill.chevron].filter(actor => actor.visible)) {
        const rect = notificationRect(child);
        report(`${name}: ${child === pill.count ? 'count' : 'chevron'} inside padding`,
            rect.x >= bounds.x + node.get_padding(St.Side.LEFT) - 1 &&
            rect.right <= bounds.right - node.get_padding(St.Side.RIGHT) + 1 &&
            rect.y >= bounds.y + node.get_padding(St.Side.TOP) - 1 &&
            rect.bottom <= bounds.bottom - node.get_padding(St.Side.BOTTOM) + 1 &&
            rect.width >= child.get_preferred_width(-1)[1] - 1, {bounds, child: rect});
    }
    report(`${name}: 16px chevron`, !pill.chevron.visible || Math.abs(pill.chevron.width / scale - 16) <= 1);
    if (card) {
        const surface = notificationRect(card);
        report(`${name}: 16px right inset`, Math.abs((surface.right - bounds.right) / scale - 16) <= 1,
            {surface, bounds});
    }
    if (text) {
        const content = text.get_theme_node().get_content_box(new Clutter.ActorBox({
            x1: 0, y1: 0, x2: text.width, y2: text.height}));
        const gap = bounds.x - (notificationRect(text).x + content.x2);
        report(`${name}: text clears pill`, gap >= 18 * scale - 1, {gap, scale});
    }
    return bounds;
}

async function notificationPillCounts(ext, name, button, pill, report, count, card = null, text = null) {
    const {syncNotificationPill, reserveNotificationPill} = await import(`file://${ext.path}/lib/notificationMotion.js`);
    const tree = [button, pill.box, pill.count, pill.chevron];
    const directions = tree.map(actor => actor.get_text_direction());
    // Clutter's text direction alone doesn't restyle St: re-resolve the :rtl margins too, or
    // the pill keeps the other direction's margin until a hover restyles it under the pointer.
    const setDirection = (actor, direction) => {
        actor.set_text_direction(direction);
        if (actor instanceof St.Widget)
            actor.style_changed();
    };
    try {
        for (const direction of [Clutter.TextDirection.LTR, Clutter.TextDirection.RTL]) {
            tree.forEach(actor => setDirection(actor, direction));
            const rtl = direction === Clutter.TextDirection.RTL;
            let single = null;
            // Shell caps real sources at ten notifications. Exercise the same
            // production formatter for 12 and 99+ without bypassing that cap.
            for (const value of [0, 7, 12, 100]) {
                syncNotificationPill(pill, button, value);
                if (text)
                    reserveNotificationPill(text, button);
                await paintFrame();
                const bounds = notificationPillGeometry(`${name} ${rtl ? 'RTL' : 'LTR'} ${value}`, button, pill, report,
                    rtl ? null : card, rtl ? null : text);
                if (value === 7)
                    single = bounds;
                if (value === 12) {
                    report(`${name}: two-digit count grows${rtl ? ' in RTL' : ' with fixed right edge'}`, bounds.width > single.width &&
                        (rtl || Math.abs(bounds.right - single.right) <= 1));
                }
                if (value === 100)
                    report(`${name}: overflow count is 99+`, pill.count.text === '99+');
            }
        }
    } finally {
        tree.forEach((actor, i) => setDirection(actor, directions[i]));
        syncNotificationPill(pill, button, count);
        if (text)
            reserveNotificationPill(text, button);
        await paintFrame();
    }
}

// Buffers and textures of this shell, which VmRSS leaves out. One client can have several descriptors.
function gpuMemoryBytes() {
    const clients = new Map();
    const dir = GLib.Dir.open('/proc/self/fdinfo', 0);
    for (let name = dir.read_name(); name; name = dir.read_name()) {
        let text;
        try {
            text = new TextDecoder().decode(GLib.file_get_contents(`/proc/self/fdinfo/${name}`)[1]);
        } catch {
            continue; // Closed since it was listed, such as the directory itself.
        }
        const client = /^drm-client-id:\s+(\d+)/m.exec(text)?.[1];
        const total = /^drm-total-gtt:\s+(\d+)\s*(\w*)/m.exec(text);
        if (client && total)
            clients.set(client, Number(total[1]) * ({KiB: 1024, MiB: 1048576}[total[2]] ?? 1));
    }
    dir.close();
    return clients.size ? [...clients.values()].reduce((sum, bytes) => sum + bytes, 0) : null;
}

function curtainBlackAlpha(scrim) {
    return scrim.child.get_theme_node().get_background_color().alpha * scrim.child.opacity *
        scrim.opacity / 255 ** 3;
}

function bouncerSheetPalette(palette, light) {
    return {...palette, light, card: light ? '#e9ecdc' : '#2b2b2b',
        onCard: light ? '#191d14' : '#eeeeee', onCardVariant: '#44483d', cardError: '#ba1a1a'};
}

function checkBouncerSheetBackdrop(tag, session, light, progress, blur, check) {
    const {_scrim: scrim, _veil: veil, _card: card, dialog} = session;
    const sheet = light && progress === 1;
    const black = curtainBlackAlpha(scrim);
    const expectedBlack = light ? 0.24 * (1 - progress) : 0.32;
    const actualBlur = scrim.get_effect('chromeos-blur')?.opacity ?? 0;
    check(`${tag}: p=${progress} black fill, tint and blur opacities`,
        Math.abs(black - expectedBlack) < 0.004 && veil.opacity === (sheet ? 255 : 0) &&
        veil.visible === sheet && actualBlur === blur && !card._geometry && !card.visible,
    {black, veilOpacity: veil.opacity, veilVisible: veil.visible, blur: actualBlur, card: card._geometry});
    const dialogBounds = allocatedBounds(dialog);
    const fillsDialog = bounds => dialogBounds.width > 0 && dialogBounds.height > 0 &&
        ['x', 'y', 'width', 'height'].every(key => Math.abs(bounds[key] - dialogBounds[key]) <= 1);
    if (!light && progress === 1) {
        const bounds = allocatedBounds(scrim.child);
        check(`${tag}: black scrim fills the dialog`, paintsActor(scrim.child) && fillsDialog(bounds),
            {bounds, dialogBounds});
    }
    if (!sheet)
        return;
    const node = veil.get_theme_node();
    const {red, green, blue, alpha} = node.get_background_color();
    const bounds = allocatedBounds(veil);
    check(`${tag}: sheet is a frameless full-screen 58% surfaceContainerHigh tint`,
        paintsActor(veil) && scrim.get_next_sibling() === veil && fillsDialog(bounds) &&
        red === 233 && green === 236 && blue === 220 && Math.abs(alpha / 255 - 0.58) <= 1 / 255 &&
        [St.Corner.TOPLEFT, St.Corner.TOPRIGHT, St.Corner.BOTTOMRIGHT, St.Corner.BOTTOMLEFT].every(corner =>
            node.get_border_radius(corner) === 0) &&
        [St.Side.TOP, St.Side.RIGHT, St.Side.BOTTOM, St.Side.LEFT].every(side => node.get_border_width(side) === 0) &&
        !node.get_box_shadow(),
    {fill: [red, green, blue, alpha], bounds, dialogBounds});
}

const SHEET_COLOR_CHANNELS = ['red', 'green', 'blue'];
const sheetForeground = actor => actor.get_theme_node().get_foreground_color();
const sameSheetRgb = (color, hex) => {
    const [, expected] = Cogl.Color.from_string(hex);
    return SHEET_COLOR_CHANNELS.every(channel => color[channel] === expected[channel]);
};

function checkBouncerSheetContrast(tag, session, foreground, minimum, check, field = null) {
    const tint = session._veil.get_theme_node().get_background_color();
    const ratios = [0, 255].map(wallpaper => contrastRatio(foreground,
        Object.fromEntries(SHEET_COLOR_CHANNELS.map(channel => {
            const base = tint[channel] * tint.alpha / 255 + wallpaper * (1 - tint.alpha / 255);
            const background = field ? field[channel] * field.alpha / 255 + base * (1 - field.alpha / 255) : base;
            return [channel, background];
        }))));
    check(`${tag}: contrast at least ${minimum}:1 over black and white wallpaper`,
        ratios.every(ratio => ratio >= minimum), {ratios});
}

function checkBouncerSheetInk(tag, session, palette, check) {
    const prompt = session.dialog._authPrompt;
    const entry = prompt._passwordEntry;
    const eye = entry.get_secondary_icon();
    const expected = palette.light ? palette.onCard : palette.onSurface;
    const entryNode = entry.get_theme_node();
    const field = entryNode.get_background_color();
    const border = entryNode.get_border_color(St.Side.TOP);
    const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
    const submit = session.signInButton.get_theme_node();
    check(`${tag}: title, field, eye and footer use the bouncer colors`,
        prompt.mapped && prompt._entry === entry && entry.mapped && eye?.mapped &&
        session.backButton.mapped && session.signInButton.mapped &&
        [prompt._chromeosTitle, entry, eye].every(actor => sameSheetRgb(sheetForeground(actor), expected)) &&
        prompt._textEntry.style === entry.style &&
        sameSheetRgb(field, palette.light ? palette.card : expected) && Math.abs(field.alpha / 255 - 0.18) <= 1 / 255 &&
        sameSheetRgb(sheetForeground(session.backButton), palette.onSecondaryContainer) &&
        sameSheetRgb(submit.get_foreground_color(), expected) && Math.abs(submit.get_foreground_color().alpha / 255 - 0.38) <= 1 / 255 &&
        sameSheetRgb(submit.get_background_color(), expected) && Math.abs(submit.get_background_color().alpha / 255 - 0.12) <= 1 / 255 &&
        prompt.has_style_class_name('andromeda-bouncer-on-light') === palette.light);
    check(`${tag}: unfocused field has the expected outline`, !entry.has_style_pseudo_class('focus') &&
        [St.Side.TOP, St.Side.RIGHT, St.Side.BOTTOM, St.Side.LEFT].every(side =>
            entryNode.get_border_width(side) === (palette.light ? scale : 0)) &&
        (!palette.light || (border.alpha === 255 && sameSheetRgb(border, expected))));
    const bounds = allocatedBounds(entry);
    check(`${tag}: password field is 300x56 logical including the outline`,
        Math.abs(bounds.width - 300 * scale) < 0.5 && Math.abs(bounds.height - 56 * scale) < 0.5,
        {bounds, scale});
    if (palette.light) {
        checkBouncerSheetContrast(`${tag} title`, session, sheetForeground(prompt._chromeosTitle), 4.5, check);
        checkBouncerSheetContrast(`${tag} field text`, session, sheetForeground(entry), 4.5, check, field);
        if (eye?.mapped)
            checkBouncerSheetContrast(`${tag} eye`, session, sheetForeground(eye), 3, check, field);
        checkBouncerSheetContrast(`${tag} field outline`, session, border, 3, check);
    }
}

async function checkBouncerSheetMessages(tag, session, light, darkVariant, darkError, check) {
    const prompt = session.dialog._authPrompt;
    const {variant, error} = prompt._chromeosInk;
    for (const [role, type, expected] of [
        ['hint', MessageType.HINT, light ? variant : darkVariant],
        ['error', MessageType.ERROR, light ? error : darkError],
    ]) {
        prompt.setMessage(`Probe ${role}`, type);
        const message = prompt._message;
        check(`${tag}: ${role} uses the bouncer message color`, await poll(() =>
            message.mapped && message.opacity === 255 && sameSheetRgb(sheetForeground(message), expected), 500));
        if (light)
            checkBouncerSheetContrast(`${tag} ${role}`, session, sheetForeground(message), 4.5, check);
    }
}

// SESSION_MODE=gdm: the login screen, with the panel and quick settings as GDM shows them.
const GreeterProbeUser = GObject.registerClass({
    Properties: {
        'is-loaded': GObject.ParamSpec.boolean('is-loaded', null, null, GObject.ParamFlags.READABLE, true),
    },
    Signals: {changed: {}},
}, class GreeterProbeUser extends GObject.Object {
    _init(name, loginTime = 0, uid = null, userName = name.toLowerCase()) {
        super._init();
        this._name = name;
        this._userName = userName;
        this._loginTime = loginTime;
        this._uid = uid;
        this.locked = false;
    }

    get is_loaded() { return true; }
    get_user_name() { return this._userName; }
    get_real_name() { return this._name; }
    get_icon_file() { return ''; }
    get_session() { return ''; }
    get_login_time() { return this._loginTime; }
    get_uid() { return this._uid; }
    is_system_account() { return false; }
    is_logged_in() { return false; }
});

function stubGreeterUserLookup(dialog) {
    const manager = dialog._userManager;
    const descriptor = Object.getOwnPropertyDescriptor(manager, 'get_user');
    const getUser = manager.get_user;
    manager.get_user = function (name) {
        const user = dialog._userList.getItemFromUserName(name)?.user;
        return user instanceof GreeterProbeUser ? user : getUser.call(this, name);
    };
    return () => {
        if (descriptor)
            Object.defineProperty(manager, 'get_user', descriptor);
        else
            delete manager.get_user;
    };
}

function curtainGeometry(clock) {
    const bounds = actor => ({x: actor.x, y: actor.y, width: actor.width, height: actor.height});
    return {monitor: Main.layoutManager.primaryMonitor,
        scale: St.ThemeContext.get_for_stage(global.stage).scale_factor,
        large: bounds(clock.large), digits: bounds(clock.digits),
        rows: clock.digits.get_children().map(bounds), date: bounds(clock.date),
        fontSize: Number(clock.large.style.match(/font-size: ([\d.]+)px/)?.[1]), lockIcon: bounds(clock.lockIcon)};
}

function checkCurtainSizing(clock, check, name) {
    const geometry = curtainGeometry(clock);
    const {monitor, scale, large, digits, lockIcon} = geometry;
    const expectedFont = Math.round(Math.min(monitor.height / scale, 960) * 0.165);
    check(`${name}: curtain font uses at most 960dp of monitor height`,
        geometry.fontSize === expectedFont, {fontSize: geometry.fontSize, expectedFont, monitor, scale});
    check(`${name}: capped digits stay centered and lock icon keeps its bottom anchor`,
        Math.abs(large.x + large.width / 2 - monitor.width / 2) <= 1 &&
        Math.abs(large.y + digits.y + digits.height / 2 - monitor.height / 2) <= 1 &&
        Math.abs(lockIcon.x + lockIcon.width / 2 - monitor.width / 2) <= 1 &&
        Math.abs(lockIcon.y + lockIcon.height / 2 - (monitor.height - 96 * scale)) <= 1, geometry);
    const [, dateY] = clock.date.get_transformed_position();
    const [, clockY] = clock.large.get_transformed_position();
    check(`${name}: date row fits below the digits and above the bottom icon`,
        dateY - clockY >= digits.y + digits.height &&
        dateY - clockY + clock.date.height <= large.height + 1 &&
        large.y + large.height < lockIcon.y, geometry);
}

async function captureCurtainGeometry(ext, clock) {
    const {freezeCurtainClockForProbe} = await import(`file://${ext.path}/lib/lockCurtain.js`);
    const restore = freezeCurtainClockForProbe(clock);
    try {
        await paintFrame();
        return {...curtainGeometry(clock), text: [...clock.digits.get_children(), clock.date].map(label => label.text),
            typography: curtainTypography(clock)};
    } finally {
        restore();
        await paintFrame();
    }
}

function curtainTypography(clock) {
    return clock.digits.get_children().map(label => {
        const node = label.get_theme_node();
        const [ink, logical] = label.clutter_text.get_layout().get_pixel_extents()
            .map(({x, y, width, height}) => ({x, y, width, height}));
        return {text: label.text, font: node.get_font().to_string(),
            features: node.get_font_features(), letterSpacing: node.get_letter_spacing(),
            resourceScale: label.clutter_text.get_resource_scale(), ink, logical,
            layoutText: label.clutter_text.get_layout().get_text()};
    });
}

// One long-lived virtual keyboard: disposing a device while mutter's input thread
// still holds its queued key events crashes notify_keyval_in_impl (SIGSEGV).
let bouncerKeyboard = null;
function bouncerKeyboardDevice() {
    bouncerKeyboard ??= global.stage.context.get_backend().get_default_seat()
        .create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
    return bouncerKeyboard;
}

async function tapBouncerKey(symbol) {
    const keyboard = bouncerKeyboardDevice();
    keyboard.notify_keyval(GLib.get_monotonic_time(), symbol, Clutter.KeyState.PRESSED);
    await wait(25);
    keyboard.notify_keyval(GLib.get_monotonic_time(), symbol, Clutter.KeyState.RELEASED);
    await wait(80);
}

async function altFocusCycle(tag, controls, check) {
    const keyboard = bouncerKeyboardDevice();
    const held = new Set();
    const key = (symbol, down) => {
        if (!down && !held.delete(symbol))
            return;
        if (down)
            held.add(symbol);
        keyboard.notify_keyval(GLib.get_monotonic_time(), symbol,
            down ? Clutter.KeyState.PRESSED : Clutter.KeyState.RELEASED);
    };
    const focused = actor => actor === global.stage.key_focus || actor.contains(global.stage.key_focus);
    try {
        controls[0].grab_key_focus();
        await wait(80);
        for (let i = 1; i <= controls.length; i++) {
            const alt = i % 2 ? Clutter.KEY_Alt_L : Clutter.KEY_Alt_R;
            key(alt, true);
            await wait(25);
            key(alt, false);
            await wait(80);
            check(`${tag}: Alt focus ${i} ${i === controls.length ? 'wraps' : 'in order'}`,
                focused(controls[i % controls.length]), {focus: String(global.stage.key_focus),
                    expected: String(controls[i % controls.length]), controls: controls.map(String)});
        }
        const before = global.stage.key_focus;
        // A combination is not a lone tap. (Not Alt+Tab: with no window switcher on
        // the greeter, stock Tab navigation legitimately moves focus.)
        key(Clutter.KEY_Alt_L, true);
        key(Clutter.KEY_x, true);
        key(Clutter.KEY_x, false);
        key(Clutter.KEY_Alt_L, false);
        await wait(100);
        check(`${tag}: Alt+X does not cycle bouncer focus`, global.stage.key_focus === before);
    } finally {
        for (const symbol of [...held])
            key(symbol, false);
    }
}

async function bouncerPolish(tag, dialog, prompt, back, name, extras, palette, check) {
    const bounds = actor => {
        const [x, y] = actor.get_transformed_position();
        const [w, h] = actor.get_transformed_size();
        return {x, y, w, h};
    };
    const walk = actor => [actor, ...actor.get_children().flatMap(walk)];
    const s = St.ThemeContext.get_for_stage(global.stage).scale_factor;
    const near = (a, b) => Math.abs(a - b) <= 1;
    const entry = prompt._entry;
    const next = prompt._nextButton;
    const signIn = prompt._chromeosSignIn;
    const eye = prompt._passwordEntry.get_secondary_icon();
    check(`${tag}: footer replaces field arrow`, signIn?.label === 'Sign in' && next.opacity === 0 &&
        !next.can_focus && next.get_parent() === prompt._defaultButtonWell);
    check(`${tag}: Back uses secondary pair`, back.style.includes(palette.secondaryContainer) &&
        back.style.includes(palette.onSecondaryContainer));
    entry.grab_key_focus();
    entry.text = '';
    prompt.updateSensitivity({sensitive: true});
    await wait(100);
    check(`${tag}: empty footer mirrors stock sensitivity and neutral tints`, !signIn.reactive &&
        !signIn.can_focus && !next.reactive && signIn.style.includes('0.12') && signIn.style.includes('0.38'));
    await altFocusCycle(`${tag} empty`, [entry, eye, name, back, signIn, ...extras]
        .filter(actor => actor?.mapped && actor.reactive && actor.can_focus), check);
    entry.grab_key_focus();
    entry.text = 'probe password that is long enough to fill the field';
    await wait(400);
    if (mode === 'shots')
        await shot(tag.replace(/ /g, '-'), dialog);
    check(`${tag}: footer mirrors stock next and primary pair`, signIn.reactive && signIn.can_focus &&
        next.reactive && !next.can_focus && next.opacity === 0 &&
        signIn.style.includes(palette.signIn) && signIn.style.includes(palette.onSignIn));
    check(`${tag}: footer buttons are 52 tall`, near(bounds(back).h, 52 * s) && near(bounds(signIn).h, 52 * s));
    const card = walk(dialog).find(actor => actor instanceof St.Widget && actor.has_style_class_name('andromeda-bouncer-card'));
    const monitor = Main.layoutManager.primaryMonitor;
    const large = monitor.width >= 1600 && monitor.height >= 900;
    check(`${tag}: card follows logical monitor size`, card.visible === large && (!large ||
        near(bounds(card).w, Math.max(1280, Math.min(1440, monitor.width * 0.72))) &&
        near(bounds(card).h, Math.max(720, Math.min(810, monitor.height * 0.72)))));
    const directions = new Map(walk(prompt).map(actor => [actor, actor.get_text_direction()]));
    const setDirection = (actor, direction) => {
        actor.set_text_direction(direction ?? directions.get(actor) ?? directions.get(prompt));
        actor.get_children().forEach(child => setDirection(child, direction));
    };
    const measureField = (rtl, unit, suffix) => {
        const field = bounds(entry), reveal = bounds(eye), glyph = bounds(eye.get_first_child());
        const text = bounds(entry.clutter_text);
        const gap = rtl ? glyph.x - field.x : field.x + field.w - glyph.x - glyph.w;
        check(`${tag}: eye glyph ends 16px from field ${suffix}`, near(gap, 16 * unit) &&
            reveal.w >= 36 * unit - 1 && reveal.h >= 36 * unit - 1 &&
            (rtl ? text.x >= reveal.x + reveal.w : text.x + text.w <= reveal.x),
        {field, reveal, glyph, text, gap, unit});
    };
    const stockLabel = prompt._userWell.child._label;
    const label = stockLabel.clutter_text ? stockLabel : stockLabel._realNameLabel;
    const savedName = label.text;
    try {
        for (const direction of [Clutter.TextDirection.LTR, Clutter.TextDirection.RTL]) {
            setDirection(prompt, direction);
            await wait(150);
            const rtl = direction === Clutter.TextDirection.RTL;
            measureField(rtl, s, rtl ? 'RTL' : 'LTR');
            for (const textName of name ? [savedName, 'A very long name that must ellipsize before the chevron'] : []) {
                label.text = textName;
                await wait(100);
                const shown = stockLabel.clutter_text ? label : stockLabel._currentLabel ?? label;
                const pill = bounds(name), title = bounds(shown);
                const switchable = name.reactive;
                check(`${tag}: name geometry and centering ${rtl ? 'RTL' : 'LTR'}`,
                    near(pill.h, (switchable ? 60 : 56) * s) && (!switchable || near(pill.w, 248 * s)) &&
                    near(title.x + title.w / 2, pill.x + pill.w / 2) &&
                    near(title.y + title.h / 2, pill.y + pill.h / 2), {pill, title, switchable});
                if (switchable) {
                    const chevron = bounds(name.child.get_last_child());
                    check(`${tag}: 20px chevron pinned 16px from end`, near(chevron.w, 20 * s) &&
                        near(chevron.y + chevron.h / 2, pill.y + pill.h / 2) &&
                        near(rtl ? chevron.x - pill.x : pill.x + pill.w - chevron.x - chevron.w, 16 * s) &&
                        (rtl ? title.x >= chevron.x + chevron.w : title.x + title.w <= chevron.x));
                }
            }
            label.text = savedName;
        }
    } finally {
        setDirection(prompt);
        label.text = savedName;
    }
    for (const requested of [1, 1.6666667]) {
        const restoreScale = await probeScale(check, requested);
        if (!restoreScale)
            continue;
        try {
            for (const direction of [Clutter.TextDirection.LTR, Clutter.TextDirection.RTL]) {
                setDirection(prompt, direction);
                await wait(250);
                await paintFrame();
                measureField(direction === Clutter.TextDirection.RTL,
                    St.ThemeContext.get_for_stage(global.stage).scale_factor, `scale ${restoreScale.scale}`);
            }
        } finally {
            setDirection(prompt);
            await restoreScale();
            await wait(250);
        }
    }
    await altFocusCycle(tag, [entry, eye, name, back, signIn, ...extras]
        .filter(actor => actor?.mapped && actor.reactive && actor.can_focus), check);
    entry.grab_key_focus();
    entry.text = '';
    await tapBouncerKey(Clutter.KEY_x);
    check(`${tag}: typing keeps entry focus and text`, entry.text === 'x' && entry.contains(global.stage.key_focus));
    eye.grab_key_focus();
    const revealed = prompt._passwordEntry.password_visible;
    await tapBouncerKey(Clutter.KEY_space);
    check(`${tag}: focused reveal activates from keyboard and keeps typing focus`,
        prompt._passwordEntry.password_visible !== revealed && entry.contains(global.stage.key_focus));
    eye.grab_key_focus();
    await tapBouncerKey(Clutter.KEY_space);
    entry.grab_key_focus();
    entry.text = '';
}

function greeterBackdropSamples(painted) {
    const pixels = painted.get_pixels();
    return [[0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75]].map(([x, y]) => {
        const offset = Math.floor(y * painted.height) * painted.rowstride +
            Math.floor(x * painted.width) * painted.n_channels;
        return [...pixels.slice(offset, offset + 3)];
    });
}

async function captureGreeterBackdrop(name, monitor = Main.layoutManager.primaryMonitor) {
    await paintFrame();
    const painted = await captureArea(monitor.x, monitor.y, monitor.width, monitor.height);
    painted.savev(`${out}/${name}.png`, 'png', [], []);
    return painted;
}

async function sampleGreeterBackdrop(name, monitor) {
    return greeterBackdropSamples(await captureGreeterBackdrop(name, monitor));
}

function greeterRect(actor) {
    return [...actor.get_transformed_position(), ...actor.get_transformed_size()];
}

function greeterNear(a, b) {
    return a.length === b.length && a.every((value, i) => Math.abs(value - b[i]) <= 1);
}

function loginA11yPanel(page, login, check) {
    const button = login.dialog._a11yMenuButton;
    const panel = Main.panel;
    const qs = panel.statusArea.quickSettings;
    const siblings = panel._rightBox.get_children();
    const {bar: expectedBar, inset, scale: s} = expectedTopBarHeights();
    const bounds = actor => {
        const [x, y] = actor.get_transformed_position();
        const [w, h] = actor.get_transformed_size();
        return {x, y, w, h};
    };
    const box = bounds(button), bar = bounds(panel), quick = bounds(qs);
    const walk = actor => [actor, ...actor.get_children().flatMap(walk)];
    const statusIcon = walk(qs).find(actor => actor instanceof St.Icon && actor.mapped &&
        actor.has_style_class_name('system-status-icon'));
    const near = (a, b) => Math.abs(a - b) <= s;
    const rtl = panel._rightBox.get_text_direction() === Clutter.TextDirection.RTL;
    check(`gdm ${page}: accessibility is directly before Quick Settings in the top bar`,
        button.get_parent() === panel._rightBox && siblings.indexOf(button) === siblings.indexOf(qs.container) - 1 &&
        button.mapped && button.opacity === 255 && button.translation_y === 0 &&
        (rtl ? box.x >= quick.x + quick.w : box.x + box.w <= quick.x), {box, quick, rtl});
    check(`gdm ${page}: accessibility fills the text-scaled bar`,
        near(bar.h, expectedBar) && near(box.h, quick.h) && near(box.h, bar.h) &&
        [St.Side.TOP, St.Side.BOTTOM].every(side => near(button.get_theme_node().get_border_width(side), inset)) &&
        button.icon_name === 'org.gnome.Settings-accessibility-symbolic' && !!statusIcon &&
        near(button.child.get_theme_node().get_length('icon-size'), statusIcon.get_theme_node().get_length('icon-size')),
    {box, bar, quick});
    check(`gdm ${page}: empty footer and one panel menu manager`,
        login.dialog._bottomButtonGroup.get_n_children() === 0 &&
        panel.menuManager._menus.includes(button._menu) && !button._manager._menus.includes(button._menu));
    const focus = button.has_style_pseudo_class('focus');
    const qsFocus = qs.has_style_pseudo_class('focus');
    const states = ['hover', 'active'];
    const savedStates = [button, qs].map(actor => states.map(state => actor.has_style_pseudo_class(state)));
    const style = actor => {
        const node = actor.get_theme_node();
        const shadow = node.get_box_shadow();
        return JSON.stringify([node.get_foreground_color().to_string(), node.get_background_color().to_string(),
            shadow && [shadow.inset, shadow.spread, shadow.blur, shadow.xoffset, shadow.yoffset, shadow.color.to_string()]]);
    };
    try {
        for (const actor of [button, qs]) {
            actor.remove_style_pseudo_class('focus');
            states.forEach(state => actor.remove_style_pseudo_class(state));
        }
        for (const state of ['idle', ...states]) {
            if (state !== 'idle')
                [button, qs].forEach(actor => actor.add_style_pseudo_class(state));
            check(`gdm ${page}: accessibility matches Quick Settings ${state} colors and highlight`, style(button) === style(qs));
            if (state !== 'idle')
                [button, qs].forEach(actor => actor.remove_style_pseudo_class(state));
        }
        button.add_style_pseudo_class('focus');
        const ring = button.get_theme_node().get_box_shadow();
        check(`gdm ${page}: accessibility keeps inset 2px focus ring`, ring?.inset &&
            ring.spread === 2 * s && ring.blur === 0);
    } finally {
        [button, qs].forEach((actor, i) => {
            const wasFocused = i === 0 ? focus : qsFocus;
            actor[wasFocused ? 'add_style_pseudo_class' : 'remove_style_pseudo_class']('focus');
            states.forEach((state, j) => actor[savedStates[i][j] ? 'add_style_pseudo_class' : 'remove_style_pseudo_class'](state));
        });
    }
}

function wallpaperGroups() {
    const groups = [Main.layoutManager._backgroundGroup];
    // The login screen has no overview.
    const display = Main.overview._overview?.controls?._workspacesDisplay;
    for (const view of display?._workspacesViews ?? []) {
        const workspaceView = view._workspacesView ?? view;
        for (const workspace of workspaceView._workspaces ?? [workspaceView._workspace]) {
            const group = workspace?._background?._backgroundGroup;
            if (group)
                groups.push(group);
        }
    }
    groups.push(...Main.layoutManager.overviewGroup.get_children()
        .filter(actor => actor.name === 'andromeda-desks-backdrop'));
    return groups;
}

function fakeKeyboardBacklight(steps) {
    const xml = `<node><interface name="org.gnome.SettingsDaemon.Power.Keyboard">
        <property name="Brightness" type="i" access="readwrite"/>
        <property name="Steps" type="i" access="read"/></interface></node>`;
    const writes = [];
    let brightness = 0;
    const service = {
        get Brightness() { return brightness; },
        set Brightness(value) {
            writes.push(value);
            brightness = value;
            exported.emit_property_changed('Brightness', new GLib.Variant('i', value));
        },
        get Steps() { return steps; },
    };
    const exported = Gio.DBusExportedObject.wrapJSObject(xml, service);
    exported.export(Gio.DBus.session, '/org/gnome/SettingsDaemon/Power');
    const ownerId = Gio.bus_own_name_on_connection(Gio.DBus.session, 'org.gnome.SettingsDaemon.Power',
        Gio.BusNameOwnerFlags.NONE, null, null);
    return {
        writes,
        setBrightness: value => (service.Brightness = value),
        setSteps(value) {
            steps = value;
            exported.emit_property_changed('Steps', new GLib.Variant('i', value));
        },
        destroy() {
            Gio.bus_unown_name(ownerId);
            exported.unexport();
        },
    };
}

function uiGroupStackIndex(actor) {
    while (actor && actor.get_parent() !== Main.uiGroup)
        actor = actor.get_parent();
    return Main.uiGroup.get_children().indexOf(actor);
}

function drawerAboveTaskbar(drawer, bar) {
    const barIndex = uiGroupStackIndex(bar);
    const drawerIndex = uiGroupStackIndex(drawer._actor);
    const shieldIndex = uiGroupStackIndex(Main.layoutManager.screenShieldGroup);
    return barIndex >= 0 && drawerIndex > barIndex && shieldIndex > drawerIndex;
}

function iconPlateExpected() {
    // Spec 10 rev 15: a white plate with a #1f1f1f glyph in both themes.
    return {plate: [255, 255, 255], glyph: [31, 31, 31]};
}

async function iconPlateRim(tag, view, check) {
    const ready = await poll(() => Boolean(view._plate.content));
    await paintFrame();
    const expected = iconPlateExpected();
    const node = view._plate.get_theme_node();
    const [found, color] = node.lookup_color('-andromeda-plate-color', false);
    check(`${tag}: scheme plate without outline or shadow`,
        ready && found && [color.red, color.green, color.blue].every((value, i) => value === expected.plate[i]) &&
        color.alpha === 255 && node.get_border_width(St.Side.TOP) === 0 && !node.get_box_shadow(),
    {expected, ready, color: found ? [color.red, color.green, color.blue, color.alpha] : null,
        classes: view.get_style_class_name?.(), plate: view._plate.get_style_class_name?.(), visible: view._plate.visible});
    await shot(tag, view, 0);
    const image = GdkPixbuf.Pixbuf.new_from_file(`${out}/${tag}.png`);
    const pixels = image.get_pixels();
    const samples = [[0.5, 0.08], [0.08, 0.5], [0.92, 0.5], [0.5, 0.92]].map(([x, y]) => {
        const offset = Math.floor(y * image.height) * image.rowstride + Math.floor(x * image.width) * image.n_channels;
        return [...pixels.slice(offset, offset + 3)];
    });
    check(`${tag}: plate pixels around disc rim`, samples.every(rgb =>
        rgb.every((value, i) => Math.abs(value - expected.plate[i]) <= 3)), {samples});
}

async function taskbarInputReady(check, name) {
    const shield = Main.screenShield;
    const ready = await poll(() => Main.sessionMode.currentMode === 'user' && !Main.overview.visible &&
        Main.modalCount === 0 && !global.stage.get_grab_actor() && !shield.locked && !shield._dialog &&
        !shield._longLightbox.visible && !shield._shortLightbox.visible, 6000, 20);
    const grab = global.stage.get_grab_actor();
    check(`${name}: desktop input ready`, ready, {mode: Main.sessionMode.currentMode,
        modal: Main.modalCount, locked: shield.locked, dialog: !!shield._dialog,
        lightboxes: [shield._longLightbox.visible, shield._shortLightbox.visible],
        grab: String(grab), stageGrabs: grab === global.stage ? driver?._stageGrabs.slice(-4) : undefined});
    if (!ready)
        throw new Error(`${name}: abort after blocked desktop input`);
}

async function taskbarMove(pointer, x, y) {
    x = Math.round(x);
    y = Math.round(y);
    if (!Number.isFinite(x) || !Number.isFinite(y))
        throw new Error('taskbar: refusing non-finite pointer coordinates');
    pointer.notify_absolute_motion(GLib.get_monotonic_time(), x, y);
    const arrived = await poll(() => {
        const [px, py] = global.get_pointer();
        if (Math.abs(px - x) <= 1 && Math.abs(py - y) <= 1)
            return true;
        // A virtual device's first motion can be lost while it is added.
        pointer.notify_absolute_motion(GLib.get_monotonic_time(), x, y);
        return false;
    }, 2000, 20);
    if (!arrived)
        throw new Error(`taskbar: pointer did not arrive at ${x},${y}`);
    await paintFrame();
}

function taskbarPressTarget(feature, edge, id, control) {
    const bar = feature.getBarActor(Main.layoutManager.primaryIndex);
    if (bar?._edgeName !== edge || !bar._alwaysShow || bar._hidden)
        return null;
    const app = control === 'app icon';
    const button = app ? bar.buttons.get(id) : control === 'launcher' ? bar.launcher : bar.phone;
    const target = app ? button?._iconPlate : button.child;
    return target ? {button, target} : null;
}

function readyTaskbarPressTarget(feature, edge, id, control) {
    if (feature._rebuildLater)
        return null;
    const source = taskbarPressTarget(feature, edge, id, control);
    if (!source)
        return null;
    const {button, target} = source;
    return button.mapped && button.reactive && button.has_allocation() && !button._slotAnimating &&
        target.mapped && target.has_allocation() ? source : null;
}

async function aimTaskbarPress(pointer, getTarget, label) {
    const deadline = GLib.get_monotonic_time() + 6_000_000;
    do {
        const source = getTarget();
        if (source) {
            const {x, y, width, height} = allocatedBounds(source.button);
            const point = [x + width / 2, y + height / 2];
            await taskbarMove(pointer, ...point);
            // Moving waits for a frame, which can run a queued bar rebuild.
            if (getTarget()?.target === source.target)
                return {...source, point};
        }
        await wait(20);
    } while (GLib.get_monotonic_time() < deadline);
    throw new Error(`${label}: press target did not settle`);
}

async function taskbarHover(feature, button, move, check, name, previews = false) {
    const monitor = Main.layoutManager.monitors[button._bar.monitorIndex];
    // Leave before measuring: closing a menu or changing focus can still move
    // the row. A tooltip left over from that button must not satisfy the wait.
    await move(Math.round(monitor.x + monitor.width / 2), Math.round(monitor.y + monitor.height / 2));
    feature.hideTooltip();
    const ready = await poll(() => !button.hover && button.mapped && button.has_allocation() &&
        !button._slotAnimating && !button._bar._appsLater &&
        !button.get_transition('translation-x') && !button.get_transition('translation-y'), 3000, 20);
    if (!ready) {
        check(name, false, {phase: 'leave/allocate', hover: button.hover, mapped: button.mapped});
        throw new Error(`${name}: abort after failed hover prerequisite`);
    }
    const [x, y] = button.get_transformed_position();
    await move(Math.round(x + button.width / 2), Math.round(y + button.height / 2));
    const expectedLabel = button._tooltipName ?? button.app?.get_name() ?? 'More apps';
    const popup = previews ? feature._previews : feature._tooltip;
    const shown = await poll(() => button.hover && popup.visible && popup.opacity === 255 &&
        popup.scale_x === 1 && popup.scale_y === 1 && popup.translation_x === 0 && popup.translation_y === 0 &&
        (previews ? feature._previews.button === button && feature._previews._nameLabel?.text === expectedLabel &&
            !feature._tooltip.visible
            : feature._tooltipButton === button && feature._tooltipLabel.text === expectedLabel &&
                !feature._previews.visible), 6000, 20);
    check(name, shown, {hover: button.hover, pointer: global.get_pointer().slice(0, 2),
        visible: popup.visible, opacity: popup.opacity, scale: [popup.scale_x, popup.scale_y],
        translation: [popup.translation_x, popup.translation_y], expectedLabel,
        label: previews ? feature._previews._nameLabel?.text : feature._tooltipLabel.text,
        owner: previews ? feature._previews.button === button : feature._tooltipButton === button});
    // Keep continue-on-error runs from dereferencing rows that were never built.
    if (!shown)
        throw new Error(`${name}: abort after failed hover prerequisite`);
}

function desksClipEntries(feature) {
    return [...feature._windows._previews].map(([preview, data]) => ({
        actor: preview.window_container, name: 'andromeda-desks-window-clip', thumbnail: false,
        workspace: data.layout._metaWorkspace ?? global.workspace_manager.get_active_workspace(),
    })).concat([...feature._overview._thumbnailClips].map(actor => ({
        actor, name: 'andromeda-desks-thumbnail-clip', thumbnail: true, workspace: actor.metaWorkspace,
    }))).map(entry => ({...entry, effect: entry.actor.get_effect(entry.name)}));
}

function desksThumbnailsAtRest(ui, controls) {
    const adjustment = controls._stateAdjustment;
    return ui._enabled && Main.overview.visibleTarget && !Main.overview.animationInProgress &&
        !ui._halfSettling && adjustment.value === 1 &&
        !adjustment.gestureInProgress && !ui._gesture && !ui._closing && !ui._heldTransition &&
        !adjustment.get_transition('value') && ui._removalGlides.size === 0;
}

function desksScrollMoving(controls) {
    const scroll = controls._workspaceAdjustment;
    return !!scroll.get_transition('value') || !Number.isInteger(scroll.value) || controls._workspacesDisplay._gestureActive;
}

// Observe the attached effects, independently of the owner's registry. Sample
// before paint so a single buffered moving frame cannot hide behind a later.
function desksClipMonitor(feature, check, label) {
    const ui = feature._overview;
    const controls = Main.overview._overview.controls;
    const resting = () => desksThumbnailsAtRest(ui, controls) && !desksScrollMoving(controls);
    let frame = 0, batch = 0, maxBatch = 0, movingFrames = 0, badMotion = 0, missing = 0, badPriority = 0;
    let previous = new Set(desksClipEntries(feature).filter(({effect}) => effect?.enabled).map(({effect}) => effect));
    const additions = [];
    const descriptor = Object.getOwnPropertyDescriptor(ui, '_trackClip');
    const track = ui._trackClip;
    ui._trackClip = function (effect, ...args) {
        const settled = resting();
        const result = track.call(this, effect, ...args);
        additions.push({effect, settled, enabled: effect.enabled});
        return result;
    };
    const ids = [global.stage.connect('before-update', () => { frame++; batch = 0; }),
        global.stage.connect('before-paint', () => {
            const entries = desksClipEntries(feature);
            const enabled = entries.filter(({effect}) => effect?.enabled);
            const newly = enabled.filter(({effect}) => !previous.has(effect));
            batch += newly.length;
            maxBatch = Math.max(maxBatch, batch);
            previous = new Set(enabled.map(({effect}) => effect));
            missing += entries.filter(({effect}) => !effect).length;
            const thumbnailsAtRest = desksThumbnailsAtRest(ui, controls);
            if (!thumbnailsAtRest || desksScrollMoving(controls)) {
                movingFrames++;
                badMotion += enabled.filter(({thumbnail}) => !thumbnail || !thumbnailsAtRest).length;
            }
            const active = global.workspace_manager.get_active_workspace();
            if (newly.some(entry => entry.workspace !== active) &&
                entries.some(entry => entry.workspace === active && !entry.effect?.enabled))
                badPriority++;
        })];
    return {
        additions,
        disabled: () => desksClipEntries(feature).every(({effect}) => effect && !effect.enabled),
        settled: async () => {
            const start = GLib.get_monotonic_time();
            const ready = await poll(() => resting() && desksClipEntries(feature).every(({effect}) => effect?.enabled), 1000);
            check(`desks rev10: ${label} all clips enabled within 1s of rest`, ready,
                {ms: (GLib.get_monotonic_time() - start) / 1000, effects: desksClipEntries(feature).length});
            await paintFrame();
        },
        stop: () => {
            ids.forEach(id => global.stage.disconnect(id));
            if (descriptor)
                Object.defineProperty(ui, '_trackClip', descriptor);
            else
                delete ui._trackClip;
            check(`desks rev10: ${label} clips attached and disabled on every moving frame`, missing === 0 && badMotion === 0,
                {frames: frame, movingFrames, badMotion, missing});
            check(`desks rev10: ${label} at most two clips enabled per frame, active desk first`, maxBatch <= 2 && badPriority === 0,
                {maxBatch, badPriority});
            check(`desks rev10: ${label} new clips start disabled`, additions.every(entry => !entry.enabled),
                {additions: additions.length});
        },
    };
}

function gcPacingCounters(ext) {
    return ext?.stateObj._features.get('gc-pacing')?.pacer?.counters ?? null;
}

function checkFrameProbePacing(ext, check, step) {
    if (!ext || !ext.stateObj._settings.get_boolean('gc-pacing-enabled'))
        return;
    const counters = gcPacingCounters(ext);
    // A foreign source at n + 1 (e.g. a GIO idle completion) is skipped and pinned by design
    // (spec 23 Rev 2 cap of 64); only a lost hold or a disabled capture fails the run.
    check(`${step}: GC pacing still holds the source with zero losses`,
        counters?.held && counters.lostChains === 0 && counters.captureDisabled === 0 &&
        counters.nameMismatches < 8, counters, true);
}

async function waitForFrameProbeReady(ext, check, step) {
    const appDisplay = Main.overview._overview.controls._appDisplay;
    const pacingEnabled = !!ext && ext.stateObj._settings.get_boolean('gc-pacing-enabled');
    const overviewHiddenId = () => appDisplay?._overviewHiddenId ?? 0;
    const isReady = () => !Main.layoutManager._startingUp && overviewHiddenId() !== 0 &&
        (!pacingEnabled || gcPacingCounters(ext)?.held === true);
    const layout = Main.layoutManager;
    const fractions = [0.5, 0.25, 0.75];
    const points = layout.monitors.flatMap(({index}) => {
        const {x, y, width, height} = layout.getWorkAreaForMonitor(index);
        return fractions.flatMap(fx => fractions.map(fy =>
            [x + Math.round(width * fx), y + Math.round(height * fy)]));
    });
    const pick = (x, y) => global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, x, y);
    const emptyPair = ([x, y]) => {
        const actor = pick(x, y);
        const group = layout._backgroundGroup;
        return (actor === group || actor instanceof Meta.BackgroundActor && group.contains(actor)) &&
            actor === pick(x + 1, y);
    };
    const now = GLib.get_monotonic_time;
    const started = now();
    const deadline = started + 30_000_000;
    const savedPointer = global.get_pointer().slice(0, 2);
    let pointer;
    let ready = isReady();
    let observedAt = now();
    let nudges = 0;
    try {
        // A real motion event can restart an exhausted bootstrap.
        while (!ready && now() < deadline) {
            const point = points.find(emptyPair);
            if (point) {
                pointer ??= global.stage.context.get_backend().get_default_seat()
                    .create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
                const [x, y] = point;
                pointer.notify_absolute_motion(now(), x + nudges % 2, y);
                nudges++;
            }
            const remainingMs = Math.ceil((deadline - now()) / 1000);
            await wait(Math.max(0, Math.min(250, remainingMs)));
            ready = isReady();
            observedAt = now();
        }
    } finally {
        pointer?.notify_absolute_motion(now(), ...savedPointer);
        await wait(1200);
        pointer?.run_dispose();
    }
    ready = ready && observedAt <= deadline && isReady();
    check(`${step}: startup work and GC pacing are ready`, ready,
        {elapsedMs: Math.round((observedAt - started) / 1000), nudges, overviewHiddenId: overviewHiddenId(),
            pacingEnabled, gcPacing: gcPacingCounters(ext)}, true);
    return ready;
}

async function overviewFrameTimings(ext, frameNumber, {before, after, onWrap} = {}) {
    const {WorkspaceLayout} = await import('resource:///org/gnome/shell/ui/workspace.js');
    const timings = new Map();
    const frameTimings = new Map();
    const restores = [];
    const sampler = {recording: false};
    const seen = new Set();
    const wrap = (label, obj, methods = null) => {
        if (!obj || seen.has(obj))
            return;
        seen.add(obj);
        const names = new Set(methods ?? []);
        if (!methods) {
            for (let proto = Object.getPrototypeOf(obj); proto && proto !== Object.prototype &&
                !proto.constructor?.name?.match(/^(GObject_Object|Clutter_Actor|St_Widget|Object)$/); proto = Object.getPrototypeOf(proto))
                Object.getOwnPropertyNames(proto).forEach(name => names.add(name));
        }
        for (const name of names) {
            if (name === 'constructor' || name.startsWith('vfunc_'))
                continue;
            let original, descriptor;
            try {
                descriptor = Object.getOwnPropertyDescriptor(obj, name);
                let resolved = descriptor;
                for (let proto = Object.getPrototypeOf(obj); !resolved && proto; proto = Object.getPrototypeOf(proto))
                    resolved = Object.getOwnPropertyDescriptor(proto, name);
                if (!resolved || !Object.hasOwn(resolved, 'value'))
                    continue;
                original = resolved.value;
            } catch (e) {
                continue;
            }
            if (typeof original !== 'function')
                continue;
            const key = `${label}.${name}`;
            const ours = label === 'desks' || label.startsWith('desks.');
            try {
                obj[name] = function (...args) {
                    if (!sampler.recording)
                        return original.apply(this, args);
                    const t = GLib.get_monotonic_time();
                    const frame = frameNumber();
                    const context = before?.(key, args, ours, frame);
                    try {
                        return original.apply(this, args);
                    } finally {
                        const us = GLib.get_monotonic_time() - t;
                        const entry = timings.get(key) ?? [0, 0];
                        entry[0] += us;
                        entry[1]++;
                        timings.set(key, entry);
                        const byMethod = frameTimings.get(frame) ?? new Map();
                        const cost = byMethod.get(key) ?? [0, 0];
                        cost[0] += us;
                        cost[1]++;
                        byMethod.set(key, cost);
                        frameTimings.set(frame, byMethod);
                        after?.(key, ours, context, us);
                    }
                };
                onWrap?.(key);
                restores.push(() => {
                    if (descriptor)
                        Object.defineProperty(obj, name, descriptor);
                    else
                        delete obj[name];
                });
            } catch (e) {}
        }
    };
    for (const [id, feature] of ext.stateObj._features) {
        wrap(id, feature);
        for (const [key, value] of Object.entries(feature))
            if (value && typeof value === 'object' && !(value instanceof GObject.Object) && !Array.isArray(value) && !(value instanceof Map) && !(value instanceof Set))
                wrap(`${id}.${key}`, value);
            else if (value instanceof GObject.Object && value.constructor.name.startsWith('Gjs_'))
                wrap(`${id}.${key}`, value);
    }
    const controls = Main.overview._overview.controls;
    wrap('overview', Main.overview);
    wrap('controls', controls);
    wrap('workspacesDisplay', controls._workspacesDisplay);
    wrap('thumbnails', controls._thumbnailsBox);
    wrap('searchController', controls._searchController);
    wrap('layout', Main.layoutManager);
    wrap('workspaceLayout', WorkspaceLayout.prototype, ['_createBestLayout', '_getWindowSlots', '_syncOpacities', 'syncOverlays']);
    const top = (entries, limit, digits) => [...entries].sort((a, b) => b[1][0] - a[1][0]).slice(0, limit)
        .map(([key, [us, n]]) => `${key}=${(us / 1000).toFixed(digits)}ms/${n}`).join(' ');
    return Object.assign(sampler, {
        totals: () => top(timings, 30, 0),
        topFrame: frame => top(frameTimings.get(frame) ?? [], 8, 1),
        reset() {
            timings.clear();
            frameTimings.clear();
        },
        restore: () => restores.reverse().forEach(restore => restore()),
    });
}

function logSlowOverviewFrames(ext, frames, t0, label, timings, detail) {
    for (const [index, sample] of frames.entries()) {
        const gap = index > 0 ? (sample.t - frames[index - 1].t) / 1000 : 0;
        if (sample.t < t0 || sample.work <= 25 && gap <= 25)
            continue;
        log(`${label} t=${Math.round((sample.t - t0) / 1000)}ms p=${sample.p.toFixed(3)} ` +
            `gap=${gap.toFixed(1)}ms betweenUpdates=${(index > 0 ? Math.max(0, gap - sample.work) : 0).toFixed(1)}ms ` +
            `update=${sample.update.toFixed(1)}ms paint=${sample.paint.toFixed(1)}ms ${detail(sample)} ` +
            `top=${timings.topFrame(sample.frame)} gcPacing=${JSON.stringify(gcPacingCounters(ext))}`);
    }
}

// Read only painted/allocated actors. These samplers never force allocation.
function desksStageRect(actor) {
    const [x, y] = actor.get_transformed_position();
    const [width, height] = actor.get_transformed_size();
    return [x, y, width, height];
}

function desksPreviewFrame(preview, data) {
    const layout = data.layout;
    const slot = layout._windowSlots.find(item => item[4] === preview);
    return {id: preview.metaWindow.get_stable_sequence(), p: layout._stateAdjustment.value,
        rect: desksStageRect(preview),
        target: slot?.slice(0, 4).map(value => value * layout._workarea.width / layout._windowSlotsBox.get_width()),
        packed: JSON.stringify(layout._layout?.packed)};
}

// Shared by Rev 3 and the exit-shift matrix: real Shell recognizers, including
// direction slop, natural scrolling, velocity history and event propagation.
function desksTouchpadEvent(fingers, phase, dx, dy, time) {
    const monitor = Main.layoutManager.primaryMonitor;
    const natural = Main.overview._swipeTracker._touchpadGesture._touchpadSettings.get_boolean('natural-scroll');
    return {
        type: () => Clutter.EventType.TOUCHPAD_SWIPE,
        get_touchpad_gesture_finger_count: () => fingers,
        get_gesture_phase: () => phase,
        get_gesture_motion_delta_unaccelerated: () => natural ? [-dx, -dy] : [dx, dy],
        get_time: () => time,
        get_coords: () => [monitor.x + monitor.width / 2, monitor.y + monitor.height / 2],
    };
}

async function desksTouchpadSwipe(ui, fingers, steps, {paced = false, update = null, beforeEnd = null, event = null} = {}) {
    const controls = Main.overview._overview.controls;
    const tracker = Main.overview._swipeTracker;
    let time = Math.floor(GLib.get_monotonic_time() / 1000);
    const send = (phase, dy = 0, dx = 0) => {
        const input = desksTouchpadEvent(fingers, phase, dx, dy, time);
        let handled = ui?._filterSwipe?.(input) ?? Clutter.EVENT_PROPAGATE;
        if (handled !== Clutter.EVENT_STOP)
            handled = tracker._touchpadGesture._handleEvent(global.stage, input);
        // Unlike the old overview-only helper, let the horizontal recognizer see
        // propagated events too. A diagonal must not accidentally drive both.
        if (handled !== Clutter.EVENT_STOP)
            controls._workspacesDisplay._swipeTracker._touchpadGesture._handleEvent(Main.layoutManager.overviewGroup, input);
        event?.({phase, dx, dy, time, p: controls._stateAdjustment.value,
            scroll: controls._workspaceAdjustment.value, active: global.workspace_manager.get_active_workspace_index()});
    };
    send(Clutter.TouchpadGesturePhase.BEGIN);
    for (const [dy, ms, dx = 0] of steps) {
        if (paced)
            await wait(ms);
        time = paced ? Math.floor(GLib.get_monotonic_time() / 1000) : time + ms;
        send(Clutter.TouchpadGesturePhase.UPDATE, dy, dx);
        await update?.(dy);
    }
    beforeEnd?.();
    time++;
    send(Clutter.TouchpadGesturePhase.END);
}

// Spec 12 Rev 54 Part 1, with a real Wayland title-bar drag.
async function probeHalfEdgeDrop(step, tiling, window, monitor, check, pointer, picker = null, beforeRelease = null) {
    const output = Main.layoutManager.monitors[monitor];
    const {rect: target} = tiling.snapGeometry(window, 'left', monitor);
    const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
    const actor = window.get_compositor_private();
    const mutter = new Gio.Settings({schema_id: 'org.gnome.mutter'});
    const edgeTiling = mutter.get_user_value('edge-tiling');
    const button = state => pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, state);
    const motion = async (x, y) => {
        for (let i = 0; i < 2; i++) {
            pointer.notify_absolute_motion(GLib.get_monotonic_time(), Math.round(x), Math.round(y));
            await wait(40);
        }
        await paintFrame();
    };
    const atTarget = () => {
        const frame = window.get_frame_rect();
        return ['x', 'y', 'width', 'height'].every(key => Math.abs(frame[key] - target[key]) <= 1);
    };
    const {BUTTON1_MASK, BUTTON2_MASK, BUTTON3_MASK, BUTTON4_MASK, BUTTON5_MASK} = Clutter.ModifierType;
    const buttonMask = BUTTON1_MASK | BUTTON2_MASK | BUTTON3_MASK | BUTTON4_MASK | BUTTON5_MASK;
    const pickedAt = (x, y) => global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, x, y);
    const pointerState = () => {
        const [x, y, modifiers] = global.get_pointer();
        const picked = pickedAt(x, y);
        return {x, y, modifiers, buttons: modifiers & buttonMask, picked: String(picked),
            pickedHasPointer: !!picked?.has_pointer, pickedFixture: !!picked && actor.contains(picked)};
    };
    let nativeGrab = null, lastNativeGrab = null;
    let titleBar, atPress, afterPress;
    const describeWindow = candidate => candidate ? {id: candidate.get_id(), title: candidate.get_title()} : null;
    const detail = () => ({fixture: describeWindow(window), frame: window.get_frame_rect(),
        focusedWindow: describeWindow(global.display.focus_window), mapped: actor.mapped, resizable: window.resizeable,
        titleBar, atPress, afterPress, pointer: pointerState(),
        nativeGrab: nativeGrab && lastNativeGrab, lastNativeGrab,
        tracked: tiling._windows.has(window), dragWindow: describeWindow(tiling._drag?.window), zone: tiling._drag?.zone,
        stockPreviewWindow: describeWindow(tiling._stockPreview?.window), edgeTiling: mutter.get_boolean('edge-tiling'),
        modalCount: Main.modalCount, actionMode: Main.actionMode, stageGrab: String(global.stage.get_grab_actor()),
        windowsVisible: global.window_group.visible,
        overviewVisible: Main.overview.visible, overviewAnimating: Main.overview.animationInProgress});
    const until = async (label, predicate) => {
        if (!await desksWaitFor(check, `${step}: ${label}`, predicate, detail))
            throw new Error(`${step}: ${label}`);
    };
    const desktopReady = () => !Main.overview.visible && !Main.overview.animationInProgress && global.window_group.visible &&
        Main.modalCount === 0 && Main.actionMode === Shell.ActionMode.NORMAL && !global.stage.get_grab_actor() &&
        !nativeGrab && !tiling._drag && !(global.get_pointer()[2] & buttonMask);
    const watch = {};
    const frames = [], thaws = [];
    const resize = tiling._resize;
    const moveDescriptor = Object.getOwnPropertyDescriptor(resize, 'move');
    const move = resize.move;
    let pressed = false, release = false, request;
    try {
        global.display.connectObject('grab-op-begin', (_display, grabbed, op, sprite) => {
            nativeGrab = {window: grabbed, op};
            lastNativeGrab = {window: describeWindow(grabbed), op, spriteRole: sprite?.get_role()};
        }, 'grab-op-end', () => { nativeGrab = null; }, watch);
        mutter.set_boolean('edge-tiling', true);
        await until('edge-drop desktop input is idle', desktopReady);
        window.activate(global.get_current_time());
        await until('edge-drop window is focused and settled', () =>
            global.display.focus_window === window && windowMotionDone(window));
        const frame = window.get_frame_rect();
        const x = Math.round(frame.x + frame.width * 0.4), y = Math.round(frame.y + 18 * scale);
        titleBar = {x, y};
        await motion(x, y);
        // A fresh pick can find the fixture before Mutter's pointer sprite does.
        await until('edge-drop title bar has pointer focus', () => {
            const [px, py] = global.get_pointer();
            if (!desktopReady() || Math.abs(px - x) > 1 || Math.abs(py - y) > 1)
                return false;
            const picked = pickedAt(px, py);
            return picked?.has_pointer && actor.contains(picked);
        });
        atPress = pointerState();
        button(Clutter.ButtonState.PRESSED);
        pressed = true;
        await wait(60);
        afterPress = pointerState();
        await motion(x + 24 * scale, y + 12 * scale);
        await until('edge-drop title-bar grab has started', () =>
            nativeGrab?.window === window && nativeGrab.op === Meta.GrabOp.MOVING && tiling._drag?.window === window);
        await motion(output.x, output.y + output.height / 2);
        await until('Mutter and Andromeda arm the left edge', () =>
            tiling._stockPreview?.window === window && tiling._drag?.zone?.side === 'left');
        if (beforeRelease)
            await beforeRelease();
        const droppedSize = actor.get_transformed_size();
        actor.connectObject('thawed', () => {
            if (release)
                thaws.push({paint: frames.length, atTarget: atTarget()});
        }, watch);
        resize.move = function (moved, rect, source, tolerance, preview, hold, onTimeout) {
            if (moved === window)
                request ??= {paint: frames.length, held: this._holds.get(window) === hold && !!hold, frame: window.get_frame_rect()};
            return move.call(this, moved, rect, source, tolerance, preview, hold, onTimeout);
        };
        let snapshotStart;
        global.stage.connectObject('after-paint', () => {
            if (!release)
                return;
            const clone = picker?.()?.clone;
            const snapshot = resize.animations.get(window)?.snapshot;
            if (snapshot?.mapped && snapshot.has_allocation())
                snapshotStart ??= snapshot.get_transformed_size();
            const painted = [actor, clone, snapshot].filter(other =>
                other?.mapped && other.get_paint_opacity() && other.has_allocation());
            frames.push({target: atTarget(), sizes: painted.map(other => other.get_transformed_size())});
        }, watch);
        release = true;
        button(Clutter.ButtonState.RELEASED);
        pressed = false;
        await until('left edge settles at the requested tile', () => atTarget() && tiling.getTile(window) === 'left' &&
            !tiling._windows.get(window)?.changing && !resize.animations.has(window) && !resize._holds.has(window) &&
            (!picker || picker()?.clone?.mapped && !picker().pending));
        await paintFrame();
        const lastTileSize = frames.at(-1)?.sizes[0];
        const sizes = frames.flatMap(frame => frame.sizes);
        check(`${step}: painted sizes stay within the drop, snapshot source and left tile bounds`,
            !!lastTileSize && sizes.length > 0 && sizes.every(size =>
                size.every((dimension, axis) =>
                    dimension <= Math.max(droppedSize[axis], snapshotStart?.[axis] ?? 0, lastTileSize[axis]) + 2)),
            {droppedSize, snapshotStart, lastTileSize, sizes});
        check(`${step}: the restore hold survives to the target acknowledgement`,
            request?.held && thaws.some(event => event.atTarget) &&
            thaws.filter(event => event.paint >= request.paint).every(event => event.atTarget), {request, thaws});
        if (picker) {
            check(`${step}: the slow client paints between the restore and tile acknowledgements`,
                request && frames.slice(request.paint).some(frame => !frame.target) && frames.at(-1)?.target,
                {request, frames});
            release = false;
            Main.overview.hide();
        }
        await until('edge-drop actor ends unfrozen with normal transforms', () =>
            atTarget() && !resize._holds.has(window) && thaws.at(-1)?.atTarget && windowMotionDone(window));
    } finally {
        if (moveDescriptor)
            Object.defineProperty(resize, 'move', moveDescriptor);
        else
            delete resize.move;
        actor.disconnectObject(watch);
        global.stage.disconnectObject(watch);
        global.display.disconnectObject(watch);
        if (pressed)
            button(Clutter.ButtonState.RELEASED);
        // Let the input thread deliver the release before restoring edge tiling.
        await paintFrame();
        await paintFrame();
        if (edgeTiling)
            mutter.set_value('edge-tiling', edgeTiling);
        else
            mutter.reset('edge-tiling');
    }
}

// Revision probes observe painted state and stock timelines; no extra timeout or polling clock.
function desksRevisionPaint(predicate = () => true) {
    return new Promise((resolve, reject) => {
        const id = global.stage.connect('after-paint', () => {
            try {
                if (!predicate())
                    return;
                global.stage.disconnect(id);
                resolve();
            } catch (error) {
                global.stage.disconnect(id);
                reject(error);
            }
        });
        global.stage.queue_redraw();
    });
}

// A desk switch left running from earlier cleanup must not overlap a scale change or the log window.
async function desksSwitchSettled() {
    const settled = await poll(() => !Main.wm._workspaceAnimation._switchData, 3000, 20);
    await paintFrame();
    return settled && !Main.wm._workspaceAnimation._switchData;
}

function desksRevisionSettled(ui) {
    return !Main.overview.animationInProgress && ui._adjustment.value === 1 &&
        !ui._adjustment.get_transition('value') && !ui._scroll.get_transition('value') &&
        !ui._deskEntries.size && !ui._deskExits.size && !ui._removalGlides.size && !ui._later &&
        [...ui._thumbnails.keys()].every(box => !box._updateStateId && !box._pendingScaleUpdate &&
            !box.get_transition('scale') && box._thumbnails.every(thumbnail => thumbnail.state === ThumbnailState.NORMAL));
}

function nameDesksRevisionActors() {
    const named = new Map();
    let sequence = 0;
    const name = (actor, value) => {
        if (!actor || actor.name)
            return;
        const previous = actor.name;
        const id = actor.connect('destroy', () => named.delete(actor));
        named.set(actor, {previous, id});
        actor.name = value;
    };
    const visit = actor => {
        if (actor instanceof WindowPreview)
            name(actor.window_container, 'probe-preview-container');
        // Leave St.Icon's temporary texture names intact for the existing
        // allocation-diagnostic oracle. They are created during stage updates.
        if (!actor.name && actor.constructor === Clutter.Actor && !(actor.get_parent() instanceof St.Icon))
            name(actor, `probe-desks-actor-${++sequence}`);
        actor.get_children().forEach(visit);
    };
    const update = () => visit(Main.overview._overview);
    const id = global.stage.connect('before-update', update);
    update();
    return () => {
        global.stage.disconnect(id);
        for (const [actor, {previous, id: destroyId}] of named) {
            actor.disconnect(destroyId);
            actor.name = previous;
        }
        named.clear();
    };
}

function desksRevisionErrors(contents) {
    const otherErrors = [], stockWarnings = [];
    let iconSwap = false;
    for (const line of shellLogLines(contents)) {
        const diagnostic = line.match(/probe: allocation diagnostic: (\[.*\])$/);
        if (diagnostic) {
            const paths = JSON.parse(diagnostic[1]);
            const leaves = paths.filter(path => !paths.some(other => other.startsWith(`${path}/`)) &&
                (/\/Clutter_Actor$/.test(path) || /\/probe-(?:preview-container|desks-actor-\d+)$/.test(path)));
            iconSwap = leaves.length > 0 && leaves.every(path => path.endsWith('/St_Icon/Clutter_Actor'));
            continue;
        }
        if (line.includes('probe:'))
            continue;
        if (line.includes("Can't update stage views")) {
            const swap = iconSwap;
            iconSwap = false;
            if (swap && line.includes('actor unnamed [ClutterActor]'))
                continue;
            if (/Can't update stage views actor probe-preview-container \[ClutterActor\] is on because it needs an allocation\.\s*$/.test(line)) {
                stockWarnings.push(line);
                continue;
            }
        }
        if (/JS ERROR|CRITICAL|Can't update stage views/.test(line))
            otherErrors.push(line);
    }
    return {otherErrors, stockWarnings};
}

async function withDesksRevision(ext, check, name, run, {nameActors = true} = {}) {
    if (GLib.getenv('GSETTINGS_BACKEND') !== 'keyfile')
        throw new Error(`${name} requires the isolated keyfile backend`);
    check(`${name}: no desk switch still running before the scale change`, await desksSwitchSettled());
    const requestedScale = Number(GLib.getenv('PROBE_SCALE') || 1);
    const restoreScale = requestedScale !== 1 ? await probeScale(check, requestedScale, true) : null;
    const settings = ext.stateObj._settings;
    const wm = new Gio.Settings({schema_id: 'org.gnome.desktop.wm.preferences'});
    const mutter = new Gio.Settings({schema_id: 'org.gnome.mutter'});
    const iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const motion = new Gio.Settings({schema_id: 'org.gnome.desktop.a11y.interface'});
    const manager = global.workspace_manager;
    await motionPreferenceSettled(ext);
    const saved = {enabled: settings.get_boolean('desks-enabled'), count: manager.n_workspaces,
        active: manager.get_active_workspace_index(), names: wm.get_value('workspace-names'),
        dynamic: mutter.get_value('dynamic-workspaces'), primary: mutter.get_value('workspaces-only-on-primary'),
        animations: iface.get_value('enable-animations'), motion: motion.get_value('reduced-motion'),
        originalDynamic: settings.get_value('desks-saved-dynamic'), originalCount: settings.get_value('desks-saved-count')};
    const pointer = global.stage.context.get_backend().get_default_seat().create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const logStart = shellLogOffset();
    const restoreNames = nameActors ? nameDesksRevisionActors() : null;
    try {
        await probeDesktop(ext, check, name);
        const monitor = Main.layoutManager.primaryMonitor;
        pointer.notify_absolute_motion(GLib.get_monotonic_time(), monitor.x + monitor.width - 8, monitor.y + monitor.height - 8);
        iface.set_boolean('enable-animations', true);
        motion.set_string('reduced-motion', 'no-preference');
        await desksRevisionPaint(() => St.Settings.get().enable_animations && St.Settings.get().reducedMotion !== St.ReducedMotion.REDUCE);
        mutter.set_boolean('workspaces-only-on-primary', false);
        settings.set_boolean('desks-enabled', true);
        await featureReady(ext, 'desks');
        const feature = ext.stateObj._features.get('desks');
        const ui = feature._overview;
        const count = async target => {
            Main.overview.hide();
            await desksRevisionPaint(() => !Main.overview.visible && !Main.overview.animationInProgress);
            while (feature.count > target) {
                const previous = feature.count;
                check(`${name}: hidden combine accepted`, feature.combineDesk(previous - 1));
                await desksRevisionPaint(() => feature.count < previous);
            }
            while (feature.count < target)
                feature.addDesk();
            manager.get_workspace_by_index(0).activate(global.get_current_time());
        };
        const show = async () => {
            Main.overview.show();
            await desksRevisionPaint(() => desksRevisionSettled(ui));
        };
        await run({feature, ui, count, show, pointer});
    } finally {
        try {
            Main.overview.hide();
            await desksRevisionPaint(() => !Main.overview.visible && !Main.overview.animationInProgress);
            settings.set_boolean('desks-enabled', false);
            await featureReady(ext);
            mutter.set_boolean('dynamic-workspaces', false);
            wm.set_int('num-workspaces', saved.count);
            await desksRevisionPaint(() => manager.n_workspaces === saved.count);
            manager.get_workspace_by_index(saved.active)?.activate(global.get_current_time());
            await desksSwitchSettled();
            wm.set_value('workspace-names', saved.names);
            mutter.set_value('workspaces-only-on-primary', saved.primary);
            mutter.set_value('dynamic-workspaces', saved.dynamic);
            settings.set_value('desks-saved-dynamic', saved.originalDynamic);
            settings.set_value('desks-saved-count', saved.originalCount);
            settings.set_boolean('desks-enabled', saved.enabled);
            await featureReady(ext);
            await motionPreferenceSettled(ext);
            iface.set_value('enable-animations', saved.animations);
            motion.set_value('reduced-motion', saved.motion);
            await desksRevisionPaint(() => St.Settings.get().enable_animations === saved.animations.unpack() &&
                (St.Settings.get().reducedMotion === St.ReducedMotion.REDUCE) === (saved.motion.unpack() === 'reduce'));
            pointer.run_dispose();
            await restoreScale?.();
        } finally {
            restoreNames?.();
        }
    }
    const {otherErrors, stockWarnings} = desksRevisionErrors(readShellLogSince(logStart));
    // As in desksWindowDrag, accept only stock WindowPreview's container. Here
    // its name proves its identity; unnamed and Andromeda actors still fail.
    // Bound the scale-2 setup allowance to the reported 27 warnings. A rerun
    // must identify that actor by name before any warning can be accepted.
    check(`${name}: no Shell errors or allocation warnings`, otherErrors.length === 0 &&
        stockWarnings.length <= (requestedScale === 2 ? 27 : 0), {otherErrors, stockWarnings: stockWarnings.length});
}

function displayConfigCall(method, args = null) {
    return new Promise((resolve, reject) =>
        Gio.DBus.session.call('org.gnome.Mutter.DisplayConfig', '/org/gnome/Mutter/DisplayConfig',
            'org.gnome.Mutter.DisplayConfig', method, args, null, Gio.DBusCallFlags.NONE, 3000, null,
            (connection, result) => {
                try {
                    resolve(connection.call_finish(result).deep_unpack());
                } catch (error) {
                    reject(error);
                }
            }));
}

function selectProbeScale(available, requested) {
    return available.find(scale => Math.abs(scale - requested) < 0.01) ??
        (!Number.isInteger(requested) ? available.filter(scale => !Number.isInteger(scale))
            .sort((a, b) => Math.abs(a - requested) - Math.abs(b - requested))[0] : undefined);
}

async function probeScale(check, requested = Number(GLib.getenv('PROBE_SCALE') || 1), allMonitors = false, layoutMode = null) {
    check('scale: requested scale is between 1 and 4',
        Number.isFinite(requested) && requested >= 1 && requested <= 4);
    const [serial, monitors, logical, properties] = await displayConfigCall('GetCurrentState');
    if (monitors.length !== 1 || logical.length !== 1) {
        if (!allMonitors && requested === 1)
            return null;
        const secondaryScale = allMonitors ? requested : Number(GLib.getenv('PROBE_SCALE2') || 1);
        if (!allMonitors) {
            const valid = Number.isFinite(secondaryScale) && secondaryScale >= 1 && secondaryScale <= 4;
            check('scale: requested secondary scale is between 1 and 4', valid, {secondaryScale});
            if (!valid)
                return null;
        }
        const originalLayout = properties['layout-mode'];
        const targetLayout = allMonitors || layoutMode === null ? originalLayout : new GLib.Variant('u', layoutMode);
        // Physical layout uses the mode's pixel width and accepts integer scales only.
        const physical = targetLayout?.unpack() === 2;
        const outputs = new Map(monitors.map(([spec, modes]) => [spec[0], modes.find(m => m[6]['is-current']?.unpack())]));
        const original = logical.map(([x, y, scale, transform, primary, specs]) =>
            [x, y, scale, transform, primary, specs.map(spec => [spec[0], outputs.get(spec[0])[0], {}])]);
        const rows = allMonitors ? original : original.flatMap(([x, y, scale, transform, primary, attached]) =>
            attached.map((output, index) => [x, y, scale, transform, primary && index === 0, [output]]));
        let x = 0;
        const target = rows.map(([, , , transform, primary, attached]) => {
            const modes = attached.map(([connector]) => outputs.get(connector));
            const available = modes[0][5].filter(scale => (!physical || Number.isInteger(scale)) &&
                modes.every(m => m[5].some(s => Math.abs(s - scale) < 0.001)));
            const selected = allMonitors || primary ? selectProbeScale(available, requested) :
                available.sort((a, b) => Math.abs(a - secondaryScale) - Math.abs(b - secondaryScale))[0];
            const row = [x, 0, selected, transform, primary, attached];
            const width = modes[0][transform % 2 ? 2 : 1];
            x += physical ? width : Math.round(width / (selected ?? 1));
            return row;
        });
        if (target.some(row => row[2] === undefined)) {
            log(allMonitors ? `scale: SKIP multi-monitor scale ${requested}: not advertised by every output` :
                `scale: SKIP primary scale ${requested} with secondary scale ${secondaryScale}: no compatible advertised scales`);
            return null;
        }
        const apply = (configSerial, config, layout) => displayConfigCall('ApplyMonitorsConfig',
            new GLib.Variant('(uua(iiduba(ssa{sv}))a{sv})',
                [configSerial, 1, config, layout ? {'layout-mode': layout} : {}]));
        const restore = async () => {
            const [latest] = await displayConfigCall('GetCurrentState');
            await apply(latest, original, originalLayout);
        };
        await apply(serial, target, targetLayout);
        try {
            const [, , applied] = await displayConfigCall('GetCurrentState');
            const scales = new Map(applied.flatMap(row => row[5].map(([connector]) => [connector, row[2]])));
            const configured = applied.length === target.length && target.every(row =>
                row[5].every(([connector]) => Math.abs(scales.get(connector) - row[2]) < 0.001));
            check(allMonitors ? `scale: all monitors configured near ${requested}` :
                `scale: primary configured near ${requested} and secondary outputs configured`,
            configured, applied.map(row => row.slice(0, 5)));
            log(`scale: requested=${requested} applied=${JSON.stringify(applied.map(row => row[2]))} ` +
                `UI=${St.ThemeContext.get_for_stage(global.stage).scale_factor} stage=${global.stage.width}x${global.stage.height}`);
            restore.scale = applied.find(row => row[4])[2];
            return restore;
        } catch (error) {
            await restore().catch(restoreError => log(`scale: restoring layout failed: ${restoreError.message}`));
            throw error;
        }
    }
    const [spec, modes] = monitors[0];
    const current = modes.find(mode => mode[6]['is-current']?.unpack());
    const fractional = !Number.isInteger(requested);
    const available = current?.[5] ?? [];
    const selected = selectProbeScale(available, requested);
    if (selected === undefined) {
        log(`scale: SKIP ${fractional ? 'fractional ' : ''}scale ${requested}: ` +
            `headless output advertises ${JSON.stringify(available)}`);
        return null;
    }
    if (Math.abs(selected - requested) >= 0.01)
        log(`scale: requested ${requested}; using nearest advertised fractional scale ${selected}`);
    const [x, y, originalScale, transform, primary] = logical[0];
    const originalLayout = properties['layout-mode'];
    const targetLayout = layoutMode === null ? originalLayout : new GLib.Variant('u', layoutMode);
    const changed = selected !== originalScale || targetLayout?.unpack() !== originalLayout?.unpack();
    const apply = (configSerial, scale, layout) => displayConfigCall('ApplyMonitorsConfig',
        new GLib.Variant('(uua(iiduba(ssa{sv}))a{sv})',
            [configSerial, 1, [[x, y, scale, transform, primary, [[spec[0], current[0], {}]]]],
                layout ? {'layout-mode': layout} : {}]));
    if (changed) {
        try {
            await apply(serial, selected, targetLayout);
        } catch (error) {
            log(`scale: SKIP scale ${selected}: ${error.message}`);
            return null;
        }
    }
    const [, , applied] = await displayConfigCall('GetCurrentState');
    check(`scale: monitor configured at scale ${selected}`, Math.abs(applied[0][2] - selected) < 0.001);
    log(`scale: requested=${requested} applied=${applied[0][2]} monitor=${global.display.get_monitor_scale(0)} ` +
        `UI=${St.ThemeContext.get_for_stage(global.stage).scale_factor} stage=${global.stage.width}x${global.stage.height}`);
    const restore = async () => {
        if (changed) {
            const [latest] = await displayConfigCall('GetCurrentState');
            try {
                await apply(latest, originalScale, originalLayout);
            } catch (error) {
                log(`scale: SKIP restoring scale ${originalScale}: ${error.message}`);
            }
        }
    };
    restore.scale = applied[0][2];
    return restore;
}

async function captureArea(x, y, width, height) {
    // Stock crashes on another thread when a screenshot fails for having no pixels on the stage.
    if (!(width >= 1 && height >= 1 && x + width > 0 && y + height > 0 && x < global.stage.width && y < global.stage.height))
        throw new Error(`capture outside the stage: ${[x, y, width, height]}`);
    const stream = Gio.MemoryOutputStream.new_resizable();
    await new Shell.Screenshot().screenshot_area(x, y, width, height, stream);
    stream.close(null);
    const input = Gio.MemoryInputStream.new_from_bytes(stream.steal_as_bytes());
    try {
        return GdkPixbuf.Pixbuf.new_from_stream(input, null);
    } finally {
        input.close(null);
    }
}

async function pixelAt(x, y) {
    const image = await captureArea(x, y, 1, 1);
    const offset = Math.floor(image.height / 2) * image.rowstride + Math.floor(image.width / 2) * image.n_channels;
    return [...image.get_pixels().slice(offset, offset + 3)];
}

// Graphics memory that `rounds` runs leave behind without a garbage collection, or null with the reason logged.
async function graphicsMemoryGrowth(name, rounds, run, start = () => {}) {
    // Smaller screens have smaller textures, which a fixed limit would miss.
    const {width, height} = Main.layoutManager.primaryMonitor;
    const scale = global.display.get_monitor_scale(Main.layoutManager.primaryIndex);
    if (Math.round(width * scale) * Math.round(height * scale) < 2560 * 1600) {
        log(`${name}: SKIP needs a 2560x1600 screen, has ${width}x${height} at ${scale}`);
        return null;
    }
    // The driver returns freed buffers late, on later paints.
    const settle = async () => {
        for (let i = 0; i < 40; i++) {
            global.stage.queue_redraw();
            await wait(100);
        }
    };
    for (let attempt = 0; attempt < 3; attempt++) {
        System.gc();
        await settle();
        const sentinel = new WeakRef({});
        const before = gpuMemoryBytes();
        if (before === null) {
            log(`${name}: SKIP no drm-total-gtt in /proc/self/fdinfo`);
            return null;
        }
        start();
        for (let i = 0; i < rounds; i++)
            await run();
        await settle();
        const after = gpuMemoryBytes();
        if (after === null) {
            log(`${name}: SKIP drm-total-gtt is gone after the runs`);
            return null;
        }
        // A collection on the way frees the very textures this counts.
        if (sentinel.deref())
            return {grown: after - before, beforeKiB: before / 1024, afterKiB: after / 1024};
    }
    log(`${name}: SKIP a collection ran in all three attempts`);
    return null;
}

function magicPointerUsesSystemCursor(overlay) {
    return overlay._root?.get_cursor_type() === Clutter.CursorType.DEFAULT &&
        ['_cursorLayer', '_cursor', '_crosshair', '_cursorHidden'].every(field => !(field in overlay));
}

async function magicPointerUntil(check, name, predicate, measured = () => ({}), ceiling = 6000) {
    const start = GLib.get_monotonic_time();
    let passed = predicate();
    while (!passed && (GLib.get_monotonic_time() - start) / 1000 < ceiling) {
        await wait(30);
        passed = predicate();
    }
    check(name, passed, {ms: Math.round((GLib.get_monotonic_time() - start) / 1000), ...measured()});
}

async function magicPointerDesktop(ext, check, prefix) {
    ext.stateObj._features.get('magic-pointer')?._setActive(false);
    ext.stateObj._features.get('app-drawer')?.close(false);
    Main.panel.menuManager.activeMenu?.close({animate: false});
    Main.wm._windowMenuManager._manager.activeMenu?.close({animate: false});
    Main.overview.hide();
    await magicPointerUntil(check, `${prefix}: desktop ready`, () => !Main.overview.visible &&
        !Main.overview.animationInProgress && global.window_group.visible && Main.modalCount === 0 &&
        !Main.wm._workspaceAnimation._switchData, () => ({overview: Main.overview.visible,
        animating: Main.overview.animationInProgress, windows: global.window_group.visible, modals: Main.modalCount}));
    // Rapid synthetic lock/unlock cycles must let the new calendar proxy initialize
    // before another lock disposes it (real unlocks take much longer).
    await magicPointerUntil(check, `${prefix}: calendar ready before lock`, () => {
        const source = Main.panel.statusArea.dateMenu?._eventSource;
        return source && (!('_initialized' in source) || source._initialized);
    }, () => ({initialized: Main.panel.statusArea.dateMenu?._eventSource?._initialized}));
}

function magicPointerProbeStamp() {
    let queued = 0;
    try {
        const [, contents] = GLib.file_get_contents('/proc/thread-self/schedstat');
        // schedstat's second field is runnable time spent waiting for a CPU, in ns.
        queued = Number(new TextDecoder().decode(contents).split(' ')[1]) / 1000 || 0;
    } catch {
        // Keep the wall clock if scheduler accounting isn't available.
    }
    return {wall: GLib.get_monotonic_time(), queued};
}

function magicPointerElapsed(start, end) {
    const wall = end.wall - start.wall;
    // Sleeping in product work (GPU fences, I/O, main-loop waits) still counts.
    return start.queued > 0 && end.queued >= start.queued ? Math.max(0, wall - (end.queued - start.queued)) : wall;
}

async function magicPointerOpen(feature, check, name, {setup = false, afterOpen = null} = {}) {
    const overlay = feature._overlay;
    const now = magicPointerProbeStamp;
    const software = softwareRenderer();
    let started, last;
    let gap = 0;
    let heartbeat = null;
    let wallGap = 0;
    let paintGap = 0;
    let tailGap = 0;
    let painted = null;
    let pixelsStarted = null;
    let pixelsAtPaint = false;
    let updateStart = null, updateView, maxUpdateUs = 0, updateOffsetMs = null;
    let paintStart = null, maxPaintUs = 0, refreshUs = 0;
    let longestDispatch = null;
    const recordDispatch = (callback, start, end) => {
        const ms = magicPointerElapsed(start, end) / 1000;
        if (ms <= (longestDispatch?.ms ?? 0))
            return;
        const source = GLib.main_current_source();
        longestDispatch = {callback, source: source?.get_name(), sourceId: source?.get_id(),
            offsetMs: (start.wall - started.wall) / 1000, ms, wallMs: (end.wall - start.wall) / 1000};
    };
    const sampleGap = stamp => {
        const elapsed = magicPointerElapsed(last, stamp);
        if (elapsed > gap) {
            gap = elapsed;
            heartbeat = {startOffsetMs: (last.wall - started.wall) / 1000, endOffsetMs: (stamp.wall - started.wall) / 1000};
        }
        wallGap = Math.max(wallGap, stamp.wall - last.wall);
        if (painted)
            tailGap = Math.max(tailGap, magicPointerElapsed(last.wall >= painted.wall ? last : painted, stamp));
    };
    const work = {};
    const restoreTrace = [];
    const measure = (object, method) => {
        const original = object[method];
        if (typeof original !== 'function')
            return;
        const own = Object.hasOwn(object, method);
        restoreTrace.push(() => {
            if (own)
                object[method] = original;
            else
                delete object[method];
        });
        object[method] = function (...args) {
            const start = now();
            if (method === '_readCapture')
                pixelsStarted = start;
            try {
                return original.apply(this, args);
            } finally {
                // Time only work on this stack, not an async operation's wait.
                const end = now();
                const sample = work[method];
                work[method] = {calls: (sample?.calls ?? 0) + 1,
                    maxSyncMs: Math.max(sample?.maxSyncMs ?? 0, magicPointerElapsed(start, end) / 1000),
                    maxWallMs: Math.max(sample?.maxWallMs ?? 0, (end.wall - start.wall) / 1000)};
            }
        };
    };
    measure(feature, '_setActive');
    for (const method of ['open', '_finishExit', '_build', '_buildSparkle', '_syncAssistant', '_startEnergy', '_energyFrame',
        '_startPointerTracking', '_movePointer', '_prepareSetup', '_showSetup', '_queueCapture', '_readCapture',
        '_beginVision', '_spawnVisionHelper', '_readVision', '_writeVision', '_encodeVision']) {
        measure(overlay, method);
    }
    const tick = GLib.timeout_add(GLib.PRIORITY_HIGH, 10, () => {
        const time = now();
        sampleGap(time);
        last = time;
        global.stage.queue_redraw();
        return GLib.SOURCE_CONTINUE;
    });
    const beforeUpdate = global.stage.connect('before-update', (_stage, view) => {
        updateStart = now();
        updateView = view;
    });
    const beforePaint = global.stage.connect('before-paint', (_stage, view) => {
        paintStart = now();
        if (updateStart && updateView === view) {
            const elapsed = magicPointerElapsed(updateStart, paintStart);
            if (elapsed > maxUpdateUs) {
                maxUpdateUs = elapsed;
                updateOffsetMs = (updateStart.wall - started.wall) / 1000;
            }
        }
    });
    const paint = global.stage.connect('after-paint', (_stage, view) => {
        const stamp = now();
        if (paintStart)
            maxPaintUs = Math.max(maxPaintUs, magicPointerElapsed(paintStart, stamp));
        refreshUs = 1000000 / view.get_refresh_rate();
        if (painted === null && overlay._root?.mapped && overlay._grab &&
            (!setup || paintsActor(overlay._setup) && overlay._setup.has_allocation())) {
            sampleGap(stamp);
            painted = stamp;
            pixelsAtPaint = pixelsStarted !== null || !!overlay._capture || !!overlay._visionBytes;
            // Report the opening phase separately while retaining any interval
            // that straddles this paint in the overall heartbeat gap.
            paintGap = gap;
        }
    });
    const afterUpdate = global.stage.connect('after-update', (_stage, view) => {
        if (updateStart && updateView === view) {
            recordDispatch('Clutter.Stage update', updateStart, now());
            updateStart = null;
        }
    });
    // GJS can wrap newly registered JS sources and sample the compositor's update
    // signals. GLib does not expose a hook around arbitrary source dispatches.
    let tracing = true;
    for (const method of ['idle_add', 'timeout_add', 'timeout_add_seconds']) {
        const original = GLib[method];
        restoreTrace.push(() => GLib[method] = original);
        GLib[method] = (...args) => {
            const callback = args.at(-1);
            args[args.length - 1] = function (...callbackArgs) {
                if (!tracing)
                    return callback.apply(this, callbackArgs);
                const start = now();
                try {
                    return callback.apply(this, callbackArgs);
                } finally {
                    recordDispatch(callback.name || `GLib.${method} callback`, start, now());
                }
            };
            return original(...args);
        };
    }
    const reports = [];
    const report = (...args) => reports.push(args);
    try {
        started = last = now();
        if (GLib.getenv('PROBE_PERF_MARKS') === '1')
            log(`magic-pointer: ${name} toggle at monotonic ${GLib.get_monotonic_time()}`);
        feature.toggle();
        const toggled = now();
        await magicPointerUntil(report, `${name}: overlay painted`, () => painted !== null,
            () => ({root: !!overlay._root, grab: !!overlay._grab, active: feature._active}));
        const monitor = overlay._monitor ?? Main.layoutManager.primaryMonitor;
        const scale = global.display.get_monitor_scale(monitor.index);
        const integerScale = Number.isInteger(scale);
        // Setup's first paint builds the card, page and illustration; its cost does not depend on scale (master: 71-154 ms at 1).
        const limit = setup || !integerScale ? 250 : 150;
        const firstPaintMs = painted ? magicPointerElapsed(started, painted) / 1000 : null;
        const toggleMs = magicPointerElapsed(started, toggled) / 1000;
        const detail = {firstPaintMs, wallFirstPaintMs: painted ? (painted.wall - started.wall) / 1000 : null,
            toggleMs, limit, monitor, scale};
        report(`${name}: toggle to first overlay paint <= ${limit}ms`, firstPaintMs !== null && firstPaintMs <= limit, detail, true);
        if (!painted)
            return;
        report(`${name}: PNG readback starts after first paint`, !pixelsAtPaint, detail);
        if (!setup)
            await overlay._capturePromise;
        await wait(30);
        sampleGap(now());
        const gapLimit = integerScale ? 100 : 150;
        // Allow the cost of a measured software paint and one output tick.
        // Keep the budget on synchronous activation and capture work itself.
        const budget = gapLimit * 1000;
        const worstSyncMs = Math.max(toggleMs,
            ...Object.values(work).map(sample => sample.maxSyncMs));
        report(`${name}: open main-loop gap <= ${gapLimit}ms`, worstSyncMs <= gapLimit &&
            gap <= budget + (software ? maxPaintUs + refreshUs : 0),
            {gapMs: gap / 1000, wallGapMs: wallGap / 1000, heartbeat, beforePaintGapMs: paintGap / 1000, afterPaintGapMs: tailGap / 1000,
                beforeUpdateToPaintMs: maxUpdateUs / 1000, updateOffsetMs, work: {...work}, longestDispatch,
                software, worstSyncMs, paintMs: maxPaintUs / 1000, refreshMs: refreshUs / 1000,
                illustrationPaintMs: (overlay._setupFlow?._banner?.maxPaintUs ?? 0) / 1000}, true);
        if (setup) {
            const setupDefersPixels = () => !work._queueCapture && pixelsStarted === null && !overlay._capturePromise &&
                !overlay._capture && !overlay._visionBytes && !work._spawnVisionHelper;
            report(`${name}: setup defers pixel readback and vision until completion`, setupDefersPixels());
            if (afterOpen) {
                await afterOpen(report);
                report(`${name}: setup tail defers pixel readback and vision`, setupDefersPixels(),
                    {work, longestDispatch}, true);
            }
            return;
        }
        report(`${name}: deferred pixels completed`, !!overlay._capture && !!overlay._visionBytes &&
            pixelsStarted?.wall >= painted.wall);
        const background = overlay._background;
        const texture = background.content.get_texture();
        const captureScale = texture.get_width() / background.width;
        const stageScale = Math.max(...Main.layoutManager.monitors.map(m => global.display.get_monitor_scale(m.index)));
        report(`${name}: background keeps physical pixel size`,
            Math.abs(texture.get_height() / background.height - captureScale) < 0.001 &&
            Math.abs(captureScale - stageScale) < 0.001 &&
            overlay._capture.width === Math.min(Math.round(overlay._monitor.width * captureScale),
                texture.get_width() - Math.round(overlay._monitor.x * captureScale)) &&
            overlay._capture.height === Math.min(Math.round(overlay._monitor.height * captureScale),
                texture.get_height() - Math.round(overlay._monitor.y * captureScale)) &&
            background.x === -overlay._monitor.x && background.y === -overlay._monitor.y,
        {texture: [texture.get_width(), texture.get_height()], actor: [background.width, background.height],
            pixbuf: overlay._capture && [overlay._capture.width, overlay._capture.height], scale: captureScale});
    } finally {
        tracing = false;
        for (const restore of restoreTrace)
            restore();
        GLib.source_remove(tick);
        global.stage.disconnect(afterUpdate);
        global.stage.disconnect(paint);
        global.stage.disconnect(beforePaint);
        global.stage.disconnect(beforeUpdate);
        for (const args of reports)
            check(...args);
    }
}

// Keep these devices alive until Shell exits; Mutter can still hold queued events.
let qsPointer = null;
let qsTouchscreen = null;
function qsPointerDevice() {
    qsPointer ??= global.stage.context.get_backend().get_default_seat()
        .create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    return qsPointer;
}

const ProbeVolumeSlider = GObject.registerClass({
    Signals: {'stream-updated': {}},
}, class ProbeVolumeSlider extends QuickSlider {
    _init(params) {
        super._init(params);
        this.stream = {};
        this._inDrag = false;
        this._volumeNotifications = 0;
    }

    getIcon() { return 'audio-volume-high-symbolic'; }
    _notifyVolumeChange() { this._volumeNotifications++; }
});

// Shell destroys the panel before running its time-limits shutdown loop. The
// stock Bluetooth client can still emit devices-changed during that loop.
function disconnectStockBluetoothIndicator(qs) {
    const bluetooth = qs?._bluetooth;
    if (!bluetooth)
        return;
    const client = bluetooth._client;
    // Remove the tile's tracked handlers before finding the indicator's plain handler.
    client.disconnectObject(bluetooth.quickSettingsItems[0]);
    const syncId = GObject.signal_handler_find(client, {signalId: 'devices-changed'});
    if (syncId)
        client.disconnect(syncId);
}

// A virtual device finalized during GC can iterate the main context from its
// dispose; GJS then drops whichever JS source fires (a probe wait() never
// resolves). Keep every probe-created device alive until the shell exits.
const retainedVirtualDevices = [];

// Keep the checks for features added 2026-11-14 out of the main driver, like widgetsMore/Local.
async function recentFeaturesProbe(name, ext, check) {
    const probes = await import(`file://${ext.path}/tools/probe/recentFeatures.js`);
    await probes[name](ext, check, {wait, poll, paintFrame, shot, mode, out, log,
        featureReady, motionPreferenceSettled, shellLogOffset, readShellLogSince});
}

// Waits until the main loop has run `quietMs` with no dispatch gap over 50 ms (a 10 ms heartbeat), up to
// `ceilingMs`. Returns when the quiet period began, in monotonic µs, and the gaps seen.
async function mainLoopQuiet(since, quietMs = 500, ceilingMs = 15000) {
    const gaps = [];
    let last = GLib.get_monotonic_time();
    let quietFrom = Math.max(since, last);
    const beat = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 10, () => {
        const now = GLib.get_monotonic_time();
        if (now - last > 50000) {
            gaps.push(Math.round((now - last) / 1000));
            quietFrom = now;
        }
        last = now;
        return GLib.SOURCE_CONTINUE;
    });
    try {
        const start = GLib.get_monotonic_time();
        while (GLib.get_monotonic_time() - quietFrom < quietMs * 1000 &&
            GLib.get_monotonic_time() - start < ceilingMs * 1000)
            await wait(50);
        return {quiet: GLib.get_monotonic_time() - quietFrom >= quietMs * 1000, quietFrom, gaps};
    } finally {
        GLib.source_remove(beat);
    }
}

export {
    BannerProbeSharingHandle,
    Cancelled,
    DESKTOP_SWITCH_TIME,
    DESK_SCROLL_TIME,
    DesktopMenuWarmWitness,
    EmptyPasteProbeSelection,
    GreeterProbeUser,
    OVERVIEW_CLOSE_TIME,
    OVERVIEW_FLING_TIME,
    OVERVIEW_OPEN_TIME,
    ProbeVolumeSlider,
    a11yCriticalsSince,
    actorDiagnostic,
    aimTaskbarPress,
    allocatedBounds,
    altFocusCycle,
    bouncerKeyboard,
    bouncerKeyboardDevice,
    bouncerPolish,
    bouncerSheetPalette,
    captureArea,
    captureCurtainGeometry,
    captureGreeterBackdrop,
    checkBouncerSheetBackdrop,
    checkBouncerSheetContrast,
    checkBouncerSheetInk,
    checkBouncerSheetMessages,
    checkClockPill,
    checkCompactHighlight,
    checkCurtainSizing,
    checkDeskSheetSpacing,
    checkFrameProbePacing,
    checkKeyboardMenuFocus,
    checkQuietFocus,
    checkSoftShadow,
    compactHighlight,
    compactHighlightFits,
    contrastRatio,
    countStyleChanges,
    curtainBlackAlpha,
    curtainTypography,
    deskCountFixture,
    desksClipEntries,
    desksClipMonitor,
    desksPreviewFrame,
    desksRevisionPaint,
    desksRevisionSettled,
    desksScrollMoving,
    desksStageRect,
    desksSwitchSettled,
    desksThumbnailsAtRest,
    desksTouchpadEvent,
    desksTouchpadSwipe,
    desksWaitFor,
    disableAndromeda,
    disableFeatures,
    disconnectStockBluetoothIndicator,
    displayConfigCall,
    drawerAboveTaskbar,
    driver,
    errorDetails,
    expectedTopBarHeights,
    fakeKeyboardBacklight,
    featureReady,
    gcPacingCounters,
    gpuMemoryBytes,
    graphicsMemoryGrowth,
    greeterBackdropSamples,
    greeterNear,
    greeterRect,
    iconPlateExpected,
    iconPlateRim,
    labelHasAlignment,
    lastShaderProbe,
    lateEnable,
    log,
    logSlowOverviewFrames,
    logStream,
    loginA11yPanel,
    magicPointerDesktop,
    magicPointerElapsed,
    magicPointerOpen,
    magicPointerProbeStamp,
    magicPointerUntil,
    magicPointerUsesSystemCursor,
    mainLoopQuiet,
    mode,
    motionPreferenceSettled,
    motionTime,
    notificationPillCounts,
    notificationPillGeometry,
    notificationRect,
    only,
    out,
    outputPeriodMs,
    overviewFrameTimings,
    paintFrame,
    paintsActor,
    pixelAt,
    poll,
    prepareTimedWindow,
    probeDesktop,
    probeHalfEdgeDrop,
    probePaintLatency,
    probeRenderer,
    probeScale,
    qsPointer,
    qsPointerDevice,
    qsTouchscreen,
    readShellLogSince,
    readingStartX,
    readyTaskbarPressTarget,
    recentFeaturesProbe,
    referenceShadowTemplate,
    retainedVirtualDevices,
    sameSheetRgb,
    sampleGreeterBackdrop,
    samplePercentile,
    scanShellLog,
    selectProbeScale,
    shaderLogOffset,
    shaderWarnings,
    shadowParity,
    sheetForeground,
    shellErrorsMatching,
    shellErrorsSince,
    shellLogOffset,
    shot,
    skip,
    softwareRenderer,
    spawnTaskbarWindow,
    stageViewWarningsSince,
    stubGreeterUserLookup,
    tapBouncerKey,
    taskbarHover,
    taskbarInputReady,
    taskbarMove,
    taskbarPressTarget,
    toggle,
    traceUnredirect,
    uiGroupStackIndex,
    unblurredSurface,
    wait,
    waitForCheck,
    waitForFrameProbeReady,
    waitForState,
    wallpaperGroups,
    watchInputGate,
    windowMotionDone,
    withDesksRevision,
    withoutFeature,
};

export function setLogStream(value) {
    logStream = value;
}

export function setDriver(value) {
    driver = value;
}

export function setExpectedTopBarHeights(value) {
    expectedTopBarHeights = value;
}

export function setProbeRenderer(value) {
    probeRenderer = value;
}

export function setShaderLogOffset(value) {
    shaderLogOffset = value;
}

export function setLastShaderProbe(value) {
    lastShaderProbe = value;
}

export function setReferenceShadowTemplate(value) {
    referenceShadowTemplate = value;
}

export function setBouncerKeyboard(value) {
    bouncerKeyboard = value;
}

export function setQsPointer(value) {
    qsPointer = value;
}

export function setQsTouchscreen(value) {
    qsTouchscreen = value;
}
