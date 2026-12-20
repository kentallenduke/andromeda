import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';
import {adjustAnimationTime} from 'resource:///org/gnome/shell/misc/animationUtils.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {
    allocatedBounds,
    disableFeatures,
    displayConfigCall,
    featureReady,
    log,
    poll,
    probeScale,
    selectProbeScale,
    wait,
} from '../common.js';

async function perfRound7Painted(predicate, budget) {
    let painted = false;
    const id = global.stage.connect('after-paint', () => { painted = true; });
    try {
        global.stage.queue_redraw();
        return await poll(() => painted && predicate(), budget);
    } finally {
        global.stage.disconnect(id);
    }
}

function perfRound7Disable(settings, key) {
    const saved = settings.get_user_value(key);
    if (!settings.get_boolean(key))
        return () => {};
    settings.set_boolean(key, false);
    return () => {
        if (saved)
            settings.set_value(key, saved);
        else
            settings.reset(key);
    };
}

async function perfRound7Shadows(ext, phase, verify) {
    const {POPUP_SHADOW, shadowStats, shadowCacheSize} = await import(`file://${ext.path}/lib/softShadow.js`);
    const {getShadeReveal} = await import(`file://${ext.path}/lib/shadeReveal.js`);
    const features = ext.stateObj._features;
    verify(`B desktop menu disabled ${phase}`, !features.has('desktop-menu'));
    const preparations = features.get('panel-menu-reveal')?._shadowPreparations ?? [];
    const now = GLib.get_monotonic_time;
    const deadline = now() + 13_000_000;
    // Preparation runs in PRIORITY_LOW idles that queue each other. An idle below that priority
    // only runs once none is left. Ask twice: a scale change can queue more a moment later.
    const drained = async () => {
        let idle = 0;
        const done = await poll(() => {
            idle ||= GLib.idle_add(GLib.PRIORITY_LOW + 50, () => {
                idle = -1;
                return GLib.SOURCE_REMOVE;
            });
            return idle === -1;
        }, Math.max(0, (deadline - now()) / 1000 - 3000), 25);
        if (idle > 0)
            GLib.source_remove(idle);
        return done;
    };
    let quiet = await drained();
    await wait(500);
    quiet &&= await drained();
    if (!quiet) {
        // Something kept the main loop busy. Say whether it was painting.
        let paints = 0;
        const id = global.stage.connect('after-paint', () => paints++);
        const cpu = GLib.file_get_contents('/proc/self/stat')[1];
        await wait(1000);
        global.stage.disconnect(id);
        const ticks = bytes => new TextDecoder().decode(bytes).split(') ')[1].split(' ').slice(11, 13)
            .reduce((sum, value) => sum + Number(value), 0);
        verify(`B preparations finished ${phase}`, false, {preparations: shadowStats.preparations, paintsIn1s: paints,
            cpuTicksIn1s: ticks(GLib.file_get_contents('/proc/self/stat')[1]) - ticks(cpu)});
        return;
    }
    verify(`B preparations finished ${phase}`, true);
    const remaining = () => Math.max(0, Math.min(adjustAnimationTime(300) + 2000, (deadline - now()) / 1000));
    for (const role of ['dateMenu', 'quickSettings']) {
        const {menu} = Main.panel.statusArea[role];
        const before = shadowStats.preparations;
        try {
            menu.open();
            const opened = await perfRound7Painted(() => menu.isOpen && menu._boxPointer.mapped &&
                !getShadeReveal(menu)?.running, remaining());
            const builds = shadowStats.preparations;
            log(`round7: B ${role} ${phase} builds=${builds} atlases=${shadowCacheSize()}`);
            verify(`B ${role} ${phase}`, opened && builds === before, {opened, before, builds});
            if (opened) {
                const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
                const radius = menu.box.get_theme_node().get_border_radius(St.Corner.TOPLEFT);
                const resourceScale = Math.ceil(menu._boxPointer.bin.get_resource_scale());
                const key = JSON.stringify([POPUP_SHADOW[0].blur * scale / 2, radius, resourceScale]);
                // A previous desktop step can leave its atlas resident after disabling the feature.
                verify(`B ${role} prepared by panel ${phase}`, preparations.some(preparation =>
                    preparation._preparations.has(key)), {key});
            }
            menu.close();
            const closed = await poll(() => !menu.isOpen && !menu._boxPointer.mapped && !getShadeReveal(menu)?.running,
                remaining());
            verify(`B ${role} closed ${phase}`, closed);
        } finally {
            if (menu.isOpen || menu._boxPointer.mapped)
                menu.close({animate: false});
        }
    }
}

async function perfRound7Anchor(settings, phase, verify, wrap) {
    const panel = Main.panel;
    const menus = Object.entries(panel.statusArea).filter(([, indicator]) => {
        const {menu} = indicator;
        return indicator.visible && indicator.mapped && menu instanceof PopupMenu.PopupMenu &&
            menu._boxPointer && menu.sourceActor && panel.contains(menu.sourceActor);
    });
    for (const role of ['quickSettings', 'dateMenu'])
        verify(`D ${role} eligible ${phase}`, menus.some(([name]) => name === role));
    const deadline = GLib.get_monotonic_time() + 5_000_000;
    const remaining = () => Math.max(0, (deadline - GLib.get_monotonic_time()) / 1000);
    const boundsKeys = ['x', 'y', 'width', 'height'];
    const equalBounds = (samples, keys) => keys.every(key => {
        const values = samples.map(({rect}) => rect[key]);
        return Math.max(...values) - Math.min(...values) <= 0.5;
    });
    for (const [role, {menu}] of menus) {
        const source = menu.sourceActor;
        const pointer = menu._boxPointer;
        const label = `${role} ${phase}`;
        const ready = () => menu.isOpen && pointer.mapped && pointer.has_allocation();
        const bounds = () => ({rect: allocatedBounds(pointer), button: allocatedBounds(source), ready: ready()});
        const painted = async (action, capture) => {
            let frame;
            const id = global.stage.connect('after-paint', (_stage, view) => {
                if (!frame && source.peek_stage_views().includes(view))
                    frame = capture();
            });
            try {
                action();
                global.stage.queue_redraw();
                if (!await poll(() => !!frame, Math.min(1500, remaining())))
                    throw new Error('Timed out waiting for the panel menu paint');
                return frame;
            } finally {
                global.stage.disconnect(id);
            }
        };
        const open = async (oldWay, resize = () => {}) => {
            let forced = 0;
            let stockUnallocated = 0;
            let firstPaint = false;
            const restoreAllocation = wrap(source, 'get_allocation_box', function (original, ...args) {
                if (!firstPaint) {
                    const hasAllocation = this.has_allocation();
                    const caller = new Error().stack.split('\n')[2];
                    if (caller?.includes('/lib/windowMenuAnchor.js:'))
                        forced++;
                    else if (!hasAllocation && caller?.includes('/ui/boxpointer.js:'))
                        stockUnallocated++;
                }
                return original.apply(this, args);
            });
            try {
                return await painted(() => {
                    resize();
                    const restoreContains = oldWay && wrap(panel, 'contains', function (original, ...args) {
                        if (new Error().stack.split('\n')[2]?.includes('/lib/windowMenuAnchor.js:'))
                            return false;
                        return original.apply(this, args);
                    });
                    try {
                        menu.open({animate: false});
                    } finally {
                        if (restoreContains)
                            restoreContains();
                    }
                }, () => {
                    firstPaint = true;
                    return {...bounds(), forced, stockUnallocated};
                });
            } finally {
                restoreAllocation();
            }
        };
        const sample = async oldWay => {
            try {
                const {forced, stockUnallocated} = await open(oldWay);
                const settled = await poll(ready, Math.min(1500, remaining()));
                const {rect, button} = bounds();
                const positioned = settled && rect.y >= allocatedBounds(panel).bottom - 1 &&
                    Math.min(rect.right, button.right) > Math.max(rect.x, button.x);
                return {rect, positioned, forced, stockUnallocated};
            } finally {
                menu.close({animate: false});
            }
        };
        const checkWidth = async () => {
            const quickSettings = role === 'quickSettings';
            const arrowAlignment = menu._arrowAlignment;
            const sourceAlignment = pointer._sourceAlignment;
            const width = source.natural_width;
            const widthSet = source.natural_width_set;
            const restoreClock = quickSettings ? () => {} : perfRound7Disable(settings, 'clock-left-enabled');
            try {
                // The centered clock's leading edge moves when it widens. QS stays against
                // the screen edge, so align its popup to the pill's inward-facing edge.
                const rtl = pointer.text_direction === Clutter.TextDirection.RTL;
                menu._arrowAlignment = quickSettings ? 1 : 0.5;
                menu.setSourceAlignment(rtl ? 1 : 0);
                if (!await perfRound7Painted(() => source.has_allocation(), Math.min(1500, remaining())))
                    throw new Error('Timed out waiting for the original panel button allocation');
                const baseline = await open(false);
                menu.close({animate: false});
                const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
                const [, natural] = source.get_preferred_width(-1);
                const first = await open(false, () => { source.natural_width = Math.round(natural + 40 * scale); });
                const settled = await painted(() => pointer.queue_relayout(), bounds);
                log(`round7: D width ${role} ${phase} first=${first.rect.x} settled=${settled.rect.x}`);
                verify(`D width ${label} moves anchor`, baseline.ready && settled.ready &&
                    settled.button.width > baseline.button.width + 0.5 && Math.abs(baseline.rect.x - settled.rect.x) > 0.5,
                {baseline, settled});
                verify(`D width ${label} first paint`, first.ready && settled.ready &&
                    equalBounds([first, settled], boundsKeys) && first.forced === 0 && first.stockUnallocated === 0,
                {first, settled});
            } finally {
                menu.close({animate: false});
                source.natural_width = width;
                source.natural_width_set = widthSet;
                menu._arrowAlignment = arrowAlignment;
                menu.setSourceAlignment(sourceAlignment);
                pointer.setPosition(source, arrowAlignment);
                restoreClock();
            }
        };
        let samples, previous;
        try {
            for (let attempt = 0; attempt < 2; attempt++) {
                if (!remaining()) {
                    verify(`D ${label} within budget`, false);
                    return;
                }
                const first = await sample(false);
                const old = await sample(true);
                const last = await sample(false);
                samples = [first, old, last];
                log(`round7: D ${role} ${phase} forced old=${old.forced} new=${first.forced + last.forced} ` +
                    `stockUnallocated old=${old.stockUnallocated} new=${first.stockUnallocated + last.stockUnallocated}`);
                verify(`D ${label} forced layout attempt ${attempt + 1}`, first.forced === 0 && last.forced === 0 &&
                    old.forced <= 1 && (role !== 'quickSettings' || old.forced === 1),
                {new: [first.forced, last.forced], old: old.forced});
                verify(`D ${label} stock allocation attempt ${attempt + 1}`,
                    first.stockUnallocated === 0 && last.stockUnallocated === 0, samples);
                if (attempt || equalBounds(samples, ['width', 'height']))
                    break;
                previous = samples;
            }
            verify(`D ${label} menu geometry`, samples.every(({positioned}) => positioned) &&
                equalBounds(samples, boundsKeys), {samples, previous});
            if (role === 'quickSettings' || role === 'dateMenu')
                await checkWidth();
        } catch (error) {
            verify(`D ${label} completed`, false, String(error));
        } finally {
            if (menu.isOpen || menu._boxPointer.mapped)
                menu.close({animate: false});
        }
    }
}

async function perfRound7Small(ext, check) {
    await featureReady(ext);
    const settings = ext.stateObj._settings;
    const results = [];
    const verify = (label, passed, detail) => results.push([`round7 ${label}`, passed, detail]);
    const wrap = (target, name, hook) => {
        const own = Object.getOwnPropertyDescriptor(target, name);
        const original = target[name];
        target[name] = function (...args) {
            return hook.call(this, original, ...args);
        };
        return () => {
            if (own)
                Object.defineProperty(target, name, own);
            else
                delete target[name];
        };
    };
    const runPhase = async phase => {
        await perfRound7Shadows(ext, phase, verify).catch(error => verify(`B ${phase} completed`, false, String(error)));
        await perfRound7Anchor(settings, phase, verify, wrap).catch(error => verify(`D ${phase} completed`, false, String(error)));
    };
    const requested = Number(GLib.getenv('PROBE_SCALE') || 1);
    const target = requested === 1 ? 2 : requested;
    const restores = [];
    let restoreScale;
    try {
        restores.push(perfRound7Disable(settings, 'desktop-menu-enabled'));
        restores.push(disableFeatures(ext, ['app-drawer']));
        await runPhase('login');
        const [, monitors, logical] = await displayConfigCall('GetCurrentState');
        const current = monitors.length === 1 && logical.length === 1 &&
            monitors[0][1].find(mode => mode[6]['is-current']?.unpack());
        // The sweep's 1366x768 output only advertises scale 1; the scaled lanes cover the change.
        if (requested === 1 && current && selectProbeScale(current[5], target) === undefined) {
            log(`perfRound7Small: SKIP scale change; scale ${target} is not advertised`);
        } else {
            restoreScale = await probeScale(verify, target, false, Number.isInteger(target) ? 2 : null);
            verify('scale changed', !!restoreScale);
        }
        if (restoreScale) {
            verify('scale change painted', await perfRound7Painted(() => true, 1500));
            if (requested === 1) {
                await restoreScale();
                restoreScale = null;
                verify('scale restore painted', await perfRound7Painted(() => true, 1500));
                verify('scale returned to 1', global.display.get_monitor_scale(Main.layoutManager.primaryIndex) === 1);
            }
            await runPhase('after-scale');
        }
    } finally {
        try {
            await restoreScale?.();
        } finally {
            for (const restore of restores.reverse())
                await restore();
        }
    }
    for (const result of results)
        check(...result, false, {fatal: false});
    check('round7 shadows and anchors', results.every(([, passed]) => passed));
}

export {perfRound7Small};
